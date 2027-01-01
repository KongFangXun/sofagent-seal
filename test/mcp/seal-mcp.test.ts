// test/mcp/seal-mcp.test.ts — mcp/sofagent-mcp-seal 壳：stdio 握手 / tools/list 恰 2 工具 / check·trail 接线 / 退出码映射 / env 白名单
import test, { before, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, maliciousRepo, seal } from '../cli/harness.ts';
import { validateArgs, toolByName, buildArgv } from '../../mcp/sofagent-mcp-seal/src/schema.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const shellBuild = join(repoRoot, 'mcp/sofagent-mcp-seal/scripts/build.mjs');
const shellServer = join(repoRoot, 'mcp/sofagent-mcp-seal/dist/server.mjs');
const shellSrc = join(repoRoot, 'mcp/sofagent-mcp-seal/src/server.mjs');

interface Shell {
  child: ChildProcess;
  call: (method: string, params?: unknown) => Promise<Record<string, unknown>>;
}

function startShell(extraEnv: Record<string, string> = {}): Shell {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  const child = spawn(process.execPath, [shellServer], {
    cwd: repoRoot,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  let buf = '';
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line) as Record<string, unknown> & { id?: number };
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      }
    }
  });
  let nextId = 0;
  const call = (method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  return { child, call };
}

/** 两条违规记录入链（.env + id_rsa），供 trail --verify 对照 */
function twoRecords(t: TestContext): string {
  const dir = maliciousRepo(t);
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir });
  const r = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir });
  assert.equal(r.rc, 2);
  return dir;
}

before(() => {
  execFileSync(process.execPath, [shellBuild], { cwd: repoRoot, stdio: 'pipe' });
});

test('未 initialize 调 tools/list → -32002', async () => {
  const s = startShell();
  try {
    const r = await s.call('tools/list', {});
    assert.equal((r.error as { code: number }).code, -32002);
  } finally {
    s.child.kill();
  }
});

test('initialize 后 tools/list 恰为 check/trail，不含 record/doctor', async () => {
  const s = startShell();
  try {
    const init = await s.call('initialize', {});
    assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, 'sofagent-mcp-seal');
    const list = await s.call('tools/list', {});
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(tools.map((t) => t.name), ['check', 'trail']);
    assert.ok(!tools.some((t) => ['record', 'doctor'].includes(t.name)));
  } finally {
    s.child.kill();
  }
});

test('check 空 diff 工作树 → rc=2 路径：isError:true + _meta.data.rc=2', async (t) => {
  const dir = makeRepo(t);
  const s = startShell();
  try {
    await s.call('initialize', {});
    const r = await s.call('tools/call', { name: 'check', arguments: { cwd: dir } });
    assert.equal(r.error, undefined);
    const result = r.result as { isError: boolean; _meta: { data: { rc: number } }; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.equal(result._meta.data.rc, 2);
    const readout = JSON.parse(result.content[0].text) as { rc: number };
    assert.equal(readout.rc, 2);
  } finally {
    s.child.kill();
  }
});

test('check 有暂存改动的夹具：出 --json 读数，不走 -32603', async (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'note.txt'), 'hello\n');
  execFileSync('git', ['add', 'note.txt'], { cwd: dir });
  const s = startShell();
  try {
    await s.call('initialize', {});
    const r = await s.call('tools/call', { name: 'check', arguments: { cwd: dir, staged: true } });
    assert.equal(r.error, undefined);
    const result = r.result as { content: Array<{ text: string }> };
    const readout = JSON.parse(result.content[0].text) as { diff: { files: number } };
    assert.ok(readout.diff.files >= 1);
  } finally {
    s.child.kill();
  }
});

test('trail --verify 对既有夹具链回 header + records，chain=ok', async (t) => {
  const dir = twoRecords(t);
  const s = startShell();
  try {
    await s.call('initialize', {});
    const r = await s.call('tools/call', { name: 'trail', arguments: { cwd: dir, verify: true } });
    assert.equal(r.error, undefined);
    const result = r.result as { content: Array<{ text: string }> };
    const out = JSON.parse(result.content[0].text) as {
      header: { type: string; chain: string };
      records: unknown[];
    };
    assert.equal(out.header.type, 'header');
    assert.equal(out.header.chain, 'ok');
    assert.equal(out.records.length, 2);
  } finally {
    s.child.kill();
  }
});

test('未知工具名 → -32602；入参类型错 → -32602', async () => {
  const s = startShell();
  try {
    await s.call('initialize', {});
    const u = await s.call('tools/call', { name: 'record', arguments: {} });
    assert.equal((u.error as { code: number }).code, -32602);
    const b = await s.call('tools/call', { name: 'trail', arguments: { limit: 'abc' } });
    assert.equal((b.error as { code: number }).code, -32602);
  } finally {
    s.child.kill();
  }
});

test('trail limit 浮点 / 负数 / 字符串 → -32602，前置闸拦下不 spawn', async () => {
  const s = startShell();
  try {
    await s.call('initialize', {});
    for (const limit of [1.5, -1, '3']) {
      const r = await s.call('tools/call', { name: 'trail', arguments: { limit } });
      assert.equal((r.error as { code: number }).code, -32602);
    }
  } finally {
    s.child.kill();
  }
});

test('validateArgs 整数闸：limit 非整数抛 -32602；整数 ≥0 放行', () => {
  const trail = toolByName('trail');
  assert.ok(trail);
  for (const v of [1.5, -1, '3', null, true]) {
    assert.throws(
      () => validateArgs(trail, { limit: v }),
      (e: { code: number }) => e.code === -32602,
    );
  }
  assert.deepEqual(validateArgs(trail, { limit: 3 }), { limit: 3 });
});

test('坏 JSON 请求行 → -32602（与主仓 / s1m 壳同码）', async () => {
  const child = spawn(process.execPath, [shellServer], {
    cwd: repoRoot,
    env: { ...process.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  const got = new Promise<Record<string, unknown>>((resolve) => {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      const line = d.split('\n').find((x) => x.trim());
      if (line) resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
  child.stdin?.write('{ this is not json }\n');
  try {
    const r = await got;
    assert.equal((r.error as { code: number }).code, -32602);
  } finally {
    child.kill();
  }
});

test('env 白名单：壳源码不透传全量 process.env（静态断言无 ...process.env 展开）', () => {
  const src = readFileSync(shellSrc, 'utf8');
  assert.doesNotMatch(src, /\.\.\.process\.env/);
  assert.match(src, /SOFAGENT_/);
  assert.match(src, /SEAL_/);
});

test('C-08/C-09/C-13 原型键拒 -32602、capabilities 不含未实现 resources、-- 起首值等值 argv', async () => {
  const checkTool = toolByName('check');
  assert.ok(checkTool);
  assert.deepEqual(buildArgv(checkTool!, { 'emit-text': '--foo', read: ['--json', 'normal'] }), ['--emit-text=--foo', '--read=--json', '--read', 'normal']);
  for (const k of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.throws(() => validateArgs(toolByName('trail')!, JSON.parse(`{"${k}":"x"}`)), (e: { code?: number }) => e.code === -32602);
  }
  const s = startShell();
  try {
    const init = await s.call('initialize', {});
    const caps = (init.result as { capabilities: Record<string, unknown> }).capabilities;
    assert.deepEqual(caps, { tools: { listChanged: false } });
    const r = await s.call('resources/list', {});
    assert.equal((r.error as { code: number }).code, -32601);
    const unk = await s.call('tools/call', { name: 'trail', arguments: { constructor: 'x' } });
    assert.equal((unk.error as { code: number }).code, -32602);
  } finally {
    s.child.kill();
  }
});

test('C-10 trail limit:0 返回 {header, records:[]} 包装结构', async (t) => {
  const dir = twoRecords(t);
  const s = startShell();
  try {
    await s.call('initialize', {});
    const r = await s.call('tools/call', { name: 'trail', arguments: { cwd: dir, limit: 0 } });
    const result = r.result as { content: Array<{ text: string }> };
    const parsed = JSON.parse(result.content[0].text) as { header: { type: string }; records: unknown[] };
    assert.equal(parsed.header.type, 'header');
    assert.ok(Array.isArray(parsed.records));
    assert.equal(parsed.records.length, 0);
  } finally {
    s.child.kill();
  }
});
