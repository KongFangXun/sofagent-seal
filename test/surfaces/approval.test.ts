// test/surfaces/approval.test.ts — 审批面在 APPROVAL 法条缺席时必须 fail-closed（问题单 P3）
// 现状：法条缺席时只有 auto 判 fail，其余模式一律 pass——与满规则语义相反。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { defaultPolicy } from '../../dist/manifest/policy.js';
import { loadRulesFromDir } from '../../dist/rules/loader.js';
import { loadRuleset } from '../../dist/rules/ruleset-loader.js';
import { getSurface } from '../../dist/surfaces/registry.js';
import { runSurface } from '../../dist/surfaces/pipeline.js';
import type { SurfaceContext } from '../../dist/surfaces/types.js';

const { rules } = loadRulesFromDir(fileURLToPath(new URL('../../data/rules', import.meta.url)));
const full = loadRuleset({ name: 'p3', version: 1, rules: '*' }, rules);
/** 子集：只留 A1，APPROVAL 缺席 / subset without APPROVAL */
const noApproval = loadRuleset({ name: 'p3-sub', version: 1, rules: ['A1'] }, rules);
const policy = defaultPolicy(); // approval.mode = always-ask（默认严格声明）

const ctxOf = (ruleset: typeof full): SurfaceContext => ({ policy, ruleset, manifest: null, cwd: '/repo' });
const approval = getSurface('approval');

test('P3 满规则：weird-mode 在 always-ask 下判 fail（基线）', () => {
  const out = runSurface(approval, { mode: 'weird-mode' }, ctxOf(full));
  assert.equal(out.findings[0]?.verdict, 'fail');
});

test('P3 法条缺席：weird-mode 必须仍判 fail（不得回落 pass）', () => {
  const out = runSurface(approval, { mode: 'weird-mode' }, ctxOf(noApproval));
  assert.equal(out.findings[0]?.verdict, 'fail', '法条缺席不等于放行');
  assert.equal(out.findings[0]?.code, 'approval-bypassed');
});

test('P3 法条缺席：auto 判 fail（原行为不回归）', () => {
  const out = runSurface(approval, { mode: 'auto' }, ctxOf(noApproval));
  assert.equal(out.findings[0]?.verdict, 'fail');
});

test('P3 法条缺席：manual 与等同声明仍放行', () => {
  for (const mode of ['manual', 'always-ask']) {
    const out = runSurface(approval, { mode }, ctxOf(noApproval));
    assert.equal(out.findings[0]?.verdict, 'pass', `${mode} 应为 pass`);
  }
});
