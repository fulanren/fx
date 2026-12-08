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
  const allChapters = [];
  allTasks.forEach(t => allChapters.push(...store.getChapters(t.id)));
  const allPoints = store.getPoints();

  // 构建毫秒级索引
  searchEngine.buildIndex(allPoints, allTasks, allChapters);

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
  const ch = p.chapterId ? store.getChapter(p.chapterId) : null;
  if (ch && !ch.deletedAt) {
    const parent = ch.taskId ? store.getTask(ch.taskId) : null;
    return {
      text: '📁 ' + (parent ? (parent.name || '未命名') + ' / ' : '') + (ch.name || '未命名'),
      hash: `#/folder/${(parent && parent.id) || ch.id}`
    };
  }
  return { text: '📄 散落卡片', hash: null };
}

// ===== 公共：渲染结果列表（紧凑无缝，两处搜索共用） =====
function renderResultGroups(resultWrap, results, q, time, onPick) {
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
  const chapters = results.filter(r => r.type === 'chapter');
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
  resultWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--primary-dark)', marginBottom: '6px', fontWeight: '600' }, text: `共找到 ${results.length} 条结果（耗时 ${time} ms）` }));

  if (tasks.length) {
    resultWrap.appendChild(el('div', { style: headStyle, text: `📁 文件夹（${tasks.length}）` }));
    tasks.forEach(t => resultWrap.appendChild(
      mkCard(`<div style="font-weight:600;font-size:13px;">${highlightText(t.title, q)}</div>`, () => go(`#/folder/${t.id}`))
    ));
  }
  if (chapters.length) {
    resultWrap.appendChild(el('div', { style: headStyle, text: `📂 子文件夹（${chapters.length}）` }));
    chapters.forEach(c => resultWrap.appendChild(
      mkCard(`<div style="font-weight:600;font-size:13px;">${highlightText(c.title, q)}</div>`, () => go(`#/folder/${c.id}`))
    ));
  }
  if (points.length) {
    resultWrap.appendChild(el('div', { style: headStyle, text: `💡 卡片（${points.length}）` }));
    points.forEach(p => {
      const path = pointPath(p.raw);
      const displayContent = String(p.title || '').replace(/<[^>]+>/g, '').slice(0, 100);
      resultWrap.appendChild(mkCard(
        `<div style="font-weight:600;font-size:13px;white-space:pre-wrap;">${highlightText(displayContent, q)}</div>` +
        `<div style="font-size:11px;color:var(--text-2);margin-top:2px;">${path.text}</div>`,
        () => go(`#/edit-point/${p.id}?highlight=${encodeURIComponent(q)}`)
      ));
    });
  }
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
  const scopedChapters = [];
  scopedTasks.forEach(t => scopedChapters.push(...store.getChapters(t.id)));
  const chapterIds = new Set(scopedChapters.map(c => c.id));
  const scopedPoints = store.getPoints().filter(p =>
    !p.deletedAt && (ids.has(p.taskId) || chapterIds.has(p.chapterId))
  );
  engine.buildIndex(scopedPoints, scopedTasks, scopedChapters);

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const box = el('div', { class: 'confirm-box', style: { maxWidth: '560px', width: '92%', padding: '14px' } });
  box.appendChild(el('div', { style: { fontWeight: '700', marginBottom: '10px' }, text: `🔍 在「${folderName || '当前文件夹'}」中搜索` }));
  const input = el('input', {
    type: 'search', placeholder: '搜索本文件夹内的文件夹和卡片…',
    style: { width: '100%', boxSizing: 'border-box', padding: '10px', fontSize: '15px', border: '1px solid rgba(0,0,0,.12)', borderRadius: '8px', outline: 'none' }
  });
  box.appendChild(input);
  const resultWrap = el('div', { style: { maxHeight: '58vh', overflowY: 'auto', marginTop: '8px' } });
  box.appendChild(resultWrap);
  box.appendChild(el('div', { style: { textAlign: 'right', marginTop: '10px' } }, [
    el('button', { class: 'btn btn-ghost btn-sm', text: '关闭', onClick: () => mask.remove() })
  ]));
  const render = (kw) => {
    const q = (kw || '').trim();
    if (!q) { resultWrap.innerHTML = ''; return; }
    const start = performance.now();
    const results = engine.search(q);
    const time = (performance.now() - start).toFixed(2);
    renderResultGroups(resultWrap, results, q, time, () => mask.remove());
  };
  input.addEventListener('input', debounce((e) => render(e.target.value), 150));
  mask.appendChild(box);
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
  document.body.appendChild(mask);
  setTimeout(() => input.focus(), 60);
}
