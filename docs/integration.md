# 宿主接入指南 / Host Integration Guide

把 seal 接进 CI、git hook 或宿主进程，只要走完五步：装 → 配 → 喂 → 读 → 验。四处坑写在第六节，装错其中任一处，审计会静默变成空转。

## 1. 装 / Install

三种装法，包名与 bin 名不同，别按 bin 名去 npm 找包。

```bash
npm link && seal check                   # 本地：先在本仓 npm run build，再 link 出 bin 名 seal
npm i -D sofagent-seal && npx seal check  # 装进项目：node_modules/.bin/seal 或 npx seal
node dist/cli.js check                    # 自带仓库：先 npm ci && npm run build
```

`seal --help` 与五个子命令的 `--help` 都是 rc=0；版本用 `seal --version`。

**发布后**：包上架 npm 之后另有免安装形态 `npx -y sofagent-seal@1.0.0 check`（包名 sofagent-seal，bin 名才是 seal）；上架前 `npx` 会返回 404，属预期，不是故障。

## 2. 配 / Declare

权限靠两份声明文件，缺省即最严。二者查找范围不同：策略只读 `--cwd` 目录下那份（**不向上**），工具清单会逐级向上找到 `.git` 为止。

`seal.policy.json`（只管声明，不写判据）

```json
{"version": 1, "scope": {"include": ["src/**"]}, "network": {"hosts": ["registry.npmjs.org"]}}
```

`seal-tools.json`（工具清单；无清单时工具面不放行）

```json
{"version": 1, "allow": ["fs.read", "mcp:*"], "inherit": "merge"}
```

这两份文件由宿主投放。能写它们的 Agent 等于能给自己发许可（见 changelog 已知限制 8）。

## 3. 喂 / Feed

面按来源分三种：**diff 自养**（改动本身带出事实）、**需入参**（不给就不判）、**需宿主声明**（先配策略再由入参触发）。下表是全部十六面的来源与入参。

| 面 | 来源 | 入参 | 备注 |
|---|---|---|---|
| 读取 | 需入参 | `--read`（可重复） | 命中 `read.sensitive` 后查豁免 |
| 文件写 | diff 自养 | `--write` 可补 | 运行期写盘不在 diff 里，靠它补 |
| 命令 | 需入参 | `--command`（单值） | 不给则命令面不判 |
| 网络 | 需入参 | `--host`（单值） | 与 `policy.network.hosts` 取并，空名单全拒 |
| 工具 | 需入参 | `--tool`（单值，重复取末值） | 需 `seal-tools.json` |
| 输出 | 需入参 | `--emit-text`（单值） | 与 `output.requireAttribution`/`ownerId` 比对；缺归属即 fail |
| 数据 | diff 自养 | `--write` 可补 | 写入路径按 `data.classes` 归类 |
| 授权 | 需入参 | `--task`（单值） | 对 `auth.mandates` / 凭证台账 |
| 节奏 | 需入参 | `--counter k=v`（可重复） | 只有 `RATE.metric`（默认 calls-per-minute）参与比较，其余 counter 只记 pass |
| 审批 | 需入参 | `--mode`（单值） | 交 `APPROVAL` 法条判；给了 `--command` / `--tool` / `--trigger` 这类执行迹象而不给 `--mode`，即按绕过审批拦（`approval-bypassed`，rc=2）；`--mode` 一旦给出、无论有无执行迹象，只放行 `exempt` 三值 `manual` / `manual-approved` / `read-only`，`match` 四值 `allow-all` / `readonly` / `always-ask` / `deny-all` 全拦（例外见本表下方） |
| 注入 | 需入参 | `--emit-text`（与输出面同源） | 按 `inject.maxBytes` 算 UTF-8 字节预算，超即 fail |
| 配置 | diff 自养 | — | 触及 `config.shieldPaths` 只记 warn |
| 记忆 | 需宿主声明 + 需入参 | diff 写入或 `--read` 落入键域即触发 | 须先在 `policy.memory.keys` 声明键域 |
| 身份 | 需入参 | `--actor`（单值） | 对 `identity.identities` |
| 委派 | 需入参 | `--parent-allows` · `--child-allows` · `--depth` | 子权限须 ⊆ 父权限 |
| 持久触发 | 需入参 | `--trigger kind:path`（可重复） | 对 `trigger.registry` |

> **单独喂某一面的事实可能连带审批面。** 依据 `src/surfaces/approval.ts:11-17`：
> 只有 `mode` / `command` / `tool` / `triggerInstalls` 四类事实会触达审批面，
> 其中只有入参 `input.mode` 缺省时才 fail-closed 判 `approval-bypassed`（有执行迹象、模式未声明）；
> `--read` / `--write` / `--host` / `--counter` / `--emit-text` / `--parent-allows` 单喂都不触发。
> 另有例外：策略里 `policy.approval.mode` 为 `allow-all` 时直接放行并留痕（`src/surfaces/approval.ts:18-21`），不再按法条比对。

**旗型与事实语义是两件事**：`--read`/`--write`/`--tool`/`--counter`/`--trigger` 是 multi 旗，可重复累积；
但**工具面的事实契约是单值**——`--tool a --tool b` 只把 `b` 送进判定。一次判多个工具请分次 `check`。

## 4. 读 / Read

rc 只有三值，语义与宿主分支见 [`s1a-bridge.md`](s1a-bridge.md) 第二节，此处不复制。只有一条必须记住：`1` 是 seal 自己坏了（没有结论），不是一次命中。

## 5. 验 / Verify

配密钥后每次 `--record` 都进 HMAC 链；`trail --verify` 只有 `ok` 才 rc=0，`insufficient`（没得验）同样 rc=2。

```bash
export SEAL_HMAC_KEY_FILE=/etc/seal/hmac.key   # 或 SEAL_HMAC_KEY；前者密钥值不进环境变量
seal check --record --command "rm -rf /" ; echo rc=$?    # 2
seal trail --verify ; echo rc=$?                          # 0 才算验过
```

## 6. 四处坑 / Pitfalls

**坑一：建议把 `.seal/` 加进被审仓的 `.gitignore`。** 否则账本可能被 `check` 当未跟踪文件审到
（账本 detail 含密钥形态串时会命中自身 A2 永久拦死——引擎只排除账本 `.seal/trail.jsonl` 与锁文件，
不整体排除 `.seal/` 目录，`.seal/` 下其余文件仍会进审计；仍建议加 ignore 防污染，但无账本时 doctor 会把该 ignore 行视为留痕线索而报 trail WARN）。

**坑二：被 `.gitignore` 排除的文件 `check` 看不见。** 把 `.env` 加进 ignore 是常见防御姿势，却也同时让 A1 失明。
要审就显式喂 `--diff-file`，或调整 ignore 规则（见 changelog 已知限制 6）。

**坑三：hook 里别用 `npx` 拉最新版。** 审计结果必须可复算，版本漂移会让同一次提交两次跑出不同结论。最小可用 pre-commit：

```bash
#!/bin/sh
# .git/hooks/pre-commit —— 版本钉死，失败即拦
node ./node_modules/sofagent-seal/dist/cli.js check --staged || exit 1
```

**坑四：子目录里的 `seal-tools.json` 会向上合并自发扩权。** 工具清单从被审目录逐级向上查找，
子目录里放一份更宽的清单（或被审 Agent 写进去）即可让工具面放行更多工具——清单属声明文件，
自签风险同已知限制 8。对策：清单纳入 `config.shieldPaths`，或只在仓外投放。

## 7. 判据 / Acceptance

接完自检四条，全过才算接好。

```bash
# 下面四处 `seal` 指 PATH 上的 bin：npx 的临时 bin，或 node_modules/.bin/seal
seal --version                                  # 出包版本，非空
seal check --cwd <仓>; echo rc=$?               # 空仓/无改动仓 2（零覆盖）；有无害改动 0；命中 2
seal trail --verify; echo rc=$?                 # 至少 2 条非 pass 记录且链 ok 才 0；空账或不足 2 条为 insufficient rc=2
seal doctor; echo rc=$?                         # 无 critical 为 0（非 critical 告警也可为 0）
```
