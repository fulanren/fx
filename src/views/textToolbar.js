

import { el, clear, debounce } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { saveDraft, loadDraft, clearDraft, hasChanges } from '../autosave.js';
import { confirmBox } from '../ui/confirm.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { fmtDate } from '../utils/date.js';
import { attachSpeechButton } from '../ui/speech.js';
import { isMobile } from '../utils/platform.js';
import { audioRecorderModal, getAudiosForPoint, renderAudioList } from './audio.js';
import { renderImageList } from './imageList.js';
import { dbPut, dbAll, getImageCached } from '../db.js';
import { placeFloatingPanel, refreshFloatingPanels } from '../utils/floatPanel.js';
import { createPanelBuilders } from './textToolbarPanels.js';
import { createContentOps } from './textToolbarContent.js';
import { cleanPastedText, cleanPastedHtml, PASTE_CLEAN_MODES } from '../utils/pasteClean.js';
// Excel/WPS 表格粘贴：把剪贴板里的单元格转成可编辑表格对象（table.kg-ocr-table）
import { detectExcelTable } from '../utils/excelPaste.js';
import { openTableEditor } from './tableEditor.js';
import { openGraphEditor } from './graphEditor.js';
import { getLastPicked } from '../utils/imgWidget.js';
import { copyObjectToClipboard, findObjectNode, hasObjectHtml, objectKind, insertObjectHtml } from '../utils/objectClipboard.js';
// 就地编辑的表格 / 关系图：主工具栏格式工具作用于其内部选区时的桥接
import { objectBeforeFormat, objectAfterFormat, objectThemeColor } from '../utils/objectEditBridge.js';

// 只有先点选对象、再点控制浮层上的「✎ 编辑」按钮才进入对应编辑器；
// 不再双击直接打开，避免误触。事件由 imgWidget 在被选中对象上派发。
document.addEventListener('kg-object-edit', (e) => {
  try {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const t = target.closest('table.kg-ocr-table');
    if (t && !t.closest('.kg-table-editor-mask')) {
      const ed = t.closest('[contenteditable="true"]');
      if (ed) openTableEditor(ed, t);
      return;
    }
    const g = target.closest('.kg-graph');
    if (g && !g.closest('.kg-graph-editor-mask')) {
      const ed = g.closest('[contenteditable="true"]');
      if (ed) openGraphEditor(ed, g);
    }
  } catch (_) { }
});

// ===================================================================
// 承载 "文字解释" 那一列富文本工具栏的全部构建与交互逻辑。
// buildTextToolbar(ctx) 通过 ctx 注入主文件里仍留在 renderEditPoint
// 作用域中的可变状态(getter/setter)与函数, 保证闭包不丢失。
// ===================================================================

export function buildTextToolbar(ctx, extraButtons = []) {
  const { explainInput, contentInput, docSignal, entityId, queueSave, saveExplainRange, syncActiveForm, showImageSourceSheet } = ctx;
  // 精简模式（做题标注/草稿面板）：只保留便于选中后标记的工具，去掉复制/粘贴/剪切/格式刷/清空全文等
  const lite = !!ctx.markLite;

  // 统一图标库
  const icons = {
    fontSize: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V4h16v3"></path><path d="M9 20h6"></path><path d="M12 4v16"></path></svg>`,
    lineHeight: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="21" y1="6" x2="3" y2="6"></line><line x1="21" y1="12" x2="3" y2="12"></line><line x1="21" y1="18" x2="3" y2="18"></line><polyline points="7 10 3 14 7 18"></polyline><polyline points="17 10 21 14 17 18"></polyline></svg>`,
    theme: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 9 9 3-9 3-3 9-3-9-9-3 9-3z"></path></svg>`,
    bold: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path></svg>`,
    italic: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="4" x2="10" y2="4"></line><line x1="14" y1="20" x2="5" y2="20"></line><line x1="15" y1="4" x2="9" y2="20"></line></svg>`,
    underline: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v7a6 6 0 0 0 6 6 6 6 0 0 0 6-6V3"></path><line x1="4" y1="21" x2="20" y2="21"></line></svg>`,
    color: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10c1.1 0 2-.9 2-2 0-.33-.08-.66-.22-.97-.14-.3-.22-.62-.22-.97 0-.83.67-1.5 1.5-1.5h3.5c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8z"></path><circle cx="6.5" cy="11.5" r="1.5"></circle><circle cx="9.5" cy="7.5" r="1.5"></circle><circle cx="14.5" cy="7.5" r="1.5"></circle><circle cx="17.5" cy="11.5" r="1.5"></circle></svg>`,
    highlight: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#FFD166" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 9 9 3-9 3-3 9-3-9-9-3 9-3z"></path></svg>`,
    undo: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path></svg>`,
    redo: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6"></path><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path></svg>`,
    clear: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--danger)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
    eraseAll: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--danger)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`
  };

  // ==================== 按钮生成器 ====================
  const createToolBtn = (svg, title, onClick) => {
    let pressTimer = null;
    let tooltipEl = null;
    let isLongPressed = false;
    const showTooltip = () => {
      if (tooltipEl) return;
      const rect = b.getBoundingClientRect();
      tooltipEl = document.createElement('div');
      tooltipEl.style.cssText = `position: fixed; left: ${rect.left + rect.width / 2}px; top: ${rect.bottom + 8}px; transform: translateX(-50%); background: rgba(43,45,66,.95); color: #fff; padding: 6px 12px; border-radius: 6px; font-size: 12px; white-space: nowrap; pointer-events: none; z-index: 999999; box-shadow: 0 4px 12px rgba(0,0,0,0.3);`;
      tooltipEl.textContent = title;
      document.body.appendChild(tooltipEl);
      if (navigator.vibrate) navigator.vibrate(30);
    };
    const hideTooltip = () => { if (tooltipEl) { tooltipEl.remove(); tooltipEl = null; } };
    const b = el('button', {
      class: 'btn btn-sm btn-ghost',
      style: { padding: lite ? '2px' : '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: lite ? '24px' : '32px', height: lite ? '25px' : '32px', touchAction: 'manipulation' },
      title: title,
      onPointerdown: (e) => { e.preventDefault(); isLongPressed = false; pressTimer = setTimeout(() => { isLongPressed = true; showTooltip(); }, 400); },
      onPointerup: (e) => { clearTimeout(pressTimer); if (navigator.vibrate) navigator.vibrate(0); setTimeout(hideTooltip, 1000); },
      onPointerleave: () => { clearTimeout(pressTimer); isLongPressed = false; hideTooltip(); },
      onPointermove: (e) => { clearTimeout(pressTimer); hideTooltip(); },
      onPointercancel: () => { clearTimeout(pressTimer); isLongPressed = false; hideTooltip(); },
      onClick: (e) => { clearTimeout(pressTimer); const wasLong = !!tooltipEl; hideTooltip(); isLongPressed = false; if (wasLong) return; onClick(); }
    });
    b.innerHTML = svg;
    b.style.webkitTouchCallout = 'none';
    b.style.userSelect = 'none';
    return b;
  };

  // ==================== 文字格式工具栏 ====================
  const toolbarWrapper = el('div', {
    class: 'kg-main-toolbar',
    style: {
      display: 'flex', flexDirection: 'column', width: '100%',
      marginBottom: '0', background: 'var(--bg)', padding: lite ? '3px 4px' : '6px',
      borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)',
      boxSizing: 'border-box', position: 'relative'
    }
  });
  const toolbarHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', flexWrap: 'wrap', gap: '4px' } });
  const toolbarInner = el('div', { style: { display: 'flex', gap: lite ? '2px' : '4px', flexWrap: 'wrap', alignItems: 'center', flex: '1' } });

  let isToolbarExpanded = true;

  // ================== 复制按钮 ==================
  const copyBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '📋',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '复制',
    onMousedown: (e) => e.preventDefault(),
    onClick: async () => {
      // 选中了表格 / 关系图 / 图片对象时，直接复制整个对象（含样式、位置、缩放与图片引用）；
      // 若正在就地编辑单元格/文字块并选中了文字，则走下方普通文字复制，不整块劫持
      const selNow = window.getSelection();
      const c = selNow && selNow.rangeCount ? selNow.getRangeAt(0).startContainer : null;
      const cEl = c && c.nodeType === 1 ? c : (c && c.parentElement);
      const inInlineEdit = !!(cEl && cEl.closest && cEl.closest('.kg-graph-editing, .kg-table-editing')) && !!document.querySelector('.kg-inline-editor-bar');
      const obj = inInlineEdit ? null : findObjectNode(getLastPicked());
      if (obj) {
        await copyObjectToClipboard(obj);
        toastSuccess('已复制' + objectKind(obj) + '，可在富文本中粘贴');
        return;
      }
      ctx.activeEditor.focus();
      const sel = window.getSelection();
      if (ctx.savedRange) { sel.removeAllRanges(); sel.addRange(ctx.savedRange); }

      // 缓存当前选中/全文的纯文本与 HTML
      let plainText = '';
      let htmlText = '';
      if (sel.rangeCount > 0 && !sel.isCollapsed) {
        const tempDiv = document.createElement('div');
        tempDiv.appendChild(sel.getRangeAt(0).cloneContents());
        plainText = tempDiv.textContent || tempDiv.innerText || '';
        htmlText = tempDiv.innerHTML;
      } else {
        plainText = ctx.activeEditor.innerText || '';
        htmlText = ctx.activeEditor.innerHTML;
      }

      if (!plainText.trim()) return toastError('没有可复制的文字');

      // 1) 应用内剪贴板：始终存带格式 HTML + 纯文本 + 时间戳（粘贴面板比对用）
      try {
        localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html: htmlText, text: plainText, ts: Date.now() }));
      } catch (_) { }
      localStorage.setItem('kg_clipboard_text', plainText);
      if (typeof updateClipboardStatus === 'function') updateClipboardStatus();

      // 2) 系统剪贴板：https 用现代 API 同时写 HTML+纯文本（带格式可靠）；非安全上下文回退 execCommand
      let ok = false;
      const canModern = window.isSecureContext && navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined';
      if (canModern) {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([htmlText], { type: 'text/html' }),
              'text/plain': new Blob([plainText], { type: 'text/plain' })
            })
          ]);
          ok = true;
        } catch (_) { }
      }
      if (!ok) {
        // execCommand 须在用户手势同步栈内执行；http 场景直接走这里
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = htmlText;
        tempDiv.contentEditable = 'true';
        tempDiv.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(tempDiv);
        const range = document.createRange();
        range.selectNodeContents(tempDiv);
        const newSel = window.getSelection();
        newSel.removeAllRanges();
        newSel.addRange(range);
        try { ok = document.execCommand('copy'); } catch (_) { }
        newSel.removeAllRanges();
        document.body.removeChild(tempDiv);
      }
      toastSuccess(ok ? '已复制（带格式）' : '已存入应用内剪贴板');
    }
  });

  // ================== 剪切按钮 ==================
  const cutBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '✂️',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '剪切',
    onMousedown: (e) => e.preventDefault(),
    onClick: async () => {
      // 获取当前激活编辑器的选区
      const sel = window.getSelection();
      if (!sel.rangeCount || sel.isCollapsed || !ctx.activeEditor.contains(sel.anchorNode)) {
        return toastError('请先选中要剪切的内容');
      }

      try {
        // 1. 复制到剪贴板
        const range = sel.getRangeAt(0);
        const div = document.createElement('div');
        div.appendChild(range.cloneContents());

        await navigator.clipboard.writeText(div.innerText);

        if (navigator.clipboard.write) {
          const blob = new Blob([div.innerHTML], { type: 'text/html' });
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': blob,
              'text/plain': new Blob([div.innerText], { type: 'text/plain' })
            })
          ]);
        }

        // 2. 从编辑器中删除选区
        const inObject = objectBeforeFormat(range);
        range.deleteContents();
        objectAfterFormat();

        // 3. 同步保存
        syncActiveForm();
        queueSave();
        toastSuccess('已剪切到剪贴板');

        localStorage.setItem('kg_clipboard_text', div.innerText);
        if (typeof updateClipboardStatus === 'function') updateClipboardStatus();
      } catch (err) {
        console.error(err);
        toastError('剪切失败：' + err.message);
      }
    }
  });

  // ================== 缩进（空格）按钮 ==================
  const indentBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '␣',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '插入空格缩进',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      let count = 2; // 默认 2 格

      const countInput = el('input', {
        type: 'number', min: '1', max: '50', value: count,
        style: { width: '50px', height: '28px', textAlign: 'center', padding: '0', borderRadius: '4px', border: '1px solid var(--primary)', fontSize: '13px', outline: 'none' }
      });

      countInput.addEventListener('input', (e) => {
        count = Math.max(1, parseInt(e.target.value) || 1);
      });

      const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '280px', padding: '12px 16px', textAlign: 'center' } }, [
        el('h3', { text: '插入空格', style: { fontSize: '14px', marginBottom: '10px' } }),

        // 快捷选择按钮
        el('div', { style: { display: 'flex', gap: '6px', justifyContent: 'center', marginBottom: '12px', flexWrap: 'wrap' } },
          [1, 2, 4, 8, 12].map(num =>
            el('button', {
              class: 'btn btn-sm btn-ghost', text: `${num}格`,
              style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px', background: 'var(--bg)', border: '1px solid rgba(0,0,0,0.05)' },
              onClick: () => { count = num; countInput.value = num; }
            })
          )
        ),

        // 自定义加减区
        el('div', { style: { display: 'flex', gap: '6px', justifyContent: 'center', alignItems: 'center', marginBottom: '16px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '-',
            style: { width: '28px', height: '28px', padding: '0', fontSize: '16px', background: 'var(--bg)' },
            onClick: () => { count = Math.max(1, count - 1); countInput.value = count; }
          }),
          countInput,
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '+',
            style: { width: '28px', height: '28px', padding: '0', fontSize: '16px', background: 'var(--bg)' },
            onClick: () => { count = Math.min(50, count + 1); countInput.value = count; }
          }),
          el('span', { text: '格', style: { fontSize: '12px', color: 'var(--text-2)' } })
        ]),

        // 底部操作
        el('div', { style: { display: 'flex', gap: '8px' } }, [
          el('button', {
            class: 'btn btn-sm btn-primary', text: '插入',
            style: { flex: '1', height: '28px', minHeight: '28px', fontSize: '13px' },
            onClick: () => {
              mask.remove();
              // 统一从 ctx 读取编辑器引用，避免未定义访问
              const editor = ctx.activeEditor || (typeof activeEditor !== 'undefined' ? activeEditor : null);
              if (!editor) return toastError('未找到活动输入框');

              editor.focus();
              const sel = window.getSelection();
              const rng = ctx.savedRange || (typeof savedRange !== 'undefined' ? savedRange : null);

              if (rng && editor.contains(rng.startContainer)) {
                sel.removeAllRanges();
                sel.addRange(rng);
              }

              const inObject = objectBeforeFormat(rng);
              const spaces = '\u3000'.repeat(count);
              document.execCommand('insertText', false, spaces);
              const handled = inObject && objectAfterFormat(rng);

              // 同步数据
              if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
              if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
              if (typeof ctx.queueSave === 'function') ctx.queueSave();

              // 存历史记录
              if (!handled) {
                if (ctx.pushHistory) ctx.pushHistory();
                else if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
              }

              if (typeof ctx.toastSuccess === 'function') ctx.toastSuccess(`已插入 ${count} 格空格`);
              else toastSuccess(`已插入 ${count} 格空格`);
            }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '取消',
            style: { flex: '1', height: '28px', minHeight: '28px', fontSize: '13px', background: 'var(--bg)' },
            onClick: () => mask.remove()
          })
        ])
      ]);

      mask.appendChild(box);
      document.body.appendChild(mask);

      setTimeout(() => { countInput.focus(); countInput.select(); }, 100);
    }
  });

    // 通过 paste 事件读取剪贴板：不受 clipboard-read 权限 / 跟踪防护影响，外部复制的内容也能拿到
  // ===== 粘贴净化统一逻辑 =====
  // 五档：none 原样 | space 压多余空格 | newline 去行内空白 | br 去换行 | all 连标签一起彻底净化
  // 具体语义见 src/utils/pasteClean.js（编辑页原生粘贴、批量解析共用同一份）

  async function waitPasteAndInsert(withFormat, cleanMode, internal = null) {
    const escapeHtml = (s) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const focusEditor = () => {
      ctx.activeEditor.focus();
      const sel = window.getSelection();
      if (!sel.rangeCount || !ctx.activeEditor.contains(sel.anchorNode)) {
        if (ctx.savedRange) { sel.removeAllRanges(); sel.addRange(ctx.savedRange); }
      }
    };
    const doInsert = (html, note) => {
      focusEditor();
      const sel = window.getSelection();
      const inObject = objectBeforeFormat(sel.rangeCount ? sel.getRangeAt(0) : null);
      document.execCommand('insertHTML', false, html);
      objectAfterFormat();
      syncActiveForm(); saveExplainRange(); queueSave();
      toastSuccess(note);
    };
    // 带格式粘贴也应用净化：只清行内空格，保留换行与 Tab，不动任何样式标签
    const cleanHtmlWhitespace = (html) => cleanPastedHtml(html, cleanMode);
    // 应用内复制的表格 / 关系图 / 图片：直接用 DOM 片段插入，绕开 execCommand 的 HTML 净化
    // （否则关系图里绝对定位的文字块会被拆成普通 span）
    const tryObject = async (html) => {
      if (!hasObjectHtml(html)) return false;
      focusEditor();
      await insertObjectHtml(ctx.activeEditor, html);
      syncActiveForm(); saveExplainRange(); queueSave();
      toastSuccess('已粘贴对象（表格 / 关系图 / 图片）');
      return true;
    };
    // Excel 表格优先：命中则插入可编辑表格对象，不受五档净化影响
    const tryExcel = (html, text) => {
      try {
        const det = detectExcelTable(html, text);
        if (det.kind !== 'excel') return false;
        doInsert(det.tableHtml, '已粘贴为可编辑表格（' + det.grid.length + ' 行）');
        return true;
      } catch (_) { return false; }
    };

    // ① 系统剪贴板优先：外部复制（Word/Excel/网页/其他 App）和应用内复制都会写系统剪贴板，
    //    必须先读它才能粘到"最新复制的内容"；应用内剪贴板降级为 http/权限受限时的兜底。
    //    绝不能用 permissions.query('clipboard-read') === 'granted' 当门槛——多数浏览器
    //    对该权限返回 prompt/denied，会让"点按钮即粘贴"永远走降级，表现为"按了没反应"。
    try {
      if (navigator.clipboard) {
        // 第一个 await 必须是 clipboard 读取，保住用户手势上下文
        let sysText = '';
        let sysHtml = '';
        if (typeof navigator.clipboard.read === 'function') {
          try {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (!sysHtml && item.types.includes('text/html')) {
                sysHtml = await (await item.getType('text/html')).text();
              }
              if (!sysText && item.types.includes('text/plain')) {
                sysText = await (await item.getType('text/plain')).text();
              }
            }
          } catch (_) { /* 读失败，继续尝试 readText */ }
        }
        if (!sysText && typeof navigator.clipboard.readText === 'function') {
          try { sysText = await navigator.clipboard.readText(); } catch (_) { }
        }

        // 系统剪贴板是唯一真相源：复制到这里的一切（内部/外部）都优先用它，天然"只认最新"。
        // Excel 表格优先识别（无论带格式/纯文本档位都转成可编辑表格对象）
        if (await tryObject(sysHtml) || tryExcel(sysHtml, sysText)) return;
        // 带格式优先用系统剪贴板自带的 text/html（复制侧已同时写入 HTML+纯文本）。
        if (withFormat && sysHtml) {
          return doInsert(cleanHtmlWhitespace(sysHtml), '已带格式粘贴');
        }
        if (sysText) {
          const final = cleanPastedText(sysText, cleanMode);
          if (withFormat) return doInsert(escapeHtml(final).replace(/\r?\n/g, '<br>'), '剪贴板无格式，已按纯文本粘贴');
          return doInsert(escapeHtml(final).replace(/\r?\n/g, '<br>'), cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）');
        }
      }
    } catch (e) { /* 静默失败，改用应用内剪贴板 / Ctrl+V 降级 */ }

    // ② 系统剪贴板读不到（http / 权限受限）：回退应用内剪贴板，保证应用内复制仍能秒粘
    if (internal) {
      if (await tryObject(internal.html) || tryExcel(internal.html, internal.text)) return;
      if (withFormat && internal.html) return doInsert(cleanHtmlWhitespace(internal.html), '已粘贴（应用内·带格式）');
      if (internal.text) {
        const t = cleanPastedText(internal.text, cleanMode);
        return doInsert(escapeHtml(t).replace(/\r?\n/g, '<br>'), '已粘贴（应用内）');
      }
    }

    // ③ 降级：主动把焦点还给编辑器并恢复选区，否则用户按 Ctrl+V 时事件落在别处、捕获不到
    try { focusEditor(); } catch (_) { }
    const tip = el('div', {
      style: { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', background: '#1D3557', color: '#fff', padding: '10px 18px', borderRadius: '10px', zIndex: 999999, fontSize: '14px', boxShadow: '0 4px 14px rgba(0,0,0,.3)' },
      text: '📋 当前 http 访问，浏览器不允许程序读剪贴板。已回到编辑框，请直接按 Ctrl+V（自动带格式，10 秒内有效）'
    });
    document.body.appendChild(tip);
    const done = () => { tip.remove(); document.removeEventListener('paste', onPaste, true); };
    const onPaste = async (e) => {
      e.preventDefault(); e.stopPropagation(); done();
      const cd = e.clipboardData || window.clipboardData;
      if (!cd) return toastError('无法读取剪贴板');
      const rawHtml = cd.getData('text/html') || '';
      const rawText = cd.getData('text/plain') || '';
      // Excel 表格优先：转成可编辑表格对象
      if (await tryObject(rawHtml) || tryExcel(rawHtml, rawText)) return;
      if (withFormat) {
        const html = rawHtml;
        const text = rawText;
        if (html) doInsert(cleanHtmlWhitespace(html), '已带格式粘贴');
        else if (text) doInsert(escapeHtml(text).replace(/\r?\n/g, '<br>'), '剪贴板无格式，已按纯文本粘贴');
        else toastError('剪贴板为空');
      } else {
        const text = cd.getData('text/plain') || '';
        if (!text) return toastError('剪贴板为空');
        const final = cleanPastedText(text, cleanMode);
        doInsert(escapeHtml(final).replace(/\r?\n/g, '<br>'), cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）');
      }
    };
    document.addEventListener('paste', onPaste, true);
    setTimeout(() => { if (tip.isConnected) { done(); toastError('已取消粘贴'); } }, 10000);
  }

  // ================== 2. 粘贴按钮 ==================
  // 左键/右键统一：每次都弹「选择粘贴格式」面板，内部/外部内容都按本次所选粘贴
  const PASTE_PREF_KEY = 'kg_paste_pref';
  let pastePref = { withFormat: true, cleanMode: 'all' };   // 默认彻底净化（连标签与换行一起清）
  try {
    const _saved = JSON.parse(localStorage.getItem(PASTE_PREF_KEY) || 'null');
    if (_saved && typeof _saved.withFormat === 'boolean') pastePref = _saved;
  } catch (_) { }
  const rememberPaste = (withFormat, cleanMode) => {
    pastePref = { withFormat, cleanMode };
    try { localStorage.setItem(PASTE_PREF_KEY, JSON.stringify(pastePref)); } catch (_) { }
  };

  // 左键/右键统一弹同一个面板：无论内部还是外部内容，都按本次所选粘贴
  const openPasteDialog = () => {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
    let cleanMode = pastePref.cleanMode;

    // 确认时读取应用内剪贴板并带上，保证内部/外部内容都按同一套净化走
    const doPaste = (withFormat) => {
      rememberPaste(withFormat, cleanMode);
      mask.remove();
      let internal = null;
      try { internal = JSON.parse(localStorage.getItem('kg_rich_clipboard') || 'null'); } catch (_) { }
      waitPasteAndInsert(withFormat, cleanMode, internal);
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

      // 核心按钮区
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

      // 净化选项区（回显上次选择，默认彻底净化）
      el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center' } },
        PASTE_CLEAN_MODES.map(([value, label]) => el('label', {
          style: { flex: '1 1 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)', whiteSpace: 'nowrap' }
        }, [
          el('input', { type: 'radio', name: 'cleanMode', value, checked: cleanMode === value, onChange: () => cleanMode = value }),
          label
        ]))
      ),
      el('div', { style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '12px', textAlign: 'center' }, text: '每次粘贴都会弹出本面板；所选净化会被记住并同步到编辑框直接粘贴' })
    ]);
    mask.appendChild(box); document.body.appendChild(mask);
  };

  const pasteBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '📥',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' }, title: '粘贴（选格式与净化）',
    onMousedown: (e) => e.preventDefault(),
    onClick: openPasteDialog,
    onContextMenu: (e) => { e.preventDefault(); openPasteDialog(); }
  });

  // ================== 4. 格式刷 ==================
  // ================== 4.5 打乱顺序（紧跟格式刷） ==================
  const shuffleBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '🔀',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '打乱顺序（只打乱选中的文字）',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      import('./textShuffle.js').then(m => m.openShufflePanel(ctx.activeEditor)).catch(() => { });
    }
  });

  const formatPainterBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '🖌️',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' }, title: '格式刷',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const sel = window.getSelection();
      if (!sel.rangeCount || sel.isCollapsed || !ctx.activeEditor.contains(sel.anchorNode)) return toastError('请先选中带有格式的文字');
      const sourceRange = sel.getRangeAt(0);
      let sourceEl = sourceRange.startContainer;
      if (sourceEl.nodeType === 3) sourceEl = sourceEl.parentNode;
      const computed = window.getComputedStyle(sourceEl);
      const clonedStyles = {
        color: computed.color, backgroundColor: computed.backgroundColor, fontSize: computed.fontSize,
        fontWeight: computed.fontWeight, fontStyle: computed.fontStyle, textDecoration: computed.textDecoration,
      };
      toastSuccess('格式已复制，请划选要应用格式的文字');
      formatPainterBtn.style.background = 'rgba(142, 202, 230, 0.4)'; formatPainterBtn.style.border = '1px solid var(--primary)';
      const applyHandler = (e) => {
        if (formatPainterBtn.contains(e.target)) return;
        setTimeout(() => {
          const currentSel = window.getSelection();
          if (currentSel.rangeCount && !currentSel.isCollapsed && ctx.activeEditor.contains(currentSel.anchorNode)) {
            const targetRange = currentSel.getRangeAt(0);
            const inObject = objectBeforeFormat(targetRange);
            let extractedNodes = targetRange.extractContents();
            const walker = document.createTreeWalker(extractedNodes, NodeFilter.SHOW_ELEMENT);
            const elementsToUnwrap = [];
            let node;
            while (node = walker.nextNode()) {
              if (['SPAN', 'FONT', 'B', 'I', 'U', 'STRIKE'].includes(node.tagName)) elementsToUnwrap.push(node);
            }
            elementsToUnwrap.forEach(el => {
              if (el.parentNode) {
                while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
                el.parentNode.removeChild(el);
              }
            });
            const newSpan = document.createElement('span');
            newSpan.style.setProperty('color', clonedStyles.color, 'important');
            if (clonedStyles.backgroundColor !== 'rgba(0, 0, 0, 0)') newSpan.style.setProperty('background-color', clonedStyles.backgroundColor, 'important');
            newSpan.style.setProperty('font-size', clonedStyles.fontSize, 'important');
            newSpan.style.setProperty('font-weight', clonedStyles.fontWeight, 'important');
            newSpan.style.setProperty('font-style', clonedStyles.fontStyle, 'important');
            newSpan.style.setProperty('text-decoration', clonedStyles.textDecoration, 'important');
            newSpan.appendChild(extractedNodes);
            targetRange.insertNode(newSpan);
            objectAfterFormat();
            currentSel.removeAllRanges();
            ctx.activeEditor.dispatchEvent(new Event('input', { bubbles: true }));
            if (typeof syncActiveForm === 'function') syncActiveForm();
            if (typeof queueSave === 'function') queueSave();
            toastSuccess('格式已应用');
          }
          formatPainterBtn.style.background = ''; formatPainterBtn.style.border = '';
          document.removeEventListener('mouseup', applyHandler);
          document.removeEventListener('touchend', applyHandler);
        }, 50);
      };
      setTimeout(() => { document.addEventListener('mouseup', applyHandler); document.addEventListener('touchend', applyHandler); }, 200);
    }
  });

  const toggleToolbarBtn = el('button', {
    class: 'btn btn-sm btn-ghost',
    style: {
      padding: '0 8px',
      fontSize: '14px', // 稍微调大一点，因为 ▴ 字体本身较小
      color: 'var(--text-2)',
      height: '22px',
      minHeight: '22px',
      borderRadius: '6px',
      background: 'rgba(0,0,0,0.03)', // 极浅的底色，让它在白底上显眼一点
      border: '1px solid rgba(0,0,0,0.06)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center'
    },
    text: '▴', // 默认收起状态
    title: '收起工具栏',
    onClick: (e) => {
      e.preventDefault();
      isToolbarExpanded = !isToolbarExpanded;

      // 控制原本的工具栏隐藏/显示
      toolbarInner.style.display = isToolbarExpanded ? 'flex' : 'none';

      // 切换图标和提示
      toggleToolbarBtn.textContent = isToolbarExpanded ? '▴' : '▾';
      toggleToolbarBtn.title = isToolbarExpanded ? '收起工具栏' : '展开工具栏';

      // 如果收起时，外层没有了按钮高度，容器可能会塌陷。我们给外层加点最小高度
      if (toolbarWrapper) {
        toolbarWrapper.style.minHeight = isToolbarExpanded ? 'auto' : '32px';
      }
    }
  });

  // ==================== 面板关闭：浏览器返回键 ====================
  // 不再用 history.pushState/back 做占位守卫：快速切换面板会导致
  // _skipNextPop 残留、面板状态卡死（必须退出编辑页重建闭包才恢复）。
  // 返回键直接关闭已打开的面板即可，不再动历史栈。
  window.addEventListener('popstate', function () {
    if (ctx.isPanelOpen) {
      closePanels();
    }
  }, { signal: docSignal });

  function closePanels() {
    document.querySelectorAll('.edit-point-panel').forEach(p => {
      // 内联档的面板关掉时先还原成浮层样式（快照里带 display），再隐藏，
      // 否则下次打开会带着 static 布局去算 top/left。
      // 注意：这里绝不能因为某个面板还原失败就整体抛错——一旦中止，
      // 后面的面板没被隐藏、ctx.isPanelOpen 也留在 true，
      // 之后点颜色/高亮/形状/下划线都会在 closePanels 处再次抛错，全部打不开。
      try {
        if (p.dataset.inlineDock === '1') undockPanel(p);
      } catch (e) {
        console.warn('面板内联状态还原失败，强制回浮层:', e);
        delete p.dataset.inlineDock;
        if (p.parentNode !== document.body) document.body.appendChild(p);
        p.style.position = 'fixed';
        p.style.top = ''; p.style.left = ''; p.style.right = ''; p.style.bottom = '';
        p.style.width = p.style.width || '220px';
        p.style.maxHeight = 'none'; p.style.overflowY = 'visible';
      }
      p.style.display = 'none';
      p.style.visibility = 'visible';
    });
    // 临时浮层（智能选择 / 引用 / 公式 / 遮罩）用完即弃：直接移除。
    // 它们打的是 data-float-temp，不能只 display:none —— 否则下次点按钮时
    // 「existingPanel 已存在」会被判定成"再点一次关闭"，第一次点击看起来毫无反应。
    document.querySelectorAll('[data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (e) { } });
    ctx.isPanelOpen = false;
    requestAnimationFrame(() => {
      try { if (typeof updateFormatStatus === 'function' && formatStatus && formatStatus.isConnected) updateFormatStatus(); } catch (e) { }
    });
  };

  // ==================== 工具面板「手动内联」 ====================
  // 矮窗口里浮层只能压高度 + 内部滚动，内容永远看不全。这里给每个面板加一个
  // 【⇩ 内联展开 / ⇧ 回到浮层】小开关：内联时把面板插到工具栏下方、随页面一起滚，
  // 完整铺开、没有内部滚动条。只认手动点击 —— 面板不会再自己跳档。
  const dockedSnapshot = new WeakMap();   // panel -> 浮层时的行内 style 快照
  const dockedDispose = new WeakMap();    // panel -> placeFloatingPanel 的解绑函数
  const dockedAnchor = new WeakMap();     // panel -> 打开它的工具栏按钮

  function syncDockToggle(panel, docked) {
    const t = panel.querySelector('[data-dock-toggle="1"]');
    if (!t) return;
    t.textContent = docked ? '⇧ 浮层' : '⇩ 内联';
    t.title = docked ? '收回到按钮下方，变回浮层' : '铺到工具栏下方，内容一次看全（页面会变高，可滚动看）';
  }

  // 浮层 → 内联：从 fixed 变成插在工具栏下方的页内块
  function dockPanelInline(panel, btn) {
    if (!panel || !panel.isConnected || panel.dataset.inlineDock === '1') return;
    panel.dataset.inlineDock = '1';
    if (btn) dockedAnchor.set(panel, btn);
    dockedSnapshot.set(panel, panel.getAttribute('style') || '');

    // 先退掉浮层注册：否则 compute() 还会继续往这个已经参与布局的面板里写 top/left/maxHeight
    const off = dockedDispose.get(panel);
    if (off) { try { off(); } catch (e) { } dockedDispose.delete(panel); }

    const pw = panel.offsetWidth || 220;
    const s = panel.style;
    s.position = 'static';
    s.top = ''; s.left = ''; s.right = ''; s.bottom = '';
    s.zIndex = '';
    s.width = pw + 'px';
    s.maxWidth = '100%';
    s.maxHeight = 'none';
    s.overflowY = 'visible';
    s.margin = '6px 0 2px';
    s.boxShadow = 'none';
    s.visibility = 'visible';
    s.display = 'flex';
    delete panel.dataset.floatPanel;
    delete panel.dataset.dense;

    if (toolbarWrapper && toolbarWrapper.parentNode) {
      toolbarWrapper.parentNode.insertBefore(panel, toolbarWrapper.nextSibling);
    }
    syncDockToggle(panel, true);
    try { panel.scrollIntoView({ block: 'center' }); } catch (e) { }
  }

  // 内联 → 浮层：还原打开时的样式，重新走一遍统一摆放
  function undockPanel(panel) {
    if (!panel || panel.dataset.inlineDock !== '1') return;
    delete panel.dataset.inlineDock;
    const snap = dockedSnapshot.get(panel);
    dockedSnapshot.delete(panel);
    if (snap !== undefined) panel.setAttribute('style', snap);
    if (panel.parentNode !== document.body) document.body.appendChild(panel);
    const btn = dockedAnchor.get(panel);
    if (btn) dockedDispose.set(panel, placeFloatingPanel(panel, btn, { gap: 8, minSide: 170 }));
    else refreshFloatingPanels();
    syncDockToggle(panel, false);
  }

  // 内容每次打开都会重建，所以这个开关也要每次重新挂到最后一行
  function attachDockToggle(panel, btn) {
    const docked = panel.dataset.inlineDock === '1';
    panel.appendChild(el('div', {
      style: {
        display: 'flex', justifyContent: 'flex-end', alignItems: 'center',
        // 浮层被压矮、内部出现滚动条时，这一行要跟着滚到底部一直可见（sticky），
        // 否则「⇩ 内联展开」被埋在滚动区里，用户永远点不到。
        position: 'sticky', bottom: '0', zIndex: '2',
        margin: '2px 0 0', padding: '2px 0 3px',
        background: 'var(--card)',
        borderTop: '1px dashed rgba(0,0,0,.08)'
      }
    }, [
      el('button', {
        class: 'btn btn-sm btn-ghost',
        'data-dock-toggle': '1',
        text: docked ? '⇧ 浮层' : '⇩ 内联',
        title: docked ? '收回到按钮下方，变回浮层' : '铺到工具栏下方，内容一次看全（页面会变高，可滚动看）',
        style: {
          padding: '0 3px', height: '15px', minHeight: '15px', fontSize: '9.5px',
          lineHeight: '1', whiteSpace: 'nowrap', color: 'var(--text-3)',
          background: 'transparent', border: 'none'
        },
        onMousedown: (e) => e.preventDefault(),
        onClick: (e) => {
          e.preventDefault(); e.stopPropagation();
          if (panel.dataset.inlineDock === '1') undockPanel(panel);
          else dockPanelInline(panel, btn);
        }
      })
    ]));
  }

  // 点击工具栏、面板内部、其它弹窗以外的任意位置，关闭所有浮层面板
  // 说明：标注/草稿面板本身也是 confirm-mask，点它自己的内容区（编辑区等）应当收起面板；
  // 只有点在「其它」确认弹窗里才放行。用 DOM 引用区分，不再一概 return。
  document.addEventListener('pointerdown', (e) => {
    if (!ctx.isPanelOpen) return;
    const t = e.target;
    if (t.closest && t.closest('.edit-point-panel')) return;   // 点在字号/行距/对齐等面板内
    if (typeof toolbarWrapper !== 'undefined' && toolbarWrapper.contains(t)) return; // 点在工具栏按钮上
    const ownerMask = (typeof toolbarWrapper !== 'undefined' && toolbarWrapper.closest) ? toolbarWrapper.closest('.confirm-mask') : null;
    const hitMask = t.closest && t.closest('.confirm-mask');
    if (hitMask && hitMask !== ownerMask) return;              // 点在其他确认弹窗内
    closePanels();
  }, { signal: docSignal });



  const fontSizePanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '200px', gap: '8px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(fontSizePanel);
  const lineHeightPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '200px', gap: '8px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(lineHeightPanel);
  const themePanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '12px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '220px', gap: '10px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(themePanel);

  const showPanelAtBtn = (panel, btn, htmlBuilder, key) => {
    // 状态自愈：ctx 说「有面板开着」，但 DOM 里一个可见面板都没有（上一次中途抛错、
    // 或面板被别处移除）。不清理的话，这一下点击会被算成「再点一次关闭」，
    // 表现就是按钮点了没反应 —— 只能退出重进才恢复。
    if (ctx.isPanelOpen) {
      const anyVisible = Array.from(document.querySelectorAll('.edit-point-panel'))
        .some(p => p.dataset.floatTemp !== '1' && p.style.display !== 'none'
          && p.style.visibility !== 'hidden' && p.offsetWidth > 0);
      if (!anyVisible) {
        document.querySelectorAll('[data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (e) { } });
        ctx.isPanelOpen = false;
      }
    }
    // 必须在隐藏所有面板【之前】判断目标面板是否已打开，否则 isHidden 永远是 true
    // 同一个 DOM 会被多个按钮复用（colorPanel 同时服务「文字修饰 / 文字颜色 / 背景高亮」），
    // 只看 display 会把「切换到另一种内容」误判成「点的还是同一个按钮」而直接关掉，
    // 用户得再点一次面板才出来 —— 所以还要比对内容身份 key。
    const panelKey = key || panel.id || panel.className;
    const wasOpen = panel.style.display !== 'none' && ctx.isPanelOpen === true
      && panel.dataset.panelKey === panelKey;
    try {
      closePanels();
    } catch (err) {
      // 兜底：即使关闭过程异常，也要把面板强行复位，否则这个按钮从此每次都在
      // closePanels 处中断，表现为保存后颜色/高亮/形状/下划线全部点不开。
      console.error('关闭面板异常，已强制复位:', err);
      document.querySelectorAll('.edit-point-panel').forEach(p => {
        delete p.dataset.inlineDock;
        p.style.display = 'none'; p.style.visibility = 'visible';
        if (p.parentNode !== document.body) document.body.appendChild(p);
      });
      document.querySelectorAll('[data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (e) { } });
      ctx.isPanelOpen = false;
    }
    if (wasOpen) return;                 // 同一个按钮再点一次 → 关闭
    // 上一次是内联档：先恢复成浮层，再按新内容重摆（否则 static 布局会让摆放失效）
    if (panel.dataset.inlineDock === '1') {
      try { undockPanel(panel); } catch (e) { delete panel.dataset.inlineDock; }
    }
    saveExplainRange();
    // 平板：主动让编辑器失焦以收起软键盘，避免遮挡面板（选区已由 saveExplainRange 保存）
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    ctx.isPanelOpen = true;
    panel.dataset.panelKey = panelKey;
    panel.style.display = 'flex'; panel.style.visibility = 'hidden'; panel.innerHTML = '';
    try {
      htmlBuilder(panel);
    } catch (err) {
      // 半成品面板必须收掉：留下 display:flex + visibility:hidden 的残壳后，
      // 这个按钮下次会被判定成「已经开着」而直接关掉，怎么点都打不开。
      panel.style.display = 'none';
      panel.style.visibility = 'visible';
      ctx.isPanelOpen = false;
      console.error('面板构建失败:', panelKey, err);
      try { toastError('面板打开失败：' + ((err && err.message) || '未知错误')); } catch (e) { }
      return;
    }
    // 【⇩ 内联展开】开关（每个面板都有，手动切换，见 dockPanelInline）
    attachDockToggle(panel, btn);
    // 统一摆放：贴在按钮下方，允许压住底部保存栏；**不压缩高度、不出内部滚动条**，
    // 放不下时整体上移。详见 src/utils/floatPanel.js
    dockedAnchor.set(panel, btn);
    dockedDispose.set(panel, placeFloatingPanel(panel, btn, { gap: 8, minSide: 170 }));
    // 兜底：万一 compute 因为锚点异常提前返回（第一次打开时 top 还是空的），
    // 先把它摆到按钮下方再显示。否则面板会先在屏幕角落露一帧再跳过去 —— 肉眼就是「闪一下」。
    if (!panel.style.top) {
      const br = btn.getBoundingClientRect();
      panel.style.top = Math.round(br.bottom + 8) + 'px';
      panel.style.left = Math.round(br.left) + 'px';
    }
    panel.style.visibility = 'visible';
  };

  // ==================== 4. 基础按钮 ====================
  // 1. 先创建颜色面板
  function execFormat(command, value = null) {
    // 选区落在正在就地编辑的表格 / 关系图里：先让对象快照本地历史
    const inObject = objectBeforeFormat();
    const tgt = ctx.activeEditor;
    tgt.focus();
    const sel = window.getSelection();

    if (!sel.rangeCount || !tgt.contains(sel.anchorNode)) {
      if (ctx.savedRange && tgt.contains(ctx.savedRange.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(ctx.savedRange);
      } else if (command !== 'removeFormat') {
        return;
      }
    }

    document.execCommand('styleWithCSS', false, true);

    // 应用彩色划线前，先清掉选区里已有的旧线条，避免黑色旧下划线与红色新线叠加。
    // 只清线条类属性，保留文字颜色/背景高亮；<u> 的 UA 下划线必须显式置 none。
    const clearExistingLineDecorations = () => {
      if (sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const editor = tgt;
      const LINE_PROPS = [
        'text-decoration', 'text-decoration-line', 'text-decoration-color',
        'text-decoration-style', 'text-decoration-thickness',
        'border-bottom', 'border-bottom-width', 'border-bottom-style', 'border-bottom-color',
        'text-emphasis', 'text-emphasis-color'
      ];
      const nodes = [];
      const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
      let tn;
      while ((tn = walker.nextNode())) {
        try { if (range.intersectsNode(tn)) nodes.push(tn); } catch (e) { }
      }
      if (!nodes.length && range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
        nodes.push(range.commonAncestorContainer);
      }
      const touched = new Set();
      nodes.forEach(textNode => {
        let n = textNode.parentNode;
        while (n && n !== editor && editor.contains(n)) {
          if (n.nodeType === Node.ELEMENT_NODE && !touched.has(n)) {
            touched.add(n);
            LINE_PROPS.forEach(p => n.style.removeProperty(p));
            // <u> / <ins> 的下划线来自 UA 样式表，removeProperty 清不掉，必须显式覆盖
            if (n.tagName === 'U' || n.tagName === 'INS') n.style.setProperty('text-decoration', 'none');
          }
          n = n.parentNode;
        }
      });
    };

    // 提取自定义包裹的通用函数，彻底解决换行问题
    const insertCustomSpan = (styleStr) => {
      if (sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const frag = range.extractContents();
      const span = document.createElement('span');

      // 只用 inline，加上 box-decoration-break 保证长文字换行时下划线依然连贯
      span.style.cssText = `display: inline; box-decoration-break: clone; -webkit-box-decoration-break: clone; ${styleStr}`;

      span.appendChild(frag);

      range.insertNode(span);

      // 恢复选中状态
      const newRange = document.createRange();
      newRange.selectNodeContents(span);
      sel.removeAllRanges();
      sel.addRange(newRange);
      ctx.savedRange = newRange.cloneRange();
    };

    if (command === 'foreColor') document.execCommand('foreColor', false, value);
    else if (command === 'hiliteColor') document.execCommand('hiliteColor', false, value);
    else if (command === 'bold') document.execCommand('bold', false, null);
    else if (command === 'italic') document.execCommand('italic', false, null);
    else if (command === 'underline') document.execCommand('underline', false, null);
    else if (command === 'removeFormat') document.execCommand('removeFormat', false, null);
    else if (command === 'insertHTML') document.execCommand('insertHTML', false, value);

    // 各类划线样式通过原生节点包裹实现；先清旧线，确保新颜色独立生效
    else if (command.startsWith('mark-line-')) {
      clearExistingLineDecorations();
      if (command === 'mark-line-single') insertCustomSpan(`text-decoration: underline; text-decoration-color: ${value}; text-decoration-thickness: 2px;`);
      else if (command === 'mark-line-double') insertCustomSpan(`border-bottom: 3px double ${value}; padding-bottom: 2px;`);
      else if (command === 'mark-line-wave') insertCustomSpan(`text-decoration: underline wavy ${value}; text-decoration-skip-ink: none;`);
      else if (command === 'mark-line-dotted') insertCustomSpan(`border-bottom: 2px dotted ${value}; padding-bottom: 1px;`);
      else if (command === 'mark-line-thick') insertCustomSpan(`border-bottom: 3px solid ${value}; padding-bottom: 1px;`);
    }

    // 对象已接管：刷新 / 重画连线并自己压入全局历史，这里避免重复记步
    const handled = inObject && objectAfterFormat();
    syncActiveForm();
    saveExplainRange();
    queueSave();
    // 通知历史栈记录一次编辑操作
    if (!handled && typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
    requestAnimationFrame(() => updateFormatStatus());
  };


  // --- 颜色选择面板（精简版 + 收藏后置） ---

  const formatStatus = el('div', {
    style: {
      display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap',
      fontSize: '11px', color: 'var(--text-2)', padding: '2px 6px',
      borderLeft: '1px solid rgba(0,0,0,.1)', marginLeft: '4px', minHeight: '20px'
    }
  });

  // 剪切板状态展示区
  const clipboardStatus = el('div', {
    style: {
      display: 'inline-flex', alignItems: 'center', marginLeft: '8px',
      fontSize: '12px', color: 'var(--text-3)',
      borderLeft: '1px solid rgba(0,0,0,.1)', paddingLeft: '8px', flexShrink: '0',
      gap: '4px'
    }
  });

  const updateClipboardStatus = () => {
    clipboardStatus.innerHTML = '';
    const text = localStorage.getItem('kg_clipboard_text') || '';

    if (!text) {
      clipboardStatus.innerHTML = `<span style="opacity: 0.5;">📋 空</span>`;
      return;
    }

    const displayText = text.length > 6 ? text.substring(0, 6) + '…' : text;

    // 文本展示（点击直接弹窗查看完整内容）
    clipboardStatus.appendChild(el('span', {
      style: { color: 'var(--primary-dark)', cursor: 'pointer' },
      title: '点击查看完整内容',
      onClick: () => {
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

        const textareaEl = document.createElement('textarea');
        textareaEl.readOnly = true;
        textareaEl.style.cssText = 'width: 100%; height: 120px; padding: 8px; border-radius: 6px; border: 1px solid #ccc; font-size: 12px; resize: none; background: var(--bg); color: var(--text); outline: none; box-sizing: border-box; margin-bottom: 10px;';
        textareaEl.value = text;

        // 复制功能的实现
        const copyContent = () => {
          textareaEl.focus();
          textareaEl.select();
          textareaEl.setSelectionRange(0, 999999); // 兼容 iOS

          let success = false;
          try {
            success = document.execCommand('copy');
          } catch (e) {
            console.warn('execCommand 复制失败');
          }

          if (success) {
            toastSuccess('内容已复制！');
            localStorage.setItem('kg_clipboard_text', text);
          } else {
            toastError('复制失败，请长按文本手动复制');
          }
        };

        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', width: '90%', padding: '12px 16px', display: 'flex', flexDirection: 'column' } }, [
          el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } }, [
            el('h3', { text: '📋 剪切板完整内容', style: { fontSize: '14px', margin: 0 } })
          ]),
          textareaEl,
          // 底部按钮区域
          el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } }, [
            el('button', {
              class: 'btn btn-sm btn-primary', text: '复制',
              style: { padding: '4px 16px', fontSize: '12px', height: '28px', minHeight: '28px' },
              onClick: (e) => {
                e.preventDefault();
                // 执行原本的复制逻辑
                copyContent();
                // 复制完成后自动关闭面板
                mask.remove();
              }
            }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '取消',
              style: { padding: '4px 16px', fontSize: '12px', height: '28px', minHeight: '28px' },
              onClick: () => mask.remove()
            })
          ])
        ]);

        mask.appendChild(box);
        document.body.appendChild(mask);

        // 自动全选，方便直接 Ctrl+C
        setTimeout(() => {
          textareaEl.focus();
          textareaEl.select();
        }, 100);
      }
    }, [`📋 ${displayText}`]));

    // 小叉清空按钮
    clipboardStatus.appendChild(el('span', {
      text: '✖',
      style: { cursor: 'pointer', fontSize: '10px', color: 'var(--text-3)', marginLeft: '2px' },
      onClick: async (e) => {
        e.stopPropagation();
        if (await confirmBox({ title: '清空剪切板', message: '确定要清空剪切板内容吗？' })) {
          localStorage.removeItem('kg_clipboard_text');
          updateClipboardStatus();
          toastSuccess('剪切板已清空');
        }
      }
    }));
  };

  function updateFormatStatus() {
    requestAnimationFrame(() => {
      try {
        if (!formatStatus || !formatStatus.isConnected) return;
        formatStatus.innerHTML = '';

        const sel = window.getSelection();
        const inExplain = sel.rangeCount && ctx.activeEditor.contains(sel.anchorNode);
        const node = inExplain ? sel.anchorNode : explainInput;

        const elNode = node.nodeType === 1 ? node : node.parentElement;
        const cs = window.getComputedStyle(elNode || explainInput);

        const fs = Math.round(parseFloat(cs.fontSize) || 15);
        const lh = cs.lineHeight === 'normal' ? '默认' : (parseFloat(cs.lineHeight) / fs).toFixed(2);
        const ta = cs.textAlign || 'left';
        const taMap = { left: '左', center: '中', right: '右', justify: '两端' };

        const chip = (txt) => el('span', {
          text: txt,
          style: { background: 'rgba(142,202,230,.18)', color: 'var(--primary-dark)', padding: '1px 6px', borderRadius: '10px', whiteSpace: 'nowrap' }
        });

        formatStatus.appendChild(chip(`${fs}px`));
        formatStatus.appendChild(chip(`行距 ${lh}`));
        formatStatus.appendChild(chip(`对齐 ${taMap[ta] || '左'}`));
      } catch (e) {
        //捕获异常，防止触发系统级错误弹窗
        console.warn('刷新状态栏时被忽略的小错误:', e);
      }
    });
  }

  function renderChips(texts) {
    texts.forEach(txt => {
      formatStatus.appendChild(el('span', {
        text: txt,
        style: {
          background: txt.includes('—') ? 'rgba(255,209,102,.25)' : 'rgba(142,202,230,.18)',
          color: txt.includes('—') ? '#B8860B' : 'var(--primary-dark)',
          padding: '1px 6px', borderRadius: '10px', whiteSpace: 'nowrap'
        }
      }));
    });
  }

  // ============ 构造共享 api 并初始化两个功能工厂 ============
  const api = {
    el, clear, debounce, store, ctx, icons, createToolBtn,
    execFormat, showPanelAtBtn, closePanels, updateFormatStatus,
    updateClipboardStatus, renderChips, toolbarInner, toolbarWrapper,
    formatStatus, clipboardStatus, fontSizePanel, lineHeightPanel, themePanel,
    copyBtn, toastSuccess, toastError, confirmBox, fmtDate, dbPut, dbAll, isMobile,
  };
  const panels = createPanelBuilders(api);
  // 颜色收藏的真正实现（读写 kg_fav_colors）在 panels 里。挖空 / 引用 / 符号这些内容面板
  // 也要用，必须在 createContentOps 拆包前补进共享 api；
  // 否则 api.getFavoriteColors 是 undefined → 「系统级错误: getFavoriteColors is not a function」。
  Object.assign(api, {
    getFavoriteColors: panels.getFavoriteColors,
    saveFavoriteColors: panels.saveFavoriteColors,
    addFavoriteColor: panels.addFavoriteColor,
    removeFavoriteColors: panels.removeFavoriteColors,
    hexToRgba: panels.hexToRgba,
    openFavoriteManager: panels.openFavoriteManager,
    openNativeColorPicker: panels.openNativeColorPicker
  });
  const content = createContentOps(api);
  const { btnFont, btnLine, btnAlign, btnTheme,
    alignmentPanel, colorPanel, symbolPanel } = panels;
  const { quoteBtn, maskBtn, formulaBtn, selectAllBtn } = content;

  // ============ 组装按钮（保持原始 UI 顺序）============

  // 精简模式不放「字号前面的工具」（复制/粘贴/剪切/缩进/格式刷/打乱/引用/挖空/公式）
  if (!lite) {
    // 把这组按钮放进左侧滚动区（顺序：复制 → 粘贴 → 剪切 → 缩进 → 格式刷 → 引用 → 挖空 → 公式）
    toolbarInner.appendChild(copyBtn);
    toolbarInner.appendChild(pasteBtn);
    toolbarInner.appendChild(cutBtn);
    toolbarInner.appendChild(indentBtn);
    toolbarInner.appendChild(formatPainterBtn);
    toolbarInner.appendChild(shuffleBtn);
    toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));
    toolbarInner.appendChild(quoteBtn);
    toolbarInner.appendChild(maskBtn);
    toolbarInner.appendChild(formulaBtn);
  }


  // ================== 组装 Header ==================
  // 1. 把包含（复制、引用、挖空、公式、加粗...等）的 toolbarInner 塞进去
  toolbarHeader.appendChild(toolbarInner);

  // 2. 给外层容器加相对定位和右内边距，防止长按钮被挡住
  toolbarWrapper.style.position = 'relative';
  toolbarWrapper.style.paddingRight = '24px';

  // 3. 用一个绝对定位的包裹层，把箭头死死锁在右上角
  const toggleWrap = el('div', {
    style: {
      position: 'absolute',
      top: '4px',
      right: '4px',
      zIndex: '10',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center'
    }
  }, [toggleToolbarBtn]);

  toolbarHeader.appendChild(toggleWrap);
  toolbarWrapper.appendChild(toolbarHeader);

  // 先定义 btnSymbol
  const symbolIconSvg = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
  let btnSymbol = createToolBtn(symbolIconSvg, '插入形状/符号', () => showPanelAtBtn(symbolPanel, btnSymbol, panels.buildSymbolPanel, 'symbol'));

  // 5. 渲染工具栏按钮（按正确顺序组装）
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  // 字号 / 行距 / 对齐 / 主题 四个按钮集中到加粗按钮前面。
  [btnFont, btnLine, btnAlign, btnTheme].forEach(b => toolbarInner.appendChild(b));

  toolbarInner.appendChild(createToolBtn(icons.bold, '加粗', () => execFormat('bold')));
  toolbarInner.appendChild(createToolBtn(icons.italic, '斜体', () => execFormat('italic')));

  // 插入形状按钮（因为上面已经 let 定义了，这里直接 append 不会报错）
  toolbarInner.appendChild(btnSymbol);

  // 【正确初始化：先定义，再塞入】
  // 后三个共用 colorPanel 这一个 DOM，所以必须给不同的内容 key，
  // 否则在「文字修饰」开着时点「文字颜色」会被当成同一个按钮而直接关掉。
  let btnDeco = createToolBtn(icons.underline, '文字修饰 (下划线/线条)', () => showPanelAtBtn(colorPanel, btnDeco, panels.buildTextDecoPanel, 'deco'));
  let btnColor = createToolBtn(icons.color, '文字颜色', () => showPanelAtBtn(colorPanel, btnColor, panels.buildColorPanel('foreColor'), 'color'));
  let btnHighLight = createToolBtn(icons.highlight, '背景高亮', () => showPanelAtBtn(colorPanel, btnHighLight, panels.buildColorPanel('hiliteColor'), 'highlight'));

  toolbarInner.appendChild(btnDeco);
  toolbarInner.appendChild(btnColor);
  toolbarInner.appendChild(btnHighLight);

  // 撤销/重做或失焦后 getLastPicked() 可能为空，按顺序在活动框/内容/解释里找含目标对象的编辑框
  const pickEditorWith = (sel) => {
    for (const e of [ctx.activeEditor, ctx.contentInput, ctx.explainInput]) {
      if (e && e.querySelector && e.querySelector(sel)) return e;
    }
    return null;
  };
  // 调整表格：所有富文本编辑器共用；点选表格后控制条上也有「✎ 编辑表格」入口
  if (!lite) {
    toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));
    toolbarInner.appendChild(createToolBtn(
      `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="3" y1="10" x2="21" y2="10"></line><line x1="3" y1="15" x2="21" y2="15"></line><line x1="9" y1="4" x2="9" y2="20"></line><line x1="15" y1="4" x2="15" y2="20"></line></svg>`,
      '调整表格', () => {
        // 优先用最近点选的表格对象（点选后选区可能仍停在题干，按选区找会找错编辑器）
        const picked = getLastPicked();
        if (picked && picked.tagName === 'TABLE' && picked.matches('table.kg-ocr-table')) {
          openTableEditor(picked.closest('.rich-text-editor') || ctx.explainInput || ctx.contentInput, picked);
          return;
        }
        let editor = ctx.explainInput || ctx.contentInput;
        try {
          const sel = window.getSelection();
          if (sel && sel.rangeCount) {
            const n = sel.getRangeAt(0).startContainer;
            const p = n && (n.nodeType === 1 ? n : n.parentElement);
            const hit = p && p.closest('[contenteditable="true"]');
            if (hit) editor = hit;
          }
        } catch (_) { }
        if (!editor || !editor.querySelector('table.kg-ocr-table')) {
          const found = pickEditorWith('table.kg-ocr-table');
          if (found) editor = found;
        }
        openTableEditor(editor);
      }
    ));
    toolbarInner.appendChild(createToolBtn(
      `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><circle cx="5" cy="6" r="2"></circle><circle cx="19" cy="6" r="2"></circle><circle cx="12" cy="18" r="2"></circle><line x1="6.5" y1="7.5" x2="11" y2="16.5"></line><line x1="17.5" y1="7.5" x2="13" y2="16.5"></line></svg>`,
      '编辑关系图', () => {
        const picked = getLastPicked();
        if (picked && picked.matches && picked.classList.contains('kg-graph')) {
          openGraphEditor(picked.closest('.rich-text-editor') || ctx.explainInput || ctx.contentInput, picked);
          return;
        }
        let editor = ctx.explainInput || ctx.contentInput;
        try {
          const sel = window.getSelection();
          if (sel && sel.rangeCount) {
            const n = sel.getRangeAt(0).startContainer;
            const p = n && (n.nodeType === 1 ? n : n.parentElement);
            const hit = p && p.closest('[contenteditable="true"]');
            if (hit) editor = hit;
          }
        } catch (_) { }
        if (!editor || !editor.querySelector('.kg-graph')) {
          const found = pickEditorWith('.kg-graph');
          if (found) editor = found;
        }
        openGraphEditor(editor);
      }
    ));
  }

  // ================== 搜索/替换 … 清空全部 这 7 个按钮，整体挪到「背景高亮」后面 ==================
  // ================== 把外部传进来的 3 个按钮加进来 ==================
  if (extraButtons && extraButtons.length > 0) {
    // 1. 先加一条细分割线，与前面的排版按钮隔开
    toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

    // 2. 把 搜索/替换、插入双向链接、连接管理 依次加进去
    extraButtons.forEach(btn => toolbarInner.appendChild(btn));
  }

  // 分隔线
  if (!lite) toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  toolbarInner.appendChild(createToolBtn(icons.undo, '撤销', () => { window.doUndoGlobal(); }));
  toolbarInner.appendChild(createToolBtn(icons.redo, '重做', () => { window.doRedoGlobal(); }));
  // 清格式：精简模式也要保留（标注/草稿面板需要）
  toolbarInner.appendChild(el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: lite ? '0 3px' : '0 6px', fontSize: lite ? '11px' : '12px', color: 'var(--text-2)', height: lite ? '25px' : '32px', display: 'flex', alignItems: 'center' },
    title: '清格式',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => execFormat('removeFormat')
  }, [
    el('span', { innerHTML: icons.clear, style: { display: 'flex', marginRight: lite ? '2px' : '4px' } }),
    el('span', { text: '清格式' })
  ]));

  // 清空选中：只删除当前选中的文字（range 在弹窗打开前已克隆捕获）
  const clearSelectedText = (range) => {
    const ed = ctx.activeEditor;
    if (!ed) return;
    if (!range || range.collapsed || !range.toString()) {
      toastError('请先选中要清空的文字');
      return;
    }
    try {
      range.deleteContents();
      const sel = window.getSelection();
      if (sel) {
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (e) {
      return toastError('清空选中文字失败');
    }
    if (ctx.form) {
      if (ed === contentInput) ctx.form.content = ed.innerHTML;
      else if (ed === explainInput) ctx.form.explanation = ed.innerHTML;
    }
    if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
    if (typeof ctx.queueSave === 'function') ctx.queueSave();
    if (ctx.pushHistory) ctx.pushHistory();
  };

  // 清空全部：清空当前输入框的全部文字和样式
  const clearAllText = () => {
    const ed = ctx.activeEditor;
    if (!ed) return;
    ed.innerHTML = '';
    if (ctx.form) {
      if (ed === contentInput) ctx.form.content = '';
      else if (ed === explainInput) ctx.form.explanation = '';
    }
    ed.style.removeProperty('font-size');
    if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
    if (typeof ctx.queueSave === 'function') ctx.queueSave();
    if (ctx.pushHistory) ctx.pushHistory();
  };

  // 清空全文按钮：精简模式不放（标记面板只留便于选中标记的工具）
  if (!lite) toolbarInner.appendChild(createToolBtn(icons.eraseAll, '清空（选中 / 全部）', async () => {
    const ed = ctx.activeEditor;
    // 打开弹窗前先捕获选区，避免点击弹窗后选区丢失
    let capturedRange = null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && ed) {
      const r = sel.getRangeAt(0);
      if (ed.contains(r.startContainer) && ed.contains(r.endContainer)) capturedRange = r.cloneRange();
    }
    if ((!capturedRange || capturedRange.collapsed) && ctx.savedRange && ed) {
      try {
        const r = ctx.savedRange;
        if (ed.contains(r.startContainer) && ed.contains(r.endContainer)) capturedRange = r.cloneRange();
      } catch (e) { }
    }

    const choice = await confirmBox({
      title: '清空文字',
      message: '「清空选中」只删除当前选中的文字；「清空全部」会清空当前输入框的全部文字和样式（下一步还会再确认）。',
      confirmText: '清空全部',
      cancelText: '取消',
      extra: { label: '清空选中', value: 'selected' }
    });
    if (choice === 'selected') { clearSelectedText(capturedRange); return; }
    if (choice !== true) return;

    const ok = await confirmBox({
      title: '清空全部',
      message: '⚠️ 确定要清空当前输入框的所有文字和样式吗？',
      confirmText: '清空',
      cancelText: '取消',
      danger: true
    });
    if (ok) clearAllText();
  }));

  // 分隔符
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  // ☑️ 智能选择（全选 / 按句 / 按字数）：所有模式都显示，插到工具栏最前面（标注/草稿面板也要用）
  if (selectAllBtn) toolbarInner.insertBefore(selectAllBtn, toolbarInner.firstChild);

  // 精简模式不放复制 / 剪贴板状态（字号前面的工具）
  if (!lite) {
    // 再把复制按钮插到全选按钮的后面
    if (typeof copyBtn !== 'undefined' && copyBtn) {
      toolbarInner.insertBefore(copyBtn, selectAllBtn ? selectAllBtn.nextSibling : toolbarInner.firstChild);
    }
    updateClipboardStatus();
    toolbarInner.appendChild(clipboardStatus);
  }
  // 字号/行距/对齐状态显示在剪切板显示之后
  toolbarInner.appendChild(formatStatus);

  // 选区变化 / 输入时刷新状态
  document.addEventListener('selectionchange', updateFormatStatus, { signal: docSignal });

  explainInput.addEventListener('input', () => {
    // 在此处统一清理空壳，保证每次打字/删除都能生效
    let hasEmptyLink = false;
    ctx.activeEditor.querySelectorAll('.editor-link').forEach(linkEl => {
      if (!linkEl.textContent.trim()) {
        linkEl.remove(); // 彻底扬掉空壳
        hasEmptyLink = true;
      }
    });

    if (hasEmptyLink) {
      syncActiveForm();
      saveExplainRange();
      queueSave();
    }

    // 检测是否输入了 [[
    const sel = window.getSelection();
    if (sel.rangeCount && sel.getRangeAt(0).collapsed) {
      const range = sel.getRangeAt(0);
      const textNode = range.startContainer;
      if (textNode.nodeType === Node.TEXT_NODE) {
        const textBefore = textNode.textContent.slice(0, range.startOffset);
        if (textBefore.endsWith('[[')) {
          // 删掉输入的两个括号
          range.setStart(textNode, range.startOffset - 2);
          range.deleteContents();

          // 通过 ctx 去调用外部传进来的按钮
          if (ctx.linkBtn) {
            ctx.linkBtn.click();
          }
        }
      }
    }

    updateFormatStatus();
  });

  // 首次渲染后刷新一次
  setTimeout(updateFormatStatus, 100);

  // 解释框专属的相机按钮
  const explainOcrBtn = el('button', {
    class: 'btn btn-ghost', title: '导入图片/识别到解释',
    style: { padding: '8px', fontSize: '18px', borderRadius: '10px', background: 'rgba(142,202,230,.15)', height: '44px', flexShrink: '0' },
    text: '📷',
    onMousedown: (e) => e.preventDefault(), // 防止富文本失焦
    onClick: (e) => {
      e.preventDefault();
      saveExplainRange();
      showImageSourceSheet(explainInput, true); // 绑定解释框，并传入 true
    }
  });


  return { wrapper: toolbarWrapper, explainOcrBtn, execFormat, closePanels, panels };
}
