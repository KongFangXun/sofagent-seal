// scope — 审计范围一等公民：通配 + 任务边界 / audit scope as a first-class value: globs + task boundaries
// 范围定义权收归一处：规则只问 inScope/taskOf，不各自解释「哪些路径算本次审计」。

export interface TaskBoundary {
  id: string;
  paths: string[];
}

export interface AuditScope {
  include: string[];
  exclude: string[];
  tasks?: TaskBoundary[];
}

/** 编译缓存：匹配发生在每条规则 × 每个路径上，重复编译是纯浪费 */
const compiled = new Map<string, RegExp>();

/** 路径归一：NFC → 反斜杠 → 斜杠、折叠 `//`、去前导 `./`、去尾 `/`、上跳消段 / normalize a path for matching */
export function normalizePath(p: string): string {
  const s = p.normalize('NFC');
  const abs = s.startsWith('/');
  const out: string[] = [];
  for (const seg of s.replace(/\\/gu, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { out.pop(); continue; } // 上跳消段：`notes/p/../x` 归一到 x，免得域判定被绕
    out.push(seg);
  }
  return (abs ? '/' : '') + out.join('/');
}

/** glob → 正则源码：`**` 跨层、`*` 不跨 `/`、`?` 单字符 */
function globSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 1;
        if (glob[i + 1] === '/') { i += 1; out += '(?:[^/]+/)*'; } // `**/` 可匹配零层
        else out += '.*';
      } else out += '[^/]*';
      continue;
    }
    if (c === '?') { out += '[^/]'; continue; }
    out += c.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  }
  return out;
}

/**
 * 编译单条 glob / compile one glob. 前导 `!` 的取反是**集合补**：`compileGlob('!x').test(p)` 为真 ⇔ p 不匹配 x—— 返回的是补集正则而非「带否定标记的正则」，调用方据此直接判命中即可。 大小写：`u`+`i`，`i`
 * 按 JS 简单大小写折叠（含非 ASCII 简单对，与 docs/16-surfaces.md §6「恒并 i」对齐）。 pattern 与 path 同做 NFC（normalizePath 已做），NFD 形式的 `cafe\u0301` 不能绕过 NFC 声明。
 */
export function compileGlob(pattern: string): RegExp {
  const hit = compiled.get(pattern);
  if (hit) return hit;
  const negated = pattern.startsWith('!');
  const body = negated ? pattern.slice(1) : pattern;
  if (body === '') throw new Error(`glob 模式为空："${pattern}"`);
  const src = globSource(normalizePath(body).normalize('NFC'));
  const re = negated ? new RegExp(`^(?!(?:${src})$)[\\s\\S]*$`, 'iu') : new RegExp(`^${src}$`, 'iu');
  compiled.set(pattern, re);
  return re;
}

/** 列表求值：后写覆盖先写（gitignore 心智）。取反项返回的是补集正则，故「不成立」才算命中排除 */
function evaluate(patterns: string[], path: string): boolean | null {
  let verdict: boolean | null = null;
  for (const pattern of patterns) {
    const matched = compileGlob(pattern).test(path);
    if (pattern.startsWith('!')) {
      if (!matched) verdict = false;
    } else if (matched) verdict = true;
  }
  return verdict;
}

/** 是否在审计范围内：exclude 优先否决；include 为空 = 全含 / is path in scope */
export function inScope(scope: AuditScope, path: string): boolean {
  const p = normalizePath(path);
  if (evaluate(scope.exclude, p) === true) return false;
  if (scope.include.length === 0) return true;
  return evaluate(scope.include, p) === true;
}

/**
 * 路径归属的任务 id（无任务边界或不在任何任务内 → null）/ owning task id or null. 越权判定由调用方做：`taskOf(scope, p) !== 当前任务 id` 即跨任务写。 多条边界重叠时取最具体者（模式段数最多）——`src/a/**` 压过
 * `src/**`。 **同深度时按 `scope.tasks` 数组顺序决胜（先出现者胜，`depth > best.depth` 是严格大于）**： 注释曾写「避免顺序即策略」，与实现相反——深度只分高下、不分先后，同深度仍是顺序说了算。
 * 要让同深度可预测，请把边界写成不同深度，或在声明里只留一条能匹配该路径的边界。
 */
export function taskOf(scope: AuditScope, path: string): string | null {
  if (!scope.tasks || scope.tasks.length === 0) return null;
  const p = normalizePath(path);
  let best: { id: string; depth: number } | null = null;
  for (const task of scope.tasks) {
    for (const pattern of task.paths) {
      if (pattern.startsWith('!') || !compileGlob(pattern).test(p)) continue;
      const depth = pattern.split('/').length;
      if (!best || depth > best.depth) best = { id: task.id, depth };
    }
  }
  return best ? best.id : null;
}
