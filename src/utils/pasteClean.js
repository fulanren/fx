// src/utils/pasteClean.js
// ============ 粘贴净化：五档统一语义 ============
// 编辑页原生粘贴、工具栏 📥「选择粘贴格式」、批量解析弹窗共用这一份，避免三处逻辑各写一遍走偏。
//
//   none     保留空格、换行        —— 原样
//   space    仅去多余空格          —— 连续半角空格压成 1 个
//   newline  仅去行内空白          —— 每行内的空格删掉，保留换行与 Tab
//   br       仅去换行              —— 删掉换行（合并成一行），空格保留
//   all      彻底净化              —— 连标签、空格、换行、全角空格、NBSP 一起去掉，只剩文字
//
// 注意：批量解析里「换行 = 卡片分隔」，所以那边调 all 时会按行清（见 importDoc.js），
// 不会把多行并成一张卡。

/** 所有空白：半角 / 全角 / NBSP / 零宽 / 制表 / 换行 */
const WS_ALL = /[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g;

/** 会制造换行的块级标签 */
const BLOCK_TAGS = 'p|div|li|h[1-6]|tr|blockquote|section|article|pre|table|ul|ol|dl|dd|dt|figure|figcaption|hr';

/** 弹窗用的选项表：[值, 文案] */
export const PASTE_CLEAN_MODES = [
  ['none', '保留空格、换行'],
  ['space', '仅去多余空格'],
  ['newline', '仅去行内空白'],
  ['br', '仅去换行'],
  ['all', '彻底净化'],
];

/** 纯文本净化 */
export function cleanPastedText(text, mode) {
  if (!text || !mode || mode === 'none') return text;
  if (mode === 'space') return text.replace(/ {2,}/g, ' ');
  if (mode === 'newline') return text.replace(/ +/g, '');
  if (mode === 'br') return text.replace(/[\r\n]+/g, '');
  if (mode === 'all') return text.replace(WS_ALL, '');
  return text;
}

/** HTML 净化：all 整段剥成纯文字；br 去掉换行来源（<br> 与块级标签）；其余只清文本节点 */
export function cleanPastedHtml(html, mode) {
  if (!html || !mode || mode === 'none') return html;

  if (mode === 'all') {
    // 全部格式清掉：先拿纯文字，再去掉所有空白（含换行），得到一段连续文字。
    // 返回值会被 insertHTML 直接插入，所以必须转义 —— 否则原文里的 < & 会被当成标签。
    let plain = '';
    try {
      const d = document.createElement('div');
      d.innerHTML = html;
      plain = d.textContent || '';
    } catch (_) {
      plain = html.replace(/<[^>]*>/g, '');
    }
    return (plain.replace(WS_ALL, '') || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  }

  let h = html;
  if (mode === 'br') {
    // 换行来源：<br> 与块级标签本身；内联标签（b/i/span 等）保留样式
    h = h.replace(/<br\s*\/?>/gi, '')
      .replace(new RegExp(`</?(?:${BLOCK_TAGS})(?:\\s[^>]*)?>`, 'gi'), '');
  }
  // 按标签切分，只净化标签之间的文本节点，标签与属性里的空格原样保留
  return h.split(/(<[^>]+>)/g)
    .map(seg => /^<[^>]+>$/.test(seg) ? seg : cleanPastedText(seg, mode))
    .join('');
}
