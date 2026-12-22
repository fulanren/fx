// 仅识别文字（不保存图片 / 不保存 PDF）：
//  - runOCRBlob(blob, { silent, mode })：对任意图片 Blob 直接 OCR，返回 { text, tables, mode, flow, lowQuality? }
//      mode: text 纯文本 / table 表格 / flow 流程图（Mermaid 代码）
//  - pickPdfPagesForOCR(file)：打开 PDF 选页框，返回 { pdf, pageNums, scale }，不落库任何文件
import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { ensurePdfJsAsync, ocrRecognize, ocrErrText, prewarmOcrWorker, vendorUrl } from '../utils/deps.js';
import { buildQualityPicker } from '../utils/pdfQuality.js';
import { filterOcrResult } from '../utils/ocrFilter.js';
import { buildTableEnhancedText } from '../utils/ocrTable.js';
import { buildFlowResult } from '../utils/ocrFlow.js';
import { isVisionEnabled, visionRecognize } from '../utils/visionOcr.js';

// tesseract 主脚本多源兜底：CDN 单个源不通/慢时不至于一直卡在「识别中」
const OCR_MAIN_URLS = [
  vendorUrl('ocr-assets/tesseract/tesseract.min.js'),   // 同源自托管，移动网络下最稳
  'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js',
  'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
];
let __ocrScriptPromise = null;
function loadScript() {
  if (window.Tesseract) return Promise.resolve();
  if (__ocrScriptPromise) return __ocrScriptPromise;
  __ocrScriptPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (window.Tesseract) { resolve(); return; }
      if (idx >= OCR_MAIN_URLS.length) { reject(new Error('OCR 引擎脚本加载失败')); return; }
      const url = OCR_MAIN_URLS[idx++];
      const s = document.createElement('script');
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ok && window.Tesseract) resolve();
        else { try { s.remove(); } catch (e) { } tryNext(); }
      };
      const timer = setTimeout(() => finish(false), 8000);
      s.src = url;
      s.async = true;
      s.onload = () => finish(true);
      s.onerror = () => finish(false);
      document.head.appendChild(s);
    };
    tryNext();
  }).catch((e) => { __ocrScriptPromise = null; throw e; });
  return __ocrScriptPromise;
}

// OCR 分辨率窗口：
//  - 超大原图缩到长边 2000：图片再大 Tesseract 不会更准，只会成倍变慢
//  - 小图放大到长边约 1500（最多 2.5 倍）：字太小是识别不准的主要原因之一
const OCR_MAX_EDGE = 2000;
const OCR_UP_EDGE = 1100;
const OCR_UP_TARGET = 1500;

function loadImageFromBlob(blob) {
  return new Promise((resolve) => {
    const imgObj = new Image();
    const url = URL.createObjectURL(blob);
    imgObj.onload = () => resolve({ img: imgObj, revoke: () => URL.revokeObjectURL(url) });
    imgObj.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    imgObj.src = url;
  });
}

/** 统一 OCR 预处理：缩放到合适分辨率 + 白底 + JPEG Base64；支持 Blob/File 或已画好的 Canvas（省一次编解码） */
export async function blobToDataUrl(source, opts = {}) {
  if (!source) return null;
  const maxEdge = opts.maxEdge || OCR_MAX_EDGE;
  let srcEl, sw, sh, revoke = null;
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    srcEl = source; sw = source.width; sh = source.height;
  } else {
    const loaded = await loadImageFromBlob(source);
    if (!loaded) return null;
    srcEl = loaded.img; sw = srcEl.width; sh = srcEl.height; revoke = loaded.revoke;
  }
  if (!sw || !sh) { if (revoke) revoke(); return null; }

  const longEdge = Math.max(sw, sh);
  let scale = 1;
  if (longEdge > maxEdge) scale = maxEdge / longEdge;
  else if (longEdge < OCR_UP_EDGE) scale = Math.min(2.5, OCR_UP_TARGET / longEdge);

  const cw = Math.max(1, Math.round(sw * scale));
  const ch = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  // 填白底，防止透明 PNG 被识别成全黑
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  if ('imageSmoothingEnabled' in ctx) ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcEl, 0, 0, cw, ch);
  if (revoke) revoke();
  return canvas.toDataURL('image/jpeg', 0.92);
}

/** 预热 OCR：先加载脚本并初始化常驻 worker，把等待时间藏到用户选图/选页的过程里 */
export async function prewarmOCR() {
  try {
    if (!window.Tesseract) {
      await loadScript();
    }
    if (!window.Tesseract) return false;
    return await prewarmOcrWorker('chi_sim+eng');
  } catch (e) {
    console.warn('OCR 预热失败：', e);
    return false;
  }
}

/** 纯识别：直接对传入的 File/Blob/Canvas 做 OCR 并返回文字，不入库图片、不写 OCR 缓存、不依赖卡片已保存 */
export async function runOCRBlob(blob, options = {}) {
  let statusToast = null;
  try {
    if (!blob) { toastError('图片文件为空'); return null; }

    if (!window.Tesseract) {
      try { await loadScript(); } catch (e) { toastError('OCR 引擎加载失败，请检查网络'); return null; }
    }
    if (!window.Tesseract) { toastError('OCR 引擎加载失败，请检查网络'); return null; }

    // 常驻进度提示：平板首次识别要下载内核/语言包 + 算几十秒，2.5 秒就消失的 toast 会让人以为卡死
    const prefix = options.statusPrefix ? options.statusPrefix + ' · ' : '';
    if (!options.silent || options.statusPrefix) {
      statusToast = toastSuccess(prefix + '正在准备识别文字…（首次需加载引擎，请稍候）', { duration: 0 });
    }
    const ocrLogger = (m) => {
      if (!statusToast || !m) return;
      const st = String(m.status || '');
      const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : null;
      let label = '';
      if (/recognizing/i.test(st)) label = pct !== null ? `正在识别文字… ${pct}%` : '正在识别文字…';
      else if (/traineddata|language/i.test(st)) label = pct !== null ? `正在加载语言包… ${pct}%（首次较慢）` : '正在加载语言包…（首次较慢）';
      else if (/core|initializ|loading/i.test(st)) label = pct !== null ? `正在准备识别引擎… ${pct}%` : '正在准备识别引擎…';
      if (label) statusToast.update(prefix + label);
    };

    const base64Image = await blobToDataUrl(blob);
    if (!base64Image) { toastError('图片解码失败'); return null; }

    const reqMode = options.mode || (options.withTables ? 'table' : 'text');

    // 视觉大模型通道：配置完整时优先走视觉识别（能直接还原表格行列 / 流程层级 / 交叉对应关系）。
    // 失败或没配置就静默回退到下面的本地 Tesseract，保证离线仍可用。
    if (isVisionEnabled()) {
      try {
        if (statusToast) statusToast.update(prefix + '正在用视觉模型识别…（表格/流程/对应关系）');
        const vres = await visionRecognize(base64Image, reqMode, {
          tableOffset: options.tableOffset || 0,
          timeout: 120000,
        });
        if (vres && typeof vres.text === 'string') {
          // 交叉对应图：把原图存库并拼到对应表前面，实现「原图 + 对应关系表」
          if (vres.kind === 'cross' && vres.html) {
            try {
              const qm = await import('../utils/quizRich.js');
              let file = blob;
              if (typeof HTMLCanvasElement !== 'undefined' && blob instanceof HTMLCanvasElement) {
                file = await new Promise(r => blob.toBlob(r, 'image/jpeg', 0.9));
              }
              if (file) {
                const info = await qm.saveRichImage(file);
                vres.html = `<img src="${info.url}" data-img-id="${info.id}" style="max-width:100%;height:auto;border-radius:6px;margin:4px 0;" /><br>` + vres.html;
              }
            } catch (e) { console.warn('[OCR] 对应图原图存库失败，仅插入对应表：', e); }
          }
          return {
            text: vres.text,
            tables: vres.tables || [],
            mode: reqMode,
            flow: !!vres.flow,
            kind: vres.kind || 'text',
            html: vres.html || '',
            vision: true,
          };
        }
      } catch (e) {
        console.warn('[OCR] 视觉模型识别失败，回退本地 Tesseract：', e);
        if (statusToast) statusToast.update(prefix + '视觉识别失败，正在改用本地识别…');
      }
    }

    // 屏蔽底层噪音
    const originalWarn = console.warn;
    console.warn = function (...args) {
      if (args[0] && typeof args[0] === 'string' && (args[0].includes('Parameter not found') || args[0].includes('Warning'))) return;
      originalWarn.apply(console, args);
    };

    let text = '';
    let data = {};
    try {
      const result = await ocrRecognize(base64Image, 'chi_sim+eng', { logger: ocrLogger });
      data = (result && result.data) || {};
      text = (data.text || '').trim();
    } catch (err) {
      console.error('OCR 运行错误:', err);
      toastError('OCR 失败：' + ocrErrText(err));
      return null;
    } finally {
      console.warn = originalWarn;
    }

    // ocrRecognize 已统一清洗（data.__ocrQuality）；这里再做一层兜底，确保即便绕过统一入口也能过滤乱码
    const qual = data.__ocrQuality || filterOcrResult(data, text);
    if (!qual.ok) {
      const low = !!qual.lowQuality;
      if (low) console.warn('[OCR] 识别结果疑似乱码或全是噪声，已丢弃：', qual.reason);
      if (!options.silent) toastError(low ? '识别到疑似乱码，已跳过' : '未识别到文字，图片可能是纯图形');
      return low ? { text: '', lowQuality: true } : { text: '' };
    }

    const cleanText = (qual.text || text).trim();
    // 识别模式：text 纯文本（默认）/ table 表格（占位符+HTML）/ flow 流程图（Mermaid 代码）
    // withTables 为 quizImport 的历史入参，等价于 table 模式
    const mode = options.mode || (options.withTables ? 'table' : 'text');
    let tableResult = null;
    let flowResult = null;
    if (mode === 'table') {
      try {
        tableResult = buildTableEnhancedText(data, cleanText, options.tableOffset || 0);
      } catch (e) { console.warn('[OCR] 表格重建失败，保留纯文本：', e); }
    } else if (mode === 'flow') {
      try {
        flowResult = buildFlowResult(data, cleanText);
      } catch (e) { console.warn('[OCR] 流程图重建失败，保留纯文本：', e); }
    }
    return {
      text: (flowResult && flowResult.text) || (tableResult && tableResult.enhanced ? tableResult.text : cleanText),
      tables: (tableResult && tableResult.tables) || [],
      mode,
      kind: (flowResult && flowResult.kind) || (tableResult ? 'table' : 'text'),
      flow: !!(flowResult && flowResult.flow),
      html: (flowResult && flowResult.html) || '',
    };
  } catch (e) {
    console.warn('OCR 运行异常:', e);
    toastError('OCR 失败：' + ocrErrText(e));
    return null;
  } finally {
    if (statusToast) statusToast.remove();
  }
}

/** 打开 PDF 选页框（只选页、不保存）；确认后 resolve({ pdf, pageNums, scale }) */
export async function pickPdfPagesForOCR(file) {
  if (!file) return null;
  try {
    // 冷启动时 pdf.js 可能仍在后台异步加载：等它就绪，不能看一眼 window 就判失败
    if (!(await ensurePdfJsAsync())) { toastError('PDF 引擎加载失败，请检查网络'); return null; }
    const buf = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    return await new Promise((resolve) => showOcrPagePicker(pdf, resolve));
  } catch (e) {
    console.error('PDF 解析失败:', e);
    toastError('PDF 解析失败');
    return null;
  }
}

function showOcrPagePicker(pdf, resolve) {
  const selected = new Set();
  const picker = buildQualityPicker({ collapsed: true, title: '页面清晰度' });
  const qualityBox = picker.box;

  const countLabel = el('span', { style: { fontSize: '13px', color: 'var(--text-2)' }, text: '已选 0 页' });
  const listBox = el('div', {
    style: { maxHeight: '46vh', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: '8px' }
  });
  const syncCount = () => { countLabel.textContent = `已选 ${selected.size} 页`; };

  const buildRow = (n, thumbUrl) => {
    const checkbox = el('input', { type: 'checkbox', style: { width: '18px', height: '18px', cursor: 'pointer' } });
    const row = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', borderBottom: '1px solid var(--border)', cursor: 'pointer' }
    });
    const thumb = el('div', {
      style: { width: '44px', height: '58px', border: '1px solid var(--border)', borderRadius: '4px', flexShrink: '0', backgroundSize: 'cover', backgroundPosition: 'center' }
    });
    if (thumbUrl) thumb.style.backgroundImage = `url(${thumbUrl})`;

    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(n); else selected.delete(n);
      row.style.background = checkbox.checked ? 'var(--primary-light, #e8f0fe)' : '';
      syncCount();
    });
    row.addEventListener('click', (e) => {
      if (e.target === checkbox) return;
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event('change'));
    });
    row.append(checkbox, thumb, el('div', { style: { flex: '1', fontSize: '14px' }, text: `第 ${n} 页` }));
    return row;
  };

  const mask = el('div', { class: 'confirm-mask' }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '560px', maxHeight: '90vh', overflow: 'auto' } }, [
      el('h3', { text: `选择要识别文字的页面（共 ${pdf.numPages} 页）` }),
      qualityBox,
      el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', margin: '8px 0' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选',
          onClick: () => {
            for (let i = 1; i <= pdf.numPages; i++) selected.add(i);
            listBox.querySelectorAll('input[type=checkbox]').forEach(c => {
              c.checked = true;
              const r = c.closest('div');
              if (r) r.style.background = 'var(--primary-light, #e8f0fe)';
            });
            syncCount();
          },
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '全不选',
          onClick: () => {
            selected.clear();
            listBox.querySelectorAll('input[type=checkbox]').forEach(c => {
              c.checked = false;
              const r = c.closest('div');
              if (r) r.style.background = '';
            });
            syncCount();
          },
        }),
        countLabel,
      ]),
      listBox,
      el('div', { class: 'confirm-actions', style: { marginTop: '12px' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); resolve(null); } }),
        el('button', {
          class: 'btn btn-primary', text: '识别选中页',
          onClick: () => {
            if (selected.size === 0) { alert('请至少选择一页'); return; }
            const pageNums = [...selected].sort((a, b) => a - b);
            const level = picker.getLevel();
            const picked = picker.getScale();
            const dpr = window.devicePixelRatio || 1;
            const scale = level === 'auto'
              ? Math.min(3, Math.max(2, dpr * 1.5))
              : picked;
            mask.remove();
            resolve({ pdf, pageNums, scale });
          },
        }),
      ]),
    ]),
  ]);
  document.body.appendChild(mask);

  // 先铺好全部行，缩略图懒加载，最多同时画 4 张
  const max = Math.min(pdf.numPages, 200);
  const pending = [];
  for (let i = 1; i <= max; i++) {
    const row = buildRow(i, null);
    listBox.appendChild(row);
    pending.push({ n: i, row, started: false });
  }
  if (pdf.numPages > max) {
    listBox.appendChild(el('div', {
      style: { padding: '10px', fontSize: '12px', color: 'var(--text-2)', textAlign: 'center' },
      text: `仅显示前 ${max} 页预览，可用「全选」识别全部 ${pdf.numPages} 页`
    }));
  }

  let running = 0;
  const MAX_RUNNING = 4;
  const paintThumb = async (item) => {
    if (item.started || running >= MAX_RUNNING || !item.row.isConnected) return;
    item.started = true; running++;
    try {
      const page = await pdf.getPage(item.n);
      const vp = page.getViewport({ scale: 0.3 });
      const cv = document.createElement('canvas');
      cv.width = vp.width; cv.height = vp.height;
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      if (!item.row.isConnected) return;
      const thumb = item.row.children[1];
      if (thumb) thumb.style.backgroundImage = `url(${cv.toDataURL('image/jpeg', 0.6)})`;
    } catch (e) { /* 单页缩略图失败不影响选页 */ }
    finally {
      running--;
      const next = pending.find(p => !p.started && p.row.isConnected);
      if (next) paintThumb(next);
    }
  };

  const thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const item = pending.find(p => p.row === entry.target);
      if (item) { paintThumb(item); thumbObserver.unobserve(entry.target); }
    }
  }, { root: listBox, rootMargin: '200px' });
  pending.forEach(p => thumbObserver.observe(p.row));
}
