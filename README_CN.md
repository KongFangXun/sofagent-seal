<p align="center">
  <img src="./sofagent.png" alt="sofagent logo" width="120" />
</p>

# sofagent-seal

围绕 git diff 的持续审计引擎：拦得住、记得住、改不了。[English](README.md)

## 1. 定位

seal 审「Agent 改了什么」，对照的是 git diff。只跑确定性规则：不调模型、不出概率、不做规则命中之外的裁决。
命中即 `rc=2`，毫秒级，无状态。

加 `--record` 时每次判定进一条链。配了密钥（`SEAL_HMAC_KEY` 或 `SEAL_HMAC_KEY_FILE`）是 HMAC 链；
未配则退化为无签名降级链，只能证明结构连续，不能证明内容未被改写。seal 按 S1M 定义的 schema 校验并盖章，
自身不立 schema。

## 2. 怎么跑

需要 Node >= 24 与 git，运行时零依赖；在仓根执行：

```sh
npm install && npm run build
node dist/cli.js doctor
node dist/cli.js check          # rc=2 即拦；零覆盖也是 rc=2
node dist/cli.js trail --verify # ok / tampered / unverifiable / insufficient
python3 toy/run.py              # 上限 30 秒
```

退出码：`0` 绿 · `2` 拦截/链断/零覆盖 · `1` 用法或运行错误。零覆盖 = 0/16 面。其余边界见 [changelog](changelog/v1/v1.0.0.md) §3 已知限制。

含 NUL 字节的文件一律按「不可判」拦截——`logo.png` 这类二进制资产也算，入库与否都一样。

上手路径：

- 集成者：读 [integration](docs/integration.md)，再读 [s1a-bridge](docs/s1a-bridge.md)。
- 审计者：读 [16-surfaces](docs/16-surfaces.md)，再读 [three-phase](docs/three-phase.md)。

## 3. 家族位

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing)。
S1A = S1M + SEAL；FDEing 是方法论，RATCHET 是驱动者，均非加数。
仓名与边界以 [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md) 为准。

## 4. 限制与下一步

已知限制摘要，完整十条见 [changelog/v1/v1.0.0.md](changelog/v1/v1.0.0.md)：无密钥时链无签名；
尾条删除与整本回滚查不出；指纹含绝对路径；JSON 键序敏感；`--record` 只落非 pass；被 ignore 的文件不审；
声明文件由被审方自备；编码层候选串有每窗上限；正则护栏是形态判据：连续可变量词 <6（含固定分组 / 环视 / 零宽 + 5 可变单元）不护，长输入可挂秒级到分钟级，阈值归所有者。

- 规则：[data/rules/](data/rules/)。维护者：[AGENTS.md](AGENTS.md)。贡献：[CONTRIBUTING.md](CONTRIBUTING.md)。

MITNC-1.1 许可（源码开放，非 OSI 开源），见 `LICENSE` 与 `PATENTS`。
