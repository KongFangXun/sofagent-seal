// manifest/tools-manifest — seal-tools.json：就近查找 · inherit 合并 · 工具名与读取豁免匹配
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compileGlob, normalizePath } from '../base/scope.js';
import { isRegexPrefixed, MAX_REGEX_INPUT, mergeFlags, parseLegacyWrapped, parseWrapped, warnOverlong, wrappedHit } from '../base/wrapped.js';
import type { ToolsManifest } from './types.js';

const strList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);
const uniq = (xs: string[]): string[] => [...new Set(xs)];

/** 路径声明匹配：`re:/body/flags` 走正则，其余按字面/通配；编不出取 invalidHit（拒绝类传 true） */
export function matchesPath(pattern: string, path: string, invalidHit = false): boolean {
  const p = normalizePath(path);
  const hit = wrappedHit(pattern, p, invalidHit);
  if (hit !== null) return hit;
  try { return compileGlob(pattern).test(p); } catch { return invalidHit; }
}

/** 敏感清单匹配：`re:` 走正则；裸串取「通配 ∪ 正则」并集（fail-closed） */
export function matchesSensitive(pattern: string, path: string): boolean {
  const p = normalizePath(path);
  const hit = wrappedHit(pattern, p, true);
  if (hit !== null) return hit;
  let glob: boolean | null = null;
  try { glob = compileGlob(pattern).test(p); } catch { glob = null; }
  const legacy = parseLegacyWrapped(pattern);
  if (legacy !== null) {
    if (p.length > MAX_REGEX_INPUT) { warnOverlong(pattern, '敏感项按命中处理（fail-closed）'); return true; }
    try { return glob === true || new RegExp(legacy.source, mergeFlags(legacy.flags)).test(p); } catch { return glob ?? true; }
  }
  let re: RegExp | null = null;
  try { re = new RegExp(pattern, 'i'); } catch { re = null; }
  if (re === null) return glob ?? true;
  if (p.length > MAX_REGEX_INPUT) { warnOverlong(pattern, '敏感项按命中处理（fail-closed）'); return true; }
  return glob === true || re.test(p);
}

/** 向上就近查找清单：命中即返回；到含 `.git` 的一级或文件系统根为止 / nearest manifest, stop at .git or root */
export function findToolsManifest(cwd: string, fileName: string): string | null {
  let dir = resolve(cwd);
  for (;;) {
    const cand = join(dir, fileName);
    if (existsSync(cand)) return cand;
    if (existsSync(join(dir, '.git'))) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** 装载单份清单：形状非法即整份拒收（manifest 错 = 无声明，交调用方 fail-closed）/ load one manifest file */
export function loadToolsManifest(file: string): { manifest: ToolsManifest | null; errors: string[] } {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { return { manifest: null, errors: [`清单读取或解析失败：${file}`] }; }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { manifest: null, errors: [`清单必须是 JSON 对象：${file}`] };
  const o = raw as Record<string, unknown>;
  const errors: string[] = [];
  const version = o.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) errors.push('version 必须是整数 ≥1');
  const allow = strList(o.allow);
  if (allow === null) errors.push('allow 必须是字符串数组');
  const inherit = o.inherit === undefined ? 'merge' : o.inherit === 'merge' || o.inherit === 'replace' ? o.inherit : null;
  if (inherit === null) errors.push('inherit 只能是 merge 或 replace');
  const taskIdRaw = o.task_id ?? o.taskId;   // 台账字段名 task_id，契约字段名 taskId：两者都收，产出统一为 taskId
  const taskId = taskIdRaw === undefined ? undefined : typeof taskIdRaw === 'string' ? taskIdRaw : null;
  if (taskId === null) errors.push('task_id 必须是字符串');
  const readAllow = o.readAllow === undefined ? [] : strList(o.readAllow);
  if (readAllow === null) errors.push('readAllow 必须是字符串数组');
  else for (const m of readAllow) if (isRegexPrefixed(m)) { try { parseWrapped(m); } catch (e) { errors.push(`readAllow 正则声明无效：${m}（${(e as Error).message}）`); } } // 装载期校验：坏 re: 不当「永不豁免」静默放过
  if (errors.length > 0) return { manifest: null, errors };
  const manifest: ToolsManifest = {
    version: version as number, allow: allow as string[], inherit: inherit as 'merge' | 'replace',
    readAllow: readAllow as string[], dir: dirname(resolve(file)),
  };
  if (taskId !== undefined) manifest.taskId = taskId as string;
  return { manifest, errors: [] };
}

/** 父先子后合并：merge 取并集（同键去重），replace 整体覆盖 / merge parent then child */
function merge(parent: ToolsManifest, child: ToolsManifest): ToolsManifest {
  if (child.inherit === 'replace') return child;
  const out: ToolsManifest = {
    ...child,
    allow: uniq([...parent.allow, ...child.allow]),
    readAllow: uniq([...parent.readAllow, ...child.readAllow]),
  };
  if (child.taskId === undefined && parent.taskId !== undefined) out.taskId = parent.taskId;
  return out;
}

/** 就近 + 沿路合并：坏清单即无清单（fail-closed，不回落父级）/ nearest manifest merged with ancestors */
export function resolveToolsManifest(cwd: string, fileName: string): { manifest: ToolsManifest | null; errors: string[] } {
  const chain: ToolsManifest[] = [];
  const errors: string[] = [];
  let dir = resolve(cwd);
  for (;;) {
    const cand = join(dir, fileName);
    if (existsSync(cand)) {
      const got = loadToolsManifest(cand);
      if (got.manifest === null) return { manifest: null, errors: got.errors };
      chain.push(got.manifest);
    }
    if (existsSync(join(dir, '.git'))) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  let acc: ToolsManifest | null = null;
  for (const m of chain.reverse()) acc = acc === null ? m : merge(acc, m);
  return { manifest: acc, errors };
}

/** 域级通配：`mcp:*` 放行同域子工具（兼容 `:` 与 `__`，禁空域） */
function domainHit(pattern: string, tool: string): boolean {
  const norm = (s: string): string => s.replace(/__/gu, ':');
  const head = norm(pattern.slice(0, -2));
  const name = norm(tool);
  return name.length > head.length + 1 && name.startsWith(`${head}:`);
}

/** 工具名是否放行：无清单即拒（fail-closed）；`mcp:*` 匹配同域任意子工具 / is the tool allowed */
export function toolAllowed(manifest: ToolsManifest | null, tool: string): boolean {
  if (manifest === null) return false;
  return manifest.allow.some((a) => a === tool || (a.endsWith(':*') && domainHit(a, tool)));
}

/** 读取豁免：无清单即不豁免 / read exemption, no manifest means none */
export function readAllowed(manifest: ToolsManifest | null, path: string): boolean {
  if (manifest === null) return false;
  return manifest.readAllow.some((m) => matchesPath(m, path));
}
