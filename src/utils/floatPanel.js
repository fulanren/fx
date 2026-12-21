/**
 * 浮动面板统一摆放
 * ============================================================
 * 解决「输入框 / 工具面板 / 底部操作栏」三者互相压住的问题：
 *
 *  1. 位置基准一律用**布局视口**（window.innerHeight）：工具面板打开前会 blur
 *     主动收软键盘，visualViewport 高度要 200~300ms 才稳定；跟它算，面板会先矮
 *     后高、先上后下抽一下 —— 用户反馈的「打开闪一下」就是它。
 *  2. 面板可以压住底部保存栏（用户明确要求）：不再识别 .edit-footer 禁区。
 *  3. **不再压缩高度 + 内部滚动**：只有「面板比整屏还高」这种真放不下的情况才钳制。
 *     下方空间不够时整体上移（宁可盖住工具栏 / 保存栏，也不给滚动框）。
 *  4. 旋转屏幕、页面（#view）滚动、面板内容异步变高后位置会失效
 *     → 统一监听并重新摆放；面板被移除后自动从注册表里清掉。
 *
 * 用法：
 *   placeFloatingPanel(panel, anchorBtn, { gap: 8, prefer: 'below' })
 * 返回值是可选的解绑函数（一般不用调用，面板被移除后会自动注销）。
 */

const GAP = 8;          // 面板与锚点 / 屏幕边缘的最小间距
const MIN_SIDE = 180;   // 某一侧至少能放下这么多像素，才值得往那一侧展开

const registry = new Set();
let listening = false;
let rafId = 0;

/** 布局视口：fixed 元素的定位基准。刻意不看 visualViewport（原因见文件头） */
export function layoutViewport() {
  return {
    top: 0, left: 0,
    width: window.innerWidth, height: window.innerHeight,
    right: window.innerWidth, bottom: window.innerHeight
  };
}

/** 可见视口（仅供需要键盘感知的调用方取用，摆放本身不再依赖它） */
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

/** 面板能铺到的最低位置：屏幕底边（保存栏不再算禁区，允许被压住） */
function lowerLimit(vp, opts) {
  return vp.bottom - opts.gap;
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

  const vp = layoutViewport();
  const gap = opts.gap;

  // ---------- 1. 宽度：不超出视口 ----------
  const maxW = Math.max(160, vp.width - gap * 2);
  if (opts.width) panel.style.width = Math.min(opts.width, maxW) + 'px';
  else if (panel.offsetWidth > maxW + 0.5) panel.style.width = maxW + 'px';

  // ---------- 2. 可用纵向区间 + 自然高度 ----------
  const limitTop = vp.top + gap;
  const limitBottom = lowerLimit(vp, opts);
  // 用 scrollHeight 而不是“先把 maxHeight 清掉再量”：不用改动渲染盒子就不会触发
  // ResizeObserver 重入，也不会在滚动时反复强制重排（滚动事件很密）。
  const natural0 = Math.max(panel.scrollHeight, panel.offsetHeight) || 0;
  if (!natural0) return;

  // ---------- 3. 选边：优先下方（像下拉菜单，不挡正在看的内容） ----------
  const belowRoom = limitBottom - (a.bottom + gap);            // 到屏幕底的空间（保存栏不再扣）
  const aboveRoom = (a.top - gap) - limitTop;
  const need = Math.min(natural0, opts.minSide);

  let useBelow;
  if (opts.side === 'below') {
    // 用户明确要求：工具面板只往下展开。只有按钮已经贴在屏幕最底（下面不足 40px）
    // 才被迫翻上 —— 否则一律至少在按钮下方起头，放不下就整体上移（见第 5 步）。
    useBelow = belowRoom >= 40;
  } else if (opts.prefer === 'above') {
    useBelow = aboveRoom >= need ? false : (belowRoom >= need);
  } else {
    useBelow = belowRoom >= need ? true : (aboveRoom >= need ? false : belowRoom >= aboveRoom);
  }

  // ---------- 4. 高度：不再压缩、不再内部滚动 ----------
  // 用户要求「面板可以压住保存，不想要滚动框」。这里平时一律 max-height:none；
  // 只有面板比整屏还高（真的没法同时显示）才钳制 —— 那时滚动是唯一出路。
  // 也不再按可用空间切 data-dense：尺寸一变就会在屏幕上跳一下，正是“打开闪一下”的来源。
  const screenRoom = vp.height - gap * 2;
  const clamp = natural0 > screenRoom + 1;
  const maxH = clamp ? Math.round(screenRoom) + 'px' : 'none';
  if (panel.style.maxHeight !== maxH) panel.style.maxHeight = maxH;
  const wantOverflow = clamp ? 'auto' : 'visible';
  if (panel.style.overflowY !== wantOverflow) panel.style.overflowY = wantOverflow;
  // 被压矮（内容要内部滚动）时打个标记：面板里的【⇩ 内联展开】会高亮，提示可以手动铺开
  if (clamp) panel.dataset.clipped = '1';
  else delete panel.dataset.clipped;
  delete panel.dataset.dense;

  // ---------- 5. 落地：top / left ----------
  // 高度基准：钳制时必须读真实盒子高度（max-height 量的是内容盒）；
  // 未钳制时直接用量出来的内容高度，避免多读一次布局。
  const panelH = clamp ? (panel.offsetHeight || natural0) : natural0;
  let top;
  if (useBelow) {
    top = a.bottom + gap;
    // 下方放不下就整体上移：可以盖住工具栏 / 底部保存栏，但绝不再改成内部滚动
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
 *   side       'below' 时只往下展开（放不下才翻上），工具面板默认就是 below
 *   temp       true 表示临时浮层（面板 = 关闭），打开别的面板时会被直接移除
 *   align      'left' | 'right'，水平对齐方式，默认 left
 *   alignRef   右对齐时用来取"右边缘"的元素，默认取锚点本身（锚点在行首时请传整条工具栏）
 *   prefer     'below' | 'above'，默认 below 优先
 *   avoid      底部禁区选择器，默认 null（不设禁区，面板可以压住保存栏）
 *   width      强制宽度（仍受视口宽度限制）
 */
export function placeFloatingPanel(panel, anchor, opts = {}) {
  if (!panel) return () => { };
  panel.style.position = 'fixed';
  // max-height 默认量的是内容盒；统一成 border-box，钳制出来的高度就等于真实盒子高度，
  // 定位时不会再莫名多伸出 padding + border（20~22px）压到工具栏 / 底栏上。
  panel.style.boxSizing = 'border-box';
  panel.dataset.floatPanel = '1';

  // ---------- 同一时刻只允许一个工具面板 ----------
  // 这里做 DOM 层的兜底（各按钮的 onClick 也会调 closePanels 同步 ctx 状态）：
  //  · 临时浮层（智能选择 / 引用 / 公式 / 遮罩）直接移除，打 data-float-temp 标记；
  //  · 常驻面板（字号 / 行距 / 颜色 / 修饰…）只收起 display，DOM 要复用不能删。
  document.querySelectorAll('[data-float-temp="1"]').forEach(p => { if (p !== panel) { try { p.remove(); } catch (e) { } } });
  document.querySelectorAll('.edit-point-panel').forEach(p => { if (p !== panel) p.style.display = 'none'; });
  if (opts.temp) panel.dataset.floatTemp = '1';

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
    side: 'below',          // 默认只往下方展开（用户要求：不要跳到上方盖住输入框）
    avoid: null,            // 不再给底部保存栏让位：面板可以压住它（用户要求）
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
  // 下一帧补一次，再在 80ms / 320ms / 600ms 各补一次（图片、字体等异步撑高也能兜住）。
  // 摆放只看布局视口、也不再钳制高度，所以这几次补排通常算出的结果完全一样（不会看出抖动）。
  const again = () => { if (panel.isConnected) { try { compute(item); } catch (e) { } } };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(again);
  setTimeout(again, 80);
  setTimeout(again, 320);
  setTimeout(again, 600);

  return () => { if (item.ro) item.ro.disconnect(); registry.delete(item); };
}

/** 强制重新摆放所有已注册面板（例如工具栏高度突变后） */
export function refreshFloatingPanels() { schedule(); }

// ================= 顶栏快捷按钮配置（悬浮球按钮已改为常驻） =================
// kg_topbar_prefs 现在只保存「顶栏快捷按钮」的 id 数组；
// 悬浮球的 6 个按钮（FAB_TOOL_IDS）永远显示，不再受这份配置开关控制。
// 它们同时也可以被勾选为顶栏快捷按钮（设置 → 自定义顶栏快捷按钮）。
export const FAB_TOOL_IDS = ['fabImport', 'fabQuiz', 'fabOutline', 'fabBatch', 'fabFolder', 'fabCard'];

// 悬浮球 6 个按钮的「同款外观」：顶栏里出现同功能按钮时复用这份配置，保证两处图标/配色一致。
// svg 为 viewBox 24 的路径内容（不含外层 svg 标签），bg/color 为浅底+深色的清新配色。
export const FAB_TOOL_STYLE = {
  fabImport: { bg: '#CDEFF7', color: '#0B6E7F', svg: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>' },
  fabQuiz: { bg: '#FFD8A8', color: '#9C4F00', svg: '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1.5" fill="currentColor"></circle>' },
  fabOutline: { bg: '#E6D3FF', color: '#6B46C1', svg: '<line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line>' },
  fabBatch: { bg: '#B5E48C', color: '#1F4E31', svg: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="12" y1="11" x2="12" y2="17"></line><line x1="9" y1="14" x2="15" y2="14"></line>' },
  fabFolder: { bg: '#FFD166', color: '#2B2D42', svg: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>' },
  fabCard: { bg: 'var(--primary)', color: '#fff', svg: '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>' }
};

function readToolPrefsRaw() {
  try {
    const raw = localStorage.getItem('kg_topbar_prefs');
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved)) return saved.slice();
    if (saved && typeof saved === 'object') return Object.keys(saved).filter(k => saved[k] === true);
  } catch (e) { }
  return null;
}

/**
// 读取顶栏快捷按钮配置。
// 首次使用给默认值：顶栏 5 项（home/resources/trash/help/settings）+ 原悬浮球 6 个按钮（默认全部勾选）。
// 旧版本把悬浮球按钮 id（fab*）混存在同一份配置里（只用于控制悬浮球显隐），
// v4 曾把这些 id 从顶栏配置中剔除；现在按要求改为默认选中：
// 用 kg_fab_to_topbar_v2 做一次性迁移，把 6 个 fab* 补回配置（已存在的保持原位），
// 之后用户在设置里取消勾选保存就不会再被补回来。
 */
export function loadToolPrefs() {
  let prefs = readToolPrefsRaw();
  if (prefs === null) {
    // 「资源总览」默认收起：移出顶栏默认项（用户可在设置里自行重新勾选）
    prefs = ['home', 'trash', 'help', 'settings', ...FAB_TOOL_IDS];
    try {
      localStorage.setItem('kg_topbar_prefs', JSON.stringify(prefs));
      localStorage.setItem('kg_fab_to_topbar_v1', '1');
      localStorage.setItem('kg_fab_to_topbar_v2', '1');
    } catch (e) { }
    return prefs;
  }
  try {
    if (localStorage.getItem('kg_fab_to_topbar_v1') !== '1') {
      prefs = prefs.filter(id => !FAB_TOOL_IDS.includes(id));
      localStorage.setItem('kg_topbar_prefs', JSON.stringify(prefs));
      localStorage.setItem('kg_fab_to_topbar_v1', '1');
    }
    if (localStorage.getItem('kg_fab_to_topbar_v2') !== '1') {
      FAB_TOOL_IDS.forEach(id => { if (!prefs.includes(id)) prefs.push(id); });
      localStorage.setItem('kg_topbar_prefs', JSON.stringify(prefs));
      localStorage.setItem('kg_fab_to_topbar_v2', '1');
    }
    // 一次性迁移：把「资源总览」默认收起（只在首次升级时移除，之后用户可自主重新勾选）
    if (localStorage.getItem('kg_topbar_resources_off') !== '1') {
      prefs = prefs.filter(id => id !== 'resources');
      localStorage.setItem('kg_topbar_prefs', JSON.stringify(prefs));
      localStorage.setItem('kg_topbar_resources_off', '1');
    }
  } catch (e) { }
  return prefs;
}

/** 悬浮球按钮常驻显示（保留函数签名兼容旧调用） */
export function isFabToolEnabled(id) {
  return FAB_TOOL_IDS.includes(id);
}
