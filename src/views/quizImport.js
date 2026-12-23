// src/views/quizImport.js
// 导入 PDF / Word / Excel / CSV / 图片 / TXT 识别题目，预览后批量导入。
// - 批量录入弹窗里点「📄 导入文件识别」或题目管理页点「📄 试卷导入」共用本弹窗。
// - 文本解析在 src/utils/quizPaperParse.js（四类答案布局：无答案 / 一题一答案 / 按章节共用答案 / 答案放在所有题干后）。

import { el, clear } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { parsePaperText, rowsToPaperText, parseCsvRows } from '../utils/quizPaperParse.js';
import * as quiz from '../utils/quizStore.js';
import { bindMaterialsToQuestions, materialOfQuestion, updateMaterial, ensureMaterial } from '../utils/quizMaterials.js';
import { TABLE_PLACEHOLDER_RE, restorePlain, restoreRichHtml } from '../utils/ocrTable.js';
import { applyRichHtml } from '../utils/quizRich.js';
import { readOcrMode, buildOcrModePicker } from '../utils/ocrMode.js';

// OCR 表格回填：识别时表格行换成 ⟦TBLn⟧ 占位符，题目解析后回填成可读文本 / 富文本。
// tables 是本次识别累计的 [{ placeholder, html, plain }]，按弹窗 fresh 收集。
const TABLE_OFF = { list: [] };
function resetTables() { TABLE_OFF.list = []; }
function collectTables(tables) {
  if (!Array.isArray(tables)) return;
  tables.forEach(t => { if (t && t.placeholder) TABLE_OFF.list.push(t); });
}
function hasTablePlaceholder(text) {
  return !!text && TABLE_PLACEHOLDER_RE.test(String(text));
}
/** 把题目各文本字段里的占位符回填：纯文本字段→可读文本，并生成对应富文本字段（含 <table>） */
function hydrateQuestionTables(q) {
  if (!TABLE_OFF.list.length || !q) return q;
  const pair = [
    ['stem', 'stemHtml'],
    ['extraText', 'extraHtml'],
    ['analysis', 'analysisHtml'],
    ['answer', 'answerHtml'],
  ];
  pair.forEach(([plainKey, htmlKey]) => {
    const val = q[plainKey];
    if (!val || !hasTablePlaceholder(val)) return;
    const rich = restoreRichHtml(val, TABLE_OFF.list);
    if (rich) q[htmlKey] = rich;
    q[plainKey] = restorePlain(val, TABLE_OFF.list);
  });
  if (Array.isArray(q.options)) q.options.forEach(o => {
    if (o && o.text && hasTablePlaceholder(o.text)) {
      const rich = restoreRichHtml(o.text, TABLE_OFF.list);
      if (rich) o.html = rich;
      o.text = restorePlain(o.text, TABLE_OFF.list);
    }
  });
  return q;
}

// 材料分组序号：一、二、三……（超过 999 回退阿拉伯数字）
function cnNum(n) {
  n = Number(n) || 0;
  if (n <= 0 || n > 999) return String(n);
  const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (n < 10) return d[n];
  if (n < 20) return '十' + (n % 10 ? d[n % 10] : '');
  if (n < 100) return d[Math.floor(n / 10)] + '十' + (n % 10 ? d[n % 10] : '');
  const h = Math.floor(n / 100), r = n % 100;
  return d[h] + '百' + (r ? (r < 10 ? '零' + d[r] : cnNum(r)) : '');
}

const MAMMOTH_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js',
  'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
];
const JSZIP_URLS = [
  new URL('../../ocr-assets/jszip/jszip.min.js', import.meta.url).href,
  'https://registry.npmmirror.com/jszip/3.10.1/files/dist/jszip.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
];
const XLSX_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
];

function loadScript(url, check, timeout = 9000) {
  return new Promise((resolve) => {
    if (check()) { resolve(true); return; }
    const s = document.createElement('script');
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      clearTimeout(timer);
      resolve(!!ok && check());
    };
    const timer = setTimeout(() => finish(false), timeout);
    s.src = url; s.async = true;
    s.onload = () => finish(true);
    s.onerror = () => finish(false);
    document.head.appendChild(s);
  });
}
async function loadScriptAny(urls, check) {
  if (check()) return true;
  for (const u of urls) {
    try { if (await loadScript(u, check)) return true; } catch (_) { }
  }
  return false;
}

// ---------- Excel (xlsx) 解析：JSZip 读 sharedStrings + sheet xml；失败回退 SheetJS ----------
function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(parseInt(n, 10)); } catch (_) { return ''; } });
}
function colToIdx(ref) {
  const m = String(ref || '').match(/^([A-Z]+)/i);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}
function parseSheetXml(xml, shared) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const row = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const refM = attrs.match(/\br="([A-Z]+\d+)"/i);
      const col = refM ? colToIdx(refM[1]) : row.length;
      const t = (attrs.match(/\bt="([^"]+)"/) || [])[1] || '';
      let val = '';
      if (t === 's') {
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        val = shared[parseInt(v, 10)] || '';
      } else if (t === 'inlineStr') {
        val = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x => decodeXml(x[1])).join('');
      } else {
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        val = v != null ? decodeXml(v) : '';
      }
      while (row.length < col) row.push('');
      row[col] = val;
    }
    if (row.some(x => String(x).trim() !== '')) rows.push(row);
  }
  return rows;
}
async function sheetJsRows(file) {
  const ok = await loadScriptAny(XLSX_URLS, () => !!window.XLSX);
  if (!ok) throw new Error('Excel 解析组件未加载（请检查网络后重试）');
  const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const rows = [];
  (wb.SheetNames || []).forEach(name => {
    const ws = wb.Sheets[name];
    if (!ws) return;
    const arr = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
    if (arr && arr.length) { rows.push(...arr); rows.push([]); }
  });
  return rows;
}
async function extractXlsxRows(file) {
  let JSZip = window.JSZip;
  if (!JSZip) {
    const ok = await loadScriptAny(JSZIP_URLS, () => !!window.JSZip);
    JSZip = window.JSZip;
  }
  if (!JSZip) return await sheetJsRows(file);
  let zip;
  try { zip = await JSZip.loadAsync(await file.arrayBuffer()); }
  catch (e) { return await sheetJsRows(file); }
  const shared = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    try {
      const xml = await ssFile.async('string');
      const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      let m;
      while ((m = siRe.exec(xml))) {
        shared.push([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x => decodeXml(x[1])).join(''));
      }
    } catch (_) { }
  }
  const sheetPaths = [];
  try {
    const wbFile = zip.file('xl/workbook.xml');
    const relFile = zip.file('xl/_rels/workbook.xml.rels');
    if (wbFile && relFile) {
      const wbXml = await wbFile.async('string');
      const relXml = await relFile.async('string');
      const relMap = {};
      for (const rel of relXml.match(/<Relationship\b[^>]*\/?>/g) || []) {
        const id = (rel.match(/\bId="([^"]+)"/) || [])[1];
        const target = (rel.match(/\bTarget="([^"]+)"/) || [])[1];
        if (id && target) relMap[id] = target;
      }
      for (const tag of wbXml.match(/<sheet\b[^>]*\/?>/g) || []) {
        const rid = (tag.match(/\br:id="([^"]+)"/) || [])[1] || (tag.match(/\bid="([^"]+)"/) || [])[1];
        let target = relMap[rid] || '';
        if (!target) continue;
        if (target.startsWith('/')) target = target.slice(1);
        else if (!target.startsWith('xl/')) target = 'xl/' + target.replace(/^\.\//, '');
        if (zip.file(target)) sheetPaths.push(target);
      }
    }
  } catch (_) { }
  if (!sheetPaths.length) {
    const names = Object.keys(zip.files || {}).filter(p => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p));
    names.sort((a, b) => (parseInt((a.match(/(\d+)\.xml$/) || [])[1] || 0, 10) - parseInt((b.match(/(\d+)\.xml$/) || [])[1] || 0, 10)));
    sheetPaths.push(...names);
  }
  if (!sheetPaths.length) return '';
  const allRows = [];
  for (const p of sheetPaths) {
    try {
      const xml = await zip.file(p).async('string');
      const rs = parseSheetXml(xml, shared);
      if (rs.length) { allRows.push(...rs); allRows.push([]); }
    } catch (_) { }
  }
  return allRows;
}


// 按版面把一页文字重排成行：识别双栏（中间有纵向空白带）时先左栏再右栏，避免左右栏答案被拼到同一行
function layoutPageText(tc, pageW) {
  const items = [];
  (tc.items || []).forEach(it => {
    const str = it.str || '';
    if (!str.trim()) return;
    const x = it.transform ? it.transform[4] : 0;
    const y = it.transform ? it.transform[5] : 0;
    const w = it.width != null ? it.width : (it.transform ? Math.abs(it.transform[0]) * str.length : str.length * 8);
    items.push({ x, y, w: Math.max(0, w), s: str });
  });
  if (!items.length) return '';
  const buildLines = (arr) => {
    const rows = [];
    arr.slice().sort((a, b) => b.y - a.y).forEach(it => {
      let row = rows.find(r => Math.abs(r.y - it.y) <= 2.5);
      if (!row) { row = { y: it.y, items: [] }; rows.push(row); }
      row.items.push(it);
    });
    rows.sort((a, b) => b.y - a.y);
    return rows.map(r => r.items.sort((a, b) => a.x - b.x).map(o => o.s).join('').replace(/\s+/g, ' ').trim()).filter(Boolean);
  };
  // 找中央纵向空白带（双栏排版）
  let splitX = null;
  if (pageW > 120) {
    const W = Math.ceil(pageW);
    const cov = new Int32Array(W + 1);
    items.forEach(it => {
      const a = Math.max(0, Math.floor(it.x));
      const b = Math.min(W, Math.ceil(it.x + it.w));
      for (let x = a; x < b; x++) cov[x]++;
    });
    const from = Math.floor(W * 0.3), to = Math.ceil(W * 0.7);
    let runStart = -1, best = null;
    for (let x = from; x <= to + 1; x++) {
      if (x <= to && cov[x] === 0) { if (runStart < 0) runStart = x; continue; }
      if (runStart >= 0) {
        const run = x - runStart;
        if (run >= 12 && (!best || run > best.run)) best = { run, x: runStart + run / 2 };
        runStart = -1;
      }
    }
    if (best) {
      const left = items.filter(it => it.x + it.w / 2 < best.x);
      const right = items.filter(it => it.x + it.w / 2 >= best.x);
      const chars = (arr) => arr.reduce((n, it) => n + it.s.trim().length, 0);
      if (left.length >= 3 && right.length >= 3 && chars(left) >= 20 && chars(right) >= 20) splitX = best.x;
    }
  }
  if (splitX == null) return buildLines(items).join('\n');
  const left = items.filter(it => it.x + it.w / 2 < splitX);
  const right = items.filter(it => it.x + it.w / 2 >= splitX);
  return buildLines(left).join('\n') + '\n' + buildLines(right).join('\n');
}

// ---------- PDF 文本 / 扫描页 OCR ----------
async function extractPdfText(file, onStatus, ctx) {
  const { ensurePdfJsAsync } = await import('../utils/deps.js');
  if (!(await ensurePdfJsAsync())) throw new Error('PDF 引擎未加载（请检查网络后重试）');
  const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pageTexts = new Array(pdf.numPages).fill('');
  const scanPages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onStatus(`提取文字 第 ${i}/${pdf.numPages} 页…`);
    try {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let pageW = 0;
      try { pageW = page.getViewport({ scale: 1 }).width || 0; } catch (_) { }
      const txt = layoutPageText(tc, pageW);
      pageTexts[i - 1] = txt;
      if (txt.replace(/\s/g, '').length < 10) scanPages.push(i);
    } catch (e) {
      console.warn('[quizImport] PDF 第', i, '页文字提取失败', e);
      scanPages.push(i);
    }
  }
  if (scanPages.length) {
    const mod = await import('./ocrOnly.js');
    try { mod.prewarmOCR(); } catch (_) { }
    for (let k = 0; k < scanPages.length; k++) {
      const n = scanPages[k];
      onStatus(`第 ${n} 页无文字，OCR 识别 ${k + 1}/${scanPages.length}…`);
      try {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 1800 / Math.max(base.width, base.height, 1));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const res = await mod.runOCRBlob(canvas, { statusPrefix: `${file.name.slice(0, 10)} 第 ${n} 页`, mode: readOcrMode(), tableOffset: ctx ? ctx.tableCount : 0 });
        if (res && res.text && res.text.trim()) {
          pageTexts[n - 1] = res.text.trim();
          if (ctx && Array.isArray(res.tables)) { collectTables(res.tables); ctx.tableCount += res.tables.length; }
        }
      } catch (e) {
        console.warn('[quizImport] PDF 第', n, '页 OCR 失败', e);
      }
    }
  }
  // 用换页符分隔页，解析器可在翻页处收尾上一题（讲义/幻灯片类 PDF 每页独立）
  return pageTexts.filter(Boolean).join('\n\f\n');
}

// ---------- 单文件提取入口 ----------
async function extractFileText(file, onStatus, ctx) {
  const ext = (String(file.name || '').split('.').pop() || '').toLowerCase();
  const types = String(file.type || '');
  if (ext === 'csv') {
    onStatus('解析 CSV 表格…');
    const text = await file.text();
    const rows = parseCsvRows(text);
    return rowsToPaperText(rows);
  }
  if (ext === 'xlsx' || ext === 'xlsm') {
    onStatus('解析 Excel 工作簿…');
    const rows = await extractXlsxRows(file);
    return rowsToPaperText(rows);
  }
  if (ext === 'xls') {
    onStatus('解析旧版 Excel…');
    const rows = await sheetJsRows(file);
    return rowsToPaperText(rows);
  }
  if (ext === 'docx') {
    onStatus('解析 Word 文档…');
    const ok = await loadScriptAny(MAMMOTH_URLS, () => !!window.mammoth);
    if (!ok) throw new Error('Word 解析器未加载（请检查网络后重试）');
    const result = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return String(result && result.value || '');
  }
  if (ext === 'doc') {
    throw new Error('旧版 .doc 不支持，请用 Word 另存为 .docx 或 PDF 后再导入');
  }
  if (ext === 'pdf' || types === 'application/pdf') {
    onStatus('解析 PDF…');
    return await extractPdfText(file, onStatus, ctx);
  }
  if (/^image\//i.test(types) || ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext)) {
    onStatus('OCR 识别图片文字…');
    const mod = await import('./ocrOnly.js');
    try { mod.prewarmOCR(); } catch (_) { }
    const res = await mod.runOCRBlob(file, { statusPrefix: file.name.slice(0, 14), mode: readOcrMode(), tableOffset: ctx ? ctx.tableCount : 0 });
    if (res && Array.isArray(res.tables) && ctx) { collectTables(res.tables); ctx.tableCount += res.tables.length; }
    return res && res.text ? res.text : '';
  }
  if (['txt', 'md', 'text'].includes(ext) || /^text\//i.test(types) || !ext) {
    onStatus('读取文本…');
    return await file.text();
  }
  throw new Error('不支持的文件类型：' + (ext || types || '未知'));
}

function buildQuestionData(q, defaults) {
  const meta = q.meta || {};
  const points = String(meta.points || '').split(/[,，、]/).map(s => s.trim()).filter(Boolean);
  const yr = quiz.parseYearRegion(meta.year);
  const metaDate = meta.date || '';
  const metaDiff = Number(meta.difficulty);
  const date = metaDate || defaults.date || '';
  let year = yr.year > 0 ? yr.year : 0;
  if (!year && defaults.year) year = parseInt(defaults.year, 10) || 0;
  if (!year && date) year = parseInt(String(date).slice(0, 4), 10) || 0;
  if (!year) year = new Date().getFullYear();
  const region = String(yr.region || meta.region || '').trim();
  const folderName = meta.folder || defaults.folderName || '';
  const folderId = meta.folder ? null : (defaults.folderId || null);
  const rateNum = typeof meta.correctRate === 'number'
    ? meta.correctRate
    : parseFloat(String(meta.correctRate == null ? '' : meta.correctRate).replace(/[^\d.]/g, ''));
  const correctRate = isFinite(rateNum) && rateNum > 0 ? Math.min(100, Math.round(rateNum * 10) / 10) : 0;
  // OCR 表格回填后题目会带富文本字段（含 <table>），一并写入题库供练习/背题/导出显示
  const richKeys = ['stemHtml', 'answerHtml', 'analysisHtml', 'extraHtml'];
  const rich = {};
  richKeys.forEach(k => { if (q[k]) rich[k] = q[k]; });
  return {
    source: 'manual',
    type: q.type,
    stem: q.stem,
    options: q.type === 'judge' ? [] : (q.options || []).map(o => ({
      key: o.key, text: o.text, ...(o.html ? { html: o.html } : {}),
    })),
    answer: q.answer || '',
    analysis: q.analysis || defaults.analysis || '',
    points,
    folderName,
    folderId,
    date,
    year,
    region,
    correctRate,
    extraText: String(q.extraText || '').trim(),
    ...rich,
    ...(q.materialId ? { materialId: q.materialId } : {}),
    sourceName: meta.source || defaults.sourceName || '',
    difficulty: (meta.difficulty !== undefined && meta.difficulty !== '' && isFinite(metaDiff) && metaDiff > 0)
      ? quiz.clampDifficulty(metaDiff)
      : quiz.clampDifficulty(defaults.difficulty != null ? defaults.difficulty : 5),
  };
}


const clampNum = (v, min, max) => Math.max(min, Math.min(max, v));

/** 题干节点：含表格富文本时按 HTML 渲染，否则纯文本 */
function stemNode(q, style) {
  const node = el('span', { style });
  if (q && q.stemHtml) applyRichHtml(node, q.stemHtml, q.stem || '');
  else node.textContent = (q && q.stem) || '';
  return node;
}

/** 让弹窗/预览框可通过右下角手柄拖拽调整宽高（鼠标与触屏通用） */
function makeResizable(box, opts = {}) {
  if (!box) return null;
  const minW = opts.minW || 320;
  const minH = opts.minH || 240;
  box.style.position = 'relative';
  const handle = el('div', {
    class: 'confirm-resize-handle',
    title: '拖动调整窗口大小',
    style: {
      position: 'absolute', right: '0', bottom: '0', width: '18px', height: '18px',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end',
      padding: '0 3px 2px 0', boxSizing: 'border-box',
      cursor: 'nwse-resize', touchAction: 'none', userSelect: 'none',
      color: 'var(--text-3)', fontSize: '10px', lineHeight: '1', opacity: '.75', zIndex: '50',
      borderRadius: '0 0 12px 0',
    },
    onPointerdown: (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = box.getBoundingClientRect();
      const startX = e.clientX, startY = e.clientY;
      const startW = rect.width, startH = rect.height;
      box.style.maxWidth = 'none';
      box.style.maxHeight = 'none';
      box.style.width = startW + 'px';
      box.style.height = startH + 'px';
      const onMove = (ev) => {
        const maxW = Math.max(minW, window.innerWidth - 20);
        const maxH = Math.max(minH, window.innerHeight - 20);
        box.style.width = clampNum(startW + (ev.clientX - startX), minW, maxW) + 'px';
        box.style.height = clampNum(startH + (ev.clientY - startY), minH, maxH) + 'px';
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
  }, ['\u25e2']);
  box.appendChild(handle);
  return handle;
}

/**
 * 打开「导入文件识别 / 试卷导入」弹窗
 * @param {object} opts
 * @param {boolean} [opts.examMode]    试卷导入模式：带试卷名称/年份/来源/分类设置
 * @param {object} [opts.defaults]     批量模式下沿用批量录入的公共字段 { folderId, folderName, date, year, sourceName, difficulty, analysis }
 * @param {Function} [opts.pickFolder] examMode 下选择已有分类：pickFolder(onPick) 回调 {id, name}
 * @param {Function} [opts.onDone]     导入完成回调 (savedList) => void
 */
export function openQuizImportModal(opts = {}) {
  const { examMode = false, defaults = {}, pickFolder = null, onDone = null } = opts;
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 100000010, alignItems: 'center', padding: '10px' } });
  const box = el('div', {
    class: 'confirm-box',
    style: {
      maxWidth: '780px', width: '96%', maxHeight: '92vh', padding: '0', borderRadius: '14px',
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
    }
  });
  const close = () => mask.remove();

  let rawText = '';
  let rawEdited = false;
  let parseTimer = null;
  let lastResult = null;
  let selectedFolder = null;

  // ---------- 顶部 ----------
  const header = el('div', {
    style: {
      display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px',
      borderBottom: '1px solid var(--border, rgba(0,0,0,.1))', background: 'var(--card)', flexShrink: '0',
    }
  }, [
    el('h3', { text: examMode ? '📄 试卷导入' : '📥 导入文件识别题目', style: { margin: '0', fontSize: '14px', flex: '1' } }),
    el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text: '✕', title: '关闭',
      style: { padding: '2px 7px', fontSize: '12px', minHeight: '0' },
      onClick: close,
    }),
  ]);

  const body = el('div', { style: { flex: '1', overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' } });

  // ---------- 试卷信息（试卷导入模式） ----------
  let paperIn = null, yearIn = null, monthSel = null, daySel = null, examDateStr = () => '', sourceIn = null, createFolderCb = null, folderBtn = null;
  if (examMode) {
    const inpStyle = { width: '100%', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' };
    paperIn = el('input', { type: 'text', placeholder: '试卷名称（默认取文件名）', style: { ...inpStyle, flex: '1 1 160px' } });
    const nowYear = new Date().getFullYear();
    const dateSelStyle = { ...inpStyle, padding: '4px 2px', width: '88px', flex: '0 0 auto' };
    yearIn = el('input', { type: 'number', min: '1900', max: '2100', value: String(nowYear), placeholder: '年份', title: '年份', style: { ...inpStyle, width: '72px', flex: '0 0 auto' } });
    monthSel = el('select', { style: dateSelStyle, title: '月份（可选）' }, [
      el('option', { value: '', text: '月（可选）' }),
      ...Array.from({ length: 12 }, (_, i) => el('option', { value: String(i + 1).padStart(2, '0'), text: `${i + 1} 月` })),
    ]);
    daySel = el('select', { style: { ...dateSelStyle, width: '84px' }, title: '日期（可选，需先选月份）', disabled: true }, [
      el('option', { value: '', text: '日（可选）' }),
    ]);
    const fillDays = (keep) => {
      const mm = parseInt(monthSel.value, 10);
      const yy = parseInt(yearIn.value, 10) || nowYear;
      daySel.innerHTML = '';
      daySel.appendChild(el('option', { value: '', text: '日（可选）' }));
      if (!mm) { daySel.value = ''; daySel.disabled = true; return; }
      const maxD = new Date(yy, mm, 0).getDate();
      for (let d = 1; d <= maxD; d++) daySel.appendChild(el('option', { value: String(d).padStart(2, '0'), text: `${d} 日` }));
      const k = keep != null ? keep : daySel.value;
      daySel.value = k && parseInt(k, 10) <= maxD ? k : '';
      daySel.disabled = false;
    };
    monthSel.addEventListener('change', () => fillDays());
    yearIn.addEventListener('input', () => fillDays(daySel.value));
    examDateStr = () => {
      const yy = parseInt(yearIn.value, 10) || nowYear;
      if (!monthSel.value) return '';
      return `${yy}-${monthSel.value}${daySel.value ? '-' + daySel.value : ''}`;
    };
    sourceIn = el('input', { type: 'text', placeholder: '来源（默认同试卷名）', style: { ...inpStyle, flex: '1' } });
    const folderLbl = el('span', { text: '位置：默认顶层分类 / 未分类', style: { fontSize: '10.5px', color: 'var(--text-3)', flex: '1', minWidth: '90px' } });
    createFolderCb = el('input', { type: 'checkbox', checked: true, style: { accentColor: '#4A90E2', margin: '0 3px 0 0' } });
    folderBtn = el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text: '📁 选择位置',
      style: { padding: '3px 8px', fontSize: '11px', minHeight: '0', color: '#4A90E2', background: 'rgba(74,144,226,.1)', borderRadius: '6px' },
      onClick: () => {
        if (typeof pickFolder === 'function') {
          pickFolder((id, name) => {
            if (!id) { selectedFolder = null; folderLbl.textContent = '位置：默认顶层分类 / 未分类'; return; }
            const f = quiz.getFolders().find(x => x.id === id);
            selectedFolder = { id, name: (f && f.name) || name || '' };
            folderLbl.textContent = '位置：' + selectedFolder.name;
          });
        } else {
          toastError('请从题目管理页使用试卷导入来选择分类');
        }
      },
    });
    body.appendChild(el('div', {
      style: {
        background: 'rgba(74,144,226,.05)', border: '1px solid rgba(74,144,226,.14)', borderRadius: '8px',
        padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: '5px',
      }
    }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', { text: '试卷', style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }),
        paperIn,
        el('span', { text: '年份', style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }),
        yearIn, monthSel, daySel,
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        el('span', { text: '来源', style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }),
        sourceIn,
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
        folderBtn, folderLbl,
        el('label', { style: { display: 'inline-flex', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', cursor: 'pointer', flex: '0 0 auto' } }, [
          createFolderCb, el('span', { text: '按试卷名新建 / 复用分类' }),
        ]),
      ]),
    ]));
  }

  // ---------- 选文件 ----------
  const fileInput = el('input', {
    id: 'quizImportFileInput', type: 'file', multiple: 'true',
    accept: '.pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md,application/pdf,image/*',
    style: { display: 'none' },
  });
  const statusLine = el('div', { style: { fontSize: '10.5px', color: 'var(--text-2)', lineHeight: '1.5', flex: '1', minWidth: '0' } });
  const pickBtn = el('button', {
    type: 'button', class: 'btn btn-sm btn-primary', text: '📂 选择文件（可多选）',
    style: { padding: '4px 10px', fontSize: '12px', minHeight: '0', flex: '0 0 auto' },
    onClick: () => fileInput.click(),
  });
  body.appendChild(el('div', {
    style: {
      display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
    }
  }, [
    pickBtn,
    el('span', { text: 'PDF / Word(docx) / Excel(xlsx,xls) / CSV / 图片(OCR) / TXT', style: { fontSize: '10.5px', color: 'var(--text-3)' } }),
    statusLine,
  ]));
  body.appendChild(fileInput);
  // 图片 / 扫描页 OCR 识别模式（纯文本 / 表格 / 流程图），与编辑页共用同一份偏好
  body.appendChild(buildOcrModePicker());

  // ---------- 答案布局 / 题型 ----------
  const selStyle = { padding: '4px 6px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '11.5px', outline: 'none', fontFamily: 'inherit', maxWidth: '100%' };
  const answerSel = el('select', { style: { ...selStyle, flex: '1', minWidth: '150px' } }, [
    el('option', { value: 'auto', text: '🤖 自动判断答案位置' }),
    el('option', { value: 'none', text: '📄 文件中没有答案' }),
    el('option', { value: 'each', text: '1️⃣ 一题一答案' }),
    el('option', { value: 'section', text: '📚 一章/一节共用答案' }),
    el('option', { value: 'bottom', text: '⬇️ 答案放在所有题干后' }),
  ]);
  const typeSel = el('select', { style: { ...selStyle, width: '112px' } }, [
    el('option', { value: 'auto', text: '题型：自动' }),
    ...quiz.getTypeChoices().map(([v, label]) => el('option', { value: v, text: `题型：${label}` })),
  ]);
  body.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
    el('span', { text: '答案位置', style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }),
    answerSel, typeSel,
  ]));

  // ---------- 识别文本（可折叠编辑） ----------
  const rawArea = el('textarea', {
    placeholder: '识别出的文字会显示在这里，也可以直接粘贴/修改文字后实时重新解析…',
    style: {
      width: '100%', minHeight: '92px', maxHeight: '220px', padding: '6px 8px', borderRadius: '6px',
      border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)',
      fontSize: '11px', lineHeight: '1.55', resize: 'vertical', fontFamily: 'monospace', outline: 'none', boxSizing: 'border-box',
    },
  });
  const rawWrap = el('details', { style: { background: 'var(--bg)', borderRadius: '7px', padding: '5px 8px' } }, [
    el('summary', { text: '查看 / 编辑识别文本（修改后自动重新解析）', style: { cursor: 'pointer', fontSize: '11px', color: 'var(--text-2)', userSelect: 'none' } }),
    el('div', { style: { marginTop: '6px' } }, [rawArea]),
  ]);

  // ---------- 预览 ----------
  const statsLine = el('div', { style: { fontSize: '11px', fontWeight: '700', color: 'var(--text)', lineHeight: '1.5' } });
  const hintLine = el('div', { style: { fontSize: '10.5px', color: '#4A90E2', lineHeight: '1.5' } });
  const errLine = el('div', { style: { fontSize: '10.5px', color: '#EF476F', lineHeight: '1.5' } });
  const previewList = el('div', {
    style: {
      display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '38vh', overflowY: 'auto',
      background: 'var(--bg)', borderRadius: '8px', padding: '6px', minHeight: '70px',
      boxSizing: 'border-box', flexShrink: '0',
    }
  });
  const previewAllBtn = el('button', {
    type: 'button', class: 'btn btn-sm btn-ghost', text: '🔍 整体预览',
    title: '全屏查看全部识别结果与试卷信息，确认无误后再导入',
    style: { padding: '2px 8px', fontSize: '11px', minHeight: '0', color: '#4A90E2', background: 'rgba(74,144,226,.1)', borderRadius: '6px', flex: '0 0 auto', display: 'none' },
    onClick: () => openFullPreview(),
  });
  body.appendChild(rawWrap);
  body.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [statsLine, previewAllBtn]),
    hintLine, errLine,
  ]));
  body.appendChild(previewList);
  // 预览区高度可拖拽调整（双击恢复默认高度）
  const previewResizeBar = el('div', {
    title: '上下拖动调整预览区高度（双击恢复默认）',
    style: {
      height: '12px', margin: '-7px 0 -3px', display: 'flex', alignItems: 'center', justifyContent: 'center',
      cursor: 'ns-resize', touchAction: 'none', userSelect: 'none', flexShrink: '0',
    }
  }, [
    el('div', { style: { width: '38px', height: '3px', borderRadius: '2px', background: 'var(--border, rgba(0,0,0,.18))' } }),
  ]);
  previewResizeBar.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY, startH = previewList.offsetHeight;
    previewList.style.maxHeight = 'none';
    previewList.style.height = startH + 'px';
    const onMove = (ev) => {
      const h = clampNum(startH + (ev.clientY - startY), 70, Math.max(120, window.innerHeight * 0.75));
      previewList.style.height = h + 'px';
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  previewResizeBar.addEventListener('dblclick', () => {
    previewList.style.height = '';
    previewList.style.maxHeight = '38vh';
  });
  body.appendChild(previewResizeBar);

  // ---------- 底部按钮 ----------
  const confirmBtn = el('button', {
    type: 'button', class: 'btn btn-primary', text: '确认导入',
    style: { padding: '5px 14px', fontSize: '12px' },
  });
  const footer = el('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap',
      padding: '8px 24px 8px 12px', borderTop: '1px solid var(--border, rgba(0,0,0,.08))', background: 'var(--card)', flexShrink: '0',
    }
  }, [
    el('span', { text: examMode ? '按试卷设置写入题库' : '沿用上方公共字段', style: { fontSize: '10.5px', color: 'var(--text-3)', marginRight: 'auto' } }),
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '4px 12px', fontSize: '12px', minHeight: '0' }, onClick: close }),
    confirmBtn,
  ]);

  function recomputeStats(res) {
    const qs = res.questions || [];
    const answered = qs.filter(q => q.answer && q.answer !== '').length;
    res.stats = {
      total: qs.length,
      answered,
      unanswered: qs.length - answered,
      sections: new Set(qs.map(q => q.section || '').filter(Boolean)).size,
    };
    return res.stats;
  }

  /** 手动调整题目后刷新统计、内嵌预览列表与按钮文案 */
  function refreshAfterEdit(res) {
    const s = recomputeStats(res);
    statsLine.textContent = res.questions.length
      ? `识别 ${s.total} 道 · 有答案 ${s.answered} 道 · 无答案 ${s.unanswered} 道${s.sections ? ` · ${s.sections} 个章节` : ''} · 已手动调整`
      : '尚未识别到题目';
    hintLine.textContent = '已手动调整题目内容 · 点「确认导入」按调整后的结果写入题库';
    renderPreviewList(res);
    previewAllBtn.textContent = res.questions.length ? `🔍 整体预览（${res.questions.length} 道）` : '🔍 整体预览';
    previewAllBtn.style.display = res.questions.length ? '' : 'none';
    confirmBtn.textContent = res.questions.length ? `确认导入 ${res.questions.length} 道` : '确认导入';
    confirmBtn.disabled = !res.questions.length;
  }

  function openFullPreview() {
    if (!lastResult || !lastResult.questions.length) { toastError('没有可预览的题目'); return; }
    const res = lastResult;
    const selected = new Set(); // 已勾选的题目（按题目对象引用，编辑/删除后仍准确）
    const ov = el('div', { class: 'confirm-mask', style: { zIndex: 100000020, alignItems: 'center', padding: '10px' } });
    const pbox = el('div', {
      class: 'confirm-box',
      style: {
        maxWidth: '860px', width: '98%', maxHeight: '92vh', padding: '0', borderRadius: '14px',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }
    });
    const closeOv = () => { ov.remove(); };
    let maxed = false, savedSize = null;

    const applySize = (w, h) => {
      const maxW = Math.max(340, window.innerWidth - 20);
      const maxH = Math.max(280, window.innerHeight - 20);
      pbox.style.maxWidth = 'none';
      pbox.style.maxHeight = 'none';
      pbox.style.width = clampNum(w, 340, maxW) + 'px';
      pbox.style.height = clampNum(h, 280, maxH) + 'px';
    };
    const zoomBox = (dir) => {
      maxed = false; maxBtn.textContent = '⤢'; maxBtn.title = '最大化预览框';
      const r = pbox.getBoundingClientRect();
      const dw = Math.max(70, Math.round(window.innerWidth * 0.08));
      const dh = Math.max(50, Math.round(window.innerHeight * 0.08));
      applySize(r.width + dir * dw, r.height + dir * dh);
    };
    const toggleMax = () => {
      if (!maxed) {
        savedSize = { width: pbox.style.width, height: pbox.style.height, maxWidth: pbox.style.maxWidth, maxHeight: pbox.style.maxHeight };
        applySize(window.innerWidth - 20, window.innerHeight - 20);
        maxed = true; maxBtn.textContent = '⤡'; maxBtn.title = '还原预览框大小';
      } else {
        pbox.style.width = savedSize.width; pbox.style.height = savedSize.height;
        pbox.style.maxWidth = savedSize.maxWidth; pbox.style.maxHeight = savedSize.maxHeight;
        maxed = false; maxBtn.textContent = '⤢'; maxBtn.title = '最大化预览框';
      }
    };
    const iconBtn = (text, title, fn, style = {}) => el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text, title,
      style: { padding: '2px 8px', fontSize: '13px', lineHeight: '1', minHeight: '0', ...style },
      onClick: fn,
    });
    const maxBtn = iconBtn('⤢', '最大化预览框', toggleMax);
    const pTitle = el('h3', { text: `📋 整体预览 · 共 ${res.questions.length} 道`, style: { margin: '0', fontSize: '14px', flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } });
    const pHead = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '9px 12px', borderBottom: '1px solid var(--border)', background: 'var(--card)', flexShrink: '0' }
    }, [
      pTitle,
      iconBtn('−', '缩小预览框', () => zoomBox(-1), { fontSize: '15px', padding: '2px 9px' }),
      iconBtn('＋', '放大预览框', () => zoomBox(1)),
      maxBtn,
      el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '✕', title: '关闭预览', style: { padding: '2px 7px', fontSize: '12px', minHeight: '0' }, onClick: closeOv }),
    ]);
    const pBody = el('div', { style: { flex: '1', overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' } });
    const editInp = {
      width: '100%', padding: '4px 7px', borderRadius: '6px', border: '1px solid var(--border, rgba(0,0,0,.12))',
      background: 'var(--card)', color: 'var(--text)', fontSize: '12px', outline: 'none',
      boxSizing: 'border-box', fontFamily: 'inherit', lineHeight: '1.5',
    };
    const fieldLabel = (text) => el('span', { text, style: { fontSize: '10.5px', color: 'var(--text-3)', flex: '0 0 auto', width: '34px', paddingTop: '4px' } });
    const editRow = (label, ...nodes) => el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '5px' } }, [fieldLabel(label), ...nodes]);

    const openEditor = (card, q, i) => {
      clear(card);
      card.style.borderColor = '#4A90E2';
      card.style.background = 'var(--bg)';
      let opts = (q.options || []).map(o => ({ key: o.key, text: o.text || '' }));
      const stemTa = el('textarea', { placeholder: '题干', style: { ...editInp, resize: 'vertical', minHeight: '54px' } });
      stemTa.value = q.stem || '';
      const typeChoices2 = quiz.getTypeChoices();
      if (q.type && !typeChoices2.some(([v]) => v === q.type)) typeChoices2.push([q.type, quiz.typeText(q.type, true)]);
      const typeSel2 = el('select', { style: { ...editInp, width: 'auto', padding: '3px 6px' } },
        typeChoices2.map(([v, label]) => el('option', { value: v, text: label })));
      typeSel2.value = q.type || 'single';
      // 专属内容（如题型专属内容框「材料」，或 PDF 自动识别出的材料）：有内容或选中带专属内容框的题型时显示
      const extraTa = el('textarea', { style: { ...editInp, resize: 'vertical', minHeight: '46px' } });
      const matEdit = materialOfQuestion(q);
      extraTa.value = (matEdit && matEdit.text) || '';
      const extraLbl = el('span', {
        text: '', title: matEdit && matEdit.shared ? '共享材料：修改后所有引用它的题同步更新' : '',
        style: { fontSize: '10.5px', color: 'var(--text-3)', flex: '0 0 auto', paddingTop: '4px' },
      });
      const extraRow = el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '5px' } }, [extraLbl, extraTa]);
      const syncExtraRow = () => {
        const lb = quiz.isCustomType(typeSel2.value) ? quiz.getCustomTypeExtraLabel(typeSel2.value) : '';
        const hasTxt = !!String(extraTa.value || '').trim();
        if (lb || hasTxt) {
          const name = lb || '材料';
          extraLbl.textContent = name;
          extraTa.placeholder = `请输入${name}…（支持粘贴文字，保存后可在题目编辑里导入图片）`;
          extraRow.style.display = '';
        } else {
          extraRow.style.display = 'none';
        }
      };
      typeSel2.addEventListener('change', syncExtraRow);
      syncExtraRow();
      const optWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', flex: '1', minWidth: '0' } });
      const renderOptRows = () => {
        clear(optWrap);
        if (!opts.length) optWrap.appendChild(el('div', { text: '（无选项，可点「＋ 添加选项」补充）', style: { fontSize: '11px', color: 'var(--text-3)' } }));
        opts.forEach((o, oi) => {
          const t = el('input', { type: 'text', placeholder: `选项 ${o.key} 内容`, style: { ...editInp, flex: '1', minWidth: '0', padding: '3px 6px' } });
          t.value = o.text;
          t.addEventListener('input', () => { o.text = t.value; });
          optWrap.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
            el('span', { text: o.key + '.', style: { fontSize: '11.5px', color: 'var(--text-2)', flex: '0 0 auto', width: '16px', fontWeight: '700' } }),
            t,
            el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '✕', title: '删除该选项', style: { padding: '1px 5px', fontSize: '11px', minHeight: '0', color: '#EF476F', flex: '0 0 auto' }, onClick: () => { opts.splice(oi, 1); renderOptRows(); } }),
          ]));
        });
      };
      renderOptRows();
      const addOptBtn = el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', text: '＋ 添加选项',
        style: { padding: '2px 7px', fontSize: '11px', minHeight: '0', alignSelf: 'flex-start' },
        onClick: () => {
          if (opts.length >= 8) return;
          const used = new Set(opts.map(o => o.key));
          const key = 'ABCDEFGH'.split('').find(c => !used.has(c));
          if (!key) return;
          opts.push({ key, text: '' });
          renderOptRows();
        },
      });
      const ansIn = el('input', { type: 'text', placeholder: '如 A / AB / 对 / 填空答案', style: { ...editInp, flex: '1', minWidth: '0' } });
      ansIn.value = q.answer || '';
      const anaTa = el('textarea', { placeholder: '解析（可留空）', style: { ...editInp, resize: 'vertical', minHeight: '40px' } });
      anaTa.value = q.analysis || '';
      const secIn = el('input', { type: 'text', placeholder: '章节（可留空）', style: { ...editInp, flex: '1', minWidth: '0' } });
      secIn.value = q.section || '';
      const ptsIn = el('input', { type: 'text', placeholder: '考点（可留空）', style: { ...editInp, flex: '1', minWidth: '0' } });
      ptsIn.value = (q.meta && q.meta.points) || '';
      const yearIn = el('input', { type: 'text', placeholder: '年份/地区（可留空，如 2022 深圳）', style: { ...editInp, flex: '1', minWidth: '0' } });
      yearIn.value = q.meta && q.meta.year ? `${q.meta.year}${q.meta.region ? ' ' + q.meta.region : ''}` : '';
      const rateIn = el('input', { type: 'text', placeholder: '正确率（可留空，如 59%）', style: { ...editInp, flex: '1', minWidth: '0' } });
      rateIn.value = (q.meta && q.meta.correctRate != null && q.meta.correctRate !== '') ? `${q.meta.correctRate}%` : '';

      card.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: `${i + 1}. 调整本题`, style: { fontSize: '12px', fontWeight: '700', color: '#4A90E2', flex: '1' } }),
        el('span', { text: '保存后同步到预览与导入结果', style: { fontSize: '10px', color: 'var(--text-3)' } }),
      ]));
      card.appendChild(editRow('题型', typeSel2));
      card.appendChild(extraRow);
      card.appendChild(editRow('题干', stemTa));
      card.appendChild(el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '5px' } }, [
        fieldLabel('选项'),
        el('div', { style: { flex: '1', minWidth: '0', display: 'flex', flexDirection: 'column', gap: '3px' } }, [optWrap, addOptBtn]),
      ]));
      card.appendChild(editRow('答案', ansIn));
      card.appendChild(editRow('解析', anaTa));
      card.appendChild(editRow('年份', yearIn));
      card.appendChild(editRow('正确率', rateIn));
      card.appendChild(editRow('章节', secIn));
      card.appendChild(editRow('考点', ptsIn));
      card.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '2px' } }, [
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '3px 10px', fontSize: '11.5px', minHeight: '0' }, onClick: () => { renderFull(); } }),
        el('button', {
          type: 'button', class: 'btn btn-sm btn-primary', text: '✓ 保存修改',
          style: { padding: '3px 10px', fontSize: '11.5px', minHeight: '0' },
          onClick: () => {
            q.type = typeSel2.value;
            const exValNow = extraTa.value.trim();
            const extraLbNow = quiz.isCustomType(q.type) ? quiz.getCustomTypeExtraLabel(q.type) : '';
            if (q.materialId) {
              // 共享材料：写回材料记录，预览里所有引用它的题同步更新
              updateMaterial(q.materialId, { text: exValNow, label: extraLbNow || '材料' });
              res.questions.forEach(other => { if (other.materialId === q.materialId) other.extraText = exValNow; });
              q.extraText = exValNow;
            } else if (extraLbNow || exValNow) {
              const m = exValNow ? ensureMaterial({ text: exValNow, label: extraLbNow || '材料' }) : null;
              if (m) {
                q.materialId = m.id;
                res.questions.forEach(other => { if (other !== q && String(other.extraText || '').trim() === exValNow) { other.materialId = m.id; other.extraText = exValNow; } });
              }
              q.extraText = exValNow;
            } else {
              delete q.extraText;
              delete q.materialId;
            }
            q.stem = stemTa.value.trim();
            q.options = opts.map(o => ({ key: o.key, text: String(o.text || '').trim() })).filter(o => o.text !== '');
            q.answer = ansIn.value.trim();
            q.analysis = anaTa.value.trim();
            q.section = secIn.value.trim();
            q.meta = { ...(q.meta || {}), points: ptsIn.value.trim() };
            const yr = quiz.parseYearRegion(yearIn.value);
            if (yr.year) q.meta.year = yr.year; else delete q.meta.year;
            if (yr.region) q.meta.region = yr.region; else delete q.meta.region;
            const rr = parseFloat(rateIn.value.replace(/[^\d.]/g, ''));
            if (isFinite(rr) && rr > 0) q.meta.correctRate = Math.min(100, Math.round(rr * 10) / 10); else delete q.meta.correctRate;
            res.userEdited = true;
            refreshAfterEdit(res);
            const top = pBody.scrollTop;
            renderFull();
            pBody.scrollTop = top;
          },
        }),
      ]));
    };

    // 材料区块：整体预览里同材料只放一份，后面接着列题目；editable 时可直接改共享材料
    // orderPrefix：材料分组序号（如「一、」），仅组头传入
    const buildMaterialNode = (exMat, exLabel, editable = false, orderPrefix = '') => {
      const exFlat = String(exMat.text || '').replace(/\s+/g, '');
      const node = el('div', {
        style: {
          padding: '3px 7px', borderRadius: '5px', background: 'rgba(74,144,226,.06)',
          borderLeft: '3px solid #4A90E2', fontSize: '11.5px', lineHeight: '1.55',
          color: 'var(--text-2)', wordBreak: 'break-word', marginLeft: editable ? '0' : '18px',
        }
      });
      const editBtn = el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', text: '✏ 编辑材料',
        title: '修改后所有使用这份材料的题同步更新',
        style: { padding: '0 6px', fontSize: '10px', minHeight: '0', color: '#4A90E2', background: 'rgba(74,144,226,.08)', borderRadius: '4px' },
        onClick: () => {
          const body = node.querySelector('.mat-body');
          const head = node.querySelector('.mat-head');
          if (!body) return;
          const ta = el('textarea', { style: { ...editInp, resize: 'vertical', minHeight: '76px' } });
          ta.value = exMat.text || '';
          const save = el('button', {
            type: 'button', class: 'btn btn-sm btn-primary', text: '保存材料',
            style: { padding: '2px 8px', fontSize: '10.5px', minHeight: '0' },
            onClick: () => {
              const val = ta.value.trim();
              if (exMat.id) {
                updateMaterial(exMat.id, { text: val, label: exLabel });
                res.questions.forEach(q => { if (q.materialId === exMat.id) q.extraText = val; });
              } else {
                const m = val ? ensureMaterial({ text: val, label: exLabel }) : null;
                if (m) res.questions.forEach(q => { if (String(q.extraText || '').trim() === exMat.text) { q.materialId = m.id; q.extraText = val; } });
              }
              res.userEdited = true;
              refreshAfterEdit(res);
              const top = pBody.scrollTop; renderFull(); pBody.scrollTop = top;
              toastSuccess('共享材料已更新，使用这份材料的题已同步');
            },
          });
          const cancel = el('button', {
            type: 'button', class: 'btn btn-sm btn-ghost', text: '取消',
            style: { padding: '2px 8px', fontSize: '10.5px', minHeight: '0' },
            onClick: () => { const top = pBody.scrollTop; renderFull(); pBody.scrollTop = top; },
          });
          body.replaceChildren(ta, el('div', { style: { display: 'flex', gap: '6px', justifyContent: 'flex-end', marginTop: '4px' } }, [cancel, save]));
          head.style.display = 'none';
          ta.focus();
        },
      });
      const head = el('div', { class: 'mat-head', style: { display: 'flex', gap: '5px', alignItems: 'baseline', flexWrap: 'wrap', marginBottom: '1px' } }, [
        el('b', { text: orderPrefix + exLabel, style: { color: '#4A90E2' } }),
        el('span', { text: `共 ${exFlat.length} 字 · 可滚动查看`, style: { fontSize: '10px', color: 'var(--text-3)' } }),
        exMat.shared ? el('span', { text: '🔗 共享材料', style: { fontSize: '10px', color: '#2E9E5B' } }) : null,
        editable ? editBtn : null,
      ]);
      const body = el('div', { class: 'mat-body', style: { maxHeight: '132px', overflowY: 'auto' } });
      if (exMat.html) applyRichHtml(body, exMat.html, exMat.text);
      else { body.textContent = exMat.text || ''; body.style.whiteSpace = 'pre-wrap'; }
      node.append(head, body);
      return node;
    };

    const buildPreviewCard = (q, i, showMaterial = true, num = null) => {
      const answered = q.answer && q.answer !== '';
      const isSel = selected.has(q);
      const card = el('div', {
        class: 'preview-q-card',
        'data-selected': isSel ? '1' : '0',
        style: {
          background: isSel ? 'rgba(74,144,226,.06)' : 'var(--card)', borderRadius: '8px', padding: '8px 10px',
          border: isSel ? '1px solid #4A90E2' : '1px solid var(--border, rgba(0,0,0,.08))', display: 'flex', flexDirection: 'column', gap: '4px',
        }
      });
      const editBtn = el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', text: '✏ 调整', title: '调整本题题干 / 选项 / 答案 / 解析',
        style: { padding: '1px 6px', fontSize: '10.5px', minHeight: '0', color: '#4A90E2', background: 'rgba(74,144,226,.08)', borderRadius: '5px', flex: '0 0 auto' },
        onClick: () => openEditor(card, q, i),
      });
      const check = el('input', {
        type: 'checkbox', class: 'preview-q-check', title: '勾选本题（可用于删除）',
        style: { width: '15px', height: '15px', margin: '2px 0 0', accentColor: '#4A90E2', flex: '0 0 auto', cursor: 'pointer' },
        onChange: (e) => {
          if (e.target.checked) selected.add(q); else selected.delete(q);
          card.style.background = e.target.checked ? 'rgba(74,144,226,.06)' : 'var(--card)';
          card.style.border = e.target.checked ? '1px solid #4A90E2' : '1px solid var(--border, rgba(0,0,0,.08))';
          card.setAttribute('data-selected', e.target.checked ? '1' : '0');
          updateSelUi();
        },
      });
      check.checked = isSel;
      card.appendChild(el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12.5px', lineHeight: '1.55' } }, [
        check,
        el('span', { text: `${num != null ? num : i + 1}.`, style: { color: 'var(--text-3)', flex: '0 0 auto' } }),
        el('span', { text: quiz.typeText(q.type, true), style: { fontSize: '10.5px', color: '#4A90E2', background: 'rgba(74,144,226,.12)', borderRadius: '4px', padding: '0 5px', flex: '0 0 auto', lineHeight: '1.6' } }),
        stemNode(q, { color: 'var(--text)', fontWeight: '600', flex: '1', minWidth: 0, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }),
        editBtn,
      ]));
      const exMat = materialOfQuestion(q);
      if (showMaterial && exMat) {
        const exLabel = (quiz.isCustomType(q.type) ? quiz.getCustomTypeExtraLabel(q.type) : '') || exMat.label || '材料';
        card.appendChild(buildMaterialNode(exMat, exLabel, false));
      }
      if ((q.options || []).length) {
        const optWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px', paddingLeft: '18px', fontSize: '11.5px', color: 'var(--text-2)', lineHeight: '1.55' } });
        q.options.forEach(o => optWrap.appendChild(el('div', { text: `${o.key}. ${o.text}`, style: { wordBreak: 'break-word' } })));
        card.appendChild(optWrap);
      }
      const ansStr = answered ? String(q.answer) : '';
      const longAns = answered && ansStr.length > 40;
      card.appendChild(el('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px', lineHeight: '1.55', paddingLeft: '18px' } }, [
        el('span', { text: answered ? (longAns ? `答案（共 ${ansStr.length} 字，见下方）` : `答案：${ansStr}`) : '未提供答案', style: { color: answered ? '#2E9E5B' : 'var(--text-3)', fontWeight: '700' } }),
        q.meta && q.meta.year ? el('span', { text: `年份：${q.meta.year}${q.meta.region ? ' ' + q.meta.region : ''}`, style: { color: 'var(--text-2)', fontWeight: '600' } }) : null,
        q.meta && q.meta.correctRate != null && q.meta.correctRate !== '' ? el('span', { text: `正确率：${q.meta.correctRate}%`, style: { color: '#B26A00', fontWeight: '600' } }) : null,
        q.section ? el('span', { text: `章节：${q.section}`, style: { color: 'var(--text-3)' } }) : null,
        q.meta && q.meta.points ? el('span', { text: `考点：${q.meta.points}`, style: { color: 'var(--text-3)' } }) : null,
      ]));
      if (longAns) {
        card.appendChild(el('div', {
          text: ansStr,
          style: { marginLeft: '18px', padding: '4px 7px', borderRadius: '5px', background: 'rgba(46,158,91,.06)', borderLeft: '3px solid #2E9E5B', fontSize: '11.5px', lineHeight: '1.55', color: 'var(--text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '150px', overflowY: 'auto' },
        }));
      }
      if (q.analysis) {
        card.appendChild(el('div', {
          style: { marginLeft: '18px', marginTop: '3px', padding: '4px 7px', borderRadius: '5px', background: 'var(--card)', border: '1px solid var(--border, rgba(0,0,0,.08))', fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.55', wordBreak: 'break-word' },
        }, [
          el('div', { text: `解析（共 ${String(q.analysis).length} 字，可滚动查看）`, style: { fontWeight: '700', marginBottom: '1px' } }),
          el('div', { text: q.analysis, style: { whiteSpace: 'pre-wrap', maxHeight: '160px', overflowY: 'auto' } }),
        ]));
      }
      return card;
    };

    const selBtnStyle = { padding: '3px 9px', fontSize: '11.5px', minHeight: '0' };
    const selInfo = el('span', { text: '已选 0 道', style: { fontSize: '11px', color: 'var(--text-3)', flex: '0 0 auto' } });
    const selectAllBtn = el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text: '全选', title: '勾选全部题目',
      style: selBtnStyle,
      onClick: () => { res.questions.forEach(q => selected.add(q)); const top = pBody.scrollTop; renderFull(); pBody.scrollTop = top; },
    });
    const invertBtn = el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text: '非全选', title: '反选：已选与未选互换',
      style: selBtnStyle,
      onClick: () => {
        res.questions.forEach(q => { if (selected.has(q)) selected.delete(q); else selected.add(q); });
        const top = pBody.scrollTop; renderFull(); pBody.scrollTop = top;
      },
    });
    const delBtn = el('button', {
      type: 'button', class: 'btn btn-sm btn-ghost', text: '删除',
      title: '删除已勾选的题目（会弹出确认）',
      style: { ...selBtnStyle, color: '#EF476F' },
      onClick: () => confirmDelete(),
    });
    const importBtn = el('button', {
      type: 'button', class: 'btn btn-primary', text: `确认导入 ${res.questions.length} 道`,
      style: { padding: '4px 12px', fontSize: '12px', minHeight: '0' },
      onClick: () => { closeOv(); confirmBtn.click(); },
    });
    function updateSelUi() {
      [...selected].forEach(q => { if (!res.questions.includes(q)) selected.delete(q); });
      const n = selected.size, total = res.questions.length;
      pTitle.textContent = `📋 整体预览 · 共 ${total} 道`;
      selInfo.textContent = n ? `已选 ${n} / ${total} 道` : '已选 0 道';
      delBtn.textContent = n ? `🗑 删除（${n}）` : '🗑 删除';
      delBtn.disabled = !n;
      delBtn.style.opacity = n ? '1' : '.45';
      delBtn.style.cursor = n ? 'pointer' : 'not-allowed';
      selectAllBtn.disabled = !total;
      invertBtn.disabled = !total;
      selectAllBtn.style.opacity = total ? '1' : '.45';
      invertBtn.style.opacity = total ? '1' : '.45';
      importBtn.textContent = total ? `确认导入 ${total} 道` : '确认导入';
      importBtn.disabled = !total;
      importBtn.style.opacity = total ? '1' : '.45';
    }
    function confirmDelete() {
      const n = selected.size;
      if (!n) return;
      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 100000030, alignItems: 'center', padding: '12px' } });
      const box = el('div', {
        class: 'confirm-box',
        style: { maxWidth: '340px', width: '92%', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '12px', background: 'var(--card)', boxShadow: '0 12px 40px rgba(0,0,0,.22)' }
      }, [
        el('div', { text: `确定删除已选中的 ${n} 道题吗？`, style: { fontSize: '13.5px', fontWeight: '700', color: 'var(--text)' } }),
        el('div', { text: '删除后这些题不会出现在预览和导入结果中，其他题目不受影响。', style: { fontSize: '11.5px', color: 'var(--text-2)', lineHeight: '1.55' } }),
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' } }, [
          el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '4px 12px', fontSize: '12px', minHeight: '0' }, onClick: () => mask.remove() }),
          el('button', {
            type: 'button', class: 'btn btn-sm btn-primary confirm-del-ok', text: '确定删除',
            style: { padding: '4px 12px', fontSize: '12px', minHeight: '0', background: '#EF476F', borderColor: '#EF476F' },
            onClick: () => {
              const removed = selected.size;
              res.questions = res.questions.filter(q => !selected.has(q));
              selected.clear();
              res.userEdited = true;
              mask.remove();
              const top = pBody.scrollTop;
              refreshAfterEdit(res);
              renderFull();
              pBody.scrollTop = top;
              toastSuccess(`已删除 ${removed} 道题`);
            },
          }),
        ]),
      ]);
      mask.appendChild(box);
      mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
      document.body.appendChild(mask);
    }

    const renderFull = () => {
      const s = recomputeStats(res);
      clear(pBody);
      pTitle.textContent = `📋 整体预览 · 共 ${res.questions.length} 道`;
      const metaParts = [
        `有答案 ${s.answered} 道`, `无答案 ${s.unanswered} 道`,
        `答案位置：${res.modeLabel || res.mode || '未知'}`,
        examMode ? `${typeSel.options[typeSel.selectedIndex].textContent}` : null,
        res.userEdited ? '已手动调整' : null,
      ].filter(Boolean);
      pBody.appendChild(el('div', { text: metaParts.join(' · '), style: { fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.5' } }));
      if (examMode) {
        const paperName = (paperIn.value || '').trim() || '（导入时默认取文件名）';
        const dateTxt = examDateStr();
        const y = parseInt(yearIn.value, 10) || new Date().getFullYear();
        const src = (sourceIn.value || '').trim() || paperName;
        const loc = createFolderCb.checked
          ? `按试卷名「${paperName}」新建/复用分类${selectedFolder ? `（上级：${selectedFolder.name}）` : '（顶层）'}`
          : (selectedFolder ? selectedFolder.name : '默认顶层分类 / 未分类');
        pBody.appendChild(el('div', {
          style: {
            background: 'rgba(74,144,226,.06)', border: '1px solid rgba(74,144,226,.15)', borderRadius: '8px',
            padding: '6px 9px', display: 'flex', flexWrap: 'wrap', gap: '4px 16px', fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.6',
          }
        }, [
          el('span', { text: `试卷：${paperName}` }),
          el('span', { text: `日期：${dateTxt || y + ' 年'}` }),
          el('span', { text: `来源：${src}` }),
          el('span', { text: `位置：${loc}` }),
        ]));
      }
      if (res.errors && res.errors.length) {
        pBody.appendChild(el('div', { text: '⚠ ' + res.errors.join('；'), style: { fontSize: '10.5px', color: '#EF476F' } }));
      }
      if (!res.questions.length) {
        pBody.appendChild(el('div', {
          text: '已删除全部题目，可关闭预览后重新选择文件或修改识别文本。',
          style: { fontSize: '12px', color: 'var(--text-3)', textAlign: 'center', padding: '26px 10px', background: 'var(--card)', borderRadius: '8px', border: '1px dashed var(--border, rgba(0,0,0,.14))' },
        }));
      }
      // 按材料分组：同一份材料只显示一次，以「一、二、…」编号，后面接着列使用它的题目（1 2 3…）
      // 无材料的题集中列在分组之后；题号按显示顺序连续编号
      const groups = new Map();
      const noMat = [];
      res.questions.forEach((q, i) => {
        const m = materialOfQuestion(q);
        if (!m) { noMat.push({ q, i }); return; }
        const key = m.id ? `id:${m.id}` : `txt:${String(m.text || '').replace(/\s+/g, '')}`;
        if (!groups.has(key)) groups.set(key, { m, items: [] });
        groups.get(key).items.push({ q, i });
      });
      let groupNo = 0, displayNo = 0;
      groups.forEach(g => {
        groupNo += 1;
        const firstQ = g.items[0].q;
        const exLabel = (quiz.isCustomType(firstQ.type) ? quiz.getCustomTypeExtraLabel(firstQ.type) : '') || g.m.label || '材料';
        const grp = el('div', {
          style: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '6px', borderRadius: '8px', background: 'rgba(74,144,226,.03)', border: '1px solid rgba(74,144,226,.14)' }
        }, [
          buildMaterialNode(g.m, exLabel, true, `${cnNum(groupNo)}、`),
        ]);
        g.items.forEach(({ q, i }) => grp.appendChild(buildPreviewCard(q, i, false, ++displayNo)));
        pBody.appendChild(grp);
      });
      noMat.forEach(({ q, i }) => pBody.appendChild(buildPreviewCard(q, i, true, ++displayNo)));
      updateSelUi();
    };

    const pFoot = el('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap', padding: '8px 24px 8px 12px', borderTop: '1px solid var(--border)', background: 'var(--card)', flexShrink: '0' }
    }, [
      el('span', { text: '勾选后可全选/非全选/删除 · 点「✏ 调整」修改内容', style: { fontSize: '10.5px', color: 'var(--text-3)', marginRight: 'auto', flex: '1 1 130px', minWidth: '0', lineHeight: '1.5' } }),
      selInfo, selectAllBtn, invertBtn, delBtn,
      el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '关闭预览', style: { padding: '4px 12px', fontSize: '12px', minHeight: '0' }, onClick: closeOv }),
      importBtn,
    ]);
    pbox.appendChild(pHead); pbox.appendChild(pBody); pbox.appendChild(pFoot);
    ov.appendChild(pbox);
    ov.onclick = (e) => { if (e.target === ov) closeOv(); };
    makeResizable(pbox, { minW: 340, minH: 280 });
    document.body.appendChild(ov);
    renderFull();
  }

  function renderPreviewList(res) {
    clear(previewList);
    if (!res.questions.length) {
      previewList.appendChild(el('div', { text: '选择文件或粘贴文本后，这里会实时显示识别到的题目预览', style: { fontSize: '11px', color: 'var(--text-3)', textAlign: 'center', padding: '18px 6px' } }));
      return;
    }
    res.questions.forEach((q, i) => {
      const optsText = (q.options || []).map(o => `${o.key}. ${o.text}`).join('   ');
      const answered = q.answer && q.answer !== '';
      const ansFlat = answered ? String(q.answer).replace(/\s+/g, ' ').trim() : '';
      const ansShort = ansFlat.length > 56 ? ansFlat.slice(0, 56) + '…' : ansFlat;
      const exMat = materialOfQuestion(q);
      const exFlat = String((exMat && exMat.text) || '').replace(/\s+/g, '');
      const exLine = String((exMat && exMat.text) || '').replace(/\s+/g, ' ').trim();
      const exLabel = (quiz.isCustomType(q.type) ? quiz.getCustomTypeExtraLabel(q.type) : '') || (exMat && exMat.label) || '材料';
      previewList.appendChild(el('div', {
        style: {
          background: 'var(--card)', borderRadius: '6px', padding: '5px 7px',
          border: '1px solid var(--border, rgba(0,0,0,.06))', display: 'flex', flexDirection: 'column', gap: '1px',
        }
      }, [
        el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '4px', fontSize: '11.5px', lineHeight: '1.45' } }, [
          el('span', { text: `${i + 1}.`, style: { color: 'var(--text-3)', flex: '0 0 auto' } }),
          el('span', { text: quiz.typeText(q.type, true), style: { fontSize: '10px', color: '#4A90E2', background: 'rgba(74,144,226,.12)', borderRadius: '4px', padding: '0 4px', flex: '0 0 auto', lineHeight: '1.5' } }),
          stemNode(q, { color: 'var(--text)', fontWeight: '600', flex: '1', minWidth: 0, wordBreak: 'break-word' }),
        ]),
        exMat ? el('div', {
          text: `📄 ${exLabel}${exMat.shared ? ' 🔗共享' : ''}（共 ${exFlat.length} 字）：${exLine.slice(0, 44)}${exLine.length > 44 ? '…' : ''}`,
          style: { fontSize: '10.5px', color: '#3B74C4', lineHeight: '1.45', wordBreak: 'break-word', background: 'rgba(74,144,226,.06)', borderLeft: '3px solid #4A90E2', borderRadius: '4px', padding: '1px 5px' },
        }) : null,
        optsText ? el('div', { text: optsText, style: { fontSize: '10.5px', color: 'var(--text-2)', lineHeight: '1.45', wordBreak: 'break-word' } }) : null,
        el('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap', fontSize: '10.5px', lineHeight: '1.45' } }, [
          el('span', { text: answered ? `答案：${ansShort}` : '未提供答案', style: { color: answered ? '#2E9E5B' : 'var(--text-3)', fontWeight: answered ? '700' : '500' } }),
          q.meta && q.meta.year ? el('span', { text: q.meta.region ? `${q.meta.year} ${q.meta.region}` : `${q.meta.year}年`, title: '年份/地区', style: { color: 'var(--text-2)', background: 'rgba(74,144,226,.09)', borderRadius: '4px', padding: '0 4px', flex: '0 0 auto' } }) : null,
          q.meta && q.meta.correctRate != null && q.meta.correctRate !== '' ? el('span', { text: `正确率 ${q.meta.correctRate}%`, title: '正确率', style: { color: '#B26A00', background: 'rgba(242,153,74,.12)', borderRadius: '4px', padding: '0 4px', flex: '0 0 auto' } }) : null,
          q.analysis ? el('span', { text: `解析：${q.analysis.length > 48 ? q.analysis.slice(0, 48) + '…' : q.analysis}`, style: { color: 'var(--text-3)', flex: '1', minWidth: 0 } }) : null,
          q.section ? el('span', { text: q.section, style: { color: 'var(--text-3)', flex: '0 0 auto' } }) : null,
        ]),
      ]));
    });
  }

  function renderPreview() {
    const res = parsePaperText(rawArea.value || '', { answerMode: answerSel.value, typeMode: typeSel.value });
    // 回填 OCR 表格占位符：题干/材料转成含 <table> 的富文本，纯文本字段保留可读文字
    res.questions.forEach(hydrateQuestionTables);
    // 同一份材料按内容去重建共享记录：一篇材料可被多道题引用，编辑一处即可同步全部
    bindMaterialsToQuestions(res.questions);
    lastResult = res;
    const s = res.stats;
    const tableHint = TABLE_OFF.list.length ? ` · 表格 ${TABLE_OFF.list.length} 个` : '';
    statsLine.textContent = res.questions.length
      ? `识别 ${s.total} 道 · 有答案 ${s.answered} 道 · 无答案 ${s.unanswered} 道${s.sections ? ` · ${s.sections} 个章节` : ''}${tableHint}`
      : '尚未识别到题目';
    hintLine.textContent = res.questions.length
      ? (answerSel.value === 'auto' && res.autoNote ? `${res.autoNote} · 识别结果有误可在上方手动切换答案位置 / 题型` : '预览确认无误后点「确认导入」写入题库')
      : '支持识别「1. 题干 / A. 选项 / 答案：A / 解析：…」结构的文字，也可选 Excel/CSV 表格';
    errLine.textContent = res.errors && res.errors.length ? '⚠ ' + res.errors.join('；') : '';
    renderPreviewList(res);
    previewAllBtn.textContent = res.questions.length ? `🔍 整体预览（${res.questions.length} 道）` : '🔍 整体预览';
    previewAllBtn.style.display = res.questions.length ? '' : 'none';
    confirmBtn.textContent = res.questions.length ? `确认导入 ${res.questions.length} 道` : '确认导入';
    confirmBtn.disabled = !res.questions.length;
    confirmBtn.style.opacity = res.questions.length ? '1' : '.45';
  }

  let onStatus = (msg) => { statusLine.textContent = msg; };
  async function handleFiles(fileList) {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    let combined = '';
    const errs = [];
    resetTables();
    const ctx = { tableCount: 0 };
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const prefix = files.length > 1 ? `[${i + 1}/${files.length}] ` : '';
      onStatus(prefix + `正在解析 ${f.name}…`);
      try {
        const t = await extractFileText(f, (m) => { statusLine.textContent = prefix + `${f.name}：${m}`; }, ctx);
        if (t && String(t).trim()) combined += (combined ? '\n\n' : '') + String(t).trim();
        else errs.push(`${f.name}：没有提取到文字`);
      } catch (e) {
        console.warn('[quizImport] 解析失败', f.name, e);
        errs.push(`${f.name}：${e && e.message ? e.message : e}`);
      }
    }
    if (examMode && files[0]) {
      const base = files[0].name.replace(/\.[^.]+$/, '');
      if (paperIn && !paperIn.value.trim()) paperIn.value = base;
      if (sourceIn && !sourceIn.value.trim()) sourceIn.value = base;
    }
    rawArea.value = combined;
    const chars = combined.replace(/\s/g, '').length;
    if (combined.trim()) {
      statusLine.textContent = `已识别 ${files.length} 个文件 · 共 ${chars} 字${errs.length ? ` · ${errs.length} 个文件失败：${errs.join('；')}` : ''}`;
      statusLine.style.color = errs.length ? '#EF476F' : 'var(--text-2)';
    } else {
      statusLine.textContent = errs.length ? `解析失败：${errs.join('；')}` : '没有提取到文字，请换一个文件试试';
      statusLine.style.color = '#EF476F';
      toastError(errs[0] || '没有提取到文字');
    }
    rawEdited = false;
    renderPreview();
  }
  fileInput.addEventListener('change', () => {
    const fs = [...(fileInput.files || [])];
    fileInput.value = '';
    handleFiles(fs);
  });
  answerSel.addEventListener('change', renderPreview);
  typeSel.addEventListener('change', renderPreview);
  rawArea.addEventListener('input', () => {
    rawEdited = true;
    clearTimeout(parseTimer);
    parseTimer = setTimeout(renderPreview, 250);
  });

  confirmBtn.addEventListener('click', () => {
    if (!lastResult || !lastResult.questions.length) { toastError('没有可导入的题目'); return; }
    const baseDefaults = { ...defaults };
    if (examMode) {
      const paperName = (paperIn.value || '').trim() || '导入试卷';
      const yearVal = parseInt(yearIn.value, 10);
      if (createFolderCb.checked) {
        const parentId = selectedFolder ? selectedFolder.id : null;
        let folder = quiz.getFolders().find(f => f.name === paperName && (f.parentId || null) === (parentId || null));
        if (!folder) folder = quiz.saveFolder({ name: paperName, parentId });
        baseDefaults.folderId = folder.id;
        baseDefaults.folderName = folder.name;
      } else if (selectedFolder) {
        baseDefaults.folderId = selectedFolder.id;
        baseDefaults.folderName = selectedFolder.name;
      }
      baseDefaults.sourceName = (sourceIn.value || '').trim() || paperName;
      baseDefaults.year = !isNaN(yearVal) && yearVal > 0 ? yearVal : new Date().getFullYear();
      baseDefaults.date = examDateStr();
      baseDefaults.difficulty = baseDefaults.difficulty != null ? baseDefaults.difficulty : 5;
    }
    const list = lastResult.questions.map(q => buildQuestionData(q, baseDefaults));
    const saved = quiz.saveQuestions(list);
    try { quiz.ensureFoldersFromQuestions(); } catch (_) { }
    const noAns = list.filter(q => !q.answer).length;
    mask.remove();
    toastSuccess(`已导入 ${saved.length} 道题${noAns ? `（${noAns} 道暂无答案）` : ''}${baseDefaults.folderName ? ` · 分类「${baseDefaults.folderName}」` : ''}`);
    if (typeof onDone === 'function') { try { onDone(saved); } catch (_) { } }
  });

  box.appendChild(header);
  box.appendChild(body);
  box.appendChild(footer);
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) close(); };
  document.body.appendChild(mask);
  makeResizable(box, { minW: 340, minH: 300 });
  renderPreview(); // 初始空态
  return { close, mask };
}
