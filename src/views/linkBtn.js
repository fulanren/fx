import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';

export function createLinkBtn(ctx) {
  return el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: '0 6px', fontSize: '14px', color: 'var(--primary)', flexShrink: '0', marginLeft: '4px' },
    text: '🔗',
    title: '插入双向链接',
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => {
      e.preventDefault();
      if (typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();

      const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
      const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '90%', padding: '16px' } });

      const searchInput = el('input', {
        placeholder: '搜索要链接的知识点或文件夹...',
        style: { width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #ccc', marginBottom: '12px', boxSizing: 'border-box', outline: 'none' }
      });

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

            head.appendChild(arrow);
            head.appendChild(title);

            head.onclick = (e) => {
              e.stopPropagation();
              insertLink({ id: node.id, name: node.name || '未命名文件夹', type: 'folder' });
            };

            const childrenBox = document.createElement('div');
            childrenBox.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';

            if (searchKeyword) {
              childrenBox.style.display = 'flex';
            } else {
              childrenBox.style.display = 'none';
              if (hasChildren) arrow.textContent = '▸';
            }

            subFolders.forEach(sf => childrenBox.appendChild(renderNode(sf, level + 1, false)));
            childPoints.forEach(cp => childrenBox.appendChild(renderNode(cp, level + 1, true)));

            arrow.onclick = (e) => {
              e.stopPropagation();
              if (!hasChildren) return;
              const isHidden = childrenBox.style.display === 'none';
              childrenBox.style.display = isHidden ? 'flex' : 'none';
              arrow.textContent = isHidden ? '▾' : '▸';
            };

            elDiv.appendChild(head);
            elDiv.appendChild(childrenBox);

          } else {
            const cardWrap = document.createElement('div');
            cardWrap.style.cssText = 'display: flex; align-items: center; padding: 6px 8px; cursor: pointer; border-radius: 6px; font-size: 13px; transition: background 0.2s;';
            cardWrap.onmouseenter = () => cardWrap.style.background = 'rgba(142,202,230,0.15)';
            cardWrap.onmouseleave = () => cardWrap.style.background = 'transparent';

            const plainText = node.content ? node.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';
            cardWrap.innerHTML = `<span style="color:var(--primary);margin-right:6px;font-size:14px;">📄</span><span style="word-break:break-all; flex:1;">${plainText || '无内容'}</span>`;

            cardWrap.onclick = (e) => {
              e.stopPropagation();
              insertLink({ id: node.id, name: plainText || '卡片', type: 'point' });
            };
            elDiv.appendChild(cardWrap);
          }
          return elDiv;
        };

        const roots = allTasks.filter(t => !t.parentId || !allTasks.some(parent => parent.id === t.parentId));
        let rootNodes = roots.length > 0 ? roots : allTasks;

        const renderedIds = new Set();
        rootNodes.forEach(t => {
          if (!renderedIds.has(t.id)) {
            renderedIds.add(t.id);
            listWrap.appendChild(renderNode(t, 0, false));
          }
        });

        const loosePoints = allPoints.filter(p => !p.taskId && !p.chapterId);
        if (loosePoints.length > 0) {
          const looseWrap = document.createElement('div');
          looseWrap.innerHTML = `<div style="font-size: 12px; font-weight:bold; color: #888; padding: 12px 8px 4px; border-top: 1px dashed #ddd; margin-top: 8px;">📌 无归属卡片</div>`;
          loosePoints.forEach(p => looseWrap.appendChild(renderNode(p, 0, true)));
          listWrap.appendChild(looseWrap);
        }

        if (listWrap.children.length === 0) {
          listWrap.appendChild(el('div', { text: '暂无数据', style: { textAlign: 'center', padding: '20px', color: '#999' } }));
        }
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
          textToInsert = currentSelection;
          isTextSelected = true;
        }
        else if (ctx.savedRange && !ctx.savedRange.collapsed && targetEditor.contains(ctx.savedRange.startContainer)) {
          textToInsert = ctx.savedRange.toString().trim();
          isTextSelected = true;
          sel.removeAllRanges();
          sel.addRange(ctx.savedRange);
        }
        else {
          textToInsert = item.name;
          const range = document.createRange();
          range.selectNodeContents(targetEditor);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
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

        if (targetEditor === ctx.contentInput) {
          ctx.form.content = ctx.contentInput.innerHTML;
        } else {
          ctx.form.explanation = ctx.explainInput.innerHTML;
        }
        if (typeof store !== 'undefined' && store.updatePoint) {
          store.updatePoint(ctx.entityId, { content: ctx.form.content, explanation: ctx.form.explanation });
        }
        targetEditor.dispatchEvent(new Event('input', { bubbles: true }));
        if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();
        if (targetEditor === ctx.explainInput && typeof ctx.saveExplainRange === 'function') ctx.saveExplainRange();
        if (typeof ctx.queueSave === 'function') ctx.queueSave();

        mask.remove();
        toastSuccess(isTextSelected ? `已将「${textToInsert}」设为链接` : '已插入链接');
      };

      searchInput.oninput = (e) => {
        searchKeyword = e.target.value.trim().toLowerCase();
        if (searchKeyword) {
          listWrap.innerHTML = '';
          const matchedTasks = allTasks.filter(t => (t.name || '').toLowerCase().includes(searchKeyword));
          const matchedPoints = allPoints.filter(p => (p.content || '').toLowerCase().includes(searchKeyword));

          matchedTasks.forEach(t => {
            const d = document.createElement('div');
            d.style.cssText = 'padding: 8px; cursor: pointer; border-radius: 6px; font-size: 13px; font-weight: 600;';
            d.innerHTML = `📁 ${t.name}`;
            d.onclick = () => insertLink({ id: t.id, name: t.name, type: 'folder' });
            listWrap.appendChild(d);
          });
          matchedPoints.forEach(p => {
            const plainText = p.content.replace(/<[^>]+>/g, '').trim().substring(0, 30);
            const d = document.createElement('div');
            d.style.cssText = 'padding: 8px; cursor: pointer; border-radius: 6px; font-size: 13px;';
            d.innerHTML = `📄 ${plainText}`;
            d.onclick = () => insertLink({ id: p.id, name: plainText, type: 'point' });
            listWrap.appendChild(d);
          });
          if (listWrap.children.length === 0) {
            listWrap.appendChild(el('div', { text: '没有找到匹配项', style: { textAlign: 'center', padding: '20px', color: '#999' } }));
          }
        } else {
          renderTree();
        }
      };

      renderTree();

      box.appendChild(el('h3', { text: '插入双向链接', style: { marginBottom: '12px', fontSize: '16px' } }));
      box.appendChild(searchInput);
      box.appendChild(listWrap);

      // 将管理入口和取消按钮放在同一行
      box.appendChild(el('div', { style: { display: 'flex', gap: '8px', marginTop: '16px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: '⚙️ 管理已连接项',
          style: { flex: '1', padding: '10px', fontSize: '13px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,0.15)' },
          onClick: () => {
            mask.remove();

            // 1. 强行同步最新内容到 form
            if (typeof ctx.syncActiveForm === 'function') ctx.syncActiveForm();

            // 2. 强行把 form 里的最新内容写进本地数据库，防止去管理页看到的是旧数据
            const latestContent = ctx.contentInput.tagName === 'TEXTAREA' ? ctx.contentInput.value : ctx.contentInput.innerHTML;
            store.updatePoint(ctx.entityId, {
              content: latestContent,
              explanation: ctx.explainInput.innerHTML
            });

            // 3. 调取最新数据打开管理弹窗
            const pointData = store.getPoint(ctx.entityId);
            if (pointData && ctx.openConnectionManager) {
              ctx.openConnectionManager(pointData);
            } else {
              toastError('未找到管理入口');
            }
          }
        }),
        el('button', {
          class: 'btn btn-ghost',
          text: '取消',
          style: { flex: '1', padding: '10px', fontSize: '13px' },
          onClick: () => mask.remove()
        })
      ]));

      mask.appendChild(box);
      document.body.appendChild(mask);

      setTimeout(() => searchInput.focus(), 100);
    }
  });
}