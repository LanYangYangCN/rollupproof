// 叶子模块：聚合函数的代数性质。零内部 import。
//
// 本模块只回答一个问题：**这个聚合能不能跨桶合并**。
// 它区分两个不同的「能合并」，混为一谈是本领域最常见的错误来源：
//   valueMergeable —— 只拿「已发布的桶值」能不能算出合并后的值（报表/看板拿到的就是这些）
//   stateMergeable —— 拿「桶的内部状态」能不能算出合并后的值（预聚合表若能存 state 就行）
// avg 是最典型的例子：stateMergeable = true（存 sum+count 即可），valueMergeable = false
// （只存 avg 就不行）。把这两件事压成一个布尔值，工具就会给出「avg 可以合并」的错误建议。

export const PERCENTILE_METHOD = 'nearest-rank: idx = ceil(p/100 * n) - 1';

export class AggregateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AggregateError';
  }
}

function numeric(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AggregateError(`${name} 只接受有限数字，收到 ${JSON.stringify(value)}`);
  }
  return value;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

const REGISTRY = new Map();

function define(desc) {
  REGISTRY.set(desc.name, Object.freeze(desc));
}

define({
  name: 'sum',
  kind: 'additive',
  deviationModel: 'additive',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['s', 'n'],
  init: () => ({ s: 0, n: 0 }),
  add: (st, v) => {
    st.s += numeric(v, 'sum');
    st.n += 1;
  },
  merge: (a, b) => ({ s: a.s + b.s, n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.s),
  explain: '加法可合并：合并后的和等于各桶和之和',
});

define({
  name: 'count',
  kind: 'additive',
  deviationModel: 'additive',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['n'],
  init: () => ({ n: 0 }),
  add: (st, v) => {
    numeric(v, 'count');
    st.n += 1;
  },
  merge: (a, b) => ({ n: a.n + b.n }),
  final: (st) => st.n,
  explain: '计数可合并：合并后的计数等于各桶计数之和',
});

define({
  name: 'min',
  kind: 'extreme',
  deviationModel: 'coverage-only',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['v', 'n'],
  init: () => ({ v: null, n: 0 }),
  add: (st, v) => {
    const x = numeric(v, 'min');
    st.v = st.v === null ? x : Math.min(st.v, x);
    st.n += 1;
  },
  merge: (a, b) => ({ v: a.v === null ? b.v : b.v === null ? a.v : Math.min(a.v, b.v), n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.v),
  explain: '极值可合并：合并后的最小值等于各桶最小值的最小值',
});

define({
  name: 'max',
  kind: 'extreme',
  deviationModel: 'coverage-only',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['v', 'n'],
  init: () => ({ v: null, n: 0 }),
  add: (st, v) => {
    const x = numeric(v, 'max');
    st.v = st.v === null ? x : Math.max(st.v, x);
    st.n += 1;
  },
  merge: (a, b) => ({ v: a.v === null ? b.v : b.v === null ? a.v : Math.max(a.v, b.v), n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.v),
  explain: '极值可合并：合并后的最大值等于各桶最大值中的最大者',
});

define({
  name: 'avg',
  kind: 'nonadditive',
  deviationModel: 'weight',
  valueMergeable: false,
  stateMergeable: true,
  stateFields: ['s', 'n'],
  init: () => ({ s: 0, n: 0 }),
  add: (st, v) => {
    st.s += numeric(v, 'avg');
    st.n += 1;
  },
  merge: (a, b) => ({ s: a.s + b.s, n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.s / st.n),
  explain: '均值只有带 count 权重才能合并；只存 avg 时合并会算成「均值的均值」',
});

define({
  name: 'first',
  kind: 'order',
  deviationModel: 'coverage-only',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['v', 'n'],
  init: () => ({ v: null, n: 0 }),
  add: (st, v) => {
    const x = numeric(v, 'first');
    if (st.n === 0) st.v = x;
    st.n += 1;
  },
  merge: (a, b) => ({ v: a.n === 0 ? b.v : a.v, n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.v),
  explain: '首值可合并：合并后的首值等于时间上更早那个桶的首值',
});

define({
  name: 'last',
  kind: 'order',
  deviationModel: 'coverage-only',
  valueMergeable: true,
  stateMergeable: true,
  stateFields: ['v', 'n'],
  init: () => ({ v: null, n: 0 }),
  add: (st, v) => {
    st.v = numeric(v, 'last');
    st.n += 1;
  },
  merge: (a, b) => ({ v: b.n === 0 ? a.v : b.v, n: a.n + b.n }),
  final: (st) => (st.n === 0 ? null : st.v),
  explain: '末值可合并：合并后的末值等于时间上更晚那个桶的末值',
});

for (const [name, p] of [
  ['p50', 50],
  ['p95', 95],
  ['p99', 99],
]) {
  define({
    name,
    kind: 'nonadditive',
    deviationModel: 'none',
    valueMergeable: false,
    stateMergeable: false,
    stateFields: ['values'],
    percentile: p,
    init: () => ({ values: [] }),
    add: (st, v) => {
      st.values.push(numeric(v, name));
    },
    merge: () => {
      throw new AggregateError(`${name} 不可合并：精确分位数需要看到全部原始值`);
    },
    final: (st) => percentile([...st.values].sort((a, b) => a - b), p),
    explain: `精确 ${name} 不可合并：合并后的分位数不能由各桶分位数推出`,
  });
}

define({
  name: 'count_distinct',
  kind: 'nonadditive',
  deviationModel: 'none',
  valueMergeable: false,
  stateMergeable: false,
  stateFields: ['values'],
  init: () => ({ values: [] }),
  add: (st, v) => {
    if (v === undefined || v === null) throw new AggregateError('count_distinct 不接受 null/undefined');
    st.values.push(v);
  },
  merge: () => {
    throw new AggregateError('count_distinct 不可合并：需要看到全部原始值');
  },
  final: (st) => new Set(st.values).size,
  explain: '去重计数不可合并：各桶的去重集合可能有交集',
});

export function getAggregate(name) {
  const desc = REGISTRY.get(name);
  if (!desc) {
    throw new AggregateError(`未知聚合 "${name}"，可选：${[...REGISTRY.keys()].join(', ')}`);
  }
  return desc;
}

export function listAggregates() {
  return [...REGISTRY.values()].map((d) => ({
    name: d.name,
    kind: d.kind,
    deviationModel: d.deviationModel,
    valueMergeable: d.valueMergeable,
    stateMergeable: d.stateMergeable,
    stateFields: [...d.stateFields],
    explain: d.explain,
  }));
}

/** 用「已发布的桶值」合并（不做任何 state 假设）。不可合并时抛错。 */
export function mergeValues(name, values) {
  const desc = getAggregate(name);
  const clean = values.filter((v) => v !== null && v !== undefined);
  if (!desc.valueMergeable) {
    throw new AggregateError(`${name} 的值不可合并：${desc.explain}`);
  }
  if (clean.length === 0) return null;
  switch (name) {
    case 'sum':
      return clean.reduce((a, b) => a + b, 0);
    case 'count':
      return clean.reduce((a, b) => a + b, 0);
    case 'min':
      return Math.min(...clean);
    case 'max':
      return Math.max(...clean);
    case 'first':
      return clean[0];
    case 'last':
      return clean[clean.length - 1];
    default:
      throw new AggregateError(`${name} 没有值合并实现`);
  }
}

/** 用「桶的 state」合并。不可合并时抛错。 */
export function mergeStates(name, states) {
  const desc = getAggregate(name);
  if (!desc.stateMergeable) throw new AggregateError(`${name} 的 state 不可合并：${desc.explain}`);
  const usable = states.filter((s) => s && typeof s === 'object');
  if (usable.length === 0) return desc.init();
  return usable.reduce((acc, s) => desc.merge(acc, s), desc.init());
}

/**
 * 「均值的均值」反例：两个桶的样本数不同、均值也不同时，
 * 未加权的均值之均值必然偏离真实均值。返回的 deviation 是**精确值**，不是估计。
 */
export function avgOfAvgsCounterexample() {
  const a = [0];
  const b = [10, 10, 10];
  const meanA = a.reduce((x, y) => x + y, 0) / a.length;
  const meanB = b.reduce((x, y) => x + y, 0) / b.length;
  const naive = (meanA + meanB) / 2;
  const truth = [...a, ...b].reduce((x, y) => x + y, 0) / (a.length + b.length);
  return { buckets: [a, b], meanA, meanB, naive, truth, deviation: naive - truth };
}

/**
 * 分位数不可合并的**可执行反例**。
 *
 * 注意这里要证的命题不能写成「两个桶 p95 相同、合并后不同」—— 那个命题在 nearest-rank
 * 定义下**是假的**：若 p95(A)=p95(B)=v，则 A∪B 的 p95 必然还是 v。
 * 真正要证的是：**只凭已发布的 p95（哪怕两个桶的 p95 完全相同）无法确定合并后的 p95**。
 * 所以见证必须是「两对桶，各自的 p95 完全一样，合并结果却不同」。
 */
export function findPercentileMergeCounterexample({ p = 95, maxLow = 60, maxHigh = 12 } = {}) {
  const LOW = 1;
  const HIGH = 9;
  const candidates = [];
  for (let lo = 0; lo <= maxLow; lo += 1) {
    for (let hi = 0; hi <= maxHigh; hi += 1) {
      if (lo + hi === 0) continue;
      const values = [...new Array(lo).fill(LOW), ...new Array(hi).fill(HIGH)];
      candidates.push({ values, p: percentile([...values].sort((a, b) => a - b), p) });
    }
  }
  const byValue = new Map();
  for (const c of candidates) {
    if (!byValue.has(c.p)) byValue.set(c.p, []);
    const bucket = byValue.get(c.p);
    if (bucket.length < 24) bucket.push(c.values);
  }
  // 优先用样本量大的见证：小到只有 1 个元素的「反例」虽然成立，但读者会以为是构造出来的巧合。
  for (const bucket of byValue.values()) bucket.sort((x, y) => y.length - x.length);

  for (const pa of [...byValue.keys()].sort((a, b) => a - b)) {
    for (const pb of [...byValue.keys()].sort((a, b) => a - b)) {
      const seen = new Map();
      for (const a of byValue.get(pa)) {
        for (const b of byValue.get(pb)) {
          const merged = [...a, ...b].sort((x, y) => x - y);
          const pm = percentile(merged, p);
          if (!seen.has(pm)) seen.set(pm, { a, b, merged, pMerged: pm });
          if (seen.size >= 2) {
            const [w1, w2] = [...seen.values()];
            return { p, pA: pa, pB: pb, witnesses: [w1, w2] };
          }
        }
      }
    }
  }
  return null;
}
