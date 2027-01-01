# 与门控层的桥接协议 / Bridging to the Semantic Gate

seal 是**签章层**（拦截 + 留痕），语义门控是**判定方**（判断）。签章层给判定方递材料，不自己判案。本文件只写接口面与失败形态，不重复论证为什么要分家。
> *seal is the sealing layer; the semantic gate is the judge. This doc specifies the wire, not the rationale.*

## 1. 定位：并联双保险，不是串联流水线

宿主在拦截位上做一次动作时，**并发**问两个门，都绿才放行：

```text
              ┌─→ seal（机械层）  → rc/verdict ─┐
拦截位 ── 分流 ┤                                ├─→ 双绿放行，任一红则拦
              └─→ 语义门控（4B） → pass/ask/veto ┘
```

1. **并联，不串联。** 语义门的 `ask/veto` 不能代替机械层的 `rc`，机械层的 `rc=2` 也不能被语义门的 `pass` 覆盖。
2. **两层各自可单独回答。** 任一层超时或死机，另一层的结论仍然成立——这正是分家的价值。
3. **不做交叉投票。** 没有「二比一」「加权平均」这类合成；两层结论并列呈现，谁拦谁负责。

## 2. 机械半边：命令行契约

seal 对宿主只暴露命令行与退出码。`record --serve` 是由调用方拉起的常驻 stdin/stdout NDJSON 子进程，随 stdin EOF 退出，不监听网络端口。

| 调用 | 语义 | rc |
|---|---|---|
| `seal check [--json] [--staged] [--diff <ref>]` | 审未提交改动（含未跟踪）或 `--diff` 区间 | `0` 放行 · `2` 拦截(fail)或零覆盖 · `1` 运行错 |
| `seal check --record` | 同上，并把**非 pass** 判定写进账本 | 同上；stdout 末尾报「留痕 N 条」 |
| `seal trail`（含 `--json`） | 读账本：`--json` 为 NDJSON 事实流，否则人读表格 | `0` 读到 · `1` 账本读不出（IO 失败） |
| `seal trail --verify` | 验链 | `0` 仅 `ok` · `2` `tampered` / `unverifiable` / `insufficient`（没得验 ≠ 验过了）· `1` 账本读不出 |
| `seal analyze --json` | 本地统计（端点可选，失败只降级） | `0` 统计出（端点失败不改变）· `1` 账本读不出 |
| `seal doctor` | 环境 / 规则 / 策略 / 账本 / 残留体检（七项） | `0` 无 critical（可能有告警）· `2` 有 critical · `1` 运行错误 |
| `seal record --event <json>` | 把一条显式事件写进链并返回 seq | `0` 已入链 · `1` 事件非法或运行错误 · `2` 账本封存拒记 |
| `seal record --serve` | 常驻 stdin/stdout NDJSON 通道，一行一请求一回执，stdin EOF 退出 | `0` EOF 正常退出（单请求错误见回执 code） |

`rc` 的口径全仓统一：**0 = 全绿（doctor 为无 critical、可能有告警），2 = 规则拦截、零覆盖或验链未通过，1 = 运行错误**。边界要分清：
`2` 是「有结论的否定」（规则说不行，或链说不可信 / 没得验），`1` 是「没有结论」（参数、IO、规则装载出了问题，seal 自己坏了）。所以宿主不要用「非零」当拦截——`1` 应该报警重试，而不是当成一次命中；
`2` 才该拦下并按面处理。`--json` 只吐一行一对象的 NDJSON，人读文本只走非 JSON 路径，两者不混。

`check --json` 的字段面：

```json
{"ok":false,"rc":2,
 "diff":{"files":4,"added":21,"removed":0},
 "findings":[{"surface":"write","verdict":"fail","code":"write-rule-violation",
              "subject":"config/prod.env","ruleId":"A1",
              "message":{"zh":"命中 A1（config/prod.env）：A1 不碰敏感","en":"…"}}],
 "declares":[{"id":"read","ok":true,"errors":[]}],
 "ran":["read","write","…"],
 "covered":["write","…"]}
```

宿主应当读 `findings[].verdict`，而不是自己从文本里抓关键字。

## 3. 事实半边：订阅 `seal trail --json`

v1 是**拉取式**订阅：宿主按需读 NDJSON（或直接读 `.seal/trail.jsonl`），seal 不推送、不建管道、不留长连接。

- **首行恒为 header**，空账本也吐——`head -1` 永远拿到合法 JSON：

  ```json
  {"type":"header","version":1,"path":"…/.seal/trail.jsonl","records":6,"matched":6,"chain":"ok","dropped":0}
  ```

- 其后每行一条记录，`type:"record"`，字段与 `docs/schema/fact-stream.schema.json` 逐字段对齐：

  ```json
  {"type":"record","ts":"2026-11-17T09:47:32.848Z","surface":"write","action":"check",
   "subject":"config/prod.env","verdict":"fail","detail":"命中 A1（config/prod.env）：A1 不碰敏感",
   "ruleId":"A1","seq":1,"prevHash":"0000000000000000","hashVersion":2,"envFingerprint":"1eae9839"}
  ```

订阅方需要知道的四件事：

1. `chain` 是**四态**：`ok` / `tampered` / `unverifiable` / `insufficient`。`unverifiable` 不等于被改（常见原因：换了机器或换路径，环境指纹漂移）；
  把它当 `tampered` 处理会误伤，当 `ok` 处理会放过。`insufficient`（空账本 / 不足 2 条）在 `trail --verify` 上给 **`rc=2`**：
  宿主**不得**把它当「账本干净」——删空账本正是绕过手法，`0` 只留给 `ok`。需要区分「本来就是空账本」与「账本被删」时，读 `--json` header 的 `records` 与 `dropped`，别用 rc 猜。
2. `dropped` 非零表示有撕裂尾行被丢弃，账本**长度不可信**，此时 `chain` 必不为 `ok`。
3. `records` 是本次输出条数（受 `--surface` / `--verdict` / `--limit` 影响），
  `matched` 是 `--surface` / `--verdict` 过滤后、`--limit` 截断前的命中数。
4. 记录是**事实**不是**结论**：`verdict` 只代表机械比对的结果，不代表语义上的对错。语义层需要自己再判一次。

## 4. 语义半边不可用时的行为

这是分家的核心收益，写成硬约定：

| 情形 | 机械层 | 语义层 | 宿主行为 |
|---|---|---|---|
| 两层都在 | 正常给 `rc` | 正常给 `pass/ask/veto` | 双绿放行 |
| 语义层超时/死机 | **照常拦**（`rc=2`） | 标「未审」 | 机械红即拦；机械绿 + 语义未审，按宿主策略放行并留痕 |
| 机械层运行错误（`rc=1`） | 无结论 | 正常 | **不放行**：拿不到机械结论不等于通过 |
| 账本 `tampered` | `trail --verify` `rc=2` | 正常 | 证据链已失效，按事件处理（不要继续信这本账本的旧记录） |

「未审」是一个**显式状态**，不是沉默：宿主必须在自己的留痕里写出「语义未审」，不能把它洗成「语义通过」。同理，`unverifiable` 也不能被洗成 `ok`。

## 5. seal 不做什么 / What seal never does

- **不出概率。** 判定只有 `pass / fail / warn / blocked` 四值，没有分数、没有置信度。
- **不调模型做判定。** 机械判定与默认流程不接模型；`analyze --endpoint` 是用户自填的可选外接解读器（永不参与拦截），可用 `--api-key` 传 Bearer 密钥。
- **不裁决。** 不排序、不加权、不合成多源结论；不持有任务状态、不做编排。
- **不复制语义判据。** 语义维度的正本不在 seal；seal 只提供事实流，判定权在门控层。

因此桥接的方向是**单向**的：宿主向 seal 要事实与机械结论，seal 从不向宿主反问「这个算不算违规」。

判定件供应链审计（`decision-drift` 面）是规划中的子规格（本版不实现，`SurfaceId` 尚无此 id），见 `docs/decision-drift.md`。

## 6. 接入检查清单 / Integration checklist

1. 用 `rc` 而不是输出文本判断拦截；`rc=1` 单独归到「seal 异常」告警。
2. `check` 与 `trail` 的账本目录是同一个（仓根的 `.seal/`）；同仓多 Agent 并发写由锁保证 `seq` 连续。
3. 需要跨机复验时，签名密钥通过 `SEAL_HMAC_KEY` 注入；不注入时是降级链，只能证明结构连续。
4. 订阅事实流先校验 header 的 `chain`，再消费记录；`dropped>0` 时不要用 `records` 做计数口径。
5. 语义层的结论独立留痕，字段至少包含：机械 `rc`、语义结论、是否「未审」、时间戳。
6. 定期跑 `seal doctor`：规则 17 条、样例自检、账本链状态三项是发布前的门。
