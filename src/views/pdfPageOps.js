// src/views/pdfPageOps.js
// PDF「页面整理」安全版：删除页 / 插入空白页 / 复制页 / 合并外部 PDF
//
// 为什么叫「安全版」：
//   改写 PDF 二进制会让全文档的页号发生位移，而下面这些地方都存着「第几页」：
//     1) images 表：pdf_<pdfId>_page_<n>          （每页的底图渲染 + 笔迹图）
//     1b) 每页的「文字 / 胶带 / 纸张」对象：kg_text_ / kg_tape_ / kg_paper_ + 上面那个 imageId
//     2) 书签：kg_outline_bookmarks_<id> / 旧 kg_pdf_bookmarks_<id>
//     3) 自定义大纲节点：{ title, page, children } 的 page 字段
//     4) kg_folder_pdfs：{ pages, lastPage }
//     5) 上次阅读页：kg_pdf_progress_<pdfId>
//     6) 页内跳转链接：kg_pdf_links_<pdfId> = [{ sourcePage, targetPage, targetPdfId? }]
//     7) 卡片 points[].linkedPdfs = [{ pdfId, page }]  （「🔗 来自资料」反链）
//   所以本模块在写回新 PDF 的同时，按 oldToNew 映射把上面全部搬到新页号：
//   笔迹、页上对象、书签、大纲、阅读进度、页内链接、卡片反链都不会错位。
//   指向「被删页」的引用一律丢弃（书签、大纲节点、链接），避免跳转到不存在的页。
//
// 约定：新出来的页（空白页、外部 PDF 的页、被复制的副本）不携带原页笔迹。

import { el } from '../utils/dom.js';
import { toast, toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import * as store from '../store.js';
import { dbGet, dbPut, deleteImageCached, putImageCached } from '../db.js';
import { ensurePdfJsAsync } from '../utils/deps.js';
import { seqDelete, seqInsertBlank, seqDuplicate, seqMerge, validateSeq, remapBookmarks, remapOutlineTree, remapProgress, remapLinks, movePageKeyedValues, pagesToRebuild } from './pdfPageSeq.js';

const pageKey = (pdfId, n) => `pdf_${pdfId}_page_${n}`;

function ensureLib() {
  if (!window.PDFLib || !window.PDFLib.PDFDocument) {
    toastError('PDF 编辑引擎未加载（pdf-lib），请联网后刷新');
    return false;
  }
  return true;
}

// ============ 读源 PDF ============
async function loadSource(pdfId) {
  const rec = await dbGet('pdfs', pdfId);
  if (!rec || !rec.blob) throw new Error('PDF 文件已丢失');
  const bytes = new Uint8Array(await rec.blob.arrayBuffer());
  const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  return { rec, bytes, doc, total: doc.getPageCount() };
}

// ============ 用「页序列」拼新文档 ============
// seq 元素：
//   { kind:'old', page }            原文档的第 page 页
//   { kind:'ext', doc, page }       外部文档的第 page 页
//   { kind:'blank', w, h }          空白页
async function buildFromSeq(seq, srcDoc) {
  const { PDFDocument } = window.PDFLib;
  const out = await PDFDocument.create();

  let i = 0;
  while (i < seq.length) {
    const item = seq[i];

    // 把连续的「原文档页」打包成一次 copyPages，快很多
    if (item.kind === 'old' || item.kind === 'copy') {
      const kind = item.kind;
      const runIdx = [];
      while (i < seq.length && seq[i].kind === kind) { runIdx.push(seq[i].page - 1); i++; }
      const copied = await out.copyPages(srcDoc, runIdx);
      copied.forEach(p => out.addPage(p));
      continue;
    }

    if (item.kind === 'ext') {
      const runIdx = [];
      while (i < seq.length && seq[i].kind === 'ext' && seq[i].doc === item.doc) { runIdx.push(seq[i].page - 1); i++; }
      const copied = await out.copyPages(item.doc, runIdx);
      copied.forEach(p => out.addPage(p));
      continue;
    }

    if (item.kind === 'blank') {
      out.addPage([item.w || 595.28, item.h || 841.89]);
      i++;
      continue;
    }

    i++;
  }

  // 元数据尽量保留：PDFDocument.create() 新建的文档默认是空的
  try {
    const copy = (getter, setter) => {
      try { const v = srcDoc[getter](); if (v) out[setter](v); } catch (e) { }
    };
    copy('getTitle', 'setTitle');
    copy('getAuthor', 'setAuthor');
    copy('getSubject', 'setSubject');
    copy('getKeywords', 'setKeywords');
    copy('getCreator', 'setCreator');
    copy('getProducer', 'setProducer');
    try {
      const cd = srcDoc.getCreationDate(); if (cd) out.setCreationDate(cd);
      const md = srcDoc.getModificationDate(); if (md) out.setModificationDate(md);
    } catch (e) { }
  } catch (e) { }

  return out;
}

// 文档自带目录（PDF 内的书签树）在重写后会丢，pdf-lib 无法保留，只能检测+提示
function hasNativeOutline(doc) {
  try {
    const cat = doc.catalog;
    if (!cat || !cat.get) return false;
    return !!cat.get(window.PDFLib.PDFName.of('Outlines'));
  } catch (e) { return false; }
}

// ============ 按新 PDF 重建每页底图（originalBlob）============
// 为什么还要重建：迁移过来的 originalBlob 是「旧页面」的渲染图，内容虽然跟着页走，
// 但它的分辨率/缩放可能来自当时的阅读器缩放（不是标注器的 1.5 倍基准）。
// 删除/插入/合并之后统一按新 PDF 重渲染一遍，底图与当前文档严格一致。
// 为了不白干活，调用方只把「页号被顺移」的页传进来（pagesToRebuild 负责筛选）：
// 删除点之前的页位置没动、内容也没变，原底图仍然正确。
// 关键：新底图必须画进「原记录同样的 W×H」画布，否则笔迹和文字/胶带/纸张的坐标全部错位。
// annotatedBlob（底图+笔迹+文字+胶带+纸张的合成图）不动 —— 重画它反而会丢掉矢量对象。
async function rebuildBaseImages(pdfId, pageNums, onProgress) {
  const list = (pageNums || []).map(Number).filter(n => n > 0);
  if (!list.length) return 0;

  const rec = await dbGet('pdfs', pdfId);
  if (!rec || !rec.blob) return 0;

  try { if (!(await ensurePdfJsAsync())) return 0; } catch (e) { return 0; }
  if (!window.pdfjsLib) return 0;

  let doc = null;
  try {
    const data = new Uint8Array(await rec.blob.arrayBuffer());
    doc = await window.pdfjsLib.getDocument({ data }).promise;
  } catch (e) {
    console.warn('新 PDF 打开失败，跳过底图重建', e);
    return 0;
  }

  let done = 0;
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    if (typeof onProgress === 'function') onProgress(`已写入，正在重建被顺移页的底图 ${i + 1}/${list.length} 页…`);
    try {
      const key = pageKey(pdfId, n);
      const old = await dbGet('images', key);
      if (old) {
        const page = await doc.getPage(n);
        const vp = page.getViewport({ scale: 1.5 });

        const buf = document.createElement('canvas');
        buf.width = Math.max(1, Math.round(vp.width));
        buf.height = Math.max(1, Math.round(vp.height));
        const bctx = buf.getContext('2d');
        bctx.fillStyle = '#FFFFFF';
        bctx.fillRect(0, 0, buf.width, buf.height);
        await page.render({ canvasContext: bctx, viewport: vp }).promise;

        // 对齐原有坐标系：有新尺寸就缩放画进老的 W×H
        const W = Math.max(1, Math.round(old.width || buf.width));
        const H = Math.max(1, Math.round(old.height || buf.height));
        let src = buf;
        if (W !== buf.width || H !== buf.height) {
          src = document.createElement('canvas');
          src.width = W; src.height = H;
          const sctx = src.getContext('2d');
          sctx.fillStyle = '#FFFFFF';
          sctx.fillRect(0, 0, W, H);
          sctx.imageSmoothingEnabled = true;
          sctx.imageSmoothingQuality = 'high';
          sctx.drawImage(buf, 0, 0, W, H);
        }

        const blob = await new Promise(r => src.toBlob(r, 'image/png'));
        await putImageCached({
          ...old,
          id: key,
          source: key,
          name: key,
          originalBlob: blob,
          width: W,
          height: H,
          updatedAt: new Date().toISOString(),
        });
        done++;
      }
    } catch (e) {
      console.warn('第 ' + n + ' 页底图重建失败', e);
    }
    await new Promise(r => setTimeout(r, 0));   // 让出主线程，让进度文案实时刷新
  }

  try { doc.destroy(); } catch (e) { }
  return done;
}

// ============ 核心：写回 + 页号迁移 ============
async function persist(pdfId, newBytes, oldToNew, oldTotal, newTotal, onProgress) {
  // ---- 1. 旧笔迹图先全读进内存 ----
  const oldImgs = {};
  for (let p = 1; p <= oldTotal; p++) {
    try {
      const rec = await dbGet('images', pageKey(pdfId, p));
      if (rec) oldImgs[p] = rec;
    } catch (e) { }
  }

  // ---- 2. 先写新 PDF 本体（保持同一个 pdfId，文件夹挂载不失效）----
  // 顺序很重要：先落 PDF 再搬笔迹。万一这里失败，页号和笔迹都还是旧的，数据一致。
  const rec = await dbGet('pdfs', pdfId);
  await dbPut('pdfs', {
    ...(rec || {}),
    id: pdfId,
    blob: new Blob([newBytes], { type: 'application/pdf' }),
    size: newBytes.byteLength,
    pages: newTotal,
    updatedAt: new Date().toISOString(),
  });

  // ---- 3. 删掉全部旧笔迹键（含被删除页的笔迹）----
  for (let p = 1; p <= oldTotal; p++) {
    if (oldImgs[p]) { try { await deleteImageCached(pageKey(pdfId, p)); } catch (e) { } }
  }

  // ---- 4. 按映射写到新的笔迹键 ----
  let moved = 0;
  for (let p = 1; p <= oldTotal; p++) {
    const n = oldToNew[p];
    if (!oldImgs[p] || !n) continue;
    const key = pageKey(pdfId, n);
    try {
      await putImageCached({ ...oldImgs[p], id: key, source: key, name: key });
      moved++;
    } catch (e) { console.warn('笔迹迁移失败：第' + p + '页', e); }
  }

  // ---- 4b. 每页的「文字 / 胶带 / 纸张」对象迁移 ----
  // 这三类对象的 localStorage 键名是 kg_text_ / kg_tape_ / kg_paper_ + imageId，
  // 而 imageId 就是 pdf_<pdfId>_page_<n>，所以页号一变键名全变，必须跟着搬家。
  // 顺序由 movePageKeyedValues 保证：先全读进内存 → 全删 → 再按新页号写回，
  // 否则「旧页 3 → 新页 2」会覆盖掉还没搬走的旧页 2 的数据。
  let movedLayers = 0;
  try {
    movedLayers = movePageKeyedValues(
      {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
        remove: (k) => localStorage.removeItem(k),
      },
      ['kg_text_', 'kg_tape_', 'kg_paper_'],
      oldTotal,
      oldToNew,
      (n) => pageKey(pdfId, n)
    );
  } catch (e) { console.warn('页面对象（文字/胶带/纸张）迁移失败', e); }

  // 底图重建计数（实际重建在步骤 9 做，这里先占个位供 return 用）
  let rebuilt = 0;

  // ---- 5. 书签迁移（被删页的书签直接丢掉）----
  // 书签存在两套键里，都要就地迁移，谁都不删：
  //   kg_pdf_bookmarks_<id>       ← 阅读器 pdfViewer.js 和标注侧栏实际读写的「活键」
  //   kg_outline_bookmarks_<id>   ← outlineStore 统一键（设置导出/导入用）
  try {
    for (const key of [`kg_outline_bookmarks_${pdfId}`, `kg_pdf_bookmarks_${pdfId}`]) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) localStorage.setItem(key, JSON.stringify(remapBookmarks(list, oldToNew)));
      } catch (e) { }
    }
  } catch (e) { console.warn('书签迁移失败', e); }

  // ---- 5b. 自定义大纲节点迁移（节点带 page 字段）----
  // 同样是两套键，都就地迁：
  //   kg_pdf_outline_<id>   ← 阅读器实际读写的活键
  //   kg_outline_<id>       ← outlineStore 统一键
  try {
    for (const key of [`kg_outline_${pdfId}`, `kg_pdf_outline_${pdfId}`]) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const tree = JSON.parse(raw);
        if (Array.isArray(tree)) localStorage.setItem(key, JSON.stringify(remapOutlineTree(tree, oldToNew)));
      } catch (e) { }
    }
  } catch (e) { console.warn('自定义大纲迁移失败', e); }

  // ---- 5c. 上次阅读页（kg_pdf_progress_<pdfId>）----
  try {
    const raw = localStorage.getItem(`kg_pdf_progress_${pdfId}`);
    if (raw) {
      const n = remapProgress(raw, oldToNew);
      if (n) localStorage.setItem(`kg_pdf_progress_${pdfId}`, String(n));
      else localStorage.removeItem(`kg_pdf_progress_${pdfId}`);
    }
  } catch (e) { }

  // ---- 5d. 页内跳转链接（kg_pdf_links_<pdfId>）：源页与同文档目标页都要改 ----
  try {
    const raw = localStorage.getItem(`kg_pdf_links_${pdfId}`);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(remapLinks(list, oldToNew, pdfId)));
      }
    }
  } catch (e) { console.warn('跳转链接迁移失败', e); }

  // ---- 5e. 阅读器的滚动位置缓存作废（页码全变了，恢复会错位）----
  try { sessionStorage.removeItem(`kg_pdf_scroll_${pdfId}`); } catch (e) { }

  // ---- 6. 文件夹里的 PDF 记录：总页数 + 上次阅读页 ----
  try {
    const list = (store.getFolderPdfs ? store.getFolderPdfs() : []).filter(x => x.pdfId === pdfId);
    list.forEach(x => {
      const patch = { pages: newTotal };
      if (x.lastPage) patch.lastPage = oldToNew[x.lastPage] || 1;
      store.updateFolderPdf(x.id, patch);
    });
  } catch (e) { console.warn('文件夹 PDF 记录更新失败', e); }

  // ---- 7. 卡片反链 linkedPdfs 的页号 ----
  try {
    const pts = (store.getPoints ? store.getPoints() : []).filter(p => Array.isArray(p.linkedPdfs) && p.linkedPdfs.some(x => x && x.pdfId === pdfId));
    pts.forEach(p => {
      const next = [];
      p.linkedPdfs.forEach(x => {
        if (!x || x.pdfId !== pdfId) { next.push(x); return; }
        const n = oldToNew[Number(x.page)];
        if (n) next.push({ ...x, page: n });
      });
      if (next.length !== p.linkedPdfs.length || next.some((x, i) => (x && x.page) !== (p.linkedPdfs[i] && p.linkedPdfs[i].page))) {
        store.updatePoint(p.id, { linkedPdfs: next });
      }
    });
  } catch (e) { console.warn('卡片反链迁移失败', e); }

  // ---- 8. 阅读器里「页剪贴板」的页号全部作废（否则粘贴会错位）----
  try { sessionStorage.removeItem('pdf_clipboard'); } catch (e) { }

  // ---- 9. 重建底图（只重建「页号发生位移」的页，放在所有迁移落定之后）----
  // oldToNew[p] === p 说明这页位置没变、内容也没变，它的原底图仍然正确，跳过即可。
  // 真正需要重建的只有「删除/插入点之后」那些被顺移的页。
  try {
    const present = new Set();
    for (let p = 1; p <= oldTotal; p++) if (oldImgs[p]) present.add(p);
    rebuilt = await rebuildBaseImages(pdfId, pagesToRebuild(present, oldToNew, oldTotal), onProgress);
  } catch (e) { console.warn('底图重建失败', e); }

  return { moved, movedLayers, rebuilt };
}

// ============ 通用执行器 ============
async function runOp(pdfId, label, seqBuilder, onProgress) {
  if (!ensureLib()) return null;
  try {
    const { doc, total } = await loadSource(pdfId);
    const hadOutline = hasNativeOutline(doc);

    // 给 buildFromSeq 用的源文档挂到闭包变量上
    const { seq, oldToNew, newTotal } = seqBuilder(doc, total);
    if (!seq || !seq.length) { toastError('没有可保留的页'); return null; }

    // 写库前先校验页序与映射，算错了宁可不动
    const problems = validateSeq(seq, oldToNew, newTotal, total);
    if (problems.length) throw new Error('页序校验失败：' + problems[0]);

    const out = await buildFromSeq(seq, doc);

    // 再校验一次：真正生成出来的页数必须等于预期
    const built = out.getPageCount();
    if (built !== newTotal) throw new Error(`生成页数 ${built} 与预期 ${newTotal} 不符，已放弃写入`);

    const newBytes = await out.save({ useObjectStreams: false });
    const res = await persist(pdfId, newBytes, oldToNew, total, newTotal, onProgress);

    toastSuccess(`${label}完成：${total} 页 → ${newTotal} 页${res.moved ? `，迁移笔迹 ${res.moved} 页` : ''}${res.movedLayers ? `，页上对象 ${res.movedLayers} 项` : ''}${res.rebuilt ? `，重建底图 ${res.rebuilt} 页` : ''}`);
    if (hadOutline) {
      toast('原文自带的 PDF 目录无法在重写后保留，可用 📑书签 或 📋大纲 重建', { type: 'info', duration: 5000 });
    }
    return { total, newTotal, oldToNew };
  } catch (e) {
    console.error(label + '失败', e);
    toastError(`${label}失败：${e.message || e}`);
    return null;
  }
}

// ============ 具体操作 ============
export async function deletePdfPages(pdfId, pages, onProgress) {
  const del = new Set((pages || []).map(Number).filter(n => n > 0));
  if (!del.size) { toastError('没有选中页'); return null; }
  return runOp(pdfId, '删除页', (doc, total) => seqDelete(total, [...del]), onProgress);
}

export async function insertBlankPages(pdfId, afterPage, count, onProgress) {
  return runOp(pdfId, '插入空白页', (doc, total) => {
    // 尺寸取参考页（插入点那一页，没有就用第 1 页）
    let w = 595.28, h = 841.89;
    try {
      const ref = doc.getPage(Math.min(total, Math.max(1, parseInt(afterPage) || 1)));
      const sz = ref.getSize();
      if (sz && sz.width > 0 && sz.height > 0) { w = sz.width; h = sz.height; }
    } catch (e) { }
    return seqInsertBlank(total, afterPage, count, w, h);
  }, onProgress);
}

export async function duplicatePdfPages(pdfId, pages, afterPage, onProgress) {
  const list = [...new Set((pages || []).map(Number).filter(n => n > 0))];
  if (!list.length) { toastError('没有选中页'); return null; }
  return runOp(pdfId, '复制页', (doc, total) => seqDuplicate(total, list, afterPage), onProgress);
}

// bytes：外部 PDF 的 Uint8Array/ArrayBuffer；pos：{mode:'start'|'end'|'after', page}
export async function mergeExternalPdf(pdfId, bytes, pos, onProgress) {
  if (!ensureLib()) return null;
  let extDoc = null;
  try {
    extDoc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  } catch (e) {
    toastError('外部 PDF 读取失败：' + (e.message || e));
    return null;
  }
  const extTotal = extDoc.getPageCount();
  if (!extTotal) { toastError('这个 PDF 没有页'); return null; }

  const mode0 = (pos && pos.mode) || 'end';
  const at = parseInt(pos && pos.page) || 0;

  return runOp(pdfId, '合并外部 PDF', (doc, total) => {
    const r = seqMerge(total, extTotal, mode0, at);
    // 把 ext 项补上文档引用，供 buildFromSeq 用
    r.seq.forEach(it => { if (it.kind === 'ext') it.doc = extDoc; });
    return r;
  }, onProgress);
}

// ============ 页面整理 UI ============
export function openPdfPageOps(opts) {
  const { pdfId, page = 1, selected = [], totalPages = 0, onDone, beforeOp } = opts || {};
  if (!pdfId) return toastError('缺少 PDF 信息');
  if (!ensureLib()) return;

  const sel = [...new Set((selected || []).map(Number).filter(n => n > 0))].sort((a, b) => a - b);
  let total = parseInt(totalPages) || 0;
  const cur = parseInt(page) || 1;

  let busy = false;
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 10000001, background: 'rgba(0,0,0,.55)' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', padding: '14px 16px', maxHeight: 'calc(100vh - 24px)', overflowY: 'auto', borderRadius: '12px' } });

  const status = el('div', {
    style: { display: 'none', fontSize: '12px', color: 'var(--text-2)', marginTop: '10px', lineHeight: '1.6' }
  });

  const close = () => { if (!busy) mask.remove(); };

  // 进度回传：长任务（迁移笔迹、重建底图）要能让用户看见进度，否则像卡死
  const report = (txt) => {
    status.style.display = 'block';
    status.textContent = '⏳ ' + txt;
  };

  const finish = async (res) => {
    if (!res) return;
    busy = false;
    mask.remove();
    if (typeof onDone === 'function') await onDone(res);
  };

  const guard = async (label, fn) => {
    if (busy) return;
    const ok = await confirmBox({
      title: label,
      message: '这会重写 PDF 本体，但会保留并迁移已有笔迹、页上对象（文字/胶带/纸张）、书签、自定义大纲、阅读进度与卡片反链。',
      confirmText: '开始', danger: true
    });
    if (!ok) return;
    busy = true;
    // 重写前先把当前页的笔迹落库，否则迁移动到的是旧数据，这一页刚画的会丢
    if (typeof beforeOp === 'function') {
      try { await beforeOp(); } catch (e) { console.warn('操作前保存失败', e); }
    }
    status.style.display = 'block';
    status.textContent = '⏳ ' + label + '中，请勿关闭页面…';
    try {
      const res = await fn();
      if (res) await finish(res);
      else { busy = false; status.textContent = '操作未完成。'; }
    } catch (e) {
      busy = false;
      status.textContent = '失败：' + (e.message || e);
    }
  };

  const btn = (label, fn, danger) => el('button', {
    class: 'btn btn-sm ' + (danger ? 'btn-danger' : 'btn-ghost'),
    text: label,
    style: { width: '100%', minHeight: '26px', height: '26px', padding: '0 8px', fontSize: '11px', marginBottom: '4px', justifyContent: 'center' },
    onClick: fn
  });

  const sec = (title, children) => el('div', { style: { marginBottom: '10px', paddingTop: '8px', borderTop: '1px solid rgba(0,0,0,.06)' } }, [
    el('div', { style: { fontSize: '11px', fontWeight: '700', color: 'var(--primary-dark)', marginBottom: '5px' }, text: title }),
    ...children
  ]);

  // —— 标题 ——
  box.innerHTML = '';
  box.appendChild(el('h3', { text: '🧰 页面整理（安全版）', style: { margin: '0 0 8px', fontSize: '15px', fontWeight: '700' } }));
  const SUB_TEXT = () => `共 ${total || '?'} 页 · 当前第 ${cur} 页。笔迹/页上对象/书签/大纲/进度/反链都会跟着迁移。`;
  const subTitle = el('div', {
    style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '10px', lineHeight: '1.5', padding: '6px 8px', background: 'rgba(142,202,230,.10)', borderRadius: '6px' },
    text: SUB_TEXT()
  });
  box.appendChild(subTitle);
  box.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--danger)', margin: '-4px 0 12px', lineHeight: '1.4' }, text: '⚠ 原文自带的目录重写后会丢失；自己加的 📑书签 / 📋大纲 不受影响。' }));

  // 总页数没传进来时，从 pdfs 记录里补一下（只影响提示文案和输入框上限）
  if (!total) {
    (async () => {
      try {
        const rec = await dbGet('pdfs', pdfId);
        const n = parseInt(rec && rec.pages) || 0;
        if (n > 0) {
          total = n;
          subTitle.textContent = SUB_TEXT();
        }
      } catch (e) { }
    })();
  }

  // ① 删除页
  box.appendChild(sec('① 删除页', [
    btn(sel.length ? `🗑 删除选中 ${sel.length} 页（第 ${sel.slice(0, 10).join('、')}${sel.length > 10 ? '…' : ''}）` : '🗑 删除页（请先在缩略图里多选）', () => {
      if (!sel.length) return toastError('请先在缩略图面板里勾选要删除的页');
      guard('删除页', () => deletePdfPages(pdfId, sel, report));
    }, true)
  ]));

  // ② 插入空白页
  const countInput = el('input', {
    type: 'number', min: '1', max: '50', value: '1',
    style: { width: '52px', height: '24px', minHeight: '24px', textAlign: 'center', borderRadius: '5px', border: '1px solid rgba(0,0,0,0.14)', fontSize: '11px', background: 'var(--card)', color: 'var(--text)' }
  });
  const posInput = el('input', {
    type: 'number', min: '0', max: String(total || 9999), value: String(cur),
    style: { width: '52px', height: '24px', minHeight: '24px', textAlign: 'center', borderRadius: '5px', border: '1px solid rgba(0,0,0,0.14)', fontSize: '11px', background: 'var(--card)', color: 'var(--text)' }
  });

  box.appendChild(sec('② 插入空白页', [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' } }, [
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '在第' }),
      posInput,
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '页之后，插入' }),
      countInput,
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '张' }),
    ]),
    btn('➕ 插入空白页', () => guard('插入空白页', () => insertBlankPages(pdfId, posInput.value, countInput.value, report)))
  ]));

  // ③ 复制页
  const dupPos = el('input', {
    type: 'number', min: '0', max: String(total || 9999), value: String(cur),
    style: { width: '52px', height: '24px', minHeight: '24px', textAlign: 'center', borderRadius: '5px', border: '1px solid rgba(0,0,0,0.14)', fontSize: '11px', background: 'var(--card)', color: 'var(--text)' }
  });

  box.appendChild(sec('③ 复制页', [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' } }, [
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '把选中页复制一份插到第' }),
      dupPos,
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '页之后' }),
    ]),
    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px' }, text: '复制的副本只复制版面内容，不复制笔迹。' }),
    btn(sel.length ? `⧉ 复制选中 ${sel.length} 页` : '⧉ 复制页（请先在缩略图里多选）', () => {
      if (!sel.length) return toastError('请先在缩略图面板里勾选要复制的页');
      guard('复制页', () => duplicatePdfPages(pdfId, sel, dupPos.value, report));
    })
  ]));

  // ④ 合并外部 PDF
  const mergeMode = { mode: 'end', page: cur };
  const mergePos = el('input', {
    type: 'number', min: '1', max: String(total || 9999), value: String(cur),
    style: { width: '52px', height: '24px', minHeight: '24px', textAlign: 'center', borderRadius: '5px', border: '1px solid rgba(0,0,0,0.14)', fontSize: '11px', background: 'var(--card)', color: 'var(--text)', display: 'none' }
  });
  const mkMode = (id, label) => {
    const node = el('div', {
      text: label,
      style: {
        fontSize: '11px', padding: '2px 8px', borderRadius: '5px', cursor: 'pointer', minHeight: '22px',
        border: '1px solid rgba(0,0,0,0.12)',
        background: mergeMode.mode === id ? 'var(--primary)' : 'transparent',
        color: mergeMode.mode === id ? '#fff' : 'var(--text-2)'
      },
      onClick: (ev) => {
        mergeMode.mode = id;
        const row = ev.currentTarget.parentNode;
        Array.from(row.children).forEach(c => {
          const on = c.dataset.m === id;
          c.style.background = on ? 'var(--primary)' : 'transparent';
          c.style.color = on ? '#fff' : 'var(--text-2)';
        });
        mergePos.style.display = id === 'after' ? 'inline-block' : 'none';
      }
    });
    node.dataset.m = id;
    return node;
  };
  const modeRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' } }, [
    mkMode('start', '最前面'),
    mkMode('end', '最后面'),
    mkMode('after', '第 N 页后'),
  ]);

  box.appendChild(sec('④ 合并外部 PDF', [
    modeRow,
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' } }, [mergePos]),
    btn('📎 选择 PDF 并插入…', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.pdf,application/pdf';
      input.style.display = 'none';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        input.remove();
        if (!f) return;
        const bytes = new Uint8Array(await f.arrayBuffer());
        guard('合并外部 PDF', () => mergeExternalPdf(pdfId, bytes, {
          mode: mergeMode.mode,
          page: parseInt(mergePos.value) || cur,
        }, report));
      };
      document.body.appendChild(input);
      input.click();
    })
  ]));

  box.appendChild(status);
  box.appendChild(el('div', { style: { marginTop: '4px' } }, [
    el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', style: { width: '100%', minHeight: '26px', height: '26px', fontSize: '11px' }, onClick: close })
  ]));

  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) close(); };
  document.body.appendChild(mask);
}
