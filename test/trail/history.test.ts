// test/trail/history.test.ts — append-only 账本：追加/读取/坏行/撕裂尾行/权限/seq 推进
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAIN_REASONS, sealRecord, verifyChain } from '../../dist/trail/chain-kernel.js';
import {
  appendChained,
  appendRecord,
  ensureTrail,
  lastRecord,
  nextSeq,
  readRecords,
  readRecordsDetailed,
  takeTrailWarnings,
  trailDir,
  trailPath,
} from '../../dist/trail/audit-history.js';
import type { TrailRecord } from '../../dist/trail/types.js';

const CTX = { key: 'history-test-key', fingerprint: 'cafebabe' };

const tmp = (t: test.TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const body = (seq: number) => ({
  seq,
  ts: `2026-02-01T00:00:0${seq % 10}.000Z`,
  surface: 'write' as const,
  action: 'record' as const,
  subject: `src/f${seq}.ts`,
  verdict: 'pass' as const,
});

/** 连续追加 n 条，返回路径与末条 */
const appendN = (path: string, n: number): TrailRecord | null => {
  let prev: TrailRecord | null = lastRecord(path);
  for (let i = 1; i <= n; i += 1) {
    const rec = sealRecord(body(i), prev, CTX);
    appendRecord(path, rec);
    prev = rec;
  }
  return prev;
};

test('ensureTrail：建 .seal/trail.jsonl，权限 0600，可重复调用', (t) => {
  const dir = tmp(t);
  const path = ensureTrail(dir);
  assert.equal(path, trailPath(dir));
  assert.equal(path, join(trailDir(dir), 'trail.jsonl'));
  assert.equal(readFileSync(path, 'utf8'), '');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(ensureTrail(dir), path);
  assert.deepEqual(readRecords(path), []);
  assert.equal(lastRecord(path), null);
  assert.equal(nextSeq(path), 1);
});

test('追加后可按原样读回，seq 从 1 连续推进，末条/nextSeq 对齐', (t) => {
  const path = ensureTrail(tmp(t));
  const last = appendN(path, 3);
  const recs = readRecords(path);
  assert.deepEqual(recs.map((r) => r.seq), [1, 2, 3]);
  assert.deepEqual(lastRecord(path), last);
  assert.equal(nextSeq(path), 4);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  // 一行一条，行尾必须是 \n（撕裂尾行判定的前提）
  const raw = readFileSync(path, 'utf8');
  assert.equal(raw.split('\n').length - 1, 3);
  assert.ok(raw.endsWith('\n'));
});

test('撕裂尾行（无 \\n 且非 JSON）→ 丢弃并告警，前面的记录可读，末条取上一条', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 2);
  writeFileSync(path, `${readFileSync(path, 'utf8')}{"seq":3,"ts":"torn`);
  const recs = readRecords(path);
  assert.deepEqual(recs.map((r) => r.seq), [1, 2]);
  assert.equal(lastRecord(path)?.seq, 2);
  assert.equal(nextSeq(path), 3);
});

test('协议已知限制：键序敏感——同内容换键序落盘 → 下一条 prevHash 复算不过，判 tampered', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 2);
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  const first = JSON.parse(lines[0] as string) as Record<string, unknown>;
  // 反向插入键：内容一模一样，只有落盘键序变了
  const reordered = Object.fromEntries(Object.entries(first).reverse());
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(first), '前置：键序确实变了');
  writeFileSync(path, `${JSON.stringify(reordered)}\n${lines[1]}\n`);

  const res = verifyChain(readRecords(path), CTX);
  // 这不是断言「键序无关」的空话，而是把已知限制钉成证据：prevHash 的输入是 JSON.stringify
  // （键序即文件键序），内容相同但键序不同必被判 tampered。协议选择：宁可误报，不可漏报——
  // 落盘字节变了，就不再是原来那条证据。
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 1);
  assert.ok(res.reasons.includes(CHAIN_REASONS.prevHashMismatch), `实得 ${res.reasons.join(',')}`);
});

test('中间坏行（以 \\n 结尾）→ 抛错并给行号，绝不静默跳过', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 1);
  const third = JSON.stringify(sealRecord(body(3), lastRecord(path), CTX));
  writeFileSync(path, `${readFileSync(path, 'utf8')}{"seq":2,"broken"\n${third}\n`);
  assert.throws(() => readRecords(path), /:2\b/u);
});

test('非对象行（合法 JSON 但不是记录对象）也按坏行处理', (t) => {
  const path = ensureTrail(tmp(t));
  writeFileSync(path, '[1,2,3]\n');
  assert.throws(() => readRecords(path), /:1\b/u);
});

test('大账本：200 条尾部取末条仍正确（O(1) 追加路径不全量解析）', (t) => {
  const path = ensureTrail(tmp(t));
  const last = appendN(path, 200);
  assert.equal(readRecords(path).length, 200);
  assert.equal(lastRecord(path)?.seq, 200);
  assert.deepEqual(lastRecord(path), last);
  assert.equal(nextSeq(path), 201);
});

test('appendRecord 失败上抛：目标不可写时不吞错', (t) => {
  const dir = tmp(t);
  const notAFile = join(dir, 'blocked.jsonl');
  mkdirSync(notAFile); // 用目录占位同名文件 → openSync 必失败（EISDIR）
  assert.throws(() => appendRecord(notAFile, sealRecord(body(1), null, CTX)));
});

// ── 第四轮回归：修复自身开的口子 ────────────────────────────────────────────────
/** appendChained 的 body（seq 由锁内分配） */
const chainBody = (subject: string) => ({
  ts: '2026-02-02T00:00:00.000Z',
  surface: 'read' as const,
  action: 'check' as const,
  subject,
  verdict: 'pass' as const,
});

/** 锁文件是否残留（失败路径的收尾检查） */
const existsLockFile = (path: string): boolean => {
  try {
    statSync(`${path}.lock`);
    return true;
  } catch {
    return false;
  }
};

test('N1：70KB 半行 + 50 条完整记录 → 追加后旧 50 条全在、seq 连续、验链 ok', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 50);
  // 半行远大于 64KB 尾部窗口：老实现窗内找不到 \n 就 keep=0，整本账被清空
  appendFileSync(path, `{"seq":51,"detail":"${'x'.repeat(70 * 1024)}`);
  takeTrailWarnings();

  const added = appendChained(path, chainBody('after-torn.ts'), CTX);
  const recs = readRecords(path);
  assert.equal(added.seq, 51);
  assert.equal(recs.length, 51, `旧 50 条不得被清空，实得 ${recs.length} 条`);
  assert.deepEqual(recs.map((r) => r.seq), Array.from({ length: 51 }, (_, i) => i + 1));
  const res = verifyChain(recs, CTX);
  assert.equal(res.status, 'ok', `验链须 ok：${res.reasons.join(',')} ${res.detail}`);
  assert.equal(readFileSync(path, 'utf8').includes('xxxxxxxxxx'), false, '70KB 半行必须被截掉');

  const warnings = takeTrailWarnings();
  assert.equal(warnings.length, 1, `实得 ${JSON.stringify(warnings)}`);
  assert.match(warnings[0] as string, /已截断 \d+ 字节到上一条完整记录/u);
});

test('N1：整个文件只有一条半行 → 追加后只剩新记录一条，告警说「已清空」不说「上一条完整记录」', (t) => {
  const path = ensureTrail(tmp(t));
  writeFileSync(path, '{"seq":1,"ts":"half-only');
  takeTrailWarnings();

  const rec = appendChained(path, chainBody('aa-only.ts'), CTX);
  assert.equal(rec.seq, 1, '半行从未提交，新记录从 seq 1 起');
  const recs = readRecords(path);
  assert.equal(recs.length, 1);
  assert.equal(recs[0]?.subject, 'aa-only.ts');
  assert.equal(recs[0]?.prevHash, '0000000000000000', '清空后新记录是首条');

  const warnings = takeTrailWarnings();
  assert.equal(warnings.length, 1, `实得 ${JSON.stringify(warnings)}`);
  assert.match(warnings[0] as string, /已清空/u);
  assert.equal(/上一条完整记录/u.test(warnings[0] as string), false, '截 0 时不得复用「上一条完整记录」文案');
});

test('N2：半行切断中文多字节字符 → readRecordsDetailed 不抛，dropped 恰好 1', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 2);
  const half = Buffer.from('{"seq":3,"detail":"中文理由被拦腰截断', 'utf8');
  appendFileSync(path, half.subarray(0, half.length - 1)); // 砍掉最后一个字节 = 半个汉字

  const detail = readRecordsDetailed(path);
  assert.deepEqual(detail.records.map((r) => r.seq), [1, 2], '整本账不得因尾行撕裂而读不出来');
  assert.equal(detail.dropped.length, 1);
  assert.equal(detail.dropped[0]?.reason, CHAIN_REASONS.tailTorn);
  assert.equal(detail.dropped[0]?.line, 3);
  // 对照：完整行里的非法字节仍然抛错（宽松解码只给残段）
  const good = Buffer.from(`${JSON.stringify(detail.records[0])}\n`, 'utf8');
  writeFileSync(path, Buffer.concat([good, Buffer.from([0xff, 0xfe, 0x0a])]));
  assert.throws(() => readRecords(path), /非 UTF-8 字节.*第 2 行/u);
});

test('N5：合法 JSON 缺尾随 \\n → 追加后该记录仍在（写侧不得删读侧能读出的记录），seq 顺延', (t) => {
  const path = ensureTrail(tmp(t));
  const first = sealRecord(body(1), null, CTX);
  const second = sealRecord(body(2), first, CTX);
  // 第二条完整但缺收尾换行（进程在写 \n 前被杀）
  writeFileSync(path, `${JSON.stringify(first)}\n${JSON.stringify(second)}`);
  takeTrailWarnings();

  const third = appendChained(path, chainBody('cc-three.ts'), CTX);
  assert.equal(third.seq, 3, '末条被认下来，seq 才顺延；不认就会撞号');
  const recs = readRecords(path);
  assert.deepEqual(recs.map((r) => r.seq), [1, 2, 3]);
  assert.equal(recs[1]?.subject, second.subject, '缺换行的记录必须保留');
  assert.ok(readFileSync(path, 'utf8').endsWith('\n'));
  const res = verifyChain(recs, CTX);
  assert.equal(res.status, 'ok', `验链须 ok：${res.reasons.join(',')} ${res.detail}`);
  assert.equal(takeTrailWarnings().length, 1, '补齐换行要留告警（不是静默改账本）');
});

test('N7：appendChained 内部读到坏行 → 抛带「文件名:行号」的 Error，不是裸 SyntaxError', (t) => {
  const path = ensureTrail(tmp(t));
  appendN(path, 2);
  appendFileSync(path, '{"seq":3,"broken"\n'); // 完整行但坏 JSON
  assert.throws(() => appendChained(path, chainBody('dd.ts'), CTX), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err instanceof SyntaxError, false, '不得把裸 SyntaxError 冒到 CLI');
    assert.match(err.message, /账本坏行/u);
    assert.match(err.message, /:3\b/u);
    return true;
  });
  assert.equal(existsLockFile(path), false, '失败也要把锁放掉');
});
