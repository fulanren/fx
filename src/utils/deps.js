import { filterOcrResult } from './ocrFilter.js';

// src/utils/deps.js
// ============ 依赖守卫：联网模式，第三方库走 CDN(cdnjs/unpkg) ============
// 设计原则：
//  1) 所有第三方库走 CDN 在线加载（不再依赖本地 ./vendor/）；
//  2) 库缺失时给出明确中文提示（而不是静默空白页）；
//  3) 路径基于 document.baseURI 解析，子目录部署（如 http://host/fx/）同样有效。

/** 把 vendor 相对路径解析成绝对 URL（与调用文件所在层级无关） */
export function vendorUrl(rel) {
  const base = document.baseURI || location.href;
  return new URL(rel.replace(/^\/+/, ''), base).href;
}

const PDF_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const PDF_MAIN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';

let __pdfLoadPromise = null;   // 幂等：并发调用只加载一次

/** 内部：动态补载本地 pdf.min.js（index.html 那行 script 没生效时的兜底） */
function loadPdfMain() {
  if (__pdfLoadPromise) return __pdfLoadPromise;
  __pdfLoadPromise = new Promise((resolve) => {
    if (window.pdfjsLib) return resolve(true);
    const s = document.createElement('script');
    s.src = PDF_MAIN;
    s.async = false;
    s.onload = () => resolve(!!window.pdfjsLib);
    s.onerror = () => resolve(false);
    (document.head || document.documentElement).appendChild(s);
  });
  return __pdfLoadPromise;
}

/**
 * 同步守卫：pdf.js 已加载时把 worker 指向本地 vendor，返回是否可用。
 * 所有 getDocument 之前调它；返回 false 时调用方必须中止并提示（不要继续渲染）。
 */
export function ensurePdfJs() {
  if (!window.pdfjsLib) return false;
  try {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  } catch (e) {
    return false;
  }
  return true;
}

/**
 * 异步守卫：库没加载就先动态补载，再设 worker。
 * 只在 index.html 里的 <script src="./vendor/pdfjs/pdf.min.js"> 缺失/被拦时才真需要；
 * 用它就必须 await，调用侧写法见 2.4。
 */
export async function ensurePdfJsAsync() {
  if (!window.pdfjsLib) {
    const ok = await loadPdfMain();
    if (!ok) return false;
  }
  return ensurePdfJs();
}

/**
 * 需要 pdf.js 的场景统一入口：不可用时抛中文错误（被上层 catch 显示成提示）
 */
export function requirePdfJs() {
  if (!ensurePdfJs()) {
    throw new Error('PDF 引擎未加载：请检查网络，pdf.js 需从 CDN(cdnjs) 加载');
  }
  return window.pdfjsLib;
}

/** 其它库守卫：window 全局名 + 中文名 + 期望路径 */
const LIBS = {
  pdfjsLib: ['PDF 引擎', 'CDN'],
  PDFLib: ['PDF 编辑引擎', 'CDN'],
  JSZip: ['打包组件', '自托管/CDN'],
  Tesseract: ['OCR 识别引擎', 'CDN'],
  mammoth: ['Word 解析器', 'CDN'],
  html2canvas: ['截图组件', 'CDN'],
  html2pdf: ['PDF 导出组件', 'CDN'],
  htmlDocx: ['Word 导出组件', 'CDN'],
  katex: ['公式渲染', 'CDN'],
};

/** 返回 {ok, name, cn, path}；ok=false 时调用方应 toast 出 hint */
export function checkLib(winName) {
  const meta = LIBS[winName] || [winName, 'CDN'];
  const ok = !!window[winName];
  return {
    ok, cn: meta[0], path: meta[1],
    hint: ok ? '' : `${meta[0]}未加载（请检查网络，库需从 CDN 加载）`
  };
}

/** 断网 / 依赖缺失的统一提示文案 */
export function missingLibMsg(winName) {
  return checkLib(winName).hint || '依赖缺失';
}

// ============ JSZip 按需补载（导入备份 / ZIP 导出 / xlsx 解析共用） ============
// index.html 里 JSZip 走「首屏让路 + 空闲后加载」，用户一进设置就点「导入备份」时可能还没下完；
// 且以前只挂 cdnjs，弱网或被墙时 window.JSZip 一直是空的。
// 自托管一份在 ocr-assets/jszip/（同源、可进 SW 离线缓存），调用侧统一 await ensureJsZipAsync()：
// 已加载直接返回，未加载立即按「本地 → npmmirror → cdnjs → jsdelivr」补载，幂等不重复注入。
const JSZIP_URLS = [
  vendorUrl('ocr-assets/jszip/jszip.min.js'),
  'https://registry.npmmirror.com/jszip/3.10.1/files/dist/jszip.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
];
let __jszipLoadPromise = null;

function loadScriptForJsZip(src, timeout = 8000) {
  return new Promise((resolve) => {
    if (window.JSZip) return resolve(true);
    const s = document.createElement('script');
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!ok && s.parentNode) s.parentNode.removeChild(s);
      resolve(!!ok && !!window.JSZip);
    };
    const timer = setTimeout(() => finish(false), timeout);
    s.src = src;
    s.async = true;
    s.onload = () => finish(true);
    s.onerror = () => finish(false);
    (document.head || document.documentElement).appendChild(s);
  });
}

/** 返回 window.JSZip；全部源都失败时返回 null（调用方给中文提示） */
export function ensureJsZipAsync() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!__jszipLoadPromise) {
    __jszipLoadPromise = (async () => {
      for (const url of JSZIP_URLS) {
        try {
          if (await loadScriptForJsZip(url)) return window.JSZip;
        } catch (_) { }
      }
      return null;
    })().finally(() => { __jszipLoadPromise = null; });
  }
  return __jszipLoadPromise;
}

// ============ OCR 离线包装 ============
// tesseract.js v5 的默认路径全部指向 cdn.jsdelivr.net（worker 脚本、core wasm、语言包）。
// 国内直连 cdn.jsdelivr.net 经常整段不通：worker 里的 importScripts 失败 →
// worker.onerror → tesseract 内部 reject(event.message)，抛出来是个字符串，
// 于是 err.message 是 undefined，UI 只能显示「识别引擎报错: undefined」。
// 这里把三条路径都固定到实测国内可直连的源：
//   worker → cdnjs（和主库同一个 CDN，页面既然能加载 tesseract，这个就一定通）
//   core   → npmmirror（tesseract.js-core 5.1.1，约 3.9MB）
//   lang   → jsdelivr 的 gcore 节点（4.0.0_best_int，中文 1.7MB / 英文 2.9MB）
// 第二个源是 jsdelivr 的 testingcf 节点，仅当 worker 级失败时换源重试一次。
// 首选「同源自托管」：整站既然能从当前域名打开，说明这个源一定可达；
// 手机/平板不再受 jsdelivr、cdnjs 等在移动网络下被墙/超时的影响。
// core 目录同时放了 tesseract-core-simd-lstm.wasm.js 和 tesseract-core-lstm.wasm.js：
// tesseract 会按设备是否支持 WASM SIMD 自动挑一个，老设备不支持 SIMD 时也有本地内核可用。
// 只有自托管资源缺失时，才依次回落到下面的公共镜像。
// 同源源放两次：本地半途网络抖动（比如下到一半连接断了）时先重试一次同源，
// 而不是立刻切到在国内多半不通的公共 CDN 空等超时。
const OCR_LOCAL_SOURCE = {
  workerPath: vendorUrl('ocr-assets/tesseract/worker.min.js'),
  corePath: vendorUrl('ocr-assets/tesseract/core'),
  langPath: vendorUrl('ocr-assets/tesseract/lang'),
};
const OCR_SOURCES = [
  OCR_LOCAL_SOURCE,
  OCR_LOCAL_SOURCE,
  {
    workerPath: 'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/worker.min.js',
    corePath: 'https://registry.npmmirror.com/tesseract.js-core/5.1.1/files',
    langPath: 'https://gcore.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int',
  },
  {
    workerPath: 'https://testingcf.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    corePath: 'https://testingcf.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    langPath: 'https://testingcf.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int',
  },
];

// 平板/手机弱网下 worker 初始化或识别可能无限等待（fetch 挂起不会报错），必须加兜底超时，
// 否则「识别中」提示一直挂着，整条 OCR 队列也会被卡死，后续再点也没反应。
// 建 worker 的超时按「无进展」计：有进度（下载内核/语言包）就重新计时，避免慢网下 4.7MB 语言包还没下完就被误判超时。
const OCR_WORKER_INIT_TIMEOUT = 30000;
const OCR_RECOGNIZE_TIMEOUT = 90000;
const OCR_ONESHOT_TIMEOUT = 120000;

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** 空闲超时：每次 touch() 重新计时，超过 ms 没有任何进展才 reject */
function withIdleTimeout(promise, ms, message) {
  let timer = null;
  let settled = false;
  let rejectTimeout = null;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  const touch = () => {
    if (settled) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { if (!settled) rejectTimeout(new Error(message)); }, ms);
  };
  touch();
  return {
    touch,
    promise: Promise.race([promise, timeoutPromise]).finally(() => {
      settled = true;
      if (timer) clearTimeout(timer);
    }),
  };
}

/** tesseract 的 worker 报错 reject 的是一个字符串（event.message），必须兼容成可读文本 */
export function ocrErrText(e) {
  if (e === null || e === undefined) return '识别引擎没有返回错误信息，通常是 worker 脚本没加载成功（CDN 不通）';
  if (typeof e === 'string') return e;
  if (e.message) return e.message;
  try { return JSON.stringify(e); } catch (_) { return String(e); }
}

// ============ OCR 复用 worker（提速关键） ============
// 旧做法每次识别都走 Tesseract.recognize()：它内部每次 createWorker + terminate，
// 于是每张图/每一页 PDF 都要重新初始化一次 worker（加载 core wasm + 语言包，最慢的环节），
// 多页 PDF 尤其明显。这里改成一个常驻 worker 按语言缓存复用，所有识别任务排队串行执行
// （tesseract 单个 worker 不支持并发识别）；空闲 2 分钟自动 terminate 释放内存。
const __ocrWorkers = new Map();     // langs -> worker
const __ocrWorkerPending = new Map(); // langs -> 正在创建的 worker promise（避免预热与识别并发各建一个）
let __ocrQueue = Promise.resolve();
let __ocrActiveLogger = null;
let __ocrBusy = 0;
let __ocrIdleTimer = null;

async function createOcrWorker(langs) {
  if (!window.Tesseract || typeof window.Tesseract.createWorker !== 'function') {
    throw new Error('OCR 识别引擎未加载（请检查网络，库需从 CDN 加载）');
  }
  let last = null;
  for (let i = 0; i < OCR_SOURCES.length; i++) {
    const src = OCR_SOURCES[i];
    let rawPromise = null;
    let gotWorker = null;
    try {
      let touchInit = () => { };
      rawPromise = window.Tesseract.createWorker(langs, 1, {
        ...src,
        // 用代理 logger，让排队中的每个任务都能拿到自己的进度回调
        logger: (m) => {
          try { touchInit(); } catch (_) { }
          try { if (__ocrActiveLogger) __ocrActiveLogger(m); } catch (_) { }
        },
        // 必须传 errorHandler：tesseract.js v5 在 worker reject 时若无 errorHandler 会直接 throw，
        // 变成未捕获异常（页面顶部弹「页面发生了一点小错误」），且会打断我们自己的错误处理流程
        errorHandler: (e) => { try { console.warn('[OCR] worker 报错：', ocrErrText(e)); } catch (_) { } },
      });
      const timedInit = withIdleTimeout(rawPromise, OCR_WORKER_INIT_TIMEOUT, `创建 OCR 引擎超时（${Math.round(OCR_WORKER_INIT_TIMEOUT / 1000)} 秒无进展）`);
      touchInit = timedInit.touch;
      const worker = await timedInit.promise;
      gotWorker = worker;
      try {
        // 图片是我们自己 canvas 转出来的，没有 DPI 信息；显式给 300 DPI 避免 Tesseract 乱估分辨率影响准确率
        await worker.setParameters({
          user_defined_dpi: '300',
          preserve_interword_spaces: '1',   // 保留词间空格，排版/表格文字更像原文
        });
      } catch (_) { }
      return worker;
    } catch (e) {
      last = e;
      // 超时后原始创建流程可能稍后才完成：拿到 worker 立即销毁，避免泄漏一个后台 worker
      if (rawPromise && !gotWorker) {
        rawPromise.then(w => { if (w && w !== gotWorker) { try { w.terminate(); } catch (_) { } } }).catch(() => { });
      }
      const text = ocrErrText(e);
      console.warn(`[OCR] 建 worker 源 ${i + 1} 失败：${text}`);
      // 只有 worker / 脚本 / 网络级失败值得换源；参数级失败换源没用
      const retryable = typeof e === 'string' || /worker|import|script|network|fetch|load|traineddata|timeout|超时/i.test(text);
      if (!retryable) break;
    }
  }
  throw new Error(ocrErrText(last));
}

async function getOcrWorker(langs) {
  if (__ocrWorkers.has(langs)) return __ocrWorkers.get(langs);
  if (__ocrWorkerPending.has(langs)) return __ocrWorkerPending.get(langs);
  const p = createOcrWorker(langs)
    .then((w) => { __ocrWorkers.set(langs, w); return w; })
    .finally(() => { __ocrWorkerPending.delete(langs); });
  __ocrWorkerPending.set(langs, p);
  return p;
}

function scheduleOcrIdleCleanup() {
  if (__ocrIdleTimer) clearTimeout(__ocrIdleTimer);
  __ocrIdleTimer = setTimeout(async () => {
    if (__ocrBusy > 0) { scheduleOcrIdleCleanup(); return; }
    const workers = [...__ocrWorkers.values()];
    __ocrWorkers.clear();
    for (const w of workers) { try { await w.terminate(); } catch (_) { } }
  }, 120000);
}

/** 预热 OCR worker：在打开选图/选页对话框时调用，把「建 worker」和用户挑文件的时间重叠 */
export async function prewarmOcrWorker(langs = 'chi_sim+eng') {
  const c = checkLib('Tesseract');
  if (!c.ok) throw new Error(c.hint);
  try {
    await getOcrWorker(langs);
    scheduleOcrIdleCleanup();
    return true;
  } catch (e) {
    console.warn('[OCR] 预热失败：', ocrErrText(e));
    return false;
  }
}

// 只取 text + blocks（词级置信度/坐标用于乱码过滤），关掉用不到的 hocr/tsv 减少传输
const OCR_OUTPUT = { text: true, blocks: true, hocr: false, tsv: false };

/** 统一清洗 OCR 结果：把 data.text 替换为过滤掉乱码后的文字，原始过滤详情挂在 data.__ocrQuality */
function cleanOcrResult(result) {
  try {
    const data = result && result.data;
    if (data && typeof data.text === 'string') {
      const f = filterOcrResult(data, data.text);
      data.__ocrQuality = f;
      data.text = f.ok ? f.text : '';
    }
  } catch (e) { /* 过滤异常不影响原结果 */ }
  return result;
}

async function recognizeOnSharedWorker(input, langs, logger) {
  const run = async () => {
    __ocrBusy++;
    if (__ocrIdleTimer) { clearTimeout(__ocrIdleTimer); __ocrIdleTimer = null; }
    __ocrActiveLogger = logger || null;
    try {
      const worker = await getOcrWorker(langs);
      try {
        const r = await withTimeout(worker.recognize(input, {}, OCR_OUTPUT), OCR_RECOGNIZE_TIMEOUT, `识别文字超时（${Math.round(OCR_RECOGNIZE_TIMEOUT / 1000)} 秒）`);
        return cleanOcrResult(r);
      } catch (e) {
        // 常驻 worker 可能已异常崩溃或卡死：销毁重建后重试一次
        console.warn('[OCR] worker 识别失败，重建 worker 重试：', ocrErrText(e));
        if (__ocrWorkers.get(langs) === worker) __ocrWorkers.delete(langs);
        try { await worker.terminate(); } catch (_) { }
        const fresh = await getOcrWorker(langs);
        try {
          const r2 = await withTimeout(fresh.recognize(input, {}, OCR_OUTPUT), OCR_RECOGNIZE_TIMEOUT, `识别文字超时（${Math.round(OCR_RECOGNIZE_TIMEOUT / 1000)} 秒）`);
          return cleanOcrResult(r2);
        } catch (e2) {
          if (__ocrWorkers.get(langs) === fresh) __ocrWorkers.delete(langs);
          try { await fresh.terminate(); } catch (_) { }
          throw e2;
        }
      }
    } finally {
      __ocrActiveLogger = null;
      __ocrBusy--;
      if (__ocrBusy === 0) scheduleOcrIdleCleanup();
    }
  };
  const p = __ocrQueue.then(run, run);
  __ocrQueue = p.then(() => { }, () => { });
  return p;
}

export async function ocrRecognize(input, langs = 'chi_sim+eng', extraOptions = {}) {
  const c = checkLib('Tesseract');
  if (!c.ok) throw new Error(c.hint);
  const logger = extraOptions && typeof extraOptions.logger === 'function' ? extraOptions.logger : null;

  if (typeof window.Tesseract.createWorker === 'function') {
    try {
      return await recognizeOnSharedWorker(input, langs, logger);
    } catch (e) {
      // 共享 worker 彻底失败时，兜底走一次性 recognize（内部会按源重试）
      console.warn('[OCR] 共享 worker 失败，改用一次性识别兜底：', ocrErrText(e));
    }
  }

  let last = null;
  for (let i = 0; i < OCR_SOURCES.length; i++) {
    const src = OCR_SOURCES[i];
    try {
      const r = await withTimeout(window.Tesseract.recognize(input, langs, {
        ...src,
        errorHandler: (e) => { try { console.warn('[OCR] worker 报错：', ocrErrText(e)); } catch (_) { } },
        ...extraOptions,             // logger 等原参数照旧透传（同名 key 以调用方为准）
      }), OCR_ONESHOT_TIMEOUT, `识别文字超时（${Math.round(OCR_ONESHOT_TIMEOUT / 1000)} 秒）`);
      return cleanOcrResult(r);
    } catch (e) {
      last = e;
      const text = ocrErrText(e);
      // 只有 worker / 脚本 / 网络级失败值得换源；图片解码失败换源也没用
      const retryable = typeof e === 'string' || /worker|import|script|network|fetch|load|traineddata|timeout|超时/i.test(text);
      console.warn(`[OCR] 源 ${i + 1} 失败：${text}`);
      if (!retryable) break;
    }
  }
  throw new Error(ocrErrText(last));
}