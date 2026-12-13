// 报告渲染。全部输出确定性：不打印当前时间、不打印绝对路径、不依赖对象键顺序。
import { RULES } from './rules.mjs';
import { formatDuration as fmtDuration } from './time.mjs';

export { fmtDuration };

export function fmtNum(v) {
  if (v === null || v === undefined) return '—';
  if (typeof v !== 'number') return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  if (!Number.isFinite(v)) return String(v);
  const s = v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

export function fmtTime(ms) {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** 毫秒 → 人类可读宽度。只用于展示，不参与判定。 */


const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

export function displayWidth(text) {
  let w = 0;
  for (const ch of String(text)) w += WIDE.test(ch) ? 2 : 1;
  return w;
}

export function pad(text, width) {
  const s = String(text);
  const w = displayWidth(s);
  return w >= width ? s : s + ' '.repeat(width - w);
}

function compress(arr) {
  const out = [];
  let i = 0;
  while (i < arr.length) {
    let j = i;
    while (j < arr.length && arr[j] === arr[i]) j += 1;
    const n = j - i;
    out.push(n > 3 ? `${arr[i]}×${n}` : new Array(n).fill(arr[i]).join(', '));
    i = j;
  }
  return out.join(', ');
}

export function renderText(result, { verbose = false } = {}) {
  const lines = [];
  const { verdict, exitCode, findings, stats, obligations } = result;

  lines.push(`结论：${verdict}（退出码 ${exitCode}）`);
  lines.push('');
  lines.push(`样本 ${stats.samples} 个（范围内 ${stats.inRange}，范围外 ${stats.outOfRange}）· 桶 ${stats.buckets} 个（空桶 ${stats.emptyBuckets}）· 发现 ${stats.findings} 条`);
  lines.push('');

  lines.push('证明义务：');
  const cov = obligations.coverage;
  lines.push(`  覆盖       ${cov.clean ? '通过' : '不通过'}（漏 ${cov.gaps.length} / 重 ${cov.duplicates.length} / 越界 ${cov.consumedOutside.length}）`);
  const cross = obligations.crossCheck;
  lines.push(`  双实现     ${cross.mismatches.length === 0 ? `一致（${cross.checked} 个桶）` : `不一致（${cross.mismatches.length} 个桶）`}`);
  const merge = obligations.mergeability;
  lines.push(`  可合并性   ${merge.valueMergeable ? '值可合并' : '值不可合并'} / ${merge.stateMergeable ? '状态可合并' : '状态不可合并'}`);
  const hier = obligations.hierarchy;
  if (!hier.applicable) lines.push(`  层级      不适用（${hier.reason}）`);
  else if (hier.blocked) lines.push(`  层级      被阻断（${hier.reason}）`);
  else lines.push(`  层级       ${hier.clean ? '通过' : '不通过'}（${hier.levels.map((l) => `${fmtDuration(l.fromWidth)}→${fmtDuration(l.width)}: ${l.mismatches}`).join('，')}）`);
  const dev = obligations.deviation;
  lines.push(`  偏差分解   ${dev.model === 'none' ? '不适用' : dev.closed === null ? '不可分解' : dev.closed ? '闭合' : '不闭合'}（模型 ${dev.model}）`);
  lines.push('');

  if (findings.length === 0) {
    lines.push('没有发现问题。');
  } else {
    lines.push('问题（按因果排序，第一条是根因）：');
    for (const f of findings) {
      lines.push(`  [${f.code}] ${f.severity} · ${f.message}`);
      lines.push(`      修法：${f.fix}`);
      if (f.detail?.hint) lines.push(`      线索：${f.detail.hint}`);
      if (Array.isArray(f.detail?.mismatches) && f.detail.mismatches.length > 0 && f.code === 'RP040') {
        for (const m of f.detail.mismatches.slice(0, 3)) {
          lines.push(`      桶 ${m.index}：已发布 ${fmtNum(m.published)}，明细 ${fmtNum(m.direct)}`);
        }
      }
    }
  }

  if (dev.model === 'additive' && dev.parts) {
    lines.push('');
    lines.push('偏差分解：');
    lines.push(`  总偏差      ${fmtNum(dev.total)}`);
    lines.push(`  ├ 重复多算  ${fmtNum(dev.parts.duplicate)}`);
    lines.push(`  ├ 漏算      ${fmtNum(dev.parts.gap)}`);
    lines.push(`  ├ 越界多算  ${fmtNum(dev.parts.outside)}`);
    if (dev.parts.dataError !== undefined) {
      lines.push(`  └ 表内写错  ${fmtNum(dev.parts.dataError)}（覆盖解释不了，只能是被审计的表本身有错值）`);
    }
    lines.push(`  残差        ${fmtNum(dev.residual)}（必须为 0，否则分解不可信）`);
  } else if (dev.model === 'weight' && dev.parts) {
    lines.push('');
    lines.push('偏差分解（均值的均值）：');
    lines.push(`  桶均值之均值  ${fmtNum(dev.rollupTotal)}`);
    lines.push(`  明细真实均值  ${fmtNum(dev.directTotal)}`);
    lines.push(`  总偏差        ${fmtNum(dev.total)}`);
    lines.push(`  权重误差      ${fmtNum(dev.parts.weight)}`);
    lines.push(`  残差          ${fmtNum(dev.residual)}`);
    if (dev.perBucket) {
      lines.push('  逐桶贡献（(1/B − n/N)·mean）：');
      for (const b of dev.perBucket.slice(0, 8)) {
        lines.push(`    桶 ${pad(b.index, 4)} mean=${pad(fmtNum(b.mean), 8)} n=${pad(b.n, 4)} 贡献=${fmtNum(b.contribution)}`);
      }
    }
  } else if (dev.reason) {
    lines.push('');
    lines.push(`偏差分解：${dev.reason}`);
  }

  if (merge.counterexample) {
    lines.push('');
    lines.push('不可合并的可执行反例：');
    const ce = merge.counterexample;
    if (ce.kind === 'weight') {
      lines.push(`  桶 A = [${ce.buckets[0].join(', ')}]  mean=${fmtNum(ce.meanA)}`);
      lines.push(`  桶 B = [${ce.buckets[1].join(', ')}]  mean=${fmtNum(ce.meanB)}`);
      lines.push(`  均值的均值 ${fmtNum(ce.naive)} ≠ 真实均值 ${fmtNum(ce.truth)}（差 ${fmtNum(ce.deviation)}）`);
    } else if (ce.kind === 'percentile') {
      lines.push(`  两对桶的 p${ce.p} 分别都是 ${ce.pA} 与 ${ce.pB}，合并结果却不同：`);
      for (const w of ce.witnesses) {
        lines.push(`    A=[${compress(w.a)}] B=[${compress(w.b)}] → 合并后 p${ce.p}=${w.pMerged}`);
      }
      lines.push('  也就是说：光看已发布的 p95，无法判断合并后的 p95。');
    } else if (ce.kind === 'distinct') {
      lines.push(`  A = [${ce.buckets[0].join(', ')}] → ${ce.pA}`);
      lines.push(`  B = [${ce.buckets[1].join(', ')}] → ${ce.pB}`);
      lines.push(`  合并后 ${ce.pMerged}（${ce.note}）`);
    }
  }

  if (verbose) {
    lines.push('');
    lines.push('桶明细：');
    for (const b of result.buckets) {
      lines.push(`  ${pad(b.index, 4)} ${pad(fmtTime(b.start), 22)} n=${pad(b.n, 5)} value=${fmtNum(b.value)}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function renderRules() {
  const lines = ['规则表（按因果序）：', ''];
  for (const r of RULES) {
    lines.push(`  [${r.code}] ${pad(r.severity, 11)} ${pad(r.layer, 10)} ${r.title}`);
    lines.push(`       修法：${r.fix}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderMergeTable(rows, { aggregate, counterexample } = {}) {
  const lines = ['聚合可合并性：', ''];
  lines.push(`  ${pad('聚合', 16)}${pad('值可合并', 10)}${pad('状态可合并', 12)}state`);
  for (const r of rows) {
    lines.push(`  ${pad(r.name, 16)}${pad(r.valueMergeable ? '是' : '否', 10)}${pad(r.stateMergeable ? '是' : '否', 12)}${r.stateFields.join('+')}`);
  }
  if (aggregate) {
    const row = rows.find((r) => r.name === aggregate);
    if (!row) {
      lines.push('');
      lines.push(`未知聚合 "${aggregate}"`);
      return `${lines.join('\n')}\n`;
    }
    lines.push('');
    lines.push(`${aggregate}：${row.valueMergeable ? '值可合并' : '值不可合并'}，${row.stateMergeable ? '状态可合并' : '状态不可合并'}`);
    if (counterexample) {
      const ce = counterexample;
      lines.push('反例：');
      if (ce.kind === 'weight') {
        lines.push(`  A = [${ce.buckets[0].join(', ')}]，B = [${ce.buckets[1].join(', ')}]`);
        lines.push(`  均值的均值 ${fmtNum(ce.naive)}，真实均值 ${fmtNum(ce.truth)}`);
      } else if (ce.kind === 'percentile') {
        lines.push(`  两对桶的 p${ce.p} 分别都是 ${ce.pA} 与 ${ce.pB}，合并结果不同：`);
        for (const w of ce.witnesses) {
          lines.push(`    A=[${compress(w.a)}] B=[${compress(w.b)}] → p${ce.p}=${w.pMerged}`);
        }
      } else if (ce.kind === 'distinct') {
        lines.push(`  A = [${ce.buckets[0].join(', ')}] → ${ce.pA}，B = [${ce.buckets[1].join(', ')}] → ${ce.pB}，合并 → ${ce.pMerged}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
