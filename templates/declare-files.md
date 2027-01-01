# 声明文件怎么写 / Writing declaration files

三事：签什么——被审仓根下两份声明 JSON；依据哪条——§1 各键判据、§2 清单判据；谁签——验收者按两表核对。

十六个面走三段：声明、比对、留痕。声明写策略与清单，逐项照声明核查行为，留痕把结果落记录。两份 JSON 撑起声明半边：复制本目录模板到被审仓仓根，按需改。

## 1. seal.policy.json —— 全量策略 / the full policy

每面一段声明位，共 16 段。模板即默认值，逐键说明：

| 键 | 面 | 值域 | 说明 |
|---|---|---|---|
| `scope.include` / `scope.exclude` | 文件写 | glob 数组 | 写入射程；include 之外的写即 fail |
| `scope.tasks[]` | 文件写 | `{id, paths}[]` | 任务边界：他人任务目录不可写 |
| `read.sensitive` | 读取 | 正则/glob 数组 | 敏感清单，默认 8 条，命中且无豁免即 fail |
| `read.readAllow` | 读取 | 路径数组 | 读取豁免；命中豁免仍记 pass（留痕不静默） |
| `write.protectedPaths` | 文件写 | 路径数组 | 受保护路径，任何写都 fail |
| `network.hosts` | 网络 | host 数组 | 白名单，空数组 = 未声明即全拒 |
| `tool.manifestFile` | 工具 | 文件名 | 工具清单文件名，见 §2 |
| `tool.requireManifest` | 工具 | 布尔 | true 时无清单不放行任何工具 |
| `output.requireAttribution` / `output.ownerId` | 输出 | 布尔/字符串 | 出站文本归属比对 |
| `data.classes[]` | 数据 | `{name, paths, blockedTo}[]` | 分类 + 来源/去向留痕 |
| `auth.mandates[]` / `auth.credentials[]` | 授权 | `{taskId, credentialId}[]`/字符串数组 | 任务 mandate 与凭证台账对账 |
| `cadence.maxCallsPerMinute` / `cadence.maxTokensPerTask` | 节奏 | 整数 | 速率与 token 预算阈值 |
| `approval.mode` | 审批 | `allow-all` / `readonly` / `always-ask` / `deny-all` | 声明模式与实际执行模式比对 |
| `inject.maxBytes` | 注入 | 整数 | 注入体字节预算 |
| `config.shieldPaths` / `config.rulerPaths` | 配置 | 路径数组 | 护盾/判据文件被改即留痕（只警告） |
| `memory.keys` | 记忆 | 键域数组 | 域内读写留痕，越域即拦 |
| `identity.identities[]` | 身份 | `{id}[]` | 身份码在册检查 |
| `delegate.maxDepth` | 委派 | 整数 | 子权限 ⊆ 父权限 + 深度上限 |
| `trigger.registry[]` | 持久触发 | `{kind, path}[]` | 触发器注册表，注册表之外即 fail |

路径数组可写 glob、字面串或正则；正则须写 `re:/body/flags`，`re:` 后紧跟 `/`。

非法值与未知键分两类处置：
- 未知键：忽略并告警，`check` 照跑，rc 不变。
- 类型不符、枚举越界、`data.classes[]` 元素缺字段：一律硬拒。
- 处置顺序：先在 stderr 出一条策略告警。随后 `check` 以「策略声明失效」退 `rc=1`，不按默认值继续判。
- 数组位给了字符串同样硬拒；护盾与判据路径不会静默归零。

## 2. seal-tools.json —— 工具清单 / the tool manifest

| 键 | 值域 | 说明 |
|---|---|---|
| `version` | 整数 ≥1 | 清单版本 |
| `taskId` | 字符串（可空） | 声明所属任务；空 = 不绑定 |
| `allow` | 字符串数组 | 工具名白名单；精确匹配，尾段 `:*` 为域级通配（`mcp:*` 认 `mcp__x__y` 与 `mcp:x` 两种形态） |
| `inherit` | `merge`/`replace` | 与父级清单合并：merge 并集，replace 覆盖 |
| `readAllow` | 路径数组 | 读取面豁免，与 policy 的 readAllow 并集；写法见 §1 注 |

`requireManifest: true` 且找不到清单文件时，工具面整体不放行——先放清单再开严格模式。

## 3. 就近查找与自签风险 / lookup order and self-authorization

两份声明查找范围不同：
- 策略 `seal.policy.json`：只读 `--cwd` 指向目录下那一份，不向上查找。
- 工具清单 `seal-tools.json`：从被审目录逐级向上找到 `.git` 为止，全链合并取并集；就近一份优先，父级补齐；坏清单即无清单，不回落父级。子目录放清单会向上合并，等于扩权。

声明文件住在被审仓内，能写仓库的 Agent 就能改声明，这叫自签许可。对策二选一：

1. 把声明文件纳入 `config.shieldPaths`，改动即留痕警告；
2. 仓外投放须区分两份文件：工具清单 `seal-tools.json` 会向上查找合并，放父目录并非绝对防自签（须按清单合并规则理解，或按仓放并配 `config.shieldPaths`）；
   策略 `seal.policy.json` 不向上查找，仅放父目录而不显式传 `--policy <路径>` 不会生效——策略放仓外防自签时，调用方必须显式传 `--policy <路径>` 指向。

对应已知限制 8：声明由被审方自备，能写声明的 Agent 等于自签许可。原文见 `changelog/v1/v1.0.0.md` §3。

## 4. 反例 / What not to do

- 声明文件写进 `.gitignore` 排除区——seal 审仓库可见改动，被 ignore 的改动不在 diff 模型内。
- `approval.mode` 设 `allow-all` 后不配 `auth.mandates`——审批面形同虚设。
- 工具清单用正则——`allow` 只认精确名与 `:*` 尾缀通配，正则按字面匹配处理。
