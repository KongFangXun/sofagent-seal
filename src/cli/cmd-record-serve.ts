// cmd-record-serve — `seal record --serve`：常驻 NDJSON 留痕通道。
//
// 协议（stdin 请求行 → stdout 回执行，一行一 JSON，单写者保序）：
//   请求行：{"event": <对象 或 JSON 字符串>, "id"?: string|number, "subject"?: string, "actor"?: string, "task"?: string, "cwd"?: string}
//     · event 必填：事件对象；给字符串时按 JSON 解析（与 `--event <json>` 同口径）
//     · id 为信封层配对键（不在事件对象内，不进 EVENT_KEYS 闭集）：客户端给了就原样回显，
//       回执同带 `id`；客户端按 id 配对，超时摘除后的迟到 / 错位回执按 id 丢弃，不误配他条
//     · subject/actor/task 为旗标覆盖（旗标优先）；cwd 决定账本落哪，缺省取 CLI `--cwd` 缺省目录
//   成功回执：{"ok":true,"id"?:..,"seq":N,"hashVersion":2,"prevHash":"..","hmacSig":"..|null","trail":".."}
//   失败回执：{"ok":false,"id"?:..,"code":1|2,"error":".."}（code 与 CLI 退出码同语义：1 运行错误 · 2 封存拦截）
//
// 硬线（与 `--event` 完全同口径，不另造一套校验/链语义）：
//   - 复用 record-core.applyRecord：EVENT_KEYS 8 契约键 + 内核键（链字段/ts）白名单放行并剥离覆盖、其余拒，枚举、subject 非空、ruleId 原型键闸、旗标覆盖；
//   - 同一 HMAC 链（appendChained/ensureTrail/trailPath/trailSealed）；封存拒记 code=2；密钥上下文与无钥降级告警一致；
//   - 坏 JSON / 非对象 / 读错误不崩进程：按协议回错并继续；EOF 干净退出 0；
//   - 不回显任何密钥；错误文案只含事件字段，不含链签名/密钥材料。
import { createInterface } from 'node:readline';
import { applyRecord, type RecordOutcome } from './record-core.js';
import { jsonLine, type CmdIO } from './output.js';

/** 从请求对象取字符串旗标；非字符串/缺失 → undefined（交由核心层按缺省处理） */
function strFlag(o: Record<string, unknown>, k: string): string | undefined { const v = o[k]; return typeof v === 'string' ? v : undefined; }
/** 信封层配对键：只收 string|number；其余形态（对象/布尔/缺失）视为未给 id，回执不回显 */
function reqId(o: Record<string, unknown>): string | number | undefined { const v = o.id; return typeof v === 'string' || typeof v === 'number' ? v : undefined; }
function reply(io: CmdIO, doc: Record<string, unknown>): void { io.stdout(`${jsonLine(doc)}\n`); }
/** 解析请求行中的 event：字符串按 JSON 解析；非对象形态留给核心层判错 */
function parseEvent(raw: unknown): { event: unknown; error?: string } { if (typeof raw === 'string') { try { return { event: JSON.parse(raw) }; } catch { return { event: null, error: 'event 不是合法 JSON 字符串' }; } } return { event: raw }; }
/**
 * `seal record --serve` / the persistent NDJSON recording channel
 * @param defaultCwd CLI `--cwd` 旗标解析出的缺省账本目录；请求体 cwd 优先覆盖它
 */
export async function cmdRecordServe(io: CmdIO, defaultCwd: string = io.cwd): Promise<number> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim(); if (trimmed === '') continue; // 空行静默跳过（NDJSON 惯例），不占回执序号
    let req: unknown; try { req = JSON.parse(trimmed); } catch { reply(io, { ok: false, code: 1, error: '请求行不是合法 JSON' }); continue; }
    if (req === null || typeof req !== 'object' || Array.isArray(req)) { reply(io, { ok: false, code: 1, error: '请求须为 JSON 对象' }); continue; }
    const o = req as Record<string, unknown>; const id = reqId(o); const envelope = id === undefined ? {} : { id };
    if (!('event' in o)) { reply(io, { ok: false, ...envelope, code: 1, error: 'event 缺失：须给事件对象或 JSON 字符串' }); continue; }
    const { event, error: parseErr } = parseEvent(o.event);
    if (parseErr !== undefined) { reply(io, { ok: false, ...envelope, code: 1, error: parseErr }); continue; }
    const flags = { subject: strFlag(o, 'subject'), actor: strFlag(o, 'actor'), task: strFlag(o, 'task') }; const cwd = strFlag(o, 'cwd') ?? defaultCwd;
    const outcome: RecordOutcome = applyRecord(event, flags, cwd, io.env, io.stderr);
    reply(io, outcome.ok ? { ok: true, ...envelope, seq: outcome.seq, hashVersion: outcome.hashVersion, prevHash: outcome.prevHash, hmacSig: outcome.hmacSig, trail: outcome.trail } : { ok: false, ...envelope, code: outcome.code, error: outcome.error });
  }
  return 0;
}
