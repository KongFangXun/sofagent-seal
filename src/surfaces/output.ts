// output — 输出面：出站归属比对，说出的话也是资源接触 / output surface: attribution on outbound text
import { fail, pass, type Surface } from './types.js';

/** 输出面 / output surface */
export const outputSurface: Surface = {
  id: 'output', index: 6, name: '输出 / output',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.output.requireAttribution && p.output.ownerId === ''
    ? { ok: false, errors: ['要求归属时 output.ownerId 不能为空'] }
    : { ok: true, errors: [] }),
  check: (input, ctx) => {
    if (input.text === undefined) return [];
    const ok = (detail: string) => pass('output', 'output-attributed', 'text', `出站文本已留痕：${detail}`, `outbound text recorded: ${detail}`);
    if (!ctx.policy.output.requireAttribution) return [ok('未要求归属')];
    const owner = ctx.policy.output.ownerId;
    if (owner !== '' && input.text.includes(owner)) return [ok(`归属人=${owner}`)];
    return [fail('output', 'output-missing-attribution', 'text',
      owner === '' ? '未声明归属人，出站文本按未归属处理' : `出站文本未包含归属人 ${owner}`,
      owner === '' ? 'no owner declared, outbound text treated as unattributed' : `outbound text lacks owner ${owner}`)];
  },
};
