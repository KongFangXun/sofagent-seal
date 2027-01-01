// help — 子命令 usage：旗标清单由 ArgSpec 机械生成，描述住 data/cli-help.json（防漂移）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArgSpec } from './args.js';

interface HelpText { usage: string; summary: string; flags: Record<string, string> }
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

/** 包版本 / package version */
export const versionOf = (r: string): string => (readJson(join(r, 'package.json')) as { version: string }).version;

/** 渲染子命令 usage；顺序 bool → value → multi，累积语义只在分组标题里说 */
export function renderHelp(cmd: string, spec: ArgSpec, pkgRoot: string): string {
  const t = (readJson(join(pkgRoot, 'data', 'cli-help.json')) as Record<string, HelpText>)[cmd];
  if (t === undefined) return `[seal] 无 ${cmd} 的 help 文本\n`;
  const block = (label: string, names?: string[], exclude?: string[]): string => {
    const kept = (names ?? []).filter((n) => !(exclude ?? []).includes(n));
    if (!kept.length) return '';
    const rows = [...kept].sort().map((n) => `  --${n}${' '.repeat(Math.max(1, 18 - n.length))}${t.flags[n] ?? ''}`);
    return `\n${label}\n${rows.join('\n')}`;
  };
  const onceNames = spec.once ?? [];
  return [`用法 / Usage: ${t.usage}`, '', t.summary, block('开关 / bool', spec.bool),
    block('取值 / value（普通单值）', spec.value, onceNames),
    block('单值 / once（重复给出报错）', onceNames),
    block('多值 / multi（可重复累积）', spec.multi),
    '', '--help 单独用接受（seal <cmd> --help）；与别的旗标混用按用法错误。版本用 seal --version。'].join('\n');
}
