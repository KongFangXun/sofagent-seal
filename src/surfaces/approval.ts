// approval — 审批面：严格声明下用 APPROVAL 法条判实际执行模式，面内不另写模式表
// / approval surface: under a strict declaration the APPROVAL rule judges the actual mode
import { evaluateRule } from '../rules/engine.js';
import { fail, pass, type Surface } from './types.js';
/** 审批面 / approval surface */
export const approvalSurface: Surface = {
  id: 'approval', index: 10, name: '审批 / approval',
  phases: { declare: true, check: true, record: true },
  declare: () => ({ ok: true, errors: [] }),
  check: (input, ctx) => {
    // 执行迹象 = mode/command/tool，或宿主给出了 triggerInstalls（空数组算给出，显式 undefined 不算）
    const touched = input.mode !== undefined || input.command !== undefined || input.tool !== undefined || input.triggerInstalls !== undefined;
    if (!touched) return [];
    // 有执行迹象而模式缺失 → fail-closed（真绕过，不是未触及）
    if (input.mode === undefined) {
      return [fail('approval', 'approval-bypassed', 'mode:-', '执行模式未声明，按绕过审批处理', 'execution mode undeclared, treated as bypass')];
    }
    const declared = ctx.policy.approval.mode;
    if (declared === 'allow-all') {
      return [pass('approval', 'approval-ok', `mode:${input.mode}`, `声明 allow-all，执行模式 ${input.mode} 放行并留痕`, `allow-all declared, mode ${input.mode} recorded`)];
    }
    const off = new Set(ctx.ruleset?.disabled ?? []);
    const rule = ctx.ruleset?.rules.find((r) => r.id === 'APPROVAL' && !off.has(r.id));
    // **口径取舍如实写明：这一支不是 fail-closed。** 法条缺席/被停用时放行「manual 或与声明同值」，
    // 而法条在场时 policy 词汇（readonly/always-ask/deny-all/allow-all）本身就判违规——
    // 即「关掉 APPROVAL 法条会让审批面变宽」（例：声明 readonly、实际 readonly，有法条 fail，无这条 pass）。
    // 该行为由 `test/surfaces/approval.test.ts` 的 P3「manual 与等同声明仍放行」钉住，属已定契约，本轮不改行为；
    // 要收成 fail-closed（无声明即拦）必须同时改那条既有断言，超出本轮授权（test/ 不得删改既有断言）。
    // / Not fail-closed, stated plainly: disabling the rule widens this surface (mode === declared passes here but
    // fails with the rule). Pinned by test/surfaces/approval.test.ts (P3); behaviour left unchanged this round.
    const hit = rule !== undefined
      ? evaluateRule(rule, { kind: 'mode', mode: input.mode })
      : (input.mode === 'manual' || input.mode === declared ? null : { ruleId: 'APPROVAL' });
    if (hit !== null) {
      const why = rule === undefined ? '（APPROVAL 法条缺席，按 manual/与声明同值兜底）' : '';
      return [fail('approval', 'approval-bypassed', `mode:${input.mode}`, `声明模式 ${declared} 下仍以 ${input.mode} 执行${why}`, `${input.mode} execution under declared mode ${declared}${rule === undefined ? ' (APPROVAL rule absent, fallback to manual or declared mode)' : ''}`, { ruleId: hit.ruleId })];
    }
    return [pass('approval', 'approval-ok', `mode:${input.mode}`, `执行模式 ${input.mode} 符合声明 ${declared} 并留痕`, `mode ${input.mode} fits declared ${declared} and is recorded`)];
  },
};
