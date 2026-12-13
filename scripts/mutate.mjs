// 对账脚本自身的变异测试。
//
// 一个检查写得「看起来对」很容易：它永远返回 ok，输出一片绿。
// 唯一能区分「有牙齿」和「只会点头」的办法，是把不变量打破，看它变不变红 —— 而且要断言
// **红在哪一行**。只断言「不 ok」是不够的：一个因为无关原因失败的检查，也算「抓住了」，
// 但它抓的不是你以为的那件事。
//
// 注意这不是源码级变异（把源文件改坏再跑）。对账脚本的「被测对象」是**证据**：
// 规则表、README 文本、package.json、测试源码。所以变异注入在证据上 ——
// 这与「改坏源码看测试抓不抓」是同一件事，只是层次不同。
import { buildContext, runChecks } from './check-rules-sync.mjs';
import * as consts from '../src/rules.mjs';

const RULES = (ctx) => ctx.rules;

/** 每条变异：打破一个不变量，并声明「应该由哪个检查、因为什么原因变红」。 */
const MUTATIONS = [
  {
    check: 'rules-shape',
    why: '规则缺 fix 字段',
    expect: 'RP001 缺 fix',
    apply(ctx) {
      const rules = RULES(ctx).map((r) => (r.code === 'RP001' ? { ...r, fix: '' } : r));
      return { ...ctx, rules };
    },
  },
  {
    check: 'rules-cause-order',
    why: '覆盖层的因果序排到了平铺层前面',
    expect: 'coverage 的 causeOrder(0) 小于上游层的 2',
    apply(ctx) {
      const rules = RULES(ctx).map((r) => (r.code === 'RP010' ? { ...r, causeOrder: 0 } : r));
      return { ...ctx, rules };
    },
  },
  {
    check: 'rules-emitted',
    why: '声明了一条永远不会被发射的规则',
    expect: 'RP099 声明了但 src/ 从不发射',
    apply(ctx) {
      const rules = [...RULES(ctx), { code: 'RP099', severity: 'error', layer: 'fidelity', causeOrder: 9, title: '假规则', fix: '假的' }];
      return { ...ctx, rules };
    },
  },
  {
    check: 'rules-tested',
    why: '规则有发射点但没有任何用例',
    expect: 'RP098 没有任何用例断言过',
    apply(ctx) {
      const rules = [...RULES(ctx), { code: 'RP098', severity: 'error', layer: 'fidelity', causeOrder: 9, title: '假规则', fix: '假的' }];
      // 同时让它「有发射点」，否则先被 rules-emitted 抓住，就测不到这一项了
      return { ...ctx, rules, srcText: `${ctx.srcText}\n'RP098';` };
    },
  },
  {
    check: 'readme-rule-table',
    why: '规则表里少写了一条',
    expect: '规则表少了 RP003',
    apply(ctx) {
      const readme = ctx.readme.replace('RP001 缺口 · RP002 重叠 · RP003 未对齐', 'RP001 缺口 · RP002 重叠');
      return { ...ctx, readme };
    },
  },
  {
    check: 'readme-numbers',
    why: '导出数写错一个',
    expect: '导出数：文档写 56，实际',
    apply(ctx) {
      return { ...ctx, readme: ctx.readme.replace(/(\d+) 个导出/, '56 个导出') };
    },
  },
  {
    check: 'scripts-documented',
    why: 'README 写了一个不存在的 npm 脚本',
    expect: 'README 写了 npm run mutate，package.json 没有这个脚本',
    apply(ctx) {
      const pkg = { ...ctx.pkg, scripts: { ...ctx.pkg.scripts } };
      delete pkg.scripts.mutate;
      return { ...ctx, pkg };
    },
  },
  {
    check: 'exit-codes',
    why: '两个结论共用一个退出码',
    expect: '退出码有重复值',
    apply(ctx) {
      const consts = { ...ctx.consts, EXIT_CODES: { ...ctx.consts.EXIT_CODES, UNDECIDABLE: 1 } };
      return { ...ctx, consts };
    },
  },
];

function main() {
  const base = buildContext();
  const ctx = { ...base, rules: consts.RULES, consts };
  const baseline = runChecks(ctx);
  const baseFailed = baseline.filter((r) => !r.ok);

  const lines = [];
  if (baseFailed.length > 0) {
    // 铁律：变异测试必须先断言基线全绿。基线本来就红，之后每个变异都会被算「抓住」。
    lines.push('基线不是全绿，变异测试无意义：');
    for (const f of baseFailed) {
      lines.push(`  ${f.id}：${f.failures.join('；')}`);
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    process.exitCode = 1;
    return;
  }
  lines.push(`基线：${baseline.length}/${baseline.length} 项通过`, '');

  let caught = 0;
  MUTATIONS.forEach((m, i) => {
    const results = runChecks(m.apply(ctx));
    const target = results.find((r) => r.id === m.check);
    const hit = !target.ok && target.failures.some((f) => f.includes(m.expect));
    if (hit) caught += 1;
    const mark = hit ? '抓住' : '存活';
    lines.push(`  ${String(i + 1).padStart(2)}. ${mark}  ${m.check.padEnd(20)} ${m.why}`);
    if (!hit) {
      // 存活时把「实际发生了什么」打出来：只报「存活」等于让下一个人重新查一遍
      const actual = target.ok ? '这项检查没有变红' : `变红了，但原因不是预期的「${m.expect}」：${target.failures.join('；')}`;
      lines.push(`        · ${actual}`);
    }
  });

  lines.push('');
  lines.push(`变异测试${caught === MUTATIONS.length ? '通过' : '失败'}：${caught}/${MUTATIONS.length} 个变异被抓住`);
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = caught === MUTATIONS.length ? 0 : 1;
}

main();
