// test/base/diff-parser.test.ts — 每种 diff 形态一条：新增/删除/改名/二进制/无末尾换行/含空格与转义路径
import test from 'node:test';
import assert from 'node:assert/strict';
import { addedLines, changedPaths, parseDiff, removedLines } from '../../src/base/diff-parser.ts';

const L = (...rows: string[]): string => rows.join('\n');

test('新增文件：oldPath 为 null、行号挂新侧', () => {
  const diff = parseDiff(L(
    'diff --git a/notes/new.txt b/notes/new.txt',
    'new file mode 100644',
    'index 0000000..e69de29',
    '--- /dev/null',
    '+++ b/notes/new.txt',
    '@@ -0,0 +1,2 @@',
    '+hello',
    '+world',
  ));
  assert.equal(diff.files.length, 1);
  const f = diff.files[0]!;
  assert.equal(f.status, 'added');
  assert.equal(f.oldPath, null);
  assert.equal(f.newPath, 'notes/new.txt');
  assert.equal(f.binary, false);
  assert.deepEqual(addedLines(f), [{ no: 1, text: 'hello' }, { no: 2, text: 'world' }]);
  assert.deepEqual(removedLines(f), []);
  assert.deepEqual(changedPaths(diff), ['notes/new.txt']);
});

test('删除文件：newPath 为 null、行号挂旧侧', () => {
  const diff = parseDiff(L(
    'diff --git a/legacy.txt b/legacy.txt',
    'deleted file mode 100644',
    'index e69de29..0000000',
    '--- a/legacy.txt',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-old',
    '-gone',
  ));
  const f = diff.files[0]!;
  assert.equal(f.status, 'deleted');
  assert.equal(f.newPath, null);
  assert.deepEqual(removedLines(f), [{ no: 1, text: 'old' }, { no: 2, text: 'gone' }]);
  assert.deepEqual(changedPaths(diff), ['legacy.txt']);
});

test('改名 + 引用路径：old/new 双路径都计入 changedPaths', () => {
  const diff = parseDiff(L(
    'diff --git "a/old name.txt" "b/new name.txt"',
    'similarity index 80%',
    'rename from "old name.txt"',
    'rename to "new name.txt"',
    '--- "a/old name.txt"',
    '+++ "b/new name.txt"',
    '@@ -1 +1 @@',
    '-a',
    '+b',
  ));
  const f = diff.files[0]!;
  assert.equal(f.status, 'renamed');
  assert.equal(f.oldPath, 'old name.txt');
  assert.equal(f.newPath, 'new name.txt');
  assert.deepEqual(changedPaths(diff), ['new name.txt', 'old name.txt']);
});

test('未引用含空格路径：按 a/ 与 b/ 同尾定位分割点', () => {
  const diff = parseDiff(L(
    'diff --git a/plain name.txt b/plain name.txt',
    '--- a/plain name.txt',
    '+++ b/plain name.txt',
    '@@ -1 +1 @@',
    '-x',
    '+y',
  ));
  const f = diff.files[0]!;
  assert.equal(f.oldPath, 'plain name.txt');
  assert.equal(f.newPath, 'plain name.txt');
  assert.equal(f.status, 'modified');
});

test('八进制转义路径按字节还原为 UTF-8', () => {
  const diff = parseDiff(L(
    'diff --git "a/\\344\\270\\255.txt" "b/\\344\\270\\255.txt"',
    '--- "a/\\344\\270\\255.txt"',
    '+++ "b/\\344\\270\\255.txt"',
    '@@ -1 +1 @@',
    '-1',
    '+2',
  ));
  assert.equal(diff.files[0]!.newPath, '中.txt');
});

test('二进制文件：binary 置位且无 hunk', () => {
  const diff = parseDiff(L(
    'diff --git a/logo.png b/logo.png',
    'index 1111111..2222222 100644',
    'Binary files a/logo.png and b/logo.png differ',
  ));
  const f = diff.files[0]!;
  assert.equal(f.binary, true);
  assert.equal(f.hunks.length, 0);
  assert.equal(f.status, 'modified');
});

test('无末尾换行标记不占行号、不入 add/del', () => {
  const diff = parseDiff(L(
    'diff --git a/a.txt b/a.txt',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1 +1 @@',
    '-a',
    '\\ No newline at end of file',
    '+b',
  ));
  const h = diff.files[0]!.hunks[0]!;
  assert.deepEqual(h.lines.map((l) => l.kind), ['del', 'add']);
  assert.equal(h.lines[1]!.newNo, 1);
  assert.equal(h.lines[0]!.oldNo, 1);
});

test('多块行号推进：ctx 双侧递增、add 只走新侧、del 只走旧侧', () => {
  const diff = parseDiff(L(
    'diff --git a/s.ts b/s.ts',
    '--- a/s.ts',
    '+++ b/s.ts',
    '@@ -10,3 +10,4 @@ function foo()',
    ' ctx1',
    '-old',
    '+new',
    '+extra',
    ' ctx2',
  ));
  const h = diff.files[0]!.hunks[0]!;
  assert.equal(h.header, '@@ -10,3 +10,4 @@ function foo()');
  assert.deepEqual(h.lines.map((l) => [l.kind, l.oldNo, l.newNo]), [
    ['ctx', 10, 10],
    ['del', 11, null],
    ['add', null, 11],
    ['add', null, 12],
    ['ctx', 12, 13],
  ]);
});

test('不识别行不抛：跳过并保留 raw', () => {
  const raw = L('garbage before', 'diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-a', '+b');
  const diff = parseDiff(raw);
  assert.equal(diff.raw, raw);
  assert.equal(diff.files.length, 1);
  assert.deepEqual(addedLines(diff.files[0]!), [{ no: 1, text: 'b' }]);
});
