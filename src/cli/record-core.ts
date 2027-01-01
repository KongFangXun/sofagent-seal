// record-core — `seal record` 共用校验与落链核心：CLI `--event` 与常驻 `--serve` 通道同口径。
// 事件契约（与 record --help 同源）：
//   必填：surface (16 面 SURFACE_IDS 之一) · action ('declare'|'check'|'record') · subject (非空 string) · verdict ('pass'|'fail'|'warn'|'blocked')
//   可选：detail (string) · ruleId (string) · taskId (string) · actor (string)（给了就须为 string）
//   另放行链字段（prevHash/hashVersion/envFingerprint/hmacAlgo/hmacSig/seq）与 ts，随后由内核剥离覆盖；其余顶层键一律拒（rc=1）。
//   旗标 subject/actor/task 覆盖 JSON 同名字段（旗标优先）。
//   退出码语义：0 已入链 · 1 运行错误（JSON 坏 / 字段缺 / 枚举外 / cwd 不存在）· 2 拦截（账本封存拒记）。
import { existsSync, statSync } from 'node:fs';
import { appendChained, ensureTrail, trailPath, trailSealed } from '../trail/audit-history.js';
import { SURFACE_IDS, TRAIL_VERDICTS, type SurfaceId, type TrailAction, type TrailRecord, type TrailVerdict } from '../trail/types.js';
import { keyContext, NO_KEY_WARNING } from './key.js';

const ACTIONS: readonly TrailAction[] = ['declare', 'check', 'record'];
// 契约白名单：`--event` 收 8 个契约键，另放行链字段与 ts（随后剥离由内核覆盖），其余一律拒（rc=1）
const EVENT_KEYS = new Set(['surface', 'action', 'subject', 'verdict', 'detail', 'ruleId', 'taskId', 'actor']);
/** 链字段名：由内核生成，调用方 JSON 里若带了就剥掉（签名输入必须能整组排除）/ chain fields owned by the kernel */
const CHAIN_KEYS = ['prevHash', 'hashVersion', 'envFingerprint', 'hmacAlgo', 'hmacSig', 'seq'] as const;
/** 内核覆盖键 = 链字段 + ts：白名单放行、随后剥掉再由内核重打 / kernel-owned keys */
const KERNEL_KEYS: readonly string[] = [...CHAIN_KEYS, 'ts'];
type RecordBody = Omit<TrailRecord, (typeof CHAIN_KEYS)[number]>;
/** 契约里的四个可选字段：给了就须为 string / the four optional fields, strings only when present */
const OPT_STR_KEYS = ['detail', 'ruleId', 'taskId', 'actor'] as const;
/** 字段校验失败 → rc=1；错误文案点名出错的字段，宿主据此定位 / one rejected field, named in stderr */
class EventError extends Error {}
/** CLI 与 serve 通道共用的旗标覆盖值（plain object，解耦 args 解析层）/ plain flag overrides */
export interface RecordFlags { subject?: string; actor?: string; task?: string }
/** 落链结果：成功带链字段；失败带与 CLI 退出码同语义的 code（1 运行错误 · 2 封存拦截） */
export type RecordOutcome = { ok: true; seq: number; hashVersion: number; prevHash: string; hmacSig: string | null; trail: string } | { ok: false; code: 1 | 2; error: string };

/** 枚举字段校验：非 string 或值表外即拒，文案点名字段与来值 / enum field check */
function oneOf<T extends string>(o: Record<string, unknown>, k: string, allowed: readonly T[]): T {
  const v = o[k]; if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new EventError(`${k} 非法：${JSON.stringify(v)}（须为 ${allowed.join('/')} 之一）`); return v as T;
}
/** 必填枚举三字段校验：surface/action/verdict 走运行时值表 / validate the three enum fields */
function required(o: Record<string, unknown>): { surface: SurfaceId; action: TrailAction; verdict: TrailVerdict } {
  return { surface: oneOf(o, 'surface', SURFACE_IDS), action: oneOf(o, 'action', ACTIONS), verdict: oneOf(o, 'verdict', TRAIL_VERDICTS) };
}
/** subject 非空校：JSON 原值与覆盖值共用一道闸 / subject must be a non-blank string */
function checkSubject(v: unknown): string {
  if (typeof v !== 'string' || v.trim() === '') throw new EventError(`subject 缺失或为空：${JSON.stringify(v)}（须为非空 string）`); return v;
}
/** 可选字段类型校：undefined 放行，其余非 string 即拒 / optional fields, when present, must be strings */
function optStr(o: Record<string, unknown>, k: string): void {
  const v = o[k]; if (v !== undefined && typeof v !== 'string') throw new EventError(`${k} 须为字符串：${JSON.stringify(v)}`);
}
// 原型键名作 ruleId 即拒：命中 Object.prototype 继承键或 `prototype` 的值会让下游按规则名取值读到继承函数。
function checkRuleId(o: Record<string, unknown>): void {
  const v = o.ruleId; if (typeof v === 'string' && (v in Object.prototype || v === 'prototype')) throw new EventError(`ruleId 非法：${JSON.stringify(v)}（原型键名不可作 ruleId）`);
}
// 顶层键白名单闸：契约 8 键放行，内核键（链字段与 ts）放行后由内核剥离覆盖，其余一律拒
function checkKeys(o: Record<string, unknown>): void { for (const k of Object.keys(o)) if (!EVENT_KEYS.has(k) && !KERNEL_KEYS.includes(k)) throw new EventError(`事件含非契约键：${JSON.stringify(k)}（只收 ${[...EVENT_KEYS].join('/')}；链字段由内核覆盖）`); }
// 组装记录体：白名单闸 → 必填（校验后值覆盖原键）→ 旗标覆盖 → 剥链字段 → 打 ts / assemble the record body
function bodyOf(o: Record<string, unknown>, flags: RecordFlags): RecordBody {
  checkKeys(o);
  const body: Record<string, unknown> = { ...o, ...required(o), subject: checkSubject(o.subject) };
  for (const [fk, bk] of [['subject', 'subject'], ['actor', 'actor'], ['task', 'taskId']] as const) if (flags[fk] !== undefined) body[bk] = flags[fk];
  body.subject = checkSubject(body.subject);
  for (const k of OPT_STR_KEYS) optStr(body, k);
  checkRuleId(body);
  for (const k of KERNEL_KEYS) delete body[k];
  body.ts = new Date().toISOString(); // ts 归内核所有：置于剥离之后，调用方塞的任何 ts 都被覆盖
  return body as RecordBody;
}
/**
 * 一条事件落链（CLI 与 serve 通道共用）。
 * @param parsed 已解析的事件 JSON（对象）；非法形态由调用方先转成结构化失败结果
 * @param flags  旗标覆盖值（subject/actor/task）
 * @param cwd    账本目录；不存在按 rc=1
 * @param env    进程环境（密钥解析口径同 `check --record`）
 * @param stderr 告警下沉（无钥降级警告等）
 */
export function applyRecord(parsed: unknown, flags: RecordFlags, cwd: string, env: Record<string, string | undefined>, stderr: (s: string) => void): RecordOutcome {
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { ok: false, code: 1, error: `--cwd 不存在：${cwd}` };
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, code: 1, error: `--event 须为 JSON 对象：${JSON.stringify(parsed)}` };
  let body: RecordBody;
  try { body = bodyOf(parsed as Record<string, unknown>, flags); } catch (e) { if (!(e instanceof EventError)) throw e; return { ok: false, code: 1, error: `事件校验失败（未入链）：${e.message}` }; }
  const { ctx, source } = keyContext(env, cwd, stderr);
  if (source === 'none') stderr(`${NO_KEY_WARNING}\n`);
  const tp = trailPath(cwd);
  // 账本已封存（无写位）：先于 ensureTrail 拒记并明示，rc=2——不建目录不改权限；静默解除只读或静默丢记都是洗证据
  if (trailSealed(tp)) return { ok: false, code: 2, error: `账本已封存（${tp} 无写位），拒绝记账：本条事件未入链；要继续留痕请自行 chmod u+w` };
  ensureTrail(cwd); // 锁文件要落在 .seal/ 内，目录必须先存在
  const rec = appendChained(tp, body, ctx);
  return { ok: true, seq: rec.seq, hashVersion: rec.hashVersion, prevHash: rec.prevHash, hmacSig: rec.hmacSig ?? null, trail: tp };
}

export { EVENT_KEYS };
