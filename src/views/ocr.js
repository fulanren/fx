import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { getImageCached, dbGet, dbPut } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { ocrRecognize, ocrErrText } from '../utils/deps.js';

export async function runOCR(imageId) {
  try {
    const img = await getImageCached(imageId);
    if (!img) { toastError('图片不存在'); return null; }

    const cached = await dbGet('ocr_cache', imageId);
    if (cached && cached.text && cached.text.trim()) return cached;

    if (!window.Tesseract) {
      await loadScript();
    }
    if (!window.Tesseract) { toastError('OCR 引擎加载失败，请检查网络'); return null; }

    const blob = img.originalBlob || img.annotatedBlob;
    if (!blob) { toastError('原图不存在'); return null; }

    toastSuccess('识别中，请稍候…（首次需下载语言包）');

    //通过 Canvas 强制转换成最纯净的 Base64
    const base64Image = await new Promise((resolve) => {
      const imgObj = new Image();
      const url = URL.createObjectURL(blob);
      imgObj.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = imgObj.width;
        canvas.height = imgObj.height;
        const ctx = canvas.getContext('2d');
        // 填白底，防止透明 PNG 被识别成全黑
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(imgObj, 0, 0);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.95));
      };
      imgObj.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null); // 如果连 Image 都加载不出，直接返回 null
      };
      imgObj.src = url;
    });

    if (!base64Image) { toastError('图片解码失败'); return null; }

    //屏蔽底层噪音
    const originalWarn = console.warn;
    console.warn = function (...args) {
      if (args[0] && typeof args[0] === 'string' && (args[0].includes('Parameter not found') || args[0].includes('Warning'))) return;
      originalWarn.apply(console, args);
    };

    let text = '';
    let data = {};

    try {
      // 走统一入口：内部固定了 worker / core / 语言包的国内可达镜像，
      // 直接 createWorker() 会用 jsdelivr 默认地址，国内多半 load 不起来。
      const result = await ocrRecognize(base64Image, 'chi_sim+eng');
      data = (result && result.data) || {};
      text = (data.text || '').trim();
    } catch (err) {
      console.error('OCR 运行错误:', err);
      toastError('OCR 失败：' + ocrErrText(err));
      return null;
    } finally {
      console.warn = originalWarn;
    }

    if (!text) {
      toastError('未识别到文字，图片可能是纯图形');
      return { id: imageId, text: '' };
    }

    // 纯图形（色块/照片）也会被 Tesseract 硬“认”出随机乱码，这里按置信度+字符构成过滤掉，避免把乱码插进正文
    const qual = evaluateOcrQuality(data, text);
    if (!qual.ok) {
      console.warn('[OCR] 识别结果疑似乱码，已丢弃：', qual, text.slice(0, 80));
      return { id: imageId, text: '', lowQuality: true };
    }

    await dbPut('ocr_cache', {
      id: imageId, text, lang: 'chi_sim+eng',
      createdAt: new Date().toISOString(),
    });
    return { id: imageId, text };
  } catch (e) {
    console.warn('OCR 运行异常:', e);
    toastError('OCR 失败：' + ocrErrText(e));
    return null;
  }
}

/** 判断 OCR 结果是否可信，过滤纯图形/噪点被硬识别出的乱码 */
function evaluateOcrQuality(data, text) {
  const t = (text || '').trim();
  if (t.length < 2) return { ok: false, reason: 'too-short' };

  const confs = [];
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(n => walk(n, depth + 1)); return; }
    if (typeof node.confidence === 'number' && typeof node.text === 'string' && node.text.trim()) {
      confs.push(node.confidence);
    }
    ['blocks', 'paragraphs', 'lines', 'words', 'symbols'].forEach(k => { if (node[k]) walk(node[k], depth + 1); });
  };
  let conf = (typeof data.confidence === 'number' && isFinite(data.confidence)) ? data.confidence : null;
  if (conf === null) {
    walk(data.words, 0); walk(data.lines, 0); walk(data.blocks, 0);
    if (confs.length) conf = confs.reduce((a, b) => a + b, 0) / confs.length;
  }

  // 有效字符占比（CJK/字母/数字/中英文标点）；控制符、替换符、生僻符号记为噪声
  const compact = t.replace(/\s+/g, '');
  const good = (compact.match(/[\u4e00-\u9fffA-Za-z0-9\u3000-\u303f\uff00-\uffef.,!?;:'"()\[\]{}\-—…·、。，！？；：“”‘’（）《》]/g) || []).length;
  const ratio = compact.length ? good / compact.length : 0;

  if (ratio < 0.6) return { ok: false, reason: 'symbols', conf, ratio };
  if (conf !== null && conf < 40) return { ok: false, reason: 'low-confidence', conf, ratio };
  return { ok: true, conf, ratio };
}

// 多源加载 tesseract 主脚本：等脚本真正加载出 window.Tesseract 才 resolve（避免冷启动误报未加载）
const OCR_MAIN_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js',
  'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
];
let __ocrMainPromise = null;
function loadScript() {
  if (window.Tesseract) return Promise.resolve();
  if (__ocrMainPromise) return __ocrMainPromise;
  __ocrMainPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (window.Tesseract) { resolve(); return; }
      if (idx >= OCR_MAIN_URLS.length) { reject(new Error('OCR 引擎脚本加载失败')); return; }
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
      s.src = OCR_MAIN_URLS[idx++];
      s.async = true;
      s.onload = () => finish(true);
      s.onerror = () => finish(false);
      document.head.appendChild(s);
    };
    tryNext();
  }).catch((e) => { __ocrMainPromise = null; throw e; });
  return __ocrMainPromise;
}

export function renderOcrResult(imageId, text, pointId) {
  return new Promise(resolve => {
    if (!text || !text.trim()) {
      toastError('没有可插入的文字');
      resolve(false);
      return;
    }
    const textarea = el('textarea', {
      value: text,
      class: 'ocr-textarea',
    });
    const mask = el('div', { class: 'confirm-mask' }, [
      el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '560px' } }, [
        el('h3', { text: '识别结果' }),
        el('p', { text: '可编辑后插入', style: { fontSize: '13px', color: 'var(--text-2)' } }),
        textarea,
        el('div', { class: 'confirm-actions', style: { marginTop: '16px', flexWrap: 'wrap' } }, [
          el('button', { class: 'btn btn-ghost', text: '关闭', onClick: () => { mask.remove(); resolve(false); } }),
          el('button', {
            class: 'btn btn-ghost', text: '插入到解释', onClick: () => {
              const point = store.getPoint(pointId);
              if (point) {
                store.updatePoint(pointId, { explanation: (point.explanation || '') + '\n\n' + textarea.value });
                toastSuccess('已插入解释');
              }
              mask.remove(); resolve(true);
            }
          }),
          el('button', {
            class: 'btn btn-primary', text: '插入到内容', onClick: () => {
              const point = store.getPoint(pointId);
              if (point) {
                store.updatePoint(pointId, { content: (point.content || '') + '\n' + textarea.value });
                toastSuccess('已插入内容');
              }
              mask.remove(); resolve(true);
            }
          }),
        ]),
      ]),
    ]);
    document.body.appendChild(mask);
  });
}