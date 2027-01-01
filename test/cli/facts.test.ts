// test/cli/facts.test.ts — 事实入参让 13 面与 4 条法条可达 / facts flags reach the non-diff surfaces
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, maliciousRepo, seal, tmpDir } from './harness.ts';

interface Doc { rc: number; input: Record<string, unknown>; findings: Array<{ surface: string; code: string; ruleId?: string; verdict: string }> }

/** 跑一次 check --json 并解析 / one JSON run */
function runJson(dir: string, args: string[]): Doc {
  const r = seal(['check', '--json', ...args], { cwd: dir });
  return JSON.parse(r.stdout) as Doc;
}

test('--command 喂命令面：rm -rf / 命中 SHELL，rc=2', (t) => {
  const dir = makeRepo(t);
  const doc = runJson(dir, ['--command', 'rm -rf /']);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.ruleId === 'SHELL' && f.verdict === 'fail'), true);
  assert.deepEqual(doc.input.command, 'rm -rf /');
});

test('--host 喂网络面：未在白名单即 EGRESS 拦截', (t) => {
  const dir = makeRepo(t);
  const doc = runJson(dir, ['--host', 'evil.example.com']);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.ruleId === 'EGRESS' && f.verdict === 'fail'), true);
});

test('I-1 e2e：policy hosts 写 8 组 `x+` 无分组多重量词，60 个 x 须 rc=2 且 <3s（修前挂死 >15s）', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'seal.policy.json'), JSON.stringify({ network: { hosts: ['re:/x+x+x+x+x+x+x+x+y/'] } }));
  const t0 = Date.now();
  const r = seal(['check', '--json', '--host', 'x'.repeat(60)], { cwd: dir });
  const ms = Date.now() - t0;
  assert.equal(r.rc, 2, '8 组量词被护栏拒收 → host 不在白名单 → EGRESS 拦截，不得挂死');
  assert.ok(ms < 3000, `须 <3s，实得 ${ms}ms`);
  const doc = JSON.parse(r.stdout) as Doc;
  assert.equal(doc.findings.some((f) => f.code === 'egress-denied'), true);
});

test('--read 喂读取面：.env 未豁免即 read-sensitive', (t) => {
  const dir = makeRepo(t);
  const doc = runJson(dir, ['--read', '.env']);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.code === 'read-sensitive' && f.verdict === 'fail'), true);
  assert.deepEqual(doc.input.reads, ['.env']);
});

test('--tool + --manifest：清单只放行 fs.read，fs.exec 即 tool-not-allowed', (t) => {
  const dir = makeRepo(t);
  const mf = join(tmpDir(t), 'seal-tools.json');
  writeFileSync(mf, JSON.stringify({ version: 1, allow: ['fs.read'] }));
  const doc = runJson(dir, ['--tool', 'fs.exec', '--manifest', mf]);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.code === 'tool-not-allowed' && f.verdict === 'fail'), true);
});

test('--counter 喂节奏面：超 RATE 阈值即拦', (t) => {
  const dir = makeRepo(t);
  const doc = runJson(dir, ['--counter', 'calls-per-minute=999']);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.ruleId === 'RATE' && f.verdict === 'fail'), true);
  assert.deepEqual(doc.input.counters, { 'calls-per-minute': 999 });
});

test('--mode 喂审批面：默认 always-ask 下 auto 即 approval-bypassed', (t) => {
  const dir = makeRepo(t);
  const doc = runJson(dir, ['--mode', 'auto']);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.code === 'approval-bypassed' && f.verdict === 'fail'), true);
});

test('事实旗解析失败 → rc=1 且 stderr 一行', (t) => {
  const dir = makeRepo(t);
  const bad = seal(['check', '--counter', 'not-a-pair'], { cwd: dir });
  assert.equal(bad.rc, 1);
  assert.match(bad.stderr, /--counter 需要 k=非负整数/u);
  const depth = seal(['check', '--depth', 'x'], { cwd: dir });
  assert.equal(depth.rc, 1);
  assert.match(depth.stderr, /--depth 需要非负整数/u);
});

test('--record 无密钥：stderr 出声，不静默降级', (t) => {
  const dir = maliciousRepo(t);
  const r = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir });
  assert.equal(r.rc, 2);
  assert.match(r.stderr, /未配置签名密钥，本次留痕为无签名降级链/u);
});

test('SEAL_HMAC_KEY_FILE：账本带 hmacSig，trail --verify rc=0', (t) => {
  const dir = maliciousRepo(t);
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir }); // 两条记录才能构成可验证链
  const keyFile = join(tmpDir(t), 'key');
  writeFileSync(keyFile, '  file-key-123  \n'); // 尾随空白须被 trim 掉
  const rec = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir, env: { SEAL_HMAC_KEY_FILE: keyFile } });
  assert.equal(rec.rc, 2);
  assert.doesNotMatch(rec.stderr, /未配置签名密钥/u);

  const ledger = readFileSync(join(dir, '.seal', 'trail.jsonl'), 'utf8');
  assert.match(ledger, /"hmacSig":"[0-9a-f]{32}"/u);

  const v = seal(['trail', '--verify'], { cwd: dir, env: { SEAL_HMAC_KEY_FILE: keyFile } });
  assert.equal(v.rc, 0);
  assert.match(v.stdout, /验链：ok/u);
});

test('空账本 --verify：rc=2 且 stderr 说明不能视为通过', (t) => {
  const dir = tmpDir(t);
  const r = seal(['trail', '--verify'], { cwd: dir });
  assert.equal(r.rc, 2);
  assert.match(r.stderr, /无可验证记录，不能视为通过/u);
  const json = seal(['trail', '--verify', '--json'], { cwd: dir });
  assert.equal(json.rc, 2);
});
