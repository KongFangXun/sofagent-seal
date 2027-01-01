// audit-history — append-only JSONL 账本（唯一碰盘的 trail 模块）/ Append-only JSONL ledger
// 单次 O_APPEND + 排他锁保证并发不丢行不分叉；写前修掉进程被杀留下的半行。
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { CHAIN_REASONS, sealRecord } from './chain-kernel.js';
import type { ChainContext, ChainFields, TrailRecord } from './types.js';

/** 账本相对仓根的路径 `.seal/trail.jsonl`（<cwd>/.seal 下）；审计排除集与 trailPath 同源于此 */
export const LEDGER_REL = '.seal/trail.jsonl';
export function trailDir(cwd: string): string { return join(cwd, '.seal'); }
export function trailPath(cwd: string): string { return join(cwd, LEDGER_REL); }
/** 账本与锁文件相对仓根的路径。审计只排除这两件，`.seal/` 下其余一律进审计 / ledger + lock only; other .seal/* are audited */
export function ledgerRelPaths(): string[] { return [LEDGER_REL, `${LEDGER_REL}.lock`]; }

/** 任意深度的账本/锁路径判定：`sub/.seal/trail.jsonl` 与根 `.seal/trail.jsonl` 同属留痕件。
 *  账本挂在 `--cwd` 下，子目录写出的账本回仓根 check 时也必须排除——否则被当未跟踪文件自审，命中自身后永久自锁。 */
export function isLedgerRelPath(rel: string): boolean {
  const p = rel.replace(/\\/gu, '/');
  return p === LEDGER_REL || p === `${LEDGER_REL}.lock` || p.endsWith(`/${LEDGER_REL}`) || p.endsWith(`/${LEDGER_REL}.lock`);
}

/** 建目录 + 空账本 + 0600，返回文件路径 */
export function ensureTrail(cwd: string): string {
  const dir = trailDir(cwd);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = trailPath(cwd);
  if (!existsSync(file)) { const fd = openSync(file, 'a', 0o600); closeSync(fd); }
  // 锁内修半行：锁外 ftruncate 会砍掉并发写者正在写的那一行
  withTrailLock(file, () => { repairTornTail(file); });
  tighten(file);
  return file;
}

let warnedChmod = false;
/** 收紧到 0600；账本已被用户封存（无任何写位）则**不改权限**——解除只读封存等于替用户拆封 / tighten to 0600, but never lift a user's read-only seal */
function tighten(path: string): void {
  try {
    if ((statSync(path).mode & 0o222) === 0) return;
    chmodSync(path, 0o600);
  } catch (err) {
    if (!warnedChmod) {
      warnedChmod = true;
      console.warn(`[seal] 账本权限收紧失败（不阻断记账）: ${path} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
/** 账本已封存（存在且无任何写位）/ ledger exists and is sealed read-only */
export function trailSealed(path: string): boolean {
  try { return (statSync(path).mode & 0o222) === 0; } catch { return false; }
}

const TAIL_WINDOW = 64 * 1024;
const TAIL_ADOPT_MAX = 1024 * 1024; // 残段可被收养为完整记录的上限
const warnings: string[] = [];
let warnedTear = false;

export function takeTrailWarnings(): string[] { return warnings.splice(0, warnings.length); }

function noteTear(msg: string): void {
  warnings.push(msg);
  if (!warnedTear) { warnedTear = true; console.warn(msg); }
}

function readAt(fd: number, len: number, position: number): Buffer {
  const buf = Buffer.allocUnsafe(len);
  let done = 0;
  while (done < len) {
    const n = readSync(fd, buf, done, len - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return done === len ? buf : buf.subarray(0, done);
}

function isRecordJson(buf: Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch { return false; }
}

interface TailPlan { size: number; keep: number; adoptable: boolean }

/** 反向分块找最后一个 \n（null = 无撕裂） */
function inspectTail(path: string): TailPlan | null {
  const size = statSync(path).size;
  if (size === 0) return null;
  const fd = openSync(path, 'r');
  try {
    const last = readAt(fd, 1, size - 1);
    if (last.length === 1 && (last[0] as number) === 0x0a) return null; // 以换行结尾：无撕裂
    const pieces: Buffer[] = []; // 残段片段（尾→头）
    let scanned = 0;
    let tooBig = false;
    let keep = 0;
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - TAIL_WINDOW);
      const chunk = readAt(fd, end - start, start);
      if (chunk.length === 0) break;
      const nl = chunk.lastIndexOf(0x0a);
      if (nl >= 0) {
        keep = start + nl + 1;
        const seg = chunk.subarray(nl + 1);
        if (!tooBig && scanned + seg.length <= TAIL_ADOPT_MAX) pieces.push(seg);
        else tooBig = true;
        break;
      }
      if (!tooBig && scanned + chunk.length <= TAIL_ADOPT_MAX) {
        pieces.push(chunk);
        scanned += chunk.length;
      } else {
        tooBig = true;
      }
      end = start;
    }
    const tailLen = size - keep;
    let adoptable = false;
    if (!tooBig && tailLen > 0) {
      const tail = Buffer.concat([...pieces].reverse());
      adoptable = tail.length === tailLen && isRecordJson(tail);
    }
    return { size, keep, adoptable };
  } finally {
    closeSync(fd);
  }
}

/** 修掉不以 \n 结尾的半行（合法 JSON 则补 \n 保留），返回截掉字节数 */
function repairTornTail(path: string): number {
  if (!existsSync(path)) return 0;
  const plan = inspectTail(path);
  if (plan === null) return 0;
  const cut = plan.size - plan.keep;
  if (cut <= 0) return 0;
  if (plan.adoptable) {
    const fd = openSync(path, 'r+');
    try { writeSync(fd, '\n', plan.size, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
    noteTear(`[seal] 账本尾行缺少换行符（${cut} 字节记录已保留），已补齐: ${path}`);
    return 0;
  }
  const wfd = openSync(path, 'r+');
  try { ftruncateSync(wfd, plan.keep); fsyncSync(wfd); } finally { closeSync(wfd); }
  const msg = plan.keep === 0
    ? `[seal] 账本尾行不完整，整个账本只有半行，已清空（清去 ${cut} 字节）: ${path}`
    : `[seal] 账本尾行不完整，已截断 ${cut} 字节到上一条完整记录: ${path}`;
  noteTear(msg);
  return cut;
}

export interface TrailLockOptions { timeoutMs?: number; staleMs?: number }
const LOCK_POLL_MS = 5;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_MS = 60_000;
interface LockInfo { pid: number; host: string; ts: string; token: string }

function sleepSync(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function readLockInfo(lockPath: string): LockInfo | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const o = parsed as Record<string, unknown>;
    if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0) return null;
    if (typeof o.host !== 'string' || o.host === '' || typeof o.token !== 'string' || o.token === '') return null;
    return { pid: o.pid, host: o.host, ts: typeof o.ts === 'string' ? o.ts : '', token: o.token };
  } catch { return null; }
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

function unlinkLock(lockPath: string): boolean {
  try { unlinkSync(lockPath); return true; } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw err;
  }
}

/** 同机死 pid 立即拆锁；读不懂或跨主机按 mtime 兜底 */
function tryBreakStaleLock(lockPath: string, myHost: string, staleMs: number): boolean {
  const info = readLockInfo(lockPath);
  if (info !== null && info.host === myHost) return pidAlive(info.pid) ? false : unlinkLock(lockPath);
  let age = 0;
  try { age = Date.now() - statSync(lockPath).mtimeMs; } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw err;
  }
  return age > staleMs ? unlinkLock(lockPath) : false;
}

/** 仅当锁 token 仍属于自己才 unlink */
function releaseLock(lockPath: string, token: string): void {
  const info = readLockInfo(lockPath);
  if (info === null || info.token !== token) return;
  unlinkLock(lockPath);
}

/** 在 <path>.lock 排他锁内执行同步 fn（不可重入） */
export function withTrailLock<T>(path: string, fn: () => T, opts: TrailLockOptions = {}): T {
  const lockPath = `${path}.lock`;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const deadline = Date.now() + timeoutMs;
  const mine: LockInfo = { pid: process.pid, host: hostname(), ts: new Date().toISOString(), token: randomBytes(8).toString('hex') };
  const payload = JSON.stringify(mine);
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try { writeSync(fd, payload); fsyncSync(fd); } finally { closeSync(fd); }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    if (tryBreakStaleLock(lockPath, mine.host, staleMs)) continue;
    if (Date.now() >= deadline) throw new Error(`[seal] trail 锁超时（${timeoutMs}ms 未能取得 ${lockPath}）`);
    sleepSync(LOCK_POLL_MS);
  }
  try { return fn(); } finally { releaseLock(lockPath, mine.token); }
}

/** 低层原子追加（不持锁；业务写走 appendChained） */
export function appendRecord(path: string, record: TrailRecord): void {
  const line = `${JSON.stringify(record)}\n`;
  const bytes = Buffer.byteLength(line);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  repairTornTail(path);
  const fd = openSync(path, 'a', 0o600);
  try {
    const written = writeSync(fd, line);
    if (written !== bytes) throw new Error(`[seal] 账本写入不完整 ${path}: 期望 ${bytes} 字节，实际 ${written} 字节`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  tighten(path);
}

/** 唯一推荐写口：锁内「取末条 → 分配 seq → 签名 → 追加」 */
export function appendChained(path: string, body: Omit<TrailRecord, keyof ChainFields | 'seq'>, ctx: ChainContext): TrailRecord {
  return withTrailLock(path, () => {
    let prev: TrailRecord | null;
    try { prev = lastRecord(path); } catch (err) { throw locateReadError(path, err); }
    const record = sealRecord({ ...body, seq: seqAfter(prev) }, prev, ctx);
    appendRecord(path, record);
    return record;
  });
}

function locateReadError(path: string, err: unknown): Error {
  try { readRecordsDetailed(path); } catch (located) { if (located instanceof Error) return located; }
  return new Error(`[seal] 账本尾条读取失败 ${path} — ${err instanceof Error ? err.message : String(err)}`);
}

export interface DroppedLine { line: number; reason: string }
export interface TrailReadResult { records: TrailRecord[]; dropped: DroppedLine[] }
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });
const LENIENT_UTF8 = new TextDecoder('utf-8', { fatal: false });

function parseRecord(text: string): TrailRecord | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as TrailRecord) : null;
  } catch { return null; }
}

function isBlankLine(buf: Buffer): boolean {
  for (const b of buf) if (b !== 0x20 && b !== 0x09 && b !== 0x0d) return false;
  return true;
}

/** 读全账本（逐行严格 UTF-8 解码；末行无 \n 且坏则记 dropped，其余坏行抛错） */
export function readRecordsDetailed(path: string): TrailReadResult {
  if (!existsSync(path)) return { records: [], dropped: [] };
  const buf = readFileSync(path);
  if (buf.length === 0) return { records: [], dropped: [] };
  const records: TrailRecord[] = [];
  const dropped: DroppedLine[] = [];
  let start = 0;
  let lineNo = 0;
  while (start < buf.length) {
    lineNo += 1;
    const nl = buf.indexOf(0x0a, start);
    if (nl < 0) {
      // 末尾无 \n 的残段：宽松解码，交给尾行逻辑——能解析成记录就收下（写侧会补 \n 保留它）
      const tail = LENIENT_UTF8.decode(buf.subarray(start));
      if (tail.trim() !== '') {
        const rec = parseRecord(tail);
        if (rec === null) {
          dropped.push({ line: lineNo, reason: CHAIN_REASONS.tailTorn });
          console.warn(`[seal] 丢弃撕裂尾行 at line ${lineNo}（进程中断的残行，未计入账本）`);
        } else {
          records.push(rec);
        }
      }
      break;
    }
    const raw = buf.subarray(start, nl);
    const base = start;
    start = nl + 1;
    if (isBlankLine(raw)) continue;
    const text = decodeLine(raw, path, lineNo, base);
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not a JSON object');
      }
      records.push(parsed as TrailRecord);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`[seal] 账本坏行 ${path}:${lineNo} — ${why}`);
    }
  }
  return { records, dropped };
}

export function readRecords(path: string): TrailRecord[] { return readRecordsDetailed(path).records; }

function decodeLine(chunk: Buffer, path: string, lineNo: number, base: number): string {
  try { return STRICT_UTF8.decode(chunk); } catch {
    const offset = base + firstInvalidUtf8Offset(chunk);
    throw new Error(`[seal] 账本含非 UTF-8 字节 ${path}: 字节偏移 ${offset}（第 ${lineNo} 行）— 拒绝把坏字节洗成 U+FFFD`);
  }
}

function firstInvalidUtf8Offset(buf: Buffer): number {
  let i = 0;
  while (i < buf.length) {
    const b = buf[i] as number;
    if (b < 0x80) { i += 1; continue; }
    let need: number; let lo = 0x80; let hi = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) need = 1;
    else if (b === 0xe0) { need = 2; lo = 0xa0; }
    else if (b >= 0xe1 && b <= 0xec) need = 2;
    else if (b === 0xed) { need = 2; hi = 0x9f; }
    else if (b >= 0xee && b <= 0xef) need = 2;
    else if (b === 0xf0) { need = 3; lo = 0x90; }
    else if (b >= 0xf1 && b <= 0xf3) need = 3;
    else if (b === 0xf4) { need = 3; hi = 0x8f; }
    else return i;
    if (i + need >= buf.length) return i;
    const b1 = buf[i + 1] as number;
    if (b1 < lo || b1 > hi) return i;
    for (let k = 2; k <= need; k += 1) {
      const bk = buf[i + k] as number;
      if (bk < 0x80 || bk > 0xbf) return i;
    }
    i += need + 1;
  }
  return buf.length;
}

/** 尾部倒序取末条（O(1) 追加路径；无 \n 残行可解析则保留） */
export function lastRecord(path: string): TrailRecord | null {
  if (!existsSync(path)) return null;
  const size = statSync(path).size;
  if (size === 0) return null;
  let window = Math.min(8192, size);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const buf = readAt(fd, window, size - window);
      if (buf.length === 0) return null;
      const text = LENIENT_UTF8.decode(buf);
      const parts = text.split('\n');
      const endsNl = text.endsWith('\n');
      const tailSeg = endsNl ? null : (parts.pop() ?? '');
      if (endsNl) parts.pop();
      if (window < size && parts.length > 0) parts.shift();
      if (tailSeg !== null && tailSeg.trim() !== '') {
        const tailRec = parseRecord(tailSeg.trim());
        if (tailRec !== null) return tailRec;
      }
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const line = (parts[i] as string).trim();
        if (line === '') continue;
        return JSON.parse(line) as TrailRecord;
      }
      if (window >= size) return null;
      window = Math.min(window * 2, size);
    }
  } finally { closeSync(fd); }
}

function seqAfter(last: TrailRecord | null): number {
  if (last === null) return 1;
  const n = typeof last.seq === 'number' && Number.isFinite(last.seq) ? last.seq : 0;
  return Math.max(0, Math.floor(n)) + 1;
}

export function nextSeq(path: string): number { return seqAfter(lastRecord(path)); }
