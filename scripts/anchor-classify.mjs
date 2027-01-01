/**
 * commit 锚分类器 / Anchor classifier（与 `scripts/check-consistency.mjs` 检查 4 共用，抽出为纯函数便于回归锁）。
 *
 * 三类摘要长度口径：
 *   - git commit：全量 40 位 hex，短 hash 7–39 位 hex；
 *   - sha256 锚：64 位 hex（如 AGENTS §2 锚块 sha），不是 commit 对象，豁免核验；
 *   - 其余长度：其他摘要类或散文数字，零误报前提下不判为伪造提交。
 *
 * 反引号（高信号，显式引用）：
 *   - 7–63 位 hex → `commit`，按 git commit 核验；
 *   - 64 位 → `sha256` 豁免；
 *   - <7 或 >64 → `ignore`（过短不构成锚；>64 可能是其他摘要/拼接，不定性）。
 *
 * 裸写（低信号，散文）：
 *   - 仅 39 / 40 / 41 位且含至少一个 a-f/A-F 字母 → `commit`；纯数字串是编号/电话，非哈希；
 *   - 64 位 → `sha256` 豁免；其余长度 → `ignore`。
 *
 * 匹配前先剥零宽分隔符（ZWSP U+200B / ZWNJ 200C / ZWJ 200D / LRM·RLM 200E·200F / WJ 2060 /
 * ZWNBSP FEFF / MVS 180E）：隐藏字符把 token 断成两段会两侧都不命中，剥除后拼回再分类。
 */

export const ZERO_WIDTH = /[\u200B\u200C\u200D\u200E\u200F\u2060\uFEFF\u180E]/g;

/** 剥零宽分隔符；只作用于锚匹配，不改写仓内文本。 */
export const stripZeroWidth = (s) => s.replace(ZERO_WIDTH, '');

const HEX_ONLY = /^[0-9a-fA-F]+$/;
const HAS_HEX_LETTER = /[a-fA-F]/;

/**
 * 分类结果：
 *   `commit`  —— 须按 git commit 核验（不存在即报红）；
 *   `sha256`  —— 64 位 sha256 锚，豁免；
 *   `ignore`  —— 不判（过短 / 其他摘要类 / 纯数字散文 / 长度越界）。
 *
 * @param {string} token 候选 hex 串（可含零宽字符，函数内先剥除）
 * @param {boolean} inBacktick 是否处于反引号包裹内
 */
export function classifyAnchor(token, inBacktick) {
  const t = stripZeroWidth(token);
  if (!HEX_ONLY.test(t)) return 'ignore';
  const len = t.length;
  if (len === 64) return 'sha256';
  if (inBacktick) {
    if (len >= 7 && len <= 63) return 'commit';
    return 'ignore';
  }
  if ((len === 39 || len === 40 || len === 41) && HAS_HEX_LETTER.test(t)) return 'commit';
  return 'ignore';
}
