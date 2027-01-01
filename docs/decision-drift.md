# 判定件供应链审计 / Decision-drift surface

本件是 `docs/s1a-bridge.md` 的子规格：第三方判定件换权重、准确率漂移时，谁盯、谁记链、谁复核。
与桥接协议同受 §5 四条硬线约束（不出概率 · 不调模型 · 不裁决 · 不复制语义判据）。

> **规划中，本版不实现。** `SurfaceId` 与 `docs/schema/fact-stream.schema.json` 均无 `decision-drift` 这个 id，`check --surface` 旗标亦不存在；
> 面体系以 `docs/16-surfaces.md`「无第十七格」为准。下文是未来若要做时的设计稿，不是现状描述。

## 1. 判定件供应链审计 · `decision-drift` 面 / Provider drift surface

第三方判定件（`moark` 是**判定件提供方标识**：对应 OpenAI 兼容端点 `https://moark.invalid/v1/systemone`，
host 为 `.invalid` 占位，不指向任何真实服务；`Intern-Decision-4B` / `SemIf-4B` 仅为下文示例名，不是在册模型）
是黑盒：平台换权重，准确率漂移，无人知晓。门控层是「判定件的管理者」，管它就得盯它——**但盯出来的事实由 seal 记链**。

**分工（三仓）**：

| 仓 | 做什么 | 不做什么 |
|---|---|---|
| 门控层（S1A） | `decision-bench` 每周对每个 `decision.provider` 跑固定题集，产出事实行（下表） | 不判好坏 |
| **seal** | 事实行以 `check --record` 写进同一账本（`surface` 字段与 16 值枚举已在 `docs/schema/fact-stream.schema.json` 中，缺的是 `decision-drift` 这一 `SurfaceId` 取值），HMAC 链保证「平台何时换了权重」有据可查 | 不出概率、不调模型（bridge §5 硬线不变）——seal 只记读数与比对结果 |
| 判定件仓（S1M） | drift 超阈 ⇒ 标 `drift` 进判据车间复核 | 不自动切档 |

**事实行字段**（设计稿，对齐 `docs/schema/fact-stream.schema.json` 既有结构）：

> 下例的 `surface` 取值 `decision-drift` 是**规划扩展面 id**，不在当前 schema 的 16 值枚举内
> （read / write / command / network / tool / output / data / auth / cadence / approval / inject /
> config / memory / identity / delegate / trigger）。
> 本版任何记录都不得使用该值；待面体系落地时再把它补进枚举。

```json
{"type":"record","surface":"decision-drift","action":"bench",
 "subject":"provider=moark/Intern-Decision-4B",
 "verdict":"warn","detail":"acc 0.75→0.70 (Δ5.0pp) p50 70→72ms",
 "ruleId":"DRIFT-5PP","baseline":{"acc":0.75,"p50":70,"ts":"2026-11-28"},
 "current":{"acc":0.70,"p50":72},"delta_pp":5.0}
```

**verdict 口径**（沿用四值，不出概率）：

| drift | verdict | rc |
|---|---|---|
| \|Δacc\| < 2pp | `pass` | 0 |
| 2pp ≤ \|Δacc\| < 5pp | `warn`（记链，不拦） | 0 |
| \|Δacc\| ≥ 5pp **或** 题集未跑完 | `blocked`（记链，门控层据此转人工） | 2 |

阈值 5pp 是初值，由影子期标定；**baseline 取该 provider 首次入库读数，人不改**——改 baseline 等于重置审计锚，须走 `SEAL_HMAC_KEY` 持有者。

**seal 不做的事**（与 bridge §5 一致）：不跑 bench、不调 provider API、不判「漂移是否合理」。读数进门控层，比对进门控层，seal 只盖「这条读数何时被记下、之后有没有被改」。

**可机械核样例**（provider 名均为示例）：人为把 provider 从 Intern-Decision-4B（0.83）换成 SemIf-4B（0.67）⇒ 下次巡检 Δ16pp
⇒ `trail` 多一条 `blocked` · `trail --verify` rc=0 · 门控层转人工。
