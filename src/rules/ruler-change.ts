// rules/ruler-change — 判据修订留痕：规则内容 hash 变更记录 / criterion revision trail by rule content hash
// 规则是判据本体——改规则等于改判据，必须可举证「哪一版判据判的」。本件只算 hash 与产出记录，
// 写链由段 4（trail）负责：留痕格式在此定死，账本在那边。

import { createHash } from 'node:crypto';
import type { Rule } from './types.js';

/** 键序稳定的 JSON（同内容必同串，避免键序抖动导致假的「判据变更」）/ key-sorted JSON */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** 规则内容 hash（16 hex）——版本判据：hash 变即判据变 / content hash of one rule */
export function ruleHash(rule: Rule): string {
  return createHash('sha256').update(stable(rule)).digest('hex').slice(0, 16);
}

export interface RulerDiff { id: string; fromHash: string | null; toHash: string | null; change: 'added' | 'removed' | 'changed' }

/** 两版规则库逐条对账（按 id 对齐）/ diff two rule sets by id */
export function diffRulers(prev: Rule[], next: Rule[]): RulerDiff[] {
  const before = new Map(prev.map((r) => [r.id, ruleHash(r)]));
  const after = new Map(next.map((r) => [r.id, ruleHash(r)]));
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  const out: RulerDiff[] = [];
  for (const id of ids) {
    const fromHash = before.get(id) ?? null;
    const toHash = after.get(id) ?? null;
    if (fromHash === toHash) continue;
    const change = fromHash === null ? 'added' : toHash === null ? 'removed' : 'changed';
    out.push({ id, fromHash, toHash, change });
  }
  return out;
}

/** 修订留痕记录（进 HMAC 链的单条形态）/ one revision record, chain-ready */
export function rulerChangeRecord(args: {
  id: string; fromHash: string | null; toHash: string | null; actor: string; reason: string; ts?: string;
}): Record<string, unknown> {
  const change = args.fromHash === null ? 'added' : args.toHash === null ? 'removed' : 'changed';
  return {
    kind: 'ruler-change',
    id: args.id,
    fromHash: args.fromHash,
    toHash: args.toHash,
    change,
    actor: args.actor,
    reason: args.reason,
    ts: args.ts ?? new Date().toISOString(),
  };
}
