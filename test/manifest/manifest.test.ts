// test/manifest/manifest.test.ts — tools-manifest：就近查找 · inherit 合并 · 通配 · readAllow
// 导入 dist；临时目录用 mkdtemp，`.git` 目录即向上查找的止点。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findToolsManifest, loadToolsManifest, readAllowed, resolveToolsManifest, toolAllowed,
} from '../../dist/manifest/tools-manifest.js';

function tree(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'seal-manifest-'));
  mkdirSync(join(root, '.git'));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

test('就近查找：取最近一份清单；越过 .git 即止', (t) => {
  const root = tree({
    'seal-tools.json': { version: 1, allow: ['fs.read'] },
    'pkg/seal-tools.json': { version: 1, allow: ['mcp:*'] },
    'pkg/sub/.keep': '',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(findToolsManifest(join(root, 'pkg/sub'), 'seal-tools.json'), join(root, 'pkg/seal-tools.json'));
  assert.equal(findToolsManifest(join(root, 'pkg'), 'seal-tools.json'), join(root, 'pkg/seal-tools.json'));

  const bare = tree({ 'a/b/.keep': '' });
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  assert.equal(findToolsManifest(join(bare, 'a/b'), 'seal-tools.json'), null);
});

test('inherit：merge 取并集（子覆父同键），replace 整体覆盖', (t) => {
  const root = tree({
    'seal-tools.json': { version: 1, task_id: 't-root', allow: ['fs.read'], readAllow: ['docs/**'] },
    'pkg/seal-tools.json': { version: 1, allow: ['mcp:*', 'fs.read'], inherit: 'merge' },
    'pkg/merge/.keep': '',
    'other/seal-tools.json': { version: 1, allow: ['git.diff'], inherit: 'replace' },
    'other/nest/.keep': '',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const merged = resolveToolsManifest(join(root, 'pkg', 'merge'), 'seal-tools.json').manifest;
  assert.ok(merged);
  assert.deepEqual(merged.allow, ['fs.read', 'mcp:*'], 'merge 去重后父项在前');
  assert.deepEqual(merged.readAllow, ['docs/**'], 'readAllow 同样继承');
  assert.equal(merged.taskId, 't-root', '子未声明任务时沿用父级');
  assert.equal(merged.dir, join(root, 'pkg'));

  const replaced = resolveToolsManifest(join(root, 'other', 'nest'), 'seal-tools.json').manifest;
  assert.ok(replaced);
  assert.deepEqual(replaced.allow, ['git.diff']);
  assert.equal(replaced.taskId, undefined, 'replace 不保留父级任务');
});

test('toolAllowed：精确名 · mcp:* 域通配 · 无清单即拒', () => {
  const m = { version: 1, allow: ['fs.read', 'mcp:*'], inherit: 'merge' as const, readAllow: [], dir: '/r' };
  assert.equal(toolAllowed(m, 'fs.read'), true);
  assert.equal(toolAllowed(m, 'mcp:web_search'), true);
  // 空域不是工具：此断言原先钉的是 `true`，等于把「mcp:* 放行 mcp:」这个缺陷固化成契约
  assert.equal(toolAllowed(m, 'mcp:'), false);
  assert.equal(toolAllowed(m, 'fs.write'), false);
  assert.equal(toolAllowed(m, 'mcp'), false);
  assert.equal(toolAllowed(null, 'fs.read'), false, 'fail-closed');
});

test('readAllowed：通配/正则命中即豁免；无清单不豁免', () => {
  const m = { version: 1, allow: [], inherit: 'merge' as const, readAllow: ['docs/**', 're:/^secret\\/readme\\.md$/'], dir: '/r' };
  assert.equal(readAllowed(m, 'docs/a/b.md'), true);
  assert.equal(readAllowed(m, 'secret/readme.md'), true);
  assert.equal(readAllowed(m, 'src/app.ts'), false);
  assert.equal(readAllowed(null, 'docs/a.md'), false);
});

test('loadToolsManifest：形状非法整份拒收并报错', (t) => {
  const root = tree({
    'bad-version.json': { allow: ['fs.read'] },
    'bad-inherit.json': { version: 1, allow: [], inherit: 'append' },
    'bad-allow.json': { version: 1, allow: 'fs.read' },
    'ok.json': { version: 2, task_id: 't-1', allow: ['fs.read'], readAllow: ['docs/**'] },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const name of ['bad-version.json', 'bad-inherit.json', 'bad-allow.json']) {
    const r = loadToolsManifest(join(root, name));
    assert.equal(r.manifest, null, `${name} 应被拒收`);
    assert.ok(r.errors.length > 0, `${name} 应报错`);
  }
  const ok = loadToolsManifest(join(root, 'ok.json'));
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.manifest?.version, 2);
  assert.equal(ok.manifest?.taskId, 't-1', 'task_id 归一为 taskId');
  assert.equal(ok.manifest?.inherit, 'merge', '缺省 merge');
  assert.equal(ok.manifest?.dir, root);

  const missing = loadToolsManifest(join(root, 'nope.json'));
  assert.equal(missing.manifest, null);
  assert.equal(missing.errors.length, 1);
});

test('resolveToolsManifest：最近一份清单解析失败即视为无清单（fail-closed，不回落父级）', (t) => {
  const root = tree({
    'seal-tools.json': { version: 1, allow: ['fs.read'] },
    'pkg/seal-tools.json': { version: 1, allow: 'not-an-array' },
    'pkg/sub/.keep': '',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const got = resolveToolsManifest(join(root, 'pkg/sub'), 'seal-tools.json');
  assert.equal(got.manifest, null, '坏清单不得被更弱的父级顶掉');
  assert.ok(got.errors.length > 0);
});
