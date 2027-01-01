// surfaces/types — 面契约：输入 · 判定 · 上下文 · 记录体 / the surface contract: input, finding, context, trail body
// 面只做「声明—比对—留痕」骨架；判定逻辑一律调 rules，本件不放任何法条。

import type { FileStatus } from '../base/diff-parser.js';
import { compileGlob } from '../base/scope.js';
import type { SealPolicy, ToolsManifest } from '../manifest/types.js';
import type { RuleSet } from '../rules/types.js';
import type { ChainFields, SurfaceId, TrailRecord, TrailVerdict } from '../trail/types.js';

/** diff 侧的一个文件（面无需自己解析 patch）/ one file on the diff side */
export interface AuditFile {
  path: string;
  oldPath?: string | null;   // 改名前的旧路径（renamed 才有）
  status: FileStatus;
  binary?: boolean;          // git 判二进制（含 .gitattributes -diff 伪装形态）
  oversized?: boolean;       // 合成头：超体积纯文本（非 git 真二进制，不得定性成 -diff 伪装）
  added: Array<{ no: number; text: string }>;    // 新增行（带新文件行号）
  removed: Array<{ no: number; text: string }>;  // 删除行（带旧文件行号）
}

/** 一次审计的事实输入：缺项即「该面未被触达」，不是「通过」 / facts of one audit run */
export interface AuditInput {
  files?: AuditFile[]; reads?: string[]; writes?: string[]; memoryKeys?: string[];
  tool?: { name: string; args?: Record<string, unknown> };
  command?: string; host?: string; port?: number | null; text?: string;
  mode?: string; counters?: Record<string, number>;
  actor?: string; taskId?: string;
  parentAllows?: string[]; childAllows?: string[]; depth?: number;
  triggerInstalls?: Array<{ kind: string; path: string }>;
  now?: string;
}

/** 一条面判定；detail 供 data 面记四维（可选，不破坏契约）/ one surface finding */
export interface SurfaceFinding {
  surface: SurfaceId; verdict: TrailVerdict;
  code: string; subject: string; line?: number; ruleId?: string; detail?: string;
  message: { zh: string; en: string };
}

/** 面运行上下文：策略 + 规则集 + 清单 + 工作目录 / what a surface may read */
export interface SurfaceContext { policy: SealPolicy; ruleset?: RuleSet; manifest: ToolsManifest | null; cwd: string }

/** 面本体：三段式声明 + 两个入口 / a surface: phase flags plus declare and check */
export interface Surface {
  id: SurfaceId; index: number; name: string;
  phases: { declare: boolean; check: boolean; record: boolean };
  declare(policy: SealPolicy): { ok: boolean; errors: string[] };
  check(input: AuditInput, ctx: SurfaceContext): SurfaceFinding[];
}

/** 待入链的记录体：链字段与 seq 由内核补 / body to be sealed; kernel adds chain fields and seq */
export type TrailBody = Omit<TrailRecord, keyof ChainFields | 'seq'>;
/** 单面声明结果 / one surface's declaration result */
export interface SurfaceDeclare { id: SurfaceId; ok: boolean; errors: string[] }

/** 跑批结果：ran=声明通过并执行过的面，covered=产出了判定或记录的面（未触及不计）/ batch result */
export interface SurfaceRunResult {
  findings: SurfaceFinding[]; records: TrailBody[];
  declares: SurfaceDeclare[]; ran: SurfaceId[]; covered: SurfaceId[];
}

/** 判定 → 记录体；ts 取 input.now（缺省当前时刻，测试可钉死）/ finding → trail body */
export function recordFrom(f: SurfaceFinding, input: AuditInput): TrailBody {
  const body: TrailBody = {
    ts: input.now ?? new Date().toISOString(),
    surface: f.surface, action: 'check', subject: f.subject, verdict: f.verdict,
    detail: f.detail ?? f.message.zh,
  };
  if (f.ruleId !== undefined) body.ruleId = f.ruleId;
  if (input.actor !== undefined) body.actor = input.actor;
  if (input.taskId !== undefined) body.taskId = input.taskId;
  return body;
}

type Extra = { ruleId?: string; line?: number; detail?: string };

/** 判定构造器：16 面共用，保证 code/subject/双语 message 三件齐 / finding factory */
export function finding(surface: SurfaceId, verdict: TrailVerdict, code: string, subject: string, zh: string, en: string, extra: Extra = {}): SurfaceFinding {
  const f: SurfaceFinding = { surface, verdict, code, subject, message: { zh, en } };
  if (extra.ruleId !== undefined) f.ruleId = extra.ruleId;
  if (extra.line !== undefined) f.line = extra.line;
  if (extra.detail !== undefined) f.detail = extra.detail;
  return f;
}

/** fail / warn / pass 三个快捷构造（blocked 可由 finding 传入）：省掉重复传 verdict / shortcuts */
export const fail = (s: SurfaceId, c: string, sub: string, zh: string, en: string, x: Extra = {}): SurfaceFinding => finding(s, 'fail', c, sub, zh, en, x);
export const warn = (s: SurfaceId, c: string, sub: string, zh: string, en: string, x: Extra = {}): SurfaceFinding => finding(s, 'warn', c, sub, zh, en, x);
export const pass = (s: SurfaceId, c: string, sub: string, zh: string, en: string, x: Extra = {}): SurfaceFinding => finding(s, 'pass', c, sub, zh, en, x);

/** 声明可解释性：正则或通配至少一种能编译，否则声明本身就是坏的 / declarations must be interpretable */
export function declarable(patterns: string[]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const p of patterns) {
    try { new RegExp(p, 'i'); } catch {
      try { compileGlob(p); } catch { errors.push(`无法解释的声明模式：${p}`); }
    }
  }
  return { ok: errors.length === 0, errors };
}
