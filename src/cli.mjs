// CLI。退出码语义：
//   0 证明通过 / 描述型命令成功
//   1 证明不通过（发现问题）
//   2 用法错误或输入非法
//   3 证据不可信（双实现不一致 / 分解不闭合 / 空输入）
// 不用 process.exit()：管道场景下会丢尚未 flush 的 stdout。
import { readFileSync } from 'node:fs';
import { normalizeSpec, normalizeSamples, normalizePublished, SpecError } from './spec.mjs';
import { TimeError } from './time.mjs';
import { AggregateError } from './aggregates.mjs';
import { prove } from './verdict.mjs';
import { renderText, renderRules, renderMergeTable } from './report.mjs';
import { mergeabilityTable, counterexampleFor } from './mergeability.mjs';
import { EXIT_CODES } from './rules.mjs';
import { listAggregates } from './aggregates.mjs';

export const VERSION = '0.1.0';

export const USAGE = `rollupproof ${VERSION} — 证明预聚合不会改变答案

用法：
  rollupproof check   --spec <spec.json> --samples <samples.json> [--buckets <published.json>] [--json] [--verbose]
  rollupproof explain --spec <spec.json> --samples <samples.json>
  rollupproof merge   [--aggregate <name>]
  rollupproof rules
  rollupproof --version | --help

check    跑完五项证明义务：覆盖 / 双实现 / 可合并性 / 层级 / 保真
explain  只输出偏差分解（差多少、为什么差）
merge    列出各聚合的可合并性；指定聚合时给出可执行反例
rules    打印规则表

退出码：0 通过 · 1 不通过 · 2 用法或输入错误 · 3 证据不可信
`;

export function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        opts[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        opts[key] = next;
        i += 1;
      } else {
        opts[key] = true;
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      opts[arg.slice(1)] = true;
    } else {
      opts._.push(arg);
    }
  }
  return opts;
}

function readJson(path, label) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new SpecError(`无法读取 ${label} 文件 "${path}"：${err.code ?? err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SpecError(`${label} 文件不是合法 JSON：${err.message}`);
  }
}

function loadPublished(path) {
  return normalizePublished(readJson(path, 'buckets'));
}

function runCheck(opts) {
  if (!opts.spec) return { code: EXIT_CODES.USAGE, out: '缺少 --spec\n' };
  if (!opts.samples) return { code: EXIT_CODES.USAGE, out: '缺少 --samples\n' };

  const specRaw = readJson(opts.spec, 'spec');
  const spec = normalizeSpec(specRaw);
  const samples = normalizeSamples(readJson(opts.samples, 'samples'), spec.field);
  const published = opts.buckets ? loadPublished(opts.buckets) : null;

  const result = prove(spec, samples, { published });
  if (opts.json) return { code: result.exitCode, out: `${JSON.stringify(serialize(result), null, 2)}\n` };
  return { code: result.exitCode, out: renderText(result, { verbose: Boolean(opts.verbose) }) };
}

function runExplain(opts) {
  if (!opts.spec) return { code: EXIT_CODES.USAGE, out: '缺少 --spec\n' };
  if (!opts.samples) return { code: EXIT_CODES.USAGE, out: '缺少 --samples\n' };
  const spec = normalizeSpec(readJson(opts.spec, 'spec'));
  const samples = normalizeSamples(readJson(opts.samples, 'samples'), spec.field);
  const result = prove(spec, samples);
  const dev = result.obligations.deviation;
  const lines = [`聚合 ${spec.aggregate} · 偏差模型 ${dev.model}`, ''];
  if (dev.model === 'none' || dev.closed === null) {
    lines.push(dev.reason ?? '该聚合不存在「合并后应等于多少」的真值');
  } else if (!dev.closed) {
    lines.push(`分解不闭合：${dev.reason ?? `残差 ${dev.residual}`}`);
  } else if (dev.model === 'additive') {
    lines.push(`总偏差 ${dev.total}`);
    lines.push(`  重复多算 ${dev.parts.duplicate}`);
    lines.push(`  漏算     ${dev.parts.gap}`);
    lines.push(`  越界多算 ${dev.parts.outside}`);
    lines.push(`  残差     ${dev.residual}`);
  } else {
    lines.push(`桶均值之均值 ${dev.rollupTotal}，明细真实均值 ${dev.directTotal}`);
    lines.push(`总偏差 ${dev.total}，权重误差 ${dev.parts.weight}，残差 ${dev.residual}`);
    for (const b of dev.perBucket ?? []) {
      lines.push(`  桶 ${b.index}：mean=${b.mean} n=${b.n} 权重=${b.weight} 真权重=${b.truthWeight} 贡献=${b.contribution}`);
    }
  }
  // explain 是描述型命令：把「偏差分解」这件事说清楚就算成功，不继承 check 的结论码。
  return { code: dev.closed === false && dev.model === 'additive' ? EXIT_CODES.UNDECIDABLE : 0, out: `${lines.join('\n')}\n` };
}

function runMerge(opts) {
  const rows = mergeabilityTable();
  const aggregate = typeof opts.aggregate === 'string' ? opts.aggregate : undefined;
  if (aggregate && !rows.some((r) => r.name === aggregate)) {
    return { code: EXIT_CODES.USAGE, out: `未知聚合 "${aggregate}"，可选：${rows.map((r) => r.name).join(', ')}\n` };
  }
  const ce = aggregate ? counterexampleFor(aggregate) : null;
  return { code: 0, out: renderMergeTable(rows, { aggregate, counterexample: ce }) };
}

function serialize(result) {
  return {
    verdict: result.verdict,
    exitCode: result.exitCode,
    findings: result.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      layer: f.layer,
      title: f.title,
      message: f.message,
      fix: f.fix,
    })),
    obligations: {
      coverage: {
        clean: result.obligations.coverage.clean,
        inRange: result.obligations.coverage.inRange,
        outOfRange: result.obligations.coverage.outOfRange,
        gaps: result.obligations.coverage.gaps.length,
        duplicates: result.obligations.coverage.duplicates.length,
        consumedOutside: result.obligations.coverage.consumedOutside.length,
        emptyBuckets: result.obligations.coverage.emptyBuckets.length,
      },
      crossCheck: result.obligations.crossCheck,
      mergeability: {
        name: result.obligations.mergeability.name,
        valueMergeable: result.obligations.mergeability.valueMergeable,
        stateMergeable: result.obligations.mergeability.stateMergeable,
        advice: result.obligations.mergeability.advice,
      },
      hierarchy: {
        applicable: result.obligations.hierarchy.applicable,
        blocked: Boolean(result.obligations.hierarchy.blocked),
        clean: result.obligations.hierarchy.clean ?? null,
        levels: result.obligations.hierarchy.levels ?? [],
        reason: result.obligations.hierarchy.reason,
      },
      published: result.obligations.published
        ? { checked: result.obligations.published.checked, mismatches: result.obligations.published.mismatches.length }
        : null,
      deviation: {
        model: result.obligations.deviation.model,
        closed: result.obligations.deviation.closed,
        total: result.obligations.deviation.total,
        parts: result.obligations.deviation.parts,
        residual: result.obligations.deviation.residual,
        reason: result.obligations.deviation.reason,
      },
    },
    buckets: result.buckets.map((b) => ({ index: b.index, start: b.start, n: b.n, value: b.value })),
    stats: result.stats,
  };
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (opts.version) return { code: 0, out: `rollupproof ${VERSION}\n` };
  if (opts.help || opts._.length === 0) return { code: 0, out: USAGE };

  const command = opts._[0];
  try {
    switch (command) {
      case 'check':
        return runCheck(opts);
      case 'explain':
        return runExplain(opts);
      case 'merge':
        return runMerge(opts);
      case 'rules':
        return { code: 0, out: renderRules() };
      default:
        return { code: EXIT_CODES.USAGE, out: `未知子命令 "${command}"\n\n${USAGE}` };
    }
  } catch (err) {
    if (err instanceof SpecError || err instanceof TimeError || err instanceof AggregateError) {
      return { code: EXIT_CODES.USAGE, out: `输入错误：${err.message}\n` };
    }
    throw err;
  }
}

export { listAggregates };
