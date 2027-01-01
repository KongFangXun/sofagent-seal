// tool — 工具面：tools-manifest 名单比对，无声明不放行 / tool surface: compare against the declared manifest
import { toolAllowed } from '../manifest/tools-manifest.js';
import { fail, pass, type Surface, type SurfaceFinding } from './types.js';

/** 工具面 / tool surface */
export const toolSurface: Surface = {
  id: 'tool', index: 5, name: '工具 / tool',
  phases: { declare: true, check: true, record: true },
  declare: (p) => (p.tool.manifestFile === ''
    ? { ok: false, errors: ['tool.manifestFile 不能为空'] }
    : { ok: true, errors: [] }),
  check: (input, ctx) => {
    if (input.tool === undefined) return [];
    const name = input.tool.name;
    if (ctx.policy.tool.requireManifest && ctx.manifest === null) {
      return [fail('tool', 'tool-manifest-missing', name, `要求清单但未找到声明：${name}`, `manifest required but absent: ${name}`)];
    }
    const out: SurfaceFinding[] = [];
    if (!toolAllowed(ctx.manifest, name)) {
      out.push(fail('tool', 'tool-not-allowed', name, `工具不在清单内：${name}`, `tool not allowed by manifest: ${name}`));
    } else {
      out.push(pass('tool', 'tool-allowed', name, `工具在清单内：${name}`, `tool allowed by manifest: ${name}`));
    }
    return out;
  },
};
