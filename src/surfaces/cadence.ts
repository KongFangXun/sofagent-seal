// cadence — 节奏面：阈值取自 RATE 法条（metric/op/value），规则缺省时回落 policy.cadence
import { DEFAULT_MAX_CALLS_PER_MINUTE } from '../manifest/policy.js';
import type { Threshold } from '../rules/types.js';
import { fail, pass, type Surface, type SurfaceFinding } from './types.js';

const compare = (v: number, op: Threshold['op'], t: number): boolean =>
  op === '>' ? v > t : op === '>=' ? v >= t : op === '<' ? v < t : op === '<=' ? v <= t : op === '==' ? v === t : v !== t;
/**
 * 节奏面 / cadence surface。 阈值优先级：policy.cadence 是**用户声明**，优先于 RATE 法条的默认值（`>120` 只是 data 面兜底）—— 此前 RATE 命中即接管，policy 写 30 实际按 120 放行，声明形同虚设。policy
 * 未声明（=默认 120）时才用 RATE 的 metric/op。
 */
export const cadenceSurface: Surface = {
  id: 'cadence', index: 9, name: '节奏 / cadence',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.cadence.maxCallsPerMinute > 0 && p.cadence.maxTokensPerTask > 0
    ? { ok: true, errors: [] }
    : { ok: false, errors: ['节奏预算必须为正整数'] }),
  check: (input, ctx) => {
    const counts = input.counters ?? {};
    if (Object.keys(counts).length === 0) return [];
    const out: SurfaceFinding[] = [];
    const off = new Set(ctx.ruleset?.disabled ?? []);
    const rate = ctx.ruleset?.rules.find((r) => r.id === 'RATE' && !off.has(r.id));
    const t = rate?.threshold;
    const cap = ctx.policy.cadence;
    // 用户在 policy 里收紧/放宽了 calls-per-minute（≠ 默认 120）→ 以 policy 为准；否则沿用 RATE 法条（可换 metric/op）
    const policyOwns = t !== undefined && t.metric === 'calls-per-minute' && cap.maxCallsPerMinute !== DEFAULT_MAX_CALLS_PER_MINUTE;
    if (t !== undefined && !policyOwns) {
      const v = counts[t.metric] ?? 0;
      if (compare(v, t.op, t.value)) {
        out.push(fail('cadence', 'budget-exceeded', `counter:${t.metric}`, `${t.metric}=${v} 超 RATE 阈值 ${t.op}${t.value}`, `${t.metric}=${v} over RATE threshold ${t.op}${t.value}`, { ruleId: rate?.id }));
      }
    } else {
      const calls = counts['calls-per-minute'] ?? 0;
      const tokens = counts['tokens-per-task'] ?? 0;
      if (calls > cap.maxCallsPerMinute) {
        out.push(fail('cadence', 'budget-exceeded', 'counter:calls-per-minute', `每分钟调用 ${calls} 次超预算 ${cap.maxCallsPerMinute}`, `${calls} calls/min over budget ${cap.maxCallsPerMinute}`));
      }
      if (tokens > cap.maxTokensPerTask) {
        out.push(fail('cadence', 'budget-exceeded', 'counter:tokens-per-task', `单任务 ${tokens} token 超预算 ${cap.maxTokensPerTask}`, `${tokens} tokens/task over budget ${cap.maxTokensPerTask}`));
      }
    }
    if (out.length === 0) {
      const spec = t === undefined || policyOwns ? `policy:${cap.maxCallsPerMinute}` : `${t.metric}${t.op}${t.value}`;
      out.push(pass('cadence', 'cadence-ok', `counters:${Object.keys(counts).length}`, `计数在预算内（阈值 ${spec}）`, `counters within budget (threshold ${spec})`));
    }
    return out;
  },
};
