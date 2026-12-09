// src/views/annotatorPdfScroll.js
// 标注页里的「📜 连读」：所有页竖着铺开、连续滚动
//   - 已标注的页直接显示「笔迹合成图」（和阅读器同一套取图逻辑：images 表 pdf_<id>_page_<n>）
//   - 没标注的页用 pdf.js 现场渲染，只渲染视野内的页
//   - 点任意一页 → 带着 beforeJump 保存后，跳到那一页进入标注
//   - 护眼模式与标注页共用同一个偏好

import { el, clear } from '../utils/dom.js';
import { toastError, toastSuccess } from '../ui/toast.js';
import { dbGet } from '../db.js';
import { ensurePdfJs } from '../utils/deps.js';
import { getEyeMode, setEyeMode, EYE_MODES, getEyeModeDef, applyEyeBackground } from './annotatorEye.js';

const ROOT_ID = 'ann-pdf-scroll-root';

export function closePdfContinuousScroll() {
  const old = document.getElementById(ROOT_ID);
  if (old) {
    try { if (old.__io) old.__io.disconnect(); } catch (e) { }
    old.remove();
  }
}

export async function openPdfContinuousScroll(opts) {
  const { pdfId, page = 1, returnUrl = '', pointId = '', beforeJump } = opts || {};
  if (!pdfId) return toastError('缺少 PDF 信息');
  closePdfContinuousScroll();

  ensurePdfJs();
  if (!window.pdfjsLib) return toastError('PDF 引擎未加载');

  let rec = null;
  try { rec = await dbGet('pdfs', pdfId); } catch (e) { }
  if (!rec || !rec.blob) return toastError('PDF 文件已丢失');

  let doc = null;
  try {
    doc = await window.pdfjsLib.getDocument({ data: await rec.blob.arrayBuffer() }).promise;
  } catch (e) {
    return toastError('PDF 打开失败：' + (e.message || e));
  }
  const total = doc.numPages;
  let currentPage = parseInt(page) || 1;
  let eyeMode = getEyeMode();

  // ============ 骨架 ============
  const root = el('div', {
    id: ROOT_ID,
    style: {
      position: 'fixed', inset: '0', zIndex: '10000000',
      display: 'flex', flexDirection: 'column',
      overscrollBehaviorY: 'contain'
    }
  });
  // 连读页要盖住下面的画布，必须始终有不透明底色（护眼「关闭」时也不能是透明）
  const paintRootBg = (id) => {
    if (root) applyEyeBackground(root, id);
    if (!getEyeModeDef(id).bg) { if (root) root.style.background = '#F4F5F7'; }
    if (typeof body !== 'undefined' && body) body.style.background = id === 'night' ? '#0d0d0d' : 'transparent';
  };
  applyEyeBackground(root, eyeMode);

  const headTitle = el('div', {
    style: { fontSize: '13px', fontWeight: '600', color: eyeMode === 'night' ? '#ddd' : 'var(--text)' },
    text: `📜 连读 · 第 ${currentPage} / ${total} 页`
  });

  const eyeBtn = el('div', {
    title: '护眼', text: getEyeModeDef(eyeMode).label,
    style: { cursor: 'pointer', fontSize: '12px', padding: '3px 8px', borderRadius: '6px', border: '1px solid rgba(0,0,0,0.12)', color: eyeMode === 'night' ? '#ddd' : 'var(--text-2)' },
    onClick: (ev) => {
      ev.stopPropagation();
      const idx = EYE_MODES.findIndex(m => m.id === eyeMode);
      const next = EYE_MODES[(idx + 1) % EYE_MODES.length];
      eyeMode = next.id;
      setEyeMode(eyeMode);
      paintRootBg(eyeMode);
      eyeBtn.textContent = next.label;
      headTitle.style.color = eyeMode === 'night' ? '#ddd' : 'var(--text)';
    }
  });

  const closeBtn = el('div', {
    title: '回到标注（当前页）', text: '✕',
    style: { cursor: 'pointer', fontSize: '15px', color: eyeMode === 'night' ? '#ddd' : 'var(--text-2)', padding: '2px 8px', borderRadius: '6px' },
    onClick: () => exitToAnnotate()
  });

  const head = el('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px',
      padding: '8px 12px', flexShrink: '0',
      background: eyeMode === 'night' ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.72)',
      backdropFilter: 'blur(6px)', borderBottom: '1px solid rgba(0,0,0,0.08)'
    }
  }, [headTitle, el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [eyeBtn, closeBtn])]);

  const body = el('div', {
    style: {
      flex: '1', overflowY: 'auto', overflowX: 'hidden',
      WebkitOverflowScrolling: 'touch',
      padding: '10px 0 60px',
      background: eyeMode === 'night' ? '#0d0d0d' : 'transparent'
    }
  });

  root.appendChild(head);
  root.appendChild(body);
  paintRootBg(eyeMode);
  document.body.appendChild(root);

  // 退出：回到「当前视野页」去标注
  async function exitToAnnotate(target) {
    const dest = parseInt(target) || currentPage;
    try { if (typeof beforeJump === 'function') await beforeJump(); } catch (e) { }
    closePdfContinuousScroll();
    const ru = returnUrl ? `&returnUrl=${encodeURIComponent(returnUrl)}` : '';
    const pid = pointId ? `&pointId=${pointId}` : '';
    window.location.hash = `#/annotate/pdf_${pdfId}_page_${dest}?pdfId=${pdfId}&page=${dest}${ru}${pid}&isPdf=true`;
  }

  // ============ 逐页铺开 ============
  // 用第 1 页的比例做占位，避免滚动条跳动
  let ratio = 0.72;
  try {
    const p1 = await doc.getPage(1);
    const vp1 = p1.getViewport({ scale: 1 });
    ratio = vp1.height / vp1.width || 0.72;
  } catch (e) { }

  const cells = [];
  const stack = el('div', {
    style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', width: '100%' }
  });
  body.appendChild(stack);

  for (let p = 1; p <= total; p++) {
    const isCur = p === currentPage;
    const cv = document.createElement('canvas');
    cv.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;background:#fff;';

    const pageBox = el('div', {
      style: {
        position: 'relative', width: '100%', maxWidth: '820px',
        aspectRatio: '1 / ' + ratio, background: '#fff',
        boxShadow: '0 2px 10px rgba(0,0,0,0.10)',
        outline: isCur ? '3px solid var(--primary)' : 'none',
        outlineOffset: '-1px'
      }
    }, [cv]);

    const chip = el('div', {
      text: String(p),
      style: {
        position: 'absolute', right: '6px', bottom: '6px', fontSize: '11px',
        padding: '1px 7px', borderRadius: '999px',
        background: 'rgba(255,255,255,0.86)', color: '#555',
        border: '1px solid rgba(0,0,0,0.08)', pointerEvents: 'none'
      }
    });
    pageBox.appendChild(chip);

    const markBtn = el('div', {
      text: '✎ 标注',
      style: {
        position: 'absolute', left: '6px', top: '6px', fontSize: '11px',
        padding: '2px 8px', borderRadius: '999px', cursor: 'pointer',
        background: 'rgba(142,202,230,0.9)', color: '#123', opacity: '0', transition: 'opacity .2s'
      }
    });
    pageBox.appendChild(markBtn);

    pageBox.addEventListener('pointerenter', () => { markBtn.style.opacity = '1'; });
    pageBox.addEventListener('pointerleave', () => { markBtn.style.opacity = '0'; });
    pageBox.addEventListener('click', () => exitToAnnotate(p));

    cv.__page = p;
    cv.__box = pageBox;
    cv.__rendered = false;
    cells.push(cv);
    stack.appendChild(pageBox);
  }

  // 宽高比要等页面真实宽度出来再定，先把 canvas 撑满父级
  const resize = () => {
    cells.forEach(c => {
      if (c.__rendered) return;
      const w = c.__box.clientWidth;
      if (w > 0) c.style.height = '100%';
    });
  };
  resize();

  // ============ 懒渲染 ============
  const queue = [];
  let rendering = false;

  const renderOne = async (cv) => {
    const p = cv.__page;
    if (cv.__rendered) return;
    cv.__rendered = true;

    // 1) 有标注 → 直接用合成图
    try {
      const saved = await dbGet('images', `pdf_${pdfId}_page_${p}`);
      if (saved && saved.annotatedBlob) {
        const url = URL.createObjectURL(saved.annotatedBlob);
        const im = new Image();
        await new Promise(r => { im.onload = r; im.onerror = r; im.src = url; });
        const w = im.naturalWidth || cv.__box.clientWidth;
        const h = im.naturalHeight || w * ratio;
        cv.width = w; cv.height = h;
        cv.__box.style.aspectRatio = w + ' / ' + h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(im, 0, 0, w, h);
        URL.revokeObjectURL(url);
        return;
      }
    } catch (e) { }

    // 2) 没标注 → pdf.js 渲染
    try {
      const pg = await doc.getPage(p);
      const vp0 = pg.getViewport({ scale: 1 });
      const targetW = Math.min(1400, Math.max(700, cv.__box.clientWidth * 1.6));
      const scale = targetW / vp0.width;
      const vp = pg.getViewport({ scale });
      cv.width = Math.floor(vp.width);
      cv.height = Math.floor(vp.height);
      cv.__box.style.aspectRatio = vp.width + ' / ' + vp.height;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    } catch (e) {
      // 渲染失败就留白，别把整页搞崩
    }
  };

  const flush = async () => {
    if (rendering) return;
    rendering = true;
    while (queue.length) {
      if (!document.getElementById(ROOT_ID)) { rendering = false; return; }
      const cv = queue.shift();
      if (!cv || !cv.isConnected) continue;
      await renderOne(cv);
      await new Promise(r => setTimeout(r, 0));
    }
    rendering = false;
  };

  const io = new IntersectionObserver((entries) => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      const cv = en.target;
      io.unobserve(cv);
      queue.push(cv);
      // 顺带更新顶部页码（最靠近视口中心的那页）
      const p = cv.__page;
      if (p) {
        currentPage = p;
        headTitle.textContent = `📜 连读 · 第 ${currentPage} / ${total} 页`;
      }
    });
    flush();
  }, { root: body, rootMargin: '600px' });

  cells.forEach(c => io.observe(c));
  root.__io = io;

  // 滚到进入时的那一页
  setTimeout(() => {
    const target = cells[currentPage - 1];
    if (target && target.__box) target.__box.scrollIntoView({ block: 'start' });
  }, 80);
}
