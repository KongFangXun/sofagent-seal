// dist-hash — 发行包指纹：按 package.json 的 files 白名单取件 / distribution fingerprint over the package whitelist
// 为什么按白名单：装机后的「这个包是不是我发的那份」只能由随包清单回答，扫全仓会把 test/docs 也算进信任面。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

const norm = (p: string): string => p.split(sep).join('/');

/** package.json → files 白名单；缺省回落 dist（最小可发布面）/ whitelist from package.json */
function whitelist(root: string): string[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const files = (raw as { files?: unknown }).files;
    if (Array.isArray(files) && files.every((x) => typeof x === 'string') && files.length > 0) return files as string[];
  } catch {
    // 读不到清单就用最小面：指纹宁可只覆盖 dist，也不能静默返回空指纹
  }
  return ['dist'];
}

/** 白名单条目 → 文件相对路径（目录递归展开，不存在则跳过）/ expand entries into relative files */
function expand(root: string, entry: string, out: string[]): void {
  const full = join(root, entry);
  let st;
  try { st = statSync(full); } catch { return; }
  if (st.isFile()) { out.push(norm(entry)); return; }
  if (!st.isDirectory()) return;
  let ents;
  try { ents = readdirSync(full, { withFileTypes: true }); } catch { return; }
  for (const e of ents) expand(root, join(entry, e.name), out);
}

/** 发行包指纹 / distribution fingerprint */
export function distHash(root: string, files?: string[]): { hash: string; files: number; bytes: number } {
  const rels: string[] = [];
  for (const entry of files ?? whitelist(root)) expand(root, entry, rels);
  const h = createHash('sha256');
  let count = 0;
  let bytes = 0;
  for (const rel of [...new Set(rels)].sort()) {
    let body: Buffer;
    try { body = readFileSync(join(root, rel)); } catch { continue; }
    h.update(`${rel}\u0000${body.length}\u0000`);
    h.update(body);
    h.update('\n');
    count += 1;
    bytes += body.length;
  }
  return { hash: h.digest('hex').slice(0, 32), files: count, bytes };
}
