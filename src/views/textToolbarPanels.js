import { el } from '../utils/dom.js';
import { confirmBox } from '../ui/confirm.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { dbPut } from '../db.js';
import { refreshFloatingPanels } from '../utils/floatPanel.js';
import { enableDragReorder, isRecentTouch } from '../ui/reorder.js';
import { objectBeforeFormat, objectAfterFormat, objectThemeColor } from '../utils/objectEditBridge.js';

// ==================== 通用颜色收藏管理弹窗（顶层独立函数，原样搬运）====================
function openGlobalFavColorManager() {
  let selected = new Set();
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

  const renderManager = () => {
    mask.innerHTML = '';
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '280px', padding: '12px 16px' } });
    box.appendChild(el('h3', { text: '⭐ 管理收藏颜色', style: { fontSize: '14px', margin: '0 0 10px 0', color: 'var(--text)' } }));

    let favColors = [];
    try { favColors = JSON.parse(localStorage.getItem('kg_fav_colors') || '[]'); } catch (e) { }

    const list = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 18px)', gap: '3px', marginBottom: '12px', justifyContent: 'start' } });

    if (favColors.length === 0) {
      list.appendChild(el('div', { text: '暂无收藏颜色', style: { gridColumn: '1 / -1', textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '10px 0' } }));
    } else {
      favColors.forEach((c) => {
        const hex = typeof c === 'string' ? c : c.hex;
        const isSel = selected.has(hex);
        const swatch = el('div', {
          style: {
            width: '18px', height: '18px', background: hex === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : hex,
            borderRadius: '3px', cursor: 'pointer',
            border: isSel ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
            position: 'relative', boxSizing: 'border-box'
          },
          title: `${hex}（长按拖动调整顺序）`,
          'data-fav-sort': '1',
          onClick: () => { if (isSel) selected.delete(hex); else selected.add(hex); renderManager(); }
        }, [
          isSel ? el('span', {
            text: '✓', style: { position: 'absolute', top: '-4px', right: '-4px', background: 'var(--primary)', color: '#fff', borderRadius: '50%', width: '12px', height: '12px', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center' }
          }) : null
        ]);
        swatch._favItem = c;
        list.appendChild(swatch);
      });
      enableDragReorder(list, '[data-fav-sort="1"]', (nodes) => {
        const next = nodes.map(n => n._favItem).filter(v => v !== undefined);
        if (!next.length) return;
        favColors = next;
        try { localStorage.setItem('kg_fav_colors', JSON.stringify(next)); } catch (e) { }
        document.querySelectorAll('.edit-point-panel').forEach(p => {
          if (p.style.display === 'flex') p.dispatchEvent(new Event('refresh-req'));
        });
      });
    }
    box.appendChild(list);

    const actionRow = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { favColors.forEach(c => selected.add(typeof c === 'string' ? c : c.hex)); renderManager(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { selected.clear(); renderManager(); } }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: `删除(${selected.size})`, style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => {
          if (selected.size === 0) return;
          const newList = favColors.filter(c => !selected.has(typeof c === 'string' ? c : c.hex));
          localStorage.setItem('kg_fav_colors', JSON.stringify(newList));
          selected.clear(); renderManager();
          document.querySelectorAll('.edit-point-panel').forEach(p => {
            if (p.style.display === 'flex') p.dispatchEvent(new Event('refresh-req'));
          });
        }
      }),
      el('button', { class: 'btn btn-sm btn-primary', text: '完成', style: { padding: '2px 10px', fontSize: '11px', minHeight: '24px' }, onClick: () => mask.remove() })
    ]);

    box.appendChild(actionRow);
    mask.appendChild(box);
  };

  renderManager();
  document.body.appendChild(mask);
}

// ==================== 面板构建器工厂 ====================
// api 由主文件 textToolbar.js 注入，包含所有跨模块共享符号。
export function createPanelBuilders(api) {
  const { el, ctx, icons, createToolBtn, showPanelAtBtn, closePanels, execFormat,
          updateFormatStatus, toolbarInner, fontSizePanel, lineHeightPanel, themePanel,
          toastSuccess, toastError, confirmBox, dbPut } = api;
  const { queueSave, saveExplainRange, syncActiveForm, explainInput, contentInput } = ctx;

  // ==================== 1. 字号 ====================
  // 预设只铺两行（3 列 × 2 行 = 6 个），其余收起来，点「更多」再展开。
  // 模块级状态：同一会话里记住上次展开/收起，重开面板不用重新点。
  let fontPresetsExpanded = false;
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

    // 字号预设默认只露两行（6 个），其余藏在「更多」后面：
    // 面板内依旧不出现滚动框，展开后放不下就由 floatPanel 整体上移 / 压住保存栏。
    const PRESET_COLS = 3;
    const PRESET_VISIBLE = PRESET_COLS * 2;
    const grid = el('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${PRESET_COLS}, 1fr)`, gap: '4px' } });
    const extraPresets = [];
    fontSizes.forEach((s, i) => {
      const btn = el('button', {
        class: 'btn btn-sm btn-ghost', text: s + 'px',
        style: { padding: '4px 0', justifyContent: 'center', background: 'var(--bg)' },
        onMousedown: (e) => { e.preventDefault(); e.stopPropagation(); fontCustomInput.value = s; }
      });
      if (i >= PRESET_VISIBLE) {
        btn.style.display = fontPresetsExpanded ? '' : 'none';
        extraPresets.push(btn);
      }
      grid.appendChild(btn);
    });

    // 展开按钮自己占满一整行，避免多出半截空格子
    const moreBtn = el('button', {
      class: 'btn btn-sm btn-ghost',
      text: fontPresetsExpanded ? '收起 ▴' : `更多 ${fontSizes.length - PRESET_VISIBLE} 个 ▾`,
      style: {
        gridColumn: '1 / -1', height: '18px', minHeight: '18px', padding: '0',
        fontSize: '10px', justifyContent: 'center', background: 'transparent', color: 'var(--text-2)'
      },
      onMousedown: (e) => e.preventDefault(),
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation();
        fontPresetsExpanded = !fontPresetsExpanded;
        extraPresets.forEach(b => { b.style.display = fontPresetsExpanded ? '' : 'none'; });
        moreBtn.textContent = fontPresetsExpanded ? '收起 ▴' : `更多 ${fontSizes.length - PRESET_VISIBLE} 个 ▾`;
        refreshFloatingPanels();
      }
    });
    grid.appendChild(moreBtn);

    panel.appendChild(grid);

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
          const inObject = objectBeforeFormat(range);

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

          // 对象已接管：刷新 / 重画连线并自己压入全局历史，这里避免重复记步
          const handled = inObject && objectAfterFormat(ctx.savedRange || range);
          syncActiveForm();
          queueSave();
          // ❌ 删除了这里导致报错的 recordToolbarAction();
          if (!handled && typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();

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

  const btnFont = createToolBtn(icons.fontSize, '字号', () => showPanelAtBtn(fontSizePanel, btnFont, buildFontPanel, 'font'));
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
          const inObject = objectBeforeFormat(range);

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
            // 折叠光标：行距是块级属性；对象内作用于当前单元格 / 文字块，否则作用于输入框
            let block = null;
            if (inObject) {
              let n = range.startContainer;
              if (n.nodeType === Node.TEXT_NODE) n = n.parentElement;
              block = n && n.closest && n.closest('td,th,.kg-graph-node-text');
              if (block && !block.closest('.kg-table-editing, .kg-graph-editing')) block = null;
            }
            (block || explainInput).style.setProperty('line-height', val, 'important');
          }

          const handled = inObject && objectAfterFormat(ctx.savedRange || range);
          syncActiveForm();
          queueSave();
          if (!handled && typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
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

  const btnLine = createToolBtn(icons.lineHeight, '行距', () => showPanelAtBtn(lineHeightPanel, btnLine, buildLinePanel, 'line'));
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

          const inObject = objectBeforeFormat(ctx.savedRange);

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

          const handled = inObject && objectAfterFormat(ctx.savedRange);
          syncActiveForm();
          saveExplainRange();
          queueSave();
          if (!handled && typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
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
    () => showPanelAtBtn(alignmentPanel, btnAlign, buildAlignPanel, 'align')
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

    // 去重时忽略十六进制颜色的大小写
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
          if (ctx.pushHistory) ctx.pushHistory();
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

          // 选区落在正在就地编辑的表格 / 关系图里：主题底色给选中的单元格 / 文字块上底色，
          // 而不是把整个编辑器换背景
          if (objectThemeColor(bgColor)) {
            toastSuccess('底色已应用');
            closePanels();
            return;
          }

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

  const btnTheme = createToolBtn(icons.theme, '主题与背景', () => showPanelAtBtn(themePanel, btnTheme, buildThemePanel, 'theme'));
  toolbarInner.appendChild(btnTheme);


  const colorPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' } });
  document.body.appendChild(colorPanel);

  const buildColorPanel = (cmd) => (panel) => {
    panel.innerHTML = '';
    panel.style.width = '270px';
    panel.style.padding = '10px';
    panel.style.borderRadius = '10px';
    panel.style.display = 'flex';
    panel.style.flexDirection = 'column';
    panel.style.gap = '6px';

    // 标题行：收藏 → 自定义 → 管理 → 取消（同一行，尺寸统一 18px）
    let currentCustomColor = cmd === 'foreColor' ? '#EF476F' : '#FFD166';
    const customPreview = el('div', { style: { width: '10px', height: '10px', flex: 'none', borderRadius: '2px', background: currentCustomColor, border: '1px solid rgba(0,0,0,.2)' } });
    panel.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold', gap: '4px', flexWrap: 'nowrap' }
    }, [
      el('span', { text: cmd === 'foreColor' ? '🎨 文字颜色' : '🖍 背景高亮', style: { whiteSpace: 'nowrap' } }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flex: '0 0 auto' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⭐ 收藏', title: '收藏当前颜色',
          style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', fontSize: '10px', fontWeight: 'normal', color: '#B8860B', background: 'rgba(255, 209, 102, 0.2)', border: '1px solid rgba(255, 209, 102, 0.4)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' },
          onPointerDown: (e) => e.preventDefault(),
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); addFavoriteColor(currentCustomColor || '#000000', 1); toastSuccess('已收藏颜色'); buildColorPanel(cmd)(panel); }
        }),
        el('label', {
          class: 'btn btn-sm btn-ghost', title: '自定义颜色',
          style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', gap: '2px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', background: 'rgba(186,225,255,0.3)', border: '1px solid rgba(186,225,255,0.6)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative' }
        }, [
          customPreview,
          el('span', { text: '自定义' }),
          el('input', { type: 'color', value: currentCustomColor, style: { position: 'absolute', inset: '0', opacity: '0', cursor: 'pointer', width: '100%', height: '100%' }, onInput: (e) => { currentCustomColor = e.target.value; customPreview.style.background = currentCustomColor; execFormat(cmd, currentCustomColor); } })
        ]),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '管理',
          style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', whiteSpace: 'nowrap' },
          onClick: (e) => { e.preventDefault(); openFavoriteManager(panel, 'kg_fav_colors'); }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--text-2)', whiteSpace: 'nowrap' },
          onPointerDown: (e) => e.preventDefault(),
          onClick: (e) => { e.preventDefault(); closePanels(); }
        })
      ])
    ]));

    // 1. 合并预设色和收藏色
    const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
    const customList = getFavoriteColors();
    const allColors = [...basicColors, 'transparent'];
    customList.forEach(c => {
      if (!allColors.includes(c.hex)) allColors.push(c.hex);
    });

    let savedTextColorOrder = [];
    try { savedTextColorOrder = JSON.parse(localStorage.getItem('kg_text_color_order') || '[]'); } catch (e) { savedTextColorOrder = []; }
    if (!Array.isArray(savedTextColorOrder)) savedTextColorOrder = [];
    const uniqueColors = [...new Set(allColors)];
    const orderedColors = [
      ...savedTextColorOrder.filter(c => uniqueColors.includes(c)),
      ...uniqueColors.filter(c => !savedTextColorOrder.includes(c))
    ];

    // 2. 渲染合并后的色板
    // 把 22px 改成 18px，间距也改成 3px
    const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 18px)', gap: '3px', justifyContent: 'start' } });
    orderedColors.forEach(c => {
      const sw = el('div', {
        style: {
          width: '18px', height: '18px',
          background: c === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : c,
          borderRadius: '3px', border: '1px solid rgba(0,0,0,.1)', cursor: 'pointer',
          boxSizing: 'border-box'
        },
        title: c === 'transparent' ? '透明 / 清除（长按拖动排序）' : `${c}（长按拖动排序）`,
        'data-text-color-sort': '1',
        onPointerDown: (e) => e.preventDefault(),
        onClick: () => {
          ctx.currentColor = c;
          execFormat(cmd, c);
          closePanels();
        }
      });
      sw._colorValue = c;
      grid.appendChild(sw);
    });
    enableDragReorder(grid, '[data-text-color-sort="1"]', (nodes) => {
      const order = nodes.map(n => n._colorValue).filter(v => v !== undefined);
      try { localStorage.setItem('kg_text_color_order', JSON.stringify(order)); } catch (e) { }
    });
    panel.appendChild(grid);

  };

  // 文字修饰面板（两行三列，含预览与取色）
  let currentMarkStyle = 'mark-line-single';
  let currentMarkColor = '#EF476F';

  let favoriteColors = JSON.parse(localStorage.getItem('kg_fav_mark_colors') || '[]'); // 无收藏记录时回退为空数组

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
    // 260px 的面板里塞「🎨 线条颜色 + 管理 + 清除选中 + 自定义」会把中文挤成两行（线条颜/色、清除选/中）。
    // 标题行只留「标题 + 管理 + 清除」，且全部 nowrap；「自定义」挪到下面和色块排一起。
    const colorTitleRow = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px', flexWrap: 'nowrap', marginTop: '2px' }
    });
    colorTitleRow.appendChild(el('div', {
      style: { fontSize: '11px', fontWeight: 'bold', color: 'var(--text-2)', whiteSpace: 'nowrap', flex: '0 0 auto' },
      text: '🎨 线条颜色'
    }));

    // 自定义取色器：挪到「管理」前面，与管理按钮同高（18px），预览色块缩到 10px
    const markColorInput = document.createElement('input');
    markColorInput.type = 'color';
    markColorInput.value = currentMarkColor;
    markColorInput.className = 'color-swatch-btn';
    markColorInput.addEventListener('input', (ev) => { currentMarkColor = ev.target.value; });
    markColorInput.addEventListener('change', (ev) => { currentMarkColor = ev.target.value; buildTextDecoPanel(panel); });
    markColorInput.addEventListener('pointerdown', () => { if (typeof saveExplainRange === 'function') saveExplainRange(); });

    const rightActions = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'nowrap', flex: '0 0 auto' } }, [
      // 0. 自定义（在管理前面）
      el('label', {
        class: 'btn btn-sm btn-ghost', title: '自定义颜色',
        style: { display: 'flex', alignItems: 'center', gap: '2px', height: '18px', minHeight: '18px', padding: '0 4px', fontSize: '10px', color: 'var(--primary-dark)', whiteSpace: 'nowrap', background: 'rgba(186,225,255,0.3)', border: '1px solid rgba(186,225,255,0.6)', borderRadius: '4px', cursor: 'pointer', position: 'relative' }
      }, [
        markColorInput,
        el('span', { text: '自定义' })
      ]),
      // 1. 管理按钮
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '管理',
        style: { padding: '0 5px', fontSize: '10px', color: 'var(--text-2)', height: '18px', minHeight: '18px', whiteSpace: 'nowrap' },
        onClick: (e) => { e.preventDefault(); openFavoriteManager(panel); }
      }),
      // 2. 清除选中按钮（带确认框，深度清理）
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '清除选中',
        style: { padding: '0 5px', fontSize: '10px', color: 'var(--danger)', height: '18px', minHeight: '18px', whiteSpace: 'nowrap' },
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
          const inObject = objectBeforeFormat(ctx.savedRange);
          if (!range.collapsed) {
            // 只清「线条类修饰」，保留文字颜色/背景色。
            // 关键：先用 removeFormat 在选区边界把外层 span/<u> 拆开（浏览器原生分裂），
            // 这样只影响选中的几个字；相邻文字仍留在原来的带样式节点里。
            // removeFormat 会连颜色/背景一起清掉，所以先快照颜色，最后再还回去。
            const LINE_STYLES = [
              'text-decoration', 'text-decoration-line', 'text-decoration-color',
              'text-decoration-style', 'text-decoration-thickness',
              'border', 'border-bottom', 'border-bottom-width', 'border-bottom-style', 'border-bottom-color',
              'text-emphasis', 'text-emphasis-color'
            ];
            const editor = ctx.activeEditor;
            const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
              ? range.startContainer : range.startContainer.parentElement;
            const cs = getComputedStyle(startEl);
            const fg = cs.color;
            const bg = cs.backgroundColor;

            document.execCommand('styleWithCSS', false, true);
            document.execCommand('removeFormat', false, null);

            const sel2 = window.getSelection();
            const range2 = sel2.rangeCount ? sel2.getRangeAt(0) : null;
            if (range2 && !range2.collapsed) {
              const frag = range2.extractContents();
              const cleanNode = (node) => {
                if (node.nodeType === Node.ELEMENT_NODE) {
                  LINE_STYLES.forEach(p => node.style.removeProperty(p));
                  // <u>/<ins> 的下划线来自 UA 样式表，必须显式置 none
                  if (node.tagName === 'U' || node.tagName === 'INS') node.style.setProperty('text-decoration', 'none');
                }
                [...node.childNodes].forEach(cleanNode);
              };
              [...frag.childNodes].forEach(cleanNode);

              // 用 wrapper 兜底：显式 none 可压住残留的祖先线条，同时还原文字色/背景
              const wrapper = document.createElement('span');
              wrapper.style.setProperty('text-decoration', 'none');
              wrapper.style.setProperty('border-bottom', 'none');
              wrapper.style.color = fg;
              if (bg && bg !== 'rgba(0, 0, 0, 0)') wrapper.style.backgroundColor = bg;
              wrapper.appendChild(frag);
              range2.insertNode(wrapper);

              const nr = document.createRange();
              nr.selectNodeContents(wrapper);
              sel2.removeAllRanges();
              sel2.addRange(nr);
              if (editor.contains(nr.startContainer)) ctx.savedRange = nr.cloneRange();
            }
          }

          const handled = inObject && objectAfterFormat(ctx.savedRange);
          syncActiveForm();
          saveExplainRange();
          queueSave();
          if (!handled && ctx.pushHistory) ctx.pushHistory();
          closePanels();
        }
      }),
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

    // 色块行：一排小色块 + 末尾「自定义」取色器。全部统一 14px（含末尾取色器），
    // 选中只换边框，不再用 scale 放大，避免有的块看起来比别的大一圈。
    let savedMarkOrder = [];
    try { savedMarkOrder = JSON.parse(localStorage.getItem('kg_mark_color_order') || '[]'); } catch (e) { savedMarkOrder = []; }
    if (!Array.isArray(savedMarkOrder)) savedMarkOrder = [];
    const uniqueMarkColors = [...new Set(allColors)];
    const orderedMarkColors = [
      ...savedMarkOrder.filter(c => uniqueMarkColors.includes(c)),
      ...uniqueMarkColors.filter(c => !savedMarkOrder.includes(c))
    ];
    const colorGrid = el('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', marginTop: '2px' } });

    orderedMarkColors.forEach(c => {
      const sw = el('div', {
        style: {
          width: '14px', height: '14px', flex: 'none', background: c, borderRadius: '3px',
          cursor: 'pointer', border: currentMarkColor === c ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
          transition: 'border-color 0.1s', boxSizing: 'border-box'
        },
        title: `${c}（长按拖动排序）`,
        'data-mark-color-sort': '1',
        onMousedown: (e) => e.preventDefault(),
        onClick: () => { currentMarkColor = c; buildTextDecoPanel(panel); }
      });
      sw._colorValue = c;
      colorGrid.appendChild(sw);
    });
    enableDragReorder(colorGrid, '[data-mark-color-sort="1"]', (nodes) => {
      const order = nodes.map(n => n._colorValue).filter(v => v !== undefined);
      try { localStorage.setItem('kg_mark_color_order', JSON.stringify(order)); } catch (e) { }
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
    // 内容重建后高度会变（收藏色块增减）：让统一摆放重新计算位置与可用高度，
    // 避免面板越过底部操作栏或掉到键盘下面（见 src/utils/floatPanel.js）
    refreshFloatingPanels();
  };

  // 收藏颜色管理器
  // sourceKey: 'kg_fav_colors'       → 文字颜色 / 背景高亮 / 挖空，收藏项是对象 {hex, alpha, bd, id}
  //            'kg_fav_mark_colors' → 文字修饰，收藏项是纯字符串（默认，保持原行为）
  // 之前三个面板都调它但都读 kg_fav_mark_colors，导致文字颜色/挖空/背景高亮的收藏看不到。
  function openFavoriteManager(mainPanel, sourceKey) {
    let selected = new Set();
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
    const favKey = sourceKey === 'kg_fav_colors' ? 'kg_fav_colors' : 'kg_fav_mark_colors';
    const toHex = (item) => (typeof item === 'string' ? item : (item && item.hex ? item.hex : ''));

    const renderManager = () => {
      mask.innerHTML = '';
      const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '280px', padding: '12px 16px' } });
      box.appendChild(el('h3', { text: '⭐ 管理收藏颜色', style: { fontSize: '14px', margin: '0 0 10px 0', color: 'var(--text)' } }));

      let raw = [];
      try { raw = JSON.parse(localStorage.getItem(favKey) || '[]'); } catch (e) { }
      if (!Array.isArray(raw)) raw = [];

      // 色块缩到与面板里的展示色板一致（18px / gap 3px）
      const list = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 18px)', gap: '3px', marginBottom: '12px', justifyContent: 'start' } });
      if (raw.length === 0) {
        list.appendChild(el('div', { text: '暂无收藏颜色', style: { gridColumn: '1 / -1', textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '10px 0' } }));
      } else {
        raw.forEach((item) => {
          const hex = toHex(item);
          const isSel = selected.has(hex);
          const swatch = el('div', {
            style: {
              width: '18px', height: '18px', borderRadius: '3px',
              background: hex === 'transparent' ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : hex,
              cursor: 'pointer',
              border: isSel ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
              position: 'relative', boxSizing: 'border-box'
            },
            title: `${hex}（长按拖动调整顺序）`,
            'data-fav-sort': '1',
            onClick: () => { if (isSel) selected.delete(hex); else selected.add(hex); renderManager(); }
          }, [
            isSel ? el('span', {
              text: '✓', style: { position: 'absolute', top: '-4px', right: '-4px', background: 'var(--primary)', color: '#fff', borderRadius: '50%', width: '12px', height: '12px', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center' }
            }) : null
          ]);
          swatch._favItem = item;
          list.appendChild(swatch);
        });
        enableDragReorder(list, '[data-fav-sort="1"]', (nodes) => {
          const next = nodes.map(n => n._favItem).filter(v => v !== undefined);
          if (!next.length) return;
          raw = next;
          try { localStorage.setItem(favKey, JSON.stringify(next)); } catch (e) { }
          if (favKey === 'kg_fav_mark_colors') {
            try { buildTextDecoPanel(mainPanel); } catch (err) { }
          }
          document.querySelectorAll('.edit-point-panel').forEach(p => {
            if (p.style.display !== 'none') p.dispatchEvent(new Event('refresh-req'));
          });
        });
      }
      box.appendChild(list);

      // 操作按钮一行 + 「完成」单独一行居中（原来完成挤在右侧且偏下）
      // 操作按钮同一行，顺序：全选 / 全不选 / 删除 / 完成
      const actionRow = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { raw.forEach(i => selected.add(toHex(i))); renderManager(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => { selected.clear(); renderManager(); } }),
        el('button', {
          class: 'btn btn-sm btn-danger', text: `删除(${selected.size})`, style: { padding: '2px 6px', fontSize: '11px', minHeight: '24px' }, onClick: () => {
            if (selected.size === 0) return toastError('请先勾选颜色');
            const next = raw.filter(i => !selected.has(toHex(i)));
            localStorage.setItem(favKey, JSON.stringify(next));
            selected.clear(); renderManager();
            if (favKey === 'kg_fav_mark_colors') {
              try { buildTextDecoPanel(mainPanel); } catch (err) { }
            }
            document.querySelectorAll('.edit-point-panel').forEach(p => {
              if (p.style.display !== 'none') p.dispatchEvent(new Event('refresh-req'));
            });
            toastSuccess('已删除');
          }
        }),
        el('button', { class: 'btn btn-sm btn-primary', text: '完成', style: { padding: '2px 10px', fontSize: '11px', minHeight: '24px' }, onClick: () => mask.remove() })
      ]);

      box.appendChild(actionRow);
      mask.appendChild(box);
    };

    renderManager();
    document.body.appendChild(mask);
  }


  // ==================== 插入形状/符号面板（必须先定义） ====================
  const symbolPanel = el('div', { class: 'edit-point-panel', style: { display: 'none', position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '10px', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', border: '1px solid rgba(0,0,0,.1)', width: '260px' } });
  document.body.appendChild(symbolPanel);

  // 符号网格同样只露两行（5 列 × 2 行 = 10 个），其余点「展开更多」再看
  let symbolGridExpanded = false;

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

    // 符号 / 色板的拖动顺序（对「默认 + 收藏」整体排序；收藏列表本身仍单独存）
    const SYMBOL_ORDER_KEY = 'kg_shape_symbol_order';
    const SHAPE_COLOR_ORDER_KEY = 'kg_shape_color_order';
    let shapeSymbolOrder = [];
    try { shapeSymbolOrder = JSON.parse(localStorage.getItem(SYMBOL_ORDER_KEY) || '[]'); } catch (e) { shapeSymbolOrder = []; }
    if (!Array.isArray(shapeSymbolOrder)) shapeSymbolOrder = [];
    let shapeColorOrder = [];
    try { shapeColorOrder = JSON.parse(localStorage.getItem(SHAPE_COLOR_ORDER_KEY) || '[]'); } catch (e) { shapeColorOrder = []; }
    if (!Array.isArray(shapeColorOrder)) shapeColorOrder = [];

    const saveFavSymbols = () => { localStorage.setItem('kg_fav_symbols', JSON.stringify(favSymbols)); };
    const addFavSymbol = (sym) => {
      if (!sym || favSymbols.includes(sym)) return false;
      favSymbols.push(sym);
      saveFavSymbols();
      // 已经保存过自定义顺序时，新收藏插到最前面，避免藏到「展开更多」里
      try {
        const cur = JSON.parse(localStorage.getItem(SYMBOL_ORDER_KEY) || 'null');
        if (Array.isArray(cur) && !cur.includes(sym)) {
          localStorage.setItem(SYMBOL_ORDER_KEY, JSON.stringify([sym, ...cur]));
          shapeSymbolOrder = [sym, ...cur];
        }
      } catch (e) { }
      return true;
    };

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
      const inObject = objectBeforeFormat(ctx.savedRange);
      document.execCommand('insertHTML', false, `<span style="color: ${currentColor}">${sym}</span>`);

      // 3. 保存数据（全部通过 ctx 来调用，避免报错）
      const handled = inObject && objectAfterFormat(ctx.savedRange);
      if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
      if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
      if (typeof ctx.queueSave === 'function') ctx.queueSave();

      // 4. 保存历史记录（走 ctx 的兜底）
      if (!handled) {
        if (ctx.pushHistory) ctx.pushHistory();
        else if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
      }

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
              addFavSymbol(val); buildSymbolPanel(panel); toastSuccess('已加入收藏');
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
    const baseOrdered = [...new Set([...favSymbols, ...defaultSymbols])];
    const orderedSymbols = [
      ...shapeSymbolOrder.filter(s => baseOrdered.includes(s)),
      ...baseOrdered.filter(s => !shapeSymbolOrder.includes(s))
    ];
    const SYMBOL_COLS = 5;
    const SYMBOL_VISIBLE = SYMBOL_COLS * 2; // 只展开前两行
    const grid = el('div', {
      // 不限高、不滚动（面板里不要滚动框）；前两行之外的点「展开更多」再看
      style: {
        display: 'grid',
        gridTemplateColumns: `repeat(${SYMBOL_COLS}, 1fr)`,
        gap: '2px',
        padding: '0',
        alignContent: 'start'
      }
    });

    const extraSymbolBtns = [];
    orderedSymbols.forEach((sym, idx) => {
      const isFav = favSymbols.includes(sym);
      const btn = el('button', {
        class: 'btn btn-sm btn-ghost',
        style: {
          padding: '0',
          fontSize: '13px',
          height: '24px',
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
        title: '点击插入 · 长按拖动排序（平板同样）· 收藏请用右上角「⭐ 收藏」或「⚙️ 管理」',
        'data-symbol-sort': '1',
        onClick: () => insertSymbol(sym),
        onContextMenu: (e) => {
          e.preventDefault();
          // 平板/触屏长按是「拖动排序」，不要误触发收藏；收藏请用标题栏「⭐ 收藏」或「⚙️ 管理」
          if (isRecentTouch()) return;
          if (isFav) { favSymbols = favSymbols.filter(s => s !== sym); toastSuccess('已取消收藏'); }
          else { addFavSymbol(sym); toastSuccess('已收藏'); }
          saveFavSymbols(); buildSymbolPanel(panel);
        }
      });
      btn._symbolValue = sym;
      if (idx >= SYMBOL_VISIBLE) {
        btn.style.display = symbolGridExpanded ? '' : 'none';
        extraSymbolBtns.push(btn);
      }
      grid.appendChild(btn);
    });

    // 展开/收起按钮整行铺满，点完立刻让浮层重新量一次高度
    const symbolMoreBtn = el('button', {
      class: 'btn btn-sm btn-ghost',
      text: symbolGridExpanded ? '收起 ▴' : `展开更多 ${orderedSymbols.length - SYMBOL_VISIBLE} 个 ▾`,
      style: {
        gridColumn: '1 / -1', height: '18px', minHeight: '18px', padding: '0',
        fontSize: '10px', justifyContent: 'center', background: 'transparent', color: 'var(--text-2)'
      },
      onMousedown: (e) => e.preventDefault(),
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation();
        symbolGridExpanded = !symbolGridExpanded;
        extraSymbolBtns.forEach(b => { b.style.display = symbolGridExpanded ? '' : 'none'; });
        symbolMoreBtn.textContent = symbolGridExpanded ? '收起 ▴' : `展开更多 ${orderedSymbols.length - SYMBOL_VISIBLE} 个 ▾`;
        refreshFloatingPanels();
      }
    });
    grid.appendChild(symbolMoreBtn);

    // 长按符号拖动排序：保存完整展示顺序（含默认 + 收藏）
    enableDragReorder(grid, '[data-symbol-sort="1"]', (nodes) => {
      const order = nodes.map(n => n._symbolValue).filter(v => typeof v === 'string');
      if (!order.length) return;
      shapeSymbolOrder = order;
      try { localStorage.setItem(SYMBOL_ORDER_KEY, JSON.stringify(order)); } catch (e) { }
    });

    panel.appendChild(grid);

    // ================== 3. 颜色选择区 ==================
    panel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '6px', paddingTop: '6px' } }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
        el('div', { style: { fontSize: '11px', fontWeight: 'bold', color: 'var(--text-2)' }, text: '🎨 颜色' }),
        // 标题行只留「颜色 + 管理」：自定义色块挪到色块行末尾，和别的色块一样小，
        // 避免标题行里挤出一个比色板大一截的方块
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '管理',
          style: { padding: '0 2px', fontSize: '11px', color: 'var(--text-2)', height: 'auto', minHeight: '16px' },
          onClick: (e) => { e.preventDefault(); openGlobalFavColorManager(); }
        })
      ]),

      (() => {
        // 色块一律 14px、不加缩放：选中只换边框颜色，尺寸完全一致
        const wrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '3px', justifyContent: 'flex-start' } });
        const basicColors = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C'];
        let favColors = [];
        try { favColors = JSON.parse(localStorage.getItem('kg_fav_colors') || '[]'); } catch (e) { }
        const extraColors = favColors.map(c => typeof c === 'string' ? c : c.hex).filter(c => c && !basicColors.includes(c));
        const baseColors = [...new Set([...basicColors, ...extraColors, 'transparent'])];
        const allColors = [
          ...shapeColorOrder.filter(c => baseColors.includes(c)),
          ...baseColors.filter(c => !shapeColorOrder.includes(c))
        ];

        allColors.forEach(c => {
          if (!c) return;
          const isTransparent = c === 'transparent';
          const isSelected = currentColor === c;
          const sw = el('div', {
            style: {
              width: '14px', height: '14px', flex: 'none', borderRadius: '3px',
              background: isTransparent ? 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)' : c,
              cursor: 'pointer',
              border: isSelected ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.1)',
              transition: 'border-color 0.15s', boxSizing: 'border-box'
            },
            title: isTransparent ? '透明 / 清除（长按拖动排序）' : `${c}（长按拖动排序）`,
            'data-shape-color-sort': '1',
            onMousedown: (e) => e.preventDefault(),
            onClick: () => {
              currentColor = isTransparent ? '#000000' : c;
              localStorage.setItem('kg_shape_color', currentColor);
              buildSymbolPanel(panel);
            }
          });
          sw._colorToken = c;
          wrap.appendChild(sw);
        });
        enableDragReorder(wrap, '[data-shape-color-sort="1"]', (nodes) => {
          const order = nodes.map(n => n._colorToken).filter(v => v !== undefined);
          if (!order.length) return;
          shapeColorOrder = order;
          try { localStorage.setItem(SHAPE_COLOR_ORDER_KEY, JSON.stringify(order)); } catch (e) { }
        });

        // 自定义取色器：跟色块同一行、同样 14px
        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.value = currentColor;
        colorInput.className = 'color-swatch-btn';
        colorInput.addEventListener('change', (ev) => {
          currentColor = ev.target.value;
          localStorage.setItem('kg_shape_color', currentColor);
          buildSymbolPanel(panel);
        });
        wrap.appendChild(el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '2px', cursor: 'pointer', fontSize: '10px', color: 'var(--primary-dark)', whiteSpace: 'nowrap', marginLeft: '2px', flex: 'none' }
        }, [
          colorInput, el('span', { text: '自定义' })
        ]));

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
          if (!favSymbols.includes(val) && !defaultSymbols.includes(val)) { addFavSymbol(val); }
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
            const inObject = objectBeforeFormat(ctx.savedRange);
            document.execCommand('insertHTML', false, `<img src="${url}" style="display:inline-block; vertical-align:middle; max-height:1.2em; width:auto; margin:0 2px;" />`);
            const handled = inObject && objectAfterFormat(ctx.savedRange);
            syncActiveForm(); saveExplainRange(); queueSave();
            if (!handled && ctx.pushHistory) ctx.pushHistory();
            closePanels();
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
      const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '300px', padding: '16px' } });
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
            const favTile = el('div', {
              style: { width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: isSelected ? 'rgba(239,71,111,0.1)' : 'var(--bg)', border: isSelected ? '1px solid var(--danger)' : '1px solid #ddd', borderRadius: '4px', position: 'relative', cursor: 'pointer', fontSize: '16px' },
              title: '长按拖动调整收藏顺序',
              'data-fav-symbol-sort': '1',
              innerHTML: sym,
              onClick: () => { if (isSelected) selectedFavs.delete(idx); else selectedFavs.add(idx); renderManager(); }
            });
            favTile._favSym = sym;
            list.appendChild(favTile);
          });
          enableDragReorder(list, '[data-fav-symbol-sort="1"]', (nodes) => {
            const next = nodes.map(n => n._favSym).filter(s => typeof s === 'string');
            if (next.length !== favSymbols.length) return;
            favSymbols = next;
            selectedFavs.clear();
            saveFavSymbols();
            // 已保存过整体顺序时，把里面的收藏符号按新收藏顺序填回原收藏槽位
            try {
              const cur = JSON.parse(localStorage.getItem(SYMBOL_ORDER_KEY) || 'null');
              if (Array.isArray(cur)) {
                const favSet = new Set(favSymbols);
                const slots = [];
                cur.forEach((s, i) => { if (favSet.has(s)) slots.push(i); });
                const merged = cur.slice();
                slots.forEach((pos, k) => { merged[pos] = favSymbols[k]; });
                favSymbols.forEach(s => { if (!merged.includes(s)) merged.unshift(s); });
                localStorage.setItem(SYMBOL_ORDER_KEY, JSON.stringify(merged));
                shapeSymbolOrder = merged;
              }
            } catch (e) { }
            buildSymbolPanel(panel);
            renderManager();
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


  return {
    btnFont, btnLine, btnAlign, btnTheme,
    buildFontPanel, buildLinePanel, buildAlignPanel, buildThemePanel,
    buildColorPanel, buildTextDecoPanel, buildSymbolPanel,
    getFavoriteColors, saveFavoriteColors, addFavoriteColor, removeFavoriteColors,
    hexToRgba, applyThemeBgImage, openFavoriteManager, openNativeColorPicker,
    alignmentPanel, colorPanel, symbolPanel
  };
}
