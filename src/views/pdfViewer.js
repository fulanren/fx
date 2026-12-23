import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { dbGet, dbPut, dbDelete, dbAll, openDB } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { uuid } from '../utils/id.js';
import { drawSmoothCurve, drawPressurePath, drawRect, drawLine, drawArrow, eraseCircle } from '../utils/canvas.js';
import { ensurePdfJs, missingLibMsg, ocrRecognize, checkLib } from '../utils/deps.js';
import { openLinkSelector, downloadFileWithPath } from './pdfViewerActions.js';
import { openOcrResultPanel, openScreenshotPreview } from './pdfViewerTools.js';
import { RENDER_LEVELS, resolveDocLevel, setDocLevel, computePageScale } from '../utils/pdfRender.js';

window.dbPut = dbPut;
window.uuid = uuid;

// 面板内小按钮的统一紧凑样式（工具条 / 列表项共用）
const BMINI = { height: '24px', minHeight: '24px', fontSize: '11px', padding: '0 7px', borderRadius: '6px', whiteSpace: 'nowrap' };

let pdfScrollAbort = null;

// 读这份 PDF 在 images 表里的占位记录（导入时把「清晰度」存在这里的 renderLevel）
// 读这份 PDF 在 images 表里的占位记录（导入时把「清晰度」存在这里的 renderLevel）
// 注意：用共享的 openDB()，不要每次自己 indexDB.open —— 那会不停地新开连接，
// 连接开着不关会让同一份库之后的读写变慢，甚至升级时被 block。
async function getPlaceholderRecord(pdfId) {
    try {
        const db = await openDB();
        const all = await new Promise((res, rej) => {
            const tx = db.transaction('images', 'readonly');
            const rq = tx.objectStore('images').getAll();
            rq.onsuccess = () => res(rq.result || []);
            rq.onerror = () => rej(rq.error);
        });
        return all.find(i => i && i.type === 'pdf_placeholder' && i.pdfId === pdfId) || null;
    } catch (e) {
        return null;
    }
}

// 全局 PDF 渲染缩放比例
export let pdfRenderScale = parseFloat(localStorage.getItem('kg_pdf_render_scale') || '1.3');

// ============ 统一的偏好读写 ============
// 默认外置：重命名 / 书签 / 划词提取 / 多选 / PDF翻页条 / 插入页。其余收进「更多」。
const DEFAULT_PREFS = {
    nav: true,
    mode: false, layout: false, eye: false, switch: false,
    rename: true, bookmark: true, ocr: true, multi: true,
    thumbnail: false, outline: false, search: false, insert: true
};

// 一次性迁移：旧的「全勾」默认值不算用户自定义，清一次让新默认生效
try {
    if (localStorage.getItem('kg_pdf_prefs_ver') !== '3') {
        localStorage.removeItem('kg_pdf_toolbar_prefs');
        localStorage.setItem('kg_pdf_prefs_ver', '3');
    }
} catch (e) { }

function getPdfPrefs() {
    try {
        const saved = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}');
        return { ...DEFAULT_PREFS, ...saved };
    } catch {
        return { ...DEFAULT_PREFS };
    }
}

function setPdfPref(key, value) {
    const current = getPdfPrefs();
    current[key] = value;
    localStorage.setItem('kg_pdf_toolbar_prefs', JSON.stringify(current));
    window.__pdfPrefsDirty = true;
}

export async function renderPdfViewer({ params, query }) {
    const pdfId = params.id;
    const pointId = query.pointId;
    // 文件夹入口（悬浮球「导入 PDF」）只有 folderId，没有 pointId。
    // 统一记成 queryFolderId，凡是「要落到某张卡片」的操作都在这个文件夹里落一张承接卡。
    const queryFolderId = query.folderId || '';
    const view = document.getElementById('view');
    clear(view);
    //打上专属标记，让 CSS 生效
    view.classList.add('pdf-active-view');
    view.style.display = 'flex';
    view.style.flexDirection = 'column';
    view.style.position = 'relative';

    document.getElementById('page-title').textContent = 'PDF 阅读';
    document.getElementById('btn-back').classList.remove('hidden');
    // 记住「进入阅读器的地方」：returnUrl > folderId > pointId，并存一份 session 兜底
    // （内部跳转如插页/切文档会重建 URL、丢掉 query，靠 session 也能回到原处）
    const backKey = 'kg_pdf_back_' + pdfId;
    const getBackTarget = () => (query && query.returnUrl
        ? decodeURIComponent(query.returnUrl)
        : (query && query.folderId
            ? `#/folder/${query.folderId}`
            : (pointId ? `#/edit-point/${pointId}` : '')));
    const explicitBack = getBackTarget();
    if (explicitBack) { try { sessionStorage.setItem(backKey, explicitBack); } catch (e) { } }

    document.getElementById('btn-back').onclick = () => {
        let target = getBackTarget();
        if (!target) { try { target = sessionStorage.getItem(backKey) || ''; } catch (e) { } }
        if (target) {
            window.location.hash = target;
        } else if (window.history.length > 1) {
            window.history.back();
        } else {
            window.location.hash = '#/resources';
        }
    };

    // 当前 PDF 该归到哪个文件夹：query.folderId → 返回地址里的 #/folder/xxx → 卡片所属文件夹
    function resolveFolderId() {
        if (queryFolderId) return queryFolderId;
        try {
            const fromReturn = String(query.returnUrl ? decodeURIComponent(query.returnUrl) : '').match(/#\/folder\/([^?&]+)/);
            if (fromReturn) return fromReturn[1];
            const fromSession = String(sessionStorage.getItem(backKey) || '').match(/#\/folder\/([^?&]+)/);
            if (fromSession) return fromSession[1];
        } catch (e) { }
        if (pointId) {
            const pt = store.getPoint(pointId);
            if (pt) return pt.taskId || pt.chapterId || '';
        }
        return '';
    }

    // 需要「落到卡片」的操作：卡片入口直接用 pointId；
    // 文件夹入口就在该文件夹里建一张承接卡（同一份 PDF 复用同一张，不会越建越多）
    function ensureAnchorPoint() {
        if (pointId) return pointId;
        const key = 'kg_pdf_anchor_' + pdfId;
        try {
            const cached = localStorage.getItem(key);
            if (cached && store.getPoint(cached)) return cached;
        } catch (e) { }
        const fid = resolveFolderId();
        if (!fid) return '';
        const pt = store.createPoint({
            chapterId: fid,
            taskId: fid,
            content: `📕 ${(pdfRecord && pdfRecord.name) || 'PDF 文档'}`,
            contentFormat: 'text',
        });
        try { localStorage.setItem(key, pt.id); } catch (e) { }
        toastSuccess('已在该文件夹里建好承接卡片');
        return pt.id;
    }

    // 核心状态
    let pdfRecord = null, pdfDoc = null, total = 0, currentPage = 1;
    let pdfDocLevel = 'auto';   // 这份 PDF 当前用的渲染档位（见 utils/pdfRender.js）
    let mode = 'scroll'; // 'scroll' | 'paged'
    let layout = 'single'; 
    let eyeMode = false;
    // 从 localStorage 读取持久化状态
    let bigTextMode = localStorage.getItem('kg_pdf_bigtext') === '1';
    let highContrastMode = localStorage.getItem('kg_pdf_contrast') === '1';
    let darkReaderMode = localStorage.getItem('kg_pdf_darkreader') === '1';
    let sepiaMode = localStorage.getItem('kg_pdf_sepia') === '1';
    let isMulti = false;
    let selectedPages = new Set();
    let dimMode = localStorage.getItem('kg_pdf_dim') === '1';     // 变暗遮罩
    let isFullscreen = false;
    let isOcrMode = false;
    let isScreenshotMode = false; // 截图模式                                        

    // 每次进入重新绑定滚动监听，旧的自动解绑，避免残留
    if (pdfScrollAbort) pdfScrollAbort.abort();
    pdfScrollAbort = new AbortController();
    // 页码悬浮球更新：指向顶栏真实存在的页码输入框
    window.__updatePdfPageFloat = () => {
        const inp = document.getElementById('pdf-page-input');
        if (inp) inp.value = String(currentPage);
    };

    const container = el('div', {
        id: 'pdf-main-container',
        style: {
            display: 'flex', flexDirection: 'column',
            height: '100%', width: '100%',
            overflowY: 'auto', overflowX: 'hidden',
            // 锁死外层，不许回弹
            overscrollBehaviorY: 'contain',
            WebkitOverflowScrolling: 'touch', // 保持 iOS 丝滑滚动
            position: 'relative',
            margin: '0', padding: '0',
            background: eyeMode ? '#F0F5E9' : 'var(--bg)'
        }
    });
    view.appendChild(container);

    async function initPdf(id) {
        try { annotatedBlobCache.clear(); } catch (e) { }   // 从画板回来后强制重读标注
        container.innerHTML = '<div style="padding:20px;text-align:center;">加载中...</div>';
        // 原地重载（插页 / 合并外部文件后会再调一次）：先掐掉旧监听、释放旧文档，
        // 否则滚动监听越叠越多、旧 pdf.js 文档还会一直占着内存。
        if (pdfScrollAbort) pdfScrollAbort.abort();
        pdfScrollAbort = new AbortController();
        window.__pdfRenderFail = 0;
        try {
            pdfRecord = await dbGet('pdfs', id);
            if (!pdfRecord) { container.innerHTML = '<div style="padding:20px;text-align:center;color:#B3261E;">文件丢失（pdfs 表里没有这条记录）</div>'; return; }
            if (!pdfRecord.blob || !pdfRecord.blob.size) {
                container.innerHTML = '<div style="padding:20px;text-align:center;color:#B3261E;">这份 PDF 的数据体是空的（导入时没落库），删掉重新导入即可。</div>';
                return;
            }

            // 这份 PDF 用哪一档清晰度：本 PDF 存过的 → 导入时选的 → 全局默认 → 自动
            try {
                const ph = await getPlaceholderRecord(id);
                pdfDocLevel = resolveDocLevel(id, ph && ph.renderLevel);
            } catch (e) {
                pdfDocLevel = resolveDocLevel(id);
            }

            // 确保 Worker 指向本地文件；引擎缺失时给中文提示，不再静默空白
            if (!ensurePdfJs()) {
                container.innerHTML = `<div style="padding:20px;text-align:center;color:#B3261E;">${missingLibMsg('pdfjsLib')}</div>`;
                return;
            }
            const buf = await pdfRecord.blob.arrayBuffer();

            pdfDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;
            if (!pdfDoc.numPages) {
                container.innerHTML = '<div style="padding:20px;text-align:center;color:#B3261E;">这份 PDF 是 0 页（文件损坏），重新导入。</div>';
                return;
            }
            total = pdfDoc.numPages;

            currentPage = 1;

            //优先读 URL 里的 page 参数
            const urlParams = new URLSearchParams(window.location.hash.split('?')[1]);
            const targetPage = urlParams.get('page');

            if (targetPage) {
                currentPage = parseInt(targetPage);
            } else {
                // 如果 URL 没有，才去读本地缓存
                const savedPage = localStorage.getItem(`kg_pdf_progress_${id}`);
                if (savedPage) {
                    const p = parseInt(savedPage);
                    if (p >= 1 && p <= total) currentPage = p;
                }
            }

            if (currentPage > total) currentPage = total;
            if (currentPage < 1) currentPage = 1;

            selectedPages.clear();

            document.querySelectorAll('#pdf-bottom-float').forEach(el => el.remove());
            document.querySelectorAll('#pdf-page-float').forEach(el => el.remove());

            setTimeout(() => renderUI(), 50);
        } catch (err) {
            console.error('PDF加载崩溃:', err);
            container.innerHTML = `<div style="padding:20px;text-align:center;color:red;">加载失败: ${err.message}</div>`;
        }
    }
    if (location.hash.startsWith('#/pdf-viewer/')) {
        view.style.padding = '0';
        view.style.margin = '0';
    }

    // 重命名
    async function renamePdf() {
        const newName = prompt('重命名文档', pdfRecord.name);
        if (newName && newName.trim() && newName !== pdfRecord.name) {
            pdfRecord.name = newName.trim();
            await dbPut('pdfs', pdfRecord);

            // 同步更新知识点里绑定的旧名称
            const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');
            let changed = false;
            allPoints.forEach(p => {
                if (p.pdfFiles) {
                    p.pdfFiles.forEach(pdf => {
                        if (pdf.id === pdfId) { pdf.name = pdfRecord.name; changed = true; }
                    });
                }
            });
            if (changed) localStorage.setItem('kg_points', JSON.stringify(allPoints));

            // 同步文件夹里挂载的 PDF（悬浮球「导入 PDF」那条路）
            try {
                const folderPdfs = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]');
                let fpChanged = false;
                const bare = pdfRecord.name.replace(/\.pdf$/i, '');
                folderPdfs.forEach(fp => {
                    if (fp.pdfId === pdfId && fp.name !== bare) { fp.name = bare; fpChanged = true; }
                });
                if (fpChanged) {
                    localStorage.setItem('kg_folder_pdfs', JSON.stringify(folderPdfs));
                    if (typeof window.renderSidebar === 'function') window.renderSidebar();
                }
            } catch (e) { console.warn('同步文件夹 PDF 名称失败', e); }

            // 文件夹入口自动建的承接卡也跟着改名
            try {
                const aid = localStorage.getItem('kg_pdf_anchor_' + pdfId);
                if (aid && store.getPoint(aid)) store.updatePoint(aid, { content: `📕 ${pdfRecord.name}` });
            } catch (e) { }

            toastSuccess('已重命名');
            renderUI();
        }
    }

    // ============ 渲染清晰度面板 ============
    function renderQualityInto(content) {
        const current = pdfDocLevel;

        content.appendChild(el('h3', { text: '🔎 渲染清晰度', style: { padding: '10px 14px 2px', margin: '0', fontSize: '15px' } }));
        content.appendChild(el('div', {
            style: { padding: '0 14px 8px', fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.5' },
            text: '「自动」按屏幕像素密度渲染，位图与屏幕 1:1，文字最锐利；页数多、设备卡时可降到 1.0x。仅对当前 PDF 生效。已标注页走合成图，清晰度由导出时决定。'
        }));

        const list = el('div', { style: { padding: '0 14px 8px', display: 'flex', flexDirection: 'column', gap: '5px' } });

        const applyLevel = (id) => {
            pdfDocLevel = id;
            // 只给「这一份 PDF」存档位，不改全局默认（下次导入还是自动，最清晰）
            setDocLevel(pdfId, id);
            const wrap = document.getElementById('pdf-canvas-wrap');
            if (wrap) {
                wrap.innerHTML = '';
                window.__pdfRenderFail = 0;
                renderPages(wrap).then(() => {
                    setTimeout(() => {
                        const t = document.getElementById(`pdf-page-wrap-${currentPage}`);
                        if (t) t.scrollIntoView({ behavior: 'auto', block: 'start' });
                    }, 120);
                });
            }
            toastSuccess('清晰度已切换，正在重新渲染');
            // 面板里刷新选中态
            content.innerHTML = '';
            renderQualityInto(content);
        };

        RENDER_LEVELS.forEach(lv => {
            const active = lv.id === current;
            list.appendChild(el('div', {
                style: {
                    display: 'flex', alignItems: 'center', gap: '8px',
                    padding: '6px 10px', borderRadius: '8px', cursor: 'pointer',
                    background: active ? 'rgba(142,202,230,0.18)' : 'var(--bg)',
                    border: active ? '1px solid var(--primary)' : '1px solid rgba(0,0,0,.06)'
                },
                onClick: () => applyLevel(lv.id)
            }, [
                el('span', { text: active ? '✅' : '○', style: { fontSize: '12px', flexShrink: '0' } }),
                el('div', { style: { flex: '1', minWidth: '0' } }, [
                    el('div', { text: lv.name, style: { fontSize: '12px', fontWeight: active ? '700' : '600', color: active ? 'var(--primary-dark)' : 'var(--text)', lineHeight: '1.3' } }),
                    el('div', { text: lv.desc, style: { fontSize: '10px', color: 'var(--text-2)', marginTop: '1px', lineHeight: '1.35' } })
                ])
            ]));
        });
        content.appendChild(list);

        // 当前实际算出来的倍数（方便判断到底多清晰）
        try {
            const wrap = document.getElementById('pdf-canvas-wrap');
            const firstCanvas = wrap && wrap.querySelector('canvas');
            if (firstCanvas && firstCanvas.width) {
                const cssW = firstCanvas.clientWidth || 1;
                content.appendChild(el('div', {
                    style: { padding: '2px 14px 6px', fontSize: '10px', color: 'var(--text-3)', lineHeight: '1.45' },
                    text: `当前位图 ${firstCanvas.width}×${firstCanvas.height}px，显示宽约 ${Math.round(cssW)}px（像素比 ${window.devicePixelRatio || 1}）`
                }));
            }
        } catch (e) { }

        content.appendChild(el('div', { style: { padding: '0 14px 10px' } }, [
            el('button', {
                class: 'btn btn-sm btn-ghost', text: '🔄 恢复「自动（跟随屏幕）」',
                style: { width: '100%', height: '26px', minHeight: '26px', fontSize: '11px' },
                onClick: () => applyLevel('auto')
            })
        ]));
    }

    // ============ PDF 专属搜索面板 ============
    function renderSearchInto(content) {
        content.appendChild(el('h3', { text: '🔍 搜索文档', style: { padding: '10px 14px 4px', margin: '0', fontSize: '15px' } }));

        let currentScope = 'text'; // text | bookmark | outline
        let history = JSON.parse(localStorage.getItem(`kg_pdf_search_history_${pdfId}`) || '[]');

        // 搜索框容器
        const searchBox = el('div', { style: { padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: '10px' } });
        content.appendChild(searchBox);

        const input = el('input', {
            type: 'text', placeholder: '输入关键词开始搜索...',
            style: { width: '100%', padding: '10px 16px', borderRadius: '24px', border: '1px solid rgba(0,0,0,.1)', outline: 'none', background: 'var(--bg)', fontSize: '14px' }
        });

        //针对手写的处理：提供一次性 OCR 按钮，识别后填入搜索框
        const ocrBtn = el('button', {
            class: 'btn btn-sm btn-ghost', text: '📷 拍照识别手写',
            style: { padding: '6px 12px', borderRadius: '20px', background: 'rgba(142,202,230,0.15)', color: 'var(--primary-dark)', alignSelf: 'flex-start' },
            onClick: () => {
                const fileInput = document.createElement('input');
                fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.capture = 'environment';
                fileInput.onchange = async (e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    toastSuccess('正在识别手写文字...');
                    try {
                        const result = await ocrRecognize(file, 'chi_sim+eng');
                        const text = result.data.text.trim();
                        if (text) { input.value = text; doSearch(); }
                        else { toastError('未识别到文字'); }
                    } catch (err) { toastError('识别失败'); }
                };
                fileInput.click();
            }
        });

        searchBox.appendChild(input);
        searchBox.appendChild(ocrBtn);

        // 分类按钮
        const scopeWrap = el('div', { style: { display: 'flex', gap: '6px', marginTop: '4px' } });
        const scopes = [
            { id: 'text', label: '📝 文本' },
            { id: 'bookmark', label: '📑 书签' },
            { id: 'outline', label: '📋 大纲' }
        ];

        scopes.forEach(s => {
            scopeWrap.appendChild(el('button', {
                class: `btn btn-sm ${currentScope === s.id ? 'btn-primary' : 'btn-ghost'}`,
                text: s.label,
                onClick: (e) => {
                    currentScope = s.id;
                    scopeWrap.querySelectorAll('.btn').forEach(b => b.className = 'btn btn-sm btn-ghost');
                    e.target.className = 'btn btn-sm btn-primary';
                    if (input.value.trim()) doSearch();
                }
            }));
        });
        searchBox.appendChild(scopeWrap);

        // 历史记录与结果容器
        const historyWrap = el('div', { style: { padding: '0 16px 12px', display: 'flex', gap: '6px', flexWrap: 'wrap' } });
        const resultWrap = el('div', { style: { flex: '1', overflowY: 'auto', padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: '8px' } });
        content.appendChild(historyWrap);
        content.appendChild(resultWrap);

        function renderHistory() {
            historyWrap.innerHTML = '';
            if (history.length > 0) {
                historyWrap.appendChild(el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '历史：' }));
                history.forEach(kw => {
                    historyWrap.appendChild(el('span', {
                        style: { fontSize: '12px', padding: '2px 8px', background: 'var(--bg)', borderRadius: '12px', cursor: 'pointer', border: '1px solid rgba(0,0,0,.05)' },
                        text: kw,
                        onClick: () => { input.value = kw; doSearch(); }
                    }));
                });
            }
        }
        renderHistory();

        async function doSearch() {
            const query = input.value.trim().toLowerCase();
            if (!query) return;

            if (!history.includes(query)) {
                history.unshift(query);
                history = history.slice(0, 10);
                localStorage.setItem(`kg_pdf_search_history_${pdfId}`, JSON.stringify(history));
                renderHistory();
            }

            resultWrap.innerHTML = '<div style="text-align:center;color:var(--text-2);padding:20px;">正在搜索...</div>';
            const results = [];

            if (currentScope === 'bookmark') {
                // 搜书签
                let bms = JSON.parse(localStorage.getItem(`kg_pdf_bookmarks_${pdfId}`) || '[]');
                bms = bms.map(b => typeof b === 'number' ? { page: b, note: '' } : b);
                bms.forEach(bm => {
                    if ((bm.note || '').toLowerCase().includes(query) || String(bm.page).includes(query)) {
                        results.push({ type: 'bookmark', title: bm.note || `第 ${bm.page} 页`, desc: `书签，在第 ${bm.page} 页`, page: bm.page });
                    }
                });
            }
            else if (currentScope === 'outline') {
                // 搜大纲
                const outlines = loadOutline();
                const flatten = (nodes) => {
                    nodes.forEach(n => {
                        if (n.title.toLowerCase().includes(query)) {
                            results.push({ type: 'outline', title: n.title, desc: `大纲，跳转到第 ${n.page} 页`, page: n.page });
                        }
                        if (n.children) flatten(n.children);
                    });
                };
                flatten(outlines);
            }
            else {
                // 搜文本（因为 PDF 全文本提取性能太差，我们用“遍历渲染好的 canvas 提取”不太现实。
                // 所以这里通过提取 PDF 的页面内容来实现核心搜索）
                try {
                    for (let i = 1; i <= total; i++) {
                        const page = await pdfDoc.getPage(i);
                        const textContent = await page.getTextContent();
                        const pageText = textContent.items.map(item => item.str).join(' ');
                        if (pageText.toLowerCase().includes(query)) {
                            // 截取匹配的上下文
                            const idx = pageText.toLowerCase().indexOf(query);
                            const snippet = pageText.substring(Math.max(0, idx - 20), Math.min(pageText.length, idx + 30)) + '...';
                            results.push({ type: 'text', title: snippet, desc: `文本匹配，在第 ${i} 页`, page: i });
                        }
                    }
                } catch (e) { console.warn('文本搜索失败', e); }
            }

            resultWrap.innerHTML = '';
            if (results.length === 0) {
                resultWrap.innerHTML = '<div style="text-align:center;color:var(--text-2);padding:20px;">没有找到相关内容</div>';
                return;
            }

            results.forEach(res => {
                let icon = res.type === 'text' ? '📝' : (res.type === 'bookmark' ? '📑' : '📋');
                resultWrap.appendChild(el('div', {
                    style: { padding: '12px', background: 'var(--card)', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)', cursor: 'pointer' },
                    onClick: () => {
                        window.__pdfCloseDrawer();
                        jumpToPage(res.page);
                    }
                }, [
                    el('div', { style: { fontSize: '13px', fontWeight: '600', color: 'var(--primary-dark)' }, text: `${icon} ${res.title}` }),
                    el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginTop: '4px' }, text: res.desc })
                ]));
            });
        }

        // 防抖搜索
        input.oninput = () => {
            clearTimeout(window.__pdfSearchTimer);
            window.__pdfSearchTimer = setTimeout(doSearch, 400);
        };

        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                clearTimeout(window.__pdfSearchTimer);
                doSearch();
            }
        };
    }

    function renderBookmarkInto(content) {
        let bookmarks = JSON.parse(localStorage.getItem(`kg_pdf_bookmarks_${pdfId}`) || '[]');
        bookmarks = bookmarks.map(b => typeof b === 'number' ? { page: b, note: '' } : b);

        let multiMode = false;
        const selectedPages = new Set();
        const thumbCache = new Map();

        function saveBookmarks() {
            localStorage.setItem(`kg_pdf_bookmarks_${pdfId}`, JSON.stringify(bookmarks));
            if (window.__updatePdfPageFloat) window.__updatePdfPageFloat();
        }

        function render() {
            content.innerHTML = '';
            content.appendChild(el('h3', { text: `📑 书签（${bookmarks.length}）`, style: { padding: '10px 14px 4px', margin: '0', fontSize: '15px' } }));

            // 工具条
            content.appendChild(el('div', { style: { display: 'flex', gap: '4px', marginBottom: '6px', padding: '0 14px', flexWrap: 'wrap' } }, [
                el('button', {
                    class: 'btn btn-sm btn-primary', text: '➕ 当前页', style: BMINI,
                    onClick: () => {
                        if (bookmarks.find(b => b.page === currentPage)) { toastError('当前页已在书签中'); return; }
                        bookmarks.push({ page: currentPage, note: '' });
                        saveBookmarks(); render();
                        toastSuccess(`已添加第 ${currentPage} 页`);
                    },
                }),
                el('button', {
                    class: 'btn btn-sm ' + (multiMode ? 'btn-danger' : 'btn-ghost'),
                    text: multiMode ? '✕ 退出' : '☑ 多选', style: BMINI,
                    onClick: () => { multiMode = !multiMode; selectedPages.clear(); render(); },
                }),
                multiMode ? el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: BMINI, onClick: () => { bookmarks.forEach(b => selectedPages.add(b.page)); render(); } }) : null,
                multiMode ? el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: BMINI, onClick: () => { selectedPages.clear(); render(); } }) : null,
                multiMode ? el('button', {
                    class: 'btn btn-sm btn-ghost', text: '📕 全部折叠',
                    onClick: () => {
                        // 递归把所有节点的 expanded 设为 false
                        const collapseAll = (nodes) => nodes.forEach(n => { n.expanded = false; if (n.children) collapseAll(n.children); });
                        collapseAll(outline); render();
                    }
                }) : null,
                multiMode ? el('button', {
                    class: 'btn btn-sm btn-ghost', text: '📖 全部展开',
                    onClick: () => {
                        const expandAll = (nodes) => nodes.forEach(n => { n.expanded = true; if (n.children) expandAll(n.children); });
                        expandAll(outline); render();
                    }
                }) : null,
                multiMode && selectedPages.size > 0 ? el('button', {
                    class: 'btn btn-sm btn-danger', text: `🗑 删除(${selectedPages.size})`,
                    onClick: () => {
                        if (!confirm(`删除 ${selectedPages.size} 个书签？`)) return;
                        bookmarks = bookmarks.filter(b => !selectedPages.has(b.page));
                        selectedPages.clear(); multiMode = false;
                        saveBookmarks(); render();
                    },
                }) : null,
            ]));

            // 列表
            const list = el('div', { style: { padding: '0 14px 10px', display: 'flex', flexDirection: 'column', gap: '5px' } });
            if (bookmarks.length === 0) {
                list.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', textAlign: 'center', padding: '20px' }, text: '暂无书签' }));
            } else {
                bookmarks.sort((a, b) => a.page - b.page);
                for (const bm of bookmarks) {
                    const row = el('div', {
                        style: {
                            display: 'flex', gap: '8px', padding: '5px 6px', background: 'var(--bg)',
                            borderRadius: '7px', alignItems: 'flex-start',
                            border: multiMode && selectedPages.has(bm.page) ? '2px solid var(--primary)' : '1px solid transparent',
                        },
                    });

                    if (multiMode) {
                        row.appendChild(el('input', {
                            type: 'checkbox', checked: selectedPages.has(bm.page),
                            style: { marginTop: '20px' },
                            onChange: (e) => {
                                if (e.target.checked) selectedPages.add(bm.page);
                                else selectedPages.delete(bm.page);
                                render();
                            },
                        }));
                    }

                    const thumb = el('div', {
                        style: { width: '38px', height: '50px', background: '#eee', borderRadius: '4px', overflow: 'hidden', flexShrink: 0, cursor: 'pointer' },
                        onClick: () => { window.__pdfCloseDrawer(); jumpToPage(bm.page); },
                    });
                    row.appendChild(thumb);

                    if (thumbCache.has(bm.page)) {
                        thumb.appendChild(el('img', { src: thumbCache.get(bm.page), style: { width: '100%', height: '100%', objectFit: 'cover' } }));
                    } else {
                        pdfDoc.getPage(bm.page).then(page => {
                            const vp = page.getViewport({ scale: 0.4 });
                            const c = document.createElement('canvas');
                            c.width = vp.width; c.height = vp.height;
                            return page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(() => {
                                const url = c.toDataURL('image/jpeg', 0.7);
                                thumbCache.set(bm.page, url);
                                if (thumb.isConnected) {
                                    thumb.innerHTML = '';
                                    thumb.appendChild(el('img', { src: url, style: { width: '100%', height: '100%', objectFit: 'cover' } }));
                                }
                            });
                        }).catch(() => { thumb.textContent = '📄'; });
                    }

                    const info = el('div', { style: { flex: '1', minWidth: '0' } });
                    info.appendChild(el('div', {
                        style: { fontWeight: '600', fontSize: '12px', cursor: 'pointer', lineHeight: '1.3' },
                        text: `第 ${bm.page} 页`,
                        onClick: () => { window.__pdfCloseDrawer(); jumpToPage(bm.page); },
                    }));

                    info.appendChild(el('textarea', {
                        placeholder: '备注…',
                        value: bm.note || '',
                        style: {
                            width: '100%', marginTop: '3px', padding: '3px 5px',
                            fontSize: '11px', border: '1px solid rgba(0,0,0,.1)',
                            borderRadius: '5px', resize: 'vertical', minHeight: '28px',
                            fontFamily: 'inherit',
                        },
                        onInput: (e) => { bm.note = e.target.value; saveBookmarks(); },
                    }));
                    row.appendChild(info);

                    if (!multiMode) {
                        row.appendChild(el('button', {
                            class: 'btn btn-sm btn-ghost', text: '✕',
                            style: { color: 'var(--danger)', padding: '2px 6px', minHeight: '20px', height: '20px', fontSize: '11px' },
                            onClick: () => {
                                bookmarks = bookmarks.filter(b => b.page !== bm.page);
                                saveBookmarks(); render();
                            },
                        }));
                    }
                    list.appendChild(row);
                }
            }
            content.appendChild(list);
        }

        render();
    }

    function renderThumbnailsInto(content) {
        // 工具条
        const toolRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', padding: '0 16px', flexWrap: 'wrap' } });
        content.appendChild(toolRow);

        const grid = el('div', {
            style: {
                padding: '0 16px 16px',
                display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px',
            },
        });
        content.appendChild(grid);

        let currentSelected = selectedPages;

        function renderTools() {
            toolRow.innerHTML = '';

            // 把按钮分成左右两组，拉开距离
            const leftGroup = el('div', { style: { display: 'flex', gap: '8px' } }, [
                el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '4px 12px' }, onClick: () => { for (let i = 1; i <= total; i++) currentSelected.add(i); renderAll(); } }),
                el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '4px 12px' }, onClick: () => { currentSelected.clear(); renderAll(); } })
            ]);

            const rightGroup = el('div', { style: { display: 'flex', gap: '8px' } });

            if (currentSelected.size > 0) {
                rightGroup.appendChild(el('button', {
                    class: 'btn btn-sm btn-danger', text: `🗑 删除 (${currentSelected.size})`,
                    style: { padding: '4px 12px' },
                    onClick: async () => {
                        if (!confirm(`删除 ${currentSelected.size} 页？`)) return;
                        window.__pdfCloseDrawer();
                        await processPDF('delete');
                    }
                }));
                rightGroup.appendChild(el('button', {
                    class: 'btn btn-sm btn-primary', text: `📤 导出 (${currentSelected.size})`,
                    style: { padding: '4px 12px' },
                    onClick: () => { window.__pdfCloseDrawer(); processPDF('export'); }
                }));
            }

            // 将两组按钮分别靠左和靠右对齐
            toolRow.style.display = 'flex';
            toolRow.style.justifyContent = 'space-between';
            toolRow.style.alignItems = 'center';
            toolRow.appendChild(leftGroup);
            toolRow.appendChild(rightGroup);
        }

        function renderAll() {
            renderTools();
            Array.from(grid.children).forEach((cell) => {
                const pageNum = parseInt(cell.dataset.page);
                const selected = currentSelected.has(pageNum);
                cell.style.borderColor = selected ? 'var(--primary)' : 'transparent';
                cell.style.opacity = selected ? '1' : '0.85';
            });
        }

        for (let i = 1; i <= total; i++) {
            const cell = el('div', {
                'data-page': String(i),
                style: {
                    position: 'relative', background: '#eee', borderRadius: '6px', overflow: 'hidden',
                    cursor: 'pointer', border: '2px solid transparent',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                },
                onClick: () => {
                    if (currentSelected.has(i)) currentSelected.delete(i);
                    else currentSelected.add(i);
                    renderAll();
                },
            });

            const pageLabel = el('div', {
                style: { position: 'absolute', bottom: '0', left: '0', right: '0', background: 'rgba(0,0,0,.6)', color: '#fff', textAlign: 'center', fontSize: '11px', padding: '2px 0', pointerEvents: 'none' },
                text: `第 ${i} 页`,
            });
            cell.appendChild(pageLabel);

            const menuBtn = el('button', {
                style: { position: 'absolute', top: '4px', right: '4px', width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(0,0,0,.65)', color: '#fff', border: 'none', fontSize: '10px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: '10', padding: '0' },
                text: '▼',
                onClick: (e) => { e.stopPropagation(); showThumbMenu(e.target, i); },
            });
            cell.appendChild(menuBtn);

            grid.appendChild(cell);

            (async (pageNum, elCell) => {
                try {
                    const page = await pdfDoc.getPage(pageNum);
                    const vp = page.getViewport({ scale: 0.35 });
                    const c = document.createElement('canvas');
                    c.width = vp.width; c.height = vp.height;
                    c.style.width = '100%'; c.style.height = '100%'; c.style.objectFit = 'contain';
                    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                    elCell.insertBefore(c, elCell.firstChild);
                } catch { }
            })(i, cell);
        }

        function showThumbMenu(anchor, pageNum) {
            const existing = document.getElementById('pdf-thumb-menu');
            if (existing) existing.remove();
            const rect = anchor.getBoundingClientRect();
            const menu = el('div', {
                id: 'pdf-thumb-menu',
                style: { position: 'fixed', top: rect.bottom + 4 + 'px', left: Math.max(8, Math.min(rect.right - 160, window.innerWidth - 170)) + 'px', background: 'var(--card)', border: '1px solid rgba(0,0,0,.1)', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,.15)', zIndex: '999999', minWidth: '160px', padding: '4px' },
            });
            const items = [
                { icon: '📑', label: '加入大纲', fn: () => { addOutlineFromPage(pageNum); } },

                //这里替换成了调用刚刚写的面板函数
                { icon: '🔗', label: '创建连接', fn: () => { openLinkSelector(pageNum, pdfId, total); } },

                {
                    icon: '🖼', label: '导出为图片', fn: async () => {
                        try {
                            toastSuccess('正在生成图片...');
                            const page = await pdfDoc.getPage(pageNum);
                            const vp = page.getViewport({ scale: 2 });
                            const c = document.createElement('canvas');
                            c.width = vp.width; c.height = vp.height;
                            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                            const blob = await new Promise(r => c.toBlob(r, 'image/png'));

                            // 使用底层下载接口 downloadFileWithPath
                            await downloadFileWithPath(blob, `第${pageNum}页.png`, 'image/png', ['.png']);
                        } catch (err) {
                            console.error(err);
                            toastError('导出失败: ' + err.message);
                        }
                    }
                },
                {
                    icon: '📄', label: '导出为 PDF', fn: async () => {
                        try {
                            toastSuccess('正在生成PDF...');
                            const { PDFDocument } = window.PDFLib;
                            const srcDoc = await PDFDocument.load(await pdfRecord.blob.arrayBuffer());
                            const newDoc = await PDFDocument.create();
                            const [p] = await newDoc.copyPages(srcDoc, [pageNum - 1]);
                            newDoc.addPage(p);
                            const bytes = await newDoc.save();
                            const blob = new Blob([bytes], { type: 'application/pdf' });

                            // 使用底层下载接口 downloadFileWithPath
                            await downloadFileWithPath(blob, `第${pageNum}页.pdf`, 'application/pdf', ['.pdf']);
                        } catch (err) {
                            console.error(err);
                            toastError('导出失败: ' + err.message);
                        }
                    }
                },
                {
                    icon: '🗑', label: '删除本页', fn: async () => {
                        if (!confirm(`确定删除第 ${pageNum} 页？`)) return;
                        currentSelected.clear(); currentSelected.add(pageNum);
                        window.__pdfCloseDrawer();
                        await processPDF('delete');
                    }
                },
            ];
            items.forEach(it => {
                menu.appendChild(el('div', {
                    style: { padding: '8px 12px', fontSize: '13px', cursor: 'pointer', borderRadius: '4px', display: 'flex', gap: '8px', alignItems: 'center' },
                    onClick: () => { menu.remove(); it.fn(); },
                    onPointerenter: (e) => { e.currentTarget.style.background = 'var(--bg)'; },
                    onPointerleave: (e) => { e.currentTarget.style.background = 'transparent'; },
                }, [el('span', { text: it.icon }), el('span', { text: it.label })]));
            });
            document.body.appendChild(menu);
            setTimeout(() => {
                const close = (e) => {
                    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', close, true); }
                };
                document.addEventListener('pointerdown', close, true);
            }, 50);
        }

        renderAll();
    }

    // 跳页辅助函数
    async function jumpToPage(pageNum) {
        if (pageNum < 1) pageNum = 1;
        if (pageNum > total) pageNum = total;

        currentPage = pageNum;
        localStorage.setItem(`kg_pdf_progress_${pdfId}`, pageNum);

        if (mode === 'paged') {
            // 单页模式：先把目标页完整画好，再一次性换掉画布 DOM。
            // 不再 renderUI() 整页重建（顶栏/抽屉/监听器全拆一遍就会闪），
            // 标注页也不用等图片解码时才从空白变出来。
            await swapPagedPage(pageNum);
            const inp = document.getElementById('pdf-page-input');
            if (inp) inp.value = String(pageNum);
            document.querySelectorAll('[id^="pdf-page-wrap-"]').forEach(w => { w.style.outline = 'none'; });
            const targetEl = document.getElementById(`pdf-page-wrap-${pageNum}`);
            if (targetEl) targetEl.style.outline = '3px solid var(--primary)';
            return;
        }

        // 滚动模式：用原生 offsetTop 获取绝对高度，彻底规避平板的回弹
        const target = document.getElementById(`pdf-page-wrap-${pageNum}`);
        if (target) {
            // 瞬间跳转，不用 smooth，规避 iOS 的动画冲突
            target.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        setTimeout(() => {
            const pageInput = document.querySelector('.pdf-topbar input[type="number"]');
            if (pageInput) pageInput.value = currentPage;

            document.querySelectorAll('[id^="pdf-page-wrap-"]').forEach(w => { w.style.outline = 'none'; });
            const targetEl = document.getElementById(`pdf-page-wrap-${pageNum}`);
            if (targetEl) targetEl.style.outline = '3px solid var(--primary)';
        }, 50);
    }

    // 单页模式无痕换页：在隐藏容器里把目标页画完，再原子替换，旧页一直撑着不留白。
    async function prerenderPagedPage(pageNum, renderMode) {
        const canvasWrap = document.getElementById('pdf-canvas-wrap');
        const holder = document.createElement('div');
        holder.style.cssText = `position:fixed;left:-99999px;top:0;width:${(canvasWrap && canvasWrap.clientWidth) || container.clientWidth || 800}px;visibility:hidden;pointer-events:none;`;
        document.body.appendChild(holder);
        try {
            const wrap = await renderPage(pageNum, holder, renderMode);
            const draw = pageRenderFns.get(wrap);
            if (draw) await draw(wrap);   // 直接画，不等 IntersectionObserver
            holder.removeChild(wrap);
            return wrap;
        } finally {
            holder.remove();
        }
    }

    async function swapPagedPage(pageNum) {
        const canvasWrap = document.getElementById('pdf-canvas-wrap');
        if (!canvasWrap) { renderUI(); return; }
        const renderMode = layout === 'double' ? 'paged-double' : 'paged-single';
        const start = layout === 'double' ? (pageNum % 2 !== 0 ? pageNum : pageNum - 1) : pageNum;
        const pageNums = layout === 'double' ? [start, Math.min(total, start + 1)] : [pageNum];
        const wraps = [];
        for (const n of pageNums) wraps.push(await prerenderPagedPage(n, renderMode));
        if (layout === 'double') {
            const row = el('div', { style: { display: 'flex', gap: '20px', width: '96%', maxWidth: '1200px', justifyContent: 'center', margin: '24px auto' } });
            wraps.forEach(w => row.appendChild(w));
            canvasWrap.replaceChildren(row);
        } else {
            canvasWrap.replaceChildren(...wraps);
        }
        container.scrollTop = 0;
    }

    // 滚到某一页：目标 DOM 还没生成时反复重试（页多的文档是一页页生成的）
    function scrollToPageReady(pageNum, attempt = 0) {
        const target = document.getElementById(`pdf-page-wrap-${pageNum}`);
        if (target) {
            target.scrollIntoView({ behavior: 'auto', block: 'start' });
            const inp = document.getElementById('pdf-page-input');
            if (inp) inp.value = String(pageNum);
            return;
        }
        if (attempt < 120) setTimeout(() => scrollToPageReady(pageNum, attempt + 1), 150);
    }

    function renderUI() {
        // 1. 清理旧的悬浮球和底部栏，防止重叠
        document.querySelectorAll('#pdf-bottom-float').forEach(el => el.remove());
        document.querySelectorAll('#pdf-page-float').forEach(el => el.remove());
        document.querySelectorAll('#pdf-side-drawer').forEach(el => el.remove());
        document.querySelectorAll('#pdf-side-backdrop').forEach(el => el.remove());

        // 2. 全局滚动监听
        window.addEventListener('scroll', () => {
            let closestPage = currentPage;
            let minDiff = Infinity;
            document.querySelectorAll('.pdf-page-wrap').forEach(wrap => {
                const rect = wrap.getBoundingClientRect();
                const diff = Math.abs(rect.top - 100);
                if (diff < minDiff) {
                    minDiff = diff;
                    const p = parseInt(wrap.dataset.page);
                    if (!isNaN(p)) closestPage = p;
                }
            });
            if (currentPage !== closestPage) {
                currentPage = closestPage;
                localStorage.setItem(`kg_pdf_progress_${pdfId}`, currentPage);
                if (window.__updatePdfPageFloat) window.__updatePdfPageFloat();
            }
            // 实时记录当前滚动的精确像素位置
            const scrollContainer = document.querySelector('.pdf-scroll-container') || container;
            if (scrollContainer) {
                sessionStorage.setItem(`kg_pdf_scroll_${pdfId}`, scrollContainer.scrollTop);
            }
        }, { signal: pdfScrollAbort.signal });

        container.innerHTML = '';
        container.style.height = 'calc(100vh - 42px)';
        container.style.overflow = 'auto';
        container.style.background = eyeMode ? '#F0F5E9' : 'var(--bg)';

        // ============ 3. 读取配置 ============
        let currentPrefs = { ...DEFAULT_PREFS };
        try {
            const saved = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}');
            currentPrefs = { ...currentPrefs, ...saved };
        } catch { }

        // ============ 4. 侧边栏宽度计算 ============
        const sidebarEl = document.getElementById('sidebar');
        const isSidebarCollapsed = sidebarEl && (sidebarEl.classList.contains('collapsed') || sidebarEl.style.display === 'none');
        const sidebarWidth = isSidebarCollapsed ? 0 : (sidebarEl ? sidebarEl.offsetWidth : 0);

        // ============ 5. 定义工具图纸 ============
        // 多选模式下的小按钮（顶栏只有 44px 高，按钮必须压紧）
        const miniTool = (text, title, cls, onClick) => el('button', {
            class: `btn btn-sm ${cls}`, text, title,
            style: { height: '22px', minHeight: '22px', fontSize: '10px', padding: '0 5px', borderRadius: '6px', whiteSpace: 'nowrap' },
            onClick
        });

        // 多选「✅ 确认」：显示所选页，并在这里直接删除 / 导出
        function openMultiConfirm() {
            if (!selectedPages.size) { toastError('请先点选页面，再确认'); return; }
            const nums = [...selectedPages].sort((a, b) => a - b);
            const preview = nums.slice(0, 30).join('、') + (nums.length > 30 ? ` …（共 ${nums.length} 页）` : '');
            const btnStyle = { height: '28px', minHeight: '28px', fontSize: '12px', padding: '0 9px', borderRadius: '7px' };

            const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
            const box = el('div', {
                class: 'confirm-box confirm-box--compact',
                style: { maxWidth: '340px', padding: '14px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }
            }, [
                el('div', { text: `✅ 已选 ${nums.length} 页`, style: { fontSize: '14px', fontWeight: '700' } }),
                el('div', {
                    text: preview,
                    style: { fontSize: '12px', color: 'var(--text-2)', lineHeight: '1.6', maxHeight: '80px', overflowY: 'auto', wordBreak: 'break-all', padding: '8px 10px', borderRadius: '8px', background: 'var(--bg)' }
                }),
                el('div', { class: 'confirm-actions', style: { display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' } }, [
                    el('button', { class: 'btn btn-sm btn-ghost', text: '继续选页', style: btnStyle, onClick: () => mask.remove() }),
                    el('button', {
                        class: 'btn btn-sm btn-primary', text: '📤 导出选中页', style: btnStyle,
                        onClick: () => { mask.remove(); processPDF('export'); }
                    }),
                    el('button', {
                        class: 'btn btn-sm btn-danger', text: `🗑 删除这 ${nums.length} 页`, style: btnStyle,
                        onClick: async () => {
                            mask.remove();
                            isMulti = false;
                            await processPDF('delete');
                        }
                    }),
                ])
            ]);
            document.body.appendChild(mask);
        }

        const toolsMap = {
            mode: {
                render: () => [
                    { id: 'paged', label: '📖 翻页' },
                    { id: 'scroll', label: '📜 滚动' }
                ].map(m => el('button', { class: 'btn btn-sm ' + (mode === m.id ? 'btn-primary' : 'btn-ghost'), text: m.label, style: { height: '22px', minHeight: '22px', fontSize: '10px', padding: '0 5px', borderRadius: '6px', whiteSpace: 'nowrap' }, onClick: () => { mode = m.id; renderUI(); } }))
            },
            layout: {
                render: () => [
                    { id: 'single', label: '单页' },
                    { id: 'double', label: '双页' }
                ].map(l => el('button', { class: 'btn btn-sm ' + (layout === l.id ? 'btn-primary' : 'btn-ghost'), text: l.label, style: { height: '22px', minHeight: '22px', fontSize: '10px', padding: '0 5px', borderRadius: '6px', whiteSpace: 'nowrap' }, onClick: () => { layout = l.id; renderUI(); } }))
            },
            eye: { render: () => el('button', { class: 'btn btn-sm ' + (eyeMode ? 'btn-primary' : 'btn-ghost'), text: '🌿', title: '护眼', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => { eyeMode = !eyeMode; renderUI(); } }) },
            multi: {
                render: () => {
                    if (!isMulti) {
                        return miniTool('☑ 多选', '多选页面', 'btn-ghost', () => {
                            isMulti = true; selectedPages.clear(); renderUI();
                        });
                    }
                    return el('div', {
                        style: { display: 'flex', alignItems: 'center', gap: '3px', padding: '1px 3px', borderRadius: '6px', background: 'rgba(142,202,230,.18)', height: '24px' }
                    }, [
                        el('span', {
                            text: `已选 ${selectedPages.size} 页`,
                            style: { fontSize: '10px', fontWeight: '700', color: 'var(--primary-dark)', whiteSpace: 'nowrap' }
                        }),
                        miniTool('全选', '选中全部页面', 'btn-ghost', () => {
                            for (let i = 1; i <= total; i++) selectedPages.add(i);
                            renderUI();
                        }),
                        miniTool('反选', '反转当前选择：已选变未选，未选变已选', 'btn-ghost', () => {
                            const next = new Set();
                            for (let i = 1; i <= total; i++) if (!selectedPages.has(i)) next.add(i);
                            selectedPages.clear();
                            next.forEach(p => selectedPages.add(p));
                            renderUI();
                        }),
                        miniTool('🗑 删除', `删除选中的 ${selectedPages.size} 页`, 'btn-danger', () => {
                            if (!selectedPages.size) { toastError('请先点选页面'); return; }
                            if (!confirm(`确定删除选中的 ${selectedPages.size} 页吗？`)) return;
                            isMulti = false;
                            processPDF('delete');
                        }),
                        miniTool('✅ 确认', '确认并执行删除/导出', 'btn-ghost', openMultiConfirm),
                        miniTool('✕', '退出多选', 'btn-ghost', () => {
                            isMulti = false; selectedPages.clear(); renderUI();
                        }),
                    ]);
                }
            },
            switch: {
                render: () => el('button', {
                    class: 'btn btn-sm btn-ghost', text: '📂', title: '切换文档', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' },
                    onClick: () => window.__pdfOpenDrawer((content) => renderRecentFilesInto(content)),
                }),
            }
        };

        // ============ 6. 生成可见 / 隐藏工具列表 ============
        const visibleTools = [];
        if (currentPrefs.mode) visibleTools.push(...toolsMap.mode.render());
        if (currentPrefs.layout) visibleTools.push(...toolsMap.layout.render());
        if (currentPrefs.eye) visibleTools.push(toolsMap.eye.render());
        if (currentPrefs.multi) visibleTools.push(toolsMap.multi.render());
        if (currentPrefs.switch) visibleTools.push(toolsMap.switch.render());

        const hiddenTools = [];
        if (currentPrefs.eye === false) hiddenTools.push(toolsMap.eye.render());
        if (currentPrefs.multi === false) hiddenTools.push(toolsMap.multi.render());
        if (currentPrefs.switch === false) hiddenTools.push(toolsMap.switch.render());
        if (currentPrefs.mode === false) hiddenTools.push(...toolsMap.mode.render());
        if (currentPrefs.layout === false) hiddenTools.push(...toolsMap.layout.render());

        if (currentPrefs.ocr === false) hiddenTools.push(el('button', { class: 'btn btn-sm btn-ghost', text: '🔤', title: '划词提取', onClick: () => { isOcrMode = !isOcrMode; renderUI(); } }));
        if (currentPrefs.search === false) hiddenTools.push(el('button', { class: 'btn btn-sm btn-ghost', text: '🔍', title: '搜索', onClick: () => window.__pdfOpenDrawer((content) => renderSearchInto(content)) }));
        if (currentPrefs.bookmark === false) hiddenTools.push(el('button', { class: 'btn btn-sm btn-ghost', text: '📑', title: '书签', onClick: () => window.__pdfOpenDrawer((content) => renderBookmarkInto(content)) }));
        if (currentPrefs.thumbnail === false) hiddenTools.push(el('button', { class: 'btn btn-sm btn-ghost', text: '🗂', title: '缩略图', onClick: () => window.__pdfOpenDrawer((content) => renderThumbnailsInto(content)) }));
        if (currentPrefs.outline === false) hiddenTools.push(el('button', { class: 'btn btn-sm btn-ghost', text: '📋', title: '大纲', onClick: () => window.__pdfOpenDrawer((content) => renderOutlineInto(content)) }));

        // ============ 7. 组装顶栏 ============
        const topBar = el('div', {
            class: 'pdf-topbar',
            style: {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '0 12px',
                margin: '0',
                height: '44px',                //固定 44px
                minHeight: '44px',             //最小也是 44px
                maxHeight: '44px',             //最大也是 44px（绝杀！）
                borderBottom: '1px solid rgba(0,0,0,.05)',
                background: 'var(--card)',
                position: 'sticky',
                top: '0',
                zIndex: '100',
                flexShrink: '0',
                boxShadow: '0 2px 4px rgba(0,0,0,.04)',
                width: '100%',
                boxSizing: 'border-box',
                overflow: 'hidden'             //把多余的下坠内容直接切掉！
            }
        }, [
            // 左侧：文件名
            el('span', { style: { fontWeight: 'bold', fontSize: '14px', color: 'var(--text)', flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '200px', lineHeight: '1' }, text: pdfRecord.name }),

            // 右侧：工具集合
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', overflowX: 'auto', whiteSpace: 'nowrap', paddingLeft: '8px', height: '100%' } }, [

                // 1. 翻页组件
                currentPrefs.nav !== false ? (() => {
                    const group = el('div', { style: { display: 'flex', alignItems: 'center', gap: '1px', background: 'var(--bg)', padding: '1px 2px', borderRadius: '6px', border: '1px solid rgba(0,0,0,0.06)', height: '24px' } }); //控制翻页组件高度

                    // 上一页
                    group.appendChild(el('button', {
                        class: 'btn btn-sm btn-ghost', text: '‹', title: '上一页',
                        style: { padding: '0 4px', height: '22px', minHeight: '22px', fontSize: '14px' },
                        onClick: (e) => {
                            e.preventDefault();
                            if (currentPage > 1) {
                                jumpToPage(currentPage - 1);
                            } else {
                                toastError('已经是第一页了');
                            }
                        }
                    }));

                    // 页码输入框
                    group.appendChild(el('input', {
                        id: 'pdf-page-input', type: 'number', value: String(currentPage),
                        style: { width: '32px', height: '22px', padding: '0', textAlign: 'center', fontSize: '11px', fontWeight: 'bold', border: '1px solid rgba(0,0,0,0.1)', background: 'var(--card)', borderRadius: '4px', outline: 'none' },
                        onkeydown: (e) => {
                            if (e.key === 'Enter') {
                                const val = parseInt(e.target.value);
                                if (val >= 1 && val <= total) {
                                    jumpToPage(val);
                                } else {
                                    e.target.value = String(currentPage);
                                }
                            }
                        }
                    }));

                    group.appendChild(el('span', { style: { fontSize: '11px', color: 'var(--text-2)', padding: '0 1px' }, text: `/ ${total}` }));

                    // 下一页
                    group.appendChild(el('button', {
                        class: 'btn btn-sm btn-ghost', text: '›', title: '下一页',
                        style: { padding: '0 4px', height: '22px', minHeight: '22px', fontSize: '14px' },
                        onClick: (e) => {
                            e.preventDefault();
                            if (currentPage < total) {
                                jumpToPage(currentPage + 1);
                            } else {
                                toastError('已经是最后一页了');
                            }
                        }
                    }));

                    return group;
                })() : null,

                // 2. 专业标注
                el('button', {
                    class: 'btn btn-sm btn-primary',
                    text: 'PDF标注',
                    style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '11px', fontWeight: '600', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center' },
                    onClick: async () => {
                        // ... 你的原有逻辑不变 ...
                        toastSuccess('正在准备画板...');
                        const pageWrap = document.getElementById(`pdf-page-wrap-${currentPage}`);
                        if (!pageWrap) return;
                        const c = pageWrap.querySelector('canvas');
                        const canvas = document.createElement('canvas');
                        canvas.width = c.width; canvas.height = c.height;
                        const ctx = canvas.getContext('2d');
                        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height);
                        ctx.drawImage(c, 0, 0, canvas.width, canvas.height);
                        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));

                        const { dbPut } = await import('../db.js');
                        const pageTag = `pdf_${pdfId}_page_${currentPage}`;
                        const existing = await dbGet('images', pageTag);
                        await dbPut('images', {
                            id: pageTag,
                            originalBlob: existing ? existing.originalBlob : blob,
                            annotatedBlob: existing ? existing.annotatedBlob : blob,
                            strokeBlob: existing ? existing.strokeBlob : null,
                            width: canvas.width, height: canvas.height, dpr: window.devicePixelRatio || 1,
                            source: pageTag, name: pageTag,
                            createdAt: existing ? existing.createdAt : new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                        });

                        const anchorId = ensureAnchorPoint();
                        if (anchorId) {
                            const pt = store.getPoint(anchorId);
                            if (pt) {
                                if (!pt.imageIds) pt.imageIds = [];
                                if (!pt.imageIds.includes(pageTag)) {
                                    pt.imageIds.push(pageTag);
                                    store.updatePoint(pt.id, { imageIds: pt.imageIds });
                                }
                            }
                        }

                        const returnUrl = encodeURIComponent(window.location.hash);
                        window.location.hash = `#/annotate/${pageTag}?pointId=${anchorId || ''}&pdfId=${pdfId}&folderId=${queryFolderId}&page=${currentPage}&returnUrl=${returnUrl}&isPdf=true`;
                    }
                }),

                // 2.1 渲染清晰度（按屏幕像素 / 手动档位）
                el('button', {
                    class: 'btn btn-sm btn-ghost', text: '🔎', title: '渲染清晰度',
                    style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' },
                    onClick: () => window.__pdfOpenDrawer((content) => renderQualityInto(content))
                }),

                // 3. 独立工具
                currentPrefs.rename ? el('button', { class: 'btn btn-sm btn-ghost', text: '✏️', title: '重命名', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => renamePdf() }) : null,
                currentPrefs.bookmark ? el('button', { class: 'btn btn-sm btn-ghost', text: '📑', title: '书签', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => window.__pdfOpenDrawer((content) => renderBookmarkInto(content)) }) : null,
                currentPrefs.search !== false ? el('button', { class: 'btn btn-sm btn-ghost', text: '🔍', title: '搜索', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => window.__pdfOpenDrawer((content) => renderSearchInto(content)) }) : null,
                currentPrefs.thumbnail ? el('button', { class: 'btn btn-sm btn-ghost', text: '🗂', title: '缩略图', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => window.__pdfOpenDrawer((content) => renderThumbnailsInto(content)) }) : null,
                currentPrefs.outline ? el('button', { class: 'btn btn-sm btn-ghost', text: '📋', title: '大纲', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => window.__pdfOpenDrawer((content) => renderOutlineInto(content)) }) : null,
                currentPrefs.ocr !== false ? el('button', { class: 'btn btn-sm btn-ghost', text: '🔤', title: 'OCR', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px', background: isOcrMode ? 'var(--primary)' : '', color: isOcrMode ? '#fff' : '' }, onClick: () => { isOcrMode = !isOcrMode; renderUI(); } }) : null,
                currentPrefs.insert !== false ? el('button', {
                    class: 'btn btn-sm btn-ghost',
                    text: '➕',
                    title: '插入新页面',
                    style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' },
                    onClick: () => openInsertPageModal()
                }) : null,

                //挂载设置里勾选的工具
                ...visibleTools,

                el('button', {
                    class: 'btn btn-sm btn-ghost', text: '⛶', title: '全屏',
                    style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' },
                    onClick: () => {
                        isFullscreen = !isFullscreen;
                        const viewEl = document.getElementById('view');
                        const topbar = document.getElementById('topbar');

                        if (isFullscreen) {
                            // 进入全屏模式
                            if (topbar) topbar.style.display = 'none';
                            if (viewEl) {
                                viewEl.style.setProperty('padding', '0', 'important');
                                viewEl.style.setProperty('height', '100vh', 'important');
                                viewEl.style.setProperty('overflow', 'hidden', 'important');
                            }
                        } else {
                            // 退出全屏模式
                            if (topbar) topbar.style.display = '';
                            if (viewEl) {
                                //不用 cssText = '' 暴力清除，而是精准清空我们加的内联样式
                                viewEl.style.removeProperty('padding');
                                viewEl.style.removeProperty('height');
                                viewEl.style.removeProperty('overflow');
                            }
                        }
                        renderUI();
                    }
                }),

                // 更多工具菜单
                (() => {
                    if (hiddenTools.length === 0) return null;
                    return el('button', {
                        class: 'btn btn-sm btn-ghost', text: '⋮', title: '更多工具',
                        style: { padding: '0 5px', height: '24px', minHeight: '24px', fontSize: '14px', fontWeight: 'bold' },
                        onClick: (e) => {
                            e.stopPropagation();
                            document.querySelectorAll('.pdf-extra-menu').forEach(m => m.remove());
                            const menu = el('div', { class: 'pdf-extra-menu', style: { position: 'fixed', top: (e.clientY + 24) + 'px', left: Math.max(10, e.clientX - 150) + 'px', background: 'var(--card)', boxShadow: '0 4px 16px rgba(0,0,0,0.2)', borderRadius: '12px', padding: '10px', display: 'flex', gap: '10px', flexWrap: 'wrap', maxWidth: '300px', border: '1px solid rgba(0,0,0,.08)', zIndex: '999999' } }, hiddenTools);
                            document.body.appendChild(menu);
                            setTimeout(() => {
                                const closeMenu = (ev) => { if (!menu.contains(ev.target) && ev.target.textContent !== '⋮') { menu.remove(); document.removeEventListener('pointerdown', closeMenu, true); } };
                                document.addEventListener('pointerdown', closeMenu, true);
                            }, 50);
                        }
                    });
                })(),

                el('button', { class: 'btn btn-sm btn-ghost', text: '⚙️', title: '设置', style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px' }, onClick: () => window.__pdfOpenDrawer((content) => renderSettingsInto(content)) })
            ])
        ]);
        container.appendChild(topBar);

        //“ⓘ”功能说明按钮 (代替长按) 
        const infoBtn = el('button', {
            class: 'btn btn-sm btn-ghost', text: 'ⓘ', title: '功能说明',
            style: { width: '24px', height: '24px', minHeight: '24px', padding: 0, fontSize: '13px', marginLeft: '4px' },
            onClick: (e) => {
                e.preventDefault();
                const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });

                // 用 HTML 模板直接写，排版更清晰，而且确保了 <b> 标签的渲染
                const descContainer = document.createElement('div');
                descContainer.style.cssText = `
        font-size: 13px; 
        color: var(--text); 
        line-height: 1.8; 
        margin: 12px 0; 
        max-height: 60vh; 
        overflow-y: auto;
        padding-right: 8px;
    `;

                descContainer.innerHTML = `
        <div style="margin-bottom:8px;font-weight:600;color:var(--primary)">📄 阅读与翻页</div>
        <ul style="padding-left: 20px; margin: 0 0 12px 0;">
            <li><b>‹ / ›</b>：上一页 / 下一页</li>
            <li><b>单页 / 双页</b>：切换页面布局（适合平板阅读）</li>
            <li><b>📖 翻页 / 📜 滚动</b>：切换阅读模式</li>
            <li><b>⛶</b>：全屏沉浸阅读</li>
        </ul>

        <div style="margin-bottom:8px;font-weight:600;color:var(--primary)">🎨 标注与工具</div>
        <ul style="padding-left: 20px; margin: 0 0 12px 0;">
            <li><b>🎨 专业标注</b>：进入独立画板，在 PDF 上画线、做笔记</li>
            <li><b>🔤</b>：划词 OCR 提取文字</li>
            <li><b>➕</b>：插入新页（答题卡/横线纸/错题纸等）</li>
            <li><b>🔍</b>：搜索当前文档的内容（支持全文、书签、大纲）</li>
            <li><b>🌿</b>：护眼模式（绿色背景）</li>
        </ul>

        <div style="margin-bottom:8px;font-weight:600;color:var(--primary)">📑 导航与管理</div>
        <ul style="padding-left: 20px; margin: 0 0 12px 0;">
            <li><b>📑</b>：书签管理（当前页添加书签）</li>
            <li><b>🗂</b>：缩略图总览（快速跳页/批量操作）</li>
            <li><b>📋</b>：大纲目录（自动识别或手动编辑）</li>
            <li><b>☑</b>：多选模式（批量删除、导出页面）</li>
            <li><b>📂</b>：切换文档 / 导入新 PDF</li>
            <li><b>✏️</b>：重命名当前文档</li>
        </ul>

        <div style="margin-bottom:8px;font-weight:600;color:var(--primary)">💡 小提示</div>
        <ul style="padding-left: 20px; margin: 0;">
            <li>长按 PDF 页面任意位置，可以快速进入画板。</li>
            <li>页面右上角的 ⚙️ 里可以自定义顶栏按钮的显示/隐藏。</li>
            <li>如果按钮太多挤不下，会被自动收进 <b>⋮</b> 更多菜单里。</li>
        </ul>
    `;

                const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '90%' } }, [
                    el('h3', { text: '💡 当前页面按钮说明', style: { marginBottom: '8px' } }),
                    descContainer, //把原生的节点塞进来
                    el('div', { class: 'confirm-actions', style: { marginTop: '16px' } }, [
                        el('button', { class: 'btn btn-primary', text: '我知道了', onClick: () => mask.remove() })
                    ])
                ]);

                mask.appendChild(box);
                document.body.appendChild(mask);
            }
        });
        // 把 infoBtn 插到顶栏的“设置”齿轮前面
        const topbarRight = topBar.querySelector('div[style*="display: flex"]');
        if (topbarRight) {
            topbarRight.insertBefore(infoBtn, topbarRight.lastElementChild);
        }

        // 8. 彻底废除推挤式布局，永远 100% 宽度
        const updateLayout = () => {
            container.style.marginLeft = '0';
            container.style.width = '100%';
            const bar = document.querySelector('.pdf-topbar');
            if (bar) bar.style.left = '0';
        };
        updateLayout();

        // 9. 画布渲染区
        const scrollWrap = el('div', { style: { width: '100%', display: 'block', paddingBottom: '50px' } });
        const canvasWrap = el('div', { id: 'pdf-canvas-wrap', style: { display: 'block', width: '100%', padding: '10px 0 50px 0' } });
        scrollWrap.appendChild(canvasWrap);
        container.appendChild(scrollWrap);

        renderPages(canvasWrap).then(() => {
            // 兜底：整本都没画出一页时给出可操作提示，而不是留一片白
            setTimeout(() => {
                const painted = canvasWrap.querySelector('canvas[data-rendered="1"]');
                if (!painted && total > 0) {
                    canvasWrap.insertBefore(el('div', {
                        style: { padding: '20px', textAlign: 'center', color: 'var(--text-2)', fontSize: '14px', lineHeight: '1.8' },
                        innerHTML: '页面没能渲染出来。<br>可试试：切到「单页」模式 / 点顶部 🔎 把清晰度降到 1.0x / 重新导入该 PDF。'
                    }), canvasWrap.firstChild);
                }
            }, 800);
        });

        // 当 PDF 页面渲染完后，强制立刻滚动到当前页
        // 页数多的时候 DOM 是一页一页生成出来的，100ms 时目标页常常还不存在，
        // 所以改成有限次重试，插页后一定能落到刚插入的那一页（而不是停在第 1 页）。
        setTimeout(() => scrollToPageReady(currentPage), 100);

        // 11. 侧边抽屉初始化
        let sidePref = 'right';
        try { sidePref = localStorage.getItem('kg_pdf_side_pref') || 'right'; } catch { }

        const drawerBackdrop = el('div', {
            id: 'pdf-side-backdrop',
            style: { position: 'fixed', inset: '0', background: 'rgba(0,0,0,.3)', zIndex: '99998', display: 'none' },
            onClick: () => closeDrawer(),
        });
        document.body.appendChild(drawerBackdrop);

        const sideDrawer = el('div', {
            id: 'pdf-side-drawer',
            style: {
                position: 'fixed', top: '0', bottom: '0', width: 'min(360px, 88vw)',
                background: 'var(--card)', boxShadow: '0 0 20px rgba(0,0,0,.2)',
                zIndex: '99999', display: 'flex', flexDirection: 'column',
                transition: 'transform .25s ease',
                [sidePref === 'right' ? 'right' : 'left']: '0',
                transform: sidePref === 'right' ? 'translateX(110%)' : 'translateX(-110%)',
            },
        });
        document.body.appendChild(sideDrawer);

        function openDrawer(contentFn, side) {
            if (side && side !== sidePref) {
                sidePref = side;
                localStorage.setItem('kg_pdf_side_pref', side);
                sideDrawer.style.right = '';
                sideDrawer.style.left = '';
                sideDrawer.style[side === 'right' ? 'right' : 'left'] = '0';
                sideDrawer.style.transform = side === 'right' ? 'translateX(110%)' : 'translateX(-110%)';
            }
            sideDrawer.innerHTML = '';

            const sideSwitch = el('div', { style: { padding: '5px 14px 0', display: 'flex', justifyContent: 'flex-end', flexShrink: 0 } }, [
                el('button', {
                    class: 'btn btn-sm btn-ghost',
                    text: sidePref === 'right' ? '⇤ 左侧' : '右侧 ⇥',
                    style: { height: '22px', minHeight: '22px', fontSize: '11px', padding: '0 6px' },
                    onClick: () => { const newSide = sidePref === 'right' ? 'left' : 'right'; closeDrawer(); setTimeout(() => openDrawer(contentFn, newSide), 300); },
                }),
            ]);
            sideDrawer.appendChild(sideSwitch);

            const content = el('div', { style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column' } });
            sideDrawer.appendChild(content);
            contentFn(content);

            drawerBackdrop.style.display = 'block';
            requestAnimationFrame(() => { sideDrawer.style.transform = 'translateX(0)'; });
        }

        function closeDrawer() {
            sideDrawer.style.transform = sidePref === 'right' ? 'translateX(110%)' : 'translateX(-110%)';
            drawerBackdrop.style.display = 'none';
            if (window.__pdfPrefsDirty) {
                window.__pdfPrefsDirty = false;
                setTimeout(() => renderUI(), 300);
            }
        }

        window.__pdfOpenDrawer = openDrawer;
        window.__pdfCloseDrawer = closeDrawer;
    }


    function renderSettingsInto(content) {
        content.appendChild(el('h3', { text: '⚙️ 设置', style: { padding: '10px 14px 4px', margin: '0', fontSize: '15px' } }));

        //直接写辅助函数，绕过内存中的 prefs 变量
        function getPrefs() {
            try { return JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}'); }
            catch { return {}; }
        }

        function setPref(key, val) {
            const p = getPrefs();
            p[key] = val;
            localStorage.setItem('kg_pdf_toolbar_prefs', JSON.stringify(p));
            window.__pdfPrefsDirty = true; // 通知顶部按钮重建
        }

        const toolsMap = {
            mode: {
                render: () => [
                    { id: 'paged', label: '📖 翻页' },
                    { id: 'scroll', label: '📜 滚动' },
                ].map(m => el('button', { class: 'btn btn-sm ' + (mode === m.id ? 'btn-primary' : 'btn-ghost'), text: m.label, onClick: () => { mode = m.id; window.__pdfCloseDrawer(); renderUI(); } })),
            },
            layout: {
                render: () => [
                    { id: 'single', label: '单页' },
                    { id: 'double', label: '双页' },
                ].map(l => el('button', { class: 'btn btn-sm ' + (layout === l.id ? 'btn-primary' : 'btn-ghost'), text: l.label, onClick: () => { layout = l.id; window.__pdfCloseDrawer(); renderUI(); } })),
            },
            eye: { render: () => el('button', { class: 'btn btn-sm ' + (eyeMode ? 'btn-primary' : 'btn-ghost'), text: '🌿 护眼', onClick: () => { eyeMode = !eyeMode; window.__pdfCloseDrawer(); renderUI(); } }) },
            multi: { render: () => el('button', { class: 'btn btn-sm ' + (isMulti ? 'btn-danger' : 'btn-ghost'), text: isMulti ? '✕ 退出多选' : '☑ 多选', onClick: () => { isMulti = !isMulti; selectedPages.clear(); window.__pdfCloseDrawer(); renderUI(); } }) },
        };

        // 阅读模式
        content.appendChild(el('div', { style: { padding: '0 14px 8px' } }, [
            el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px', fontWeight: '600' }, text: '阅读模式' }),
            el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } }, toolsMap.mode.render()),
        ]));

        // 页面布局
        content.appendChild(el('div', { style: { padding: '0 14px 8px', borderTop: '1px solid rgba(0,0,0,.05)', paddingTop: '8px' } }, [
            el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px', fontWeight: '600' }, text: '页面布局' }),
            el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } }, toolsMap.layout.render()),
        ]));

        // 其他
        content.appendChild(el('div', { style: { padding: '0 14px 8px', borderTop: '1px solid rgba(0,0,0,.05)', paddingTop: '8px' } }, [
            el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px', fontWeight: '600' }, text: '其他' }),
            el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } }, [
                toolsMap.eye.render(),
                toolsMap.multi.render(),
            ]),
        ]));

        // 显示模式
        content.appendChild(el('div', { style: { padding: '0 14px 8px', borderTop: '1px solid rgba(0,0,0,.05)', paddingTop: '8px' } }, [
            el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px', fontWeight: '600' }, text: '显示模式' }),
            el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
                el('button', { class: 'btn btn-sm ' + (bigTextMode ? 'btn-primary' : 'btn-ghost'), text: '🔍 大文字', onClick: () => { bigTextMode = !bigTextMode; window.__pdfCloseDrawer(); renderUI(); } }),
                el('button', { class: 'btn btn-sm ' + (highContrastMode ? 'btn-primary' : 'btn-ghost'), text: '🌗 高对比度', onClick: () => { highContrastMode = !highContrastMode; window.__pdfCloseDrawer(); renderUI(); } }),
                el('button', { class: 'btn btn-sm ' + (darkReaderMode ? 'btn-primary' : 'btn-ghost'), text: '🌑 暗色反色', onClick: () => { darkReaderMode = !darkReaderMode; window.__pdfCloseDrawer(); renderUI(); } }),
                el('button', { class: 'btn btn-sm ' + (sepiaMode ? 'btn-primary' : 'btn-ghost'), text: '📜 羊皮纸', onClick: () => { sepiaMode = !sepiaMode; window.__pdfCloseDrawer(); renderUI(); } }),
                el('button', {
                    class: 'btn btn-sm ' + (dimMode ? 'btn-primary' : 'btn-ghost'),
                    text: '🌘 变暗遮罩',
                    onClick: () => {
                        dimMode = !dimMode;
                        localStorage.setItem('kg_pdf_dim', dimMode ? '1' : '0');
                        window.__pdfCloseDrawer();
                        renderUI();
                    }
                }),
            ]),
        ]));

        // 外置工具栏显示列表
        // 外置工具栏显示列表
        const prefsHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
            el('div', { style: { fontSize: '12px', color: 'var(--text-2)', fontWeight: '600' }, text: '外置工具栏显示' }),
            el('div', { style: { display: 'flex', gap: '4px' } }, [
                el('button', {
                    class: 'btn btn-sm btn-ghost', text: '全选',
                    style: { fontSize: '11px', padding: '1px 6px', minHeight: '20px', height: '20px' },
                    onClick: () => {
                        const cbs = document.querySelectorAll('#pdf-prefs-container input[type="checkbox"]');
                        let p = {};
                        try { p = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}'); } catch { }
                        cbs.forEach(cb => {
                            cb.checked = true;
                            if (cb.dataset.key) p[cb.dataset.key] = true;
                        });
                        localStorage.setItem('kg_pdf_toolbar_prefs', JSON.stringify(p));
                        window.__pdfPrefsDirty = true;
                    }
                }),
                el('button', {
                    class: 'btn btn-sm btn-ghost', text: '全不选',
                    style: { fontSize: '11px', padding: '1px 6px', minHeight: '20px', height: '20px' },
                    onClick: () => {
                        const cbs = document.querySelectorAll('#pdf-prefs-container input[type="checkbox"]');
                        let p = {};
                        try { p = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}'); } catch { }
                        cbs.forEach(cb => {
                            cb.checked = false;
                            if (cb.dataset.key) p[cb.dataset.key] = false;
                        });
                        localStorage.setItem('kg_pdf_toolbar_prefs', JSON.stringify(p));
                        window.__pdfPrefsDirty = true;
                    }
                })
            ])
        ]);

        content.appendChild(el('div', { style: { padding: '0 14px 10px', borderTop: '1px solid rgba(0,0,0,.05)', paddingTop: '8px' } }, [
            prefsHeader,
            el('div', { id: 'pdf-prefs-container', style: { display: 'flex', flexDirection: 'column', gap: '1px' } })
        ]));

        // 强制在渲染完后，独立注入勾选框
        requestAnimationFrame(() => {
            const container = document.getElementById('pdf-prefs-container');
            if (!container) return;
            container.innerHTML = '';

            let currentPrefs = { ...DEFAULT_PREFS };
            try {
                const saved = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}');
                currentPrefs = { ...currentPrefs, ...saved };
            } catch { }

            // 在设置面板中提供 toolsMap，供勾选项渲染使用
            const toolsMap = {
                mode: { render: () => [] }, // 占位
                layout: { render: () => [] },
                eye: { render: () => null },
                multi: { render: () => null },
                switch: { render: () => null }
            };

            const visibleTools = [];
            if (currentPrefs.mode) visibleTools.push(...toolsMap.mode.render());
            if (currentPrefs.layout) visibleTools.push(...toolsMap.layout.render());
            if (currentPrefs.eye) visibleTools.push(toolsMap.eye.render());
            if (currentPrefs.multi) visibleTools.push(toolsMap.multi.render());
            if (currentPrefs.switch) visibleTools.push(toolsMap.switch.render());

            const list = [
                ['rename', '✏️ 重命名'],
                ['nav', 'PDF翻页条'],
                ['bookmark', '📑 书签'],
                ['thumbnail', '🗂 缩略图总览'],
                ['outline', '📋 大纲'],
                ['mode', '📖 阅读模式'],
                ['layout', '单页/双页'],
                ['eye', '🌿 护眼'],
                ['ocr', '🔤 划词提取'],
                ['search', '🔍 搜索PDF'],
                ['insert', '➕ 插入页'],
                ['multi', '☑ 多选'],
                ['switch', '📂 切换文档'],
            ];

            let savedPrefs = {};
            try {
                savedPrefs = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}');
            } catch { }

            list.forEach(([key, label]) => {
                const isChecked = savedPrefs[key] === undefined
                    ? DEFAULT_PREFS[key] === true
                    : savedPrefs[key] !== false;
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = isChecked;
                cb.dataset.key = key;

                //这里是记忆的核心：只要勾选，立刻存进本地
                cb.onclick = (e) => {
                    let p = {};
                    try { p = JSON.parse(localStorage.getItem('kg_pdf_toolbar_prefs') || '{}'); } catch { }
                    p[key] = e.target.checked;
                    localStorage.setItem('kg_pdf_toolbar_prefs', JSON.stringify(p));
                    window.__pdfPrefsDirty = true;
                };

                const labelEl = document.createElement('label');
                labelEl.style.cssText = 'display:flex; align-items:center; gap:6px; font-size:12px; cursor:pointer; padding:1px 0';
                labelEl.appendChild(cb);

                const spanEl = document.createElement('span');
                spanEl.textContent = label;
                labelEl.appendChild(spanEl);

                container.appendChild(labelEl);
            });
        });

        // 底部两个辅助按钮：并排一行，尺寸收小
        content.appendChild(el('div', { style: { padding: '0 14px 10px', display: 'flex', gap: '6px' } }, [
            el('button', {
                class: 'btn btn-sm btn-primary',
                text: '✅ 应用并刷新',
                style: { flex: '1', height: '26px', minHeight: '26px', fontSize: '11px', padding: '0 6px' },
                onClick: () => {
                    window.__pdfPrefsDirty = false;
                    window.__pdfCloseDrawer();
                    setTimeout(() => renderUI(), 300);
                }
            }),
            el('button', {
                class: 'btn btn-sm btn-ghost', text: '🔄 恢复全部',
                style: { flex: '1', height: '26px', minHeight: '26px', fontSize: '11px', padding: '0 6px', color: 'var(--danger)', border: '1px solid rgba(239,71,111,0.3)' },
                onClick: () => {
                    localStorage.removeItem('kg_pdf_toolbar_prefs');
                    window.__pdfPrefsDirty = true;
                    window.__pdfCloseDrawer();
                    setTimeout(() => renderUI(), 300);
                }
            })
        ]));
    }

    // 读取/保存大纲
    function loadOutline() {
        try { return JSON.parse(localStorage.getItem(`kg_pdf_outline_${pdfId}`) || '[]'); }
        catch { return []; }
    }
    function renderOutlineInto(content) {
        let outline = loadOutline();
        if (!Array.isArray(outline)) outline = [];

        let multiMode = false;
        const selectedNodes = new Set(); // 用于存放选中的节点对象

        // 辅助：递归收集所有节点（用于一键全选）
        function getAllNodes(nodes, result = []) {
            nodes.forEach(n => {
                result.push(n);
                if (n.children && n.children.length > 0) getAllNodes(n.children, result);
            });
            return result;
        }

        // 辅助：递归删除节点
        function removeNodes(nodes, toRemoveSet) {
            for (let i = nodes.length - 1; i >= 0; i--) {
                if (toRemoveSet.has(nodes[i])) {
                    nodes.splice(i, 1);
                } else if (nodes[i].children && nodes[i].children.length > 0) {
                    removeNodes(nodes[i].children, toRemoveSet);
                }
            }
        }

        function render() {
            content.innerHTML = '';
            content.appendChild(el('h3', { text: `📋 大纲树`, style: { padding: '10px 14px 4px', margin: '0', fontSize: '15px' } }));

            // ============ 顶部工具栏 ============
            const toolRow = el('div', { style: { display: 'flex', gap: '4px', marginBottom: '7px', padding: '0 14px', flexWrap: 'wrap' } }, [
                el('button', {
                    class: 'btn btn-sm ' + (multiMode ? 'btn-danger' : 'btn-ghost'),
                    text: multiMode ? '✕ 退出' : '☑ 多选',
                    style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: '22px' }, //调小
                    onClick: () => { multiMode = !multiMode; selectedNodes.clear(); render(); }
                }),
                multiMode ? el('button', {
                    class: 'btn btn-sm btn-ghost', text: '全选',
                    style: { padding: '4px 8px', fontSize: '12px' },
                    onClick: () => { getAllNodes(outline).forEach(n => selectedNodes.add(n)); render(); }
                }) : null,
                multiMode ? el('button', {
                    class: 'btn btn-sm btn-ghost', text: '全不选',
                    style: { padding: '4px 8px', fontSize: '12px' },
                    onClick: () => { selectedNodes.clear(); render(); }
                }) : null,
                multiMode && selectedNodes.size > 0 ? el('button', {
                    class: 'btn btn-sm btn-danger', text: `🗑 删除(${selectedNodes.size})`,
                    style: { padding: '4px 8px', fontSize: '12px' },
                    onClick: () => {
                        if (confirm(`确定删除选中的 ${selectedNodes.size} 条大纲及其子级吗？`)) {
                            removeNodes(outline, selectedNodes);
                            selectedNodes.clear(); multiMode = false;
                            saveOutline(outline); render();
                        }
                    }
                }) : null,

                // 非多选时显示的按钮
                !multiMode ? el('button', {
                    class: 'btn btn-sm btn-primary', text: '➕ 添加',
                    style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: '22px' }, //调小
                    onClick: () => addNode(null)
                }) : null,
                !multiMode ? el('button', {
                    class: 'btn btn-sm btn-ghost', text: '🔍 识别',
                    style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: '22px' }, //调小
                    onClick: async () => {
                        toastSuccess('正在识别…');
                        const detected = await autoDetectOutline();
                        if (!detected || detected.length === 0) { toastError('无内置大纲'); return; }
                        if (!confirm(`识别到 ${detected.length} 个主目录，是否替换当前大纲？`)) return;
                        outline = detected; saveOutline(outline); render();
                    }
                }) : null,
                !multiMode && outline.length > 0 ? el('button', {
                    class: 'btn btn-sm btn-danger', text: '🗑 清空',
                    style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: '22px' }, //调小
                    onClick: () => {
                        if (confirm('清空所有大纲？')) { outline = []; saveOutline(outline); render(); }
                    }
                }) : null,
            ]);
            content.appendChild(toolRow);

            // ============ 树状列表 ============
            const list = el('div', { style: { padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: '4px' } });

            if (outline.length === 0) {
                list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '32px' }, text: '暂无大纲' }));
            } else {
                function renderTree(nodes, parentArray, depth = 0) {
                    nodes.forEach((node, index) => {
                        if (!node.children) node.children = [];
                        if (node.expanded === undefined) node.expanded = true;
                        const isChecked = selectedNodes.has(node);
                        const isCurrent = currentPage === node.page;

                        const row = el('div', {
                            style: {
                                display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 8px',
                                background: isChecked ? 'rgba(239,71,111,.1)' : (isCurrent ? 'rgba(142,202,230,0.15)' : 'transparent'),
                                border: isChecked ? '1px solid var(--danger)' : (isCurrent ? '1px solid var(--primary)' : '1px solid transparent'),
                                borderRadius: '6px', cursor: 'pointer',
                                marginLeft: (depth * 16) + 'px',
                                transition: 'all 0.2s'
                            }
                        });

                        // 1. 多选/折叠
                        if (multiMode) {
                            row.appendChild(el('input', {
                                type: 'checkbox', checked: isChecked,
                                style: { margin: '0 4px 0 0', cursor: 'pointer' },
                                onChange: (e) => { e.target.checked ? selectedNodes.add(node) : selectedNodes.delete(node); render(); }
                            }));
                        }

                        if (node.children.length > 0) {
                            row.appendChild(el('button', {
                                style: { background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)', padding: '0 4px' },
                                text: node.expanded ? '▼' : '▶',
                                onClick: (e) => { e.stopPropagation(); node.expanded = !node.expanded; render(); }
                            }));
                        } else {
                            row.appendChild(el('span', { style: { width: multiMode ? '12px' : '20px', display: 'inline-block' } }));
                        }

                        // 2. 点击跳转与标题（自动高亮当前页）
                        const isCurrentPage = node.page === currentPage;
                        row.appendChild(el('span', {
                            style: {
                                flex: '1', fontSize: '13px', fontWeight: (depth === 0 || isCurrentPage) ? '600' : '400',
                                cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                                color: isChecked ? 'var(--danger)' : (isCurrentPage ? 'var(--primary-dark)' : 'inherit'),
                                background: isCurrentPage ? 'rgba(142,202,230,0.15)' : 'transparent',
                                padding: isCurrentPage ? '2px 6px' : '0',
                                borderRadius: isCurrentPage ? '4px' : '0'
                            },
                            text: `${node.title} (P${node.page})`,
                            onClick: () => { if (!multiMode) { window.__pdfCloseDrawer(); jumpToPage(node.page); } else { selectedNodes.has(node) ? selectedNodes.delete(node) : selectedNodes.add(node); render(); } }
                        }));

                        // 3. 操作按钮（非多选时显示）
                        if (!multiMode) {
                            const actions = el('div', { style: { display: 'flex', gap: '2px' } }, [
                                el('button', { class: 'btn btn-sm btn-ghost', text: '➕', title: '添加子级', style: { padding: '2px 4px', minHeight: '20px', fontSize: '12px' }, onClick: (e) => { e.stopPropagation(); addNode(node); } }),
                                el('button', { class: 'btn btn-sm btn-ghost', text: '✏️', title: '修改', style: { padding: '2px 4px', minHeight: '20px', fontSize: '12px' }, onClick: (e) => { e.stopPropagation(); editNode(node); } }),
                                el('button', {
                                    class: 'btn btn-sm btn-ghost', text: '✕', title: '删除', style: { padding: '2px 4px', minHeight: '20px', fontSize: '12px', color: 'var(--danger)' }, onClick: (e) => {
                                        e.stopPropagation();
                                        if (confirm(`删除「${node.title}」及其子级？`)) { parentArray.splice(index, 1); saveOutline(outline); render(); }
                                    }
                                }),
                            ]);
                            row.appendChild(actions);
                        }
                        list.appendChild(row);

                        // 递归渲染子级
                        if (node.expanded && node.children.length > 0) {
                            renderTree(node.children, node.children, depth + 1);
                        }
                    });
                }
                renderTree(outline, outline);
            }
            content.appendChild(list);
        }

        //辅助：自定义的大纲输入弹窗（标题 + 页码）
        function openOutlineEditModal(defaultTitle, defaultPage, onSave) {
            const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
            const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px' } });
            mask.appendChild(box);

            box.appendChild(el('h3', { text: '📝 编辑大纲' }));

            // 标题输入
            const titleInput = el('input', {
                type: 'text', value: defaultTitle || '',
                placeholder: '输入大纲标题（如：第一章）',
                style: { width: '100%', padding: '8px 12px', marginBottom: '12px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.15)', fontSize: '14px' }
            });
            box.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' }, text: '大纲标题' }));
            box.appendChild(titleInput);

            // 页码输入
            const pageInput = el('input', {
                type: 'number', min: '1', max: String(total), value: String(defaultPage || currentPage),
                style: { width: '100%', padding: '8px 12px', marginBottom: '16px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.15)', fontSize: '14px' }
            });
            box.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' }, text: `跳转页码 (1 - ${total})` }));
            box.appendChild(pageInput);

            // 按钮
            box.appendChild(el('div', { class: 'confirm-actions' }, [
                el('button', {
                    class: 'btn btn-primary', text: '确定',
                    onClick: () => {
                        const title = titleInput.value.trim() || `第 ${pageInput.value} 页`;
                        const page = parseInt(pageInput.value);
                        if (!page || page < 1 || page > total) { toastError('页码无效'); return; }
                        mask.remove();
                        onSave(title, page);
                    }
                }),
                el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
            ]));

            document.body.appendChild(mask);
            setTimeout(() => titleInput.focus(), 100); // 自动聚焦到标题
        }

        //添加节点（调用自定义弹窗）
        function addNode(parentNode) {
            openOutlineEditModal('', currentPage, (title, page) => {
                const newNode = { title, page, children: [], expanded: true };
                if (parentNode) {
                    if (!parentNode.children) parentNode.children = [];
                    parentNode.children.push(newNode);
                    parentNode.expanded = true;
                } else {
                    outline.push(newNode);
                }
                saveOutline(outline); render(); toastSuccess('已添加');
            });
        }

        //修改节点（调用自定义弹窗）
        function editNode(node) {
            openOutlineEditModal(node.title, node.page, (title, page) => {
                node.title = title;
                node.page = page;
                saveOutline(outline); render(); toastSuccess('已修改');
            });
        }

        render();
    }

    function addOutlineFromPage(pageNum) {
        const title = prompt(`为第 ${pageNum} 页添加大纲标题：`);
        if (title === null) return;
        const outline = loadOutline();
        outline.push({ title: title || `第 ${pageNum} 页`, page: pageNum });
        saveOutline(outline);
        toastSuccess('已加入大纲');
    }

    function saveOutline(outline) {
        localStorage.setItem(`kg_pdf_outline_${pdfId}`, JSON.stringify(outline));
    }

    // 自动识别 PDF 原书大纲
    async function autoDetectOutline() {
        try {
            const rawOutline = await pdfDoc.getOutline();
            if (!rawOutline || rawOutline.length === 0) return null;

            async function walk(items) {
                const result = [];
                for (const it of items) {
                    let pageNum = 0;
                    if (typeof it.dest === 'string') {
                        try {
                            const dest = await pdfDoc.getDestination(it.dest);
                            const ref = dest?.[0];
                            if (ref && typeof ref === 'object') { const idx = await pdfDoc.getPageIndex(ref); pageNum = idx + 1; }
                        } catch { }
                    } else if (Array.isArray(it.dest)) {
                        try {
                            const ref = it.dest[0];
                            if (ref && typeof ref === 'object') { const idx = await pdfDoc.getPageIndex(ref); pageNum = idx + 1; }
                        } catch { }
                    }

                    const node = { title: it.title || '未命名', page: pageNum || 1, children: [], expanded: true };
                    if (it.items && it.items.length > 0) {
                        node.children = await walk(it.items); //递归识别子级
                    }
                    result.push(node);
                }
                return result;
            }

            return await walk(rawOutline);
        } catch { return null; }
    }

    async function openOutlinePanel() {
        let outline = loadOutline();
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' } });
        mask.appendChild(box);

        function renderList() {
            listWrap.innerHTML = '';

            if (currentTab === 'pdf') {
                for (let i = 1; i <= Math.min(50, currentPdfPages); i++) {
                    if (i === pageNum) continue;
                    listWrap.appendChild(el('button', {
                        class: 'btn btn-ghost',
                        style: { justifyContent: 'flex-start', padding: '8px 12px', fontSize: '13px', border: '1px solid rgba(0,0,0,.05)' },
                        text: `跳转到第 ${i} 页`,
                        onClick: () => {
                            let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                            links.push({ sourcePage: pageNum, targetPage: i, targetTitle: `第 ${i} 页` });
                            localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                            toastSuccess(`已生成连接：当前页 ➡️ 第 ${i} 页`);
                            mask.remove();
                        }
                    }));
                }
            }
            else if (currentTab === 'otherPdf') {
                //放弃查库，直接显示导入按钮
                listWrap.appendChild(el('button', {
                    class: 'btn btn-primary',
                    text: '📁 从本地选择 PDF 并关联',
                    style: { width: '100%', marginBottom: '10px' },
                    onClick: () => {
                        const input = document.createElement('input');
                        input.type = 'file';
                        input.accept = 'application/pdf';
                        input.onchange = async () => {
                            const file = input.files[0];
                            if (!file) return;

                            const newPdfId = uuid();
                            // 保护性写入，防止非本地服务器环境下的 dbPut 报错
                            try {
                                if (typeof dbPut === 'function') {
                                    await dbPut('pdfs', { id: newPdfId, blob: file, name: file.name, createdAt: new Date().toISOString() });
                                }
                            } catch (e) { console.warn('存库失败，不影响本次关联'); }

                            const targetP = prompt(`已导入「${file.name}」\n要跳转到第几页？`, '1');
                            if (!targetP) return;

                            let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                            links.push({
                                sourcePage: pageNum,
                                targetPdfId: newPdfId,
                                targetPdfName: file.name,
                                targetPage: parseInt(targetP),
                                targetTitle: `${file.name} (第${targetP}页)`
                            });
                            localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                            toastSuccess(`已生成外部连接！`);
                            mask.remove();
                        };
                        input.click();
                    }
                }));

                // 尝试读取历史，失败了就不显示，绝不报错卡死
                try {
                    if (typeof dbAll === 'function') {
                        dbAll('pdfs').then(allPdfs => {
                            if (!allPdfs) return;
                            const otherPdfs = allPdfs.filter(p => p.id !== pdfId);
                            if (otherPdfs.length > 0) {
                                listWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', margin: '8px 0 4px' }, text: '或选择已导入的文档：' }));
                                otherPdfs.forEach(p => {
                                    listWrap.appendChild(el('button', {
                                        class: 'btn btn-ghost',
                                        style: { justifyContent: 'flex-start', padding: '8px 12px', fontSize: '13px', border: '1px solid rgba(0,0,0,.05)' },
                                        text: `📄 ${p.name}`,
                                        onClick: () => {
                                            const targetP = prompt(`要跳转到「${p.name}」的第几页？`, '1');
                                            if (!targetP) return;

                                            let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                                            links.push({
                                                sourcePage: pageNum,
                                                targetPdfId: p.id,
                                                targetPdfName: p.name,
                                                targetPage: parseInt(targetP),
                                                targetTitle: `${p.name} (第${targetP}页)`
                                            });
                                            localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                                            toastSuccess(`已生成跨文档连接`);
                                            mask.remove();
                                        }
                                    }));
                                });
                            }
                        }).catch(e => console.warn('获取列表失败', e));
                    }
                } catch (e) { }
            }
            else if (currentTab === 'point') {
                // 保持原本的
                if (allPoints.length === 0) {
                    listWrap.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '20px' }, text: '暂无知识点' }));
                } else {
                    allPoints.slice(0, 30).forEach(p => {
                        listWrap.appendChild(el('button', {
                            class: 'btn btn-ghost',
                            style: { justifyContent: 'flex-start', padding: '8px 12px', fontSize: '13px', border: '1px solid rgba(0,0,0,.05)' },
                            text: p.content ? p.content.slice(0, 20) + '...' : '未命名知识点',
                            onClick: () => {
                                let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                                links.push({ sourcePage: pageNum, targetPointId: p.id, targetTitle: (p.content || '').slice(0, 10) + '...' });
                                localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                                toastSuccess(`已建立双向连接`);
                                mask.remove();
                            }
                        }));
                    });
                }
            }
        }

        await renderList();
        document.body.appendChild(mask);
    }

    // 从缩略图菜单直接「加入大纲」
    function openOutlineAddPanel(pageNum) {
        const title = prompt(`为第 ${pageNum} 页添加大纲标题：`);
        if (title === null) return;
        const outline = loadOutline();
        outline.push({ title: title || `第 ${pageNum} 页`, page: pageNum });
        saveOutline(outline);
        toastSuccess('已加入大纲');
    }

    // 登记当前仍在渲染的任务，切页/缩放重建 DOM 前统一取消，避免 pdf.js 渲染任务泄漏与叠绘竞态
    const activeRenderTasks = new Set();

    // 【大 PDF 优化】几百页共用 1 个 IntersectionObserver，不再每页 new 一个。
    // 渲染函数存 WeakMap：页面节点移除时自动释放，不会泄漏。
    // 标注页合成图缓存：翻上一页/下一页时不再每次读 IndexedDB + 解码 Blob
    const annotatedBlobCache = new Map();
    const pageRenderFns = new WeakMap();
    const pageObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const fn = pageRenderFns.get(entry.target);
            if (fn) fn(entry.target);
        }
    }, { rootMargin: '500px' });

    function cancelAllRenderTasks() {
        activeRenderTasks.forEach(t => { try { t.cancel(); } catch (e) { } });
        activeRenderTasks.clear();
        try { pageObserver.disconnect(); } catch (e) { }   // 旧页全部不再观察
    }

    async function renderPages(canvasWrap) {
        cancelAllRenderTasks();   // DOM 即将被清空，先掐掉上一批还在跑的渲染任务
        canvasWrap.innerHTML = '<div style="padding:20px;color:var(--text-2);">正在渲染...</div>';
        await new Promise(r => setTimeout(r, 50));
        canvasWrap.innerHTML = '';

        if (mode === 'scroll') {
            if (layout === 'single') {
                for (let i = 1; i <= total; i++) await renderPage(i, canvasWrap, 'scroll-single');
            } else {
                for (let i = 1; i <= total; i += 2) {
                    const row = el('div', { style: { display: 'flex', gap: '12px', width: '96%', maxWidth: '1000px', justifyContent: 'center', margin: '0 auto 12px' } });
                    await renderPage(i, row, 'scroll-double');
                    if (i + 1 <= total) await renderPage(i + 1, row, 'scroll-double');
                    canvasWrap.appendChild(row);
                }
            }
        } else {
            if (layout === 'single') {
                await renderPage(currentPage, canvasWrap, 'paged-single');
            } else {
                const start = currentPage % 2 !== 0 ? currentPage : currentPage - 1;
                const end = Math.min(total, start + 1);
                const row = el('div', { style: { display: 'flex', gap: '20px', width: '96%', maxWidth: '1200px', justifyContent: 'center', margin: '24px auto' } });
                for (let i = start; i <= end; i++) await renderPage(i, row, 'paged-double');
                canvasWrap.appendChild(row);
            }
        }
    }

    async function renderPage(num, parent, renderMode) {
        const page = await pdfDoc.getPage(num);
        const baseVp = page.getViewport({ scale: 1 });

        let widthStyle = '92%', marginStyle = '0 auto', boxShadowStyle = '0 4px 12px rgba(0,0,0,0.08)', borderRadiusStyle = '6px';
        if (renderMode === 'scroll-single') { widthStyle = '100%'; marginStyle = '0 auto'; boxShadowStyle = 'none'; borderRadiusStyle = '0'; }
        else if (renderMode === 'scroll-double') { widthStyle = '49%'; marginStyle = '0'; boxShadowStyle = 'none'; borderRadiusStyle = '0'; }
        else if (renderMode === 'paged-single') { widthStyle = '92%'; marginStyle = '24px auto'; }
        else if (renderMode === 'paged-double') { widthStyle = '48%'; }

        const isSelected = selectedPages.has(num);
        const wrap = el('div', {
            style: {
                position: 'relative', width: widthStyle, margin: marginStyle,
                maxWidth: renderMode.includes('double') ? '500px' : '800px',
                overflow: 'hidden', boxShadow: boxShadowStyle, borderRadius: borderRadiusStyle,
                cursor: 'pointer',
                outline: (isMulti && selectedPages.has(num)) ? '4px solid var(--primary)' : (!isMulti && currentPage === num) ? '3px solid var(--primary)' : 'none',
                opacity: (isMulti && selectedPages.has(num)) ? '0.7' : '1',
                background: (isMulti && selectedPages.has(num)) ? 'rgba(142, 202, 230, 0.3)' : 'transparent',
                transition: 'all 0.2s'
            },
            id: `pdf-page-wrap-${num}`,
        });

        //直接读取完整的预览图（无蓝框，带文字）
        const c = document.createElement('canvas');
        // 【大 PDF 优化】开局只建 0.1x 极小位图，靠 height:auto 按同样宽高比撑出版面。
        // 原来开局就按 1.5x 建图，300 页 A4 ≈ 1.3GB，哪怕只看第 1 页也全占着。
        // 真正的位图尺寸在滚到这一页时按「实际显示宽 × 屏幕像素密度」重算，见下方共用 observer。
        c.width = Math.max(1, Math.floor(baseVp.width * 0.1));
        c.height = Math.max(1, Math.floor(baseVp.height * 0.1));
        c.style.display = 'block'; c.style.width = '100%'; c.style.height = 'auto';

        // 懒加载核心逻辑：渲染函数注册到共用观察器，不再每页 new 一个 Observer
        pageRenderFns.set(wrap, async (target) => {
                if (c.dataset.rendered === '1') return;
                c.dataset.rendered = '1';          // 先占位，防同页并发重入
                let keep = true;                   // false = 本次失败，需回滚重试
                let thisTask = null;               // 页级任务：共用 observer 下多页并发，不能用全局 renderTask

                // 关键：按「这一页实际显示的 CSS 宽度 × 屏幕像素密度」算位图，
                // 让位图与屏幕 1:1，彻底解决 CSS 拉伸导致的发虚。
                const cssWidth = c.clientWidth || wrap.clientWidth || 0;
                const renderScale = computePageScale(baseVp.width, cssWidth, pdfDocLevel, window.devicePixelRatio || 1);
                const hiVp = page.getViewport({ scale: renderScale });
                const bmpW = Math.max(1, Math.floor(hiVp.width));
                const bmpH = Math.max(1, Math.floor(hiVp.height));
                if (c.width !== bmpW || c.height !== bmpH) {
                    c.width = bmpW;      // 重设尺寸会清空画布，所以必须在这里、渲染之前做
                    c.height = bmpH;
                }

                try {
                    // 已标注页：直接用笔迹合成图（主键查 + Map 缓存，翻页不再重复读库/解码）
                    let savedAnnotated = null;
                    const annKey = `pdf_${pdfId}_page_${num}`;
                    try {
                        if (annotatedBlobCache.has(annKey)) {
                            savedAnnotated = annotatedBlobCache.get(annKey);
                        } else {
                            const matched = await dbGet('images', annKey);
                            savedAnnotated = matched && matched.annotatedBlob ? matched.annotatedBlob : null;
                            annotatedBlobCache.set(annKey, savedAnnotated);
                        }
                    } catch (e) { annotatedBlobCache.set(annKey, null); }

                    if (savedAnnotated) {
                        const url = URL.createObjectURL(savedAnnotated);
                        const img = new Image();
                        await new Promise(r => { img.onload = r; img.onerror = r; img.src = url; });
                        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                        URL.revokeObjectURL(url);
                    } else {
                        // 页级任务：只登记自己的，不再 cancel 别页的全局 renderTask
                        thisTask = page.render({ canvasContext: c.getContext('2d'), viewport: hiVp });
                        activeRenderTasks.add(thisTask);
                        await thisTask.promise;   // 整个 render 调用必须一起包住
                    }
                } catch (e) {
                    keep = false;
                    const cancelled = e && (e.name === 'RenderingCancelledException' || /cancel/i.test(e.message || ''));
                    if (!cancelled) {
                        console.warn(`第 ${num} 页渲染失败`, e);
                        window.__pdfRenderFail = (window.__pdfRenderFail || 0) + 1;
                        if (window.__pdfRenderFail === 1) toastError(`PDF 渲染失败：${e.message || e}`);
                    }
                } finally {
                    if (thisTask) activeRenderTasks.delete(thisTask);
                    if (!keep) {
                        // 失败就把标志位撤了并观察下一页，否则永远白着不再重画
                        c.dataset.rendered = '';
                        try { c.getContext('2d').clearRect(0, 0, c.width, c.height); } catch (e) { }
                    } else {
                        c.dataset.ready = '1';            // 真正画完了，放大镜这时才抓图
                        pageObserver.unobserve(target);   // 共用 observer 用 unobserve，别整套断开
                    }
                }
        });
        pageObserver.observe(wrap);

        // 滤镜组合
        const filters = [];
        if (eyeMode) filters.push('sepia(0.4) contrast(0.9) brightness(0.95)');
        if (highContrastMode) filters.push('contrast(1.5) saturate(0.8)');
        if (sepiaMode) filters.push('sepia(0.7) contrast(1.1) brightness(0.95)');
        if (darkReaderMode) filters.push('invert(0.9) hue-rotate(180deg)');
        if (bigTextMode) {
            c.style.transform = 'scale(1.15)';
            c.style.transformOrigin = 'top left';
            c.style.marginBottom = '10px';
            wrap.style.overflow = 'auto';
            wrap.style.maxHeight = '80vh';
        }
        if (filters.length > 0) c.style.filter = filters.join(' ');

        if (dimMode) {
            wrap.appendChild(el('div', {
                style: { position: 'absolute', inset: '0', background: 'rgba(0, 0, 0, 0.45)', pointerEvents: 'none', zIndex: '1' }
            }));
        }

        wrap.appendChild(c);

        // ============ 长按进入画板 ============
        wrap.style.cursor = 'pointer';
        wrap.style.userSelect = 'none';

        let touchTimer = null;

        const triggerGoToAnnotator = () => {
            const toast = document.createElement('div');
            toast.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.8);color:#fff;padding:8px 16px;border-radius:8px;z-index:999999;font-size:14px;';
            toast.textContent = '正在准备画板...';
            document.body.appendChild(toast);

            try {
                const targetImageId = `pdf_${pdfId}_page_${num}`;
                document.body.removeChild(toast);
                const returnUrl = encodeURIComponent(window.location.hash);

                //不传图了，只传 PDF 的 ID 和页码！
                window.location.hash = `#/annotate/${targetImageId}?returnUrl=${returnUrl}&isPdf=true&pdfId=${pdfId}&page=${num}`;

            } catch (err) {
                document.body.removeChild(toast);
                alert('保存失败：' + err.message);
            }
        };

        const cancelLongPress = () => {
            clearTimeout(touchTimer);
        };

        // 监听手指长按
        wrap.addEventListener('touchstart', (e) => {
            if (e.target.closest('button')) return;
            if (e.touches.length > 1) return;
            startLongPress();
        }, { passive: false });

        wrap.addEventListener('touchend', cancelLongPress);
        wrap.addEventListener('touchmove', cancelLongPress);

        // 监听鼠标长按
        wrap.addEventListener('mousedown', (e) => {
            if (e.target.closest('button')) return;
            startLongPress();
        });
        wrap.addEventListener('mouseup', cancelLongPress);
        wrap.addEventListener('mouseleave', cancelLongPress);

        function startLongPress() {
            // 就地标注时，长按留给画笔，不要再跳完整画板
            if (window.__pdfAnnotateOn) return;
            clearTimeout(touchTimer);
            touchTimer = setTimeout(triggerGoToAnnotator, 500);
        }

        // ============核心手势：双指缩放 / 单指拖拽 ============
        wrap.style.touchAction = 'auto';
        let scale = 1, startDist = 0, startScale = 1, panX = 0, panY = 0, startX = 0, startY = 0;
        let isPinching = false, isDragging = false;

        wrap.addEventListener('touchstart', (e) => {
            // 标注模式下不做双指缩放/拖拽，避免和笔迹坐标打架
            if (window.__pdfAnnotateOn) return;
            if (e.touches.length > 1) {
                clearTimeout(touchTimer);
            }

            if (e.touches.length === 2) {
                isPinching = true;
                startDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
                startScale = scale;
            } else if (e.touches.length === 1 && scale > 1.05) {
                isDragging = true;
                startX = e.touches[0].clientX - panX;
                startY = e.touches[0].clientY - panY;
            }
        }, { passive: false });

        wrap.addEventListener('touchmove', (e) => {
            if (window.__pdfAnnotateOn) return;
            if (isPinching && e.touches.length === 2) {
                e.preventDefault();
                const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
                const newScale = Math.max(1, Math.min(5, startScale * (dist / startDist)));
                c.style.transform = `scale(${newScale}) translate(${panX / newScale}px, ${panY / newScale}px)`;
            } else if (isDragging && e.touches.length === 1 && scale > 1.05) {
                e.preventDefault();
                panX = e.touches[0].clientX - startX;
                panY = e.touches[0].clientY - startY;
                c.style.transform = `scale(${scale}) translate(${panX / scale}px, ${panY / scale}px)`;
            }
        }, { passive: false });

        wrap.addEventListener('touchend', (e) => {
            if (window.__pdfAnnotateOn) return;
            if (e.touches.length < 2) isPinching = false;
            if (e.touches.length === 0) {
                isDragging = false;
                if (scale <= 1.05) {
                    scale = 1; panX = 0; panY = 0;
                    c.style.transform = 'scale(1)';
                }
            }
        });

        //2. 鼠标局部放大镜（电脑端按住 Alt 键并悬停）
        const magnifier = el('div', {
            // 【大 PDF 优化】原来这里每页都对空白大 canvas 做一次 toDataURL()，几百页就是几百次
            // 全尺寸 base64 编码，是「卡很久」的隐形大头。改成按 Alt 悬停时才取一次。
            style: { position: 'absolute', width: '150px', height: '150px', borderRadius: '50%', border: '3px solid var(--primary)', boxShadow: '0 4px 12px rgba(0,0,0,0.4)', display: 'none', pointerEvents: 'none', zIndex: '99', backgroundRepeat: 'no-repeat' }
        });
        wrap.appendChild(magnifier);

        wrap.addEventListener('mousemove', (e) => {
            if (!e.altKey) { magnifier.style.display = 'none'; return; }
            if (!magnifier.style.backgroundImage && c.dataset.ready === '1') {
                magnifier.style.backgroundImage = 'url(' + c.toDataURL() + ')';
            }
            const rect = c.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;

            magnifier.style.display = 'block';
            magnifier.style.left = (x - 75) + 'px';
            magnifier.style.top = (y - 75) + 'px';

            // 放大倍数 2.5 倍
            const bgX = -(x * 2.5 - 75);
            const bgY = -(y * 2.5 - 75);
            magnifier.style.backgroundSize = `${rect.width * 2.5}px ${rect.height * 2.5}px`;
            magnifier.style.backgroundPosition = `${bgX}px ${bgY}px`;
        });
        wrap.addEventListener('mouseleave', () => { magnifier.style.display = 'none'; });

        //书签标识：左上角小圆点，不遮内容
        try {
            const savedBookmarks = JSON.parse(localStorage.getItem(`kg_pdf_bookmarks_${pdfId}`) || '[]');
            const bookmarks = savedBookmarks.map(b => typeof b === 'number' ? { page: b, note: '' } : b);
            const bm = bookmarks.find(b => b.page === num);
            if (bm) {
                wrap.appendChild(el('div', {
                    style: {
                        position: 'absolute', top: '6px', left: '6px', zIndex: '5',
                        width: '10px', height: '10px', borderRadius: '50%',
                        background: '#FFD166',
                        border: '2px solid #fff',
                        boxShadow: '0 1px 4px rgba(0,0,0,.25)',
                        pointerEvents: 'auto',
                    },
                    title: bm.note || `第 ${num} 页书签`,
                }));
            }
        } catch { }

        //如果是 OCR 模式，绑定拖拽画框；否则是普通点击
        if (isOcrMode || isScreenshotMode) {
            wrap.style.cursor = 'crosshair';
            let startX = 0, startY = 0, selectionBox = null;

            wrap.onpointerdown = (e) => {
                e.stopPropagation(); e.preventDefault();
                const rect = c.getBoundingClientRect();
                startX = e.clientX - rect.left;
                startY = e.clientY - rect.top;

                selectionBox = el('div', {
                    style: {
                        position: 'absolute',
                        left: startX + 'px',
                        top: startY + 'px',
                        width: '0',
                        height: '0',
                        border: '2px dashed var(--primary)',
                        background: 'rgba(142, 202, 230, 0.2)',
                        zIndex: '10',
                        pointerEvents: 'none'
                    }
                });
                wrap.appendChild(selectionBox);
            };

            wrap.onpointermove = (e) => {
                if (!selectionBox) return;
                const rect = c.getBoundingClientRect();
                const currentX = e.clientX - rect.left;
                const currentY = e.clientY - rect.top;

                selectionBox.style.left = Math.min(startX, currentX) + 'px';
                selectionBox.style.top = Math.min(startY, currentY) + 'px';
                selectionBox.style.width = Math.abs(currentX - startX) + 'px';
                selectionBox.style.height = Math.abs(currentY - startY) + 'px';
            };

            wrap.onpointerup = async (e) => {
                if (!selectionBox) return;
                const box = selectionBox; selectionBox = null; wrap.removeChild(box);

                const rect = c.getBoundingClientRect();
                const endX = e.clientX - rect.left; const endY = e.clientY - rect.top;
                const left = Math.min(startX, endX); const top = Math.min(startY, endY);
                const width = Math.abs(endX - startX); const height = Math.abs(endY - startY);

                if (width < 10 || height < 10) return;

                // 1. 裁剪画布
                const scaleX = c.width / rect.width; const scaleY = c.height / rect.height;
                const tempCanvas = document.createElement('canvas');
                tempCanvas.width = width * scaleX; tempCanvas.height = height * scaleY;
                tempCanvas.getContext('2d').drawImage(c, left * scaleX, top * scaleY, width * scaleX, height * scaleY, 0, 0, tempCanvas.width, tempCanvas.height);

                const blob = await new Promise(r => tempCanvas.toBlob(r, 'image/png'));

                //2. 根据模式调用不同功能
                if (isOcrMode) {
                    openOcrResultPanel(blob, pointId, store, window.dbPut, window.uuid, toastSuccess, toastError, resolveFolderId());
                } else if (isScreenshotMode) {
                    //截图模式：不再静默下载，而是弹出预览窗
                    isScreenshotMode = false; // 截完自动退出模式
                    if (globalScreenshotBtn) {
                        globalScreenshotBtn.style.background = '';
                        globalScreenshotBtn.style.color = '';
                    }
                    renderUI();
                    openScreenshotPreview(blob, num);
                }
            };
        } else {
            //非 OCR 模式下，恢复普通点击翻页/多选功能
            wrap.onclick = () => {
                if (isMulti) {
                    if (selectedPages.has(num)) selectedPages.delete(num);
                    else selectedPages.add(num);
                    renderUI(); // 多选模式下必须重新渲染
                } else {
                    currentPage = num;
                    localStorage.setItem(`kg_pdf_progress_${pdfId}`, currentPage);

                    //用直接查找的方式，确保一定能找到那个输入框
                    const pageInput = document.querySelector('.pdf-topbar input[type="number"]') ||
                        document.getElementById('pdf-page-input') ||
                        document.querySelector('input[type="number"]');
                    if (pageInput) {
                        pageInput.value = currentPage;
                    }

                    //手动更新页面高亮，同时让顶部输入框获取焦点(可选)
                    document.querySelectorAll('[id^="pdf-page-wrap-"]').forEach(w => {
                        w.style.outline = 'none';
                    });
                    wrap.style.outline = '3px solid var(--primary)';
                }
            };
        }

        //渲染已有的跳转连接（极简小图标版）
        try {
            const allLinks = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
            const pageLinks = allLinks.filter(l => l.sourcePage === num);

            pageLinks.forEach((link, idx) => {
                // 根据类型决定颜色和图标
                let icon = '🔗';
                let bgColor = 'var(--primary)';

                if (link.targetPdfId) { icon = '📂'; bgColor = '#118AB2'; }
                else if (link.targetPointId) { icon = '💡'; bgColor = '#FFD166'; }

                // 生成文字提示（悬浮显示）
                const tipText = link.targetPdfId
                    ? `跨文档：${link.targetTitle}`
                    : (link.targetPointId ? `知识点：${link.targetTitle}` : `跳转到第 ${link.targetPage} 页`);

                const btn = el('button', {
                    style: {
                        position: 'absolute',
                        top: (6 + idx * 32) + 'px',
                        right: '6px',
                        zIndex: '5',
                        width: '28px',
                        height: '28px',
                        borderRadius: '50%', // 圆形
                        background: bgColor,
                        color: '#fff',
                        border: '2px solid #fff',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 2px 6px rgba(0,0,0,.25)',
                        fontSize: '14px',
                        transition: 'transform 0.2s'
                    },
                    text: icon,
                    title: tipText, // 鼠标悬停时显示完整文字
                    onClick: (e) => {
                        e.stopPropagation();
                        if (link.targetPdfId) {
                            const newUrl = window.location.href.split('#')[0] + `#/pdf-viewer/${link.targetPdfId}?pointId=${pointId || ''}&folderId=${queryFolderId}&page=${link.targetPage}`;
                            window.open(newUrl, '_blank');
                        } else if (link.targetPage) {
                            jumpToPage(link.targetPage);
                        }
                    },
                    // 右键删除便签
                    onContextmenu: (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (confirm(`确定要删除这个连接吗？\n目标：${tipText}`)) {
                            let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                            links = links.filter(l => !(l.sourcePage === link.sourcePage && l.targetTitle === link.targetTitle));
                            localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                            toastSuccess('已删除连接');
                            renderUI();
                        }
                    }
                });

                // 悬停时微微放大效果
                btn.onmouseenter = () => { btn.style.transform = 'scale(1.15)'; };
                btn.onmouseleave = () => { btn.style.transform = 'scale(1)'; };

                wrap.appendChild(btn);
            });
        } catch { }

        parent.appendChild(wrap);
        return wrap;
    }

    async function processPDF(action) {
        if (selectedPages.size === 0) { toastError('请先选择要操作的页面'); return; }
        toastSuccess('正在处理文档，请稍候...');

        try {
            const { PDFDocument } = window.PDFLib;
            const srcDoc = await PDFDocument.load(await pdfRecord.blob.arrayBuffer());
            const newDoc = await PDFDocument.create();

            if (action === 'export') {
                const pagesToExport = [...selectedPages].sort((a, b) => a - b).map(n => n - 1);
                const isSingle = pagesToExport.length === 1;

                //弹出选择框，让用户选择导出格式
                const choice = await new Promise(resolve => {
                    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
                        el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px' } }, [
                            el('h3', { text: '导出选中页' }),
                            el('p', { style: { fontSize: '13px', color: 'var(--text-2)' }, text: `共选中 ${pagesToExport.length} 页` }),
                            el('div', { class: 'confirm-actions', style: { flexDirection: 'column', gap: '8px', marginTop: '16px' } }, [
                                el('button', { class: 'btn btn-primary', text: '📄 合并导出为 PDF', onClick: () => { mask.remove(); resolve('pdf'); } }),
                                el('button', { class: 'btn btn-ghost', text: isSingle ? '🖼 直接下载为图片' : '🖼 直接下载多张图片 (不打包)', onClick: () => { mask.remove(); resolve('img-direct'); } }),
                                el('button', { class: 'btn btn-ghost', text: '🗂 打包为图片 ZIP', onClick: () => { mask.remove(); resolve('img-zip'); } }),
                                el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); resolve(null); } }),
                            ])
                        ])
                    ]);
                    document.body.appendChild(mask);
                });

                if (!choice) return;

                if (choice === 'pdf') {
                    const newDoc = await PDFDocument.create();
                    const copiedPages = await newDoc.copyPages(srcDoc, pagesToExport);
                    copiedPages.forEach(p => newDoc.addPage(p));
                    const bytes = await newDoc.save();
                    const blob = new Blob([bytes], { type: 'application/pdf' });
                    await downloadFileWithPath(blob, `${pdfRecord.name}_导出.pdf`, 'application/pdf', ['.pdf']);
                }
                else if (choice === 'img-direct') {
                    //直接逐张下载（不打包）
                    toastSuccess('正在生成图片...');
                    for (let i = 0; i < pagesToExport.length; i++) {
                        const pageNum = pagesToExport[i] + 1;
                        const page = await pdfDoc.getPage(pageNum);
                        const vp = page.getViewport({ scale: 2 });
                        const c = document.createElement('canvas');
                        c.width = vp.width; c.height = vp.height;
                        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                        const imgBlob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));

                        // 每张图触发一次下载（浏览器可能会弹窗拦截，建议延迟 300ms）
                        const url = URL.createObjectURL(imgBlob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${pdfRecord.name}_第${pageNum}页.jpg`;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        URL.revokeObjectURL(url);

                        // 稍微延迟，防止浏览器拦截多个连续下载
                        await new Promise(r => setTimeout(r, 300));
                    }
                    toastSuccess('下载完成');
                }
                else if (choice === 'img-zip') {
                    // 打包 ZIP
                    toastSuccess('正在生成图片压缩包，请稍候…');
                    const { ensureJsZipAsync } = await import('../utils/deps.js');
                    const JSZip = await ensureJsZipAsync();
                    if (!JSZip) { toastError('打包组件加载失败，请检查网络后重试'); return; }
                    const zip = new JSZip();
                    const imgFolder = zip.folder('images');

                    for (let i = 0; i < pagesToExport.length; i++) {
                        const pageNum = pagesToExport[i] + 1;
                        const page = await pdfDoc.getPage(pageNum);
                        const vp = page.getViewport({ scale: 2 });
                        const c = document.createElement('canvas');
                        c.width = vp.width; c.height = vp.height;
                        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                        const imgBlob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
                        imgFolder.file(`第${pageNum}页.jpg`, imgBlob);
                    }

                    const zipBlob = await zip.generateAsync({ type: 'blob' });
                    await downloadFileWithPath(zipBlob, `${pdfRecord.name}_导出图片.zip`, 'application/zip', ['.zip']);
                }
                return;
            }

            let targetPageAfter = currentPage;   // 重写后要停留的页码
            if (action === 'delete') {
                if (selectedPages.size === 0) { toastError('请先选页'); return; }
                const deleted = [...selectedPages].sort((a, b) => a - b);
                // 一次批量复制要保留的页，替代逐页 await（页多时更快）
                const keep = [];
                for (let i = 1; i <= total; i++) if (!selectedPages.has(i)) keep.push(i - 1);
                const kept = keep.length ? await newDoc.copyPages(srcDoc, keep) : [];
                kept.forEach(p => newDoc.addPage(p));
                // 删页会让后面的页码整体前移，缓存/书签/链接/文件夹页数都要跟着改
                targetPageAfter = await remapAfterDelete(deleted, newDoc.getPageCount());
            } else if (action === 'paste') {
                const data = sessionStorage.getItem('pdf_clipboard');
                if (!data) { toastError('剪贴板为空'); return; }
                const copied = JSON.parse(data).map(n => n - 1);

                for (let i = 1; i <= total; i++) {
                    const [p] = await newDoc.copyPages(srcDoc, [i - 1]);
                    newDoc.addPage(p);
                    if (i === currentPage) {
                        const pages = await newDoc.copyPages(srcDoc, copied);
                        pages.forEach(p => newDoc.addPage(p));
                    }
                }
            } else if (action === 'merge') {
                // 1. 先询问插入位置
                const insertPos = await new Promise(resolve => {
                    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
                        el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '300px' } }, [
                            el('h3', { text: '合并外部 PDF' }),
                            el('p', { style: { fontSize: '13px', color: 'var(--text-2)' }, text: '要把选中的外部文件插入到哪里？' }),
                            el('div', { class: 'confirm-actions', style: { flexDirection: 'column', gap: '8px', marginTop: '16px' } }, [
                                el('button', { class: 'btn btn-ghost', text: '⬆️ 插入到最前面', onClick: () => { mask.remove(); resolve(1); } }),
                                el('button', { class: 'btn btn-ghost', text: '⬇️ 追加到最后面', onClick: () => { mask.remove(); resolve(total); } }),
                                el('button', { class: 'btn btn-primary', text: `🎯 插入到选中页之后`, onClick: () => { mask.remove(); resolve(currentPage); } }),
                                el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); resolve(null); } }),
                            ])
                        ])
                    ]);
                    document.body.appendChild(mask);
                });

                if (!insertPos) return;

                // 2. 选择外部文件
                const files = await new Promise(resolve => {
                    const input = document.createElement('input');
                    input.type = 'file'; input.accept = 'application/pdf'; input.multiple = true;
                    input.onchange = () => resolve(Array.from(input.files || []));
                    input.click();
                });

                if (!files.length) return;

                // 3. 弹出缩略图预览进行挑选
                const selectedExternalPages = await new Promise(async (resolve) => {
                    const grid = el('div', { class: 'pdf-pages-grid', style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', maxHeight: '50vh', overflowY: 'auto', margin: '12px 0' } });
                    const selectedSet = new Set();

                    if (!ensurePdfJs()) { toastError('PDF 引擎未就绪（缺少 vendor/pdfjs/）'); resolve(null); return; }
                    for (const file of files) {
                        try {
                            const buf = await file.arrayBuffer();
                            const extDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;

                            for (let i = 1; i <= extDoc.numPages; i++) {
                                const page = await extDoc.getPage(i);
                                const vp = page.getViewport({ scale: 0.3 });
                                const c = document.createElement('canvas');
                                c.width = vp.width; c.height = vp.height;
                                await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;

                                const thumb = el('div', {
                                    style: { border: '2px solid transparent', borderRadius: '4px', overflow: 'hidden', cursor: 'pointer', position: 'relative', background: '#eee' },
                                    onClick: () => {
                                        const key = `${file.name}::${i}`;
                                        if (selectedSet.has(key)) { selectedSet.delete(key); thumb.style.borderColor = 'transparent'; }
                                        else { selectedSet.add(key); thumb.style.borderColor = 'var(--primary)'; }
                                    }
                                }, [
                                    el('img', { src: c.toDataURL(), style: { width: '100%', display: 'block' } }),
                                    el('div', { style: { position: 'absolute', bottom: 0, left: 0, right: 0, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: '10px', textAlign: 'center' }, text: `${file.name.slice(0, 5)}... 第${i}页` })
                                ]);
                                grid.appendChild(thumb);
                            }
                        } catch (e) { console.warn('外部 PDF 解析失败', file && file.name, e); }
                    }

                    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
                        el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '600px' } }, [
                            el('h3', { text: '选择要合并的页面' }),
                            el('p', { style: { fontSize: '13px', color: 'var(--text-2)' }, text: '点击选择你要合并进来的具体页面' }),
                            grid,
                            el('div', { class: 'confirm-actions' }, [
                                el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); resolve(null); } }),
                                el('button', { class: 'btn btn-primary', text: '确认合并', onClick: () => { mask.remove(); resolve({ files, selectedSet }); } })
                            ])
                        ])
                    ]);
                    document.body.appendChild(mask);
                });

                if (!selectedExternalPages || selectedExternalPages.selectedSet.size === 0) return;

                // 4. 执行精细合并
                toastSuccess('正在合并文档…');
                if (!checkLib('PDFLib')) { toastError(missingLibMsg('PDFLib')); return; }
                const { PDFDocument } = window.PDFLib;
                const newDoc = await PDFDocument.create();
                const srcDoc = await PDFDocument.load(await pdfRecord.blob.arrayBuffer());

                // 复制主文档（到插入位置）
                const primaryPageIndices = [];
                for (let i = 1; i <= insertPos; i++) primaryPageIndices.push(i - 1);
                if (primaryPageIndices.length > 0) {
                    const copied = await newDoc.copyPages(srcDoc, primaryPageIndices);
                    copied.forEach(p => newDoc.addPage(p));
                }

                // 复制外部选中的页面
                for (const file of selectedExternalPages.files) {
                    const buf = await file.arrayBuffer();
                    const extDoc = await PDFDocument.load(buf);
                    const pagesToCopy = [];
                    for (let i = 1; i <= extDoc.getPageCount(); i++) {
                        if (selectedExternalPages.selectedSet.has(`${file.name}::${i}`)) {
                            pagesToCopy.push(i - 1);
                        }
                    }
                    if (pagesToCopy.length > 0) {
                        const copied = await newDoc.copyPages(extDoc, pagesToCopy);
                        copied.forEach(p => newDoc.addPage(p));
                    }
                }

                // 复制主文档（插入位置之后的部分）
                const remainingPageIndices = [];
                for (let i = insertPos + 1; i <= total; i++) remainingPageIndices.push(i - 1);
                if (remainingPageIndices.length > 0) {
                    const copied = await newDoc.copyPages(srcDoc, remainingPageIndices);
                    copied.forEach(p => newDoc.addPage(p));
                }

                const bytes = await newDoc.save();
                const newBlob = new Blob([bytes], { type: 'application/pdf' });
                await dbPut('pdfs', { ...pdfRecord, blob: newBlob });
                toastSuccess('合并成功，刷新页面');
                setTimeout(() => initPdf(pdfId), 500);
                return;
            }
            await finishRewrite(newDoc, targetPageAfter);
        } catch (err) { toastError('处理失败: ' + err.message); }
    }

    // 删页/粘贴等重写文档后的收尾：存盘 + 轻量刷新。
    // 原来固定 setTimeout 500ms 再 initPdf() 全量重建（重复读库、重复 getAll 占位记录、
    // 重建顶栏和抽屉），几百页时会明显卡。这里改成只重读 PDF 文档并重渲染画布。
    async function finishRewrite(newDoc, targetPage) {
        const bytes = await newDoc.save();
        const newBlob = new Blob([bytes], { type: 'application/pdf' });
        pdfRecord.blob = newBlob;
        await dbPut('pdfs', pdfRecord);
        await reloadDocumentOnly(Number.isFinite(targetPage) ? targetPage : currentPage);
    }

    // 只换掉 pdf.js 文档对象并重渲染，顶栏/抽屉/清晰度/监听器全部保留。
    async function reloadDocumentOnly(targetPage, quiet = false) {
        try { if (pdfDoc && typeof pdfDoc.destroy === 'function') pdfDoc.destroy(); } catch (e) { }
        try {
            const buf = await pdfRecord.blob.arrayBuffer();
            pdfDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;
            total = pdfDoc.numPages;
            currentPage = Math.max(1, Math.min(total, parseInt(targetPage, 10) || 1));
            localStorage.setItem(`kg_pdf_progress_${pdfId}`, String(currentPage));
            selectedPages.clear();

            // 同步地址栏页码（replaceState 不触发重挂）
            try {
                const q = new URLSearchParams(window.location.hash.split('?')[1] || '');
                q.set('page', String(currentPage));
                if (!q.get('pointId') && pointId) q.set('pointId', pointId);
                if (!q.get('folderId') && queryFolderId) q.set('folderId', queryFolderId);
                const nextHash = `#/pdf-viewer/${pdfId}?${q.toString()}`;
                if (window.location.hash !== nextHash) window.history.replaceState(null, '', nextHash);
            } catch (e) { }

            const wrap = document.getElementById('pdf-canvas-wrap');
            if (wrap) {
                await renderPages(wrap);
                scrollToPageReady(currentPage);
            }
            if (!quiet) toastSuccess('操作完成');
        } catch (err) {
            console.error('重载文档失败:', err);
            toastError('已保存，但重新加载失败，请按 Ctrl+Shift+R 刷新');
        }
    }

    async function annotatePage(pageNum) {
        toastSuccess('生成标注图中…');
        try {
            const page = await pdfDoc.getPage(pageNum);
            const vp = page.getViewport({ scale: 2 });
            const c = document.createElement('canvas');
            c.width = vp.width; c.height = vp.height;
            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            const blob = await new Promise(r => c.toBlob(r, 'image/png'));
            const imageId = uuid();
            await dbPut('images', {
                id: imageId,
                originalBlob: blob,
                annotatedBlob: null,
                strokeBlob: null,
                width: c.width,
                height: c.height,
                dpr: window.devicePixelRatio || 1,
                source: pageTag || `pdf_${pdfId}_page_${pageNum}`,
                name: pageTag || `PDF第${pageNum}页`,
                createdAt: new Date().toISOString()
            });
            const anchorId = ensureAnchorPoint();
            store.addImageToPoint(anchorId, imageId);
            window.location.hash = `#/annotate/${imageId}?pointId=${anchorId || ''}`;
        } catch (err) { toastError('生成失败'); }
    }

    // ============ 插入新页功能 ============
    function openInsertPageModal() {
        // 弹窗整体压紧：遮罩内边距让给内容，短屏也不会把底部按钮挤出屏幕
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, padding: '8px' } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 16px)', padding: '10px 12px', overflow: 'hidden' } });
        mask.appendChild(box);

        box.appendChild(el('h3', { text: '➕ 插入新页面', style: { margin: '0 0 2px', fontSize: '14px' } }));
        box.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--text-2)', marginBottom: '6px' }, text: `当前第 ${currentPage} 页，共 ${total} 页` }));

        let insertPos = currentPage;
        let selectedStyle = 'blank'; // 默认选中空白
        let currentParams = { gap: 30, size: 30 };

        // ============ 1. 插入位置快捷按钮 ============
        box.appendChild(el('div', { style: { fontWeight: '600', fontSize: '11px', marginBottom: '4px' }, text: '插入位置' }));
        const posGroup = el('div', { style: { display: 'flex', gap: '5px', marginBottom: '6px' } });

        const posBtnS = { flex: '1', height: '24px', minHeight: '24px', fontSize: '10px', padding: '0 3px', borderRadius: '5px' };
        const posBtn1 = el('button', { class: 'btn btn-sm btn-ghost', text: '插最前面', style: { ...posBtnS }, onClick: () => setPos(0, posBtn1) });
        const posBtn2 = el('button', { class: 'btn btn-sm btn-primary', text: '当前页后', style: { ...posBtnS }, onClick: () => setPos(currentPage, posBtn2) });
        const posBtn3 = el('button', { class: 'btn btn-sm btn-ghost', text: '插最后面', style: { ...posBtnS }, onClick: () => setPos(total, posBtn3) });
        posGroup.appendChild(posBtn1);
        posGroup.appendChild(posBtn2);
        posGroup.appendChild(posBtn3);
        box.appendChild(posGroup);

        function setPos(pos, activeBtn) {
            insertPos = pos;
            [posBtn1, posBtn2, posBtn3].forEach(btn => {
                btn.className = 'btn btn-sm btn-ghost';
                btn.style.flex = '1';
            });
            activeBtn.className = 'btn btn-sm btn-primary';
            activeBtn.style.flex = '1';
        }

        // ============ 2. 样式网格 ============
        box.appendChild(el('div', { style: { fontWeight: '600', fontSize: '11px', marginBottom: '4px' }, text: '选择页面样式' }));
        // 四列三行：11 个样式刚好 3 行，整块放得下，不再靠滚动撑高弹窗
        const grid = el('div', {
            style: {
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: '4px',
                maxHeight: '36vh',
                overflowY: 'auto',
                paddingRight: '2px',
                marginBottom: '6px'
            }
        });

        const styles = [
            { id: 'blank', label: 'A4 空白', icon: '📄' },
            { id: 'lined', label: '动态横线纸', icon: '📝' },
            { id: 'grid', label: '动态方格纸', icon: '🗒' },
            { id: 'cornell', label: '康奈尔笔记', icon: '📓' },
            { id: 'mistake', label: '错题整理纸', icon: '❌' },
            { id: 'english', label: '四线三格', icon: '🎵' },
            { id: 'vertical', label: '竖线备忘纸', icon: '📋' },
            { id: 'answer_sheet', label: '申论答题卡', icon: '✍️' },
            { id: 'meeting', label: '会议纪要纸', icon: '🗣️' },
            { id: 'todo', label: '待办清单', icon: '☑️' },
            { id: 'weekly', label: '周计划表', icon: '📅' },
        ];

        const styleButtons = [];
        styles.forEach(s => {
            const btn = el('button', {
                class: 'btn btn-sm btn-ghost',
                style: {
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '1px', padding: '3px 1px',
                    fontSize: '9px',
                    minHeight: '40px',
                    borderRadius: '5px',
                    border: selectedStyle === s.id ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.08)',
                    background: selectedStyle === s.id ? 'rgba(142, 202, 230, 0.1)' : 'transparent'
                },
                onClick: () => {
                    selectedStyle = s.id;
                    styleButtons.forEach(b => {
                        b.style.borderColor = 'rgba(0,0,0,.08)';
                        b.style.background = 'transparent';
                    });
                    btn.style.borderColor = 'var(--primary)';
                    btn.style.background = 'rgba(142, 202, 230, 0.1)';
                    renderParams(); // 刷新参数区
                }
            }, [
                el('span', { style: { fontSize: '13px', lineHeight: '1.1' }, text: s.icon }), //图标再压一档
                el('span', { text: s.label, style: { fontSize: '9px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%', textAlign: 'center', lineHeight: '1.1' } })
            ]);
            styleButtons.push(btn);
            grid.appendChild(btn);
        });
        box.appendChild(grid);

        // ============ 3. 动态参数区 ============
        const paramArea = el('div', { style: { display: 'none', background: 'var(--bg)', padding: '5px 7px', borderRadius: '6px', marginBottom: '6px', border: '1px solid rgba(0,0,0,.05)', flexShrink: '0' } });
        box.appendChild(paramArea);

        function renderParams() {
            paramArea.innerHTML = '';

            // 哪些样式需要显示“页面留白”？
            const needMarginStyles = ['lined', 'grid', 'cornell', 'mistake', 'english', 'vertical', 'answer_sheet', 'todo', 'weekly'];

            if (needMarginStyles.includes(selectedStyle)) {
                paramArea.style.display = 'block';

                // 1. 先添加“页面留白”
                paramArea.appendChild(buildRangeControl('页面留白', 10, 80, currentParams.margin || 30, (v) => currentParams.margin = v));

                // 2. 再根据具体样式添加行距/格子大小
                if (selectedStyle === 'lined') {
                    paramArea.appendChild(buildRangeControl('横线间距', 10, 60, currentParams.gap || 30, (v) => currentParams.gap = v));
                } else if (selectedStyle === 'grid') {
                    paramArea.appendChild(buildRangeControl('方格大小', 10, 60, currentParams.size || 30, (v) => currentParams.size = v));
                }
            } else {
                // 空白、图片、PDF 等不需要参数
                paramArea.style.display = 'none';
            }
        }

        function buildRangeControl(label, min, max, defaultVal, onChange) {
            const inputNum = el('input', {
                type: 'number', min: String(min), max: String(max), value: String(defaultVal),
                style: { width: '46px', padding: '3px', fontSize: '11px', textAlign: 'center', borderRadius: '5px', border: '1px solid rgba(0,0,0,.1)' },
                onInput: (e) => { let v = parseInt(e.target.value); if (!isNaN(v)) { v = Math.max(min, Math.min(max, v)); inputRange.value = v; onChange(v); } }
            });
            const inputRange = el('input', {
                type: 'range', min: String(min), max: String(max), value: String(defaultVal),
                style: { flex: '1', margin: '0 8px' },
                onInput: (e) => { inputNum.value = e.target.value; onChange(parseInt(e.target.value)); }
            });
            const btnMinus = el('button', { class: 'btn btn-sm btn-ghost', text: '−', style: { padding: '0 7px', minHeight: '22px', height: '22px', fontSize: '11px' }, onClick: () => { const v = Math.max(min, parseInt(inputNum.value) - 2); inputNum.value = v; inputRange.value = v; onChange(v); } });
            const btnPlus = el('button', { class: 'btn btn-sm btn-ghost', text: '+', style: { padding: '0 7px', minHeight: '22px', height: '22px', fontSize: '11px' }, onClick: () => { const v = Math.min(max, parseInt(inputNum.value) + 2); inputNum.value = v; inputRange.value = v; onChange(v); } });

            return el('div', { style: { display: 'flex', alignItems: 'center' } }, [
                el('span', { style: { fontSize: '11px', minWidth: '56px', color: 'var(--text-2)' }, text: label }),
                btnMinus, inputRange, btnPlus, inputNum
            ]);
        }
        renderParams();

        // ============ 4. 导入功能 ============
        const importRow = el('div', { style: { display: 'flex', gap: '5px', marginBottom: '6px', flexShrink: '0' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '🖼 导入图片', style: { flex: '1', border: '1px dashed rgba(0,0,0,.2)', height: '24px', minHeight: '24px', fontSize: '10px' }, onClick: () => { mask.remove(); doInsert('image'); } }),
            el('button', { class: 'btn btn-sm btn-ghost', text: '📄 导入 PDF', style: { flex: '1', border: '1px dashed rgba(0,0,0,.2)', height: '24px', minHeight: '24px', fontSize: '10px' }, onClick: () => { mask.remove(); doInsert('pdf'); } })
        ]);
        box.appendChild(importRow);

        // ============ 5. 自定义模板折叠区 ============
        const templateWrap = el('details', { style: { marginBottom: '6px', display: 'none' }, open: false });
        box.appendChild(templateWrap);
        templateWrap.appendChild(el('summary', { style: { fontSize: '12px', fontWeight: '600', cursor: 'pointer', outline: 'none' }, text: '📁 我的自定义模板' }));
        const templateContent = el('div', { style: { padding: '5px 0' } });
        templateWrap.appendChild(templateContent);

        let templates = JSON.parse(localStorage.getItem('kg_pdf_templates') || '[]');
        if (templates.length > 0) {
            templateWrap.style.display = 'block';
            const tplGrid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' } });
            templates.forEach(tpl => {
                tplGrid.appendChild(el('div', {
                    style: { position: 'relative', paddingBottom: '130%', background: '#eee', borderRadius: '4px', overflow: 'hidden', cursor: 'pointer', border: '1px solid rgba(0,0,0,.1)' },
                    onClick: () => { mask.remove(); doInsert('template', { base64: tpl.base64 }); }
                }, [
                    el('img', { src: tpl.base64, style: { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'cover' } }),
                    el('div', { style: { position: 'absolute', bottom: '0', left: '0', right: '0', background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: '10px', textAlign: 'center' }, text: tpl.name })
                ]));
            });
            templateContent.appendChild(tplGrid);
        }

        // ============ 6. 底部操作栏 ============
        box.appendChild(el('div', { class: 'confirm-actions', style: { marginTop: '6px', paddingTop: '6px', borderTop: '1px solid rgba(0,0,0,.05)', flexShrink: '0', gap: '6px', justifyContent: 'center' } }, [
            el('button', { class: 'btn btn-ghost', text: '取消', style: { height: '24px', minHeight: '24px', fontSize: '10px', padding: '0 10px' }, onClick: () => mask.remove() }),
            el('button', {
                class: 'btn btn-primary', text: '确认插入', style: { height: '24px', minHeight: '24px', fontSize: '10px', padding: '0 10px' },
                onClick: () => {
                    mask.remove();
                    // 将参数完整传递给 doInsert（第三个参数是选中的插入位置，不能丢）
                    if (typeof doInsert === 'function') {
                        doInsert(selectedStyle, currentParams || {}, insertPos);
                    } else {
                        toastError('插页功能代码缺失');
                    }
                }
            })
        ]));

        document.body.appendChild(mask);
    }

    // ============ 真正执行插入页面动作的核心函数 ============
    // insertPos：0 = 插到最前面，N = 插到第 N 页之后（1 基），缺省用当前页
    async function doInsert(style, params, insertPos) {
        if (!window.PDFLib || !window.PDFLib.PDFDocument) {
            toastError(missingLibMsg('PDFLib'));
            return;
        }
        const { PDFDocument, rgb, StandardFonts } = window.PDFLib;
        params = params || {};
        // 字体改为按需嵌入：空白 / 横线 / 方格 / 模板页不写字，省一次全文档写入
        let font = null;

        try {
            toastSuccess('正在处理，请稍候...');
            const existingPdfBytes = await pdfRecord.blob.arrayBuffer();
            const pdfDoc = await PDFDocument.load(existingPdfBytes, { ignoreEncryption: true });

            // 解析插入位置（以前这里永远用 currentPage，所以「插最前面 / 插最后面」其实没生效）
            const oldTotal = pdfDoc.getPageCount();
            let targetIndex = Number(insertPos);
            if (!Number.isFinite(targetIndex)) targetIndex = currentPage;
            targetIndex = Math.max(0, Math.min(oldTotal, Math.round(targetIndex)));
            const readPageNo = Math.min(oldTotal, Math.max(1, parseInt(currentPage, 10) || 1));

            if (style === 'image' || style === 'pdf') {
                const input = document.createElement('input');
                input.type = 'file';
                if (style === 'image') input.accept = 'image/*';
                else if (style === 'pdf') input.accept = 'application/pdf';

                input.onchange = async (e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    await processExternalFile(file, style, pdfDoc, targetIndex);
                };
                input.click();
                return;
            }

            // ===== 处理系统内置样式 =====
            // 只有真正要 drawText 的模板才嵌字体
            if (font === null && ['cornell', 'mistake', 'answer_sheet', 'meeting', 'todo', 'weekly'].includes(style)) {
                font = await pdfDoc.embedFont(StandardFonts.Helvetica);
            }
            // 获取当前页面的尺寸，新页面尽量保持一致
            const currentPdfPage = pdfDoc.getPage(readPageNo - 1);
            const { width, height } = currentPdfPage.getSize();

            const page = pdfDoc.insertPage(targetIndex, [width, height]);
            const margin = params.margin || 30; // 获取自定义边距，默认 30

            // 0. 自定义模板（存的是整页 PNG，等比铺满，留白在模板图里已经有了）
            if (style === 'template' && params.base64) {
                const b64 = String(params.base64).split(',')[1] || '';
                const raw = atob(b64);
                const bytes = new Uint8Array(raw.length);
                for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
                const img = await pdfDoc.embedPng(bytes);
                const k = Math.min(width / img.width, height / img.height);
                const w = img.width * k, h = img.height * k;
                page.drawImage(img, { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h });
            }

            // 1. 横线纸 & 2. 方格纸（先用 Canvas 绘制，再转图插入）
            if (style === 'lined' || style === 'grid') {
                const canvas = document.createElement('canvas');
                const scale = 2; // 高清倍数
                canvas.width = width * scale;
                canvas.height = height * scale;
                const ctx = canvas.getContext('2d');

                // 铺白底
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(0, 0, canvas.width, canvas.height);

                ctx.strokeStyle = '#CCCCCC'; // 线的颜色
                ctx.lineWidth = 1 * scale;

                const margin = (params.margin || 30) * scale;
                const gap = (style === 'lined' ? (params.gap || 30) : (params.size || 30)) * scale;

                if (style === 'lined') {
                    for (let y = canvas.height - margin; y > margin; y -= gap) {
                        ctx.beginPath();
                        ctx.moveTo(margin, y);
                        ctx.lineTo(canvas.width - margin, y);
                        ctx.stroke();
                    }
                } else if (style === 'grid') {
                    for (let x = margin; x < canvas.width - margin; x += gap) {
                        ctx.beginPath();
                        ctx.moveTo(x, margin);
                        ctx.lineTo(x, canvas.height - margin);
                        ctx.stroke();
                    }
                    for (let y = margin; y < canvas.height - margin; y += gap) {
                        ctx.beginPath();
                        ctx.moveTo(margin, y);
                        ctx.lineTo(canvas.width - margin, y);
                        ctx.stroke();
                    }
                }

                // 把 Canvas 转成图片塞进 PDF
                const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
                const arrayBuffer = await blob.arrayBuffer();
                const image = await pdfDoc.embedPng(arrayBuffer);

                page.drawImage(image, { x: 0, y: 0, width: width, height: height });
            }
            // 3. 康奈尔笔记
            else if (style === 'cornell') {
                // 画中间的竖线和底部的横线
                page.drawLine({ start: { x: margin + 150, y: height - margin }, end: { x: margin + 150, y: margin + 100 }, thickness: 1, color: rgb(0.7, 0.7, 0.7) });
                page.drawLine({ start: { x: margin, y: margin + 100 }, end: { x: width - margin, y: margin + 100 }, thickness: 1, color: rgb(0.7, 0.7, 0.7) });
                // 写上提示文字
                page.drawText('Cue Column', { x: margin + 30, y: height - 50, size: 12, font, color: rgb(0.6, 0.6, 0.6) });
                page.drawText('Notes', { x: margin + 180, y: height - 50, size: 12, font, color: rgb(0.6, 0.6, 0.6) });
                page.drawText('Summary', { x: margin + 30, y: margin + 40, size: 12, font, color: rgb(0.6, 0.6, 0.6) });
            }
            // 4. 错题整理纸
            // 注意：pdf-lib 内置的 Helvetica 只有 WinAnsi 字符集，写中文会直接抛异常，
            // 整个插页就失败了（表现就是「点了确认但什么都没插进去」）。模板标题一律用英文。
            else if (style === 'mistake') {
                page.drawText('MISTAKE NOTES', { x: margin, y: height - margin - 20, size: 20, font, color: rgb(0.9, 0.3, 0.3) });
                page.drawLine({ start: { x: margin, y: height - margin - 30 }, end: { x: width - margin, y: height - margin - 30 }, thickness: 1.5, color: rgb(0.9, 0.3, 0.3) });
                page.drawText('Problem:', { x: margin, y: height - margin - 60, size: 14, font });
                page.drawText('Reason:', { x: margin, y: height - margin - 150, size: 14, font });
                page.drawText('Solution:', { x: margin, y: height - margin - 250, size: 14, font });
                page.drawLine({ start: { x: margin, y: height - margin - 170 }, end: { x: width - margin, y: height - margin - 170 }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
                page.drawLine({ start: { x: margin, y: height - margin - 270 }, end: { x: width - margin, y: height - margin - 270 }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
            }
            // 5. 四线三格
            else if (style === 'english') {
                const lineGap = 24;
                for (let y = height - margin; y > margin; y -= (lineGap * 4)) {
                    page.drawLine({ start: { x: margin, y: y }, end: { x: width - margin, y: y }, thickness: 1, color: rgb(0, 0, 0) });
                    page.drawLine({ start: { x: margin, y: y - lineGap }, end: { x: width - margin, y: y - lineGap }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
                    page.drawLine({ start: { x: margin, y: y - lineGap * 2 }, end: { x: width - margin, y: y - lineGap * 2 }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
                    page.drawLine({ start: { x: margin, y: y - lineGap * 3 }, end: { x: width - margin, y: y - lineGap * 3 }, thickness: 1, color: rgb(0, 0, 0) });
                }
            }
            // 6. 竖线备忘纸
            else if (style === 'vertical') {
                const colWidth = 60;
                for (let x = width - margin; x > margin; x -= colWidth) {
                    page.drawLine({ start: { x: x, y: height - margin }, end: { x: x, y: margin }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
                }
            }
            // 7. 申论答题卡
            else if (style === 'answer_sheet') {
                page.drawText('ANSWER SHEET', { x: margin, y: height - margin - 10, size: 16, font });
                const gridSize = 20;
                for (let x = margin; x < width - margin; x += gridSize) {
                    page.drawLine({ start: { x: x, y: margin }, end: { x: x, y: height - margin - 40 }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
                }
                for (let y = margin; y < height - margin - 40; y += gridSize) {
                    page.drawLine({ start: { x: margin, y: y }, end: { x: width - margin, y: y }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
                }
            }
            // 8. 会议纪要纸
            else if (style === 'meeting') {
                page.drawText('MEETING NOTES', { x: margin, y: height - margin - 20, size: 18, font, color: rgb(0.2, 0.4, 0.6) });
                page.drawText('Time:', { x: margin, y: height - margin - 50, size: 12, font });
                page.drawText('Place:', { x: width / 2, y: height - margin - 50, size: 12, font });
                page.drawText('People:', { x: margin, y: height - margin - 80, size: 12, font });
                page.drawLine({ start: { x: margin, y: height - margin - 100 }, end: { x: width - margin, y: height - margin - 100 }, thickness: 1, color: rgb(0.5, 0.5, 0.5) });
            }
            // 9. 待办清单
            else if (style === 'todo') {
                page.drawText('TO-DO LIST', { x: margin, y: height - margin - 20, size: 20, font, color: rgb(0.3, 0.3, 0.3) });
                const gap = 30;
                for (let y = height - margin - 60; y > margin; y -= gap) {
                    page.drawRect({ x: margin, y: y, width: 12, height: 12, borderColor: rgb(0.7, 0.7, 0.7), borderWidth: 1 });
                    page.drawLine({ start: { x: margin + 25, y: y + 6 }, end: { x: width - margin, y: y + 6 }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
                }
            }
            // 10. 周计划表
            else if (style === 'weekly') {
                page.drawText('Weekly Planner', { x: margin, y: height - margin - 20, size: 18, font });
                const days = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
                const colW = (width - margin * 2) / 7;
                days.forEach((day, i) => {
                    page.drawText(day, { x: margin + i * colW + 10, y: height - margin - 50, size: 10, font, color: rgb(0.5, 0.5, 0.5) });
                    page.drawLine({ start: { x: margin + i * colW, y: height - margin - 60 }, end: { x: margin + i * colW, y: margin }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
                });
                page.drawLine({ start: { x: width - margin, y: height - margin - 60 }, end: { x: width - margin, y: margin }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
            }

            // ===== 保存并重新加载 =====
            const pdfBytes = await pdfDoc.save();
            const newBlob = new Blob([pdfBytes], { type: 'application/pdf' });

            pdfRecord.blob = newBlob;
            await dbPut('pdfs', pdfRecord);

            // 刚插入的页在「插入位置 + 1」（1 基，且不能超过新的总页数）
            const newTotal = pdfDoc.getPageCount();
            const targetPageAfterInsert = Math.max(1, Math.min(newTotal, targetIndex + 1));
            localStorage.setItem(`kg_pdf_progress_${pdfId}`, targetPageAfterInsert);

            // 文件夹列表 / 卡片里也记着页数，一起同步，免得回头还显示旧页数
            syncPageCount(newTotal, targetPageAfterInsert);

            // 已标注过的页是按「页码」缓存的合成图。插页会把后面的页整体往后挤一位，
            // 不跟着顺延的话，新页会显示成原来那一页的旧合成图 —— 看起来就是「插了但没变」。
            await shiftAnnotatedPages(targetPageAfterInsert, 1);

            toastSuccess(`已插入新页：第 ${targetPageAfterInsert} 页（共 ${newTotal} 页）`);

            // 不靠改 hash 刷新：文件夹入口 + 同一位置连插两次时 hash 会完全一样，
            // hashchange 不触发 → 页面不重建 → 表现就是「插进去了但看不到」。
            // 这里改成直接重读库、原地重渲染，再把地址栏页码同步掉。
            await refreshAfterSave(targetPageAfterInsert, newTotal);

        } catch (error) {
            console.error('插入页面失败:', error);
            const raw = error && error.message ? error.message : String(error);
            const quota = error && (error.name === 'QuotaExceededError' || /quota|storage/i.test(raw));
            toastError('插入失败: ' + (quota
                ? '浏览器存储空间不足，写不进新页面。先删掉一些不用的 PDF / 图片再试。'
                : raw));
        }
    }

    // 把新的页数同步到「文件夹里挂的 PDF」和「卡片里的 PDF」
    function syncPageCount(pages, lastPage) {
        try {
            const folderPdfs = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]');
            let changed = false;
            folderPdfs.forEach(fp => {
                if (fp.pdfId === pdfId) {
                    if (fp.pages !== pages) { fp.pages = pages; changed = true; }
                    if (lastPage && fp.lastPage !== lastPage) { fp.lastPage = lastPage; changed = true; }
                    if (changed) fp.updatedAt = new Date().toISOString();
                }
            });
            if (changed) {
                localStorage.setItem('kg_folder_pdfs', JSON.stringify(folderPdfs));
                if (typeof window.renderSidebar === 'function') window.renderSidebar();
            }
        } catch (e) { console.warn('同步文件夹页数失败', e); }

        try {
            const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');
            let changed = false;
            allPoints.forEach(p => {
                if (Array.isArray(p.pdfFiles)) p.pdfFiles.forEach(pdf => {
                    if (pdf && pdf.id === pdfId && pdf.pages !== pages) { pdf.pages = pages; changed = true; }
                });
            });
            if (changed) localStorage.setItem('kg_points', JSON.stringify(allPoints));
        } catch (e) { }
    }

    // 已标注页的缓存是「pdf_<id>_page_<页码>」，插页之后页码整体后移，缓存也要跟着搬，
    // 否则新插入的那一页会画出原来那一页的旧合成图，看起来就像没插进去。
    async function shiftAnnotatedPages(fromPageNo, delta) {
        try {
            const prefix = `pdf_${pdfId}_page_`;
            const db = await openDB();
            const keys = await new Promise((res, rej) => {
                const tx = db.transaction('images', 'readonly');
                const rq = tx.objectStore('images').getAllKeys();
                rq.onsuccess = () => res(rq.result || []);
                rq.onerror = () => rej(rq.error);
            });
            // 从大到小搬：先挪最后一页，目标 key 不会撞到还没搬走的源 key
            const moves = keys
                .filter(k => typeof k === 'string' && k.startsWith(prefix))
                .map(k => ({ k, n: parseInt(k.slice(prefix.length), 10) }))
                .filter(x => Number.isFinite(x.n) && x.n >= fromPageNo)
                .sort((a, b) => b.n - a.n)
                .map(x => ({ from: x.k, to: prefix + (x.n + delta), page: x.n + delta }));
            if (!moves.length) return;

            // 【插页提速】原来每个标注页 dbGet + dbPut + dbDelete 三个串行事务；
            // 现在一个只读事务批量取，再一个读写事务批量删+写。
            const recMap = await new Promise((res, rej) => {
                const tx = db.transaction('images', 'readonly');
                const st = tx.objectStore('images');
                const out = new Map();
                for (const m of moves) {
                    const rq = st.get(m.from);
                    rq.onsuccess = () => { if (rq.result) out.set(m.from, rq.result); };
                }
                tx.oncomplete = () => res(out);
                tx.onerror = () => rej(tx.error);
            });
            await new Promise((res, rej) => {
                const tx = db.transaction('images', 'readwrite');
                const st = tx.objectStore('images');
                for (const m of moves) {
                    const rec = recMap.get(m.from);
                    if (!rec) continue;
                    st.delete(m.from);
                    st.put({ ...rec, id: m.to, page: m.page });
                }
                tx.oncomplete = () => res();
                tx.onerror = () => rej(tx.error);
            });
        } catch (e) { console.warn('标注页顺延失败', e); }
    }

    // 删页后的连带数据修正：标注缓存、书签、内部链接、当前进度、文件夹页数。
    // 必须「先读出全部旧记录 → 再统一删旧 key → 最后写新 key」，
    // 否则往下搬页时后面的缓存会被前面的新 key 覆盖掉。
    async function remapAfterDelete(deleted, newTotal) {
        const delSet = new Set(deleted);
        const shiftOf = (n) => deleted.filter(d => d < n).length;

        try {
            const prefix = `pdf_${pdfId}_page_`;
            const db = await openDB();
            const keys = await new Promise((res, rej) => {
                const tx = db.transaction('images', 'readonly');
                const rq = tx.objectStore('images').getAllKeys();
                rq.onsuccess = () => res(rq.result || []);
                rq.onerror = () => rej(rq.error);
            });
            const parsed = keys
                .filter(k => typeof k === 'string' && k.startsWith(prefix))
                .map(k => ({ k, n: parseInt(k.slice(prefix.length), 10) }))
                .filter(x => Number.isFinite(x.n));

            const drops = [];
            const moves = [];
            for (const { k, n } of parsed) {
                if (delSet.has(n)) { drops.push(k); continue; }
                const nn = n - shiftOf(n);
                if (nn !== n) moves.push({ from: k, to: prefix + nn, page: nn });
            }

            // 【删页提速】原来每个标注页要 dbGet + dbDelete + dbPut 三个独立事务（串行），
            // 几十个标注页就是上百次往返。改成：一个只读事务批量取记录 → 一个读写事务批量删+写。
            let recMap = new Map();
            if (moves.length) {
                recMap = await new Promise((res, rej) => {
                    const tx = db.transaction('images', 'readonly');
                    const st = tx.objectStore('images');
                    const out = new Map();
                    for (const m of moves) {
                        const rq = st.get(m.from);
                        rq.onsuccess = () => { if (rq.result) out.set(m.from, rq.result); };
                    }
                    tx.oncomplete = () => res(out);
                    tx.onerror = () => rej(tx.error);
                });
            }
            if (drops.length || moves.length) {
                await new Promise((res, rej) => {
                    const tx = db.transaction('images', 'readwrite');
                    const st = tx.objectStore('images');
                    for (const k of drops) st.delete(k);
                    for (const m of moves) {
                        const rec = recMap.get(m.from);
                        if (!rec) continue;
                        st.delete(m.from);
                        st.put({ ...rec, id: m.to, page: m.page });
                    }
                    tx.oncomplete = () => res();
                    tx.onerror = () => rej(tx.error);
                });
            }
        } catch (e) { console.warn('删页后标注缓存修正失败', e); }

        try {
            const key = `kg_pdf_bookmarks_${pdfId}`;
            const arr = JSON.parse(localStorage.getItem(key) || '[]');
            const out = [];
            arr.forEach(b => {
                const n = typeof b === 'number' ? b : (b && b.page);
                if (!Number.isFinite(n)) { out.push(b); return; }
                if (delSet.has(n)) return;
                const nn = n - shiftOf(n);
                out.push(typeof b === 'number' ? nn : { ...b, page: nn });
            });
            localStorage.setItem(key, JSON.stringify(out));
        } catch (e) { }

        try {
            const key = `kg_pdf_links_${pdfId}`;
            const links = JSON.parse(localStorage.getItem(key) || '[]');
            const out = links
                .filter(l => l && !delSet.has(l.sourcePage))
                .map(l => Number.isFinite(l.sourcePage)
                    ? { ...l, sourcePage: l.sourcePage - shiftOf(l.sourcePage) }
                    : l);
            localStorage.setItem(key, JSON.stringify(out));
        } catch (e) { }

        const removedBefore = deleted.filter(n => n < currentPage).length;
        const newPage = Math.max(1, Math.min(newTotal, currentPage - removedBefore));
        localStorage.setItem(`kg_pdf_progress_${pdfId}`, String(newPage));
        syncPageCount(newTotal, newPage);
        return newPage;
    }

    // 存盘之后原地刷新：同步地址里的页码 → 重读 DB 重渲染 → 滚到新插入的那一页
    async function refreshAfterSave(targetPage, expectTotal) {
        try {
            const q = new URLSearchParams(window.location.hash.split('?')[1] || '');
            q.set('page', String(targetPage));
            if (!q.get('pointId') && pointId) q.set('pointId', pointId);
            if (!q.get('folderId') && queryFolderId) q.set('folderId', queryFolderId);
            const nextHash = `#/pdf-viewer/${pdfId}?${q.toString()}`;
            // replaceState 不触发 hashchange，不会把整页重挂一遍（重挂反而更慢、还会丢滚动位置）
            if (window.location.hash !== nextHash) window.history.replaceState(null, '', nextHash);
        } catch (e) { }

        // 插页/合并后只换 pdf.js 文档并重画，不再 initPdf() 全量重建顶栏/抽屉/占位记录
        await reloadDocumentOnly(targetPage, true);

        // 写进去了但重新读出来还是旧页数，就明确告诉用户（否则只会觉得「插入没生效」）
        if (expectTotal && total !== expectTotal) {
            toastError(`已写入 ${expectTotal} 页，但重新读取仍是 ${total} 页。请按 Ctrl+Shift+R 强制刷新后再看。`);
            return;
        }
        scrollToPageReady(targetPage);
    }

    // ============ 处理插入外部文件（图片/PDF）的辅助函数 ============
    async function processExternalFile(file, type, mainPdfDoc, insertIndex) {
        try {
            const bytes = await file.arrayBuffer();
            const preTotal = mainPdfDoc.getPageCount();

            if (type === 'image') {
                // 把图片转成 PDF 页面插入
                let image;
                if (file.type === 'image/jpeg' || file.type === 'image/jpg') {
                    image = await mainPdfDoc.embedJpg(bytes);
                } else {
                    image = await mainPdfDoc.embedPng(bytes);
                }

                // 创建一个和图片一样大的新页面
                const page = mainPdfDoc.insertPage(insertIndex, [image.width, image.height]);
                page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
            }
            else if (type === 'pdf') {
                // 合并 PDF
                const externalDoc = await window.PDFLib.PDFDocument.load(bytes);
                const copiedPages = await mainPdfDoc.copyPages(externalDoc, externalDoc.getPageIndices());

                // 在指定位置插入所有拷贝的页面
                copiedPages.forEach((page, idx) => {
                    mainPdfDoc.insertPage(insertIndex + idx, page);
                });
            }

            // 保存
            const pdfBytes = await mainPdfDoc.save();
            pdfRecord.blob = new Blob([pdfBytes], { type: 'application/pdf' });
            await dbPut('pdfs', pdfRecord);

            // 新插入的页接在 insertIndex 后面（1 基），页数也要同步出去
            const newTotal = mainPdfDoc.getPageCount();
            const targetPage = Math.max(1, Math.min(newTotal, insertIndex + 1));
            const added = type === 'pdf' ? Math.max(0, newTotal - preTotal) : 1;
            localStorage.setItem(`kg_pdf_progress_${pdfId}`, targetPage);
            syncPageCount(newTotal, targetPage);
            if (added > 0) await shiftAnnotatedPages(targetPage, added);

            toastSuccess('文件已作为新页插入！');
            await refreshAfterSave(targetPage, newTotal);

        } catch (err) {
            console.error('导入文件失败:', err);
            toastError('导入失败: ' + err.message);
        }
    }

    function renderRecentFilesInto(content) {
        content.appendChild(el('h3', { text: '📂 切换文档', style: { padding: '10px 14px 4px', margin: '0', fontSize: '15px' } }));

        const list = el('div', { style: { padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: '8px' } });
        content.appendChild(list);

        list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '20px' }, text: '加载中…' }));

        dbAll('pdfs').then(all => {
            all.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            list.innerHTML = '';

            // 从本地导入
            list.appendChild(el('button', {
                class: 'btn btn-primary', text: '📥 从本地导入新 PDF',
                style: { marginBottom: '8px' },
                onClick: () => {
                    window.__pdfCloseDrawer();
                    importNewPdf();
                },
            }));

            if (all.length === 0) {
                list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '20px' }, text: '暂无文档' }));
                return;
            }

            all.slice(0, 15).forEach(p => {
                const isCurrent = p.id === pdfId;
                list.appendChild(el('div', {
                    style: {
                        padding: '10px 12px',
                        background: isCurrent ? 'rgba(142, 202, 230, 0.15)' : 'var(--bg)',
                        border: isCurrent ? '1px solid var(--primary)' : '1px solid transparent',
                        borderRadius: '8px', cursor: 'pointer',
                    },
                    onClick: () => {
                        window.__pdfCloseDrawer();
                        if (!isCurrent) {
                            window.location.hash = `#/pdf-viewer/${p.id}?pointId=${pointId || ''}&folderId=${queryFolderId}`;
                        }
                    },
                }, [
                    el('div', { style: { fontWeight: 'bold', fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: p.name || '未命名' }),
                    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' }, text: new Date(p.createdAt).toLocaleString() + (isCurrent ? ' · 当前打开' : '') }),
                ]));
            });
        });
    }

    // 外部导入 PDF
    function importNewPdf() {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = 'application/pdf'; input.multiple = true;
        input.onchange = async () => {
            const files = Array.from(input.files || []);
            if (files.length === 0) return;

            toastSuccess(`正在导入 ${files.length} 个文件…`);
            const fid = resolveFolderId();
            for (const file of files) {
                const newPdfId = uuid();
                await dbPut('pdfs', { id: newPdfId, blob: file, name: file.name, createdAt: new Date().toISOString() });

                if (pointId) {
                    // 卡片入口：挂成卡片附件
                    const fakeImgId = uuid();
                    await dbPut('images', {
                        id: fakeImgId, type: 'pdf_placeholder',
                        originalBlob: new Blob([], { type: 'text/plain' }), annotatedBlob: new Blob([], { type: 'text/plain' }), width: 0, height: 0, dpr: 1,
                        pdfId: newPdfId, pdfName: file.name, pdfPages: '?', createdAt: new Date().toISOString()
                    });
                    store.addImageToPoint(pointId, fakeImgId);
                } else if (fid) {
                    // 文件夹入口：挂到当前文件夹（跟悬浮球导入同一条路）
                    let pages = 0;
                    try {
                        const doc = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
                        pages = doc.numPages || 0;
                    } catch (e) { console.warn('读取页数失败', e); }
                    store.addFolderPdf({ pdfId: newPdfId, folderId: fid, name: file.name.replace(/\.pdf$/i, ''), pages });
                }
            }
            toastSuccess('导入完成，刷新列表');
            setTimeout(() => window.location.reload(), 500);
        };
        input.click();
    }

    initPdf(pdfId);
}

