// 公开 API。库用户与 CLI 走同一条路径，避免「CLI 对但库不对」。
export { parseDuration, parseTime, formatTime, bucketStart, bucketIndex, isAligned } from './time.mjs';
export {
  getAggregate,
  listAggregates,
  mergeValues,
  mergeStates,
  avgOfAvgsCounterexample,
  findPercentileMergeCounterexample,
  PERCENTILE_METHOD,
} from './aggregates.mjs';
export { tile, contains, checkTiling, findOverlaps, consumptionCounts } from './intervals.mjs';
export { normalizeSpec, normalizeSamples, normalizePublished, specFromJson, BOUNDARIES, FILL_MODES } from './spec.mjs';
export { rollupSamples, mergeBuckets } from './rollup.mjs';
export { directBuckets, directTotal } from './closed.mjs';
export { proveCoverage } from './coverage.mjs';
export { crossCheck, comparePublished, decompose, nearlyEqual } from './fidelity.mjs';
export { assessMergeability, counterexampleFor, mergeabilityTable } from './mergeability.mjs';
export { proveHierarchy } from './hierarchy.mjs';
export { prove, findingsFromCrossCheck, findingsFromDeviation } from './verdict.mjs';
export { RULES, SEVERITY, LAYERS, EXIT_CODES, VERDICTS, rule, listRules } from './rules.mjs';
export { renderText, renderRules, renderMergeTable, fmtNum } from './report.mjs';
export { main, parseArgs, USAGE, VERSION } from './cli.mjs';
