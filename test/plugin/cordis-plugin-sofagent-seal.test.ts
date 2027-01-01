// test/plugin/cordis-plugin-sofagent-seal.test.ts — 插件前置拦截故障分流：判定源不可用 fail-closed 拒绝执行；零覆盖 rc=2 无 fail 放行。
// 伪 CLI 经 SEAL_STUB_MODE 控制（env 白名单透传 SEAL_ 前缀），插件仓根由临时目录注入；与 test/mcp/ 同口径：子包测试落仓根 test/。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const PLUGIN_DIR = fileURLToPath(new URL('../../plugin/cordis-plugin-sofagent-seal/', import.meta.url));
const SRC = join(PLUGIN_DIR, 'src', 'index.ts');

/** 伪 cli.js：按 SEAL_STUB_MODE 分流——busy 忙等到超时；badjson rc=2 吐坏 JSON；exit1；clean rc=2 无 fail；hit rc=2 含 fail */
const STUB = `
const mode = process.env.SEAL_STUB_MODE || 'clean';
const reply = () => {
  if (mode === 'badjson') { process.stdout.write('not-json{'); process.exit(2); }
  if (mode === 'exit1') { process.stderr.write('usage boom'); process.exit(1); }
  if (mode === 'clean') { process.stdout.write(JSON.stringify({ findings: [] })); process.exit(2); }
  if (mode === 'hit') { process.stdout.write(JSON.stringify({ findings: [{ verdict: 'fail', ruleId: 'A1', subject: 'toy/x.env', message: { zh: '命中' } }] })); process.exit(2); }
};
if (mode === 'busy') { const t = Date.now(); while (Date.now() - t < 20000) { /* 忙等超 timeout */ } reply(); }
else reply();
`;

/** 构造临时仓根：dist/cli.js 为桩；把插件 src 的仓根解析改为该临时目录后拷成 dist/index.js */
function mkPlugin(tmp: string, timeoutMs: number): string {
  const repo = mkdtempSync(join(tmp, 'seal-stub-'));
  mkdirSync(join(repo, 'dist'));
  writeFileSync(join(repo, 'dist', 'cli.js'), STUB);
  const dist = join(tmp, `plugin-${timeoutMs}-`);
  mkdirSync(dist, { recursive: true });
  let src = readFileSync(SRC, 'utf8');
  src = src.replace(/^const repoRoot = .*$/m, `const repoRoot = ${JSON.stringify(repo)}`);
  src = src.replace(/^const TIMEOUT_MS = \d+$/m, `const TIMEOUT_MS = ${timeoutMs}`);
  const out = join(dist, `index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  writeFileSync(out, src);
  return out;
}

/** 跑 pre-execute：返回 { deny, nextCount, stderr } */
async function run(pluginPath: string, mode: string) {
  const prev = process.env.SEAL_STUB_MODE;
  process.env.SEAL_STUB_MODE = mode;
  const mod = await import(pathToFileURL(pluginPath).href);
  const handlers: Record<string, (e: unknown, n: () => Promise<unknown>) => Promise<unknown>> = {};
  const ctx = { on: (n: string, fn: never) => { handlers[n] = fn; return () => {} }, provide: () => {} };
  mod.default.apply(ctx);
  let nextCount = 0;
  const next = async () => { nextCount += 1; return 'NEXT_RETURN' };
  const errs: string[] = [];
  const origErr = process.stderr.write.bind(process.stderr);
  (process.stderr as unknown as { write: (c: string) => boolean }).write = (c: string) => { errs.push(c); return true };
  let ret: { kind?: string; reason?: string } | undefined;
  try { ret = await handlers['tools/pre-execute']({}, next) as typeof ret; }
  finally {
    (process.stderr as unknown as { write: typeof origErr }).write = origErr;
    if (prev === undefined) delete process.env.SEAL_STUB_MODE; else process.env.SEAL_STUB_MODE = prev;
  }
  return { deny: !!(ret && ret.kind === 'deny'), reason: (ret && ret.reason) || '', nextCount, stderr: errs.join('') };
}

const TMP = mkdtempSync(join(tmpdir(), 'seal-plugin-test-'));
test.after(() => { rmSync(TMP, { recursive: true, force: true }) });

test('a. 伪 cli 超时（忙等 > timeout）→ fail-closed 拒绝执行，next 不被调用，告警含 TIMEOUT', async () => {
  const r = await run(mkPlugin(TMP, 300), 'busy');
  assert.equal(r.deny, true, '须拒绝');
  assert.equal(r.nextCount, 0, 'next 不得被调用');
  assert.match(r.stderr, /fail-closed/);
  assert.match(r.stderr, /TIMEOUT/);
  assert.match(r.reason, /TIMEOUT/);
});

test('b. 伪 cli rc=2 吐坏 JSON → 拒绝执行，告警含 BAD_JSON', async () => {
  const r = await run(mkPlugin(TMP, 5000), 'badjson');
  assert.equal(r.deny, true, '须拒绝');
  assert.equal(r.nextCount, 0, 'next 不得被调用');
  assert.match(r.stderr, /fail-closed/);
  assert.match(r.stderr, /BAD_JSON/);
  assert.match(r.reason, /BAD_JSON/);
});

test('c. 伪 cli 非零非 2 退出码（exit 1）→ 拒绝执行，告警含 EXIT_1', async () => {
  const r = await run(mkPlugin(TMP, 5000), 'exit1');
  assert.equal(r.deny, true, '须拒绝');
  assert.equal(r.nextCount, 0, 'next 不得被调用');
  assert.match(r.stderr, /fail-closed/);
  assert.match(r.stderr, /EXIT_1/);
  assert.match(r.reason, /EXIT_1/);
});

test('d. 伪 cli rc=2 干净（findings 无 fail）→ UNCOVERED 保持放行', async () => {
  const r = await run(mkPlugin(TMP, 5000), 'clean');
  assert.equal(r.deny, false, '不得拒绝（零覆盖不算命中）');
  assert.equal(r.nextCount, 1, 'next 须被调用恰 1 次');
  assert.match(r.stderr, /零覆盖未审/);
  assert.doesNotMatch(r.stderr, /fail-closed/);
});

test('e. 伪 cli rc=2 真实 fail → 审计否决（原有行为不变）', async () => {
  const r = await run(mkPlugin(TMP, 5000), 'hit');
  assert.equal(r.deny, true, '须拒绝');
  assert.equal(r.nextCount, 0, 'next 不得被调用');
  assert.match(r.stderr, /审计否决/);
  assert.match(r.reason, /A1/);
  assert.match(r.reason, /toy\/x\.env/);
  assert.doesNotMatch(r.stderr, /fail-closed/);
});
