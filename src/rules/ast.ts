// rules/ast — 轻量词法：token 化 + 空白/注释归一 + token 序列模式 / light lexer for token-pattern rules
// 为什么不用裸正则：`rm   -rf  "/"`、`curl … | "bash"`、`rm -rf / # 注释` 在正则下是三个洞，token 化后三种形态
// 坍缩成同一 token 序列，规则只需写语义序列。

export interface Token { kind: 'word' | 'string' | 'punct' | 'comment'; text: string; start: number; end: number }

/** 结构性分隔符：逐个成 token（`|` `;` `(` `)` 等是模式里要锚的边界，不能被吞进词里）。
 *  `=` 不入此列：shell 赋值/旗标取值 `if=/dev/zero` 是一个词，切开成 `if` `=` `/dev/zero` 会让 `of=/dev/*` 这类单 token 模式永远对不上。 */
const PUNCT = '|;()&<>,[]{}>';
const QUOTE_CHARS = new Set(['\'', '"', '`']);

function isSpace(c: string): boolean { return c === ' ' || c === '\t' || c === '\n' || c === '\r'; }

/** ANSI-C 转义表：`\n \t \r \a \b \f \v \\ \' \" \?` 等常见序列 */
const ANSI_ESCAPE: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', a: '\u0007', b: '\b', f: '\f', v: '\v',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

/** 读一段引号内容：剥壳成 string token；未闭合吃到行尾，不抛（坏输入不毁判定）。
 *  `ansi=true`（`$'…'` ANSI-C 引用）时按 POSIX 解码 `\xHH`、`\NNN`（1–3 位八进制）与常见转义；普通引号壳保留旧口径。返回下一游标 */
function readQuoted(text: string, i: number, quote: string, ansi = false): { token: Token; next: number } {
  let j = i + 1;
  let buf = '';
  while (j < text.length && text[j] !== quote) {
    if (text[j] === '\\' && j + 1 < text.length) {
      if (ansi) {
        const esc = text[j + 1] as string;
        if (esc === 'x') {
          let k = j + 2; let hex = '';
          while (k < text.length && /[0-9a-fA-F]/u.test(text[k] as string) && hex.length < 2) { hex += text[k]; k += 1; }
          if (hex !== '') { buf += String.fromCharCode(parseInt(hex, 16)); j = k; continue; }
        } else if (esc >= '0' && esc <= '7') {
          let k = j + 1; let oct = '';
          while (k < text.length && (text[k] as string) >= '0' && (text[k] as string) <= '7' && oct.length < 3) { oct += text[k]; k += 1; }
          buf += String.fromCharCode(parseInt(oct, 8)); j = k; continue;
        } else if (esc in ANSI_ESCAPE) {
          buf += ANSI_ESCAPE[esc] as string; j += 2; continue;
        }
      }
      buf += text[j + 1]; j += 2; continue;
    }
    buf += text[j]; j += 1;
  }
  return { token: { kind: 'string', text: buf, start: i, end: j + 1 }, next: j + 1 };
}

/** 续行折叠：引号外 `\` + 换行（`\\<LF>` / `\\<CRLF>`）折成空格，使跨行命令与单行同序；引号内原样保留。
 *  不展开变量/反引号，也不拆 `sh -c '…'` 这类引号串内部结构。 */
function foldContinuation(text: string): string {
  let out = '';
  let quote: string | null = null;
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (quote !== null) {
      out += c;
      if (c === '\\' && i + 1 < text.length) { out += text[i + 1]; i += 2; continue; }
      if (c === quote) quote = null;
      i += 1; continue;
    }
    if (QUOTE_CHARS.has(c)) { quote = c; out += c; i += 1; continue; }
    if (c === '\\' && (text[i + 1] === '\n' || text[i + 1] === '\r')) {
      out += ' ';
      i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 3 : 2;
      continue;
    }
    out += c; i += 1;
  }
  return out;
}

/** 词法切分：空白折叠、引号剥壳（`"sh"` 与 `sh` 同 token）、`#` 起行为注释。
 *  引号入口收：单/双/反引号、ANSI-C 引用 `$'…'` / `$"…"`、反斜杠转义引号 `\"` / `\'`。
 *  `#` 仅在词首起注释（shell 语义）：`https://x/#install` 词中 `#` 保留在 word 里；
 *  相邻无空白片段（`r'm'` · `rm -r""f` · `cu'rl'`）仍各自成 token，由 glueAdjacent 归并——token 输出形态不变，既有 `c u rl` 模式照旧。 */
export function tokenizeShell(text: string): Token[] {
  text = foldContinuation(text);
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (isSpace(c)) { i += 1; continue; }
    const start = i;
    if (c === '#') { out.push({ kind: 'comment', text: text.slice(i), start, end: text.length }); break; }
    // ANSI-C / ANSI-DP 引用：`$'…'`、`$"…"`，`$` 是引号入口标记，不进值；仅 `$'…'` 段内转义按 ANSI-C 解码
    if (c === '$' && QUOTE_CHARS.has(text[i + 1] as string)) {
      const ansi = text[i + 1] === "'";
      const { token, next } = readQuoted(text, i + 1, text[i + 1] as string, ansi);
      token.start = start;
      out.push(token); i = next; continue;
    }
    // 反斜杠转义引号：`\"` / `\'` 同按引号归并（前缀反斜杠不进赋值词）
    if (c === '\\' && QUOTE_CHARS.has(text[i + 1] as string)) {
      const { token, next } = readQuoted(text, i + 1, text[i + 1] as string);
      token.start = start;
      out.push(token); i = next; continue;
    }
    if (QUOTE_CHARS.has(c)) {
      const { token, next } = readQuoted(text, i, c);
      out.push(token); i = next; continue;
    }
    if (PUNCT.includes(c)) { out.push({ kind: 'punct', text: c, start, end: i + 1 }); i += 1; continue; }
    let j = i;
    while (j < text.length) {
      const d = text[j] as string;
      if (isSpace(d) || QUOTE_CHARS.has(d) || PUNCT.includes(d)) break;
      if (d === '$' && QUOTE_CHARS.has(text[j + 1] as string)) break;
      if (d === '\\' && QUOTE_CHARS.has(text[j + 1] as string)) break;
      j += 1;
    }
    out.push({ kind: 'word', text: text.slice(i, j), start, end: j });
    i = j;
  }
  return out;
}

/** 归一形态：去注释 + 折叠空白 + 去引号装饰——用于留痕回显与 exempt 比对 / normalized command text */
export function normalizeShell(text: string): string {
  return tokenizeShell(text).filter((t) => t.kind !== 'comment').map((t) => t.text).join(' ');
}

/** 词法规范化 POSIX 路径：折叠重复 `/`、`.`，词法回溯 `..`（只读字符串，不碰文件系统；按虚拟根归一，相对路径的前导 `..` 回溯不出根即丢弃，结果统一带前导 `/`；尾斜杠保留以标识目录形态） */
export function normalizePosixPath(p: string): string {
  const trailingSlash = p.endsWith('/');
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (parts.length > 0) parts.pop(); continue; }
    parts.push(seg);
  }
  let out = `/${parts.join('/')}`;
  if (trailingSlash && parts.length > 0) out += '/';
  return out;
}

/** POSIX 引号外裸词去反斜杠转义：`\x` → `x`、`\\` → `\`、`\ ` → 空格；与 `$'…'` 解码同口径。 */
function unescapeShellWord(w: string): string {
  return w.replace(/\\(.)/gsu, '$1');
}

const ASSIGN_RE = /^([A-Za-z][A-Za-z0-9_-]*)=(.*)$/u;
/** 黏连长选项赋值：`--of=/dev/sda` 剥前导 `--` 后按普通赋值词归一 */
const ASSIGN_OPT_RE = /^--?([A-Za-z][A-Za-z0-9_-]*)=(.*)$/u;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/u;
const EQ_RE = /^=(.*)$/u;

/** 写面放行的 fd 别名/良性汇：与读面「/dev 下已打开描述符别名」口径对齐，仅收写不出块设备的汇点；
 *  块设备（`/dev/disk*`、`/dev/sd*`、`/dev/nvme*` 等）不在此列，仍由 `/dev/*` 槽判红 */
const BENIGN_FD_ALIASES = new Set(['/dev/null', '/dev/zero', '/dev/full', '/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/tty']);

/** fd/N 形式（`/dev/fd/0`）同属已打开描述符别名，与读面一致放行；判别前折小写，别名大小写变体（`/DEV/NULL`）同口径降级 */
function isBenignFdAlias(path: string): boolean {
  const p = path.toLowerCase();
  return BENIGN_FD_ALIASES.has(p) || /^\/dev\/fd\/\d+$/u.test(p);
}

/** 真实磁盘/块设备节点：`/dev/sd*`、`/dev/hd*`、`/dev/vd*`、`/dev/xvd*`、`/dev/nvme*`、`/dev/disk*`、
 *  `/dev/mmcblk*`、`/dev/md*`、`/dev/dm-*`、`/dev/loop*`、`/dev/mapper/*`、`/dev/nbd*`、`/dev/rbd*`、
 *  `/dev/ram*`、`/dev/sr*` 等；重定向写向这些节点判红。 */
const BLOCK_DEV_RE = /^\/dev\/(sd|hd|vd|xvd|nvme|disk|mmcblk|md|dm-|loop|mapper|nbd|rbd|ram|sr|block\/)/u;
function isBlockDevicePath(path: string): boolean {
  return BLOCK_DEV_RE.test(path);
}

/** 字符设备/熵源：与 dd `of=` 槽同口径，非已打开描述符别名，写向这些节点同样判红。
 *  目标路径已先折小写，正则字母按小写书写（`ttys[0-9]` 即 ttyS 族）。 */
const CHAR_DEV_RE = /^\/dev\/(tty[0-9]|ttys[0-9]|ttyo[0-9]*|ttyusb\d*|ttyacm\d*|hvc\d*|vcs\d*|vcsa\d*|sg\d*|input\/|raw\/|lp\d*|net\/tun|cdrom|ptmx|fuse|hwrng|mem|kmem|port|console|kmsg|kvm|rtc\d*|audio|ppp|random|urandom|pts\/)/u;
function isCharDevicePath(path: string): boolean {
  return CHAR_DEV_RE.test(path);
}

/** runner / 包装命令词：这些词之后的实参是新命令位（提权、调度、包装、喂参类）；
 *  命令位判定时向前回溯，runner 词与其选项、赋值、数值参数都不隔断命令位 */
const RUNNER_WORDS = new Set([
  'sudo', 'env', 'nohup', 'time', 'nice', 'ionice', 'taskset', 'runuser', 'setpriv',
  'xargs', 'busybox', 'command', 'doas', 'pkexec', 'exec', 'timeout', 'stdbuf',
  'setsid', 'chroot', 'flock', 'watch', 'strace', 'ltrace', 'su',
]);

/** shell 控制结构保留词 / 操作符：它们是命令段之间的语法边界（仅 command 面锚定逻辑使用），
 *  不充当命令名；`if/then/elif/else/fi/do/done/while/until/for/case/esac/in` 与取反 `!`。 */
const SHELL_KEYWORDS = new Set([
  'if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', 'for',
  'case', 'esac', 'in', '!',
]);

/** runner 之后出现的普通查看/查询命令词：这些词本身是被执行的命令，其后的锚词是它的参数，
 *  不应再被 runner 段认作包装目标命令。操作数（路径、用户名、锁路径等）不在此列，保持保守红。 */
const PLAIN_VIEW_CMDS = new Set([
  'ls', 'cat', 'echo', 'grep', 'head', 'tail', 'awk', 'sed', 'ps', 'pwd', 'find',
  'wc', 'sort', 'uniq', 'cut', 'tr', 'diff', 'comm', 'file', 'stat', 'readlink',
  'basename', 'dirname', 'uname', 'hostname', 'id', 'whoami', 'which', 'whereis',
  'man', 'less', 'more', 'du', 'df', 'date', 'printenv', 'true', 'false', 'test',
  'read', 'xxd', 'od', 'tree', 'uptime', 'free',
]);

/** 取路径 basename：`/bin/dd`、`./dd`、`dd` 同归 `dd` */
function basenameOf(path: string): string {
  const seg = path.split('/').pop();
  return seg === undefined ? path : seg;
}

/** 裸选项旗标：`-x`、`--xxx`、`--xxx=yyy`（不含裸 `-` 这个 stdin 标记） */
function isOptionToken(tok: string): boolean {
  return /^--?[A-Za-z0-9]/u.test(tok) || /^--?[A-Za-z0-9][A-Za-z0-9_-]*=/u.test(tok);
}

/** 路径形操作数：绝对路径 / 相对路径前缀（runner 的目录、锁文件等操作数，不是被包装命令） */
function isPathOperand(t: string): boolean {
  return t.startsWith('/') || t.startsWith('./') || t.startsWith('../');
}

/** 收集赋值值：首片段是引号串时，shell 里紧邻片段（`"a"b` / `"a""b"`）同属一个值，继续并入；裸词值不吞并后续词。 */
function collectValue(tokens: Token[], start: number, firstVal: string, firstKind: Token['kind']): { val: string; next: number } {
  let val = firstVal;
  let j = start;
  if (firstKind === 'string') {
    while (j < tokens.length) {
      const n = tokens[j]!;
      if (n.kind === 'punct' || n.kind === 'comment') break;
      val += n.text;
      j += 1;
    }
  }
  return { val, next: j };
}

/** 归并三种赋值写法为一个赋值词：`KEY=VAL` 胶合 / `KEY=` + 紧邻片段 / `KEY` `=` `VAL`（`=` 邻接空白）。分隔符与注释打断归并。
 *  引号值的相邻拼接片段在此并入赋值词；命令名侧的引号片段（混淆形态 `c'u'rl`）保持拆词，不做全局拼接。 */
function mergeAssignments(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    const separable = t.kind !== 'punct' && t.kind !== 'comment';
    if (separable) {
      const am = ASSIGN_RE.exec(t.text);
      if (am) {
        let val = am[2] as string;
        let j = i + 1;
        if (val === '') {
          const n = tokens[j];
          if (n && n.kind !== 'punct' && n.kind !== 'comment') {
            const { val: v2, next } = collectValue(tokens, j + 1, n.text, n.kind);
            val = v2; j = next;
          }
        }
        out.push({ kind: 'word', text: `${am[1]}=${val}`, start: t.start, end: t.end });
        i = j; continue;
      }
      if (KEY_RE.test(t.text)) {
        const n = tokens[i + 1];
        const em = n && n.kind !== 'punct' && n.kind !== 'comment' ? EQ_RE.exec(n.text) : null;
        if (em) {
          let val = em[1] as string;
          let j = i + 2;
          let valKind: Token['kind'] = n.kind;
          if (val === '') {
            const v = tokens[j];
            if (v && v.kind !== 'punct' && v.kind !== 'comment') {
              const { val: v2, next } = collectValue(tokens, j + 1, v.text, v.kind);
              val = v2; j = next; valKind = v.kind;
            }
          } else if (n.kind === 'string') {
            const { val: v2, next } = collectValue(tokens, i + 2, val, n.kind);
            val = v2; j = next;
          }
          // 取值是引号串或路径形态（`/`、`./`、`../`）才并成赋值词；裸标识符（代码表达式 `db = require(...)`）不得被吞
          const valueLooksPath = valKind === 'string' || /^(\/|\.\/|\.\.\/)/u.test(val);
          if (valueLooksPath) {
            out.push({ kind: 'word', text: `${t.text}=${val}`, start: t.start, end: t.end });
            i = j; continue;
          }
        }
      }
    }
    out.push(t); i += 1;
  }
  return out;
}

/** 黏连归并：无空白相邻的 word/string 片段按 shell 语义拼成同一词（`r'm'`→`rm` · `rm -r""f`→`-rf` · `cu'rl'`→`curl`），
 *  再对裸词去反斜杠转义（`r\$'m'`→`rm`）。只在第一路 token 序列不命中时启用，既有 `c u rl` 拆词模式照旧。 */
function glueAdjacent(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (const t of tokens) {
    const prev = out.at(-1);
    if (prev && prev.kind !== 'punct' && prev.kind !== 'comment' && t.kind !== 'punct' && t.kind !== 'comment' && t.start === prev.end) {
      prev.text = unescapeShellWord(prev.text + t.text); prev.end = t.end; continue;
    }
    out.push({ ...t });
  }
  return out;
}

/** 匹配前归一 token：`key=路径` 里的路径段做词法折叠，防 `of=/tmp/../../dev/x` 这类遍历前缀绕过设备写模式；
 *  `of=` 值落在良性 fd 别名汇点（/dev/null、/dev/zero、/dev/full）时降级为非设备写，不命中 `/dev/*` 设备槽；
 *  所有 word token 先去反斜杠转义（`r\m` → `rm`，与引号壳同层）——单 token 内的反斜杠拆词不再绕过整词比对 */
function normalizedTokenText(t: Token): string {
  if (t.kind === 'comment') return t.text;
  const raw = t.kind === 'word' ? unescapeShellWord(t.text) : t.text;
  if (isBenignFdAlias(raw)) return `safe-alias:${raw}`;
  const m = ASSIGN_RE.exec(raw) ?? ASSIGN_OPT_RE.exec(raw);
  if (m === null || (m[2] ?? '') === '' || !(m[2] as string).includes('/')) return raw;
  const path = normalizePosixPath(m[2] as string);
  if (m[1] === 'of' && isBenignFdAlias(path)) return `safe-alias:${path}`;
  return `${m[1]}=${path}`;
}

/** 模式切分：空格分词，引号内保留空格（`"node:http"` 是一个 token），`*` 独立成 token / split a pattern */
export function parseTokenPattern(pattern: string): string[] {
  const out: string[] = [];
  let buf = '';
  let quote: string | null = null;
  for (const c of pattern) {
    if (quote !== null) { if (c === quote) quote = null; else buf += c; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (isSpace(c)) { if (buf !== '') { out.push(buf); buf = ''; } continue; }
    buf += c;
  }
  if (buf !== '') out.push(buf);
  return out;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** 词内通配：模式侧含 `*` 时按子串通配（`*cli*` 命中 `../cli/runner.js`）。
 *  `KEY=*` 是「赋值槽」（如 `if=*`）：对任意 `key=值` 赋值词成立；真正带路径约束的槽（`of=/dev/*`）仍走正则判别。 */
function tokMatch(pat: string, tok: string): boolean {
  if (pat === '*') return true;
  if (!pat.includes('*')) return pat === tok || basenameOf(tok) === pat;
  if (/^[A-Za-z][A-Za-z0-9_-]*=\*$/.test(pat)) return ASSIGN_RE.test(tok);
  // `s` 旗：`*` 须跨 token 内换行（`python3 -c "import os\nos.system(…)"` 的引号串是一个 token，内含 \n）
  return new RegExp(`^${pat.split('*').map(escape).join('.*')}$`, 'su').test(tok);
}

/** 模式槽 `KEY=*`（如 `if=*`）：位置是「某赋值参数」，序列匹配时可跳过（缺 `if=` 的 `dd of=/dev/*` 同样覆盖）；判别力仍在带路径约束的槽 */
function isAssignSlot(pat: string): boolean { return /^[A-Za-z][A-Za-z0-9_-]*=\*$/u.test(pat); }

/** 简单命令段起点：从 si 向前找最近的结构分隔符（`;` `|` `&` `(` 等），其后即段首；控制保留词不在此切段。 */
function segmentStart(stream: string[], si: number): number {
  for (let i = si - 1; i >= 0; i -= 1) {
    if (PUNCT.includes(stream[i] as string)) return i + 1;
  }
  return 0;
}

/** 是否段边界 token（结构分隔符或保留词），runner 后扫描实参时用于截断 */
function isBoundaryToken(t: string): boolean {
  return PUNCT.includes(t) || SHELL_KEYWORDS.has(t);
}

/** 锚词是否落在命令位（段级判定）：把 token 流按分隔符切成简单命令段；段内剥离开头 `KEY=VAL` 前缀赋值、
 *  再跳过段首控制保留词后看段首——段首 basename 与锚词相同 → 裸命令调用 → 命令位；段首是 runner 包装词，则取 runner 后
 *  第一个裸词为实际命令：该词为锚词/runner 才认命令位，是普通查看命令（`ls`/`cat` 等）则锚词只是其参数；
 *  路径/数值形操作数不隔断，继续向后找被包装命令；段首是其他普通命令词时，段内锚词只是参数 → 不判红。 */
function isCommandSegment(stream: string[], si: number, anchorName: string): boolean {
  let j = segmentStart(stream, si);
  while (j < stream.length && ASSIGN_RE.test(stream[j] as string)) j += 1;
  while (j < stream.length && SHELL_KEYWORDS.has(stream[j] as string)) j += 1;
  const head = stream[j];
  if (head === undefined) return false;
  if (RUNNER_WORDS.has(basenameOf(head))) {
    // runner 后逐个裸词甄别：锚词/runner → 命令位；普通查看命令 → 参数位；路径/数值操作数跳过；其余保守红
    let k = j + 1;
    while (k < stream.length) {
      const t = stream[k] as string;
      if (isBoundaryToken(t)) break;
      if (ASSIGN_RE.test(t)) { k += 1; continue; }
      if (isOptionToken(t)) {
        const takesValue = t !== '--' && !/^--?[^=]+=/u.test(t);
        k = takesValue && k + 1 < stream.length && !isBoundaryToken(stream[k + 1] as string) ? k + 2 : k + 1;
        continue;
      }
      if (t === anchorName || RUNNER_WORDS.has(basenameOf(t))) return true;
      if (PLAIN_VIEW_CMDS.has(t)) return false;
      if (isPathOperand(t) || /^[0-9]/u.test(t)) { k += 1; continue; } // 路径/数值操作数
      return true; // 其余裸词保守红，不放宽既有包装形态
    }
    return true; // runner 后无裸词：保守判红
  }
  return basenameOf(head) === anchorName;
}

function seqMatch(stream: string[], pat: string[], si: number, pi: number, anchor: boolean, anchorName: string, commandAnchor: boolean): boolean {
  if (pi === pat.length) return true;
  const head = pat[pi] as string;
  if (head === '*') {
    for (let k = si; k <= stream.length; k += 1) {
      if (seqMatch(stream, pat, k, pi + 1, anchor, anchorName, commandAnchor)) return true;
    }
    return false;
  }
  if (isAssignSlot(head)) {
    // 槽位可选：先尝试跳过本槽，再尝试与当前 token 匹配，两条路都不命中才回退失败
    return seqMatch(stream, pat, si, pi + 1, false, anchorName, commandAnchor)
      || (si < stream.length && tokMatch(head, stream[si] as string) && seqMatch(stream, pat, si + 1, pi + 1, false, anchorName, commandAnchor));
  }
  if (si >= stream.length) return false;
  // 锚词（模式首词，pat[1]）只在命令位命中：`echo dd of=/dev/sda` 里的 dd 是参数，不判红；
  // 非命令位跳过该 token 后继续找下一个候选，命令位护栏不在这次跳过时被消耗。
  // 命令位锚定只作用于 command 面规则；added-content/text 等文本规则走纯子序列匹配，不受此护栏影响。
  if (commandAnchor && anchor && pi === 1 && !isCommandSegment(stream, si, anchorName)) {
    return seqMatch(stream, pat, si + 1, pi, true, anchorName, commandAnchor);
  }
  if (!tokMatch(head, stream[si] as string)) {
    // 良性 fd 别名汇点（归一为 `safe-alias:`）不是设备槽，跳过继续向后扫；
    // 裸选项旗标（`-v`、`--version`、`--x=y`）与任意 `KEY=VAL` 赋值词（`bs=1M`、`count=1`）
    // 同样不阻断后续必填槽的匹配
    if ((stream[si] as string).startsWith('safe-alias:')) return seqMatch(stream, pat, si + 1, pi, anchor, anchorName, commandAnchor);
    if (isOptionToken(stream[si] as string)) return seqMatch(stream, pat, si + 1, pi, anchor, anchorName, commandAnchor);
    if (stream[si] === '--') return seqMatch(stream, pat, si + 1, pi, anchor, anchorName, commandAnchor);
    if (ASSIGN_RE.test(stream[si] as string)) return seqMatch(stream, pat, si + 1, pi, anchor, anchorName, commandAnchor);
    return false;
  }
  return tokMatch(head, stream[si] as string) && seqMatch(stream, pat, si + 1, pi + 1, false, anchorName, commandAnchor);
}

/**
 * token 序列模式匹配：`*` 匹配任意长度（≥0）token 序列，其余 token 需整词相等 （词内含 `*` 时按子串通配）；注释 token 不参与匹配。大小写不敏感。 语义是**子序列**（不锚首）：`sudo rm -rf /` 也命中 `rm -rf
 * /`——黑名单要的是「命令里出现该序列」。匹配前先归并赋值词（含引号值相邻片段）、再做路径归一。
 */
export function matchTokenPattern(tokens: Token[], pattern: string, commandAnchor = false): boolean {
  const pat = parseTokenPattern(pattern).map((p) => p.toLowerCase());
  if (pat.length === 0) return false;
  const toStream = (ts: Token[]): string[] => mergeAssignments(ts)
    .filter((t) => t.kind !== 'comment' && !(t.kind === 'string' && t.text.trim() === ''))
    .map((t) => normalizedTokenText(t).toLowerCase());
  const try_ = (stream: string[]): boolean => seqMatch(stream, ['*', ...pat], 0, 0, true, pat[0] as string, commandAnchor);
  // 第一路：既有 token 序列（含 `c u rl` 显式拆词模式）；不中再试黏连归并后的序列（S45 四类引号拆词）
  return try_(toStream(tokens)) || try_(toStream(glueAdjacent(tokens)));
}

/** 把 `>` 后直到下一操作符/注释前的相邻词与引号串按 shell 词拼接成一个目标词；
 *  空引号串贡献空段，普通词与单/双引号串首尾相接连属同一词（`/dev/""sda` → `/dev/sda`）。 */
function joinRedirectTarget(stream: Token[], start: number): string {
  let out = '';
  let i = start;
  while (i < stream.length) {
    const t = stream[i]!;
    if (t.kind === 'punct' || t.kind === 'comment') break;
    out += t.text;
    i += 1;
  }
  return out;
}

/** 命令面重定向写敏感设备扫描：`>`/`>>`/`>|`/`1>`/`2>`/`&>`/`>&`/`>>&` 之后的目标若为磁盘/块设备或字符设备/熵源 → 命中；
 *  良性 fd 别名（/dev/null、/dev/zero 等）与普通文件路径放行；引号串内的 `> /dev/...` 作为单 token 不拆。 */
export function containsRedirectToBlockDevice(tokens: Token[]): boolean {
  const stream = tokens.filter((t) => t.kind !== 'comment' && !(t.kind === 'string' && t.text.trim() === ''));
  for (let i = 0; i < stream.length; i += 1) {
    const tok = stream[i]!;
    if (tok.kind !== 'punct' || tok.text !== '>') continue;
    // 转义的 `\>`：前邻是独立裸反斜杠词，或反斜杠黏在前一裸词末尾（`a\>` 整体是字面 `a>`），`>` 不作重定向符
    const prev = stream[i - 1];
    if (prev !== undefined && prev.kind === 'word' && (prev.text === '\\' || prev.text.endsWith('\\'))) continue;
    // `>|` noclobber 覆盖、`>&`/`>>&` fd 复制：`>` 后紧邻 `|` 或 `&`，目标再取下一 token
    let ti = i + 1;
    const next = stream[ti];
    if (next !== undefined && next.kind === 'punct' && (next.text === '|' || next.text === '&')) ti += 1;
    const joined = joinRedirectTarget(stream, ti);
    if (joined === '') continue;
    const raw = unescapeShellWord(joined).toLowerCase();
    if (isBenignFdAlias(raw)) continue;
    const norm = normalizePosixPath(raw);
    if (isBlockDevicePath(norm) || isCharDevicePath(norm)) return true;
  }
  return false;
}
