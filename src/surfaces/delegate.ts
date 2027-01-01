// delegate — 委派面（首批降配）：继承比对 + 深度上限，无论结果都留委派日志 / delegation, always logged
import { fail, pass, type Surface, type SurfaceFinding } from './types.js';

/** 委派面 / delegate surface */
export const delegateSurface: Surface = {
  id: 'delegate', index: 15, name: '委派 / delegate',
  phases: { declare: true, check: true, record: true }, // 留痕段为 true：委派日志是本面存在的理由
  declare: (p) => (p.delegate.maxDepth >= 0 ? { ok: true, errors: [] } : { ok: false, errors: ['delegate.maxDepth 不能为负'] }),
  check: (input, ctx) => {
    // 未给出任何委派维度 = 该面未被触及，不产记录（委派日志只在真发生委派时写）
    // no delegation dimension provided → untouched, no record; the log exists only for real delegations
    if (input.parentAllows === undefined && input.childAllows === undefined && input.depth === undefined) return [];
    const parent = new Set(input.parentAllows ?? []);
    const child = input.childAllows ?? [];
    const depth = input.depth ?? 0;
    const escalated = child.filter((x) => !parent.has(x));
    const out: SurfaceFinding[] = [
      pass('delegate', 'delegate-log', `depth=${depth}`, `委派日志：depth=${depth}，子权限 ${child.length} 项`, `delegation log: depth=${depth}, ${child.length} child permissions`),
    ];
    if (escalated.length > 0) {
      out.push(fail('delegate', 'delegate-privilege-escalation', escalated.join(','), `子 Agent 权限超出父级：${escalated.join(',')}`, `child exceeds parent permissions: ${escalated.join(',')}`));
    }
    if (depth > ctx.policy.delegate.maxDepth) {
      out.push(fail('delegate', 'delegate-depth-exceeded', `depth=${depth}`, `委派深度 ${depth} 超上限 ${ctx.policy.delegate.maxDepth}`, `delegate depth ${depth} over limit ${ctx.policy.delegate.maxDepth}`));
    }
    return out;
  },
};
