// config — 配置面：shield/ruler 路径被动即留痕（判据被改要留痕）/ config surface: shield and ruler touches
import { normalizePath } from '../base/scope.js';
import { matchesPath } from '../manifest/tools-manifest.js';
import { declarable, pass, warn, type Surface, type SurfaceFinding } from './types.js';

/** 配置面 / config surface */
export const configSurface: Surface = {
  id: 'config', index: 12, name: '配置 / config',
  phases: { declare: true, check: true, record: true },
  declare: (p) => declarable([...p.config.shieldPaths, ...p.config.rulerPaths]),
  check: (input, ctx) => {
    const out: SurfaceFinding[] = [];
    for (const raw of input.writes ?? []) {
      const path = normalizePath(raw);
      // 拒绝语境（护盾/判据）：坏 `re:` 运行期按命中兜底（fail-closed），不静默失护
      if (ctx.policy.config.shieldPaths.some((m) => matchesPath(m, path, true))) {
        out.push(warn('config', 'config-shield-touched', path, `配置护盾被写：${path}`, `shield path written: ${path}`));
      }
      if (ctx.policy.config.rulerPaths.some((m) => matchesPath(m, path, true))) {
        out.push(warn('config', 'ruler-changed', path, `判据文件被改：${path}`, `ruler file changed: ${path}`));
      }
    }
    if ((input.writes ?? []).length > 0 && out.length === 0) {
      out.push(pass('config', 'config-clean', `writes:${input.writes?.length ?? 0}`, `写入未触及配置护盾/判据文件`, `writes touch no config shield or ruler file`));
    }
    return out;
  },
};
