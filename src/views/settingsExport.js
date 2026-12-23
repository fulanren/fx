import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, dbPut } from '../db.js';
import { hydrateForExport, GRAPH_EXPORT_CSS } from '../utils/richimg.js';
import { toMarkdown as rtToMarkdown, toPlain as rtToPlain } from '../utils/richtext.js';
import { showCustomColorManager, getCustomColors, MODULES } from '../utils/backupShared.js';

// ============ 导出弹窗============
export function openExportModal(defaultTaskId = null, defaultChapterId = null) {
  let currentFormat = 'zip';
  let onlyError = false;
  let includeImagesInDoc = false;
  let imageExportVersion = 'all';

  // 提前声明样式状态对象，供 IIFE 和 doExport 共享
  const exportStylesState = {
    theme: 'macaron',
    density: 'normal',
    size: 'medium',
    color: '#5FA8C7'
  };

  const selectedModules = new Set(MODULES.map(m => m.key));
  const selectedTaskIds = new Set(defaultTaskId ? [defaultTaskId] : []);
  const selectedChapterIds = new Set(defaultChapterId ? [defaultChapterId] : []);
  const selectedPointIds = new Set();
  // 范围树里被单独取消勾选的 PDF（空集合 = 全部导出，和卡片的选择约定一致）
  const excludedPdfIds = new Set();

  const tasks = store.getTasks();
  const taskListEl = el('div', { style: { maxHeight: '240px', overflowY: 'auto', paddingRight: '2px' } });
  const imgCheckboxWrap = el('label', { style: { display: 'none', alignItems: 'center', gap: '5px', cursor: 'pointer', fontSize: '11px', marginBottom: '5px', padding: '3px 6px', background: 'rgba(142,202,230,.08)', borderRadius: '5px' } }, [
    el('input', { type: 'checkbox', checked: includeImagesInDoc, onChange: (e) => { includeImagesInDoc = e.target.checked; }, style: { margin: 0, width: '12px', height: '12px' } }),
    el('span', { text: '📸 在文档中嵌入解释图片', style: { color: 'var(--primary-dark)', fontWeight: '600' } })
  ]);

  const sizeWarningEl = el('div', { style: { display: 'none', fontSize: '12px', color: 'var(--danger)', marginTop: '8px', fontWeight: 'bold' } });

  // 导出提示框变量
  const exportTip = el('div', {
    style: {
      display: 'none', padding: '8px 10px', marginBottom: '8px', background: 'rgba(142, 202, 230, 0.15)',
      border: '1px solid var(--primary)', borderRadius: '6px', fontSize: '12px', color: 'var(--primary-dark)', lineHeight: '1.4'
    }
  });
  imgCheckboxWrap.appendChild(sizeWarningEl);

  // 选择导出图片的版本
  const imgVersionWrap = el('div', { style: { display: 'none', marginBottom: '5px', padding: '5px 6px', background: 'var(--bg)', borderRadius: '6px' } }, [
    el('div', { style: { fontSize: '11px', fontWeight: '600', marginBottom: '3px' }, text: '图片导出格式' }),
    el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [
      ...[
        { val: 'all', label: '全部保留' },
        { val: 'annotated', label: '仅笔迹图' },
        { val: 'original', label: '仅原图' }
      ].map(opt => el('label', { style: { display: 'flex', alignItems: 'center', gap: '3px', fontSize: '11px', cursor: 'pointer', color: 'var(--text-2)' } }, [
        el('input', {
          type: 'radio', name: 'imgVersion', value: opt.val, checked: imageExportVersion === opt.val,
          style: { margin: 0, width: '12px', height: '12px' },
          onChange: () => { imageExportVersion = opt.val; }
        }),
        el('span', { text: opt.label })
      ]))
    ])
  ]);

  async function checkStorageSize() {
    if (!selectedModules.has('images')) {
      sizeWarningEl.style.display = 'none';
      return;
    }
    try {
      // 简单估算：遍历所有选中的知识点图片
      let totalSize = 0;
      // 把 store.getAllPoints() 改成安全的读取方式
      const allPoints = store.getPoints ? store.getPoints() : JSON.parse(localStorage.getItem('kg_points') || '[]');
      for (const p of allPoints) {
        for (const id of (p.imageIds || [])) {
          const dbGet = window.dbGet || (async () => null); // 确保有 dbGet
          const rec = await dbGet('images', id);
          if (rec && rec.originalBlob) totalSize += rec.originalBlob.size;
        }
      }
      const sizeMB = (totalSize / (1024 * 1024)).toFixed(1);
      if (sizeMB > 50) {
        sizeWarningEl.textContent = `⚠️ 包含图片体积约 ${sizeMB} MB，建议在电脑端操作以防卡顿。`;
        sizeWarningEl.style.display = 'block';
      } else {
        sizeWarningEl.style.display = 'none';
      }
    } catch (e) { console.warn('容量计算失败', e); }
  }

  function renderOnlyError() {
    // 强制刷新错题勾选框的 UI（通过重新生成整个弹窗太慢，这里只更新局部文字）
    const elCheck = document.querySelector('span:has(> span:contains("🔥 仅导出"))');
    // 上面这句选择器可能不兼容，我们用最简单的方法：重绘整个范围区域（利用闭包）
  }

  // 展开/折叠状态（跨重绘保留），顶层默认收起
  const expandedIds = new Set(store.getTasks().map(f => f.id)); // 默认展开，子文件夹卡片直接可见
  let dataModulesExpanded = true; // 数据模块列表折叠状态（默认展开）

  // 临时记录哪些文件夹被展开了
  const expandedFolders = new Set(store.getTasks().map(f => f.id)); // 默认全展开，卡片与 PDF 直接可见
  // 每个文件夹里的「大纲 / 卡片 / PDF」三组是否展开：key = `${folderId}:outline|card|pdf`
  const groupOpen = new Set();
  let allCardsCache = [];

  // 联动勾选函数（选父级自动全选子级和卡片）
  const toggleTaskRecursive = (taskId, isChecked) => {
    const allTasks = store.getTasks();
    const allPoints = store.getPoints();

    // 1. 处理自己
    if (isChecked) selectedTaskIds.add(taskId);
    else selectedTaskIds.delete(taskId);

    // 2. 递归处理所有子孙文件夹和卡片
    const processChildren = (parentId) => {
      const childTasks = allTasks.filter(t => t.parentId === parentId);
      childTasks.forEach(t => {
        if (isChecked) selectedTaskIds.add(t.id);
        else selectedTaskIds.delete(t.id);
        processChildren(t.id);
      });

      const childCards = allPoints.filter(p => (p.taskId === parentId || p.chapterId === parentId) && !p.deletedAt);
      childCards.forEach(p => {
        if (isChecked) selectedPointIds.add(p.id);
        else selectedPointIds.delete(p.id);
      });
    };
    processChildren(taskId);
  };

  const renderTaskTree = () => {
    taskListEl.innerHTML = '';

    const allTasks = store.getTasks ? store.getTasks() : [];
    const allPoints = store.getPoints ? store.getPoints() : [];

    // 每个文件夹挂了多少个 PDF（跟文件夹页「PDF（n）」同口径）
    const pdfCountOf = {};
    let folderPdfsAll = [];
    try {
      folderPdfsAll = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]')
        .filter(x => !x.deletedAt && x.folderId);
      folderPdfsAll.forEach(x => { pdfCountOf[x.folderId] = (pdfCountOf[x.folderId] || 0) + 1; });
    } catch (e) { }

    // 自定义大纲（分组展示用）
    let allOutlines = [];
    try { allOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]') || []; } catch (e) { }

    if (allTasks.length === 0) {
      taskListEl.appendChild(el('div', { text: '暂无文件夹', style: { fontSize: '12px', color: '#999', padding: '8px' } }));
      return;
    }

    // 递归渲染节点
    const renderNode = (node, level = 0, isLast = false) => {
      const isExpanded = expandedFolders.has(node.id);
      const isChecked = selectedTaskIds.has(node.id);

      const childCards = allPoints.filter(p => (p.taskId === node.id || p.chapterId === node.id) && !p.deletedAt);
      const subTasks = allTasks.filter(t => t.parentId === node.id);
      const nodePdfs = folderPdfsAll.filter(x => x.folderId === node.id);
      // 本文件夹的大纲（kg_custom_outlines：优先看 taskId，老数据没有 taskId 就按所属卡片推断）
      const cardIdSet = new Set(childCards.map(c => c.id));
      const nodeOutlines = allOutlines.filter(o => {
        if (o.taskId) return o.taskId === node.id;
        return (o.links || []).some(l => (l.cardIds || []).some(id => cardIdSet.has(id)));
      });
      const hasChildren = childCards.length > 0 || subTasks.length > 0 || nodePdfs.length > 0;

      // 目录树的每一层缩进用 paddingLeft + 虚线边框实现
      const wrap = el('div', {
        style: {
          position: 'relative',
          paddingLeft: level > 0 ? '10px' : '0',
          marginBottom: '1px'
        }
      });

      // 如果处于子级，画一根向下的虚线引导线
      if (level > 0) {
        wrap.style.borderLeft = '1px dashed rgba(0,0,0,0.12)';
        wrap.style.marginLeft = '2px';
      }

      // 1. 文件夹行
      const headRow = el('div', {
        style: {
          display: 'flex', alignItems: 'center', padding: '1px 0', gap: '5px',
          position: 'relative'
        }
      }, [
        // 如果处于子级，在左侧画一根短的横向连接线
        level > 0 ? el('div', { style: { position: 'absolute', left: '-10px', top: '50%', width: '10px', height: '1px', borderTop: '1px dashed rgba(0,0,0,0.15)' } }) : null,

        // 展开/收起箭头
        el('span', {
          text: hasChildren ? (isExpanded ? '▾' : '▸') : '·',
          style: { width: '14px', cursor: hasChildren ? 'pointer' : 'default', color: '#666', fontSize: '11px', display: 'flex', justifyContent: 'center', userSelect: 'none' },
          onClick: (e) => {
            e.stopPropagation();
            if (!hasChildren) return;
            if (isExpanded) expandedFolders.delete(node.id);
            else expandedFolders.add(node.id);
            renderTaskTree();
          }
        }),
        // 勾选框
        el('input', {
          type: 'checkbox',
          checked: isChecked,
          style: { margin: 0, cursor: 'pointer' },
          onChange: (e) => {
            e.stopPropagation();
            // 调用联动勾选函数
            toggleTaskRecursive(node.id, e.target.checked);
            if (e.target.checked && hasChildren) expandedFolders.add(node.id);
            renderTaskTree();
          }
        }),
        // 文件夹名称
        el('span', {
          text: `📁 ${node.name || '未命名'}`,
          style: { fontSize: '11.5px', lineHeight: '1.5', fontWeight: '600', cursor: 'pointer', flex: '1', userSelect: 'none' },
          onClick: () => {
            if (hasChildren) {
              if (isExpanded) expandedFolders.delete(node.id);
              else expandedFolders.add(node.id);
              renderTaskTree();
            }
          }
        }),
        // 卡片 / PDF 数量统计
        el('span', {
          text: `${childCards.length} 张卡片${(pdfCountOf[node.id] || 0) > 0 ? ` · ${pdfCountOf[node.id]} 个 PDF` : ''}`,
          style: { fontSize: '10px', color: (pdfCountOf[node.id] || 0) > 0 ? '#2f9e56' : '#999', flexShrink: 0 }
        })
      ]);
      wrap.appendChild(headRow);

      // 2. 展开后的内容：子文件夹 + 大纲 / 卡片 / PDF 三个可折叠分组
      if (isExpanded) {
        // 渲染子文件夹
        subTasks.forEach((sub, idx) => {
          wrap.appendChild(renderNode(sub, level + 1, idx === subTasks.length - 1 && childCards.length === 0));
        });

        // ---- 分组外壳：一行标题 + 可收起的列表 ----
        const makeGroup = (kind, title, rows) => {
          if (rows.length === 0) return null;
          const key = `${node.id}:${kind}`;
          const open = groupOpen.has(key);
          const head = el('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '4px', padding: '1px 0',
              cursor: 'pointer', userSelect: 'none', fontSize: '11px', fontWeight: '600', color: 'var(--text-2)'
            },
            onClick: (e) => {
              e.stopPropagation();
              if (open) groupOpen.delete(key); else groupOpen.add(key);
              renderTaskTree();
            }
          }, [
            el('span', { text: open ? '▾' : '▸', style: { fontSize: '10px', color: '#999', width: '10px', textAlign: 'center' } }),
            el('span', { text: title })
          ]);
          const body = el('div', {
            style: { display: open ? 'block' : 'none', marginLeft: '8px', paddingLeft: '4px', borderLeft: '1px dashed rgba(0,0,0,0.12)' }
          }, rows);
          return el('div', { style: { marginLeft: '12px' } }, [head, body]);
        };

        // ---- 行构造：卡片（depth 控制大纲里的层级缩进）----
        const cardRow = (card, depth = 0) => {
          const cardChecked = selectedPointIds.has(card.id);
          const cardPlainText = card.content ? card.content.replace(/<[^>]+>/g, '').trim().substring(0, 15) : '无内容';
          return el('div', {
            style: { display: 'flex', alignItems: 'center', gap: '5px', padding: '1px 0', paddingLeft: `${depth * 8}px` }
          }, [
            el('input', {
              type: 'checkbox',
              checked: cardChecked,
              style: { margin: 0, cursor: 'pointer' },
              onChange: (e) => {
                e.stopPropagation();
                if (e.target.checked) selectedPointIds.add(card.id);
                else selectedPointIds.delete(card.id);
              }
            }),
            el('span', {
              text: `💡 ${cardPlainText}`,
              style: { fontSize: '11px', lineHeight: '1.5', color: 'var(--text-2)', flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
            })
          ]);
        };

        // ---- 行构造：PDF ----
        const pdfRow = (pdf) => {
          const pdfChecked = !excludedPdfIds.has(pdf.id);
          return el('div', {
            style: { display: 'flex', alignItems: 'center', gap: '5px', padding: '1px 0' }
          }, [
            el('input', {
              type: 'checkbox',
              checked: pdfChecked,
              style: { margin: 0, cursor: 'pointer' },
              onChange: (e) => {
                e.stopPropagation();
                if (e.target.checked) excludedPdfIds.delete(pdf.id);
                else excludedPdfIds.add(pdf.id);
              }
            }),
            el('span', {
              text: `📕 ${(pdf.name || '未命名')}.pdf`.replace(/\.pdf\.pdf$/i, '.pdf'),
              style: { fontSize: '11px', lineHeight: '1.5', color: pdfChecked ? 'var(--text-2)' : '#bbb', flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textDecoration: pdfChecked ? 'none' : 'line-through' }
            }),
            el('span', { text: pdf.pages ? `${pdf.pages} 页` : '', style: { fontSize: '10px', color: '#aaa', flexShrink: 0 } })
          ]);
        };

        // ---- 大纲组：大纲 → 它包含的卡片 → 子大纲（跟文件夹页一致）----
        // kg_custom_outlines 结构：{ id, text, parentId, taskId, links:[{cardIds:[...]}] }
        const cardById = new Map(childCards.map(c => [c.id, c]));
        const nodeOutlineIds = new Set(nodeOutlines.map(o => o.id));
        const cardsOfOutline = (o) => {
          const out = [];
          (o.links || []).forEach(l => (l.cardIds || []).forEach(id => {
            const c = cardById.get(id);
            if (c && !out.includes(c)) out.push(c);
          }));
          return out;
        };

        const outlineRows = [];
        const inOutlineCardIds = new Set();
        const pushOutline = (o, depth) => {
          const own = cardsOfOutline(o);
          outlineRows.push(el('div', {
            style: { display: 'flex', alignItems: 'center', gap: '5px', padding: '1px 0', paddingLeft: `${depth * 8}px` }
          }, [
            el('span', { text: `${o.text || '未命名大纲'}`, style: { fontSize: '11px', lineHeight: '1.5', fontWeight: '600', color: 'var(--text-2)', flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }),
            el('span', { text: `${own.length} 张`, style: { fontSize: '10px', color: '#aaa', flexShrink: 0 } })
          ]));
          own.forEach(c => { inOutlineCardIds.add(c.id); outlineRows.push(cardRow(c, depth + 1)); });
          nodeOutlines.filter(x => x.parentId === o.id).forEach(x => pushOutline(x, depth + 1));
        };
        nodeOutlines.filter(o => !o.parentId || !nodeOutlineIds.has(o.parentId))
          .forEach(o => pushOutline(o, 0));

        // 没进任何大纲的卡片单独一组
        const freeCards = childCards.filter(c => !inOutlineCardIds.has(c.id));

        const outlineGroup = nodeOutlines.length > 0
          ? makeGroup('outline', `大纲（${nodeOutlines.length}）`, outlineRows)
          : null;
        const cardGroup = makeGroup('card', `${nodeOutlines.length > 0 ? '💡 游离卡片' : '💡 卡片'}（${freeCards.length}）`, freeCards.map(c => cardRow(c)));
        const pdfGroup = makeGroup('pdf', `📕 PDF（${nodePdfs.length}）`, nodePdfs.map(pdfRow));

        [outlineGroup, cardGroup, pdfGroup].forEach(g => { if (g) wrap.appendChild(g); });
      }

      return wrap;
    };

    // 渲染根文件夹
    const roots = allTasks.filter(t => !t.parentId || !allTasks.some(x => x.id === t.parentId));
    roots.forEach(root => taskListEl.appendChild(renderNode(root, 0)));

    // 渲染无归属 / 幽灵 taskId 的卡片
    const taskIdSet = new Set(allTasks.map(t => t.id));
    const orphanCards = allPoints.filter(p => !p.deletedAt && (!p.taskId || !taskIdSet.has(p.taskId)));
    if (orphanCards.length > 0) {
      const orphanWrap = el('div', { style: { marginTop: '8px', borderTop: '1px dashed rgba(0,0,0,0.1)', paddingTop: '6px' } });

      const miniBtn = (txt, fn, style) => el('button', {
        class: 'btn btn-sm btn-ghost', text: txt,
        style: Object.assign({ padding: '3px 9px', height: '24px', fontSize: '11px', flexShrink: '0', whiteSpace: 'nowrap' }, style || {}), onClick: fn
      });

      // 标题行：标题靠左，操作按钮靠右，同一行显示
      orphanWrap.appendChild(el('div', {
        style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '4px 0' }
      }, [
        el('span', { text: `⚠️ 无归属卡片 (${orphanCards.length} 张)`, style: { fontSize: '12px', fontWeight: '600', color: 'var(--danger)', whiteSpace: 'nowrap', marginRight: 'auto' } }),
        miniBtn('💾 一键备份', () => quickBackup(), { color: 'var(--primary)' }),
        miniBtn('🗑 一键清理', async () => {
          const ok = await confirmBox({
            title: '清理无归属卡片',
            message: `这些卡片归属的文件夹已被删除，界面看不到、也无法使用。将永久删除全部 ${orphanCards.length} 张孤儿卡片（连同其大纲引用与孤儿图片），无法恢复。确定继续吗？`,
            danger: true, confirmText: '确认清理'
          });
          if (!ok) return;
          try {
            const n = store.purgeOrphanPoints();
            toastSuccess(`已清理 ${n} 张无归属卡片`);
            renderTaskTree();
          } catch (e) { toastError('清理失败：' + e.message); }
        }, { color: 'var(--danger)' })
      ]));
      orphanWrap.appendChild(el('div', { style: { fontSize: '10px', color: 'var(--text-3)', padding: '0 0 6px 0', lineHeight: '1.5' }, text: '原属文件夹已删除，看不到也用不到，却占用空间。清理不可恢复，建议先点「一键备份」。' }));
      const fmtDate = (v) => { try { return v ? new Date(v).toLocaleString() : '未知'; } catch (e) { return '未知'; } };
      const fmtSource = (c) => {
        if (c.contentFormat === 'html' && /<(table|td|th)/i.test(c.content || '')) return 'Excel/表格导入';
        if (c.contentFormat === 'html') return '富文本/Word 导入';
        return '手动录入/纯文本';
      };
      orphanCards.forEach(card => {
        const cardPlainText = card.content ? card.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';
        const srcText = `${fmtSource(card)} · 创建 ${fmtDate(card.createdAt)} · 原ID ${card.taskId || '无'}`;
        const cb = el('input', {
          type: 'checkbox',
          checked: selectedPointIds.has(card.id),
          style: { margin: 0, cursor: 'pointer', flexShrink: '0' },
          onChange: (e) => {
            if (e.target.checked) selectedPointIds.add(card.id);
            else selectedPointIds.delete(card.id);
          }
        });
        const jumper = el('span', {
          text: '✏️编辑',
          style: { marginLeft: 'auto', color: 'var(--primary)', cursor: 'pointer', fontSize: '11px', flexShrink: '0' },
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); location.hash = '#/edit-point/' + card.id; }
        });
        orphanWrap.appendChild(el('div', { style: { padding: '5px 0 5px 2px', borderBottom: '1px solid rgba(0,0,0,.05)' } }, [
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            cb,
            el('span', { text: `💡 ${cardPlainText}`, style: { color: 'var(--text-2)', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
            jumper
          ]),
          el('div', { style: { fontSize: '10px', color: 'var(--text-3)', paddingLeft: '20px', marginTop: '2px', wordBreak: 'break-all' }, text: srcText })
        ]));
      });
      taskListEl.appendChild(orphanWrap);
    }


  };

  // 初次渲染
  renderTaskTree();

  const moduleCheckboxes = {};
  function updateModuleStatus() {
    const isZip = currentFormat === 'zip';
    const isDoc = ['pdf', 'html', 'docx'].includes(currentFormat);

    imgCheckboxWrap.style.display = isDoc ? 'flex' : 'none';
    imgVersionWrap.style.display = (isZip && selectedModules.has('images')) ? 'block' : 'none';

    MODULES.forEach(m => {
      const cb = moduleCheckboxes[m.key];
      if (!cb) return;
      if (!isZip && ((m.key === 'kg_quiz' && currentFormat !== 'json') || m.key === 'images' || m.key === 'pdfs' || m.key === 'kg_settings' || m.key === 'kg_inbox' || m.key === 'kg_folder_pdfs' || m.key === 'kg_custom_outlines')) {
        cb.disabled = true;
        cb.checked = false;
        selectedModules.delete(m.key);
        cb.parentElement.style.opacity = '0.5';
      } else {
        cb.disabled = false;
        cb.checked = selectedModules.has(m.key);
        cb.parentElement.style.opacity = '1';
      }
    });
    checkStorageSize();

    //动态更新导出提示文字
    if (currentFormat === 'zip') {
      const hasImg = selectedModules.has('images');
      const hasPdf = selectedModules.has('pdfs');
      let fileTypes = [];
      if (hasImg) fileTypes.push('🖼️图片');
      if (hasPdf) fileTypes.push('📁PDF');

      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>ZIP 完整包</b>包含：<br>` +
        `• <b>数据</b>：任务、知识点及复习进度<br>` +
        (fileTypes.length > 0 ? `• <b>附件</b>：${fileTypes.join('、')}<br>` : '') +
        `• <b>打印版</b>：一份精美的 HTML 复习书`;
    } else if (currentFormat === 'json') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>JSON 数据</b> 仅包含纯文本结构与复习进度，<b>不包含图片和 PDF</b>。适用于轻量备份。`;
    } else if (currentFormat === 'markdown') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>Markdown</b> 将按文件夹生成带文字的 .md 文件，<b>不包含图片和 PDF</b>。适合导入 Obsidian 等软件。`;
    } else if (currentFormat === 'txt') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>纯文本 TXT</b> 仅包含文字内容，没有任何格式和图片。`;
    } else if (currentFormat === 'html') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>网页 HTML</b> 将生成单文件网页，<b>包含所有嵌入的图片</b>。可直接在浏览器阅读或打印为 PDF。`;
    } else if (currentFormat === 'docx') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>Word 文档</b> 将生成可编辑的 .docx 文件，<b>包含所有文字和图片</b>。适合在电脑上二次编辑。`;
    } else if (currentFormat === 'pdf') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>打印 PDF</b> 将唤起系统打印窗口。保存后即为带图 PDF，图片独占一页，中文完全清晰。`;
    } else {
      exportTip.style.display = 'none';
    }
  }

  // 2. 全选/反选阻止事件冒泡
  const toggleAllModules = (e) => {
    e.preventDefault();
    e.stopPropagation(); // 阻止 details 折叠
    const allChecked = MODULES.every(m => selectedModules.has(m.key) || moduleCheckboxes[m.key]?.disabled);
    MODULES.forEach(m => {
      if (moduleCheckboxes[m.key] && !moduleCheckboxes[m.key].disabled) {
        if (allChecked) selectedModules.delete(m.key);
        else selectedModules.add(m.key);
        moduleCheckboxes[m.key].checked = !allChecked;
      }
    });
  };

  const toggleAllScope = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const allChecked = tasks.every(t => selectedTaskIds.has(t.id));
    tasks.forEach(t => {
      if (allChecked) {
        selectedTaskIds.delete(t.id);
      } else {
        selectedTaskIds.add(t.id);
      }
    });
    renderTaskTree(); // 强制刷新 DOM
  };

  const mask = el('div', {
    class: 'confirm-mask',
    style: { zIndex: 9999 },
    onClick: (e) => {
      if (e.target === mask) mask.remove();
    }
  }, [
    el('div', {
      class: 'confirm-box confirm-box--compact',
      style: { maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
      onPointerdown: (e) => e.stopPropagation()
    }, [
      el('h3', { text: '📦 导出数据', style: { margin: '0 0 12px 0', flexShrink: '0', paddingLeft: '8px' } }),

      // 提示语
      el('div', {
        style: { margin: '0 10px 8px', padding: '8px', background: 'rgba(255, 209, 102, 0.15)', border: '1px solid rgba(255, 209, 102, 0.5)', borderRadius: '6px', fontSize: '12px', color: '#B47D00', lineHeight: '1.4' }
      }, [
        el('strong', { text: '💡 提示：' }),
        el('span', { text: '如果需要更好适配该网页排版等，请务必选择「ZIP 完整包」，并勾选「图片」与「PDF」。' }),
        el('br'),
        el('span', { text: '其他格式（如 JSON/TXT）仅包含文字，导入后将无法还原图片和 PDF。' })
      ]),

      // 导出样式设置面板（全新升级版）
      (() => {
        // 恢复上次设置（记忆）
        const mem = JSON.parse(localStorage.getItem('kg_export_style_memory') || '{}');
        let exportTheme = mem.theme || 'macaron';
        let exportDensity = mem.density || 'normal';
        let exportSize = mem.size || 'medium';
        let exportColor = mem.color || '#5FA8C7';

        let isExpanded = false; // 默认收起

        const panelBody = el('div', { style: { display: 'none', marginTop: '10px' } });
        const arrowIcon = el('span', { text: '▸', style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px', transition: 'transform 0.2s' } });

        const stylePanel = el('div', { style: { margin: '0 10px 8px', padding: '8px 10px', background: 'rgba(0,0,0,0.02)', borderRadius: '6px', border: '1px solid rgba(0,0,0,0.05)' } }, [

          // 头部：标题 + 展开按钮
          el('div', {
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' },
            onClick: () => {
              isExpanded = !isExpanded;
              panelBody.style.display = isExpanded ? 'block' : 'none';
              arrowIcon.style.transform = isExpanded ? 'rotate(90deg)' : 'rotate(0deg)';
            }
          }, [
            el('div', { style: { fontWeight: '600', fontSize: '13px', display: 'flex', alignItems: 'center' } }, [
              arrowIcon,
              el('span', { text: '🎨 导出样式设置' })
            ])
          ]),

          panelBody
        ]);

        // 将内容放入 Body，减小间距
        panelBody.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [

          // 1. 颜色选择
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '主题色:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            ...(() => {
              const preset = ['#5FA8C7', '#EF476F', '#06D6A0', '#FFD166', '#8338EC'];
              const macaronNew = ['#FF9F1C', '#9D4EDD', '#F15BB5']; // 3个马卡龙色
              const customs = getCustomColors();
              return [...preset, ...macaronNew, ...customs].map(c =>
                el('div', {
                  style: { width: '16px', height: '16px', borderRadius: '50%', background: c, cursor: 'pointer', border: exportColor === c ? '2px solid #000' : '1px solid transparent', transition: 'all 0.1s', boxSizing: 'border-box' },
                  onClick: (e) => {
                    exportColor = c;
                    const parent = e.target.parentElement;
                    parent.querySelectorAll('div').forEach(div => div.style.border = '1px solid transparent');
                    e.target.style.border = '2px solid #000';
                    syncState();
                  }
                })
              );
            })(),
            // 管理收藏按钮
            el('div', {
              style: { width: '16px', height: '16px', borderRadius: '50%', background: '#f0f0f0', border: '1px dashed #999', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '10px', color: '#666' },
              title: '管理自定义颜色',
              text: '+',
              onClick: (e) => {
                e.stopPropagation();
                showCustomColorManager(getCustomColors(), (newColors) => {
                  localStorage.setItem('kg_export_custom_colors', JSON.stringify(newColors));

                  // 直接关闭当前弹窗，重新打开以刷新颜色列表
                  mask.remove();
                  openExportModal(defaultTaskId, defaultChapterId);
                });
              }
            })
          ]),

          // 2. 样式选择
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '样式:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none' },
              onChange: (e) => { exportTheme = e.target.value; syncState(); }
            }, [
              el('option', { value: 'macaron', text: '🍬 马卡龙卡片', selected: exportTheme === 'macaron' }),
              el('option', { value: 'classic', text: '📄 经典白纸', selected: exportTheme === 'classic' }),
              el('option', { value: 'dark', text: '🌙 极客暗黑', selected: exportTheme === 'dark' }),
              el('option', { value: 'cream', text: '☕ 护眼牛皮纸', selected: exportTheme === 'cream' }),
              el('option', { value: 'grid', text: '📐 方格手账风', selected: exportTheme === 'grid' }),
              el('option', { value: 'minimal', text: '🍃 极简绿意', selected: exportTheme === 'minimal' })
            ])
          ]),

          // 3. 紧凑度 (文字塞满版)
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '紧凑度:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', textOverflow: 'ellipsis' },
              onChange: (e) => { exportDensity = e.target.value; if (e.target.nextElementSibling) e.target.nextElementSibling.value = ''; syncState(); }
            }, [
              el('option', { value: 'compact', text: '📦 紧凑排版 8px (留白极少，极省纸)', selected: exportDensity === 'compact' }),
              el('option', { value: 'normal', text: '📏 适中排版 12px (默认，视觉舒适)', selected: exportDensity === 'normal' }),
              el('option', { value: 'loose', text: '🍃 宽松排版 20px (留白多，方便做笔记)', selected: exportDensity === 'loose' }),
              el('option', { value: 'custom', text: '⚙️ 自定义(输入)', selected: exportDensity === 'custom' })
            ]),
            el('input', {
              type: 'number', placeholder: 'px', min: '0', max: '100',
              value: typeof exportDensity === 'number' ? exportDensity : '',
              style: { width: '45px', padding: '2px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', textAlign: 'center' },
              onChange: (e) => { const val = parseInt(e.target.value); if (!isNaN(val)) { exportDensity = val; syncState(); } else { e.target.value = ''; } }
            })
          ]),

          // 4. 字体大小 (文字塞满版)
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '字体大小:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', textOverflow: 'ellipsis' },
              onChange: (e) => { exportSize = e.target.value; if (e.target.nextElementSibling) e.target.nextElementSibling.value = ''; syncState(); }
            }, [
              el('option', { value: 'small', text: '小号 12px (适合平板，一页多看)', selected: exportSize === 'small' }),
              el('option', { value: 'medium', text: '中号 14px (默认，标准阅读大小)', selected: exportSize === 'medium' }),
              el('option', { value: 'large', text: '大号 16px (适合打印，护眼)', selected: exportSize === 'large' }),
              el('option', { value: 'custom', text: '⚙️ 自定义(输入)', selected: exportSize === 'custom' })
            ]),
            el('input', {
              type: 'number', placeholder: 'px', min: '10', max: '50',
              value: typeof exportSize === 'number' ? exportSize : '',
              style: { width: '45px', padding: '2px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', textAlign: 'center' },
              onChange: (e) => { const val = parseInt(e.target.value); if (!isNaN(val)) { exportSize = val; syncState(); } else { e.target.value = ''; } }
            })
          ]),

          // 5. 实时预览与编辑
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' } }, [
            el('span', { text: '效果预览:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('button', {
              class: 'btn btn-ghost',
              style: { height: '24px', padding: '0 10px', fontSize: '12px', border: '1px solid #ccc', minHeight: '0', color: 'var(--primary-dark)', background: 'rgba(142,202,230,0.1)' },
              text: '👁️ 预览并编辑效果',
              onClick: () => {
                // 临时关闭导出弹窗，防止层级遮挡
                mask.style.display = 'none';
                showHtmlPreviewModal(exportStylesState);
              }
            })
          ])
        ]));

        // 状态同步与记忆引擎
        const syncState = () => {
          exportStylesState.theme = exportTheme;
          exportStylesState.density = exportDensity;
          exportStylesState.size = exportSize;
          exportStylesState.color = exportColor;
          // 写入本地记忆
          localStorage.setItem('kg_export_style_memory', JSON.stringify(exportStylesState));
        };

        // 首次初始化执行一次同步
        syncState();

        return stylePanel;
      })(),

      //只有一个滚动容器
      el('div', {
        style: { flex: '1', overflowY: 'auto', padding: '4px 10px 10px 8px', display: 'flex', flexDirection: 'column', gap: '8px' }
      }, [

        // 1. 格式
        el('div', { class: 'section', style: { border: '1px solid rgba(0,0,0,.1)', boxShadow: 'none', flexShrink: '0' } }, [
          el('div', { class: 'section-body', style: { padding: '10px' } }, [
            exportTip, //动态提示框插在这里
            el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px' }, text: '1. 导出格式' }),
            el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' } },
              [
                ['zip', '📦 ZIP 完整包'], ['json', '📄 JSON 数据'], ['markdown', '📝 Markdown'],
                ['txt', '📑 纯文本 TXT'], ['html', '🌐 网页 HTML'], ['pdf', '🖨️ 打印 PDF'],
                ['docx', '📝 Word 文档（doc）']
              ].map(([fmt, label]) => el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '12px', color: 'var(--text-1)' } }, [
                el('input', {
                  type: 'radio', name: 'exportFmt', value: fmt, checked: currentFormat === fmt,
                  style: { margin: 0, width: '14px', height: '14px' }, // 缩小单选框
                  onChange: (e) => {
                    if (e.target.checked) {
                      currentFormat = fmt;
                      updateModuleStatus();
                    }
                  }
                }),
                el('span', { text: label })
              ]))
            )
          ])
        ]),

        // 2. 数据模块（标题可点击折叠/展开模块列表）
        (() => {
          const listWrap = el('div', { style: { display: dataModulesExpanded ? 'grid' : 'none', gridTemplateColumns: '1fr 1fr', gap: '4px' } },
            MODULES.map(m => {
              const cb = el('input', {
                type: 'checkbox', checked: selectedModules.has(m.key), onChange: (e) => {
                  if (e.target.checked) selectedModules.add(m.key); else selectedModules.delete(m.key);
                  updateModuleStatus();
                }
              });
              moduleCheckboxes[m.key] = cb;
              return el('label', {
                style: {
                  display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '11.5px', lineHeight: '1.25',
                  border: '1px solid rgba(0,0,0,0.08)', borderRadius: '6px',
                  background: 'var(--card)', padding: '4px 6px'
                }
              }, [cb, el('span', { text: m.label, style: { whiteSpace: 'normal' } })]);
            })
          );

          const arrow = el('span', {
            style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px', transition: 'transform 0.2s', display: 'inline-block' },
            text: dataModulesExpanded ? '▾' : '▸'
          });

          const toggleData = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            dataModulesExpanded = !dataModulesExpanded;
            listWrap.style.display = dataModulesExpanded ? 'grid' : 'none';
            arrow.textContent = dataModulesExpanded ? '▾' : '▸';
          };

          return el('div', { style: { border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px', padding: '8px' } }, [
            el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px', display: 'flex', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' }, onClick: toggleData }, [
              el('div', { style: { display: 'flex', alignItems: 'center' } }, [
                arrow,
                el('span', { text: '2. 数据模块' })
              ]),
              el('button', {
                type: 'button', class: 'btn btn-sm btn-ghost', text: '全选/反选', style: { padding: '2px 8px', minHeight: '22px', fontSize: '11px' },
                onClick: (e) => {
                  e.preventDefault(); e.stopPropagation();
                  const allChecked = MODULES.every(m => selectedModules.has(m.key) || moduleCheckboxes[m.key]?.disabled);
                  MODULES.forEach(m => {
                    if (moduleCheckboxes[m.key] && !moduleCheckboxes[m.key].disabled) {
                      if (allChecked) selectedModules.delete(m.key);
                      else selectedModules.add(m.key);
                      moduleCheckboxes[m.key].checked = !allChecked;
                    }
                  });
                  updateModuleStatus();
                }
              })
            ]),
            listWrap,
            el('div', {
              style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '6px', lineHeight: '1.4' },
              text: '💡 PDF 本体跟着「📕 文件夹里的 PDF」「🖼️ 图片」一起打包；只有勾上它们，恢复后 PDF 才能点开。'
            })
          ]);
        })(),
        // 3. 范围与过滤
        el('div', { style: { border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px', padding: '8px' } }, [
          // 标题与「错题本」勾选同一行
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '5px' } }, [
            el('div', { style: { fontWeight: '600', fontSize: '12px', flex: '1' }, text: '3. 范围与过滤' }),
            el('label', {
              style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: '600', color: 'var(--danger)', background: 'rgba(239,71,111,.08)', borderRadius: '5px', padding: '2px 6px', flexShrink: 0 }
            }, [
              el('input', {
                type: 'checkbox', checked: onlyError,
                style: { margin: 0, width: '12px', height: '12px' },
                onChange: (e) => { onlyError = e.target.checked; }
              }),
              el('span', { text: '🔥 仅易错/难记度≥7（错题本）' })
            ])
          ]),

          // 1. 把说明文字提到最前面
          el('div', { style: { fontSize: '11.5px', color: 'var(--text-2)', marginBottom: '5px' }, text: '选择要导出的文件夹（不选 = 全部；勾父级自动含子级）：' }),
          el('div', { style: { fontSize: '10.5px', color: 'var(--text-3)', marginBottom: '5px' }, text: '点组标题的 ▸ 收起/展开；取消勾选就不导出。' }),

          // 2. 紧跟任务列表容器
          taskListEl,

          // 下面的内容依次排开
          imgCheckboxWrap,
          imgVersionWrap
        ])

      ]),

      el('div', { class: 'confirm-actions', style: { marginTop: '16px', flexShrink: '0' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-primary', text: '开始导出',
          onClick: () => {
            // 直接从界面上抓取选中的 radio
            const checkedRadio = document.querySelector('input[name="exportFmt"]:checked');
            if (checkedRadio) {
              currentFormat = checkedRadio.value;
            }

            if (currentFormat === 'zip' && selectedModules.size === 0) { toastError('至少选择一个模块'); return; }
            mask.remove();
            // 直接读取 mask 上挂载的样式参数
            doExport(
              currentFormat,
              Array.from(selectedModules),
              Array.from(selectedTaskIds),
              Array.from(selectedChapterIds),
              onlyError,
              includeImagesInDoc,
              imageExportVersion,
              Array.from(selectedPointIds),
              exportStylesState, // 传入我们在弹窗顶部定义好的新变量
              Array.from(excludedPdfIds) // 范围树里被取消勾选的 PDF
            );
          }
        })
      ])
    ])
  ]);
  document.body.appendChild(mask);
  updateModuleStatus();

  // 打开时把主滚动区复位到顶部：上次滚动到底部会把「1. 导出格式 / 2. 数据模块」顶出视野，
  // 让人误以为没有 PDF 勾选项
  try {
    const scroller = Array.from(mask.querySelectorAll('div')).find(d => {
      const cs = getComputedStyle(d);
      return cs.overflowY === 'auto' && d.scrollHeight > d.clientHeight + 4;
    });
    if (scroller) scroller.scrollTop = 0;
  } catch (e) { }
}

// ================= 实时预览与编辑弹窗（多排版 + 完美兼容 Word 复制粘贴） =================
function showHtmlPreviewModal(currentStyles, realSampleData = null, onSaved = null) {
  const themeColor = currentStyles.color || '#5FA8C7';

  let densityPadding = '12px';
  if (currentStyles.density === 'compact') densityPadding = '8px';
  else if (currentStyles.density === 'loose') densityPadding = '20px';
  else if (typeof currentStyles.density === 'number') densityPadding = `${currentStyles.density}px`;

  let fontSize = '14px';
  if (currentStyles.size === 'small') fontSize = '12px';
  else if (currentStyles.size === 'large') fontSize = '16px';
  else if (typeof currentStyles.size === 'number') fontSize = `${currentStyles.size}px`;

  let bgBody = '#ffffff', textColor = '#2B2D42', cardBg = '#fafafa', borderColor = '#eee', fontFamily = "'PingFang SC', sans-serif", extraStyles = '';
  const isDark = currentStyles.theme === 'dark';

  if (isDark) { bgBody = '#1a1a1a'; textColor = '#e0e0e0'; cardBg = '#2d2d2d'; borderColor = '#444'; }
  else if (currentStyles.theme === 'cream') { bgBody = '#fcf8f2'; textColor = '#4a3f35'; cardBg = '#f5eee6'; borderColor = '#e8dbd0'; fontFamily = "'Georgia', 'KaiTi', serif"; }
  else if (currentStyles.theme === 'grid') { bgBody = '#ffffff'; textColor = '#333333'; cardBg = '#ffffff'; borderColor = '#d0d0d0'; fontFamily = "'Courier New', monospace"; extraStyles = `body { background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px; }`; }
  else if (currentStyles.theme === 'minimal') { bgBody = '#f7fdf9'; textColor = '#2c4c3b'; cardBg = '#edf7f1'; borderColor = '#cce3d5'; }

  // 1. 真实数据渲染（如果你传了数据，就渲染真实卡片，否则渲染假数据）
  let sampleTitle = "资料复习_排版预览";
  let sampleFolder = "📚 行测 - 资料分析";
  let samplePoints = "";

  if (realSampleData && realSampleData.length > 0) {
    sampleTitle = realSampleData[0].title || sampleTitle;
    sampleFolder = realSampleData[0].folderName || sampleFolder;
    samplePoints = realSampleData.map(p => `
      <div class="point-item">
        <div class="point-title">${p.content || '无内容'}</div>
        <div class="point-explain">${p.explanation || ''}</div>
      </div>
    `).join('');
  } else {
    samplePoints = `
      <div class="point-item">
        <div class="point-title">1. 基期量的计算公式是什么？ <span class="tag">*重点</span> <span class="tag">公式</span></div>
        <div class="point-explain">基期量 = 现期量 / (1 + 增长率)。<br>当增长率较小时，可以使用化除为乘进行估算。</div>
      </div>
      <div class="point-item">
        <div class="point-title">2. 什么是比重差？</div>
        <div class="point-explain">比重差 = 现期比重 - 基期比重 = (A/B) * ((a-b)/(1+a))。<br>判断比重升降：只需比较 a 和 b 的大小即可。</div>
      </div>
    `;
  }

  let sampleHtml = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><style>
      body { font-family: ${fontFamily}; line-height: 1.6; color: ${textColor}; background: ${bgBody}; padding: 24px; margin: 0; outline: none; }
      h1 { color: ${themeColor}; font-size: 26px; font-weight: bold; margin-bottom: 14px; border-bottom: 2px solid ${borderColor}; padding-bottom: 8px; }
      h2 { color: ${textColor}; font-size: 20px; font-weight: bold; margin-top: 18px; margin-bottom: 8px; }
      .point-item { margin-bottom: 16px; padding: 10px 8px; border-bottom: 1px dashed ${borderColor}; }
      .point-title { font-size: ${fontSize}; font-weight: 600; margin-bottom: 6px; line-height: 1.5; }
      .point-explain { font-size: ${fontSize}; color: ${isDark ? '#bbb' : '#555'}; line-height: 1.6; }
      .tag { display:inline-block; padding: 0 6px; margin-right:6px; border-radius:4px; background:${themeColor}15; color:${themeColor}; font-size: 12px; font-weight: normal; }
      /* 一键紧凑排版 */
      body.wb-compact h1 { margin-bottom: 5px !important; padding-bottom: 4px !important; }
      body.wb-compact h2 { margin-top: 7px !important; margin-bottom: 4px !important; }
      body.wb-compact .point-item { margin-bottom: 5px !important; padding: 4px 6px !important; }
      body.wb-compact .point-title { margin-bottom: 3px !important; }
      ${extraStyles}
      ${GRAPH_EXPORT_CSS}
    </style></head><body contenteditable="true">
      <h1>${sampleTitle}</h1>
      <h2>${sampleFolder}</h2>
      ${samplePoints}
    </body></html>
  `;

  const iframe = el('iframe', {
    style: { width: '100%', height: '100%', border: 'none', background: bgBody }
  });

  //  1. 动态背景状态管理
  let currentBg = { type: 'preset', value: currentStyles.theme }; // type: preset | color | image
  const getBgStyle = () => {
    if (currentBg.type === 'preset') {
      if (currentBg.value === 'dark') return `background: #1a1a1a; color: #e0e0e0;`;
      if (currentBg.value === 'cream') return `background: #fcf8f2; color: #4a3f35; font-family: 'Georgia', 'KaiTi', serif;`;
      if (currentBg.value === 'grid') return `background: #ffffff; background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px;`;
      if (currentBg.value === 'minimal') return `background: #f7fdf9; color: #2c4c3b;`;
      return `background: #ffffff; color: #2B2D42;`; // classic / macaron
    }
    if (currentBg.type === 'color') return `background: ${currentBg.value};`;
    if (currentBg.type === 'image') return `background: url(${currentBg.value}) center/cover no-repeat fixed; background-color: #fff;`;
    return '';
  };

  const updateIframeBg = () => {
    const doc = iframe.contentWindow.document;
    doc.body.style.cssText = `padding: 30px; margin: 0; outline: none; font-family: 'PingFang SC', sans-serif; ${getBgStyle()}`;
  };

  // 读取本地自定义样式
  const getCustomBgs = () => JSON.parse(localStorage.getItem('kg_custom_bg_styles') || '[]');
  const saveCustomBgs = (list) => localStorage.setItem('kg_custom_bg_styles', JSON.stringify(list));

  //  2. 背景管理面板（带右侧实时缩略图 + 确认应用）
  const showBgManager = () => {
    const maskBg = el('div', { class: 'confirm-mask', style: { zIndex: 100000 }, onClick: (e) => { if (e.target === maskBg) maskBg.remove(); } });

    let tempBg = { ...currentBg };
    let isFavExpanded = false; // 收藏列表默认收起
    let isManageMode = false;  // 收藏管理模式
    const selectedFavs = new Set();

    // --- 1. 缩略图生成逻辑 ---
    const updatePreviewThumb = (bgData) => {
      let bgStyle = 'background: #ffffff;';
      let textCol = '#2B2D42';
      let fFamily = "'PingFang SC', sans-serif";

      if (bgData.type === 'preset') {
        if (bgData.value === 'dark') { bgStyle = 'background: #1a1a1a;'; textCol = '#e0e0e0'; }
        else if (bgData.value === 'cream') { bgStyle = 'background: #fcf8f2;'; textCol = '#4a3f35'; fFamily = "'Georgia', 'KaiTi', serif"; }
        else if (bgData.value === 'grid') { bgStyle = 'background: #ffffff; background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 10px 10px;'; }
        else if (bgData.value === 'minimal') { bgStyle = 'background: #f7fdf9;'; textCol = '#2c4c3b'; }
      } else if (bgData.type === 'color') {
        bgStyle = `background: ${bgData.value};`;
      } else if (bgData.type === 'image') {
        bgStyle = `background: url(${bgData.value}) center/cover;`;
      }

      return el('div', {
        style: {
          width: '80px', height: '113px', // A4 比例缩小
          ...cssObjFromStr(bgStyle),
          border: '1px solid #ddd', borderRadius: '4px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
          padding: '8px', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', gap: '4px',
          transition: 'all 0.2s'
        }
      }, [
        el('div', { style: { fontSize: '9px', fontWeight: 'bold', color: themeColor } }, ['资料复习']),
        el('div', { style: { fontSize: '7px', fontWeight: 'bold', color: textCol, fontFamily: fFamily } }, ['1. 基期量公式']),
        el('div', { style: { fontSize: '5px', color: textCol, fontFamily: fFamily, opacity: 0.7 } }, ['基期量 = 现期量 / (1+r)']),
        el('div', { style: { width: '100%', height: '1px', background: '#eee', margin: '2px 0' } }),
        el('div', { style: { fontSize: '7px', fontWeight: 'bold', color: textCol, fontFamily: fFamily } }, ['2. 比重差']),
      ]);
    };

    const cssObjFromStr = (str) => {
      const obj = {};
      str.split(';').forEach(item => {
        if (!item.trim()) return;
        const [k, v] = item.split(':');
        const key = k.trim().replace(/-([a-z])/g, (g) => g[1].toUpperCase());
        obj[key] = v.trim();
      });
      return obj;
    };

    const thumbContainer = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 } }, [
      updatePreviewThumb(tempBg)
    ]);

    const hoverThumb = (bgData) => {
      thumbContainer.innerHTML = '';
      thumbContainer.appendChild(updatePreviewThumb(bgData));
    };

    // 渲染收藏列表的逻辑
    const renderFavList = () => {
      const favContainer = document.getElementById('bg-fav-container');
      if (!favContainer) return;
      favContainer.innerHTML = '';

      const list = getCustomBgs();

      if (isManageMode) {
        favContainer.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '6px', color: 'var(--text-2)' } }, [
          el('span', {
            text: `已选 ${selectedFavs.size} 个`, style: { cursor: 'pointer' }, onClick: () => {
              list.forEach(c => selectedFavs.add(c.id)); renderFavList();
            }
          }),
          el('span', {
            text: '删除选中', style: { color: 'var(--danger)', cursor: 'pointer', fontWeight: 'bold' }, onClick: () => {
              if (selectedFavs.size === 0) return;
              saveCustomBgs(list.filter(c => !selectedFavs.has(c.id)));
              selectedFavs.clear(); isManageMode = false; renderFavList(); toastSuccess('已删除');
            }
          })
        ]));
      }

      const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } });
      if (list.length === 0 && !isManageMode) {
        grid.appendChild(el('span', { text: '暂无收藏', style: { fontSize: '11px', color: '#999', lineHeight: '20px' } }));
      }

      list.forEach(item => {
        const isImg = item.type === 'image';
        const isSel = selectedFavs.has(item.id);

        grid.appendChild(el('div', {
          style: {
            width: '16px', height: '16px', borderRadius: '3px', cursor: 'pointer',
            border: isSel ? '2px solid var(--primary-dark)' : '1px solid rgba(0,0,0,0.1)',
            background: isImg ? `url(${item.value}) center/cover` : item.value,
            position: 'relative', boxSizing: 'border-box'
          },
          onMouseEnter: () => { if (!isManageMode) hoverThumb({ type: item.type, value: item.value }); },
          onMouseLeave: () => { if (!isManageMode) hoverThumb(tempBg); },
          onClick: () => {
            if (isManageMode) {
              if (isSel) selectedFavs.delete(item.id); else selectedFavs.add(item.id);
              renderFavList();
            } else {
              tempBg = { type: item.type, value: item.value };
              hoverThumb(tempBg);
            }
          },
          onDblClick: () => {
            if (!isManageMode && confirm('删除该收藏吗？')) {
              saveCustomBgs(list.filter(c => c.id !== item.id));
              renderFavList();
            }
          }
        }, [
          isSel ? el('span', { text: '✓', style: { position: 'absolute', top: '-4px', right: '-4px', background: 'var(--primary-dark)', color: '#fff', fontSize: '8px', borderRadius: '50%', width: '10px', height: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' } }) : null
        ]));
      });
      favContainer.appendChild(grid);
    };

    // --- 2. 左侧操作面板 UI ---
    const leftPanel = el('div', { style: { flex: '1', minWidth: '0', display: 'flex', flexDirection: 'column' } }, [

      // 预设样式三列
      el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '4px', marginBottom: '8px' } }, [
        ['macaron', '🍬 马卡龙'], ['classic', '📄 经典白纸'], ['dark', '🌙 极客暗黑'],
        ['cream', '☕ 护眼牛皮'], ['grid', '📐 方格手账'], ['minimal', '🍃 极简绿意']
      ].map(([val, label]) => {
        const isActive = tempBg.type === 'preset' && tempBg.value === val;
        const btn = el('button', {
          class: 'btn btn-sm ' + (isActive ? 'btn-primary' : 'btn-ghost'),
          text: label,
          style: { padding: '6px 2px', fontSize: '11px', justifyContent: 'center', whiteSpace: 'nowrap' },
          onMouseEnter: () => hoverThumb({ type: 'preset', value: val }),
          onMouseLeave: () => hoverThumb(tempBg),
          onClick: () => {
            tempBg = { type: 'preset', value: val };
            hoverThumb(tempBg);
            const btns = leftPanel.querySelectorAll('.preset-btn');
            btns.forEach(b => {
              if (b.dataset.val === val) b.className = 'btn btn-sm btn-primary preset-btn';
              else b.className = 'btn btn-sm btn-ghost preset-btn';
            });
          }
        });
        btn.classList.add('preset-btn');
        btn.dataset.val = val;
        return btn;
      })),

      el('div', { style: { borderTop: '1px dashed #ccc', margin: '4px 0 8px 0' } }),

      // 颜色 / 图片
      el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { flex: '1', fontSize: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' },
          onClick: () => {
            const input = document.createElement('input');
            input.type = 'color';
            input.value = tempBg.type === 'color' ? tempBg.value : '#ffffff';
            input.oninput = (e) => {
              tempBg = { type: 'color', value: e.target.value };
              hoverThumb(tempBg);
              const pv = document.getElementById('tmp-color-preview');
              if (pv) pv.style.background = e.target.value;
            };
            input.onchange = (e) => {
              tempBg = { type: 'color', value: e.target.value };
              hoverThumb(tempBg);
              const pv = document.getElementById('tmp-color-preview');
              if (pv) pv.style.background = e.target.value;
            };
            input.click();
          }
        }, [
          el('span', { text: '🎨 选颜色' }),
          el('span', {
            id: 'tmp-color-preview',
            style: {
              width: '14px', height: '14px', borderRadius: '3px',
              background: tempBg.type === 'color' ? tempBg.value : '#fff',
              border: '1px solid #ccc', display: 'inline-block'
            }
          })
        ]),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '🖼️ 传图片', style: { flex: '1', fontSize: '12px' },
          onClick: () => {
            const fileInput = document.createElement('input');
            fileInput.type = 'file'; fileInput.accept = 'image/*,.pdf';
            fileInput.onchange = async (e) => {
              const file = e.target.files[0];
              if (!file) return;
              if (file.type === 'application/pdf') {
                const arrayBuffer = await file.arrayBuffer();
                const pdfjs = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
                const page = await pdfjs.getPage(1);
                const vp = page.getViewport({ scale: 1.5 });
                const canvas = document.createElement('canvas');
                canvas.width = vp.width; canvas.height = vp.height;
                await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
                tempBg = { type: 'image', value: canvas.toDataURL('image/jpeg', 0.8) };
                hoverThumb(tempBg);
              } else {
                const reader = new FileReader();
                reader.onload = (ev) => {
                  tempBg = { type: 'image', value: ev.target.result };
                  hoverThumb(tempBg);
                };
                reader.readAsDataURL(file);
              }
            };
            fileInput.click();
          }
        })
      ]),

      el('div', { style: { borderTop: '1px dashed #ccc', margin: '4px 0 8px 0' } }),

      // 收藏区头部
      el('div', { style: { fontSize: '12px', fontWeight: 'bold', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('div', {
          style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '2px', color: 'var(--text-2)' },
          onClick: () => { isFavExpanded = !isFavExpanded; renderFavList(); document.getElementById('bg-fav-container').style.display = isFavExpanded ? 'block' : 'none'; }
        }, [
          el('span', { id: 'fav-arrow', text: isFavExpanded ? '▾' : '▸' }),
          el('span', { text: '我的收藏' })
        ]),
        el('div', { style: { display: 'flex', gap: '6px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '收藏当前', style: { height: '20px', padding: '0 6px', fontSize: '11px' },
            onClick: () => {
              if (tempBg.type === 'preset') return toastError('预设无需收藏');
              const list = getCustomBgs();
              list.push({ id: Date.now().toString(), ...tempBg });
              saveCustomBgs(list);
              toastSuccess('已收藏');
              isFavExpanded = true;
              renderFavList();
              document.getElementById('bg-fav-container').style.display = 'block';
              document.getElementById('fav-arrow').textContent = '▾';
            }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: isManageMode ? '完成' : '管理', style: { height: '20px', padding: '0 6px', fontSize: '11px' },
            onClick: () => {
              isManageMode = !isManageMode;
              selectedFavs.clear();
              renderFavList();
              if (isManageMode && !isFavExpanded) {
                isFavExpanded = true;
                document.getElementById('bg-fav-container').style.display = 'block';
                document.getElementById('fav-arrow').textContent = '▾';
              }
            }
          })
        ])
      ]),

      // 收藏列表容器
      el('div', { id: 'bg-fav-container', style: { display: 'none', marginTop: '6px', minHeight: '20px' } })
    ]);

    // 首次渲染收藏列表
    setTimeout(renderFavList, 0);

    // --- 3. 右侧预览区 ---
    const rightPanel = el('div', {
      style: { width: '100px', flexShrink: '0', background: 'var(--bg)', borderRadius: '8px', padding: '10px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', border: '1px solid rgba(0,0,0,0.05)' }
    }, [
      el('div', { text: '预览', style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px', alignSelf: 'flex-start', fontWeight: 'bold' } }),

      el('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', marginBottom: '10px' } }, [
        thumbContainer
      ]),

      // 缩小版确认按钮
      el('button', {
        class: 'btn btn-primary',
        text: '✅ 应用',
        style: {
          width: '100%',
          height: '24px',          // 固定高度为 24px
          minHeight: '24px',       //  防止被默认样式撑高
          padding: '0 8px',        //  左右留点边，上下不留
          fontSize: '12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        },
        onMousedown: (e) => e.preventDefault(), // 防止失去焦点
        onClick: () => {
          currentBg = { ...tempBg };
          updateIframeBg();
          maskBg.remove();
        }
      })
    ]);

    // --- 4. 组装弹窗 ---
    const box = el('div', {
      class: 'confirm-box confirm-box--compact',
      style: { maxWidth: '420px', padding: '12px', display: 'flex', flexDirection: 'row', gap: '12px', alignItems: 'stretch' },
      onPointerdown: e => e.stopPropagation()
    }, [
      leftPanel,
      rightPanel
    ]);

    maskBg.appendChild(box);
    document.body.appendChild(maskBg);
  };

  // 确保焦点 + 执行命令
  const execCmd = (cmd, val = null) => {
    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    doc.body.focus();
    doc.execCommand('styleWithCSS', false, true);
    doc.execCommand(cmd, false, val);
    updateStatus();
  };

  // 颜色调节：点系统取色器会让 iframe 失焦、选区丢失，所以先存选区，上色前恢复
  let savedRange = null;
  const saveSel = () => {
    const doc = iframe.contentWindow?.document;
    const sel = doc && doc.getSelection();
    if (sel && sel.rangeCount > 0) savedRange = sel.getRangeAt(0).cloneRange();
  };
  const applyColor = (cmd, val) => {
    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    const sel = doc.getSelection();
    try {
      if (savedRange && sel) { sel.removeAllRanges(); sel.addRange(savedRange); }
      else doc.body.focus();
      doc.execCommand('styleWithCSS', false, true);
      doc.execCommand(cmd, false, val);
    } catch (e) { console.warn('应用颜色失败', e); }
    updateStatus();
  };

  // 未授权剪贴板读取时，提示用户在编辑器里按 Ctrl+V，从 paste 事件读取外部复制的带格式/纯文本内容
  const waitPasteInEditor = (withFormat) => {
    const tip = el('div', {
      style: { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', background: '#1D3557', color: '#fff', padding: '10px 18px', borderRadius: '10px', zIndex: 100002, fontSize: '14px', boxShadow: '0 4px 14px rgba(0,0,0,.3)' },
      text: '📋 请点击编辑区后按 Ctrl+V（或右键粘贴），5 秒内有效'
    });
    document.body.appendChild(tip);
    const d = iframe.contentWindow && iframe.contentWindow.document;
    const finish = () => { tip.remove(); if (d) d.removeEventListener('paste', onPasteHandler, true); };
    const onPasteHandler = (e) => {
      e.preventDefault(); e.stopImmediatePropagation(); finish();
      const cd = e.clipboardData || window.clipboardData;
      if (!cd) return toastError('无法读取剪贴板');
      const html = cd.getData('text/html');
      const text = cd.getData('text/plain') || '';
      if (withFormat) {
        if (html) { execCmd('insertHTML', html); toastSuccess('已带格式粘贴（保留字体/颜色等）'); }
        else if (text) { execCmd('insertText', text); toastSuccess('剪贴板无格式，已按纯文本粘贴'); }
        else toastError('剪贴板为空');
      } else {
        if (text) { execCmd('insertText', text); toastSuccess('已纯文本粘贴'); }
        else if (html) {
          const tmp = document.createElement('div'); tmp.innerHTML = html;
          const t = tmp.textContent || '';
          if (t) { execCmd('insertText', t); return toastSuccess('已纯文本粘贴'); }
          return toastError('剪贴板为空');
        } else toastError('剪贴板为空');
      }
    };
    if (d) { d.addEventListener('paste', onPasteHandler, true); if (d.body) d.body.focus(); }
    else document.addEventListener('paste', onPasteHandler, true);
    setTimeout(() => { if (tip.isConnected) { finish(); toastError('已取消粘贴'); } }, 5000);
  };

  //  监听 iframe 里的 Ctrl+V，处理从 Word 粘贴的内容
  const handlePaste = (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');

    if (html) {
      // 如果剪贴板里有 HTML（说明是从 Word、网页或其他富文本处复制的）
      // 用浏览器原生的 insertHTML 插入，最大程度保留样式
      document.execCommand('insertHTML', false, html);
    } else if (text) {
      // 纯文本兜底
      document.execCommand('insertText', false, text);
    }
  };

  // 状态栏更新
  const statusBar = el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', fontSize: '12px', color: 'var(--text-2)' } });

  const updateStatus = () => {
    const doc = iframe.contentWindow?.document;
    if (!doc) return;

    // 使用 requestAnimationFrame 确保 DOM 选区已完全更新
    requestAnimationFrame(() => {
      statusBar.innerHTML = '';
      const sel = doc.getSelection();
      let node = null;

      if (sel && sel.rangeCount > 0) {
        node = sel.getRangeAt(0).startContainer;
      } else {
        node = doc.body;
      }

      if (node.nodeType === 3) node = node.parentNode; // 文本节点转元素节点
      if (!node || node === doc.body) {
        // 没选中或刚聚焦时，显示默认
        const chip = (txt) => el('span', { text: txt, style: { background: 'rgba(142,202,230,.18)', color: 'var(--primary-dark)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap', fontSize: '11px' } });
        statusBar.appendChild(chip(`默认`));
        return;
      }

      const cs = doc.defaultView.getComputedStyle(node);

      // 字号：如果计算出来是 16px，就显示 16px；如果用户有选中的特定 span，会精确显示其字号
      const fs = Math.round(parseFloat(cs.fontSize) || 14);

      // 行距：计算 line-height 与 fontSize 的比例
      let lh = '1.0';
      if (cs.lineHeight === 'normal') {
        lh = '默认';
      } else {
        lh = (parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)).toFixed(2);
      }

      // 对齐方式
      const taMap = { left: '左', center: '中', right: '右', justify: '两端', start: '左', end: '右' };
      const ta = taMap[cs.textAlign] || '左';

      const chip = (txt) => el('span', { text: txt, style: { background: 'rgba(142,202,230,.18)', color: 'var(--primary-dark)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap', fontSize: '11px' } });

      statusBar.appendChild(chip(`${fs}px`));
      statusBar.appendChild(chip(`行距 ${lh}`));
      statusBar.appendChild(chip(`对齐 ${ta}`));
    });
  };

  // 通用 SVG 按钮生成
  const createBtn = (svgStr, title, onClick) => el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '32px', height: '32px', borderRadius: '6px', background: 'transparent', cursor: 'pointer' },
    title: title,
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => { e.preventDefault(); onClick(); }
  }, [el('span', { innerHTML: svgStr, style: { display: 'flex', width: '18px', height: '18px', pointerEvents: 'none' } })]);

  const mask = el('div', {
    class: 'confirm-mask', style: { zIndex: 99999 }, onClick: (e) => {
      if (e.target === mask) {
        document.querySelectorAll('.confirm-mask').forEach(m => { if (m.style.display === 'none') m.style.display = ''; });
        mask.remove();
      }
    }
  }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { width: '95vw', maxWidth: '1000px', height: '92vh', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', borderRadius: '12px' }, onPointerDown: e => e.stopPropagation() }, [

      //  顶部工具栏
      el('div', { style: { padding: '8px 12px', background: '#fff', borderBottom: '1px solid #eaeaea', display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } }, [

        // 1. 剪贴板
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`, '复制到剪贴板', async () => {
          const doc = iframe.contentWindow.document;
          const sel = doc.getSelection();
          if (!sel.rangeCount || sel.isCollapsed) return toastError('请先选中要复制的内容');
          doc.body.focus();
          doc.execCommand('copy');
          toastSuccess('已复制！可以直接去 Word 里 Ctrl+V 粘贴了');
        }),

        // 替换后的粘贴按钮（支持选择模式）
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`, '粘贴', async () => {
          const maskPaste = el('div', { class: 'confirm-mask', style: { zIndex: 100001 }, onClick: (e) => { if (e.target === maskPaste) maskPaste.remove(); } });
          const boxPaste = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '300px', padding: '16px', textAlign: 'center' } }, [
            el('h3', { text: '选择粘贴模式', style: { fontSize: '15px', marginBottom: '16px' } }),
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
              el('button', {
                class: 'btn btn-primary', text: '带格式粘贴 (完美兼容 Word)',
                onClick: async () => {
                  maskPaste.remove();
                  try {
                    const perm = navigator.permissions && await navigator.permissions.query({ name: 'clipboard-read' });
                    if (perm && perm.state === 'granted') {
                      const items = await navigator.clipboard.read();
                      for (const item of items) {
                        if (item.types.includes('text/html')) {
                          const html = await (await item.getType('text/html')).text();
                          execCmd('insertHTML', html);
                          return toastSuccess('已带格式粘贴');
                        }
                      }
                      const text = await navigator.clipboard.readText();
                      if (text) { execCmd('insertText', text); return toastSuccess('剪贴板无格式，已按纯文本粘贴'); }
                    }
                  } catch (e) { /* 静默失败，走 Ctrl+V */ }
                  waitPasteInEditor(true);
                }
              }),
              el('button', {
                class: 'btn btn-ghost', text: '纯文本粘贴 (去除样式)',
                onClick: async () => {
                  maskPaste.remove();
                  try {
                    const perm = navigator.permissions && await navigator.permissions.query({ name: 'clipboard-read' });
                    if (perm && perm.state === 'granted') {
                      const text = await navigator.clipboard.readText();
                      if (text) { execCmd('insertText', text); return toastSuccess('已纯文本粘贴'); }
                    }
                  } catch (e) { /* 静默失败，走 Ctrl+V */ }
                  waitPasteInEditor(false);
                }
              }),
              el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => maskPaste.remove() })
            ])
          ]);
          maskPaste.appendChild(boxPaste);
          document.body.appendChild(maskPaste);
        }),

        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg>`, '剪切', () => execCmd('cut')),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 2. 文字格式（去掉了斜体和下划线）
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path></svg>`, '加粗', () => execCmd('bold')),

        // 文字颜色 / 荧光标记色（先选中文字，再点取色器即生效）
        el('label', { title: '文字颜色：先选中文字再点此取色', style: { display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '12px', color: 'var(--primary-dark)', cursor: 'pointer', padding: '0 2px' } }, [
          el('span', { text: '🅰' }),
          el('input', { type: 'color', value: '#2B2D42', style: { width: '20px', height: '26px', padding: 0, border: '1px solid #bcdcec', borderRadius: '5px', background: '#fff', cursor: 'pointer' }, onMousedown: saveSel, onTouchstart: saveSel, onInput: (e) => applyColor('foreColor', e.target.value) })
        ]),
        el('label', { title: '荧光标记色：先选中文字再点此取色', style: { display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '12px', color: 'var(--primary-dark)', cursor: 'pointer', padding: '0 2px' } }, [
          el('span', { text: '🖍' }),
          el('input', { type: 'color', value: '#FFF176', style: { width: '20px', height: '26px', padding: 0, border: '1px solid #bcdcec', borderRadius: '5px', background: '#fff', cursor: 'pointer' }, onMousedown: saveSel, onTouchstart: saveSel, onInput: (e) => applyColor('hiliteColor', e.target.value) })
        ]),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 背景与样式按钮
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="15"></line></svg>`, '背景与样式', showBgManager),

        // 一键紧凑排版：缩短卡片/标题间距（切换 class）
        (() => {
          const cBtn = createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="7" x2="20" y2="7"></line><line x1="6" y1="12" x2="18" y2="12"></line><line x1="4" y1="17" x2="20" y2="17"></line></svg>`, '一键紧凑排版（缩短卡片/标题间距，再点恢复）', () => {
            const d = iframe.contentWindow.document;
            const on = d.body.classList.toggle('wb-compact');
            cBtn.style.background = on ? 'rgba(105,183,165,.18)' : 'transparent';
          });
          return cBtn;
        })(),

        // 3. 排版对齐
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="15" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '左对齐', () => execCmd('justifyLeft')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="6" y1="12" x2="18" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '居中', () => execCmd('justifyCenter')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="9" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '右对齐', () => execCmd('justifyRight')),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 4. 撤销/清空
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path></svg>`, '撤销', () => execCmd('undo')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 7v6h-6"></path><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path></svg>`, '重做', () => execCmd('redo')),

        el('button', {
          class: 'btn btn-sm btn-ghost',
          style: { padding: '0 8px', fontSize: '12px', color: '#d63031', height: '32px', display: 'flex', alignItems: 'center', gap: '4px' },
          title: '清空全部',
          onMousedown: (e) => e.preventDefault(),
          onClick: (e) => {
            e.preventDefault();
            if (confirm('⚠️ 确定要清空当前预览里的所有内容吗？')) {
              const doc = iframe.contentWindow.document;
              doc.body.innerHTML = '<h1>新文档</h1><p>在这里开始输入内容...</p>';
              updateStatus();
            }
          }
        }, [
          el('span', { innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`, style: { display: 'flex', pointerEvents: 'none' } }),
          el('span', { text: '清空' })
        ]),

        // 说明提示 ?
        el('div', {
          style: {
            width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(142,202,230,.2)',
            color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', marginRight: '8px'
          },
          text: '?',
          title: '说明',
          onClick: () => {
            const tipMask = el('div', { class: 'confirm-mask', style: { zIndex: 100002 }, onClick: (e) => { if (e.target === tipMask) tipMask.remove(); } });
            const tipBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', padding: '20px', lineHeight: '1.6' } }, [
              el('h3', { text: '💡 排版小提示', style: { marginTop: 0, fontSize: '16px' } }),
              el('p', { text: '您可以在这里直接使用快捷键 Ctrl+V 粘贴内容。', style: { fontSize: '13px' } }),
              el('div', { style: { background: 'var(--bg)', padding: '10px', borderRadius: '6px', borderLeft: '3px solid var(--primary)', fontSize: '13px' } }, [
                el('strong', { text: '关于 Word 样式：' }),
                el('br'),
                el('span', { text: '只要您在 Word 里设置好字体、加粗、高亮或表格，Ctrl+C 复制后再到此处 Ctrl+V，我会自动识别并保留这些复杂样式！' })
              ]),
              el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '16px' } }, [
                el('button', { class: 'btn btn-primary btn-sm', text: '我知道了', onClick: () => tipMask.remove() })
              ])
            ]);
            tipMask.appendChild(tipBox);
            document.body.appendChild(tipMask);
          }
        }),

        // 状态栏
        statusBar,

        // 保存并返回（若传入 onSaved 回调，如一键备份，则关闭后执行真正的备份）
        el('button', {
          class: 'btn btn-sm btn-primary', text: onSaved ? '✅ 确认并备份' : '✅ 保存并返回',
          style: { marginLeft: '12px', padding: '0 16px', height: '32px' },
          onMousedown: (e) => e.preventDefault(),
          onClick: async (e) => {
            e.preventDefault();
            document.querySelectorAll('.confirm-mask').forEach(m => { if (m.style.display === 'none') m.style.display = ''; });
            mask.remove();
            if (typeof onSaved === 'function') {
              try { await onSaved(); }
              catch (err) { console.error('保存后回调失败', err); toastError('操作失败：' + (err && err.message ? err.message : '未知错误')); }
            }
          }
        })
      ]),

      // iframe 渲染区
      el('div', { style: { flex: 1, overflow: 'hidden', background: '#f5f5f5', padding: '16px' } }, [
        el('div', { style: { width: '100%', height: '100%', background: '#fff', boxShadow: '0 2px 12px rgba(0,0,0,0.08)', borderRadius: '4px', overflow: 'hidden' } }, [iframe])
      ])
    ])
  ]);

  document.body.appendChild(mask);

  // 写入并开启编辑模式
  const doc = iframe.contentWindow.document;
  doc.open(); doc.write(sampleHtml); doc.close();

  // 首次加载应用一次自定义背景状态
  setTimeout(() => {
    doc.body.focus();
    updateIframeBg();
    updateStatus();
  }, 100);

  // 监听 iframe 的粘贴事件（处理从 Word 粘贴过来的情况）
  // 通过 AbortController 管理 iframe 监听，关闭弹窗时统一释放
  const previewAbort = new AbortController();
  const pSignal = previewAbort.signal;
  doc.body.addEventListener('paste', handlePaste, { signal: pSignal });

  // 监听输入和选区变化
  doc.addEventListener('selectionchange', updateStatus, { signal: pSignal });
  doc.addEventListener('input', updateStatus, { signal: pSignal });

  // 鼠标松开、键盘抬起、点击时，强制刷新状态
  doc.addEventListener('mouseup', () => setTimeout(updateStatus, 10), { signal: pSignal });
  doc.addEventListener('keyup', () => setTimeout(updateStatus, 10), { signal: pSignal });
  doc.addEventListener('click', () => setTimeout(updateStatus, 10), { signal: pSignal });
  // 监听遮罩移除，自动释放上述监听
  const obs = new MutationObserver(() => {
    if (!document.body.contains(mask)) { previewAbort.abort(); obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true });

  // 首次渲染让焦点进入 iframe
  setTimeout(() => {
    doc.body.focus();
    updateStatus();
  }, 100);
}

export async function doExport(exportType, keysToExport, targetTaskIds, targetChapterIds, onlyError, includeImagesInDoc, imageExportVersion = 'all', targetPointIds = [], exportStyles = {}, excludePdfIds = [], exportOpts = {}) {

  // 范围树里被单独取消勾选的文件夹 PDF（空数组 = 全部导出）
  const excludedPdfIds = new Set(Array.isArray(excludePdfIds) ? excludePdfIds : []);

  // 解析用户上传的 Word 模板样式
  let templateStyles = {};
  if (exportStyles.templateFile && (exportStyles.templateFile.name.endsWith('.docx') || exportStyles.templateFile.name.endsWith('.doc'))) {
    try {
      if (window.mammoth) {
        const arrayBuffer = await exportStyles.templateFile.arrayBuffer();
        // 使用 mammoth 将模板转为简易 HTML，以便提取内联样式
        const result = await window.mammoth.convertToHtml({ arrayBuffer });
        const doc = new DOMParser().parseFromString(result.value, 'text/html');

        // 提取正文样式（找第一个 <p> 或者直接取 body 样式）
        const firstP = doc.querySelector('p');
        if (firstP) {
          templateStyles.bodyFont = firstP.style.fontFamily || null;
          templateStyles.bodyColor = firstP.style.color || null;
        }

        // 提取 H1 样式（作为主标题样式）
        const h1 = doc.querySelector('h1');
        if (h1) {
          templateStyles.h1Color = h1.style.color || null;
          templateStyles.h1Align = h1.style.textAlign || 'center';
        }

        // 提取 H2 样式（作为文件夹标题样式）
        const h2 = doc.querySelector('h2');
        if (h2) {
          templateStyles.h2Color = h2.style.color || null;
        }

        console.log('✅ 成功提取 Word 模板样式:', templateStyles);
      }
    } catch (e) {
      console.warn('⚠️ Word 模板解析失败，将使用默认样式', e);
    }
  }

  try {
    const hasScope = targetTaskIds.length > 0 || targetChapterIds.length > 0;

    let exportTasks = [];
    let exportChapters = [];
    let exportPoints = [];

    // 仅按「文件夹树」（kg_tasks，靠 parentId 分层级）界定导出范围；知识点用 taskId 关联文件夹
    const allTasks = store.getTasks();                                   // 非删除文件夹（含 parentId）
    const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]').filter(p => !p.deletedAt);
    const allChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]').filter(c => !c.deletedAt);

    // parentId → 子文件夹，用于把「选中的文件夹」向下展开为整棵子树
    const scopeChildMap = {};
    allTasks.forEach(f => {
      const pid = f.parentId || '__root__';
      (scopeChildMap[pid] = scopeChildMap[pid] || []).push(f);
    });
    const collectSubtree = (id, out) => {
      out.add(id);
      (scopeChildMap[id] || []).forEach(c => collectSubtree(c.id, out));
    };

    // 范围内文件夹 id 集合：未选任何 = 全部；否则 = 选中项 + 其全部后代（联动：勾父即勾全部子）
    // 知识点归属键：新数据用 taskId，旧数据兜底 chapterId
    const folderOf = (p) => p.taskId || p.chapterId;

    const scopeFolderIds = new Set();
    if (hasScope) {
      targetTaskIds.forEach(fid => collectSubtree(fid, scopeFolderIds));
    } else {
      allTasks.forEach(f => scopeFolderIds.add(f.id));
    }

    // 如果传了勾选的卡片 ID，直接按卡片“精准打击”
    if (targetPointIds.length > 0) {
      let filtered = allPoints.filter(p => targetPointIds.includes(p.id));

      if (onlyError) {
        filtered = filtered.filter(p => p.isErrorProne || (p.difficulty || 0) >= 7);
      }

      exportPoints = filtered.map(p => ({ ...p, chapterId: folderOf(p) }));

      // 自动反向补全它们所属的文件夹，防止导出时没有文件夹标题
      const neededTaskIds = new Set(filtered.map(p => folderOf(p)));
      exportTasks = allTasks.filter(t => neededTaskIds.has(t.id));
      exportChapters = exportTasks.map(f => ({ id: f.id, taskId: f.id, name: f.name, order: f.order || 0 }));

    } else {
      // 未指定卡片时按文件夹范围导出
      if (keysToExport.includes('kg_tasks') || hasScope) {
        exportTasks = allTasks.filter(f => scopeFolderIds.has(f.id));
      }
      exportChapters = exportTasks.map(f => ({ id: f.id, taskId: f.id, name: f.name, order: f.order || 0 }));

      if (keysToExport.includes('kg_points') || exportType !== 'zip') {
        let filtered = allPoints;
        if (hasScope) filtered = allPoints.filter(p => scopeFolderIds.has(folderOf(p)));
        if (onlyError) {
          filtered = filtered.filter(p => p.isErrorProne || (p.difficulty || 0) >= 7);
        }
        exportPoints = filtered.map(p => ({ ...p, chapterId: folderOf(p) }));
      }
    }

    // zip 备份写入真实章节，避免把上面用于渲染分组的 pseudo 章节写回数据
    const realChaptersForZip = hasScope
      ? allChapters.filter(c => scopeFolderIds.has(c.taskId))
      : allChapters;

    // 智能命名（放在最前面供全函数使用）
    let fileNamePrefix = '全量复习';
    if (exportTasks.length === 1 && exportChapters.length === 0) fileNamePrefix = exportTasks[0].name;
    else if (exportChapters.length === 1) fileNamePrefix = exportChapters[0].name;
    else if (exportTasks.length === 1) fileNamePrefix = exportTasks[0].name;

    // 刷题中心数据（题目/分类/收藏/掌握度/记录/设置 + 本机标注/草稿/搜索历史/题型等）打包为一个模块
    const collectQuizData = () => {
      const readQuiz = (k, fb) => {
        try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? fb : v; }
        catch (_) { return fb; }
      };
      return {
        version: 2,
        exportedAt: new Date().toISOString(),
        questions: readQuiz('kg_quiz_questions', []),
        materials: readQuiz('kg_quiz_materials', []), // 共享材料：一份材料可被多道题引用
        folders: readQuiz('kg_quiz_folders', []),
        favorites: readQuiz('kg_quiz_favorites', []),
        favoriteAt: readQuiz('kg_quiz_favorite_at', {}), // 收藏时间
        mastery: readQuiz('kg_quiz_mastery', {}),
        records: readQuiz('kg_quiz_records', []),
        sessions: readQuiz('kg_quiz_sessions', []),
        settings: readQuiz('kg_quiz_settings', {}),
        progress: readQuiz('kg_quiz_progress', null),   // 未完成练习的进度
        wrongOrganizedAt: readQuiz('kg_quiz_wrong_organized_at', null), // 上次整理错题时间
        types: readQuiz('kg_quiz_types', []),           // 自定义题型
        typeOrder: readQuiz('kg_quiz_type_order', []),  // 题型显示顺序
        batchFieldOrder: readQuiz('kg_quiz_batch_field_order', []), // 批量录入纳入字段顺序
        searchHistory: readQuiz('kg_quiz_search_history', []), // 搜索历史词
        marks: readQuiz('kg_quiz_marks', {}),           // 本机标注（含笔迹）
        drafts: readQuiz('kg_quiz_drafts', {}),         // 本机草稿
      };
    };

    // ================= 1. JSON =================
    if (exportType === 'json') {
      const data = { tasks: exportTasks, chapters: exportChapters, points: exportPoints };
      if (keysToExport.includes('kg_quiz')) data.kg_quiz = collectQuizData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      downloadBlob(blob, `资料复习数据_${new Date().toISOString().slice(0, 10)}.json`);
      return;
    }

    // ================= 2. Markdown =================
    if (exportType === 'markdown') {
      let content = `# 资料复习导出\n生成时间：${new Date().toLocaleString()}\n\n`;
      exportTasks.forEach(t => {
        const chs = exportChapters.filter(c => c.taskId === t.id);
        if (chs.length === 0) return;
        content += `## 📚 ${t.name}\n\n`;
        chs.forEach(c => {
          const pts = exportPoints.filter(p => p.chapterId === c.id);
          if (pts.length === 0) return;
          content += `### 📖 ${c.name}\n\n`;
          pts.forEach((p, i) => {
            const contentMd = rtToMarkdown(p.content || '', p.contentFormat || 'html');
            content += `**${i + 1}. ${contentMd}**\n\n`;
            if (p.explanation) {
              const expMd = rtToMarkdown(p.explanation, p.explanationFormat || 'html');
              if (expMd) content += `> ${expMd.replace(/\n/g, '\n> ')}\n\n`;
            }
          });
        });
      });
      const blob = new Blob(['\uFEFF' + content], { type: 'text/markdown;charset=utf-8' });
      downloadBlob(blob, `资料复习_${new Date().toISOString().slice(0, 10)}.md`);
      return;
    }

    // ================= 3. TXT / Anki =================
    if (exportType === 'txt' || exportType === 'anki') {
      let content = '';
      if (exportType === 'anki') {
        exportTasks.forEach(t => {
          const chs = exportChapters.filter(c => c.taskId === t.id);
          chs.forEach(c => {
            const pts = exportPoints.filter(p => p.chapterId === c.id);
            pts.forEach(p => {
              const front = p.content.replace(/\n/g, '<br>');
              const back = (p.explanation || '无解释').replace(/\n/g, '<br>');
              content += `${front}\t${back}\n`;
            });
          });
        });
      } else {
        content += `资料复习导出\n生成时间：${new Date().toLocaleString()}\n\n`;
        exportTasks.forEach(t => {
          const chs = exportChapters.filter(c => c.taskId === t.id);
          if (chs.length === 0) return;
          content += `=== ${t.name} ===\n\n`;
          chs.forEach(c => {
            const pts = exportPoints.filter(p => p.chapterId === c.id);
            if (pts.length === 0) return;
            content += `--- ${c.name} ---\n\n`;
            pts.forEach((p, i) => {
              const contentPlain = rtToPlain(p.content || '', p.contentFormat || 'html');
              content += `${i + 1}. ${contentPlain}\n`;
              if (p.explanation) {
                const expPlain = rtToPlain(p.explanation, p.explanationFormat || 'html');
                if (expPlain) content += `   解释：${expPlain.replace(/\n/g, '\n   ')}\n`;
              }
              content += '\n';
            });
          });
        });
      }
      const blob = new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' });
      downloadBlob(blob, `资料复习_${exportType === 'anki' ? 'Anki卡片_' : ''}${new Date().toISOString().slice(0, 10)}.txt`);
      return;
    }

    // ================= 4 & 5. HTML & PDF & Word =================
    if (exportType === 'html' || exportType === 'pdf' || exportType === 'docx') {

      // 根据选项生成动态样式
      const themeColor = exportStyles.color || '#5FA8C7';

      // 兼容预设值（compact/normal/loose）和自定义数字输入
      let densityPadding = '12px';
      if (exportStyles.density === 'compact') densityPadding = '8px';
      else if (exportStyles.density === 'loose') densityPadding = '20px';
      else if (typeof exportStyles.density === 'number') densityPadding = `${exportStyles.density}px`;

      // 兼容预设值（small/medium/large）和自定义数字输入
      let fontSize = '14px';
      if (exportStyles.size === 'small') fontSize = '12px';
      else if (exportStyles.size === 'large') fontSize = '16px';
      else if (typeof exportStyles.size === 'number') fontSize = `${exportStyles.size}px`;

      // 根据主题动态切换全套配色
      let bgBody = '#ffffff';
      let textColor = '#2B2D42';
      let cardBg = '#fafafa';
      let borderColor = '#eee';
      let fontFamily = "'PingFang SC', 'Microsoft YaHei', sans-serif";
      let extraStyles = ''; // 用于注入特殊背景等 CSS

      const isDark = exportStyles.theme === 'dark';

      if (isDark) {
        bgBody = '#1a1a1a'; textColor = '#e0e0e0'; cardBg = '#2d2d2d'; borderColor = '#444';
      } else if (exportStyles.theme === 'cream') {
        bgBody = '#fcf8f2'; textColor = '#4a3f35'; cardBg = '#f5eee6'; borderColor = '#e8dbd0'; fontFamily = "'Georgia', 'KaiTi', serif";
      } else if (exportStyles.theme === 'grid') {
        bgBody = '#ffffff'; textColor = '#333333'; cardBg = '#ffffff'; borderColor = '#d0d0d0'; fontFamily = "'Courier New', monospace";
        extraStyles = `body { background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px; }`;
      } else if (exportStyles.theme === 'minimal') {
        bgBody = '#f7fdf9'; textColor = '#2c4c3b'; cardBg = '#edf7f1'; borderColor = '#cce3d5';
      }

      // 收集全局标签并生成顶部 HTML
      // 统一把标签对象/字符串转成可安全嵌入的 HTML 片段
      function tagToHtml(tag) {
        if (tag == null) return '';
        if (typeof tag === 'string') {
          // 字符串可能是纯文本，也可能已是 HTML；含 '<' 视为 HTML
          return tag.includes('<') ? tag : `<span>${tag.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</span>`;
        }
        if (typeof tag === 'object') {
          if (tag.html && typeof tag.html === 'string') return tag.html;
          if (tag.text && typeof tag.text === 'string') return `<span>${String(tag.text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</span>`;
        }
        return '';
      }

      const allTags = new Set();
      exportPoints.forEach(p => {
        if (p.tags && Array.isArray(p.tags)) p.tags.forEach(t => {
          const html = tagToHtml(t);
          if (html) allTags.add(html);
        });
        if (p.statusTags && Array.isArray(p.statusTags)) p.statusTags.forEach(t => {
          const html = tagToHtml(t);
          if (html) allTags.add(html);
        });
      });
      const tagsHtml = Array.from(allTags).map(html =>
        `<span style="display:inline-block; padding:2px 8px; margin:4px; border-radius:4px; background:${themeColor}20; color:${themeColor}; border:1px solid ${themeColor}50; font-size:12px;">${html}</span>`
      ).join('');

      // 构建正文
      let bodyHtml = `<h1>${fileNamePrefix}</h1>`;

      // 如果有模板文件，在文档最上方显示下载区
      if (exportStyles.templateFile) {
        const tf = exportStyles.templateFile;
        // 把文件转成 Base64 供 HTML 下载
        const fileReader = new FileReader();
        // 注意：由于 HTML 构建是同步的，这里如果用异步转换会导致排版错乱。
        // 为了保持简单和稳妥，HTML 里我们可以只显示“已绑定模板”的视觉提示，或者用 objectURL。
        // 最干净的做法是直接做一个占位提示。
        bodyHtml += `<div style="padding: 12px; margin-bottom: 20px; background: #f0f8ff; border-left: 4px solid ${themeColor}; border-radius: 4px;">
          <strong style="color: ${themeColor};">📎 包含专属参考模板：</strong> ${tf.name}<br>
          <span style="font-size: 12px; color: #666;">（如果您是通过 ZIP 导出的，可以在压缩包内找到该文件）</span>
        </div>`;
      }

      exportTasks.forEach(t => {
        const chs = exportChapters.filter(c => c.taskId === t.id);
        if (chs.length === 0) return;

        bodyHtml += `<div style="margin-top:30px; page-break-inside: avoid;">`;
        bodyHtml += `<h2 style="color:${themeColor}; margin-bottom: 12px;">📚 ${t.name}</h2>`;

        chs.forEach(c => {
          const pts = exportPoints.filter(p => p.chapterId === c.id);
          if (pts.length === 0) return;

          bodyHtml += `<h3 style="color:${textColor}; margin-top: 16px;">📖 ${c.name}</h3>`;

          pts.forEach((p) => {
            let rawExplain = p.explanation || '';
            // 强拆下划线+剔除透明度逻辑...
            rawExplain = rawExplain.replace(/<span[^>]*style="[^"]*(?:border-bottom|text-decoration:\s*underline)[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '<u style="text-decoration: underline; color: inherit;">$1</u>');
            rawExplain = rawExplain.replace(/background-color:\s*rgba?\(([^)]+)\)/gi, (match, p1) => {
              const parts = p1.split(',').map(s => s.trim());
              if (parts.length === 4) {
                const r = parseInt(parts[0]).toString(16).padStart(2, '0');
                const g = parseInt(parts[1]).toString(16).padStart(2, '0');
                const b = parseInt(parts[2]).toString(16).padStart(2, '0');
                return `background-color: #${r}${g}${b}`;
              }
              return match;
            });

            // 提取标签，直接保留原始 HTML 或文本
            const pointTags = [];
            if (p.tags && Array.isArray(p.tags)) pointTags.push(...p.tags);
            if (p.statusTags && Array.isArray(p.statusTags)) pointTags.push(...p.statusTags);

            const pointTagsHtml = pointTags.map(tag => {
              // 如果你的标签本身存的就是带样式的 HTML 字符串，直接用！
              let htmlStr = tag.html || tag.text || tag;
              // 为了紧凑，强制把里面的 <p>, <div> 换成 <span>，并去掉自带的 margin
              htmlStr = htmlStr.replace(/<(p|div)[^>]*>/gi, '<span style="display:inline-block;">').replace(/<\/(p|div)>/gi, '</span>');
              return htmlStr;
            }).join('');

            // 构建单张卡片
            bodyHtml += `<div class="point-item" style="padding: ${densityPadding}; border-bottom: 1px dashed ${borderColor}; page-break-inside: avoid; margin-bottom: 12px;">`;

            // 用 line-height: 1.2 和 margin: 0 强制压扁所有缝隙
            bodyHtml += `<div style="display: flex; flex-direction: column; align-items: flex-start; line-height: 1.2;">`;

            // 内容
            bodyHtml += `<div class="point-title" style="font-size: ${fontSize}; color:${textColor}; font-weight: bold; margin: 0; padding: 0;">${p.content}</div>`;

            // 标签
            if (pointTagsHtml) {
              bodyHtml += `<div style="margin: 0; padding: 0; font-size: 12px;">${pointTagsHtml}</div>`;
            }

            bodyHtml += `</div>`; // 闭合

            // 解释框
            if (rawExplain) {
              bodyHtml += `<div class="point-explain" style="font-size: ${fontSize}; color:${isDark ? '#bbb' : '#444'}; background: ${cardBg}; padding: ${densityPadding}; border-radius: 6px; border-left: 3px solid ${themeColor}; margin-top: 6px;">${rawExplain}</div>`;
            }

            bodyHtml += `</div>`;
          });
        });

        bodyHtml += `</div>`; // 闭合文件夹外层
      });

      // 动态合并模板样式
      const fontStyle = templateStyles.bodyFont ? `font-family: ${templateStyles.bodyFont};` : `font-family: 'PingFang SC', sans-serif;`;
      const colorStyle = templateStyles.bodyColor ? `color: ${templateStyles.bodyColor};` : `color: ${textColor};`;
      const h1Style = templateStyles.h1Color ? `color: ${templateStyles.h1Color}; text-align: ${templateStyles.h1Align};` : `color: ${themeColor}; text-align: center;`;
      const h2Style = templateStyles.h2Color ? `color: ${templateStyles.h2Color};` : `color: ${themeColor};`;

      const cssStyles = `
        @page { size: A4; margin: 20mm; }
        body { font-family: ${fontFamily}; line-height: 1.6; color: ${textColor}; background: ${bgBody}; max-width: 800px; margin: 0 auto; padding: 20px; }
        h1 { color: ${themeColor}; font-size: 26px; font-weight: bold; margin-bottom: 20px; border-bottom: 2px solid ${borderColor}; padding-bottom: 10px; }
        h2 { color: ${textColor}; font-size: 20px; font-weight: bold; margin-top: 24px; margin-bottom: 12px; }
        h3 { color: ${textColor}; font-size: 16px; font-weight: bold; margin-top: 16px; }
        .point-item { margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px dashed ${borderColor}; page-break-inside: avoid; }
        .point-title { font-size: ${fontSize}; font-weight: 600; margin-bottom: 8px; line-height: 1.5; }
        .point-explain { font-size: ${fontSize}; color: ${isDark ? '#bbb' : '#555'}; line-height: 1.6; }
        .tag { display:inline-block; padding: 0 6px; margin-right:6px; border-radius:4px; background:${themeColor}15; color:${themeColor}; font-size: 12px; font-weight: normal; border: 1px solid ${themeColor}30; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; color-adjust: exact !important; }
        ${extraStyles}
        ${GRAPH_EXPORT_CSS}
      `;

      const htmlContent = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${fileNamePrefix}</title><style>${cssStyles}</style></head><body>${bodyHtml}</body></html>`;

      if (exportType === 'html' || exportType === 'docx') {
        const ext = exportType === 'html' ? '.html' : '.doc';
        const mime = exportType === 'html' ? 'text/html;charset=utf-8' : 'application/msword;charset=utf-8';

        // 如果是 Word，加入 Word 专属命名空间和兼容样式
        const docHtml = exportType === 'docx'
          ? `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='utf-8'><title>${fileNamePrefix}</title><style>${cssStyles}</style></head><body>${bodyHtml}</body></html>`
          : htmlContent;

        const blob = new Blob(['\uFEFF' + docHtml], { type: mime });
        downloadBlob(blob, `资料复习_${new Date().toISOString().slice(0, 10)}${ext}`);
      }
      else if (exportType === 'pdf') {
        toastSuccess('正在生成 PDF，请在弹出的打印窗口中选择“另存为 PDF”');

        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed'; iframe.style.right = '0'; iframe.style.bottom = '0';
        iframe.style.width = '0'; iframe.style.height = '0'; iframe.style.border = '0';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow.document;
        doc.open(); doc.write(htmlContent); doc.close();

        // 等图片和排版加载完唤起打印
        let attempts = 0;
        const triggerPrint = () => {
          const imgs = doc.images;
          let allLoaded = true;
          for (let i = 0; i < imgs.length; i++) {
            if (!imgs[i].complete) { allLoaded = false; break; }
          }
          if (allLoaded || attempts > 50) {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
            setTimeout(() => { if (document.body.contains(iframe)) document.body.removeChild(iframe); }, 2000);
          } else {
            attempts++; setTimeout(triggerPrint, 100);
          }
        };
        setTimeout(triggerPrint, 300);
      }
      return;
    }

    // ================= 6. ZIP =================
    const { ensureJsZipAsync } = await import('../utils/deps.js');
    const JSZip = await ensureJsZipAsync();
    if (!JSZip) { toastError('打包组件加载失败，请检查网络后重试'); return; }
    const zip = new JSZip();

    const localData = {};

    // 1. 导出文件夹（保留 parentId 完整层级）
    if (keysToExport.includes('kg_tasks')) {
      localData.kg_tasks = exportTasks.map(t => ({
        ...t,
        // 确保 parentId 不丢失，若是根目录则设为 null
        parentId: t.parentId || null
      }));
    }

    // 2. 导出知识点（完美兼容扁平化和旧版章节挂载）
    if (keysToExport.includes('kg_points')) {
      localData.kg_points = exportPoints.map(p => ({
        ...p,
        // 优先使用 taskId 挂载，如果旧数据只有 chapterId，则保留 chapterId 以便兼容
        taskId: p.taskId || p.chapterId || null,
        chapterId: p.chapterId || null
      }));
    }

    // 3. 兼容旧版章节数据（如果系统里还有幽灵章节）
    if (keysToExport.includes('kg_chapters')) {
      localData.kg_chapters = realChaptersForZip || [];
    }

    // 4. 导出大纲与书签（内联收集，避免动态 import 在 GitHub Pages + SW 下加载失败导致整个导出中断）
    if (keysToExport.includes('kg_outlines')) {
      const collectByPrefix = (newP, oldP, exclude) => {
        const out = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k || (exclude && k.startsWith(exclude))) continue;
          let fileId = null;
          if (k.startsWith(newP)) fileId = k.slice(newP.length);
          else if (k.startsWith(oldP)) fileId = k.slice(oldP.length);
          if (!fileId || (fileId in out)) continue;
          try { out[fileId] = JSON.parse(localStorage.getItem(k)); } catch (_) { }
        }
        return out;
      };
      localData.kg_outlines = collectByPrefix('kg_outline_', 'kg_pdf_outline_', 'kg_outline_bookmarks_');
      localData.kg_outline_bookmarks = collectByPrefix('kg_outline_bookmarks_', 'kg_pdf_bookmarks_', null);
      localData.kg_pdf_outlines = localData.kg_outlines; // 兼容旧导入器
    }

    // 4.5 文件夹里挂载的 PDF（不建卡片的那套记录：名字、页数、排序、状态标签）
    if (keysToExport.includes('kg_folder_pdfs')) {
      try {
        const allFolderPdfs = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]').filter(x => !x.deletedAt);
        const scoped = hasScope ? allFolderPdfs.filter(f => scopeFolderIds.has(f.folderId)) : allFolderPdfs;
        localData.kg_folder_pdfs = scoped
          .filter(f => !excludedPdfIds.has(f.id))
          .map(f => ({ ...f }));
      } catch (e) {
        localData.kg_folder_pdfs = [];
      }
    }

    // 4.6 自定义大纲（层级结构：文件夹 → 大纲 → 卡片引用）
    if (keysToExport.includes('kg_custom_outlines')) {
      try {
        const allOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
        const exportedPointIds = new Set(exportPoints.map(p => p.id));
        const scopedOutlines = allOutlines.filter(o => {
          if (o.taskId) return !hasScope || scopeFolderIds.has(o.taskId);
          // 老数据没有 taskId：只要它引用的卡片在导出范围里就带上
          return (o.links || []).some(l => (l.cardIds || []).some(id => exportedPointIds.has(id)));
        });
        localData.kg_custom_outlines = scopedOutlines.map(o => ({ ...o }));
      } catch (e) {
        localData.kg_custom_outlines = [];
      }
    }

    // 5. 导出标签（统一结构，便于导入还原）
    if (keysToExport.includes('kg_tags')) {
      // 标签可能是 {text, html} 对象，也可能是纯字符串；统一成 { name, html } 结构
      const tagMap = new Map(); // key = 去重键，value = { name, html }
      const normalizeTag = (t) => {
        if (t == null) return null;
        if (typeof t === 'string') {
          return { name: t, html: '' };
        }
        if (typeof t === 'object') {
          const name = t.text || t.name || '';
          const html = t.html || '';
          if (!name && !html) return null;
          return { name, html };
        }
        return null;
      };
      exportPoints.forEach(p => {
        (p.tags || []).forEach(t => {
          const n = normalizeTag(t);
          if (n) tagMap.set(n.name || n.html, n);
        });
        (p.statusTags || []).forEach(t => {
          const n = normalizeTag(t);
          if (n) tagMap.set(n.name || n.html, n);
        });
      });
      localData.kg_tags = Array.from(tagMap.values());
    }

    if (keysToExport.includes('kg_inbox')) localData.kg_inbox = JSON.parse(localStorage.getItem('kg_inbox') || '[]');
    if (keysToExport.includes('kg_quiz')) localData.kg_quiz = collectQuizData();
    if (keysToExport.includes('kg_settings')) localData.kg_settings = JSON.parse(localStorage.getItem('kg_settings') || '{}');
    // 胶带 / 纸张 / 文字对象（都按 imageId 存在 localStorage，键名 kg_tape_{id} 等）
    const collectPrefixed = (prefix) => {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          try { out[k] = JSON.parse(localStorage.getItem(k)); } catch (_) { }
        }
      }
      return out;
    };
    localData.kg_tape = collectPrefixed('kg_tape_');
    localData.kg_paper = collectPrefixed('kg_paper_');
    localData.kg_text = collectPrefixed('kg_text_');

    const imgIds = new Set();
    const pdfIds = new Set();
    const imagesMap = {};
    const pdfsMap = {};

    // 收集所有需要导出的图片 / PDF / 附件文件 id
    const otherFileIds = new Set();   // DOC/ZIP/其他附件（走 attachments 表）
    if (keysToExport.includes('images') || keysToExport.includes('pdfs') || keysToExport.includes('files')) {
      exportPoints.forEach(p => {
        (p.imageIds || []).forEach(id => imgIds.add(id));
        (p.compositeImageIds || []).forEach(id => imgIds.add(id));
        (p.pdfFiles || []).forEach(pdf => { if (pdf && pdf.id) pdfIds.add(pdf.id); });
        // 附件：storedFileId 指向 IndexedDB 的 attachments 表
        (p.attachments || []).forEach(a => {
          if (!a) return;
          if (a.storedFileId) {
            // 根据扩展名/kind 分流到 pdfIds 或 otherFileIds
            const name = String(a.name || a.fileName || '').toLowerCase();
            const isPdf = a.kind === 'pdf' || name.endsWith('.pdf');
            if (isPdf) pdfIds.add(a.storedFileId);
            else otherFileIds.add(a.storedFileId);
          }
        });
      });
    }

    const imgFolder = zip.folder('images');
    const pdfFolder = zip.folder('pdfs');
    let finalImgCount = 0;
    let finalPdfCount = 0;

    // 文件夹里挂载的 PDF（不建卡片的那种）：文件本体也要打进包，
    // 否则恢复后「文件夹里的 PDF」只是一条空记录，点开显示"文件丢失"
    if (keysToExport.includes('kg_folder_pdfs') || keysToExport.includes('pdfs') || keysToExport.includes('files')) {
      try {
        JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]')
          .filter(x => !x.deletedAt && x.pdfId)
          // 范围过滤：只打选定文件夹下的 PDF，别把别处的也塞进包里
          .filter(x => !hasScope || scopeFolderIds.has(x.folderId))
          // 范围树里被单独取消勾选的 PDF 也不打包
          .filter(x => !excludedPdfIds.has(x.id))
          .forEach(x => pdfIds.add(x.pdfId));
      } catch (e) { }
    }

    // 文件夹路径工具：图片与 PDF 共用，按资料库的文件夹树归档
    const safeName = (s, fallback) => {
      const t = String(s || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60);
      return t || fallback;
    };
    const taskById = {};
    allTasks.forEach(t => { taskById[t.id] = t; });
    // 文件夹 → 从根到自身的目录片段
    const folderPathOf = (taskId) => {
      const parts = [];
      let cur = taskById[taskId];
      let guard = 0;
      while (cur && guard++ < 12) {
        parts.unshift(safeName(cur.name, '未命名文件夹'));
        cur = cur.parentId ? taskById[cur.parentId] : null;
      }
      return parts;
    };

    if (keysToExport.includes('images') && imgIds.size > 0) {
      // 一张图可能被多张卡片引用：按导出范围内第一张引用它的卡片决定归属文件夹
      const cardByImage = {};
      exportPoints.forEach(p => {
        [...(p.imageIds || []), ...(p.compositeImageIds || [])].forEach(id => {
          if (!cardByImage[id]) cardByImage[id] = p;
        });
      });
      for (const id of imgIds) {
        try {
          const rec = await dbGet('images', id);
          if (!rec) continue;
          if (rec.type === 'pdf_placeholder' && rec.pdfId) {
            pdfIds.add(rec.pdfId);
            continue;
          }
          const baseName = rec.name ? rec.name.replace(/\.[^.]+$/, '') : `图片_${id.slice(0, 6)}`;
          const fileName = `${baseName}_${id.slice(0, 4)}`;
          const card = cardByImage[id];
          const parts = card ? folderPathOf(card.taskId || card.chapterId) : [];
          const dirParts = parts.length ? parts : ['未归类'];
          const origDir = [...dirParts, '原图'].join('/');
          const annoDir = [...dirParts, '标注后图'].join('/');
          const imagePaths = {};
          const addImg = (kind, dir, suffix, blob) => {
            const rel = `${dir}/${fileName}_${suffix}.png`;
            imgFolder.file(rel, blob);
            imagePaths[kind] = `images/${rel}`;
          };
          const { originalBlob, annotatedBlob, strokeBlob, paperStrokeBlob } = rec;
          if (imageExportVersion === 'all') {
            if (originalBlob) addImg('original', origDir, 'original', originalBlob);
            if (annotatedBlob) addImg('annotated', annoDir, 'annotated', annotatedBlob);
          } else if (imageExportVersion === 'annotated') {
            if (annotatedBlob || originalBlob) addImg('annotated', annoDir, 'annotated', annotatedBlob || originalBlob);
          } else if (imageExportVersion === 'original') {
            if (originalBlob || annotatedBlob) addImg('original', origDir, 'original', originalBlob || annotatedBlob);
          }
          // 笔迹层与纸张笔迹层：只要存在就带（与 imageExportVersion 无关，因为它是“可重新编辑”的关键），随标注后图归档
          if (strokeBlob) addImg('stroke', annoDir, 'stroke', strokeBlob);
          if (paperStrokeBlob) addImg('paperstroke', annoDir, 'paperstroke', paperStrokeBlob);
          imagesMap[id] = {
            width: rec.width || 0, height: rec.height || 0, dpr: rec.dpr || 1,
            source: rec.source || 'unknown', createdAt: rec.createdAt || new Date().toISOString(),
            name: rec.name || '', group: rec.group || '',
            type: rec.type || 'image', pdfId: rec.pdfId || null, pdfName: rec.pdfName || '',
            folderPath: dirParts.join('/'), paths: imagePaths,
          };
          finalImgCount++;
        } catch (e) { console.warn('跳过损坏图片', id); }
      }
    }

    // 文档附件导出（PDF / DOC / ZIP / 图片占位图统一走 files）
    const filesMap = {};
    let finalFileCount = 0;

    // ---- PDF 本体：按「文件夹名 / 卡片名」归档到 pdfs/ 子目录，文件名不带 id 后缀 ----
    if (pdfIds.size > 0) {
      // 这份 PDF 归属：先看挂在哪个文件夹，再看被哪张卡片引用
      let mountRecords = [];
      try {
        mountRecords = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]')
          .filter(x => !x.deletedAt && x.pdfId && !excludedPdfIds.has(x.id))
          .filter(x => !hasScope || scopeFolderIds.has(x.folderId));
      } catch (e) { }
      const mountOf = {};
      mountRecords.forEach(m => { if (!mountOf[m.pdfId]) mountOf[m.pdfId] = m; });
      const cardOf = {};
      exportPoints.forEach(p => (p.pdfFiles || []).forEach(pdf => {
        if (pdf && pdf.id && !cardOf[pdf.id]) cardOf[pdf.id] = p;
      }));

      let pdfFileCount = 0;
      for (const fileId of pdfIds) {
        try {
          const rec = await dbGet('pdfs', fileId);
          if (!rec || !rec.blob) continue;
          const baseName = safeName(String(rec.name || '').replace(/\.pdf$/i, ''), `文档_${fileId.slice(0, 6)}`);

          // 目录与 images/ 口径一致：文件夹挂载 → 该文件夹路径；卡片附件 → 卡片所属文件夹路径；无归属 → 未归类
          let dirParts = ['未归类'];
          const mount = mountOf[fileId];
          const card = cardOf[fileId];
          if (mount) {
            const p = folderPathOf(mount.folderId);
            if (p.length) dirParts = p;
          } else if (card) {
            const p = folderPathOf(card.taskId || card.chapterId);
            if (p.length) dirParts = p;
          }

          const dir = pdfFolder.folder(dirParts.join('/'));
          let fileName = `${baseName}.pdf`;
          let counter = 1;
          while (dir.file(fileName)) { fileName = `${baseName} (${counter}).pdf`; counter++; }
          dir.file(fileName, rec.blob);

          const relPath = `${dirParts.join('/')}/${fileName}`;
          // 文件名不再带 id，导入端靠 meta.pdfsMap[*].path 反查
          pdfsMap[fileId] = {
            name: rec.name || `${baseName}.pdf`,
            createdAt: rec.createdAt || new Date().toISOString(),
            path: relPath,
          };
          pdfFileCount++;
          finalPdfCount++;
        } catch (e) { console.warn('跳过损坏PDF', fileId); }
      }
      console.log(`📕 PDF 导出：${pdfFileCount} 个，按文件夹/卡片归档`);
    }

    if (keysToExport.includes('files') && otherFileIds.size > 0) {
      const filesFolder = zip.folder('files');

      // DOC / ZIP / 其他（PDF 已在上面的 pdfs/ 里导出，这里不重复占空间）
      // 归属：与 images/ 一样按引用它的卡片所属文件夹路径归档
      const cardByFile = {};
      exportPoints.forEach(p => (p.attachments || []).forEach(a => {
        if (a && a.storedFileId && !cardByFile[a.storedFileId]) cardByFile[a.storedFileId] = p;
      }));
      const usedFileNames = new Set();
      for (const fileId of otherFileIds) {
        try {
          const rec = await dbGet('attachments', fileId);
          if (!rec || !rec.blob) continue;
          const ext = rec.ext || (rec.name ? '.' + rec.name.split('.').pop() : '');
          const baseName = safeName((rec.name || `附件_${fileId.slice(0, 6)}`).replace(/\.[^.]+$/, ''), '附件');
          const card = cardByFile[fileId];
          const p = card ? folderPathOf(card.taskId || card.chapterId) : [];
          const dirParts = p.length ? p : ['未归类'];
          const dir = filesFolder.folder(dirParts.join('/'));
          let fileName = `${baseName}_${fileId.slice(0, 4)}${ext}`;
          let counter = 1;
          while (usedFileNames.has(`${dirParts.join('/')}/${fileName}`)) {
            fileName = `${baseName}_${fileId.slice(0, 4)} (${counter++})${ext}`;
          }
          usedFileNames.add(`${dirParts.join('/')}/${fileName}`);
          filesMap[fileId] = {
            kind: rec.kind || 'file',
            name: rec.name || `附件${ext}`,
            ext,
            createdAt: rec.createdAt || new Date().toISOString(),
            path: `${dirParts.join('/')}/${fileName}`,
            outline: await (async () => {
              try { const m = await import('../utils/outlineStore.js'); return m.getOutline(fileId); } catch { return null; }
            })(),
          };
          dir.file(fileName, rec.blob);
          finalFileCount++;
        } catch (e) { console.warn('跳过损坏附件', fileId); }
      }
    }

    // 处理用户自定义上传的模板文件打包
    let templateFileName = null;
    if (exportStyles.templateFile) {
      templateFileName = exportStyles.templateFile.name;
      // 把用户上传的 PDF/DOC 放进 ZIP 根目录
      zip.file(`【附加模板】_${templateFileName}`, exportStyles.templateFile);

      // 加个说明文件，让用户解压时知道这是干嘛的
      zip.file('模板使用说明.txt', `您在此次导出中绑定了专属模板：${templateFileName}\n该文件已和您的复习数据一起打包，方便您在其它设备上使用。`);
    }

    const meta = {
      version: 14,   // 14：PDF/其它附件也统一按资料库文件夹树归档（pdfs/、files/ 层级与 images/ 一致，路径记入 pdfsMap[*].path / filesMap[*].path）；13：图片按资料库文件夹树归档到 images/文件夹/原图|标注后图/，路径记入 imagesMap[*].paths；12：PDF 按文件夹/卡片归档到 pdfs/ 子目录，文件名不再带 id（靠 pdfsMap[*].path 反查）；11：kg_custom_outlines；10：PDF 改放 pdfs/ + kg_folder_pdfs
      schemaVersion: Number(localStorage.getItem('kg_schema_version') || 1),
      exportedAt: new Date().toISOString(),
      modules: keysToExport,
      template: templateFileName,
      stats: { images: finalImgCount, pdfs: finalPdfCount, files: finalFileCount },
      localData,
      imagesMap,
      pdfsMap,
      filesMap,
    };
    zip.file('meta.json', JSON.stringify(meta, null, 2));

    // 内嵌 HTML 打印版
    if (keysToExport.includes('kg_points')) {
      // 如果传入了模板文件，我们把文件名传给 buildPrintHTML，以便在 HTML 顶部做展示
      const exportOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]').filter(o => !o.deletedAt);
      const htmlContent = await buildPrintHTML(exportTasks, exportChapters, exportPoints, fileNamePrefix, templateFileName, exportOutlines);
      zip.file(`${fileNamePrefix}_复习打印版.html`, htmlContent);
    }

    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    downloadBlob(blob, `资料复习全量包_${new Date().toISOString().slice(0, 10)}.zip`);

    // 同时留存一份到 IndexedDB，供"一键恢复上次备份"使用（不占 localStorage 配额）
    try {
      const { dbPut } = await import('../db.js');
      await dbPut('backups', {
        id: 'last_auto_backup',
        blob,
        name: `资料复习全量包_${new Date().toISOString().slice(0, 10)}.zip`,
        size: blob.size,
        savedAt: new Date().toISOString(),
        points: exportPoints.length
      });
    } catch (e) { console.warn('自动留存备份失败（不影响导出）', e); }

    return { ok: true };
  } catch (err) {
    console.error('导出详细错误:', err);
    // silent：供「导入前自动备份」这类后台调用使用，不弹窗、不打断主流程
    if (!(exportOpts && exportOpts.silent)) {
      toastError('导出失败: ' + (err.message || '未知错误'));
      alert('导出失败详情：\n' + err.stack);
    }
    return { ok: false, error: err };
  }
}

// ============ 抽离的公共函数：生成打印版 HTML ============
async function buildPrintHTML(exportTasks, exportChapters, exportPoints, fileNamePrefix, templateFileName = null, exportOutlines = []) {
  let htmlContent = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${fileNamePrefix} - 打印版</title><style>
    :root { --wb-blue: #5FA8C7; --wb-blue-2: #8ECAE6; --wb-blue-3: #B7D7E8; --wb-blue-4: #D6E8F2; --wb-yellow: #FFD166; --wb-outline: #B8860B; --wb-cgap: 5px; }
    body { font-family: 'PingFang SC', 'Microsoft YaHei', 'SimHei', sans-serif; line-height: 1.6; color: #000; max-width: 900px; margin: 0 auto; padding: 20px; }
    h1 { text-align: center; border-bottom: 2px solid #333; padding-bottom: 8px; }
    h2 { border-bottom: 2px solid var(--wb-blue-2); padding-bottom: 3px; margin-top: 22px; page-break-after: avoid; }
    h3 { color: #333; margin-top: 14px; page-break-after: avoid; }
    
    /* 知识点卡片：把所有内容包在一起 */
    .point { margin-bottom: 16px; padding: 8px; border: 1px solid #eee; border-left: 4px solid var(--wb-yellow); border-radius: 6px; page-break-inside: avoid; background: #fff; }
    .point-title { font-size: 16px; font-weight: bold; margin-bottom: 6px; color: #333; }
    .explanation { color: #333; font-size: 14px; margin-bottom: 8px; background: #f9f9f9; padding: 6px; border-radius: 4px; }

    /* 文件夹层级标题：越深字号越小、左边框越浅 */
    .folder-lv0 { border-left: 5px solid var(--wb-blue); padding-left: 8px; }
    .folder-lv1 { border-left: 4px solid var(--wb-blue-2); }
    .folder-lv2 { border-left: 3px solid var(--wb-blue-3); }
    .folder-lv3, .folder-lv4 { border-left: 2px solid var(--wb-blue-4); }

    /* 大纲分组标题 */
    .outline-title { color: var(--wb-outline); font-size: 15px; margin-top: 12px; page-break-after: avoid; }
    /* 标签（数据里若带 statusTags/tags 才显示） */
    .tags { margin: 2px 0 5px; }
    .tag { display: inline-block; font-size: 12px; color: var(--wb-blue); background: rgba(142,202,230,.12); border: 1px solid var(--wb-blue-2); border-radius: 10px; padding: 1px 8px; margin-right: 6px; }

    /* 附件相册网格 */
    .attachment-gallery { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .attachment-item { flex: 0 0 auto; max-width: 100%; border: 1px solid #ddd; border-radius: 4px; overflow: hidden; background: #fff; }
    .attachment-title { font-size: 12px; color: #555; text-align: center; padding: 4px; background: #f0f0f0; border-bottom: 1px solid #ddd; }
    .attachment-item img { max-width: 100%; max-height: 300px; object-fit: contain; display: block; }
    
    @media print { body { padding: 0; max-width: 100%; } }

    /* ===== 打印版内嵌编辑工具栏：打开 HTML 即可调整样式/颜色 ===== */
    #wb-edit-bar { position: sticky; top: 0; z-index: 9999; display: flex; flex-wrap: wrap; gap: 2px; align-items: center; padding: 3px 5px; margin: -20px -20px 16px; background: #eef6fb; border-bottom: 1px solid #cfe6f2; }
    #wb-edit-bar button, #wb-edit-bar select { height: 20px; min-height: 20px; font-size: 11px; border: 1px solid #bcdcec; background: #fff; color: #2b6f92; border-radius: 4px; padding: 0 4px; cursor: pointer; }
    #wb-edit-bar button:hover { background: #dff0f9; }
    #wb-edit-bar .wb-danger { color: #d63031; border-color: #e6b8b8; }
    #wb-edit-bar .wb-save { background: #69b7a5; color: #fff; border-color: #69b7a5; font-weight: 600; padding: 0 6px; }
    #wb-edit-bar .wb-sep { width: 1px; height: 14px; background: #cfe0ea; margin: 0 1px; }
    #wb-edit-bar label { display: inline-flex; align-items: center; gap: 1px; font-size: 11px; color: #2b6f92; white-space: nowrap; }
    #wb-edit-bar input[type=color] { width: 18px; height: 20px; padding: 0; border: 1px solid #bcdcec; border-radius: 4px; background: #fff; cursor: pointer; }
    #wb-edit-bar input[type=checkbox] { width: 12px; height: 12px; margin: 0; vertical-align: middle; cursor: pointer; accent-color: #2b6f92; }
    #wb-edit-bar input[type=number] { width: 28px; height: 20px; font-size: 11px; border: 1px solid #bcdcec; border-radius: 4px; background: #fff; color: #2b6f92; padding: 0; }
    #wb-edit-bar input[type=number]::-webkit-inner-spin-button, #wb-edit-bar input[type=number]::-webkit-outer-spin-button { opacity: 1; margin: 0; }
    #wb-doc { outline: none; }
    ${GRAPH_EXPORT_CSS}
    /* 一键紧凑排版：间距由工具栏「紧凑度」(--wb-cgap，默认5px) 统一驱动，数字越小越紧 */
    #wb-doc.wb-compact .point { margin-bottom: var(--wb-cgap) !important; padding: calc(var(--wb-cgap) * 0.8) calc(var(--wb-cgap) * 1.2) !important; }
    #wb-doc.wb-compact .point-title { margin-bottom: calc(var(--wb-cgap) * 0.5) !important; }
    #wb-doc.wb-compact .explanation { margin-bottom: calc(var(--wb-cgap) * 0.7) !important; padding: calc(var(--wb-cgap) * 0.5) calc(var(--wb-cgap) * 0.8) !important; }
    #wb-doc.wb-compact h1 { padding-bottom: calc(var(--wb-cgap) * 0.7) !important; }
    #wb-doc.wb-compact h2 { margin-top: calc(var(--wb-cgap) * 1.4) !important; padding-bottom: 1px !important; }
    #wb-doc.wb-compact h3, #wb-doc.wb-compact .outline-title { margin-top: calc(var(--wb-cgap) * 0.7) !important; }
    #wb-doc.wb-compact .tags { margin: 1px 0 calc(var(--wb-cgap) * 0.5) !important; }
    #wb-doc.wb-compact .attachment-gallery { gap: calc(var(--wb-cgap) * 0.8) !important; margin-top: calc(var(--wb-cgap) * 0.5) !important; }
    #wb-compact-btn.wb-on { background: #dff0f9 !important; border-color: #69b7a5 !important; font-weight: 600; }
    @media print {
      @page { margin: 12mm; }
      html, body { padding: 0 !important; margin: 0 !important; max-width: 100% !important; background: #fff !important; }
      #wb-edit-bar, #wb-edit-bar * { display: none !important; }
      #wb-doc { outline: none !important; }
      .point, .attachment-item { page-break-inside: avoid; }
    }
  </style></head><body>\n`;

  // 工具栏（复制/下载/剪切/加粗/荧光/文字色/标记色/对齐/撤销重做/清空/字号/行距/保存）
  htmlContent += `<div id="wb-edit-bar">
    <button type="button" data-cmd="copy" title="复制选中内容">📋</button>
    <label title="勾选：连样式一起复制（粘到 Word 保留配色排版）；不勾选：只复制普通内容"><input type="checkbox" id="wb-copy-style" checked>带样式</label>
    <button type="button" data-cmd="download" title="下载 HTML">💾</button>
    <button type="button" data-cmd="cut" title="剪切选中内容">✂</button>
    <span class="wb-sep"></span>
    <button type="button" data-cmd="bold" title="加粗"><b>B</b></button>
    <button type="button" data-cmd="hilite" title="荧光标记（用右侧标记色）">🖍</button>
    <label title="文字颜色">🅰<input type="color" id="wb-fg" value="#333333"></label>
    <label title="荧光标记颜色">🎨<input type="color" id="wb-hl" value="#FFF176"></label>
    <label title="文件夹主题：标题分隔线/文件夹层级/标签统一调色">🔵<input type="color" id="wb-blue-theme" value="#5FA8C7"></label>
    <label title="卡片主题：卡片左边框/大纲标题统一调色">🟡<input type="color" id="wb-yellow-theme" value="#FFD166"></label>
    <span class="wb-sep"></span>
    <button type="button" data-cmd="justifyLeft" title="左对齐">◧</button>
    <button type="button" data-cmd="justifyCenter" title="居中对齐">◫</button>
    <button type="button" data-cmd="justifyRight" title="右对齐">◨</button>
    <span class="wb-sep"></span>
    <button type="button" data-cmd="undo" title="撤销">↶</button>
    <button type="button" data-cmd="redo" title="重做">↷</button>
    <button type="button" data-cmd="clear" class="wb-danger" title="清空">🗑 清空</button>
    <button type="button" data-cmd="help" title="说明">?</button>
    <button type="button" id="wb-compact-btn" data-cmd="compact" title="一键紧凑排版：缩短卡片间距、标题间距（再点恢复）">📐 紧凑</button>
    <label title="紧凑度：数字越小越紧凑（默认5，开紧凑后即时生效）">紧凑度<input type="number" id="wb-cgap" value="5" min="0" max="40" step="1"></label>
    <span class="wb-sep"></span>
    <select id="wb-fs" title="字号：显示当前光标处的字号；选中文字可统一修改；选「清空样式」恢复默认">
      <option value="" selected></option>
      <option value="__clear__">🧹 清空样式</option>
      <option>18</option><option>20</option><option>22</option><option>24</option>
      <option>26</option><option>28</option><option>30</option><option>32</option>
      <option>36</option><option>40</option>
    </select>
    <select id="wb-lh" title="行距：显示当前光标处的行距；选中文字可统一修改；选「清空样式」恢复默认">
      <option value="" selected></option>
      <option value="__clear__">🧹 清空样式</option>
      <option>1.0</option><option>1.2</option><option>1.4</option>
      <option>1.6</option><option>1.8</option><option>2.0</option><option>2.2</option>
    </select>
    <span id="wb-align" style="font-size:12px;color:#2b6f92">对齐左</span>
    <button type="button" data-cmd="save" class="wb-save" title="保存并返回">✅ 保存并返回</button>
  </div>
  <div id="wb-doc" contenteditable="true">
`;

  htmlContent += `<h1>${fileNamePrefix} - 复习资料</h1>\n`;

  // 如果有模板文件，在标题下方插入一个提示框
  if (templateFileName) {
    htmlContent += `<div style="padding: 12px; margin-bottom: 20px; background: #f0f8ff; border-left: 4px solid #5FA8C7; border-radius: 4px; page-break-inside: avoid;">
      <strong style="color: #5FA8C7;">📎 当前排版样式提取自模板：</strong> ${templateFileName}<br>
      <span style="font-size: 12px; color: #666;">（原文件已随 ZIP 包一同保存，如遇排版差异，请以原模板为准）</span>
    </div>`;
  }

  // ---- 卡片按 order 排序（用户存的 order 才是真实顺序，不能依赖 localStorage 物理顺序）----
  const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0);

  // ---- 渲染单张卡片（解释 + 标签 + 图片/PDF）----
  const renderPointCard = async (p) => {
    htmlContent += `<div class="point">`;
    htmlContent += `<div class="point-title">${window.parseLinks ? window.parseLinks(p.content) : p.content}</div>`;

    const safeExplain = await hydrateForExport(p.explanation || '');
    if (safeExplain) {
      htmlContent += `<div class="explanation">${safeExplain.replace(/\n/g, '<br>')}</div>`;
    }

    // 标签：数据里若带 statusTags/tags 才显示（当前数据无标签字段则不显示）
    const tags = p.statusTags || p.tags || [];
    if (Array.isArray(tags) && tags.length > 0) {
      htmlContent += `<div class="tags">` + tags.map(g => {
        const label = typeof g === 'string' ? g : (g && (g.text || g.name || g.label)) || '';
        return label ? `<span class="tag">${label}</span>` : '';
      }).join('') + `</div>`;
    }

    const allImageIds = [...(p.imageIds || []), ...(p.compositeImageIds || [])];
    if (allImageIds.length > 0) {
      htmlContent += `<div class="attachment-gallery">`;
      for (const imgId of allImageIds) {
        const rec = await dbGet('images', imgId);
        if (!rec) continue;
        if (rec.type === 'pdf_placeholder' && rec.pdfId) {
          const pdfRec = await dbGet('pdfs', rec.pdfId);
          if (pdfRec && pdfRec.blob) {
            try {
              const buf = await pdfRec.blob.arrayBuffer();
              const pdfjs = await window.pdfjsLib.getDocument({ data: buf }).promise;
              const page = await pdfjs.getPage(1);
              const vp = page.getViewport({ scale: 1.0 });
              const canvas = document.createElement('canvas');
              canvas.width = vp.width; canvas.height = vp.height;
              await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
              const base64 = canvas.toDataURL('image/jpeg', 0.85);
              htmlContent += `<div class="attachment-item">
                <div class="attachment-title">📄 ${rec.pdfName || 'PDF'}</div>
                <img src="${base64}">
              </div>`;
            } catch (e) { console.warn('PDF转图失败', e); }
          }
        } else if (rec.annotatedBlob || rec.originalBlob) {
          const blob = rec.annotatedBlob || rec.originalBlob;
          const base64 = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.readAsDataURL(blob);
          });
          htmlContent += `<div class="attachment-item">
            <div class="attachment-title">🖼 图片</div>
            <img src="${base64}">
          </div>`;
        }
      }
      htmlContent += `</div>`;
    }
    htmlContent += `</div>\n`;
  };

  // ---- 建文件夹树（按 parentId 分层，避免同一名字打两次；章节层已废弃，不再用 exportChapters 当标题）----
  const taskById = new Map(exportTasks.map(t => [t.id, t]));
  const childrenOf = new Map();
  exportTasks.forEach(t => {
    const pid = t.parentId || '__root__';
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(t);
  });
  childrenOf.forEach(arr => arr.sort(byOrder));

  // ---- 卡片按所属文件夹分组并按 order 排序 ----
  const pointsByFolder = new Map();
  exportPoints.forEach(p => {
    const fid = p.taskId || p.chapterId;
    if (!pointsByFolder.has(fid)) pointsByFolder.set(fid, []);
    pointsByFolder.get(fid).push(p);
  });
  pointsByFolder.forEach(arr => arr.sort(byOrder));

  // ---- 大纲：按 taskId 归属，按 parentId 分层 ----
  const outlines = (exportOutlines || []).filter(o => o && o.showOnList !== false);
  const outlinesByFolder = new Map();
  outlines.forEach(o => {
    const fid = o.taskId || '__none__';
    if (!outlinesByFolder.has(fid)) outlinesByFolder.set(fid, []);
    outlinesByFolder.get(fid).push(o);
  });

  // 取一个大纲实际链接到的卡片（start/end 之间按 order 取，或直接 cardIds）
  const outlineCardIds = (o, folderPts) => {
    const ids = new Set();
    (o.links || []).forEach(l => {
      if (l.cardIds && Array.isArray(l.cardIds)) {
        l.cardIds.forEach(id => ids.add(id));
      } else {
        const sIdx = folderPts.findIndex(p => p.id === l.startId);
        const eIdx = folderPts.findIndex(p => p.id === l.endId);
        if (sIdx >= 0 && eIdx >= sIdx) {
          for (let i = sIdx; i <= eIdx; i++) ids.add(folderPts[i].id);
        } else if (l.startId) ids.add(l.startId);
        if (l.endId) ids.add(l.endId);
      }
    });
    return ids;
  };

  // 递归渲染某文件夹：先大纲树（按大纲顺序排卡片），再未归入大纲的游离卡片，最后子文件夹
  const printedPointIds = new Set();
  const renderFolder = async (folder, depth) => {
    // 层级字号区分：顶级最大，每深一级递减（h2 基准 20px，每级 -2px，最小 14px）+ 缩进
    const h2Size = Math.max(14, 20 - depth * 2);
    const h2Indent = depth * 18;
    htmlContent += `<h2 class="folder-lv${Math.min(depth, 4)}" style="font-size:${h2Size}px;padding-left:${h2Indent + 8}px">${folder.name}</h2>\n`;
    const folderPts = pointsByFolder.get(folder.id) || [];
    const myOutlines = outlinesByFolder.get(folder.id) || [];
    const childOutlineMap = new Map();
    myOutlines.forEach(o => {
      const pid = o.parentId || o.parentOutlineId || '__root__';
      if (!childOutlineMap.has(pid)) childOutlineMap.set(pid, []);
      childOutlineMap.get(pid).push(o);
    });

    const renderOutline = async (o, oDepth) => {
      const indent = oDepth * 16;
      htmlContent += `<h3 class="outline-title" style="padding-left:${indent}px">${o.text || '未命名大纲'}</h3>\n`;
      const ids = outlineCardIds(o, folderPts);
      const ordered = folderPts.filter(p => ids.has(p.id));
      for (const p of ordered) {
        if (printedPointIds.has(p.id)) continue;
        printedPointIds.add(p.id);
        await renderPointCard(p);
      }
      for (const kid of (childOutlineMap.get(o.id) || [])) await renderOutline(kid, oDepth + 1);
    };

    for (const rootO of (childOutlineMap.get('__root__') || [])) await renderOutline(rootO, 0);

    // 游离卡片（不属于任何大纲），按 order
    const loose = folderPts.filter(p => !printedPointIds.has(p.id));
    if (loose.length > 0) {
      htmlContent += `<h3 class="outline-title">（未归入大纲）</h3>\n`;
      for (const p of loose) {
        if (printedPointIds.has(p.id)) continue;
        printedPointIds.add(p.id);
        await renderPointCard(p);
      }
    }

    for (const sub of (childrenOf.get(folder.id) || [])) await renderFolder(sub, depth + 1);
  };

  for (const rootFolder of (childrenOf.get('__root__') || [])) await renderFolder(rootFolder, 0);

  htmlContent += `</div>
<script>
(function(){
  var doc = document.getElementById('wb-doc');
  var bar = document.getElementById('wb-edit-bar');
  if (!doc || !bar) return;
  var fsSel = document.getElementById('wb-fs');
  var lhSel = document.getElementById('wb-lh');
  var alignLbl = document.getElementById('wb-align');
  var fgInput = document.getElementById('wb-fg');
  var hlInput = document.getElementById('wb-hl');
  var blueTheme = document.getElementById('wb-blue-theme');
  var yellowTheme = document.getElementById('wb-yellow-theme');
  var cgapInput = document.getElementById('wb-cgap');
  var copyStyleChk = document.getElementById('wb-copy-style');
  var lastRange = null;
  var baseFs = 26;

  // 自定义撤销/重做：原生 execCommand 的 undo 栈只管富文本动作，管不到颜色主题/字号/行距/紧凑度
  // 这些改 style/class 的操作。这里用整份文档快照，让所有编辑步骤都能前进/撤退。
  var undoStack = [];
  var redoStack = [];
  var MAX_HISTORY = 100;
  function snapshot() {
    return { html: doc.innerHTML, style: doc.getAttribute('style') || '', cls: doc.className };
  }
  function applySnapshot(s) {
    doc.innerHTML = s.html;
    if (s.style) doc.setAttribute('style', s.style); else doc.removeAttribute('style');
    doc.className = s.cls;
    syncToolbar();
    lastRange = null;
    try { doc.focus(); } catch (e) {}
    setTimeout(syncStyleIndicators, 0);
  }
  function record() {
    undoStack.push(snapshot());
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
  }
  function doUndo() {
    if (!undoStack.length) { alert('没有可撤销的操作'); return; }
    redoStack.push(snapshot());
    applySnapshot(undoStack.pop());
  }
  function doRedo() {
    if (!redoStack.length) { alert('没有可重做的操作'); return; }
    undoStack.push(snapshot());
    applySnapshot(redoStack.pop());
  }
  // 撤销/重做后把工具栏控件同步回文档当前状态
  function syncToolbar() {
    var st = doc.style;
    var blue = st.getPropertyValue('--wb-blue');
    if (blue && blue.charAt(0) === '#') { try { blueTheme.value = blue; } catch (e) {} }
    var yellow = st.getPropertyValue('--wb-yellow');
    if (yellow && yellow.charAt(0) === '#') { try { yellowTheme.value = yellow; } catch (e) {} }
    var cg = st.getPropertyValue('--wb-cgap');
    if (cg) cgapInput.value = parseInt(cg, 10) || 0;
    var compact = doc.classList.contains('wb-compact');
    var cb = document.getElementById('wb-compact-btn');
    if (cb) { cb.classList.toggle('wb-on', compact); cb.textContent = compact ? '📐 恢复间距' : '📐 紧凑'; }
  }
  // 取色器/数字框拖动时 input 连续触发，用防抖把一次调整合并成一步历史
  var debounceTimer = null;
  function recordDebounced() {
    if (debounceTimer) return;
    record();
    debounceTimer = setTimeout(function () { debounceTimer = null; }, 500);
  }

  // 记住用户选中的文本区间：只对"作用于选区"的按钮阻止默认以保住选区；
  // select / 颜色输入 / 下载清空等按钮不能阻止，否则下拉框打不开。
  bar.addEventListener('mousedown', function (e) {
    var b = e.target.closest('button[data-cmd]');
    if (!b) return;
    var c = b.getAttribute('data-cmd');
    if (c === 'bold' || c === 'hilite' || c === 'forecolor' || c === 'justifyLeft' || c === 'justifyCenter' || c === 'justifyRight') e.preventDefault();
  });
  document.addEventListener('selectionchange', function () {
    var s = window.getSelection();
    // 只在选区非空时记住：点字号/行距下拉会让选区瞬间塌陷，若用它覆盖会误判成"没选中文字"，导致字号改不动
    if (s && s.rangeCount && !s.isCollapsed && doc.contains(s.anchorNode)) lastRange = s.getRangeAt(0).cloneRange();
    syncStyleIndicators();
  });

  // 让字号/行距下拉实时显示光标所在处的样式；选区跨了多种值则显示空白
  function setSelValue(sel, val) {
    if (val === null) { sel.value = ''; return; }
    var str = String(val);
    // 已有完全匹配的选项就选它
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === str) { sel.selectedIndex = i; return; }
    }
    // 没有匹配（如正文 14px）：临时插一个选项显示真实值，并保留为可选
    var opt = document.createElement('option');
    opt.value = str; opt.textContent = str; opt.setAttribute('data-auto', '1');
    // 清掉上一个自动项，避免堆积
    for (var j = sel.options.length - 1; j >= 0; j--) {
      if (sel.options[j].getAttribute('data-auto') === '1') sel.remove(j);
    }
    // 按数值插到有序位置
    var num = parseFloat(str), inserted = false;
    for (var k = 1; k < sel.options.length; k++) {
      if (sel.options[k].value !== '' && parseFloat(sel.options[k].value) > num) { sel.insertBefore(opt, sel.options[k]); inserted = true; break; }
    }
    if (!inserted) sel.appendChild(opt);
    sel.value = str;
  }
  function readFsLh(el) {
    var cs = window.getComputedStyle(el);
    var fs = Math.round(parseFloat(cs.fontSize));
    var lhPx = parseFloat(cs.lineHeight);
    var lh = null;
    if (fs && lhPx && cs.lineHeight.indexOf('px') >= 0) lh = Math.round((lhPx / fs) * 10) / 10;
    return { fs: isNaN(fs) ? null : fs, lh: lh };
  }
  // 收集选区覆盖的所有元素，判断字号/行距是否单一
  function collectRangeStyles(range) {
    var els = [];
    var fragNodes = [];
    try { fragNodes = range.cloneContents().querySelectorAll('*'); } catch (e) {}
    // cloneContents 的节点取不到计算样式，改用真实文档里与选区相交的元素
    var walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT, null, false);
    var node;
    while ((node = walker.nextNode())) {
      try { if (range.intersectsNode(node)) els.push(node); } catch (e) {}
    }
    if (!els.length) {
      var n = range.startContainer;
      if (n.nodeType === 3) n = n.parentElement;
      if (n) els = [n];
    }
    return els;
  }
  function syncStyleIndicators() {
    // 正在操作字号/行距下拉时不要回填，避免选到一半值被改跳
    var ae = document.activeElement;
    if (ae === fsSel || ae === lhSel) return;
    var s = window.getSelection();
    if (!s || !s.rangeCount || !doc.contains(s.anchorNode)) return;
    var range = s.getRangeAt(0);
    var els;
    if (s.isCollapsed) {
      var n = range.startContainer;
      if (n.nodeType === 3) n = n.parentElement;
      if (!n) return;
      els = [n];
    } else {
      els = collectRangeStyles(range);
    }
    var fsSet = {}, lhSet = {}, fsCount = 0, lhCount = 0;
    els.forEach(function (el) {
      var v = readFsLh(el);
      if (v.fs != null && !(v.fs in fsSet)) { fsSet[v.fs] = 1; fsCount++; }
      if (v.lh != null && !(v.lh in lhSet)) { lhSet[v.lh] = 1; lhCount++; }
    });
    setSelValue(fsSel, fsCount === 1 ? Object.keys(fsSet)[0] : null);
    setSelValue(lhSel, lhCount === 1 ? Object.keys(lhSet)[0] : null);
  }
  function restoreSel() {
    var s = window.getSelection();
    s.removeAllRanges();
    if (lastRange) s.addRange(lastRange);
    else { var r = document.createRange(); r.selectNodeContents(doc); s.addRange(r); }
  }
  function exec(cmd, val) {
    record(); // 每步编辑前存快照，保证撤销/重做覆盖所有步骤
    doc.focus(); restoreSel();
    try { document.execCommand('styleWithCSS', false, true); document.execCommand(cmd, false, val); } catch (e) {}
    syncAlign();
  }
  function syncAlign() {
    var a = '左';
    try {
      if (document.queryCommandState('justifyCenter')) a = '中';
      else if (document.queryCommandState('justifyRight')) a = '右';
    } catch (e) {}
    alignLbl.textContent = '对齐' + a;
  }

  bar.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-cmd]');
    if (!b) return;
    var cmd = b.getAttribute('data-cmd');
    if (cmd === 'copy') {
      doc.focus(); restoreSel();
      var withStyle = !!(copyStyleChk && copyStyleChk.checked);
      try { document.execCommand('copy'); alert(withStyle ? '已复制（含完整样式），可直接粘贴到 Word' : '已复制（纯文字，不含样式）'); } catch (err) { alert('复制失败，请手动选择内容'); }
    } else if (cmd === 'cut') {
      exec('cut');
    } else if (cmd === 'download' || cmd === 'save') {
      var full = '<!DOCTYPE html>\\n' + document.documentElement.outerHTML;
      var fname = (document.title || '复习资料') + '_已编辑.html';
      var markSaved = function () { if (cmd === 'save') { var t = b.textContent; b.textContent = '✅ 已保存'; setTimeout(function () { b.textContent = t; }, 1500); } };
      var fallbackDownload = function () {
        var blob = new Blob([full], { type: 'text/html;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = fname;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        markSaved();
      };
      // 优先弹「另存为」让用户自己选路径；不支持/取消时回退到默认下载
      if (window.showSaveFilePicker) {
        window.showSaveFilePicker({
          suggestedName: fname,
          types: [{ description: 'HTML 网页', accept: { 'text/html': ['.html', '.htm'] } }]
        }).then(function (handle) {
          return handle.createWritable().then(function (w) { return w.write(full).then(function () { return w.close(); }); });
        }).then(markSaved).catch(function (err) {
          if (err && err.name === 'AbortError') return; // 用户主动取消，不重复下载
          fallbackDownload();
        });
      } else {
        fallbackDownload();
      }
    } else if (cmd === 'bold') exec('bold');
    else if (cmd === 'hilite') exec('hiliteColor', hlInput.value);
    else if (cmd === 'forecolor') exec('foreColor', fgInput.value);
    else if (cmd === 'justifyLeft') exec('justifyLeft');
    else if (cmd === 'justifyCenter') exec('justifyCenter');
    else if (cmd === 'justifyRight') exec('justifyRight');
    else if (cmd === 'undo') doUndo();
    else if (cmd === 'redo') doRedo();
    else if (cmd === 'clear') {
      if (confirm('⚠️ 确定要清空当前预览里的所有内容吗？')) { record(); doc.innerHTML = '<h1>新文档</h1><p>在这里开始输入内容...</p>'; }
    } else if (cmd === 'compact') {
      record();
      var on = doc.classList.toggle('wb-compact');
      b.classList.toggle('wb-on', on);
      b.textContent = on ? '📐 恢复间距' : '📐 紧凑';
    } else if (cmd === 'help') {
      alert('使用说明：\\n1. 先选中文字，再点 B（加粗）/ 🖍（荧光）/ 对齐按钮；\\n2. 🅰 文字色，🎨 荧光色，🔵 文件夹主题，🟡 卡片主题（统一改全篇配色）；\\n3. 字号、行距：先选中文字再选，只作用于选区（不选中会提示）；\\n4. 📐 紧凑：缩短卡片/标题间距，旁边「紧凑度」数字可自调，越小越紧（再点紧凑恢复）；\\n5. 📋 复制旁的「带样式」勾选：勾选=连配色排版一起复制（粘 Word 保留样式），不勾选=纯文字；\\n6. 改好后点「✅ 保存并返回」下载编辑后的 HTML。');
    }
  });

  // 取当前有效选区（没选中就提示并返回 null）
  function getSelRange(tip) {
    if (!lastRange || lastRange.collapsed || !doc.contains(lastRange.commonAncestorContainer)) {
      alert(tip);
      return null;
    }
    doc.focus();
    var sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(lastRange);
    var range = sel.getRangeAt(0);
    return doc.contains(range.commonAncestorContainer) ? range : null;
  }
  // 字号：包住选中的文字，只对选区生效
  function applyFont(value) {
    var range = getSelRange('请先选中要调整的文字，再改字号（不选中则不影响全文）');
    if (!range) return;
    record();
    var span = doc.createElement('span');
    span.style.fontSize = value;
    try {
      span.appendChild(range.extractContents());
      range.insertNode(span);
      var sel = window.getSelection();
      var nr = doc.createRange(); nr.selectNodeContents(span);
      sel.removeAllRanges(); sel.addRange(nr);
      lastRange = nr.cloneRange();
    } catch (e) {}
    syncAlign();
  }
  // 行距：line-height 设在 inline span 上单行文字看不出变化，必须作用到选区所在的块级元素（段落/标题）
  function applyLineHeight(value) {
    var range = getSelRange('请先选中要调整的文字，再改行距（不选中则不影响全文）');
    if (!range) return;
    record();
    var node = range.startContainer;
    if (node.nodeType === 3) node = node.parentElement;
    // 从选区起点向上找到最近的块级元素
    var block = null;
    while (node && node !== doc) {
      var tag = (node.tagName || '').toUpperCase();
      if (/^(P|DIV|H1|H2|H3|H4|H5|H6|LI|BLOCKQUOTE|SECTION|SPAN)$/.test(tag)) {
        // 跳过纯 inline 的 span，继续往上找真正的块
        if (tag !== 'SPAN') { block = node; break; }
      }
      node = node.parentElement;
    }
    if (!block) block = doc;
    var targets = [];
    // 选区跨越多个块时，一并调整起始块到结束块之间的同层块
    var endNode = range.endContainer;
    if (endNode.nodeType === 3) endNode = endNode.parentElement;
    var endBlock = endNode;
    while (endBlock && endBlock !== doc && !/^(P|DIV|H1|H2|H3|H4|H5|H6|LI|BLOCKQUOTE|SECTION)$/.test((endBlock.tagName || '').toUpperCase())) endBlock = endBlock.parentElement;
    if (block === endBlock || !endBlock) targets = [block];
    else {
      var all = Array.prototype.slice.call(doc.querySelectorAll('p,div,h1,h2,h3,h4,h5,h6,li,blockquote,section'));
      var si = all.indexOf(block), ei = all.indexOf(endBlock);
      if (si >= 0 && ei >= si) targets = all.slice(si, ei + 1);
      else targets = [block];
    }
    targets.forEach(function (b) { b.style.lineHeight = value; });
    syncAlign();
  }
  // 彻底清空样式：去掉行内 style，并解包工具栏生成的纯样式包裹标签，恢复最初的干净文字。
  // 有选区只清选区涉及的元素；无选区清全文。
  function clearStyles() {
    record();
    var s = window.getSelection();
    var els;
    if (lastRange && !lastRange.collapsed && doc.contains(lastRange.commonAncestorContainer)) {
      els = [];
      var walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT, null, false);
      var node;
      while ((node = walker.nextNode())) {
        try { if (lastRange.intersectsNode(node)) els.push(node); } catch (e) {}
      }
    } else {
      els = Array.prototype.slice.call(doc.querySelectorAll('*'));
    }
    // 先去掉所有行内样式（字号/行距/颜色/对齐等）
    els.forEach(function (el) { el.removeAttribute('style'); });
    // 解包纯样式包裹标签：font / span 这类只为带样式而生，清掉后把内容提升出来
    var WRAP = /^(FONT|SPAN)$/;
    var wraps = els.filter(function (el) { return WRAP.test(el.tagName || ''); });
    // 由深到浅解包，避免嵌套时漏掉
    wraps.sort(function (a, b) {
      var da = 0, na = a; while (na && na !== doc) { da++; na = na.parentElement; }
      var db = 0, nb = b; while (nb && nb !== doc) { db++; nb = nb.parentElement; }
      return db - da;
    });
    wraps.forEach(function (el) {
      if (!el.parentNode) return;
      try {
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.parentNode.removeChild(el);
      } catch (e) {}
    });
    lastRange = null;
    syncAlign();
    setTimeout(syncStyleIndicators, 0);
  }
  fsSel.addEventListener('change', function () {
    if (fsSel.value === '__clear__') { clearStyles(); return; }
    applyFont((Number(fsSel.value) || 26) + 'px');
  });
  lhSel.addEventListener('change', function () {
    if (lhSel.value === '__clear__') { clearStyles(); return; }
    applyLineHeight(lhSel.value);
  });
  fgInput.addEventListener('change', function () { exec('foreColor', fgInput.value); });
  hlInput.addEventListener('change', function () { exec('hiliteColor', hlInput.value); });

  // 文件夹主题生成一个由深到浅的阶梯，统一驱动标题分隔线/文件夹层级/标签
  function wbTint(hex, ratio) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    r = Math.round(r + (255 - r) * ratio); g = Math.round(g + (255 - g) * ratio); b = Math.round(b + (255 - b) * ratio);
    return '#' + [r, g, b].map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  blueTheme.addEventListener('input', function () {
    recordDebounced();
    var c = blueTheme.value;
    doc.style.setProperty('--wb-blue', c);
    doc.style.setProperty('--wb-blue-2', wbTint(c, 0.25));
    doc.style.setProperty('--wb-blue-3', wbTint(c, 0.5));
    doc.style.setProperty('--wb-blue-4', wbTint(c, 0.72));
  });
  yellowTheme.addEventListener('input', function () { recordDebounced(); doc.style.setProperty('--wb-yellow', yellowTheme.value); });
  cgapInput.addEventListener('input', function () {
    if (cgapInput.value === '' || Number(cgapInput.value) < 0) return;
    recordDebounced();
    doc.style.setProperty('--wb-cgap', cgapInput.value + 'px');
  });

  // 复制时把"计算后的样式"全部内联到选区 HTML，粘到 Word 能完整保留排版/颜色/间距。
  // Word 不认 <style> 里的类选择器，只认元素上的 style，所以必须内联。
  function inlineStylesForCopy(root) {
    // 关键：cloneContents  cloned 节点是游离的，getComputedStyle 不会套用页面 <style>/CSS 变量，
    // 会拿到浏览器默认值（边框/背景/层级色全丢）。必须临时挂到文档里再取计算样式。
    var holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;';
    holder.appendChild(root);
    doc.appendChild(holder);
    var els = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    els.forEach(function (el) {
      if (el.nodeType !== 1) return;
      var cs = window.getComputedStyle(el);
      var css = '';
      // 针对 Word 优化的内联清单：只带 Word 能正确渲染、且对配色/层次关键的属性。
      // 刻意不带：background-color（Word 里变一块块底色，且会覆盖用户用 🎨 设的荧光高亮）、
      // padding（Word 里造成怪异缩进）、line-height（Word 里偏大）、
      // letter-spacing/vertical-align/text-indent（Word 支持差）、margin 左右（避免横向缩进）。
      // 保留：字体/字号/字重/文字色/对齐 + 上下 margin（段落间距）+ 四边框（蓝色层级线、黄色卡片线）。
      var props = ['font-family','font-size','font-weight','font-style','color',
        'text-align','text-decoration',
        'margin-top','margin-bottom'];
      props.forEach(function (p) {
        var v = cs.getPropertyValue(p);
        if (v) css += p + ':' + v + ';';
      });
      // 边框：getPropertyValue('border-left') 这类简写多数浏览器返回空，要用四个方向的长属性拼出简写，
      // Word 才认。只在有实际边框（style 非 none 且宽度>0）时写入。
      ['top', 'right', 'bottom', 'left'].forEach(function (side) {
        var w = cs.getPropertyValue('border-' + side + '-width');
        var st = cs.getPropertyValue('border-' + side + '-style');
        var c = cs.getPropertyValue('border-' + side + '-color');
        if (st && st !== 'none' && parseFloat(w) > 0) css += 'border-' + side + ':' + w + ' ' + st + ' ' + c + ';';
      });
      el.setAttribute('style', (el.getAttribute('style') || '') + css);
      // 高亮/用户内联样式保留在前面，页面计算样式补在后面即可覆盖类选择器
      if (el.id === 'wb-doc') el.removeAttribute('id');
    });
    var html = root.innerHTML;
    var text = root.textContent;
    doc.removeChild(holder);
    return { html: html, text: text };
  }
  doc.addEventListener('copy', function (e) {
    if (!e.clipboardData) return;
    if (copyStyleChk && !copyStyleChk.checked) return; // 未勾选「带样式」：交回浏览器默认复制（纯文字）
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return; // 交给默认行为
    var frag = sel.getRangeAt(0).cloneContents();
    var wrap = document.createElement('div');
    wrap.appendChild(frag);
    var out = inlineStylesForCopy(wrap);
    try {
      e.clipboardData.setData('text/html', out.html);
      e.clipboardData.setData('text/plain', out.text);
      e.preventDefault();
    } catch (err) {}
  });
})();
</script></body></html>`;
  return htmlContent;
}

// ============ 统一下载封装 ============
async function downloadBlob(blob, filename) {
  if (window.showSaveFilePicker) {
    try {
      const ext = filename.split('.').pop().toLowerCase();
      let acceptType = 'application/octet-stream';
      if (ext === 'json') acceptType = 'application/json';
      if (ext === 'md') acceptType = 'text/markdown';
      if (ext === 'txt') acceptType = 'text/plain';
      if (ext === 'html') acceptType = 'text/html';
      if (ext === 'zip') acceptType = 'application/zip';
      if (ext === 'pdf') acceptType = 'application/pdf';

      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: '导出文件', accept: { [acceptType]: ['.' + ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      toastSuccess('文件已保存');
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename; //这里绝对忠实于传入的文件名，不会乱改后缀
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 2000);
  toastSuccess('已开始下载');
}

// ============ 一键备份：先弹可编辑预览（工具栏+调色），确认后再全量导出并留存 ============
async function doQuickBackupExport(opts = {}) {
  const silent = !!(opts && opts.silent);
  try {
    if (!silent) toastSuccess('正在生成全量备份...');
    const allKeys = MODULES.map(m => m.key);
    const r = await doExport('zip', allKeys, [], [], false, false, 'all', [], {}, [], { silent });
    if (r && r.ok === false) throw (r.error || new Error('导出失败'));
    localStorage.setItem('kg_last_backup_at', new Date().toISOString());
    localStorage.removeItem('kg_backup_dismissed_at');
    const bar = document.getElementById('kg-backup-warning');
    if (bar) bar.remove();
    if (!silent) toastSuccess('✅ 备份完成，文件已下载，并留存一份可一键恢复');
    return { ok: true };
  } catch (e) {
    if (!silent) toastError('备份失败：' + (e && e.message ? e.message : '未知错误'));
    return { ok: false, error: e };
  }
}

export async function quickBackup(opts = {}) {
  // 一键备份统一直接导出（静默/主动都不再弹预览编辑窗）
  return doQuickBackupExport(opts);
}

