// 实现路径 A：**逐样本推进状态机**。
// 每个样本找到它所属的桶，喂给该桶的 state，最后 final 出值。
// 这条路径关心的是「样本流怎么被消费」，与 closed.mjs 的「按桶筛样本再算」结构完全不同。
import { bucketIndex, isAligned } from './time.mjs';
import { tile } from './intervals.mjs';

/**
 * 计算每个桶的值（状态机路径）。
 * 返回 { buckets, assigned, orphans }：
 *   buckets[i] = { index, start, end, n, value, state }
 *   assigned   = Map<桶序号, 样本下标数组>
 *   orphans    = 落在网格外的样本下标（含 right-closed 时被挤出网格的第一个样本）
 */
export function rollupSamples(spec, samples) {
  const grid = tile(spec.anchor, spec.start, spec.end, spec.width);
  const byIndex = new Map();
  for (const b of grid) {
    byIndex.set(b.index, { ...b, n: 0, value: null, state: spec.desc.init() });
  }

  const assigned = new Map();
  const orphans = [];

  for (const s of samples) {
    let idx = bucketIndex(s.t, spec.anchor, spec.width);
    // right-closed：桶是 (start, end]，恰好落在 start 上的样本属于**前一个**桶。
    // 这就是「右闭区间」在边界上必然少消费一个点的原因；第一个桶的 start 因此无人认领。
    if (spec.boundary === 'right-closed' && isAligned(s.t, spec.anchor, spec.width)) {
      idx -= 1;
    }
    const bucket = byIndex.get(idx);
    if (!bucket) {
      orphans.push(s.i);
      continue;
    }
    bucket.state = bucket.state ?? spec.desc.init();
    spec.desc.add(bucket.state, s.value);
    bucket.n += 1;
    if (!assigned.has(idx)) assigned.set(idx, []);
    assigned.get(idx).push(s.i);
  }

  const buckets = [...byIndex.values()]
    .sort((a, b) => a.index - b.index)
    .map((b) => {
      let value = spec.desc.final(b.state);
      if (value === null && spec.fill === 'zero') value = 0;
      return { index: b.index, start: b.start, end: b.end, n: b.n, value, state: b.state };
    });

  return { buckets, assigned, orphans };
}

/**
 * 把桶按父层宽度合并（state 路径）。
 * fromWidth / toWidth 必须显式传：`b.index` 是**相对当前层**的序号，
 * 用 spec.width 去换算会把第二层之后的每一层都算错（这个错在单层测试里永远看不到）。
 */
export function mergeBuckets(spec, buckets, fromWidth, toWidth) {
  const desc = spec.desc;
  if (!desc.stateMergeable) {
    throw new Error(`${spec.aggregate} 的 state 不可合并：${desc.explain}`);
  }
  if (toWidth % fromWidth !== 0) {
    throw new Error(`父层宽度 ${toWidth} 不是子层 ${fromWidth} 的整数倍`);
  }
  const groups = new Map();
  for (const b of buckets) {
    const parent = Math.floor((b.index * fromWidth) / toWidth);
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(b);
  }
  const out = [];
  for (const parent of [...groups.keys()].sort((a, b) => a - b)) {
    const members = groups.get(parent);
    const merged = members.reduce((acc, b) => desc.merge(acc, b.state ?? desc.init()), desc.init());
    const value = desc.final(merged) ?? (spec.fill === 'zero' ? 0 : null);
    out.push({
      index: parent,
      start: spec.anchor + parent * toWidth,
      end: spec.anchor + (parent + 1) * toWidth,
      n: members.reduce((a, b) => a + b.n, 0),
      value,
      state: merged,
    });
  }
  return out;
}
