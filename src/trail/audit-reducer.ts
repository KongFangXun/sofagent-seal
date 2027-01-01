// audit-reducer — 留痕规约（汇总）与 PROV-O 导出（读侧）/ Trail reduction and PROV-O export; read side only
// 为什么规则化到一处 / Why a single reducer: CLI 报表、analyze、PROV 导出必须对「一共几条、几条 fail」给出同一个数。
// 各写各的统计，迟早出现「trail 说 3 条 fail、analyze 说 4 条」——审计工具最不能出的错就是自相矛盾。

import { verifyChain } from './chain-kernel.js';
import type { ChainContext, ChainStatus, TrailRecord } from './types.js';

/** PROV-O 上下文 IRI（seal: 前缀由 docs/schema 声明）/ Context IRI; the seal: prefix is declared in docs/schema */
const PROV_CONTEXT = 'https://www.w3.org/ns/prov-o.jsonld';

/** 纯计数部分（验链之外的一切）/ the counting half, everything except the chain verdict */
export interface TrailAggregate {
  total: number;
  bySurface: Record<string, number>;
  byVerdict: Record<string, number>;
  byRule: Record<string, number>;
  firstTs: string | null;
  lastTs: string | null;
}

// 计数自增：空键不计；`Object.hasOwn` 防原型键——`constructor` 读到继承函数会拼成串，`__proto__` 赋值不建自有键整条漏计（配 Object.create(null) 才建自有键）
// bump a counter; own-property check so prototype names tally as numbers instead of leaking or vanishing
export const bump = (m: Record<string, number>, k: unknown): void => {
  if (typeof k === 'string' && k !== '') m[k] = (Object.hasOwn(m, k) ? m[k] : 0) + 1;
};
/** 账本汇总 = 聚合口径 + 链状态 / Ledger summary: the aggregate plus the chain verdict */
export type TrailSummary = TrailAggregate & { chain: ChainStatus };

/**
 * 单一聚合口径 / the one and only aggregation. `byRule` 只计非空字符串 ruleId（没有命中的记录不该凭空造出一个 空键）；`firstTs` / `lastTs` 只计非空 ts；`total` 恒为
 * `records.length`（含被丢弃之外的每一行）。报表、analyze、 PROV 导出都走这里，别再各写一份。
 */
export function summarize(records: TrailRecord[]): TrailAggregate {
  const bySurface: Record<string, number> = Object.create(null);
  const byVerdict: Record<string, number> = Object.create(null);
  const byRule: Record<string, number> = Object.create(null);
  let firstTs: string | null = null;
  let lastTs: string | null = null;
  for (const r of records) {
    bump(bySurface, r.surface);
    bump(byVerdict, r.verdict);
    bump(byRule, r.ruleId);
    if (typeof r.ts === 'string' && r.ts !== '') {
      if (firstTs === null || r.ts < firstTs) firstTs = r.ts;
      if (lastTs === null || r.ts > lastTs) lastTs = r.ts;
    }
  }
  return { total: records.length, bySurface, byVerdict, byRule, firstTs, lastTs };
}

/** 汇总账本并内联验链结论 / Reduce the ledger and inline the chain verdict. chain 放在汇总里而不是让调用方再验一次：报表页头必须同时给出「多少条」与「链是否可信」。 */
export function reduceTrail(records: TrailRecord[], ctx: ChainContext): TrailSummary {
  const a = summarize(records);
  return { ...a, chain: verifyChain(records, ctx).status };
}

/** 导出 PROV-O JSON-LD：一条记录 = 一个 prov:Activity；只导可公开的溯源字段，证据本体不出仓 / one Activity per record */
export function toProvO(records: TrailRecord[]): { '@context': string; '@graph': Array<Record<string, unknown>> } {
  const graph = records.map((r) => {
    const node: Record<string, unknown> = {
      '@id': `urn:seal:trail:${r.seq}`,
      '@type': 'prov:Activity',
      'prov:startedAtTime': r.ts,
      'prov:wasAssociatedWith': typeof r.actor === 'string' && r.actor !== '' ? r.actor : 'urn:seal:actor:unknown',
      'seal:surface': r.surface,
      'seal:action': r.action,
      'seal:subject': r.subject,
      'seal:verdict': r.verdict,
      'seal:prevHash': r.prevHash,
      'seal:envFingerprint': r.envFingerprint,
    };
    for (const k of ['ruleId', 'taskId', 'detail'] as const) if (typeof r[k] === 'string' && r[k] !== '') node[`seal:${k}`] = r[k];
    return node;
  });
  return { '@context': PROV_CONTEXT, '@graph': graph };
}
