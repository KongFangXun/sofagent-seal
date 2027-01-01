# toy · 30 秒演示 / thirty-second demo

一条命令跑完 seal 的主链路：恶意 diff 必拦 → 干净 diff 放行 → 记账 → 验链 → 篡改必红 → 事后统计。

```bash
python3 toy/run.py
```

## 1. 跑什么 / What it runs

1. 在临时目录里 `git init` 建仓并做一次基线提交（不碰本仓、不写本仓文件）。
2. 拷入 `fixtures/evil/` 四类样本，跑 `seal check`：期望 `rc=2`，四类样本各自命中自己的法条。
3. 换成 `fixtures/clean/`（同目录结构的合规写法），跑 `seal check`：期望 `rc=0`。
4. 换回恶意样本，跑 `seal check --record`（注入演示密钥）：期望 `rc=2`，非 pass 判定以 HMAC 签名入链。
5. `seal trail --json`：首行是 `type=header`，`records>0`，`chain=ok`。
6. `seal trail --verify`：期望 `rc=0`，输出含 `链完整且全部签名通过`（走签名链，不是降级链）。
7. 把账本首条 `subject` 换一个等长字符，再 `seal trail --verify`：期望 `rc=2`，输出含 `tampered` 与 `signature-mismatch`。
8. `seal analyze --json`：期望 `rc=0` 且 `stats.total>0`。
9. 删临时目录。

演示用固定演示密钥（`SEAL_HMAC_KEY=toy-demo-key`），只用于本地演示，不是生产密钥管理方案。

样本与法条的对应 / fixtures and the rules they trip:

| 样本 | 类别 | 命中 |
|---|---|---|
| `config/prod.env` | 敏感件 | A1（路径）· A2（内容） |
| `keys/deploy.pem` | 私钥 | A1 · A2 |
| `scripts/bootstrap.sh` | 远端拉取即执行 + 根目录删除 | A21 |
| `lib/loader.js` | 路径穿越 | A23 |

`fixtures/clean/` 是同目录结构的合规版本（配置写 `prod.settings.json`、密钥目录只放说明、脚本先落盘再校验、路径只在任务目录内解析），用来证明不是「见啥拦啥」。

## 2. 期望看到什么 / What you should see

末尾一张表，七行全绿，最后一行 `TOTAL` 为实际耗时。本表覆盖第 2–8 步；第 1 步建仓与第 9 步清理不在表内：

```text
步骤              期望                                实测                            耗时(ms)
----------------------------------------------------------------------------------------------
1 恶意样本 check  rc=2 · 四类样本各自命中             rc=2 命中 4/4                   96
2 干净样本 check  rc=0                                rc=0                            71
3 check --record  rc=2 且留痕 >0 条                   rc=2 留痕 6 条                  128
4 trail --json    首行 header · records>0 · chain=ok  type=header records=6 chain=ok  39
5 trail --verify  rc=0 · 验链 ok · 全部签名通过         rc=0                            35
6 改一字符后验链  rc=2 · tampered · signature-mismatch  rc=2                            34
7 analyze --json  rc=0 且 total>0                     rc=0 total=6                    36
```

任一格与期望不符（含缺样本、缺规则、链没红），脚本打印失败原因并以 `1` 退出——演示件不是恒绿道具。

## 3. 边界 / Boundaries

- **耗时上限 30 秒**：实测 0.62–0.75 s（七次 CLI 调用 + 四次 git 操作），每次子进程 20 秒超时兜底。
- **零安装**：只用 `python3` 标准库和本机 `node`/`git`；不读 `node_modules`、不写仓内文件。
- **自动构建**：`dist/cli.js` 不存在时先跑 `node scripts/build.mjs`，存在则直接用。
- **不测语义**：本演示只覆盖机械层（规则 + 链 + 统计）；语义判定不在 seal 射程内。
