// chain-kernel — HMAC 记账链协议内核（纯函数不碰盘；字段口径见 changelog/v1/v1.0.0.md §1）
// key === null 时不写 hmacSig/hmacAlgo（降级链只证结构连续，不证内容未改）。
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import type { ChainContext, ChainFields, TrailRecord, VerifyResult } from './types.js';

export const GENESIS_PREV = '0000000000000000';
export const CHAIN_REASONS = {
  noRecords: 'no-records',
  prevHashMismatch: 'prev-hash-mismatch',
  signatureMismatch: 'signature-mismatch',
  genesisHmacDrift: 'genesis-hmac-drift',
  hashVersionMismatch: 'hash-version-mismatch',
  hmacAlgoMismatch: 'hmac-algo-mismatch',
  hmacAlgoUnknown: 'hmac-algo-unknown',
  seqMismatch: 'seq-mismatch',
  recordNotObject: 'record-not-object',
  signatureStripped: 'signature-stripped',
  signatureNotVerified: 'signature-not-verified',
  fingerprintDrift: 'fingerprint-drift',
  tailTorn: 'tail-torn',
  tooFewRecords: 'too-few-records',
  degradedChain: 'degraded-chain',
} as const;
export type ChainReason = (typeof CHAIN_REASONS)[keyof typeof CHAIN_REASONS];
const SIG_EXCLUDED: readonly string[] = ['prevHash', 'hashVersion', 'hmacSig', 'hmacAlgo'];

/** 键排序、递归、无空格的稳定序列化 */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',')}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined && typeof obj[k] !== 'function').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function sha256Hex(s: string): string { return createHash('sha256').update(s, 'utf8').digest('hex'); }
export function hmacSha256Hex(key: string, s: string): string { return createHmac('sha256', key).update(s, 'utf8').digest('hex'); }

/** 环境指纹：sha256(stableStringify(host·username·gitDir·dataDir)) 前 8 hex */
export function envFingerprint(input: { hostname: string; username: string; gitDir?: string; dataDir?: string }): string {
  return sha256Hex(stableStringify({
    hostname: input.hostname, username: input.username,
    gitDir: input.gitDir ?? null, dataDir: input.dataDir ?? null,
  })).slice(0, 8);
}

const FP_TTL_CAP_MS = 60_000;
const fpCache = new Map<string, { value: string; expires: number }>();

/** cwd 环境指纹（realpath 归一 + ≤60s TTL 缓存） */
export function fingerprintFor(cwd: string, opts: { ttlMs?: number } = {}): string {
  const ttl = Math.min(Math.max(opts.ttlMs ?? FP_TTL_CAP_MS, 0), FP_TTL_CAP_MS);
  let real = cwd;
  try { real = realpathSync(cwd); } catch { /* 不存在则保留字面 */ }
  const hit = fpCache.get(real);
  const now = Date.now();
  if (hit && hit.expires > now) return hit.value;
  const gitDir = join(real, '.git');
  const value = envFingerprint({
    hostname: hostname(), username: safeUsername(),
    gitDir: existsSync(gitDir) ? gitDir : undefined, dataDir: join(real, '.seal'),
  });
  fpCache.set(real, { value, expires: now + ttl });
  return value;
}

function safeUsername(): string { try { return userInfo().username; } catch { return 'unknown'; } }
const omitHashFields = (rec: Record<string, unknown>): Record<string, unknown> => ({ ...rec, prevHash: undefined, hashVersion: undefined });
const omitSigFields = (rec: Record<string, unknown>): Record<string, unknown> => ({ ...rec, ...Object.fromEntries(SIG_EXCLUDED.map((f): [string, undefined] => [f, undefined])) });
const computePrevHash = (prev: Record<string, unknown>, fp: string): string => sha256Hex(`${JSON.stringify(omitHashFields(prev))}|${fp}`).slice(0, 16);
const computeHmacSig = (rec: Record<string, unknown>, key: string, fp: string): string => hmacSha256Hex(key, `${stableStringify(omitSigFields(rec))}|${fp}`).slice(0, 32);

function timingSafeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** 签一条记录并返回完整条目（不落盘） */
export function sealRecord(body: Omit<TrailRecord, keyof ChainFields>, prev: TrailRecord | null, ctx: ChainContext): TrailRecord {
  const prevHash = prev === null ? GENESIS_PREV : computePrevHash(prev, ctx.fingerprint);
  const base = {
    ...body, prevHash, hashVersion: 2 as const, envFingerprint: ctx.fingerprint,
    ...(ctx.key === null ? {} : { hmacAlgo: 'stable' as const }),
  };
  if (ctx.key === null) return base as TrailRecord;
  return { ...base, hmacSig: computeHmacSig(base, ctx.key, ctx.fingerprint) } as TrailRecord;
}

/** 验全链（优先级 tampered > unverifiable > insufficient > ok） */
export function verifyChain(records: TrailRecord[], ctx: ChainContext, opts: { dropped?: number } = {}): VerifyResult {
  const R = CHAIN_REASONS;
  const reasons: string[] = [];
  const addReason = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };
  /** 唯一出口：reasons 去重后按字典序返回（顺序不能随命中分支漂移——下游按键比较，两次同样的失败必须字面相等）/ Single exit. */
  const finish = (
    status: VerifyResult['status'],
    checked: number,
    rs: readonly string[],
    detail: string,
    index?: number,
  ): VerifyResult => ({
    status,
    checked,
    ...(index === undefined ? {} : { index }),
    reasons: [...new Set(rs)].sort(),
    detail,
  });
  const dropped = opts.dropped ?? 0;
  // 全行撕裂时 records 为空也必须走 tail-torn：不得抢先返 insufficient/no-records 把「尾行被砍」洗成「账本本来就没记录」
  if (!Array.isArray(records) || (records.length === 0 && dropped === 0)) {
    return finish('insufficient', 0, [R.noRecords], '账本不存在或为空，无可校验记录 / ledger missing or empty, nothing to verify');
  }
  if (dropped > 0) addReason(R.tailTorn);
  const tailNote = dropped > 0
    ? `有 ${dropped} 行尾行被丢弃，账本长度不可信 / ${dropped} torn tail line(s) dropped; ledger length is untrustworthy`
    : '';
  if (records.length === 0) {
    return finish('unverifiable', 0, reasons, tailNote, undefined);
  }

  let tamperedAt: number | undefined;
  let unverAt: number | undefined;
  const markTampered = (i: number, r: string) => {
    addReason(r);
    if (tamperedAt === undefined) tamperedAt = i;
  };
  const markUnverifiable = (i: number, r: string) => {
    addReason(r);
    if (unverAt === undefined) unverAt = i;
  };

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i] as Record<string, unknown> | undefined;
    if (rec === null || typeof rec !== 'object') {
      markTampered(i, R.recordNotObject);
      continue;
    }
    const recordedFp = typeof rec.envFingerprint === 'string' && rec.envFingerprint ? rec.envFingerprint : null;
    // 链字段是常量/枚举：它们不进签名输入，只能靠显式校验兜住「改一个字节必须红」的承诺
    if (rec.hashVersion !== 2) markTampered(i, R.hashVersionMismatch);
    if (rec.hmacAlgo !== undefined && rec.hmacAlgo !== 'stable') markTampered(i, R.hmacAlgoUnknown);
    // 有签名却不认算法（多是被删/改 hmacAlgo）：签名因此无法被任何实现复算，只能判篡改
    if (typeof rec.hmacSig === 'string' && rec.hmacSig !== '' && rec.hmacAlgo !== 'stable') {
      markTampered(i, R.hmacAlgoMismatch);
    }
    // seq 是 1..n 的连续性证明；改号在降级链（无签名）上也必须可见
    if (typeof rec.seq !== 'number' || !Number.isInteger(rec.seq) || rec.seq !== i + 1) {
      markTampered(i, R.seqMismatch);
    }
    // 链条层用「写这条时的指纹」复算：换环境验链时用 ctx 指纹重算会把自己判成篡改
    const fp = recordedFp ?? ctx.fingerprint;
    const expectedPrev = i === 0 ? GENESIS_PREV : computePrevHash(records[i - 1] as Record<string, unknown>, fp);
    if (rec.prevHash !== expectedPrev) markTampered(i, R.prevHashMismatch);

    if (ctx.key === null) {
      // 有签名但没有密钥：这是「无法验证」，不是「验过了没问题」——不许洗成绿
      if (typeof rec.hmacSig === 'string' && rec.hmacSig !== '') markUnverifiable(i, R.signatureNotVerified);
      continue;
    }
    // 签名层
    if (typeof rec.hmacSig !== 'string' || rec.hmacSig === '') {
      markUnverifiable(i, R.signatureStripped);
      continue;
    }
    if (timingSafeEq(rec.hmacSig, computeHmacSig(rec, ctx.key, ctx.fingerprint))) {
      if (recordedFp !== ctx.fingerprint) markUnverifiable(i, R.fingerprintDrift);
      continue;
    }
    if (recordedFp !== null && recordedFp !== ctx.fingerprint
      && timingSafeEq(rec.hmacSig, computeHmacSig(rec, ctx.key, recordedFp))) {
      markUnverifiable(i, R.fingerprintDrift);
      continue;
    }
    markTampered(i, R.signatureMismatch);
    if (i === 0) addReason(R.genesisHmacDrift);
  }

  const checked = records.length;
  if (tamperedAt !== undefined) {
    return finish(
      'tampered',
      checked,
      reasons,
      `第 ${tamperedAt + 1} 条记录校验失败——内容在签名后被改动 / entry ${tamperedAt + 1} failed: content altered after signing${tailNote ? `；${tailNote}` : ''}`,
      tamperedAt,
    );
  }
  if (unverAt !== undefined || dropped > 0) {
    const detail = unverAt === undefined
      ? tailNote
      : `第 ${unverAt + 1} 条起无法复验（环境指纹漂移或签名缺失）——不可复验不等于未篡改 / cannot re-verify from entry ${unverAt + 1}${tailNote ? `；${tailNote}` : ''}`;
    return finish('unverifiable', checked, reasons, detail, unverAt);
  }
  if (checked < 2) {
    return finish('insufficient', checked, [R.tooFewRecords], '记录不足 2 条，无法构成可验证的防篡改链 / fewer than 2 entries, chain cannot be verified');
  }
  // ok 是状态不是原因：reasons 只装问题码，健康链为空数组；降级链唯一的码是 degraded-chain
  if (ctx.key === null) addReason(R.degradedChain);
  return finish(
    'ok',
    checked,
    reasons,
    ctx.key === null
      ? '降级链结构连续（无签名，只能证明连续不能证明内容未改）/ degraded chain is structurally contiguous only'
      : '链完整且全部签名通过 / chain intact, all signatures verified',
  );
}
