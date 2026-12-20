import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { fmtDate, daysBetween } from '../utils/date.js';
import { confirmBox } from '../ui/confirm.js';
import { toastSuccess } from '../ui/toast.js';

// 章节层已废弃：历史条目统一按「文件夹」展示
const TYPE_LABEL = { task: '文件夹', chapter: '文件夹', point: '卡片', pdf: 'PDF', image: '图片', composite: '合成图', attachment: '附件', quiz: '刷题中心' };
function itemIcon(type, p) {
  if (type === 'quiz') return ({ fav: '⭐', question: '📝', folder: '📁' }[(p && p.kind)] || '🎯');
  return type === 'point' ? '📄' : (type === 'pdf' ? '📕' : (type === 'task' || type === 'chapter' ? '📁' : '🖼️'));
}

let multiMode = false;
const selected = new Set();
let searchKeyword = '';
let searchScope = 'all'; // 'all' | 'name' | 'type' | 'path'

// 回收站页面的全局折叠状态
let isPointListCollapsed = false;
let isTaskListCollapsed = false;
let expandedButtons = new Set();
let recycleSortType = 'deletedAt_desc'; // 记录当前排序方式，默认最新删除置顶
const expandedFolders = new Set(); // 回收站里展开查看内容的文件夹条目 id

/** 删除时间格式化到秒：YYYY-MM-DD HH:mm:ss */
function fmtDeletedTime(iso) {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const childSelected = new Map(); // 文件夹条目 id -> Set("kind:childId")
function childKey(ch) { return `${ch.kind}:${ch.id}`; }
function getChildSet(folderId) {
  if (!childSelected.has(folderId)) childSelected.set(folderId, new Set());
  return childSelected.get(folderId);
}

export function renderRecycle() {
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '回收站';
  document.getElementById('btn-back').classList.add('hidden');

  // 把历史逐题平铺的刷题中心删除项按分类合并成文件夹条目
  try { store.compactQuizRecycleFolders(); } catch (_) { }
  const bin = store.getRecycleBin();
  if (bin.length === 0) {
    view.appendChild(el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', text: '🗑️' }),
      el('div', { text: '回收站是空的' }),
      el('div', { text: '删除的内容会保留 30 天', style: { fontSize: '13px', marginTop: '8px' } }),
    ]));
    return;
  }

  // ===== 搜索过滤 =====
  const keyword = searchKeyword.trim().toLowerCase();
  const filtered = keyword ? bin.filter(item => {
    const p = item.payload || {};
    const name = (p.name || p.content || p.id || '').toLowerCase();
    const typeLabel = (TYPE_LABEL[item.type] || item.type || '').toLowerCase();
    const path = [p.folderName, p.pointName, p.entityName].filter(Boolean).join(' ').toLowerCase();

    switch (searchScope) {
      case 'name': return name.includes(keyword);
      case 'type': return typeLabel.includes(keyword);
      case 'path': return path.includes(keyword);
      default: return name.includes(keyword) || typeLabel.includes(keyword) || path.includes(keyword);
    }
  }) : bin;

  // ===== 顶部工具栏 =====
  const toolbar = el('div', {
    style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }
  });

  const scopeSelect = el('select', {
    value: searchScope,
    style: { padding: '5px 6px', fontSize: '12px', border: '1px solid var(--border)', borderRadius: '6px', background: 'var(--bg-1)', color: 'var(--text-1)', flexShrink: 0 },
    onChange: (e) => { searchScope = e.target.value; renderRecycle(); },
  }, [
    el('option', { value: 'all', text: '全部' }),
    el('option', { value: 'name', text: '名称' }),
    el('option', { value: 'type', text: '类型' }),
    el('option', { value: 'path', text: '路径' }),
  ]);
  toolbar.appendChild(scopeSelect);

  const searchInput = el('input', {
    type: 'text',
    placeholder: searchScope === 'all' ? '搜索名称/类型/路径...' :
      searchScope === 'name' ? '搜索名称...' :
        searchScope === 'type' ? '搜索类型...' : '搜索路径...',
    value: searchKeyword,
    style: { flex: '1', minWidth: '120px', maxWidth: '220px', padding: '5px 10px', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '6px', outline: 'none', background: 'var(--bg-1)', color: 'var(--text-1)' },
    onInput: (e) => {
      searchKeyword = e.target.value;
      renderRecycle();
      const input = document.querySelector('#view input[type="text"]');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    },
    onKeydown: (e) => {
      if (e.key === 'Enter') { e.preventDefault(); jumpToFirstMatch(); }
    },
  });
  toolbar.appendChild(searchInput);

  if (searchKeyword) {
    toolbar.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '✕', style: { padding: '4px 8px', flexShrink: 0 },
      onClick: () => { searchKeyword = ''; renderRecycle(); },
    }));
  }

  toolbar.appendChild(el('div', {
    style: { fontSize: '12px', color: 'var(--text-2)', flex: '1', minWidth: '0', textAlign: 'right' },
    text: multiMode ? `已选 ${selected.size} / ${filtered.length} 项` : (keyword ? `找到 ${filtered.length} / ${bin.length} 项` : `共 ${bin.length} 项`)
  }));

  if (multiMode) {
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '全选', onClick: () => { filtered.forEach(i => selected.add(i.id)); renderRecycle(); } }));
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', onClick: () => { selected.clear(); renderRecycle(); } }));
    toolbar.appendChild(el('button', {
      class: 'btn btn-sm btn-primary', text: '批量恢复',
      onClick: () => {
        if (selected.size === 0) { alert('请先勾选'); return; }
        selected.forEach(id => store.restoreRecycle(id));
        toastSuccess(`已恢复 ${selected.size} 项`);
        selected.clear(); multiMode = false; renderRecycle();
      },
    }));
    toolbar.appendChild(el('button', {
      class: 'btn btn-sm btn-danger', text: '批量删除',
      onClick: async () => {
        if (selected.size === 0) { alert('请先勾选'); return; }
        if (await confirmBox({ title: '批量删除', message: `彻底删除选中的 ${selected.size} 项？无法恢复`, danger: true, confirmText: '删除' })) {
          selected.forEach(id => store.purgeRecycle(id));
          toastSuccess(`已删除 ${selected.size} 项`);
          selected.clear(); multiMode = false; renderRecycle();
        }
      },
    }));
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '完成', onClick: () => { multiMode = false; selected.clear(); renderRecycle(); } }));
  } else {
    toolbar.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '☑ 批量',
      onClick: () => { multiMode = true; renderRecycle(); },
    }));

    // 排序按钮
    toolbar.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '⇅ 排序',
      style: { marginLeft: '6px' },
      onClick: () => {
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', width: '90%', padding: '16px' } });
        const close = () => mask.remove();

        const doSort = (type) => {
          recycleSortType = type;
          close();
          renderRecycle();
        };

        box.appendChild(el('h3', { text: '🗑️ 回收站排序', style: { marginTop: 0, marginBottom: '12px', fontSize: '15px', textAlign: 'center', color: 'var(--text-1)' } }));

        const options = [
          { id: 'deletedAt_desc', text: '⏱️ 删除 (最新优先)', desc: '刚删除的排前面' },
          { id: 'deletedAt_asc', text: '⏱️ 删除 (最旧优先)', desc: '快过期的排前面' },
          { id: 'name_asc', text: '🔤 名称 (拼音 A-Z)', desc: '拼音升序' },
          { id: 'name_desc', text: '🔤 名称 (拼音 Z-A)', desc: '拼音降序' },
          { id: 'size_desc', text: '📦 大小 (大 → 小)', desc: '字数最多的排前面' },
          { id: 'size_asc', text: '📦 大小 (小 → 大)', desc: '字数最少的排前面' },
          { id: 'count_desc', text: '🔢 数量 (多 → 少)', desc: '内容/子项数量最多的排前面' },
          { id: 'count_asc', text: '🔢 数量 (少 → 多)', desc: '内容/子项数量最少的排前面' },
          { id: 'createdAt_desc', text: '⏱️ 创建时间 (新 → 旧)', desc: '创建时间较新的排前面（无创建时间按删除时间）' },
          { id: 'createdAt_asc', text: '⏱️ 创建时间 (旧 → 新)', desc: '创建时间较旧的排前面（无创建时间按删除时间）' }
        ];

        const scrollWrap = el('div', { style: { maxHeight: '320px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: '2px' } });

        options.forEach(opt => {
          scrollWrap.appendChild(el('button', {
            class: 'btn btn-ghost',
            style: {
              width: '100%', justifyContent: 'center', alignItems: 'flex-start', flexDirection: 'column',
              padding: '6px 12px', border: '1px solid rgba(0,0,0,0.06)', height: 'auto !important', minHeight: '44px',
              lineHeight: '1.4', boxSizing: 'border-box', borderRadius: '8px', background: 'var(--bg-card)'
            },
            onClick: () => doSort(opt.id)
          }, [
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
    }));
  }
  view.appendChild(toolbar);

  // ===== 无搜索结果 =====
  if (filtered.length === 0) {
    view.appendChild(el('div', { class: 'empty', style: { padding: '30px 0' } }, [
      el('div', { class: 'empty-icon', text: '🔍' }),
      el('div', { text: `没有匹配"${searchKeyword}"的内容` }),
    ]));
    return;
  }

  // ===== 分组渲染 =====
  const groups = { quiz: [], task: [], chapter: [], point: [], pdf: [], image: [], composite: [], attachment: [] };
  filtered.forEach(i => { (groups[i.type] || (groups[i.type] = [])).push(i); });

  for (const [type, items] of Object.entries(groups)) {
    if (!items || items.length === 0) continue;

    const isCollapsed = (type === 'task' || type === 'chapter') ? isTaskListCollapsed : isPointListCollapsed;

    // 分组标题（可展收）+ 多选模式下本组全选/非全选
    const groupHead = el('div', {
      style: { display: 'flex', alignItems: 'center', cursor: 'pointer', padding: '8px 0', userSelect: 'none' },
      onClick: () => {
        if (type === 'task' || type === 'chapter') isTaskListCollapsed = !isTaskListCollapsed;
        else isPointListCollapsed = !isPointListCollapsed;
        renderRecycle();
      }
    }, [
      el('span', { text: isCollapsed ? '▸' : '▾', style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '6px' } }),
      el('span', { text: (TYPE_LABEL[type] || type) + `（${items.length}）`, style: { fontSize: '13px', fontWeight: '600', color: 'var(--text-2)' } })
    ]);

    if (multiMode) {
      const groupBtn = (text, onClick) => el('button', {
        class: 'btn btn-sm btn-ghost', text,
        style: { padding: '0 6px', height: '20px', minHeight: '20px', fontSize: '11px', marginLeft: '6px' },
        onClick: (e) => { e.stopPropagation(); onClick(); renderRecycle(); }
      });
      groupHead.appendChild(groupBtn('全选', () => items.forEach(i => selected.add(i.id))));
      groupHead.appendChild(groupBtn('非全选', () => items.forEach(i => selected.delete(i.id))));
    }
    view.appendChild(groupHead);

    if (!isCollapsed) {
      // 【核心排序应用】
      items.sort((a, b) => {
        if (recycleSortType === 'deletedAt_desc') return new Date(b.deletedAt || 0) - new Date(a.deletedAt || 0);
        if (recycleSortType === 'deletedAt_asc') return new Date(a.deletedAt || 0) - new Date(b.deletedAt || 0);
        if (recycleSortType === 'name_asc') {
          const na = (a.payload?.name || a.payload?.content || a.id || '');
          const nb = (b.payload?.name || b.payload?.content || b.id || '');
          return na.localeCompare(nb, 'zh-CN');
        }
        if (recycleSortType === 'name_desc') {
          const na = (a.payload?.name || a.payload?.content || a.id || '');
          const nb = (b.payload?.name || b.payload?.content || b.id || '');
          return nb.localeCompare(na, 'zh-CN');
        }
        if (recycleSortType === 'size_desc') {
          const sa = (a.payload?.content || '').length + (a.payload?.explanation || '').length;
          const sb = (b.payload?.content || '').length + (b.payload?.explanation || '').length;
          return sb - sa;
        }
        if (recycleSortType === 'size_asc') {
          const sa = (a.payload?.content || '').length + (a.payload?.explanation || '').length;
          const sb = (b.payload?.content || '').length + (b.payload?.explanation || '').length;
          return sa - sb;
        }
        if (recycleSortType === 'count_desc' || recycleSortType === 'count_asc') {
          const cnt = (it) => {
            try { return (store.getRecycleChildren(it.id) || []).length; } catch (_) { return 0; }
          };
          const n = cnt(a) - cnt(b);
          return recycleSortType === 'count_desc' ? -n : n;
        }
        if (recycleSortType === 'createdAt_desc' || recycleSortType === 'createdAt_asc') {
          const ts = (it) => {
            const p = it.payload || {};
            const raw = p.createdAt || p.date || it.createdAt || it.deletedAt || 0;
            const t = new Date(raw).getTime();
            return isNaN(t) ? 0 : t;
          };
          const n = ts(a) - ts(b);
          return recycleSortType === 'createdAt_desc' ? -n : n;
        }
        return 0;
      });

      items.forEach((item, index) => {
        const isExpanded = expandedButtons.has(item.id);
        const p = item.payload || {};
        // 刷题中心整体删除的分类（kind=folder）也像文件夹一样可展开内容，逐项恢复/彻底删除
        const isFolderType = !multiMode && (type === 'task' || type === 'chapter' || (type === 'quiz' && p.kind === 'folder'));
        const folderExpanded = isFolderType && expandedFolders.has(item.id);
        const childItems = isFolderType ? store.getRecycleChildren(item.id) : [];
        const isSelected = selected.has(item.id);

        const titleText = (p.name || p.content || p.id || '未命名').replace(/<[^>]+>/g, '').substring(0, 30);
        const diffDays = item.deletedAt ? Math.max(0, 30 - Math.floor((Date.now() - new Date(item.deletedAt).getTime()) / (1000 * 60 * 60 * 24))) : 30;

        const card = el('div', {
          style: {
            display: 'flex', alignItems: 'center',
            background: isSelected ? 'rgba(142, 202, 230, 0.15)' : 'var(--card)',
            padding: '6px 10px',
            borderRadius: '0px', // 彻底扁平
            border: 'none',
            // 底边加上极细的红线
            borderBottom: '1px solid rgba(239, 71, 111, 0.25)',
            marginBottom: '0px',
            boxShadow: 'none',
            cursor: multiMode ? 'pointer' : 'default',
            transition: 'background 0.2s'
          },
          onClick: () => {
            if (multiMode) {
              if (isSelected) selected.delete(item.id);
              else selected.add(item.id);
              renderRecycle();
            }
          }
        }, [
          // 左侧：图标 + 标题 (批量模式下显示复选框)
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flex: '1', minWidth: '0' } }, [
            multiMode ? el('input', {
              type: 'checkbox',
              checked: isSelected,
              style: { margin: 0, pointerEvents: 'none' },
              readOnly: true
            }) : el('span', { text: itemIcon(type, p), title: type === 'quiz' ? ({ fav: '收藏', question: '题目', folder: '分类' }[p.kind] || '刷题中心') : null, style: { fontSize: '14px', opacity: '0.6' } }),
            el('span', { text: titleText, style: { fontSize: '13px', color: 'var(--text-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
          ]),

          // 右侧操作区
          !multiMode ? el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: '1', minWidth: '0', marginLeft: '10px', justifyContent: 'flex-end' } }, [
            el('span', { text: `余 ${diffDays} 天`, style: { fontSize: '11px', color: 'var(--text-2)', marginRight: '4px', flexShrink: '0' } }),

            isFolderType ? el('button', {
              class: 'btn btn-sm btn-ghost',
              text: `${folderExpanded ? '▾' : '▸'} 内容(${childItems.length})`,
              style: { padding: '0 6px', height: '20px', minHeight: '20px', fontSize: '11px', color: 'var(--primary-dark)', flexShrink: '0' },
              onClick: (e) => {
                e.stopPropagation();
                if (folderExpanded) expandedFolders.delete(item.id);
                else expandedFolders.add(item.id);
                renderRecycle();
              }
            }) : null,

            isExpanded ? el('button', {
              class: 'btn btn-sm', text: '恢复',
              style: { background: 'rgba(142, 202, 230, 0.2)', color: 'var(--primary-dark)', height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '11px', borderRadius: '4px', border: 'none', flexShrink: '0' },
              onClick: (e) => { e.stopPropagation(); store.restoreRecycle(item.id); toastSuccess('已恢复'); renderRecycle(); }
            }) : null,
            isExpanded ? el('button', {
              class: 'btn btn-sm', text: '彻底删除',
              style: { background: 'rgba(239, 71, 111, 0.1)', color: 'var(--danger)', height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '11px', borderRadius: '4px', border: 'none', flexShrink: '0' },
              onClick: async (e) => {
                e.stopPropagation();
                if (await confirmBox({ title: '彻底删除', message: '无法恢复，确定删除？', danger: true, confirmText: '删除' })) {
                  store.purgeRecycle(item.id); toastSuccess('已删除'); renderRecycle();
                }
              }
            }) : null,

            // 删除时间放在三点展开后的操作区里（彻底删除按钮后面），精确到秒
            isExpanded ? el('span', {
              text: `删除于 ${fmtDeletedTime(item.deletedAt) || '未知'}`,
              title: `删除于 ${fmtDeletedTime(item.deletedAt) || '未知'}`,
              style: { fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap', flexShrink: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' }
            }) : null,

            el('button', {
              class: 'btn btn-sm btn-ghost', text: isExpanded ? '×' : '⋮',
              style: { width: '18px', height: '18px', minHeight: '18px', padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: isExpanded ? '12px' : '14px', color: 'var(--text-2)', borderRadius: '4px', flexShrink: '0' },
              onClick: (e) => {
                e.stopPropagation();
                if (isExpanded) expandedButtons.delete(item.id);
                else expandedButtons.add(item.id);
                renderRecycle();
              }
            })
          ]) : null
        ]);
        view.appendChild(card);

        // 展开后逐项恢复 / 彻底删除
        if (folderExpanded) {
          const childBox = el('div', { style: { padding: '4px 10px 8px 16px', background: 'var(--bg-1)', borderBottom: '1px solid rgba(239, 71, 111, 0.25)' } });
          if (childItems.length === 0) {
            childBox.appendChild(el('div', { text: '里面没有可恢复的内容', style: { fontSize: '12px', color: 'var(--text-2)', padding: '4px 0' } }));
          } else {
            const picked = getChildSet(item.id);
            const validKeys = new Set(childItems.map(childKey));
            for (const k of [...picked]) if (!validKeys.has(k)) picked.delete(k); // 已恢复/删除的子项不带残留勾选
            const miniBtn = (text, cls, color, bg, onClick) => el('button', {
              class: 'btn btn-sm ' + cls, text,
              style: { height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '11px', borderRadius: '4px', border: 'none', background: bg, color },
              onClick: (e) => { e.stopPropagation(); onClick(); }
            });

            childBox.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '2px 0 6px' } }, [
              miniBtn('全选', 'btn-ghost', 'var(--primary-dark)', 'rgba(142, 202, 230, 0.12)', () => {
                childItems.forEach(ch => picked.add(childKey(ch)));
                renderRecycle();
              }),
              miniBtn('非全选', 'btn-ghost', 'var(--text-2)', 'transparent', () => {
                picked.clear();
                renderRecycle();
              }),
              miniBtn('批量恢复', 'btn-primary', 'var(--primary-dark)', 'rgba(142, 202, 230, 0.2)', () => {
                if (picked.size === 0) { alert('请先勾选内容'); return; }
                let n = 0;
                picked.forEach(k => {
                  const sep = k.indexOf(':');
                  if (store.restoreRecycleChild(item.id, k.slice(0, sep), k.slice(sep + 1))) n++;
                });
                toastSuccess(`已恢复 ${n} 项`);
                picked.clear(); renderRecycle();
              }),
              miniBtn('批量删除', 'btn-danger', 'var(--danger)', 'rgba(239, 71, 111, 0.1)', async () => {
                if (picked.size === 0) { alert('请先勾选内容'); return; }
                if (!await confirmBox({ title: '彻底删除', message: `彻底删除选中的 ${picked.size} 项？无法恢复`, danger: true, confirmText: '删除' })) return;
                let n = 0;
                picked.forEach(k => {
                  const sep = k.indexOf(':');
                  if (store.purgeRecycleChild(item.id, k.slice(0, sep), k.slice(sep + 1))) n++;
                });
                toastSuccess(`已删除 ${n} 项`);
                picked.clear(); renderRecycle();
              }),
              el('span', { text: `已选 ${picked.size}/${childItems.length}`, style: { fontSize: '11px', color: 'var(--text-2)' } })
            ]));

            childItems.forEach(ch => {
              const key = childKey(ch);
              const isPicked = picked.has(key);
              const chIcon = ch.kind === 'point' ? '📄' : (ch.kind === 'pdf' ? '📕' : (ch.kind === 'quizQuestion' ? '📝' : '📁'));
              const chKindLabel = ch.kind === 'point' ? '卡片' : (ch.kind === 'pdf' ? 'PDF' : (ch.kind === 'quizQuestion' ? '题目' : (ch.kind === 'quizFolder' ? '分类' : '文件夹')));
              childBox.appendChild(el('div', {
                style: {
                  display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 0',
                  borderBottom: '1px solid rgba(0,0,0,0.05)', cursor: 'pointer',
                  background: isPicked ? 'rgba(142, 202, 230, 0.15)' : 'transparent'
                },
                onClick: (e) => {
                  if (e.target && e.target.tagName === 'BUTTON') return;
                  if (isPicked) picked.delete(key); else picked.add(key);
                  renderRecycle();
                }
              }, [
                el('input', { type: 'checkbox', checked: isPicked, readOnly: true, style: { margin: 0, pointerEvents: 'none' } }),
                el('span', { text: chIcon, style: { fontSize: '12px', flexShrink: '0' } }),
                el('span', { title: `${chKindLabel} · ${ch.name}`, text: ch.name, style: { flex: '1', minWidth: '0', fontSize: '12px', color: 'var(--text-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
                el('button', {
                  class: 'btn btn-sm', text: '恢复',
                  style: { background: 'rgba(142, 202, 230, 0.2)', color: 'var(--primary-dark)', height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '11px', borderRadius: '4px', border: 'none', flexShrink: '0' },
                  onClick: (e) => {
                    e.stopPropagation();
                    if (store.restoreRecycleChild(item.id, ch.kind, ch.id)) { toastSuccess('已恢复'); renderRecycle(); }
                    else alert('恢复失败，内容可能已变化');
                  }
                }),
                el('button', {
                  class: 'btn btn-sm', text: '彻底删除',
                  style: { background: 'rgba(239, 71, 111, 0.1)', color: 'var(--danger)', height: '20px', minHeight: '20px', padding: '0 6px', fontSize: '11px', borderRadius: '4px', border: 'none', flexShrink: '0' },
                  onClick: async (e) => {
                    e.stopPropagation();
                    if (await confirmBox({ title: '彻底删除', message: `「${ch.name}」将永久删除，无法恢复`, danger: true, confirmText: '删除' })) {
                      store.purgeRecycleChild(item.id, ch.kind, ch.id);
                      picked.delete(key);
                      toastSuccess('已删除'); renderRecycle();
                    }
                  }
                })
              ]));
            });
          }
          view.appendChild(childBox);
        }
      });
    }
  }

  // ===== 底部清空按钮 =====
  view.appendChild(el('div', { style: { marginTop: '16px', display: 'flex', gap: '8px' } }, [
    el('button', {
      class: 'btn btn-danger', text: '清空回收站', style: { flex: '1', height: '24px', minHeight: '24px', padding: '0', fontSize: '13px', borderRadius: '6px', background: 'rgba(239, 71, 111, 0.1)', color: 'var(--danger)', border: '1px solid rgba(239, 71, 111, 0.2)' },
      onClick: async () => {
        if (await confirmBox({ title: '清空回收站', message: '所有内容将永久删除，无法恢复', danger: true, confirmText: '清空' })) {
          store.emptyRecycle();
          toastSuccess('已清空');
          multiMode = false; selected.clear(); searchKeyword = ''; expandedButtons.clear(); expandedFolders.clear(); childSelected.clear();
          renderRecycle();
        }
      },
    }),
  ]));
}

// ===== 跳转到第一个匹配项 =====
function jumpToFirstMatch() {
  const keyword = searchKeyword.trim().toLowerCase();
  if (!keyword) return;

  // 找到第一个匹配的卡片 DOM
  const cards = document.querySelectorAll('#view .card[data-item-id]');
  for (const card of cards) {
    const title = (card.querySelector('.card-title')?.textContent || '').toLowerCase();
    const path = (card.querySelector('.card-path')?.textContent || '').toLowerCase();
    const typeText = (card.getAttribute('data-type') || '').toLowerCase();

    let match = false;
    switch (searchScope) {
      case 'name': match = title.includes(keyword); break;
      case 'type': match = typeText.includes(keyword); break;
      case 'path': match = path.includes(keyword); break;
      default: match = title.includes(keyword) || typeText.includes(keyword) || path.includes(keyword);
    }

    if (match) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // 高亮闪烁
      card.style.transition = 'background 0.3s';
      card.style.background = 'rgba(255, 200, 0, 0.3)';
      setTimeout(() => { card.style.background = ''; }, 1200);
      break;
    }
  }
}

function recycleCard(item) {
  const p = item.payload || {};

  let title = '';
  let pathInfo = '';
  let icon = '📄';

  if (item.type === 'image' || item.type === 'composite') {
    title = item.type === 'image' ? '图片文件' : '合成图片';
    icon = '🖼️';
    const pointName = (p.pointName || '未知卡片').replace(/<[^>]+>/g, '').slice(0, 30);
    const folderName = p.folderName ? p.folderName.replace(/<[^>]+>/g, '').slice(0, 20) : '';
    pathInfo = folderName ? `📂 ${folderName} › 📄 ${pointName}` : `📄 所属卡片：${pointName}`;
  } else if (item.type === 'attachment') {
    title = (p.attachment && (p.attachment.name || p.attachment.path)) || '未知附件';
    icon = '📎';
    const entityName = p.entityName ? p.entityName.replace(/<[^>]+>/g, '').slice(0, 30) : '';
    const folderName = p.folderName ? p.folderName.replace(/<[^>]+>/g, '').slice(0, 20) : '';
    pathInfo = folderName ? `📂 ${folderName} › 📎 ${entityName}` : (entityName ? `📄 所属卡片：${entityName}` : '');
  } else {
    title = p.name || p.content || p.id || '未知项目';
    icon = item.type === 'task' ? '📁' : (item.type === 'chapter' ? '📁' : '📄');
  }

  const remain = Math.max(0, 30 - daysBetween(item.deletedAt, new Date().toISOString()));

  return el('div', {
    class: 'card' + (selected.has(item.id) ? ' selected' : ''),
    'data-item-id': item.id,
    'data-type': TYPE_LABEL[item.type] || item.type,
    style: {
      cursor: 'default',
      display: 'flex',
      alignItems: 'center',
      padding: '6px 10px',
      gap: '8px',
      transition: 'background 0.2s'
    }
  }, [
    multiMode ? el('div', { class: 'select-box', style: { flexShrink: 0 } }, [
      el('input', {
        type: 'checkbox',
        checked: selected.has(item.id),
        onChange: (e) => {
          if (e.target.checked) selected.add(item.id);
          else selected.delete(item.id);
          renderRecycle();
        },
      }),
    ]) : null,

    el('div', {
      style: { fontSize: '20px', width: '28px', textAlign: 'center', flexShrink: 0 },
      text: icon
    }),

    el('div', { style: { flex: 1, minWidth: 0 } }, [
      el('div', {
        class: 'card-title',
        text: title,
        style: {
          fontSize: '14px', fontWeight: '600', color: 'var(--text-1)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', margin: 0
        }
      }),
      pathInfo ? el('div', {
        class: 'card-path',
        text: pathInfo,
        style: {
          fontSize: '12px', color: 'var(--text-2)', marginTop: '1px',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }
      }) : null,
      el('div', {
        class: 'card-meta',
        style: {
          display: 'flex', gap: '10px', alignItems: 'center', marginTop: '1px',
          fontSize: '12px', color: 'var(--text-3)'
        }
      }, [
        el('span', {
          text: `删除于 ${fmtDeletedTime(item.deletedAt) || '未知'}`
        }),
        el('span', {
          text: `剩余 ${remain} 天`,
          style: remain <= 3 ? { color: 'var(--danger)', fontWeight: '600' } : {}
        }),
      ]),
    ]),

    !multiMode ? el('div', {
      class: 'card-actions',
      style: { display: 'flex', gap: '6px', flexShrink: 0, marginLeft: '4px' }
    }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: '恢复',
        onClick: () => {
          try {
            const success = store.restoreRecycle(item.id);
            if (success) {
              toastSuccess('已恢复');
              renderRecycle();
            } else {
              alert('底层恢复失败：找不到此项目或数据已损坏');
            }
          } catch (err) {
            console.error("恢复过程中发生错误:", err);
            alert("恢复报错：" + err.message);
          }
        },
      }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: '彻底删除',
        onClick: async () => {
          if (await confirmBox({ title: '彻底删除', message: '删除后无法恢复', danger: true, confirmText: '删除' })) {
            store.purgeRecycle(item.id);
            toastSuccess('已删除');
            renderRecycle();
          }
        },
      }),
    ]) : null,
  ]);
}