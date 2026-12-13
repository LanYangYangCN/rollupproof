import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec } from '../src/spec.mjs';
import { rollupSamples } from '../src/rollup.mjs';
import { proveCoverage } from '../src/coverage.mjs';
import { crossCheck, decompose, comparePublished, nearlyEqual } from '../src/fidelity.mjs';
import { tile } from '../src/intervals.mjs';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3_600_000;

function specOf(over = {}) {
  return normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T04:00:00Z'],
    rollup: { width: '1h', aggregate: 'sum', field: 'value', ...(over.rollup ?? {}) },
    ...(over.layers ? { layers: over.layers } : {}),
  });
}

function samplesOf(offsets) {
  return offsets.map((off, i) => ({ i, t: T0 + off, value: i + 1, id: `s${i}` }));
}

test('nearlyEqual 的相对/绝对容差', () => {
  assert.equal(nearlyEqual(0.1 + 0.2, 0.3), true);
  assert.equal(nearlyEqual(1e-15, 0), true);
  assert.equal(nearlyEqual(1, 1.0001), false);
  assert.equal(nearlyEqual(null, null), true);
  assert.equal(nearlyEqual(null, 0), false);
});

test('双实现在正常输入上逐桶一致', () => {
  const spec = specOf();
  const samples = samplesOf([1000, 2000, H + 1000, 2 * H + 5000]);
  const { buckets } = rollupSamples(spec, samples);
  const cross = crossCheck(spec, samples, buckets);
  assert.equal(cross.mismatches.length, 0);
  assert.equal(cross.checked, 4);
});

test('可加分解：漏算与越界各自精确归因', () => {
  const spec = specOf({ rollup: { boundary: 'right-closed' } });
  const samples = samplesOf([0, 1000, H, 2 * H, 4 * H]); // 0 与 4H 是边界点
  const { buckets } = rollupSamples(spec, samples);
  const coverage = proveCoverage(spec, samples, buckets);
  const dev = decompose(spec, samples, buckets, coverage);
  assert.equal(dev.model, 'additive');
  assert.equal(dev.closed, true);
  assert.equal(dev.parts.gap, -1, '0 点（值 1）被漏算');
  assert.equal(dev.parts.outside, 5, '4H 点（值 5）被越界消费');
  assert.equal(dev.total, 4);
  assert.equal(dev.residual, 0);
});

test('可加分解：重复消费按次数累计', () => {
  const spec = specOf();
  const samples = samplesOf([1000, 1000 + 1]);
  const buckets = [
    { index: 0, start: T0, end: T0 + H, width: H },
    { index: 0, start: T0, end: T0 + H, width: H },
    { index: 1, start: T0 + H, end: T0 + 2 * H, width: H },
    { index: 2, start: T0 + 2 * H, end: T0 + 3 * H, width: H },
    { index: 3, start: T0 + 3 * H, end: T0 + 4 * H, width: H },
  ];
  const coverage = proveCoverage(spec, samples, buckets);
  assert.equal(coverage.duplicates.length, 2);
  // 用「把重叠桶也算进去」的值总量做分解：这里只验证重复项被正确计入
  const doubled = buckets.map((b) => {
    const n = samples.filter((s) => s.t >= b.start && s.t < b.end).length;
    const v = samples.filter((s) => s.t >= b.start && s.t < b.end).reduce((a, s) => a + s.value, 0);
    return { ...b, n, value: n === 0 ? null : v };
  });
  const dev = decompose(spec, samples, doubled, coverage);
  assert.equal(dev.parts.duplicate, 3, '两个样本各多算一次：1+2=3');
  assert.equal(dev.closed, true);
});

test('权重分解：avg 的偏差精确等于逐桶权重误差之和', () => {
  const spec = specOf({ rollup: { aggregate: 'avg' } });
  // 桶 0 只有 1 个样本，桶 1 有 3 个 —— 未加权平均必然偏
  const samples = samplesOf([1000, H + 1000, H + 2000, H + 3000]);
  const { buckets } = rollupSamples(spec, samples);
  const coverage = proveCoverage(spec, samples, buckets);
  const dev = decompose(spec, samples, buckets, coverage);
  assert.equal(dev.model, 'weight');
  assert.equal(dev.closed, true);
  assert.equal(dev.residual, 0);
  const sumContrib = dev.perBucket.reduce((a, b) => a + b.contribution, 0);
  assert.ok(nearlyEqual(sumContrib, dev.parts.weight), '逐桶贡献之和必须等于总权重误差');
  assert.notEqual(dev.total, 0, '这个夹具下偏差必须非零');
});

test('极值聚合不产生可加分解（诚实弃权）', () => {
  const spec = specOf({ rollup: { aggregate: 'min' } });
  const samples = samplesOf([1000, H + 1000]);
  const { buckets } = rollupSamples(spec, samples);
  const coverage = proveCoverage(spec, samples, buckets);
  const dev = decompose(spec, samples, buckets, coverage);
  assert.equal(dev.model, 'coverage-only');
  assert.equal(dev.closed, null);
  assert.equal(dev.parts, null);
  assert.match(dev.reason, /不存在可加分解/);
});

test('审计模式：值写错记成 dataError 而不是残差', () => {
  const spec = specOf();
  const samples = samplesOf([1000, 2000]);
  const { buckets } = rollupSamples(spec, samples);
  const coverage = proveCoverage(spec, samples, buckets);
  const published = buckets.map((b) => ({ start: b.start, value: b.value === null ? null : b.value + 10 }));
  const without = decompose(spec, samples, published, coverage);
  assert.equal(without.closed, false, '不声明审计模式时，写错会表现为分解不闭合');
  const withAudit = decompose(spec, samples, published, coverage, { allowDataError: true });
  assert.equal(withAudit.closed, true);
  assert.equal(withAudit.parts.dataError, 10, '只有一个桶有值，写错 +10');
  assert.equal(withAudit.parts.duplicate, 0);
  assert.equal(withAudit.parts.gap, 0);
  assert.equal(withAudit.residual, 0);
});

test('comparePublished 按 start 匹配并指出不一致的桶', () => {
  const spec = specOf();
  const samples = samplesOf([1000, 2000, H + 1000]);
  const result = comparePublished(spec, samples, [
    { start: T0, value: 3 },
    { start: T0 + H, value: 99 },
    { start: T0 + 2 * H, value: null },
  ]);
  assert.equal(result.checked, 3);
  assert.equal(result.mismatches.length, 1);
  assert.equal(result.mismatches[0].index, 1);
  assert.equal(result.mismatches[0].published, 99);
  assert.equal(result.mismatches[0].direct, 3);
});

test('comparePublished 报告无法匹配的桶而不是静默丢弃', () => {
  const spec = specOf();
  const result = comparePublished(spec, samplesOf([1000]), [{ start: T0 + 999, value: 1 }]);
  assert.equal(result.checked, 0);
  assert.equal(result.unknown.length, 1);
});

// ── 随机属性测试：分解恒等式必须对任意覆盖状态成立 ──────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('属性测试：任意样本位置下可加分解都闭合', () => {
  const rnd = mulberry32(20261213);
  let checked = 0;
  let nonZeroDeviation = 0;
  for (let iter = 0; iter < 400; iter += 1) {
    const width = [60_000, 300_000, 900_000][Math.floor(rnd() * 3)];
    const span = width * (2 + Math.floor(rnd() * 4));
    const spec = normalizeSpec({
      anchor: T0,
      range: [T0, T0 + span],
      rollup: {
        width,
        aggregate: rnd() < 0.5 ? 'sum' : 'count',
        boundary: rnd() < 0.5 ? 'left-closed' : 'right-closed',
        fill: 'skip',
      },
    });
    const samples = [];
    const n = 3 + Math.floor(rnd() * 12);
    for (let k = 0; k < n; k += 1) {
      // 一半样本刻意落在桶边界上（含 range 两端）——整除/恰好相等的边界只能靠随机撞
      const aligned = rnd() < 0.5;
      const t = aligned
        ? T0 + Math.floor(rnd() * (span / width + 1)) * width
        : T0 + Math.floor(rnd() * span);
      samples.push({ i: k, t, value: 1 + Math.floor(rnd() * 9), id: `s${k}` });
    }
    const { buckets } = rollupSamples(spec, samples);
    const coverage = proveCoverage(spec, samples, buckets);
    const dev = decompose(spec, samples, buckets, coverage);
    assert.equal(dev.closed, true, `第 ${iter} 轮分解不闭合，残差 ${dev.residual}`);
    checked += 1;
    if (dev.total !== 0) nonZeroDeviation += 1;
  }
  assert.equal(checked, 400);
  // 防空转：如果所有轮次偏差都是 0，说明随机没撞到边界，这个属性测试等于没跑
  assert.ok(nonZeroDeviation > 20, `必须撞到足够多的偏差样本，实际 ${nonZeroDeviation}`);
});

test('属性测试：左闭 + 样本严格在桶内时覆盖必然干净', () => {
  const rnd = mulberry32(7);
  for (let iter = 0; iter < 200; iter += 1) {
    const width = 60_000;
    const spec = normalizeSpec({
      anchor: T0,
      range: [T0, T0 + width * 3],
      rollup: { width, aggregate: 'sum' },
    });
    const samples = [];
    for (let k = 0; k < 8; k += 1) {
      const t = T0 + Math.floor(rnd() * (3 * width - 2)) + 1; // 永不落在边界上
      samples.push({ i: k, t, value: 1, id: `s${k}` });
    }
    const { buckets } = rollupSamples(spec, samples);
    const coverage = proveCoverage(spec, samples, buckets);
    assert.equal(coverage.clean, true, `第 ${iter} 轮不应有覆盖问题`);
  }
});

test('tile 生成的桶数等于 ceil(span/width)', () => {
  const spec = specOf();
  assert.equal(tile(spec.anchor, spec.start, spec.end, spec.width).length, 4);
});
