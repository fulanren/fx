// src/views/pdfInlineAnnotate.js
// PDF 阅读器「就地标注」模式
// ------------------------------------------------------------
// 与 annotator.js 的区别：
//   annotator.js 是「独立画板」——一次只画一页，进入/退出都要跳路由。
//   本模块是「原地叠层」——在阅读器每一页上方盖一张透明画布，
//   想标哪一页就滚到哪一页直接画，不需要离开阅读器。
//
// 数据完全兼容：写回的还是 images 表里的 pdf_<id>_page_<n> 记录
//   originalBlob / strokeBlob / annotatedBlob / width / height
// 所以用完整画板打开同一页，能看到这里画的笔迹；缩略图、连读页也一样。

import { el } from '../utils/dom.js';
import { dbGet, dbPut } from '../db.js';
import { toast, toastError, toastSuccess } from '../ui/toast.js';
import * as store from '../store.js';
import { drawSmoothCurve, drawArrow, drawRect, drawLine } from '../utils/canvas.js';

const HOLDER_CLASS = 'pdf-inline-holder';
const CANVAS_CLASS = 'pdf-inline-stroke';
const BAR_ID = 'pdf-inline-annotate-bar';
const INK_KEY = 'kg_inline_ink';
const WIDTH_KEY = 'kg_inline_width';

let S = null; // 会话状态

const COLORS = ['#e03131', '#f08c00', '#fab005', '#2f9e44', '#1971c2', '#7048e8', '#e8590c', '#343a40', '#868e96', '#ffffff'];

const SHAPES = [
  { id: 'line', label: '直线', icon: '／' },
  { id: 'arrow', label: '箭头', icon: '↗' },
  { id: 'rect', label: '矩形', icon: '▭' },
  { id: 'ellipse', label: '椭圆', icon: '◯' },
];

// ============ 工具函数 ============

function toBlob(canvas) {
  return new Promise((r) => canvas.toBlob((b) => r(b), 'image/png'));
}

function imgFromBlob(blob) {
  if (!blob) return Promise.resolve(null);
  return new Promise((resolve) => {
    let url;
    try { url = URL.createObjectURL(blob); } catch (e) { return resolve(null); }
    const im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); resolve(im.width ? im : null); };
    im.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    im.src = url;
  });
}

function pageKeyOf(num) {
  return `pdf_${S.adapter.pdfId}_page_${num}`;
}

function pageCanvasOf(wrap) {
  if (!wrap) return null;
  return wrap.querySelector(`canvas:not(.${CANVAS_CLASS})`);
}

function numOfWrap(wrap) {
  const m = /^pdf-page-wrap-(\d+)$/.exec(wrap && wrap.id || '');
  return m ? parseInt(m[1]) : 0;
}

function setStatus() {
  const bar = document.getElementById(BAR_ID);
  if (!bar || !S) return;
  const n = (S.adapter.getCurrentPage && S.adapter.getCurrentPage()) || 0;
  const pageText = bar.querySelector('.ia-page-text');
  if (pageText) pageText.textContent = n ? `第 ${n} 页` : '';
  const dot = bar.querySelector('.ia-dot');
  const st = n ? S.pages.get(n) : null;
  if (dot) dot.style.background = (st && st.eraserUsed) ? '#e8590c' : 'var(--primary)';
}

// ============ 页面状态 ============

function getState(num) {
  let st = S.pages.get(num);
  if (!st) {
    st = {
      num,
      ready: false,
      wrap: null,
      holder: null,
      canvas: null,
      ctx: null,
      delta: null,
      dctx: null,
      W: 1000,
      H: 1400,
      rec: null,
      baseStroke: null,
      ops: [],
      redo: [],
      clearAll: false,
      clearBackup: null,
      eraserUsed: false,
      dirty: false,
      savedCount: 0,     // 已经写进库的 ops 数量，增量合成用
      forceRebuild: false, // 撤销到已保存之前 → 合成图必须从原图重建
      loading: null,
    };
    S.pages.set(num, st);
  }
  return st;
}

// 尺寸口径：优先用 images 记录里的 W/H（完整画板就是这么存的），
// 没有记录时用阅读器画布像素尺寸。所有笔迹坐标都活在这个坐标系里，
// 显示时按 CSS 百分比拉伸，所以两边永远对得上。
async function ensureMeasure(st, wrap) {
  if (st.ready) return true;
  const c = pageCanvasOf(wrap);
  const rec = await dbGet('images', pageKeyOf(st.num)).catch(() => null);
  st.rec = rec || null;
  const w = (rec && Number(rec.width)) || (c && c.width) || 0;
  const h = (rec && Number(rec.height)) || (c && c.height) || 0;
  if (!w || !h) return false;
  st.W = w;
  st.H = h;
  st.ready = true;
  st.baseStroke = await imgFromBlob(rec && rec.strokeBlob);
  return true;
}

// ============ 渲染 ============

function drawOp(ctx, op) {
  const pts = op.points || [];
  switch (op.tool) {
    case 'pen': {
      drawSmoothCurve(ctx, pts, op.color, op.width);
      break;
    }
    case 'highlighter': {
      ctx.save();
      ctx.globalAlpha = 0.32;
      drawSmoothCurve(ctx, pts, op.color, op.width * 4);
      ctx.restore();
      break;
    }
    case 'eraser': {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      drawSmoothCurve(ctx, pts, '#000', op.width * 2.6);
      ctx.restore();
      break;
    }
    case 'line':
    case 'arrow':
    case 'rect':
    case 'ellipse': {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (!a || !b) break;
      if (op.tool === 'line') drawLine(ctx, a.x, a.y, b.x, b.y, op.color, op.width);
      else if (op.tool === 'arrow') drawArrow(ctx, a.x, a.y, b.x, b.y, op.color, op.width);
      else if (op.tool === 'rect') drawRect(ctx, a.x, a.y, b.x, b.y, op.color, op.width);
      else {
        ctx.save();
        ctx.strokeStyle = op.color;
        ctx.lineWidth = op.width;
        ctx.beginPath();
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
        ctx.ellipse(cx, cy, Math.max(rx, 0.5), Math.max(ry, 0.5), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      break;
    }
    case 'text': {
      if (!op.text) break;
      ctx.save();
      ctx.fillStyle = op.color;
      ctx.textBaseline = 'top';
      ctx.font = `${op.size || 18}px sans-serif`;
      String(op.text).split('\n').forEach((line, i) => {
        ctx.fillText(line, op.x, op.y + i * (op.size || 18) * 1.35);
      });
      ctx.restore();
      break;
    }
    default:
      break;
  }
}

// delta = 「上次保存之后新增的笔迹」，只用来跟已保存的合成图叠加（避免旧笔迹画两遍）
function renderDelta(st) {
  if (!st.dctx) return;
  const d = st.dctx;
  d.setTransform(1, 0, 0, 1, 0, 0);
  d.clearRect(0, 0, st.W, st.H);
  const from = Math.max(0, st.savedCount || 0);
  st.ops.slice(from).forEach((op) => drawOp(d, op));
}

function renderAll(st) {
  if (!st.ctx) return;
  const ctx = st.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, st.W, st.H);
  if (!st.clearAll && st.baseStroke) {
    try { ctx.drawImage(st.baseStroke, 0, 0, st.W, st.H); } catch (e) { }
  }
  st.ops.forEach((op) => drawOp(ctx, op));
  renderDelta(st);
}

// ============ 挂载到某一页 ============

function bindPointer(st, cv) {
  let drawing = null;
  let raf = 0;

  const ptOf = (e) => {
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height) return { x: 0, y: 0 };
    return {
      x: (e.clientX - r.left) / r.width * st.W,
      y: (e.clientY - r.top) / r.height * st.H,
    };
  };

  const liveSegment = (op, from, to) => {
    const ctx = st.ctx;
    ctx.save();
    ctx.globalCompositeOperation = op.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = op.tool === 'highlighter' ? 0.32 : 1;
    ctx.strokeStyle = op.color;
    ctx.lineWidth = op.tool === 'eraser' ? op.width * 2.6 : op.tool === 'highlighter' ? op.width * 4 : op.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };

  cv.addEventListener('pointerdown', (e) => {
    if (!S || !S.on) return;
    if (S.tool === 'hand') return;
    // 手指默认留给滚动，只有开启「手指绘制」才接管
    if (e.pointerType === 'touch' && !S.fingerDraw) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    e.stopPropagation();

    const p = ptOf(e);

    if (S.tool === 'text') {
      openTextInput(st, p);
      return;
    }
    if (S.tool === 'eyedropper') {
      pickColor(st, p);
      return;
    }

    try { cv.setPointerCapture(e.pointerId); } catch (err) { }

    const op = {
      tool: S.tool,
      color: S.color,
      width: S.width,
      points: [p],
    };
    drawing = op;
    st.redo = [];
  });

  cv.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    if (e.pointerType === 'touch' && !S.fingerDraw) return;
    e.preventDefault();
    e.stopPropagation();

    const p = ptOf(e);
    const last = drawing.points[drawing.points.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.4 && Math.abs(last.y - p.y) < 0.4) return;
    drawing.points.push(p);

    if (drawing.tool === 'pen' || drawing.tool === 'highlighter' || drawing.tool === 'eraser') {
      liveSegment(drawing, last || p, p);
      return;
    }

    // 形状：每次移动整体重绘 + 预览
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = 0;
      renderAll(st);
      drawOp(st.ctx, { ...drawing, points: [drawing.points[0], p] });
    });
  });

  const finish = (e) => {
    if (!drawing) return;
    const op = drawing;
    drawing = null;
    if (e) { try { e.stopPropagation(); } catch (err) { } }

    if ((op.tool === 'pen' || op.tool === 'highlighter' || op.tool === 'eraser') && op.points.length < 2) {
      // 点一下就当作一个圆点
      op.points.push({ x: op.points[0].x + 0.6, y: op.points[0].y + 0.6 });
    }
    if (op.tool === 'eraser') {
      st.eraserUsed = true;
      warnLayersOnce(st);
    }
    st.ops.push(op);
    renderAll(st);
    st.dirty = true;
    scheduleSave(st);
    setStatus();
  };

  cv.addEventListener('pointerup', finish);
  cv.addEventListener('pointercancel', finish);
  cv.addEventListener('pointerleave', (e) => { if (drawing && e.pointerType === 'mouse' && e.buttons === 0) finish(e); });

  // 别让点击穿透到页面（页面点击会切当前页 / 多选）
  ['click', 'dblclick', 'contextmenu'].forEach((ev) => {
    cv.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'contextmenu') e.preventDefault(); });
  });

  // 滚轮不拦，保留页面滚动
}

function openTextInput(st, p) {
  const wrap = st.wrap;
  if (!wrap) return;
  const old = wrap.querySelector('.ia-text-input');
  if (old) old.remove();

  const rect = st.canvas.getBoundingClientRect();
  const leftPct = (p.x / st.W) * 100;
  const topPct = (p.y / st.H) * 100;

  const ta = el('textarea', {
    class: 'ia-text-input',
    style: {
      position: 'absolute',
      left: leftPct + '%',
      top: topPct + '%',
      minWidth: '120px',
      maxWidth: '70%',
      minHeight: '34px',
      padding: '4px 6px',
      border: '2px solid var(--primary)',
      borderRadius: '6px',
      background: 'rgba(255,255,255,0.95)',
      color: S.color,
      fontSize: Math.max(13, Math.round(st.W * 0.016)) + 'px',
      lineHeight: '1.35',
      zIndex: '12',
      outline: 'none',
      resize: 'both',
      pointerEvents: 'auto',
      userSelect: 'text',
      webkitUserSelect: 'text',
    },
    placeholder: '输入文字，Enter 完成',
  });
  // 视觉字号跟随显示比例，避免页宽被压小后字看不见
  const shown = rect.width ? rect.width / st.W : 1;
  ta.style.fontSize = Math.max(12, Math.round((st.W * 0.016) * shown)) + 'px';

  wrap.appendChild(ta);
  setTimeout(() => ta.focus(), 30);

  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const text = ta.value.trim();
    ta.remove();
    if (!text) return;
    st.ops.push({
      tool: 'text',
      color: S.color,
      width: S.width,
      x: p.x,
      y: p.y,
      size: Math.max(12, Math.round(st.W * 0.016)),
      text,
    });
    renderAll(st);
    st.dirty = true;
    scheduleSave(st);
  };

  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { done = true; ta.remove(); }
  });
  ta.addEventListener('blur', commit);
}

async function pickColor(st, p) {
  try {
    // 取的是页面本身的颜色（叠层只有笔迹，透明处没用）
    const c = pageCanvasOf(st.wrap);
    if (!c || !c.width) return;
    const r0 = c.getBoundingClientRect();
    if (!r0.width || !r0.height) return;
    const px = Math.round(p.x / st.W * c.width);
    const py = Math.round(p.y / st.H * c.height);
    const d = c.getContext('2d').getImageData(Math.max(0, Math.min(c.width - 1, px)), Math.max(0, Math.min(c.height - 1, py)), 1, 1).data;
    const r = Math.round(d[0] * 0.8), g = Math.round(d[1] * 0.8), b = Math.round(d[2] * 0.8);
    const hex = '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
    S.color = hex;
    localStorage.setItem(INK_KEY, hex);
    paintBar();
  } catch (e) { }
  setTool('pen');
}

function warnLayersOnce(st) {
  if (st.__warned) return;
  const k = pageKeyOf(st.num);
  const has = ['kg_text_', 'kg_tape_', 'kg_paper_'].some((p) => {
    try { return !!localStorage.getItem(p + k); } catch (e) { return false; }
  });
  if (!has) return;
  st.__warned = true;
  toast('本页有文字/胶带/纸张对象：用橡皮或清空保存后，这一页只保留笔迹（其它对象请到完整画板编辑）', { duration: 5200 });
}

async function buildForWrap(st, wrap) {
  const c = pageCanvasOf(wrap);
  if (!c) return false;

  // 从视野外滚回来的页，底图/记录那时被释放了，这里再读一次
  if (!st.baseStroke) {
    if (!st.rec) st.rec = await dbGet('images', pageKeyOf(st.num)).catch(() => null);
    st.baseStroke = await imgFromBlob(st.rec && st.rec.strokeBlob);
  }
  if (!S || !S.on) return false;

  // 旧容器搬走（阅读器重渲染会换 wrap 节点，但 ops 留在内存里）
  if (st.holder && st.holder.parentElement) st.holder.remove();

  const holder = el('div', {
    class: HOLDER_CLASS,
    style: {
      position: 'absolute',
      inset: '0',
      zIndex: '6',
      pointerEvents: 'none',
    },
  });

  const cv = document.createElement('canvas');
  cv.className = CANVAS_CLASS;
  cv.width = st.W;
  cv.height = st.H;
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;' +
    'touch-action:pan-y;user-select:none;pointer-events:auto;cursor:crosshair;';

  // 大字号模式下页面画布有缩放，叠层跟着缩放，否则坐标对不上
  if (c.style.transform) {
    holder.style.transform = c.style.transform;
    holder.style.transformOrigin = c.style.transformOrigin || 'top left';
  }

  holder.appendChild(cv);
  wrap.appendChild(holder);

  st.wrap = wrap;
  st.holder = holder;
  st.canvas = cv;
  st.ctx = cv.getContext('2d', { willReadFrequently: true });

  st.delta = document.createElement('canvas');
  st.delta.width = st.W;
  st.delta.height = st.H;
  st.dctx = st.delta.getContext('2d', { willReadFrequently: true });

  bindPointer(st, cv);
  applyToolCursor();

  // 正在编辑的文字框：重渲染时保留会更好，但节点已被换掉，直接放弃
  renderAll(st);
  return true;
}

async function attachWrap(wrap) {
  if (!S || !S.on || !wrap || !wrap.isConnected) return;
  const num = numOfWrap(wrap);
  if (!num) return;
  const st = getState(num);

  // 已经挂在这一页上了
  if (st.holder && st.holder.parentElement === wrap && st.canvas && st.canvas.isConnected) return;

  // 同一页并发进来只跑一次，否则会重复建容器
  if (!st.attaching) {
    st.attaching = (async () => {
      if (!st.ready) {
        const ok = await ensureMeasure(st, wrap);
        if (!ok) {
          // 画布还没渲染出尺寸，晚点再试
          setTimeout(() => { if (S && S.on) attachWrap(wrap); }, 350);
          return;
        }
      }
      if (!S || !S.on) return;
      if (st.holder && st.holder.parentElement === wrap && st.canvas && st.canvas.isConnected) return;
      await buildForWrap(st, wrap);
    })().catch((e) => { console.warn('就地标注挂载失败', e); });
  }

  try { await st.attaching; } finally { st.attaching = null; }
  if (S && S.on) setStatus();
}

// 滚动模式下几百页同时挂画布会吃掉几个 G 内存（每页 canvas ~ W×H×4 字节），
// 所以只给「视野附近的页」挂叠层，滚远了就把画布释放掉，笔迹留在内存/库里。
function observeWraps() {
  if (!S || !S.on) return;
  const wraps = document.querySelectorAll('[id^="pdf-page-wrap-"]');
  if (!('IntersectionObserver' in window)) {
    wraps.forEach((w) => attachWrap(w));
    return;
  }
  if (!S.io) {
    S.io = new IntersectionObserver((entries) => {
      if (!S || !S.on) return;
      entries.forEach((en) => {
        const num = numOfWrap(en.target);
        if (!num) return;
        if (en.isIntersecting) {
          attachWrap(en.target);
        } else {
          const st = S.pages.get(num);
          if (st) detachPage(st);
        }
      });
      setStatus();
    }, { rootMargin: '900px 0px' });
  }
  wraps.forEach((w) => {
    if (S.observed.has(w)) return;
    S.observed.add(w);
    S.io.observe(w);
  });
}

// 释放某一页的叠层（先保存，再放内存）
async function detachPage(st) {
  if (!S || !S.on || !st) return;
  const holderAtStart = st.holder;
  const canvasAtStart = st.canvas;
  if (st.saveTimer) { clearTimeout(st.saveTimer); st.saveTimer = null; }
  if (st.dirty) await savePage(st, true);
  if (!S || !S.on) return;
  if (st.dirty) return; // 保存失败就留着，别把没落库的笔迹扔掉
  // 保存期间用户又滚回来了（已经重新挂了新画布）就别拆
  if (st.canvas !== canvasAtStart || st.holder !== holderAtStart) return;

  if (st.holder && st.holder.parentElement) st.holder.remove();
  st.holder = null;
  st.canvas = null;
  st.ctx = null;
  st.delta = null;
  st.dctx = null;

  // 全部笔迹都已落库 → 丢掉内存里的底图和 ops（Blob 也一起丢，避免几十页的图堆在内存里）
  if (st.ops.length === (st.savedCount || 0) && !st.clearAll) {
    st.baseStroke = null;
    st.rec = null;
    st.ops = [];
    st.redo = [];
    st.savedCount = 0;
    st.eraserUsed = false;
    st.forceRebuild = false;
  }
}

export function reattachPdfInlineAnnotate() {
  if (S && S.on) setTimeout(observeWraps, 80);
}

// ============ 保存 ============

function scheduleSave(st) {
  if (!S) return;
  st.dirty = true;
  if (st.saveTimer) clearTimeout(st.saveTimer);
  st.saveTimer = setTimeout(() => { savePage(st, false); }, 1600);
}

async function snapshotPage(st) {
  const c = pageCanvasOf(st.wrap);
  if (!c || !c.width) return null;
  try { return await toBlob(c); } catch (e) { return null; }
}

async function savePage(st, silent = true) {
  if (!S || !S.on) return false;
  if (!st || !st.ready) return false;
  if (!st.dirty) return false;
  if (!st.ops.length && !st.clearAll) { st.dirty = false; return false; }

  const key = pageKeyOf(st.num);
  const rec = st.rec || await dbGet('images', key).catch(() => null);
  st.dirty = false;
  const opCount = st.ops.length;

  try {
    renderAll(st);
    const strokeBlob = await toBlob(st.canvas);

    // 合成底图怎么选：
    //  · 没用过橡皮/清空 → 以「已有合成图」为底，只叠上本次新增笔迹（不会把旧笔迹画两遍，也不会盖掉文字/胶带/纸张）
    //  · 用过橡皮/清空 → 已有合成图里的旧笔迹擦不掉，只能回到干净原图重建
    const erasedStyle = st.eraserUsed || st.clearAll || st.forceRebuild;
    let baseBlob = null;
    if (rec) baseBlob = erasedStyle ? (rec.originalBlob || null) : (rec.annotatedBlob || rec.originalBlob || null);
    if (!baseBlob) baseBlob = await snapshotPage(st);

    const merged = document.createElement('canvas');
    merged.width = st.W;
    merged.height = st.H;
    const mctx = merged.getContext('2d');
    mctx.fillStyle = '#FFFFFF';
    mctx.fillRect(0, 0, st.W, st.H);
    const baseImg = await imgFromBlob(baseBlob);
    if (baseImg) {
      try { mctx.drawImage(baseImg, 0, 0, st.W, st.H); } catch (e) { }
    }
    const layer = erasedStyle ? st.canvas : st.delta;
    mctx.drawImage(layer, 0, 0, st.W, st.H);

    const annotatedBlob = await toBlob(merged);

    const out = {
      ...(rec || {}),
      id: key,
      originalBlob: (rec && rec.originalBlob) || baseBlob,
      strokeBlob,
      annotatedBlob,
      width: st.W,
      height: st.H,
      dpr: (rec && rec.dpr) || window.devicePixelRatio || 1,
      source: (rec && rec.source) || 'pdf',
      name: (rec && rec.name) || key,
      createdAt: (rec && rec.createdAt) || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await dbPut('images', out);
    st.rec = out;

    // 保存之后的状态收敛：
    //  · 用过橡皮/清空/撤销回已保存点：把当前笔迹层「烤」成新的底，ops 清空（再往后就是干净的增量）
    //  · 普通增笔：只推进 savedCount，保留撤销历史，合成时只叠新增部分
    // 保存期间又画了新笔迹就不烤，留给下一次保存处理，免得把新笔迹吃掉
    const canBake = erasedStyle && st.ops.length === opCount;
    if (canBake) {
      const baked = await imgFromBlob(strokeBlob);
      st.baseStroke = baked;
      st.ops = [];
      st.redo = [];
      st.savedCount = 0;
      st.clearAll = false;
      st.clearBackup = null;
      st.eraserUsed = false;
      st.forceRebuild = false;
      renderAll(st);
    } else {
      st.savedCount = opCount;
      if (!erasedStyle) st.forceRebuild = false;
      renderDelta(st);
    }

    // 卡片反链：让卡片里出现「🔗 来自资料」，点了能跳回这一页
    if (S.adapter.pointId) {
      try {
        const pt = store.getPoint(S.adapter.pointId);
        if (pt) {
          const ids = Array.isArray(pt.imageIds) ? pt.imageIds.slice() : [];
          if (!ids.includes(key)) {
            ids.push(key);
            store.updatePoint(pt.id, { imageIds: ids });
          }
          if (S.adapter.pdfId) {
            const list = Array.isArray(pt.linkedPdfs) ? pt.linkedPdfs.slice() : [];
            const dup = list.some((x) => x && x.pdfId === S.adapter.pdfId && Number(x.page) === st.num);
            if (!dup) {
              list.push({
                pdfId: S.adapter.pdfId,
                pdfName: S.adapter.pdfName || '未命名文档',
                page: st.num,
              });
              store.updatePoint(pt.id, { linkedPdfs: list });
            }
          }
        }
      } catch (e) { console.warn('反链登记失败', e); }
    }

    // 通知阅读器把这一页的底图换成新的合成图
    try { if (S.adapter.notifySaved) S.adapter.notifySaved(st.num, annotatedBlob); } catch (e) { }
    if (!silent) { /* 静默保存，不弹 toast */ }
    return true;
  } catch (e) {
    st.dirty = true;
    console.warn('就地标注保存失败', e);
    if (!silent) toastError('保存失败：' + (e.message || e));
    return false;
  }
}

export async function saveAllPdfInline() {
  if (!S || !S.on) return;
  const jobs = [];
  S.pages.forEach((st) => {
    if (st.saveTimer) { clearTimeout(st.saveTimer); st.saveTimer = null; }
    if (st.dirty) jobs.push(savePage(st, true));
  });
  await Promise.all(jobs);
}

// ============ 工具条 ============

function btn(icon, title, onClick, opts = {}) {
  const b = el('button', {
    class: 'ia-btn',
    text: icon,
    title,
    style: {
      width: opts.wide ? 'auto' : '34px',
      height: '34px',
      minWidth: '34px',
      padding: opts.wide ? '0 10px' : '0',
      border: 'none',
      borderRadius: '9px',
      background: 'transparent',
      color: 'var(--text)',
      fontSize: '17px',
      lineHeight: '1',
      cursor: 'pointer',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      transition: 'background .15s, color .15s',
    },
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); onClick(e); },
  });
  b.dataset.tip = title;
  return b;
}

function markActive(bar) {
  const shapeTools = ['line', 'arrow', 'rect', 'ellipse'];
  bar.querySelectorAll('[data-tool]').forEach((b) => {
    const on = b.dataset.tool === S.tool ||
      (b.dataset.tool === 'shape' && shapeTools.includes(S.tool));
    b.style.background = on ? 'var(--primary)' : 'transparent';
    b.style.color = on ? '#fff' : 'var(--text)';
  });
  const f = bar.querySelector('[data-finger]');
  if (f) {
    f.style.background = S.fingerDraw ? 'rgba(42,111,151,.16)' : 'transparent';
    f.style.color = S.fingerDraw ? 'var(--primary)' : 'var(--text)';
  }
  const sw = bar.querySelector('.ia-swatch');
  if (sw) sw.style.background = S.color;
}

function paintBar() {
  const bar = document.getElementById(BAR_ID);
  if (!bar) return;
  markActive(bar);
  setStatus();
}

function closePopover() {
  document.querySelectorAll('.ia-popover').forEach((p) => p.remove());
}

function openPopover(anchor, buildFn) {
  closePopover();
  const bar = document.getElementById(BAR_ID);
  if (!bar) return;
  const pop = el('div', {
    class: 'ia-popover',
    style: {
      position: 'fixed',
      zIndex: '9999999',
      background: 'var(--card, #fff)',
      border: '1px solid rgba(0,0,0,.12)',
      borderRadius: '12px',
      boxShadow: '0 10px 26px rgba(0,0,0,.18)',
      padding: '10px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      minWidth: '186px',
    },
  });
  buildFn(pop);
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  let left = r.left + r.width / 2 - pr.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - pr.width - 8));
  let top = r.top - pr.height - 10;
  if (top < 8) top = r.bottom + 10;
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';

  setTimeout(() => {
    const off = (ev) => {
      if (!pop.contains(ev.target) && !bar.contains(ev.target)) {
        pop.remove();
        document.removeEventListener('pointerdown', off, true);
      }
    };
    document.addEventListener('pointerdown', off, true);
  }, 0);
}

function mountToolbar() {
  document.querySelectorAll('#' + BAR_ID).forEach((b) => b.remove());

  const bar = el('div', {
    id: BAR_ID,
    style: {
      position: 'fixed',
      left: '50%',
      bottom: '18px',
      transform: 'translateX(-50%)',
      zIndex: '999998',
      display: 'flex',
      alignItems: 'center',
      gap: '2px',
      padding: '6px 8px',
      background: 'var(--card, #fff)',
      border: '1px solid rgba(0,0,0,.1)',
      borderRadius: '14px',
      boxShadow: '0 8px 24px rgba(0,0,0,.18)',
      maxWidth: 'calc(100vw - 24px)',
      overflowX: 'auto',
      flexWrap: 'nowrap',
      color: 'var(--text)',
    },
  });

  const toolBtns = [
    { id: 'pen', icon: '✏️', title: '画笔' },
    { id: 'highlighter', icon: '🖍', title: '荧光笔' },
    { id: 'eraser', icon: '🧽', title: '橡皮（整块擦掉笔迹）' },
    { id: 'text', icon: 'T', title: '文字：点页面输入' },
    { id: 'hand', icon: '✋', title: '抓手：这一档不画，正常滚动' },
    { id: 'eyedropper', icon: '💧', title: '吸管：点页面取色' },
  ];
  toolBtns.forEach((t) => {
    const b = btn(t.icon, t.title, () => setTool(t.id));
    b.dataset.tool = t.id;
    bar.appendChild(b);
  });

  // 形状（弹出四选一）
  const shapeBtn = btn('▱', '形状', (e) => {
    openPopover(e.currentTarget, (pop) => {
      SHAPES.forEach((s) => {
        const row = el('button', {
          text: `${s.icon}  ${s.label}`,
          style: {
            textAlign: 'left', padding: '7px 10px', border: 'none', borderRadius: '8px',
            background: S.shape === s.id ? 'rgba(42,111,151,.14)' : 'transparent',
            color: 'var(--text)', fontSize: '14px', cursor: 'pointer',
          },
          onClick: () => { setShape(s.id); closePopover(); },
        });
        pop.appendChild(row);
      });
    });
  });
  shapeBtn.dataset.tool = 'shape';
  shapeBtn.dataset.shape = '';
  bar.appendChild(shapeBtn);

  // 分隔
  bar.appendChild(el('span', { style: { width: '1px', height: '22px', background: 'rgba(0,0,0,.10)', margin: '0 4px' } }));

  // 颜色
  const colorBtn = btn('', '颜色 / 粗细', (e) => {
    openPopover(e.currentTarget, (pop) => {
      const sw = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(5, 26px)', gap: '6px' } });
      COLORS.forEach((c) => {
        const cell = el('div', {
          style: {
            width: '26px', height: '26px', borderRadius: '7px', background: c, cursor: 'pointer',
            border: S.color.toLowerCase() === c.toLowerCase() ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.12)',
          },
          onClick: () => {
            S.color = c;
            localStorage.setItem(INK_KEY, c);
            paintBar();
            closePopover();
          },
        });
        sw.appendChild(cell);
      });
      pop.appendChild(sw);

      const custom = el('input', {
        type: 'color',
        value: S.color.startsWith('#') ? S.color : '#e03131',
        style: { width: '100%', height: '30px', border: 'none', background: 'transparent', cursor: 'pointer' },
      });
      custom.addEventListener('input', () => {
        S.color = custom.value;
        localStorage.setItem(INK_KEY, S.color);
        paintBar();
      });
      pop.appendChild(custom);

      const row = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-2)' } }, [
        el('span', { text: '粗细' }),
      ]);
      const range = el('input', {
        type: 'range', min: '1', max: '24', value: String(S.width),
        style: { flex: '1', accentColor: 'var(--primary)' },
      });
      const val = el('span', { text: String(S.width), style: { width: '18px', textAlign: 'right' } });
      range.addEventListener('input', () => {
        S.width = parseInt(range.value) || 3;
        val.textContent = String(S.width);
        localStorage.setItem(WIDTH_KEY, String(S.width));
      });
      row.appendChild(range);
      row.appendChild(val);
      pop.appendChild(row);
    });
  });
  colorBtn.className = 'ia-btn';
  colorBtn.appendChild(el('span', {
    class: 'ia-swatch',
    style: {
      display: 'block', width: '18px', height: '18px', borderRadius: '50%',
      background: S.color, border: '2px solid rgba(255,255,255,.9)', boxShadow: '0 0 0 1px rgba(0,0,0,.25)',
    },
  }));
  bar.appendChild(colorBtn);

  // 手指绘制（平板用）
  const finger = btn('🖐', '手指也能画（关掉时手指只用来滚动，触控笔照常画）', () => {
    S.fingerDraw = !S.fingerDraw;
    applyToolCursor();
    paintBar();
  });
  finger.dataset.finger = '1';
  bar.appendChild(finger);

  bar.appendChild(el('span', { style: { width: '1px', height: '22px', background: 'rgba(0,0,0,.10)', margin: '0 4px' } }));

  // 撤销 / 重做 / 清空
  bar.appendChild(btn('↶', '撤销（Ctrl+Z）', () => undo()));
  bar.appendChild(btn('↷', '重做（Ctrl+Y）', () => redo()));
  bar.appendChild(btn('🧹', '清空这一页的笔迹', () => clearPage()));

  // 页码 + 状态点（橡皮/清空过的页会变橙色，方便发现）
  const pageLabel = el('span', {
    class: 'ia-page',
    style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--text-2)', margin: '0 4px', whiteSpace: 'nowrap' },
  }, [
    el('span', { class: 'ia-dot', style: { width: '6px', height: '6px', borderRadius: '50%', background: 'var(--primary)' } }),
    el('span', { class: 'ia-page-text', text: '' }),
  ]);
  bar.appendChild(pageLabel);

  // 完成
  const finishBtn = el('button', {
    text: '完成',
    style: {
      marginLeft: '4px', padding: '0 12px', height: '34px', border: 'none', borderRadius: '9px',
      background: 'var(--primary)', color: '#fff', fontSize: '14px', fontWeight: '600', cursor: 'pointer',
      whiteSpace: 'nowrap',
    },
    onClick: async (e) => {
      e.preventDefault(); e.stopPropagation();
      await closePdfInlineAnnotate();
      toastSuccess('标注已保存');
    },
  });
  bar.appendChild(finishBtn);

  // 左上角提示（这行已并入页码，保留空位避免影响下方 appendChild 顺序）
  document.body.appendChild(bar);
  markActive(bar);
  setStatus();
  return bar;
}

function setTool(id) {
  if (!S) return;
  S.tool = id;
  applyToolCursor();
  const bar = document.getElementById(BAR_ID);
  if (bar) markActive(bar);
}
function setShape(id) {
  if (!S) return;
  S.shape = id;
  setTool(id);
}

function applyToolCursor() {
  if (!S) return;
  S.pages.forEach((st) => {
    if (!st.canvas) return;
    // 手指绘制开启时要接管触摸，否则交给浏览器滚动
    st.canvas.style.touchAction = (S.fingerDraw && S.tool !== 'hand') ? 'none' : 'pan-y';
    if (S.tool === 'hand') {
      st.canvas.style.pointerEvents = 'none';
      st.canvas.style.cursor = 'grab';
    } else {
      st.canvas.style.pointerEvents = 'auto';
      st.canvas.style.cursor = (S.tool === 'text') ? 'text' : (S.tool === 'eyedropper' ? 'copy' : 'crosshair');
    }
  });
}

function undo() {
  if (!S) return;
  const st = currentState();
  if (!st) return;
  if (st.clearAll && st.clearBackup) {
    st.ops = st.clearBackup.ops;
    st.eraserUsed = st.clearBackup.eraserUsed;
    st.clearAll = false;
    st.clearBackup = null;
    renderAll(st);
    st.dirty = true;
    scheduleSave(st);
    return;
  }
  const op = st.ops.pop();
  if (!op) { toast('本页没有可撤销的笔迹', { duration: 1200 }); return; }
  st.redo.push(op);
  // 撤销到「已经写进库」的位置之前，合成图就不能再靠增量叠了，得整套重建
  if (st.ops.length < (st.savedCount || 0)) st.forceRebuild = true;
  renderAll(st);
  st.dirty = true;
  scheduleSave(st);
}

function redo() {
  if (!S) return;
  const st = currentState();
  if (!st) return;
  const op = st.redo.pop();
  if (!op) { toast('没有可重做的笔迹', { duration: 1200 }); return; }
  st.ops.push(op);
  if (op.tool === 'eraser') { st.eraserUsed = true; warnLayersOnce(st); }
  renderAll(st);
  st.dirty = true;
  scheduleSave(st);
}

async function clearPage() {
  if (!S) return;
  const st = currentState();
  if (!st) return;
  if (!st.ops.length && !st.baseStroke && !st.clearAll) { toast('这一页还没有笔迹', { duration: 1200 }); return; }
  const ok = window.confirm(`清空第 ${st.num} 页的全部笔迹？该操作可以用 ↶ 撤销，保存后不可恢复。`);
  if (!ok) return;
  st.clearBackup = { ops: st.ops.slice(), eraserUsed: st.eraserUsed };
  st.ops = [];
  st.redo = [];
  st.clearAll = true;
  st.eraserUsed = true;
  warnLayersOnce(st);
  renderAll(st);
  st.dirty = true;
  scheduleSave(st);
  toast('已清空，记得点「完成」保存', { duration: 1600 });
}

// 当前正在看的页（工具栏上的操作作用在它上面）
function currentState() {
  if (!S) return null;
  let n = 0;
  try { n = S.adapter.getCurrentPage ? S.adapter.getCurrentPage() : 0; } catch (e) { n = 0; }
  if (n && S.pages.get(n) && S.pages.get(n).ready) return S.pages.get(n);
  // 兜底：取视野里露出最多的一页
  let best = null, bestScore = -1;
  S.pages.forEach((st) => {
    if (!st.wrap || !st.wrap.isConnected) return;
    const r = st.wrap.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const visible = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    if (visible > bestScore) { bestScore = visible; best = st; }
  });
  return best;
}

// ============ 键盘 ============

function onKeyDown(e) {
  if (!S || !S.on) return;
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    closePdfInlineAnnotate().then(() => toastSuccess('已退出标注并保存'));
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
  } else if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault(); redo();
  }
}

// ============ 对外入口 ============

export function isPdfInlineAnnotateOn() {
  return !!(S && S.on);
}

export function openPdfInlineAnnotate(adapter) {
  if (!adapter || !adapter.pdfId) { toastError('缺少 PDF 信息'); return; }
  if (S && S.on) { toast('已经在标注模式了', { duration: 1200 }); return; }

  S = {
    on: true,
    adapter,
    tool: 'pen',
    shape: 'line',
    color: (() => { try { return localStorage.getItem(INK_KEY) || '#e03131'; } catch (e) { return '#e03131'; } })(),
    width: (() => { try { return parseInt(localStorage.getItem(WIDTH_KEY) || '3') || 3; } catch (e) { return 3; } })(),
    fingerDraw: false,
    pages: new Map(),
    eraserUsed: false,
    timer: null,
    mo: null,
    io: null,
    observed: new WeakSet(),
  };

  window.__pdfAnnotateOn = true;
  mountToolbar();
  observeWraps();

  // 阅读器换页/换布局会重建 DOM，这里统一补挂
  try {
    const root = (adapter.getContainer && adapter.getContainer()) || document.body;
    if (root && 'MutationObserver' in window) {
      let t = null;
      S.mo = new MutationObserver(() => {
        if (!S || !S.on) return;
        if (t) clearTimeout(t);
        t = setTimeout(observeWraps, 120);
      });
      S.mo.observe(root, { childList: true, subtree: true });
    }
  } catch (e) { }

  // 兜底巡检：某些渲染路径不触发 mutation，就按时间补观察
  S.timer = setInterval(() => {
    if (!S || !S.on) return;
    observeWraps();
    setStatus();
  }, 1200);

  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  toast('就地标注已开启：滚到哪一页就画哪一页。手指默认用来滚动，要用手指画点工具条上的 🖐；点「完成」保存', { duration: 4200 });
}

function onPageHide() {
  if (S && S.on) { saveAllPdfInline(); }
}
function onVisibility() {
  if (S && S.on && document.visibilityState === 'hidden') { saveAllPdfInline(); }
}

export async function closePdfInlineAnnotate() {
  if (!S || !S.on) return;
  await saveAllPdfInline();

  S.on = false;
  window.__pdfAnnotateOn = false;
  if (S.timer) clearInterval(S.timer);
  if (S.mo) { try { S.mo.disconnect(); } catch (e) { } }
  if (S.io) { try { S.io.disconnect(); } catch (e) { } }
  clearTimeout(S.__reattach);

  document.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('pagehide', onPageHide);
  document.removeEventListener('visibilitychange', onVisibility);

  document.querySelectorAll('.' + HOLDER_CLASS).forEach((h) => h.remove());
  document.querySelectorAll('.ia-text-input').forEach((t) => t.remove());
  document.querySelectorAll('.ia-popover').forEach((p) => p.remove());
  document.querySelectorAll('#' + BAR_ID).forEach((b) => b.remove());

  S.pages.clear();
  S = null;
}

// 兼容：被打断/切路由时兜底清理
window.__pdfInlineCleanup = () => { try { closePdfInlineAnnotate(); } catch (e) { } };
