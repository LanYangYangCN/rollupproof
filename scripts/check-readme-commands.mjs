// README 里每条命令都真跑一遍，并把示例输出逐字节比对。
//
// 为什么判据是「未捕获异常」而不是退出码：README 里的示例**故意**包含退出码 1（VIOLATED）
// 和退出码 3（UNDECIDABLE）的命令。用退出码当判据，等于要求文档只能展示成功的例子，
// 而那些恰好是最需要展示的。真正代表「文档坏了」的信号是栈帧和 `TypeError:` 这类东西。
//
// 为什么要逐字节比示例输出：只要允许「差不多对」，文档就会慢慢漂移成 overclaim。
// 这个工具的输出是确定性的（不打印当前时间、不打印绝对路径），所以逐字节比对是可行的 ——
// 可行却不做，就是给自己留了一条漂移的后门。
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// 自引用：这条命令就是本脚本。跑它会无限递归，所以只能排除 —— 但必须**说出来**，
// 悄悄跳过会让人以为它也被验过了。
const SELF = 'npm run check:readme';

const UNCAUGHT = /^(?:Uncaught\s+)?(?:TypeError|ReferenceError|RangeError|SyntaxError|SpecError|TimeError|AggregateError|Error):/m;
const STACK = /^\s+at\s+.+:\d+:\d+\)?$/m;

function parseBlocks(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = /^```(\w*)\s*$/.exec(line);
    if (m) {
      if (cur) {
        out.push(cur);
        cur = null;
      } else {
        cur = { lang: m[1] || 'text', body: [] };
      }
      continue;
    }
    if (cur) cur.body.push(line);
  }
  return out;
}

/** 去掉行尾注释与空行。行内注释按「两个以上空格 + #」识别，避免误伤 --k=v 里的 #。 */
function commandsOf(body) {
  const out = [];
  for (const raw of body) {
    if (/^\s*#/.test(raw)) continue;
    const line = raw.replace(/\s{2,}#.*$/, '').trim();
    if (line) out.push(line);
  }
  return out;
}

/** 行内注释里的数字是**声明**，要拿实际输出核。 */
function claimOf(raw) {
  const m = /\s{2,}#\s*(.+)$/.exec(raw);
  if (!m) return null;
  const c = m[1];
  const pick = (re) => {
    const x = re.exec(c);
    return x ? Number(x[1]) : null;
  };
  return {
    tests: pick(/(\d+) 个用例/),
    assertions: pick(/(\d+) 条断言/),
    checks: pick(/(\d+) 项/),
    text: c,
  };
}

function verifyClaim(claim, stdout) {
  const bad = [];
  if (claim.tests !== null) {
    const m = /^# tests (\d+)$/m.exec(stdout);
    if (!m) bad.push(`注释声称 ${claim.tests} 个用例，输出里没有 "# tests N"`);
    else if (Number(m[1]) !== claim.tests) bad.push(`注释声称 ${claim.tests} 个用例，实际 ${m[1]}`);
  }
  if (claim.assertions !== null) {
    const m = /全部 (\d+) 条断言/.exec(stdout);
    if (!m) bad.push(`注释声称 ${claim.assertions} 条断言，输出里没有「全部 N 条断言」`);
    else if (Number(m[1]) !== claim.assertions) bad.push(`注释声称 ${claim.assertions} 条断言，实际 ${m[1]}`);
  }
  if (claim.checks !== null) {
    const m = /(\d+)\/(\d+) 项/.exec(stdout);
    if (!m) bad.push(`注释声称 ${claim.checks} 项，输出里没有 "N/M 项"`);
    else if (Number(m[1]) !== claim.checks || Number(m[2]) !== claim.checks) {
      bad.push(`注释声称 ${claim.checks} 项，实际 ${m[1]}/${m[2]}`);
    }
  }
  return bad;
}

function main() {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const blocks = parseBlocks(readme);
  const lines = ['README 命令实跑', ''];
  const failures = [];
  let ran = 0;
  let compared = 0;

  blocks.forEach((b, idx) => {
    if (b.lang !== 'bash') return;
    const next = blocks[idx + 1];
    // 只认 ```text 块当示例输出。```json 是**输入**（规格/样本），不是输出 ——
    // 把输入当输出比，会让「示例对不上」变成一个假警报，然后所有人学会忽略这个检查。
    const expected = next && next.lang === 'text' ? next.body.join('\n').trimEnd() : null;

    for (const raw of b.body) {
      if (/^\s*#/.test(raw)) continue;
      const cmd = raw.replace(/\s{2,}#.*$/, '').trim();
      if (!cmd) continue;

      if (cmd === SELF) {
        lines.push(`  skip  ${cmd}  （自引用：跑它会无限递归，只能排除）`);
        continue;
      }

      const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: root, encoding: 'utf8', timeout: 120_000 });
      ran += 1;
      const stdout = r.stdout ?? '';
      const stderr = r.stderr ?? '';
      const problems = [];

      // 判据一：未捕获异常。栈帧或 `Error:` 开头才是「文档坏了」。
      if (UNCAUGHT.test(stderr) || STACK.test(stderr)) {
        problems.push(`未捕获异常：${stderr.split('\n').filter(Boolean).slice(0, 3).join(' / ')}`);
      }

      // 判据二：示例里写了「（退出码 N）」，就必须真的是 N。
      const declared = expected ? /（退出码 (\d+)）/.exec(expected) : null;
      if (declared && r.status !== Number(declared[1])) {
        problems.push(`示例写退出码 ${declared[1]}，实际 ${r.status}`);
      }

      // 判据三：TAP 里出现 fail 就是红的，与退出码无关
      const failCount = /^# fail (\d+)$/m.exec(stdout);
      if (failCount && Number(failCount[1]) > 0) problems.push(`${failCount[1]} 个用例失败`);

      // 判据四：行内注释里的数字是声明，要核
      const claim = claimOf(raw);
      if (claim) problems.push(...verifyClaim(claim, stdout));

      // 判据五：示例输出逐字节一致
      if (expected) {
        compared += 1;
        const actual = stdout.trimEnd();
        if (actual !== expected) {
          const a = actual.split('\n');
          const e = expected.split('\n');
          let i = 0;
          while (i < a.length && i < e.length && a[i] === e[i]) i += 1;
          problems.push(`示例输出不一致，第 ${i + 1} 行：\n            文档 ${JSON.stringify(e[i] ?? '<缺失>')}\n            实际 ${JSON.stringify(a[i] ?? '<缺失>')}`);
        }
      }

      const label = cmd.length > 66 ? `${cmd.slice(0, 63)}...` : cmd;
      if (problems.length === 0) {
        lines.push(`  ok    ${label}`);
      } else {
        lines.push(`  FAIL  ${label}`);
        for (const p of problems) lines.push(`        · ${p}`);
        failures.push(cmd);
      }
    }
  });

  lines.push('');
  lines.push(
    failures.length === 0
      ? `全部通过：${ran} 条命令实跑，${compared} 段示例输出逐字节一致`
      : `失败：${failures.length}/${ran} 条命令有问题`,
  );
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main();
