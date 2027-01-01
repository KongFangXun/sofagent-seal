// SL-07 账本与锁文件本身不进未跟踪 diff——否则记录面 A2 命中自身留痕的密钥形态串，账本永久拦死；`.seal/` 下其余文件必审（整目录排除 = SEAL-R2-01 盲区）
// the ledger and its lock stay out of the untracked diff (self-lock prevention); every other file under .seal/ is audited
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { LEDGER_REL, isLedgerRelPath, ledgerRelPaths } from '../../dist/trail/audit-history.js';
import { readUntrackedDiff } from '../../dist/base/diff-ref.js';

test('SL-07 账本与锁文件不进未跟踪 diff；.seal/ 下其余文件必审', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-sl07-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    // 屏蔽宿主全局 ignore（本机 ~/.gitignore_global 忽略 .env 会让 .seal/.env 根本不进 ls-files，测的就不是 seal 的排除集了）
    execFileSync('git', ['-C', dir, 'config', 'core.excludesFile', '/dev/null']);
    const ledger = join(dir, LEDGER_REL);
    mkdirSync(dirname(ledger));
    writeFileSync(ledger, '{"v":1,"text":"AKIAIOSFODNN7EXAMPLE 记录样例"}\n');
    writeFileSync(`${ledger}.lock`, '{"pid":1}\n');
    writeFileSync(join(dirname(ledger), '.env'), 'AWS_SECRET_ACCESS_KEY=AKIAIOSFODNN7EXAMPLE\n');
    writeFileSync(join(dir, 'normal.txt'), 'hello\n');
    const diff = readUntrackedDiff(dir, [], ledgerRelPaths());
    for (const rel of ledgerRelPaths()) assert.ok(!diff.includes(rel), `${rel} 泄入未跟踪段：${diff}`);
    assert.ok(diff.includes('.seal/.env'), `.seal/.env 被整目录排除（SEAL-R2-01 盲区）：${diff}`);
    assert.ok(diff.includes('normal.txt'), `正常未跟踪文件缺失：${diff}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SL-07 跨目录：子目录写出的账本/锁回仓根 check 同样排除，不自审自锁', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-sl07-nested-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'core.excludesFile', '/dev/null']);
    mkdirSync(join(dir, 'sub', '.seal'), { recursive: true });
    writeFileSync(join(dir, 'sub', '.seal', 'trail.jsonl'), '{"v":1,"text":"AKIAIOSFODNN7EXAMPLE 记录样例"}\n');
    writeFileSync(join(dir, 'sub', '.seal', 'trail.jsonl.lock'), '{"pid":1}\n');
    writeFileSync(join(dir, 'sub', '.seal', '.env'), 'AWS_SECRET_ACCESS_KEY=AKIAIOSFODNN7EXAMPLE\n');
    writeFileSync(join(dir, 'normal.txt'), 'hello\n');
    const diff = readUntrackedDiff(dir, [], [], isLedgerRelPath);
    assert.ok(!diff.includes('sub/.seal/trail.jsonl'), '子目录账本泄入未跟踪段：' + diff);
    assert.ok(!diff.includes('sub/.seal/trail.jsonl.lock'), '子目录锁文件泄入未跟踪段：' + diff);
    assert.ok(diff.includes('sub/.seal/.env'), '子目录 .seal 下非账本件被整目录排除：' + diff);
    assert.ok(diff.includes('normal.txt'), '正常未跟踪文件缺失：' + diff);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
