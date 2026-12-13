// 叶子模块：时间与桶算术。零内部 import。
// 刻意只支持固定宽度（ms/s/m/h/d/w）+ UTC 纪元毫秒，不支持日历月/年与本地时区。
// 理由写在 ARCHITECTURE.md §3：日历宽度的桶不是等长区间，「每桶宽度相同」这个前提一旦破掉，
// 覆盖不变量与层级整除判定都要换一套数学，收益远小于成本。

const UNIT_MS = Object.freeze({
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
});

const DURATION_RE = /^(\d+)(ms|s|m|h|d|w)$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export class TimeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeError';
  }
}

/** "1h" / "30m" / "7d" → 毫秒。非法输入抛 TimeError。 */
export function parseDuration(text) {
  if (typeof text === 'number') {
    if (!Number.isInteger(text) || text <= 0) throw new TimeError(`宽度必须是正整数毫秒：${text}`);
    return text;
  }
  if (typeof text !== 'string') throw new TimeError(`宽度必须是字符串或数字：${typeof text}`);
  const m = DURATION_RE.exec(text.trim());
  if (!m) throw new TimeError(`无法解析宽度 "${text}"，只接受 <正整数><ms|s|m|h|d|w>`);
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0) throw new TimeError(`宽度必须是正整数："${text}"`);
  return n * UNIT_MS[m[2]];
}

/** ISO 字符串 / 纪元毫秒 → 纪元毫秒。不带时区的字符串按 UTC 解释（不做本地时区推断）。 */
export function parseTime(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TimeError(`时间戳必须是有限数字：${value}`);
    return Math.trunc(value);
  }
  if (typeof value !== 'string') throw new TimeError(`时间必须是 ISO 字符串或纪元毫秒：${typeof value}`);
  const text = value.trim();
  if (/^-?\d+$/.test(text)) return Number(text);
  if (!ISO_RE.test(text)) throw new TimeError(`无法解析时间 "${value}"，只接受 ISO 8601（含 Z 或 ±HH:MM）或纪元毫秒`);
  const hasZone = /Z$|[+-]\d{2}:\d{2}$/.test(text);
  const ms = Date.parse(hasZone ? text : `${text}Z`);
  if (Number.isNaN(ms)) throw new TimeError(`无法解析时间 "${value}"`);
  return ms;
}

export function formatTime(ms) {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/**
 * 桶起点 = anchor + floor((t - anchor) / width) * width。
 * 用 floor 而不是 trunc：anchor 之前的样本必须落到负方向的桶里，trunc 会让它归到 0 号桶。
 * 对齐锚点是**显式**的（spec.anchor），不默认 UTC 零点 —— 否则「按本地日切」与「按 UTC 日切」
 * 的差异会被悄悄吞掉，而它正是跨时区报表最常见的错因之一。
 */
export function bucketStart(t, anchor, width) {
  return anchor + Math.floor((t - anchor) / width) * width;
}

/** 桶序号（可为负）。 */
export function bucketIndex(t, anchor, width) {
  return Math.floor((t - anchor) / width);
}

export function isAligned(t, anchor, width) {
  const off = t - anchor;
  return Number.isInteger(off / width);
}

/** 毫秒 → 人类可读宽度（"1h" / "45m"）。只用于展示，不参与判定。 */
export function formatDuration(ms) {
  const units = [
    ['w', 7 * 86400000],
    ['d', 86400000],
    ['h', 3600000],
    ['m', 60000],
    ['s', 1000],
  ];
  for (const [suffix, size] of units) {
    if (ms >= size && ms % size === 0) return `${ms / size}${suffix}`;
  }
  return `${ms}ms`;
}

export const KNOWN_UNITS = Object.freeze(Object.keys(UNIT_MS));
