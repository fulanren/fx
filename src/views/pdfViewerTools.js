import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { dbPut } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { uuid } from '../utils/id.js';
import { checkLib, ocrRecognize } from '../utils/deps.js';
import { downloadFileWithPath } from './pdfViewerActions.js';

async function runOcrForPdf(imageBlob) {
    const c = checkLib('Tesseract');
    if (!c.ok) throw new Error(c.hint);

    //把进度直接显示在弹窗里
    const progressText = document.getElementById('ocr-text-result');

    try {
        const result = await ocrRecognize(
            imageBlob,
            'chi_sim+eng',
            {
                logger: m => {
                    if (progressText && m.status === 'recognizing text') {
                        const percent = Math.round(m.progress * 100);
                        progressText.textContent = `🔍 正在识别文字... ${percent}%`;
                    } else if (progressText && m.status) {
                        // 显示下载语言包的进度
                        progressText.textContent = `⏳ 正在加载: ${m.status} (${Math.round((m.progress || 0) * 100)}%)`;
                    }
                }
            }
        );
        return result.data.text;
    } catch (err) {
        console.error('OCR识别崩溃:', err);
        throw new Error('识别引擎报错: ' + err.message);
    }
}

// ============ OCR 识别结果弹窗 ============
async function openOcrResultPanel(imageBlob, pointId, store, dbPut, uuid, toastSuccess, toastError) {
    // 1. 创建带加载动画的弹窗
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const resultBox = el('div', {
        id: 'ocr-text-result',
        text: '🔍 正在识别文字，首次识别可能需要下载语言包，请耐心等待…'
    });

    const box = el('div', { class: 'confirm-box', style: { maxWidth: '420px', display: 'flex', flexDirection: 'column' } }, [
        el('h3', { text: '🔤 文字提取结果' }),
        resultBox,
        el('div', { class: 'confirm-actions', style: { flexWrap: 'wrap' } }, [
            el('button', {
                class: 'btn btn-ghost', text: '📋 复制文字',
                onClick: async () => {
                    const text = resultBox.textContent;
                    if (!text || text.includes('正在识别')) return;
                    try {
                        await navigator.clipboard.writeText(text);
                        toastSuccess('已复制到剪贴板');
                        mask.remove();
                    } catch { toastError('复制失败'); }
                }
            }),
            el('button', {
                class: 'btn btn-primary', text: '📥 存为新知识点',
                onClick: async () => {
                    const text = resultBox.textContent;
                    if (!text || text.includes('正在识别')) { toastError('请等待识别完成'); return; }

                    const imgId = uuid();
                    await dbPut('images', {
                        id: imgId,
                        originalBlob: imageBlob,
                        annotatedBlob: imageBlob,
                        width: 0, height: 0, dpr: 1,
                        createdAt: new Date().toISOString()
                    });

                    const pt = store.getPoint(pointId);
                    if (pt) {
                        store.createPoint({
                            chapterId: pt.chapterId,
                            content: text,
                            imageIds: [imgId]
                        });
                        toastSuccess('已保存为新知识点');
                        mask.remove();
                    } else {
                        toastError('无法定位章节');
                    }
                }
            }),
            el('button', { class: 'btn btn-ghost', text: '关闭', onClick: () => mask.remove() }),
        ])
    ]);

    mask.appendChild(box);
    document.body.appendChild(mask);

    // 2. 调用底层识别函数
    try {
        const text = await runOcrForPdf(imageBlob);
        resultBox.textContent = text.trim() || '（未识别到文字，请重试）';
    } catch (err) {
        resultBox.textContent = '❌ 识别失败：' + err.message;
        console.error(err);
    }
}

// ============ 截图预览与操作弹窗 ============
async function openScreenshotPreview(blob, pageNum) {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center' } });
    const box = el('div', { style: { maxWidth: '90vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', background: 'var(--card)', borderRadius: '12px', overflow: 'hidden' } });
    mask.appendChild(box);

    const url = URL.createObjectURL(blob);

    // 1. 顶部标题
    box.appendChild(el('div', { style: { padding: '12px 16px', background: 'var(--bg)', fontWeight: 'bold', fontSize: '14px', borderBottom: '1px solid rgba(0,0,0,.05)' }, text: `✂️ 截图预览 (第 ${pageNum} 页)` }));

    // 2. 图片预览区
    const imgWrap = el('div', { style: { flex: '1', overflow: 'auto', padding: '16px', display: 'flex', justifyContent: 'center' } }, [
        el('img', { src: url, style: { maxWidth: '100%', objectFit: 'contain', borderRadius: '4px', boxShadow: '0 2px 8px rgba(0,0,0,0.1)' } })
    ]);
    box.appendChild(imgWrap);

    // 3. 底部操作按钮
    const actionRow = el('div', { style: { padding: '12px 16px', display: 'flex', gap: '8px', flexWrap: 'wrap', borderTop: '1px solid rgba(0,0,0,.05)' } }, [
        el('button', {
            class: 'btn btn-ghost', text: '📋 复制图片',
            onClick: async () => {
                try {
                    await navigator.clipboard.write([
                        new ClipboardItem({ 'image/png': blob })
                    ]);
                    toastSuccess('图片已复制到剪贴板');
                } catch (e) { toastError('复制失败，请长按图片或另存为'); }
            }
        }),
        el('button', {
            class: 'btn btn-ghost', text: '💾 另存为',
            onClick: async () => {
                await downloadFileWithPath(blob, `截图_第${pageNum}页_${Date.now()}.png`, 'image/png', ['.png']);
            }
        }),
        el('button', {
            class: 'btn btn-primary', text: '📥 存为新知识点',
            onClick: () => {
                // 调用我们即将写的新函数，直接打开编辑页面
                saveScreenshotToPoint(blob);
                mask.remove();
                URL.revokeObjectURL(url);
            }
        }),
        el('button', { class: 'btn btn-primary', text: '关闭', onClick: () => { mask.remove(); URL.revokeObjectURL(url); } })
    ]);
    box.appendChild(actionRow);

    mask.addEventListener('click', (e) => {
        if (e.target === mask) { mask.remove(); URL.revokeObjectURL(url); }
    });

    document.body.appendChild(mask);
}

// ============ 将截图存为知识点 ============
async function saveScreenshotToPoint(blob) {
    try {
        const { dbPut } = await import('../db.js');
        const { uuid } = await import('../utils/id.js');
        const store = await import('../store.js');

        // 1. 先把图片存入 IndexedDB
        const imgId = uuid();
        // 读取图片真实尺寸
        const imgObj = new Image();
        imgObj.src = URL.createObjectURL(blob);
        await new Promise(r => { imgObj.onload = r; });

        await dbPut('images', {
            id: imgId,
            originalBlob: blob,
            annotatedBlob: blob,
            width: imgObj.width,
            height: imgObj.height,
            dpr: 1,
            createdAt: new Date().toISOString()
        });
        URL.revokeObjectURL(imgObj.src);

        // 2. 查找最近查看过的章节
        const recentChapterId = localStorage.getItem('kg_last_chapter_id');

        // 3. 跳转到新建知识点页面，并带上图片 ID
        // 如果系统记住了最近的章节，就自动填入 chapterId，否则让用户自己选
        const queryStr = recentChapterId ? `?chapterId=${recentChapterId}&imageId=${imgId}` : `?imageId=${imgId}`;
        window.location.hash = `#/edit-point/new${queryStr}`;

        toastSuccess('截图已准备好，请填写知识点内容');
    } catch (err) {
        console.error(err);
        toastError('创建知识点失败');
    }
}

export { openOcrResultPanel, openScreenshotPreview };
