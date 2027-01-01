// test/trail/audit-reducer.test.ts — 统计口径只有一处：summarize 是 reduceTrail 与 analyzeRecords 的共同底座
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRecords } from '../../dist/cli/cmd-analyze.js';
import { bump, reduceTrail, summarize } from '../../dist/trail/audit-reducer.js';
import type { TrailRecord } from '../../dist/trail/types.js';

const CTX = { key: 'audit-reducer-test-key', fingerprint: 'abcd1234' };

// 三条记录：有 ruleId / ruleId 为空串 / 无 ruleId 字段——空值不得造出空键
const rows: TrailRecord[] = [
  {
    seq: 1, ts: '2026-01-01T00:00:00.000Z', surface: 'write', action: 'check', subject: 'a',
    verdict: 'fail', ruleId: 'A1', prevHash: '0000000000000000', hashVersion: 2, envFingerprint: '00000000',
  },
  {
    seq: 2, ts: '2026-01-01T00:00:01.000Z', surface: 'write', action: 'check', subject: 'b',
    verdict: 'pass', ruleId: '', prevHash: 'x', hashVersion: 2, envFingerprint: '00000000',
  },
  {
    seq: 3, ts: '2026-01-01T00:00:02.000Z', surface: 'read', action: 'check', subject: 'c',
    verdict: 'pass', prevHash: 'y', hashVersion: 2, envFingerprint: '00000000',
  },
];

test('summarize：byRule 只计非空 ruleId，空串与缺字段都不造键', () => {
  assert.deepEqual({ ...summarize(rows).byRule }, { A1: 1 });
  assert.equal(Object.keys(summarize(rows).byRule).length, 1);
});

test('analyzeRecords 与 summarize 的 byRule 同源（深等）', () => {
  assert.deepEqual(analyzeRecords(rows, 'ok', 0).byRule, summarize(rows).byRule);
});

test('reduceTrail 与 analyzeRecords 的总数一致（同一本账本同一个数）', () => {
  assert.equal(reduceTrail(rows, CTX).total, analyzeRecords(rows, 'ok', 0).total);
});

test('bump 对原型键名：constructor / __proto__ / hasOwnProperty 均建自有键计 1，空键与非字符串不计', () => {
  const m: Record<string, number> = Object.create(null);
  for (const k of ['constructor', '__proto__', 'hasOwnProperty', 'constructor']) bump(m, k);
  // 期望值用字面量写 `__proto__: 1` 是原型设置语法（不建自有键），须用 defineProperty 构造
  const want: Record<string, number> = { constructor: 2, hasOwnProperty: 1 };
  Object.defineProperty(want, '__proto__', { value: 1, enumerable: true });
  assert.deepEqual({ ...m }, want);
  assert.equal(Object.getPrototypeOf(m), null, '计数表须无原型：__proto__ 才能落成自有键');
  bump(m, ''); bump(m, undefined); bump(m, 42);
  assert.equal(Object.keys(m).length, 3, '空键 / 非字符串不得造键');
});
