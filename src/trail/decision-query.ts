// decision-query — kind-wise 查询与分组统计（读侧纯函数）/ kind-wise query and rollups; pure read-side functions
// 为什么查询不读盘 / Why no IO here: 读盘只有一条路（readRecords），坏行口径只在那里定义一次。查询拿已解析的记录
// 数组，纯函数才可被 CLI、analyze、测试三处复用，且永远不会把「坏行被跳过」的语义带进统计。

import type { SurfaceId, TrailRecord, TrailVerdict } from './types.js';

/** 查询过滤条件 / Query filter */
export interface DecisionFilter {
  kind?: string;
  surface?: SurfaceId;
  verdict?: TrailVerdict;
  actor?: string;
  since?: string;   // ISO8601 下界（含）
  until?: string;   // ISO8601 上界（含）
  limit?: number;   // 只取最近 N 条（在过滤之后）
}

/** 决策种类汇总行 / Per-kind rollup row */
export interface KindStat {
  total: number;
  pass: number;
  warn: number;
  fail: number;
}

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** 按条件筛选决策记录 / Filter decision records. since/until 走 ISO8601 字符串比较：同格式 ISO 串的字典序即时间序，无需 Date 解析。 */
export function queryDecisions(records: TrailRecord[], f: DecisionFilter): TrailRecord[] {
  const out = records.filter((r) => {
    if (!str(r.kind)) return false; // 只查决策条目（面留痕不在决策查询面内）
    if (f.kind !== undefined && r.kind !== f.kind) return false;
    if (f.surface !== undefined && r.surface !== f.surface) return false;
    if (f.verdict !== undefined && r.verdict !== f.verdict) return false;
    if (f.actor !== undefined && r.actor !== f.actor) return false;
    if (f.since !== undefined && !(typeof r.ts === 'string' && r.ts >= f.since)) return false;
    if (f.until !== undefined && !(typeof r.ts === 'string' && r.ts <= f.until)) return false;
    return true;
  });
  if (f.limit !== undefined && f.limit >= 0 && out.length > f.limit) {
    return out.slice(out.length - f.limit); // 最近 N 条：账本越往后越新
  }
  return out;
}

/** kind-wise 分组统计 / Group records by decision kind. blocked 计入 total 但不在 pass/warn/fail 三列（它不是裁决，是未执行）——三列相加小于 total 是预期的。 */
export function groupByKind(records: TrailRecord[]): Record<string, KindStat> {
  const out: Record<string, KindStat> = {};
  for (const r of records) {
    if (!str(r.kind)) continue;
    const row = (out[r.kind] ??= { total: 0, pass: 0, warn: 0, fail: 0 });
    row.total += 1;
    if (r.verdict === 'pass') row.pass += 1;
    else if (r.verdict === 'warn') row.warn += 1;
    else if (r.verdict === 'fail') row.fail += 1;
  }
  return out;
}
