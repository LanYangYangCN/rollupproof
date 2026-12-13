// 叶子模块：区间算术与桶平铺。零内部 import。
// 这里只处理「哪些区间覆盖了哪些点」，不关心值、不关心聚合。

/**
 * 按 [start, end) 平铺出桶。最后一个桶可能越出 end —— 这是有意的：
 * 桶是**网格**，网格不因查询范围而改变。范围裁剪是覆盖判定的事，不是网格的事。
 * 把两者混在一起，就会出现「同一天按不同时间窗查询得到不同的桶边界」这种最坏情况。
 */
export function tile(anchor, start, end, width) {
  if (!(width > 0)) throw new Error(`桶宽必须为正：${width}`);
  if (!(end > start)) throw new Error(`范围必须 end > start：start=${start} end=${end}`);
  const first = Math.floor((start - anchor) / width);
  const last = Math.ceil((end - anchor) / width) - 1;
  const out = [];
  for (let i = first; i <= last; i += 1) {
    out.push({ index: i, start: anchor + i * width, end: anchor + (i + 1) * width, width });
  }
  return out;
}

/** 半开 [s,e) 或 左开右闭 (s,e]。 */
export function contains(bucket, t, boundary) {
  if (boundary === 'right-closed') return t > bucket.start && t <= bucket.end;
  return t >= bucket.start && t < bucket.end;
}

/** 桶平铺的自检：相邻桶必须首尾相接（无缺口、无重叠）。返回问题列表。 */
export function checkTiling(buckets) {
  const problems = [];
  const sorted = [...buckets].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (cur.start > prev.end) {
      problems.push({ kind: 'gap', at: prev.end, size: cur.start - prev.end, from: prev, to: cur });
    } else if (cur.start < prev.end) {
      problems.push({ kind: 'overlap', at: cur.start, size: prev.end - cur.start, from: prev, to: cur });
    }
  }
  return problems;
}

/** 桶之间两两重叠（不只看相邻）。重叠会让同一样本被消费两次。 */
export function findOverlaps(buckets) {
  const sorted = [...buckets].sort((a, b) => a.start - b.start);
  const out = [];
  let reach = null;
  for (const b of sorted) {
    if (reach && b.start < reach.end) {
      out.push({ a: reach, b, size: Math.min(reach.end, b.end) - b.start });
      if (b.end > reach.end) reach = b;
    } else {
      reach = b;
    }
  }
  return out;
}

/**
 * 每个样本被多少个桶消费。返回 counts 数组（与 times 同序）。
 * 复杂度 O(n·b)：这是**证明工具**，输入是测试规模的样本集，不做流式优化。
 * 优化会让「样本恰好落在边界」这种单点事实被分块逻辑掩盖，得不偿失。
 */
export function consumptionCounts(buckets, times, boundary) {
  const counts = new Array(times.length).fill(0);
  for (let i = 0; i < times.length; i += 1) {
    const t = times[i];
    let c = 0;
    for (const b of buckets) {
      if (contains(b, t, boundary)) c += 1;
    }
    counts[i] = c;
  }
  return counts;
}

/** 桶覆盖的时长总和 / 网格应有的时长 —— 用来发现「桶宽不一致」。 */
export function tiledSpan(buckets) {
  if (buckets.length === 0) return 0;
  const starts = buckets.map((b) => b.start);
  const ends = buckets.map((b) => b.end);
  return Math.max(...ends) - Math.min(...starts);
}
