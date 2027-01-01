// test/surfaces/memory-reach.test.ts — 记忆面由 policy.memory.keys + 读取路径触达（S3-Q1 回归）
// integration.md 曾写「记忆面不可触达」，实测可触达；这条测试把真实触达条件钉住。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { defaultPolicy } from '../../dist/manifest/policy.js';
import { loadRulesFromDir } from '../../dist/rules/loader.js';
import { loadRuleset } from '../../dist/rules/ruleset-loader.js';
import { runAll } from '../../dist/surfaces/pipeline.js';

const { rules } = loadRulesFromDir(fileURLToPath(new URL('../../data/rules', import.meta.url)));
const ruleset = loadRuleset({ name: 'mem', version: 1, rules: '*' }, rules);

test('Q1 声明 memory.keys 后，键域内的读取会触达记忆面', () => {
  const policy = defaultPolicy();
  policy.memory.keys = ['notes/'];
  const res = runAll({ reads: ['notes/a.md'], writes: [] }, { policy, ruleset, manifest: null, cwd: '/repo' });
  assert.ok(res.covered.includes('memory'), `covered=${res.covered.join(',')}`);
});

test('Q1 未声明键域时记忆面不触达（默认即最严，不是默认全开）', () => {
  const policy = defaultPolicy();
  const res = runAll({ reads: ['notes/a.md'], writes: [] }, { policy, ruleset, manifest: null, cwd: '/repo' });
  assert.ok(!res.covered.includes('memory'), `covered=${res.covered.join(',')}`);
});

test('S3-N2 路径含 `..` 必须归一后再判域，不得记成域内 pass', () => {
  const policy = defaultPolicy();
  policy.memory.keys = ['notes/'];
  const res = runAll({ reads: ['notes/public/../../private/x.md'], writes: [] }, { policy, ruleset, manifest: null, cwd: '/repo' });
  const hits = res.findings.filter((f) => f.surface === 'memory' && f.code === 'memory-in-domain');
  assert.deepEqual(hits, [], '上跳出键域的路径不得被判为域内');
});

test('S3-N2 normalizePath 折叠 . 与 ..', async () => {
  const { normalizePath } = await import('../../dist/base/scope.js');
  assert.equal(normalizePath('notes/public/../a.md'), 'notes/a.md');
  assert.equal(normalizePath('./notes//a.md/'), 'notes/a.md');
  assert.equal(normalizePath('/abs/../x.md'), '/x.md');
});
