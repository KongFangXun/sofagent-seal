// test/anchors/repo-hash.test.ts — 仓库指纹：确定性 / 变更即变 / git 与目录两种模式 / 排除声明
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoHash } from '../../dist/anchors/repo-hash.js';

const tmp = (t: test.TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-repo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('目录模式：同内容同指纹，改一字节即变', (t) => {
  const dir = tmp(t);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'b.txt'), 'b\n');

  const first = repoHash(dir);
  const second = repoHash(dir);
  assert.equal(first.hash, second.hash);
  assert.equal(first.kind, 'dir');
  assert.equal(first.files, 2);
  assert.equal(first.hash.length, 32);

  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
  const changed = repoHash(dir);
  assert.notEqual(changed.hash, first.hash);
  assert.equal(changed.files, 2);
});

test('exclude 声明生效', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'keep.txt'), 'k\n');
  writeFileSync(join(dir, 'drop.txt'), 'd\n');
  const r = repoHash(dir, { exclude: ['drop.txt'] });
  assert.equal(r.files, 1);
});

test('git 仓走 git 清单（含未跟踪未忽略文件）', (t) => {
  const dir = tmp(t);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir });
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  writeFileSync(join(dir, 'new.txt'), 'n\n');

  const r = repoHash(dir);
  assert.equal(r.kind, 'git');
  assert.equal(r.files, 2);
  assert.equal(repoHash(dir).hash, r.hash);
});

test('账本目录不进指纹', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  mkdirSync(join(dir, '.seal'));
  const before = repoHash(dir);
  writeFileSync(join(dir, '.seal', 'trail.jsonl'), '{"x":1}\n');
  assert.equal(repoHash(dir).hash, before.hash);
});
