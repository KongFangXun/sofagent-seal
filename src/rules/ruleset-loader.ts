// rules/ruleset-loader — 规则集装载（启停/覆盖）+ 内容 hash / load a ruleset: enable, disable, override, hash
// 规则集是「用哪几条法条」的声明，不是判据本体：本件只做筛选与指纹，不改规则内容。
// 形态固定为 {name, version, rules: "*" | string[], disabled: string[]}——`"*"` = 全启用。

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ruleHash } from './ruler-change.js';
import type { Rule, RuleSet } from './types.js';

export type { RuleSet } from './types.js';

/** 规则集指纹：名称 + 版本 + 启停面 + 每条规则内容 hash（改一字即变）/ ruleset fingerprint */
export function rulesetHash(ruleset: RuleSet): string {
  const body = {
    name: ruleset.name,
    version: ruleset.version,
    disabled: [...ruleset.disabled].sort(),
    rules: ruleset.rules.map((r) => ({ id: r.id, hash: ruleHash(r) })).sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
  return createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
}

/** 原始声明 → RuleSet（形状非法即抛：配置错不该被静默降级成「全绿」）/ parse a ruleset declaration */
export function loadRuleset(raw: unknown, rules: Rule[]): RuleSet {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('ruleset 必须是 JSON 对象');
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' && obj.name !== '' ? obj.name : 'seal-default';
  const version = typeof obj.version === 'number' && Number.isInteger(obj.version) ? obj.version : 1;

  // 启停面与选取面都不许静默降级：非数组 disabled、非串元素、显式空集一律抛——配置错不等于「全绿」
  if (obj.disabled !== undefined && !Array.isArray(obj.disabled)) throw new Error('ruleset.disabled 必须是规则 id 数组');
  const disabled = (obj.disabled ?? []) as unknown[];
  disabled.forEach((x, i) => {
    if (typeof x !== 'string') throw new Error(`ruleset.disabled 第 ${i} 个元素不是字符串（${typeof x}）：${String(x)}`);
    if (!rules.some((r) => r.id === x)) throw new Error(`disabled 含未知规则：${x}`);
  });

  let picked = rules;
  if (obj.rules !== undefined && obj.rules !== '*') {
    if (!Array.isArray(obj.rules)) throw new Error('ruleset.rules 必须是 "*" 或规则 id 数组');
    if (obj.rules.length === 0) throw new Error('ruleset.rules 为显式空集（拒绝全部规则 = 洗绿），不许装载');
    obj.rules.forEach((x, i) => {
      if (typeof x !== 'string') throw new Error(`ruleset.rules 第 ${i} 个元素不是字符串（${typeof x}）：${String(x)}`);
      if (!rules.some((r) => r.id === x)) throw new Error(`rules 含未知规则：${x}`);
    });
    const keep = new Set(obj.rules as string[]);
    picked = rules.filter((r) => keep.has(r.id));
  }

  const set: RuleSet = { name, version, rules: picked, disabled: disabled as string[], hash: '' };
  set.hash = rulesetHash(set);
  return set;
}

/** 从文件装载（唯一 IO 口）/ load a ruleset file */
export function loadRulesetFile(path: string, rules: Rule[]): RuleSet {
  return loadRuleset(JSON.parse(readFileSync(path, 'utf8')), rules);
}
