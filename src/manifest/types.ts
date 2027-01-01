// manifest/types — 声明文件的类型总表：策略与工具清单 / type surface for seal.policy.json and seal-tools.json
// 只放类型：默认值与解析住 policy，清单查找与合并住 tools-manifest。

import type { AuditScope } from '../base/scope.js';

/** 工具清单（seal-tools.json）：宿主声明「本任务只许调这些工具」 / tool allowlist declared by the host */
export interface ToolsManifest {
  version: number;              // 清单版本，整数 ≥1
  taskId?: string;              // 声明所属任务；缺省表示不绑定任务
  allow: string[];              // 工具名白名单：精确匹配，尾段 `:*` 为域级通配（`mcp:*`）
  inherit: 'merge' | 'replace'; // 与父级清单的合并方式：merge 取并集，replace 整体覆盖
  readAllow: string[];          // 读取面豁免（路径或正则）
  dir: string;                  // 清单所在目录（解析时回填）
}

/** 全量策略（seal.policy.json）：16 面各自的声明位 / the full policy, one declaration block per surface */
export interface SealPolicy {
  version: number;
  scope: AuditScope;
  read: { sensitive: string[]; readAllow: string[] };
  write: { protectedPaths: string[] };
  network: { hosts: string[] };
  tool: { manifestFile: string; requireManifest: boolean };
  output: { requireAttribution: boolean; ownerId: string };
  data: { classes: Array<{ name: string; paths: string[]; blockedTo: string[] }> };
  auth: { mandates: Array<{ taskId: string; credentialId: string }>; credentials: string[] };
  cadence: { maxCallsPerMinute: number; maxTokensPerTask: number };
  approval: { mode: 'allow-all' | 'readonly' | 'always-ask' | 'deny-all' };
  inject: { maxBytes: number };
  config: { shieldPaths: string[]; rulerPaths: string[] };
  memory: { keys: string[] };
  identity: { identities: Array<{ id: string }> };
  delegate: { maxDepth: number };
  trigger: { registry: Array<{ kind: string; path: string }> };
}

export { defaultPolicy, loadPolicy } from './policy.js'; // 契约把两函数列在 types 下：此处转出，实现在 policy.ts
