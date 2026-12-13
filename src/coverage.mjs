// 覆盖证明：每个在范围内的样本必须被**恰好一个**桶消费。
// 这是本项目唯一一条不依赖业务语义的硬判据 —— 它只谈「点被算了几次」，不谈值对不对。
import { checkTiling, consumptionCounts, findOverlaps } from './intervals.mjs';

/**
 * @returns {{
 *   inRange:number, outOfRange:number, orphans:number[],
 *   gaps:Array<{i:number,t:number,value:any}>,
 *   duplicates:Array<{i:number,t:number,value:any,count:number}>,
 *   consumedOutside:Array<{i:number,t:number,value:any,count:number}>,
 *   tiling:Array<object>, overlaps:Array<object>, emptyBuckets:number[],
 *   counts:number[], clean:boolean
 * }}
 */
export function proveCoverage(spec, samples, buckets) {
  const times = samples.map((s) => s.t);
  const counts = consumptionCounts(buckets, times, spec.boundary);

  const gaps = [];
  const duplicates = [];
  const consumedOutside = [];
  let inRange = 0;
  let outOfRange = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const isIn = s.t >= spec.start && s.t < spec.end;
    if (isIn) inRange += 1;
    else outOfRange += 1;

    if (isIn && counts[i] === 0) gaps.push({ i: s.i, t: s.t, value: s.value });
    else if (isIn && counts[i] > 1) duplicates.push({ i: s.i, t: s.t, value: s.value, count: counts[i] });
    else if (!isIn && counts[i] > 0) {
      consumedOutside.push({ i: s.i, t: s.t, value: s.value, count: counts[i] });
    }
  }

  const tiling = checkTiling(buckets);
  const overlaps = findOverlaps(buckets);
  const emptyBuckets = buckets.filter((b) => b.n === 0).map((b) => b.index);

  return {
    inRange,
    outOfRange,
    orphans: samples.filter((s) => s.t < spec.start || s.t >= spec.end).map((s) => s.i),
    gaps,
    duplicates,
    consumedOutside,
    tiling,
    overlaps,
    emptyBuckets,
    counts,
    clean: gaps.length === 0 && duplicates.length === 0 && consumedOutside.length === 0
      && tiling.length === 0 && overlaps.length === 0,
  };
}
