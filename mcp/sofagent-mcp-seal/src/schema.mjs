// schema.mjs — MCP 工具定义与入参校验的单一事实源
// `tools/list` 的 inputSchema 与 `tools/call` 的入参校验 / argv 组装都从本件读，壳内不写第二份字段表。
// 只读壳：不暴露 `record` 写链命令与 `doctor`；`check` 永不透传 `--record`。

const STRING = 'string';
const BOOLEAN = 'boolean';
const NUMBER = 'number';
const STRINGS = 'strings';

/** @type {Record<string, {kind: string, desc: string}>} */
const CHECK_FIELDS = {
  cwd: { kind: STRING, desc: '被审仓根目录（缺省取壳进程工作目录）' },
  diff: { kind: STRING, desc: 'diff 范围（git ref / range），与 --staged / --diff-file 互斥口径同 CLI' },
  staged: { kind: BOOLEAN, desc: '审暂存区（staged diff）' },
  'diff-file': { kind: STRING, desc: '从给定 diff 文件读 diff；CLI 下 `-` 表示 stdin，但 MCP 面无调用方 stdin 通道，传 `-` 立即 EOF 读空输入并按零覆盖 rc=2 返回' },
  actor: { kind: STRING, desc: '行为人标识（事实旗）' },
  mode: { kind: STRING, desc: '审计模式（事实旗）' },
  task: { kind: STRING, desc: '任务标识（事实旗）' },
  command: { kind: STRING, desc: '触发命令（事实旗，单值）' },
  host: { kind: STRING, desc: '主机标识（事实旗）' },
  'emit-text': { kind: STRING, desc: '事实：出站文本（喂输出面归属与注入面字节预算）' },
  policy: { kind: STRING, desc: '策略文件路径' },
  rules: { kind: STRING, desc: '规则目录路径' },
  manifest: { kind: STRING, desc: '工具清单文件路径' },
  read: { kind: STRINGS, desc: '声明读取路径（多值）' },
  write: { kind: STRINGS, desc: '声明写入路径（多值）' },
  tool: { kind: STRINGS, desc: '声明调用工具（多值）' },
  trigger: { kind: STRINGS, desc: '声明触发面（多值）' },
  'memory-key': { kind: STRINGS, desc: '声明记忆键（多值）' },
};

/** @type {Record<string, {kind: string, desc: string}>} */
const TRAIL_FIELDS = {
  cwd: { kind: STRING, desc: '被审仓根目录（缺省取壳进程工作目录）' },
  verify: { kind: BOOLEAN, desc: '验链：只有 chain=ok 才判通过' },
  limit: { kind: NUMBER, desc: '只取最近 N 条记录' },
  surface: { kind: STRING, desc: '按审计面精确过滤' },
  verdict: { kind: STRING, desc: '按裁决值精确过滤（pass/fail/warn/blocked）' },
};

function inputSchemaFrom(fields) {
  const properties = {};
  for (const [key, def] of Object.entries(fields)) {
    if (def.kind === STRINGS) {
      properties[key] = { type: 'array', items: { type: 'string' }, description: def.desc };
    } else if (def.kind === BOOLEAN) {
      properties[key] = { type: 'boolean', description: def.desc };
    } else if (def.kind === NUMBER) {
      properties[key] = { type: 'integer', minimum: 0, description: def.desc };
    } else {
      properties[key] = { type: 'string', description: def.desc };
    }
  }
  return { type: 'object', properties, additionalProperties: false };
}

/** 工具正本：name 逐字固定；cliCommand 对应仓内 CLI 子命令。 */
export const TOOLS = [
  {
    name: 'check',
    cliCommand: 'check',
    description: 'Run seal check against the git diff; read-only (never passes --record). Returns the CLI --json audit readout. / 对 git diff 跑 seal check，只读不透传 --record，回传 CLI --json 审计读数。',
    fields: CHECK_FIELDS,
    inputSchema: inputSchemaFrom(CHECK_FIELDS),
  },
  {
    name: 'trail',
    cliCommand: 'trail',
    description: 'Read the seal ledger (NDJSON header + records), optionally verifying the chain. Read-only. / 读 seal 账本（header + 记录数组），可选验链，只读。',
    fields: TRAIL_FIELDS,
    inputSchema: inputSchemaFrom(TRAIL_FIELDS),
  },
];

export function toolByName(name) {
  return TOOLS.find((t) => t.name === name) ?? null;
}

/**
 * 入参校验：缺字段放行；类型错 / 空串 / 未知键 → 抛 -32602 错误（不 spawn 子进程）。
 * @param {typeof TOOLS[number]} tool
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
export function validateArgs(tool, raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw rpcError(-32602, 'INVALID_ARGUMENTS', 'arguments 须为对象');
  }
  const input = /** @type {Record<string, unknown>} */ (raw);
  const unknown = Object.keys(input).filter((k) => !Object.hasOwn(tool.fields, k));
  if (unknown.length > 0) {
    throw rpcError(-32602, 'UNKNOWN_ARGUMENT', `未知入参：${unknown.join(', ')}`);
  }
  const out = {};
  for (const [key, def] of Object.entries(tool.fields)) {
    if (!Object.hasOwn(input, key)) continue;
    const v = input[key];
    if (def.kind === STRING) {
      if (typeof v !== 'string' || v.trim().length === 0) {
        throw rpcError(-32602, 'INVALID_ARGUMENT', `入参 ${key} 须为非空字符串`);
      }
      out[key] = v;
    } else if (def.kind === BOOLEAN) {
      if (typeof v !== 'boolean') {
        throw rpcError(-32602, 'INVALID_ARGUMENT', `入参 ${key} 须为布尔值`);
      }
      out[key] = v;
    } else if (def.kind === NUMBER) {
      if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v < 0) {
        throw rpcError(-32602, 'INVALID_ARGUMENT', `入参 ${key} 须为非负整数`);
      }
      out[key] = v;
    } else if (def.kind === STRINGS) {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim().length > 0)) {
        throw rpcError(-32602, 'INVALID_ARGUMENT', `入参 ${key} 须为非空字符串数组`);
      }
      out[key] = v;
    }
  }
  return out;
}

/** 校验后的入参 → CLI argv（旗标名与 CLI 注册名逐字一致）。 */
export function buildArgv(tool, args) {
  const argv = [];
  for (const [key, def] of Object.entries(tool.fields)) {
    if (!Object.hasOwn(args, key)) continue;
    const v = args[key];
    if (def.kind === BOOLEAN) {
      if (v) argv.push(`--${key}`);
    } else if (def.kind === STRING || def.kind === NUMBER) {
      if (typeof v === 'string' && v.startsWith('--')) argv.push(`--${key}=${v}`);
      else argv.push(`--${key}`, String(v));
    } else if (def.kind === STRINGS) {
      for (const item of v) {
        if (item.startsWith('--')) argv.push(`--${key}=${item}`);
        else argv.push(`--${key}`, item);
      }
    }
  }
  return argv;
}

function rpcError(code, reason, message) {
  const e = new Error(message);
  e.code = code;
  e.data = { reason, message };
  return e;
}
