// test/cli/args.test.ts — 参数解析：`--k v` / `--k=v` / 布尔旗 / `-` / 未知旗必错
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../dist/cli.js';
import { has, list, num, parseArgs, str } from '../../dist/cli/args.js';
import { tmpDir } from './harness.ts';

const SPEC = { bool: ['staged', 'json'], value: ['diff', 'cwd', 'limit'], allowDashPositional: true };

test('三种取值形态与 `-` 位置参数', () => {
  const a = parseArgs(['--diff', 'HEAD~1..HEAD', '--staged', '--cwd=/tmp/x', '-', '--limit=3'], SPEC);
  assert.equal(str(a, 'diff'), 'HEAD~1..HEAD');
  assert.equal(str(a, 'cwd'), '/tmp/x');
  assert.equal(has(a, 'staged'), true);
  assert.equal(num(a, 'limit'), 3);
  assert.deepEqual(a.positionals, ['-']);
});

test('布尔旗不接受取值', () => {
  assert.throws(() => parseArgs(['--json=1'], SPEC), /不接受取值/u);
});

test('可重复旗累积取值，不覆盖成最后一条', () => {
  const a = parseArgs(['--read', '.env', '--read=.ssh/id_rsa', '--json'], { bool: ['json'], multi: ['read'] });
  assert.deepEqual(list(a, 'read'), ['.env', '.ssh/id_rsa']);
  assert.deepEqual(list(a, 'write'), []);
  assert.equal(has(a, 'json'), true);
  assert.throws(() => parseArgs(['--read'], { multi: ['read'] }), /缺少取值/u);
});

test('未知旗与缺值必错', () => {
  assert.throws(() => parseArgs(['--nope'], SPEC), /未知旗/u);
  assert.throws(() => parseArgs(['--diff'], SPEC), /缺少取值/u);
  assert.throws(() => parseArgs(['-x'], SPEC), /未知旗/u);
});

test('once 旗重复给出即抛错，不静默只取末值', () => {
  const onceSpec = { value: ['command'], once: ['command'] };
  const a = parseArgs(['--command', 'ls'], onceSpec);
  assert.equal(str(a, 'command'), 'ls');
  assert.throws(() => parseArgs(['--command', 'rm -rf /', '--command', 'ls'], onceSpec), /重复给出/u);
});

test('取值以 -- 开头给等值形提示；等值形照常解析', () => {
  const onceSpec = { value: ['command'], once: ['command'] };
  assert.throws(() => parseArgs(['--command', '--opt=x'], onceSpec), /取值以 -- 开头/u);
  const a = parseArgs(['--command=--opt="x y"'], onceSpec);
  assert.equal(str(a, 'command'), '--opt="x y"');
});

test('数值旗拒绝非整数与负数', () => {
  assert.throws(() => num(parseArgs(['--limit', 'x'], SPEC), 'limit'), /非负整数/u);
  assert.throws(() => num(parseArgs(['--limit', '-1'], SPEC), 'limit'), /非负整数/u);
});

test('run() 把未知旗收敛成一行错误 + rc=1', () => {
  const lines: string[] = [];
  const rc = run(['check', '--nope'], { stdout: () => {}, stderr: (s) => lines.push(s) });
  assert.equal(rc, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0] as string, /未知旗：--nope/u);
  assert.doesNotMatch(lines[0] as string, /^\s*at /mu);
});

test('端点不可达不拦 analyze：rc=0，stderr 有警告，stdout 有本地统计', (t) => {
  const dir = tmpDir(t);
  const out: string[] = [];
  const err: string[] = [];
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: '1' };
  delete env.SEAL_HMAC_KEY;
  const rc = run(['analyze', '--endpoint', 'http://127.0.0.1:9', '--cwd', dir], {
    stdout: (s) => out.push(s), stderr: (s) => err.push(s), env,
  });
  assert.equal(rc, 0);
  assert.match(err.join(''), /端点/u);
  assert.match(out.join(''), /账本：/u);
});

test('C-04 未声明 allowDashPositional 的 spec 拒收裸 -，声明后放行', () => {
  const plain = { bool: ['json'], value: ['diff'] };
  assert.throws(() => parseArgs(['-'], plain), /位置参数/u);
  assert.deepEqual(parseArgs(['-'], { ...plain, allowDashPositional: true }).positionals, ['-']);
});

test('C-04/C-05 子命令层：非 stdin 子命令拒 -、--version 混参拒、check --diff= 拒', (t) => {
  const dir = tmpDir(t);
  const quiet = { stdout: () => {}, stderr: () => {}, cwd: dir };
  assert.equal(run(['trail', '-'], quiet), 1);
  assert.equal(run(['doctor', '-', '--json'], quiet), 1);
  assert.equal(run(['analyze', '-', '--json'], quiet), 1);
  assert.equal(run(['record', '-', '--event', '{"surface":"config","action":"check","subject":"x","verdict":"fail"}'], quiet), 1);
  assert.equal(run(['--version', '--bogus'], quiet), 1);
  assert.equal(run(['-v', 'extra'], quiet), 1);
  const vOut: string[] = [];
  assert.equal(run(['--version'], { ...quiet, stdout: (s) => vOut.push(s) }), 0);
  assert.equal(vOut.join('').trim(), '1.0.0');
  assert.equal(run(['check', '--diff='], { ...quiet, stdin: '' }), 1);
});
