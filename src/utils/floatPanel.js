/**
 * 浮动面板统一摆放
 * ============================================================
 * 解决「输入框 / 工具面板 / 底部操作栏」三者互相压住的问题：
 *
 *  1. 软键盘弹出时 window.innerHeight 仍包含键盘区，面板按它定位会掉到键盘下面
 *     或被顶出屏幕 → 改用 visualViewport（含 offsetTop 换算）。
 *  2. 面板向下展开时盖住底部操作栏（图/PDF、删除该卡片、退出、保存），按钮点不到
 *     → 自动识别底部禁区（.edit-footer / [data-float-avoid]），面板最多铺到它上沿。
 *  3. 纵向空间不足时不再让面板溢出屏幕，而是压缩高度 + 内部滚动；
 *     空间特别紧时给面板打上 data-dense，样式自动收紧内边距与按钮高度。
 *  4. 键盘弹起/收起、旋转屏幕、页面（#view）滚动后位置会失效
 *     → 统一监听并重新摆放；面板被移除后自动从注册表里清掉。
 *
 * 用法：
 *   placeFloatingPanel(panel, anchorBtn, { gap: 8, prefer: 'below' })
 * 返回值是可选的解绑函数（一般不用调用，面板被移除后会自动注销）。
 */

const GAP = 8;          // 面板与锚点 / 屏幕边缘的最小间距
const MIN_SIDE = 180;   // 某一侧至少能放下这么多像素，才值得往那一侧展开
const MIN_HEIGHT = 88;  // 极限高度：再紧也要留出这么多（超出部分内部滚动）

const registry = new Set();
let listening = false;
let rafId = 0;

/** 可见视口（软键盘弹出后 visualViewport 会缩水，窗口尺寸不会） */
export function viewportRect() {
  const vv = window.visualViewport;
  if (vv && vv.height) {
    return {
      top: vv.offsetTop,
      left: vv.offsetLeft,
      width: vv.width,
      height: vv.height,
      right: vv.offsetLeft + vv.width,
      bottom: vv.offsetTop + vv.height
    };
  }
  return {
    top: 0, left: 0,
    width: window.innerWidth, height: window.innerHeight,
    right: window.innerWidth, bottom: window.innerHeight
  };
}

/** 面板能铺到的最低位置：屏幕底边，或者底部操作栏的上沿（取更靠上的那个） */
function lowerLimit(anchorRect, vp, opts) {
  let limit = vp.bottom - opts.gap;
  if (!opts.avoid) return limit;
  let nodes = [];
  try { nodes = document.querySelectorAll(opts.avoid); } catch (e) { return limit; }
  nodes.forEach(node => {
    const r = node.getBoundingClientRect();
    if (r.height <= 0) return;
    // 只在「禁区位于锚点下方」时才算数，避免误伤锚点上方的元素
    if (r.top >= anchorRect.bottom - 1) limit = Math.min(limit, r.top - opts.gap);
  });
  return limit;
}

function compute(item) {
  const { panel, anchor, opts } = item;
  // 已注销的面板（例如被改成内联抽屉）：残留的 rAF / 定时器还会再调一次，
  // 这里必须挡掉，否则会把 maxHeight、top/left 又写回那个已经参与布局的面板。
  if (!registry.has(item)) return;
  if (!panel.isConnected || !panel.offsetWidth) return;          // 面板还没显示或已被移除

  const node = typeof anchor === 'function' ? anchor() : anchor;
  if (!node || !node.isConnected) return;
  const a = node.getBoundingClientRect();
  if (a.width === 0 && a.height === 0) return;                   // 锚点不可见

  const vp = viewportRect();
  const gap = opts.gap;

  // ---------- 1. 宽度：不超出视口 ----------
  const maxW = Math.max(160, vp.width - gap * 2);
  if (opts.width) panel.style.width = Math.min(opts.width, maxW) + 'px';
  else if (panel.offsetWidth > maxW + 0.5) panel.style.width = maxW + 'px';

  // ---------- 2. 可用纵向区间 ----------
  const limitTop = vp.top + gap;
  const limitBottom = lowerLimit(a, vp, opts);

  // ---------- 3. 量自然高度 ----------
  // 用 scrollHeight 而不是“先把 maxHeight 清掉再量”：不用改动渲染盒子就不会触发
  // ResizeObserver 重入，也不会在滚动时反复强制重排（滚动事件很密）。
  const natural0 = Math.max(panel.scrollHeight, panel.offsetHeight) || 0;
  if (!natural0) return;

  // ---------- 4. 选边：优先下方（像下拉菜单，不挡正在看的内容） ----------
  const below = limitBottom - (a.bottom + gap);
  const above = (a.top - gap) - limitTop;
  const need = Math.min(natural0, opts.minSide);

  let useBelow;
  if (opts.prefer === 'above') {
    useBelow = above >= need ? false : (below >= need);
  } else {
    useBelow = below >= need ? true : (above >= need ? false : below >= above);
  }

  // ---------- 5. 是否收紧样式 + 高度钳制 ----------
  const avail = Math.max(MIN_HEIGHT, useBelow ? below : above);

  // 「收紧」只看可用空间，不看内容高度：否则 收紧→变矮→不变矮就松→又长高 会来回跳。
  // 切换后内容高度会变，需要重新量一次再算钳制。
  const wantDense = avail < 340;
  let natural = natural0;
  if (wantDense !== (panel.dataset.dense === '1')) {
    if (wantDense) panel.dataset.dense = '1';
    else delete panel.dataset.dense;
    natural = Math.max(panel.scrollHeight, panel.offsetHeight) || natural0;
  }

  // 只在真的放不下时才写 maxHeight：一旦给一个“刚好够”的值，面板后续被填充内容时
  // 盒子长不高、ResizeObserver 也就不响，会卡在一个很矮的滚动条里。
  const clamp = natural > avail + 1;
  const height = Math.round(clamp ? avail : natural);
  const maxH = clamp ? height + 'px' : 'none';
  if (panel.style.maxHeight !== maxH) panel.style.maxHeight = maxH;
  const wantOverflow = clamp ? 'auto' : 'visible';
  if (panel.style.overflowY !== wantOverflow) panel.style.overflowY = wantOverflow;

  // ---------- 6. 落地：top / left（fixed 以布局视口为基准，需加 vp.offsetTop） ----------
  // 高度基准：
  // · 未钳制时用算出来的高度（刚改过 dense/maxHeight 的盒子读回来可能是另一套样式，不读）；
  // · 钳制时必须读真实盒子高度：max-height 量的是**内容盒**，面板普遍 content-box，
  //   真实盒子还要再加 padding + border（通常 20~22px），否则会多伸出这么多、
  //   压到工具栏或底部操作栏上。
  const panelH = clamp ? (panel.offsetHeight || height) : height;
  let top;
  if (useBelow) {
    top = a.bottom + gap;
    if (top + panelH > limitBottom) top = limitBottom - panelH;
  } else {
    top = a.top - gap - panelH;
  }
  top = Math.max(limitTop, Math.min(top, limitBottom - panelH));

  // 水平对齐：默认贴锚点左边缘；align:'right' 时贴 alignRef（默认就是锚点）的右边缘。
  // 注意：像 ☑️ 这种被 insertBefore 到行首的按钮，它的右边缘在屏幕左边，必须把
  // alignRef 传成整条工具栏，才能真正靠到行尾。
  const w = panel.offsetWidth;
  const ref = opts.alignRef ? opts.alignRef.getBoundingClientRect() : a;
  let left = (opts.align === 'right') ? (ref.right - w) : a.left;
  left = Math.min(left, window.innerWidth - gap - w);
  left = Math.max(gap, left);

  panel.style.top = Math.round(vp.top + top) + 'px';
  panel.style.left = Math.round(left) + 'px';
  panel.style.bottom = '';
  panel.style.right = '';

  // 记下摆放后的尺寸，供 ResizeObserver 判断“内容是否真的变了”
  item.w = panel.offsetWidth;
  item.h = panel.offsetHeight;
}

function schedule() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    registry.forEach(item => {
      if (!item.panel.isConnected) {
        if (item.ro) item.ro.disconnect();
        registry.delete(item);
        return;
      }
      try { compute(item); } catch (e) { /* 单个面板出错不影响其它面板 */ }
    });
  });
}

function ensureListeners() {
  if (listening) return;
  listening = true;
  const on = () => schedule();
  window.addEventListener('resize', on, { passive: true });
  window.addEventListener('orientationchange', on, { passive: true });
  // #view 等滚动容器：锚点会跟着动，面板需要重新对齐（用捕获阶段才能收到内层滚动）
  document.addEventListener('scroll', on, { passive: true, capture: true });
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', on, { passive: true });   // 软键盘弹起 / 收起
    vv.addEventListener('scroll', on, { passive: true });
  }
}

/**
 * 摆放一个浮动面板（可反复调用，同一面板会更新参数而不会重复注册）
 * @param {HTMLElement} panel   position:fixed 的面板
 * @param {HTMLElement|Function} anchor 锚点元素或返回锚点的函数
 * @param {object} opts
 *   gap        与锚点/屏幕边缘间距，默认 8
 *   minSide    一侧至少多少像素才值得展开，默认 180
 *   align      'left' | 'right'，水平对齐方式，默认 left
 *   alignRef   右对齐时用来取"右边缘"的元素，默认取锚点本身（锚点在行首时请传整条工具栏）
 *   prefer     'below' | 'above'，默认 below 优先
 *   avoid      底部禁区选择器，默认 '.edit-footer, [data-float-avoid]'
 *   width      强制宽度（仍受视口宽度限制）
 */
export function placeFloatingPanel(panel, anchor, opts = {}) {
  if (!panel) return () => { };
  panel.style.position = 'fixed';
  // max-height 默认量的是内容盒；统一成 border-box，钳制出来的高度就等于真实盒子高度，
  // 定位时不会再莫名多伸出 padding + border（20~22px）压到工具栏 / 底栏上。
  panel.style.boxSizing = 'border-box';
  panel.dataset.floatPanel = '1';

  // 面板里的按钮一律不抢焦点：否则点一下按钮，正在编辑的输入框就失焦、选区被浏览器清掉，
  // 手机上还会连带收起再重弹键盘（观感上是"闪一下"）。只拦 button，输入框 / 数字微调照常。
  if (!panel.dataset.focusGuard) {
    panel.dataset.focusGuard = '1';
    panel.addEventListener('mousedown', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('button');
      if (btn && panel.contains(btn)) e.preventDefault();
    });
  }

  const cfg = {
    gap: GAP,
    minSide: MIN_SIDE,
    avoid: '.edit-footer, [data-float-avoid]',
    ...opts
  };

  let item = null;
  registry.forEach(it => { if (it.panel === panel) item = it; });
  if (!item) { item = { panel, anchor, opts: cfg }; registry.add(item); }
  else { item.anchor = anchor; item.opts = cfg; }

  ensureListeners();

  // 面板内容常在“打开之后”才填充（先 append 再塞按钮、收藏色增减），
  // 尺寸一变就重排一次，否则会带着旧高度长到操作栏里去。
  if (!item.ro && typeof ResizeObserver !== 'undefined') {
    item.ro = new ResizeObserver(() => {
      if (!panel.isConnected) { item.ro.disconnect(); return; }
      if (panel.offsetWidth === item.w && panel.offsetHeight === item.h) return;
      try { compute(item); } catch (e) { }
    });
    item.ro.observe(panel);
  }

  try { compute(item); } catch (e) { }

  // 面板内容通常是 append 之后才填进去的（标题 + 一堆按钮），尺寸会变两次：
  // 下一帧补一次，再在 80ms / 320ms 各补一次（图片、字体等异步撑高也能兜住）。
  const again = () => { if (panel.isConnected) { try { compute(item); } catch (e) { } } };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(again);
  setTimeout(again, 80);
  setTimeout(again, 320);

  return () => { if (item.ro) item.ro.disconnect(); registry.delete(item); };
}

/** 强制重新摆放所有已注册面板（例如工具栏高度突变后） */
export function refreshFloatingPanels() { schedule(); }
