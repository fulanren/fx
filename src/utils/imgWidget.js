// src/utils/imgWidget.js
// 富文本内图片的可视化编辑：点选 → 8 向缩放 / 拖动移动 / 档位或自定义大小 / 删除 / 重置。
// 交互只修改 <img> 的内联样式（width/height/position/left/top），随正文 innerHTML 持久化；
// 保存/导出链路(hydrateExplainImgs / cleanExplanation / explainToSelfContained)只替换 src、保留 style，故不会丢失。
// 控制浮层挂在 body 上，永不进入正文 HTML。

let overlay = null;
let selected = null;
let state = null;
let didInit = false;
let barEl = null;
let dimBadge = null;
let sizePop = null;
let sizeLive = null;
let wInput = null;
let hInput = null;
let sizeBtn = null;
let layerTopBtn = null;
let layerBottomBtn = null;

const MIN = 16;
const MAX = 20000;
const PRESETS = [25, 50, 75, 100, 125, 150];

function pushHistory(editor) {
  try {
    if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal(editor || undefined);
  } catch (_) { }
}
function notify(editor, recordHistory = true) {
  if (!editor) return;
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  if (recordHistory) pushHistory(editor);
}
function getEditor(img) {
  return img && img.closest ? img.closest('.rich-text-editor') : null;
}
function getOffset(img) {
  return { l: parseFloat(img.style.left) || 0, t: parseFloat(img.style.top) || 0 };
}
function lockSelect() {
  try { document.body.style.userSelect = 'none'; document.body.style.webkitUserSelect = 'none'; } catch (_) {}
}
function unlockSelect() {
  try { document.body.style.userSelect = ''; document.body.style.webkitUserSelect = ''; } catch (_) {}
}

function ensureBaseDims(img) {
  if (!img._wbBaseW || !img._wbBaseH) {
    const r = img.getBoundingClientRect();
    img._wbBaseW = r.width || img.naturalWidth || 100;
    img._wbBaseH = r.height || img.naturalHeight || 100;
  }
  return { w: img._wbBaseW, h: img._wbBaseH };
}

function ensureEditorPosition(editor) {
  if (!editor) return;
  try {
    if (getComputedStyle(editor).position === 'static') editor.style.position = 'relative';
  } catch (_) {}
  if (editor._wbBaseMinH === undefined) editor._wbBaseMinH = editor.style.minHeight || '';
}

/** 拖动/缩放的图片改为相对编辑框绝对定位：不再占着文档流留下大块空白，文字正常连续排版 */
function toAbsolute(img) {
  const editor = getEditor(img);
  if (!editor) return;
  ensureEditorPosition(editor);
  if (img.style.position === 'absolute') return;
  const er = editor.getBoundingClientRect();
  const ir = img.getBoundingClientRect();
  const left = ir.left - (er.left + editor.clientLeft) + editor.scrollLeft;
  const top = ir.top - (er.top + editor.clientTop) + editor.scrollTop;
  img.style.position = 'absolute';
  img.style.display = 'block';
  img.style.margin = '0';
  img.style.maxWidth = 'none';
  img.style.left = left + 'px';
  img.style.top = top + 'px';
  img.style.width = ir.width + 'px';
  img.style.height = ir.height + 'px';
  img._wbAbs = true;
}

/** 编辑框按绝对定位图片的最低点自动撑高，保证拖到下面也仍在框内、可滚动到 */
function ensureEditorFits(editor) {
  if (!editor) return;
  if (editor._wbBaseMinH === undefined) editor._wbBaseMinH = editor.style.minHeight || '';
  let maxBottom = 0;
  editor.querySelectorAll('img').forEach(im => {
    if (im.style.position !== 'absolute') return;
    const top = parseFloat(im.style.top) || 0;
    const h = parseFloat(im.style.height) || im.offsetHeight || 0;
    maxBottom = Math.max(maxBottom, top + h + 10);
  });
  if (maxBottom > 0) {
    const base = parseFloat(editor._wbBaseMinH) || 100;
    editor.style.minHeight = Math.max(base, Math.ceil(maxBottom)) + 'px';
  } else {
    editor.style.minHeight = editor._wbBaseMinH;
  }
}

/** 兼容旧版 relative 偏移：旧版拖动后留下大段空白且位置漂移，这里直接丢掉旧 left/top 让它回到正常文字流 */
function normalizeEditorImages(editor) {
  if (!editor) return;
  let needFit = false;
  editor.querySelectorAll('img').forEach(img => {
    const pos = img.style.position;
    if (pos === 'relative') {
      const l = parseFloat(img.style.left) || 0;
      const t = parseFloat(img.style.top) || 0;
      if (l !== 0 || t !== 0) {
        img.style.position = '';
        img.style.left = '';
        img.style.top = '';
      }
    } else if (pos === 'absolute') {
      ensureEditorPosition(editor);
      needFit = true;
    }
  });
  if (needFit) ensureEditorFits(editor);
}

// 8 个缩放手柄：四角自由缩放 + 四边单独拉宽/拉高
const HANDLES = [
  ['nw', 'corner', 'nwse-resize', 'left:0;top:0;transform:translate(-50%,-50%);width:12px;height:12px;'],
  ['ne', 'corner', 'nesw-resize', 'left:100%;top:0;transform:translate(-50%,-50%);width:12px;height:12px;'],
  ['sw', 'corner', 'nesw-resize', 'left:0;top:100%;transform:translate(-50%,-50%);width:12px;height:12px;'],
  ['se', 'corner', 'nwse-resize', 'left:100%;top:100%;transform:translate(-50%,-50%);width:12px;height:12px;'],
  ['n', 'edge', 'ns-resize', 'left:50%;top:0;transform:translate(-50%,-50%);width:22px;height:8px;'],
  ['s', 'edge', 'ns-resize', 'left:50%;top:100%;transform:translate(-50%,-50%);width:22px;height:8px;'],
  ['w', 'edge', 'ew-resize', 'left:0;top:50%;transform:translate(-50%,-50%);width:8px;height:22px;'],
  ['e', 'edge', 'ew-resize', 'left:100%;top:50%;transform:translate(-50%,-50%);width:8px;height:22px;']
];

function syncSizeInputs() {
  if (!selected) return;
  const r = selected.getBoundingClientRect();
  const w = Math.round(r.width), h = Math.round(r.height);
  if (dimBadge) dimBadge.textContent = w + ' × ' + h;
  if (sizeLive) sizeLive.textContent = w + ' × ' + h + ' px';
  if (wInput && document.activeElement !== wInput) wInput.value = w;
  if (hInput && document.activeElement !== hInput) hInput.value = h;
}

function applySize(img, w, h, recordHistory = false) {
  if (!img) return;
  w = Math.min(MAX, Math.max(MIN, Math.round(w)));
  h = Math.min(MAX, Math.max(MIN, Math.round(h)));
  img.style.width = w + 'px';
  img.style.height = h + 'px';
  img.style.maxWidth = 'none';
  const editor = getEditor(img);
  if (img.style.position === 'absolute') ensureEditorFits(editor);
  positionOverlay();
  if (editor) notify(editor, recordHistory);
}

function applyScale(pct, recordHistory = true) {
  const img = selected;
  if (!img) return;
  const base = ensureBaseDims(img);
  applySize(img, base.w * pct / 100, base.h * pct / 100, recordHistory);
  syncSizeInputs();
}

function toggleSizePop() {
  if (!sizePop) return;
  const open = sizePop.style.display === 'none';
  sizePop.style.display = open ? 'block' : 'none';
  if (sizeBtn) sizeBtn.style.background = open ? '#eef5ff' : '#fff';
  if (open) {
    syncSizeInputs();
    positionOverlay();
  }
}

function buildSizePopover() {
  sizePop = document.createElement('div');
  sizePop.style.cssText = 'display:none;position:absolute;right:0;top:-4px;width:214px;padding:8px;background:#fff;border:1px solid rgba(0,0,0,.14);border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.18);pointer-events:auto;user-select:none;-webkit-user-select:none;font-size:12px;color:#333;box-sizing:border-box;';
  sizePop.addEventListener('pointerdown', (e) => e.stopPropagation());

  const titleRow = document.createElement('div');
  titleRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;';
  const t = document.createElement('span');
  t.textContent = '设置大小';
  t.style.cssText = 'font-weight:600;color:#333;';
  sizeLive = document.createElement('span');
  sizeLive.textContent = '0 × 0 px';
  sizeLive.style.cssText = 'color:#2d7ff9;font-variant-numeric:tabular-nums;font-size:11px;';
  titleRow.appendChild(t);
  titleRow.appendChild(sizeLive);
  sizePop.appendChild(titleRow);

  const presetRow = document.createElement('div');
  presetRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:7px;';
  PRESETS.forEach(pct => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = pct + '%';
    b.title = '相对选中时的大小缩放为 ' + pct + '%';
    b.style.cssText = 'flex:1 0 28%;height:24px;padding:0 4px;font-size:11px;border:1px solid rgba(0,0,0,.14);border-radius:5px;background:#f7f9fc;color:#333;cursor:pointer;touch-action:manipulation;';
    b.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      applyScale(pct, true);
      syncSizeInputs();
    });
    presetRow.appendChild(b);
  });
  sizePop.appendChild(presetRow);

  const customRow = document.createElement('div');
  customRow.style.cssText = 'display:flex;align-items:center;gap:4px;';
  const mkInput = (ph) => {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = String(MIN);
    inp.max = String(MAX);
    inp.step = '1';
    inp.placeholder = ph;
    inp.style.cssText = 'width:60px;height:24px;padding:0 4px;border:1px solid rgba(0,0,0,.16);border-radius:5px;font-size:12px;box-sizing:border-box;outline:none;color:#333;background:#fff;';
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
    return inp;
  };
  wInput = mkInput('宽');
  hInput = mkInput('高');
  const x = document.createElement('span');
  x.textContent = '×';
  x.style.cssText = 'color:#888;';
  const unit = document.createElement('span');
  unit.textContent = 'px';
  unit.style.cssText = 'color:#888;font-size:11px;';
  customRow.appendChild(wInput);
  customRow.appendChild(x);
  customRow.appendChild(hInput);
  customRow.appendChild(unit);
  sizePop.appendChild(customRow);

  const tip = document.createElement('div');
  tip.textContent = '可直接输入宽或高，等比自动换算';
  tip.style.cssText = 'margin-top:5px;font-size:10px;color:#999;line-height:1.4;';
  sizePop.appendChild(tip);

  // 输入实时生效：改宽按原比例算高，改高算宽
  wInput.addEventListener('input', () => {
    const img = selected;
    if (!img) return;
    const raw = parseFloat(wInput.value);
    if (!isFinite(raw) || raw <= 0) return;
    const w = Math.min(MAX, Math.max(MIN, raw));
    const base = ensureBaseDims(img);
    const ratio = (base.w && base.h) ? base.w / base.h : 1;
    applySize(img, w, w / ratio, false);
    syncSizeInputs();
  });
  hInput.addEventListener('input', () => {
    const img = selected;
    if (!img) return;
    const raw = parseFloat(hInput.value);
    if (!isFinite(raw) || raw <= 0) return;
    const h = Math.min(MAX, Math.max(MIN, raw));
    const base = ensureBaseDims(img);
    const ratio = (base.w && base.h) ? base.w / base.h : 1;
    applySize(img, h * ratio, h, false);
    syncSizeInputs();
  });
  const commitInput = () => {
    const img = selected;
    if (!img) return;
    if (getEditor(img)) pushHistory();
    syncSizeInputs();
  };
  wInput.addEventListener('change', commitInput);
  hInput.addEventListener('change', commitInput);
  overlay.appendChild(sizePop);
}

function buildOverlay() {
  overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;z-index:2147482000;pointer-events:none;box-sizing:border-box;touch-action:none;user-select:none;-webkit-user-select:none;';

  const frame = document.createElement('div');
  frame.style.cssText = 'position:absolute;inset:0;border:2px solid var(--primary-dark,#2d7ff9);border-radius:4px;box-sizing:border-box;pointer-events:none;';
  overlay.appendChild(frame);

  HANDLES.forEach(([name, kind, cursor, pos]) => {
    const h = document.createElement('div');
    h.setAttribute('data-corner', name);
    h.setAttribute('data-kind', kind);
    h.style.cssText = 'position:absolute;box-sizing:border-box;background:#fff;border:2px solid var(--primary-dark,#2d7ff9);border-radius:4px;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none;cursor:' + cursor + ';' + pos;
    overlay.appendChild(h);
  });

  barEl = document.createElement('div');
  barEl.style.cssText = 'position:absolute;right:0;top:-34px;display:flex;align-items:center;gap:4px;pointer-events:auto;touch-action:manipulation;';

  dimBadge = document.createElement('span');
  dimBadge.textContent = '0 × 0';
  dimBadge.title = '当前图片尺寸（实时）';
  dimBadge.style.cssText = 'height:26px;display:flex;align-items:center;padding:0 6px;font-size:11px;color:#555;background:rgba(255,255,255,.94);border:1px solid rgba(0,0,0,.1);border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.12);font-variant-numeric:tabular-nums;white-space:nowrap;pointer-events:none;';
  barEl.appendChild(dimBadge);

  const mkBtn = (text, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = title;
    b.style.cssText = 'height:26px;padding:0 8px;font-size:12px;border:1px solid rgba(0,0,0,.15);border-radius:6px;background:#fff;color:#333;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.15);touch-action:manipulation;white-space:nowrap;';
    b.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    barEl.appendChild(b);
    return b;
  };
  mkBtn('↺ 重置', '恢复图片原始大小与位置', resetSelected);
  layerTopBtn = mkBtn('置顶', '把图片放到最上层（盖住文字/其它图片）', () => applyLayer('top'));
  layerBottomBtn = mkBtn('置底', '把图片放到最下层（沉到文字/其它图片后面）', () => applyLayer('bottom'));
  sizeBtn = mkBtn('📐 尺寸', '选择预设档位或输入宽高（实时生效）', toggleSizePop);
  mkBtn('🗑 移除', '从正文中移除这张图片（不影响下方图文附件）', deleteSelected);
  overlay.appendChild(barEl);

  buildSizePopover();

  overlay.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest && e.target.closest('[data-corner]');
    if (!handle) return;
    e.stopPropagation();
    e.preventDefault();
    startResize(handle.getAttribute('data-corner'), e, handle);
  });

  document.body.appendChild(overlay);
  overlay.style.display = 'none';
}

function positionOverlay() {
  if (!selected || !overlay) return;
  if (!document.contains(selected)) { deselect(); return; }
  const r = selected.getBoundingClientRect();
  overlay.style.left = r.left + 'px';
  overlay.style.top = r.top + 'px';
  overlay.style.width = r.width + 'px';
  overlay.style.height = r.height + 'px';
  if (overlay.style.display === 'none') return;

  // 实时尺寸
  syncSizeInputs();

  // 工具栏自适应：贴近视口上边时放到图片内侧顶部，水平方向不超出视口
  if (barEl) {
    const barW = barEl.offsetWidth || 260;
    const barH = barEl.offsetHeight || 28;
    const topPos = r.top < barH + 8 ? 6 : -(barH + 6);
    barEl.style.top = topPos + 'px';
    let desiredLeft = r.right - barW;
    desiredLeft = Math.max(6, Math.min(desiredLeft, window.innerWidth - barW - 6));
    barEl.style.left = (desiredLeft - r.left) + 'px';
    barEl.style.right = 'auto';

    if (sizePop && sizePop.style.display !== 'none') {
      const popW = sizePop.offsetWidth || 214;
      let popLeft = r.right - popW;
      popLeft = Math.max(6, Math.min(popLeft, window.innerWidth - popW - 6));
      sizePop.style.left = (popLeft - r.left) + 'px';
      sizePop.style.right = 'auto';
      sizePop.style.top = (topPos + barH + 4) + 'px';
    }
  }
}
function showOverlay() {
  if (!overlay) buildOverlay();
  syncLayerButtons(selected);
  if (sizePop) { sizePop.style.display = 'none'; if (sizeBtn) sizeBtn.style.background = '#fff'; }
  overlay.style.display = 'block';
  positionOverlay();
}
function hideOverlay() {
  if (sizePop) sizePop.style.display = 'none';
  if (overlay) overlay.style.display = 'none';
}

function selectImage(img, e) {
  selected = img;
  if (!img._wbBaseStyle) img._wbBaseStyle = img.style.cssText;
  ensureBaseDims(img);
  syncLayerButtons(img);
  showOverlay();
  const r = img.getBoundingClientRect();
  state = {
    type: 'move', img, editor: getEditor(img),
    startX: e.clientX, startY: e.clientY,
    w: r.width, h: r.height,
    l: getOffset(img).l, t: getOffset(img).t,
    changed: false,
    pid: e.pointerId
  };
  lockSelect();
  try { if (e.pointerId !== undefined && img.setPointerCapture) img.setPointerCapture(e.pointerId); } catch (_) {}
  e.preventDefault();
}
function deselect() {
  selected = null;
  state = null;
  unlockSelect();
  hideOverlay();
}

function startResize(dir, e, handleEl) {
  const img = selected;
  if (!img) return;
  const editor = getEditor(img);
  // 进入缩放前先脱离文档流转为绝对定位（保持当前视觉框），后续只改宽高/位置，不留下版面空洞
  toAbsolute(img);
  ensureEditorFits(editor);
  const r = img.getBoundingClientRect();
  const off = getOffset(img);
  state = {
    type: 'resize', corner: dir, img, editor,
    startX: e.clientX, startY: e.clientY,
    w: r.width, h: r.height, l: off.l, t: off.t,
    changed: false,
    pid: e.pointerId
  };
  try { if (handleEl && e.pointerId !== undefined && handleEl.setPointerCapture) handleEl.setPointerCapture(e.pointerId); } catch (_) {}
  lockSelect();
}

function onDocDown(e) {
  if (selected && overlay && overlay.contains(e.target)) return;
  if (e.button !== undefined && e.button !== 0) { deselect(); return; }
  const t = e.target;
  if (t && t.nodeType === 1 && t.matches && t.matches('img') && t.closest('.rich-text-editor')) {
    selectImage(t, e);
  } else {
    deselect();
  }
}
function onDocMove(e) {
  if (!state || !selected) return;
  if (state.pid !== undefined && e.pointerId !== undefined && state.pid !== e.pointerId) return;
  // 鼠标已松开（例如在窗口外抬起）→ 立即结束拖动，防止图片“粘”在鼠标上乱跑
  if (e.pointerType === 'mouse' && e.buttons === 0) { onDocUp(e); return; }
  const dx = e.clientX - state.startX;
  const dy = e.clientY - state.startY;
  const img = state.img;
  if (state.type === 'move') {
    if (!state.converted && img.style.position !== 'absolute') {
      toAbsolute(img);
      state.converted = true;
      const off = getOffset(img);
      state.l = off.l; state.t = off.t;
      state.w = parseFloat(img.style.width) || state.w;
      state.h = parseFloat(img.style.height) || state.h;
    }
    const editor = state.editor || getEditor(img);
    if (editor) {
      ensureEditorPosition(editor);
      const maxLeft = Math.max(0, editor.clientWidth - state.w);
      let l = state.l + dx;
      let t = state.t + dy;
      l = Math.max(0, Math.min(maxLeft, l));
      t = Math.max(0, t);
      img.style.left = l + 'px';
      img.style.top = t + 'px';
      ensureEditorFits(editor);
    } else {
      img.style.left = (state.l + dx) + 'px';
      img.style.top = (state.t + dy) + 'px';
    }
  } else {
    const c = state.corner;
    let w = state.w, h = state.h, l = state.l, t = state.t;
    if (c === 'se') { w = state.w + dx; h = state.h + dy; }
    else if (c === 'sw') { w = state.w - dx; h = state.h + dy; }
    else if (c === 'ne') { w = state.w + dx; h = state.h - dy; }
    else if (c === 'nw') { w = state.w - dx; h = state.h - dy; }
    else if (c === 'e') { w = state.w + dx; }
    else if (c === 'w') { w = state.w - dx; }
    else if (c === 's') { h = state.h + dy; }
    else if (c === 'n') { h = state.h - dy; }
    w = Math.max(MIN, w);
    h = Math.max(MIN, h);
    // 对角/对边固定：调整相对位移，使不动的那个角/边保持原位
    if (c === 'sw' || c === 'nw' || c === 'w') l = state.l + (state.w - w);
    if (c === 'ne' || c === 'nw' || c === 'n') t = state.t + (state.h - h);
    l = Math.max(0, l);
    t = Math.max(0, t);
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    img.style.maxWidth = 'none';
    img.style.left = l + 'px';
    img.style.top = t + 'px';
    ensureEditorFits(state.editor);
  }
  state.changed = true;
  positionOverlay();
  e.preventDefault();
}
function onDocUp(e) {
  if (!state) return;
  if (e && state.pid !== undefined && e.pointerId !== undefined && state.pid !== e.pointerId) return;
  const editor = state.editor;
  const changed = state.changed;
  state = null;
  unlockSelect();
  if (selected && !document.contains(selected)) deselect();
  else positionOverlay();
  if (changed) notify(editor);
}
function syncLayerButtons(img) {
  if (!img) return;
  const z = parseFloat(img.style.zIndex);
  const isTop = !!img.style.zIndex && z > 0;
  const isBottom = !!img.style.zIndex && z < 0;
  if (layerTopBtn) layerTopBtn.style.background = isTop ? '#eef5ff' : '#fff';
  if (layerBottomBtn) layerBottomBtn.style.background = isBottom ? '#eef5ff' : '#fff';
}

/** 置顶/置底：调整图片 z-index（静态图片临时给 relative，保证 z-index 生效） */
function applyLayer(mode) {
  const img = selected;
  if (!img) return;
  const editor = getEditor(img);
  if (getComputedStyle(img).position === 'static') img.style.position = 'relative';
  const sibs = editor ? [...editor.querySelectorAll('img')] : [img];
  if (mode === 'top') {
    let maxZ = 0;
    sibs.forEach(im => { const z = parseFloat(im.style.zIndex); if (z > maxZ) maxZ = z; });
    img.style.zIndex = String(Math.floor(maxZ) + 1);
  } else {
    // 编辑框建立独立层叠上下文，z-index:-1 只会沉到文字后面，不会跑到背景后消失
    if (editor) {
      ensureEditorPosition(editor);
      editor.style.isolation = 'isolate';
    }
    let minZ = 0;
    sibs.forEach(im => { const z = parseFloat(im.style.zIndex); if (isFinite(z) && z < minZ) minZ = z; });
    img.style.zIndex = String(Math.floor(minZ) - 1);
  }
  syncLayerButtons(img);
  notify(editor, true);
}

function resetSelected() {
  if (!selected) return;
  const img = selected, editor = getEditor(img);
  if (img._wbBaseStyle !== undefined) {
    img.style.cssText = img._wbBaseStyle;
    img._wbAbs = img.style.position === 'absolute';
  }
  syncLayerButtons(img);
  ensureEditorFits(editor);
  positionOverlay();
  notify(editor, true);
}
function deleteSelected() {
  if (!selected) return;
  const img = selected, editor = getEditor(img);
  deselect();
  if (img.parentNode) img.parentNode.removeChild(img);
  ensureEditorFits(editor);
  notify(editor);
}
function onScroll() { if (selected && !state) positionOverlay(); }

export function enableImageWidgets() {
  // 每次进入编辑页：对当前两个富文本框里的图片做一次旧偏移归一化/撑开检查
  document.querySelectorAll('.rich-text-editor').forEach(ed => normalizeEditorImages(ed));

  if (didInit) return;
  didInit = true;
  // 撤销/重做恢复 innerHTML 后，旧图片节点已被替换，清掉选中覆盖层
  window.__wbDeselectImage = () => { try { deselect(); } catch (_) { } };
  // 悬停提示：编辑器内图片可点选编辑（纯 CSS，不进正文 HTML）
  const css = document.createElement('style');
  css.textContent = '.rich-text-editor img{cursor:pointer;transition:outline .12s;-webkit-user-drag:none;}'
    + '.rich-text-editor img:hover{outline:2px dashed rgba(45,127,249,.55);outline-offset:2px;}';
  document.head.appendChild(css);
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('pointermove', onDocMove, true);
  document.addEventListener('pointerup', onDocUp, true);
  document.addEventListener('pointercancel', onDocUp, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);

  // 异步渲染/水合进来的图片（如解释区 hydrateExplainImgs）出现后自动归一化并撑开编辑框
  const dirty = new Set();
  let raf = 0;
  const mo = new MutationObserver(muts => {
    // 选中的图片被移除/重绘替换后，收起控制浮层，避免浮层停在旧位置
    if (selected && !document.contains(selected)) { try { deselect(); } catch (_) { } }
    for (const m of muts) {
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const ed = t && t.closest && t.closest('.rich-text-editor');
      if (ed) dirty.add(ed);
    }
    if (!dirty.size || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      dirty.forEach(ed => { if (document.contains(ed)) normalizeEditorImages(ed); });
      dirty.clear();
    });
  });
  mo.observe(document.body, { childList: true, subtree: true });
}
