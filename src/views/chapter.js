
import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { fmtDate } from '../utils/date.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { mergeModal } from '../ui/mergeModal.js';
import { makeSortable } from '../ui/sortable.js';
import { getImageCached } from '../db.js';
import { globalImportDocModal } from './importDoc.js';
import { showPasteOptionsModal } from './importDoc.js';
import { renderFAB } from '../main.js';
import { pointCard, taskCard, showStatusTagManager } from './chapterCard.js';
import { startReviewMode, startFocusListMode, openSortManager } from './chapterReview.js';
import { openFolderSearch } from './search.js';

// 文件夹内 PDF 的可用状态标签（与卡片标签同风格，只做轻量预设）
const PDF_TAG_PRESETS = [
  { text: '未读', color: '#8D99AE' },
  { text: '在读', color: '#3A86FF' },
  { text: '已读', color: '#2A9D8F' },
  { text: '重点', color: '#EF476F' },
  { text: '待复习', color: '#F4A261' },
];

// 终极防跳盾牌
let __lastValidFolderId = null;
// 文件夹页分帧渲染令牌：新一轮渲染会让上一轮未完成的卡片补齐循环自动退出
let __folderRenderSeq = 0;

window.addEventListener('hashchange', () => {
  const hash = window.location.hash;

  // 记录最后合法的文件夹
  if (hash.startsWith('#/folder/')) {
    const checkId = hash.replace('#/folder/', '').split('?')[0];
    if (typeof store !== 'undefined' && store.getTask) {
      const task = store.getTask(checkId);
      if (task && !task.deletedAt) {
        __lastValidFolderId = checkId;
      }
    }
    return;
  }

  // 拦截非法跳转回首页
  if (window.__isExitingEditPoint && (hash === '#/' || hash === '')) {
    if (__lastValidFolderId) {
      window.history.replaceState(null, '', `#/folder/${__lastValidFolderId}`);
      if (typeof renderFolderDetail === 'function') {
        renderFolderDetail({ params: { taskId: __lastValidFolderId }, query: {} });
      }
      window.__isExitingEditPoint = false;
    }
  }
});

// 拦截完成后，记录最后一次合法的文件夹 ID
const originalRender = renderFolderDetail;

export function parseLinks(html) {
  if (!html) return html;

  let resultHtml = html;

  // 1. 处理已经是 <span class="editor-link"> 的富文本（优先处理）
  const spanRegex = /<span class="editor-link"[^>]*data-link="\[\[(folder|point):([a-zA-Z0-9-]+):([^\]]+)\]\]"[^>]*>(.*?)<\/span>/g;

  resultHtml = resultHtml.replace(spanRegex, (match, type, id, name, spanText) => {
    // spanText 就是里面包裹的你划中的字
    let displayName = spanText;

    // 如果 span 里面还有嵌套的 HTML 标签（比如 <b>），把它洗干净
    if (displayName.includes('<')) {
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = displayName;
      displayName = tempDiv.textContent || tempDiv.innerText || spanText;
    }

    if (!displayName || !displayName.trim()) return name; // 如果洗出来是空的，兜底用 name

    const route = type === 'folder' ? `#/folder/${id}` : `#/edit-point/${id}`;
    return `<span class="knowledge-link" data-link-url="${route}" data-link-id="${id}" style="color: #5C6BC0; cursor: pointer; font-size: inherit; font-weight: inherit; border-bottom: none;">${displayName}</span>`;
  });

  // 2. 处理纯文本的 [[folder:xxx:名字]] （用来兜底还没变成 span 的纯文本链接）
  const rawRegex = /\[\[(folder|point):([a-zA-Z0-9-]+):([^\]]+)\]\]/g;
  resultHtml = resultHtml.replace(rawRegex, (match, type, id, name) => {
    const route = type === 'folder' ? `#/folder/${id}` : `#/edit-point/${id}`;
    return `<span class="knowledge-link" data-link-url="${route}" data-link-id="${id}" style="color: #5C6BC0; cursor: pointer; font-size: inherit; font-weight: inherit; border-bottom: none;">${name}</span>`;
  });

  // 3. 处理数学公式（渲染 $ ... $）
  if (window.katex) {
    resultHtml = resultHtml.replace(/\$([^\$]+)\$/g, (match, formula) => {
      try {
        return `<span class="math-rendered" style="display:inline-block; vertical-align:middle; margin: 0 2px;">${window.katex.renderToString(formula, { throwOnError: false })}</span>`;
      } catch (e) {
        return match;
      }
    });
  }

  return resultHtml;
}

// ============ 导出格式选择菜单 ============
function showExportMenu(scope, id) {
  const mask = el('div', { class: 'confirm-mask' }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px' } }, [
      el('h3', { text: '选择导出格式' }),
      el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px' } }, [
        fmtBtn('📄 PDF（打印/阅读）', 'pdf'),
        fmtBtn('📝 纯文本 .txt', 'txt'),
        fmtBtn('📋 Markdown .md', 'md'),
        fmtBtn('🌐 HTML 单文件', 'html'),
        fmtBtn('📦 ZIP 完整归档', 'zip'),
        fmtBtn('🃏 Anki 格式（.txt）', 'anki'),
      ]),
      el('div', { class: 'confirm-actions', style: { marginTop: '16px' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
      ]),
    ]),
  ]);
  document.body.appendChild(mask);

  function fmtBtn(label, format) {
    return el('button', {
      class: 'btn btn-ghost', text: label,
      onClick: async () => {
        mask.remove();
        try {
          // 【Anki 格式单独处理】
          if (format === 'anki') {
            const { exportToAnki } = await import('../views/ankiExport.js');
            await exportToAnki(scope, id);
            return;
          }
          const { exportContent } = await import('../views/exporter.js');
          await exportContent(scope, id, { format, includeImages: true });
          toastSuccess('已导出');
        } catch (err) { toastError('导出失败：' + err.message); }
      },
    });
  }
}

// ============ 文件夹详情（子文件夹 + 卡片 + 全功能批量） ============
export let ptMulti = false;
export const ptSelected = new Set();
// 记录「批量模式是侧栏勾选自动打开的」，用于进文件夹时把空选择一并收掉
let ptMultiFromSidebar = false;
// 侧边栏勾选卡片需要把批量模式一并打开（imported binding 不能在外部直接赋值）
export function setPtMulti(v) { ptMulti = !!v; ptMultiFromSidebar = !!v; }
// PDF 的批量选择与卡片分开存，避免两种 id 混在一起被误删
export const ptSelectedPdfs = new Set();
// 批量模式下大纲的临时折叠状态：进入批量默认全展开，点表头可收起/展开，但不污染普通模式的持久化状态
const ptOutlineCollapsed = new Set();
let lastRenderPtMulti = false;
export let globalUndoStack = JSON.parse(localStorage.getItem('kg_undo_stack') || '[]'); //  多步撤销历史记录

try {
  globalUndoStack = JSON.parse(localStorage.getItem('kg_undo_stack') || '[]');
} catch (e) { globalUndoStack = []; }

// 辅助保存函数
function saveUndoStack() {
  localStorage.setItem('kg_undo_stack', JSON.stringify(globalUndoStack));
}

// ================= 工具：统计文件夹内容量（用于文件夹排序） =================
function folderWeight(task) {
  const pts = (task && task.id && typeof store.getPoints === 'function') ? (store.getPoints(task.id) || []) : [];
  return pts.reduce((sum, p) => sum + ((p && p.content) ? p.content.length : 0), 0);
}
function folderCardCount(task) {
  return (task && task.id && typeof store.getPoints === 'function') ? (store.getPoints(task.id) || []).length : 0;
}

// ================= 通用：安全刷新当前章节视图 =================
export function refreshFolderView() {
  try {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } catch (err) {
    try { window.dispatchEvent(new Event('hashchange')); } catch (err2) { window.location.reload(); }
  }
}

// ================= 自定义大纲：卡片排版中心（大纲树 + 游离卡片，长按拖拽调整顺序） =================
window.openCardSorter = function (folderId) {
  const currentPoints = store.getPoints(folderId) || [];
  const outlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');

  // 1. 找出被大纲占用的卡片 ID
  const occupiedIds = new Set();
  outlines.forEach(n => {
    (n.links || []).forEach(l => {
      if (l.startType === 'point' && l.startId && l.endType === 'point' && l.endId) {
        const si = currentPoints.findIndex(p => p.id === l.startId);
        const ei = currentPoints.findIndex(p => p.id === l.endId);
        if (si !== -1 && ei !== -1) {
          currentPoints.slice(Math.min(si, ei), Math.max(si, ei) + 1).forEach(p => occupiedIds.add(p.id));
        }
      } else {
        if (l.startType === 'point' && l.startId) occupiedIds.add(l.startId);
        if (l.endType === 'point' && l.endId) occupiedIds.add(l.endId);
      }
    });
  });

  const freeCards = currentPoints.filter(p => !occupiedIds.has(p.id));
  const collapsedOutlines = new Set();
  outlines.forEach(o => collapsedOutlines.add(o.id)); // 默认全收起

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '90%', padding: '12px', display: 'flex', flexDirection: 'column', maxHeight: '85vh' } });

  const renderPanel = () => {
    clear(box);
    box.appendChild(el('h3', { text: '🛠️ 卡片排版中心', style: { marginTop: 0, marginBottom: '8px', fontSize: '15px' } }));

    // ================= 1. 渲染大纲树 =================
    const outlineContainer = el('div', {
      class: 'sortable-outline-container',
      style: { display: 'flex', flexDirection: 'column', gap: '2px', border: '1px solid #ccc', borderRadius: '6px', padding: '4px', background: 'var(--bg)', maxHeight: '260px', overflowY: 'auto', marginBottom: '8px' }
    });

    const childMap = {};
    outlines.forEach(o => {
      const pid = o.parentId || 'root';
      if (!childMap[pid]) childMap[pid] = [];
      childMap[pid].push(o);
    });

    const buildTree = (parentId, depth = 0) => {
      const children = childMap[parentId] || [];

      // 按大纲定义顺序排序
      children.sort((a, b) => {
        const aIdx = outlines.findIndex(o => o.id === a.id);
        const bIdx = outlines.findIndex(o => o.id === b.id);
        return aIdx - bIdx;
      });

      children.forEach(outline => {
        const isCollapsed = collapsedOutlines.has(outline.id);

        // 1. 渲染大纲标题
        const titleEl = el('div', {
          style: {
            display: 'flex', alignItems: 'center', paddingLeft: (depth * 10) + 'px',
            fontSize: '12px', fontWeight: 'bold', color: '#B8860B',
            padding: '2px 0', cursor: 'pointer', userSelect: 'none'
          },
          onClick: () => {
            if (isCollapsed) collapsedOutlines.delete(outline.id);
            else collapsedOutlines.add(outline.id);
            renderPanel();
          }
        }, [
          el('span', { text: isCollapsed ? '▸' : '▾', style: { fontSize: '10px', marginRight: '4px', width: '12px', display: 'inline-block' } }),
          el('span', { text: `📁 ${outline.text}` })
        ]);
        outlineContainer.appendChild(titleEl);

        // 2. 渲染大纲内的内容
        if (!isCollapsed) {
          const link = outline.links && outline.links[0];
          if (!link) return;

          // 优先使用 cardIds 获取卡片列表，绝对不受终点删除影响
          let cardsInRange = [];
          if (link.cardIds && link.cardIds.length > 0) {
            // 兼容你已经存入的 cardIds，并且保留它们在物理数组里的相对顺序
            cardsInRange = currentPoints.filter(p => link.cardIds.includes(p.id));
          } else {
            // 老数据兜底：如果没有 cardIds，只能按起止点切片
            const sIdx = currentPoints.findIndex(p => p.id === link.startId);
            const eIdx = currentPoints.findIndex(p => p.id === link.endId);
            if (sIdx !== -1) {
              const maxIdx = eIdx !== -1 ? Math.max(sIdx, eIdx) : sIdx;
              const minIdx = Math.min(sIdx, eIdx);
              cardsInRange = currentPoints.slice(minIdx, maxIdx + 1);
              // 兼容你之前存的排除项
              if (link.excludedIds) {
                cardsInRange = cardsInRange.filter(p => !link.excludedIds.includes(p.id));
              }
            }
          }

          if (cardsInRange.length > 0) {
            // 收集所有子大纲的映射关系（基于 cardIds）
            const childOutlines = outlines.filter(o => o.parentId === outline.id);
            const subOutlineMap = new Map(); // 记录 子大纲起始卡片ID -> 子大纲对象

            childOutlines.forEach(sub => {
              const sl = sub.links && sub.links[0];
              if (sl && sl.startId) {
                subOutlineMap.set(sl.startId, sub);
              }
            });

            const cardsWrap = el('div', {
              class: 'sortable-group',
              style: { paddingLeft: (depth * 10 + 16) + 'px', display: 'flex', flexDirection: 'column', gap: '2px', paddingBottom: '4px' }
            });

            // 4. 遍历精准过滤后的卡片列表
            cardsInRange.forEach(p => {
              // 检查这张卡片是不是某个子大纲的起点
              const matchedSubOutline = subOutlineMap.get(p.id);

              if (matchedSubOutline) {
                // 如果是子大纲的起点，画出子大纲头部占位
                const subIsCollapsed = collapsedOutlines.has(matchedSubOutline.id);
                cardsWrap.appendChild(el('div', {
                  style: { display: 'flex', alignItems: 'center', padding: '2px 4px', marginTop: '2px', marginBottom: '2px', fontSize: '12px', fontWeight: 'bold', color: '#B8860B', cursor: 'pointer' },
                  onClick: () => {
                    if (subIsCollapsed) collapsedOutlines.delete(matchedSubOutline.id);
                    else collapsedOutlines.add(matchedSubOutline.id);
                    renderPanel();
                  }
                }, [
                  el('span', { text: subIsCollapsed ? '▸' : '▾', style: { fontSize: '10px', marginRight: '4px', width: '12px', display: 'inline-block' } }),
                  el('span', { text: `📁 ${matchedSubOutline.text} (子)` })
                ]));

                // 注意：子大纲内部的卡片，会在最后的 buildTree 递归里自己渲染，这里跳过即可。
              } else {
                // 检查这张卡片是否已经被囊括进某个子大纲的 cardIds 里了
                // 如果被囊括了，父大纲就不画它，避免重复
                let isInsideSubOutline = false;
                for (const sub of childOutlines) {
                  const sl = sub.links && sub.links[0];
                  if (sl) {
                    if (sl.cardIds && sl.cardIds.includes(p.id)) {
                      isInsideSubOutline = true; break;
                    } else if (!sl.cardIds && sl.startId && sl.endId) {
                      // 老数据兼容：检查是否在物理区间内
                      const si = currentPoints.findIndex(cp => cp.id === sl.startId);
                      const ei = currentPoints.findIndex(cp => cp.id === sl.endId);
                      const currIdx = currentPoints.findIndex(cp => cp.id === p.id);
                      if (si !== -1 && ei !== -1 && currIdx >= Math.min(si, ei) && currIdx <= Math.max(si, ei)) {
                        isInsideSubOutline = true; break;
                      }
                    }
                  }
                }

                if (!isInsideSubOutline) {
                  // 不属于任何子大纲，作为普通卡片渲染
                  const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();
                  cardsWrap.appendChild(el('div', {
                    class: 'sortable-item',
                    'data-id': p.id,
                    draggable: 'true',
                    style: {
                      display: 'flex', alignItems: 'center', padding: '2px 4px', background: 'var(--card)',
                      border: '1px solid rgba(0,0,0,0.05)', borderRadius: '4px', cursor: 'grab', fontSize: '12px', lineHeight: '1.2'
                    }
                  }, [
                    el('span', { text: '📄', style: { marginRight: '4px', opacity: 0.6 } }),
                    el('span', { text: pText.substring(0, 20), style: { flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } })
                  ]));
                }
              }
            });

            if (cardsWrap.children.length > 0) {
              outlineContainer.appendChild(cardsWrap);
            }
          }
        }

        // 4. 递归渲染子大纲
        buildTree(outline.id, depth + 1);
      });
    };

    // 初始化调用
    buildTree('root', 0);

    if (outlineContainer.children.length === 0) {
      outlineContainer.appendChild(el('div', { text: '大纲内无卡片', style: { fontSize: '12px', color: '#999', textAlign: 'center', padding: '6px' } }));
    }
    box.appendChild(el('div', { text: '📁 大纲内的卡片（长按拖拽调整顺序）', style: { fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)', marginBottom: '4px' } }));
    box.appendChild(outlineContainer);

    // ================= 2. 渲染游离卡片（开启拖拽） =================
    const freeContainer = el('div', {
      class: 'sortable-free-container',
      style: { display: 'flex', flexDirection: 'column', gap: '2px', border: '1px solid #ccc', borderRadius: '6px', padding: '4px', background: 'var(--bg)', maxHeight: '150px', overflowY: 'auto', marginBottom: '8px' }
    });
    freeCards.forEach(p => {
      const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();
      freeContainer.appendChild(el('div', {
        class: 'sortable-item',
        'data-id': p.id,
        draggable: 'true', // 开启游离卡片拖拽
        style: {
          display: 'flex', alignItems: 'center', padding: '2px 4px', background: 'var(--card)',
          border: '1px solid rgba(0,0,0,0.05)', borderRadius: '4px', cursor: 'grab', fontSize: '12px', lineHeight: '1.2'
        }
      }, [
        el('span', { text: '📄', style: { marginRight: '4px', opacity: 0.6 } }),
        el('span', { text: pText.substring(0, 25), style: { flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } })
      ]));
    });
    if (freeCards.length === 0) freeContainer.appendChild(el('div', { text: '无游离卡片', style: { fontSize: '12px', color: '#999', textAlign: 'center', padding: '6px' } }));

    box.appendChild(el('div', { text: '📄 游离卡片（长按拖拽调整顺序）', style: { fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)', marginBottom: '4px' } }));
    box.appendChild(freeContainer);

    // ================= 3. 初始化所有拖拽逻辑 =================
    let hasDragged = false; // 只有真的拖动过才写回顺序，避免误触把大纲卡片整体挪到末尾
    const initDrag = (container) => {
      if (!container) return;
      let draggedItem = null;

      container.querySelectorAll('.sortable-item').forEach(item => {
        item.addEventListener('dragstart', (e) => {
          hasDragged = true;
          draggedItem = item;
          item.style.opacity = '0.4';
          e.dataTransfer.effectAllowed = 'move';
        });
        item.addEventListener('dragend', () => {
          item.style.opacity = '1';
          draggedItem = null;
        });
        item.addEventListener('dragover', (e) => {
          e.preventDefault();
          if (!draggedItem || draggedItem === item) return;
          if (draggedItem.parentNode !== item.parentNode) return; // 限制只能同级拖拽

          const rect = item.getBoundingClientRect();
          const isAfter = e.clientY > rect.top + rect.height / 2;
          const parent = item.parentNode;
          if (isAfter) parent.insertBefore(draggedItem, item.nextSibling);
          else parent.insertBefore(draggedItem, item);
        });
      });
    };

    initDrag(outlineContainer);
    initDrag(freeContainer);

    // ================= 4. 底部按钮 =================
    box.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '4px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', style: { flex: '1', height: '24px', fontSize: '12px', padding: '0' }, onClick: () => mask.remove() }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '保存并刷新', style: { flex: '1', height: '24px', fontSize: '12px', padding: '0' }, onClick: () => {
          const newOrderIds = [];
          // 1. 收集大纲里的卡片顺序
          outlineContainer.querySelectorAll('.sortable-item').forEach(item => {
            newOrderIds.push(item.dataset.id);
          });
          // 2. 收集游离卡片顺序
          freeContainer.querySelectorAll('.sortable-item').forEach(item => {
            newOrderIds.push(item.dataset.id);
          });

          if (!hasDragged) {
            toastSuccess('未做拖动，顺序保持不变');
            mask.remove();
            return;
          }

          // 3. 保存卡片物理顺序（补齐未渲染/折叠在大纲里的卡片，保证一张都不丢）
          (store.getPoints(folderId) || []).forEach(p => {
            if (newOrderIds.indexOf(p.id) === -1) newOrderIds.push(p.id);
          });
          store.reorderPoints(folderId, newOrderIds);

          // ================= 4. 核心补丁：重新计算大纲起止边界 =================
          const updatedOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
          let outlineChanged = false;

          updatedOutlines.forEach(outline => {
            // 拿原本大纲里的所有卡片ID
            let originalCardIds = new Set();
            (outline.links || []).forEach(l => {
              if (l.cardIds && Array.isArray(l.cardIds)) {
                l.cardIds.forEach(id => originalCardIds.add(id));
              } else {
                if (l.startId) originalCardIds.add(l.startId);
                if (l.endId) originalCardIds.add(l.endId);
              }
            });

            if (originalCardIds.size === 0) return;

            // 根据最新排序后的 newOrderIds，找出这些卡片现在的先后顺序
            const currentCardsInOrder = newOrderIds.filter(id => originalCardIds.has(id));

            if (currentCardsInOrder.length > 0) {
              // 更新起止点
              const newStartId = currentCardsInOrder[0];
              const newEndId = currentCardsInOrder[currentCardsInOrder.length - 1];

              // 提取名字备用
              const getPName = (id) => {
                const p = store.getPoint(id);
                return p ? (p.content || '').replace(/<[^>]+>/g, '').substring(0, 10) : '';
              };

              // 强制重写 links（保留 cardIds，让新起止点生效）
              outline.links = [{
                startId: newStartId,
                startName: getPName(newStartId),
                startType: 'point',
                endId: newEndId,
                endName: getPName(newEndId),
                endType: 'point',
                cardIds: currentCardsInOrder // 关键：让 cardIds 跟着新的顺序走
              }];
              outlineChanged = true;
            } else {
              // 卡片全部删除时清空大纲关联
              outline.links = [];
              outlineChanged = true;
            }
          });

          if (outlineChanged) {
            localStorage.setItem('kg_custom_outlines', JSON.stringify(updatedOutlines));
            // 触发侧边栏大纲和主界面刷新事件
            window.dispatchEvent(new Event('kg-outline-changed'));
          }

          toastSuccess('排版已保存，大纲范围已同步');
          mask.remove();
          refreshFolderView();
        }
      })
    ]));
  };

  renderPanel();
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
};

/** 从当前 URL 里取正在浏览的文件夹 ID（#/folder/xxx） */
function folderIdFromLocation() {
  try {
    const m = String(location.hash || '').match(/^#\/folder\/([^/?]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch (e) {
    return null;
  }
}

/**
 * 原地刷新文件夹页：优先用调用方显式给的 ID，其次看当前 URL，最后退到最近浏览过的文件夹。
 * 顺手把 URL 同步成该文件夹，保证「侧边栏高亮 = 页面内容 = 地址栏」三者一致。
 */
export function refreshFolderById(explicitId = null) {
  const urlId = folderIdFromLocation();
  const id = explicitId || urlId || __lastValidFolderId || null;
  if (!id) { navigate('#/'); return; }
  // 只在「地址栏不是这个文件夹」时才改写 URL，避免把 ?focusId= 之类的参数抹掉
  if (urlId !== id) {
    try { window.history.replaceState(null, '', `#/folder/${id}`); } catch (e) { }
  }
  renderFolderDetail({ params: { taskId: id }, query: {} });
}

export async function renderFolderDetail({ params, query }) {
  // 每次从非批量进入批量时重置临时折叠集合，保证大纲默认展开、卡片可勾选；
  // 批量模式内的重复渲染（勾选/折叠后刷新）保留用户刚才点开的折叠状态。
  if (ptMulti && !lastRenderPtMulti) ptOutlineCollapsed.clear();
  lastRenderPtMulti = ptMulti;

  // 本次渲染共用一份卡片池快照，避免 pointCard 逐卡 JSON.parse 整个 kg_points（O(N²) 卡顿）
  const _allPtsCache = store.getPoints() || [];
  const __renderSeq = ++__folderRenderSeq;

  // 刷新能力统一走 refreshFolderById：以「当前 URL 的文件夹」为准，
  // 不再闭包捕获渲染时的 params（否则从搜索/待复习/首页回来会刷成上一次的文件夹，表现为“跳到第一个文件夹”）
  window.renderFolderGlobal = () => refreshFolderById();
  window.__currentFolderRefresh = () => refreshFolderById();
  window.__refreshFolderById = (id) => refreshFolderById(id);

  // 1. 优先用路由传来的 ID；缺失时退回地址栏上的文件夹，避免空 ID 触发「跳回第一个文件夹」
  let folderId = (params && params.taskId) || folderIdFromLocation() || null;

  // 2. 绝对不查什么 getChapters，直接找文件夹
  let currentFolder = store.getTask(folderId);

  // 3. 找不到才回首页（优先退回最近一次浏览的文件夹，避免跳到第一个文件夹）
  if (!currentFolder || currentFolder.deletedAt) {
    let fallback = __lastValidFolderId || null;
    if (!fallback) { try { fallback = sessionStorage.getItem('kg_last_folder_id'); } catch (e) { } }
    if (fallback && fallback !== folderId) {
      const t = store.getTask(fallback);
      if (t && !t.deletedAt) { navigate(`#/folder/${fallback}`); return; }
    }
    navigate('#/');
    return;
  }

  // 加上这一行，记录当前正在浏览的合法文件夹
  __lastValidFolderId = folderId;
  try { sessionStorage.setItem('kg_last_folder_id', folderId); } catch (e) { }

  // 直接调用重绘时地址栏可能还停在上一个文件夹，同步一下，避免侧边栏高亮跟着错位
  try {
    if (folderIdFromLocation() !== folderId) {
      window.history.replaceState(null, '', `#/folder/${folderId}`);
    }
  } catch (e) { }

  // 【选择过滤】批量选择只保留本文件夹的卡片与 PDF：
  // 在别处勾选的东西绝不能跟着本站的「批量删除/移动」一起被处理。
  {
    const validPointIds = new Set((store.getPoints(folderId) || []).filter(p => p && !p.deletedAt).map(p => p.id));
    const validPdfRowIds = new Set((store.getFolderPdfs ? store.getFolderPdfs(folderId) : []).map(x => x.id));
    let dropped = 0;
    [...ptSelected].forEach(id => { if (!validPointIds.has(id)) { ptSelected.delete(id); dropped++; } });
    [...ptSelectedPdfs].forEach(id => { if (!validPdfRowIds.has(id)) { ptSelectedPdfs.delete(id); dropped++; } });
    // 侧栏勾选带进来的批量模式：过滤后一个都不剩就自动退出，免得进来是空的「批量选择」页
    if (ptMultiFromSidebar && ptSelected.size === 0 && ptSelectedPdfs.size === 0) {
      ptMulti = false;
      ptMultiFromSidebar = false;
    }
    if (dropped > 0 && typeof window.renderSidebar === 'function') {
      try { window.renderSidebar(); } catch (e) { }
    }
  }

  const view = document.getElementById('view');
  clear(view);

  const titleEl = document.getElementById('page-title');
  titleEl.textContent = ptMulti ? '批量选择' : currentFolder.name;
  // 长名字会被顶栏裁掉，挂个 title 至少能悬停看全文
  titleEl.title = ptMulti ? '' : currentFolder.name;
  document.getElementById('btn-back').classList.remove('hidden');

  // 返回上一级逻辑
  document.getElementById('btn-back').onclick = () => {
    if (ptMulti) {
      ptMulti = false;
      ptSelected.clear(); ptSelectedPdfs.clear();
      renderFolderDetail({ params, query });
    } else {
      if (currentFolder.parentId) {
        navigate(`#/folder/${currentFolder.parentId}`);   // 有父级跳父级
      } else {
        navigate('#/');                                   // 顶级文件夹回首页
      }
    }
  };

  // 主查询：按文件夹取卡片
  let points = store.getPoints(folderId) || [];

  // 章节层已废弃：卡片直接归属文件夹，无需再合并「章节里的卡片」。

  // 仍然为空时，再按 taskId/chapterId === 当前文件夹 从全局捞一次（最后一道保险）
  if (points.length === 0) {
    const collected = [];
    (store.getPoints() || []).forEach(p => {
      if (p && (p.taskId === folderId || p.chapterId === folderId)) collected.push(p);
    });
    const uniqueMap = new Map();
    collected.forEach(p => uniqueMap.set(p.id, p));
    points = Array.from(uniqueMap.values()).filter(p => !p.parentId);
  }
  points = points.filter(p => p && !p.deletedAt).sort((a, b) => (a.order || 0) - (b.order || 0));

  const subFolders = store.getTasks().filter(t => t.parentId === folderId);

  // 本文件夹挂载的 PDF（只挂文件夹，不建卡片）；提前取，批量栏也要用
  const folderPdfList = (store.getFolderPdfs ? store.getFolderPdfs(folderId) : []) || [];

  // ================= 顶部操作区 =================
  if (ptMulti) {
    // 1. 左侧的操作按钮横向滚动区
    const actionBar = el('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '6px',
        overflowX: 'auto', scrollbarWidth: 'none', flexShrink: '1',
        paddingBottom: '2px'
      }
    }, [
      // 撤销组
      el('div', { style: { display: 'flex', alignItems: 'center', marginRight: '4px', flexShrink: 0 } }, [
        globalUndoStack.length > 0 ? el('button', {
          class: 'btn btn-sm',
          style: {
            borderTopRightRadius: '0', borderBottomRightRadius: '0',
            padding: '0 6px', fontSize: '11px', minHeight: '24px', height: '24px',
            background: 'rgba(239,71,111,0.1)', color: 'var(--danger)',
            border: '1px solid rgba(239,71,111,0.2)', borderRight: 'none',
            fontWeight: '600', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center'
          },
          title: '打开撤销历史列表',
          onClick: () => {
            const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
            const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', maxHeight: '80vh', display: 'flex', flexDirection: 'column' } }, [
              el('h3', { text: '↩️ 排版历史记录', style: { marginBottom: '12px', fontSize: '16px' } }),
              el('div', { style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', paddingRight: '4px' } },
                globalUndoStack.map((snapshot, idx) => {
                  const timeStr = snapshot.time || '记录';
                  const actionName = snapshot.action || '样式';
                  return el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--bg)', borderRadius: '8px', border: '1px solid rgba(0,0,0,0.05)' } }, [
                    el('span', { text: `${idx + 1}. [${actionName}] (${timeStr})`, style: { fontSize: '13px', fontWeight: '600', color: 'var(--text)' } }),
                    el('button', {
                      class: 'btn btn-sm btn-danger', style: { padding: '4px 12px', fontSize: '12px', minHeight: '26px', whiteSpace: 'nowrap' },
                      onClick: async () => {
                        if (await confirmBox({ title: '确认回滚', message: `确定要回滚到第 ${idx + 1} 步吗？\n此操作将撤销之后的排版。`, danger: true })) {
                          snapshot.forEach(item => store.updatePoint(item.id, { content: item.oldContent, order: item.oldOrder }));
                          globalUndoStack = globalUndoStack.slice(0, idx);
                          localStorage.setItem('kg_undo_stack', JSON.stringify(globalUndoStack));
                          toastSuccess(`已回滚至第 ${idx + 1} 步`);
                          mask.remove();
                          if (typeof window.renderFolderGlobal === 'function') window.renderFolderGlobal();
                        }
                      }
                    }, [el('span', { text: '回滚至此处' })])
                  ]);
                })
              ),
              el('div', { class: 'confirm-actions', style: { marginTop: '16px' } }, [el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })])
            ]);
            mask.appendChild(box); document.body.appendChild(mask);
          }
        }, [el('span', { text: `↩️ 撤销 (${globalUndoStack.length})` })]) : null,

        // 收起/展开箭头
        el('button', {
          class: 'btn btn-sm',
          style: { padding: '0', width: '24px', height: '24px', minHeight: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px', borderTopLeftRadius: globalUndoStack.length > 0 ? '0' : '4px', borderBottomLeftRadius: globalUndoStack.length > 0 ? '0' : '4px', background: 'rgba(239,71,111,0.05)', color: 'var(--danger)', border: '1px solid rgba(239,71,111,0.2)' },
          onClick: (e) => {
            const btn = e.target.closest('button').previousElementSibling;
            if (btn) { if (btn.style.display === 'none') { btn.style.display = 'flex'; e.target.textContent = '◀'; } else { btn.style.display = 'none'; e.target.textContent = '▶'; } }
          }
        }, [el('span', { text: '◀' })])
      ]),

      // 2. 排序按钮
      el('button', { class: 'btn btn-sm btn-primary', text: '🔢 排序', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' }, onClick: () => openSortManager() }),

      // 2. PDF 批量标注（按顺序逐个打开标注页，标完自动进下一份）
      ptSelectedPdfs.size > 0 ? el('button', {
        class: 'btn btn-sm btn-primary',
        text: `🎨 批量标注 (${ptSelectedPdfs.size})`,
        style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: () => {
          const items = [...ptSelectedPdfs].map(id => store.getFolderPdf(id)).filter(Boolean);
          if (!items.length) return;
          const queue = items.map(x => ({ pdfId: x.pdfId, name: x.name || '未命名 PDF', page: x.lastPage || 1 }));
          const first = queue.shift();
          sessionStorage.setItem('kg_pdf_annotate_queue', JSON.stringify(queue));
          const back = encodeURIComponent('#/folder/' + folderId);
          ptSelectedPdfs.clear();
          ptMulti = false;
          navigate(`#/annotate/pdf_${first.pdfId}_page_${first.page}?pdfId=${first.pdfId}&page=${first.page}&returnUrl=${back}&isPdf=true&queue=1`);
        }
      }) : null,

      // 自定义大纲：卡片排版中心（大纲树拖拽排序）
      el('button', {
        class: 'btn btn-sm btn-primary',
        text: '🛠 排版',
        style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: () => {
          if (typeof window.openCardSorter === 'function') window.openCardSorter(folderId);
        }
      }),

      // 3. 合并按钮
      el('button', {
        class: 'btn btn-sm btn-primary', text: '合并', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: async () => {
          if (ptSelected.size < 2) { alert('至少选择 2 个知识点'); return; }
          const ids = [...ptSelected]; const targetId = ids[0]; const items = ids.map(id => store.getPoint(id));
          if (typeof mergeModal === 'function') {
            await mergeModal({
              title: '合并知识点', items, targetId, onConfirm: (sourceIds, dedupe, newName, sortMode, mergeMode, saveMode, customExplanation) => {
                store.mergePoints(sourceIds, targetId, dedupe, newName, sortMode, mergeMode, saveMode, customExplanation); toastSuccess('合并成功！'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query });
              }
            });
          }
        },
      }),

      // 4. 查找替换按钮（把你之前粘贴的长代码放在这里）
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🔍 查/替', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: () => {
          if (ptSelected.size === 0) return toastError('请先勾选要操作的卡片');
          const selectedPoints = [...ptSelected].map(id => store.getPoint(id)).filter(Boolean);

          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '95%', padding: '12px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: '8px' } }, [

            // 1. 头部
            el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '4px' } }, [
              el('h3', { text: '🔍 批量查/替', style: { margin: 0, fontSize: '15px', color: 'var(--text)' } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: '✖', onClick: () => mask.remove(), style: { padding: '2px 6px', fontSize: '12px' } })
            ]),

            // 2. 模式切换
            el('div', { style: { display: 'flex', gap: '4px', background: 'var(--bg)', padding: '2px', borderRadius: '6px' } }, [
              el('label', { style: { flex: '1', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', fontSize: '12px', padding: '4px', borderRadius: '4px', background: 'var(--card)', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' } }, [
                el('input', { type: 'radio', name: 'replace-mode', value: 'normal', checked: true, onChange: () => { switchTab('normal'); } }),
                '普通文本'
              ]),
              el('label', { style: { flex: '1', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', fontSize: '12px', padding: '4px', borderRadius: '4px' } }, [
                el('input', { type: 'radio', name: 'replace-mode', value: 'sequence', onChange: () => { switchTab('seq'); } }),
                '序列替换'
              ])
            ]),

            // 3. 输入框
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, [
              el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
                el('span', { text: '查找', style: { fontSize: '12px', color: 'var(--text-2)', width: '32px' } }),
                el('input', { type: 'text', id: 'batch-search-input', placeholder: '支持正则，如：\\d+\\.', style: { flex: '1', padding: '4px 8px', borderRadius: '6px', border: '1px solid #ccc', outline: 'none', fontSize: '12px' } })
              ]),
              el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
                el('span', { text: '替换', style: { fontSize: '12px', color: 'var(--text-2)', width: '32px' } }),
                el('input', { type: 'text', id: 'batch-replace-input', placeholder: '留空则删除，可用 $1 占位', style: { flex: '1', padding: '4px 8px', borderRadius: '6px', border: '1px solid #ccc', outline: 'none', fontSize: '12px' } })
              ])
            ]),

            // 4. 序列生成规则（极简折叠）
            el('div', { id: 'seq-config', style: { display: 'none', flexDirection: 'column', gap: '6px', padding: '8px', background: 'rgba(142,202,230,0.08)', borderRadius: '6px', border: '1px dashed var(--primary)' } }, [
              el('div', {
                style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', userSelect: 'none' },
                onClick: (e) => {
                  const content = document.getElementById('seq-config-content');
                  const arrow = e.currentTarget.querySelector('.arrow');
                  if (content.style.display === 'none') { content.style.display = 'flex'; arrow.textContent = '▾'; }
                  else { content.style.display = 'none'; arrow.textContent = '▸'; }
                }
              }, [
                el('div', { style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', gap: '4px' } }, [
                  el('span', { text: '⚙️ 序列生成规则' }),
                  el('span', { text: '（点击展开/收起）', style: { fontSize: '11px', fontWeight: 'normal', color: 'var(--text-2)' } })
                ]),
                el('span', { class: 'arrow', text: '▸', style: { fontSize: '12px', color: 'var(--primary-dark)' } })
              ]),
              el('div', { id: 'seq-config-content', style: { display: 'none', flexDirection: 'column', gap: '6px', paddingTop: '4px' } }, [
                el('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } }, [
                  el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer' } }, [el('input', { type: 'radio', name: 'seq-type', value: 'number' }), '数字']),
                  el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer' } }, [el('input', { type: 'radio', name: 'seq-type', value: 'chinese', checked: true }), '中文']),
                  el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer' } }, [el('input', { type: 'radio', name: 'seq-type', value: 'letter' }), '字母'])
                ]),
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
                  el('span', { text: '范围', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                  el('input', { type: 'number', id: 'batch-seq-start', value: '1', style: { width: '40px', padding: '3px', borderRadius: '4px', border: '1px solid #ccc', outline: 'none', fontSize: '12px', textAlign: 'center' } }),
                  el('span', { text: '-', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                  el('input', { type: 'number', id: 'batch-seq-end', value: '20', style: { width: '40px', padding: '3px', borderRadius: '4px', border: '1px solid #ccc', outline: 'none', fontSize: '12px', textAlign: 'center' } }),
                  el('span', { text: '指定', style: { fontSize: '12px', color: 'var(--text-2)', marginLeft: '4px' } }),
                  el('input', { type: 'text', id: 'batch-seq-specific', placeholder: '如 4,6,7', style: { width: '60px', padding: '3px 6px', borderRadius: '4px', border: '1px solid #ccc', outline: 'none', fontSize: '12px' } })
                ]),
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
                  el('span', { text: '加符号', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                  el('input', { type: 'text', id: 'batch-seq-prefix', placeholder: '前缀', style: { width: '45px', padding: '3px', borderRadius: '4px', border: '1px solid #ccc', outline: 'none', fontSize: '12px', textAlign: 'center' } }),
                  el('span', { text: '数字', style: { fontSize: '12px', color: 'var(--text-3)' } }),
                  el('input', { type: 'text', id: 'batch-seq-suffix', placeholder: '后缀', style: { width: '45px', padding: '3px', borderRadius: '4px', border: '1px solid #ccc', outline: 'none', fontSize: '12px', textAlign: 'center' } })
                ])
              ])
            ]),

            // 5. 场景一键套用（超薄卡片）
            el('div', { style: { flexShrink: '0', display: 'flex', flexDirection: 'column', gap: '4px' } }, [
              el('div', { style: { fontSize: '12px', fontWeight: '600', color: 'var(--text)' }, text: '💡 常用场景一键套用' }),
              el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '160px', overflowY: 'auto', paddingRight: '2px' } }, [

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: '彻底删除所有混合序号', style: { fontSize: '12px', fontWeight: '600', color: 'var(--danger)' } }),
                    el('span', { text: '查找：^[\\d\\u4e00-\\u9fa5A-Za-z①-⑳]+[\\.\\、\\s]*', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => applyScenario('^[\\d\\u4e00-\\u9fa5A-Za-z①-⑳]+[\\.\\、\\s]*', '') })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: '删除纯数字序号', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary-dark)' } }),
                    el('span', { text: '查找：^\\d+\\.\\s*', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => applyScenario('^\\d+\\.\\s*', '') })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: '1. 变 一、 (序列转中文)', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary)' } }),
                    el('span', { text: '查找：^\\d+\\.', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => { applyScenario('^\\d+\\.', ''); switchTab('seq'); } })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: '1. 变 A. (数字转字母)', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary)' } }),
                    el('span', { text: '查找：^\\d+\\.', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => { applyScenario('^\\d+\\.', ''); switchTab('seq'); document.querySelector('input[name="seq-type"][value="letter"]').checked = true; } })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: 'A. 变 1. (字母转数字)', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary)' } }),
                    el('span', { text: '查找：^[A-Z]+\\.', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => { applyScenario('^[A-Z]+\\.', ''); switchTab('seq'); document.querySelector('input[name="seq-type"][value="number"]').checked = true; } })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: 'A. 变 一、 (字母转中文)', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary)' } }),
                    el('span', { text: '查找：^[A-Z]+\\.', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => { applyScenario('^[A-Z]+\\.', ''); switchTab('seq'); document.querySelector('input[name="seq-type"][value="chinese"]').checked = true; } })
                ]),

                el('div', { style: { background: 'var(--bg)', padding: '6px 8px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
                  el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
                    el('span', { text: '(1) 变 1. (去括号)', style: { fontSize: '12px', fontWeight: '600', color: 'var(--primary)' } }),
                    el('span', { text: '查找：^\\((\\d+)\\)', style: { fontSize: '10px', color: 'var(--text-2)' } })
                  ]),
                  el('button', { class: 'btn btn-sm btn-ghost', text: '📋 套用', style: { padding: '0 4px', height: '18px', fontSize: '11px' }, onClick: () => applyScenario('^\\((\\d+)\\)', '$1') })
                ])

              ])
            ]),

            // 6. 预览区
            el('div', {
              id: 'batch-preview-box',
              style: { padding: '8px', background: 'var(--bg)', borderRadius: '6px', fontSize: '12px', color: 'var(--text-2)', border: '1px dashed rgba(0,0,0,0.1)', flex: '1', overflowY: 'auto', minHeight: '60px' }
            }, '实时预览效果...'),

            // 7. 底部按钮
            el('div', { class: 'confirm-actions', style: { justifyContent: 'flex-end', marginTop: '4px', paddingTop: '8px', borderTop: '1px solid rgba(0,0,0,0.05)' } }, [
              el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove(), style: { padding: '4px 12px', minHeight: '28px', fontSize: '13px' } }),
              el('button', {
                class: 'btn btn-primary', text: '确认替换', style: { padding: '4px 12px', minHeight: '28px', fontSize: '13px' },
                onClick: async () => {
                  let keyword = document.getElementById('batch-search-input').value;
                  const replacement = document.getElementById('batch-replace-input').value;
                  const isSeqMode = document.querySelector('input[name="replace-mode"]:checked').value === 'sequence';

                  if (!keyword) return toastError('请输入查找内容');
                  // 清洗正则输入：去掉 /.../ 包裹、末尾多余反斜杠/竖线/空格、修正重复反斜杠
                  if (keyword.startsWith('/') && keyword.lastIndexOf('/') > 0) {
                    keyword = keyword.slice(1, keyword.lastIndexOf('/'));
                  }
                  keyword = keyword.replace(/[\\\|\s]+$/, '');
                  keyword = keyword.replace(/\\\\/g, '\\');
                  if (!await confirmBox({ title: '确认替换', message: `确定要执行批量替换吗？`, confirmText: '替换' })) return;

                  const snapshot = selectedPoints.map(p => ({ id: p.id, oldContent: p.content, oldOrder: p.order }));
                  snapshot.action = '查找替换';
                  snapshot.time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                  globalUndoStack.push(snapshot);
                  if (globalUndoStack.length > 20) globalUndoStack.shift();
                  saveUndoStack();

                  let count = 0;
                  if (isSeqMode) {
                    const seqType = document.querySelector('input[name="seq-type"]:checked').value;
                    const startNum = Number(document.getElementById('batch-seq-start').value) || 1;
                    const endNum = Number(document.getElementById('batch-seq-end').value) || 20;
                    const specificStr = document.getElementById('batch-seq-specific').value;
                    const prefix = document.getElementById('batch-seq-prefix').value;
                    const suffix = document.getElementById('batch-seq-suffix').value;

                    const specificIdx = specificStr ? specificStr.split(/[,，、\s]+/).map(n => parseInt(n)).filter(n => !isNaN(n)) : [];

                    let currentNum = startNum;
                    let globalMatchIndex = 1;

                    const cnNums = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

                    // 清洗正则：不管有没有斜杠、空格，统统清掉
                    let cleanKeyword = keyword.trim();
                    if (cleanKeyword.startsWith('/') && cleanKeyword.lastIndexOf('/') > 0) {
                      cleanKeyword = cleanKeyword.slice(1, cleanKeyword.lastIndexOf('/'));
                    }
                    cleanKeyword = cleanKeyword.replace(/[\\\|\s]+$/, ''); // 清理末尾垃圾

                    let regex;
                    try {
                      regex = new RegExp(cleanKeyword, 'gi');
                    } catch (e) {
                      return toastError('正则表达式有误，请检查是否有特殊符号未转义');
                    }

                    selectedPoints.forEach(p => {
                      if (p.content) {
                        regex.lastIndex = 0;
                        const newContent = p.content.replace(regex, () => {
                          let shouldReplace = false;

                          if (specificIdx.length > 0) {
                            shouldReplace = specificIdx.includes(globalMatchIndex);
                          } else {
                            shouldReplace = currentNum >= startNum && currentNum <= endNum;
                          }

                          globalMatchIndex++; // 匹配序号递增

                          if (shouldReplace) {
                            let res = '';
                            if (seqType === 'number') res = String(currentNum);
                            else if (seqType === 'chinese') res = cnNums[currentNum] || String(currentNum);
                            else if (seqType === 'letter') res = String.fromCharCode(64 + currentNum);

                            // 完美拼接前后缀
                            const finalStr = prefix + res + suffix;
                            currentNum++;
                            return finalStr;
                          } else {
                            let originalStr = '';
                            if (seqType === 'number') originalStr = String(currentNum);
                            else if (seqType === 'chinese') originalStr = cnNums[currentNum] || String(currentNum);
                            else if (seqType === 'letter') originalStr = String.fromCharCode(64 + currentNum);
                            currentNum++;
                            return originalStr;
                          }
                        });
                        if (newContent !== p.content) { store.updatePoint(p.id, { content: newContent }); count++; }
                      }
                    });
                  } else {
                    let replaceRegex;
                    try {
                      replaceRegex = new RegExp(keyword, 'gi');
                    } catch (errRegex) {
                      return toastError('正则表达式有误，请检查是否有特殊符号未转义：' + errRegex.message);
                    }
                    selectedPoints.forEach(p => {
                      replaceRegex.lastIndex = 0;
                      let newContent = (p.content || '').replace(replaceRegex, replacement);
                      if (newContent !== p.content) { store.updatePoint(p.id, { content: newContent }); count++; }
                    });
                  }
                  toastSuccess(`已成功替换 ${count} 张卡片的内容`);
                  mask.remove(); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query });
                }
              })
            ])
          ]);

          // 辅助方法
          const switchTab = (type) => {
            if (type === 'normal') {
              box.querySelectorAll('input[name="replace-mode"]')[0].checked = true;
              document.getElementById('seq-config').style.display = 'none';
            } else {
              box.querySelectorAll('input[name="replace-mode"]')[1].checked = true;
              document.getElementById('seq-config').style.display = 'flex';
            }
            updatePreview();
          };

          const applyScenario = (search, replace) => {
            document.getElementById('batch-search-input').value = search;
            document.getElementById('batch-replace-input').value = replace;
            updatePreview();
            toastSuccess('已套用');
          };

          // 完整的预览更新逻辑
          const updatePreview = () => {
            const keyword = document.getElementById('batch-search-input').value;
            const replacement = document.getElementById('batch-replace-input').value;
            const previewBox = document.getElementById('batch-preview-box');
            const isSeqMode = document.querySelector('input[name="replace-mode"]:checked').value === 'sequence';

            if (!keyword) { previewBox.innerHTML = '输入查找词以预览...'; return; }

            let regex;
            try {
              // 防御性清理正则输入
              let cleanKeyword = keyword.trim();
              if (cleanKeyword.startsWith('/') && cleanKeyword.lastIndexOf('/') > 0) {
                cleanKeyword = cleanKeyword.slice(1, cleanKeyword.lastIndexOf('/'));
              }
              cleanKeyword = cleanKeyword.replace(/[\\\|\s]+$/, ''); // 清理末尾垃圾
              regex = new RegExp(cleanKeyword, 'gi');
            } catch (e) {
              previewBox.innerHTML = `<span style="color:var(--danger)">❌ 正则语法错误：${e.message}</span>`;
              return;
            }

            let previewHtml = '';
            let matchCount = 0;

            if (isSeqMode) {
              // 序列模式预览
              const seqType = document.querySelector('input[name="seq-type"]:checked').value;
              let currentNum = Number(document.getElementById('batch-seq-start').value) || 1;
              const prefix = document.getElementById('batch-seq-prefix').value || '';
              const suffix = document.getElementById('batch-seq-suffix').value || '';
              const cnNums = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

              selectedPoints.forEach(p => {
                regex.lastIndex = 0;
                if (regex.test(p.content)) {
                  regex.lastIndex = 0;
                  const newStr = p.content.replace(regex, () => {
                    let res = '';
                    if (seqType === 'number') res = String(currentNum);
                    else if (seqType === 'chinese') res = cnNums[currentNum] || String(currentNum);
                    else if (seqType === 'letter') res = String.fromCharCode(64 + currentNum);
                    currentNum++;
                    return `<span style="background:var(--primary); color:#fff; padding:0 2px; border-radius:2px">${prefix + res + suffix}</span>`;
                  });
                  if (previewHtml.length < 500) previewHtml += `<div style="margin-bottom:4px; font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">• ${newStr}</div>`;
                  matchCount++;
                }
              });
            } else {
              // 普通替换预览
              selectedPoints.forEach(p => {
                regex.lastIndex = 0;
                if (regex.test(p.content)) {
                  regex.lastIndex = 0;
                  const newStr = p.content.replace(regex, `<span style="background:var(--danger); color:#fff; padding:0 2px; border-radius:2px">${replacement || '删'}</span>`);
                  if (previewHtml.length < 500) previewHtml += `<div style="margin-bottom:4px; font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">• ${newStr}</div>`;
                  matchCount++;
                }
              });
            }

            if (matchCount === 0) {
              previewBox.innerHTML = '<span style="color:var(--danger); font-size:12px;">没有匹配到内容，请检查正则语法或关键词</span>';
            } else {
              previewBox.innerHTML = `<div style="font-weight:600; margin-bottom:4px; font-size:12px; color:var(--primary-dark)">✨ 找到 ${matchCount} 张卡片，效果预览：</div><div style="max-height:80px; overflow-y:auto;">${previewHtml}</div>`;
            }
          };

          // 绑定所有相关输入事件，确保实时触发
          box.querySelectorAll('input[name="replace-mode"]').forEach(r => r.addEventListener('change', updatePreview));
          box.querySelector('#batch-search-input').addEventListener('input', updatePreview);
          box.querySelector('#batch-replace-input').addEventListener('input', updatePreview);
          box.querySelectorAll('input[name="seq-type"]').forEach(r => r.addEventListener('change', updatePreview));

          // 绑定序列配置中的输入框和下拉，保证调参时预览也能变
          ['batch-seq-start', 'batch-seq-end', 'batch-seq-prefix', 'batch-seq-suffix'].forEach(id => {
            const input = document.getElementById(id);
            if (input) input.addEventListener('input', updatePreview);
          });

          mask.appendChild(box);
          document.body.appendChild(mask);

          // 延迟聚焦
          setTimeout(() => document.getElementById('batch-search-input').focus(), 100);
        }
      }),
      // 5. 其他按钮
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📋 复制', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: () => { if (ptSelected.size === 0) return toastError('请先勾选卡片'); const pts = [...ptSelected].map(id => store.getPoint(id)).filter(Boolean); localStorage.setItem('kg_clipboard_points', JSON.stringify(pts)); toastSuccess(`已复制 ${pts.length} 张卡片`); }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📥 粘贴', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: async () => {
          const raw = localStorage.getItem('kg_clipboard_points');
          if (!raw) return toastError('剪贴板为空');
          showPasteOptionsModal(
            async (targetChapterId, targetTaskId, targetName, finalItems) => {
              if (!targetTaskId) return toastError('请选择目标文件夹');
              if (!finalItems || finalItems.length === 0) return toastError('没有可粘贴的卡片');
              if (typeof store.createPoint !== 'function') return toastError('当前数据层未提供新建卡片能力，粘贴已取消');
              finalItems.forEach(p => {
                store.createPoint({
                  chapterId: targetChapterId,
                  taskId: targetTaskId,
                  content: p.content,
                  explanation: p.explanation,
                  difficulty: p.difficulty,
                  imageIds: p.imageIds
                });
              });
              toastSuccess('粘贴成功');
              ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear();
              if (targetTaskId !== folderId) navigate(`#/folder/${targetTaskId}`);
              else renderFolderDetail({ params, query });
            },
            folderId, folderId, '粘贴'
          );
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🚚 移动', style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
        onClick: () => {
          if (ptSelected.size === 0) return toastError('请先勾选要移动的卡片');
          window.ptSelected = ptSelected; // 暴露给弹窗使用
          showPasteOptionsModal(
            async (targetChapterId, targetTaskId, targetName, finalItems) => {
              if (!targetTaskId) return toastError('请选择目标文件夹');
              if (targetTaskId === folderId) return toastSuccess('它们已经在当前文件夹了');
              finalItems.forEach(p => {
                store.updatePoint(p.id, {
                  taskId: targetTaskId,
                  chapterId: targetChapterId,
                  content: p.content
                });
              });
              toastSuccess('移动成功');
              ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear();
              renderFolderDetail({ params, query });
              const kgSb = window.renderSidebar || window.renderSidebarGlobal;
              if (typeof kgSb === 'function') kgSb();
            },
            folderId, folderId, '移动'
          );
        }
      }),
      // 纯小箭头下拉菜单（支持展开/收起切换）
      el('div', { style: { position: 'relative', flexShrink: 0 } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '▼', id: 'batch-more-arrow',
          style: { padding: '0 6px', fontSize: '10px', minHeight: '24px', height: '24px', whiteSpace: 'nowrap', color: 'var(--primary-dark)' },
          onClick: (e) => {
            e.stopPropagation();
            const arrow = e.target.closest('button');
            const existing = document.getElementById('batch-more-menu');

            // 如果已经打开，点击就关闭
            if (existing) {
              existing.remove();
              arrow.textContent = '▼';
              return;
            }

            // 如果没打开，就打开，并变箭头
            arrow.textContent = '▲';
            const rect = arrow.getBoundingClientRect();
            const menu = el('div', {
              id: 'batch-more-menu',
              style: {
                position: 'fixed', top: (rect.bottom + 4) + 'px', right: (window.innerWidth - rect.right) + 'px',
                background: 'var(--card)', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '8px',
                boxShadow: '0 4px 12px rgba(0,0,0,0.15)', padding: '6px', zIndex: 99999,
                display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '120px'
              }
            }, [
              el('button', { class: 'btn btn-sm btn-ghost', text: '✅ 记得', style: { justifyContent: 'flex-start', padding: '6px 12px', fontSize: '13px' }, onClick: () => { store.batchRatePoints([...ptSelected], 'remember'); toastSuccess('已标记'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); menu.remove(); arrow.textContent = '▼'; } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: '🤔 模糊', style: { justifyContent: 'flex-start', padding: '6px 12px', fontSize: '13px' }, onClick: () => { store.batchRatePoints([...ptSelected], 'vague'); toastSuccess('已标记'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); menu.remove(); arrow.textContent = '▼'; } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: '❌ 忘了', style: { justifyContent: 'flex-start', padding: '6px 12px', fontSize: '13px' }, onClick: () => { store.batchRatePoints([...ptSelected], 'forgot'); toastSuccess('已标记'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); menu.remove(); arrow.textContent = '▼'; } }),
              el('div', { style: { height: '1px', background: 'rgba(0,0,0,0.05)', margin: '4px 0' } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: '📊 设置难度', style: { justifyContent: 'flex-start', padding: '6px 12px', fontSize: '13px' }, onClick: () => { const d = prompt('输入难记度 1-10', '5'); if (d && Number(d) >= 1 && Number(d) <= 10) { store.batchUpdatePoints([...ptSelected], { difficulty: Number(d) }); toastSuccess('已更新难度'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); } menu.remove(); arrow.textContent = '▼'; } }),
              el('button', { class: 'btn btn-sm btn-ghost', text: '📅 今天复习', style: { justifyContent: 'flex-start', padding: '6px 12px', fontSize: '13px' }, onClick: () => { store.batchUpdatePoints([...ptSelected], { nextReviewAt: new Date().toISOString() }); toastSuccess('已设为今天复习'); ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); menu.remove(); arrow.textContent = '▼'; } })
            ]);

            document.body.appendChild(menu);

            // 点击页面其他区域，关闭菜单并恢复箭头
            setTimeout(() => {
              document.addEventListener('pointerdown', function close(e) {
                if (!menu.contains(e.target) && !e.target.closest('button')) {
                  menu.remove();
                  arrow.textContent = '▼';
                  document.removeEventListener('pointerdown', close);
                }
              });
            }, 10);
          }
        })
      ]),

      // 删除：卡片 + PDF 合并成一个按钮，都进回收站
      (() => {
        const delCards = ptSelected.size;
        const delPdfs = ptSelectedPdfs.size;
        const delTotal = delCards + delPdfs;
        const delParts = [];
        if (delCards) delParts.push(`${delCards} 张卡片`);
        if (delPdfs) delParts.push(`${delPdfs} 份 PDF`);
        return el('button', {
          class: 'btn btn-sm btn-danger',
          text: delTotal ? `🗑 删除 (${delTotal})` : '删除',
          title: delTotal ? `将删除：${delParts.join(' + ')}（都会进回收站）` : '没有选中任何内容',
          style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap', opacity: delTotal ? '1' : '0.5' },
          onClick: async () => {
            // 实时取一次，避免按钮渲染后选择又发生变化
            const cards = ptSelected.size;
            const pdfs = ptSelectedPdfs.size;
            if (cards + pdfs === 0) return;
            const parts = [];
            if (cards) parts.push(`${cards} 张卡片`);
            if (pdfs) parts.push(`${pdfs} 份 PDF`);
            const ok = await confirmBox({
              title: '批量删除',
              message: `确定删除选中的 ${parts.join(' + ')} 吗？\n\n都会移到回收站，30 天内可还原；只有回收站里再彻底删除时才会清掉文件本体。`,
              danger: true,
              confirmText: '删除'
            });
            if (!ok) return;
            if (cards) store.batchDeletePoints([...ptSelected]);
            if (pdfs) [...ptSelectedPdfs].forEach(id => store.deleteFolderPdf(id));
            toastSuccess(`已删除 ${parts.join(' · ')}，可在回收站恢复`);
            ptMulti = false;
            ptSelected.clear();
            ptSelectedPdfs.clear();
            renderFolderDetail({ params, query });
            if (typeof window.renderSidebar === 'function') window.renderSidebar();
          }
        });
      })()
    ]);

    // 2. 最终组装在一行（极低高度，微灰色背景）
    view.appendChild(el('div', {
      style: {
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        margin: '-8px -16px 0 -16px',
        padding: '6px 16px', // 稍微加一点上下 padding，显得不那么挤
        background: 'var(--card)', // 改成完全不透明的卡片背景色（不管是深色模式还是浅色模式都适配）
        borderRadius: '0px',
        borderBottom: '1px solid rgba(0,0,0,0.08)', // 底线稍微加深一点
        flexWrap: 'nowrap',
        minHeight: '40px',
        position: 'sticky',
        top: '-8px',
        zIndex: '100', // 提高层级，防止被卡片盖住
        width: 'calc(100% + 32px)',
        boxSizing: 'border-box',
        boxShadow: '0 4px 8px rgba(0,0,0,0.05)' // 加个极淡的阴影，增强悬浮的隔离感
      }
    }, [
      // 左侧：已选数量 + 操作按钮
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: '0' } }, [
        el('span', {
          text: ptSelectedPdfs.size > 0 ? `已选 ${ptSelected.size} 卡 · ${ptSelectedPdfs.size} PDF` : `已选 ${ptSelected.size} 项`,
          style: {
            fontWeight: '600',
            color: 'var(--primary-dark)',
            whiteSpace: 'nowrap',
            flexShrink: '0',
            fontSize: '13px',
            lineHeight: '1', // 加上行高，强制对齐
            paddingTop: '2px' // 微调视觉高度，让它和旁边的按钮完全平齐
          }
        }),
        actionBar
      ]),

      // 右侧：取消按钮
      el('div', { style: { display: 'flex', gap: '6px', flexShrink: '0' } }, [
        // 全选按钮
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: ((points.length > 0 && ptSelected.size === points.length) && ptSelectedPdfs.size === folderPdfList.length) ? '全不选' : '全选',
          style: { padding: '0 8px', fontSize: '12px', minHeight: '24px', height: '24px', flexShrink: 0, whiteSpace: 'nowrap' },
          onClick: () => {
            const allCards = points.length > 0 && ptSelected.size === points.length;
            const allPdfs = ptSelectedPdfs.size === folderPdfList.length;
            if (allCards && allPdfs) {
              ptSelected.clear(); ptSelectedPdfs.clear();
            } else {
              points.forEach(p => ptSelected.add(p.id));
              folderPdfList.forEach(f => ptSelectedPdfs.add(f.id));
            }
            renderFolderDetail({ params, query });
          }
        }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { height: '24px', minHeight: '24px', fontSize: '12px', padding: '0 8px' }, onClick: () => { ptMulti = false; ptSelected.clear(); ptSelectedPdfs.clear(); renderFolderDetail({ params, query }); } })
      ])

    ]));

  } else {
    view.appendChild(el('div', {
      style: {
        display: 'flex',
        justifyContent: 'flex-end',
        gap: '6px',

        // 右侧也拉满
        margin: '-8px -16px 0 -16px', // 保持不变
        padding: '4px 16px',          // 保持不变

        position: 'sticky',
        top: '-8px',
        zIndex: '50',
        background: 'var(--bg)',
        boxShadow: '0 4px 6px -6px rgba(0,0,0,0.1)',
        minHeight: '32px',
        alignItems: 'center',
        width: 'calc(100% + 32px)',   // 强行计算宽度，冲破父容器的包裹
        boxSizing: 'border-box'
      }
    }, [
      el('button', {
        class: 'btn btn-ghost', text: '🔍 搜索',
        style: { height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '10.5px', borderRadius: '6px' },
        title: '在当前文件夹内搜索',
        onClick: () => openFolderSearch(folderId, currentFolder.name),
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '🎯 开始复习',
        style: { height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '10.5px', borderRadius: '6px' }, // 与下方「全选」同为紧凑小按钮，仅略大一点
        onClick: () => {
          if (points.length === 0) return toastError('当前文件夹没有卡片，无法复习');
          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', textAlign: 'center' } }, [
            el('h3', { text: '选择复习模式', style: { marginBottom: '16px' } }),
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } }, [
              el('button', { class: 'btn btn-primary', text: '🖥️ 沉浸式模式 (全屏大字)', onClick: () => { mask.remove(); if (typeof startReviewMode === 'function') startReviewMode(points, folderId); } }),
              el('button', { class: 'btn btn-ghost', text: '📋 专注列表模式 (在原列表操作)', onClick: () => { mask.remove(); if (typeof startFocusListMode === 'function') startFocusListMode(points, folderId); } }),
              el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
            ])
          ]);
          mask.appendChild(box);
          document.body.appendChild(mask);
        }
      }),
      el('button', {
        class: 'btn btn-ghost', // 移除了 btn-sm 防止被全局样式强制压扁
        text: '📁 文件夹排序',
        style: { height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '10.5px', borderRadius: '6px' },
        onClick: () => {
          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', width: '90%', padding: '16px' } });
          const close = () => mask.remove();

          const doSort = (type) => {
            let sortedFolders = [...subFolders];
            if (type === 'manual') {
              // 保持原状
            } else if (type === 'size_desc') {
              sortedFolders.sort((x, y) => folderWeight(y) - folderWeight(x));
            } else if (type === 'size_asc') {
              sortedFolders.sort((x, y) => folderWeight(x) - folderWeight(y));
            } else if (type === 'count_desc') {
              sortedFolders.sort((x, y) => folderCardCount(y) - folderCardCount(x));
            } else if (type === 'count_asc') {
              sortedFolders.sort((x, y) => folderCardCount(x) - folderCardCount(y));
            } else if (type === 'name_asc') {
              sortedFolders.sort((x, y) => (x.name || '').localeCompare(y.name || '', 'zh-CN'));
            } else if (type === 'name_desc') {
              sortedFolders.sort((x, y) => (y.name || '').localeCompare(x.name || '', 'zh-CN'));
            } else if (type === 'createdAt_asc') {
              sortedFolders.sort((x, y) => new Date(x.createdAt || 0) - new Date(y.createdAt || 0));
            } else if (type === 'createdAt_desc') {
              sortedFolders.sort((x, y) => new Date(y.createdAt || 0) - new Date(x.createdAt || 0));
            } else if (type === 'updatedAt_asc') {
              sortedFolders.sort((x, y) => new Date(x.updatedAt || x.createdAt || 0) - new Date(y.updatedAt || y.createdAt || 0));
            } else if (type === 'updatedAt_desc') {
              sortedFolders.sort((x, y) => new Date(y.updatedAt || y.createdAt || 0) - new Date(x.updatedAt || x.createdAt || 0));
            }

            const orderedIds = sortedFolders.map(f => f.id);
            try {
              if (typeof store.reorderTasks === 'function') {
                store.reorderTasks(orderedIds);
              } else {
                sortedFolders.forEach((f, index) => store.updateTask(f.id, { order: index }));
              }
            } catch (err) {
              sortedFolders.forEach((f, index) => store.updateTask(f.id, { order: index }));
            }

            toastSuccess('文件夹排序已应用');
            close();
            setTimeout(() => renderFolderDetail({ params, query }), 100);
          };

          box.appendChild(el('h3', { text: '📁 文件夹排序', style: { marginTop: 0, marginBottom: '12px', fontSize: '15px', textAlign: 'center', color: 'var(--text-1)' } }));

          const options = [
            { id: 'manual', text: '✋ 手动排序 (保持原状)', desc: '保留原有的手动顺序' },
            { id: 'size_desc', text: '📦 大小 (大 → 小)', desc: '字数最多的文件夹排前面' },
            { id: 'size_asc', text: '📦 大小 (小 → 大)', desc: '字数最少的文件夹排前面' },
            { id: 'count_desc', text: '🔢 数量 (多 → 少)', desc: '卡片数量最多的文件夹排前面' },
            { id: 'count_asc', text: '🔢 数量 (少 → 多)', desc: '卡片数量最少的文件夹排前面' },
            { id: 'name_asc', text: '🔤 名称 (拼音 A-Z)', desc: '拼音升序' },
            { id: 'name_desc', text: '🔤 名称 (拼音 Z-A)', desc: '拼音降序' },
            { id: 'createdAt_asc', text: '⏱️ 创建 (最旧优先)', desc: '老文件夹排前面' },
            { id: 'createdAt_desc', text: '⏱️ 创建 (最新优先)', desc: '新文件夹排前面' },
            { id: 'updatedAt_asc', text: '✏️ 修改 (最早优先)', desc: '最久没动过的排前面' },
            { id: 'updatedAt_desc', text: '✏️ 修改 (最近修改)', desc: '刚刚动过的排前面' }
          ];

          // 修改了 maxHeight、gap，让整体更紧凑
          const scrollWrap = el('div', { style: { maxHeight: '320px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: '2px' } });

          options.forEach(opt => {
            scrollWrap.appendChild(el('button', {
              class: 'btn btn-ghost',
              style: {
                width: '100%',
                // 文字绝对居中，靠左对齐
                justifyContent: 'center',
                alignItems: 'flex-start',
                flexDirection: 'column',

                padding: '6px 12px',
                border: '1px solid rgba(0,0,0,0.06)',
                height: 'auto !important',
                minHeight: '44px',
                lineHeight: '1.4',
                boxSizing: 'border-box',
                borderRadius: '8px',
                background: 'var(--bg-card)'
              },
              onClick: () => doSort(opt.id)
            }, [
              // 让标题和副标题自带一点行距
              el('div', { text: opt.text, style: { fontSize: '14px', fontWeight: '600', color: 'var(--text-1)', marginBottom: '2px' } }),
              el('div', { text: opt.desc, style: { fontSize: '11px', color: 'var(--text-2)' } })
            ]));
          });

          box.appendChild(scrollWrap);
          box.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { width: '100%', marginTop: '12px', height: '32px', fontSize: '13px' }, onClick: close }));
          mask.appendChild(box);
          mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
          document.body.appendChild(mask);
        }
      }),

      // 批量按钮
      el('button', {
        class: 'btn btn-sm btn-ghost',
        text: '☑ 批量',
        style: { height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '10.5px', borderRadius: '6px' },
        onClick: () => { ptMulti = true; ptMultiFromSidebar = false; renderFolderDetail({ params, query }); }
      }),
    ]));
  }

  // ================= 渲染子文件夹（直接一键递归） =================
  if (subFolders.length > 0) {
    // 把 marginBottom 从 20px 压到 0px，彻底干掉缝隙
    const folderList = el('div', { style: { marginBottom: '0px' } });
    // 我们只遍历当前文件夹的直接子级，更深的层级由 taskCard 里的递归自动处理
    subFolders.forEach(sub => {
      folderList.appendChild(taskCard(sub, folderId));
    });
    view.appendChild(folderList);
  }

  // ================= 渲染本文件夹的 PDF（只挂文件夹，不建卡片） =================
  if (folderPdfList.length > 0) {
    const pdfCollapseKey = 'kg_pdf_section_collapsed_' + folderId;
    let pdfCollapsed = false;
    try { pdfCollapsed = localStorage.getItem(pdfCollapseKey) === '1'; } catch (e) { }

    const pdfListWrap = el('div', {
      style: { display: pdfCollapsed ? 'none' : 'flex', flexDirection: 'column', gap: '0' }
    });

    const pdfCaret = el('span', {
      text: pdfCollapsed ? '▸' : '▾',
      style: { fontSize: '9px', color: 'var(--text-2)', width: '10px', display: 'inline-block', flexShrink: '0' }
    });

    const pdfBox = el('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '0', marginBottom: '0', marginTop: '0' }
    }, [
      el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '3px',
          fontSize: '10px', fontWeight: 'bold', color: 'var(--text-2)',
          padding: '0 4px', lineHeight: '16px', height: '16px',
          cursor: 'pointer', userSelect: 'none'
        },
        title: '点击展开 / 收起 PDF 列表',
        onClick: () => {
          const willCollapse = pdfListWrap.style.display !== 'none';
          pdfListWrap.style.display = willCollapse ? 'none' : 'flex';
          pdfCaret.textContent = willCollapse ? '▸' : '▾';
          try { localStorage.setItem(pdfCollapseKey, willCollapse ? '1' : '0'); } catch (e) { }
        }
      }, [
        pdfCaret,
        el('span', { text: `PDF（${folderPdfList.length}）`, style: { flex: '1', minWidth: '0' } }),
        // PDF 全选 / 全不选（与卡片共用同一套批量模式）
        el('span', {
          text: '全选', title: '选中全部 PDF',
          style: { fontSize: '10px', fontWeight: '500', color: 'var(--primary)', padding: '0 3px', flexShrink: '0' },
          onClick: (e) => {
            e.stopPropagation();
            folderPdfList.forEach(x => ptSelectedPdfs.add(x.id));
            ptMulti = true; ptMultiFromSidebar = false;
            renderFolderDetail({ params, query });
          }
        }),
        el('span', {
          text: '全不选', title: '取消全部 PDF 的选中',
          style: { fontSize: '10px', fontWeight: '500', color: 'var(--text-2)', padding: '0 3px', flexShrink: '0' },
          onClick: (e) => {
            e.stopPropagation();
            folderPdfList.forEach(x => ptSelectedPdfs.delete(x.id));
            if (ptSelected.size === 0 && ptSelectedPdfs.size === 0) { ptMulti = false; ptMultiFromSidebar = false; }
            renderFolderDetail({ params, query });
          }
        })
      ]),
      pdfListWrap
    ]);

    folderPdfList.forEach(pdf => {
      const openReader = () => navigate(`#/pdf-viewer/${pdf.pdfId}?folderId=${folderId}&returnUrl=${encodeURIComponent('#/folder/' + folderId)}`);
      const openAnnotate = () => navigate(`#/annotate/pdf_${pdf.pdfId}_page_1?pdfId=${pdf.pdfId}&page=1&returnUrl=${encodeURIComponent('#/folder/' + folderId)}&isPdf=true`);
      const refresh = () => {
        try { renderFolderDetail({ params, query }); } catch (e) { }
        // 侧边栏也列 PDF，改名/移动/移出后要同步刷新
        try { if (typeof window.renderSidebar === 'function') window.renderSidebar(); } catch (e) { }
      };

      if (!window.__expandedPdfActions) window.__expandedPdfActions = new Set();
      const expanded = window.__expandedPdfActions.has(pdf.id);
      const tags = Array.isArray(pdf.statusTags) ? pdf.statusTags : [];

      // 🏷️ 状态标签（与文件夹完全一致：同一个标签管理器，存档到 folderPdf 记录）
      const tagBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '🏷️',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: '状态标签',
        onClick: (e) => {
          e.stopPropagation();
          showStatusTagManager(
            { id: pdf.id, name: pdf.name || '未命名 PDF', statusTags: pdf.statusTags || [] },
            { onSave: (tags) => { store.updateFolderPdf(pdf.id, { statusTags: tags }); refresh(); } }
          );
        }
      });

      // ✏️ 重命名（同时改 pdfs 表里的名字，阅读器标题才会跟着变）
      const renameBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '✏️',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: '重命名',
        onClick: async (e) => {
          e.stopPropagation();
          const name = prompt('重命名 PDF：', pdf.name || '');
          if (!name || !name.trim() || name.trim() === pdf.name) return;
          const newName = name.trim();
          store.updateFolderPdf(pdf.id, { name: newName });
          try {
            const { dbGet, dbPut } = await import('../db.js');
            const rec = await dbGet('pdfs', pdf.pdfId);
            if (rec) await dbPut('pdfs', { ...rec, name: newName });
          } catch (err) { }
          toastSuccess('已重命名');
          refresh();
        }
      });

      // 🚚 移动（与文件夹完全一致：同一个文件夹树选择器）
      const moveBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '🚚',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: '移动到文件夹',
        onClick: (e) => {
          e.stopPropagation();
          if (typeof window.__showFolderPicker !== 'function') return toastError('选择器未就绪，请刷新页面');
          window.__showFolderPicker('move', (targetFolderId) => {
            if (!targetFolderId) return toastError('PDF 必须挂在某个文件夹下');
            if (targetFolderId === folderId) return toastError('已经在这个文件夹里了');
            store.updateFolderPdf(pdf.id, { folderId: targetFolderId });
            toastSuccess('已移动');
            refresh();
            try { if (typeof window.renderSidebar === 'function') window.renderSidebar(); } catch (err) { }
          });
        }
      });

      // ➕ 向本文件夹导入 PDF
      const addFileBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '➕',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: '导入 PDF',
        onClick: (e) => {
          e.stopPropagation();
          if (typeof window.__openFolderFileImport === 'function') window.__openFolderFileImport(folderId);
          else toastError('导入入口未就绪，请刷新页面');
        }
      });

      // ℹ️ PDF 详情（图标与文件夹卡片的「详情」保持一致）
      const infoBtn = el('button', {
        class: 'btn btn-sm btn-ghost',
        innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" style="pointer-events:none"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`,
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: 'PDF 详情',
        onClick: async (e) => {
          e.stopPropagation();
          let sizeStr = '—';
          try {
            const { dbGet } = await import('../db.js');
            const rec = await dbGet('pdfs', pdf.pdfId);
            if (rec && rec.blob && typeof rec.blob.size === 'number') sizeStr = (rec.blob.size / 1024 / 1024).toFixed(2) + ' MB';
          } catch (err) { }
          const infoRow = (label, val) => el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px', padding: '3px 0' } }, [
            el('span', { text: label, style: { color: 'var(--text-2)', flexShrink: '0' } }),
            el('span', { text: String(val == null ? '—' : val), style: { fontWeight: '600', textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis' } })
          ]);
          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 }, onClick: (ev) => { if (ev.target === mask) mask.remove(); } });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', padding: '16px' }, onPointerdown: ev => ev.stopPropagation() }, [
            el('h3', { text: '📄 PDF 详情', style: { margin: '0 0 12px', fontSize: '15px' } }),
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } }, [
              infoRow('名称', pdf.name || '未命名 PDF'),
              infoRow('页数', `${pdf.pages || '?'} 页`),
              infoRow('上次页码', pdf.lastPage ? `第 ${pdf.lastPage} 页` : '—'),
              infoRow('文件大小', sizeStr),
              infoRow('创建时间', pdf.createdAt ? new Date(pdf.createdAt).toLocaleString() : '—'),
              infoRow('更新时间', pdf.updatedAt ? new Date(pdf.updatedAt).toLocaleString() : '—'),
            ]),
            el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '14px' } }, [
              el('button', { class: 'btn btn-sm btn-primary', text: '知道了', onClick: () => mask.remove() })
            ])
          ]);
          mask.appendChild(box);
          document.body.appendChild(mask);
        }
      });

      // 📄 复制到（与文件夹一致：同一个文件夹树选择器，只复制挂载记录、文件体共用）
      const copyBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '📄',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
        title: '复制到其他文件夹',
        onClick: (e) => {
          e.stopPropagation();
          if (typeof window.__showFolderPicker !== 'function') return toastError('选择器未就绪，请刷新页面');
          window.__showFolderPicker('copy', (targetFolderId) => {
            if (!targetFolderId) return toastError('请选择一个文件夹');
            if (targetFolderId === folderId) return toastError('已经在这个文件夹里了');
            store.addFolderPdf({ pdfId: pdf.pdfId, folderId: targetFolderId, name: pdf.name, pages: pdf.pages });
            toastSuccess('已复制到目标文件夹');
            try { if (typeof window.renderSidebar === 'function') window.renderSidebar(); } catch (err) { }
          });
        }
      });

      // 🗑 删除本文件夹的 PDF（进回收站，30 天内可恢复）
      const delBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '🗑',
        style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--danger)' },
        title: '删除 PDF（移到回收站，30 天内可恢复）',
        onClick: async (e) => {
          e.stopPropagation();
          const ok = await confirmBox({ title: '删除 PDF', message: `确定删除「${pdf.name}」吗？\n\n会移到回收站，30 天内可还原；只有回收站里再彻底删除时才会清掉文件本体。`, confirmText: '删除', danger: true });
          if (!ok) return;
          store.deleteFolderPdf(pdf.id);
          ptSelectedPdfs.delete(pdf.id);
          toastSuccess('已删除，可在回收站恢复');
          renderFolderDetail({ params, query });
          if (typeof window.renderSidebar === 'function') window.renderSidebar();
        }
      });

      const isPdfSelected = ptMulti && ptSelectedPdfs.has(pdf.id);
      const togglePdfSelect = () => {
        if (ptSelectedPdfs.has(pdf.id)) ptSelectedPdfs.delete(pdf.id);
        else ptSelectedPdfs.add(pdf.id);
        renderFolderDetail({ params, query });
      };

      pdfListWrap.appendChild(el('div', {
        class: 'card' + (isPdfSelected ? ' selected' : ''),
        style: {
          display: 'flex', flexDirection: 'column', gap: '0px', cursor: 'pointer',
          marginBottom: '0px', padding: '2px 8px',
          background: isPdfSelected ? 'rgba(142,202,230,0.12)' : 'rgba(142,202,230,0.02)',
          border: isPdfSelected ? '2px solid var(--primary)' : '1px solid rgba(142,202,230,0.1)',
          borderTop: '2px solid #7BC96F',
          borderRadius: '6px',
          boxSizing: 'border-box'
        },
        onClick: () => {
          if (ptMulti) { togglePdfSelect(); return; }
          openReader();
        }
      }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flex: '1', minWidth: '0', overflow: 'hidden' } }, [
            ptMulti ? el('div', { style: { display: 'flex', alignItems: 'center', flexShrink: '0' }, onClick: (e) => e.stopPropagation() }, [
              el('input', { type: 'checkbox', checked: isPdfSelected, style: { marginRight: '6px' }, onChange: () => togglePdfSelect() })
            ]) : null,
            ...tags.map(tag => el('span', {
              style: {
                color: tag.color || '#8D99AE', fontSize: '11px', padding: '0 4px', borderRadius: '4px',
                background: 'transparent', border: `1px solid ${tag.borderColor !== undefined ? tag.borderColor : (tag.color || '#8D99AE')}`,
                flexShrink: '0', lineHeight: 1.2, fontWeight: '500'
              },
              text: tag.text || ''
            })),
            el('span', {
              text: pdf.name || '未命名 PDF',
              style: { fontWeight: '600', fontSize: '14px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
            })
          ]),

          el('div', { class: 'card-actions', style: { display: 'flex', gap: '4px', alignItems: 'center' } }, [
            el('span', { style: { fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap' } }, `${pdf.pages || '?'} 页${pdf.lastPage ? ` · 第 ${pdf.lastPage} 页` : ''}`),

            (!ptMulti && expanded) ? el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginRight: '6px', animation: 'fadeIn 0.15s ease' } }, [
              tagBtn, addFileBtn, infoBtn, copyBtn, moveBtn, renameBtn,
              el('button', {
                class: 'btn btn-sm btn-ghost', text: '📖',
                style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
                title: '阅读',
                onClick: (e) => { e.stopPropagation(); openReader(); }
              }),
              el('button', {
                class: 'btn btn-sm btn-ghost', text: '🎨',
                style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
                title: '标注',
                onClick: (e) => { e.stopPropagation(); openAnnotate(); }
              }),
              delBtn
            ]) : null,

            !ptMulti ? el('button', {
              class: 'btn btn-sm btn-ghost',
              style: { width: '24px', minWidth: '24px', height: '24px', minHeight: '24px', padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-2)', fontSize: '14px', flexShrink: '0' },
              text: expanded ? '‹' : '⋮',
              title: expanded ? '收起操作' : '展开操作',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (expanded) window.__expandedPdfActions.delete(pdf.id);
                else window.__expandedPdfActions.add(pdf.id);
                refresh();
              }
            }) : null
          ])
        ])
      ]));
    });

    view.appendChild(pdfBox);
  }

  // ================= 渲染卡片 =================
  if (points.length === 0 && subFolders.length === 0) {
    view.appendChild(el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', text: '📂' }),
      el('div', { text: '文件夹空空如也' }),
      el('div', { text: '点击右下角 + 新建文件夹或卡片', style: { fontSize: '13px', marginTop: '8px' } })
    ]));
  } else if (points.length > 0) {
    // ===== 卡片分组头：📝 卡片（n） + 全选 / 全不选（收起状态按文件夹记忆） =====
    const cardFoldKey = 'kg_card_section_collapsed_' + folderId;
    let cardCollapsed = false;
    try { cardCollapsed = localStorage.getItem(cardFoldKey) === '1'; } catch (e) { }

    const cardCaret = el('span', {
      text: cardCollapsed ? '▸' : '▾',
      style: { fontSize: '9px', color: 'var(--text-2)', width: '10px', display: 'inline-block', flexShrink: '0' }
    });

    const cardListWrap = el('div', { style: { display: cardCollapsed ? 'none' : 'block' } });

    const cardHead = el('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '3px',
        fontSize: '10px', fontWeight: 'bold', color: 'var(--text-2)',
        padding: '0 4px', lineHeight: '16px', height: '16px',
        cursor: 'pointer', userSelect: 'none'
      },
      title: '点击展开 / 收起卡片列表',
      onClick: () => {
        const willCollapse = cardListWrap.style.display !== 'none';
        cardListWrap.style.display = willCollapse ? 'none' : 'block';
        cardCaret.textContent = willCollapse ? '▸' : '▾';
        try { localStorage.setItem(cardFoldKey, willCollapse ? '1' : '0'); } catch (e) { }
      }
    }, [
      cardCaret,
      el('span', { text: `卡片（${points.length}）`, style: { flex: '1', minWidth: '0' } }),
      el('span', {
        text: '全选', title: '选中本文件夹全部卡片',
        style: { fontSize: '10px', fontWeight: '500', color: 'var(--primary)', padding: '0 3px', flexShrink: '0' },
        onClick: (e) => {
          e.stopPropagation();
          points.forEach(p => ptSelected.add(p.id));
          ptMulti = true; ptMultiFromSidebar = false;
          renderFolderDetail({ params, query });
        }
      }),
      el('span', {
        text: '全不选', title: '取消本文件夹卡片的选中',
        style: { fontSize: '10px', fontWeight: '500', color: 'var(--text-2)', padding: '0 3px', flexShrink: '0' },
        onClick: (e) => {
          e.stopPropagation();
          points.forEach(p => ptSelected.delete(p.id));
          if (ptSelected.size === 0 && ptSelectedPdfs.size === 0) { ptMulti = false; ptMultiFromSidebar = false; }
          renderFolderDetail({ params, query });
        }
      })
    ]);

    view.appendChild(cardHead);
    view.appendChild(cardListWrap);

    const list = el('div', {
      id: 'point-list',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '0',
        marginTop: '0px', // 消灭卡片顶部的留白
        paddingTop: '0px',
        borderTop: '1px solid rgba(142,202,230,0.3)' // (可选) 如果怕太紧凑分不清，可以加根极细的线
      }
    });
    // 大纲变更后实时重画「当前 URL 所在的文件夹」。
    // 监听器全局只绑定一次，绝不能闭包捕获首次进入时的 params——
    // 否则从别的文件夹删卡/改大纲时，它会用旧 params 把页面重绘回最早那个文件夹（表现为删完跳到别的章）。
    if (!window.__kgOutlineListenerBound) {
      window.__kgOutlineListenerBound = true;
      window.addEventListener('kg-outline-changed', () => {
        try {
          const curId = folderIdFromLocation() || __lastValidFolderId || null;
          if (curId) renderFolderDetail({ params: { taskId: curId }, query: {} });
        } catch (e) { }
      });
    }

    // ================= 大纲收纳盒逻辑开始 =================
    let customOutlines = [];

    try {
      const rawOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');

      // 获取当前所有未删除的卡片 ID
      const validPointIds = new Set((store.getPoints() || []).map(p => p.id));
      const allOutlineIds = new Set(rawOutlines.map(o => o.id));

      // 过滤掉所有失效、孤儿或“幽灵”大纲
      const validOutlines = rawOutlines.filter(n => {
        if (!n.text) return false;

        // 如果它的 parentId 不为空，但父大纲已经不存在了，直接判定为孤儿并废弃！
        if (n.parentId && !allOutlineIds.has(n.parentId)) {
          console.warn('自动清理残留的孤儿大纲:', n.text);
          return false;
        }

        // 空大纲（刚「+ 同级 / + 子级」建好、还没添加起讫点）必须保留：
        // 以前这里会把 links 为空的叶子节点当"幽灵大纲"删掉并写回 localStorage，
        // 导致新建的大纲一刷新视图就消失，用户根本没机会点「+ 添加起讫点」。
        if (!n.links || n.links.length === 0) {
          return true;
        }
        return n.links.some(link => {
          if (link.startType === 'point' && link.startId && validPointIds.has(link.startId)) return true;
          if (link.endType === 'point' && link.endId && validPointIds.has(link.endId)) return true;
          if (link.startType === 'folder' || link.endType === 'folder') return true;
          return false;
        });
      });

      // 只读检测卡片归属，绝不在此改写 taskId。
      // 原逻辑会把"全局大纲里、但不属于当前文件夹"的卡片强行改成当前文件夹，
      // 导致跨文件夹浏览/点批量时卡片归属被反复改写、删文件夹时连带误删。
      // 卡片归属只允许由用户显式的"移动卡片"操作改变，渲染过程严禁写盘。
      // 这里仅统计孤儿卡片用于日志提示，不执行任何 updatePoint。
      const allPointsCache = store.getPoints() || [];
      const allPointIdSet = new Set(allPointsCache.map(x => x && x.id));
      let orphanCount = 0;
      validOutlines.forEach(n => {
        if (n.links) {
          n.links.forEach(link => {
            [link.startId, link.endId].forEach(pid => {
              // 只统计"卡片引用失效"（卡片不存在），不做任何归属改写
              if (pid && !allPointIdSet.has(pid)) orphanCount++;
            });
          });
        }
      });
      if (orphanCount > 0) {
        console.log(`ℹ️ 检测到 ${orphanCount} 处失效的大纲卡片引用（仅提示，未改动任何卡片归属）`);
      }

      // 如果发现删除了卡片或孤儿大纲，立刻更新本地存储
      if (validOutlines.length !== rawOutlines.length) {
        localStorage.setItem('kg_custom_outlines', JSON.stringify(validOutlines));
        // 顺便通知侧边栏刷新一下
        if (typeof window.renderSidebar === 'function') window.renderSidebar();
      }

      // 终极物理去重锁
      const seenSignatures = new Set();
      const cleanOutlines = [];

      validOutlines.filter(n => n.showOnList).forEach(n => {
        const pid = n.parentId || n.parentOutlineId || 'root';
        const sig = `${pid}_${n.text}`;

        if (seenSignatures.has(sig)) {
          console.warn('已拦截并移除幽灵大纲:', n.text);
          return;
        }
        seenSignatures.add(sig);
        cleanOutlines.push(n);
      });

      customOutlines = cleanOutlines;

    } catch (e) {
      console.error('清洗大纲数据失败', e);
    }

    // 只保留"属于当前文件夹"的大纲：其 links 至少引用了当前文件夹内的一张卡片。
    // 否则其他文件夹的大纲会全部串到当前文件夹里（这是全局存储 + 全局抓卡片导致的错乱）。
    // 保留父子链：先判定命中，再带上其祖先/子孙，避免大纲树被拦腰截断。
    try {
      const folderCardIds = new Set(points.map(p => p.id));
      // 收集当前文件夹及其所有子孙文件夹的 ID（用于 folder 类型链接的归属判断）
      const folderTreeIds = new Set([folderId]);
      (function collectSub(id, guard) {
        if (guard > 50) return;
        store.getTasks().forEach(t => {
          if (t.parentId === id && !folderTreeIds.has(t.id)) { folderTreeIds.add(t.id); collectSub(t.id, guard + 1); }
        });
      })(folderId, 0);
      const outlineLinkHits = (o) => {
        if (!o.links || o.links.length === 0) return false;
        return o.links.some(l => {
          if (l.cardIds && Array.isArray(l.cardIds)) {
            return l.cardIds.some(id => folderCardIds.has(id));
          }
          if (l.startType === 'point' && l.startId && folderCardIds.has(l.startId)) return true;
          if (l.endType === 'point' && l.endId && folderCardIds.has(l.endId)) return true;
          if (l.startType === 'folder' && l.startId && folderTreeIds.has(l.startId)) return true;
          if (l.endType === 'folder' && l.endId && folderTreeIds.has(l.endId)) return true;
          return false;
        });
      };
      // 先标记直接命中的大纲
      const hitIds = new Set();
      customOutlines.forEach(o => { if (outlineLinkHits(o)) hitIds.add(o.id); });
      // 命中大纲的所有祖先也保留（否则子大纲会因父级缺失变成孤儿）
      const byId = new Map(customOutlines.map(o => [o.id, o]));
      const keepIds = new Set(hitIds);
      hitIds.forEach(id => {
        let cur = byId.get(id);
        let guard = 0;
        while (cur && guard++ < 200) {
          const pid = cur.parentId || cur.parentOutlineId;
          if (!pid) break;
          keepIds.add(pid);
          cur = byId.get(pid);
        }
      });
      // 命中大纲的所有子孙也保留（所属的默认卡片可能为空的子级由后续渲染逻辑折叠）
      const childMap2 = {};
      customOutlines.forEach(o => {
        const pid = o.parentId || o.parentOutlineId;
        (childMap2[pid] = childMap2[pid] || []).push(o);
      });
      const addDesc = (id) => {
        (childMap2[id] || []).forEach(c => {
          if (!keepIds.has(c.id)) { keepIds.add(c.id); addDesc(c.id); }
        });
      };
      Array.from(hitIds).forEach(addDesc);

      const beforeLen = customOutlines.length;
      customOutlines = customOutlines.filter(o => keepIds.has(o.id));
      if (customOutlines.length !== beforeLen) {
        console.log(`ℹ️ 已按当前文件夹过滤大纲：${beforeLen} → ${customOutlines.length}（剔除 ${beforeLen - customOutlines.length} 条属于其他文件夹的大纲）`);
      }
    } catch (e) {
      console.error('按文件夹过滤大纲失败', e);
    }

    // 预声明清洗过程需要的集合
    const groupedCardIds = new Set();
    const outlineMeta = {};
    // 卡片索引：大纲匹配/统计时直接查表，避免反复 store.getPoints 全表扫描 + find
    const pointsById = new Map(points.map(p => [p.id, p]));
    const ptsByContent = new Map();
    points.forEach(p => { if (p.content && !ptsByContent.has(p.content)) ptsByContent.set(p.content, p); });
    const outlinesById = new Map(customOutlines.map(o => [o.id, o]));

    // 在遍历完大纲，收集好所有被收编的卡片后，同步到全局供卡片操作按钮使用
    window.__kgGroupedCardIds = groupedCardIds;

    // 1. 先建立父子关系图（方便快速查找子孙）
    const pidOf = o => o.parentOutlineId || o.parentId || null;
    const childMap = {};
    customOutlines.forEach(o => {
      const pid = pidOf(o);
      if (!childMap[pid]) childMap[pid] = [];
      childMap[pid].push(o);
    });

    // 2. 递归获取某个大纲所有的子孙大纲 ID
    const getDescendants = (id) => {
      let res = [];
      if (childMap[id]) {
        childMap[id].forEach(c => {
          res.push(c.id);
          res = res.concat(getDescendants(c.id));
        });
      }
      return res;
    };

    // 3. 计算每个大纲真正拥有的卡片
    customOutlines.forEach(outline => {
      const startIds = [];
      const endIds = [];

      // 收集当前大纲所有 links 的起止点和 cardIds
      const allCardIdsInLinks = new Set();
      (outline.links || []).forEach(link => {
        if (link.startType === 'point' && link.startId) startIds.push(link.startId);
        if (link.endType === 'point' && link.endId) endIds.push(link.endId);
        if (link.cardIds && Array.isArray(link.cardIds)) {
          link.cardIds.forEach(id => allCardIdsInLinks.add(id));
        }
      });

      const matchedCards = [];

      // 如果有 cardIds，直接按 ID 精准抓取——但只在「当前文件夹的卡片」里抓。
      // 绝不能用全局卡片池：否则别的文件夹的大纲会把本文件夹之外的卡片拉进来，
      // 导致"其他文件夹的大纲串到当前文件夹"。归属修复后卡片不会再被改到别的文件夹，
      // 这里按当前文件夹抓是安全的，也让每个大纲只属于它卡片所在的文件夹。
      if (allCardIdsInLinks.size > 0) {
        points.forEach(p => {
          if (allCardIdsInLinks.has(p.id)) matchedCards.push(p);
        });
      }
      // 老数据兜底，按起止点切
      else if (startIds.length > 0 && endIds.length > 0) {
        const startIndex = points.findIndex(p => p.id === startIds[0]);
        const endIndex = points.findIndex(p => p.id === endIds[0]);

        // 如果两端卡片都在，正常按区间切
        if (startIndex !== -1 && endIndex !== -1) {
          const minIndex = Math.min(startIndex, endIndex);
          const maxIndex = Math.max(startIndex, endIndex);
          const rangeCards = points.slice(minIndex, maxIndex + 1);

          // 剔除被直接子级/子孙大纲抢走的卡片
          const occupiedByDescendants = new Set();
          const descendants = getDescendants(outline.id);

          descendants.forEach(descId => {
            const descNode = outlinesById.get(descId);
            if (descNode && descNode.links) {
              descNode.links.forEach(link => {
                if (link.cardIds && link.cardIds.length > 0) {
                  link.cardIds.forEach(id => occupiedByDescendants.add(id));
                } else if (link.startType === 'point' && link.startId && link.endType === 'point' && link.endId) {
                  const dStart = points.findIndex(p => p.id === link.startId);
                  const dEnd = points.findIndex(p => p.id === link.endId);
                  if (dStart !== -1 && dEnd !== -1) {
                    points.slice(Math.min(dStart, dEnd), Math.max(dStart, dEnd) + 1).forEach(p => occupiedByDescendants.add(p.id));
                  }
                } else {
                  if (link.startType === 'point' && link.startId) occupiedByDescendants.add(link.startId);
                  if (link.endType === 'point' && link.endId) occupiedByDescendants.add(link.endId);
                }
              });
            }
          });

          rangeCards.forEach(c => {
            if (!occupiedByDescendants.has(c.id)) {
              matchedCards.push(c);
            }
          });
        }
        // 如果索引断裂（卡片被挤飞了），强行用 ID 把卡片拽回来！
        else {
          const startCard = points.find(p => p.id === startIds[0]);
          const endCard = points.find(p => p.id === endIds[0]);

          if (startCard) matchedCards.push(startCard);
          if (endCard && endCard.id !== startCard?.id) matchedCards.push(endCard);
        }
      } else if (startIds.length > 0 && endIds.length === 0) {
        const p = points.find(x => x.id === startIds[0]);
        if (p) matchedCards.push(p);
      } else if (endIds.length > 0 && startIds.length === 0) {
        const p = points.find(x => x.id === endIds[0]);
        if (p) matchedCards.push(p);
      }

      // 如果算出来还是空的，把链接里关联的所有点全捞出来
      if (matchedCards.length === 0) {
        const allLinkedIds = new Set([...startIds, ...endIds]);
        points.forEach(p => {
          if (allLinkedIds.has(p.id)) matchedCards.push(p);
        });
      }

      // 先存进 meta
      outlineMeta[outline.id] = { outline, matchedCards };
    });

    // 4. 构建大纲树
    const outlineChildMap = {};
    customOutlines.forEach(o => {
      const pid = pidOf(o);
      (outlineChildMap[pid] = outlineChildMap[pid] || []).push(o);
    });

    // 遍历所有大纲，把匹配到的卡片强行加入黑名单
    customOutlines.forEach(o => {
      const meta = outlineMeta[o.id];
      if (meta && meta.matchedCards) {
        meta.matchedCards.forEach(c => groupedCardIds.add(c.id));
      }
    });

    // 核心防重容器：只记录 ID，不要记录名字！
    const renderedOutlines = new Set();

    // 卡片 DOM 分帧构建：先按顺序放轻量占位，等主线程空闲时逐帧替换成真实卡片
    const cardJobs = [];
    const enqueueCard = (container, point, outlineMode) => {
      const ph = document.createElement('div');
      // 占位样式走 CSS 类，避免给几千个占位逐个解析内联样式
      ph.className = 'point-card-placeholder' + (outlineMode ? ' in-outline' : '');
      container.appendChild(ph);
      cardJobs.push({ ph, point, outlineMode });
    };

    function buildOutlineBox(outline, depth) {
      if (renderedOutlines.has(outline.id)) return null;
      const meta = outlineMeta[outline.id];
      if (!meta) return null;

      renderedOutlines.add(outline.id);

      // 1. 找子大纲（基于正确的 parentId）
      const childOutlines = customOutlines.filter(o => (o.parentId || o.parentOutlineId) === outline.id);

      // 2. 收集子大纲包含的卡片ID，父大纲将跳过它们
      const childCardIds = new Set();
      childOutlines.forEach(o => {
        (o.links || []).forEach(l => {
          if (l.cardIds && Array.isArray(l.cardIds)) {
            l.cardIds.forEach(id => childCardIds.add(id));
          } else {
            const p = ptsByContent.get(o.text);
            if (p) childCardIds.add(p.id);

            if (l.startType === 'point' && l.startId) childCardIds.add(l.startId);
            if (l.endType === 'point' && l.endId) childCardIds.add(l.endId);
          }
        });
      });

      // 3. 递归渲染子大纲 DOM，并记录子大纲对应的 order 值，用于精准插入
      const kids = [];
      const kidOrderMap = new Map(); // order 值 -> 子大纲 DOM

      childOutlines.forEach(childOutline => {
        // 在渲染之前，先检查子大纲里的卡片是不是全被删了
        let validSubCards = [];
        const validSubSeen = new Set();
        const pushSubCard = (p) => {
          if (p && !validSubSeen.has(p.id)) { validSubSeen.add(p.id); validSubCards.push(p); }
        };

        (childOutline.links || []).forEach(l => {
          if (l.cardIds && Array.isArray(l.cardIds)) {
            l.cardIds.forEach(id => pushSubCard(pointsById.get(id)));
          } else {
            pushSubCard(ptsByContent.get(childOutline.text));
            if (l.startType === 'point' && l.startId) pushSubCard(pointsById.get(l.startId));
            if (l.endType === 'point' && l.endId) pushSubCard(pointsById.get(l.endId));
          }
        });

        // 如果这个子大纲管辖的卡片一张都不剩了（被删光了）
        if (validSubCards.length === 0) {
          // 归到父大纲：不渲染这个子大纲，且无需做任何添加。父大纲会自动接管它剩下的卡片。
          return;
        }

        // 边界顺延：根据现有卡片的顺序，重新确定起点和终点
        validSubCards.sort((a, b) => (a.order || 0) - (b.order || 0));
        const newStartCard = validSubCards[0];
        const newEndCard = validSubCards[validSubCards.length - 1];

        // 生成子大纲 DOM
        const kidDom = buildOutlineBox(childOutline, depth + 1);
        if (kidDom) {
          kids.push(kidDom);
          // 将子大纲的 order 锚定到最新的起点卡片上
          kidOrderMap.set(newStartCard.order || 0, { dom: kidDom, id: newStartCard.id });
        }
      });

      // 4. 父大纲自己的卡片（过滤掉子大纲包揽的）
      const parentCards = meta.matchedCards.filter(c => !childCardIds.has(c.id));

      if (parentCards.length === 0 && kids.length === 0) return null;

      // 批量模式用临时折叠集合（进入时默认全展开），普通模式仍用 localStorage 持久化
      const boxCollapsed = ptMulti
        ? ptOutlineCollapsed.has(outline.id)
        : localStorage.getItem('kg_outline_collapsed_' + outline.id) === 'true';
      const shell = el('div', { id: `outline-box-${outline.id}`, style: { position: 'relative', width: '100%', boxSizing: 'border-box' } });

      const outlineBox = el('div', {
        id: `outline-inner-${outline.id}`,
        style: { borderLeft: '3px solid rgba(255, 209, 102, 0.8)', borderBottom: '1px solid rgba(255, 209, 102, 0.3)', borderRadius: '0', margin: '0', padding: '0', background: 'transparent', overflow: 'hidden', width: '100%', boxSizing: 'border-box' }
      });
      shell.appendChild(outlineBox);

      // 递归计算当前大纲包含的全部卡片（含所有子大纲的卡片）
      const getTotalCardCount = (currentOutline) => {
        let count = 0;
        // 获取当前大纲真正匹配到的卡片（不包含子大纲剔除的）
        const currentMeta = outlineMeta[currentOutline.id];
        if (currentMeta && currentMeta.matchedCards) {
          // 但要注意，currentMeta 里其实包含了子大纲的卡片，我们要去重统计
        }

        // 更稳妥的做法：直接收集当前大纲和所有子孙大纲的 cardIds 汇总去重
        const allIds = new Set();
        const collectIds = (o) => {
          (o.links || []).forEach(l => {
            if (l.cardIds && Array.isArray(l.cardIds)) {
              l.cardIds.forEach(id => allIds.add(id));
            } else {
              if (l.startType === 'point' && l.startId) allIds.add(l.startId);
              if (l.endType === 'point' && l.endId) allIds.add(l.endId);
            }
          });
          // 递归子大纲
          customOutlines.filter(child => (child.parentId || child.parentOutlineId) === o.id).forEach(collectIds);
        };
        collectIds(currentOutline);
        return allIds.size;
      };

      // 批量模式：本大纲（含子大纲）内实际渲染的卡片 ID，供「全选/全不选」只作用于本组
      const outlineCardIds = new Set();
      const collectOutlineCards = (o) => {
        const m = outlineMeta[o.id];
        if (m && m.matchedCards) m.matchedCards.forEach(c => outlineCardIds.add(c.id));
        customOutlines.filter(child => (child.parentId || child.parentOutlineId) === o.id).forEach(collectOutlineCards);
      };
      collectOutlineCards(outline);
      const outlineAllSelected = outlineCardIds.size > 0 && [...outlineCardIds].every(id => ptSelected.has(id));

      // 表头
      outlineBox.appendChild(el('div', {
        style: { display: 'flex', alignItems: 'center', padding: '2px 8px', paddingLeft: (3 + depth * 3) + 'px', background: 'rgba(255, 209, 102, 0.15)', cursor: 'pointer', fontWeight: 'bold', color: '#B8860B', fontSize: '12px', justifyContent: 'space-between', boxSizing: 'border-box', width: '100%' },
        onClick: () => {
          if (ptMulti) {
            // 批量模式只改临时状态，点表头即可收起/展开，卡片勾选不受影响
            if (ptOutlineCollapsed.has(outline.id)) ptOutlineCollapsed.delete(outline.id);
            else ptOutlineCollapsed.add(outline.id);
          } else {
            const nowCollapsed = localStorage.getItem('kg_outline_collapsed_' + outline.id) !== 'true';
            localStorage.setItem('kg_outline_collapsed_' + outline.id, nowCollapsed);
            window.dispatchEvent(new Event('kg-outline-changed'));
            if (typeof window.renderSidebar === 'function') window.renderSidebar();
          }
          renderFolderDetail({ params, query });
        }
      }, [
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
          el('span', { text: boxCollapsed ? '▸' : '▾', style: { fontSize: '10px', color: '#B8860B' } }),
          el('span', { text: outline.text })
        ]),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px' } }, [
          ptMulti ? el('button', {
            class: 'btn btn-sm btn-ghost',
            text: outlineAllSelected ? '全不选' : '全选',
            title: outlineAllSelected ? '取消本大纲内所有卡片的选中（含子大纲）' : '选中本大纲内所有卡片（含子大纲）',
            style: { height: '18px', minHeight: '18px', padding: '0 6px', fontSize: '10px', borderRadius: '6px', lineHeight: '1' },
            onClick: (e) => {
              e.stopPropagation(); // 不要触发表头的收起/展开
              outlineCardIds.forEach(id => { if (outlineAllSelected) ptSelected.delete(id); else ptSelected.add(id); });
              renderFolderDetail({ params, query });
            }
          }) : null,
          el('span', {
            text: `包含 ${getTotalCardCount(outline)} 张卡片`, // 这里换成了递归统计
            style: { fontSize: '10px', background: 'rgba(255, 255, 255, 0.6)', color: '#B8860B', padding: '0px 5px', borderRadius: '10px', fontWeight: 'normal' }
          })
        ])
      ]));

      if (!boxCollapsed) {
        const cardsContainer = el('div', {
          class: 'outline-cards-container',
          'data-outline-id': outline.id,
          style: { display: 'flex', flexDirection: 'column', gap: '0', width: '100%' }
        });

        // 获取所有渲染的节点（父级卡片 + 子大纲），并按 order 混合排序
        const renderItems = [];

        // 放入父级普通卡片
        parentCards.forEach(p => {
          renderItems.push({ type: 'card', order: p.order || 0, data: p });
        });

        // 放入子大纲
        kidOrderMap.forEach((kid, order) => {
          renderItems.push({ type: 'kid', order: order, data: kid.dom });
        });

        // 按照 order 升序排序，这就是最终混合渲染的顺序
        renderItems.sort((a, b) => a.order - b.order);

        // 依次渲染（只放占位，真实卡片由下方分帧统一补齐，避免一次同步建几千个卡片 DOM）
        renderItems.forEach(item => {
          if (item.type === 'kid') {
            cardsContainer.appendChild(item.data);
          } else {
            enqueueCard(cardsContainer, item.data, true);
          }
        });

        outlineBox.appendChild(cardsContainer);
      } else if (kids.length > 0) {
        outlineBox.appendChild(el('div', { text: `${kids.length} 个子级（已折叠）`, style: { padding: '2px 6px', fontSize: '10px', color: '#B8860B' } }));
      }

      return shell;
    }

    // 1. 准备混合渲染队列
    const topLevelItems = [];

    // 2. 找出所有“不应该在任何其他大纲内部被渲染”的大纲
    // 也就是：拥有 parentId，但父级不存在了（孤儿），或者根本没有任何 parentId 的大纲（顶级）
    const allOutlineIds = new Set(customOutlines.map(o => o.id));

    // 渲染大纲收纳盒（批量模式也显示大纲；此时已强制展开，卡片仍可勾选）
    customOutlines.forEach(o => {
      const pId = o.parentId || o.parentOutlineId;
      // 如果它没有父级，或者它的父级是个幽灵（不存在了），那它就是我们要渲染的最外层大纲
      if (!pId || !allOutlineIds.has(pId)) {
        // 生成它的 DOM
        const box = buildOutlineBox(o, 0);
        if (box) {
          // 计算这个大纲的最小 order
          let minOrder = Infinity;
          (o.links || []).forEach(l => {
            let ids = [];
            if (l.cardIds) ids = l.cardIds;
            else { if (l.startId) ids.push(l.startId); if (l.endId) ids.push(l.endId); }
            ids.forEach(id => {
              const p = pointsById.get(id);
              if (p && p.order < minOrder) minOrder = p.order;
            });
          });

          if (minOrder === Infinity) minOrder = 99999;
          topLevelItems.push({ type: 'outline', order: minOrder, dom: box });
        }
      }
    });

    // 3. 收集剩余没有进入任何大纲的普通卡片（游离卡片）
    points.forEach(p => {
      // 被大纲收编的卡片由大纲盒渲染，平铺时跳过以免重复；大纲在批量模式下强制展开，卡片仍能勾选
      if (groupedCardIds && groupedCardIds.has(p.id)) return;
      topLevelItems.push({ type: 'card', order: p.order || 0, data: p });
    });

    // 4. 按 order 物理混合排序
    topLevelItems.sort((a, b) => a.order - b.order);

    // 5. 依次放入列表：普通卡片先占位，大纲盒结构已建好；真实卡片分帧填充
    topLevelItems.forEach(item => {
      if (item.type === 'outline') {
        list.appendChild(item.dom);
      } else {
        enqueueCard(list, item.data, false);
      }
    });

    cardListWrap.appendChild(list);

    // 逐帧把占位替换为真实卡片：先同步渲染约 12ms 的首屏，剩余 setTimeout(0) 分批补齐。
    // 卡片多时页面能立刻显示出顶栏和第一批卡片，不再白屏干等全部 DOM 建完。
    {
      let idx = 0;
      const stale = () => __renderSeq !== __folderRenderSeq || !list.isConnected;
      while (idx < cardJobs.length) {
        if (stale()) return;
        const t0 = performance.now();
        while (idx < cardJobs.length && performance.now() - t0 < 12) {
          const job = cardJobs[idx++];
          if (!job.ph.isConnected) continue;
          const cardDom = pointCard(job.point, folderId, _allPtsCache);
          if (!cardDom) { job.ph.remove(); continue; }
          if (job.outlineMode) {
            cardDom.style.setProperty('margin', '0', 'important');
            cardDom.style.setProperty('padding', '0', 'important');
            cardDom.style.setProperty('border', 'none', 'important');
            cardDom.style.setProperty('border-bottom', '1px solid rgba(0,0,0,0.05)', 'important');
            cardDom.style.setProperty('border-radius', '0', 'important');
            cardDom.style.setProperty('box-shadow', 'none', 'important');
            cardDom.style.setProperty('width', '100%', 'important');
            cardDom.style.setProperty('box-sizing', 'border-box', 'important');
            cardDom.style.setProperty('background', 'transparent', 'important');
          }
          job.ph.replaceWith(cardDom);
        }
        if (idx < cardJobs.length) {
          await new Promise(r => setTimeout(r, 0));
        }
      }
      if (stale()) return;
    }

    // 在列表渲染完毕后，执行自动定位
    const focusId = query?.focusId;
    if (focusId) {
      // 使用双重延迟确保 DOM 完全撑开
      setTimeout(() => {
        let targetEl = document.getElementById(`point-card-${focusId}`);
        if (!targetEl) {
          const allCards = Array.from(document.querySelectorAll('.card'));
          targetEl = allCards.find(el => el.innerHTML.includes(focusId));
        }

        if (targetEl) {
          // 1. 先尝试自带平滑滚动
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'end' });

          // 2. 100ms 后检查，如果还没到底，直接强行拉到底！
          setTimeout(() => {
            const viewContainer = document.getElementById('view');
            if (viewContainer) {
              // 检查当前卡片距离底部的距离
              const rect = targetEl.getBoundingClientRect();
              // 如果卡片所在的底部位置超过了视野，或者由于有些子元素撑开没滚到位，直接强制滚到底
              viewContainer.scrollTo({ top: viewContainer.scrollHeight, behavior: 'smooth' });
            }
          }, 100);

          // 高亮提示
          targetEl.style.transition = 'background 0.5s';
          targetEl.style.background = 'rgba(142,202,230,0.3)';
          setTimeout(() => { targetEl.style.background = 'transparent'; }, 1500);
        }
      }, 200);
    }

    // ================= 拖拽排序：批量模式手动拖拽（大纲安全），普通模式沿用稳定版 makeSortable =================
    if (ptMulti) {
      let draggedItem = null;
      const clearPlaceholder = () => document.querySelectorAll('.drag-placeholder').forEach(node => node.remove());

      list.querySelectorAll('.drag-handle').forEach(handleEl => {
        const boxEl = handleEl.closest('.point-card-container') || handleEl.parentNode;
        handleEl.addEventListener('dragstart', (e) => {
          draggedItem = boxEl;
          e.dataTransfer.effectAllowed = 'move';
          setTimeout(() => { handleEl.style.opacity = '0.4'; }, 0);
        });
        handleEl.addEventListener('dragend', () => {
          handleEl.style.opacity = '1';
          draggedItem = null;
          clearPlaceholder();
        });
      });

      [list, ...list.querySelectorAll('.outline-cards-container')].forEach(container => {
        container.addEventListener('dragover', (e) => {
          if (e.defaultPrevented) return; // 避免嵌套容器（大纲盒在列表内部）重复处理同一次拖拽
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (!draggedItem) return;
          clearPlaceholder();
          const target = e.target.closest('.point-card-container');
          if (target && target !== draggedItem) {
            const rect = target.getBoundingClientRect();
            const isAfter = e.clientY > rect.top + rect.height / 2;
            const placeholder = el('div', { class: 'drag-placeholder', style: { height: '2px', background: 'var(--primary)', margin: '2px 0', borderRadius: '2px', width: '100%' } });
            if (isAfter) target.parentNode.insertBefore(placeholder, target.nextSibling);
            else target.parentNode.insertBefore(placeholder, target);
          }
        });

        container.addEventListener('drop', (e) => {
          if (e.defaultPrevented) return; // 避免嵌套容器重复处理同一次拖拽
          e.preventDefault();
          if (!draggedItem) return;
          const placeholder = document.querySelector('.drag-placeholder');
          if (placeholder && placeholder.parentNode) {
            placeholder.parentNode.insertBefore(draggedItem, placeholder);
            placeholder.remove();
          } else {
            container.appendChild(draggedItem);
          }

          // 1. 按当前 DOM 顺序收集卡片 ID（含大纲内部的卡片）
          const orderedIds = [];
          const rootList = list || document.getElementById('point-list');
          rootList.querySelectorAll('.point-card-container').forEach(node => {
            const pid = (node.id || '').replace('point-card-', '');
            if (pid && orderedIds.indexOf(pid) === -1) orderedIds.push(pid);
          });
          // 2. 折叠在大纲里、本轮没渲染出来的卡片补齐，保证一张都不丢
          (store.getPoints(folderId) || []).forEach(p => {
            if (orderedIds.indexOf(p.id) === -1) orderedIds.push(p.id);
          });

          // 3. 重算每个已展开大纲的起止点
          const outlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
          let outlineChanged = false;
          document.querySelectorAll('.outline-cards-container').forEach(boxEl => {
            const outlineId = boxEl.dataset.outlineId;
            if (!outlineId) return;
            const outline = outlines.find(o => o.id === outlineId);
            if (!outline) return;
            const cardsInDom = boxEl.querySelectorAll('.point-card-container');
            if (cardsInDom.length > 0) {
              const firstCardId = (cardsInDom[0].id || '').replace('point-card-', '');
              const lastCardId = (cardsInDom[cardsInDom.length - 1].id || '').replace('point-card-', '');
              outline.links = [{
                startId: firstCardId,
                startName: (store.getPoint(firstCardId)?.content || '').replace(/<[^>]+>/g, '').substring(0, 10),
                startType: 'point',
                endId: lastCardId,
                endName: (store.getPoint(lastCardId)?.content || '').replace(/<[^>]+>/g, '').substring(0, 10),
                endType: 'point'
              }];
              outlineChanged = true;
            } else {
              outline.links = [];
              outlineChanged = true;
            }
          });

          if (orderedIds.length > 0) store.reorderPoints(folderId, orderedIds);
          if (outlineChanged) localStorage.setItem('kg_custom_outlines', JSON.stringify(outlines));

          e.stopPropagation();
          toastSuccess('顺序已更新');
          setTimeout(() => renderFolderDetail({ params: { taskId: folderId }, query }), 120);
        });
      });
    } else if (!ptMulti && typeof makeSortable === 'function') {
      makeSortable(list, '.card', (orderedIds) => {
        store.reorderPoints(folderId, orderedIds);
        toastSuccess('顺序已保存');
      });
    }
  }

  // ================= 悬浮球 =================
  if (!ptMulti) {
    renderFAB(view, folderId);
  }

  // 1. 如果是从 URL 传来的新建/编辑目标
  const targetId = query?.focusId;

  if (targetId) {
    setTimeout(() => {
      const targetEl = document.getElementById(`point-card-${targetId}`);
      if (targetEl) {
        // 平滑滚动到目标卡片，并居中
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });

        // 顺便给它加个高亮闪烁，告诉用户“我在这”
        targetEl.style.transition = 'background 0.5s';
        targetEl.style.background = 'rgba(142,202,230,0.3)';
        setTimeout(() => { targetEl.style.background = 'transparent'; }, 1500);
      }
    }, 150); // 延迟 150ms，等 DOM 渲染完成
  } else {
    // 2. 删除卡片后从编辑页返回：停在该卡片原来所在的列表位置，不跳回顶部。
    //    进入编辑页前 chapterCard.js 记下了滚动位置，编辑页删除时打了恢复标记。
    const restoreKey = 'kg_folder_scroll_restore_' + folderId;
    let restoring = false;
    try { restoring = sessionStorage.getItem(restoreKey) === '1'; } catch (e) { }
    if (restoring) {
      const savedTop = Number(sessionStorage.getItem('kg_folder_scroll_' + folderId) || 0);
      try { sessionStorage.removeItem(restoreKey); sessionStorage.removeItem('kg_folder_scroll_' + folderId); } catch (e) { }
      setTimeout(() => {
        const viewContainer = document.getElementById('view');
        if (viewContainer) viewContainer.scrollTop = savedTop;
      }, 150);
    } else {
      // 3. 没传目标，但用户是从编辑页退回来的（保存/退出），定位到刚编辑的卡片
      const lastEditedId = sessionStorage.getItem('kg_last_edited_point');
      if (lastEditedId) {
        setTimeout(() => {
          const targetEl = document.getElementById(`point-card-${lastEditedId}`);
          if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            sessionStorage.removeItem('kg_last_edited_point');
          }
        }, 150);
      }
    }
  }
}


// ============ 万能 PDF 抓取 ============
export function findPdfId(point) {
  if (!point) return null;

  // 1. 查老字段 pdfFiles
  if (point.pdfFiles && point.pdfFiles.length > 0) return point.pdfFiles[0].id;

  // 2. 查 pdfs 字段
  if (point.pdfs && point.pdfs.length > 0) return point.pdfs[0].id;

  // 3. 查 attachments
  if (point.attachments && point.attachments.length > 0) {
    const found = point.attachments.find(a => {
      const isPdfName = a.name && a.name.toLowerCase().endsWith('.pdf');
      const isPdfType = a.type === 'pdf';
      return isPdfName || isPdfType;
    });
    if (found) return found.id || found.pdfId;
  }

  // 4. 查 files（如果你的文件是存这里的）
  if (point.files && point.files.length > 0) {
    const found = point.files.find(a => {
      const isPdfName = a.name && a.name.toLowerCase().endsWith('.pdf');
      const isPdfType = a.type === 'pdf';
      return isPdfName || isPdfType;
    });
    if (found) return found.id || found.pdfId;
  }

  return null;
}

//在 chapter.js 里手写一个折叠函数，不再依赖外部
function handleFolderToggle(taskId) {
  // 1. 从 localStorage 读取当前的折叠状态
  let collapsed = [];
  try {
    collapsed = JSON.parse(localStorage.getItem('kg_collapsed_folders') || '[]');
  } catch (e) { }

  const collapsedSet = new Set(collapsed);

  // 2. 切换状态
  if (collapsedSet.has(taskId)) {
    collapsedSet.delete(taskId); // 如果折叠了，就展开
  } else {
    collapsedSet.add(taskId);    // 如果展开了，就折叠
  }

  // 3. 存回 localStorage
  localStorage.setItem('kg_collapsed_folders', JSON.stringify([...collapsedSet]));

  // 4. 如果是在首页，同步更新 home.js 里的全局变量（如果是同一份数据可以直接刷新）
  if (typeof collapsedFolders !== 'undefined') {
    if (collapsedFolders.has(taskId)) collapsedFolders.delete(taskId);
    else collapsedFolders.add(taskId);
  }
}

// ================= 纯点击式位置调整逻辑（大纲安全版） =================
window.isAdjustingOrder = false; // 标记是否处于调整模式
window.selectedCardToMoveId = null; // 记录当前选中的卡片

// 获取当前文件夹下所有卡片的顺序
function getCurrentOrderArray() {
  const folderId = window.location.hash.split('#/folder/')[1]?.split('?')[0] || null;
  const currentPoints = store.getPoints(folderId) || [];
  return currentPoints.map(p => p.id);
}

// 保存新顺序并刷新页面
function saveAndRefreshOrder(newOrderIds) {
  const folderId = window.location.hash.split('#/folder/')[1]?.split('?')[0] || null;
  if (!folderId) return;

  // 1. 保存新的卡片基础顺序
  store.reorderPoints(folderId, newOrderIds);

  // 2. 重新计算大纲归属（保证插入位置不会导致大纲乱掉）
  const outlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
  let outlineChanged = false;

  outlines.forEach(outline => {
    if (!outline.links || outline.links.length === 0) return;

    // 如果这个大纲原本圈住的是 1 到 3，现在你把 2 移到了 4 后面，我们就重新找它的起点和终点
    let startId = outline.links[0].startId;
    let endId = outline.links[0].endId;

    const startIndex = newOrderIds.indexOf(startId);
    const endIndex = newOrderIds.indexOf(endId);

    // 只要大纲原本的起止点还在数组里，重新界定它的区间
    if (startIndex !== -1 && endIndex !== -1) {
      const minIdx = Math.min(startIndex, endIndex);
      const maxIdx = Math.max(startIndex, endIndex);
      outline.links = [{
        startId: newOrderIds[minIdx],
        startName: (store.getPoint(newOrderIds[minIdx])?.content || '').replace(/<[^>]+>/g, '').substring(0, 10),
        startType: 'point',
        endId: newOrderIds[maxIdx],
        endName: (store.getPoint(newOrderIds[maxIdx])?.content || '').replace(/<[^>]+>/g, '').substring(0, 10),
        endType: 'point'
      }];
      outlineChanged = true;
    }
  });

  if (outlineChanged) {
    localStorage.setItem('kg_custom_outlines', JSON.stringify(outlines));
  }

  toastSuccess('卡片位置已更新');

  // 给一点点延迟，让提示框显示完再刷新页面
  setTimeout(() => {
    refreshFolderView();
  }, 150);
}

// 把卡片插入到指定卡片的上方
window.handleInsertCardBefore = function (targetCardId) {
  if (!window.selectedCardToMoveId) return toastError('请先点击卡片进行选择！');
  if (window.selectedCardToMoveId === targetCardId) return;

  const currentOrder = getCurrentOrderArray();
  const newOrder = currentOrder.filter(id => id !== window.selectedCardToMoveId);

  const targetIndex = newOrder.indexOf(targetCardId);
  newOrder.splice(targetIndex, 0, window.selectedCardToMoveId);

  window.selectedCardToMoveId = null;
  saveAndRefreshOrder(newOrder);
};

// 把卡片插入到指定卡片的下方
window.handleInsertCardAfter = function (targetCardId) {
  if (!window.selectedCardToMoveId) return toastError('请先点击卡片进行选择！');
  if (window.selectedCardToMoveId === targetCardId) return;

  const currentOrder = getCurrentOrderArray();
  const newOrder = currentOrder.filter(id => id !== window.selectedCardToMoveId);

  const targetIndex = newOrder.indexOf(targetCardId);
  newOrder.splice(targetIndex + 1, 0, window.selectedCardToMoveId);

  window.selectedCardToMoveId = null;
  saveAndRefreshOrder(newOrder);
};

export { taskCard };