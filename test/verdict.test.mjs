import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec, normalizeSamples, normalizePublished } from '../src/spec.mjs';
import { prove, findingsFromCrossCheck, findingsFromDeviation } from '../src/verdict.mjs';
import { EXIT_CODES, VERDICTS, SEVERITY } from '../src/rules.mjs';
import { renderText } from '../src/report.mjs';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3_600_000;

function specOf(rollup = {}, layers) {
  return normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T03:00:00Z'],
    rollup: { width: '1h', aggregate: 'sum', field: 'value', ...rollup },
    ...(layers ? { layers } : {}),
  });
}

const samples = (offsets) =>
  normalizeSamples(offsets.map((off, i) => ({ t: T0 + off, value: i + 1, id: `s${i}` })));

test('干净的方案得到 PROVEN / 退出码 0', () => {
  const r = prove(specOf(), samples([1000, 2000, H + 1000]));
  assert.equal(r.verdict, VERDICTS.PROVEN);
  assert.equal(r.exitCode, EXIT_CODES.PROVEN);
  assert.equal(r.findings.length, 0);
});

test('右闭边界得到 VIOLATED / 退出码 1，且根因排在前面', () => {
  const r = prove(specOf({ boundary: 'right-closed' }), samples([0, 1000, 3 * H]));
  assert.equal(r.verdict, VERDICTS.VIOLATED);
  assert.equal(r.exitCode, 1);
  const codes = r.findings.map((f) => f.code);
  assert.deepEqual(codes, ['RP010', 'RP012'], '漏算必须排在越界之前：先修边界语义再谈越界');
});

test('空样本集是 UNDECIDABLE 而不是通过', () => {
  const r = prove(specOf(), []);
  assert.equal(r.verdict, VERDICTS.UNDECIDABLE);
  assert.equal(r.exitCode, EXIT_CODES.UNDECIDABLE);
  assert.equal(r.findings[0].code, 'RP051');
});

test('avg 跨层是 RP020（值不可合并），但层级本身通过', () => {
  const r = prove(specOf({ aggregate: 'avg' }, ['1h', '3h']), samples([1000, 2000, H + 1000]));
  const codes = r.findings.map((f) => f.code);
  assert.deepEqual(codes, ['RP020']);
  assert.equal(r.obligations.hierarchy.clean, true);
});

test('p95 跨层同时报 RP020 与 RP021，且只报一次 RP021', () => {
  const r = prove(specOf({ aggregate: 'p95' }, ['1h', '3h']), samples([1000, 2000]));
  const codes = r.findings.map((f) => f.code);
  assert.deepEqual(codes, ['RP020', 'RP021'], '同一个根因不能报两遍');
  assert.equal(r.obligations.hierarchy.blocked, true);
});

test('min + fill=zero 触发 RP030 并给出真原因', () => {
  // 中间那个小时留空：补零后它的值是 0，值路径合并时 0 会变成新的最小值
  const s = normalizeSamples([
    { t: T0 + 1000, value: 5, id: 'a' },
    { t: T0 + 2 * H + 1000, value: 7, id: 'c' },
  ]);
  const r = prove(specOf({ aggregate: 'min', fill: 'zero' }, ['1h', '3h']), s);
  const f = r.findings.find((x) => x.code === 'RP030');
  assert.ok(f, '必须报 RP030');
  assert.match(f.message, /合并 0 ≠ 直算 5/);
  assert.match(f.detail.hint, /补成 0/);
});

test('已发布表的值写错：RP040 + dataError 分解', () => {
  const s = samples([1000, 2000]);
  const r = prove(specOf(), s, {
    published: [
      { start: T0, value: 99 },
      { start: T0 + H, value: null },
      { start: T0 + 2 * H, value: null },
    ],
  });
  assert.equal(r.verdict, VERDICTS.VIOLATED);
  assert.equal(r.findings[0].code, 'RP040');
  assert.equal(r.obligations.deviation.parts.dataError, 96);
  assert.equal(r.obligations.deviation.residual, 0);
});

test('已发布表的桶有缺口：RP001 先于 RP010', () => {
  const s = samples([1000, H + 1000, 2 * H + 1000]);
  const r = prove(specOf(), s, {
    published: [
      { start: T0, value: 1 },
      { start: T0 + 2 * H, value: 3 },
    ],
  });
  const codes = r.findings.map((f) => f.code);
  assert.deepEqual(codes, ['RP001', 'RP010'], '先报平铺缺口，再报由此导致的漏算');
});

test('重复样本 id 触发 RP050', () => {
  const s = normalizeSamples([
    { t: T0 + 1000, value: 1, id: 'dup' },
    { t: T0 + 2000, value: 2, id: 'dup' },
  ]);
  const r = prove(specOf(), s);
  assert.ok(r.findings.some((f) => f.code === 'RP050'));
});

test('时间戳逆序只报 info，不改变结论', () => {
  const s = normalizeSamples([
    { t: T0 + 2000, value: 1, id: 'a' },
    { t: T0 + 1000, value: 2, id: 'b' },
  ]);
  const r = prove(specOf(), s);
  const f = r.findings.find((x) => x.code === 'RP052');
  assert.equal(f.severity, 'info');
  assert.equal(r.verdict, VERDICTS.PROVEN);
  assert.equal(r.exitCode, 0);
});

test('结论里带上 obligations 的全部五项', () => {
  const r = prove(specOf(), samples([1000]));
  assert.deepEqual(Object.keys(r.obligations).sort(), [
    'coverage',
    'crossCheck',
    'deviation',
    'hierarchy',
    'mergeability',
    'published',
  ].sort());
});

// ── 只能靠「坏表」撞出来的三条：RP002 / RP003 / RP011 ──────────────
// 干净网格上这三条永远不会出现。一条只被坏输入触发的规则最容易写成永不触发，
// 所以它们必须各有一条用例，而且要断言「顺序也是对的」——对齐是几何前提，
// 重叠是它的后果，重复消费是重叠的后果。
test('起点未对齐 + 互相重叠的表：RP003 → RP002 → RP011', () => {
  const published = normalizePublished([
    { start: T0, value: 3 },
    { start: T0 + H / 2, value: 2 },
  ]);
  const s = normalizeSamples([
    { t: T0 + 600_000, value: 1, id: 'a' },
    { t: T0 + H / 2 + 600_000, value: 2, id: 'b' },
  ]);
  const r = prove(specOf(), s, { published });
  assert.deepEqual(r.findings.map((f) => f.code), ['RP003', 'RP002', 'RP011']);
  assert.equal(r.exitCode, 1);
  // 表里的值按明细算对了，所以不该顺带报 RP040 —— 否则这条用例会掩盖真正的归因
  assert.ok(!r.findings.some((f) => f.code === 'RP040'));
  // 差额必须精确归到「重复多算」，不是残差
  assert.equal(r.obligations.deviation.parts.duplicate, 2);
  assert.equal(r.obligations.deviation.residual, 0);
});

test('fill=zero 把空桶算成 0：单独报 RP032，不被 RP020/RP030 遮住', () => {
  const spec = normalizeSpec({
    anchor: '2026-12-01T00:00:00Z',
    range: ['2026-12-01T00:00:00Z', '2026-12-01T03:00:00Z'],
    rollup: { width: '1h', aggregate: 'avg', field: 'value', fill: 'zero' },
  });
  // 中间那个小时故意留空：这是 RP032 唯一的触发条件
  const s = normalizeSamples([
    { t: T0 + 1000, value: 10, id: 'a' },
    { t: T0 + 2 * H + 1000, value: 30, id: 'b' },
  ]);
  const r = prove(spec, s);
  assert.deepEqual(r.findings.map((f) => f.code), ['RP032']);
  assert.equal(r.obligations.coverage.emptyBuckets.length, 1);
  assert.equal(r.verdict, VERDICTS.VIOLATED);
});

// ── 两条「自证不可信」的规则：RP041 / RP042 ────────────────────────
// 它们在正常输入下永远不触发（两条实现本来就该一致、恒等式按构造恒成立）。
// 如果只内联在 prove() 里，就没有任何用例能覆盖它们 —— 检测不到自身错误的检测器等于没有。
// 所以它们被抽成纯函数：喂一份被篡改的证据，验证「证据说错 → 结论必须说错」。
test('RP041：双实现不一致 → 弃权（退出码 3），不是「有问题」', () => {
  const f = findingsFromCrossCheck({ checked: 3, mismatches: [{ index: 1, a: 10, b: 11 }] });
  assert.equal(f.length, 1);
  assert.equal(f[0].code, 'RP041');
  assert.equal(f[0].severity, SEVERITY.UNDECIDABLE);
  // 弃权必须映射到 3：混成 1 会让开发者去修一个不存在的数据问题
  assert.equal(EXIT_CODES[VERDICTS.UNDECIDABLE], 3);
});

test('RP041 的另一半分支：一致时不报', () => {
  assert.deepEqual(findingsFromCrossCheck({ checked: 3, mismatches: [] }), []);
  assert.deepEqual(findingsFromCrossCheck(undefined), []);
});

test('RP042：additive 分解不闭合 → 弃权', () => {
  const f = findingsFromDeviation({ model: 'additive', closed: false, residual: 7 }, { clean: true });
  assert.equal(f.length, 1);
  assert.equal(f[0].code, 'RP042');
  assert.equal(f[0].severity, SEVERITY.UNDECIDABLE);
});

test('RP042 的 weight 分支只在覆盖干净时才敢下结论', () => {
  const dev = { model: 'weight', closed: false, residual: 1 };
  assert.equal(findingsFromDeviation(dev, { clean: false }).length, 0, '覆盖不干净时差额该由覆盖解释，怪到权重上是归因错误');
  assert.equal(findingsFromDeviation(dev, { clean: true }).length, 1);
  assert.equal(findingsFromDeviation({ model: 'additive', closed: true }, { clean: true }).length, 0);
  assert.equal(findingsFromDeviation({ model: 'coverage-only' }, { clean: true }).length, 0, '本来就不可分解的模型不该报「不闭合」');
});

// 生产者与渲染器之间的键名契约。曾经 verdict 写 detail.buckets、report 读 detail.mismatches，
// 于是「桶 N：已发布 X，明细 Y」那一行永远不打印，而 README 却照着它写了输出。
// 这类 bug 不改变任何结论、不改变退出码，只让屏幕少一行 —— 只有渲染整段文本才能发现。
test('RP040 的逐桶明细真的会出现在渲染结果里', () => {
  const published = normalizePublished([
    { start: T0, value: 106 },
    { start: T0 + H, value: 46 },
    { start: T0 + 2 * H, value: 91 }, // 明细是 86，表里写错 5
  ]);
  const s = normalizeSamples([
    { t: T0, value: 100, id: 'edge' },
    { t: T0 + 60_000, value: 6, id: 'a' },
    { t: T0 + H + 60_000, value: 40, id: 'b' },
    { t: T0 + H + 120_000, value: 6, id: 'c' },
    { t: T0 + 2 * H + 60_000, value: 40, id: 'd' },
    { t: T0 + 2 * H + 120_000, value: 46, id: 'e' },
  ]);
  const r = prove(specOf(), s, { published });
  const f = r.findings.find((x) => x.code === 'RP040');
  assert.ok(f, '这张表写错了值，必须报 RP040');
  assert.equal(f.detail.mismatches[0].index, 2);
  assert.equal(f.detail.mismatches[0].published, 91);
  assert.equal(f.detail.mismatches[0].direct, 86);
  // 真正锁住契约的是这一行：渲染出来必须看得见，而不是只存在于对象里
  assert.match(renderText(r), /桶 2：已发布 91，明细 86/);
});
