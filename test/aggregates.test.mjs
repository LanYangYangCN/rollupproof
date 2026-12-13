import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getAggregate,
  listAggregates,
  mergeValues,
  mergeStates,
  avgOfAvgsCounterexample,
  findPercentileMergeCounterexample,
  AggregateError,
} from '../src/aggregates.mjs';

function run(name, values) {
  const d = getAggregate(name);
  const st = d.init();
  for (const v of values) d.add(st, v);
  return d.final(st);
}

test('每个聚合的基本结果', () => {
  assert.equal(run('sum', [1, 2, 3]), 6);
  assert.equal(run('count', [1, 2, 3]), 3);
  assert.equal(run('min', [3, 1, 2]), 1);
  assert.equal(run('max', [3, 1, 2]), 3);
  assert.equal(run('avg', [1, 2, 3]), 2);
  assert.equal(run('first', [7, 8, 9]), 7);
  assert.equal(run('last', [7, 8, 9]), 9);
  assert.equal(run('p50', [1, 2, 3, 4]), 2);
  assert.equal(run('p95', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]), 19);
  assert.equal(run('count_distinct', ['a', 'b', 'a']), 2);
});

test('空输入的 final：计数类为 0，其余为 null', () => {
  for (const name of ['sum', 'min', 'max', 'avg', 'first', 'last', 'p50', 'p95']) {
    assert.equal(run(name, []), null, `${name} 空输入应为 null`);
  }
  assert.equal(run('count', []), 0);
  assert.equal(run('count_distinct', []), 0);
});

test('分位数反例：p95 相同的一对桶，合并结果可以不同', () => {
  const ce = findPercentileMergeCounterexample({ p: 95 });
  assert.ok(ce, '必须找到反例');
  assert.equal(ce.witnesses.length, 2);
  const [w1, w2] = ce.witnesses;
  assert.notEqual(w1.pMerged, w2.pMerged, '两对桶的合并结果必须不同');
  // 前提必须真的成立：两对桶各自的 p95 与声明的 pA / pB 一致
  const p95 = (arr) => {
    const s = [...arr].sort((x, y) => x - y);
    return s[Math.ceil(0.95 * s.length) - 1];
  };
  for (const w of ce.witnesses) {
    assert.equal(p95(w.a), ce.pA, 'A 的 p95 必须等于 pA');
    assert.equal(p95(w.b), ce.pB, 'B 的 p95 必须等于 pB');
    assert.equal(p95([...w.a, ...w.b]), w.pMerged, '合并后的 p95 必须等于 pMerged');
  }
});

test('分位数反例是确定性的', () => {
  const a = findPercentileMergeCounterexample({ p: 95 });
  const b = findPercentileMergeCounterexample({ p: 95 });
  assert.deepEqual(a, b);
});

test('mergeValues 只在值可合并时工作', () => {
  assert.equal(mergeValues('sum', [1, 2, 3]), 6);
  assert.equal(mergeValues('min', [5, 2, 9]), 2);
  assert.equal(mergeValues('max', [5, 2, 9]), 9);
  assert.equal(mergeValues('first', [5, 2, 9]), 5);
  assert.equal(mergeValues('last', [5, 2, 9]), 9);
  assert.throws(() => mergeValues('avg', [1, 2]), AggregateError);
  assert.throws(() => mergeValues('p95', [1, 2]), AggregateError);
  assert.throws(() => mergeValues('count_distinct', ['a']), AggregateError);
});

test('mergeStates 对 avg 可用（sum+count）', () => {
  const d = getAggregate('avg');
  const a = d.init();
  d.add(a, 0);
  const b = d.init();
  d.add(b, 10);
  d.add(b, 10);
  d.add(b, 10);
  const merged = d.merge(a, b);
  assert.equal(d.final(merged), 7.5, '真实均值是 30/4=7.5，不是 (0+10)/2');
});

test('mergeStates 对分位数不可用', () => {
  assert.throws(() => mergeStates('p95', []), AggregateError);
});

test('valueMergeable 与 stateMergeable 是两个独立事实', () => {
  const avg = getAggregate('avg');
  assert.equal(avg.valueMergeable, false);
  assert.equal(avg.stateMergeable, true);
  const p95 = getAggregate('p95');
  assert.equal(p95.valueMergeable, false);
  assert.equal(p95.stateMergeable, false);
  const sum = getAggregate('sum');
  assert.equal(sum.valueMergeable, true);
  assert.equal(sum.stateMergeable, true);
});

test('listAggregates 覆盖全部 11 个聚合且字段完整', () => {
  const rows = listAggregates();
  assert.equal(rows.length, 11);
  for (const r of rows) {
    assert.equal(typeof r.valueMergeable, 'boolean');
    assert.equal(typeof r.stateMergeable, 'boolean');
    assert.ok(Array.isArray(r.stateFields));
    assert.ok(r.explain.length > 0);
  }
});

test('未知聚合抛错并列出可选值', () => {
  assert.throws(() => getAggregate('median'), /未知聚合 "median"/);
  assert.throws(() => getAggregate('median'), /sum, count/);
});

test('avgOfAvgsCounterexample 的差值是精确的', () => {
  const ce = avgOfAvgsCounterexample();
  assert.equal(ce.meanA, 0);
  assert.equal(ce.meanB, 10);
  assert.equal(ce.naive, 5);
  assert.equal(ce.truth, 7.5);
  assert.equal(ce.deviation, -2.5);
});

test('分位数反例：旧命题是假的（同 p95 合并后必然相同）', () => {
  // 这条测试锁住一个被推翻的假设：若 p95(A)=p95(B)=v，则 p95(A∪B) 必然还是 v。
  // 所以「两桶分位数相同、合并后不同」永远找不到 —— 反例必须换个命题（见上一条）。
  for (const n of [20, 21, 40, 100]) {
    const a = new Array(n).fill(1);
    const b = new Array(n).fill(1);
    a[a.length - 1] = 100;
    b[b.length - 1] = 100;
    const p95 = (arr) => [...arr].sort((x, y) => x - y)[Math.ceil(0.95 * arr.length) - 1];
    assert.equal(p95(a), p95(b));
    assert.equal(p95([...a, ...b]), p95(a), `n=${n} 时合并结果应当相同`);
  }
});

test('count_distinct 只接受非空值', () => {
  const d = getAggregate('count_distinct');
  assert.throws(() => d.add(d.init(), null), AggregateError);
});
