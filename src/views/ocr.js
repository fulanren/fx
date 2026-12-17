import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { getImageCached, dbGet, dbPut } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { ocrRecognize, ocrErrText, vendorUrl } from '../utils/deps.js';
import { filterOcrResult } from '../utils/ocrFilter.js';

export async function runOCR(imageId) {
  let statusToast = null;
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

    // 常驻进度提示：平板首次识别要下载内核/语言包 + 算几十秒，2.5 秒就消失的 toast 会让人以为卡死
    statusToast = toastSuccess('正在准备识别文字…（首次需加载引擎，请稍候）', { duration: 0 });
    const ocrLogger = (m) => {
      if (!statusToast || !m) return;
      const st = String(m.status || '');
      const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : null;
      let label = '';
      if (/recognizing/i.test(st)) label = pct !== null ? `正在识别文字… ${pct}%` : '正在识别文字…';
      else if (/traineddata|language/i.test(st)) label = pct !== null ? `正在加载语言包… ${pct}%（首次较慢）` : '正在加载语言包…（首次较慢）';
      else if (/core|initializ|loading/i.test(st)) label = pct !== null ? `正在准备识别引擎… ${pct}%` : '正在准备识别引擎…';
      if (label) statusToast.update(label);
    };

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

    // 纯图形（色块/照片）会被 Tesseract 硬“认”出随机乱码：ocrRecognize 已统一按置信度+字符构成过滤
    const qual = data.__ocrQuality || filterOcrResult(data, text);
    if (!qual.ok) {
      if (qual.lowQuality) {
        console.warn('[OCR] 识别结果疑似乱码或全是噪声，已丢弃：', qual.reason);
        toastError('识别到疑似乱码，已跳过');
        return { id: imageId, text: '', lowQuality: true };
      }
      toastError('未识别到文字，图片可能是纯图形');
      return { id: imageId, text: '' };
    }

    const clean = (qual.text || text).trim();
    if (!clean) {
      toastError('未识别到文字，图片可能是纯图形');
      return { id: imageId, text: '' };
    }

    await dbPut('ocr_cache', {
      id: imageId, text: clean, lang: 'chi_sim+eng',
      createdAt: new Date().toISOString(),
    });
    return { id: imageId, text: clean };
  } catch (e) {
    console.warn('OCR 运行异常:', e);
    toastError('OCR 失败：' + ocrErrText(e));
    return null;
  } finally {
    if (statusToast) statusToast.remove();
  }
}

// 多源加载 tesseract 主脚本：等脚本真正加载出 window.Tesseract 才 resolve（避免冷启动误报未加载）
const OCR_MAIN_URLS = [
  vendorUrl('ocr-assets/tesseract/tesseract.min.js'),   // 同源自托管，移动网络下最稳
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