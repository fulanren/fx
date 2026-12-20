import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet } from '../db.js';
import { showPasteOptionsModal } from './importDoc.js';
import { renderFAB } from '../main.js';
import { taskCard, ptSelected, setPtMulti } from './chapter.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { createBackupBanner, TOP_BANNER_STYLE, topBannerBtn, topBannerClose } from '../ui/backupBanner.js';


// ============ 文件夹折叠状态 ============
// 从本地存储读取已折叠的文件夹 ID 集合
export function getCollapsedFolders() {
  try { return new Set(JSON.parse(localStorage.getItem('kg_collapsed_folders') || '[]')); }
  catch { return new Set(); }
}

export let collapsedFolders = getCollapsedFolders();

// 切换折叠状态
export function toggleFolderCollapse(id) {
  if (collapsedFolders.has(id)) {
    collapsedFolders.delete(id); // 已经折叠，则展开
  } else {
    collapsedFolders.add(id);    // 已经展开，则折叠
  }

  // 保存到本地存储
  localStorage.setItem('kg_collapsed_folders', JSON.stringify([...collapsedFolders]));

  // 既然 taskCard 是递归渲染的，这里只需触发全局刷新即可，不需要手动去拼装 DOM
  if (window.renderHomeGlobal) {
    window.renderHomeGlobal();
  } else if (typeof renderHome === 'function') {
    renderHome();
  }
}

// ============ 散落卡片折叠状态 ============
export function getInboxCollapsed() {
  return localStorage.getItem('kg_inbox_collapsed') === 'true';
}
export function setInboxCollapsed(val) {
  localStorage.setItem('kg_inbox_collapsed', val);
}

// ============ 全局（文件夹）多选状态 ============
export let multiSelectMode = false;
export const selectedIds = new Set();

// ============ 散落卡片独立的专属多选状态 ============
export let cardMultiMode = false;
export const selectedCardIds = new Set();

export function renderHome() {
  const view = document.getElementById('view');
  clear(view);

  document.getElementById('page-title').textContent = multiSelectMode ? '选择任务' : '资料库';
  document.getElementById('btn-back').classList.add('hidden');

  // 把状态挂到 window 上，供 taskCard 递归调用
  window.multiSelectMode = multiSelectMode;
  window.selectedIds = selectedIds;
  window.renderHomeGlobal = renderHome;

  // 0. 顶部提示条：备份提醒 + 今日待复习
  //    两条共用 TOP_BANNER_STYLE（18px 高 / 11px 字 / 14px 按钮，全内联，不怕 CSS 缓存），
  //    相邻无缝；第一条在下面统一补 marginTop:-8px 贴住顶栏。
  const topBanners = [];
  if (!multiSelectMode) {
    const backupBar = createBackupBanner();
    if (backupBar) topBanners.push(backupBar);
  }

  // 1. 今日待复习
  const due = store.getDuePoints();
  if (!multiSelectMode && due.length > 0) {
    const isDueHidden = localStorage.getItem('kg_hide_due_banner') === 'true';
    if (!isDueHidden) {
      topBanners.push(el('div', {
        class: 'banner banner-warn kg-top-banner',
        style: { ...TOP_BANNER_STYLE }
      }, [
        // 左侧文字，占据剩余空间（过长就省略，不换行）
        el('span', {
          class: 'banner-text',
          text: `📌 今日待复习 ${due.length} 个知识点`,
          style: {
            flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            color: '#8A6D1B', fontWeight: '600', fontSize: '11px', lineHeight: '18px'
          }
        }),

        // 右侧按钮组：14px 高 / 10px 字（和备份条完全同尺寸）
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flexShrink: '0', height: '14px' } }, [
          topBannerBtn('待复习管理', () => navigate('#/review'), { primary: true }),
          topBannerBtn('快速设置', () => openDueManager(due)),
          topBannerClose(() => {
            localStorage.setItem('kg_hide_due_banner', 'true');
            renderHome();
          }, '隐藏提示')
        ])
      ]));
    }
  }

  // 第一条贴顶栏（抵消 #view 的 padding-top:8px）；中间相邻 0 间距；
  // 最后一条留 8px：正好抵掉「我的文件夹」那栏自带的 margin-top:-8px，
  // 两栏边界严丝合缝（再小就会被那栏的 sticky 背景盖住条底）。
  topBanners.forEach((bar, i) => {
    if (i === 0) bar.style.marginTop = '-8px';
    // 两条同色又紧贴：第二条加一条 1px 内阴影分界（inset 不占高度，仍是 12px）
    if (i > 0) bar.style.boxShadow = 'inset 0 1px 0 rgba(138,109,27,0.16)';
    if (i === topBanners.length - 1) bar.style.marginBottom = '8px';
    view.appendChild(bar);
  });

  // 获取数据
  const tasks = store.getTasks();
  const taskIdSet = new Set(tasks.map(t => t.id));
  // 父级已不存在的「孤儿文件夹」当作根节点渲染：导入的旧 id、父被删都会走到这里，
  // 否则它们既不是根（parentId 非空）又找不到父，整片从主栏消失（侧边栏却能显示）。
  const isRootTask = (t) => !t.parentId || !taskIdSet.has(t.parentId);
  const scatteredPoints = store.getPoints(null).filter(p => !p.chapterId);

  // ================== 如果是管理模式 ==================
  if (multiSelectMode) {
    // 渲染顶部批量操作栏（去除退出按钮）
    view.appendChild(el('div', {
      style: {
        display: 'flex', flexWrap: 'wrap', gap: '6px',
        margin: '-8px -16px 0 -16px',
        padding: '6px 16px',

        background: 'var(--card)', // 同样改为不透明的实色
        borderBottom: '1px solid rgba(239,71,111,0.15)',

        position: 'sticky',
        top: '-8px',
        zIndex: '100',
        width: 'calc(100% + 32px)',
        boxSizing: 'border-box',
        boxShadow: '0 4px 8px rgba(0,0,0,0.05)'
      }
    }, [
      // 1. 选中状态提示
      el('div', {
        style: { fontSize: '12px', fontWeight: '600', color: 'var(--danger)', marginRight: '4px', padding: '4px 0' }
      }, [`已选中 ${selectedIds.size} 个`]),

      // 2. 其他操作按钮（全选、复制、移动等）
      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' }, onClick: () => { tasks.forEach(t => selectedIds.add(t.id)); renderHome(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' }, onClick: () => { selectedIds.clear(); renderHome(); } }),

      el('div', { style: { width: '1px', height: '14px', background: 'rgba(239,71,111,0.3)', margin: '0 2px' } }),

      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📋 复制',
        style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
        onClick: () => {
          if (selectedIds.size === 0) return toastError('请先勾选文件夹');
          const items = tasks.filter(t => selectedIds.has(t.id));
          localStorage.setItem('kg_clipboard_folders', JSON.stringify(items));
          toastSuccess(`已复制 ${items.length} 个文件夹`);
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📥 粘贴',
        style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
        onClick: () => {
          const raw = localStorage.getItem('kg_clipboard_folders');
          if (!raw) return toastError('剪贴板里没有文件夹');
          import('./importDoc.js').then(({ showPasteOptionsModal }) => {
            showPasteOptionsModal((finalChapterId, finalTaskId, targetName) => {
              const folders = JSON.parse(raw);
              toastSuccess(`正在粘贴到 ${targetName}...`);
              folders.forEach(f => store.copyTask(f.id, finalTaskId));
              setTimeout(() => { selectedIds.clear(); renderHome(); }, 500);
            }, null, null, '粘贴');
          });
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🚚 移动',
        style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
        onClick: () => {
          if (selectedIds.size === 0) return toastError('请先勾选文件夹');
          import('./importDoc.js').then(({ showPasteOptionsModal }) => {
            showPasteOptionsModal((finalChapterId, finalTaskId, targetName) => {
              selectedIds.forEach(id => {
                if (id === finalTaskId) return;
                store.updateTask(id, { parentId: finalTaskId });
              });
              toastSuccess(`已移动 ${selectedIds.size} 个文件夹到 ${targetName}`);
              selectedIds.clear(); renderHome();
            }, null, null, '移动');
          });
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: '🗑 删除',
        style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
        onClick: async () => {
          if (selectedIds.size === 0) return toastError('请先勾选');
          if (await confirmBox({ title: '删除文件夹', message: `确定删除选中的 ${selectedIds.size} 个文件夹吗？` })) {
            selectedIds.forEach(id => store.deleteTask(id));
            selectedIds.clear(); renderHome(); toastSuccess('已删除');
          }
        }
      }),

      // 3. 唯一的“退出管理”按钮，用 marginLeft: auto 强行推到最右边
      el('button', {
        class: 'btn btn-sm btn-danger',
        text: '✖ 退出管理',
        style: { marginLeft: 'auto', padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
        onClick: () => {
          multiSelectMode = false;
          selectedIds.clear();
          window.multiSelectMode = false;
          renderHome();
        }
      })
    ]));

    // 渲染文件夹列表
    const list = el('div', { id: 'task-list', style: { marginBottom: '0px', paddingBottom: '0px' } });
    const rootTasks = tasks.filter(isRootTask);
    rootTasks.forEach(t => {
      list.appendChild(taskCard(t, null, 0));
    });
    view.appendChild(list);
    return; // 管理模式到此结束
  }

  // ================== 如果是普通模式 ==================
  // 3. 渲染散落卡片
  if (scatteredPoints.length > 0) {
    const isCollapsed = getInboxCollapsed();

    view.appendChild(el('div', {
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        margin: '4px 0 4px', // 把原本的 16px 压到 4px，几乎贴紧上方
        padding: '0 4px',
        flexWrap: 'wrap',
        gap: '6px'
      }
    }, [
      el('div', {
        style: { fontSize: '13px', fontWeight: '600', color: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', userSelect: 'none' },
        onClick: () => { setInboxCollapsed(!isCollapsed); renderHome(); }
      }, [
        el('span', { text: isCollapsed ? '▸' : '▾' }),
        el('span', { text: `📄 散落卡片 (${scatteredPoints.length})` })
      ]),

      // 散落卡片专属工具栏
      el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, [
        el('button', {
          class: 'btn btn-sm ' + (cardMultiMode ? 'btn-danger' : 'btn-ghost'),
          text: cardMultiMode ? '✕ 退出多选' : '☑ 多选',
          style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' }, // 按钮压低
          onClick: () => {
            cardMultiMode = !cardMultiMode;
            if (!cardMultiMode) selectedCardIds.clear();
            renderHome();
          }
        }),

        cardMultiMode ? el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' }, onClick: () => { scatteredPoints.forEach(p => selectedCardIds.add(p.id)); renderHome(); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' }, onClick: () => { scatteredPoints.forEach(p => selectedCardIds.delete(p.id)); renderHome(); } }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '📋 复制', onClick: () => {
              if (selectedCardIds.size === 0) return toastError('请先勾选卡片');
              const items = scatteredPoints.filter(p => selectedCardIds.has(p.id));
              localStorage.setItem('kg_clipboard_points', JSON.stringify(items));
              toastSuccess(`已复制 ${items.length} 张卡片`);
            }
          }),
          // 散落卡片的“粘贴”按钮
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '📥 粘贴', onClick: () => {
              const raw = localStorage.getItem('kg_clipboard_points');
              if (!raw) return toastError('剪贴板为空');
              const points = JSON.parse(raw);
              import('./importDoc.js').then(({ showPasteOptionsModal }) => {
                showPasteOptionsModal(async (finalChapterId, finalTaskId, targetName) => {
                  if (!finalTaskId) return toastError('请选择目标文件夹');
                  if (await confirmBox({ title: '粘贴卡片', message: `确定要将 ${points.length} 张卡片粘贴到「${targetName}」吗？` })) {

                    // 获取目标文件夹现有的所有卡片，用于查重
                    const existingPoints = store.getPoints(finalTaskId) || [];
                    const existingContents = new Set(existingPoints.map(ep => ep.content));

                    points.forEach(p => {
                      let finalContent = p.content;
                      let counter = 1;
                      // 自动递增重名检测
                      while (existingContents.has(finalContent)) {
                        finalContent = `${p.content} (${counter})`;
                        counter++;
                      }
                      existingContents.add(finalContent);

                      store.createPoint({
                        taskId: finalTaskId,
                        content: finalContent,
                        explanation: p.explanation,
                        difficulty: p.difficulty,
                        imageIds: p.imageIds
                      });
                    });
                    toastSuccess('粘贴成功');
                    selectedCardIds.clear();
                    renderHome();
                  }
                }, null, null, '粘贴');
              });
            }
          }),
          (selectedCardIds.size > 0) ? el('button', {
            class: 'btn btn-sm btn-primary', text: `📁 移入 (${selectedCardIds.size})`, onClick: () => {
              import('./importDoc.js').then(({ showPasteOptionsModal }) => {
                showPasteOptionsModal(async (finalChapterId, finalTaskId, targetName) => {
                  if (!finalTaskId) return toastError('请选择目标文件夹');
                  if (await confirmBox({ title: '移入', message: `确定将 ${selectedCardIds.size} 张卡片移入「${targetName}」吗？` })) {

                    // 获取目标文件夹现有的所有卡片，用于查重
                    const existingPoints = store.getPoints(finalTaskId) || [];
                    const existingContents = new Set(existingPoints.map(ep => ep.content));

                    selectedCardIds.forEach(id => {
                      const pt = store.getPoint(id);
                      if (!pt) return;

                      let finalContent = pt.content;
                      let counter = 1;
                      // 自动递增重名检测
                      while (existingContents.has(finalContent)) {
                        finalContent = `${pt.content} (${counter})`;
                        counter++;
                      }
                      existingContents.add(finalContent);

                      store.updatePoint(id, { taskId: finalTaskId, content: finalContent });
                    });

                    toastSuccess('已移入');
                    selectedCardIds.clear();
                    renderHome();
                  }
                }, null, null, '移动');
              });
            }
          }) : null,
          (selectedCardIds.size > 0) ? el('button', {
            class: 'btn btn-sm btn-danger', text: `🗑 删除 (${selectedCardIds.size})`, onClick: async () => {
              if (!confirm(`确定删除选中的 ${selectedCardIds.size} 张散落卡片吗？`)) return;
              selectedCardIds.forEach(id => store.deletePoint(id));
              toastSuccess('已移入回收站'); selectedCardIds.clear(); cardMultiMode = false; renderHome();
            }
          }) : null
        ]) : null
      ])
    ]));

    // 渲染散落网格
    if (!isCollapsed) {
      const grid = el('div', {
        style: {
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
          gap: '8px',          // 网格间距从 12px 缩到 8px
          marginBottom: '8px', // 底部留白从 24px 压到 8px
          marginTop: '0px'
        }
      });

      scatteredPoints.forEach(p => {
        const isSelected = selectedCardIds.has(p.id);
        grid.appendChild(el('div', {
          class: 'card',
          style: {
            position: 'relative',
            cursor: 'pointer',
            padding: '8px 12px',  // 内边距从 16px 直接减半成 8px
            margin: '0',
            border: '1px solid rgba(0,0,0,.05)',
            display: 'flex',
            gap: '8px',
            alignItems: 'flex-start',
            opacity: (cardMultiMode && !isSelected) ? '0.6' : '1'
          },
          onClick: (e) => {
            if (e.target.closest('.del-btn') || e.target.closest('input')) return;
            if (cardMultiMode) {
              if (isSelected) selectedCardIds.delete(p.id); else selectedCardIds.add(p.id);
              renderHome();
            } else {
              navigate(`#/edit-point/${p.id}`);
            }
          }
        }, [
          cardMultiMode ? el('input', {
            type: 'checkbox', checked: isSelected, style: { marginTop: '2px', width: '16px', height: '16px', accentColor: 'var(--danger)' },
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => { if (e.target.checked) selectedCardIds.add(p.id); else selectedCardIds.delete(p.id); renderHome(); }
          }) : null,
          el('div', { style: { flex: '1' } }, [
            el('div', { style: { fontWeight: '600', fontSize: '14px', marginBottom: '4px', whiteSpace: 'pre-wrap' }, text: p.content.replace(/<[^>]+>/g, '').slice(0, 100) + (p.content.length > 100 ? '...' : '') }),
            el('div', { style: { fontSize: '11px', color: 'var(--text-2)' }, text: new Date(p.createdAt).toLocaleDateString() })
          ]),
          !cardMultiMode ? el('button', {
            class: 'btn btn-sm btn-ghost del-btn',
            style: { position: 'absolute', top: '6px', right: '6px', padding: '2px', color: 'var(--danger)', opacity: '0.6', minHeight: 'auto', height: '20px' },
            text: '🗑',
            onClick: async (e) => {
              e.stopPropagation();
              if (await confirmBox({ title: '删除卡片', message: '确定要删除这张散落卡片吗？', danger: true, confirmText: '删除' })) {
                store.deletePoint(p.id);
                toastSuccess('已删除');
                renderHome();

                // 广播大纲更新，强制刷新侧边栏
                window.dispatchEvent(new Event('kg-outline-changed'));
                if (typeof window.renderSidebar === 'function') window.renderSidebar();
                else if (typeof window.renderSidebarGlobal === 'function') window.renderSidebarGlobal();
              }
            }
          }) : null
        ]));
      });
      view.appendChild(grid);
    }
  }

  // 4. 渲染文件夹
  if (tasks.length > 0) {
    view.appendChild(el('div', {
      style: {
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        margin: '-8px -16px 0 -16px', padding: '0 8px',
        // 和顶部两条提示条同尺寸：18px 高、11px 字、14px 按钮，两栏摞在一起才齐
        height: '18px', minHeight: '18px', lineHeight: '18px',
        position: 'sticky', top: '-8px', zIndex: '50',
        background: 'var(--bg)', boxShadow: '0 4px 6px -6px rgba(0,0,0,0.1)',
        width: 'calc(100% + 32px)', boxSizing: 'border-box'
      }
    }, [
      el('div', { style: { fontSize: '11px', lineHeight: '18px', fontWeight: '600', color: 'var(--text-2)', whiteSpace: 'nowrap' }, text: '📁 我的文件夹' }),

      // 把排序按钮和管理按钮用 flex 包起来，并让它们紧贴
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flexShrink: '0', height: '14px' } }, [

        // ================= 排序按钮 =================
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: '📁 文件夹排序',
          style: {
            height: '14px', minHeight: '14px', lineHeight: '14px', padding: '0 6px',
            fontSize: '10px', borderRadius: '4px', flexShrink: '0', whiteSpace: 'nowrap', boxSizing: 'border-box'
          },
          onClick: () => {
            const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
            const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', width: '90%', padding: '16px' } });
            const close = () => mask.remove();

            const currentHash = window.location.hash;
            const isFolderView = currentHash.includes('#/folder/');
            const parentId = isFolderView ? currentHash.split('#/folder/')[1].split('?')[0] : null;
            const targetFolders = store.getTasks().filter(t => t.parentId === parentId && !t.deletedAt);

            // 文件夹大小 = 自身及子孙文件夹里全部卡片的正文字数；数量 = 自身及子孙文件夹的卡片总数
            const childMap = new Map();
            store.getTasks().filter(t => !t.deletedAt).forEach(t => {
              const pid = t.parentId || null;
              if (!childMap.has(pid)) childMap.set(pid, []);
              childMap.get(pid).push(t);
            });
            const sizeMemo = new Map(), countMemo = new Map();
            const folderWeight = (f) => {
              if (!f || !f.id) return 0;
              if (sizeMemo.has(f.id)) return sizeMemo.get(f.id);
              let n = 0;
              try { n += (store.getPoints(f.id) || []).reduce((s, p) => s + ((p && p.content) ? p.content.length : 0), 0); } catch (_) { }
              (childMap.get(f.id) || []).forEach(k => { n += folderWeight(k); });
              sizeMemo.set(f.id, n);
              return n;
            };
            const folderCount = (f) => {
              if (!f || !f.id) return 0;
              if (countMemo.has(f.id)) return countMemo.get(f.id);
              let n = 0;
              try { n += (store.getPoints(f.id) || []).length; } catch (_) { }
              (childMap.get(f.id) || []).forEach(k => { n += folderCount(k); });
              countMemo.set(f.id, n);
              return n;
            };

            const doSort = (type) => {
              let sortedFolders = [...targetFolders];
              if (type === 'manual') {
                // 保持原状
              } else if (type === 'size_desc') {
                sortedFolders.sort((x, y) => folderWeight(y) - folderWeight(x));
              } else if (type === 'size_asc') {
                sortedFolders.sort((x, y) => folderWeight(x) - folderWeight(y));
              } else if (type === 'count_desc') {
                sortedFolders.sort((x, y) => folderCount(y) - folderCount(x));
              } else if (type === 'count_asc') {
                sortedFolders.sort((x, y) => folderCount(x) - folderCount(y));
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

              sortedFolders.forEach((f, index) => {
                store.updateTask(f.id, { order: index });
              });

              toastSuccess('文件夹排序已应用');
              close();

              if (isFolderView) {
                setTimeout(() => renderFolderDetail({ params: { taskId: parentId }, query: {} }), 100);
              } else {
                setTimeout(() => { if (typeof renderHome === 'function') renderHome(); }, 100);
              }
            };

            box.appendChild(el('h3', { text: '📁 文件夹排序', style: { marginTop: 0, marginBottom: '12px', fontSize: '15px', textAlign: 'center' } }));

            // 增大间距，撑开高度
            const options = [
              { id: 'manual', text: '✋ 手动排序 (保持原状)', desc: '保留原有的手动顺序' },
              { id: 'size_desc', text: '📦 大小 (大 → 小)', desc: '正文字数最多的文件夹排前面' },
              { id: 'size_asc', text: '📦 大小 (小 → 大)', desc: '正文字数最少的文件夹排前面' },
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
            mask.onclick = (e) => { if (e.target === mask) close(); };
            document.body.appendChild(mask);
          }
        }),

        // ================= 管理按钮 =================
        el('button', {
          class: `btn btn-sm ${multiSelectMode ? 'btn-danger' : 'btn-ghost'}`,
          text: multiSelectMode ? '✖ 退出管理' : '⚙️ 管理',
          // 尺寸和排序按钮、顶部提示条统一：10px 高 / 9px 字
          style: {
            height: '14px', minHeight: '14px', lineHeight: '14px', padding: '0 6px',
            fontSize: '10px', borderRadius: '4px', flexShrink: '0', whiteSpace: 'nowrap', boxSizing: 'border-box'
          },
          onClick: () => {
            multiSelectMode = !multiSelectMode;
            selectedIds.clear();
            window.multiSelectMode = multiSelectMode;
            renderHome();
          }
        })

      ])
    ]));

    const list = el('div', { id: 'task-list', style: { marginTop: '0' } }); // 确保列表也没缝隙
    const rootTasks = tasks.filter(isRootTask);
    rootTasks.forEach(t => { list.appendChild(taskCard(t, null, 0)); });
    view.appendChild(list);
  } else if (scatteredPoints.length === 0) {
    view.appendChild(el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', text: '📚' }),
      el('div', { text: '资料库空空如也' }),
      el('div', { text: '点击右下角 + 新建卡片', style: { fontSize: '13px', marginTop: '8px' } }),
    ]));
  }

  // 7. 悬浮球
  renderFAB(view);

  // 刷新侧边栏
  renderSidebar();
}

//补回了丢失的 swap 函数
function swap(ids, id, dir) {
  const idx = ids.indexOf(id);
  const target = idx + dir;
  if (target < 0 || target >= ids.length) return ids;
  [ids[idx], ids[target]] = [ids[target], ids[idx]];
  return ids;
}

window.removeEventListener('kg-outline-changed', () => { });
window.addEventListener('kg-outline-changed', () => {
  if (typeof window.renderSidebar === 'function') window.renderSidebar();
});

export function renderSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  if (sidebar.classList.contains('collapsed')) return;
  sidebar.classList.remove('hidden');
  const tree = document.getElementById('sidebar-tree');
  if (!tree) return;

  // [FIX-1] 折叠状态键
  let collapsed = [];
  try { collapsed = JSON.parse(localStorage.getItem('kg_sidebar_collapsed_v2') || '[]'); } catch (e) { collapsed = []; }
  if (!Array.isArray(collapsed)) collapsed = [];

  let openPoints = [];
  try { openPoints = JSON.parse(localStorage.getItem('kg_sidebar_open_points') || '[]'); } catch (e) { openPoints = []; }
  if (!Array.isArray(openPoints)) openPoints = [];

  // PDF 分组默认收起：这里只记录「被用户点开过的文件夹」
  let openPdfGroups = [];
  try { openPdfGroups = JSON.parse(localStorage.getItem('kg_sidebar_pdf_open') || '[]'); } catch (e) { openPdfGroups = []; }
  if (!Array.isArray(openPdfGroups)) openPdfGroups = [];
  function togglePdfGroup(folderId) {
    const i = openPdfGroups.indexOf(folderId);
    if (i >= 0) openPdfGroups.splice(i, 1); else openPdfGroups.push(folderId);
    try { localStorage.setItem('kg_sidebar_pdf_open', JSON.stringify(openPdfGroups)); } catch (e) { }
    renderSidebar();
  }

  // 卡片分组同样默认收起（`kg_sidebar_card_open` 记「点开过的文件夹」）
  let openCardGroups = [];
  try { openCardGroups = JSON.parse(localStorage.getItem('kg_sidebar_card_open') || '[]'); } catch (e) { openCardGroups = []; }
  if (!Array.isArray(openCardGroups)) openCardGroups = [];
  function toggleCardGroup(folderId) {
    const i = openCardGroups.indexOf(folderId);
    if (i >= 0) openCardGroups.splice(i, 1); else openCardGroups.push(folderId);
    try { localStorage.setItem('kg_sidebar_card_open', JSON.stringify(openCardGroups)); } catch (e) { }
    renderSidebar();
  }

  function toggleFold(id) {
    const i = collapsed.indexOf(id);
    if (i >= 0) collapsed.splice(i, 1); else collapsed.push(id);
    try { localStorage.setItem('kg_sidebar_collapsed_v2', JSON.stringify(collapsed)); } catch (e) { }
    renderSidebar();
  }
  function togglePointState(id) {
    const i = openPoints.indexOf(id);
    if (i >= 0) openPoints.splice(i, 1); else openPoints.push(id);
    try { localStorage.setItem('kg_sidebar_open_points', JSON.stringify(openPoints)); } catch (e) { }
    renderSidebar();
  }

  tree.innerHTML = '';
  const processedOutlineIds = new Set();

  // ============ 1. 侧边栏小组件设置 ============
  let config = { errorBookPos: 'bottom', countdownPos: 'bottom', countdownSize: 'medium' };
  try {
    const saved = JSON.parse(localStorage.getItem('kg_sidebar_config'));
    if (saved) config = { ...config, ...saved };
  } catch (e) { }

  const createErrorBook = () => {
    const div = document.createElement('div');
    div.style.cssText = "margin-top: 16px; padding: 6px 10px; color: var(--danger); font-size: 12px; font-weight: 500; display: flex; align-items: center; gap: 6px; cursor: pointer; border-top: 1px solid rgba(0,0,0,.06); padding-top: 10px; opacity: 0.9; transition: background 0.2s;";
    div.onmouseenter = () => div.style.background = 'rgba(231, 76, 60, 0.05)';
    div.onmouseleave = () => div.style.background = 'transparent';
    div.innerHTML = '<span style="font-size: 12px;">❗</span> <span>错题本</span>';
    div.onclick = () => { navigate('#/error-book'); if (window.innerWidth < 1024) document.body.classList.remove('sidebar-open'); };
    return div;
  };

  const createCountdown = () => {
    const wrap = document.createElement('div');
    wrap.style.cssText = "margin-top: 10px; margin-bottom: 10px; padding: 0 6px;";
    try {
      const countdowns = JSON.parse(localStorage.getItem('kg_exam_countdowns') || '[]');
      countdowns.forEach(cd => {
        if (cd.isPinned === false) return;
        const diff = new Date(cd.date).getTime() - Date.now();
        if (diff > 0) {
          const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
          const item = document.createElement('div');
          const fSize = config.countdownSize === 'small' ? '11px' : config.countdownSize === 'large' ? '16px' : '13px';
          item.style.cssText = 'padding: 8px; background: rgba(142,202,230,.1); border-radius: 6px; margin-bottom: 6px; text-align: center; font-weight: 600; color: var(--primary-dark); font-size: ' + fSize + '; border: 1px solid rgba(142,202,230,.15);';
          item.innerHTML = '<div style="font-size: 10px; color: var(--text-2); margin-bottom: 2px; font-weight: 500;">' + cd.name + '</div><div>' + days + ' 天</div>';
          wrap.appendChild(item);
        }
      });
    } catch (e) { }
    return wrap;
  };

  if (config.errorBookPos === 'top') tree.appendChild(createErrorBook());
  if (config.countdownPos === 'top') tree.appendChild(createCountdown());

  // ============ 2. 文件夹树 ============
  const folderContainer = document.createElement('div');
  folderContainer.style.cssText = 'margin-top: 6px; padding: 0 4px;';

  const tasks = store.getTasks();
  const taskIds = new Set(tasks.map(t => t.id));

  const effectiveParent = (t) => {
    const p = t.parentId || null;
    return (p && taskIds.has(p)) ? p : null;
  };

  function pointsOfTask(taskId) {
    // 章节层已废弃：卡片直接归属文件夹，一次查询即可（也顺带减少列表渲染开销）
    return (store.getPoints(taskId) || []).filter(p => p && !p.deletedAt);
  }

  const seen = new Set();
  const INDENT = 6;

  // --- 渲染卡片/知识点行 ---
  const renderPointRow = (p, depth) => {
    // 在画卡片前，强制检查这张卡是否属于某个已折叠的大纲
    try {
      const allOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
      const collapsedState = JSON.parse(localStorage.getItem('kg_outline_collapsed_sidebar') || '[]');
      for (const outline of allOutlines) {
        // 只要当前大纲被折叠了
        if (collapsedState.includes(outline.id) || localStorage.getItem('kg_outline_collapsed_' + outline.id) === 'true') {
          // 且这张卡片属于这个大纲，直接罢工不画了
          const isInside = (outline.links || []).some(l =>
            (l.cardIds && l.cardIds.includes(p.id)) ||
            (l.startId === p.id) || (l.endId === p.id)
          );
          if (isInside) return;
        }
      }
    } catch (e) { }

    const hasExpl = !!(p.explanation && String(p.explanation).trim() !== '');
    const isOpen = openPoints.includes(p.id);

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:4px;padding:4px 6px;padding-left:' + (depth * INDENT + 12) + 'px;cursor:pointer;font-size:12px;color:var(--text-2);border-radius:4px;transition:all 0.15s;margin: 1px 0;background:transparent;';

    const iconChar = hasExpl ? (isOpen ? '▾' : '▸') : '·';
    const iconColor = hasExpl ? 'var(--primary)' : '#ccc';

    const foldIcon = document.createElement('span');
    foldIcon.style.cssText = 'width:10px;text-align:center;font-size:9px;color:' + iconColor + ';font-weight:bold;flex-shrink:0;';
    foldIcon.textContent = iconChar;

    const label = document.createElement('span');
    label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;';
    label.textContent = String(p.content || '').replace(/<[^>]+>/g, '').slice(0, 20);

    row.appendChild(foldIcon);
    row.appendChild(label);

    // 侧边栏不要选中/hover 灰底框（触屏点完会残留），只保留文字色变化
    row.onmouseenter = () => { row.style.color = 'var(--text)'; };
    row.onmouseleave = () => { row.style.color = 'var(--text-2)'; };

    row.onclick = (e) => {
      e.stopPropagation();
      if (hasExpl) { togglePointState(p.id); return; }
      navigate('#/edit-point/' + p.id);
      if (window.innerWidth < 1024) document.body.classList.remove('sidebar-open');
    };
    folderContainer.appendChild(row);

    if (hasExpl && isOpen) {
      const body = document.createElement('div');
      body.style.cssText = 'padding:2px 8px 6px ' + (depth * INDENT + 24) + 'px;font-size:11px;line-height:1.5;color:var(--text-2);white-space:normal;word-break:break-word;background:rgba(0,0,0,0.015);border-radius:0 0 4px 4px;margin-bottom:2px;';
      body.innerHTML = p.explanation;
      folderContainer.appendChild(body);
    }
  };

  // --- 渲染 PDF 文件行（与文件夹卡片同级） ---
  const renderPdfRow = (pdf, depth) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:3px;padding:0 3px;padding-left:' + (depth * INDENT + 12) + 'px;cursor:pointer;font-size:10px;line-height:1.1;color:var(--text-2);border-radius:3px;transition:all 0.15s;margin:0;background:transparent;';

    const pdfName = document.createElement('span');
    pdfName.textContent = pdf.name || '未命名 PDF';
    pdfName.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400;font-size:10px;line-height:1.1;color:var(--text-2);';

    row.appendChild(pdfName);

    row.title = (pdf.name || '未命名 PDF')
      + (pdf.pages ? ' · ' + pdf.pages + ' 页' : '')
      + (pdf.lastPage ? ' · 上次第 ' + pdf.lastPage + ' 页' : '');

    row.onmouseenter = () => { row.style.color = 'var(--text)'; };
    row.onmouseleave = () => { row.style.color = 'var(--text-2)'; };
    row.onclick = (e) => {
      e.stopPropagation();
      // 回到侧边栏所在的文件夹
      const back = encodeURIComponent('#/folder/' + (pdf.folderId || ''));
      navigate(`#/pdf-viewer/${pdf.pdfId}?folderId=${pdf.folderId || ''}&returnUrl=${back}`);
      if (window.innerWidth < 1024) document.body.classList.remove('sidebar-open');
    };

    folderContainer.appendChild(row);
  };

  const renderChildren = (parentId, depth) => {
    if (depth > 20) return;
    tasks.filter(t => effectiveParent(t) === parentId).forEach(t => renderNode(t, depth));
  };

  // --- 渲染文件夹节点 ---
  const renderNode = (task, depth) => {
    if (seen.has(task.id)) return;
    seen.add(task.id);

    const renderedPointIds = new Set();
    const handledOutlineIds = new Set();

    const isFolded = collapsed.includes(task.id);

    const myOutlines = (() => {
      try {
        const all = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
        const allIds = new Set(all.map(o => o.id));
        const pointsHere = new Set(pointsOfTask(task.id).map(p => p.id));
        // 过滤掉父级已经不存在的“孤儿大纲”（兼容 parentOutlineId）
        return all.filter(o => {
          const pid = o.parentId || o.parentOutlineId;
          if (pid && !allIds.has(pid)) return false;
          // 大纲对象本身没有归属字段，归属完全由「它引用的卡片属于哪个任务」决定。
          // 只保留：显式 taskId 等于本任务的，或引用了本任务卡片的。
          // 绝不能再写 `!o.taskId` 恒真分支——那会把所有文件夹的大纲串进每个文件夹。
          if (o.taskId && o.taskId === task.id) return true;
          return (o.links || []).some(l => {
            if (l.cardIds && l.cardIds.some(id => pointsHere.has(id))) return true;
            if (pointsHere.has(l.startId) || pointsHere.has(l.endId)) return true;
            return false;
          });
        });
      } catch (e) { return []; }
    })();

    const hasPoints = pointsOfTask(task.id).length > 0;
    const hasSub = tasks.some(t => effectiveParent(t) === task.id);
    // 本文件夹挂载的 PDF（只挂文件夹、不建卡片），侧边栏里与卡片同级展示
    const taskPdfs = (typeof store.getFolderPdfs === 'function' ? store.getFolderPdfs(task.id) : []) || [];
    const hasContent = hasSub || hasPoints || myOutlines.length > 0 || taskPdfs.length > 0;

    // 文件夹行
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:4px;padding:4px 6px;padding-left:' + (depth * INDENT) + 'px;cursor:pointer;font-size:13px;color:var(--text);border-radius:4px;transition:all 0.15s;margin: 1px 0;background:transparent;';
    // 侧边栏不要 hover 灰底框
    row.onmouseenter = () => { row.style.color = 'var(--text)'; };
    row.onmouseleave = () => { row.style.color = 'var(--text)'; };
    row.onclick = (e) => {
      e.stopPropagation();
      navigate('#/folder/' + task.id);
      if (window.innerWidth < 1024) document.body.classList.remove('sidebar-open');
    };

    const arrow = document.createElement('span');
    arrow.style.cssText = 'width:12px;text-align:center;color:var(--text-2);font-size:9px;user-select:none;flex-shrink:0;transition:transform 0.2s;';
    arrow.textContent = hasContent ? (isFolded ? '▸' : '▾') : '';
    arrow.onclick = (e) => { e.stopPropagation(); if (hasContent) toggleFold(task.id); };

    const folderIcon = document.createElement('span');
    folderIcon.textContent = '📁';
    folderIcon.style.cssText = 'font-size:12px;flex-shrink:0;margin-right:2px;';

    const name = document.createElement('span');
    name.textContent = task.name;
    name.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;';

    row.appendChild(arrow);
    row.appendChild(folderIcon);
    row.appendChild(name);
    folderContainer.appendChild(row);

    if (isFolded) return;

    // 渲染子文件夹
    renderChildren(task.id, depth + 1);

    const taskPoints = pointsOfTask(task.id);

    // ===== 卡片分组：📝 卡片（n），默认收起，行尾带 全选 / 全不选 =====
    const cardOpen = openCardGroups.includes(task.id);
    if (taskPoints.length > 0 || myOutlines.length > 0) {
      const cardHeader = document.createElement('div');
      cardHeader.style.cssText = 'display:flex;align-items:center;gap:3px;padding:2px 6px;padding-left:' + ((depth + 1) * INDENT + 12) + 'px;font-size:10px;font-weight:bold;color:var(--text-2);border-radius:4px;transition:all 0.15s;margin:1px 0;background:transparent;user-select:none;';
      cardHeader.onmouseenter = () => { cardHeader.style.background = 'rgba(0,0,0,0.04)'; };
      cardHeader.onmouseleave = () => { cardHeader.style.background = 'transparent'; };

      const cardArrow = document.createElement('span');
      cardArrow.style.cssText = 'width:10px;text-align:center;font-size:9px;color:#aaa;font-weight:bold;flex-shrink:0;';
      cardArrow.textContent = cardOpen ? '▾' : '▸';

      const cardTitle = document.createElement('span');
      cardTitle.textContent = '卡片（' + taskPoints.length + '）';
      cardTitle.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;';

      const toggleCard = (e) => { e.stopPropagation(); toggleCardGroup(task.id); };
      cardArrow.onclick = toggleCard;
      cardTitle.onclick = toggleCard;

      cardHeader.appendChild(cardArrow);
      cardHeader.appendChild(cardTitle);
      folderContainer.appendChild(cardHeader);
    }

    if (cardOpen) {

    // 收集被大纲收纳的卡片 ID
    const outlineCardIds = new Set();
    myOutlines.forEach(o => {
      (o.links || []).forEach(l => {
        if (l.cardIds && Array.isArray(l.cardIds)) {
          l.cardIds.forEach(id => outlineCardIds.add(id));
        } else {
          if (l.startType === 'point' && l.startId) outlineCardIds.add(l.startId);
          if (l.endType === 'point' && l.endId) outlineCardIds.add(l.endId);
        }
      });
    });

    // 画大纲头部
    const renderOutlineHeader = (outline, targetDepth) => {
      // 同时读取两个状态，只要有一个是折叠的，就判定为折叠
      let state = [];
      try { state = JSON.parse(localStorage.getItem('kg_outline_collapsed_sidebar') || '[]'); } catch (e) { }
      const isOutlineCollapsed = state.includes(outline.id) || localStorage.getItem('kg_outline_collapsed_' + outline.id) === 'true';

      const indentBox = document.createElement('div');
      indentBox.style.cssText = `padding-left: ${targetDepth * INDENT + 12}px; width: 100%; box-sizing: border-box;`;

      const outlineRow = document.createElement('div');
      outlineRow.style.cssText = 'display:flex;align-items:center;gap:4px;padding:4px 6px;cursor:pointer;font-size:12px;color:#B8860B;border-radius:4px;transition:all 0.15s;margin: 1px 0;background:transparent;font-weight:500;';
      outlineRow.onmouseenter = () => { outlineRow.style.background = 'rgba(255, 209, 102, 0.15)'; };
      outlineRow.onmouseleave = () => { outlineRow.style.background = 'transparent'; };

      const outlineArrow = document.createElement('span');
      outlineArrow.style.cssText = 'width:12px;text-align:center;color:#B8860B;font-size:9px;user-select:none;flex-shrink:0;';
      outlineArrow.textContent = isOutlineCollapsed ? '▸' : '▾';

      outlineArrow.onclick = (e) => {
        e.stopPropagation();

        // 同时切换侧边栏和主界面的状态
        let state = [];
        try { state = JSON.parse(localStorage.getItem('kg_outline_collapsed_sidebar') || '[]'); } catch (e) { }
        const set = new Set(state);

        let isNowCollapsed = false;
        if (set.has(outline.id)) {
          set.delete(outline.id);
          isNowCollapsed = false;
        } else {
          set.add(outline.id);
          isNowCollapsed = true;
        }
        localStorage.setItem('kg_outline_collapsed_sidebar', JSON.stringify([...set]));
        localStorage.setItem('kg_outline_collapsed_' + outline.id, isNowCollapsed ? 'true' : 'false');

        // 1. 刷新左侧侧边栏
        renderSidebar();

        // 2. 强制刷新右侧主界面
        if (typeof window.renderFolderGlobal === 'function') {
          window.renderFolderGlobal();
        } else if (typeof window.__currentFolderRefresh === 'function') {
          window.__currentFolderRefresh();
        } else {
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        }
      };

      const outlineName = document.createElement('span');
      outlineName.textContent = outline.text || '未命名大纲';
      outlineName.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

      outlineRow.appendChild(outlineArrow);
      outlineRow.appendChild(outlineName);

      outlineRow.onclick = (e) => {
        e.stopPropagation();
        navigate('#/folder/' + task.id);
        setTimeout(() => {
          const targetEl = document.getElementById('outline-inner-' + outline.id) || document.getElementById('outline-box-' + outline.id);
          if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetEl.style.transition = 'background 0.5s';
            targetEl.style.background = 'rgba(255, 209, 102, 0.5)';
            setTimeout(() => { targetEl.style.background = ''; }, 1500);
          }
        }, 300);
        if (window.innerWidth < 1024) document.body.classList.remove('sidebar-open');
      };

      indentBox.appendChild(outlineRow);
      folderContainer.appendChild(indentBox);
    };

    // 画大纲里的卡片
    const renderOutlineCards = (outline, targetDepth) => {
      let state = [];
      try { state = JSON.parse(localStorage.getItem('kg_outline_collapsed_sidebar') || '[]'); } catch (e) { }

      if (state.includes(outline.id) || localStorage.getItem('kg_outline_collapsed_' + outline.id) === 'true') return;

      const linkedIds = new Set();
      (outline.links || []).forEach(l => {
        if (l.cardIds && Array.isArray(l.cardIds)) {
          l.cardIds.forEach(id => linkedIds.add(id));
        } else {
          if (l.startType === 'point' && l.startId) linkedIds.add(l.startId);
          if (l.endType === 'point' && l.endId) linkedIds.add(l.endId);
        }
      });

      linkedIds.forEach(cardId => {
        const realCard = store.getPoint(cardId);
        // 必须同时满足：卡片存在、未被标记删除、未被渲染过
        if (realCard && !realCard.deletedAt && !renderedPointIds.has(realCard.id)) {
          renderedPointIds.add(realCard.id);
          renderPointRow(realCard, targetDepth);
        }
      });
    };

    // 2. 开始按顺序遍历卡片并渲染
    const renderedCardIds = new Set();

    // 2. 开始按顺序遍历卡片并渲染
    taskPoints.forEach(p => {
      // 如果这张卡片已经被渲染（无论是被父大纲、子大纲还是普通卡片），直接跳过
      if (renderedPointIds.has(p.id)) return;

      // 1. 找它是不是某个子大纲的“起点”
      const childOutline = myOutlines.find(o =>
        (o.links || []).some(l => l.startType === 'point' && l.startId === p.id)
      );

      // 2. 找它有没有“父大纲”
      const parentOutline = myOutlines.find(o =>
        (o.links || []).some(l =>
          (l.cardIds && l.cardIds.includes(p.id)) ||
          (l.startId === p.id) || (l.endId === p.id)
        )
      );

      // --- 情况 A：它是某个子大纲的起点 ---
      if (childOutline && !handledOutlineIds.has(childOutline.id)) {
        handledOutlineIds.add(childOutline.id);
        renderOutlineHeader(childOutline, depth + 1);

        // 渲染子大纲里的卡片（重点：渲染时直接塞入 renderedPointIds 集合）
                // 渲染子大纲里的卡片
        (childOutline.links || []).forEach(l => {
          if (l.cardIds && Array.isArray(l.cardIds)) {
            l.cardIds.forEach(id => {
              if (!renderedPointIds.has(id)) {
                const realCard = store.getPoint(id);
                if (realCard && !realCard.deletedAt) { 
                  renderedPointIds.add(id); 
                  renderPointRow(realCard, depth + 2);
                }
              }
            });
          } else {
            if (l.startId && !renderedPointIds.has(l.startId)) {
              const realCard = store.getPoint(l.startId);
              if (realCard && !realCard.deletedAt) {
                renderedPointIds.add(l.startId);
                renderPointRow(realCard, depth + 2);
              }
            }
            if (l.endId && !renderedPointIds.has(l.endId)) {
              const realCard = store.getPoint(l.endId);
              if (realCard && !realCard.deletedAt) {
                renderedPointIds.add(l.endId);
                renderPointRow(realCard, depth + 2);
              }
            }
          }
        });
        return;
      }

      // --- 情况 B：它是父大纲里的卡片，但父大纲还没画过 ---
      if (parentOutline && !handledOutlineIds.has(parentOutline.id) && parentOutline.id !== childOutline?.id) {
        handledOutlineIds.add(parentOutline.id);
        renderOutlineHeader(parentOutline, depth + 1);

                // 渲染父大纲里的卡片
        (parentOutline.links || []).forEach(l => {
          if (l.cardIds && Array.isArray(l.cardIds)) {
            l.cardIds.forEach(id => {
              if (!renderedPointIds.has(id)) {
                const realCard = store.getPoint(id);
                if (realCard && !realCard.deletedAt) {
                  renderedPointIds.add(id);
                  renderPointRow(realCard, depth + 2);
                }
              }
            });
          } else {
            if (l.startId && !renderedPointIds.has(l.startId)) {
              const realCard = store.getPoint(l.startId);
              if (realCard && !realCard.deletedAt) {
                renderedPointIds.add(l.startId);
                renderPointRow(realCard, depth + 2);
              }
            }
            if (l.endId && !renderedPointIds.has(l.endId)) {
              const realCard = store.getPoint(l.endId);
              if (realCard && !realCard.deletedAt) {
                renderedPointIds.add(l.endId);
                renderPointRow(realCard, depth + 2);
              }
            }
          }
        });
        return;
      }

      // --- 情况 C：它是普通卡片 ---
      if (!parentOutline && !childOutline) {
        renderedPointIds.add(p.id); // 标记已渲染
        renderPointRow(p, depth + 1);
      }
    });

    } // end if (cardOpen)

    // 本文件夹的 PDF：折叠成「📄 PDF（n）」分组，默认收起
    if (taskPdfs.length > 0) {
      const pdfOpen = openPdfGroups.includes(task.id);
      const pdfHeader = document.createElement('div');
      pdfHeader.style.cssText = 'display:flex;align-items:center;gap:4px;padding:2px 6px;padding-left:' + ((depth + 1) * INDENT + 12) + 'px;cursor:pointer;font-size:10px;font-weight:bold;color:var(--text-2);border-radius:4px;transition:all 0.15s;margin:1px 0;background:transparent;user-select:none;';
      pdfHeader.innerHTML = '<span style="width:10px;text-align:center;font-size:9px;color:#aaa;font-weight:bold;">'
        + (pdfOpen ? '▾' : '▸') + '</span><span>PDF（' + taskPdfs.length + '）</span>';
      pdfHeader.onmouseenter = () => { pdfHeader.style.background = 'rgba(0,0,0,0.04)'; };
      pdfHeader.onmouseleave = () => { pdfHeader.style.background = 'transparent'; };
      pdfHeader.onclick = (e) => { e.stopPropagation(); togglePdfGroup(task.id); };
      folderContainer.appendChild(pdfHeader);

      if (pdfOpen) taskPdfs.forEach(pdf => renderPdfRow(pdf, depth + 1));
    }
  };

  renderChildren(null, 0);

  // 补挂逻辑
  const taskMap = new Map(tasks.map(t => [t.id, t]));
  const inCycle = (t) => {
    let cur = t, guard = 0;
    while (effectiveParent(cur)) {
      cur = taskMap.get(effectiveParent(cur));
      if (!cur) return false;
      if (++guard > tasks.length + 1) return true;
    }
    return false;
  };
  tasks.filter(t => !seen.has(t.id) && inCycle(t)).forEach(t => renderNode(t, 0));

  if (tasks.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'margin-top:8px;padding:10px;text-align:center;font-size:11px;color:var(--text-2);background:rgba(0,0,0,0.02);border-radius:6px;border:1px dashed rgba(0,0,0,.08);';
    empty.textContent = '还没有文件夹';
    folderContainer.appendChild(empty);
  }

  if (config.errorBookPos === 'middle') tree.appendChild(createErrorBook());
  if (config.countdownPos === 'middle') tree.appendChild(createCountdown());

  tree.appendChild(folderContainer);

  if (config.errorBookPos === 'bottom') tree.appendChild(createErrorBook());
  if (config.countdownPos === 'bottom') tree.appendChild(createCountdown());
}

function openDueManager(due) {
  const selected = new Set();
  const list = el('div', { style: { maxHeight: '50vh', overflowY: 'auto', margin: '12px 0' } },
    due.map(p => {
      const ch = store.getTask(p.taskId || p.chapterId);
      return el('label', {
        style: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '8px', borderBottom: '1px solid rgba(0,0,0,.06)', cursor: 'pointer' },
      }, [
        el('input', {
          type: 'checkbox',
          onChange: (e) => { if (e.target.checked) selected.add(p.id); else selected.delete(p.id); },
        }),
        el('div', { style: { flex: '1' } }, [
          el('div', { style: { fontSize: '14px', fontWeight: '600' }, text: p.content.slice(0, 50) }),
          ch ? el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginTop: '2px' }, text: ch.name }) : null,
        ]),
      ]);
    })
  );

  const mask = el('div', { class: 'confirm-mask' }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '480px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' } }, [
      el('h3', { text: '管理今日待复习' }),
      el('p', { text: '勾选不想今天复习的知识点，选择处理方式', style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '8px' } }),
      list,
      el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px' } }, [
        el('div', { style: { display: 'flex', gap: '8px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '全选',
            onClick: () => {
              due.forEach(p => selected.add(p.id));
              list.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = true);
            },
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '全不选',
            onClick: () => {
              selected.clear();
              list.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);
            },
          }),
        ]),
        el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, [
          el('button', {
            class: 'btn btn-sm btn-primary', text: '今天跳过',
            onClick: () => {
              if (selected.size === 0) { alert('请先勾选'); return; }
              const tomorrow = new Date();
              tomorrow.setDate(tomorrow.getDate() + 1);
              tomorrow.setHours(0, 0, 0, 0);
              selected.forEach(id => store.snoozePoint(id, tomorrow.toISOString()));
              mask.remove();
              toastSuccess(`已跳过 ${selected.size} 个知识点，明天再出现`);
              renderHome();
            },
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '3 天后',
            onClick: () => {
              if (selected.size === 0) { alert('请先勾选'); return; }
              const d = new Date();
              d.setDate(d.getDate() + 3);
              d.setHours(0, 0, 0, 0);
              selected.forEach(id => store.snoozePoint(id, d.toISOString()));
              mask.remove();
              toastSuccess(`已推迟 ${selected.size} 个知识点 3 天`);
              renderHome();
            },
          }),
          (() => {
            const dayInput = el('input', { type: 'number', min: '1', max: '365', placeholder: '天数', style: { width: '60px', padding: '4px 6px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)', fontSize: '13px' } });
            const customBtn = el('button', {
              class: 'btn btn-sm btn-ghost', text: '推迟',
              onClick: () => {
                if (selected.size === 0) { alert('请先勾选'); return; }
                const days = parseInt(dayInput.value);
                if (!days || days < 1 || days > 365) { alert('请输入 1-365 之间的天数'); return; }
                const d = new Date();
                d.setDate(d.getDate() + days);
                d.setHours(0, 0, 0, 0);
                selected.forEach(id => store.snoozePoint(id, d.toISOString()));
                mask.remove();
                toastSuccess(`已推迟 ${selected.size} 个知识点 ${days} 天`);
                renderHome();
              }
            });
            return el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', background: 'var(--bg)', padding: '2px 6px', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)' } }, [dayInput, customBtn]);
          })(),
          el('button', {
            class: 'btn btn-sm btn-danger', text: '永久排除',
            onClick: () => {
              if (selected.size === 0) { alert('请先勾选'); return; }
              if (!confirm(`永久排除 ${selected.size} 个知识点，不再出现在待复习里？`)) return;
              selected.forEach(id => store.excludePoint(id));
              mask.remove();
              toastSuccess(`已排除 ${selected.size} 个知识点`);
              renderHome();
            },
          }),
        ]),
        el('div', { style: { textAlign: 'right' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => mask.remove() }),
        ]),
      ]),
    ]),
  ]);
  document.body.appendChild(mask);
}

function openCopyPasteModal() {
  const clipboardRaw = localStorage.getItem('kg_clipboard_copy');
  let clipboardName = '';
  if (clipboardRaw) {
    try {
      const data = JSON.parse(clipboardRaw);
      clipboardName = data.type === 'task' ? data.task.name : data.chapter.name;
    } catch { }
  }

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px' } }, [
      el('h3', { text: '📋 复制与粘贴' }),
      el('p', { style: { fontSize: '12px', color: 'var(--text-2)', margin: '8px 0 16px' }, text: '你可以复制当前任务列表里的某一个，或者把剪贴板里刚复制的内容粘贴出来。' }),
      el('button', {
        class: 'btn btn-primary', text: '📥 粘贴剪贴板内容', style: { width: '100%', marginBottom: '8px' },
        onClick: () => {
          if (!clipboardRaw) { alert('剪贴板为空'); return; }
          const res = store.pasteData();
          if (res.success) {
            toastSuccess(res.msg);
            mask.remove();
            if (multiSelectMode) { multiSelectMode = false; selectedIds.clear(); }
            renderHome();
          } else {
            alert(res.msg);
          }
        },
      }),
      clipboardName ? el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '16px', textAlign: 'center' }, text: `剪贴板当前内容：${clipboardName}` }) : null,
      el('div', { style: { borderTop: '1px solid rgba(0,0,0,.06)', paddingTop: '16px', marginTop: '8px' } }, [
        el('button', {
          class: 'btn btn-ghost', text: '📋 复制指定任务', style: { width: '100%' },
          onClick: () => {
            const tasks = store.getTasks();
            if (tasks.length === 0) { alert('没有任务可复制'); return; }
            const targetName = prompt('输入要复制的任务名称（需完全一致）：', tasks[0].name);
            if (!targetName) return;
            const target = tasks.find(t => t.name === targetName);
            if (target) {
              store.copyTask(target.id);
              toastSuccess(`已复制「${target.name}」`);
              mask.remove();
            } else {
              alert('未找到该名称的任务');
            }
          },
        }),
      ]),
      el('div', { style: { marginTop: '16px', textAlign: 'center' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', onClick: () => mask.remove() })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}

//补回了丢失的快速预览图片方法
async function openQuickImagePreview(imageIds, title) {
  if (!imageIds || imageIds.length === 0) return;
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, background: 'rgba(0,0,0,0.9)' } });
  const imgWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', padding: '20px', maxHeight: '80vh', overflowY: 'auto', justifyContent: 'center' } });
  mask.appendChild(el('h3', { text: title + ' - 附件预览', style: { color: '#fff', textAlign: 'center', marginTop: '20px' } }));
  mask.appendChild(imgWrap);
  for (const id of imageIds) {
    const rec = await dbGet('images', id);
    if (rec && (rec.annotatedBlob || rec.originalBlob)) {
      const url = URL.createObjectURL(rec.annotatedBlob || rec.originalBlob);
      imgWrap.appendChild(el('img', { src: url, style: { maxWidth: '100%', maxHeight: '60vh', borderRadius: '8px', objectFit: 'contain' }, onLoad: () => URL.revokeObjectURL(url) }));
    }
  }
  const closeBtn = el('button', { class: 'btn btn-primary', text: '关闭', style: { position: 'fixed', bottom: '30px', left: '50%', transform: 'translateX(-50%)' }, onClick: () => mask.remove() });
  mask.appendChild(closeBtn);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

//移入文件夹弹窗
function openMoveToFolderModal(selectedCardIds, onSuccess) {
  if (selectedCardIds.size === 0) return;

  const allFolders = store.getTasks();
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', display: 'flex', flexDirection: 'column' } }, [
    el('h3', { text: `移动 ${selectedCardIds.size} 张卡片` }),
    el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '请选择要移动到的文件夹：' }),
  ]);
  mask.appendChild(box);

  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '250px', overflowY: 'auto', marginBottom: '16px' } });

  if (allFolders.length === 0) {
    list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '12px' }, text: '暂无已有文件夹' }));
  } else {
    const folderContainer = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
    allFolders.forEach(folder => {
      folderContainer.appendChild(el('div', {
        style: { padding: '8px 12px', background: 'var(--bg)', borderRadius: '6px', cursor: 'pointer', border: '1px solid rgba(0,0,0,.04)', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' },
        onClick: () => executeMove(folder)
      }, [
        el('span', { text: '📁', style: { fontSize: '16px' } }),
        el('span', { text: folder.name, style: { fontWeight: '500' } })
      ]));
    });
    list.appendChild(folderContainer);
  }
  box.appendChild(list);

  // 底部操作区
  box.appendChild(el('div', { class: 'confirm-actions', style: { justifyContent: 'space-between' } }, [
    el('button', {
      class: 'btn btn-primary', text: '📁+ 新建文件夹并移入',
      onClick: () => {
        const newName = prompt('输入新文件夹名称：');
        if (!newName || !newName.trim()) return;
        const finalName = newName.trim();

        // 建文件夹
        const newTask = store.createTask({ name: finalName });
        executeMove(newTask);
      }
    }),
    el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
  ]));

  // 真正的执行移动逻辑
  function executeMove(targetTask) {
    // 章节层已废弃：直接移入目标文件夹
    selectedCardIds.forEach(id => {
      const pt = store.getPoint(id);
      if (pt) store.updatePoint(id, { taskId: targetTask.id });
    });

    toastSuccess(`已将 ${selectedCardIds.size} 张卡片移入「${targetTask.name}」`);
    mask.remove();

    // 清理状态并刷新
    selectedCardIds.clear();
    onSuccess();
  }

  document.body.appendChild(mask);
}

window.renderHomeGlobal = renderHome;

// 全局侧边栏刷新钩子：任意页面（含文件夹页）新建/移动文件夹后都能立即刷新侧栏
window.renderSidebarGlobal = renderSidebar;
window.renderSidebar = renderSidebar;
// 模块加载即渲染一次：保证当前不在首页时，侧边栏也读的是最新文件夹数据
setTimeout(function () { try { renderSidebar(); } catch (e) { } }, 0);
