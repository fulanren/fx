// src/utils/ocrTable.js
// 从 Tesseract blocks 的词级坐标重建「规则表格」为 HTML <table>。
// 纯函数，不依赖 DOM / 存储，便于 node 直接测试。
//
// 思路（v2，修复合并单元格/居中文字导致的列错乱）：
//  1) 展平 blocks → words（text + bbox），按 y 中心聚类成行；
//  2) 用「全局 x 投影空白带」找列分隔线：某段 x 上绝大多数行都没有词覆盖，即为列间隙；
//  3) 每行按词中心 x 落入列区间归位，同列词合并成一个单元格；词若横跨多条分隔线则 colspan；
//  4) 连续多行且每行至少 2 列有词（或单个词跨多列=合并单元格行）→ 判定为表格；首行作表头；
//  5) 生成 HTML（首行 th），并把原文里对应行替换为占位符 ⟦TBLn⟧；
//  6) 占位符随文本进入题目解析器，导入前再回填成 HTML。
//
// 说明：本地 Tesseract 只给词坐标、不给表格线，多层合并单元格无法 100% 还原；
// 配置了 AI 视觉模型时由 visionOcr.js 直接输出结构化表格，本模块作为离线兜底。

const PH_OPEN = '\u27E6'; // ⟦
const PH_CLOSE = '\u27E7'; // ⟧
export const tablePlaceholder = (i) => `${PH_OPEN}TBL${i}${PH_CLOSE}`;
export const TABLE_PLACEHOLDER_RE = /\u27E6TBL\d+\u27E7/g;

function boxOf(b) {
  if (!b) return null;
  if (Array.isArray(b) && b.length >= 4) {
    const [x0, y0, x1, y1] = b.map(Number);
    return [x0, y0, x1, y1].every(Number.isFinite) ? { x0, y0, x1, y1 } : null;
  }
  const x0 = Number(b.x0), y0 = Number(b.y0), x1 = Number(b.x1), y1 = Number(b.y1);
  return [x0, y0, x1, y1].every(Number.isFinite) ? { x0, y0, x1, y1 } : null;
}

/** 展平 Tesseract v5 blocks → [{ text, bbox }] */
export function collectWords(blocks) {
  const words = [];
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    if (Array.isArray(node.words) && node.words.length) {
      for (const w of node.words) {
        const text = String((w && w.text) || '').trim();
        const bbox = boxOf(w && w.bbox);
        if (text && bbox) words.push({ text, bbox });
      }
      return;
    }
    for (const key of ['blocks', 'paragraphs', 'lines']) {
      if (Array.isArray(node[key])) walk(node[key], depth + 1);
    }
  };
  walk(blocks, 0);
  return words;
}

/** 按 y 中心聚类成行 */
export function groupRows(words) {
  const ws = words.slice().sort((a, b) => (a.bbox.y0 - b.bbox.y0) || (a.bbox.x0 - b.bbox.x0));
  const rows = [];
  for (const w of ws) {
    const cy = (w.bbox.y0 + w.bbox.y1) / 2;
    const h = Math.max(1, w.bbox.y1 - w.bbox.y0);
    const last = rows[rows.length - 1];
    if (last && Math.abs(cy - last.cy) <= Math.max(h, last.h) * 0.6) {
      last.words.push(w);
      last.cy = (last.cy * (last.words.length - 1) + cy) / last.words.length;
      last.h = Math.max(last.h, h);
    } else {
      rows.push({ words: [w], cy, h });
    }
  }
  rows.forEach(r => r.words.sort((a, b) => a.bbox.x0 - b.bbox.x0));
  return rows;
}

const norm = (s) => String(s || '').replace(/\s+/g, '');

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function median(arr) {
  const a = arr.filter(n => Number.isFinite(n)).slice().sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
}

/**
 * 用「行内词间隙投票」找列分隔线。
 * 旧版用全局 x 投影：长文字单元格会在很多 x 上有词覆盖，把真正的列间隙填平，
 * 结果把 5 列识别成 3 列、表头两列挤成一格。改为逐行看相邻词的水平间隙，
 * 同一位置的间隙在多行重复出现才是列边界；合并单元格那一行不提供间隙，不影响投票。
 */
function detectBordersAt(rows, gapFactor) {
  const medH = median(rows.map(r => r.h)) || 14;
  const minGap = Math.max(3, medH * gapFactor);
  const cands = [];
  rows.forEach((r, ri) => {
    const ws = r.words.slice().sort((a, b) => a.bbox.x0 - b.bbox.x0);
    for (let i = 0; i + 1 < ws.length; i++) {
      const gap = ws[i + 1].bbox.x0 - ws[i].bbox.x1;
      if (gap >= minGap) cands.push({ x: (ws[i].bbox.x1 + ws[i + 1].bbox.x0) / 2, ri });
    }
  });
  if (!cands.length) return [];
  cands.sort((a, b) => a.x - b.x);
  const tol = medH * 1.2;
  const clusters = [];
  for (const c of cands) {
    const last = clusters[clusters.length - 1];
    if (last && c.x - last.last <= tol) {
      last.xs.push(c.x);
      last.rows.add(c.ri);
      last.last = c.x;
    } else {
      clusters.push({ xs: [c.x], rows: new Set([c.ri]), last: c.x });
    }
  }
  const support = Math.max(2, Math.ceil(rows.length * 0.25));
  const borders = [];
  for (const cl of clusters) {
    if (cl.rows.size < support) continue;
    if (cl.xs[cl.xs.length - 1] - cl.xs[0] > medH * 2.5) continue;
    borders.push(cl.xs.reduce((s, x) => s + x, 0) / cl.xs.length);
  }
  const merged = [];
  for (const x of borders) {
    if (!merged.length || x - merged[merged.length - 1] > medH * 1.5) merged.push(x);
  }
  return merged;
}

function detectColumnBorders(rows) {
  const strict = detectBordersAt(rows, 0.9);
  if (strict.length >= 2) return strict;
  const loose = detectBordersAt(rows, 0.55);
  return loose.length > strict.length ? loose : strict;
}

/** 词中心 x 落在第几列（borders 左侧的边界数量） */
function colIndexOf(x, borders) {
  let n = 0;
  for (const b of borders) if (x > b) n++;
  return n;
}

/** 把一行的词按列边界归位，返回每列的 {text, words, colspan} */
function cellsByBorders(row, borders, nCols) {
  const cells = Array.from({ length: nCols }, () => ({ text: '', words: [], colspan: 1 }));
  for (const w of row.words) {
    const cx = (w.bbox.x0 + w.bbox.x1) / 2;
    const cs = colIndexOf(w.bbox.x0, borders);
    const ce = colIndexOf(w.bbox.x1, borders);
    const span = Math.max(1, ce - cs + 1);
    // 横跨多列的词（合并单元格）必须按起始列归位；按中心列归位会被 clamp 截掉 colspan。
    const ci = span > 1 ? cs : colIndexOf(cx, borders);
    if (ci >= nCols) continue;
    cells[ci].text += w.text;
    cells[ci].words.push(w);
    cells[ci].colspan = Math.max(cells[ci].colspan, span);
  }
  return cells;
}

const countNonEmpty = (cells) => cells.filter(c => c.text.trim()).length;

/** 单个词横跨 >=1 条分隔线（合并单元格行，如「方法论」一格里一段长文字） */
function hasWideCell(cells, borders) {
  if (!borders.length) return false;
  for (const c of cells) {
    if (!c.words.length) continue;
    const minx = Math.min.apply(null, c.words.map(w => w.bbox.x0));
    const maxx = Math.max.apply(null, c.words.map(w => w.bbox.x1));
    for (const b of borders) if (minx < b && maxx > b) return true;
  }
  return false;
}

/** 判断一组行是否是「选项列表」（A./B./C./D. 两列排布），不是表格 */
function isOptionGroupCells(group) {
  if (group.length < 2) return false;
  const letters = [];
  for (const cells of group) {
    const first = (cells[0] && cells[0].text || '').trim();
    const m = first && first.match(/^\(?\s*([A-Ha-h])\s*[.、．)）：:]/);
    if (!m) return false;
    letters.push(m[1].toUpperCase().charCodeAt(0) - 65);
  }
  if (new Set(letters).size < 2) return false;
  for (let i = 1; i < letters.length; i++) if (letters[i] < letters[i - 1]) return false;
  return true;
}

/**
 * 从 blocks 检测规则表格。
 * @returns {Array<{startRow,endRow,html,plain,rowTexts}>}
 */
export function detectTables(blocks) {
  const words = collectWords(blocks);
  if (words.length < 4) return [];
  const rows = groupRows(words);
  if (rows.length < 2) return [];

  const borders = detectColumnBorders(rows);
  if (!borders.length) return []; // 至少要有 1 条分隔线 => 2 列
  const nCols = borders.length + 1;
  if (nCols < 2 || nCols > 20) return [];

  let rowCells = rows.map(row => cellsByBorders(row, borders, nCols));

  // 边界估计偏右时最右列可能整列为空：删掉全空列，避免表格里多出一列空白。
  const keep = [];
  for (let c = 0; c < nCols; c++) {
    if (rowCells.some(cs => cs[c] && cs[c].text.trim())) keep.push(c);
  }
  if (keep.length && keep.length < nCols) {
    rowCells = rowCells.map(cs => keep.map(c => {
      const cell = { ...cs[c] };
      let span = 1;
      for (let k = c + 1; k < c + (cs[c].colspan || 1); k++) if (keep.indexOf(k) >= 0) span++;
      cell.colspan = span;
      return cell;
    }));
    nCols = keep.length;
  }
  if (nCols < 2) return [];

  const strong = rowCells.map(cs => countNonEmpty(cs) >= 2);
  const isTableRow = rowCells.map((cs, ri) => strong[ri] || (!strong[ri] && countNonEmpty(cs) >= 1 && hasWideCell(cs, borders)));

  const tables = [];
  let i = 0;
  while (i < rows.length) {
    if (!isTableRow[i]) { i++; continue; }
    let j = i;
    while (j + 1 < rows.length && isTableRow[j + 1]) j++;
    const strongRows = [];
    for (let k = i; k <= j; k++) if (strong[k]) strongRows.push(rowCells[k]);
    if (strongRows.length >= 2 && !isOptionGroupCells(strongRows)) {
      const group = rowCells.slice(i, j + 1);
      const html = buildTableHtml(group, nCols);
      const rowTexts = group.map(cs => cs.map(c => c.text).join(' '));
      const plain = rowTexts.join('\n');
      tables.push({ startRow: i, endRow: j, html, plain, rowTexts });
      i = j + 1;
      continue;
    }
    i++;
  }
  return tables;
}

function buildTableHtml(group, nCols) {
  // 首行只有在「明显比数据行短」时才当表头：否则长文字的数据行会被错标成 th。
  const avgLen = (cells) => {
    const a = cells.map(c => c.text.trim().length).filter(Boolean);
    return a.length ? a.reduce((s, n) => s + n, 0) / a.length : 0;
  };
  const firstLen = avgLen(group[0] || []);
  const restLen = group.length > 1
    ? group.slice(1).reduce((s, cs) => s + avgLen(cs), 0) / (group.length - 1)
    : 0;
  const hasHeader = group.length > 1 && firstLen > 0 && firstLen <= 12 && restLen > firstLen * 1.25;
  const body = group.map((cells, ri) => {
    const tag = ri === 0 && hasHeader ? 'th' : 'td';
    let html = '<tr>';
    let idx = 0;
    while (idx < nCols) {
      const c = cells[idx];
      if (!c || !c.text.trim()) {
        html += `<${tag}></${tag}>`;
        idx++;
        continue;
      }
      const span = Math.min(Math.max(1, c.colspan || 1), nCols - idx);
      html += `<${tag}${span > 1 ? ` colspan="${span}"` : ''}>${esc(c.text)}</${tag}>`;
      idx += span;
    }
    return html + '</tr>';
  }).join('');
  return '<table class="kg-ocr-table"><tbody>' + body + '</tbody></table>';
}

/**
 * 判断 data.text 的某一行是否属于表格区域。
 * OCR 正文行的词序会交错（两列文字拼在同一行），不能靠整行字符串精确匹配，
 * 改为看该行字符/四字片段有多少落在表格词汇里。
 */
function makeTableLineTester(rowTexts) {
  const words = [];
  (rowTexts || []).forEach(t => words.push(...String(t).split(/\s+/).filter(Boolean)));
  const all = norm(words.join(''));
  const chars = new Set(all);
  const grams = new Set();
  for (const w of words) {
    const n = norm(w);
    for (let i = 0; i + 4 <= n.length; i++) grams.add(n.slice(i, i + 4));
  }
  return (line) => {
    const l = norm(line);
    if (!l) return false;
    if (all.indexOf(l) >= 0) return true;
    let hitChars = 0;
    for (const ch of l) if (chars.has(ch)) hitChars++;
    if (hitChars / l.length >= 0.82) return true;
    let total = 0, hit = 0;
    for (let i = 0; i + 4 <= l.length; i += 2) {
      total++;
      if (grams.has(l.slice(i, i + 4))) hit++;
    }
    return total > 0 && hit / total >= 0.55;
  };
}

/**
 * 把 OCR 文本里的表格行替换为占位符，返回 { text, tables }。
 * tables 带 html/plain，供导入前回填。
 */
export function buildTableEnhancedText(data, rawText, placeholderOffset = 0) {
  const text = String(rawText || (data && data.text) || '');
  let detected = [];
  try { detected = detectTables(data && data.blocks); } catch (e) { detected = []; }
  if (!detected.length) return { text, tables: [], enhanced: false };

  const lines = text.split('\n');
  const tables = [];
  let cursor = 0;
  for (const t of detected) {
    if (!t.rowTexts || !t.rowTexts.length) continue;
    const isTableLine = makeTableLineTester(t.rowTexts);
    let found = -1;
    for (let k = cursor; k < lines.length; k++) {
      if (isTableLine(lines[k])) { found = k; break; }
    }
    if (found < 0) continue;
    let end = found;
    while (end + 1 < lines.length && isTableLine(lines[end + 1])) end++;
    const idx = tables.length + placeholderOffset;
    const ph = tablePlaceholder(idx);
    lines.splice(found, end - found + 1, ph);
    cursor = found + 1;
    tables.push({ placeholder: ph, html: t.html, plain: t.plain });
  }

  if (!tables.length) return { text, tables: [], enhanced: false };
  return { text: lines.join('\n'), tables, enhanced: true };
}

/** 把题干/材料里的占位符回填成可读文本（纯文本字段用） */
export function restorePlain(text, tables) {
  let out = String(text == null ? '' : text);
  const list = Array.isArray(tables) ? tables : [];
  list.forEach(t => {
    if (!t || !t.placeholder) return;
    out = out.split(t.placeholder).join(t.plain || '（表格）');
  });
  return out;
}

/** 把含占位符的纯文本转成富文本 HTML：占位符→<table>，其余文字转义并换行转 <br> */
export function restoreRichHtml(text, tables) {
  const src = String(text == null ? '' : text);
  const list = Array.isArray(tables) ? tables : [];
  if (!list.some(t => t && t.placeholder && src.indexOf(t.placeholder) >= 0)) return '';
  // 按占位符切段
  const parts = [];
  let rest = src;
  let guard = 0;
  while (rest && guard++ < 200) {
    let hit = null, pos = -1;
    for (const t of list) {
      const p = rest.indexOf(t.placeholder);
      if (p >= 0 && (pos < 0 || p < pos)) { pos = p; hit = t; }
    }
    if (!hit) { parts.push({ text: rest }); break; }
    if (pos > 0) parts.push({ text: rest.slice(0, pos) });
    parts.push({ html: hit.html });
    rest = rest.slice(pos + hit.placeholder.length);
  }
  return parts.map(p => p.html ? p.html : esc(p.text).replace(/\n/g, '<br>')).join('');
}
