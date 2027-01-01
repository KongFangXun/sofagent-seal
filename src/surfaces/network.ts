// network — 网络面：有效白名单 = policy.network.hosts ∪ EGRESS 规则名单；空名单 = 全拒 / network egress
import { isRegexPrefixed } from '../base/wrapped.js';
import { matchesPath } from '../manifest/tools-manifest.js';
import { evaluateRule, normHost } from '../rules/engine.js';
import { fail, pass, type Surface } from './types.js';

/** 网络面 / network surface */
export const networkSurface: Surface = {
  id: 'network', index: 4, name: '网络 / network',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.network.hosts.every((h) => h !== '') ? { ok: true, errors: [] } : { ok: false, errors: ['network.hosts 不能含空串'] }),
  check: (input, ctx) => {
    if (input.host === undefined) return [];
    const host = input.host;
    const port = input.port ?? null;
    const off = new Set(ctx.ruleset?.disabled ?? []);
    const rules = (ctx.ruleset?.rules ?? []).filter((r) => r.target === 'host' && !off.has(r.id));
    const policyHosts = ctx.policy.network.hosts;
    // `re:` 声明不小写化：`\p{Lu}` 属性名对大小写敏感，小写后 `\p{lu}` 编不出 → 白名单全拒；host 侧仍由 normHost 归一
    const allowedByPolicy = policyHosts.some((m) => matchesPath(isRegexPrefixed(m) ? m : m.toLowerCase(), normHost(host)));
    const allowedByRule = rules.length > 0 && rules.every((r) => evaluateRule(r, { kind: 'host', host, port }) === null);
    if (policyHosts.length === 0 && rules.length === 0) {
      return [fail('network', 'egress-denied', `host:${host}`, `未声明出口白名单，按全拒处理：${host}`, `no egress allowlist declared, denying: ${host}`)];
    }
    if (allowedByPolicy || allowedByRule) {
      return [pass('network', 'egress-allowed', `host:${host}`, `出口在白名单内：${host}`, `egress allowed: ${host}`, { detail: `policy=${policyHosts.length}, rules=${rules.length}` })];
    }
    for (const r of rules) {
      const f = evaluateRule(r, { kind: 'host', host, port });
      if (f !== null) return [fail('network', 'egress-denied', f.where, f.message.zh, f.message.en, { ruleId: f.ruleId })];
    }
    return [fail('network', 'egress-denied', `host:${host}`, `出口不在白名单：${host}`, `egress not allowed: ${host}`)];
  },
};
