// test/rules/loader.test.ts — 装载、schema 校验、坏规则隔离、全量样例自检
// 导入 dist：Node 24 不做 `.js` → `.ts` 说明符回退，npm test 先 build 故 dist 必在（段 3 施工口径）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { loadRulesFromDir, selfCheck, validateRule } from '../../dist/rules/loader.js';
import { evaluateRule } from '../../dist/rules/engine.js';
import type { Rule } from '../../dist/rules/types.js';
import { matchesPath } from '../../dist/manifest/tools-manifest.js';

const RULES_DIR = fileURLToPath(new URL('../../data/rules', import.meta.url));
const EXPECTED = ['A1', 'A2', 'A4', 'A9', 'A10', 'A11', 'A16', 'A17', 'A20', 'A21', 'A22', 'A23', 'A24', 'EGRESS', 'APPROVAL', 'SHELL', 'RATE'];

/** 临时规则目录：测试结束自动删，不往系统临时根漏目录 / temp rules dir removed after the test */
function rulesDir(t: TestContext, tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `seal-rules-${tag}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('内置规则库：17 条、零错误、id 与 number 全册唯一', () => {
  const { rules, errors } = loadRulesFromDir(RULES_DIR);
  assert.deepEqual(errors, []);
  assert.equal(rules.length, 17);
  assert.deepEqual(rules.map((r) => r.id).sort(), [...EXPECTED].sort());
  assert.deepEqual(rules.map((r) => r.number).sort((a, b) => a - b), Array.from({ length: 17 }, (_, i) => i + 1));
});

test('全量样例自检：match 必命中、notMatch 必不命中、失败数为 0', () => {
  const { rules } = loadRulesFromDir(RULES_DIR);
  const { rows, failed } = selfCheck(rules);
  assert.equal(failed, 0, JSON.stringify(rows.filter((r) => !r.ok)));
  assert.ok(rows.length >= rules.length * 4, `样例行数 ${rows.length} 应 ≥ 规则数×4`);
});

test('schema 校验：缺样例 / 未知 target / 缺 threshold 均报错', () => {
  const base = { id: 'X1', number: 90, name: 'X 测试 / test', evidenceMode: 'git-diff', ruleClass: '业务底线', priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['.env*'], verdict: 'fail', justification: 'x', examples: { match: ['a', 'b'], notMatch: ['c', 'd'] } };

  const noExamples = validateRule({ ...base, examples: { match: ['only-one'], notMatch: [] } }, 'x.json');
  assert.equal(noExamples.rule, null);
  assert.ok(noExamples.errors.some((e) => e.field === 'examples.match'));
  assert.ok(noExamples.errors.some((e) => e.field === 'examples.notMatch'));

  const badTarget = validateRule({ ...base, target: 'nowhere' }, 'x.json');
  assert.equal(badTarget.rule, null);
  assert.ok(badTarget.errors.some((e) => e.field === 'target'));

  const noThreshold = validateRule({ ...base, ruleType: 'count-threshold', target: 'diff-stats' }, 'x.json');
  assert.equal(noThreshold.rule, null);
  assert.ok(noThreshold.errors.some((e) => e.field === 'threshold'));

  const strayThreshold = validateRule({ ...base, threshold: { metric: 'x', op: '>', value: 1 } }, 'x.json');
  assert.equal(strayThreshold.rule, null);

  const badRegex = validateRule({ ...base, ruleType: 'content-pattern', target: 'added-content', match: ['(unclosed'] }, 'x.json');
  assert.equal(badRegex.rule, null);

  assert.equal(validateRule(base, 'x.json').rule?.id, 'X1');
});

test('目录装载：坏 JSON 与重复 id 进 errors，其余规则照常装载（一条坏规则不毁全库）', (t) => {
  const dir = rulesDir(t, 'mix');
  const good = { id: 'G1', number: 91, name: 'G 好 / good', evidenceMode: 'git-diff', ruleClass: '业务底线', priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['.env*'], verdict: 'fail', justification: 'x', examples: { match: ['.env', '.env.local'], notMatch: ['a.ts', 'b.md'] } };
  writeFileSync(join(dir, 'g1.json'), JSON.stringify(good));
  writeFileSync(join(dir, 'g2.json'), JSON.stringify({ ...good }));
  writeFileSync(join(dir, 'broken.json'), '{ not json');

  const { rules, errors } = loadRulesFromDir(dir);
  assert.equal(rules.length, 1);
  assert.ok(errors.some((e) => e.file === 'broken.json'));
  assert.ok(errors.some((e) => e.field === 'id' && /重复/.test(e.message)));
});

test('绝对路径字面规则可装载：/etc/cron.d/x 按字面命中，不吃前缀相同的兄弟路径', (t) => {
  const dir = rulesDir(t, 'abs');
  const abs = {
    id: 'ABS1', number: 92, name: '绝对路径 / absolute path', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['/etc/cron.d/x'], verdict: 'fail',
    justification: 'x', examples: { match: ['/etc/cron.d/x', '/etc/cron.d/y'], notMatch: ['/etc/cronYd/x', 'src/a.ts'] },
  };
  writeFileSync(join(dir, 'abs.json'), JSON.stringify(abs));

  // 改前：形态判定把它读成 body=etc/cron.d、flags=x → 编译失败 → 「匹配串无法编译为通配/正则」拒收
  const { rules, errors } = loadRulesFromDir(dir);
  assert.deepEqual(errors, []);
  assert.equal(rules.length, 1);
  const r = rules[0];
  assert.ok(r);
  const diff = (path: string) => ({
    kind: 'diff' as const, path, oldPath: null, status: 'added' as const, added: [], removed: [],
    stats: { filesChanged: 1, addedLines: 0, removedLines: 0, bytesAdded: 0 },
  });
  assert.equal(evaluateRule(r, diff('/etc/cron.d/x'))?.verdict, 'fail');
  assert.equal(evaluateRule(r, diff('/etc/cronYd/x')), null, '字面路径里的 . 不是正则通配');
});

test('re: 正则编不出仍拒收：re:/^\\/etc\\/(.+)$/x 报「re: 正则无法编译」', (t) => {
  const dir = rulesDir(t, 'badre');
  const bad = {
    id: 'RE1', number: 93, name: '坏旗标 / bad flag', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['re:/^\\/etc\\/(.+)$/x'], verdict: 'fail',
    justification: 'x', examples: { match: ['/etc/a', '/etc/b'], notMatch: ['src/a.ts', 'src/b.ts'] },
  };
  writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));

  const { rules, errors } = loadRulesFromDir(dir);
  assert.equal(rules.length, 0, 'x 不在 dgimsuvy 白名单 → re: 声明了正则却写错，拒收');
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.field, 'match');
  assert.match(errors[0]?.message ?? '', /re: 正则无法编译/u);
});

test('非 re: 的路径状串一律放行：/^\\/etc\\/(.+)$/x 与 /data/(raw)/x 都不按正则拒收', (t) => {
  const dir = rulesDir(t, 'literal');
  const lit = {
    id: 'LIT1', number: 95, name: '字面 / literal', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['/^\\/etc\\/(.+)$/x', '/data/(raw)/x'], verdict: 'fail',
    justification: 'x', examples: { match: ['/data/(raw)/x', '/^\\/etc\\/(.+)$/x'], notMatch: ['/data/raw/x', 'src/a.ts'] },
  };
  writeFileSync(join(dir, 'lit.json'), JSON.stringify(lit));
  const { rules, errors } = loadRulesFromDir(dir);
  assert.deepEqual(errors, [], '无 re: → 按字面/通配，装载期不按正则拒收');
  assert.equal(rules.length, 1);
});

test('不可读目录：错误可查而不是抛异常', () => {
  const { rules, errors } = loadRulesFromDir(join(tmpdir(), 'seal-definitely-missing-dir'));
  assert.equal(rules.length, 0);
  assert.equal(errors.length, 1);
});

test('C3 含元字符但不锚定的路径可装载：/data/(raw)/x 与 matchesPath 判决一致（loader 不再误拒）', (t) => {
  const dir = rulesDir(t, 'paren');
  const paren = {
    id: 'PAREN1', number: 94, name: '括号目录 / paren dir', evidenceMode: 'git-diff', ruleClass: '业务底线',
    priority: 'critical', ruleType: 'path-pattern', target: 'diff-path', match: ['/data/(raw)/x'], verdict: 'fail',
    justification: 'x', examples: { match: ['/data/(raw)/x', '/data/(raw)/y'], notMatch: ['/data/raw/x', 'src/a.ts'] },
  };
  writeFileSync(join(dir, 'paren.json'), JSON.stringify(paren));

  // 无 re: 前缀 → 按字面/通配，装载期不该把括号当正则分组去判
  const { rules, errors } = loadRulesFromDir(dir);
  assert.deepEqual(errors, [], '无 re: → 视作路径，装载期不该报错');
  assert.equal(rules.length, 1);
  const r = rules[0];
  assert.ok(r);
  assert.equal(matchesPath('/data/(raw)/x', '/data/(raw)/x'), true, 'loader 与 matcher 共用判定：自反成立');
  const diff = (path: string) => ({
    kind: 'diff' as const, path, oldPath: null, status: 'added' as const, added: [], removed: [],
    stats: { filesChanged: 1, addedLines: 0, removedLines: 0, bytesAdded: 0 },
  });
  assert.equal(evaluateRule(r, diff('/data/(raw)/x'))?.verdict, 'fail');
  assert.equal(evaluateRule(r, diff('/data/raw/x')), null, '括号按字面，不是正则分组');
});

test('B3 阻断5：RISKY_BODY 覆盖 {n,} 嵌套与被量词修饰的反向引用；未量词化的反向引用照常放行', () => {
  const base = { id: 'RISK2', number: 98, name: '回溯 / redos', evidenceMode: 'git-diff', ruleClass: '工程规范', priority: 'warning', ruleType: 'content-pattern', target: 'added-content', verdict: 'fail', justification: 'x', examples: { match: ['abc', 'xbc'], notMatch: ['zzz', 'yyy'] } };
  for (const bad of ['(a{2,}){2,}$', '(\\w+)\\1+$', '(a{2,})+', '(a?)+']) {
    const got = validateRule({ ...base, match: [bad] }, 'risk.json');
    assert.equal(got.rule, null, `${bad} 必须装载拒收`);
  }
  // A11 用 `(\w+)` + 未量词化的 `\1` 认递归调用：线性可判，不得误拒
  for (const ok of ['(\\w+)\\1', '(\\d{1,3}\\.){3}\\d{1,3}', 'credentials(\\.\\w+)?$', '^.env$']) {
    assert.equal(validateRule({ ...base, match: [ok] }, 'ok.json').rule?.id, 'RISK2', `${ok} 线性写法可装载`);
  }
});

test('B3 阻断2：threshold.metric 未知（target=diff-stats）装载期报错，不得静默 null', () => {
  const base = { id: 'TH1', number: 89, name: '阈值 / threshold', evidenceMode: 'git-diff', ruleClass: '工程规范', priority: 'warning', ruleType: 'count-threshold', target: 'diff-stats', match: ['x'], verdict: 'fail', justification: 'x', examples: { match: ['filesChanged=31', 'filesChanged=99'], notMatch: ['filesChanged=1', 'filesChanged=2'] } };
  const bad = validateRule({ ...base, threshold: { metric: 'added_lines', op: '>', value: 9999 } }, 'th.json');
  assert.equal(bad.rule, null, '未知 metric 必须拒收');
  assert.ok(bad.errors.some((e) => e.field === 'threshold.metric'), `实得 ${JSON.stringify(bad.errors)}`);
  // target=counter 的 metric 是自由计数名，不受 diff-stats 白名单约束
  const counter = validateRule({ ...base, target: 'counter', threshold: { metric: 'calls-per-minute', op: '>', value: 120 } }, 'th2.json');
  assert.equal(counter.rule?.id, 'TH1', 'counter 口径的 metric 照常装载');
});

test('R1 裸串内容正则共用护栏：(a+)+b 装载被拒 · (a|b)c 放行 · 超长行运行期不挂死', () => {
  const base = { id: 'RISK1', number: 96, name: '回溯 / redos', evidenceMode: 'git-diff', ruleClass: '工程规范', priority: 'warning', ruleType: 'content-pattern', target: 'added-content', verdict: 'fail', justification: 'x', examples: { match: ['abc', 'xbc'], notMatch: ['zzz', 'yyy'] } };
  const risky = validateRule({ ...base, match: ['(a+)+b'] }, 'risk.json');
  assert.equal(risky.rule, null, '裸串含嵌套量词 → 装载拒收');
  assert.ok(risky.errors.some((e) => e.message.includes('匹配串含高风险回溯')), `实得 ${JSON.stringify(risky.errors)}`);
  const alt = validateRule({ ...base, match: ['(a|b)c'] }, 'ok.json');
  assert.equal(alt.rule?.id, 'RISK1', '(a|b)c 线性写法可装载');
  // 运行期 4096 护栏：即便绕过装载，超长行也不跑高风险正则
  const bypass = { ...base, match: ['(a+)+b'] } as Rule;
  const t = Date.now();
  const hit = evaluateRule(bypass, {
    kind: 'diff', path: 's.txt', oldPath: null, status: 'added',
    added: [{ no: 1, text: 'a'.repeat(5000) }], removed: [],
    stats: { filesChanged: 1, addedLines: 1, removedLines: 0, bytesAdded: 5000 },
  });
  assert.equal(hit, null);
  assert.ok(Date.now() - t < 100, `超长行应被 4096 护栏挡下，实得 ${Date.now() - t}ms`);
});

test('R1 超长行整行扫描：密钥在行首/尾/中段/跨 4096 边界（5040 / 12000 / 50040 字符）都必须命中', () => {
  const { rules } = loadRulesFromDir(RULES_DIR);
  const a2 = rules.find((r) => r.id === 'A2');
  assert.ok(a2, '内置规则须含 A2');
  const key = `const k = "sk-ant-${'A'.repeat(40)}";`;
  const subj = (text: string) => ({
    kind: 'diff' as const, path: 's.txt', oldPath: null, status: 'added' as const,
    added: [{ no: 1, text }], removed: [],
    stats: { filesChanged: 1, addedLines: 1, removedLines: 0, bytesAdded: text.length },
  });
  const fit = (n: number, at: number): string => ' '.repeat(at) + key + ' '.repeat(n - at - key.length);
  for (const n of [5040, 12000, 50040]) {
    // 改前：>4096 只测「前 4096 ∪ 后 4096」→ 中段与跨界都漏（12000 字符行密钥在第 6000 位即不命中）
    assert.equal(evaluateRule(a2 as Rule, subj(fit(n, 0)))?.verdict, 'fail', `${n} 字符 · 密钥在头部必须命中`);
    assert.equal(evaluateRule(a2 as Rule, subj(fit(n, n - key.length)))?.verdict, 'fail', `${n} 字符 · 密钥在尾部必须命中`);
    assert.equal(evaluateRule(a2 as Rule, subj(fit(n, Math.floor((n - key.length) / 2))))?.verdict, 'fail', `${n} 字符 · 密钥在中段必须命中`);
    // 起于第 4085 位：密钥横跨 4096 这条旧窗口线，两窗口各只看到半截
    assert.equal(evaluateRule(a2 as Rule, subj(fit(n, 4085)))?.verdict, 'fail', `${n} 字符 · 密钥跨 4096 边界必须命中`);
    assert.equal(evaluateRule(a2 as Rule, subj('y'.repeat(n))), null, `${n} 字符 · 普通文本不命中`);
  }
});

test('R2 旧写法 /body/flags 装载期出声但不拒收：warn 进 stderr，errors 仍为 0，re: 写法不触发', (t) => {
  const dir = rulesDir(t, 'legacy');
  const base = { id: 'LEG1', number: 97, name: '旧写法 / legacy', evidenceMode: 'git-diff', ruleClass: '业务底线', priority: 'critical', ruleType: 'content-pattern', target: 'added-content', verdict: 'fail', justification: 'x', examples: { match: ['sk-a1', 'sk-b2'], notMatch: ['plain', 'words'] } };
  writeFileSync(join(dir, 'leg.json'), JSON.stringify({ ...base, match: ['/^sk-legacy-(.+)$/i'] }));
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
  let loaded: { rules: Rule[]; errors: unknown[] };
  let okOnly: { rules: Rule[]; errors: unknown[] };
  try {
    loaded = loadRulesFromDir(dir);
    writeFileSync(join(dir, 'leg.json'), JSON.stringify({ ...base, id: 'NEW1', match: ['re:/^sk-legacy-(.+)$/'] }));
    okOnly = loadRulesFromDir(dir);
  } finally { console.warn = orig; }
  assert.ok(warns.some((w) => w.includes('不再拆成 body+flags')), `须出现旧写法 warn，实得 ${JSON.stringify(warns)}`);
  assert.equal(loaded.errors.length, 0, 'warn 不是 error → 装载不失败、rc 不变');
  assert.equal(loaded.rules.length, 1, '旧写法规则照常装载（不静默丢规则）');
  assert.equal(okOnly.errors.length, 0, 're: 写法照常装载');
  assert.equal(warns.some((w) => w.includes('re:/^sk-legacy-')), false, 're: 写法不触发旧写法 warn');
});

test('R3 旧式 `/body/flags` 判据含空旗：/foo|bar/ 与 /secret/i 出声，纯字面路径 /etc/passwd、/var/log/ 不误报', () => {
  const base = { id: 'LEG2', number: 96, name: '旧写法边界 / legacy edge', evidenceMode: 'git-diff', ruleClass: '业务底线', priority: 'critical', ruleType: 'content-pattern', target: 'added-content', verdict: 'fail', justification: 'x', examples: { match: ['a1', 'a2'], notMatch: ['b1', 'b2'] } };
  const warnsFor = (match: string[]): string[] => {
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
    try { validateRule({ ...base, match }, 'x.json'); } finally { console.warn = orig; }
    return warns;
  };
  assert.ok(warnsFor(['/foo|bar/']).some((w) => w.includes('不再拆成 body+flags')), '/foo|bar/ 空旗旧式须出声（旧引擎按正则，改前静默）');
  assert.ok(warnsFor(['/secret/i']).some((w) => w.includes('不再拆成 body+flags')), '/secret/i 非空旗旧式仍须出声');
  assert.equal(warnsFor(['/etc/passwd']).length, 0, '末段非旗标（passwd）→ 本就是路径，不误报');
  assert.equal(warnsFor(['/var/log/']).length, 0, '空旗但不含正则元字符 → 字面路径，不误报');
});
