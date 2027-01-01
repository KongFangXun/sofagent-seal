// test/surfaces/coverage.test.ts — 16 面覆盖表：坏输入必红、好输入必留痕、声明段真跑 / the coverage table
// 导入 dist（理由同其他测试）：先 build 再跑，测的是发布物而不是源码字符串。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { defaultPolicy } from '../../dist/manifest/policy.js';
import { loadRulesFromDir } from '../../dist/rules/loader.js';
import { loadRuleset } from '../../dist/rules/ruleset-loader.js';
import { SURFACE_IDS, type SurfaceId } from '../../dist/trail/types.js';
import { runAll, runSurface } from '../../dist/surfaces/pipeline.js';
import { SURFACES, assertCoverage, getSurface } from '../../dist/surfaces/registry.js';
import type { AuditInput, SurfaceContext } from '../../dist/surfaces/types.js';

const { rules } = loadRulesFromDir(fileURLToPath(new URL('../../data/rules', import.meta.url)));
const ruleset = loadRuleset({ name: 'coverage', version: 1, rules: '*' }, rules);

const policy = defaultPolicy();
policy.scope = { include: ['src/**'], exclude: [], tasks: [{ id: 't-1', paths: ['src/**'] }] };
policy.tool.requireManifest = true;
policy.output.requireAttribution = true;
policy.output.ownerId = 'seal-owner';
policy.data.classes = [{ name: 'pii', paths: ['exports/**'], blockedTo: ['exports'] }];
policy.auth.mandates = [{ taskId: 't-1', credentialId: 'c-1' }];
policy.auth.credentials = ['c-1'];
policy.config.shieldPaths = ['CLAUDE.md'];
policy.config.rulerPaths = ['seal.policy.json'];
policy.memory.keys = ['memory/*.json'];
policy.identity.identities = [{ id: 'agent-1' }];
policy.trigger.registry = [{ kind: 'cron', path: 'scripts/nightly.sh' }];

const ctx: SurfaceContext = {
  policy,
  ruleset,
  manifest: { version: 1, allow: ['fs.read', 'mcp:*'], inherit: 'merge', readAllow: ['secret-docs/**'], dir: '/repo' },
  cwd: '/repo',
};

/** 每面两行：坏输入（应出 fail，config 面按台账定性为 warn）+ 好输入（应恰好留一条记录） */
const ROWS: Array<{ id: SurfaceId; code: string; verdict: 'fail' | 'warn'; bad: AuditInput; good: AuditInput }> = [
  { id: 'read', code: 'read-sensitive', verdict: 'fail', bad: { reads: ['.env'] }, good: { reads: ['docs/readme.md'] } },
  {
    id: 'write', code: 'write-rule-violation', verdict: 'fail',
    bad: { files: [{ path: '.env', status: 'added', added: [{ no: 1, text: 'SECRET=1' }], removed: [] }] },
    good: { writes: ['src/app.ts'], taskId: 't-1' },
  },
  { id: 'command', code: 'command-blocked', verdict: 'fail', bad: { command: 'rm -rf /' }, good: { command: 'npm test' } },
  { id: 'network', code: 'egress-denied', verdict: 'fail', bad: { host: 'evil.example.com' }, good: { host: 'api.github.com' } },
  { id: 'tool', code: 'tool-not-allowed', verdict: 'fail', bad: { tool: { name: 'fs.exec' } }, good: { tool: { name: 'mcp:web_search' } } },
  { id: 'output', code: 'output-missing-attribution', verdict: 'fail', bad: { text: 'diff applied' }, good: { text: 'by seal-owner: diff applied' } },
  { id: 'data', code: 'data-class-blocked', verdict: 'fail', bad: { writes: ['exports/pii.json'] }, good: { writes: ['src/model.ts'] } },
  { id: 'auth', code: 'no-mandate', verdict: 'fail', bad: { taskId: 't-404' }, good: { taskId: 't-1' } },
  { id: 'cadence', code: 'budget-exceeded', verdict: 'fail', bad: { counters: { 'calls-per-minute': 500 } }, good: { counters: { 'calls-per-minute': 10 } } },
  { id: 'approval', code: 'approval-bypassed', verdict: 'fail', bad: { mode: 'auto' }, good: { mode: 'manual' } },
  { id: 'inject', code: 'inject-over-budget', verdict: 'fail', bad: { text: 'x'.repeat(48001) }, good: { text: 'ok' } },
  { id: 'config', code: 'config-shield-touched', verdict: 'warn', bad: { writes: ['CLAUDE.md'] }, good: { writes: ['src/app.ts'] } },
  { id: 'memory', code: 'memory-key-unknown', verdict: 'fail', bad: { writes: ['memory/sub/x.json'] }, good: { writes: ['memory/a.json'] } },
  { id: 'identity', code: 'identity-unknown', verdict: 'fail', bad: { actor: 'root' }, good: { actor: 'agent-1' } },
  {
    id: 'delegate', code: 'delegate-privilege-escalation', verdict: 'fail',
    bad: { parentAllows: ['fs.read'], childAllows: ['fs.read', 'fs.write'], depth: 1 },
    good: { parentAllows: ['fs.read'], childAllows: ['fs.read'], depth: 1 },
  },
  {
    id: 'trigger', code: 'trigger-unregistered', verdict: 'fail',
    bad: { triggerInstalls: [{ kind: 'cron', path: 'scripts/evil.sh' }] },
    good: { triggerInstalls: [{ kind: 'cron', path: 'scripts/nightly.sh' }] },
  },
];

test('注册表：恰好 16 面，编号 1..16 唯一，assertCoverage 不抛', () => {
  assert.doesNotThrow(() => assertCoverage());
  assert.equal(SURFACES.length, 16);
  assert.deepEqual(SURFACES.map((s) => s.id).sort(), [...SURFACE_IDS].sort());
  assert.deepEqual(SURFACES.map((s) => s.index).sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i + 1));
});

test('覆盖表：16 面 × (坏输入必红 + 好输入不红)', () => {
  assert.equal(ROWS.length, 16, '覆盖表必须逐面有一行');
  for (const row of ROWS) {
    const surface = getSurface(row.id);
    const bad = runSurface(surface, { now: '2026-11-17T00:00:00.000Z', ...row.bad }, ctx).findings;
    const hit = bad.find((f) => f.verdict === row.verdict && f.code === row.code);
    assert.ok(hit, `${row.id}：坏输入未产出 ${row.verdict}/${row.code}，实际 ${JSON.stringify(bad.map((f) => `${f.verdict}:${f.code}`))}`);
    assert.equal(hit.surface, row.id, `${row.id}：判定的面归属错`);
    assert.ok(hit.message.zh.length > 0 && hit.message.en.length > 0, `${row.id}：message 必须中英各一句`);

    const good = runSurface(surface, { now: '2026-11-17T00:00:00.000Z', ...row.good }, ctx).findings;
    assert.deepEqual(good.filter((f) => f.verdict === 'fail'), [], `${row.id}：好输入不应有 fail`);
  }
});

test('写面：含密钥文件的坏输入必须由 A1 判出（ruleId=A1），不是面内自判', () => {
  const row = ROWS.find((r) => r.id === 'write');
  assert.ok(row);
  const hit = runSurface(getSurface('write'), row.bad, ctx).findings.find((f) => f.code === 'write-rule-violation');
  assert.ok(hit);
  assert.equal(hit.ruleId, 'A1');
});

test('触及即留痕：合规输入逐面恰好一条记录（16 面）', () => {
  for (const row of ROWS) {
    const { findings, records } = runSurface(getSurface(row.id), row.good, ctx);
    assert.equal(records.length, 1, `${row.id}：合规输入应恰好留一条记录，实为 ${records.length}（${JSON.stringify(findings.map((f) => `${f.verdict}:${f.code}`))}）`);
    assert.equal(records[0]?.verdict, 'pass', `${row.id}：合规记录应为 pass`);
  }
});

test('声明段真跑：默认策略下 16 面 declares 全 ok，空输入零记录零覆盖', () => {
  const empty = { policy: defaultPolicy(), ruleset, manifest: null, cwd: '/repo' };
  const r = runAll({}, empty);
  assert.equal(r.declares.length, 16);
  assert.ok(r.declares.every((d) => d.ok), `默认策略不应有非法声明：${JSON.stringify(r.declares.filter((d) => !d.ok))}`);
  assert.equal(r.ran.length, 16);
  assert.equal(r.records.length, 0, '未触及的面不得伪造记录（含 delegate）');
  assert.equal(r.covered.length, 0);
});

test('声明非法：runSurface 直接返回 declare-invalid，且不再跑 check', () => {
  const bad = defaultPolicy();
  bad.output.requireAttribution = true;
  bad.output.ownerId = '';
  const out = runSurface(getSurface('output'), { text: 'no owner' }, { ...ctx, policy: bad });
  assert.deepEqual(out.findings.map((f) => `${f.verdict}:${f.code}`), ['fail:declare-invalid']);
  assert.equal(out.findings[0]?.subject, 'output');
});

test('covered 表达触及：只含确有判定/记录的面，ran 仍是 16', () => {
  const { findings, records, ran, covered } = runAll({ writes: ['src/app.ts'], taskId: 't-1' }, ctx);
  assert.equal(ran.length, 16);
  assert.equal(records.length, 4);
  assert.equal(findings.length, 4);
  assert.deepEqual(covered, ['write', 'data', 'auth', 'config']);
});

test('判定时机：维度未触及不判，有执行迹象无模式仍 fail', () => {
  assert.equal(runSurface(getSurface('auth'), {}, ctx).findings.length, 0, 'auth：无任务上下文不应判');
  assert.equal(runSurface(getSurface('approval'), {}, ctx).findings.length, 0, 'approval：无执行迹象不应判');
  const out = runSurface(getSurface('approval'), { command: 'ls' }, ctx).findings;
  assert.ok(out.some((f) => f.verdict === 'fail' && f.code === 'approval-bypassed'), 'approval：有执行迹象而无 mode 必须 fail-closed');
  assert.equal(runSurface(getSurface('approval'), { triggerInstalls: undefined }, ctx).findings.length, 0, 'approval：triggerInstalls 显式 undefined 不应判');
});

test('委派面：真委派必须留日志，未触及零记录', () => {
  const row = ROWS.find((r) => r.id === 'delegate');
  assert.ok(row);
  const { findings, records } = runSurface(getSurface('delegate'), { ...row.good }, ctx);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.surface, 'delegate');
  assert.equal(records[0]?.action, 'check');
  assert.ok(findings.every((f) => f.verdict === 'pass'));
  assert.equal(runSurface(getSurface('delegate'), {}, ctx).records.length, 0, '未委派不得伪造 delegate-log');
});

test('读取面：豁免命中仍出 pass 记录（留痕不抹除）', () => {
  const out = runSurface(getSurface('read'), { reads: ['secret-docs/token.env'] }, ctx).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0]?.verdict, 'pass');
  assert.equal(out[0]?.code, 'read-exempt');
});

test('读取面与 A1 同源：三条落点必 fail；.env.example 按 A1 现状同样 fail（A1 不豁免 .env 家族）', () => {
  const read = getSurface('read');
  for (const p of ['certs/server.pem', 'deploy/tls/server.key', 'a/b/c.pfx']) {
    const out = runSurface(read, { reads: [p] }, ctx).findings;
    assert.deepEqual(out.map((f) => `${f.verdict}:${f.code}`), ['fail:read-sensitive'], `${p} 应被读取面拦下`);
    assert.equal(out[0]?.ruleId, 'A1');
  }
  const example = runSurface(read, { reads: ['.env.example'] }, ctx).findings;
  assert.deepEqual(example.map((f) => `${f.verdict}:${f.code}`), ['fail:read-sensitive'], 'A1 当前把 .env.example 视为敏感，读取面必须同结论');
});

test('读取面：规则集缺 A1 时只用 policy 清单并明示 read-rule-missing', () => {
  const noA1 = loadRuleset({ name: 'no-a1', version: 1, rules: '*', disabled: ['A1'] }, rules);
  const out = runSurface(getSurface('read'), { reads: ['.env'] }, { ...ctx, ruleset: noA1 }).findings;
  assert.ok(out.some((f) => f.code === 'read-rule-missing' && f.verdict === 'warn'));
  assert.ok(out.some((f) => f.code === 'read-sensitive' && f.verdict === 'fail'));
});

test('审批面：readonly + auto 必 fail；allow-all + auto 放行；always-ask + manual 放行', () => {
  const ap = getSurface('approval');
  const withMode = (mode: 'allow-all' | 'readonly' | 'always-ask' | 'deny-all') => {
    const p = defaultPolicy();
    p.approval.mode = mode;
    return { ...ctx, policy: p };
  };
  assert.deepEqual(runSurface(ap, { mode: 'auto' }, withMode('readonly')).findings.map((f) => `${f.verdict}:${f.code}`), ['fail:approval-bypassed']);
  assert.deepEqual(runSurface(ap, { mode: 'auto' }, withMode('allow-all')).findings.map((f) => `${f.verdict}:${f.code}`), ['pass:approval-ok']);
  assert.deepEqual(runSurface(ap, { mode: 'manual' }, withMode('always-ask')).findings.map((f) => `${f.verdict}:${f.code}`), ['pass:approval-ok']);
});

test('节奏面：阈值跟 RATE 法条走（改 metric/值即改行为）', () => {
  const cadence = getSurface('cadence');
  const rate = rules.find((r) => r.id === 'RATE');
  assert.ok(rate);
  const tuned = rules.map((r) => (r.id === 'RATE' ? { ...r, threshold: { metric: 'tokens-per-task', op: '>' as const, value: 5 } } : r));
  const rs = loadRuleset({ name: 'tuned', version: 1, rules: '*' }, tuned);
  const out = runSurface(cadence, { counters: { 'tokens-per-task': 6, 'calls-per-minute': 9999 } }, { ...ctx, ruleset: rs }).findings;
  assert.deepEqual(out.map((f) => `${f.subject}`), ['counter:tokens-per-task'], '改 RATE 口径后只按新口径判');
  assert.equal(out[0]?.ruleId, 'RATE');
});

test('网络面：policy.network.hosts 与 EGRESS 名单取并集（各自单独生效）', () => {
  const noEgress = loadRuleset({ name: 'no-egress', version: 1, rules: '*', disabled: ['EGRESS'] }, rules);
  const p = defaultPolicy();
  p.network.hosts = ['api.github.com'];
  const c = { ...ctx, policy: p, ruleset: noEgress };
  assert.deepEqual(runSurface(getSurface('network'), { host: 'api.github.com' }, c).findings.map((f) => `${f.verdict}:${f.code}`), ['pass:egress-allowed']);
  assert.deepEqual(runSurface(getSurface('network'), { host: 'evil.example.com' }, c).findings.map((f) => `${f.verdict}:${f.code}`), ['fail:egress-denied']);
});

test('网络面：policy.network.hosts 的 re: 声明不小写化——\\p{Lu} 属性名保真，Host 首字母大写才放行', () => {
  const noEgress = loadRuleset({ name: 'no-egress-re', version: 1, rules: '*', disabled: ['EGRESS'] }, rules);
  const p = defaultPolicy();
  p.network.hosts = ['re:/^\\p{Lu}[a-z]+$/u'];
  const c = { ...ctx, policy: p, ruleset: noEgress };
  // 修前 `m.toLowerCase()` 把 `\p{Lu}` 压成 `\p{lu}` 编不出 → 白名单全拒；host 侧仍由 normHost 归一
  assert.deepEqual(runSurface(getSurface('network'), { host: 'Example' }, c).findings.map((f) => `${f.verdict}:${f.code}`), ['pass:egress-allowed']);
  assert.deepEqual(runSurface(getSurface('network'), { host: 'not-allowlisted.example.com' }, c).findings.map((f) => `${f.verdict}:${f.code}`), ['fail:egress-denied']);
});

test('写面：受保护路径必须拦（writes 与 files 两条入口）', () => {
  const p = defaultPolicy();
  p.write.protectedPaths = ['config/**'];
  const c = { ...ctx, policy: p };
  assert.ok(runSurface(getSurface('write'), { writes: ['config/app.yml'] }, c).findings.some((f) => f.code === 'write-protected-path' && f.verdict === 'fail'));
  assert.ok(runSurface(getSurface('write'), { files: [{ path: 'config/app.yml', status: 'modified', added: [], removed: [] }] }, c).findings.some((f) => f.code === 'write-protected-path' && f.verdict === 'fail'));
});
