// cmd-check — `seal check`：纯拦截，无状态（不加 --record 绝不写盘），判定全走 surfaces + rules
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { packageRoot } from '../anchors/verify.js';
import { addedLines, changedPaths, parseDiff, removedLines, type DiffFile } from '../base/diff-parser.js';
import { isValidUtf8, parseDiffSpec, readDiffText, type DiffSpec } from '../base/diff-ref.js';
import { MAX_REGEX_INPUT } from '../base/wrapped.js';
import { loadPolicy } from '../manifest/policy.js';
import { loadToolsManifest, resolveToolsManifest } from '../manifest/tools-manifest.js';
import type { ToolsManifest } from '../manifest/types.js';
import { loadRulesFromDir, selfCheck } from '../rules/loader.js';
import { guardMessage, guardRules } from './rules-guard.js';
import { loadRulesetFile } from '../rules/ruleset-loader.js';
import { runAll } from '../surfaces/pipeline.js';
import { fail as failFinding, recordFrom, type AuditFile, type AuditInput, type SurfaceFinding } from '../surfaces/types.js';
import { appendChained, ensureTrail, isLedgerRelPath, trailPath, trailSealed } from '../trail/audit-history.js';
import { assertCwd, has, list, num, parseArgs, str, type ArgSpec, type Args } from './args.js';
import { keyContext, NO_KEY_WARNING } from './key.js';
import { colorOn, jsonLine, paint, table, type CmdIO } from './output.js';

function toAuditFile(f: DiffFile): AuditFile[] {
  const path = f.newPath ?? f.oldPath;
  if (path === null) return [];
  return [{ path, oldPath: f.oldPath, status: f.status, binary: f.binary, ...(f.oversized ? { oversized: true } : {}), added: addedLines(f), removed: removedLines(f) }];
}

const MAX_EVIDENCE_BYTES = 2 * 1024 * 1024;
const MAX_EVIDENCE_LINES = 50_000;

interface EvidenceBytes { buf: Buffer; truncated: boolean }
interface SplitLines { lines: Array<{ no: number; text: string }>; truncated: boolean }

const stripCr = (s: string): string => (s.endsWith('\r') ? s.slice(0, -1) : s);
const sameBytes = (a: EvidenceBytes | null, b: EvidenceBytes | null): boolean =>
  a !== null && b !== null && !a.truncated && !b.truncated && a.buf.equals(b.buf);

function resolveRepoRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd;
  } catch { return cwd; }
}

function readWorktreeBytes(fullPath: string): EvidenceBytes | null {
  let fd: number | undefined;
  try {
    const st = statSync(fullPath);
    if (!st.isFile()) return null;
    const limit = Math.min(st.size, MAX_EVIDENCE_BYTES);
    fd = openSync(fullPath, 'r');
    const buf = Buffer.allocUnsafe(limit);
    let off = 0;
    while (off < limit) {
      const n = readSync(fd, buf, off, limit - off, off);
      if (n <= 0) break;
      off += n;
    }
    return { buf: off === limit ? buf : buf.subarray(0, off), truncated: st.size > MAX_EVIDENCE_BYTES };
  } catch { return null; } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function gitShow(repoRoot: string, ref: string, path: string): EvidenceBytes | null {
  const res = spawnSync('git', ['show', `${ref}:${path}`], { cwd: repoRoot, maxBuffer: MAX_EVIDENCE_BYTES, stdio: ['ignore', 'pipe', 'ignore'] });
  if ((res.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') {
    const out = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.alloc(0);
    return { buf: out.subarray(0, MAX_EVIDENCE_BYTES), truncated: true };
  }
  if (res.error || res.status !== 0 || !Buffer.isBuffer(res.stdout)) return null;
  return { buf: res.stdout, truncated: false };
}

function hasHeadCommit(repoRoot: string): boolean {
  return spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: repoRoot, stdio: 'ignore' }).status === 0;
}

/** 按 diff 规格取新侧待审字节（受 2 MiB 截断护栏） */
function readEvidenceBytes(repoRoot: string, path: string, spec: DiffSpec): EvidenceBytes | null {
  if (spec.mode === 'staged') return gitShow(repoRoot, '', path);
  if (spec.mode === 'range') {
    const r = spec.range as string;
    const sep = r.lastIndexOf('..');
    return sep !== -1 ? gitShow(repoRoot, r.slice(sep + 2) || 'HEAD', path) : readWorktreeBytes(join(repoRoot, path));
  }
  if (spec.mode === 'file' || spec.mode === 'stdin') return null;
  return readWorktreeBytes(join(repoRoot, path)) ?? gitShow(repoRoot, '', path);
}

/** 按 diff 规格取旧侧字节（deleted / modified / renamed 均走此口） */
function readOldEvidenceBytes(repoRoot: string, oldPath: string, spec: DiffSpec): EvidenceBytes | null {
  if (spec.mode === 'file' || spec.mode === 'stdin') return null;
  if (spec.mode === 'worktree') return gitShow(repoRoot, '', oldPath);
  if (spec.mode === 'staged') return gitShow(repoRoot, 'HEAD', oldPath);
  if (spec.mode === 'head') return gitShow(repoRoot, 'HEAD', oldPath) ?? (!hasHeadCommit(repoRoot) ? gitShow(repoRoot, '', oldPath) : null);
  const r = spec.range as string;
  const tri = r.indexOf('...');
  if (tri !== -1) {
    const mb = spawnSync('git', ['merge-base', r.slice(0, tri) || 'HEAD', r.slice(tri + 3) || 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const base = mb.status === 0 ? mb.stdout.trim() : '';
    return base === '' ? null : gitShow(repoRoot, base, oldPath);
  }
  const dot = r.indexOf('..');
  return gitShow(repoRoot, dot !== -1 ? (r.slice(0, dot) || 'HEAD') : r, oldPath);
}

/** 查 git diff 属性是否标为二进制（`-diff` / `binary` 为 `unset`，或自定义驱动 `diff.<driver>.binary=true`） */
function isBinaryAttr(repoRoot: string, path: string): boolean {
  try {
    const out = execFileSync('git', ['check-attr', '-z', 'diff', '--', path], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const val = out.split('\0')[2] ?? '';
    if (val === 'unset') return true;
    if (val === '' || val === 'unspecified' || val === 'set') return false;
    return execFileSync('git', ['config', '--bool', '--get', '--', `diff.${val}.binary`], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch { return false; }
}

/** 按 LF（及可选连续 NUL 拆段 + 去 NUL 拼接）拆行，至多取 maxLines 行提前终止 */
function splitBufLines(buf: Buffer, splitNul: boolean, maxLines: number): SplitLines {
  const lines: Array<{ no: number; text: string }> = [];
  if (maxLines <= 0) return { lines, truncated: buf.length > 0 };
  const push = (text: string): boolean => {
    if (lines.length >= maxLines) return false;
    lines.push({ no: lines.length + 1, text });
    return true;
  };
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(0x0a, start);
    const end = nl === -1 ? buf.length : nl;
    const nul = splitNul ? buf.indexOf(0x00, start) : -1;
    if (!splitNul || nul === -1 || nul >= end) {
      if (!push(buf.subarray(start, end).toString('utf8'))) return { lines, truncated: true };
    } else {
      const parts: string[] = [];
      let seg = start;
      for (let i = start; i < end;) {
        if (buf[i] === 0x00) {
          if (i > seg) {
            const s = buf.subarray(seg, i).toString('utf8');
            parts.push(s);
            if (!push(s)) return { lines, truncated: true };
          }
          while (i < end && buf[i] === 0x00) i += 1;
          seg = i;
        } else i += 1;
      }
      if (seg < end) {
        const s = buf.subarray(seg, end).toString('utf8');
        parts.push(s);
        if (!push(s)) return { lines, truncated: true };
      }
      if (parts.length >= 2 && !push(parts.join(''))) return { lines, truncated: true };
    }
    if (nl === -1) break;
    start = nl + 1;
  }
  return { lines, truncated: false };
}

/** 非二进制段含 NUL 行展开：去 NUL 拼接 + `\u0000+` 换换行（防 >8000B 后 NUL 拆断密钥逃逸） */
function expandNulLines(lines: Array<{ no: number; text: string }>): { lines: Array<{ no: number; text: string }>; hadNul: boolean; truncated: boolean } {
  if (!lines.some((l) => l.text.includes('\u0000'))) return { lines, hadNul: false, truncated: false };
  const out: Array<{ no: number; text: string }> = [];
  let truncated = false;
  const push = (no: number, text: string): boolean => {
    if (out.length >= MAX_EVIDENCE_LINES) { truncated = true; return false; }
    out.push({ no, text });
    return true;
  };
  for (const l of lines) {
    if (!l.text.includes('\u0000')) { if (!push(l.no, l.text)) break; continue; }
    const joined = l.text.replace(/\u0000+/gu, '');
    if (joined !== '' && !push(l.no, joined)) break;
    for (const part of l.text.split(/\u0000+/u)) {
      if (part !== '' && part !== joined && !push(l.no, part)) break;
    }
    if (truncated) break;
  }
  return { lines: out, hadNul: true, truncated };
}

/** 二进制段与含 NUL 文本段统一检查（fail-closed + `-diff`/binary 驱动 + 删改旧侧 + 索引护栏 + 2 MiB/5 万行） */
function inspectBinaryFiles(files: AuditFile[], repoRoot: string, spec: DiffSpec): SurfaceFinding[] {
  const extras: SurfaceFinding[] = [];
  const seenIdx = new Set<string>();
  const unmeasurable = (p: string, zh: string, en: string): void => { extras.push(failFinding('write', 'write-unmeasurable-nul', p, zh, en)); };
  /** 含 NUL 不可判文案（工作区 / 索引副本共用；`subject` 是 finding 主体=路径，`zhSub`/`enSub` 是句中主语且自带尾随空格或「索引副本」/「index copy of」前缀，拼回原文须逐字相同）/ the shared NUL-unmeasurable message */
  const nulMsg = (subject: string, zhSub: string, enSub: string, cap: boolean): void => unmeasurable(subject,
    `含 NUL，内容不可判：${zhSub}含 NUL 字节${cap ? '（超出 2 MiB / 5 万行上限，仅回填前段）' : '（已按行回填供内容规则扫描）'}，二进制形态本身不获放行`,
    `unmeasurable: ${enSub}contains NUL bytes${cap ? ' (exceeds 2 MiB / 50k lines cap; prefix re-fed)' : ' (re-fed as line breaks for content rules)'}; binary form itself is not passed`);
  const hidden = (p: string, cap: boolean): void => { extras.push(failFinding('write', 'write-hidden-evidence', p,
    `伪二进制：${p} 无 NUL 字节却被 .gitattributes 标为二进制（-diff / binary 驱动，隐藏证据），内容已回填判定${cap ? '（超上限，仅回填前段）' : ''}`,
    `masqueraded binary: ${p} has no NUL byte but is marked binary by .gitattributes (-diff / binary driver, hidden evidence); content re-fed to rules${cap ? ' (capped; prefix re-fed)' : ''}`)); };
  const auditSide = (p: string, binAttr: boolean, ev: EvidenceBytes, maxLines: number, emitUnmeas = true): { lines: Array<{ no: number; text: string }>; unmeas: boolean; hid: boolean } => {
    if (ev.buf.indexOf(0) !== -1) {
      const split = splitBufLines(ev.buf, true, maxLines);
      const cap = ev.truncated || split.truncated;
      if (emitUnmeas) nulMsg(p, `${p} `, `${p} `, cap);
      return { lines: split.lines, unmeas: true, hid: false };
    }
    const split = splitBufLines(ev.buf, false, maxLines);
    if (binAttr) { hidden(p, ev.truncated || split.truncated); return { lines: split.lines, unmeas: false, hid: true }; }
    let unmeas = false;
    if (ev.truncated) {
      unmeas = true;
      if (emitUnmeas) unmeasurable(p, `超体积上限，内容不可判：${p} 超过 2 MiB 上限未完整读取（已回填前段供内容规则扫描），不得放行`, `unmeasurable: ${p} exceeds the 2 MiB cap (prefix re-fed to content rules); truncated content must not be passed`);
    } else if (!isValidUtf8(ev.buf)) {
      unmeas = true;
      if (emitUnmeas) unmeasurable(p, `非有效 UTF-8，内容不可判：${p} 无 NUL 字节但不是有效 UTF-8，二进制形态不可判，不得放行`, `unmeasurable: ${p} has no NUL byte but is not valid UTF-8; binary content cannot be audited and must not be passed`);
    } else if (split.truncated) {
      unmeas = true;
      if (emitUnmeas) unmeasurable(p, `超行数上限，内容不可判：${p} 超过 ${MAX_EVIDENCE_LINES} 行上限（已回填前 ${MAX_EVIDENCE_LINES} 行供内容规则扫描），不得放行`, `unmeasurable: ${p} exceeds the ${MAX_EVIDENCE_LINES} lines cap (first ${MAX_EVIDENCE_LINES} lines re-fed to content rules); truncated content must not be passed`);
    }
    return { lines: split.lines, unmeas, hid: false };
  };
  for (const f of files) {
    const oldPath = f.oldPath ?? f.path;
    /** 索引护栏：索引副本异于工作区且异于 HEAD → 同步审索引，对全部文件生效（非仅二进制段） */
    const auditIndex = (mainAdded: number, mainUnmeas: boolean, mainHid = false): void => {
      if (spec.mode !== 'head') return;
      const fromWt = readWorktreeBytes(join(repoRoot, f.path));
      if (fromWt === null || seenIdx.has(f.path)) return;
      const idxEv = gitShow(repoRoot, '', f.path);
      if (idxEv === null || sameBytes(idxEv, fromWt) || sameBytes(idxEv, gitShow(repoRoot, 'HEAD', f.path))) return;
      seenIdx.add(f.path);
      if (f.binary) {
        const idxRes = auditSide(f.path, !mainHid && (isBinaryAttr(repoRoot, f.path) || (oldPath !== f.path && isBinaryAttr(repoRoot, oldPath))), idxEv, MAX_EVIDENCE_LINES - mainAdded, !mainUnmeas);
        for (const l of idxRes.lines) f.added.push({ no: mainAdded + l.no, text: l.text });
        return;
      }
      // 非 f.binary：纯文本分流（非伪二进制，不发 write-hidden-evidence）；NUL → 展开回填、非法 UTF-8 / 超体积 → 不可判
      const hadNul = idxEv.buf.indexOf(0) !== -1;
      if (idxEv.truncated) unmeasurable(f.path, `超体积上限，内容不可判：${f.path} 索引副本超过 2 MiB 上限未完整读取（已回填前段供内容规则扫描），不得放行`, `unmeasurable: index copy of ${f.path} exceeds the 2 MiB cap (prefix re-fed to content rules); truncated content must not be passed`);
      else if (!hadNul && !isValidUtf8(idxEv.buf)) unmeasurable(f.path, `非有效 UTF-8，内容不可判：${f.path} 索引副本无 NUL 字节但不是有效 UTF-8，不得放行`, `unmeasurable: index copy of ${f.path} has no NUL byte but is not valid UTF-8; must not be passed`);
      const split = splitBufLines(idxEv.buf, hadNul, MAX_EVIDENCE_LINES);
      const exp = expandNulLines(split.lines);
      if (hadNul) {
        const cap = idxEv.truncated || split.truncated || exp.truncated;
        nulMsg(f.path, `${f.path} 索引副本`, `index copy of ${f.path} `, cap);
      }
      const seen = new Set(f.added.map((l) => `${l.no}:${l.text}`));
      for (const l of exp.lines) {
        if (f.added.length >= MAX_EVIDENCE_LINES) break;
        const key = `${l.no}:${l.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        f.added.push({ no: l.no, text: l.text });
      }
    };
    if (!f.binary) {
      const addExp = expandNulLines(f.added);
      const remExp = expandNulLines(f.removed);
      if (addExp.hadNul || remExp.hadNul) {
        f.added = addExp.lines;
        f.removed = remExp.lines;
        nulMsg(f.path, `${f.path} `, `${f.path} `, addExp.truncated || remExp.truncated);
      }
      auditIndex(f.added.length, addExp.hadNul || remExp.hadNul);
      continue;
    }
    if (f.status === 'deleted') {
      const oldEv = readOldEvidenceBytes(repoRoot, oldPath, spec);
      if (oldEv === null) {
        unmeasurable(f.path, `取不到字节，内容不可判：${f.path} 未能取到待审字节，本次未读到它的内容，不得记为已覆盖且通过`, `unmeasurable: no bytes of ${f.path} could be read for the audited state; its content was not audited and must not be reported as covered-and-passed`);
        continue;
      }
      f.removed = auditSide(f.path, isBinaryAttr(repoRoot, oldPath), oldEv, MAX_EVIDENCE_LINES).lines;
      continue;
    }
    const ev = spec.mode === 'head' ? (readWorktreeBytes(join(repoRoot, f.path)) ?? gitShow(repoRoot, '', f.path)) : readEvidenceBytes(repoRoot, f.path, spec);
    if (ev === null) {
      // 超体积纯文本（合成头可辨）不算 -diff 伪装：无字节可读即按「体积不可判」点名，不发 write-hidden-evidence
      unmeasurable(f.path,
        f.oversized ? `超体积纯文本，内容不可判：${f.path} 超过 256 KiB 未进 diff 正文，本次未取到字节，不得记为已覆盖且通过` : `取不到字节，内容不可判：${f.path} 未能取到待审字节，本次未读到它的内容，不得记为已覆盖且通过`,
        f.oversized ? `unmeasurable: oversized text ${f.path} (>256 KiB) is not in the diff body and no bytes could be read; must not be reported as covered-and-passed` : `unmeasurable: no bytes of ${f.path} could be read for the audited state; its content was not audited and must not be reported as covered-and-passed`);
      continue;
    }
    const binAttr = isBinaryAttr(repoRoot, f.path) || (oldPath !== f.path && isBinaryAttr(repoRoot, oldPath));
    const mainRes = auditSide(f.path, binAttr, ev, MAX_EVIDENCE_LINES);
    f.added = mainRes.lines;
    if (f.status === 'modified' || f.status === 'renamed') {
      const oldEv = readOldEvidenceBytes(repoRoot, oldPath, spec);
      if (oldEv !== null) {
        const oldSplit = splitBufLines(oldEv.buf, oldEv.buf.indexOf(0) !== -1, MAX_EVIDENCE_LINES);
        const newSet = new Set(mainRes.lines.map((l) => stripCr(l.text)));
        f.removed = oldSplit.lines.filter((l) => !newSet.has(stripCr(l.text)));
      }
    }
    auditIndex(f.added.length, mainRes.unmeas, mainRes.hid);
  }
  return extras;
}

/** 超长行护栏：规则匹配器对 >MAX_REGEX_INPUT 字符的候选串免判（按不命中兜底）→ 该文件内容不可判，按既有 unmeasurable 家族记 fail，不得计入已覆盖通过 */
function inspectOverlongLines(files: AuditFile[]): SurfaceFinding[] {
  const extras: SurfaceFinding[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const hits: Array<{ no: number; text: string; side: 'added' | 'removed' }> = [];
    for (const l of f.added) if (l.text.length > MAX_REGEX_INPUT) hits.push({ no: l.no, text: l.text, side: 'added' });
    for (const l of f.removed) if (l.text.length > MAX_REGEX_INPUT) hits.push({ no: l.no, text: l.text, side: 'removed' });
    if (hits.length === 0 || seen.has(f.path)) continue;
    seen.add(f.path);
    const first = hits[0];
    const sides = [...new Set(hits.map((h) => (h.side === 'added' ? '新增' : '删除')))].join('、');
    extras.push(failFinding('write', 'write-unmeasurable-overlong', f.path,
      `超长行，内容不可判：${f.path} 第 ${first.no} 行（${sides}）超过 ${MAX_REGEX_INPUT} 字符，规则匹配器对该行免判（按不命中兜底），本次未能证明它不含违规内容，不得记为已覆盖且通过`,
      `unmeasurable: ${f.path} line ${first.no} (${first.side === 'added' ? 'added' : 'removed'}) exceeds ${MAX_REGEX_INPUT} chars; the rule matcher exempts this line (falls back to no-hit), so its content could not be audited and must not be reported as covered-and-passed`,
      { line: first.no }));
  }
  return extras;
}

/** 取不到内容的未跟踪路径（chmod 000 / 不可读目录 / 竞态消失）→ 点名 fail，不得静默跳过 / unreadable untracked paths */
function unreadableFindings(paths: string[]): SurfaceFinding[] {
  return [...new Set(paths)].map((p) => failFinding('read', 'read-unreadable-file', p,
    `读不到内容，不可判：${p} 在本次审计中取不到任何字节（权限不足 / 目录不可读 / 竞态消失），不得当作「没有这个文件」放行`,
    `unreadable: no byte of ${p} could be read in this audit (permission denied / unreadable directory / vanished); it must not be treated as absent and passed`));
}

/** 定位串 path[:line] / location string */
const loc = (subject: string, line?: number): string => (line === undefined ? subject : `${subject}:${line}`);

/** 运行错误 → 单行 stderr / one-line error text */
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `k=v` 计数器事实 / one `key=value` counter fact */
function parseCounter(raw: string): [string, number] {
  const i = raw.indexOf('=');
  const k = i === -1 ? '' : raw.slice(0, i).trim();
  const v = i === -1 ? '' : raw.slice(i + 1).trim();
  if (k === '' || !/^\d+$/u.test(v)) throw new Error(`--counter 需要 k=非负整数 形式：${raw}`);
  return [k, Number(v)];
}
/** `kind:path` 触发器安装事实 / one trigger install fact */
function parseTrigger(raw: string): { kind: string; path: string } {
  const i = raw.indexOf(':');
  const kind = i === -1 ? '' : raw.slice(0, i).trim();
  const path = i === -1 ? '' : raw.slice(i + 1).trim();
  if (kind === '' || path === '') throw new Error(`--trigger 需要 kind:path 形式：${raw}`);
  return { kind, path };
}
/** 单值旗里的逗号分隔清单（空串即空数组）/ comma-separated list from one flag */
const csv = (raw: string | undefined): string[] | undefined =>
  raw === undefined ? undefined : raw.split(',').map((x) => x.trim()).filter((x) => x !== '');

/**
 * 组装本次喂给各面的事实。diff 只覆盖「文件」维度；命令 / 网络 / 工具 / 读取 / 节奏 / 审批 / 身份 / 任务 / 委派 / 触发这些维度必须由旗标显式喂入，否则对应面永远「未被触达」/ Assemble the facts; the diff only covers
 * the file dimension.
 */
function buildInput(a: Args, parsed: ReturnType<typeof parseDiff>): AuditInput {
  const tools = list(a, 'tool');
  const counters = list(a, 'counter');
  const triggers = list(a, 'trigger');
  const input: AuditInput = {
    files: parsed.files.flatMap(toAuditFile),
    writes: [...new Set([...changedPaths(parsed), ...list(a, 'write')])],
  };
  const reads = list(a, 'read');
  if (reads.length > 0) input.reads = reads;
  // tool 事实在契约里是单值：重复给出时取最后一次，多次调用请分次 check
  if (tools.length > 0) input.tool = { name: tools[tools.length - 1] as string };
  /** 有值才写回：未给即「该维度未被触达」/ assign only when the fact was actually fed */
  const put = <K extends keyof AuditInput>(k: K, v: AuditInput[K] | undefined): void => {
    if (v !== undefined) input[k] = v;
  };
  put('command', str(a, 'command'));
  put('host', str(a, 'host'));
  put('mode', str(a, 'mode'));
  put('taskId', str(a, 'task'));
  put('actor', str(a, 'actor'));
  put('parentAllows', csv(str(a, 'parent-allows')));
  put('childAllows', csv(str(a, 'child-allows')));
  put('depth', num(a, 'depth'));
  put('text', str(a, 'emit-text'));
  if (counters.length > 0) {
    const acc: Record<string, number> = {};
    for (const raw of counters) { const [k, v] = parseCounter(raw); acc[k] = v; }
    input.counters = acc;
  }
  if (triggers.length > 0) input.triggerInstalls = triggers.map(parseTrigger);
  // --memory-key 只喂记忆面（键域判），不并入 input.reads：读取面只判显式 --read 事实
  const memoryKeys = list(a, 'memory-key');
  if (memoryKeys.length > 0) input.memoryKeys = memoryKeys;
  return input;
}

/** JSON 核对用：只列真正喂进去的键（未给 = 该维度未被触达）/ echo only the facts actually fed */
function echoOf(input: AuditInput): Record<string, unknown> {
  const src = input as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { files: input.files?.length ?? 0, writes: input.writes ?? [] };
  for (const k of ['reads', 'memoryKeys', 'tool', 'command', 'host', 'mode', 'text', 'counters', 'taskId', 'actor', 'parentAllows', 'childAllows', 'depth', 'triggerInstalls']) {
    if (src[k] !== undefined) out[k] = src[k];
  }
  return out;
}
/** `seal check` / the check command */
export function cmdCheck(argv: string[], io: CmdIO): number {
  const a = parseArgs(argv, CHECK_SPEC);
  const cwd = str(a, 'cwd') ?? io.cwd;
  assertCwd(cwd); // --cwd 先自证存在且是目录：不存在时让 git 去 ENOENT 会把归因错装到 git 头上
  const json = has(a, 'json');
  const quiet = has(a, 'quiet');
  try {
    // `-` 位置参数等价 `--diff -`（stdin）/ positional `-` means stdin diff
    if (str(a, 'diff') !== undefined && a.positionals.includes('-')) throw new Error('位置参数 -（stdin）不能与 --diff 同时使用');
    const diff = str(a, 'diff') ?? (a.positionals.includes('-') ? '-' : undefined);
    const spec = parseDiffSpec({ diff, staged: has(a, 'staged'), diffFile: str(a, 'diff-file') });
    // 需要从 git 取 diff 时先自证在仓内：否则 git 原生 "Not a git repository" usage 会冒充 diff 读取失败。
    // file / stdin 模式不经 git，不做此自证；range/staged/head/worktree 都得有 git 上下文。
    if (spec.mode !== 'file' && spec.mode !== 'stdin') {
      try { execFileSync('git', ['rev-parse', '--git-dir'], { cwd, stdio: 'pipe' }); }
      catch { throw new Error(`不在 git 仓库内：${cwd}（check 的 ${spec.mode} diff 需要 git 上下文，或改用 --diff-file / stdin）`); }
    }
    const unreadable: string[] = [];
    const repoRoot = spec.mode === 'file' || spec.mode === 'stdin' ? cwd : resolveRepoRoot(cwd);
    // 未跟踪段只排除账本与锁文件本身（防记录面 A2 命中自身留痕而永久拦死）；`.seal/` 下其余文件一律进审计。
    // 排除按路径形态匹配：任意深度 `.seal/trail.jsonl` / `.lock` 都排——子目录 --record 写出的账本回仓根 check 也不自审自锁。
    const text = readDiffText(spec, { cwd: repoRoot, stdin: io.stdin, unreadable, excludeMatch: isLedgerRelPath });
    const parsed = parseDiff(text);
    const policyFile = str(a, 'policy') ?? (existsSync(join(cwd, 'seal.policy.json')) ? join(cwd, 'seal.policy.json') : undefined);
    const pol = loadPolicy(policyFile);
    for (const e of pol.errors) io.stderr(`[seal] 策略告警：${e}\n`);
    if (pol.fatal.length > 0) {
      throw new Error(`策略声明失效（${policyFile}）：${pol.fatal.join('；')}——修正后重跑；只告警不拒的是未知字段类`);
    }

    const rulesDir = str(a, 'rules') ?? join(packageRoot(), 'data/rules');
    const loaded = loadRulesFromDir(rulesDir);
    if (loaded.errors.length > 0) {
      throw new Error(`规则装载失败（${rulesDir}）：${loaded.errors.map((e) => `${e.file} ${e.field} ${e.message}`).join('；')}`);
    }
    const guard = guardRules(loaded.rules.map((r) => r.id), packageRoot());
    if (!guard.ok) throw new Error(guardMessage(rulesDir, loaded.rules.length, guard));
    const sc = selfCheck(loaded.rules);
    if (sc.failed > 0 || sc.rows.length === 0) {
      const first = sc.rows.find((r) => !r.ok);
      throw new Error(`规则自检失败（${rulesDir}）：样例 ${sc.rows.length} 条 · 失败 ${sc.failed} 条${first === undefined ? '（无可校验样例）' : `，首条 ${first.id} ${first.kind}「${first.sample.slice(0, 40)}」→ ${first.detail}`}——规则目录的 match 被掏空或改写时 check 必须拒跑，不只靠 doctor`);
    }
    const ruleset = loadRulesetFile(join(packageRoot(), 'data/ruleset.default.json'), loaded.rules);
    const manifestFile = str(a, 'manifest');
    let manifest: ToolsManifest | null;
    if (manifestFile === undefined) {
      const resolved = resolveToolsManifest(cwd, pol.policy.tool.manifestFile);
      for (const e of resolved.errors) io.stderr(`[seal] 清单告警：${e}\n`);
      manifest = resolved.manifest;
    } else {
      const got = loadToolsManifest(manifestFile);
      if (got.manifest === null) throw new Error(`清单装载失败（${manifestFile}）：${got.errors.join('；')}`);
      manifest = got.manifest;
    }

    const input = buildInput(a, parsed);
    const binaryExtras = inspectBinaryFiles(input.files ?? [], repoRoot, spec);
    const binaryPaths = new Set(binaryExtras.map((f) => f.subject));
    const overlongExtras = inspectOverlongLines(input.files ?? []).filter((f) => !binaryPaths.has(f.subject));
    const res = runAll(input, { policy: pol.policy, ruleset, manifest, cwd });
    for (const f of [...binaryExtras, ...overlongExtras, ...unreadableFindings(unreadable)]) {
      res.findings.push(f);
      res.records.push(recordFrom(f, input));
    }
    const blocked = res.findings.some((f) => f.verdict === 'fail');
    const uncovered = res.covered.length === 0;
    const rc = blocked || uncovered ? 2 : 0;

    const added = (input.files ?? []).reduce((n, f) => n + f.added.length, 0);
    const removed = (input.files ?? []).reduce((n, f) => n + f.removed.length, 0);
    const fail = res.findings.filter((f) => f.verdict === 'fail').length;
    const warn = res.findings.filter((f) => f.verdict === 'warn').length;

    let recorded = 0;
    let sealNote = '';
    const bodies = res.records.filter((_, i) => res.findings[i]?.verdict !== 'pass');
    if (has(a, 'record') && bodies.length > 0) {
      const { ctx, source } = keyContext(io.env, cwd, io.stderr);
      if (source === 'none') io.stderr(`${NO_KEY_WARNING}\n`);
      const tp = trailPath(cwd);
      // 账本已封存（无写位）：先于 ensureTrail 拒记账并明示，rc=2——不建目录不改权限；静默解除只读或静默丢记都是洗证据
      if (trailSealed(tp)) {
        sealNote = `账本已封存（${tp} 无写位），拒绝记账：本次判定未入链；要继续留痕请自行 chmod u+w`;
        io.stderr(`[seal] ${sealNote}\n`);
      } else {
        ensureTrail(cwd); // 锁文件要落在 .seal/ 内，目录必须先存在
        for (const body of bodies) appendChained(tp, body, ctx);
        recorded = bodies.length;
      }
    }
    // 封存拒记属「有结论的否定」：审计结论照出，但 rc 不得低于 2
    const finalRc = sealNote === '' ? rc : Math.max(rc, 2);

    if (json) {
      io.stdout(`${jsonLine({
        ok: finalRc === 0,
        rc: finalRc,
        diff: { files: parsed.files.length, added, removed },
        input: echoOf(input),
        findings: res.findings,
        declares: res.declares,
        ran: res.ran,
        covered: res.covered,
        ...(sealNote === '' ? {} : { trailRecorded: false, trailNote: sealNote }),
      })}\n`);
      return finalRc;
    }

    const color = colorOn(io.env);
    if (!quiet) {
      const rows = res.findings
        .filter((f) => f.verdict !== 'pass')
        .map((f) => [loc(f.subject, f.line), f.ruleId ?? '-', f.verdict, f.message.zh]);
      if (rows.length > 0) io.stdout(`${table(rows)}\n`);
    }
    const verdict = uncovered ? paint(color, 'yellow', '未覆盖')
      : blocked ? paint(color, 'red', '拦截')
        : paint(color, 'green', '通过');
    const tail = has(a, 'record') ? ` · 留痕 ${recorded} 条${sealNote === '' ? '' : '（账本已封存，拒记）'}` : '';
    io.stdout(`${verdict} · 文件 ${parsed.files.length}（+${added}/-${removed}）· fail ${fail} · warn ${warn} · 覆盖 ${res.covered.length}/${res.ran.length}${tail}\n`);
    return finalRc;
  } catch (e) {
    io.stderr(`[seal] check 运行错误：${why(e)}\n`);
    return 1;
  }
}

export const CHECK_SPEC: ArgSpec = {
  bool: ['staged', 'json', 'record', 'quiet'],
  value: ['diff', 'diff-file', 'cwd', 'policy', 'rules', 'command', 'host', 'mode', 'task', 'actor', 'manifest', 'parent-allows', 'child-allows', 'depth', 'emit-text'],
  multi: ['read', 'write', 'tool', 'counter', 'trigger', 'memory-key'],
  once: ['command'], allowDashPositional: true,
};
