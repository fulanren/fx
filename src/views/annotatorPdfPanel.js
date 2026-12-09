// src/views/annotatorPdfPanel.js
// 标注页专用「PDF 阅读器侧栏」：目录 / 书签 / 缩略图 / 搜索
// 说明：
//   1. 与 pdfViewer.js 共用同一套 localStorage 键（kg_pdf_bookmarks_<pdfId>、kg_pdf_search_history_<pdfId>），
//      所以在阅读器里加的书签，回到标注页也能看到，反之亦然。
//   2. 本模块只负责 UI 与数据，跳页动作交给调用方（标注页需要先保存当前页的画笔）。

import { el, clear } from '../utils/dom.js';
import { toastError, toastSuccess } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, deleteImageCached } from '../db.js';
import { ensurePdfJs } from '../utils/deps.js';
import { downloadFileWithPath } from './pdfViewerActions.js';
import { openPdfPageOps } from './pdfPageOps.js';

const PANEL_ID = 'ann-pdf-panel-mask';
const docCache = new Map(); // pdfId -> { doc, name }

// PDF 本体被改写（删页/插页/合并）后，缓存的 pdf.js 文档必须作废
export function clearPdfDocCache(pdfId) {
  if (pdfId) docCache.delete(pdfId);
  else docCache.clear();
}

// ============ pdf.js 文档加载（带缓存） ============
async function loadDoc(pdfId) {
  if (docCache.has(pdfId)) return docCache.get(pdfId);
  ensurePdfJs();
  if (!window.pdfjsLib) throw new Error('PDF 引擎未加载');
  const rec = await dbGet('pdfs', pdfId);
  if (!rec || !rec.blob) throw new Error('PDF 文件已丢失');
  const buf = await rec.blob.arrayBuffer();
  const doc = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const pack = { doc, name: rec.name || '文档' };
  docCache.set(pdfId, pack);
  return pack;
}

// 目录项 dest -> 页码（1 起）
async function destToPage(doc, dest) {
  try {
    let d = dest;
    if (typeof d === 'string') d = await doc.getDestination(d);
    if (!Array.isArray(d) || !d.length) return null;
    const ref = d[0];
    if (ref && typeof ref === 'object') {
      const idx = await doc.getPageIndex(ref);
      return idx + 1;
    }
    if (typeof ref === 'number') return ref + 1;
  } catch (e) { }
  return null;
}

function readBookmarks(pdfId) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(`kg_pdf_bookmarks_${pdfId}`) || '[]'); } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  return list.map(b => (typeof b === 'number' ? { page: b, note: '' } : { page: Number(b.page) || 1, note: b.note || '' }));
}

function writeBookmarks(pdfId, list) {
  try { localStorage.setItem(`kg_pdf_bookmarks_${pdfId}`, JSON.stringify(list)); } catch (e) { }
}

// ============ 面板骨架 ============
export function closeAnnotatorPdfPanel() {
  const old = document.getElementById(PANEL_ID);
  if (old) {
    try { if (old.__io) old.__io.disconnect(); } catch (e) { }
    old.remove();
  }
}

export async function openAnnotatorPdfPanel(opts) {
  const { pdfId, page = 1, returnUrl = '', pointId = '', mode = 'thumb', beforeJump } = opts || {};
  if (!pdfId) return toastError('缺少 PDF 信息');
  closeAnnotatorPdfPanel();

  const currentPage = parseInt(page) || 1;

  // 跳页：先让标注页保存，再切路由
  const jumpTo = async (n) => {
    const target = parseInt(n);
    if (!target || target === currentPage) { closeAnnotatorPdfPanel(); return; }
    try { if (typeof beforeJump === 'function') await beforeJump(); } catch (e) { }
    closeAnnotatorPdfPanel();
    const ru = returnUrl ? `&returnUrl=${encodeURIComponent(returnUrl)}` : '';
    const pid = pointId ? `&pointId=${pointId}` : '';
    window.location.hash = `#/annotate/pdf_${pdfId}_page_${target}?pdfId=${pdfId}&page=${target}${ru}${pid}&isPdf=true`;
  };

  const mask = el('div', {
    id: PANEL_ID,
    style: {
      position: 'fixed', inset: '0', background: 'rgba(0,0,0,0.28)',
      zIndex: '10000000', display: 'flex', justifyContent: 'flex-end'
    },
    onClick: (e) => { if (e.target === mask) closeAnnotatorPdfPanel(); }
  });

  const panel = el('div', {
    style: {
      width: 'min(380px, 88vw)', height: '100%', background: 'var(--card)',
      display: 'flex', flexDirection: 'column', boxShadow: '-4px 0 18px rgba(0,0,0,0.18)',
      borderLeft: '1px solid rgba(0,0,0,0.08)'
    }
  });

  // 头部：标题 + 关闭
  const titleMap = { outline: '📋 目录', bookmark: '📑 书签', thumb: '🗂 缩略图', search: '🔍 搜索' };
  const head = el('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '12px 14px', borderBottom: '1px solid rgba(0,0,0,0.06)', flexShrink: '0'
    }
  }, [
    el('div', { style: { fontSize: '14px', fontWeight: '600', color: 'var(--text)' }, text: titleMap[mode] || 'PDF' }),
    el('div', {
      title: '关闭', text: '✕',
      style: { cursor: 'pointer', fontSize: '15px', color: 'var(--text-2)', padding: '2px 6px', borderRadius: '6px' },
      onClick: () => closeAnnotatorPdfPanel()
    })
  ]);

  const body = el('div', {
    style: { flex: '1', overflowY: 'auto', padding: '10px 12px 40px', display: 'flex', flexDirection: 'column', gap: '8px' }
  });

  // 底部：四个模式互切
  const tabs = [
    { key: 'outline', label: '📋', title: '目录' },
    { key: 'bookmark', label: '📑', title: '书签' },
    { key: 'thumb', label: '🗂', title: '缩略图' },
    { key: 'search', label: '🔍', title: '搜索' },
  ];
  const foot = el('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-around',
      borderTop: '1px solid rgba(0,0,0,0.06)', padding: '6px 0', flexShrink: '0'
    }
  }, tabs.map(t => el('div', {
    text: t.label, title: t.title,
    style: {
      cursor: 'pointer', fontSize: '17px', padding: '4px 14px', borderRadius: '8px',
      background: t.key === mode ? 'rgba(142,202,230,0.28)' : 'transparent',
      filter: t.key === mode ? 'none' : 'grayscale(0.55) opacity(0.75)'
    },
    onClick: () => {
      openAnnotatorPdfPanel({ ...opts, mode: t.key });
    }
  })));

  panel.appendChild(head);
  panel.appendChild(body);
  panel.appendChild(foot);
  mask.appendChild(panel);
  document.body.appendChild(mask);

  // 加载文档
  let pack;
  try {
    body.appendChild(el('div', { style: { color: 'var(--text-2)', fontSize: '12px', textAlign: 'center', padding: '20px 0' }, text: '正在加载文档…' }));
    pack = await loadDoc(pdfId);
  } catch (e) {
    clear(body);
    body.appendChild(el('div', { style: { color: 'var(--text-2)', fontSize: '13px', padding: '20px 6px', lineHeight: '1.6' }, text: '读取失败：' + (e.message || e) }));
    return;
  }
  clear(body);

  const doc = pack.doc;
  head.firstChild.textContent = `${titleMap[mode] || 'PDF'} · 共 ${doc.numPages} 页`;

  if (mode === 'outline') renderOutline();
  else if (mode === 'bookmark') renderBookmark();
  else if (mode === 'thumb') renderThumbnails();
  else renderSearch();

  // ================= 目录 =================
  async function renderOutline() {
    let outline = null;
    try { outline = await doc.getOutline(); } catch (e) { }
    if (!outline || !outline.length) {
      body.appendChild(el('div', { style: { color: 'var(--text-2)', fontSize: '13px', padding: '16px 6px', lineHeight: '1.7' }, text: '这份 PDF 没有内置目录（书签树）。\n可以切到 📑 手动加书签，或用 🗂 缩略图跳页。' }));
      return;
    }

    const renderNode = (node, depth) => {
      const wrap = el('div', { style: { display: 'flex', flexDirection: 'column' } });
      const hasKids = !!(node.items && node.items.length);
      const row = el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
          padding: '6px 6px', paddingLeft: (6 + depth * 14) + 'px', borderRadius: '6px',
          fontSize: '13px', color: 'var(--text)', lineHeight: '1.45'
        },
        onPointerEnter: (e) => { e.currentTarget.style.background = 'rgba(142,202,230,0.16)'; },
        onPointerLeave: (e) => { e.currentTarget.style.background = 'transparent'; },
      }, [
        el('span', { text: node.items && node.items.length ? '▸' : '·', style: { color: 'var(--text-2)', width: '10px', flexShrink: '0' } }),
        el('span', { style: { flex: '1' }, text: node.title || '(无标题)' }),
      ]);
      wrap.appendChild(row);

      if (hasKids) {
        const kids = el('div', { style: { display: 'none', flexDirection: 'column' } });
        node.items.forEach(c => kids.appendChild(renderNode(c, depth + 1)));
        wrap.appendChild(kids);
        row.firstChild.textContent = '▸';
        row.addEventListener('click', () => {
          const open = kids.style.display === 'flex';
          kids.style.display = open ? 'none' : 'flex';
          row.firstChild.textContent = open ? '▸' : '▾';
        });
        // 有子项时也允许直接跳页
        row.appendChild(el('span', {
          text: '跳', title: '跳到这一节',
          style: { fontSize: '11px', color: 'var(--primary-dark, #2a6f97)', border: '1px solid rgba(42,111,151,0.35)', borderRadius: '4px', padding: '0 4px', flexShrink: '0' },
          onClick: async (e) => {
            e.stopPropagation();
            const p = await destToPage(doc, node.dest);
            if (p) jumpTo(p); else toastError('这个目录项没有有效页码');
          }
        }));
      } else {
        row.addEventListener('click', async () => {
          const p = await destToPage(doc, node.dest);
          if (p) jumpTo(p); else toastError('这个目录项没有有效页码');
        });
      }
      return wrap;
    };

    const box = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } });
    outline.forEach(n => box.appendChild(renderNode(n, 0)));
    body.appendChild(box);
  }

  // ================= 书签 =================
  function renderBookmark() {
    let list = readBookmarks(pdfId);

    const addRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '4px' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: `➕ 收藏第 ${currentPage} 页`, style: { flex: '1' },
        onClick: () => {
          list = readBookmarks(pdfId);
          if (list.some(b => b.page === currentPage)) return toastError('当前页已在书签里');
          list.push({ page: currentPage, note: '' });
          writeBookmarks(pdfId, list);
          toastSuccess('已加入书签');
          clear(body); renderBookmark();
        }
      })
    ]);
    body.appendChild(addRow);

    if (!list.length) {
      body.appendChild(el('div', { style: { color: 'var(--text-2)', fontSize: '13px', padding: '16px 6px', lineHeight: '1.7' }, text: '还没有书签。点上面的按钮把当前页收进来。' }));
      return;
    }

    list.sort((a, b) => a.page - b.page);
    list.forEach(bm => {
      const isCur = bm.page === currentPage;
      const row = el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 8px',
          borderRadius: '8px', cursor: 'pointer', fontSize: '13px',
          background: isCur ? 'rgba(142,202,230,0.22)' : 'var(--bg)',
          border: '1px solid rgba(0,0,0,0.05)'
        },
        onClick: () => jumpTo(bm.page)
      }, [
        el('span', { text: '📑', style: { flexShrink: '0' } }),
        el('span', { style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: bm.note || `第 ${bm.page} 页` }),
        el('span', { text: '✕', title: '删除书签', style: { color: 'var(--text-2)', padding: '0 4px', flexShrink: '0' }, onClick: (e) => {
          e.stopPropagation();
          list = readBookmarks(pdfId).filter(x => x.page !== bm.page);
          writeBookmarks(pdfId, list);
          clear(body); renderBookmark();
        } })
      ]);
      body.appendChild(row);
    });
  }

  // ================= 缩略图 =================
  function renderThumbnails() {
    let multiMode = false;
    const selected = new Set();

    const toolbar = el('div', {
      style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginBottom: '2px' }
    });
    body.appendChild(toolbar);

    const grid = el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } });
    body.appendChild(grid);

    const cells = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const canvasBox = el('div', {
        style: {
          width: '100%', aspectRatio: '0.72', background: '#fff', display: 'flex',
          alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderRadius: '4px'
        }
      }, [
        el('span', { style: { fontSize: '11px', color: '#aaa' }, text: p })
      ]);

      const check = el('div', {
        text: '',
        style: {
          position: 'absolute', right: '4px', top: '4px', width: '20px', height: '20px',
          borderRadius: '50%', border: '2px solid #fff', background: 'rgba(0,0,0,0.18)',
          display: 'none', alignItems: 'center', justifyContent: 'center',
          fontSize: '12px', color: '#fff', lineHeight: '1'
        }
      });

      const cell = el('div', {
        style: {
          position: 'relative', display: 'flex', flexDirection: 'column', gap: '3px', cursor: 'pointer',
          border: p === currentPage ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,0.08)',
          borderRadius: '6px', padding: '3px', background: 'var(--card)'
        },
        onClick: () => {
          if (multiMode) { toggleSelect(p, cell, check); return; }
          jumpTo(p);
        }
      }, [
        canvasBox,
        el('div', { style: { fontSize: '11px', textAlign: 'center', color: p === currentPage ? 'var(--primary-dark, #2a6f97)' : 'var(--text-2)' }, text: String(p) }),
        check
      ]);
      cell.__page = p;
      cell.__box = canvasBox;
      cell.__check = check;
      cell.__done = false;
      cells.push(cell);
      grid.appendChild(cell);
    }

    function toggleSelect(p, cell, check) {
      if (selected.has(p)) selected.delete(p); else selected.add(p);
      paintSelect();
    }

    function paintSelect() {
      cells.forEach(c => {
        const on = selected.has(c.__page);
        c.__check.style.display = multiMode ? 'flex' : 'none';
        c.__check.textContent = on ? '✓' : '';
        c.__check.style.background = on ? 'var(--primary)' : 'rgba(0,0,0,0.18)';
        c.style.background = on ? 'rgba(142,202,230,0.22)' : 'var(--card)';
        c.style.outline = on ? '2px solid var(--primary)' : 'none';
        c.style.outlineOffset = '-2px';
      });
      paintToolbar();
    }

    function paintToolbar() {
      clear(toolbar);
      const btn = (label, title, fn, danger) => el('button', {
        class: 'btn btn-sm ' + (danger ? 'btn-danger' : 'btn-ghost'),
        text: label, title,
        style: { height: '26px', minHeight: '26px', padding: '0 8px', fontSize: '12px' },
        onClick: fn
      });

      toolbar.appendChild(btn(multiMode ? '✕ 退出多选' : '☑ 多选', '批量处理页面', () => {
        multiMode = !multiMode;
        if (!multiMode) selected.clear();
        paintSelect();
      }, multiMode));

      if (multiMode) {
        toolbar.appendChild(btn('全选', '选中全部页', () => {
          for (let p = 1; p <= doc.numPages; p++) selected.add(p);
          paintSelect();
        }));
        toolbar.appendChild(btn('清空', '取消全部选中', () => { selected.clear(); paintSelect(); }));
        toolbar.appendChild(btn('📑 加书签', '把选中页加入书签', batchAddBookmark));
        toolbar.appendChild(btn('🗑 删书签', '从书签里移除选中页', batchRemoveBookmark));
        toolbar.appendChild(btn('📤 导出图片', '把选中页导出为图片（含笔迹）', batchExportImages));
        toolbar.appendChild(btn('🧹 清标注', '清除选中页上的所有笔迹', batchClearAnnotation, true));
      }

      // 🧰 页面整理：删页 / 插空白页 / 复制页 / 合并外部 PDF（安全版，笔迹跟着迁移）
      toolbar.appendChild(btn('🧰 页面整理', '重排页序（会迁移笔迹与书签）', () => {
        openPdfPageOps({
          pdfId,
          page: currentPage,
          selected: [...selected],
          totalPages: doc.numPages,
          beforeOp: () => (typeof beforeJump === 'function' ? beforeJump() : null),
          onDone: async (res) => {
            clearPdfDocCache(pdfId);
            closeAnnotatorPdfPanel();
            const mapped = (res && res.oldToNew && res.oldToNew[currentPage]) || 1;
            const ru = returnUrl ? `&returnUrl=${encodeURIComponent(returnUrl)}` : '';
            const pid = pointId ? `&pointId=${pointId}` : '';
            const next = `#/annotate/pdf_${pdfId}_page_${mapped}?pdfId=${pdfId}&page=${mapped}${ru}${pid}&isPdf=true`;
            if (window.location.hash === next) window.location.reload();
            else window.location.hash = next;
          }
        });
      }));
    }

    // —— 批量动作 ——
    function batchAddBookmark() {
      if (!selected.size) return toastError('先选页');
      const list = readBookmarks(pdfId);
      let added = 0;
      selected.forEach(p => {
        if (!list.some(b => b.page === p)) { list.push({ page: p, note: '' }); added++; }
      });
      writeBookmarks(pdfId, list);
      toastSuccess(`已加书签 ${added} 页`);
    }

    function batchRemoveBookmark() {
      if (!selected.size) return toastError('先选页');
      const before = readBookmarks(pdfId);
      const after = before.filter(b => !selected.has(b.page));
      writeBookmarks(pdfId, after);
      toastSuccess(`已移除 ${before.length - after.length} 个书签`);
    }

    async function batchExportImages() {
      if (!selected.size) return toastError('先选页');
      const pages = [...selected].sort((a, b) => a - b);
      const nameBase = (pack.name || 'PDF').replace(/\.pdf$/i, '');
      toastSuccess(`开始导出 ${pages.length} 页…`);
      for (const p of pages) {
        try {
          // 有笔迹优先用合成图，没有就渲染原始页
          let blob = null;
          try {
            const saved = await dbGet('images', `pdf_${pdfId}_page_${p}`);
            if (saved && saved.annotatedBlob) blob = saved.annotatedBlob;
          } catch (e) { }
          if (!blob) {
            const pg = await doc.getPage(p);
            const vp = pg.getViewport({ scale: 2 });
            const cv = document.createElement('canvas');
            cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
            const ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
            await pg.render({ canvasContext: ctx, viewport: vp }).promise;
            blob = await new Promise(r => cv.toBlob(r, 'image/png'));
          }
          if (blob) await downloadFileWithPath(blob, `${nameBase}_第${p}页.png`, 'image/png', ['.png']);
          await new Promise(r => setTimeout(r, 260));
        } catch (e) { console.warn('导出第' + p + '页失败', e); }
      }
    }

    async function batchClearAnnotation() {
      if (!selected.size) return toastError('先选页');
      const ok = await confirmBox({
        title: '清除笔迹',
        message: `确定清除选中 ${selected.size} 页上的全部笔迹？此操作不可撤销。`,
        confirmText: '清除', danger: true
      });
      if (!ok) return;
      let n = 0;
      for (const p of [...selected]) {
        try { await deleteImageCached(`pdf_${pdfId}_page_${p}`); n++; } catch (e) { }
      }
      toastSuccess(`已清除 ${n} 页的笔迹`);
      selected.clear();
      multiMode = false;
      // 整个重画一遍缩略图（先把旧的清掉，避免叠两层）
      try { if (mask.__io) mask.__io.disconnect(); } catch (e) { }
      toolbar.remove();
      grid.remove();
      renderThumbnails();
    }

    paintToolbar();

    // 只渲染视野内的页，几百页也不卡
    let rendering = false;
    const queue = [];
    const flush = async () => {
      if (rendering) return;
      rendering = true;
      while (queue.length) {
        const cell = queue.shift();
        if (!cell.isConnected || cell.__done) continue;
        cell.__done = true;
        try {
          // 已标注的页优先显示笔迹合成图
          let blob = null;
          try {
            const saved = await dbGet('images', `pdf_${pdfId}_page_${cell.__page}`);
            if (saved && saved.annotatedBlob) blob = saved.annotatedBlob;
          } catch (e) { }

          const cv = document.createElement('canvas');
          const ctx0 = cv.getContext('2d');

          if (blob) {
            const url = URL.createObjectURL(blob);
            const im = new Image();
            await new Promise(r => { im.onload = r; im.onerror = r; im.src = url; });
            cv.width = im.naturalWidth || 160;
            cv.height = im.naturalHeight || 220;
            ctx0.fillStyle = '#fff'; ctx0.fillRect(0, 0, cv.width, cv.height);
            ctx0.drawImage(im, 0, 0, cv.width, cv.height);
            URL.revokeObjectURL(url);
          } else {
            const page = await doc.getPage(cell.__page);
            const vp0 = page.getViewport({ scale: 1 });
            const targetW = 160;
            const scale = Math.min(targetW / vp0.width, 1.2);
            const vp = page.getViewport({ scale });
            cv.width = Math.floor(vp.width);
            cv.height = Math.floor(vp.height);
            ctx0.fillStyle = '#fff';
            ctx0.fillRect(0, 0, cv.width, cv.height);
            await page.render({ canvasContext: ctx0, viewport: vp }).promise;
          }

          cv.style.width = '100%';
          cv.style.height = '100%';
          cv.style.objectFit = 'contain';
          if (cell.isConnected) {
            cell.__box.innerHTML = '';
            cell.__box.appendChild(cv);
          }
          await new Promise(r => setTimeout(r, 0));
        } catch (e) {
          cell.__done = true;
        }
      }
      rendering = false;
    };

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach(en => {
          if (en.isIntersecting) {
            queue.push(en.target);
            io.unobserve(en.target);
          }
        });
        flush();
      }, { root: body, rootMargin: '200px' });
      cells.forEach(c => io.observe(c));
      mask.__io = io;
    } else {
      queue.push(...cells);
      flush();
    }

    // 打开时滚到当前页附近
    setTimeout(() => {
      const cur = cells[currentPage - 1];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'center' });
    }, 60);
  }

  // ================= 搜索 =================
  function renderSearch() {
    let hist = [];
    try { hist = JSON.parse(localStorage.getItem(`kg_pdf_search_history_${pdfId}`) || '[]'); } catch (e) { hist = []; }
    if (!Array.isArray(hist)) hist = [];

    const input = el('input', {
      type: 'text', placeholder: '输入关键词，全文搜索…',
      style: {
        width: '100%', boxSizing: 'border-box', padding: '9px 10px', fontSize: '13px',
        borderRadius: '8px', border: '1px solid rgba(0,0,0,0.12)', outline: 'none',
        background: 'var(--bg)', color: 'var(--text)'
      }
    });
    body.appendChild(input);

    const histWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
    body.appendChild(histWrap);

    const resultWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    body.appendChild(resultWrap);

    const paintHist = () => {
      clear(histWrap);
      hist.slice(0, 8).forEach(k => {
        histWrap.appendChild(el('div', {
          text: k,
          style: {
            fontSize: '12px', padding: '2px 9px', borderRadius: '999px', cursor: 'pointer',
            background: 'rgba(142,202,230,0.2)', color: 'var(--primary-dark, #2a6f97)'
          },
          onClick: () => { input.value = k; doSearch(); }
        }));
      });
    };
    paintHist();

    let seq = 0;
    const doSearch = async () => {
      const kw = (input.value || '').trim();
      clear(resultWrap);
      if (!kw) return;
      const mySeq = ++seq;

      // 记住搜索词
      hist = [kw, ...hist.filter(x => x !== kw)].slice(0, 20);
      try { localStorage.setItem(`kg_pdf_search_history_${pdfId}`, JSON.stringify(hist)); } catch (e) { }
      paintHist();

      resultWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', padding: '4px 2px' }, text: '正在搜索…' }));

      const lower = kw.toLowerCase();
      const hits = [];
      for (let p = 1; p <= doc.numPages; p++) {
        if (mySeq !== seq) return; // 有新搜索，放弃旧的
        try {
          const page = await doc.getPage(p);
          const tc = await page.getTextContent();
          const text = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ');
          const idx = text.toLowerCase().indexOf(lower);
          if (idx >= 0) {
            const start = Math.max(0, idx - 28);
            const snippet = (start > 0 ? '…' : '') + text.slice(start, idx + kw.length + 34) + '…';
            hits.push({ page: p, snippet });
          }
        } catch (e) { }
        if (p % 4 === 0) {
          clear(resultWrap);
          resultWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', padding: '4px 2px' }, text: `搜索中… ${p}/${doc.numPages}` }));
          await new Promise(r => setTimeout(r, 0));
        }
      }
      if (mySeq !== seq) return;

      clear(resultWrap);
      if (!hits.length) {
        resultWrap.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', padding: '12px 4px', lineHeight: '1.7' }, text: '没有找到。\n（扫描版 / 手写体没有文字层，搜不到，可切 🗂 缩略图人工翻。）' }));
        return;
      }
      resultWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', padding: '2px' }, text: `共 ${hits.length} 页命中` }));
      hits.slice(0, 200).forEach(h => {
        resultWrap.appendChild(el('div', {
          style: {
            padding: '8px 9px', borderRadius: '8px', cursor: 'pointer', background: 'var(--bg)',
            border: '1px solid rgba(0,0,0,0.05)', fontSize: '12px', lineHeight: '1.55'
          },
          onClick: () => jumpTo(h.page)
        }, [
          el('div', { style: { fontSize: '11px', color: 'var(--primary-dark, #2a6f97)', fontWeight: '600', marginBottom: '2px' }, text: `第 ${h.page} 页` }),
          el('div', { style: { color: 'var(--text)' }, text: h.snippet })
        ]));
      });
    };

    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
    let t = null;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(doSearch, 550); });
  }

  // 搜索模式自动聚焦关键词输入框
  if (mode === 'search') setTimeout(() => { const i = body.querySelector('input'); if (i) i.focus(); }, 80);
}
