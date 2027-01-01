// reconcile — 只读对账：expect 清单 ↔ `seal trail --json` actual；missing 非空 rc=1，extra 只披露不判红。
// 对账键 = `${subject}#${seq}`；只读两文件，不读写账本。
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs, str, type ArgSpec } from './cli/args.js';
import { jsonLine, type CmdIO } from './cli/output.js';

export interface ReconcileEntry { subject: string; seq: number }
export interface ReconcileResult {
  expected: number;
  actual: number;
  matched: number;
  missing: ReconcileEntry[];
  extra: ReconcileEntry[];
  matchRate: number;
}

const keyOf = (e: ReconcileEntry): string => `${e.subject}#${e.seq}`;

/** 纯对账：missing 保 expect 序，extra 保 actual 序；expect 空时 matchRate=1 */
export function reconcile(expected: ReconcileEntry[], actual: ReconcileEntry[]): ReconcileResult {
  const expectKeys = new Set(expected.map(keyOf));
  const actualMap = new Map(actual.map((e) => [keyOf(e), e]));
  const missing = expected.filter((e) => !actualMap.has(keyOf(e)));
  const extra = actual.filter((e) => !expectKeys.has(keyOf(e)));
  const matched = expected.length - missing.length;
  const matchRate = expected.length === 0 ? 1 : matched / expected.length;
  return { expected: expected.length, actual: actual.length, matched, missing, extra, matchRate };
}

function parseEntry(raw: unknown, line: string, which: string): ReconcileEntry {
  const o = raw as Record<string, unknown>;
  if (typeof o.subject !== 'string' || typeof o.seq !== 'number' || !Number.isInteger(o.seq)) {
    throw new Error(`${which} 坏行：${line.slice(0, 60)}`);
  }
  return { subject: o.subject, seq: o.seq };
}

/** expect 清单：每行 JSON {subject, seq}，空行跳过，坏行抛 */
export function parseExpect(text: string): ReconcileEntry[] {
  const out: ReconcileEntry[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { throw new Error(`expect 坏行（第 ${i + 1} 行）：${line.slice(0, 60)}`); }
    out.push(parseEntry(raw, line, 'expect'));
  });
  return out;
}

/** actual：`seal trail --json` NDJSON；header 行跳过，record 行或含 subject+seq 的裸对象取 {subject,seq}，其余抛 */
export function parseActual(text: string): ReconcileEntry[] {
  const out: ReconcileEntry[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { throw new Error(`actual 坏行（第 ${i + 1} 行）：${line.slice(0, 60)}`); }
    const o = raw as Record<string, unknown>;
    if (o.type === 'header') return;
    if (o.type === 'record' || (typeof o.subject === 'string' && typeof o.seq === 'number')) {
      out.push(parseEntry(o, line, 'actual'));
      return;
    }
    throw new Error(`actual 非记录行（第 ${i + 1} 行）：${line.slice(0, 60)}`);
  });
  return out;
}

export const RECONCILE_SPEC: ArgSpec = {
  value: ['expect', 'actual'],
  once: ['expect', 'actual'],
};

/** `seal reconcile --expect <清单.jsonl> --actual <trail.jsonl>`；缺旗/文件不存在/解析失败 → stderr 一行 + rc=1；missing 非空 rc=1 */
export function cmdReconcile(argv: string[], io: CmdIO): number {
  const a = parseArgs(argv, RECONCILE_SPEC);
  const expectPath = str(a, 'expect');
  const actualPath = str(a, 'actual');
  if (!expectPath || !actualPath) {
    io.stderr('[seal] reconcile 须给 --expect <清单.jsonl> 与 --actual <trail.jsonl>\n');
    return 1;
  }
  if (!existsSync(expectPath)) { io.stderr(`[seal] --expect 文件不存在：${expectPath}\n`); return 1; }
  if (!existsSync(actualPath)) { io.stderr(`[seal] --actual 文件不存在：${actualPath}\n`); return 1; }
  let expected: ReconcileEntry[];
  let actual: ReconcileEntry[];
  try {
    expected = parseExpect(readFileSync(expectPath, 'utf8'));
    actual = parseActual(readFileSync(actualPath, 'utf8'));
  } catch (e) {
    io.stderr(`[seal] reconcile 解析失败：${(e as Error).message}\n`);
    return 1;
  }
  const result = reconcile(expected, actual);
  io.stdout(`${jsonLine(result)}\n`);
  return result.missing.length > 0 ? 1 : 0;
}
