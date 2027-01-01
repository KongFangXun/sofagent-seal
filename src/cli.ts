// cli — 入口：argv → 命令分发 → 退出码；判定与 IO 全在下游模块 / dispatcher only
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { cmdAnalyze, ANALYZE_SPEC } from './cli/cmd-analyze.js';
import { cmdCheck, CHECK_SPEC } from './cli/cmd-check.js';
import { cmdDoctor, DOCTOR_SPEC } from './cli/cmd-doctor.js';
import { cmdRecord, RECORD_SPEC } from './cli/cmd-record.js';
import { cmdTrail, TRAIL_SPEC } from './cli/cmd-trail.js';
import { cmdReconcile, RECONCILE_SPEC } from './reconcile.js';
import { renderHelp, versionOf } from './cli/help.js';
import { packageRoot } from './anchors/verify.js';
import type { ArgSpec } from './cli/args.js';
import type { CmdIO } from './cli/output.js';
/** 可注入 IO：测试免碰真 stdout / injectable IO surface for tests */
export interface CliIO { cwd?: string; stdout?: (s: string) => void; stderr?: (s: string) => void; stdin?: string; env?: Record<string, string | undefined>; }
const USAGE = `用法：seal <check|trail|analyze|doctor|record|reconcile> [选项]
  check 拦 diff（rc=2）· trail 读账本（--json/--verify/--analyze）· analyze 本地统计（--endpoint 可选）· doctor 体检 · record 显式事件落链（--event <json>）· reconcile 对账（--expect 清单 ↔ --actual trail --json；missing 非空 rc=1）`;
/** 跑一次命令，返回退出码（serve 通道为异步，返回 Promise）/ run one command and return its exit code */
export function run(argv: string[], io: CliIO = {}): number | Promise<number> {
  const [cmd, ...rest] = argv;
  const base: CmdIO = { cwd: io.cwd ?? process.cwd(), stdout: io.stdout ?? ((s) => { process.stdout.write(s); }), stderr: io.stderr ?? ((s) => { process.stderr.write(s); }), env: io.env ?? process.env, stdin: io.stdin };
  try {
    // 子命令 --help：由各自 ArgSpec 机械渲染，加旗不更新 help 会被一致性检查判红
    const SPECS: Record<string, ArgSpec> = { check: CHECK_SPEC, trail: TRAIL_SPEC, analyze: ANALYZE_SPEC, doctor: DOCTOR_SPEC, record: RECORD_SPEC, reconcile: RECONCILE_SPEC };
    if ((cmd === '--version' || cmd === '-v') && rest.length === 0) { base.stdout(`${versionOf(packageRoot())}\n`); return 0; }
    // 纯 help 才短路；混着别的旗标走正常解析（--help 按用法错误 rc=1），免得误传即跳过审计
    const alone = (x: string): boolean => x === '--help' || x === '-h' || x.startsWith('--help=');
    if (SPECS[cmd] !== undefined && rest.length === 1 && alone(rest[0] as string)) {
      if (cmd === 'reconcile') {
        base.stdout('用法: seal reconcile --expect <清单.jsonl> --actual <trail.jsonl>\n  --expect 应上链清单（每行 {subject, seq}）\n  --actual seal trail --json 导出（NDJSON）\n');
        return 0;
      }
      base.stdout(`${renderHelp(cmd, SPECS[cmd], packageRoot())}\n`); return 0;
    }
    if (SPECS[cmd] !== undefined && rest.some(alone)) throw new Error('--help 只能单独使用：seal <cmd> --help');
    switch (cmd) {
      case 'check': return cmdCheck(rest, base);
      case 'trail': return cmdTrail(rest, base);
      case 'analyze': return cmdAnalyze(rest, base);
      case 'doctor': return cmdDoctor(rest, base);
      case 'record': return cmdRecord(rest, base);
      case 'reconcile': return cmdReconcile(rest, base);
      case 'help': case '--help': case '-h': base.stdout(`${USAGE}\n`); return 0;
      default: base.stderr(`${USAGE}\n[seal] 未知命令：${cmd ?? '(空)'}\n`); return 1;
    }
  } catch (err) {
    // 解析/执行抛出（如未知旗）不得裸栈外泄，也不能让 rc 契约失效：一行错因 + rc=1
    const e = err as Error; base.stderr(`[seal] ${e.message}\n`);
    if (base.env.SEAL_DEBUG === '1' && typeof e.stack === 'string') base.stderr(`${e.stack}\n`);
    return 1;
  }
}
/** 主模块判定按 realpath 比：npm bin 是软链，argv[1] 与 import.meta.url 会不同 */
const isMain = (u: string): boolean => { const arg = process.argv[1]; if (arg === undefined) return false; try { return u === pathToFileURL(realpathSync(arg)).href; } catch { return false; } };
if (isMain(import.meta.url)) {
  const code = run(process.argv.slice(2));
  if (code instanceof Promise) code.then((c) => { process.exitCode = c; }).catch(() => { process.exitCode = 1; }); else process.exitCode = code;
}
