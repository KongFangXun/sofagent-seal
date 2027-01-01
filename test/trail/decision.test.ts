// test/trail/decision.test.ts — 决策留痕：写入即上链 · 拒收非法决策 · 查询 · 汇总 · PROV-O
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureTrail, readRecords } from '../../dist/trail/audit-history.js';
import { verifyChain } from '../../dist/trail/chain-kernel.js';
import { emitDecision } from '../../dist/trail/decision-log.js';
import { groupByKind, queryDecisions } from '../../dist/trail/decision-query.js';
import { reduceTrail, toProvO } from '../../dist/trail/audit-reducer.js';
import { validateDecision } from '../../dist/trail/decision-schema.js';
import type { DecisionRecord } from '../../dist/trail/types.js';

const CTX = { key: 'decision-test-key', fingerprint: 'abcd1234' };

const tmp = (t: test.TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-decision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const dec = (
  over: Partial<Omit<DecisionRecord, 'id' | 'ts'>> = {},
): Omit<DecisionRecord, 'id' | 'ts'> & { ts?: string } => ({
  surface: 'write',
  kind: 'rule-hit',
  actor: 'agent-a',
  action: 'block',
  subject: 'src/.env',
  rationale: '命中 A1：敏感文件不得写入',
  evidence: ['diff:src/.env'],
  ruleIds: ['A1'],
  verdict: 'fail',
  taskId: 't-1',
  ...over,
});

/** 三条决策：fail / pass / blocked，时刻递增 */
const seed = (path: string): void => {
  emitDecision(path, dec({ ts: '2026-03-01T00:00:01.000Z' }), CTX);
  emitDecision(path, dec({
    ts: '2026-03-01T00:00:02.000Z', kind: 'scope-narrow', verdict: 'pass', surface: 'read',
    actor: 'agent-b', subject: 'src/', rationale: '缩小审计范围到本次任务', ruleIds: undefined, evidence: undefined,
  }), CTX);
  emitDecision(path, dec({
    ts: '2026-03-01T00:00:03.000Z', kind: 'approval', verdict: 'blocked', surface: 'approval',
    subject: 'rm -rf build', rationale: '无人审批，命令被拦下', ruleIds: undefined,
  }), CTX);
};

test('写入即上链：emitDecision 产出的记录进账本，链可验、seq 连续、字段映射正确', (t) => {
  const path = ensureTrail(tmp(t));
  const first = emitDecision(path, dec({ ts: '2026-03-01T00:00:01.000Z' }), CTX);
  const second = emitDecision(path, dec({ ts: '2026-03-01T00:00:02.000Z', kind: 'approval', verdict: 'pass' }), CTX);

  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.equal(first.action, 'record');
  assert.equal(first.kind, 'rule-hit');
  assert.equal(first.detail, '命中 A1：敏感文件不得写入');
  assert.equal(first.ruleId, 'A1');
  assert.equal(first.actor, 'agent-a');
  assert.equal(first.taskId, 't-1');
  assert.deepEqual(first.evidence, ['diff:src/.env']);
  assert.equal(first.ts, '2026-03-01T00:00:01.000Z');
  // id = 内容摘要 8 hex + 随机 4 hex（seq 在锁内才分配，写前不可知）；只断言格式与唯一性
  assert.match(String(first.decisionId), /^dec-[0-9a-f]{12}$/u);
  assert.notEqual(first.decisionId, second.decisionId);
  assert.equal(verifyChain(readRecords(path), CTX).status, 'ok');
});

test('id 唯一性：同内容同 ts 两次决策 → 两条不同 id 的记录（随机后缀防重号）', (t) => {
  const path = ensureTrail(tmp(t));
  const a = emitDecision(path, dec({ ts: '2026-03-01T00:00:01.000Z' }), CTX);
  const b = emitDecision(path, dec({ ts: '2026-03-01T00:00:01.000Z' }), CTX);
  assert.match(String(a.decisionId), /^dec-[0-9a-f]{12}$/u);
  assert.match(String(b.decisionId), /^dec-[0-9a-f]{12}$/u);
  assert.notEqual(a.decisionId, b.decisionId, '同内容同 ts 不得产两条同 id 记录');
  assert.deepEqual(readRecords(path).map((r) => r.seq), [1, 2]);
});

test('非法决策拒收：缺 rationale / 未知字段 / 非法 verdict 都在写盘前抛错', (t) => {
  const path = ensureTrail(tmp(t));
  const noWhy = dec() as Record<string, unknown>;
  delete noWhy.rationale;
  assert.throws(() => emitDecision(path, noWhy as never, CTX), /rationale/u);
  assert.throws(() => emitDecision(path, { ...dec(), rationle: 'typo' } as never, CTX), /未知字段/u);
  assert.throws(() => emitDecision(path, { ...dec(), verdict: 'maybe' } as never, CTX), /verdict/u);
  assert.deepEqual(readRecords(path), [], '被拒的决策一条都不许落盘');
});

test('validateDecision：合法值原样收下，非法面/时刻给错误', () => {
  const ok = validateDecision({ ...dec(), id: 'dec-x', ts: '2026-03-01T00:00:00.000Z' });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.value?.kind, 'rule-hit');
  assert.ok(validateDecision({ ...dec(), id: 'd', ts: 'nope', surface: 'nope' }).errors.length >= 2);
});

test('queryDecisions：kind/surface/verdict/actor/时间窗/limit 各自生效', (t) => {
  const path = ensureTrail(tmp(t));
  seed(path);
  const recs = readRecords(path);
  const q = (f: Parameters<typeof queryDecisions>[1]) => queryDecisions(recs, f).map((r) => r.seq);

  assert.deepEqual(q({}), [1, 2, 3]);
  assert.deepEqual(q({ kind: 'approval' }), [3]);
  assert.deepEqual(q({ surface: 'read' }), [2]);
  assert.deepEqual(q({ verdict: 'fail' }), [1]);
  assert.deepEqual(q({ actor: 'agent-b' }), [2]);
  assert.deepEqual(q({ since: '2026-03-01T00:00:02.000Z' }), [2, 3]);
  assert.deepEqual(q({ until: '2026-03-01T00:00:02.000Z' }), [1, 2]);
  assert.deepEqual(q({ since: '2026-03-01T00:00:02.000Z', until: '2026-03-01T00:00:02.000Z' }), [2]);
  assert.deepEqual(q({ limit: 2 }), [2, 3], 'limit 取最近 N 条');
  assert.deepEqual(q({ kind: 'rule-hit', limit: 0 }), []);
});

test('groupByKind：按 kind 汇总，blocked 只计 total 不进三列', (t) => {
  const path = ensureTrail(tmp(t));
  seed(path);
  const g = groupByKind(readRecords(path));
  assert.deepEqual(g['rule-hit'], { total: 1, pass: 0, warn: 0, fail: 1 });
  assert.deepEqual(g['scope-narrow'], { total: 1, pass: 1, warn: 0, fail: 0 });
  assert.deepEqual(g['approval'], { total: 1, pass: 0, warn: 0, fail: 0 });
});

test('reduceTrail：总数/链态/分面/分裁决/分规则/首末时刻同源', (t) => {
  const path = ensureTrail(tmp(t));
  seed(path);
  const s = reduceTrail(readRecords(path), CTX);
  assert.equal(s.total, 3);
  assert.equal(s.chain, 'ok');
  assert.deepEqual({ ...s.bySurface }, { write: 1, read: 1, approval: 1 }); // 计数表是无原型对象：spread 后再深等，比的是键值对而非原型
  assert.deepEqual({ ...s.byVerdict }, { fail: 1, pass: 1, blocked: 1 });
  assert.deepEqual({ ...s.byRule }, { A1: 1 });
  assert.equal(s.firstTs, '2026-03-01T00:00:01.000Z');
  assert.equal(s.lastTs, '2026-03-01T00:00:03.000Z');
  assert.equal(reduceTrail([], CTX).chain, 'insufficient');
});

test('toProvO：每条记录一个 prov:Activity，带面/动作/裁决/链接值', (t) => {
  const path = ensureTrail(tmp(t));
  seed(path);
  const prov = toProvO(readRecords(path));
  assert.equal(prov['@context'], 'https://www.w3.org/ns/prov-o.jsonld');
  assert.equal(prov['@graph'].length, 3);
  const node = prov['@graph'][0] as Record<string, unknown>;
  assert.equal(node['@id'], 'urn:seal:trail:1');
  assert.equal(node['@type'], 'prov:Activity');
  assert.equal(node['prov:startedAtTime'], '2026-03-01T00:00:01.000Z');
  assert.equal(node['prov:wasAssociatedWith'], 'agent-a');
  assert.equal(node['seal:surface'], 'write');
  assert.equal(node['seal:verdict'], 'fail');
  assert.match(String(node['seal:prevHash']), /^[0-9a-f]{16}$/u);
  assert.equal(toProvO([])['@graph'].length, 0);
});
