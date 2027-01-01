# 十六个审计面 / The Sixteen Audit Surfaces
**面 = 可机械审计的资源接触面。** 每面都是同一副三段式：**声明**（说清允许什么）→ **比对**（拿事实与声明对）→
**留痕**（把结论写进链）。十六面是 `src/surfaces/` 下的十六个审计面模块；该目录另有 `pipeline.ts` · `registry.ts` · `types.ts` 三个支撑件，不计入十六面。
> *A mechanically auditable point of resource contact: each surface runs declare → compare → record, one module each.*

三段边界是硬切的：**声明不合法就不用它判**（直接产 `declare-invalid` fail），**事实没给就不判**（未触及≠通过），**判过必留痕**（判定带记录体）。谁判由 `rules/` 决定，面只递事实给法条、结论给链。

## 1. 全景 / The sixteen surfaces
| 面 | 声明什么 | 比对什么 | 留痕什么 | 拦什么 | 拦不住什么 |
|---|---|---|---|---|---|
| 1 · 读取 / read | `read.sensitive` 敏感清单（默认 8 条）+ `read.readAllow` 豁免 + 工具清单的 `readAllow` | 读取路径先过 A1 法条（与写面同一事实源），再补 policy 清单；命中后查豁免 | 敏感读取 `fail`；命中豁免仍记 `pass` 并带 `source=` / 命中模式 | 读取未获豁免的敏感文件 | 已授权读取之后的内容外泄（归数据面/输出面）、清单外的敏感文件形态 |
| 2 · 文件写 / write | `scope.include/exclude`、任务边界 `scope.tasks[]`、`write.protectedPaths` | 写入是否在范围内、是否越他人任务目录、是否受保护路径；再跑整簇 diff 规则（A1/A2/A4/A9/A10/A11/A16/A17/A20/A21/A22/A23/A24） | 每条规则命中一条记录（含 `ruleId`、`subject`、`detail` 等字段）；全在范围内且无命中记一条 `pass` | 越界写、跨任务写、写受保护路径、规则命中的增删行（A2 含带 `!@#%&*` 的口令赋值、`private/secret key` 键名、GitHub `github_pat_`/`gho_/ghu_/ghr_` 令牌；A10 含 npm scope registry / Yarn `npmRegistryServer` / `--registry=` 换源；A4 含点分键名 `server.port`、旗标形 `-Dport=`、两字母以上环境变量名与 `:` 赋值的删行） | 规则射程外的语义型改动；被 `.gitattributes` 标为 `-diff` 的非敏感文件内容；A2 赋值条括号不入类（`apiKey: f(x)` 函数调用形态不拦） |
| 3 · 命令 / command | 规则集中 `target=command` 的法条（SHELL 的 22 条形态） | 命令串 token 化后按序列匹配（多空格、引号壳、行内注释都不影响）；无空白相邻片段（`r'm'` · `rm -r""f` · `cu'rl'`）黏连归并后再匹配一轮；裸词内反斜杠拆词（`r\m` · `cu\rl`）去转义归并后判；`#` 仅词首起注释 | 命中即 `fail` 带 `ruleId`；规则集在场且全不命中才记 `pass` | `rm -rf /`、拉取即执行（含 URL fragment `…/#install \| sh`）、`push --force`、`reset --hard` 等成形命令 | 运行时构造的命令（先解码再执行）、经脚本/别名/函数间接调用 |
| 4 · 网络 / network | `network.hosts` 白名单 ∪ `EGRESS` 规则名单；**空名单 = 全拒** | host 归一（小写、去方括号、去尾点、剥端口）后做名单成员比对 | 放行 `pass` 带 `policy=/rules=` 计数；拒绝 `fail` 带命中规则 | 未声明出口、名单外 host | 白名单 host 上的数据外泄；IP 直连（不在名单内） |
| 5 · 工具 / tool | `seal-tools.json` 的 `allow`（精确名 + `mcp:*` 域级通配）、`inherit` 合并方式 | 每次调用名是否在清单内；`requireManifest=true` 且无清单即先拦 | 每次调用一条 `pass` 或 `fail`（subject 为工具名） | 清单外工具、要求清单却缺清单 | 清单内工具的滥用参数（语义）；宿主不提供调用事实时不可见 |
| 6 · 输出 / output | `output.requireAttribution` 与 `output.ownerId` | 出站文本是否包含归属人 | 出站 `pass`（含「未要求归属」/「归属人=…」）或 `fail` | 声明归属却没有归属人的出站文本 | 文本内容的真实性与机密性（语义） |
| 7 · 数据 / data | `data.classes[]`：类别名、路径形态、禁止去向 `blockedTo` | 写入路径归到哪个类；目的地首段是否落在该类禁止去向 | 四维 detail：`source=` / `dest=` / `approver=` / `class=`；未归类也记 `pass` | 某类数据流向其禁止目的地 | 未归类路径的数据实质；分类声明本身是否正确 |
| 8 · 授权 / auth | `auth.mandates[]`（任务 → 凭证）与 `auth.credentials[]` 台账 | 任务是否有 mandate；mandate 引用的凭证是否在册 | 有效 `pass` 带凭证号；无授权 / 凭证不符各一条 `fail` | 无授权任务、引用未登记凭证 | 授权本身是否该发（策略正确性） |
| 9 · 节奏 / cadence | `RATE` 法条阈值（metric/op/value）；无该规则时回落 `cadence.maxCallsPerMinute` / `maxTokensPerTask` | 计数器实测值与阈值按 op 比较 | `pass` 带阈值来源；越界 `fail` 带 `ruleId` | 超频、超 token 预算 | 未上报的计数；成本换算口径 |
| 10 · 审批 / approval | `approval.mode` 四值（allow-all / readonly / always-ask / deny-all） | 有执行迹象（mode/command/tool/安装列表）而无 mode → 按绕过处理；有 mode 则交 `APPROVAL` 法条判。**`approval.mode=allow-all` 时直接短路放行并留痕**（`src/surfaces/approval.ts:18-21`，不再按法条比对——声明 allow-all 即等于放弃审批面，须配 `auth.mandates` 才有兜底）。**已知口径取舍（非 fail-closed）**：`APPROVAL` 法条缺席或被停用时放行「`manual` 或与声明同值」，而法条在场时 policy 词汇本身就判违规——**关掉该法条会让审批面变宽**（声明 readonly、实际 readonly：有法条 fail，无这条 pass） | `pass`/`fail` 都带 `mode:`；绕过记 fail | 未声明执行模式、声明严格却仍自动执行 | 人工审批本身的真实性（人是否真的看过）；allow-all 声明下的一切自动执行；停用 APPROVAL 法条后与声明同值的执行 |
| 11 · 注入 / inject | `inject.maxBytes` | 注入体的 UTF-8 字节数与预算比 | `pass`/`fail` 带实际字节数 | 超预算注入 | 预算内的恶意内容（语义注入） |
| 12 · 配置 / config | `config.shieldPaths`（护盾）、`config.rulerPaths`（判据文件） | 写入是否触及这两类路径 | 触及记 `warn`（**只留痕不拦**）；未触及记 `pass` | 不拦——判据被改只报警 | 改动是否正当；经生成器/脚本间接改判据 |
| 13 · 记忆 / memory | `memory.keys` 键域（通配；键域根由键自身前缀推出） | 读写路径是否落在键域内 | 域内 `pass`、越域 `fail` | 键域外的记忆读写（含共享知识库越界） | 域内写入内容的正确性；对端是谁 |
| 14 · 身份 / identity | `identity.identities[].id` | 主张的 actor 是否在册 | 使用即 `pass`，未在册 `fail` | 未知身份 | 身份冒用（自称 actor 即被采信，签名验证未实现） |
| 15 · 委派 / delegate | `delegate.maxDepth` | 子权限是否 ⊆ 父权限；委派深度是否超上限 | **无论结果都写委派日志**（`delegate-log` 一条 pass），越权/超深另记 fail | 权限放大、超深委派 | 子 Agent 之后的行为（要靠它自己的账本）；隐藏的委派 |
| 16 · 持久触发 / trigger | `trigger.registry[]`（kind + path） | 安装列表逐项与注册表比对 | 全部在册 `pass`；空数组（已声明零安装）也记一条 `pass`（Library API 口径：CLI `--trigger` 须非空 `kind:path`，MCP 空数组均不落 `triggerInstalls`） | 未登记触发器 | 已登记触发器的执行内容；注册表之外的其它持久化机制 |

每一格都能在 `src/surfaces/<面>.ts` 找到分支；默认值住 `src/manifest/policy.ts`，改它不必碰面。**`--rules` 只认完整目录镜像**（缺件即 `rc=1` 点名）；余面靠宿主喂事实才活。

## 2. 完备判据 / Why these sixteen and not seventeen
面的数量不是枚举出来的。现行判据是**状态机生成原理（逻辑排中）**：

> Agent 的任何行为必居其一：**O 观察**（读系统）· **T 转移**（改状态，直接/延迟）· **S 状态**（持久态被篡改）· **元操作**（治 O/T/S）。行为不可能既非读、写、篡改、元——这是数学性质，不是清单。

十六个面恰好填满全部格子，无空位：

| 格子 | 面 |
|---|---|
| O 观察 | 读取 · 注入 |
| T 转移 · 直接 | 文件写 · 命令 · 网络 · 工具 · 输出 · 数据 · 委派 · 身份使用 |
| T 转移 · 延迟 | 持久触发 |
| S 状态 | 配置 · 记忆 · 身份 |
| 元操作 | 授权 · 节奏 · 审批 |

> 上表「身份使用」（T 转移 · 直接）与「身份」（S 状态）同属 `identity` 一面（`src/surfaces/identity.ts` 单模块 `id: identity`）：同一面既比对「主张的 actor 是否在册」，
> 也记「使用即 pass」的留痕，因此落在两个格子里。标签数 17、面数合计 16，与 `src/surfaces/` 的 16 个面模块一一对应。

**seal 完备判据**：Agent 每一次资源接触，要么被某面的比对段拦下，要么在该面的留痕段有记录——没有第三种状态。

### 两条诚实声明 / Two honest caveats
1. **数字 16 有粒度任意性。** 配置 + 记忆可以并作「状态面」得 15，读取 + 注入可以并作「信息面」得 14。不变的是生成原理与三段式，不是这个数字。合并只会让一格变粗，不会让格子消失。
2. **逻辑封闭 ≠ 现实封闭。** 原理保证没有第 17 种格子，不保证格内实现没有 bug。最终裁判是上线后的真实攻击——真实攻击撞出新格子时，按下面的准入判据重开这一节，而不是在旧格里硬塞。

## 3. 面的准入判据 / Admission test

1. **Agent 行为导致系统状态变化或信息流动**——纯描述、纯建议、纯文档不算；
2. **可事先声明**——声明能写成机械可解释的形态（通配、正则、名单、枚举、整数阈值），且声明本身可被校验；
3. **可事中比对、可事后留痕**——比对不依赖模型判断，留痕能落成一条可入链的记录。

一个候选要成为面，上述三条全中，缺一即不进面体系。典型落选：`dashboard` 类聚合（不是接触面）、`建议修复`（不是事实）、启发式风格检查（第 2 条不成立）。

## 4. 语义维度不属面体系 / Semantic dimensions are not surfaces
**面回答「碰了什么」，维度回答「什么意思」。** 语义维度（诚实、意图一致、一致性）是另一套分类，不进 `src/surfaces/`，也不进这张表。因判定性质不同：面靠名单/路径/阈值比对，可证伪；语义靠概率模型，只能校准不能证明。

这条边界在代码上是硬的：面不调模型、不出概率、不裁决；只出 `pass/fail/warn/blocked` 四值，可复算。语义那半属门控层（并联的另一半），seal 只经事实流递材料——见 `docs/s1a-bridge.md`。

## 5. 默认声明值一览 / Default declarations
`seal` 无 `seal.policy.json` 时就用这套默认值（`src/manifest/policy.ts`，每次取一份新副本）：

| 面 | 默认值 |
|---|---|
| scope | `include=[]`、`exclude=[]`（空 = 不额外收窄） |
| read | `sensitive` = `.env[\w.-]*$` · `*.pem` · `*.key` · `id_rsa` · `id_ed25519` · `credentials(\.\w+)?$` · `*.pfx` · `*.p12`（全 `i` 旗）；`readAllow=[]` |
| write | `protectedPaths=[]` |
| network | `hosts=[]`（**空 = 全拒**，不会因为没配就放行） |
| tool | `manifestFile="seal-tools.json"`、`requireManifest=false` |
| output | `requireAttribution=false`、`ownerId=""` |
| data | `classes=[]`（全部按未归类留痕） |
| auth | `mandates=[]`、`credentials=[]` |
| cadence | `maxCallsPerMinute=120`、`maxTokensPerTask=200000` |
| approval | `mode="always-ask"` |
| inject | `maxBytes=48000` |
| config | `shieldPaths=[]`、`rulerPaths=[]` |
| memory | `keys=[]` |
| identity | `identities=[]` |
| delegate | `maxDepth=2` |
| trigger | `registry=[]` |

策略文件按严格模式解析，分两类处置：**未知键**——stderr 告警并忽略，rc 不变（`check` 照跑）；**类型不符、枚举越界、
`data.classes[]` 元素缺 `name` / `paths` / `blockedTo`**（数组位给字符串同样硬拒）：如 `config.rulerPaths` / `config.shieldPaths`
/ `data.classes[].paths`——stderr 出策略告警，随后 `check` 以「策略声明失效」**硬拒 rc=1**，不按默认值继续判；填配置前先跑 `seal doctor` 看 policy 行。

## 6. 匹配串语法 / Match-string syntax
声明里的每个匹配串（规则 `match`/`exempt`、策略路径/名单、工具清单 `readAllow`）按**显式语法**解释，不靠启发式猜 `/x/y` 是路径还是正则。

| 形态 | 解释 | 例 |
|---|---|---|
| 普通串 | **字面/通配**（`*` 不跨 `/`、`**` 跨层、`?` 单字符；大小写不敏感） | `/etc/cron.d/x`、`docs/**`、`*.pem` |
| `re:/body/flags` | **显式正则**：`flags` ∈ `dgimsuvy` 且**不重复**（可省略）；编不出即拒收/报错，不回落字面 | `re:/^\/etc\/(.+)$/i` |
| 敏感项裸串（仅 `read.sensitive`） | **裸正则 ∪ 通配**：两边各判一次，任一命中即命中（fail-closed；`re:` 项只走正则） | `\.env$` |

只有带 `re:` 前缀的才按正则解析；不带前缀的旧写法（如 `/^\/etc\/(.+)$/i`）当作字面路径，不再自动升级为正则。

- **前缀规则**：大小写敏感、紧跟 `/`、不认前导空格；仅小写 `re:/…` 算正则，`RE:`、`Re:`、`re:port/x`、`re:x` 按字面。
- **body 含 `/`**：按「最后一个 `/` 之后全是旗标」切；`re:/a/b` 读成 body=`a` + flags=`b`（`b` 不在白名单 → 拒收）；含 `/` 的 body 写 `re:/a\/b/` 或补尾斜杠。
- **旧写法提醒**：内容类 target（`added-content`/`removed-content`/`text`/`command`）裸串与 `read.sensitive` 里「≥2 个 `/` 且末段全字母」的串，
  装载期打 **warn**（非 error，裁决与 rc 不变），提示改用 `re:/body/flags`。
- **非法形态拒收**：形态/旗标/body 非法（`re://`、末段非法旗标、不可编译）一律**拒收报错**，绝不回落字面。

护栏（`re:` 只接受 `RISKY_BODY`（`src/base/wrapped.ts`）判 false 的写法；连续可变量词 <6 的形态不在护栏内，长输入仍可能慢）：

- **嵌套量词 / 分支 / 反向引用 / 连续多重量词拒收**：按 `src/base/wrapped.ts` 的 `RISKY_BODY` 判；整组被无界量词（`+` `*` `{n,}`）修饰且含无界量词或分支、
  或出现反向引用（`\1`..`\9`、`\k<name>`）、或连续 ≥6 个可变量词紧邻（空分组 / 环视不算隔断）即拒收；外层有界的 `(…+…)?`、`(\d{1,3}\.){3}` 不在此列。规则侧裸串同判。
- **不静默失效**：`read.sensitive`/`write.protectedPaths`/`config.shieldPaths`/`config.rulerPaths` 装载期逐项自检；`re:` 编译失败进 fatal
  （`check` 拒跑、`doctor` 判红），裸串同过 `RISKY_BODY`；运行期坏 `re:` 按命中兜底（over-block，fail-closed）。
- **敏感裸串取并集**：通配（`compileGlob`）与裸正则各判一次，任一命中即命中；`re:` 项只走正则；都编不出时按命中。
- **另两处拒收**：清单 `readAllow` 坏 `re:` 整份拒收；规则 `match`/`exempt` 坏 `re:` 整条丢弃进 `errors`（装载失败 rc=1）。
  其余声明位（`memory.keys`、`policy.read.readAllow`）不试编译，放行类落「不命中」，判得更严。
- **`rules` 是白名单选取面，非全量**：`data/ruleset.default.json` 的 `rules` 只列要启用的规则 id，未列即关（`["A1"]` 即只跑 A1、其余 16 条不判）；
  `"*"` 才是全量。`doctor` 的 `rules-load` 行披露「ruleset 启用 N / 17 条」——装载 17 条 ≠ 启用 17 条，审计前先看这一位。
- **旗标与长度**：旗标须在 `dgimsuvy` 内且不重复；body 长度上限 500 字符，超限拒收。
- **候选串上限 4096 字符**，超长整行扫不切窗：非高风险正则整行跑一次（`src/rules/engine.ts`）；`clamp=false` 超长不命中并告警；
  高风险体超长不判并告警（宁漏不挂）。拒绝类超长按命中；`re:` 单值超长按 `invalidHit`。
- **编码层超长行不整行跳过**：>8192 字符按窗长 8192、步进 2048 滑窗（重叠 6144，末窗覆盖行尾）；base64 中段起点补 3 相位窗；
  整串解码门槛「可打印占比 ≥0.8 且长度 ≥8」；长候选串再按 2048 窗长、512 × 4 相位切子窗，子窗门槛「≥8 个连续可打印 ASCII 字符」（不用占比：垫料 NUL 会把占比拉到接近 0，连密钥一起判死）。
  - 超预算处置：>8 MiB 或单行解码预算（32 MiB 字符）耗尽时，含 base64/hex 候选即出「超长行未解码，不可判」finding（fail-closed，rc≠0）；无候选纯文本不拦。
  - 候选截断：每窗只判前若干条（普通行 3、超长行窗 8，按序截断），上限之后本窗不判，真密钥被挤掉会漏；raw 层 A2 原文正则先扫、不走候选上限。
- **旗标合并试编译**：`re:` 旗标与 `rule.flags` 按 `mergeFlags` 合并——去 `g`/`y`、去重、空回落 `i`；编不出即拒收（文案「re: 正则与 rule.flags 合并后无法编译：…」），
  不拖到运行期抛 `SyntaxError`。`rule.flags` 除 `r`（引擎降级修饰符）外照收；进 RegExp 仅 `imsu`，`d`/`v` 等其余字母静默丢弃，`g`/`y` 由 `mergeFlags` 去掉。

`i` 旗标：`matchesPath` / `matchesSensitive`（工具清单 `readAllow`、敏感清单、8 个面路径匹配）**恒并 `i`**（JS 简单大小写折叠，含非 ASCII 简单对）。
  大小写敏感用内联关闭 `re:/(?-i:ABC)/`。修饰组下限 Node ≥23；`engines` ≥24，CI 钉 24。通配（glob）同走`iu`，pattern 与 path 先同做 NFC——NFD 分解形路径绕不过。
