// 保真与偏差分解。
// 三件事：
//   1) 双实现互证（状态机 vs 直接聚合）—— 不一致就弃权，因为「证据本身不可信」
//   2) 已发布值与明细比对（可选）—— 这是真实审计场景：预聚合表 vs 明细表
//   3) 偏差分解恒等式 —— 把「差多少」拆成「为什么差」，且各分项之和必须精确等于总差
import { directBuckets, directTotal } from './closed.mjs';

const REL_TOL = 1e-9;
const ABS_TOL = 1e-12;

export function nearlyEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  const diff = Math.abs(a - b);
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return diff <= ABS_TOL || diff <= REL_TOL * scale;
}

/** 双实现逐桶比对。返回 { checked, mismatches }。 */
export function crossCheck(spec, samples, rollupBuckets) {
  const direct = directBuckets(spec, samples);
  const byIndex = new Map(rollupBuckets.map((b) => [b.index, b]));
  const mismatches = [];
  let checked = 0;
  for (const d of direct) {
    const r = byIndex.get(d.index);
    if (!r) {
      mismatches.push({ index: d.index, reason: 'missing', rollup: null, direct: d.value });
      continue;
    }
    checked += 1;
    if (r.n !== d.n) {
      mismatches.push({ index: d.index, reason: 'count', rollupN: r.n, directN: d.n });
      continue;
    }
    if (!nearlyEqual(r.value, d.value)) {
      mismatches.push({ index: d.index, reason: 'value', rollup: r.value, direct: d.value });
    }
  }
  return { checked, mismatches, direct };
}

/** 已发布桶值 vs 明细。published 形如 [{ start, value }] 或 [{ index, value }]。 */
export function comparePublished(spec, samples, published) {
  const direct = directBuckets(spec, samples);
  const byIndex = new Map(direct.map((b) => [b.index, b]));
  const byStart = new Map(direct.map((b) => [b.start, b]));
  const mismatches = [];
  const unknown = [];
  let checked = 0;

  for (const p of published) {
    let target = null;
    if (p.index !== undefined) target = byIndex.get(p.index);
    else if (p.start !== undefined) target = byStart.get(p.start);
    if (!target) {
      unknown.push(p);
      continue;
    }
    checked += 1;
    if (!nearlyEqual(p.value, target.value)) {
      mismatches.push({ index: target.index, start: target.start, published: p.value, direct: target.value });
    }
  }
  return { checked, mismatches, unknown };
}

/**
 * 偏差分解恒等式。
 *
 * additive（sum / count）：对**任意**覆盖状态精确成立
 *   total = dup + gap + extra
 *   dup   = Σ_{c_i>1} (c_i-1)·v_i          同一份数据被多算了几次
 *   gap   = -Σ_{c_i=0, 在范围内} v_i        本该算却没算
 *   extra = Σ_{不在范围内但被消费} c_i·v_i   越界被算了进来
 *
 * weight（avg）：只在覆盖干净时成立（否则先修覆盖，值比较无意义）
 *   total = Σ_b (1/B - n_b/N)·mean_b        「均值的均值」的权重误差，逐桶可归因
 *
 * coverage-only（min/max/first/last）：偏差只能由覆盖造成，不存在可加分解
 * none（分位数 / 去重计数）：不可比较，给反例而不是给数字
 */
export function decompose(spec, samples, rollupBuckets, coverage, opts = {}) {
  const model = spec.desc.deviationModel;
  const truth = directTotal(spec, samples);
  const rollupTotal = rollupBuckets.reduce((acc, b) => {
    if (b.value === null || b.value === undefined) return acc;
    if (typeof b.value !== 'number') return acc;
    return acc + b.value;
  }, 0);

  if (model === 'additive') {
    let dup = 0;
    let gap = 0;
    let extra = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      const c = coverage.counts[i];
      const isIn = s.t >= spec.start && s.t < spec.end;
      // count 的每一份贡献是 1，不是样本自己的值。用 s.value 会让 count 的分解恒等式失效
      // （而且失效得很隐蔽：只有当样本值不等于 1 时才错）。
      const v = spec.aggregate === 'count' ? 1 : typeof s.value === 'number' ? s.value : 0;
      if (isIn && c > 1) dup += (c - 1) * v;
      if (isIn && c === 0) gap -= v;
      if (!isIn && c > 0) extra += c * v;
    }
    const total = rollupTotal - (typeof truth.value === 'number' ? truth.value : 0);
    const parts = { duplicate: dup, gap, outside: extra };
    const residual = total - (dup + gap + extra);
    // 审计模式（拿着一张真实的预聚合表）下，覆盖三项解释不了的差额只能是「表里写错了」。
    // 这不是分解失败，而是分解的第四项 —— 记成 dataError 而不是残差，
    // 否则一张手改过的表会把「值写错」报成「证据不可信」，用户会去查一个不存在的统计错误。
    let closed = nearlyEqual(total, dup + gap + extra);
    if (!closed && opts.allowDataError) {
      parts.dataError = residual;
      closed = true;
    }
    return {
      model,
      closed,
      total,
      parts,
      rollupTotal,
      directTotal: truth.value,
      residual: closed ? 0 : residual,
    };
  }

  if (model === 'weight') {
    if (!coverage.clean) {
      return {
        model,
        closed: false,
        reason: '覆盖不干净时「均值的均值」偏差无法归因到权重，请先修覆盖',
        total: null,
        parts: null,
      };
    }
    // 分母是「有值的桶」，不是「有样本的桶」：fill=zero 会把空桶变成 0 并算进分母，
    // 而分析师看到的正是「有值的那些桶的均值」。用 n>0 过滤会把补零的影响算丢，
    // 于是 RP032 报了「补零拉低均值」而分解却显示残差 0 —— 两处口径必须一致。
    const nonEmpty = rollupBuckets.filter((b) => b.value !== null && b.value !== undefined);
    const B = nonEmpty.length;
    const N = nonEmpty.reduce((a, b) => a + b.n, 0);
    if (B === 0 || N === 0) {
      return { model, closed: true, total: 0, parts: { weight: 0 }, rollupTotal: null, directTotal: null, residual: 0 };
    }
    const naive = nonEmpty.reduce((a, b) => a + b.value, 0) / B;
    const truthValue = truth.value;
    let weight = 0;
    const perBucket = [];
    for (const b of nonEmpty) {
      const contribution = (1 / B - b.n / N) * b.value;
      weight += contribution;
      perBucket.push({ index: b.index, mean: b.value, n: b.n, weight: 1 / B, truthWeight: b.n / N, contribution });
    }
    const total = naive - truthValue;
    const residual = total - weight;
    return {
      model,
      closed: nearlyEqual(total, weight),
      total,
      parts: { weight },
      perBucket,
      rollupTotal: naive,
      directTotal: truthValue,
      residual: nearlyEqual(total, weight) ? 0 : residual,
    };
  }

  return {
    model,
    closed: null,
    reason: model === 'coverage-only'
      ? `${spec.aggregate} 是极值/序相关聚合：偏差只能由覆盖造成，不存在可加分解`
      : `${spec.aggregate} 不可合并，也不存在「合并后应等于多少」这个真值`,
    total: null,
    parts: null,
  };
}
