// verify-evidence — 验证留证：把一次指纹结论变成可入链的记录体 / turn a fingerprint verdict into a sealable trail body
// 证据只描述「什么对象、什么指纹、是否通过」；面固定 config——验证属于配置面事实，不新开面。
import { createHash } from 'node:crypto';
import type { TrailBody } from '../surfaces/types.js';

/** 一条验证留证 / one evidence record */
export interface EvidenceRecord {
  id: string;
  ts: string;
  kind: 'repo' | 'dist' | 'rules' | 'chain';
  subject: string;
  hash: string;
  ok: boolean;
}

/** 构造留证：id 由四元组派生，同样输入必得同样 id / deterministic id */
export function makeEvidence(
  kind: EvidenceRecord['kind'],
  subject: string,
  hash: string,
  ok: boolean,
  ts: string = new Date().toISOString(),
): EvidenceRecord {
  const id = createHash('sha256').update(`${kind}|${subject}|${hash}|${ts}`).digest('hex').slice(0, 12);
  return { id, ts, kind, subject, hash, ok };
}

/** 留证 → trail 记录体：surface 固定 'config'，成败映射 pass/fail / evidence → trail body */
export function evidenceToTrail(e: EvidenceRecord): TrailBody {
  return {
    ts: e.ts,
    surface: 'config',
    action: 'record',
    subject: e.subject,
    verdict: e.ok ? 'pass' : 'fail',
    detail: `${e.kind}:${e.hash}`,
    evidenceId: e.id,
    evidenceKind: e.kind,
  };
}
