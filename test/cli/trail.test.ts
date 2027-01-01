// test/cli/trail.test.ts — `seal trail`：空账本 header / 过滤与 limit / 验链 / 改一字节必红
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, maliciousRepo, seal, tmpDir } from './harness.ts';

/** 造两条违规记录（.env + id_rsa） / two violation records in one run */
function twoRecords(t: test.TestContext): string {
  const dir = maliciousRepo(t);
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir });
  const r = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir });
  assert.equal(r.rc, 2);
  assert.match(r.stdout, /留痕 2 条/u);
  return dir;
}

test('空账本：首行恒为合法 header', (t) => {
  const dir = tmpDir(t);
  const r = seal(['trail', '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const header = JSON.parse(r.stdout.split('\n')[0] as string) as { type: string; records: number; chain: string; dropped: number };
  assert.equal(header.type, 'header');
  assert.equal(header.records, 0);
  assert.equal(header.chain, 'insufficient');
  assert.equal(header.dropped, 0);
});

test('每条记录一行 NDJSON，可逐行消费', (t) => {
  const dir = twoRecords(t);
  const r = seal(['trail', '--json'], { cwd: dir });
  const lines = r.stdout.trimEnd().split('\n').map((l) => JSON.parse(l) as { type: string });
  assert.equal(lines[0]?.type, 'header');
  assert.equal(lines.length, 3);
  assert.equal(lines.slice(1).every((l) => l.type === 'record'), true);
});

test('--surface / --verdict / --limit 过滤（header 带 matched）', (t) => {
  const dir = twoRecords(t);
  const limited = seal(['trail', '--json', '--limit', '1'], { cwd: dir });
  const h1 = JSON.parse(limited.stdout.split('\n')[0] as string) as { records: number; matched: number };
  assert.equal(h1.records, 1);
  assert.equal(h1.matched, 2);

  const pass = seal(['trail', '--json', '--verdict', 'pass'], { cwd: dir });
  const h2 = JSON.parse(pass.stdout.split('\n')[0] as string) as { records: number };
  assert.equal(h2.records, 0);

  const read = seal(['trail', '--json', '--surface', 'read'], { cwd: dir });
  assert.equal((JSON.parse(read.stdout.split('\n')[0] as string) as { records: number }).records, 0);
});

test('--verify 与 --analyze 组合：链判定必须生效', (t) => {
  // 判据（问题单 P1）：--analyze 先短路会让组合命令对篡改链吐 rc=0，宿主据此放行
  const dir = maliciousRepo(t);
  // 单条账本按设计判 insufficient（无链可验）：组合用例必须够 2 条才谈得上「干净链」
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir });
  const rec = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(rec.rc, 2);
  assert.match(rec.stdout, /留痕 2 条/u);

  const clean = seal(['trail', '--verify', '--analyze'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(clean.rc, 0, '干净链组合仍须 0');

  const file = join(dir, '.seal', 'trail.jsonl');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"fail"', '"faiL"'), 'utf8');

  const tampered = seal(['trail', '--verify', '--analyze'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(tampered.rc, 2, '篡改链组合必须 2，不得被 analyze 的 rc 覆盖');

  // 单独 --analyze 是报表命令，不判链：语义不变
  const analyzeOnly = seal(['trail', '--analyze'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(analyzeOnly.rc, 0, '单独 --analyze 不因链状态改 rc');
});

test('--verify --analyze 空账本：没得验也是 2', (t) => {
  const dir = makeRepo(t);
  const r = seal(['trail', '--verify', '--analyze'], { cwd: dir });
  assert.equal(r.rc, 2);
  assert.match(r.stderr, /无可验证记录/u);
});

test('干净账本 --verify rc=0', (t) => {
  const dir = twoRecords(t);
  const r = seal(['trail', '--verify'], { cwd: dir });
  assert.equal(r.rc, 0);
  assert.match(r.stdout, /验链：ok/u);
});

test('篡改一个字节 → --verify rc=2', (t) => {
  const dir = maliciousRepo(t);
  const run = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(run.rc, 2);

  const file = join(dir, '.seal', 'trail.jsonl');
  const body = readFileSync(file, 'utf8');
  assert.ok(body.includes('"fail"'));
  writeFileSync(file, body.replace('"fail"', '"faiL"'), 'utf8');

  const r = seal(['trail', '--verify'], { cwd: dir, env: { SEAL_HMAC_KEY: 'test-key' } });
  assert.equal(r.rc, 2);
  assert.match(r.stdout, /tampered/u);
  assert.match(r.stdout, /signature-mismatch/u);
  assert.match(r.stdout, /首异常第 1 条/u);
});

test('账本含缺 ts 的行：人读 trail / trail --verify 不崩栈，tampered 判决照常输出 rc=2（--json 路径同判）', (t) => {
  // 修前：table() 对缺字段单元格取 .length 抛 `Cannot read properties of undefined (reading 'length')` rc=1，
  // 人读路径把 tampered 判决整条丢掉（--json 路径不经 table，照常判）。修后：单元格 String(c ?? '') 照常进表。
  const dir = tmpDir(t);
  const key = { SEAL_HMAC_KEY: 'test-key' };
  for (const s of ['no-ts-1', 'no-ts-2']) {
    const rec = seal(['record', '--event', JSON.stringify({ surface: 'approval', action: 'record', subject: s, verdict: 'pass' }), '--json'], { cwd: dir, env: key });
    assert.equal(rec.rc, 0);
  }
  const file = join(dir, '.seal', 'trail.jsonl');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(typeof lines[1]?.ts, 'string', '前置：第二条须有 ts 才谈得上剥离');
  delete lines[1]?.ts; // 剥 ts：记录内容变了 → 签名不再匹配 → tampered；同时人读表格该格为 undefined
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');

  // --json 对照：不经 table，链判定须为 tampered（证明崩栈只发生在人读路径）
  const json = seal(['trail', '--verify', '--json'], { cwd: dir, env: key });
  assert.equal(json.rc, 2);
  assert.match(JSON.parse(json.stdout.split('\n')[0] as string).chain as string, /tampered/u);

  // 人读：修前此处 rc=1 且 stderr 为 TypeError 崩栈；修后 rc=2 · stdout 含 tampered · 不含崩栈文案
  const human = seal(['trail', '--verify'], { cwd: dir, env: key });
  assert.equal(human.rc, 2, `人读 trail --verify 应 rc=2，实得 ${human.rc}\nstdout=${human.stdout}\nstderr=${human.stderr}`);
  assert.match(human.stdout, /tampered/u);
  assert.doesNotMatch(human.stderr, /Cannot read properties of undefined/u, '不得崩栈: ' + human.stderr);
  assert.match(human.stdout, /no-ts-2/u, '缺 ts 的行照常进表（subject 可见）');

  // 不带 --verify 的人读 trail 同样不崩（rc=0 是「只读不验」的口径，与崩栈 rc=1 不同）
  const plain = seal(['trail'], { cwd: dir, env: key });
  assert.equal(plain.rc, 0, `人读 trail 应 rc=0，实得 ${plain.rc}\nstderr=${plain.stderr}`);
  assert.match(plain.stdout, /no-ts-2/u);
});

test('账本末行缺 seq：人读 trail 的 seq 单元格为空位，不含字面 undefined（ts / subject 照常）', (t) => {
  // 修前：String(r.seq) 把 undefined 印成字面 `undefined` 进表——缺 seq 是账本损坏的信号，表格却把它当合法序号展示
  const dir = tmpDir(t);
  const key = { SEAL_HMAC_KEY: 'test-key' };
  for (const s of ['has-seq', 'no-seq']) {
    const rec = seal(['record', '--event', JSON.stringify({ surface: 'approval', action: 'record', subject: s, verdict: 'pass' }), '--json'], { cwd: dir, env: key });
    assert.equal(rec.rc, 0);
  }
  const file = join(dir, '.seal', 'trail.jsonl');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(lines[1]?.seq, 2, '前置：末行须有 seq 才谈得上剥离');
  delete lines[1]?.seq; // 剥 seq：记录内容变了 → 签名不再匹配 → tampered；同时 seq 单元格为 undefined
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');

  // --json 对照：不经 table，链判定须为 tampered
  const json = seal(['trail', '--verify', '--json'], { cwd: dir, env: key });
  assert.equal(json.rc, 2);
  assert.match(JSON.parse(json.stdout.split('\n')[0] as string).chain as string, /tampered/u);

  // 人读：不得出现字面 undefined；首行 seq=1 照常，末行 seq 为空位但 subject 可见
  const human = seal(['trail'], { cwd: dir, env: key });
  assert.equal(human.rc, 0, `人读 trail 应 rc=0，实得 ${human.rc}\nstderr=${human.stderr}`);
  assert.doesNotMatch(human.stdout, /undefined/u, 'seq 单元格不得印字面 undefined: ' + human.stdout);
  assert.match(human.stdout, /no-seq/u, '缺 seq 的行照常进表（subject 可见）');
  const dataRows = human.stdout.trimEnd().split('\n').filter((l) => /has-seq|no-seq/u.test(l));
  assert.equal(dataRows.length, 2);
  assert.match(dataRows[0] as string, /^1 +\d{4}-/u, '首行 seq=1 照常显示: ' + (dataRows[0] as string));
  // table() 以两空格分隔单元格：seq 空位（按列宽补空格）+ 两空格分隔 + ts，即行首仅空白后接年份（修前此处为 `undefined  2026-…`）
  assert.match(dataRows[1] as string, /^ +\d{4}-\d{2}-\d{2}T/u, '末行 seq 单元格应为空位（行首仅空白后接 ts）: ' + JSON.stringify(dataRows[1]));

  // --verify 人读：判决照常输出（tampered rc=2），表格仍不含 undefined
  const verified = seal(['trail', '--verify'], { cwd: dir, env: key });
  assert.equal(verified.rc, 2);
  assert.match(verified.stdout, /tampered/u);
  assert.doesNotMatch(verified.stdout, /undefined/u);
});
