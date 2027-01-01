// rules-guard — 规则目录下限校验：缺件即拒，不静默降级
// / Rule-catalogue lower bound: refuse to grade when the catalogue is incomplete.
// 为什么要有这道闸 / Why this gate exists:
//   装载器对「目录里少了文件」是沉默的——errors 为空，rules 变少，于是所有路径规则一起消失，
//   check 对着一个没有 A1/A2 的世界吐「通过」。这不是配置问题，是把红洗成绿。
//   判据以包内目录为准（data/rules 是产品自带的完整目录），实装缺哪条就点名哪条。
import { join } from 'node:path';
import { loadRulesFromDir } from '../rules/loader.js';

/** 包内 data/rules 应有的规则条数硬下限：基准目录自身残缺时（少装一个文件）自比会同步缩——
 *  修前包内 rm a2.json 后 doctor 仍「规则 16 条 ✔」rc=0、check 对 AKIA 放行。改规则件数时同步此常量。 */
export const EXPECTED_RULES = 17;

export interface RulesGuard {
  ok: boolean;
  /** 期望条数 = EXPECTED_RULES 硬常量 / expected count */
  expected: number;
  /** 实装缺失的规则 id / rule ids missing from the loaded set */
  missing: string[];
  /** 包内基准目录自身低于硬下限的差额（>0 即包残缺）/ shortfall of the packaged catalogue itself */
  baseLacks: number;
}

/** 以包内 data/rules 为基准比对实装集合 / compare the loaded set against the packaged catalogue */
export function guardRules(actualIds: string[], pkgRoot: string): RulesGuard {
  const catalogue = loadRulesFromDir(join(pkgRoot, 'data', 'rules')).rules.map((r) => r.id);
  const have = new Set(actualIds);
  const missing = catalogue.filter((id) => !have.has(id));
  const baseLacks = Math.max(0, EXPECTED_RULES - catalogue.length);
  // 包内目录为空或低于硬下限时同样判不通过：没有完整基准就谈不上「完整」
  return { ok: baseLacks === 0 && missing.length === 0, expected: EXPECTED_RULES, missing, baseLacks };
}

/** 拼一条人能照着修的错误信息 / human-actionable message */
export function guardMessage(dir: string, actual: number, guard: RulesGuard): string {
  if (guard.baseLacks >= EXPECTED_RULES) return `规则目录为空（${dir}）：包内基准目录也读不到规则，拒绝出分`;
  const lacks = guard.missing.length > 0 ? `，缺 ${guard.missing.join(', ')}` : '';
  const base = guard.baseLacks > 0 ? `；包内基准目录自身残缺（${guard.expected - guard.baseLacks}/${guard.expected} 条），须重装完整包` : '';
  return `规则目录不完整（${dir}）：期望 ${guard.expected} 条，实装 ${actual} 条${lacks}${base}——规则缺失会让对应路径无人判，拒绝出分`;
}
