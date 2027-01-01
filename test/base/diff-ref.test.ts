// test/base/diff-ref.test.ts — 规格→参数、file/stdin 读取、真实 git 读取
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGitDiffArgs, parseDiffSpec, readDiffText, readGitDiff, readUntrackedDiff } from '../../src/base/diff-ref.ts';
import { parseDiff } from '../../src/base/diff-parser.ts';

test('默认无参数 → head（审计未提交的全部改动）', () => {
  assert.deepEqual(parseDiffSpec({}), { mode: 'head' });
});

test('--staged / --diff / --diff-file / - 四形态各自归一', () => {
  assert.deepEqual(parseDiffSpec({ staged: true }), { mode: 'staged' });
  assert.deepEqual(parseDiffSpec({ diff: 'HEAD~1..HEAD' }), { mode: 'range', range: 'HEAD~1..HEAD' });
  assert.deepEqual(parseDiffSpec({ diffFile: '/tmp/x.diff' }), { mode: 'file', file: '/tmp/x.diff' });
  assert.deepEqual(parseDiffSpec({ diff: '-' }), { mode: 'stdin' });
});

test('非法组合与 flag 形态取值一律抛错', () => {
  assert.throws(() => parseDiffSpec({ staged: true, diff: 'HEAD' }), /不能与/u);
  assert.throws(() => parseDiffSpec({ diffFile: 'a.diff', diff: 'HEAD' }), /不能与/u);
  assert.throws(() => parseDiffSpec({ diff: '--cached' }), /非法/u);
  assert.throws(() => parseDiffSpec({ diff: 'HEAD --output=x' }), /非法/u);
});

test('git 参数：审计开关常在，range 置尾，file/stdin 空参数', () => {
  assert.deepEqual(buildGitDiffArgs({ mode: 'head' }), ['diff', '--no-ext-diff', '--no-textconv', 'HEAD']);
  assert.deepEqual(buildGitDiffArgs({ mode: 'worktree' }), ['diff', '--no-ext-diff', '--no-textconv']);
  assert.deepEqual(buildGitDiffArgs({ mode: 'staged' }), ['diff', '--cached', '--no-ext-diff', '--no-textconv']);
  assert.deepEqual(buildGitDiffArgs({ mode: 'range', range: 'main..HEAD' }), ['diff', '--no-ext-diff', '--no-textconv', 'main..HEAD']);
  assert.deepEqual(buildGitDiffArgs({ mode: 'file', file: 'x.diff' }), []);
  assert.deepEqual(buildGitDiffArgs({ mode: 'stdin' }), []);
});

test('file 模式读磁盘（路径含空格）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal ref '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a diff.txt');
  writeFileSync(file, 'diff --git a/x b/x\n', 'utf8');
  assert.equal(readDiffText({ mode: 'file', file }), 'diff --git a/x b/x\n');
});

test('stdin 模式用注入正文，不碰 fd 0', () => {
  assert.equal(readDiffText({ mode: 'stdin' }, { stdin: '+injected\n' }), '+injected\n');
});

test('readGitDiff 在真实仓库取工作区 diff', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-git-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  };
  git('init');
  git('config', 'user.email', 'seal@example.com');
  git('config', 'user.name', 'seal');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.txt'), 'before\n', 'utf8');
  git('add', '.');
  git('commit', '-m', 'init');
  writeFileSync(join(dir, 'src', 'a.txt'), 'after\n', 'utf8');

  const text = readGitDiff({ mode: 'worktree' }, { cwd: dir });
  assert.match(text, /diff --git a\/src\/a\.txt b\/src\/a\.txt/u);
  assert.match(text, /\+after/u);
  assert.match(text, /-before/u);
});

test('head 模式空仓兜底：无 HEAD 时退化为暂存 + 工作区', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  };
  git('init');
  writeFileSync(join(dir, 'b.txt'), 'z\n', 'utf8');
  writeFileSync(join(dir, 'c.txt'), 'w\n', 'utf8');
  git('add', 'b.txt', 'c.txt');
  writeFileSync(join(dir, 'c.txt'), 'w2\n', 'utf8');

  const text = readGitDiff({ mode: 'head' }, { cwd: dir });
  assert.match(text, /b\.txt/u); // 暂存段
  assert.match(text, /\+w2/u); // 工作区段
});

test('git 失败不吞：非仓库目录抛错', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-nogit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => readGitDiff({ mode: 'staged' }, { cwd: dir }), /读取 git diff 失败/u);
});

/** 建一个已提交的空仓，返回 git 执行器（未跟踪文件由各用例自行铺） */
function initRepo(dir: string): (...args: string[]) => void {
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  };
  git('init');
  git('config', 'user.email', 'seal@example.com');
  git('config', 'user.name', 'seal');
  writeFileSync(join(dir, 'README.md'), 'ok\n', 'utf8');
  git('add', '.');
  git('commit', '-m', 'init');
  return git;
}

test('未跟踪文件进 diff：worktree/head 都能看见刚写出的新文件', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-untracked-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'config', 'prod.env'), 'K=1\nJ=2\n', 'utf8');

  for (const mode of ['worktree', 'head'] as const) {
    const text = readGitDiff({ mode }, { cwd: dir });
    assert.match(text, /diff --git a\/config\/prod\.env b\/config\/prod\.env/u);
    assert.match(text, /new file mode 100644/u);
    assert.match(text, /@@ -0,0 \+1,2 @@/u);
    assert.match(text, /^\+K=1$/mu);
    const parsed = parseDiff(text);
    const file = parsed.files.find((f) => f.newPath === 'config/prod.env');
    assert.ok(file, `${mode}: 未跟踪文件应出现在解析结果里`);
    assert.equal(file.status, 'added');
    assert.equal(file.hunks[0]?.lines.filter((l) => l.kind === 'add').length, 2);
  }
});

test('未跟踪文件：.gitignore 命中的不入 diff（不拖进 node_modules）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-ignored-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'pkg', 'package.json'), '{"a":1}\n', 'utf8');
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n', 'utf8');
  writeFileSync(join(dir, 'app.env'), 'SECRET=1\n', 'utf8');

  const text = readGitDiff({ mode: 'head' }, { cwd: dir });
  assert.doesNotMatch(text, /a\/node_modules\//u); // 被忽略的目录不得被拖进来
  assert.match(text, /diff --git a\/app\.env b\/app\.env/u);
});

test('B3 阻断1：未跟踪文件读不到内容（chmod 000）→ 记入 unreadable，不得静默跳过', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-unreadable-'));
  t.after(() => { try { chmodSync(join(dir, 'secrets.pem'), 0o644); } catch { /* 已消失 */ } rmSync(dir, { recursive: true, force: true }); });
  initRepo(dir);
  writeFileSync(join(dir, 'secrets.pem'), 'AWS_KEY=AKIAIOSFODNN7EXAMPLE\n', 'utf8');
  chmodSync(join(dir, 'secrets.pem'), 0o000);

  const unreadable: string[] = [];
  const text = readDiffText({ mode: 'head' }, { cwd: dir, unreadable });
  assert.deepEqual(unreadable, ['secrets.pem'], '读不到内容的路径必须点名交出，不得当「没这个文件」');
  assert.doesNotMatch(text, /secrets\.pem/u, '没读到字节就不得伪造 diff 段');
});

test('B3 阻断1：未跟踪目录不可读 → 整个目录记入 unreadable，不得静默消失', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-unreadable-dir-'));
  t.after(() => { try { chmodSync(join(dir, 'vault'), 0o755); } catch { /* 已消失 */ } rmSync(dir, { recursive: true, force: true }); });
  initRepo(dir);
  mkdirSync(join(dir, 'vault'), { recursive: true });
  writeFileSync(join(dir, 'vault', 'secrets.pem'), 'AWS_KEY=AKIAIOSFODNN7EXAMPLE\n', 'utf8');
  chmodSync(join(dir, 'vault'), 0o000);

  const unreadable: string[] = [];
  readDiffText({ mode: 'head' }, { cwd: dir, unreadable });
  assert.deepEqual(unreadable, ['vault'], 'git 扫不进去的目录必须点名交出');
});

test('B3 阻断1 对照：可读时 unreadable 为空且内容照常进 diff', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-readable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  writeFileSync(join(dir, 'secrets.pem'), 'AWS_KEY=AKIAIOSFODNN7EXAMPLE\n', 'utf8');

  const unreadable: string[] = [];
  const text = readDiffText({ mode: 'head' }, { cwd: dir, unreadable });
  assert.deepEqual(unreadable, []);
  assert.match(text, /^\+AWS_KEY=AKIAIOSFODNN7EXAMPLE$/mu);
});

test('未跟踪文件：二进制件只出 Binary files 头，不读内容', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-bin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x41, 0x00, 0x42, 0x0a]));

  const text = readGitDiff({ mode: 'worktree' }, { cwd: dir });
  assert.match(text, /Binary files a\/blob\.bin and b\/blob\.bin differ/u);
  assert.doesNotMatch(text, /^\+/mu);
  const file = parseDiff(text).files.find((f) => f.newPath === 'blob.bin');
  assert.ok(file);
  assert.equal(file.binary, true);
  assert.equal(file.hunks.length, 0);
});

test('C-05 parseDiffSpec 空串 --diff 抛错，缺省 diff 仍 head', () => {
  assert.throws(() => parseDiffSpec({ diff: '' }), /不能为空/u);
  assert.throws(() => parseDiffSpec({ diff: '', staged: true }), /不能为空|不能同时/u);
  assert.deepEqual(parseDiffSpec({}), { mode: 'head' });
});

test('C-02 未跟踪软链只读链接目标串：目录软链不报错、悬空软链不 unreadable、不泄外部目标内容', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-sym-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  mkdirSync(join(dir, 'adir'));
  writeFileSync(join(dir, 'outside-secret.txt'), 'AKIAIOSFODNN7EXAMPLE\n');
  const outDir = mkdtempSync(join(tmpdir(), 'seal-out-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  writeFileSync(join(outDir, 'external.txt'), 'AKIAIOSFODNN7EXAMPLE\n');
  symlinkSync('adir', join(dir, 'link-to-dir'));
  symlinkSync(join(outDir, 'external.txt'), join(dir, 'link-ext'));
  symlinkSync('missing-target', join(dir, 'link-dangling'));
  const unreadable: string[] = [];
  const text = readUntrackedDiff(dir, unreadable, ['outside-secret.txt']);
  assert.deepEqual(unreadable, [], '目录/悬空软链均不得误报 unreadable');
  assert.ok(text.includes('+adir') && text.includes('+missing-target'), '软链 diff 正文应为链接目标路径串');
  assert.ok(!text.includes('AKIAIOSFODNN7EXAMPLE'), '不得读取软链指向的仓外文件内容');
});
