// rules/types — 规则判定的全类型契约 / full type contract for rule evaluation
// 规则是数据、引擎是纯函数：本件只放类型，零运行时代码，下游各段只依赖契约不依赖实现。

import type { FileStatus } from '../base/diff-parser.js';

export type Verdict = 'fail' | 'warn' | 'pass';
export type Priority = 'critical' | 'warning' | 'crutch';
export type RuleClass = '业务底线' | '工程规范' | '能力拐杖';
export type EvidenceMode = 'git-diff' | 'hybrid' | 'filesystem';
export type RuleType = 'path-pattern' | 'content-pattern' | 'token-pattern' | 'count-threshold' | 'list-membership' | 'enum-mode';
export type RuleTarget = 'diff-path' | 'added-content' | 'removed-content' | 'diff-stats' | 'command' | 'host' | 'tool' | 'text' | 'mode' | 'counter';

export interface Threshold { metric: string; op: '>' | '>=' | '<' | '<=' | '==' | '!='; value: number }

/**
 * 一条规则的完整声明。 匹配串文法按 target 三分：`diff-path`/`host`/`tool` 默认按通配（glob）解释， `added-content`/`removed-content`/`text` 默认按正则源码解释；要正则须显式写
 * `re:/body/flags`（语法见 docs/16-surfaces.md §6）。 `token-pattern` 的匹配串是 token 序列模式（见 ast.ts）。`flags` 里 `g`/`y` 被丢弃（.test 有状态）。
 */
export interface Rule {
  id: string;                 // 'A1' … 'A24', 'EGRESS', 'APPROVAL', 'SHELL', 'RATE'
  number: number;             // 全册唯一序号（loader 放行 1..99；与文件名和规则 ID 无关）
  name: string;               // 双语一行：「A1 不碰敏感 / no sensitive files」
  evidenceMode: EvidenceMode;
  ruleClass: RuleClass;
  priority: Priority;
  ruleType: RuleType;
  target: RuleTarget;
  match: string[];            // 任一命中即触发（OR）；target=host/tool 用通配，target=mode 用精确值
  exempt?: string[];          // 先行短路放行（regex 或通配）
  flags?: string;             // 默认 'i'
  threshold?: Threshold;      // 仅 count-threshold
  verdict: 'fail' | 'warn';
  examples: { match: string[]; notMatch: string[] };   // 必填，各 ≥2 条
  /** 内容规则是否对新增行做编码层扫描（base64/hex）；仅 target ∈ {added-content,removed-content,text} 生效 */
  decodeLayers?: boolean;
  justification: string;      // 为什么这条是机械可判（一句）
  owaspAsi?: string;
  mitreAtlas?: string;
}

export interface DiffStats { filesChanged: number; addedLines: number; removedLines: number; bytesAdded: number }

/** 单个文件的 diff 主体。`path` 取变更后路径；删除时即被删路径（`oldPath` 仍保留原值）。 */
export interface DiffSubject {
  kind: 'diff'; path: string; oldPath: string | null; status: FileStatus;
  added: Array<{ no: number; text: string }>; removed: Array<{ no: number; text: string }>;
  stats: DiffStats;
}
export interface StatsSubject { kind: 'diff-stats'; stats: DiffStats }
export interface TextSubject { kind: 'text'; text: string }
export interface CommandSubject { kind: 'command'; command: string; argv?: string[] }
export interface HostSubject { kind: 'host'; host: string; port: number | null }
export interface ToolSubject { kind: 'tool'; tool: string; args?: Record<string, unknown> }
export interface ModeSubject { kind: 'mode'; mode: string }
export interface CounterSubject { kind: 'counter'; metric: string; value: number }
export type Subject = DiffSubject | StatsSubject | TextSubject | CommandSubject | HostSubject | ToolSubject | ModeSubject | CounterSubject;

export interface Finding {
  ruleId: string; ruleName: string; ruleClass: RuleClass; priority: Priority;
  verdict: Exclude<Verdict, 'pass'>;
  where: string;              // 路径或「command」「host:xxx」等定位串
  line?: number;
  snippet?: string;           // 命中行原文截断 ≤160 字符
  message: { zh: string; en: string };
}

export interface RuleSet { name: string; version: number; rules: Rule[]; disabled: string[]; hash: string }

export interface RuleError { file: string; field: string; message: string }
