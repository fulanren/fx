// src/utils/imgWidget.js
// 富文本内「图片 / 关系图 / 表格」的可视化编辑：点选 → 8 向缩放 / 拖动移动 / 档位或自定义大小 / 复制粘贴 / 删除 / 重置。
// 对象始终留在文档流内：移动用 position:relative + transform:translate，缩放用 zoom（关系图/表格）或 width/height（图片）。
// 绝不再改成 position:absolute —— 那会把对象抽出文档流，导致其后的关系图/表格整体上移、下一次缩放叠在一起。
// 交互结果随正文 innerHTML 持久化；控制浮层挂在 body 上，永不进入正文 HTML。

import { copyObjectToClipboard, insertObjectHtml, hasObjectHtml, objectKind, sanitizeObjectHtml } from './objectClipboard.js';
import { toastSuccess } from '../ui/toast.js';

// 可选中对象：图片 + 关系图 + OCR 表格。关系图/表格用 zoom 等比缩放，图片沿用 width/height。
const PICK_SEL = 'img, .kg-graph, table.kg-ocr-table';
const isBlock = (el) => !!el && el.tagName !== 'IMG';

let overlay = null;
let selected = null;
// 最近点选过的对象：工具栏按钮点击时 pointerdown 会先取消选中，用它兜底定位要编辑的表格/关系图
let lastPicked = null;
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
let removeBtn = null;
let editBtn = null;

const MIN = 16;
const MAX = 20000;
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 8;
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
/** 读取对象的视觉偏移（相对自身文档流位置，单位为未缩放 CSS px） */
function getOffset(img) {
  const m = (img.style.transform || '').match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/i);
  if (m) return { l: parseFloat(m[1]) || 0, t: parseFloat(m[2]) || 0 };
  // 兼容旧数据里残留的 relative left/top（normalizeEditorImages 会转成 transform）
  return { l: parseFloat(img.style.left) || 0, t: parseFloat(img.style.top) || 0 };
}
function setOffset(img, l, t) {
  if (Math.abs(l) < 0.05 && Math.abs(t) < 0.05) img.style.removeProperty('transform');
  else img.style.transform = 'translate(' + Math.round(l * 10) / 10 + 'px,' + Math.round(t * 10) / 10 + 'px)';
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
    // 关系图/表格可能已带 zoom（上次保存的内联样式），base 要还原到 zoom=1 的自然尺寸
    const z = isBlock(img) ? (parseFloat(img.style.zoom) || 1) : 1;
    img._wbBaseW = (r.width || (img.naturalWidth || 0) || 100) / z;
    img._wbBaseH = (r.height || (img.naturalHeight || 0) || 100) / z;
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

/** 拖动/缩放前把对象规范为文档流内的相对定位：绝不改成 absolute，避免其后的关系图/表格跟着位移 */
function toRelative(img) {
  const editor = getEditor(img);
  if (!editor) return;
  ensureEditorPosition(editor);
  const ir = img.getBoundingClientRect();
  img.style.position = 'relative';
  img.style.maxWidth = 'none';
  if (!isBlock(img)) {
    img.style.display = 'block';
    img.style.margin = '0';
  }
  if (isBlock(img)) {
    if (img.tagName === 'TABLE') {
      // 表格必须保留当前渲染宽度：.kg-ocr-table 是 width:auto，清掉会瞬间缩成内容宽导致错位
      const z = parseFloat(img.style.zoom) || 1;
      img.style.width = Math.round((ir.width / z) * 10) / 10 + 'px';
    } else {
      // 关系图靠 stage 的 width/height 与 zoom 控制尺寸，不写死外框宽高
      img.style.width = '';
      img.style.height = '';
    }
    img.style.height = '';
  } else {
    img.style.width = ir.width + 'px';
    img.style.height = ir.height + 'px';
  }
  img._wbAbs = false;
}

/** 同一编辑框内其它对象的视觉矩形，用于移动/缩放时防止叠在一起 */
function siblingRects(img, editor) {
  if (!editor) return [];
  return [...editor.querySelectorAll(PICK_SEL)].filter(o => o !== img).map(o => o.getBoundingClientRect());
}
/** 矩形与任一兄弟对象相交（留 2px 容差） */
function hitsSibling(rect, sibs) {
  return sibs.some(s => rect.left < s.right - 2 && s.left < rect.right - 2 && rect.top < s.bottom - 2 && s.top < rect.bottom - 2);
}
/** 对已保存数据里互相叠放的对象做一次垂直分离：保持在前方/上方的对象不动，把后一个对象顺延到其下方 */
function separateOverlaps(editor) {
  if (!editor) return;
  const items = [...editor.querySelectorAll(PICK_SEL)].filter(o => !o.closest('.kg-graph-editing, .kg-table-editing'));
  const placed = [];
  for (const img of items) {
    let r = img.getBoundingClientRect();
    for (const p of placed) {
      if (r.left < p.right - 2 && p.left < r.right - 2 && r.top < p.bottom - 2 && p.top < r.bottom - 2) {
        ensureEditorPosition(editor);
        if (getComputedStyle(img).position === 'static') img.style.position = 'relative';
        const z = isBlock(img) ? (parseFloat(img.style.zoom) || 1) : 1;
        const off = getOffset(img);
        const dy = Math.ceil((p.bottom - r.top + 8) / z);
        setOffset(img, off.l, off.t + dy);
        r = img.getBoundingClientRect();
      }
    }
    placed.push(r);
  }
}

/** 编辑框按对象实际渲染底部自动撑高，保证拖到下面也仍在框内、可滚动到 */
function ensureEditorFits(editor) {
  if (!editor) return;
  if (editor._wbBaseMinH === undefined) editor._wbBaseMinH = editor.style.minHeight || '';
  const er = editor.getBoundingClientRect();
  let maxBottom = 0;
  editor.querySelectorAll(PICK_SEL).forEach(im => {
    const r = im.getBoundingClientRect();
    maxBottom = Math.max(maxBottom, (r.bottom - er.top) + editor.scrollTop + 10);
  });
  const base = parseFloat(editor._wbBaseMinH) || 100;
  editor.style.minHeight = Math.max(base, Math.ceil(maxBottom)) + 'px';
}

/** 兼容旧版 absolute / relative left-top：统一换算为文档流内 relative + transform，保持视觉位置不变 */
function normalizeEditorImages(editor) {
  if (!editor) return;
  let needFit = false;
  const items = [...editor.querySelectorAll(PICK_SEL)];
  // 先量所有绝对定位对象的视觉位置：给编辑框加 position:relative 会让它们重新锚定，必须在此之前取
  const absRects = new Map();
  items.forEach(img => { if (img.style.position === 'absolute') absRects.set(img, img.getBoundingClientRect()); });
  // 从后往前处理：后面的对象先回到文档流，前面的对象再换算时不会被后面的回流干扰
  for (let i = items.length - 1; i >= 0; i--) {
    const img = items[i];
    const pos = img.style.position;
    if (pos === 'absolute') {
      ensureEditorPosition(editor);
      const vr = absRects.get(img) || img.getBoundingClientRect();
      const z = isBlock(img) ? (parseFloat(img.style.zoom) || 1) : 1;
      img.style.position = 'relative';
      img.style.left = '';
      img.style.top = '';
      img.style.transform = '';
      const fr = img.getBoundingClientRect();
      const dx = Math.round(((vr.left - fr.left) / z) * 10) / 10;
      const dy = Math.round(((vr.top - fr.top) / z) * 10) / 10;
      setOffset(img, dx, dy);
      needFit = true;
    } else if (pos === 'relative') {
      const l = parseFloat(img.style.left) || 0;
      const t = parseFloat(img.style.top) || 0;
      if (!img.style.transform && (l !== 0 || t !== 0)) setOffset(img, l, t);
      img.style.left = '';
      img.style.top = '';
      if (img.style.transform) needFit = true;
    } else if (img.style.transform) {
      needFit = true;
    }
  }
  if (needFit) ensureEditorFits(editor);
  separateOverlaps(editor);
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
  if (isBlock(img)) {
    // 关系图/表格：等比缩放用 zoom，内部坐标系/连线/单元格一起放大，像一张图片
    const base = ensureBaseDims(img);
    const oldZ = parseFloat(img.style.zoom) || 1;
    let z = (w || h) / ((w ? base.w : base.h) || 1);
    z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * 100) / 100));
    if (z !== oldZ) {
      const off = getOffset(img);
      setOffset(img, off.l * oldZ / z, off.t * oldZ / z);
    }
    img.style.zoom = String(z);
  } else {
    w = Math.min(MAX, Math.max(MIN, Math.round(w)));
    h = Math.min(MAX, Math.max(MIN, Math.round(h)));
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    img.style.maxWidth = 'none';
  }
  const editor = getEditor(img);
  ensureEditorFits(editor);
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
  dimBadge.title = '当前对象尺寸（实时）';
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
  // 先点选对象、再点这个按钮才进入对应编辑器（图片没有专用编辑器，选中时隐藏）
  editBtn = mkBtn('✎ 编辑', '打开对应编辑器（关系图 / 表格）', () => {
    if (!selected || !isBlock(selected)) return;
    selected.dispatchEvent(new CustomEvent('kg-object-edit', { bubbles: true }));
  });
  mkBtn('📋 复制', '复制选中的表格 / 关系图 / 图片（Ctrl+C）', copySelected);
  mkBtn('📄 粘贴', '把剪贴板里的对象粘贴到该对象后面（Ctrl+V）', pasteAtSelected);
  mkBtn('↺ 重置', '恢复原始大小与位置', resetSelected);
  layerTopBtn = mkBtn('置顶', '把图片放到最上层（盖住文字/其它图片）', () => applyLayer('top'));
  layerBottomBtn = mkBtn('置底', '把图片放到最下层（沉到文字/其它图片后面）', () => applyLayer('bottom'));
  sizeBtn = mkBtn('📐 尺寸', '选择预设档位或输入宽高（实时生效）', toggleSizePop);
  removeBtn = mkBtn('🗑 移除', '从正文中移除该对象', deleteSelected);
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
  // 浮层首次创建后同步编辑按钮（放在 selectImage 里会因浮层尚未创建而失效）
  if (editBtn && selected) {
    const kind = isBlock(selected) ? (selected.classList.contains('kg-graph') ? '关系图' : '表格') : '图片';
    editBtn.style.display = isBlock(selected) ? '' : 'none';
    editBtn.textContent = '✎ 编辑' + kind;
    editBtn.title = '已选中' + kind + '，点此进入对应编辑器做精细调整';
  }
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
  lastPicked = img;
  if (!img._wbBaseStyle) img._wbBaseStyle = img.style.cssText;
  const kind = isBlock(img) ? (img.classList.contains('kg-graph') ? '关系图' : '表格') : '图片';
  if (removeBtn) removeBtn.title = '从正文中移除这个' + kind + '（不影响下方图文附件）';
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
  // 进入缩放前先规范为文档流内的相对定位：其它对象不会被抽出/带动，也不会叠在一起
  toRelative(img);
  ensureEditorFits(editor);
  const r = img.getBoundingClientRect();
  const off = getOffset(img);
  state = {
    type: 'resize', corner: dir, img, editor,
    startX: e.clientX, startY: e.clientY,
    w: r.width, h: r.height, l: off.l, t: off.t,
    zoom: isBlock(img) ? (parseFloat(img.style.zoom) || 1) : 1,
    changed: false,
    pid: e.pointerId
  };
  try { if (handleEl && e.pointerId !== undefined && handleEl.setPointerCapture) handleEl.setPointerCapture(e.pointerId); } catch (_) {}
  lockSelect();
}

function onDocDown(e) {
  if (selected && overlay && overlay.contains(e.target)) return;
  // 就地编辑态：对象内部点击交给编辑器本身（选中单元格 / 编辑文字 / 拖动节点），
  // 不再当作"选中整张对象"接管，否则会 preventDefault + 锁定选区，导致单元格点不进去。
  // 必须有真正打开的就地编辑工具条才算编辑态：避免正文残留 kg-graph-editing 类时
  // 点击对象一直被放过、再也选不中、调不出编辑面板。
  const editingHit = e.target && e.target.nodeType === 1 && e.target.closest ? e.target.closest('.kg-graph-editing, .kg-table-editing') : null;
  if (editingHit && document.querySelector('.kg-inline-editor-bar')) return;
  if (e.button !== undefined && e.button !== 0) { deselect(); return; }
  const t = e.target;
  // 点内部节点/单元格也算选中整张关系图/表格；编辑器弹窗不在 .rich-text-editor 内，自动排除
  const hit = t && t.nodeType === 1 && t.closest ? t.closest(PICK_SEL) : null;
  if (hit && hit.closest('.rich-text-editor') && !hit.closest('.kg-graph-editor-mask, .kg-table-editor-mask')) {
    selectImage(hit, e);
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
    if (!state.converted) {
      toRelative(img);
      state.converted = true;
      const off = getOffset(img);
      state.l = off.l; state.t = off.t;
      const r = img.getBoundingClientRect();
      state.w = r.width; state.h = r.height;
    }
    const editor = state.editor || getEditor(img);
    if (editor) {
      ensureEditorPosition(editor);
      const z = isBlock(img) ? (parseFloat(img.style.zoom) || 1) : 1;
      const range = Math.max(0, editor.clientWidth - state.w) / z;
      let l = state.l + dx / z;
      let t = state.t + dy / z;
      l = Math.max(-range, Math.min(range, l));
      t = Math.max(0, t);
      // 碰撞约束：不允许把对象拖到其它对象上，避免刷新后一直叠在一起
      const cur = img.getBoundingClientRect();
      const curOff = getOffset(img);
      const baseLeft = cur.left - curOff.l * z;
      const baseTop = cur.top - curOff.t * z;
      const cand = { left: baseLeft + l * z, top: baseTop + t * z, right: baseLeft + l * z + state.w, bottom: baseTop + t * z + state.h };
      if (hitsSibling(cand, siblingRects(img, editor))) {
        e.preventDefault();
        return;
      }
      setOffset(img, l, t);
      ensureEditorFits(editor);
    }
  } else if (isBlock(img)) {
    // 关系图/表格：等比缩放（zoom），内部连线/单元格一起放大；左上角视觉位置保持不动
    const c = state.corner;
    const horizontal = c.indexOf('e') >= 0 || c.indexOf('w') >= 0;
    const delta = horizontal ? dx : dy;
    const baseDim = horizontal ? state.w : state.h;
    let z = state.zoom * (1 + delta / (baseDim || 1));
    z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * 100) / 100));
    const oldZ = state.zoom;
    const sibs = siblingRects(img, state.editor);
    const tryZoom = (nz) => {
      img.style.zoom = String(nz);
      setOffset(img, state.l * oldZ / nz, state.t * oldZ / nz);
      return !hitsSibling(img.getBoundingClientRect(), sibs);
    };
    if (!tryZoom(z)) {
      // 放大到会压住其它对象时，夹取到刚好不重叠的最大比例
      let lo = oldZ, hi = z;
      for (let step = 0; step < 8; step++) {
        const mid = Math.round(((lo + hi) / 2) * 100) / 100;
        if (mid === lo || mid === hi) break;
        if (tryZoom(mid)) lo = mid; else hi = mid;
      }
      if (!tryZoom(lo)) { tryZoom(oldZ); e.preventDefault(); return; }
    }
    ensureEditorFits(state.editor);
    state.changed = true;
    positionOverlay();
    e.preventDefault();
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
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    img.style.maxWidth = 'none';
    setOffset(img, l, t);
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
  const sibs = editor ? [...editor.querySelectorAll(PICK_SEL)] : [img];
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
    img._wbAbs = false;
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

async function copySelected() {
  const node = selected || getLastPicked();
  if (!node) return;
  await copyObjectToClipboard(node);
  toastSuccess('已复制' + objectKind(node) + '，可在富文本中粘贴');
}
async function pasteAtSelected() {
  const target = selected || getLastPicked();
  const editor = getEditor(target);
  if (!editor) return;
  let html = '';
  try {
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        if (it.types.includes('text/html')) { html = await (await it.getType('text/html')).text(); break; }
      }
    }
  } catch (_) { }
  if (!html) {
    try { const rec = JSON.parse(localStorage.getItem('kg_rich_clipboard') || 'null'); if (rec && rec.html) html = rec.html; } catch (_) { }
  }
  if (!html) return;
  const inserted = await insertObjectHtml(editor, html, target);
  deselect();
  toastSuccess(inserted ? '已粘贴' + objectKind(inserted) : '已粘贴');
}

/** 选中对象时接管复制/剪切/粘贴快捷键，普通文字编辑时完全放行 */
function onObjectKeyDown(e) {
  // 只在对象控制条处于选中态时接管快捷键；文字块/单元格就地编辑时完全交还原生复制
  const obj = selected;
  if (!obj) return;
  if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && e.target !== selected) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();
  if (mod && k === 'c') {
    e.preventDefault(); e.stopPropagation();
    copySelected();
  } else if (mod && k === 'x') {
    e.preventDefault(); e.stopPropagation();
    copySelected().then(() => { if (selected) deleteSelected(); });
  } else if (mod && k === 'v') {
    // 保持对象选中，让紧随其后的 paste 事件带入 clipboardData
    const ed = getEditor(obj);
    try { ed && ed.focus({ preventScroll: true }); } catch (_) { }
  } else if (!mod && (k === 'delete' || k === 'backspace')) {
    e.preventDefault(); e.stopPropagation();
    deleteSelected();
  }
}
function onObjectPaste(e) {
  if (!selected) return;
  const cd = e.clipboardData || window.clipboardData;
  const editor = getEditor(selected);
  if (!cd || !editor) return;
  e.preventDefault();
  e.stopPropagation();
  const html = cd.getData('text/html') || '';
  const text = cd.getData('text/plain') || '';
  const target = selected;
  if (hasObjectHtml(html)) {
    insertObjectHtml(editor, html, target).then(node => {
      deselect();
      if (node) toastSuccess('已粘贴' + objectKind(node));
    });
    return;
  }
  const safe = html ? sanitizeObjectHtml(html)
    : text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/\r?\n/g, '<br>');
  insertObjectHtml(editor, safe, target).then(() => deselect());
}
function onScroll() { if (selected && !state) positionOverlay(); }

/** 返回最近点选的对象（表格/关系图），供工具栏按钮在选区不在对象上时精确定位；节点已移出文档则返回 null */
export function getLastPicked() {
  return lastPicked && lastPicked.isConnected ? lastPicked : null;
}

/** 清除被写进正文 HTML 的临时就地编辑态（保存/撤销/旧数据都可能残留） */
export function cleanStaleEditingState(editor) {
  if (!editor || !editor.querySelectorAll) return;
  editor.querySelectorAll('.kg-graph-editing, .kg-table-editing, .kg-graph-handles, .kg-graph-marquee, .kg-cell-selected, .kg-graph-node-selected, .kg-graph-line-selected, .kg-graph-node-text[contenteditable], td[contenteditable], th[contenteditable]').forEach(n => {
    if (n.matches('.kg-graph-handles, .kg-graph-marquee')) { n.remove(); return; }
    n.classList.remove('kg-graph-editing', 'kg-table-editing', 'kg-cell-selected', 'kg-graph-node-selected', 'kg-graph-line-selected');
    if (n.matches('.kg-graph-node-text[contenteditable], td[contenteditable], th[contenteditable]')) n.removeAttribute('contenteditable');
  });
  // 只清画布内部的临时缩放变量 / 编辑态 transform；对象自身的 transform 是用户摆放位置，必须保留
  editor.querySelectorAll('.kg-graph .kg-graph-stage').forEach(n => {
    if (n.style.transform) n.style.removeProperty('transform');
    n.style.removeProperty('--kg-fit-zoom');
  });
}

/** 关系图按可用宽度等比完整展示：不出现拉动滚动条与虚线框；只写 CSS 变量，不写回正文 */
/** 关系图实际内容（文字块 + 连线折点）的右下边界，单位为画布未缩放 CSS px */
export function graphContentBounds(stage) {
  if (!stage) return null;
  const z = parseFloat(stage.style.getPropertyValue('--kg-fit-zoom')) || 1;
  let maxRight = 0, maxBottom = 0;
  stage.querySelectorAll('.kg-graph-node').forEach(n => {
    const l = parseFloat(n.style.left) || 0;
    const t = parseFloat(n.style.top) || 0;
    const w = parseFloat(n.style.width) || parseFloat(n.style.minWidth) || (n.offsetWidth / z) || 0;
    const h = parseFloat(n.style.height) || (n.offsetHeight / z) || 0;
    if (l + w > maxRight) maxRight = l + w;
    if (t + h > maxBottom) maxBottom = t + h;
  });
  stage.querySelectorAll('.kg-graph-line').forEach(p => {
    const raw = p.getAttribute('data-pts');
    if (raw) {
      try {
        const pts = JSON.parse(raw);
        (Array.isArray(pts) ? pts : []).forEach(pt => {
          const x = Number(pt && pt.x) || 0, y = Number(pt && pt.y) || 0;
          if (x > maxRight) maxRight = x;
          if (y > maxBottom) maxBottom = y;
        });
      } catch (_) { }
    }
    try {
      if (typeof p.getBBox === 'function') {
        const b = p.getBBox();
        if (b.x + b.width > maxRight) maxRight = b.x + b.width;
        if (b.y + b.height > maxBottom) maxBottom = b.y + b.height;
      }
    } catch (_) { }
  });
  return maxRight > 0 && maxBottom > 0 ? { right: maxRight, bottom: maxBottom } : null;
}

/** 静默收紧过宽画布：右/下边缘贴合最右文字块与折点，不再留一大块空白把选中框撑到输入框右边缘 */
export function trimGraphStage(stage, blankThreshold = 100) {
  if (!stage) return false;
  const b = graphContentBounds(stage);
  if (!b) return false;
  const cw = parseFloat(stage.style.width) || stage.offsetWidth;
  const ch = parseFloat(stage.style.height) || stage.offsetHeight;
  const fitW = Math.max(200, Math.ceil(b.right + 12));
  const fitH = Math.max(140, Math.ceil(b.bottom + 12));
  if (cw - fitW <= blankThreshold && ch - fitH <= blankThreshold) return false;
  stage.style.width = fitW + 'px';
  stage.style.height = fitH + 'px';
  const svg = stage.querySelector('.kg-graph-lines');
  if (svg) {
    svg.setAttribute('width', String(fitW));
    svg.setAttribute('height', String(fitH));
    svg.setAttribute('viewBox', '0 0 ' + fitW + ' ' + fitH);
  }
  return true;
}

export function fitGraphStages(root = document) {
  const list = root && root.matches && root.matches('.kg-graph')
    ? [root]
    : (root && root.querySelectorAll ? [...root.querySelectorAll('.kg-graph')] : []);
  for (const g of list) {
    if (g.classList.contains('kg-graph-editing')) continue; // 编辑态由 graphEditor 自行管理缩放
    const st = g.querySelector('.kg-graph-stage');
    if (!st) continue;
    // 先按内容收紧画布，再按可用宽度等比缩放：内容不超出输入框时不再被拉到输入框右边缘
    trimGraphStage(st);
    const w = parseFloat(st.style.width) || st.offsetWidth;
    if (!w) continue;
    const host = g.parentElement || document.body;
    const hs = getComputedStyle(host);
    const pad = (parseFloat(hs.paddingLeft) || 0) + (parseFloat(hs.paddingRight) || 0);
    const avail = Math.max(120, (host.clientWidth || window.innerWidth) - pad - 4);
    const z = Math.max(0.3, Math.min(1, Math.round((avail / w) * 1000) / 1000));
    st.style.setProperty('--kg-fit-zoom', String(z));
  }
}

export function enableImageWidgets() {
  // 每次进入编辑页：先洗掉旧数据里残留的编辑态（否则对象被当成"编辑中"选不中），
  // 再对当前两个富文本框里的图片做一次旧偏移归一化/撑开检查
  document.querySelectorAll('.rich-text-editor').forEach(ed => {
    if (!ed.closest('.field') || !ed.closest('.field').querySelector('.kg-inline-editor-bar')) cleanStaleEditingState(ed);
    normalizeEditorImages(ed);
  });
  fitGraphStages();

  if (didInit) return;
  didInit = true;
  // 撤销/重做恢复 innerHTML 后，旧图片节点已被替换，清掉选中覆盖层
  window.__wbDeselectImage = () => { try { deselect(); } catch (_) { } };
  // 悬停提示：编辑器内图片可点选编辑（纯 CSS，不进正文 HTML）
  const css = document.createElement('style');
  css.textContent = '.rich-text-editor img,.rich-text-editor .kg-graph,.rich-text-editor table.kg-ocr-table{cursor:pointer;transition:outline .12s;-webkit-user-drag:none;}'
    + '.rich-text-editor img:hover,.rich-text-editor .kg-graph:hover,.rich-text-editor table.kg-ocr-table:hover{outline:2px dashed rgba(45,127,249,.55);outline-offset:2px;}';
  document.head.appendChild(css);
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onObjectKeyDown, true);
  document.addEventListener('paste', onObjectPaste, true);
  document.addEventListener('pointermove', onDocMove, true);
  document.addEventListener('pointerup', onDocUp, true);
  document.addEventListener('pointercancel', onDocUp, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', () => { onScroll(); fitGraphStages(); });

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
      fitGraphStages();
      dirty.clear();
    });
  });
  mo.observe(document.body, { childList: true, subtree: true });
}
