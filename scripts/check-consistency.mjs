#!/usr/bin/env node
/**
 * 跨文件一致性检查 / Cross-file consistency checks
 *
 * 设计原则：只做判据确定的检查。启发式（如「N 个」后面的枚举计数）一律不做——
 * 正则不知道换行，也不知道量词的语法角色，强判必假红。
 * Deterministic checks only. Heuristic counting is excluded by design:
 * regex cannot see line breaks or tell a counter from a quantifier.
 *
 * 检查项 / Checks
 *   1. `xxx.md §N`  引用的节号在该文件内存在（`## N.` 标题；**剥 ``` 围栏后判**——围栏内的假节不算）
 *   2. `xxx.md:N` · `xxx.ts:N[-M]` 引用的行号 / 区间不越界（`.ts` 含 `src/` 与 `test/` 件；扩展名大小写通吃，负行号 / 0 由越界护闸抓红）
 *   3. 每张表的行列数与表头一致（两版 README 同受此查）
 *   4. CHANGELOG.md 与 changelog/ 里的 commit hash 在本仓真实存在：匹配前先剥零宽分隔符；分类口径见 `scripts/anchor-classify.mjs`。
 *      反引号 7–63 位 hex 判 commit；64 位豁免为 sha256 锚；裸写 39·40·41 位且含 hex 字母判 commit；
 *      纯数字散文、<7 / >64 / 其他长度不判。本仓 `CHANGELOG.md` 已有 commit 引用被本查核验；命中数不写死，以当轮输出为准
 *   5. **两版 README**（`README.md` 与 `README_CN.md`）引用的仓内路径真实存在——五形态全收：
 *      `[x](path)` · `[x](path "title")` · `<a href="path">` · 引用式 `[x]: path` · 反引号路径（含 `/` 才算路径）
 *   6. 五命令旗标对账：`data/cli-help.json` 与 `src/cli/*.ts` 的 parseArgs 注册
 *      双向一致 + 描述层齐全（漏列/多列/非零退出各报错）
 *   7. src 规模硬线：生产 src 下 .ts 的 SLOC 总量 ≤ 5,300（空行与整行注释不计入，测试件 `.test.ts` 不占预算；
 *      统计面仅 `.ts`，不含 `.mts/.cts/.js`；5,300 是总量上限而非单文件上限。扩展统计面须同步本注释与 §3 硬线）
 *
 * 不做 / Not done：裸 `§N` 解析——同文件承接与跨文件承接在同一形态里，正则分不清。
 *
 * 退出码 / Exit codes: 0 通过 · 1 有错 · 2 环境不可用
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, basename, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { classifyAnchor, stripZeroWidth } from './anchor-classify.mjs';

// 仓根按本件位置定（非 CWD）：从子目录或别处调用都扫同一棵树。
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/u, '');
const SKIP = new Set(['.git', 'node_modules']);
const errs = [];
const add = (file, line, msg) => errs.push({ file: relative(root, file), line, msg });

/** 递归收集 Markdown / Collect markdown files recursively. */
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const files = walk(root);
const cache = new Map();
const text = (f) => {
  if (!cache.has(f)) cache.set(f, readFileSync(f, 'utf8'));
  return cache.get(f);
};
/**
 * 剥掉围栏块：围栏内的 `## N.` 是代码示例不是节，不能当节号证据（否则假节能让死引用过闸）。
 * 逐行状态机（CommonMark 口径）：开栏行 ≤3 空格缩进 + ≥3 个 ` 或 ~；闭合行须同字符且长度 ≥ 开栏；
 * 未闭合的围栏剥到文末。此前的单正则只认顶格 ``` 配对——缩进围栏 / ~~~ / 四反引号包三 / 未闭合围栏
 * 四种形态都剥不净（对抗复核实测：围栏内 `## 9.` 被另一文档引用，仍 OK 假绿）。
 */
const stripFences = (s) => {
  const lines = s.split('\n');
  const out = [];
  let fence = null; // { ch, len }
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!fence) {
      if (m) {
        fence = { ch: m[1][0], len: m[1].length };
        continue;
      }
      out.push(line);
      continue;
    }
    // 闭合栏：同字符、长度 ≥ 开栏、后面只能跟空白（CommonMark：闭合栏不许带 info string）
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
  }
  return out.join('\n');
};
const prose = (f) => {
  const k = `${f}#prose`;
  if (!cache.has(k)) cache.set(k, stripFences(text(f)));
  return cache.get(k);
};


// 文件名索引：裸名引用（如 `README.md`）靠它定位，重名即报歧义。
// Bare-name references resolve through this index; duplicates are an ambiguity error.
const byName = new Map();
for (const f of files) {
  const b = basename(f);
  if (!byName.has(b)) byName.set(b, []);
  byName.get(b).push(f);
}

const resolveRef = (ref) => {
  const atRoot = join(root, ref);
  if (files.includes(atRoot)) return [atRoot];
  if (ref.includes('/')) return [];
  return byName.get(ref) ?? [];
};

/**
 * `.ts` 引用存在性 + 大小写敏感复核。APFS/NTFS 默认不区分大小写，`APPROVAL.TS` 会解析到
 * `approval.ts`——若只靠 existsSync，大小写 typo 会借 FS 不敏感漏过。目录内实名与
 * 引用名逐字不符即报「大小写不符」，并给出磁盘实名。
 */
const tsRefHit = (rel) => {
  const p = join(root, rel);
  if (!existsSync(p)) return { ok: false, reason: '文件不存在' };
  const dir = dirname(p);
  const base = basename(p);
  let entries;
  try { entries = readdirSync(dir); } catch { return { ok: true }; }
  if (!entries.includes(base)) {
    const real = entries.find((e) => e.toLowerCase() === base.toLowerCase());
    return { ok: false, reason: `文件名大小写不符（磁盘实名 ${real ?? '?'}）` };
  }
  return { ok: true };
};

// ---------- 检查 1 / 2：节号与行号引用 ----------
for (const f of files) {
  const lines = text(f).split('\n');
  lines.forEach((raw, i) => {
    const l = raw.replace(/`/g, ''); // 反引号包裹的引用同样要查
    for (const m of l.matchAll(/([A-Za-z0-9_.\-/]+\.md)\s*§(\d+)/g)) {
      const hits = resolveRef(m[1]);
      if (hits.length === 0) { add(f, i + 1, `引 ${m[1]} §${m[2]}：文件不存在`); continue; }
      if (hits.length > 1) { add(f, i + 1, `引 ${m[1]} §${m[2]}：文件名有 ${hits.length} 处，歧义`); continue; }
      if (!new RegExp(`^## ${m[2]}\\.`, 'm').test(prose(hits[0]))) {
        add(f, i + 1, `引 ${m[1]} §${m[2]}：该文件无此节`);
      }
    }
    for (const m of l.matchAll(/([A-Za-z0-9_.\-/]+\.md):(\d+)/g)) {
      const n = Number(m[2]);
      const hits = resolveRef(m[1]);
      if (hits.length === 0) { add(f, i + 1, `引 ${m[1]}:${n}：文件不存在`); continue; }
      if (hits.length > 1) continue; // 重名文件上行号无法判定，交给名称歧义那条
      const total = text(hits[0]).split('\n').length;
      if (n > total) add(f, i + 1, `引 ${m[1]}:${n}：越界（该文件 ${total} 行）`);
    }
    // `.ts` 行号 / 区间引用：文件须存在，起止行号落在文件行数内（区间写法 `11-17`）。
    // 此前只认 `.md:N`，docs 引 `src/surfaces/approval.ts:11-17` 是盲区；
    // 扩展名大小写通吃（`.TS`/`.tS` 同校），行号容许负号前缀——负行号 / 0 由 `start < 1` 护闸抓红。
    for (const m of l.matchAll(/([A-Za-z0-9_.\-/]+)\.([tT][sS]):(-?\d+)(?:-(-?\d+))?/g)) {
      const rel = `${m[1]}.${m[2]}`;
      const start = Number(m[3]);
      const end = m[4] === undefined ? start : Number(m[4]);
      const hit = tsRefHit(rel);
      if (!hit.ok) { add(f, i + 1, `引 ${rel}:${m[3]}：${hit.reason}`); continue; }
      const p = join(root, rel);
      const total = readFileSync(p, 'utf8').split('\n').length;
      if (start < 1 || start > total) add(f, i + 1, `引 ${rel}:${start}：越界（该文件 ${total} 行）`);
      else if (end > total) add(f, i + 1, `引 ${rel}:${start}-${end}：越界（该文件 ${total} 行）`);
      else if (end < start) add(f, i + 1, `引 ${rel}:${start}-${end}：区间反向（起 > 止）`);
    }
  });
}

// ---------- 检查 3：表格行列数一致 ----------
// 表头定了列数，表体每行必须同样多——多一列少一列都是渲染塌陷的前兆。
// Header fixes the column count; every body row must match, or the table renders broken.
for (const f of files) {
  const lines = text(f).split('\n');
  let head = null;
  let start = 0;
  lines.forEach((l, i) => {
    const isRow = l.trimStart().startsWith('|');
    if (!isRow) { head = null; return; }
    // 转义竖线 `\|` 属于单元格内容，不能当分隔符（否则 `\| xargs` 会虚增一列）
    // Escaped pipes stay inside the cell; splitting on them would invent a column.
    const cells = l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).length;
    if (head === null) {
      // 分隔行（|---|---|）只认结构，不当作表头
      if (/^\|[\s:|-]+\|$/.test(l.trim())) return;
      head = cells;
      start = i + 1;
      return;
    }
    if (/^\|[\s:|-]+\|$/.test(l.trim())) return;
    if (cells !== head) add(f, i + 1, `表格列数 ${cells} ≠ 表头 ${head}（表头在第 ${start} 行）`);
  });
}

// ---------- 检查 5：README 引用的仓内路径真实存在 ----------
// 只认含 `/` 的路径：`seal-tools.json` 是清单文件名不是仓内件，不该被要求存在。
// Only paths containing "/" are checked: bare filenames like `seal-tools.json` are not repo files.
// **两版 README 各跑一次**：只查 README.md 时 README_CN.md 的死链无人管（对抗复核实测：给 README_CN.md 加两个
// 死链仍 `OK 一致性 …` rc=0）。README_CN.md 缺席时出声跳过，不静默——静默跳过等于把「没查」记成「查过了」。
const READMES = ['README.md', 'README_CN.md'];
for (const name of READMES) {
  const readme = join(root, name);
  if (!existsSync(readme)) {
    console.log(`not-measured ${name} 不存在：其仓内路径引用未查`);
    continue;
  }
  const body = text(readme);
  const seen = new Set();
  const candidates = [];
  // 链接目标 / link targets（含带标题形态 `[x](path "title")`）
  for (const m of body.matchAll(/\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) candidates.push(m[1]);
  // 尖括号形态 `[x](<path with spaces>)`：空格是路径的一部分，不是分隔符
  for (const m of body.matchAll(/\]\(<([^>]+)>\)/g)) candidates.push(m[1]);
  // HTML 锚 / anchor tags：先取整个 <a …> 标签，再在标签内取**首个** href。
  // 旧写法 `<a\s+[^>]*href=` 的 `[^>]*` 贪婪——双 href 时跳过首个取最后一个，活链盖住死链；
  // 且不认 `href = "x"`（等号两侧空白，HTML 合法）。单引号 / 双引号 / 无引号三种值形态都收。
  for (const tag of body.matchAll(/<a\s[^>]*>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/i.exec(tag[0]);
    if (href) candidates.push(href[1] ?? href[2] ?? href[3]);
  }
  // 引用式链接定义 / reference-style link definitions
  for (const m of body.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) candidates.push(m[1]);
  // 反引号路径 / backticked paths
  for (const m of body.matchAll(/`([A-Za-z0-9_.\-/]+\/[A-Za-z0-9_.\-/]+)`/g)) candidates.push(m[1]);
  for (const p of candidates) {
    if (seen.has(p)) continue;
    seen.add(p);
    if (/^[a-z]+:\/\//i.test(p) || p.startsWith('#')) continue;
    // 站内绝对路径（/docs/x.md）在仓内 README 里要么是死链要么是某台机器的本地路径——两者都不该出现，不再跳过；
    // 外链（http(s):// · mailto:）与页内锚（#x）照旧不查。
    if (p.startsWith('/')) { add(readme, 0, `${name} 引用了站内绝对路径（仓 README 须用相对路径）：${p}`); continue; }
    if (p.startsWith('..')) { add(readme, 0, `${name} 引用了仓外相对路径（README 须自含）：${p}`); continue; }
    if (!existsSync(join(root, p))) add(readme, 0, `${name} 引用的路径不存在：${p}`);
  }
}

// ---------- 检查 4：changelog 里的 commit hash ----------
let gitOk = true;
let shallow = false;
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' });
  shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim() === 'true';
} catch {
  gitOk = false;
}
// 浅克隆只带最新一次提交：查不到是「没拉到」而不是「不存在」，记 not-measured 而不是报错。
// A shallow clone cannot tell "absent" from "not fetched": count it as not-measured.
let unmeasured = 0;
if (!gitOk) {
  console.log('not-measured 非 git 工作区：commit hash 检查跳过');
} else {
  const verifyCommit = (f, hash) => {
    try {
      execFileSync('git', ['cat-file', '-e', `${hash}^{commit}`], { cwd: root, stdio: 'ignore' });
    } catch {
      if (shallow) { unmeasured++; return; }
      add(f, 0, `commit ${hash} 在本仓不存在`);
    }
  };
  for (const f of files.filter((p) => { const rel = relative(root, p); return rel.startsWith('changelog/') || rel === 'CHANGELOG.md'; })) {
    // 先剥零宽分隔符：ZWSP 等把 40 hex 断成两段会两侧都不命中；剥后拼回 token 再分类。
    const body = stripZeroWidth(text(f));
    // 反引号（高信号）：7–63 位 hex 判 commit；64 位豁免为 sha256 锚；<7 / >64 不判（其他摘要类，不定性）。
    for (const m of body.matchAll(/`([0-9a-fA-F]+)`/g)) {
      if (classifyAnchor(m[1], true) === 'commit') verifyCommit(f, m[1]);
    }
    // 裸写（低信号）：仅 39 / 40 / 41 位且含 hex 字母才判 commit（纯数字串是编号/电话）；64 位豁免；其余不判。
    // 先剥反引号段避免重复命中。
    const bare = body.replace(/`[^`]*`/g, ' ');
    for (const m of bare.matchAll(/(?<![0-9a-fA-F])([0-9a-fA-F]{39,41})(?![0-9a-fA-F])/g)) {
      if (classifyAnchor(m[1], false) === 'commit') verifyCommit(f, m[1]);
    }
  }
}

// ---------- 检查 6：五命令旗标注册集 ↔ help 输出 ----------
// 注册表是唯一事实源：加旗不更新 help 必红，反过来 help 写了未注册的旗也红。
// The ArgSpec is the single source of truth: add a flag without updating help and this goes red.
const SPEC_FILES = { check: 'dist/cli/cmd-check.js', trail: 'dist/cli/cmd-trail.js', analyze: 'dist/cli/cmd-analyze.js', doctor: 'dist/cli/cmd-doctor.js', record: 'dist/cli/cmd-record.js' };
const SPEC_NAMES = { check: 'CHECK_SPEC', trail: 'TRAIL_SPEC', analyze: 'ANALYZE_SPEC', doctor: 'DOCTOR_SPEC', record: 'RECORD_SPEC' };
let specsLoaded = 0;
for (const [cmd, rel] of Object.entries(SPEC_FILES)) {
  const distPath = join(root, rel);
  if (!existsSync(distPath)) {
    // 未构建 ≠ 全查：同码不可区分会让发布证据失真，按错报
    add(join(root, 'dist'), 0, `旗标对账未执行：缺 ${rel}（先 node scripts/build.mjs）`);
    continue;
  }
  const mod = await import(pathToFileURL(distPath).href);
  const spec = mod[SPEC_NAMES[cmd]];
  if (spec === undefined) { add(join(root, rel), 0, `未导出 ${SPEC_NAMES[cmd]}`); continue; }
  const declared = new Set([...(spec.bool ?? []), ...(spec.value ?? []), ...(spec.multi ?? [])]);
  let out = '';
  try {
    out = execFileSync(process.execPath, [join(root, 'dist', 'cli.js'), cmd, '--help'], { cwd: root, encoding: 'utf8' });
  } catch (e) {
    add(join(root, 'src', 'cli.ts'), 0, `${cmd} --help 非零退出：${String(e.message).split('\n')[0]}`);
    continue;
  }
  const shown = new Set();
  for (const m of out.matchAll(/^ {2}--([a-z][a-z-]*)/gm)) shown.add(m[1]);
  const missing = [...declared].filter((f) => !shown.has(f)).sort();
  const extra = [...shown].filter((f) => !declared.has(f)).sort();
  if (missing.length > 0) add(join(root, 'data', 'cli-help.json'), 0, `${cmd}: help 漏列注册旗 ${missing.join(', ')}`);
  if (extra.length > 0) add(join(root, 'data', 'cli-help.json'), 0, `${cmd}: help 列出未注册旗 ${extra.join(', ')}`);
  // 旗名一致还不够：注册了旗却没写描述，help 会出行尾空白
  // Name parity is not enough: a registered flag without a description renders a blank help row.
  const texts = JSON.parse(readFileSync(join(root, 'data', 'cli-help.json'), 'utf8'));
  const flags = texts[cmd]?.flags ?? {};
  const noDesc = [...declared].filter((f) => typeof flags[f] !== 'string' || flags[f].trim() === '').sort();
  if (noDesc.length > 0) add(join(root, 'data', 'cli-help.json'), 0, `${cmd}: 注册旗缺描述 ${noDesc.join(', ')}`);
  // 反向：描述表里有、注册表里没有的键，属陈旧项
  const stale = Object.keys(flags).filter((f) => !declared.has(f)).sort();
  if (stale.length > 0) add(join(root, 'data', 'cli-help.json'), 0, `${cmd}: 描述表有未注册旗 ${stale.join(', ')}`);
  specsLoaded += 1;
}
if (specsLoaded > 0) console.log(`旗标对账 ${specsLoaded}/${Object.keys(SPEC_FILES).length} 命令`);

// ---------- 检查 7：src 规模硬线 SLOC ≤ 5,300 ----------
// 口径：生产 `src/**/*.ts`（测试件 `.test.ts` 不占预算；统计面仅 `.ts`，不含 `.mts/.cts/.js`；
// 5,300 是 src 总量上限，不是单文件上限）；空行与整行 `//` 注释不计入 SLOC。
// 此前这条硬线只写在 AGENTS.md，无脚本查——超限无人出声；现由本查收口，超限即红。
const SRC_LIMIT = 5300;
const srcRelFiles = readdirSync(join(root, 'src'), { recursive: true })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
let srcSLOC = 0;
for (const f of srcRelFiles) {
  const lines = readFileSync(join(root, 'src', f), 'utf8').split('\n');
  for (const line of lines) {
    if (/^\s*$/.test(line) || /^\s*\/\//.test(line)) continue;
    srcSLOC += 1;
  }
}
console.log(`src SLOC ${srcSLOC}/${SRC_LIMIT}（空行与整行注释不计入）`);
if (srcSLOC > SRC_LIMIT) errs.push({ file: 'src/', line: 0, msg: `src SLOC ${srcSLOC} 超硬线 ${SRC_LIMIT}（${srcSLOC - SRC_LIMIT} 行）：先精简再新增` });

// ---------- 输出 / Report ----------
if (unmeasured > 0) {
  console.log(`not-measured 浅克隆：${unmeasured} 个提交号无法验证（CI 用 fetch-depth: 0 取全历史）`);
}
if (errs.length === 0) {
  console.log(`OK 一致性 ${files.length} 份`);
  process.exit(0);
}
console.log(`FAIL ${errs.length} 项 · 扫描 ${files.length} 份`);
for (const e of errs) console.log(`${e.file}${e.line ? ':' + e.line : ''}  ${e.msg}`);
process.exit(1);
