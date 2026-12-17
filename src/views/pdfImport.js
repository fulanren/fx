import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { dbPut, putImageCached } from '../db.js';
import { uuid } from '../utils/id.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { ensurePdfJsAsync } from '../utils/deps.js';
import { buildQualityPicker } from '../utils/pdfQuality.js';

export async function pdfImportModal(pointId, options = {}) {
    const { skipPagePicker = false, wholeBook = false, files: passedFiles } = options;
    // 新建卡片尚未保存：用 onImages 回调把生成的图片/占位 ID 交回编辑页暂存，保存卡片时再关联
    const onImage = typeof options.onImages === 'function'
        ? options.onImages
        : (imageId) => store.addImageToPoint(pointId, imageId);

    let files = passedFiles;
    // 如果没有传文件，弹窗让用户选
    if (!files || files.length === 0) {
        files = await new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.pdf, application/pdf';
            input.multiple = true;
            input.onchange = (e) => resolve(Array.from(e.target.files));
            input.click();
        });
    }

    if (!files || files.length === 0) return;

    for (const file of files) {
        if (skipPagePicker || wholeBook) {
            await importWholePdf(file, pointId, onImage);
        } else {
            await handleFile(file, pointId, null, false, onImage);
        }
    }
}

// ==================== 核心导入逻辑 ====================

async function importWholePdf(file, pointId, onImage) {
    await handleFile(file, pointId, null, true, onImage);
}

async function handleFile(file, pointId, resolve, isWholeBook = false, onImage) {
    try {
        // 1. 存下整个 PDF 文件
        const pdfId = uuid();
        await dbPut('pdfs', {
            id: pdfId, blob: file, name: file.name, createdAt: new Date().toISOString()
        });

        // 2. 解析 PDF（冷启动时 pdf.js 可能仍在后台加载，等它就绪而不是直接报未加载）
        const buf = await file.arrayBuffer();
        const pdfReady = await ensurePdfJsAsync();
        if (!pdfReady) { toastError('PDF 引擎未加载，请检查网络'); if (resolve) resolve(false); return; }
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;

        // 3. 保存为附件占位图
        const fakeImageId = uuid();
        let coverUrl = '';
        try {
            const page1 = await pdf.getPage(1);
            const vp = page1.getViewport({ scale: 0.4 });
            const c = document.createElement('canvas');
            c.width = vp.width; c.height = vp.height;
            await page1.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            coverUrl = c.toDataURL('image/jpeg', 0.8);
        } catch (e) { console.warn('生成封面失败', e); }

        await putImageCached({
            id: fakeImageId,
            type: 'pdf_placeholder',
            originalBlob: new Blob([], { type: 'text/plain' }),
            annotatedBlob: new Blob([], { type: 'text/plain' }),
            width: 0, height: 0, dpr: 1,
            pdfId: pdfId,
            pdfName: file.name,
            pdfPages: pdf.numPages,
            coverUrl: coverUrl,
            createdAt: new Date().toISOString()
        });

        // 4. 写入知识点（或新建卡片暂存）
        if (onImage) onImage(fakeImageId); else store.addImageToPoint(pointId, fakeImageId);

        // 5. 如果是选页模式，弹窗并等用户确认选页完成（否则调用方会误以为已导入、自动 OCR 抓不到新页）
        if (!isWholeBook) {
            await new Promise((res) => { showPagePicker(pdf, pointId, res, onImage); });
        } else {
            toastSuccess(`已成功添加 PDF：${file.name}`);
            if (resolve) resolve(true);
        }

    } catch (err) {
        console.error(err);
        toastError('PDF 解析失败');
        if (resolve) resolve(false);
    }
}

function showPagePicker(pdf, pointId, resolve, onImage) {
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
            el('h3', { text: `选择页面（共 ${pdf.numPages} 页）` }),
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
                el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); if (resolve) resolve(false); } }),
                el('button', {
                    class: 'btn btn-primary', text: '导入选中页',
                    onClick: async () => {
                        if (selected.size === 0) { alert('请至少选择一页'); return; }
                        const pageNums = [...selected].sort((a, b) => a - b);
                        const level = picker.getLevel();
                        const picked = picker.getScale();
                        // 「自动」在这个场景没有 DOM 可量：按屏幕像素密度给个够清晰的倍数，
                        // 免得转出来的图片在高分屏上发虚
                        const dpr = window.devicePixelRatio || 1;
                        const scale = level === 'auto'
                            ? Math.min(3, Math.max(2, dpr * 1.5))
                            : picked;
                        mask.remove();
                        let ok = 0;
                        for (const n of pageNums) {
                            try {
                                const page = await pdf.getPage(n);
                                await renderPageToImage(page, n, pointId, scale, onImage);
                                ok++;
                            } catch (e) { console.error(`第 ${n} 页导入失败`, e); }
                        }
                        if (ok > 0) { toastSuccess(`已导入 ${ok} 页`); if (resolve) resolve(true); }
                        else { toastError('没有成功导入任何页'); if (resolve) resolve(false); }
                    },
                }),
            ]),
        ]),
    ]);
    document.body.appendChild(mask);

    // 【大 PDF 优化】先同步铺好全部行：对话框瞬间出现，勾选/全选立即可用。
    // 缩略图只画滚进视口的，且最多同时 4 个，不再串行画满 200 张。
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
            text: `仅显示前 ${max} 页预览，可用「全选」导入全部 ${pdf.numPages} 页`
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
            if (!item.row.isConnected) return;        // 对话框已关就不再画
            const thumb = item.row.children[1];       // buildRow 里 thumb 是第二个子元素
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

async function renderPageToImage(page, pageNum, pointId, scale = 2, onImage) {
    const vp = page.getViewport({ scale: scale });
    const c = document.createElement('canvas');
    c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;

    const mimeType = scale <= 1.0 ? 'image/jpeg' : 'image/png';
    const quality = scale <= 1.0 ? 0.85 : undefined;

    const blob = await new Promise(r => c.toBlob(r, mimeType, quality));
    const imageId = uuid();
    await putImageCached({
        id: imageId, type: 'original',
        originalBlob: blob, annotatedBlob: blob,
        width: c.width, height: c.height, dpr: scale,
        createdAt: new Date().toISOString(),
    });
    if (onImage) onImage(imageId); else store.addImageToPoint(pointId, imageId);
    return imageId;
}