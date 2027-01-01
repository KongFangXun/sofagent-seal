// diff-ref — `--diff` 规格 → git 参数 → 文本（缺省 `head` 含未跟踪文件，空仓退化为 cached+worktree；--staged/range/file/stdin 不追加未跟踪）

import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type DiffMode = 'head' | 'worktree' | 'staged' | 'range' | 'file' | 'stdin';

export interface DiffSpec {
  mode: DiffMode;
  range?: string;
  file?: string;
}

/** ref 白名单：首字符禁 `-`——否则 `--diff --output=x` 会以 flag 形态直达 git 参数位；`_ @ { } +` 供 `refs/heads/{a,b}` / `@{u}` / `pkg@1.0` 等 ref 名 */
const RANGE_RE = /^[A-Za-z0-9~^./_@{}+][A-Za-z0-9~^.\-/_@{}+]*$/u;

/** 阻断 textconv / diff.external 改写 diff 文本 */
const AUDIT_FLAGS = ['--no-ext-diff', '--no-textconv'] as const;

/** `--diff` / `--staged` / `--diff-file` 三参数 → 唯一规格（缺省 `head`） */
export function parseDiffSpec(input: { diff?: string; staged?: boolean; diffFile?: string }): DiffSpec {
  const hasDiff = input.diff !== undefined;
  if (input.diff === '') throw new Error('--diff 取值不能为空');
  if (input.staged && (hasDiff || input.diffFile)) throw new Error('--staged 不能与 --diff / --diff-file 同时使用');
  if (input.diffFile && hasDiff) throw new Error('--diff-file 不能与 --diff 同时使用');
  if (input.diffFile) return input.diffFile === '-' ? { mode: 'stdin' } : { mode: 'file', file: input.diffFile };
  if (input.staged) return { mode: 'staged' };
  if (input.diff === '-') return { mode: 'stdin' };
  if (hasDiff) {
    const range = input.diff as string;
    if (!RANGE_RE.test(range)) {
      throw new Error(`--diff 取值 "${range}" 非法：只允许 [A-Za-z0-9~^.\-/_@{}] 且不得以 - 开头（提示：用 git ref，如 HEAD~1..HEAD）`);
    }
    return { mode: 'range', range };
  }
  return { mode: 'head' };
}

/** 规格 → git 参数（纯函数，便于逐形态断言）/ spec → git diff args (pure) */
export function buildGitDiffArgs(spec: DiffSpec): string[] {
  if (spec.mode === 'head') return ['diff', ...AUDIT_FLAGS, 'HEAD'];
  if (spec.mode === 'worktree') return ['diff', ...AUDIT_FLAGS];
  if (spec.mode === 'staged') return ['diff', '--cached', ...AUDIT_FLAGS];
  if (spec.mode === 'range') return ['diff', ...AUDIT_FLAGS, spec.range as string];
  return []; // file / stdin 不经 git
}

interface ReadOpts {
  cwd?: string;
  gitBin?: string;
  stdin?: string;
  /** 出参：本次取不到内容的未跟踪路径（权限 / 竞态消失 / 目录不可读）。调用方必须据此出 finding，不得当「没这个文件」 */
  unreadable?: string[];
  /** 不进审计的未跟踪路径（仓根相对；调用方传账本与锁文件本身——其余 `.seal/*` 一律审，不得整目录排除） */
  exclude?: readonly string[];
  /** 路径谓词排除：跨目录账本/锁等按形态匹配的留痕件（与 exclude 精确集取并集） */
  excludeMatch?: (rel: string) => boolean;
}

/** 空仓 / 无 HEAD 的 git 报错特征：`git diff HEAD` 此时无参照，需退化读取 */
const NO_HEAD_RE = /unknown revision|ambiguous argument|does not have any commits/u;

function runGit(args: string[], opts: ReadOpts): string {
  return execFileSync(opts.gitBin ?? 'git', args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024, // 大仓 diff 上限兜底：超限宁可抛错，也不静默截断内容
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function isNoHead(err: unknown): boolean {
  const e = err as { message?: string; stderr?: unknown };
  const stderr = Buffer.isBuffer(e?.stderr) ? e.stderr.toString('utf8') : String(e?.stderr ?? '');
  return NO_HEAD_RE.test(`${e?.message ?? ''}\n${stderr}`);
}

/** head 空仓兜底：暂存段 + 工作区段拼接（两段同形 diff，下游解析口径不变） */
function readHeadFallback(opts: ReadOpts): string {
  const parts = [runGit(buildGitDiffArgs({ mode: 'staged' }), opts), runGit(buildGitDiffArgs({ mode: 'worktree' }), opts)];
  return parts.filter((part) => part !== '').join('\n');
}

/** 单文件超此字节数、含 NUL 或非有效 UTF-8 即按二进制合成头 */
const MAX_TEXT_BYTES = 256 * 1024;
/** 超体积纯文本合成头的标记行——与 diff-parser.ts 的 OVERSIZED_MARK 逐字同值（本件零运行时 import：测试直跑 .ts 不重映射 .js） */
const OVERSIZED_HEAD = '# seal: oversized-text';

/** 严格 UTF-8 校验：完整字节串可无损解码返 true，否则 false */
export function isValidUtf8(buf: Buffer): boolean {
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return true; } catch { return false; }
}

/** 文本正文 → `new file` 形态的 unified diff 段（末尾换行不算一行） */
function textAsNewFileDiff(file: string, buf: Buffer): string {
  const lines = buf.toString('utf8').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const body = lines.map((line) => `+${line}`).join('\n');
  const hunk = `@@ -0,0 +1,${lines.length} @@\n${lines.length > 0 ? `${body}\n` : ''}`;
  return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n${hunk}`;
}

/** 未跟踪文件合成 unified diff；不可读文件/目录入 `unreadable` 出参（fail-closed）；`exclude` 只该收账本与锁文件本身 */
export function readUntrackedDiff(cwd: string, unreadable: string[] = [], exclude: readonly string[] = [], excludeMatch?: (rel: string) => boolean): string {
  const listed = spawnSync('git', ['ls-files', '-o', '--exclude-standard', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (listed.status !== 0) {
    throw new Error(`读取未跟踪文件清单失败（git ls-files -o）：${String(listed.stderr ?? '').trim() || `退出码 ${listed.status}`}`);
  }
  for (const m of String(listed.stderr ?? '').matchAll(/could not open directory '([^']+)'/gu)) {
    unreadable.push((m[1] as string).replace(/\/$/u, ''));
  }
  const skip = new Set(exclude);
  const isExcluded = (p: string): boolean => skip.has(p) || (excludeMatch !== undefined && excludeMatch(p));
  const paths = String(listed.stdout ?? '').split('\0')
    .filter((p) => p !== '' && !isExcluded(p))
    .sort();
  const chunks: string[] = [];
  for (const file of paths) {
    let buf: Buffer;
    try {
      // 未跟踪软链按 git mode 120000 语义只读链接目标路径串，绝不解引用目标（防 /dev/zero 挂死、目录 EISDIR 误判、仓外内容泄入）
      buf = lstatSync(join(cwd, file)).isSymbolicLink() ? Buffer.from(readlinkSync(join(cwd, file)), 'utf8') : readFileSync(join(cwd, file));
    } catch {
      unreadable.push(file);
      continue;
    }
    const oversized = buf.length > MAX_TEXT_BYTES;
    const binary = oversized || buf.indexOf(0) !== -1 || !isValidUtf8(buf);
    chunks.push(binary ? `diff --git a/${file} b/${file}\nnew file mode 100644\nBinary files a/${file} and b/${file} differ\n${oversized ? `${OVERSIZED_HEAD}\n` : ''}` : textAsNewFileDiff(file, buf));
  }
  return chunks.join('');
}

/** 在 git 正文后追加未跟踪段（两段都是「标准 diff 文本」，直接拼接即可被同一解析器识别） */
function withUntracked(text: string, cwd: string, opts: ReadOpts): string {
  const extra = readUntrackedDiff(cwd, opts.unreadable, opts.exclude, opts.excludeMatch);
  if (extra === '') return text;
  if (text === '') return extra;
  return text.endsWith('\n') ? `${text}${extra}` : `${text}\n${extra}`;
}

/** 解析后是否为 /dev 下的已打开描述符别名 / 设备（/dev/stdin、/dev/fd/N、/dev/null、/dev/tty）：
 *  这类节点经 fd 0/已打开句柄读，不在此 open(2)，保持既有口径放行（spawn 管道在 macOS fstat 上可能报 socket，不得据此判死）。 */
function isDevFdAlias(file: string): boolean {
  let resolved = file;
  try { resolved = realpathSync(file); } catch { return false; }
  return resolved.startsWith('/dev/');
}

/** file 模式读口：磁盘 FIFO / socket 等「打开即阻塞」的非常规件在任何读口之前 fail-closed（不挂起进程）。
 *  - 目录保持既有 EISDIR 收口（readFileSync 直接抛错）；/dev/stdin、/dev/null 等字符设备 / fd 别名按既有口径放行；
 *  - 软链：跟随操作人提供的路径（与策略 / 清单 / 规则等其余读口一致），不把正常软链 diff 判死；
 *    跟随目标若是目录 / socket / 磁盘 FIFO，仍 fail-closed；悬空链接 statSync 抛 ENOENT → 上抛。 */
function readDiffFile(file: string): string {
  if (isDevFdAlias(file)) return readFileSync(file, 'utf8');
  let lst: ReturnType<typeof lstatSync>;
  try { lst = lstatSync(file); }
  catch (e) { throw new Error(`读取 diff 文件失败（${file}）：${(e as Error).message}`); }
  if (lst.isFIFO() || lst.isSocket()) {
    throw new Error(`--diff-file 是 FIFO / socket 等打开即阻塞的非常规文件（${file}）：拒绝按空 diff 放行（fail-closed，未打开读口，不阻塞）`);
  }
  if (lst.isSymbolicLink()) {
    let st: ReturnType<typeof statSync>;
    try { st = statSync(file); }
    catch (e) { throw new Error(`--diff-file 软链目标不存在（悬空链接，${file}）：拒绝按空 diff 放行（fail-closed）`); }
    if (st.isFIFO() || st.isSocket() || st.isDirectory()) {
      throw new Error(`--diff-file 软链指向非常规文件（${file}，目录/FIFO/socket）：拒绝按空 diff 放行（fail-closed）`);
    }
  }
  return readFileSync(file, 'utf8');
}

/** 唯一读口：git 走 execFileSync，file/stdin 走 fs —— 失败一律上抛，空 diff 不得被当成「无变更」 */
function readSpec(spec: DiffSpec, opts: ReadOpts): string {
  if (spec.mode === 'file') return readDiffFile(spec.file as string);
  if (spec.mode === 'stdin') return opts.stdin !== undefined ? opts.stdin : readFileSync(0, 'utf8');
  const cwd = opts.cwd ?? process.cwd();
  const args = buildGitDiffArgs(spec);
  try {
    // worktree / head 覆盖「未提交改动」语义：未跟踪文件也是未提交改动，必须补进 diff
    return spec.mode === 'worktree' || spec.mode === 'head' ? withUntracked(runGit(args, opts), cwd, opts) : runGit(args, opts);
  } catch (err) {
    if (spec.mode === 'head' && isNoHead(err)) {
      try {
        return withUntracked(readHeadFallback(opts), cwd, opts);
      } catch (err2) {
        throw new Error(`读取 git diff 失败（git diff --cached + git diff 兜底）：${(err2 as Error).message}`);
      }
    }
    throw new Error(`读取 git diff 失败（git ${args.join(' ')}）：${(err as Error).message}`);
  }
}

/** 按规格取 diff 文本（git / 文件 / fd 0）/ read diff text by spec */
export function readGitDiff(spec: DiffSpec, opts?: { cwd?: string; gitBin?: string; unreadable?: string[]; exclude?: readonly string[]; excludeMatch?: (rel: string) => boolean }): string {
  return readSpec(spec, opts ?? {});
}

/** 同上，但允许注入 stdin 正文（测试与管道场景免碰 fd 0）；`unreadable` 出参收本次取不到内容的路径 / same, with injectable stdin */
export function readDiffText(spec: DiffSpec, opts?: { cwd?: string; stdin?: string; unreadable?: string[]; exclude?: readonly string[]; excludeMatch?: (rel: string) => boolean }): string {
  return readSpec(spec, { cwd: opts?.cwd, stdin: opts?.stdin, unreadable: opts?.unreadable, exclude: opts?.exclude, excludeMatch: opts?.excludeMatch });
}
