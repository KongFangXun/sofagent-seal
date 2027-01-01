// rules/engine — 纯函数判定：规则 × 主体 → 命中（不碰盘不碰网；匹配串语法见 docs/16-surfaces.md §6）
import { compileGlob } from '../base/scope.js';
import { isRegexPrefixed, MAX_REGEX_INPUT, mergeFlags, parseWrapped, sourceRisk, warnOverlong } from '../base/wrapped.js';
import { containsRedirectToBlockDevice, matchTokenPattern, normalizeShell, tokenizeShell } from './ast.js';
import type { DiffStats, DiffSubject, Finding, Rule, RuleSet, Subject, Threshold } from './types.js';

const reCache = new Map<string, RegExp>();
const MAX_SNIPPET = 160;

function compile(src: string, flags: string): RegExp {
  const f = mergeFlags(flags);
  const key = `${f}\u0000${src}`;
  const hit = reCache.get(key);
  if (hit) return hit;
  const re = new RegExp(src, f);
  reCache.set(key, re);
  return re;
}

/** 规则旗拆两半：RegExp 旗 + `r` 删除降级修饰符 */
export function flagParts(rule: Rule): { re: string; remedy: boolean } {
  let re = '';
  let remedy = false;
  for (const c of rule.flags ?? 'i') {
    if (c === 'r') remedy = true;
    else if ('imsu'.includes(c)) re += c;
  }
  return { re: re === '' ? 'i' : re, remedy };
}

function globHit(pattern: string, value: string): boolean {
  try { return compileGlob(pattern.toLowerCase()).test(value.toLowerCase()); } catch { return false; }
}

/** 超长候选护栏：非高风险正则整行扫；exempt(clamp=false) 与高风险回溯体超长不判并告警 */
function windowTest(src: string, flags: string, value: string, clamp: boolean): boolean {
  if (value.length <= MAX_REGEX_INPUT) return compile(src, flags).test(value);
  if (!clamp) { warnOverlong(src, '超长行不判（按不命中兜底）'); return false; }
  if (sourceRisk(src) === 'risky') { warnOverlong(src, '高风险回溯体超长行不判（按不命中兜底）'); return false; }
  return compile(src, flags).test(value);
}

function testMatcher(m: string, value: string, flags: string, globDefault: boolean, clamp = true): boolean {
  if (isRegexPrefixed(m)) {
    const w = parseWrapped(m) as NonNullable<ReturnType<typeof parseWrapped>>;
    return windowTest(w.source, w.flags + flags, value, clamp);
  }
  if (globDefault) return globHit(m, value);
  return windowTest(m, flags, value, clamp);
}

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
}

function textHit(rule: Rule, text: string, flags: string): boolean {
  if (rule.ruleType === 'token-pattern') {
    const tokens = tokenizeShell(text);
    return rule.match.some((m) => matchTokenPattern(tokens, m));
  }
  return rule.match.some((m) => testMatcher(m, text, flags, false));
}

function exemptHit(rule: Rule, text: string, flags: string, globDefault: boolean): boolean {
  return (rule.exempt ?? []).some((m) => testMatcher(m, text, flags, globDefault, false));
}

const clip = (s: string): string => (s.length > MAX_SNIPPET ? `${s.slice(0, MAX_SNIPPET)}…` : s);
type Layer = 'raw' | 'base64' | 'hex' | 'undecidable';
interface Hit { where: string; line?: number; snippet?: string; remedy: boolean; layer?: Layer }

// 编码层滑窗 + 子窗解码参数（超预算且含候选 → undecidable fail-closed）
const MAX_DECODE_LINE = 8192;
const DECODE_STRIDE = 2048;
const MAX_DECODE_CANDIDATES = 3;
const MAX_DECODE_CANDIDATES_LONG = 8;
const MAX_DECODE_SCAN = 8 * 1024 * 1024;
const DECODE_BUDGET = 32 * 1024 * 1024;
const SUBWIN_MIN = 0;
const SUBWIN = 2048;
const SUBWIN_STRIDE = 512;
const MIN_DECODED_LEN = 8;
const MIN_PRINTABLE_RATIO = 0.8;
const DATA_URI_RE = /data:(?:image|font|audio|video)\/[^;,]*;base64,[A-Za-z0-9+/=_-]*/giu;
const B64_CAND_RE = /[A-Za-z0-9+/=_-]{16,}/gu;
const HEX_CAND_RE = /\b[0-9a-fA-F]{32,}\b/gu;
const HEX_ONLY = /^[0-9a-fA-F]+$/u;
const B64_RUN_CHAR = /[A-Za-z0-9+/=_-]/u;
const PRINTABLE_RUN_RE = /[\x20-\x7e\t\n]{8,}/u;

function printableDecoded(raw: string): string | null {
  const clean = raw.replace(/\uFFFD/gu, '');
  if (clean.length < MIN_DECODED_LEN) return null;
  let printable = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const c = clean.charCodeAt(i);
    if ((c >= 0x20 && c <= 0x7e) || c === 0x0a || c === 0x09) printable += 1;
  }
  return printable / clean.length >= MIN_PRINTABLE_RATIO ? clean : null;
}

/** 子窗门槛：剥 \uFFFD 后存在长度 ≥8 的连续可打印段 */
function printableRun(raw: string): string | null {
  const clean = raw.replace(/\uFFFD/gu, '');
  return PRINTABLE_RUN_RE.test(clean) ? clean : null;
}

/** 超长行滑窗（含 4 相位对齐窗） */
function decodeWindows(host: string): string[] {
  if (host.length <= MAX_DECODE_LINE) return [host];
  const out: string[] = [];
  for (let start = 0; start < host.length; start += DECODE_STRIDE) {
    out.push(host.slice(start, start + MAX_DECODE_LINE));
    const prev = host[start - 1];
    const here = host[start];
    if (start > 0 && prev !== undefined && here !== undefined && B64_RUN_CHAR.test(prev) && B64_RUN_CHAR.test(here)) {
      for (let d = 1; d < 4; d += 1) out.push(host.slice(start + d, start + d + MAX_DECODE_LINE));
    }
  }
  return out;
}

function subWindows(c: string): string[] {
  const out: string[] = [];
  for (let start = 0; start < c.length; start += SUBWIN_STRIDE) {
    for (let d = 0; d < 4; d += 1) {
      if (start + d >= c.length) break;
      out.push(c.slice(start + d, start + d + SUBWIN));
    }
  }
  return out;
}

function windowCandidates(win: string, cap: number): string[] {
  const b64 = [...win.matchAll(B64_CAND_RE)].map((m) => m[0]);
  const hex = [...win.matchAll(HEX_CAND_RE)].map((m) => m[0]);
  return [...new Set([...b64, ...hex])].slice(0, cap);
}

function decodeCandidate(c: string, gate: (raw: string) => string | null): Array<{ text: string; layer: 'base64' | 'hex' }> {
  const out: Array<{ text: string; layer: 'base64' | 'hex' }> = [];
  const fromB64 = gate(Buffer.from(c, 'base64').toString('utf8'));
  if (fromB64 !== null) out.push({ text: fromB64, layer: 'base64' });
  if (c.length % 2 === 0 && HEX_ONLY.test(c)) {
    const fromHex = gate(Buffer.from(c, 'hex').toString('utf8'));
    if (fromHex !== null) out.push({ text: fromHex, layer: 'hex' });
  }
  return out;
}

let decodeOverlongWarned = false;
function warnDecodeOverlong(windows: number): void {
  if (decodeOverlongWarned) return;
  decodeOverlongWarned = true;
  console.warn(`[seal] 编码层超长行（>${MAX_DECODE_LINE} 字符）不整行跳过：按 ${windows} 窗滑窗解码（窗长 ${MAX_DECODE_LINE} · 步进 ${DECODE_STRIDE} · 每窗候选上限 ${MAX_DECODE_CANDIDATES_LONG}）`);
}

function scanDecoded(line: string, visit: (text: string, layer: 'base64' | 'hex') => boolean): 'ok' | 'undecidable' {
  const host = line.replace(DATA_URI_RE, ' ');
  const hasCandidate = (): boolean => host.match(B64_CAND_RE) !== null || host.match(HEX_CAND_RE) !== null;
  if (host.length > MAX_DECODE_SCAN) return hasCandidate() ? 'undecidable' : 'ok';
  const long = host.length > MAX_DECODE_LINE;
  const windows = decodeWindows(host);
  if (long) warnDecodeOverlong(windows.length);
  const cap = long ? MAX_DECODE_CANDIDATES_LONG : MAX_DECODE_CANDIDATES;
  const seen = new Set<string>();
  let budget = DECODE_BUDGET;
  for (const win of windows) {
    for (const c of windowCandidates(win, cap)) {
      const key = `${c.length}:${c.slice(0, 40)}:${c.slice(-40)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      budget -= c.length;
      if (budget < 0) return 'undecidable';
      for (const d of decodeCandidate(c, printableDecoded)) if (visit(d.text, d.layer)) return 'ok';
      if (c.length <= SUBWIN_MIN) continue;
      for (const sub of subWindows(c)) {
        budget -= sub.length;
        if (budget < 0) return 'undecidable';
        for (const d of decodeCandidate(sub, printableRun)) if (visit(d.text, d.layer)) return 'ok';
      }
    }
  }
  return 'ok';
}

function contentLayerHit(rule: Rule, text: string, flags: string): Layer | null {
  if (textHit(rule, text, flags)) return 'raw';
  if (rule.decodeLayers !== true || rule.ruleType === 'token-pattern') return null;
  let layer: 'base64' | 'hex' | null = null;
  const state = scanDecoded(text, (decoded, l) => {
    if (!rule.match.some((m) => testMatcher(m, decoded, flags, false))) return false;
    layer = l;
    return true;
  });
  if (layer !== null) return layer;
  return state === 'undecidable' ? 'undecidable' : null;
}

function pathMatch(patterns: string[], p: string, flags: string): boolean {
  const cands = [p, basename(p)];
  return patterns.some((m) => cands.some((c) => testMatcher(m, c, flags, true)));
}
const pathHit = (rule: Rule, p: string, flags: string): boolean => pathMatch(rule.match, p, flags);
const pathExempt = (rule: Rule, p: string, flags: string): boolean => pathMatch(rule.exempt ?? [], p, flags);

function diffPathHit(rule: Rule, s: DiffSubject, flags: string): Hit | null {
  const self = !pathExempt(rule, s.path, flags) && pathHit(rule, s.path, flags);
  const old = s.oldPath !== null && s.oldPath !== s.path && pathHit(rule, s.oldPath, flags);
  if (!self && !old) return null;
  return { where: s.path, remedy: s.status === 'deleted' };
}

/** 剥尾部 \r，避免 CRLF 绕过 $ 锚 */
const lineText = (raw: string): string => (raw.endsWith('\r') ? raw.slice(0, -1) : raw);

function linesHit(rule: Rule, where: string, lines: Array<{ no: number; text: string }>, flags: string): Hit | null {
  for (const l of lines) {
    const text = lineText(l.text);
    if (exemptHit(rule, text, flags, false)) continue;
    const layer = contentLayerHit(rule, text, flags);
    if (layer !== null) return { where, line: l.no, snippet: clip(text), remedy: false, layer };
  }
  return null;
}

function compare(v: number, op: Threshold['op'], t: number): boolean {
  switch (op) {
    case '>': return v > t;
    case '>=': return v >= t;
    case '<': return v < t;
    case '<=': return v <= t;
    case '==': return v === t;
    default: return v !== t;
  }
}

/** host 归一：小写、去方括号、去尾点、剥单冒号端口 */
export function normHost(raw: string): string {
  let h = raw.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    h = end > 0 ? h.slice(1, end) : h.slice(1);
  } else if (h.split(':').length === 2) h = h.slice(0, h.indexOf(':'));
  return h.replace(/\.+$/u, '');
}

function membershipHit(rule: Rule, where: string, value: string, flags: string): Hit | null {
  const ok = [...rule.match, ...(rule.exempt ?? [])].some((m) => testMatcher(m, value, flags, true));
  return ok ? null : { where, remedy: false };
}

function statsHit(rule: Rule, stats: DiffStats): Hit | null {
  const t = rule.threshold;
  if (!t) return null;
  const v = stats[t.metric as keyof DiffStats];
  if (typeof v !== 'number') return null; // 未知 metric 在 loader 装载期已拒
  return compare(v, t.op, t.value) ? { where: 'diff', remedy: false } : null;
}

function hitOf(rule: Rule, subject: Subject, flags: string): Hit | null {
  switch (subject.kind) {
    case 'diff':
      switch (rule.target) {
        case 'diff-path': return diffPathHit(rule, subject, flags);
        case 'added-content': return linesHit(rule, subject.path, subject.added, flags);
        case 'removed-content': return linesHit(rule, subject.path, subject.removed, flags);
        case 'diff-stats': return statsHit(rule, subject.stats);
        default: return null;
      }
    case 'diff-stats':
      return rule.target === 'diff-stats' ? statsHit(rule, subject.stats) : null;
    case 'text': {
      if (rule.target !== 'text') return null;
      return linesHit(rule, 'text', subject.text.split('\n').map((text, i) => ({ no: i + 1, text })), flags);
    }
    case 'command': {
      if (rule.target !== 'command') return null;
      if (exemptHit(rule, subject.command, flags, false)) return null;
      const tokens = tokenizeShell(subject.command);
      const tokenHit = rule.ruleType === 'token-pattern'
        ? rule.match.some((m) => matchTokenPattern(tokens, m, true))
        : rule.match.some((m) => testMatcher(m, subject.command, flags, false));
      // 重定向写块设备（`echo x > /dev/sda` 形态）作为命令面补充命中，独立于命令词序列
      const redirectHit = rule.ruleType === 'token-pattern' && containsRedirectToBlockDevice(tokens);
      const hit = tokenHit || redirectHit;
      if (!hit) return null;
      return { where: 'command', snippet: clip(normalizeShell(subject.command)), remedy: false };
    }
    case 'host':
      return rule.target === 'host' ? membershipHit(rule, `host:${normHost(subject.host)}`, normHost(subject.host), flags) : null;
    case 'tool':
      return rule.target === 'tool' ? membershipHit(rule, `tool:${subject.tool}`, subject.tool, flags) : null;
    case 'mode': {
      if (rule.target !== 'mode') return null;
      const v = subject.mode.trim().toLowerCase();
      if ((rule.exempt ?? []).some((m) => m.toLowerCase() === v)) return null;
      const banned = rule.match.some((m) => m.toLowerCase() === v);
      // 未知值按违规（fail-closed）：枚举外模式无法证明放行语义成立
      return { where: `mode:${v}`, remedy: false, snippet: banned ? undefined : 'unknown-mode' };
    }
    case 'counter': {
      const t = rule.threshold;
      if (rule.target !== 'counter' || !t) return null;
      if (t.metric !== subject.metric) return null; // 口径不同不比较
      return compare(subject.value, t.op, t.value) ? { where: `counter:${subject.metric}`, remedy: false } : null;
    }
    default:
      return null;
  }
}

function message(rule: Rule, where: string, layer?: Layer): { zh: string; en: string } {
  // 数据约定：规则 name 统一写成「中文 / english」双语串（见 data/rules/*.json），以 " / " 切开各取一半；单语 name 两边都回落整串
  const zh = `命中 ${rule.id}（${where}）：${rule.name.split(' / ')[0] ?? rule.name}`;
  const en = `${rule.id} hit at ${where}: ${rule.name.split(' / ')[1] ?? rule.name}`;
  if (layer === 'base64' || layer === 'hex') {
    return { zh: `${zh}（编码层：${layer}）`, en: `${en} (decoded: ${layer})` };
  }
  if (layer === 'undecidable') {
    // 不是「命中」，是「没判成」：文案不许写成命中，但裁决仍按该规则 fail-closed 拦下
    return {
      zh: `不可判 ${rule.id}（${where}）：超长行未解码——该行 >${MAX_DECODE_SCAN} 字符且含 base64/hex 候选，超出编码层扫描成本上限，本次未能证明它不含编码密钥，按 fail-closed 拦下`,
      en: `undecidable ${rule.id} at ${where}: over-long line not decoded — it exceeds ${MAX_DECODE_SCAN} chars and holds base64/hex candidates, beyond the decode-scan budget; it cannot be shown free of encoded secrets, so it is blocked fail-closed`,
    };
  }
  return { zh, en };
}

/** 单规则 × 单主体判定 / evaluate one rule against one subject */
export function evaluateRule(rule: Rule, subject: Subject): Finding | null {
  const { re, remedy } = flagParts(rule);
  const hit = hitOf(rule, subject, re);
  if (!hit) return null;
  const verdict = hit.remedy && remedy ? 'warn' : rule.verdict;
  const finding: Finding = {
    ruleId: rule.id,
    ruleName: rule.name,
    ruleClass: rule.ruleClass,
    priority: rule.priority,
    verdict,
    where: hit.where,
    message: message(rule, hit.where, hit.layer),
  };
  if (hit.line !== undefined) finding.line = hit.line;
  if (hit.snippet !== undefined) finding.snippet = hit.snippet;
  return finding;
}

/** 规则集 × 主体集全量判定（停用规则跳过）/ evaluate every enabled rule against every subject */
export function evaluateAll(ruleset: RuleSet, subjects: Subject[]): Finding[] {
  const off = new Set(ruleset.disabled);
  const out: Finding[] = [];
  for (const rule of ruleset.rules) {
    if (off.has(rule.id)) continue;
    for (const s of subjects) {
      const f = evaluateRule(rule, s);
      if (f) out.push(f);
    }
  }
  return out;
}

/** 汇总：fail/warn 计数 + 按规则计数（含 warn，报表要看到告警面）/ tally findings by verdict and rule */
export function summarize(findings: Finding[]): { fail: number; warn: number; byRule: Record<string, number> } {
  const byRule: Record<string, number> = {};
  let fail = 0;
  let warn = 0;
  for (const f of findings) {
    if (f.verdict === 'fail') fail += 1;
    else warn += 1;
    byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
  }
  return { fail, warn, byRule };
}

/** 是否拦（任一 fail 即拦；warn 不拦）/ blocking iff any finding is a fail */
export function blocked(findings: Finding[]): boolean {
  return findings.some((f) => f.verdict === 'fail');
}
