# CONTRIBUTING

谁能提什么、走哪条渠道、多久响应。

## 1. 反馈三类

| 类型 | 例 | 走哪 |
|---|---|---|
| 规则问题 | 某条规则误拦 / 漏拦、`match` / `notMatch` 样例不对 | issue 标题写 `rules/<规则号>`，附 diff 片段与期望 rc |
| 工具问题 | 五命令旗标行为不符 `--help`、`trail --verify` 读数错 | issue 标题写 `cli/<命令>`，附命令与输出 |
| 文档问题 | 面体系自相矛盾、接入步骤跑不通 | issue 标题写 `docs/<件名>`，附原文行号 |

## 2. 采用与响应

采用版本：随本仓 v1.0.0 发布。唯一响应人是维护者，托管启用后走 issue；时限 3 / 10 个工作日。

## 3. 提交前自查

```sh
npm test                          # 构建后全绿才算过
node scripts/check-consistency.mjs  # 旗标对账 + 引用 + 表格；rc=0
bash scripts/toy-check.sh           # toy 七步全绿；rc=0
```

三条都过再提。规则改动是契约变更：PR 标题加 `[contract]`，维护者显式批准（见 `AGENTS.md` §5）。

## 4. 本地差异：CI 与仓外工具

- CI（`.github/workflows/selfcheck.yml`）：装依赖、构建 dist、跑 `npm test`（行为与规则断言；条数不写死在文档里，以当轮 `ℹ tests` 读数为准）、跨文件一致性、演示可跑与演示判定。
- 文档规范校验不进本仓 CI。`scripts/check-consistency.mjs` 只查判据确定的项——跨文件 `§N` 节号与 `:行号` 引用、表格列数与表头一致、changelog commit hash 存在、
  README 引用的仓内路径存在、五命令旗标与 help 双向对账（含描述层）；**不查**标题跳级与行宽，贡献者按 §3 自查即可。
