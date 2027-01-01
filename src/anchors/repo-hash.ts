// repo-hash — 仓库指纹：git 优先，退化为目录遍历 / repository fingerprint: git first, dir walk fallback
// 指纹 = 排序后的「相对路径 + 内容 hash」串联；只读不写，同一内容必得同一值。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileGlob } from '../base/scope.js';

/** 目录遍历永不进入的目录（.seal 是账本，不是仓库内容）/ never walked */
const SKIP = new Set(['.git', 'node_modules', '.seal']);
/** git 侧同样剔除的账本目录 / ledger dir excluded from git listing too */
const LEDGER_PREFIX = '.seal/';
const MAX_BUFFER = 64 * 1024 * 1024;

const sha256 = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');

/** 排除声明：通配（可编译失败即不排除，交给调用方的显式列表）/ glob exclusion */
function excluded(rel: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    try { return compileGlob(p).test(rel); } catch { return false; }
  });
}

/** 相对路径集合 → 指纹；读不到的文件按「不存在」跳过 / hash a sorted relative path set */
function hashFiles(root: string, rels: string[]): { hash: string; files: number } {
  const h = createHash('sha256');
  let files = 0;
  for (const rel of [...rels].sort()) {
    let body: Buffer;
    try { body = readFileSync(join(root, rel)); } catch { continue; }
    h.update(`${rel}\u0000${sha256(body)}\n`);
    files += 1;
  }
  return { hash: h.digest('hex').slice(0, 32), files };
}

/** git 清单：已跟踪 + 未忽略的新增文件；git 不可用返回 null / git listing or null */
function gitFiles(root: string, exclude: string[]): string[] | null {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root, encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out.split('\u0000').filter((p) => p !== '' && !p.startsWith(LEDGER_PREFIX) && !excluded(p, exclude));
  } catch {
    return null;
  }
}

/** 目录遍历（递归，跳过 SKIP 与排除声明）/ recursive walk */
function walk(root: string, rel: string, exclude: string[], out: string[]): void {
  let ents: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  try {
    ents = readdirSync(join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const child = rel === '' ? e.name : `${rel}/${e.name}`;
    if (SKIP.has(e.name) || excluded(child, exclude)) continue;
    if (e.isDirectory()) walk(root, child, exclude, out);
    else if (e.isFile()) out.push(child);
  }
}

/** 仓库指纹 / repository fingerprint */
export function repoHash(cwd: string, opts: { exclude?: string[] } = {}): { hash: string; files: number; kind: 'git' | 'dir' } {
  const exclude = opts.exclude ?? [];
  const viaGit = gitFiles(cwd, exclude);
  if (viaGit !== null) return { ...hashFiles(cwd, viaGit), kind: 'git' };
  const files: string[] = [];
  walk(cwd, '', exclude, files);
  return { ...hashFiles(cwd, files), kind: 'dir' };
}
