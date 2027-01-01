// test/cli/reconcile.test.ts — `seal reconcile` 纯函数对账 + 端到端：expect 清单 ↔ trail --json
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcile, parseExpect, parseActual, type ReconcileEntry } from '../dist/reconcile.js';
import { seal, tmpDir } from './cli/harness.ts';

const E = (subject: string, seq: number): ReconcileEntry => ({ subject, seq });

test('① 全匹配：missing []、matchRate 1、rc=0', () => {
  const expected = [E('handoff_submitted', 1), E('handoff_dispatched', 2)];
  const actual = [E('handoff_dispatched', 2), E('handoff_submitted', 1)];
  const r = reconcile(expected, actual);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.extra, []);
  assert.equal(r.matched, 2);
  assert.equal(r.matchRate, 1);
});

test('② missing 1 条：rc=1 且 missing 项逐字对', (t) => {
  const dir = tmpDir(t);
  const expect = join(dir, 'expect.jsonl');
  const actual = join(dir, 'actual.jsonl');
  writeFileSync(expect, JSON.stringify(E('handoff_submitted', 1)) + '\n' + JSON.stringify(E('gate_decision', 2)) + '\n');
  writeFileSync(actual, JSON.stringify({ type: 'record', ...E('handoff_submitted', 1) }) + '\n');
  const r = seal(['reconcile', '--expect', expect, '--actual', actual], { cwd: dir });
  assert.equal(r.rc, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing, [E('gate_decision', 2)]);
  assert.equal(out.matchRate, 0.5);
});

test('③ extra 披露但不判红', (t) => {
  const dir = tmpDir(t);
  const expect = join(dir, 'expect.jsonl');
  const actual = join(dir, 'actual.jsonl');
  writeFileSync(expect, JSON.stringify(E('handoff_submitted', 1)) + '\n');
  writeFileSync(actual, JSON.stringify(E('handoff_submitted', 1)) + '\n' + JSON.stringify(E('gate_decision', 9)) + '\n');
  const r = seal(['reconcile', '--expect', expect, '--actual', actual], { cwd: dir });
  assert.equal(r.rc, 0);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.extra, [E('gate_decision', 9)]);
  assert.deepEqual(out.missing, []);
  assert.equal(out.matchRate, 1);
});

test('④ expect 空：matchRate 1、rc=0', (t) => {
  const dir = tmpDir(t);
  const expect = join(dir, 'expect.jsonl');
  const actual = join(dir, 'actual.jsonl');
  writeFileSync(expect, '');
  writeFileSync(actual, JSON.stringify(E('x', 1)) + '\n');
  const r = seal(['reconcile', '--expect', expect, '--actual', actual], { cwd: dir });
  assert.equal(r.rc, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.expected, 0);
  assert.equal(out.matchRate, 1);
});

test('⑤ actual header 行被跳过', () => {
  const text = [
    JSON.stringify({ type: 'header', version: 1, records: 2 }),
    JSON.stringify({ type: 'record', ...E('handoff_submitted', 1) }),
    JSON.stringify({ type: 'record', ...E('handoff_dispatched', 2) }),
  ].join('\n');
  const rows = parseActual(text);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows, [E('handoff_submitted', 1), E('handoff_dispatched', 2)]);
});

test('⑥ 坏 JSON 行 → rc=1 且 stderr 点名行号', (t) => {
  const dir = tmpDir(t);
  const expect = join(dir, 'expect.jsonl');
  const actual = join(dir, 'actual.jsonl');
  writeFileSync(expect, '{not-json\n');
  writeFileSync(actual, '');
  const r = seal(['reconcile', '--expect', expect, '--actual', actual], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /坏行|坏 JSON|解析失败/);
});

test('⑦ reconcile --help rc=0 且列出 --expect/--actual', (t) => {
  const dir = tmpDir(t);
  const r = seal(['reconcile', '--help'], { cwd: dir });
  assert.equal(r.rc, 0);
  assert.ok(r.stdout.includes('--expect'));
  assert.ok(r.stdout.includes('--actual'));
});

test('⑧ 端到端：record 两条 → trail --json → reconcile rc=0；改错 seq → rc=1 missing 1', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', JSON.stringify({ surface: 'delegate', action: 'record', subject: 'handoff_submitted', verdict: 'pass', detail: '{}', taskId: 's1' })], { cwd: dir });
  seal(['record', '--event', JSON.stringify({ surface: 'delegate', action: 'record', subject: 'handoff_dispatched', verdict: 'pass', detail: '{}', taskId: 's1' })], { cwd: dir });
  const trail = seal(['trail', '--json'], { cwd: dir });
  assert.equal(trail.rc, 0);
  const actual = join(dir, 'actual.jsonl');
  writeFileSync(actual, trail.stdout);

  const rows = parseActual(trail.stdout);
  const expect = join(dir, 'expect.jsonl');
  writeFileSync(expect, rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const ok = seal(['reconcile', '--expect', expect, '--actual', actual], { cwd: dir });
  assert.equal(ok.rc, 0);
  const okOut = JSON.parse(ok.stdout);
  assert.deepEqual(okOut.missing, []);
  assert.equal(okOut.matchRate, 1);

  const wrong = join(dir, 'expect-wrong.jsonl');
  writeFileSync(wrong, JSON.stringify(E('handoff_submitted', 999)) + '\n');
  const bad = seal(['reconcile', '--expect', wrong, '--actual', actual], { cwd: dir });
  assert.equal(bad.rc, 1);
  const badOut = JSON.parse(bad.stdout);
  assert.equal(badOut.missing.length, 1);
});

test('parseExpect 空行跳过、裸对象缺 subject/seq 抛', () => {
  assert.deepEqual(parseExpect('\n' + JSON.stringify(E('a', 1)) + '\n\n'), [E('a', 1)]);
  assert.throws(() => parseExpect(JSON.stringify({ subject: 'x' })));
});
