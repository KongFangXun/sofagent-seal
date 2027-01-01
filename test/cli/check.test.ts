// test/cli/check.test.ts — `seal check` 端到端：恶意仓 rc=2 / 清洁仓 rc=0 / 拦记分离 / 记录可读
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maliciousRepo, makeRepo, seal, tmpDir } from './harness.ts';

const RULES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'rules');

test('恶意仓：rc=2 且 JSON 里 findings 含 A1', (t) => {
  const dir = maliciousRepo(t);
  const r = seal(['check', '--staged', '--json'], { cwd: dir });
  assert.equal(r.rc, 2);
  const doc = JSON.parse(r.stdout) as { ok: boolean; rc: number; findings: Array<{ ruleId?: string; verdict: string }> };
  assert.equal(doc.ok, false);
  assert.equal(doc.rc, 2);
  assert.equal(doc.findings.some((f) => f.ruleId === 'A1' && f.verdict === 'fail'), true);
});

test('清洁仓：rc=0', (t) => {
  const dir = makeRepo(t);
  appendFileSync(join(dir, 'README.md'), 'more clean text\n');
  const r = seal(['check', '--json'], { cwd: dir });
  assert.equal(r.rc, 0);
  const doc = JSON.parse(r.stdout) as { ok: boolean; rc: number };
  assert.equal(doc.ok, true);
  assert.equal(doc.rc, 0);
});

test('不加 --record 绝不写盘（拦-记分离）', (t) => {
  const dir = maliciousRepo(t);
  seal(['check', '--staged'], { cwd: dir });
  assert.equal(existsSync(join(dir, '.seal')), false);
});

test('--record 后 trail --json 首行合法且 records=1', (t) => {
  const dir = maliciousRepo(t);
  const check = seal(['check', '--staged', '--record', '--quiet'], { cwd: dir });
  assert.equal(check.rc, 2);
  assert.match(check.stdout, /留痕 1 条/u);

  const trail = seal(['trail', '--json'], { cwd: dir });
  assert.equal(trail.rc, 0);
  const first = trail.stdout.split('\n')[0] as string;
  const header = JSON.parse(first) as { type: string; records: number; chain: string };
  assert.equal(header.type, 'header');
  assert.equal(header.records, 1);
  const rec = JSON.parse(trail.stdout.split('\n')[1] as string) as { type: string; subject: string; ruleId: string };
  assert.equal(rec.type, 'record');
  assert.equal(rec.subject, '.env');
  assert.equal(rec.ruleId, 'A1');
});

test('--diff-file 吃外部 diff；未知旗 → rc=1', (t) => {
  const dir = makeRepo(t);
  const patch = join(tmpDir(t), 'x.diff');
  writeFileSync(patch, [
    'diff --git a/a.txt b/a.txt',
    '--- /dev/null',
    '+++ b/a.txt',
    '@@ -0,0 +1,1 @@',
    '+hello',
    '',
  ].join('\n'));
  const ok = seal(['check', '--diff-file', patch, '--json'], { cwd: dir });
  assert.equal(ok.rc, 0);
  assert.equal((JSON.parse(ok.stdout) as { diff: { files: number } }).diff.files, 1);

  const bad = seal(['check', '--wat'], { cwd: dir });
  assert.equal(bad.rc, 1);
  assert.match(bad.stderr, /未知旗/u);
});

// CRLF 行尾不得绕过 `$` 锚：自带规则里 `$` 前都是 `\s*`（吃掉 `\r`），故用规则镜像把 a2 换成纯 `$` 锚正则作载体。
// 同一行两份 diff，只差行尾 `\r`，判定须一致（都拦、都点名 A2）。
// 规则镜像须完整 17 件且 examples 随 match 同换，否则装载器先拒（样例自检）。
test('CRLF：`\\r\\n` 行尾不绕过 `$` 锚内容规则（与 LF 判定一致，rc=2 且含 A2）', (t) => {
  const dir = makeRepo(t);
  const rules = join(tmpDir(t), 'rules');
  mkdirSync(rules);
  for (const f of readdirSync(RULES)) copyFileSync(join(RULES, f), join(rules, f));
  const a2 = JSON.parse(readFileSync(join(rules, 'a2.json'), 'utf8')) as { match: string[]; examples: unknown };
  a2.match = ['SENTINEL$'];
  a2.examples = { match: ['line SENTINEL', 'x SENTINEL'], notMatch: ['SENTINELX line', 'nothing here'] };
  writeFileSync(join(rules, 'a2.json'), JSON.stringify(a2));
  const patch = (eol: string): string => {
    const p = join(tmpDir(t), `crlf-${eol === '\n' ? 'lf' : 'crlf'}.diff`);
    writeFileSync(p, [
      'diff --git a/b.txt b/b.txt',
      '--- /dev/null',
      '+++ b/b.txt',
      '@@ -0,0 +1,1 @@',
      `+SENTINEL${eol}`,
      '',
    ].join('\n'));
    return p;
  };
  const lf = seal(['check', '--diff-file', patch('\n'), '--rules', rules, '--json'], { cwd: dir });
  const crlf = seal(['check', '--diff-file', patch('\r\n'), '--rules', rules, '--json'], { cwd: dir });
  assert.equal(lf.rc, 2, `前置：LF 行尾应拦（rc=${lf.rc} ${lf.stdout.slice(0, 160)}）`);
  assert.equal(crlf.rc, 2, `CRLF 行尾漏拦：rc=${crlf.rc} ${crlf.stdout.slice(0, 200)}`);
  const doc = JSON.parse(crlf.stdout) as { findings: Array<{ ruleId?: string; verdict: string }> };
  assert.equal(doc.findings.some((f) => f.ruleId === 'A2' && f.verdict === 'fail'), true, 'CRLF 命中须点名 A2');
});

test('空 diff 判词为「未覆盖」、rc=2（没得审 ≠ 审过了）', (t) => {
  const dir = makeRepo(t);
  // 空 diff 经 --diff-file 喂入（与 stdin 等价）：0 文件即 0 覆盖，不得再打「通过」
  const empty = join(tmpDir(t), 'empty.diff');
  writeFileSync(empty, '');
  const r = seal(['check', '--diff-file', empty], { cwd: dir });
  // 契约：零覆盖判 2——与 `trail --verify` 的 insufficient 同哲学，CI 不得把「没审到」当绿
  assert.equal(r.rc, 2);
  assert.match(r.stdout, /未覆盖/u);
  assert.match(r.stdout, /覆盖 0\/16/u);
  assert.doesNotMatch(r.stdout, /通过/u);
});

test('不在 git 仓库内：报「不在 git 仓库内」而非 git 原生 Not a git repository', (t) => {
  const dir = tmpDir(t);
  const r = seal(['check'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /不在 git 仓库内/u);
  assert.doesNotMatch(r.stderr, /Not a git repository/u);
});

test('非 git 目录给 --diff <ref>：清晰错误 rc=1，不吐 git usage', (t) => {
  const dir = tmpDir(t);
  const r = seal(['check', '--diff', 'HEAD~1..HEAD'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /不在 git 仓库内/u);
  assert.doesNotMatch(r.stderr, /Not a git repository/u);
  assert.doesNotMatch(r.stderr, /usage: git diff/u);
});

test('重复 --command：拒重复 rc=1，不静默只审末值', (t) => {
  const dir = makeRepo(t);
  const r = seal(['check', '--command', 'rm -rf /', '--command', 'ls', '--mode', 'manual'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /--command 重复给出/u);
  assert.doesNotMatch(r.stdout, /通过/u);
});

test('--cwd 指向不存在目录：报「--cwd 不存在」而非 git ENOENT', (t) => {
  const dir = makeRepo(t);
  const gone = join(tmpDir(t), 'no-such-dir');
  const r = seal(['check', '--cwd', gone], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /--cwd 不存在/u);
  assert.match(r.stderr, new RegExp(gone.replaceAll('/', '\\/'), 'u'));
  assert.doesNotMatch(r.stderr, /ENOENT/u);
});

test('B3 阻断1：未跟踪 secrets.pem 被 chmod 000 → check 必须 rc≠0 且点名该文件', (t) => {
  const dir = makeRepo(t);
  appendFileSync(join(dir, 'README.md'), 'more clean text\n');
  const secret = join(dir, 'secrets.pem');
  writeFileSync(secret, 'AWS_KEY=AKIAIOSFODNN7EXAMPLE\n', 'utf8');
  chmodSync(secret, 0o000);
  t.after(() => { try { chmodSync(secret, 0o644); } catch { /* 已消失 */ } });

  const r = seal(['check'], { cwd: dir });
  assert.notEqual(r.rc, 0, '读不到内容的敏感文件不得从审计里消失');
  assert.equal(r.rc, 2);
  assert.match(r.stdout, /secrets\.pem/u, '必须点名读不到内容的文件');
  assert.match(r.stdout, /读不到内容，不可判/u);
  assert.doesNotMatch(r.stdout, /^通过 /mu, '不得再打「通过」');

  // 对照：同文件可读时仍走正常路径（A1/A2 拦截）
  chmodSync(secret, 0o644);
  const ok = seal(['check'], { cwd: dir });
  assert.equal(ok.rc, 2);
  assert.match(ok.stdout, /A1/u);
  assert.match(ok.stdout, /A2/u);
});
