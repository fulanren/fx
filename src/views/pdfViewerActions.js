import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { dbPut } from '../db.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { uuid } from '../utils/id.js';

async function openLinkSelector(pageNum, pdfId, totalPages) {
    // 1. 获取系统里所有的知识点和当前 PDF 的信息
    let currentPdfPages = 0;
    // 页数由调用方传入，避免依赖从未创建的悬浮球元素
    if (typeof totalPages === 'number' && totalPages > 0) currentPdfPages = totalPages;

    // 获取当前 PDF 总页数 (从 DOM 中的悬浮球尝试获取，或者给个默认值)
    // 兜底：尝试从旧的悬浮球元素读取（通常不存在）
    const pageFloat = document.getElementById('pdf-page-float');
    if (!currentPdfPages && pageFloat) currentPdfPages = parseInt(pageFloat.textContent.split('/')[1]) || 0;

    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', maxHeight: '80vh', display: 'flex', flexDirection: 'column' } });
    mask.appendChild(box);

    box.appendChild(el('h3', { text: '🔗 创建双向连接' }));
    box.appendChild(el('p', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '12px' }, text: `为第 ${pageNum} 页关联到：` }));

    const tabRow = el('div', { style: { display: 'flex', gap: '8px', marginBottom: '12px' } });
    const listWrap = el('div', { style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px' } });

    box.appendChild(tabRow);
    box.appendChild(listWrap);

    let currentTab = 'pdf'; // 'pdf' | 'point'

    function renderTabs() {
        tabRow.innerHTML = '';
        tabRow.appendChild(el('button', {
            class: 'btn btn-sm ' + (currentTab === 'pdf' ? 'btn-primary' : 'btn-ghost'),
            text: '📄 本 PDF 页',
            onClick: () => { currentTab = 'pdf'; renderTabs(); renderList(); }
        }));
        tabRow.appendChild(el('button', {
            class: 'btn btn-sm ' + (currentTab === 'otherPdf' ? 'btn-primary' : 'btn-ghost'),
            text: '📂 其他文档',
            onClick: () => { currentTab = 'otherPdf'; renderTabs(); renderList(); }
        }));
        tabRow.appendChild(el('button', {
            class: 'btn btn-sm ' + (currentTab === 'point' ? 'btn-primary' : 'btn-ghost'),
            text: '💡 知识点',
            onClick: () => { currentTab = 'point'; renderTabs(); renderList(); }
        }));
    }

    async function renderList() {
        listWrap.innerHTML = '';

        if (currentTab === 'pdf') {
            // 1. 关联本 PDF 其他页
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
            //暴力读取 IndexedDB 的所有 PDF 数据
            const allPdfs = await new Promise((resolve) => {
                try {
                    const req = indexedDB.open('kaogong_db');
                    req.onsuccess = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains('pdfs')) { resolve([]); return; }
                        const t = db.transaction('pdfs', 'readonly');
                        const storeReq = t.objectStore('pdfs').getAll();
                        storeReq.onsuccess = () => resolve(storeReq.result || []);
                        storeReq.onerror = () => resolve([]);
                    };
                    req.onerror = () => resolve([]);
                } catch { resolve([]); }
            });

            const otherPdfs = allPdfs.filter(p => p.id !== pdfId);

            // 1. 外部导入按钮
            listWrap.appendChild(el('button', {
                class: 'btn btn-sm btn-primary',
                text: '📁 从本地导入并关联外部 PDF',
                style: { margin: '8px 0', justifyContent: 'center' },
                onClick: () => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.accept = 'application/pdf';
                    input.onchange = async () => {
                        const file = input.files[0];
                        if (!file) return;
                        toastSuccess('正在读取文件...');

                        const newPdfId = uuid();
                        //强制使用底层的 dbPut
                        await new Promise((resolve, reject) => {
                            const req = indexedDB.open('kaogong_db');
                            req.onsuccess = (e) => {
                                const db = e.target.result;
                                const t = db.transaction('pdfs', 'readwrite');
                                const s = t.objectStore('pdfs');
                                s.put({ id: newPdfId, blob: file, name: file.name, createdAt: new Date().toISOString() });
                                t.oncomplete = resolve;
                                t.onerror = reject;
                            };
                        });

                        // 生成占位图记录，以便全局可见
                        const fakeImgId = uuid();
                        await new Promise((resolve) => {
                            const req = indexedDB.open('kaogong_db');
                            req.onsuccess = (e) => {
                                const db = e.target.result;
                                const t = db.transaction('images', 'readwrite');
                                t.objectStore('images').put({
                                    id: fakeImgId, type: 'pdf_placeholder',
                                    originalBlob: new Blob([], { type: 'text/plain' }),
                                    annotatedBlob: new Blob([], { type: 'text/plain' }),
                                    width: 0, height: 0, dpr: 1,
                                    pdfId: newPdfId, pdfName: file.name, pdfPages: '?',
                                    createdAt: new Date().toISOString()
                                });
                                t.oncomplete = resolve;
                            };
                        });

                        if (window.store && window.store.addImageToPoint) {
                            window.store.addImageToPoint(pointId, fakeImgId);
                        }

                        const targetP = prompt(`已成功导入「${file.name}」\n你想关联到该文档的第几页？`, '1');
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

            // 2. 渲染现有 PDF 列表
            if (otherPdfs.length === 0) {
                listWrap.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '10px' }, text: '暂无其他已存文档' }));
            } else {
                otherPdfs.forEach(p => {
                    listWrap.appendChild(el('button', {
                        class: 'btn btn-ghost',
                        style: { justifyContent: 'flex-start', padding: '8px 12px', fontSize: '13px', border: '1px solid rgba(0,0,0,.05)' },
                        text: `📄 ${p.name || '未命名文档'}`,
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
        }
        else if (currentTab === 'point') {
            // 3. 关联知识点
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

                            let pt = store.getPoint(p.id);
                            if (pt) {
                                if (!pt.linkedPdfs) pt.linkedPdfs = [];
                                pt.linkedPdfs.push({ pdfId: pdfId, pdfName: pdfRecord.name, page: pageNum });
                                store.updatePoint(pt.id, { linkedPdfs: pt.linkedPdfs });
                            }

                            toastSuccess(`已建立双向连接`);
                            mask.remove();
                        }
                    }));
                });
            }
        }
    }

    // 底部增加一个自定义备注框（可选）
    const customNoteInput = el('input', {
        type: 'text', placeholder: '或者手动输入一个链接备注…',
        style: { width: '100%', padding: '8px', marginTop: '12px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.15)', fontSize: '13px' }
    });

    box.appendChild(customNoteInput);

    box.appendChild(el('div', { class: 'confirm-actions', style: { marginTop: '12px', flexWrap: 'wrap' } }, [
        el('button', {
            class: 'btn btn-primary', text: '✅ 生成内部跳转',
            onClick: () => {
                // 这里是刚才写好的内部跳转（略过，保持不变）
                if (customNoteInput.value.trim()) {
                    let links = JSON.parse(localStorage.getItem(`kg_pdf_links_${pdfId}`) || '[]');
                    links.push({ sourcePage: pageNum, targetTitle: customNoteInput.value.trim() });
                    localStorage.setItem(`kg_pdf_links_${pdfId}`, JSON.stringify(links));
                    toastSuccess(`已生成自定义连接：${customNoteInput.value}`);
                } else {
                    toastError('请选择一个目标或输入备注');
                    return;
                }
                mask.remove();
            }
        }),
        el('button', {
            class: 'btn btn-ghost', text: '📋 复制文本链接',
            onClick: async () => {
                //生成可以到处粘贴的文本链接
                let title = customNoteInput.value.trim() || '查看详情';
                let target = '';

                // 如果用户选中了某一页
                if (currentTab === 'pdf') {
                    const targetPageStr = prompt('你要关联到第几页？', '1');
                    if (!targetPageStr) return;
                    target = `【跳转到 PDF: ${pdfRecord.name} 第${targetPageStr}页】\n链接：#/pdf-viewer/${pdfId}?pointId=${pointId}&page=${targetPageStr}`;
                } else {
                    target = `【关联知识点: ${title}】\n链接：#/search?q=${encodeURIComponent(title)}`;
                }

                try {
                    await navigator.clipboard.writeText(target);
                    toastSuccess('文本链接已复制，可粘贴到任何地方');
                    mask.remove();
                } catch (e) {
                    toastError('复制失败，请手动选中复制');
                }
            }
        }),
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
    ]));

    renderTabs();
    renderList();
    document.body.appendChild(mask);
}

// ============ 统一下载封装 ============
async function downloadFileWithPath(blob, filename, mimeType, extensions) {
    if (window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [{ description: '导出文件', accept: { [mimeType]: extensions } }],
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            toastSuccess('导出成功');
            return;
        } catch (err) {
            if (err.name === 'AbortError') return;
        }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
    toastSuccess('已开始下载');
}

// ============ 图片文字识别 (OCR) ============

export { openLinkSelector, downloadFileWithPath };
