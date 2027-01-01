// test/cli/doctor-ledger.test.ts — doctor 的账本检查必须与 trail --verify 同向（问题单 P4b）
// 边界前提：「账本被删」与「从未留痕」在文件系统上不可区分，故本组用例分别钉住两种可判形态。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { maliciousRepo, makeRepo, seal, tmpDir } from './harness.ts';

/** 造 2 条签名记录的账本 / two signed records */
function signedLedger(t: test.TestContext): string {
  const dir = maliciousRepo(t);
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir });
  const r = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(r.rc, 2);
  return dir;
}

const trailCheck = (dir: string): { ok: boolean; critical: boolean; detail: string } => {
  const r = seal(['doctor', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  const out = JSON.parse(r.stdout) as { checks: Array<{ name: string; ok: boolean; critical: boolean; detail: string }> };
  const c = out.checks.find((x) => x.name === 'trail');
  assert.ok(c, 'trail 检查项必须存在');
  return c as { ok: boolean; critical: boolean; detail: string };
};

test('P4b 健康签名链：doctor 账本项绿', (t) => {
  const dir = signedLedger(t);
  const c = trailCheck(dir);
  assert.equal(c.ok, true);
  assert.equal(c.critical, false);
});

test('P4b 账本被清空（文件在、记录 0）：doctor 必须红', (t) => {
  const dir = signedLedger(t);
  // 清空而不是删除：文件存在即可判定「这本账曾用过但现在没记录」
  writeFileSync(join(dir, '.seal', 'trail.jsonl'), '', 'utf8');
  const c = trailCheck(dir);
  assert.equal(c.ok, false, '空账本不得算健康');
  assert.equal(c.critical, true, '空账本必须是 critical，才能把 doctor 推到 rc=2');
  const r = seal(['doctor'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(r.rc, 2);
});

test('B3 阻断3：账本被删且找不到留痕痕迹 → trail 记 not-measured，不得 ok:true', (t) => {
  const dir = signedLedger(t);
  rmSync(join(dir, '.seal'), { recursive: true, force: true });
  const c = trailCheck(dir);
  assert.equal(c.ok, false, '账本不存在不得再记 ok:true——那会把「账本被删」洗成合规态');
  assert.equal(c.critical, false, '找不到痕迹时不得把「从未留痕」也判红');
  assert.match(c.detail, /not-measured/u);
});

test('B3 阻断3：账本被删但有留痕痕迹（.gitignore 忽略过 .seal）→ 判 WARN 且点名痕迹', (t) => {
  const dir = signedLedger(t);
  rmSync(join(dir, '.seal'), { recursive: true, force: true });
  writeFileSync(join(dir, '.gitignore'), '.seal/\n', 'utf8');
  const c = trailCheck(dir);
  assert.equal(c.ok, false, '有留痕痕迹而账本不存在：不得 ok');
  assert.match(c.detail, /账本不存在.*留痕痕迹线索/u);
  assert.doesNotMatch(c.detail, /账本被删/u);
  assert.match(c.detail, /\.gitignore/u);
});

test('B3 阻断3 对照：全新空仓（从未留痕）doctor 仍 rc=0', (t) => {
  const dir = makeRepo(t);
  const r = seal(['doctor'], { cwd: dir });
  assert.equal(r.rc, 0, '不得把「从未留痕」也判红');
});

test('E-2：提交信息提到 `check --record` 不等于账本被删 → not-measured，不误报「被删」WARN', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'p@t.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'p'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# demo\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'toy: check --record 留痕校验'], { cwd: dir });
  const c = trailCheck(dir);
  assert.equal(c.ok, false);
  assert.equal(c.critical, false, '从未留痕不得判红');
  assert.match(c.detail, /not-measured/u);
  assert.doesNotMatch(c.detail, /账本被删/u);
});

test('P4b 账本目录被整体删除：doctor 绿但必须写明不可区分', (t) => {
  const dir = signedLedger(t);
  rmSync(join(dir, '.seal'), { recursive: true, force: true });
  const c = trailCheck(dir);
  // 删除与「从未留痕」在文件系统上同形，此处只要求措辞不撒谎
  assert.match(c.detail, /不存在/u, 'detail 必须说明账本不存在');
  assert.match(c.detail, /不可区分/u, 'detail 必须说明「从未留痕」与「已被删除」不可区分');
});
