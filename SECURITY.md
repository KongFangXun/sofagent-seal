# SECURITY

安全漏洞怎么报、支持到哪。

## 1. 范围与版本

采用版本：随本仓 v1.0.0。三类在范围内：规则绕过（该拦的 diff 不拦）· 账本链伪造（改账本后 `trail --verify` 仍 ok）· 退出码误绿（拦截判成 `0`）。
不在范围：语义层判断（seal 不调模型，误判归语义门控）；账本文件本身的 OS 级保护（归调用方文件权限）。

## 2. 本地差异与渠道

CI consistency 格跑 `npm test`（六键汇总与临时件检查）、`scripts/check-consistency.mjs` 与 `AGENTS.md` §2 sha256 对账；
toy 格跑 `toy/run.py` 与 `scripts/toy-check.sh`。报告走 issue 标题 `sec/<件名>`，
唯一响应人是维护者；托管启用前（见 `CONTRIBUTING.md` §2）不设公开渠道，期间经维护者渠道反馈——本地克隆者向维护者会话直接报告。
时限：确认 3 个工作日 · 修复评估 10 个工作日。

## 3. 提交前自查

```sh
node dist/cli.js trail --verify   # 篡改账本后须 rc=2
node scripts/check-consistency.mjs  # rc=0
```
