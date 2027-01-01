// cmd-doctor — `seal doctor`：七项体检（node/git/rules/selfcheck/policy/trail/workspace），critical 红返 2
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_NODE_MAJOR, packageRoot, type VerifyCheck } from '../anchors/verify.js';
import { loadPolicy } from '../manifest/policy.js';
import { loadToolsManifest } from '../manifest/tools-manifest.js';
import { loadRulesFromDir, selfCheck } from '../rules/loader.js';
import { loadRulesetFile } from '../rules/ruleset-loader.js';
import { guardRules } from './rules-guard.js';
import { readRecordsDetailed, trailDir, trailPath } from '../trail/audit-history.js';
import { verifyChain } from '../trail/chain-kernel.js';
import { assertCwd, has, parseArgs, str, type ArgSpec } from './args.js';
import { keyContext } from './key.js';
import { colorOn, jsonLine, paint, type CmdIO } from './output.js';

/** 残留文件名：锁 / 临时 / 日志 / Finder 垃圾 / residue patterns */
const RESIDUE = /(?:\.lock|\.tmp|\.log)$|^\.DS_Store$/u;

/** 深度 ≤3 的残留扫描（跳过依赖与构建目录）/ shallow residue scan */
function scan(root: string, rel: string, depth: number, out: string[]): void {
  if (depth > 3) return;
  let ents: import('node:fs').Dirent[];
  try {
    ents = readdirSync(join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
    const child = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) scan(root, child, depth + 1, out);
    else if (RESIDUE.test(e.name)) out.push(child);
  }
}

/** 一条 git 痕迹查询（失败/非仓一律当「无痕迹」，本项只做加证据，不做拒跑理由）/ one git trace probe */
function gitTrace(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 }).trim();
  } catch {
    return '';
  }
}

/** 「账本曾存在过」的痕迹（.seal 目录 / ignore / git 历史或提交信息） */
function trailTraces(cwd: string): string[] {
  const out: string[] = [];
  const dir = trailDir(cwd);
  if (existsSync(dir) && !existsSync(trailPath(cwd))) out.push('.seal 目录仍在但 trail.jsonl 已不在（账本文件被删）');
  for (const [label, file] of [['.gitignore', join(cwd, '.gitignore')], ['.git/info/exclude', join(cwd, '.git', 'info', 'exclude')]] as Array<[string, string]>) {
    try {
      if (/^\s*\.seal\s*\/?\s*$/mu.test(readFileSync(file, 'utf8'))) out.push(`${label} 里显式忽略了 .seal（曾为账本配过忽略规则）`);
    } catch { /* 文件不存在：无痕迹 */ }
  }
  if (gitTrace(cwd, ['log', '--all', '--oneline', '--', '.seal']) !== '') out.push('git 历史里出现过 .seal 路径');
  // 注：不拿提交信息里出现过 `check --record` / `seal --record` 当痕迹——
  // 提交信息是全仓全局的，toy/工具链提交提到命令不代表本 cwd 曾落过账本；拿它判「账本被删」会误报。
  return out;
}

/** `seal doctor` / the doctor command */
export function cmdDoctor(argv: string[], io: CmdIO): number {
  const a = parseArgs(argv, DOCTOR_SPEC);
  const cwd = str(a, 'cwd') ?? io.cwd;
  assertCwd(cwd);
  try {
    const checks: VerifyCheck[] = [];

    const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
    checks.push({ name: 'node', ok: major >= MIN_NODE_MAJOR, critical: true, detail: `node ${process.version}（需要 ≥${MIN_NODE_MAJOR}）` });

    let gitDetail: string;
    try {
      gitDetail = execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      gitDetail = `git 不可执行：${(e as Error).message}`;
    }
    checks.push({ name: 'git', ok: !gitDetail.startsWith('git 不可执行'), critical: true, detail: gitDetail });

    const rulesDir = str(a, 'rules') ?? join(packageRoot(), 'data/rules');
    const loaded = loadRulesFromDir(rulesDir);
    const guard = guardRules(loaded.rules.map((r) => r.id), packageRoot());
    // ruleset 装载体检并入本项（修前：ruleset.default.json 改 rules:["NOPE"] 时 check rc=1 而 doctor rc=0 七项全 ✔）：装载 throw 即 critical——
    // 与 check 同一道闸，doctor 不得对 check 跑不起来的配置报绿；--rules 指向他处时仍按包内 ruleset 体检
    // 披露 ruleset 实际启用数：`rules` 是白名单选取面，写子集即只跑子集（`["A1"]` 关掉 16 条）——装载条数 17 不等于启用 17，审计者须能看出差
    let rulesetErr = '';
    let picked: { rules: unknown[]; disabled: string[] } | null = null;
    try { if (loaded.errors.length === 0) picked = loadRulesetFile(join(packageRoot(), 'data/ruleset.default.json'), loaded.rules); } catch (e) { rulesetErr = (e as Error).message; }
    const enabled = picked === null ? '' : ` · ruleset 启用 ${picked.rules.length} / ${loaded.rules.length} 条（disabled ${picked.disabled.length}）`;
    const lack = guard.baseLacks > 0 ? ` · 包内基准目录自身残缺（${guard.expected - guard.baseLacks}/${guard.expected} 条），须重装完整包` : '';
    const errs = ` · 错误 ${loaded.errors.length} 条${loaded.errors[0] === undefined ? '' : `：${loaded.errors[0].file} ${loaded.errors[0].message}`}`;
    checks.push({
      name: 'rules-load',
      ok: loaded.errors.length === 0 && guard.ok && rulesetErr === '',
      critical: true,
      detail: rulesetErr !== '' ? `规则 ${loaded.rules.length} 条 · ruleset 装载失败：${rulesetErr}`
        : guard.ok ? `规则 ${loaded.rules.length} 条${enabled}${errs}` : `规则 ${loaded.rules.length}/${guard.expected} 条 · 缺 ${guard.missing.join(', ')}${lack}${enabled}${errs}`,
    });

    const sc = selfCheck(loaded.rules);
    checks.push({ name: 'rules-selfcheck', ok: sc.failed === 0 && sc.rows.length > 0, critical: true, detail: `样例 ${sc.rows.length} 条 · 失败 ${sc.failed} 条${sc.rows.length === 0 ? '（无可校验样例）' : ''}` });

    const policyFile = str(a, 'policy') ?? (existsSync(join(cwd, 'seal.policy.json')) ? join(cwd, 'seal.policy.json') : undefined);
    const pol = loadPolicy(policyFile);
    // --manifest 与 check 同口径：显式给路径即按「清单须可装载」体检；装载失败并入 policy 项点名，不静默当「无清单」
    const manifestFile = str(a, 'manifest');
    const manifestErrors = manifestFile === undefined ? [] : loadToolsManifest(manifestFile).errors;
    checks.push({
      name: 'policy',
      ok: pol.errors.length === 0 && manifestErrors.length === 0,
      critical: pol.fatal.length > 0 || (manifestFile !== undefined && manifestErrors.length > 0),
      detail: `${policyFile === undefined ? '无 seal.policy.json，使用默认策略' : `${policyFile} · 错误 ${pol.errors.length} 条${pol.errors[0] === undefined ? '' : `：${pol.errors[0]}`}`}${manifestFile === undefined ? '' : ` · 清单 ${manifestFile}${manifestErrors.length === 0 ? ' 可装载' : ` 装载失败：${manifestErrors[0] ?? ''}`}`}`,
    });

    const ledgerFile = trailPath(cwd);
    const ledgerExists = existsSync(ledgerFile);
    const read = readRecordsDetailed(ledgerFile);
    const { ctx } = keyContext(io.env, cwd, io.stderr);
    const vr = verifyChain(read.records, ctx, { dropped: read.dropped.length });
    const emptyButPresent = ledgerExists && vr.status === 'insufficient';
    const traces = ledgerExists ? [] : trailTraces(cwd);
    const deleted = !ledgerExists && traces.length > 0;
    checks.push({
      name: 'trail',
      ok: vr.status === 'ok',
      critical: vr.status === 'tampered' || vr.status === 'unverifiable' || emptyButPresent,
      detail: ledgerExists
        ? `${vr.status} · ${read.records.length} 条 · 丢弃 ${read.dropped.length} 行 · ${vr.detail}${emptyButPresent ? ' · 账本存在但无可验证记录' : ''}`
        : deleted
          ? `账本不存在（与从未留痕不可区分）但有留痕痕迹线索（${traces.join('；')}）——不得记为 ok · ${vr.detail}`
          : `not-measured · 账本不存在（从未留痕或已被删除，二者不可区分）：未找到任何留痕痕迹，本次无法判定，不得记为 ok · ${vr.detail}`,
    });

    const residue: string[] = [];
    scan(cwd, '', 0, residue);
    checks.push({
      name: 'workspace-scan',
      ok: residue.length === 0,
      critical: false,
      detail: residue.length === 0 ? '无残留（lock/tmp/log/.DS_Store）' : `残留 ${residue.length} 处：${residue.slice(0, 5).join('，')}${residue.length > 5 ? ' …' : ''}`,
    });

    const rc = checks.some((c) => !c.ok && c.critical) ? 2 : 0;
    const ok = checks.every((c) => c.ok);

    if (has(a, 'json')) {
      io.stdout(`${jsonLine({ ok, rc, checks })}\n`);
      return rc;
    }

    const color = colorOn(io.env);
    const lines = checks.map((c) => {
      const mark = c.ok ? paint(color, 'green', '✔') : paint(color, c.critical ? 'red' : 'yellow', c.critical ? '✖' : '!');
      return `${mark} ${c.name.padEnd(16)} ${c.detail}`;
    });
    lines.push(ok ? paint(color, 'green', '体检全绿') : rc === 2 ? paint(color, 'red', '体检发现 critical 问题') : paint(color, 'yellow', '体检有告警（不拦截）'));
    io.stdout(`${lines.join('\n')}\n`);
    return rc;
  } catch (e) {
    io.stderr(`[seal] doctor 运行错误：${(e as Error).message}\n`);
    return 1;
  }
}

export const DOCTOR_SPEC: ArgSpec = {
  bool: ['json'],
  value: ['cwd', 'rules', 'policy', 'manifest'],
};
