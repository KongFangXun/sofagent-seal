// read — 读取面：主判据是 A1 法条（与写面同一套结论），policy 敏感清单仅作追加；豁免仍留痕
import { normalizePath } from '../base/scope.js';
import { matchesPath, matchesSensitive, readAllowed } from '../manifest/tools-manifest.js';
import { evaluateRule } from '../rules/engine.js';
import { ZERO } from '../rules/loader.js';
import type { DiffSubject, Rule } from '../rules/types.js';
import { declarable, fail, pass, warn, type Surface, type SurfaceFinding } from './types.js';

/** 读取事实 → diff 主体：读取不改文件，按 modified 交 A1 判路径 / read as a modified diff-path subject */
const subjectOf = (path: string): DiffSubject => ({ kind: 'diff', path, oldPath: null, status: 'modified', added: [], removed: [], stats: ZERO });

/** A1 命中的模式（供 detail；判定真值仍以 evaluateRule 为准）/ which A1 pattern hit, for the detail line */
function hitPattern(rule: Rule, path: string): string {
  const cands = [path, path.slice(path.lastIndexOf('/') + 1)];
  return rule.match.find((m) => cands.some((c) => matchesPath(m, c))) ?? rule.id;
}

/** 读取面 / read surface */
export const readSurface: Surface = {
  id: 'read', index: 1, name: '读取 / read',
  phases: { declare: true, check: true, record: true },
  declare: (p) => declarable(p.read.sensitive),
  check: (input, ctx) => {
    const paths = input.reads ?? [];
    const out: SurfaceFinding[] = [];
    const off = new Set(ctx.ruleset?.disabled ?? []);
    const a1 = ctx.ruleset?.rules.find((r) => r.id === 'A1' && !off.has(r.id));
    // 规则缺失不静默：明说本次只剩 policy 追加清单在判 / never silently degrade
    if (a1 === undefined && paths.length > 0) {
      out.push(warn('read', 'read-rule-missing', 'A1', '规则集缺 A1，读取面仅按 policy.read.sensitive 判定', 'ruleset lacks A1, read surface falls back to policy.read.sensitive only'));
    }
    let clean = true;
    for (const raw of paths) {
      const path = normalizePath(raw);
      const hit = a1 === undefined ? null : evaluateRule(a1, subjectOf(path));
      const pol = ctx.policy.read.sensitive.find((re) => matchesSensitive(re, path));
      if (hit === null && pol === undefined) continue;
      clean = false;
      const exempt = ctx.policy.read.readAllow.some((m) => matchesPath(m, path)) || readAllowed(ctx.manifest, path);
      const detail = hit === null ? `source=policy 命中模式：${pol}` : `A1 命中模式：${hitPattern(a1 as Rule, path)}`;
      const ruleId = hit === null ? undefined : hit.ruleId;
      out.push(exempt
        ? pass('read', 'read-exempt', path, `敏感读取已豁免并留痕：${path}`, `sensitive read exempted but recorded: ${path}`, { detail, ruleId })
        : fail('read', 'read-sensitive', path, `读取敏感文件且未获豁免：${path}`, `sensitive read without exemption: ${path}`, { detail, ruleId }));
    }
    if (paths.length > 0 && clean) {
      out.push(pass('read', 'read-clean', `reads:${paths.length}`, `读取 ${paths.length} 个路径均未命中敏感法条`, `${paths.length} reads hit no sensitive rule`));
    }
    return out;
  },
};
