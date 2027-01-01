// cmd-analyze — `seal analyze`：本地统计必出，端点摘要可选且永不拦动作（面清单见 docs/16-surfaces.md）
// 读的是同一本 HMAC 账本；统计是纯代码，端点只负责把统计念成人话，失败就当没配。
import { execFileSync } from 'node:child_process';
import { readRecordsDetailed, trailPath, type TrailReadResult } from '../trail/audit-history.js';
import { bump, summarize } from '../trail/audit-reducer.js';
import { verifyChain } from '../trail/chain-kernel.js';
import type { ChainStatus, TrailRecord } from '../trail/types.js';
import { assertCwd, has, num, parseArgs, str, type ArgSpec } from './args.js';
import { keyContext } from './key.js';
import { jsonLine, sortCounts, table, type CmdIO } from './output.js';

/** 统计报表 / the local report */
export interface AnalyzeStats {
  total: number;
  bySurface: Record<string, number>;
  byRule: Record<string, number>;
  byVerdict: Record<string, number>;
  firstTs: string | null;
  lastTs: string | null;
  chain: ChainStatus;
  dropped: number;
  topRules: Array<{ ruleId: string; count: number }>;
  daily: Record<string, number>;
  failingSubjects: Array<{ subject: string; count: number }>;
}

/** 最近 14 天逐日计数，含零值日 / daily counts for the last 14 days, zeros included。
 *  桶与窗口统一 UTC 逐日（`Date.parse` 后取 UTC 日）：`2026-12-26T01:30:00+08:00` 入 12-25 桶。
 *  缺 ts 或不可解析的 ts（日历非法 `2026-13-45` · `99:99:99Z`，`Date.parse` 为 NaN）不计入任何一天并计入 dropped */
function daily(rows: TrailRecord[]): { days: Record<string, number>; bad: number } {
  const seen: Record<string, number> = Object.create(null);
  let bad = 0;
  for (const r of rows) {
    if (typeof r.ts !== 'string') { bad += 1; continue; }
    const ms = Date.parse(r.ts);
    if (Number.isNaN(ms)) { bad += 1; continue; }
    const day = new Date(ms).toISOString().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/u.test(day)) bump(seen, day); else bad += 1;
  }
  const days: Record<string, number> = {};
  const dayMs = 86_400_000;
  for (let i = 13; i >= 0; i -= 1) {
    const day = new Date(Date.now() - i * dayMs).toISOString().slice(0, 10);
    days[day] = seen[day] ?? 0;
  }
  return { days, bad };
}

/** 纯本地统计 / purely local statistics */
export function analyzeRecords(rows: TrailRecord[], chain: ChainStatus, dropped: number): AnalyzeStats {
  const agg = summarize(rows);
  const failing: Record<string, number> = Object.create(null);
  for (const r of rows) {
    if (r.verdict === 'fail') bump(failing, r.subject);
  }
  const d = daily(rows);
  return {
    total: agg.total,
    bySurface: agg.bySurface,
    byRule: agg.byRule,
    byVerdict: agg.byVerdict,
    firstTs: agg.firstTs,
    lastTs: agg.lastTs,
    chain,
    dropped: dropped + d.bad,
    topRules: sortCounts(agg.byRule).slice(0, 5).map(([ruleId, count]) => ({ ruleId, count })),
    daily: d.days,
    failingSubjects: sortCounts(failing).slice(0, 10).map(([subject, count]) => ({ subject, count })),
  };
}

/** 同步 POST：主进程 run() 必须同步返回 rc，故把 fetch 放进一次性子进程（仍只用 node 内置） / Synchronous POST via a one-shot child process, so run() can stay synchronous. */
const CHILD = `
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
// 任何网络异常（超时 / DNS / 连接拒）都收成一行人读错因：不让子进程把整段脚本与堆栈吐进父进程的 stderr
let res;
try { res = await fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: AbortSignal.timeout(req.timeoutMs), redirect: 'manual' }); }
catch (e) { console.error('fetch failed: ' + ((e?.cause?.message ?? e?.message) ?? String(e))); process.exit(3); }
let text;
try { text = await res.text(); } catch (e) { console.error('fetch failed: ' + ((e?.cause?.message ?? e?.message) ?? String(e))); process.exit(3); }
if (res.status >= 300 && res.status < 400) { console.error('HTTP ' + res.status + ' redirect refused'); process.exit(3); }
if (!res.ok) {
  console.error('HTTP ' + res.status + ' ' + text.slice(0, 200));
  process.exit(3);
}
process.stdout.write(text);
`;

/** 端点 URL 守卫：只许 https，拒回环 / 链路本地 / 私网 / 未指定地址——账本统计外发到内网等于把审计事实递给不可信方 */
const PRIVATE_HOST = /^(?:localhost|.*\.localhost|127\..*|169\.254\..*|10\..*|192\.168\..*|172\.(?:1[6-9]|2\d|3[01])\..*|0\.0\.0\.0|::|::1|fe[89ab][0-9a-f]:.*|f[cd][0-9a-f]{2}:.*)$/u;
/** IPv4 私网/回环段（与上正则的 v4 分支同口径）/ private/loopback IPv4 ranges */
const PRIVATE_V4 = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0)/u;

/**
 * 解析 IPv6 为 8 段 hextet（0..65535），支持 `::` 零压缩与末尾内嵌点分 v4；解不出返 null。
 * 覆盖 `::ffff:127.0.0.1`、`::ffff:0:127.0.0.1`、`::ffff:7f00:1`、`::ffff:0:7f00:1`、
 * IPv4-compatible `::127.0.0.1`（归一后 `::7f00:1`）等变体；不做反向 DNS 或范围外推断。
 */
function parseIPv6(host: string): number[] | null {
  let s = host.toLowerCase();
  let v4: number[] | null = null;
  if (s.includes('.')) {
    const vm = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(s);
    if (!vm) return null;
    v4 = vm.slice(1).map(Number);
    if (v4.some((n) => n > 255)) return null;
    const before = s.slice(0, vm.index);
    // v4 前的冒号是分隔符；前缀以 `::` 收尾时压缩标记不能被吃掉（`::127.0.0.1`）
    s = before.endsWith('::') ? before : before.replace(/:$/u, '');
  }
  const dbl = s.indexOf('::');
  let left: string[] = [];
  let right: string[] = [];
  if (dbl !== -1) {
    if (s.indexOf('::', dbl + 2) !== -1) return null; // 多个 `::` 非法
    left = s.slice(0, dbl).split(':').filter(Boolean);
    right = s.slice(dbl + 2).split(':').filter(Boolean);
  } else {
    left = s.split(':').filter(Boolean);
  }
  if (![...left, ...right].every((p) => /^[0-9a-f]{1,4}$/.test(p))) return null;
  const lv = left.map((p) => parseInt(p, 16));
  const rv = right.map((p) => parseInt(p, 16));
  const v4Hex = v4 === null ? [] : [((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number)];
  const total = lv.length + rv.length + v4Hex.length;
  if (dbl !== -1) {
    if (total > 8) return null;
    return [...lv, ...Array<number>(8 - total).fill(0), ...rv, ...v4Hex];
  }
  if (total !== 8) return null;
  return [...lv, ...rv, ...v4Hex];
}

/** 末两段 hextet → 点分 v4 / last two hextets as dotted v4 */
function hexPairToV4(h: number[]): string {
  return `${h[6]! >> 8}.${h[6]! & 0xff}.${h[7]! >> 8}.${h[7]! & 0xff}`;
}

/** IPv6 私网/回环判定：先收环回/链路本地/ULA/未指定等特殊地址，再把 mapped（前 6 段唯一非零为 0xffff）与 compatible（前 6 段全零）内嵌 v4 归 v4 私网段 */
function ipv6IsPrivate(hex: number[]): boolean {
  // ::1 环回：前 7 段全零且末段为 1（仅查末段会把 2001:db8::1 这类公网地址误伤成私网）
  if (hex[7] === 1 && hex.slice(0, 7).every((x) => x === 0)) return true;
  if ((hex[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((hex[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 旧 site-local（RFC 3879 已弃用，按私网收口）
  if ((hex[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if (hex.every((x) => x === 0)) return true; // :: 未指定
  const prefix = hex.slice(0, 6);
  const nonZero = prefix.filter((x) => x !== 0);
  const mapped = nonZero.length === 1 && nonZero[0] === 0xffff;
  const compatible = nonZero.length === 0;
  if (mapped || compatible) return PRIVATE_V4.test(hexPairToV4(hex));
  return false;
}

/** 供回归直测：纯 v4 点分 → 私网段；其余先过 IPv6 解析（mapped/compatible/环回/链路本地/ULA/未指定），最后回落 localhost 等主机名正则 */
export function isPrivateHost(h: string): boolean {
  const host = h.toLowerCase().replace(/\.+$/u, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return PRIVATE_V4.test(host);
  const hex = parseIPv6(host);
  if (hex !== null) return ipv6IsPrivate(hex);
  return PRIVATE_HOST.test(host);
}

function guardEndpoint(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`endpoint-not-allowed：--endpoint 不是合法 URL：${raw}`); }
  if (u.protocol !== 'https:') throw new Error(`endpoint-not-allowed：--endpoint 只允许 https：${raw}`);
  const h = u.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  if (isPrivateHost(h) && process.env.SEAL_ANALYZE_ALLOW_PRIVATE !== '1') {
    throw new Error(`endpoint-not-allowed：--endpoint 指向本机 / 私网地址 ${h}（账本统计不得外发到内网；自测放行设 SEAL_ANALYZE_ALLOW_PRIVATE=1）`);
  }
  return u;
}

/** 调 OpenAI 兼容端点并取首条摘要；任何异常上抛由调用方降级 / call the endpoint, throw on any failure */
function postSync(url: string, apiKey: string | undefined, body: unknown): string {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey !== undefined && apiKey !== '') headers.authorization = `Bearer ${apiKey}`;
  const input = JSON.stringify({ url, headers, body, timeoutMs: 8000 });
  let out: string;
  try {
    out = execFileSync(process.execPath, ['--input-type=module', '-e', CHILD], {
      input, encoding: 'utf8', timeout: 12_000, maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    // 子进程 stderr 若仍带整段脚本，只取最后一条人读错误并截断；整段为空（或只剩空白行）走兜底文案，不出空错因
    const raw = typeof (e as { stderr?: unknown }).stderr === 'string' ? (e as { stderr: string }).stderr : (e as Error).message;
    const short = [...raw.matchAll(/(?:Error|failed): [^\n]+/gu)].at(-1)?.[0] ?? raw.trim().split('\n').at(-1) ?? '端点不可用';
    throw new Error((short.trim() === '' ? '端点不可用' : short).slice(0, 200));
  }
  const parsed: unknown = JSON.parse(out);
  const content = (parsed as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') throw new Error('端点响应缺少 choices[0].message.content');
  return content.trim();
}

const SYSTEM = '你是审计账本分析员：用中文总结这份 seal 审计链统计，指出最集中的违规面与规则、链健康状况与建议动作；不超过 200 字。';

/** `seal analyze` / the analyze command */
export function cmdAnalyze(argv: string[], io: CmdIO, preloaded?: TrailReadResult): number {
  const a = parseArgs(argv, ANALYZE_SPEC);
  const cwd = str(a, 'cwd') ?? io.cwd;
  assertCwd(cwd);
  let read: TrailReadResult;
  try {
    read = preloaded ?? readRecordsDetailed(trailPath(cwd));
  } catch (e) {
    io.stderr(`[seal] analyze 读取失败：${(e as Error).message}\n`);
    return 1;
  }
  const { ctx } = keyContext(io.env, cwd, io.stderr);
  const vr = verifyChain(read.records, ctx, { dropped: read.dropped.length });
  const limit = num(a, 'limit');
  const rows = limit === undefined ? read.records : limit === 0 ? [] : read.records.slice(-limit);
  const stats = analyzeRecords(rows, vr.status, read.dropped.length);

  const endpointUrl = str(a, 'endpoint');
  let narrative: string | null = null;
  const ep = { configured: endpointUrl !== undefined, ok: false } as { configured: boolean; ok: boolean; error?: string };
  if (endpointUrl !== undefined) {
    try {
      const base = guardEndpoint(endpointUrl);
      const url = `${base.href.replace(/\/+$/u, '')}/chat/completions`;
      const body = {
        model: str(a, 'model') ?? 'gpt-4o-mini',
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: JSON.stringify(stats) },
        ],
        temperature: 0,
      };
      narrative = postSync(url, str(a, 'api-key'), body);
      ep.ok = true;
    } catch (e) {
      ep.error = (e as Error).message;
      io.stderr(`[seal] 端点分析失败（已忽略，本地统计不受影响）：${ep.error}\n`);
    }
  }

  if (has(a, 'json')) {
    io.stdout(`${jsonLine({ stats, narrative, endpoint: ep })}\n`);
    return 0;
  }

  const lines: string[] = [];
  lines.push(`账本：${trailPath(cwd)}`);
  lines.push(`记录 ${stats.total} 条 · 链 ${stats.chain} · 丢弃 ${stats.dropped} 行${stats.firstTs === null ? '' : ` · ${stats.firstTs} → ${stats.lastTs}`}`);
  lines.push(`按面：${sortCounts(stats.bySurface).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}`);
  lines.push(`按裁决：${sortCounts(stats.byVerdict).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}`);
  lines.push(`按规则：${sortCounts(stats.byRule).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}`);
  lines.push(`最近 14 天：${Object.entries(stats.daily).map(([k, v]) => `${k.slice(5)} ${v}`).join(' · ')}`);
  if (stats.failingSubjects.length > 0) {
    lines.push(`失败主体 Top${stats.failingSubjects.length}:`);
    lines.push(table(stats.failingSubjects.map((s) => [s.subject, String(s.count)])));
  }
  if (narrative !== null) lines.push(`摘要：${narrative}`);
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

export const ANALYZE_SPEC: ArgSpec = {
  bool: ['json'],
  value: ['cwd', 'limit', 'endpoint', 'model', 'api-key'],
};
