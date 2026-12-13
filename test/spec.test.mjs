import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec, normalizeSamples, SpecError } from '../src/spec.mjs';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const base = () => ({
  anchor: '2026-12-01T00:00:00Z',
  range: ['2026-12-01T00:00:00Z', '2026-12-01T06:00:00Z'],
  rollup: { width: '1h', aggregate: 'sum', field: 'value' },
});

test('最小合法 spec 的默认值', () => {
  const s = normalizeSpec(base());
  assert.equal(s.width, 3_600_000);
  assert.equal(s.boundary, 'left-closed');
  assert.equal(s.fill, 'skip');
  assert.equal(s.field, 'value');
  assert.equal(s.layers, null);
  assert.equal(s.anchor, T0);
});

test('anchor 缺省时取 range[0]', () => {
  const raw = base();
  delete raw.anchor;
  assert.equal(normalizeSpec(raw).anchor, T0);
});

test('layers 必须是整数倍', () => {
  const raw = { ...base(), layers: ['1h', '45m'] };
  assert.throws(() => normalizeSpec(raw), /不是第 1 层.*的整数倍|第 2 层/);
  const ok = { ...base(), layers: ['1h', '3h'] };
  assert.deepEqual(normalizeSpec(ok).layers, [3_600_000, 10_800_000]);
});

test('非法枚举值被拒绝', () => {
  const bad = (patch) => ({ ...base(), rollup: { ...base().rollup, ...patch } });
  assert.throws(() => normalizeSpec(bad({ boundary: 'closed' })), /boundary 只能是/);
  assert.throws(() => normalizeSpec(bad({ fill: 'null' })), /fill 只能是/);
  assert.throws(() => normalizeSpec(bad({ aggregate: 'median' })), /未知聚合/);
});

test('range 必须 end > start', () => {
  const raw = { ...base(), range: ['2026-12-01T06:00:00Z', '2026-12-01T00:00:00Z'] };
  assert.throws(() => normalizeSpec(raw), /end > start/);
});

test('width 大于整个 range 时拒绝（只会有 1 个桶，证明没有意义）', () => {
  const raw = { ...base(), range: ['2026-12-01T00:00:00Z', '2026-12-01T00:30:00Z'] };
  assert.throws(() => normalizeSpec(raw), /大于整个 range/);
});

test('normalizeSamples 支持数组与 { samples }', () => {
  const a = normalizeSamples([{ t: '2026-12-01T00:00:00Z', value: 1 }]);
  const b = normalizeSamples({ samples: [{ t: '2026-12-01T00:00:00Z', value: 1 }] });
  assert.equal(a.length, 1);
  assert.deepEqual(a.map((x) => x.value), b.map((x) => x.value));
  assert.equal(a[0].id, null);
});

test('normalizeSamples 的字段名可配置', () => {
  const rows = normalizeSamples([{ t: 0, amount: 5 }], 'amount');
  assert.equal(rows[0].value, 5);
  assert.throws(() => normalizeSamples([{ t: 0, amount: 5 }], 'value'), /缺少字段 "value"/);
});

test('normalizeSamples 拒绝非有限数字与非法时间', () => {
  assert.throws(() => normalizeSamples([{ t: 0, value: Infinity }]), /有限数字/);
  assert.throws(() => normalizeSamples([{ t: 'nope', value: 1 }]), SpecError);
  assert.throws(() => normalizeSamples([{ value: 1 }]), /缺少 t/);
  assert.throws(() => normalizeSamples({ nope: [] }), /samples 必须是数组/);
});
