import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tile, contains, checkTiling, findOverlaps, consumptionCounts } from '../src/intervals.mjs';

const A = 1_000_000;
const W = 60_000;

test('tile 覆盖整个范围且边界严格相接', () => {
  const buckets = tile(A, A, A + 3 * W, W);
  assert.equal(buckets.length, 3);
  assert.deepEqual(buckets.map((b) => b.start), [A, A + W, A + 2 * W]);
  assert.deepEqual(buckets.map((b) => b.end), [A + W, A + 2 * W, A + 3 * W]);
  assert.equal(checkTiling(buckets).length, 0);
});

test('tile 不因查询窗口改变网格：起点不在网格上时仍按网格对齐', () => {
  const buckets = tile(A, A + 30_000, A + 90_000, W);
  assert.deepEqual(buckets.map((b) => b.start), [A, A + W]);
});

test('tile 拒绝非法参数', () => {
  assert.throws(() => tile(A, A, A, W), /end > start/);
  assert.throws(() => tile(A, A, A + W, 0), /桶宽必须为正/);
});

test('contains 的两种边界语义', () => {
  const b = { start: A, end: A + W };
  assert.equal(contains(b, A, 'left-closed'), true);
  assert.equal(contains(b, A + W, 'left-closed'), false);
  assert.equal(contains(b, A, 'right-closed'), false);
  assert.equal(contains(b, A + W, 'right-closed'), true);
  assert.equal(contains(b, A + 1, 'right-closed'), true);
});

test('checkTiling 能同时抓到缺口与重叠', () => {
  const gap = checkTiling([
    { start: 0, end: 10 },
    { start: 20, end: 30 },
  ]);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].kind, 'gap');
  assert.equal(gap[0].size, 10);

  const overlap = checkTiling([
    { start: 0, end: 15 },
    { start: 10, end: 20 },
  ]);
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].kind, 'overlap');
  assert.equal(overlap[0].size, 5);
});

test('findOverlaps 能抓到非相邻的重叠', () => {
  const found = findOverlaps([
    { start: 0, end: 100 },
    { start: 50, end: 60 },
    { start: 200, end: 300 },
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].size, 10);
});

test('consumptionCounts：正常平铺时每个点恰好 1 次', () => {
  const buckets = tile(A, A, A + 2 * W, W);
  const counts = consumptionCounts(buckets, [A, A + 1, A + W, A + 2 * W - 1], 'left-closed');
  assert.deepEqual(counts, [1, 1, 1, 1]);
});

test('consumptionCounts：右闭会丢掉每个桶的起点', () => {
  const buckets = tile(A, A, A + 2 * W, W);
  const counts = consumptionCounts(buckets, [A, A + W], 'right-closed');
  assert.deepEqual(counts, [0, 1], '第一个点无人认领，第二个点被前一个桶闭进来');
});

test('consumptionCounts：重叠区间会让同一个点被算两次', () => {
  const buckets = [
    { start: 0, end: 20 },
    { start: 10, end: 30 },
  ];
  const counts = consumptionCounts(buckets, [5, 15, 25], 'left-closed');
  assert.deepEqual(counts, [1, 2, 1]);
});
