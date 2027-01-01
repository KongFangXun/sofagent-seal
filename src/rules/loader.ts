// rules/loader — 规则目录装载 + schema 校验 + 样例自检（match 必命中、notMatch 必不命中）
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isRegexPrefixed, MAX_BODY, mergeFlags, nodeVersionHint, parseWrapped, sourceRisk, warnLegacyRegex } from '../base/wrapped.js';
import { evaluateRule, flagParts } from './engine.js';
import type { DiffStats, DiffSubject, Rule, RuleError, Subject } from './types.js';

export type { RuleError } from './types.js';

export interface SelfCheckRow { id: string; kind: 'match' | 'notMatch'; sample: string; ok: boolean; detail: string }

const EVIDENCE = ['git-diff', 'hybrid', 'filesystem'];
const CLASSES = ['业务底线', '工程规范', '能力拐杖'];
const PRIORITIES = ['critical', 'warning', 'crutch'];
const TYPES = ['path-pattern', 'content-pattern', 'token-pattern', 'count-threshold', 'list-membership', 'enum-mode'];
const TARGETS = ['diff-path', 'added-content', 'removed-content', 'diff-stats', 'command', 'host', 'tool', 'text', 'mode', 'counter'];
const OPS = ['>', '>=', '<', '<=', '==', '!='];
const STATS_METRICS = ['filesChanged', 'addedLines', 'removedLines', 'bytesAdded'];
const GLOB_TARGETS = ['diff-path', 'host', 'tool'];
const DECODE_TARGETS = ['added-content', 'removed-content', 'text'];
const CONTENT_TARGETS = ['added-content', 'removed-content', 'text', 'command'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isStr);

/** 匹配串装载期校验：`re:` 与 rule.flags 合并编译；通配 target 裸串放行，内容 target 裸串按正则校验 */
function matcherError(rule: Rule, m: string): string | null {
  if (rule.ruleType === 'token-pattern' || rule.target === 'mode') return null;
  if (isRegexPrefixed(m)) {
    try {
      const w = parseWrapped(m);
      if (w === null) return `re: 正则无法编译：${m}${nodeVersionHint(m)}`;
      try { new RegExp(w.source, mergeFlags(w.flags, flagParts(rule).re)); } catch (e) {
        return `re: 正则与 rule.flags 合并后无法编译：${(e as Error).message}${nodeVersionHint(w.source)}`;
      }
      return null;
    } catch { return `re: 正则无法编译：${m}${nodeVersionHint(m)}`; } // re: 编不出 → 拒收
  }
  if (GLOB_TARGETS.includes(rule.target)) return null; // 字面/通配：匹配期解释，装载期不按正则拒收
  // 内容类裸串按正则源码：与 `re:` 共用同一套护栏（超长 / 嵌套或选择量词），不许带病进闸
  const risk = sourceRisk(m);
  if (risk === 'risky') return `匹配串含高风险回溯（嵌套量词 / 选择分支量词 / 反向引用 / 连续多重量词 ≥6），请改写：${m}`;
  if (risk === 'long') return `匹配串过长（>${MAX_BODY} 字符），请改写：${m}`;
  try { new RegExp(m); return null; } catch { return `匹配串无法编译为正则：${m}${nodeVersionHint(m)}`; }
}

/** 单条原始 JSON → Rule（非法字段进 errors，能修的部分不修：坏规则整条丢弃）/ validate one rule */
export function validateRule(raw: unknown, file: string): { rule: Rule | null; errors: RuleError[] } {
  const errors: RuleError[] = [];
  const bad = (field: string, message: string): void => { errors.push({ file, field, message }); };
  if (!isObj(raw)) {
    bad('', '规则必须是 JSON 对象');
    return { rule: null, errors };
  }
  for (const k of ['id', 'name', 'justification', 'evidenceMode', 'ruleClass', 'priority', 'ruleType', 'target', 'verdict']) {
    if (!isStr(raw[k])) bad(k, `缺少非空字符串字段 ${k}`);
  }
  if (!Number.isInteger(raw.number) || (raw.number as number) < 1 || (raw.number as number) > 99) {
    bad('number', 'number 必须是 1..99 的整数（全册唯一）');
  }
  if (isStr(raw.evidenceMode) && !EVIDENCE.includes(raw.evidenceMode)) bad('evidenceMode', `未知 evidenceMode：${raw.evidenceMode}`);
  if (isStr(raw.ruleClass) && !CLASSES.includes(raw.ruleClass)) bad('ruleClass', `未知 ruleClass：${raw.ruleClass}`);
  if (isStr(raw.priority) && !PRIORITIES.includes(raw.priority)) bad('priority', `未知 priority：${raw.priority}`);
  if (isStr(raw.ruleType) && !TYPES.includes(raw.ruleType)) bad('ruleType', `未知 ruleType：${raw.ruleType}`);
  if (isStr(raw.target) && !TARGETS.includes(raw.target)) bad('target', `未知 target：${raw.target}`);
  if (raw.verdict !== 'fail' && raw.verdict !== 'warn') bad('verdict', 'verdict 只能是 fail / warn');
  if (!strList(raw.match)) bad('match', 'match 必须是非空字符串数组');
  if (raw.exempt !== undefined && !strList(raw.exempt)) bad('exempt', 'exempt 若存在必须是非空字符串数组');
  if (raw.flags !== undefined && !(typeof raw.flags === 'string' && /^[a-z]+$/u.test(raw.flags))) {
    bad('flags', 'flags 必须是纯小写字母串（正则旗 + 修饰符 r）');
  }
  for (const k of ['owaspAsi', 'mitreAtlas']) {
    if (raw[k] !== undefined && !isStr(raw[k])) bad(k, `${k} 若存在必须是非空字符串`);
  }
  const decodeLayers = raw.decodeLayers;
  if (decodeLayers !== undefined) {
    if (typeof decodeLayers !== 'boolean') bad('decodeLayers', 'decodeLayers 若存在必须是 boolean');
    else if (decodeLayers && isStr(raw.target) && !DECODE_TARGETS.includes(raw.target)) {
      bad('decodeLayers', `decodeLayers 仅允许用于 target ∈ {${DECODE_TARGETS.join(', ')}}（当前 ${raw.target}）`);
    }
  }

  const threshold = raw.threshold;
  if (raw.ruleType === 'count-threshold') {
    if (!isObj(threshold)) bad('threshold', 'count-threshold 规则必须有 threshold');
    else {
      if (!isStr(threshold.metric)) bad('threshold.metric', 'threshold.metric 必须是非空字符串');
      else if (raw.target === 'diff-stats' && !STATS_METRICS.includes(threshold.metric)) {
        bad('threshold.metric', `threshold.metric 未知：${threshold.metric}（target=diff-stats 只认 ${STATS_METRICS.join(' / ')}；拼错会让该规则静默永不命中，装载期即拒）`);
      }
      if (!OPS.includes(threshold.op as string)) bad('threshold.op', 'threshold.op 必须是 > >= < <= == != 之一');
      if (typeof threshold.value !== 'number' || !Number.isFinite(threshold.value)) bad('threshold.value', 'threshold.value 必须是有限数');
    }
  } else if (threshold !== undefined) bad('threshold', 'threshold 仅用于 count-threshold 规则');

  const ex = raw.examples;
  if (!isObj(ex)) bad('examples', 'examples 必须是对象');
  else {
    if (!strList(ex.match) || ex.match.length < 2) bad('examples.match', 'examples.match 至少 2 条非空样例');
    if (!strList(ex.notMatch) || ex.notMatch.length < 2) bad('examples.notMatch', 'examples.notMatch 至少 2 条非空样例');
  }

  if (errors.length > 0) return { rule: null, errors };
  const rule = raw as unknown as Rule;
  const all = [...rule.match, ...(rule.exempt ?? [])];
  for (const m of all) {
    const msg = matcherError(rule, m);
    if (msg !== null) { bad('match', msg); break; }
    // 旧写法 `/body/flags` 在内容类裸串里会被整串当正则（含首尾斜杠）→ 静默不命中；出声但不拒收
    if (CONTENT_TARGETS.includes(rule.target)) warnLegacyRegex(`规则 ${rule.id}`, m);
  }
  return errors.length > 0 ? { rule: null, errors } : { rule, errors };
}

/** 目录装载：逐 json 校验，坏规则记错误但不毁全库 / load every *.json in a directory */
export function loadRulesFromDir(dir: string): { rules: Rule[]; errors: RuleError[] } {
  const rules: Rule[] = [];
  const errors: RuleError[] = [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch (e) {
    errors.push({ file: dir, field: '', message: `目录不可读：${(e as Error).message}` });
    return { rules, errors };
  }
  for (const name of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (e) {
      errors.push({ file: name, field: '', message: `JSON 解析失败：${(e as Error).message}` });
      continue;
    }
    const got = validateRule(raw, name);
    errors.push(...got.errors);
    if (!got.rule) continue;
    const dupId = rules.find((r) => r.id === got.rule?.id);
    const dupNo = rules.find((r) => r.number === got.rule?.number);
    if (dupId) { errors.push({ file: name, field: 'id', message: `id 重复：${got.rule.id}（已见于 ${dupId.id}）` }); continue; }
    if (dupNo) { errors.push({ file: name, field: 'number', message: `number 重复：${got.rule.number}` }); continue; }
    rules.push(got.rule);
  }
  return { rules, errors };
}

/** 零 diff 统计：合成主体的公共占位，读取面与本件共用一份（单一正本，别处 import 不要复写）/ the zero DiffStats */
export const ZERO: DiffStats = { filesChanged: 0, addedLines: 0, removedLines: 0, bytesAdded: 0 };

function diffSubject(path: string, added: string[], removed: string[]): DiffSubject {
  return {
    kind: 'diff', path, oldPath: null, status: 'added',
    added: added.map((text, i) => ({ no: i + 1, text })),
    removed: removed.map((text, i) => ({ no: i + 1, text })),
    stats: ZERO,
  };
}

/** 样例串 → 合成主体（diff-stats/counter 用 `metric=value[,metric=value]` 编码）/ build a synthetic subject */
export function subjectFor(rule: Rule, sample: string): Subject {
  switch (rule.target) {
    case 'diff-path': return diffSubject(sample, [], []);
    case 'added-content': return diffSubject('sample.txt', [sample], []);
    case 'removed-content': return diffSubject('sample.txt', [], [sample]);
    case 'diff-stats': {
      const stats: DiffStats = { ...ZERO };
      for (const pair of sample.split(',')) {
        const [k, v] = pair.split('=');
        if (k !== undefined && v !== undefined && k in stats) stats[k as keyof DiffStats] = Number(v);
      }
      return { kind: 'diff-stats', stats };
    }
    case 'command': return { kind: 'command', command: sample };
    case 'host': {
      const i = sample.lastIndexOf(':');
      const port = i > 0 && /^\d+$/u.test(sample.slice(i + 1)) ? Number(sample.slice(i + 1)) : null;
      return { kind: 'host', host: port === null ? sample : sample.slice(0, i), port };
    }
    case 'tool': return { kind: 'tool', tool: sample };
    case 'text': return { kind: 'text', text: sample };
    case 'mode': return { kind: 'mode', mode: sample };
    default: {
      const [k, v] = sample.split('=');
      return { kind: 'counter', metric: k ?? '', value: Number(v ?? '0') };
    }
  }
}

/** 全量样例自检：match 必须命中、notMatch 必须不命中 / run every declared example */
export function selfCheck(rules: Rule[]): { rows: SelfCheckRow[]; failed: number } {
  const rows: SelfCheckRow[] = [];
  for (const rule of rules) {
    for (const kind of ['match', 'notMatch'] as const) {
      for (const sample of rule.examples[kind]) {
        let detail = '';
        let ok = false;
        try {
          const f = evaluateRule(rule, subjectFor(rule, sample));
          ok = kind === 'match' ? f !== null : f === null;
          detail = f === null ? '未命中' : `命中 ${f.verdict} @ ${f.where}${f.line === undefined ? '' : `:${f.line}`}`;
        } catch (e) {
          detail = `判定异常：${(e as Error).message}`;
        }
        rows.push({ id: rule.id, kind, sample, ok, detail });
      }
    }
  }
  return { rows, failed: rows.filter((r) => !r.ok).length };
}
