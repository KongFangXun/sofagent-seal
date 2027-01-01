// cmd-trail — `seal trail`：纯读（含验链）与同账本的 --analyze 转发 / read-only ledger view, chain verify, analyze forward
// 账本是事实流：本命令只读不写；dropped 非空必须出现在输出里，否则证据损失会被绿态掩盖。
import { readRecordsDetailed, trailPath, type TrailReadResult } from '../trail/audit-history.js';
import { verifyChain } from '../trail/chain-kernel.js';
import { SURFACE_IDS, TRAIL_VERDICTS, type TrailRecord } from '../trail/types.js';
import { assertCwd, enumFlag, has, num, parseArgs, str, type ArgSpec } from './args.js';
import { keyContext } from './key.js';
import { colorOn, jsonLine, paint, table, type CmdIO } from './output.js';
import { cmdAnalyze } from './cmd-analyze.js';

/**
 * `--verify` 的退出码：只有 ok 才算验过。insufficient（空账本 / 不足 2 条）不是「通过」而是「没得验」—— 判 0 会让宿主把删账本当成洗绿 / Only `ok` maps to 0; tampered, unverifiable and
 * insufficient are all 2.
 */
const verifyRc = (status: string): number => (status === 'ok' ? 0 : 2);
/** 链状态 → 颜色（ok 绿 / tampered 红 / 其余黄）/ chain status to colour */
const toneOf = (status: string): 'green' | 'red' | 'yellow' => (status === 'ok' ? 'green' : status === 'tampered' ? 'red' : 'yellow');

/** 过滤链式记录：面/裁决精确匹配，limit 取最近 N 条 / filter then keep the newest N */
function select(rows: TrailRecord[], surface?: string, verdict?: string, limit?: number): TrailRecord[] {
  let out = rows;
  if (surface !== undefined) out = out.filter((r) => r.surface === surface);
  if (verdict !== undefined) out = out.filter((r) => r.verdict === verdict);
  if (limit !== undefined) out = limit === 0 ? [] : out.slice(-limit);
  return out;
}

/** `seal trail` / the trail command */
export function cmdTrail(argv: string[], io: CmdIO): number {
  const a = parseArgs(argv, TRAIL_SPEC);
  const cwd = str(a, 'cwd') ?? io.cwd;
  assertCwd(cwd);
  // --surface / --verdict 拼错不得静默返空集：空集会被宿主读成「该面 / 该裁决零记录」（洗证据）
  const surface = enumFlag(a, 'surface', SURFACE_IDS);
  const verdict = enumFlag(a, 'verdict', TRAIL_VERDICTS);
  const json = has(a, 'json');
  let read: TrailReadResult;
  try {
    read = readRecordsDetailed(trailPath(cwd));
  } catch (e) {
    io.stderr(`[seal] trail 读取失败：${(e as Error).message}\n`);
    return 1;
  }

  // 验链先算：`--verify` 与 `--analyze` 同时给时，链判定不能被 analyze 分支短路掉 / verify first
  const verify = has(a, 'verify');
  const analyze = has(a, 'analyze');
  // 转发给 analyze 时由它自己打密钥告警，这里不重复
  const { ctx } = keyContext(io.env, cwd, analyze ? null : io.stderr);
  const vr = verifyChain(read.records, ctx, { dropped: read.dropped.length });
  // 没得验也要出声：rc=2 之外必须让宿主知道原因不是篡改而是「无可验证记录」
  if (verify && vr.status === 'insufficient') {
    io.stderr(`[seal] 无可验证记录，不能视为通过（${vr.detail}）\n`);
  }

  // --analyze：同一份记录交给分析器，不再读盘 / hand the same records to analyze, no second read
  if (analyze) {
    // analyze 没注册 --surface/--verdict：这是模式内旗冲突（旗对 trail 合法、对 analyze 非法），属参数错——
    // 与「未知旗」同档 rc=1。只提示不拒会让只看 rc 的宿主把「过滤没做」读成「过滤后为空」。
    if (surface !== undefined || verdict !== undefined) {
      io.stderr('[seal] --analyze 不接 --surface/--verdict（analyze 只接 --limit 做范围）；要去掉这两个旗\n');
      return 1;
    }
    const forwarded = ['--cwd', cwd];
    if (json) forwarded.push('--json');
    const limitArg = str(a, 'limit');
    if (limitArg !== undefined) forwarded.push('--limit', limitArg);
    const rcAnalyze = cmdAnalyze(forwarded, io, read);
    if (!verify) return rcAnalyze;
    // 组合模式：链状态照旧出一行（json 模式不掺人读文本，靠 analyze 的 stats.chain）
    if (!json) {
      io.stdout(`验链：${paint(colorOn(io.env), toneOf(vr.status), vr.status)} · ${vr.checked} 条 · ${vr.detail}\n`);
    }
    return Math.max(rcAnalyze, verifyRc(vr.status));
  }

  const limit = num(a, 'limit');
  const rows = select(read.records, surface, verdict, limit);
  const color = colorOn(io.env);

  if (json) {
    // 首行恒为 header：空账本也要能被 head -1 管道消费
    io.stdout(`${jsonLine({
      type: 'header',
      version: 1,
      path: trailPath(cwd),
      records: rows.length,
      matched: select(read.records, surface, verdict).length,
      chain: vr.status,
      dropped: read.dropped.length,
    })}\n`);
    // 记录自带键先展开、`type` 最后落：记录里若混进 `type` 也覆盖不了内核的 'record'（与 record 侧白名单闸双保险）
    for (const r of rows) io.stdout(`${jsonLine({ ...r, type: 'record' })}\n`);
    return verify ? verifyRc(vr.status) : 0;
  }

  if (read.dropped.length > 0) {
    io.stdout(`${paint(color, 'yellow', '警告')}：账本有 ${read.dropped.length} 行撕裂尾行被丢弃（${read.dropped.map((d) => `第 ${d.line} 行 ${d.reason}`).join('，')}），长度不可信\n`);
  }
  if (rows.length === 0) {
    io.stdout(`账本为空或过滤后无记录：${trailPath(cwd)}\n`);
  } else {
    // seq 单元格 null-safe：账本行缺 seq 时 String(undefined) 会把字面 `undefined` 印进表；剥成空格位与 ts 同口径
    io.stdout(`${table([['seq', 'ts', 'surface', 'verdict', 'subject'], ...rows.map((r) => [String(r.seq ?? ''), r.ts, r.surface, r.verdict, r.subject])])}\n`);
  }

  if (has(a, 'verify')) {
    io.stdout(`验链：${paint(color, toneOf(vr.status), vr.status)} · ${vr.checked} 条 · ${vr.detail}\n`);
    if (vr.reasons.length > 0) io.stdout(`原因：${vr.reasons.join(', ')}${vr.index === undefined ? '' : ` · 首异常第 ${vr.index + 1} 条`}\n`);
    return verifyRc(vr.status);
  }
  return 0;
}

export const TRAIL_SPEC: ArgSpec = {
  bool: ['json', 'verify', 'analyze'],
  value: ['cwd', 'limit', 'surface', 'verdict'],
};
