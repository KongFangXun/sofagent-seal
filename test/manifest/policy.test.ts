// test/manifest/policy.test.ts — 默认值 + 非法配置必报错且回落（不静默收下）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultPolicy, loadPolicy } from '../../dist/manifest/policy.js';
import { matchesPath } from '../../dist/manifest/tools-manifest.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function file(body: unknown): { path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'seal-policy-'));
  const path = join(dir, 'seal.policy.json');
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('默认值：8 条敏感正则 · always-ask · 预算 120/200000 · 48000B · 深度 2', () => {
  const p = defaultPolicy();
  assert.equal(p.read.sensitive.length, 8);
  assert.ok(p.read.sensitive.includes('*.pem') && p.read.sensitive.includes('id_rsa'));
  assert.deepEqual(p.read.readAllow, []);
  assert.deepEqual(p.scope.include, []);
  assert.equal(p.approval.mode, 'always-ask');
  assert.equal(p.tool.requireManifest, false);
  assert.equal(p.tool.manifestFile, 'seal-tools.json');
  assert.equal(p.inject.maxBytes, 48000);
  assert.equal(p.cadence.maxCallsPerMinute, 120);
  assert.equal(p.cadence.maxTokensPerTask, 200000);
  assert.equal(p.delegate.maxDepth, 2);
  assert.equal(p.output.requireAttribution, false, '默认自洽：不要求归属时不需要 ownerId');
  assert.equal(p.output.ownerId, '');
});

test('默认值每次是新副本：改一份不污染下一份', () => {
  const a = defaultPolicy();
  a.read.sensitive.push('x');
  a.approval.mode = 'allow-all';
  const b = defaultPolicy();
  assert.equal(b.read.sensitive.length, 8);
  assert.equal(b.approval.mode, 'always-ask');
});

test('无文件：默认值且 errors 为空', () => {
  const r = loadPolicy();
  assert.deepEqual(r.errors, []);
  assert.equal(r.policy.approval.mode, 'always-ask');
});

test('合法文件：逐字段覆盖', (t) => {
  const f = file({ approval: { mode: 'readonly' }, cadence: { maxCallsPerMinute: 10 }, read: { sensitive: ['custom'] }, delegate: { maxDepth: 5 } });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.deepEqual(r.errors, []);
  assert.equal(r.policy.approval.mode, 'readonly');
  assert.equal(r.policy.cadence.maxCallsPerMinute, 10);
  assert.equal(r.policy.cadence.maxTokensPerTask, 200000, '未写的兄弟字段保留默认');
  assert.deepEqual(r.policy.read.sensitive, ['custom']);
  assert.equal(r.policy.delegate.maxDepth, 5);
});

test('非法文件：每个坏字段报错并回落默认（不静默收下）', (t) => {
  const f = file({
    approval: { mode: 'sometimes' },
    cadence: { maxCallsPerMinute: 'ten', maxTokensPerTask: -1 },
    read: { sensitive: 'not-an-array' },
    data: { classes: [{ name: 'pii' }] },
    delegate: { maxDepth: 1 },
  });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.ok(r.errors.length >= 4, `应有 ≥4 条错误，实为 ${r.errors.length}`);
  assert.equal(r.policy.approval.mode, 'always-ask', '坏模式回落默认');
  assert.equal(r.policy.cadence.maxCallsPerMinute, 120);
  assert.equal(r.policy.cadence.maxTokensPerTask, -1, '整数字段只校验类型：负值合法但需业务面自检');
  assert.equal(r.policy.read.sensitive.length, 8);
  assert.deepEqual(r.policy.data.classes, [], '缺字段的 class 整项丢弃');
  assert.equal(r.policy.delegate.maxDepth, 1, '合法字段照收');
});

test('未知键：顶层与各面槽内都进 errors（不静默丢）', (t) => {
  const f = file({ read: { sensitve: ['typo'] }, novel: 1 });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.ok(r.errors.some((e) => e.includes('read.sensitve')), `应报 read 槽内未知键，实为 ${JSON.stringify(r.errors)}`);
  assert.ok(r.errors.some((e) => e.includes('novel')), '应报顶层未知键');
  assert.deepEqual(r.policy.read.sensitive.length, 8, '未知键不影响默认值');
});

test('R1 拒绝类清单坏 re: 装载即报错并进 fatal：护盾不许静默失效', (t) => {
  const f = file({
    write: { protectedPaths: ['re:/(?/', '/etc/cron.d/x'] },
    config: { shieldPaths: ['re:/x/gz'] },
    read: { sensitive: ['re:/(a+)+b/'] },
  });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.ok(r.errors.some((e) => e.includes('write.protectedPaths')), `protectedPaths 坏 re: 必报错，实为 ${JSON.stringify(r.errors)}`);
  assert.ok(r.errors.some((e) => e.includes('config.shieldPaths')), `shieldPaths 坏 re: 必报错，实为 ${JSON.stringify(r.errors)}`);
  assert.ok(r.errors.some((e) => e.includes('read.sensitive')), `sensitive 高风险量词必报错，实为 ${JSON.stringify(r.errors)}`);
  assert.ok(r.fatal.length >= 3, '三条都属意图失效，check 应拒跑');
  assert.deepEqual(r.policy.write.protectedPaths, ['re:/(?/', '/etc/cron.d/x'], '合法项照收，坏项仍留在清单里（运行期按命中兜底）');
});

test('R1 数组位类型不符必进 fatal：一个类型笔误不得让护盾静默归零', (t) => {
  const f = file({
    config: { rulerPaths: 'data/rules/**', shieldPaths: 'data/rules/**' },
    read: { sensitive: 'x' },
    network: { hosts: 'example.com' },
    novel: 1,
  });
  t.after(f.done);
  const r = loadPolicy(f.path);
  for (const at of ['config.rulerPaths', 'config.shieldPaths', 'read.sensitive', 'network.hosts']) {
    assert.ok(r.fatal.some((e) => e.includes(at)), `${at} 类型不符必须进 fatal（check 应拒跑），实为 ${JSON.stringify(r.fatal)}`);
  }
  assert.equal(r.fatal.some((e) => e.includes('novel')), false, '未知键仍只告警，不得进 fatal（既有设计）');
});

test('R1 合法 re: 与普通通配不受影响：装载零错误', (t) => {
  const f = file({
    write: { protectedPaths: ['re:/^\\/etc\\/(.+)$/i', '/etc/cron.d/*'] },
    config: { shieldPaths: ['re:/^\\.seal\\/policy\\.json$/'] },
  });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.fatal, []);
});

test('坏文件：非 JSON / 非对象 / 不存在 都报错且默认值可用', (t) => {
  const bad = file('{ nope');
  t.after(bad.done);
  const r1 = loadPolicy(bad.path);
  assert.equal(r1.errors.length, 1);
  assert.equal(r1.policy.approval.mode, 'always-ask');

  const arr = file('[]');
  t.after(arr.done);
  const r2 = loadPolicy(arr.path);
  assert.equal(r2.errors.length, 1);

  const r3 = loadPolicy('/nonexistent/seal.policy.json');
  assert.equal(r3.errors.length, 1);
  assert.equal(r3.policy.inject.maxBytes, 48000);
});

test('B3 阻断5：策略裸串（非 re:）也过回溯护栏——被审仓策略文件不得挂死 check', (t) => {
  for (const bad of ['(a{2,}){2,}$', '(\\w+)\\1+$']) {
    const f = file({ read: { sensitive: [bad] } });
    t.after(f.done);
    const r = loadPolicy(f.path);
    assert.ok(r.errors.some((e) => e.includes('read.sensitive') && e.includes('高风险回溯')), `裸串 ${bad} 必须装载期报错，实为 ${JSON.stringify(r.errors)}`);
    assert.ok(r.fatal.length >= 1, `裸串 ${bad} 属意图失效，必须进 fatal（check 拒跑）`);
  }
});

test('B3 阻断5：re: 前缀的嵌套量词与反向引用同样装载期拒收', (t) => {
  for (const bad of ['re:/(a{2,}){2,}$/', 're:/(\\w+)\\1+$/']) {
    const f = file({ read: { sensitive: [bad] } });
    t.after(f.done);
    const r = loadPolicy(f.path);
    assert.ok(r.fatal.length >= 1, `${bad} 必须进 fatal（check 拒跑）`);
  }
});

test('B3 阻断5 对照：正常正则与未量词化的反向引用不受影响', (t) => {
  const f = file({ read: { sensitive: ['^\\.env$', 'credentials(\\.\\w+)?$', '(\\d{1,3}\\.){3}\\d{1,3}', '(\\w+)\\1'] } });
  t.after(f.done);
  const r = loadPolicy(f.path);
  assert.deepEqual(r.errors, [], '线性可判的写法照常装载零错误');
  assert.deepEqual(r.fatal, []);
});

test('R2 策略敏感清单旧写法 /body/flags：stderr 出声但 errors/fatal 皆空（rc 不变）', (t) => {
  const f = file({ read: { sensitive: ['/^\\.env-legacy$/i', '\\.pem$'] } });
  t.after(f.done);
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
  let r: ReturnType<typeof loadPolicy>;
  try { r = loadPolicy(f.path); } finally { console.warn = orig; }
  assert.deepEqual(r.errors, [], '旧写法只 warn，不进 errors');
  assert.deepEqual(r.fatal, [], '不判 intent 失真 → check 不拒');
  assert.ok(warns.some((w) => w.includes('read.sensitive') && w.includes('不再拆成 body+flags')), `须出现 warn，实得 ${JSON.stringify(warns)}`);
  assert.equal(warns.some((w) => w.includes('\\.pem$')), false, '正则式裸串（不含 /body/flags 形态）不触发');
});

test('模板 readAllow 生效：templates/seal.policy.json 的豁免匹配 docs/** 且不匹配 src/**（净收紧：原 "^docs/" 按字面永不命中）', (t) => {
  const tpl = join(REPO, 'templates', 'seal.policy.json');
  const r = loadPolicy(tpl);
  assert.deepEqual(r.errors, [], `模板须合法装载，实得 ${JSON.stringify(r.errors)}`);
  assert.deepEqual(r.fatal, []);
  assert.equal(r.policy.read.readAllow.length, 1, `模板 readAllow 须恰一条，实得 ${JSON.stringify(r.policy.read.readAllow)}`);
  const [pattern] = r.policy.read.readAllow;
  assert.equal(matchesPath(pattern as string, 'docs/x.md'), true, `模板 readAllow 须匹配 docs/x.md，模式 ${pattern}`);
  assert.equal(matchesPath(pattern as string, 'src/x.ts'), false, `模板 readAllow 不得匹配 src/x.ts，模式 ${pattern}`);
  assert.equal(matchesPath('^docs/', 'docs/x.md'), false, '对照：旧模板值 "^docs/" 按字面/通配永不命中——这正是本次修正的缺陷');
});

test('C-01 回归：超 500 字高危嵌套裸串装载期进 fatal，无害超长字面串不误杀', (t) => {
  const bad = file({ version: 1, read: { sensitive: [`${'x'.repeat(510)}(a+)+$`] } });
  t.after(bad.done);
  const rBad = loadPolicy(bad.path);
  assert.ok(rBad.fatal.length > 0, '>500 高危裸串须进 fatal');
  assert.ok(rBad.errors.some((e) => e.includes('read.sensitive') && e.includes('高风险回溯')), 'errors 须点名 read.sensitive 与高风险回溯');
  const ok = file({ version: 1, read: { sensitive: [`docs/${'a'.repeat(520)}`] } });
  t.after(ok.done);
  const rOk = loadPolicy(ok.path);
  assert.deepEqual(rOk.fatal, [], '无害超长字面串不得因长度被拒');
  assert.deepEqual(rOk.errors, []);
});
