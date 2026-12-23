import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { createSearchEngine } from '../utils/searchEngine.js';

export function renderSearch({ query }) {
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '🔍 搜索';
  document.getElementById('btn-back').classList.remove('hidden');
  document.getElementById('btn-back').onclick = () => history.back();

  // 1. 初始化搜索引擎并建索引
  const searchEngine = createSearchEngine();
  const allTasks = store.getTasks();
  const allPoints = store.getPoints();

  // 构建毫秒级索引（章节层已废弃，文件夹本身支持无限嵌套）
  searchEngine.buildIndex(allPoints, allTasks);

  // 2. 输入框
  const input = el('input', {
    type: 'search', placeholder: '毫秒级搜索文件夹、卡片内容…',
    value: query.q || '',
    style: { width: '100%', padding: '10px', fontSize: '16px', border: '1px solid rgba(0,0,0,.1)', borderRadius: '10px', marginBottom: '8px', outline: 'none' },
    onInput: debounce((e) => {
      // 这里我们不再跳转路由，而是直接在本地重绘结果，速度极快！
      renderResults(e.target.value);
      // 顺手更新一下 URL，刷新后不会丢
      history.replaceState(null, '', `#/search?q=${encodeURIComponent(e.target.value)}`);
    }, 150),
  });
  view.appendChild(input);

  const resultWrap = el('div');
  view.appendChild(resultWrap);

  // 4. 核心渲染函数（共用模块级渲染，归类/高亮/紧凑样式两处一致）
  function renderResults(keyword) {
    const q = (keyword || '').trim();
    if (!q) {
      resultWrap.innerHTML = '';
      resultWrap.appendChild(el('div', { class: 'empty' }, [
        el('div', { class: 'empty-icon', text: '🔍' }),
        el('div', { text: '输入关键词搜索' }),
      ]));
      return;
    }
    const start = performance.now();
    const results = searchEngine.search(q);
    const time = (performance.now() - start).toFixed(2);
    renderResultGroups(resultWrap, results, q, time);
  }

  // 初始渲染
  if (query.q) {
    renderResults(query.q);
  } else {
    renderResults('');
  }
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ===== 公共：高亮关键词 =====
function highlightText(text, keyword) {
  if (!keyword) return text;
  const safeText = String(text).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const safeKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return safeText.replace(new RegExp(`(${safeKeyword})`, 'gi'),
    `<mark style="background:#FFD166;color:#2B2D42;padding:0 2px;border-radius:2px;">$1</mark>`);
}

// ===== 公共：卡片归属路径（优先 taskId 文件夹，兼容 chapterId，含父级） =====
function pointPath(raw) {
  const p = raw || {};
  let folder = p.taskId ? store.getTask(p.taskId) : null;
  if (folder && !folder.deletedAt) {
    const names = [], seen = new Set();
    let cur = folder;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      names.unshift(cur.name || '未命名');
      cur = cur.parentId ? store.getTask(cur.parentId) : null;
    }
    return { text: '📁 ' + names.join(' / '), hash: `#/folder/${folder.id}` };
  }
  return { text: '📄 散落卡片', hash: null };
}

// ===== 公共：渲染结果列表（紧凑无缝，两处搜索共用） =====
function renderResultGroups(resultWrap, results, q, time, onPick, opts = {}) {
  resultWrap.innerHTML = '';
  if (!results || !results.length) {
    resultWrap.appendChild(el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', text: '🤔' }),
      el('div', { text: '没有找到相关内容' }),
    ]));
    return;
  }
  const go = (hash) => { if (typeof onPick === 'function') onPick(); navigate(hash); };
  const tasks = results.filter(r => r.type === 'task');
  const points = results.filter(r => r.type === 'point');
  const headStyle = { fontWeight: '600', fontSize: '12px', color: 'var(--text-2)', margin: '8px 0 2px' };
  const mkCard = (html, onClick) => {
    const c = el('div', {
      style: { padding: '7px 10px', marginBottom: '0', background: 'var(--card)', borderBottom: '1px solid rgba(0,0,0,.06)', cursor: 'pointer' },
      onClick
    });
    c.innerHTML = html;
    return c;
  };
  if (opts.showCount !== false) {
    resultWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--primary-dark)', marginBottom: '6px', fontWeight: '600' }, text: `共找到 ${results.length} 条结果（耗时 ${time} ms）` }));
  }

  if (tasks.length) {
    resultWrap.appendChild(el('div', { style: headStyle, text: `📁 文件夹（${tasks.length}）` }));
    tasks.forEach(t => resultWrap.appendChild(
      mkCard(`<div style="font-weight:600;font-size:13px;">${highlightText(t.title, q)}</div>`, () => go(`#/folder/${t.id}`))
    ));
  }
  if (points.length) {
    resultWrap.appendChild(el('div', { style: headStyle, text: `💡 卡片（${points.length}）` }));
    points.forEach(p => {
      const path = pointPath(p.raw);
      const raw = p.raw || {};
      const stripHtml = (s) => String(s || '').replace(/<[^>]+>/g, '').trim();
      const displayContent = stripHtml(p.title).slice(0, 100);
      // 解释若含关键词，截取命中处片段并显示，标明来自「解释」，让"搜到解释"可见
      const explText = stripHtml(raw.explanation);
      const lowerQ = q.toLowerCase();
      let explLine = '';
      if (explText && explText.toLowerCase().includes(lowerQ)) {
        const idx = explText.toLowerCase().indexOf(lowerQ);
        const from = Math.max(0, idx - 24);
        const to = Math.min(explText.length, idx + q.length + 40);
        const snippet = (from > 0 ? '…' : '') + explText.slice(from, to) + (to < explText.length ? '…' : '');
        explLine = `<div style="font-size:12px;color:var(--text-1);margin-top:3px;line-height:1.5;">` +
          `<span style="color:var(--primary-dark);font-weight:600;">解释：</span>${highlightText(snippet, q)}</div>`;
      }
      resultWrap.appendChild(mkCard(
        `<div style="font-weight:600;font-size:13px;white-space:pre-wrap;">${highlightText(displayContent, q)}</div>` +
        explLine +
        `<div style="font-size:11px;color:var(--text-2);margin-top:2px;">${path.text}</div>`,
        () => go(`#/edit-point/${p.id}?highlight=${encodeURIComponent(q)}`)
      ));
    });
  }
}

// ===== 文件夹内快捷搜索：搜索历史（全选/全不选/删除）+ 结果排序 =====
const FOLDER_SEARCH_HISTORY_KEY = 'kg_folder_search_history';
const FOLDER_SEARCH_SORT_KEY = 'kg_folder_search_sort';
const FOLDER_SEARCH_SORTS = [
  { id: 'relevance', text: '🔍 相关度 (默认)', desc: '按搜索引擎匹配顺序' },
  { id: 'name_asc', text: '🔤 名称 (拼音 A-Z)', desc: '标题拼音升序' },
  { id: 'name_desc', text: '🔤 名称 (拼音 Z-A)', desc: '标题拼音降序' },
  { id: 'createdAt_asc', text: '⏱️ 创建 (最旧优先)', desc: '最早创建的排前面' },
  { id: 'createdAt_desc', text: '⏱️ 创建 (最新优先)', desc: '最近创建的排前面' },
  { id: 'updatedAt_asc', text: '✏️ 修改 (最早优先)', desc: '最久没动过的排前面' },
  { id: 'updatedAt_desc', text: '✏️ 修改 (最近修改)', desc: '刚刚动过的排前面' },
];

function readFolderSearchHistory() {
  try {
    const a = JSON.parse(localStorage.getItem(FOLDER_SEARCH_HISTORY_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch (_) { return []; }
}
function writeFolderSearchHistory(list) {
  try { localStorage.setItem(FOLDER_SEARCH_HISTORY_KEY, JSON.stringify(list)); } catch (_) { }
}
function readFolderSearchSort() {
  try {
    const id = localStorage.getItem(FOLDER_SEARCH_SORT_KEY) || 'relevance';
    return FOLDER_SEARCH_SORTS.some(s => s.id === id) ? id : 'relevance';
  } catch (_) { return 'relevance'; }
}
function plainSearchTitle(s) {
  return String(s || '').replace(/<[^>]+>/g, '').trim();
}
function sortFolderSearchResults(results, sortId) {
  const list = results.map((r, i) => ({ r, i }));
  if (sortId === 'name_asc') {
    list.sort((a, b) => plainSearchTitle(a.r.title).localeCompare(plainSearchTitle(b.r.title), 'zh-CN') || a.i - b.i);
  } else if (sortId === 'name_desc') {
    list.sort((a, b) => plainSearchTitle(b.r.title).localeCompare(plainSearchTitle(a.r.title), 'zh-CN') || a.i - b.i);
  } else if (/^(createdAt|updatedAt)_(asc|desc)$/.test(sortId)) {
    const [field, dir] = sortId.split('_');
    const ts = (r) => {
      const v = r.raw && r.raw[field];
      const t = v ? new Date(v).getTime() : 0;
      return Number.isFinite(t) ? t : 0;
    };
    list.sort((a, b) => (dir === 'asc' ? ts(a.r) - ts(b.r) : ts(b.r) - ts(a.r)) || a.i - b.i);
  }
  return list.map(x => x.r);
}

// ===== 文件夹内快捷搜索：当前页弹窗，范围=本文件夹及所有子文件夹 =====
export function openFolderSearch(folderId, folderName) {
  const engine = createSearchEngine();
  const allTasks = store.getTasks();
  const ids = new Set([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    allTasks.forEach(t => {
      if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) { ids.add(t.id); changed = true; }
    });
  }
  const scopedTasks = allTasks.filter(t => ids.has(t.id));
  const scopedPoints = store.getPoints().filter(p =>
    !p.deletedAt && (ids.has(p.taskId) || ids.has(p.chapterId))
  );
  engine.buildIndex(scopedPoints, scopedTasks);

  let history = readFolderSearchHistory();
  let historyExpanded = true;
  let manageMode = false;
  let selectedHistory = new Set();
  let sortId = readFolderSearchSort();
  let lastQuery = '';

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '560px', width: '92%', padding: '14px' } });
  box.appendChild(el('div', { style: { fontWeight: '700', marginBottom: '10px' }, text: `🔍 在「${folderName || '当前文件夹'}」中搜索` }));
  const input = el('input', {
    type: 'search', placeholder: '搜索本文件夹内的文件夹和卡片…',
    style: { width: '100%', boxSizing: 'border-box', padding: '10px', fontSize: '15px', border: '1px solid rgba(0,0,0,.12)', borderRadius: '8px', outline: 'none' }
  });
  box.appendChild(input);

  // 搜索历史：点词直接搜索；管理态下点词勾选，支持全选 / 全不选 / 删除(n)
  const historyWrap = el('div', { style: { marginTop: '8px' } });
  box.appendChild(historyWrap);
  const miniBtn = (text, onClick, cls = 'btn btn-sm btn-ghost') => el('button', {
    class: cls, text,
    style: { fontSize: '10px', padding: '0 6px', height: '22px', minHeight: 'auto', lineHeight: '20px' },
    onClick
  });
  const renderHistory = () => {
    historyWrap.innerHTML = '';
    if (!history.length) {
      historyWrap.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-3)' }, text: '🕘 搜索历史：暂无（搜索后自动记录）' }));
      return;
    }
    const actions = historyExpanded ? [
      miniBtn(manageMode ? '完成' : '管理', () => { manageMode = !manageMode; selectedHistory.clear(); renderHistory(); }),
      miniBtn('全选', () => { manageMode = true; history.forEach(h => selectedHistory.add(h)); renderHistory(); }),
      miniBtn('全不选', () => { selectedHistory.clear(); renderHistory(); }),
      miniBtn(`删除(${selectedHistory.size})`, () => {
        if (!selectedHistory.size) return;
        history = history.filter(h => !selectedHistory.has(h));
        writeFolderSearchHistory(history);
        selectedHistory.clear();
        if (!history.length) manageMode = false;
        renderHistory();
      }, 'btn btn-sm btn-danger')
    ] : [];
    historyWrap.appendChild(el('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }
    }, [
      el('span', {
        style: { fontSize: '11px', fontWeight: '600', color: 'var(--text-2)', cursor: 'pointer', userSelect: 'none' },
        text: `🕘 搜索历史 (${history.length})`,
        onClick: () => { historyExpanded = !historyExpanded; renderHistory(); }
      }),
      el('span', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' } }, [
        miniBtn(historyExpanded ? '▴' : '▾', () => { historyExpanded = !historyExpanded; renderHistory(); }),
        ...actions
      ])
    ]));
    if (historyExpanded) {
      const list = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '110px', overflowY: 'auto' } });
      history.forEach(kw => {
        const isSel = selectedHistory.has(kw);
        list.appendChild(el('span', {
          class: 'tape-chip', text: kw,
          style: {
            fontSize: '11px', padding: '3px 9px', cursor: 'pointer', borderRadius: '20px',
            background: isSel ? 'rgba(239,71,111,.1)' : 'var(--bg)',
            border: isSel ? '1px solid var(--danger)' : '1px solid rgba(0,0,0,.08)',
            color: isSel ? 'var(--danger)' : 'var(--text)'
          },
          onClick: () => {
            if (manageMode) {
              if (isSel) selectedHistory.delete(kw); else selectedHistory.add(kw);
              renderHistory();
            } else {
              input.value = kw;
              render(kw);
            }
          }
        }));
      });
      historyWrap.appendChild(list);
    }
  };
  renderHistory();

  // 结果排序面板（参照「文件夹排序」样式）
  const openSortPicker = () => {
    const sm = el('div', { class: 'confirm-mask', style: { zIndex: 100000 } });
    const sb = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', width: '90%', padding: '14px' } });
    const close = () => sm.remove();
    sb.appendChild(el('h3', { text: '搜索结果排序', style: { marginTop: 0, marginBottom: '10px', fontSize: '15px', textAlign: 'center', color: 'var(--text-1)' } }));
    const list = el('div', { style: { maxHeight: '55vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: '2px' } });
    FOLDER_SEARCH_SORTS.forEach(opt => {
      const active = opt.id === sortId;
      list.appendChild(el('button', {
        class: 'btn btn-ghost',
        style: {
          width: '100%', justifyContent: 'center', alignItems: 'flex-start', flexDirection: 'column',
          padding: '6px 12px', border: active ? '1px solid var(--primary)' : '1px solid rgba(0,0,0,.06)',
          height: 'auto !important', minHeight: '44px', lineHeight: '1.4', boxSizing: 'border-box', borderRadius: '8px',
          background: active ? 'rgba(142,202,230,.14)' : 'var(--bg-card)'
        },
        onClick: () => {
          sortId = opt.id;
          try { localStorage.setItem(FOLDER_SEARCH_SORT_KEY, sortId); } catch (_) { }
          close();
          if (lastQuery) render(lastQuery);
        }
      }, [
        el('div', { text: opt.text, style: { fontSize: '14px', fontWeight: '600', color: 'var(--text-1)', marginBottom: '2px' } }),
        el('div', { text: opt.desc, style: { fontSize: '11px', color: 'var(--text-2)' } })
      ]));
    });
    sb.appendChild(list);
    sb.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { width: '100%', marginTop: '10px', height: '32px', fontSize: '13px' }, onClick: close }));
    sm.appendChild(sb);
    sm.addEventListener('click', (e) => { if (e.target === sm) close(); });
    document.body.appendChild(sm);
  };

  const resultWrap = el('div', { style: { maxHeight: '58vh', overflowY: 'auto', marginTop: '8px' } });
  box.appendChild(resultWrap);
  box.appendChild(el('div', { style: { textAlign: 'right', marginTop: '10px' } }, [
    el('button', { class: 'btn btn-ghost btn-sm', text: '关闭', onClick: () => mask.remove() })
  ]));
  const sortLabel = () => {
    const cur = FOLDER_SEARCH_SORTS.find(s => s.id === sortId);
    return cur ? cur.text.replace(/^\S+\s*/, '') : '排序';
  };
  const render = (kw) => {
    const q = (kw || '').trim();
    if (!q) { lastQuery = ''; resultWrap.innerHTML = ''; return; }
    if (history[0] !== q) {
      history = [q, ...history.filter(h => h !== q)].slice(0, 20);
      writeFolderSearchHistory(history);
      renderHistory();
    }
    const start = performance.now();
    const results = engine.search(q);
    const time = (performance.now() - start).toFixed(2);
    lastQuery = q;
    renderResultGroups(resultWrap, sortFolderSearchResults(results, sortId), q, time, () => mask.remove(), { showCount: false });
    const bar = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '6px', fontSize: '12px', color: 'var(--primary-dark)', fontWeight: '600' }
    }, [
      el('span', { text: `共找到 ${results.length} 条结果（耗时 ${time} ms）` }),
      miniBtn(`⇅ ${sortLabel()}`, openSortPicker)
    ]);
    resultWrap.insertBefore(bar, resultWrap.firstChild);
  };
  input.addEventListener('input', debounce((e) => render(e.target.value), 150));
  mask.appendChild(box);
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
  document.body.appendChild(mask);
  setTimeout(() => input.focus(), 60);
}
