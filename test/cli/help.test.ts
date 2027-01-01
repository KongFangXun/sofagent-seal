// test/cli/help.test.ts — 子命令 usage：五命令 --help rc=0 且旗标一览与 ArgSpec 注册集一致（件 13）
// 旗标清单不手写：从 dist 导入各命令的 SPEC，谁加旗不更新 help，这里先红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seal, tmpDir } from './harness.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 五命令的注册表 / the five ArgSpec tables */
const SPECS: Record<string, { bool?: string[]; value?: string[]; multi?: string[] }> = {
  check: (await import('../../dist/cli/cmd-check.js')).CHECK_SPEC,
  trail: (await import('../../dist/cli/cmd-trail.js')).TRAIL_SPEC,
  analyze: (await import('../../dist/cli/cmd-analyze.js')).ANALYZE_SPEC,
  doctor: (await import('../../dist/cli/cmd-doctor.js')).DOCTOR_SPEC,
  record: (await import('../../dist/cli/cmd-record.js')).RECORD_SPEC,
};

/** 从 help 文本里抓展示出来的旗 / flags actually shown in help output */
const shown = (out: string): Set<string> => {
  const s = new Set<string>();
  for (const m of out.matchAll(/^ {2}--([a-z][a-z-]*)/gmu)) s.add(m[1] as string);
  return s;
};

for (const [cmd, spec] of Object.entries(SPECS)) {
  test(`件13 ${cmd} --help：rc=0 且列出全部注册旗`, (t) => {
    const dir = tmpDir(t);
    const r = seal([cmd, '--help'], { cwd: dir });
    assert.equal(r.rc, 0);
    assert.match(r.stdout, /用法 \/ Usage:/u);
    const declared = [...(spec.bool ?? []), ...(spec.value ?? []), ...(spec.multi ?? [])];
    const listed = shown(r.stdout);
    const missing = declared.filter((f) => !listed.has(f));
    const extra = [...listed].filter((f) => !declared.includes(f));
    assert.deepEqual(missing, [], `${cmd} help 漏列：${missing.join(',')}`);
    assert.deepEqual(extra, [], `${cmd} help 多列：${extra.join(',')}`);
  });
}

test('件13 旗标按类型分组：multi 与 value 标题区分累积语义', (t) => {
  const dir = tmpDir(t);
  const r = seal(['check', '--help'], { cwd: dir });
  assert.match(r.stdout, /多值 \/ multi（可重复累积）/u);
  assert.match(r.stdout, /取值 \/ value（普通单值）/u);
  assert.match(r.stdout, /单值 \/ once（重复给出报错）/u);
  // 工具面事实单值取末值：这条语义写进 help，避免宿主以为 --tool 能喂多个
  assert.match(r.stdout, /--tool .*取末值/u);
});

test('件13 --version 出包版本', () => {
  const r = seal(['--version'], { cwd: REPO });
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string };
  assert.equal(r.rc, 0);
  assert.equal(r.stdout.trim(), pkg.version);
});

test('件13 未知旗仍按原口径报错（help 不得把错误吞掉）', (t) => {
  const dir = tmpDir(t);
  const r = seal(['check', '--nope'], { cwd: dir });
  assert.equal(r.rc, 1);
  assert.match(r.stderr, /未知旗/u);
});

test('件13 help 不得短路真实执行：混着别的旗标即按未知旗 rc=1', (t) => {
  const dir = tmpDir(t);
  // 回归 S3-Q3：`check --staged --help` 曾 rc=0（help 短路在审计之前），宿主误传 --help 会静默跳过审计
  for (const argv of [['check', '--staged', '--help'], ['check', '--help', '--nope'], ['trail', '--json', '-h']]) {
    const r = seal(argv, { cwd: dir });
    assert.equal(r.rc, 1, `${argv.join(' ')} 必须 rc=1`);
    assert.match(r.stderr, /未知旗|help/u);
  }
  // 纯 help 仍然 rc=0
  assert.equal(seal(['check', '--help'], { cwd: dir }).rc, 0);
});

test('件13 --help 带值单独出现按真处理 rc=0；混旗改报「只能单独使用」', (t) => {
  const dir = tmpDir(t);
  // 带值形态 `--help=1` 单独出现 = 用户要 help，不该报未知旗
  const solo = seal(['check', '--help=1'], { cwd: dir });
  assert.equal(solo.rc, 0);
  assert.match(solo.stdout, /^用法 \/ Usage: seal check/u);
  // 混旗仍 fail-closed rc=1，但文案指向用法错误而非未知旗
  const mixed = seal(['check', '--json', '--help'], { cwd: dir });
  assert.equal(mixed.rc, 1);
  assert.match(mixed.stderr, /只能单独使用/u);
  assert.doesNotMatch(mixed.stderr, /未知旗/u);
});
