import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess } from '../ui/toast.js';

// ==================== 自动将纯文本 [[...]] 转为蓝色外壳 ====================
function formatTextLinks(html) {
  if (!html) return '';

  // 如果已经包含 editor-link，说明已经格式化过了，直接返回，防止重复包裹导致嵌套！
  if (html.includes('class="editor-link"')) {
    return html;
  }

  // 匹配纯文本的 [[folder:xxx:名字]] 或 [[point:xxx:名字]]
  const regex = /\[\[(folder|point):([a-zA-Z0-9-]+):([^\]]+)\]\]/g;

  return html.replace(regex, (match, type, id, name) => {
    return `<span class="editor-link" data-link="${match}" style="color: #5C6BC0; font-size: inherit; line-height: inherit; font-weight: inherit; cursor: pointer;">${name}</span>`;
  });
}

// ==================== 分享图片辅助函数 ====================
// ============ 辅助函数（放在 generateShareImage 下方） ============
function getWrapLines(ctx, text, maxWidth) {
  const words = text.split('');
  let lines = [];
  let currentLine = '';
  for (let n = 0; n < words.length; n++) {
    const testLine = currentLine + words[n];
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && n > 0) {
      lines.push(currentLine);
      currentLine = words[n];
    } else {
      currentLine = testLine;
    }
  }
  lines.push(currentLine);
  return lines;
}


// ============ 辅助函数：圆角矩形 ============
function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  if (typeof radius === 'number') {
    radius = { tl: radius, tr: radius, br: radius, bl: radius };
  } else {
    radius = Object.assign({ tl: 0, tr: 0, br: 0, bl: 0 }, radius);
  }
  ctx.moveTo(x + radius.tl, y);
  ctx.lineTo(x + width - radius.tr, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius.tr);
  ctx.lineTo(x + width, y + height - radius.br);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius.br, y + height);
  ctx.lineTo(x + radius.bl, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius.bl);
  ctx.lineTo(x, y + radius.tl);
  ctx.quadraticCurveTo(x, y, x + radius.tl, y);
  ctx.closePath();
}


// ==================== 选择已有文件夹弹窗 ====================
// ============ 选择已有文件夹弹窗 ============
function openFolderSelectModal(onSelect) {
  const tasks = store.getTasks();

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const box = el('div', { class: 'confirm-box', style: { maxWidth: '360px', display: 'flex', flexDirection: 'column' } }, [
    el('h3', { text: '选择归属文件夹' }),
    el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '请选择要归入的文件夹：' }),
  ]);

  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '300px', overflowY: 'auto', marginBottom: '16px' } });

  if (tasks.length === 0) {
    list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '12px' }, text: '暂无文件夹，请先新建' }));
  } else {
    // 递归渲染文件夹列表
    const renderFolderList = (parentId, depth) => {
      const currentLevel = tasks.filter(t => (t.parentId || null) === parentId);

      currentLevel.forEach(t => {
        list.appendChild(el('div', {
          style: { padding: '10px 12px', background: 'var(--bg)', borderRadius: '8px', cursor: 'pointer', border: '1px solid rgba(0,0,0,.05)', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px', marginLeft: (depth * 16) + 'px' },
          onClick: () => {
            const chapters = store.getChapters(t.id);
            if (chapters.length > 0) {
              mask.remove();
              onSelect(chapters[0].id);
            } else {
              const newChap = store.createChapter({ name: '默认', taskId: t.id });
              mask.remove();
              onSelect(newChap.id);
            }
          }
        }, [
          el('span', { text: '📁' }),
          el('span', { text: t.name, style: { fontWeight: '600' } })
        ]));

        // 递归子文件夹
        renderFolderList(t.id, depth + 1);
      });
    };

    renderFolderList(null, 0);
  }

  box.appendChild(list);

  box.appendChild(el('div', { class: 'confirm-actions', style: { justifyContent: 'flex-end' } }, [
    el('button', {
      class: 'btn btn-primary', text: '➕ 新建文件夹',
      onClick: () => {
        const newName = prompt('新建文件夹名称：', '未命名文件夹');
        if (!newName || !newName.trim()) return;

        // 直接建文件夹
        const newTask = store.createTask({ name: newName.trim() });

        mask.remove();
        // 直接跳转到这个新文件夹，不需要强制关联子模块
        onSelect(newTask.id);
        toastSuccess(`已新建文件夹「${newName}」`);
      }
    }),
    el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
  ]));

  mask.appendChild(box);
  document.body.appendChild(mask);
}
export { formatTextLinks, getWrapLines, roundRect, openFolderSelectModal };
