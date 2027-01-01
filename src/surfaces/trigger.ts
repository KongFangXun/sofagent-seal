// trigger — 持久触发面：注册表比对（审计在写入时，危险动作在 Agent 离场后执行）/ persistent triggers
import { matchesPath } from '../manifest/tools-manifest.js';
import { declarable, fail, pass, type Surface, type SurfaceFinding } from './types.js';

/** 持久触发面 / trigger surface */
export const triggerSurface: Surface = {
  id: 'trigger', index: 16, name: '持久触发 / trigger',
  phases: { declare: true, check: true, record: true },
  declare: (p) => declarable(p.trigger.registry.map((r) => r.path)),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    // 空数组 = 已声明、零安装（与「未提供该键」区分）：不产 fail，但留一条 pass 记录
    // empty array = declared with zero installs (distinct from "not provided"): pass record, no fail
    if (input.triggerInstalls !== undefined && input.triggerInstalls.length === 0) {
      out.push(pass('trigger', 'trigger-none', 'installs:0', '已声明触发器安装列表为空', 'declared trigger install list is empty'));
    }
    for (const t of input.triggerInstalls ?? []) {
      const ok = ctx.policy.trigger.registry.some((r) => r.kind === t.kind && matchesPath(r.path, t.path));
      if (!ok) {
        out.push(fail('trigger', 'trigger-unregistered', `${t.kind}:${t.path}`, `未登记触发器：${t.kind}:${t.path}`, `unregistered trigger: ${t.kind}:${t.path}`));
      }
    }
    if ((input.triggerInstalls ?? []).length > 0 && out.length === 0) {
      out.push(pass('trigger', 'trigger-registered', `installs:${input.triggerInstalls?.length ?? 0}`, `触发器安装全部登记在册`, `all trigger installs are registered`));
    }
    return out;
  },
};
