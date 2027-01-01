// decision-schema — 决策条目 schema 与校验（写入前唯一门）/ Decision entry schema and validation; the only gate before write
//
// 为什么单独一层 / Why a separate schema layer:
//   A 系规则扫的是 diff（行为问责）；本结构记的是「为什么这么决定」（意图问责）。两者必须同链，
//   否则出事时只能看到「改了什么」，看不到「谁基于什么理由放行」。校验在写入前做，写入后一律不可改。

import type { DecisionRecord, SurfaceId, TrailVerdict } from './types.js';
import { SURFACE_IDS, TRAIL_VERDICTS } from './types.js';

const REQUIRED_STRINGS = ['id', 'ts', 'surface', 'kind', 'actor', 'action', 'subject', 'rationale'] as const;
const OPTIONAL_STRINGS = ['taskId'] as const;
const OPTIONAL_STR_ARRAYS = ['evidence', 'ruleIds'] as const;
const KNOWN = new Set<string>([...REQUIRED_STRINGS, ...OPTIONAL_STRINGS, ...OPTIONAL_STR_ARRAYS, 'verdict']);

/** 校验一条决策 / Validate one decision. 严格：未知字段也报错——拼错的 rationale 会静默变成「没有理由的放行」，那正是本层要防的。 */
export function validateDecision(raw: unknown): { value: DecisionRecord | null; errors: string[] } {
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: null, errors: ['decision 必须是对象 / decision must be an object'] };
  }
  const obj = raw as Record<string, unknown>;

  for (const key of REQUIRED_STRINGS) {
    const v = obj[key];
    if (typeof v !== 'string' || v.trim() === '') errors.push(`${key} 必须是非空字符串 / ${key} must be a non-empty string`);
  }
  for (const key of OPTIONAL_STRINGS) {
    const v = obj[key];
    if (v !== undefined && (typeof v !== 'string' || v.trim() === '')) errors.push(`${key} 若给必须是非空字符串`);
  }
  for (const key of OPTIONAL_STR_ARRAYS) {
    const v = obj[key];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) errors.push(`${key} 若是数组则每项必须是字符串`);
  }

  const surface = obj.surface;
  if (typeof surface === 'string' && !SURFACE_IDS.includes(surface as SurfaceId)) {
    errors.push(`surface 不在 16 面枚举内: ${surface}`);
  }
  const verdict = obj.verdict;
  if (typeof verdict !== 'string' || !TRAIL_VERDICTS.includes(verdict as TrailVerdict)) {
    errors.push(`verdict 必须是 ${TRAIL_VERDICTS.join('/')} 之一`);
  }
  // ts 必须定形（UTC + 毫秒可选）：+08:00 与 Z 混排后字符串比较不等于时间顺序，
  // 而查询/汇总都按 ts 字符串比较——形态不收口，排序就会静默失真。
  const TS_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/u;
  const ts = obj.ts;
  if (typeof ts === 'string' && ts !== '' && (!TS_SHAPE.test(ts) || Number.isNaN(Date.parse(ts)))) {
    errors.push(`ts 必须是 UTC ISO8601（YYYY-MM-DDTHH:mm:ss[.SSS]Z）: ${ts}`);
  }
  for (const key of Object.keys(obj)) {
    if (!KNOWN.has(key)) errors.push(`未知字段 ${key}（拼写错误会被当成合法决策拒收）`);
  }

  if (errors.length > 0) return { value: null, errors };
  const value: DecisionRecord = {
    id: obj.id as string,
    ts: obj.ts as string,
    surface: obj.surface as SurfaceId,
    kind: obj.kind as string,
    actor: obj.actor as string,
    action: obj.action as string,
    subject: obj.subject as string,
    rationale: obj.rationale as string,
    verdict: obj.verdict as TrailVerdict,
  };
  if (obj.evidence !== undefined) value.evidence = obj.evidence as string[];
  if (obj.ruleIds !== undefined) value.ruleIds = obj.ruleIds as string[];
  if (obj.taskId !== undefined) value.taskId = obj.taskId as string;
  return { value, errors: [] };
}
