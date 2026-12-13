import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec } from '../src/spec.mjs';
import { rollupSamples, mergeBuckets } from '../src/rollup.mjs';
import { proveHierarchy } from '../src/hierarchy.mjs';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3_600_000;

function build(rollup, layers = ['1h', '3h']) {
  const spec = normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T06:00:00Z'],
    rollup: { width: '1h', field: 'value', ...rollup },
    layers,
  });
  const samples = [];
  for (let h = 0; h < 6; h += 1) {
    if (h === 3) continue; // 第 3 小时留空，用于补零场景
    for (let k = 0; k < 4; k += 1) {
      samples.push({ i: h * 4 + k, t: T0 + h * H + (k + 1) * 1000, value: h * 10 + k, id: `h${h}-${k}` });
    }
  }
  const { buckets } = rollupSamples(spec, samples);
  return { spec, samples, buckets };
}

test('sum 的层级合并与明细直算一致', () => {
  const { spec, samples, buckets } = build({ aggregate: 'sum' });
  const h = proveHierarchy(spec, samples, buckets);
  assert.equal(h.applicable, true);
  assert.equal(h.clean, true);
  assert.equal(h.path, 'value');
  assert.equal(h.levels.length, 1);
  assert.equal(h.levels[0].mismatches, 0);
});

test('avg 走 state 路径且一致', () => {
  const { spec, samples, buckets } = build({ aggregate: 'avg' });
  const h = proveHierarchy(spec, samples, buckets);
  assert.equal(h.path, 'state');
  assert.equal(h.clean, true);
});

test('p95 的层级合并被阻断（而不是给出假通过）', () => {
  const { spec, samples, buckets } = build({ aggregate: 'p95' });
  const h = proveHierarchy(spec, samples, buckets);
  assert.equal(h.applicable, true);
  assert.equal(h.blocked, true);
  assert.equal(h.clean, false);
  assert.match(h.reason, /不可合并/);
});

test('min + fill=zero：值路径会被 0 污染，层级判定必须抓到', () => {
  const { spec, samples, buckets } = build({ aggregate: 'min', fill: 'zero' });
  const h = proveHierarchy(spec, samples, buckets);
  assert.equal(h.path, 'value');
  assert.equal(h.clean, false);
  assert.equal(h.mismatches.length, 1);
  assert.equal(h.mismatches[0].merged, 0);
  assert.ok(h.mismatches[0].direct > 0);
});

test('min 不补零时层级一致', () => {
  const { spec, samples, buckets } = build({ aggregate: 'min' });
  const h = proveHierarchy(spec, samples, buckets);
  assert.equal(h.clean, true);
});

test('未声明 layers 时明确不适用', () => {
  const spec = normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T02:00:00Z'],
    rollup: { width: '1h', aggregate: 'sum' },
  });
  const { buckets } = rollupSamples(spec, [{ i: 0, t: T0 + 1, value: 1, id: 'a' }]);
  const h = proveHierarchy(spec, [], buckets);
  assert.equal(h.applicable, false);
  assert.match(h.reason, /未声明 layers/);
});

test('layers[0] 与 rollup.width 不一致时拒绝（而不是悄悄用错宽度）', () => {
  const spec = normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T06:00:00Z'],
    rollup: { width: '1h', aggregate: 'sum' },
    layers: ['30m', '3h'],
  });
  const h = proveHierarchy(spec, [], []);
  assert.equal(h.applicable, false);
  assert.match(h.reason, /必须等于 rollup.width/);
});

test('mergeBuckets 显式要求 fromWidth/toWidth（防止第二层用错单位）', () => {
  const { spec, buckets } = build({ aggregate: 'sum' });
  assert.throws(() => mergeBuckets(spec, buckets, H, H + 1), /不是子层/);
  const merged = mergeBuckets(spec, buckets, H, 3 * H);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].n, 12, '3 个子桶 × 4 个样本');
});
