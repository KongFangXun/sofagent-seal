// base/wrapped — 显式 `re:` 前缀包裹式正则（re:/body/flags）与回溯/长度护栏（见 docs/16-surfaces.md §6）
export const RE_PREFIX = 're:', RE_PATH_PREFIX = 're:/';
const WRAPPED_SHAPE = /^\/(.+)\/([a-z]*)$/u, EMPTY_BODY_SHAPE = /^\/\/([a-z]*)$/u, REGEX_FLAGS = /^[dgimsuvy]*$/u; // WRAPPED_SHAPE 由 parseWrapped 与 parseLegacyWrapped 共用
export const MAX_BODY = 500, MAX_REGEX_INPUT = 4096;

/** i 处反向引用（\1..\9 或 \k<name>）的 token 长度，否则 0 */
function backrefAt(src: string, i: number): number {
  if (src[i] !== '\\') return 0;
  const c = src[i + 1];
  if (c !== undefined && c >= '1' && c <= '9') return 2;
  if (c === 'k' && src[i + 2] === '<') return Math.max(0, src.indexOf('>', i + 3) - i + 1);
  return 0;
}

function quantifiedBackref(src: string, i: number): boolean {
  const len = backrefAt(src, i);
  return len > 0 && quantAt(src, i + len) !== null;
}

/** 读 i 处量词：unbounded=无上界（+ · * · {n,}），variable=次数可变（含 ? 与 {n,m}） */
function quantAt(src: string, i: number): { unbounded: boolean; variable: boolean; len: number; min: number } | null {
  const c = src[i];
  if (c === '+' || c === '*') return { unbounded: true, variable: true, len: 1, min: c === '*' ? 0 : 1 };
  if (c === '?') return { unbounded: false, variable: true, len: 1, min: 0 };
  if (c !== '{') return null;
  const m = /^\{(\d+)(,(\d*))?\}/u.exec(src.slice(i));
  return m === null ? null : { unbounded: m[2] !== undefined && m[3] === '', variable: m[2] !== undefined, len: m[0].length, min: Number(m[1]) };
}

function skipClass(src: string, i: number): number {
  let j = i + 1;
  if (src[j] === '^') j += 1;
  if (src[j] === ']') j += 1;
  while (j < src.length && src[j] !== ']') { if (src[j] === '\\') j += 1; j += 1; }
  return j;
}

/** [from, to) 体内任一分支段每个原子都带量词（(x{2}|ax{3}) 右支裸 a 左支全带 → true；两侧都裸 → false）：失败分支不隔断回溯乘积；切段跳过转义/字符类/子组，子组体全带即视为量化单元（环视不算） */
/** [from, to) 内直接子组（深度 1，k+1 起切片排除开括号自身）紧后定数 {n}（无逗号）最大值：供 adjacentQuantRun 外层 gq=null 时 n 折算回落。不读深度 >1 */
function innerFixed(src: string, from: number, to: number): number {
  let best = 0;
  for (let k = from; k >= 0 && k < to; k = src.indexOf('(', k + 1)) { const c = closeParen(src, k); const q = c >= 0 && c < to ? quantAt(src, c + 1) : null; const p = groupPrefixLen(src, k); const bs = k + 1 + p - (p > 2 && p !== 4 ? 1 : 0); if (q === null) { best = Math.max(best, innerFixed(src, bs, c)); continue; } { const body = src.slice(bs, c); if (!/[$^]|\\b/u.test(body) && bodyAllQuantified(src, bs, c)) { const m = innerFixed(src, bs, c); const n = q.variable ? Number(/^\{\d+,(\d+)\}/u.exec(src.slice(c + 1))?.[1] ?? 0) : q.min; best = Math.max(best, m > 1 ? n * m : n); } } }
  return best;
}

function bodyAllQuantified(src: string, from: number, to: number): boolean {
  let last = from; let ok = false;
  for (let i = from; i <= to; i += 1) {
    const c = src[i];
    if (c === '\\' || c === '[' || c === '(') { i = c === '\\' ? i + escapeLen(src, i) - 1 : c === '[' ? skipClass(src, i) : closeParen(src, i); continue; }
    if (c !== '|' && i !== to) continue;
    let all = true;
    for (let j = last; j < i;) {
      const d = src[j]; let w = 1; let q = quantAt(src, j + 1);
      if (d === '\\') { if (src[j + 1] === 'B') { j += 2; continue; } w = escapeLen(src, j); q = quantAt(src, j + w); }
      else if (d === '[') { w = skipClass(src, j) + 1 - j; q = quantAt(src, j + w); }
      else if (d === '(') { const cp = groupPrefixLen(src, j); const cc = closeParen(src, j); const cg = quantAt(src, cc + 1); const mOff = cp === 2 && /^[a-z-]*:/u.test(src.slice(j + 2, cc)) ? src.slice(j + 2, cc).indexOf(':') : 0; if ((cp !== 2 || !/^[=!]/u.test(src.slice(j + 2))) && cp !== 4 && (cg !== null || bodyAllQuantified(src, j + 1 + cp + mOff - (cp > 2 ? 1 : 0), cc)) && (cg === null || cg.min >= 1 || bodyAllQuantified(src, j + 1 + cp + mOff - (cp > 2 ? 1 : 0), cc))) { w = cc + 1 - j; q = cg ?? { unbounded: false, variable: false, len: 0, min: 1 }; } else { all = false; break; } }
      if (q === null) { all = false; break; }
      j += w + q.len + (src[j + w + q.len] === '?' ? 1 : 0);
    }
    ok ||= all; last = i + 1;
  }
  return ok;
}

/** 转义序列总长（含反斜杠）：\xHH 4 · \uHHHH 6 · \u{H…} 实长 · 其余 2 */
function escapeLen(src: string, i: number): number {
  return /^\\[pP]\{[^}]*\}|^\\x[0-9a-fA-F]{2}|^\\u[0-9a-fA-F]{4}|^\\u\{[0-9a-fA-F]{1,8}\}/u.exec(src.slice(i))?.[0].length ?? 2;
}

function groupPrefixLen(src: string, i: number): number {
  if (src[i] !== '(' || src[i + 1] !== '?') return 0;
  const rest = src.slice(i + 2);
  if (rest.startsWith('<=') || rest.startsWith('<!')) return 4;
  if (rest.startsWith('<')) { const end = rest.indexOf('>'); return end === -1 ? 2 : end + 3; }
  return 2;
}

function bodyIsAmbiguous(body: string): boolean {
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i] as string;
    if (c === '\\') { if (backrefAt(body, i) > 0) return true; i += escapeLen(body, i) - 1; continue; }
    if (c === '[') { i = skipClass(body, i); continue; }
    if (c === '(') {
      // 命名 `(?<n>` 的 groupPrefixLen 多 1，与 hasNestedQuantifier / adjacentQuantRun 同口径减 1（C-1）
      const pl = groupPrefixLen(body, i);
      i += pl - (body[i + 2] === '<' && pl > 2 ? 1 : 0);
      continue;
    }
    if (c === '|') return true;
    const q = quantAt(body, i);
    // 可空原子（`a{0}` `a{0,1}`）让体可匹配空，组后无界量词时与空壳量化同形
    if (q !== null && (q.variable || q.min === 0)) return true;
  }
  return false;
}

/** 可匹配空：体内无可消费字符，或可消费原子带 min=0 量词，或任一分支可空。
 *  反向引用（`\1`…`\9` `\k<n>`）视为可空——未定义 / 前置为空时 V8 恒匹配空；普通转义（`\(`）仍是可消费字面。 */
function canBeEmpty(src: string, from: number): boolean {
  let i = from; let branchEmpty = true;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === ')') return branchEmpty;
    if (c === '|') { if (branchEmpty) return true; branchEmpty = true; i += 1; continue; }
    const br = backrefAt(src, i);
    if (br > 0) { i += br; continue; }
    if (c === '\\') { if (src[i + 1] === 'B') { i += 2; continue; } branchEmpty = false; i += escapeLen(src, i); continue; }
    if (c === '[') { branchEmpty = false; i = skipClass(src, i) + 1; continue; }
    if (c === '(') {
      const p = groupPrefixLen(src, i);
      const close = closeParen(src, i);
      const gq = quantAt(src, close + 1);
      const lazy = gq !== null && src[close + 1 + gq.len] === '?';
      const innerLook = p === 2 ? /^[=!]/u.test(src.slice(i + 2)) : p === 4;
      // 环视零宽恒可空；其余看体可空或组后量词 min=0
      const groupEmpty = innerLook
        || canBeEmpty(src, i + 1 + p - (p > 2 && !innerLook ? 1 : 0))
        || (gq !== null && gq.min === 0);
      if (!groupEmpty) branchEmpty = false;
      i = close + 1 + (gq !== null ? gq.len + (lazy ? 1 : 0) : 0);
      continue;
    }
    const q = quantAt(src, i + 1);
    if (q !== null && q.min === 0) { i += 1 + q.len + (src[i + 1 + q.len] === '?' ? 1 : 0); continue; }
    branchEmpty = false;
    i += 1 + (q !== null ? q.len : 0);
  }
  return branchEmpty;
}

function hasNestedQuantifier(src: string): boolean {
  const open: number[] = [];
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i] as string;
    if (c === '\\') { if (quantifiedBackref(src, i)) return true; i += 1; continue; }
    if (c === '[') { i = skipClass(src, i); continue; }
    if (c === '(') { open.push(i); continue; }
    if (c !== ')') continue;
    const start = open.pop();
    if (start === undefined) continue;
    const q = quantAt(src, i + 1);
    if (q === null || !q.unbounded) continue;
    // 体首 = 分组前缀之后。groupPrefixLen 对 `(?<n>` 返 end+3（`(?<n>` 整体长），配 `+1` 跳 `(` 后落在体第二字符；
    // 环视 `(?<=` 同形多 1。命名分组 / 环视的前缀实际长度 = 整体长 − 1，此处局部修正（adjacentQuantRun 的 `i += p` 跳位依赖原值，不动）
    const pl = groupPrefixLen(src, start);
    const bodyStart = start + 1 + pl - (src[start + 1] === '?' && (src[start + 2] === '<') ? 1 : 0);
    if (bodyIsAmbiguous(src.slice(bodyStart, i))) return true;
  }
  return false;
}

/** 从 `(` 起按深度找到配对 `)` 的下标（找不到返原位） */
function closeParen(src: string, i: number): number {
  let depth = 0;
  for (let j = i; j < src.length; j += 1) {
    if (src[j] === '\\') { j += 1; continue; }
    if (src[j] === '[') { j = skipClass(src, j); continue; }
    if (src[j] === '(') depth += 1;
    else if (src[j] === ')' && (depth -= 1) === 0) return j;
  }
  return i;
}

// 无分组多重量词：连续 ≥6 个可变量词紧邻（`x+x+x+…`）回溯按乘积增长 O(N⁴) 连续无拐点（裸 3 段 N=200 0.5s · N=400 7.8s · N=500 14s · N=700 >30s；裸 4 段 N=200 17.6s；均读 null，是 MAX=6 的 fail-closed 保守面（可再评估 6→2/3）；真挂面在环视内 x+ 流末尾异字符时与主体切点做乘积）；字面量与非空分组隔断即重计；空分组 / 空分支 / 环视不算隔断
export const MAX_ADJACENT_QUANTS = 6; let heldOut = 0;
// 叶子 variable：递归进子组体并跳过子组及其后量词（那是外层重复维度），任一原子带 variable 量词（{n,m} · + · *）即真；定长叶子重复 V8 0ms
function leafVar(src: string, from: number, to: number): number { let w = 0; for (let i = from; i < to; i += 1) { const c = src[i]; if (c === '\\') { i += escapeLen(src, i) - 1; continue; } if (c === '[') { i = skipClass(src, i); continue; } if (c === '(' && closeParen(src, i) > 0 && closeParen(src, i) < to) { w = Math.max(w, leafVar(src, i + 1 + groupPrefixLen(src, i), closeParen(src, i))); const q = quantAt(src, closeParen(src, i) + 1); i = closeParen(src, i) + (q !== null ? q.len + (src[closeParen(src, i) + 1 + q.len] === '?' ? 1 : 0) : 0); continue; } if (c === '+' || c === '*') w = Math.max(w, 1); else if (c === '{' && !/^\{\d+\}/u.test(src.slice(i))) w = Math.max(w, Number(/^\{(\d+),(\d+)\}/u.exec(src.slice(i))?.[2] ?? 0) - Number(/^\{(\d+),/.exec(src.slice(i))?.[1] ?? 0) >= 1 ? 2 : 1); } return w; } function leafNum(src: string, from: number, to: number): number { let best = 0, cur = 0; for (let i = from; i < to; i += 1) { const c = src[i]; if (c === '|') { best = Math.max(best, cur); cur = 0; continue; } let w = 1; if (c === '\\') w = escapeLen(src, i); else if (c === '[') w = skipClass(src, i) + 1 - i; else if (c === '(') { const cp = closeParen(src, i); const pl = groupPrefixLen(src, i); const bs = i + 1 + pl - (pl > 2 && pl !== 4 ? 1 : 0); const gq = quantAt(src, cp + 1); const lz = gq !== null && src[cp + 1 + gq.len] === '?' ? 1 : 0; const sub2 = leafNum(src, bs, cp); cur += gq === null ? sub2 : gq.variable ? 1 : gq.min * sub2; i = cp + (gq !== null ? gq.len + lz : 0); continue; } const q = quantAt(src, i + w); if (q !== null) { if (q.variable) cur += 1; i += w + q.len - 1 + (src[i + w + q.len] === '?' ? 1 : 0); continue; } i += w - 1; } return Math.max(best, cur); }
// 后顾分支体在主体流上多位成立的静态判据：主体首原子字符集 A（字面 x → {x} · \w → 词字符近似 · \d → 数字 · \. → 全），后顾按 | 切支，任一支全字符 ∈ A 即真；锚 ^ $ \b \B 与异族转义 \s 使该支判否——V8 (?<=xx|yy)x+×5+y N=300 挂 · (?<=a|b|c)x+ 0ms · (?<=^|\s)\w+ 0ms（误拒面）
function lookHitsMain(src: string, close: number, bodyStart: number): boolean { const b = src.slice(bodyStart, close); const nb = b.replace(/\[[^\]]*\]/gu, 'C').replace(/\\./gu, 'E'); if (!/\|/u.test(nb)) return true; let j = close + 1; const q0 = quantAt(src, j); j += q0 !== null ? q0.len : 0; const c = src[j]; const W = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'; const A = c === '\\' ? (/[WDS]/u.test(src[j + 1] ?? '') ? '*' : /w/u.test(src[j + 1] ?? '') ? W : src[j + 1] === 'd' ? '0123456789' : src[j + 1] === 's' ? ' \t\n' : '') : c === '[' ? classSet(src.slice(j + 1, skipClass(src, j))) : c === '.' ? W : c === '(' ? '' : c ?? ''; if (!A || A === '*') return true; return b.split('|').some((br: string) => { let ok = true; for (let i = 0; i < br.length; i += 1) { const ch = br[i]; if (ch === '{') { i += br.indexOf('}', i) - i; continue; } if (ch === '+' || ch === '*' || ch === '?') continue; if (ch === '^' || ch === '$') { ok = false; break; } if (ch === '\\') { const k = br[i + 1]; if (/[wWdD]/u.test(k)) { i += 1; continue; } if (/[sS]/u.test(k)) { if (k === 's' && !A.includes(' ')) { ok = false; break; } i += 1; continue; } if (/[bB]/u.test(k)) { ok = false; break; } const el = escapeLen(br, i); if (el > 2) { const hx = /^\\x([0-9a-fA-F]{2})|^\\u([0-9a-fA-F]{4})|^\\u\{([0-9a-fA-F]+)\}/u.exec(br.slice(i)); const cp = hx !== null ? parseInt(hx[1] ?? hx[2] ?? hx[3], 16) : 0; if (hx !== null && cp <= 0x10ffff && !A.includes(String.fromCodePoint(cp))) { ok = false; break; } i += el - 1; continue; } if (!A.includes(k)) { ok = false; break; } i += 1; continue; } if (ch === '[') { const ce = skipClass(br, i); const cls = classSet(br.slice(i + 1, ce)); i = ce; if (cls !== '*' && ![...cls].some((cc: string) => A.includes(cc))) { ok = false; break; } continue; } if (ch === '(') { ok = false; break; } if (!A.includes(ch)) { ok = false; break; } } return ok; }); } function classSet(cl: string): string { if (cl[0] === '^') return '*'; if (cl.includes('-') && cl.includes('\\')) return '*'; const S1 = ' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'; let o = ''; for (let k = 0; k < cl.length; k += 1) { if (cl[k] !== '\\' && cl[k + 1] === '-' && cl[k + 2] !== undefined) { const a = cl.charCodeAt(k), b = cl.charCodeAt(k + 2); if (cl[k + 2] === '\\' || b < a || b > 126 || a < 32) return '*'; for (let c = a; c <= b; c += 1) o += String.fromCharCode(c); k += 2; continue; } if (cl[k] === '\\') { const e = escapeLen(cl, k), kk = cl[k + 1]; if (kk === 'W' || kk === 'D' || kk === 'S') return '*'; if (/[wW]/u.test(kk)) { o += 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'; k += e - 1; continue; } if (/[dD]/u.test(kk)) { o += '0123456789'; k += e - 1; continue; } if (/[sS]/u.test(kk)) { o += S1; k += e - 1; continue; } if (e > 2) { const hx = /^\\x([0-9a-fA-F]{2})|^\\u([0-9a-fA-F]{4})|^\\u\{([0-9a-fA-F]+)\}/u.exec(cl.slice(k)); if (hx === null) return '*'; const cp = parseInt(hx[1] ?? hx[2] ?? hx[3], 16); if (cp > 0x10ffff) return '*'; o += String.fromCodePoint(cp); k += e - 1; continue; } if (kk === 'n') { o += '\n'; k += 1; continue; } if (kk === 'r') { o += '\r'; k += 1; continue; } if (kk === 't') { o += '\t'; k += 1; continue; } if (kk === 'f') { o += '\f'; k += 1; continue; } if (kk === 'v') { o += '\v'; k += 1; continue; } if (kk === '0') { o += '\0'; k += 1; continue; } if (kk === 'b') { o += '\b'; k += 1; continue; } if (kk === 'c' || kk === 'p' || kk === 'P' || kk === 'k' || (kk !== undefined && kk >= '1' && kk <= '9')) return '*'; if (kk === undefined) return '*'; o += kk; k += 1; continue; } o += cl[k]; } return o === '' ? '*' : o; }
// 原子域重叠判据（替早期 leafNum>=2 门）：体内原子（字面/转义/字符类/组=内容并集；'.' `\p` 未知 → '*'）相邻域相交且含可变叶子即回溯维度。
// 位：1=线性相交（V-V 恒真；V-裸 pin：裸 b 另一侧必现邻居 o 与 b 互斥才钉住——o 可被所在 variable 域 xv 覆盖且 (b 或 o 为字符类/分支 wd，或分支 ≥2 个可变叶) 或 b 为正/负环视时不钉；负向环视零宽不作 pin 也不作 xo 相交（仅作透明），正向环视按内容域作域） · 2=分支首尾可变叶子相交（跨可消失原子/环视；自环 j=k 需 (vn∨ng) 与 ub[j]；n≥2 且 (lw=1 ∥ 无 4) 时同乘 cnt；余仅抬闸） · 4=分支含与全部可变叶子互斥的必现裸原子（钉住边界，lw=2 不乘 cnt；负向环视不作 pin） · 8=体内含可变叶子（组只透传 1/8/32，bit2 不泄漏；bit4 不泄漏——父体按父原子重算） · 16=体内含 min0 可变原子/空分支（m0 同分支两两域交且间隔透明或交端点域 → 1|2） · 32=体内含无界原子（组原子 ub 计体内无界）；域表 PR 0x00–0x7f + é + NBSP，\s 全空白集，xo 按 ASCII 大小写折叠，补集按折叠排除（保 /i 语义）
function ovl(src: string, from: number, to: number): { f: number; d: string } { const W = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'; const WS = ' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'; const PR = String.fromCharCode(...Array.from({ length: 128 }, (_: unknown, k: number) => k)) + '\u00e9\u00a0'; const fa = (s: string): string => s.replace(/[A-Z]/g, (ch: string) => ch.toLowerCase()); const xo = (a: string, b: string): boolean => a === '*' || b === '*' || (a !== '' && [...fa(a)].some((ch: string) => fa(b).includes(ch))); const ds: string[] = []; const vs: boolean[] = []; const vn: boolean[] = []; const ub: boolean[] = []; const m0: boolean[] = []; const wd: boolean[] = []; const ng: boolean[] = []; const lf: boolean[] = []; let uni = ''; let f = 0; for (let i = from; i < to;) { const c = src[i]; if (c === '|') { if (ds.length === 0 || ds[ds.length - 1] === '') f |= 16; ds.push(''); vs.push(false); vn.push(false); ub.push(false); m0.push(false); wd.push(false); ng.push(false); lf.push(false); i += 1; continue; } if (c === '^' || c === '$') { i += 1; continue; } let d = ''; let n = 1; let v = false; let hl = false; let u = false; let gu = false; let gm = false; let gn = false; let gl = false; let m = false; let w = false; if (c === '\\') { n = escapeLen(src, i); const k = src[i + 1]; if (k === 'b' || k === 'B') { i += n; continue; } if (k === 'd') { d = '0123456789'; w = true; } else if (k === 'w') { d = W; w = true; } else if (k === 's') { d = WS; w = true; } else if (k === 'D') { d = [...PR].filter((ch: string) => !'0123456789'.includes(ch)).join(''); w = true; } else if (k === 'W') { d = [...PR].filter((ch: string) => !W.includes(ch)).join(''); w = true; } else if (k === 'S') { d = [...PR].filter((ch: string) => !WS.includes(ch)).join(''); w = true; } else if (k === 'n') d = '\n'; else if (k === 'r') d = '\r'; else if (k === 't') d = '\t'; else if (k === 'f') d = '\f'; else if (k === 'v') d = '\v'; else if (k === '0') d = '\0'; else if (k === 'c' || k === 'p' || k === 'P' || k === 'k' || (k !== undefined && k >= '1' && k <= '9')) { d = '*'; w = true; } else if (n > 2) { const hx = /^\\x([0-9a-fA-F]{2})|^\\u([0-9a-fA-F]{4})|^\\u\{([0-9a-fA-F]+)\}/u.exec(src.slice(i)); const cp = hx === null ? 0 : parseInt(hx[1] ?? hx[2] ?? hx[3], 16); d = hx !== null && cp <= 0x10ffff ? String.fromCodePoint(cp) : '*'; } else d = k ?? '*'; } else if (c === '[') { const e = skipClass(src, i); const cl = src.slice(i + 1, e); const q2 = classSet(cl[0] === '^' ? cl.slice(1) : cl); d = q2 === '*' ? '*' : cl[0] === '^' ? [...PR].filter((ch: string) => !fa(q2).includes(fa(ch))).join('') : q2; n = e + 1 - i; w = true; } else if (c === '(') { const e = closeParen(src, i); if (e <= i) { i += 1; continue; } const pl = groupPrefixLen(src, i); const lk = pl === 4 || (pl === 2 && /^[=!]/u.test(src.slice(i + 2))); const neg = pl === 4 ? src.slice(i + 2, i + 4) === '<!' : pl === 2 && src.slice(i + 2, i + 3) === '!'; const bs = i + 1 + pl - (pl > 2 ? 1 : 0) + (pl === 2 && !lk ? Math.max(0, src.slice(i + 2, e).indexOf(':')) : 0); const r = ovl(src, bs, e); f |= r.f & 105; d = r.d; v = (r.f & 8) !== 0 && !lk; n = e + 1 - i; hl = canBeEmpty(src, bs); gu = !lk && (r.f & 32) !== 0; gm = !lk && hl && (r.f & 16) !== 0; gn = neg; gl = lk; w = /\|/u.test(src.slice(bs, e)) || (r.f & 64) !== 0; } else { d = c === '.' ? '*' : c; w = c === '.'; } const q = quantAt(src, i + n); if (q !== null && q.variable && d !== '' && src[i + n] !== '?') v = true; if (q !== null && q.min === 0) hl = true; u = q !== null ? q.unbounded : gu; m = (q !== null && q.variable && q.min === 0) || gm; i += n + (q !== null ? q.len + (src[i + n + q.len] === '?' ? 1 : 0) : 0); if (d !== '') { if (v) f |= 8; if (u) f |= 32; if (m) f |= 16; if (w) f |= 64; uni = uni === '' ? d : uni === '*' || d === '*' ? '*' : uni + d; ds.push(d); vs.push(v); vn.push(hl); ub.push(u); m0.push(m); ng.push(gn); lf.push(gl); wd.push(w); } } if (ds.length > 0 && ds[ds.length - 1] === '') f |= 16; let s = 0; for (let i = 0; i <= ds.length; i += 1) { if (i < ds.length && ds[i] !== '') continue; const e = i; if (e > s) { const sz = e - s; let vd = ''; const rg: string[] = []; for (let j = s; j < e; j += 1) { if (vs[j]) vd = vd === '' ? ds[j] : vd === '*' || ds[j] === '*' ? '*' : vd + ds[j]; else if (!vn[j] && !ng[j]) rg.push(ds[j]); } for (let j = s; j < e; j += 1) { for (let k = j + 1; k < e; k += 1) { if (k > j + 1 && !vn[k - 1] && !ng[k - 1]) break; if (!(vs[j] || vs[k]) || !xo(ds[j], ds[k])) continue; if (vs[j] && vs[k]) { f |= 1; continue; } const vEnd = vs[j] ? j : k; const xv = ds[vEnd]; const b = vs[j] ? k : j; if (vn[b]) continue; const dir = vs[j] ? 1 : -1; let o = b; for (let t = 1; t < sz; t += 1) { const u = s + ((((b - s) + dir * t) % sz) + sz) % sz; if (!vn[u] && !ng[u] && !lf[u]) { o = u; break; } } if (o === b || lf[b] && xo(xv, ds[o]) || xo(ds[b], ds[o]) || (o !== vEnd && xo(xv, ds[o]) && (wd[b] || wd[o] || vs.filter((x: boolean) => x).length > 1))) f |= 1; } } for (let j = s; j < e; j += 1) if (m0[j]) for (let k = j + 1; k < e; k += 1) if (m0[k] && xo(ds[j], ds[k]) && (k === j + 1 || ds.slice(j + 1, k).every((d: string, q: number) => vn[j + 1 + q] || ng[j + 1 + q] || lf[j + 1 + q] || xo(d, ds[j]) || xo(d, ds[k])))) f |= 3; for (let j = s; j < e; j += 1) for (let k = j + 1; k < e; k += 1) if ((vs[j] && m0[k] && !m0[j] || vs[k] && m0[j] && !m0[k]) && xo(ds[j], ds[k])) { const mj = m0[j] ? j : k; const vj = m0[j] ? k : j; let gb = true; for (let t = j + 1; t < k; t += 1) if (!((vn[t] && !vs[t]) || ng[t] || lf[t] || xo(ds[t], ds[mj]))) { gb = false; break; } if (!gb) continue; const dr = mj === k ? 1 : -1; let oo = mj; for (let t = 1; t < sz; t += 1) { const u = s + ((((mj - s) + dr * t) % sz) + sz) % sz; if (!(vn[u] || ng[u] || lf[u])) { oo = u; break; } } if (oo === mj || oo === vj || xo(ds[oo], ds[mj])) f |= 1; } let hb = false; for (let j = s; j < e && !hb; j += 1) { if (!vs[j]) continue; let pre = true; for (let m = s; m < j; m += 1) if (!vn[m] && !ng[m]) { pre = false; break; } if (!pre) continue; for (let k = j; k < e; k += 1) { if (!vs[k]) continue; let suf = true; for (let m = k + 1; m < e; m += 1) if (!vn[m] && !ng[m]) { suf = false; break; } if (suf && xo(ds[j], ds[k]) && (j !== k || (vn.some((x: boolean) => x) || ng.some((x: boolean) => x)) && ub[j])) { hb = true; break; } } } if (hb) f |= 2; if (vd !== '') for (const rd of rg) if (!xo(rd, vd)) { f |= 4; break; } } s = i + 1; } return { f, d: uni }; }
function adjacentQuantRun(src: string, held = 0): number {
  let run = 0; let peak = 0; let lastAtom = '';
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i] as string;
    if (c === '[') { i = skipClass(src, i); }
    // `\B` 零宽断言整体跳过：不计 run 也不隔断——x 流内部 n−1 个位置都成立，等价于空壳；`\b` 只在边界成立，当字面隔断
    else if (c === '\\' && src[i + 1] === 'B') { i += 1; continue; }
    // 类简写 `\d` `\w` `\s` 是可变单元，前后相连（量词另读）；其余转义是字面，落循环尾隔断
    else if (c === '\\' && (/^[pP]\{/u.test(src.slice(i + 1)) || /[dDwWsS]/u.test(src[i + 1] ?? ''))) { i += /^[pP]\{/u.test(src.slice(i + 1)) ? escapeLen(src, i) - 1 : 1; const q = quantAt(src, i + 1); if (q !== null) { i += q.len + (src[i + 1 + q.len] === '?' ? 1 : 0); if (q.variable) { run += 1; peak = Math.max(peak, run); lastAtom = ''; if (run >= MAX_ADJACENT_QUANTS || held > 0 && run >= 3) return MAX_ADJACENT_QUANTS; } } continue; }
    else if (c === '(' || c === '|') {
      const p = groupPrefixLen(src, i);
      // 环视 `(?=` `(?!` `(?<=` `(?<!` 与空分组 `(?:)` `()`、空分支 `(|)` `(?:|)` `(?<n>)` `(?<n>|)` 在回溯状态上不隔断——前后 `x+` 仍对同一串做乘积分配；整组跳过到配对 `)`
      const look = p === 2 ? /^[=!]/u.test(src.slice(i + 2)) : p === 4;
      const named = p > 2 && !look;
      if (c === '(') {
        const close = closeParen(src, i);
        // 体首 = 前缀之后；命名 `(?<n>` 的 groupPrefixLen 多 1 局部减 1；修饰符 `(?ims:` 须跳到 `:` 后（否则 bodyStart 落旗标字母当裸字面 → 硬隔断吞掉内部分支组）
        const bodyStart = i + 1 + p - (named || p === 4 ? 1 : 0) + (p === 2 && !look && /^[a-z-]*:/u.test(src.slice(i + 2, close)) ? src.slice(i + 2, close).indexOf(':') : 0);
        const gq = quantAt(src, close + 1);
        const lazy = gq !== null && src[close + 1 + gq.len] === '?';
        // 不隔断条件：环视；体可匹配空（canBeEmpty，含可空内层 / 反引 / `{0}` 原子）；
        // 或组后有 variable 量词（`)+` `)+?` `){1,2}?`——不论体空否，`(?:x)+?` 取 1 次即一个可消费可变单元，与 `x+` 同构）；
        // 或组后 `{0}`（定零次 = 零宽，不计 run）。组后 variable 量词计入 run。
        const bodyEmpty = (p <= 2 || named) && canBeEmpty(src, bodyStart);
        const quantVar = gq !== null && gq.variable;
        const quantZero = gq !== null && gq.min === 0;
        // 体首单项带可变量词且撑满体（(?:x+?) (?:(?:x)+?)）= 可变分配维度，与环视量化同构计 run
        const bw = src[bodyStart] === '[' ? skipClass(src, bodyStart) + 1 - bodyStart : src[bodyStart] === '\\' ? escapeLen(src, bodyStart) : 1; const bClose = src[bodyStart] === '(' ? closeParen(src, bodyStart) : bodyStart; const bq = quantAt(src, bClose + bw); const innerVar = !look && bq !== null && bClose + bw + bq.len + (src[bClose + bw + bq.len] === '?' ? 1 : 0) === close;
        // 分支组后接大重复（{25} {1,30} {12}{12}）：每次重复 2 种切法成 2^n 解空间，hasNestedQuantifier 只看 unbounded · variable 支只看 variable 两判据都放行——补计 run
        // 外层组无量词、体内含 |、体全带且直接子组带定数 {n≥4}：((x{2}|x{3}){25})z 外层 gq=null 两判据均不触发而 V8 真挂——视同外层带 {n} 走 n 折算；bodyAllQuantified 守住含裸字面体（(a(…){25})z 由内层第三支拒，外层不可整组跳过）
        const hasBar = /\|/u.test(src.slice(bodyStart, close)); const allQ = hasBar && bodyAllQuantified(src, bodyStart, close); const innerBig = gq === null && allQ ? innerFixed(src, bodyStart, close) : 0;
        // 前置后顾 `(?<=)` 空体不置 held（close===bodyStart）· `(?<=())` 空捕获组体非空置 held——同义不同判是历史口径（锁 null），V8 等价 3.0s 均不挂，归所有者
        // 环视体裸 x+ 流（x+x+x(?=x+x+x+x+y)y）：环视自身 gq=null 总闸不进——递归取环视体峰值 lk：主体有 run/peak 时 lk≥4 直接拒（(?=4)x 主体 0 维 N=300 0ms 不拒），否则并入主 run 合并 ≥6 拒；嵌套环视 (?=(?=…)) 经递归同闸
        if (look) { const saved = heldOut; heldOut = 0; const lk = adjacentQuantRun(src.slice(bodyStart, close), held); const innerHeld = heldOut; heldOut = saved; if (lk >= 4 && p !== 4) return MAX_ADJACENT_QUANTS; if (p !== 4) { run += lk; peak = Math.max(peak, run); if (run >= MAX_ADJACENT_QUANTS) return MAX_ADJACENT_QUANTS; if (innerHeld > 0) { held = 1; heldOut = 1; } } else if (run >= 3) return MAX_ADJACENT_QUANTS; else if (run === 0 && (lk > 0 || innerHeld > 0) || close > bodyStart && (src[i + 3] === '!' || lookHitsMain(src, close, bodyStart))) { held = 1; heldOut = 1; } }
        if (!look && bodyEmpty && /[=(]/u.test(src.slice(bodyStart, close)) && adjacentQuantRun(src.slice(bodyStart, close), held) >= 0 && heldOut > 0) { held = 1; heldOut = 1; }
        if (!look && gq === null && innerVar && !/[|^$]/u.test(src.slice(bodyStart, close)) && !src.slice(bodyStart, close).includes('\b') && !src.slice(bodyStart, close).includes('\B')) { run += Math.max(1, adjacentQuantRun(src.slice(bodyStart, close), held)); peak = Math.max(peak, run); if (run >= MAX_ADJACENT_QUANTS || held > 0 && run >= 2) return MAX_ADJACENT_QUANTS; i = close; continue; } if (look || bodyEmpty || quantVar || quantZero || innerVar || innerBig >= 4 || (gq !== null && !gq.variable)) {
          // 分支组定数/有界重复（{25} {1,30} {12}{12} {10}x+×4）V8 指数回溯而两判据都放行：按重复数 n 折算计 run（n≥20 直接满 · n≥4 每 4 次≈1 单元 · n<4 计 1；N=100/150 实测拐点 {20}）
          const lw = leafVar(src, bodyStart, close); if (innerVar || innerBig >= 4 || gq !== null && (quantVar || hasBar || lw > 0) || !look && gq === null && allQ) { const inn = allQ || lw > 0 ? innerFixed(src, bodyStart, close) : 0; const up = gq !== null ? gq.variable ? Number(/^\{\d+,(\d+)\}/u.exec(src.slice(close + 1))?.[1] ?? 0) : gq.min : 0; const n = gq !== null && (hasBar || lw > 0) ? Math.max(gq.min, up, inn) : innerBig; const aq = bodyAllQuantified(src, bodyStart, close); const oh = lw > 0 ? ovl(src, bodyStart, close).f : 0; const ql = (oh & 1) !== 0; const qq = aq || ql || lw === 1 && (oh & 2) !== 0; const cnt = gq !== null && lw > 0 && (aq || (ql || n >= 2 && (oh & 2) !== 0) && (lw === 1 || (oh & 4) === 0)) ? Math.max(1, leafNum(src, bodyStart, close)) : 1; const nm = (gq !== null && inn >= 4 && up > 0 ? up * inn : n) * cnt; run += nm >= 20 ? 6 : gq !== null && lw === 1 && nm >= 4 ? (qq ? 6 : nm >> 2) : gq !== null && lw === 2 && nm >= 14 ? 6 : nm >= 4 ? nm >> 2 : gq !== null && lw === 1 ? (qq ? nm : 1) : 1; peak = Math.max(peak, run); if (run >= MAX_ADJACENT_QUANTS) return MAX_ADJACENT_QUANTS; } i = close + (gq !== null ? gq.len + (lazy ? 1 : 0) : 0); continue; }
        // 组后无量词但体内每个原子都带量词（(x+\d?) (x{2}x?) (x{2}x{3}) (\p{L}+\p{L}?)）：与前后 x 流做分配，不隔断计 1 run；体内有裸字面（(?:(?:x)+?a)）仍隔断
        if (gq === null && bodyAllQuantified(src, bodyStart, close)) { run += /\)[{+*]/u.test(src.slice(bodyStart, close)) ? Math.max(1, adjacentQuantRun(src.slice(bodyStart, close), held)) : 1; peak = Math.max(peak, run); if (run >= MAX_ADJACENT_QUANTS || held > 0 && run >= 2) return MAX_ADJACENT_QUANTS; i = close; continue; }
      }
      i += p; run = 0; continue;
    }
    // 其余转义（`\n` `\.` `\1`）是字面：跳到被转义字符，量词 `{0}` 时由循环尾判零宽不隔断，否则隔断
    else { i += c === '\\' ? escapeLen(src, i) - 1 : 0; }
    const q = quantAt(src, i + 1);
    // 原子后 `{0}` 定零次 = 零宽：不计 run 也不隔断，与分组 `(){0}` 同口径；`{0,0}` `{n,n}` 有逗号 variable=true 走下方计 run 支（`quantAt` 按有无逗号判）；`?` `*` `{0,n}` 是 variable 须计 run
    if (q !== null && q.min === 0 && !q.variable) { i += q.len + (src[i + 1 + q.len] === '?' ? 1 : 0); continue; }
    if (q !== null && q.variable) { run += 1; peak = Math.max(peak, run); lastAtom = src[i - 1] === '\\' ? '' : src[i]; i += q.len + (src[i + 1 + q.len] === '?' ? 1 : 0); if (run >= MAX_ADJACENT_QUANTS || held > 0 && run >= 3) return MAX_ADJACENT_QUANTS; continue; }
    // 固定量词 `{n}` 整体跳过（含懒惰 `?`）不隔断不计 run——原子与相邻可变单元同字符时 V8 把定长切片纳入分配乘积，与 `{0}` 零宽同口径
    if (q !== null) { i += q.len + (src[i + 1 + q.len] === '?' ? 1 : 0); continue; }
    // 裸字面与前一可变单元同字符且紧接环视（x+x+x(?=x+x+x+x+y)y）：不隔断反计 1 段——环视体末尾异字符失败时 V8 枚举主体 × 环视全部切点，合并 ≥6 段挂死（N=200 >60s）；异字符 / 非环视仍归零
    if (run > 0 && lastAtom === src[i] && src[i + 1] === '(' && (groupPrefixLen(src, i + 1) === 2 && /^[=!]/u.test(src.slice(i + 3)) || groupPrefixLen(src, i + 1) === 4)) run += 1; else run = 0;
  }
  return peak;
}
/** 高风险回溯形态判据：嵌套/选择分支量词、被量词修饰的反向引用、无分组连续多重量词（re: 与裸串共用） */
// 顶层入口清零 heldOut：模块级回传变量跨调用残留防护
export function RISKY_BODY(source: string): boolean { heldOut = 0; return hasNestedQuantifier(source) || adjacentQuantRun(source) >= MAX_ADJACENT_QUANTS; }

export function sourceRisk(source: string): 'long' | 'risky' | null {
  if (source.length > MAX_BODY) return 'long';
  return RISKY_BODY(source) ? 'risky' : null;
}

const overlongWarned = new Set<string>();
export function warnOverlong(body: string, decision = '超长行不判（按不命中兜底）'): void {
  const key = `${decision}\u0000${body}`;
  if (overlongWarned.has(key)) return;
  overlongWarned.add(key);
  console.warn(`[seal] 候选串超长（>${MAX_REGEX_INPUT} 字符），${decision}：${body.slice(0, 60)}`);
}

const REGEX_INTENT = /[\\^$()\[\]{}|+?]/u;
export interface LegacyWrapped { source: string; flags: string }

/** 旧式 /body/flags 兼容解析（含空旗 /body/）；不合规或高风险返 null */
export function parseLegacyWrapped(m: string): LegacyWrapped | null {
  if (isRegexPrefixed(m)) return null;
  const g = WRAPPED_SHAPE.exec(m);
  if (g === null) return null;
  const source = g[1] as string;
  const flags = g[2] as string;
  if (!REGEX_FLAGS.test(flags) || new Set(flags).size !== flags.length) return null;
  if (sourceRisk(source) !== null) return null;
  try { new RegExp(source, flags); } catch { return null; }
  return { source, flags };
}
export function legacyRegexShape(m: string): boolean { return parseLegacyWrapped(m) !== null; }

const legacyWarned = new Set<string>();
export function warnLegacyRegex(scope: string, m: string): void {
  if (legacyWarned.has(m)) return;
  const w = parseLegacyWrapped(m);
  if (w === null) return;
  if (w.flags === '' && !REGEX_INTENT.test(w.source)) return;
  legacyWarned.add(m);
  console.warn(`[seal] ${scope} 的匹配串形如 /body/flags（${m.slice(0, 60)}）：不再拆成 body+flags——内容规则按整串解释，敏感清单按旧正则解释（兼容，fail-closed）；如需正则请用 re:/body/flags`);
}

export class WrappedRegexError extends Error {
  constructor(message: string) { super(message); this.name = 'WrappedRegexError'; }
}
export interface WrappedPattern { source: string; flags: string }

const MODIFIER_GROUP = /\(\?(?:-?[ims]+)+:/u; export function nodeVersionHint(source: string): string {
  if (!MODIFIER_GROUP.test(source)) return '';
  return `——若用了 (?-i:…) 等内联修饰组，需 Node ≥23（本仓 engines 要求 ≥24）；当前 Node ${process.versions.node}`;
}

/** 仅裸 `re:` 或 `re:/…` 算正则声明，其余（如 `re:port/x`）按字面 */
export function isRegexPrefixed(pattern: string): boolean {
  return pattern === RE_PREFIX || pattern.startsWith(RE_PATH_PREFIX);
}

/** 解析 re:/body/flags；非正则返 null，畸形/超长/高风险/编不出抛 WrappedRegexError */
export function parseWrapped(pattern: string): WrappedPattern | null {
  if (!isRegexPrefixed(pattern)) return null;
  const rest = pattern.slice(RE_PREFIX.length);
  if (!rest.startsWith('/')) throw new WrappedRegexError(`re: 正则须紧跟 /（形如 re:/body/flags）：${pattern}`);
  const m = WRAPPED_SHAPE.exec(rest);
  if (m === null) {
    if (EMPTY_BODY_SHAPE.test(rest)) throw new WrappedRegexError(`re: 正则 body 为空：${pattern}`);
    throw new WrappedRegexError(`re: 正则形态应为 re:/body/flags：${pattern}`);
  }
  const source = m[1] as string;
  const flags = m[2] as string;
  if (!REGEX_FLAGS.test(flags) || new Set(flags).size !== flags.length) {
    throw new WrappedRegexError(`re: 正则旗标非法：${flags}（须为 dgimsuvy 且不重复）——若本想写路径，去掉 re:：${pattern}`);
  }
  const risk = sourceRisk(source);
  if (risk === 'long') throw new WrappedRegexError(`re: 正则 body 过长（>${MAX_BODY} 字符），请改写：${pattern.slice(0, 60)}…`);
  if (risk === 'risky') throw new WrappedRegexError('re: 正则含嵌套量词、选择分支量词、反向引用或连续多重量词（≥6），可能指数回溯，请改写');
  try { new RegExp(source, flags); } catch (e) {
    throw new WrappedRegexError(`re: 正则无法编译：${pattern}（${(e as Error).message}）${nodeVersionHint(source)}`);
  }
  return { source, flags };
}

/** 旗标合并（去 g/y、去重、空则回落 i；loader 与 engine 共用） */
export function mergeFlags(...parts: string[]): string {
  return [...new Set(parts.join('').replace(/[gy]/gu, ''))].join('') || 'i';
}

export function compileWrapped(w: WrappedPattern, extra = ''): RegExp | null {
  try { return new RegExp(w.source, [...new Set(w.flags + extra)].join('')); } catch { return null; }
}

/** re: 声明在候选串上的判定；非正则返 null，不可用或超长按 bad（拒绝类传 true） */
export function wrappedHit(pattern: string, value: string, bad: boolean): boolean | null {
  if (!isRegexPrefixed(pattern)) return null;
  try {
    const w = parseWrapped(pattern);
    if (w === null) return bad;
    if (value.length > MAX_REGEX_INPUT) { warnOverlong(w.source, bad ? '拒绝类清单按命中处理（fail-closed）' : '按不命中处理'); return bad; }
    const re = compileWrapped(w, 'i');
    return re === null ? bad : re.test(value);
  } catch { return bad; }
}
