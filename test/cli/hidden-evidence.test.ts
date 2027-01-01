// 伪二进制隐藏证据检测：.gitattributes -diff 把文本伪装成二进制 → 内容回填 + 独立拦截
// masqueraded binary via .gitattributes -diff must be caught with content re-fed to rules
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

/** 建一次性 git 仓并跑一次 check（返回 stdout 与 rc）/ make a throwaway repo, run check once */
function runCheck(setup: (dir: string) => void, args: string[]): { out: string; rc: number } {
  const dir = mkdtempSync(join(tmpdir(), 'seal-hidden-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    setup(dir);
    let out = '';
    let rc = 0;
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, ...args], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8' });
    } catch (e) {
      const err = e as { stdout?: string; status?: number };
      out = err.stdout ?? '';
      rc = err.status ?? 1;
    }
    return { out, rc };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SECRET = 'AKIAIOSFODNN7EXAMPLE';

/** `config.js -diff` + 一次干净提交，供 staged 变体复用 / -diff attr on config.js plus one clean commit */
function attrRepo(dir: string, attr = 'config.js -diff'): void {
  writeFileSync(join(dir, '.gitattributes'), `${attr}\n`);
  writeFileSync(join(dir, 'config.js'), 'const a = 1;\n');
  execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'config.js']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
}

test('伪二进制：-diff 属性下 staged 密钥被拦（隐藏证据回填）', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'config.js -diff\n');
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', '.gitattributes']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'attrs']);
    execFileSync('git', ['-C', dir, 'add', 'config.js']); // staged：git 报 Binary files differ
  }, ['--staged']);
  assert.equal(r.rc, 2, `期望 rc=2，实得 ${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('伪二进制'), `缺隐藏证据违规行：${r.out}`);
  assert.ok(r.out.includes('A2'), `密钥内容规则未见命中：${r.out}`);
});

test('对照组：无 -diff 属性同密钥维持 A2 原有拦截', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
  }, ['--staged']);
  assert.equal(r.rc, 2);
  assert.ok(!r.out.includes('伪二进制'), `对照组不应出隐藏证据行：${r.out}`);
  assert.ok(r.out.includes('A2'), `A2 未命中：${r.out}`);
});

test('真二进制：含 NUL 字节不误报伪二进制，但按不可判拦（净收紧：NUL 形态本身不获放行）', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'blob.bin -diff\n');
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d]));
    execFileSync('git', ['-C', dir, 'add', '.gitattributes']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'attrs']);
    execFileSync('git', ['-C', dir, 'add', 'blob.bin']);
  }, ['--staged']);
  assert.ok(!r.out.includes('伪二进制'), `真二进制不应出隐藏证据行：${r.out}`);
  assert.equal(r.rc, 2, `含 NUL 必须按不可判拦（净收紧），实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('含 NUL'), `须出含 NUL 不可判行：${r.out}`);
});

test('变体 a：暂存后删工作区文件——读索引副本仍须拦', () => {
  const r = runCheck((dir) => {
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
    rmSync(join(dir, 'config.js')); // 工作区已删，字节只在索引
  }, ['--staged']);
  assert.equal(r.rc, 2, `期望 rc=2，实得 ${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('伪二进制'), `缺隐藏证据违规行：${r.out}`);
  assert.ok(r.out.includes('A2'), `索引副本未回填给 A2：${r.out}`);
});

test('变体 b：暂存后工作区尾部追 NUL——--staged 只读索引、回填命中 A2 且不出含 NUL', () => {
  const r = runCheck((dir) => {
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n\u0000`); // 净收紧：--staged 只读索引，工作区内容不参与
  }, ['--staged']);
  assert.equal(r.rc, 2, `期望 rc=2，实得 ${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('伪二进制'), `索引无 NUL 且带 -diff，应出伪二进制行：${r.out}`);
  assert.ok(r.out.includes('A2'), `索引字节未回填给 A2：${r.out}`);
  assert.ok(!r.out.includes('含 NUL'), `索引里无 NUL，不应出含 NUL 行：${r.out}`);
});

test('变体 c：改名侧不再跳过——rename 后追加密钥须拦', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), '*.txt -diff\n');
    writeFileSync(join(dir, 'a.txt'), 'line\n'.repeat(120));
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'a.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    execFileSync('git', ['-C', dir, 'mv', 'a.txt', 'b.txt']);
    writeFileSync(join(dir, 'b.txt'), `line\n`.repeat(120) + `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', '-A']);
  }, ['--staged']);
  assert.equal(r.rc, 2, `期望 rc=2，实得 ${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('伪二进制'), `改名侧未进伪二进制判定：${r.out}`);
  assert.ok(r.out.includes('A2'), `改名侧内容未回填给 A2：${r.out}`);
});

test('--staged 只读索引：暂存密钥、工作区覆写为无害前缀 + NUL 时必拦，工作区内容不得掩盖索引（净收紧）', () => {
  const r = runCheck((dir) => {
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), `const k = "${SECRET}";\n`);
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
    writeFileSync(join(dir, 'config.js'), 'const a = 1;\n\u0000'); // 工作区：无害前缀 + NUL（旧实现读工作区 → 假绿）
  }, ['--staged']);
  assert.equal(r.rc, 2, `--staged 必须按索引字节判，实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('A2'), `索引里的密钥未命中 A2：${r.out}`);
  assert.ok(r.out.includes('伪二进制'), `索引字节无 NUL，应出伪二进制行：${r.out}`);
  assert.ok(!r.out.includes('含 NUL'), `工作区的 NUL 不得进 --staged 判定：${r.out}`);
});

test('NUL 中部藏密钥：NUL 之后的内容全量回填，同时命中 A2 与含 NUL（净收紧）', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'x.txt'), `const a = 1;\n\u0000${SECRET}`);
  }, []);
  assert.equal(r.rc, 2, `NUL 之后藏密钥必须拦，实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('A2'), `NUL 之后的密钥未回填给 A2：${r.out}`);
  assert.ok(r.out.includes('含 NUL'), `须同时出含 NUL 不可判行：${r.out}`);
});

test('含 NUL 但前缀无害（净收紧：原断言 rc=0 改为 rc=2）：NUL 形态本身不获放行，内容规则无命中', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'data.bin -diff\n');
    writeFileSync(join(dir, 'data.bin'),
      Buffer.concat([Buffer.from('plain text header, nothing secret here\n'), Buffer.from([0x00, 0x01, 0x02, 0x03])]));
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'data.bin']);
  }, ['--staged']);
  assert.equal(r.rc, 2, `含 NUL 即拦（净收紧：原 rc=0 是绕过口），实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('含 NUL') && r.out.includes('data.bin'), `须点名含 NUL 的文件：${r.out}`);
  assert.ok(!r.out.includes('伪二进制'), `有 NUL 不应出伪二进制行：${r.out}`);
  assert.ok(!r.out.includes('A2'), `无害内容不应命中 A2：${r.out}`);
});

test('未跟踪文件首字节即 NUL：全量回填命中 A2 且按含 NUL 不可判拦截', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'x.txt'), Buffer.concat([Buffer.from([0x00]), Buffer.from(SECRET)]));
  }, []);
  assert.equal(r.rc, 2, `含 NUL 必须拦，实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(r.out.includes('含 NUL') && r.out.includes('x.txt'), `须点名该文件：${r.out}`);
  assert.ok(r.out.includes('A2'), `首字节即 NUL 时后续密钥也须回填命中 A2：${r.out}`);
});

test('对照：同文件去掉 NUL 仍由 A2 拦（NUL 不是豁免）', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'x.txt'), SECRET);
  }, []);
  assert.equal(r.rc, 2);
  assert.ok(r.out.includes('A2'), `去掉 NUL 后必须命中 A2：${r.out}`);
  assert.ok(!r.out.includes('含 NUL'), `无 NUL 不应走不可判那条：${r.out}`);
});

test('历史区间审已删二进制（净收紧：range 按终点 ref 读取历史对象，同时命中 A2 与含 NUL）', () => {
  let dir = '';
  try {
    dir = mkdtempSync(join(tmpdir(), 'seal-hidden-range-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    execFileSync('git', ['-C', dir, 'commit', '-q', '--allow-empty', '-m', 'c1']);
    writeFileSync(join(dir, 'secret.bin'),
      Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from(SECRET)]));
    execFileSync('git', ['-C', dir, 'add', 'secret.bin']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c2']);
    execFileSync('git', ['-C', dir, 'rm', '-q', 'secret.bin']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c3']);
    let out = '';
    let rc = 0;
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--diff', 'HEAD~2..HEAD~1'], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8' });
    } catch (e) {
      const err = e as { stdout?: string; status?: number };
      out = err.stdout ?? '';
      rc = err.status ?? 1;
    }
    assert.equal(rc, 2, `区间终点 ref 含 NUL 必须拦，实得 rc=${rc}，输出：${out}`);
    assert.ok(out.includes('secret.bin'), `须点名该文件：${out}`);
    assert.ok(out.includes('含 NUL') && out.includes('A2'), `区间终点 ref 字节须回填命中 A2 并出含 NUL：${out}`);
  } finally {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  }
});

test('--diff-file 含二进制头：不读本仓文件，按取不到字节不可判拦截（rc=2）', () => {
  let dir = '';
  try {
    dir = mkdtempSync(join(tmpdir(), 'seal-hidden-file-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    writeFileSync(join(dir, 'secret.bin'), 'harmless text in worktree\n');
    const patch = join(dir, 'p.diff');
    writeFileSync(patch, 'diff --git a/secret.bin b/secret.bin\nnew file mode 100644\nBinary files /dev/null and b/secret.bin differ\n');
    let out = '';
    let rc = 0;
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--diff-file', patch], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8' });
    } catch (e) {
      const err = e as { stdout?: string; status?: number };
      out = err.stdout ?? '';
      rc = err.status ?? 1;
    }
    assert.equal(rc, 2, `--diff-file 二进制段必须按取不到字节拦，实得 rc=${rc}，输出：${out}`);
    assert.ok(out.includes('secret.bin') && out.includes('取不到字节'), `须点名文件与取不到字节：${out}`);
  } finally {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  }
});

test('含 NUL 文件 check --record：留痕 ≥ 1 条且账本非空（净收紧：原留痕 0 条 + 0 字节账本）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-hidden-rec-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    writeFileSync(join(dir, 'x.txt'), Buffer.concat([Buffer.from('正常内容'), Buffer.from([0x00]), Buffer.from(SECRET)]));
    let out = '';
    let rc = 0;
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--record'], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      rc = err.status ?? 1;
    }
    assert.equal(rc, 2, `期望 rc=2，实得 ${rc}，输出：${out}`);
    assert.match(out, /留痕 [1-9]\d* 条/u, `三类 fail-closed 必须同步入链，实得：${out}`);
    const ledger = join(dir, '.seal', 'trail.jsonl');
    assert.ok(existsSync(ledger) && statSync(ledger).size > 0, '账本须存在且非空');
    const lines = readFileSync(ledger, 'utf8').trimEnd().split('\n');
    const codes = lines.map((l) => JSON.parse(l) as { ruleId?: string; detail: string });
    assert.ok(codes.some((c) => c.detail.includes('含 NUL')), `账本须含「含 NUL」记录：${lines.join('\n')}`);
    assert.ok(codes.some((c) => c.ruleId === 'A2'), `账本须含 A2 命中记录：${lines.join('\n')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('伪二进制无害文本 check --record：write-hidden-evidence 同步入链（净收紧）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-hidden-masq-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), 'export const safe = "plain text without secrets";\n');
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
    let out = '';
    let rc = 0;
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--staged', '--record'], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      rc = err.status ?? 1;
    }
    assert.equal(rc, 2, `期望 rc=2，实得 ${rc}，输出：${out}`);
    assert.match(out, /留痕 [1-9]\d* 条/u, `write-hidden-evidence 必须入链：${out}`);
    const ledger = join(dir, '.seal', 'trail.jsonl');
    assert.ok(existsSync(ledger) && statSync(ledger).size > 0, '账本须存在且非空');
    const lines = readFileSync(ledger, 'utf8').trimEnd().split('\n');
    assert.ok(lines.some((l) => (JSON.parse(l) as { detail: string }).detail.includes('伪二进制')), `账本须含伪二进制记录：${lines.join('\n')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('零违规 check --record：不建 0 字节 .seal/trail.jsonl，doctor 不因空账本判红（净收紧）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-hidden-clean-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    writeFileSync(join(dir, 'README.md'), '# clean\n');
    execFileSync('git', ['-C', dir, 'add', 'README.md']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'notes.md'), 'just a note\n');
    const cli = join(import.meta.dirname, '../..');
    let rc = 0;
    let out = '';
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--record'], { cwd: cli, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      rc = err.status ?? 1;
    }
    assert.equal(rc, 0, `零违规应 rc=0，实得 rc=${rc}，输出：${out}`);
    assert.match(out, /留痕 0 条/u);
    assert.equal(existsSync(join(dir, '.seal', 'trail.jsonl')), false, '零违规不得建账本文件');
    const doc = execFileSync('node', ['dist/cli.js', 'doctor', '--cwd', dir], { cwd: cli, encoding: 'utf8' });
    assert.ok(!doc.includes('体检发现 critical 问题'), `干净仓 doctor 不得因空账本判红：${doc}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chmod 000 未跟踪 secrets.pem check --record：read-unreadable-file 同步入链（净收紧）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-hidden-unreadable-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    writeFileSync(join(dir, 'README.md'), '# clean\n');
    execFileSync('git', ['-C', dir, 'add', 'README.md']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    const secret = join(dir, 'secrets.pem');
    writeFileSync(secret, 'AWS_KEY=x\n', 'utf8');
    execFileSync('chmod', ['000', secret]);
    let rc = 0;
    let out = '';
    try {
      out = execFileSync('node', ['dist/cli.js', 'check', '--cwd', dir, '--record'], { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
      rc = err.status ?? 1;
    }
    assert.equal(rc, 2, `期望 rc=2，实得 rc=${rc}，输出：${out}`);
    assert.match(out, /留痕 [1-9]\d* 条/u, `read-unreadable-file 必须入链：${out}`);
    const lines = readFileSync(join(dir, '.seal', 'trail.jsonl'), 'utf8').trimEnd().split('\n');
    assert.ok(lines.some((l) => (JSON.parse(l) as { subject: string }).subject === 'secrets.pem'), `账本须点名 secrets.pem：${lines.join('\n')}`);
  } finally {
    try { execFileSync('chmod', ['700', join(dir, 'secrets.pem')]); } catch { /* 已随目录删除 */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R2-1 单 ref：--diff HEAD~1 与 --diff HEAD 均读工作区新版（-diff 下无害旧版 → 新版密钥必拦 A2）', () => {
  const setup = (payload: string, baseContent: string) => (dir: string): void => {
    writeFileSync(join(dir, '.gitattributes'), 'config.js -diff\n');
    writeFileSync(join(dir, 'config.js'), baseContent);
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'config.js']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c1']);
    writeFileSync(join(dir, 'note.txt'), 'bump\n');
    execFileSync('git', ['-C', dir, 'add', 'note.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c2']);
    writeFileSync(join(dir, 'config.js'), payload);
  };
  for (const baseContent of ['const a = 1;\n', '']) {
    for (const ref of ['HEAD~1', 'HEAD']) {
      const r1 = runCheck(setup(`const k = "${SECRET}";\n`, baseContent), ['--diff', ref]);
      assert.equal(r1.rc, 2, `--diff ${ref}（纯文本密钥）须 rc=2，实得 ${r1.rc}，输出：${r1.out}`);
      assert.ok(r1.out.includes('A2') && r1.out.includes('伪二进制'), `--diff ${ref} 须命中 A2 与伪二进制：${r1.out}`);
      const r2 = runCheck(setup(`const a = 1;\n\u0000${SECRET}`, baseContent), ['--diff', ref]);
      assert.equal(r2.rc, 2, `--diff ${ref}（NUL 藏密钥）须 rc=2，实得 ${r2.rc}，输出：${r2.out}`);
      assert.ok(r2.out.includes('A2') && r2.out.includes('含 NUL'), `--diff ${ref} 须命中 A2 与含 NUL：${r2.out}`);
    }
  }
});

test('R2-2 ① -diff 下暂存纯中文与 128B 0xff：去 ASCII<8 后门，一律 rc=2 且命中伪二进制', () => {
  const zh = runCheck((dir) => {
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), '绝密生产口令：九八七六五四三二一\n', 'utf8');
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
  }, ['--staged']);
  assert.equal(zh.rc, 2, `纯中文 -diff 必须 rc=2，实得 ${zh.rc}，输出：${zh.out}`);
  assert.ok(zh.out.includes('伪二进制'), `纯中文 -diff 须命中伪二进制：${zh.out}`);

  const ff = runCheck((dir) => {
    attrRepo(dir);
    writeFileSync(join(dir, 'config.js'), Buffer.alloc(128, 0xff));
    execFileSync('git', ['-C', dir, 'add', 'config.js']);
  }, ['--staged']);
  assert.equal(ff.rc, 2, `128B 0xff -diff 必须 rc=2，实得 ${ff.rc}，输出：${ff.out}`);
  assert.ok(ff.out.includes('伪二进制'), `128B 0xff -diff 须命中伪二进制：${ff.out}`);
});

test('R2-2 ②③ 无 -diff 289 KiB 未跟踪纯文本：无密钥 rc=0、末尾含密钥命中 A2，均不假报伪二进制', () => {
  const pad = 'plain harmless utf8 line for test\n'.repeat(8700); // ~295 KiB (>256 KiB, <=2 MiB, <50k lines)
  const clean = runCheck((dir) => {
    writeFileSync(join(dir, 'big.txt'), pad, 'utf8');
  }, []);
  assert.equal(clean.rc, 0, `289 KiB 无害纯文本应 rc=0，实得 ${clean.rc}，输出：${clean.out}`);
  assert.ok(!clean.out.includes('伪二进制'), `无害大文本不得假报伪二进制：${clean.out}`);

  const leaky = runCheck((dir) => {
    writeFileSync(join(dir, 'big.txt'), `${pad}const k = "${SECRET}";\n`, 'utf8');
  }, []);
  assert.equal(leaky.rc, 2, `289 KiB 末尾含密钥须 rc=2，实得 ${leaky.rc}，输出：${leaky.out}`);
  assert.ok(leaky.out.includes('A2'), `末尾密钥须命中 A2：${leaky.out}`);
  assert.ok(!leaky.out.includes('伪二进制'), `非 -diff 大文本不得假报伪二进制：${leaky.out}`);
});

test('R2-2 ④ 无 -diff 无 NUL 的 128B 0xff：严格 UTF-8 失败返 rc=2（write-unmeasurable-nul）', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    execFileSync('git', ['-C', dir, 'add', 'blob.bin']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'blob.bin'), Buffer.alloc(128, 0xff)); // 无 NUL 非法 UTF-8，无 -diff
    execFileSync('git', ['-C', dir, 'add', 'blob.bin']);
  }, ['--staged', '--json']);
  assert.equal(r.rc, 2, `无 -diff 128B 0xff 必须 rc=2，实得 ${r.rc}，输出：${r.out}`);
  const parsed = JSON.parse(r.out) as { findings: Array<{ code: string; verdict: string }> };
  assert.ok(parsed.findings.some((f) => f.code === 'write-unmeasurable-nul' && f.verdict === 'fail'), `须出 write-unmeasurable-nul：${r.out}`);
  assert.ok(!parsed.findings.some((f) => f.code === 'write-hidden-evidence'), `无 -diff 不得报伪二进制：${r.out}`);
});

test('R2-3 护栏：4 MiB 交替 0x41 0x00（工作区与 --staged）耗时 <预算 且返 rc=2（write-unmeasurable-nul），超 2 MiB / 超 5 万行纯文本均拦', () => {
  // 计时预算可由 SEAL_R23_BUDGET_MS 覆盖（缺省 8000ms；本机干净 HEAD 实测 3.2–6.1s 属环境抖动，非功能断言）——所有者 2026-12-16 授权放宽
  // 2026-12-28 所有者授权（M10.1）：缺省 8000→16000ms，仅为全量并行负载下夹具计时预算稳定化；仍保留防 O(n²) 护栏语义（4MiB/近 5 万行输入须在预算内完成，超预算即红），不改生产检查逻辑与任何功能断言
  const budgetMs = Number(process.env.SEAL_R23_BUDGET_MS ?? 16000) || 16000;
  const alt = Buffer.allocUnsafe(4 * 1024 * 1024);
  for (let i = 0; i < alt.length; i += 2) { alt[i] = 0x41; alt[i + 1] = 0x00; }
  const t0 = Date.now();
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'alt.bin'), alt);
  }, ['--json']);
  const elapsed = Date.now() - t0;
  assert.equal(r.rc, 2, `4 MiB 交替 NUL 必须 rc=2，实得 ${r.rc}，输出：${r.out}`);
  assert.ok(elapsed < budgetMs, `4 MiB 交替 NUL 耗时须 <${budgetMs}ms，实测 ${elapsed}ms`);
  const parsed = JSON.parse(r.out) as { diff: { added: number }; findings: Array<{ code: string; verdict: string }> };
  assert.ok(parsed.diff.added <= 50_000, `拆行回填须受 5 万行上限约束，实得 ${parsed.diff.added}`);
  assert.ok(parsed.findings.some((f) => f.code === 'write-unmeasurable-nul' && f.verdict === 'fail'), `须出 write-unmeasurable-nul：${r.out}`);

  const t1 = Date.now();
  const staged = runCheck((dir) => {
    writeFileSync(join(dir, 'alt.bin'), alt);
    execFileSync('git', ['-C', dir, 'add', 'alt.bin']);
  }, ['--staged', '--json']);
  const elapsedStaged = Date.now() - t1;
  assert.equal(staged.rc, 2, `--staged 4 MiB 交替 NUL 必须 rc=2，实得 ${staged.rc}`);
  assert.ok(elapsedStaged < budgetMs, `--staged 4 MiB 交替 NUL 耗时须 <${budgetMs}ms，实测 ${elapsedStaged}ms`);
  assert.ok((JSON.parse(staged.out) as { findings: Array<{ code: string }> }).findings.some((f) => f.code === 'write-unmeasurable-nul'));

  const overBytes = runCheck((dir) => {
    writeFileSync(join(dir, 'huge.txt'), 'plain harmless line for size cap check with sixty bytes pad!\n'.repeat(37_000)); // ~2.15 MiB (>2 MiB), 37k lines (<=50k)
  }, ['--json']);
  assert.equal(overBytes.rc, 2, `超 2 MiB 纯文本须 rc=2，实得 ${overBytes.rc}`);
  assert.ok((JSON.parse(overBytes.out) as { findings: Array<{ code: string; message: { zh: string } }> }).findings.some((f) => f.code === 'write-unmeasurable-nul' && f.message.zh.includes('超体积上限')));

  const overLines = runCheck((dir) => {
    writeFileSync(join(dir, 'many.txt'), '12345\n'.repeat(50_005)); // ~293 KiB (>256 KiB, <=2 MiB, >50k lines)
  }, ['--json']);
  assert.equal(overLines.rc, 2, `超 5 万行纯文本须 rc=2，实得 ${overLines.rc}`);
  assert.ok((JSON.parse(overLines.out) as { findings: Array<{ code: string; message: { zh: string } }> }).findings.some((f) => f.code === 'write-unmeasurable-nul' && f.message.zh.includes('超行数上限')));
});

/** 执行一次指定 cwd 的 seal check（便于测 --cwd 子目录等） */
function execSealCheck(cwd: string, args: string[]): { out: string; rc: number } {
  const cli = join(import.meta.dirname, '../..');
  try {
    return { out: execFileSync('node', ['dist/cli.js', 'check', '--cwd', cwd, ...args], { cwd: cli, encoding: 'utf8' }), rc: 0 };
  } catch (e) {
    const err = e as { stdout?: string; status?: number };
    return { out: err.stdout ?? '', rc: err.status ?? 1 };
  }
}

test('R1-01 --cwd 子目录路径根对齐：根 .gitattributes 标 sub/secret.txt -diff，子目录运行 check 命中 A2 与 write-hidden-evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-r101-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, '.gitattributes'), 'sub/secret.txt -diff\n');
    writeFileSync(join(dir, 'sub', 'secret.txt'), 'clean\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'sub/secret.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'sub', 'secret.txt'), `AWS_ACCESS_KEY_ID=${SECRET}\n`);
    const r = execSealCheck(join(dir, 'sub'), ['--json']);
    assert.equal(r.rc, 2, `子目录 --cwd 须 rc=2，实得 ${r.rc}，输出：${r.out}`);
    const j = JSON.parse(r.out) as { findings: Array<{ code: string; ruleId?: string }> };
    assert.ok(j.findings.some((f) => f.ruleId === 'A2'), `须命中 A2：${r.out}`);
    assert.ok(j.findings.some((f) => f.code === 'write-hidden-evidence' && f.ruleId === undefined), `须命中 write-hidden-evidence 且无 ruleId：${r.out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R1-02 被删 -diff 二进制四模式 + 三点范围 A...B + --diff-file 取不到字节全拦', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seal-r102-'));
  try {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    writeFileSync(join(dir, '.gitattributes'), 'sec.ts -diff\n');
    writeFileSync(join(dir, 'sec.ts'), '  timeout: 30000,\n  rejectUnauthorized = true\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'sec.ts']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c1']);
    execFileSync('git', ['-C', dir, 'rm', '-q', 'sec.ts']);
    for (const args of [['--json'], ['--staged', '--json']]) {
      const r = execSealCheck(dir, args);
      assert.equal(r.rc, 2, `args=${args.join(' ')} 须 rc=2，输出：${r.out}`);
      const j = JSON.parse(r.out) as { diff: { removed: number }; findings: Array<{ code: string; ruleId?: string }> };
      assert.ok(j.diff.removed >= 1, `removed 须 ≥1：${r.out}`);
      assert.ok(j.findings.some((f) => f.ruleId === 'A4'), `须命中 A4：${r.out}`);
      assert.ok(j.findings.some((f) => f.code === 'write-hidden-evidence'), `须命中 write-hidden-evidence：${r.out}`);
    }
    execFileSync('git', ['-C', dir, 'checkout', '-qb', 'feat']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c2']);
    for (const args of [['--diff', 'HEAD~1..HEAD', '--json'], ['--diff', 'HEAD~1', '--json']]) {
      const r = execSealCheck(dir, args);
      assert.equal(r.rc, 2, `args=${args.join(' ')} 须 rc=2，输出：${r.out}`);
      const j = JSON.parse(r.out) as { diff: { removed: number }; findings: Array<{ code: string; ruleId?: string }> };
      assert.ok(j.diff.removed >= 1 && j.findings.some((f) => f.ruleId === 'A4') && j.findings.some((f) => f.code === 'write-hidden-evidence'), `须命中 A4 与 write-hidden-evidence：${r.out}`);
    }
    // 三点范围 A...B：merge-base 取旧侧
    execFileSync('git', ['-C', dir, 'checkout', '-q', 'HEAD~1']);
    execFileSync('git', ['-C', dir, 'checkout', '-qb', 'base']);
    writeFileSync(join(dir, 'other.txt'), 'diverge\n');
    execFileSync('git', ['-C', dir, 'add', 'other.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'c3']);
    const tri = execSealCheck(dir, ['--diff', 'base...feat', '--json']);
    assert.equal(tri.rc, 2, `三点范围删 -diff 须 rc=2：${tri.out}`);
    const triJ = JSON.parse(tri.out) as { findings: Array<{ code: string; ruleId?: string }> };
    assert.ok(triJ.findings.some((f) => f.ruleId === 'A4') && triJ.findings.some((f) => f.code === 'write-hidden-evidence'), `三点范围须命中 A4 与 write-hidden-evidence：${tri.out}`);
    // --diff-file 删除二进制段取不到旧侧 → write-unmeasurable-nul
    const patch = join(dir, 'del.diff');
    writeFileSync(patch, 'diff --git a/sec.ts b/sec.ts\ndeleted file mode 100644\nBinary files a/sec.ts and /dev/null differ\n');
    const df = execSealCheck(dir, ['--diff-file', patch, '--json']);
    assert.equal(df.rc, 2, `--diff-file 删除二进制段须 rc=2：${df.out}`);
    assert.ok((JSON.parse(df.out) as { findings: Array<{ code: string }> }).findings.some((f) => f.code === 'write-unmeasurable-nul'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R1-03 自定义 diff 驱动 diff.<driver>.binary=true：删掉 A4 行命中 write-hidden-evidence 与 A4', () => {
  const r = runCheck((dir) => {
    execFileSync('git', ['-C', dir, 'config', 'diff.mybin.binary', 'true']);
    writeFileSync(join(dir, '.gitattributes'), 'cfg.ts diff=mybin\n');
    writeFileSync(join(dir, 'cfg.ts'), '  timeout: 30000,\n  rejectUnauthorized = true\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'cfg.ts']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'cfg.ts'), 'const ok = 1;\n');
  }, ['--json']);
  assert.equal(r.rc, 2, `自定义 binary 驱动须 rc=2，实得 ${r.rc}，输出：${r.out}`);
  const j = JSON.parse(r.out) as { diff: { removed: number }; findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(j.diff.removed >= 1, `diff.removed 须 ≥1：${r.out}`);
  assert.ok(j.findings.some((f) => f.code === 'write-hidden-evidence' && f.ruleId === undefined), `须命中 write-hidden-evidence：${r.out}`);
  assert.ok(j.findings.some((f) => f.ruleId === 'A4'), `须命中 A4：${r.out}`);
});

test('R1-04 空仓无 HEAD 暂存区含 NUL 密钥后工作区覆写无害文本：不被洗白，命中 A2 与 write-unmeasurable-nul', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'x.txt'), `a\u0000AWS_ACCESS_KEY_ID=${SECRET}\n`);
    execFileSync('git', ['-C', dir, 'add', 'x.txt']);
    writeFileSync(join(dir, 'x.txt'), 'harmless\n');
  }, ['--json']);
  assert.equal(r.rc, 2, `空仓暂存区密钥被覆写不得洗白，实得 rc=${r.rc}，输出：${r.out}`);
  const j = JSON.parse(r.out) as { findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(j.findings.some((f) => f.ruleId === 'A2'), `须命中 A2：${r.out}`);
  assert.ok(j.findings.some((f) => f.code === 'write-unmeasurable-nul'), `须命中 write-unmeasurable-nul：${r.out}`);
});

test('R1-05 -diff 修改删除侧差集回填：删 A4 行命中 A4，保留 A4 行仅改别行不误报 A4', () => {
  const del = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'sec.ts -diff\n');
    writeFileSync(join(dir, 'sec.ts'), 'const a = 1;\n  timeout: 30000,\n  rejectUnauthorized = true\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'sec.ts']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'sec.ts'), 'const a = 1;\n');
  }, ['--json']);
  assert.equal(del.rc, 2, `删 A4 行须 rc=2：${del.out}`);
  const delJ = JSON.parse(del.out) as { diff: { removed: number }; findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(delJ.diff.removed >= 1, `diff.removed 须 ≥1：${del.out}`);
  assert.ok(delJ.findings.some((f) => f.ruleId === 'A4'), `须命中 A4：${del.out}`);
  assert.ok(delJ.findings.some((f) => f.code === 'write-hidden-evidence'), `须命中 write-hidden-evidence：${del.out}`);

  const keep = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'sec.ts -diff\n');
    writeFileSync(join(dir, 'sec.ts'), 'const a = 1;\n  timeout: 30000,\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'sec.ts']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'sec.ts'), 'const a = 2;\n  timeout: 30000,\n');
  }, ['--json']);
  assert.equal(keep.rc, 2, `-diff 修改本身仍须 rc=2：${keep.out}`);
  const keepJ = JSON.parse(keep.out) as { diff: { removed: number }; findings: Array<{ code: string; ruleId?: string }> };
  assert.equal(keepJ.diff.removed, 1, `仅旧侧独有行计入 removed：${keep.out}`);
  assert.ok(!keepJ.findings.some((f) => f.ruleId === 'A4'), `保留的 A4 行不得误报：${keep.out}`);
  assert.ok(keepJ.findings.some((f) => f.code === 'write-hidden-evidence'), `须出 write-hidden-evidence：${keep.out}`);
});

test('R1-06 >8000B 后 NUL 拆断密钥 + 未跟踪 120B 非法 UTF-8 小文件均拦', () => {
  const nulSplit = runCheck((dir) => {
    writeFileSync(join(dir, 'big.txt'), `${'x'.repeat(9000)}\n`);
    execFileSync('git', ['-C', dir, 'add', 'big.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'big.txt'), `${'x'.repeat(9000)}\nAWS_ACCESS_KEY_ID=AKIA\u0000IOSFODNN7EXAMPLE\n`);
  }, ['--json']);
  assert.equal(nulSplit.rc, 2, `>8000B 后 NUL 拆断密钥须 rc=2：${nulSplit.out}`);
  const nsJ = JSON.parse(nulSplit.out) as { findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(nsJ.findings.some((f) => f.ruleId === 'A2'), `去 NUL 拼接须命中 A2：${nulSplit.out}`);
  assert.ok(nsJ.findings.some((f) => f.code === 'write-unmeasurable-nul'), `须出 write-unmeasurable-nul：${nulSplit.out}`);

  const badUtf8 = runCheck((dir) => {
    writeFileSync(join(dir, 'bad.bin'), Buffer.concat(Array.from({ length: 40 }, () => Buffer.from([0xff, 0xfe, 0xfd]))));
  }, ['--json']);
  assert.equal(badUtf8.rc, 2, `未跟踪 120B 非法 UTF-8 须 rc=2：${badUtf8.out}`);
  const uJ = JSON.parse(badUtf8.out) as { findings: Array<{ code: string }> };
  assert.ok(uJ.findings.some((f) => f.code === 'write-unmeasurable-nul'), `须出 write-unmeasurable-nul：${badUtf8.out}`);
  assert.ok(!uJ.findings.some((f) => f.code === 'write-hidden-evidence'), `无 -diff 不得假报伪二进制：${badUtf8.out}`);
});

test('R1-07 write-hidden-evidence 不再硬编码 ruleId A2：无害文本标 -diff 修改只出 write-hidden-evidence 不出现 A2', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, '.gitattributes'), 'note.txt -diff\n');
    writeFileSync(join(dir, 'note.txt'), 'hello v1\n');
    execFileSync('git', ['-C', dir, 'add', '.gitattributes', 'note.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'note.txt'), 'hello v2\n');
  }, ['--json']);
  assert.equal(r.rc, 2, `无害文本 -diff 须 rc=2：${r.out}`);
  const j = JSON.parse(r.out) as { findings: Array<{ code: string; ruleId?: string }> };
  const hit = j.findings.find((f) => f.code === 'write-hidden-evidence');
  assert.ok(hit !== undefined, `须出 write-hidden-evidence：${r.out}`);
  assert.equal(hit.ruleId, undefined, `write-hidden-evidence 不得附硬编码 ruleId：${r.out}`);
  assert.ok(!j.findings.some((f) => f.ruleId === 'A2'), `纯无害文本不得出现 A2：${r.out}`);
});

/** R1-04b 有 HEAD 仓：提交一文件 → 暂存密钥 → 工作区覆写（索引副本异于工作区与 HEAD）/ staged secret overwritten in worktree */
function headRepoOverwrite(dir: string, stagedContent: string | Buffer, worktree = 'harmless\n'): void {
  writeFileSync(join(dir, 'a.txt'), 'hello\n');
  execFileSync('git', ['-C', dir, 'add', 'a.txt']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
  writeFileSync(join(dir, 'a.txt'), stagedContent);
  execFileSync('git', ['-C', dir, 'add', 'a.txt']);
  writeFileSync(join(dir, 'a.txt'), worktree);
}

test('R1-04b ① 有 HEAD 仓索引纯文本密钥被工作区覆写：默认模式同步审索引，rc=2 含 A2 且不出含 NUL', () => {
  const r = runCheck((dir) => headRepoOverwrite(dir, `AWS_ACCESS_KEY_ID=${SECRET}\n`), ['--json']);
  assert.equal(r.rc, 2, `索引密钥被覆写不得洗白，实得 rc=${r.rc}，输出：${r.out}`);
  const j = JSON.parse(r.out) as { findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(j.findings.some((f) => f.ruleId === 'A2'), `索引副本须回填命中 A2：${r.out}`);
  assert.ok(!j.findings.some((f) => f.code === 'write-unmeasurable-nul'), `纯文本无 NUL 不应出不可判行：${r.out}`);
});

test('R1-04b ② 同场景索引含 NUL 密钥：rc=2 含 A2 与 write-unmeasurable-nul', () => {
  const r = runCheck((dir) => headRepoOverwrite(dir, `a\u0000AWS_ACCESS_KEY_ID=${SECRET}\n`), ['--json']);
  assert.equal(r.rc, 2, `索引含 NUL 密钥须拦，实得 rc=${r.rc}，输出：${r.out}`);
  const j = JSON.parse(r.out) as { findings: Array<{ code: string; ruleId?: string }> };
  assert.ok(j.findings.some((f) => f.ruleId === 'A2'), `NUL 之后密钥须回填命中 A2：${r.out}`);
  assert.ok(j.findings.some((f) => f.code === 'write-unmeasurable-nul'), `索引含 NUL 须出不可判行：${r.out}`);
});

test('R1-04b ③ 同场景为新建未提交文件（非修改已追踪）：rc=2 含 A2', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'README.md'), '# init\n');
    execFileSync('git', ['-C', dir, 'add', 'README.md']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'new.txt'), `AWS_ACCESS_KEY_ID=${SECRET}\n`);
    execFileSync('git', ['-C', dir, 'add', 'new.txt']);
    writeFileSync(join(dir, 'new.txt'), 'harmless\n');
  }, ['--json']);
  assert.equal(r.rc, 2, `新建文件索引密钥被覆写须拦，实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok((JSON.parse(r.out) as { findings: Array<{ ruleId?: string }> }).findings.some((f) => f.ruleId === 'A2'), `须命中 A2：${r.out}`);
});

test('R1-04b ④ 阴性对照：索引 = HEAD ≠ 工作区（覆写但未 add）→ rc=0 不误红', () => {
  const r = runCheck((dir) => {
    writeFileSync(join(dir, 'a.txt'), 'hello\n');
    execFileSync('git', ['-C', dir, 'add', 'a.txt']);
    execFileSync('git', ['-C', dir, 'commit', '-qm', 'init']);
    writeFileSync(join(dir, 'a.txt'), 'harmless\n'); // 索引仍 = HEAD，仅工作区异动
  }, ['--json']);
  assert.equal(r.rc, 0, `索引无异动不得误红，实得 rc=${r.rc}，输出：${r.out}`);
  assert.ok(!r.out.includes('write-unmeasurable-nul'), `阴性对照不得出不可判行：${r.out}`);
});
