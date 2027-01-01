// test/cli/doctor.test.ts — `seal doctor`：七项体检 / critical 红 rc=2 / 残留只 warn
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seal, tmpDir } from './harness.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

interface Doc { ok: boolean; rc: number; checks: Array<{ name: string; ok: boolean; critical: boolean; detail: string }> }

test('本仓体检 rc=0，七项齐全', () => {
  const r = seal(['doctor', '--json'], { cwd: ROOT });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as Doc;
  assert.deepEqual(doc.checks.map((c) => c.name), ['node', 'git', 'rules-load', 'rules-selfcheck', 'policy', 'trail', 'workspace-scan']);
  assert.equal(doc.checks.filter((c) => c.critical).length, 4);
  assert.equal(doc.checks.find((c) => c.name === 'rules-selfcheck')?.ok, true);
});

// Node 门槛与 engines 同源：doctor 文案里的「需要 ≥N」须等于 package.json engines.node 的 N，
// 不得另写数字——此前 doctor 钉 ≥20 而 engines 是 ≥24，Node 20–23 上体检假绿、规则装载才失败
test('Node 门槛读 engines：doctor 文案的 N === package.json engines.node 的 N', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { engines: { node: string } };
  const expected = /^>=\s*(\d+)$/u.exec(pkg.engines.node)?.[1];
  assert.ok(expected, `engines.node 形态非 >=N：${pkg.engines.node}`);
  const r = seal(['doctor', '--json'], { cwd: ROOT });
  const doc = JSON.parse(r.stdout) as Doc;
  const node = doc.checks.find((c) => c.name === 'node');
  assert.ok(node);
  assert.equal(node.detail, `node ${process.version}（需要 ≥${expected}）`);
});

test('规则目录坏：critical 红 → rc=2', (t) => {
  const dir = tmpDir(t);
  const r = seal(['doctor', '--json', '--rules', join(dir, 'nope')], { cwd: dir });
  assert.equal(r.rc, 2);
  const doc = JSON.parse(r.stdout) as Doc;
  assert.equal(doc.ok, false);
  assert.equal(doc.checks.find((c) => c.name === 'rules-load')?.ok, false);
  assert.equal(doc.checks.find((c) => c.name === 'rules-load')?.critical, true);
});

test('残留扫描：命中只记 warn，不拦截', (t) => {
  const dir = tmpDir(t);
  mkdirSync(join(dir, '.seal'));
  writeFileSync(join(dir, '.seal', 'left.lock'), '{}');
  const r = seal(['doctor', '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const scan = (JSON.parse(r.stdout) as Doc).checks.find((c) => c.name === 'workspace-scan');
  assert.equal(scan?.ok, false);
  assert.equal(scan?.critical, false);
  assert.match(scan?.detail ?? '', /left\.lock/u);
});

test('人读输出逐行列出检查项', () => {
  const r = seal(['doctor'], { cwd: ROOT });
  assert.equal(r.rc, 0);
  for (const name of ['node', 'git', 'rules-load', 'rules-selfcheck', 'policy', 'trail', 'workspace-scan']) {
    assert.match(r.stdout, new RegExp(name, 'u'));
  }
});
