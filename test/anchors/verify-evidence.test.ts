// test/anchors/verify-evidence.test.ts — 验证留证：id 确定性 / trail body 形状 / 入链往返
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evidenceToTrail, makeEvidence } from '../../dist/anchors/verify-evidence.js';
import { appendChained, ensureTrail, readRecords, trailPath } from '../../dist/trail/audit-history.js';

const TS = '2026-01-01T00:00:00.000Z';

test('同输入同 id，字段齐全', () => {
  const a = makeEvidence('repo', '/tmp/demo', 'abc123', true, TS);
  const b = makeEvidence('repo', '/tmp/demo', 'abc123', true, TS);
  assert.deepEqual(a, b);
  assert.equal(a.id.length, 12);
  assert.equal(a.ts, TS);
  assert.equal(a.kind, 'repo');
  assert.equal(a.ok, true);
});

test('留证 → trail body：surface 固定 config，成败映射 pass/fail', () => {
  const ok = evidenceToTrail(makeEvidence('dist', 'pkg', 'deadbeef', true, TS));
  assert.equal(ok.surface, 'config');
  assert.equal(ok.action, 'record');
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.subject, 'pkg');
  assert.equal(ok.ts, TS);
  assert.match(String(ok.detail), /dist:deadbeef/u);

  const bad = evidenceToTrail(makeEvidence('chain', 'ledger', 'cafe', false, TS));
  assert.equal(bad.verdict, 'fail');
});

test('留证入链后可原样读回', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = ensureTrail(dir);
  const e = makeEvidence('rules', 'data/rules', '0011', true, TS);
  appendChained(path, evidenceToTrail(e), { key: 'k', fingerprint: 'fp' });
  const rows = readRecords(trailPath(dir));
  assert.equal(rows.length, 1);
  const rec = rows[0] as Record<string, unknown>;
  assert.equal(rec.evidenceId, e.id);
  assert.equal(rec.evidenceKind, 'rules');
  assert.equal(rec.subject, 'data/rules');
  assert.equal(rec.seq, 1);
});
