// src/views/graphEditor.js
// 关系图编辑器：把「带位置的文字块 + SVG 连线」画布克隆到弹窗里编辑。
// 支持：拖动节点、双击改字、增删节点、手动连线（点起点再点终点）、删除连线、
//       撤销，以及单独的颜色面板（背景 / 框 / 文字 / 线 / 箭头 / 高亮）。
// 确认后把 HTML 写回原富文本编辑器并触发 input 同步草稿。
import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
// 对象格式桥接：让主工具栏的格式工具作用在文字块里选中的文字上（不再单独列格式条）
import { registerObjectEditor } from '../utils/objectEditBridge.js';
import { confirmBox } from '../ui/confirm.js';
import { renderColorPicker } from '../ui/colorPicker.js';
import { graphPathData, graphGroupContext, GRAPH_LINE_SHAPES, GRAPH_GROUP_SHAPES } from '../utils/ocrFlow.js';
import { graphContentBounds } from '../utils/imgWidget.js';
// 形状库：七大内置分类 + 自定义形状 / 新建分类 / 拖动排序，存 localStorage
import {
  getCategories as getShapeCats, findShape, shapeSvg, parsePastedShape,
  addCustomShape, addCategory as addShapeCat, removeCategory as removeShapeCat,
  removeCustomShape, moveShape, moveCategory as moveShapeCat, resetLibrary as resetShapeLibrary,
  getFavorites, isFavorite, toggleFavorite, moveFavorite,
} from '../utils/graphShapes.js';

// 确认弹窗层级要高于关系图编辑器弹窗（z-index 100000051），否则会被盖住
const CONFIRM_Z = 100000052;

const G_W = 760, G_H = 460;
const LINE_GLYPHS = { straight: '─', elbow: '⌐', curve: '〰', arc: '⌒', brace: '｛', bracket: '［', fork: '⑂', merge: '⑃', bus: '┴' };
const LINE_SHAPES = GRAPH_LINE_SHAPES.map(([k, label]) => [k, (LINE_GLYPHS[k] || '─') + ' ' + label]);
const NODE_SHAPES = [['rect', '矩形'], ['round', '圆角'], ['ellipse', '椭圆'], ['diamond', '菱形'], ['note', '便签']];

function findGraph(editor, explicit) {
  if (explicit && explicit.classList && explicit.classList.contains('kg-graph')) return explicit;
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const n = sel.getRangeAt(0).startContainer;
      const p = (n.nodeType === 1 ? n : n.parentElement);
      const g = p && p.closest('.kg-graph');
      if (g && (!editor || editor.contains(g))) return g;
    }
  } catch (_) { }
  return editor ? editor.querySelector('.kg-graph') : null;
}

/**
 * 打开关系图编辑器。
 * @param {HTMLElement} editor 富文本编辑器
 * @param {HTMLElement} graphToEdit 可选，指定要编辑的 .kg-graph
 */
export function openGraphEditor(editor, graphToEdit) {
  const original = findGraph(editor, graphToEdit);
  // 没有关系图时不再自动新建空画布（避免误触弹出空白编辑框）
  if (!original) { toastError('请先选中一张关系图，或先用流程模式识别出关系图'); return; }
  // 直接在正文对象上编辑：不克隆、不弹窗，改动实时写回正文。
  const work = original;
  // 表格与关系图面板允许同时展开；只收起同一对象已打开的工具条，避免重复面板
  document.querySelectorAll('.kg-inline-editor-bar').forEach(b => {
    if (b._kgWork === work) { try { b._kgClose && b._kgClose(); } catch (_) { } }
  });
  // 收起 imgWidget 的对象控制浮层，避免与工具浮层重叠（工具浮层自行按对象定位）
  try { window.__wbDeselectImage && window.__wbDeselectImage(); } catch (_) { }

  work.classList.add('kg-graph-editing');

  // 实时生效：每次快照都派发 input，触发宿主自动保存草稿
  const notify = () => { try { editor && editor.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { } };
  // 把关系图的每一次编辑并入卡片编辑器的全局撤销/重做历史（主工具栏 ↶/↷）。
  // 宿主 onInput 里的 800ms 防抖只能记一个合并快照，覆盖不到逐步操作与本地撤销/重做，
  // 因此这里在每次提交后立刻显式压一步全局历史。
  let _globalTimer = null;
  const recordGlobal = (immediate = true) => {
    const push = () => {
      _globalTimer = null;
      if (!editor) return;
      // notify() 派发的 input 会让宿主排一个 800ms 防抖历史；这里已显式压步，
      // 清掉它避免同一次编辑产生两个撤销步骤。
      try { if (window.__debouncedHistory) { clearTimeout(window.__debouncedHistory); window.__debouncedHistory = null; } } catch (_) { }
      // 抓全局历史快照前剔除运行时辅助 DOM（折点手柄/框选矩形），避免写进正文
      const svg = svgOf(), st = stageOf();
      const handles = svg && svg.querySelector('.kg-graph-handles');
      const marq = st && st.querySelector('.kg-graph-marquee');
      if (handles) handles.remove();
      if (marq) marq.remove();
      try {
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal(editor);
      } catch (_) { }
      if (marq && st) st.appendChild(marq);
      if (handles && svg) svg.appendChild(handles);
    };
    if (immediate) { clearTimeout(_globalTimer); push(); }
    else { clearTimeout(_globalTimer); _globalTimer = setTimeout(push, 400); }
  };

  let unregisterBridge = null;
  const hint = el('div', {
    text: '拖动移块·双击改字·点两块建线·一对多/多对一连续连分支·在连线上按住拖出折点（或点「添加折点」后自行选点）·拖动折点改位置、双击删除',
    style: { fontSize: '11px', color: 'var(--muted-foreground)', marginBottom: '4px' },
  });

  // 就地工具条：内联停靠在所在编辑框（「内容 / 文字解释」字样）下方，不再悬浮遮挡其他按钮。
  // 停靠区随文档流走，点「✓ 完成」时随 bar.remove() 一起收起、不占位置。
  const bar = el('div', { class: 'kg-inline-editor-bar', style: {
    background: 'var(--card, #fff)',
    border: '1px solid var(--border, #ddd)', borderRadius: '8px',
    padding: '4px 6px', marginTop: '4px', width: '100%',
    boxSizing: 'border-box',
  } });
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());
  // 把工具条插到编辑框所在的 .field 下方（紧跟「内容 / 文字解释」那一行）；
  // 找不到容器时兜底追加到编辑器后面，绝不再用 fixed 悬浮。
  const dockObjectBar = () => {
    if (!editor) return;
    const host = (typeof editor.closest === 'function' && editor.closest('.field')) || editor.parentElement;
    if (host && host !== bar.parentNode) host.appendChild(bar);
  };
  const cleanupEditing = () => {
    work.classList.remove('kg-graph-editing');
    activeEditText = null;
    zoomLevel = 1;
    const st = stageOf();
    if (st) { st.style.transform = ''; st.style.removeProperty('--kg-fit-zoom'); }
    clearGuides();
    nodesOf().forEach(n => {
      const t = n.querySelector('.kg-graph-node-text');
      if (t) t.removeAttribute('contenteditable');
      n.removeAttribute('title');
      n.classList.remove('kg-graph-node-selected');
    });
    linesOf().forEach(l => l.classList.remove('kg-graph-line-selected'));
    // 折点手柄是运行时叠加的，收起时必须移除，否则会被写进正文 HTML
    const svg = svgOf(); if (svg) { const h = svg.querySelector('.kg-graph-handles'); if (h) h.remove(); }
    selectedLine = null; selectedPtIndex = -1; selectedNodes.clear();
    if (typeof syncLineStyleControls === 'function') syncLineStyleControls();
  };
  // 静默收起：只清工具浮层与编辑态，不派发 input / 不记全局历史。
  // 供全局撤销/重做恢复内容后调用——此时 work 已被 innerHTML 换成新节点，
  // 若走 closeEditor 会在撤销链路里再压一步历史，污染撤销栈。
  const silentClose = () => {
    if (unregisterBridge) unregisterBridge();
    document.removeEventListener('keydown', onPointKeyDown);
    window.removeEventListener('resize', onEditorResize);
    pointMode = false; hidePointPreview();
    cleanupEditing();
    bar.remove();
  };
  const closeEditor = () => {
    silentClose();
    notify();
    recordGlobal();
    toastSuccess('关系图已更新');
  };
  bar._kgClose = closeEditor;
  bar._kgSilentClose = silentClose;
  bar._kgWork = work;
  bar.dataset.kgKind = 'graph';
  const history = [];
  const future = [];
  const snapshot = () => {
    // 折点手柄/框选矩形是运行时辅助 DOM，不能写进正文或历史快照：暂存后移除，取完 HTML 再放回
    const svg = svgOf(), st = stageOf();
    const handles = svg && svg.querySelector('.kg-graph-handles');
    const marq = st && st.querySelector('.kg-graph-marquee');
    const prev = pointPreview;
    if (handles) handles.remove();
    if (marq) marq.remove();
    if (prev) prev.remove();
    history.push(work.outerHTML);
    if (history.length > 60) history.shift();
    future.length = 0;
    if (marq && st) st.appendChild(marq);
    if (handles && svg) svg.appendChild(handles);
    if (prev && svg) svg.appendChild(prev);
    notify();
  };
  const restore = (html) => {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = tpl.content.querySelector('.kg-graph');
    if (!next) return;
    // 就地编辑：保持 work 节点身份（imgWidget 选中/工具浮层锚点都指向它），只替换内部内容
    // 关系图的可变状态（颜色变量、dataset 配置）都在 work 自身节点上，逐步同步回去
    const prevNodeIdx = selectedNode ? nodesOf().indexOf(selectedNode) : -1;
    const prevLineIdx = selectedLine ? linesOf().indexOf(selectedLine) : -1;
    const editable = work.classList.contains('kg-graph-editing');
    work.innerHTML = next.innerHTML;
    [...work.attributes].forEach(a => { if (a.name !== 'class' && a.name !== 'style') work.removeAttribute(a.name); });
    [...next.attributes].forEach(a => { if (a.name !== 'class' && a.name !== 'style') work.setAttribute(a.name, a.value); });
    work.style.cssText = next.style.cssText;
    if (editable) work.classList.add('kg-graph-editing');
    // 恢复后旧 selectedNode/selectedLine 已脱离文档，必须清掉，否则「矩形 / 库形状」
    // 等按钮会作用到失效节点上，看起来像点了没反应。
    clearSelection();
    activeEditText = null;
    bind();
    if (typeof refreshCanvas === 'function') refreshCanvas();
    fitEditorZoom(true);
    // 撤销/重做后把选中态对齐到同序号节点/连线，让「矩形 / 库形状」等继续可用
    const nn = nodesOf();
    if (prevNodeIdx >= 0 && nn[prevNodeIdx]) selectNode(nn[prevNodeIdx]);
    else {
      const nl = linesOf();
      if (prevLineIdx >= 0 && nl[prevLineIdx]) selectLine(nl[prevLineIdx]);
    }
  };
  // history 存「每次操作前的状态」：撤销要回到最后一项，而不是再往前跳一步
  const undo = () => {
    if (history.length < 2) return toastError('没有可撤销的操作');
    const prev = history.pop();
    future.push(work.outerHTML);
    restore(prev);
    recordGlobal();
  };
  const redo = () => {
    if (!future.length) return toastError('没有可重做的操作');
    const html = future.pop();
    history.push(html);
    restore(html);
    recordGlobal();
  };

  const stageOf = () => work.querySelector('.kg-graph-stage');
  const svgOf = () => work.querySelector('.kg-graph-lines');
  const nodesOf = () => [...work.querySelectorAll('.kg-graph-node')];
  const linesOf = () => [...work.querySelectorAll('.kg-graph-line')];
  // 节点右下边界：优先用真实渲染尺寸，让画布能贴合内容、不留右侧空白。
  // 若 offsetWidth 异常（未应用绝对定位样式时可能等于整个画布），回退到内联宽高。
  const nodeBoxOf = (n) => {
    const st = stageOf();
    const sw = st ? (parseFloat(st.style.width) || st.offsetWidth || G_W) : G_W;
    const sh = st ? (parseFloat(st.style.height) || st.offsetHeight || G_H) : G_H;
    const inlineW = parseFloat(n.style.width) || parseFloat(n.style.minWidth) || 0;
    const inlineH = parseFloat(n.style.height) || 0;
    const ow = n.offsetWidth || 0, oh = n.offsetHeight || 0;
    const w = (ow && ow < sw * 0.9) ? Math.max(inlineW, ow) : (inlineW || ow || 120);
    const h = (oh && oh < sh * 0.9) ? Math.max(inlineH, oh) : (inlineH || oh || 30);
    return { x: (parseFloat(n.style.left) || 0) + w, y: (parseFloat(n.style.top) || 0) + h };
  };

  let linkMode = false;
  let linkFrom = null;
  let fanMode = ''; // 'out' 一对多 / 'in' 多对一：先点中心块，再连续点多个分支块
  let fanHub = null;
  let pointMode = false; // 「添加折点」放置模式：用户在连线上自己选位置点/拖
  let pointPreview = null; // 放置模式下的预览圆点
  let addPointModeBtn = () => {};
  let selectedNode = null;
  let selectedLine = null;
  let activeEditText = null; // 当前正在编辑文字的文字块（供文字格式条定位可编辑根）
  let syncNodeSizeInputs = () => {}; // 由尺寸面板赋值；选中节点时同步其宽高到输入框
  let syncLineShapeBtns = () => {}; // 由连线面板赋值；选中连线时同步形状按钮
  let defaultLineShape = 'straight'; // 新连线默认形状
  let zoomLevel = 1; // 画布缩放（参考图4），仅影响显示，不写回
  let selectedNodes = new Set(); // 框选中的多个文字块（碰上即选中）
  let marquee = null; // 框选矩形元素
  let selectedPtIndex = -1; // 当前选中的折点索引（连线折点编辑）

  const clearSelection = () => {
    nodesOf().forEach(n => n.classList.remove('kg-graph-node-selected'));
    linesOf().forEach(l => l.classList.remove('kg-graph-line-selected'));
    selectedNode = null; selectedLine = null;
    selectedNodes.clear();
    selectedPtIndex = -1;
    pointMode = false; addPointModeBtn();
    fanMode = ''; fanHub = null; refreshFanHint();
    const svg = svgOf();
    if (svg) { const h = svg.querySelector('.kg-graph-handles'); if (h) h.remove(); }
    if (pointPreview) { pointPreview.remove(); pointPreview = null; }
  };

  const selectNode = (node) => {
    clearSelection();
    selectedNode = node;
    node.classList.add('kg-graph-node-selected');
    if (typeof syncNodeSizeInputs === 'function') syncNodeSizeInputs(node);
    if (typeof syncShapeBtns === 'function') syncShapeBtns();
  };

  const refreshLinkHint = () => {
    btnLink.textContent = linkMode ? (linkFrom ? '选终点…' : '连线：起点') : '连线';
    btnLink.classList.toggle('active', linkMode);
  };
  let fanOutBtn = () => {}, fanInBtn = () => {};
  const refreshFanHint = () => {
    fanOutBtn(); fanInBtn();
  };

  // 参考线（对齐辅助线）：拖动时与其他节点中心/边缘对齐吸附并显示虚线
  const clearGuides = () => {
    const st = stageOf(); if (!st) return;
    [...st.querySelectorAll('.kg-graph-guide')].forEach(g => g.remove());
  };
  const snapGuides = (dragNode, x, y, stage) => {
    clearGuides();
    const TH = 6, cx = x + dragNode.offsetWidth / 2, cy = y + dragNode.offsetHeight / 2;
    const targets = nodesOf().filter(n => n !== dragNode);
    const addV = (px) => { const g = el('div', { class: 'kg-graph-guide kg-graph-guide-v' }); g.style.left = px + 'px'; stage.appendChild(g); };
    const addH = (py) => { const g = el('div', { class: 'kg-graph-guide kg-graph-guide-h' }); g.style.top = py + 'px'; stage.appendChild(g); };
    let sx = x, sy = y;
    for (const n of targets) {
      const nx = n.offsetLeft, ny = n.offsetTop, nw = n.offsetWidth, nh = n.offsetHeight;
      const xs = [nx, nx + nw / 2, nx + nw], ys = [ny, ny + nh / 2, ny + nh];
      for (const px of xs) {
        if (Math.abs(cx - px) <= TH) {
          sx = px - dragNode.offsetWidth / 2; addV(px);
        }
      }
      for (const py of ys) {
        if (Math.abs(cy - py) <= TH) {
          sy = py - dragNode.offsetHeight / 2; addH(py);
        }
      }
    }
    return { x: sx, y: sy };
  };

  const bindNode = (node) => {
    node.setAttribute('title', '拖动移动 · 双击改字 · 连线模式下点击建立连线');
    node.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.kg-graph-node-text') && e.detail >= 2) return;
      if (node.getAttribute('contenteditable') === 'true') return;
      e.preventDefault();
      if (fanMode) {
        if (!fanHub) {
          fanHub = node;
          node.classList.add('kg-graph-node-selected');
          refreshFanHint();
        } else if (fanHub !== node) {
          const shape = GRAPH_GROUP_SHAPES.has(defaultLineShape)
            ? defaultLineShape : (fanMode === 'out' ? 'fork' : 'merge');
          const a = fanMode === 'out' ? fanHub : node;
          const b = fanMode === 'out' ? node : fanHub;
          addLine(a, b, shape, true);
          refreshFanHint();
        }
        return;
      }
      if (linkMode) {
        if (!linkFrom) {
          linkFrom = node;
          node.classList.add('kg-graph-node-selected');
          refreshLinkHint();
        } else if (linkFrom !== node) {
          addLine(linkFrom, node);
          linkFrom = null;
          linkMode = false;
          clearSelection();
          refreshLinkHint();
        }
        return;
      }
      // 选中块右下角把手：拖动直接放大/缩小文字块（不移动位置）
      const wasSelected = node.classList.contains('kg-graph-node-selected');
      const nr = node.getBoundingClientRect();
      const z0 = zoomLevel || 1;
      if (wasSelected && (e.clientX - nr.left) / z0 >= node.offsetWidth - 12 && (e.clientY - nr.top) / z0 >= node.offsetHeight - 12) {
        e.preventDefault();
        const sx = e.clientX, sy = e.clientY;
        const sw = node.offsetWidth || 120, sh = node.offsetHeight || 30;
        const move = (ev) => {
          const w = Math.max(40, Math.min(3000, Math.round(sw + (ev.clientX - sx) / z0)));
          const h = Math.max(22, Math.min(3000, Math.round(sh + (ev.clientY - sy) / z0)));
          node.style.width = w + 'px'; node.style.minWidth = w + 'px'; node.style.height = h + 'px';
          syncNodeSizeInputs(node);
          redrawLines();
        };
        const up = () => {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          snapshot(); recordGlobal();
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        return;
      }
      selectNode(node);
      const stage = stageOf();
      const sr = stage.getBoundingClientRect();
      const z = zoomLevel || 1;
      const ox = (e.clientX - sr.left) / z - node.offsetLeft;
      const oy = (e.clientY - sr.top) / z - node.offsetTop;
      const move = (ev) => {
        let nx = Math.max(0, Math.min(sr.width / z - node.offsetWidth, (ev.clientX - sr.left) / z - ox));
        let ny = Math.max(0, Math.min(sr.height / z - node.offsetHeight, (ev.clientY - sr.top) / z - oy));
        if (work.dataset.guides === '1') {
          const snap = snapGuides(node, nx, ny, stage);
          nx = snap.x; ny = snap.y;
        }
        node.style.left = Math.round(nx) + 'px';
        node.style.top = Math.round(ny) + 'px';
        redrawLines();
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        clearGuides();
        snapshot();
        recordGlobal();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
    node.addEventListener('dblclick', (e) => {
      e.preventDefault(); e.stopPropagation();
      linkMode = false; linkFrom = null; refreshLinkHint();
      const text = node.querySelector('.kg-graph-node-text') || node;
      text.setAttribute('contenteditable', 'true');
      activeEditText = text;
      text.focus();
      // 双击只把光标放在点击处、不再全选整块，方便拖动选中想要的文字
      const sel = window.getSelection();
      let placed = false;
      try {
        let caret = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
        if (!caret && document.caretPositionFromPoint) {
          const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
          if (pos) { caret = document.createRange(); caret.setStart(pos.offsetNode, pos.offset); caret.collapse(true); }
        }
        if (caret && text.contains(caret.startContainer)) {
          sel.removeAllRanges(); sel.addRange(caret); placed = true;
        }
      } catch (_) { }
      if (!placed) {
        const range = document.createRange();
        range.selectNodeContents(text); range.collapse(false);
        sel.removeAllRanges(); sel.addRange(range);
      }
      const done = () => {
        // 焦点仍在文字块内（例如点格式条时）不结束编辑
        const s = window.getSelection();
        if (s && s.anchorNode && text.contains(s.anchorNode)) return;
        text.removeAttribute('contenteditable');
        text.removeEventListener('blur', done);
        if (activeEditText === text) activeEditText = null;
        snapshot();
        recordGlobal();
      };
      text.addEventListener('blur', done);
    });
  };

  const centerOf = (node) => ({
    x: node.offsetLeft + node.offsetWidth / 2,
    y: node.offsetTop + node.offsetHeight / 2,
  });

  // ---------- 连线折点：data-pts="x,y;x,y"（stage/SVG 坐标） ----------
  const parsePts = (line) => {
    const raw = line.getAttribute('data-pts') || '';
    return raw.split(';').map(s => s.trim()).filter(Boolean).map(pair => {
      const [x, y] = pair.split(',').map(Number);
      return (Number.isFinite(x) && Number.isFinite(y)) ? { x, y } : null;
    }).filter(Boolean);
  };
  const serializePts = (pts) => pts.map(p => Math.round(p.x) + ',' + Math.round(p.y)).join(';');
  const pathWithPoints = (a, b, pts, shape) => {
    const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const all = [ca, ...pts, cb];
    const R = n => Math.round(n);
    if (shape === 'curve' && all.length >= 3) {
      // 用每个点作为锚点，相邻锚点间走二次贝塞尔（控制点取两端锚点中点）→ 平滑穿过折点
      let d = `M ${R(all[0].x)} ${R(all[0].y)}`;
      for (let i = 1; i < all.length - 1; i++) {
        const p = all[i], nx = all[i + 1];
        const mx = (p.x + nx.x) / 2, my = (p.y + nx.y) / 2;
        d += ` Q ${R(p.x)} ${R(p.y)} ${R(mx)} ${R(my)}`;
      }
      const last = all[all.length - 1];
      d += ` L ${R(last.x)} ${R(last.y)}`;
      return d;
    }
    return 'M ' + all.map(p => `${R(p.x)} ${R(p.y)}`).join(' L ');
  };
  // 兼容旧版本保存的 <line> 元素：升级为 <path> 并保留 from/to/shape
  const upgradeLegacyLines = () => {
    const svg = svgOf();
    if (!svg) return;
    [...svg.querySelectorAll('.kg-graph-line')].forEach(old => {
      if (old.tagName.toLowerCase() === 'path') return;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'kg-graph-line');
      path.setAttribute('data-shape', 'straight');
      if (old.dataset.from != null) path.dataset.from = old.dataset.from;
      if (old.dataset.to != null) path.dataset.to = old.dataset.to;
      const mk = old.getAttribute('marker-end'); if (mk) path.setAttribute('marker-end', mk);
      old.replaceWith(path);
    });
  };
  const redrawLines = () => {
    const ns = nodesOf();
    const boxes = ns.map(n => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }));
    const edges = linesOf().map(l => ({
      line: l,
      from: parseInt(l.dataset.from, 10),
      to: parseInt(l.dataset.to, 10),
      shape: l.dataset.shape || 'straight',
    }));
    edges.forEach(e => {
      const line = e.line, a = ns[e.from], b = ns[e.to];
      if (!a || !b) return;
      const pa = boxes[e.from], pb = boxes[e.to];
      const pts = parsePts(line);
      if (line.tagName.toLowerCase() === 'path') {
        // 括号/分叉/总线/弧线按整组统一绘制共享脊线；折点主要用于直线/折线/曲线
        if (pts.length && !GRAPH_GROUP_SHAPES.has(e.shape) && e.shape !== 'arc') {
          line.setAttribute('d', pathWithPoints(pa, pb, pts, e.shape));
        } else {
          line.setAttribute('d', graphPathData(pa, pb, e.shape, graphGroupContext(e, edges, boxes)));
        }
      } else {
        const p = centerOf(a), q = centerOf(b);
        line.setAttribute('x1', Math.round(p.x)); line.setAttribute('y1', Math.round(p.y));
        line.setAttribute('x2', Math.round(q.x)); line.setAttribute('y2', Math.round(q.y));
      }
    });
  };
  // 选中一条连线：高亮它并显示折点手柄（折点可拖动 / 中点可新增 / 折点可选中删除）
  const svgNS = 'http://www.w3.org/2000/svg';
  const selectLine = (line) => {
    clearSelection();
    selectedLine = line;
    line.classList.add('kg-graph-line-selected');
    if (typeof syncLineShapeBtns === 'function') syncLineShapeBtns();
    if (typeof syncLineStyleControls === 'function') syncLineStyleControls();
    renderLineHandles();
  };
  // 线段上离 (px,py) 最近的点（用于让用户自己点线定折点位置）
  const closestPointOnLine = (line, px, py) => {
    if (!line || typeof line.getTotalLength !== 'function') return null;
    const total = line.getTotalLength();
    if (!total) return null;
    const steps = Math.max(12, Math.ceil(total / 4));
    let best = null, bestD = Infinity;
    for (let i = 0; i <= steps; i++) {
      try {
        const pt = line.getPointAtLength(total * i / steps);
        const d = Math.hypot(pt.x - px, pt.y - py);
        if (d < bestD) { bestD = d; best = { x: pt.x, y: pt.y, d }; }
      } catch (_) { }
    }
    return best;
  };
  const segmentIndexForPoint = (chain, p) => {
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i < chain.length - 1; i++) {
      const A = chain[i], B = chain[i + 1];
      const dx = B.x - A.x, dy = B.y - A.y;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - A.x) * dx + (p.y - A.y) * dy) / len2));
      const d = Math.hypot(p.x - (A.x + t * dx), p.y - (A.y + t * dy));
      if (d < bestD) { bestD = d; bestI = i; }
    }
    return bestI;
  };
  // 在选中连线上叠加控制点：只显示已有折点（实心，可拖动 / 双击删除），
  // 不再自动在中点插点；新增折点由用户自己在连线任意位置点选或拖出。
  const renderLineHandles = () => {
    const svg = svgOf();
    if (!svg) return;
    const old = svg.querySelector('.kg-graph-handles');
    if (old) old.remove();
    if (!selectedLine) return;
    const pts = parsePts(selectedLine);
    const g = document.createElementNS(svgNS, 'g');
    g.setAttribute('class', 'kg-graph-handles');
    pts.forEach((p, i) => {
      const wrap = document.createElementNS(svgNS, 'g');
      wrap.setAttribute('class', 'kg-graph-handle kg-graph-handle-pt' + (i === selectedPtIndex ? ' kg-graph-handle-active' : ''));
      wrap.setAttribute('data-pt-index', String(i));
      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', p.x); dot.setAttribute('cy', p.y); dot.setAttribute('r', '6');
      dot.setAttribute('class', 'kg-graph-handle-dot');
      // 透明大命中圈：手指/鼠标不用精确压在 6px 圆点上也能抓住折点
      const hit = document.createElementNS(svgNS, 'circle');
      hit.setAttribute('cx', p.x); hit.setAttribute('cy', p.y); hit.setAttribute('r', '12');
      hit.setAttribute('class', 'kg-graph-handle-hit');
      hit.setAttribute('title', '拖动调整折点位置 · 双击删除');
      wrap.addEventListener('pointerdown', (e) => {
        e.stopPropagation(); e.preventDefault();
        selectedPtIndex = i;
        // 只切激活态，不重建手柄 DOM（重建会让刚按下的指针丢失目标）
        g.querySelectorAll('g.kg-graph-handle-pt').forEach((n, j) => n.classList.toggle('kg-graph-handle-active', j === i));
        dragPoint(i, e);
      });
      wrap.addEventListener('dblclick', (e) => { e.stopPropagation(); deletePoint(i); });
      wrap.append(dot, hit);
      g.appendChild(wrap);
    });
    svg.appendChild(g);
  };
  // 拖动折点时原地更新圆心，不重建 DOM，保证鼠标/触屏拖动稳定
  const dragPoint = (idx, startEv) => {
    const line = selectedLine;
    const stage = stageOf(); if (!stage) return;
    const pid = startEv && startEv.pointerId;
    let moved = false;
    const update = (ev) => {
      const sr = stage.getBoundingClientRect();
      const z = zoomLevel || 1;
      const pts = parsePts(line);
      if (!pts[idx]) return;
      moved = true;
      pts[idx] = {
        x: Math.round((ev.clientX - sr.left) / z),
        y: Math.round((ev.clientY - sr.top) / z),
      };
      line.setAttribute('data-pts', serializePts(pts));
      redrawLines();
      const svg = svgOf();
      const g = svg && svg.querySelector('.kg-graph-handles');
      const wrap = g && g.querySelector(`g.kg-graph-handle-pt[data-pt-index="${idx}"]`);
      if (wrap) wrap.querySelectorAll('circle').forEach(c => {
        c.setAttribute('cx', pts[idx].x); c.setAttribute('cy', pts[idx].y);
      });
      else renderLineHandles();
    };
    const move = (ev) => {
      if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
      update(ev);
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      if (moved) { snapshot(); recordGlobal(); }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  };
  // 在用户自己点选的连线位置插入折点；若带着 pointerdown 事件则立刻进入拖动微调
  const insertPointAt = (p, startEv) => {
    const line = selectedLine;
    if (!line) return;
    const ns = nodesOf();
    const a = ns[parseInt(line.dataset.from, 10)], b = ns[parseInt(line.dataset.to, 10)];
    if (!a || !b) return;
    const pts = parsePts(line);
    const chain = [centerOf(a), ...pts, centerOf(b)];
    const i = segmentIndexForPoint(chain, p);
    pts.splice(i, 0, { x: Math.round(p.x), y: Math.round(p.y) });
    selectedPtIndex = i;
    apply(() => { line.setAttribute('data-pts', serializePts(pts)); redrawLines(); renderLineHandles(); });
    if (startEv) dragPoint(i, startEv);
    else toastSuccess('已在你点选的位置添加折点，拖动可调整、双击可删除');
  };
  const exitPointMode = () => {
    pointMode = false;
    addPointModeBtn();
    if (pointPreview) { pointPreview.remove(); pointPreview = null; }
  };
  const pointStagePos = (e) => {
    const st = stageOf(); if (!st) return null;
    const r = st.getBoundingClientRect();
    const z = zoomLevel || 1;
    return { x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z };
  };
  const showPointPreview = (p) => {
    const svg = svgOf(); if (!svg) return;
    if (!pointPreview) {
      pointPreview = document.createElementNS(svgNS, 'circle');
      pointPreview.setAttribute('class', 'kg-graph-handle kg-graph-handle-preview');
      pointPreview.setAttribute('r', '6');
      svg.appendChild(pointPreview);
    }
    pointPreview.setAttribute('cx', p.x); pointPreview.setAttribute('cy', p.y);
  };
  const hidePointPreview = () => { if (pointPreview) { pointPreview.remove(); pointPreview = null; } };
  const deletePoint = (idx) => {
    const line = selectedLine;
    const pts = parsePts(line);
    if (!pts[idx]) return;
    pts.splice(idx, 1);
    selectedPtIndex = -1;
    apply(() => { line.setAttribute('data-pts', serializePts(pts)); renderLineHandles(); });
    toastSuccess('已删除折点');
  };

  // ---------- 连线 / 箭头设置：箭头样式 / 大小 / 指向 / 线粗细 / 虚实 ----------
  const ARROW_STYLES = [['triangle', '实心三角'], ['open', '开放 V'], ['dot', '圆点'], ['square', '方块'], ['none', '无箭头']];
  const ARROW_SIZES = [['5', '小'], ['7', '中'], ['10', '大']];
  const ARROW_DIRS = [['end', '末端 →'], ['start', '始端 ←'], ['both', '两端 ↔'], ['none', '不显示']];
  const LINE_WIDTHS = [['1', '1px'], ['1.2', '1.2px'], ['2', '2px'], ['3', '3px'], ['4', '4px']];
  const LINE_DASHES = [['solid', '实线'], ['dashed', '虚线'], ['dotted', '点线'], ['dashdot', '点划线']];
  const DASH_ARRAY = { solid: 'none', dashed: '8 4', dotted: '2 3', dashdot: '8 3 2 3' };
  const ARROW_PATHS = {
    triangle: 'M 0 0 L 10 5 L 0 10 z',
    open: 'M 1 1 L 10 5 L 1 9',
    dot: 'M 5 1.2 A 3.8 3.8 0 1 1 4.99 1.2 z',
    square: 'M 1 1 L 9 1 L 9 9 L 1 9 z',
  };
  const arrowUid = 'kgA' + Math.random().toString(36).slice(2, 8);
  const defaultLineStyle = { arrowStyle: 'triangle', arrowSize: '7', arrowDir: 'end', width: '1.2', dash: 'solid' };
  // 箭头 marker 缓存到本图 <defs>，随正文 HTML 一起保存；旧 marker 自动清理
  const ensureArrowMarker = (style, size) => {
    const svg = svgOf();
    if (!svg || !ARROW_PATHS[style]) return '';
    let defs = svg.querySelector('defs');
    if (!defs) { defs = document.createElementNS(svgNS, 'defs'); svg.insertBefore(defs, svg.firstChild); }
    [...defs.querySelectorAll('marker[id^="kgA-"]')].forEach(oldM => {
      if (!oldM.id.startsWith(arrowUid + '-')) oldM.remove();
    });
    const id = arrowUid + '-' + style + '-' + size;
    let m = defs.querySelector('#' + id);
    if (!m) {
      m = document.createElementNS(svgNS, 'marker');
      m.setAttribute('id', id);
      m.setAttribute('viewBox', '0 0 10 10');
      m.setAttribute('refX', '9.5'); m.setAttribute('refY', '5');
      m.setAttribute('markerWidth', String(size)); m.setAttribute('markerHeight', String(size));
      m.setAttribute('markerUnits', 'userSpaceOnUse');
      m.setAttribute('orient', 'auto-start-reverse');
      const p = document.createElementNS(svgNS, 'path');
      p.setAttribute('class', 'kg-graph-arrow');
      p.setAttribute('d', ARROW_PATHS[style]);
      if (style === 'open') {
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', 'var(--kg-arrow-color, #c0392b)');
        p.setAttribute('stroke-width', '1.8');
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
      }
      m.appendChild(p);
      defs.appendChild(m);
    }
    return 'url(#' + id + ')';
  };
  const applyLineVisual = (line, cfg) => {
    const c = { ...defaultLineStyle, ...cfg };
    line.dataset.arrowStyle = c.arrowStyle;
    line.dataset.arrowSize = c.arrowSize;
    line.dataset.arrowDir = c.arrowDir;
    line.dataset.lineWidth = c.width;
    line.dataset.lineDash = c.dash;
    line.setAttribute('stroke-width', c.width);
    line.setAttribute('stroke-dasharray', DASH_ARRAY[c.dash] || 'none');
    line.removeAttribute('marker-start'); line.removeAttribute('marker-end');
    const url = ensureArrowMarker(c.arrowStyle, c.arrowSize);
    if (c.arrowDir === 'end' || c.arrowDir === 'both') line.setAttribute('marker-end', url);
    if (c.arrowDir === 'start' || c.arrowDir === 'both') line.setAttribute('marker-start', url);
  };
  const syncAllLineVisuals = () => linesOf().forEach(l => applyLineVisual(l, {
    arrowStyle: l.dataset.arrowStyle || defaultLineStyle.arrowStyle,
    arrowSize: l.dataset.arrowSize || defaultLineStyle.arrowSize,
    arrowDir: l.dataset.arrowDir || defaultLineStyle.arrowDir,
    width: l.dataset.lineWidth || defaultLineStyle.width,
    dash: l.dataset.lineDash || defaultLineStyle.dash,
  }));

  const addLine = (a, b, shape, quiet) => {
    const ns = nodesOf();
    const svg = svgOf();
    const line = document.createElementNS(svgNS, 'path');
    line.setAttribute('class', 'kg-graph-line');
    line.setAttribute('data-shape', shape || defaultLineShape);
    line.dataset.from = String(ns.indexOf(a));
    line.dataset.to = String(ns.indexOf(b));
    line.addEventListener('pointerdown', (e) => { e.stopPropagation(); selectLine(line); });
    line.addEventListener('click', (e) => {
      e.stopPropagation();
      selectLine(line);
    });
    svg.appendChild(line);
    applyLineVisual(line, defaultLineStyle);
    redrawLines();
    snapshot();
    recordGlobal();
    if (quiet) toastSuccess('已连一条分支，继续点其它块（Esc 或再点按钮结束）');
    else toastSuccess('已连线，可在「连线形状」里改直线/大括号/中括号/一对多等样式');
  };

  // 连线命中放宽：可见线只有 2px 宽，手指/鼠标稍偏一点就点不中。
  // 沿每条路径采样，点击落在任一段附近（触屏 14px / 鼠标 10px）即选中最近的那条线。
  const hitLineNear = (e) => {
    const st = stageOf();
    if (!st || typeof e.clientX !== 'number') return null;
    const r = st.getBoundingClientRect();
    const z = zoomLevel || 1;
    const px = (e.clientX - r.left) / z, py = (e.clientY - r.top) / z;
    const tol = e.pointerType === 'touch' ? 14 : 10;
    let best = null, bestD = tol;
    for (const line of linesOf()) {
      if (typeof line.getTotalLength !== 'function') continue;
      const total = line.getTotalLength();
      if (!total) continue;
      const steps = Math.max(8, Math.ceil(total / 6));
      for (let i = 0; i <= steps; i++) {
        try {
          const pt = line.getPointAtLength(total * i / steps);
          const d = Math.hypot(pt.x - px, pt.y - py);
          if (d < bestD) { bestD = d; best = line; }
        } catch (_) { }
      }
    }
    return best;
  };
  // 框选：在画布空白处按下拖动一个矩形，碰到的文字块全部选中（多选）。
  const startMarquee = (e) => {
    if (fanMode) { if (e.target === stageOf()) { fanHub = null; refreshFanHint(); } return; }
    if (linkMode || pointMode || e.button !== 0) return;
    if (e.target.closest('.kg-graph-node, .kg-graph-line, .kg-graph-marquee, .kg-graph-handle')) return;
    // 优先按距离选中附近连线，避免稍偏一点就触发框选并清空已选连线
    const near = hitLineNear(e);
    if (near) { e.preventDefault(); selectLine(near); return; }
    const stage = stageOf();
    if (!stage) return;
    const sr = stage.getBoundingClientRect();
    const z = zoomLevel || 1;
    const sx = (e.clientX - sr.left) / z, sy = (e.clientY - sr.top) / z;
    clearSelection();
    marquee = el('div', { class: 'kg-graph-marquee' });
    stage.appendChild(marquee);
    const paint = (x1, y1, x2, y2) => {
      const L = Math.min(x1, x2), T = Math.min(y1, y2);
      const W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
      marquee.style.left = L + 'px'; marquee.style.top = T + 'px';
      marquee.style.width = W + 'px'; marquee.style.height = H + 'px';
      const r = { L, T, R: L + W, B: T + H };
      // 只要矩形的任一边碰到节点（相交或包含）即选中
      nodesOf().forEach(n => {
        const nl = n.offsetLeft, nt = n.offsetTop;
        const nr = nl + n.offsetWidth, nb = nt + n.offsetHeight;
        const hit = !(nr < r.L || nl > r.R || nb < r.T || nt > r.B);
        n.classList.toggle('kg-graph-node-selected', hit);
        if (hit) selectedNodes.add(n); else selectedNodes.delete(n);
      });
      selectedNode = selectedNodes.size ? [...selectedNodes].at(-1) : null;
      if (selectedNode) syncNodeSizeInputs(selectedNode);
    };
    const move = (ev) => paint(sx, sy, (ev.clientX - sr.left) / z, (ev.clientY - sr.top) / z);
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      if (marquee) { marquee.remove(); marquee = null; }
      if (selectedNodes.size) { snapshot(); recordGlobal(); }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    e.preventDefault();
  };

  const bind = () => {
    upgradeLegacyLines();
    nodesOf().forEach(n => { renderNodeShape(n); bindNode(n); });
    linesOf().forEach(line => {
      line.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        if (pointMode) return;
        selectLine(line);
        if (e.button !== 0) return;
        // 在连线上直接按住拖出折点：落点就是按下的位置，随后继续拖动微调
        const p = pointStagePos(e);
        const hit = p && closestPointOnLine(line, p.x, p.y);
        if (!hit) return;
        const sx = e.clientX, sy = e.clientY;
        const move = (ev) => {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          insertPointAt(hit, e);
        };
        const up = () => {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', up);
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
      });
      line.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pointMode) selectLine(line);
      });
    });
    const stage = stageOf();
    if (stage) {
      stage.addEventListener('pointerdown', startMarquee);
      // 放置模式优先拦截：停在连线上任意位置点一下即在该处放折点，并可继续拖动
      stage.addEventListener('pointerdown', (e) => {
        if (!pointMode || !selectedLine) return;
        // 折点手柄要能被抓住拖动，放置模式不能被捕获阶段的选点逻辑抢走
        if (e.target && e.target.closest && e.target.closest('.kg-graph-handle')) return;
        const p = pointStagePos(e);
        const hit = p && closestPointOnLine(selectedLine, p.x, p.y);
        if (!hit || hit.d > (e.pointerType === 'touch' ? 24 : 18)) {
          toastError('请点在连线上想要放折点的位置');
          return;
        }
        e.preventDefault(); e.stopPropagation();
        exitPointMode();
        insertPointAt(hit, e);
      }, true);
      stage.addEventListener('pointermove', (e) => {
        if (!pointMode || !selectedLine) return;
        const p = pointStagePos(e);
        const hit = p && closestPointOnLine(selectedLine, p.x, p.y);
        if (hit && hit.d <= 24) showPointPreview(hit); else hidePointPreview();
      });
      stage.addEventListener('pointerleave', hidePointPreview);
    }
    requestAnimationFrame(redrawLines);
  };

  const btn = (label, fn, title) => el('button', { class: 'btn btn-sm btn-ghost', text: label, title: title || label, onClick: fn, style: { minHeight: '22px', padding: '2px 6px', fontSize: '12px', lineHeight: '1.2' } });
  const group = (legend, children) => el('fieldset', {
    style: { border: '1px solid var(--border)', borderRadius: '5px', padding: '2px 5px 4px', margin: '0 0 3px', display: 'flex', flexWrap: 'wrap', gap: '2px 4px', alignItems: 'center' },
  }, [el('legend', { text: legend, style: { fontSize: '11px', padding: '0 2px', color: 'var(--muted-foreground)', lineHeight: '1.2' } }), ...children]);
  // 工具组导航：所有组标题压成一行小按钮；各组独立展开/收起、可同时展开多个，
  // 展开状态存在 localStorage，下次打开关系图仍记住（默认全部收起，不占地方）
  const TOOL_OPEN_KEY = 'kg_graph_tool_open_v1';
  const readToolOpen = () => {
    try { const o = JSON.parse(localStorage.getItem(TOOL_OPEN_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; }
    catch (_) { return {}; }
  };
  const toolOpen = readToolOpen();
  const saveToolOpen = () => { try { localStorage.setItem(TOOL_OPEN_KEY, JSON.stringify(toolOpen)); } catch (_) {} };
  const toolNav = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 3px', alignItems: 'center', marginBottom: '3px', position: 'sticky', top: '0', zIndex: '4', background: 'var(--card, #fff)' } });
  const toolBodies = el('div', {});
  const collapsibleGroup = (legend, children) => {
    const key = legend.replace(/^[^\u4e00-\u9fa5A-Za-z]+/, '');
    const body = el('div', { style: { display: 'none', flexWrap: 'wrap', gap: '2px 4px', alignItems: 'center', width: '100%', padding: '2px 4px 3px', border: '1px solid var(--border)', borderRadius: '5px', marginBottom: '3px', boxSizing: 'border-box' } }, children);
    const toggle = el('button', {
      class: 'btn btn-sm btn-ghost kg-tool-chip', text: '▸ ' + legend,
      title: '展开 / 收起「' + legend + '」（可同时展开多个，状态会记住）',
      style: { minHeight: '20px', padding: '0 5px', fontSize: '11px', lineHeight: '1.2' },
      onClick: () => {
        const open = body.style.display === 'none';
        body.style.display = open ? 'flex' : 'none';
        toggle.textContent = (open ? '▾ ' : '▸ ') + legend;
        toggle.classList.toggle('active', open);
        toolOpen[key] = open;
        saveToolOpen();
      },
    });
    const holder = el('div', { style: { width: '100%' } }, [body]);
    holder._kgToggle = toggle;
    holder._kgBody = body;
    toolNav.appendChild(toggle);
    toolBodies.appendChild(holder);
    if (toolOpen[key]) toggle.click();
    return holder;
  };

  const btnLink = btn('连线', () => {
    linkMode = !linkMode; linkFrom = null;
    fanMode = ''; fanHub = null; refreshFanHint();
    clearSelection(); refreshLinkHint();
    if (linkMode) toastSuccess('依次点击两个文字块建立连线');
  }, '点起点再点终点建立连线');
  refreshLinkHint();

  // ---------- 形状库：把形状（内置/自定义）画到节点里 ----------
  // 节点结构：<div class="kg-graph-node" data-libshape="分类:形状id">
  //              <svg class="kg-node-shape">…</svg><span class="kg-graph-node-text">文字</span>
  //            </div>
  const renderNodeShape = (node) => {
    const old = node.querySelector(':scope > .kg-node-shape');
    if (old) old.remove();
    const fullId = node.dataset.libshape;
    if (!fullId) return;
    const shape = findShape(fullId);
    if (!shape) return;
    const holder = el('div');
    holder.innerHTML = shapeSvg(shape);
    const svg = holder.firstElementChild;
    if (svg) node.insertBefore(svg, node.firstChild);
  };
  const applyLibShape = (shape, targets) => {
    const list = targets && targets.length ? targets : (selectedNodes.size ? [...selectedNodes] : (selectedNode ? [selectedNode] : []));
    if (!list.length) return false;
    list.forEach(n => {
      n.dataset.libshape = shape.fullId;
      // 用库形状时去掉旧的 CSS 形状枚举，避免 border-radius/rotate 干扰
      n.removeAttribute('data-shape');
      renderNodeShape(n);
    });
    redrawLines();
    return true;
  };
  // 新建带指定形状的节点
  const addShapeNode = (shape) => {
    const st = stageOf();
    const node = el('div', { class: 'kg-graph-node', style: { left: '40px', top: (40 + nodesOf().length * 12) + 'px', minWidth: '120px', minHeight: '60px' } }, [
      el('span', { class: 'kg-graph-node-text', text: '双击改字' }),
    ]);
    node.dataset.libshape = shape.fullId;
    renderNodeShape(node);
    st.appendChild(node);
    bindNode(node);
    clearSelection();
    selectedNode = node;
    node.classList.add('kg-graph-node-selected');
    snapshot();
    recordGlobal();
    toastSuccess('已插入形状：' + shape.name);
  };

  // ---------- 节点操作 ----------
  const addNode = () => {
    const st = stageOf();
    const node = el('div', { class: 'kg-graph-node', style: { left: '40px', top: (40 + nodesOf().length * 12) + 'px', minWidth: '120px' } }, [
      el('span', { class: 'kg-graph-node-text', text: '新文字（双击修改）' }),
    ]);
    node.dataset.shape = defaultNodeShape || 'rect';
    st.appendChild(node);
    bindNode(node);
    snapshot();
    recordGlobal();
  };
  // 首次绑定在 renderNodeShape 定义之后执行，避免暂时性死区
  bind();

  const addPointBtn = btn('添加折点', () => {
    if (pointMode) { exitPointMode(); return; }
    if (!selectedLine) return toastError('请先点选一条连线，再在连线上自己选位置放折点');
    pointMode = true;
    addPointModeBtn();
    toastSuccess('点连线上你想要的位置即可放折点（可继续拖动，Esc 退出）');
  }, '点后在连线上自己选位置添加折点（也可直接在连线上按住拖出），Esc 退出');
  addPointModeBtn = () => {
    addPointBtn.textContent = pointMode ? '放折点中' : '添加折点';
    addPointBtn.classList.toggle('active', pointMode);
  };
  const onPointKeyDown = (e) => {
    if (e.key !== 'Escape') return;
    if (pointMode) { exitPointMode(); toastSuccess('已退出添加折点模式'); }
    if (fanMode) { fanMode = ''; fanHub = null; refreshFanHint(); toastSuccess('已结束连续连线'); }
  };
  document.addEventListener('keydown', onPointKeyDown);

  const fanOutEl = btn('⑂ 一对多', () => {
    const on = fanMode === 'out';
    linkMode = false; linkFrom = null; refreshLinkHint();
    fanMode = on ? '' : 'out'; fanHub = null;
    refreshFanHint();
    if (fanMode) toastSuccess('先点中心块，再依次点各个分支块（Esc 或再点按钮结束）');
  }, '先点一个中心块，再连续点多个分支块，一键画出一对多分叉/括号');
  const fanInEl = btn('⑃ 多对一', () => {
    const on = fanMode === 'in';
    linkMode = false; linkFrom = null; refreshLinkHint();
    fanMode = on ? '' : 'in'; fanHub = null;
    refreshFanHint();
    if (fanMode) toastSuccess('先点汇聚中心块，再依次点各个来源块（Esc 或再点按钮结束）');
  }, '先点汇聚中心块，再连续点多个来源块，一键画出多对一汇聚/括号');
  fanOutBtn = () => {
    fanOutEl.textContent = fanMode === 'out' ? (fanHub ? '选分支…' : '选中心…') : '⑂ 一对多';
    fanOutEl.classList.toggle('active', fanMode === 'out');
  };
  fanInBtn = () => {
    fanInEl.textContent = fanMode === 'in' ? (fanHub ? '选来源…' : '选中心…') : '⑃ 多对一';
    fanInEl.classList.toggle('active', fanMode === 'in');
  };
  refreshFanHint();

  const nodeBtns = [
    btnLink, fanOutEl, fanInEl,
    btn('+ 文字块', addNode, '新增一个文字块'),
    btn('删除块', async () => {
      if (!selectedNode) return toastError('请先选中一个文字块');
      const ok = await confirmBox({ title: '删除文字块', message: '确定删除选中的文字块吗？相连连线也会一并删除（可用「撤销」恢复）。', confirmText: '删除', danger: true, zIndex: CONFIRM_Z });
      if (!ok) return;
      const ns = nodesOf();
      const idx = ns.indexOf(selectedNode);
      // 删除指向该节点及后续的连线（索引重建）
      linesOf().forEach(l => {
        const from = parseInt(l.dataset.from, 10), to = parseInt(l.dataset.to, 10);
        if (from === idx || to === idx) l.remove();
        else {
          if (from > idx) l.dataset.from = String(from - 1);
          if (to > idx) l.dataset.to = String(to - 1);
        }
      });
      selectedNode.remove();
      selectedNode = null;
      redrawLines();
      snapshot();
      recordGlobal();
    }, '删除选中的文字块'),
    addPointBtn,
    btn('删除折点', () => {
      if (!selectedLine || selectedPtIndex < 0) return toastError('请先点选连线上的一个折点（点中后变蓝）');
      deletePoint(selectedPtIndex);
    }, '删除选中的折点（也可双击折点直接删除）'),
    btn('删除连线', async () => {
      if (!selectedLine) return toastError('请先点选一条连线');
      const ok = await confirmBox({ title: '删除连线', message: '确定删除选中的这条连线吗？（可用「撤销」恢复）', confirmText: '删除', danger: true, zIndex: CONFIRM_Z });
      if (!ok) return;
      selectedLine.remove(); selectedLine = null;
      snapshot();
      recordGlobal();
    }, '删除选中的连线'),
    btn('清空连线', async () => {
      const count = linesOf().length;
      if (!count) return toastError('当前没有连线');
      const ok = await confirmBox({ title: '清空连线', message: `确定删除全部 ${count} 条连线吗？删除后可用「撤销」恢复。`, confirmText: '清空', danger: true, zIndex: CONFIRM_Z });
      if (!ok) return;
      apply(() => linesOf().forEach(l => l.remove()));
    }, '删除所有连线，重新手动连接'),
    btn('撤销', undo),
    btn('重做', redo),
  ];

  const apply = (fn) => { snapshot(); try { fn(); recordGlobal(); } catch (e) { toastError('操作失败：' + (e && e.message || e)); } };

  // ---------- 连线形状：直线 / 圆角折线 / 曲线 ----------
  const lineShapeBtns = new Map();
  const setLineShape = (shape) => {
    defaultLineShape = shape;
    if (selectedLine) apply(() => {
      selectedLine.setAttribute('data-shape', shape);
      redrawLines();
      renderLineHandles();
    });
    syncLineShapeBtns();
  };
  LINE_SHAPES.forEach(([key, label]) => {
    const b = btn(label, () => setLineShape(key), '新连线默认形状；选中连线时点它可改该线形状' + (GRAPH_GROUP_SHAPES.has(key) ? '（同组一对多/多对一自动共享括号或分叉脊线）' : ''));
    lineShapeBtns.set(key, b);
  });
  syncLineShapeBtns = () => {
    const cur = (selectedLine && selectedLine.getAttribute('data-shape')) || defaultLineShape;
    lineShapeBtns.forEach((b, key) => b.classList.toggle('active', key === cur));
  };
  syncLineShapeBtns();
  // 常用形状行：从形状库点 ☆ 收藏的形状固定显示在这里，点一下即插入或套用选中块，可拖动排序
  const favRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '3px', alignItems: 'center', width: '100%' } });
  let suppressFavClick = false;
  const rebuildFavRow = () => {
    favRow.innerHTML = '';
    favRow.appendChild(el('span', { text: '常用形状：', style: { fontSize: '11px', color: 'var(--muted-foreground)' } }));
    getFavorites().forEach((s, idx) => {
      const b = el('button', {
        class: 'btn btn-sm btn-ghost kg-fav-shape', draggable: 'true',
        title: s.name + '（点插入／套用选中块；拖动排序；形状库点 ☆ 可移出）',
        style: { display: 'inline-flex', alignItems: 'center', gap: '2px', padding: '1px 4px', minHeight: '22px', fontSize: '11px', cursor: 'grab' },
      });
      const holder = el('span', { style: { width: '18px', height: '12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' } });
      holder.innerHTML = shapeSvg(s).replace('class="kg-node-shape"', 'class="kg-node-shape" style="position:static;width:18px;height:12px"');
      b.append(holder, el('span', { text: s.name, style: { maxWidth: '32px', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }));
      b.addEventListener('click', () => {
        if (suppressFavClick) { suppressFavClick = false; return; }
        if (selectedNodes.size || selectedNode) applyLibShape(s);
        else addShapeNode(s);
      });
      b.addEventListener('dragstart', (e) => {
        try { e.dataTransfer.setData('text/kg-fav-idx', String(idx)); e.dataTransfer.effectAllowed = 'move'; } catch (_) { }
      });
      b.addEventListener('dragover', (e) => e.preventDefault());
      b.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = parseInt((e.dataTransfer && e.dataTransfer.getData('text/kg-fav-idx')), 10);
        if (!Number.isFinite(from) || from === idx) return;
        moveFavorite(from, idx);
        suppressFavClick = true;
        rebuildFavRow();
      });
      favRow.appendChild(b);
    });
    const more = btn('＋ 从形状库选常用', () => {
      shapeLibBody.style.display = 'block';
      libToggleBtn.textContent = '▾ 形状库（分类 / 常用☆ / 拖动排序 / 自定义）';
      rebuildGrid();
      toastSuccess('点形状左上角 ☆ 即可加入 / 移出常用');
    }, '展开形状库，点形状上的 ☆ 收藏常用形状');
    more.style.fontSize = '11px';
    favRow.appendChild(more);
  };
  // 连线 / 箭头设置：选中连线只改该线；未选中则应用到全部连线并设为新连线默认
  const lineStyleSelect = (options, title) => {
    const s = el('select', { title, style: { fontSize: '11px', padding: '1px 2px', border: '1px solid var(--border)', borderRadius: '4px', minHeight: '20px', maxWidth: '76px' } });
    options.forEach(([v, t]) => s.appendChild(el('option', { value: v, text: t })));
    return s;
  };
  const lsArrow = lineStyleSelect(ARROW_STYLES, '箭头样式');
  const lsSize = lineStyleSelect(ARROW_SIZES, '箭头大小');
  const lsDir = lineStyleSelect(ARROW_DIRS, '箭头指向');
  const lsWidth = lineStyleSelect(LINE_WIDTHS, '线条粗细');
  const lsDash = lineStyleSelect(LINE_DASHES, '线条虚实');
  const lsLabel = (t) => el('span', { text: t, style: { fontSize: '11px' } });
  const syncLineStyleControls = () => {
    const src = selectedLine ? {
      arrowStyle: selectedLine.dataset.arrowStyle || defaultLineStyle.arrowStyle,
      arrowSize: selectedLine.dataset.arrowSize || defaultLineStyle.arrowSize,
      arrowDir: selectedLine.dataset.arrowDir || defaultLineStyle.arrowDir,
      width: selectedLine.dataset.lineWidth || defaultLineStyle.width,
      dash: selectedLine.dataset.lineDash || defaultLineStyle.dash,
    } : defaultLineStyle;
    lsArrow.value = src.arrowStyle; lsSize.value = src.arrowSize; lsDir.value = src.arrowDir;
    lsWidth.value = src.width; lsDash.value = src.dash;
  };
  const applyLineStyle = () => {
    const cfg = { arrowStyle: lsArrow.value, arrowSize: lsSize.value, arrowDir: lsDir.value, width: lsWidth.value, dash: lsDash.value };
    if (selectedLine) apply(() => { applyLineVisual(selectedLine, cfg); renderLineHandles(); });
    else { Object.assign(defaultLineStyle, cfg); apply(() => linesOf().forEach(l => applyLineVisual(l, cfg))); }
    syncLineStyleControls();
  };
  [lsArrow, lsSize, lsDir, lsWidth, lsDash].forEach(s => s.addEventListener('change', applyLineStyle));
  syncLineStyleControls();
  const lineStyleBody = el('div', {
    style: { display: toolOpen['连线设置'] ? 'flex' : 'none', flexWrap: 'wrap', gap: '2px 5px', alignItems: 'center', width: '100%', padding: '3px 4px', border: '1px dashed var(--border)', borderRadius: '5px', marginBottom: '3px', boxSizing: 'border-box' },
  }, [
    el('span', { text: '选中连线只改该线；未选中则改全部并作默认', style: { fontSize: '10px', width: '100%', color: 'var(--muted-foreground)' } }),
    lsLabel('箭头：'), lsArrow, lsLabel('大小：'), lsSize, lsLabel('指向：'), lsDir,
    lsLabel('粗细：'), lsWidth, lsLabel('虚实：'), lsDash,
  ]);
  const lineStyleToggle = btn('⚙ 连线设置', () => {
    const open = lineStyleBody.style.display === 'none';
    lineStyleBody.style.display = open ? 'flex' : 'none';
    lineStyleToggle.classList.toggle('active', open);
    toolOpen['连线设置'] = open; saveToolOpen();
    if (open) syncLineStyleControls();
  }, '设置箭头样式 / 大小 / 指向与线条粗细 / 虚实');
  lineStyleToggle.classList.toggle('active', toolOpen['连线设置'] === true);
  const lineShapeRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 4px', alignItems: 'center', width: '100%' } }, [
    el('span', { text: '连线形状：', style: { fontSize: '11px', color: 'var(--muted-foreground)' } }),
    ...lineShapeBtns.values(), lineStyleToggle, lineStyleBody, favRow,
  ]);

  // ---------- 颜色面板：共用一个色盘，选中哪个目标就显示/改哪个目标的颜色 ----------
  const colorKeys = [
    ['bg', '背景', 'kg-graph-bg', '#ffffff'],
    ['nodeBg', '框底色', 'kg-node-bg', '#ffffff'],
    ['border', '框线', 'kg-node-border', '#c0392b'],
    ['color', '文字', 'kg-node-color', '#222222'],
    ['line', '连线', 'kg-line-color', '#c0392b'],
    ['arrow', '箭头', 'kg-arrow-color', '#c0392b'],
  ];
  const metaOf = (k) => colorKeys.find(x => x[0] === k) || colorKeys[0];
  const readVar = (name, fallback) => {
    const v = work.style.getPropertyValue('--' + name);
    return v && v.trim() ? v.trim() : fallback;
  };
  let activeColorKey = 'bg';
  const targetBtns = new Map();
  const pickerHost = el('div', { style: { width: '100%' } });
  const renderPicker = () => {
    const [, , cssVar, def] = metaOf(activeColorKey);
    pickerHost.innerHTML = '';
    pickerHost.appendChild(renderColorPicker({
      current: readVar(cssVar, def),
      allowTransparent: true,
      onChange: (color) => {
        apply(() => work.style.setProperty('--' + cssVar, color));
        syncTargetBtns();
      },
    }));
  };
  const dotBg = (color) => color === 'transparent' || color === 'none'
    ? 'linear-gradient(45deg, #fff 25%, #e6e6e6 25%, #e6e6e6 50%, #fff 50%, #fff 75%, #e6e6e6 75%)'
    : color;
  const syncTargetBtns = () => {
    targetBtns.forEach((b, key) => {
      const [, , cssVar, def] = metaOf(key);
      const dot = b.querySelector('.kg-graph-color-dot');
      if (dot) dot.style.background = dotBg(readVar(cssVar, def));
      b.classList.toggle('active', key === activeColorKey);
    });
  };
  const targetRow = el('div', { style: { display: 'flex', gap: '2px', flexWrap: 'wrap', marginBottom: '2px', width: '100%' } });
  colorKeys.forEach(([key, label, cssVar, def]) => {
    const dot = el('span', { class: 'kg-graph-color-dot', style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '2px', border: '1px solid rgba(0,0,0,.2)', background: dotBg(readVar(cssVar, def)) } });
    const b = el('button', {
      class: 'btn btn-sm btn-ghost', style: { display: 'flex', alignItems: 'center', gap: '3px', padding: '1px 5px', minHeight: '22px', fontSize: '12px', lineHeight: '1.2' },
      onClick: () => { activeColorKey = key; syncTargetBtns(); renderPicker(); },
    }, [dot, el('span', { text: label })]);
    targetBtns.set(key, b);
    targetRow.appendChild(b);
  });
  syncTargetBtns();
  renderPicker();
  const colorGroup = collapsibleGroup('🎨 颜色', [targetRow, pickerHost]);

  // ---------- 尺寸面板：画布与选中文字块均可调大小 ----------
  const stageEl = () => work.querySelector('.kg-graph-stage');
  const sizeInput = (val, min) => el('input', { type: 'number', min: String(min), max: '3000', step: '10', value: String(val), style: { width: '46px', padding: '2px 1px', border: '1px solid var(--border)', borderRadius: '5px', fontSize: '12px', minHeight: '22px', boxSizing: 'border-box' } });
  const parseSize = (v, fallback, min) => Math.max(min, parseInt(v, 10) || fallback);
  const curStage = stageEl();
  const gwInput = sizeInput(curStage ? (parseInt(curStage.style.width, 10) || G_W) : G_W, 400);
  const ghInput = sizeInput(curStage ? (parseInt(curStage.style.height, 10) || G_H) : G_H, 240);
  const nwInput = sizeInput(120, 40);
  const nhInput = sizeInput(30, 22);
  syncNodeSizeInputs = (node) => {
    if (!node) return;
    nwInput.value = String(Math.round(node.offsetWidth || 120));
    nhInput.value = String(Math.round(node.offsetHeight || 30));
  };
  const nwLabel = el('span', { text: '选中块宽/高：', style: { fontSize: '12px', marginLeft: '4px' } });
  const applyStageSize = () => apply(() => {
    const w = parseSize(gwInput.value, G_W, 400), h = parseSize(ghInput.value, G_H, 240);
    const s = stageEl(); if (!s) return;
    s.style.width = w + 'px'; s.style.height = h + 'px';
    const svg = svgOf();
    if (svg) { svg.setAttribute('width', String(w)); svg.setAttribute('height', String(h)); svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h); }
    redrawLines();
    fitEditorZoom(true);
  });
  const applyNodeSize = () => apply(() => {
    if (!selectedNode) return toastError('请先选中一个文字块');
    const w = parseSize(nwInput.value, 120, 40), h = parseSize(nhInput.value, 30, 22);
    selectedNode.style.width = w + 'px';
    selectedNode.style.minWidth = w + 'px';
    selectedNode.style.height = h + 'px';
    redrawLines();
  });
  // 一键放大/缩小选中块（也可用右下角把手拖拽缩放）
  const scaleSelectedNode = (factor) => apply(() => {
    const targets = selectedNodes.size ? [...selectedNodes] : (selectedNode ? [selectedNode] : []);
    if (!targets.length) return toastError('请先选中一个文字块');
    targets.forEach(n => {
      const w = Math.max(40, Math.min(3000, Math.round((n.offsetWidth || 120) * factor)));
      const h = Math.max(22, Math.min(3000, Math.round((n.offsetHeight || 30) * factor)));
      n.style.width = w + 'px'; n.style.minWidth = w + 'px'; n.style.height = h + 'px';
    });
    syncNodeSizeInputs(selectedNode);
    redrawLines();
  });
  // 文字块按内容换行适应：长文字在最大宽度内换行，绝不横向撑成一整行压住别的块
  const FIT_MAX_W = 210;
  const wrapFitNode = (n, fixedW) => {
    n.style.width = ''; n.style.minWidth = ''; n.style.height = '';
    const natural = Math.ceil(n.offsetWidth);
    const w = fixedW || Math.max(40, Math.min(natural + 14, FIT_MAX_W));
    n.style.width = w + 'px'; n.style.minWidth = w + 'px';
    n.style.height = '';
    const h = Math.max(22, Math.ceil(n.offsetHeight) + 4);
    n.style.height = h + 'px';
    return { w, h };
  };
  // 统一所选块尺寸：按换行后的内容取共同宽高
  const unifySelectedSize = () => {
    const targets = shapeTargets();
    if (!targets.length) return toastError('请先选中文字块');
    apply(() => {
      const sizes = targets.map(n => wrapFitNode(n));
      const W = Math.max(80, Math.min(FIT_MAX_W, Math.max(...sizes.map(s => s.w))));
      const H = Math.max(30, Math.max(...targets.map(n => {
        n.style.width = W + 'px'; n.style.minWidth = W + 'px'; n.style.height = '';
        return Math.ceil(n.offsetHeight) + 4;
      })));
      targets.forEach(n => { n.style.width = W + 'px'; n.style.minWidth = W + 'px'; n.style.height = H + 'px'; });
      syncNodeSizeInputs(selectedNode || targets[0]);
      redrawLines();
    });
    toastSuccess('已统一所选块尺寸');
  };
  // 自动排布：保留大致相对位置，把选中块彼此及与未选中块之间的重叠推开
  const arrangeSelected = (gap = 10) => {
    const targets = shapeTargets();
    if (!targets.length) return false;
    const boxes = nodesOf().map(n => ({
      n, sel: targets.includes(n),
      x: parseFloat(n.style.left) || 0, y: parseFloat(n.style.top) || 0,
      w: n.offsetWidth || parseFloat(n.style.width) || 120,
      h: n.offsetHeight || parseFloat(n.style.height) || 30,
    }));
    for (let pass = 0; pass < 60; pass++) {
      let moved = false;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          if (!a.sel && !b.sel) continue;
          const ox = Math.min(a.x + a.w + gap, b.x + b.w + gap) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h + gap, b.y + b.h + gap) - Math.max(a.y, b.y);
          if (ox <= 0 || oy <= 0) continue;
          moved = true;
          if (oy <= ox) {
            const dir = (a.y <= b.y) ? 1 : -1;
            const dy = Math.ceil(oy / 2) + 1;
            if (a.sel && b.sel) { a.y -= dir * dy; b.y += dir * dy; }
            else if (a.sel) a.y -= dir * (dy * 2);
            else b.y += dir * (dy * 2);
          } else {
            const dir = (a.x <= b.x) ? 1 : -1;
            const dx = Math.ceil(ox / 2) + 1;
            if (a.sel && b.sel) { a.x -= dir * dx; b.x += dir * dx; }
            else if (a.sel) a.x -= dir * (dx * 2);
            else b.x += dir * (dx * 2);
          }
        }
      }
      boxes.forEach(b => { if (b.sel) { b.x = Math.max(8, Math.round(b.x)); b.y = Math.max(8, Math.round(b.y)); } });
      if (!moved) break;
    }
    boxes.forEach(b => { if (b.sel) { b.n.style.left = b.x + 'px'; b.n.style.top = b.y + 'px'; } });
    redrawLines();
    return true;
  };
  const autoArrangeSelected = () => {
    if (!shapeTargets().length) return toastError('请先选中文字块');
    apply(() => arrangeSelected());
    toastSuccess('已自动排布，错开重叠');
  };
  // 适配画布（不含历史压栈，供「适应内容」组合调用）
  const fitStageAll = () => {
    const nodes = nodesOf();
    if (!nodes.length) return false;
    const PAD = 12;
    let maxX = 0, maxY = 0;
    nodes.forEach(n => {
      const box = nodeBoxOf(n);
      if (box.x > maxX) maxX = box.x;
      if (box.y > maxY) maxY = box.y;
    });
    // 折点/连线超出文字块时也要包住
    const b = graphContentBounds(stageEl());
    if (b) { maxX = Math.max(maxX, b.right); maxY = Math.max(maxY, b.bottom); }
    const w = Math.max(200, Math.ceil(maxX + PAD));
    const h = Math.max(140, Math.ceil(maxY + PAD));
    const s = stageEl();
    if (s) { s.style.width = w + 'px'; s.style.height = h + 'px'; }
    const svg = svgOf();
    if (svg) { svg.setAttribute('width', String(w)); svg.setAttribute('height', String(h)); svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h); }
    gwInput.value = String(w);
    ghInput.value = String(h);
    redrawLines();
    fitEditorZoom(true);
    return true;
  };
  // 一键适应内容：按所有文字块的包围盒自动定画布宽高，画布刚好包住全部块（留一点边距）
  const fitStageToContent = () => {
    if (!nodesOf().length) return toastError('画布里还没有文字块');
    apply(fitStageAll);
    toastSuccess('画布已适应内容');
  };
  // 对应内容适应：每个选中块各自按自己的文字换行收紧/撑开，不横向拉成一整行
  const fitContentSelected = () => {
    const targets = shapeTargets();
    if (!targets.length) return toastError('请先选中文字块');
    apply(() => {
      targets.forEach(n => wrapFitNode(n));
      syncNodeSizeInputs(selectedNode || targets[0]);
      redrawLines();
    });
    toastSuccess('已按各自内容换行适应');
  };
  // 只统一宽 / 只统一高（保持另一维不变）
  const unifyOneDim = (dim) => {
    const targets = shapeTargets();
    if (!targets.length) return toastError('请先选中文字块');
    apply(() => {
      if (dim === 'w') {
        const W = Math.max(40, Math.max(...targets.map(n => Math.round(n.offsetWidth || parseFloat(n.style.width) || 120))));
        targets.forEach(n => { n.style.width = W + 'px'; n.style.minWidth = W + 'px'; });
      } else {
        const H = Math.max(22, Math.max(...targets.map(n => Math.round(n.offsetHeight || parseFloat(n.style.height) || 30))));
        targets.forEach(n => { n.style.height = H + 'px'; });
      }
      syncNodeSizeInputs(selectedNode || targets[0]);
      redrawLines();
    });
    toastSuccess(dim === 'w' ? '已统一宽度' : '已统一高度');
  };
  // 统一对齐：多选按所选块包围盒对齐；单选按画布边界对齐
  const alignSelected = (mode, label) => {
    const targets = shapeTargets();
    if (!targets.length) return toastError('请先选中文字块');
    apply(() => {
      const boxes = targets.map(n => ({
        n, x: parseFloat(n.style.left) || 0, y: parseFloat(n.style.top) || 0,
        w: n.offsetWidth || parseFloat(n.style.width) || 120,
        h: n.offsetHeight || parseFloat(n.style.height) || 30,
      }));
      let minX, maxR, minY, maxB;
      if (boxes.length === 1) {
        const st = stageEl();
        minX = 8; maxR = (st ? (parseFloat(st.style.width) || st.offsetWidth) : 400) - 8;
        minY = 8; maxB = (st ? (parseFloat(st.style.height) || st.offsetHeight) : 240) - 8;
      } else {
        minX = Math.min(...boxes.map(b => b.x));
        maxR = Math.max(...boxes.map(b => b.x + b.w));
        minY = Math.min(...boxes.map(b => b.y));
        maxB = Math.max(...boxes.map(b => b.y + b.h));
      }
      boxes.forEach(b => {
        let x = b.x, y = b.y;
        if (mode === 'left') x = minX;
        else if (mode === 'hcenter') x = (minX + maxR - b.w) / 2;
        else if (mode === 'right') x = maxR - b.w;
        else if (mode === 'top') y = minY;
        else if (mode === 'vcenter') y = (minY + maxB - b.h) / 2;
        else if (mode === 'bottom') y = maxB - b.h;
        b.n.style.left = Math.max(0, Math.round(x)) + 'px';
        b.n.style.top = Math.max(0, Math.round(y)) + 'px';
      });
      redrawLines();
    });
    toastSuccess('已' + label);
  };
  // 排成一排 / 一排：按原有大致顺序等距排列，间距 10px
  const lineUpSelected = (dir) => {
    const targets = shapeTargets();
    if (!targets.length) return toastError('请先选中文字块');
    apply(() => {
      const GAP = 10;
      const boxes = targets.map(n => ({
        n, x: parseFloat(n.style.left) || 0, y: parseFloat(n.style.top) || 0,
        w: n.offsetWidth || parseFloat(n.style.width) || 120,
        h: n.offsetHeight || parseFloat(n.style.height) || 30,
      }));
      const minX = Math.min(...boxes.map(b => b.x)), minY = Math.min(...boxes.map(b => b.y));
      if (dir === 'row') {
        boxes.sort((a, b) => (a.y - b.y) || (a.x - b.x));
        let x = minX;
        boxes.forEach(b => { b.n.style.left = Math.round(x) + 'px'; b.n.style.top = Math.round(minY) + 'px'; x += b.w + GAP; });
      } else {
        boxes.sort((a, b) => (a.x - b.x) || (a.y - b.y));
        let y = minY;
        boxes.forEach(b => { b.n.style.left = Math.round(minX) + 'px'; b.n.style.top = Math.round(y) + 'px'; y += b.h + GAP; });
      }
      redrawLines();
    });
    toastSuccess(dir === 'row' ? '已排成一排' : '已排成一列');
  };
  // 一键智能适应：单选按文字换行收紧；多选一次完成换行适应 + 统一尺寸 + 自动排布 + 画布适应
  const smartFitSelected = () => {
    const targets = shapeTargets();
    if (!targets.length) { toastError('请先选中一个文字块'); return; }
    apply(() => {
      if (targets.length === 1) {
        wrapFitNode(targets[0]);
      } else {
        const sizes = targets.map(n => wrapFitNode(n));
        const W = Math.max(80, Math.min(FIT_MAX_W, Math.max(...sizes.map(s => s.w))));
        const H = Math.max(30, Math.max(...targets.map(n => {
          n.style.width = W + 'px'; n.style.minWidth = W + 'px'; n.style.height = '';
          return Math.ceil(n.offsetHeight) + 4;
        })));
        targets.forEach(n => { n.style.width = W + 'px'; n.style.minWidth = W + 'px'; n.style.height = H + 'px'; });
        arrangeSelected();
        fitStageAll();
      }
      syncNodeSizeInputs(selectedNode || targets[0]);
      redrawLines();
    });
    toastSuccess(targets.length > 1 ? '已换行适应、统一尺寸、自动排布并适应画布' : '已按文字换行适应块大小');
  };
  let layoutMenuBtn = null;
  let toggleLayoutGroup = () => {};
  const sizeGroup = collapsibleGroup('📐 尺寸', [
    el('span', { text: '画布宽/高：', style: { fontSize: '12px' } }), gwInput, ghInput,
    btn('应用画布', applyStageSize, '调整画布（白色背景框）大小'),
    btn('适应内容', fitStageToContent, '按所有文字块的位置和大小，自动把画布调整到刚好包住全部内容'),
    nwLabel, nwInput, nhInput,
    btn('应用块', applyNodeSize, '调整选中文字块的大小'),
    layoutMenuBtn = btn('适应内容▾', () => toggleLayoutGroup(), '展开 / 收起「适应 / 排布」选项：按内容适应、统一尺寸/宽/高、居左中右上下、排成一排/一列'),
    btn('块－', () => scaleSelectedNode(1 / 1.2), '缩小选中文字块'),
    btn('块＋', () => scaleSelectedNode(1.2), '放大选中文字块'),
  ]);
  // 适应内容的可选方式：尺寸 / 对齐 / 排列，全部内联展开、不悬浮
  const layoutRow = (label, children) => el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 4px', alignItems: 'center', width: '100%' } }, [
    el('span', { text: label, style: { fontSize: '11px', color: 'var(--muted-foreground)' } }), ...children,
  ]);
  const layoutGroup = collapsibleGroup('⬚ 适应 / 排布', [
    layoutRow('尺寸：', [
      btn('对应内容适应', fitContentSelected, '每个选中块各自按文字换行适应'),
      btn('统一尺寸', unifySelectedSize, '统一所选块的宽与高（按内容换行后的最大值）'),
      btn('统一宽', () => unifyOneDim('w'), '只统一所选块的宽度'),
      btn('统一高', () => unifyOneDim('h'), '只统一所选块的高度'),
      btn('一键智能适应', smartFitSelected, '多选一次完成换行适应＋统一尺寸＋自动排布＋画布适应'),
    ]),
    layoutRow('对齐：', [
      btn('居左', () => alignSelected('left', '居左对齐'), '所选块统一靠左'),
      btn('水平居中', () => alignSelected('hcenter', '水平居中'), '所选块统一水平居中'),
      btn('居右', () => alignSelected('right', '居右对齐'), '所选块统一靠右'),
      btn('居上', () => alignSelected('top', '居上对齐'), '所选块统一靠上'),
      btn('垂直居中', () => alignSelected('vcenter', '垂直居中'), '所选块统一垂直居中'),
      btn('居下', () => alignSelected('bottom', '居下对齐'), '所选块统一靠下'),
    ]),
    layoutRow('排列：', [
      btn('排成一排', () => lineUpSelected('row'), '按原顺序横向等距排成一行'),
      btn('排成一列', () => lineUpSelected('col'), '按原顺序纵向等距排成一列'),
      btn('自动排布', autoArrangeSelected, '保持大致相对位置，自动错开选中块的重叠'),
      btn('画布适应', fitStageToContent, '画布刚好包住全部内容'),
    ]),
  ]);
  // 「适应内容▾」与「⬚ 适应 / 排布」组标题双向同步：点任意一处都能展开/收起
  const syncLayoutMenu = () => {
    const chip = layoutGroup._kgToggle;
    const open = !!(chip && chip.classList.contains('active'));
    if (layoutMenuBtn) {
      layoutMenuBtn.textContent = (open ? '适应内容▴' : '适应内容▾');
      layoutMenuBtn.classList.toggle('active', open);
    }
  };
  toggleLayoutGroup = () => {
    const chip = layoutGroup._kgToggle;
    if (!chip) return;
    const willOpen = !chip.classList.contains('active');
    chip.click(); // 走 collapsibleGroup 的统一展收与记忆逻辑
    syncLayoutMenu();
    if (willOpen) {
      try { chip.scrollIntoView && chip.scrollIntoView({ block: 'nearest' }); } catch (_) { }
    }
  };
  layoutGroup._kgToggle.addEventListener('click', syncLayoutMenu);
  syncLayoutMenu();

  // ---------- 画布选项（参照绘图工具：网格 / 箭头 / 连接点 / 参考线 / 背景 / 缩放 / 形状） ----------
  const getCfg = (k, def) => work.dataset[k] === undefined ? def : work.dataset[k];
  const setCfg = (k, v) => apply(() => { work.dataset[k] = String(v); refreshCanvas(); });
  const toggleBtn = (label, key, defOn, title) => {
    const b = btn(label, () => setCfg(key, getCfg(key, defOn) === '1' ? '0' : '1'), title || label);
    const sync = () => b.classList.toggle('active', getCfg(key, defOn) === '1');
    return { b, sync };
  };
  const gridToggle = toggleBtn('网格', 'grid', '0', '显示/隐藏画布网格');
  const arrowToggle = toggleBtn('连接箭头', 'arrows', '1', '连线末端显示/隐藏箭头');
  const pointToggle = toggleBtn('连接点', 'points', '1', '文字块四边显示连接点');
  const guideToggle = toggleBtn('参考线', 'guides', '1', '拖动时显示对齐辅助线');
  const bgToggle = toggleBtn('画布底色', 'showbg', '1', '显示/隐藏画布底色');
  const gridSizeInput = sizeInput(parseInt(getCfg('gridSize', '20'), 10) || 20, 6);
  gridSizeInput.style.width = '46px';
  const applyGridSize = () => apply(() => {
    const v = parseSize(gridSizeInput.value, 20, 6);
    work.dataset.gridSize = String(v);
    refreshCanvas();
  });
  const zoomLabel = el('span', { text: '缩放 100%', style: { fontSize: '12px', minWidth: '64px', textAlign: 'center' } });
  const setZoom = (z) => {
    zoomLevel = Math.max(0.4, Math.min(2.5, Math.round(z * 100) / 100));
    zoomLabel.textContent = '缩放 ' + Math.round(zoomLevel * 100) + '%';
    const st = stageOf();
    if (st) {
      st.style.removeProperty('transform');
      st.style.setProperty('--kg-fit-zoom', String(zoomLevel));
    }
    redrawLines();
  };
  // 直接完整展示：按容器可用宽度等比缩放，画布不再出现需要拉动的滚动条（只写 CSS 变量，不写回正文）
  const fitEditorZoom = (force = false) => {
    const st = stageOf();
    if (!st) return;
    const w = parseFloat(st.style.width) || st.offsetWidth;
    const host = work.parentElement || document.body;
    const hs = getComputedStyle(host);
    const pad = (parseFloat(hs.paddingLeft) || 0) + (parseFloat(hs.paddingRight) || 0);
    const avail = Math.max(120, (host.clientWidth || window.innerWidth) - pad - 4);
    const fit = Math.max(0.4, Math.min(1, Math.round((avail / w) * 100) / 100));
    if (force || zoomLevel <= 1.01) setZoom(fit);
  };
  const onEditorResize = () => fitEditorZoom(true);
  window.addEventListener('resize', onEditorResize);
  // 滚轮缩放（鼠标滑动）+ 双指捏合缩放（平板）：复用 setZoom，中心缩放与现有拖动/框选的 /z 换算一致
  const bindZoomGestures = () => {
    const st = stageOf();
    if (!st) return;
    // 重复打开时先解绑旧手势，避免叠加
    if (st._kgWheel) { st.removeEventListener('wheel', st._kgWheel); st.removeEventListener('touchstart', st._kgTouchStart, true); st.removeEventListener('touchmove', st._kgTouchMove, true); st.removeEventListener('touchend', st._kgTouchEnd, true); }
    const wheel = (e) => {
      if (!work.classList.contains('kg-graph-editing')) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom(zoomLevel + step);
    };
    let pinchBase = null, pinchZoom0 = 1;
    const dist = (t) => {
      const a = t[0], b = t[1];
      return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    };
    const touchStart = (e) => {
      if (!work.classList.contains('kg-graph-editing')) return;
      if (e.touches.length === 2) { pinchBase = dist(e.touches); pinchZoom0 = zoomLevel; }
    };
    const touchMove = (e) => {
      if (!work.classList.contains('kg-graph-editing')) return;
      if (e.touches.length === 2 && pinchBase) {
        e.preventDefault();
        setZoom(pinchZoom0 * (dist(e.touches) / pinchBase));
      }
    };
    const touchEnd = (e) => { if (e.touches.length < 2) pinchBase = null; };
    st._kgWheel = wheel; st._kgTouchStart = touchStart; st._kgTouchMove = touchMove; st._kgTouchEnd = touchEnd;
    st.addEventListener('wheel', wheel, { passive: false });
    st.addEventListener('touchstart', touchStart, true);
    st.addEventListener('touchmove', touchMove, { passive: false, capture: true });
    st.addEventListener('touchend', touchEnd, true);
  };
  bindZoomGestures();

  const zoomGroup = collapsibleGroup('🔍 缩放', [
    btn('－', () => setZoom(zoomLevel - 0.1), '缩小'), zoomLabel, btn('＋', () => setZoom(zoomLevel + 0.1), '放大'),
    btn('适应', () => fitEditorZoom(true), '等比缩放到刚好完整展示整张关系图'),
  ]);
  const canvasGroup = collapsibleGroup('🗺 画布选项', [
    gridToggle.b, arrowToggle.b, pointToggle.b, guideToggle.b, bgToggle.b,
    el('span', { text: '网格间距：', style: { fontSize: '12px', marginLeft: '2px' } }), gridSizeInput,
    btn('应用网格', applyGridSize, '设置网格间距（像素）'),
  ]);

  // 节点形状：对选中块生效，未选中则设默认形状（新增块用）
  let defaultNodeShape = 'rect';
  const shapeBtns = new Map();
  const setNodeShape = (shape) => {
    defaultNodeShape = shape;
    if (selectedNode) apply(() => { selectedNode.dataset.shape = shape; });
    syncShapeBtns();
  };
  NODE_SHAPES.forEach(([key, label]) => {
    const b = btn(label, () => setNodeShape(key), '选中块时改其形状；未选中则设新增块默认形状');
    shapeBtns.set(key, b);
  });
  const syncShapeBtns = () => {
    const cur = selectedNode ? (selectedNode.dataset.libshape ? '' : (selectedNode.dataset.shape || '')) : (defaultNodeShape || 'rect');
    shapeBtns.forEach((b, key) => b.classList.toggle('active', key === cur));
  };
  syncShapeBtns();

  // 形状增强：草图 / 阴影 / 排列层级 / 复制粘贴样式（参照绘图工具）
  const shapeTargets = () => (selectedNodes.size ? [...selectedNodes] : (selectedNode ? [selectedNode] : []));
  const needNode = () => { if (!shapeTargets().length) { toastError('请先选中一个文字块'); return false; } return true; };
  const toggleNodeFlag = (key) => apply(() => {
    shapeTargets().forEach(n => {
      const on = n.dataset[key] === '1';
      if (on) n.removeAttribute('data-' + key); else n.dataset[key] = '1';
    });
  });
  const sketchBtn = btn('草图', () => { if (needNode()) toggleNodeFlag('sketch'); }, '虚线手绘风边框，可再点取消');
  const shadowBtn = btn('阴影', () => { if (needNode()) toggleNodeFlag('shadow'); }, '给选中块加阴影，可再点取消');
  // 恢复文字块：把套用过的形状/库 SVG 还原成普通文字块（并清除形状样式变量）
  const restoreTextBlock = () => {
    if (!needNode()) return;
    apply(() => shapeTargets().forEach(n => {
      n.removeAttribute('data-libshape');
      n.removeAttribute('data-shape');
      const svg = n.querySelector(':scope > .kg-node-shape');
      if (svg) svg.remove();
      ['--kg-node-fill', '--kg-node-fill2', '--kg-node-stroke', '--kg-shape-opacity', '--kg-shape-dash', 'background-color', 'border-color'].forEach(p => n.style.removeProperty(p));
    }));
    syncShapeBtns();
    redrawLines();
    toastSuccess('已恢复为普通文字块');
  };
  const zIndexOf = (n) => parseInt(n.style.zIndex, 10) || 0;
  const arrange = (mode) => apply(() => {
    const st = stageOf();
    const nodes = nodesOf();
    const maxZ = Math.max(0, ...nodes.map(zIndexOf));
    const minZ = Math.min(0, ...nodes.map(zIndexOf));
    shapeTargets().forEach(n => {
      const cur = zIndexOf(n);
      const others = nodes.filter(x => x !== n).map(zIndexOf);
      if (mode === 'front') n.style.zIndex = String(Math.max(maxZ, ...others) + 1);
      else if (mode === 'back') n.style.zIndex = String(Math.min(minZ, ...others) - 1);
      else if (mode === 'up') n.style.zIndex = String(cur + 1);
      else if (mode === 'down') n.style.zIndex = String(cur - 1);
    });
    void st;
  });
  let styleClipboard = null;
  const copyStyle = () => {
    if (!needNode()) return;
    const n = selectedNode || shapeTargets()[0];
    styleClipboard = {
      shape: n.dataset.shape || 'rect', sketch: n.dataset.sketch || '0', shadow: n.dataset.shadow || '0',
      bg: n.style.getPropertyValue('background-color'), border: n.style.getPropertyValue('border-color'),
      color: n.style.getPropertyValue('color'), width: n.style.width, height: n.style.height,
    };
    toastSuccess('已复制样式');
  };
  const pasteStyle = () => {
    if (!styleClipboard) return toastError('请先复制一个块的样式');
    if (!needNode()) return;
    apply(() => shapeTargets().forEach(n => {
      n.dataset.shape = styleClipboard.shape;
      if (styleClipboard.sketch === '1') n.dataset.sketch = '1'; else n.removeAttribute('data-sketch');
      if (styleClipboard.shadow === '1') n.dataset.shadow = '1'; else n.removeAttribute('data-shadow');
      if (styleClipboard.bg) n.style.setProperty('background-color', styleClipboard.bg);
      if (styleClipboard.border) n.style.setProperty('border-color', styleClipboard.border);
      if (styleClipboard.color) n.style.setProperty('color', styleClipboard.color);
      if (styleClipboard.width) { n.style.width = styleClipboard.width; n.style.minWidth = styleClipboard.width; }
      if (styleClipboard.height) n.style.height = styleClipboard.height;
    }));
    toastSuccess('已粘贴样式');
  };
  // 明显的「＋ 添加形状」入口：一键展开形状库的粘贴区，粘贴 SVG 即可新增自定义形状
  const addShapeBtn = btn('＋ 添加形状', () => {
    if (shapeHub._kgBody.style.display === 'none') shapeHub._kgToggle.click();
    if (shapeLibBody.style.display === 'none') libToggleBtn.click();
    pasteInput.focus();
    toastSuccess('粘贴 SVG 后点下方「＋ 添加形状」即可加入当前分类');
  }, '添加自定义形状（粘贴 SVG）');
  addShapeBtn.style.background = 'rgba(95,168,199,.18)';
  const shapeBtnsRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 4px', alignItems: 'center', width: '100%' } }, [
    ...shapeBtns.values(), btn('恢复文字块', restoreTextBlock, '把选中块换成其他形状后，一键还原为普通文字块'), addShapeBtn, sketchBtn, shadowBtn,
    btn('上移层', () => { if (needNode()) arrange('up'); }, '选中块上移一层'),
    btn('下移层', () => { if (needNode()) arrange('down'); }, '选中块下移一层'),
    btn('置顶', () => { if (needNode()) arrange('front'); }, '选中块置于顶层'),
    btn('置底', () => { if (needNode()) arrange('back'); }, '选中块置于底层'),
    btn('复制样式', copyStyle, '复制选中块的形状/颜色/尺寸'),
    btn('粘贴样式', pasteStyle, '把复制的样式应用到选中块'),
  ]);

  // ---------- 形状样式面板：快速样式 / 填充 / 线条 / 线型 / 不透明度 / 渐变 / 草图 ----------
  // 作用在选中块（支持框选多块）：统一写节点 CSS 变量，SVG 形状与 CSS 形状都能生效。
  const QUICK_STYLES = [
    ['', '', '#ffffff', '#c0392b', '白底红边'],
    ['#eaf4ff', '#3b82f6', '#eaf4ff', '#3b82f6', '淡蓝'],
    ['#eafbef', '#22a05a', '#eafbef', '#22a05a', '淡绿'],
    ['#fff4e5', '#e08b1a', '#fff4e5', '#e08b1a', '淡橙'],
    ['#fdeaf0', '#d94675', '#fdeaf0', '#d94675', '淡粉'],
    ['#efe9ff', '#7c5cff', '#efe9ff', '#7c5cff', '淡紫'],
    ['#222222', '#ffffff', '#222222', '#ffffff', '黑底白边'],
  ];
  const DASH_STYLES = [
    ['solid', '实线', ''],
    ['dotted', '圆点', '2 4'],
    ['dashed', '虚线', '8 4'],
    ['cross', '交叉排线', '6 3 2 3'],
    ['zigzag', '之字形', '3 3'],
  ];
  const getStyleVar = (n, name, def) => {
    const v = n.style.getPropertyValue(name);
    return v && v.trim() ? v.trim() : def;
  };
  const applyStyle = (fn) => apply(() => {
    const list = shapeTargets();
    if (!list.length) { toastError('请先选中一个文字块'); return; }
    list.forEach(fn);
  });
  const styleFill = el('input', { type: 'color', class: 'kg-mini-color', value: '#ffffff', title: '填充色' });
  const styleStroke = el('input', { type: 'color', class: 'kg-mini-color', value: '#c0392b', title: '线条颜色' });
  // 透明度语义：0% = 完全不透明，100% = 全透明（只影响形状底色/描边，文字始终清晰）
  const styleOpacity = el('input', { type: 'range', class: 'kg-opacity-range', min: '0', max: '100', value: '0', title: '透明度（0% 不透明，100% 全透明）' });
  const styleOpacityVal = el('span', { text: '0%', title: '当前透明度', style: { fontSize: '10px', minWidth: '24px', color: 'var(--muted-foreground)' } });
  const styleDash = el('select', { title: '线条样式', style: { fontSize: '11px', padding: '1px 2px', border: '1px solid var(--border)', borderRadius: '4px', minHeight: '20px', maxWidth: '82px' } });
  DASH_STYLES.forEach(([k, label]) => styleDash.appendChild(el('option', { value: k, text: label })));
  const fillMode = el('select', { title: '填充类型', style: { fontSize: '11px', padding: '1px 2px', border: '1px solid var(--border)', borderRadius: '4px', minHeight: '20px', maxWidth: '82px' } });
  [['solid', '实线(纯色)'], ['gradient', '渐变'], ['none', '无填充']].forEach(([k, label]) => fillMode.appendChild(el('option', { value: k, text: label })));

  const syncStyleInputs = () => {
    const n = selectedNode || shapeTargets()[0];
    if (!n) return;
    styleFill.value = getStyleVar(n, '--kg-node-fill', '#ffffff');
    styleStroke.value = getStyleVar(n, '--kg-node-stroke', '#c0392b');
    const dash = n.dataset.dashstyle || 'solid';
    styleDash.value = DASH_STYLES.some(d => d[0] === dash) ? dash : 'solid';
    const fm = n.dataset.fillmode || 'solid';
    fillMode.value = fm;
    styleFill.value = (styleFill.value || '#ffffff').slice(0, 7);
    styleStroke.value = (styleStroke.value || '#c0392b').slice(0, 7);
    const alpha = Math.min(1, Math.max(0, parseFloat(getStyleVar(n, '--kg-shape-opacity', '1'))));
    const op = Math.round((1 - alpha) * 100);
    styleOpacity.value = String(op);
    styleOpacityVal.textContent = op + '%';
  };
  // 透明度只作用于形状底色与描边：SVG 形状走 .kg-node-shape 的 opacity，
  // 普通 CSS 文字块用 color-mix 把内联底色/边框色按 --kg-shape-opacity 混透明，文字不受影响。
  const mixAlpha = (color) => color && color !== 'transparent'
    ? 'color-mix(in srgb, ' + color + ' calc(var(--kg-shape-opacity, 1) * 100%), transparent)'
    : color;
  const setStyleFill = (n, color) => {
    n.style.setProperty('--kg-node-fill', color);
    if (!n.hasAttribute('data-libshape')) n.style.setProperty('background-color', mixAlpha(color));
  };
  const setStyleStroke = (n, color) => {
    n.style.setProperty('--kg-node-stroke', color);
    if (!n.hasAttribute('data-libshape')) n.style.setProperty('border-color', mixAlpha(color));
  };
  styleFill.addEventListener('input', () => applyStyle(n => setStyleFill(n, styleFill.value)));
  styleStroke.addEventListener('input', () => applyStyle(n => setStyleStroke(n, styleStroke.value)));
  styleOpacity.addEventListener('input', () => {
    const val = parseInt(styleOpacity.value, 10) || 0;
    styleOpacityVal.textContent = val + '%';
    applyStyle(n => {
      n.style.setProperty('--kg-shape-opacity', String(1 - val / 100));
      if (!n.hasAttribute('data-libshape')) {
        const f = getStyleVar(n, '--kg-node-fill', '');
        const s = getStyleVar(n, '--kg-node-stroke', '');
        if (f) n.style.setProperty('background-color', mixAlpha(f));
        if (s) n.style.setProperty('border-color', mixAlpha(s));
      }
    });
  });
  styleDash.addEventListener('change', () => applyStyle(n => {
    const def = DASH_STYLES.find(d => d[0] === styleDash.value) || DASH_STYLES[0];
    n.dataset.dashstyle = def[0];
    n.style.setProperty('--kg-shape-dash', def[2]);
  }));
  fillMode.addEventListener('change', () => applyStyle(n => {
    if (fillMode.value === 'solid') n.removeAttribute('data-fillmode');
    else n.dataset.fillmode = fillMode.value;
  }));

  const quickRow = el('div', { style: { display: 'flex', gap: '2px', flexWrap: 'wrap', width: '100%' } });
  QUICK_STYLES.forEach(([fill2, , fill, stroke, label]) => {
    const sw = el('button', {
      title: '快速样式：' + label,
      style: { width: '22px', height: '16px', padding: '0', border: '1.5px solid ' + stroke, borderRadius: '3px', background: fill2 ? ('linear-gradient(135deg,' + fill + ',' + (fill2 || fill) + ')') : fill, cursor: 'pointer' },
      onClick: () => applyStyle(n => {
        setStyleFill(n, fill);
        n.style.setProperty('--kg-node-fill2', fill2 || fill);
        setStyleStroke(n, stroke);
        n.removeAttribute('data-fillmode');
      }),
    });
    quickRow.appendChild(sw);
  });

  // 选中变化时同步样式输入
  const _origSyncNodeSizeInputs = syncNodeSizeInputs;
  syncNodeSizeInputs = (node) => { _origSyncNodeSizeInputs(node); syncStyleInputs(); };

  const styleGroup = collapsibleGroup('✨ 样式', [
    quickRow,
    el('span', { text: '填充：', style: { fontSize: '11px' } }), styleFill,
    el('span', { text: '线条：', style: { fontSize: '11px' } }), styleStroke,
    el('span', { text: '类型：', style: { fontSize: '11px' } }), fillMode,
    el('span', { text: '样式：', style: { fontSize: '11px' } }), styleDash,
    el('span', { text: '透明：', style: { fontSize: '11px' } }), styleOpacity, styleOpacityVal,
  ]);

  // ---------- 形状库面板：七大内置分类 + 自定义形状 / 新建分类 / 拖动排序 ----------
  let activeCatId = '';
  let suppressClick = false;
  const shapeGrid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '3px', width: '100%', maxHeight: '132px', overflowY: 'auto', padding: '2px' } });
  const catSelect = el('select', { style: { fontSize: '12px', padding: '2px 4px', border: '1px solid var(--border)', borderRadius: '5px', maxWidth: '118px' } });
  const newCatInput = el('input', { type: 'text', placeholder: '新分类名', style: { width: '84px', padding: '2px 4px', border: '1px solid var(--border)', borderRadius: '5px', fontSize: '12px', minHeight: '22px' } });
  const customNameInput = el('input', { type: 'text', placeholder: '形状名称（可选）', style: { width: '100px', padding: '2px 4px', border: '1px solid var(--border)', borderRadius: '5px', fontSize: '12px', minHeight: '22px', boxSizing: 'border-box' } });
  const pasteInput = el('textarea', { placeholder: '粘贴从别处复制的 SVG（<svg>…</svg> 或 <path d="…"/>）', rows: '1', style: { width: '100%', fontSize: '12px', padding: '3px 5px', border: '1px solid var(--border)', borderRadius: '5px', boxSizing: 'border-box', resize: 'vertical', minHeight: '26px', height: '26px', lineHeight: '1.3' } });
  // 形状搜索 + 本地搜索历史（存 localStorage，最多 8 条）
  const SEARCH_KEY = 'kg_graph_shape_search_v1';
  const readSearchHistory = () => {
    try { const a = JSON.parse(localStorage.getItem(SEARCH_KEY) || '[]'); return Array.isArray(a) ? a.filter(x => typeof x === 'string' && x.trim()).slice(0, 8) : []; }
    catch (_) { return []; }
  };
  const pushSearchHistory = (kw) => {
    const q = String(kw || '').trim();
    if (!q) return;
    const list = [q, ...readSearchHistory().filter(x => x !== q)].slice(0, 8);
    try { localStorage.setItem(SEARCH_KEY, JSON.stringify(list)); } catch (_) { }
    renderSearchHistory();
  };
  const searchInput = el('input', { type: 'search', placeholder: '搜索形状（按名称，跨分类）', style: { flex: '0 1 200px', width: '200px', minWidth: '110px', padding: '2px 6px', border: '1px solid var(--border)', borderRadius: '5px', fontSize: '12px', minHeight: '22px', boxSizing: 'border-box' } });
  const searchHistoryRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '3px', alignItems: 'center', marginBottom: '3px' } });
  const renderSearchHistory = () => {
    searchHistoryRow.innerHTML = '';
    const hist = readSearchHistory();
    if (!hist.length) return;
    searchHistoryRow.append(el('span', { text: '搜索历史：', style: { fontSize: '10px', color: 'var(--muted-foreground)' } }));
    hist.forEach(kw => searchHistoryRow.append(el('button', {
      class: 'btn btn-sm btn-ghost', text: kw, title: '按「' + kw + '」搜索',
      style: { minHeight: '18px', padding: '0 4px', fontSize: '10px' },
      onClick: () => { searchInput.value = kw; rebuildGrid(kw); pushSearchHistory(kw); },
    })));
    searchHistoryRow.append(el('button', {
      class: 'btn btn-sm btn-ghost', text: '清空历史', title: '清空搜索历史',
      style: { minHeight: '18px', padding: '0 4px', fontSize: '10px', color: 'var(--muted-foreground)' },
      onClick: () => { try { localStorage.removeItem(SEARCH_KEY); } catch (_) { } renderSearchHistory(); },
    }));
  };
  const doSearch = () => {
    const kw = searchInput.value.trim();
    rebuildGrid(kw);
    if (kw) pushSearchHistory(kw);
  };
  searchInput.addEventListener('input', () => rebuildGrid(searchInput.value));
  searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
  const searchBtn = btn('搜索', doSearch, '搜索形状并记入搜索历史');
  const clearSearchBtn = btn('清除搜索', () => { searchInput.value = ''; rebuildGrid(); }, '清除搜索词，显示当前分类');
  const shapeLibBody = el('div', { style: { display: 'none', width: '100%', marginTop: '3px' } });
  const libToggleBtn = btn('▸ 形状库', () => {
    const open = shapeLibBody.style.display === 'none';
    shapeLibBody.style.display = open ? 'block' : 'none';
    libToggleBtn.textContent = (open ? '▾' : '▸') + ' 形状库（分类 / 常用☆ / 拖动排序 / 自定义）';
    if (open) rebuildGrid();
  }, '展开/收起形状库：通用·杂项·基本·箭头·流程图·实体关系·UML + 自定义；点 ☆ 设为常用');

  const rebuildCatSelect = () => {
    const cats = getShapeCats();
    if (!cats.some(c => c.id === activeCatId)) activeCatId = cats[0] ? cats[0].id : '';
    catSelect.innerHTML = '';
    cats.forEach(c => catSelect.appendChild(el('option', { value: c.id, text: c.name + (c.builtin ? '' : '（自定义）') })));
    catSelect.value = activeCatId;
  };
  const rebuildGrid = (kw = '') => {
    const cats = getShapeCats();
    const cat = cats.find(c => c.id === activeCatId);
    shapeGrid.innerHTML = '';
    const q = String(kw || '').trim().toLowerCase();
    // 有搜索词时跨全部分类按名称筛选；否则只显示当前分类
    const items = q
      ? cats.flatMap(c => c.shapes.filter(s => s.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)).map(s => ({ ...s, _catId: c.id, _catName: c.name })))
      : (cat ? cat.shapes.map(s => ({ ...s, _catId: cat.id })) : []);
    if (!items.length && q) {
      shapeGrid.append(el('div', { text: '没有匹配的形状', style: { fontSize: '11px', color: 'var(--muted-foreground)', padding: '4px' } }));
      return;
    }
    items.forEach((s, idx) => {
      const wrap = el('div', { draggable: 'true', title: s.name + (s._catName ? '（' + s._catName + '）' : '') + '（点插入／套用，拖动排序）', style: { position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', width: '38px', padding: '1px', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'grab', background: 'var(--card, #fff)' } });
      const holder = el('div', { style: { width: '28px', height: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' } });
      holder.innerHTML = shapeSvg(s).replace('class="kg-node-shape"', 'class="kg-node-shape" style="position:static;width:28px;height:16px"');
      wrap.append(holder, el('span', { text: s.name, style: { fontSize: '9px', maxWidth: '36px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }));
      if (q && s._catName) wrap.append(el('span', { text: s._catName, style: { fontSize: '8px', maxWidth: '36px', color: 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }));
      wrap.addEventListener('click', () => {
        if (suppressClick) { suppressClick = false; return; }
        if (selectedNodes.size || selectedNode) applyLibShape(s);
        else addShapeNode(s);
      });
      wrap.addEventListener('dragstart', (e) => {
        try { e.dataTransfer.setData('text/plain', String(idx)); e.dataTransfer.effectAllowed = 'move'; } catch (_) { }
      });
      wrap.addEventListener('dragover', (e) => e.preventDefault());
      wrap.addEventListener('drop', (e) => {
        e.preventDefault();
        let from = parseInt((e.dataTransfer && e.dataTransfer.getData('text/plain')), 10);
        if (!Number.isFinite(from) || from === idx) return;
        moveShape(s._catId || activeCatId, from, idx);
        suppressClick = true;
        rebuildGrid(searchInput.value);
      });
      const fav = isFavorite(s.fullId);
      const star = el('button', {
        text: fav ? '★' : '☆',
        title: fav ? '取消常用（从「连线形状」的常用形状行移出）' : '设为常用（放到「连线形状」的常用形状行）',
        style: { position: 'absolute', top: '-5px', left: '-5px', width: '13px', height: '13px', lineHeight: '10px', fontSize: '9px', padding: '0', borderRadius: '50%', border: '1px solid var(--border)', background: fav ? '#fff3cd' : 'var(--card, #fff)', color: fav ? '#d97706' : 'var(--muted-foreground)', cursor: 'pointer' },
      });
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        const on = toggleFavorite(s.fullId);
        rebuildGrid(searchInput.value); rebuildFavRow();
        toastSuccess(on ? '已加入常用形状（见「形状 / 连线形状」组）' : '已移出常用形状');
      });
      wrap.appendChild(star);
      if (!s.builtin) {
        const del = el('button', { text: '×', title: '删除这个自定义形状', style: { position: 'absolute', top: '-5px', right: '-5px', width: '13px', height: '13px', lineHeight: '10px', fontSize: '9px', padding: '0', borderRadius: '50%', border: '1px solid var(--border)', background: 'var(--card, #fff)', cursor: 'pointer' } });
        del.addEventListener('click', (e) => { e.stopPropagation(); removeCustomShape(s._catId || activeCatId, s.id); rebuildGrid(searchInput.value); });
        wrap.appendChild(del);
      }
      shapeGrid.appendChild(wrap);
    });
  };
  catSelect.addEventListener('change', () => { activeCatId = catSelect.value; searchInput.value = ''; rebuildGrid(); });
  const addCatBtn = btn('新建分类', () => {
    const name = newCatInput.value.trim();
    if (!name) return toastError('请先填分类名');
    activeCatId = addShapeCat(name);
    newCatInput.value = '';
    rebuildCatSelect(); rebuildGrid();
    toastSuccess('已新建分类：' + name);
  }, '新建一个自定义形状分类');
  const delCatBtn = btn('删除分类', async () => {
    const cat = getShapeCats().find(c => c.id === activeCatId);
    if (!cat || cat.builtin) return toastError('内置分类不能删除');
    const ok = await confirmBox({
      title: '删除分类',
      message: `确定删除分类「${cat.name}」及其中的自定义形状吗？删除后可用「恢复默认库」重置，但本分类自定义形状会丢失。`,
      confirmText: '确定删除', danger: true, zIndex: CONFIRM_Z,
    });
    if (!ok) return;
    removeShapeCat(cat.id);
    activeCatId = ''; rebuildCatSelect(); rebuildGrid(searchInput.value);
    toastSuccess('已删除分类：' + cat.name);
  }, '删除当前自定义分类（需确认）');
  const addPasteBtn = btn('＋ 添加形状', () => {
    const parsed = parsePastedShape(pasteInput.value);
    if (!parsed) return toastError('没识别到有效 SVG，请粘贴 <svg>…</svg> 或 <path d="…"/>');
    const name = customNameInput.value.trim();
    if (name) parsed.name = name;
    addCustomShape(activeCatId, parsed);
    pasteInput.value = ''; customNameInput.value = '';
    searchInput.value = ''; rebuildGrid();
    toastSuccess('已添加自定义形状到「' + (getShapeCats().find(c => c.id === activeCatId) || {}).name + '」');
  }, '把粘贴的 SVG 作为新形状加入当前分类');
  const resetBtn = btn('恢复默认库', () => {
    resetShapeLibrary();
    activeCatId = ''; searchInput.value = ''; rebuildCatSelect(); rebuildGrid(); rebuildFavRow();
    toastSuccess('已恢复默认形状库');
  }, '清除自定义分类/形状与排序，恢复内置默认');

  shapeLibBody.append(
    el('div', { style: { display: 'flex', gap: '3px', alignItems: 'center', marginBottom: '3px' } }, [searchInput, searchBtn, clearSearchBtn]),
    searchHistoryRow,
    el('div', { style: { display: 'flex', gap: '3px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '3px' } }, [catSelect, addCatBtn, delCatBtn]),
    shapeGrid,
    el('div', { style: { display: 'flex', gap: '3px', marginTop: '3px', alignItems: 'center' } }, [newCatInput]),
    pasteInput,
    el('div', { style: { display: 'flex', gap: '3px', marginTop: '3px', flexWrap: 'wrap', alignItems: 'center' } }, [customNameInput, addPasteBtn, resetBtn]),
  );
  rebuildCatSelect(); rebuildGrid(); rebuildFavRow(); renderSearchHistory();
  const shapeLibGroup = el('div', { style: { width: '100%', borderTop: '1px dashed var(--border)', paddingTop: '3px' } }, [libToggleBtn, shapeLibBody]);

  const refreshCanvas = () => {
    work.dataset.grid = getCfg('grid', '0');
    work.dataset.arrows = getCfg('arrows', '1');
    work.dataset.points = getCfg('points', '1');
    work.dataset.guides = getCfg('guides', '1');
    work.dataset.showbg = getCfg('showbg', '1');
    const gs = parseInt(getCfg('gridSize', '20'), 10) || 20;
    work.dataset.gridSize = String(gs);
    work.style.setProperty('--kg-grid-size', gs + 'px');
    [gridToggle, arrowToggle, pointToggle, guideToggle, bgToggle].forEach(t => t.sync());
    nodesOf().forEach(n => n.classList.toggle('kg-graph-node-selected', n === selectedNode));
    if (selectedNode) syncNodeSizeInputs(selectedNode);
    syncShapeBtns();
    if (typeof syncLineShapeBtns === 'function') syncLineShapeBtns();
    if (typeof syncLineStyleControls === 'function') syncLineStyleControls();
    syncAllLineVisuals();
    redrawLines();
  };
  refreshCanvas();

  // ---------- 桥接主工具栏：格式工具直接作用于文字块里选中的文字 ----------
  // 不再单独列一排格式工具，改用卡片编辑页主工具栏那排；这里只负责快照 / 重画连线 /
  // 主题底色（给选中的文字块上底色），格式本身由 execCommand 作用于嵌套选区。
  unregisterBridge = registerObjectEditor({
    root: work,
    beforeFormat: () => {
      // 失焦兜底：若文字块已退出编辑态，重新激活并选中其中文字，保证 execCommand 生效
      if (activeEditText && activeEditText.getAttribute('contenteditable') !== 'true') {
        activeEditText.setAttribute('contenteditable', 'true');
        activeEditText.focus();
        const r = document.createRange(); r.selectNodeContents(activeEditText); r.collapse(false);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      }
      snapshot();
    },
    afterFormat: () => { redrawLines(); recordGlobal(); },
    themeColor: (color) => {
      if (!activeEditText) { toastError('请先双击一个文字块进入编辑'); return false; }
      apply(() => {
        const node = activeEditText.closest('.kg-graph-node') || activeEditText;
        node.style.setProperty('--kg-node-fill', color);
        node.style.setProperty('background-color', mixAlpha(color));
      });
      return true;
    },
  });

  // 连线形状 / 常用形状 / 基础形状 / 形状库整合到同一个可折叠组，默认收起
  const shapeHub = collapsibleGroup('⬭ 形状 / 连线形状', [lineShapeRow, shapeBtnsRow, shapeLibGroup]);

  // 「节点 / 连线」直接固定在「编辑关系图」标题后（不随下方工具组滚动），始终可见可点
  const nodeBar = group('节点 / 连线', nodeBtns);
  nodeBar.classList.add('kg-graph-nodebar');
  const toolbar = el('div', {}, [toolNav, toolBodies]);

  // 工具栏自身可滚动，保证小屏也能访问全部工具组
  toolbar.style.maxHeight = '40vh';
  toolbar.style.overflowY = 'auto';
  toolbar.style.overflowX = 'hidden';
  toolbar.style.paddingBottom = '2px';
  toolbar.style.marginBottom = '2px';
  toolbar.style.borderBottom = '1px solid var(--border)';

  const doneBtn = el('button', { class: 'btn btn-sm btn-primary', text: '✓ 完成', style: { minHeight: '20px', padding: '0 6px' }, onClick: closeEditor });
  const collapseToggleBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '▾ 收起',
    title: '收起/展开面板（编辑状态保留，可随时再展开）',
    style: { minHeight: '20px', padding: '0 6px', fontSize: '11px' },
    onClick: () => {
      const collapsed = bar.classList.toggle('kg-bar-collapsed');
      collapseToggleBtn.textContent = collapsed ? '▸ 展开' : '▾ 收起';
    },
  });
  const header = el('div', { class: 'kg-bar-header', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '2px' } }, [
    el('strong', { text: '编辑关系图', style: { fontSize: '12px', lineHeight: '1.2' } }),
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [collapseToggleBtn, doneBtn]),
  ]);

  bar.append(header, nodeBar, hint, toolbar);
  dockObjectBar();

  // 刚导入的历史图可能带着固定 760px 画布、右侧空出半块。打开时若内容包围盒
  // 明显小于画布（空白 > 100px），静默收紧画布贴合内容——不记历史、不弹提示，
  // 避免污染撤销栈；「适应内容」按钮仍供用户手动微调。
  const autoFitOnOpen = () => {
    const nodes = nodesOf();
    const s = stageEl();
    if (!nodes.length || !s) return;
    const b = graphContentBounds(s);
    if (!b) return;
    const cw = parseFloat(s.style.width) || G_W;
    const ch = parseFloat(s.style.height) || G_H;
    const fitW = Math.max(200, Math.ceil(b.right + 12));
    const fitH = Math.max(140, Math.ceil(b.bottom + 12));
    if (cw - fitW > 100 || ch - fitH > 100) {
      s.style.width = fitW + 'px';
      s.style.height = fitH + 'px';
      const svg = svgOf();
      if (svg) { svg.setAttribute('width', String(fitW)); svg.setAttribute('height', String(fitH)); svg.setAttribute('viewBox', '0 0 ' + fitW + ' ' + fitH); }
      gwInput.value = String(fitW);
      ghInput.value = String(fitH);
      redrawLines();
    }
  };
  autoFitOnOpen();
  fitEditorZoom(true);
  // 初始状态压入历史（静默、不派发 input），保证第一次编辑后「撤销」就能回到打开时的样子
  if (!history.length) history.push(work.outerHTML);
}
