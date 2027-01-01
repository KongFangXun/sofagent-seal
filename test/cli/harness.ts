// harness — CLI 端到端测试的小工具：真 spawn `node dist/cli.js`，临时仓自建自清
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';

/** dist/cli.js 绝对路径 / absolute path to the built CLI */
export const CLI = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));

export interface Run { rc: number; stdout: string; stderr: string }

/** 跑一次 CLI，非零退出也返回 stdout/stderr / run the CLI, never throw on rc */
export function seal(args: string[], opts: { cwd: string; env?: Record<string, string> }): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', ...opts.env };
  // 密钥环境不得从本机泄进测试：两个入口都以 opts.env 为准
  delete env.SEAL_HMAC_KEY;
  delete env.SEAL_HMAC_KEY_FILE;
  if (opts.env?.SEAL_HMAC_KEY !== undefined) env.SEAL_HMAC_KEY = opts.env.SEAL_HMAC_KEY;
  if (opts.env?.SEAL_HMAC_KEY_FILE !== undefined) env.SEAL_HMAC_KEY_FILE = opts.env.SEAL_HMAC_KEY_FILE;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: opts.cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  return { rc: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** 临时目录，测试结束自动删 / temp dir removed after the test */
export function tmpDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'seal-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** git 临时仓：init + 首提交 / a temp git repo with one commit */
export function makeRepo(t: TestContext): string {
  const dir = tmpDir(t);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'seal@test.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'seal-test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# demo\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

/** 恶意样本：敏感 .env + 破坏性脚本，已入暂存区 / staged malicious sample */
export function maliciousRepo(t: TestContext): string {
  const dir = makeRepo(t);
  // 内容刻意不含任何内容规则命中形态：本样本要的是 A1 路径命中，A2/A21/A22 等内容规则不参与计数
  // （曾用 `rm -rf /`，该形态已入 A21 射程，会让计数多一条）
  writeFileSync(join(dir, '.env'), 'DEMO=1\n');
  writeFileSync(join(dir, 'danger.sh'), 'chmod -R 000 /etc\n');
  // 机器级 .gitignore 常忽略 .env：显式 -f 才能确保样本进 diff
  execFileSync('git', ['add', '-f', '.env', 'danger.sh'], { cwd: dir });
  return dir;
}
