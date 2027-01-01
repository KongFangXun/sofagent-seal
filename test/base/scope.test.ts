// test/base/scope.test.ts — 通配（`**` / `?` / 取反）、exclude 优先、任务边界
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileGlob, inScope, normalizePath, taskOf } from '../../src/base/scope.ts';

const scope = { include: ['src/**/*.ts', '!src/**/*.test.ts'], exclude: ['src/vendor/**'] };

test('`**` 跨任意层，`*` 不跨斜杠', () => {
  assert.equal(inScope(scope, 'src/a.ts'), true);
  assert.equal(inScope(scope, 'src/deep/nest/b.ts'), true);
  assert.equal(inScope({ include: ['src/*.ts'], exclude: [] }, 'src/deep/b.ts'), false);
  assert.equal(inScope({ include: ['src/*.ts'], exclude: [] }, 'src/b.ts'), true);
});

test('取反通配：是补集语义，命中即排除', () => {
  assert.equal(compileGlob('!*.md').test('a.ts'), true);
  assert.equal(compileGlob('!*.md').test('a.md'), false);
  assert.equal(inScope(scope, 'src/a.test.ts'), false);
});

test('exclude 优先于 include', () => {
  assert.equal(inScope({ include: ['src/**'], exclude: ['src/vendor/**'] }, 'src/vendor/lib.ts'), false);
  assert.equal(inScope({ include: [], exclude: ['src/vendor/**'] }, 'src/vendor/lib.ts'), false);
});

test('include 为空 = 全含', () => {
  assert.equal(inScope({ include: [], exclude: [] }, 'anything/at/all.txt'), true);
});

test('`?` 只吃单字符且不跨斜杠', () => {
  assert.equal(compileGlob('a?c.ts').test('abc.ts'), true);
  assert.equal(compileGlob('a?c.ts').test('a/c.ts'), false);
});

test('任务边界：重叠时取最具体的边界', () => {
  const s = {
    include: [],
    exclude: [],
    tasks: [
      { id: 'T-wide', paths: ['src/**'] },
      { id: 'T-narrow', paths: ['src/feature/**'] },
      { id: 'T-doc', paths: ['docs/**'] },
    ],
  };
  assert.equal(taskOf(s, 'src/feature/x.ts'), 'T-narrow');
  assert.equal(taskOf(s, 'src/other.ts'), 'T-wide');
  assert.equal(taskOf(s, 'docs/readme.md'), 'T-doc');
  assert.equal(taskOf(s, 'outside.txt'), null);
  assert.equal(taskOf({ include: [], exclude: [] }, 'src/a.ts'), null);
});

test('路径归一：反斜杠、前导 ./、折叠 //、尾斜杠', () => {
  assert.equal(normalizePath('.\\src\\\\a.ts'), 'src/a.ts');
  assert.equal(normalizePath('././src//a.ts'), 'src/a.ts');
  assert.equal(normalizePath('src/dir/'), 'src/dir');
  assert.equal(normalizePath('src/a.ts'), 'src/a.ts');
});
