// src/views/quizRichEditor.js
// 刷题中心「富文本编辑窗口」：复用卡片编辑页的 buildTextToolbar（与内容区/文字解释区同一套工具栏），
// 随意排版、插图后点「复制全部（带格式）」，回到录入弹窗的字段旁点 📥 粘贴（或 Ctrl+V）即可。
// 说明：窗口层级刻意低于工具栏浮动面板 / 确认框（99999+），这样颜色、字号、符号、清空确认等面板能正常盖在上面。

import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { buildTextToolbar } from './textToolbar.js';
import { htmlToPlain, sanitizeRichHtml, hydrateRichEditor, createPasteBtn, openQuizImageSourceSheet } from '../utils/quizRich.js';
import { enableImageWidgets } from '../utils/imgWidget.js';

export function openRichEditorWindow(opts = {}) {
  const { initialHtml = '', onClose = null, title = '🧰 富文本编辑窗口' } = opts;

  const mask = el('div', {
    class: 'confirm-mask',
    style: { zIndex: '98000', alignItems: 'center', padding: '10px' }
  });
  const box = el('div', {
    class: 'confirm-box confirm-box--compact',
    style: {
      maxWidth: '920px', width: '96%', height: '90vh', maxHeight: '90vh', padding: '0',
      display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: '14px',
    }
  });

  const header = el('div', {
    style: {
      display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px',
      borderBottom: '1px solid var(--border, rgba(0,0,0,.1))', flexShrink: '0', background: 'var(--card)',
    }
  }, [
    el('h3', { text: title, style: { margin: '0', fontSize: '14px', flexShrink: '0' } }),
    el('span', {
      text: '与卡片编辑同一套工具栏 · 底部「图片来源」支持拍照识字、图片/PDF 识别、导入图片与 PDF 选页',
      style: { fontSize: '10px', color: 'var(--text-3)', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
    }),
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '关闭',
      style: { padding: '2px 8px', fontSize: '11px', minHeight: '0', flexShrink: '0' },
      onClick: () => close()
    }),
  ]);

  const toolbarWrap = el('div', {
    style: {
      padding: '6px 8px', borderBottom: '1px solid var(--border, rgba(0,0,0,.08))',
      background: 'var(--bg)', flexShrink: '0', maxHeight: '42%', overflowY: 'auto', overflowX: 'hidden',
    }
  });

  const editor = el('div', {
    contenteditable: 'true',
    class: 'rich-text-editor qz-rich-field',
    'data-placeholder': '在这里输入 / 粘贴内容，支持图片与带格式文字…',
    style: {
      flex: '1', minHeight: '120px', overflowY: 'auto', padding: '12px',
      fontSize: '14px', lineHeight: '1.65', outline: 'none', background: 'var(--card)', color: 'var(--text)',
      whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', cursor: 'text',
    },
  });
  editor.innerHTML = sanitizeRichHtml(initialHtml || '');
  if (/data-img-id=/.test(initialHtml || '')) hydrateRichEditor(editor);

  let savedRange = null, isPanelOpen = false, currentColor = '#000';
  const abort = new AbortController();
  const form = { content: '', explanation: '' };

  // 图片来源：与卡片编辑页一致——拍照识别文字 / 图片或 PDF 选页识别文字 / 导入本地图片 / 从 PDF 选页
  const openImageSources = () => openQuizImageSourceSheet(editor);

  const ctx = {
    get activeEditor() { return editor; },
    get currentColor() { return currentColor; }, set currentColor(v) { currentColor = v; },
    get savedRange() { return savedRange; }, set savedRange(v) { savedRange = v; },
    get isPanelOpen() { return isPanelOpen; }, set isPanelOpen(v) { isPanelOpen = v; },
    form,
    explainInput: editor, contentInput: editor,
    docSignal: abort.signal,
    entityId: 'new',        // 不读取旧卡片历史，避免带出无关内容
    queueSave: () => { },
    saveExplainRange: () => { },
    syncActiveForm: () => { },
    showImageSourceSheet: () => openImageSources(),
    pushHistory: () => { },
    toastSuccess, toastError,
  };

  const prevUndo = window.doUndoGlobal, prevRedo = window.doRedoGlobal;
  const beforePanels = new Set([...document.querySelectorAll('.edit-point-panel')]);
  let tb = null;
  try {
    tb = buildTextToolbar(ctx, []);
    toolbarWrap.appendChild(tb.wrapper);
    tb.wrapper.style.marginBottom = '0';
  } catch (err) {
    console.warn('[quizRichEditor] 工具栏初始化失败', err);
    toolbarWrap.appendChild(el('div', {
      text: '工具栏加载失败，仍可直接输入、粘贴图片与文字。',
      style: { fontSize: '11px', color: 'var(--text-3)', padding: '4px 2px' }
    }));
  }
  // 原生撤销/重做即可（工具栏按钮动态读取 window.doUndoGlobal / doRedoGlobal）
  window.doUndoGlobal = () => { try { editor.focus(); document.execCommand('undo'); editor.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { } };
  window.doRedoGlobal = () => { try { editor.focus(); document.execCommand('redo'); editor.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { } };

  editor.addEventListener('input', () => { form.content = editor.innerHTML; });

  const copyAll = async () => {
    const html = editor.innerHTML;
    const text = htmlToPlain(html) || editor.innerText || '';
    if (!text.trim() && !editor.querySelector('img')) { toastError('没有可复制的内容'); return; }
    try {
      localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html, text, ts: Date.now() }));
      localStorage.setItem('kg_clipboard_text', text);
    } catch (_) { }
    let ok = false;
    const canModern = window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined';
    if (canModern) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' })
          })
        ]);
        ok = true;
      } catch (_) { }
    }
    if (!ok) {
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = html;
      tempDiv.contentEditable = 'true';
      tempDiv.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(tempDiv);
      const range = document.createRange();
      range.selectNodeContents(tempDiv);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      try { ok = document.execCommand('copy'); } catch (_) { }
      sel.removeAllRanges();
      tempDiv.remove();
    }
    toastSuccess(ok ? '已复制（带格式）——回录入框点字段旁 📥 粘贴或 Ctrl+V' : '已存入应用内剪贴板——回录入框点字段旁 📥 粘贴');
  };

  const footer = el('div', {
    style: {
      display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px 12px',
      borderTop: '1px solid var(--border, rgba(0,0,0,.08))', flexShrink: '0', background: 'var(--card)',
    }
  }, [
    el('div', {
      style: {
        display: 'flex', alignItems: 'flex-start', gap: '5px', padding: '5px 8px', borderRadius: '7px',
        background: 'rgba(74,144,226,.06)', border: '1px solid rgba(74,144,226,.12)',
      }
    }, [
      el('span', { text: '💡', style: { fontSize: '11px', lineHeight: '1.55', flex: '0 0 auto' } }),
      el('span', {
        text: '编辑好后点「复制全部（带格式）」，回录入框在字段旁点「粘贴」或直接 Ctrl+V；配图可点「图片来源」拍照识字 / 图片·PDF 识别文字 / 导入本地图片 / 从 PDF 选页。',
        style: { fontSize: '10.5px', color: 'var(--text-2)', flex: '1', minWidth: 0, lineHeight: '1.55' }
      }),
    ]),
    el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }
    }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🖼 图片来源',
        title: '选择图片来源：拍照识别文字 / 图片·PDF选页识别文字 / 导入本地图片 / 从 PDF 选页',
        style: { padding: '5px 10px', fontSize: '12px', minHeight: '0', lineHeight: '1.4', color: 'var(--primary, #4A90E2)', background: 'rgba(74,144,226,.10)' },
        onClick: openImageSources
      }),
      el('span', { style: { flex: '1' } }),
      createPasteBtn(editor, '📥 粘贴'),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '📋 复制全部（带格式）',
        style: { padding: '5px 12px', fontSize: '12px', minHeight: '0', lineHeight: '1.4' },
        onClick: copyAll
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '关闭',
        style: { padding: '5px 10px', fontSize: '12px', minHeight: '0', lineHeight: '1.4' },
        onClick: () => close()
      }),
    ]),
  ]);

  function close() {
    try { if (window.__wbDeselectImage) window.__wbDeselectImage(); } catch (_) { }
    try { if (tb && typeof tb.closePanels === 'function') tb.closePanels(); } catch (_) { }
    try {
      // 清掉本窗口工具栏新建的浮动面板（字号/颜色/符号等），避免反复打开越积越多
      document.querySelectorAll('.edit-point-panel').forEach(p => { if (!beforePanels.has(p)) p.remove(); });
    } catch (_) { }
    try { abort.abort(); } catch (_) { }
    window.doUndoGlobal = prevUndo;
    window.doRedoGlobal = prevRedo;
    mask.remove();
    if (typeof onClose === 'function') { try { onClose(); } catch (_) { } }
  }

  box.appendChild(header);
  box.appendChild(toolbarWrap);
  box.appendChild(editor);
  box.appendChild(footer);
  mask.appendChild(box);
  document.body.appendChild(mask);
  enableImageWidgets(); // 编辑窗口里的图片与卡片编辑页同款：点选后可缩放/拖动/尺寸/重置/置顶/置底/移除
  setTimeout(() => { try { editor.focus(); } catch (_) { } }, 50);
  return { close, mask, editor };
}
