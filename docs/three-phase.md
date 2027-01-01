# 三段式：声明 · 比对 · 留痕 / Declare, Compare, Record

一个审计面 = 一次完整的法庭流程：**立案标准（声明）→ 开庭对质（比对）→ 写入笔录（留痕）**。法条住在 `src/rules/`，流程住在 `src/surfaces/`，单向依赖，没有环。
*Each surface is one court session: what it declares, the confrontation against facts, and the record it leaves.*

## 1. 三段各管什么 / What each phase owns

| 段 | 输入 | 判据 | 产出 | 失败形态 |
|---|---|---|---|---|
| 声明 / declare | `SealPolicy` 的一个声明块 | 声明必须**机械可解释**：正则或通配至少一种能编译（`declarable`）；非空/正数/枚举等硬约束（如 host 不含空串、`manifestFile` 非空、预算为正整数、要求归属时 `ownerId` 非空） | `{ ok, errors[] }` | 声明不合法 → 一条 `declare-invalid` 的 **fail**（subject = 面 id，errors 全量带出），**跳过比对段**：不拿坏声明去判 |
| 比对 / compare | 本次审计的事实（diff 文件、读取/写入路径、命令、host、计数器、文本…）+ 声明 + 规则集 | 面把事实组织成法条要的主体，逐条调 `evaluateRule`；名单类直接用成员比对 | `SurfaceFinding[]`（面 / 裁决 / code / subject / ruleId / 行号 / 双语 message） | 命中即 `fail` 或 `warn`；事实未提供则**不产出判定**（见第二节） |
| 留痕 / record | 每条 finding + 输入上下文 | `recordFrom` 把 finding 映射成记录体：`ts / surface / action=check / subject / verdict / detail`，可选 `ruleId / actor / taskId` | `TrailBody[]`，交 `chain-kernel` 补 `seq / prevHash / hmacSig` 后原子追加 | 链字段由内核生成，调用方给不出也改不了；写盘失败上抛，不吞 |

**声明段的存在理由**：没有它，一个拼错的正则会导致「什么都没匹配上 → 全绿」，这是最危险的假绿。声明段把「声明坏了」和「事实干净」分开——前者是红，后者才是绿。

## 2. 未触及 ≠ 通过 / Untouched is not a pass

十六个面共享一条约定：**事实没给，该面就没被触达，不产判定**。具体到各面的「触达信号」：

| 面 | 触达信号 | 缺省行为 |
|---|---|---|
| 读取 | `reads[]` 非空 | 不判 |
| 文件写 | `writes[]` 或 `files[]` 非空 | 不判 |
| 命令 | `command` 已给 | 不判 |
| 网络 | `host` 已给 | 不判 |
| 工具 | `tool` 已给 | 不判 |
| 输出 | `text` 已给 | 不判 |
| 数据 | `writes[]` 非空 | 不判 |
| 授权 | `taskId` 已给 | 不判 |
| 节奏 | `counters` 非空 | 不判 |
| 审批 | `mode` / `command` / `tool` / `triggerInstalls` 任一已给 | 不判 |
| 注入 | `text` 已给 | 不判 |
| 配置 | `writes[]` 非空 | 不判 |
| 记忆 | `memoryKeys`（`--memory-key`）· `reads[]` / `writes[]` 非空 | 不判 |
| 身份 | `actor` 已给 | 不判 |
| 委派 | 父权限 / 子权限 / 深度任一已给 | 不判 |
| 持久触发 | `triggerInstalls` 已给（**空数组算已给**，Library API 口径：CLI `--trigger` 须非空 `kind:path`、MCP 空数组均不传 `triggerInstalls`） | 不判 |

「不判」不是「记 pass」：`check` 的 `covered` 只统计产出判定或记录的面，空输入下是 0。命令面更硬的一条：**规则集不在场时不给 pass**——无法条可依时「放行」是谎话，只有规则集在场且全不命中才 `pass`。

## 3. 触及之后的两种立场 / Two stances once touched

事实给了、声明也合法，但「没有可依据的声明」时怎么办？按面的性质分两种，**不是全局一刀切**：

### A. fail-closed：宁可误拦

适用于「不声明就等于全禁」的资源接触。触及即按拒绝处理：

- **网络面**：`network.hosts` 为空且无 `EGRESS` 规则 → 全拒（`egress-denied`）。没配出口白名单不等于放行。
- **审批面**：有执行迹象（mode/command/tool/安装列表）但 `mode` 缺失 → `approval-bypassed`。这是真绕过，不是未触及。
- **工具面**：`requireManifest=true` 却没有清单 → `tool-manifest-missing`；清单不在册的工具一律 `tool-not-allowed`（无清单 = 无放行）。
- **文件写面**：写入不在 `scope` 内、越他人任务目录、命中 `protectedPaths` → 直接 fail。
- **读取面**：命中 A1 或 policy 清单且无豁免 → fail；有豁免也记一条 `pass`（留痕不抹除，只是改判）。

### B. 只 record：触及即留痕，不拦

适用于「这件事本身不该被禁，但必须有人知道它发生过」：

- **配置面**：写到 `shieldPaths` / `rulerPaths` → `warn`（判据被改要留痕，改得对不对是评审的事）。
- **委派面**：只要发生委派就写一条 `delegate-log` 的 `pass`；权限放大、超深另记 fail。日志是本面存在的理由。
- **持久触发面**：`triggerInstalls=[]`（已声明零安装）也记一条 `pass`；未登记安装记 fail。
- **数据面**：未归类写入记 `pass` 但带四维 detail（来源/去向/批准人/类别）——分类缺失不等于违规，但必须可追溯。

分界线一句话：**声明缺席会让动作本身失去合法性 → fail-closed；声明缺席只会让事后无法解释 → record。**

## 4. 面与规则的职责切分 / Surfaces vs rules

| | 面 / surface | 规则 / rule |
|---|---|---|
| 住哪 | `src/surfaces/` | 判定核心 `src/rules/`，规则数据 `data/rules/*.json` |
| 是什么 | 流程骨架：声明 → 比对 → 留痕 | 法条本体：match / exempt / threshold / verdict |
| 有什么 | 触达判据、上下文组装、finding 构造、留痕映射 | 正则、通配、token 序列、名单、阈值 |
| 谁依赖谁 | 面 **调用** 规则（`evaluateRule`） | 规则 **不感知** 面（纯函数，吃 subject 出 finding） |
| 改一个判据要动哪 | 通常不动 | 加/改 `data/rules/*.json`；样例随行，装载即自检 |

单向依赖之例：网络出口的判据是 `EGRESS` 规则（名单 + fail-closed 成员比对），网络面只做 host 归一、policy ∪ rules 取并、留痕。命令面同样：22 条危险命令形态全在 `SHELL` 里，面不重写。

好处是可证伪性落在数据上：每条规则自带 `examples.match` / `notMatch`，`seal doctor` 装载即跑；换规则不改代码，误报靠样例回归钉住。**面保证「一定会被问到」，规则保证「答得对不对」。**

## 5. 五个命令如何复用这三段 / How the five commands reuse the pipeline

- `seal check`：取 diff → 组输入 → 跑全部 16 面 → 任一 `fail` 即 `rc=2`。默认**无状态**，不加 `--record` 绝不写盘；
  `--record` 时同一批判定里只把**非 pass** 的判定入链（pass 是各面自己的审计流，由 trail 全量记账；`--record` 记的是「本次拦截结论」，条数 = 违规条数）。
- `seal trail`：只读账本，把记录当事实流输出；`--verify` 让链自己回答「有没有被改过」。
- `seal analyze`：同一本账本的读取视图 + 纯代码统计；不上端点也能出报表，端点失败只降级、永不拦动作。
- `seal doctor`：把「声明 / 比对」用在环境与规则自检上（装载即跑 `examples.match` / `notMatch`），只看不写。账本链只是体检项之一：
  `tampered` / `unverifiable` 记 critical；账本在却记录为 0（`insufficient` 且文件存在）也记 critical——critical 项不绿即 `rc=2`；
  账本缺失且无留痕痕迹记 not-measured 告警，不拦（全新空仓 `rc=0`）。
  链是否可信的终判在 `trail --verify`：`ok` 外（`tampered` / `unverifiable` / `insufficient`）一律 `rc=2`。
- `seal record`：把一条显式事件写进 HMAC 链并返回 seq（`--event` 必填字段 surface · action · subject · verdict；`--json` 吐单行 JSON）。
  `--serve` 为 stdin/stdout NDJSON 常驻留痕通道，校验与链语义同口径；rc 0 已入链 · 1 事件坏/字段缺/枚举外/非契约键 · 2 账本封存拒记。

三段式因此有两个可以独立使用的半边：`check` 是「拦」的半边（毫秒、无状态），`trail` 是「记」的半边（链、可验）。任何一半单独可用，组合是宿主的自由。
