
import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { parseLinks, ptSelected, ptMulti, renderFolderDetail } from './chapter.js';
import { hydrateExplainImgsForDisplay, fitExplainDisplay } from '../utils/richimg.js';

// 列表渲染时给「全量卡片数组」建一次 id->卡片 索引，避免每张卡片都 store.getPoint 全表扫描（O(N²)）
const __ptsMapCache = new WeakMap();
function getPtsMap(allPts) {
  let m = __ptsMapCache.get(allPts);
  if (!m) {
    m = new Map();
    for (let i = 0; i < allPts.length; i++) {
      const x = allPts[i];
      if (x && x.id) m.set(x.id, x);
    }
    __ptsMapCache.set(allPts, m);
  }
  return m;
}

// ============ 极简卡片渲染 ============
export function pointCard(p, folderId, allPtsCache = null) {
  let isExpanded = false;
  let bodyBuilt = false; // 解释区+底部按钮改为首次展开时才构建（折叠时占全卡 DOM/工作量的大头）
  const isSelected = ptSelected.has(p.id);

  const allPts = allPtsCache || JSON.parse(localStorage.getItem('kg_points') || '[]');
  const freshP = getPtsMap(allPts).get(p.id) || p;

  const cardTags =
    (p.tags && p.tags.length) ? p.tags :
      (freshP.tags && freshP.tags.length) ? freshP.tags : [];

  // 干掉虚线和顶部留白，完全透明
  const contentBox = el('div', {
    style: { display: 'none', marginTop: '4px', paddingTop: '4px', borderTop: 'none' }
  });

  const card = el('div', {
    class: 'card point-card-content drag-handle' + (isSelected ? ' selected' : ''),
    draggable: ptMulti ? 'true' : 'false',
    style: {
      cursor: 'pointer',
      padding: '1px 6px',
      marginTop: '0px',
      marginBottom: '0px',
      transition: 'all 0.2s',
      background: 'transparent',
      borderRadius: '0px', // 把圆角去掉，因为外面有容器
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      alignItems: 'stretch',
      minHeight: '22px',
      boxSizing: 'border-box',
      border: 'none' // 强制清除所有自带边框
    }
  });

  const header = el('div', {
    onClick: (e) => {
      if (e.target.closest('input') || e.target.closest('button')) return;
      if (ptMulti) {
        if (isSelected) ptSelected.delete(p.id); else ptSelected.add(p.id);
        renderFolderDetail({ params: { taskId: folderId } });
        return;
      }

      isExpanded = !isExpanded;
      contentBox.style.display = isExpanded ? 'block' : 'none';
      if (isExpanded) buildBody();

      // 精准滚到当前卡片的中间，并防止因为高度不够导致跳到底部
      if (isExpanded) {
        setTimeout(() => {
          const viewContainer = document.getElementById('view');
          if (viewContainer) {
            const cardRect = card.getBoundingClientRect();
            const viewRect = viewContainer.getBoundingClientRect();

            // 算出卡片中心点，并让屏幕中心对齐它
            // cardRect.top 是卡片距离屏幕顶部的距离，viewContainer.scrollTop 是当前滚过的距离
            const cardCenterY = cardRect.top + viewContainer.scrollTop + (cardRect.height / 2);
            const targetScroll = cardCenterY - (viewRect.height / 2);

            // 加上平滑滚动，并兜底防止超出页面最底部
            const maxScroll = Math.max(0, viewContainer.scrollHeight - viewContainer.clientHeight);
            const finalScroll = Math.max(0, Math.min(targetScroll, maxScroll));

            try {
              viewContainer.scrollTo({
                top: finalScroll,
                behavior: 'smooth'
              });
            } catch (err) {
              viewContainer.scrollTop = finalScroll;
            }
          }
        }, 50);
      }
    },
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: '0px',
      width: '100%' // 确保撑满卡片宽度
    }
  }, [
    // ================= 1. 标签渲染区 =================
    cardTags.length > 0 ? el('div', {
      style: { display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '0 0 4px 0', padding: '0' }
    }, cardTags.map(tag => {
      const hasBg = tag.bgColor && tag.bgColor !== 'transparent';
      const bgColor = hasBg ? tag.bgColor : 'rgba(239, 71, 111, 0.1)';
      return el('span', {
        style: {
          color: tag.color || '#ff4757',
          backgroundColor: `${bgColor} !important`,
          border: (tag.borderColor && tag.borderColor !== 'transparent') ? `1px solid ${tag.borderColor}` : '1px solid rgba(239, 71, 111, 0.2)',
          padding: '1px 6px',
          borderRadius: '4px',
          fontSize: '11px',
          fontWeight: 'bold',
          lineHeight: '1.2',
          margin: '0',
          display: 'inline-block'
        },
        innerHTML: tag.html || tag.text || '未知标签'
      });
    })) : null,

    // ================= 2. 标题与操作区 =================
    el('div', {
      style: {
        display: 'flex',
        gap: '4px',
        alignItems: 'center', // 强制文字和右侧的小图标垂直对齐
        justifyContent: 'space-between',
        marginTop: '0',
        width: '100%',
        lineHeight: '1.2'     // 压制过大的默认行高
      }
    }, [
      el('div', { style: { display: 'flex', gap: '4px', alignItems: 'center', flex: '1', minWidth: '0' } }, [
        ptMulti ? el('input', {
          type: 'checkbox', checked: isSelected, style: { margin: 0, flexShrink: '0' },
          onChange: (e) => {
            if (e.target.checked) ptSelected.add(p.id); else ptSelected.delete(p.id);
            renderFolderDetail({ params: { taskId: folderId } });
          }
        }) : null,
        (() => {
          const titleHtml = typeof parseLinks === 'function' ? parseLinks(p.content) : p.content;
          const titleEl = el('div', {
            style: {
              fontSize: '14px',
              fontWeight: '600',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              display: 'block', // 改为 block，让文字像流水一样自动排版
              width: '100%',
              minWidth: '0',
              minHeight: '20px',
              lineHeight: '1.5',
              position: 'relative',
              isolation: 'isolate'
            },
            innerHTML: titleHtml
          });
          // 正文里拖动过的表格/关系图是绝对定位，挂载后按最低点撑开容器，避免压住标题或落到卡片外
          setTimeout(() => fitExplainDisplay(titleEl), 0);
          // 正文里的图片落库后只保留 data-img-id（无临时 blob 地址），列表展示时重新水合成可显示的图片
          if (p.content && /\bdata-img-id=/.test(p.content)) {
            hydrateExplainImgsForDisplay(titleHtml).then(h => {
              if (!titleEl.isConnected || h === titleHtml) return;
              titleEl.innerHTML = typeof parseLinks === 'function' ? parseLinks(h) : h;
              fitExplainDisplay(titleEl);
            }).catch(() => { });
          }
          return titleEl;
        })()
      ]),
      el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'nowrap', flexShrink: '0', alignItems: 'center' } }, [
        (() => {
          const showDiff = freshP.showDifficultyBeforeExpand === true || freshP.showDifficultyBeforeExpand === 'true';
          const showCount = freshP.showReviewCountBeforeExpand === true || freshP.showReviewCountBeforeExpand === 'true';
          if (!showDiff && !showCount) return null;
          const tagBox = el('div', { style: { display: 'flex', gap: '2px', alignItems: 'center' } });
          if (showDiff) {
            const diff = freshP.difficulty || 5;
            tagBox.appendChild(el('span', {
              style: { padding: '0px 4px', background: diff >= 8 ? 'var(--danger)' : diff >= 5 ? 'var(--warn)' : 'var(--green)', color: '#fff', borderRadius: '8px', fontSize: '10px', fontWeight: 'bold', lineHeight: '1.2' },
              text: `难:${diff}`
            }));
          }
          if (showCount) {
            tagBox.appendChild(el('span', {
              style: { padding: '0px 4px', background: 'var(--primary)', color: '#fff', borderRadius: '8px', fontSize: '10px', fontWeight: 'bold', lineHeight: '1.2' },
              text: `背:${freshP.reviewCount || 0}`
            }));
          }
          return tagBox;
        })(),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '🏷️', title: '管理卡片专属标签',
          style: { padding: '0 2px', height: '16px', minHeight: '16px', fontSize: '11px', opacity: '0.6' }, // 压缩
          onClick: (e) => { e.stopPropagation(); if (typeof showCardTagManager === 'function') showCardTagManager(p.id); }
        })
      ])
    ])
  ]);

  // 展开时才构建解释区与底部按钮；列表首次渲染只建卡片标题行，几千张卡也能尽快出画面
  function buildBody() {
    if (bodyBuilt) return;
    bodyBuilt = true;

  if (p.explanation) {
    // 读取编辑卡片时存的背景色，如果没有就用透明
    const bgStyle = p.themeBg || 'transparent';

    // 1. 清洗富文本：把换行符转为 <br>，防止被 HTML 吞掉
    let safeHtml = p.explanation.replace(/\n/g, '<br>');
    if (typeof parseLinks === 'function') {
      safeHtml = parseLinks(safeHtml);
    }

    const explainBox = el('div', {
      style: {
        fontSize: '14px',
        color: 'var(--text-1)',
        marginBottom: '4px',

        // 将 flex 改为 block，让文字和划线自然换行
        display: 'block',
        width: '100%',

        whiteSpace: 'pre-wrap', // 保留多余的空格和换行
        wordBreak: 'break-word',
        background: bgStyle,
        borderRadius: '6px',
        padding: bgStyle !== 'transparent' ? '8px 12px' : '0',
        lineHeight: '1.6',
        position: 'relative',
        isolation: 'isolate'
      },
      // 使用清洗过的安全 HTML
      innerHTML: safeHtml
    });
    contentBox.appendChild(explainBox);
    fitExplainDisplay(explainBox);
    // 列表里的图片需要从 IndexedDB 水合 src，并还原为文档流显示（否则是空框/漂移）
    if (/\bdata-img-id=/.test(safeHtml)) {
      hydrateExplainImgsForDisplay(safeHtml).then(h => {
        if (h !== safeHtml) {
          explainBox.innerHTML = h;
          fitExplainDisplay(explainBox);
        }
      }).catch(() => { });
    }
  }

  // ====== 底部操作栏 ======
  const footerRow = el('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      // 使用绝对定位占位，避免父级宽度塌陷
      marginTop: '4px',
      width: '100%',
      position: 'relative'
    }
  });

  // 左侧信息
  footerRow.appendChild(el('div', {
    style: { fontSize: '11px', color: 'var(--text-2)', flex: '1' }, // 让它吃掉所有空白
    text: (p.imageIds && p.imageIds.length > 0) ? `🖼 包含 ${p.imageIds.length} 张图文附件` : ''
  }));

  // 右侧按钮组
  const actions = el('div', {
    style: {
      display: 'flex',
      gap: '6px',
      flexShrink: 0
    }
  }, [
    //  文件详情（放在编辑按钮前面）
    el('button', {
      class: 'btn btn-sm btn-ghost',
      text: 'ⓘ',
      title: '详情',
      style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '14px', fontWeight: 'bold' },
      onClick: (e) => {
        e.stopPropagation();

        // 1. 计算纯文本字数
        const plainContent = (p.content || '').replace(/<[^>]+>/g, '');
        const plainExplain = (p.explanation || '').replace(/<[^>]+>/g, '');
        const totalChars = plainContent.length + plainExplain.length;

        // 2. 估算体积 (字数 * 2 + 基础元数据 JSON)
        const roughSize = (JSON.stringify(p).length) / 1024;
        const sizeStr = roughSize > 1024 ? (roughSize / 1024).toFixed(2) + ' MB' : roughSize.toFixed(1) + ' KB';

        // 3. 时间计算
        const createTime = p.createdAt ? new Date(p.createdAt).toLocaleString() : '未知';
        const updateTime = p.updatedAt ? new Date(p.updatedAt).toLocaleString() : createTime;

        // 4. 附件数量
        const imgCount = (p.imageIds || []).length + (p.compositeImageIds || []).length;
        const pdfCount = (p.pdfFiles || []).length;

        // 5. 弹出详情面板
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 }, onClick: (ev) => { if (ev.target === mask) mask.remove(); } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', padding: '16px' }, onPointerdown: ev => ev.stopPropagation() }, [
          el('h3', { text: '💡 卡片详情', style: { marginTop: 0, marginBottom: '12px', fontSize: '16px' } }),
          el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' } }, [
            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '内容字数:', style: { color: 'var(--text-2)' } }), el('span', { text: `${plainContent.length} 字` })]),
            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '解释字数:', style: { color: 'var(--text-2)' } }), el('span', { text: `${plainExplain.length} 字` })]),
            el('div', { style: { display: 'flex', justifyContent: 'space-between', fontWeight: 'bold' } }, [el('span', { text: '总字数:', style: { color: 'var(--text-2)' } }), el('span', { text: `${totalChars} 字` })]),

            (imgCount > 0 || pdfCount > 0) ? el('div', { style: { display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #eee', paddingTop: '8px' } }, [
              el('span', { text: '包含附件:', style: { color: 'var(--text-2)' } }),
              el('span', { text: `${imgCount > 0 ? imgCount + ' 图 ' : ''}${pdfCount > 0 ? pdfCount + ' PDF' : ''}` })
            ]) : null,

            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '存储体积:', style: { color: 'var(--text-2)' } }), el('span', { text: sizeStr })]),
            el('div', { style: { display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #eee', paddingTop: '8px' } }, [el('span', { text: '创建时间:', style: { color: 'var(--text-2)' } }), el('span', { text: createTime })]),
            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '最后修改:', style: { color: 'var(--text-2)' } }), el('span', { text: updateTime })]),
          ]),
          el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '16px' } }, [
            el('button', { class: 'btn btn-sm btn-primary', text: '关闭', onClick: () => mask.remove() })
          ])
        ]);
        mask.appendChild(box);
        document.body.appendChild(mask);
      }
    }),

    // 编辑按钮
    el('button', { class: 'btn btn-sm btn-ghost', text: '✏️ 编辑', style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '12px' }, onClick: (e) => {
      e.stopPropagation();
      // 把「用户当前正在浏览的文件夹」带进编辑页：删除后回到这里，
      // 即使这张卡实际归属别的章节（如大纲里引用了第二章的卡片）也不会跳错章。
      const fromFolder = folderId || p.taskId || p.chapterId || '';
      // 记住离开时列表的滚动位置：删除后返回要停在这张卡片原来所在的位置，不跳回顶部。
      try {
        const v = document.getElementById('view');
        if (v && fromFolder) sessionStorage.setItem('kg_folder_scroll_' + fromFolder, String(v.scrollTop || 0));
      } catch (err) { }
      navigate(`#/edit-point/${p.id}${fromFolder ? `?taskId=${encodeURIComponent(fromFolder)}` : ''}`);
    } }),

    // 删除按钮
    el('button', {
      class: 'btn btn-sm btn-danger',
      text: '🗑 删除',
      style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '12px' },
      onClick: async (e) => {
        e.stopPropagation();
        if (await confirmBox({ title: '删除卡片', message: '确定删除这张卡片吗？', danger: true, confirmText: '删除' })) {
          const backFid = folderId || p.taskId || p.chapterId || null;
          store.deletePoint(p.id);
          toastSuccess('已移入回收站');
          // 原地留在当前文件夹：显式传回所属文件夹，不再依赖闭包里的旧 params
          if (typeof window.__refreshFolderById === 'function') window.__refreshFolderById(backFid);
          else renderFolderDetail({ params: { taskId: backFid }, query: {} });

          // 广播大纲更新，强制刷新侧边栏
          window.dispatchEvent(new Event('kg-outline-changed'));
          const kgSb = window.renderSidebar || window.renderSidebarGlobal;
          if (typeof kgSb === 'function') kgSb();
        }
      }
    }),

    // ================= 上移（带大纲隔离） =================
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '⬆️', title: '上移',
      style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '12px' },
      onClick: (e) => {
        e.stopPropagation();

        const cardDom = e.target.closest('.point-card-container');
        const outlineContainer = cardDom ? cardDom.closest('.outline-cards-container') : null;

        if (outlineContainer) {
          // 大纲内部逻辑升级：直接在大纲当前的 DOM 节点中交换
          // 而不是去查 allPts，避免因为外部游离卡片打乱顺序
          const cardsInOutline = Array.from(outlineContainer.querySelectorAll('.point-card-container'));
          const currentIndex = cardsInOutline.indexOf(cardDom);

          if (currentIndex > 0) {
            const prevCardDom = cardsInOutline[currentIndex - 1];
            // 交换 DOM
            outlineContainer.insertBefore(cardDom, prevCardDom);

            // 交换数据层 order
            const prevId = prevCardDom.id.replace('point-card-', '');
            const currentId = cardDom.id.replace('point-card-', '');
            const p1 = store.getPoint(currentId);
            const p2 = store.getPoint(prevId);
            if (p1 && p2) {
              const tempOrder = p1.order;
              store.updatePoint(p1.id, { order: p2.order });
              store.updatePoint(p2.id, { order: tempOrder });
            }

            toastSuccess('顺序已更新');
            if (typeof window.__currentFolderRefresh === 'function') {
              window.__currentFolderRefresh();
            } else {
              window.location.reload();
            }
          } else {
            toastError('已经是该大纲内第一张卡片');
          }
        } else {
          // 游离卡片逻辑（保持你之前的）
          const allPts = store.getPoints(folderId).filter(x => !x.deletedAt).sort((a, b) => (a.order || 0) - (b.order || 0));
          const idx = allPts.findIndex(x => x.id === p.id);
          if (idx > 0) {
            const prevP = allPts[idx - 1];
            if (window.__kgGroupedCardIds && window.__kgGroupedCardIds.has(prevP.id)) {
              return toastError('无法跨越上方的大纲卡片');
            }
          }
          store.movePoint(p.id, 'up');
          renderFolderDetail({ params: { taskId: folderId } });
        }
      }
    }),

    // ================= 下移（带大纲隔离） =================
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '⬇️', title: '下移',
      style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '12px' },
      onClick: (e) => {
        e.stopPropagation();

        const cardDom = e.target.closest('.point-card-container');
        const outlineContainer = cardDom ? cardDom.closest('.outline-cards-container') : null;

        if (outlineContainer) {
          // 大纲内部逻辑升级
          const cardsInOutline = Array.from(outlineContainer.querySelectorAll('.point-card-container'));
          const currentIndex = cardsInOutline.indexOf(cardDom);

          if (currentIndex > -1 && currentIndex < cardsInOutline.length - 1) {
            const nextCardDom = cardsInOutline[currentIndex + 1];
            // 交换 DOM
            outlineContainer.insertBefore(nextCardDom, cardDom);

            // 交换数据层 order
            const nextId = nextCardDom.id.replace('point-card-', '');
            const currentId = cardDom.id.replace('point-card-', '');
            const p1 = store.getPoint(currentId);
            const p2 = store.getPoint(nextId);
            if (p1 && p2) {
              const tempOrder = p1.order;
              store.updatePoint(p1.id, { order: p2.order });
              store.updatePoint(p2.id, { order: tempOrder });
            }

            toastSuccess('顺序已更新');
            if (typeof window.__currentFolderRefresh === 'function') {
              window.__currentFolderRefresh();
            } else {
              window.location.reload();
            }
          } else {
            toastError('已经是该大纲内最后一张卡片');
          }
        } else {
          // 游离卡片逻辑（保持你之前的）
          const allPts = store.getPoints(folderId).filter(x => !x.deletedAt).sort((a, b) => (a.order || 0) - (b.order || 0));
          const idx = allPts.findIndex(x => x.id === p.id);
          if (idx > -1 && idx < allPts.length - 1) {
            const nextP = allPts[idx + 1];
            if (window.__kgGroupedCardIds && window.__kgGroupedCardIds.has(nextP.id)) {
              return toastError('无法跨越下方的大纲卡片');
            }
          }
          store.movePoint(p.id, 'down');
          renderFolderDetail({ params: { taskId: folderId } });
        }
      }
    })
  ]);

  footerRow.appendChild(actions);
  contentBox.appendChild(footerRow);
  }
  // 供「专注列表复习」等外部直接切换 contentBox 显示时按需构建内容
  contentBox.__wbEnsureBody = buildBody;

  card.appendChild(header);
  card.appendChild(contentBox);

  const container = el('div', {
    id: `point-card-${p.id}`,
    class: 'point-card-container',
    style: {
      marginTop: '0px',
      marginBottom: '0px',
      position: 'relative',
      overflow: 'hidden',
      borderRadius: '0px',
      background: 'transparent',

      // 只用底部边框，并且在某些高分辨率屏幕下，1px 可能会渲染成 2px
      // 我们可以把颜色透明度降低，或者直接用极细的 box-shadow 代替
      borderBottom: '1px solid rgba(142, 202, 230, 0.4)',
      borderTop: 'none', // 强制去掉可能存在的顶部边框
      borderLeft: 'none',
      borderRight: 'none',
      boxSizing: 'border-box'
    }
  }, [
    card,
    el('div', {
      style: {
        width: '100%',
        height: '1px',  // 这个已经是最细了
        background: '#8ECAE6',
        opacity: '0.6',
        flexShrink: '0'
      }
    })
  ]);

  return container;
}

export function showCardTagManager(pointId) {
  const point = store.getPoint(pointId);
  if (!point) return toastError('找不到该卡片');

  //直接读取当前卡片自己的专属标签 (point.tags)
  let currentTags = [];
  if (Array.isArray(point.tags)) {
    currentTags = JSON.parse(JSON.stringify(point.tags));
  }

  currentTags = currentTags.map(t => ({
    html: t.html || null, text: t.text || '',
    color: t.color || '#ff4757',
    bgColor: t.bgColor || 'transparent',
    borderColor: t.borderColor || 'transparent',
    starred: t.starred || false
  }));

  // 1. 基础预设与本地存储读取
  const defaultColors = [
    { c: '#ff4757', s: false }, { c: '#2ed573', s: false }, { c: '#1e90ff', s: true },
    { c: '#ffa502', s: false }, { c: '#8e44ad', s: false }, { c: '#747d8c', s: false },
    { c: '#ff9ff3', s: false }, { c: '#f368e0', s: false },
    { c: '#000000', s: false }, { c: '#000080', s: false }, { c: 'transparent', s: false }
  ];

  let storedColors = [];
  try {
    storedColors = JSON.parse(localStorage.getItem('kg_tag_colors')) || [];
  } catch (e) {
    storedColors = [];
  }

  // 如果读取出来是空数组，强制使用默认颜色，并写回本地存储
  let presetColors = storedColors.length > 0 ? storedColors : JSON.parse(JSON.stringify(defaultColors));
  if (storedColors.length === 0) {
    localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
  }

  // 2. 定义你需要的 8 个「绝对防删」强制色
  const forcedColors = [
    { c: '#000000', s: true, isForced: true }, // 黑
    { c: '#000080', s: true, isForced: true }, // 藏青
    { c: 'transparent', s: true, isForced: true }, // 透明
    { c: '#1e90ff', s: true, isForced: true }, // 亮蓝
    { c: '#ff4757', s: true, isForced: true }, // 红
    { c: '#2ed573', s: true, isForced: true }, // 绿
    { c: '#8e44ad', s: true, isForced: true }, // 紫
    { c: '#f368e0', s: true, isForced: true }  // 粉
  ];

  // 3. 合并去重：确保强制色在最前面，且带保护标记
  forcedColors.forEach(fc => {
    // 移除本地存储中可能与强制色冲突的旧数据
    presetColors = presetColors.filter(p => p.c !== fc.c);
    presetColors.unshift(fc); // 强制色插入到最前面
  });

  // 4. 兜底：本地存储为空时补齐默认颜色
  // 把原本不在列表里的普通颜色（非强制色）补齐，以防数据为空时色盘太少
  defaultColors.forEach(dc => {
    if (!presetColors.some(p => p.c === dc.c)) {
      presetColors.push(dc);
    }
  });

  localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));

  let activeColorType = 'text';
  let selectedColor = '#ff4757';
  let selectedBgColor = 'transparent';
  let selectedBorderColor = 'transparent';

  let isColorManageMode = false;
  let isStarredExpanded = false; // 收藏颜色默认收起
  let isTagListCollapsed = true; // 标签列表默认收起

  const selectedColorIndices = new Set();
  const selectedIndices = new Set();
  let editingIndex = -1;

  let currentHtmlContent = editingIndex > -1 ? (currentTags[editingIndex].html || '') : '';
  let savedRange = null;
  let editorRef = null;

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '460px', width: '95%', padding: '20px', maxHeight: '90vh', overflowY: 'auto' } });

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel.rangeCount > 0 && editorRef && editorRef.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  };

  const renderContent = (initialContent = null) => {
    clear(box);
    // 顶部：标题 + 右上角的极小取消/保存
    box.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }
    }, [
      el('h3', { text: '🏷️ 管理卡片标签', style: { margin: 0, fontSize: '16px' } }),
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { padding: '2px 8px', height: '24px', minHeight: 'auto', fontSize: '12px' },
          onClick: () => mask.remove()
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '保存',
          style: { padding: '2px 8px', height: '24px', minHeight: 'auto', fontSize: '12px' },
          onClick: () => {
            // 直接调用底层存储逻辑，并更新到当前卡片
            store.updatePoint(pointId, { tags: currentTags });
            toastSuccess('卡片标签已更新');
            mask.remove();

            // 刷新主视图
            const _fid = point.taskId || point.chapterId;
            if (typeof renderFolderDetail === 'function' && _fid) {
              renderFolderDetail({ params: { taskId: _fid } });
            } else if (window.renderFolderGlobal) {
              window.renderFolderGlobal();
            }
          }
        })
      ])
    ]));

    // ================= 输入区（完全复刻 showStatusTagManager） =================
    const currentExternalChars = JSON.parse(localStorage.getItem('kg_external_chars')) || [];

    // 1. 工具栏（含常用字、外置快捷按钮）
    const toolbar = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap' } }, [
      (() => {
        const wrap = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } });

        // 常用字按钮
        wrap.appendChild(el('button', {
          class: 'btn btn-sm btn-ghost', text: '📝 常用字', style: { fontWeight: 'bold', padding: '2px 8px' },
          onMousedown: e => e.preventDefault(),
          onClick: (e) => {
            e.preventDefault();

            const DEFAULT_WORDS = ['∵', '∴', '≈', '≠', '＜', '＞', '≤', '≥', '→', '←'];

            // 1. 安全读取本地存储
            let allWords = [];
            try {
              allWords = JSON.parse(localStorage.getItem('kg_common_words')) || [];
            } catch (e) {
              allWords = [];
            }

            // 2. 拆分预设与自定义
            let presetWords = allWords.filter(w => DEFAULT_WORDS.includes(w));
            let customWords = allWords.filter(w => !DEFAULT_WORDS.includes(w));

            // 如果预设字符被清空了，自动补全默认数学符号
            if (presetWords.length === 0) {
              presetWords = [...DEFAULT_WORDS];
              allWords = [...presetWords, ...customWords];
              localStorage.setItem('kg_common_words', JSON.stringify(allWords));
            }

            const wordMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.4)' } });
            const wordBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column', background: 'var(--bg)' } });

            const insertChar = (w) => {
              wordMask.remove();
              setTimeout(() => {
                // 这里把 card-tag-editor 改成了 tag-editor，才能抓取到正确的富文本框
                const realEditor = document.getElementById('tag-editor');
                if (realEditor) {
                  realEditor.focus();
                  if (savedRange) {
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(savedRange);
                  }
                  const color = selectedColor === 'transparent' ? '#000000' : selectedColor;
                  document.execCommand('styleWithCSS', false, true);
                  document.execCommand('insertHTML', false, `<span style="color:${color}">${w}</span>`);
                  currentHtmlContent = realEditor.innerHTML;
                  saveSelection();
                }
              }, 10);
            };

            const renderWordPanel = () => {
              clear(wordBox);
              wordBox.appendChild(el('h4', { text: '选择常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

              const createBlock = (title, wordsArr, defaultCollapsed = false) => {
                if (wordsArr.length === 0) return null;
                let isCollapsed = defaultCollapsed;
                const block = el('div', { style: { marginBottom: '12px', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '6px' } });
                const header = el('div', { style: { padding: '8px', background: 'var(--bg-card)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '13px' }, onClick: () => { isCollapsed = !isCollapsed; renderGrid(); } }, [el('span', { text: title }), el('span', { text: isCollapsed ? '▸' : '▾' })]);

                const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px', maxHeight: '150px', overflowY: 'auto' } });
                const renderGrid = () => {
                  clear(grid);
                  header.lastChild.textContent = isCollapsed ? '▸' : '▾';
                  if (isCollapsed) return;

                  wordsArr.forEach(w => {
                    grid.appendChild(el('button', {
                      class: 'btn btn-sm btn-ghost',
                      text: w,
                      style: { fontSize: '16px', padding: '2px 10px', border: '1px solid #ccc' },
                      onMousedown: e => e.preventDefault(),
                      onClick: () => insertChar(w)
                    }));
                  });
                };
                renderGrid(); block.appendChild(header); block.appendChild(grid); return block;
              };

              const customBlock = createBlock('➕ 自定义字符', customWords);
              if (customBlock) wordBox.appendChild(customBlock);
              const presetBlock = createBlock('🌟 预设字符', presetWords, true);
              if (presetBlock) wordBox.appendChild(presetBlock);

              if (!customBlock && !presetBlock) {
                wordBox.appendChild(el('div', { text: '暂无常用字符，请点击管理添加', style: { textAlign: 'center', color: 'var(--text-2)', padding: '20px' } }));
              }

              wordBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', marginTop: '8px' } }, [
                el('button', { class: 'btn btn-sm btn-ghost', text: '⚙️ 管理', onClick: renderManagePanel }),
                el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', onClick: () => wordMask.remove() })
              ]));
            };

            const renderManagePanel = () => {
              clear(wordBox);
              wordBox.appendChild(el('h4', { text: '📝 管理常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

              let selectedPreset = new Set();
              let selectedCustom = new Set();
              let selectedExternal = new Set();
              let externalCollapsed = true;

              const createManageBlock = (title, wordsArr, selectedSet, onDelete, collapsedState) => {
                const wrapper = el('div', { style: { marginBottom: '12px', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '6px' } });
                let isCollapsed = collapsedState.value;
                const header = el('div', { style: { padding: '8px', background: 'var(--bg-card)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '13px' }, onClick: () => { isCollapsed = !isCollapsed; collapsedState.value = isCollapsed; renderAll(); } }, [el('span', { text: title }), el('span', { text: isCollapsed ? '▸' : '▾' })]);

                wrapper.appendChild(header);
                if (!isCollapsed) {
                  const tools = el('div', { style: { display: 'flex', gap: '6px', padding: '4px 8px', borderBottom: '1px solid rgba(0,0,0,0.05)', alignItems: 'center' } }, [
                    el('button', {
                      class: 'btn btn-sm btn-ghost', text: '📌 外置', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => {
                        if (selectedSet.size === 0) return;
                        selectedSet.forEach(i => {
                          let ext = JSON.parse(localStorage.getItem('kg_external_chars')) || [];
                          if (!ext.includes(wordsArr[i])) ext.push(wordsArr[i]);
                          localStorage.setItem('kg_external_chars', JSON.stringify(ext));
                        });
                        renderAll(); // 刷新管理面板
                        renderContent(currentHtmlContent); // 刷新外面工具栏（外置按钮立刻出现）
                      }
                    }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { wordsArr.forEach((_, i) => selectedSet.add(i)); renderAll(); } }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { selectedSet.clear(); renderAll(); } }),
                    el('button', { class: 'btn btn-sm btn-danger', text: '删除', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { if (selectedSet.size === 0) return; onDelete(); } })
                  ]);
                  wrapper.appendChild(tools);

                  const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '8px', maxHeight: '120px', overflowY: 'auto' } });
                  wordsArr.forEach((w, i) => {
                    const isChecked = selectedSet.has(i);
                    grid.appendChild(el('div', { style: { padding: '2px 8px', fontSize: '16px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', background: isChecked ? 'var(--primary)' : 'transparent', color: isChecked ? '#fff' : 'inherit' }, onClick: () => { if (isChecked) selectedSet.delete(i); else selectedSet.add(i); renderAll(); } }, [el('span', { text: w })]));
                  });
                  if (wordsArr.length === 0) grid.appendChild(el('div', { text: '暂无字符', style: { fontSize: '12px', color: 'var(--text-2)' } }));
                  wrapper.appendChild(grid);
                }
                return wrapper;
              };

              const presetCollapsed = { value: false };
              const customCollapsed = { value: false };

              const renderAll = () => {
                clear(wordBox);
                wordBox.appendChild(el('h4', { text: '📝 管理常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

                wordBox.appendChild(createManageBlock('➕ 自定义字符', customWords, selectedCustom, () => {
                  customWords = customWords.filter((_, i) => !selectedCustom.has(i));
                  selectedCustom.clear(); saveAllWords(); renderAll();
                }, customCollapsed));

                wordBox.appendChild(createManageBlock('🌟 预设字符', presetWords, selectedPreset, () => {
                  presetWords = presetWords.filter((_, i) => !selectedPreset.has(i));
                  selectedPreset.clear(); saveAllWords(); renderAll();
                }, presetCollapsed));

                const renderExternalBlock = () => {
                  // 实时读取
                  let localExt = JSON.parse(localStorage.getItem('kg_external_chars')) || [];
                  const wrapper = el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '16px', paddingTop: '12px' } });
                  const header = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', marginBottom: '8px' }, onClick: () => { externalCollapsed = !externalCollapsed; renderAll(); } }, [
                    el('span', { text: '📌 外置快捷列表', style: { fontWeight: 'bold', fontSize: '13px' } }),
                    el('span', { text: externalCollapsed ? '▸' : '▾', style: { fontSize: '14px' } })
                  ]);
                  wrapper.appendChild(header);

                  if (!externalCollapsed) {
                    const tools = el('div', { style: { display: 'flex', gap: '6px', padding: '4px 0', marginBottom: '8px' } }, [
                      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { localExt.forEach((_, i) => selectedExternal.add(i)); renderAll(); } }),
                      el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { selectedExternal.clear(); renderAll(); } }),
                      el('button', {
                        class: 'btn btn-sm btn-danger', text: '删除选中', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => {
                          if (selectedExternal.size === 0) return;
                          let finalExt = localExt.filter((_, i) => !selectedExternal.has(i));
                          localStorage.setItem('kg_external_chars', JSON.stringify(finalExt));
                          selectedExternal.clear();
                          renderAll(); renderContent(currentHtmlContent);
                        }
                      }),
                      el('div', { style: { flex: 1 } }),
                      el('button', {
                        class: 'btn btn-sm btn-ghost', text: '清空', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto', color: 'var(--text-2)' }, onClick: () => {
                          if (!confirm('确定清空所有外置字符吗？')) return;
                          localStorage.setItem('kg_external_chars', JSON.stringify([]));
                          selectedExternal.clear();
                          renderAll(); renderContent(currentHtmlContent);
                        }
                      })
                    ]);
                    wrapper.appendChild(tools);

                    const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '8px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid rgba(0,0,0,.05)', minHeight: '40px' } });
                    if (localExt.length === 0) {
                      grid.appendChild(el('span', { text: '暂无外置字符', style: { fontSize: '12px', color: 'var(--text-2)' } }));
                    } else {
                      localExt.forEach((w, i) => {
                        const isChecked = selectedExternal.has(i);
                        grid.appendChild(el('div', { style: { padding: '2px 8px', fontSize: '16px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', background: isChecked ? 'var(--primary)' : 'transparent', color: isChecked ? '#fff' : 'inherit' }, onClick: () => { if (isChecked) selectedExternal.delete(i); else selectedExternal.add(i); renderAll(); } }, [el('span', { text: w })]));
                      });
                    }
                    wrapper.appendChild(grid);
                  }
                  return wrapper;
                };
                wordBox.appendChild(renderExternalBlock());

                const inputWrap = el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } });
                const inputEl = el('input', { type: 'text', style: { flex: 1, padding: '6px', borderRadius: '4px', border: '1px solid #ccc' }, placeholder: '输入自定义字符，回车添加' });
                const addBtn = el('button', {
                  class: 'btn btn-primary', text: '添加', onClick: () => {
                    const val = inputEl.value.trim();
                    if (!val) return;
                    if (presetWords.includes(val) || customWords.includes(val)) return toastError('该字符已存在');
                    customWords.push(val); saveAllWords(); inputEl.value = ''; renderAll();
                  }
                });
                inputEl.onkeydown = (e) => { if (e.key === 'Enter') addBtn.click(); };
                inputWrap.appendChild(inputEl); inputWrap.appendChild(addBtn); wordBox.appendChild(inputWrap);

                wordBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px', borderTop: '1px dashed rgba(0,0,0,.1)', paddingTop: '12px' } }, [
                  el('button', { class: 'btn btn-sm btn-ghost', text: '完成', onClick: renderWordPanel })
                ]));
              };

              const saveAllWords = () => { const finalWords = [...presetWords, ...customWords]; localStorage.setItem('kg_common_words', JSON.stringify(finalWords)); };
              renderAll();
            };

            renderWordPanel();
            wordMask.appendChild(wordBox);
            wordMask.onclick = (e) => { if (e.target === wordMask) wordMask.remove(); };
            document.body.appendChild(wordMask);
          }
        }));

        //2. 渲染外置快捷字符（实时从 localStorage 读取）
        const currentExternalChars = JSON.parse(localStorage.getItem('kg_external_chars')) || [];
        if (currentExternalChars.length > 0) {
          currentExternalChars.forEach(w => {
            wrap.appendChild(el('button', {
              class: 'btn btn-sm btn-ghost', text: w, title: '快捷插入',
              style: { fontSize: '13px', padding: '0 5px', height: '22px', minHeight: 'auto', background: 'var(--bg)', border: '1px solid rgba(0,0,0,0.12)', borderRadius: '4px', color: 'var(--text-1)', cursor: 'pointer' },
              onMouseDown: (e) => e.preventDefault(),
              onClick: (e) => {
                e.preventDefault();
                const realEditor = document.getElementById('card-tag-editor');
                if (realEditor) {
                  realEditor.focus();
                  const sel = window.getSelection();
                  if (savedRange) { try { sel.removeAllRanges(); sel.addRange(savedRange); } catch (err) { } }
                  if (sel.rangeCount === 0) {
                    const range = document.createRange(); range.selectNodeContents(realEditor); range.collapse(false); sel.removeAllRanges(); sel.addRange(range);
                  }
                  const currentColor = selectedColor === 'transparent' ? '#000000' : selectedColor;
                  document.execCommand('styleWithCSS', false, true);
                  document.execCommand('insertHTML', false, `<span style="color:${currentColor}">${w}</span>`);
                  currentHtmlContent = realEditor.innerHTML; saveSelection();
                }
              }
            }));
          });
        }

        return wrap;
      })(),

      //3. 分割线和 B、I 按钮
      el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,0.15)', margin: '0 4px' } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: 'B', style: { fontWeight: 'bold' }, onMousedown: e => e.preventDefault(), onClick: () => { document.execCommand('bold'); editorRef?.focus(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: 'I', style: { fontStyle: 'italic' }, onMousedown: e => e.preventDefault(), onClick: () => { document.execCommand('italic'); editorRef?.focus(); } }),
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)', marginLeft: 'auto' }, text: '选中文字后点击颜色即可变色' })
    ]);
    box.appendChild(toolbar);

    // 2. 输入框
    const editor = el('div', {
      id: 'card-tag-editor', contentEditable: true,
      style: {
        width: '100%', boxSizing: 'border-box', padding: '6px 10px', // 缩小 padding
        borderRadius: '6px', border: '1px solid rgba(0,0,0,0.15)',
        backgroundColor: 'var(--bg)', outline: 'none',
        minHeight: '40px',
        maxHeight: '80px',
        overflowY: 'auto', fontSize: '14px', fontWeight: 'bold'
      },
      onFocus: (e) => { e.target.style.borderColor = 'var(--primary)'; },
      onBlur: (e) => { e.target.style.borderColor = 'rgba(0,0,0,0.15)'; },
      onMouseUp: saveSelection,
      onKeyUp: saveSelection,
      ref: (el) => { editorRef = el; },

      onKeyDown: (e) => {
        if (e.isComposing || e.key === 'Process' || e.ctrlKey || e.metaKey) return;
        if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') return;

        if (activeColorType === 'text' && selectedColor !== 'transparent' && e.key.length === 1) {
          const color = selectedColor === 'transparent' ? '#000000' : selectedColor;
          document.execCommand('styleWithCSS', false, true);
          document.execCommand('foreColor', false, color);
        }
      },

      onCompositionEnd: (e) => {
        if (activeColorType === 'text' && selectedColor !== 'transparent') {
          document.execCommand('styleWithCSS', false, true);
          document.execCommand('foreColor', false, selectedColor);
          setTimeout(() => {
            const sel = window.getSelection();
            if (!sel.rangeCount) return;
            const range = sel.getRangeAt(0);
            let node = range.startContainer;
            if (node.nodeType === 3 && node.parentNode === e.target) {
              const textContent = node.textContent;
              const offset = range.startOffset;
              const span = document.createElement('span');
              span.style.color = selectedColor;
              span.textContent = textContent;
              node.parentNode.replaceChild(span, node);
              const newRange = document.createRange();
              newRange.setStart(span.firstChild, offset);
              newRange.collapse(true);
              sel.removeAllRanges();
              sel.addRange(newRange);
            }
          }, 0);
        }
      },

      onInput: (e) => {
        currentHtmlContent = e.target.innerHTML;
        saveSelection();
      }
    });
    box.appendChild(editor);

    // 3. 回显
    if (initialContent !== null && initialContent !== '') {
      setTimeout(() => {
        const realEditor = document.getElementById('card-tag-editor');
        if (realEditor) {
          realEditor.innerHTML = initialContent;
          const range = document.createRange();
          range.selectNodeContents(realEditor);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }, 50);
    }

    // ================= 2. 添加/保存按钮 =================
    const actions = el('div', { style: { display: 'flex', gap: '8px', marginTop: '6px' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: editingIndex === -1 ? '添加标签' : '保存修改', style: { flex: '1' },
        onClick: () => {
          const realEditor = document.getElementById('card-tag-editor');
          const text = (realEditor ? realEditor.textContent : '').trim();
          let html = realEditor ? realEditor.innerHTML : currentHtmlContent;
          if (!text) return toastError('标签内容不能为空');
          if (!html.includes('color:') && selectedColor !== 'transparent') html = `<span style="color:${selectedColor}">${text}</span>`;

          const newTag = { html: html, text: text, color: selectedColor, bgColor: selectedBgColor, borderColor: selectedBorderColor, starred: false };
          if (editingIndex > -1) {
            newTag.starred = currentTags[editingIndex].starred;
            currentTags[editingIndex] = newTag;
            editingIndex = -1;
          } else {
            if (!currentTags.some(t => t.text === text)) currentTags.push(newTag);
            else {
              if (typeof toastError === 'function') toastError('标签内容不能重复');
              else alert('标签内容不能重复');
              return;
            }
          }

          //立刻把 currentTags 存到 localStorage 里！
          store.updatePoint(pointId, { tags: currentTags });

          currentHtmlContent = '';
          selectedBgColor = 'transparent';
          selectedBorderColor = 'transparent';
          renderContent(null);
        }
      }),
      editingIndex > -1 ? el('button', { class: 'btn btn-sm btn-ghost', text: '取消编辑', onClick: () => { editingIndex = -1; currentHtmlContent = ''; selectedBgColor = 'transparent'; selectedBorderColor = 'transparent'; renderContent(null); } }) : null
    ]);
    box.appendChild(actions);

    // ================= 3. 颜色配置区 =================
    const colorContainer = el('div', { style: { marginTop: '10px' } });
    box.appendChild(colorContainer);

    const typeRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', alignItems: 'center' } }, [
      el('button', { class: `btn btn-sm ${activeColorType === 'text' ? 'btn-primary' : 'btn-ghost'}`, text: '文字', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'text'; renderContent(); } }),
      el('button', { class: `btn btn-sm ${activeColorType === 'bg' ? 'btn-primary' : 'btn-ghost'}`, text: '背景', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'bg'; renderContent(); } }),
      el('button', { class: `btn btn-sm ${activeColorType === 'border' ? 'btn-primary' : 'btn-ghost'}`, text: '边框', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'border'; renderContent(); } }),
      el('div', { style: { width: '1px', height: '14px', background: 'rgba(0,0,0,0.1)', margin: '0 4px' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '⭐ 收藏当前颜色', style: { padding: '2px 8px', fontSize: '11px', height: '22px', minHeight: 'auto', border: '1px dashed rgba(0,0,0,0.2)', borderRadius: '12px', color: 'var(--primary)' },
        onClick: () => {
          const targetColor = activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor);
          if (targetColor === 'transparent') return toastError('透明色无需收藏');
          const existingIndex = presetColors.findIndex(p => p.c.toLowerCase() === targetColor.toLowerCase());
          if (existingIndex > -1) { if (presetColors[existingIndex].s) return toastError('该颜色已在收藏中'); presetColors[existingIndex].s = true; }
          else presetColors.push({ c: targetColor, s: true });
          localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
          isStarredExpanded = true; renderContent(); toastSuccess('已加入收藏');
        }
      }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', fontSize: '11px', color: 'var(--text-2)' } }, [
        el('span', { text: '当前:' }),
        el('div', {
          id: 'current-color-preview',
          style: {
            width: '18px', height: '18px', borderRadius: '50%',
            background: (activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor)) === 'transparent' ? 'var(--bg)' : (activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor)),
            backgroundImage: (activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor)) === 'transparent'
              ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)'
              : 'none',
            backgroundSize: '8px 8px', backgroundPosition: '0 0, 4px 4px',
            border: '1px solid rgba(0,0,0,0.2)'
          }
        })
      ])
    ]);
    colorContainer.appendChild(typeRow);

    // 预设颜色
    const colorsWrap = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '10px', background: 'var(--bg)', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)' } });
    presetColors.forEach(item => {
      const c = item.c;
      const isTransparent = c === 'transparent'; //  补上这个定义！

      let isSelected = false;
      if (activeColorType === 'text') isSelected = (selectedColor === c);
      if (activeColorType === 'bg') isSelected = (selectedBgColor === c);
      if (activeColorType === 'border') isSelected = (selectedBorderColor === c);

      //把 el 赋给变量 colorCircle
      const colorCircle = el('div', {
        class: 'color-block',
        style: {
          width: '18px', height: '18px', borderRadius: '50%',
          background: isTransparent ? 'var(--bg)' : c,
          backgroundImage: isTransparent
            ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)'
            : 'none',
          backgroundSize: '8px 8px',
          backgroundPosition: '0 0, 4px 4px',
          cursor: 'pointer',
          border: isSelected ? '2px solid var(--primary)' : '2px solid transparent',
          boxShadow: isSelected ? '0 0 0 1px rgba(0,0,0,0.1)' : 'none',
          transform: isSelected ? 'scale(1.15)' : 'scale(1)',
          transition: 'all 0.15s',
          position: 'relative',
          display: 'flex', alignItems: 'center', justifyContent: 'center'
        },
        onMouseDown: e => e.preventDefault(),
        onClick: () => {
          // 1. 更新颜色状态
          if (activeColorType === 'text') selectedColor = c;
          if (activeColorType === 'bg') selectedBgColor = c;
          if (activeColorType === 'border') selectedBorderColor = c;

          // 2. 局部更新右上角预览球
          const previewEl = document.getElementById('current-color-preview');
          if (previewEl) {
            if (isTransparent) {
              previewEl.style.background = 'var(--bg)';
              previewEl.style.backgroundImage = 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)';
              previewEl.style.backgroundSize = '8px 8px';
              previewEl.style.backgroundPosition = '0 0, 4px 4px';
            } else {
              previewEl.style.background = c;
              previewEl.style.backgroundImage = 'none';
            }
          }

          // 3. 局部更新所有颜色圆圈的选中状态（去掉之前的边框和勾）
          Array.from(colorsWrap.children).forEach(child => {
            if (child.dataset.isColorBlock) {
              child.style.border = '2px solid transparent';
              child.style.boxShadow = 'none';
              child.style.transform = 'scale(1)';
              const oldCheck = child.querySelector('.check-icon');
              if (oldCheck) oldCheck.remove();
            }
          });

          // 4. 给当前选中的圆圈加框和打勾
          colorCircle.style.border = '2px solid var(--primary)';
          colorCircle.style.boxShadow = '0 0 0 1px rgba(0,0,0,0.1)';
          colorCircle.style.transform = 'scale(1.15)';

          if (!colorCircle.querySelector('.check-icon')) {
            colorCircle.appendChild(el('span', {
              class: 'check-icon',
              text: '✓',
              style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' }
            }));
          }
        }
      }, [
        isSelected ? el('span', { class: 'check-icon', text: '✓', style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' } }) : null
      ]);

      //加上标记并挂载
      colorCircle.dataset.isColorBlock = 'true';
      colorsWrap.appendChild(colorCircle);
    });

    // 自定义颜色盘
    const currentDefault = activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor);
    colorsWrap.appendChild(el('div', { style: { width: '16px', height: '16px', borderRadius: '50%', position: 'relative', border: '1px dashed #999', cursor: 'pointer', background: 'var(--bg-card)', display: 'flex', alignItems: 'center', justifyContent: 'center' }, title: '自定义颜色' }, [
      el('div', { text: '🎨', style: { fontSize: '10px', pointerEvents: 'none' } }),
      el('input', {
        type: 'color', style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' }, value: currentDefault === 'transparent' ? '#ffffff' : currentDefault, onInput: (e) => {
          const val = e.target.value;
          if (activeColorType === 'text') selectedColor = val;
          else if (activeColorType === 'bg') selectedBgColor = val;
          else if (activeColorType === 'border') selectedBorderColor = val;

          //  局部更新 UI
          const previewEl = document.getElementById('current-color-preview');
          if (previewEl) { previewEl.style.background = val; previewEl.style.backgroundImage = 'none'; }
        }
      })
    ]));
    colorContainer.appendChild(colorsWrap);

    // ================= 4. 收藏颜色区（带管理） =================
    const starredColors = presetColors.filter(item => item.s);
    colorContainer.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,0.1)', marginTop: '8px', marginBottom: '8px' } }));

    //收藏颜色标题区 + 管理按钮
    const starHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--text-2)' } }, [
      el('div', {
        style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontWeight: 'bold' },
        onClick: () => { isStarredExpanded = !isStarredExpanded; renderContent(null); }
      }, [
        el('span', { text: `⭐ 收藏颜色 (${starredColors.length})` }),
        el('span', { text: isStarredExpanded ? '▾' : '▸' })
      ]),
      //管理工具条
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        isColorManageMode ? el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选',
          style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' },
          onClick: (e) => {
            e.stopPropagation();
            presetColors.forEach((item, i) => { if (item.s) selectedColorIndices.add(i); });
            renderContent(null);
          }
        }) : null,
        isColorManageMode ? el('button', {
          class: 'btn btn-sm btn-ghost', text: '非全选',
          style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' },
          onClick: (e) => {
            e.stopPropagation();
            selectedColorIndices.clear();
            renderContent(null);
          }
        }) : null,
        isColorManageMode ? el('button', {
          class: 'btn btn-sm btn-danger', text: `删除(${selectedColorIndices.size})`,
          style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' },
          onClick: (e) => {
            e.stopPropagation();
            if (selectedColorIndices.size === 0) return;
            if (!confirm('确定删除选中的收藏颜色吗？')) return;
            selectedColorIndices.forEach(i => { if (presetColors[i]) presetColors[i].s = false; });
            localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
            selectedColorIndices.clear();
            isColorManageMode = false;
            renderContent(null);
          }
        }) : null,
        el('button', {
          class: 'btn btn-sm btn-primary', text: isColorManageMode ? '完成' : '管理',
          style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' },
          onClick: (e) => {
            e.stopPropagation();
            isColorManageMode = !isColorManageMode;
            selectedColorIndices.clear();
            renderContent(null);
          }
        })
      ])
    ]);
    colorContainer.appendChild(starHeader);

    if (isStarredExpanded) {
      const starBox = el('div', { style: { marginTop: '8px' } });
      if (starredColors.length === 0) {
        starBox.appendChild(el('div', { style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '12px', padding: '8px', background: 'var(--bg)', borderRadius: '6px', border: '1px dashed rgba(0,0,0,.1)' }, text: '暂无收藏颜色' }));
      } else {
        const starredWrap = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '10px', background: 'var(--bg)', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)' } });
        starredColors.forEach((item) => {
          const c = item.c;
          const realIndex = presetColors.findIndex(p => p.c === c);
          const isChecked = selectedColorIndices.has(realIndex);
          const isTransparent = c === 'transparent';

          let isSelected = false;
          if (activeColorType === 'text') isSelected = (selectedColor === c);
          if (activeColorType === 'bg') isSelected = (selectedBgColor === c);
          if (activeColorType === 'border') isSelected = (selectedBorderColor === c);

          const starCircle = el('div', {
            style: { width: '18px', height: '18px', borderRadius: '50%', background: isTransparent ? 'var(--bg)' : c, backgroundImage: isTransparent ? 'linear-gradient(...)' : 'none', cursor: 'pointer', border: isChecked ? '2px solid #fff' : (isSelected ? '2px solid var(--primary)' : '2px solid transparent'), boxShadow: isChecked ? '0 0 0 1px rgba(0,0,0,0.2)' : 'none', transform: isSelected ? 'scale(1.15)' : 'scale(1)', transition: 'all 0.15s', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' },
            onMouseDown: (e) => e.preventDefault(),
            onClick: () => {
              if (isColorManageMode) {
                //管理模式：点击是勾选
                if (selectedColorIndices.has(realIndex)) selectedColorIndices.delete(realIndex); else selectedColorIndices.add(realIndex);
                renderContent(null);
              } else {
                //普通模式：点击是选色
                if (activeColorType === 'text') selectedColor = c;
                else if (activeColorType === 'bg') selectedBgColor = c;
                else if (activeColorType === 'border') selectedBorderColor = c;
                renderContent(null);
              }
            }
          }, [isChecked ? el('span', { text: '✓', style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' } }) : null]);
          starredWrap.appendChild(starCircle);
        });
        starBox.appendChild(starredWrap);
      }
      colorContainer.appendChild(starBox);
    }

    // ================= 5. 卡片标签列表（状态持久化折叠） =================
    const currentList = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '160px', overflowY: 'auto' } });
    if (currentTags.length === 0) {
      currentList.appendChild(el('div', { text: '暂无标签', style: { textAlign: 'center', padding: '12px', color: 'var(--text-2)', fontSize: '13px' } }));
    } else {
      currentTags.forEach((tag, index) => {
        const isSelected = selectedIndices.has(index);
        currentList.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 8px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid rgba(0,0,0,.04)' } }, [
          el('input', {
            type: 'checkbox', checked: isSelected, style: { margin: 0, width: '14px', height: '14px' },
            onChange: (e) => { if (e.target.checked) selectedIndices.add(index); else selectedIndices.delete(index); renderContent(); }
          }),
          el('span', { style: { color: tag.color, backgroundColor: tag.bgColor, border: tag.borderColor !== 'transparent' ? `1px solid ${tag.borderColor}` : 'none', padding: '2px 6px', borderRadius: '4px', fontSize: '13px', fontWeight: '600', flex: '1' }, innerHTML: tag.html || tag.text }),
          el('button', { class: 'btn btn-sm btn-ghost', text: '✏️', style: { padding: '2px 6px', minHeight: 'auto' }, onClick: () => { editingIndex = index; currentHtmlContent = tag.html || ''; selectedColor = tag.color; selectedBgColor = tag.bgColor; selectedBorderColor = tag.borderColor; renderContent(currentHtmlContent); } }),
          el('button', { class: 'btn btn-sm btn-ghost', text: tag.starred ? '⭐' : '☆', style: { padding: '2px 6px', minHeight: 'auto' }, onClick: () => { currentTags[index].starred = !currentTags[index].starred; renderContent(); } })
        ]));
      });
    }

    const listActions = el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', onClick: () => { currentTags.forEach((_, i) => selectedIndices.add(i)); renderContent(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', onClick: () => { selectedIndices.clear(); renderContent(); } }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: '删除选中', disabled: selectedIndices.size === 0, onClick: () => {
          if (selectedIndices.size === 0) return;
          if (!confirm(`确定要删除选中的 ${selectedIndices.size} 个标签吗？`)) return;
          currentTags = currentTags.filter((_, i) => !selectedIndices.has(i));
          selectedIndices.clear(); renderContent();
        }
      })
    ]);

    //根据 isTagListCollapsed 的状态决定是否显示
    const listContainer = el('div', {
      style: { display: isTagListCollapsed ? 'none' : 'block' }
    }, [currentList, listActions]);

    // 阻止内部点击冒泡，防止误触外部重绘
    listContainer.onclick = (e) => e.stopPropagation();

    const listHeader = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', marginTop: '16px', marginBottom: '8px', paddingBottom: '4px', borderBottom: '1px dashed rgba(0,0,0,.1)' },
      onClick: (e) => {
        e.stopPropagation();
        isTagListCollapsed = !isTagListCollapsed; //  切换状态
        renderContent(); //  重绘应用状态
      }
    }, [
      el('span', { text: `📁 当前卡片标签 (${currentTags.length})`, style: { fontWeight: 'bold', fontSize: '13px', color: 'var(--text-2)' } }),
      el('span', { text: isTagListCollapsed ? '▸' : '▾', style: { fontSize: '14px' } })
    ]);

    box.appendChild(listHeader);
    box.appendChild(listContainer);
  };

  renderContent(null);
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

// ================= 全局通用文件夹卡片（支持无限嵌套 + 批量模式） =================
// 首页/文件夹列表一次渲染几十上百个 taskCard。原先每个 taskCard 都反复全量扫描
// getTasks()/getPoints()/getFolderPdfs() 并递归统计（O(文件夹数² × 卡片数)），
// 这里按「一次同步渲染批次」缓存统计结果，批次结束（下一个宏任务）自动失效。
function getTaskCardStats() {
  const cached = window.__kgTaskCardStats;
  if (cached) return cached;

  const tasks = store.getTasks();
  const childrenByParent = new Map();
  tasks.forEach(t => {
    const pid = t.parentId || null;
    if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
    childrenByParent.get(pid).push(t);
  });

  // 直接挂在各文件夹上的卡片数（口径同 store.getPoints(folderId)：taskId 或 chapterId 命中）
  const directPoints = new Map();
  const addPoint = (id) => { if (id) directPoints.set(id, (directPoints.get(id) || 0) + 1); };
  (store.getPoints() || []).forEach(p => {
    if (!p || p.deletedAt) return;
    const a = p.taskId || null, b = p.chapterId || null;
    addPoint(a);
    if (b && b !== a) addPoint(b);
  });

  // 直接挂在各文件夹上的 PDF 数
  const directFiles = new Map();
  if (typeof store.getFolderPdfs === 'function') {
    (store.getFolderPdfs() || []).forEach(x => {
      if (!x || x.deletedAt || !x.folderId) return;
      directFiles.set(x.folderId, (directFiles.get(x.folderId) || 0) + 1);
    });
  }

  const pointMemo = new Map(), fileMemo = new Map();
  const sumTree = (id, memo, direct, visiting) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let n = direct.get(id) || 0;
    (childrenByParent.get(id) || []).forEach(ch => { n += sumTree(ch.id, memo, direct, visiting); });
    visiting.delete(id);
    memo.set(id, n);
    return n;
  };

  const stats = {
    tasks,
    childrenByParent,
    countPoints: (id) => sumTree(id, pointMemo, directPoints, new Set()),
    countFiles: (id) => sumTree(id, fileMemo, directFiles, new Set()),
  };
  window.__kgTaskCardStats = stats;
  setTimeout(() => {
    if (window.__kgTaskCardStats === stats) window.__kgTaskCardStats = null;
  }, 0);
  return stats;
}

export function taskCard(task, currentFolderId, depth = 0) {
  const isBatchMode = window.multiSelectMode === true;
  const isSelected = isBatchMode && window.selectedIds && window.selectedIds.has(task.id);

  // 使用全局集合记录状态，避免重绘后状态丢失
  if (!window.__expandedTaskActions) window.__expandedTaskActions = new Set();
  const isActionsExpanded = window.__expandedTaskActions.has(task.id);

  const stats = getTaskCardStats();
  const allTasksNow = stats.tasks;
  const subFolders = stats.childrenByParent.get(task.id) || [];
  const hasSub = subFolders.length > 0;

  // 层级联动勾选：勾选/取消父文件夹时，连同所有子孙文件夹一起切换
  const collectDescendantIds = (id, acc, guard) => {
    if (guard > 50) return acc;
    allTasksNow.forEach(t => {
      if (t.parentId === id && !acc.has(t.id)) {
        acc.add(t.id);
        collectDescendantIds(t.id, acc, guard + 1);
      }
    });
    return acc;
  };
  const toggleTaskSelection = (id, checked) => {
    const sel = window.selectedIds;
    if (!sel) return;
    const ids = collectDescendantIds(id, new Set([id]), 0);
    ids.forEach(fid => { if (checked) sel.add(fid); else sel.delete(fid); });
    if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal();
  };

  let collapsedList = [];
  try { collapsedList = JSON.parse(localStorage.getItem('kg_collapsed_folders') || '[]'); } catch (e) { }
  const isCollapsed = isBatchMode ? false : collapsedList.includes(task.id);

  const totalPointCount = stats.countPoints(task.id);
  const totalFileCount = stats.countFiles(task.id);
  const indent = depth > 0 ? depth * 10 : 0;

  const cardEl = el('div', {
    class: 'card' + (isSelected ? ' selected' : ''),
    'data-id': task.id,
    style: {
      display: 'flex', flexDirection: 'column', gap: '0px', cursor: 'pointer',
      marginBottom: '0px', // 稍微留一点点缝，避免太贴
      marginLeft: indent + 'px',
      borderLeft: depth > 0 ? '2px solid rgba(142,202,230,0.5)' : 'none',
      padding: '2px 8px',
      background: 'rgba(142,202,230,0.02)', // 加深底色，变成淡蓝灰
      boxShadow: '0 1px 3px rgba(0,0,0,0.001)', // 加一点极轻的阴影，增加立体感
      border: isSelected ? '2px solid var(--primary)' : '1px solid rgba(142,202,230,0.1)', // 边框也略微染点蓝
      borderTop: depth === 0 ? '2px solid var(--primary)' : '1px solid rgba(142,202,230,0.2)',
      borderRadius: '6px',
      boxSizing: 'border-box'
    },
    onClick: (e) => {
      if (e.target.closest('.toggle-btn') || e.target.closest('.card-actions') || e.target.closest('input')) return;

      if (isBatchMode) {
        toggleTaskSelection(task.id, !isSelected);
        return;
      }

      try {
        window.location.hash = `#/folder/${task.id}`;
      } catch (err) {
        console.error("跳转出错:", err);
        alert("跳转失败，请看控制台");
      }
    },
  }, [
    el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
      el('div', { style: { display: 'flex', alignItems: 'center', flex: '1', minWidth: 0 } }, [
        isBatchMode ? el('input', {
          type: 'checkbox', checked: isSelected, style: { marginRight: '6px', flexShrink: '0' },
          onChange: (e) => {
            toggleTaskSelection(task.id, e.target.checked);
          }
        }) : null,

        (!isBatchMode && hasSub) ? el('span', {
          class: 'toggle-btn',
          style: { cursor: 'pointer', color: 'var(--text-2)', fontSize: '12px', padding: '2px 6px', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' },
          text: isCollapsed ? '▸' : '▾',
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();

            let current = [];
            try { current = JSON.parse(localStorage.getItem('kg_collapsed_folders') || '[]'); } catch (err) { }
            const set = new Set(current);
            if (set.has(task.id)) {
              set.delete(task.id); // 展开
            } else {
              set.add(task.id);    // 折叠
            }
            localStorage.setItem('kg_collapsed_folders', JSON.stringify([...set]));

            const thisCard = e.target.closest('.card');
            if (thisCard && thisCard.nextElementSibling && thisCard.nextElementSibling.classList.contains('sub-folder-container')) {
              const subContainer = thisCard.nextElementSibling;
              const isHidden = subContainer.style.display === 'none';
              subContainer.style.display = isHidden ? 'flex' : 'none';
              e.target.textContent = isHidden ? '▾' : '▸';

              if (isHidden) {
                const scrollToLastChild = () => {
                  const viewContainer = document.getElementById('view');
                  if (!viewContainer) return;
                  const viewRect = viewContainer.getBoundingClientRect();
                  const subRect = subContainer.getBoundingClientRect();
                  const subBottomInContent = (subRect.bottom - viewRect.top) + viewContainer.scrollTop;
                  const padding = 60;
                  const maxScroll = Math.max(0, viewContainer.scrollHeight - viewContainer.clientHeight);
                  let targetY = subBottomInContent - viewContainer.clientHeight + padding;
                  targetY = Math.max(0, Math.min(targetY, maxScroll));
                  if (Math.abs(targetY - viewContainer.scrollTop) < 2) return;
                  try {
                    viewContainer.scrollTo({ top: targetY, behavior: 'smooth' });
                  } catch (err) {
                    viewContainer.scrollTop = targetY;
                  }
                };
                requestAnimationFrame(() => { requestAnimationFrame(scrollToLastChild); });
                setTimeout(scrollToLastChild, 120);
              }

            } else {
              if (window.currentPageRefresh) window.currentPageRefresh();
            }
          }
        }) : el('span', { style: { width: isBatchMode ? '0' : '24px', display: 'inline-block' } }),

        el('div', {
          class: 'card-title',
          style: { display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden', whiteSpace: 'nowrap', fontWeight: '600', fontSize: '14px' }
        }, [
          ...(task.statusTags || (task.statusIcon ? [{ text: task.statusIcon, color: task.statusColor }] : [])).map(tag =>
            el('span', {
              style: { color: tag.color || '#ff4757', fontSize: '11px', padding: '0 4px', borderRadius: '4px', background: 'transparent', border: `1px solid ${tag.borderColor !== undefined ? tag.borderColor : (tag.color || '#ff4757')}`, flexShrink: 0, lineHeight: 1.2, fontWeight: '500' },
              innerHTML: tag.html || tag.text
            })
          ),
          el('span', { text: `📁 ${task.name}`, style: { overflow: 'hidden', textOverflow: 'ellipsis' } })
        ])
      ]),

      // ================= 右侧操作区 =================
      el('div', { class: 'card-actions', style: { display: 'flex', gap: '4px', alignItems: 'center' } }, [

        // 左侧：卡片数量统计（永远显示，字号缩小到 11px）
        el('span', { style: { fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap' } }, `💡 ${totalPointCount} 张卡片`),

        // 中间：展开后的操作按钮组
        isActionsExpanded && !isBatchMode ? el('div', {
          style: {
            display: 'flex',
            gap: '6px',
            alignItems: 'center',
            marginRight: '6px',
            animation: 'fadeIn 0.15s ease'
          }
        }, [
          // 子文件夹统计也放进抽屉里，排在最前面
          hasSub ? el('span', { style: { fontSize: '10px', color: 'var(--text-2)', whiteSpace: 'nowrap', marginRight: '2px' } }, `📁 ${subFolders.length} 个文件夹`) : null,
          totalFileCount > 0 ? el('span', { style: { fontSize: '10px', color: 'var(--text-2)', whiteSpace: 'nowrap', marginRight: '2px' } }, `📄 ${totalFileCount} 个文件`) : null,

          el('button', {
            class: 'btn btn-sm btn-ghost', text: '🏷️',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
            title: '管理状态标签',
            onClick: (e) => { e.stopPropagation(); showStatusTagManager(task); }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '➕📁',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '30px', minWidth: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center' }, title: '新建子文件夹',
            onClick: (e) => {
              e.stopPropagation();
              let folderName = prompt('输入子文件夹名称：');
              if (!folderName || !folderName.trim()) return;
              let finalName = folderName.trim();
              const siblings = store.getTasks().filter(t => t.parentId === task.id && !t.deletedAt);
              let baseName = finalName;
              let counter = 1;
              while (siblings.some(t => t.name === finalName)) {
                finalName = `${baseName} (${counter})`;
                counter++;
              }
              const newTask = store.createTask({ name: finalName, parentId: task.id });
              toastSuccess(`子文件夹「${finalName}」已创建`);

              // 自动展开父文件夹
              let collapsedList = [];
              try { collapsedList = JSON.parse(localStorage.getItem('kg_collapsed_folders') || '[]'); } catch (err) { }
              const set = new Set(collapsedList);
              if (set.has(task.id)) {
                set.delete(task.id);
                localStorage.setItem('kg_collapsed_folders', JSON.stringify([...set]));
              }

              // 先刷新侧边栏，再刷新主视图
              if (typeof window.renderSidebarGlobal === 'function') {
                window.renderSidebarGlobal();
              } else if (typeof window.renderSidebar === 'function') {
                window.renderSidebar();
              }

              if (typeof window.__currentFolderRefresh === 'function') {
                window.__currentFolderRefresh();
              } else if (typeof window.currentPageRefresh === 'function') {
                window.currentPageRefresh();
              } else if (window.location.hash.includes('#/folder/')) {
                window.dispatchEvent(new HashChangeEvent('hashchange'));
              } else {
                window.location.reload();
              }

              setTimeout(() => {
                const viewContainer = document.getElementById('view');
                if (viewContainer) viewContainer.scrollTo({ top: viewContainer.scrollHeight, behavior: 'smooth' });
              }, 150);
              setTimeout(() => {
                const viewContainer = document.getElementById('view');
                if (viewContainer) viewContainer.scrollTo({ top: viewContainer.scrollHeight, behavior: 'smooth' });
              }, 100);
            }
          }),
          // 详情按钮（加在编辑按钮后面）
          el('button', {
            class: 'btn btn-sm btn-ghost',
            style: { padding: '0 6px', height: '24px', minHeight: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
            title: '文件夹详情',
            onClick: (e) => {
              e.stopPropagation(); // 防止触发展开文件夹

              // 1. 统计卡片和字数
              const points = store.getPoints(task.id) || [];
              let totalChars = 0;
              points.forEach(p => {
                const plainText = (p.content || '').replace(/<[^>]+>/g, '');
                totalChars += plainText.length;
              });

              // 2. 估算体积
              const roughSize = (JSON.stringify(points).length + JSON.stringify(task).length) / 1024;
              const sizeStr = roughSize > 1024 ? (roughSize / 1024).toFixed(2) + ' MB' : roughSize.toFixed(1) + ' KB';

              // 3. 时间兼容
              const createTime = task.createdAt ? new Date(task.createdAt).toLocaleString() : '未知';
              const updateTime = task.updatedAt ? new Date(task.updatedAt).toLocaleString() : createTime;

              // 4. 弹窗详情
              const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 }, onClick: (ev) => { if (ev.target === mask) mask.remove(); } });
              const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px', padding: '16px' }, onPointerdown: ev => ev.stopPropagation() }, [
                el('h3', { text: '📁 文件夹详情', style: { marginTop: 0, marginBottom: '12px', fontSize: '16px' } }),
                el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' } }, [
                  el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '名称:', style: { color: 'var(--text-2)' } }), el('span', { text: task.name, fontWeight: 'bold' })]),
                  el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '包含卡片:', style: { color: 'var(--text-2)' } }), el('span', { text: `${points.length} 张` })]),
                  el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '总字数:', style: { color: 'var(--text-2)' } }), el('span', { text: `约 ${totalChars} 字` })]),
                  el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '占用体积:', style: { color: 'var(--text-2)' } }), el('span', { text: sizeStr })]),
                  el('div', { style: { display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #eee', paddingTop: '8px' } }, [el('span', { text: '创建时间:', style: { color: 'var(--text-2)' } }), el('span', { text: createTime })]),
                  el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { text: '最后修改:', style: { color: 'var(--text-2)' } }), el('span', { text: updateTime })]),
                ]),
                el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '16px' } }, [
                  el('button', { class: 'btn btn-sm btn-primary', text: '知道了', onClick: () => mask.remove() })
                ])
              ]);
              mask.appendChild(box);
              document.body.appendChild(mask);
            }
          }, [
            // 这里的 SVG 就是一个普通的 i (信息图标)
            el('span', { innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`, style: { display: 'flex', pointerEvents: 'none' } })
          ]),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '📄',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' }, title: '复制到...',
            onClick: (e) => { e.stopPropagation(); if (typeof window.copyTaskTo === 'function') window.copyTaskTo(task.id); }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '🚚',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
            title: '移动到...',
            onClick: (e) => { e.stopPropagation(); if (typeof window.moveTaskTo === 'function') window.moveTaskTo(task.id); }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '✏️',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' }, title: '编辑文件夹',
            onClick: (e) => { e.stopPropagation(); navigate(`#/edit-task/${task.id}`); }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '🗑',
            style: { padding: '0', height: '20px', minHeight: '20px', width: '24px', minWidth: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--danger)' }, title: '删除文件夹',
            onClick: async (e) => {
              e.stopPropagation();
              if (await confirmBox({ title: '删除文件夹', message: `「${task.name}」及其卡片将进入回收站`, danger: true, confirmText: '删除' })) {
                store.deleteTask(task.id);
                toastSuccess('已移入回收站');
                if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal(); else window.location.reload();
              }
            },
          }),
        ]) : null,

        // 最右侧：小箭头/三个点按钮
        !isBatchMode ? el('button', {
          class: 'btn btn-sm btn-ghost',
          style: { width: '24px', minWidth: '24px', height: '24px', minHeight: '24px', padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-2)', fontSize: '14px', flexShrink: '0' },
          text: isActionsExpanded ? '‹' : '⋮',
          title: isActionsExpanded ? '收起操作' : '展开操作',
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (isActionsExpanded) {
              window.__expandedTaskActions.delete(task.id);
            } else {
              window.__expandedTaskActions.add(task.id);
            }
            if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal();
            else if (typeof window.currentPageRefresh === 'function') window.currentPageRefresh();
            else window.location.reload();
          }
        }) : null
      ])
    ]),

    task.note ? el('div', { style: { fontSize: '12px', color: 'var(--text-2)', lineHeight: '1.2' }, text: task.note }) : null,
  ]);

  // 递归渲染子文件夹
  if (hasSub) {
    const subContainer = el('div', {
      class: 'sub-folder-container',
      style: { display: isCollapsed ? 'none' : 'flex', flexDirection: 'column', paddingLeft: '0px' }
    });
    subFolders.forEach(sub => {
      subContainer.appendChild(taskCard(sub, currentFolderId, depth + 1));
    });
    return el('div', { style: { background: 'transparent' } }, [cardEl, subContainer]);
  }
  return cardEl;
}

// ================= 🏷️ 状态标签管理面板 =================
export function showStatusTagManager(task, opts) {
  // 颜色转换辅助函数
  function hexToRgb(hex) {
    if (!hex || hex === 'transparent') return '';
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `${r}, ${g}, ${b}`;
  }

  // ==========================================
  // 1. 初始化数据（分离展示：自己的标签可编辑，子文件夹标签仅展示）
  // ==========================================
  let currentTags = [];
  let isListCollapsed = true; // 默认收起

  // ① 先加自己的标签
  if (Array.isArray(task.statusTags)) {
    currentTags = JSON.parse(JSON.stringify(task.statusTags)).map(t => ({
      html: t.html || null, text: t.text || '',
      color: t.color || '#ff4757',
      bgColor: t.bgColor || 'transparent',
      borderColor: t.borderColor || 'transparent',
      starred: t.starred || false,
      isSubTag: false, isCardTag: false
    }));
  } else if (task.statusIcon) {
    currentTags = [{
      text: task.statusIcon, color: task.statusColor || '#ff4757',
      html: null, bgColor: 'transparent', borderColor: 'transparent', starred: false,
      isSubTag: false, isCardTag: false
    }];
  }

  // ② 深度遍历所有子孙文件夹
  let allRelatedTasks = [task];
  let queue = [task.id];
  while (queue.length > 0) {
    const currentId = queue.shift();
    const children = store.getTasks().filter(t => t.parentId === currentId);
    children.forEach(child => {
      allRelatedTasks.push(child);
      queue.push(child.id);
    });
  }

  // ③ 收集子文件夹的标签
  let subTagsAdded = new Set(currentTags.map(t => t.text));
  allRelatedTasks.forEach(subTask => {
    if (subTask.id === task.id) return;
    if (Array.isArray(subTask.statusTags)) {
      subTask.statusTags.forEach(tag => {
        if (!subTagsAdded.has(tag.text)) {
          subTagsAdded.add(tag.text);
          currentTags.push({
            html: tag.html || null, text: tag.text || '',
            color: tag.color || '#ff4757',
            bgColor: tag.bgColor || 'transparent',
            borderColor: tag.borderColor || 'transparent',
            starred: tag.starred || false,
            isSubTag: true,
            isCardTag: false
          });
        }
      });
    }
  });

  // ④ 终极暴力收集：遍历所有未删除的卡片，只要卡片里有标签，就抓过来！
  const allPoints = store.getPoints();

  allPoints.forEach(p => {
    // 只要卡片没有被删除，且有标签数据
    if (!p.deletedAt && p.tags && Array.isArray(p.tags) && p.tags.length > 0) {
      p.tags.forEach(tag => {
        // 去重：如果这个标签还没加过
        if (!currentTags.some(t => t.text === tag.text)) {
          currentTags.push({
            html: tag.html || null,
            text: tag.text || '',
            color: tag.color || '#ff4757',
            bgColor: tag.bgColor || 'transparent',
            borderColor: tag.borderColor || 'transparent',
            starred: tag.starred || false,
            isSubTag: false,
            isCardTag: true // 这是来自卡片的标签
          });
        }
      });
    }
  });

  // ==========================================
  // 2. 颜色库初始化
  // ==========================================
  // 1. 基础预设与本地存储读取
  const defaultColors = [
    { c: '#ff4757', s: false }, { c: '#2ed573', s: false }, { c: '#1e90ff', s: true },
    { c: '#ffa502', s: false }, { c: '#8e44ad', s: false }, { c: '#747d8c', s: false },
    { c: '#ff9ff3', s: false }, { c: '#f368e0', s: false },
    { c: '#000000', s: false }, { c: '#000080', s: false }, { c: 'transparent', s: false }
  ];

  // 先安全读取，如果为空数组则强制用默认值补齐
  let storedColors = [];
  try {
    storedColors = JSON.parse(localStorage.getItem('kg_tag_colors')) || [];
  } catch (e) {
    storedColors = [];
  }

  let presetColors = storedColors.length > 0 ? storedColors : JSON.parse(JSON.stringify(defaultColors));
  if (storedColors.length === 0) {
    localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
  }

  // 2. 定义 8 个「绝对防删」强制色
  const forcedColors = [
    { c: '#000000', s: true, isForced: true }, // 黑
    { c: '#000080', s: true, isForced: true }, // 藏青
    { c: 'transparent', s: true, isForced: true }, // 透明
    { c: '#1e90ff', s: true, isForced: true }, // 亮蓝
    { c: '#ff4757', s: true, isForced: true }, // 红
    { c: '#2ed573', s: true, isForced: true }, // 绿
    { c: '#8e44ad', s: true, isForced: true }, // 紫
    { c: '#f368e0', s: true, isForced: true }  // 粉
  ];

  // 3. 剥离旧的强制色，确保强制色永远排在最前面且带保护标记
  forcedColors.forEach(fc => {
    presetColors = presetColors.filter(p => p.c !== fc.c); // 去重
    presetColors.unshift(fc); // 放在最前
  });

  // 4. 兼容并补齐你在 defaultColors 里定义的普通颜色（不覆盖强制色）
  defaultColors.forEach(dc => {
    if (!presetColors.some(p => p.c === dc.c)) {
      presetColors.push(dc);
    }
  });

  // 5. 将最终结果写回本地存储
  localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));

  // 3. 状态变量
  let activeColorType = 'text'; // text | bg | border
  let selectedColor = '#ff4757';
  let selectedBgColor = 'transparent';
  let selectedBorderColor = 'transparent';

  let isColorManageMode = false;
  let isStarredExpanded = false;
  const selectedColorIndices = new Set();
  const selectedIndices = new Set();
  let editingIndex = -1;

  let currentHtmlContent = editingIndex > -1 ? (currentTags[editingIndex].html || '') : '';
  let savedRange = null;
  let editorRef = null;

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
  const box = el('div', {
    class: 'confirm-box confirm-box--compact',
    style: {
      maxWidth: '420px', // 稍微收窄一点
      width: '95%',
      padding: '12px 16px', // 缩小内边距
      maxHeight: '85vh',
      overflowY: 'auto'
    }
  });

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel.rangeCount > 0 && editorRef && editorRef.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    if (editorRef) {
      editorRef.focus();
      if (savedRange) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedRange);
      }
    }
  };

  // ================= 统一刷新渲染 =================
  //接收一个回显内容参数
  const renderContent = (initialContent = null) => {
    clear(box);
    // 顶部：标题 + 右上角的极小取消/保存
    box.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }
    }, [
      el('h3', { text: '🏷️ 状态标签管理', style: { margin: 0, fontSize: '16px' } }),
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { padding: '2px 8px', height: '24px', minHeight: 'auto', fontSize: '12px' },
          onClick: () => mask.remove()
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '保存',
          style: { padding: '2px 8px', height: '24px', minHeight: 'auto', fontSize: '12px' },
          onClick: () => {
            // 安全获取当前的 ID（无论它是文件夹 ID 还是卡片 ID）
            const targetId = (typeof task !== 'undefined' && task?.id)
              || (typeof taskId !== 'undefined' && taskId)
              || window.currentFolderId;

            if (!targetId) {
              return toastError('无法获取当前归属，保存失败');
            }

            // 把你原本“保存全部”里的逻辑放在这里
            const ownTagsToSave = currentTags.filter(t => !t.isCardTag && !t.isSubTag).map(t => {
              const { isCardTag, isSubTag, ...rest } = t;
              return rest;
            });

            // PDF 等非文件夹对象复用这套标签管理器：交给调用方自己保存
            if (opts && typeof opts.onSave === 'function') {
              opts.onSave(ownTagsToSave);
              toastSuccess('标签已更新');
              mask.remove();
              return;
            }

            // 判断是保存给文件夹还是保存给卡片
            const taskObj = store.getTask(targetId);
            if (taskObj) {
              store.updateTask(targetId, { statusTags: ownTagsToSave });
            } else {
              store.updatePoint(targetId, { tags: ownTagsToSave });
            }

            toastSuccess('标签已更新');
            if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal();
            mask.remove();
          }
        }),
      ])
    ]));

    // ================= 2. 中部：输入区 =================
    //在最外层声明，避免弹窗内外作用域冲突
    const currentExternalChars = JSON.parse(localStorage.getItem('kg_external_chars')) || [];

    const toolbar = el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap' } }, [
      // 1. 常用字按钮（包含弹窗）
      (() => {
        const wrap = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } });

        wrap.appendChild(el('button', {
          class: 'btn btn-sm btn-ghost',
          text: '📝 常用字',
          style: { fontWeight: 'bold', padding: '2px 8px' },
          onMousedown: e => e.preventDefault(),
          onClick: (e) => {
            e.preventDefault();

            // 弹窗读取最新数据
            const DEFAULT_WORDS = ['∵', '∴', '≈', '≠', '＜', '＞', '≤', '≥', '→', '←'];
            let allWords = [];
            try {
              allWords = JSON.parse(localStorage.getItem('kg_common_words')) || [];
            } catch (e) { allWords = []; }

            let presetWords = allWords.filter(w => DEFAULT_WORDS.includes(w));
            let customWords = allWords.filter(w => !DEFAULT_WORDS.includes(w));

            // 如果预设字符全部被清空或丢失了，强制把 DEFAULT_WORDS 补回去！
            if (presetWords.length === 0) {
              presetWords = [...DEFAULT_WORDS];
              // 合并并保存回本地
              allWords = [...presetWords, ...customWords];
              localStorage.setItem('kg_common_words', JSON.stringify(allWords));
            }
            let externalChars = JSON.parse(localStorage.getItem('kg_external_chars')) || []; // 弹窗内单独的副本

            const mask = el('div', { class: 'confirm-mask', style: { zIndex: 100000, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
            const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '95%', padding: '12px 16px', maxHeight: '85vh', overflowY: 'auto' } });
            const insertChar = (w) => {
              mask.remove(); // 关闭弹窗

              // 给浏览器一丁点时间销毁弹窗，然后暴力抓取输入框
              setTimeout(() => {
                const realEditor = document.getElementById('tag-editor');
                if (!realEditor) return;

                realEditor.focus();
                const color = selectedColor === 'transparent' ? '#000000' : selectedColor;
                const htmlToInsert = `<span style="color:${color}">${w}</span>`;

                // 恢复选区（如果存在）
                const sel = window.getSelection();
                if (savedRange && realEditor.contains(savedRange.commonAncestorContainer)) {
                  try {
                    sel.removeAllRanges();
                    sel.addRange(savedRange);
                  } catch (err) { }
                }

                // 强行插入
                try {
                  if (sel.rangeCount > 0) {
                    document.execCommand('styleWithCSS', false, true);
                    document.execCommand('insertHTML', false, htmlToInsert);
                  } else {
                    realEditor.innerHTML += htmlToInsert;
                  }
                } catch (err) {
                  realEditor.innerHTML += htmlToInsert;
                }

                // 更新内容，并把光标塞到最后
                currentHtmlContent = realEditor.innerHTML;

                const finalSel = window.getSelection();
                if (finalSel.rangeCount > 0) {
                  const range = finalSel.getRangeAt(0);
                  const span = range.startContainer.previousSibling;
                  if (span && span.nodeType === 1 && span.tagName === 'SPAN') {
                    const newRange = document.createRange();
                    newRange.setStart(span.firstChild, span.firstChild.length);
                    newRange.collapse(true);
                    finalSel.removeAllRanges();
                    finalSel.addRange(newRange);
                  }
                }
                saveSelection();
              }, 20);
            };

            const renderMainPanel = () => {
              clear(box);
              box.appendChild(el('h4', { text: '选择常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

              const createBlock = (title, wordsArr, defaultCollapsed = false) => {
                if (wordsArr.length === 0) return null;
                let isCollapsed = defaultCollapsed;
                const block = el('div', { style: { marginBottom: '12px', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '6px' } });
                const header = el('div', {
                  style: { padding: '8px', background: 'var(--bg)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '13px' },
                  onClick: () => { isCollapsed = !isCollapsed; renderGrid(); }
                }, [el('span', { text: title }), el('span', { text: isCollapsed ? '▸' : '▾' })]);

                const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px', maxHeight: '150px', overflowY: 'auto' } });
                const renderGrid = () => {
                  clear(grid);
                  header.lastChild.textContent = isCollapsed ? '▸' : '▾';
                  if (isCollapsed) return;

                  wordsArr.forEach(w => {
                    grid.appendChild(el('button', {
                      class: 'btn btn-sm btn-ghost',
                      text: w,
                      style: { fontSize: '16px', padding: '2px 10px', border: '1px solid #ccc' },
                      onMousedown: e => e.preventDefault(),
                      onClick: () => insertChar(w)
                    }));
                  });
                };
                renderGrid();
                block.appendChild(header);
                block.appendChild(grid);
                return block;
              };

              const customBlock = createBlock('➕ 自定义字符', customWords);
              if (customBlock) box.appendChild(customBlock);
              const presetBlock = createBlock('🌟 预设字符', presetWords, true);
              if (presetBlock) box.appendChild(presetBlock);

              if (!customBlock && !presetBlock) {
                box.appendChild(el('div', { text: '暂无常用字符，请点击管理添加', style: { textAlign: 'center', color: 'var(--text-2)', padding: '20px' } }));
              }

              box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', marginTop: '8px' } }, [
                el('button', { class: 'btn btn-sm btn-ghost', text: '⚙️ 管理', onClick: renderManagePanel }),
                el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', onClick: () => mask.remove() })
              ]));
            };

            const renderManagePanel = () => {
              clear(box);
              box.appendChild(el('h4', { text: '📝 管理常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

              let selectedPreset = new Set();
              let selectedCustom = new Set();
              let selectedExternal = new Set();
              let externalCollapsed = true;

              const createManageBlock = (title, wordsArr, selectedSet, onDelete, collapsedState) => {
                const wrapper = el('div', { style: { marginBottom: '12px', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '6px' } });
                let isCollapsed = collapsedState.value;
                const header = el('div', {
                  style: { padding: '8px', background: 'var(--bg)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '13px' },
                  onClick: () => { isCollapsed = !isCollapsed; collapsedState.value = isCollapsed; renderAll(); }
                }, [el('span', { text: title }), el('span', { text: isCollapsed ? '▸' : '▾' })]);

                wrapper.appendChild(header);
                if (!isCollapsed) {
                  const tools = el('div', { style: { display: 'flex', gap: '6px', padding: '4px 8px', borderBottom: '1px solid rgba(0,0,0,0.05)', alignItems: 'center' } }, [
                    el('button', {
                      class: 'btn btn-sm btn-ghost', text: '📌 外置', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => {
                        if (selectedSet.size === 0) return;
                        selectedSet.forEach(i => {
                          if (!externalChars.includes(wordsArr[i])) externalChars.push(wordsArr[i]);
                        });
                        localStorage.setItem('kg_external_chars', JSON.stringify(externalChars));
                        renderAll();
                      }
                    }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { wordsArr.forEach((_, i) => selectedSet.add(i)); renderAll(); } }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { selectedSet.clear(); renderAll(); } }),
                    el('button', {
                      class: 'btn btn-sm btn-danger', text: '删除', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => {
                        if (selectedSet.size === 0) return;
                        onDelete();
                      }
                    })
                  ]);
                  wrapper.appendChild(tools);

                  const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '8px', maxHeight: '120px', overflowY: 'auto' } });
                  wordsArr.forEach((w, i) => {
                    const isChecked = selectedSet.has(i);
                    grid.appendChild(el('div', {
                      style: { padding: '2px 8px', fontSize: '16px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', background: isChecked ? 'var(--primary)' : 'transparent', color: isChecked ? '#fff' : 'inherit' },
                      onClick: () => { if (isChecked) selectedSet.delete(i); else selectedSet.add(i); renderAll(); }
                    }, [el('span', { text: w })]));
                  });
                  if (wordsArr.length === 0) grid.appendChild(el('div', { text: '暂无字符', style: { fontSize: '12px', color: 'var(--text-2)' } }));
                  wrapper.appendChild(grid);
                }
                return wrapper;
              };

              const presetCollapsed = { value: false };
              const customCollapsed = { value: false };

              const renderAll = () => {
                clear(box);
                box.appendChild(el('h4', { text: '📝 管理常用字符', style: { marginTop: 0, marginBottom: '12px' } }));

                box.appendChild(createManageBlock('➕ 自定义字符', customWords, selectedCustom, () => {
                  customWords = customWords.filter((_, i) => !selectedCustom.has(i));
                  selectedCustom.clear();
                  saveAllWords();
                  renderAll();
                }, customCollapsed));

                box.appendChild(createManageBlock('🌟 预设字符', presetWords, selectedPreset, () => {
                  presetWords = presetWords.filter((_, i) => !selectedPreset.has(i));
                  selectedPreset.clear();
                  saveAllWords();
                  renderAll();
                }, presetCollapsed));

                const renderExternalBlock = () => {
                  const wrapper = el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '16px', paddingTop: '12px' } });
                  const header = el('div', {
                    style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', marginBottom: '8px' },
                    onClick: () => { externalCollapsed = !externalCollapsed; renderAll(); }
                  }, [
                    el('span', { text: '📌 外置快捷列表', style: { fontWeight: 'bold', fontSize: '13px' } }),
                    el('span', { text: externalCollapsed ? '▸' : '▾', style: { fontSize: '14px' } })
                  ]);
                  wrapper.appendChild(header);

                  if (!externalCollapsed) {
                    const tools = el('div', { style: { display: 'flex', gap: '6px', padding: '4px 0', marginBottom: '8px' } }, [
                      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { externalChars.forEach((_, i) => selectedExternal.add(i)); renderAll(); } }),
                      el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => { selectedExternal.clear(); renderAll(); } }),
                      el('button', {
                        class: 'btn btn-sm btn-danger', text: '删除选中', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto' }, onClick: () => {
                          if (selectedExternal.size === 0) return;
                          externalChars = externalChars.filter((_, i) => !selectedExternal.has(i));
                          selectedExternal.clear();
                          localStorage.setItem('kg_external_chars', JSON.stringify(externalChars));
                          renderAll();
                        }
                      }),
                      el('div', { style: { flex: 1 } }),
                      el('button', {
                        class: 'btn btn-sm btn-ghost', text: '清空', style: { fontSize: '11px', padding: '2px 6px', height: '22px', minHeight: 'auto', color: 'var(--text-2)' }, onClick: () => {
                          if (!confirm('确定清空所有外置字符吗？')) return;
                          externalChars = [];
                          selectedExternal.clear();
                          localStorage.setItem('kg_external_chars', JSON.stringify(externalChars));
                          renderAll();
                        }
                      })
                    ]);
                    wrapper.appendChild(tools);

                    const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '8px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid rgba(0,0,0,.05)', minHeight: '40px' } });

                    if (externalChars.length === 0) {
                      grid.appendChild(el('span', { text: '暂无外置字符', style: { fontSize: '12px', color: 'var(--text-2)' } }));
                    } else {
                      externalChars.forEach((w, i) => {
                        const isChecked = selectedExternal.has(i);
                        grid.appendChild(el('div', {
                          style: { padding: '2px 8px', fontSize: '16px', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', background: isChecked ? 'var(--primary)' : 'transparent', color: isChecked ? '#fff' : 'inherit' },
                          onClick: () => { if (isChecked) selectedExternal.delete(i); else selectedExternal.add(i); renderAll(); }
                        }, [el('span', { text: w })]));
                      });
                    }
                    wrapper.appendChild(grid);
                  }
                  return wrapper;
                };
                box.appendChild(renderExternalBlock());

                const inputWrap = el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } });
                const inputEl = el('input', { type: 'text', style: { flex: 1, padding: '6px', borderRadius: '4px', border: '1px solid #ccc' }, placeholder: '输入自定义字符，回车添加' });
                const addBtn = el('button', {
                  class: 'btn btn-primary', text: '添加', onClick: () => {
                    const val = inputEl.value.trim();
                    if (!val) return;
                    if (presetWords.includes(val) || customWords.includes(val)) return toastError('该字符已存在');
                    customWords.push(val);
                    saveAllWords();
                    inputEl.value = '';
                    renderAll();
                  }
                });
                inputEl.onkeydown = (e) => { if (e.key === 'Enter') addBtn.click(); };
                inputWrap.appendChild(inputEl);
                inputWrap.appendChild(addBtn);
                box.appendChild(inputWrap);

                box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px', borderTop: '1px dashed rgba(0,0,0,.1)', paddingTop: '12px' } }, [
                  el('button', { class: 'btn btn-sm btn-ghost', text: '完成', onClick: renderMainPanel })
                ]));
              };

              const saveAllWords = () => {
                const finalWords = [...presetWords, ...customWords];
                localStorage.setItem('kg_common_words', JSON.stringify(finalWords));
              };

              renderAll();
            };

            renderMainPanel();
            mask.appendChild(box);
            mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
            document.body.appendChild(mask);
          }
        }));

        // 2. 渲染外置快捷字符
        if (currentExternalChars.length > 0) {
          currentExternalChars.forEach(w => {
            wrap.appendChild(el('button', {
              class: 'btn btn-sm btn-ghost',
              text: w,
              title: '快捷插入',
              style: {
                fontSize: '13px', padding: '0 5px', height: '22px', minHeight: 'auto',
                background: 'var(--bg)', border: '1px solid rgba(0,0,0,0.12)',
                borderRadius: '4px', color: 'var(--text-1)', cursor: 'pointer'
              },
              // 阻止默认事件，防止按下鼠标时输入框失去焦点
              onMouseDown: (e) => e.preventDefault(),
              onClick: (e) => {
                e.preventDefault();

                // 1. 实时获取输入框
                const realEditor = document.getElementById('tag-editor');
                if (!realEditor) return;

                // 2. 强行抢焦点
                realEditor.focus();

                // 3. 获取当前颜色
                const currentColor = selectedColor === 'transparent' ? '#000000' : selectedColor;
                const htmlToInsert = `<span style="color:${currentColor}">${w}</span>`;

                // 4. 还原光标（如果之前的丢了，就放最后面）
                const sel = window.getSelection();
                if (savedRange && realEditor.contains(savedRange.commonAncestorContainer)) {
                  try {
                    sel.removeAllRanges();
                    sel.addRange(savedRange);
                  } catch (err) { }
                }

                // 5. 执行插入（暴力兜底版）
                try {
                  if (sel.rangeCount > 0) {
                    // 如果有选区，用 execCommand 插入
                    document.execCommand('styleWithCSS', false, true);
                    document.execCommand('insertHTML', false, htmlToInsert);
                  } else {
                    // 如果没有选区，直接拼接 HTML 到末尾
                    realEditor.innerHTML += htmlToInsert;
                  }
                } catch (err) {
                  // 如果 execCommand 报错，直接拼接
                  realEditor.innerHTML += htmlToInsert;
                }

                // 6. 更新缓存内容
                currentHtmlContent = realEditor.innerHTML;

                // 7. 强行把光标移动到插入的内容后面（极其重要，否则你接着打字会回到最前面）
                const finalSel = window.getSelection();
                if (finalSel.rangeCount > 0) {
                  const range = finalSel.getRangeAt(0);
                  const span = range.startContainer.previousSibling;
                  if (span && span.nodeType === 1 && span.tagName === 'SPAN') {
                    const newRange = document.createRange();
                    newRange.setStart(span.firstChild, span.firstChild.length);
                    newRange.collapse(true);
                    finalSel.removeAllRanges();
                    finalSel.addRange(newRange);
                  }
                }

                saveSelection();
              }
            }));
          });
        }

        return wrap;
      })(),

      // 3. 分隔竖线
      el('div', { style: { width: '1px', height: '16px', background: 'rgba(0,0,0,0.15)', margin: '0 4px' } }),

      // 4. 加粗、斜体
      el('button', { class: 'btn btn-sm btn-ghost', text: 'B', style: { fontWeight: 'bold' }, onMousedown: e => e.preventDefault(), onClick: () => { document.execCommand('bold'); editorRef?.focus(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: 'I', style: { fontStyle: 'italic' }, onMousedown: e => e.preventDefault(), onClick: () => { document.execCommand('italic'); editorRef?.focus(); } }),
      el('span', { style: { fontSize: '12px', color: 'var(--text-2)', marginLeft: 'auto' }, text: '选中文字后点击颜色即可变色' })
    ]);
    box.appendChild(toolbar);

    const editor = el('div', {
      id: 'tag-editor', contentEditable: true, // 注意：如果你用的是卡片标签弹窗，这里可能是 card-tag-editor，请保持你的原 id 不变
      style: {
        width: '100%', boxSizing: 'border-box',
        padding: '6px 10px', // 缩小内边距
        borderRadius: '6px',
        border: '1px solid rgba(0,0,0,0.15)',
        backgroundColor: 'var(--bg)',
        outline: 'none',
        minHeight: '40px', // 从 60px 压到 40px，直接砍半
        maxHeight: '80px', // 从 120px 压到 80px
        overflowY: 'auto',
        fontSize: '14px',
        fontWeight: 'bold',
        transition: 'border-color 0.2s'
      },
      onFocus: (e) => { e.target.style.borderColor = 'var(--primary)'; },
      onBlur: (e) => { e.target.style.borderColor = 'rgba(0,0,0,0.15)'; },
      onMouseUp: saveSelection,
      onKeyUp: saveSelection,
      ref: (el) => { editorRef = el; },

      // 1. 拦截英文、数字，强行染色（不拦截，不 preventDefault，让浏览器自己插字）
      onKeyDown: (e) => {
        if (e.isComposing || e.key === 'Process' || e.ctrlKey || e.metaKey) return;
        if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') return;

        if (activeColorType === 'text' && selectedColor !== 'transparent' && e.key.length === 1) {
          document.execCommand('styleWithCSS', false, true);
          document.execCommand('foreColor', false, selectedColor);
        }
      },

      // 2. 拦截中文输入法上屏瞬间，强行刷色
      onCompositionEnd: (e) => {
        if (activeColorType === 'text' && selectedColor !== 'transparent') {
          // 直接触发原生命令，不需要 setTimeout，不需要替换节点
          document.execCommand('styleWithCSS', false, true);
          document.execCommand('foreColor', false, selectedColor);

          // 兜底：如果是极个别不听话的输入法，直接把纯文本替换掉
          setTimeout(() => {
            const sel = window.getSelection();
            if (!sel.rangeCount) return;
            const range = sel.getRangeAt(0);
            let node = range.startContainer;

            if (node.nodeType === 3 && node.parentNode === e.target) {
              const textContent = node.textContent;
              const offset = range.startOffset;
              const span = document.createElement('span');
              span.style.color = selectedColor;
              span.textContent = textContent;
              node.parentNode.replaceChild(span, node);

              const newRange = document.createRange();
              newRange.setStart(span.firstChild, offset);
              newRange.collapse(true);
              sel.removeAllRanges();
              sel.addRange(newRange);
            }
          }, 0);
        }
      },

      // 3. 纯记录，不干预
      onInput: (e) => {
        currentHtmlContent = e.target.innerHTML;
        saveSelection();
      }
    });
    box.appendChild(editor);

    //如果传入了编辑内容，等 50 毫秒后用原生 API 强塞进去！
    if (initialContent !== null && initialContent !== '') {
      setTimeout(() => {
        const realEditor = document.getElementById('tag-editor');
        if (realEditor) {
          realEditor.innerHTML = initialContent;

          // 把光标强行移到文字最后面
          const range = document.createRange();
          range.selectNodeContents(realEditor);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }, 50);
    }

    // 3. 添加标签按钮（加入全局防报错兜底）
    const actions = el('div', { style: { display: 'flex', gap: '8px', marginTop: '6px' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary',
        text: editingIndex === -1 ? '添加标签' : '保存修改',
        style: { flex: '1' },
        onClick: () => {
          // 动态抓取真实的输入框
          const realEditor = document.getElementById('tag-editor');
          const text = (realEditor ? realEditor.textContent : '').trim();
          let html = realEditor ? realEditor.innerHTML : currentHtmlContent;

          if (!text) {
            if (typeof toastError === 'function') toastError('标签内容不能为空');
            else alert('标签内容不能为空');
            return;
          }

          if (!html.includes('color:') && selectedColor !== 'transparent') {
            html = `<span style="color:${selectedColor}">${text}</span>`;
          }

          const newTag = {
            html: html, text: text,
            color: selectedColor, bgColor: selectedBgColor, borderColor: selectedBorderColor, starred: false
          };

          if (editingIndex > -1) {
            newTag.starred = currentTags[editingIndex].starred;
            currentTags[editingIndex] = newTag;
            editingIndex = -1;
          } else {
            if (!currentTags.some(t => t.text === text)) currentTags.push(newTag);
            else {
              if (typeof toastError === 'function') toastError('标签内容不能重复');
              else alert('标签内容不能重复');
              return;
            }
          }

          // 清空状态
          currentHtmlContent = '';
          selectedBgColor = 'transparent';
          selectedBorderColor = 'transparent';

          //  刷新界面，传入 null 避免把空字符串当成回显内容强行塞入
          renderContent(null);
        }
      }),
      editingIndex > -1 ? el('button', {
        class: 'btn btn-sm btn-ghost',
        text: '取消编辑',
        onClick: () => {
          editingIndex = -1;
          currentHtmlContent = '';
          selectedBgColor = 'transparent';
          selectedBorderColor = 'transparent';

          //  刷新界面，传入 null 避免把空字符串当成回显内容强行塞入
          renderContent(null);
        }
      }) : null
    ]);
    box.appendChild(actions);

    // 4. 底部：颜色配置区
    const colorContainer = el('div', { id: 'color-manager-wrap', style: { marginTop: '16px' } });
    box.appendChild(colorContainer);
    renderColorPanel(colorContainer);

    // ================= 5. 标签列表（状态持久化折叠） =================
    // 注意：需要在你这个函数外面（比如 renderContent 上面）定义 let isListCollapsed = true; 
    // 这样才能在 renderContent 重绘时记住状态。

    const currentList = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '160px', overflowY: 'auto', marginTop: '16px', marginBottom: '12px' } });
    if (currentTags.length === 0) {
      currentList.appendChild(el('div', { style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '13px', padding: '12px', border: '1px dashed rgba(0,0,0,.1)', borderRadius: '6px' }, text: '暂无标签' }));
    } else {
      currentTags.forEach((tag, index) => {
        const isSelected = selectedIndices.has(index);
        currentList.appendChild(el('div', {
          style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 8px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid rgba(0,0,0,.04)' }
        }, [
          el('input', { type: 'checkbox', checked: isSelected, style: { margin: 0, width: '14px', height: '14px' }, onChange: (e) => { if (e.target.checked) selectedIndices.add(index); else selectedIndices.delete(index); renderContent(null); } }),
          el('span', {
            style: {
              color: tag.color,
              backgroundColor: tag.bgColor,
              border: tag.borderColor !== 'transparent' ? `1px solid ${tag.borderColor}` : 'none',
              padding: '2px 6px', borderRadius: '4px', fontSize: '13px', fontWeight: '600', flex: '1', lineHeight: '1.2'
            },
            //智能拼接：[卡] 或 [子] 标识 + 原本内容
            innerHTML: (tag.isCardTag ? '<span style="color:#999;font-size:10px;margin-right:2px;">[卡]</span>' : '') +
              (tag.isSubTag ? '<span style="color:#999;font-size:10px;margin-right:2px;">[子]</span>' : '') +
              (tag.html || tag.text)
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '✏️', style: { padding: '2px 6px', minHeight: 'auto' }, onClick: () => {
              //如果这个标签属于子文件夹或卡片，就不允许在这里直接编辑
              if (tag.isCardTag) return toastError('这是卡片的专属标签，请去卡片内修改');
              if (tag.isSubTag) return toastError('这是子文件夹的专属标签，请去对应文件夹修改');

              editingIndex = index;
              currentHtmlContent = tag.html || tag.text;
              selectedColor = tag.color; selectedBgColor = tag.bgColor; selectedBorderColor = tag.borderColor;
              renderContent(currentHtmlContent);
            }
          }),
          el('button', { class: 'btn btn-sm btn-ghost', text: tag.starred ? '⭐' : '☆', style: { padding: '2px 6px', minHeight: 'auto' }, onClick: () => { currentTags[index].starred = !currentTags[index].starred; renderContent(null); } })
        ]));
      });
    }

    const currentActions = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', onClick: () => { currentTags.forEach((_, i) => selectedIndices.add(i)); renderContent(null); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', onClick: () => { selectedIndices.clear(); renderContent(null); } }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: '删除选中', disabled: selectedIndices.size === 0, onClick: () => {
          if (selectedIndices.size === 0) return;
          if (!confirm(`确定要删除选中的 ${selectedIndices.size} 个标签吗？`)) return;
          currentTags = currentTags.filter((_, i) => !selectedIndices.has(i));
          selectedIndices.clear(); renderContent(null);
        }
      })
    ]);

    //用 isListCollapsed 变量控制显示隐藏
    const listContainer = el('div', { style: { display: isListCollapsed ? 'none' : 'block' } }, [
      currentList,
      currentActions
    ]);
    // 阻止内部点击冒泡导致意外触发外部重绘
    listContainer.onclick = (e) => e.stopPropagation();

    const listHeader = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', marginTop: '16px', marginBottom: '8px', paddingBottom: '4px', borderBottom: '1px dashed rgba(0,0,0,.1)' },
      onClick: (e) => {
        e.stopPropagation();
        isListCollapsed = !isListCollapsed; //  修改状态
        renderContent(null); //  重新渲染以应用状态
      }
    }, [
      el('span', { text: `📁 当前文件夹标签 (${currentTags.length})`, style: { fontWeight: 'bold', fontSize: '13px', color: 'var(--text-2)' } }),
      el('span', { text: isListCollapsed ? '▸' : '▾', style: { fontSize: '14px' } }) // 根据状态显示箭头
    ]);

    box.appendChild(listHeader);
    box.appendChild(listContainer);
  };

  // ================= 颜色配置区渲染 =================
  const renderColorPanel = (container) => {
    clear(container);

    // 类型切换与工具栏
    const typeRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', alignItems: 'center' } }, [
      el('button', { class: `btn btn-sm ${activeColorType === 'text' ? 'btn-primary' : 'btn-ghost'}`, text: '文字', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'text'; renderContent(null); } }),
      el('button', { class: `btn btn-sm ${activeColorType === 'bg' ? 'btn-primary' : 'btn-ghost'}`, text: '背景', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'bg'; renderContent(null); } }),
      el('button', { class: `btn btn-sm ${activeColorType === 'border' ? 'btn-primary' : 'btn-ghost'}`, text: '边框', style: { padding: '2px 10px', fontSize: '12px' }, onClick: () => { activeColorType = 'border'; renderContent(null); } }),

      el('div', { style: { width: '1px', height: '14px', background: 'rgba(0,0,0,0.1)', margin: '0 4px' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '⭐ 收藏当前颜色',
        style: { padding: '2px 8px', fontSize: '11px', height: '22px', minHeight: 'auto', border: '1px dashed rgba(0,0,0,0.2)', borderRadius: '12px', color: 'var(--primary)' },
        onClick: () => {
          const targetColor = activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor);

          if (targetColor === 'transparent') {
            if (typeof toastError === 'function') toastError('透明色无需收藏');
            else alert('透明色无需收藏');
            return;
          }

          const existingIndex = presetColors.findIndex(p => p.c.toLowerCase() === targetColor.toLowerCase());
          if (existingIndex > -1) {
            if (presetColors[existingIndex].s) {
              if (typeof toastError === 'function') toastError('该颜色已在收藏中');
              else alert('该颜色已在收藏中');
              return;
            }
            presetColors[existingIndex].s = true;
          } else {
            presetColors.push({ c: targetColor, s: true });
          }

          localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
          isStarredExpanded = true;
          renderContent(null);

          if (typeof toastSuccess === 'function') toastSuccess('已加入收藏');
          else alert('已加入收藏');
        }
      }),
      el('div', {
        style: { display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', fontSize: '11px', color: 'var(--text-2)' },
        title: '当前选中的颜色'
      }, [
        el('span', { text: '当前:' }),
        el('div', {
          id: 'current-color-preview',
          style: {
            width: '18px', height: '18px', borderRadius: '50%',
            background: activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor),
            border: '1px solid rgba(0,0,0,0.2)',
            backgroundImage: (activeColorType === 'bg' && selectedBgColor === 'transparent') || (activeColorType === 'border' && selectedBorderColor === 'transparent')
              ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)'
              : 'none',
            backgroundSize: '8px 8px',
            backgroundPosition: '0 0, 4px 4px'
          }
        })
      ])
    ]);
    container.appendChild(typeRow);

    // ================= 1. 预设颜色区 =================
    const colorsWrap = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '10px', background: 'var(--bg)', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)' } });

    presetColors.forEach(item => {
      const c = item.c;
      const isTransparent = c === 'transparent'; //  必须放在最前面

      let isSelected = false;
      if (activeColorType === 'text') isSelected = (selectedColor === c);
      if (activeColorType === 'bg') isSelected = (selectedBgColor === c);
      if (activeColorType === 'border') isSelected = (selectedBorderColor === c);

      const colorCircle = el('div', {
        style: {
          width: '18px', height: '18px', borderRadius: '50%',
          background: isTransparent ? 'var(--bg)' : c,
          backgroundImage: isTransparent
            ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)'
            : 'none',
          backgroundSize: '8px 8px',
          backgroundPosition: '0 0, 4px 4px',
          cursor: 'pointer',
          border: isSelected ? '2px solid var(--primary)' : '2px solid transparent',
          boxShadow: isSelected ? '0 0 0 1px rgba(0,0,0,0.1)' : 'none',
          transform: isSelected ? 'scale(1.15)' : 'scale(1)',
          transition: 'all 0.15s',
          position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center'
        },
        onMouseDown: e => e.preventDefault(),
        onClick: () => {
          // 1. 更新颜色状态
          if (activeColorType === 'text') selectedColor = c;
          if (activeColorType === 'bg') selectedBgColor = c;
          if (activeColorType === 'border') selectedBorderColor = c;

          // 2. 局部更新右上角预览球
          const previewEl = document.getElementById('current-color-preview');
          if (previewEl) {
            if (isTransparent) {
              previewEl.style.background = 'var(--bg)';
              previewEl.style.backgroundImage = 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)';
              previewEl.style.backgroundSize = '8px 8px';
              previewEl.style.backgroundPosition = '0 0, 4px 4px';
            } else {
              previewEl.style.background = c;
              previewEl.style.backgroundImage = 'none';
            }
          }

          // 3. 局部更新所有颜色圆圈的选中状态
          Array.from(colorsWrap.children).forEach(child => {
            if (child.dataset.isColorBlock) {
              child.style.border = '2px solid transparent';
              child.style.boxShadow = 'none';
              child.style.transform = 'scale(1)';
              const oldCheck = child.querySelector('.check-icon');
              if (oldCheck) oldCheck.remove();
            }
          });

          // 4. 给当前选中的圆圈加框和打勾
          colorCircle.style.border = '2px solid var(--primary)';
          colorCircle.style.boxShadow = '0 0 0 1px rgba(0,0,0,0.1)';
          colorCircle.style.transform = 'scale(1.15)';

          if (!colorCircle.querySelector('.check-icon')) {
            colorCircle.appendChild(el('span', {
              class: 'check-icon', text: '✓',
              style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' }
            }));
          }
        }
      }, [
        isSelected ? el('span', {
          class: 'check-icon', text: '✓',
          style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' }
        }) : null
      ]);

      colorCircle.dataset.isColorBlock = 'true';
      colorsWrap.appendChild(colorCircle);
    });

    // 自定义颜色盘
    const currentDefault = activeColorType === 'text' ? selectedColor : (activeColorType === 'bg' ? selectedBgColor : selectedBorderColor);
    const customColorBox = el('div', {
      style: {
        width: '16px', height: '16px', borderRadius: '50%', position: 'relative',
        border: '1px dashed #999', cursor: 'pointer', background: 'var(--bg-card)',
        display: 'flex', alignItems: 'center', justifyContent: 'center'
      },
      title: '自定义颜色'
    }, [
      el('div', { text: '🎨', style: { fontSize: '10px', pointerEvents: 'none' } }),
      el('input', {
        type: 'color',
        style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' },
        value: currentDefault === 'transparent' ? '#ffffff' : currentDefault,
        onInput: (e) => {
          const val = e.target.value;
          if (activeColorType === 'text') {
            selectedColor = val;
            if (editorRef) {
              editorRef.focus();
              if (savedRange) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(savedRange);
              }
              //纯净版：只调用原生命令
              document.execCommand('styleWithCSS', false, true);
              document.execCommand('foreColor', false, val);
              currentHtmlContent = editorRef.innerHTML;
              saveSelection();
            }
          } else if (activeColorType === 'bg') {
            selectedBgColor = val;
          } else if (activeColorType === 'border') {
            selectedBorderColor = val;
          }

          const previewEl = document.getElementById('current-color-preview');
          if (previewEl) {
            previewEl.style.background = val;
            previewEl.style.backgroundImage = 'none';
          }
        }
      })
    ]);
    colorsWrap.appendChild(customColorBox);

    if ((activeColorType === 'bg' || activeColorType === 'border')) {
      colorsWrap.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: '清除', style: { padding: '2px 6px', fontSize: '11px', height: '20px', minHeight: 'auto' },
        onClick: () => {
          if (activeColorType === 'bg') selectedBgColor = 'transparent';
          if (activeColorType === 'border') selectedBorderColor = 'transparent';

          const previewEl = document.getElementById('current-color-preview');
          if (previewEl) {
            previewEl.style.background = 'var(--bg)';
            previewEl.style.backgroundImage = 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)';
            previewEl.style.backgroundSize = '8px 8px';
            previewEl.style.backgroundPosition = '0 0, 4px 4px';
          }

          // 把颜色圆圈的高亮也清空
          Array.from(colorsWrap.children).forEach(child => {
            if (child.dataset.isColorBlock) {
              child.style.border = '2px solid transparent';
              child.style.boxShadow = 'none';
              child.style.transform = 'scale(1)';
              const oldCheck = child.querySelector('.check-icon');
              if (oldCheck) oldCheck.remove();
            }
          });
        }
      }));
    }
    colorsWrap.appendChild(el('div', { style: { width: '1px', height: '18px', background: 'rgba(0,0,0,0.1)', margin: '0 4px' } }));
    container.appendChild(colorsWrap);

    // ================= 2. 收藏颜色区 =================
    //定义 starredColors
    const starredColors = presetColors.filter(item => item.s);

    // 分割线
    container.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,0.1)', marginTop: '8px', marginBottom: '8px' } }));

    const starHeader = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--text-2)' } }, [
      el('div', {
        style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontWeight: 'bold' },
        onClick: () => { isStarredExpanded = !isStarredExpanded; renderContent(null); }
      }, [
        el('span', { text: `⭐ 收藏颜色 (${starredColors.length})` }),
        el('span', { text: isStarredExpanded ? '▾' : '▸' })
      ]),
      //管理工具条（带全选/非全选/删除/恢复默认/管理）
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        isColorManageMode ? el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); presetColors.forEach((item, i) => { if (item.s) selectedColorIndices.add(i); }); renderContent(null); } }) : null,
        isColorManageMode ? el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); selectedColorIndices.clear(); renderContent(null); } }) : null,
        isColorManageMode ? el('button', {
          class: 'btn btn-sm btn-danger', text: `删除(${selectedColorIndices.size})`, style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' }, onClick: (e) => {
            e.stopPropagation();
            if (selectedColorIndices.size === 0) return;
            if (!confirm('确定删除选中的收藏颜色吗？')) return;
            selectedColorIndices.forEach(i => { if (presetColors[i]) presetColors[i].s = false; });
            localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
            selectedColorIndices.clear();
            isColorManageMode = false;
            renderContent(null);
          }
        }) : null,
        isColorManageMode ? el('button', {
          class: 'btn btn-sm btn-ghost', text: '恢复默认', style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto', color: 'var(--primary)' }, onClick: (e) => {
            e.stopPropagation();
            if (!confirm('确定要恢复系统默认吗？')) return;
            const defaultColorValues = defaultColors.map(d => d.c.toLowerCase());
            const customColorsMap = new Map();
            presetColors.forEach(p => { if (!defaultColorValues.includes(p.c.toLowerCase())) customColorsMap.set(p.c.toLowerCase(), p); });
            presetColors = [...JSON.parse(JSON.stringify(defaultColors)), ...Array.from(customColorsMap.values())];
            localStorage.setItem('kg_tag_colors', JSON.stringify(presetColors));
            selectedColorIndices.clear();
            isColorManageMode = false;
            isStarredExpanded = true;
            renderContent(null);
            if (typeof toastSuccess === 'function') toastSuccess('已恢复默认颜色'); else alert('已恢复默认颜色');
          }
        }) : null,
        el('button', { class: 'btn btn-sm btn-primary', text: isColorManageMode ? '完成' : '管理', style: { padding: '2px 6px', fontSize: '11px', height: '22px', minHeight: 'auto' }, onClick: (e) => { e.stopPropagation(); isColorManageMode = !isColorManageMode; selectedColorIndices.clear(); renderContent(null); } })
      ])
    ]);
    container.appendChild(starHeader);

    if (isStarredExpanded) {
      const starBox = el('div', { style: { marginTop: '8px' } });
      if (starredColors.length === 0) {
        starBox.appendChild(el('div', { style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '12px', padding: '8px', background: 'var(--bg)', borderRadius: '6px', border: '1px dashed rgba(0,0,0,.1)' }, text: '暂无收藏颜色，请点击上方“恢复默认”或添加星标' }));
      } else {
        const starredWrap = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '10px', background: 'var(--bg)', borderRadius: '8px', border: '1px solid rgba(0,0,0,.05)' } });
        starredColors.forEach((item) => {
          const c = item.c;
          const isTransparent = c === 'transparent';
          const realIndex = presetColors.findIndex(p => p.c === c);
          const isChecked = selectedColorIndices.has(realIndex);

          let isSelected = false;
          if (activeColorType === 'text') isSelected = (selectedColor === c);
          if (activeColorType === 'bg') isSelected = (selectedBgColor === c);
          if (activeColorType === 'border') isSelected = (selectedBorderColor === c);

          const starCircle = el('div', {
            style: {
              width: '18px', height: '18px', borderRadius: '50%',
              //透明色的渲染
              background: isTransparent ? 'var(--bg)' : c,
              backgroundImage: isTransparent
                ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)'
                : 'none',
              backgroundSize: '8px 8px',
              backgroundPosition: '0 0, 4px 4px',
              cursor: 'pointer',
              border: isChecked ? '2px solid #fff' : (isSelected ? '2px solid var(--primary)' : '2px solid transparent'),
              boxShadow: isChecked ? '0 0 0 1px rgba(0,0,0,0.2)' : 'none',
              transform: isSelected ? 'scale(1.15)' : 'scale(1)', transition: 'all 0.15s',
              position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center'
            },
            onMouseDown: (e) => e.preventDefault(),
            onClick: () => {
              if (isColorManageMode) {
                //管理模式：只负责勾选
                if (selectedColorIndices.has(realIndex)) selectedColorIndices.delete(realIndex);
                else selectedColorIndices.add(realIndex);
                renderContent(null);
              } else {
                //普通模式：切换颜色
                if (editorRef) currentHtmlContent = editorRef.innerHTML;

                if (activeColorType === 'text') selectedColor = c;
                else if (activeColorType === 'bg') selectedBgColor = c;
                else if (activeColorType === 'border') selectedBorderColor = c;

                if (editorRef && activeColorType === 'text') {
                  restoreSelection();
                  const sel = window.getSelection();
                  if (sel.rangeCount > 0) {
                    document.execCommand('styleWithCSS', false, true);
                    document.execCommand('foreColor', false, isTransparent ? '#000000' : c);
                  }
                  currentHtmlContent = editorRef.innerHTML;
                  saveSelection();
                }

                const previewEl = document.getElementById('current-color-preview');
                if (previewEl) {
                  if (isTransparent) {
                    previewEl.style.background = 'var(--bg)';
                    previewEl.style.backgroundImage = 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc)';
                    previewEl.style.backgroundSize = '8px 8px';
                    previewEl.style.backgroundPosition = '0 0, 4px 4px';
                  } else {
                    previewEl.style.background = c;
                    previewEl.style.backgroundImage = 'none';
                  }
                }

                Array.from(starredWrap.children).forEach(child => {
                  child.style.border = '2px solid transparent';
                  child.style.boxShadow = 'none';
                  child.style.transform = 'scale(1)';
                });
                starCircle.style.border = '2px solid var(--primary)';
                starCircle.style.transform = 'scale(1.15)';
              }
            }
          }, [
            isChecked ? el('span', { text: '✓', style: { color: '#fff', fontSize: '12px', fontWeight: 'bold', position: 'absolute', textShadow: '0 1px 2px rgba(0,0,0,0.5)' } }) : null
          ]);
          starredWrap.appendChild(starCircle);
        });
        starBox.appendChild(starredWrap);
      }
      container.appendChild(starBox);
    }
  };

  renderContent(null);
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}
// 把它挂载到全局，这样在 home.js 也能直接调用
window.showStatusTagManager = showStatusTagManager;