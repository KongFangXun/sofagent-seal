// test/trail/chain.test.ts — 链内核：黄金向量 · 改一字节必红 · 截断 · 指纹漂移 · 降级边界 · 并发 · 尾行修复
// 全部导入 dist（npm test = build + test，dist 必在）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHAIN_REASONS,
  GENESIS_PREV,
  envFingerprint,
  fingerprintFor,
  sealRecord,
  stableStringify,
  verifyChain,
} from '../../dist/trail/chain-kernel.js';
import {
  appendChained,
  appendRecord,
  ensureTrail,
  readRecords,
  readRecordsDetailed,
  takeTrailWarnings,
  withTrailLock,
} from '../../dist/trail/audit-history.js';
import type { TrailRecord } from '../../dist/trail/types.js';

const R = CHAIN_REASONS;
const KEY = 'trail-test-key';
const FP = 'deadbeef';

const tmp = (t: test.TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-chain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** 造一条带链的记录（业务字段固定，仅 seq/subject 可变） */
const entry = (seq: number, subject: string, ts = `2026-01-01T00:00:0${seq}.000Z`) => ({
  seq,
  ts,
  surface: 'read' as const,
  action: 'check' as const,
  subject,
  verdict: 'pass' as const,
});

/** 落 3 条到临时账本，返回路径与内存副本 */
const writeThree = (dir: string, key: string | null = KEY, fp = FP): string => {
  const path = ensureTrail(dir);
  const ctx = { key, fingerprint: fp };
  let prev: TrailRecord | null = null;
  for (const body of [entry(1, 'aa-one.ts'), entry(2, 'bb-two.ts'), entry(3, 'cc-three.ts')]) {
    const rec = sealRecord(body, prev, ctx);
    appendRecord(path, rec);
    prev = rec;
  }
  return path;
};

// ── 黄金向量：固定四要素（key / fingerprint / ts / body），钉死协议，防实现静默漂移 ──
test('黄金向量：key=test-key · fingerprint=deadbeef · ts=2026-01-01T00:00:00.000Z · body 固定 → prevHash/hmacSig 字面值', () => {
  const body = { seq: 1, ts: '2026-01-01T00:00:00.000Z', surface: 'read' as const, action: 'check' as const, subject: 'src/a.ts', verdict: 'pass' as const };
  const rec = sealRecord(body, null, { key: 'test-key', fingerprint: 'deadbeef' });
  assert.equal(rec.prevHash, '0000000000000000');
  assert.equal(rec.prevHash, GENESIS_PREV);
  assert.equal(rec.hmacAlgo, 'stable');
  assert.equal(rec.hmacSig, '9fe02101e38449dd25e640f6d920e73e');
  // 第二条钉住「链接值本身也被签」：prevHash 由前一条内容 + 指纹算出，换实现必红
  const rec2 = sealRecord(
    { seq: 2, ts: '2026-01-01T00:00:01.000Z', surface: 'write', action: 'record', subject: 'src/b.ts', verdict: 'warn' },
    rec,
    { key: 'test-key', fingerprint: 'deadbeef' },
  );
  assert.equal(rec2.prevHash, '5909311119f1d81a');
  assert.equal(rec2.hmacSig, '1bcf8ba68f48e6cb2d0deabfec2adb5d');
});

// ── 本段主判据：改一个字节必须红（不是手工演示，是自动化断言）──
test('改一字节必红：第 2 条 subject 换等长字符 → tampered 且 index=1', (t) => {
  const path = writeThree(tmp(t));
  const raw = readFileSync(path, 'utf8');
  assert.ok(raw.includes('"subject":"bb-two.ts"'), '前置：原始账本含待改字段');
  const mutated = raw.replace('"subject":"bb-two.ts"', '"subject":"xx-two.ts"');
  assert.equal(mutated.length, raw.length, '等长替换：不得改变文件长度');
  writeFileSync(path, mutated);

  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 1);
  // 多码处按字典序断言：顺序不得随命中分支漂移
  assert.deepEqual(res.reasons, [R.prevHashMismatch, R.signatureMismatch]);
  assert.equal(res.checked, 3);
});

// ── 截断：删掉尾条后不足 2 条 → insufficient；但 ≥2 条时尾条删除不可检出（诚实边界）──
test('删尾行→insufficient：2 条账本删掉末行，只剩 1 条无法构成链', (t) => {
  const dir = tmp(t);
  const path = ensureTrail(dir);
  const a = sealRecord(entry(1, 'aa-one.ts'), null, { key: KEY, fingerprint: FP });
  const b = sealRecord(entry(2, 'bb-two.ts'), a, { key: KEY, fingerprint: FP });
  appendRecord(path, a);
  appendRecord(path, b);
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  writeFileSync(path, `${lines[0]}\n`);

  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'insufficient');
  assert.equal(res.checked, 1);
  assert.ok(res.reasons.includes(R.tooFewRecords));
});

test('截断尾条在 ≥2 条时不可检出（诚实边界，不掩盖）：3 条删末行 → 前 2 条仍 ok', (t) => {
  const path = writeThree(tmp(t));
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  writeFileSync(path, `${lines.slice(0, 2).join('\n')}\n`);
  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'ok', '末条被删无后继参与哈希——这是链协议的真实上限，不是实现缺陷');
  assert.equal(res.reasons.length, 0, 'ok 是状态不是原因：健康链的 reasons 必须为空');
});

// ── 指纹层：改 envFingerprint 不得被伪装成 unverifiable ──
test('改 envFingerprint→tampered：两次验签都不过，不得降级为 unverifiable', (t) => {
  const path = writeThree(tmp(t));
  const raw = readFileSync(path, 'utf8');
  const recs = readRecords(path);
  assert.equal(recs[1]?.envFingerprint, FP);
  const tampered = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  tampered[1]!.envFingerprint = 'ffffffff';
  const line = JSON.stringify(tampered[1]);
  const oldLine = JSON.stringify(recs[1]);
  writeFileSync(path, raw.replace(oldLine, line));

  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 1);
  assert.ok(res.reasons.includes(R.prevHashMismatch) || res.reasons.includes(R.signatureMismatch));
});

test('换环境验（fp 不同但签名能过）→ unverifiable + fingerprint-drift', (t) => {
  const path = writeThree(tmp(t), KEY, 'aaaa1111');
  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: 'bbbb2222' });
  assert.equal(res.status, 'unverifiable');
  assert.equal(res.index, 0);
  assert.ok(res.reasons.includes(R.fingerprintDrift), `实得 ${res.reasons.join(',')}`);
  assert.ok(!res.reasons.includes(R.signatureMismatch));
});

// ── 降级链：结构可验、内容不可证 ──
test('降级链（key=null）：不写 hmacSig/hmacAlgo，结构连续 → ok 且标注 degraded-chain', (t) => {
  const path = writeThree(tmp(t), null);
  const recs = readRecords(path);
  assert.equal(recs[0]?.hmacSig, undefined);
  assert.equal(recs[0]?.hmacAlgo, undefined);
  assert.notEqual(recs[0]?.prevHash, '');
  const res = verifyChain(recs, { key: null, fingerprint: FP });
  assert.equal(res.status, 'ok');
  assert.deepEqual(res.reasons, [R.degradedChain]);
});

test('降级链边界：中段改动仍被 prevHash 抓住，末条改动无法自证', (t) => {
  const path = writeThree(tmp(t), null);
  const recs = readRecords(path) as TrailRecord[];
  const mid = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  mid[1]!.subject = 'xx-two.ts';
  const midRes = verifyChain(mid, { key: null, fingerprint: FP });
  assert.equal(midRes.status, 'tampered');
  assert.equal(midRes.index, 2);
  assert.ok(midRes.reasons.includes(R.prevHashMismatch));

  const tail = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  tail[2]!.subject = 'xx-three.ts';
  const tailRes = verifyChain(tail, { key: null, fingerprint: FP });
  assert.equal(tailRes.status, 'ok', '降级链末条被改永远无法自证——写进注释的边界');
  assert.deepEqual(tailRes.reasons, [R.degradedChain]);
});

test('链字段形态：prevHash 16 hex · hmacSig 32 hex · hashVersion=2 · envFingerprint 8 hex', (t) => {
  const recs = readRecords(writeThree(tmp(t)));
  for (const r of recs) {
    assert.match(r.prevHash, /^[0-9a-f]{16}$/u);
    assert.match(String(r.hmacSig), /^[0-9a-f]{32}$/u);
    assert.equal(r.hashVersion, 2);
    assert.match(r.envFingerprint, /^[0-9a-f]{8}$/u);
  }
});

test('空账本 → insufficient（原因码 no-records，checked=0）', () => {
  const res = verifyChain([], { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'insufficient');
  assert.equal(res.checked, 0);
  assert.deepEqual(res.reasons, [R.noRecords]);
  assert.equal(res.index, undefined);
});

test('优先级 tampered > unverifiable：漂移与篡改并存时必须报 tampered', (t) => {
  const path = writeThree(tmp(t), KEY, 'aaaa1111');
  const recs = readRecords(path) as TrailRecord[];
  const mixed = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  mixed[1]!.subject = 'xx-two.ts'; // 指纹层会漂移（aaaa1111 ≠ bbbb2222），同时内容被改
  const res = verifyChain(mixed, { key: KEY, fingerprint: 'bbbb2222' });
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 1);
  assert.ok(res.reasons.includes(R.signatureMismatch));
});

test('防签名剥离：降级链（无 hmacSig）在带密钥环境验 → unverifiable，不得放行为 ok', (t) => {
  const recs = readRecords(writeThree(tmp(t), null));
  const res = verifyChain(recs, { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'unverifiable');
  assert.equal(res.index, 0);
  assert.ok(res.reasons.includes(R.signatureStripped));
});

test('常量链字段被改也必红：hashVersion 1 / hmacAlgo 非法 → tampered（这两个字段不进签名输入）', (t) => {
  const recs = readRecords(writeThree(tmp(t))) as TrailRecord[];
  const hv = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  (hv[1] as unknown as Record<string, unknown>).hashVersion = 1;
  const r1 = verifyChain(hv, { key: KEY, fingerprint: FP });
  assert.equal(r1.status, 'tampered');
  assert.equal(r1.index, 1);
  assert.ok(r1.reasons.includes(R.hashVersionMismatch));

  const algo = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  (algo[2] as unknown as Record<string, unknown>).hmacAlgo = 'fast';
  const r2 = verifyChain(algo, { key: KEY, fingerprint: FP });
  assert.equal(r2.status, 'tampered');
  assert.equal(r2.index, 2);
  assert.ok(r2.reasons.includes(R.hmacAlgoUnknown));
});

// ── 并发 · 尾行修复 · 撕裂可见（三条并发与撕裂场景）───────────────────────────────────
/** appendChained 的 body（seq 由锁内分配，调用方不给） */
const chainedBody = (subject: string) => ({
  ts: '2026-04-01T00:00:00.000Z',
  surface: 'read' as const,
  action: 'check' as const,
  subject,
  verdict: 'pass' as const,
});

test('并发：4 个子进程各 appendChained 5 条 → 20 条，seq 1..20 连续无重，链 ok', async (t) => {
  const path = ensureTrail(tmp(t));
  const mod = new URL('../../dist/trail/audit-history.js', import.meta.url).href;
  // 4 个子进程对齐到同一时刻起跑，才真的在临界区上撞车（spawnSync 串行起跑等于没并发）
  const startAt = Date.now() + 500;
  const script = `
    const { appendChained } = await import(${JSON.stringify(mod)});
    const path = ${JSON.stringify(path)};
    const ctx = { key: ${JSON.stringify(KEY)}, fingerprint: ${JSON.stringify(FP)} };
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    while (Date.now() < ${startAt}) Atomics.wait(sleeper, 0, 0, 2);
    for (let i = 0; i < 5; i += 1) {
      appendChained(path, {
        ts: new Date().toISOString(), surface: 'read', action: 'check',
        subject: 'agent-' + process.pid + '-' + i, verdict: 'pass',
      }, ctx);
    }
  `;
  const runChild = () => new Promise<{ code: number | null; err: string }>((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    child.on('exit', (code) => resolve({ code, err }));
  });
  const exits = await Promise.all([runChild(), runChild(), runChild(), runChild()]);
  for (const e of exits) assert.equal(e.code, 0, `子进程非零退出: ${e.err}`);

  const recs = readRecords(path);
  assert.equal(recs.length, 20);
  assert.deepEqual(recs.map((r) => r.seq), Array.from({ length: 20 }, (_, i) => i + 1), 'seq 必须 1..20 连续无重');
  const res = verifyChain(recs, { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'ok', `并发写不得被判 tampered：${res.reasons.join(',')} ${res.detail}`);
  assert.deepEqual(res.reasons, []);
});

test('尾行修复：完整记录 + 半行 → 追加前截断半行，旧记录保留、新记录 seq=2、告警可导出', (t) => {
  const path = ensureTrail(tmp(t));
  const ctx = { key: KEY, fingerprint: FP };
  const first = appendChained(path, chainedBody('aa-one.ts'), ctx);
  takeTrailWarnings(); // 清掉此前测试累积的告警
  appendFileSync(path, '{"seq":2,"ts":"torn-half');
  const second = appendChained(path, chainedBody('bb-two.ts'), ctx);

  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  const raw = readFileSync(path, 'utf8');
  assert.ok(!raw.includes('torn-half'), '半行必须被截掉，不得留在账本里');
  assert.equal(raw.trim().split('\n').length, 2, '账本只剩两条完整记录');
  assert.ok(raw.endsWith('\n'));
  assert.deepEqual(readRecords(path).map((r) => r.seq), [1, 2]);
  const warnings = takeTrailWarnings();
  assert.equal(warnings.length, 1, `截断动作必须进告警计数器，实得 ${JSON.stringify(warnings)}`);
  assert.match(warnings[0] as string, /尾行不完整/u);
  assert.equal(verifyChain(readRecords(path), ctx).status, 'ok');

  // ensureTrail 也要修：模拟「进程被杀 → 重启后再次初始化」
  const restarted = tmp(t);
  const fresh = ensureTrail(restarted);
  appendFileSync(fresh, '{"seq":1,"ts":"half');
  ensureTrail(restarted);
  assert.equal(readFileSync(fresh).length, 0, 'ensureTrail 要把「连一条完整记录都没有」的尾巴截为 0');
});

test('撕裂尾行可见：readRecordsDetailed 记 1 条 tail-torn，verifyChain(dropped) 判 unverifiable', (t) => {
  const path = ensureTrail(tmp(t));
  const ctx = { key: KEY, fingerprint: FP };
  appendChained(path, chainedBody('aa-one.ts'), ctx);
  appendChained(path, chainedBody('bb-two.ts'), ctx);
  appendFileSync(path, '{"seq":3,"ts":"torn');

  const detail = readRecordsDetailed(path);
  assert.equal(detail.records.length, 2);
  assert.equal(detail.dropped.length, 1);
  assert.equal(detail.dropped[0]?.reason, R.tailTorn);
  assert.equal(detail.dropped[0]?.line, 3);

  const res = verifyChain(detail.records, ctx, { dropped: detail.dropped.length });
  assert.equal(res.status, 'unverifiable', '有丢行就不许给 ok——丢证据不能被绿态掩盖');
  assert.ok(res.reasons.includes(R.tailTorn), `实得 ${res.reasons.join(',')}`);
  assert.match(res.detail, /1 行尾行被丢弃，账本长度不可信/u);
});

// ── 重要六条（B1/B2/B5 的判据）──────────────────────────────────────────────────
test('key=null 验签名账本 → unverifiable + signature-not-verified（不得洗成 ok）', (t) => {
  const recs = readRecords(writeThree(tmp(t)));
  assert.match(String(recs[0]?.hmacSig), /^[0-9a-f]{32}$/u, '前置：这是有签名的账本');
  const res = verifyChain(recs, { key: null, fingerprint: FP });
  assert.equal(res.status, 'unverifiable');
  assert.equal(res.index, 0);
  assert.ok(res.reasons.includes(R.signatureNotVerified), `实得 ${res.reasons.join(',')}`);
});

test('删末条 hmacAlgo 但留 hmacSig → tampered + hmac-algo-mismatch', (t) => {
  const path = writeThree(tmp(t));
  const recs = readRecords(path) as TrailRecord[];
  const last = { ...(recs[2] as Record<string, unknown>) };
  delete last.hmacAlgo;
  const raw = readFileSync(path, 'utf8');
  assert.ok(raw.includes(JSON.stringify(recs[2])), '前置：文件里是原始末条');
  writeFileSync(path, raw.replace(JSON.stringify(recs[2]), JSON.stringify(last)));

  const res = verifyChain(readRecords(path), { key: KEY, fingerprint: FP });
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 2);
  assert.ok(res.reasons.includes(R.hmacAlgoMismatch), `实得 ${res.reasons.join(',')}`);
});

test('改 seq 号（文件级）→ tampered + seq-mismatch（降级链上无签名也看得见）', (t) => {
  const path = writeThree(tmp(t), null);
  const recs = readRecords(path) as TrailRecord[];
  const mutated = JSON.parse(JSON.stringify(recs)) as TrailRecord[];
  mutated[2]!.seq = 9;
  const raw = readFileSync(path, 'utf8');
  writeFileSync(path, raw.replace(JSON.stringify(recs[2]), JSON.stringify(mutated[2])));

  const res = verifyChain(readRecords(path), { key: null, fingerprint: FP });
  assert.equal(res.status, 'tampered');
  assert.equal(res.index, 2);
  assert.deepEqual(res.reasons, [R.seqMismatch]);
});

test('非 UTF-8 字节 → 抛错并给字节偏移/行号（不得洗成 U+FFFD 后判 ok）', (t) => {
  const path = writeThree(tmp(t));
  appendFileSync(path, Buffer.from([0xff, 0xfe, 0x0a]));
  assert.throws(() => readRecords(path), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /字节偏移 \d+/u);
    assert.match(err.message, /第 4 行/u);
    return true;
  });
});

// ── 纯函数小件 ──
test('stableStringify：键排序 + 递归 + 无空格；envFingerprint 定长 8 hex；fingerprintFor 可缓存', (t) => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  assert.equal(stableStringify({ a: undefined, b: null }), '{"b":null}');
  const fp = envFingerprint({ hostname: 'h1', username: 'u1' });
  assert.match(fp, /^[0-9a-f]{8}$/u);
  assert.notEqual(fp, envFingerprint({ hostname: 'h1', username: 'u2' }));
  const dir = tmp(t);
  assert.equal(fingerprintFor(dir), fingerprintFor(dir));
  assert.match(fingerprintFor(dir, { ttlMs: 0 }), /^[0-9a-f]{8}$/u);
});

// 字段经序列化而非 `-` 裸拼接：含连字符的字段不得跨位移位碰撞（此前 fp('a-b','c') === fp('a','b-c')）
test('envFingerprint：字段边界不可移位——hostname 含 `-` 与 username 含 `-` 的两种切法指纹不同', () => {
  const left = envFingerprint({ hostname: 'a-b', username: 'c', gitDir: undefined, dataDir: undefined });
  const right = envFingerprint({ hostname: 'a', username: 'b-c', gitDir: undefined, dataDir: undefined });
  assert.notEqual(left, right, '字段裸拼接可碰撞：两种不同输入同指纹');
});

// 路径别名归一：macOS /tmp → /private/tmp。同一目录经字面路径与真实路径算出的指纹须相同，
// 否则 `cd` 进仓验链 ok、`--cwd /tmp/...` 验链 unverifiable，真实篡改信号被别名混淆
test('fingerprintFor：符号链接路径与真实路径同指纹（/tmp 别名不再把验链打成 unverifiable）', (t) => {
  const dir = tmp(t);
  const link = join(tmp(t), 'alias');
  symlinkSync(dir, link);
  try {
    assert.equal(fingerprintFor(link, { ttlMs: 0 }), fingerprintFor(realpathSync(dir), { ttlMs: 0 }));
  } finally {
    unlinkSync(link);
  }
});

// ── 锁（N3/N4）与锁内修复（N6）────────────────────────────────────────────────
test('N3：同机 pid 已不存在的僵尸锁 → 立刻拆锁重抢，appendChained 1s 内成功', (t) => {
  const path = ensureTrail(tmp(t));
  const ctx = { key: KEY, fingerprint: FP };
  appendChained(path, chainedBody('aa-one.ts'), ctx);

  const deadPid = 999999;
  assert.throws(() => process.kill(deadPid, 0), '前置：该 pid 必须真的不存在');
  // kill -9 留下的锁：内容完整但进程已死
  const lockPath = `${path}.lock`;
  writeFileSync(lockPath, JSON.stringify({
    pid: deadPid, host: hostname(), ts: '2026-04-01T00:00:00.000Z', token: 'aaaaaaaaaaaaaaaa',
  }));

  const t0 = Date.now();
  const rec = appendChained(path, chainedBody('bb-two.ts'), ctx);
  const elapsed = Date.now() - t0;
  assert.equal(rec.seq, 2);
  assert.ok(elapsed < 1000, `kill -9 后应 10ms 级恢复，实测 ${elapsed}ms（只按 mtime 判陈旧就得等满超时）`);
  assert.equal(existsSync(lockPath), false, '僵尸锁被拆掉，自己的锁正常释放');
  assert.equal(verifyChain(readRecords(path), ctx).status, 'ok');
});

test('N4：持锁期间锁被外部改成别人的 token → 释放时不 unlink 别人的锁', (t) => {
  const path = ensureTrail(tmp(t));
  const lockPath = `${path}.lock`;
  const foreign = JSON.stringify({
    pid: process.pid, host: hostname(), ts: '2026-04-01T00:00:00.000Z', token: 'ffffffffffffffff',
  });
  withTrailLock(path, () => {
    assert.equal(existsSync(lockPath), true, '前置：持锁期间锁文件在');
    writeFileSync(lockPath, foreign); // 模拟「自己已被强拆，锁已归别人」
  });
  assert.equal(existsSync(lockPath), true, 'token 不匹配不得删锁');
  assert.equal(readFileSync(lockPath, 'utf8'), foreign);
  rmSync(lockPath, { force: true });
});

test('N6：ensureTrail 在别人持锁写入中途调用 → 等锁、不产生中间坏行', async (t) => {
  const dir = tmp(t);
  const path = ensureTrail(dir);
  const mod = new URL('../../dist/trail/audit-history.js', import.meta.url).href;
  // 子进程：持锁写半行 → 卡住 400ms（模拟写到一半）→ 补完这一行
  const script = `
    const { withTrailLock } = await import(${JSON.stringify(mod)});
    const fs = await import('node:fs');
    const path = ${JSON.stringify(path)};
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    withTrailLock(path, () => {
      fs.appendFileSync(path, '{"seq":1,"ts":"');
      Atomics.wait(sleeper, 0, 0, 400);
      fs.appendFileSync(path, 'x"}\\n');
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
  let childErr = '';
  child.stderr.on('data', (c) => { childErr += String(c); });
  const done = new Promise<number | null>((resolve) => child.on('exit', resolve));

  // 等子进程真的拿到锁、并且已把半行写进文件
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    if (existsSync(`${path}.lock`) && readFileSync(path, 'utf8').includes('{"seq":1')) break;
    Atomics.wait(sleeper, 0, 0, 5);
  }
  assert.ok(existsSync(`${path}.lock`), '前置：子进程持锁中');
  assert.equal(readFileSync(path, 'utf8').endsWith('\n'), false, '前置：此刻账本停在半行');

  ensureTrail(dir); // 锁外截断会砍掉这半行，子进程随后补写就成一条坏行
  assert.equal(await done, 0, `子进程异常: ${childErr}`);
  const raw = readFileSync(path, 'utf8');
  assert.equal(raw, '{"seq":1,"ts":"x"}\n', `账本被修坏了：${JSON.stringify(raw)}`);
  assert.equal(readRecords(path).length, 1);
  assert.equal(existsSync(`${path}.lock`), false);
});
