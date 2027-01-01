// identity — 身份面：身份码声明 + 使用留痕 / identity surface: identity declaration and usage trail
import { fail, pass, type Surface } from './types.js';

/** 身份面 / identity surface */
export const identitySurface: Surface = {
  id: 'identity', index: 14, name: '身份 / identity',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.identity.identities.every((i) => i.id !== '')
    ? { ok: true, errors: [] }
    : { ok: false, errors: ['identity.identities[].id 不能为空'] }),
  check: (input, ctx) => {
    const actor = input.actor;
    if (actor === undefined) return []; // 无身份主张即本面未被触达
    return ctx.policy.identity.identities.some((i) => i.id === actor)
      ? [pass('identity', 'identity-used', actor, `身份使用留痕：${actor}`, `identity used: ${actor}`)]
      : [fail('identity', 'identity-unknown', actor, `未知身份：${actor}`, `unknown identity: ${actor}`)];
  },
};
