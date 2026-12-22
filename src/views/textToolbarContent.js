import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { fmtDate } from '../utils/date.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { placeFloatingPanel, refreshFloatingPanels } from '../utils/floatPanel.js';
import { isMobile } from '../utils/platform.js';
import { enableDragReorder } from '../ui/reorder.js';
import { objectBeforeFormat, objectAfterFormat } from '../utils/objectEditBridge.js';
import { openTableEditor } from './tableEditor.js';
import { openGraphEditor } from './graphEditor.js';
import { cleanStaleEditingState } from '../utils/imgWidget.js';

// ==================== 内容操作工厂 ====================
// api 由主文件 textToolbar.js 注入。
export function createContentOps(api) {
  const { el, clear, ctx, createToolBtn, execFormat, closePanels,
          toolbarInner, toolbarWrapper, copyBtn,
          toastSuccess, toastError, confirmBox, store, fmtDate } = api;
  // 颜色收藏的三个函数由 panels 提供（textToolbar.js 里补进 api）。
  // 这里再兜一层：万一来的是旧入口，缺函数也只是没有收藏项，不能让整块面板抛错。
  const getFavoriteColors = typeof api.getFavoriteColors === 'function' ? api.getFavoriteColors : () => [];
  const addFavoriteColor = typeof api.addFavoriteColor === 'function' ? api.addFavoriteColor : () => {};
  const openFavoriteManager = typeof api.openFavoriteManager === 'function' ? api.openFavoriteManager : () => {};
  const { queueSave, saveExplainRange, syncActiveForm, explainInput, contentInput } = ctx;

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
          flexDirection: 'column', width: '255px', gap: '6px', border: '1px solid rgba(0,0,0,.08)'
        }
      });

      quotePanel.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('span', { text: '❝ 引用块', style: { fontSize: '12px', fontWeight: '600', color: 'var(--text)' } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '0 4px', height: 'auto', minHeight: '18px', fontSize: '11px', color: 'var(--text-3)' }, onClick: (e) => { e.stopPropagation(); quotePanel.remove(); } })
      ]));
      document.body.appendChild(quotePanel);

      // 统一摆放：避开底部操作栏 + 键盘遮挡，空间不足时内部滚动。temp = 打开别的面板时直接撤掉
      placeFloatingPanel(quotePanel, quoteBtn, { width: 240, temp: true });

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
            const inObject = objectBeforeFormat(savedQuoteRange);
            blockquote.appendChild(range.extractContents());
            range.insertNode(blockquote);
            objectAfterFormat(savedQuoteRange);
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

      // 统一摆放：避开底部操作栏 + 键盘遮挡，空间不足时内部滚动。temp = 打开别的面板时直接撤掉
      placeFloatingPanel(maskPanel, maskBtn, { width: 255, temp: true });

      setTimeout(() => {
        document.addEventListener('pointerdown', function closeMaskPanel(ev) {
          if (!maskPanel.contains(ev.target) && ev.target !== maskBtn && !maskBtn.contains(ev.target)) {
            maskPanel.remove();
            document.removeEventListener('pointerdown', closeMaskPanel);
          }
        });
      }, 10);

      // ================= 1. 颜色选择区 =================
      // 标题行：收藏 → 自定义 → 管理 → 取消（同一行，尺寸统一）
      let maskCustomColor = '#2B2D42';
      const maskPreview = el('div', { style: { width: '10px', height: '10px', flex: 'none', borderRadius: '2px', background: maskCustomColor, border: '1px solid rgba(0,0,0,.2)' } });
      maskPanel.appendChild(el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold', gap: '4px', flexWrap: 'nowrap' }
      }, [
        el('span', { text: '遮挡颜色', style: { whiteSpace: 'nowrap' } }),
        el('div', { style: { display: 'flex', gap: '3px', alignItems: 'center', flex: '0 0 auto' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '⭐ 收藏', title: '收藏当前颜色',
            style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', fontSize: '10px', fontWeight: 'normal', color: '#B8860B', background: 'rgba(255,209,102,0.2)', border: '1px solid rgba(255,209,102,0.4)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' },
            onClick: () => { const c = prompt('输入颜色 HEX（如 #FF0000）', '#2B2D42'); if (c) { applyMask(c); addFavoriteColor(c, 1); maskPanel.remove(); } }
          }),
          el('label', {
            class: 'btn btn-sm btn-ghost', title: '自定义颜色',
            style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', gap: '2px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', background: 'rgba(186,225,255,0.3)', border: '1px solid rgba(186,225,255,0.6)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative' }
          }, [
            maskPreview,
            el('span', { text: '自定义' }),
            el('input', { type: 'color', value: maskCustomColor, style: { position: 'absolute', inset: '0', opacity: '0', cursor: 'pointer', width: '100%', height: '100%' }, onInput: (e) => { maskCustomColor = e.target.value; maskPreview.style.background = maskCustomColor; applyMask(maskCustomColor); } })
          ]),
          el('button', { class: 'btn btn-sm btn-ghost', text: '管理', style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', whiteSpace: 'nowrap' }, onClick: (e) => { e.preventDefault(); openFavoriteManager(maskPanel, 'kg_fav_colors'); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--text-3)', whiteSpace: 'nowrap' }, onClick: (e) => { e.preventDefault(); maskPanel.remove(); } })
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

        // 以 dataset.isMasked 作为显隐状态的唯一依据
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

      // 统一摆放：避开底部操作栏 + 键盘遮挡，空间不足时内部滚动（公式库条目多，必须能滚）
      placeFloatingPanel(formulaPanel, formulaBtn, { width: 280, minSide: 200, temp: true });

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
        const inObject = objectBeforeFormat(savedFormulaRange);
        document.execCommand('insertHTML', false, formulaHtml);
        objectAfterFormat(savedFormulaRange);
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

  // ==================== 历史记录系统（3天持久化版） ====================
  // 历史归属 ID：新建卡片时是 'new'，保存后迁移为真实卡片 ID，
  // 避免多次新建共用 kg_history_new 导致撤销撤回到上一张卡片的内容
  let historyEntityId = ctx.entityId || 'new';
  const historyKey = () => `kg_history_${historyEntityId}`;
  // 每次进入编辑页生成独立会话标记，旧页面残留的延迟写盘不会污染新页面的历史
  const HISTORY_SESSION = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  window.__activeHistorySession = HISTORY_SESSION;
  const EXPIRE_TIME = 3 * 24 * 60 * 60 * 1000; // 3天过期（按每条记录的时间戳）
  const MAX_HISTORY = 500;                     // 最多保留 500 步（原 50 步太少）

  window.historyStack = [];
  window.historyIndex = -1;
  window.isUndoRedoAction = false;

  // 快照同时记录两个编辑框，避免在「内容」/「解释」间切换后撤销把另一个框的内容覆盖掉
  function readEditorHtml(ed) {
    if (!ed) return '';
    return ed.tagName === 'TEXTAREA' ? (ed.value || '') : (ed.innerHTML || '');
  }
  function snapshotFields(activeEd, offset) {
    const a = activeEd || ctx.activeEditor || contentInput || explainInput;
    return {
      // 老字段（兼容旧逻辑）
      contentHtml: readEditorHtml(a),
      bg: a ? a.style.background : '',
      bgImage: a ? a.style.backgroundImage : '',
      border: a ? a.style.border : '',
      // 新字段：两个编辑框完整内容 + 各自背景样式
      contentFull: readEditorHtml(contentInput),
      explainFull: readEditorHtml(explainInput),
      contentBg: contentInput ? contentInput.style.background : '',
      contentBgImage: contentInput ? contentInput.style.backgroundImage : '',
      contentBorder: contentInput ? contentInput.style.border : '',
      explainBg: explainInput ? explainInput.style.background : '',
      explainBgImage: explainInput ? explainInput.style.backgroundImage : '',
      explainBorder: explainInput ? explainInput.style.border : '',
      contentIso: contentInput ? (contentInput.style.isolation || '') : '',
      explainIso: explainInput ? (explainInput.style.isolation || '') : '',
      offsetEditor: activeEd ? (activeEd === contentInput ? 'content' : 'explain') : '',
      offset: offset || null,
      ts: Date.now()
    };
  }

  function initHistory() {
    if (window.__activeHistorySession !== HISTORY_SESSION) return;
    // 1. 尝试从本地读取；新建卡片（new）不读取旧历史，直接清掉残留，避免带入上一张卡片的内容
    let savedData = null;
    if (historyEntityId !== 'new') {
      try {
        savedData = JSON.parse(localStorage.getItem(historyKey()));
      } catch (e) { }
    } else {
      try { localStorage.removeItem(historyKey()); } catch (e) { }
    }

    // 2. 逐条按时间戳过滤：只保留三天内的记录（老数据无 ts 时用整体 timestamp 兜底）
    if (savedData && savedData.stack && savedData.stack.length > 0) {
      const fresh = savedData.stack.filter(s => s && (Date.now() - (s.ts || savedData.timestamp || 0) < EXPIRE_TIME));
      if (fresh.length > 0) {
        window.historyStack = fresh;
        // 指针同步：被过滤掉的多在头部，按被删数量回退并夹到合法范围
        const removed = savedData.stack.length - fresh.length;
        let idx = (savedData.index !== undefined ? savedData.index : savedData.stack.length - 1) - removed;
        window.historyIndex = Math.max(0, Math.min(idx, fresh.length - 1));
        saveHistoryToDisk();
        return;
      }
    }
    // 3. 否则重新初始化
    window.historyStack = [];
    window.historyIndex = -1;
    if (ctx.activeEditor) {
      window.historyStack.push(snapshotFields(ctx.activeEditor, null));
      window.historyIndex = 0;
      saveHistoryToDisk();
    }
  }

  // 保存到硬盘（防抖：连续输入时合并为一次写盘，避免每次按键都 JSON.stringify 整个历史栈）
  let _saveDiskTimer = null;
  function writeHistoryToDisk() {
    if (window.__activeHistorySession !== HISTORY_SESSION) return;
    try {
      localStorage.setItem(historyKey(), JSON.stringify({
        stack: window.historyStack,
        index: window.historyIndex,
        timestamp: Date.now() // 每次保存刷新时间戳
      }));
    } catch (e) {
      console.warn('历史记录保存失败（可能超出存储限制）');
    }
  }
  function saveHistoryToDisk() {
    if (_saveDiskTimer) clearTimeout(_saveDiskTimer);
    _saveDiskTimer = setTimeout(() => {
      _saveDiskTimer = null;
      writeHistoryToDisk();
    }, 400);
  }

  // 新建卡片保存后：把当前历史从 kg_history_new 迁到真实卡片 ID 下，
  // 后续的历史记录与撤销/重做都归到这张卡片，不会再留在 kg_history_new 里串到下一次新建
  window.migrateHistoryToEntity = function (newId) {
    if (!newId || newId === historyEntityId) return;
    if (_saveDiskTimer) { clearTimeout(_saveDiskTimer); _saveDiskTimer = null; }
    const oldKey = historyKey();
    historyEntityId = newId;
    writeHistoryToDisk();
    try { localStorage.removeItem(oldKey); } catch (e) { }
  };

  setTimeout(initHistory, 50);

  // targetEditor：图片控件等非聚焦操作可显式指定要记录的历史所属编辑框
  window.pushHistoryGlobal = function (targetEditor) {
    if (window.isUndoRedoAction) return;
    const currentEditor = targetEditor && targetEditor.nodeType === 1 ? targetEditor : ctx.activeEditor;
    if (!currentEditor) return;
    const sel = window.getSelection();

    let savedOffset = null;
    if (sel.rangeCount > 0 && sel.anchorNode && currentEditor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      savedOffset = { start: range.startOffset, end: range.endOffset };
    }

    const currentData = snapshotFields(currentEditor, savedOffset);

    // 如果和上一步完全一样，不记录
    if (window.historyStack.length > 0 && window.historyIndex >= 0) {
      const last = window.historyStack[window.historyIndex];
      if (last
        && last.contentHtml === currentData.contentHtml
        && last.contentFull === currentData.contentFull
        && last.explainFull === currentData.explainFull
        && last.bg === currentData.bg
        && last.bgImage === currentData.bgImage) {
        return;
      }
    }

    // 只要变了，就果断切断重做分支并压栈
    window.historyStack = window.historyStack.slice(0, window.historyIndex + 1);
    window.historyStack.push(currentData);

    if (window.historyStack.length > MAX_HISTORY) {
      window.historyStack.shift(); // 丢最旧一条，指针同步回退，保持指向刚压入的新栈顶
      // historyIndex 保持不变：shift 后原 index+1 正好落在新数组的 index 位
    } else {
      window.historyIndex++;
    }

    saveHistoryToDisk(); // 每次记录后存盘
  };

  function restoreHistoryState(state) {
    if (!state) return;
    // 撤销/重做会用 innerHTML 整体替换编辑框，正在就地编辑的表格/关系图节点会被换成新节点。
    // 先记住当前编辑的是哪个编辑框里的第几个同类对象，恢复后自动重开工具条，
    // 避免「点撤销后编辑面板消失、也调不出来」。
    const reopenDescs = [];
    document.querySelectorAll('.kg-inline-editor-bar').forEach(b => {
      try {
        const host = b.parentElement;
        // bar 停靠在编辑框所在的 .field 内（编辑框的父级），所以用 host.contains(editor) 判断归属
        const ed = (contentInput && host && (host === contentInput || host.contains(contentInput))) ? contentInput
          : (explainInput && host && (host === explainInput || host.contains(explainInput))) ? explainInput : null;
        if (!ed) return;
        // 优先用面板自己记录的对象与类型，表格/关系图同时展开时也能各自准确恢复
        const kind = b.dataset.kgKind || (ed.querySelector('table.kg-table-editing') ? 'table' : ed.querySelector('.kg-graph-editing') ? 'graph' : null);
        if (!kind) return;
        const sel = kind === 'table' ? 'table.kg-ocr-table' : '.kg-graph';
        const work = b._kgWork || (kind === 'table' ? ed.querySelector('table.kg-table-editing') : ed.querySelector('.kg-graph-editing'));
        const idx = Math.max(0, [...ed.querySelectorAll(sel)].indexOf(work));
        reopenDescs.push({ ed, kind, idx });
      } catch (_) { }
    });
    const hasBoth = ('contentFull' in state) || ('explainFull' in state);
    if (hasBoth) {
      // 新版快照：两个编辑框一起恢复（内容 + 解释），避免互相覆盖
      if (contentInput) {
        if (state.contentFull !== undefined) {
          if (contentInput.tagName === 'TEXTAREA') contentInput.value = state.contentFull || '';
          else contentInput.innerHTML = state.contentFull || '';
        }
        contentInput.style.background = state.contentBg || '';
        contentInput.style.backgroundImage = state.contentBgImage || '';
        contentInput.style.border = state.contentBorder || '';
        contentInput.style.isolation = state.contentIso || '';
      }
      if (explainInput) {
        if (state.explainFull !== undefined) explainInput.innerHTML = state.explainFull || '';
        explainInput.style.background = state.explainBg || '';
        explainInput.style.backgroundImage = state.explainBgImage || '';
        explainInput.style.border = state.explainBorder || '';
        explainInput.style.isolation = state.explainIso || '';
      }
    } else if (ctx.activeEditor) {
      // 旧版快照（localStorage 里残留的）：维持原逻辑只恢复当前编辑框
      ctx.activeEditor.innerHTML = state.contentHtml || '';
      ctx.activeEditor.style.background = state.bg || '';
      ctx.activeEditor.style.backgroundImage = state.bgImage || '';
      ctx.activeEditor.style.border = state.border || '';
    }
    // 历史快照可能是在就地编辑工具条打开时抓的，恢复后先洗掉编辑态，再由下方按对象重开
    cleanStaleEditingState(contentInput);
    if (explainInput) cleanStaleEditingState(explainInput);

    // 恢复光标
    if (state.offset) {
      const targetEd = hasBoth
        ? (state.offsetEditor === 'explain' ? explainInput : state.offsetEditor === 'content' ? contentInput : ctx.activeEditor)
        : ctx.activeEditor;
      if (targetEd) {
        try {
          const range = document.createRange();
          const textNode = targetEd.childNodes[0] || targetEd;
          const maxOffset = textNode.textContent ? textNode.textContent.length : 0;
          range.setStart(textNode, Math.min(state.offset.start, maxOffset));
          range.setEnd(textNode, Math.min(state.offset.end, maxOffset));
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (e) { }
      }
    }

    // 两个编辑框都同步回表单
    if (ctx.form) {
      if (contentInput) ctx.form.content = contentInput.tagName === 'TEXTAREA' ? contentInput.value : contentInput.innerHTML;
      if (explainInput) ctx.form.explanation = explainInput.innerHTML;
    }
    try { syncActiveForm(); } catch (e) { }
    try { queueSave(); } catch (e) { }
    if (typeof window.__wbDeselectImage === 'function') { try { window.__wbDeselectImage(); } catch (e) { } }
    // 撤销/重做会用 innerHTML 整体替换编辑器内容，正在就地编辑的表格/关系图对象已被换成新节点。
    // 工具浮层挂在 body 上不会自动消失，这里静默收起（不能走 _kgClose，否则会再记一步历史污染撤销栈）。
    document.querySelectorAll('.kg-inline-editor-bar').forEach(b => {
      try { if (typeof b._kgSilentClose === 'function') b._kgSilentClose(); else b.remove(); } catch (_) { try { b.remove(); } catch (__) { } }
    });
    // 重开撤销/重做后仍存在的同一对象工具条（不记新历史，保持撤销栈干净）
    reopenDescs.forEach(({ ed, kind, idx }) => {
      const sel = kind === 'table' ? 'table.kg-ocr-table' : '.kg-graph';
      const work = [...ed.querySelectorAll(sel)][idx];
      if (!work) return;
      try {
        if (kind === 'table') openTableEditor(ed, work);
        else openGraphEditor(ed, work);
      } catch (_) { }
    });
  }

  window.doUndoGlobal = function () {
    if (window.historyIndex > 0) {
      window.isUndoRedoAction = true;
      window.historyIndex--;
      const state = window.historyStack[window.historyIndex];
      if (state) {
        restoreHistoryState(state);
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
      if (state) {
        restoreHistoryState(state);
        saveHistoryToDisk(); // 重做后存盘
      }
      setTimeout(() => { window.isUndoRedoAction = false; }, 50);
    } else {
      toastError('没有可重做的操作了');
    }
  };

  // 等 DOM 挂载完再初始化，防止初始抓取为空

  // ================== 智能选择按钮（全选 / 按句 / 按字数） ==================
  const selectAllBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '☑️',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--text-2)', flexShrink: '0' },
    title: '智能选择',
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => {
      e.stopPropagation();

      // 再点一次 ☑️ = 关闭。但只剩一个「看不见的空壳」时（异常退出 / 已被外部移除），
      // 必须当成没开过、直接开一个新的；否则第一次点击会被吃掉，看着就是按钮失灵。
      const oldPanel = document.getElementById('smart-select-panel');
      if (oldPanel) {
        const oldVisible = oldPanel.offsetWidth > 0 && getComputedStyle(oldPanel).visibility !== 'hidden';
        oldPanel.remove();
        if (oldVisible) return;
      }

      // 与字号 / 行距 / 颜色 / 文字修饰等面板互斥：开这个之前先把别的收掉（含 ctx.isPanelOpen 状态）
      if (typeof closePanels === 'function') closePanels();

      const targetEditor = (typeof activeEditor !== 'undefined' ? activeEditor : ctx.activeEditor);
      if (!targetEditor) return toastError('未找到编辑器');

      // 手机上软键盘会吃掉大半屏，面板会被压得很扁：先存住选区，再收起键盘腾出空间。
      // 选区已由 saveExplainRange 保存，「选中到下一个符号」时会自动恢复（与字号/颜色面板一致）。
      // 注意：platform.js 导出的 isMobile 是布尔常量（不是函数），不能加括号调用
      if (isMobile) {
        try { saveExplainRange(); } catch (e) { }
        const ae = document.activeElement;
        if (ae && ae.isContentEditable && ae.blur) ae.blur();
      }

      // 创建面板：高度与位置交给统一摆放（可以压住底部保存栏，但不出内部滚动条）
      const panel = el('div', {
        id: 'smart-select-panel',
        style: {
          // 内边距与行距收紧，省下来的高度都给内容：面板整体更矮胖、同屏能多露出一行
          position: 'fixed', zIndex: '99999', background: 'var(--card)', padding: '8px',
          borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', display: 'flex',
          flexDirection: 'column', width: '216px', gap: '3px', border: '1px solid rgba(0,0,0,.1)',
          overscrollBehavior: 'contain'
        }
      });
      document.body.appendChild(panel);

      // 统一摆放：水平贴住 ☑️ 按钮本身。
      // 之前是「右对齐到整条工具栏右端」，结果面板被推到编辑区最右侧，离按钮差了八九百像素，
      // 视觉上像凭空飘出来的。改成跟着按钮走；万一按钮靠右、面板会超出屏幕，compute() 会自动往左收。
      //
      // 浮层 / 内联改成**全手动**（用户要求）：打开永远是浮层，只有点面板里的 ⇩ 才切成
      // 插在工具栏下方的内联抽屉，点 ⇧ 再飘回去。不再按 visualViewport 自动跳档 ——
      // 自动跳会被当成「面板自己乱跑」。内联档没有 max-height，完整铺开、不出现内部滚动条。
      let disposeFloat = () => { };
      let docked = false;
      let styleBeforeDock = '';
      let outsideHandler = null;

      // 统一关闭出口：面板 + 外层 pointerdown 监听 + 浮层注册一起清。
      // 以前四个关闭入口都只写 panel.remove()，外层那个 document 监听就永远留着，
      // 每开一次多一个、越积越多（长会话里点到工具栏偶尔会像"没反应"，只能退出重进才恢复）。
      const closeSmartPanel = () => {
        if (outsideHandler) {
          try { document.removeEventListener('pointerdown', outsideHandler); } catch (e) { }
          outsideHandler = null;
        }
        try { disposeFloat(); } catch (e) { }
        disposeFloat = () => { };
        docked = false;
        try { panel.remove(); } catch (e) { }
      };

      const syncDockBtn = () => {
        const db = panel.querySelector('button[data-dock-btn="1"]');
        if (!db) return;
        db.textContent = docked ? '⇧' : '⇩';
        db.title = docked
          ? '回到浮层（贴住 ☑️ 按钮下方）'
          : '内联展开（铺在工具栏下方，完整显示、不滚动）';
      };

      // 内联展开：从浮层改成「插在工具栏下方的抽屉」。一个像素都不遮输入框，代价是页面变高、要滚一下。
      const dockInline = () => {
        if (docked || !panel.isConnected) return;
        docked = true;
        panel.dataset.inlineDock = '1';
        // 记下浮层时代的行内样式，点 ⇧ 时原样飘回去
        styleBeforeDock = panel.getAttribute('style') || '';
        try { disposeFloat(); } catch (e) { }
        const s = panel.style;
        s.position = 'static'; s.top = ''; s.left = ''; s.right = ''; s.bottom = '';
        s.zIndex = ''; s.width = '100%'; s.maxWidth = '380px';
        s.maxHeight = 'none'; s.overflowY = 'visible';
        s.marginTop = '6px'; s.boxShadow = 'none';
        delete panel.dataset.floatPanel;
        delete panel.dataset.dense;
        // sepsOpen / syncSepsVisibility 在本函数稍后（符号网格那一段）才声明，
        // 极早触发的内联调用会撞 TDZ —— 包在 try 里，符号网格保持收起态也照样能用。
        try { sepsOpen = true; } catch (e) { }
        try { syncSepsVisibility(); } catch (e) { }
        if (toolbarWrapper && toolbarWrapper.parentNode) {
          toolbarWrapper.parentNode.insertBefore(panel, toolbarWrapper.nextSibling);
        }
        syncDockBtn();
        try { panel.scrollIntoView({ block: 'center' }); } catch (e) { }
      };

      // 内联 → 浮层：还原打开时的样式，重新贴回 ☑️ 按钮下方
      const undock = () => {
        if (!docked || !panel.isConnected) return;
        docked = false;
        delete panel.dataset.inlineDock;
        if (styleBeforeDock) panel.setAttribute('style', styleBeforeDock);
        if (panel.parentNode !== document.body) document.body.appendChild(panel);
        disposeFloat = placeFloatingPanel(panel, selectAllBtn, {
          width: 216, minSide: 130, align: 'left', temp: true
        });
        syncDockBtn();
      };

      // 先摆浮层：内容还没填，量不出真实高度；floatPanel 会在填充后靠 ResizeObserver + 补排自己修正
      disposeFloat = placeFloatingPanel(panel, selectAllBtn, {
        width: 216, minSide: 130, align: 'left', temp: true
      });

      // 点击外部关闭（内联模式下不关：它已在页面流里，关掉反而找不回来）
      setTimeout(() => {
        if (!panel.isConnected) return;   // 10ms 内已经被关掉了，别再挂一个永远不走的监听
        if (outsideHandler) { try { document.removeEventListener('pointerdown', outsideHandler); } catch (e) { } }
        outsideHandler = (ev) => {
          if (docked) {
            document.removeEventListener('pointerdown', outsideHandler);
            outsideHandler = null;
            return;
          }
          if (!panel.contains(ev.target) && !selectAllBtn.contains(ev.target)) closeSmartPanel();
        };
        document.addEventListener('pointerdown', outsideHandler);
      }, 10);

      // 核心应用选区函数
      const applySelectionCore = (mode, value, sepsForNum = '。') => {
        targetEditor.focus();
        const sel = window.getSelection();

        // 恢复打开面板前保存的选区（手机收键盘后选区会丢，必须从这里拿回来）
        const saved = ctx.savedRange;
        if (saved && targetEditor.contains(saved.startContainer)) {
          sel.removeAllRanges();
          sel.addRange(saved);
        }

        if (mode === 'all') {
          const range = document.createRange();
          range.selectNodeContents(targetEditor);
          sel.removeAllRanges(); sel.addRange(range);
          if (typeof saveExplainRange === 'function') saveExplainRange();
          closeSmartPanel(); return;
        }

        let startNode = sel.anchorNode;
        if (!startNode || !targetEditor.contains(startNode)) {
          // 手机点过数字框 / 加减按钮后，焦点和选区可能被系统清掉，focus() 也未必能把光标落回正文。
          // 以前这里直接 return 报「请先点击光标」—— 但智能面板没有关闭，还浮在工具栏上方；
          // 窄屏上它正好盖住 形状 / 下划线 / 文字颜色 / 背景高亮 等按钮，表现为这些按钮全按不了，
          // 只能退出页面重建。这里改为兜底把光标落回正文开头继续执行，保证面板一定收起。
          sel.removeAllRanges();
          const startRange = document.createRange();
          startRange.selectNodeContents(targetEditor);
          startRange.collapse(true);
          sel.addRange(startRange);
          startNode = sel.anchorNode;
          if (!startNode || !targetEditor.contains(startNode)) {
            try { toastError('请先在文字中点击鼠标放置光标'); } catch (e) { }
            closeSmartPanel();
            return;
          }
        }

        // 始终以整个编辑器为基准：光标偏移(preRange)与文字映射(findAllTextNodes)
        // 都基于 targetEditor 全文，才能跨过高亮/加粗 span 向后选。
        // 之前向上走到"顶层块"，当 span 直接挂编辑器时会停在 span 上，
        // 导致 fullText 只剩高亮内容 → 高亮中间只能选到高亮结束、高亮后面无法选中。
        const blockNode = targetEditor;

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

        // 将高亮片段映射回对应的 DOM 节点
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
        closeSmartPanel();
      };

      // 外层兜一层：这段要算全文偏移、映射回 DOM 节点，任何一步抛错（选区落在被重绘掉的节点上等）
      // 都会让面板原样留在屏幕上，之后点工具栏别的按钮就像"卡住了"。
      // 出错统一收掉面板 + 报一句，绝不留残局。
      const applySelection = (mode, value, sepsForNum = '。') => {
        try {
          applySelectionCore(mode, value, sepsForNum);
        } catch (err) {
          console.error('智能选择失败:', err);
          try { toastError('选择失败：' + ((err && err.message) || '未知错误')); } catch (e) { }
          closeSmartPanel();
        }
      };

      // 1. 全选 / 取消（并排版）
      // 行内按钮统一 18px 高 / 10px 字：这块面板只有 216px 宽，按钮一大就只剩按钮、看不到符号
      panel.appendChild(el('div', { style: { display: 'flex', gap: '3px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选全部',
          style: {
            flex: '1', minWidth: '0',
            height: '18px', minHeight: '18px', padding: '0 4px',
            background: 'rgba(186, 255, 201, 0.4)', // 淡绿色背景
            color: '#2E7D32',                      // 深绿色文字
            border: '1px solid rgba(186, 255, 201, 0.8)',
            fontSize: '10px', justifyContent: 'center', fontWeight: 'bold', whiteSpace: 'nowrap'
          },
          onClick: () => applySelection('all')
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: {
            flex: '1', minWidth: '0',
            height: '18px', minHeight: '18px', padding: '0 4px',
            background: 'var(--bg)',
            color: 'var(--text-2)',
            border: '1px solid rgba(0,0,0,0.08)',
            fontSize: '10px', justifyContent: 'center', whiteSpace: 'nowrap'
          },
          onClick: () => closeSmartPanel()
        }),
        // 内联展开：把面板从浮层改成「插在工具栏下方的抽屉」，一个像素都不遮输入框
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⇩',
          'data-dock-btn': '1',
          title: '内联展开（铺在工具栏下方，完整显示、不滚动）',
          style: {
            width: '18px', flex: 'none',
            height: '18px', minHeight: '18px', padding: '0',
            fontSize: '9px', lineHeight: '1', justifyContent: 'center',
            background: 'var(--bg)', color: 'var(--text-2)',
            border: '1px solid rgba(0,0,0,0.08)'
          },
          onClick: () => { if (docked) undock(); else dockInline(); }
        })
      ]));

      // ================= 2. 按符号选择 =================
      const sepWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } });

      // 默认**展开**符号格：面板里第一行符号必须直接看得见（用户要求），
      // 不够放时宁可整体上移 / 压住保存栏，也不收起来或给内部滚动条。
      let sepsOpen = true;
      // 折叠三角用 CSS 边框画（4×7px 固定尺寸），不再用 ▶/▼ 字体字符——字形宽度由字体决定，渲染会偏大
      const sepCaret = el('span', {
        style: {
          flex: 'none', display: 'inline-block', width: '0', height: '0',
          borderLeft: '3.5px solid currentColor',
          borderTop: '3px solid transparent',
          borderBottom: '3px solid transparent',
          color: 'var(--text-2)', transformOrigin: 'center', transition: 'transform .15s'
        }
      });
      const sepLabel = el('span', { text: '按符号选择', style: { flex: 'none', fontSize: '10px', fontWeight: 'bold', whiteSpace: 'nowrap' } });
      const sepSummary = el('span', {
        style: {
          flex: '0 1 auto', minWidth: '0', fontWeight: 'normal', color: 'var(--text-2)',
          fontSize: '9.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }
      });
      const sepTitle = el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '3px', flex: '1 1 auto', minWidth: '0',
          fontSize: '10px', fontWeight: 'bold', color: 'var(--text-2)', cursor: 'pointer', userSelect: 'none'
        },
        title: '点此展开 / 收起断句符号',
        onClick: () => { sepsOpen = !sepsOpen; syncSepsVisibility(); }
      }, [sepCaret, sepLabel, sepSummary]);

      // 全选 / 全不选只在网格展开时出现（收起时网格不可见，点了也看不到结果），
      // 这样 216px 面板里标题行永远单行，不会把「按符号选择」挤成竖排
      const sepBulkBtns = el('div', { style: { display: 'none', gap: '3px', flex: 'none' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 3px', height: '16px', minHeight: '16px', fontSize: '9px', whiteSpace: 'nowrap', flex: 'none', color: 'var(--primary-dark)' }, onClick: () => { savedSeps.forEach(s => selectedSeps.add(s)); saveSelected(); renderTags(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '0 3px', height: '16px', minHeight: '16px', fontSize: '9px', whiteSpace: 'nowrap', flex: 'none', color: 'var(--primary-dark)' }, onClick: () => { selectedSeps.clear(); saveSelected(); renderTags(); } })
      ]);

      // 用文本样式的 ⚙（U+2699 + 符号字体），避免 emoji 版齿轮渲染得又大又彩色
      const sepCtrls = el('div', {
        style: { display: 'flex', gap: '3px', alignItems: 'center', flex: '0 0 auto', marginLeft: 'auto' }
      }, [
        sepBulkBtns,
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⚙',
          style: { padding: '0', width: '16px', height: '16px', minHeight: '16px', flex: 'none', fontSize: '10px', fontFamily: '"Segoe UI Symbol", "Apple Symbols", "Noto Sans Symbols 2", sans-serif' },
          title: '管理断句符号',
          onClick: (e) => { e.preventDefault(); openTagManager('symbol'); }
        })
      ]);

      // 标题行（允许在极窄情况下整组换行，绝不会再把中文压成竖排）
      sepWrap.appendChild(el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', columnGap: '4px', rowGap: '3px', flexWrap: 'wrap' }
      }, [sepTitle, sepCtrls]));

      // 预设断句符号：中文形式在上、英文形式补在下面（不再把全角/半角成对去重，两种形式都保留）
      // 末尾补上换行（↵）与空格（␣）两个常用节点
      const CN_SEPS = ['。', '！', '？', '；', '，', '、', '：', '…', '—'];
      const EN_SEPS = ['.', '!', '?', ';', ',', ':', '...', '-'];
      const defaultSeps = [...CN_SEPS, ...EN_SEPS, '\n', ' '];
      // 旧版默认（只有中文形式 / 上一版中英文但还没有空格）：老用户存过的旧默认一次性升级为含英文形式 + 空格的新默认
      const LEGACY_SEPS = ['。', '！', '？', '；', '，', '、', '：', '…', '\n', '—'];
      const PREV_SEPS = [...CN_SEPS, ...EN_SEPS, '\n'];
      const sameSepList = (a, b) => a.length === b.length && a.every(s => b.includes(s));

      let savedSeps = [];
      try { savedSeps = JSON.parse(localStorage.getItem('kg_custom_seps') || '[]'); } catch (e) { savedSeps = []; }
      if (!Array.isArray(savedSeps)) savedSeps = [];
      savedSeps = [...new Set(savedSeps.filter(s => typeof s === 'string' && s.length))];
      const isLegacySepDefault = savedSeps.length > 0 && (sameSepList(savedSeps, LEGACY_SEPS) || sameSepList(savedSeps, PREV_SEPS));
      if (savedSeps.length === 0 || isLegacySepDefault) savedSeps = [...defaultSeps];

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
        // 不限高、不滚动：去重后 10 个符号在 216px 宽里正好一整行，全部直接可见
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          gap: '2px'
        }
      });

      // 收起/展开只影响符号网格的显隐；标题右侧的 全选 / 全不选 / ⚙️ 始终可用
      const syncSepsVisibility = () => {
        tagsContainer.style.display = sepsOpen ? 'flex' : 'none';
        // 三角是 CSS 边框画的：right → down 只转 90°，视觉尺寸恒定（原来 ▼ 会比 ▶ 大一圈）
        sepCaret.style.transform = sepsOpen ? 'rotate(90deg)' : 'rotate(0deg)';
        // 展开后网格里能看到哪些符号被选中，计数和「点标题收起」的提示就不必再占位
        sepSummary.style.display = sepsOpen ? 'none' : '';
        sepSummary.textContent = `· 已选 ${selectedSeps.size} 个`;
        sepBulkBtns.style.display = sepsOpen ? 'inline-flex' : 'none';
      };

      const renderTags = () => {
        tagsContainer.innerHTML = '';
        savedSeps.forEach(sep => {
          const isSelected = selectedSeps.has(sep);
          const tile = el('div', {
            style: {
              // 缩小宽高，去掉多余的 padding，压缩字体
              width: '18px',
              height: '18px',
              borderRadius: '3px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '9.5px',
              cursor: 'pointer',
              padding: '0', // 清除默认内边距
              margin: '0',
              boxSizing: 'border-box',
              border: `1px solid ${isSelected ? 'var(--primary)' : 'rgba(0,0,0,0.14)'}`,
              background: isSelected ? 'rgba(142,202,230,0.15)' : 'var(--bg)',
              color: isSelected ? 'var(--primary-dark)' : 'var(--text-2)',
              userSelect: 'none',
              transition: 'all 0.15s'
            },
            title: (sep === '\n' ? '换行' : sep === ' ' ? '空格' : sep) + '（长按拖动排序）',
            // 换行符不能真的渲染成空单元格（看起来像重复的空格子），统一显示成 ↵；空格显示成 ␣
            text: sep === '\n' ? '↵' : sep === ' ' ? '␣' : sep,
            'data-sep-sort': '1',
            onClick: () => {
              if (selectedSeps.has(sep)) selectedSeps.delete(sep);
              else selectedSeps.add(sep);
              saveSelected();
              renderTags();
            }
          });
          tile._sepValue = sep;
          tagsContainer.appendChild(tile);
        });
        syncSepsVisibility();
      };
      enableDragReorder(tagsContainer, '[data-sep-sort="1"]', (nodes) => {
        const next = nodes.map(n => n._sepValue).filter(s => typeof s === 'string');
        if (next.length !== savedSeps.length) return;
        savedSeps = next;
        try { localStorage.setItem('kg_custom_seps', JSON.stringify(savedSeps)); } catch (e) { }
        sepSummary.textContent = `· 已选 ${selectedSeps.size} 个`;
      });
      renderTags();
      sepWrap.appendChild(tagsContainer);

      sepWrap.appendChild(el('button', {
        class: 'btn btn-sm btn-primary', text: '选中到下一个符号',
        style: { height: '17px', minHeight: '17px', fontSize: '9.5px', width: '100%', padding: '0 4px' },
        onClick: () => applySelection('sentence', Array.from(selectedSeps).join('') || '。')
      }));
      panel.appendChild(sepWrap);

      panel.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', margin: '1px 0' } }));

      // ================= 3. 按句 / 按字（两列并排紧凑版 + 独立句号管理） =================
      let sentenceCount = parseInt(localStorage.getItem('kg_sel_sentence_count')) || 1;
      let charCount = parseInt(localStorage.getItem('kg_sel_char_count')) || 5;

      // 默认按句拦截的符号（中文形式 + 英文形式 + 回车换行 + 空格）
      const defaultSentenceSeps = [
        '。', '！', '？', '；', '，', '、', '：', '…', '—',
        '.', '!', '?', ';', ',', ':', '...', '-', '\n', ' '
      ];
      // 旧版按句默认（只有中文形式 / 上一版中英文但还没有空格）→ 自动升级为含英文形式 + 空格的新默认
      const legacySentenceSeps = ['。', '！', '？', '；', '，', '、', '：', '…', '\n', '—'];
      const prevSentenceSeps = [
        '。', '！', '？', '；', '，', '、', '：', '…', '—',
        '.', '!', '?', ';', ',', ':', '...', '-', '\n'
      ];

      let sentenceSeps = [];
      try {
        // 从存储读取，如果之前存过就直接用
        sentenceSeps = JSON.parse(localStorage.getItem('kg_sentence_seps') || '[]');
      } catch (e) { sentenceSeps = []; }
      if (!Array.isArray(sentenceSeps)) sentenceSeps = [];
      sentenceSeps = [...new Set(sentenceSeps.filter(s => typeof s === 'string' && s.length))];
      if (sentenceSeps.length === 0 || sameSepList(sentenceSeps, legacySentenceSeps) || sameSepList(sentenceSeps, prevSentenceSeps)) {
        sentenceSeps = [...defaultSentenceSeps];
      }

      const createNumControl = (label, initialVal, setter, actionText, actionMode, saveKey, isSentenceMode) => {
        const inputEl = el('input', {
          type: 'number', value: initialVal, min: '1', max: '999',
          style: {
            width: '16px', height: '18px', boxSizing: 'border-box', textAlign: 'center', padding: '0',
            borderRadius: '4px', border: '1px solid rgba(0,0,0,0.1)', fontSize: '10px',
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

        // 标题行：标签和齿轮挨在一起（原来是 space-between，齿轮被推到两列中间的缝隙上，看着像别人的）
        const headerRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '2px', height: '13px' } }, [
          el('div', { style: { fontSize: '9.5px', fontWeight: 'bold', color: 'var(--text-2)', whiteSpace: 'nowrap' }, text: label }),
          // 齿轮按钮：强制 14x14，极小；用文本 ⚙ + 符号字体，避免 emoji 版渲染得又大又彩色
          isSentenceMode ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '⚙',
            style: { padding: '0', width: '12px', height: '12px', minHeight: '12px', fontSize: '8px', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"Segoe UI Symbol", "Apple Symbols", "Noto Sans Symbols 2", sans-serif' },
            title: '管理按句拦截符号（注：包含回车/换行）',
            onClick: (e) => { e.preventDefault(); openTagManager('sentence'); }
          })
            // 如果不是齿轮，放一个透明的占位符，保证高度一致
            : el('div', { style: { width: '12px', height: '12px' } })
        ]);

        return el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' } }, [
          headerRow,
          el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '2px' } }, [
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '-',
              style: {
                width: '16px', height: '18px', minHeight: '18px', padding: '0', fontSize: '10px', lineHeight: '1',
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
                width: '16px', height: '18px', minHeight: '18px', padding: '0', fontSize: '10px', lineHeight: '1',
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
            style: { height: '18px', minHeight: '18px', fontSize: '9.5px', width: '100%', borderRadius: '4px', padding: '0 4px' },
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

      panel.appendChild(el('div', { style: { display: 'flex', gap: '6px' } }, [
        // 按句选择（将 \n 传入，并在提示中说明）
        createNumControl('按句选择', sentenceCount, (v) => sentenceCount = v, '选句数', () => applySelection('sentenceNum', sentenceCount, sentenceSeps.join('')), 'kg_sel_sentence_count', true),
        // 按字数选择
        createNumControl('按字数选择', charCount, (v) => charCount = v, '选字数', () => applySelection('char', charCount), 'kg_sel_char_count', false)
      ]));

      // 内容填完只做一次「补排」：矮窗口里浮层会被压得很扁，统一摆放按内容高度收一次即可。
      // 浮层 / 内联已经改成全手动（点 ⇩ / ⇧），这里不再自动跳档。
      refreshFloatingPanels();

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
        const mBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', padding: '16px' } });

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

          // 换行符 / 空格提示文字
          if (isSentenceMode) {
            mBox.appendChild(el('div', {
              style: { fontSize: '10px', color: 'var(--text-3)', marginBottom: '6px', textAlign: 'left', lineHeight: '1.2' },
              text: '注：符号 ↵ 代表按下回车键（换行），␣ 代表空格'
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
            const sepTile = el('div', {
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
              title: (sep === '\n' ? '↵ (换行)' : sep === ' ' ? '␣ (空格)' : sep) + ' · 长按拖动排序',
              'data-sep-sort': '1',
              onClick: () => {
                if (isSel) currentSelected.delete(sep); else currentSelected.add(sep);
                renderManager();
              }
            }, [
              // 空间有限，用小勾标识状态
              isSel ? el('span', {
                text: '✓',
                style: {
                  position: 'absolute', top: '-4px', right: '-4px',
                  fontSize: '10px', color: '#fff', background: 'var(--danger)',
                  borderRadius: '50%', width: '12px', height: '12px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }
              }) : null,
              // 如果是换行符/空格，就显示对应的可见标记
              el('span', { text: sep === '\n' ? '↵' : sep === ' ' ? '␣' : sep })
            ]);
            sepTile._sepValue = sep;
            listWrap.appendChild(sepTile);
          });
          mBox.appendChild(listWrap);
          enableDragReorder(listWrap, '[data-sep-sort="1"]', (nodes) => {
            const next = nodes.map(n => n._sepValue).filter(s => typeof s === 'string');
            if (next.length !== currentList.length) return;
            currentList = next;
          });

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
                const inputEl = document.getElementById('new-tag-input');
                const raw = inputEl.value;
                // 允许添加「空格」：纯空格（或直接输入面板里的 ␣ 标记）统一存成半角空格 ' '
                const trimmed = raw.trim();
                let val = trimmed ? trimmed : (raw.length ? ' ' : '');
                if (val === '␣') val = ' ';
                if (val && !currentList.includes(val)) {
                  currentList.push(val);
                  inputEl.value = '';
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
              class: 'btn btn-sm btn-danger', text: `删除(${currentSelected.size})`, style: { fontSize: '11px', padding: '0 4px', height: '24px', flexShrink: '0' }, onClick: async () => {
                if (currentSelected.size === 0) return;
                const count = currentSelected.size;
                const ok = await confirmBox({
                  title: '删除符号',
                  message: `确定删除选中的 ${count} 个符号吗？`,
                  confirmText: '删除',
                  danger: true
                });
                if (!ok) return;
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

  return { quoteBtn, maskBtn, formulaBtn, selectAllBtn, initHistory, saveHistoryToDisk };
}
