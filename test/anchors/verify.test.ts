// test/anchors/verify.test.ts — 装后自检：四项齐 / 规则目录坏了即红 / 包根可定位
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageRoot, verifyEnv } from '../../dist/anchors/verify.js';

const ROOT = packageRoot(new URL('../../dist/anchors/verify.js', import.meta.url).href);

test('包根定位到含 package.json 的目录', () => {
  assert.equal(existsSync(join(ROOT, 'package.json')), true);
  assert.equal(existsSync(join(ROOT, 'data', 'rules')), true);
});

test('四项自检全绿（空账本视为充分）', (t) => {
  // 账本检查在 cwd 上做，用临时目录隔离本仓可能存在的历史记录
  const cwd = mkdtempSync(join(tmpdir(), 'seal-verify-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const r = verifyEnv(cwd);
  assert.deepEqual(r.checks.map((c) => c.name), ['node', 'git', 'rules', 'trail']);
  assert.equal(r.checks.every((c) => c.critical), true);
  assert.equal(r.ok, true);
});

test('规则目录缺失即红（critical）', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'seal-verify-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const r = verifyEnv(cwd, { rulesDir: join(ROOT, 'data', 'no-such-rules') });
  const rules = r.checks.find((c) => c.name === 'rules');
  assert.equal(r.ok, false);
  assert.equal(rules?.ok, false);
});
