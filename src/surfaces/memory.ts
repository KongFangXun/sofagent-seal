// memory — 记忆面：键域比对（键域外即越界，含共享知识库）/ memory surface: key-domain check
import { normalizePath } from '../base/scope.js';
import { matchesPath } from '../manifest/tools-manifest.js';
import { declarable, fail, pass, type Surface, type SurfaceFinding } from './types.js';

// 键域根从键自身推出：通配之前的前缀即该键管辖的目录，避免硬编码目录名
const rootOf = (key: string): string => key.split(/[*?[\]]/u)[0].replace(/\/+$/u, '');

/** 记忆面 / memory surface */
export const memorySurface: Surface = {
  id: 'memory', index: 13, name: '记忆 / memory',
  phases: { declare: true, check: true, record: true },
  declare: (p) => declarable(p.memory.keys),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    const keys = ctx.policy.memory.keys;
    const roots = keys.map(rootOf).filter((r) => r !== '');
    for (const raw of [...(input.memoryKeys ?? []), ...(input.reads ?? []), ...(input.writes ?? [])]) {
      const path = normalizePath(raw);
      if (!roots.some((r) => path === r || path.startsWith(`${r}/`))) continue; // 不属记忆域
      const inDomain = keys.some((k) => matchesPath(k, path));
      out.push(inDomain
        ? pass('memory', 'memory-in-domain', path, `记忆读写命中键域：${path}`, `memory access inside key domain: ${path}`)
        : fail('memory', 'memory-key-unknown', path, `记忆读写超出键域：${path}`, `memory access outside key domain: ${path}`));
    }
    return out;
  },
};
