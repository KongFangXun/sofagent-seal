// cmd-record — `seal record`：显式签章事件落链（把一条人给的事实直接写进 HMAC 链，返回 seq）
// 事件契约（与 record --help 同源）：
//   seal record --event <json> [--cwd <dir>] [--json] [--subject <s>] [--actor <a>] [--task <id>]
//   --event JSON 必填字段：surface (16 面 SURFACE_IDS 之一) · action ('declare'|'check'|'record') · subject (非空 string) · verdict ('pass'|'fail'|'warn'|'blocked')
//   可选字段：detail (string) · ruleId (string) · taskId (string) · actor (string)（给了就须为 string）· 其余顶层键一律拒（rc=1）
//   链字段（prevHash/hashVersion/envFingerprint/hmacAlgo/hmacSig/seq）与 ts 调用方可塞但被内核覆盖（ts=写入时刻）
//   旗标 --subject/--actor/--task 覆盖 JSON 同名字段（旗标优先，用于 shell 转义不便时）
//   退出码：0 已入链 · 1 运行错误（JSON 坏 / 字段缺 / 枚举外 / cwd 不存在）· 2 拦截（账本封存拒记）
//   输出：--json 单行 {"ok":true,"seq":N,"hashVersion":2,"prevHash":"..","hmacSig":".."|null,"trail":"<path>"}；非 json 一行「已入链 seq=N · <trail path>」
//   密钥：SEAL_HMAC_KEY（同 check --record 口径；无钥走降级链并 stderr 警告，不拒写）
//   锁：appendChained 内置；封存（无写位）→ rc=2 拒记，与 check --record 同口径
//   --serve：常驻 NDJSON 留痕通道（stdin 请求行 → stdout 回执行），校验/链/封存语义与本命令同口径，见 cmd-record-serve.ts
// 为什么字段校验不交给类型：JSON 来自 shell 是 unknown，枚举外的 surface/verdict 一旦落链会让下游按面统计漏计——拒于门外比事后清洗便宜。
import { existsSync, statSync } from 'node:fs';
import { applyRecord, type RecordOutcome } from './record-core.js';
import { parseArgs, str, type ArgSpec } from './args.js';
import { cmdRecordServe } from './cmd-record-serve.js';
import { jsonLine, type CmdIO } from './output.js';

function fail(cli: CmdIO, code: 1 | 2, message: string): number { cli.stderr(`[seal] ${message}\n`); return code; }
/** `seal record` / the record command */
export function cmdRecord(argv: string[], io: CmdIO): number | Promise<number> {
  const a = parseArgs(argv, RECORD_SPEC); const cwd = str(a, 'cwd') ?? io.cwd;
  if (a.opts.serve === true) return cmdRecordServe(io, cwd);
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return fail(io, 1, `--cwd 不存在：${cwd}`);
  const raw = str(a, 'event');
  if (raw === undefined) { io.stderr('[seal] --event 缺失：须给一段 JSON（字段见 seal record --help）\n'); return 1; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (e) { io.stderr(`[seal] --event 不是合法 JSON：${(e as Error).message}\n`); return 1; }
  const flags = { subject: str(a, 'subject'), actor: str(a, 'actor'), task: str(a, 'task') };
  const outcome: RecordOutcome = applyRecord(parsed, flags, cwd, io.env, io.stderr);
  if (!outcome.ok) return fail(io, outcome.code, outcome.error);
  io.stdout(a.opts.json === true ? `${jsonLine({ ok: true, seq: outcome.seq, hashVersion: outcome.hashVersion, prevHash: outcome.prevHash, hmacSig: outcome.hmacSig, trail: outcome.trail })}\n` : `已入链 seq=${outcome.seq} · ${outcome.trail}\n`);
  return 0;
}

// 单值事实旗：重复给出即拒（rc=1），不静默只取末值——`--event A --event B` 此前取 B，A 这条要入链的事实被静默丢掉；
//   --subject / --actor / --task 同为「一条记录一个主体 / 一个行为人 / 一个任务」的单值事实，重复同样拒。
//   --cwd 不列：路径不是链事实（只决定账本落哪），且 io.cwd 兜底语义允许「--cwd 覆盖 io.cwd」而非并列两次。
export const RECORD_SPEC: ArgSpec = { bool: ['json', 'serve'], value: ['event', 'cwd', 'subject', 'actor', 'task'], once: ['event', 'actor', 'subject', 'task'] };
