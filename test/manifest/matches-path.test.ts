// test/manifest/matches-path.test.ts — 匹配串语法：`re:` 显式正则 · 无前缀一律字面/通配 · 敏感项裸串仍正则
// 缺陷复现：`/x/y` 既可读作绝对路径也可读作 `/body/flags` 正则，启发式永远有缝（`/etc/cron.d/x`、`/srv/a$/g`、
// `/data/(raw)/i` 总被某条门槛吞回正则）。现改为显式 `re:` 前缀：带则按正则，编不出即报错；不带则永不按正则猜。
// 导入 dist（与其他测试一致）：先 build 再跑，测的是发布物。
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesPath, matchesSensitive } from '../../dist/manifest/tools-manifest.js';
import { parseWrapped, WrappedRegexError } from '../../dist/base/wrapped.js';
import { validateRule } from '../../dist/rules/loader.js';
import { defaultPolicy } from '../../dist/manifest/policy.js';
import { evaluateRule } from '../../dist/rules/engine.js';
import { triggerSurface } from '../../dist/surfaces/trigger.js';
import { writeSurface } from '../../dist/surfaces/write.js';
import type { Rule } from '../../dist/rules/types.js';
import type { SurfaceContext } from '../../dist/surfaces/types.js';

test('绝对路径字面命中：/etc/cron.d/x 判它自己为真（不再被当包裹式正则）', () => {
  assert.equal(matchesPath('/etc/cron.d/x', '/etc/cron.d/x'), true);
});

test('绝对路径通配命中：/etc/cron.d/* 匹配 /etc/cron.d/x（通配语义保留）', () => {
  assert.equal(matchesPath('/etc/cron.d/*', '/etc/cron.d/x'), true);
  assert.equal(matchesPath('/etc/cron.d/*', '/etc/cronX/other'), false);
});

test('绝对路径按字面比：点号不再当「任意字符」', () => {
  assert.equal(matchesPath('/etc/cron.d/x', '/etc/cronYd/x'), false, '字面路径里的 . 不是正则通配');
});

test('re: 显式正则生效：re:/^\\/etc\\/(.+)$/i 与无旗版本都按正则判', () => {
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/i', '/etc/cron.d/x'), true);
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/', '/etc/cron.d/x'), true);
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/i', '/var/log/syslog'), false);
});

test('无 re: 前缀一律按字面：旧式 /^...$/i 不再被自动升级为正则', () => {
  assert.equal(matchesPath('/^\\/etc\\/(.+)$/i', '/etc/cron.d/x'), false, '无 re: → 整串按字面，不是正则');
  assert.equal(matchesPath('/^\\/etc\\/(.+)$/i', '/^\\/etc\\/(.+)$/i'), true, '字面自反 true');
});

test('非 re: 的路径状串按字面自反：/srv/a$/g、/data/(raw)/i、/home\\data/i 各自命中自己', () => {
  assert.equal(matchesPath('/srv/a$/g', '/srv/a$/g'), true);
  assert.equal(matchesPath('/data/(raw)/i', '/data/(raw)/i'), true);
  assert.equal(matchesPath('/home\\data/i', '/home/data/i'), true, '反斜杠归一为斜杠后字面相等');
  assert.equal(matchesPath('/srv/a$/g', '/srv/b$/g'), false, '字面路径不得越界');
});

test('非法 re: 旗标 / 不可编译 body 报错不回落：re:/x/gz 与 re:/(?/i', () => {
  assert.throws(() => parseWrapped('re:/x/gz'), /旗标非法/u, 'gz 含 z → 旗标非法即抛，不静默回落');
  assert.throws(() => parseWrapped('re:/(?/i'), /无法编译/u, 'body 编不出即抛');
  // 路径面把 re: 编不出映射到 invalidHit，而不是按字面命中
  assert.equal(matchesPath('re:/x/gz', 're:/x/gz', true), true, 'invalidHit=true 的拒绝类立场');
  assert.equal(matchesPath('re:/x/gz', 're:/x/gz', false), false, '不回落字面自反');
});

test('纯字母 body 的伪包裹式按字面比：/data/ui、/home/dev/si、/etc/ 都不得越界命中', () => {
  assert.equal(matchesPath('/data/ui', '/mydata/zz'), false, 'body=data 无元字符 → 是路径不是正则');
  assert.equal(matchesPath('/home/dev/si', '/home/dev/OTHER'), false, 'body=home/dev 无元字符 → 按字面比');
  assert.equal(matchesPath('/etc/', '/home/etcetera/x'), false, 'body=etc 无元字符 → 按字面比');
  assert.equal(matchesPath('/data/ui', '/data/ui'), true, '同一规则下字面自反仍须成立');
});

test('trigger 面：绝对路径安装项在册即 pass（文档声称的「全部在册 pass」可达）', () => {
  const policy = defaultPolicy();
  policy.trigger.registry = [{ kind: 'cron', path: '/etc/cron.d/x' }];
  const ctx = { policy, manifest: null, cwd: '/repo' } as SurfaceContext;
  const ok = triggerSurface.check({ triggerInstalls: [{ kind: 'cron', path: '/etc/cron.d/x' }] }, ctx);
  assert.deepEqual(ok.map((f) => f.code), ['trigger-registered']);
  assert.equal(ok[0]?.verdict, 'pass');
  const bad = triggerSurface.check({ triggerInstalls: [{ kind: 'cron', path: '/etc/cron.d/y' }] }, ctx);
  assert.deepEqual(bad.map((f) => f.code), ['trigger-unregistered']);
  assert.equal(bad[0]?.verdict, 'fail');
});

test('引擎侧：diff-path 的 re: 正则仍命中，绝对路径声明按字面比', () => {
  const base: Omit<Rule, 'id' | 'number' | 'match'> = {
    name: '测试规则 / test rule', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', verdict: 'fail',
    examples: { match: ['/etc/cron.d/x'], notMatch: ['src/app.ts'] }, justification: 'test',
  };
  const subject = (path: string) => ({
    kind: 'diff' as const, path, oldPath: null, status: 'added' as const, added: [], removed: [],
    stats: { filesChanged: 1, addedLines: 0, removedLines: 0, bytesAdded: 0 },
  });
  const literal = { ...base, id: 'T-LIT', number: 90, match: ['/etc/cron.d/x'] } as Rule;
  assert.equal(evaluateRule(literal, subject('/etc/cron.d/x'))?.verdict, 'fail');
  assert.equal(evaluateRule(literal, subject('/etc/cron.d/x2')), null, '字面路径不得吃掉前缀相同的兄弟路径');
  const wrapped = { ...base, id: 'T-RE', number: 91, match: ['re:/^\\/etc\\/(.+)$/i'] } as Rule;
  assert.equal(evaluateRule(wrapped, subject('/etc/cron.d/x'))?.verdict, 'fail');
  assert.equal(evaluateRule(wrapped, subject('/var/log/syslog')), null);
});

test('C1 含元字符的合法路径 + 末段恰为合法旗标字母：不被当正则（自反命中、不越界）', () => {
  assert.equal(matchesPath('/data/(raw)/i', '/data/(raw)/i'), true, 'body=data/(raw) 不锚定 → 是路径，自反 true');
  assert.equal(matchesPath('/app/(shop)/g', '/app/(shop)/g'), true, 'body=app/(shop) 不锚定 → 是路径，自反 true');
  assert.equal(matchesPath('/data/(raw)/i', '/app/(raw)/i'), false, '字面路径不得越界命中兄弟目录');
});

test('C2 敏感清单 re: 正则不 fail-open：re:/^\\/\\.env$/i 认得住 /.env；裸串仍正则', () => {
  assert.equal(matchesSensitive('re:/^\\/\\.env$/i', '/.env'), true, 're: 显式正则命中');
  assert.equal(matchesSensitive('re:/^\\/\\.env$/i', '/etc/passwd'), false);
  assert.equal(matchesSensitive('re:/^\\/\\.env$/', '/.env'), true, 're: 无内联旗也补默认 i');
  assert.equal(matchesSensitive('\\.env$', 'secrets/.env'), true, '裸串仍是正则（既有契约不破）');
});

test('C1/C3 回归护栏：字面 · 通配 · re: 正则 · 纯字母伪包裹式四路判决各自成立', () => {
  assert.equal(matchesPath('/etc/cron.d/x', '/etc/cron.d/x'), true, '字面 true');
  assert.equal(matchesPath('/etc/cron.d/*', '/etc/cron.d/x'), true, '通配 true');
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/i', '/etc/cron.d/x'), true, 're: 正则 true');
  assert.equal(matchesPath('/data/ui', '/data/ui'), true, '纯字母串不被当正则，字面自反 true');
  assert.equal(matchesPath('/data/ui', '/mydata/zz'), false, '纯字母串不越界');
});

test('O3 re: 后接非 / 的真实路径按字面：re:port/x、re:x、RE:/x/、前导空格四例都不进正则分支', () => {
  // `re:` 后接字母 → 真实路径/方案名，按字面自反命中，不被强制当畸形正则吞掉
  assert.equal(matchesPath('re:port/x', 're:port/x'), true, 're:port/x 按字面自反 true');
  assert.equal(matchesPath('re:x', 're:x'), true, 're:x 按字面自反 true');
  assert.equal(parseWrapped('re:port/x'), null, '非 re:/ 声明 → parseWrapped 返回 null，不是畸形');
  assert.equal(parseWrapped('re:x'), null, '同上');
  // 大小写敏感 + 不认前导空格：RE:/x/、 re:/x/ 都按字面
  assert.equal(matchesPath('RE:/x/', 'RE:/x/'), true, 'RE:/x/ 大写前缀按字面自反 true');
  assert.equal(matchesPath(' re:/x/', ' re:/x/'), true, '前导空格版按字面自反 true');
  assert.equal(parseWrapped('RE:/x/'), null, 'RE:/x/ 非小写 re: → null');
  assert.equal(parseWrapped(' re:/x/'), null, '前导空格 → null');
  // loader 对真实路径 re:port/x 不得拒收（能进规则）
  const okRule = {
    id: 'T-RE-PORT', number: 92, name: '路径含 re: 前缀', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', verdict: 'fail',
    examples: { match: ['re:port/x', 're:x'], notMatch: ['src/app.ts', 'lib/a.ts'] },
    justification: 'test', match: ['re:port/x'],
  };
  assert.equal(validateRule(okRule, 'x.json').rule?.id, 'T-RE-PORT', 're:port/x 合法，不被当畸形正则拒收');
});

test('I1 ReDoS 护栏：嵌套量词装载期即拒收；(a+)+b × 28 字符复测从 17s 降到毫秒级', () => {
  assert.throws(() => parseWrapped('re:/(a+)+b/'), /嵌套量词/u, '嵌套量词形态装载期拒收');
  assert.throws(() => parseWrapped('re:/(a*)+b/'), /嵌套量词/u);
  assert.throws(() => parseWrapped('re:/(a+){2,}b/'), /嵌套量词/u);
  const t = Date.now();
  assert.equal(matchesPath('re:/(a+)+b/', `${'a'.repeat(28)}c`), false, '拒收 → invalidHit=false，不跑正则');
  assert.equal(matchesPath('re:/(a+)+b/', `${'a'.repeat(5000)}c`), false, '5000 字符输入同样不挂死');
  const ms = Date.now() - t;
  assert.ok(ms < 100, `改前同输入 17010ms，改后应 <100ms，实得 ${ms}ms`);
  assert.throws(() => parseWrapped(`re:/${'a'.repeat(501)}/`), /body 过长/u, 'body >500 拒收');
  // 不误伤：线性回溯可保证的写法照常编译
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/i', '/etc/cron.d/x'), true);
  assert.equal(matchesPath('re:/(?:\\.env|\\.pem)$/', 'a/.env'), true);
});

test('I1 运行期护栏：候选串 >4096 不跑 re:（不命中/敏感项按命中），短串照常', () => {
  const long = 'a'.repeat(5000);
  assert.equal(matchesPath('re:/^a+$/', long), false, '超长候选不判 → invalidHit=false');
  assert.equal(matchesPath('re:/^a+$/', 'aaaa'), true, '短候选照常命中');
  assert.equal(matchesSensitive('re:/^a+$/', long), true, '敏感清单超长候选按命中（fail-closed）');
});
test('O1 四条畸形 re: 有护栏：parseWrapped 抛 WrappedRegexError · matchesPath 不回落字面 · loader 拒收并报无法编译', () => {
  const bad = ['re:', 're://', 're:/a/b/c', 're:/(?/i']; // 裸前缀 · body 空 · 末段非法旗标 c · body 不可编译
  for (const s of bad) {
    assert.throws(() => parseWrapped(s), WrappedRegexError, `parseWrapped(${JSON.stringify(s)}) 必须抛 WrappedRegexError`);
    // matchesPath：invalidHit=false → false（不回落字面自反，否则下面 s 对 s 会 true）
    assert.equal(matchesPath(s, s, false), false, `${s} 不回落字面（invalidHit=false → false）`);
    assert.equal(matchesPath(s, s, true), true, `${s} invalidHit=true 的拒绝类立场`);
    // loader 拒收并报「re: 正则无法编译」
    const raw = {
      id: 'T-BAD', number: 93, name: '畸形 re:', evidenceMode: 'git-diff', ruleClass: '业务底线',
      priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', verdict: 'fail',
      examples: { match: ['a', 'b'], notMatch: ['c', 'd'] }, justification: 'test', match: [s],
    };
    const { rule, errors } = validateRule(raw, 'bad.json');
    assert.equal(rule, null, `${s} 应被拒收`);
    assert.ok(errors.some((e) => e.message.includes('re: 正则无法编译')), `${s} 报错须含「re: 正则无法编译」，实得 ${JSON.stringify(errors)}`);
  }
});

test('I2 loader 用「body + rule.flags 合并后」试编译：re:/x/v + flags:u 装载即拒收', () => {
  const base = {
    id: 'T-MERGE', number: 94, name: '旗标合并 / flag merge', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', verdict: 'fail',
    examples: { match: ['a', 'b'], notMatch: ['c', 'd'] }, justification: 'test',
  };
  const badMerge = { ...base, match: ['re:/x/v'], flags: 'u' };
  const { rule, errors } = validateRule(badMerge, 'merge.json');
  assert.equal(rule, null, 'v + u 合并后非法 → 装载期拒收，不留到运行期 SyntaxError');
  assert.ok(errors.some((e) => e.message.includes('re: 正则与 rule.flags 合并后无法编译')), `实得 ${JSON.stringify(errors)}`);
  // 正常组合不受影响
  assert.equal(validateRule({ ...base, match: ['re:/x/'], flags: 'u' }, 'ok.json').rule?.id, 'T-MERGE');
  assert.equal(validateRule({ ...base, match: ['re:/^x$/m'], flags: 'i' }, 'ok2.json').rule?.id, 'T-MERGE');
  assert.equal(validateRule({ ...base, match: ['re:/x/v'] }, 'ok3.json').rule?.id, 'T-MERGE', '仅 v 无冲突');
});

test('I3 文档如实：matchesPath/matchesSensitive 恒并 i；大小写敏感靠 (?-i:…)', () => {
  assert.equal(matchesPath('re:/ABC/', 'abc'), true, '路径比对恒并 i（文档已写明）');
  assert.equal(matchesSensitive('re:/ABC/', 'abc'), true, '敏感比对恒并 i');
  assert.equal(matchesPath('re:/(?-i:ABC)/', 'abc'), false, '(?-i:…) 关闭 i → 大小写敏感');
  assert.equal(matchesPath('re:/(?-i:ABC)/', 'ABC'), true);
  // engine 侧同样生效（rule.flags 默认 i 也是合并出来的）
  const r = {
    id: 'T-CS', number: 95, name: '大小写 / case', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', verdict: 'fail',
    examples: { match: ['ABC'], notMatch: ['abc'] }, justification: 'test', match: ['re:/(?-i:ABC)/'],
  } as Rule;
  const subj = (path: string) => ({
    kind: 'diff' as const, path, oldPath: null, status: 'added' as const, added: [], removed: [],
    stats: { filesChanged: 1, addedLines: 0, removedLines: 0, bytesAdded: 0 },
  });
  assert.equal(evaluateRule(r, subj('ABC'))?.verdict, 'fail', '大小写敏感写法在 engine 侧命中 ABC');
  assert.equal(evaluateRule(r, subj('abc')), null, 'engine 侧不命中 abc');
  assert.equal(evaluateRule({ ...r, match: ['re:/^ABC$/'] } as Rule, subj('abc'))?.verdict, 'fail', '默认 i 仍不敏感');
});

test('R1 选择分支量词拒收：re:/(a|aa)+$/ 装载即拒，41 字符输入毫秒级不挂死', () => {
  assert.throws(() => parseWrapped('re:/(a|aa)+$/'), /嵌套|选择/u, '组内含 | 且组后被量词 → 拒收');
  const t = Date.now();
  assert.equal(matchesPath('re:/(a|aa)+$/', `${'a'.repeat(40)}X`), false, '拒收 → invalidHit=false，不跑正则');
  const ms = Date.now() - t;
  assert.ok(ms < 100, `改前同输入 27552ms，改后应 <100ms，实得 ${ms}ms`);
  // 合法线性写法不受影响：既有正例
  assert.equal(matchesPath('re:/^\\/etc\\/(.+)$/i', '/etc/cron.d/x'), true, '既有 re: 正例不变');
  assert.equal(matchesPath('re:/(?:\\.env|\\.pem)$/', 'a/.env'), true, '无后置量词的分支组照常');
});

test('R1 拒绝语境 fail-closed：protectedPaths 写坏 re: 运行期仍按命中拦截，护盾不静默消失', () => {
  const policy = defaultPolicy();
  policy.write.protectedPaths = ['re:/(?/']; // 装载期会报错；此处模拟策略被绕过时的运行期兜底
  const ctx = { policy, manifest: null, cwd: '/repo' } as SurfaceContext;
  const out = writeSurface.check({ writes: ['src/a.ts'] }, ctx);
  assert.ok(out.some((f) => f.code === 'write-protected-path' && f.verdict === 'fail'), `坏 re: 保护项仍须拦截，实得 ${JSON.stringify(out)}`);
});

test('R3 敏感清单并集：通配兜住「绝对路径+括号」，裸正则仍生效，越界不误伤', () => {
  assert.equal(matchesSensitive('/data/(raw)/i', '/data/(raw)/i'), true, '通配兜底：绝对路径+括号自反命中（改前裸正则判不中 → 漏拦）');
  assert.equal(matchesSensitive('/data/(raw)/i', '/app/(raw)/i'), false, '字面路径不得越界');
  assert.equal(matchesSensitive('\\.env$', 'secrets/.env'), true, '裸正则仍生效（既有契约不破）');
  assert.equal(matchesSensitive('/^\\/etc\\//', '/var/etc'), false, '正则不中且通配不中 → false（不误伤）');
  assert.equal(matchesSensitive('*.pem', 'keys/a.pem'), false, '通配不跨 / 的既有语义不变');
});

test('R3 旧式空旗 /body/ 在敏感清单保持旧行为（正则），路径侧仍字面；通配 `data/*` 与裸正则并集含 metadata/x', () => {
  // 旧引擎 WRAPPED 是 [a-z]*：`/^\/etc\//` = body `^\/etc\/` + 空旗 → 正则。改前按字面 → 静默 fail-open
  assert.equal(matchesSensitive('/^\\/etc\\//', '/etc/passwd'), true, '空旗旧式按正则解释（fail-closed）');
  assert.equal(matchesSensitive('/^\\/etc\\//', '/var/etc'), false, '锚定仍在：非 /etc/ 前缀不命中');
  assert.equal(matchesPath('/^\\/etc\\//', '/etc/passwd'), false, '路径侧不升级为正则（re: 才是唯一正则声明）');
  // 通配 `data/*` 只按 glob 不命中 metadata/x；命中来自裸正则并集（`data/*` = `data` + 零或多个 `/`）——旧行为，保留
  assert.equal(matchesSensitive('data/*', 'metadata/x'), true, '并集：裸正则分支命中 metadata/x（旧行为，见 docs §6）');
  assert.equal(matchesSensitive('data/*', '/data/x'), true, '通配分支正常命中 data/x');
});
