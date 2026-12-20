// 长按拖动排序（鼠标 / 触摸通用）
// 用法：enableDragReorder(container, selector, (orderedEls) => { ... })
// - 只有按住约 0.32s 后才进入拖拽，普通点击不受影响；拖动结束后本次 click 会被拦截，避免误触发插入/选择。
// - 同一个容器可重复调用以更新回调（内部只绑定一次事件）；容器 innerHTML 重绘后直接把新元素塞回去即可继续拖。
// - 平板 / 触屏：给可拖元素注入 touch-action:none 等规则，避免长按被浏览器当成滚动 / 选择 / 右键菜单而中断拖动。
const BOUND = '__kgReorderCfg';
const STYLE_ID = 'kg-reorder-touch-style';
const touchSelectors = new Set();
let lastPointerTypeGlobal = 'mouse';
let lastPointerAt = 0;
// 最近一次指针是否为触屏/手写笔（供「长按收藏」等场景避让长按排序用）
export function isRecentTouch(ms = 1200) {
  return (lastPointerTypeGlobal === 'touch' || lastPointerTypeGlobal === 'pen') && (Date.now() - lastPointerAt) < ms;
}
if (typeof document !== 'undefined' && !document.__kgPtrTypeBound) {
  document.__kgPtrTypeBound = true;
  document.addEventListener('pointerdown', (e) => {
    lastPointerTypeGlobal = e.pointerType || 'mouse';
    lastPointerAt = Date.now();
  }, true);
}

function ensureReorderStyle(selector) {
  if (touchSelectors.has(selector)) return;
  touchSelectors.add(selector);
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(style);
  }
  // !important 覆盖元素上已有的内联 touch-action（如 manipulation）
  style.textContent = [...touchSelectors].map(s =>
    `${s}{touch-action:none !important;-ms-touch-action:none !important;-webkit-touch-callout:none !important;-webkit-user-select:none !important;user-select:none !important;-webkit-user-drag:none !important}`
  ).join('\n');
}

function cleanupGesture(g) {
  clearTimeout(g.timer);
  window.removeEventListener('pointermove', g.onMove, true);
  window.removeEventListener('pointerup', g.onUp, true);
  window.removeEventListener('pointercancel', g.onUp, true);
}

export function enableDragReorder(container, selector, onReorder, options = {}) {
  if (!container) return;
  const cfg = container[BOUND] || (container[BOUND] = {});
  cfg.selector = selector;
  cfg.onReorder = onReorder;
  cfg.delay = typeof options.delay === 'number' ? options.delay : 320;
  ensureReorderStyle(selector);
  if (container.__kgReorderBound) return;
  container.__kgReorderBound = true;

  let gesture = null;
  let lastDragEnd = 0;
  let lastPointerType = 'mouse';

  // 拖动结束后拦截随之而来的 click，防止误插入符号 / 误切换选中
  container.addEventListener('click', (e) => {
    if (performance.now() - lastDragEnd < 400) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  // 长按期间屏蔽系统右键 / 长按菜单（否则会中断拖动，或误触发符号的收藏菜单）
  container.addEventListener('contextmenu', (e) => {
    if (gesture) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (lastPointerType === 'touch' || lastPointerType === 'pen') {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  container.addEventListener('pointerdown', (e) => {
    lastPointerType = e.pointerType || 'mouse';
    lastPointerTypeGlobal = lastPointerType;
    lastPointerAt = Date.now();
    if (e.button !== undefined && e.button !== 0) return;
    if (gesture) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest('input, textarea, select, option, a')) return;
    const item = target.closest(cfg.selector);
    if (!item || !container.contains(item)) return;
    const startOrder = [...container.querySelectorAll(cfg.selector)];
    if (startOrder.length < 2) return;

    const isTouch = lastPointerType === 'touch' || lastPointerType === 'pen';
    const g = {
      pointerId: e.pointerId, item, startX: e.clientX, startY: e.clientY,
      dragging: false, timer: 0, oldStyle: null, isTouch
    };

    const restoreItem = () => {
      if (!g.oldStyle) return;
      const s = g.item.style;
      s.opacity = g.oldStyle.opacity;
      s.outline = g.oldStyle.outline;
      s.outlineOffset = g.oldStyle.outlineOffset;
      s.zIndex = g.oldStyle.zIndex;
      g.oldStyle = null;
    };

    g.onMove = (ev) => {
      if (ev.pointerId !== g.pointerId) return;
      if (!g.dragging) {
        // 还没到长按时间就开始滑动：当成滚动 / 普通手势，取消排序（触屏手指抖动留大一点余量）
        const slop = g.isTouch ? 16 : 8;
        if (Math.hypot(ev.clientX - g.startX, ev.clientY - g.startY) > slop) {
          cleanupGesture(g);
          if (gesture === g) gesture = null;
        }
        return;
      }
      ev.preventDefault();
      const items = [...container.querySelectorAll(cfg.selector)].filter(it => it !== g.item);
      if (!items.length) return;

      // 找离指针最近的一项（网格 / 横向换行都能用）
      let nearest = null, best = Infinity;
      for (const it of items) {
        const r = it.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const dx = ev.clientX - (r.left + r.width / 2);
        const dy = ev.clientY - (r.top + r.height / 2);
        const d = dx * dx + dy * dy;
        if (d < best) { best = d; nearest = it; }
      }
      if (!nearest) return;
      const r = nearest.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const sameRow = Math.abs(ev.clientY - cy) <= Math.max(r.height / 2, 8);
      const before = sameRow ? ev.clientX < cx : ev.clientY < cy;
      if (before) {
        if (g.item.nextElementSibling !== nearest) container.insertBefore(g.item, nearest);
      } else {
        if (nearest.nextElementSibling !== g.item) container.insertBefore(g.item, nearest.nextElementSibling);
      }

      // 可滚动容器：拖到上下边缘时自动滚动
      const cr = container.getBoundingClientRect();
      if (container.scrollHeight > container.clientHeight + 2) {
        if (ev.clientY < cr.top + 26) container.scrollTop -= 12;
        else if (ev.clientY > cr.bottom - 26) container.scrollTop += 12;
      }
    };

    g.onUp = (ev) => {
      if (ev && ev.pointerId !== undefined && ev.pointerId !== g.pointerId) return;
      cleanupGesture(g);
      if (gesture === g) gesture = null;
      if (!g.dragging) return;
      restoreItem();
      document.body.style.userSelect = '';
      lastDragEnd = performance.now();
      const endOrder = [...container.querySelectorAll(cfg.selector)];
      const changed = endOrder.length !== startOrder.length || endOrder.some((it, idx) => it !== startOrder[idx]);
      if (changed) {
        try { cfg.onReorder(endOrder); } catch (err) { console.warn('reorder failed:', err); }
      }
    };

    const beginDrag = () => {
      if (gesture !== g) return;
      g.dragging = true;
      try { g.item.setPointerCapture && g.item.setPointerCapture(g.pointerId); } catch (err) { }
      const s = g.item.style;
      g.oldStyle = { opacity: s.opacity, outline: s.outline, outlineOffset: s.outlineOffset, zIndex: s.zIndex };
      s.opacity = '0.45';
      s.outline = '2px solid var(--primary, #118AB2)';
      s.outlineOffset = '1px';
      s.zIndex = '20';
      document.body.style.userSelect = 'none';
      try { if (navigator.vibrate) navigator.vibrate(15); } catch (err) { }
    };

    g.timer = setTimeout(beginDrag, cfg.delay);
    gesture = g;
    window.addEventListener('pointermove', g.onMove, { capture: true, passive: false });
    window.addEventListener('pointerup', g.onUp, true);
    window.addEventListener('pointercancel', g.onUp, true);
  });
}
