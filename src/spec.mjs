// 规格解析与校验。把外部 JSON 变成内部规范化结构，非法输入在这里一次性拦住。
import { parseDuration, parseTime, TimeError } from './time.mjs';
import { getAggregate, AggregateError } from './aggregates.mjs';

export const BOUNDARIES = Object.freeze(['left-closed', 'right-closed']);
export const FILL_MODES = Object.freeze(['skip', 'zero']);

export class SpecError extends Error {
  constructor(message, path = '') {
    super(path ? `${path}: ${message}` : message);
    this.name = 'SpecError';
    this.path = path;
  }
}

function requireObject(v, path) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    throw new SpecError(`必须是对象，收到 ${Array.isArray(v) ? 'array' : typeof v}`, path);
  }
  return v;
}

export function normalizeSpec(raw) {
  const spec = requireObject(raw, 'spec');

  const anchorRaw = spec.anchor ?? (Array.isArray(spec.range) ? spec.range[0] : undefined);
  if (anchorRaw === undefined) throw new SpecError('缺少 anchor（对齐锚点）', 'spec.anchor');
  const anchor = parseTime(anchorRaw);

  if (!Array.isArray(spec.range) || spec.range.length !== 2) {
    throw new SpecError('range 必须是 [start, end] 两个时间', 'spec.range');
  }
  const start = parseTime(spec.range[0]);
  const end = parseTime(spec.range[1]);
  if (!(end > start)) throw new SpecError(`range 必须 end > start（${start} → ${end}）`, 'spec.range');

  const rollup = requireObject(spec.rollup, 'spec.rollup');
  if (typeof rollup.width !== 'string' && typeof rollup.width !== 'number') {
    throw new SpecError('缺少 width', 'spec.rollup.width');
  }
  const width = parseDuration(rollup.width);
  if (width > end - start) {
    throw new SpecError(`width（${width}ms）大于整个 range（${end - start}ms），只会有 1 个桶`, 'spec.rollup.width');
  }

  const aggregate = rollup.aggregate;
  if (typeof aggregate !== 'string') throw new SpecError('缺少 aggregate', 'spec.rollup.aggregate');
  const desc = getAggregate(aggregate);

  const boundary = rollup.boundary ?? 'left-closed';
  if (!BOUNDARIES.includes(boundary)) {
    throw new SpecError(`boundary 只能是 ${BOUNDARIES.join(' | ')}，收到 "${boundary}"`, 'spec.rollup.boundary');
  }

  const fill = rollup.fill ?? 'skip';
  if (!FILL_MODES.includes(fill)) {
    throw new SpecError(`fill 只能是 ${FILL_MODES.join(' | ')}，收到 "${fill}"`, 'spec.rollup.fill');
  }

  const field = rollup.field ?? 'value';
  if (typeof field !== 'string' || field.length === 0) {
    throw new SpecError('field 必须是非空字符串', 'spec.rollup.field');
  }

  let layers = null;
  if (spec.layers !== undefined && spec.layers !== null) {
    if (!Array.isArray(spec.layers) || spec.layers.length < 2) {
      throw new SpecError('layers 至少要有 2 层（如 ["1m","1h"]）', 'spec.layers');
    }
    layers = spec.layers.map((w, i) => {
      try {
        return parseDuration(w);
      } catch (err) {
        throw new SpecError(`第 ${i + 1} 层宽度非法：${err.message}`, `spec.layers[${i}]`);
      }
    });
    for (let i = 1; i < layers.length; i += 1) {
      if (layers[i] % layers[i - 1] !== 0) {
        throw new SpecError(
          `第 ${i + 1} 层（${layers[i]}ms）不是第 ${i} 层（${layers[i - 1]}ms）的整数倍，层级不可对齐`,
          `spec.layers[${i}]`,
        );
      }
    }
  }

  return {
    anchor,
    start,
    end,
    width,
    aggregate,
    desc,
    boundary,
    fill,
    field,
    layers,
  };
}

export function normalizeSamples(raw, field = 'value') {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.samples) ? raw.samples : null;
  if (!list) throw new SpecError('samples 必须是数组，或 { samples: [...] }', 'samples');
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const path = `samples[${i}]`;
    if (item === null || typeof item !== 'object') throw new SpecError('样本必须是对象', path);
    if (item.t === undefined) throw new SpecError('缺少 t（时间戳）', `${path}.t`);
    let t;
    try {
      t = parseTime(item.t);
    } catch (err) {
      if (err instanceof TimeError) throw new SpecError(err.message, `${path}.t`);
      throw err;
    }
    const value = item[field];
    if (value === undefined) throw new SpecError(`缺少字段 "${field}"`, `${path}.${field}`);
    if (typeof value !== 'number' && typeof value !== 'string') {
      throw new SpecError(`字段 "${field}" 必须是数字或字符串（count_distinct 用字符串），收到 ${typeof value}`, `${path}.${field}`);
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new SpecError(`字段 "${field}" 必须是有限数字，收到 ${value}`, `${path}.${field}`);
    }
    out.push({ i, t, value, id: item.id ?? null });
  }
  return out;
}

/**
 * 已发布桶（被审计的那张表）。必须走这一条规范化路径：
 * CLI 与库各自写一份解析，就会出现「命令行能审计、代码里全被过滤掉」这种只在一侧发生的错。
 */
export function normalizePublished(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.buckets) ? raw.buckets : null;
  if (!list) throw new SpecError('buckets 必须是数组，或 { buckets: [...] }', 'buckets');
  return list.map((item, i) => {
    if (item === null || typeof item !== 'object') throw new SpecError('桶必须是对象', `buckets[${i}]`);
    let start = item.start ?? item.t;
    if (start === undefined) throw new SpecError('缺少 start', `buckets[${i}].start`);
    if (typeof start !== 'number') {
      const ms = parseTime(start);
      start = ms;
    }
    if (item.value === undefined) throw new SpecError('缺少 value', `buckets[${i}].value`);
    return { start, value: item.value, index: item.index };
  });
}

export function specFromJson(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new SpecError(`JSON 解析失败：${err.message}`);
  }
  return normalizeSpec(raw);
}

export { AggregateError };
