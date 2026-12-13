// 演示：6 个场景，全部断言到结论与具体规则码，不断言「有输出」。
// 跑法：node examples/demo.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSpec, normalizeSamples, normalizePublished } from '../src/spec.mjs';
import { prove } from '../src/verdict.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'));

let assertions = 0;
const check = (actual, expected, label) => {
  assert.equal(actual, expected, label);
  assertions += 1;
};

function run(specFile, samplesFile, bucketsFile) {
  const spec = normalizeSpec(read(specFile));
  const samples = normalizeSamples(read(samplesFile), spec.field);
  const published = bucketsFile ? normalizePublished(read(bucketsFile)) : null;
  return prove(spec, samples, { published });
}

console.log('场景 1：同一批数据，只改 boundary');
{
  const left = run('spec-clean.json', 'samples-main.json');
  const right = run('spec-right-closed.json', 'samples-main.json');
  check(left.verdict, 'PROVEN', 'left-closed 应当通过');
  check(right.verdict, 'VIOLATED', 'right-closed 应当不通过');
  check(right.findings[0].code, 'RP010', '第一条必须是漏算（根因）');
  check(right.findings.length, 2, '漏算 + 越界，各一条');
  check(right.obligations.deviation.parts.gap, -100, '漏算的正好是 range.start 上那个值 100 的样本');
  check(right.obligations.deviation.parts.outside, 999, '越界的正好是 range.end 上那个值 999 的样本');
  check(right.obligations.deviation.residual, 0, '偏差分解必须闭合');
  console.log(`  left-closed → ${left.verdict}；right-closed → ${right.verdict}`);
  console.log(`  偏差 ${right.obligations.deviation.total} = 漏算 ${right.obligations.deviation.parts.gap} + 越界 ${right.obligations.deviation.parts.outside}`);
}

console.log('场景 2：avg 存值 vs 存 state');
{
  const r = run('spec-avg-layers.json', 'samples-main.json');
  check(r.verdict, 'VIOLATED', 'avg 跨层必须不通过');
  check(r.findings.map((f) => f.code).join(','), 'RP020', '只报 RP020（值不可合并）');
  check(r.obligations.mergeability.valueMergeable, false, 'avg 值不可合并');
  check(r.obligations.mergeability.stateMergeable, true, 'avg state 可合并');
  check(r.obligations.hierarchy.clean, true, '按 state 合并时层级是干净的');
  check(r.obligations.deviation.closed, true, '权重分解必须闭合');
  console.log(`  均值的均值 ${r.obligations.deviation.rollupTotal.toFixed(4)} vs 真实均值 ${r.obligations.deviation.directTotal}`);
  console.log(`  权重误差 ${r.obligations.deviation.parts.weight.toFixed(4)}，残差 ${r.obligations.deviation.residual}`);
}

console.log('场景 3：p95 跨层 —— 不可合并，且给见证');
{
  const r = run('spec-p95-layers.json', 'samples-main.json');
  check(r.verdict, 'VIOLATED', 'p95 跨层必须不通过');
  check(r.findings.map((f) => f.code).join(','), 'RP020,RP021', '值与状态都不可合并');
  check(r.obligations.hierarchy.blocked, true, '层级必须被阻断，而不是给假通过');
  check(r.obligations.deviation.model, 'none', '分位数不存在「合并后应等于多少」的真值');
  const ce = r.obligations.mergeability.counterexample;
  check(ce.kind, 'percentile', '反例类型必须是 percentile');
  check(ce.witnesses.length, 2, '必须给两对桶');
  check(ce.witnesses[0].pMerged !== ce.witnesses[1].pMerged, true, '两对桶的合并结果必须不同');
  console.log(`  p${ce.p}：A/B 分别都是 ${ce.pA} 与 ${ce.pB}，合并却得到 ${ce.witnesses.map((w) => w.pMerged).join(' 和 ')}`);
}

console.log('场景 4：min + 补零 —— 「值可合并」的聚合被 0 污染');
{
  const r = run('spec-min-fill-zero.json', 'samples-gap.json');
  check(r.verdict, 'VIOLATED', 'min + fill=zero 必须不通过');
  check(r.findings[0].code, 'RP030', '报层级不一致');
  check(r.obligations.hierarchy.path, 'value', 'min 走值路径（看板就是这么合并的）');
  check(r.obligations.mergeability.valueMergeable, true, 'min 本身是值可合并的');
  const m = r.obligations.hierarchy.mismatches[0];
  check(m.merged, 0, '补零后合并结果是 0');
  check(m.direct, 40, '明细直算是 40');
  console.log(`  合并 ${m.merged} ≠ 直算 ${m.direct}：min 本来可合并，补零之后不可合并了`);
}

console.log('场景 5：审计一张真实的预聚合表');
{
  const drift = run('spec-clean.json', 'samples-main.json', 'published-drift.json');
  check(drift.verdict, 'VIOLATED', '值写错必须不通过');
  check(drift.findings[0].code, 'RP040', '报已发布值与明细不一致');
  check(drift.obligations.published.mismatches.length, 1, '只有 1 个桶写错');
  check(drift.obligations.deviation.parts.dataError, 5, '差额被归因到「表内写错」');
  check(drift.obligations.deviation.residual, 0, '归因后残差为 0');

  const gap = run('spec-clean.json', 'samples-main.json', 'published-gap.json');
  check(gap.verdict, 'VIOLATED', '表缺一个桶必须不通过');
  check(gap.findings[0].code, 'RP001', '第一条是平铺缺口');
  check(gap.findings[1].code, 'RP010', '第二条才是由此导致的漏算');
  check(gap.obligations.deviation.parts.gap, -86, '漏算的正好是缺失那个桶的值');
  console.log(`  写错 → RP040，差额 +5 归因到表内写错；缺桶 → RP001 先于 RP010，漏算 -86`);
}

console.log('场景 6：空输入是「没结论」，不是「通过」');
{
  const r = run('spec-clean.json', 'samples-empty.json');
  check(r.verdict, 'UNDECIDABLE', '空输入必须弃权');
  check(r.exitCode, 3, '弃权用退出码 3，不是 0');
  check(r.findings[0].code, 'RP051', '报空样本');
  console.log(`  ${r.verdict}（退出码 ${r.exitCode}）：空输入不能证明任何事`);
}

console.log(`\n全部 ${assertions} 条断言通过。`);
