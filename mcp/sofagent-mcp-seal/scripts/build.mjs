#!/usr/bin/env node
// 零依赖离线构建：把 src/*.mjs 拷为 dist/*.mjs（纯拷贝，不调 tsc、不联网）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

for (const f of fs.readdirSync(srcDir)) {
  if (!/\.mjs$/.test(f)) continue;
  const out = f;
  fs.copyFileSync(path.join(srcDir, f), path.join(distDir, out));
  console.log(`build: src/${f} -> dist/${out}`);
}
console.log('build ok → dist/');
