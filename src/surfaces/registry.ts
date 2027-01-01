// surfaces/registry — 16 面注册表 + 覆盖自检 / the sixteen-surface registry with coverage assertions
// 编号是台账事实，写在面内而非由数组位置推断；本件只做汇集与自检。
import { SURFACE_IDS, type SurfaceId } from '../trail/types.js';
import { approvalSurface } from './approval.js';
import { authSurface } from './auth.js';
import { cadenceSurface } from './cadence.js';
import { commandSurface } from './command.js';
import { configSurface } from './config.js';
import { dataSurface } from './data.js';
import { delegateSurface } from './delegate.js';
import { identitySurface } from './identity.js';
import { injectSurface } from './inject.js';
import { memorySurface } from './memory.js';
import { networkSurface } from './network.js';
import { outputSurface } from './output.js';
import { readSurface } from './read.js';
import { toolSurface } from './tool.js';
import { triggerSurface } from './trigger.js';
import { writeSurface } from './write.js';
import type { Surface } from './types.js';

/** 16 面正本：index 1..16 与台账「审计面全景」逐行对齐 / the canonical sixteen surfaces */
export const SURFACES: Surface[] = [
  readSurface, writeSurface, commandSurface, networkSurface, toolSurface, outputSurface, dataSurface, authSurface,
  cadenceSurface, approvalSurface, injectSurface, configSurface, memorySurface, identitySurface, delegateSurface, triggerSurface,
];

/** 按 id 取面；未知 id 直接抛（注册表是封闭集）/ look up one surface */
export function getSurface(id: SurfaceId): Surface {
  const hit = SURFACES.find((s) => s.id === id);
  if (hit === undefined) throw new Error(`未注册的审计面：${id}`);
  return hit;
}

/** 覆盖自检：数量 · id 唯一 · 编号 1..16 唯一 · 三段式齐（委派面留痕段必在）/ assert coverage */
export function assertCoverage(): void {
  if (SURFACES.length !== SURFACE_IDS.length) {
    throw new Error(`审计面数量应为 ${SURFACE_IDS.length}，实为 ${SURFACES.length}`);
  }
  const ids = new Set<string>();
  const indexes = new Set<number>();
  for (const s of SURFACES) {
    if (ids.has(s.id)) throw new Error(`审计面 id 重复：${s.id}`);
    ids.add(s.id);
    if (!Number.isInteger(s.index) || s.index < 1 || s.index > SURFACE_IDS.length) throw new Error(`审计面编号越界：${s.id}#${s.index}`);
    if (indexes.has(s.index)) throw new Error(`审计面编号重复：${s.index}`);
    indexes.add(s.index);
    if (typeof s.declare !== 'function' || typeof s.check !== 'function') throw new Error(`审计面缺段：${s.id}`);
    if (!s.phases.declare || !s.phases.check || !s.phases.record) throw new Error(`审计面三段式不完整：${s.id}`);
  }
  for (const id of SURFACE_IDS) if (!ids.has(id)) throw new Error(`审计面缺失：${id}`);
  if (!getSurface('delegate').phases.record) throw new Error('委派面留痕段缺失');
}
