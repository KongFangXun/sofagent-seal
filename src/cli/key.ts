// key — 签名密钥的唯一解析点：文件优先于环境，空文件视为未配置 / the single place the HMAC key is resolved
// 为什么文件优先：0600 的密钥文件可交给 secret 托管而不落进进程环境；环境变量是 CI 的便捷通道。
// 为什么要共用：`check --record` 用哪把钥匙，`trail/analyze/doctor` 验链就必须用同一把，
// 否则签名账本在验链侧永远「无法复验」，等于把签名白做了。
import { readFileSync } from 'node:fs';
import { fingerprintFor } from '../trail/chain-kernel.js';
import type { ChainContext } from '../trail/types.js';

/** 无密钥时的降级链固定告警（措辞是产品承诺，别改写）/ the fixed warning for an unsigned chain */
export const NO_KEY_WARNING = '[seal] 未配置签名密钥，本次留痕为无签名降级链（只能证明结构连续，不能证明内容未被改写）';

/** 配置层面的问题（空文件 / 读不出），由调用方打到 stderr / configuration problems for the caller to print */
export interface KeyResolution { key: string | null; source: 'file' | 'env' | 'none'; warnings: string[] }

/** 解析顺序：`SEAL_HMAC_KEY_FILE`（读文件 + trim，空文件视为未配置）→ `SEAL_HMAC_KEY` → null / Resolution order: key file first, then env, then none. */
export function resolveKey(env: Record<string, string | undefined>): KeyResolution {
  const warnings: string[] = [];
  const file = env.SEAL_HMAC_KEY_FILE;
  if (file !== undefined && file !== '') {
    try { const fromFile = readFileSync(file, 'utf8').trim(); if (fromFile !== '') return { key: fromFile, source: 'file', warnings }; warnings.push(`[seal] SEAL_HMAC_KEY_FILE 指向空文件：${file}（视为未配置密钥）`); }
    catch (e) { warnings.push(`[seal] SEAL_HMAC_KEY_FILE 读取失败：${file}（${(e as Error).message}），回退 SEAL_HMAC_KEY`); }
  }
  const fromEnv = env.SEAL_HMAC_KEY;
  if (fromEnv !== undefined && fromEnv.trim() !== '') return { key: fromEnv.trim(), source: 'env', warnings };
  return { key: null, source: 'none', warnings };
}

/** 验链上下文 + 密钥告警一次出齐：四个读链命令共用的「解析 → 打告警 → 组 ctx」三步；`warn` 为 null 时静默（调用方自己打）/ resolve the key, emit warnings (unless silenced) and build the verify context in one go */
export function keyContext(env: Record<string, string | undefined>, cwd: string, warn: ((s: string) => void) | null): { ctx: ChainContext; source: KeyResolution['source'] } {
  const kr = resolveKey(env); if (warn !== null) for (const w of kr.warnings) warn(`${w}\n`);
  return { ctx: { key: kr.key, fingerprint: fingerprintFor(cwd) }, source: kr.source };
}
