// 实现路径 B：**按桶筛样本，再用数组公式直接算**。
// 与 rollup.mjs 零共享代码（连「样本属于哪个桶」的判定都单独写一遍），
// 目的是让两条路径的错误不相关：状态机写错和 reduce 写错同时发生的概率远低于任一单独出错。
import { tile } from './intervals.mjs';

function inBucket(t, start, end, boundary) {
  if (boundary === 'right-closed') return t > start && t <= end;
  return t >= start && t < end;
}

function pickValues(spec, samples, start, end) {
  const picked = [];
  for (const s of samples) {
    if (inBucket(s.t, start, end, spec.boundary)) picked.push(s);
  }
  return picked;
}

function nearestRank(sortedNumbers, p) {
  const idx = Math.ceil((p / 100) * sortedNumbers.length) - 1;
  return sortedNumbers[Math.max(0, Math.min(sortedNumbers.length - 1, idx))];
}

function directValue(spec, picked) {
  if (picked.length === 0) return spec.fill === 'zero' ? 0 : null;
  const nums = picked.map((s) => s.value);
  switch (spec.aggregate) {
    case 'sum':
      return nums.reduce((a, b) => a + b, 0);
    case 'count':
      return nums.length;
    case 'min':
      return nums.reduce((a, b) => (b < a ? b : a));
    case 'max':
      return nums.reduce((a, b) => (b > a ? b : a));
    case 'avg':
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'first': {
      const ordered = [...picked].sort((a, b) => a.t - b.t || a.i - b.i);
      return ordered[0].value;
    }
    case 'last': {
      const ordered = [...picked].sort((a, b) => a.t - b.t || a.i - b.i);
      return ordered[ordered.length - 1].value;
    }
    case 'p50':
      return nearestRank([...nums].sort((a, b) => a - b), 50);
    case 'p95':
      return nearestRank([...nums].sort((a, b) => a - b), 95);
    case 'p99':
      return nearestRank([...nums].sort((a, b) => a - b), 99);
    case 'count_distinct':
      return new Set(nums).size;
    default:
      throw new Error(`closed.mjs 没有 ${spec.aggregate} 的实现`);
  }
}

/** 独立算一遍每桶的值。形状与 rollupSamples 的输出对齐，便于逐桶比对。 */
export function directBuckets(spec, samples) {
  return tile(spec.anchor, spec.start, spec.end, spec.width).map((b) => {
    const picked = pickValues(spec, samples, b.start, b.end);
    return { index: b.index, start: b.start, end: b.end, n: picked.length, value: directValue(spec, picked) };
  });
}

/** 全量直接聚合（不分桶）—— 分解恒等式的「真值」一侧。 */
export function directTotal(spec, samples) {
  const picked = samples.filter((s) => s.t >= spec.start && s.t < spec.end);
  const fake = { ...spec, start: spec.start, end: spec.end };
  return { value: directValue(fake, picked), n: picked.length, values: picked.map((s) => s.value) };
}
