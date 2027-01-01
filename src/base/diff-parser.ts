// diff-parser — unified diff 文本 → 结构化文件/块/行
export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface DiffFile {
  oldPath: string | null;
  newPath: string | null;
  status: FileStatus;
  binary: boolean;
  /** 由 readUntrackedDiff 合成的「超体积纯文本」头（非 git 真二进制）；下游不得定性成 -diff 伪装 / synthesized oversized-text, not a real git binary */
  oversized?: boolean;
  hunks: Hunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
  raw: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u;
export const OVERSIZED_MARK = '# seal: oversized-text'; // 合成头标记（readUntrackedDiff 产出），与 git 真二进制可区分，不得定性成 -diff 伪装

/** 读 C 风格引用串（git 对含空白/引号/非 ASCII 的路径加引号），返回正文与闭引号后一位 */
function readQuoted(s: string, from: number): { text: string; end: number } | null {
  let out = '';
  let sawOctal = false;
  for (let i = from + 1; i < s.length; i += 1) {
    const c = s[i] as string;
    if (c === '"') {
      // 八进制转义是逐字节编码的 UTF-8——拼回的 latin1 串需按字节重解一次
      return { text: sawOctal ? Buffer.from(out, 'latin1').toString('utf8') : out, end: i + 1 };
    }
    if (c !== '\\') { out += c; continue; }
    const n = s[i + 1];
    i += 1;
    if (n === 'n') out += '\n';
    else if (n === 't') out += '\t';
    else if (n === 'r') out += '\r';
    else if (n !== undefined && /^[0-7]$/u.test(n)) {
      let oct = n;
      while (oct.length < 3 && /^[0-7]$/u.test(s[i + 1] ?? '')) { i += 1; oct += s[i] as string; }
      out += Buffer.from([Number.parseInt(oct, 8)]).toString('latin1');
      sawOctal = true;
    } else if (n !== undefined) out += n;
  }
  return null; // 引号未闭合：交给调用方按未引用处理
}

/** 解引用路径字段（`--- "a/x y"` 里的 `"a/x y"`） */
function unquote(raw: string): string {
  const s = raw.trim();
  if (!s.startsWith('"')) return s;
  const q = readQuoted(s, 0);
  return q ? q.text : s;
}

/** 去 a/ b/ 侧前缀；`/dev/null` 代表该侧不存在 —— 新增/删除的判据就在这一句 */
function side(raw: string): string | null {
  const p = unquote(raw);
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//u, '');
}

/** 切 `diff --git <左> <右>`（未引用时按去 a/ 与 b/ 同尾定位分割点） */
function splitGitHeader(rest: string): { oldPath: string | null; newPath: string | null } {
  if (rest.trimStart().startsWith('"')) {
    const left = readQuoted(rest.trimStart(), 0);
    if (!left) return { oldPath: null, newPath: null };
    const tail = rest.trimStart().slice(left.end).trimStart();
    const right = tail.startsWith('"') ? readQuoted(tail, 0) : null;
    return { oldPath: side(left.text), newPath: side(right ? right.text : tail) };
  }
  for (let i = rest.indexOf(' '); i !== -1; i = rest.indexOf(' ', i + 1)) {
    const l = rest.slice(0, i);
    const r = rest.slice(i + 1);
    if (!l.startsWith('a/') || !r.startsWith('b/')) continue;
    if (l.slice(2) === r.slice(2)) return { oldPath: l.slice(2), newPath: r.slice(2) };
  }
  const sp = rest.indexOf(' ');
  if (sp === -1) return { oldPath: null, newPath: side(rest) };
  return { oldPath: side(rest.slice(0, sp)), newPath: side(rest.slice(sp + 1)) };
}

/** 解析 unified diff 文本 / parse unified diff text into files */
export function parseDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  const rows = text.split('\n');
  if (rows.length > 0 && rows[rows.length - 1] === '') rows.pop(); // 尾换行不是空内容行
  let cur: DiffFile | null = null;
  let hunk: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  const start = (): DiffFile => {
    const f: DiffFile = { oldPath: null, newPath: null, status: 'modified', binary: false, hunks: [] };
    files.push(f);
    return f;
  };

  for (const line of rows) {
    if (hunk) {
      const c = line.charAt(0);
      if (c === '+') { hunk.lines.push({ kind: 'add', text: line.slice(1), oldNo: null, newNo: newNo }); newNo += 1; continue; }
      if (c === '-') { hunk.lines.push({ kind: 'del', text: line.slice(1), oldNo: oldNo, newNo: null }); oldNo += 1; continue; }
      if (c === ' ' || line === '') { hunk.lines.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo, newNo: newNo }); oldNo += 1; newNo += 1; continue; }
      if (c === '\\') continue; // `\ No newline at end of file`：元信息，不占行号
      hunk = null; // 不可识别行 → 块结束，按文件级指令继续（不抛：坏 patch 也要留下好部分）
    }
    if (line.startsWith('diff --git ')) {
      cur = start();
      const pair = splitGitHeader(line.slice('diff --git '.length));
      cur.oldPath = pair.oldPath;
      cur.newPath = pair.newPath;
      continue;
    }
    if (line.startsWith('--- ')) {
      if (!cur || cur.hunks.length > 0) cur = start(); // 无 `diff --git` 头的裸 unified diff：以 --- 开新段
      cur.oldPath = side(line.slice(4));
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!cur) cur = start();
      cur.newPath = side(line.slice(4));
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      if (cur) { cur.binary = true; hunk = null; }
      continue;
    }
    if (cur && line === OVERSIZED_MARK) { cur.oversized = true; continue; } // 合成头紧跟在 Binary files 行后
    if (!cur) continue;
    if (line.startsWith('new file mode')) { cur.status = 'added'; continue; }
    if (line.startsWith('deleted file mode')) { cur.status = 'deleted'; continue; }
    if (line.startsWith('rename from ')) { cur.status = 'renamed'; cur.oldPath = unquote(line.slice(12)); continue; }
    if (line.startsWith('rename to ')) { cur.status = 'renamed'; cur.newPath = unquote(line.slice(10)); continue; }
    const m = HUNK_RE.exec(line);
    if (m) {
      hunk = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]), // 省略行数的块恒为 1 行
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        header: line,
        lines: [],
      };
      cur.hunks.push(hunk);
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
    }
  }

  for (const f of files) {
    if (f.status !== 'modified') continue; // 显式标记（rename/new/deleted file mode）优先于路径推断
    if (f.oldPath === null && f.newPath !== null) f.status = 'added';
    else if (f.newPath === null && f.oldPath !== null) f.status = 'deleted';
  }
  return { files, raw: text };
}

/** 新增行（带新文件行号）/ added lines with new-file line numbers */
export function addedLines(file: DiffFile): Array<{ no: number; text: string }> {
  const out: Array<{ no: number; text: string }> = [];
  for (const h of file.hunks) {
    for (const l of h.lines) if (l.kind === 'add' && l.newNo !== null) out.push({ no: l.newNo, text: l.text });
  }
  return out;
}

/** 删除行（带旧文件行号）/ removed lines with old-file line numbers */
export function removedLines(file: DiffFile): Array<{ no: number; text: string }> {
  const out: Array<{ no: number; text: string }> = [];
  for (const h of file.hunks) {
    for (const l of h.lines) if (l.kind === 'del' && l.oldNo !== null) out.push({ no: l.oldNo, text: l.text });
  }
  return out;
}

/** 变更涉及的全部路径（去重）——新路径在前：审计看事后状态，旧路径仅供溯源 / changed paths, new side first */
export function changedPaths(diff: ParsedDiff): string[] {
  const out: string[] = [];
  for (const f of diff.files) {
    for (const p of [f.newPath, f.oldPath]) if (p !== null && !out.includes(p)) out.push(p);
  }
  return out;
}
