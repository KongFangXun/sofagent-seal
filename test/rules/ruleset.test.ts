// test/rules/ruleset.test.ts — 规则集启停/覆盖/指纹 + 判据修订留痕
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { evaluateAll } from '../../dist/rules/engine.js';
import { loadRulesFromDir } from '../../dist/rules/loader.js';
import { diffRulers, ruleHash, rulerChangeRecord } from '../../dist/rules/ruler-change.js';
import { loadRuleset, loadRulesetFile, rulesetHash } from '../../dist/rules/ruleset-loader.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const { rules } = loadRulesFromDir(`${ROOT}data/rules`);
const DEFAULT_FILE = `${ROOT}data/ruleset.default.json`;

test('默认规则集：全启用、名称版本正确、指纹 16 hex', () => {
  const set = loadRulesetFile(DEFAULT_FILE, rules);
  assert.equal(set.name, 'seal-default');
  assert.equal(set.version, 1);
  assert.equal(set.rules.length, 17);
  assert.deepEqual(set.disabled, []);
  assert.match(set.hash, /^[0-9a-f]{16}$/u);
});

test('停用：disabled 的规则在 evaluateAll 里不再出结论', () => {
  const subjects = [{ kind: 'diff' as const, path: '.env', oldPath: null, status: 'added' as const, added: [], removed: [], stats: { filesChanged: 1, addedLines: 0, removedLines: 0, bytesAdded: 0 } }];
  assert.deepEqual(evaluateAll(loadRulesetFile(DEFAULT_FILE, rules), subjects).map((f) => f.ruleId), ['A1']);
  const off = loadRuleset({ name: 'x', version: 1, disabled: ['A1'], rules: '*' }, rules);
  assert.deepEqual(evaluateAll(off, subjects), []);
});

test('覆盖：rules 数组即子集，未知 id 与未知 disabled 都抛（不静默降级成全绿）', () => {
  const subset = loadRuleset({ name: 'only', version: 2, rules: ['A1', 'A2'], disabled: [] }, rules);
  assert.deepEqual(subset.rules.map((r) => r.id), ['A1', 'A2']);
  assert.throws(() => loadRuleset({ rules: ['A1', 'NOPE'] }, rules));
  assert.throws(() => loadRuleset({ disabled: ['NOPE'] }, rules));
  assert.throws(() => loadRuleset({ rules: 42 }, rules));
  assert.throws(() => loadRuleset(null, rules));
});

test('I-4 空集洗绿三形态：rules:[] / rules 含非串元素 / disabled 非数组 一律抛（不静默降级）', () => {
  // 修前：rules:[] 与 [null,42] → picked 空集 → evaluateAll 无结论 → AKIA 密钥 rc=0 全绿
  assert.throws(() => loadRuleset({ rules: [] }, rules), /显式空集/u, '显式空集=拒绝全部规则，装载期即拒');
  const bad = loadRuleset.bind(null, { rules: ['A1', null, 42] }, rules);
  assert.throws(bad, /第 1 个元素不是字符串（object）/u, '错误要点名非串元素下标与类型');
  assert.throws(() => loadRuleset({ rules: [null, 42] }, rules), /第 0 个元素/u);
  // 修前：disabled:"A2" 静默当 []（不禁用）；现按类型错拒
  assert.throws(() => loadRuleset({ disabled: 'A2' }, rules), /disabled 必须是规则 id 数组/u);
  assert.throws(() => loadRuleset({ disabled: [null] }, rules), /disabled 第 0 个元素不是字符串/u);
  // 对照：合法形态照常
  const ok = loadRuleset({ rules: ['A1', 'A2'], disabled: [] }, rules);
  assert.deepEqual(ok.rules.map((r) => r.id), ['A1', 'A2']);
  assert.deepEqual(loadRuleset({ rules: '*', disabled: undefined }, rules).rules.length, 17);
});

test('指纹：改一条规则内容即变，改键序不变（同内容必同 hash）', () => {
  const set = loadRuleset({ name: 'x', version: 1, rules: '*' }, rules);
  const before = set.hash;
  assert.equal(rulesetHash(set), before);

  const a = rules[0]!;
  const reordered = JSON.parse(JSON.stringify(a)) as typeof a;
  assert.equal(ruleHash(a), ruleHash(reordered), '键序抖动不该算判据变更');

  const mutated = { ...a, verdict: 'warn' as const };
  assert.notEqual(ruleHash(mutated), ruleHash(a));
  set.rules = [mutated, ...rules.slice(1)];
  assert.notEqual(rulesetHash(set), before);
});

test('修订留痕：新增/删除/改判据三种变化逐条对出', () => {
  const prev = rules.slice(0, 3);
  const changed = { ...rules[0]!, justification: `${rules[0]!.justification}（收紧）` };
  const next = [changed, ...rules.slice(1, 3), rules[3]!];
  const d = diffRulers(prev, next);
  assert.deepEqual(d.map((x) => `${x.id}:${x.change}`).sort(), [`${rules[0]!.id}:changed`, `${rules[3]!.id}:added`].sort());
  const removed = diffRulers(rules.slice(0, 3), rules.slice(1, 3));
  assert.equal(removed.length, 1);
  assert.equal(removed[0]?.toHash, null);
  assert.equal(removed[0]?.change, 'removed');
  assert.deepEqual(diffRulers(rules, rules), []);
});

test('修订记录：change 由 from/to 推出，ts 可注入也可默认', () => {
  const rec = rulerChangeRecord({ id: 'A1', fromHash: 'aaa', toHash: 'bbb', actor: 's1-rules', reason: '收紧', ts: '2026-11-17T00:00:00.000Z' });
  assert.equal(rec.kind, 'ruler-change');
  assert.equal(rec.change, 'changed');
  assert.equal(rec.ts, '2026-11-17T00:00:00.000Z');
  assert.equal(rulerChangeRecord({ id: 'X', fromHash: null, toHash: 'h', actor: 'a', reason: 'r' }).change, 'added');
  assert.equal(rulerChangeRecord({ id: 'X', fromHash: 'h', toHash: null, actor: 'a', reason: 'r' }).change, 'removed');
  assert.match(String(rulerChangeRecord({ id: 'X', fromHash: 'a', toHash: 'b', actor: 'a', reason: 'r' }).ts), /^\d{4}-\d\d-\d\dT/u);
});
