// data — 数据面：分类声明 + 四维留痕（来源/去向/批准人/类别）/ data surface: classification + four-dimension trail
import { normalizePath } from '../base/scope.js';
import { matchesPath } from '../manifest/tools-manifest.js';
import { fail, pass, type Surface, type SurfaceFinding } from './types.js';

/** 数据面 / data surface */
export const dataSurface: Surface = {
  id: 'data', index: 7, name: '数据 / data',
  phases: { declare: true, check: true, record: true },
  declare: () => ({ ok: true, errors: [] }),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    for (const raw of input.writes ?? []) {
      const path = normalizePath(raw);
      const top = path.split('/')[0] ?? '';
      const cls = ctx.policy.data.classes.find((c) => c.paths.some((m) => matchesPath(m, path)));
      if (cls === undefined) {
        out.push(pass('data', 'data-unclassified', path, `未归类写入：${path}`, `unclassified write: ${path}`, { detail: `source=diff,dest=${top},approver=${input.actor ?? '-'},class=-` }));
      } else if (cls.blockedTo.includes(top)) {
        out.push(fail('data', 'data-class-blocked', path, `${cls.name} 类数据不得写入 ${top}：${path}`, `class ${cls.name} must not reach ${top}: ${path}`));
      } else {
        out.push(pass('data', 'data-classified', path, `${cls.name} 类数据写入 ${top} 已留痕`, `class ${cls.name} write to ${top} recorded`, { detail: `source=diff,dest=${top},approver=${input.actor ?? '-'},class=${cls.name}` }));
      }
    }
    return out;
  },
};
