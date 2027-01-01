// test/cli/record.test.ts — `seal record --event` 端到端：入链 / 字段校验拒记 / 封存拒记 / 换钥验链红 / 旗标覆盖
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seal, tmpDir } from './harness.ts';

const EV = (subject: string, extra = '{}'): string => JSON.stringify({ surface: 'approval', action: 'record', subject, verdict: 'pass', ...JSON.parse(extra) });
const trailOf = (dir: string): string => join(dir, '.seal', 'trail.jsonl');
const lines = (dir: string): number => (existsSync(trailOf(dir)) ? readFileSync(trailOf(dir), 'utf8').split('\n').filter((l) => l.trim() !== '').length : 0);

test('V4 合法事件 --json：rc=0，单行 JSON 含 ok/seq=1/hashVersion=2/hmacSig 32hex', (t) => {
  const dir = tmpDir(t);
  const r = seal(['record', '--event', EV('sign:ap1', '{"detail":"{\\"approval_id\\":\\"ap1\\"}"}'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as { ok: boolean; seq: number; hashVersion: number; prevHash: string; hmacSig: string | null; trail: string };
  assert.equal(doc.ok, true);
  assert.equal(doc.seq, 1);
  assert.equal(doc.hashVersion, 2);
  assert.equal(doc.prevHash, '0000000000000000');
  assert.match(doc.hmacSig as string, /^[0-9a-f]{32}$/u);
  assert.equal(doc.trail, join(realpathSync(dir), '.seal', 'trail.jsonl'));
  assert.equal(lines(dir), 1);
});

test('V5 第二条（不同 subject）：seq=2，prevHash 异于首条', (t) => {
  const dir = tmpDir(t);
  const first = seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const second = seal(['record', '--event', EV('sign:ap2'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(second.rc, 0);
  const a = JSON.parse(first.stdout) as { seq: number; prevHash: string };
  const b = JSON.parse(second.stdout) as { seq: number; prevHash: string };
  assert.equal(b.seq, 2);
  assert.notEqual(b.prevHash, a.prevHash);
  assert.equal(lines(dir), 2);
});

test('V6 trail --verify --json：rc=0，header chain=ok · records=2', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  seal(['record', '--event', EV('sign:ap2'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const r = seal(['trail', '--verify', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 0);
  const header = JSON.parse(r.stdout.split('\n')[0] as string) as { chain: string; records: number };
  assert.equal(header.chain, 'ok');
  assert.equal(header.records, 2);
});

test('V7 surface 枚举外：rc=1，stderr 含 surface，trail 不新增', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const before = lines(dir);
  const r = seal(['record', '--event', '{"surface":"nope","action":"record","subject":"x","verdict":"pass"}', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /surface/u);
  assert.equal(lines(dir), before);
});

test('V8 --event 非 JSON：rc=1，trail 不新增', (t) => {
  const dir = tmpDir(t);
  const r = seal(['record', '--event', 'not-json'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.equal(lines(dir), 0);
  assert.equal(existsSync(join(dir, '.seal')), false);
});

test('V9 账本封存（无写位）：rc=2，stderr 含「封存」，行数不变', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const before = lines(dir);
  chmodSync(trailOf(dir), 0o400);
  t.after(() => { try { chmodSync(trailOf(dir), 0o600); } catch { /* 已清理 */ } });
  const r = seal(['record', '--event', EV('sign:ap2'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 2);
  assert.match(r.stderr, /封存/u);
  assert.equal(lines(dir), before);
});

test('V10 换钥验链：rc=2，header chain=tampered（阳性对照：链真签了）', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  seal(['record', '--event', EV('sign:ap2'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const r = seal(['trail', '--verify', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k2' } });
  assert.equal(r.rc, 2);
  const header = JSON.parse(r.stdout.split('\n')[0] as string) as { chain: string };
  assert.equal(header.chain, 'tampered');
});

test('V11 缺 verdict：rc=1，stderr 含 verdict，不落链', (t) => {
  const dir = tmpDir(t);
  const r = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"x"}'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /verdict/u);
  assert.equal(lines(dir), 0);
});

test('V11b action 枚举外 / subject 空：rc=1，各点名字段', (t) => {
  const dir = tmpDir(t);
  const badAction = seal(['record', '--event', '{"surface":"approval","action":"sign","subject":"x","verdict":"pass"}'], { cwd: dir });
  assert.equal(badAction.rc, 1);
  assert.match(badAction.stderr, /action/u);
  const blankSubject = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"  ","verdict":"pass"}'], { cwd: dir });
  assert.equal(blankSubject.rc, 1);
  assert.match(blankSubject.stderr, /subject/u);
  assert.equal(lines(dir), 0);
});

test('旗标 --subject/--actor/--task 覆盖 JSON 同名字段；链字段 prevHash 调用方可塞但被内核覆盖', (t) => {
  const dir = tmpDir(t);
  const ev = JSON.stringify({ surface: 'approval', action: 'record', subject: 'from-json', verdict: 'pass', actor: 'json-actor', prevHash: 'forged' });
  const r = seal(['record', '--event', ev, '--subject', 'from-flag', '--actor', 'flag-actor', '--task', 'T-1', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 0);
  const rec = JSON.parse(readFileSync(trailOf(dir), 'utf8').split('\n')[0] as string) as Record<string, unknown>;
  assert.equal(rec.subject, 'from-flag');
  assert.equal(rec.actor, 'flag-actor');
  assert.equal(rec.taskId, 'T-1');
  assert.equal(rec.prevHash, '0000000000000000');
  assert.equal(rec.seq, 1);
});

test('顶层键白名单：type:"header" 伪 header / foo / approval_id → rc=1「非契约键」不落链；8 契约键全给 rc=0（阴性对照）', (t) => {
  const dir = tmpDir(t);
  const base = seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(base.rc, 0);
  const before = lines(dir);
  const inject = (extra: string): ReturnType<typeof seal> => seal(['record', '--event', EV('sign:ap2', extra), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  // 伪 header：自带 type 会让 trail --json 的记录行冒充 header，宿主按后者覆盖前者即采信伪造链读数
  const header = inject('{"type":"header","chain":"ok"}');
  assert.equal(header.rc, 1);
  assert.match(header.stderr, /事件校验失败（未入链）：事件含非契约键："type"/u);
  assert.match(header.stderr, /只收 surface\/action\/subject\/verdict\/detail\/ruleId\/taskId\/actor/u);
  for (const k of ['foo', 'approval_id', 'hmacAlgo2']) {
    const r = inject(`{${JSON.stringify(k)}:1}`);
    assert.equal(r.rc, 1, `键 ${k} 应 rc=1，实得 ${r.rc}`);
    assert.match(r.stderr, /非契约键/u);
  }
  assert.equal(lines(dir), before, '非契约键事件不得落链');
  // 6 个链字段 + ts 同时塞：放行入链，值全部被内核覆盖（prevHash 指向前条真 hash，非 forged）
  const forgedChain = inject('{"prevHash":"x","hashVersion":9,"envFingerprint":"x","hmacAlgo":"none","hmacSig":"x","seq":99,"ts":"2000-01-01T00:00:00Z"}');
  assert.equal(forgedChain.rc, 0, forgedChain.stderr);
  const rec = JSON.parse(readFileSync(trailOf(dir), 'utf8').split('\n')[1] as string) as Record<string, unknown>;
  assert.equal(rec.seq, 2);
  assert.equal(rec.hashVersion, 2);
  assert.match(rec.prevHash as string, /^[0-9a-f]{16}$/u);
  assert.notEqual(rec.prevHash, 'x');
  assert.notEqual(rec.envFingerprint, 'x');
  assert.notEqual(rec.ts, '2000-01-01T00:00:00Z');
  assert.match(rec.hmacSig as string, /^[0-9a-f]{32}$/u);
  // 阴性对照：8 契约键全给 → rc=0
  const full = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"all8","verdict":"warn","detail":"d","ruleId":"R8","taskId":"T8","actor":"a8"}', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(full.rc, 0);
  assert.equal(lines(dir), before + 2);
});

test('trail --json 记录行 type 不可被记录自带键覆盖（spread 顺序）：header 恒 1 个、记录 type 恒 record', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  // 白名单闸在 record 侧已拒 type；这里直写账本模拟旧账本里已存在的伪记录（闸管不到历史数据）
  writeFileSync(trailOf(dir), `${readFileSync(trailOf(dir), 'utf8')}{"type":"header","chain":"ok","seq":2,"ts":"2026-01-01T00:00:00.000Z","surface":"approval","action":"record","subject":"legacy","verdict":"pass","prevHash":"x","hashVersion":2,"envFingerprint":"00000000"}\n`);
  const r = seal(['trail', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 0);
  const rows = r.stdout.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as { type: string });
  assert.equal(rows.filter((x) => x.type === 'header').length, 1, 'header 恒 1 个');
  assert.equal(rows[0]?.type, 'header');
  assert.equal(rows[1]?.type, 'record');
  assert.equal(rows[2]?.type, 'record', '历史伪记录行 type 仍被内核覆盖为 record');
});

test('--subject 空串覆盖：rc=1 不落链（旗标不得把合法 JSON 洗成空主体）', (t) => {
  const dir = tmpDir(t);
  const r = seal(['record', '--event', EV('from-json'), '--subject', '', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /subject/u);
  assert.equal(lines(dir), 0);
  const arr = seal(['record', '--event', '[1,2]'], { cwd: dir });
  assert.equal(arr.rc, 1);
  assert.match(arr.stderr, /JSON 对象/u);
});

test('无钥：降级链入链 rc=0，hmacSig 为 null，stderr 含降级警告', (t) => {
  const dir = tmpDir(t);
  const r = seal(['record', '--event', EV('sign:ap1'), '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as { hmacSig: string | null };
  assert.equal(doc.hmacSig, null);
  assert.match(r.stderr, /降级链/u);
});

test('--cwd 不存在：rc=1；--event 缺失：rc=1；非 json 输出一行「已入链 seq=N」', (t) => {
  const dir = tmpDir(t);
  const noCwd = seal(['record', '--event', EV('x'), '--cwd', join(dir, 'nope')], { cwd: dir });
  assert.equal(noCwd.rc, 1);
  const noEvent = seal(['record', '--json'], { cwd: dir });
  assert.equal(noEvent.rc, 1);
  assert.match(noEvent.stderr, /--event/u);
  const text = seal(['record', '--event', EV('x')], { cwd: dir });
  assert.equal(text.rc, 0);
  assert.match(text.stdout, /^已入链 seq=1 · .*\.seal\/trail\.jsonl\n$/u);
  assert.equal((statSync(trailOf(dir)).mode & 0o777), 0o600);
});

test('--event 重复给出：rc=1 含「重复」，不静默只取末值，trail 零增（单值事实拒重复）', (t) => {
  // 修前：`--event A --event B` 静默取 B——A 这条要入链的事实被丢掉，rc=0 看不出少了东西
  const dir = tmpDir(t);
  const r = seal(['record', '--event', EV('first'), '--event', EV('second'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r.rc, 1, `应 rc=1，实得 ${r.rc} stdout=${r.stdout}`);
  assert.match(r.stderr, /--event 重复给出/u);
  assert.doesNotMatch(r.stdout, /"ok":true/u, '拒重复不得入链: ' + r.stdout);
  assert.equal(lines(dir), 0, '拒重复后账本零增');
  // 等值形 + 空格形混给同样算重复
  const r2 = seal(['record', `--event=${EV('first')}`, '--event', EV('second')], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(r2.rc, 1);
  assert.match(r2.stderr, /重复给出/u);
  // 对照：单次给出照常入链（once 不误伤正常路径）
  const ok = seal(['record', '--event', EV('single'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(ok.rc, 0);
  assert.equal(lines(dir), 1);
});

test('--actor / --subject / --task 重复给出：rc=1 含「重复」，不落链（单值事实旗同口径）；--cwd 重复不在此列', (t) => {
  // 修前：`--actor A --actor B` 静默取 B——一条记录只有一个行为人，A 被静默丢掉且 rc=0 看不出
  const dir = tmpDir(t);
  const dup = (flag: string): ReturnType<typeof seal> => seal(['record', '--event', EV('dup-check'), `--${flag}`, 'A', `--${flag}`, 'B', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  for (const flag of ['actor', 'subject', 'task']) {
    const r = dup(flag);
    assert.equal(r.rc, 1, `--${flag} 重复应 rc=1，实得 ${r.rc} stdout=${r.stdout}`);
    assert.match(r.stderr, new RegExp(`--${flag} 重复给出`, 'u'));
    assert.equal(lines(dir), 0, `--${flag} 重复不得落链`);
  }
  // 等值形 + 空格形混给同样算重复（与 --event 同口径）
  const mixed = seal(['record', '--event', EV('dup-mixed'), '--actor=A', '--actor', 'B', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(mixed.rc, 1);
  assert.match(mixed.stderr, /--actor 重复给出/u);
  // 对照：各旗单次给出照常入链，字段取旗标值（once 不误伤正常路径）
  const ok = seal(['record', '--event', EV('from-json'), '--actor', 'a1', '--subject', 's1', '--task', 'T1', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(ok.rc, 0, ok.stderr);
  const rec = JSON.parse(readFileSync(trailOf(dir), 'utf8').split('\n')[0] as string) as Record<string, unknown>;
  assert.equal(rec.actor, 'a1');
  assert.equal(rec.subject, 's1');
  assert.equal(rec.taskId, 'T1');
  assert.equal(lines(dir), 1);
  // --cwd 不列 once：重复给出不报「重复」（路径不是链事实，只决定账本落哪）
  const cwdTwice = seal(['record', '--event', EV('cwd-twice'), '--cwd', dir, '--cwd', dir, '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(cwdTwice.rc, 0, `--cwd 重复不应拒: ${cwdTwice.stderr}`);
  assert.doesNotMatch(cwdTwice.stderr, /重复给出/u);
  assert.equal(lines(dir), 2);
});

test('--cwd 指向别处：账本落在 --cwd 下，不落当前目录', (t) => {
  const here = tmpDir(t);
  const there = tmpDir(t);
  writeFileSync(join(there, '.keep'), '');
  const r = seal(['record', '--event', EV('x'), '--cwd', there, '--json'], { cwd: here });
  assert.equal(r.rc, 0);
  assert.equal(existsSync(trailOf(here)), false);
  assert.equal(lines(there), 1);
});

test('ts 由内核打：--event 塞 ts=2000 被覆盖为写入时刻（trail --json 末条 ts 非 2000 且为 ISO 近当前）', (t) => {
  const dir = tmpDir(t);
  const before = Date.now();
  const forged = seal(['record', '--event', EV('t1', '{"ts":"2000-01-01T00:00:00Z"}'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const after = Date.now();
  assert.equal(forged.rc, 0);
  const trail = seal(['trail', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(trail.rc, 0);
  const linesOut = trail.stdout.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
  const last = linesOut[linesOut.length - 1] as { ts?: unknown; type?: string };
  assert.notEqual(last.type, 'header');
  assert.equal(typeof last.ts, 'string');
  assert.notEqual(last.ts, '2000-01-01T00:00:00Z');
  assert.doesNotMatch(last.ts as string, /^2000/u);
  assert.match(last.ts as string, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
  const ms = Date.parse(last.ts as string);
  assert.ok(ms >= before - 1000 && ms <= after + 1000, `ts 应为当前时刻，实际 ${String(last.ts)}`);
});

test('ts 由内核打：不塞 ts 时落链末条 ts 非 undefined（ISO8601）', (t) => {
  const dir = tmpDir(t);
  const plain = seal(['record', '--event', EV('t2'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(plain.rc, 0);
  const recs = readFileSync(trailOf(dir), 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as { ts?: unknown });
  assert.equal(recs.length, 1);
  assert.equal(typeof recs[0]?.ts, 'string');
  assert.notEqual(recs[0]?.ts, undefined);
  assert.match(recs[0]?.ts as string, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
});

test('可选字段非 string：detail:{} / ruleId:123 → rc=1「须为字符串」不落链；string 形态照常入链', (t) => {
  const dir = tmpDir(t);
  const objDetail = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"x","verdict":"pass","detail":{}}'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(objDetail.rc, 1);
  assert.match(objDetail.stderr, /事件校验失败（未入链）：detail 须为字符串/u);
  const numRule = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"x","verdict":"pass","ruleId":123}'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(numRule.rc, 1);
  assert.match(numRule.stderr, /事件校验失败（未入链）：ruleId 须为字符串/u);
  const badTask = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"x","verdict":"pass","taskId":["a"],"actor":null}'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(badTask.rc, 1);
  assert.match(badTask.stderr, /taskId 须为字符串/u);
  assert.equal(lines(dir), 0);
  const ok = seal(['record', '--event', '{"surface":"approval","action":"record","subject":"x","verdict":"pass","detail":"d","ruleId":"R1","taskId":"T1","actor":"a1"}', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(ok.rc, 0);
  assert.equal(lines(dir), 1);
});

test('ruleId 为原型键名：constructor / __proto__ / toString / hasOwnProperty / __defineGetter__ / prototype → rc=1「ruleId 非法」不落链；normal 照常入链（阴性对照）', (t) => {
  const dir = tmpDir(t);
  seal(['record', '--event', EV('sign:ap1', '{"ruleId":"normal"}'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const before = lines(dir);
  const ev = (ruleId: string): string => `{"surface":"approval","action":"record","subject":"x","verdict":"fail","ruleId":${JSON.stringify(ruleId)}}`;
  const ctor = seal(['record', '--event', ev('constructor'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(ctor.rc, 1);
  assert.match(ctor.stderr, /事件校验失败（未入链）：ruleId 非法："constructor"（原型键名不可作 ruleId）/u);
  assert.equal(lines(dir), before);
  // Object.prototype 继承键（黑名单枚举不穷尽，走原型继承判定）
  for (const inherited of ['__proto__', 'toString', 'hasOwnProperty', '__defineGetter__']) {
    const r = seal(['record', '--event', ev(inherited), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
    assert.equal(r.rc, 1, `ruleId=${inherited} 应 rc=1，实得 ${r.rc}`);
    assert.match(r.stderr, /ruleId 非法/u);
    assert.equal(lines(dir), before, `ruleId=${inherited} 不得落链`);
  }
  // `prototype` 不是 Object.prototype 的属性，须显式列出
  const proto = seal(['record', '--event', ev('prototype'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(proto.rc, 1);
  assert.match(proto.stderr, /ruleId 非法/u);
  assert.equal(lines(dir), before);
  const normal = seal(['record', '--event', ev('normal'), '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(normal.rc, 0);
  assert.equal(lines(dir), before + 1);
  const analyzed = seal(['analyze', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  const stats = (JSON.parse(analyzed.stdout) as { stats: { byRule: Record<string, unknown> } }).stats.byRule;
  assert.deepEqual(stats, { normal: 2 });
});

test('subject 为原型键名（constructor / __proto__ / hasOwnProperty）+ verdict:fail 入链 → analyze failingSubjects 三条计数均为数字 1，不漏计不拼串', (t) => {
  const dir = tmpDir(t);
  for (const s of ['constructor', '__proto__', 'hasOwnProperty', 'normal-sub']) {
    const r = seal(['record', '--event', `{"surface":"approval","action":"record","subject":${JSON.stringify(s)},"verdict":"fail"}`, '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
    assert.equal(r.rc, 0, `subject=${s} 应 rc=0（subject 不设原型闸，计数侧须自保）`);
  }
  const analyzed = seal(['analyze', '--json'], { cwd: dir, env: { SEAL_HMAC_KEY: 'k1' } });
  assert.equal(analyzed.rc, 0);
  const stats = JSON.parse(analyzed.stdout) as { stats: { total: number; byVerdict: Record<string, unknown>; failingSubjects: Array<{ subject: string; count: unknown }> } };
  assert.equal(stats.stats.total, 4);
  assert.equal(stats.stats.byVerdict.fail, 4);
  for (const s of ['constructor', '__proto__', 'hasOwnProperty', 'normal-sub']) {
    const hit = stats.stats.failingSubjects.find((x) => x.subject === s);
    assert.ok(hit, `failingSubjects 缺 ${s}（漏计）`);
    assert.equal(hit.count, 1, `${s} 计数应为 1，实得 ${JSON.stringify(hit.count)}`);
    assert.equal(typeof hit.count, 'number', `${s} 计数须为数字（修前 constructor 拼成函数串）`);
  }
  assert.equal(stats.stats.failingSubjects.length, 4);
});
