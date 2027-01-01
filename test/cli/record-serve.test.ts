// test/cli/record-serve.test.ts — `seal record --serve` 常驻 NDJSON 通道：
// 顺序 seq 递增 / 坏事件拒记后续继续 / 封存 code=2 / 与 --event 同链同格式 / 坏 JSON 不崩 / 并发多进程靠既有文件锁
import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, seal, tmpDir } from './harness.ts';

interface ServeDoc { ok: boolean; id?: string | number; seq?: number; code?: number; hashVersion?: number; prevHash?: string; hmacSig?: string | null; trail?: string; error?: string }

/** 起一个常驻 serve 子进程；ask 发一行请求并按 FIFO 顺序收回执；exit 收尾 EOF */
function startServe(cwd: string, env: Record<string, string> = {}, cliArgs: string[] = []) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  delete childEnv.SEAL_HMAC_KEY;
  delete childEnv.SEAL_HMAC_KEY_FILE;
  if (env.SEAL_HMAC_KEY !== undefined) childEnv.SEAL_HMAC_KEY = env.SEAL_HMAC_KEY;
  if (env.SEAL_HMAC_KEY_FILE !== undefined) childEnv.SEAL_HMAC_KEY_FILE = env.SEAL_HMAC_KEY_FILE;
  const child = spawn(process.execPath, [CLI, 'record', '--serve', ...cliArgs], { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters: Array<(d: ServeDoc) => void> = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line === '') continue;
      const doc = JSON.parse(line) as ServeDoc;
      waiters.shift()?.(doc);
    }
  });
  const ask = (req: unknown): Promise<ServeDoc> => new Promise((resolve) => {
    waiters.push(resolve);
    child.stdin.write(`${JSON.stringify(req)}\n`);
  });
  const exit = (): Promise<number> => new Promise((resolve) => {
    child.on('close', (code) => resolve(code ?? -1));
    child.stdin.end();
  });
  return { ask, exit, child };
}

const EV = (subject: string, extra = '{}'): Record<string, unknown> => ({ surface: 'approval', action: 'record', subject, verdict: 'pass', ...JSON.parse(extra) });
const trailOf = (dir: string): string => join(dir, '.seal', 'trail.jsonl');
const lines = (dir: string): number => readFileSync(trailOf(dir), 'utf8').split('\n').filter((l) => l.trim() !== '').length;

test('serve 多行顺序：seq 严格递增，回执字段与 --json 同格式（hashVersion 2 / prevHash / hmacSig 32hex）', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const a = await s.ask({ event: EV('serve:ap1') });
  const b = await s.ask({ event: EV('serve:ap2') });
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.equal(a.seq, 1); assert.equal(b.seq, 2);
  assert.equal(a.hashVersion, 2); assert.equal(b.hashVersion, 2);
  assert.match(a.hmacSig as string, /^[0-9a-f]{32}$/u);
  assert.match(b.hmacSig as string, /^[0-9a-f]{32}$/u);
  assert.notEqual(b.prevHash, a.prevHash);
  assert.equal(a.trail, join(realpathSync(dir), '.seal', 'trail.jsonl'));
  assert.equal(await s.exit(), 0);
  assert.equal(lines(dir), 2);
});

test('坏 JSON / 非对象 / 缺 event：回 code=1 且进程不崩，后续合法事件继续入链', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const badJson = await s.ask('not-json');
  const arr = await s.ask([1, 2]);
  const nil = await s.ask(null);
  const noEvent = await s.ask({ subject: 'x' });
  for (const d of [badJson, arr, nil, noEvent]) {
    assert.equal(d.ok, false); assert.equal(d.code, 1);
  }
  const ok = await s.ask({ event: EV('serve:ok') });
  assert.equal(ok.ok, true); assert.equal(ok.seq, 1);
  assert.equal(await s.exit(), 0);
  assert.equal(lines(dir), 1);
});

test('事件校验拒记（枚举外 / 非契约键）：code=1 不落链，后续事件继续', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const badSurface = await s.ask({ event: { surface: 'nope', action: 'record', subject: 'x', verdict: 'pass' } });
  const inject = await s.ask({ event: { ...EV('serve:ap2'), type: 'header' } });
  assert.equal(badSurface.ok, false); assert.equal(badSurface.code, 1);
  assert.equal(inject.ok, false); assert.equal(inject.code, 1);
  const ok = await s.ask({ event: EV('serve:ap3') });
  assert.equal(ok.ok, true);
  assert.equal(await s.exit(), 0);
  assert.equal(lines(dir), 1);
});

test('账本封存：回执 code=2（与 CLI rc=2 同语义），后续仍拒记；stderr 不崩', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const first = await s.ask({ event: EV('serve:seal1') });
  assert.equal(first.ok, true);
  chmodSync(trailOf(dir), 0o400);
  t.after(() => { try { chmodSync(trailOf(dir), 0o600); } catch { /* 已清理 */ } });
  const sealed = await s.ask({ event: EV('serve:seal2') });
  assert.equal(sealed.ok, false); assert.equal(sealed.code, 2);
  assert.match(sealed.error as string, /封存/u);
  assert.equal(await s.exit(), 0);
  assert.equal(lines(dir), 1);
});

test('与 --event 同链同格式：serve 两条 + CLI 一条，trail --verify chain=ok records=3', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  await s.ask({ event: EV('serve:mix1') });
  await s.ask({ event: EV('serve:mix2') });
  await s.exit();
  const cli = seal(['record', '--event', JSON.stringify(EV('serve:mix3')), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(cli.rc, 0);
  const v = seal(['trail', '--verify', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(v.rc, 0);
  const header = JSON.parse(v.stdout.split('\n')[0] as string) as { chain: string; records: number };
  assert.equal(header.chain, 'ok');
  assert.equal(header.records, 3);
});

test('event 为 JSON 字符串 + 旗标 subject/actor/task 覆盖：与 CLI 旗标同口径', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const doc = await s.ask({
    event: JSON.stringify({ surface: 'approval', action: 'record', subject: 'json-subject', verdict: 'pass', actor: 'json-actor' }),
    subject: 'flag-subject', actor: 'flag-actor', task: 'T-1',
  });
  assert.equal(doc.ok, true);
  await s.exit();
  const rec = JSON.parse(readFileSync(trailOf(dir), 'utf8').split('\n')[0] as string) as Record<string, string>;
  assert.equal(rec.subject, 'flag-subject');
  assert.equal(rec.actor, 'flag-actor');
  assert.equal(rec.taskId, 'T-1');
});

test('并发两个常驻进程各写 10 条：既有文件锁保序，验链 chain=ok records=20', async (t) => {
  const dir = tmpDir(t);
  const a = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const b = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  for (let i = 0; i < 10; i += 1) {
    await Promise.all([
      a.ask({ event: EV(`serve:concurrent-a:${i}`) }),
      b.ask({ event: EV(`serve:concurrent-b:${i}`) }),
    ]);
  }
  assert.equal(await a.exit(), 0);
  assert.equal(await b.exit(), 0);
  const v = seal(['trail', '--verify', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(v.rc, 0);
  const header = JSON.parse(v.stdout.split('\n')[0] as string) as { chain: string; records: number };
  assert.equal(header.chain, 'ok');
  assert.equal(header.records, 20);
});

test('id 信封回显：成功/失败回执原样带回 id；请求未给 id 时回执不带 id 字段', async (t) => {
  const dir = tmpDir(t);
  const s = startServe(dir, { SEAL_HMAC_KEY: 'k1' });
  const ok = await s.ask({ event: EV('serve:id-ok'), id: 'req-a' });
  const bad = await s.ask({ event: { surface: 'nope', action: 'record', subject: 'x', verdict: 'pass' }, id: 42 });
  const noId = await s.ask({ event: EV('serve:id-none') });
  assert.equal(ok.ok, true); assert.equal(ok.id, 'req-a');
  assert.equal(bad.ok, false); assert.equal(bad.code, 1); assert.equal(bad.id, 42);
  assert.equal(noId.ok, true); assert.equal('id' in noId as Record<string, unknown>, false);
  assert.equal(await s.exit(), 0);
});

test('CLI --cwd 作为 serve 缺省目录：请求体不带 cwd 落缺省目录；请求体 cwd 覆盖缺省', async (t) => {
  const dirA = tmpDir(t);
  const dirB = tmpDir(t);
  const s = startServe(dirA, { SEAL_HMAC_KEY: 'k1' }, ['--cwd', dirA]);
  const first = await s.ask({ event: EV('serve:cwd-default') });
  const second = await s.ask({ event: EV('serve:cwd-override'), cwd: dirB });
  assert.equal(first.ok, true); assert.equal(second.ok, true);
  assert.equal(first.trail, join(dirA, '.seal', 'trail.jsonl'));
  assert.equal(second.trail, join(dirB, '.seal', 'trail.jsonl'));
  assert.equal(await s.exit(), 0);
  assert.equal(lines(dirA), 1);
  assert.equal(lines(dirB), 1);
});
