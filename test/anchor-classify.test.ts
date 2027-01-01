// test/anchor-classify.test.ts — commit 锚分类回归锁（1210 轮锚面重设计）
// 锁的是 scripts/anchor-classify.mjs 的分类口径：反引号 7–63 判 commit / 64 豁免 sha256；
// 裸写 39·40·41 且含字母判 commit；纯数字散文、其他长度、>64 不判；零宽分隔符剥离后再分类。
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAnchor, stripZeroWidth } from '../scripts/anchor-classify.mjs';

const hex = (ch: string, n: number) => ch.repeat(n);

test('反引号：7–63 位 hex 判 commit，64 位豁免为 sha256', () => {
  assert.equal(classifyAnchor(hex('d', 7), true), 'commit');
  assert.equal(classifyAnchor(hex('a', 40), true), 'commit');
  assert.equal(classifyAnchor(hex('b', 41), true), 'commit');
  assert.equal(classifyAnchor(hex('c', 63), true), 'commit');
  assert.equal(classifyAnchor(hex('e', 64), true), 'sha256');
});

test('反引号：<7 或 >64 位不判（其他摘要类 / 过短，零误报边界）', () => {
  assert.equal(classifyAnchor(hex('d', 6), true), 'ignore');
  assert.equal(classifyAnchor(hex('f', 65), true), 'ignore');
  assert.equal(classifyAnchor(hex('a', 128), true), 'ignore');
});

test('裸写：39·40·41 位且含 hex 字母判 commit', () => {
  assert.equal(classifyAnchor('a' + hex('1', 38), false), 'commit');
  assert.equal(classifyAnchor(hex('b', 40), false), 'commit');
  assert.equal(classifyAnchor('c' + hex('2', 40), false), 'commit');
});

test('裸写：纯数字长串是编号/电话，不是哈希，不判', () => {
  assert.equal(classifyAnchor(hex('1', 39), false), 'ignore');
  assert.equal(classifyAnchor(hex('2', 40), false), 'ignore');
  assert.equal(classifyAnchor(hex('3', 41), false), 'ignore');
});

test('裸写：40±1 之外长度不判；64 位豁免为 sha256', () => {
  assert.equal(classifyAnchor(hex('a', 38), false), 'ignore');
  assert.equal(classifyAnchor(hex('a', 42), false), 'ignore');
  assert.equal(classifyAnchor(hex('e', 64), false), 'sha256');
});

test('零宽分隔符：剥离后拼回 token 再分类（ZWSP 不再把锚断开）', () => {
  const zwsp = "\u200B";
  const split = "deadbeef" + zwsp + hex("1", 32); // 40 位，中间插 ZWSP
  assert.equal(classifyAnchor(split, true), 'commit');
  assert.equal(classifyAnchor(split, false), 'commit');
  assert.equal(stripZeroWidth(split).length, 40);
});

test('非 hex 串不判', () => {
  assert.equal(classifyAnchor('deadbeefg', true), 'ignore');
  assert.equal(classifyAnchor('', false), 'ignore');
});
