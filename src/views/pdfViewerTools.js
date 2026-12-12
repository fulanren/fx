import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { dbPut } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { uuid } from '../utils/id.js';
import { checkLib, ocrRecognize, ocrErrText } from '../utils/deps.js';
import { downloadFileWithPath } from './pdfViewerActions.js';

/**
 * 把框选出来的 blob 洗成「白底、放大过的 JPEG base64」再交给引擎。
 * 1) 白底：PDF 选区可能是透明 PNG，透明区会被当成黑底，字就读不出来；
 * 2) 放大：框小了只有几十像素，tesseract 基本认不出，长边不足 900px 时等比放大（最多 3 倍）；
 * 3) base64：比 Blob 更稳，绕开 blobURL 被回收 / 解码失败的情况。
 */
async function prepareOcrImage(imageBlob) {
    if (!imageBlob) throw new Error('没有拿到选区图片（选区太大或画布被浏览器限制），请重新框选');

    const url = URL.createObjectURL(imageBlob);
    try {
        const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('选区图片解码失败，请重新框选'));
            i.src = url;
        });

        const w0 = img.naturalWidth || img.width;
        const h0 = img.naturalHeight || img.height;
        if (!w0 || !h0) throw new Error('选区图片尺寸为 0，请重新框选');

        const scale = w0 < 900 ? Math.min(3, 900 / w0) : 1;
        const w = Math.round(w0 * scale);
        const h = Math.round(h0 * scale);

        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        if (ctx.imageSmoothingQuality) ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);

        return cv.toDataURL('image/jpeg', 0.95);
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function runOcrForPdf(imageBlob) {
    const c = checkLib('Tesseract');
    if (!c.ok) throw new Error(c.hint);

    //把进度直接显示在弹窗里
    const progressText = document.getElementById('ocr-text-result');

    try {
        const input = await prepareOcrImage(imageBlob);
        const result = await ocrRecognize(
            input,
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
        return ((result && result.data && result.data.text) || '').trim();
    } catch (err) {
        console.error('OCR识别崩溃:', err);
        // 注意：tesseract 的 worker 出错时 reject 的是字符串，err.message 会是 undefined，
        // 以前这里拼出来就是「识别引擎报错: undefined」，等于把真正原因吞掉了。
        throw new Error(ocrErrText(err));
    }
}

// ============ OCR 识别结果弹窗 ============
async function openOcrResultPanel(imageBlob, pointId, store, dbPut, uuid, toastSuccess, toastError, folderId = '') {
    // 1. 创建带加载动画的弹窗
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const LOADING = '🔍 正在识别文字，首次识别需要下载语言包（中文约 2MB）…';
    const resultBox = el('div', {
        id: 'ocr-text-result',
        text: LOADING,
        style: {
            maxHeight: '190px', overflowY: 'auto', overflowX: 'auto',
            padding: '10px 12px', borderRadius: '8px',
            background: 'var(--bg)', border: '1px solid rgba(0,0,0,.06)',
            fontSize: '12.5px', lineHeight: '1.6', color: 'var(--text)',
            whiteSpace: 'pre-wrap', wordBreak: 'break-all',
        }
    });
    const countEl = el('span', { style: { fontSize: '11px', color: 'var(--text-2)' }, text: '' });

    // 结果还没出来 / 失败了，就不能复制或建卡
    const notReady = () => {
        const t = resultBox.textContent || '';
        return !t || t.includes('正在识别') || t.includes('正在加载') || t.startsWith('❌') || t.includes('未识别到文字');
    };
    const miniBtn = (cls, text, onClick, extra = {}) => el('button', {
        class: `btn btn-sm ${cls}`, text,
        style: { height: '28px', minHeight: '28px', fontSize: '12px', padding: '0 10px', borderRadius: '7px', ...extra },
        onClick
    });

    const retryBtn = miniBtn('btn-ghost', '🔄 重试', () => runOnce(), { display: 'none' });

    const box = el('div', {
        class: 'confirm-box confirm-box--compact',
        style: { maxWidth: '380px', padding: '14px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }
    }, [
        // 紧凑标题栏：图标 + 标题 + 关闭
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
            el('div', {
                text: '文',
                style: {
                    width: '26px', height: '26px', flexShrink: '0', borderRadius: '6px',
                    background: 'rgba(142,202,230,.22)', color: 'var(--primary-dark)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontWeight: '700', fontSize: '13px'
                }
            }),
            el('div', { style: { flex: '1', minWidth: '0' } }, [
                el('div', { text: '文字提取结果', style: { fontSize: '14px', fontWeight: '700', lineHeight: '1.25' } }),
                el('div', { text: '识别后可复制或存为知识点', style: { fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.3', marginTop: '2px' } }),
            ]),
            el('button', {
                text: '✕', title: '关闭',
                style: { border: 'none', background: 'transparent', color: 'var(--text-2)', fontSize: '16px', cursor: 'pointer', padding: '0 2px' },
                onClick: () => mask.remove()
            }),
        ]),

        resultBox,

        el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } }, [
            countEl,
            el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' } }, [
                miniBtn('btn-ghost', '📋 复制', async () => {
                    if (notReady()) return;
                    try {
                        await navigator.clipboard.writeText(resultBox.textContent);
                        toastSuccess('已复制到剪贴板');
                        mask.remove();
                    } catch { toastError('复制失败'); }
                }),
                miniBtn('btn-primary', '📥 存为知识点', async () => {
                    if (notReady()) { toastError('请等待识别完成'); return; }
                    const text = resultBox.textContent;

                    const imgId = uuid();
                    await dbPut('images', {
                        id: imgId,
                        originalBlob: imageBlob,
                        annotatedBlob: imageBlob,
                        width: 0, height: 0, dpr: 1,
                        createdAt: new Date().toISOString()
                    });

                    const pt = pointId ? store.getPoint(pointId) : null;
                    // 卡片入口：落到卡片所在文件夹；文件夹入口：直接落到这个文件夹
                    const targetFolder = pt ? (pt.taskId || pt.chapterId) : (folderId || '');
                    if (targetFolder) {
                        store.createPoint({
                            chapterId: targetFolder,
                            taskId: targetFolder,
                            content: text,
                            imageIds: [imgId]
                        });
                        toastSuccess('已保存为新知识点');
                        mask.remove();
                    } else {
                        toastError('无法定位所属文件夹');
                    }
                }),
                retryBtn,
            ])
        ])
    ]);

    mask.appendChild(box);
    document.body.appendChild(mask);

    // 2. 调用底层识别函数（失败时把真正的错误原因显示出来，并露出「重试」）
    let running = false;
    async function runOnce() {
        if (running) return;
        running = true;
        retryBtn.style.display = 'none';
        resultBox.textContent = LOADING;
        resultBox.style.fontFamily = '';
        countEl.textContent = '';
        try {
            const text = await runOcrForPdf(imageBlob);
            resultBox.textContent = text || '（未识别到文字，可框选更小、更清晰的范围后重试）';
            // 识别出来的多半是代码/公式，等宽字体更好读
            resultBox.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
            countEl.textContent = text ? `${text.length} 字` : '0 字';
        } catch (err) {
            resultBox.textContent = '❌ 识别失败：' + ocrErrText(err);
            countEl.textContent = '识别失败';
            retryBtn.style.display = '';
            console.error(err);
        } finally {
            running = false;
        }
    }
    runOnce();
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
