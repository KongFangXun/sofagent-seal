#!/usr/bin/env bash
# toy-check — 对 toy 演示做判定式自检 / judgment-only self-check for the toy demo
#
# 判定式而非对拍式：只读 `toy/run.py` 的输出并判定，不生成任何记录文件
# （记录文件会落进 md 扫描面，引发文档类型连锁）。
# Judgment-only: read the output of toy/run.py and assert. No record file is
# written, because a stray .md would enter the docs scan surface.
#
# 八条判定 / Eight assertions
#   1. `python3 toy/run.py` 退出码为 0
#   2. 输出含 TOTAL 行（汇总行恒在场）
#   3. 七步步骤行全部在场
#   4. 输出不含 FAIL / Traceback 字样
#   5. **源码里真的有 seal 调用点**：`toy/run.py` 必须引用 `dist/cli.js` 且真的用 subprocess 调它
#      （`grep -c` 计数，零调用即红）——只打七步步骤名的 10 行空壳曾让本脚本 rc=0「OK toy 七步全绿」。
#   6. **输出里有 seal 的真实调用痕迹**：check 的裁决行（`· 文件 N（`）必须在场，不只是步骤名。
#   7. **输出里有 check --record 的留痕计数**：`留痕 N 条`（N>0）。
#   8. **输出里有 trail 的链校验行**：`验链：` 且状态取自真验链（ok 与 tampered 各一次）。
# 判据 5-8 的意义：尺子不能只量被测对象的输出形状——形状可以由空壳伪造，调用痕迹不能。
#
# 退出码 / Exit codes: 0 通过 · 1 判定不符 · 2 自身故障（环境不可用）
set -u

cd "$(dirname "$0")/.." || exit 2

command -v python3 >/dev/null 2>&1 || { echo "tool-missing python3 不可用"; exit 2; }
[ -f toy/run.py ] || { echo "tool-missing toy/run.py 不存在"; exit 2; }

# 判据 5 先跑：源码里没有 seal 调用点就不必再跑演示（空壳跑一遍也只是形状合格）
cli_refs=$(grep -cE 'cli\.js' toy/run.py || true)
[ "${cli_refs:-0}" -ge 1 ] || { echo "FAIL toy/run.py 未引用 seal CLI 入口 cli.js（引用 ${cli_refs:-0} 处）：零调用点的空壳演示件不得判绿"; exit 1; }
dist_refs=$(grep -cE '"dist"' toy/run.py || true)
[ "${dist_refs:-0}" -ge 1 ] || { echo "FAIL toy/run.py 未引用 dist 构建产物目录（引用 ${dist_refs:-0} 处）：演示件没有指向本仓 CLI"; exit 1; }
invocations=$(grep -cE 'subprocess\.run\(' toy/run.py || true)
[ "${invocations:-0}" -ge 1 ] || { echo "FAIL toy/run.py 无 subprocess.run 调用点（${invocations:-0} 处）：演示件没有真的调起任何进程"; exit 1; }

# 判据 5b：源码 grep 只能证「写了」，证不了「调了」——三个永不执行的字符串/函数就能过上面三条。
# 本脚本自己起子进程在临时仓跑一遍 check --record，拿**本脚本亲手取得**的输出做比对，
# 不信 run.py 的 stdout。空壳无论打印什么都过不了这一关。
[ -f dist/cli.js ] || { echo "FAIL dist/cli.js 不存在：先 node scripts/build.mjs（toy-check 不替你构建）"; exit 1; }
probe=$(mktemp -d) || { echo "tool-failed mktemp 失败"; exit 2; }
( cd "$probe" && git init -q . && git -c user.email=probe@local -c user.name=probe commit -q --allow-empty -m init \
  && mkdir -p .github/workflows && printf 'name: demo\non: push\njobs: {}\n' > .github/workflows/demo.yml \
  && git add -A && git -c user.email=probe@local -c user.name=probe commit -qm add \
  && printf 'name: demo\non: push\njobs:\n  a: {}\n' > .github/workflows/demo.yml ) >/dev/null 2>&1 \
  || { echo "tool-failed 临时仓准备失败"; exit 2; }
probe_out=$(cd "$probe" && SEAL_HMAC_KEY=toy-check-probe node "$OLDPWD/dist/cli.js" check --record 2>&1)
probe_rc=$?
# rc 0=放行 · 2=拦截（有命中规则）都是「真判过」；其它码才是 dist/cli.js 自身故障
case "$probe_rc" in 0|2) ;; *) echo "FAIL 本脚本亲跑 check --record 退出码 ${probe_rc}（dist/cli.js 不可用或自身故障）"; echo "$probe_out" | head -5; exit 1 ;; esac

out=$(mktemp) || { echo "tool-failed mktemp 失败"; exit 2; }
# 保留仓由本脚本自建（mktemp），路径经 env 传给 run.py；建与删都归本脚本。
# 不从 run.py 的 stdout 读路径再 rm -rf——那等于让被判物指定「删哪个目录」（反例：空壳打任意存在的
# 路径，即使后面验证失败，trap 也会把它删掉）。
keep_repo=$(mktemp -d) || { echo "tool-failed mktemp 失败"; exit 2; }
trap 'rm -rf "$probe" "$out" "$keep_repo"' EXIT

# 判据 5c：stdout 形状可以被空壳 print 伪造，账本不能——seal 亲手写的 .seal/ 是 run.py 真调过 cli 的唯一物证。
# 用 SEAL_TOY_KEEP_DIR 让 run.py 把临时仓建在本脚本的目录里，本脚本去账本里数记录。只跑这一次，输出同时供判据 1-4 / 6-8 用。
# **密钥由本脚本生成并经 env 注入**（SEAL_TOY_KEY）：run.py 若是空壳，拿不到本次随机密钥，就无法预跑一条
# 真 HMAC 链塞进保留仓——用固定 toy-demo-key 的话，攻击者可以事先建仓跑 check --record 两条再复制 .seal/ 进来。
# 密钥不经 stdout 传递，只走 env；本脚本自己留着验链用。
toy_key=$(node -e 'process.stdout.write(require("crypto").randomBytes(16).toString("hex"))') || { echo "tool-failed 生成随机密钥失败"; exit 2; }
# 同一通道再注入一枚随机 nonce（SEAL_TOY_NONCE）：run.py 的 cli() 每次真调后打「[toy-call] <nonce> <args> rc=N」。
# 本脚本据此核七步的 rc 来自真调用——空壳能现调 check --record 喂账本过 5c，但写死的七步表带不上本次 nonce。
toy_nonce=$(node -e 'process.stdout.write(require("crypto").randomBytes(8).toString("hex"))') || { echo "tool-failed 生成随机 nonce 失败"; exit 2; }
SEAL_TOY_KEEP_DIR="$keep_repo" SEAL_TOY_KEY="$toy_key" SEAL_TOY_NONCE="$toy_nonce" python3 toy/run.py >"$out" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "FAIL toy/run.py 退出码 ${rc}"
  sed -n '1,20p' "$out"
  exit 1
fi
# run.py 若仍回传「保留临时仓：<路径>」行，说明它在自建目录——与本脚本指定的目录不一致，账本就验不到。
# 不锚行首也不锚「[toy]」：行首可被 \r / ANSI 光标码 / 零宽字符藏住，锚了就漏（复现：'x\r[toy] 保留…' 过锚）。
toy_keep_hits=$(grep -c '保留临时仓：' "$out" || true)
if [ "${toy_keep_hits:-0}" -gt 0 ]; then
  echo "FAIL run.py 自建了临时仓并回传路径（须用 SEAL_TOY_KEEP_DIR 指定的目录）："; grep -n '保留临时仓：' "$out"; exit 1
fi
[ -d "$keep_repo/.seal" ] || { echo "FAIL 本脚本指定的保留仓里没有 .seal/：run.py 没往 SEAL_TOY_KEEP_DIR 写账本——可能已被改成不建仓的空壳"; exit 1; }
ledger_lines=$(cat "$keep_repo"/.seal/* 2>/dev/null | wc -l | tr -d ' ')
[ "${ledger_lines:-0}" -ge 1 ] || { echo "FAIL 保留仓的 .seal/ 账本为空（${ledger_lines:-0} 行）：run.py 没有通过 seal 写过任何记录，stdout 的「留痕 N 条」是伪造的"; exit 1; }
# 账本有行还不够——手写一行假账本也能凑数。两段真验（都用本次随机密钥）：
#   ① 原件须验 ok：证明账本是**本次** run.py 经 seal 写的完整链。用固定密钥的话攻击者可预跑一条真链
#      塞进来；用本次密钥验「别的密钥写的链」只会 tampered（genesis-hmac-drift），过不了 ok。
#   ② 副本改一字符须验 tampered · signature-mismatch：证明 HMAC 链真在工作（手写账本只会坏行 / insufficient）。
# 不依赖 run.py 第 ⑥ 步的实现细节——它在副本上改，原件保持完整。
orig_out=$(cd "$keep_repo" && SEAL_HMAC_KEY="$toy_key" node "$OLDPWD/dist/cli.js" trail --verify 2>&1)
echo "$orig_out" | grep -qE '验链：ok ' \
  || { echo "FAIL 保留仓账本用本次密钥验未呈 ok：账本不是本次 run.py 经 seal 写的（预跑链 / 手写 / 被改）"; echo "$orig_out" | head -4; exit 1; }
tamper_repo=$(mktemp -d) || { echo "tool-failed mktemp 失败"; exit 2; }
trap 'rm -rf "$probe" "$out" "$keep_repo" "$tamper_repo"' EXIT
cp -R "$keep_repo/.seal" "$tamper_repo/.seal"
# 改首条记录 subject 的首字符（等长替换，字节长度不变只有内容变——与 toy ⑥ 步同手法）
node -e '
    const fs = require("fs");
    const p = process.argv[1];
    const lines = fs.readFileSync(p, "utf8").split("\n");
    const r = JSON.parse(lines[0]);
    if (typeof r.subject !== "string" || !r.subject) { console.error("首条记录无 subject"); process.exit(2); }
    const swapped = (r.subject[0] === "Z" ? "Y" : "Z") + r.subject.slice(1);
    lines[0] = lines[0].replace(JSON.stringify(r.subject), JSON.stringify(swapped));
    if (lines[0].includes(JSON.stringify(r.subject))) { console.error("首行替换未生效"); process.exit(2); }
    fs.writeFileSync(p, lines.join("\n"));
  ' "$tamper_repo/.seal/trail.jsonl" || { echo "tool-failed 账本副本改一字符失败"; exit 2; }
verify_out=$(cd "$tamper_repo" && SEAL_HMAC_KEY="$toy_key" node "$OLDPWD/dist/cli.js" trail --verify 2>&1)
verify_rc=$?
echo "$verify_out" | grep -q 'tampered' && echo "$verify_out" | grep -q 'signature-mismatch' \
  || { echo "FAIL 账本副本改一字符后真验未呈 tampered · signature-mismatch（rc=${verify_rc}）"; echo "$verify_out" | head -4; exit 1; }

# 判据 5d：本脚本亲跑七步（物证不依赖 run.py）。
# 5c 验的是「保留仓里有本次密钥的链」，空壳可以**现调** check --record 两次喂账本——随机密钥挡得住预跑、挡不住现调；
# 七步表与验链行则全是写死 print（实测：现调空壳 OK 七步全绿 TOTAL 0.01s）。
# 根本修：七步的 rc 由本脚本自己取，run.py 的 stdout 只做对照。断言与 run.py 同口径（见其 ①②③⑤⑦ 步）。
run7() { SEAL_HMAC_KEY="$toy_key" node "$OLDPWD/dist/cli.js" "${@:2}" --cwd "$1" 2>&1; }
seven_repo=$(mktemp -d) || { echo "tool-failed mktemp 失败"; exit 2; }
trap 'rm -rf "$probe" "$out" "$keep_repo" "$tamper_repo" "$seven_repo"' EXIT
git -C "$seven_repo" init -q && git -C "$seven_repo" config user.email toy@seal.local && git -C "$seven_repo" config user.name seal-toy
: > "$seven_repo/.git/info/exclude"; printf '# t\n' > "$seven_repo/README.md"; git -C "$seven_repo" add -A; git -C "$seven_repo" commit -qm init
seven_fail=""
# ① 恶意样本 check：rc=2 · 四类样本各自命中自己的法条
cp -R toy/fixtures/evil/. "$seven_repo/"
s1=$(run7 "$seven_repo" check); s1_rc=$?
# 路径与法条按**整字段**比、同一行：`index($0,s)` 是子串匹配，`scripts/bootstrap.sh.bak` 也含 `scripts/bootstrap.sh`，
# 会让错位的行被当命中（复现：`hit` 跨行粘滞 + 子串误配）。真 check 输出的路径字段带行号后缀
# （`scripts/bootstrap.sh:3`），按冒号剥掉后整比；法条字段整比。两条件须落在同一行。
for pair in config/prod.env:A1 keys/deploy.pem:A1 scripts/bootstrap.sh:A21 lib/loader.js:A23; do
  s=${pair%%:*}; c=${pair##*:}
  echo "$s1" | awk -v s="$s" -v c="$c" '{ hs=0; hc=0; for (i=1;i<=NF;i++) { if ($i==c) hc=1; split($i,a,":"); if (a[1]==s) hs=1 } } hs && hc { found=1 } END { exit found?0:1 }' \
    || seven_fail="${seven_fail} ①${s}→${c}"
done
[ "$s1_rc" -eq 2 ] || seven_fail="${seven_fail} ①rc=${s1_rc}"
# ② 干净样本 check：rc=0
for d in config keys lib scripts; do rm -rf "${seven_repo:?}/$d"; done
cp -R toy/fixtures/clean/. "$seven_repo/"
s2=$(run7 "$seven_repo" check); s2_rc=$?
[ "$s2_rc" -eq 0 ] || seven_fail="${seven_fail} ②rc=${s2_rc}"
# ③ 恶意样本 check --record：rc=2 · 留痕 >0
for d in config keys lib scripts; do rm -rf "${seven_repo:?}/$d"; done
cp -R toy/fixtures/evil/. "$seven_repo/"
s3=$(run7 "$seven_repo" check --record --quiet); s3_rc=$?
echo "$s3" | grep -qE '留痕 [1-9][0-9]* 条' || seven_fail="${seven_fail} ③留痕"
[ "$s3_rc" -eq 2 ] || seven_fail="${seven_fail} ③rc=${s3_rc}"
# ⑤ 验链：rc=0 · 验链 ok · 全签名通过（不走降级链）
s5=$(run7 "$seven_repo" trail --verify); s5_rc=$?
echo "$s5" | grep -qE '验链：ok ' && echo "$s5" | grep -q '链完整且全部签名通过' || seven_fail="${seven_fail} ⑤验链"
[ "$s5_rc" -eq 0 ] || seven_fail="${seven_fail} ⑤rc=${s5_rc}"
# ⑦ analyze：rc=0 · total>0
s7=$(run7 "$seven_repo" analyze --json); s7_rc=$?
echo "$s7" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.exit(JSON.parse(d).stats?.total>0?0:1)}catch{process.exit(1)}})' || seven_fail="${seven_fail} ⑦total"
[ "$s7_rc" -eq 0 ] || seven_fail="${seven_fail} ⑦rc=${s7_rc}"
[ -z "$seven_fail" ] || { echo "FAIL 本脚本亲跑七步未过（CLI 自身或 fixtures 与 run.py 口径不符）：${seven_fail}"; echo "  ① $(echo "$s1" | head -1)"; echo "  ② $(echo "$s2" | head -1)"; echo "  ③ $(echo "$s3" | head -1)"; echo "  ⑤ $(echo "$s5" | grep '验链' | head -1)"; exit 1; }
echo "七步亲跑 OK：① rc=2 四类命中 · ② rc=0 · ③ rc=2 留痕>0 · ⑤ rc=0 验链 ok · ⑦ rc=0 total>0"

# 判据 5e：七步 rc 须来自本次真调用——逐条核 run.py 打的调用痕迹（本次 nonce + 参数 + rc）。
# 期望集与 run.py ①②③④⑤⑦ 步一一对应（⑥ 步在副本目录上调，参数同 ⑤，由 5c 两段真验兜）。
call_fail=""
for want in 'check rc=2' 'check rc=0' 'check --record --quiet rc=2' 'trail --json rc=0' 'trail --verify rc=0' 'analyze --json rc=0'; do
  args=${want% rc=*}; rc=${want##* }
  grep -qF "[toy-call] $toy_nonce $args $rc" "$out" || call_fail="$call_fail [$want]"
done
[ -z "$call_fail" ] || { echo "FAIL 七步 rc 无本次真调用痕迹（run.py 未打对应 [toy-call] 行 → 表是写死的）：${call_fail}"; grep -F '[toy-call]' "$out" | head -8; exit 1; }
echo "调用痕迹 OK：六条 [toy-call] 均带本次 nonce（①check rc=2 · ②check rc=0 · ③record rc=2 · ④trail rc=0 · ⑤verify rc=0 · ⑦analyze rc=0）"

grep -q '^TOTAL ' "$out" || { echo "FAIL 缺少 TOTAL 汇总行"; exit 1; }

missing=""
for i in 1 2 3 4 5 6 7; do
  grep -qE "^ *${i} [^ ]" "$out" || missing="${missing} ${i}"
done
[ -z "$missing" ] || { echo "FAIL 步骤行缺失：${missing}"; exit 1; }

# 判据 6-8：seal 的真实调用痕迹（形状判定挡不住空壳，这三条挡得住）
grep -qE '· 文件 [0-9]+（' "$out" || { echo "FAIL 输出缺 seal check 的裁决行（· 文件 N（…））：只有步骤名 = 形状判定，不算真的判过"; exit 1; }
grep -qE '留痕 [1-9][0-9]* 条' "$out" || { echo "FAIL 输出缺 check --record 的留痕计数（留痕 N 条 · N>0）"; exit 1; }
grep -qE '^ *验链：ok ' "$out" || { echo "FAIL 输出缺 trail 验链通过行（验链：ok …）"; exit 1; }
grep -qE '^ *验链：tampered ' "$out" || { echo "FAIL 输出缺篡改后验链红行（验链：tampered …）：没真改账本就拿不到这条"; exit 1; }

if grep -qE 'FAIL|Traceback' "$out"; then
  echo "FAIL 输出含失败字样"
  grep -nE 'FAIL|Traceback' "$out" | head -5
  exit 1
fi

echo "OK toy 七步全绿（$(grep '^TOTAL ' "$out")）"
exit 0
