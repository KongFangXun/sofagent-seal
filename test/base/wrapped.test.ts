// test/base/wrapped.test.ts — 回溯护栏：无分组多重量词（I-1）阈值边界与不误伤
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ADJACENT_QUANTS, parseWrapped, sourceRisk, WrappedRegexError } from '../../dist/base/wrapped.js';

const run = (n: number): string => `${Array(n).fill('x+').join('')}y`;

test('I-1 无分组多重量词：≥6 个连续可变量词判 risky（r0：8 组 60 字符挂死 >15s）', () => {
  assert.equal(MAX_ADJACENT_QUANTS, 6);
  assert.equal(sourceRisk('x+x+x+x+x+x+x+x+y'), 'risky', '8 组须判 risky（修前 null）');
  assert.equal(sourceRisk(run(6)), 'risky', '6 组（阈值）须拒');
  assert.equal(sourceRisk(run(26)), 'risky');
  assert.throws(() => parseWrapped(`re:/${run(8)}/`), WrappedRegexError, 're: 声明装载期拒收');
});

test('I-1 阈值边界：5 组过 / 6 组拒；(a+)+b 对照仍拒', () => {
  assert.equal(sourceRisk(run(5)), null, '5 组（N−1）照常接受');
  assert.equal(sourceRisk('(a+)+b'), 'risky', '嵌套量词对照不受新护栏影响');
  assert.equal(sourceRisk('(a+){2,}b'), 'risky');
  assert.equal(sourceRisk('(a|b)+c'), 'risky');
});

test('I-1 补修：{n,m} 有上界不算无界——(a+){0,3} 不误拒，{2,} 仍拒；标点转义隔断计数', () => {
  // 修前 quantAt 把 `{0,8}` 的 m[2]=",8" 当无界，A4 的点分前缀 `(?:[A-Za-z0-9_-]{1,64}\.){0,8}` 被误判嵌套量词
  assert.equal(sourceRisk('(a+){0,3}b'), null, '有界重复最坏 3 倍回溯，线性可保证');
  assert.equal(sourceRisk('(a+){2,}b'), 'risky', '{n,} 无上界仍拒');
  assert.equal(sourceRisk('(?:[A-Za-z0-9_-]{1,64}\\.){0,8}port'), null);
  assert.equal(sourceRisk('\\d+\\.\\d+\\.\\d+\\.\\d+\\.\\d+\\.\\d+'), null, '字面量 `.` 隔断：6 组不连续');
  assert.equal(sourceRisk('\\d+\\d+\\d+\\d+\\d+\\d+'), 'risky', '类原子不隔断：6 组连续');
});

test('I-1 不误伤：字面量 / 分组 / 字符类隔断即重新计数', () => {
  for (const src of [
    'sk-[A-Za-z0-9][A-Za-z0-9_-]{26,}', // 字面量 `sk-` 与字符类隔断：只算 1 组
    'AKIA[0-9A-Z]{16}', // 固定次数 {16} 不是可变量词
    '^[A-Za-z0-9]{2}(?:-[A-Za-z0-9]{4}){3}$', // 分组重置
    '\\d+\\.\\d+\\.\\d+\\.\\d+', // 字面量 `.` 隔断
    '[a-z]+[0-9]+[A-Z]+[!?]+', // 相邻但只有 4 组
  ]) {
    assert.equal(sourceRisk(src), null, `不应判 risky：${src}`);
  }
  assert.equal(parseWrapped('re:/^\\d+\\.\\d+$/')?.source, '^\\d+\\.\\d+$', '常规 re: 照常可编译');
});

test('R2-seal A-1：空分组 / 空分支 / 环视不隔断——6 组被其切断仍 risky（修前 ( 一律重置 run → null · e2e 150 x 挂死 rc=142）', () => {
  const six = 'x+(?:)x+x+x+x+x+y'; // 5 个 x+ 被空分组切断后再接 1 个 = 6 组
  assert.equal(sourceRisk(six), 'risky', '空分组 (?:) 不算隔断');
  assert.equal(sourceRisk('x+(|)x+x+x+x+x+y'), 'risky', '空分支 (|) 不算隔断');
  assert.equal(sourceRisk('x+(?:|)x+x+x+x+x+y'), 'risky', '空分支 (?:|) 不算隔断');
  assert.equal(sourceRisk('x+(?=x)x+x+x+x+x+y'), 'risky', '环视 (?= 不算隔断');
  assert.equal(sourceRisk('x+(?<=x)x+x+x+x+x+y'), 'risky', '后行环视 (?<= 不算隔断');
  assert.throws(() => parseWrapped('re:/x+(?:)x+x+x+x+x+y/'), WrappedRegexError, 're: 装载期拒收');
  // 对照：字符类必吃一个非 x 字符，是真隔断，仍 null；`\x20+` 转义跳满见下
  assert.equal(sourceRisk('x+\\x20+x+x+x+x+y'), 'risky', '`\\x20+` 跳满后是第 6 可变单元保守计');
  assert.equal(sourceRisk('x+[a]x+x+x+x+x+y'), null, '字符类真隔断');
  // 5 组（N−1）仍 null；非空 / 命名分组仍隔断——既有口径不退化
  assert.equal(sourceRisk('x+(?:)x+x+x+x+y'), null, '空分组不隔断但只 5 组');
  assert.equal(sourceRisk('x+(?:x)x+x+x+x+x+y'), null, '非空分组仍隔断');
  assert.equal(sourceRisk('x+(?<name>x)x+x+x+x+x+y'), null, '命名分组仍隔断');
  // 组后量词 / 命名空体
  assert.equal(sourceRisk('x+(?:)+x+x+x+x+x+y'), 'risky', '组后量词 )+ 仍可变量词');
  assert.equal(sourceRisk('x+(?:)*x+x+x+x+x+y'), 'risky', '组后量词 )* 仍可变量词');
  assert.equal(sourceRisk('x+(?<n>)x+x+x+x+x+y'), 'risky', '命名空分组 (?<n>) 不隔断');
  assert.equal(sourceRisk('x+(?<n>)+x+x+x+x+x+y'), 'risky', '命名空分组带量词不隔断');
  assert.equal(sourceRisk('x+(?<n>)x+x+x+x+y'), null, '命名空分组 5 组仍 null');
  // 懒惰量词 / 嵌套空壳 / bodyIsAmbiguous 命名前缀
  assert.equal(sourceRisk('x+(?:)??x+x+x+x+x+y'), 'risky', '懒惰量词 ?? 不隔断');
  assert.equal(sourceRisk('x+(?:)+?x+x+x+x+x+y'), 'risky', '懒惰量词 +? 不隔断');
  assert.equal(sourceRisk('x+(?:)*?x+x+x+x+x+y'), 'risky', '懒惰量词 *? 不隔断');
  assert.equal(sourceRisk('x+(?:){1,2}?x+x+x+x+x+y'), 'risky', '懒惰量词 {1,2}? 不隔断');
  assert.equal(sourceRisk('x+(?:(?:))x+x+x+x+x+y'), 'risky', '嵌套空壳不隔断');
  assert.equal(sourceRisk('x+((?:))x+x+x+x+x+y'), 'risky', '无前缀包空壳不隔断');
  assert.equal(sourceRisk('x+(?:(?=x))x+x+x+x+x+y'), 'risky', '环视包空壳不隔断');
  assert.equal(sourceRisk('x+(?<n>(?:))x+x+x+x+x+y'), 'risky', '命名包空壳不隔断');
  assert.equal(sourceRisk('(?<n>(?<m>|x))+'), 'risky', 'bodyIsAmbiguous 命名前缀对齐');
  assert.equal(sourceRisk('x+(?:(?:))x+x+x+x+y'), null, '嵌套空壳 5 组仍 null');
  // 可空单元整族
  assert.equal(sourceRisk('x+(?:x)+?x+x+x+x+x+y'), 'risky', 'Z-3 非空组后懒惰 +? 计入 run');
  assert.equal(sourceRisk('x+(?:x){1,2}?x+x+x+x+x+y'), 'risky', 'Z-3 非空组后懒惰 {1,2}?');
  assert.equal(sourceRisk('x+(?:(?:x|))x+x+x+x+x+y'), 'risky', 'Z-6 可空内层（空分支）');
  assert.equal(sourceRisk('x+(?:(?:x){0,1})x+x+x+x+x+y'), 'risky', 'Z-6 可空内层（{0,1} 子组）');
  assert.equal(sourceRisk('x+(){0}x+x+x+x+x+y'), 'risky', 'Z-4 {0} 量词不隔断');
  assert.equal(sourceRisk('x+(?<n>){0}x+x+x+x+x+y'), 'risky', 'Z-4 命名 {0} 量词');
  assert.equal(sourceRisk('x+(?:x){0}x+x+x+x+x+y'), 'risky', 'Z-4 非空体 {0}——体不空只靠组后 {0} 不隔断');
  assert.equal(sourceRisk('x+(?:(\\1))x+x+x+x+x+y'), 'risky', 'Z-5 空壳内反引可空');
  assert.equal(sourceRisk('x+(){1}x+x+x+x+x+y'), 'risky', '(){1} 定 1 次 = 空分组同构');
  assert.equal(sourceRisk('(?<n>a{0})+'), 'risky', 'bodyIsAmbiguous 可空原子');
  assert.equal(sourceRisk('(?=x(?<m>|y))+'), 'risky', '环视量化命名空体（与嵌套空壳同修补覆盖）');
  assert.equal(sourceRisk('x+(?:x)+?x+x+x+y'), null, '真 5 组对照仍 null');
  assert.equal(sourceRisk('x+(?:xy)x+x+x+x+x+y'), null, '非空组后无量词仍隔断');
  // 裸原子后 {0} 与零宽断言 \B 并入可空单元判据——修前 null 放行，e2e 单值 150 x 把 seal check 挂死 40s
  assert.equal(sourceRisk('x+a{0}x+x+x+x+x+y'), 'risky', 'D-1 裸原子后 {0} 零宽不隔断');
  assert.equal(sourceRisk('x+[a]{0}x+x+x+x+x+y'), 'risky', 'D-1 字符类后 {0} 零宽不隔断');
  assert.equal(sourceRisk('x+\\d{0}x+x+x+x+x+y'), 'risky', 'D-1 类简写后 {0} 零宽不隔断');
  assert.equal(sourceRisk('x+\\n{0}x+x+x+x+x+y'), 'risky', 'D-1 转义字面后 {0} 零宽不隔断');
  assert.equal(sourceRisk('x+(a|\\B)x+x+x+x+x+y'), 'risky', 'D-2 分支含 \\B 可空（canBeEmpty）');
  assert.equal(sourceRisk('x+\\Bx+x+x+x+x+y'), 'risky', 'D-2 裸 \\B 不隔断');
  assert.equal(sourceRisk('x+(?:\\B)x+x+x+x+x+y'), 'risky', 'D-2 空壳包 \\B 不隔断');
  assert.equal(sourceRisk('x+(?:(?:a|\\B))x+x+x+x+x+y'), 'risky', 'D-2 嵌套多分支含 \\B 可空');
  assert.equal(sourceRisk('x+(?<n>(x|\\B))x+x+x+x+x+y'), 'risky', 'D-2 命名嵌套分支含 \\B 可空');
  assert.equal(sourceRisk('x+(|a)x+x+x+x+x+y'), 'risky', 'OR 独立锚：首支空只走 | 短路判可空（V8 60 字符 ~3.3s）');
  assert.equal(sourceRisk('x+(\\b)x+x+x+x+x+y'), null, '\\b 只在边界成立，当字面隔断（不误伤）');
  assert.equal(sourceRisk('x+\\bx+x+x+x+x+y'), null, '裸 \\b 字面隔断（5 单元）');
  assert.equal(sourceRisk('x+a{1}x+x+x+x+y'), null, '{1} 定 1 次真隔断（不误伤）');
  // 懒惰零次 {0}? 与裸原子可变量词后懒惰 ?——四处量词跳位统一跳 lazy；修前 null 放行，e2e 单值 150 x 把 seal check 挂死 40s
  assert.equal(sourceRisk('x+a{0}?x+x+x+x+x+y'), 'risky', 'D-3 懒惰零次 {0}? 零宽不隔断（{0} 支同根回归）');
  assert.equal(sourceRisk('x+[a]{0}?x+x+x+x+x+y'), 'risky', 'D-3 字符类后懒惰零次 [a]{0}? 不隔断');
  assert.equal(sourceRisk('x+\\n{0}?x+x+x+x+x+y'), 'risky', 'D-3 转义字面后懒惰零次 \\n{0}? 不隔断');
  assert.equal(sourceRisk('x+\\d{0}?x+x+x+x+x+y'), 'risky', 'D-3 类简写后懒惰零次 \\d{0}? 不隔断（类简写支同根）');
  assert.equal(sourceRisk('x+x+?x+x+x+x+y'), 'risky', '裸原子可变量词后懒惰 +? 跳位不隔断');
  assert.equal(sourceRisk('x+x*?x+x+x+x+x+y'), 'risky', '裸原子可变量词后懒惰 *? 跳位不隔断');
  assert.equal(sourceRisk('x+x??x+x+x+x+x+y'), 'risky', '裸原子可变量词后懒惰 ?? 跳位不隔断');
  assert.equal(sourceRisk('x+a{0}?x+x+x+x+y'), null, '懒惰零次 5 单元仍 null（不误伤）');
  assert.equal(sourceRisk('x+a{1}?x+x+x+x+x+y'), 'risky', '固定量词不隔断保守计单元');
  // min=0 可变量词 `?` `*` `{0,n}` 须计 run——循环尾 `q.min === 0` 支抢在 variable 之前把它们当零宽；修前 null 放行，e2e 单值 150 x 把 seal check 挂死 40s
  assert.equal(sourceRisk('x?x?x?x?x?x?x+x+x+x+x+y'), 'risky', 'D-4 `?`×6 + `+`×5 须计 run（{0} 支同根回归）');
  assert.equal(sourceRisk('x*x*x*x*x*x*x+x+x+x+x+y'), 'risky', 'D-4 `*`×6 + `+`×5 须计 run');
  assert.equal(sourceRisk('x{0,1}x{0,1}x{0,1}x{0,1}x{0,1}x{0,1}x+x+x+x+x+y'), 'risky', 'D-4 `{0,1}`×6 + `+`×5 须计 run（`?` 的别名）');
  assert.equal(sourceRisk('x+x?x+x?x+x?x+x?x+x?y'), 'risky', 'D-4 `+` `?` 交错 11 单元须计 run');
  assert.equal(sourceRisk('x+x+x+x+x+a{0,1}?y'), 'risky', 'D-4 尾部懒惰 `{0,1}?` 是第 6 个可变单元');
  assert.equal(sourceRisk('x?x?x?x?x?y'), null, '`?`×5 只 5 单元仍 null（不误伤）');
  assert.equal(sourceRisk('x*x*x*x*x*y'), null, '`*`×5 只 5 单元仍 null（不误伤）');
  assert.equal(sourceRisk('x{0,1}x{0,1}x{0,1}x{0,1}x{0,1}y'), null, '`{0,1}`×5 只 5 单元仍 null（不误伤）');
  assert.equal(sourceRisk('x+a{3}?x+x+x+x+x+y'), 'risky', '固定量词 `{3}` 含懒惰不隔断保守计单元');
  assert.equal(sourceRisk('x+(?:(?:)+?)x+x+x+x+x+y'), 'risky', 'B-7 锚：canBeEmpty 组后懒惰 +? 跳位（内层空壳 + 懒惰不隔断）');
  assert.equal(sourceRisk('x+(?:a{0}?)x+x+x+x+x+y'), 'risky', 'B-7 锚：canBeEmpty 原子后惰性零次 `{0}?` 加项');
  // 固定量词 `{n}` 不隔断 + 懒惰可变组嵌套体首计 run；修前均 null 放行，e2e 单值 150 x 把 seal check 挂死 40s
  assert.equal(sourceRisk('x+x{1}?x+x+x+x+x+y'), 'risky', 'D-6-1 固定量词 `{1}?` 原子与相邻单元同字符不隔断');
  assert.equal(sourceRisk('x+x{3}x+x+x+x+x+y'), 'risky', 'D-6-2 固定量词 `{3}` 不隔断');
  assert.equal(sourceRisk('x+x{2}x+x+x+x+x+y'), 'risky', 'D-6-3 固定量词 `{2}` 不隔断');
  assert.equal(sourceRisk('x+[x]{3}x+x+x+x+x+y'), 'risky', 'D-6-4 字符类后固定量词 `[x]{3}` 不隔断');
  assert.equal(sourceRisk('x{1}?x+x+x+x+x+y'), null, 'D-6 固定量词在首位无前导可变单元（V8 326ms）');
  assert.equal(sourceRisk('x+(?:(?:x)+?)x+x+x+x+x+y'), 'risky', 'D-7-1 懒惰可变组嵌套（组在中间）');
  assert.equal(sourceRisk('x+((?:x)+?)x+x+x+x+x+y'), 'risky', 'D-7-2 捕获组包懒惰可变组');
  assert.equal(sourceRisk('x+(?:x+?)x+x+x+x+x+y'), 'risky', 'D-7-3 体首懒惰 `+?` 可变单元');
  assert.equal(sourceRisk('x+(?:(?:x)*?)x+x+x+x+x+y'), 'risky', 'D-7-4 体首懒惰 `*?`（V8 56s）');
  assert.equal(sourceRisk('(?:(?:x)+?)x+x+x+x+x+y'), 'risky', 'D-7-首 组在首位也计 run（锚 innerVar 计数）');
  assert.equal(sourceRisk('x+(?:(?:x)+?a)x+x+x+x+y'), null, 'D-7 体非单项（`+?` 后还有 `a`）不接 innerVar（V8 1ms）');
  assert.equal(sourceRisk('x+(?:(?:x)+?)x+x+x+y'), null, 'D-7 真 5 单元仍 null（不误伤）');
  // 体首单元宽度接字符类 / 多字符转义 · 转义跳满 · 组内固定量词不隔断
  assert.equal(sourceRisk('x+(?:[x]+?)x+x+x+x+x+y'), 'risky', 'D-8a-1 体首字符类 `[x]+?`（V8 22s）');
  assert.equal(sourceRisk('x+(?:\\x78+?)x+x+x+x+x+y'), 'risky', 'D-8a-2 体首多字符转义 `\\x78+?`（V8 24s）');
  assert.equal(sourceRisk('x+\\x78{3}x+x+x+x+x+y'), 'risky', 'D-9-1 `\\xHH{3}` 跳满不隔断');
  assert.equal(sourceRisk('x+\\u0078{3}x+x+x+x+x+y'), 'risky', 'D-9-2 `\\uHHHH{3}` 跳满不隔断');
  assert.equal(sourceRisk('x+\\u{78}{3}x+x+x+x+x+y'), 'risky', 'D-9-3 `\\u{H}{3}` 跳满不隔断');
  assert.equal(sourceRisk('x+\\x78{1}?x+x+x+x+x+y'), 'risky', 'D-9-4 固定 + 懒惰 `{1}?`');
  assert.equal(sourceRisk('x+\\x7{3}x+x+x+x+x+y'), null, 'D-9-非法 `\\x7` 非法，是字面 `x7{3}`，`x7` 隔断');
  assert.equal(sourceRisk('x+(?:x{1}?)x+x+x+x+x+y'), 'risky', 'D-10-1 组内固定量词 `x{1}?`（V8 2.8s）');
  assert.equal(sourceRisk('x+(?:(?:x){2})x+x+x+x+x+y'), 'risky', 'D-10-2 组内嵌套固定量词 `(?:x){2}`');
  assert.equal(sourceRisk('x+(?:[x]{3}?)x+x+x+x+x+y'), 'risky', 'D-10-3 组内字符类固定量词 `[x]{3}?`');
  // `\p{X}` 属性转义并入类简写 · 固定量词组不隔断
  assert.equal(sourceRisk('x+\\p{L}+x+x+x+x+y'), 'risky', '属性转义-1 `\\p{L}+` 中段 6 维（V8 N=80 37s）');
  assert.equal(sourceRisk('x+\\P{L}+x+x+x+x+y'), 'risky', '属性转义-2 `\\P{L}+`');
  assert.equal(sourceRisk('x+\\p{Lu}+x+x+x+x+y'), 'risky', '属性转义-3 `\\p{Lu}+`');
  assert.equal(sourceRisk('x+\\p{L}*x+x+x+x+y'), 'risky', '属性转义-4 `\\p{L}*`');
  assert.equal(sourceRisk('x+\\p{L}{2,}x+x+x+x+y'), 'risky', '属性转义-5 `\\p{L}{2,}`');
  assert.equal(sourceRisk('x+\\p{L}+?x+x+x+x+y'), 'risky', '属性转义-6 `\\p{L}+?` 懒惰');
  assert.equal(sourceRisk('\\p{L}+x+x+x+x+x+y'), 'risky', '属性转义-7 `\\p{L}+` 首位');
  assert.equal(sourceRisk('x+x+x+x+x+\\p{L}+y'), 'risky', '属性转义-8 `\\p{L}+` 尾位');
  assert.equal(sourceRisk('(\\p{L}?)x+x+x+x+x+y'), 'risky', '属性转义-9 `(\\p{L}?)` 包组');
  assert.equal(sourceRisk('x+(?:\\p{L}+?)x+x+x+x+y'), 'risky', '属性转义-10 `(?:\\p{L}+?)` 体首');
  assert.equal(sourceRisk('x+\\p{L}{0,1}x+x+x+x+y'), 'risky', '属性转义-11 `\\p{L}{0,1}`');
  assert.equal(sourceRisk('x+\\p{L}+x+x+x+y'), null, '属性转义对照 5 单元仍 null');
  assert.equal(sourceRisk('x+\\x{78}x+x+x+x+y'), null, '属性转义对照 `\\x{78}` 非法仍字面');
  assert.equal(sourceRisk('x+(?:x){3}x+x+x+x+x+y'), 'risky', '固定量词组-1 `(?:x){3}` + 5 = 6 不隔断');
  assert.equal(sourceRisk('x+(?:x){1}x+x+x+x+x+y'), 'risky', '固定量词组-2 `(?:x){1}` + 5 = 6');
  assert.equal(sourceRisk('x+(){1}x+x+x+x+x+y'), 'risky', '固定量词组-3 `(){1}` + 5 = 6');
  assert.equal(sourceRisk('x+(?:x){3}x+x+x+y'), null, '固定量词组对照 `(?:x){3}` + 4 = 5 仍 null');
  assert.equal(sourceRisk('x+(?:x)x+x+x+x+y'), null, '固定量词组对照 `(?:x)` 无量词归 B-14');
  assert.equal(sourceRisk('x+(a|x)x+x+x+x+y'), null, '固定量词组对照 `(a|x)` 分支归 B-14');
  // 多单元组含可变单元不隔断
  assert.equal(sourceRisk('x+(\\p{L}+\\p{L}?)x+x+x+x+x+y'), 'risky', '多单元组 `(\\p{L}+\\p{L}?)` 双单元（V8 N=60 挂）');
  assert.equal(sourceRisk('x+(x+\\d?)x+x+x+x+x+y'), 'risky', '多单元组 `(x+\\d?)`');
  assert.equal(sourceRisk('x+(\\d+x?)x+x+x+x+x+y'), 'risky', '多单元组 `(\\d+x?)`');
  assert.equal(sourceRisk('x+(x{2}x?)x+x+x+x+x+y'), 'risky', '多单元组 `(x{2}x?)` 固定+可空（V8 N=80 挂）');
  assert.equal(sourceRisk('x+(\\w{2,3}\\d?)x+x+x+x+x+y'), 'risky', '多单元组 `(\\w{2,3}\\d?)`');
  assert.equal(sourceRisk('x+(\\p{L}?\\p{L}+?)x+x+x+x+y'), 'risky', '多单元组 `(\\p{L}?\\p{L}+?)` 可空+懒惰 5 维');
  assert.equal(sourceRisk('x+(a+a?)x+x+x+x+x+y'), 'risky', '多单元组 `(a+a?)` 非 x 流保守计（V8 0ms）');
  assert.equal(sourceRisk('x+(?:(?:x)+?a)x+x+x+x+y'), null, '多单元组对照 体内有裸字面 `a` 仍隔断（D-7 锚）');
  assert.equal(sourceRisk('x+(ab+a?)x+x+x+x+x+y'), null, '多单元组对照 `(ab+a?)` 裸字面');
  assert.equal(sourceRisk('x+(\\d{2}\\d?)x+x+x+x+x+y'), 'risky', '多单元组 `(\\d{2}\\d?)`');
  assert.equal(sourceRisk('x+(\\d{2}\\d?)x+x+x+y'), null, '多单元组对照 5 单元');
  assert.equal(sourceRisk('x+(x{2}x{3})x+x+x+x+x+y'), 'risky', '多单元组 `(x{2}x{3})` 多单元全固定同字符（V8 N=150 挂）');
  assert.equal(sourceRisk('x+(x{2}y{3})x+x+x+x+x+y'), 'risky', '多单元组 `(x{2}y{3})` 异字符保守计（V8 0ms）');
  assert.equal(sourceRisk('x+(x{2}x{3})x+x+x+y'), null, '多单元组对照 5 单元');
  // 分支组与组内 \B 零宽不隔断
  assert.equal(sourceRisk('x+(x{2}|x{3})x+x+x+x+x+y'), 'risky', '分支组两侧全带量词（V8 N=60 8.2s）');
  assert.equal(sourceRisk('x+(?:x{2}|x{3})x+x+x+x+x+y'), 'risky', '非捕获分支组');
  assert.equal(sourceRisk('x+(x{2}x{3}\\B)x+x+x+x+x+y'), 'risky', '分支组 `\\B` 体末（V8 N=60 5.1s）');
  assert.equal(sourceRisk('x+(\\Bx{2}x{3})x+x+x+x+x+y'), 'risky', '分支组 `\\B` 体首（V8 N=60 4.0s）');
  assert.equal(sourceRisk('x+(x{2}\\Bx{3})x+x+x+x+x+y'), 'risky', '分支组 `\\B` 体中');
  assert.equal(sourceRisk('x+(x{2}ax{3})x+x+x+x+x+y'), null, '分支组对照 裸字面 `a` 仍隔断');
  assert.equal(sourceRisk('x+(x{2}|ax{3})x+x+x+x+x+y'), 'risky', '分支组右支裸 a 左支全带（任一支裸即隔断，V8 N=150 >40s）');
  assert.equal(sourceRisk('x+(x{2}a|x{3})x+x+x+x+x+y'), 'risky', '分支组左支裸 a 右支全带（V8 N=100 >30s）');
  assert.equal(sourceRisk('x+(x{2}|a)x+x+x+x+x+y'), 'risky', '分支组右支单裸（V8 N=100 >30s）');
  assert.equal(sourceRisk('x+(x{2}|ax{3}|x{4})x+x+x+x+x+y'), 'risky', '分支组三支混合（V8 N=100 >30s）');
  assert.equal(sourceRisk('x+(x{2}a|x{3}b)x+x+x+x+y'), null, '分支组对照 两侧都裸 4 维（V8 N=100 0ms）');
  assert.equal(sourceRisk('x+(x{2}a|bx{3})x+x+x+x+y'), null, '分支组对照 两侧都裸 4 维（互换）');
  assert.equal(sourceRisk('x+(x{2}x{3}$)x+x+x+x+x+y'), null, '分支组对照 `$` 锚');
  assert.equal(sourceRisk('x+(x{2}x{3}\\b)x+x+x+x+x+y'), null, '分支组对照 `\\b` 边界');
  // r15：分支组切段跳嵌套组（致命①）+ 分支组后接大定数/有界重复计 run（致命②）
  assert.equal(sourceRisk('(?:(x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r15-1 包裹捕获组（R1 致命①，V8 N=110 >40s）');
  assert.equal(sourceRisk('((x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r15-2 双层捕获（V8 N=60 1.71×）');
  assert.equal(sourceRisk('(?:(?:x{2})|(?:x{3}))x+x+x+x+x+y'), 'risky', 'r15-3 各支非捕获（V8 N=60 1.57×）');
  assert.equal(sourceRisk('(x{2}|(x{3}))x+x+x+x+x+y'), 'risky', 'r15-4 右支捕获（V8 N=60 1.56×）');
  assert.equal(sourceRisk('(x{2}|(?:x{3}))x+x+x+x+x+y'), 'risky', 'r15-5 右支非捕获（V8 N=60 1.64×）');
  assert.equal(sourceRisk('(x{2}|x{3}(x{4}))x+x+x+x+x+y'), 'risky', 'r15-6 右支尾子组（V8 N=60 1.48× 边界）');
  assert.equal(sourceRisk('(x{2}|(?=x)x{3})x+x+x+x+x+y'), 'risky', 'r15-7 右支首环视（V8 N=60 1.76×）');
  assert.equal(sourceRisk('(x{2}|(?<=x)x{3})x+x+x+x+x+y'), 'risky', 'r15-8 右支首回顾（V8 N=60 1.62×）');
  assert.equal(sourceRisk('(x{2}|(?=a)x{3})x+x+x+x+x+y'), 'risky', 'r15-9 右支环视含异字符（r14 any-of 既有口径，V8 0.78×）');
  assert.equal(sourceRisk('(?:(x{2}|x{3})x{5})x+x+x+x+x+y'), 'risky', 'r15-9a 全带分支组接量化单元（V8 N=60 1142ms ≈基线）');
  assert.equal(sourceRisk('(?:(x{2}|x{3})(x{5}))x+x+x+x+x+y'), 'risky', 'r15-9b 全带分支组接全带子组（V8 N=60 876ms）');
  assert.equal(sourceRisk('(x{2}a|x{3}b)x+x+x+x+x+y'), null, 'r15 对照 两侧裸加包裹');
  assert.equal(sourceRisk('(?:(x{2}a|x{3}b))x+x+x+x+x+y'), null, 'r15 对照 两侧裸外层非捕获');
  assert.equal(sourceRisk('((x{2}a)|(x{3}b))x+x+x+x+x+y'), null, 'r15 对照 各支单独捕获');
  assert.equal(sourceRisk('(x{2}a|(x{3}b))x+x+x+x+x+y'), null, 'r15 对照 右支裸且捕获');
  assert.equal(sourceRisk('(?:(x{2})a)x+x+x+x+x+y'), null, 'r15 对照 单支全带但尾裸 a');
  assert.equal(sourceRisk('(?:(x{2}|x{3}))x+x+x+y'), null, 'r15 对照 包裹但仅 3 维');
  assert.equal(sourceRisk('(x{2}|(?=a)x{3})x+x+x+x+y'), null, 'r15 对照 环视含异字符仅 4 维');
  assert.equal(sourceRisk('(?:(x{2}|x{3})x{5}a)x+x+x+x+x+y'), null, 'r15 对照 全带分支组体尾裸 a（V8 0ms，外层跳组防过度拒）');
  assert.equal(sourceRisk('((x{2}|x{3})x{5}a)x+x+x+x+x+y'), null, 'r15 对照 捕获包裹体尾裸 a（V8 0ms）');
  assert.equal(sourceRisk('(x{5}(x{2}|x{3})a)x+x+x+x+x+y'), null, 'r15 对照 分支组居中体尾裸 a（V8 0ms）');
  assert.equal(sourceRisk('(?:(x{2}|x{3})(x{5}a))x+x+x+x+x+y'), null, 'r15 对照 子组体尾裸 a（V8 1ms）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){25}z'), 'risky', 'r15-10 分支组定数 25（R1 致命②，V8 N=110 >40s）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){30}z'), 'risky', 'r15-11 定数 30（V8 N=90 >40s）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){1,30}z'), 'risky', 'r15-12 有界 1,30（V8 N=100 HANG）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){0,30}z'), 'risky', 'r15-13 有界 0,30（V8 N=100 HANG）');
  assert.equal(sourceRisk('(?:x{2}|x{2}){25}z'), 'risky', 'r15-14 同支定数 25（V8 N=70 HANG 更易挂）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){10}x+x+x+x+x+y'), 'risky', 'r15-15 定数 10 加 5 维（V8 N=60 17.3s 5×）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){12}(?:x{2}|x{3}){12}z'), 'risky', 'r15-16 两组各在阈下串联（V8 N=100 20.3s）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){8}(?:x{2}|x{3}){8}(?:x{2}|x{3}){8}z'), 'risky', 'r15-17 三组串联（V8 N=100 21.4s）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){20}z'), 'risky', 'r15-18 拐点 20（V8 N=150 9.5s，fail-closed）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){1,20}z'), 'risky', 'r15-19 有界拐点 20（fail-closed）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){10}x+x+x+x+y'), 'risky', 'r15-20 定数 10 加 4 维（权重 2+4=6，fail-closed）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){15}z'), null, 'r15 对照 定数 15 阈下（V8 N=120 0.1s）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){1,15}z'), null, 'r15 对照 有界 15 阈下');
  assert.equal(sourceRisk('(?:x{2}|x{3}){12}z'), null, 'r15 对照 定数 12 阈下');
  assert.equal(sourceRisk('(?:x{2}){25}z'), null, 'r15 对照 单支无歧义（V8 0ms）');
  assert.equal(sourceRisk('(?:x{2}x{3}){15}z'), null, 'r15 对照 无分支（V8 0ms）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){10}x+x+x+y'), null, 'r15 对照 定数 10 加 3 维（2+3=5 不满）');
  assert.equal(sourceRisk('(?:x{2}|x{3}){2}x+x+x+x+y'), null, 'r15 对照 定数 2 加 4 维（1+4=5 不满）');
  assert.equal(sourceRisk('(\\d{1,3}\\.){3}\\d{1,3}'), null, 'r15 对照 现实有界 IP（无分支）');
  assert.equal(sourceRisk('(?:[A-Za-z0-9_-]{1,64}\\.){0,8}port'), null, 'r15 对照 现实有界域名（无分支）');
  assert.equal(sourceRisk('(a|x)x+x+x+x+y'), null, 'r15 对照 分支组后无重复');
  // r16：修饰符组 `(?i:` bodyStart 落 `:`（S2 r15 致命① + R1 三审嵌套致命③）+ 可空分支段 `bodyEmpty` 守卫丢 `bodyAllQuantified`（S2 r15 致命②）
  assert.equal(sourceRisk('(?i:(x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r16-1 修饰符组包裹捕获（S2 r15 致命①，V8 N=110 >40s）');
  assert.equal(sourceRisk('(?i:(?:x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r16-2 修饰符组包裹非捕获');
  assert.equal(sourceRisk('(?-i:(x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r16-3 负旗标修饰符');
  assert.equal(sourceRisk('(?im:(x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r16-4 双旗标修饰符');
  assert.equal(sourceRisk('(?i:(?<n>x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r16-5 修饰符包裹命名组（V8 N=60 1.4×）');
  assert.equal(sourceRisk('(?i:x{2}|(?=a)x{3})x+x+x+x+x+y'), 'risky', 'r16-6 修饰符右支环视（r14 any-of 既有口径）');
  assert.equal(sourceRisk('(?i:(x{2}|x{3})?)x+x+x+x+x+y'), 'risky', 'r16-7 修饰符可空组（V8 N=60 2.48×）');
  assert.equal(sourceRisk('(?i:x{2}|)x+x+x+x+x+y'), 'risky', 'r16-8 修饰符右支空（V8 N=60 1.87×）');
  assert.equal(sourceRisk('(?i:(?i:(x{2}|x{3})))x+x+x+x+x+y'), 'risky', 'r16-9 双层修饰符嵌套（R1 三审致命③，V8 N=110 >40s）');
  assert.equal(sourceRisk('(?i:(?i:(?i:(x{2}|x{3}))))x+x+x+x+x+y'), 'risky', 'r16-10 三层修饰符嵌套');
  assert.equal(sourceRisk('(?:(?:x{2}|(x{3})?))x+x+x+x+x+y'), 'risky', 'r16-11 可空分支段包裹（S2 r15 致命②，V8 N=110 >40s）');
  assert.equal(sourceRisk('(?:x{2}|(x{3})?)x+x+x+x+x+y'), 'risky', 'r16-12 可空分支段单层（V8 N=60 2.49×）');
  assert.equal(sourceRisk('(?:x{2}|(x{3}){0,2})x+x+x+x+x+y'), 'risky', 'r16-13 有界可空分支段');
  assert.equal(sourceRisk('(?:()|())x+x+x+x+x+y'), 'risky', 'r16-14 空捕获分支组（S3 扩面，V8 N=60 1.9× N=150 >40s）');
  assert.equal(sourceRisk('(?:(?:)|(?:))x+x+x+x+x+y'), 'risky', 'r16-15 空非捕获分支组（V8 N=60 1.96×）');
  assert.equal(sourceRisk('(?:x{2}a|(x{3})?)x+x+x+x+x+y'), 'risky', 'r16-16 左裸右可空全带（S3 扩面，V8 N=60 1.74×）');
  assert.equal(sourceRisk('(?:x{2}|(x{3}b)?)x+x+x+x+x+y'), 'risky', 'r16-17 左全带右可空裸（S3 扩面，V8 N=60 1.80×）');
  assert.equal(sourceRisk('(?:x{2}a|(x{3}b?){0,2})x+x+x+x+x+y'), 'risky', 'r16-18 可空子组体内全带（R1 核，V8 N=60 2.6×）');
  assert.equal(sourceRisk('(?i:(x{2}|x{3}))x+x+x+y'), null, 'r16 对照 修饰符包裹仅 4 维');
  assert.equal(sourceRisk('(?:x{2}|(x{3})?)x+x+x+y'), null, 'r16 对照 可空分支段仅 4 维（V8 N=60 0.29×）');
  assert.equal(sourceRisk('(?:()|())x+x+x+y'), null, 'r16 对照 空组仅 4 维（V8 16ms）');
  assert.equal(sourceRisk('(?:x{2}a|(x{3}b))x+x+x+x+x+y'), null, 'r16 对照 两侧裸（V8 0ms）');
  assert.equal(sourceRisk('(?:x{2}a|(x{3}b)?)x+x+x+x+x+y'), null, 'r16 对照 左裸右可空裸（V8 1.0× 修③ 防过度拒）');
  assert.equal(sourceRisk('(x{2}a|x{3}b)x+x+x+x+x+y'), null, 'r16 对照 两侧裸无包裹');
  assert.equal(sourceRisk('(?i:x{2}|(?=a)x{3})x+x+x+y'), null, 'r16 对照 修饰符环视仅 4 维');
  assert.equal(sourceRisk('(?:x{2}|x{3})x+x+x+y'), null, 'r16 对照 分支组仅 4 维');
  assert.equal(sourceRisk('(x{3}b){1,3}x+x+x+y'), null, 'r16 对照 min≥1 子组仅 4 维');
  // r17：命名组 `(?<n>` 在 bodyAllQuantified 递归缺 C-1 的 −1 修正（R1 四审致命①）+ 环视内分支组误计 run（S2 四审重要②，r16 修② 新支无 !look 守卫）
  assert.equal(sourceRisk('(?:(?<n>x{2})|(?<m>x{3}))x+x+x+x+x+y'), 'risky', 'r17-1 命名组分支每支全带（R1 四审致命①，V8 N=110 >40s）');
  assert.equal(sourceRisk('(?:(?<n>x{2})|(?<m>x{3})?)x+x+x+x+x+y'), 'risky', 'r17-2 命名组右支可空（V8 N=110 >40s）');
  assert.equal(sourceRisk('(?<n>(?<m>x{2})|(?<k>x{3}))x+x+x+x+x+y'), 'risky', 'r17-3 命名组嵌套命名分支（V8 N=110 >40s）');
  assert.equal(sourceRisk('(?:(?<n>x{2}y)|(?<m>x{3}y))x+x+x+x+x+y'), null, 'r17 对照 命名组两侧裸字面与主体互斥（V8 0ms）');
  assert.equal(sourceRisk('(?:(?<n>x{2})|(?<m>x{3}))x+x+x+y'), null, 'r17 对照 命名组分支仅 4 维（V8 N=110 4.6s）');
  assert.equal(sourceRisk('(?!y|x{2})x+x+x+x+x+y'), null, 'r17-4 环视内分支组不计 run（S2 四审重要②，V8 0ms）');
  assert.equal(sourceRisk('(?!y|)x+x+x+x+x+y'), null, 'r17-5 环视空支（V8 0ms）');
  assert.equal(sourceRisk('(?<!y|x{2})x+x+x+x+x+y'), 'risky', 'r17-6 翻 risky（r34：后顾支体非空一律置 held——x^N+w^N N=100 1.7s · N=200 43.9s；r17「N=110 3.3s」是 a^N+b^N 单位置假读，x{2} 分支需每个 x 位置成立）');
  assert.equal(sourceRisk('(?<=a|x{2})x+x+x+x+x+y'), 'risky', 'r17-7 翻 risky（r34：与 r28-4 同 pattern 即 405 #93——x^N+w^N N=100 8.2s · N=200 >40s；r17「1.0×」同假读口径）');
  assert.equal(sourceRisk('(?=x{2}|x{3})x+x+x+x+x+y'), null, 'r17-8 正向环视内分支（V8 N=110 1.0×）');
  assert.equal(sourceRisk('(?=(x{2}|x{3}))x+x+x+x+x+y'), 'risky', 'r17-9 正向环视内捕获分支（r23 翻：S2 r22 实测 N=110 23.7s / N=150 142——r17「1.0×」是相对目标原形的耗时比，非「不挂」）');
  // r25：lookbehind 双向锁——后顾体 x+ 流在纯 x 输入每位置成功、主体末尾异字符失败时 V8 重入后顾枚举切点与主体做乘积（R1 r24 致命① N=100 35s）
  assert.equal(sourceRisk('x+x+x+x+x(?<=x+x+x+x+)y'), 'risky', 'r25-1 后顾 4 段 × 主体 5 段穿透（R1 r24 致命① N=100 35s / N=150 142）');
  assert.equal(sourceRisk('x+x+x+x+x+x(?<=)z'), 'risky', 'r25-2 空后顾 (?<=) 仍触发乘积（S2 r24 F1 N=100 40.6s）');
  assert.equal(sourceRisk('x+x+x(?<!x+x+x+x+)y'), 'risky', 'r25-3 后置后顾主体 3 段即拒（r27 翻：S2 r27 实测 k=3 行 j=0–3 N=1000 全 >25s；j=4 的 142ms 是 V8 孤例，同族 j=5/6 亦挂——r25/r26 的「主体不足」口径撤销）');
  assert.equal(sourceRisk('x+x+x+x+x(?<!x+)y'), 'risky', 'r26-1 负向后顾主体 5 段并入拒（R1 r25 致命② N=100 16.7s——r25 排 (?<! 是主体 3 段假阴性）');
  assert.equal(sourceRisk('x+x+x+x+x(?<=x+)y'), 'risky', 'r26-2 后顾 bodyStart 偏位修正（S2 r25 F1 N=100 16.1s——(?<=x+) 体读成 + 是 :184 多偏 1 位）');
  assert.equal(sourceRisk('x+x(?<=x+x+x+x+)y'), null, 'r26-3 短主体 2 段后顾不并入（V8 N=300 27ms）');
  assert.equal(sourceRisk('(?<=x+x+x+x+x+x+)x'), null, 'r26-4 后顾前置后续无可变段不拒（R1 r26 纠正：N=300 0ms 是 match=true 读数，非「不挂」证据；安全原因是后续裸 x 无可变维度）');
  assert.equal(sourceRisk('((x{2}|x{3}){3,5}){5}z'), 'risky', 'r26-5 外层定数 {n} 与内层上界相乘（R1 r25 致命③ N=50 27.2s——up 须读 gq.min）');
  assert.equal(sourceRisk('(((x{2}|x{3}){2,3}){2,3}){2,3}z'), 'risky', 'r26-6 三层 {2,3} 累积乘积（S2 r25 F3 N=50 142——innerFixed m>1 即乘）');
  assert.equal(sourceRisk('(((x{2}|x{3}){2,3}){2,3})z'), null, 'r26-7 两层 {2,3} 对照（V8 N=300 9.6s 不挂）');
  assert.equal(sourceRisk('(?<=x+x+x+x+x+)x'), null, 'r25-4 主体 0 维后顾不拒（S2 r24 F3 N=300 0ms）');
  assert.equal(sourceRisk('(?<=(?<n>x+x+x+x+))x'), null, 'r25-5 包裹后顾主体 0 维不拒（R1 r24 重要① N=300 0ms）');
  assert.equal(sourceRisk('((x{2}|x{3}){3,5}){3,5}z'), 'risky', 'r25-6 嵌套 variable 小 m 按上界相乘 5×5=25≥20 满 6（S2/R1 r24 重要② N=50 31s / N=100 142）');
  assert.equal(sourceRisk('(?=x+x+x+x+x)y'), 'risky', 'r25-7 目标原形锁（r23 R1 致命① 回归锚）');
  assert.equal(sourceRisk('(?=x{5})x'), null, 'r25-8 环视定长分支主体 0 维对照（V8 0ms）');
  // r27：后置后顾主体 run≥3 即拒（S2 r27 致命①②③：k=4/j=1 N=250 58s · k=5/j=0 N=200 59s · k=3/j=1 N=1000 74s）；前置后顾含可变体时后续 run≥4 拒（R1 r26 F1 N=200 25s）
  assert.equal(sourceRisk('x+x+x+x+(?<=x+)y'), 'risky', 'r27-1 后置后顾 4+1 段拒（S2 r27 致命① N=250 58.2s——r26 卡 5+1 漏 4+1）');
  assert.equal(sourceRisk('x+x+x+x+x(?<=)y'), 'risky', 'r27-2 空后顾 5+0 段拒（S2 r27 致命② N=200 59s——空后顾恒成功仍重入）');
  assert.equal(sourceRisk('x+x+x+(?<=x+)y'), 'risky', 'r27-3 后置后顾 3+1 段拒（S2 r27 致命③ N=1000 73.9s——大 N 才爆的边界带）');
  assert.equal(sourceRisk('(?<=x+x+x+)x+x+x+x+y'), 'risky', 'r27-4 前置后顾后续 4 段拒（R1 r26 F1 N=200 25.3s——lk 挂起待主体累计）');
  assert.equal(sourceRisk('(?<=x+x+x+)x+x+x+y'), 'risky', 'r27-5 前置后顾后续 3 段即拒（r28 翻：R1 r28 实测 N=300 3.2s / N=500 20.7s——r27 的 N=150 163ms 采样不足；前置拒线 run≥3 与后置同口径）');
  assert.equal(sourceRisk('x+x+x+x+x(?<=(?<=x+))y'), 'risky', 'r27-6 嵌套后顾内层 lk 透传（R1 r26 F2 N=100 >20s——递归 held 形参）');
  assert.equal(sourceRisk('(?:(?:(x{2}|x{3}){2,3}){2,3}){2,3}z'), 'risky', 'r27-7 非捕获三层 {2,3} 累积（R1 r26 F3 N=50 >40s——innerFixed 体起点按 groupPrefixLen）');
  // r28：前置 held 门槛扩至非空体（含定长 / 嵌套）+ 递归 heldOut 回传（R1 r28 F1/F2）；前置后续 2 段对照
  assert.equal(sourceRisk('(?<=xxxx)x+x+x+x+y'), 'risky', 'r28-1 定长后顾前置后续 4 段拒（R1 r28 F1 N=200 18.8s——lk=0 但体非空仍重入）');
  assert.equal(sourceRisk('(?<=(?<=x+))x+x+x+x+y'), 'risky', 'r28-2 嵌套前置后顾 held 回传（R1 r28 F2 N=200 16.9s——内层 held 经 heldOut 传出）');
  assert.equal(sourceRisk('(?<=x+x+x+)x+x+y'), null, 'r28-3 前置后顾后续 2 段不拒（下界对照：N=800 0.8s 但 N=4000 29.8s 挂，4096 内——前置拒线 run≥3 的保守面，归所有者与 MAX 议题并裁）');
  assert.equal(sourceRisk('(?<=a|x{2})x+x+x+x+x+y'), 'risky', 'r28-4 分支体前置后顾置 held（S2 r32 F-A 翻：V8 x^N+w^N N=100 8.2s · N=200 >40s，PROD 放行 >40s——r28 原「不置 held」是漏判，`|` 排除连定长分支也误排）');
  assert.equal(sourceRisk('(?<=)x+x+x+x+y'), null, 'r28-5 空后顾前置不置 held（体空 close===bodyStart——后续 4 段裸流的既有 MAX=6 保守面）');
  // r30（r29 锚修正）：类简写支 held>0 && run>=3 与 :216 同口径，去同字符约束（S2 r29 F3——「异族不重入」是 N≤300 采样失实，N=700 20s O(N⁴)）；\p{…} 不再参与判定（封 THROW）
  assert.equal(sourceRisk('(?<=x+)\\w+\\w+\\w+\\w+y'), 'risky', 'r29-1 类简写支 held 拒（S2 r28 F1 N=150 M=N 47s）');
  assert.equal(sourceRisk('(?<=5+)\\d+\\d+\\d+\\d+y'), 'risky', 'r29-2 \\d 族（N=100 M=N 18.2s——S2 r29 实测）');
  assert.equal(sourceRisk('(?<=\\d+)\\w+\\w+\\w+\\w+y'), 'risky', 'r29-3 后顾类简写（N=100 M=N >30s——S2 r29 实测）');
  assert.equal(sourceRisk('(?<=x+)\\d+\\d+\\d+\\d+y'), 'risky', 'r29-4 翻 risky（S2 r29 F3：x^N+5^N N=700 20s · N=850 39s O(N⁴)，4096 内真挂）');
  assert.equal(sourceRisk('(?<=x+)\\s+\\s+\\s+\\s+y'), 'risky', 'r29-5 翻 risky（同 F3：x^N+空格^N N=300 2.6s · N=500 4.9s）');
  assert.equal(sourceRisk('(?<=x+)\\w+\\w+y'), null, 'r29-6 run=2 不拒（N=500 264ms；N=1500 7.6s 归所有者 MAX=6 保守面）');
  // r30：前瞻包裹后顾置 held（R1 r29 F1 致命——前瞻支不消费 innerHeld，8 形全 null 真挂）
  assert.equal(sourceRisk('(?=(?<=x+))x+x+x+x+y'), 'risky', 'r30-1 前瞻包裹后顾（R1 r29 F1 N=200 >22s match=false）');
  assert.equal(sourceRisk('(?!(?<=x+))x+x+x+x+y'), 'risky', 'r30-2 负向前瞻包裹后顾（R1 r29 F1 N=200 rc=142）');
  assert.equal(sourceRisk('(?=(?=(?<=x+)))x+x+x+x+y'), 'risky', 'r30-3 双层前瞻包裹后顾（innerHeld 经递归回传）');
  assert.equal(sourceRisk('(?=(?=x+))x+x+x+x+y'), null, 'r30-4 平铺前瞻 `(?=x+)x+×4+y` N=200 >30s 同挂（R1 r30 重要①）——lk 并入后总维 5 < 6，根因是 MAX=6 保守面非「嵌套」，归所有者');
  assert.equal(sourceRisk('(?<=x+|)\\w+\\w+\\w+\\w+y'), 'risky', 'r30-5 空分支后顾置 held（R1 r29 致命② N=80 11.3s · N=100 >30s）');
  assert.equal(sourceRisk('(?<=(?:x+))\\w+\\w+\\w+\\w+y'), 'risky', 'r30-6 分组体后顾（R1 r29 致命① 七形代表，N=100 >30s）');
  assert.equal(sourceRisk('(?<=x+)\\p{L}+\\p{L}+\\p{L}+\\p{L}y'), 'risky', 'r30-7 \\p{L} 族不抛且拒（r29 THROW 已封；N=150 4.0s 真挂）');
  // r32：前瞻支去 run===0 门 + 后顾支体非空不受门（R1 r30 致命①/②）；前置后顾不增指数维度（S2 r29 同 N 对照 0.9–2.5×），本修是对与裸流同成本的面 fail-closed 加拒
  assert.equal(sourceRisk('x+(?=(?<=x+))x+x+x+y'), 'risky', 'r32-1 前瞻前有可变量词仍置 held（R1 r30 致命① N=200 17.3s，与裸 x+×4+y 17.6s 同阶）');
  assert.equal(sourceRisk('(?:x)+(?=(?<=x+))x+x+x+y'), 'risky', 'r32-2 包裹可变组后前瞻（R1 r30 致命① N=200 21.8s）');
  assert.equal(sourceRisk('x+x(?=(?<=x+))x+x+y'), 'risky', 'r32-3 两段后前瞻（N=500 21.0s）');
  assert.equal(sourceRisk('x+(?<=x+)x+x+x+y'), 'risky', 'r32-4 后置后顾 k=1 j 任意（R1 r30 致命② N=200 23.3s）');
  assert.equal(sourceRisk('x+(?<=x+)x+x+y'), 'risky', 'r32-5 后置后顾 k=1 后续 2 段（N=500 >30s）');
  assert.equal(sourceRisk('x+x(?<=x+)x+x+y'), 'risky', 'r32-6 两段前后置后顾（N=200 19.3s）');
  assert.equal(sourceRisk('x+(?<=x+)y'), null, 'r32-7 后置后顾后续无流不拒（N=4000 9ms——held 后 run≥3 下界对照）');
  // 物理对照（S2 r29 重要② · 当轮复算）：锚定类后顾是 V8 快速路径，裸流才是真挂面——均归所有者 MAX=6
  assert.equal(sourceRisk('(?<=^)x+x+x+y'), 'risky', 'r32-8 锚定后顾（R1 r32 次要①纠正：N=300 33ms 快 · N=4000 15.5s 挂，O(N⁴) 连续——4096 内按挂拒，非误拒）');
  assert.equal(sourceRisk('x+x+x+x+y'), null, 'r32-9 裸 4 段漏判（N=200 17.6s 真挂——MAX=6 保守面归所有者；R1 r32 补：4096 内裸 2 段 N=4000 即 12.3s，MAX=6 对 2–5 段全漏，提请 6→2/3 裁定）');
  // r33：后顾支 realBar 封转义 `\|` 与字符类 `[|]` 失明（R1 r32 重要①）；r32-8/-9 文案按 N=4000 实测纠正
  assert.equal(sourceRisk('(?<=\\|)\\w+\\w+\\w+y'), 'risky', 'r33-1 转义竖线后顾置 held（R1 r32 重要①：PROD parseWrapped→wrappedHit N=4000 12.35s；裸 /\\|/ 对 \\| 失明读 null）');
  assert.equal(sourceRisk('(?<=[|])\\w+\\w+\\w+y'), 'risky', 'r33-2 字符类竖线后顾（同族 N=2000 2.2s）');
  assert.equal(sourceRisk('(?<=a\\|x{2})x+x+x+x+x+y'), 'risky', 'r33-3 转义分支体前置后顾（405 #92 翻 risky，V8 N=200 6.4s 真挂）');
  assert.equal(sourceRisk('((x{2}\\|x{3}){2,4}){20}z'), 'risky', 'r33-4 r15 锚不翻（:197 hasBar 维持裸 /\\|/ 口径——改 realBar 会误放行）');
  // r34：后顾支体非空不排分支（S2 r32 F-A）· 空壳包裹先递归消费 innerHeld（F-B①）· 体全带组补 held（F-B②）；realBar 随 F-A 删（体非空一律置 held，无需判分支）
  assert.equal(sourceRisk('(?:(?=(?<=x+)))x+x+x+y'), 'risky', 'r34-2 空壳包裹环视先递归（S2 r32 F-B① · R1 r30 致命③：N=500 10.2s）');
  assert.equal(sourceRisk('x+(?=(?<=x+))(?:x+x+x+)y'), 'risky', 'r34-3 体全带组 held 消费（S2 r32 F-B②：N=200 27.7s，裸 4 段 21.3s 的 1.5×）');
  assert.equal(sourceRisk('(?<=\\d+x+x+x+x+)x'), null, 'r34-4 后顾体内 5 维流不拒（405 #91 冻结，N=200 20.9s——归 MAX 保守面）');
  assert.equal(sourceRisk('(?<=\\\\|)\\w+\\w+\\w+y'), 'risky', 'r34-5 翻 risky（r34 后顾体非空一律置 held——\\\\| 空分支退化裸流 V8 N=300 4.1s，r33 读 null 归 MAX 是偏松；fail-closed 加拒）');
  // r35：嵌套有界重复折算——叶子 variable（{n,m} · + · *）撑满体 + 外层 {n≥14} 拒（R1 r33 致命①：PROD 61 字符 >15s，裸 x+x+y N=240 12.7ms）；定长叶子重复 V8 0ms 不拒
  assert.equal(sourceRisk('(x{2,4}){20}z'), 'risky', 'r35-1 无分支嵌套有界（R1 r33 致命① N=60 >15s · PROD 241 字符 >25s——:204 折算支 hasBar 时才取 gq.min，无分支走 innerBig=0 放行）');
  assert.equal(sourceRisk('(x{2,4}){14}z'), 'risky', 'r35-2 阈值 n≥14（V8 x^60+w：{12} 1.0s · {14} 7.1s · {16} >30s——3^n 曲线，n>>2 折算对无分支形偏松）');
  assert.equal(sourceRisk('((x{2,4}){2,4}){20}z'), 'risky', 'r35-3 子组叶子 variable（N=60 >25s）');
  assert.equal(sourceRisk('(?:x{2}){25}z'), null, 'r35-4 定长叶子不拒（V8 0ms——定长无切点，R1 草稿「单原子撑满即拒」会误拒）');
  assert.equal(sourceRisk('((x{6}){2,4}){20}z'), null, 'r35-5 子组定长 × 外层 variable × 高重复不拒（V8 N=60/120 0ms · N=200 2.5s 缓挂——「叶子定长」族归所有者，与 r35 叶子 variable 族分离）');
  assert.equal(sourceRisk('((x{2}\\|x{3}){2,4}){16}z'), null, 'r35-6 字面 \\| 串定长重复不拒（V8 0ms；405 #43 #44 #3 同族——hasBar 支 innerFixed 返 0 读 null 正确）');
  // r36：叶子权重分档——+/* 叶子切点 N（V8 (?:x+){5} N=100 >20s · {4} N=60 112ms）n≥5 拒；{a,b} 且 b>a+1 叶子 n≥14 拒（r35）；R1 r34 致命（(?:x+){4..13}y 读 null PROD 挂）
  assert.equal(sourceRisk('(?:x+){5}y'), 'risky', 'r36-1 + 叶子 n≥5（R1 r34 致命：{6} N=60 9.0s · {5} N=100 >20s）');
  assert.equal(sourceRisk('(?:x+){4}y'), 'risky', 'r36-2 翻 risky（r38：lw=1 阈 5→4 且多原子体按量计——(?:x+){4} V8 x^100+w^100 1.4s · N=200 >30s；(?:x+x+){2} N=200 17.9s；r36 原「N=60 112ms 嵌套比裸流松」采样不足）');
  assert.equal(sourceRisk('(?:x+){2,6}y'), 'risky', 'r36-3 外层 {2,6} 上界 6≥5 拒');
  assert.equal(sourceRisk('(x{1,4}){6}y'), null, 'r36-4 {1,b} 叶子 n=6 不拒（V8 N=100 9ms；同权重下 {10} N=100 3.2s · {14} N=60 >20s 已挂——{1,b} 族 {2,b} 阈差相近但偏松，归所有者）');
  // r37：后顾分支体「在主体流上多位成立」才置 held——主体首原子字符集 A，任一支全字符 ∈ A（S2 r34 F-A 误拒面 · R1 r34 重要：(?<=\\s|,)\\s*(\\w+)\\s*= V8 ≤12ms 读 risky）
  assert.equal(sourceRisk('(?<=a|b)c+d+e+f+g'), null, 'r37-1 定长互斥分支不置 held（a/b ∉ c；V8 0ms）');
  assert.equal(sourceRisk('(?<=^|\\s)\\w+\\w+\\w+@'), null, 'r37-2 锚与 \\s 支不置 held（V8 0ms——r34 新增误拒 3 条之一）');
  assert.equal(sourceRisk('(?<=a|[xy]{2})x+x+x+x+x+y'), 'risky', 'r37-3 类内任一字符 ∈ A 即置 held（xx 匹配 x 流；V8 N=150 >30s）');
  assert.equal(sourceRisk('(?<=xx|yy)x+x+x+x+x+y'), 'risky', 'r37-4 定长同族分支置 held（xx 支在纯 x 流每隔 2 位成立；V8 N=300 挂）');
  assert.equal(sourceRisk('(?<=[a|b])\\w+\\w+\\w+y'), 'risky', 'r37-5 类内竖线不当分支（字符类先剥离再切支；r33-2 同族保 risky）');
  // r38：折算支 lw 不以 innerVar 为门 + 层间上界乘积 + 多原子体计数（S2 r38/R1 r38：PROD N≤4096 真挂）；lookHitsMain 主体首原子 ( → fail-closed · 范围类展开 · \xHH/\uHHHH 解码 · 负向后顾体非空直接 held；{a,a+1} 叶子归 lw=2
  assert.equal(sourceRisk('(((x{2,4}))){20}z'), 'risky', 'r38-1 折算支 lw 不以 innerVar 为门（R1 F1/F2 · S2 E15：V8 x^50+w^50 21.9s；基线读 null）');
  assert.equal(sourceRisk('(?:(?:(x{2,4}))){20}z'), 'risky', 'r38-2 非捕获同形（V8 x^50+w^50 15.2s）');
  assert.equal(sourceRisk('((x{2,4}){2,4}){2,4}z'), 'risky', 'r38-3 层间上界乘积 up×inn=4×4=16≥14（V8 N=30 271ms · N=60 >30s alarm 超时；原 inn=0 不够）');
  assert.equal(sourceRisk('(x{2,4}|y{2,4}){14}z'), 'risky', 'r38-4 hasBar 支 lw=2 阈 14（V8 x^100+w^100 12.4s；基线 lw=0 run=3 放行）');
  assert.equal(sourceRisk('(?:x+x+|y+){3}z'), 'risky', 'r38-5 多原子体计数 cnt=2 → nm=3×2=6（V8 x^60+w^60 3.3s）');
  assert.equal(sourceRisk('(?:x+|y+){6}z'), 'risky', 'r38-6 分支 + 叶子（V8 x^60+w^60 10.1s）');
  assert.equal(sourceRisk('(?:x+x+){2}y'), 'risky', 'r38-7 多原子体计数 → nm=4 与 (?:x+){4} 同构（S2 B7：V8 N=100 585ms · N=200 17.9s）');
  assert.equal(sourceRisk('(?:x{2}){25}z'), null, 'r38-8 定长叶子不翻（保持 r35-4，V8 0ms）');
  assert.equal(sourceRisk('((x{6}){2,4}){20}z'), null, 'r38-9 子组定长不翻（保持 r35-5，lw=0 不上界乘积）');
  assert.equal(sourceRisk('((x{2}\\|x{3}){2,4}){16}z'), null, 'r38-10 字面 \\| 不翻（保持 r35-6，lw=0 不乘上界）');
  assert.equal(sourceRisk('(x{2,4}){4}y'), null, 'r38-11 lw=2 nm=4<14 边界不翻（V8 N=100 9ms）');
  assert.equal(sourceRisk('(x{1,4}){6}y'), null, 'r38-12 保持 r36-4（V8 N=100 9ms）');
  assert.equal(sourceRisk('(x{2,4}){12}z'), null, 'r38-13 本轮不降阈 12<14 保持 null（锚钉）');
  assert.equal(sourceRisk('(a+){0,3}b'), null, 'r38-14 lw=1 阈改 nm≥4 后 {0,3} nm=3 仍不拒（边界）');
  assert.equal(sourceRisk('(?<=a|xx)(\\w+)x+x+x+x+y'), 'risky', 'r38-15 lookHitsMain 主体首原子 ( → A 空 fail-closed（R1 F3/S2 C10①：V8 x^100+w^100 8.1s）');
  assert.equal(sourceRisk('(?<=a|x{2})(?:x+)x+x+x+x+y'), 'risky', 'r38-16 同族非捕获首组（fail-closed held）');
  assert.equal(sourceRisk('(?<=m|n)[a-z]+[a-z]+[a-z]+[a-z]+[a-z]+Q'), 'risky', 'r38-17 范围类展开 [a-z] 含 m（S2 C11②：V8 m^300+w^300 >45s alarm 超时）');
  assert.equal(sourceRisk('(?<=1|2)[0-9]+[0-9]+[0-9]+[0-9]+[0-9]+q'), 'risky', 'r38-18 [0-9] 含 1（V8 1^300+w^300 >45s alarm 超时）');
  assert.equal(sourceRisk('(?<=\\x78|b)x+x+x+x+x+y'), 'risky', 'r38-19 \\x78 解码为 x 命中 A（R1 F4：V8 x^100+w^100 8.8s）');
  assert.equal(sourceRisk('(?<!a|b)x+x+x+x+x+y'), 'risky', 'r38-20 负向后顾体非空直接 held（R1 F5：V8 x^100+w^100 9.0s）');
  assert.equal(sourceRisk('(?<!a|b)x+x+x+y'), 'risky', 'r38-21 负向后顾短流同族（V8 x^300+w^300 2.1s）');
  assert.equal(sourceRisk('(?<=a)x+x+x+x+x+y'), 'risky', 'r38-22 正向单支体保持 risky（S2 r38 §12 裁定）');
  assert.equal(sourceRisk('(?<=a|b)c+d+e+f+g'), null, 'r38-23 r37-1 对照不翻（a/b ∉ c；V8 0ms）');
  assert.equal(sourceRisk('(\\w{1,2}){6}\\.'), null, 'r38-24 {a,a+1} 叶子归 lw=2 阈 14（误拒修复：V8 N=100 1ms · N=500 1ms）');
  assert.equal(sourceRisk('(?:a{1,2}){12}b'), null, 'r38-25 {a,a+1} 叶子 lw=2（V8 N=100 14ms · N=1000 28ms）');
  assert.equal(sourceRisk('(x{1,2}){5}y'), null, 'r38-26 {a,a+1} 叶子 lw=2（V8 N=100 0ms · N=500 0ms）');
  assert.equal(sourceRisk('(?<=a|[\\x61-\\x7a])x+x+x+x+x+y'), 'risky', 'r40-1 F1 转义端点范围类 fail-closed（cl 含 - 且含 \\ → *；V8 x^100+Q^100 19883ms m=false）');
  assert.equal(sourceRisk('(?<=a|[\\u0061-\\u007a])x+x+x+x+x+y'), 'risky', 'r40-2 F1 同族 \\u 端点（V8 x^100+Q^100 16879ms m=false）');
  assert.equal(sourceRisk('(?<=B|qq)[\\x41-\\x5a]+[\\x41-\\x5a]+[\\x41-\\x5a]+[\\x41-\\x5a]+[\\x41-\\x5a]+Q'), 'risky', 'r40-3 F1 同族 5 段 + Q（V8 B^100+E^100 >45s alarm）');
  assert.equal(sourceRisk('(?<=a|[\\x00-\\x7f])x+x+x+x+x+y'), 'risky', 'r40-4 F1 [\\x00-\\x7f] 范围类（V8 13904ms）');
  assert.equal(sourceRisk('(?<=a|[\\x70-\\x7f])x+x+x+x+x+y'), 'risky', 'r40-5 F1 [\\x70-\\x7f] 范围类（V8 13548ms）');
  assert.equal(sourceRisk('(?<=a|[\\x61x])x+x+x+x+x+y'), 'risky', 'r40-6 F1 对照：无范围转义类仍解码 \\x61=a（A 含 a 故 risky）');
  assert.equal(sourceRisk('(?<=a|[\\x61])x+x+x+x+x+y'), null, 'r40-7 F1 对照：\\x61=a ∉ 主体 x 流（不误拒）');
  assert.equal(sourceRisk('(?:x+){2}(?:x+){2}(?:x+){2}y'), 'risky', 'r40-8 F2 三组 {2} 累计 2+2+2=6（V8 N=60 5302ms 基线）');
  assert.equal(sourceRisk('(?:x+){3}(?:x+){3}y'), 'risky', 'r40-9 F2 两组 {3} 3+3=6（V8 N=60 3860ms 基线）');
  assert.equal(sourceRisk('(?:(?=x)x+x+x+){2}z'), 'risky', 'r40-10 F2 cnt 去 bodyAllQuantified 门 2×3=6（V8 x^50+Q^50 1159ms · N=100 >45s alarm）');
  assert.equal(sourceRisk('(?:x+x+x+x){2}z'), 'risky', 'r40-11 F2 末原子裸仍计 cnt=4 nm=8（V8 N=80 >45s alarm；R1 N=80 >25s）');
  assert.equal(sourceRisk('(?:x+x+x){2}z'), 'risky', 'r40-12 F2 nm=6（V8 N=100 856ms）');
  assert.equal(sourceRisk('(?:x+){3}y'), null, 'r40-13 F2 已知：单组 {3} 记 3 仍 null（V8 N=100 65ms · N=200 890ms · N=400 12.5s，load 15）');
  assert.equal(sourceRisk('(?:x+){2}y'), null, 'r40-14 F2 单组 {2} 记 2 仍 null（2<6）');
  assert.equal(sourceRisk('(?:\\d+\\.){4}\\d+'), null, 'r40-15 假阳修复：lw=1 nm=4 但 bodyAllQuantified=false 且 leafNum=1 → nm>>2=1（V8 0ms）');
  assert.equal(sourceRisk('(?:[a-z]+\\.){5}'), null, 'r40-16 假阳修复（V8 0ms）');
  assert.equal(sourceRisk('(?:ax+){5}z'), null, 'r40-17 假阳修复（V8 0ms）');
  assert.equal(sourceRisk('(?:[A-Za-z]+\\s){4}[A-Za-z]+'), null, 'r40-18 假阳修复（V8 0ms）');
  assert.equal(sourceRisk('(?:x+|y){4}z'), 'risky', 'r40-19 必要保守面保持（V8 N=100 2.4s）');
  assert.equal(sourceRisk('(?:x+|y){5}z'), 'risky', 'r40-20 必要保守面保持（R1 V8 N=100 42.5s）');
  assert.equal(sourceRisk('(?:x+){4}y'), 'risky', 'r40-21 必要保守面保持（V8 N=100 2351ms）');
  assert.equal(sourceRisk('(?<=a|[\\s\\S])x+x+x+x+x+y'), 'risky', 'r40-22 F3 大写 \\S 在类内 → *（V8 N=100 18532ms）');
  assert.equal(sourceRisk('(?<=a|[\\D])x+x+x+x+x+y'), 'risky', 'r40-23 F3 \\D 非集（V8 N=100 19805ms）');
  assert.equal(sourceRisk('(?<=a|[\\S])x+x+x+x+x+y'), 'risky', 'r40-24 F3 \\S 非集（V8 N=100 18224ms）');
  assert.equal(sourceRisk('(?<=a|\\S)x+x+x+x+x+y'), 'risky', 'r40-25 F3 主体 \\S 取 * + 分支 \\S 不再判否（V8 N=100 15567ms）');
  assert.equal(sourceRisk('(?<=a|[\\w])x+x+x+x+x+y'), 'risky', 'r40-26 F3 对照：小写 \\w 仍展开含 x');
  assert.equal(sourceRisk('(?<=a|[\\s])x+x+x+x+x+y'), null, 'r40-27 F3 对照：小写 \\s 不含 x 不误拒');
  assert.equal(sourceRisk('(?<=a|xx)[\\u{110000}]+y'), null, 'r40-28 F4 超界码点不抛 RangeError（非 u 旗合法正则）');
  assert.equal(sourceRisk('(?<=a|[\\u{110000}])x+x+x+x+x+y'), 'risky', 'r40-29 F4 类内超界码点 → *');
  assert.equal(sourceRisk('(?<=\\u{110000}|b)x+x+x+x+x+y'), 'risky', 'r40-30 F4 分支超界码点按匹配跳过 → held');
  assert.equal(sourceRisk('(?<=a|\\u{110000}|b)x+x+x+x+x+y'), 'risky', 'r40-31 F4 同族多分支');
  // r42：原子域重叠判据（ovl）替 r40 的 leafNum>=2 门 —— 修 R1/S2 r41 致命 F2-R（1 可变叶子 + 同字符/重叠裸原子）与 2 重要误拒 FP-A/FP-B（+D1 成对体）
  // 位语义（r44 修订，见 r44 块）：1=线性相交（V-V 恒真；V-裸 需裸原子另一侧邻居不互斥，否则被钉住） · 2=首尾可变叶子相交（n≥2 且 (lw=1 ∥ 无 4) 时同乘 cnt；余仅抬闸） · 4=分支含与全部可变叶子互斥的裸原子（lw=2 不乘 cnt） · 8=含可变叶子（组透传 1/2/8）；cnt=(allQ ∥ lin ∥ 环回)·leafNum（lw=2 另需无 4）
  assert.equal(sourceRisk('(?:x+x){4}z'), 'risky', 'r42-1 F2-R 同字符裸原子相邻（V8 x^100 1153ms · x^150 11496ms；base risky / r41 head null）');
  assert.equal(sourceRisk('(?:x+xx){4}z'), 'risky', 'r42-2 F2-R 同族（V8 x^100 1207ms）');
  assert.equal(sourceRisk('(?:xx+){4}z'), 'risky', 'r42-3 F2-R 同族 反侧');
  assert.equal(sourceRisk('(?:.+.){4}z'), 'risky', 'r42-4 F2-R `.` 域 * 与任意相交（V8 1537ms）');
  assert.equal(sourceRisk('(?:\\w+\\w){4}z'), 'risky', 'r42-5 F2-R \\w+ 与 \\w（V8 2436ms）');
  assert.equal(sourceRisk('(?:x+x|y){4}z'), 'risky', 'r42-6 F2-R 分支体（V8 1637ms）');
  assert.equal(sourceRisk('(?:x+x){10}z'), 'risky', 'r42-7 F2-R 高重复（V8 N=100 >25s alarm）');
  assert.equal(sourceRisk('(?:x+?(?=x)){4}z'), 'risky', 'r42-8 F2-R 懒惰叶子 + 前瞻域相交（V8 2811ms）');
  assert.equal(sourceRisk('(?:a+a){4}z'), 'risky', 'r42-9 F2-R 同族 a（V8 a^100 1809ms）');
  assert.equal(sourceRisk('(?:a*a){4}z'), 'risky', 'r42-10 F2-R * 叶子同族');
  assert.equal(sourceRisk('(?:[xa]+a){4}z'), 'risky', 'r42-11 F2-R 类域含 a');
  assert.equal(sourceRisk('(?:x+[x]){4}z'), 'risky', 'r42-12 F2-R 类原子相交');
  assert.equal(sourceRisk('(?:a+a|b){4}z'), 'risky', 'r42-13 F2-R 分支体 a');
  assert.equal(sourceRisk('(?:a+(?:a)){4}z'), 'risky', 'r42-14 F2-R 组原子域=内容并集');
  assert.equal(sourceRisk('((?=x)x+){4}'), 'risky', 'r42-15 F2-R 环视在首（前瞻内容作域）');
  assert.equal(sourceRisk('(?:.+a){4}z'), 'risky', 'r42-16 F2-R .+ 与 a（V8 a^100 1443ms）');
  assert.equal(sourceRisk('(?:\\w+_){4}z'), 'risky', 'r42-17 F2-R _ ∈ \\w');
  assert.equal(sourceRisk('(?:\\d+5){4}z'), 'risky', 'r42-18 F2-R 5 ∈ \\d');
  assert.equal(sourceRisk('(?:\\s+ ){4}z'), 'risky', 'r42-19 F2-R 空格 ∈ \\s');
  assert.equal(sourceRisk('(?:\\S+x){4}z'), 'risky', 'r42-20 F2-R \\S 含 x');
  assert.equal(sourceRisk('(?:[a-z]+[a-z]){4}z'), 'risky', 'r42-21 F2-R 类-类相交');
  assert.equal(sourceRisk('(?:\\p{L}+a){4}z'), 'risky', 'r42-22 F2-R \\p 未知域按 * 相交（fail-closed）');
  assert.equal(sourceRisk('(?:x+x+y){2,3}z'), 'risky', 'r42-23 F2-R 线性 V-V 相交即乘 cnt（V8 x^100 y ×3 >20s alarm）');
  assert.equal(sourceRisk('(?:x|x+x){4}z'), 'risky', 'r42-24 F2-R 分支内 V-裸 相交（V8 2541ms；r41 head null）');
  assert.equal(sourceRisk('(?:(?<=x)x+){4}z'), 'risky', 'r42-25 F2-R 后顾内容作域（V8 3432ms；leafNum 漏计后顾体仍靠 ovl 拦住）');
  assert.equal(sourceRisk('(?:x+y+z){2,3}z'), null, 'r42-26 FP-A 相交判据：x+y+z 互斥（V8 3.1ms@len6001）');
  assert.equal(sourceRisk('(?:x+y+x){2}'), null, 'r42-27 FP-A 互斥多叶子（V8 3.0ms）');
  assert.equal(sourceRisk('(?:x+y+x+y){2,3}z'), null, 'r42-28 FP-A 互斥交替（V8 ≤10ms）');
  assert.equal(sourceRisk('(?:x+y+z){2}w'), null, 'r42-29 FP-A 尾字面不同');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}a){7}z'), null, 'r42-30 FP-B lw=2 有互斥裸原子（a 钉住）→ 不乘 cnt（V8 0.1ms）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}a){13}z'), null, 'r42-31 FP-B 上界 n=13 仍 null（nm<14）');
  assert.equal(sourceRisk('(?:x{1,3}x{1,3}a){7}z'), null, 'r42-32 FP-B 同族 {1,3}');
  assert.equal(sourceRisk('(?:\\d{1,2}\\.\\d{1,2}){7}z'), null, 'r42-33 FP-B 同族 数字-点（. 互斥 → 钉住）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}a){14}z'), 'risky', 'r42-34 FP-B 边界：n=14 回落 lw=2 阈 14（base/head 同）');
  assert.equal(sourceRisk('(?:x{1,2}xx{1,2}){8}z'), 'risky', 'r42-35 lw=2 无互斥裸原子（x 与叶相交）→ 仍乘 cnt（V8 160ms@N80）');
  // r44 翻（R2-2）：环回首尾 V-V 相交（bit2）在 n≥2 必乘 cnt —— {2} 一律同族：S2 r43 实测 11.2s–>25s 在 {3}+，{2} 长块 321–1124ms；r42 的「只抬闸不乘 cnt」误设为 null
  assert.equal(sourceRisk('(?:\\d+\\.\\d+){2}z'), 'risky', 'r42-36→r44 翻 D1 成对体 {2} 环回（V8 1:400 . 1:400 ×2 669ms@len1603；base risky / r42 head 误 null）');
  assert.equal(sourceRisk('(?:\\w+\\.\\w+){2}z'), 'risky', 'r42-37→r44 翻 D1 同族（V8 a:400 . a:400 ×2 321ms@len1603）');
  assert.equal(sourceRisk('(?:\\w+@\\w+){2}z'), 'risky', 'r42-38→r44 翻 D1 同族 @（V8 339ms@len1603）');
  assert.equal(sourceRisk('(?:[a-z]+-[a-z]+){2}z'), 'risky', 'r42-39→r44 翻 D1 同族 -（V8 366ms@len1603）');
  assert.equal(sourceRisk('(?:\\w+\\s\\w+){2}z'), 'risky', 'r42-40→r44 翻 D1 同族 \\s（V8 464ms@len1603）');
  assert.equal(sourceRisk('(?:\\w+,\\w+){2}z'), 'risky', 'r42-41→r44 翻 D1 同族 ,（V8 625ms@len1603）');
  assert.equal(sourceRisk('(?:x+yx+){2}z'), 'risky', 'r42-42→r44 翻 D1 同族 y 分隔（V8 x:400 y x:400 ×2 359ms@len1603 / x:200 370ms）');
  assert.equal(sourceRisk('(?:\\d+\\.\\d+){4}z'), 'risky', 'r42-43 D1 对照：n=4 首尾环回相交 → 闸满（base/head 同）');
  assert.equal(sourceRisk('(?:\\w+@\\w+){4}z'), 'risky', 'r42-44 对照：@ 分隔 n=4 同闸（V8 x^100@ ×4 >15s alarm）');
  assert.equal(sourceRisk('(?:x(?<=x+)){4}z'), null, 'r42-45 后顾体只供域、不作可变叶子（V8 0.1ms；r41 head null 保持）');
  assert.equal(sourceRisk('(?:\\s*\\w+\\s*=?\\s*;){2,5}'), 'risky', 'r42-46 `?` 可选原子透明 → \\s* 相对相交（P39 NB12；base/head 同）');
  assert.equal(sourceRisk('(?:[^/\\s]+/){3,8}[^/\\s]+'), null, 'r42-47 否定类按可打印补集（/ ∉ [^/\\s]；V8 16ms@4096；head null 保持）');
  assert.equal(sourceRisk('(?:x+y+x){4}z'), null, 'r42-48 首尾环回 V-裸 不抬闸（V8 1.4ms）');
  assert.equal(sourceRisk('(?:x+y+z){10}z'), null, 'r42-49 无重叠体高 n 不再被 nm>=20 误抬（base/head risky）');
  assert.equal(sourceRisk('(?:x+xa){4}z'), null, 'r42-50 钉住：叶子另一侧邻居 a 互斥（V8 0.1ms；r40 假阳保持 null）');
  assert.equal(sourceRisk('(?:xx+y){4}z'), null, 'r42-51 钉住：x+ 另一侧 y 互斥（V8 0.1ms）');
  assert.equal(sourceRisk('(?:x+xy){4}z'), null, 'r42-52 钉住同族');
  assert.equal(sourceRisk('(?:x+\\W){4}z'), null, 'r42-53 \\W 按可打印补集（∌ x；V8 0.3ms）');
  assert.equal(sourceRisk('(?:\\w+\\W){4}z'), null, 'r42-54 互补类相邻不视为相交（base/head 原 risky）');
  // r44：封 S2 r43 三致命（均为 r42 `ovl` 判据洞，base f88c589 皆 risky → r43 head 误 null）——
  //   ① R2-1 位1「V-裸」钉住改判「裸原子的另一侧邻居」（叶在左 o=j+2<e?j+2:s；叶在右 o=j-1>=s?j-1:e-1；xo(ds[bare],ds[o]) 才置 1）；
  //   ② R2-2 bit2 环回 n≥2 且 (lw=1 ∥ 无 bit4) 同乘 cnt（leafNum）→ {2} 也 risky，{1}/{0,1} 无环回仍 null；
  //   ③ R2-3 组只透传 r.f & 11（bit4 不泄漏；父体 bit4 按父原子重算）—— 不取 & 8 因 `(?:(?:x+x)){4}z` 会退回 null（V8 x:30 ×4 4.4s@len121 · x:50 >20s alarm）
  assert.equal(sourceRisk('(?:x+\\wa+){14}z'), 'risky', 'r44-1 R2-1 两叶互斥 + 中缀 \\w 并交两叶（x+\\wa+ 中 \\w 撞 a+ 不钉住）（V8 x:30,a:1,a:30 ×14 704ms@len855）');
  assert.equal(sourceRisk('(?:\\w+\\D\\s+){14}z'), 'risky', 'r44-2 R2-1 同族 \\w+\\D\\s+（V8 a:11,\\s:10 ×14 194ms@len295）');
  assert.equal(sourceRisk('(?:[a-z]+\\w\\d+){14}z'), 'risky', 'r44-3 R2-1 同族 [a-z]+\\w\\d+（V8 a:30,a:1,5:30 ×14 838ms@len855）');
  assert.equal(sourceRisk('(?:\\s+\\W\\S+){14}z'), 'risky', 'r44-4 R2-1 同族 \\s+\\W\\S+（V8 \\s:30,!:1,a:30 ×14 1417ms@len855）');
  assert.equal(sourceRisk('(?:a+\\Dx+){14}z'), 'risky', 'r44-5 R2-1 同族 a+\\Dx+（V8 a:11,x:10 ×14 168ms@len295）');
  assert.equal(sourceRisk('(?:\\S+\\W\\s+){14}z'), 'risky', 'r44-6 R2-1 同族 \\S+\\W\\s+（V8 a:10,!:1,\\s:10 ×14 186ms@len295）');
  assert.equal(sourceRisk('(?:x+\\wb+){14}z'), 'risky', 'r44-7 R2-1 同族 b∈\\w（V8 x:30,b:30 ×14 1075ms@len841）');
  assert.equal(sourceRisk('(?:x+\\wx+){14}z'), 'risky', 'r44-8 R2-1 同字符两叶 + 中缀 \\w（V8 x:30,a:1,x:30 ×14 >20s alarm）');
  assert.equal(sourceRisk('(?:\\S+\\w\\D+){14}z'), 'risky', 'r44-9 R2-1 同族 \\S+\\w\\D+（\\w 并交 \\S \\D）');
  assert.equal(sourceRisk('(?:\\w+xy){4}z'), null, 'r44-10 R2-1 新判据对照：\\w+ 后裸 x 的另一侧 y 互斥 → 钉住（V8 a:400 x y ×4 5.9ms@len1609；r42 旧判据看叶侧误 risky / base null）');
  assert.equal(sourceRisk('(?:x+\\wa){4}z'), 'risky', 'r44-11 R2-1 对照：裸 \\w 另一侧 a∈\\w 仍相交 → 不钉住（base risky）');
  assert.equal(sourceRisk('(?:x+yx+){3}z'), 'risky', 'r44-12 R2-2 环回 bit2 乘 cnt（base risky→r43 null；V8 x:100,y:1,x:100 ×3 7734ms@len604）');
  assert.equal(sourceRisk('(?:x+yx+){1,3}z'), 'risky', 'r44-13 R2-2 同族 {1,3}（V8 23563ms@len604）');
  assert.equal(sourceRisk('(?:x+yx+){0,3}z'), 'risky', 'r44-14 R2-2 同族 {0,3}（V8 19770ms@len604）');
  assert.equal(sourceRisk('(?:x+yx+){2,3}z'), 'risky', 'r44-15 R2-2 同族 {2,3}（V8 7522ms@len604）');
  assert.equal(sourceRisk('(?:x+ax+){3}z'), 'risky', 'r44-16 R2-2 同族 a 分隔（V8 10504ms@len604）');
  assert.equal(sourceRisk('(?:\\w+\\W\\w+){3}z'), 'risky', 'r44-17 R2-2 同族 \\W 分隔（V8 a:100,!:1,a:100 ×3 29255ms）');
  assert.equal(sourceRisk('(?:x+\\dx+){3}z'), 'risky', 'r44-18 R2-2 同族 \\d 分隔（V8 9816ms）');
  assert.equal(sourceRisk('(?:x+\\.x+){3}z'), 'risky', 'r44-19 R2-2 同族 \\. 分隔（V8 10948ms）');
  assert.equal(sourceRisk('(?:x+[^x]x+){3}z'), 'risky', 'r44-20 R2-2 同族 否定类分隔（V8 8573ms）');
  assert.equal(sourceRisk('(?:x+yx+){1}z'), null, 'r44-21 R2-2 对照：{1} 单份无环回（n≥2 才乘 cnt）');
  assert.equal(sourceRisk('(?:x+yx+){0,1}z'), null, 'r44-22 R2-2 对照：{0,1} 上界 1 无环回');
  assert.equal(sourceRisk('(?:x+y+ax+y+x+){1}z'), null, 'r44-23 R2-2 对照：n=1 不乘 cnt（leafNum=5，防 n=1 误抬；base risky）');
  assert.equal(sourceRisk('(?:x+y+ax+y+x+){2}z'), 'risky', 'r44-24 R2-2 对照：n=2 乘 cnt（nm=10；V8 x:100,y:30,a,x,y:30,x:100 ×2 38ms@len525）');
  assert.equal(sourceRisk('(?:\\w+yx{1,2}){7}z'), 'risky', 'r44-25 R2-2 lw=2 + bit2 + 无 bit4 也乘 cnt（nm=14；V8 a:800 y xx ×7 2156ms@len5622；base risky）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?:x+a)){7}z'), 'risky', 'r44-26 R2-3 子组 bit4 不泄漏（r43 head 误 null；V8 x:60,a:1 ×7 903ms@len428）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?:x+a)){4}z'), null, 'r44-27 R2-3 对照：n=4 nm=12<14 阈（base/head 同 null）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?:x+a)){14}z'), 'risky', 'r44-28 R2-3 对照：n=14 lw=2 阈兜住（base/head 同 risky）');
  assert.equal(sourceRisk('(?:(?:x+x)){4}z'), 'risky', 'r44-29 R2-3 组透传 bit1（若只透传 8 则 null；V8 x:30 ×4 4432ms@len121 · x:50 ×4 >20s alarm；base null / r42 head risky）');
  assert.equal(sourceRisk('(?:x+(?:y+x+)){4}z'), 'risky', 'r44-30 R2-3 父体 bit1：组域 yx 与 x+ 相交且组含可变叶（V8 x:30 y x:30 ×4 6461ms@len245）');
  // r45：封 R1 r43b A-1（可空/可选/不相交可变尾原子骗过钉住 19 条 + 空分支组 1 条）+ A-2（负向环视当钉住域 3 条）+ A-3 域表（补集含控制符/非 ASCII·\s 全空白·classSet 控制符；9 条）+ A-4 i 旗 ASCII 大小写折叠（3 条）+ 3 条对照；既有 442 锚全保持
  assert.equal(sourceRisk('(?:x+xa*){4}z'), 'risky', 'r45-1 A-1 可空尾 a* 不作 pin（V8 x:100 3113ms · N=150 >15s）');
  assert.equal(sourceRisk('(?:x+xa{0,}){4}z'), 'risky', 'r45-2 A-1 同族 {0,}（V8 2911ms@100）');
  assert.equal(sourceRisk('(?:a*x+x){4}z'), 'risky', 'r45-3 A-1 同族 前导 a*（V8 2567ms@100）');
  assert.equal(sourceRisk('(?:x+x(?:a*)){4}z'), 'risky', 'r45-4 A-1 同族 分组可空（V8 2667ms@100）');
  assert.equal(sourceRisk('(?:x+(?:x)a*){4}z'), 'risky', 'r45-5 A-1 同族 必现组 + 可空尾（V8 3094ms@100）');
  assert.equal(sourceRisk('(?:x+x\\s*){4}z'), 'risky', 'r45-6 A-1 同族 \\s*（V8 3530ms@100）');
  assert.equal(sourceRisk('(?:x+x[^x]*){4}z'), 'risky', 'r45-7 A-1 同族 [^x]*（V8 3043ms@100）');
  assert.equal(sourceRisk('(?:x+x[y]*){4}z'), 'risky', 'r45-8 A-1 同族 [y]*（V8 3739ms@100）');
  assert.equal(sourceRisk('(?:x+(?:y)?){4}z'), 'risky', 'r45-9 A-1 可选组 (?:y)?（V8 2674ms@100 · 19583ms@150）');
  assert.equal(sourceRisk('(?:x+(?:y){0,1}){4}z'), 'risky', 'r45-10 A-1 同族 {0,1}（V8 2761ms@100）');
  assert.equal(sourceRisk('(?:x+(?:y){0,2}){4}z'), 'risky', 'r45-11 A-1 同族 {0,2}（V8 2710ms@100）');
  assert.equal(sourceRisk('(?:x+(?:y){0,}){4}z'), 'risky', 'r45-12 A-1 同族 {0,}（V8 4505ms@100）');
  assert.equal(sourceRisk('(?:x+(?:y)*){4}z'), 'risky', 'r45-13 A-1 同族 (?:y)*（V8 3516ms@100）');
  assert.equal(sourceRisk('(?:x+x(?:y){0,1}){4}z'), 'risky', 'r45-14 A-1 同族 x(?:y){0,1}（V8 1877ms@100）');
  assert.equal(sourceRisk('(?:x+(?:y)?){10}z'), 'risky', 'r45-15 A-1 高重复 {10}（V8 >30s alarm@100）');
  assert.equal(sourceRisk('(?:x+(?:y)?|q){4}z'), 'risky', 'r45-16 A-1 分支体（V8 2557ms@100）');
  assert.equal(sourceRisk('(?:x+xa*|y){4}z'), 'risky', 'r45-17 A-1 分支体 2（V8 3557ms@100）');
  assert.equal(sourceRisk('(?:x+xb*|c){4}z'), 'risky', 'r45-18 A-1 分支体 3（V8 3079ms@100）');
  assert.equal(sourceRisk('(?:x+xb*|cd){4}z'), 'risky', 'r45-19 A-1 分支体 4（V8 3381ms@100）');
  assert.equal(sourceRisk('(?:x+x(?:a|)){4}z'), 'risky', 'r45-20 A-1 同族 空分支组（V8 1861ms@100）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?!q)){13}z'), 'risky', 'r45-21 A-2 负向环视置 * 不作 pin（V8 >30s alarm@100）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?!q)){7}z'), 'risky', 'r45-22 A-2 同族 {7}（V8 78ms@100 · 151ms@200）');
  assert.equal(sourceRisk('(?:x+x(?!a)){4}z'), 'risky', 'r45-23 A-2 同族 负向前瞻（V8 2889ms@100）');
  assert.equal(sourceRisk('(?:\\D+\\n){4}z'), 'risky', 'r45-24 A-3 补集含控制符（V8 2072ms@100 · N=150 25655ms）');
  assert.equal(sourceRisk('(?:\\W+\\n){4}z'), 'risky', 'r45-25 A-3 同族 \\W 补集（V8 2255ms@100）');
  assert.equal(sourceRisk('(?:\\S+é){4}z'), 'risky', 'r45-26 A-3 \\S 补集含非 ASCII 代表 é（V8 2147ms@100）');
  assert.equal(sourceRisk('(?:[^x]+\\n){4}z'), 'risky', 'r45-27 A-3 否定类补集（V8 1488ms@100）');
  assert.equal(sourceRisk('(?:[\\n]+\\n){4}z'), 'risky', 'r45-28 A-3 classSet \\n 按控制码（V8 1930ms@100 · N=150 19705ms）');
  assert.equal(sourceRisk('(?:[^\\n]+n){4}z'), 'risky', 'r45-29 A-3 否定类 \\n 控制码（V8 1813ms@100 · N=150 19665ms）');
  assert.equal(sourceRisk('(?:\\s+\\u00a0){4}z'), 'risky', 'r45-30 A-3 \\s 用 JS 全空白集 NBSP（V8 1696ms@100 · N=150 28721ms）');
  assert.equal(sourceRisk('(?:\\D+\\t){4}z'), 'risky', 'r45-31 A-3 控制符 \\t（V8 1989ms@100）');
  assert.equal(sourceRisk('(?:[^a]+\\t){4}z'), 'risky', 'r45-32 A-3 同族 否定类（V8 2163ms@100）');
  assert.equal(sourceRisk('(?:x+X){4}z'), 'risky', 'r45-33 A-4 i 旗 ASCII 折叠（V8 2226ms@100）');
  assert.equal(sourceRisk('(?:[A-Z]+a){4}z'), 'risky', 'r45-34 A-4 同族 类范围（V8 2093ms@100）');
  assert.equal(sourceRisk('(?:[a-z]+B){4}z'), 'risky', 'r45-35 A-4 同族 小写类 vs 大写裸字（V8 1873ms@100）');
  assert.equal(sourceRisk('(?:x+x?y){4}z'), null, 'r45-36 对照：? 原子不作可变叶、y 必现钉住（V8 0ms；R1 r43b 正确放松保持）');
  assert.equal(sourceRisk('(?:x{1,2}x{1,2}(?=q)){13}z'), null, 'r45-37 对照：正向环视可作域（V8 0ms；R1 r43b 正确放松保持）');
  assert.equal(sourceRisk('(?:x{1,2}a*x?){4}z'), null, 'r45-38 对照：可空叶域不相交不抬闸（V8 1ms）');
  // r47：封 S2 r46 C-1/C-2/C-3（补集/控制码/可空变量回归）+ D-1 主次因（组 bit2 透传、负向环视）+ B-X（外层多包一层括号）；既有 480 锚保持
  assert.equal(sourceRisk('(?:.+A[^a]){7}z'), 'risky', 'r47-1 C-1 补集域交叉（V8 Ax×40 1381ms · ×60 >7s alarm）');
  assert.equal(sourceRisk('(?:A[^a][^x]*){7}z'), 'risky', 'r47-2 C-1 同族 补集交错（V8 A!×60 >7s alarm）');
  assert.equal(sourceRisk('(?:\\w+[^a]){7}z'), 'risky', 'r47-3 C-1 同族 \\w+ 与补集（V8 b!×60 >7s alarm）');
  assert.equal(sourceRisk('(?:\\w[^x]*[\\n]){7}z'), 'risky', 'r47-4 C-2 控制码补集（V8 a\\n×30 338ms · ×60 >7s alarm）');
  assert.equal(sourceRisk('(?:[^a]+[\\n]\\w){7}z'), 'risky', 'r47-5 C-2 同族 控制码夹心（V8 b\\n×40 1678ms）');
  assert.equal(sourceRisk('(?:(?:a?)(?:y)?a{0,2}){7}z'), 'risky', 'r47-6 C-3 两个 min0 变量原子相交（V8 a×40 243ms · ×60 437ms）');
  assert.equal(sourceRisk('(?:\\u00a0[^x]*(?:a?)){7}z'), 'risky', 'r47-7 C-3 同族 通配 + 可选组（V8 NBSP a×40 >7s alarm）');
  assert.equal(sourceRisk('(?:(?:a?)(?:a?)(?:a{0,2})(?:y)?){7}z'), 'risky', 'r47-8 C-3 同族 三 min0 相交（V8 a×25 >7s alarm）');
  assert.equal(sourceRisk('(?:a?(?!q)a{0,2}){7}z'), 'risky', 'r47-9 C-3 同族 负向环视透明（V8 a×60 549ms）');
  assert.equal(sourceRisk('(?:x{1,2}x?(?!q)){7}z'), 'risky', 'r47-10 C-3 同族 min1 × min0 相交（V8 x×60 32ms · ×100 62ms 线性保守）');
  assert.equal(sourceRisk('(?:BB(?:x*)){4}z'), null, 'r47-11 D-1 主因 组 bit2 不再透传（V8 0ms）');
  assert.equal(sourceRisk('(?:A(?:a*)\\n){4}z'), null, 'r47-12 D-1 同族 体内星号组不作外层 bit2（V8 0ms）');
  assert.equal(sourceRisk('(?:(?:x*)X\\d){7}z'), null, 'r47-13 D-1 同族 体内组可空不再抬闸（V8 0ms）');
  assert.equal(sourceRisk('(?:\\u00a0(?:a*)[^a]+){4}z'), 'risky', 'r47-14 D-1 e10 新漏慢形 组原子 ub 计体内无界（V8 NBSP×60 91ms · ×100 1192ms · ×140 7677ms）');
  assert.equal(sourceRisk('(?:(?!q)(?:a*)x){4}z'), null, 'r47-15 D-1 次因 负向环视不作 pin/不相交（V8 0ms）');
  assert.equal(sourceRisk('(?:(?!q)(?!q)(?<=q)(?:x*)){4}z'), null, 'r47-16 D-1 同族 负向环视透明、正向环视按内容域（V8 0ms）');
  assert.equal(sourceRisk('(?:(?!q)(?:a*)(?<!q)x{1,2}){7}z'), null, 'r47-17 D-1 同族 负向后顾不作 pin（V8 0ms）');
  assert.equal(sourceRisk('(?:a+(?!q)){4}z'), 'risky', 'r47-18 D-1 对照 负向环视零宽自环仍 risky（V8 a×60 193ms · ×80 861ms）');
  assert.equal(sourceRisk('(?:(?:x+x){4})z'), 'risky', 'r47-19 B-X 外层多包一层括号（V8 x×60 133ms · ×100 1828ms）');
  assert.equal(sourceRisk('(?:(?:x+xa*){4})z'), 'risky', 'r47-20 B-X 同族 体内可空尾（V8 x×100 2543ms）');
  assert.equal(sourceRisk('((?:x+x){4})z'), 'risky', 'r47-21 B-X 同族 捕获组包裹（V8 x×100 1390ms）');
  assert.equal(sourceRisk('(?:(?:x{1,2}x{1,2}(?!q)){7})z'), 'risky', 'r47-22 B-X 同族 A-2 包裹（V8 x×60 27ms · ×100 66ms 保守）');
  assert.equal(sourceRisk('(?:.+a(?:x)){4}z'), null, 'r47-23 精度 单字面邻居不按类宽判 pin（V8 ax×40 30ms）');
  assert.equal(sourceRisk('(?:\\s\\s+\\d+){7}z'), null, 'r47-24 精度 两变量域不相交不按覆盖互判（V8 0ms）');
  assert.equal(sourceRisk('(?:xx[^x]*){4}z'), null, 'r47-25 精度 补集保持 /i 折叠排除（不引入 e8 误拒；V8 0ms）');
  assert.equal(sourceRisk('(?:A\\w+X[^x]*){7}z'), 'risky', 'r47-26 C-1 同族 双变量+补集（V8 AaX×30 >7s alarm）');
  assert.equal(sourceRisk('(?:(?<=q)(?!q)a[^x]+){7}z'), 'risky', 'r47-27 C-1/D 同族 正向环视+负向透明（V8 qa×40 4441ms）');
  assert.equal(sourceRisk('(?:a{1,2}(?:a?)(?:y)?){7}z'), 'risky', 'r47-28 C-3 同族 可选中间原子透明（V8 a×60 21ms · ×160 64ms 线性保守）');
});
