// test/manifest/tools-domain.test.ts — 工具清单的域级通配必须同时认 `mcp__a__b` 与 `mcp:a:b`（问题单 P4）
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolAllowed } from '../../dist/manifest/tools-manifest.js';
import type { ToolsManifest } from '../../dist/manifest/types.js';

const mk = (allow: string[]): ToolsManifest => ({ version: 1, allow, inherit: 'merge' });

test('P4 mcp:* 同时放行冒号形态与双下划线形态', () => {
  const m = mk(['mcp:*']);
  assert.equal(toolAllowed(m, 'mcp:evil'), true, '冒号形态');
  assert.equal(toolAllowed(m, 'mcp__github__get_file'), true, '双下划线形态（宿主真实命名）');
});

test('P4 mcp:* 不得放行空域', () => {
  const m = mk(['mcp:*']);
  assert.equal(toolAllowed(m, 'mcp:'), false, '空域不是工具');
  assert.equal(toolAllowed(m, 'mcp__'), false);
});

test('P4 域级通配可收紧到具体 server', () => {
  const m = mk(['mcp:github:*']);
  assert.equal(toolAllowed(m, 'mcp__github__get_file'), true);
  assert.equal(toolAllowed(m, 'mcp:github:get_file'), true);
  assert.equal(toolAllowed(m, 'mcp__gitlab__get_file'), false);
});

test('P4 精确名与无清单语义不回归', () => {
  assert.equal(toolAllowed(mk(['fs.read']), 'fs.read'), true);
  assert.equal(toolAllowed(mk(['fs.read']), 'fs.exec'), false);
  assert.equal(toolAllowed(null, 'fs.read'), false);
  assert.equal(toolAllowed(mk(['mcp:*']), 'toolexec'), false, '前缀相同但不是域');
});
