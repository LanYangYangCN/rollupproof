// 层级一致性：低层 → 高层的合并必须与「直接从明细按高层宽度算」得到同一个答案。
//   path A：按**实际会被使用的那条路**合并（值可合并就走值，否则走 state）
//   path B：直接从明细重算
// 两条路径不等，说明「预聚合表 + 高层查询」与「明细直查」会给出两个数 —— 报表对不上的根源。
//
// 为什么 path A 要按 valueMergeable 分叉：看板拿到的只有已发布的值，它不会去碰 state。
// 若只在 state 上做层级验证，`min + fill=zero` 这种「值路径会算成 0、state 路径却正确」
// 的缺陷就永远测不出来 —— 而这正是真实事故的形态。
import { directBuckets } from './closed.mjs';
import { mergeValues } from './aggregates.mjs';
import { nearlyEqual } from './fidelity.mjs';

function groupByParent(buckets, fromWidth, toWidth) {
  const groups = new Map();
  for (const b of buckets) {
    const parent = Math.floor((b.index * fromWidth) / toWidth);
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(b);
  }
  return groups;
}

/**
 * @returns {{applicable:boolean, reason?:string, blocked?:boolean, levels?:Array<object>, mismatches?:Array<object>, clean?:boolean, path?:string}}
 */
export function proveHierarchy(spec, samples, baseBuckets) {
  if (!spec.layers) {
    return { applicable: false, reason: 'spec 未声明 layers，跳过层级一致性' };
  }
  if (spec.layers[0] !== spec.width) {
    return {
      applicable: false,
      reason: `layers[0]（${spec.layers[0]}ms）必须等于 rollup.width（${spec.width}ms）`,
    };
  }

  const path = spec.desc.valueMergeable ? 'value' : 'state';
  const levels = [];
  const mismatches = [];
  let current = baseBuckets;
  let currentWidth = spec.layers[0];

  for (let i = 1; i < spec.layers.length; i += 1) {
    const parentWidth = spec.layers[i];
    if (parentWidth % currentWidth !== 0) {
      return {
        applicable: true,
        blocked: true,
        reason: `父层宽度 ${parentWidth}ms 不是子层 ${currentWidth}ms 的整数倍`,
        levels,
        mismatches: [],
        clean: false,
        path,
      };
    }

    const groups = groupByParent(current, currentWidth, parentWidth);
    const merged = [];
    try {
      for (const parent of [...groups.keys()].sort((a, b) => a - b)) {
        const members = groups.get(parent);
        let value;
        let state = null;
        if (path === 'value') {
          value = mergeValues(spec.aggregate, members.map((b) => b.value));
          if (value === null && spec.fill === 'zero') value = 0;
        } else {
          state = members.reduce((acc, b) => spec.desc.merge(acc, b.state ?? spec.desc.init()), spec.desc.init());
          value = spec.desc.final(state) ?? (spec.fill === 'zero' ? 0 : null);
        }
        merged.push({
          index: parent,
          start: spec.anchor + parent * parentWidth,
          end: spec.anchor + (parent + 1) * parentWidth,
          n: members.reduce((a, b) => a + b.n, 0),
          value,
          state,
        });
      }
    } catch (err) {
      return { applicable: true, blocked: true, reason: err.message, levels, mismatches: [], clean: false, path };
    }

    const direct = directBuckets({ ...spec, width: parentWidth }, samples);
    const byIndex = new Map(merged.map((b) => [b.index, b]));
    let checked = 0;
    let levelMismatch = 0;
    for (const d of direct) {
      const m = byIndex.get(d.index);
      if (!m) {
        mismatches.push({ level: i, index: d.index, reason: 'missing', direct: d.value });
        levelMismatch += 1;
        continue;
      }
      checked += 1;
      if (m.n !== d.n) {
        mismatches.push({ level: i, index: d.index, reason: 'count', mergedN: m.n, directN: d.n });
        levelMismatch += 1;
      } else if (!nearlyEqual(m.value, d.value)) {
        mismatches.push({ level: i, index: d.index, reason: 'value', merged: m.value, direct: d.value });
        levelMismatch += 1;
      }
    }
    levels.push({ width: parentWidth, fromWidth: currentWidth, buckets: merged.length, checked, mismatches: levelMismatch });
    current = merged;
    currentWidth = parentWidth;
  }

  return { applicable: true, path, levels, mismatches, clean: mismatches.length === 0 };
}
