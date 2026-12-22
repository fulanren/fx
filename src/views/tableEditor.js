// src/views/tableEditor.js
// 表格调整弹窗：把已有表格克隆出来，像 Excel 那样调整行列、样式、条件格式、
// 批量删除、拆分合并、组合分级等，确认后把 HTML 写回原富文本编辑器。
import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
// 读剪贴板：表格单元格粘贴直接带格式（不分纯文本/带格式，文字格式改用主工具栏）
import { readRichClipboard } from '../utils/richFormat.js';
// 对象格式桥接：让主工具栏的格式工具作用在单元格里选中的文字上
import { registerObjectEditor } from '../utils/objectEditBridge.js';
// Excel 表格粘贴：从选中格开始把多行多列数据铺进当前表格
import { detectExcelTable, fillGridIntoTable } from '../utils/excelPaste.js';

const CLASSES = ['kg-tbl-style-1', 'kg-tbl-style-2', 'kg-tbl-style-3', 'kg-tbl-style-4', 'kg-tbl-style-5', 'kg-tbl-style-6'];
const CELL_STYLES = [
  ['kg-cell-good', '好'], ['kg-cell-bad', '差'], ['kg-cell-neutral', '适中'],
  ['kg-cell-head', '标题'], ['kg-cell-warn', '警告'], ['kg-cell-link', '链接'],
];

function findTable(editor, explicit) {
  if (explicit && explicit.tagName === 'TABLE') return explicit;
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const n = sel.getRangeAt(0).startContainer;
      const t = (n.nodeType === 1 ? n : n.parentElement) && n.parentElement.closest('table.kg-ocr-table');
      if (t && (!editor || editor.contains(t))) return t;
    }
  } catch (_) { }
  return editor ? editor.querySelector('table.kg-ocr-table') : null;
}

/**
 * 打开表格调整弹窗。
 * @param {HTMLElement} editor 富文本编辑器
 * @param {HTMLTableElement} tableToEdit 可选，指定要编辑的表格
 */
export function openTableEditor(editor, tableToEdit) {
  const original = findTable(editor, tableToEdit);
  if (!original) { toastError('请先选中一张表格，或先识别出表格'); return; }
  // 直接在正文对象上编辑：不克隆、不弹窗，改动实时写回正文。
  const work = original;
  // 表格与关系图面板允许同时展开；只收起同一对象已打开的工具条，避免重复面板
  document.querySelectorAll('.kg-inline-editor-bar').forEach(b => {
    if (b._kgWork === work) { try { b._kgClose && b._kgClose(); } catch (_) { } }
  });
  try { window.__wbDeselectImage && window.__wbDeselectImage(); } catch (_) { }

  work.classList.add('kg-table-editing');

  // 实时生效：每次快照都派发 input，触发宿主自动保存草稿
  const notify = () => { try { editor && editor.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { } };
  // 把表格的每一次编辑并入卡片编辑器的全局撤销/重做历史（主工具栏 ↶/↷）。
  // 宿主 onInput 里的 800ms 防抖只能记一个合并快照，覆盖不到逐步操作与本地撤销/重做，
  // 因此这里在每次提交后立刻显式压一步全局历史。
  let _globalTimer = null;
  const recordGlobal = (immediate = true) => {
    const push = () => {
      _globalTimer = null;
      if (!editor) return;
      // notify() 派发的 input 会让宿主排一个 800ms 防抖历史；这里已显式压步，
      // 清掉它避免同一次编辑产生两个撤销步骤。
      try { if (window.__debouncedHistory) { clearTimeout(window.__debouncedHistory); window.__debouncedHistory = null; } } catch (_) { }
      try {
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal(editor);
      } catch (_) { }
    };
    if (immediate) { clearTimeout(_globalTimer); push(); }
    else { clearTimeout(_globalTimer); _globalTimer = setTimeout(push, 400); }
  };

  // 就地工具条：内联停靠在所在编辑框（「内容 / 文字解释」字样）下方，不再悬浮遮挡其他按钮。
  // 停靠区随文档流走，点「✓ 完成」时随 bar.remove() 一起收起、不占位置。
  const bar = el('div', { class: 'kg-inline-editor-bar', style: {
    background: 'var(--card, #fff)',
    border: '1px solid var(--border, #ddd)', borderRadius: '8px',
    padding: '4px 6px', marginTop: '4px', width: '100%',
    boxSizing: 'border-box',
  } });
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());
  // 把工具条插到编辑框所在的 .field 下方（紧跟「内容 / 文字解释」那一行）；
  // 找不到容器时兜底追加到编辑器后面，绝不再用 fixed 悬浮。
  const dockObjectBar = () => {
    if (!editor) return;
    const host = (typeof editor.closest === 'function' && editor.closest('.field')) || editor.parentElement;
    if (host && host !== bar.parentNode) host.appendChild(bar);
  };

  const hint = el('div', { style: { fontSize: '11px', color: 'var(--muted-foreground)', marginBottom: '4px', display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } });
  // 平板上没有 Ctrl/Shift 键，提供可切换的多选模式：开启后点单元格即追加/取消选择
  let multiMode = false;
  const selCount = el('span', { text: '', style: { fontWeight: '600', color: 'var(--primary, #2D7FD9)' } });
  const multiBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '☐ 多选模式',
    title: '平板上没有键盘时，先点这里开启多选，再逐个点选单元格；再点一次可关闭',
    onClick: () => {
      multiMode = !multiMode;
      multiBtn.textContent = multiMode ? '☑ 多选模式（开）' : '☐ 多选模式';
      multiBtn.classList.toggle('kg-tbl-multi-on', multiMode);
      selCount.textContent = selected.size ? '已选 ' + selected.size + ' 个' : (multiMode ? '已选 0 个' : '');
    }
  });
  hint.append(multiBtn, selCount, el('span', { text: '点选格·滑动框选·双击改字，改完点右上角「完成」' }));

  const history = [work.outerHTML];
  const future = [];
  let cellClipboard = null; // 单元格间复制粘贴的内部剪贴板（平板上无键盘也能用工具栏按钮）
  const selected = new Set();
  const keywordInput = el('input', { type: 'text', placeholder: '关键字', style: { width: '92px', padding: '3px 6px', border: '1px solid var(--border)', borderRadius: '5px' } });
  const replaceInput = el('input', { type: 'text', placeholder: '替换为', style: { width: '92px', padding: '3px 6px', border: '1px solid var(--border)', borderRadius: '5px' } });
  const sizeInput = el('input', { type: 'text', placeholder: '像素', style: { width: '54px', padding: '3px 6px', border: '1px solid var(--border)', borderRadius: '5px' } });

  const allCells = () => [...work.querySelectorAll('td,th')];
  // 合并单元格会导致各行列数不齐，r.cells[col] 可能取到 undefined；这里统一兜底，避免整条链路崩溃
  const textOf = (c) => ((c && c.textContent) || '').replace(/\s+/g, ' ').trim();
  const numOf = (c) => { const n = parseFloat(textOf(c).replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : null; };
  const rowOf = (c) => c.parentElement;
  const idxOf = (c) => [...rowOf(c).children].indexOf(c);
  const refresh = () => {
    allCells().forEach(c => { c.classList.toggle('kg-cell-selected', selected.has(c)); if (!c.getAttribute('contenteditable')) c.setAttribute('contenteditable', 'true'); });
    selCount.textContent = selected.size ? '已选 ' + selected.size + ' 个' : (multiMode ? '已选 0 个' : '');
  };
  const restore = (html) => {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = tpl.content.querySelector('table');
    if (!next) return;
    // 就地编辑：保持 work 节点身份（imgWidget 选中/工具浮层锚点都指向它），只替换内部内容与样式类
    work.innerHTML = next.innerHTML;
    CLASSES.forEach(c => work.classList.remove(c));
    CLASSES.forEach(c => { if (next.classList.contains(c)) work.classList.add(c); });
    work.classList.add('kg-table-editing');
    selected.clear();
    bind();
    refresh();
  };
  const snapshot = () => {
    // 缩放是临时视觉变换（transform），不写进正文/历史：取快照前临时移除，取完恢复
    const savedTransform = work.style.transform;
    if (savedTransform) work.style.removeProperty('transform');
    history.push(work.outerHTML);
    if (savedTransform) work.style.transform = savedTransform;
    future.length = 0; if (history.length > 60) history.shift(); notify();
  };
  const apply = (fn) => { snapshot(); try { fn(); refresh(); recordGlobal(); } catch (e) { history.pop(); toastError('操作失败：' + (e && e.message || e)); } };
  // history 存的是"每次操作前"的快照：撤销时把当前 DOM 状态压入 future，再回到上一快照；重做反之。
  const undo = () => {
    if (history.length < 2) { toastError('没有可撤销的操作'); return; }
    future.push(work.outerHTML);
    history.pop();
    restore(history[history.length - 1]);
    recordGlobal();
  };
  const redo = () => {
    if (!future.length) { toastError('没有可重做的操作'); return; }
    const html = future.pop();
    history.push(html);
    restore(html);
    recordGlobal();
  };
  const kw = () => keywordInput.value.trim();
  const px = () => Math.max(12, parseInt(sizeInput.value, 10) || 60);
  const selRows = () => [...new Set([...selected].map(rowOf))];
  const selCols = () => [...new Set([...selected].map(idxOf))];

  // 单元格内容读写（供复制/粘贴与工具栏按钮共用）
  const cellHtml = (c) => (c && c.innerHTML) || '';
  // fromCell=true 表示内容来自本编辑器单元格复制（保留格式）；外部粘贴只取纯文本，避免带入网页样式
  const writeCells = (html, targets, fromCell = true) => {
    if (!targets.length) return;
    apply(() => {
      const tpl = document.createElement('div');
      tpl.innerHTML = html;
      const hasTable = !!tpl.querySelector('table,tr,td,th');
      targets.forEach(c => {
        if (fromCell || hasTable) c.innerHTML = html;  // 单元格间复制：原样保留格式
        else c.textContent = tpl.textContent;          // 外部纯文本粘贴：只取文字
      });
      toastSuccess('已粘贴到 ' + targets.length + ' 个单元格');
    });
  };
  const copySelected = () => {
    const cs = [...selected];
    if (!cs.length) { toastError('请先选中要复制的单元格'); return false; }
    const html = cs.map(c => cellHtml(c)).join('');
    cellClipboard = { html, text: cs.map(c => textOf(c)).join('\t') };
    toastSuccess('已复制 ' + cs.length + ' 个单元格');
    return true;
  };
  // 粘贴：按上一版直接带格式粘贴（不分纯文本/带格式、不弹面板；Excel 保留底色/竖排/字号）
  const doPaste = async () => {
    const cs = [...selected];
    if (!cs.length) { toastError('请先选中要粘贴到的单元格'); return; }
    const { html: sh, text: st } = await readRichClipboard();
    // Excel 多行多列：从选中格（取第一个）开始铺开，自动补行补列
    const det = detectExcelTable(sh, st);
    if (det.kind === 'excel') {
      apply(() => {
        const n = fillGridIntoTable(work, det.grid, cs[0], { withFormat: true });
        toastSuccess('已粘贴 ' + det.grid.length + ' 行 Excel 数据（写入 ' + n + ' 格）');
      });
      refresh();
      return;
    }
    let html = sh || '';
    let fromCell = !!html;
    if (!html && cellClipboard) { html = cellClipboard.html; fromCell = true; }
    if (!html) html = st || '';
    if (!html) { toastError('剪贴板为空'); return; }
    writeCells(html, cs, fromCell);
  };
  const pasteSelected = () => doPaste();

  let dragSel = null;   // 拖拽框选状态
  let suppressClick = false; // 拖拽刚结束时抑制随后的 click，避免把整片选择清成单选
  const rectsOverlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
  const bind = () => {
    work.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const c = e.target.closest && e.target.closest('td,th');
      if (!c || !work.contains(c)) return;
      dragSel = { start: c, x: e.clientX, y: e.clientY, moved: false,
        additive: multiMode || e.ctrlKey || e.metaKey || e.shiftKey, base: new Set(selected) };
    });
    work.addEventListener('pointermove', (e) => {
      if (!dragSel) return;
      const dist = Math.hypot(e.clientX - dragSel.x, e.clientY - dragSel.y);
      if (!dragSel.moved && dist < 6) return; // 小于阈值视为点击，不框选
      dragSel.moved = true;
      e.preventDefault();
      // 以按下点到当前点的矩形框，选中所有与之相交的单元格（合并单元格按实际矩形判断）
      const box = {
        left: Math.min(dragSel.x, e.clientX), right: Math.max(dragSel.x, e.clientX),
        top: Math.min(dragSel.y, e.clientY), bottom: Math.max(dragSel.y, e.clientY),
      };
      if (!dragSel.additive) selected.clear();
      else { selected.clear(); dragSel.base.forEach(c => selected.add(c)); }
      allCells().forEach(c => { if (rectsOverlap(c.getBoundingClientRect(), box)) selected.add(c); });
      refresh();
    });
    const endDrag = () => {
      if (dragSel && dragSel.moved) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      dragSel = null;
    };
    work.addEventListener('pointerup', endDrag);
    work.addEventListener('pointercancel', endDrag);
    work.addEventListener('click', (e) => {
      if (suppressClick) return;
      const c = e.target.closest('td,th');
      if (!c || !work.contains(c)) return;
      e.preventDefault();
      // 多选模式（平板）或按住 Ctrl/Shift：逐个追加/取消；否则单选
      if (multiMode || e.ctrlKey || e.metaKey || e.shiftKey) { if (selected.has(c)) selected.delete(c); else selected.add(c); }
      else { selected.clear(); selected.add(c); }
      refresh();
    });
    work.addEventListener('input', () => { snapshot(); recordGlobal(false); });
    // Ctrl/Cmd + C / V：在选中单元格（而非正在编辑文字）时走单元格复制粘贴
    work.addEventListener('copy', (e) => {
      const sel = window.getSelection();
      const editingText = sel && !sel.isCollapsed && work.contains(sel.anchorNode) && sel.anchorNode !== work;
      if (editingText || !selected.size) return; // 正在选文字时交给浏览器原生复制
      if (!copySelected()) return;
      try {
        e.clipboardData.setData('text/plain', cellClipboard.text);
        e.clipboardData.setData('text/html', cellClipboard.html);
      } catch (_) { }
      e.preventDefault();
    });
    work.addEventListener('paste', (e) => {
      const sel = window.getSelection();
      const editingText = sel && !sel.isCollapsed && work.contains(sel.anchorNode) && sel.anchorNode !== work;
      if (editingText || !selected.size) return; // 正在单元格内编辑文字时交给浏览器原生粘贴
      e.preventDefault();
      let html = '', text = '';
      try {
        html = e.clipboardData.getData('text/html') || '';
        text = e.clipboardData.getData('text/plain') || '';
      } catch (_) { }
      // 系统剪贴板读不到时把事件里的数据临时塞进缓存，供 doPaste 读取
      if (html || text) {
        try { localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html, text, ts: Date.now() })); } catch (_) { }
      }
      doPaste();
    });
  };
  bind();

  const btn = (label, fn, title) => el('button', { class: 'btn btn-sm btn-ghost', text: label, title: title || label, onClick: fn });
  // 一行式工具栏：每组占一个主按钮，点它在下方就地展开一整行子功能（列表展开，不是悬浮下拉）
  const expandRow = el('div', { class: 'kg-tbl-expand-row kg-tbl-expand' });
  let activeTrigger = null;
  const closeMenus = () => {
    if (activeTrigger) { activeTrigger.classList.remove('active'); activeTrigger = null; }
    expandRow.classList.remove('open');
    expandRow.textContent = '';
  };
  bar.addEventListener('click', (e) => { if (!(e.target instanceof Element) || !e.target.closest('.kg-tbl-expand')) closeMenus(); });
  const group = (legend, buttons) => {
    const trigger = el('button', { class: 'btn btn-sm btn-ghost kg-tbl-expand-trigger kg-tbl-expand', text: legend, title: '展开「' + legend + '」的子功能' });
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeTrigger === trigger) { closeMenus(); return; }   // 再点一次收起
      closeMenus();
      activeTrigger = trigger;
      trigger.classList.add('active');
      buttons.forEach(b => expandRow.appendChild(b));           // 移入展开行，占据文档流
      expandRow.classList.add('open');
    });
    return trigger;
  };

  // ---------- 表格样式 / 单元格样式 ----------
  const styleBtns = CLASSES.map((cls, i) => btn(String(i + 1), () => apply(() => {
    CLASSES.forEach(c => work.classList.remove(c));
    work.classList.add(cls);
  }), '套用表格样式 ' + (i + 1)));
  const cellStyleBtns = CELL_STYLES.map(([cls, label]) => btn(label, () => apply(() => {
    if (!selected.size) return toastError('请先选中单元格');
    selected.forEach(c => { CELL_STYLES.forEach(x => c.classList.remove(x[0])); c.classList.add(cls); });
  })));

  // ---------- 条件格式 ----------
  const addRuleClasses = (fn) => apply(() => allCells().forEach(c => { c.classList.remove('kg-cf-hit', 'kg-cf-bar', 'kg-cf-scale', 'kg-cf-up', 'kg-cf-down'); fn(c); }));
  const cfBtns = [
    btn('突出显示', () => {
      const k = kw(); if (!k) return toastError('请先填关键字');
      addRuleClasses(c => { if (textOf(c).includes(k)) c.classList.add('kg-cf-hit'); });
    }, '突出显示包含关键字的单元格'),
    btn('数据条', () => {
      const vals = allCells().map(numOf).filter(v => v !== null);
      const max = Math.max(1, ...vals.map(Math.abs));
      addRuleClasses(c => { const v = numOf(c); if (v !== null) { c.style.setProperty('--kg-bar', Math.min(100, Math.round(Math.abs(v) / max * 100)) + '%'); c.classList.add('kg-cf-bar'); } });
    }),
    btn('色阶', () => {
      const vals = allCells().map(numOf).filter(v => v !== null);
      const max = Math.max(1, ...vals.map(Math.abs));
      addRuleClasses(c => { const v = numOf(c); if (v !== null) { c.style.setProperty('--kg-scale', Math.min(1, Math.abs(v) / max).toFixed(2)); c.classList.add('kg-cf-scale'); } });
    }),
    btn('图标集', () => {
      const vals = allCells().map(numOf).filter(v => v !== null);
      const avg = vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
      addRuleClasses(c => { const v = numOf(c); if (v !== null) { c.classList.add(v >= avg ? 'kg-cf-up' : 'kg-cf-down'); } });
    }),
    btn('清除规则', () => apply(() => allCells().forEach(c => {
      c.classList.remove('kg-cf-hit', 'kg-cf-bar', 'kg-cf-scale', 'kg-cf-up', 'kg-cf-down');
      c.style.removeProperty('--kg-bar'); c.style.removeProperty('--kg-scale');
    }))),
  ];

  // ---------- 插入 / 删除 ----------
  // 插入行时按参考行的单元格数补齐 <td>（含 colspan），否则空 <tr> 没有高度、看起来像没反应
  const insertRowLike = (atIndex, refRow) => {
    const nr = work.insertRow(atIndex);
    const cols = refRow ? [...refRow.cells].reduce((n, c) => n + (c.colSpan || 1), 0) : Math.max(1, work.rows[0] ? work.rows[0].cells.length : 1);
    for (let i = 0; i < cols; i++) nr.insertCell();
    return nr;
  };
  const insertBtns = [
    btn('行上方', () => apply(() => { const r = selRows()[0] || work.rows[0]; if (r) insertRowLike(r.rowIndex, r); })),
    btn('行下方', () => apply(() => { const r = selRows()[0] || work.rows[work.rows.length - 1]; if (r) insertRowLike(r.rowIndex + 1, r); })),
    btn('列左侧', () => apply(() => { const c = idxOf([...selected][0] || work.rows[0].cells[0]); [...work.rows].forEach(r => r.insertCell(Math.min(c, r.cells.length))); })),
    btn('列右侧', () => apply(() => { const c = idxOf([...selected][0] || work.rows[0].cells[0]); [...work.rows].forEach(r => r.insertCell(Math.min(c + 1, r.cells.length))); })),
  ];
  const deleteBtns = [
    btn('单元格', () => {
      if (!selected.size) return toastError('请先选中要清空的单元格');
      apply(() => { selected.forEach(c => { c.innerHTML = ''; }); toastSuccess('已清空 ' + selected.size + ' 个单元格'); });
    }),
    btn('行', () => {
      const rows = selRows(); if (!rows.length) return toastError('请先选中要删除的行');
      apply(() => { rows.forEach(r => r.remove()); selected.clear(); toastSuccess('已删除 ' + rows.length + ' 行'); });
    }),
    btn('列', () => {
      const cols = selCols(); if (!cols.length) return toastError('请先选中要删除的列');
      apply(() => { cols.sort((a, b) => b - a).forEach(i => [...work.rows].forEach(r => { if (r.cells[i]) r.cells[i].remove(); })); selected.clear(); toastSuccess('已删除 ' + cols.length + ' 列'); });
    }),
  ];

  // ---------- 格式 ----------
  const formatBtns = [
    btn('行高', () => apply(() => selRows().forEach(r => { r.style.height = px() + 'px'; }))),
    btn('列宽', () => apply(() => selCols().forEach(i => [...work.rows].forEach(r => { if (r.cells[i]) r.cells[i].style.width = px() + 'px'; })))),
    btn('自动调整', () => apply(() => allCells().forEach(c => { c.style.removeProperty('width'); [...work.rows].forEach(r => r.style.removeProperty('height')); }))),
    btn('默认宽度', () => apply(() => allCells().forEach(c => c.style.removeProperty('width')))),
    btn('隐藏', () => apply(() => { selRows().forEach(r => r.classList.add('kg-hidden-row')); selCols().forEach(i => [...work.rows].forEach(r => { if (r.cells[i]) r.cells[i].classList.add('kg-hidden-col'); })); })),
    btn('取消隐藏', () => apply(() => allCells().forEach(c => c.classList.remove('kg-hidden-col')) && [...work.rows].forEach(r => r.classList.remove('kg-hidden-row')))),
  ];

  // ---------- 编辑 ----------
  const editBtns = [
    btn('自动求和', () => apply(() => {
      const col = selCols()[0]; if (col === undefined) return toastError('请先选中一列中的单元格');
      const sum = [...work.rows].reduce((s, r) => s + (numOf(r.cells[col]) || 0), 0);
      const r = insertRowLike(work.rows.length, work.rows[work.rows.length - 1]);
      r.cells[0].textContent = '合计';
      if (r.cells[1]) r.cells[1].textContent = String(sum); else r.insertCell().textContent = String(sum);
    })),
    btn('向下填充', () => apply(() => {
      const col = selCols()[0]; if (col === undefined) return;
      const first = [...selected].find(c => idxOf(c) === col); if (!first) return;
      const t = textOf(first);
      [...work.rows].forEach(r => { if (r.cells[col]) r.cells[col].textContent = t; });
    })),
    btn('清除', () => apply(() => selected.forEach(c => { c.textContent = ''; }))),
    btn('升序', () => apply(() => { const col = selCols()[0]; if (col !== undefined) sortRows(col, true); })),
    btn('降序', () => apply(() => { const col = selCols()[0]; if (col !== undefined) sortRows(col, false); })),
    btn('查找替换', () => apply(() => {
      const k = kw(); if (!k) return toastError('请先填关键字');
      const to = replaceInput.value;
      allCells().forEach(c => { if (textOf(c).includes(k)) c.textContent = textOf(c).split(k).join(to); });
    })),
  ];
  function sortRows(col, asc) {
    const body = work.tBodies[0] ? [...work.tBodies[0].rows] : [...work.rows];
    if (!body.length) return;
    body.sort((a, b) => {
      const x = textOf(a.cells[col] || document.createElement('td'));
      const y = textOf(b.cells[col] || document.createElement('td'));
      return (x.localeCompare(y, 'zh-CN')) * (asc ? 1 : -1);
    });
    body.forEach(r => work.tBodies[0] ? work.tBodies[0].appendChild(r) : work.appendChild(r));
  }

  // ---------- 批量删除 ----------
  const batchBtns = [
    btn('空行', () => apply(() => [...work.rows].filter(r => ![...r.cells].some(c => textOf(c))).forEach(r => r.remove()))),
    btn('空列', () => apply(() => {
      for (let i = work.rows[0].cells.length - 1; i >= 0; i--) {
        if (![...work.rows].some(r => r.cells[i] && textOf(r.cells[i]))) [...work.rows].forEach(r => { if (r.cells[i]) r.cells[i].remove(); });
      }
    })),
    btn('空格', () => apply(() => allCells().forEach(c => { c.textContent = textOf(c).replace(/\s+/g, ' '); }))),
    btn('文本', () => {
      const k = kw(); if (!k) return toastError('请先填关键字');
      if (!selected.size) return toastError('请先选中要清除文本的单元格');
      apply(() => { let n = 0; selected.forEach(c => { if (textOf(c).includes(k)) { c.textContent = ''; n++; } }); toastSuccess(n ? ('已清除 ' + n + ' 个单元格的文本') : '选中的单元格中没有匹配「' + k + '」的文本'); });
    }),
    btn('批注', () => apply(() => allCells().forEach(c => c.removeAttribute('title')))),
    btn('超链接', () => apply(() => allCells().forEach(c => c.querySelectorAll('a').forEach(a => a.replaceWith(document.createTextNode(a.textContent)))))),
    btn('0值', () => apply(() => allCells().forEach(c => { if (numOf(c) === 0) c.textContent = ''; }))),
    btn('非数字', () => apply(() => allCells().forEach(c => { if (textOf(c) && numOf(c) === null) c.textContent = ''; }))),
    btn('撤销', undo),
    btn('重做', redo),
  ];

  // ---------- 拆分合并 / 组合分级 ----------
  const mergeBtns = [
    btn('合并单元格', () => apply(() => {
      // 按表格阅读顺序（先行后列）排序：左上角作为合并起点，内容顺序也自然
      const cs = [...selected].sort((a, b) => {
        const ra = a.parentElement.rowIndex, rb = b.parentElement.rowIndex;
        return ra === rb ? idxOf(a) - idxOf(b) : ra - rb;
      });
      if (cs.length < 2) return toastError('请选中多个单元格');
      const first = cs[0], rowspan = selRows().length, colspan = selCols().length;
      // 合并时把各单元格内容一并合入（直接相连、不换行），不再丢失其它格子的文字
      const parts = cs.map(c => (c.innerHTML || '').trim()).filter(Boolean);
      first.innerHTML = parts.join('');
      first.colSpan = Math.max(1, colspan); first.rowSpan = Math.max(1, rowspan);
      cs.slice(1).forEach(c => c.remove());
      selected.clear(); selected.add(first);
    }), '把选中单元格的内容按阅读顺序直接相连合并到一个单元格（不换行）'),
    btn('拆分单元格', () => apply(() => selected.forEach(c => {
      const span = c.colSpan || 1;
      c.colSpan = 1; c.rowSpan = 1;
      for (let i = 1; i < span; i++) c.parentElement.insertCell(idxOf(c) + i);
    }))),
    btn('按关键字拆行', () => apply(() => {
      const k = kw(); if (!k) return toastError('请先填关键字');
      const col = selCols()[0]; if (col === undefined) return toastError('请先选中一列');
      [...work.rows].forEach(r => {
        const c = r.cells[col]; if (!c || !textOf(c).includes(k)) return;
        textOf(c).split(k).filter(Boolean).forEach((part, i) => {
          const nr = work.insertRow(r.rowIndex + i);
          const nc = nr.insertCell(0); nc.textContent = part;
          [...r.cells].slice(1).forEach(x => { const cc = nr.insertCell(); cc.textContent = textOf(x); });
        });
        r.remove();
      });
    })),
    btn('合并相同列', () => apply(() => {
      const col = selCols()[0]; if (col === undefined) return toastError('请先选中一列');
      const rows = [...work.rows];
      for (let i = rows.length - 1; i > 0; i--) {
        const a = rows[i], b = rows[i - 1];
        if (a.cells[col] && b.cells[col] && textOf(a.cells[col]) === textOf(b.cells[col])) {
          [...a.cells].slice(col + 1).forEach((c, k) => { if (b.cells[col + 1 + k]) b.cells[col + 1 + k].textContent += ' ' + textOf(c); });
          a.remove();
        }
      }
    })),
  ];
  const groupBtns = [
    btn('组合', () => apply(() => selRows().forEach(r => r.classList.add('kg-group-row')))),
    btn('取消组合', () => apply(() => [...work.rows].forEach(r => r.classList.remove('kg-group-row')))),
    btn('分类汇总', () => apply(() => {
      const rows = selRows(); if (!rows.length) return toastError('请先选中要汇总的行');
      const last = rows[rows.length - 1];
      const r = work.insertRow(last.rowIndex + 1);
      const c = r.insertCell(0); c.textContent = '汇总（' + rows.length + ' 行）';
      const c2 = r.insertCell(1); c2.textContent = rows.map(x => numOf(x.cells[1])).filter(v => v !== null).reduce((s, v) => s + v, 0) || '';
      r.classList.add('kg-summary-row');
    })),
    btn('分级显示', () => apply(() => work.classList.toggle('kg-outline-collapsed'))),
  ];

  const toolbar = el('div', { class: 'kg-tbl-toolbar' }, [
    group('套用表格格式', styleBtns),
    group('单元格样式', cellStyleBtns),
    group('条件格式', cfBtns),
    group('插入', insertBtns),
    group('删除', deleteBtns),
    group('格式', formatBtns),
    group('编辑', editBtns),
    group('批量删除', batchBtns),
    group('拆分合并表格', mergeBtns),
    group('组合 / 分级', groupBtns),
    // 最右侧常驻复制/粘贴/撤销/重做（不依赖展开任何分组，功能内随时可用；平板上无键盘也能复制粘贴）
    el('div', { class: 'kg-tbl-history', style: { display: 'flex', gap: '3px', flex: '0 0 auto', paddingLeft: '4px', borderLeft: '1px solid var(--border)', marginLeft: '2px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost kg-tbl-copy', text: '⧉ 复制', title: '复制选中单元格的内容（Ctrl/Cmd+C）', onClick: copySelected }),
      el('button', { class: 'btn btn-sm btn-ghost kg-tbl-paste', text: '📋 粘贴', title: '从选中格开始粘贴复制的内容或 Excel 多行数据（Ctrl/Cmd+V）', onClick: pasteSelected }),
      el('button', { class: 'btn btn-sm btn-ghost kg-tbl-undo', text: '↶ 撤销', title: '撤销上一步操作', onClick: undo }),
      el('button', { class: 'btn btn-sm btn-ghost kg-tbl-redo', text: '↷ 重做', title: '重做刚撤销的操作', onClick: redo }),
    ]),
  ]);

  const inputBar = el('div', { style: { display: 'flex', gap: '5px', alignItems: 'center', marginBottom: '4px', fontSize: '11px', flexWrap: 'wrap' } }, [
    el('span', { text: '字/换/px：' }), keywordInput, replaceInput, sizeInput,
  ]);

  // ---------- 桥接主工具栏：格式工具直接作用于单元格里选中的文字 ----------
  // 不再单独列一排格式工具，改用卡片编辑页主工具栏那排；这里只负责快照 / 刷新 /
  // 主题底色（给选中的单元格上底色），格式本身由 execCommand 作用于嵌套选区。
  const unregisterBridge = registerObjectEditor({
    root: work,
    beforeFormat: () => snapshot(),
    afterFormat: () => { refresh(); recordGlobal(); },
    themeColor: (color) => {
      let targets = [...selected];
      if (!targets.length) {
        const sel = window.getSelection();
        let n = sel && sel.anchorNode;
        if (n && n.nodeType === Node.TEXT_NODE) n = n.parentElement;
        const cell = n && n.closest && n.closest('td,th');
        if (cell && work.contains(cell)) targets = [cell];
      }
      if (!targets.length) { toastError('请先选中单元格，或点进一个单元格'); return false; }
      apply(() => { targets.forEach(c => c.style.setProperty('background-color', color)); });
      toastSuccess('已给 ' + targets.length + ' 个单元格上底色');
      return true;
    },
  });
  // 静默收起：只清工具浮层与编辑态，不派发 input / 不记全局历史。
  // 供全局撤销/重做恢复内容后调用——此时 work 已被 innerHTML 换成新节点，
  // 若走 closeEditor 会在撤销链路里再压一步历史，污染撤销栈。
  const silentClose = () => {
    unregisterBridge();
    work.classList.remove('kg-table-editing');
    work.style.removeProperty('transform');
    work.style.removeProperty('transform-origin');
    allCells().forEach(c => c.removeAttribute('contenteditable'));
    selected.clear();
    work.classList.remove('kg-cell-selected');
    bar.remove();
  };
  const closeEditor = () => {
    silentClose();
    notify();
    recordGlobal();
    toastSuccess('表格已更新');
  };
  bar._kgClose = closeEditor;
  bar._kgSilentClose = silentClose;
  bar._kgWork = work;
  bar.dataset.kgKind = 'table';

  // ---------- 视觉缩放：滚轮（鼠标滑动）+ 双指捏合，不写进正文/历史 ----------
  let tblZoom = 1;
  const tblZoomLabel = el('span', { text: '100%', style: { fontSize: '11px', color: 'var(--muted-foreground)', minWidth: '38px', textAlign: 'center' } });
  const setTableZoom = (z) => {
    tblZoom = Math.max(0.5, Math.min(2, Math.round(z * 10) / 10));
    tblZoomLabel.textContent = Math.round(tblZoom * 100) + '%';
    work.style.transformOrigin = 'top left';
    work.style.transform = 'scale(' + tblZoom + ')';
  };
  const bindTableZoom = () => {
    if (work._kgWheel) { work.removeEventListener('wheel', work._kgWheel); work.removeEventListener('touchstart', work._kgTouchStart, true); work.removeEventListener('touchmove', work._kgTouchMove, true); work.removeEventListener('touchend', work._kgTouchEnd, true); }
    const wheel = (e) => {
      if (!work.classList.contains('kg-table-editing')) return;
      e.preventDefault();
      setTableZoom(tblZoom + (e.deltaY < 0 ? 0.1 : -0.1));
    };
    let base = null, z0 = 1;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const ts = (e) => { if (work.classList.contains('kg-table-editing') && e.touches.length === 2) { base = dist(e.touches); z0 = tblZoom; } };
    const tm = (e) => { if (work.classList.contains('kg-table-editing') && e.touches.length === 2 && base) { e.preventDefault(); setTableZoom(z0 * (dist(e.touches) / base)); } };
    const te = (e) => { if (e.touches.length < 2) base = null; };
    work._kgWheel = wheel; work._kgTouchStart = ts; work._kgTouchMove = tm; work._kgTouchEnd = te;
    work.addEventListener('wheel', wheel, { passive: false });
    work.addEventListener('touchstart', ts, true);
    work.addEventListener('touchmove', tm, { passive: false, capture: true });
    work.addEventListener('touchend', te, true);
  };
  bindTableZoom();
  hint.append(
    el('button', { class: 'btn btn-sm btn-ghost', text: '－', title: '缩小表格', style: { minHeight: '20px', padding: '0 5px' }, onClick: () => setTableZoom(tblZoom - 0.1) }),
    tblZoomLabel,
    el('button', { class: 'btn btn-sm btn-ghost', text: '＋', title: '放大表格', style: { minHeight: '20px', padding: '0 5px' }, onClick: () => setTableZoom(tblZoom + 0.1) }),
    el('button', { class: 'btn btn-sm btn-ghost', text: '100%', title: '恢复原始大小', style: { minHeight: '20px', padding: '0 5px' }, onClick: () => setTableZoom(1) }),
  );

  const doneBtn = btn('✓ 完成', closeEditor);
  const toggleBtn = btn('▾ 收起', () => {
    const collapsed = bar.classList.toggle('kg-bar-collapsed');
    toggleBtn.textContent = collapsed ? '▸ 展开' : '▾ 收起';
  }, '收起/展开面板（编辑状态保留，可随时再展开）');
  const header = el('div', { class: 'kg-bar-header', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', paddingBottom: '2px', marginBottom: '2px', borderBottom: '1px solid var(--border)', flex: '0 0 auto' } }, [
    el('strong', { text: '调整表格', style: { fontSize: '12px', lineHeight: '1.2' } }),
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [toggleBtn, doneBtn]),
  ]);

  bar.append(header, hint, inputBar, toolbar, expandRow);
  dockObjectBar();
  refresh();
}
