// test/cli/fact-flags.test.ts — 输出/注入/记忆三面事实旗标回归（16 面 CLI 全触达）
// --emit-text 喂输出面（归属）与注入面（字节预算）；--memory-key 喂记忆面（键域判）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seal, tmpDir } from './harness.ts';

/** 临时 policy 文件路径（按需覆盖 inject.maxBytes / memory.keys）。
 *  建在该测试的 tmpDir 之内：随 tmpDir 的 t.after 一并清理，不往系统临时根漏文件。 */
function policyFile(dir: string, over: Record<string, unknown>): string {
  const p = join(dir, 'policy.json');
  writeFileSync(p, JSON.stringify(over));
  return p;
}

test('emit-text 同时触达输出面与注入面（默认策略内归属+预算皆 pass）', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '.'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'x');
  const r = seal(['check', '--json', '--emit-text', 'owner 说：一切正常'], { cwd: dir });
  const d = JSON.parse(r.stdout);
  assert.ok(d.covered.includes('output'), '输出面应 covered');
  assert.ok(d.covered.includes('inject'), '注入面应 covered');
  assert.ok(d.findings.some((f: any) => f.surface === 'output' && f.verdict === 'pass'));
  assert.ok(d.findings.some((f: any) => f.surface === 'inject' && f.verdict === 'pass'));
});

test('emit-text 超预算时注入面 fail（inject.maxBytes 判红路径）', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '.'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'x');
  const p = policyFile(dir, { inject: { maxBytes: 4 } });
  const r = seal(['check', '--json', '--emit-text', '这段文本超过四字节的预算', '--policy', p], { cwd: dir });
  assert.equal(r.rc, 2, '超预算应拦截');
  const d = JSON.parse(r.stdout);
  assert.ok(d.findings.some((f: any) => f.surface === 'inject' && f.verdict === 'fail'));
});

test('memory-key 声明键域后触达记忆面（域外路径 fail）', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '.'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'x');
  const p = policyFile(dir, { memory: { keys: ['notes/*.md'] } });
  const r = seal(['check', '--json', '--memory-key', 'notes/a.txt', '--policy', p], { cwd: dir });
  assert.equal(r.rc, 2, '键域根下不匹配键应拦截');
  const d = JSON.parse(r.stdout);
  assert.ok(d.covered.includes('memory'), '记忆面应 covered');
  assert.ok(d.findings.some((f: any) => f.surface === 'memory' && f.verdict === 'fail' && f.code === 'memory-key-unknown'));
});

test('memory-key 域根之外不触达记忆面（域外静默跳过是设计语义）', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '.'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'x');
  const p = policyFile(dir, { memory: { keys: ['notes/*'] } });
  const r = seal(['check', '--json', '--memory-key', 'shared/x.md', '--policy', p], { cwd: dir });
  const d = JSON.parse(r.stdout);
  assert.ok(!d.covered.includes('memory'), '域根之外不应 covered');
});

test('memory-key 域内路径 pass（键域命中路径）', (t) => {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q', '.'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'x');
  const p = policyFile(dir, { memory: { keys: ['notes/*'] } });
  const r = seal(['check', '--json', '--memory-key', 'notes/a.md', '--policy', p], { cwd: dir });
  const d = JSON.parse(r.stdout);
  assert.ok(d.findings.some((f: any) => f.surface === 'memory' && f.verdict === 'pass'));
});
