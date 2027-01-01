// test/cli/rules-guard.test.ts — 规则目录下限校验：空目录/缺件必须 fail-closed（问题单 P2/P2b）
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_RULES, guardRules } from '../../dist/cli/rules-guard.js';
import { makeRepo, seal, tmpDir } from './harness.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULES = join(REPO, 'data', 'rules');

/** 包副本（dist + data + package.json）：让 packageRoot() 指向副本，才测得到「包内 data 残缺 / ruleset 坏」/ a package copy */
function pkgCopy(t: test.TestContext): string {
  const pkg = join(tmpDir(t), 'pkg');
  mkdirSync(pkg, { recursive: true });
  cpSync(join(REPO, 'dist'), join(pkg, 'dist'), { recursive: true });
  cpSync(join(REPO, 'data'), join(pkg, 'data'), { recursive: true });
  copyFileSync(join(REPO, 'package.json'), join(pkg, 'package.json'));
  return pkg;
}
/** 跑副本 CLI / run the copied CLI */
function runPkg(pkg: string, args: string[], cwd: string): { rc: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [join(pkg, 'dist', 'cli.js'), ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return { rc: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** 造一个只含部分规则文件的目录 / a rules dir holding only part of the catalogue */
function partialRules(rest: string, skip: string): string {
  mkdirSync(rest, { recursive: true });
  for (const f of readdirSync(RULES).filter((n) => n.endsWith('.json'))) {
    if (f === skip) continue;
    copyFileSync(join(RULES, f), join(rest, f));
  }
  return rest;
}

test('P2 空规则目录：check 必须 rc=1，不得静默全绿', (t) => {
  const dir = makeRepo(t);
  const empty = join(tmpDir(t), 'no-rules');
  mkdirSync(empty, { recursive: true });
  const r = seal(['check', '--rules', empty], { cwd: dir });
  assert.equal(r.rc, 1, '空规则目录必须拒出分');
  assert.match(r.stderr, /规则/u);
});

test('P2 缺 a2.json：check 必须 rc=1 并点名缺失规则', (t) => {
  const dir = makeRepo(t);
  const rest = partialRules(join(tmpDir(t), 'part-rules'), 'a2.json');
  const r = seal(['check', '--rules', rest], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /A2/u, '错误信息要点名缺的是哪条规则');
});

test('P2b doctor 与 check 同口径：空规则目录判红', (t) => {
  const dir = makeRepo(t);
  const empty = join(tmpDir(t), 'no-rules');
  mkdirSync(empty, { recursive: true });
  const r = seal(['doctor', '--rules', empty, '--json'], { cwd: dir });
  assert.equal(r.rc, 2, 'doctor 对空规则目录必须 rc=2');
  const out = JSON.parse(r.stdout) as { checks: Array<{ name: string; ok: boolean; detail: string }> };
  const load = out.checks.find((c) => c.name === 'rules-load');
  assert.equal(load?.ok, false, 'rules-load 必须判红');
  assert.match(load?.detail ?? '', /缺 A1|0\/17/u, 'detail 要点名缺失');
  // 同一根因的第二个假绿：空规则集下「样例 0 条 · 失败 0 条」不得算通过
  const sc = out.checks.find((c) => c.name === 'rules-selfcheck');
  assert.equal(sc?.ok, false, '无样例不得算自检通过');
});

test('P2 回归：完整规则目录仍按原口径判分', (t) => {
  const dir = makeRepo(t);
  const ok = partialRules(join(tmpDir(t), 'full-rules'), '');
  const r = seal(['check', '--rules', ok], { cwd: dir });
  // 空仓无改动 → 零覆盖按契约判 2（没得审 ≠ 审过了）；本用例只验守卫不把装载错误误报出来
  assert.notEqual(r.rc, 1, '完整目录不得因守卫本身报错');
});

test('P2 规则文件内容坏：仍走原有装载错误分支', (t) => {
  const dir = makeRepo(t);
  const broken = partialRules(join(tmpDir(t), 'broken-rules'), '');
  copyFileSync(join(REPO, 'README.md'), join(broken, 'a2.json'));
  const r = seal(['check', '--rules', broken], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.ok(readFileSync(join(broken, 'a2.json'), 'utf8').length > 0);
});

/** 造一个 id 全在、match 全被掏空的规则目录 / a rules dir with every id present but every match gutted */
function guttedRules(rest: string): string {
  mkdirSync(rest, { recursive: true });
  for (const f of readdirSync(RULES).filter((n) => n.endsWith('.json'))) {
    const raw = JSON.parse(readFileSync(join(RULES, f), 'utf8')) as { match: string[] };
    raw.match = raw.match.map(() => 'ZZZNOPE');
    writeFileSync(join(rest, f), JSON.stringify(raw), 'utf8');
  }
  return rest;
}

test('B3 阻断2：id 全在但 match 被掏空 → check 必须 rc≠0（guardRules 只比 id 挡不住）', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'secrets.pem'), 'AWS_KEY=AKIAIOSFODNN7EXAMPLE\n', 'utf8');
  const gut = guttedRules(join(tmpDir(t), 'gut-rules'));
  const r = seal(['check', '--rules', gut], { cwd: dir });
  assert.notEqual(r.rc, 0, '掏空 match 的规则目录不得让 check 放行');
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /规则自检失败/u, '错误要能看出是规则自检失败');
  // 对照：正常目录按内容判，secrets.pem 仍被 A1/A2 拦下
  const ok = seal(['check'], { cwd: dir });
  assert.equal(ok.rc, 2, '正常 data/rules 仍按内容判');
});

test('B3 阻断2：threshold.metric 拼错（added_lines）装载期即报错，不得静默 null', (t) => {
  const dir = makeRepo(t);
  const bad = partialRules(join(tmpDir(t), 'metric-rules'), '');
  const a17 = join(bad, 'a17.json');
  const raw = JSON.parse(readFileSync(a17, 'utf8')) as { threshold: { metric: string } };
  raw.threshold.metric = 'added_lines';
  writeFileSync(a17, JSON.stringify(raw), 'utf8');
  const r = seal(['check', '--rules', bad], { cwd: dir });
  assert.equal(r.rc, 1, '未知 metric 必须装载期报错');
  assert.match(r.stderr, /threshold\.metric/u);
  assert.match(r.stderr, /added_lines/u);
});

test('X1 基准自缩：guardRules 对包内基准目录残缺判不通过（硬常量 EXPECTED_RULES=17）', (t) => {
  assert.equal(EXPECTED_RULES, 17, '须等于 data/rules 现有件数');
  assert.equal(readdirSync(RULES).filter((n) => n.endsWith('.json')).length, EXPECTED_RULES, 'data/rules 件数变了须同步 EXPECTED_RULES');
  // 完整包：通过
  const idOf = (dir: string, n: string): string => (JSON.parse(readFileSync(join(dir, n), 'utf8')) as { id: string }).id;
  const full = guardRules(readdirSync(RULES).filter((n) => n.endsWith('.json')).map((n) => idOf(RULES, n)), REPO);
  assert.equal(full.ok, true);
  assert.equal(full.baseLacks, 0);
  // 包内基准少一件：actualIds 也同步缩成 16（与包自比永远「不缺」），靠硬下限才拦得住
  const gut = join(tmpDir(t), 'pkg-root');
  mkdirSync(join(gut, 'data', 'rules'), { recursive: true });
  for (const f of readdirSync(RULES).filter((n) => n.endsWith('.json') && n !== 'a2.json')) copyFileSync(join(RULES, f), join(gut, 'data', 'rules', f));
  const ids = readdirSync(join(gut, 'data', 'rules')).map((n) => idOf(join(gut, 'data', 'rules'), n));
  const g = guardRules(ids, gut);
  assert.equal(g.missing.length, 0, '自比不缺——这正是洗绿的根因');
  assert.equal(g.baseLacks, 1);
  assert.equal(g.ok, false, '包内基准残缺须判不通过');
});

test('X1 e2e：包副本 rm data/rules/a2.json → doctor rc=2 点名基准残缺 · check 对 AKIA rc=1 拒跑（修前 doctor rc=0「16 条 ✔」、check rc=0 放行）', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'k.txt'), 'AKIAIOSFODNN7EXAMPLE\n');
  execFileSync('git', ['add', '-f', 'k.txt'], { cwd: dir });
  const pkg = pkgCopy(t);
  rmSync(join(pkg, 'data', 'rules', 'a2.json'));
  const doc = runPkg(pkg, ['doctor', '--json'], dir);
  assert.equal(doc.rc, 2, '包残缺 doctor 必须 critical');
  const load = (JSON.parse(doc.stdout) as { checks: Array<{ name: string; ok: boolean; detail: string }> }).checks.find((c) => c.name === 'rules-load');
  assert.equal(load?.ok, false);
  assert.match(load?.detail ?? '', /自身残缺（16\/17 条）/u);
  const chk = runPkg(pkg, ['check', '--staged', '--quiet'], dir);
  assert.equal(chk.rc, 1, 'check 须拒跑，不得对 AKIA 放行');
  assert.match(chk.stderr, /期望 17 条/u);
  // 对照：完整包同 diff 按内容判 A2 fail
  const whole = pkgCopy(t);
  assert.equal(runPkg(whole, ['check', '--staged', '--quiet'], dir).rc, 2);
});

test('X2 doctor 不校 ruleset：包副本 ruleset.default.json 改 rules:["NOPE"] → doctor rc=2 rules-load 判红（修前 check rc=1 而 doctor rc=0 七项全 ✔）', (t) => {
  const dir = makeRepo(t);
  const pkg = pkgCopy(t);
  const rs = join(pkg, 'data', 'ruleset.default.json');
  for (const [form, re] of [['{"rules":["NOPE"]}', /rules 含未知规则：NOPE/u], ['{"rules":[]}', /显式空集/u], ['not json', /JSON/u]] as Array<[string, RegExp]>) {
    writeFileSync(rs, form);
    const doc = runPkg(pkg, ['doctor', '--json'], dir);
    assert.equal(doc.rc, 2, `ruleset=${form} doctor 必须 critical`);
    const load = (JSON.parse(doc.stdout) as { checks: Array<{ name: string; ok: boolean; critical: boolean; detail: string }> }).checks.find((c) => c.name === 'rules-load');
    assert.equal(load?.ok, false);
    assert.equal(load?.critical, true);
    assert.match(load?.detail ?? '', re);
    assert.equal(runPkg(pkg, ['check', '--staged', '--quiet'], dir).rc, 1, 'check 同一道闸拒跑');
  }
  // 对照：合法 ruleset 恢复绿
  writeFileSync(rs, readFileSync(join(REPO, 'data', 'ruleset.default.json'), 'utf8'));
  assert.equal(runPkg(pkg, ['doctor', '--json'], dir).rc, 0);
});
