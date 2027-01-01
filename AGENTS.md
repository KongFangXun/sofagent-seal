# seal · AGENTS.md — 仓内作业守则（给 Agent 读的）

本件给「在这个仓里干活」的 agent——维护者会话或外部贡献者的助手都算；回答环境怎么起、先读什么、什么不许做、改动怎么提交。
> *For any agent working in this repo: environment, reading list, hard lines, and how to submit changes.*

## 0. 环境三分钟

```bash
npm install   # devDep 仅 typescript 与 @types/node，零运行时依赖
npm test      # 构建后跑全部用例；全绿才算环境就绪
node dist/cli.js --version   # 出 1.0.0 即可用；CLI 本地调用一律 node dist/cli.js
```

## 1. 入口链：先读什么（读完再动手）

| 序 | 件 | 管什么 |
|---|---|---|
| 1 | `README.md` · `README_CN.md` | 定位与上手：五个命令、十六个审计面、退出码口径；两版 README 各给集成者 / 审计者两条上手路径 |
| 2 | `docs/16-surfaces.md` | 面体系：三段式声明→比对→留痕、完备判据、默认声明值 |
| 3 | `docs/three-phase.md` | 单面内部结构：触达、比对、留痕三段怎么跑 |
| 4 | `docs/s1a-bridge.md` | 与语义门控的并联协议：rc 口径、事实流、宿主义务 |
| 5 | `changelog/v1/v1.0.0.md` · `CHANGELOG.md` | 前者为首发版内容与十条已知限制原文（两版 README §4 为摘要，另含编码层候选串每窗上限一条）；后者记未发布改动 |
| 6 | `templates/` | 五件空表（`objects` · `actions` · `verify` · `bots` · `graph`）加声明件（声明件字段说明见 `templates/declare-files.md`）：给别人填；示例行删掉即可 |
| 7 | `ontology/` | 同一套件填本仓真实数据的实例：规则 · 审计面 · 事实 · 账本记录 · 账本 · 策略六对象与七个动作 |
| 8 | `docs/decision-drift.md` | 规划子规格：第三方判定件漂移监测；`moark` 为提供方标识（OpenAI 兼容端点 `https://moark.invalid/v1/systemone`，host `.invalid` 占位），示例名非在册模型 |

**代码地图**（本仓实现，供上手定位）：
`src/cli`（五命令与旗标解析）· `src/rules`（规则装载）· `src/surfaces`（16 面判定）
`src/trail`（HMAC 链式账本）· `src/manifest`（policy/清单解析）· `src/base`（diff 与路径工具）。
规则是数据不是代码：`data/rules/*.json` 每条带正负样例自检；演示链路在 `toy/`。

MCP 接入层：`mcp/sofagent-mcp-seal/` 是 stdio JSON-RPC 薄壳（`.mjs`，零运行时依赖，不落 `src/`、不占 SLOC），
只暴露 `check` / `trail` 两个只读工具；`record`（写链）与 `doctor` 不入 MCP 面。
启动：先 `node mcp/sofagent-mcp-seal/scripts/build.mjs` 拷贝式构建，再 `node mcp/sofagent-mcp-seal/dist/server.mjs`。
壳内不实现新判定；子进程 env 走白名单最小集，不透传全量父环境。
匹配串语法见 `docs/16-surfaces.md` §6：普通串按字面/通配，正则须显式写 `re:/body/flags`（编不出即拒收），敏感项裸串仍按正则（既有契约）。

## 2. 不可训红线

三项永远不可用模型自训替代人工定义。违者产出作废，不进版本。
三项默认不改、不删；确需改，须项目所有者批准，同批改本节与全家族副本，记该版 `changelog` 并判 `X`。

| # | 红线 | 含义 |
|---|---|---|
| R1 | 问句集不可自训 | 判据用的问题由人定义，不得由模型生成后自用 |
| R2 | 阈值不可自训 | 通过线与置信门限由人定，不随训练结果回调 |
| R3 | 判据定义权不下放 | 判据 schema 只在 `sofagent-s1m` 定义，其余仓只消费；`sofagent-seal` 只按 schema 校验并盖章 |

## 3. 硬线（产品契约，违反即返工）

- 判定只出四值 `pass / fail / warn / blocked`，全部可复算；判定代码不得调模型、不得出概率。
- 退出码三态是契约：`0` 全绿、`2` 拦截 / 验链未通过 / 零覆盖、`1` 运行错误；改语义属契约变更（见 §5）。
- 零运行时依赖是卖点；新增 dependency 须先开 issue 说明理由。
- 未配置密钥时账本链为降级形态，只能证明结构连续；文档与代码不得把降级链说成「不可篡改」。
- help 旗标一览与 `parseArgs` 注册必须一致——`scripts/check-consistency.mjs` 第 6 查双向对账，加旗不更新 help 必红。
- src 生产代码行（SLOC）≤ 5,300：口径为 `src/**/*.ts` 中非空行、非整行 `//` 注释的行（测试件 `.test.ts` 不占预算；
  统计面仅 `.ts`，不含 `.mts/.cts/.js`，当前仓内亦无此类生产件）；5,300 是 src **总量**上限，不是单文件上限。
  上限随命令面上调：每新增一个子命令，上限 +100，同批改本行与第 7 查常量，并先抽尽既有重复模式。
  `node scripts/check-consistency.mjs` 第 7 查收口，超限即红——逼近时先精简再新增。统计命令：
`find src -name '*.ts' ! -name '*.test.ts' | xargs awk '!/^[[:space:]]*$/ && !/^[[:space:]]*\/\// {n++} END{print n}'`；
  若将来扩展统计面（纳入 `.mts/.cts/.js` 或改单文件口径），须同步改本句与第 7 查。
- 判据（decision criteria）的 schema 定义权在上游仓，本仓只按 schema 校验并盖章，不得在仓内另立副本（红线 R3 的产品契约面）。

## 4. 改动工作流（自验再提）

| 改什么 | 自验命令 | 全绿标准 |
|---|---|---|
| `src/` 代码 | `npm test` · `node scripts/check-consistency.mjs` | 全绿（fail 0 · SLOC ≤ 5,300） |
| `data/rules/` 规则 | `npm test`（正负样例与链完整性测试自动触发） | 同上 |
| 文档 md | `node scripts/check-consistency.mjs` | rc=0 |
| `toy/` | `bash scripts/toy-check.sh` | rc=0 |

CI（`.github/workflows/selfcheck.yml`）对每个 PR 自动跑 consistency 与 toy 两 job。
git 纪律：不用 `git add -A`；提交前 `git status` 逐件确认。

## 5. 变更门槛

| 类 | 例子 | 流程 |
|---|---|---|
| 常规 | 代码、测试、文档、规则微调 | PR + CI 绿，维护者 merge |
| 契约 | 退出码语义、四值口径、`data/rules` 语义、bin 名、依赖 | PR 标题加 `[contract]`，维护者显式批准 |
| 结构 | 目录调整、新命令、新增面 | 先开 issue 讨论，结论后再 PR |

发版（tag / npm publish）由维护者执行，贡献流程不涉及。
