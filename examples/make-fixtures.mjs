// 生成全部夹具。夹具必须可复现：同一条命令永远得到同一批字节。
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'fixtures');
mkdirSync(dir, { recursive: true });

const T0 = Date.parse('2026-12-01T00:00:00Z');
const H = 3600_000;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

// 每小时 4 个样本（第 60/600/1800/3000 秒），值 = 小时序号×10 + 序号
function hourlySamples({ skipHours = [] } = {}) {
  const out = [];
  for (let h = 0; h < 6; h += 1) {
    if (skipHours.includes(h)) continue;
    for (let k = 0; k < 4; k += 1) {
      out.push({ id: `h${h}-${k}`, t: iso(T0 + h * H + [60, 600, 1800, 3000][k] * 1000), value: h * 10 + k });
    }
  }
  return out;
}

const samplesMain = [
  // 恰好落在 range.start 上的样本：left-closed 能消费，right-closed 会丢掉它
  { id: 'edge-start', t: iso(T0), value: 100 },
  ...hourlySamples(),
  // 恰好落在 range.end 上的样本：按契约不属于本次范围，但 right-closed 的最后一个桶会把它闭进来
  { id: 'edge-end', t: iso(T0 + 6 * H), value: 999 },
];

const spec = (over = {}) => ({
  anchor: iso(T0),
  range: [iso(T0), iso(T0 + 6 * H)],
  rollup: { width: '1h', aggregate: 'sum', field: 'value', boundary: 'left-closed', fill: 'skip', ...(over.rollup ?? {}) },
  ...(over.layers ? { layers: over.layers } : {}),
});

const files = {
  'samples-main.json': { samples: samplesMain },
  'samples-gap.json': { samples: [{ id: 'edge-start', t: iso(T0), value: 100 }, ...hourlySamples({ skipHours: [3] })] },
  'samples-empty.json': { samples: [] },
  'spec-clean.json': spec(),
  'spec-right-closed.json': spec({ rollup: { boundary: 'right-closed' } }),
  'spec-avg-layers.json': spec({ rollup: { aggregate: 'avg' }, layers: ['1h', '3h'] }),
  'spec-p95-layers.json': spec({ rollup: { aggregate: 'p95' }, layers: ['1h', '3h'] }),
  'spec-fill-zero.json': spec({ rollup: { aggregate: 'avg', fill: 'zero' }, layers: ['1h', '3h'] }),
  // min + 补零：值可合并的聚合，一旦补零就不可合并了（0 会变成新的最小值）
  'spec-min-fill-zero.json': spec({ rollup: { aggregate: 'min', fill: 'zero' }, layers: ['1h', '3h'] }),
  'published-drift.json': {
    buckets: [0, 1, 2, 3, 4, 5].map((h) => ({
      start: iso(T0 + h * H),
      // 小时 2 的桶写错 +5（真实值 86），其余按明细算（含 edge-start 的 100）
      value: h === 2 ? 91 : h === 0 ? 106 : h * 40 + 6,
    })),
  },
  'published-gap.json': {
    buckets: [0, 1, 3, 4, 5].map((h) => ({ start: iso(T0 + h * H), value: h === 0 ? 106 : h * 40 + 6 })),
  },
  // 一张「起点既没对齐、又互相重叠」的表。用来触发 RP002 / RP003 / RP011 三条规则 ——
  // 在干净网格上这三条永远不会出现，只能靠一张坏表撞出来。
  // 值按明细算好（桶 0 = 1+2 = 3，桶 1 = 2），所以不会顺带报 RP040。
  'published-overlap.json': {
    buckets: [
      { start: iso(T0), value: 3 },
      { start: iso(T0 + H / 2), value: 2 },
    ],
  },
  'samples-overlap.json': {
    samples: [
      { id: 'a', t: iso(T0 + 600_000), value: 1 },
      { id: 'b', t: iso(T0 + H / 2 + 600_000), value: 2 },
    ],
  },
  // avg + 补零：不声明 layers，专门用来把 RP032 单独撞出来（不被 RP020/RP030 遮住）
  'spec-avg-fill-zero.json': spec({ rollup: { aggregate: 'avg', fill: 'zero' } }),
};

for (const [name, body] of Object.entries(files)) {
  writeFileSync(join(dir, name), `${JSON.stringify(body, null, 2)}\n`);
}
console.log(`wrote ${Object.keys(files).length} fixtures to examples/fixtures/`);
