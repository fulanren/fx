// src/utils/quizRich.js
// 刷题中心富文本字段：题干 / 选项 / 答案 / 解析支持粘贴图片与富文本。
// - createRichField：contenteditable 字段，直接 Ctrl+V 沿用 📥 记住的净化档位；图片自动存入 IndexedDB（images）
// - openFieldPasteDialog / pasteIntoEditor：每次弹出「选择粘贴格式」（带格式粘贴 / 纯文本粘贴 + 五档净化）
// - applyRichHtml：答题/解析展示时把 data-img-id 水合成 objectURL
// 富文本编辑窗口见 src/views/quizRichEditor.js（复用卡片编辑页的工具栏）

import { el } from './dom.js';
import { dbPut, getImageCached } from '../db.js';
import { uuid } from './id.js';
import { imgObjectUrl, hydrateExplainImgs, hydrateExplainImgsForDisplay, fitExplainDisplay } from './richimg.js';
import { fitGraphStages } from './imgWidget.js';
import { hasObjectHtml, sanitizeObjectHtml, insertObjectHtml } from './objectClipboard.js';
import { cleanPastedText, cleanPastedHtml, PASTE_CLEAN_MODES } from './pasteClean.js';
// Excel/WPS 表格粘贴：把剪贴板里的单元格转成可编辑表格对象（table.kg-ocr-table）
import { detectExcelTable, gridToTsv } from './excelPaste.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { buildOcrModePicker, readOcrMode } from './ocrMode.js';
import { restoreRichHtml } from './ocrTable.js';

const PASTE_PREF_KEY = 'kg_paste_pref';

export function readPastePref() {
  let pref = { withFormat: true, cleanMode: 'all' };
  try {
    const saved = JSON.parse(localStorage.getItem(PASTE_PREF_KEY) || 'null');
    if (saved && typeof saved.withFormat === 'boolean') pref = saved;
  } catch (_) { }
  return pref;
}

export function rememberPastePref(withFormat, cleanMode) {
  try { localStorage.setItem(PASTE_PREF_KEY, JSON.stringify({ withFormat, cleanMode })); } catch (_) { }
}

/** 直接 Ctrl+V 时套用的净化档位（与编辑页 / 工具栏共用同一偏好） */
export function readPasteCleanMode() {
  const pref = readPastePref();
  return pref && typeof pref.cleanMode === 'string' ? pref.cleanMode : 'all';
}

export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** 纯文本 → 安全 HTML（保留换行） */
export function plainToHtml(text) {
  return escapeHtml(text || '').replace(/\r?\n/g, '<br>');
}

/** HTML → 纯文本（保留换行，供导出 / 列表摘要 / 旧的纯文本字段使用） */
export function htmlToPlain(html) {
  if (!html) return '';
  const s = String(html);
  if (!/<[a-z!/]/i.test(s)) return s.replace(/\u00a0/g, ' ').trim();
  const d = document.createElement('div');
  d.innerHTML = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n')
    .replace(/<hr[^>]*>/gi, '\n');
  return (d.textContent || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 轻量白名单清洗：去掉脚本 / 表单控件 / 事件属性 / javascript: 链接，保留排版与图片 */
export function sanitizeRichHtml(html) {
  if (!html) return '';
  const s = String(html);
  if (!/<[a-z!/]/i.test(s)) return plainToHtml(s);
  const tpl = document.createElement('template');
  tpl.innerHTML = s;
  tpl.content.querySelectorAll('script,style,iframe,object,embed,meta,link,base,form,input,button,textarea,select').forEach(n => n.remove());
  tpl.content.querySelectorAll('*').forEach(n => {
    [...n.attributes].forEach(a => {
      const name = a.name.toLowerCase();
      const val = a.value || '';
      if (name.startsWith('on')) { n.removeAttribute(a.name); return; }
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\s*(javascript|vbscript|data:text\/html)/i.test(val)) n.removeAttribute(a.name);
    });
  });
  return tpl.innerHTML;
}

/** 落库用：清洗并把引用式图片的临时 blob 预览链接剥掉（只留 data-img-id，展示时再水合） */
export function cleanStoredHtml(html) {
  const clean = sanitizeRichHtml(html || '');
  return clean.replace(/<img[^>]*>/gi, tag => /\bdata-img-id=/i.test(tag) ? tag.replace(/\s*src="blob:[^"]*"/i, '') : tag);
}

// ---------- 图片：压缩后存 IndexedDB（images），沿用卡片的 data-img-id 体系 ----------
async function compressImage(file) {
  const img = new Image();
  const url = URL.createObjectURL(file);
  await new Promise(r => { img.onload = r; img.onerror = r; img.src = url; });
  let storedBlob = file;
  let dimW = img.width || 0, dimH = img.height || 0;
  try {
    const MAX_EDGE = 2000;
    if (file.size > 500 * 1024 || Math.max(img.width, img.height) > MAX_EDGE) {
      const scale = Math.min(1, MAX_EDGE / Math.max(img.width || 1, img.height || 1));
      const cw = Math.max(1, Math.round((img.width || 1) * scale));
      const ch = Math.max(1, Math.round((img.height || 1) * scale));
      const cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      const cx = cv.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, cw, ch);
      cx.drawImage(img, 0, 0, cw, ch);
      const out = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88));
      if (out && out.size < file.size) { storedBlob = out; dimW = cw; dimH = ch; }
    }
  } catch (_) { /* 压缩失败就用原图 */ }
  try { URL.revokeObjectURL(url); } catch (_) { }
  return { storedBlob, dimW, dimH };
}

export async function saveRichImage(fileOrBlob) {
  let file = fileOrBlob;
  const type = (file && file.type) || 'image/png';
  if (typeof File !== 'undefined' && !(file instanceof File)) {
    file = new File([file], '粘贴图片_' + Date.now() + '.png', { type });
  }
  const { storedBlob, dimW, dimH } = await compressImage(file);
  const id = uuid();
  const baseName = (file.name ? String(file.name).replace(/\.[^.]+$/, '') : ('题目图片_' + Date.now()));
  const ext = /png/i.test(type) ? '.png' : /gif/i.test(type) ? '.gif' : '.jpg';
  await dbPut('images', {
    id,
    name: baseName + ext,
    originalBlob: storedBlob,
    annotatedBlob: storedBlob,
    width: dimW,
    height: dimH,
    dpr: 1,
    source: 'upload',
    createdAt: new Date().toISOString(),
  });
  return { id, url: imgObjectUrl(id, storedBlob) };
}

function placeCaretAtEnd(editor) {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 把图片插到编辑器当前光标处（异步保存前先记住选区） */
export async function insertImageInto(editor, fileOrBlob) {
  if (!editor) return null;
  const sel = window.getSelection();
  let saved = null;
  try {
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).startContainer)) saved = sel.getRangeAt(0).cloneRange();
  } catch (_) { }
  let info;
  try {
    info = await saveRichImage(fileOrBlob);
  } catch (e) {
    console.warn('[quizRich] 图片保存失败', e);
    toastError('图片保存失败');
    return null;
  }
  try {
    editor.focus();
    if (saved && editor.contains(saved.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(saved);
    } else {
      placeCaretAtEnd(editor);
    }
    const imgHtml = `<img src="${info.url}" data-img-id="${info.id}" style="max-width:100%;height:auto;border-radius:6px;margin:4px 0;" />`;
    document.execCommand('insertHTML', false, imgHtml);
  } catch (_) {
    editor.insertAdjacentHTML('beforeend', `<img src="${info.url}" data-img-id="${info.id}" style="max-width:100%;height:auto;border-radius:6px;margin:4px 0;" />`);
  }
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  return info.id;
}

/** 给编辑器里的 img[data-img-id] 补上 / 刷新 objectURL（粘贴来的引用式图片在保存前即可显示） */
export async function hydrateRichEditor(editor) {
  if (!editor) return;
  const imgs = [...editor.querySelectorAll('img[data-img-id]')];
  for (const im of imgs) {
    const id = im.getAttribute('data-img-id');
    if (!id) continue;
    try {
      const rec = await getImageCached(id);
      const blob = rec && (rec.annotatedBlob || rec.originalBlob);
      if (!blob) continue;
      const fresh = imgObjectUrl(id, blob);
      if (im.getAttribute('src') !== fresh) im.setAttribute('src', fresh);
    } catch (_) { }
  }
  fitGraphStages(editor);
}

/** 外部网页/Word 粘贴进来的内联 base64 图片转存 IndexedDB，避免撑爆 localStorage */
async function absorbInlineDataImages(editor) {
  const imgs = [...editor.querySelectorAll('img')].filter(im => /^data:image\//i.test(im.getAttribute('src') || ''));
  let changed = false;
  for (const im of imgs) {
    try {
      const blob = await (await fetch(im.src)).blob();
      const info = await saveRichImage(blob);
      im.setAttribute('data-img-id', info.id);
      im.setAttribute('src', info.url);
      im.removeAttribute('srcset');
      changed = true;
    } catch (_) { }
  }
  return changed;
}

export function insertHtmlInto(editor, html) {
  if (!editor) return;
  editor.focus();
  const sel = window.getSelection();
  try {
    if (!sel.rangeCount || !editor.contains(sel.getRangeAt(0).startContainer)) placeCaretAtEnd(editor);
  } catch (_) { placeCaretAtEnd(editor); }
  try { document.execCommand('insertHTML', false, html); }
  catch (_) { editor.insertAdjacentHTML('beforeend', html); }
  const changed = absorbInlineDataImages(editor).then(done => { if (done) editor.dispatchEvent(new Event('input', { bubbles: true })); });
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  return changed;
}

async function handleEditorPaste(e, editor) {
  const cd = e.clipboardData || window.clipboardData;
  if (!cd) return;
  const imgBlobs = [];
  try {
    if (cd.items) {
      for (const it of cd.items) {
        if (it.kind === 'file' && /^image\//i.test(it.type || '')) {
          const f = it.getAsFile();
          if (f) imgBlobs.push(f);
        }
      }
    }
    if (!imgBlobs.length && cd.files) {
      for (const f of cd.files) if (/^image\//i.test(f.type || '')) imgBlobs.push(f);
    }
  } catch (_) { }
  if (imgBlobs.length) {
    e.preventDefault();
    e.stopPropagation();
    for (const f of imgBlobs) await insertImageInto(editor, f);
    return;
  }
  const html = typeof cd.getData === 'function' ? (cd.getData('text/html') || '') : '';
  const text = typeof cd.getData === 'function' ? (cd.getData('text/plain') || '') : '';
  if (!html && !text) return;
  // 应用内复制的表格 / 关系图 / 图片：原样还原对象，不受五档净化影响
  if (hasObjectHtml(html)) {
    e.preventDefault(); e.stopPropagation();
    await insertObjectHtml(editor, html);
    await hydrateRichEditor(editor);
    toastSuccess('已粘贴对象（表格 / 关系图 / 图片）');
    return;
  }
  // Excel 表格优先：转成可编辑表格对象，不受五档净化影响
  try {
    const det = detectExcelTable(html, text);
    if (det.kind === 'excel') {
      e.preventDefault(); e.stopPropagation();
      insertHtmlInto(editor, det.tableHtml);
      await hydrateRichEditor(editor);
      toastSuccess('已粘贴为可编辑表格（' + det.grid.length + ' 行）');
      return;
    }
  } catch (_) { }
  e.preventDefault();
  e.stopPropagation();
  const mode = readPasteCleanMode();
  if (html) {
    const h = sanitizeRichHtml(cleanPastedHtml(html, mode));
    insertHtmlInto(editor, h);
  } else {
    insertHtmlInto(editor, plainToHtml(cleanPastedText(text, mode)));
  }
  await hydrateRichEditor(editor);
}

// ---------- 粘贴：读系统剪贴板 / 应用内剪贴板 / Ctrl+V 回退 ----------
export async function pasteIntoEditor(editor, { withFormat = true, cleanMode = 'all' } = {}) {
  if (!editor) return;
  const focusEditor = () => { try { editor.focus(); } catch (_) { } };
  const doHtml = (html, note) => {
    focusEditor();
    const h = sanitizeRichHtml(cleanPastedHtml(html, cleanMode));
    insertHtmlInto(editor, h);
    hydrateRichEditor(editor);
    toastSuccess(note);
  };
  const doPlain = (text, note) => {
    focusEditor();
    insertHtmlInto(editor, plainToHtml(cleanPastedText(text, cleanMode)));
    toastSuccess(note);
  };
  // 应用内复制的对象：原样还原，不受五档净化影响
  const tryObject = async (html) => {
    if (!hasObjectHtml(html)) return false;
    focusEditor();
    await insertObjectHtml(editor, html);
    hydrateRichEditor(editor);
    toastSuccess('已粘贴对象（表格 / 关系图 / 图片）');
    return true;
  };
  // Excel 表格优先：转成可编辑表格对象，不受五档净化影响
  const tryExcel = (html, text) => {
    try {
      const det = detectExcelTable(html, text);
      if (det.kind !== 'excel') return false;
      focusEditor();
      insertHtmlInto(editor, det.tableHtml);
      hydrateRichEditor(editor);
      toastSuccess('已粘贴为可编辑表格（' + det.grid.length + ' 行）');
      return true;
    } catch (_) { return false; }
  };

  // ① 系统剪贴板优先（外部 App / 应用内复制都会写它）
  try {
    if (navigator.clipboard) {
      let sysHtml = '', sysText = '';
      const imgBlobs = [];
      if (typeof navigator.clipboard.read === 'function') {
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (!sysHtml && item.types.includes('text/html')) {
              try { sysHtml = await (await item.getType('text/html')).text(); } catch (_) { }
            }
            if (!sysText && item.types.includes('text/plain')) {
              try { sysText = await (await item.getType('text/plain')).text(); } catch (_) { }
            }
            const imgType = item.types.find(t => /^image\//i.test(t));
            if (imgType) {
              try { imgBlobs.push(await item.getType(imgType)); } catch (_) { }
            }
          }
        } catch (_) { /* 读失败继续 readText / 应用内剪贴板 */ }
      }
      if (!sysText && !sysHtml && typeof navigator.clipboard.readText === 'function') {
        try { sysText = await navigator.clipboard.readText(); } catch (_) { }
      }
      if (imgBlobs.length) {
        for (const b of imgBlobs) await insertImageInto(editor, b);
        toastSuccess('已粘贴图片');
        return;
      }
      // Excel 表格优先（无论带格式/纯文本档位）
      if (await tryObject(sysHtml) || tryExcel(sysHtml, sysText)) return;
      if (withFormat && sysHtml) { doHtml(sysHtml, cleanMode === 'none' ? '已带格式粘贴' : '已粘贴（已净化）'); return; }
      if (sysText) {
        doPlain(sysText, withFormat ? '剪贴板无格式，已按纯文本粘贴' : (cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）'));
        return;
      }
    }
  } catch (_) { /* 静默失败，继续回退 */ }

  // ② 应用内剪贴板（http / 权限受限时保证从富文本窗口复制的内容能粘进来）
  try {
    const internal = JSON.parse(localStorage.getItem('kg_rich_clipboard') || 'null');
    if (internal) {
      if (await tryObject(internal.html) || tryExcel(internal.html, internal.text)) return;
      if (withFormat && internal.html) { doHtml(internal.html, '已粘贴（应用内·带格式）'); return; }
      if (internal.text) { doPlain(internal.text, '已粘贴（应用内）'); return; }
    }
  } catch (_) { }

  // ③ 兜底：主动把焦点还给编辑器，等用户 Ctrl+V（10 秒内有效）
  focusEditor();
  const tip = el('div', {
    style: { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', background: '#1D3557', color: '#fff', padding: '10px 18px', borderRadius: '10px', zIndex: 100000001, fontSize: '13px', boxShadow: '0 4px 14px rgba(0,0,0,.3)', textAlign: 'center', maxWidth: '90vw' },
    text: '📋 当前环境不允许程序读取剪贴板，已回到输入框：请直接按 Ctrl+V（10 秒内有效）'
  });
  document.body.appendChild(tip);
  const done = () => { tip.remove(); document.removeEventListener('paste', onPaste, true); };
  const onPaste = async (e) => {
    e.preventDefault(); e.stopPropagation(); done();
    const cd = e.clipboardData || window.clipboardData;
    if (!cd) return toastError('无法读取剪贴板');
    const files = [...((cd.files) || [])].filter(f => /^image\//i.test(f.type || ''));
    if (files.length) { files.forEach(f => insertImageInto(editor, f)); return; }
    const html = cd.getData('text/html') || '';
    const text = cd.getData('text/plain') || '';
    // Excel 表格优先：转成可编辑表格对象
    if (await tryObject(html) || tryExcel(html, text)) return;
    if (withFormat) {
      if (html) doHtml(html, '已带格式粘贴');
      else if (text) doPlain(text, '剪贴板无格式，已按纯文本粘贴');
      else toastError('剪贴板为空');
    } else {
      if (!text) return toastError('剪贴板为空');
      doPlain(text, cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）');
    }
  };
  document.addEventListener('paste', onPaste, true);
  setTimeout(() => { if (tip.isConnected) { done(); toastError('已取消粘贴'); } }, 10000);
}

/** 批量录入文本框：粘贴时按行保留换行（换行是题目/行分隔），净化只作用于每行文字 */
function cleanBatchPasteText(text, mode) {
  if (!text) return '';
  if (!mode || mode === 'none') return text;
  return String(text).replace(/\r/g, '').split('\n').map(line => cleanPastedText(line, mode)).join('\n');
}

/** 把剪贴板内容粘到 textarea（批量录入）：带格式时把 HTML 转成保留段落/换行的纯文字 */
export async function pasteIntoTextarea(textarea, { withFormat = true, cleanMode = 'all' } = {}) {
  if (!textarea) return;
  const insert = (text, note) => {
    if (!text) { toastError('剪贴板为空'); return; }
    const v = textarea.value || '';
    const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : v.length;
    const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : start;
    textarea.value = v.slice(0, start) + text + v.slice(end);
    const pos = start + text.length;
    try { textarea.setSelectionRange(pos, pos); } catch (_) { }
    try { textarea.focus(); } catch (_) { }
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    toastSuccess(note);
  };
  const fromHtml = (html) => cleanBatchPasteText(htmlToPlain(String(html || '')), cleanMode);
  const fromPlain = (text) => cleanBatchPasteText(String(text || ''), cleanMode);
  // Excel 表格：转成规范 Tab 分隔文本（每行一道题、每列一个字段），走现有批量解析
  const excelTsv = (html, text) => {
    try {
      const det = detectExcelTable(html, text);
      if (det.kind !== 'excel') return null;
      return cleanBatchPasteText(gridToTsv(det.grid), cleanMode);
    } catch (_) { return null; }
  };

  // ① 系统剪贴板
  try {
    if (navigator.clipboard) {
      let sysHtml = '', sysText = '';
      if (typeof navigator.clipboard.read === 'function') {
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (!sysHtml && item.types.includes('text/html')) {
              try { sysHtml = await (await item.getType('text/html')).text(); } catch (_) { }
            }
            if (!sysText && item.types.includes('text/plain')) {
              try { sysText = await (await item.getType('text/plain')).text(); } catch (_) { }
            }
          }
        } catch (_) { /* 读失败继续 readText / 应用内剪贴板 */ }
      }
      if (!sysText && !sysHtml && typeof navigator.clipboard.readText === 'function') {
        try { sysText = await navigator.clipboard.readText(); } catch (_) { }
      }
      const tsv = excelTsv(sysHtml, sysText);
      if (tsv) { insert(tsv, '已粘贴 Excel 表格（按行/列拆成题目字段）'); return; }
      if (withFormat && sysHtml) { insert(fromHtml(sysHtml), '已粘贴（带格式内容已转为文字并保留换行）'); return; }
      if (sysText) { insert(fromPlain(sysText), withFormat ? '剪贴板无格式，已按纯文本粘贴' : (cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）')); return; }
      if (sysHtml) { insert(fromHtml(sysHtml), '已粘贴（剪贴板仅含富文本，已转为文字）'); return; }
    }
  } catch (_) { /* 静默失败，继续回退 */ }

  // ② 应用内剪贴板（从富文本窗口复制的）
  try {
    const internal = JSON.parse(localStorage.getItem('kg_rich_clipboard') || 'null');
    if (internal) {
      const tsv = excelTsv(internal.html, internal.text);
      if (tsv) { insert(tsv, '已粘贴 Excel 表格（按行/列拆成题目字段）'); return; }
      if (withFormat && internal.html) { insert(fromHtml(internal.html), '已粘贴（应用内·已转为文字）'); return; }
      if (internal.text) { insert(fromPlain(internal.text), '已粘贴（应用内）'); return; }
    }
  } catch (_) { }

  // ③ 兜底：焦点还给文本框，等用户 Ctrl+V（10 秒内有效）
  try { textarea.focus(); } catch (_) { }
  const tip = el('div', {
    style: { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', background: '#1D3557', color: '#fff', padding: '10px 18px', borderRadius: '10px', zIndex: 100000001, fontSize: '13px', boxShadow: '0 4px 14px rgba(0,0,0,.3)', textAlign: 'center', maxWidth: '90vw' },
    text: '📋 当前环境不允许程序读取剪贴板，已回到文本框：请直接按 Ctrl+V（10 秒内有效）'
  });
  document.body.appendChild(tip);
  const done = () => { tip.remove(); document.removeEventListener('paste', onPaste, true); };
  const onPaste = (e) => {
    e.preventDefault(); e.stopPropagation(); done();
    const cd = e.clipboardData || window.clipboardData;
    if (!cd) return toastError('无法读取剪贴板');
    const html = cd.getData('text/html') || '';
    const text = cd.getData('text/plain') || '';
    const tsv = excelTsv(html, text);
    if (tsv) insert(tsv, '已粘贴 Excel 表格（按行/列拆成题目字段）');
    else if (withFormat && html) insert(fromHtml(html), '已粘贴（带格式内容已转为文字并保留换行）');
    else if (text) insert(fromPlain(text), cleanMode === 'none' ? '已粘贴' : '已粘贴（已净化）');
    else if (html) insert(fromHtml(html), '已粘贴（已转为文字）');
    else toastError('剪贴板为空');
  };
  document.addEventListener('paste', onPaste, true);
  setTimeout(() => { if (tip.isConnected) { done(); toastError('已取消粘贴'); } }, 10000);
}

/** 选择粘贴格式面板（字段与批量文本框共用一套 UI） */
function openPasteFormatDialog(onConfirm, hint = '') {
  const pref = readPastePref();
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 100000001 } });
  let cleanMode = pref.cleanMode;
  const doPaste = (withFormat) => {
    mask.remove();
    onConfirm(withFormat, cleanMode);
  };
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', padding: '16px', textAlign: 'center' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' } }, [
      el('h3', { text: '选择粘贴格式', style: { fontSize: '15px', marginBottom: '0' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { padding: '2px 12px', fontSize: '12px', color: 'var(--text-3)', minHeight: '24px' },
        onClick: () => mask.remove()
      })
    ]),
    el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginBottom: '4px' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: '带格式粘贴',
        style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
        onClick: () => doPaste(true)
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '纯文本粘贴',
        style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
        onClick: () => doPaste(false)
      })
    ]),
    el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '4px', marginBottom: '12px' } }),
    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '8px', textAlign: 'left' }, text: '深度净化（从轻到重；「彻底净化」会连标签、空格、换行一起清掉）：' }),
    el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center' } },
      PASTE_CLEAN_MODES.map(([value, label]) => el('label', {
        style: { flex: '1 1 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)', whiteSpace: 'nowrap' }
      }, [
        el('input', { type: 'radio', name: 'qzCleanMode', value, checked: cleanMode === value, onChange: () => cleanMode = value }),
        label
      ]))
    ),
    el('div', { style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '12px', textAlign: 'center' }, text: hint || '每次粘贴都会弹出本面板；所选净化会被记住并同步到编辑框直接粘贴' })
  ]);
  mask.appendChild(box);
  document.body.appendChild(mask);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
}

/** 字段旁的「📥 粘贴」：每次弹出「选择粘贴格式」面板（带格式 / 纯文本 + 净化档位） */
export function openFieldPasteDialog(editor) {
  openPasteFormatDialog((withFormat, cleanMode) => {
    rememberPastePref(withFormat, cleanMode);
    pasteIntoEditor(editor, { withFormat, cleanMode });
  });
}

/** 批量录入文本框的「📥 粘贴」：同一套选择粘贴格式面板，粘进去的是保留换行的文字 */
export function openTextareaPasteDialog(textarea) {
  openPasteFormatDialog((withFormat, cleanMode) => {
    rememberPastePref(withFormat, cleanMode);
    pasteIntoTextarea(textarea, { withFormat, cleanMode });
  }, '每次粘贴都会弹出本面板；所选净化会被记住并同步到输入框直接粘贴。批量录入按行识别题目，净化只作用于每行文字，不会把多行并成一行');
}

/** 选择本地图片文件并插入编辑器（可多选，压缩后存 IndexedDB images） */
export async function importImageFiles(editor, files) {
  const list = [...(files || [])].filter(f => f && /^image\//i.test(f.type || ''));
  if (!list.length) { toastError('请选择图片文件'); return; }
  for (const f of list) await insertImageInto(editor, f);
  toastSuccess(list.length > 1 ? `已导入 ${list.length} 张图片` : '已导入图片');
}

// ---------- 富文本窗口「选择图片来源」（与卡片编辑页同一组功能） ----------
// 拍照识别文字 / 图片或 PDF 选页识别文字 / 导入本地图片 / 从 PDF 选页
async function loadOcrOnlyForQuiz() {
  try { return await import('../views/ocrOnly.js'); }
  catch (e) { await new Promise(r => setTimeout(r, 400)); return import('../views/ocrOnly.js?retry=' + Date.now()); }
}

async function pickQuizFiles(opts = {}) {
  const { accept = '', multiple = true, title = '选择文件', hint = '', onFiles } = opts;
  try {
    const mod = await import('../views/favFolderPicker.js');
    if (mod && typeof mod.openFileSourceChooser === 'function') {
      mod.openFileSourceChooser({ accept, multiple, title, hint, onFiles });
      return;
    }
  } catch (e) { console.warn('[quizRich] 打开文件来源面板失败，回退系统选择框', e); }
  const inp = el('input', { type: 'file', accept, multiple: multiple ? 'true' : undefined, style: { display: 'none' } });
  inp.addEventListener('change', () => {
    const files = [...(inp.files || [])];
    inp.remove();
    try { if (typeof onFiles === 'function') onFiles(files); } catch (_) { }
  });
  document.body.appendChild(inp);
  inp.click();
}

async function quizOcrImageText(file, mode) {
  if (!file) return null;
  mode = mode || readOcrMode();
  const mod = await loadOcrOnlyForQuiz();
  const res = await mod.runOCRBlob(file, { mode });
  if (!res || ((!res.text || !res.text.trim()) && !(res.html && res.html.trim()))) return null;
  if (res.lowQuality) { toastError('识别结果疑似乱码，已跳过'); return null; }
  return { text: (res.text || '').trim(), html: res.html || '', kind: res.kind || '', tables: res.tables || [], mode };
}

async function quizOcrPdfText(file, mode) {
  if (!file) return null;
  mode = mode || readOcrMode();
  const mod = await loadOcrOnlyForQuiz();
  try { mod.prewarmOCR(); } catch (_) { }
  const sel = await mod.pickPdfPagesForOCR(file);
  if (!sel) return null;
  let allText = '';
  let allHtml = '';
  const allTables = [];
  let anyCross = false;
  let anyFlow = false;
  for (let i = 0; i < sel.pageNums.length; i++) {
    const n = sel.pageNums[i];
    try {
      const page = await sel.pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(sel.scale, 2000 / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      const res = await mod.runOCRBlob(canvas, { silent: true, statusPrefix: `第 ${i + 1}/${sel.pageNums.length} 页`, mode, tableOffset: allTables.length });
      if (res && res.text && res.text.trim()) allText += res.text.trim() + '\n\n';
      if (res && res.tables && res.tables.length) allTables.push(...res.tables);
      if (res && (res.kind === 'cross' || res.kind === 'flow') && res.html) {
        allHtml += (allHtml ? '<br>' : '') + res.html;
        if (res.kind === 'cross') anyCross = true; else anyFlow = true;
      }
    } catch (e) { console.warn(`第 ${n} 页识别失败`, e); }
  }
  return (allText.trim() || allHtml.trim()) ? { text: allText.trim(), html: allHtml, kind: anyCross ? 'cross' : (anyFlow ? 'flow' : ''), tables: allTables, mode } : null;
}

/** 富文本窗口 / 字段的「选择图片来源」面板：四项功能与卡片编辑页一致 */
export function openQuizImageSourceSheet(editor) {
  if (!editor) return;
  const old = document.getElementById('quiz-source-sheet');
  if (old) old.remove();

  let caret = null;
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).startContainer)) caret = sel.getRangeAt(0).cloneRange();
  } catch (_) { }

  const restoreCaret = () => {
    try {
      editor.focus();
      const sel = window.getSelection();
      if (caret && editor.contains(caret.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(caret);
      } else {
        placeCaretAtEnd(editor);
      }
    } catch (_) { try { editor.focus(); } catch (_) { } }
  };
  const syncCaret = () => {
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).startContainer)) caret = sel.getRangeAt(0).cloneRange();
    } catch (_) { }
  };
  const insertHtmlAtCaret = (html) => {
    restoreCaret();
    try { document.execCommand('insertHTML', false, html); }
    catch (_) { editor.insertAdjacentHTML('beforeend', html); }
    syncCaret();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const insertPlainTextAtCaret = (text) => {
    if (!text) return;
    const prefix = htmlToPlain(editor.innerHTML).trim() ? '<br>' : '';
    insertHtmlAtCaret(prefix + plainToHtml(text));
  };
  const insertLocalImage = async (file) => {
    restoreCaret();
    await insertImageInto(editor, file);
    syncCaret();
  };
  const insertPdfPageImages = async (ids) => {
    let n = 0;
    for (const id of ids) {
      try {
        const rec = await getImageCached(id);
        if (!rec || rec.type === 'pdf_placeholder') continue;
        const blob = rec.originalBlob || rec.annotatedBlob;
        if (!blob || !blob.size) continue;
        const url = imgObjectUrl(id, blob);
        insertHtmlAtCaret(`<img src="${url}" data-img-id="${id}" style="max-width:100%;height:auto;border-radius:6px;margin:4px 0;" />`);
        n++;
      } catch (e) { console.warn('[quizRich] PDF 页面图片插入失败', e); }
    }
    return n;
  };

  const runOcr = async (file, mode) => {
    const isPdf = /\.pdf$/i.test(file.name || '') || file.type === 'application/pdf';
    mode = mode || readOcrMode();
    const res = isPdf ? await quizOcrPdfText(file, mode) : await quizOcrImageText(file, mode);
    if (!res) { if (!isPdf) toastError('未识别到文字'); return; }
    if ((res.kind === 'cross' || res.kind === 'flow') && res.html) {
      insertHtmlAtCaret(res.html);
      toastSuccess(res.kind === 'cross' ? '对应图已识别并插入' : '流程图已插入');
    } else if (mode === 'table' && res.tables.length) {
      const html = restoreRichHtml(res.text, res.tables);
      insertHtmlAtCaret(html || plainToHtml(res.text));
      toastSuccess('表格与文字已提取并插入');
    } else {
      insertPlainTextAtCaret(res.text.replace(/\u27E6TBL\d+\u27E7/g, '').trim());
      toastSuccess(res.kind === 'cross' ? (res.html ? '对应图已识别并插入' : '对应图已识别（启用 AI 视觉可自动配对）') : (mode === 'flow' && res.kind === 'flow' ? '流程图已插入' : '文字已提取并插入'));
    }
  };

  const sheet = el('div', {
    id: 'quiz-source-sheet',
    style: {
      position: 'fixed', inset: '0', background: 'rgba(0,0,0,0.4)', zIndex: '100000002',
      display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'
    },
    onClick: (e) => { if (e.target === sheet) sheet.remove(); },
  });
  const btnStyle = { padding: '12px', fontSize: '15px', background: 'var(--bg)', width: '100%' };
  const panel = el('div', {
    style: {
      background: 'var(--card)', borderTopLeftRadius: '16px', borderTopRightRadius: '16px',
      padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: 'calc(20px + env(safe-area-inset-bottom))'
    }
  }, [
    el('div', { style: { textAlign: 'center', color: 'var(--text-2)', marginBottom: '4px', fontSize: '13px', fontWeight: 'bold' } }, '选择图片来源'),
    buildOcrModePicker(),

    // 📷 拍照识别文字
    el('button', {
      class: 'btn btn-ghost', style: btnStyle, text: '📷 拍照识别文字',
      onClick: () => {
        sheet.remove();
        const ocrMode = readOcrMode();
        const inp = el('input', { type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' } });
        inp.addEventListener('change', () => {
          const f = inp.files && inp.files[0];
          inp.remove();
          if (!f) return;
          runOcr(f, ocrMode).catch(e => { console.error(e); toastError('识别失败：' + (e && e.message ? e.message : e)); });
        });
        document.body.appendChild(inp);
        inp.click();
      },
    }),

    // 🔍 图片/PDF选页识别文字（只识别文字，不保存文件）
    el('button', {
      class: 'btn btn-ghost', style: btnStyle, text: '🔍 图片/PDF选页识别文字',
      onClick: () => {
        sheet.remove();
        loadOcrOnlyForQuiz().then(m => m.prewarmOCR()).catch(() => { });
        pickQuizFiles({
          title: '图片/PDF选页识别文字',
          hint: '选一张图片或 PDF，只提取文字、不保存文件',
          accept: 'image/*,.pdf,application/pdf',
          multiple: false,
          onFiles: (files) => {
            const f = files && files[0];
            if (!f) return;
            runOcr(f, readOcrMode()).catch(e => { console.error(e); toastError('识别失败：' + (e && e.message ? e.message : e)); });
          },
        });
      },
    }),

    // 🖼️ 导入本地图片（可多选）
    el('button', {
      class: 'btn btn-ghost', style: btnStyle, text: '🖼️ 导入本地图片',
      onClick: () => {
        sheet.remove();
        pickQuizFiles({
          title: '导入本地图片',
          hint: '图片，可多选',
          accept: 'image/*',
          multiple: true,
          onFiles: async (files) => {
            const list = [...(files || [])].filter(f => f && /^image\//i.test(f.type || ''));
            if (!list.length) return;
            try {
              for (const f of list) await insertLocalImage(f);
              toastSuccess(list.length > 1 ? `已导入 ${list.length} 张图片` : '已导入图片');
            } catch (e) { console.error(e); toastError('图片导入失败：' + (e && e.message ? e.message : e)); }
          },
        });
      },
    }),

    // 📄 从 PDF 选页（选中的页面作为图片插入）
    el('button', {
      class: 'btn btn-ghost', style: btnStyle, text: '📄 从 PDF 选页',
      onClick: () => {
        sheet.remove();
        pickQuizFiles({
          title: '从 PDF 选页',
          hint: 'PDF 文件，可多选',
          accept: '.pdf,application/pdf',
          multiple: true,
          onFiles: async (files) => {
            const list = [...(files || [])].filter(f => f && (/\.pdf$/i.test(f.name || '') || f.type === 'application/pdf'));
            if (!list.length) { toastError('请选择 PDF 文件'); return; }
            try {
              const mod = await import('../views/pdfImport.js');
              const ids = [];
              await mod.pdfImportModal(null, { files: list, onImages: (id) => ids.push(id) });
              const n = await insertPdfPageImages(ids);
              if (n) editor.dispatchEvent(new Event('input', { bubbles: true }));
            } catch (e) { console.error('[quizRich] PDF 选页导入失败', e); toastError('PDF 导入失败：' + (e && e.message ? e.message : e)); }
          },
        });
      },
    }),

    el('button', { class: 'btn btn-ghost', style: { ...btnStyle, marginTop: '8px', color: 'var(--text-2)' }, text: '取消', onClick: () => sheet.remove() }),
  ]);
  sheet.appendChild(panel);
  document.body.appendChild(sheet);
}

/** 字段旁的「🖼 导入图片」：从本地选择图片插入（与 📥 粘贴的图片共用 IndexedDB 存储与展示） */
export function createImageImportBtn(editor, label = '🖼 导入图片') {
  return el('button', {
    type: 'button', class: 'btn btn-sm btn-ghost', text: label,
    title: '从本地选择图片导入（可多选）',
    style: { padding: '1px 6px', fontSize: '10px', lineHeight: '1.5', minHeight: '0', borderRadius: '5px', color: 'var(--primary, #4A90E2)', background: 'rgba(74,144,226,.08)', border: 'none', flex: '0 0 auto' },
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const inp = el('input', { type: 'file', accept: 'image/*', multiple: 'true', style: { display: 'none' } });
      inp.addEventListener('change', async () => {
        await importImageFiles(editor, inp.files);
        inp.remove();
      });
      document.body.appendChild(inp);
      inp.click();
    },
  });
}

export function createPasteBtn(editor, label = '📥 粘贴') {
  return el('button', {
    type: 'button', class: 'btn btn-sm btn-ghost', text: label,
    title: '选择粘贴格式（带格式 / 纯文本 + 净化档位）',
    style: { padding: '1px 6px', fontSize: '10px', lineHeight: '1.5', minHeight: '0', borderRadius: '5px', color: 'var(--primary, #4A90E2)', background: 'rgba(74,144,226,.08)', border: 'none', flex: '0 0 auto' },
    onMousedown: (e) => e.preventDefault(),
    onClick: () => openFieldPasteDialog(editor),
  });
}

/** 创建一个可粘贴图片 / 富文本的字段（题干、选项、答案、解析等） */
export function createRichField({ html = '', plain = '', placeholder = '', minHeight = '70px', singleLine = false, onChange = null } = {}) {
  const editor = el('div', {
    contenteditable: 'true',
    class: 'rich-text-editor qz-rich-field',
    'data-placeholder': placeholder,
    style: {
      width: '100%', minHeight, padding: '8px 10px', borderRadius: '8px',
      border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)',
      fontSize: '13px', lineHeight: '1.55', outline: 'none', boxSizing: 'border-box',
      whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', cursor: 'text',
    },
  });
  const initial = (html && String(html).trim()) ? String(html) : plainToHtml(plain || '');
  editor.innerHTML = sanitizeRichHtml(initial);
  fitGraphStages(editor);
  if (/data-img-id=/.test(initial)) {
    hydrateExplainImgs(initial).then(h => {
      if (!editor.dataset.dirty) { editor.innerHTML = sanitizeRichHtml(h); fitGraphStages(editor); }
    }).catch(() => { });
  }
  const notify = () => {
    editor.dataset.dirty = '1';
    if (typeof onChange === 'function') onChange();
  };
  editor.addEventListener('input', notify);
  editor.addEventListener('paste', (e) => { handleEditorPaste(e, editor); });
  editor.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (document.querySelector('.confirm-mask')) return;
    if (!singleLine) document.execCommand('insertLineBreak', false, null);
    notify();
  });
  editor.addEventListener('drop', async (e) => {
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter(f => /^image\//i.test(f.type || ''));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) await insertImageInto(editor, f);
    notify();
  });

  return {
    el: editor,
    getRawHtml: () => editor.innerHTML,
    getHtml: () => cleanStoredHtml(editor.innerHTML),
    getPlain: () => htmlToPlain(editor.innerHTML),
    hasImage: () => !!editor.querySelector('img'),
    isEmpty: () => !htmlToPlain(editor.innerHTML).trim() && !editor.querySelector('img'),
    setHtml: (h) => { editor.innerHTML = sanitizeRichHtml(h || ''); editor.dataset.dirty = '1'; hydrateRichEditor(editor); },
    focus: () => editor.focus(),
  };
}

/** 展示用：把富文本 / 图片渲染进节点（有 html 用 html，没有则用纯文本按换行显示） */
export function applyRichHtml(node, html, fallback = '') {
  if (!node) return node;
  node.classList.add('qz-rich');
  const hasHtml = !!(html && String(html).trim());
  const src = hasHtml ? String(html) : plainToHtml(fallback || '');
  if (!hasHtml) node.style.whiteSpace = 'pre-wrap';
  node.innerHTML = sanitizeRichHtml(src);
  if (/<img/i.test(src)) {
    hydrateExplainImgsForDisplay(src).then(h => {
      if (node.isConnected) {
        node.innerHTML = sanitizeRichHtml(h);
        fitExplainDisplay(node);
      }
    }).catch(() => { });
  }
  setTimeout(() => fitExplainDisplay(node), 0);
  return node;
}
