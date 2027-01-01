// test/cli/analyze.test.ts — `seal analyze`：本地统计必出 / 端点失败不拦动作 / trail --analyze 转发
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { maliciousRepo, seal } from './harness.ts';
import { isPrivateHost } from '../../dist/cli/cmd-analyze.js';

/** 两条 A1 违规记录 / two A1 records */
function ledger(t: test.TestContext): string {
  const dir = maliciousRepo(t);
  writeFileSync(join(dir, 'id_rsa'), 'PRIVATE KEY\n');
  execFileSync('git', ['add', '-f', 'id_rsa'], { cwd: dir });
  assert.equal(seal(['check', '--staged', '--record', '--quiet'], { cwd: dir }).rc, 2);
  return dir;
}

test('无端点也出完整本地统计（rc=0）', (t) => {
  const dir = ledger(t);
  const r = seal(['analyze', '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as {
    stats: { total: number; byRule: Record<string, number>; bySurface: Record<string, number>; byVerdict: Record<string, number>; chain: string; daily: Record<string, number>; topRules: Array<{ ruleId: string }>; failingSubjects: Array<{ subject: string }> };
    narrative: string | null;
    endpoint: { configured: boolean; ok: boolean };
  };
  assert.equal(doc.stats.total, 2);
  assert.equal(doc.stats.byRule.A1, 2);
  assert.equal(doc.stats.bySurface.write, 2);
  assert.equal(doc.stats.byVerdict.fail, 2);
  assert.equal(Object.keys(doc.stats.daily).length, 14);
  assert.equal(doc.stats.topRules[0]?.ruleId, 'A1');
  assert.equal(doc.stats.failingSubjects.length, 2);
  assert.equal(doc.narrative, null);
  assert.deepEqual(doc.endpoint, { configured: false, ok: false });
});

test('端点不可达：rc=0 · stderr 警告 · 本地统计照出', (t) => {
  const dir = ledger(t);
  const r = seal(['analyze', '--endpoint', 'http://127.0.0.1:9'], { cwd: dir });
  assert.equal(r.rc, 0);
  assert.match(r.stderr, /端点分析失败/u);
  assert.match(r.stdout, /记录 2 条/u);
  assert.match(r.stdout, /按规则：A1 2/u);
});

test('E-4：IPv4-mapped IPv6 回环被私网守卫拒，不发起真实连接', (t) => {
  const dir = ledger(t);
  for (const ep of ['https://[::ffff:127.0.0.1]/v1', 'https://[::ffff:7f00:1]/v1']) {
    const r = seal(['analyze', '--endpoint', ep], { cwd: dir });
    assert.equal(r.rc, 0);
    assert.match(r.stderr, /endpoint-not-allowed/u, `${ep} 应被私网守卫拒`);
    assert.doesNotMatch(r.stderr, /ECONNREFUSED/u, `${ep} 不得走到真实连接`);
  }
});

test('R1-01：mapped/compatible 变体（多 0 段、点分/hex 内嵌 v4）全被私网守卫拒', (t) => {
  const dir = ledger(t);
  for (const ep of [
    'https://[::ffff:0:127.0.0.1]/v1',
    'https://[::ffff:0:7f00:1]/v1',
    'https://[::127.0.0.1]/v1',
    'https://[::ffff:0:10.0.0.1]/v1',
    'https://[::ffff:0:192.168.1.1]/v1',
    'https://[::ffff:0:c0a8:1]/v1',
  ]) {
    const r = seal(['analyze', '--endpoint', ep], { cwd: dir });
    assert.equal(r.rc, 0);
    assert.match(r.stderr, /endpoint-not-allowed/u, `${ep} 应被私网守卫拒`);
    assert.doesNotMatch(r.stderr, /ECONNREFUSED/u, `${ep} 不得走到真实连接`);
  }
});

test('R1-01：私网/公网主机名分类直测——公网 mapped v4 不误伤', () => {
  for (const h of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '::1', '0:0:0:0:0:0:0:1', 'fe80::1', 'fc00::1', '::',
    '::ffff:127.0.0.1', '::ffff:0:127.0.0.1', '::ffff:7f00:1', '::ffff:0:7f00:1', '::127.0.0.1', '::7f00:1',
    '::ffff:0:10.0.0.1', '::ffff:0:192.168.1.1', '::ffff:0:c0a8:1']) {
    assert.equal(isPrivateHost(h), true, `${h} 应判私网/回环`);
  }
  for (const h of ['8.8.8.8', '::ffff:8.8.8.8', '::ffff:507:808', '2001:4860:4860::8888']) {
    assert.equal(isPrivateHost(h), false, `${h} 不应误伤`);
  }
});

test('公网/组播 v6 结尾 :0:0:1 不得被环回条件误伤', () => {
  for (const h of ['2001:db8::1', '2001:dead:beef:1::1', 'ff02::1', '100::1', '2606:4700:4700::1111', '2001:db8:1:2:3:4:0:1']) {
    assert.equal(isPrivateHost(h), false, `${h} 是公网/组播地址，不应判私网`);
  }
  assert.equal(isPrivateHost('::1'), true, '::1 仍判环回');
  assert.equal(isPrivateHost('0:0:0:0:0:0:0:1'), true, '展开形态 ::1 仍判环回');
});

test('fec0::/10 旧 site-local 收私网；公网/组播不误伤', () => {
  assert.equal(isPrivateHost('fec0::1'), true, 'fec0::1 属旧 site-local，应判私网');
  assert.equal(isPrivateHost('fec0:1234:5678::1'), true, 'fec0::/10 同族前缀应判私网');
  for (const h of ['2001:db8::1', 'ff02::1', '100::1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateHost(h), false, `${h} 是公网/组播地址，不应误伤`);
  }
});

test('trail --analyze 复用同一份记录', (t) => {
  const dir = ledger(t);
  const r = seal(['trail', '--analyze', '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as { stats: { total: number; chain: string } };
  assert.equal(doc.stats.total, 2);
  assert.equal(doc.stats.chain, 'ok');
});

test('S52 账本含缺 ts 记录：analyze --json 须 rc=0 + 合法 JSON + dropped>0（修前 rc=1 stdout 0 字节 · reading slice）', (t) => {
  const dir = ledger(t);
  const file = join(dir, '.seal', 'trail.jsonl');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  const { ts: _drop, ...noTs } = JSON.parse(lines.at(-1) as string) as Record<string, unknown>;
  assert.equal(_drop !== undefined, true);
  writeFileSync(file, `${lines.join('\n')}\n${JSON.stringify(noTs)}\n`, 'utf8');
  const r = seal(['analyze', '--json'], { cwd: dir });
  assert.equal(r.rc, 0, '坏记录不改 rc 契约：analyze 仍 0');
  assert.equal(r.stderr, '', '不得出裸栈');
  const doc = JSON.parse(r.stdout) as { stats: { total: number; dropped: number; daily: Record<string, number> } };
  assert.equal(doc.stats.dropped, 1, '缺 ts 记录按 not-measured 口径计入 dropped');
  assert.equal(Object.keys(doc.stats.daily).length, 14, '逐日表仍齐 14 天');
  // 人读输出同样披露
  const human = seal(['analyze'], { cwd: dir });
  assert.equal(human.rc, 0);
  assert.match(human.stdout, /丢弃 1 行/u);
});

test('R2-seal F-1/F-2：daily 桶按 UTC 日（Date.parse）；日历非法 ts 计 dropped 不入桶', (t) => {
  const dir = ledger(t);
  const file = join(dir, '.seal', 'trail.jsonl');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  const base = JSON.parse(lines.at(-1) as string) as Record<string, unknown>;
  // 以当前 UTC 日为锚（14 天窗口到今日止，锚日与昨日都在窗内）：+08:00 的「今日 01:30」在 UTC 仍是昨日；-05:00 的「昨日 23:30」在 UTC 已是今日
  const utcToday = new Date().toISOString().slice(0, 10);
  const prevUtcDay = new Date(Date.parse(`${utcToday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const mk = (ts: string): string => JSON.stringify({ ...base, ts });
  const extra = [
    mk('2026-13-45T10:00:00Z'), // 月/日越界：修前不入 dropped 且进 daily
    mk(`${utcToday}T99:99:99Z`), // 时分越界：修前按串前 10 位入今日桶
    mk(`${utcToday}T01:30:00+08:00`), // UTC 是 prevUtcDay 17:30 → 须入 prevUtcDay 桶（修前按串入 utcToday）
    mk(`${prevUtcDay}T23:30:00-05:00`), // UTC 是 utcToday 04:30 → 须入 utcToday 桶（修前按串入 prevUtcDay）
    mk(`${utcToday}T10:00:00Z`), // 对照：Z 直写不变
  ];
  writeFileSync(file, `${lines.join('\n')}\n${extra.join('\n')}\n`, 'utf8');
  // --limit 5 只取末 5 条（即上面追加的记录），账本原有 2 条不进统计，读数不受写入时刻影响
  const r = seal(['analyze', '--json', '--limit', '5'], { cwd: dir });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as { stats: { total: number; dropped: number; daily: Record<string, number> } };
  assert.equal(doc.stats.total, 5, 'total 按账本行数计，不受 dropped 影响（既有口径）');
  assert.equal(doc.stats.dropped, 2, '两条日历非法 ts 计 dropped（修前 0）');
  assert.equal(doc.stats.daily[prevUtcDay], 1, `+08:00 今日 01:30 入 UTC 昨日 ${prevUtcDay} 桶（修前按本地串入 ${utcToday}）`);
  assert.equal(doc.stats.daily[utcToday], 2, '-05:00 昨日 23:30 与 Z 直写入同一 UTC 今日桶（修前 -05 那条入昨日）');
  assert.equal(Object.keys(doc.stats.daily).length, 14, '逐日表仍齐 14 天');
});
