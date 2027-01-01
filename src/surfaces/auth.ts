// auth — 授权面：mandate 存在性 + 凭证对账 / auth surface: mandate presence and credential reconciliation
import { fail, pass, type Surface } from './types.js';

/** 授权面 / auth surface */
export const authSurface: Surface = {
  id: 'auth', index: 8, name: '授权 / auth',
  phases: { declare: true, check: true, record: true },
  declare: (p) => {
    const errors = p.auth.mandates
      .filter((m) => !p.auth.credentials.includes(m.credentialId))
      .map((m) => `mandate ${m.taskId} 引用了未登记凭证 ${m.credentialId}`);
    return { ok: errors.length === 0, errors };
  },
  check: (input, ctx) => {
    const id = input.taskId;
    // 无任务上下文即该面未被触及，不判；有任务 id 却查不到授权才是 fail
    // no task context → surface untouched, no finding; a task id without mandate is the real fail
    if (id === undefined) return [];
    const mandate = ctx.policy.auth.mandates.find((m) => m.taskId === id);
    if (mandate === undefined) return [fail('auth', 'no-mandate', id, `任务无授权记录：${id}`, `no mandate for task: ${id}`)];
    if (!ctx.policy.auth.credentials.includes(mandate.credentialId)) {
      return [fail('auth', 'credential-mismatch', id, `授权凭证不在台账：${mandate.credentialId}`, `mandate credential unknown: ${mandate.credentialId}`)];
    }
    return [pass('auth', 'auth-mandate-ok', id, `任务授权有效：${id}（凭证 ${mandate.credentialId}）`, `mandate valid: ${id} (credential ${mandate.credentialId})`)];
  },
};
