import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec } from '../src/spec.mjs';
import { rollupSamples } from '../src/rollup.mjs';
import { proveCoverage } from '../src/coverage.mjs';
import { tile } from '../src/intervals.mjs';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3_600_000;

function specOf(boundary = 'left-closed') {
  return normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T03:00:00Z'],
    rollup: { width: '1h', aggregate: 'sum', boundary },
  });
}

test('全部样本在桶内时覆盖干净', () => {
  const spec = specOf();
  const samples = [1, 2, 3].map((v, i) => ({ i, t: T0 + i * 1000, value: v, id: `s${i}` }));
  const { buckets } = rollupSamples(spec, samples);
  const cov = proveCoverage(spec, samples, buckets);
  assert.equal(cov.clean, true);
  assert.equal(cov.inRange, 3);
  assert.equal(cov.outOfRange, 0);
  assert.deepEqual(cov.gaps, []);
  assert.deepEqual(cov.duplicates, []);
});

test('right-closed 丢掉 range.start 上的样本', () => {
  const spec = specOf('right-closed');
  const samples = [
    { i: 0, t: T0, value: 100, id: 'a' },
    { i: 1, t: T0 + 1000, value: 1, id: 'b' },
  ];
  const { buckets } = rollupSamples(spec, samples);
  const cov = proveCoverage(spec, samples, buckets);
  assert.equal(cov.clean, false);
  assert.equal(cov.gaps.length, 1);
  assert.equal(cov.gaps[0].t, T0);
  assert.equal(cov.gaps[0].value, 100);
});

test('right-closed 把 range.end 上的样本闭进来', () => {
  const spec = specOf('right-closed');
  const samples = [{ i: 0, t: T0 + 3 * H, value: 7, id: 'end' }];
  const { buckets } = rollupSamples(spec, samples);
  const cov = proveCoverage(spec, samples, buckets);
  assert.equal(cov.consumedOutside.length, 1);
  assert.equal(cov.consumedOutside[0].t, T0 + 3 * H);
  assert.equal(cov.inRange, 0);
  assert.equal(cov.outOfRange, 1);
});

test('left-closed 下 range.end 上的样本只是被排除，不算问题', () => {
  const spec = specOf();
  const samples = [{ i: 0, t: T0 + 3 * H, value: 7, id: 'end' }];
  const { buckets } = rollupSamples(spec, samples);
  const cov = proveCoverage(spec, samples, buckets);
  assert.equal(cov.clean, true);
  assert.equal(cov.outOfRange, 1);
  assert.deepEqual(cov.consumedOutside, []);
});

test('重叠桶让样本被消费两次', () => {
  const spec = specOf();
  const buckets = [
    ...tile(T0, T0, T0 + 3 * H, H),
    { index: 9, start: T0 + 30 * 60_000, end: T0 + 90 * 60_000, width: H },
  ];
  const samples = [{ i: 0, t: T0 + 45 * 60_000, value: 5, id: 'x' }];
  const cov = proveCoverage(spec, samples, buckets);
  assert.equal(cov.duplicates.length, 1);
  assert.equal(cov.duplicates[0].count, 2);
});

test('空桶被记录（fill=zero 的判断依赖它）', () => {
  const spec = specOf();
  const samples = [{ i: 0, t: T0 + 1000, value: 1, id: 'a' }];
  const { buckets } = rollupSamples(spec, samples);
  const cov = proveCoverage(spec, samples, buckets);
  assert.deepEqual(cov.emptyBuckets, [1, 2]);
});

test('右闭时空桶计数仍然正确（n 与 value 不混淆）', () => {
  const spec = specOf('right-closed');
  const samples = [{ i: 0, t: T0 + H, value: 1, id: 'a' }];
  const { buckets } = rollupSamples(spec, samples);
  assert.deepEqual(buckets.map((b) => b.n), [1, 0, 0]);
  assert.deepEqual(buckets.map((b) => b.value), [1, null, null]);
});
