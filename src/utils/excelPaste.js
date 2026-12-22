// src/utils/excelPaste.js
// ============ Excel 剪贴板 → 可编辑表格 ============
// Excel/WPS/Numbers 复制一片单元格时，剪贴板里同时有：
//   text/html : <table class="xl65" style="...mso-..."><colgroup>…<td ...>…</table>
//   text/plain: 用 Tab 分列、换行分行的纯文本
// 本工具把两种来源统一转成项目里的可编辑表格对象 <table class="kg-ocr-table">，
// 并额外输出二维数组，供表格编辑器从选中格开始铺开多行多列。
//
// 设计原则：
// 1. 只认「表格」剪贴板，普通文字/单格内容一律返回 none，不误伤原有五档净化逻辑；
// 2. 应用内部复制的表格（已带 kg-ocr-table）原样保留，交回原逻辑处理，避免丢样式类；
// 3. 合并单元格的 colspan / rowspan 按 Excel 给出的值保留；
// 4. 单元格内只保留基础文字样式（b/i/u/strong/em 与颜色），剥掉 mso 垃圾样式与脚本。

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ESC[c]);

/** 单元格内允许保留的内联标签（基础文字样式） */
const KEEP_INLINE = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'SPAN', 'FONT', 'SUB', 'SUP', 'BR']);
/** span/font 上允许保留的样式属性白名单（含字号 / 竖排 / 对齐，尽量保留 Excel 的可见格式） */
const KEEP_STYLE_PROP = /^(color|background-color|background|font-weight|font-style|font-size|font-family|text-decoration(?:-line)?|text-align|vertical-align|writing-mode|text-orientation|direction)$/i;
/** 单元格级样式白名单：底色 / 竖排 / 对齐 / 字号（写到 td，让底色铺满整格） */
const CELL_STYLE_PROP = /^(background-color|background|writing-mode|text-orientation|text-align|vertical-align|direction)$/i;

/**
 * 清洗单元格 innerHTML：去掉 mso 垃圾样式/类名/事件属性，只留基础文字样式。
 * 用 template 解析，避免正则切标签出错。
 */
function sanitizeCellInner(inner) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(inner || '');
  const walk = (node) => {
    [...node.children].forEach(child => {
      if (!KEEP_INLINE.has(child.tagName)) {
        // 未知标签 → 摊平成文字（保留其子内容）
        const frag = document.createDocumentFragment();
        while (child.firstChild) frag.appendChild(child.firstChild);
        child.replaceWith(frag);
        return;
      }
      [...child.attributes].forEach(a => {
        const name = a.name.toLowerCase();
        if (name.startsWith('on')) { child.removeAttribute(a.name); return; }
        if (name === 'style') {
          const kept = String(a.value || '').split(';')
            .map(s => s.trim()).filter(s => KEEP_STYLE_PROP.test(s.split(':')[0] || ''))
            .join(';');
          if (kept) child.setAttribute('style', kept);
          else child.removeAttribute(a.name);
          return;
        }
        if (name === 'class') {
          const kept = String(a.value || '').split(/\s+/)
            .filter(c => /^(?:kg-|hl-)/i.test(c)).join(' ');
          if (kept) child.setAttribute('class', kept);
          else child.removeAttribute(a.name);
          return;
        }
        if (name !== 'colspan' && name !== 'rowspan') child.removeAttribute(a.name);
      });
      walk(child);
    });
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

/**
 * 取单元格自身允许保留的基础样式（Excel 常把字体/颜色写在 <td style> 上）。
 * 只留颜色/加粗/斜体/下划线，剥掉 mso 垃圾样式。
 */
function cellStyleAttr(cell) {
  const raw = String(cell.getAttribute('style') || '');
  const kept = raw.split(';').map(s => s.trim()).filter(s => {
    const prop = (s.split(':')[0] || '').trim().toLowerCase();
    return KEEP_STYLE_PROP.test(prop);
  }).join(';');
  return kept ? ` style="${kept.replace(/"/g, '')}"` : '';
}

/**
 * 取单元格自身的「格级样式」（底色 / 竖排 / 对齐），写到目标 td，避免底色只圈住文字。
 * Excel 竖排常见写法：mso-text-rotate:270 / writing-mode:tb-rl / vertical-lr。
 * @returns {string} 可直接 setAttribute('style', ...) 的样式串
 */
function cellBlockStyle(cell) {
  const raw = String(cell.getAttribute('style') || '');
  const parts = [];
  for (const s of raw.split(';')) {
    const i = s.indexOf(':');
    if (i < 0) continue;
    const prop = s.slice(0, i).trim().toLowerCase();
    const val = s.slice(i + 1).trim();
    if (!CELL_STYLE_PROP.test(prop)) continue;
    let v = val;
    if (prop === 'writing-mode') {
      if (/tb-rl|vertical-rl|270/.test(v)) v = 'vertical-rl';
      else if (/lr-tb|vertical-lr/.test(v)) v = 'vertical-lr';
    }
    parts.push(prop + ':' + v);
  }
  // mso-text-rotate:270 或 90 通常表示竖排
  if (/mso-text-rotate\s*:\s*(270|90)/i.test(raw) && !parts.some(p => p.startsWith('writing-mode'))) {
    parts.push('writing-mode:vertical-rl');
  }
  return parts.join(';');
}

/**
 * 从 HTML 里取出第一张表，转成结构化表格 + 二维数据。
 * @returns {{tableHtml:string, grid:Array<Array<{text:string,html:string,colspan:number,rowspan:number}>>}|null}
 */
function fromHtmlTable(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  const src = tpl.content.querySelector('table');
  if (!src) return null;
  const rows = [...src.querySelectorAll('tr')].filter(tr => tr.querySelector('td,th'));
  if (!rows.length) return null;

  const grid = rows.map(tr => [...tr.children]
    .filter(c => /^(TD|TH)$/.test(c.tagName))
    .map(c => {
      const colspan = Math.max(1, Math.min(50, parseInt(c.getAttribute('colspan'), 10) || 1));
      const rowspan = Math.max(1, Math.min(50, parseInt(c.getAttribute('rowspan'), 10) || 1));
      const inner = sanitizeCellInner(c.innerHTML);
      // Excel 常把字体/颜色写在 td 自身：转成 <span style> 包住内容，随单元格一起搬迁
      const ownStyle = cellStyleAttr(c);
      const html = ownStyle ? `<span${ownStyle}>${inner}</span>` : inner;
      // 格级样式（底色 / 竖排 / 对齐）单独留着，写到目标 td，底色才能铺满整格
      const blockStyle = cellBlockStyle(c);
      return { text: (c.textContent || '').replace(/\s+/g, ' ').trim(), html, colspan, rowspan, blockStyle };
    }));

  const body = grid.map(cells => '<tr>' + cells.map(c =>
    `<td${c.colspan > 1 ? ` colspan="${c.colspan}"` : ''}${c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ''}${c.blockStyle ? ` style="${c.blockStyle.replace(/"/g, '')}"` : ''}>${c.html || '&nbsp;'}</td>`
  ).join('') + '</tr>').join('');
  return { tableHtml: '<table class="kg-ocr-table"><tbody>' + body + '</tbody></table>', grid };
}

/** 把纯文本（Tab 分列 / 换行分行）转成结构化表格 + 二维数据 */
function fromPlainGrid(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
    .map(l => l.replace(/\u00a0/g, ' ')).filter(l => l.trim() !== '');
  if (lines.length < 2) return null;
  const grid = lines.map(line => {
    const parts = line.split('\t');
    if (parts.length < 2) return null; // 没有 Tab，不是表格
    return parts.map(p => {
      const t = p.trim();
      return { text: t, html: escapeHtml(t), colspan: 1, rowspan: 1 };
    });
  });
  if (grid.some(r => !r)) return null;
  const body = grid.map(cells => '<tr>' + cells.map(c => `<td>${c.html || '&nbsp;'}</td>`).join('') + '</tr>').join('');
  return { tableHtml: '<table class="kg-ocr-table"><tbody>' + body + '</tbody></table>', grid };
}

/** 判定是否为「真正的表格区域」而非单个单元格：至少 2 行，或 1 行但有多列/合并 */
function isRealGrid(grid) {
  if (!grid || !grid.length) return false;
  const totalCols = grid.reduce((n, r) => n + r.reduce((m, c) => m + (c.colspan || 1), 0), 0);
  const hasMerge = grid.some(r => r.some(c => (c.colspan || 1) > 1 || (c.rowspan || 1) > 1));
  return grid.length >= 2 || totalCols >= 2 || hasMerge;
}

/**
 * 检测剪贴板是否含「表格」内容并给出转换结果。
 * @param {string} html 剪贴板 text/html
 * @param {string} text 剪贴板 text/plain
 * @returns {{kind:'none'}|{kind:'internal', html:string}|{kind:'excel', tableHtml:string, grid:Array}}
 */
export function detectExcelTable(html, text) {
  const h = String(html || '');
  const t = String(text || '');

  // ① 应用内部复制的表格：已带 kg-ocr-table，原样交回原逻辑，保留样式类
  if (/<table[^>]*\bclass\s*=\s*["'][^"']*\bkg-ocr-table\b/i.test(h)) {
    return { kind: 'internal', html: h };
  }

  // ② HTML 表格：Excel/WPS 复制通常带 mso 样式或 xl 类名；普通网页表格也一并支持
  if (/<table[\s>]/i.test(h)) {
    const converted = fromHtmlTable(h);
    if (converted && isRealGrid(converted.grid)) return { kind: 'excel', ...converted };
  }

  // ③ 纯文本 Tab 表格：至少两行、每行至少两列
  const converted = fromPlainGrid(t);
  if (converted && isRealGrid(converted.grid)) return { kind: 'excel', ...converted };

  return { kind: 'none' };
}

/** 仅判定是否为需要转换的 Excel 表格（便于入口快速分流） */
export function isExcelTableClipboard(html, text) {
  return detectExcelTable(html, text).kind === 'excel';
}

/** 把 grid 转成规范的 Tab 分隔文本（供批量录入按行/列解析），合并单元格按 colspan 留空占位 */
export function gridToTsv(grid) {
  if (!grid || !grid.length) return '';
  return grid.map(cells => cells.map(c => String(c.text || '').replace(/\t/g, ' ')).join('\t')).join('\n');
}

/**
 * 把二维 grid 从指定起点铺进一张已有表格的单元格（供表格编辑器使用）。
 * 直接改写传入的 table DOM（克隆的 work），返回写入的格子数。
 * @param {HTMLTableElement} table 目标表格（会被修改）
 * @param {Array} grid detectExcelTable 返回的 grid
 * @param {HTMLTableCellElement} startCell 起始单元格
 */
export function fillGridIntoTable(table, grid, startCell, { grow = true, withFormat = true } = {}) {
  if (!table || !grid || !grid.length || !startCell) return 0;
  const rows = [...table.querySelectorAll('tr')];
  const startRow = rows.indexOf(startCell.parentElement);
  if (startRow < 0) return 0;

  // 建立「物理坐标(r,c) → 覆盖它的单元格」映射：合并单元格按其 rowspan/colspan 占据多个坐标，
  // 这样无论起点落在跨行还是跨列合并格里，都能找到真正该写入的那个 td。
  const cover = new Map();       // "r:c" -> cell
  const cellAt = new Map();      // cell -> {r, c} 单元格左上角物理坐标
  const rebuildCover = () => {
    cover.clear(); cellAt.clear();
    rows.forEach((tr, ri) => {
      let ci = 0;
      [...tr.children].forEach((c) => {
        while (cover.has(`${ri}:${ci}`)) ci++;   // 被上方 rowspan 占住的位置右移
        const rs = Math.max(1, parseInt(c.getAttribute('rowspan'), 10) || 1);
        const cs = Math.max(1, parseInt(c.getAttribute('colspan'), 10) || 1);
        cellAt.set(c, { r: ri, c: ci });
        for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) cover.set(`${ri + dr}:${ci + dc}`, c);
        ci += cs;
      });
    });
  };
  rebuildCover();

  const startPos = cellAt.get(startCell);
  const baseR = startPos ? startPos.r : startRow;
  const baseC = startPos ? startPos.c : 0;
  const gridWidth = Math.max(...grid.map(r => r.reduce((n, c) => n + (c.colspan || 1), 0)));
  const needCols = baseC + gridWidth;
  const needRows = baseR + grid.length;

  // 数据超出当前表格范围时补行补列，避免只粘进一半
  if (grow) {
    rows.forEach((tr, ri) => {
      let w = 0;
      [...tr.children].forEach(c => {
        const p = cellAt.get(c);
        if (p) w = Math.max(w, p.c + (parseInt(c.getAttribute('colspan'), 10) || 1));
      });
      while (w < needCols) { tr.appendChild(document.createElement('td')); w++; }
    });
    const tbody = table.querySelector('tbody') || table;
    while (rows.length < needRows) {
      const tr = document.createElement('tr');
      const fresh = [];
      for (let i = 0; i < needCols; i++) { const td = document.createElement('td'); tr.appendChild(td); fresh.push(td); }
      tbody.appendChild(tr);
      rows.push(tr);
      fresh.forEach((td, i) => cellAt.set(td, { r: rows.length - 1, c: i }));
    }
    rebuildCover();
  }

  let written = 0;
  grid.forEach((cells, dr) => {
    let dc = 0;
    cells.forEach((cell) => {
      // 源格若跨行跨列，目标按左上角写入一次；被合并覆盖的后续坐标自然映射到同一格
      const target = cover.get(`${baseR + dr}:${baseC + dc}`);
      if (target) {
        if (withFormat) {
          // 带格式：写回内容 + 格级样式（底色 / 竖排 / 对齐），底色铺满整格
          target.innerHTML = cell.html || '&nbsp;';
          if (cell.blockStyle) target.setAttribute('style', cell.blockStyle);
        } else {
          // 纯文本：只取文字，清掉目标格原有样式
          target.textContent = cell.text || '';
          target.removeAttribute('style');
        }
        written++;
      }
      dc += cell.colspan || 1;
    });
  });
  return written;
}
