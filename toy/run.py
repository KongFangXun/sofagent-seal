#!/usr/bin/env python3
"""seal 30 秒演示 / the thirty-second seal demo.

在临时 git 仓里跑一遍四命令的主链路：恶意样本必拦 → 干净样本放行 → 记账 → 验链 → 篡改必红 → 统计。
不装 seal、不写本仓、不碰 node_modules；只用 python3 标准库与 node 内建。

    python3 toy/run.py

全绿退出 0；任一步与期望不符退出 1（演示件不是恒绿道具）。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "dist" / "cli.js"
NODE = shutil.which("node") or "node"
EVIL = ROOT / "toy" / "fixtures" / "evil"
CLEAN = ROOT / "toy" / "fixtures" / "clean"
FIXTURE_DIRS = ("config", "keys", "scripts", "lib")
STEP_TIMEOUT = 20  # 秒；每一步都有上限，卡住即失败而不是挂死
# 只为本地演示走签名链，不是生产密钥管理方案。
# toy-check.sh 会经 SEAL_TOY_KEY 注入每次随机的密钥：空壳 run.py 拿不到本次密钥，就无法预跑一条真链塞进保留仓。
DEMO_KEY = os.environ.get("SEAL_TOY_KEY") or "toy-demo-key"


def git(repo: Path, args: list[str]) -> str:
    """跑一条 git 命令（同步、有超时）/ run one git command with a timeout."""
    out = subprocess.run(
        ["git", *args],
        cwd=str(repo),
        capture_output=True,
        text=True,
        timeout=STEP_TIMEOUT,
    )
    if out.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{out.stderr.strip()}")
    return out.stdout


def cli(repo: Path, args: list[str], *, signed: bool = False) -> tuple[int, str, str]:
    """跑一次 seal CLI（同步、有超时）。

    signed=True 时注入 DEMO_KEY：写账本与验链都走 HMAC 链；不落痕的 check 不注入，
    保持「无密钥也跑得起来」这条边界可见。

    每次真调后打一行调用痕迹 `[toy-call] <nonce> <args> rc=<rc>`：nonce 来自 env SEAL_TOY_NONCE
    （toy-check.sh 本次随机注入，不经 stdout）。toy-check 据此核「七步的 rc 来自真调用」——
    空壳可以把七步表写死 print，但带不上本次的 nonce（R1 反例：现调 check --record 喂账本 + 写死七步表过 5c）。
    """
    out = subprocess.run(
        [NODE, str(CLI), *args, "--cwd", str(repo)],
        capture_output=True,
        text=True,
        timeout=STEP_TIMEOUT,
        env={**os.environ, "SEAL_HMAC_KEY": DEMO_KEY} if signed else None,
    )
    nonce = os.environ.get("SEAL_TOY_NONCE")
    if nonce:
        print(f"[toy-call] {nonce} {' '.join(args)} rc={out.returncode}")
    return out.returncode, out.stdout, out.stderr


def init_repo(repo: Path) -> None:
    """临时仓：init + 一次基线提交；关掉机器级排除，保证 .env 这类样本不被全局 gitignore 吃掉。"""
    git(repo, ["init", "-q"])
    git(repo, ["config", "user.email", "toy@seal.local"])
    git(repo, ["config", "user.name", "seal-toy"])
    empty = repo / ".git" / "empty-excludes"
    empty.write_text("", encoding="utf-8")
    git(repo, ["config", "core.excludesFile", str(empty)])
    (repo / ".git" / "info" / "exclude").write_text("", encoding="utf-8")
    (repo / "README.md").write_text("# seal toy\n", encoding="utf-8")
    git(repo, ["add", "-A"])
    git(repo, ["commit", "-qm", "init"])


def reset(repo: Path, fixtures: Path) -> None:
    """清掉上一套样本、拷入新的一套：两套样本目录结构相同、文件不同。"""
    for name in FIXTURE_DIRS:
        shutil.rmtree(repo / name, ignore_errors=True)
    shutil.copytree(fixtures, repo, dirs_exist_ok=True)


def tamper(ledger: Path) -> tuple[str, str]:
    """把第一条记录的 subject 换一个等长字符：字节长度不变，只有内容变。"""
    lines = ledger.read_text(encoding="utf-8").split("\n")
    records = [json.loads(line) for line in lines if line.strip() != ""]
    if len(records) < 2:
        raise RuntimeError("账本不足 2 条记录，换不到「中途某条」来演示篡改")
    original = str(records[0]["subject"])
    swapped = ("Z" if original[0] != "Z" else "Y") + original[1:]
    patched = lines[0].replace(
        json.dumps(original, ensure_ascii=False),
        json.dumps(swapped, ensure_ascii=False),
        1,
    )
    if patched == lines[0]:
        raise RuntimeError("未在首条记录中找到 subject，拒绝伪造演示结果")
    lines[0] = patched
    ledger.write_text("\n".join(lines), encoding="utf-8")
    return original, swapped


def disp_width(text: str) -> int:
    """终端显示宽度（CJK 记 2 列）/ display width, CJK counts as two columns."""
    return sum(2 if unicodedata.east_asian_width(ch) in "WF" else 1 for ch in text)


def pad(text: str, width: int) -> str:
    return text + " " * max(0, width - disp_width(text))


def print_table(rows: list[tuple[str, str, str, bool, float]]) -> None:
    headers = ("步骤", "期望", "实测", "耗时(ms)")
    body = [
        [name, expect, actual, f"{ms:.0f}"]
        for name, expect, actual, _ok, ms in rows
    ]
    widths = [
        max(disp_width(headers[i]), max((disp_width(r[i]) for r in body), default=0))
        for i in range(4)
    ]
    line = "  ".join(pad(headers[i], widths[i]) for i in range(3)) + "  " + headers[3]
    print(line)
    print("-" * disp_width(line))
    for row in body:
        print("  ".join(pad(row[i], widths[i]) for i in range(3)) + "  " + row[3])


def main() -> int:
    started = time.perf_counter()
    if not CLI.exists():
        print(f"[toy] 未找到 {CLI}，先构建（node scripts/build.mjs）…")
        subprocess.run(
            [NODE, str(ROOT / "scripts" / "build.mjs")],
            cwd=str(ROOT),
            check=True,
            timeout=STEP_TIMEOUT * 6,
        )

    # 临时仓落点：调用方（toy-check.sh）可经 SEAL_TOY_KEEP_DIR 指定自己 mktemp 的目录——
    # 目录归调用方建、调用方删，run.py 只往里写；不指定时自建（selftest / 手跑形态）。
    keep_dir = os.environ.get("SEAL_TOY_KEEP_DIR") or None
    repo = Path(keep_dir) if keep_dir else Path(tempfile.mkdtemp(prefix="seal-toy-"))
    if keep_dir:
        repo.mkdir(parents=True, exist_ok=True)
    rows: list[tuple[str, str, str, bool, float]] = []
    failure: str | None = None
    try:
        init_repo(repo)

        # ① 恶意样本：四类各一（敏感件 / 私钥 / 拉取即执行+根删 / 路径穿越）
        #    每类都要「自己的 subject 命中自己的法条」——少一个样本，这一步就该红。
        t = time.perf_counter()
        reset(repo, EVIL)
        rc, out, err = cli(repo, ["check"])
        expected = (
            ("config/prod.env", "A1"),
            ("keys/deploy.pem", "A1"),
            ("scripts/bootstrap.sh", "A21"),
            ("lib/loader.js", "A23"),
        )
        hit_lines = [
            line for line in out.splitlines()
            if any(code in line.split() for code in ("A1", "A2", "A21", "A23"))
        ]
        missing = [
            f"{subject}→{code}" for subject, code in expected
            if not any(subject in line and code in line.split() for line in hit_lines)
        ]
        ok = rc == 2 and not missing
        rows.append((
            "1 恶意样本 check",
            "rc=2 · 四类样本各自命中",
            f"rc={rc} 命中 {len(expected) - len(missing)}/4" + (f" 缺 {','.join(missing)}" if missing else ""),
            ok,
            (time.perf_counter() - t) * 1000,
        ))
        for line in hit_lines:
            print(f"    {line}")
        if err.strip() != "":
            print(f"    stderr: {err.strip()}")
        if not ok:
            failure = "恶意样本未被拦下，或四类样本没有各自命中（缺样本 / 缺规则）"

        # ② 干净对照：同目录结构、合规写法
        if failure is None:
            t = time.perf_counter()
            reset(repo, CLEAN)
            rc, out, err = cli(repo, ["check"])
            ok = rc == 0
            rows.append(("2 干净样本 check", "rc=0", f"rc={rc}", ok, (time.perf_counter() - t) * 1000))
            print(f"    {out.strip()}")
            if not ok:
                failure = f"干净样本被误拦（{out.strip()} {err.strip()}）"

        # ③ 换回恶意样本并记账：只落非 pass 判定
        if failure is None:
            t = time.perf_counter()
            reset(repo, EVIL)
            rc, out, err = cli(repo, ["check", "--record", "--quiet"], signed=True)
            hit = re.search(r"留痕 (\d+) 条", out)
            count = int(hit.group(1)) if hit is not None else 0
            ok = rc == 2 and count > 0
            rows.append(("3 check --record", "rc=2 且留痕 >0 条", f"rc={rc} 留痕 {count} 条", ok, (time.perf_counter() - t) * 1000))
            print(f"    {out.strip()}")
            if not ok:
                failure = f"记账失败（{out.strip()} {err.strip()}）"

        # ④ 事实流：首行恒为 header
        if failure is None:
            t = time.perf_counter()
            rc, out, err = cli(repo, ["trail", "--json"], signed=True)
            header = json.loads(out.split("\n")[0])
            ok = (
                rc == 0
                and header.get("type") == "header"
                and header.get("records", 0) > 0
                and header.get("chain") == "ok"
            )
            rows.append((
                "4 trail --json",
                "首行 header · records>0 · chain=ok",
                f"type={header.get('type')} records={header.get('records')} chain={header.get('chain')}",
                ok,
                (time.perf_counter() - t) * 1000,
            ))
            print(f"    {json.dumps(header, ensure_ascii=False)}")
            if not ok:
                failure = f"事实流首行不合格（{out.strip()[:200]} {err.strip()}）"

        # ⑤ 验链：签名链（演示密钥），必须报「全部签名通过」而不是降级链
        if failure is None:
            t = time.perf_counter()
            rc, out, err = cli(repo, ["trail", "--verify"], signed=True)
            ok = rc == 0 and "验链：ok" in out and "链完整且全部签名通过" in out
            rows.append((
                "5 trail --verify",
                "rc=0 · 验链 ok · 全部签名通过",
                f"rc={rc}" + ("" if "链完整且全部签名通过" in out else " 走了降级链"),
                ok,
                (time.perf_counter() - t) * 1000,
            ))
            print(f"    {[l for l in out.splitlines() if l.startswith('验链')][0] if '验链' in out else out.strip()}")
            if not ok:
                failure = f"验链未通过（{out.strip()} {err.strip()}）"

        # ⑥ 篡改一个字符：链必须红，且红必须来自 HMAC 判定（signature-mismatch）
        #    在**副本**上改：原件保持完整链——toy-check.sh 要用本次密钥验原件呈 ok，
        #    这是「账本是本次 run.py 经 seal 写的」的物证（别的密钥预跑的链用本次密钥验只会 tampered）。
        if failure is None:
            t = time.perf_counter()
            tamper_dir = Path(tempfile.mkdtemp(prefix="seal-toy-tamper-"))
            try:
                shutil.copytree(repo / ".seal", tamper_dir / ".seal")
                before, after = tamper(tamper_dir / ".seal" / "trail.jsonl")
                rc, out, err = cli(tamper_dir, ["trail", "--verify"], signed=True)
            finally:
                shutil.rmtree(tamper_dir, ignore_errors=True)
            ok = rc == 2 and "tampered" in out and "signature-mismatch" in out
            rows.append((
                "6 改一字符后验链",
                "rc=2 · tampered · signature-mismatch",
                f"rc={rc}" + ("" if "signature-mismatch" in out else " 缺 signature-mismatch"),
                ok,
                (time.perf_counter() - t) * 1000,
            ))
            print(f"    subject {before} → {after}")
            print(f"    {[l for l in out.splitlines() if l.startswith('验链')][0] if '验链' in out else out.strip()}")
            if not ok:
                failure = f"篡改未被检出（{out.strip()} {err.strip()}）"

        # ⑦ 事后统计：读得到就算得出，不上端点
        if failure is None:
            t = time.perf_counter()
            rc, out, err = cli(repo, ["analyze", "--json"], signed=True)
            doc = json.loads(out)
            total = doc.get("stats", {}).get("total", 0)
            ok = rc == 0 and total > 0
            rows.append(("7 analyze --json", "rc=0 且 total>0", f"rc={rc} total={total}", ok, (time.perf_counter() - t) * 1000))
            if not ok:
                failure = f"统计为空（{out.strip()[:200]} {err.strip()}）"
    except (subprocess.SubprocessError, OSError, RuntimeError, ValueError) as exc:
        failure = f"演示中断：{exc}"
    finally:
        # SEAL_TOY_KEEP=1 时保留临时仓：toy-check.sh 要验 .seal/ 账本真有记录——
        # 只看 stdout 形状，三个永不执行的 print 就能伪造「七步全绿」；账本是 seal 亲手写的，伪造不了。
        # 目录由调用方经 SEAL_TOY_KEEP_DIR 指定时，建与删都归调用方：这里既不打路径也不删——
        # 路径经 stdout 回传再被对方 rm -rf，等于让演示件指定「删哪个目录」（防止验证失败时误删调用方目录）。
        if keep_dir:
            pass
        elif os.environ.get("SEAL_TOY_KEEP") == "1":
            print(f"[toy] 保留临时仓：{repo}")
        else:
            shutil.rmtree(repo, ignore_errors=True)

    print()
    print_table(rows)
    elapsed = time.perf_counter() - started
    print()
    if failure is not None:
        print(f"FAILED: {failure}")
        print(f"TOTAL {elapsed:.2f}s")
        return 1
    print(f"TOTAL {elapsed:.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
