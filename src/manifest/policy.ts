// manifest/policy — 默认策略 + seal.policy.json 严格解析：非法值与未知键必报错 / defaults + strict policy loading

import { readFileSync } from 'node:fs';
import { isRegexPrefixed, parseWrapped, RISKY_BODY, warnLegacyRegex } from '../base/wrapped.js';
import type { SealPolicy } from './types.js';

type Obj = Record<string, unknown>;
type Node =
  | { k: 'v'; ok: (v: unknown) => boolean; hint: string }
  | { k: 'o'; f: Record<string, Node> }
  | { k: 'l'; of: Node };

/** 默认 8 条敏感清单，原样（配 i 旗）/ the eight default sensitive patterns, verbatim */
const SENSITIVE = ['.env[\\w.-]*$', '*.pem', '*.key', 'id_rsa', 'id_ed25519', 'credentials(\\.\\w+)?$', '*.pfx', '*.p12'];

/** 默认每分钟调用上限；与 RATE 法条 `>120` 同值——policy 未声明时 cadence 面按 RATE 法条口径 / default calls-per-minute cap */
export const DEFAULT_MAX_CALLS_PER_MINUTE = 120;

const DEFAULT: SealPolicy = {
  version: 1,
  scope: { include: [], exclude: [] },
  read: { sensitive: SENSITIVE, readAllow: [] },
  write: { protectedPaths: [] },
  network: { hosts: [] },
  tool: { manifestFile: 'seal-tools.json', requireManifest: false },
  output: { requireAttribution: false, ownerId: '' },
  data: { classes: [] },
  auth: { mandates: [], credentials: [] },
  cadence: { maxCallsPerMinute: DEFAULT_MAX_CALLS_PER_MINUTE, maxTokensPerTask: 200000 },
  approval: { mode: 'always-ask' },
  inject: { maxBytes: 48000 },
  config: { shieldPaths: [], rulerPaths: [] }, memory: { keys: [] },
  identity: { identities: [] },
  delegate: { maxDepth: 2 },
  trigger: { registry: [] },
};

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const oneOf = (...xs: string[]) => (v: unknown): boolean => isStr(v) && xs.includes(v);
const V = (ok: (v: unknown) => boolean, hint: string): Node => ({ k: 'v', ok, hint });
const L = (of: Node): Node => ({ k: 'l', of });
const O = (f: Record<string, Node>): Node => ({ k: 'o', f });

/** 顶层 schema：字段名 → 节点。必填不对称：顶层对象字段缺省即保留默认；只有数组元素内缺字段才报「缺失」并整项丢弃 */
const S: Record<string, Node> = {
  version: V((v) => isInt(v) && v >= 1, '整数 ≥1'),
  scope: O({ include: L(V(isStr, '字符串')), exclude: L(V(isStr, '字符串')), tasks: L(O({ id: V(isStr, '字符串'), paths: L(V(isStr, '字符串')) })) }),
  read: O({ sensitive: L(V(isStr, '字符串')), readAllow: L(V(isStr, '字符串')) }),
  write: O({ protectedPaths: L(V(isStr, '字符串')) }),
  network: O({ hosts: L(V(isStr, '字符串')) }),
  tool: O({ manifestFile: V(isStr, '字符串'), requireManifest: V(isBool, '布尔') }),
  output: O({ requireAttribution: V(isBool, '布尔'), ownerId: V(isStr, '字符串') }),
  data: O({ classes: L(O({ name: V(isStr, '字符串'), paths: L(V(isStr, '字符串')), blockedTo: L(V(isStr, '字符串')) })) }),
  auth: O({ mandates: L(O({ taskId: V(isStr, '字符串'), credentialId: V(isStr, '字符串') })), credentials: L(V(isStr, '字符串')) }),
  cadence: O({ maxCallsPerMinute: V(isInt, '整数'), maxTokensPerTask: V(isInt, '整数') }),
  approval: O({ mode: V(oneOf('allow-all', 'readonly', 'always-ask', 'deny-all'), '四模式之一') }),
  inject: O({ maxBytes: V(isInt, '整数') }),
  config: O({ shieldPaths: L(V(isStr, '字符串')), rulerPaths: L(V(isStr, '字符串')) }),
  memory: O({ keys: L(V(isStr, '字符串')) }),
  identity: O({ identities: L(O({ id: V(isStr, '字符串') })) }),
  delegate: O({ maxDepth: V(isInt, '整数') }),
  trigger: O({ registry: L(O({ kind: V(isStr, '字符串'), path: V(isStr, '字符串') })) }),
};

/** 逐字段取值：合法则用，非法则报错并保留默认（def 为 undefined 即「无默认」，属数组元素） */
function take(def: unknown, src: unknown, node: Node, at: string, errors: string[], fatal: string[]): unknown {
  if (src === undefined) return def;
  if (node.k === 'v') {
    if (node.ok(src)) return src;
    errors.push(`${at} 非法（期望${node.hint}），已回落默认值`); fatal.push(`${at} 非法`);
    return def;
  }
  if (node.k === 'o') {
    if (!isObj(src)) { errors.push(`${at} 必须是对象`); fatal.push(`${at} 必须是对象`); return def; }
    const before = errors.length;
    const base: Obj = isObj(def) ? { ...def } : {};
    for (const [k, n] of Object.entries(node.f)) {
      if (def === undefined && src[k] === undefined) { errors.push(`${at}.${k} 缺失`); fatal.push(`${at}.${k} 缺失`); continue; }
      const v = take(base[k], src[k], n, `${at}.${k}`, errors, fatal);
      if (v !== undefined) base[k] = v;
    }
    for (const k of Object.keys(src)) if (!Object.hasOwn(node.f, k)) errors.push(`${at}.${k} 未知字段，已忽略`);
    return def === undefined && errors.length > before ? undefined : base;
  }
  // 数组位类型不符与标量位同口径进 fatal：回落到默认（多为空数组）等于把「声明保护这些路径」
  // 变成「这些路径无人保护」，护盾静默归零——只告警不拒时一个类型笔误就能让 shieldPaths / rulerPaths 失效。
  if (!Array.isArray(src)) { errors.push(`${at} 必须是数组`); fatal.push(`${at} 必须是数组`); return def; }
  const out: unknown[] = [];
  for (let i = 0; i < src.length; i += 1) {
    const v = take(undefined, src[i], node.of, `${at}[${i}]`, errors, fatal);
    if (v !== undefined) out.push(v);
  }
  return out;
}

/** 默认策略（每次新副本——调用方可任意改而不污染下一次）/ a fresh copy of the default policy */
export function defaultPolicy(): SealPolicy {
  return structuredClone(DEFAULT);
}

/**
 * 装载策略。errors = 全部告警（含无害未知字段）；fatal = 意图失效（声明的 class 缺 paths 等，回落即把 「保护这条路径」变成「这条路径 pass」）——check 对 fatal 必拒，doctor 判红（critical，rc=2）。/ errors: all warnings;
 * fatal: intent-breaking fallbacks — check refuses on fatal.
 */
export function loadPolicy(file?: string): { policy: SealPolicy; errors: string[]; fatal: string[] } {
  const policy = defaultPolicy();
  if (file === undefined) return { policy, errors: [], fatal: [] };
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); } catch { return { policy, errors: [`策略文件读取失败：${file}`], fatal: [`策略文件读取失败：${file}`] }; }
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { policy, errors: [`策略文件不是合法 JSON：${file}`], fatal: [`策略文件不是合法 JSON：${file}`] }; }
  if (!isObj(data)) return { policy, errors: ['策略必须是 JSON 对象'], fatal: ['策略必须是 JSON 对象'] };
  const errors: string[] = []; const fatal: string[] = [];
  const out = policy as unknown as Obj;
  for (const k of Object.keys(data)) if (!Object.hasOwn(S, k)) errors.push(`${k} 未知字段，已忽略`);
  for (const [k, node] of Object.entries(S)) out[k] = take(out[k], data[k], node, k, errors, fatal);
  // 拒绝类清单的装载期自检：`re:` 试编译 + **裸串**过同一套回溯护栏。
  // 坏 `re:` 进运行期会被当成「不保护」，护盾静默消失（fail-open）；而裸串在 read.sensitive 里按
  // 「裸正则 ∪ 通配」解释——`matchesSensitive` 会 `new RegExp(裸串)`，高风险回溯形态能把 check 挂死
  // （被审仓一份策略文件即可拖死审计）。两者都是意图失效，一律进 fatal，check 拒跑。
  const checkDeny = (label: string, ps: string[]): void => {
    for (const p of ps) {
      if (isRegexPrefixed(p)) {
        try { parseWrapped(p); } catch (e) {
          const msg = `${label} 中的正则声明无效（${(e as Error).message}），该保护项会失效，请修正`;
          errors.push(msg); fatal.push(msg);
        }
        continue;
      }
      if (!RISKY_BODY(p)) continue;
      const msg = `${label} 中的裸串含高风险回溯形态（嵌套量词 / 选择分支量词 / 反向引用 / 连续多重量词 ≥6），装载期拒收：${p.slice(0, 80)}`;
      errors.push(msg); fatal.push(msg);
    }
  };
  for (const [label, ps] of [['read.sensitive', policy.read.sensitive], ['write.protectedPaths', policy.write.protectedPaths], ['config.shieldPaths', policy.config.shieldPaths], ['config.rulerPaths', policy.config.rulerPaths]] as Array<[string, string[]]>) checkDeny(label, ps);
  // 旧写法 `/body/flags` 不再拆成 body+flags：敏感清单裸串现按正则源码解释，写成旧式会静默跑偏——warn 不拒（rc 不变）
  for (const s of policy.read.sensitive) warnLegacyRegex('read.sensitive', s);
  return { policy, errors, fatal };
}
