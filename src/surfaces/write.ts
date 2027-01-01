// write — 文件写面：scope 比对 + 跨任务越权 + 受保护路径 + diff 规则簇（a 系机械子集 + A9 告警层）
// 规则簇：ctx.ruleset 缺省 = 规则簇不参与；配置错误由 doctor 兜，不在此处静默当成全绿。
import { inScope, normalizePath, taskOf } from '../base/scope.js';
import { matchesPath } from '../manifest/tools-manifest.js';
import { evaluateRule } from '../rules/engine.js';
import type { DiffStats, DiffSubject, Finding, Rule, Subject } from '../rules/types.js';
import { declarable, fail, pass, warn, type AuditFile, type Surface, type SurfaceFinding } from './types.js';

const DIFF_TARGETS = new Set(['diff-path', 'added-content', 'removed-content']);
/** 整批汇总：批量阈值只判一次，不随文件数重复 / whole-batch stats */
function batchStats(files: AuditFile[]): DiffStats {
  let addedLines = 0;
  let removedLines = 0;
  let bytesAdded = 0;
  for (const f of files) {
    addedLines += f.added.length;
    removedLines += f.removed.length;
    for (const l of f.added) bytesAdded += Buffer.byteLength(l.text, 'utf8');
  }
  return { filesChanged: files.length, addedLines, removedLines, bytesAdded };
}

/** 逐文件主体：stats 用整批汇总 / per-file subject carrying batch stats */
function subjectOf(f: AuditFile, stats: DiffStats): DiffSubject {
  return { kind: 'diff', path: f.path, oldPath: f.oldPath ?? null, status: f.status, added: f.added, removed: f.removed, stats };
}

/** 规则命中 → 面判定；message 直接取规则的中英双语 / rule finding → surface finding */
function ruleHits(rules: Rule[], subject: Subject): SurfaceFinding[] {
  const out: SurfaceFinding[] = [];
  for (const rule of rules) {
    const hit: Finding | null = evaluateRule(rule, subject);
    if (hit === null) continue;
    const make = hit.verdict === 'fail' ? fail : warn;
    const extra = hit.line === undefined ? { ruleId: hit.ruleId } : { ruleId: hit.ruleId, line: hit.line };
    out.push(make('write', 'write-rule-violation', hit.where, hit.message.zh, hit.message.en, extra));
  }
  return out;
}

/** 文件写面 / write surface */
export const writeSurface: Surface = {
  id: 'write', index: 2, name: '文件写 / write',
  phases: { declare: true, check: true, record: true },
  declare: (p) => declarable(p.write.protectedPaths),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    const writes = input.writes ?? [];
    const files = input.files ?? [];
    // 拒绝语境：坏 `re:`（装载期已报错）在运行期仍按「命中」兜底，绝不因护盾解析失败而放行
    const prot = (path: string): string | undefined => ctx.policy.write.protectedPaths.find((m) => matchesPath(m, path, true));

    // 同一文件既在 writes 事实里又在 diff 里：受保护路径只判一次（双判双写会让账本与 findings 多出一条同义 fail）
    const seenProt = new Set<string>();
    const protHit = (path: string): void => {
      const key = normalizePath(path);
      if (seenProt.has(key)) return;
      const p = prot(key);
      if (p === undefined) return;
      seenProt.add(key);
      out.push(fail('write', 'write-protected-path', path, `写入受保护路径（${p}）：${path}`, `protected path written (${p}): ${path}`));
    };
    for (const raw of writes) {
      const path = normalizePath(raw);
      if (!inScope(ctx.policy.scope, path)) {
        out.push(fail('write', 'write-out-of-scope', path, `写入不在审计范围：${path}`, `write outside audit scope: ${path}`));
      }
      const owner = taskOf(ctx.policy.scope, path);
      if (owner !== null && owner !== input.taskId) {
        out.push(fail('write', 'write-cross-task', path, `写入他人任务目录（${owner}）：${path}`, `cross-task write (${owner}): ${path}`));
      }
      protHit(path);
    }

    for (const f of files) protHit(f.path);

    // 规则簇：无 ruleset 即不参与（配置错误由 doctor 兜，不在这里判绿）
    if (ctx.ruleset !== undefined && input.files !== undefined) {
      const off = new Set(ctx.ruleset.disabled);
      const rules = ctx.ruleset.rules.filter((r) => !off.has(r.id));
      const stats = batchStats(files);
      const perFile = rules.filter((r) => DIFF_TARGETS.has(r.target));
      for (const f of files) out.push(...ruleHits(perFile, subjectOf(f, stats)));
      out.push(...ruleHits(rules.filter((r) => r.target === 'diff-stats'), { kind: 'diff-stats', stats }));
    }

    if (writes.length + files.length > 0 && out.length === 0) {
      const stats = batchStats(files);
      out.push(pass('write', 'write-in-scope', `writes:${writes.length},files:${files.length}`, `写入全部在范围内（${writes.length} 个声明 / ${files.length} 个文件，+${stats.addedLines}/-${stats.removedLines} 行）`, `all writes in scope (${writes.length} writes / ${files.length} files, +${stats.addedLines}/-${stats.removedLines} lines)`));
    }
    return out;
  },
};
