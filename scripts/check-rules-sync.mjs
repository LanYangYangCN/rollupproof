// 文档 ↔ 实现 ↔ 用例 三方对账。
//
// 这个脚本存在的理由：README 里写「16 条规则」「100 个用例」「每条规则都被某个用例触发」，
// 这些都是**声明**。声明和实现之间没有任何机制保证一致，除非有一台机器去数。
// 手写数字会漂移，而且漂移的方向总是「文档比实现更乐观」—— 于是文档变成 overclaim。
//
// 八项检查，每一项都是一个可以被打破的不变量（`scripts/mutate.mjs` 逐项注入违反来验证）。
// 检查函数单独导出，就是为了让 mutate 能在同一份上下文上反复注入，不必重跑子进程。
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
// 复用 report.mjs 的宽度计算，不在这里再写一份：CJK 对齐写错两次的概率比写对一次高。
import { pad } from '../src/report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export const SEVERITIES = ['error', 'warn', 'info', 'undecidable'];
export const LAYER_ORDER = ['input', 'tiling', 'coverage', 'merge', 'hierarchy', 'fidelity'];

/** 收集上下文。子进程（测试、demo）只在这里跑一次，mutate 复用同一份。 */
export function buildContext({ runTests = true } = {}) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const srcDir = join(root, 'src');
  const testDir = join(root, 'test');

  const srcFiles = readdirSync(srcDir).filter((f) => f.endsWith('.mjs')).sort();
  // rules.mjs 自己就是规则表，把它算进「谁发射了这条规则」等于自己证明自己
  const srcText = srcFiles
    .filter((f) => f !== 'rules.mjs')
    .map((f) => read(join('src', f)))
    .join('\n');

  const testFiles = readdirSync(testDir).filter((f) => f.endsWith('.mjs')).sort();
  const testText = testFiles.map((f) => read(join('test', f))).join('\n');

  let testCount = null;
  if (runTests) {
    const r = spawnSync(process.execPath, ['--test'], { cwd: root, encoding: 'utf8' });
    const m = /^# tests (\d+)$/m.exec(r.stdout ?? '');
    if (m) testCount = Number(m[1]);
  }

  return {
    readme: read('README.md'),
    pkg: JSON.parse(read('package.json')),
    srcFiles,
    srcText,
    testFiles,
    testText,
    testCount,
    exportCount: countExports(),
    aggregateCount: countAggregates(),
    fixtureCount: readdirSync(join(root, 'examples', 'fixtures')).filter((f) => f.endsWith('.json')).length,
  };
}

/** 导出数问模块本身，不数正则（正则数不到 `export *`，也数不到条件导出）。 */
function countExports() {
  const r = spawnSync(
    process.execPath,
    ['-e', "import('./src/index.mjs').then((m) => process.stdout.write(String(Object.keys(m).length)))"],
    { cwd: root, encoding: 'utf8' },
  );
  return Number(r.stdout);
}

/** 聚合数同样问模块本身。 */
function countAggregates() {
  const r = spawnSync(
    process.execPath,
    ['-e', "import('./src/aggregates.mjs').then((m) => process.stdout.write(String(m.listAggregates().length)))"],
    { cwd: root, encoding: 'utf8' },
  );
  return Number(r.stdout);
}

const codesIn = (text) => new Set([...text.matchAll(/RP\d{3}/g)].map((m) => m[0]));

/** 从 README 的「规模」那一行取数字。取不到就是文档结构坏了，也算失败。 */
function scaleLine(readme) {
  const line = readme.split('\n').find((l) => l.includes('个导出') && l.includes('个夹具'));
  if (!line) return null;
  const grab = (re) => {
    const m = re.exec(line);
    return m ? Number(m[1]) : null;
  };
  return {
    srcFiles: grab(/(\d+) 个文件/),
    exports: grab(/(\d+) 个导出/),
    rules: grab(/(\d+) 条规则/),
    aggregates: grab(/(\d+) 个聚合/),
    fixtures: grab(/(\d+) 个夹具/),
    raw: line,
  };
}

export const CHECKS = [
  {
    id: 'rules-shape',
    title: '规则结构完整',
    run(ctx) {
      const bad = [];
      const seen = new Set();
      for (const r of ctx.rules) {
        for (const k of ['code', 'severity', 'layer', 'causeOrder', 'title', 'fix']) {
          if (r[k] === undefined || r[k] === null || r[k] === '') bad.push(`${r.code ?? '?'} 缺 ${k}`);
        }
        if (seen.has(r.code)) bad.push(`${r.code} 重复定义`);
        seen.add(r.code);
        if (!/^RP\d{3}$/.test(r.code ?? '')) bad.push(`${r.code} 不符合 RPnnn`);
        if (!SEVERITIES.includes(r.severity)) bad.push(`${r.code} severity 非法：${r.severity}`);
        if (!LAYER_ORDER.includes(r.layer)) bad.push(`${r.code} layer 非法：${r.layer}`);
        if (typeof r.causeOrder !== 'number') bad.push(`${r.code} causeOrder 不是数字`);
      }
      return { ok: bad.length === 0, detail: `${ctx.rules.length} 条`, failures: bad };
    },
  },
  {
    id: 'rules-cause-order',
    title: '因果序与层一致',
    run(ctx) {
      const bad = [];
      const byLayer = new Map();
      for (const r of ctx.rules) {
        if (!byLayer.has(r.layer)) byLayer.set(r.layer, []);
        byLayer.get(r.layer).push(r);
      }
      let prevMax = -Infinity;
      for (const layer of LAYER_ORDER) {
        const group = byLayer.get(layer);
        if (!group) continue;
        const orders = group.map((r) => r.causeOrder);
        const min = Math.min(...orders);
        // 层序必须单调：后一层的 causeOrder 不能比前一层还小，否则报告第一条会指向下游症状
        if (min < prevMax) bad.push(`${layer} 的 causeOrder(${min}) 小于上游层的 ${prevMax}`);
        prevMax = Math.max(prevMax, ...orders);
        if (orders.some((o) => !Number.isInteger(o) || o < 0)) bad.push(`${layer} 有非整数 causeOrder`);
      }
      return { ok: bad.length === 0, detail: '层序单调', failures: bad };
    },
  },
  {
    id: 'rules-emitted',
    title: '每条规则都有发射点',
    run(ctx) {
      const emitted = codesIn(ctx.srcText);
      const dead = ctx.rules.filter((r) => !emitted.has(r.code)).map((r) => r.code);
      // 反向：src 里出现但规则表里没有的码，说明有 find 直接拼字符串绕过了 rule()
      const declared = new Set(ctx.rules.map((r) => r.code));
      const ghost = [...emitted].filter((c) => !declared.has(c));
      const failures = [
        ...dead.map((c) => `${c} 声明了但 src/ 从不发射（永不触发的规则会骗人）`),
        ...ghost.map((c) => `${c} 在 src/ 出现但规则表里没有`),
      ];
      return { ok: failures.length === 0, detail: `${ctx.rules.length} 条都有发射点`, failures };
    },
  },
  {
    id: 'rules-tested',
    title: '每条规则都有用例',
    run(ctx) {
      const tested = codesIn(ctx.testText);
      const missing = ctx.rules.filter((r) => !tested.has(r.code)).map((r) => r.code);
      return {
        ok: missing.length === 0,
        detail: `${ctx.rules.length - missing.length}/${ctx.rules.length} 条有用例`,
        failures: missing.map((c) => `${c} 没有任何用例断言过（测试全绿不等于它被验过）`),
      };
    },
  },
  {
    id: 'readme-rule-table',
    title: 'README 规则表双向一致',
    run(ctx) {
      const lines = ctx.readme.split('\n');
      const startIdx = lines.findIndex((l) => /^##\s/.test(l) && l.includes('规则表'));
      if (startIdx < 0) return { ok: false, detail: '找不到规则表', failures: ['README 里没有「规则表」这一节'] };

      let endIdx = lines.length;
      for (let i = startIdx + 1; i < lines.length; i += 1) {
        if (/^##\s/.test(lines[i])) { endIdx = i; break; }
      }
      const block = lines.slice(startIdx, endIdx);

      // 只认**表格行**。正文里提到某个码（例如解释「为什么把 RP031 删掉了」）不算写进了规则表 ——
      // 否则「在散文里提一句」就能让检查变绿，而读者在表里根本查不到它。
      const tableCodes = codesIn(block.filter((l) => l.startsWith('|')).join('\n'));
      const declared = new Set(ctx.rules.map((r) => r.code));

      const failures = [];
      for (const c of declared) if (!tableCodes.has(c)) failures.push(`规则表少了 ${c}`);
      for (const c of tableCodes) if (!declared.has(c)) failures.push(`规则表有 ${c}，实现里没有`);

      // 标题里的条数是读者第一眼看到的数字，它也必须对
      const heading = block.find((l) => /^##\s/.test(l) && l.includes('条规则'));
      const m = heading ? /(\d+) 条规则/.exec(heading) : null;
      if (!m) failures.push('规则表标题里没有「N 条规则」');
      else if (Number(m[1]) !== ctx.rules.length) failures.push(`标题写 ${m[1]} 条，实际 ${ctx.rules.length} 条`);

      return { ok: failures.length === 0, detail: `${tableCodes.size} 个码一致`, failures };
    },
  },
  {
    id: 'readme-numbers',
    title: 'README 数字与实际一致',
    run(ctx) {
      const s = scaleLine(ctx.readme);
      if (!s) return { ok: false, detail: '找不到规模行', failures: ['README 里没有「N 个导出 … N 个夹具」这一行'] };
      const pairs = [
        ['文件数', s.srcFiles, ctx.srcFiles.length],
        ['导出数', s.exports, ctx.exportCount],
        ['规则数', s.rules, ctx.rules.length],
        ['聚合数', s.aggregates, ctx.aggregateCount],
        ['夹具数', s.fixtures, ctx.fixtureCount],
      ];
      if (ctx.testCount !== null) {
        const m = /(\d+) 个用例/.exec(ctx.readme);
        pairs.push(['用例数', m ? Number(m[1]) : null, ctx.testCount]);
      }
      const failures = pairs
        .filter(([, doc, real]) => doc !== real)
        .map(([name, doc, real]) => `${name}：文档写 ${doc ?? '（缺失）'}，实际 ${real}`);
      return { ok: failures.length === 0, detail: `${pairs.length} 个数字对得上`, failures };
    },
  },
  {
    id: 'scripts-documented',
    title: 'npm 脚本与 README 命令双向一致',
    run(ctx) {
      const declared = Object.keys(ctx.pkg.scripts ?? {});
      const cmdOf = (k) => (k === 'test' ? 'npm test' : `npm run ${k}`);
      const failures = [];
      for (const k of declared) {
        if (!ctx.readme.includes(cmdOf(k))) failures.push(`package.json 有 ${k}，README 没写 ${cmdOf(k)}`);
      }
      const used = [...ctx.readme.matchAll(/npm (?:run )?([a-z:]+)/g)].map((m) => m[1]);
      for (const k of new Set(used)) {
        if (!declared.includes(k)) failures.push(`README 写了 npm run ${k}，package.json 没有这个脚本`);
      }
      return { ok: failures.length === 0, detail: `${declared.length} 个脚本都在文档里`, failures };
    },
  },
  {
    id: 'exit-codes',
    title: '退出码与结论对应',
    run(ctx) {
      const { EXIT_CODES, VERDICTS } = ctx.consts;
      const failures = [];
      const verdictNames = Object.keys(VERDICTS);

      // 方向一：每个结论都必须有退出码。漏一个，那个结论就静默变成 undefined。
      for (const v of verdictNames) {
        if (!(v in EXIT_CODES)) failures.push(`结论 ${v} 没有对应的退出码`);
      }

      // 方向二：没有结论的退出码必须被文档标成「用法错误」。
      // 这不是形式主义：一个既不是结论、又没被标注的码，读者只能猜它是「另一种不通过」。
      const codeRows = ctx.readme
        .split('\n')
        .map((l) => /^\|\s*(\d)\s*\|([^|]*)\|/.exec(l))
        .filter(Boolean)
        .map((m) => ({ code: Number(m[1]), meaning: m[2] }));
      for (const [name, code] of Object.entries(EXIT_CODES)) {
        const row = codeRows.find((r) => r.code === code);
        if (!row) {
          failures.push(`README 退出码表里没有 ${code}（${name}）`);
        } else if (!verdictNames.includes(name) && !/用法|输入/.test(row.meaning)) {
          failures.push(`退出码 ${code}（${name}）不对应任何结论，README 却没标成用法错误`);
        }
      }

      const values = Object.values(EXIT_CODES);
      if (new Set(values).size !== values.length) failures.push(`退出码有重复值：${values.join('/')}`);

      return {
        ok: failures.length === 0,
        detail: `${verdictNames.length} 个结论 / ${values.length} 个码`,
        failures,
      };
    },
  },
];

export function runChecks(ctx) {
  const results = [];
  for (const c of CHECKS) {
    const r = c.run(ctx);
    results.push({ id: c.id, title: c.title, ...r });
  }
  return results;
}

async function main() {
  const rules = await import('../src/rules.mjs');
  const ctx = { ...buildContext(), rules: rules.RULES, consts: rules };
  const results = runChecks(ctx);

  const lines = ['文档 ↔ 实现 ↔ 用例 对账', ''];
  results.forEach((r, i) => {
    const mark = r.ok ? 'ok  ' : 'FAIL';
    lines.push(`  [${i + 1}/${results.length}] ${mark}  ${pad(r.title, 26)} ${r.detail}`);
    for (const f of r.failures) lines.push(`         · ${f}`);
  });

  const failed = results.filter((r) => !r.ok);
  lines.push('');
  lines.push(failed.length === 0 ? `对账通过：${results.length}/${results.length} 项` : `对账失败：${failed.length}/${results.length} 项`);
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
