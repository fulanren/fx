// src/views/quizMarkTools.js
// 做题过程中的题干 / 材料标注，以及每题草稿。
// - 标注：沿用卡片编辑页富文本工具栏的「标记工具」（保留智能/撤销重做/清格式，去掉搜替/链接/复制粘贴/清空全文），
//   另加画笔（粗细 -/+ 默认 2、可调颜色）与橡皮擦（粗细 -/+，默认比画笔大 5 = 7，圆形/方形）。按题保存，不改题目本体。
// - 草稿：同样一套富文本 + 画笔工具，可导入图片并对图片画线标记，方便与答案对照。按题单独保存。
// - 笔迹按「内容坐标」保存（叠加 editor.scrollTop），文本滚动时笔迹跟随文字移动。

import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { buildTextToolbar } from './textToolbar.js';
import { sanitizeRichHtml, escapeHtml, openQuizImageSourceSheet, hydrateRichEditor } from '../utils/quizRich.js';
import { enableImageWidgets } from '../utils/imgWidget.js';
import { enableDragReorder } from '../ui/reorder.js';
import { materialOfQuestion } from '../utils/quizMaterials.js';
import { getMark, saveMark, deleteMark } from '../utils/quizMarks.js';
import { getDraft, saveDraft, deleteDraft } from '../utils/quizDrafts.js';

// 画笔预设色与「背景高亮」面板一致（黑 / 粉 / 青 / 深蓝 / 红色系），方形色块
// 画笔预设色与「背景高亮」面板完全一致：粉红 / 深蓝黑 / 青 / 深青 + 斜纹（透明/清除）
const BLUE = '#4A90E2';
const PEN_COLORS = ['#EF476F', '#2B2D42', '#118AB2', '#073B4C', 'transparent'];
const PEN_TRANSPARENT_BG = 'repeating-linear-gradient(45deg, #eee, #eee 2px, #fff 2px, #fff 4px)';
const DEF_PEN_SIZE = 2;
const DEF_ERASER_SIZE = DEF_PEN_SIZE + 5; // 橡皮擦默认比画笔大 5（=7）

function drawStrokes(ctx, strokes) {
  (strokes || []).forEach(s => {
    if (!s || !Array.isArray(s.points) || !s.points.length) return;
    ctx.save();
    ctx.strokeStyle = s.color || '#e74c3c';
    ctx.fillStyle = s.color || '#e74c3c';
    ctx.lineWidth = Math.max(1, Number(s.size) || DEF_PEN_SIZE);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.points.length === 1) {
      ctx.beginPath();
      ctx.arc(s.points[0][0], s.points[0][1], Math.max(1, Number(s.size) || DEF_PEN_SIZE) / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      s.points.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.stroke();
    }
    ctx.restore();
  });
}

/** 找到笔迹所属滚动面：editor 为整页，mat:N 为第 N 个材料块 */
function surfaceEl(root, surface) {
  if (!surface || surface === 'editor') return null;
  const all = [...root.querySelectorAll('.qz-mat-block')];
  return all.find(n => n.getAttribute('data-qz-surface') === surface)
    || all.find((_, i) => `mat:${i}` === surface)
    || null;
}

/** 按滚动面绘制笔迹：材料块内笔迹跟着材料内容滚动，并裁剪在材料框内 */
function drawSurfaceStrokes(ctx, list, surface, root, parent, scrollEl = null) {
  if (!list || !list.length) return;
  const el = surfaceEl(root, surface);
  if (surface && surface !== 'editor' && !el) return;
  const pr = parent.getBoundingClientRect();
  ctx.save();
  let offX = 0, offY = 0;
  if (el) {
    const er = el.getBoundingClientRect();
    const x = er.left - pr.left, y = er.top - pr.top;
    ctx.beginPath();
    ctx.rect(x, y, er.width, er.height);
    ctx.clip();
    offX = x - (el.scrollLeft || 0);
    offY = y - (el.scrollTop || 0);
  } else if (scrollEl) {
    offY = -scrollEl.scrollTop;
  }
  ctx.translate(offX, offY);
  drawStrokes(ctx, list);
  ctx.restore();
}

/** 在展示容器上叠加已保存的笔迹（只读，pointer-events:none） */
export function createMarkOverlay(strokes = []) {
  const canvas = document.createElement('canvas');
  canvas.className = 'qz-mark-overlay';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2;border-radius:6px;';
  const draw = () => {
    const parent = canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const groups = new Map();
    (strokes || []).forEach(s => {
      const key = (s && s.surface) || 'editor';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    });
    groups.forEach((list, key) => drawSurfaceStrokes(ctx, list, key, parent, parent));
  };
  requestAnimationFrame(draw);
  try {
    const ro = new ResizeObserver(draw);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    canvas._markRO = ro;
  } catch (_) { }
  // 材料块独立滚动时重绘，笔迹跟随材料内容
  try { canvas.parentElement?.addEventListener('scroll', draw, true); } catch (_) { }
  return canvas;
}

/** 题干+材料合成一份可标注的富文本（标注只作用于当前用户，不改题目本体） */
export function markSourceHtml(q) {
  const parts = [];
  const m = materialOfQuestion(q);
  if (m) {
    const body = m.html || escapeHtml(m.text || '').replace(/\r?\n/g, '<br>');
    parts.push(`<div class="qz-mat-block" data-qz-surface="mat:0" style="background:rgba(74,144,226,.06);border-left:3px solid #4A90E2;border-radius:5px;padding:4px 7px;margin-bottom:6px;overflow-y:auto;overscroll-behavior:contain;"><b style="color:#4A90E2;">${escapeHtml(m.label || '材料')}</b><br>${body}</div>`);
  }
  const stem = q.stemHtml || escapeHtml(q.stem || '').replace(/\r?\n/g, '<br>');
  parts.push(`<div>${stem}</div>`);
  return parts.join('');
}

/** 打开标注 / 草稿面板。mode='mark' 标注题干材料；mode='draft' 写本题草稿 */
export function openMarkSheet({ question, onSaved, mode = 'mark' } = {}) {
  if (!question) return;
  const q = question;
  const isDraft = mode === 'draft';
  const store = isDraft
    ? { get: getDraft, save: saveDraft, del: deleteDraft }
    : { get: getMark, save: saveMark, del: deleteMark };
  let panelApi = null;   // buildTextToolbar 返回的收藏颜色 API（与文字颜色面板共用）

  const existing = store.get(q.id) || {};
  let strokes = Array.isArray(existing.strokes) ? existing.strokes.map(s => ({ ...s, points: (s.points || []).map(p => [...p]) })) : [];
  let drawMode = null;       // null | 'pen' | 'eraser'
  let curColor = PEN_COLORS[0];
  let penSize = DEF_PEN_SIZE;
  let eraserSize = DEF_ERASER_SIZE;
  let eraserShape = 'circle';
  let activeStroke = null;
  let isPointerDown = false;   // 触屏 pointermove 的 e.buttons 不可靠，改用按压标志判断擦除

  // ---- 撤销 / 重做：基于内容快照的独立历史栈（不依赖 execCommand 那种不可靠的撤销栈） ----
  let history = [];
  let histIdx = -1;
  let histTimer = null;
  let restoring = false;
  const snapshot = () => ({
    html: editor.innerHTML,
    strokes: strokes.map(s => ({ ...s, points: (s.points || []).map(p => [...p]) })),
  });
  const snapshotsEqual = (a, b) => !!a && !!b && a.html === b.html && JSON.stringify(a.strokes) === JSON.stringify(b.strokes);
  const recordHistory = () => {
    if (restoring) return;
    const snap = snapshot();
    if (snapshotsEqual(history[histIdx], snap)) return;
    history = history.slice(0, histIdx + 1);
    history.push(snap);
    if (history.length > 60) history.shift();
    histIdx = history.length - 1;
  };
  const applyHistory = (idx) => {
    if (idx < 0 || idx >= history.length) return;
    restoring = true;
    histIdx = idx;
    const snap = history[idx];
    editor.innerHTML = snap.html;
    strokes = snap.strokes.map(s => ({ ...s, points: (s.points || []).map(p => [...p]) }));
    restoring = false;
    refresh();
  };

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: '98000', alignItems: 'center', padding: '10px' } });
  const box = el('div', {
    class: 'confirm-box confirm-box--compact',
    style: { maxWidth: '900px', width: '96%', height: '90vh', maxHeight: '90vh', padding: '0', display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: '14px' },
  });

  // ---- 顶部 ----
  box.appendChild(el('div', {
    style: { display: 'flex', alignItems: 'center', gap: '5px', padding: '5px 8px', borderBottom: '1px solid var(--border, rgba(0,0,0,.1))', flexShrink: '0', background: 'var(--card)', flexWrap: 'wrap' }
  }, [
    el('h3', { text: isDraft ? '📝 本题草稿' : '✏️ 标注题干 / 材料', style: { margin: '0', fontSize: '14px', flex: '1', minWidth: '120px' } }),
    el('span', { text: isDraft ? '草稿只保存在本机，方便与答案对照' : '标注只保存在本机，不影响题目本体', style: { fontSize: '10px', color: 'var(--text-3)' } }),
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: isDraft ? '清除草稿' : '清除标注', style: { padding: '3px 8px', fontSize: '11px', minHeight: '0', color: '#EF476F' }, onClick: () => { store.del(q.id); toastSuccess(isDraft ? '已清除草稿' : '已清除标注'); mask.remove(); if (onSaved) onSaved(); } }),
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '3px 8px', fontSize: '11px', minHeight: '0' }, onClick: () => mask.remove() }),
    el('button', {
      type: 'button', class: 'btn btn-sm btn-primary', text: isDraft ? '保存草稿' : '保存标注',
      style: { padding: '3px 10px', fontSize: '11px', minHeight: '0' },
      onClick: () => {
        clearTimeout(histTimer); recordHistory(); // 保存前把最后一次输入写入历史
        const ok = store.save(q.id, { html: sanitizeRichHtml(editor.innerHTML), strokes });
        if (!ok) { toastError('保存失败'); return; }
        toastSuccess(isDraft ? '草稿已保存' : '标注已保存');
        mask.remove();
        if (onSaved) onSaved();
      },
    }),
  ]));

  // ---- 富文本工具栏：精简标记工具（去掉字号前的工具、清空全文） ----
  const toolbarWrap = el('div', { style: { padding: '2px 5px', borderBottom: '1px solid var(--border,rgba(0,0,0,.08))', background: 'var(--bg)', flexShrink: '0', maxHeight: '40%', overflowY: 'auto', overflowX: 'hidden' } });
  box.appendChild(toolbarWrap);

  // ---- 标注工具行：文字 / 画笔 / 橡皮擦 / 导入图片 / 清空笔迹 ----
  const markRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', padding: '3px 5px', borderBottom: '1px solid var(--border,rgba(0,0,0,.08))', background: 'var(--bg)', flexShrink: '0' } });
  const penaltyBtn = (text, title) => el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text, title, style: { padding: '2px 7px', fontSize: '11px', minHeight: '0' } });
  const textBtn = penaltyBtn('✍️ 文字', '退出画笔/橡皮擦，继续编辑文字');
  const penBtn = penaltyBtn('🖌 画笔', '在内容上自由画线，可调粗细与颜色');
  const eraserBtn = penaltyBtn('🧽 橡皮擦', '擦除笔迹，可调粗细、形状');
  const imgBtn = penaltyBtn('🖼 导入图片', '插入图片，可在图片上画线标记');
  imgBtn.onclick = () => { setMode(null); openQuizImageSourceSheet(editor); };
  const clearStrokeBtn = penaltyBtn('清空笔迹', '');
  clearStrokeBtn.style.color = '#EF476F';
  clearStrokeBtn.onclick = async () => {
    if (!strokes.length) { toastError('当前没有笔迹'); return; }
    const ok = await confirmBox({ title: '清空笔迹', message: '确定清空本页全部画笔笔迹吗？文字与图片不会删除。', confirmText: '清空笔迹', danger: true });
    if (ok) { strokes = []; refresh(); recordHistory(); toastSuccess('笔迹已清空'); }
  };
  const penOpts = el('div', { style: { display: 'none', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--text-2)' } });
  const eraseOpts = el('div', { style: { display: 'none', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--text-2)' } });
  markRow.append(textBtn, penBtn, eraserBtn, imgBtn, clearStrokeBtn, penOpts, eraseOpts);
  box.appendChild(markRow);

  // ---- 可编辑内容 + 笔迹画布 ----
  const stage = el('div', { style: { position: 'relative', flex: '1', minHeight: '120px', overflow: 'hidden', background: 'var(--card)' } });
  const editor = el('div', {
    contenteditable: 'true', class: 'rich-text-editor qz-rich-field',
    'data-placeholder': isDraft ? '在这里写草稿…（可粘贴 / 导入图片，图片可用画笔画线）' : '在这里标注题干 / 材料…',
    style: { width: '100%', height: '100%', overflowY: 'auto', padding: '8px 10px', fontSize: '14px', lineHeight: '1.6', outline: 'none', color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', cursor: 'text', boxSizing: 'border-box' },
  });
  editor.innerHTML = sanitizeRichHtml(existing.html || (isDraft ? '' : markSourceHtml(q)));
  if (/data-img-id=/.test(editor.innerHTML)) hydrateRichEditor(editor);
  // 材料块独立滚动，并尽量占满剩余高度，避免下方大片空白
  const applyMaterialScroll = () => {
    const mats = [...editor.querySelectorAll('.qz-mat-block')];
    mats.forEach((mat, i) => {
      if (!mat.getAttribute('data-qz-surface')) mat.setAttribute('data-qz-surface', `mat:${i}`);
      mat.style.position = mat.style.position || 'relative';
      mat.style.overflowY = 'auto';
      mat.style.overscrollBehavior = 'contain';
    });
    if (!mats.length || !stage.isConnected || !stage.clientHeight) return;
    const otherH = [...editor.children].filter(n => !n.classList.contains('qz-mat-block'))
      .reduce((sum, n) => sum + n.offsetHeight + (parseFloat(getComputedStyle(n).marginBottom) || 0), 0);
    mats.forEach(mat => { mat.style.maxHeight = Math.max(120, stage.clientHeight - otherH - 26) + 'px'; });
    requestAnimationFrame(() => { try { refresh(); } catch (_) { } });
  };
  const canvas = document.createElement('canvas');

  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:2;touch-action:none;pointer-events:none;';
  // 画笔/橡皮模式下材料右侧的滑动手柄：避免画布挡住原生滚动条
  const scrollHandle = el('div', {
    text: '⇅',
    title: '拖动滑动材料（画笔/橡皮模式下）',
    style: {
      position: 'absolute', right: '4px', top: '0', width: '16px', height: '0', display: 'none',
      alignItems: 'center', justifyContent: 'center', zIndex: '5', borderRadius: '8px',
      background: 'rgba(74,144,226,.22)', color: BLUE, fontSize: '12px', fontWeight: '700',
      touchAction: 'none', cursor: 'ns-resize', userSelect: 'none',
    },
  });
  stage.append(editor, canvas, scrollHandle);
  box.appendChild(stage);
  applyMaterialScroll();
  try { new ResizeObserver(applyMaterialScroll).observe(stage); } catch (_) { }

  // ---- 粗细 -/+ 控件（默认 2） ----
  const sizeStepper = (getVal, setVal, min, max) => {
    const label = el('span', { text: String(getVal()), style: { minWidth: '14px', textAlign: 'center', display: 'inline-block', fontSize: '11px' } });
    const btnStyle = { width: '16px', height: '16px', padding: '0', lineHeight: '1', minHeight: '0', fontSize: '12px', borderRadius: '4px' };
    const minus = el('button', { type: 'button', text: '−', title: '减小', style: { ...btnStyle }, onClick: () => { const v = Math.max(min, getVal() - 1); setVal(v); label.textContent = String(v); } });
    const plus = el('button', { type: 'button', text: '+', title: '增大', style: { ...btnStyle }, onClick: () => { const v = Math.min(max, getVal() + 1); setVal(v); label.textContent = String(v); } });
    return el('div', { style: { display: 'flex', alignItems: 'center', gap: '2px' } }, [minus, label, plus]);
  };

  // 画笔设置：粗细 -/+ + 颜色面板（收藏 / 自定义 / 管理，与文字颜色面板同一套）
  const colorDot = el('span', {
    style: { width: '10px', height: '10px', flex: 'none', borderRadius: '2px', background: curColor === 'transparent' ? PEN_TRANSPARENT_BG : curColor, border: '1px solid rgba(0,0,0,.2)' }
  });
  const penColorBtn = el('button', {
    type: 'button', class: 'btn btn-sm btn-ghost',
    title: `当前画笔颜色：${curColor} · 打开颜色面板`,
    style: { padding: '2px 6px', fontSize: '11px', minHeight: '0', display: 'inline-flex', alignItems: 'center', gap: '3px' },
    onMousedown: (e) => e.preventDefault(),
  }, [el('span', { text: '🎨 画笔颜色' }), colorDot]);
  penColorBtn.onclick = () => openPenColorPanel(penColorBtn);
  const setPenColor = (c) => {
    curColor = c;
    colorDot.style.background = c === 'transparent' ? PEN_TRANSPARENT_BG : c;
    penColorBtn.title = `当前画笔颜色：${c} · 打开颜色面板`;
  };
  penOpts.append(el('span', { text: '粗细' }), sizeStepper(() => penSize, v => { penSize = v; }, 1, 40), penColorBtn);

  // 橡皮设置：粗细 -/+ + 形状（无框选范围）
  const shapeSel = el('select', { style: { padding: '2px 5px', fontSize: '11px', border: '1px solid var(--border)', borderRadius: '5px', background: 'var(--bg)', color: 'var(--text)' }, onChange: (e) => { eraserShape = e.target.value; } }, [
    el('option', { value: 'circle', text: '圆形橡皮' }),
    el('option', { value: 'square', text: '方形橡皮' }),
  ]);
  eraseOpts.append(el('span', { text: '粗细' }), sizeStepper(() => eraserSize, v => { eraserSize = v; }, 1, 80), shapeSel);

  // ---- 工具栏上下文（buildTextToolbar 需要注入 getter / 回调） ----
  let savedRange = null, isPanelOpen = false, currentColor = '#000';
  const abort = new AbortController();
  const form = { content: '', explanation: '' };
  const ctx = {
    get activeEditor() { return editor; },
    get currentColor() { return currentColor; }, set currentColor(v) { currentColor = v; },
    get savedRange() { return savedRange; }, set savedRange(v) { savedRange = v; },
    get isPanelOpen() { return isPanelOpen; }, set isPanelOpen(v) { isPanelOpen = v; },
    markLite: true,
    form, explainInput: editor, contentInput: editor,
    docSignal: abort.signal, entityId: 'new',
    pushHistory: recordHistory,
    queueSave: () => { },
    // 关键：保存当前选区，否则点工具栏按钮后无法把格式应用到选中文字
    saveExplainRange: () => {
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const r = sel.getRangeAt(0);
          if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange();
        }
      } catch (_) { }
    },
    syncActiveForm: () => { },
    showImageSourceSheet: () => openQuizImageSourceSheet(editor),
    pushHistory: () => { }, toastSuccess, toastError,
  };
  // 选区变化时保存，保证顶部那一排标记工具能应用到已选中的文字
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0);
      if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange();
    }
  }, { signal: abort.signal });

  const prevUndo = window.doUndoGlobal, prevRedo = window.doRedoGlobal;
  let tb = null;
  try {
    tb = buildTextToolbar(ctx, []); // 不传搜替 / 链接按钮
    panelApi = tb.panels || null;
    toolbarWrap.appendChild(tb.wrapper);
    tb.wrapper.style.marginBottom = '0';
  } catch (err) {
    console.warn('[quizMarkTools] 工具栏初始化失败', err);
    toolbarWrap.appendChild(el('div', { text: '文字工具加载失败，仍可使用画笔 / 橡皮擦。', style: { fontSize: '11px', color: 'var(--text-3)', padding: '4px 2px' } }));
  }
  // ---- 画笔颜色面板：与文字颜色面板同款（收藏 / 自定义 / 管理 / 取消 / 内联） ----
  let penColorPanel = null;
  let penColorPanelAbort = null;
  const closePenColorPanel = () => {
    if (!penColorPanel) return;
    const p = penColorPanel;
    penColorPanel = null;
    try { penColorPanelAbort?.abort(); } catch (_) { }
    penColorPanelAbort = null;
    p.remove();
  };
  function openPenColorPanel(anchor) {
    closePenColorPanel();
    const pa = panelApi;
    if (!anchor) return;
    if (!pa) { toastError('颜色面板暂不可用'); return; }
    penColorPanelAbort = new AbortController();
    const panel = el('div', {
      class: 'edit-point-panel',
      style: {
        display: 'flex', flexDirection: 'column', gap: '6px', position: 'fixed', zIndex: '99999',
        width: '270px', padding: '10px', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,.15)', background: 'var(--card)',
      },
    });
    document.body.appendChild(panel);
    penColorPanel = panel;
    let docked = false;
    let floatStyle = panel.style.cssText;
    const place = () => {
      if (docked) return;
      const r = anchor.getBoundingClientRect();
      panel.style.left = Math.max(6, Math.min(r.left, window.innerWidth - 276)) + 'px';
      panel.style.top = Math.max(6, Math.min(r.bottom + 4, window.innerHeight - 160)) + 'px';
    };
    const rebuild = () => {
      panel.innerHTML = '';
      const preview = el('span', { style: { width: '10px', height: '10px', flex: 'none', borderRadius: '2px', background: curColor === 'transparent' ? '#fff' : curColor, border: '1px solid rgba(0,0,0,.2)' } });
      panel.appendChild(el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', fontWeight: 'bold', gap: '4px', flexWrap: 'nowrap' },
      }, [
        el('span', { text: '🎨 画笔颜色', style: { whiteSpace: 'nowrap' } }),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flex: '0 0 auto' } }, [
          el('button', {
            type: 'button', class: 'btn btn-sm btn-ghost', text: '⭐ 收藏', title: '收藏当前画笔颜色',
            style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', fontSize: '10px', fontWeight: 'normal', color: '#B8860B', background: 'rgba(255,209,102,.2)', border: '1px solid rgba(255,209,102,.4)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' },
            onPointerDown: (e) => e.preventDefault(),
            onClick: (e) => {
              e.preventDefault(); e.stopPropagation();
              pa.addFavoriteColor(curColor === 'transparent' ? '#ffffff' : curColor, 1);
              toastSuccess('已收藏颜色'); rebuild();
            },
          }),
          el('label', {
            class: 'btn btn-sm btn-ghost', title: '自定义画笔颜色',
            style: { height: '18px', minHeight: '18px', padding: '0 4px', display: 'flex', alignItems: 'center', gap: '2px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', background: 'rgba(186,225,255,.3)', border: '1px solid rgba(186,225,255,.6)', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative' },
          }, [
            preview,
            el('span', { text: '自定义' }),
            el('input', {
              type: 'color', value: curColor === 'transparent' ? '#ffffff' : curColor,
              style: { position: 'absolute', inset: '0', opacity: '0', cursor: 'pointer', width: '100%', height: '100%' },
              onInput: (e) => { setPenColor(e.target.value); preview.style.background = e.target.value; },
            }),
          ]),
          el('button', {
            type: 'button', class: 'btn btn-sm btn-ghost', text: '管理',
            style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--primary-dark)', whiteSpace: 'nowrap' },
            onClick: (e) => { e.preventDefault(); e.stopPropagation(); pa.openFavoriteManager(panel, 'kg_fav_colors'); },
          }),
          el('button', {
            type: 'button', class: 'btn btn-sm btn-ghost', text: '取消',
            style: { padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', fontWeight: 'normal', color: 'var(--text-2)', whiteSpace: 'nowrap' },
            onPointerDown: (e) => e.preventDefault(),
            onClick: (e) => { e.preventDefault(); e.stopPropagation(); closePenColorPanel(); },
          }),
        ]),
      ]));
      const favs = (pa.getFavoriteColors() || []).map(c => typeof c === 'string' ? c : c.hex).filter(Boolean);
      const all = [...PEN_COLORS];
      favs.forEach(c => { if (!all.includes(c)) all.push(c); });
      if (curColor && !all.includes(curColor)) all.push(curColor);
      let order = [];
      try { order = JSON.parse(localStorage.getItem('kg_pen_color_order') || '[]'); } catch (_) { }
      if (!Array.isArray(order)) order = [];
      const ordered = [...order.filter(c => all.includes(c)), ...all.filter(c => !order.includes(c))];
      const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 18px)', gap: '3px', justifyContent: 'start' } });
      ordered.forEach(c => {
        const sw = el('div', {
          style: {
            width: '18px', height: '18px', background: c === 'transparent' ? PEN_TRANSPARENT_BG : c,
            borderRadius: '3px', border: c === curColor ? '2px solid var(--text)' : '1px solid rgba(0,0,0,.1)',
            cursor: 'pointer', boxSizing: 'border-box',
          },
          title: `${c}（长按拖动排序）`, 'data-pen-color-sort': '1',
          onPointerDown: (e) => e.preventDefault(),
          onClick: (e) => { e.preventDefault(); setPenColor(c); closePenColorPanel(); },
        });
        sw._colorValue = c;
        grid.appendChild(sw);
      });
      enableDragReorder(grid, '[data-pen-color-sort="1"]', (nodes) => {
        const next = nodes.map(n => n._colorValue).filter(v => v !== undefined);
        try { localStorage.setItem('kg_pen_color_order', JSON.stringify(next)); } catch (_) { }
      });
      panel.appendChild(grid);
      panel.appendChild(el('button', {
        type: 'button', text: docked ? '⇧ 浮层' : '⇩ 内联',
        style: { alignSelf: 'flex-end', padding: '0 4px', height: '18px', minHeight: '18px', fontSize: '10px', color: 'var(--text-2)', background: 'transparent', border: 'none', cursor: 'pointer' },
        onPointerDown: (e) => e.preventDefault(),
        onClick: (e) => { e.preventDefault(); e.stopPropagation(); toggleDock(); },
      }));
    };
    const toggleDock = () => {
      if (!docked) {
        floatStyle = panel.style.cssText;
        docked = true;
        Object.assign(panel.style, { position: 'static', width: '100%', boxShadow: 'none', zIndex: 'auto', marginTop: '4px' });
        penOpts.appendChild(panel);
      } else {
        docked = false;
        document.body.appendChild(panel);
        panel.style.cssText = floatStyle;
        place();
      }
      rebuild();
    };
    panel.addEventListener('refresh-req', rebuild);
    document.addEventListener('pointerdown', (e) => {
      if (panel.contains(e.target) || anchor.contains(e.target)) return;
      closePenColorPanel();
    }, true, { signal: penColorPanelAbort.signal });
    rebuild();
    place();
  }

  // 用内容快照历史栈实现撤销 / 重做（execCommand 的撤销栈对 innerHTML 初始化的内容不可靠）
  window.doUndoGlobal = () => { editor.focus(); applyHistory(histIdx - 1); };
  window.doRedoGlobal = () => { editor.focus(); applyHistory(histIdx + 1); };
  const restoreGlobals = () => {
    if (prevUndo === undefined) delete window.doUndoGlobal; else window.doUndoGlobal = prevUndo;
    if (prevRedo === undefined) delete window.doRedoGlobal; else window.doRedoGlobal = prevRedo;
  };

  // ---- 绘制 ----
  // 笔迹按「滚动面」锚定：editor 用编辑器内容坐标，mat:N 用材料块内部内容坐标。
  // 材料块独立滚动时只重绘对应面的笔迹，文字与笔迹始终贴合。
  const firstMaterial = () => editor.querySelector('.qz-mat-block');
  const refresh = () => {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, rect.width, rect.height);
    const groups = new Map();
    strokes.forEach(s => {
      const key = s.surface || 'editor';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    });
    groups.forEach((list, key) => drawSurfaceStrokes(c, list, key, editor, stage, editor));
    const mat = firstMaterial();
    if (drawMode && mat) {
      const mr = mat.getBoundingClientRect();
      scrollHandle.style.display = 'flex';
      scrollHandle.style.top = (mr.top - rect.top + 4) + 'px';
      scrollHandle.style.height = Math.max(24, mr.height - 8) + 'px';
    } else {
      scrollHandle.style.display = 'none';
    }
  };
  requestAnimationFrame(refresh);
  try { new ResizeObserver(refresh).observe(stage); } catch (_) { }
  // 编辑器与材料块的滚动都触发重绘（scroll 用捕获，材料块是内部滚动容器）
  editor.addEventListener('scroll', refresh, { signal: abort.signal, capture: true });

  // 初始快照（撤销栈底）
  history = [snapshot()];
  histIdx = 0;
  editor.addEventListener('input', () => {
    clearTimeout(histTimer);
    histTimer = setTimeout(recordHistory, 260);
  }, { signal: abort.signal });

  // 判断指针落在哪个滚动面：临时穿透画布，取真正的 DOM 目标
  const surfaceAt = (e) => {
    const old = canvas.style.pointerEvents;
    canvas.style.pointerEvents = 'none';
    let target = null;
    try { target = document.elementFromPoint(e.clientX, e.clientY); } catch (_) { }
    canvas.style.pointerEvents = old;
    const mat = target && target.closest ? target.closest('.qz-mat-block') : null;
    if (mat && editor.contains(mat)) {
      const mats = [...editor.querySelectorAll('.qz-mat-block')];
      return { id: mat.getAttribute('data-qz-surface') || `mat:${mats.indexOf(mat)}`, el: mat };
    }
    return { id: 'editor', el: null };
  };
  const pointOf = (e, surface) => {
    const sr = stage.getBoundingClientRect();
    if (surface.el) {
      const r = surface.el.getBoundingClientRect();
      return [e.clientX - r.left + surface.el.scrollLeft, e.clientY - r.top + surface.el.scrollTop];
    }
    return [e.clientX - sr.left, e.clientY - sr.top + editor.scrollTop];
  };
  // 点到线段的距离平方，用于橡皮擦「按线段擦除」
  const distToSegSq = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx, cy = ay + t * dy;
    const ex = px - cx, ey = py - cy;
    return ex * ex + ey * ey;
  };
  // 擦掉落在橡皮笔尖范围内的笔迹（只擦同一滚动面），返回是否有变化
  const eraseAt = (x, y, surfaceId) => {
    const r = eraserSize / 2;
    const r2 = r * r;
    let changed = false;
    const next = [];
    strokes.forEach(s => {
      if ((s.surface || 'editor') !== surfaceId) { next.push(s); return; }
      const pts = s.points || [];
      if (!pts.length) { changed = true; return; }
      let kept = [];
      if (pts.length === 1) {
        const p = pts[0];
        const hit = eraserShape === 'square'
          ? (Math.abs(p[0] - x) <= r && Math.abs(p[1] - y) <= r)
          : (((p[0] - x) ** 2 + (p[1] - y) ** 2) <= r2);
        if (hit) { changed = true; return; }
        next.push({ ...s, points: pts });
        return;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const hit = eraserShape === 'square'
          ? !(Math.max(a[0], b[0]) + r < x || Math.min(a[0], b[0]) - r > x || Math.max(a[1], b[1]) + r < y || Math.min(a[1], b[1]) - r > y)
          : (distToSegSq(x, y, a[0], a[1], b[0], b[1]) <= r2);
        if (hit) { changed = true; continue; }
        if (!kept.length) kept.push(a);
        kept.push(b);
      }
      if (kept.length >= 2) next.push({ ...s, points: kept });
      else if (kept.length) changed = true;
    });
    if (changed) strokes = next;
    return changed;
  };

  // 触屏在材料上纵向拖动时改为滚动材料，短按/横向移动仍可画笔或擦除
  let pendingTouch = null;
  const removeStroke = (s) => {
    const i = strokes.indexOf(s);
    if (i >= 0) strokes.splice(i, 1);
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!drawMode) return;
    e.preventDefault();
    isPointerDown = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
    const surf = surfaceAt(e);
    const p = pointOf(e, surf);
    pendingTouch = null;
    if (drawMode === 'pen') {
      activeStroke = { surface: surf.id, color: curColor, size: penSize, points: [p] };
      strokes.push(activeStroke);
      if (e.pointerType === 'touch' && surf.el) {
        pendingTouch = { el: surf.el, id: surf.id, startX: e.clientX, lastY: e.clientY, stroke: activeStroke, switched: false };
      }
    } else if (drawMode === 'eraser') {
      eraseAt(p[0], p[1], surf.id);
      if (e.pointerType === 'touch' && surf.el) {
        pendingTouch = { el: surf.el, id: surf.id, startX: e.clientX, lastY: e.clientY, stroke: null, switched: false };
      }
    }
    refresh();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawMode) return;
    e.preventDefault();
    if (pendingTouch && !pendingTouch.switched) {
      const dy = pendingTouch.lastY - e.clientY;
      const dx = e.clientX - pendingTouch.startX;
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        pendingTouch.switched = true;
        if (pendingTouch.stroke) removeStroke(pendingTouch.stroke);
        if (activeStroke === pendingTouch.stroke) activeStroke = null;
      }
    }
    if (pendingTouch && pendingTouch.switched) {
      pendingTouch.el.scrollTop += pendingTouch.lastY - e.clientY;
      pendingTouch.lastY = e.clientY;
      refresh();
      return;
    }
    let surf;
    if (pendingTouch) surf = { id: pendingTouch.id, el: pendingTouch.el };
    else if (activeStroke) surf = { id: activeStroke.surface, el: surfaceEl(editor, activeStroke.surface) };
    else surf = surfaceAt(e);
    const p = pointOf(e, surf);
    if (drawMode === 'pen' && activeStroke) activeStroke.points.push(p);
    else if (drawMode === 'eraser' && isPointerDown) eraseAt(p[0], p[1], surf.id);
    refresh();
  });
  const endPointer = () => {
    if (pendingTouch && pendingTouch.switched) {
      pendingTouch = null; isPointerDown = false; refresh(); return;
    }
    pendingTouch = null;
    if (!activeStroke && !isPointerDown) return;
    activeStroke = null; isPointerDown = false;
    refresh();
    recordHistory();
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  // 鼠标滚轮在材料区域直接滚动材料
  canvas.addEventListener('wheel', (e) => {
    if (!drawMode) return;
    const surf = surfaceAt(e);
    if (!surf.el) return;
    surf.el.scrollTop += e.deltaY;
    surf.el.scrollLeft += e.deltaX;
    e.preventDefault();
    refresh();
  }, { passive: false, signal: abort.signal });

  // 材料右侧滑动手柄：画笔/橡皮模式下也能稳稳拖动材料
  let handleDrag = null;
  scrollHandle.addEventListener('pointerdown', (e) => {
    const mat = firstMaterial();
    if (!mat) return;
    e.preventDefault(); e.stopPropagation();
    handleDrag = { mat, startY: e.clientY, top: mat.scrollTop, pid: e.pointerId };
    try { scrollHandle.setPointerCapture(e.pointerId); } catch (_) { }
  });
  scrollHandle.addEventListener('pointermove', (e) => {
    if (!handleDrag || (e.pointerId !== undefined && handleDrag.pid !== e.pointerId)) return;
    handleDrag.mat.scrollTop = handleDrag.top + (e.clientY - handleDrag.startY) * 2;
    refresh();
  });
  const endHandle = () => { handleDrag = null; };
  scrollHandle.addEventListener('pointerup', endHandle);
  scrollHandle.addEventListener('pointercancel', endHandle);

  const setMode = (mode) => {
    drawMode = mode;
    if (mode !== 'pen') closePenColorPanel();
    penOpts.style.display = mode === 'pen' ? 'flex' : 'none';
    eraseOpts.style.display = mode === 'eraser' ? 'flex' : 'none';
    canvas.style.pointerEvents = mode ? 'auto' : 'none';
    canvas.style.cursor = mode === 'pen' ? 'crosshair' : mode === 'eraser' ? 'cell' : 'default';
    editor.style.cursor = mode ? 'default' : 'text';
    [penBtn, eraserBtn, textBtn].forEach(b => {
      const on = (b === penBtn && mode === 'pen') || (b === eraserBtn && mode === 'eraser') || (b === textBtn && !mode);
      b.style.background = on ? 'rgba(74,144,226,.12)' : '';
      b.style.color = on ? '#4A90E2' : '';
      b.style.border = on ? '1px solid rgba(74,144,226,.35)' : '';
    });
    refresh();
  };
  penBtn.onclick = () => setMode('pen');
  eraserBtn.onclick = () => setMode('eraser');
  textBtn.onclick = () => setMode(null);
  setMode(null);

  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  const origRemove = mask.remove.bind(mask);
  mask.remove = () => {
    restoreGlobals();
    try { closePenColorPanel(); } catch (_) { }
    try { window.__wbDeselectImage?.(); } catch (_) { }
    origRemove();
  };
  document.body.appendChild(mask);
  requestAnimationFrame(applyMaterialScroll);
  // 草稿/标注里的图片与卡片编辑一致：点选后可缩放、置顶置底、移除
  enableImageWidgets();
}
