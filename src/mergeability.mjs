// 可合并性判定 + 可执行反例。
// 这一层不跑数据，只回答「你的预聚合方案在代数上站不站得住」，
// 并且给一个**能被验证**的反例，而不是一句「avg 不能合并」。
import { avgOfAvgsCounterexample, findPercentileMergeCounterexample, getAggregate } from './aggregates.mjs';

const PERCENTILE_P = { p50: 50, p95: 95, p99: 99 };
const MERGE_TABLE_ORDER = ['sum', 'count', 'min', 'max', 'avg', 'first', 'last', 'p50', 'p95', 'p99', 'count_distinct'];

export function counterexampleFor(name) {
  if (name === 'avg') return { kind: 'weight', ...avgOfAvgsCounterexample() };
  if (PERCENTILE_P[name] !== undefined) {
    const found = findPercentileMergeCounterexample({ p: PERCENTILE_P[name] });
    return found ? { kind: 'percentile', ...found } : null;
  }
  if (name === 'count_distinct') {
    return {
      kind: 'distinct',
      buckets: [['a', 'b'], ['b', 'c']],
      pA: 2,
      pB: 2,
      pMerged: 3,
      note: '两桶各报 2，合并后是 3 —— 各桶的去重集合有交集',
    };
  }
  return null;
}

/**
 * @returns {{
 *   name:string, kind:string, valueMergeable:boolean, stateMergeable:boolean,
 *   stateFields:string[], advice:string, counterexample:object|null,
 *   crossLayer:boolean
 * }}
 */
export function assessMergeability(spec) {
  const desc = spec.desc;
  const crossLayer = Array.isArray(spec.layers) && spec.layers.length > 1;

  let advice;
  if (desc.valueMergeable && desc.stateMergeable) {
    advice = `可以直接把各桶的 ${spec.aggregate} 值合并，无需额外状态`;
  } else if (!desc.valueMergeable && desc.stateMergeable) {
    advice = `不要存 ${spec.aggregate}，改存 state（${desc.stateFields.join(' + ')}），合并后再算 ${spec.aggregate}`;
  } else {
    advice = `${spec.aggregate} 不可合并：预聚合表必须保留原始值（或改用 t-digest / HLL 这类可合并的近似结构）`;
  }

  return {
    name: spec.aggregate,
    kind: desc.kind,
    valueMergeable: desc.valueMergeable,
    stateMergeable: desc.stateMergeable,
    stateFields: [...desc.stateFields],
    advice,
    counterexample: desc.valueMergeable ? null : counterexampleFor(spec.aggregate),
    crossLayer,
  };
}

/** 全部聚合的可合并性一览（CLI 的 merge 子命令用）。 */
export function mergeabilityTable() {
  return MERGE_TABLE_ORDER.map((name) => {
    const d = getAggregate(name);
    return {
      name,
      kind: d.kind,
      valueMergeable: d.valueMergeable,
      stateMergeable: d.stateMergeable,
      stateFields: [...d.stateFields],
    };
  });
}
