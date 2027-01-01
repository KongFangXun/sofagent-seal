// decision-log — emitDecision：决策写入的唯一入口 / emitDecision, the single write path for decisions
//
// 为什么只留一个入口 / Why exactly one entry point:
//   链的安全性来自「每条都必须带上前一条的哈希」。只要允许第二条写路径，就迟早有一条绕过内核直写
//   JSONL，那条记录会成为链的断点且无法与篡改区分。故写入 = 校验 → 装链字段 → 追加，全部在此。
//   链字段与 seq 一律由 appendChained 在锁内分配：本模块不读末条、不算 seq，并发写才可能不分叉。

import { randomBytes } from 'node:crypto';
import { appendChained } from './audit-history.js';
import { sha256Hex, stableStringify } from './chain-kernel.js';
import { validateDecision } from './decision-schema.js';
import type { ChainContext, DecisionRecord, TrailRecord } from './types.js';

/**
 * 写入一条决策并返回落盘记录 / Emit one decision and return the stored record. ts 可显式传入（测试要固定时刻），缺省取当前时刻。 id = dec-<内容摘要 8 hex><随机 4 hex>。为什么不含 seq：seq
 * 在锁内才分配，写前不可知； 用写前猜的号做 id，并发时两条决策会撞 id。为什么还要随机后缀：同内容同 ts 的两次决策 （重试、双 Agent 同判）摘要完全相同，纯摘要 id 必然重号，下游按 id 去重会吞掉一条证据。
 */
export function emitDecision(
  trailFilePath: string,
  input: Omit<DecisionRecord, 'id' | 'ts'> & { ts?: string },
  ctx: ChainContext,
): TrailRecord {
  const ts = input.ts ?? new Date().toISOString();
  const digest = sha256Hex(stableStringify({ ...input, ts })).slice(0, 8);
  const id = `dec-${digest}${randomBytes(2).toString('hex')}`;
  const { value, errors } = validateDecision({ ...input, id, ts });
  if (value === null) {
    throw new Error(`[seal] 决策校验失败 / decision rejected: ${errors.join('; ')}`);
  }

  // 决策结构 → 事实流事件：rationale 进 detail（人读），ruleIds 首个进 ruleId（可过滤）
  const body = {
    ts: value.ts,
    surface: value.surface,
    action: 'record' as const,
    subject: value.subject,
    verdict: value.verdict,
    ruleId: value.ruleIds?.[0],
    detail: value.rationale,
    actor: value.actor,
    taskId: value.taskId,
    kind: value.kind,
    decisionId: value.id,
    evidence: value.evidence,
  };
  return appendChained(trailFilePath, body, ctx);
}
