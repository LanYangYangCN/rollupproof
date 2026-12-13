import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDuration,
  parseTime,
  bucketStart,
  bucketIndex,
  isAligned,
  formatDuration,
  TimeError,
} from '../src/time.mjs';

test('parseDuration 接受全部单位', () => {
  assert.equal(parseDuration('1ms'), 1);
  assert.equal(parseDuration('30s'), 30_000);
  assert.equal(parseDuration('5m'), 300_000);
  assert.equal(parseDuration('1h'), 3_600_000);
  assert.equal(parseDuration('1d'), 86_400_000);
  assert.equal(parseDuration('2w'), 1_209_600_000);
});

test('parseDuration 拒绝非法输入', () => {
  for (const bad of ['', 'h', '1x', '-1h', '1.5h', '0h', ' 1 h ']) {
    assert.throws(() => parseDuration(bad), TimeError, `应当拒绝 "${bad}"`);
  }
  assert.throws(() => parseDuration(0), TimeError);
  assert.throws(() => parseDuration(-5), TimeError);
});

test('parseTime 支持 ISO 与纪元毫秒', () => {
  assert.equal(parseTime('2026-12-01T00:00:00Z'), Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(parseTime('2026-12-01T00:00:00+08:00'), Date.parse('2026-11-30T16:00:00Z'));
  assert.equal(parseTime(1_800_000_000_000), 1_800_000_000_000);
  assert.equal(parseTime('1800000000000'), 1_800_000_000_000);
});

test('parseTime 拒绝无法判定的时间', () => {
  assert.throws(() => parseTime('2026/12/01'), TimeError);
  assert.throws(() => parseTime('yesterday'), TimeError);
  assert.throws(() => parseTime(NaN), TimeError);
});

test('bucketStart 用 floor：锚点之前的样本落到负方向', () => {
  const anchor = Date.parse('2026-12-01T00:00:00Z');
  const width = 3_600_000;
  assert.equal(bucketStart(anchor, anchor, width), anchor);
  assert.equal(bucketStart(anchor + width - 1, anchor, width), anchor);
  assert.equal(bucketStart(anchor + width, anchor, width), anchor + width);
  assert.equal(bucketStart(anchor - 1, anchor, width), anchor - width);
  assert.equal(bucketIndex(anchor - 1, anchor, width), -1);
});

test('isAligned 只在整倍数处为真', () => {
  const anchor = 1000;
  const width = 60_000;
  assert.equal(isAligned(1000, anchor, width), true);
  assert.equal(isAligned(61_000, anchor, width), true);
  assert.equal(isAligned(60_999, anchor, width), false);
});

test('formatDuration 只输出整单位', () => {
  assert.equal(formatDuration(3_600_000), '1h');
  assert.equal(formatDuration(10_800_000), '3h');
  assert.equal(formatDuration(2_700_000), '45m');
  assert.equal(formatDuration(1500), '1500ms');
});
