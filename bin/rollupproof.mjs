#!/usr/bin/env node
// bin 入口。两件事必须在这里做、别处做不了：
//   1) EPIPE：输出接 `| head` 时下游提前关闭，不吞掉会抛未捕获异常（小输出测不出来）
//   2) process.exitCode 而不是 process.exit()：管道场景下 exit 会丢 stdout
import { main } from '../src/cli.mjs';

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

const { code, out } = main(process.argv.slice(2));
if (out) process.stdout.write(out);
process.exitCode = code;
