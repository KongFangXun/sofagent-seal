// args — 零依赖参数解析：`--k v` / `--k=v` / 布尔旗 / 可重复旗 / `-` 位置参数 / 未知旗报错
// 只认调用方声明的旗；未知旗一律抛错（静默忽略会把拼写错误变成「审计了一个空 diff」）。
import { existsSync, statSync } from 'node:fs';
export interface ArgSpec { bool?: string[]; value?: string[]; multi?: string[]; once?: string[]; allowDashPositional?: boolean }
export interface Args { opts: Record<string, string | true>; multi: Record<string, string[]>; positionals: string[] }

/** 解析 argv / parse argv. 位置参数里的 `-` 单独保留（stdin 标记），其余以 `-` 开头的短旗视为未知旗。 */
export function parseArgs(argv: string[], spec: ArgSpec = {}): Args {
  const bool = new Set(spec.bool ?? []);
  const value = new Set(spec.value ?? []);
  const multi = new Set(spec.multi ?? []);
  const once = new Set(spec.once ?? []);
  const opts: Record<string, string | true> = {};
  const many: Record<string, string[]> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] as string;
    if (a === '-') { positionals.push(a); continue; }
    if (!a.startsWith('-')) { positionals.push(a); continue; }
    if (!a.startsWith('--')) throw new Error(`未知旗：${a}（只支持 --name / --name=value）`);
    const eq = a.indexOf('=');
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (name === '') throw new Error('空旗名：--');
    if (bool.has(name)) {
      if (eq !== -1) throw new Error(`布尔旗 --${name} 不接受取值`);
      opts[name] = true;
      continue;
    }
    if (!value.has(name) && !multi.has(name)) throw new Error(`未知旗：--${name}`);
    let v: string;
    if (eq !== -1) v = a.slice(eq + 1);
    else {
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`旗 --${name} 缺少取值`);
      // 取值以 `--` 开头会被误判成下一面旗：不吞旗，提示改用 `--name=值` 等值形
      if (next.startsWith('--')) throw new Error(`旗 --${name} 缺少取值（取值以 -- 开头时请用 --${name}=<值> 等值形）`);
      v = next;
      i += 1;
    }
    // 可重复旗累积成数组；重复的取值是该维度的事实序列，不能被静默覆盖成最后一条。
    // once 旗是单值事实：重复给出即用法错——静默只取末值会把前一条危险事实藏掉。
    if (multi.has(name)) (many[name] ??= []).push(v);
    else {
      if (once.has(name) && typeof opts[name] === 'string') throw new Error(`旗 --${name} 重复给出：单值事实不得重复（多次记录请分次调用），不静默只取末值`);
      opts[name] = v;
    }
  }
  const badPos = positionals.filter((p) => p !== '-' || !spec.allowDashPositional);
  if (badPos.length > 0) throw new Error(spec.allowDashPositional ? `多余位置参数：${badPos.join(', ')}（位置参数仅支持 - 表示 stdin）` : `多余位置参数：${badPos.join(', ')}（本命令不接受位置参数）`);
  return { opts, multi: many, positionals };
}

/** 取字符串旗 / string flag */
export const str = (a: Args, k: string): string | undefined => (typeof a.opts[k] === 'string' ? (a.opts[k] as string) : undefined);

/** 取数值旗（非数即抛，避免悄悄截成 0；空串 / 纯空白同样抛——`Number('')===0` 会把漏值洗成 0）/ numeric flag, throws on non-numeric or blank */
export function num(a: Args, k: string): number | undefined {
  const raw = str(a, k);
  if (raw === undefined) return undefined;
  const n = raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`旗 --${k} 需要非负整数：${raw}`);
  return n;
}

/** 布尔旗是否出现 / boolean flag presence */
export const has = (a: Args, k: string): boolean => a.opts[k] === true;

/** 取可重复旗的全部取值（未出现即空数组）/ all values of a repeatable flag */
export const list = (a: Args, k: string): string[] => a.multi[k] ?? [];

/** 枚举值旗：拼错即抛（静默返空集会把「零记录」洗成「没问题」）/ enum-valued flag, throws on unknown member */
export function enumFlag<T extends string>(a: Args, k: string, allowed: readonly T[]): T | undefined {
  const v = str(a, k);
  if (v === undefined) return undefined;
  if (!allowed.includes(v as T)) throw new Error(`旗 --${k} 取值非法：${v}（须为 ${allowed.join('/')} 之一）`);
  return v as T;
}

/** `--cwd` 自证存在且是目录：不存在时让下游 git/fs 去 ENOENT 会把归因错装到 git 头上，或静默 rc=0 / assert --cwd exists and is a directory */
export function assertCwd(cwd: string): void {
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`--cwd 不存在：${cwd}`);
}
