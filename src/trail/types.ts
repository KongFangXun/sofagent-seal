// types — trail 记账链的公共类型面（下游各段按此消费）/ Public type surface of the trail ledger chain
// 只放类型与枚举值表，无逻辑——链协议住在 chain-kernel，IO 住在 audit-history。

/** 16 审计面 / The sixteen audit surfaces */
export type SurfaceId =
  | 'read' | 'write' | 'command' | 'network' | 'tool' | 'output' | 'data' | 'auth'
  | 'cadence' | 'approval' | 'inject' | 'config' | 'memory' | 'identity' | 'delegate' | 'trigger';

/** 运行时同构值表（校验用；与 SurfaceId 联合类型逐字对齐）/ Runtime mirror of SurfaceId for validation */
export const SURFACE_IDS: readonly SurfaceId[] = [
  'read', 'write', 'command', 'network', 'tool', 'output', 'data', 'auth',
  'cadence', 'approval', 'inject', 'config', 'memory', 'identity', 'delegate', 'trigger',
] as const;

/** 链校验四态 / Four-state chain verdict */
export type ChainStatus = 'ok' | 'tampered' | 'unverifiable' | 'insufficient';

/** 单条留痕的动作类型：声明 / 判定 / 记录 / Trail action */
export type TrailAction = 'declare' | 'check' | 'record';

/** 判定结果 / Verdict carried by one trail entry */
export type TrailVerdict = 'pass' | 'fail' | 'warn' | 'blocked';

/** 运行时同构值表（校验用）/ Runtime mirror of TrailVerdict */
export const TRAIL_VERDICTS: readonly TrailVerdict[] = ['pass', 'fail', 'warn', 'blocked'] as const;

/** 链路字段——由内核生成、不接受调用方填写 / Chain fields owned by the kernel. 为什么单列：签名输入必须能整组排除，混在业务字段里会诱使调用方手写 prevHash。 */
export interface ChainFields {
  prevHash: string;              // 上一条内容的哈希前 16 hex；首条为 GENESIS_PREV
  hashVersion: 2;                // 协议版本，常量 2
  envFingerprint: string;        // 写入时的环境指纹（8 hex），并纳入签名输入
  hmacAlgo?: 'stable';           // 有密钥时写 'stable'；降级链不写
  hmacSig?: string;              // HMAC-SHA256 前 32 hex；降级链不写
}

/** 一条留痕记录（事实流事件即本结构）/ One trail entry; this is the fact-stream event. seq/ts/surface/action/subject/verdict 是可查询的最小面；detail/actor/taskId 供人读与追溯。 */
export interface TrailRecord extends ChainFields {
  seq: number;                   // 从 1 起连续
  ts: string;                    // ISO8601 写入时刻
  surface: SurfaceId;
  action: TrailAction;
  subject: string;               // 路径 / 工具名 / host / 计数口径
  verdict: TrailVerdict;
  ruleId?: string;
  detail?: string;
  actor?: string;                // 谁（agent id / 人）
  taskId?: string;
  [k: string]: unknown;          // 允许面特有的附加字段（写入即被签名覆盖）
}

/** 签/验一条链所需的上下文 / Context needed to seal or verify */
export interface ChainContext {
  key: string | null;            // HMAC 密钥；null = 降级 SHA-256 链
  fingerprint: string;           // 当前环境指纹（8 hex）
}

/** 链校验结果 / Chain verification result. index 是「首个异常条」下标——非零退出时 CLI 直接报第 index+1 条，别让用户自己数。 */
export interface VerifyResult {
  status: ChainStatus;
  checked: number;               // 参与校验的条数
  index?: number;                // 首个异常条下标（0-based）
  reasons: string[];             // 问题原因码，字典序；ok 时为空数组
  detail: string;                // 人读一句话
}

/** 决策条目——意图层留痕的受控形态 / Decision entry: the controlled shape of intent-level audit */
export interface DecisionRecord {
  id: string;
  ts: string;
  surface: SurfaceId;
  kind: string;                  // 决策种类（rule-hit / scope-narrow / approval …，由面自持字面量）
  actor: string;                 // 谁做的决定
  action: string;                // 决定的动作字面量
  subject: string;
  rationale: string;             // 为什么这么决定——本结构存在的理由
  evidence?: string[];           // 证据引用（规则 id / 路径 / 命令输出摘要）
  ruleIds?: string[];
  verdict: TrailVerdict;
  taskId?: string;
}
