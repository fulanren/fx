import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { ensurePdfJs } from '../utils/deps.js';

// ============ 文字超链接设置弹窗 ============
async function openTextLinkModal(textItem) {
  if (!textItem) return;

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '450px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' } });
  mask.appendChild(box);

  box.appendChild(el('h3', { text: '🔗 文字连接设置' }));

  if (textItem.link) {
    let currentLinkText = '';
    if (textItem.link.type === 'url') currentLinkText = `网页：${textItem.link.value}`;
    else if (textItem.link.type === 'anchor') currentLinkText = `锚点 (ID: ${textItem.link.value})`;
    else if (textItem.link.type === 'internal') currentLinkText = `本 PDF 第 ${textItem.link.anchorId || textItem.link.page} 页/锚点`;
    else if (textItem.link.type === 'file') currentLinkText = `其他文档：第 ${textItem.link.page} 页`;

    box.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--primary)', margin: '8px 0', padding: '8px', background: 'rgba(142,202,230,.1)', borderRadius: '6px' }, text: `当前已连接：${currentLinkText}` }));
  }

  const typeSelect = el('select', { style: { width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)', marginBottom: '16px', fontSize: '14px' } }, [
    el('option', { value: 'url', text: '🌐 打开网页 (URL)' }),
    el('option', { value: 'anchor', text: '🔗 设为锚点 (允许其他链接跳转至此)' }),
    el('option', { value: 'file', text: '📄 连接至本 PDF 内部页 / 其他 PDF' }),
  ]);

  if (textItem.link && textItem.link.type) {
    if (textItem.link.type === 'internal') {
      typeSelect.value = 'file';
    } else {
      typeSelect.value = textItem.link.type;
    }
  }

  const contentArea = el('div');
  let selectedPdfId = null;
  let currentAnchor = null;

  async function renderContent() {
    contentArea.innerHTML = '';

    if (typeSelect.value === 'url') {
      const urlInput = el('input', { type: 'url', placeholder: 'https://', value: textItem.link?.type === 'url' ? textItem.link.value : '', style: { width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)', fontSize: '14px' } });
      contentArea.appendChild(el('div', { class: 'field', style: { marginBottom: '12px' } }, [el('label', { text: '网页地址' }), urlInput]));
      contentArea.dataset.urlInput = urlInput;
    }
    else if (typeSelect.value === 'anchor') {
      const anchorId = textItem.id;
      currentAnchor = anchorId;

      const anchorInput = el('input', {
        type: 'text', value: anchorId,
        style: { width: '100%', padding: '8px', borderRadius: '6px', border: '2px solid var(--primary)', fontSize: '14px', fontFamily: 'monospace', background: 'rgba(142,202,230,0.05)' },
        onInput: (e) => { currentAnchor = e.target.value; }
      });

      contentArea.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', padding: '0 0 12px 0' } }, [
        el('p', { text: '设置后，这段文字将成为“锚点”。你可以去其他文字，选择“连接至本 PDF”并输入以下锚点标识：' }),
      ]));
      contentArea.appendChild(el('div', { class: 'field' }, [el('label', { text: '锚点标识 (可修改)' }), anchorInput]));
    }
    else if (typeSelect.value === 'file') {
      contentArea.appendChild(el('div', { style: { fontSize: '13px', fontWeight: 'bold', marginBottom: '8px' }, text: '选择目标文档：' }));

      const fileList = el('div', { style: { maxHeight: '160px', overflowY: 'auto', background: 'var(--bg)', borderRadius: '6px', padding: '8px', border: '1px solid rgba(0,0,0,.05)' } });
      contentArea.appendChild(fileList);

      const pageRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', background: 'rgba(0,0,0,0.02)', padding: '8px', borderRadius: '8px' } });
      contentArea.appendChild(pageRow);

      const urlParams = new URLSearchParams(window.location.hash.split('?')[1]);
      const currentPdfId = urlParams.get('pdfId');
      selectedPdfId = textItem.link?.value || currentPdfId;

      const req = indexedDB.open('kaogong_db');
      req.onsuccess = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('pdfs')) { fileList.innerHTML = '<div style="text-align:center;">暂无文档</div>'; return; }
        const trans = db.transaction('pdfs', 'readonly');
        const storeReq = trans.objectStore('pdfs').getAll();
        storeReq.onsuccess = async () => {
          const pdfs = storeReq.result || [];
          fileList.innerHTML = '';

          const currentRec = pdfs.find(p => p.id === currentPdfId);
          if (currentRec) {
            pdfs.splice(pdfs.indexOf(currentRec), 1);
            pdfs.unshift(currentRec);
          }

          if (pdfs.length === 0) {
            fileList.appendChild(el('div', { style: { textAlign: 'center', color: 'var(--text-2)' }, text: '暂无历史文档' }));
            return;
          }

          let currentTotalPages = 1;

          async function renderPageRow() {
            pageRow.innerHTML = '';
            const p = pdfs.find(x => x.id === selectedPdfId);
            if (!p) return;

            let defaultPage = 1;
            if (textItem.link && textItem.link.type !== 'url' && textItem.link.type !== 'anchor' && textItem.link.value === selectedPdfId) {
              if (textItem.link.page) defaultPage = textItem.link.page;
              if (textItem.link.anchorId) defaultPage = textItem.link.anchorId;
            }

            try {
              const buf = await p.blob.arrayBuffer();
              ensurePdfJs();
              const pdfDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;
              currentTotalPages = pdfDoc.numPages;
            } catch (e) { }

            const pageInput = el('input', {
              type: 'text', value: String(defaultPage),
              style: { width: '60px', padding: '6px', textAlign: 'center', borderRadius: '6px', border: '1px solid rgba(0,0,0,.15)', fontSize: '14px', fontWeight: 'bold', color: 'var(--primary-dark)' }
            });

            const minusBtn = el('button', {
              class: 'btn btn-sm btn-ghost', text: '−',
              onClick: () => {
                const val = parseInt(pageInput.value);
                if (!isNaN(val) && val > 1) pageInput.value = val - 1;
              }
            });
            const plusBtn = el('button', {
              class: 'btn btn-sm btn-ghost', text: '+',
              onClick: () => {
                const val = parseInt(pageInput.value);
                if (!isNaN(val) && val < currentTotalPages) pageInput.value = val + 1;
              }
            });

            pageRow.appendChild(el('span', { style: { fontSize: '13px', fontWeight: 'bold' }, text: '跳转至：' }));
            pageRow.appendChild(minusBtn);
            pageRow.appendChild(pageInput);
            pageRow.appendChild(plusBtn);
            pageRow.appendChild(el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: `/ 共 ${currentTotalPages} 页` }));

            contentArea.dataset.targetInput = pageInput;
          }

          pdfs.forEach(p => {
            const isSelected = selectedPdfId === p.id;
            const isCurrentPdf = p.id === currentPdfId;
            const itemEl = el('div', {
              style: { padding: '10px', borderBottom: '1px solid rgba(0,0,0,.05)', fontSize: '13px', cursor: 'pointer', background: isSelected ? 'rgba(142,202,230,.2)' : 'transparent', borderRadius: '4px', border: isSelected ? '1px solid var(--primary)' : '1px solid transparent' },
              onClick: () => {
                selectedPdfId = p.id;
                renderContent();
              }
            }, [
              el('div', { text: `${isCurrentPdf ? '📍 [本 PDF] ' : '📄 '}${p.name}`, style: { fontWeight: '600', color: isSelected ? 'var(--primary-dark)' : 'inherit' } }),
            ]);
            fileList.appendChild(itemEl);
          });

          if (selectedPdfId) {
            await renderPageRow();
          }
        };
      };
    }
  }

  typeSelect.onchange = renderContent;
  box.appendChild(typeSelect);
  box.appendChild(contentArea);
  await renderContent();

  const actionRow = el('div', { style: { display: 'flex', gap: '8px', marginTop: '16px' } }, [
    el('button', { class: 'btn btn-ghost', text: '取消', style: { flex: '1' }, onClick: () => mask.remove() }),
    el('button', {
      class: 'btn btn-ghost', text: '移除链接', style: { color: 'var(--danger)', flex: '1' },
      onClick: () => {
        textItem.link = null;
        if (window.__textLayer) { window.__textLayer.save(); window.__textLayer.redraw(); }
        mask.remove();
      }
    }),
    el('button', {
      class: 'btn btn-primary', text: '确认连接', style: { flex: '1.5' },
      onClick: () => {
        if (typeSelect.value === 'anchor') {
          textItem.link = { type: 'anchor', value: currentAnchor, page: 1 };
        } else if (typeSelect.value === 'url') {
          const url = contentArea.dataset.urlInput?.value.trim();
          if (!url) { toastError('请输入网页地址'); return; }
          textItem.link = { type: 'url', value: url };
        } else if (typeSelect.value === 'file') {
          const val = contentArea.dataset.targetInput?.value.trim() || '1';
          const isAnchor = isNaN(parseInt(val));
          const urlParams = new URLSearchParams(window.location.hash.split('?')[1]);
          const currentPdfId = urlParams.get('pdfId');

          textItem.link = {
            type: selectedPdfId === currentPdfId ? 'internal' : 'file',
            value: selectedPdfId || currentPdfId,
            page: isAnchor ? 1 : parseInt(val),
            anchorId: isAnchor ? val : null
          };
        }
        if (window.__textLayer) { window.__textLayer.save(); window.__textLayer.redraw(); }
        mask.remove();
        toastSuccess('连接已保存');
      }
    })
  ]);

  box.appendChild(actionRow);
  document.body.appendChild(mask);
}


export { openTextLinkModal };
