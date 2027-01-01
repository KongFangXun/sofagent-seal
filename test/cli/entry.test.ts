// test/cli/entry.test.ts — 入口分发：软链调用（npm bin 形态）/ 未知命令 rc=1 / help rc=0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, seal, tmpDir } from './harness.ts';

test('经软链调用仍能执行（npm bin 是软链）', (t) => {
  const link = join(tmpDir(t), 'seal');
  symlinkSync(CLI, link);
  const r = spawnSync(link, ['nope'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr ?? '', /未知命令：nope/u);
});

test('未知命令 rc=1；help rc=0', (t) => {
  const dir = tmpDir(t);
  const bad = seal(['wat'], { cwd: dir });
  assert.equal(bad.rc, 1);
  assert.match(bad.stderr, /用法/u);
  const help = seal(['help'], { cwd: dir });
  assert.equal(help.rc, 0);
  assert.match(help.stdout, /check/u);
});
