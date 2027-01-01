// surfaces/pipeline — 跑批：先声明后比对，声明非法即停在该面并用 fail 留痕 / declare, then check
import { SURFACES } from './registry.js';
import { fail, recordFrom, type AuditInput, type Surface, type SurfaceContext, type SurfaceFinding, type SurfaceRunResult, type TrailBody } from './types.js';
/** 声明非法 → 一条 fail 判定（面 id 即 subject，错误全量带出）/ declaration failure as a finding */
const declareFail = (s: Surface, errors: string[]): SurfaceFinding => fail(s.id, 'declare-invalid', s.id,
  `${s.name} 声明非法：${errors.join('；')}`, `${s.name} declaration invalid: ${errors.join('; ')}`);
/** 声明通过后的比对段 / the check phase after a good declaration */
function exec(s: Surface, input: AuditInput, ctx: SurfaceContext): { findings: SurfaceFinding[]; records: TrailBody[] } {
  const findings = s.check(input, ctx);
  return { findings, records: findings.map((f) => recordFrom(f, input)) };
}

/** 单面：声明不合法则不再用非法声明去判，直接返回该条 fail / run one surface, declaration first */
export function runSurface(s: Surface, input: AuditInput, ctx: SurfaceContext): { findings: SurfaceFinding[]; records: TrailBody[] } {
  const d = s.declare(ctx.policy);
  if (!d.ok) {
    const f = declareFail(s, d.errors);
    return { findings: [f], records: [recordFrom(f, input)] };
  }
  return exec(s, input, ctx);
}

/** 全量：16 面按 index 跑批；ran=声明通过并执行，covered=确有判定或记录 / run all sixteen in index order */
export function runAll(input: AuditInput, ctx: SurfaceContext): SurfaceRunResult {
  const findings: SurfaceFinding[] = [];
  const records: TrailBody[] = [];
  const declares: SurfaceRunResult['declares'] = [];
  const ran: SurfaceRunResult['ran'] = [];
  const covered: SurfaceRunResult['covered'] = [];
  for (const s of [...SURFACES].sort((a, b) => a.index - b.index)) {
    const d = s.declare(ctx.policy);
    declares.push({ id: s.id, ok: d.ok, errors: d.errors });
    let r: { findings: SurfaceFinding[]; records: TrailBody[] };
    if (d.ok) { ran.push(s.id); r = exec(s, input, ctx); }
    else { const f = declareFail(s, d.errors); r = { findings: [f], records: [recordFrom(f, input)] }; }
    findings.push(...r.findings);
    records.push(...r.records);
    if (r.findings.length > 0 || r.records.length > 0) covered.push(s.id);
  }
  return { findings, records, declares, ran, covered };
}
