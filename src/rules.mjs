// 规则表。code → 严重度 / 层 / 标题 / 因果序。
// causeOrder 是「修的时候先修哪个」，不是「哪个更严重」：
// 覆盖坏了，保真必然坏；先修保真就是修症状。报告里第一条必须是根因。
export const SEVERITY = Object.freeze({
  ERROR: 'error',
  WARN: 'warn',
  INFO: 'info',
  UNDECIDABLE: 'undecidable',
});

export const LAYERS = Object.freeze({
  INPUT: 'input',
  TILING: 'tiling',
  COVERAGE: 'coverage',
  MERGE: 'merge',
  HIERARCHY: 'hierarchy',
  FIDELITY: 'fidelity',
});

export const RULES = Object.freeze([
  { code: 'RP001', severity: SEVERITY.ERROR, layer: LAYERS.TILING, causeOrder: 1, title: '桶平铺有缺口', fix: '让相邻桶首尾相接（前一个 end 必须等于后一个 start）' },
  { code: 'RP002', severity: SEVERITY.ERROR, layer: LAYERS.TILING, causeOrder: 2, title: '桶之间重叠', fix: '同一时刻只能属于一个桶；重叠会让样本被算两次' },
  { code: 'RP003', severity: SEVERITY.ERROR, layer: LAYERS.TILING, causeOrder: 1, title: '桶起点未对齐网格', fix: '桶起点必须是 anchor + k·width' },

  { code: 'RP010', severity: SEVERITY.ERROR, layer: LAYERS.COVERAGE, causeOrder: 3, title: '样本未被任何桶消费', fix: '检查 boundary 与 range 起点的关系（right-closed 会丢掉 range.start 那一刻）' },
  { code: 'RP011', severity: SEVERITY.ERROR, layer: LAYERS.COVERAGE, causeOrder: 4, title: '样本被多个桶消费', fix: '检查桶区间是否重叠、以及 boundary 是否被两侧同时按闭区间处理' },
  { code: 'RP012', severity: SEVERITY.ERROR, layer: LAYERS.COVERAGE, causeOrder: 3, title: '范围外的样本被消费', fix: '最后一个桶越过了 range.end，且 boundary 把它闭进来了' },

  { code: 'RP020', severity: SEVERITY.ERROR, layer: LAYERS.MERGE, causeOrder: 5, title: '聚合值不可跨桶合并', fix: '改存 state（如 sum+count），或保留原始值' },
  { code: 'RP021', severity: SEVERITY.ERROR, layer: LAYERS.MERGE, causeOrder: 5, title: '聚合状态不可跨桶合并', fix: '换可合并的近似结构（t-digest / HLL）或保留原始值' },

  { code: 'RP030', severity: SEVERITY.ERROR, layer: LAYERS.HIERARCHY, causeOrder: 6, title: '层级合并结果与明细直算不一致', fix: '先确认低层覆盖干净；若低层有空桶且 fill=zero，检查该聚合是否真能被值合并（min/max 会被 0 污染）' },
  // 曾经这里有一条 RP031「层宽不是整数倍」。删掉的理由：层宽整除性在 normalizeSpec 就抛 SpecError
  // （退出码 2），没有任何输入能让它作为 finding 出现 —— 一条永不触发的规则只会让人以为「这里被检查过了」。
  // 「永不触发的分支」和「没有分支」的区别是：前者会骗人。
  { code: 'RP032', severity: SEVERITY.ERROR, layer: LAYERS.HIERARCHY, causeOrder: 6, title: 'fill=zero 改变了均值', fix: '补零会稀释 avg；要么 skip，要么在查询侧显式加权' },

  { code: 'RP040', severity: SEVERITY.ERROR, layer: LAYERS.FIDELITY, causeOrder: 7, title: '已发布桶值与明细不一致', fix: '按明细重算该桶，并检查该桶的样本是否被正确消费' },
  { code: 'RP041', severity: SEVERITY.UNDECIDABLE, layer: LAYERS.FIDELITY, causeOrder: 8, title: '双实现结果不一致', fix: '这是工具自身的错误，不是数据的问题：本次结论不可信' },
  { code: 'RP042', severity: SEVERITY.UNDECIDABLE, layer: LAYERS.FIDELITY, causeOrder: 8, title: '偏差分解不闭合', fix: '分解恒等式不成立说明归因不可信：本次结论不可信' },

  { code: 'RP050', severity: SEVERITY.ERROR, layer: LAYERS.INPUT, causeOrder: 0, title: '样本 id 重复', fix: '同一 id 出现两次会让「消费一次」的判据失去意义' },
  { code: 'RP051', severity: SEVERITY.UNDECIDABLE, layer: LAYERS.INPUT, causeOrder: 0, title: '样本集为空', fix: '空输入不能证明任何事：这不是通过，是没结论' },
  { code: 'RP052', severity: SEVERITY.INFO, layer: LAYERS.INPUT, causeOrder: 0, title: '样本时间戳非单调', fix: '本工具不要求有序，但无序输入常见于多源合并，值得确认' },
]);

const BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export function rule(code) {
  const r = BY_CODE.get(code);
  if (!r) throw new Error(`未知规则码 ${code}`);
  return r;
}

export function listRules() {
  return RULES.map((r) => ({ ...r }));
}

export const EXIT_CODES = Object.freeze({
  PROVEN: 0,
  VIOLATED: 1,
  USAGE: 2,
  UNDECIDABLE: 3,
});

export const VERDICTS = Object.freeze({
  PROVEN: 'PROVEN',
  VIOLATED: 'VIOLATED',
  UNDECIDABLE: 'UNDECIDABLE',
});
