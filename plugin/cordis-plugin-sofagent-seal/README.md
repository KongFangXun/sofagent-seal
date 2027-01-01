---
name: cordis-plugin-sofagent-seal
description: seal 审计面双向转发插件说明——入口命令、最小判据、构建方式与故障行为的简短指针。
---

# cordis-plugin-sofagent-seal

seal 审计面双向转发插件（seam: tools/pre-execute + tools/post-execute）——桥接仓内 `dist/cli.js`。

## 1. 步骤与判据

- 入口命令：`check --json`（只读审计，不落链）· `trail --verify`（只读验链）。
- 最小判据：只转发清单内命令；findings 含 fail 的 rc=2 才否决（零覆盖不算命中，保持放行）；
  超时 10000ms，判定源不可用（超时 / 坏 JSON / 非零退出 / 不可达 / 异常）一律 **fail-closed** 拒绝执行并给可见告警；
  下游失败返回错误信封，不假绿。
- 反例：不补审计规则，不持密钥、不写链，不把超时或不可达记为成功或放行。

## 2. 构建

离线零依赖：`npm run build` 产出 `dist/index.js`；前置审计判定源不可用时 fail-closed 返回 `{ kind:'deny' }` 并记「判定源不可用」告警（执行后验链不可用只记「未审」放行）。
