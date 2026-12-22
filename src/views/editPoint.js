import { el, clear, debounce } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { saveDraft, loadDraft, clearDraft, hasChanges } from '../autosave.js';
import { confirmBox } from '../ui/confirm.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { fmtDate } from '../utils/date.js';
import { attachSpeechButton } from '../ui/speech.js';
import { isMobile } from '../utils/platform.js';
import { audioRecorderModal, getAudiosForPoint, renderAudioList } from './audio.js';
import { renderImageList } from './imageList.js';
import { dbPut, dbAll, getImageCached } from '../db.js';
import { uuid } from '../utils/id.js';
import { buildTextToolbar } from './textToolbar.js';
import { createLinkBtn } from './linkBtn.js';
import { renderFAB } from '../main.js';
import { imgObjectUrl, hydrateExplainImgs, explainToSelfContained } from '../utils/richimg.js';
import { enableImageWidgets, cleanStaleEditingState } from '../utils/imgWidget.js';
import { hasObjectHtml, insertObjectHtml, hydrateObjectImages } from '../utils/objectClipboard.js';
import { formatTextLinks, getWrapLines, roundRect, openFolderSelectModal } from './editPointHelpers.js';
import { openFileSourceChooser } from './favFolderPicker.js';
// 粘贴净化五档（与 textToolbar.js、批量解析共用同一份实现）
import { cleanPastedText, cleanPastedHtml } from '../utils/pasteClean.js';
// Excel 表格粘贴：把 Excel/WPS 复制的单元格转成可编辑表格对象（table.kg-ocr-table）
import { detectExcelTable } from '../utils/excelPaste.js';
// 图片/PDF 识别模式（纯文本 / 表格 / 流程图）与表格回填
import { buildOcrModePicker, readOcrMode } from '../utils/ocrMode.js';
import { restoreRichHtml } from '../utils/ocrTable.js';

/** 动态加载 OCR-only 模块：失败时延迟重试一次（避免单次网络抖动 / 缓存缺条目直接报错） */
async function loadOcrOnlyModule() {
  try {
    return await import('./ocrOnly.js');
  } catch (e) {
    await new Promise(r => setTimeout(r, 400));
    return import('./ocrOnly.js?retry=' + Date.now());
  }
}

// 读取工具栏 📥 记住的净化偏好（与 textToolbar.js 的 PASTE_PREF_KEY 一致）
function readPasteCleanMode() {
  try {
    const pref = JSON.parse(localStorage.getItem('kg_paste_pref') || 'null');
    return (pref && typeof pref.cleanMode === 'string') ? pref.cleanMode : 'all';   // 默认彻底净化
  } catch (_) { return 'all'; }
}

// 应用内复制的表格 / 关系图 / 图片：原样还原对象，不受五档净化影响
async function tryPasteObject(cd, input) {
  const html = cd.getData('text/html') || '';
  if (!hasObjectHtml(html)) return false;
  await insertObjectHtml(input, html, null, { silent: true });
  hydrateObjectImages(input);
  toastSuccess('已粘贴对象（表格 / 关系图 / 图片）');
  return true;
}

// Excel/WPS 表格粘贴：命中则插入可编辑表格对象并返回 true；否则保持原净化逻辑。
// 两个富文本框（正文、解释）共用，避免两处各写一遍走偏。
function tryPasteExcelTable(cd) {
  try {
    const html = cd.getData('text/html') || '';
    const text = cd.getData('text/plain') || '';
    const det = detectExcelTable(html, text);
    if (det.kind !== 'excel') return false;
    document.execCommand('insertHTML', false, det.tableHtml);
    toastSuccess('已粘贴为可编辑表格（' + det.grid.length + ' 行）');
    return true;
  } catch (_) { return false; }
}

// 高亮逻辑置于 renderEditPoint 闭包内，以便访问渲染期状态

export function renderEditPoint({ params, query }) {
  let savedRange = null;
  let isPanelOpen = false;
  if (window.__editPointAbort) {
    window.__editPointAbort.abort();
  }
  window.__editPointAbort = new AbortController();
  const docSignal = window.__editPointAbort.signal;
  //清理上一次编辑页挂到 body 的面板，防止叠面板
  document.querySelectorAll('.edit-point-panel').forEach(p => p.remove());
  // 每次进入编辑页复位全局标志位，确保定位与选中逻辑可重复执行
  window.__hasScrolledToSearch = false;
  // 进入编辑页：把画板残留的组件“隐藏”而非删除（节点由 index.html 静态提供，删了不可恢复）
  ['btn-done', 'pdf-nav-prev', 'pdf-nav-next', 'pdf-nav-label'].forEach(id => {
    const n = document.getElementById(id);
    if (n) { n.dataset.hiddenByEditPoint = '1'; n.style.display = 'none'; }
  });

  let isNew = params.id === 'new';  // 保存后同步为编辑态，避免重复新建卡片
  const incomingImageId = query.imageId;
  // 新建卡片时先暂存图片页 ID，保存创建卡片时再写入 imageIds（无需先保存再导入图片）
  const pendingNewImageIds = [];

  const original = isNew
    ? { content: '', explanation: '', difficulty: 5, isErrorProne: false, reviewCount: 0, nextReviewAt: '' }
    : store.getPoint(params.id);

  if (!original) { navigate('#/'); return; }
  // 同时兼容 taskId 和 chapterId
  let currentTaskId = isNew
    ? (query.taskId || query.chapterId)
    : (original.taskId || original.chapterId);
  // 记录各个模块的折叠状态（默认全收起）
  let isInfoCollapsed = false; // 基本信息还是默认展开，方便打字
  let isImgCollapsed = true;   // 图文附件默认收起
  let isAttCollapsed = true;   // 外部附件默认收起
  let isAudioCollapsed = true; // 录音默认收起
  let isReviewCollapsed = true; // 复习设置也默认收起
  let isUnlocked = isNew;      // 编辑时锁定，新建时解锁
  let showDifficultyBeforeExpand = original?.showDifficultyBeforeExpand || false;
  let isDraftResolved = false; // 是否已经处理过草稿弹窗
  let draftRejected = false;   // 用户在弹窗里点了“放弃”   
  let draftBase = original;    // 草稿基准：保存/恢复/放弃后刷新，pending的保存定时器据此判断是否还要写草稿
  let currentColor = '#EF476F';  // 全局颜色变量     

  const view = document.getElementById('view');
  clear(view);

  document.getElementById('page-title').textContent = isNew ? '新建卡片' : '编辑卡片';
  document.getElementById('btn-back').classList.remove('hidden');

  let entityId = isNew ? 'new' : params.id;  // 保存后同步为真实实体 ID
  let form = {
    content: original.content || '',
    explanation: original.explanation || '',
    difficulty: original.difficulty || 5,
    isErrorProne: !!original.isErrorProne,
    reviewCount: original.reviewCount || 0,
    nextReviewAt: original.nextReviewAt || '',
    manualReviewCount: !!original.manualReviewCount,
    manualNextReviewAt: !!original.manualNextReviewAt,
  };

  // queueSave 下沉到此处，用闭包捕获本作用域的
  //   original / form / entityId / isDraftResolved / draftRejected / setStatus
  const queueSave = debounce(() => {
    // 已处理过草稿弹窗，且无新改动 -> 不操作
    if (isDraftResolved && !hasChanges(draftBase, form)) return; // 用 draftBase 判断

    // 用户点了"放弃/取消"：仅当重新产生改动才解除拒绝、恢复自动保存
    if (draftRejected) {
      if (hasChanges(draftBase, form)) { // 用 draftBase 判断
        draftRejected = false;
        isDraftResolved = false; // 恢复自动保存
      } else {
        return; // 内容没变，继续拒绝保存
      }
    }

    saveDraft('point', entityId, form);
    setStatus('已保存草稿', 'saved');
  }, 300);

  const contentInput = el('div', {
    contenteditable: 'true',
    placeholder: '卡片内容（必填）',
    class: 'rich-text-editor',
    style: {
      width: '100%', minHeight: '100px', padding: '12px', border: '1px solid rgba(0,0,0,.1)',
      borderRadius: '10px', background: 'transparent', outline: 'none', overflowY: 'auto',
      whiteSpace: 'pre-wrap', fontSize: '15px', lineHeight: '1.6', userSelect: 'text',
      pointerEvents: 'auto', WebkitTouchCallout: 'none'
    },
    onInput: (e) => {
      form.content = e.target.innerHTML;
      queueSave();

      // 内容框也加上 800ms 的防抖记录，与解释框保持一致
      if (window.__debouncedHistory) clearTimeout(window.__debouncedHistory);
      window.__debouncedHistory = setTimeout(() => {
        if (typeof window.pushHistoryGlobal === 'function') {
          window.pushHistoryGlobal();
        }
      }, 800);
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter') {
        if (document.querySelector('.confirm-mask')) { e.preventDefault(); return; }
        e.preventDefault();
        document.execCommand('insertLineBreak', false, null);
        form.content = contentInput.innerHTML;
        queueSave();
        // 回车换行时立刻记录
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
      }
    },
    onPaste: async (e) => {
      const cd = (e.originalEvent || e).clipboardData;
      if (!cd) return;
      let html = cd.getData('text/html');
      let text = cd.getData('text/plain') || '';
      // 应用内对象粘贴优先：必须同步 preventDefault，避免异步等待期间浏览器原生插入
      if (hasObjectHtml(html)) {
        e.preventDefault();
        await tryPasteObject(cd, contentInput);
        form.content = contentInput.innerHTML;
        queueSave();
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
        return;
      }
      if (tryPasteExcelTable(cd)) {
        e.preventDefault();
        form.content = contentInput.innerHTML;
        queueSave();
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
        return;
      }
      e.preventDefault();
      // 应用 📥 记住的净化偏好：直接 Ctrl+V 也按面板选择净化（保留换行与 Tab）
      const cleanMode = readPasteCleanMode();
      if (html) html = cleanPastedHtml(html, cleanMode);
      else text = cleanPastedText(text, cleanMode);
      if (html) document.execCommand('insertHTML', false, html);   // 保留高亮/下划线/颜色等样式
      else document.execCommand('insertText', false, text);
      form.content = contentInput.innerHTML;
      queueSave();
      if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
    },
    onBlur: () => { form.content = contentInput.innerHTML; }
  });

  // 内容框历史记录改由 onInput 的 800ms 防抖统一触发，避免每次按键全量写盘导致卡顿

  // 内容框失去焦点时，自动格式化纯文本链接
  contentInput.addEventListener('blur', (e) => {
    if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#global-link-menu, .confirm-mask')) {
      return;
    }
    if (contentInput.innerHTML.includes('[[')) {
      const formatted = formatTextLinks(contentInput.innerHTML);
      if (formatted !== contentInput.innerHTML) {
        contentInput.innerHTML = formatted;
        form.content = formatted;
        if (typeof queueSave === 'function') queueSave();

        // 实时通知连接管理器
        contentInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  });

  // 如果是新建，自动聚焦到输入框
  if (isNew) {
    setTimeout(() => {
      contentInput.focus();
    }, 100);
  }

  // 初始化渲染时洗一遍
  contentInput.innerHTML = formatTextLinks(form.content || '');
  form.content = contentInput.innerHTML; // 同步数据
  // 正文里的引用式图片只在库里存 data-img-id（不存临时 blob 链接），进编辑页时重新水合成可显示的图片
  if (/data-img-id=/.test(form.content)) {
    hydrateExplainImgs(form.content).then(h => {
      if (!contentInput.isConnected) return;
      contentInput.innerHTML = formatTextLinks(h);
      form.content = contentInput.innerHTML;
    }).catch(() => { });
  }

  // 搜索高亮与自动定位功能
  const highlightWord = query.highlight;
  if (highlightWord) {
    setTimeout(() => {
      // 1. 自动把光标聚焦到内容框
      contentInput.focus();

      // 2. 平滑滚动到屏幕中央
      if (!window.__hasScrolledToSearch) {
        window.__hasScrolledToSearch = true; // 防止多次刷新重复乱滚
        contentInput.scrollIntoView({ behavior: 'smooth', block: 'center' });

        // 3. 如果输入框里真的有这个词，就把它选中
        // contenteditable 的 div 没有 value / setSelectionRange，改用 TreeWalker + Range 在文本节点中定位
        const walker = document.createTreeWalker(contentInput, NodeFilter.SHOW_TEXT);
        let textNode;
        while ((textNode = walker.nextNode())) {
          const pos = textNode.nodeValue.indexOf(highlightWord);
          if (pos !== -1) {
            const range = document.createRange();
            range.setStart(textNode, pos);
            range.setEnd(textNode, pos + highlightWord.length);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            break;
          }
        }
      }
    }, 200); // 稍微延迟 200ms 等页面渲染完毕再滚
  }

  // ============ 多源图片/OCR 导入逻辑 ============
  // 1. 通用处理函数：将图片入库并插入目标框；autoOcr 默认 true，传 false 则只导入图片不做识别
  async function handleImageImport(file, targetInput, isExplanation, opts = {}) {
    if (!file) return;
    const autoOcr = opts.autoOcr !== false;
    const existingPoint = (!isNew && params && params.id && params.id !== 'new') ? store.getPoint(params.id) : null;

    toastSuccess('正在保存图片...');

    // 新建卡片尚未入库：先记在待关联列表里，点保存创建卡片时一并写入 imageIds
    const pt = existingPoint;
    const linkedIds = pt ? (pt.imageIds = pt.imageIds || []) : pendingNewImageIds;

    // 生成防重名文件名
    let baseName = file.name ? file.name.split('.')[0] : '截图_' + new Date().getTime();
    let ext = file.name && file.name.includes('.') ? '.' + file.name.split('.').pop() : '.png';
    let finalName = baseName + ext;
    let counter = 1;
    const existingRecs = await Promise.all(linkedIds.map(id => getImageCached(id)));
    const usedNames = new Set(existingRecs.map(r => r && r.name).filter(Boolean));
    while (usedNames.has(finalName)) {
      finalName = `${baseName} (${counter})${ext}`;
      counter++;
    }

    // 获取图片尺寸
    const img = new Image();
    const url = URL.createObjectURL(file);
    await new Promise(r => { img.onload = r; img.onerror = r; img.src = url; });

    // 入库前压缩：长边 >2000px 或体积 >500KB 时转 JPEG，避免一张截图就占几 MB
    let storedBlob = file;
    let dimW = img.width, dimH = img.height;
    try {
      const MAX_EDGE = 2000;
      if (file.size > 500 * 1024 || Math.max(img.width, img.height) > MAX_EDGE) {
        const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
        const cw = Math.max(1, Math.round(img.width * scale));
        const ch = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement('canvas');
        cv.width = cw; cv.height = ch;
        const cx = cv.getContext('2d');
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, cw, ch);
        cx.drawImage(img, 0, 0, cw, ch);
        const out = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88));
        if (out && out.size < file.size) { storedBlob = out; dimW = cw; dimH = ch; }
      }
    } catch (e) { /* 压缩失败就用原图 */ }

    // 存入 IndexedDB（原图与注解图共用同一份，避免双份占用）
    const id = uuid();
    await dbPut('images', {
      id,
      name: finalName,
      originalBlob: storedBlob,
      annotatedBlob: storedBlob,
      width: dimW,
      height: dimH,
      dpr: 1,
      source: 'upload',
      createdAt: new Date().toISOString()
    });

    // 更新知识点，将 ID 加入关联数组；新建卡片则暂存待保存时关联
    linkedIds.push(id);
    if (pt) store.updatePoint(pt.id, { imageIds: pt.imageIds });
    URL.revokeObjectURL(url);

    // 在“图文附件”区域插入图片；autoOcr 时把 OCR 留到后台：先后台跑识别，完成后再把文字填回占位处
    targetInput.focus();
    if (isExplanation) restoreExplainRange();
    const previewUrl = imgObjectUrl(id, storedBlob);
    const imgHtml = `<img src="${previewUrl}" data-img-id="${id}" style="max-width:100%; border-radius:8px; margin:8px 0; display:block;" />`;
    if (targetInput.isContentEditable && autoOcr) {
      // 先插占位节点再插图片：占位节点固定在原光标位置，OCR 回来时即使光标移走也能填对地方
      document.execCommand('insertHTML', false, `<span data-ocr-slot="${id}"></span>` + imgHtml);
    } else if (targetInput.isContentEditable) {
      document.execCommand('insertHTML', false, imgHtml);
    } else {
      targetInput.innerHTML += imgHtml;
    }
    if (isExplanation) {
      form.explanation = explainInput.innerHTML;
      saveExplainRange();
    } else {
      form.content = contentInput.innerHTML;
    }
    queueSave();
    toastSuccess(autoOcr ? '图片已添加，正在后台识别文字...' : '图片已添加');

    //强制刷新下方的“图文附件”区域
    if (typeof renderImgSection === 'function') {
      isImgCollapsed = false; // 自动展开附件区
      renderImgSection();
    }

    if (!autoOcr) return;

    // 后台 OCR：不阻塞图片显示；完成后填回原占位节点（用户已删掉占位节点就不插文字）
    (async () => {
      let text = '';
      let lowQuality = false;
      let html = '';
      const ocrMode = opts.mode || 'text';
      try {
        if (ocrMode === 'text') {
          const ocrModule = await import('./ocr.js');
          if (typeof ocrModule.runOCR === 'function') {
            const res = await ocrModule.runOCR(id);
            if (res && res.text) {
              text = res.text;
            } else if (res && res.lowQuality) {
              lowQuality = true;
            }
          } else {
            console.warn('ocr.js 中没有找到 runOCR 函数');
          }
        } else {
          // 表格 / 流程图模式：走 ocrOnly 的词坐标重建，结果回填到占位节点
          const mod = await loadOcrOnlyModule();
          const rec = await getImageCached(id);
          const blob = rec && (rec.originalBlob || rec.annotatedBlob);
          const res = await mod.runOCRBlob(blob, { silent: true, mode: ocrMode });
          if (res && res.lowQuality) lowQuality = true;
          else if (res && res.text) {
            text = String(res.text).replace(/\u27E6TBL\d+\u27E7/g, '').trim();
            if (ocrMode === 'table' && res.tables && res.tables.length) html = restoreRichHtml(res.text, res.tables);
          }
        }
      } catch (err) {
        console.warn('OCR 模块加载失败:', err);
      }

      const slot = targetInput.querySelector(`[data-ocr-slot="${id}"]`);
      if (slot) {
        if (html && targetInput.isContentEditable) {
          slot.outerHTML = html;
        } else if (text && text.trim()) {
          slot.replaceWith(document.createTextNode('\n' + text.trim()));
        } else {
          slot.remove();
        }
        if (isExplanation) {
          form.explanation = explainInput.innerHTML;
          saveExplainRange();
        } else {
          form.content = contentInput.innerHTML;
        }
        queueSave();
      }
      if (html && slot) toastSuccess('表格已识别并插入！');
      else if (text && text.trim() && slot) toastSuccess('识别成功，文字已插入！');
      else if (lowQuality) toastSuccess('图片已添加（识别到疑似乱码，已跳过插入）');
      else if (text || slot) toastSuccess('图片已添加（未识别到文字）');
    })();
  }

  // 1b. 识别文字通用插入：只把 OCR 文字插到目标框，不入库图片/PDF
  // html 不为空时按富文本插入（表格模式回填 <table>），否则插纯文本
  function insertOcrText(text, targetInput, isExplanation, html = '') {
    targetInput.focus();
    if (isExplanation) restoreExplainRange();
    if (html && targetInput.isContentEditable) {
      document.execCommand('insertHTML', false, (targetInput.innerHTML ? '<br>' : '') + html);
    } else if (targetInput.isContentEditable) {
      document.execCommand('insertText', false, '\n' + text);
    } else {
      targetInput.innerHTML += (targetInput.innerHTML ? '<br>' : '') + text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    }
    if (isExplanation) {
      form.explanation = explainInput.innerHTML;
      saveExplainRange();
    } else {
      form.content = contentInput.innerHTML;
    }
    queueSave();
  }

  // 把 runOCRBlob 的结果按模式插入：table→富文本表格，flow→Mermaid 代码，cross→原图+对应表，text→纯文本
  // 视觉模型返回 res.html 时优先按富文本插入（对应表/原图），其余走本地占位符回填
  function insertOcrResult(res, targetInput, isExplanation, mode) {
    let html = String((res && res.html) || '');
    let text = String((res && res.text) || '').trim();
    if (!html && mode === 'table' && res && res.tables && res.tables.length) {
      html = restoreRichHtml(res.text, res.tables);
      text = res.tables.map(t => t.plain || '（表格）').join('\n') + (text.replace(/\u27E6TBL\d+\u27E7/g, '').trim() ? '\n' + text.replace(/\u27E6TBL\d+\u27E7/g, '').trim() : '');
    }
    if (!text && !html) return false;
    insertOcrText(text, targetInput, isExplanation, html);
    return true;
  }

  // 选一张图片：只识别文字，不导入图片、不依赖卡片已保存
  async function handleImageOcrOnly(file, targetInput, isExplanation, mode) {
    if (!file) return;
    mode = mode || readOcrMode();
    try {
      const mod = await loadOcrOnlyModule();
      const res = await mod.runOCRBlob(file, { mode });
      if (!res) return;
      if (res.lowQuality) { toastError('识别结果疑似乱码，已跳过'); return; }
      if (!res.text || !res.text.trim()) return;
      if (!insertOcrResult(res, targetInput, isExplanation, mode)) return;
      toastSuccess(res.kind === 'cross' ? (res.html ? '对应图已识别并插入' : '对应图已识别（启用 AI 视觉可自动配对）') : (mode === 'flow' && res.kind === 'flow' ? '流程图已插入' : (mode === 'table' && res.tables && res.tables.length ? '表格与文字已提取并插入' : '文字已提取并插入')));
    } catch (e) {
      console.error('图片识别文字失败:', e);
      const msg = e && e.message ? e.message : String(e);
      toastError(/dynamically imported module|Importing a module script failed/i.test(msg)
        ? '识别模块加载失败，请检查网络后重试'
        : '识别失败：' + msg);
    }
  }

  // 选一个 PDF 的若干页：只识别文字，不保存 PDF/页面图片
  async function handlePdfOcrOnly(file, targetInput, isExplanation, mode) {
    if (!file) return;
    mode = mode || readOcrMode();
    try {
      const mod = await loadOcrOnlyModule();
      // 先预热 OCR worker：用户挑页的这段时间正好用来初始化引擎
      mod.prewarmOCR();
      const sel = await mod.pickPdfPagesForOCR(file);
      if (!sel) return;
      let allText = '';
      let allHtml = '';
      const allTables = [];
      let anyCross = false;
      for (let pi = 0; pi < sel.pageNums.length; pi++) {
        const n = sel.pageNums[pi];
        try {
          const page = await sel.pdf.getPage(n);
          // OCR 用不到 3x 超采样：把页面长边限制在 2000px 以内，渲染和识别都更快
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(sel.scale, 2000 / Math.max(base.width, base.height));
          const vp = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = vp.width; canvas.height = vp.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
          // 直接把 canvas 交给 OCR 预处理（省掉一次 PNG 编码 + 解码）；silent 下用 statusPrefix 保留进度提示
          const res = await mod.runOCRBlob(canvas, { silent: true, statusPrefix: `第 ${pi + 1}/${sel.pageNums.length} 页`, mode, tableOffset: allTables.length });
          if (res && res.text && res.text.trim()) allText += res.text.trim() + '\n\n';
          if (res && res.tables && res.tables.length) allTables.push(...res.tables);
          if (res && (res.kind === 'cross' || res.kind === 'flow') && res.html) { allHtml += (allHtml ? '<br>' : '') + res.html; anyCross = true; }
        } catch (e) {
          console.warn(`第 ${n} 页识别失败`, e);
        }
      }
      if (!allText.trim() && !allHtml.trim()) { toastError('未识别到文字'); return; }
      if (!insertOcrResult({ text: allText.trim(), html: allHtml, tables: allTables }, targetInput, isExplanation, mode)) return;
      toastSuccess(anyCross ? (mode === 'flow' ? '流程图已插入' : '对应图已识别并插入') : (mode === 'table' && allTables.length ? '表格与文字已提取并插入' : '文字已提取并插入'));
    } catch (e) {
      console.error('PDF 识别文字失败:', e);
      toastError('识别失败：' + (e && e.message ? e.message : e));
    }
  }

  // 2b. PDF 选页导入（纯导入页面图片，不自动识别文字；识别文字走「图片/PDF选页识别文字」）
  async function importPdfFiles(files, targetInput, isExplanation) {
    if (!files || !files.length) return;
    try {
      const module = await import('./pdfImport.js');
      const pdfImportModal = module.pdfImportModal;

      const hasPoint = !isNew && params && params.id && params.id !== 'new' && !!store.getPoint(params.id);
      const addedIds = [];

      await pdfImportModal(hasPoint ? params.id : null, {
        files,
        // 新建卡片先暂存到待关联列表；已有卡片直接写入知识点
        onImages: (id) => {
          addedIds.push(id);
          if (hasPoint) store.addImageToPoint(params.id, id);
          else pendingNewImageIds.push(id);
        }
      });

      // 刷新界面
      if (typeof renderImgSection === 'function') {
        isImgCollapsed = false;
        renderImgSection();
      }

      // 把导入的页面图片插入当前编辑框（和「导入本地图片」一致；跳过 PDF 占位记录）
      const pageRecs = [];
      for (const id of addedIds) {
        try {
          const rec = await getImageCached(id);
          if (rec && rec.type !== 'pdf_placeholder' && rec.originalBlob && rec.originalBlob.size > 0) pageRecs.push(rec);
        } catch (e) { }
      }
      if (pageRecs.length) {
        targetInput.focus();
        if (isExplanation) restoreExplainRange();
        for (const rec of pageRecs) {
          const imgHtml = `<img src="${imgObjectUrl(rec.id, rec.originalBlob)}" data-img-id="${rec.id}" style="max-width:100%; border-radius:8px; margin:8px 0; display:block;" />`;
          if (targetInput.isContentEditable) {
            document.execCommand('insertHTML', false, imgHtml);
          } else {
            targetInput.innerHTML += imgHtml;
          }
        }
        if (isExplanation) {
          form.explanation = explainInput.innerHTML;
          saveExplainRange();
        } else {
          form.content = contentInput.innerHTML;
        }
        queueSave();
      }
    } catch (err) {
      console.error('PDF 导入失败:', err);
      toastError('加载失败：' + (err && err.message ? err.message : err));
    }
  }

  // 2. 底部动作面板 (统一调用 handleImageImport)
  function showImageSourceSheet(targetInput, isExplanation = false) {
    const oldSheet = document.getElementById('import-source-sheet');
    if (oldSheet) oldSheet.remove();

    const sheet = el('div', {
      id: 'import-source-sheet',
      style: {
        position: 'fixed', bottom: '0', left: '0', right: '0', top: '0',
        background: 'rgba(0,0,0,0.4)', zIndex: '999999', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'
      },
      onClick: (e) => { if (e.target === sheet) sheet.remove(); }
    }, [
      el('div', {
        style: {
          background: 'var(--card)', borderTopLeftRadius: '16px', borderTopRightRadius: '16px',
          padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: 'calc(20px + env(safe-area-inset-bottom))'
        }
      }, [
        el('div', { style: { textAlign: 'center', color: 'var(--text-2)', marginBottom: '4px', fontSize: '13px', fontWeight: 'bold' } }, '选择图片来源'),
        buildOcrModePicker(),

        // 拍照
        el('button', {
          class: 'btn btn-ghost', style: { padding: '12px', fontSize: '15px', background: 'var(--bg)' }, onClick: () => {
            sheet.remove();
            const fileInput = document.createElement('input');
            fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.capture = 'environment';
            fileInput.onchange = (e) => { const f = e.target.files[0]; if (f) handleImageImport(f, targetInput, isExplanation, { mode: readOcrMode() }); };
            fileInput.click();
          }
        }, '📷 拍照识别文字'),

        // 选图片或 PDF 页面，只识别文字不导入（先选文件来源：常用文件夹 / 设备）
        el('button', {
          class: 'btn btn-ghost', style: { padding: '12px', fontSize: '15px', background: 'var(--bg)' }, onClick: () => {
            sheet.remove();
            // 选文件的同时后台预热 OCR 引擎
            loadOcrOnlyModule().then(m => m.prewarmOCR()).catch(() => { });
            openFileSourceChooser({
              title: '图片/PDF选页识别文字',
              hint: '选一张图片或 PDF，只提取文字、不保存文件',
              accept: 'image/*,.pdf,application/pdf',
              multiple: false,
              onFiles: (files) => {
                const f = files && files[0];
                if (!f) return;
                const ocrMode = readOcrMode();
                if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')) {
                  handlePdfOcrOnly(f, targetInput, isExplanation, ocrMode);
                } else {
                  handleImageOcrOnly(f, targetInput, isExplanation, ocrMode);
                }
              }
            });
          }
        }, '🔍 图片/PDF选页识别文字'),

        // 本地图片
        el('button', {
          class: 'btn btn-ghost', style: { padding: '12px', fontSize: '15px', background: 'var(--bg)' }, onClick: () => {
            sheet.remove();
            openFileSourceChooser({
              title: '导入本地图片',
              hint: '图片，可多选',
              accept: 'image/*',
              multiple: true,
              onFiles: async (files) => {
                for (const f of files) {
                  await handleImageImport(f, targetInput, isExplanation, { autoOcr: false });
                }
              }
            });
          }
        }, '🖼️ 导入本地图片'),

        // PDF 选页
        el('button', {
          class: 'btn btn-ghost', style: { padding: '12px', fontSize: '15px', background: 'var(--bg)' },           onClick: () => {
            sheet.remove();
            openFileSourceChooser({
              title: '从 PDF 选页',
              hint: 'PDF 文件，可多选',
              accept: '.pdf,application/pdf',
              multiple: true,
              onFiles: (files) => importPdfFiles(files, targetInput, isExplanation)
            });
          }
        }, '📄 从 PDF 选页'),

        el('button', { class: 'btn btn-ghost', style: { padding: '12px', fontSize: '15px', marginTop: '8px', color: 'var(--text-2)' }, onClick: () => sheet.remove() }, '取消')
      ])
    ]);
    document.body.appendChild(sheet);
  }

  // 3. 实例化按钮
  const ocrBtn = el('button', {
    class: 'btn btn-ghost', title: '导入图片/识别',
    style: { padding: '8px', fontSize: '18px', borderRadius: '10px', background: 'rgba(142,202,230,.15)', height: '44px', flexShrink: '0' },
    text: '📷',
    onClick: () => showImageSourceSheet(contentInput, false) // 绑定内容框
  });

  const contentRow = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start' } }, [
    contentInput,
    // 平板/手机上直接隐藏此按钮，使用系统输入法自带的语音键
    isMobile ? null : attachSpeechButton(contentInput),
    ocrBtn,
  ]);

  // 使用 div 开启富文本编辑模式，并拦截回车键
  const explainInput = el('div', {
    contenteditable: 'true',
    placeholder: '文字解释（可选）',
    class: 'rich-text-editor',
    style: {
      width: '100%', minHeight: '100px', padding: '12px', border: '1px solid rgba(0,0,0,.1)',
      borderRadius: '10px', background: 'transparent', outline: 'none', overflowY: 'auto',
      whiteSpace: 'pre-wrap', fontSize: '15px', lineHeight: '1.6', userSelect: 'text',
      pointerEvents: 'auto', WebkitTouchCallout: 'default'
    },
    onInput: (e) => {
      form.explanation = e.target.innerHTML;
      queueSave();

      // 把防抖时间设为 800ms，手感更像传统编辑器
      if (window.__debouncedHistory) clearTimeout(window.__debouncedHistory);
      window.__debouncedHistory = setTimeout(() => {
        if (typeof window.pushHistoryGlobal === 'function') {
          window.pushHistoryGlobal();
        }
      }, 800);
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter') {
        if (document.querySelector('.confirm-mask')) { e.preventDefault(); return; }
        e.preventDefault();
        document.execCommand('insertLineBreak', false, null);
        form.explanation = explainInput.innerHTML;
        saveExplainRange();
        queueSave();
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
      }
    },
    onPaste: async (e) => {
      const cd = (e.originalEvent || e).clipboardData;
      if (!cd) return;
      let html = cd.getData('text/html');
      let text = cd.getData('text/plain') || '';
      // 应用内对象粘贴优先：必须同步 preventDefault
      if (hasObjectHtml(html)) {
        e.preventDefault();
        await tryPasteObject(cd, explainInput);
        form.explanation = explainInput.innerHTML;
        queueSave();
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
        return;
      }
      if (tryPasteExcelTable(cd)) {
        e.preventDefault();
        form.explanation = explainInput.innerHTML;
        queueSave();
        if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
        return;
      }
      e.preventDefault();
      // 应用 📥 记住的净化偏好（与内容框一致）
      const cleanMode = readPasteCleanMode();
      if (html) html = cleanPastedHtml(html, cleanMode);
      else text = cleanPastedText(text, cleanMode);
      if (html) document.execCommand('insertHTML', false, html);   // 保留高亮/下划线/颜色等样式
      else document.execCommand('insertText', false, text);
      form.explanation = explainInput.innerHTML;
      queueSave();
      if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
    },
    onBlur: (e) => {
      if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#global-link-menu, .confirm-mask')) return;
      form.explanation = explainInput.innerHTML;
    }
  });

  // 解释框历史记录改由 onInput 的 800ms 防抖统一触发（与内容框一致）

  // 解释框失去焦点时，自动格式化纯文本链接
  explainInput.addEventListener('blur', (e) => {
    if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#global-link-menu, .confirm-mask')) {
      return;
    }
    if (explainInput.innerHTML.includes('[[')) {
      const formatted = formatTextLinks(explainInput.innerHTML);
      if (formatted !== explainInput.innerHTML) {
        explainInput.innerHTML = formatted;
        form.explanation = formatted;
        if (typeof queueSave === 'function') queueSave();

        // 实时通知连接管理器
        explainInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  });

  hydrateExplainImgs(form.explanation || '').then(h => {
    explainInput.innerHTML = formatTextLinks(h);
  });

  // 正文/解释区图片：点选后可缩放、拖动、删除、复位（只改内联样式，随 innerHTML 持久化）
  enableImageWidgets();

  // ============ 正文/解释区图片与图文附件同步 ============
  // 内联图片被删掉时，同步从图文附件（imageIds / 待关联列表）移除；撤销恢复内联图片时再补回
  let inlineImgSnapshot = new Set();
  let inlineSyncTimer = 0;
  function collectInlineImgIds() {
    const ids = new Set();
    for (const ed of [contentInput, explainInput]) {
      if (!ed || !ed.querySelectorAll) continue;
      ed.querySelectorAll('img[data-img-id]').forEach(im => {
        const id = im.getAttribute('data-img-id');
        if (id) ids.add(id);
      });
    }
    return ids;
  }
  function syncInlineImgRefs() {
    inlineSyncTimer = 0;
    const cur = collectInlineImgIds();
    const prev = inlineImgSnapshot;
    inlineImgSnapshot = cur;
    const removed = [...prev].filter(id => !cur.has(id));
    const added = [...cur].filter(id => !prev.has(id));
    if (!removed.length && !added.length) return;
    const pointId = (!isNew && params && params.id && params.id !== 'new') ? params.id : null;
    let changed = false;
    for (const id of removed) {
      if (isNew) {
        const i = pendingNewImageIds.indexOf(id);
        if (i >= 0) { pendingNewImageIds.splice(i, 1); changed = true; }
      } else if (pointId && store.getPoint(pointId)) {
        const pt = store.getPoint(pointId);
        if (pt && pt.imageIds && pt.imageIds.includes(id)) { store.removeImageFromPoint(pointId, id); changed = true; }
      }
    }
    for (const id of added) {
      if (isNew) {
        if (!pendingNewImageIds.includes(id)) { pendingNewImageIds.push(id); changed = true; }
      } else if (pointId && store.getPoint(pointId)) {
        const pt = store.getPoint(pointId);
        if (pt && !(pt.imageIds || []).includes(id)) { store.addImageToPoint(pointId, id); changed = true; }
      }
    }
    if (changed && typeof renderImgSection === 'function') renderImgSection();
  }
  const scheduleInlineSync = () => {
    if (inlineSyncTimer) return;
    inlineSyncTimer = setTimeout(syncInlineImgRefs, 120);
  };
  inlineImgSnapshot = collectInlineImgIds();
  contentInput.addEventListener('input', scheduleInlineSync);
  explainInput.addEventListener('input', scheduleInlineSync);

  // ==================== 原生精准定位高亮 (Range方案) ====================
  const clearSelectionAndBlur = () => {
    if (window.getSelection) {
      if (window.getSelection().empty) window.getSelection().empty();
      else if (window.getSelection().removeAllRanges) window.getSelection().removeAllRanges();
    }
  };

  // ==================== 基于索引的精准高亮 ====================
  const doHighlightText = (targetEl, targetId, domIndex) => {
    if (!targetEl) return;

    // 只要不是数字，就兜底为 0
    const safeIndex = (typeof domIndex === 'number' && !isNaN(domIndex)) ? domIndex : 0;

    let foundRange = null;
    let targetLink = null;

    const links = Array.from(targetEl.querySelectorAll('.editor-link, a'));
    const matchedLinks = links.filter(link => {
      const dataLink = link.getAttribute('data-link') || '';
      return dataLink.includes(`:${targetId}:`);
    });

    if (matchedLinks[safeIndex]) {
      targetLink = matchedLinks[safeIndex];
    } else if (matchedLinks.length > 0) {
      targetLink = matchedLinks[0];
    }

    if (targetLink) {
      foundRange = document.createRange();
      foundRange.selectNodeContents(targetLink);

      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(foundRange);

      if (typeof toastSuccess === 'function') toastSuccess(`已定位到第 ${safeIndex + 1} 个链接`);

      const rect = foundRange.getBoundingClientRect();
      if (rect) {
        const scrollY = window.scrollY || window.pageYOffset;
        const targetY = rect.top + scrollY - (window.innerHeight / 2) + (rect.height / 2);
        window.scrollTo({ top: targetY, behavior: 'smooth' });
      }

      setTimeout(() => {
        if (window.getSelection().rangeCount > 0) {
          window.getSelection().removeAllRanges();
        }
      }, 1500);

    } else {
      const otherEl = targetEl === contentInput ? explainInput : contentInput;
      let foundInOther = false;
      const otherLinks = Array.from(otherEl.querySelectorAll('.editor-link, a'));
      for (let link of otherLinks) {
        const dataLink = link.getAttribute('data-link') || '';
        if (dataLink.includes(`:${targetId}:`)) {
          foundInOther = true;
          break;
        }
      }

      if (foundInOther) {
        toastError(`已跳转至${otherEl === contentInput ? '内容区' : '解释区'}定位`);  // 提示定位结果
        doHighlightText(otherEl, targetId, safeIndex);
      } else {
        toastError('当前卡片未找到该段文字');  // 提示定位结果
      }
    }
  };

  // ==================== 仅保留这一个全局挂载 ====================
  window.__triggerEditHighlight = (id, source, domIndex) => {
    if (source === 'content') {
      doHighlightText(contentInput, id, domIndex);
    } else {
      doHighlightText(explainInput, id, domIndex);
    }
  };

  // 处理从 URL 传参跳转过来的高亮
  const hashStr = window.location.hash;
  const qIndex = hashStr.indexOf('?');
  if (qIndex !== -1) {
    const searchParams = new URLSearchParams(hashStr.substring(qIndex));
    const keyword = searchParams.get('highlight');
    const source = searchParams.get('source');
    if (keyword) {
      window.history.replaceState(null, '', hashStr.substring(0, qIndex));
      setTimeout(() => {
        if (source === 'content') doHighlightText(contentInput, keyword);
        else doHighlightText(explainInput, keyword);
      }, 300);
    }
  }


  // ========== 高亮指令（置于闭包内执行）==========
  function applyHighlightFromUrl() {
    const hashStr = window.location.hash;
    const qIndex = hashStr.indexOf('?');
    if (qIndex === -1) return;

    const searchParams = new URLSearchParams(hashStr.substring(qIndex));
    const keyword = searchParams.get('highlight');
    const source = searchParams.get('source');
    if (!keyword) return;

    // 清除 URL 里的高亮参数，防止刷新重复高亮
    const cleanUrl = hashStr.substring(0, qIndex);
    window.history.replaceState(null, '', cleanUrl);

    // 定义执行高亮的函数
    const doHighlight = () => {
      let targetEl = null;
      if (source === 'content' && contentInput) targetEl = contentInput;
      if (source === 'explain' && explainInput) targetEl = explainInput;

      if (!targetEl) return;

      // 去掉 HTML 标签比对纯文本
      const plainText = targetEl.innerHTML.replace(/<[^>]+>/g, '');
      if (!plainText.includes(keyword)) {
        // 如果 URL 里没带具体的文字（比如跳转自其他页面），就先不处理
        return;
      }

      // 用正则把包含目标关键词的纯文本替换成带了背景色标记的 span
      // 注意：为了不破坏现有的 HTML 结构，我们采用 TreeWalker 遍历文本节点
      const treeWalker = document.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT, null, false);
      let textNode;
      const nodesToReplace = [];

      while (textNode = treeWalker.nextNode()) {
        if (textNode.nodeValue.includes(keyword)) {
          nodesToReplace.push(textNode);
        }
      }

      let firstHighlightedElement = null;

      nodesToReplace.forEach(node => {
        const parts = node.nodeValue.split(keyword);
        const frag = document.createDocumentFragment();

        parts.forEach((part, i) => {
          if (i > 0) {
            const mark = document.createElement('span');
            mark.className = 'search-highlight-temp';
            mark.style.cssText = 'background: rgba(255, 235, 59, 0.7); border-radius: 2px; color: inherit;';
            mark.textContent = keyword;
            frag.appendChild(mark);
            if (!firstHighlightedElement) firstHighlightedElement = mark;
          }
          if (part) frag.appendChild(document.createTextNode(part));
        });
        node.parentNode.replaceChild(frag, node);
      });

      // 滚动到第一处匹配的地方并闪烁
      if (firstHighlightedElement) {
        setTimeout(() => {
          firstHighlightedElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
          firstHighlightedElement.style.transition = 'background 0.5s';
          firstHighlightedElement.style.background = '#ffc107';
          setTimeout(() => {
            firstHighlightedElement.style.background = 'rgba(255, 235, 59, 0.7)';
          }, 800);
        }, 100);
      }

      // 同步更新 form 的数据，以免后续保存时覆盖高亮（或者决定不保存高亮直接移除）
      // 这里我们做一个超时自动消除高亮的机制，免得污染数据
      setTimeout(() => {
        targetEl.querySelectorAll('.search-highlight-temp').forEach(el => {
          el.style.background = 'transparent';
        });
      }, 3000);
    };

    // 延迟一点等编辑器就绪
    setTimeout(doHighlight, 300);
  }
  // 页面初次加载触发
  applyHighlightFromUrl();
  // 同页面内再次高亮请求（带 signal，避免重复进出累积监听）
  window.addEventListener('do-highlight-link', (e) => {
    const { text, source } = e.detail;
    const fakeUrl = `#?highlight=${encodeURIComponent(text)}&source=${source}`;
    window.history.replaceState(null, '', fakeUrl);
    applyHighlightFromUrl();
  }, { signal: docSignal });
  window.addEventListener('trigger-edit-highlight', (e) => {
    const { text, source } = e.detail;
    doHighlightText(source === 'content' ? contentInput : explainInput, text);
  }, { signal: docSignal });

  // ==================== 公式双击编辑拦截 ====================
  explainInput.addEventListener('dblclick', (e) => {
    const mathNode = e.target.closest('.math-node');
    if (mathNode) {
      e.preventDefault();
      const latex = mathNode.getAttribute('data-latex');
      // 把渲染好的公式壳子替换回纯文本代码
      const textNode = document.createTextNode(` $${latex}$ `);
      mathNode.parentNode.replaceChild(textNode, mathNode);

      // 触发保存机制
      explainInput.dispatchEvent(new Event('input', { bubbles: true }));
      form.explanation = explainInput.innerHTML;
      queueSave();

      // 将光标移动到公式代码后面
      const sel = window.getSelection();
      if (sel.rangeCount) {
        const range = document.createRange();
        range.setStartAfter(textNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  });

  // ==================== 选区保护（解决改字号光标跳到开头 / 整段变） ====================
  // ===== 共享富文本工具栏：activeEditor 追踪当前聚焦的编辑框 =====
  let activeEditor = explainInput;   // 默认指向文字解释
  function syncActiveForm() {
    if (activeEditor === contentInput) {
      form.content = activeEditor.innerHTML;
    } else {
      form.explanation = activeEditor.innerHTML;
    }
  }
  contentInput.addEventListener('focus', () => { activeEditor = contentInput; });
  explainInput.addEventListener('focus', () => { activeEditor = explainInput; });

  // 把 activeEditor 的切换与长按逻辑结合
  contentInput.addEventListener('pointerdown', (e) => {
    activeEditor = contentInput;
    handleLinkLongPress(e);
  });
  explainInput.addEventListener('pointerdown', (e) => {
    activeEditor = explainInput;
    handleLinkLongPress(e);
  });

  // ==================== 统一长按菜单拦截 ====================
  let longPressTimer = null;

  const handleLinkLongPress = (e) => {
    const linkEl = e.target.closest('.editor-link');
    if (!linkEl) return;

    // 长按位置判断（只处理左键/单指，且不是点在某些特殊元素上）
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('button, .btn, input, textarea')) return;

    const placeholder = linkEl.getAttribute('data-link');
    const idMatch = placeholder.match(/:([a-zA-Z0-9-]+):/);
    const id = idMatch ? idMatch[1] : null;
    const route = placeholder.includes('folder') ? `#/folder/${id}` : `#/edit-point/${id}`;

    const startX = e.clientX;
    const startY = e.clientY;

    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      if (navigator.vibrate) navigator.vibrate(50);
      const oldMenu = document.getElementById('global-link-menu');
      if (oldMenu) oldMenu.remove();

      const rect = linkEl.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.id = 'global-link-menu';
      menu.style.cssText = `
        position: fixed; top: ${rect.bottom + 8}px; left: ${Math.max(10, rect.left)}px;
        background: var(--card); border: 1px solid rgba(0,0,0,.1); box-shadow: 0 8px 24px rgba(0,0,0,0.15);
        border-radius: 8px; padding: 4px; display: flex; flex-direction: column; z-index: 999999;
      `;

      // 阻止菜单内部的点击冒泡到 document
      menu.addEventListener('pointerdown', (ev) => ev.stopPropagation());

      const createBtn = (text, color, onClick) => {
        const btn = document.createElement('button');
        btn.className = 'btn btn-sm btn-ghost';
        btn.textContent = text;
        btn.style.cssText = `justify-content: flex-start; color: ${color}; font-size: 13px; padding: 8px 16px; cursor: pointer;`;

        // 使用 onclick 处理，避免滑动时误触
        btn.onclick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          onClick(ev);
        };
        return btn;
      };

      // 1. 前往
      menu.appendChild(createBtn('🚀 前往', 'var(--primary)', () => {
        menu.remove();
        if (window.location.hash === route) {
          toastSuccess('你目前就在这个页面中');
          return;
        }
        window.location.hash = route;
      }));

      // 2. 重置（弹出树状层级选择器，一层层选）
      menu.appendChild(createBtn('🔄 重置', '#B8860B', () => {
        menu.remove();
        clearTimeout(longPressTimer);

        const resetMask = document.createElement('div');
        resetMask.className = 'confirm-mask';
        resetMask.style.zIndex = '9999999';

        const resetBox = document.createElement('div');
        resetBox.className = 'confirm-box confirm-box--compact';
        resetBox.style.cssText = 'max-width: 420px; width: 92%; padding: 12px 16px; display: flex; flex-direction: column; max-height: 80vh;';

        resetBox.innerHTML = `<h3 style="margin:0 0 10px 0;font-size:15px;text-align:center;color:var(--text-1);">请选择要连接的目标</h3>`;

        const originalText = linkEl.textContent;
        const treeContainer = document.createElement('div');
        treeContainer.style.cssText = 'flex: 1; overflow-y: auto; border: 1px solid rgba(0,0,0,0.08); border-radius: 6px; padding: 8px; background: var(--bg); margin-bottom: 10px; display: flex; flex-direction: column; gap: 1px;';

        const allTasks = typeof store !== 'undefined' && store.getTasks ? store.getTasks() : [];
        const allPoints = typeof store !== 'undefined' && store.getPoints ? store.getPoints() : [];
        const currentPointId = (typeof params !== 'undefined' && params.id) ? params.id : null;

        let hasAnyItem = false;

        // 核心渲染函数
        const renderNode = (node, level = 0, isPoint = false) => {
          const el = document.createElement('div');
          el.style.cssText = `margin-left: ${level > 0 ? 10 : 0}px; ${level > 0 ? 'border-left: 1px dashed #ccc; padding-left: 6px;' : ''}`;
          hasAnyItem = true;

          if (!isPoint) {
            // === 渲染文件夹 ===
            const head = document.createElement('div');
            head.style.cssText = 'padding: 4px 6px; cursor: pointer; border-radius: 4px; display: flex; align-items: center; font-size: 13px; font-weight: 600; color: var(--text-1); transition: background 0.2s;';
            head.onmouseenter = () => head.style.background = 'rgba(0,0,0,0.05)';
            head.onmouseleave = () => head.style.background = 'transparent';

            const subFolders = allTasks.filter(t => t.parentId === node.id || (t.taskId === node.id && t.id !== node.id));
            const childPoints = allPoints.filter(p => (p.taskId === node.id || p.chapterId === node.id) && p.id !== currentPointId);
            const hasChildren = subFolders.length > 0 || childPoints.length > 0;

            const arrow = document.createElement('span');
            arrow.style.cssText = 'width: 14px; font-size: 10px; color: #666; transition: transform 0.2s; display: flex; justify-content: center;';
            arrow.textContent = hasChildren ? '▾' : '·';

            const title = document.createElement('span');
            title.innerHTML = `📁 ${node.name || '未命名'}`;
            title.style.cssText = 'flex: 1; margin-left: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';

            head.appendChild(arrow);
            head.appendChild(title);

            head.onclick = (e) => {
              e.stopPropagation();
              applyLink('folder', node.id, node.name || '未命名文件夹');
            };

            const childrenBox = document.createElement('div');
            childrenBox.style.cssText = 'display: none; flex-direction: column; gap: 1px;';

            subFolders.forEach(sf => childrenBox.appendChild(renderNode(sf, level + 1, false)));
            childPoints.forEach(cp => childrenBox.appendChild(renderNode(cp, level + 1, true)));

            arrow.onclick = (e) => {
              e.stopPropagation();
              if (!hasChildren) return;
              const isHidden = childrenBox.style.display === 'none';
              childrenBox.style.display = isHidden ? 'flex' : 'none';
              arrow.textContent = isHidden ? '▾' : '▸';
            };

            el.appendChild(head);
            el.appendChild(childrenBox);

          } else {
            // === 渲染卡片 ===
            const cardWrap = document.createElement('div');
            cardWrap.style.cssText = 'display: flex; flex-direction: column; border-radius: 4px; margin-top: 1px;';

            const plainText = node.content ? node.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';
            const hasImg = node.imageIds && node.imageIds.length > 0;
            const hasPdf = node.pdfFiles && node.pdfFiles.length > 0;
            const hasAttach = hasImg || hasPdf;

            // 卡片主行
            const mainRow = document.createElement('div');
            mainRow.style.cssText = 'display: flex; align-items: center; padding: 3px 6px; cursor: pointer; border-radius: 4px; transition: background 0.2s;';
            mainRow.onmouseenter = () => mainRow.style.background = 'rgba(142,202,230,0.15)';
            mainRow.onmouseleave = () => mainRow.style.background = 'transparent';

            const arrowSpan = document.createElement('span');
            arrowSpan.style.cssText = 'width: 14px; font-size: 10px; color: #888; display: flex; justify-content: center; cursor: pointer; transition: transform 0.2s;';
            arrowSpan.textContent = hasAttach ? '▸' : '·';

            if (hasAttach) {
              arrowSpan.onclick = (e) => {
                e.stopPropagation();
                const attachBox = cardWrap.querySelector('.attach-box');
                if (!attachBox) return;
                const isHidden = attachBox.style.display === 'none';
                attachBox.style.display = isHidden ? 'flex' : 'none';
                arrowSpan.textContent = isHidden ? '▾' : '▸';
              };
            }
            mainRow.appendChild(arrowSpan);

            const textWrap = document.createElement('div');
            textWrap.style.cssText = 'flex: 1; display: flex; align-items: flex-start; font-size: 13px; color: var(--text-1); line-height: 1.3;';
            textWrap.innerHTML = `<span style="color:var(--primary);margin-right:4px;font-size:13px;">📄</span><span style="word-break:break-all;">${plainText || '无内容'}</span>`;
            mainRow.appendChild(textWrap);

            mainRow.onclick = () => applyLink('point', node.id, plainText || originalText);
            cardWrap.appendChild(mainRow);

            // 附件容器（位于卡片正下方）
            if (hasAttach) {
              const attachBox = document.createElement('div');
              attachBox.className = 'attach-box';
              // 使用 flex-wrap，让附件整齐排列
              attachBox.style.cssText = 'display: none; flex-wrap: wrap; gap: 6px; margin: 4px 0 4px 20px;';

              // 1. 渲染图片（支持展示真实名字或缩略图）
              if (hasImg) {
                node.imageIds.forEach((imgId, index) => {
                  const btn = document.createElement('div');
                  // 标签样式，带缩略图占位
                  btn.style.cssText = 'display: flex; align-items: center; gap: 4px; font-size: 11px; padding: 2px 8px 2px 2px; background: #e3f2fd; color: #1976d2; border-radius: 12px; cursor: pointer; border: 1px solid #90caf9; max-width: 150px;';

                  // 兼容处理：尝试获取图片名称，若无则用 "图片1"
                  const imgName = node.imageNames && node.imageNames[index] ? node.imageNames[index] : `图片${index + 1}`;

                  // 尝试用你的全局缓存来生成真实的缩略图
                  let imgSrc = '';
                  // 统一走图片缓存兜底
                  if (typeof getImageCached === 'function') {
                    // 异步尝试获取（如果你的环境允许异步）
                    getImageCached(imgId).then(rec => {
                      const blob = rec && (rec.annotatedBlob || rec.originalBlob);
                      if (blob) {
                        const url = URL.createObjectURL(blob);
                        const imgEl = btn.querySelector('img');
                        if (imgEl) imgEl.src = url;
                      }
                    }).catch(() => { });
                  }

                  btn.innerHTML = `
                    <img src="${imgSrc}" style="width: 20px; height: 20px; border-radius: 50%; object-fit: cover; background: #fff; flex-shrink: 0;" onerror="this.style.display='none'; this.parentNode.innerHTML='🖼️<span style=\\'margin-left:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;\\'>${imgName}</span>'">
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${imgName}</span>
                  `;

                  // 如果图片加载失败或找不到，直接替换为图标+名称
                  if (!imgSrc && typeof getImageCached !== 'function') {
                    btn.innerHTML = `🖼️ <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${imgName}</span>`;
                  }

                  btn.onclick = (e) => { e.stopPropagation(); applyLink('img', imgId, imgName); };
                  attachBox.appendChild(btn);
                });
              }

              // 2. 渲染 PDF
              if (hasPdf) {
                node.pdfFiles.forEach(pdf => {
                  const btn = document.createElement('div');
                  btn.style.cssText = 'display: flex; align-items: center; gap: 4px; font-size: 11px; padding: 2px 8px 2px 2px; background: #ffebee; color: #c62828; border-radius: 12px; cursor: pointer; border: 1px solid #ef9a9a; max-width: 150px;';

                  const pdfName = pdf.name || 'PDF文档';
                  const pdfId = pdf.id || pdf.pdfId;

                  btn.innerHTML = `
                    <div style="width: 20px; height: 20px; border-radius: 50%; background: #fff; display: flex; align-items: center; justify-content: center; font-size: 11px; flex-shrink: 0;">📑</div>
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${pdfName}</span>
                  `;

                  btn.onclick = (e) => { e.stopPropagation(); applyLink('pdf', pdfId, pdfName); };
                  attachBox.appendChild(btn);
                });
              }
              cardWrap.appendChild(attachBox);
            }

            el.appendChild(cardWrap);
          }

          return el;
        };

        const roots = allTasks.filter(t => !t.parentId || !allTasks.some(parent => parent.id === t.parentId));
        let rootNodes = roots.length > 0 ? roots : allTasks;

        const renderedIds = new Set();
        rootNodes.forEach(t => {
          if (!renderedIds.has(t.id)) {
            renderedIds.add(t.id);
            // 这里初始渲染，全部默认收起（不直接加入 childrenBox）
            treeContainer.appendChild(renderNode(t, 0, false, true)); // 传入第四个参数 true 表示默认收起
          }
        });

        const loosePoints = allPoints.filter(p => !p.taskId && !p.chapterId && p.id !== currentPointId);
        if (loosePoints.length > 0) {
          const looseWrap = document.createElement('div');
          looseWrap.innerHTML = `<div style="font-size: 12px; font-weight:bold; color: #888; padding: 8px 4px 2px; border-top: 1px dashed #ddd; margin-top: 6px;">📌 无归属卡片</div>`;
          loosePoints.forEach(p => looseWrap.appendChild(renderNode(p, 0, true)));
          treeContainer.appendChild(looseWrap);
        }

        if (!hasAnyItem) {
          treeContainer.innerHTML = `<div style="text-align: center; color: #999; font-size: 13px; padding: 20px 0;">暂无数据</div>`;
        }

        resetBox.appendChild(treeContainer);

        const applyLink = (type, id, name) => {
          const newRaw = `[[${type}:${id}:${name}]]`;
          linkEl.setAttribute('data-link', newRaw);

          toastSuccess(`已重置指向：${name}`);
          resetMask.remove();

          const editor = linkEl.closest('.rich-text-editor');
          if (editor) editor.dispatchEvent(new Event('input', { bubbles: true }));
          if (typeof syncActiveForm === 'function') syncActiveForm();
          if (typeof queueSave === 'function') queueSave();
        };

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'btn btn-sm';
        cancelBtn.textContent = '✖ 取消';
        cancelBtn.style.cssText = 'background: var(--bg); color: var(--text-2); width: 100%; height: 36px; font-size: 13px; flex-shrink: 0; border-radius: 6px;';
        cancelBtn.onclick = () => resetMask.remove();
        resetBox.appendChild(cancelBtn);

        resetMask.appendChild(resetBox);
        document.body.appendChild(resetMask);

        resetMask.onclick = (e) => {
          if (e.target === resetMask) resetMask.remove();
        };
      }));

      // 3. 删除（带确认弹窗，只删外壳不删文字，强制同步表单）
      menu.appendChild(createBtn('🗑 删除连接', 'var(--danger)', async () => {
        menu.remove();

        const isConfirm = await confirmBox({ title: '删除连接', message: '确定要删除这个连接吗？\n（文字会保留，变为普通文本）' });
        if (!isConfirm) return;

        // 把链接里的文字剥离出来，替换掉链接外壳
        const textNode = document.createTextNode(linkEl.textContent);
        linkEl.parentNode.replaceChild(textNode, linkEl);

        // 不要看 activeEditor，而是看链接真实的位置！
        const isInsideContent = contentInput.contains(textNode);
        const isInsideExplain = explainInput.contains(textNode);

        if (isInsideContent) {
          form.content = contentInput.innerHTML;
        } else if (isInsideExplain) {
          form.explanation = explainInput.innerHTML;
        } else {
          if (activeEditor === contentInput) form.content = contentInput.innerHTML;
          else form.explanation = explainInput.innerHTML;
        }

        if (isInsideContent) {
          contentInput.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          explainInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        syncActiveForm();
        queueSave();

        if (typeof store !== 'undefined' && store.updatePoint) {
          store.updatePoint(entityId, {
            content: form.content,
            explanation: form.explanation
          });
        }

        toastSuccess('已删除连接（文字保留）');
      }));

      // 4. 取消（静默关闭，纯纯不干活，并且防止事件穿透）
      menu.appendChild(createBtn('✖ 取消', 'var(--text-2)', () => {
        menu.remove();
        // 取消时，如果是在手机端，防止事件穿透触发下方的点击
        if (document.activeElement) document.activeElement.blur();
      }));

      document.body.appendChild(menu);

      // 延迟 200ms 监听，防止刚弹出菜单就被当成点空白处关闭
      setTimeout(() => {
        document.addEventListener('mousedown', function closeMenu(ev) {
          if (!menu.contains(ev.target)) {
            menu.remove();
            document.removeEventListener('mousedown', closeMenu);
          }
        });
      }, 200);

    }, 500);

    const cancel = () => clearTimeout(longPressTimer);
    linkEl.addEventListener('pointerup', cancel, { once: true });
    linkEl.addEventListener('pointermove', (ev) => {
      if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) cancel();
    }, { once: true });
    linkEl.addEventListener('pointerleave', cancel, { once: true });
  };

  function saveExplainRange() {
    if (isPanelOpen) return;   //面板打开期间不覆盖 savedRange
    const sel = window.getSelection();
    if (sel.rangeCount && activeEditor.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreExplainRange() {
    if (!savedRange) return false;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
    return true;
  }

  // 用 selectionchange 代替 keyup/mouseup，选区变化都能捕获
  document.addEventListener('selectionchange', saveExplainRange, { signal: docSignal });

  // 统一的“取当前有效选区”函数
  function getExplainRange() {
    const sel = window.getSelection();
    if (sel.rangeCount && activeEditor.contains(sel.anchorNode)) {
      return sel.getRangeAt(0);
    }
    if (savedRange && activeEditor.contains(savedRange.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRange);
      return savedRange;
    }
    return null;
  }

  //让编辑器里的链接支持单击直接前往（如果你需要的话）
  explainInput.addEventListener('dblclick', (e) => {
    const linkEl = e.target.closest('.editor-link');
    if (linkEl) {
      const placeholder = linkEl.getAttribute('data-link');
      const idMatch = placeholder.match(/:([a-zA-Z0-9-]+):/);
      const id = idMatch ? idMatch[1] : null;
      const route = placeholder.includes('folder') ? `#/folder/${id}` : `#/edit-point/${id}`;
      window.location.hash = route;
    }
  });

  const ctx = {
    // 可变状态：用 getter/setter 双向同步
    get activeEditor() { return activeEditor; },
    get currentColor() { return currentColor; }, set currentColor(v) { currentColor = v; },
    get savedRange() { return savedRange; }, set savedRange(v) { savedRange = v; },
    get isPanelOpen() { return isPanelOpen; }, set isPanelOpen(v) { isPanelOpen = v; },
    get form() { return form; },

    // DOM / 数据：直接引用
    explainInput, contentInput, docSignal, entityId: params.id,

    // 函数：全部用 getter 延迟读取，避免 TDZ
    get queueSave() { return queueSave; },
    get saveExplainRange() { return saveExplainRange; },
    get syncActiveForm() { return syncActiveForm; },
    get showImageSourceSheet() { return showImageSourceSheet; },
    get addFavoriteColor() { return typeof addFavoriteColor === 'function' ? addFavoriteColor : () => {}; },
    get getFavoriteColors() { return typeof getFavoriteColors === 'function' ? getFavoriteColors : () => []; },
    get toastSuccess() { return toastSuccess; },  // toastSuccess 来自顶层 import，有效
    get openFavoriteManager() { return typeof openFavoriteManager === 'function' ? openFavoriteManager : () => {}; },
    get execFormat() { return typeof execFormat === 'function' ? execFormat : () => {}; },

    // 把连接管理弹窗注入进去
    get openConnectionManager() { return typeof openConnectionManager !== 'undefined' ? openConnectionManager : null; },

    // 把 pushHistory 也挂到 ctx 上（注意上一行补了逗号）
    get pushHistory() {
      // 因为你有两处历史记录（普通文本和搜索替换里的），这里优先取全局的
      if (typeof window.pushHistoryGlobal === 'function') return window.pushHistoryGlobal;
      if (typeof pushHistory === 'function') return pushHistory;
      return () => { }; // 兜底防错
    }
  };

  // =================生成我们要移入工具栏的按钮 =================
  // 1. 搜索/替换按钮
  const searchReplaceBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '🔍 搜/替',
    style: { padding: '2px 8px', fontSize: '12px' },
    onClick: (e) => { e.stopPropagation(); openSearchReplaceModal(); }
  });

  // ================= 2合1：插入双向链接 + 连接管理 =================
  const insertLinkBtn = el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--primary)', flexShrink: '0' },
    text: '🔗', title: '插入双向链接 / 管理连接',
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => {
      e.stopPropagation();
      e.preventDefault();

      if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();

      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '90%', padding: '16px' } });
      const searchInput = el('input', { placeholder: '搜索要链接的知识点或文件夹...', style: { width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #ccc', marginBottom: '12px', boxSizing: 'border-box', outline: 'none' } });
      const listWrap = el('div', { style: { maxHeight: '350px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });

      const allPoints = store.getPoints();
      const allTasks = store.getTasks();
      let searchKeyword = '';

      const renderTree = () => {
        listWrap.innerHTML = '';
        const renderNode = (node, level = 0, isPoint = false) => {
          const elDiv = document.createElement('div');
          elDiv.style.cssText = `margin-left: ${level > 0 ? 12 : 0}px; ${level > 0 ? 'border-left: 1px dashed #ccc; padding-left: 6px;' : ''}`;

          if (!isPoint) {
            const head = document.createElement('div');
            head.style.cssText = 'padding: 8px; cursor: pointer; border-radius: 6px; display: flex; align-items: center; font-size: 13px; font-weight: 600; color: var(--text-1); transition: background 0.2s;';
            head.onmouseenter = () => head.style.background = 'rgba(0,0,0,0.05)';
            head.onmouseleave = () => head.style.background = 'transparent';

            const subFolders = allTasks.filter(t => t.parentId === node.id || (t.taskId === node.id && t.id !== node.id));
            const childPoints = allPoints.filter(p => (p.taskId === node.id || p.chapterId === node.id));
            const hasChildren = subFolders.length > 0 || childPoints.length > 0;

            const arrow = document.createElement('span');
            arrow.style.cssText = 'width: 14px; font-size: 10px; color: #666; display: flex; justify-content: center;';
            arrow.textContent = hasChildren ? '▾' : '·';

            const title = document.createElement('span');
            title.innerHTML = `📁 ${node.name || '未命名'}`;
            title.style.cssText = 'flex: 1; margin-left: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
            head.appendChild(arrow); head.appendChild(title);

            head.onclick = (e) => { e.stopPropagation(); insertLink({ id: node.id, name: node.name || '未命名文件夹', type: 'folder' }); };

            const childrenBox = document.createElement('div');
            childrenBox.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';
            if (searchKeyword) { childrenBox.style.display = 'flex'; }
            else { childrenBox.style.display = 'none'; if (hasChildren) arrow.textContent = '▸'; }

            subFolders.forEach(sf => childrenBox.appendChild(renderNode(sf, level + 1, false)));
            childPoints.forEach(cp => childrenBox.appendChild(renderNode(cp, level + 1, true)));
            arrow.onclick = (e) => { e.stopPropagation(); if (!hasChildren) return; const isHidden = childrenBox.style.display === 'none'; childrenBox.style.display = isHidden ? 'flex' : 'none'; arrow.textContent = isHidden ? '▾' : '▸'; };

            elDiv.appendChild(head); elDiv.appendChild(childrenBox);
          } else {
            const cardWrap = document.createElement('div');
            cardWrap.style.cssText = 'display: flex; align-items: center; padding: 6px 8px; cursor: pointer; border-radius: 6px; font-size: 13px; transition: background 0.2s;';
            cardWrap.onmouseenter = () => cardWrap.style.background = 'rgba(142,202,230,0.15)';
            cardWrap.onmouseleave = () => cardWrap.style.background = 'transparent';
            const plainText = node.content ? node.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';
            cardWrap.innerHTML = `<span style="color:var(--primary);margin-right:6px;font-size:14px;">📄</span><span style="word-break:break-all; flex:1;">${plainText || '无内容'}</span>`;
            cardWrap.onclick = (e) => { e.stopPropagation(); insertLink({ id: node.id, name: plainText || '卡片', type: 'point' }); };
            elDiv.appendChild(cardWrap);
          }
          return elDiv;
        };

        const roots = allTasks.filter(t => !t.parentId || !allTasks.some(parent => parent.id === t.parentId));
        let rootNodes = roots.length > 0 ? roots : allTasks;
        const renderedIds = new Set();
        rootNodes.forEach(t => { if (!renderedIds.has(t.id)) { renderedIds.add(t.id); listWrap.appendChild(renderNode(t, 0, false)); } });

        const loosePoints = allPoints.filter(p => !p.taskId && !p.chapterId);
        if (loosePoints.length > 0) {
          const looseWrap = document.createElement('div');
          looseWrap.innerHTML = `<div style="font-size: 12px; font-weight:bold; color: #888; padding: 12px 8px 4px; border-top: 1px dashed #ddd; margin-top: 8px;">📌 无归属卡片</div>`;
          loosePoints.forEach(p => looseWrap.appendChild(renderNode(p, 0, true)));
          listWrap.appendChild(looseWrap);
        }
        if (listWrap.children.length === 0) listWrap.appendChild(el('div', { text: '暂无数据', style: { textAlign: 'center', padding: '20px', color: '#999' } }));
      };

      const insertLink = (item) => {
        const placeholder = `[[${item.type === 'folder' ? 'folder' : 'point'}:${item.id}:${item.name}]]`;
        const targetEditor = (ctx.activeEditor === ctx.contentInput) ? ctx.contentInput : ctx.explainInput;
        targetEditor.focus();

        const sel = window.getSelection();
        let textToInsert = "";
        let isTextSelected = false;

        const currentSelection = sel.toString().trim();
        if (currentSelection && sel.rangeCount > 0 && targetEditor.contains(sel.anchorNode)) {
          textToInsert = currentSelection; isTextSelected = true;
        } else if (ctx.savedRange && !ctx.savedRange.collapsed && targetEditor.contains(ctx.savedRange.startContainer)) {
          textToInsert = ctx.savedRange.toString().trim(); isTextSelected = true;
          sel.removeAllRanges(); sel.addRange(ctx.savedRange);
        } else {
          textToInsert = item.name;
          const range = document.createRange();
          range.selectNodeContents(targetEditor);
          range.collapse(false);
          sel.removeAllRanges(); sel.addRange(range);
        }

        const linkSpan = document.createElement('span');
        linkSpan.className = 'editor-link';
        linkSpan.setAttribute('data-link', placeholder);
        linkSpan.textContent = textToInsert;
        linkSpan.style.cssText = 'color: #5C6BC0; font-size: inherit; line-height: inherit; font-weight: inherit; cursor: pointer;';

        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(linkSpan);
        range.setStartAfter(linkSpan);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);

        if (targetEditor === ctx.contentInput) ctx.form.content = ctx.contentInput.innerHTML;
        else ctx.form.explanation = ctx.explainInput.innerHTML;

        if (typeof store !== 'undefined' && store.updatePoint) store.updatePoint(ctx.entityId, { content: ctx.form.content, explanation: ctx.form.explanation });
        targetEditor.dispatchEvent(new Event('input', { bubbles: true }));

        if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
        if (targetEditor === ctx.explainInput && typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
        if (typeof ctx.queueSave === 'function') ctx.queueSave();

        mask.remove();
        if (typeof ctx.toastSuccess === 'function') ctx.toastSuccess(isTextSelected ? `已将「${textToInsert}」设为链接` : '已插入链接');
        else if (typeof toastSuccess === 'function') toastSuccess(isTextSelected ? `已将「${textToInsert}」设为链接` : '已插入链接');
      };

      searchInput.oninput = (e) => {
        searchKeyword = e.target.value.trim().toLowerCase();
        if (searchKeyword) {
          listWrap.innerHTML = '';
          const matchedTasks = allTasks.filter(t => (t.name || '').toLowerCase().includes(searchKeyword));
          const matchedPoints = allPoints.filter(p => (p.content || '').toLowerCase().includes(searchKeyword));
          matchedTasks.forEach(t => { const d = document.createElement('div'); d.style.cssText = 'padding: 8px; cursor: pointer; border-radius: 6px; font-size: 13px; font-weight: 600;'; d.innerHTML = `📁 ${t.name}`; d.onclick = () => insertLink({ id: t.id, name: t.name, type: 'folder' }); listWrap.appendChild(d); });
          matchedPoints.forEach(p => { const plainText = p.content.replace(/<[^>]+>/g, '').trim().substring(0, 30); const d = document.createElement('div'); d.style.cssText = 'padding: 8px; cursor: pointer; border-radius: 6px; font-size: 13px;'; d.innerHTML = `📄 ${plainText}`; d.onclick = () => insertLink({ id: p.id, name: plainText, type: 'point' }); listWrap.appendChild(d); });
          if (listWrap.children.length === 0) listWrap.appendChild(el('div', { text: '没有找到匹配项', style: { textAlign: 'center', padding: '20px', color: '#999' } }));
        } else { renderTree(); }
      };

      renderTree();

      box.appendChild(el('h3', { text: '插入双向链接', style: { marginBottom: '12px', fontSize: '16px' } }));
      box.appendChild(searchInput);
      box.appendChild(listWrap);

      // 底部按钮栏：管理 + 取消
      box.appendChild(el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: '⚙️ 管理连接',
          style: { flex: '1', height: '28px', minHeight: 'auto', padding: '0', fontSize: '12px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.15)' },
          onClick: (e) => {
            e.preventDefault();
            mask.remove();
            if (isNew) {
              if (typeof ctx.toastSuccess === 'function') ctx.toastSuccess('请先保存卡片，再进行关联');
              else if (typeof toastSuccess === 'function') toastSuccess('请先保存卡片，再进行关联');
              return;
            }

            // 强行同步最新数据，防止管理页面看到旧内容
            const latestContent = ctx.contentInput.tagName === 'TEXTAREA' ? ctx.contentInput.value : ctx.contentInput.innerHTML;
            store.updatePoint(ctx.entityId, { content: latestContent, explanation: ctx.explainInput.innerHTML });

            const latestPoint = store.getPoint(ctx.entityId);
            if (latestPoint) {
              if (typeof ctx.openConnectionManager === 'function') {
                ctx.openConnectionManager(latestPoint);
              } else if (typeof openConnectionManager === 'function') {
                openConnectionManager(latestPoint);
              } else {
                if (typeof toastError === 'function') toastError('未找到管理入口');
                else alert('未找到管理入口');
              }
            }
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: '取消',
          style: { flex: '1', height: '28px', minHeight: 'auto', padding: '0', fontSize: '12px' },
          onClick: () => mask.remove()
        })
      ]));

      mask.appendChild(box);
      document.body.appendChild(mask);
      setTimeout(() => searchInput.focus(), 100);
    }
  });

  // 定义完了之后，再把它塞进 ctx (此时它已经存在，不会报错)
  ctx.linkBtn = insertLinkBtn;

  // 去掉了 connectionBtn，只传入整合后的 insertLinkBtn（包含插入和管理功能）
  const tb = buildTextToolbar(ctx, [searchReplaceBtn, insertLinkBtn]);
  const toolbarWrapper = tb.wrapper;
  const explainOcrBtn = tb.explainOcrBtn;
  const closeToolbarPanels = tb.closePanels;

  // 工具栏作为独立一行放在「基本信息」板块底部（带顶部分隔线）
  if (toolbarWrapper) {
    toolbarWrapper.style.cssText += 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;width:100%;margin-top:6px;margin-bottom:0;border:1px solid #eee;border-radius:8px;padding:6px;background:var(--bg);box-sizing:border-box;';
  }

  // 最终组装
  const explainRow = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', width: '100%' } }, [
    explainInput,
    // 平板/手机上直接隐藏此按钮
    isMobile ? null : attachSpeechButton(explainInput),
    explainOcrBtn
  ]);


  const difficultyBtns = [];
  const difficultyRow = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
    Array.from({ length: 10 }, (_, i) => {
      const val = i + 1;
      const btn = el('button', {
        class: `btn btn-sm ${form.difficulty === val ? 'btn-primary' : 'btn-ghost'}`,
        text: String(val),
        style: { minWidth: '36px', padding: '4px 8px' },
        onClick: () => {
          form.difficulty = val;
          difficultyBtns.forEach((b, idx) => {
            b.className = `btn btn-sm ${idx + 1 === val ? 'btn-primary' : 'btn-ghost'}`;
          });
          queueSave();
        },
      });
      difficultyBtns.push(btn);
      return btn;
    })
  );

  const errorBtn = el('button', {
    class: `btn btn-sm ${form.isErrorProne ? 'btn-danger' : 'btn-ghost'}`,
    text: form.isErrorProne ? '❗ 易错' : '标记易错',
    style: { minHeight: '32px', padding: '4px 10px', fontSize: '13px' },
    onClick: () => {
      form.isErrorProne = !form.isErrorProne;
      errorBtn.className = `btn btn-sm ${form.isErrorProne ? 'btn-danger' : 'btn-ghost'}`;
      errorBtn.textContent = form.isErrorProne ? '❗ 易错' : '标记易错';
      queueSave();
    },
  });

  let showManual = !!(original.manualReviewCount || original.manualNextReviewAt);

  const manualRow = el('div', {
    class: 'field-row',
    style: { marginTop: '12px', display: showManual ? 'flex' : 'none' },
  }, [
    el('div', { class: 'field' }, [
      el('label', { text: '已背遍数' }),
      el('input', {
        type: 'number', min: '0', value: String(form.reviewCount),
        onInput: e => { form.reviewCount = Number(e.target.value); form.manualReviewCount = true; queueSave(); },
      }),
    ]),
    el('div', { class: 'field' }, [
      el('label', { text: '下次复习日期' }),
      el('input', {
        type: 'date',
        value: form.nextReviewAt ? new Date(form.nextReviewAt).toISOString().slice(0, 10) : '',
        onInput: e => { form.nextReviewAt = e.target.value ? new Date(e.target.value).toISOString() : ''; form.manualNextReviewAt = true; queueSave(); },
      }),
    ]),
  ]);

  const manualBtn = el('button', {
    class: 'btn btn-sm btn-ghost',
    text: showManual ? '隐藏手动设置' : '手动设置遍数/日期',
    onClick: () => {
      showManual = !showManual;
      manualBtn.textContent = showManual ? '隐藏手动设置' : '手动设置遍数/日期';
      manualRow.style.display = showManual ? 'flex' : 'none';
    },
  });

  // 然后才是加载
  const draft = loadDraft('point', entityId);
  if (draft && hasChanges(original, draft.data)) {
    setTimeout(async () => {
      // 在弹窗的返回结果里加入 'cancel'，如果用户点了取消，直接杀掉草稿
      const restore = await confirmBox({
        title: '恢复草稿',
        message: '检测到未保存的草稿，是否恢复？',
        confirmText: '恢复',
        cancelText: '取消' // 这里改了名字
      });

      // 不管用户选了什么（恢复、放弃、取消），立刻清空草稿、锁死标记
      isDraftResolved = true;
      clearDraft('point', entityId);
      draftRejected = !restore; // 用户没选“恢复”就算拒绝

      if (restore) {
        // 恢复数据逻辑
        form = { ...form, ...draft.data };

        // 1. 洗内容区
        const rawContent = form.content || '';
        contentInput.innerHTML = formatTextLinks(rawContent);
        form.content = contentInput.innerHTML; // 同步更新 form，确保保存的是带外壳的
        draftBase = { ...form }; // 内容同步后立刻刷新基准
        hydrateExplainImgs(rawContent).then(h => {
          if (!contentInput.isConnected) return;
          contentInput.innerHTML = formatTextLinks(h);
          form.content = contentInput.innerHTML;
          draftBase = { ...form };
        }).catch(() => { });

        // 2. 洗解释区
        hydrateExplainImgs(form.explanation || '').then(h => {
          explainInput.innerHTML = formatTextLinks(h);
          form.explanation = explainInput.innerHTML;
          draftBase = { ...form }; // 异步解释同步完成后再次刷新基准
        });
        difficultyBtns.forEach((b, idx) => {
          b.className = `btn btn-sm ${idx + 1 === form.difficulty ? 'btn-primary' : 'btn-ghost'}`;
        });
        errorBtn.className = `btn btn-sm ${form.isErrorProne ? 'btn-danger' : 'btn-ghost'}`;
        errorBtn.textContent = form.isErrorProne ? '❗ 易错' : '标记易错';
        if (form.manualReviewCount || form.manualNextReviewAt) {
          showManual = true;
          manualRow.style.display = 'flex';
          manualBtn.textContent = '隐藏手动设置';
        }
        draftBase = { ...form }; // 恢复完成后基准=当前表单，无新改动离开就不再写草稿
      } else {
        // 如果点了取消或放弃，把表单恢复成原始状态
        form.content = original ? original.content : '';
        form.explanation = original ? original.explanation : '';

        if (contentInput) {
          const html = form.content || '';
          contentInput.innerHTML = formatTextLinks(html);
          form.content = contentInput.innerHTML;
          hydrateExplainImgs(html).then(h => {
            if (!contentInput.isConnected) return;
            contentInput.innerHTML = formatTextLinks(h);
            form.content = contentInput.innerHTML;
          }).catch(() => { });
        }
        if (explainInput) {
          explainInput.innerHTML = formatTextLinks(form.explanation);
          form.explanation = explainInput.innerHTML;
        }
        draftBase = { ...form }; // 放弃后基准与表单一致，pending定时器不会再写回
      }
    }, 300);
  }

  const status = el('div', { class: 'save-status' });
  function setStatus(text, type = '') { status.textContent = text ? `● ${text}` : ''; status.className = 'save-status ' + type; }

  function makeSection(title, children) {
    let collapsed = false;

    // 内容区：默认折叠，展开时留一点点边距即可
    const body = el('div', {
      style: { padding: '0 12px 8px', display: 'none' }
    }, children);

    const arrow = el('span', {
      text: '▸',
      style: { fontSize: '10px', color: '#888', transition: 'transform 0.2s' }
    });

    const head = el('div', {
      // 彻底抛弃 'section-head' 类，完全手写极简样式
      style: {
        padding: '6px 12px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        cursor: 'pointer',
        fontWeight: '600',
        fontSize: '13px',
        background: 'var(--card)',
        borderRadius: '6px',
        userSelect: 'none'
      },
      onClick: () => {
        collapsed = !collapsed;
        body.style.display = collapsed ? 'none' : 'block';
        arrow.textContent = collapsed ? '▸' : '▾';
      }
    }, [
      el('span', { text: title }),
      arrow
    ]);

    // 外层容器：彻底抛弃 'section' 类，清空所有大边距和阴影
    return el('div', {
      style: { marginBottom: '4px', border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', overflow: 'hidden' }
    }, [head, body]);
  }

  // ============ 归档选择区 ============
  let isFolderCollapsed = localStorage.getItem('kg_folder_selector_collapsed') !== 'false';

  // 干掉 class: 'section'，彻底清除外部大边距；marginBottom 缩到 8px
  const folderSection = el('div', { style: { background: 'rgba(142, 202, 230, 0.05)', marginBottom: '8px', borderRadius: '6px', border: '1px solid rgba(142, 202, 230, 0.2)', overflow: 'hidden' } });

  function renderFolderSelector() {
    folderSection.innerHTML = '';

    // 头部强行锁死高度，去除所有 padding 干扰
    const header = el('div', {
      // 去掉了 class: 'section-head'，防止被全局 CSS 撑大
      style: { padding: '0 10px', height: '28px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', lineHeight: '1.2' },
      onClick: () => {
        isFolderCollapsed = !isFolderCollapsed;
        localStorage.setItem('kg_folder_selector_collapsed', isFolderCollapsed);
        renderFolderSelector();
      }
    }, [
      el('span', { text: '📁 归属文件夹', style: { fontWeight: '500', fontSize: '12px', color: 'var(--primary-dark)' } }),
      el('span', { text: isFolderCollapsed ? '▸' : '▾', style: { color: 'var(--text-2)', fontSize: '11px' } })
    ]);

    folderSection.appendChild(header);

    if (isFolderCollapsed) return; // 折叠就直接结束

    // 展开后的内容（内边距大幅缩小）
    const body = el('div', { style: { padding: '8px 12px', borderTop: '1px solid rgba(0,0,0,.05)' } });

    const currentTask = currentTaskId ? store.getTask(currentTaskId) : null;
    const infoRow = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '8px' } });

    if (currentTask) {
      const parentTask = currentTask.parentId ? store.getTask(currentTask.parentId) : null;
      const pathText = parentTask ? `${parentTask.name} / ${currentTask.name}` : currentTask.name;
      infoRow.appendChild(el('span', {
        style: { fontSize: '13px', fontWeight: '600', color: 'var(--primary-dark)' },
        text: `📁 ${pathText}`
      }));
    } else {
      infoRow.appendChild(el('span', {
        style: { fontSize: '12px', color: 'var(--text-2)' },
        text: '📄 散落卡片 (未分类)'
      }));
    }
    body.appendChild(infoRow);

    const actionRow = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '+ 新建文件夹并归入', style: { fontSize: '12px', padding: '0 8px', height: '26px', minHeight: 'auto' },
        onClick: () => {
          const folderName = prompt('新建文件夹名称：');
          if (!folderName || !folderName.trim()) return;
          let finalName = folderName.trim();
          const allTasks = store.getTasks() || [];
          let counter = 1;
          let baseName = finalName;
          while (allTasks.some(t => t.name === finalName && !t.deletedAt)) {
            finalName = `${baseName} (${counter})`;
            counter++;
          }
          const newTask = store.createTask({ name: finalName });
          currentTaskId = newTask.id;
          // 同步 hash，让 goBack 永远读到最新归属
          try {
            const base = location.hash.split('?')[0] || `#/edit-point/${params.id || 'new'}`;
            history.replaceState(null, '', `${base}?taskId=${newTask.id}`);
          } catch (e) { }
          if (params.id && !isNew) {
            store.updatePoint(params.id, { taskId: newTask.id, chapterId: newTask.id });
          }
          toastSuccess(`文件夹「${finalName}」已创建，并关联当前卡片`);
          renderFolderSelector();
          const pt = store.getPoint(params.id);
          if (pt && pt.imageIds && pt.imageIds.length > 0) {
            Promise.all(pt.imageIds.map(id => dbGet('images', id))).then(async recs => {
              for (const rec of recs) {
                if (rec) { rec.group = finalName; await dbPut('images', rec); }
              }
            });
          }
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🔍 选择已有文件夹', style: { fontSize: '12px', padding: '0 8px', height: '26px', minHeight: 'auto' },
        onClick: () => {
          openFolderSelectModal((selectedChapterId) => {
            chapterId = selectedChapterId;
            currentTaskId = selectedChapterId;  // 同步全局变量，保持唯一真相源

            // 同步 hash 的 taskId，让 goBack 永远读到最新归属
            try {
              const base = location.hash.split('?')[0] || `#/edit-point/${params.id || 'new'}`;
              if (selectedChapterId) {
                history.replaceState(null, '', `${base}?taskId=${selectedChapterId}`);
              } else {
                // 用户选了个空（理论上不该发生，但兜底）
                history.replaceState(null, '', base);
              }
            } catch (e) {
              console.warn('[folderSelector] replaceState 失败', e);
            }

            renderFolderSelector();
            toastSuccess('已切换归属文件夹');
          });
        }
      }),
      (currentTask) ? el('button', {
        class: 'btn btn-sm btn-ghost', text: '📤 移出文件夹', style: { fontSize: '12px', padding: '0 8px', height: '26px', minHeight: 'auto', color: 'var(--danger)' },
        onClick: () => {
          chapterId = null;
          currentTaskId = null;  // 同步全局变量，防止 goBack fallback 读旧值

          // 从 hash 中删掉 taskId，让 goBack 走「无归属 → 回首页」分支
          try {
            const base = location.hash.split('?')[0] || `#/edit-point/${params.id || 'new'}`;
            history.replaceState(null, '', base);
          } catch (e) {
            console.warn('[folderSelector] replaceState 失败', e);
          }

          renderFolderSelector();
          toastSuccess('已移出，保存后回到首页散落区');
        }
      }) : null,
    ]);

    body.appendChild(actionRow);
    folderSection.appendChild(body);
  }

  renderFolderSelector();
  view.appendChild(folderSection);


  const basicSection = el('div', { style: { border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', marginBottom: '4px', overflow: 'hidden' } });
  function renderBasicSection() {
    basicSection.innerHTML = '';

    // 外层容器：与下方各板块一致的圆角卡片
    basicSection.style.cssText = 'border:1px solid rgba(0,0,0,0.05);border-radius:6px;margin-bottom:4px;overflow:hidden;';

    // 头部：标题 + 折叠箭头（与图文附件等板块样式一致）
    basicSection.appendChild(el('div', {
      style: {
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '6px 12px',
        fontSize: '13px',
        fontWeight: '600',
        background: 'var(--card)',
        borderBottom: isInfoCollapsed ? 'none' : '1px solid rgba(0,0,0,0.05)'
      },
      onClick: (e) => {
        if (e.target.tagName === 'BUTTON' || e.target.closest('button')) return;
        isInfoCollapsed = !isInfoCollapsed;
        renderBasicSection();
      }
    }, [
      el('span', { text: '\u57fa\u672c\u4fe1\u606f' }),
      el('span', { text: isInfoCollapsed ? '\u25b8' : '\u25be', style: { fontSize: '10px', color: 'var(--text-2)' } })
    ]));

    if (!isInfoCollapsed) {
      // 内容与解释的折叠状态
      if (typeof window.__contentCollapsed === 'undefined') window.__contentCollapsed = false;
      if (typeof window.__explainCollapsed === 'undefined') window.__explainCollapsed = false;

      // 通用操作按钮组（互换 / 移动）
      const createFieldActions = (inputEl, otherInputEl, isContent) => {
        return el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
          // 1. 互换按钮
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '🔄内容互换', title: '内容互换',
            style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '12px', color: 'var(--primary)' },
            onClick: async (e) => {
              e.preventDefault();

              // 确认弹窗
              const confirm = await confirmBox({
                title: '内容互换',
                message: '确定要将“内容区”和“解释区”的文字互换吗？'
              });
              if (!confirm) return;

              const temp = inputEl.innerHTML;
              inputEl.innerHTML = otherInputEl.innerHTML;
              otherInputEl.innerHTML = temp;

              if (isContent) {
                form.content = inputEl.innerHTML;
                form.explanation = otherInputEl.innerHTML;
              } else {
                form.explanation = inputEl.innerHTML;
                form.content = otherInputEl.innerHTML;
              }
              queueSave();
              if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
              toastSuccess('已互换内容');
            }
          }),
          // 2. 移过去按钮
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '↪️移动到另一边', title: '移动到另一边',
            style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '12px', color: 'var(--primary)' },
            onClick: async (e) => {
              e.preventDefault();
              const currentHtml = inputEl.innerHTML.trim();
              if (!currentHtml) return toastError('当前内容为空');

              // 确认弹窗
              const confirm = await confirmBox({
                title: '移动到另一边',
                message: '确定要将当前内容移动到另一边吗？'
              });
              if (!confirm) return;

              const otherHtml = otherInputEl.innerHTML;
              otherInputEl.innerHTML = otherHtml ? otherHtml + '<br>' + currentHtml : currentHtml;
              inputEl.innerHTML = '';

              if (isContent) {
                form.content = '';
                form.explanation = otherInputEl.innerHTML;
              } else {
                form.explanation = '';
                form.content = otherInputEl.innerHTML;
              }
              queueSave();
              if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal();
              toastSuccess('已移动到另一边');
            }
          })
        ]);
      };

      // 1. 内容区 Label + 按钮
      const contentLabelRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
        el('label', { text: '内容', style: { marginBottom: '0' } }),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
          createFieldActions(contentInput, explainInput, true),
          el('button', {
            class: 'btn btn-sm btn-ghost',
            style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '14px', color: 'var(--text-2)' },
            text: window.__contentCollapsed ? '▾' : '▴',
            onClick: (e) => {
              e.preventDefault();
              window.__contentCollapsed = !window.__contentCollapsed;
              renderBasicSection();
            }
          })
        ])
      ]);

      // 2. 解释区 Label + 按钮
      const explainLabelRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
        el('label', { text: '文字解释', style: { marginBottom: '0' } }),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
          createFieldActions(explainInput, contentInput, false),
          el('button', {
            class: 'btn btn-sm btn-ghost',
            style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '14px', color: 'var(--text-2)' },
            text: window.__explainCollapsed ? '▾' : '▴',
            onClick: (e) => {
              e.preventDefault();
              window.__explainCollapsed = !window.__explainCollapsed;
              renderBasicSection();
            }
          })
        ])
      ]);

      // 3. 根据折叠状态决定是否渲染输入框
      const bodyChildren = [
        el('div', { class: 'field' }, [
          contentLabelRow,
          window.__contentCollapsed ? null : contentRow
        ]),
        el('div', { class: 'field' }, [
          explainLabelRow,
          window.__explainCollapsed ? null : explainRow
        ]),
      ];

      // 工具栏紧贴「文字解释」字段下方，且仅插入一次
      if (toolbarWrapper && !window.__explainCollapsed) bodyChildren.push(toolbarWrapper);

      basicSection.appendChild(el('div', { class: 'section-body', style: { padding: '8px 12px 4px', boxSizing: 'border-box' } }, bodyChildren));
    }
  }

  renderBasicSection();
  view.appendChild(basicSection);


  // ==================== 搜索/替换功能 ====================
  function openSearchReplaceModal() {
    const mask = el('div', { style: { position: 'fixed', inset: 0, zIndex: 999998 } });
    const panel = el('div', {
      class: 'edit-point-panel',
      style: {
        position: 'fixed', top: '0', left: '0', background: 'var(--card)', padding: '12px',
        borderRadius: '12px', boxShadow: '0 10px 40px rgba(0,0,0,0.15)', zIndex: 999999,
        width: '95%', maxWidth: '440px', display: 'flex', flexDirection: 'column', gap: '8px',
        border: '1px solid rgba(0,0,0,0.08)', maxHeight: '90vh', overflowY: 'auto'
      }
    });

    // 拖拽逻辑
    let isDragging = false, startX = 0, startY = 0, panelX = 0, panelY = 0;
    const header = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'move' },
      onPointerDown: (e) => {
        if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT') return;
        isDragging = true; startX = e.clientX - panelX; startY = e.clientY - panelY;
        panel.setPointerCapture(e.pointerId);
      },
      onPointerMove: (e) => {
        if (!isDragging) return;
        panelX = e.clientX - startX; panelY = e.clientY - startY;
        panel.style.transform = `translate(${panelX}px, ${panelY}px)`;
      },
      onPointerUp: (e) => { isDragging = false; panel.releasePointerCapture(e.pointerId); }
    }, [
      el('h3', { text: '🔍 搜索与替换', style: { margin: 0, fontSize: '15px', userSelect: 'none' } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '✖', onClick: () => { clearHighlight(); panel.remove(); mask.remove(); } })
    ]);

    const searchInput = el('input', {
      type: 'text', placeholder: '查找内容...',
      style: { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #ccc', outline: 'none', boxSizing: 'border-box', fontSize: '13px' }
    });

    // ================= 历史记录 =================
    let searchHistory = JSON.parse(localStorage.getItem('kg_search_history') || '[]');
    let historyExpanded = false;
    let historyManageMode = false;
    let selectedHistory = new Set();

    const historyContainer = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
    const historyList = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } });

    const renderHistory = () => {
      historyContainer.innerHTML = '';
      if (searchHistory.length === 0) return;

      // 头部：展收控制
      const historyHeader = el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', cursor: 'pointer', paddingBottom: '2px', userSelect: 'none' },
        onClick: () => { historyExpanded = !historyExpanded; renderHistory(); }
      }, [
        el('span', { text: `历史记录 (${searchHistory.length})` }),
        el('span', { text: historyExpanded ? '▾' : '▸' })
      ]);
      historyContainer.appendChild(historyHeader);

      if (historyExpanded) {
        const hToolbar = el('div', { style: { display: 'flex', gap: '4px', marginBottom: '6px', flexWrap: 'wrap' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost',
            text: historyManageMode ? '完成' : '管理',
            style: { fontSize: '10px', padding: '0 6px', height: '22px', minHeight: 'auto', background: 'var(--bg)' },
            onClick: (e) => { e.stopPropagation(); historyManageMode = !historyManageMode; selectedHistory.clear(); renderHistory(); }
          }),
          historyManageMode ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '全选',
            style: { fontSize: '10px', padding: '0 6px', height: '22px', minHeight: 'auto', background: 'var(--bg)' },
            onClick: (e) => { e.stopPropagation(); searchHistory.forEach(h => selectedHistory.add(h)); renderHistory(); }
          }) : null,
          historyManageMode ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '全不选',
            style: { fontSize: '10px', padding: '0 6px', height: '22px', minHeight: 'auto', background: 'var(--bg)' },
            onClick: (e) => { e.stopPropagation(); selectedHistory.clear(); renderHistory(); }
          }) : null,
          historyManageMode ? el('button', {
            class: 'btn btn-sm btn-danger', text: `删除(${selectedHistory.size})`,
            style: { fontSize: '10px', padding: '0 6px', height: '22px', minHeight: 'auto' },
            onClick: (e) => {
              e.stopPropagation();
              if (selectedHistory.size === 0) return;
              searchHistory = searchHistory.filter(h => !selectedHistory.has(h));
              localStorage.setItem('kg_search_history', JSON.stringify(searchHistory));
              selectedHistory.clear();
              if (searchHistory.length === 0) historyManageMode = false;
              renderHistory();
            }
          }) : null
        ]);
        historyContainer.appendChild(hToolbar);

        historyList.innerHTML = '';
        searchHistory.forEach(kw => {
          const isSel = selectedHistory.has(kw);
          historyList.appendChild(el('span', {
            class: 'tape-chip', text: kw,
            style: {
              fontSize: '11px', padding: '4px 10px', cursor: 'pointer',
              background: isSel ? 'rgba(239,71,111,0.1)' : 'var(--bg)',
              border: isSel ? '1px solid var(--danger)' : '1px solid rgba(0,0,0,.05)',
              color: isSel ? 'var(--danger)' : 'var(--text)',
              borderRadius: '20px'
            },
            onClick: (e) => {
              if (historyManageMode) {
                if (isSel) selectedHistory.delete(kw); else selectedHistory.add(kw);
                renderHistory();
              } else {
                searchInput.value = kw;
                searchIndex = 1;
                doSearch(false);
                historyExpanded = false;
                renderHistory();
              }
            }
          }));
        });
        historyContainer.appendChild(historyList);
      }
    };

    // ================= 选项配置 =================
    const replaceInput = el('input', {
      type: 'text', placeholder: '替换为...',
      style: { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #ccc', outline: 'none', boxSizing: 'border-box', fontSize: '13px' }
    });

    let targetScope = 'content';
    let isCaseSensitive = false;
    let isWholeWord = false;

    const optionRow = el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '12px', alignItems: 'center' } }, [
      el('label', { style: { cursor: 'pointer', display: 'flex', gap: '4px' } }, [
        el('input', { type: 'checkbox', onChange: (e) => { isCaseSensitive = e.target.checked; doSearch(false); } }), '区分大小写'
      ]),
      el('label', { style: { cursor: 'pointer', display: 'flex', gap: '4px' } }, [
        el('input', { type: 'checkbox', onChange: (e) => { isWholeWord = e.target.checked; doSearch(false); } }), '全词匹配'
      ])
    ]);

    const scopeRow = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '12px' } }, [
      el('label', { style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' } }, [
        el('input', { type: 'radio', name: 'search-scope', value: 'content', checked: true, onChange: (e) => { targetScope = e.target.value; renderGlobalList(); } }), '当前内容'
      ]),
      el('label', { style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' } }, [
        el('input', { type: 'radio', name: 'search-scope', value: 'both', onChange: (e) => { targetScope = e.target.value; renderGlobalList(); } }), '内容+解释'
      ]),
      el('label', { style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--primary-dark)', fontWeight: '600' } }, [
        el('input', { type: 'radio', name: 'search-scope', value: 'global', onChange: (e) => { targetScope = e.target.value; doSearch(false); } }), '🌍 全局资料库'
      ])
    ]);

    // ================= 历史栈 =================
    const undoBtn = el('button', { class: 'btn btn-sm btn-ghost', text: '↶', onClick: () => doUndo(), style: { fontSize: '14px', padding: '2px 6px' } });
    const redoBtn = el('button', { class: 'btn btn-sm btn-ghost', text: '↷', onClick: () => doRedo(), style: { fontSize: '14px', padding: '2px 6px' } });
    let historyStack = [], historyIndex = -1;
    const updateUndoRedoState = () => {
      if (!undoBtn || !redoBtn) return;
      undoBtn.style.opacity = historyIndex > 0 ? '1' : '0.4';
      redoBtn.style.opacity = historyIndex < historyStack.length - 1 ? '1' : '0.4';
    };
    const pushHistory = () => {
      const state = { content: contentInput.tagName === 'TEXTAREA' ? contentInput.value : contentInput.innerHTML, explanation: explainInput.innerHTML };
      if (historyIndex >= 0 && JSON.stringify(historyStack[historyIndex]) === JSON.stringify(state)) return;
      historyStack = historyStack.slice(0, historyIndex + 1);
      historyStack.push(state); historyIndex++;
      if (historyStack.length > 20) { historyStack.shift(); historyIndex--; }
      updateUndoRedoState();
    };
    const applyState = (state) => {
      if (contentInput.tagName === 'TEXTAREA') contentInput.value = state.content; else contentInput.innerHTML = state.content;
      form.content = contentInput.value || contentInput.innerHTML;
      explainInput.innerHTML = state.explanation; form.explanation = state.explanation;
      queueSave();
    };
    const doUndo = () => { if (historyIndex > 0) { historyIndex--; applyState(historyStack[historyIndex]); updateUndoRedoState(); } };
    const doRedo = () => { if (historyIndex < historyStack.length - 1) { historyIndex++; applyState(historyStack[historyIndex]); updateUndoRedoState(); } };
    pushHistory();

    // ================= 核心正则 =================
    let searchIndex = -1, currentMark = null, globalMatches = [];

    const buildRegex = (kw) => {
      let pattern = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (isWholeWord) pattern = `\\b${pattern}\\b`;
      return new RegExp(`(${pattern})`, isCaseSensitive ? 'g' : 'gi');
    };

    const clearHighlight = () => {
      const clean = (domNode) => {
        if (domNode && domNode.isContentEditable) {
          domNode.querySelectorAll('mark.search-highlight').forEach(m => {
            const parent = m.parentNode;
            while (m.firstChild) parent.insertBefore(m.firstChild, m);
            parent.removeChild(m);
          });
        }
      };
      clean(contentInput); clean(explainInput);
      if (contentInput.isContentEditable) form.content = contentInput.innerHTML;
      if (explainInput) form.explanation = explainInput.innerHTML;
      currentMark = null; globalMatches = [];
    };

    const highlightRichText = (domNode, keyword, isAll) => {
      if (!domNode || !domNode.isContentEditable) return 0;
      const regex = buildRegex(keyword);
      const walker = document.createTreeWalker(domNode, NodeFilter.SHOW_TEXT, null, false);
      const textNodes = []; let node;
      while (node = walker.nextNode()) {
        if (regex.test(node.textContent)) { textNodes.push(node); regex.lastIndex = 0; }
      }

      let count = 0;
      textNodes.forEach(textNode => {
        const text = textNode.textContent;
        const parts = text.split(regex);
        if (parts.length > 1) {
          const fragment = document.createDocumentFragment();
          parts.forEach(part => {
            if (regex.test(part) && part.length > 0) {
              count++;
              const shouldHighlight = isAll || (count === searchIndex);
              if (shouldHighlight) {
                const mark = document.createElement('mark');
                mark.className = 'search-highlight';
                mark.style.cssText = 'background-color: #FFD166; color: #2B2D42; border-radius: 2px; padding: 0 2px; transition: background 0.2s;';
                mark.textContent = part;
                fragment.appendChild(mark);
                if (!isAll && !currentMark) {
                  currentMark = mark;
                  setTimeout(() => { mark.scrollIntoView({ behavior: 'smooth', block: 'center' }); mark.style.backgroundColor = '#FF9F1C'; }, 50);
                }
              } else {
                fragment.appendChild(document.createTextNode(part));
              }
            } else {
              if (part.length > 0) fragment.appendChild(document.createTextNode(part));
            }
          });
          textNode.parentNode.replaceChild(fragment, textNode);
        }
      });
      return count;
    };

    const doSearch = (findAll = false) => {
      const keyword = searchInput.value.trim();
      if (!keyword) return;

      if (findAll) searchIndex = -1;
      clearHighlight();

      if (!searchHistory.includes(keyword)) {
        searchHistory.unshift(keyword);
        searchHistory = searchHistory.slice(0, 10);
        localStorage.setItem('kg_search_history', JSON.stringify(searchHistory));
        renderHistory();
      }

      let totalCount = 0;

      if (targetScope === 'global') {
        const allPoints = store.getPoints();
        const regex = buildRegex(keyword);
        allPoints.forEach(p => {
          if (p.id === params.id) return;
          const contentMatches = (p.content.match(regex) || []).length;
          const expMatches = (p.explanation || '').match(regex) || [];
          if (contentMatches > 0 || expMatches.length > 0) {
            globalMatches.push({ id: p.id, content: p.content, explanation: p.explanation, count: contentMatches + expMatches.length });
            totalCount += contentMatches + expMatches.length;
          }
        });
        renderGlobalList();
        return;
      }

      const highlightSingle = (domNode, isContent) => {
        if (!domNode) return;
        if (isContent && domNode.tagName === 'TEXTAREA') {
          const regex = buildRegex(keyword);
          const matches = domNode.value.match(regex);
          if (matches) {
            totalCount += matches.length;
            if (!findAll && searchIndex === 1) {
              const pos = domNode.value.search(regex);
              if (pos !== -1) { domNode.focus(); domNode.setSelectionRange(pos, pos + keyword.length); }
            }
          }
        } else if (domNode.isContentEditable) {
          totalCount += highlightRichText(domNode, keyword, findAll);
        }
      };

      if (targetScope === 'both') { highlightSingle(contentInput, true); highlightSingle(explainInput, false); }
      else if (targetScope === 'content') { highlightSingle(contentInput, true); }
      else if (targetScope === 'explanation') { highlightSingle(explainInput, false); }

      if (contentInput.isContentEditable) form.content = contentInput.innerHTML;
      if (explainInput) form.explanation = explainInput.innerHTML;

      if (totalCount > 0 && !findAll) {
        toastSuccess(`找到第 ${searchIndex} / ${totalCount} 处`);
      }
    };

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { searchIndex = 1; doSearch(false); }, 400);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        searchIndex = e.shiftKey ? Math.max(1, searchIndex - 1) : searchIndex + 1;
        doSearch(false);
      }
    });

    // ================= 全局结果与操作 =================
    const globalListContainer = el('div', { style: { display: 'none', flexDirection: 'column', gap: '8px', maxHeight: '250px', overflowY: 'auto', borderTop: '1px dashed rgba(0,0,0,0.1)', paddingTop: '8px' } });
    let selectedGlobalIds = new Set();

    function renderGlobalList() {
      if (targetScope !== 'global' || globalMatches.length === 0) {
        globalListContainer.style.display = 'none';
        return;
      }
      globalListContainer.style.display = 'flex';
      globalListContainer.innerHTML = '';

      globalListContainer.appendChild(el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px', alignItems: 'center' } }, [
        el('span', { text: `找到 ${globalMatches.length} 张卡片:`, style: { fontSize: '12px', fontWeight: '600', flex: '1' } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '2px 6px' }, onClick: () => { globalMatches.forEach(m => selectedGlobalIds.add(m.id)); renderGlobalList(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '11px', padding: '2px 6px' }, onClick: () => { selectedGlobalIds.clear(); renderGlobalList(); } }),
        el('button', { class: 'btn btn-sm btn-danger', text: '全部替换', style: { fontSize: '11px', padding: '2px 6px' }, onClick: doReplaceAll })
      ]));

      globalMatches.forEach(m => {
        const isSel = selectedGlobalIds.has(m.id);
        globalListContainer.appendChild(el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px', background: isSel ? 'rgba(239,71,111,0.05)' : 'var(--bg)', borderRadius: '6px', cursor: 'pointer' },
          onClick: (e) => { if (e.target.tagName === 'BUTTON') return; if (isSel) selectedGlobalIds.delete(m.id); else selectedGlobalIds.add(m.id); renderGlobalList(); }
        }, [
          el('input', { type: 'checkbox', checked: isSel, style: { pointerEvents: 'none', width: '14px', height: '14px' } }),
          el('div', { style: { flex: '1', overflow: 'hidden' } }, [
            el('div', { text: m.content.replace(/<[^>]+>/g, '').slice(0, 30) + '...', style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }),
            el('div', { text: `匹配 ${m.count} 处`, style: { fontSize: '10px', color: 'var(--text-2)' } })
          ]),
          el('button', { class: 'btn btn-sm btn-ghost', text: '🚀 前往', style: { flexShrink: '0', padding: '2px 6px', fontSize: '11px' }, onClick: (e) => { e.preventDefault(); e.stopPropagation(); clearHighlight(); panel.remove(); mask.remove(); window.location.hash = `#/edit-point/${m.id}?highlight=${encodeURIComponent(searchInput.value)}`; } })
        ]));
      });
    }

    // ================= 替换逻辑 =================
    const doReplaceCurrent = () => {
      if (targetScope === 'global') return toastError('全局模式下不支持单点替换');
      if (!currentMark) return toastError('请先点击查找定位');
      pushHistory();
      const replacement = replaceInput.value;
      const textNode = document.createTextNode(replacement);
      currentMark.parentNode.replaceChild(textNode, currentMark);
      if (contentInput.isContentEditable && contentInput.contains(textNode)) form.content = contentInput.innerHTML;
      if (explainInput.contains(textNode)) form.explanation = explainInput.innerHTML;
      queueSave();
      toastSuccess('已替换当前处');
      setTimeout(() => { searchIndex++; doSearch(false); }, 100);
    };

    const doReplaceAll = async () => {
      const keyword = searchInput.value.trim();
      const replacement = replaceInput.value;
      if (!keyword) return toastError('请输入查找内容');

      const confirmMsg = targetScope === 'global' ? `确定要在整个资料库中，把「${keyword}」全部替换为「${replacement}」吗？` : `确定要将所有的「${keyword}」替换为「${replacement}」吗？`;
      const confirm = await new Promise(resolve => {
        const cMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
        const cBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', textAlign: 'center' } }, [
          el('h3', { text: '确认替换' }),
          el('p', { text: confirmMsg, style: { whiteSpace: 'pre-wrap', fontSize: '13px' } }),
          el('div', { class: 'confirm-actions', style: { justifyContent: 'center', marginTop: '16px' } }, [
            el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { cMask.remove(); resolve(false); } }),
            el('button', { class: 'btn btn-danger', text: '确认替换', onClick: () => { cMask.remove(); resolve(true); } })
          ])
        ]);
        cMask.appendChild(cBox); document.body.appendChild(cMask);
      });
      if (!confirm) return;

      const regex = buildRegex(keyword);
      if (targetScope === 'global') {
        let count = 0;
        store.getPoints().forEach(p => {
          if (p.content.includes(keyword) || p.explanation.includes(keyword)) {
            const newContent = p.content.replace(regex, replacement);
            const newExp = (p.explanation || '').replace(regex, replacement);
            store.updatePoint(p.id, { content: newContent, explanation: newExp });
            count++;
          }
        });
        toastSuccess(`全站共更新 ${count} 张卡片`);
        renderGlobalList();
        return;
      }

      clearHighlight();
      pushHistory();

      let replacedCount = 0;
      const replaceText = (html) => {
        if (!html) return html;
        const count = (html.match(regex) || []).length;
        replacedCount += count;
        return html.replace(regex, replacement);
      };

      if (targetScope === 'content' || targetScope === 'both') {
        if (contentInput.tagName === 'TEXTAREA') { contentInput.value = replaceText(contentInput.value); form.content = contentInput.value; }
        else { contentInput.innerHTML = replaceText(contentInput.innerHTML); form.content = contentInput.innerHTML; }
      }
      if (targetScope === 'explanation' || targetScope === 'both') {
        explainInput.innerHTML = replaceText(explainInput.innerHTML);
        form.explanation = explainInput.innerHTML;
      }

      if (replacedCount > 0) { toastSuccess(`成功替换 ${replacedCount} 处`); queueSave(); searchIndex = -1; }
      else { toastError('没有找到可替换的内容'); historyStack.pop(); historyIndex--; updateUndoRedoState(); }
    };

    // ================= 底部按钮组 =================
    const actionRow = el('div', { style: { display: 'flex', gap: '6px', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap', borderTop: '1px dashed rgba(0,0,0,0.1)', paddingTop: '8px' } }, [
      el('div', { style: { display: 'flex', gap: '4px' } }, [undoBtn, redoBtn]),
      el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end', flex: '1' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '查找全部', style: { fontSize: '12px', padding: '4px 8px' }, onClick: () => { searchIndex = -1; doSearch(true); } }),
        el('button', { class: 'btn btn-sm btn-primary', text: '下一处', style: { fontSize: '12px', padding: '4px 8px' }, onClick: () => { searchIndex++; doSearch(false); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '替换', style: { fontSize: '12px', padding: '4px 8px', color: 'var(--primary-dark)' }, onClick: doReplaceCurrent }),
        el('button', { class: 'btn btn-sm btn-danger', text: '全部替换', style: { fontSize: '12px', padding: '4px 8px' }, onClick: doReplaceAll }),
      ])
    ]);

    // 组装面板
    panel.appendChild(header);
    panel.appendChild(scopeRow);
    panel.appendChild(optionRow);
    panel.appendChild(searchInput);
    renderHistory();
    panel.appendChild(historyContainer);
    panel.appendChild(replaceInput);
    panel.appendChild(globalListContainer);
    panel.appendChild(actionRow);

    document.body.appendChild(mask);
    document.body.appendChild(panel);

    setTimeout(() => {
      const rect = panel.getBoundingClientRect();
      panelX = (window.innerWidth - rect.width) / 2; panelY = 100;
      panel.style.transform = `translate(${panelX}px, ${panelY}px)`;
      searchInput.focus();
    }, 10);
  }

  //显示来自 PDF 的反向链接 —— 可展收列表管理（默认收起）
  if (!isNew && original.linkedPdfs && original.linkedPdfs.length > 0) {
    const linksBox = el('div', {
      style: { border: '1px solid rgba(0,0,0,.06)', borderRadius: '6px', margin: '0 0 8px' }
    });

    // 标题行（点击展开 / 收起）
    const arrow = el('span', { text: '▸', style: { fontSize: '11px', color: 'var(--text-3)' } });
    const title = el('span', { text: '', style: { fontSize: '12px', color: 'var(--text-2)', fontWeight: '600' } });
    const header = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '5px', padding: '5px 8px', cursor: 'pointer', userSelect: 'none' },
      onClick: () => toggle()
    }, [arrow, title]);

    // 展开区：操作条 + 列表（默认隐藏）
    const body = el('div', { style: { display: 'none', padding: '0 8px 6px' } });
    const actionBar = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '5px' }
    }, [
      el('button', { class: 'btn btn-sm', text: '全选', onClick: () => setAllCheck(true) }),
      el('button', { class: 'btn btn-sm', text: '全不选', onClick: () => setAllCheck(false) }),
      el('button', { class: 'btn btn-sm', text: '删除所选', style: { color: 'var(--danger)' }, onClick: () => removeSelected() }),
    ]);
    const listWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } });

    let expanded = false;
    let checkboxes = [];

    const toggle = () => {
      expanded = !expanded;
      body.style.display = expanded ? '' : 'none';
      arrow.textContent = expanded ? '▾' : '▸';
    };

    const setAllCheck = (checked) => checkboxes.forEach(cb => { cb.checked = checked; });

    const removeSelected = async () => {
      const picked = checkboxes.map((cb, i) => cb.checked ? i : -1).filter(i => i >= 0);
      if (!picked.length) { toastError('请先勾选要删除的资料'); return; }
      const ok = await confirmBox({
        title: '删除资料来源',
        message: `确定删除选中的 ${picked.length} 条资料来源吗？\n（只解除卡片与 PDF 的关联，不会删除 PDF 文件本身）`
      });
      if (!ok) return;
      const next = original.linkedPdfs.filter((_, i) => !picked.includes(i));
      original.linkedPdfs = next;
      store.updatePoint(entityId, { linkedPdfs: next });
      renderLinks();
      toastSuccess(`已删除 ${picked.length} 条资料来源`);
    };

    const renderLinks = () => {
      listWrap.innerHTML = '';
      checkboxes = [];
      const n = original.linkedPdfs ? original.linkedPdfs.length : 0;
      title.textContent = `🔗 来自资料 (${n})`;
      if (!n) { linksBox.remove(); return; }
      original.linkedPdfs.forEach((pdf) => {
        const cb = el('input', { type: 'checkbox', style: { width: '14px', height: '14px', flexShrink: '0', accentColor: 'var(--primary)' } });
        checkboxes.push(cb);
        const chip = el('button', {
          class: 'btn btn-sm',
          style: { background: 'rgba(142,202,230,0.15)', color: 'var(--primary-dark)', fontSize: '11px', border: '1px solid var(--primary)', borderRadius: '12px', padding: '2px 8px', textAlign: 'left', lineHeight: '1.4' },
          text: `${pdf.pdfName} (第 ${pdf.page} 页)`,
          onClick: () => { window.location.hash = `#/pdf-viewer/${pdf.pdfId}?pointId=${params.id}&page=${pdf.page}`; }
        });
        listWrap.appendChild(el('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' } }, [cb, chip]));
      });
    };

    body.appendChild(actionBar);
    body.appendChild(listWrap);
    linksBox.appendChild(header);
    linksBox.appendChild(body);
    renderLinks();
    view.appendChild(linksBox);
  }


  // ============ 图文附件 ============
  let isImgRendered = false; //记录是否已经渲染过内容
  // 加上紧凑的边框和间距
  const imgSection = el('div', { style: { border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', marginBottom: '4px', overflow: 'hidden' } });

  function renderImgSection() {
    imgSection.innerHTML = '';

    // 头部：去掉 section-head 类，强行压缩高度
    imgSection.appendChild(el('div', {
      style: {
        cursor: 'pointer',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '6px 12px',
        fontSize: '13px',
        fontWeight: '600',
        background: 'var(--card)',
        borderBottom: isImgCollapsed ? 'none' : '1px solid rgba(0,0,0,.06)'
      },
      onClick: () => {
        isImgCollapsed = !isImgCollapsed;
        renderImgSection();
      }
    }, [
      el('span', { text: '🖼 图文附件' }),
      el('span', { text: isImgCollapsed ? '▸' : '▾', style: { color: 'var(--text-2)', fontSize: '10px' } })
    ]));

    // 展开后的内容
    if (!isImgCollapsed) {
      // 去掉 section-body 类，手动控制内边距
      const imgBody = el('div', { style: { padding: '8px 12px' } });
      imgSection.appendChild(imgBody);

      if (isNew) {
        const pendingN = pendingNewImageIds.length;
        imgBody.appendChild(el('div', {
          style: { fontSize: '13px', color: 'var(--text-2)', padding: '8px 0', marginBottom: '8px' },
          text: pendingN
            ? `已添加 ${pendingN} 张图片/PDF 页面，保存卡片后会自动关联到这里。`
            : '新建卡片也可以直接点上方 📷 添加图片或导入 PDF，保存卡片时会一并关联到图文附件。'
        }));
        imgBody.appendChild(el('button', { class: 'btn btn-sm btn-primary', text: '保存并继续', onClick: () => doSave() }));
      } else {
        // 每次展开时，都重新渲染最新的列表
        const refresh = () => {
          imgBody.innerHTML = '';
          const refreshed = store.getPoint(params.id);
          if (refreshed) {
            imgBody.appendChild(renderImageList(refreshed, refresh));
          }
        };
        refresh();
      }
    }
  }

  renderImgSection();
  view.appendChild(imgSection);

  // ============ 附件（可折叠） ============
  if (!isNew) {
    // 去掉 class: 'section'
    const attSection = el('div', { style: { border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', marginBottom: '4px', overflow: 'hidden' } });
    function renderAttSection() {
      attSection.innerHTML = '';

      // 头部：去掉 section-head 类
      attSection.appendChild(el('div', {
        style: {
          cursor: 'pointer',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '6px 12px',
          fontSize: '13px',
          fontWeight: '600',
          background: 'var(--card)'
        },
        onClick: () => { isAttCollapsed = !isAttCollapsed; renderAttSection(); }
      }, [
        el('span', { text: '📎 外部附件' }),
        el('span', { text: isAttCollapsed ? '▸' : '▾', style: { color: 'var(--text-2)', fontSize: '10px' } })
      ]));

      if (!isAttCollapsed) {
        // 去掉 section-body 类
        const attBody = el('div', { style: { padding: '8px 12px', borderTop: '1px solid rgba(0,0,0,.06)' } });
        attSection.appendChild(attBody);
        import('../ui/attachmentModal.js').then(({ attachmentModal, renderAttachmentList }) => {
          const refresh = () => {
            attBody.innerHTML = '';
            attBody.appendChild(renderAttachmentList('point', params.id, refresh));
            attBody.appendChild(el('div', { style: { marginTop: '8px' } }, [
              el('button', { class: 'btn btn-sm btn-ghost', text: '📎 添加附件', onClick: () => attachmentModal('point', params.id, refresh) }),
            ]));
          };
          refresh();
        });
      }
    }
    renderAttSection();
    view.appendChild(attSection);
  }

  // ============ 复习设置（可折叠） ============
  // 声明表单控件
  const diffInput = el('input', {
    type: 'number', min: '1', max: '10', value: String(original?.difficulty || 5),
    disabled: !isUnlocked,
    style: { width: '60px', padding: '4px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)' }
  });

  const countInput = el('input', {
    type: 'number', min: '0', value: String(original?.reviewCount || 0),
    disabled: !isUnlocked,
    style: { width: '60px', padding: '4px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)' }
  });

  const dateInput = el('input', {
    type: 'date',
    value: original?.nextReviewAt ? original.nextReviewAt.slice(0, 10) : new Date().toISOString().slice(0, 10),
    disabled: !isUnlocked,
    style: { padding: '4px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)' }
  });

  // 绑定输入事件
  diffInput.oninput = (e) => { form.difficulty = Number(e.target.value); queueSave(); };
  countInput.oninput = (e) => { form.reviewCount = Number(e.target.value); form.manualReviewCount = true; queueSave(); };
  dateInput.oninput = (e) => { form.nextReviewAt = e.target.value ? new Date(e.target.value).toISOString() : ''; form.manualNextReviewAt = true; queueSave(); };

  // 锁按钮
  const unlockBtn = el('button', {
    class: 'btn btn-sm btn-ghost',
    text: isUnlocked ? '🔓 已解锁' : '🔒 已锁定',
    style: { fontSize: '12px', padding: '2px 8px', color: isUnlocked ? 'var(--primary)' : 'inherit' },
    onClick: (e) => {
      e.stopPropagation(); // 阻止触发折叠
      isUnlocked = !isUnlocked;
      unlockBtn.textContent = isUnlocked ? '🔓 已解锁' : '🔒 已锁定';
      unlockBtn.style.color = isUnlocked ? 'var(--primary)' : 'inherit';
      diffInput.disabled = !isUnlocked;
      countInput.disabled = !isUnlocked;
      dateInput.disabled = !isUnlocked;
    }
  });

  // 组装 UI 容器（去掉 section 类）
  const reviewSection = el('div', { style: { border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', marginBottom: '4px', overflow: 'hidden' } });

  function renderReviewSection() {
    reviewSection.innerHTML = '';

    // ================= 头部（去掉 section-head 类，强行紧凑） =================
    const head = el('div', {
      style: {
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        cursor: 'pointer', padding: '6px 12px', fontSize: '13px', fontWeight: '600', background: 'var(--card)',
        borderBottom: isReviewCollapsed ? 'none' : '1px solid rgba(0,0,0,.06)'
      },
      onClick: () => {
        isReviewCollapsed = !isReviewCollapsed;
        renderReviewSection();
      }
    }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: '📊' }),
        el('span', { text: '复习设置' }),
        el('span', { text: isReviewCollapsed ? '▸' : '▾', style: { color: 'var(--text-2)', fontSize: '10px' } })
      ]),
      !isReviewCollapsed ? unlockBtn : el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '已收起' })
    ]);
    reviewSection.appendChild(head);

    // ================= 展开内容区（去掉 section-body，手动控距） =================
    if (!isReviewCollapsed) {
      const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '10px 12px' } });

      // 第一排：三个输入框
      const row1 = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
        el('div', { class: 'field', style: { flex: '1', minWidth: '80px', margin: 0 } }, [
          el('label', { text: '难记度', style: { fontSize: '12px', color: 'var(--text-2)' } }),
          diffInput
        ]),
        el('div', { class: 'field', style: { flex: '1', minWidth: '80px', margin: 0 } }, [
          el('label', { text: '已背遍数', style: { fontSize: '12px', color: 'var(--text-2)' } }),
          countInput
        ]),
        el('div', { class: 'field', style: { flex: '1', minWidth: '100px', margin: 0 } }, [
          el('label', { text: '下次复习', style: { fontSize: '12px', color: 'var(--text-2)' } }),
          dateInput
        ])
      ]);
      body.appendChild(row1);

      // 第二排：错题原因
      const row2 = el('div', { class: 'field', style: { margin: 0 } }, [
        el('label', { text: '错题原因', style: { fontSize: '12px', color: 'var(--text-2)' } }),
        el('select', {
          value: form.errorReason || '',
          disabled: !isUnlocked,
          style: { width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)', background: 'var(--bg)', fontSize: '13px' },
          onchange: (e) => { form.errorReason = e.target.value; queueSave(); }
        }, [
          el('option', { value: '', text: '未分类' }),
          el('option', { value: 'blind', text: '🚫 知识盲区' }),
          el('option', { value: 'careful', text: '💦 粗心大意' })
        ])
      ]);
      body.appendChild(row2);

      // 第三排：两个勾选项
      const row3 = el('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } }, [
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)' } }, [
          el('input', {
            type: 'checkbox', 'data-key': 'showDiff',
            checked: original?.showDifficultyBeforeExpand || false,
            style: { width: '14px', height: '14px', accentColor: 'var(--primary)' },
            onChange: () => { if (!isUnlocked) unlockBtn.click(); }
          }),
          el('span', { text: '展开前显示难记度' })
        ]),
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)' } }, [
          el('input', {
            type: 'checkbox', 'data-key': 'showCount',
            checked: original?.showReviewCountBeforeExpand || false,
            style: { width: '14px', height: '14px', accentColor: 'var(--primary)' },
            onChange: () => { if (!isUnlocked) unlockBtn.click(); }
          }),
          el('span', { text: '展开前显示已背遍数' })
        ])
      ]);
      body.appendChild(row3);

      reviewSection.appendChild(body);
    }
  }

  renderReviewSection();
  view.appendChild(reviewSection);

  // ============ 录音（可折叠） ============
  if (!isNew) {
    // 去掉 section 类
    const audioSection = el('div', { style: { border: '1px solid rgba(0,0,0,0.05)', borderRadius: '6px', marginBottom: '4px', overflow: 'hidden' } });
    function renderAudioSection() {
      audioSection.innerHTML = '';

      // 头部去掉 section-head 类
      audioSection.appendChild(el('div', {
        style: {
          cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: '6px 12px', fontSize: '13px', fontWeight: '600', background: 'var(--card)'
        },
        onClick: () => { isAudioCollapsed = !isAudioCollapsed; renderAudioSection(); }
      }, [
        el('span', { text: '🎙 录音' }),
        el('span', { text: isAudioCollapsed ? '▸' : '▾', style: { color: 'var(--text-2)', fontSize: '10px' } })
      ]));

      if (!isAudioCollapsed) {
        // 去掉 section-body
        const audioContainer = el('div', { style: { padding: '8px 12px', borderTop: '1px solid rgba(0,0,0,.06)' } });
        audioSection.appendChild(audioContainer);

        const refreshAudios = () => {
          audioContainer.innerHTML = '';
          const audios = getAudiosForPoint(params.id);
          const list = renderAudioList(audios, () => refreshAudios(), async () => {
            await audioRecorderModal({ pointId: params.id, name: '口述背诵' });
            refreshAudios();
          });
          if (list) { list.style.padding = '0 0 8px'; audioContainer.appendChild(list); }
        };
        refreshAudios();
      }
    }
    renderAudioSection();
    view.appendChild(audioSection);
  }

  view.appendChild(el('div', { class: 'edit-footer', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [
    el('div', { style: { flex: '1', display: 'flex', justifyContent: 'flex-start' } }, [status]),

    el('button', {
      class: 'btn btn-ghost',
      text: '📸 生成分享图/PDF',
      style: { flex: '2', padding: '0 8px', minHeight: '36px', fontSize: '13px', color: 'var(--primary-dark)', whiteSpace: 'nowrap' },
      onClick: async () => {
        if (!form.content.trim()) {
          toastError('内容为空，无法生成');
          return;
        }

        toastSuccess('正在组装图文附件，请稍候...');

        try {
          let imagesHtml = '';
          const currentPoint = !isNew ? store.getPoint(params.id) : null;
          const imageIds = currentPoint && currentPoint.imageIds ? currentPoint.imageIds : [];

          if (imageIds.length > 0) {
            const { dbGet } = await import('../db.js');
            for (const id of imageIds) {
              const rec = await dbGet('images', id);
              if (rec && (rec.annotatedBlob || rec.originalBlob)) {
                const blob = rec.annotatedBlob || rec.originalBlob;
                const base64 = await new Promise((resolve) => {
                  const reader = new FileReader();
                  reader.onloadend = () => resolve(reader.result);
                  reader.readAsDataURL(blob);
                });
                imagesHtml += `<div class="img-box"><img src="${base64}" crossorigin="anonymous"></div>`;
              }
            }
          }

          const tempDiv = document.createElement('div');
          tempDiv.innerHTML = await explainToSelfContained(form.explanation || '');
          const plainExplanation = tempDiv.textContent || tempDiv.innerText || '';

          // 创建一个隐藏的 DOM 作为渲染源
          const renderBox = document.createElement('div');
          renderBox.style.position = 'fixed';
          renderBox.style.left = '-9999px';
          renderBox.style.top = '0';
          renderBox.innerHTML = `
            <div class="share-card" id="print-target-box" style="width: 600px; background: linear-gradient(135deg, #FAFAFB 0%, #F0F5E9 100%); border: 2px solid #B5E48C; border-radius: 12px; padding: 30px; box-sizing: border-box; font-family: sans-serif; color: #2B2D42;">
              <div style="font-size: 20px; font-weight: 900; margin-bottom: 8px; border-bottom: 2px solid #8ECAE6; padding-bottom: 12px;">📚 知识卡片</div>
              <div style="font-size: 18px; font-weight: bold; line-height: 1.6; margin: 20px 0; white-space: pre-wrap;">${form.content.trim()}</div>
              ${plainExplanation ? `<div style="font-size: 15px; color: #5C667A; background: rgba(255,255,255,0.8); padding: 16px; border-radius: 8px; border-left: 4px solid #FFB5A7; line-height: 1.6; white-space: pre-wrap;">${plainExplanation}</div>` : ''}
              <div class="images-container">${imagesHtml}</div>
              <div style="margin-top: 30px; text-align: right; font-size: 12px; color: #8D99AE;">- 来自个人专属复习系统 -</div>
            </div>
          `;
          document.body.appendChild(renderBox);

          //等待所有图片加载完毕
          const imgs = renderBox.querySelectorAll('img');
          await Promise.all(Array.from(imgs).map(img => {
            return new Promise(resolve => {
              if (img.complete) resolve();
              else {
                img.onload = resolve;
                img.onerror = resolve;
              }
            });
          }));

          // 等待浏览器渲染一帧
          await new Promise(r => setTimeout(r, 100));

          // 弹出选择面板
          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { textAlign: 'center', padding: '20px' } }, [
            el('h3', { text: '选择导出格式', style: { marginBottom: '20px' } }),
            el('div', { style: { display: 'flex', gap: '12px', justifyContent: 'center' } }, [
              el('div', { style: { display: 'flex', gap: '12px', justifyContent: 'center', width: '100%' } }, [
                el('button', {
                  class: 'btn btn-primary',
                  text: '保存为图片 (PNG)',
                  style: { flex: '1', padding: '12px 0', fontSize: '14px', borderRadius: '8px' },
                  onClick: async () => {
                    mask.remove();
                    if (typeof window.html2canvas === 'undefined') {
                      toastError('图片库未加载，请检查网络');
                      return;
                    }
                    try {
                      const canvas = await window.html2canvas(renderBox.firstElementChild, { scale: 2 });
                      canvas.toBlob(async (blob) => {
                        const fileName = `知识卡片_${new Date().getTime()}.png`;
                        if (window.showSaveFilePicker) {
                          try {
                            const handle = await window.showSaveFilePicker({
                              suggestedName: fileName,
                              types: [{ description: 'PNG Image', accept: { 'image/png': ['.png'] } }]
                            });
                            const writable = await handle.createWritable();
                            await writable.write(blob);
                            await writable.close();
                            toastSuccess('图片已保存');
                          } catch (e) {
                            if (e.name !== 'AbortError') toastError('保存失败：' + e.message);
                          }
                        } else {
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = fileName;
                          a.click();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                          toastSuccess('图片已下载');
                        }
                        document.body.removeChild(renderBox);
                      }, 'image/png');
                    } catch (err) {
                      toastError('生成图片失败：' + err.message);
                    }
                  }
                }),

                el('button', {
                  class: 'btn btn-ghost',
                  text: '保存为 PDF',
                  style: { flex: '1', padding: '12px 0', fontSize: '14px', borderRadius: '8px', background: 'var(--bg)', border: '1px solid rgba(0,0,0,.1)' },
                  onClick: () => {
                    mask.remove();
                    if (typeof window.html2pdf === 'undefined') {
                      toastError('PDF 库未加载，请检查网络');
                      return;
                    }

                    toastSuccess('正在生成 PDF，请稍候...');

                    //拦截生成结果，转为 Blob 后用原生 API 选路径
                    window.html2pdf().set({
                      margin: 10,
                      filename: `知识卡片_${new Date().getTime()}.pdf`,
                      image: { type: 'jpeg', quality: 0.98 },
                      html2canvas: { scale: 2, useCORS: true },
                      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
                    }).from(renderBox.firstElementChild).outputPdf('blob')
                      .then(async (pdfBlob) => {
                        const fileName = `知识卡片_${new Date().getTime()}.pdf`;

                        if (window.showSaveFilePicker) {
                          try {
                            const handle = await window.showSaveFilePicker({
                              suggestedName: fileName,
                              types: [{ description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] } }]
                            });
                            const writable = await handle.createWritable();
                            await writable.write(pdfBlob);
                            await writable.close();
                            toastSuccess('PDF 已保存');
                          } catch (e) {
                            if (e.name !== 'AbortError') toastError('保存失败：' + e.message);
                          }
                        } else {
                          // 如果浏览器不支持原生另存为，退回默认下载
                          const url = URL.createObjectURL(pdfBlob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = fileName;
                          a.click();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                          toastSuccess('PDF 已下载');
                        }
                        document.body.removeChild(renderBox);
                      })
                      .catch((err) => {
                        toastError('生成失败：' + err.message);
                        document.body.removeChild(renderBox);
                      });
                  }
                })
              ]),
            ]),
            el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { marginTop: '16px', width: '100%' }, onClick: () => { mask.remove(); document.body.removeChild(renderBox); } })
          ]);
          mask.appendChild(box);
          document.body.appendChild(mask);

        } catch (err) {
          console.error(err);
          toastError('生成失败：' + err.message);
        }
      }
    }),
    el('button', {
      class: 'btn btn-ghost',
      text: '删除该卡片',
      style: { flex: '1', minHeight: '36px', fontSize: '13px', color: 'var(--danger)' },
      onClick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isNew) { toastError('请先保存卡片'); return; }
        const ok = await confirmBox({
          title: '删除卡片',
          message: '删除后卡片会进入回收站，可以在回收站恢复。确定删除？',
          danger: true,
          confirmText: '删除'
        });
        if (!ok) return;
        try {
          // 删除后退出编辑卡片页，回到进入时所在的文件夹（不跳到别的章节）。
          // 删除前先记下回退文件夹：优先进入编辑页时带的文件夹，其次卡片自身归属。
          const _p = store.getPoint(entityId);
          const entryFolderId = (query && (query.taskId || query.chapterId)) || currentTaskId || null;
          const backFolderId = entryFolderId || (_p ? (_p.taskId || _p.chapterId || null) : null);
          store.deletePoint(entityId);
          clearDraft('point', entityId);
          localStorage.removeItem(`kg_history_${entityId}`);
          draftRejected = true;
          isDraftResolved = true;
          // 从列表卡片点「编辑」进来时记过滚动位置，删除返回后要停在该卡片原来的位置。
          // 这里只打标记，真正恢复在 renderFolderDetail 末尾统一做（列表重建完成后）。
          try { if (backFolderId) sessionStorage.setItem('kg_folder_scroll_restore_' + backFolderId, '1'); } catch (e) { }
          toastSuccess('已删除，进入回收站');
          goBack(backFolderId);
        } catch (err) {
          console.error(err);
          toastError('删除失败：' + err.message);
        }
      }
    }),
    el('button', {
      class: 'btn btn-ghost',
      text: '退出',
      style: { flex: '1', minHeight: '36px', fontSize: '13px' },
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        // 直接调用上面写好的最强 goBack 函数
        goBack();
      }
    }),
    el('button', {
      class: 'btn btn-primary',
      text: '保存',
      style: { flex: '1', minHeight: '36px', fontSize: '14px', fontWeight: 'bold' },
      onClick: () => doSave()
    }),
  ]));

  // 保存后彻底复位工具栏面板：状态、显示、内容标识一起清掉。
  // 面板 DOM / 事件监听必须保留（后续颜色、高亮、形状、下划线都要复用同一批闭包），
  // 只做隐藏 + 状态复位，任何异常都不允许继续往下抛，否则工具栏会进入「按钮点了没反应」的死锁。
  const resetToolbarAfterSave = () => {
    closeInlineObjectEditors();
    try { if (typeof closeToolbarPanels === 'function') closeToolbarPanels(); }
    catch (e) { console.warn('保存后面板关闭异常，已强制复位:', e); }
    document.querySelectorAll('.edit-point-panel').forEach(p => {
      p.style.display = 'none';
      p.style.visibility = 'visible';
      delete p.dataset.panelKey;
      delete p.dataset.inlineDock;
    });
    document.querySelectorAll('[data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (e) { } });
    isPanelOpen = false;
  };

  // 在 doSave 和 goBack 函数的第一行，强行洗掉所有临时高亮 DOM
  const cleanTempHighlights = () => {
    document.querySelectorAll('.temp-highlight-mark').forEach(el => {
      const parent = el.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(el.textContent), el);
        parent.normalize();
      }
    });
  };

  // 保存前静默收起正在就地编辑的表格/关系图工具条并清掉临时编辑态：
  // 否则 kg-graph-editing / kg-table-editing、contenteditable、选中高亮会被一并写进卡片正文，
  // 重开后对象一直处于"编辑中"却找不到工具条，imgWidget 也会放过它的点击，导致两个都调不出编辑面板。
  const closeInlineObjectEditors = () => {
    document.querySelectorAll('.kg-inline-editor-bar').forEach(b => {
      try { if (typeof b._kgSilentClose === 'function') b._kgSilentClose(); else b.remove(); }
      catch (_) { try { b.remove(); } catch (__) { } }
    });
    cleanStaleEditingState(contentInput);
    if (explainInput) cleanStaleEditingState(explainInput);
  };

  async function doSave() {
    // 增加保存锁，防止用户连按 Enter 导致多次弹窗叠加
    if (window.__isSavingPoint) return;
    window.__isSavingPoint = true;

    cleanTempHighlights();
    closeInlineObjectEditors();

    // 强行从 DOM 抓取最新的内容，防止因未触发 input 事件导致 form 为空
    if (contentInput.tagName === 'TEXTAREA') {
      form.content = contentInput.value;
    } else {
      form.content = contentInput.innerHTML;
    }

    // 兼容纯文本和富文本的空内容校验，并给出明确提示
    let plainTextContent = '';
    if (contentInput.tagName === 'TEXTAREA') {
      plainTextContent = form.content.trim();
    } else {
      plainTextContent = form.content.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
    }

    // 图片也算内容：正文里只要有图片，即使没有文字也允许保存
    const hasContentImg = /<img\b/i.test(form.content);
    if (!plainTextContent && !hasContentImg) {
      setStatus('请填写内容', 'failed');
      contentInput.focus();
      toastError('内容不能为空');
      window.__isSavingPoint = false; // 解锁
      return;
    }

    // 直接从 DOM 读取勾选框状态
    const diffCheckbox = document.querySelector('input[type="checkbox"][data-key="showDiff"]');
    const countCheckbox = document.querySelector('input[type="checkbox"][data-key="showCount"]');
    const finalShowDiff = diffCheckbox ? diffCheckbox.checked : false;
    const finalShowCount = countCheckbox ? countCheckbox.checked : false;

    // 强行从 DOM 抓取最新的解释内容
    if (explainInput) {
      form.explanation = explainInput.innerHTML;
    }
    let cleanExplanation = form.explanation || '';

    // 把可视化的公式节点洗回纯文本的 $...$ 格式
    cleanExplanation = cleanExplanation.replace(/<span class="math-node"[^>]*data-latex="([^"]+)"[^>]*>.*?<\/span>/g, (match, latex) => {
      const decodedLatex = latex.replace(/&quot;/g, '"');
      return ` $${decodedLatex}$ `;
    });

    // 落库前剥掉所有临时 blob 预览链接
    cleanExplanation = cleanExplanation.replace(
      /<img[^>]*>/g,
      tag => /\bdata-img-id=/.test(tag) ? tag.replace(/\s*src="blob:[^"]*"/g, '') : tag
    );

    // 提取纯背景色
    const currentBg = explainInput.style.backgroundColor;
    const finalBg = (currentBg && currentBg !== 'var(--card)' && currentBg !== 'transparent' && currentBg !== 'rgba(0, 0, 0, 0)') ? currentBg : '';

    // 正文图片落库前去掉临时 blob 预览链接（与解释区一致），重新打开时按 data-img-id 水合恢复显示
    const cleanStoredContent = (html) => (html || '').replace(/<img[^>]*>/g, tag => /\bdata-img-id=/.test(tag) ? tag.replace(/\s*src="blob:[^"]*"/g, '') : tag);

    // 卡片重名检测
    const allLive = store.getPoints();
    const currentFolderPoints = currentTaskId
      ? allLive.filter(p => p.taskId === currentTaskId)
      : allLive.filter(p => !p.taskId);

    // 纯图片卡片没有文字可比对，跳过重名检测，避免每次保存都弹重名提示
    let isDuplicate = !!plainTextContent && currentFolderPoints.some(p => {
      if (!isNew && p.id === params.id) return false; // 排除自己
      const pCleanContent = (p.content || '').replace(/<[^>]+>/g, '').trim();
      return pCleanContent === plainTextContent;
    });

    if (isDuplicate) {
      // 定义一个 Promise 来接管确认框
      const confirmRename = await new Promise((resolve) => {
        // 调用你的弹窗组件
        const confirmPromise = confirmBox({
          title: '存在同名卡片',
          message: '当前文件夹已存在同名卡片，是否自动添加 (1) 后缀并保存？',
          confirmText: '确认添加',
          cancelText: '取消保存'
        });

        // 监听键盘事件：按下 Enter 直接等同于点击“确认”
        const handleEnter = (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            // 手动移除弹窗遮罩
            document.querySelectorAll('.confirm-mask').forEach(el => el.remove());
            document.removeEventListener('keydown', handleEnter, true);
            resolve(true); // 返回确认
          }
        };

        // 在捕获阶段注册 Enter 监听
        document.addEventListener('keydown', handleEnter, true);

        // 等待 confirmBox 的结果
        confirmPromise.then((res) => {
          document.removeEventListener('keydown', handleEnter, true);
          resolve(res);
        });
      });

      // 无论点击哪个按钮，强制物理清除所有可能残留的弹窗遮罩
      document.querySelectorAll('.confirm-mask').forEach(el => el.remove());

      if (confirmRename) {
        // 自动递增重名
        let baseName = plainTextContent;
        let counter = 1;
        let finalName = `${baseName} (${counter})`;

        // 循环确保新名字也不重复
        while (currentFolderPoints.some(p => {
          if (!isNew && p.id === params.id) return false; // 依然排除自己
          const pClean = (p.content || '').replace(/<[^>]+>/g, '').trim();
          return pClean === finalName;
        })) {
          counter++;
          finalName = `${baseName} (${counter})`;
        }

        // 将新名字替换掉原本的内容
        form.content = finalName;
        plainTextContent = finalName; // 同步更新纯文本

        // 重新从 DOM 中抓取新内容，防止富文本标签被冲掉
        if (contentInput.tagName === 'TEXTAREA') {
          contentInput.value = finalName;
        } else {
          contentInput.innerHTML = finalName;
        }

        // 更新完名字后，强行把标记改成“非重名”，直接放行！
        isDuplicate = false;

      } else {
        // 用户点了取消
        setStatus('已取消保存', 'failed');
        window.__isSavingPoint = false;
        return;
      }
    }

    // 动态获取归属文件夹：多源解析（解析不到时为 null，代表未归类，仍可保存）
    let finalTaskId = currentTaskId || params.taskId || params.chapterId || null;
    if (!finalTaskId && original) finalTaskId = original.taskId || original.chapterId || null;
    // 关键：如果 finalTaskId 本身已是有效文件夹，必须原样保留，绝不能转成章节 ID。
    // 否则卡片会被写到「默认章节」下，store.getPoints(文件夹ID) 查不到 → 卡片建成了却从列表消失，
    // 且每次新建都会凭空多出一个"默认"章节。只有它不是有效文件夹（旧数据里的章节 ID）时才兜底修正。
    if (finalTaskId && store.getValidChapterId) {
      const isRealFolder = !!(store.getTask && store.getTask(finalTaskId));
      if (!isRealFolder) {
        finalTaskId = store.getValidChapterId(finalTaskId) || finalTaskId;
      }
    }

    // 重名自动重命名保护网（仅新建时触发；前面的重名确认弹窗流程保持不变，这里是弹窗后的双重保险）
    // 纯图片卡片没有文字，不参与按文字去重，避免不同图片卡片被误加 (1)
    let finalContent = form.content ? form.content.trim() : '';
    if (isNew && finalContent && plainTextContent) {
      const folderPoints = store.getPoints(finalTaskId) || [];
      const getPureText = (html) => {
        if (!html) return '';
        const div = document.createElement('div');
        div.innerHTML = html;
        return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
      };
      const existingTexts = folderPoints.map(p => getPureText(p.content));

      if (existingTexts.includes(getPureText(finalContent))) {
        let counter = 1;
        let newText = `${finalContent} (${counter})`;
        while (existingTexts.includes(getPureText(newText))) {
          counter++;
          newText = `${finalContent} (${counter})`;
        }
        finalContent = newText;
        // 静默改名后同步回表单与输入框，保证草稿比对基准一致
        form.content = finalContent;
        try {
          if (typeof contentInput !== 'undefined' && contentInput) {
            if (contentInput.tagName === 'TEXTAREA') contentInput.value = finalContent;
            else contentInput.innerHTML = finalContent;
          }
        } catch (e) { }
      }
    }

    let finalPointId = params.id; // 默认是编辑的卡片 ID
    let jumpTaskId = null; // 用于记录保存后要跳回哪个文件夹

    if (isNew) {
      // 1. 多重维度获取最安全的文件夹 ID
      let activeTaskId = finalTaskId;
      const hash = window.location.hash;

      // 从 URL 里找
      const match = hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/);
      if (match && match[1]) activeTaskId = match[1];

      // 如果 URL 里没有，尝试从全局变量找
      if (!activeTaskId && window.currentFolderId) {
        activeTaskId = window.currentFolderId;
      }

      // 校验 ID 是否存在，如果是死文件夹或幽灵 ID，强行重置
      let isInvalidTask = false;
      if (activeTaskId) {
        const validTask = store.getTask(activeTaskId);
        if (!validTask || validTask.deletedAt) {
          isInvalidTask = true;
        }
      }

      // 如果发现是无效 ID，强行从当前地址栏里抓一个真实的文件夹（如果当前在文件夹里）
      if (isInvalidTask || !activeTaskId) {
        const fallbackMatch = hash.match(/#\/folder\/([a-zA-Z0-9-]+)/);
        if (fallbackMatch && fallbackMatch[1]) {
          const fallbackTask = store.getTask(fallbackMatch[1]);
          if (fallbackTask && !fallbackTask.deletedAt) {
            activeTaskId = fallbackTask.id; // 抢救成功，归入当前页面
          } else {
            activeTaskId = null; // 实在没救，作为散落卡片
          }
        } else {
          activeTaskId = null;
        }
      }

      jumpTaskId = activeTaskId; // 记录下来，供后面跳转使用

      // 2. 新建卡片
      const newPoint = store.createPoint({
        taskId: activeTaskId,
        chapterId: activeTaskId,
        content: cleanStoredContent(form.content).trim(),
        explanation: cleanExplanation,
        themeBg: finalBg,
        difficulty: form.difficulty,
        showDifficultyBeforeExpand: finalShowDiff,
        showReviewCountBeforeExpand: finalShowCount,
        imageIds: [...new Set([...pendingNewImageIds, ...(incomingImageId ? [incomingImageId] : [])])]
      });

      if (newPoint && newPoint.id) {
        finalPointId = newPoint.id;
        pendingNewImageIds.length = 0; // 已写入 imageIds，清空待关联缓存
      } else {
        toastError('卡片保存异常');
        window.__isSavingPoint = false;
        return;
      }
    } else {
      // 获取卡片原本的归属，绝不让它因为编辑而变成游离卡片
      const oldPoint = store.getPoint(params.id);
      let editTaskId = finalTaskId;

      // 1. 如果传入的 ID 无效或为死 ID，尝试用卡片数据里的原 ID 兜底
      if (!editTaskId || !store.getTask(editTaskId) || store.getTask(editTaskId)?.deletedAt) {
        editTaskId = oldPoint ? (oldPoint.taskId || oldPoint.chapterId) : null;
      }

      // 2. 如果原数据里的 ID 也彻底失效了，强行从当前 URL 抓取真实文件夹
      if (!editTaskId) {
        const fallbackMatch = window.location.hash.match(/#\/folder\/([a-zA-Z0-9-]+)/);
        if (fallbackMatch && fallbackMatch[1]) {
          const fallbackTask = store.getTask(fallbackMatch[1]);
          if (fallbackTask && !fallbackTask.deletedAt) {
            editTaskId = fallbackTask.id;
          }
        }
      }

      store.updatePoint(params.id, {
        taskId: editTaskId,
        chapterId: editTaskId, // 同步 chapterId
        content: cleanStoredContent(finalContent),
        explanation: cleanExplanation,
        themeBg: finalBg,
        difficulty: form.difficulty,
        isErrorProne: form.isErrorProne,
        reviewCount: form.reviewCount,
        nextReviewAt: form.nextReviewAt,
        manualReviewCount: form.manualReviewCount,
        manualNextReviewAt: form.manualNextReviewAt,
        showDifficultyBeforeExpand: finalShowDiff,
        showReviewCountBeforeExpand: finalShowCount
      });
    }

    // 彻底清空草稿，并阻止后续自动保存
    clearDraft('point', entityId);
    if (finalPointId && finalPointId !== entityId) {
      // 新建保存：先把工具栏内存中的历史迁到真实卡片 ID，再清掉 kg_history_new，
      // 否则历史残留在 kg_history_new，下次新建卡片撤销会撤回上一张卡片的内容
      try {
        if (typeof window.migrateHistoryToEntity === 'function') {
          window.migrateHistoryToEntity(finalPointId);
        } else {
          const rawHist = localStorage.getItem('kg_history_new');
          if (rawHist) localStorage.setItem(`kg_history_${finalPointId}`, rawHist);
        }
      } catch (e) { }
      try { localStorage.removeItem(`kg_history_${entityId}`); } catch (e) { }
      clearDraft('point', finalPointId);
    } else {
      localStorage.removeItem(`kg_history_${finalPointId || entityId}`);
    }

    draftBase = { ...form };
    draftRejected = true;
    isDraftResolved = true;
    document.querySelectorAll('.confirm-mask').forEach(el => el.remove());

    toastSuccess(isNew ? '卡片已创建并保存' : '修改已保存');

    // 记录本次编辑的卡片ID，供列表页智能定位使用
    if (finalPointId) {
      sessionStorage.setItem('kg_last_edited_point', finalPointId);
    }

    // 保存完成后，原地停留，绝对不跳转！
    if (isNew) {
      // 只关闭面板（隐藏 + 复位开合状态），绝不可删除面板 DOM 或 abort 事件控制器：
      // 面板 DOM 由本次渲染的工具栏闭包持有，删掉后再点颜色/高亮/形状/下划线就再也打不开；
      // abort 还会连带移除工具栏的「点击外部关闭 / 选区状态刷新」等监听。
      resetToolbarAfterSave();

      // 把 URL 里的 new 替换成真实的 ID（只改地址栏，不触发页面重绘）
      window.history.replaceState(null, '', `#/edit-point/${finalPointId}`);
      // 同步为编辑态，避免再次保存时重复创建实体
      isNew = false;
      entityId = finalPointId;
      params.id = finalPointId;
      // 保存后把图文附件区切成已保存卡片的真实图片/PDF 列表
      try { renderImgSection(); } catch (e) { }

      // 刷新侧边栏，更新卡片数量
      if (typeof window.renderSidebarGlobal === 'function') {
        window.renderSidebarGlobal();
      } else if (typeof window.renderSidebar === 'function') {
        window.renderSidebar();
      }

      // 解除保存锁
      setTimeout(() => { window.__isSavingPoint = false; }, 500);
    } else {
      // 如果是编辑现有卡片，直接解锁；同样只隐藏面板并复位状态，保留面板 DOM 与事件监听
      resetToolbarAfterSave();

      setStatus('已保存', 'saved');

      // 刷新侧边栏
      if (typeof window.renderSidebarGlobal === 'function') {
        window.renderSidebarGlobal();
      } else if (typeof window.renderSidebar === 'function') {
        window.renderSidebar();
      }

      setTimeout(() => { window.__isSavingPoint = false; }, 300);
    }
  }

  async function goBack(preferFolderId = null) {
    try {
      if (typeof cleanTempHighlights === 'function') cleanTempHighlights();
      document.querySelectorAll('.edit-point-panel').forEach(p => { p.style.display = 'none'; });  // 直接隐藏所有编辑面板
    } catch (e) { }
    document.querySelectorAll('.edit-point-panel, .confirm-mask').forEach(el => el.remove());

    window.__isExitingEditPoint = true;

    // 1. 解析目标文件夹 ID（优先用调用方传入的归属文件夹）
    let targetId = preferFolderId || null;
    if (!targetId) {
      const match = window.location.hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/);
      if (match && match[1]) {
        targetId = match[1];
      } else {
        const pId = window.location.hash.split('/').pop().split('?')[0];
        const pt = store.getPoint(pId);
        if (pt && (pt.taskId || pt.chapterId)) {
          targetId = pt.taskId || pt.chapterId;
        }
      }
    }
    // 兜底：最近一次浏览的文件夹，避免回落到首页或第一个文件夹
    if (!targetId) {
      try { targetId = sessionStorage.getItem('kg_last_folder_id') || null; } catch (e) { }
    }

    // 2. 软跳转：不刷新页面，只替换 URL 并强行重绘
    if (targetId) {
      window.history.replaceState(null, '', `#/folder/${targetId}`);
      if (typeof window.__refreshFolderById === 'function') {
        window.__refreshFolderById(targetId);   // 按显式 ID 重绘，绝不落到别的文件夹
      } else if (typeof window.__currentFolderRefresh === 'function') {
        window.__currentFolderRefresh();
      } else {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
    } else {
      window.history.replaceState(null, '', '#/');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    }

    // 3. 强行刷新侧边栏
    setTimeout(() => {
      if (typeof window.renderSidebarGlobal === 'function') {
        window.renderSidebarGlobal();
      } else if (typeof window.renderSidebar === 'function') {
        window.renderSidebar();
      }
    }, 100);

    // 4. 强行复活悬浮球（确保退出编辑页后右下角的按钮百分百存在）
    setTimeout(() => {
      const view = document.getElementById('view');
      const hash = window.location.hash;
      if (view && hash.includes('#/folder/') && targetId) {
        const fabGroup = document.getElementById('global-fab-group');
        // 如果容器没了，或者容器里没按钮，直接强行调 renderFAB
        if (!fabGroup || !document.querySelector('#global-fab-group div[title="新建卡片"]')) {
          if (typeof renderFAB === 'function') {
            renderFAB(view, targetId);
          } else if (typeof window.renderFAB === 'function') {
            window.renderFAB(view, targetId);
          }
        }
      }
    }, 150);

    setTimeout(() => { window.__isExitingEditPoint = false; }, 800);
  }
  window.__editPointGoBack = goBack;

  // 强行绑定左上角返回按钮
  const btnBack = document.getElementById('btn-back');
  if (btnBack) {
    btnBack.onclick = (e) => {
      if (e) e.preventDefault();
      goBack();
    };
    btnBack.style.pointerEvents = 'auto';
    btnBack.style.zIndex = '9999';
  }

  // ============ 连接管理弹窗 ============
  function openConnectionManager(point) {
    // 无论你有没有点保存，只要弹窗打开，直接抓取最新内容
    if (typeof contentInput !== 'undefined' && contentInput.innerHTML) {
      point.content = contentInput.innerHTML;
    }
    if (typeof explainInput !== 'undefined' && explainInput.innerHTML) {
      point.explanation = explainInput.innerHTML;
    }

    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '560px', width: '95%', padding: '16px', maxHeight: '85vh', overflowY: 'auto' } });
    const allPoints = store.getPoints();
    const allTasks = store.getTasks();

    // 解析出链：严格解析 data-link 属性，并且绑定 DOM 里的真实索引（Index）
    const extractLinks = (html) => {
      const links = [];
      if (!html) return links;

      // 创建临时 DOM 容器
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = html;

      // 提取所有的 editor-link 节点
      const linkNodes = tempDiv.querySelectorAll('.editor-link');
      linkNodes.forEach((node, index) => {
        const raw = node.getAttribute('data-link');
        if (!raw) return;

        const match = raw.match(/^\[\[(folder|point):([a-zA-Z0-9-]+):(.+)\]\]$/);
        if (match) {
          links.push({
            type: match[1],
            id: match[2],
            name: match[3],
            // 绑定该链接在这个区里的第几个出现（0, 1, 2...）
            domIndex: index
          });
        }
      });

      return links;
    };

    const outLinksContent = extractLinks(point.content || '');
    const outLinksExplain = extractLinks(point.explanation || '');

    const inLinks = allPoints.filter(p => p.id !== point.id &&
      ((p.content && p.content.includes(`:${point.id}:`)) || (p.explanation && p.explanation.includes(`:${point.id}:`)))
    );

    // ================= 辅助渲染 =================
    const renderLinkGroup = (title, linksData, type, isExpanded, toggleExpand, selectedSet) => {
      const groupWrap = el('div', { style: { marginBottom: '8px', border: '1px solid rgba(0,0,0,0.06)', borderRadius: '6px', padding: '6px', background: 'var(--bg)' } });

      const header = el('div', {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '12px', fontWeight: '600', color: type === 'in' ? 'var(--accent)' : 'var(--primary-dark)' },
      }, [
        el('span', { text: `${title} (${linksData.length})`, onClick: toggleExpand, style: { flex: '1' } }),
        el('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' } }, [
          el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '10px', padding: '0 6px', height: '20px', minHeight: 'auto', background: 'transparent' }, onClick: (e) => { e.stopPropagation(); linksData.forEach(l => selectedSet.add(l.id)); refreshList(); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '10px', padding: '0 6px', height: '20px', minHeight: 'auto', background: 'transparent' }, onClick: (e) => { e.stopPropagation(); selectedSet.clear(); refreshList(); } }),
          el('button', {
            class: 'btn btn-sm btn-danger', text: `删除(${selectedSet.size})`, style: { fontSize: '10px', padding: '0 6px', height: '20px', minHeight: 'auto', color: selectedSet.size > 0 ? '' : 'var(--text-3)' }, onClick: (e) => {
              e.stopPropagation();
              if (selectedSet.size === 0) return;

              if (type === 'in') {
                selectedSet.forEach(sourceId => {
                  const sourceP = store.getPoint(sourceId);
                  if (sourceP) {
                    const raw = `\\[\\[(?:folder|point):${point.id}:[^\\]]+\\]\\]`;
                    const spanRegex = new RegExp(`<span class="editor-link"[^>]*data-link="${raw}"[^>]*>(.*?)<\\/span>`, 'g');
                    const cleanHtml = (str) => str ? str.replace(spanRegex, '$1').replace(new RegExp(raw, 'g'), '') : '';
                    store.updatePoint(sourceId, { content: cleanHtml(sourceP.content), explanation: cleanHtml(sourceP.explanation) });
                  }
                });
                toastSuccess('入链已断开'); mask.remove(); renderEditPoint({ params, query });
              } else {
                let newContent = point.content || '';
                let newExplain = point.explanation || '';
                selectedSet.forEach(id => {
                  const raw = `\\[\\[(?:folder|point):${id}:[^\\]]+\\]\\]`;
                  const spanRegex = new RegExp(`<span class="editor-link"[^>]*data-link="${raw}"[^>]*>(.*?)<\\/span>`, 'g');
                  newContent = newContent.replace(spanRegex, '$1').replace(new RegExp(raw, 'g'), '');
                  newExplain = newExplain.replace(spanRegex, '$1').replace(new RegExp(raw, 'g'), '');
                });
                store.updatePoint(point.id, { content: newContent, explanation: newExplain });
                toastSuccess('出链已删除'); mask.remove(); renderEditPoint({ params, query });
              }
            }
          }),
          el('span', { text: isExpanded ? '▾' : '▸', style: { fontSize: '12px', padding: '0 4px' }, onClick: toggleExpand })
        ])
      ]);
      groupWrap.appendChild(header);

      if (!isExpanded) return groupWrap;
      if (linksData.length === 0) {
        groupWrap.appendChild(el('div', { text: '暂无数据', style: { fontSize: '11px', color: '#999', padding: '2px 4px' } }));
        return groupWrap;
      }

      const listBox = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '6px' } });
      linksData.forEach(l => {
        const isSel = selectedSet.has(l.id);
        listBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: isSel ? 'rgba(142,202,230,0.15)' : 'var(--card)', padding: '2px 6px', borderRadius: '4px', border: `1px solid ${isSel ? 'var(--primary)' : 'transparent'}` } }, [
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', flex: 1, overflow: 'hidden' }, onClick: () => { if (isSel) selectedSet.delete(l.id); else selectedSet.add(l.id); refreshList(); } }, [
            el('input', { type: 'checkbox', checked: isSel, style: { pointerEvents: 'none', margin: '0' } }),
            el('span', { text: (l.type === 'folder' ? '📁 ' : '📄 ') + (l.name || l.content?.substring(0, 15)), style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } })
          ]),
          el('div', { style: { display: 'flex', gap: '2px' } }, [
            // 🎯 高亮按钮
            el('button', {
              class: 'btn btn-sm btn-ghost',
              text: '🎯 高亮',
              style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '11px', color: 'var(--primary)' },
              onMouseDown: (e) => {
                e.preventDefault();
                mask.remove(); // 关闭弹窗

                const isContent = title.includes('内容区');
                const source = isContent ? 'content' : 'explain';

                // 确保传递给全局的是数字（l.domIndex 必须是 0 或 1）
                if (window.__triggerEditHighlight) {
                  window.__triggerEditHighlight(l.id, source, l.domIndex);
                }
              }
            }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '前往', style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onMouseDown: (e) => { e.preventDefault(); mask.remove(); window.location.hash = l.type === 'folder' ? `#/folder/${l.id}` : `#/edit-point/${l.id}`; } })
          ])
        ]));
      });
      groupWrap.appendChild(listBox);
      return groupWrap;
    };

    const expandedState = { outC: false, outE: false, in: false };
    const selSets = { outC: new Set(), outE: new Set(), in: new Set() };
    const container = el('div');

    const refreshList = () => {
      container.innerHTML = '';

      // 无论如何都渲染内容区
      container.appendChild(renderLinkGroup('出链（内容区）', outLinksContent, 'out', expandedState.outC, () => { expandedState.outC = !expandedState.outC; refreshList(); }, selSets.outC));

      // 无论如何都渲染解释区
      container.appendChild(renderLinkGroup('出链（解释区）', outLinksExplain, 'out', expandedState.outE, () => { expandedState.outE = !expandedState.outE; refreshList(); }, selSets.outE));

      // 入链
      container.appendChild(renderLinkGroup('关联到本卡片的（入链）', inLinks, 'in', expandedState.in, () => { expandedState.in = !expandedState.in; refreshList(); }, selSets.in));
    };

    // 新建连接搜索框
    const searchInput = el('input', { placeholder: '搜索卡片或文件夹...', style: { width: '100%', padding: '6px 10px', border: '1px solid #ccc', borderRadius: '6px', marginBottom: '6px', fontSize: '12px' } });
    const createList = el('div', { style: { maxHeight: '150px', overflowY: 'auto', display: 'none', background: 'var(--card)', border: '1px solid #ccc', borderRadius: '6px', position: 'absolute', zIndex: 10, width: 'calc(100% - 32px)' } });

    const allItems = [
      ...allTasks.map(t => ({ id: t.id, name: t.name, type: 'folder' })),
      ...allPoints.filter(p => p.id !== point.id).map(p => ({ id: p.id, name: p.content.substring(0, 20), type: 'point' }))
    ];

    searchInput.oninput = (e) => {
      const kw = e.target.value;
      if (!kw) { createList.style.display = 'none'; return; }
      createList.style.display = 'block';
      createList.innerHTML = '';
      const filtered = allItems.filter(item => item.name.includes(kw)).slice(0, 10);
      filtered.forEach(item => {
        createList.appendChild(el('div', {
          style: { padding: '6px 10px', cursor: 'pointer', fontSize: '12px', borderBottom: '1px solid rgba(0,0,0,0.05)' },
          onMouseEnter: (e) => e.currentTarget.style.background = 'rgba(142,202,230,0.2)',
          onMouseLeave: (e) => e.currentTarget.style.background = 'transparent',
          onClick: () => {
            const raw = `[[${item.type}:${item.id}:${item.name}]]`;
            const newExplain = (point.explanation || '') + `<br>关联：<span class="editor-link" data-link="${raw}" style="color: #5C6BC0; cursor: pointer;">${item.name}</span>&nbsp;`;
            store.updatePoint(point.id, { explanation: newExplain });
            toastSuccess('已追加到解释区末尾');
            mask.remove();
            renderEditPoint({ params, query });
          }
        }, [el('span', { text: (item.type === 'folder' ? '📁 ' : '📄 ') + item.name })]));
      });
    };

    box.appendChild(el('h3', { text: '🔗 双向连接管理', style: { marginBottom: '10px', fontSize: '15px' } }));
    box.appendChild(el('div', { style: { position: 'relative', marginBottom: '10px' } }, [
      el('div', { text: '新建连接（将添加到解释区末尾）：', style: { fontSize: '11px', color: 'var(--primary-dark)', marginBottom: '4px' } }),
      searchInput,
      createList
    ]));

    refreshList();
    box.appendChild(container);

    box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'center', width: '100%', marginTop: '16px', marginBottom: '4px' } }, [
      el('button', {
        class: 'btn btn-ghost',
        text: '关闭',
        style: {
          width: '100%', // 让它和面板同宽（配合外层 padding 看起来更协调）
          height: '34px',
          minHeight: 'auto',
          fontSize: '13px',
          background: 'var(--bg)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0'
        },
        onClick: () => mask.remove()
      })
    ]));
    mask.appendChild(box);
    document.body.appendChild(mask);
  }
}

