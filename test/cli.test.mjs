import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'bin', 'rollupproof.mjs');
const fx = (name) => join(root, 'examples', 'fixtures', name);

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8', ...opts });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

test('check 干净夹具：退出 0 且输出 PROVEN', () => {
  const r = run(['check', '--spec', fx('spec-clean.json'), '--samples', fx('samples-main.json')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /结论：PROVEN（退出码 0）/);
  assert.match(r.out, /覆盖       通过/);
});

test('check 右闭夹具：退出 1 且输出 VIOLATED', () => {
  const r = run(['check', '--spec', fx('spec-right-closed.json'), '--samples', fx('samples-main.json')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /结论：VIOLATED（退出码 1）/);
  assert.match(r.out, /\[RP010\]/);
});

test('check 审计夹具：退出 1 且报 RP040', () => {
  const r = run(['check', '--spec', fx('spec-clean.json'), '--samples', fx('samples-main.json'), '--buckets', fx('published-drift.json')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /\[RP040\]/);
  assert.match(r.out, /表内写错/);
});

test('check --json 输出可解析且退出码与文本模式一致', () => {
  const r = run(['check', '--spec', fx('spec-right-closed.json'), '--samples', fx('samples-main.json'), '--json']);
  assert.equal(r.code, 1);
  const parsed = JSON.parse(r.out);
  assert.equal(parsed.verdict, 'VIOLATED');
  assert.equal(parsed.exitCode, 1);
  assert.equal(parsed.findings[0].code, 'RP010');
  assert.equal(parsed.stats.samples, 26);
});

test('check --verbose 打印桶明细', () => {
  const r = run(['check', '--spec', fx('spec-clean.json'), '--samples', fx('samples-main.json'), '--verbose']);
  assert.equal(r.code, 0);
  assert.match(r.out, /桶明细：/);
  assert.match(r.out, /2026-12-01T00:00:00Z/);
});

test('explain 只讲偏差，不重复整份报告', () => {
  const r = run(['explain', '--spec', fx('spec-avg-layers.json'), '--samples', fx('samples-main.json')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /偏差模型 weight/);
  assert.doesNotMatch(r.out, /证明义务/);
});

test('merge 是描述型命令：永远退出 0', () => {
  const r = run(['merge']);
  assert.equal(r.code, 0);
  assert.match(r.out, /avg             否/);
  assert.match(r.out, /count_distinct  否/);
});

test('merge --aggregate avg 给出可执行反例', () => {
  const r = run(['merge', '--aggregate', 'avg']);
  assert.equal(r.code, 0);
  assert.match(r.out, /均值的均值 5，真实均值 7\.5/);
});

test('merge --aggregate p95 给出两对桶的见证', () => {
  const r = run(['merge', '--aggregate', 'p95']);
  assert.equal(r.code, 0);
  assert.match(r.out, /合并结果不同/);
});

test('merge 未知聚合退出 2', () => {
  const r = run(['merge', '--aggregate', 'median']);
  assert.equal(r.code, 2);
  assert.match(r.out, /未知聚合 "median"/);
});

test('rules 列出全部规则且退出 0', () => {
  const r = run(['rules']);
  assert.equal(r.code, 0);
  assert.match(r.out, /RP001/);
  assert.match(r.out, /RP051/);
});

test('--version 与 --help 退出 0', () => {
  assert.equal(run(['--version']).code, 0);
  assert.match(run(['--version']).out, /rollupproof 0\.1\.0/);
  assert.equal(run(['--help']).code, 0);
  assert.equal(run([]).code, 0, '无参数打印用法并退出 0');
});

test('未知子命令退出 2', () => {
  const r = run(['prove']);
  assert.equal(r.code, 2);
  assert.match(r.out, /未知子命令 "prove"/);
});

test('缺参数退出 2', () => {
  assert.equal(run(['check']).code, 2);
  assert.match(run(['check']).out, /缺少 --spec/);
  assert.equal(run(['check', '--spec', fx('spec-clean.json')]).code, 2);
});

test('文件不存在退出 2 且指出路径', () => {
  const r = run(['check', '--spec', 'nope.json', '--samples', fx('samples-main.json')]);
  assert.equal(r.code, 2);
  assert.match(r.out, /无法读取 spec 文件 "nope.json"/);
});

test('非法 JSON 退出 2', () => {
  const r = run(['check', '--spec', join(root, 'package.json'), '--samples', fx('samples-main.json')]);
  // package.json 是合法 JSON 但不是合法 spec：应报输入错误而不是崩溃
  assert.equal(r.code, 2);
  assert.match(r.out, /输入错误/);
});

test('空样本夹具退出 3', () => {
  const r = run(['check', '--spec', fx('spec-clean.json'), '--samples', fx('samples-empty.json')]);
  assert.equal(r.code, 3);
  assert.match(r.out, /结论：UNDECIDABLE（退出码 3）/);
});

test('输出接 head 不会因 EPIPE 崩溃', () => {
  const r = spawnSync('/bin/sh', ['-c', `"${process.execPath}" "${bin}" rules | head -2`], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stderr ?? '', /EPIPE/);
});
