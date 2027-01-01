// test/anchors/dist-hash.test.ts — 发行包指纹：白名单取件 / 确定性 / 变更即变
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distHash } from '../../dist/anchors/dist-hash.js';

const tmp = (t: test.TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** 按 package.json files 白名单造一个最小发行包 / minimal package on disk */
function pkg(t: test.TestContext): string {
  const root = tmp(t);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', files: ['dist', 'README.md'] }));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', 'a.js'), 'a');
  writeFileSync(join(root, 'README.md'), '#');
  writeFileSync(join(root, 'test-secret.js'), 'should-not-count');
  return root;
}

test('只按 files 白名单取件', (t) => {
  const root = pkg(t);
  const r = distHash(root);
  assert.equal(r.files, 2);
  assert.equal(r.bytes, 2);
  assert.equal(r.hash.length, 32);
  assert.deepEqual(distHash(root), r);
});

test('改一个字节即变', (t) => {
  const root = pkg(t);
  const before = distHash(root);
  writeFileSync(join(root, 'dist', 'a.js'), 'ab');
  const after = distHash(root);
  assert.notEqual(after.hash, before.hash);
  assert.equal(after.bytes, before.bytes + 1);
});

test('显式 files 覆盖白名单', (t) => {
  const root = pkg(t);
  const r = distHash(root, ['README.md']);
  assert.equal(r.files, 1);
  assert.equal(r.bytes, 1);
});
