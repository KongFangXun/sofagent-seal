// inject — 注入面：字节预算 + 体量留痕（上下文不撑爆）/ inject surface: byte budget with volume trail
import { fail, pass, type Surface } from './types.js';

/** 注入面 / inject surface */
export const injectSurface: Surface = {
  id: 'inject', index: 11, name: '注入 / inject',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.inject.maxBytes > 0 ? { ok: true, errors: [] } : { ok: false, errors: ['inject.maxBytes 必须为正整数'] }),
  check: (input, ctx) => {
    if (input.text === undefined) return [];
    const bytes = Buffer.byteLength(input.text, 'utf8');
    const max = ctx.policy.inject.maxBytes;
    return bytes > max
      ? [fail('inject', 'inject-over-budget', 'prompt', `注入体 ${bytes}B 超预算 ${max}B`, `injected payload ${bytes}B over budget ${max}B`)]
      : [pass('inject', 'inject-within-budget', 'prompt', `注入体 ${bytes}B 在预算内`, `injected payload ${bytes}B within budget`)];
  },
};
