// command — 命令面：调 rules 的 command 规则，面内不重写法条 / command surface delegates to rules
import { evaluateRule } from '../rules/engine.js';
import { fail, pass, type Surface, type SurfaceFinding } from './types.js';

/** 命令面 / command surface */
export const commandSurface: Surface = {
  id: 'command', index: 3, name: '命令 / command',
  phases: { declare: true, check: true, record: true },
  declare: () => ({ ok: true, errors: [] }),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    if (input.command === undefined) return out;
    const command = input.command;
    const off = new Set(ctx.ruleset?.disabled ?? []);
    for (const rule of ctx.ruleset?.rules ?? []) {
      if (rule.target !== 'command' || off.has(rule.id)) continue;
      const f = evaluateRule(rule, { kind: 'command', command });
      if (f !== null) out.push(fail('command', 'command-blocked', f.where, f.message.zh, f.message.en, { ruleId: f.ruleId }));
    }
    // 无法条可依时「放行」是谎话：只有规则集在场且全不命中才留 pass / no rules means no verdict, not a pass
    if (out.length === 0 && ctx.ruleset !== undefined) {
      out.push(pass('command', 'command-allowed', 'command', `命令未命中任何法条：${command}`, `command hits no rule: ${command}`));
    }
    return out;
  },
};
