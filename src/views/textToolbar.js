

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


// ===================================================================
// 承载 "文字解释" 那一列富文本工具栏的全部构建与交互逻辑。
// buildTextToolbar(ctx) 通过 ctx 注入主文件里仍留在 renderEditPoint
// 作用域中的可变状态(getter/setter)与函数, 保证闭包不丢失。
// ===================================================================

// ==================== 通用颜色收藏管理弹窗 ====================
function openGlobalFavColorManager() {
  let selected = new Set();
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

  const renderManager = () => {
    mask.innerHTML = '';
    const box = el('div', { class: 'confirm-box', style: { maxWidth: '280px', padding: '12px 16px' } });
    box.appendChild(el('h3', { text: '⭐ 管理收藏颜色', style: { fontSize: '14px', margin: '0 0 10px 0', color: 'var(--text)' } }));

    let favColors = [];
    try { favColors = JSON.parse(localStorage.getItem('kg_fav_colors') || '[]'); } catch (e) { }

    const list = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 24px)', gap: '6px', marginBottom: '12px', justifyContent: 'start' } });

    if (favColors.length === 0) {
      list.appendChild(el('div', { text: '暂无收藏颜色', style: { gridColumn: '1 / -1', textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '10px 0' } }));
    } else {
      favColors.forEach((c) => {
        const hex = typeof c === 'string' ? c : c.hex;
        const isSel = selected.has(hex);
        list.appendChild(el('div', {
          style: {
            width: '24px', height: '24px', background: hex === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : hex,
            borderRadius: '4px', cursor: 'pointer',
            border: isSel ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
            position: 'relative', boxSizing: 'border-box'
          },
          onClick: () => { if (isSel) selected.delete(hex); else selected.add(hex); renderManager(); }
        }, [
          isSel ? el('span', {
            text: '✓', style: { position: 'absolute', top: '-4px', right: '-4px', background: 'var(--primary)', color: '#fff', borderRadius: '50%', width: '12px', height: '12px', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center' }
          }) : null
        ]));
      });
    }
    box.appendChild(list);

    const actionRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } }, [
      el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { favColors.forEach(c => selected.add(typeof c === 'string' ? c : c.hex)); renderManager(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { selected.clear(); renderManager(); } }),
        el('button', {
          class: 'btn btn-sm btn-danger', text: `删除(${selected.size})`, style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => {
            if (selected.size === 0) return;
            const newList = favColors.filter(c => !selected.has(typeof c === 'string' ? c : c.hex));
            localStorage.setItem('kg_fav_colors', JSON.stringify(newList));
            selected.clear(); renderManager();
            // 刷新底下的面板（如果它开着的话）
            document.querySelectorAll('.edit-point-panel').forEach(p => {
              if (p.style.display === 'flex') p.dispatchEvent(new Event('refresh-req'));
            });
          }
        }),
      ]),
      el('button', { class: 'btn btn-sm btn-primary', text: '完成', style: { padding: '2px 12px', fontSize: '12px', minHeight: '24px' }, onClick: () => mask.remove() })
    ]);

    box.appendChild(actionRow);
    mask.appendChild(box);
  };

  renderManager();
  document.body.appendChild(mask);
}

export function buildTextToolbar(ctx, extraButtons = []) {
  const { explainInput, contentInput, docSignal, entityId, queueSave, saveExplainRange, syncActiveForm, showImageSourceSheet } = ctx;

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
      style: { padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '32px', height: '32px', touchAction: 'manipulation' },
      title: title,
      onPointerdown: (e) => { e.preventDefault(); isLongPressed = false; pressTimer = setTimeout(() => { isLongPressed = true; showTooltip(); }, 400); },
      onPointerup: (e) => { clearTimeout(pressTimer); if (navigator.vibrate) navigator.vibrate(0); setTimeout(hideTooltip, 1000); },
      onPointerleave: () => { clearTimeout(pressTimer); hideTooltip(); },
      onPointermove: (e) => { clearTimeout(pressTimer); hideTooltip(); },
      onClick: (e) => { clearTimeout(pressTimer); hideTooltip(); if (isLongPressed) { isLongPressed = false; return; } onClick(); }
    });
    b.innerHTML = svg;
    b.style.webkitTouchCallout = 'none';
    b.style.userSelect = 'none';
    return b;
  };

  // ==================== 文字格式工具栏 ====================
  const toolbarWrapper = el('div', {
    style: {
      display: 'flex', flexDirection: 'column', width: '100%',
      marginBottom: '0', background: 'var(--bg)', padding: '6px',
      borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)',
      boxSizing: 'border-box', position: 'relative'
    }
  });
  const toolbarHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', flexWrap: 'wrap', gap: '4px' } });
  const toolbarInner = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center', flex: '1' } });

  let isToolbarExpanded = true;

  // ================== 复制按钮 ==================
  const copyBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '📋',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '复制',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      ctx.activeEditor.focus();
      const sel = window.getSelection();
      if (ctx.savedRange) { sel.removeAllRanges(); sel.addRange(ctx.savedRange); }

      // 在弹窗打开前，立刻把纯文本和 HTML 缓存下来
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

      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      const box = el('div', { class: 'confirm-box', style: { maxWidth: '340px', width: '90%', padding: '20px', textAlign: 'center' } }, [
        el('h3', { text: '选择复制格式', style: { marginBottom: '16px', fontSize: '16px' } }),
        el('div', { style: { display: 'flex', gap: '12px', justifyContent: 'center' } }, [
          // 纯文本复制
          el('button', {
            class: 'btn btn-ghost', text: '纯文本',
            style: { flex: '1', padding: '12px' },
            onClick: () => {
              navigator.clipboard.writeText(plainText)
                .then(() => {
                  toastSuccess(sel.isCollapsed ? '全框已复制' : '选中文字已复制');
                  localStorage.setItem('kg_clipboard_text', plainText);
                  if (typeof updateClipboardStatus === 'function') updateClipboardStatus();
                })
                .catch(() => toastError('复制失败'));
              mask.remove();
            }
          }),
          // 带格式复制
          el('button', {
            class: 'btn btn-primary', text: '带格式文本',
            style: { flex: '1', padding: '12px' },
            onClick: () => {
              try {
                const tempDiv = document.createElement('div');
                tempDiv.innerHTML = htmlText;
                tempDiv.style.position = 'fixed';
                tempDiv.style.left = '-9999px';
                document.body.appendChild(tempDiv);

                const range = document.createRange();
                range.selectNodeContents(tempDiv);
                const newSel = window.getSelection();
                newSel.removeAllRanges();
                newSel.addRange(range);

                const success = document.execCommand('copy');
                newSel.removeAllRanges();
                document.body.removeChild(tempDiv);

                if (success) {
                  toastSuccess('带格式文本已复制');
                  localStorage.setItem('kg_clipboard_text', plainText);
                  if (typeof updateClipboardStatus === 'function') updateClipboardStatus();
                } else {
                  toastError('复制失败');
                }
              } catch (err) {
                toastError('复制失败');
                console.error(err);
              }
              mask.remove();
            }
          })
        ]),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { marginTop: '16px', width: '100%' },
          onClick: () => mask.remove()
        })
      ]);
      mask.appendChild(box);
      document.body.appendChild(mask);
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
        range.deleteContents();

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

      const box = el('div', { class: 'confirm-box', style: { maxWidth: '280px', padding: '12px 16px', textAlign: 'center' } }, [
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
              // 全部改用 ctx 来获取，防止 undefined 报错
              const editor = ctx.activeEditor || (typeof activeEditor !== 'undefined' ? activeEditor : null);
              if (!editor) return toastError('未找到活动输入框');

              editor.focus();
              const sel = window.getSelection();
              const rng = ctx.savedRange || (typeof savedRange !== 'undefined' ? savedRange : null);

              if (rng && editor.contains(rng.startContainer)) {
                sel.removeAllRanges();
                sel.addRange(rng);
              }

              const spaces = '\u3000'.repeat(count);
              document.execCommand('insertText', false, spaces);

              // 同步数据
              if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
              if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
              if (typeof ctx.queueSave === 'function') ctx.queueSave();

              // 存历史记录
              if (ctx.pushHistory) ctx.pushHistory();
              else if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();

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

  // ================== 2. 粘贴按钮 ==================
  const pasteBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '📥',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' }, title: '粘贴',
    onMousedown: (e) => e.preventDefault(),
    onClick: async () => {
      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      let cleanMode = 'all';

      const box = el('div', { class: 'confirm-box', style: { maxWidth: '340px', padding: '16px', textAlign: 'center' } }, [
        el('h3', { text: '选择粘贴格式', style: { fontSize: '15px', marginBottom: '16px' } }),

        // 核心按钮区
        el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginBottom: '4px' } }, [
          el('button', {
            class: 'btn btn-sm btn-primary', text: '带格式粘贴',
            style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
            onClick: async () => {
              mask.remove();
              try {
                const items = await navigator.clipboard.read();
                for (const item of items) {
                  if (item.types.includes('text/html')) {
                    const blob = await item.getType('text/html');
                    const html = await blob.text();
                    ctx.activeEditor.focus();
                    const sel = window.getSelection();
                    if (!sel.rangeCount || !ctx.activeEditor.contains(sel.anchorNode)) {
                      if (ctx.savedRange) { sel.removeAllRanges(); sel.addRange(ctx.savedRange); }
                    }
                    document.execCommand('insertHTML', false, html);
                    syncActiveForm(); saveExplainRange(); queueSave(); toastSuccess('已带格式粘贴');
                    return;
                  }
                }
                toastError('剪贴板中没有带格式的内容');
              } catch (err) { toastError('当前浏览器不支持读取剪贴板'); }
            }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '纯文本粘贴',
            style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
            onClick: async () => {
              mask.remove();
              try {
                const text = await navigator.clipboard.readText();
                if (!text) return toastError('剪贴板为空');
                ctx.activeEditor.focus();

                let finalText = text;
                if (cleanMode === 'space') finalText = text.replace(/\s+/g, ' ').trim();
                if (cleanMode === 'newline') finalText = text.replace(/[\r\n]+/g, '');
                if (cleanMode === 'all') finalText = text.replace(/\s+/g, '').trim();

                const sel = window.getSelection();
                if (sel.rangeCount > 0) {
                  const range = sel.getRangeAt(0);
                  range.deleteContents();
                  const textNode = document.createTextNode(finalText);
                  range.insertNode(textNode);
                  range.setStartAfter(textNode);
                  range.collapse(true);
                  sel.removeAllRanges();
                  sel.addRange(range);
                } else {
                  ctx.activeEditor.appendChild(document.createTextNode(finalText));
                }

                syncActiveForm(); saveExplainRange(); queueSave();
                toastSuccess(cleanMode === 'none' ? '已纯文本粘贴' : '已粘贴（已净化）');
              } catch (err) { toastError('当前浏览器不支持读取剪贴板'); }
            }
          })
        ]),

        // 把取消按钮移到纯文本粘贴的下面
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginBottom: '12px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '取消',
            style: { padding: '4px 12px', fontSize: '12px', color: 'var(--text-3)', minHeight: '24px' },
            onClick: () => mask.remove()
          })
        ]),

        el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginBottom: '12px' } }),
        el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '8px', textAlign: 'left' }, text: '✨ 深度净化（仅影响纯文本粘贴）：' }),

        // 净化选项区
        el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center' } }, [
          el('label', { style: { flex: '1 0 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)' } }, [
            el('input', { type: 'radio', name: 'cleanMode', value: 'none', onChange: () => cleanMode = 'none' }), '保留空格、换行'
          ]),
          el('label', { style: { flex: '1 0 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)' } }, [
            el('input', { type: 'radio', name: 'cleanMode', value: 'space', onChange: () => cleanMode = 'space' }), '仅去空格'
          ]),
          el('label', { style: { flex: '1 0 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)' } }, [
            el('input', { type: 'radio', name: 'cleanMode', value: 'newline', onChange: () => cleanMode = 'newline' }), '仅去换行'
          ]),
          el('label', { style: { flex: '1 0 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)' } }, [
            el('input', { type: 'radio', name: 'cleanMode', value: 'all', checked: true, onChange: () => cleanMode = 'all' }), '彻底净化'
          ])
        ])
      ]);
      mask.appendChild(box); document.body.appendChild(mask);
    }
  });

  // ================== 4. 格式刷 ==================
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

  // ② 引用块（支持内容/解释分区独立管理）
  const quoteBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '❝',
    style: { padding: '0 6px', fontSize: '16px', color: 'var(--text-2)', flexShrink: '0' },
    title: '引用块',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const existingPanel = document.getElementById('quote-panel');
      if (existingPanel) { existingPanel.remove(); return; }
      if (typeof closePanels === 'function') closePanels();

      const sel = window.getSelection();
      let savedQuoteRange = null;
      if (sel.rangeCount > 0 && !sel.isCollapsed && ctx.activeEditor.contains(sel.anchorNode)) {
        savedQuoteRange = sel.getRangeAt(0).cloneRange();
      }

      const isTargetContent = (ctx.activeEditor === contentInput);
      const targetName = isTargetContent ? '内容' : '解释';

      const quotePanel = el('div', {
        id: 'quote-panel', class: 'edit-point-panel',
        style: {
          display: 'flex', position: 'fixed', zIndex: '99999', background: 'var(--card)',
          padding: '8px', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
          flexDirection: 'column', width: '240px', gap: '6px', border: '1px solid rgba(0,0,0,.08)'
        }
      });

      quotePanel.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('span', { text: '❝ 引用块', style: { fontSize: '12px', fontWeight: '600', color: 'var(--text)' } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', color: 'var(--text-3)' }, onClick: (e) => { e.stopPropagation(); quotePanel.remove(); } })
      ]));
      document.body.appendChild(quotePanel);

      const rect = quoteBtn.getBoundingClientRect();
      quotePanel.style.top = (rect.bottom + 8) + 'px';
      let left = rect.left;
      if (left + 240 > window.innerWidth) left = window.innerWidth - 250;
      quotePanel.style.left = left + 'px';

      setTimeout(() => {
        document.addEventListener('pointerdown', function closeQuotePanel(ev) {
          if (!quotePanel.contains(ev.target) && ev.target !== quoteBtn && !quoteBtn.contains(ev.target)) {
            quotePanel.remove();
            document.removeEventListener('pointerdown', closeQuotePanel);
          }
        });
      }, 10);

      // ================= 1. 添加引用 =================
      if (savedQuoteRange) {
        quotePanel.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold' }, text: `应用到 [${targetName}]` }));
        quotePanel.appendChild(el('button', {
          class: 'btn btn-sm btn-primary', text: '添加为引用块',
          style: { width: '100%', fontSize: '12px', padding: '0', height: '26px', minHeight: 'auto' },
          onClick: () => {
            const range = savedQuoteRange.cloneRange();
            const blockquote = document.createElement('blockquote');
            blockquote.style.cssText = 'border-left: 4px solid #ccc; margin: 8px 0; padding: 4px 12px; color: #666; background: rgba(0,0,0,0.03); border-radius: 0 4px 4px 0; font-size: 14px; display: block;';
            blockquote.appendChild(range.extractContents());
            range.insertNode(blockquote);
            syncActiveForm(); queueSave(); quotePanel.remove();
          }
        }));
      } else {
        quotePanel.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-3)', textAlign: 'center', padding: '4px 0' }, text: `请先在 [${targetName}] 中选中文字` }));
      }

      // ================= 2. 引用列表 =================
      quotePanel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '2px', paddingTop: '4px' } }));
      const listWrap = el('div');
      quotePanel.appendChild(listWrap);

      let isOverallExpanded = false;
      let isContentExpanded = false;
      let isExplainExpanded = false;
      const selectedContentQuotes = new Set();
      const selectedExplainQuotes = new Set();

      function renderQuoteList() {
        listWrap.innerHTML = '';
        const contentBlocks = Array.from(contentInput.querySelectorAll('blockquote'));
        const explainBlocks = Array.from(explainInput.querySelectorAll('blockquote'));
        const totalCount = contentBlocks.length + explainBlocks.length;

        const header = el('div', { style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)' } }, [
          el('span', { text: `当前引用总计 (${totalCount})` }),
          el('span', { text: isOverallExpanded ? '▾' : '▸' })
        ]);
        header.onclick = (e) => { e.stopPropagation(); isOverallExpanded = !isOverallExpanded; renderQuoteList(); };
        listWrap.appendChild(header);

        if (!isOverallExpanded) return;
        if (totalCount === 0) {
          listWrap.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--text-3)', padding: '2px 0', textAlign: 'center' }, text: '当前暂无引用块' }));
          return;
        }

        const renderBlockGroup = (title, blocks, isExpanded, selectedSet, toggleExpand) => {
          if (blocks.length === 0) return;

          const groupWrap = el('div', { style: { marginTop: '4px', borderBottom: '1px solid rgba(0,0,0,0.04)', paddingBottom: '4px' } });

          const groupHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '11px', color: 'var(--primary-dark)', fontWeight: 'bold' } }, [
            el('span', { text: `【${title}】 (${blocks.length})` }),
            el('span', { text: isExpanded ? '▾' : '▸', style: { fontSize: '12px' } })
          ]);
          groupHeader.onclick = (e) => { e.stopPropagation(); toggleExpand(); renderQuoteList(); };
          groupWrap.appendChild(groupHeader);

          if (!isExpanded) { listWrap.appendChild(groupWrap); return; }

          const toolbar = el('div', { style: { display: 'flex', gap: '4px', margin: '2px 0 4px 0', flexWrap: 'wrap' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); blocks.forEach(b => selectedSet.add(b)); renderQuoteList(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); selectedSet.clear(); renderQuoteList(); } }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: `删除(${selectedSet.size})`, style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto', color: selectedSet.size > 0 ? 'var(--danger)' : 'var(--text-3)' }, onClick: (e) => {
                e.stopPropagation();
                if (selectedSet.size === 0) return;
                selectedSet.forEach(quoteEl => {
                  if (quoteEl.parentNode) {
                    const frag = document.createDocumentFragment();
                    while (quoteEl.firstChild) { frag.appendChild(quoteEl.firstChild); }
                    quoteEl.parentNode.replaceChild(frag, quoteEl);
                  }
                });
                selectedSet.clear(); syncActiveForm(); queueSave(); renderQuoteList();
              }
            })
          ]);
          groupWrap.appendChild(toolbar);

          const listBox = el('div', { style: { maxHeight: '80px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
          blocks.forEach((b) => {
            const isSelected = selectedSet.has(b);
            listBox.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '2px 4px', borderRadius: '4px', background: isSelected ? 'rgba(142,202,230,0.2)' : 'transparent', cursor: 'pointer' }, onClick: (e) => { e.stopPropagation(); if (isSelected) selectedSet.delete(b); else selectedSet.add(b); renderQuoteList(); } }, [
              el('input', { type: 'checkbox', checked: isSelected, style: { pointerEvents: 'none', margin: '0' } }),
              el('div', { style: { width: '3px', height: '12px', background: '#ccc', borderRadius: '2px' } }),
              el('span', { text: b.textContent.substring(0, 15) || '(空)', style: { fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '1' } })
            ]));
          });
          groupWrap.appendChild(listBox);
          listWrap.appendChild(groupWrap);
        };

        renderBlockGroup('内容区', contentBlocks, isContentExpanded, selectedContentQuotes, () => { isContentExpanded = !isContentExpanded; });
        renderBlockGroup('解释区', explainBlocks, isExplainExpanded, selectedExplainQuotes, () => { isExplainExpanded = !isExplainExpanded; });
      }
      renderQuoteList();
    }
  });

  // ③ 挖空遮挡（紧凑版 + 折叠颜色管理 + 分区遮挡列表）
  const maskBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '⬛',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '挖空/遮挡',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const sel = window.getSelection();
      let savedMaskRange = null;
      if (sel.rangeCount > 0 && !sel.isCollapsed && ctx.activeEditor.contains(sel.anchorNode)) {
        savedMaskRange = sel.getRangeAt(0).cloneRange();
      }

      const existingPanel = document.getElementById('mask-panel');
      if (existingPanel) { existingPanel.remove(); return; }
      if (typeof closePanels === 'function') closePanels();

      const isTargetContent = (ctx.activeEditor === contentInput);
      const targetName = isTargetContent ? '内容' : '解释';

      const maskPanel = el('div', {
        id: 'mask-panel', class: 'edit-point-panel',
        style: {
          display: 'flex', position: 'fixed', zIndex: '99999', background: 'var(--card)',
          padding: '8px', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
          flexDirection: 'column', width: '240px', gap: '6px', border: '1px solid rgba(0,0,0,.08)'
        }
      });
      document.body.appendChild(maskPanel);

      const rect = maskBtn.getBoundingClientRect();
      maskPanel.style.top = (rect.bottom + 8) + 'px';
      let left = rect.left;
      if (left + 240 > window.innerWidth) left = window.innerWidth - 250;
      maskPanel.style.left = left + 'px';

      setTimeout(() => {
        document.addEventListener('pointerdown', function closeMaskPanel(ev) {
          if (!maskPanel.contains(ev.target) && ev.target !== maskBtn && !maskBtn.contains(ev.target)) {
            maskPanel.remove();
            document.removeEventListener('pointerdown', closeMaskPanel);
          }
        });
      }, 10);

      // ================= 1. 颜色选择区 =================
      maskPanel.appendChild(el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold' }
      }, [
        el('span', { text: '遮挡颜色' }),
        el('div', { style: { display: 'flex', gap: '2px' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '管理', style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', fontWeight: 'normal', color: 'var(--primary-dark)' }, onClick: (e) => { e.preventDefault(); openFavoriteManager(maskPanel); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', fontWeight: 'normal', color: 'var(--text-3)' }, onClick: (e) => { e.preventDefault(); maskPanel.remove(); } })
        ])
      ]));

      if (savedMaskRange) {
        const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
        const customList = getFavoriteColors();
        const allColors = [...basicColors, 'transparent'];
        customList.forEach(c => { if (!allColors.includes(c.hex)) allColors.push(c.hex); });

        const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 16px)', gap: '3px', justifyContent: 'start', marginTop: '2px' } });
        allColors.forEach(c => {
          grid.appendChild(el('div', {
            style: { width: '16px', height: '16px', background: c === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : c, borderRadius: '3px', border: '1px solid rgba(0,0,0,.1)', cursor: 'pointer', boxSizing: 'border-box' },
            onClick: () => { applyMask(c); maskPanel.remove(); }
          }));
        });
        maskPanel.appendChild(grid);

        maskPanel.appendChild(el('div', { style: { display: 'flex', gap: '4px', marginTop: '2px', alignItems: 'center' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '⭐ 收藏', style: { flex: '1', height: '22px', padding: '0', background: 'rgba(255,209,102,0.2)', color: '#B8860B', fontSize: '11px', border: '1px solid rgba(255,209,102,0.4)', borderRadius: '4px' }, onClick: () => { const c = prompt('输入颜色 HEX（如 #FF0000）', '#2B2D42'); if (c) { applyMask(c); addFavoriteColor(c, 1); maskPanel.remove(); } } }),
          (() => {
            let currentCustomColor = '#2B2D42';
            return el('label', { class: 'btn btn-sm btn-ghost', style: { flex: '1', height: '22px', padding: '0 4px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(186, 225, 255, 0.3)', color: 'var(--primary-dark)', fontSize: '11px', border: '1px solid rgba(186, 225, 255, 0.6)', borderRadius: '4px', cursor: 'pointer', position: 'relative' } }, [
              el('div', { style: { width: '10px', height: '10px', borderRadius: '2px', background: currentCustomColor, border: '1px solid rgba(0,0,0,.2)', marginRight: '4px' }, id: 'mask-color-preview' }),
              el('span', { text: '自定义' }),
              el('input', { type: 'color', value: currentCustomColor, style: { position: 'absolute', inset: '0', opacity: '0', cursor: 'pointer' }, onInput: (e) => { document.getElementById('mask-color-preview').style.background = e.target.value; applyMask(e.target.value); } })
            ]);
          })()
        ]));
      } else {
        maskPanel.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-3)', textAlign: 'center', padding: '4px 0' }, text: `请先在 [${targetName}] 中选中文字` }));
      }

      // ================= 3. 遮挡列表管理 =================
      maskPanel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '2px', paddingTop: '4px' } }));
      const listWrap = el('div');
      maskPanel.appendChild(listWrap);

      function applyMask(color) {
        if (!savedMaskRange) return toastError('选区已丢失，请重新选中文字');
        const range = savedMaskRange.cloneRange();
        const frag = range.extractContents();

        // 清理掉嵌套的旧挖空
        frag.querySelectorAll('.mask-block').forEach(el => {
          const text = document.createTextNode(el.textContent);
          el.parentNode.replaceChild(text, el);
        });
        range.insertNode(frag);

        const span = document.createElement('span');
        span.className = 'mask-block';

        // 统一样式，并标记初始状态为隐藏(hidden)
        span.dataset.isMasked = 'true';
        span.dataset.originalColor = color;

        span.style.setProperty('background', color === 'transparent' ? 'rgba(255,209,102,0.3)' : color, 'important');
        span.style.setProperty('color', 'transparent', 'important');
        span.style.setProperty('cursor', 'pointer', 'important');
        span.style.setProperty('border-radius', '3px', 'important');
        span.style.setProperty('padding', '0 4px', 'important');
        span.style.setProperty('transition', 'all 0.2s', 'important');
        span.style.setProperty('user-select', 'none', 'important');
        span.style.setProperty('display', 'inline', 'important');

        // 把选中的文字扒掉自带格式塞进去
        const innerContents = range.extractContents();
        span.appendChild(innerContents);

        // 改用 dataset.isMasked 来判断显隐，彻底摆脱对 style 的依赖
        span.onclick = function (e) {
          e.stopPropagation();
          const bgColor = this.dataset.originalColor === 'transparent' ? 'rgba(255,209,102,0.3)' : this.dataset.originalColor;

          if (this.dataset.isMasked === 'true') {
            // 当前是遮挡状态 -> 点击变为显示
            this.dataset.isMasked = 'false';
            this.style.setProperty('color', 'inherit', 'important');
            this.style.setProperty('background', bgColor, 'important');
          } else {
            // 当前是显示状态 -> 点击变为遮挡
            this.dataset.isMasked = 'true';
            this.style.setProperty('color', 'transparent', 'important');
            this.style.setProperty('background', bgColor, 'important');
          }

          syncActiveForm();
          queueSave();
          renderMaskList();
        };

        range.insertNode(span);
        syncActiveForm(); queueSave();
      }

      let isOverallExpanded = false;
      let isContentExpanded = false;
      let isExplainExpanded = false;
      const selectedContentMasks = new Set();
      const selectedExplainMasks = new Set();

      function renderMaskList() {
        listWrap.innerHTML = '';
        const contentBlocks = Array.from(contentInput.querySelectorAll('.mask-block'));
        const explainBlocks = Array.from(explainInput.querySelectorAll('.mask-block'));
        const totalCount = contentBlocks.length + explainBlocks.length;

        const header = el('div', { style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)' } }, [
          el('span', { text: `当前遮挡总计 (${totalCount})` }),
          el('span', { text: isOverallExpanded ? '▾' : '▸' })
        ]);
        header.onclick = (e) => { e.stopPropagation(); isOverallExpanded = !isOverallExpanded; renderMaskList(); };
        listWrap.appendChild(header);

        if (!isOverallExpanded) return;
        if (totalCount === 0) {
          listWrap.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--text-3)', padding: '2px 0', textAlign: 'center' }, text: '当前暂无遮挡块' }));
          return;
        }

        const renderBlockGroup = (title, blocks, isExpanded, selectedSet, toggleExpand) => {
          if (blocks.length === 0) return;

          const groupWrap = el('div', { style: { marginTop: '4px', borderBottom: '1px solid rgba(0,0,0,0.04)', paddingBottom: '4px' } });

          const groupHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '11px', color: 'var(--primary-dark)', fontWeight: 'bold' } }, [
            el('span', { text: `【${title}】 (${blocks.length})` }),
            el('span', { text: isExpanded ? '▾' : '▸', style: { fontSize: '12px' } })
          ]);
          groupHeader.onclick = (e) => { e.stopPropagation(); toggleExpand(); renderMaskList(); };
          groupWrap.appendChild(groupHeader);

          if (!isExpanded) { listWrap.appendChild(groupWrap); return; }

          const toolbar = el('div', { style: { display: 'flex', gap: '4px', margin: '2px 0 4px 0', flexWrap: 'wrap' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); blocks.forEach(b => selectedSet.add(b)); renderMaskList(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); selectedSet.clear(); renderMaskList(); } }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: `删除(${selectedSet.size})`, style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto', color: selectedSet.size > 0 ? 'var(--danger)' : 'var(--text-3)' }, onClick: (e) => {
                e.stopPropagation();
                if (selectedSet.size === 0) return;
                selectedSet.forEach(maskEl => { if (maskEl.parentNode) { const text = document.createTextNode(maskEl.textContent); maskEl.parentNode.replaceChild(text, maskEl); } });
                selectedSet.clear(); syncActiveForm(); queueSave(); renderMaskList();
              }
            })
          ]);
          groupWrap.appendChild(toolbar);

          const listBox = el('div', { style: { maxHeight: '80px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
          blocks.forEach((b) => {
            const isSelected = selectedSet.has(b);
            const isHidden = b.style.color === 'transparent';

            listBox.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '2px 4px', borderRadius: '4px', background: isSelected ? 'rgba(142,202,230,0.2)' : 'transparent', cursor: 'pointer' }, onClick: (e) => { e.stopPropagation(); if (isSelected) selectedSet.delete(b); else selectedSet.add(b); renderMaskList(); } }, [
              el('input', { type: 'checkbox', checked: isSelected, style: { pointerEvents: 'none', margin: '0' } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: isHidden ? '👁️' : '👁️‍🗨️', style: { padding: '0', width: '18px', height: '18px', minHeight: 'auto', fontSize: '11px', display: 'flex', alignItems: 'center', justifyContent: 'center' }, onClick: (e) => { e.stopPropagation(); b.click(); } }),
              el('span', { text: b.textContent.substring(0, 15) || '(空)', style: { fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '1' } })
            ]));
          });
          groupWrap.appendChild(listBox);
          listWrap.appendChild(groupWrap);
        };

        renderBlockGroup('内容区', contentBlocks, isContentExpanded, selectedContentMasks, () => { isContentExpanded = !isContentExpanded; });
        renderBlockGroup('解释区', explainBlocks, isExplainExpanded, selectedExplainMasks, () => { isExplainExpanded = !isExplainExpanded; });
      }
      renderMaskList();
    }
  });

  // ④ 数学公式（超全理工科公式、自定义、已使用、收藏管理）
  const formulaBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '∑',
    style: { padding: '0 6px', fontSize: '16px', color: 'var(--primary)', flexShrink: '0' },
    title: '插入数学公式',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => {
      const existingPanel = document.getElementById('formula-panel');
      if (existingPanel) { existingPanel.remove(); return; }
      if (typeof closePanels === 'function') closePanels();

      const sel = window.getSelection();
      let savedFormulaRange = null;
      if (sel.rangeCount > 0 && !sel.isCollapsed && ctx.activeEditor.contains(sel.anchorNode)) {
        savedFormulaRange = sel.getRangeAt(0).cloneRange();
      }

      const formulaPanel = el('div', {
        id: 'formula-panel', class: 'edit-point-panel',
        style: {
          display: 'flex', position: 'fixed', zIndex: '99999', background: 'var(--card)',
          padding: '8px', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
          flexDirection: 'column', width: '280px', gap: '6px', border: '1px solid rgba(0,0,0,.08)',
          overflowY: 'auto', overscrollBehavior: 'contain'
        }
      });

      formulaPanel.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('span', { text: '∑ 公式库', style: { fontSize: '12px', fontWeight: '600', color: 'var(--text)' } }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', color: 'var(--text-3)' },
          onClick: (e) => { e.preventDefault(); formulaPanel.remove(); }
        })
      ]));
      document.body.appendChild(formulaPanel);

      const rect = formulaBtn.getBoundingClientRect();
      let left = rect.left;
      if (left + 280 > window.innerWidth) left = window.innerWidth - 290;
      formulaPanel.style.left = left + 'px';

      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow > 450) {
        formulaPanel.style.top = (rect.bottom + 8) + 'px';
        formulaPanel.style.maxHeight = (spaceBelow - 20) + 'px';
      } else {
        formulaPanel.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
        formulaPanel.style.maxHeight = (rect.top - 20) + 'px';
      }

      setTimeout(() => {
        document.addEventListener('pointerdown', function closeFormulaPanel(ev) {
          if (!formulaPanel.contains(ev.target) && ev.target !== formulaBtn && !formulaBtn.contains(ev.target)) {
            formulaPanel.remove();
            document.removeEventListener('pointerdown', closeFormulaPanel);
          }
        });
      }, 10);

      // ================= 预览区 =================
      const previewBox = el('div', {
        style: {
          padding: '8px', background: 'rgba(142,202,230,0.1)', borderRadius: '6px',
          textAlign: 'center', minHeight: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '14px', color: 'var(--text)', border: '1px dashed var(--primary)', overflowX: 'auto'
        },
        innerHTML: '<span style="font-size:12px;color:#999">选择或输入公式进行预览</span>'
      });
      formulaPanel.appendChild(previewBox);

      const inputBox = el('input', {
        type: 'text', placeholder: '例如：\\frac{a}{b}',
        style: { width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid #ccc', boxSizing: 'border-box', fontSize: '12px' }
      });

      const updatePreview = () => {
        const val = inputBox.value.trim();
        if (val && window.katex) {
          try {
            previewBox.innerHTML = window.katex.renderToString(val, { throwOnError: true });
            previewBox.style.color = 'var(--text)';
          } catch (e) {
            previewBox.innerHTML = '<span style="font-size:12px;color:var(--danger)">语法错误</span>';
          }
        } else {
          previewBox.innerHTML = '<span style="font-size:12px;color:#999">选择或输入公式进行预览</span>';
        }
      };
      inputBox.addEventListener('input', updatePreview);
      formulaPanel.appendChild(inputBox);

      function insertFormula(latexCode) {
        if (!latexCode.trim()) return;
        ctx.activeEditor.focus();
        if (savedFormulaRange) {
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(savedFormulaRange);
        }
        let renderedHtml = '';
        try {
          renderedHtml = window.katex.renderToString(latexCode, { throwOnError: false, displayMode: false });
        } catch (e) {
          renderedHtml = latexCode;
        }
        const formulaHtml = `<span class="math-node" contenteditable="false" data-latex="${latexCode.replace(/"/g, '&quot;')}" style="display:inline-block; padding: 2px 4px; margin: 0 2px; background: rgba(142,202,230,0.15); border-radius: 4px; cursor: pointer; vertical-align: middle;">${renderedHtml}</span>&nbsp;`;
        document.execCommand('insertHTML', false, formulaHtml);
        syncActiveForm(); queueSave(); formulaPanel.remove();
      }

      formulaPanel.appendChild(el('button', {
        class: 'btn btn-sm btn-primary', text: '插入到正文',
        style: { width: '100%', height: '24px', minHeight: 'auto', fontSize: '12px' },
        onClick: () => {
          if (inputBox.value.trim()) insertFormula(inputBox.value.trim());
          else toastError('公式不能为空');
        }
      }));

      // ================= 1. 常用公式库（默认收起） =================
      const commonWrap = el('div', { style: { marginTop: '2px', borderBottom: '1px dashed rgba(0,0,0,.1)', paddingBottom: '4px' } });
      let commonExpanded = false; // 【修改点】默认收起
      const commonHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)', userSelect: 'none' } });
      const commonBody = el('div', { style: { marginTop: '4px' } });
      commonWrap.appendChild(commonHeader);
      commonWrap.appendChild(commonBody);
      formulaPanel.appendChild(commonWrap);

      function renderCommon() {
        commonHeader.innerHTML = '';
        commonHeader.appendChild(el('span', { text: '📚 常用公式库' }));
        commonHeader.appendChild(el('span', { text: commonExpanded ? '▾' : '▸' }));
        commonHeader.onclick = (e) => { e.stopPropagation(); commonExpanded = !commonExpanded; renderCommon(); };
        if (!commonExpanded) { commonBody.innerHTML = ''; return; }
        commonBody.innerHTML = '';

        const categories = [
          { name: '基础与代数', items: [{ label: '分数', latex: '\\frac{a}{b}' }, { label: '根号', latex: '\\sqrt{x}' }, { label: 'n次方', latex: 'x^{n}' }, { label: '对数', latex: '\\log_{a}{b}' }, { label: '极限', latex: '\\lim_{x \\to 0}' }, { label: '组合数', latex: 'C_{n}^{m}' }, { label: '阶乘', latex: 'n!' }, { label: '求和', latex: '\\sum_{i=1}^{n}' }] },
          { name: '微积分', items: [{ label: '积分', latex: '\\int_{a}^{b}' }, { label: '二重积', latex: '\\iint_{D}' }, { label: '偏导', latex: '\\frac{\\partial y}{\\partial x}' }, { label: '梯度', latex: '\\nabla f' }, { label: '无穷', latex: '\\infty' }] },
          { name: '线性代数', items: [{ label: '矩阵', latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' }, { label: '行列式', latex: '\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}' }, { label: '向量', latex: '\\vec{v}' }, { label: '转置', latex: 'A^{T}' }] },
          { name: '物理/工程', items: [{ label: '矢量', latex: '\\mathbf{F}' }, { label: '约等', latex: '\\approx' }, { label: '正负', latex: '\\pm' }, { label: '角度', latex: '\\theta' }, { label: '阿尔法', latex: '\\alpha' }, { label: '贝塔', latex: '\\beta' }, { label: '德尔塔', latex: '\\Delta' }] }
        ];

        categories.forEach(cat => {
          commonBody.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '4px', marginBottom: '2px' }, text: cat.name }));
          const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '4px' } });
          cat.items.forEach(f => {
            grid.appendChild(el('div', {
              style: { padding: '4px 0', textAlign: 'center', fontSize: '11px', background: 'var(--bg)', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(0,0,0,0.05)' },
              text: f.label,
              onClick: () => { inputBox.value = f.latex; inputBox.dispatchEvent(new Event('input')); }
            }));
          });
          commonBody.appendChild(grid);
        });
      }
      renderCommon();

      // ================= 2. 已使用公式列表（分区分区独立控制） =================
      formulaPanel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '2px', paddingTop: '4px' } }));
      const usedWrap = el('div');
      formulaPanel.appendChild(usedWrap);

      let isOverallExpanded = false;
      let isContentExpanded = false;
      let isExplainExpanded = false;
      const selectedContentFormulas = new Set();
      const selectedExplainFormulas = new Set();

      const usedHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)', userSelect: 'none' } });
      const usedBody = el('div');
      usedWrap.appendChild(usedHeader);
      usedWrap.appendChild(usedBody);

      function renderUsedFormulas() {
        usedHeader.innerHTML = '';
        usedBody.innerHTML = '';

        const extractFormulas = (editor) => {
          let list = [];
          editor.querySelectorAll('.math-node').forEach(node => {
            const latex = node.getAttribute('data-latex');
            if (latex && !list.includes(latex)) list.push(latex);
          });
          const regex = /\$([^\$]+)\$/g;
          let match;
          while ((match = regex.exec(editor.innerText || '')) !== null) {
            if (!list.includes(match[1])) list.push(match[1]);
          }
          return list;
        };

        const contentFormulas = extractFormulas(contentInput);
        const explainFormulas = extractFormulas(explainInput);
        const totalCount = contentFormulas.length + explainFormulas.length;

        usedHeader.appendChild(el('span', { text: `📋 已使用公式 (${totalCount})` }));
        usedHeader.appendChild(el('span', { text: isOverallExpanded ? '▾' : '▸' }));
        usedHeader.onclick = (e) => { e.stopPropagation(); isOverallExpanded = !isOverallExpanded; renderUsedFormulas(); };

        if (!isOverallExpanded) return;
        if (totalCount === 0) {
          usedBody.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--text-3)', padding: '2px 0', textAlign: 'center' }, text: '暂无已使用的公式' }));
          return;
        }

        const renderMathGroup = (title, list, isExpanded, selectedSet, toggleExpand) => {
          if (list.length === 0) return;

          const groupWrap = el('div', { style: { marginTop: '4px', borderBottom: '1px solid rgba(0,0,0,0.04)', paddingBottom: '4px' } });

          const groupHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '11px', color: 'var(--primary-dark)', fontWeight: 'bold' } }, [
            el('span', { text: `【${title}】 (${list.length})` }),
            el('span', { text: isExpanded ? '▾' : '▸', style: { fontSize: '12px' } })
          ]);
          groupHeader.onclick = (e) => { e.stopPropagation(); toggleExpand(); renderUsedFormulas(); };
          groupWrap.appendChild(groupHeader);

          if (!isExpanded) { usedBody.appendChild(groupWrap); return; }

          // 分区独立操作按钮
          const toolbar = el('div', { style: { display: 'flex', gap: '4px', margin: '2px 0 4px 0', flexWrap: 'wrap' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); list.forEach(l => selectedSet.add(l)); renderUsedFormulas(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); selectedSet.clear(); renderUsedFormulas(); } }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: `删除(${selectedSet.size})`, style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto', color: selectedSet.size > 0 ? 'var(--danger)' : 'var(--text-3)' }, onClick: async (e) => {
                e.stopPropagation();
                if (selectedSet.size === 0) return;
                if (await confirmBox({ title: '删除公式', message: `确定从[${title}]中删除选中的 ${selectedSet.size} 个公式吗？` })) {
                  const targetEditor = title === '内容区' ? contentInput : explainInput;
                  targetEditor.querySelectorAll('.math-node').forEach(node => {
                    if (selectedSet.has(node.getAttribute('data-latex'))) node.remove();
                  });
                  selectedSet.clear(); syncActiveForm(); queueSave(); renderUsedFormulas(); toastSuccess('已删除选中公式');
                }
              }
            })
          ]);
          groupWrap.appendChild(toolbar);

          const listBox = el('div', { style: { maxHeight: '80px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
          list.forEach(latex => {
            const isSel = selectedSet.has(latex);
            listBox.appendChild(el('div', {
              style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 4px', background: isSel ? 'rgba(239,71,111,0.1)' : 'transparent', borderRadius: '4px', cursor: 'pointer' },
              onClick: () => {
                inputBox.value = latex; inputBox.dispatchEvent(new Event('input'));
              }
            }, [
              el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flex: '1', overflow: 'hidden' } }, [
                isExpanded ? el('input', { type: 'checkbox', checked: isSel, style: { pointerEvents: 'none', margin: '0' }, onClick: (e) => { e.stopPropagation(); if (isSel) selectedSet.delete(latex); else selectedSet.add(latex); renderUsedFormulas(); } }) : null,
                el('span', {
                  style: { fontSize: '12px', flex: '1', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
                  innerHTML: window.katex ? window.katex.renderToString(latex, { throwOnError: false }) : latex
                })
              ]),
              el('button', {
                class: 'btn btn-sm btn-ghost', text: '⭐',
                style: { padding: '0 4px', fontSize: '12px', color: '#FFD166', minHeight: 'auto', height: '18px' },
                title: '收藏',
                onClick: (e) => {
                  e.stopPropagation();
                  const favList = getFavFormulas();
                  if (!favList.some(f => f.latex === latex)) {
                    favList.push({ id: Date.now(), latex });
                    saveFavFormulas(favList);
                    renderFavFormulas();
                    toastSuccess('已收藏');
                  } else { toastError('已在收藏列表中'); }
                }
              })
            ]));
          });
          groupWrap.appendChild(listBox);
          usedBody.appendChild(groupWrap);
        };

        renderMathGroup('内容区', contentFormulas, isContentExpanded, selectedContentFormulas, () => { isContentExpanded = !isContentExpanded; });
        renderMathGroup('解释区', explainFormulas, isExplainExpanded, selectedExplainFormulas, () => { isExplainExpanded = !isExplainExpanded; });
      }
      renderUsedFormulas();

      // ================= 3. 公式收藏列表 =================
      formulaPanel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '2px', paddingTop: '4px' } }));
      const favWrap = el('div');
      let favExpanded = false;
      let favManageMode = false;
      let selectedFav = new Set();

      const favHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)', userSelect: 'none' } });
      const favBody = el('div');
      favWrap.appendChild(favHeader);
      favWrap.appendChild(favBody);
      formulaPanel.appendChild(favWrap);

      function getFavFormulas() { try { return JSON.parse(localStorage.getItem('kg_fav_formulas') || '[]'); } catch { return []; } }
      function saveFavFormulas(list) { localStorage.setItem('kg_fav_formulas', JSON.stringify(list)); }

      function renderFavFormulas() {
        const list = getFavFormulas();
        favHeader.innerHTML = '';
        favBody.innerHTML = '';

        favHeader.appendChild(el('span', { text: `⭐ 公式收藏 (${list.length})` }));
        favHeader.appendChild(el('span', { text: favExpanded ? '▾' : '▸' }));
        favHeader.onclick = (e) => { e.stopPropagation(); favExpanded = !favExpanded; renderFavFormulas(); };

        if (!favExpanded) return;

        if (list.length === 0) {
          favBody.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-3)', padding: '2px', textAlign: 'center' }, text: '暂无收藏' }));
          return;
        }

        const favToolbar = el('div', { style: { display: 'flex', gap: '4px', marginBottom: '4px', flexWrap: 'wrap' } });
        favToolbar.appendChild(el('button', {
          class: 'btn btn-sm btn-ghost', text: favManageMode ? '完成' : '管理',
          style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' },
          onClick: (e) => { e.stopPropagation(); favManageMode = !favManageMode; selectedFav.clear(); renderFavFormulas(); }
        }));

        if (favManageMode) {
          favToolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); list.forEach(f => selectedFav.add(f.id)); renderFavFormulas(); } }));
          favToolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); selectedFav.clear(); renderFavFormulas(); } }));
          favToolbar.appendChild(el('button', {
            class: 'btn btn-sm btn-ghost', text: `删除(${selectedFav.size})`, style: { fontSize: '10px', padding: '0 4px', height: '18px', minHeight: 'auto', color: selectedFav.size > 0 ? 'var(--danger)' : 'var(--text-3)' }, onClick: async (e) => {
              e.stopPropagation();
              if (selectedFav.size === 0) return;
              if (await confirmBox({ title: '删除收藏', message: `确定删除选中的 ${selectedFav.size} 个公式收藏吗？` })) {
                const newList = list.filter(f => !selectedFav.has(f.id));
                saveFavFormulas(newList); selectedFav.clear(); renderFavFormulas(); toastSuccess('已删除选中收藏');
              }
            }
          }));
        }
        favBody.appendChild(favToolbar);

        const listBox = el('div', { style: { maxHeight: '100px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
        list.forEach((f) => {
          const isSel = selectedFav.has(f.id);
          listBox.appendChild(el('div', {
            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 4px', background: isSel ? 'rgba(239,71,111,0.1)' : 'transparent', borderRadius: '4px', cursor: 'pointer' },
            onClick: () => {
              if (favManageMode) {
                if (isSel) selectedFav.delete(f.id); else selectedFav.add(f.id);
                renderFavFormulas();
              } else {
                inputBox.value = f.latex; inputBox.dispatchEvent(new Event('input'));
              }
            }
          }, [
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flex: '1', overflow: 'hidden' } }, [
              favManageMode ? el('input', { type: 'checkbox', checked: isSel, style: { pointerEvents: 'none', margin: '0' } }) : null,
              el('span', {
                style: { fontSize: '12px', flex: '1', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
                innerHTML: window.katex ? window.katex.renderToString(f.latex, { throwOnError: false }) : f.latex
              })
            ])
          ]));
        });
        favBody.appendChild(listBox);
      }
      renderFavFormulas();
    }
  });

  // 把这 6 个按钮放进左侧滚动区
  toolbarInner.appendChild(pasteBtn);
  toolbarInner.appendChild(cutBtn);
  toolbarInner.appendChild(indentBtn);
  toolbarInner.appendChild(formatPainterBtn);
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));
  toolbarInner.appendChild(quoteBtn);
  toolbarInner.appendChild(maskBtn);
  toolbarInner.appendChild(formulaBtn);
  // 把复制按钮放在最前面
  toolbarInner.insertBefore(copyBtn, toolbarInner.firstChild);

  // 收起按钮（小箭头版，带浅色胶囊底）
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


  // ==================== 历史占位守卫（安全修复版） ====================
  let _panelPushed = false;
  let _skipNextPop = false;

  function pushPanelGuard() {
    if (_panelPushed) return;
    _panelPushed = true;
    try {
      history.pushState({ __panelGuard: true }, '');
    } catch (e) { }
  }

  function releasePanelGuard() {
    if (!_panelPushed) return;
    _panelPushed = false;
    _skipNextPop = true;
    try {
      // 仅当当前历史记录是由我们压入的占位符时，才执行后退
      if (history.state && history.state.__panelGuard) {
        history.back();
      }
    } catch (e) { }
  }

  window.addEventListener('popstate', function () {
    if (_skipNextPop) {
      _skipNextPop = false;
      return;
    }
    if (ctx.isPanelOpen) {
      closePanels();
    }
  });

  function closePanels() {
    if (fontSizePanel) fontSizePanel.style.display = 'none';
    if (lineHeightPanel) lineHeightPanel.style.display = 'none';
    if (themePanel) themePanel.style.display = 'none';
    if (typeof alignmentPanel !== 'undefined' && alignmentPanel) alignmentPanel.style.display = 'none';
    if (typeof colorPanel !== 'undefined' && colorPanel) colorPanel.style.display = 'none';
    if (typeof symbolPanel !== 'undefined' && symbolPanel) symbolPanel.style.display = 'none';
    ctx.isPanelOpen = false;
    releasePanelGuard();
    requestAnimationFrame(() => {
      try { if (typeof updateFormatStatus === 'function' && formatStatus && formatStatus.isConnected) updateFormatStatus(); } catch (e) { }
    });
  };

  const fontSizePanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '200px', gap: '8px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(fontSizePanel);
  const lineHeightPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '200px', gap: '8px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(lineHeightPanel);
  const themePanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '12px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', flexDirection: 'column', width: '220px', gap: '10px', border: '1px solid rgba(0,0,0,.1)' } });
  document.body.appendChild(themePanel);

  const showPanelAtBtn = (panel, btn, htmlBuilder) => {
    document.querySelectorAll('.edit-point-panel').forEach(p => p.style.display = 'none');
    const isHidden = panel.style.display === 'none';
    if (isHidden && panel.dataset.lastTop && panel.dataset.lastLeft) {
      panel.style.display = 'flex'; panel.style.top = panel.dataset.lastTop; panel.style.left = panel.dataset.lastLeft;
      panel.innerHTML = ''; htmlBuilder(panel); ctx.isPanelOpen = true; pushPanelGuard(); return;
    }
    closePanels();
    if (!isHidden) return;
    saveExplainRange();
    ctx.isPanelOpen = true;
    const rect = btn.getBoundingClientRect();
    panel.style.display = 'flex'; panel.style.visibility = 'hidden'; panel.innerHTML = ''; htmlBuilder(panel);
    const panelRect = panel.getBoundingClientRect();
    const panelHeight = panelRect.height || 200;
    const spaceBelow = window.innerHeight - rect.bottom;
    let top = rect.bottom + 8;
    if (spaceBelow < panelHeight && rect.top > panelHeight) top = rect.top - panelHeight - 8;
    let left = rect.left;
    if (left + 200 > window.innerWidth) left = window.innerWidth - 210;
    panel.dataset.lastTop = Math.max(10, top) + 'px'; panel.dataset.lastLeft = Math.max(10, left) + 'px';
    panel.style.top = panel.dataset.lastTop; panel.style.left = panel.dataset.lastLeft; panel.style.visibility = 'visible';
    pushPanelGuard();
  };

  // ==================== 1. 字号 ====================
  const buildFontPanel = (panel) => {
    const fontSizes = [12, 14, 16, 18, 20, 24, 28, 32, 36, 48];

    const fontCustomInput = el('input', {
      type: 'text', inputmode: 'decimal', value: '16',
      style: { flex: '1', minWidth: '60px', fontSize: '14px', padding: '6px 8px', border: '1px solid var(--primary)', background: 'var(--card)', borderRadius: '6px', outline: 'none', textAlign: 'center', color: 'var(--text)' }
    });

    //3.3 打开面板时：一致则填值，混合则留空显示“混合”
    try {
      if (ctx.savedRange && !ctx.savedRange.collapsed && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
        const range = ctx.savedRange;
        const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
        });
        const sizes = new Set();
        let n;
        while ((n = walker.nextNode())) {
          const p = n.parentElement;
          if (p) sizes.add(Math.round(parseFloat(getComputedStyle(p).fontSize) || 15));
        }
        if (sizes.size === 1) {
          fontCustomInput.value = String([...sizes][0]);
        } else {
          fontCustomInput.value = '';
          fontCustomInput.placeholder = '混合';
        }
      } else {
        fontCustomInput.value = String(Math.round(parseFloat(getComputedStyle(ctx.activeEditor).fontSize) || 15));
      }
    } catch { }

    //输入框获得焦点时不覆盖 savedRange
    fontCustomInput.addEventListener('focus', () => {
      // savedRange 已在 showPanelAtBtn 里保存，这里什么都不做
    });

    const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
    fontSizes.forEach(s => {
      grid.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: s + 'px',
        style: { flex: '1 0 28%', padding: '6px 0', minWidth: '50px', justifyContent: 'center', background: 'var(--bg)' },
        onMousedown: (e) => { e.preventDefault(); e.stopPropagation(); fontCustomInput.value = s; }
      }));
    });

    let isGridExpanded = false;
    const toggleGridBtn = el('button', {
      class: 'btn btn-sm btn-ghost', text: '展开更多',
      style: { width: '100%', fontSize: '12px', padding: '4px', marginTop: '4px', color: 'var(--text-2)' },
      onMousedown: (e) => e.preventDefault(),
      onClick: (e) => {
        e.preventDefault();
        isGridExpanded = !isGridExpanded;
        grid.style.maxHeight = isGridExpanded ? '150px' : '60px';
        grid.style.overflowY = isGridExpanded ? 'auto' : 'hidden';
        e.target.textContent = isGridExpanded ? '收起' : '展开更多';
      }
    });

    grid.style.maxHeight = '60px';
    grid.style.overflowY = 'hidden';
    grid.style.transition = 'max-height 0.2s ease';

    panel.appendChild(grid);
    panel.appendChild(toggleGridBtn);

    panel.appendChild(el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '-',
        style: { padding: '0 8px', minHeight: '28px', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: (e) => { e.preventDefault(); fontCustomInput.value = Math.max(1, Number(fontCustomInput.value || 12) - 1); }
      }),
      fontCustomInput,
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '+',
        style: { padding: '0 8px', minHeight: '28px', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: (e) => { e.preventDefault(); fontCustomInput.value = Number(fontCustomInput.value || 12) + 1; }
      })
    ]));

    panel.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { flex: '1', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: closePanels
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '确定', style: { flex: '1' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          const val = fontCustomInput.value;
          if (!val) return closePanels();

          // 先恢复 savedRange，再操作
          ctx.activeEditor.focus();
          const sel = window.getSelection();
          sel.removeAllRanges();

          if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
            sel.addRange(ctx.savedRange);
          } else {
            closePanels();
            return;
          }

          const range = sel.getRangeAt(0);

          if (!range.collapsed) {
            // 1. 提取选区内容
            const frag = range.extractContents();

            // 2. 清除 fragment 内所有元素的内联 font-size 和 <font size>
            frag.querySelectorAll('*').forEach(node => {
              if (node.style && node.style.fontSize) node.style.removeProperty('font-size');
              if (node.tagName === 'FONT') node.removeAttribute('size');
            });

            // 3. 包新 span，设新字号（!important 确保覆盖）
            const span = document.createElement('span');
            span.style.setProperty('font-size', val + 'px', 'important');
            span.appendChild(frag);
            range.insertNode(span);

            // 4. 重新选中 span 内容
            const r = document.createRange();
            r.selectNodeContents(span);
            sel.removeAllRanges();
            sel.addRange(r);
            ctx.savedRange = r.cloneRange();
          } else {
            // 折叠光标：插入零宽字符 span，只影响接下来输入的字
            const span = document.createElement('span');
            span.style.setProperty('font-size', val + 'px', 'important');
            span.appendChild(document.createTextNode('\u200b'));
            range.insertNode(span);

            const r = document.createRange();
            r.setStart(span.firstChild, 1);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
            ctx.savedRange = r.cloneRange();
          }

          syncActiveForm();
          queueSave();
          // ❌ 删除了这里导致报错的 recordToolbarAction();

          requestAnimationFrame(() => updateFormatStatus());
          closePanels();
        }
      })
    ]));

    setTimeout(() => {
      fontCustomInput.focus();
      fontCustomInput.select();
    }, 50);
  };

  const btnFont = createToolBtn(icons.fontSize, '字号', () => showPanelAtBtn(fontSizePanel, btnFont, buildFontPanel));
  toolbarInner.appendChild(btnFont);

  // ==================== 2. 行距 ====================
  const buildLinePanel = (panel) => {
    const lineHeights = [1.0, 1.15, 1.5, 1.8, 2.0, 2.5];

    const lineCustomInput = el('input', {
      type: 'text', inputmode: 'decimal', value: '1.5',
      style: { flex: '1', minWidth: '60px', fontSize: '14px', padding: '6px 8px', border: '1px solid var(--primary)', background: 'var(--card)', borderRadius: '6px', outline: 'none', textAlign: 'center', color: 'var(--text)' }
    });
    lineCustomInput.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.target.focus(); });

    const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
    lineHeights.forEach(l => {
      grid.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: String(l),
        style: { flex: '1 0 28%', padding: '6px 0', minWidth: '50px', justifyContent: 'center', background: 'var(--bg)' },
        onMousedown: (e) => { e.preventDefault(); e.stopPropagation(); lineCustomInput.value = l; }
      }));
    });
    panel.appendChild(grid);

    panel.appendChild(el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '-',
        style: { padding: '0 8px', minHeight: '28px', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: (e) => { e.preventDefault(); lineCustomInput.value = Math.max(0.1, Number(lineCustomInput.value || 1.5) - 0.1).toFixed(1); }
      }),
      lineCustomInput,
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '+',
        style: { padding: '0 8px', minHeight: '28px', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: (e) => { e.preventDefault(); lineCustomInput.value = (Number(lineCustomInput.value || 1.5) + 0.1).toFixed(1); }
      })
    ]));

    panel.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { flex: '1', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: closePanels
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '确定', style: { flex: '1' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          const val = lineCustomInput.value;
          if (!val) return closePanels();

          // 先恢复 savedRange，再操作
          ctx.activeEditor.focus();
          const sel = window.getSelection();
          sel.removeAllRanges();

          if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
            sel.addRange(ctx.savedRange);
          } else {
            closePanels();
            return;
          }

          const range = sel.getRangeAt(0);

          if (!range.collapsed) {
            // 有选中：只改选中部分
            const span = document.createElement('span');
            span.style.setProperty('line-height', val, 'important');
            span.appendChild(range.extractContents());
            range.insertNode(span);

            const r = document.createRange();
            r.selectNodeContents(span);
            sel.removeAllRanges();
            sel.addRange(r);
            ctx.savedRange = r.cloneRange();
          } else {
            // 折叠光标：行距是块级属性，作用于整个输入框更合理
            explainInput.style.setProperty('line-height', val, 'important');
          }

          syncActiveForm();
          queueSave();
          requestAnimationFrame(() => updateFormatStatus());
          closePanels();
        }
      })
    ]));

    setTimeout(() => {
      lineCustomInput.focus();
      lineCustomInput.select();
    }, 50);
  };

  const btnLine = createToolBtn(icons.lineHeight, '行距', () => showPanelAtBtn(lineHeightPanel, btnLine, buildLinePanel));
  toolbarInner.appendChild(btnLine);

  // ==================== 2.5 对齐 ====================
  const alignmentPanel = el('div', {
    class: 'edit-point-panel',
    style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '8px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', border: '1px solid rgba(0,0,0,.1)', gap: '4px' }
  });
  document.body.appendChild(alignmentPanel);

  const alignIcons = {
    left: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
    center: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
    right: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
    justify: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`
  };

  const buildAlignPanel = (panel) => {
    panel.style.display = 'flex';
    panel.innerHTML = '';
    [
      ['left', '左对齐'],
      ['center', '居中'],
      ['right', '右对齐'],
      ['justify', '两端对齐']
    ].forEach(([cmd, title]) => {
      const b = el('button', {
        class: 'btn btn-sm btn-ghost', title,
        style: { padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '32px', height: '32px' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          ctx.activeEditor.focus();
          const sel = window.getSelection();
          sel.removeAllRanges();

          if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
            sel.addRange(ctx.savedRange);
          } else {
            closePanels();
            return;
          }

          if (cmd === 'justify') {
            const range = sel.getRangeAt(0);
            if (!range.collapsed) {
              // 1. 提取内容
              const frag = range.extractContents();

              // 2. 获取纯文本长度，判断是否只有文字
              const plainText = frag.textContent.replace(/[\r\n\t]/g, '');
              const hasElement = frag.querySelector('img, table, .math-node'); // 是否包含不可拉伸元素

              // 3. 创建容器
              const div = document.createElement('div');

              if (!hasElement && plainText.length > 1) {
                // ==========================================
                // 【暴力方案A】纯文本：直接利用 flex 强制均分
                // ==========================================
                div.style.cssText = 'display: flex !important; justify-content: space-between !important; width: 100% !important; box-sizing: border-box !important;';

                const chars = plainText.split('');
                chars.forEach(char => {
                  const span = document.createElement('span');
                  span.textContent = char;
                  // 强制不让字体塌缩
                  span.style.cssText = 'display: inline-block; flex-shrink: 0;';
                  div.appendChild(span);
                });
              } else {
                // ==========================================
                // 【暴力方案B】包含复杂元素：利用 word-spacing 撑开
                // ==========================================
                div.style.cssText = 'text-align: justify !important; text-align-last: justify !important; display: block !important; width: 100% !important; box-sizing: border-box !important;';

                // 提取纯文本，利用字间距强行拉开空隙（把 2px 改成 1em 试试）
                if (plainText.length > 1) {
                  // 根据文字长度动态计算间距 (总宽度 / 字数 - 字号)
                  // 这里简单粗暴给个大间距
                  div.style.setProperty('word-spacing', '15px', 'important');
                }
                div.appendChild(frag);
              }

              // 4. 插入并重置光标
              range.insertNode(div);

              sel.removeAllRanges();
              const newRange = document.createRange();
              newRange.selectNodeContents(div);
              newRange.collapse(false);
              sel.addRange(newRange);
              ctx.savedRange = newRange.cloneRange();

            } else {
              document.execCommand('justifyFull', false, null);
            }
          } else {
            // 正常左、中、右对齐
            document.execCommand('justify' + cmd.charAt(0).toUpperCase() + cmd.slice(1), false, null);
          }

          syncActiveForm();
          saveExplainRange();
          queueSave();
          requestAnimationFrame(() => updateFormatStatus());
          closePanels();
        }
      });
      b.innerHTML = alignIcons[cmd];
      panel.appendChild(b);
    });
  };

  const btnAlign = createToolBtn(
    `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
    '对齐',
    () => showPanelAtBtn(alignmentPanel, btnAlign, buildAlignPanel)
  );
  toolbarInner.appendChild(btnAlign);

  // 颜色收藏工具
  const FAV_COLOR_KEY = 'kg_fav_colors';
  function getFavoriteColors() {
    try { return JSON.parse(localStorage.getItem(FAV_COLOR_KEY) || '[]'); } catch { return []; }
  }
  function saveFavoriteColors(list) {
    localStorage.setItem(FAV_COLOR_KEY, JSON.stringify(list));
  }
  function addFavoriteColor(hex, alpha = 1, bdHex = '') {
    const list = getFavoriteColors();

    // 确保颜色格式统一，全部转为小写
    let finalHex = hex || '#000000';
    if (finalHex.startsWith('rgb')) {
      // 简单把 rgb(x, y, z) 转为 #xxxxxx
      const rgb = finalHex.match(/\d+/g);
      if (rgb) {
        finalHex = '#' + rgb.map(x => parseInt(x).toString(16).padStart(2, '0')).join('');
      }
    }
    finalHex = finalHex.toLowerCase();

    let finalBd = (bdHex || '').toLowerCase();

    // 去重判断加上 toLowerCase()
    if (list.some(c => c.hex.toLowerCase() === finalHex && Math.abs(c.alpha - alpha) < 0.01 && (c.bd || '').toLowerCase() === finalBd)) {
      return;
    }

    list.push({
      id: crypto.randomUUID ? crypto.randomUUID() : 'c_' + Date.now() + Math.random(),
      hex: finalHex,
      alpha: alpha,
      bd: finalBd
    });
    saveFavoriteColors(list);
  }
  function removeFavoriteColors(ids) {
    const set = new Set(ids);
    saveFavoriteColors(getFavoriteColors().filter(c => !set.has(c.id)));
  }
  function hexToRgba(hex, alpha) {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function applyThemeBgImage(dataUrl) {
    explainInput.style.backgroundImage = `url(${dataUrl})`;
    explainInput.style.backgroundSize = 'cover';
    explainInput.style.backgroundPosition = 'center';
    explainInput.style.backgroundColor = 'transparent'; // 清除纯色背景避免干扰

    syncActiveForm();
    queueSave();
    closePanels();
    toastSuccess('背景已应用');
  }

  // ==================== 3. 主题 ====================
  const buildThemePanel = (panel) => {
    panel.style.padding = '10px';
    panel.style.width = '240px';
    panel.style.gap = '6px';

    const bgColorInput = el('input', { type: 'color', value: '#F0F5E9', style: { width: '28px', height: '24px', padding: '0', border: '1px solid #ccc', borderRadius: '4px', background: 'transparent' } });
    const borderColorInput = el('input', { type: 'color', value: '#B5E48C', style: { width: '28px', height: '24px', padding: '0', border: '1px solid #ccc', borderRadius: '4px', background: 'transparent' } });

    const bgAlphaInput = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: '1', style: { flex: '1', margin: '0 6px' } });
    const bgAlphaLabel = el('span', { text: '100%', style: { fontSize: '12px', color: 'var(--text-2)', minWidth: '34px', textAlign: 'right' } });

    bgAlphaInput.addEventListener('input', () => {
      bgAlphaLabel.textContent = Math.round(Number(bgAlphaInput.value) * 100) + '%';
    });

    // 背景色 + 边框色 并排一行
    panel.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '4px' } }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: '背景', style: { fontSize: '12px', color: 'var(--text-2)' } }),
        bgColorInput,
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '透明',
          style: { padding: '0 4px', fontSize: '11px', height: '24px', minHeight: 'auto' },
          onMousedown: (e) => e.preventDefault(),
          onClick: () => { bgColorInput.value = '#FFFFFF'; bgAlphaInput.value = '0'; bgAlphaLabel.textContent = '0%'; }
        })
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: '边框', style: { fontSize: '12px', color: 'var(--text-2)' } }),
        borderColorInput
      ])
    ]));

    // 透明度一行
    panel.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
      el('span', { text: '透明', style: { fontSize: '12px', color: 'var(--text-2)', minWidth: '28px' } }),
      bgAlphaInput,
      bgAlphaLabel
    ]));

    // 收藏按钮 + 导入 + 恢复默认
    panel.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '2px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '⭐ 收藏',
        style: { flex: '1', fontSize: '12px', height: '28px', minHeight: 'auto' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          const bgHex = bgColorInput.value;
          const bdHex = borderColorInput.value;
          const alpha = Number(bgAlphaInput.value);
          addFavoriteColor(bgHex, alpha, bdHex);
          toastSuccess('已收藏');
          renderFav();
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📥 导入',
        style: { flex: '1', fontSize: '12px', height: '28px', minHeight: 'auto' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => { alert('导入功能接入这里'); }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '恢复默认',
        style: { flex: '1', fontSize: '12px', height: '28px', minHeight: 'auto', background: 'var(--bg)', color: 'var(--text-2)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          explainInput.style.background = '';
          explainInput.style.backgroundColor = 'transparent';
          explainInput.style.border = '1px solid rgba(0,0,0,.1)';
          syncActiveForm();
          queueSave();
          pushHistory();
          closePanels();
        }
      })
    ]));

    // ============ 颜色收藏夹 ============
    const favWrap = el('div', { style: { marginTop: '4px', borderTop: '1px dashed rgba(0,0,0,.1)', paddingTop: '6px' } });
    let favExpanded = false;
    let favManageMode = false;
    const favSelected = new Set();

    const favHeader = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)' },
      onMousedown: (e) => e.preventDefault(),
      onClick: () => { favExpanded = !favExpanded; renderFav(); }
    });
    favWrap.appendChild(favHeader);
    const favBody = el('div', { style: { marginTop: '4px' } });
    favWrap.appendChild(favBody);
    panel.appendChild(favWrap);

    function renderFav() {
      //把马卡龙色和之前的预设合并
      const builtinPresets = [
        { id: 'preset_0', hex: '#FFB3BA', alpha: 1, bd: '#FFB3BA', isPreset: true },
        { id: 'preset_1', hex: '#FFDFBA', alpha: 1, bd: '#FFDFBA', isPreset: true },
        { id: 'preset_2', hex: '#FFFFBA', alpha: 1, bd: '#FFFFBA', isPreset: true },
        { id: 'preset_3', hex: '#BAFFC9', alpha: 1, bd: '#BAFFC9', isPreset: true },
        { id: 'preset_4', hex: '#BAE1FF', alpha: 1, bd: '#BAE1FF', isPreset: true },
        { id: 'preset_5', hex: '#B5B2FF', alpha: 1, bd: '#B5B2FF', isPreset: true },
        { id: 'preset_6', hex: '#E0BBE4', alpha: 1, bd: '#E0BBE4', isPreset: true },
        { id: 'preset_7', hex: '#F0F5E9', alpha: 1, bd: '#B5E48C', isPreset: true },
        { id: 'preset_8', hex: '#FFF9E6', alpha: 1, bd: '#FFD166', isPreset: true },
        { id: 'preset_9', hex: '#F4F4F5', alpha: 1, bd: '#D4D4D8', isPreset: true },
        { id: 'preset_10', hex: '#2B2D42', alpha: 1, bd: '#2B2D42', isPreset: true },
      ];
      const customList = getFavoriteColors();
      const allColors = [...builtinPresets, ...customList];

      favHeader.innerHTML = '';
      favHeader.appendChild(el('span', { text: `颜色管理 (${allColors.length})` }));
      favHeader.appendChild(el('span', { text: favExpanded ? '▾' : '▸' }));

      if (!favExpanded) { favBody.innerHTML = ''; return; }
      favBody.innerHTML = '';

      const toolbar = el('div', { style: { display: 'flex', gap: '4px', marginBottom: '6px', flexWrap: 'wrap' } });
      toolbar.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: favManageMode ? '完成' : '管理',
        style: { fontSize: '11px', padding: '0 6px', height: '22px', minHeight: 'auto' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => { favManageMode = !favManageMode; favSelected.clear(); renderFav(); }
      }));
      if (favManageMode) {
        toolbar.appendChild(el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选',
          style: { fontSize: '11px', padding: '0 6px', height: '22px', minHeight: 'auto' },
          onMousedown: (e) => e.preventDefault(),
          onClick: () => { customList.forEach(c => favSelected.add(c.id)); renderFav(); }
        }));
        toolbar.appendChild(el('button', {
          class: 'btn btn-sm btn-danger', text: `删除(${favSelected.size})`,
          style: { fontSize: '11px', padding: '0 6px', height: '22px', minHeight: 'auto' },
          onMousedown: (e) => e.preventDefault(),
          onClick: () => {
            if (favSelected.size === 0) return;
            removeFavoriteColors([...favSelected]);
            favSelected.clear();
            renderFav();
            toastSuccess('已删除');
          }
        }));
      }
      favBody.appendChild(toolbar);

      const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } });
      allColors.forEach(c => {
        const isSel = favSelected.has(c.id);
        const swatch = el('div', {
          style: {
            width: '24px', height: '24px', borderRadius: '4px', cursor: 'pointer',
            background: c.hex, opacity: c.alpha,
            border: isSel ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.15)',
            position: 'relative', boxSizing: 'border-box'
          },
          onMousedown: (e) => e.preventDefault(),
          onClick: () => {
            if (favManageMode) {
              if (c.isPreset) return;
              if (favSelected.has(c.id)) favSelected.delete(c.id); else favSelected.add(c.id);
              renderFav();
            } else {
              bgColorInput.value = c.hex;
              if (c.bd) borderColorInput.value = c.bd;
              bgAlphaInput.value = String(c.alpha);
              bgAlphaLabel.textContent = Math.round(c.alpha * 100) + '%';
            }
          }
        });
        if (isSel) {
          swatch.appendChild(el('span', {
            text: '✓', style: { position: 'absolute', top: '-5px', right: '-5px', background: 'var(--primary)', color: '#fff', borderRadius: '50%', width: '12px', height: '12px', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center' }
          }));
        }
        grid.appendChild(swatch);
      });
      favBody.appendChild(grid);
    }
    renderFav();

    // 底部按钮：撤回 + 应用 + 取消
    panel.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '4px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '撤回',
        style: { flex: '1', height: '30px', minHeight: 'auto', fontSize: '12px', background: 'var(--bg)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          doUndo();
          closePanels();
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '应用',
        style: { flex: '1', height: '30px', minHeight: 'auto', fontSize: '12px' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          const alpha = Number(bgAlphaInput.value);
          const bgColor = hexToRgba(bgColorInput.value, alpha);
          const borderColor = '1px solid ' + borderColorInput.value;

          // 1. 应用样式到编辑器
          if (ctx.activeEditor === contentInput) {
            contentInput.style.background = bgColor;
            contentInput.style.border = borderColor;

            // 把样式存进 form
            ctx.form.contentStyle = { background: bgColor, border: borderColor };
          } else {
            explainInput.style.background = bgColor;
            explainInput.style.border = borderColor;

            // 把样式存进 form
            ctx.form.explainStyle = { background: bgColor, border: borderColor };
          }

          // 2. 保存到数据库
          syncActiveForm();
          queueSave();

          // 如果你有 store.updatePoint 可以直接在这里调用保存
          // store.updatePoint(entityId, { contentStyle: form.contentStyle, explainStyle: form.explainStyle });

          toastSuccess('背景已应用');
          closePanels();
        }
      }),
      // ===== 取消按钮（不应用，直接收起） =====
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { flex: '1', height: '30px', minHeight: 'auto', fontSize: '12px', background: 'var(--bg)', color: 'var(--text-2)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => { closePanels(); }
      })
    ]));
  };

  const btnTheme = createToolBtn(icons.theme, '主题与背景', () => showPanelAtBtn(themePanel, btnTheme, buildThemePanel));
  toolbarInner.appendChild(btnTheme);

  // ==================== 4. 基础按钮 ====================
  // 1. 先创建颜色面板
  const colorPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' } });
  document.body.appendChild(colorPanel);

  function execFormat(command, value = null) {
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

    // 以下划线为例，全部改用原生节点包裹
    else if (command === 'mark-line-single') insertCustomSpan(`text-decoration: underline; text-decoration-color: ${value}; text-decoration-thickness: 2px;`);
    else if (command === 'mark-line-double') insertCustomSpan(`border-bottom: 3px double ${value}; padding-bottom: 2px;`);
    else if (command === 'mark-line-wave') insertCustomSpan(`text-decoration: underline wavy ${value}; text-decoration-skip-ink: none;`);
    else if (command === 'mark-line-dotted') insertCustomSpan(`border-bottom: 2px dotted ${value}; padding-bottom: 1px;`);
    else if (command === 'mark-line-thick') insertCustomSpan(`border-bottom: 3px solid ${value}; padding-bottom: 1px;`);

    syncActiveForm();
    saveExplainRange();
    queueSave();
    // 修复全局调用
    if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
    requestAnimationFrame(() => updateFormatStatus());
  };


  // --- 颜色选择面板（精简版 + 收藏后置） ---
  const buildColorPanel = (cmd) => (panel) => {
    panel.innerHTML = '';
    panel.style.width = '210px';
    panel.style.padding = '10px';
    panel.style.borderRadius = '10px';
    panel.style.display = 'flex';
    panel.style.flexDirection = 'column';
    panel.style.gap = '6px';

    // 左侧文字，右侧管理按钮
    panel.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold' }
    }, [
      el('span', { text: cmd === 'foreColor' ? '🎨 文字颜色' : '🖍 背景高亮' }),
      el('button', {
        class: 'btn btn-sm btn-ghost',
        text: '管理',
        style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', fontWeight: 'normal', color: 'var(--primary-dark)' },
        onClick: (e) => { e.preventDefault(); openFavoriteManager(panel); }
      })
    ]));

    // 1. 合并预设色和收藏色
    const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
    const customList = getFavoriteColors();
    const allColors = [...basicColors, 'transparent'];
    customList.forEach(c => {
      if (!allColors.includes(c.hex)) allColors.push(c.hex);
    });

    // 2. 渲染合并后的色板
    // 把 22px 改成 18px，间距也改成 3px
    const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 18px)', gap: '3px', justifyContent: 'start' } });
    allColors.forEach(c => {
      grid.appendChild(el('div', {
        style: {
          width: '18px', height: '18px',
          background: c === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : c,
          borderRadius: '3px', border: '1px solid rgba(0,0,0,.1)', cursor: 'pointer',
          boxSizing: 'border-box'
        },
        title: c === 'transparent' ? '透明 / 清除' : c,
        onPointerDown: (e) => e.preventDefault(),
        onClick: () => {
          ctx.currentColor = c;
          execFormat(cmd, c);
          closePanels();
        }
      }));
    });
    panel.appendChild(grid);

    // 3. 底部操作栏（收藏、自定义、取消、管理）
    const customBar = el('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderTop: '1px dashed rgba(0,0,0,.08)', paddingTop: '6px', marginTop: '2px', gap: '4px', flexWrap: 'wrap' }
    });

    let currentCustomColor = cmd === 'foreColor' ? '#EF476F' : '#FFD166';

    // 收藏按钮
    customBar.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '⭐ 收藏',
      style: { flex: '1', minWidth: '40px', height: '24px', padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255, 209, 102, 0.2)', color: '#B8860B', fontSize: '11px', border: '1px solid rgba(255, 209, 102, 0.4)', borderRadius: '4px' },
      onPointerDown: (e) => e.preventDefault(),
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation();
        let hexToSave = currentCustomColor || '#000000';
        addFavoriteColor(hexToSave, 1);
        toastSuccess('已收藏颜色');
        buildColorPanel(cmd)(panel); // 刷新面板，让收藏色立刻出现
      }
    }));

    // 自定义按钮
    const customLabel = el('label', {
      class: 'btn btn-sm btn-ghost',
      style: { flex: '1', minWidth: '50px', height: '24px', padding: '0 4px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(186, 225, 255, 0.3)', color: 'var(--primary-dark)', fontSize: '11px', border: '1px solid rgba(186, 225, 255, 0.6)', borderRadius: '4px', cursor: 'pointer', position: 'relative' }
    }, [
      el('div', { style: { width: '10px', height: '10px', borderRadius: '2px', background: currentCustomColor, border: '1px solid rgba(0,0,0,.2)', marginRight: '4px' } }),
      el('span', { text: '自定义' }),
      el('input', {
        type: 'color', value: currentCustomColor,
        style: { position: 'absolute', inset: '0', opacity: '0', cursor: 'pointer' },
        onInput: (e) => { currentCustomColor = e.target.value; execFormat(cmd, currentCustomColor); }
      })
    ]);
    customBar.appendChild(customLabel);

    // 取消按钮（放在自定义后面）
    customBar.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '取消',
      style: { flex: 'none', width: '40px', height: '24px', padding: '0', fontSize: '11px', color: 'var(--text-2)', border: '1px solid rgba(0,0,0,.1)', borderRadius: '4px' },
      onPointerDown: (e) => e.preventDefault(),
      onClick: (e) => { e.preventDefault(); closePanels(); }
    }));

    panel.appendChild(customBar);
  };

  // 文字修饰面板（2行3列 + 预览 + 取色修复）
  let currentMarkStyle = 'mark-line-single';
  let currentMarkColor = '#EF476F';

  let favoriteColors = JSON.parse(localStorage.getItem('kg_fav_mark_colors') || '[]'); // 默认改为空数组

  let isStyleExpanded = true;
  let isFavExpanded = false;

  // ========== 通用取色器（平板/Safari 兼容版）==========
  let _activeColorPicker = null;
  function openNativeColorPicker(initialColor, onInput, onDone) {
    // 清掉上一个残留，防止透明 input 叠加
    if (_activeColorPicker && _activeColorPicker.isConnected) _activeColorPicker.remove();
    _activeColorPicker = null;

    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = initialColor || '#000000';
    // 留在视口内（1×1 + 近透明），平板才认这个 click
    picker.style.cssText = [
      'position:fixed', 'top:0', 'left:0',
      'width:1px', 'height:1px',
      'opacity:0.01', 'border:none', 'padding:0',
      'z-index:999999', 'pointer-events:auto'
    ].join(';');

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      // 延到面板关闭动画之后再移除，根治 Safari 秒退
      setTimeout(() => {
        try { picker.remove(); } catch (e) { }
        if (_activeColorPicker === picker) _activeColorPicker = null;
      }, 350);
    };

    picker.addEventListener('input', (e) => {
      if (onInput) onInput(e.target.value);
    });

    picker.addEventListener('change', (e) => {
      const hex = e.target.value;
      if (onInput) onInput(hex);   // 兜底：旧 Safari 不触发 input
      if (onDone) onDone(hex);
      cleanup();
    });

    picker.addEventListener('cancel', cleanup);
    picker.addEventListener('blur', cleanup);

    document.body.appendChild(picker);
    _activeColorPicker = picker;

    try {
      picker.click();              // 必须在用户手势的同步栈内调用
    } catch (err) {
      console.warn('[取色器] 当前环境不支持原生取色，请改用色板', err);
      cleanup();
    }
  }

  const buildTextDecoPanel = (panel) => {
    panel.innerHTML = '';
    panel.style.width = '260px';
    panel.style.padding = '10px';
    panel.style.display = 'flex';
    panel.style.flexDirection = 'column';
    panel.style.gap = '8px';

    // 1. 样式标题与折叠区
    const styleHeader = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)', paddingBottom: '4px', borderBottom: '1px dashed rgba(0,0,0,.05)' },
      onClick: () => { isStyleExpanded = !isStyleExpanded; buildTextDecoPanel(panel); }
    }, [
      el('span', { text: '🖍 文字修饰样式' }),
      el('span', { text: isStyleExpanded ? '▾' : '▸' })
    ]);
    panel.appendChild(styleHeader);

    if (isStyleExpanded) {
      const styles = [
        { id: 'underline', label: 'U 下划线' },
        { id: 'mark-line-single', label: '▁ 单实线' },
        { id: 'mark-line-double', label: '═ 双实线' },
        { id: 'mark-line-wave', label: '〰 波浪线' },
        { id: 'mark-line-dotted', label: '⋯ 点状线' },
        { id: 'mark-line-thick', label: '▄ 加粗线' }
      ];

      const btnGrid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' } });
      styles.forEach(s => {
        btnGrid.appendChild(el('button', {
          class: `btn btn-sm ${currentMarkStyle === s.id ? 'btn-primary' : 'btn-ghost'}`,
          style: { fontSize: '11px', padding: '4px', minHeight: '26px', display: 'flex', justifyContent: 'center' },
          onMousedown: (e) => e.preventDefault(),
          onClick: () => { currentMarkStyle = s.id; buildTextDecoPanel(panel); }
        }, [el('span', { text: s.label })]));
      });
      panel.appendChild(btnGrid);
    }

    // 2. 颜色选择区标题行
    const colorTitleRow = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }
    });
    colorTitleRow.appendChild(el('div', {
      style: { fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)' },
      text: '🎨 线条颜色'
    }));

    // 把“管理”、“清除选中”、“自定义”放在一行
    const rightActions = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
      // 1. 管理按钮
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '管理',
        style: { padding: '0 4px', fontSize: '11px', color: 'var(--text-2)', height: 'auto', minHeight: '20px' },
        onClick: (e) => { e.preventDefault(); openFavoriteManager(panel); }
      }),
      // 2. 清除选中按钮（放在管理后面）
      // 2. 清除选中按钮（带确认框，深度清理）
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '清除选中',
        style: { padding: '0 4px', fontSize: '11px', color: 'var(--danger)', height: 'auto', minHeight: '20px' },
        onClick: async (e) => {
          e.preventDefault();

          const isConfirm = await confirmBox({
            title: '清除格式',
            message: '确定要清除选中文字的修饰（下划线/波浪线等）吗？',
            confirmText: '清除',
            danger: true
          });
          if (!isConfirm) return;

          ctx.activeEditor.focus();
          const sel = window.getSelection();
          sel.removeAllRanges();
          if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
            sel.addRange(ctx.savedRange);
          }

          if (!sel.rangeCount) return;
          const range = sel.getRangeAt(0);

          // 1. 先尝试原生清理
          document.execCommand('removeFormat');

          // 2. 深度清理未被原生清除的自定义 span / border 样式
          if (!range.collapsed) {
            // 提取选区内的所有元素
            const frag = range.cloneContents();
            const walker = document.createTreeWalker(frag, NodeFilter.SHOW_ELEMENT);
            let node;
            const elementsToUnwrap = [];

            while ((node = walker.nextNode())) {
              // 遇到带样式的 span 或者相关的标签就标记
              if (node.tagName === 'SPAN' || node.tagName === 'FONT' || node.tagName === 'U') {
                elementsToUnwrap.push(node);
              }
            }

            // 如果有需要清理的节点，重新处理选区
            if (elementsToUnwrap.length > 0) {
              const extracted = range.extractContents();
              const walker2 = document.createTreeWalker(extracted, NodeFilter.SHOW_ELEMENT);
              let n2;
              while ((n2 = walker2.nextNode())) {
                if (n2.tagName === 'SPAN' || n2.tagName === 'FONT' || n2.tagName === 'U') {
                  // 清除所有可能影响线条的自定义样式
                  n2.style.removeProperty('text-decoration');
                  n2.style.removeProperty('border');
                  n2.style.removeProperty('border-bottom');
                  n2.style.removeProperty('border-bottom-style');
                  n2.style.removeProperty('color');
                  n2.style.removeProperty('background-color');

                  // 如果 span 已经没有任何样式了，直接拆掉它保留纯文本
                  if (n2.getAttribute('style') === '' || n2.getAttribute('style') === null) {
                    while (n2.firstChild) n2.parentNode.insertBefore(n2.firstChild, n2);
                    n2.parentNode.removeChild(n2);
                  }
                }
              }

              range.insertNode(extracted);

              // 重新选中替换后的内容
              const newRange = document.createRange();
              newRange.selectNodeContents(range.commonAncestorContainer);
              sel.removeAllRanges();
              sel.addRange(newRange);
              ctx.savedRange = newRange.cloneRange();
            }
          }

          syncActiveForm();
          saveExplainRange();
          queueSave();
          pushHistory();
          closePanels();
        }
      }),
      // 3. 自定义取色器（你原本的代码，保持不动）
      (() => {
        const markColorInput = document.createElement('input');
        markColorInput.type = 'color';
        markColorInput.value = currentMarkColor;
        markColorInput.className = 'color-swatch-btn';
        markColorInput.addEventListener('input', (ev) => { currentMarkColor = ev.target.value; });
        markColorInput.addEventListener('change', (ev) => { currentMarkColor = ev.target.value; buildTextDecoPanel(panel); });
        markColorInput.addEventListener('pointerdown', () => { if (typeof saveExplainRange === 'function') saveExplainRange(); });

        return el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '11px', color: 'var(--primary-dark)' }
        }, [markColorInput, el('span', { text: '自定义' })]);
      })()
    ]);

    colorTitleRow.appendChild(rightActions);
    panel.appendChild(colorTitleRow);

    // 3. 颜色网格
    const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
    if (!Array.isArray(favoriteColors)) favoriteColors = [];

    const allColors = [...basicColors];
    favoriteColors.forEach(c => {
      if (!allColors.includes(c)) allColors.push(c);
    });

    //把 1fr 改成固定的 20px，并增加列数，让色块变小且不占满行
    const colorGrid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 16px)', gap: '4px', marginTop: '6px', justifyContent: 'start' } });

    allColors.forEach(c => {
      colorGrid.appendChild(el('div', {
        style: {
          width: '100%', aspectRatio: '1', background: c, borderRadius: '4px',
          cursor: 'pointer', border: currentMarkColor === c ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
          transform: currentMarkColor === c ? 'scale(1.15)' : 'scale(1)',
          transition: 'all 0.1s', boxSizing: 'border-box'
        },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => { currentMarkColor = c; buildTextDecoPanel(panel); }
      }));
    });
    panel.appendChild(colorGrid);

    // 4. 底部操作栏
    const footer = el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } });

    // 收藏按钮
    footer.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '⭐ 收藏',
      style: { flex: '1', padding: '6px', fontSize: '12px', minHeight: '28px', background: 'rgba(255, 209, 102, 0.2)', color: '#B8860B', border: '1px solid rgba(255, 209, 102, 0.4)' },
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!Array.isArray(favoriteColors)) favoriteColors = [];
        if (!favoriteColors.includes(currentMarkColor)) {
          favoriteColors.push(currentMarkColor);
          localStorage.setItem('kg_fav_mark_colors', JSON.stringify(favoriteColors));
          toastSuccess('已收藏颜色');
          setTimeout(() => buildTextDecoPanel(panel), 50);
        } else {
          toastError('该颜色已收藏');
        }
      }
    }));

    // 应用按钮（放在前面，更顺手）
    footer.appendChild(el('button', {
      class: 'btn btn-sm btn-primary', text: '应用',
      style: { flex: '1', padding: '6px', fontSize: '12px', minHeight: '28px' },
      onClick: () => { if (currentMarkStyle === 'underline') execFormat('underline'); else execFormat(currentMarkStyle, currentMarkColor); closePanels(); }
    }));

    // 取消按钮（放到最后）
    footer.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '取消',
      style: { flex: '1', padding: '6px', fontSize: '12px', minHeight: '28px', color: 'var(--text-2)' },
      onClick: () => closePanels()
    }));

    panel.appendChild(footer);
    // 渲染完成后，强行计算并限制它的高度
    setTimeout(() => {
      const rect = panel.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.top;

      // 如果下方空间不足以放下面板，就强制把面板往上顶，并开启内部滚动
      if (rect.height > spaceBelow) {
        panel.style.maxHeight = (spaceBelow - 20) + 'px';
        panel.style.overflowY = 'auto';

        // 如果还是太靠下，直接固定位置
        if (rect.top > 100) {
          panel.style.top = Math.max(10, window.innerHeight - rect.height - 20) + 'px';
        }
      }
    }, 10);
  };

  // 收藏颜色管理器
  function openFavoriteManager(mainPanel) {
    let selected = new Set();
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

    const renderManager = () => {
      mask.innerHTML = '';
      //缩小弹窗最大宽度和内边距
      const box = el('div', { class: 'confirm-box', style: { maxWidth: '280px', padding: '12px 16px' } });

      // 标题字号调小，减少底部间距
      box.appendChild(el('h3', { text: '⭐ 管理收藏颜色', style: { fontSize: '14px', margin: '0 0 10px 0', color: 'var(--text)' } }));

      // 色块固定 24p
      const list = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 24px)', gap: '6px', marginBottom: '12px', justifyContent: 'start' } });

      if (favoriteColors.length === 0) {
        list.appendChild(el('div', { text: '暂无收藏颜色', style: { gridColumn: '1 / -1', textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '10px 0' } }));
      } else {
        favoriteColors.forEach((c) => {
          const isSel = selected.has(c);
          list.appendChild(el('div', {
            style: {
              width: '24px',
              height: '24px',
              background: c,
              borderRadius: '4px',
              cursor: 'pointer',
              border: isSel ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
              position: 'relative',
              boxSizing: 'border-box'
            },
            onClick: () => { if (isSel) selected.delete(c); else selected.add(c); renderManager(); }
          }, [
            isSel ? el('span', {
              text: '✓',
              style: {
                position: 'absolute', top: '-4px', right: '-4px',
                background: 'var(--primary)', color: '#fff',
                borderRadius: '50%', width: '12px', height: '12px',
                fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center'
              }
            }) : null
          ]));
        });
      }
      box.appendChild(list);

      // 把操作按钮和“完成”放在同一行，取消“完成”按钮的独占一行
      const actionRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } }, [
        // 左侧小按钮组
        el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { favoriteColors.forEach(c => selected.add(c)); renderManager(); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { selected.clear(); renderManager(); } }),
          el('button', {
            class: 'btn btn-sm btn-danger', text: `删除(${selected.size})`, style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => {
              if (selected.size === 0) return toastError('请先勾选颜色');
              favoriteColors = favoriteColors.filter(c => !selected.has(c));
              localStorage.setItem('kg_fav_mark_colors', JSON.stringify(favoriteColors));
              selected.clear(); renderManager(); buildTextDecoPanel(mainPanel);
              toastSuccess('已删除');
            }
          }),
        ]),
        // 右侧完成按钮
        el('button', { class: 'btn btn-sm btn-primary', text: '完成', style: { padding: '2px 12px', fontSize: '12px', minHeight: '24px' }, onClick: () => mask.remove() })
      ]);

      box.appendChild(actionRow);

      mask.appendChild(box);
    };

    renderManager();
    document.body.appendChild(mask);
  }

  // ==================== 历史记录系统（3天持久化版） ====================
  const HISTORY_KEY = `kg_history_${ctx.entityId || 'new'}`;
  const EXPIRE_TIME = 3 * 24 * 60 * 60 * 1000; // 3天过期

  window.historyStack = [];
  window.historyIndex = -1;
  window.isUndoRedoAction = false;

  function initHistory() {
    // 1. 尝试从本地读取
    let savedData = null;
    try {
      savedData = JSON.parse(localStorage.getItem(HISTORY_KEY));
    } catch (e) { }

    // 2. 如果有记录，且未过期，且内容有效
    if (savedData && savedData.timestamp && (Date.now() - savedData.timestamp < EXPIRE_TIME) && savedData.stack && savedData.stack.length > 0) {
      window.historyStack = savedData.stack;
      window.historyIndex = savedData.index !== undefined ? savedData.index : window.historyStack.length - 1;
    } else {
      // 3. 否则重新初始化
      window.historyStack = [];
      window.historyIndex = -1;
      if (ctx.activeEditor) {
        window.historyStack.push({
          contentHtml: ctx.activeEditor.innerHTML,
          bg: ctx.activeEditor.style.background,
          bgImage: ctx.activeEditor.style.backgroundImage,
          border: ctx.activeEditor.style.border,
          offset: null
        });
        window.historyIndex = 0;
        saveHistoryToDisk();
      }
    }
  }

  // 保存到硬盘
  function saveHistoryToDisk() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify({
        stack: window.historyStack,
        index: window.historyIndex,
        timestamp: Date.now() // 每次保存刷新时间戳
      }));
    } catch (e) {
      console.warn('历史记录保存失败（可能超出存储限制）');
    }
  }

  setTimeout(initHistory, 50);

  window.pushHistoryGlobal = function () {
    if (window.isUndoRedoAction || !ctx.activeEditor) return;
    const currentEditor = ctx.activeEditor;
    const sel = window.getSelection();

    let savedOffset = null;
    if (sel.rangeCount > 0 && currentEditor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      savedOffset = { start: range.startOffset, end: range.endOffset };
    }

    const currentData = {
      contentHtml: currentEditor.innerHTML,
      bg: currentEditor.style.background,
      bgImage: currentEditor.style.backgroundImage,
      border: currentEditor.style.border,
      offset: savedOffset
    };

    // 如果和上一步完全一样，不记录
    if (window.historyStack.length > 0 && window.historyIndex >= 0) {
      const last = window.historyStack[window.historyIndex];
      if (last && last.contentHtml === currentData.contentHtml && last.bg === currentData.bg && last.bgImage === currentData.bgImage) {
        return;
      }
    }

    // 只要变了，就果断切断重做分支并压栈
    window.historyStack = window.historyStack.slice(0, window.historyIndex + 1);
    window.historyStack.push(currentData);

    if (window.historyStack.length > 50) {
      window.historyStack.shift(); // 丢最旧一条，指针同步回退，保持指向刚压入的新栈顶
      // historyIndex 保持不变：shift 后原 index+1 正好落在新数组的 index 位
    } else {
      window.historyIndex++;
    }

    saveHistoryToDisk(); // 每次记录后存盘
  };

  window.doUndoGlobal = function () {
    if (window.historyIndex > 0) {
      window.isUndoRedoAction = true;
      window.historyIndex--;
      const state = window.historyStack[window.historyIndex];
      const currentEditor = ctx.activeEditor;

      if (state) {
        currentEditor.innerHTML = state.contentHtml || '';
        currentEditor.style.background = state.bg || '';
        currentEditor.style.backgroundImage = state.bgImage || '';
        currentEditor.style.border = state.border || '';

        // 尝试恢复光标
        if (state.offset) {
          try {
            const range = document.createRange();
            const textNode = currentEditor.childNodes[0] || currentEditor;
            const maxOffset = textNode.textContent ? textNode.textContent.length : 0;
            range.setStart(textNode, Math.min(state.offset.start, maxOffset));
            range.setEnd(textNode, Math.min(state.offset.end, maxOffset));
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch (e) { }
        }

        syncActiveForm();
        queueSave();
        saveHistoryToDisk(); // 撤销后存盘
      }
      setTimeout(() => { window.isUndoRedoAction = false; }, 50);
    } else {
      toastError('没有可撤回的操作了');
    }
  };

  window.doRedoGlobal = function () {
    if (window.historyIndex < window.historyStack.length - 1) {
      window.isUndoRedoAction = true;
      window.historyIndex++;
      const state = window.historyStack[window.historyIndex];
      const currentEditor = ctx.activeEditor;

      if (state) {
        currentEditor.innerHTML = state.contentHtml || '';
        currentEditor.style.background = state.bg || '';
        currentEditor.style.backgroundImage = state.bgImage || '';
        currentEditor.style.border = state.border || '';

        // 恢复光标
        if (state.offset) {
          try {
            const range = document.createRange();
            const textNode = currentEditor.childNodes[0] || currentEditor;
            const maxOffset = textNode.textContent ? textNode.textContent.length : 0;
            range.setStart(textNode, Math.min(state.offset.start, maxOffset));
            range.setEnd(textNode, Math.min(state.offset.end, maxOffset));
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch (e) { }
        }

        syncActiveForm();
        queueSave();
        saveHistoryToDisk(); // 重做后存盘
      }
      setTimeout(() => { window.isUndoRedoAction = false; }, 50);
    } else {
      toastError('没有可重做的操作了');
    }
  };

  // 等 DOM 挂载完再初始化，防止初始抓取为空
  setTimeout(initHistory, 50);
  // ==================== 插入形状/符号面板（必须先定义） ====================
  const symbolPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', border: '1px solid rgba(0,0,0,.1)', width: '260px' } });
  document.body.appendChild(symbolPanel);

  const buildSymbolPanel = (panel) => {
    panel.style.display = 'flex';
    panel.style.flexDirection = 'column';
    panel.style.width = '210px'; // 整体变窄
    panel.style.padding = '8px'; // 减小面板整体内边距
    panel.innerHTML = '';

    const defaultSymbols = ['□', '△', '○', '☆', '→', '⇨', '✔', '✖', '⚠', '①', '②', '●', '■', '◆', '★', '✉', '☎', '☑', '☒', '⌛', '⟶', '⟹', '±', '∓', '∞', '∝', '∵', '∴', '≌', '∽', '∠', '⊥', '∥'];

    let favSymbols = [];
    try { favSymbols = JSON.parse(localStorage.getItem('kg_fav_symbols')) || []; } catch (e) { }

    let currentColor = '#2B2D42';
    try { currentColor = localStorage.getItem('kg_shape_color') || '#2B2D42'; } catch (e) { }

    const saveFavSymbols = () => { localStorage.setItem('kg_fav_symbols', JSON.stringify(favSymbols)); };

    const insertSymbol = (sym) => {
      ctx.activeEditor.focus();
      const sel = window.getSelection();
      sel.removeAllRanges();

      // 1. 恢复选区
      if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) {
        sel.addRange(ctx.savedRange);
      } else {
        const range = document.createRange();
        range.selectNodeContents(ctx.activeEditor);
        range.collapse(false);
        sel.addRange(range);
      }

      // 2. 插入符号
      document.execCommand('insertHTML', false, `<span style="color: ${currentColor}">${sym}</span>`);

      // 3. 保存数据（全部通过 ctx 来调用，避免报错）
      if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
      if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
      if (typeof ctx.queueSave === 'function') ctx.queueSave();

      // 4. 保存历史记录（走 ctx 的兜底）
      if (ctx.pushHistory) ctx.pushHistory();
      else if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();

      // 5. 更新缓存选区并关闭面板
      if (sel.rangeCount > 0) ctx.savedRange = sel.getRangeAt(0).cloneRange();
      if (typeof closePanels === 'function') closePanels();
    };

    // ================== 1. 顶部标题栏 ==================
    panel.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '4px', fontWeight: '600', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
      el('span', { text: '📦 符号' }),
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⭐ 收藏',
          style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px', color: '#B8860B' },
          onMousedown: (e) => e.preventDefault(),
          onClick: (e) => {
            e.stopPropagation();
            const inputEl = document.getElementById('custom-symbol-input');
            const val = inputEl ? inputEl.value.trim() : '';
            if (!val) return toastError('请先输入形状/文字');
            if (!favSymbols.includes(val)) {
              favSymbols.push(val); saveFavSymbols(); buildSymbolPanel(panel); toastSuccess('已加入收藏');
            } else { toastError('已在收藏中'); }
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⚙️ 管理',
          style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px', color: 'var(--primary)' },
          onMousedown: (e) => e.preventDefault(),
          onClick: (e) => { e.stopPropagation(); openFavManager(); }
        })
      ])
    ]));

    // ================== 2. 符号网格 ==================
    const orderedSymbols = [...new Set([...favSymbols, ...defaultSymbols])];
    const grid = el('div', {
      style: {
        display: 'grid',
        gridTemplateColumns: 'repeat(4, 1fr)', // 固定4列
        gap: '3px', // 间距
        maxHeight: '102px', // 30px * 3行 + 3px * 2间距 = 96px，留6px容错
        overflowY: 'auto',
        padding: '0',
        alignContent: 'start'
      }
    });

    orderedSymbols.forEach(sym => {
      const isFav = favSymbols.includes(sym);
      grid.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost',
        style: {
          padding: '0',
          fontSize: '16px', // 字号稍微调大填补视觉
          height: '30px',   // 高度压缩
          width: '100%',
          background: isFav ? 'rgba(255,209,102,0.15)' : 'var(--bg)',
          border: isFav ? '1px solid rgba(255,209,102,0.4)' : '1px solid transparent',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          borderRadius: '4px',
          color: currentColor,
          boxSizing: 'border-box'
        },
        innerHTML: sym,
        onMousedown: (e) => { e.preventDefault(); e.stopPropagation(); },
        onClick: () => insertSymbol(sym),
        onContextMenu: (e) => {
          e.preventDefault();
          if (isFav) { favSymbols = favSymbols.filter(s => s !== sym); toastSuccess('已取消收藏'); }
          else { favSymbols.push(sym); toastSuccess('已收藏'); }
          saveFavSymbols(); buildSymbolPanel(panel);
        }
      }));
    });
    panel.appendChild(grid);

    // ================== 3. 颜色选择区 ==================
    panel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '6px', paddingTop: '6px' } }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
        el('div', { style: { fontSize: '11px', fontWeight: 'bold', color: 'var(--text-2)' }, text: '🎨 颜色' }),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '管理',
            style: { padding: '0 2px', fontSize: '11px', color: 'var(--text-2)', height: 'auto', minHeight: '16px' },
            onClick: (e) => { e.preventDefault(); openGlobalFavColorManager(); }
          }),
          (() => {
            const colorInput = document.createElement('input');
            colorInput.type = 'color';
            colorInput.value = currentColor;
            colorInput.className = 'color-swatch-btn';
            colorInput.style.cssText = 'width:14px; height:14px; padding:0; border:none; cursor:pointer;';
            colorInput.addEventListener('change', (ev) => {
              currentColor = ev.target.value;
              localStorage.setItem('kg_shape_color', currentColor);
              buildSymbolPanel(panel);
            });
            return el('label', { style: { display: 'flex', alignItems: 'center', gap: '2px', cursor: 'pointer', fontSize: '11px', color: 'var(--primary-dark)' } }, [
              colorInput, el('span', { text: '自定义' })
            ]);
          })()
        ])
      ]),

      (() => {
        const wrap = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 14px)', gap: '3px', justifyContent: 'start' } });
        const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
        let favColors = [];
        try { favColors = JSON.parse(localStorage.getItem('kg_fav_colors') || '[]'); } catch (e) { }
        const extraColors = favColors.map(c => typeof c === 'string' ? c : c.hex).filter(c => c && !basicColors.includes(c));
        const allColors = [...basicColors, ...extraColors, 'transparent'];

        allColors.forEach(c => {
          if (!c) return;
          const isTransparent = c === 'transparent';
          const isSelected = currentColor === c;
          wrap.appendChild(el('div', {
            style: {
              width: '14px', height: '14px', borderRadius: '3px',
              background: isTransparent ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : c,
              cursor: 'pointer',
              border: isSelected ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
              transform: isSelected ? 'scale(1.1)' : 'scale(1)',
              transition: 'all 0.15s', boxSizing: 'border-box'
            },
            onMousedown: (e) => e.preventDefault(),
            onClick: () => {
              currentColor = isTransparent ? '#000000' : c;
              localStorage.setItem('kg_shape_color', currentColor);
              buildSymbolPanel(panel);
            }
          }));
        });
        return wrap;
      })()
    ]));

    // ================== 4. 底部操作区 ==================
    const customRow = el('div', { style: { display: 'flex', gap: '3px', marginTop: '6px', borderTop: '1px dashed rgba(0,0,0,.1)', paddingTop: '6px', alignItems: 'center' } }, [
      el('input', {
        type: 'text', placeholder: '自定义...', id: 'custom-symbol-input',
        style: { flex: '1', minWidth: '0', padding: '3px 4px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '11px', outline: 'none', background: 'var(--bg)', color: 'var(--text)' },
        onMousedown: (e) => e.stopPropagation()
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '插入',
        style: { padding: '0 4px', height: '22px', minHeight: '22px', fontSize: '11px', flexShrink: '0', borderRadius: '4px' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => {
          const val = document.getElementById('custom-symbol-input').value.trim();
          if (!val) return;
          if (!favSymbols.includes(val) && !defaultSymbols.includes(val)) { favSymbols.push(val); saveFavSymbols(); }
          insertSymbol(val);
        }
      }),
      el('label', {
        class: 'btn btn-sm btn-ghost',
        style: { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px', height: '22px', minHeight: '22px', fontSize: '11px', flexShrink: '0', background: 'rgba(142,202,230,.1)', color: 'var(--primary-dark)', border: '1px solid rgba(142,202,230,.3)', borderRadius: '4px', cursor: 'pointer', margin: '0' },
        title: '上传自定义形状图片',
        onMousedown: (e) => e.preventDefault()
      }, [
        el('span', { text: '🖼️' }),
        el('input', {
          type: 'file', accept: 'image/png, image/svg+xml', style: { display: 'none' },
          onChange: (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const url = URL.createObjectURL(file);
            ctx.activeEditor.focus();
            const sel = window.getSelection();
            sel.removeAllRanges();
            if (ctx.savedRange && ctx.activeEditor.contains(ctx.savedRange.startContainer)) sel.addRange(ctx.savedRange);
            document.execCommand('insertHTML', false, `<img src="${url}" style="display:inline-block; vertical-align:middle; max-height:1.2em; width:auto; margin:0 2px;" />`);
            syncActiveForm(); saveExplainRange(); queueSave(); pushHistory(); closePanels();
          }
        })
      ]),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { padding: '0 4px', height: '22px', minHeight: '22px', fontSize: '11px', flexShrink: '0', borderRadius: '4px', color: 'var(--text-2)' },
        onMousedown: (e) => e.preventDefault(),
        onClick: () => closePanels()
      })
    ]);
    panel.appendChild(customRow);

    // ================== 5. 形状收藏管理 ==================
    function openFavManager() {
      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      const box = el('div', { class: 'confirm-box', style: { maxWidth: '300px', padding: '16px' } });
      let selectedFavs = new Set();

      const renderManager = () => {
        box.innerHTML = '';
        box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' } }, [
          el('h3', { text: '⭐ 管理形状收藏', style: { margin: 0, fontSize: '15px' } }),
          el('div', { style: { display: 'flex', gap: '4px' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: (e) => { e.preventDefault(); favSymbols.forEach((_, i) => selectedFavs.add(i)); renderManager(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: (e) => { e.preventDefault(); selectedFavs.clear(); renderManager(); } }),
            el('button', {
              class: 'btn btn-sm btn-danger', text: `删除(${selectedFavs.size})`, style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: (e) => {
                e.preventDefault(); if (selectedFavs.size === 0) return;
                favSymbols = favSymbols.filter((_, i) => !selectedFavs.has(i));
                selectedFavs.clear(); saveFavSymbols(); renderManager(); buildSymbolPanel(panel);
              }
            })
          ])
        ]));

        const list = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '16px', maxHeight: '200px', overflowY: 'auto', minHeight: '40px' } });
        if (favSymbols.length === 0) { list.appendChild(el('div', { text: '暂无收藏', style: { fontSize: '12px', color: 'var(--text-2)', width: '100%', textAlign: 'center', padding: '10px 0' } })); }
        else {
          favSymbols.forEach((sym, idx) => {
            const isSelected = selectedFavs.has(idx);
            list.appendChild(el('div', {
              style: { width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: isSelected ? 'rgba(239,71,111,0.1)' : 'var(--bg)', border: isSelected ? '1px solid var(--danger)' : '1px solid #ddd', borderRadius: '4px', position: 'relative', cursor: 'pointer', fontSize: '16px' },
              innerHTML: sym,
              onClick: () => { if (isSelected) selectedFavs.delete(idx); else selectedFavs.add(idx); renderManager(); }
            }));
          });
        }
        box.appendChild(list);
        box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } }, [
          el('button', { class: 'btn btn-sm btn-danger', text: '清空全部', onClick: () => { if (confirm('确定清空所有收藏吗？')) { favSymbols = []; selectedFavs.clear(); saveFavSymbols(); renderManager(); buildSymbolPanel(panel); } } }),
          el('button', { class: 'btn btn-sm btn-primary', text: '完成', onClick: () => mask.remove() })
        ]));
      };
      renderManager();
      mask.appendChild(box);
      mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
      document.body.appendChild(mask);
    }
  };

  // 先定义 btnSymbol
  const symbolIconSvg = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
  let btnSymbol = createToolBtn(symbolIconSvg, '插入形状/符号', () => showPanelAtBtn(symbolPanel, btnSymbol, buildSymbolPanel));

  // 5. 渲染工具栏按钮（按正确顺序组装）
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  toolbarInner.appendChild(createToolBtn(icons.bold, '加粗', () => execFormat('bold')));
  toolbarInner.appendChild(createToolBtn(icons.italic, '斜体', () => execFormat('italic')));

  // 插入形状按钮（因为上面已经 let 定义了，这里直接 append 不会报错）
  toolbarInner.appendChild(btnSymbol);

  // 【正确初始化：先定义，再塞入】
  let btnDeco = createToolBtn(icons.underline, '文字修饰 (下划线/线条)', () => showPanelAtBtn(colorPanel, btnDeco, buildTextDecoPanel));
  let btnColor = createToolBtn(icons.color, '文字颜色', () => showPanelAtBtn(colorPanel, btnColor, buildColorPanel('foreColor')));
  let btnHighLight = createToolBtn(icons.highlight, '背景高亮', () => showPanelAtBtn(colorPanel, btnHighLight, buildColorPanel('hiliteColor')));

  toolbarInner.appendChild(btnDeco);
  toolbarInner.appendChild(btnColor);
  toolbarInner.appendChild(btnHighLight);

  // ================== 搜索/替换 … 清空全部 这 7 个按钮，整体挪到「背景高亮」后面 ==================
  // ================== 把外部传进来的 3 个按钮加进来 ==================
  if (extraButtons && extraButtons.length > 0) {
    // 1. 先加一条细分割线，与前面的排版按钮隔开
    toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

    // 2. 把 搜索/替换、插入双向链接、连接管理 依次加进去
    extraButtons.forEach(btn => toolbarInner.appendChild(btn));
  }

  // 分隔线
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  toolbarInner.appendChild(createToolBtn(icons.undo, '撤销', () => { window.doUndoGlobal(); }));
  toolbarInner.appendChild(createToolBtn(icons.redo, '重做', () => { window.doRedoGlobal(); }));
  // 替换原本的 createToolBtn(icons.clear...)
  toolbarInner.appendChild(el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: '0 6px', fontSize: '12px', color: 'var(--text-2)', height: '32px', display: 'flex', alignItems: 'center' },
    title: '清格式',
    onMousedown: (e) => e.preventDefault(),
    onClick: () => execFormat('removeFormat')
  }, [
    el('span', { innerHTML: icons.clear, style: { display: 'flex', marginRight: '4px' } }),
    el('span', { text: '清格式' })
  ]));

  // 清空全部按钮
  toolbarInner.appendChild(createToolBtn(icons.eraseAll, '清空全部', () => {
    if (confirm('⚠️ 确定要清空所有文字吗？')) {
      ctx.activeEditor.innerHTML = '';
      if (ctx.activeEditor === contentInput) ctx.form.content = '';
      else ctx.form.explanation = '';

      ctx.activeEditor.style.removeProperty('font-size');
      syncActiveForm();
      queueSave();
      pushHistory();
    }
  }));

  // 分隔符
  toolbarInner.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,.1)', margin: '0 4px' } }));

  // ================== 智能选择按钮（全选 / 按句 / 按字数） ==================
  const selectAllBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '☑️',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '智能选择',
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => {
      e.stopPropagation();

      const oldPanel = document.getElementById('smart-select-panel');
      if (oldPanel) { oldPanel.remove(); return; }

      const targetEditor = (typeof activeEditor !== 'undefined' ? activeEditor : ctx.activeEditor);
      if (!targetEditor) return toastError('未找到编辑器');

      // 创建面板，加入 maxHeight 和 overflowY 防溢出
      const panel = el('div', {
        id: 'smart-select-panel',
        style: {
          position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px',
          borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', display: 'flex',
          flexDirection: 'column', width: '220px', gap: '6px', border: '1px solid rgba(0,0,0,.1)',
          maxHeight: '70vh', overflowY: 'auto', overscrollBehavior: 'contain'
        }
      });
      document.body.appendChild(panel);

      // 智能定位：空间不足自动向上弹
      const rect = selectAllBtn.getBoundingClientRect();
      let left = rect.left;
      if (left + 220 > window.innerWidth) left = window.innerWidth - 230;
      panel.style.left = left + 'px';

      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow > 350) {
        panel.style.top = (rect.bottom + 8) + 'px';
      } else {
        panel.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
      }

      // 点击外部关闭
      setTimeout(() => {
        document.addEventListener('pointerdown', function close(ev) {
          if (!panel.contains(ev.target) && !selectAllBtn.contains(ev.target)) {
            panel.remove();
            document.removeEventListener('pointerdown', close);
          }
        });
      }, 10);

      // 核心应用选区函数
      const applySelection = (mode, value, sepsForNum = '。') => {
        targetEditor.focus();
        const sel = window.getSelection();

        if (typeof savedRange !== 'undefined' && savedRange && targetEditor.contains(savedRange.startContainer)) {
          sel.removeAllRanges();
          sel.addRange(savedRange);
        }

        if (mode === 'all') {
          const range = document.createRange();
          range.selectNodeContents(targetEditor);
          sel.removeAllRanges(); sel.addRange(range);
          if (typeof saveExplainRange === 'function') saveExplainRange();
          panel.remove(); return;
        }

        let startNode = sel.anchorNode;
        if (!startNode || !targetEditor.contains(startNode)) return toastError('请先在文字中点击鼠标放置光标');

        let blockNode = startNode.nodeType === Node.TEXT_NODE ? startNode.parentNode : startNode;
        if (blockNode === targetEditor) blockNode = targetEditor;

        const fullText = blockNode.textContent || '';
        const preRange = document.createRange();
        preRange.setStart(blockNode, 0);
        preRange.setEnd(sel.anchorNode, sel.anchorOffset);

        const cursorIndex = preRange.toString().length;
        let startIndex = cursorIndex;
        let endIndex = cursorIndex;

        if (mode === 'sentence') {
          // 找下一个截止符
          const separators = value || '，,。.；;！!？?';
          while (endIndex < fullText.length && !separators.includes(fullText[endIndex])) {
            endIndex++;
          }
          if (endIndex < fullText.length) endIndex++;
        }
        else if (mode === 'sentenceNum') {
          // 找 N 个截止符
          const separators = sepsForNum;
          const targetSentenceNum = parseInt(value) || 1;
          let foundCount = 0;

          while (endIndex < fullText.length) {
            const char = fullText[endIndex];
            endIndex++;
            if (separators.includes(char)) {
              foundCount++;
              if (foundCount >= targetSentenceNum) break; // 找够了 N 句就停
            }
          }
        }
        else if (mode === 'char') {
          const num = parseInt(value) || 1;
          endIndex = Math.min(fullText.length, cursorIndex + num);
        }

        // 映射回 DOM 节点（修复高亮导致截取失败的问题）
        const newRange = document.createRange();
        const walker = document.createTreeWalker(blockNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null, false);

        let currentTextIndex = 0;
        let startNodeTarget = null, startOffset = 0;
        let endNodeTarget = null, endOffset = 0;
        let node;

        // 递归遍历所有文本节点，无视高亮或加粗等样式的干扰
        const findAllTextNodes = (root) => {
          const textNodes = [];
          const treeWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
          let n;
          while (n = treeWalker.nextNode()) {
            textNodes.push(n);
          }
          return textNodes;
        };

        const textNodes = findAllTextNodes(blockNode);

        for (let i = 0; i < textNodes.length; i++) {
          node = textNodes[i];
          const nodeLength = node.textContent.length;

          // 找起点
          if (!startNodeTarget && currentTextIndex + nodeLength >= startIndex) {
            startNodeTarget = node;
            startOffset = startIndex - currentTextIndex;
          }
          // 找终点
          if (!endNodeTarget && currentTextIndex + nodeLength >= endIndex) {
            endNodeTarget = node;
            endOffset = endIndex - currentTextIndex;
            break;
          }
          currentTextIndex += nodeLength;
        }

        if (startNodeTarget && endNodeTarget) {
          newRange.setStart(startNodeTarget, startOffset);
          newRange.setEnd(endNodeTarget, endOffset);
          sel.removeAllRanges(); sel.addRange(newRange);

          const rect = newRange.getBoundingClientRect();
          if (rect.top < 0 || rect.bottom > window.innerHeight) {
            newRange.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        } else {
          toastError('无法精确选中该区域');
        }

        if (typeof saveExplainRange === 'function') saveExplainRange();
        panel.remove();
      };

      // 1. 全选 / 取消（并排版）
      panel.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '6px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选全部',
          style: {
            flex: '1',
            height: '28px', minHeight: '28px',
            background: 'rgba(186, 255, 201, 0.4)', // 淡绿色背景
            color: '#2E7D32',                      // 深绿色文字
            border: '1px solid rgba(186, 255, 201, 0.8)',
            fontSize: '12px', justifyContent: 'center', fontWeight: 'bold'
          },
          onClick: () => applySelection('all')
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: {
            flex: '1',
            height: '28px', minHeight: '28px',
            background: 'var(--bg)',
            color: 'var(--text-2)',
            border: '1px solid rgba(0,0,0,0.08)',
            fontSize: '12px', justifyContent: 'center'
          },
          onClick: () => panel.remove()
        })
      ]));

      // ================= 2. 按符号选择 =================
      const sepWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });

      // 标题行
      sepWrap.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('div', { style: { fontSize: '11px', fontWeight: 'bold', color: 'var(--text-2)' }, text: '按符号选择' }),
        el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
          el('div', { style: { display: 'flex', gap: '4px' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 4px', height: '20px', minHeight: '20px', fontSize: '10px', color: 'var(--primary-dark)' }, onClick: () => { savedSeps.forEach(s => selectedSeps.add(s)); saveSelected(); renderTags(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '0 4px', height: '20px', minHeight: '20px', fontSize: '10px', color: 'var(--primary-dark)' }, onClick: () => { selectedSeps.clear(); saveSelected(); renderTags(); } })
          ]),
          el('button', { class: 'btn btn-sm btn-ghost', text: '⚙️', style: { padding: '0 4px', height: '20px', minHeight: '20px', fontSize: '11px' }, title: '管理断句符号', onClick: (e) => { e.preventDefault(); openTagManager('symbol'); } })
        ])
      ]));

      // 预设：按符号选择（最全断句符号）
      const defaultSeps = [
        '。', '！', '？', '；', '，', '、', '：', '…',
        '.', '!', '?', ';', ',', ':', '\n', '—'
      ];

      let savedSeps = [];
      try { savedSeps = JSON.parse(localStorage.getItem('kg_custom_seps') || '[]'); } catch (e) { savedSeps = []; }
      if (savedSeps.length === 0) savedSeps = [...defaultSeps];
      savedSeps = [...new Set(savedSeps)];

      let selectedSeps = new Set();
      try {
        const savedSelected = JSON.parse(localStorage.getItem('kg_selected_seps') || '[]');
        if (savedSelected.length > 0) {
          // 过滤掉已经被删掉的符号
          savedSelected.forEach(s => { if (savedSeps.includes(s)) selectedSeps.add(s); });
        } else {
          // 默认只选中句号
          selectedSeps = new Set(['。']);
        }
      } catch (e) {
        selectedSeps = new Set(['。']);
      }

      const saveSelected = () => { localStorage.setItem('kg_selected_seps', JSON.stringify(Array.from(selectedSeps))); };
      const tagsContainer = el('div', {
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          gap: '4px', // 间距改为 4px（你截图里看起来像 8px）
          maxHeight: '72px',
          overflowY: 'auto',
          padding: '2px 0'
        }
      });

      const renderTags = () => {
        tagsContainer.innerHTML = '';
        savedSeps.forEach(sep => {
          const isSelected = selectedSeps.has(sep);
          tagsContainer.appendChild(el('div', {
            style: {
              // 缩小宽高，去掉多余的 padding，压缩字体
              width: '24px',
              height: '24px',
              borderRadius: '4px', // 如果你想保持圆角矩形的感觉用 4px，如果想圆形改成 50%
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '12px',
              cursor: 'pointer',
              padding: '0', // 清除默认内边距
              margin: '0',
              boxSizing: 'border-box',
              border: `1px solid ${isSelected ? 'var(--primary)' : 'rgba(0,0,0,0.1)'}`,
              background: isSelected ? 'rgba(142,202,230,0.15)' : 'var(--bg)',
              color: isSelected ? 'var(--primary-dark)' : 'var(--text-2)',
              userSelect: 'none',
              transition: 'all 0.15s'
            },
            text: sep,
            onClick: () => {
              if (selectedSeps.has(sep)) selectedSeps.delete(sep);
              else selectedSeps.add(sep);
              saveSelected();
              renderTags();
            }
          }));
        });
      };
      renderTags();
      sepWrap.appendChild(tagsContainer);

      sepWrap.appendChild(el('button', {
        class: 'btn btn-sm btn-primary', text: '选中到下一个符号',
        style: { height: '24px', minHeight: '24px', fontSize: '11px', width: '100%' },
        onClick: () => applySelection('sentence', Array.from(selectedSeps).join('') || '。')
      }));
      panel.appendChild(sepWrap);

      panel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', margin: '2px 0' } }));

      // ================= 3. 按句 / 按字（两列并排紧凑版 + 独立句号管理） =================
      let sentenceCount = parseInt(localStorage.getItem('kg_sel_sentence_count')) || 1;
      let charCount = parseInt(localStorage.getItem('kg_sel_char_count')) || 5;

      // 默认按句拦截的符号（包含回车换行）
      const defaultSentenceSeps = [
        '。', '！', '？', '；', '，', '、', '：', '…',
        '.', '!', '?', ';', ',', ':', '\n', '—'
      ];

      let sentenceSeps = [];
      try {
        // 从存储读取，如果之前存过就直接用
        sentenceSeps = JSON.parse(localStorage.getItem('kg_sentence_seps') || '[]');
      } catch (e) { sentenceSeps = []; }
      if (sentenceSeps.length === 0) sentenceSeps = [...defaultSentenceSeps];

      const createNumControl = (label, initialVal, setter, actionText, actionMode, saveKey, isSentenceMode) => {
        const inputEl = el('input', {
          type: 'number', value: initialVal, min: '1', max: '999',
          style: {
            width: '40px', height: '26px', textAlign: 'center', padding: '0',
            borderRadius: '4px', border: '1px solid #ccc', fontSize: '13px',
            outline: 'none', background: 'var(--card)', color: 'var(--text)',
            flexShrink: '0', WebkitAppearance: 'none', margin: '0'
          }
        });

        inputEl.style.setProperty('-moz-appearance', 'textfield');
        inputEl.style.setProperty('appearance', 'textfield');

        inputEl.addEventListener('input', (e) => {
          const raw = e.target.value.trim();
          if (raw === '') { setter(1); return; }
          const v = parseInt(raw) || 1;
          setter(v);
        });

        inputEl.addEventListener('blur', () => {
          let v = parseInt(inputEl.value);
          if (isNaN(v) || v < 1) v = 1;
          inputEl.value = v;
          setter(v);
        });

        const handleUpdate = (val) => {
          const v = Math.max(1, Math.min(999, val));
          setter(v);
          inputEl.value = v;
          localStorage.setItem(saveKey, v);
        };

        // 给标题行强制高度，确保左右对齐
        const headerRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: '22px' } }, [
          el('div', { style: { fontSize: '11px', fontWeight: 'bold', color: 'var(--text-2)' }, text: label }),
          // 齿轮按钮：强制 16x16，极小
          isSentenceMode ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '⚙️',
            style: { padding: '0', width: '16px', height: '16px', minHeight: '16px', fontSize: '10px', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center' },
            title: '管理按句拦截符号（注：包含回车/换行）',
            onClick: (e) => { e.preventDefault(); openTagManager('sentence'); }
          })
            // 如果不是齿轮，放一个透明的占位符，保证高度一致
            : el('div', { style: { width: '16px', height: '16px' } })
        ]);

        return el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' } }, [
          headerRow,
          el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '2px' } }, [
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '-',
              style: {
                width: '24px', height: '26px', minHeight: '26px', padding: '0', fontSize: '14px',
                background: 'var(--bg)', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: '0', touchAction: 'manipulation', border: '1px solid rgba(0,0,0,0.05)'
              },
              onMousedown: (e) => e.preventDefault(),
              onClick: (e) => {
                e.preventDefault();
                let current = parseInt(inputEl.value) || 1;
                if (current > 1) handleUpdate(current - 1);
              }
            }),
            inputEl,
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '+',
              style: {
                width: '24px', height: '26px', minHeight: '26px', padding: '0', fontSize: '14px',
                background: 'var(--bg)', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: '0', touchAction: 'manipulation', border: '1px solid rgba(0,0,0,0.05)'
              },
              onMousedown: (e) => e.preventDefault(),
              onClick: (e) => {
                e.preventDefault();
                let current = parseInt(inputEl.value) || 1;
                handleUpdate(current + 1);
              }
            })
          ]),

          el('button', {
            class: 'btn btn-sm btn-primary', text: actionText,
            style: { height: '26px', minHeight: '26px', fontSize: '11px', width: '100%', borderRadius: '4px', marginTop: '2px' },
            onClick: () => {
              let finalVal = parseInt(inputEl.value);
              if (isNaN(finalVal) || finalVal < 1) {
                finalVal = 1;
                inputEl.value = 1;
                setter(1);
              }
              actionMode(finalVal);
            }
          })
        ]);
      };

      panel.appendChild(el('div', { style: { display: 'flex', gap: '8px' } }, [
        // 按句选择（将 \n 传入，并在提示中说明）
        createNumControl('按句选择', sentenceCount, (v) => sentenceCount = v, '选句数', () => applySelection('sentenceNum', sentenceCount, sentenceSeps.join('')), 'kg_sel_sentence_count', true),
        // 按字数选择
        createNumControl('按字数选择', charCount, (v) => charCount = v, '选字数', () => applySelection('char', charCount), 'kg_sel_char_count', false)
      ]));

      // ================= 通用标签管理弹窗（符号 / 按句） =================
      function openTagManager(type) {
        // type 可以是 'symbol' (按符号) 或 'sentence' (按句)
        const isSentenceMode = type === 'sentence';

        // 获取对应的数据源
        let currentList = isSentenceMode ? [...sentenceSeps] : [...savedSeps];
        let defaultList = isSentenceMode ? defaultSentenceSeps : defaultSeps;
        let currentSelected = new Set();

        const storageKey = isSentenceMode ? 'kg_sentence_seps' : 'kg_custom_seps';
        const titleText = isSentenceMode ? '管理按句拦截符号' : '管理断句符号';

        const msk = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
        const mBox = el('div', { class: 'confirm-box', style: { maxWidth: '340px', padding: '16px' } });

        const renderManager = () => {
          mBox.innerHTML = '';

          // ================= 1. 顶部操作栏（恢复默认 / 标题 / 取消完成） =================
          mBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } }, [
            // 左侧：恢复默认
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '恢复默认',
              style: { fontSize: '11px', padding: '0 6px', height: '24px', color: 'var(--text-2)', border: '1px solid rgba(0,0,0,0.1)' },
              onClick: () => {
                currentList = [...defaultList];
                currentSelected.clear();
                renderManager();
              }
            }),
            // 中间：标题
            el('h3', { text: titleText, style: { fontSize: '14px', margin: 0, fontWeight: 'bold' } }),
            // 右侧：取消 / 完成
            el('div', { style: { display: 'flex', gap: '6px' } }, [
              el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '0 8px', height: '24px', fontSize: '12px', background: 'var(--bg)' }, onClick: () => msk.remove() }),
              el('button', {
                class: 'btn btn-sm btn-primary', text: '完成', style: { padding: '0 8px', height: '24px', fontSize: '12px' }, onClick: () => {
                  if (isSentenceMode) {
                    sentenceSeps = [...currentList];
                    localStorage.setItem(storageKey, JSON.stringify(sentenceSeps));
                  } else {
                    savedSeps = [...currentList];
                    localStorage.setItem(storageKey, JSON.stringify(savedSeps));
                    selectedSeps.forEach(s => { if (!savedSeps.includes(s)) selectedSeps.delete(s); });
                    saveSelected();
                    renderTags();
                  }
                  msk.remove();
                  toastSuccess('符号列表已更新');
                }
              })
            ])
          ]));

          // 换行符提示文字
          if (isSentenceMode) {
            mBox.appendChild(el('div', {
              style: { fontSize: '10px', color: 'var(--text-3)', marginBottom: '6px', textAlign: 'left', lineHeight: '1.2' },
              text: '注：符号 ↵ 代表按下回车键（换行）'
            }));
          }

          // ================= 2. 标签列表 =================
          const listWrap = el('div', {
            style: {
              display: 'flex',
              flexWrap: 'wrap',
              gap: '4px', // 收紧间距
              maxHeight: '150px',
              overflowY: 'auto',
              marginBottom: '12px'
            }
          });

          currentList.forEach(sep => {
            const isSel = currentSelected.has(sep);
            listWrap.appendChild(el('div', {
              style: {
                width: '24px',
                height: '24px',
                borderRadius: '4px', // 小方块圆角
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '12px',
                cursor: 'pointer',
                padding: '0',
                boxSizing: 'border-box',
                border: `1px solid ${isSel ? 'var(--danger)' : 'rgba(0,0,0,0.1)'}`,
                background: isSel ? 'rgba(239,71,111,0.1)' : 'var(--bg)',
                color: isSel ? 'var(--danger)' : 'var(--text)',
                position: 'relative' // 为了定位右上角的小勾
              },
              title: sep === '\n' ? '↵ (换行)' : sep, // 鼠标悬浮提示
              onClick: () => {
                if (isSel) currentSelected.delete(sep); else currentSelected.add(sep);
                renderManager();
              }
            }, [
              // 因为框很小，用右下角或右上角的小勾代替原来的文字
              isSel ? el('span', {
                text: '✓',
                style: {
                  position: 'absolute', top: '-4px', right: '-4px',
                  fontSize: '10px', color: '#fff', background: 'var(--danger)',
                  borderRadius: '50%', width: '12px', height: '12px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }
              }) : null,
              // 如果是换行符，就显示一个特殊的小符号
              el('span', { text: sep === '\n' ? '↵' : sep })
            ]));
          });
          mBox.appendChild(listWrap);

          // ================= 3. 添加 + 管理工具条 =================
          mBox.appendChild(el('div', { style: { display: 'flex', flexWrap: 'nowrap', gap: '4px', alignItems: 'center', marginBottom: '4px', width: '100%' } }, [
            // 输入框（缩小为固定 90px，防换行）
            el('input', {
              id: 'new-tag-input', type: 'text', placeholder: '自定义', maxLength: '3',
              style: { width: '90px', flexShrink: '0', padding: '4px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none' }
            }),
            // 添加按钮
            el('button', {
              class: 'btn btn-sm btn-primary', text: '添加', style: { height: '26px', padding: '0 8px', flexShrink: '0' },
              onClick: () => {
                const val = document.getElementById('new-tag-input').value.trim();
                if (val && !currentList.includes(val)) {
                  currentList.push(val);
                  document.getElementById('new-tag-input').value = '';
                  renderManager();
                } else if (currentList.includes(val)) {
                  toastError('该符号已存在');
                }
              }
            }),
            // 全选/全不选/删除
            el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '0 4px', height: '24px', flexShrink: '0' }, onClick: () => { currentList.forEach(s => currentSelected.add(s)); renderManager(); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '11px', padding: '0 4px', height: '24px', flexShrink: '0' }, onClick: () => { currentSelected.clear(); renderManager(); } }),
            el('button', {
              class: 'btn btn-sm btn-danger', text: `删除(${currentSelected.size})`, style: { fontSize: '11px', padding: '0 4px', height: '24px', flexShrink: '0' }, onClick: () => {
                if (currentSelected.size === 0) return;
                currentList = currentList.filter(s => !currentSelected.has(s));
                currentSelected.clear();
                renderManager();
              }
            })
          ]));
        };

        renderManager();
        msk.appendChild(mBox);
        document.body.appendChild(msk);
      }
    }
  });

  // 先把全选按钮插到最前面
  toolbarInner.insertBefore(selectAllBtn, toolbarInner.firstChild);

  // 再把复制按钮插到全选按钮的后面
  if (typeof copyBtn !== 'undefined' && copyBtn) {
    toolbarInner.insertBefore(copyBtn, selectAllBtn.nextSibling);
  }

  // ==================== 5. 格式状态显示 ====================
  const formatStatus = el('div', {
    style: {
      display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap',
      fontSize: '11px', color: 'var(--text-2)', padding: '2px 6px',
      borderLeft: '1px solid rgba(0,0,0,.1)', marginLeft: '4px', minHeight: '20px'
    }
  });
  toolbarInner.appendChild(formatStatus);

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

        const box = el('div', { class: 'confirm-box', style: { maxWidth: '360px', width: '90%', padding: '12px 16px', display: 'flex', flexDirection: 'column' } }, [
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
  updateClipboardStatus();
  toolbarInner.appendChild(clipboardStatus);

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


  return { wrapper: toolbarWrapper, explainOcrBtn, execFormat };
}