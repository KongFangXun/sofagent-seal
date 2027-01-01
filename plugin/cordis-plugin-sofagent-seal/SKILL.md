---
name: cordis-plugin-sofagent-seal
slug: cordis-plugin-sofagent-seal
version: 1.0.0
displayName: seal 审计面插件
description: seal 审计面双向转发插件：工具派发前走仓内 seal 审计、拦截命中审计面的调用；工具执行后只读 trail --verify 验链。只转发 CLI，不持密钥、不写链、不代下审批结论。
summary: 派发前审计 + 执行后验链的 cordis 插件。
tags:
  - sofagent
  - cordis
  - plugin
  - audit
license: LicenseRef-MITNC-1.1
homepage: https://github.com/KongFangXun/sofagent-seal
---

# cordis-plugin-sofagent-seal

seal 审计面双向转发（seam: tools/pre-execute + tools/post-execute）：工具派发前把检查转到仓内 `dist/cli.js`，命中审计面才否决；
工具执行后只读调 `trail --verify` 验链，不持密钥、不调签名 API、不签发事件落链命令。

## 1. 何时用

- 需要在工具执行前跑仓内 seal 审计，对命中审计面的调用做前置拦截时使用。
- 边界：只转发检查命令、退出码与 findings 摘要；审计规则与命中结论由仓内 seal 本体判据决定，本插件不解释、不改写结论，也不持有密钥或写链。

## 2. 步骤

1. 工具派发前，插件调用仓内 `dist/cli.js check --json`（只读审计，不落链，不写 `.seal/`）。
2. 取回信封：`code` 为退出分类；`reason` 为命中的 fail 判定摘要（ruleId · subject · message）或下游标准错误或输出摘要；`allow` 为是否放行。
3. 退出码为 2 且 findings 含 `verdict:"fail"` 时否决；退出码 2 但无 fail 命中（含零覆盖）记「零覆盖未审」并放行；判定源不可用（超时、进程不可达、JSON 解析失败、非零非 2 退出
   码或异常）一律 fail-closed 拒绝执行并给可见告警。
4. 工具执行后，插件只读调仓内 `trail --verify` 验链；验链不可达、超时或异常时记「未审」日志并放行，不在插件面签发事件。

## 3. 最小判据

- 只调用仓内 `check` 与只读验链两条命令；其余命令不进插件面。
- 下游返回拦截码（2）且 findings 含 fail 才否决（零覆盖不算命中）；其余非零码不直接记为拦截。
- 下游不可达、超时或异常时，前置审计 fail-closed 返回 `{ kind:'deny' }` 并在日志给可见告警「判定源不可用」，不假绿；执行后验链不可用只记「未审」放行。

## 4. 反例

- 不在插件内补审计规则、改写下游结论或替本体下通过 / 不通过判断。
- 不把下游超时或不可达记为放行成功；不在插件面调用显式事件落链命令。

## 5. 故障行为

前置审计判定源不可达、超时、坏 JSON、非零非 2 退出码或进程异常时：fail-closed 拒绝执行并记录可见告警「判定源不可用，已拒绝执行（fail-closed）」（附 code 与 reason，提示确认仓内
`dist/cli.js` 可运行后重试）；不崩进程，不伪造成功结果。仅下游真实返回拦截码 2 且 findings 含 fail 才否决；rc=2 但零覆盖 / 无 fail 命中记「零覆盖未审」放行（契约：干净仓不拦）。
执行后验链不可用只记「未审」日志放行，不签发事件。

## 6. 下一步读哪里

- 仓内 `dist/cli.js check` / `trail --verify` 的旗标与审计面清单；`docs/` 审计面说明。
