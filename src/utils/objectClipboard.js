// src/utils/objectClipboard.js
// 富文本内「表格 / 关系图 / 图片」对象的复制粘贴：系统剪贴板（text/html + text/plain）
// 与应用内剪贴板（kg_rich_clipboard）双写，粘贴时绕过「彻底净化」直接还原对象并水合图片。
import { getImageCached } from '../db.js';

const PICK_SEL = 'img, .kg-graph, table.kg-ocr-table';
// 仅认本项目生成的对象标记，避免误伤外部网页普通表格/图片
const OBJECT_MARKER_RE = /<(?:table[^>]*\bclass\s*=\s*["'][^"']*\bkg-ocr-table\b|div[^>]*\bclass\s*=\s*["'][^"']*\bkg-graph\b|img\b[^>]*\bdata-img-id\s*=)/i;

export function hasObjectHtml(html) {
  return OBJECT_MARKER_RE.test(String(html || ''));
}

export function objectKind(node) {
  if (!node) return '';
  if (node.classList && node.classList.contains('kg-graph')) return '关系图';
  if (node.tagName === 'TABLE') return '表格';
  return '图片';
}

/** 优先取当前选中的对象，其次从 DOM 选区里找对象 */
export function findObjectNode(selected = null) {
  if (selected && selected.isConnected && selected.matches && selected.matches(PICK_SEL)) return selected;
  const sel = window.getSelection();
  if (sel && sel.rangeCount) {
    const r = sel.getRangeAt(0);
    const n = r.startContainer;
    const el = n && n.nodeType === 1 ? n : (n && n.parentElement);
    const hit = el && el.closest ? el.closest(PICK_SEL) : null;
    if (hit && hit.closest('.rich-text-editor')) return hit;
  }
  return null;
}

/** 清洗对象 HTML：去脚本/事件属性，保留样式类、内联样式与 data-img-id */
export function sanitizeObjectHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  tpl.content.querySelectorAll('script,style,iframe,object,embed,meta,link,base,form,input,button,textarea,select').forEach(n => n.remove());
  tpl.content.querySelectorAll('*').forEach(n => {
    [...n.attributes].forEach(a => {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) { n.removeAttribute(a.name); return; }
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\s*(javascript|vbscript|data:text\/html)/i.test(a.value || '')) n.removeAttribute(a.name);
    });
  });
  return tpl.innerHTML;
}

function objectPlainText(node) {
  const kind = objectKind(node);
  if (kind === '图片') return '[图片]';
  if (kind === '关系图') {
    const stage = node.querySelector('.kg-graph-stage');
    return ((stage && stage.innerText) || '').trim() || '[关系图]';
  }
  return (node.innerText || '').trim() || '[表格]';
}

/** 写入系统剪贴板 + 应用内剪贴板，返回是否成功 */
export async function copyObjectToClipboard(node) {
  if (!node || !node.isConnected) return false;
  const html = node.outerHTML;
  const text = objectPlainText(node);
  try {
    localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html, text, ts: Date.now() }));
    localStorage.setItem('kg_clipboard_text', text);
  } catch (_) { }

  let ok = false;
  if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      ok = true;
    } catch (_) { }
  }
  if (!ok) {
    const d = document.createElement('div');
    d.innerHTML = html;
    d.contentEditable = 'true';
    d.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(d);
    const r = document.createRange();
    r.selectNodeContents(d);
    const s = window.getSelection();
    try {
      s.removeAllRanges(); s.addRange(r);
      ok = document.execCommand('copy');
    } catch (_) { }
    try { s.removeAllRanges(); } catch (_) { }
    d.remove();
  }
  return true; // 即使系统剪贴板受限，应用内剪贴板已写入
}

/** 把 data-img-id 引用式图片补上 objectURL（粘贴后立即可见） */
export async function hydrateObjectImages(root) {
  if (!root || !root.querySelectorAll) return;
  for (const im of root.querySelectorAll('img[data-img-id]')) {
    const id = im.getAttribute('data-img-id');
    if (!id || /^blob:/i.test(im.getAttribute('src') || '')) continue;
    try {
      const rec = await getImageCached(id);
      const blob = rec && (rec.annotatedBlob || rec.originalBlob);
      if (blob) im.setAttribute('src', URL.createObjectURL(blob));
    } catch (_) { }
  }
}

/**
 * 把对象 HTML 插入编辑器：光标处（有选区）或指定对象之后；不施加「彻底净化」。
 * 同步派发 input 与全局历史，便于撤销重做与自动保存。
 */
export async function insertObjectHtml(editor, rawHtml, afterNode = null, { silent = false } = {}) {
  if (!editor || !rawHtml) return null;
  const html = sanitizeObjectHtml(rawHtml);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const nodes = [...tpl.content.childNodes].filter(n => n.nodeType === 1);
  if (!nodes.length) return null;

  // 先水合图片，再插入 DOM，避免显示一闪
  for (const n of nodes) {
    const imgs = n.tagName === 'IMG' ? [n] : [...n.querySelectorAll('img[data-img-id]')];
    for (const im of imgs) {
      const id = im.getAttribute('data-img-id');
      if (!id) continue;
      try {
        const rec = await getImageCached(id);
        const blob = rec && (rec.annotatedBlob || rec.originalBlob);
        if (blob) im.setAttribute('src', URL.createObjectURL(blob));
      } catch (_) { }
    }
  }

  const frag = document.createDocumentFragment();
  nodes.forEach(n => frag.appendChild(n));
  let anchor = null;
  if (afterNode && afterNode.isConnected && editor.contains(afterNode)) anchor = afterNode.nextSibling;
  else {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0).cloneRange();
      r.deleteContents();
      r.insertNode(frag);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }
  if (frag.childNodes.length) {
    if (anchor) editor.insertBefore(frag, anchor);
    else editor.appendChild(frag);
  }
  if (!silent) {
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    try { if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal(editor); } catch (_) { }
  }
  return nodes[0];
}
