// 构建脚本：tsc 编译到临时目录 → 注入 shebang → chmod 0755 → 原子换名替换 dist（保持零运行时依赖）
import { execSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// 仓根按本件位置定（非 CWD）：从别处 `node /path/scripts/build.mjs` 也落在同一棵 dist/。
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const STAGE = join(ROOT, `dist.stage-${process.pid}`);
const OLD = join(ROOT, `dist.old-${process.pid}`);
const LOCK = join(ROOT, '.build.lock');
const SHEBANG = '#!/usr/bin/env node\n';

/** mkdir 排他锁串行化并发构建（避免两个 build 互相清场）；超时/死锁兜底 */
function acquireLock() {
  const t0 = Date.now();
  for (;;) {
    try { mkdirSync(LOCK); return; } catch (err) {
      if (err && err.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 60_000) { rmSync(LOCK, { recursive: true, force: true }); continue; }
      } catch { /* 锁刚被释放，下一轮重试 */ }
      if (Date.now() - t0 > 120_000) throw new Error('build lock 等待超时（>120s）');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

try {
  acquireLock();
  try {
    rmSync(STAGE, { recursive: true, force: true });
    rmSync(OLD, { recursive: true, force: true });
    execSync('npx tsc -p tsconfig.json --outDir ' + JSON.stringify(STAGE), { stdio: 'inherit', cwd: ROOT });

    const stageEntry = join(STAGE, 'cli.js');
    const body = readFileSync(stageEntry, 'utf8');
    // 幂等：tsc 不保留 shebang 时补，重复构建不叠加
    if (!body.startsWith('#!')) writeFileSync(stageEntry, SHEBANG + body, 'utf8');
    chmodSync(stageEntry, 0o755);

    // 先整体落好新目录再换名：不在 dist 上原地 tsc 逐个写回，消除并发读端看到半棵 dist 的空窗
    let movedOld = false;
    try { renameSync(DIST, OLD); movedOld = true; } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    try {
      renameSync(STAGE, DIST);
    } catch (err) {
      if (movedOld) { try { renameSync(OLD, DIST); } catch { /* 回滚失败上抛原错 */ } }
      throw err;
    }
    rmSync(OLD, { recursive: true, force: true });
  } finally {
    rmSync(STAGE, { recursive: true, force: true });
    rmSync(LOCK, { recursive: true, force: true });
  }
} catch (err) {
  console.error(`[build] 构建失败：${err instanceof Error ? err.message : String(err)}`);
  // 用 exitCode 不用 process.exit：确保上方 finally 释放锁后再退出
  process.exitCode = 1;
}
