// src/utils/ocrFlow.js
// 从 Tesseract 词坐标近似重建「流程图 / 思维导图 / 交叉对应图」。
// 两类图的本地处理策略不同：
//   - 层级脑图（一个根层层分叉）：用 x 位置分层、y 位置挑同层最近父节点，输出 Mermaid。
//   - 交叉对应图（左列短标签、右列编号长条目，中间交叉连线）：本地拿不到连线像素，
//     只能判别类型并输出左右两栏结构化文字，精确配对交给 AI 视觉模型。
// 纯函数，不碰 DOM / 存储，便于 node 直接测试。
import { collectWords, groupRows } from './ocrTable.js';

const PUNCT = /^[\s,.;:!?、。；：！？，·•○◎●▪■□▲△▼▽—\-_=+*\/\\|'"“”‘’()\[\]{}<>《》]+$/;
const NUM_ITEM = /^\s*(?:第)?\s*\d+\s*[\.、．,，)）:：]/;

function cellsOfRow(row) {
  const cells = [];
  const h = row.h || 1;
  for (const w of row.words) {
    const last = cells[cells.length - 1];
    if (last && w.bbox.x0 - last.x1 <= h * 0.9) {
      last.x1 = Math.max(last.x1, w.bbox.x1);
      last.text += w.text;
    } else {
      cells.push({ x0: w.bbox.x0, x1: w.bbox.x1, text: w.text });
    }
  }
  return cells;
}

function escLabel(s) {
  return String(s || '')
    .replace(/\[/g, '［').replace(/\]/g, '］')
    .replace(/"/g, '”').replace(/'/g, '’')
    .replace(/[(){}<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function median(arr) {
  const a = arr.filter(n => Number.isFinite(n)).slice().sort((x, y) => x - y);
  if (!a.length) return 1;
  return a[Math.floor(a.length / 2)] || 1;
}

/** 把词聚成文字块，并把同列紧邻的碎块（多行标签）拼成一个节点 */
function collectBlocks(data) {
  const words = collectWords(data && data.blocks);
  if (!words.length) return [];
  const rows = groupRows(words);
  const blocks = [];
  for (const r of rows) {
    for (const c of cellsOfRow(r)) {
      const text = String(c.text || '').trim();
      if (!text || PUNCT.test(text)) continue;
      blocks.push({
        text, x0: c.x0, x1: c.x1,
        cx: (c.x0 + c.x1) / 2, cy: r.cy, h: r.h,
      });
    }
  }
  if (blocks.length < 2) return blocks;
  const merged = [];
  blocks.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  for (const n of blocks) {
    // 只合并真正上下紧邻、且水平几乎对齐的碎块（同一节点的折行）；
    // 阈值放宽会把脑图里同层相邻分支误拼成一个节点。
    const near = merged.find(m =>
      Math.abs(m.cx - n.cx) <= Math.max(m.h, n.h) * 0.8 &&
      n.cy - m.cy > 0 && n.cy - m.cy <= Math.max(m.h, n.h) * 0.6);
    if (near) {
      near.text += ' ' + n.text;
      near.x0 = Math.min(near.x0, n.x0);
      near.x1 = Math.max(near.x1, n.x1);
      near.cx = (near.x0 + near.x1) / 2;
      near.cy = (near.cy + n.cy) / 2;
      near.h = Math.max(near.h, n.h);
    } else merged.push({ ...n });
  }
  return merged;
}

/** 一维分层：相邻值间距超过 tol 就切一层，返回每层中心 */
function clusterLevels(vals, tol) {
  const arr = vals.slice().sort((a, b) => a - b);
  if (!arr.length) return [];
  const groups = [[arr[0]]];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] - arr[i - 1] > tol) groups.push([arr[i]]);
    else groups[groups.length - 1].push(arr[i]);
  }
  return groups.map(g => g.reduce((s, x) => s + x, 0) / g.length);
}

/** 交叉对应图：本地只按左右两栏输出文字，配对交给 AI 视觉模型 */
function buildCrossLocalText(left, right) {
  const fmt = (arr) => arr.slice().sort((a, b) => a.cy - b.cy)
    .map(b => '  - ' + b.text).join('\n');
  return [
    '【交叉对应图 · 本地识别】',
    '左侧条目：', fmt(left), '',
    '右侧条目：', fmt(right), '',
    '提示：本地 OCR 无法读取交叉连线，启用「AI 视觉识别」可自动配对并生成对应表。',
  ].join('\n');
}

/**
 * 判别流程图类型（纯函数）。
 * @returns {{kind:'flow'|'cross'|'text', text:string, blocks?:Array, left?:Array, right?:Array}}
 */
export function analyzeFlowImage(data, rawText) {
  const blocks = collectBlocks(data);
  const plain = String(rawText || '').trim();
  if (blocks.length < 3) return { kind: 'text', text: plain };

  // 交叉对应图：左右各有一列，右列多为「1. …」编号长条目，左列多为短标签
  const minCx = Math.min(...blocks.map(b => b.cx));
  const maxCx = Math.max(...blocks.map(b => b.cx));
  const mid = (minCx + maxCx) / 2;
  const left = blocks.filter(b => b.cx < mid);
  const right = blocks.filter(b => b.cx >= mid);
  const rightNum = right.filter(b => NUM_ITEM.test(b.text));
  const leftPlain = left.filter(b => !NUM_ITEM.test(b.text));
  if (rightNum.length >= 2 && leftPlain.length >= 2 && left.length >= 2 && right.length >= 2) {
    return { kind: 'cross', text: buildCrossLocalText(left, right), left, right };
  }

  // 层级脑图：横向或纵向至少分出 3 层（跨度 >= 2 个间隔）
  const medH = median(blocks.map(b => b.h));
  const xs = blocks.map(b => b.x0);
  const ys = blocks.map(b => b.cy);
  const xLevels = clusterLevels(xs, medH * 1.8).length;
  const yLevels = clusterLevels(ys, medH * 1.8).length;
  if (Math.max(xLevels, yLevels) >= 3) return { kind: 'flow', text: '', blocks };

  return { kind: 'text', text: plain };
}

/**
 * 从 OCR blocks 近似生成 Mermaid 流程图代码（层级脑图专用）。
 * @returns {string} Mermaid 代码；识别不到结构时返回 ''（调用方回退纯文本）
 */
export function buildFlowMermaid(data, rawText) {
  const blocks = collectBlocks(data);
  if (blocks.length < 2) return '';

  const xs = blocks.map(n => n.cx), ys = blocks.map(n => n.cy);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const dir = spanX >= spanY ? 'LR' : 'TD';
  blocks.sort((a, b) => (dir === 'LR' ? a.x0 - b.x0 : a.cy - b.cy) ||
    (dir === 'LR' ? a.cy - b.cy : a.x0 - b.x0));
  const lines = [`flowchart ${dir}`];
  const ids = blocks.map((_, i) => `n${i}`);
  blocks.forEach((n, i) => lines.push(`  ${ids[i]}["${escLabel(n.text)}"]`));

  // 按主轴分层：每个节点只连「紧邻上一层」中副轴最近的节点，避免跨层乱连
  const medH = median(blocks.map(n => n.h));
  const main = blocks.map(n => dir === 'LR' ? n.x0 : n.cy);
  const centers = clusterLevels(main, medH * 1.8);
  const levelOf = (v) => {
    let best = 0, bestD = Infinity;
    centers.forEach((c, i) => {
      const d = Math.abs(v - c);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  };
  const levels = main.map(levelOf);
  const edges = new Set();
  const link = (from, to) => {
    if (from === to) return;
    const key = from < to ? `${from}-${to}` : `${to}-${from}`;
    if (edges.has(key)) return;
    edges.add(key);
    lines.push(`  ${ids[from]} --> ${ids[to]}`);
  };

  // 同一层若出现多个根节点（脑图里常见「根节点 + 上方标题」），选面积最大的作根
  const roots = levels.map((lv, i) => lv === 0 ? i : -1).filter(i => i >= 0);
  if (roots.length > 1) {
    const root = roots.reduce((a, b) => {
      const wa = (blocks[a].x1 - blocks[a].x0) * blocks[a].h;
      const wb = (blocks[b].x1 - blocks[b].x0) * blocks[b].h;
      return wb > wa ? b : a;
    }, roots[0]);
    for (const r of roots) if (r !== root) link(root, r);
  }

  for (let i = 0; i < blocks.length; i++) {
    if (levels[i] === 0) continue;
    const cur = blocks[i];
    let best = -1, bestD = Infinity;
    for (let j = 0; j < blocks.length; j++) {
      if (levels[j] !== levels[i] - 1) continue;
      const p = blocks[j];
      const off = dir === 'LR' ? Math.abs(cur.cy - p.cy) : Math.abs(cur.cx - p.cx);
      if (off < bestD) { bestD = off; best = j; }
    }
    if (best >= 0) link(best, i);
    else if (i > 0) link(i - 1, i);
  }
  if (!edges.size) {
    for (let i = 1; i < blocks.length; i++) link(i - 1, i);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

/**
 * flow 模式统一入口：判别类型后返回与 runOCRBlob 兼容的结构。
 * 输出「带位置的文字块 + 可选连线」的关系图画布 HTML，连线由用户后续在编辑器里增删。
 */
export function buildFlowResult(data, rawText) {
  const info = analyzeFlowImage(data, rawText);
  if (info.kind === 'cross') {
    const html = blocksToPositionedGraph(info.left || [], info.right || [], true);
    return {
      kind: 'cross', text: info.text, flow: false, mermaid: '', html,
      nodes: (info.left || []).length + (info.right || []).length,
    };
  }
  if (info.kind === 'flow') {
    const blocks = info.blocks || [];
    const html = blocksToPositionedGraph(blocks, [], false);
    if (html) return {
      kind: 'flow', text: mermaidToOutline(buildFlowMermaid(data, rawText)) || String(rawText || '').trim(),
      flow: true, mermaid: buildFlowMermaid(data, rawText), html,
      nodes: blocks.length,
    };
  }
  return { kind: 'text', text: String(rawText || '').trim(), flow: false, mermaid: '', html: '' };
}

// ---------- 关系图画布：按 OCR 坐标摆文字块，连线由用户手动连接 ----------

const G_W = 760, G_H = 460;
const G_PAD = 16;
let gSeq = Math.floor(Math.random() * 1e6);

/** 关系图节点 HTML 转义（保留 <br> 换行）（纯函数） */
function escGraphText(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
}

/**
 * 把带坐标的 block 数组投影到固定画布，生成「位置化文字块」HTML。
 * 纯函数，不碰 DOM。block 需有 text/x0/x1/cx/cy/h。
 * @param {Array} left  左列块（交叉图）或全部块（脑图）
 * @param {Array} right 右列块（交叉图），脑图传空数组
 * @param {boolean} twoColumns 是否按左右两栏布局（交叉图）
 */
export function blocksToPositionedGraph(left, right, twoColumns) {
  const L = (left || []).filter(b => b && b.text);
  const R = (right || []).filter(b => b && b.text);
  const all = twoColumns ? L.concat(R) : L;
  if (!all.length) return '';
  const byY = a => a.slice().sort((x, y) => x.cy - y.cy);
  const x0 = Math.min(...all.map(b => b.x0));
  const x1 = Math.max(...all.map(b => b.x1));
  const y0 = Math.min(...all.map(b => b.cy - (b.h || 14) / 2));
  const y1 = Math.max(...all.map(b => b.cy + (b.h || 14) / 2));
  const sx = (G_W - G_PAD * 2) / Math.max(1, x1 - x0);
  const sy = (G_H - G_PAD * 2) / Math.max(1, y1 - y0);
  const sc = Math.min(1.14, sx, sy);
  const place = (b) => {
    const w = Math.max(64, Math.min(360, Math.round((b.x1 - b.x0) * sc + 16)));
    const h = Math.max(26, Math.round((b.h || 14) * sc + 12));
    return {
      text: String(b.text).trim(),
      x: Math.max(2, Math.min(G_W - w - 2, Math.round((b.cx - x0) * sc - w / 2 + G_PAD))),
      y: Math.max(2, Math.min(G_H - h - 2, Math.round((b.cy - y0) * sc - h / 2 + G_PAD))),
      w, h,
    };
  };
  // 左右栏各自按 y 排布，保证交叉图两侧不重叠、便于手动连线
  const nodes = twoColumns
    ? byY(L).map(place).concat(byY(R).map(place))
    : all.slice().sort((a, b) => a.cy - b.cy || a.x0 - b.x0).map(place);
  return buildGraphHtml(nodes, []);
}

/** 取节点中心与半宽高（纯函数） */
function graphCenter(n) {
  return { x: n.x + (n.w || 80) / 2, y: n.y + (n.h || 28) / 2, w: n.w || 80, h: n.h || 28 };
}

/** 连线从节点边缘出发（水平/垂直取主轴），避免穿过文字块（纯函数） */
function graphAnchor(p, q) {
  const dx = q.x - p.x, dy = q.y - p.y;
  if (Math.abs(dx) >= Math.abs(dy)) return { x: p.x + (dx >= 0 ? p.w / 2 : -p.w / 2), y: p.y };
  return { x: p.x, y: p.y + (dy >= 0 ? p.h / 2 : -p.h / 2) };
}

/** 连线形状目录（编辑器按钮与静态渲染共用） */
export const GRAPH_LINE_SHAPES = [
  ['straight', '直线'], ['elbow', '折线'], ['curve', '曲线'], ['arc', '弧线'],
  ['brace', '大括号'], ['bracket', '中括号'], ['fork', '一对多'], ['merge', '多对一'], ['bus', '总线'],
];
/** 这些形状要按「一对多 / 多对一」整组统一绘制共享的括号 / 分叉 / 汇流排 */
export const GRAPH_GROUP_SHAPES = new Set(['brace', 'bracket', 'fork', 'merge', 'bus']);

/** 计算一条连线在分组中的共享上下文（纯函数；editor 与静态渲染共用） */
export function graphGroupContext(edge, edges, nodes) {
  if (!edge || !GRAPH_GROUP_SHAPES.has(edge.shape)) return null;
  const list = (edges || []).filter(e => e.shape === edge.shape);
  const from = Number(edge.from), to = Number(edge.to);
  const fg = list.filter(e => Number(e.from) === from);
  const tg = list.filter(e => Number(e.to) === to);
  let group, hubIsFrom;
  if (edge.shape === 'fork') { group = fg; hubIsFrom = true; }
  else if (edge.shape === 'merge') { group = tg; hubIsFrom = false; }
  else { hubIsFrom = fg.length >= tg.length; group = hubIsFrom ? fg : tg; }
  const peers = group
    .map(e => (nodes || [])[hubIsFrom ? Number(e.to) : Number(e.from)])
    .filter(Boolean);
  return { hubIsFrom, peers, first: group.indexOf(edge) === 0, groupSize: group.length };
}

const R = (n) => Math.round(n);
/** 把横向排布的路径坐标 x/y 互换，得到竖向排布的等价路径 */
function swapPathXY(d) {
  return (d.match(/[MLC][^MLC]*/g) || []).map(seg => {
    const cmd = seg[0];
    const nums = (seg.slice(1).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    const pairs = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pairs.push(`${R(nums[i + 1])} ${R(nums[i])}`);
    return cmd + ' ' + pairs.join(' ');
  }).join(' ');
}
/** 横向排布：共享括号 / 中括号 / 一对多分叉 / 多对一汇聚 / 总线 */
function graphGroupPathH(a, b, shape, ctx) {
  const p = graphCenter(a), q = graphCenter(b);
  const A = graphAnchor(p, q), B = graphAnchor(q, p);
  const x1 = R(A.x), y1 = R(A.y), x2 = R(B.x), y2 = R(B.y);
  const hubIsFrom = ctx && ctx.hubIsFrom != null ? ctx.hubIsFrom : shape !== 'merge';
  const hubX = hubIsFrom ? x1 : x2, hubY = hubIsFrom ? y1 : y2;
  const ownX = hubIsFrom ? x2 : x1, ownY = hubIsFrom ? y2 : y1;
  const dir = hubIsFrom ? 1 : -1; // 1：中心在左、分支在右；-1：中心在右、分支在左
  const peers = (ctx && ctx.peers && ctx.peers.length) ? ctx.peers : [b];
  const pc = peers.map(graphCenter);
  const peerXs = pc.map(o => o.x + (hubIsFrom ? -(o.w || 80) / 2 : (o.w || 80) / 2));
  const peerYs = pc.map(o => o.y);
  const trunkX = R((hubX + (hubIsFrom ? Math.min(...peerXs) : Math.max(...peerXs))) / 2);
  const yT = R(Math.min(...peerYs)), yB = R(Math.max(...peerYs));
  const ym = R((yT + yB) / 2);
  const first = !ctx || ctx.first !== false;
  const segs = [];
  if (shape === 'fork' || shape === 'merge' || shape === 'bus') {
    if (first) {
      const t0 = Math.min(yT, hubY, yB) - (yT === yB ? 10 : 0);
      const t1 = Math.max(yT, hubY, yB) + (yT === yB ? 10 : 0);
      segs.push(`M ${trunkX} ${R(t0)} L ${trunkX} ${R(t1)}`);
      if (shape === 'bus') peerYs.forEach(py => segs.push(`M ${trunkX - 4} ${R(py)} L ${trunkX + 4} ${R(py)}`));
    }
    segs.push(`M ${hubX} ${R(hubY)} L ${trunkX} ${R(hubY)}`);
    segs.push(`M ${trunkX} ${R(ownY)} L ${ownX} ${R(ownY)}`);
    return segs.join(' ');
  }
  const k = Math.max(7, Math.min(14, (yB - yT) / 6 || 9));
  const ex = trunkX + dir * 4, cx = trunkX - dir * k;
  if (first) {
    if (shape === 'brace') {
      // 大括号：尖端朝中心点，两端朝分支（横向为 { / }，竖向旋转后为 ⌢ / ⌣）
      const s = Math.max(3, Math.min(10, (yB - yT) / 4));
      segs.push(`M ${R(ex)} ${yT} C ${trunkX} ${yT} ${R(cx)} ${R(ym - s)} ${R(cx)} ${ym} ` +
        `C ${R(cx)} ${R(ym + s)} ${trunkX} ${yB} ${R(ex)} ${yB}`);
    } else {
      // 中括号：竖脊 + 朝分支的短横档
      const tx = trunkX + dir * 5;
      segs.push(`M ${R(tx)} ${yT} L ${trunkX} ${yT} L ${trunkX} ${yB} L ${R(tx)} ${yB}`);
    }
  }
  // 中心块经折线接到大括号尖端（或中括号竖脊中部），避免斜穿括号
  const leadX = cx - dir * 10;
  segs.push(`M ${hubX} ${R(hubY)} L ${R(leadX)} ${R(hubY)} L ${R(leadX)} ${ym} L ${R(cx)} ${ym}`);
  // 分支从括号曲线在该 y 处的 x 位置水平接出
  const ratio = Math.min(1, Math.abs(ownY - ym) / Math.max(1, (yB - yT) / 2));
  const branchX = shape === 'brace' ? cx + (ex - cx) * ratio : trunkX;
  segs.push(`M ${R(branchX)} ${R(ownY)} L ${ownX} ${R(ownY)}`);
  return segs.join(' ');
}

/**
 * 连线形状 → SVG path d（纯函数，便于 node 测试）。
 * shape: straight 直线 / elbow 圆角折线 / curve 平滑曲线 / arc 弧线 /
 *        brace 大括号 / bracket 中括号 / fork 一对多 / merge 多对一 / bus 总线。
 * a、b 为含 x/y/w/h 的节点对象；ctx 为 graphGroupContext（可选）。
 */
export function graphPathData(a, b, shape, ctx) {
  const p = graphCenter(a), q = graphCenter(b);
  const A = graphAnchor(p, q), B = graphAnchor(q, p);
  const x1 = Math.round(A.x), y1 = Math.round(A.y), x2 = Math.round(B.x), y2 = Math.round(B.y);
  const dx = x2 - x1, dy = y2 - y1;
  if (GRAPH_GROUP_SHAPES.has(shape)) {
    if (Math.abs(dx) >= Math.abs(dy)) return graphGroupPathH(a, b, shape, ctx);
    const rot = n => ({ x: n.y, y: n.x, w: n.h || 28, h: n.w || 80 });
    return swapPathXY(graphGroupPathH(rot(a), rot(b), shape, ctx && {
      ...ctx, peers: (ctx.peers || []).map(rot),
    }));
  }
  if (shape === 'arc') {
    const bulge = Math.max(16, Math.min(48, Math.round(Math.hypot(dx, dy) * 0.22)));
    if (Math.abs(dx) >= Math.abs(dy)) {
      return `M ${x1} ${y1} Q ${R((x1 + x2) / 2)} ${R((y1 + y2) / 2 - (dy >= 0 ? 1 : -1) * bulge * 2)} ${x2} ${y2}`;
    }
    return `M ${x1} ${y1} Q ${R((x1 + x2) / 2 - (dx >= 0 ? 1 : -1) * bulge * 2)} ${R((y1 + y2) / 2)} ${x2} ${y2}`;
  }
  if (shape === 'elbow' && Math.abs(dx) >= 2 && Math.abs(dy) >= 2) {
    // 圆角折线：先横后竖再横（主轴为横向）或先竖后横再竖
    const sx = dx >= 0 ? 1 : -1, sy = dy >= 0 ? 1 : -1;
    if (Math.abs(dx) >= Math.abs(dy)) {
      const mx = R(x1 + dx / 2);
      const r = Math.max(3, Math.min(12, Math.abs(dx) / 2, Math.abs(dy) / 2));
      return `M ${x1} ${y1} L ${R(mx - sx * r)} ${y1} Q ${mx} ${y1} ${mx} ${R(y1 + sy * r)} ` +
        `L ${mx} ${R(y2 - sy * r)} Q ${mx} ${y2} ${R(mx + sx * r)} ${y2} L ${x2} ${y2}`;
    }
    const my = R(y1 + dy / 2);
    const r = Math.max(3, Math.min(12, Math.abs(dy) / 2, Math.abs(dx) / 2));
    return `M ${x1} ${y1} L ${x1} ${R(my - sy * r)} Q ${x1} ${my} ${R(x1 + sx * r)} ${my} ` +
      `L ${R(x2 - sx * r)} ${my} Q ${x2} ${my} ${x2} ${R(my + sy * r)} L ${x2} ${y2}`;
  }
  if (shape === 'curve') {
    if (Math.abs(dx) >= Math.abs(dy)) {
      const c = Math.max(24, Math.round(Math.abs(dx) * 0.45));
      const sx = dx >= 0 ? 1 : -1;
      return `M ${x1} ${y1} C ${R(x1 + sx * c)} ${y1}, ${R(x2 - sx * c)} ${y2}, ${x2} ${y2}`;
    }
    const c = Math.max(24, Math.round(Math.abs(dy) * 0.45));
    const sy = dy >= 0 ? 1 : -1;
    return `M ${x1} ${y1} C ${x1} ${R(y1 + sy * c)}, ${x2} ${R(y2 - sy * c)}, ${x2} ${y2}`;
  }
  return `M ${x1} ${y1} L ${x2} ${y2}`;
}

/**
 * 关系图模型 → 可持久化 HTML（纯函数）。
 * nodes: [{text,x,y,w,h}]；edges: [[fromIdx,toIdx]] 或 [{from,to,shape}]（连线/箭头，可由视觉模型预置）。
 * 节点用绝对定位 div，连线用 SVG <path>（直线/圆角折线/曲线），保存后无需 JS 也能显示。
 */
export function buildGraphHtml(nodes, edges) {
  const list = (nodes || []).filter(Boolean);
  if (!list.length) return '';
  const uid = 'kg' + (gSeq++).toString(36);
  const items = list.map((n, i) =>
    `<div class="kg-graph-node" data-id="n${i}" style="left:${n.x}px;top:${n.y}px;min-width:${n.w}px;">` +
    `<span class="kg-graph-node-text">${escGraphText(n.text)}</span></div>`
  ).join('');
  const edgeObjs = (edges || []).map(e => ({
    from: Array.isArray(e) ? e[0] : e.from,
    to: Array.isArray(e) ? e[1] : e.to,
    shape: (!Array.isArray(e) && e.shape) || 'straight',
  })).filter(e => list[e.from] && list[e.to]);
  const lines = edgeObjs.map(e => {
    const d = graphPathData(list[e.from], list[e.to], e.shape, graphGroupContext(e, edgeObjs, list));
    return `<path class="kg-graph-line" data-from="${e.from}" data-to="${e.to}" data-shape="${e.shape}" d="${d}" ` +
      `marker-end="url(#${uid}-arrow)" />`;
  }).join('');
  // 画布按节点实际包围盒自适应：刚导入时不再空出右侧半块 / 下方大片空白。
  // 节点用 min-width 布局，实际宽度可能略大于 n.w，故每边多留半个 padding 余量。
  let maxX = 0, maxY = 0;
  list.forEach(n => {
    const x = (Number(n.x) || 0) + (Number(n.w) || 80);
    const y = (Number(n.y) || 0) + (Number(n.h) || 28);
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  });
  const W = Math.max(240, Math.ceil(maxX + G_PAD));
  const H = Math.max(160, Math.ceil(maxY + G_PAD));
  return '<div class="kg-graph" data-kg-graph="1" id="' + uid + '">' +
    '<div class="kg-graph-stage" style="width:' + W + 'px;height:' + H + 'px;">' +
    '<svg class="kg-graph-lines" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
    '<defs><marker id="' + uid + '-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
    '<path class="kg-graph-arrow" d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>' + lines + '</svg>' +
    items + '</div></div>';
}

/** Mermaid 层级图 → 位置化节点 + 连线索引（纯函数，供视觉模型链路用） */
export function mermaidToGraph(code) {
  const tree = mermaidToTree(code);
  if (!tree.nodes.size) return { nodes: [], edges: [] };
  const levels = new Map();
  const order = [];
  const walk = (id, lv, seen) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (!levels.has(lv)) levels.set(lv, []);
    levels.get(lv).push(id);
    order.push(id);
    (tree.children.get(id) || []).forEach(c => walk(c, lv + 1, seen));
  };
  const seen = new Set();
  tree.roots.forEach(r => walk(r, 0, seen));
  [...tree.nodes.keys()].forEach(k => { if (!seen.has(k)) walk(k, 0, seen); });
  const maxLv = Math.max(0, ...levels.keys());
  const nodes = [];
  const idx = new Map();
  [...levels.keys()].sort((a, b) => a - b).forEach(lv => {
    const row = levels.get(lv);
    const colW = Math.min(240, Math.floor((G_W - 32) / Math.max(1, maxLv + 1)));
    const rowH = Math.min(56, Math.floor((G_H - 32) / Math.max(1, row.length)));
    row.forEach((id, i) => {
      idx.set(id, nodes.length);
      const text = String(tree.nodes.get(id) || '').replace(/<br\s*\/?>/gi, ' ');
      nodes.push({
        text,
        x: 16 + lv * colW,
        y: 16 + i * rowH,
        w: Math.max(80, colW - 16),
        h: Math.max(26, rowH - 8),
      });
    });
  });
  const edges = [];
  tree.children.forEach((kids, p) => {
    if (!idx.has(p)) return;
    kids.forEach(c => { if (idx.has(c)) edges.push([idx.get(p), idx.get(c)]); });
  });
  return { nodes, edges };
}

/** 交叉对应 pairs → 左右两栏位置化节点 + 预置连线（纯函数） */
export function pairsToGraph(pairs, title) {
  const ps = (pairs || []).filter(p => p && (p.left || p.right));
  if (!ps.length) return { nodes: [], edges: [] };
  const nodes = [], edges = [];
  const step = Math.min(60, Math.floor((G_H - 32) / ps.length));
  ps.forEach((p, i) => {
    const y = 16 + i * step;
    const li = nodes.length;
    nodes.push({ text: String(p.left || '').trim(), x: 16, y, w: 300, h: 30 });
    const ri = nodes.length;
    nodes.push({ text: String(p.right || '').trim().replace(/\n/g, ' '), x: 440, y, w: 300, h: 30 });
    if (p.left && p.right) edges.push([li, ri]);
  });
  if (title) nodes.unshift({ text: String(title), x: 16, y: 2, w: 400, h: 24 });
  return { nodes, edges };
}

// ---------- Mermaid 代码 → 可渲染的层级文字 + 连线（代码只在中转，不显示给用户） ----------

const MERMAID_NODE_RE = /^\s*([A-Za-z0-9_-]+)\s*\[\s*"?([\s\S]*?)"?\s*\]\s*$/;
const MERMAID_EDGE_RE = /^\s*([A-Za-z0-9_-]+)\s*-->\s*([A-Za-z0-9_-]+)\s*$/;

/** 解析 Mermaid flowchart（容忍代码围栏），返回 {dir, nodes, edges}（纯函数） */
export function parseMermaidFlow(code) {
  let s = String(code || '').trim();
  const fence = s.match(/```(?:mermaid)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const nodes = new Map();
  const edges = [];
  let dir = 'LR';
  const addNode = (id, label) => { if (id && !nodes.has(id)) nodes.set(id, String(label || '').trim()); };
  // 匹配行内 `ID["label"]` token（视觉模型常把 A["x"] --> B["y"] 写在同一行）
  const tokenRe = /([A-Za-z0-9_-]+)\s*\[\s*"?([^\]"\n]*)"?\s*\]/g;
  for (const line of s.split(/\r?\n/)) {
    const d = line.match(/^\s*(?:flowchart|graph)\s+(LR|TD|TB|RL|BT)\b/i);
    if (d) { dir = /TD|TB/i.test(d[1]) ? 'TD' : 'LR'; continue; }
    const arrow = line.search(/--+>/);
    if (arrow >= 0) {
      const left = line.slice(0, arrow);
      const right = line.slice(arrow).replace(/^--+>\s*/, '');
      const lTok = [...left.matchAll(tokenRe)];
      const rTok = [...right.matchAll(tokenRe)];
      lTok.forEach(t => addNode(t[1], t[2]));
      rTok.forEach(t => addNode(t[1], t[2]));
      const lId = left.trim().match(/^([A-Za-z0-9_-]+)$/);
      const rId = right.trim().match(/^([A-Za-z0-9_-]+)$/);
      const lid = lId ? lId[1] : (lTok[0] && lTok[0][1]);
      const rid = rId ? rId[1] : (rTok[0] && rTok[0][1]);
      addNode(lid, lTok[0] && lTok[0][2]);
      addNode(rid, rTok[0] && rTok[0][2]);
      if (lid && rid) edges.push([lid, rid]);
      continue;
    }
    const e = line.match(MERMAID_EDGE_RE);
    if (e) { edges.push([e[1], e[2]]); continue; }
    const n = line.match(MERMAID_NODE_RE);
    if (n && !nodes.has(n[1])) nodes.set(n[1], n[2].trim());
  }
  return { dir, nodes, edges };
}

/** Mermaid → 树结构 {dir, nodes, children, roots}（纯函数） */
export function mermaidToTree(code) {
  const { dir, nodes, edges } = parseMermaidFlow(code);
  const children = new Map([...nodes.keys()].map(k => [k, []]));
  const indeg = new Map([...nodes.keys()].map(k => [k, 0]));
  const seenEdge = new Set();
  for (const [a, b] of edges) {
    if (!nodes.has(a) || !nodes.has(b) || a === b) continue;
    const key = a + '>' + b;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    children.get(a).push(b);
    indeg.set(b, indeg.get(b) + 1);
  }
  let roots = [...nodes.keys()].filter(k => indeg.get(k) === 0);
  if (!roots.length && nodes.size) roots.push(nodes.keys().next().value);
  return { dir, nodes, children, roots };
}

function escFlowLabel(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
}

/** Mermaid → 层级树 HTML（带 CSS 连线），插入后直接可见（纯函数） */
export function mermaidToFlowHtml(code) {
  const tree = mermaidToTree(code);
  if (!tree.nodes.size) return '';
  const seen = new Set();
  const render = (id) => {
    if (seen.has(id)) return '';
    seen.add(id);
    const kids = (tree.children.get(id) || []).filter(k => !seen.has(k));
    const inner = kids.length ? '<ul>' + kids.map(render).join('') + '</ul>' : '';
    return '<li><span class="kg-flow-node">' + escFlowLabel(tree.nodes.get(id)) + '</span>' + inner + '</li>';
  };
  const body = tree.roots.map(render).filter(Boolean).join('');
  if (!body) return '';
  return '<div class="kg-flow-tree kg-flow-' + (tree.dir === 'TD' ? 'td' : 'lr') + '"><ul>' + body + '</ul></div>';
}

/** Mermaid → 带层级连线的纯文本（无富文本环境时的回退，纯函数） */
export function mermaidToOutline(code) {
  const tree = mermaidToTree(code);
  if (!tree.nodes.size) return '';
  const seen = new Set();
  const lines = [];
  const walk = (id, prefix, last, isRoot) => {
    if (seen.has(id)) return;
    seen.add(id);
    const label = String(tree.nodes.get(id) || '').replace(/<br\s*\/?>/gi, ' ');
    lines.push(isRoot ? label : prefix + (last ? '└─ ' : '├─ ') + label);
    const kids = (tree.children.get(id) || []).filter(k => !seen.has(k));
    const next = isRoot ? '' : prefix + (last ? '   ' : '│  ');
    kids.forEach((k, i) => walk(k, next, i === kids.length - 1, false));
  };
  tree.roots.forEach((r, i) => walk(r, '', i === tree.roots.length - 1, true));
  return lines.join('\n');
}
