// verify — 装后自检：node / git / 规则 / 账本四问 / post-install self check: node, git, rules, ledger
// 只回答「环境能不能用」；规则内容对不对由 selfCheck 答，账本是否被改由 verifyChain 答。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecordsDetailed, trailPath } from '../trail/audit-history.js';
import { verifyChain, fingerprintFor } from '../trail/chain-kernel.js';
import { loadRulesFromDir } from '../rules/loader.js';

/** 单项自检结果 / one self-check row */
export interface VerifyCheck { name: string; ok: boolean; detail: string; critical: boolean }

/** 包根：从给定位置向上找含 package.json 的目录 / package root, walked up from a location */
export function packageRoot(from: string = import.meta.url): string {
  let dir = dirname(fileURLToPath(from));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const up = dirname(dir);
    if (up === dir) return dir;
    dir = up;
  }
}

/** git 是否可执行（版本串即证据）/ is git runnable */
function gitVersion(): string | null {
  try {
    return execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

/**
 * Node 主版本下限：只读 `package.json` 的 `engines.node`，不另写数字。 此前 doctor 钉 `>=20` 而 engines 是 `>=24`：Node 20–23 上体检绿灯、规则装载才因内联修饰组报错——体检假绿。 解析不出（engines
 * 缺失或形态非 `>=N`）按 24 兜底，与 README 两版同口径。
 */
export const MIN_NODE_MAJOR: number = (() => {
  try {
    const pkg = JSON.parse(readFileSync(join(packageRoot(), 'package.json'), 'utf8')) as { engines?: { node?: string } };
    const m = /^>=\s*(\d+)$/.exec((pkg.engines?.node ?? '').trim());
    return m?.[1] === undefined ? 24 : Number(m[1]);
  } catch {
    return 24;
  }
})();

/** 装后自检 / post-install self check 历史口径：此处钉「17 条规则」是 verifyEnv 自检的旧契约，当前无 `src/` 生产调用方（仅测试引用）； 规则数以 `data/rules/` 实数为准，改规则时勿据此处的 17。 */
export function verifyEnv(cwd: string, opts: { rulesDir?: string } = {}): { ok: boolean; checks: VerifyCheck[] } {
  const checks: VerifyCheck[] = [];
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  checks.push({ name: 'node', ok: major >= MIN_NODE_MAJOR, detail: `node ${process.version}（需要 ≥${MIN_NODE_MAJOR}）`, critical: true });
  const git = gitVersion();
  checks.push({ name: 'git', ok: git !== null, detail: git ?? 'git 不可执行', critical: true });

  const dir = opts.rulesDir ?? join(packageRoot(), 'data/rules');
  const loaded = loadRulesFromDir(dir);
  const rulesOk = loaded.errors.length === 0 && loaded.rules.length === 17;
  checks.push({
    name: 'rules',
    ok: rulesOk,
    detail: `规则 ${loaded.rules.length} 条（期望 17），错误 ${loaded.errors.length} 条${loaded.errors[0] === undefined ? '' : `：${loaded.errors[0].message}`}`,
    critical: true,
  });

  let trailOk = true;
  let trailDetail = '账本不可读';
  try {
    const read = readRecordsDetailed(trailPath(cwd));
    const vr = verifyChain(read.records, { key: null, fingerprint: fingerprintFor(cwd) }, { dropped: read.dropped.length });
    trailOk = vr.status === 'ok' || vr.status === 'insufficient';
    trailDetail = `${vr.status} · ${read.records.length} 条 · ${vr.detail}`;
  } catch (e) {
    // 读不出来不是「验过了」：catch 必须把 ok 压成 false，否则坏账本借 trailOk 初值洗成绿
    trailOk = false;
    trailDetail = `账本读取失败：${(e as Error).message}`;
  }
  checks.push({ name: 'trail', ok: trailOk, detail: trailDetail, critical: true });

  return { ok: checks.every((c) => c.ok), checks };
}
