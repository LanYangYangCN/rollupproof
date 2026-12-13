// 编排层：把五个证明义务跑一遍，合成结论。
// 顺序即因果：input → 覆盖 → 可合并性 → 层级 → 保真。
// 覆盖坏了，保真必然坏；报告里第一条必须是根因，否则用户会去修一个不存在的值计算问题。
import { rollupSamples } from './rollup.mjs';
import { proveCoverage } from './coverage.mjs';
import { crossCheck, comparePublished, decompose } from './fidelity.mjs';
import { assessMergeability } from './mergeability.mjs';
import { proveHierarchy } from './hierarchy.mjs';
import { rule, SEVERITY, VERDICTS, EXIT_CODES } from './rules.mjs';
import { isAligned, formatDuration } from './time.mjs';

function makeFinding(code, message, detail) {
  const r = rule(code);
  return { code, severity: r.severity, layer: r.layer, causeOrder: r.causeOrder, title: r.title, fix: r.fix, message, detail };
}

/**
 * RP041：双实现不一致 → 弃权。
 * 抽成纯函数，是因为它**正常输入下永远不触发**（两条实现本来就该一致）。
 * 如果只在 prove() 里内联，这条规则就没有任何用例能覆盖它 ——
 * 「检测不到自身错误」的检测器，和没有这个检测器是一样的。
 * 测试直接喂一份被篡改的 cross 证据，验证「证据说错 → 结论必须说错」。
 */
export function findingsFromCrossCheck(cross) {
  if (!cross || !Array.isArray(cross.mismatches) || cross.mismatches.length === 0) return [];
  return [makeFinding('RP041', `双实现对 ${cross.mismatches.length} 个桶给出不同结果`, { mismatches: cross.mismatches.slice(0, 5) })];
}

/**
 * RP042：偏差分解不闭合 → 弃权。
 * 同 RP041：恒等式按构造恒成立，正常输入下不触发。
 * additive 模型下闭合性是硬要求；weight 模型只在覆盖干净时才敢下结论
 * （覆盖不干净时差额本来就该由覆盖解释，怪到权重上是归因错误）。
 */
export function findingsFromDeviation(deviation, coverage) {
  if (!deviation) return [];
  if (deviation.model === 'additive' && deviation.closed === false) {
    return [makeFinding('RP042', `偏差分解不闭合（残差 ${deviation.residual}）`, { deviation })];
  }
  if (deviation.model === 'weight' && deviation.closed === false && coverage && coverage.clean) {
    return [makeFinding('RP042', `权重分解不闭合（残差 ${deviation.residual}）`, { deviation })];
  }
  return [];
}

/** 已发布桶边界自身的平铺检查（RP001/RP002/RP003）。 */
function checkPublishedTiling(spec, published) {
  const findings = [];
  const starts = published
    .map((p) => p.start)
    .filter((s) => typeof s === 'number')
    .sort((a, b) => a - b);

  const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
  for (const s of starts) {
    if (!isAligned(s, spec.anchor, spec.width)) {
      // 用 ISO 而不是裸毫秒：同一条输出里一半可读一半是 1796085000000，用户得自己换算才能定位。
      findings.push(makeFinding('RP003', `桶起点 ${iso(s)} 不是 anchor(${iso(spec.anchor)}) + k·${formatDuration(spec.width)}`, { start: s }));
    }
  }
  for (let i = 1; i < starts.length; i += 1) {
    const delta = starts[i] - starts[i - 1];
    if (delta === 0) {
      findings.push(makeFinding('RP002', `桶起点 ${iso(starts[i])} 出现两次`, { start: starts[i], kind: 'duplicate' }));
    } else if (delta > spec.width) {
      findings.push(makeFinding('RP001', `桶之间有 ${formatDuration(delta - spec.width)} 的缺口（${iso(starts[i - 1])} → ${iso(starts[i])}）`, { from: starts[i - 1], to: starts[i], gap: delta - spec.width }));
    } else if (delta < spec.width) {
      findings.push(makeFinding('RP002', `桶之间重叠 ${formatDuration(spec.width - delta)}（${iso(starts[i - 1])} → ${iso(starts[i])}）`, { from: starts[i - 1], to: starts[i], overlap: spec.width - delta }));
    }
  }
  return findings;
}

export function prove(spec, samples, options = {}) {
  const findings = [];

  // ── 输入 ────────────────────────────────────────────────
  if (samples.length === 0) {
    findings.push(makeFinding('RP051', '样本集为空，无法证明任何事', { samples: 0 }));
  }
  const seen = new Map();
  for (const s of samples) {
    if (s.id === null) continue;
    seen.set(s.id, (seen.get(s.id) ?? 0) + 1);
  }
  for (const [id, count] of seen) {
    if (count > 1) findings.push(makeFinding('RP050', `样本 id "${id}" 出现 ${count} 次`, { id, count }));
  }
  let inversions = 0;
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].t < samples[i - 1].t) inversions += 1;
  }
  if (inversions > 0) {
    findings.push(makeFinding('RP052', `时间戳有 ${inversions} 处逆序（不要求有序，但值得确认）`, { inversions }));
  }

  // ── 两条实现 ────────────────────────────────────────────
  const rollup = rollupSamples(spec, samples);
  const cross = crossCheck(spec, samples, rollup.buckets);
  findings.push(...findingsFromCrossCheck(cross));

  // ── 覆盖 ────────────────────────────────────────────────
  // 审计模式（给了 --buckets）下，被判定的对象是**那张表**，不是我们生成的网格。
  // 用生成网格算覆盖、再用表里的值做偏差分解，等于拿两套桶比大小 —— 残差必然不为 0。
  const auditBuckets = options.published
    ? options.published
        .filter((p) => typeof p.start === 'number')
        .map((p, i) => {
          const start = p.start;
          const end = p.start + spec.width;
          const inBucket = (t) => (spec.boundary === 'right-closed' ? t > start && t <= end : t >= start && t < end);
          return {
            index: i,
            start,
            end,
            width: spec.width,
            n: samples.filter((s) => inBucket(s.t)).length,
            value: p.value,
            state: null,
          };
        })
    : rollup.buckets;
  const coverage = proveCoverage(spec, samples, auditBuckets);

  if (coverage.gaps.length > 0) {
    findings.push(makeFinding('RP010', `${coverage.gaps.length} 个样本没有被任何桶消费`, {
      samples: coverage.gaps.slice(0, 5).map((g) => ({ t: g.t, value: g.value })),
      hint: coverage.gaps.some((g) => g.t === spec.start) ? '第一个样本恰好落在 range.start 上：right-closed 会把它排除在外' : undefined,
    }));
  }
  if (coverage.duplicates.length > 0) {
    findings.push(makeFinding('RP011', `${coverage.duplicates.length} 个样本被多个桶消费`, {
      samples: coverage.duplicates.slice(0, 5).map((d) => ({ t: d.t, count: d.count })),
    }));
  }
  if (coverage.consumedOutside.length > 0) {
    findings.push(makeFinding('RP012', `${coverage.consumedOutside.length} 个范围外样本被消费`, {
      samples: coverage.consumedOutside.slice(0, 5).map((d) => ({ t: d.t, count: d.count })),
    }));
  }
  if (options.published) findings.push(...checkPublishedTiling(spec, options.published));

  // ── 可合并性 ────────────────────────────────────────────
  const merge = assessMergeability(spec);
  if (merge.crossLayer && !merge.valueMergeable) {
    findings.push(makeFinding('RP020', `${spec.aggregate} 的值不可跨桶合并`, { advice: merge.advice, counterexample: merge.counterexample }));
  }
  if (merge.crossLayer && !merge.stateMergeable) {
    findings.push(makeFinding('RP021', `${spec.aggregate} 的状态不可跨桶合并`, { advice: merge.advice }));
  }

  // ── 层级 ────────────────────────────────────────────────
  const hierarchy = proveHierarchy(spec, samples, rollup.buckets);
  if (hierarchy.applicable && hierarchy.blocked) {
    // 同一个根因只报一次：state 不可合并已经在 RP021 里说过了，这里再报一遍会让人以为有两个问题。
    if (merge.stateMergeable) {
      findings.push(makeFinding('RP021', `层级合并被阻断：${hierarchy.reason}`, { reason: hierarchy.reason }));
    }
  } else if (hierarchy.applicable && !hierarchy.clean) {
    const first = hierarchy.mismatches[0];
    const detailText = first
      ? `（${formatDuration(hierarchy.levels[first.level - 1].fromWidth)}→${formatDuration(hierarchy.levels[first.level - 1].width)} 桶 ${first.index}：合并 ${first.merged} ≠ 直算 ${first.direct}）`
      : '';
    findings.push(makeFinding('RP030', `层级合并与明细直算有 ${hierarchy.mismatches.length} 处不一致${detailText}`, {
      mismatches: hierarchy.mismatches.slice(0, 5),
      levels: hierarchy.levels,
      path: hierarchy.path,
      hint: spec.fill === 'zero' && coverage.emptyBuckets.length > 0
        ? `低层有 ${coverage.emptyBuckets.length} 个空桶被补成 0：值路径合并时 0 会被当成真实值`
        : undefined,
    }));
  }
  if (spec.fill === 'zero' && spec.desc.deviationModel === 'weight' && coverage.emptyBuckets.length > 0) {
    findings.push(makeFinding('RP032', `fill=zero 把 ${coverage.emptyBuckets.length} 个空桶算成 0，会拉低均值`, {
      emptyBuckets: coverage.emptyBuckets.length,
    }));
  }

  // ── 已发布值 ────────────────────────────────────────────
  let publishedCheck = null;
  if (options.published) {
    publishedCheck = comparePublished(spec, samples, options.published);
    if (publishedCheck.mismatches.length > 0) {
      // 键名必须和 report.mjs 的渲染分支一致（读 detail.mismatches）。
      // 曾经这里写成 detail.buckets，于是「桶 N：已发布 X，明细 Y」那一行永远不打印 ——
      // 一个永不执行的分支，加上一份照着它写的文档，就是最典型的 overclaim。
      findings.push(makeFinding('RP040', `${publishedCheck.mismatches.length} 个已发布桶值与明细不一致`, {
        mismatches: publishedCheck.mismatches.slice(0, 5),
      }));
    }
  }

  // ── 偏差分解 ────────────────────────────────────────────
  const deviation = decompose(spec, samples, auditBuckets, coverage, {
    allowDataError: Boolean(options.published),
  });
  findings.push(...findingsFromDeviation(deviation, coverage));

  findings.sort((a, b) => a.causeOrder - b.causeOrder || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));

  const hasUndecidable = findings.some((f) => f.severity === SEVERITY.UNDECIDABLE);
  const hasError = findings.some((f) => f.severity === SEVERITY.ERROR);
  const verdict = hasUndecidable ? VERDICTS.UNDECIDABLE : hasError ? VERDICTS.VIOLATED : VERDICTS.PROVEN;

  return {
    verdict,
    exitCode: EXIT_CODES[verdict],
    findings,
    obligations: {
      coverage,
      crossCheck: { checked: cross.checked, mismatches: cross.mismatches },
      mergeability: merge,
      hierarchy,
      published: publishedCheck,
      deviation,
    },
    buckets: rollup.buckets,
    orphanSamples: rollup.orphans,
    stats: {
      samples: samples.length,
      inRange: coverage.inRange,
      outOfRange: coverage.outOfRange,
      buckets: auditBuckets.length,
      emptyBuckets: coverage.emptyBuckets.length,
      findings: findings.length,
    },
  };
}
