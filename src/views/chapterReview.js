
import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { parseLinks, findPdfId, ptSelected, globalUndoStack } from './chapter.js';
import { hydrateExplainImgsForDisplay, fitExplainDisplay } from '../utils/richimg.js';

// ============ 底部复习触控栏统一样式 ============
// 所有按钮统一 26px 高 / 12px 字 / 相同的左右内边距与圆角，flex 双向居中；
// 整条宽度按内容自适应（以前 left:50% + width:auto 只有半屏宽，按钮被迫折成多行、还横向溢出）。
const REVIEW_BAR_STYLE = {
  position: 'fixed', bottom: '14px', left: '50%', transform: 'translateX(-50%)',
  width: 'max-content', maxWidth: 'calc(100vw - 12px)', boxSizing: 'border-box',
  background: 'rgba(43, 45, 66, 0.95)', backdropFilter: 'blur(10px)',
  padding: '5px 8px', borderRadius: '20px', display: 'flex', gap: '4px',
  zIndex: 100000, boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
  alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center'
};
const REVIEW_BAR_BTN = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  height: '26px', minHeight: '26px', minWidth: '40px', padding: '0 8px', margin: '0',
  borderRadius: '7px', fontSize: '12px', lineHeight: '1', fontWeight: '500',
  whiteSpace: 'nowrap', textAlign: 'center', boxSizing: 'border-box',
  flex: '0 0 auto', verticalAlign: 'middle'
};
const REVIEW_BAR_ICON_BTN = { ...REVIEW_BAR_BTN, width: '26px', minWidth: '26px', padding: '0' };
// 上下切换按钮：深色底栏上 emoji 不跟随 color，改用纯文本箭头 + 提亮底色/描边，保证一眼可见
const REVIEW_BAR_ARROW_BTN = {
  ...REVIEW_BAR_ICON_BTN,
  color: '#fff', fontSize: '16px', fontWeight: '700', lineHeight: '1',
  background: 'rgba(255,255,255,0.2)', border: '1px solid rgba(255,255,255,0.38)'
};
const REVIEW_BAR_DIVIDER = { width: '1px', height: '14px', background: 'rgba(255,255,255,0.2)', flex: '0 0 auto' };
const REVIEW_BAR_INPUT = {
  width: '52px', height: '26px', padding: '0 4px', borderRadius: '13px', border: 'none',
  textAlign: 'center', fontSize: '12px', lineHeight: '24px', color: '#333', outline: 'none',
  boxSizing: 'border-box', flex: '0 0 auto', margin: '0', fontWeight: '600'
};


// ============ 沉浸式极速复习模式 ============
export function startReviewMode(points, chapterId) {
  if (!points || points.length === 0) {
    alert('当前文件夹没有卡片，无法复习');
    return;
  }

  let currentIndex = 0;
  let isExpanded = false;
  let isRandomMode = false; // 乱序开关
  let reviewQueue = [...points]; // 虚拟复习队列

  // 更新队列
  const updateQueue = () => {
    if (isRandomMode) {
      reviewQueue = [...points];
      for (let i = reviewQueue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [reviewQueue[i], reviewQueue[j]] = [reviewQueue[j], reviewQueue[i]];
      }
    } else {
      reviewQueue = [...points].sort((a, b) => (a.order || 0) - (b.order || 0));
    }
  };
  updateQueue();

  // 1. 创建全屏遮罩
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, background: 'var(--bg)', display: 'flex', flexDirection: 'column' } });

  // 顶部进度条
  const progressBar = el('div', { style: { height: '4px', background: 'rgba(0,0,0,0.05)', width: '100%' } });
  const progressFill = el('div', { style: { height: '100%', width: '0%', background: 'var(--primary)', transition: 'width 0.3s' } });
  progressBar.appendChild(progressFill);
  mask.appendChild(progressBar);

  // 顶部信息栏
  const topBar = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 20px' } }, [
    el('span', { style: { fontSize: '14px', color: 'var(--text-2)' }, text: `复习模式 - ${reviewQueue.length} 张卡片` }),
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '✕ 退出', onClick: () => {
        mask.remove();
        window.onkeydown = null;
        document.body.style.overflow = '';
      }
    })
  ]);
  mask.appendChild(topBar);

  // 卡片展示区
  const cardArea = el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '20px', maxWidth: '800px', margin: '0 auto', width: '100%' } });
  mask.appendChild(cardArea);

  // 底部悬浮触控栏
  let isBarExpanded = false;

  // 底部「跳号」输入框的确认逻辑：手机数字键盘没有回车键，必须给一个可点的确认按钮
  const jumpFromInput = (inputEl) => {
    const raw = parseInt(inputEl.value, 10);
    if (!raw || raw < 1 || raw > reviewQueue.length) {
      toastError(raw ? `超出范围（共 ${reviewQueue.length} 张）` : `请输入 1~${reviewQueue.length} 的序号`);
      inputEl.focus();
      return;
    }
    currentIndex = raw - 1;
    isExpanded = false;
    renderCard();
    inputEl.value = '';
    inputEl.placeholder = `${currentIndex + 1}/${reviewQueue.length}`;
    inputEl.blur();
  };

  const renderTouchBar = () => {
    const oldBar = document.getElementById('review-touch-bar');
    if (oldBar) oldBar.remove();

    const touchBar = el('div', {
      id: 'review-touch-bar',
      style: REVIEW_BAR_STYLE
    }, [
      // 退出
      el('button', {
        class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' }, text: '✕ 退出',
        onClick: () => {
          mask.remove();
          touchBar.remove();
          window.onkeydown = null;
          document.body.style.overflow = '';
        }
      }),

      // 跳转输入框
      el('input', {
        type: 'number', min: 1, max: reviewQueue.length, placeholder: `${currentIndex + 1}/${reviewQueue.length}`,
        style: REVIEW_BAR_INPUT,
        onKeyDown: (e) => {
          if (e.key === 'Enter') { e.preventDefault(); jumpFromInput(e.target); }
        }
      }),

      // 确认跳转（手机数字键盘没有 Enter，点这个按钮即跳到该序号卡片）
      el('button', {
        class: 'btn btn-sm btn-primary', style: REVIEW_BAR_BTN, text: '跳转',
        title: '跳到输入序号的卡片',
        onClick: (e) => {
          const inp = e.currentTarget.previousElementSibling;
          if (inp && inp.tagName === 'INPUT') jumpFromInput(inp);
        }
      }),

      // 翻转
      el('button', {
        class: 'btn btn-sm btn-primary', style: REVIEW_BAR_BTN, text: '翻转',
        onClick: () => { isExpanded = !isExpanded; renderCard(); }
      }),

      // 展开/收起工具栏
      el('button', {
        class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' },
        text: isBarExpanded ? '收起' : '展开',
        onClick: () => { isBarExpanded = !isBarExpanded; renderTouchBar(); }
      }),

      // 展开后的按钮组
      ...(isBarExpanded ? [
        el('div', { style: REVIEW_BAR_DIVIDER }),

        // ⬆️ 上一个
        el('button', {
          class: 'btn btn-sm btn-ghost', style: REVIEW_BAR_ARROW_BTN, text: '↑', title: '上一个',
          onClick: () => { if (currentIndex > 0) { currentIndex--; isExpanded = false; renderCard(); } }
        }),

        // ⬇️ 下一个
        el('button', {
          class: 'btn btn-sm btn-ghost', style: REVIEW_BAR_ARROW_BTN, text: '↓', title: '下一个',
          onClick: () => { if (currentIndex < reviewQueue.length - 1) { currentIndex++; isExpanded = false; renderCard(); } }
        }),

        // 乱序/顺序 切换按钮
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' },
          text: isRandomMode ? '🔀 乱序中' : '🔢 顺序中',
          onClick: () => {
            isRandomMode = !isRandomMode;
            updateQueue();
            currentIndex = 0;
            isExpanded = false;
            toastSuccess(isRandomMode ? '已开启乱序复习' : '已恢复顺序复习');
            renderTouchBar();
            renderCard();
          }
        }),

        // 图片
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_ICON_BTN, color: '#fff' }, text: '🖼', title: '图片',
          onClick: () => { const p = reviewQueue[currentIndex]; if (p.imageIds?.length) openQuickImages(p.imageIds); else toastSuccess('当前无图片'); }
        }),

        // PDF
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_ICON_BTN, color: '#fff' }, text: '📄', title: 'PDF',
          onClick: () => {
            const p = reviewQueue[currentIndex];
            const realPoint = JSON.parse(localStorage.getItem('kg_points') || '[]').find(x => x.id === p.id) || p;
            const pdfId = findPdfId(realPoint);
            if (pdfId) { window.location.hash = `#/pdf-viewer/${pdfId}?pointId=${p.id}`; mask.remove(); touchBar.remove(); window.onkeydown = null; }
            else toastSuccess('当前无 PDF');
          }
        }),

        el('div', { style: REVIEW_BAR_DIVIDER }),

        // 打分
        el('button', { class: 'btn btn-sm btn-danger', style: REVIEW_BAR_BTN, text: '1.忘了', onClick: () => rateCurrent('forgot') }),
        el('button', { class: 'btn btn-sm btn-warning', style: REVIEW_BAR_BTN, text: '2.模糊', onClick: () => rateCurrent('vague') }),
        el('button', { class: 'btn btn-sm btn-success', style: REVIEW_BAR_BTN, text: '3.记得', onClick: () => rateCurrent('remember') })
      ] : [])
    ]);

    document.body.appendChild(touchBar);
  };

  renderTouchBar();

  document.body.appendChild(mask);
  document.body.style.overflow = 'hidden';

  // 渲染当前卡片
  function renderCard() {
    const p = reviewQueue[currentIndex];
    if (!p) return;
    
    progressFill.style.width = `${((currentIndex + 1) / reviewQueue.length) * 100}%`;
    cardArea.innerHTML = '';

    const card = el('div', {
      class: 'card',
      style: { padding: '28px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: 'pointer', position: 'relative', width: '100%', maxWidth: '640px', margin: '0 auto', boxSizing: 'border-box' },
      onClick: (e) => {
        if (e.target.tagName === 'BUTTON' || e.target.closest('button') || e.target.closest('.hidden')) return;
        isExpanded = !isExpanded;
        renderCard();
      }
    });

    const reviewContentHtml = parseLinks(p.content || '');
    const reviewContentEl = el('div', {
      style: {
        fontSize: '22px', fontWeight: '600', textAlign: 'center', lineHeight: '1.6',
        whiteSpace: 'pre-wrap', position: 'relative', isolation: 'isolate', width: '100%'
      },
      innerHTML: reviewContentHtml
    });
    card.appendChild(reviewContentEl);
    setTimeout(() => fitExplainDisplay(reviewContentEl), 0);
    // 正文图片落库后只留 data-img-id，复习页展示时重新水合，避免空白/破图
    if (p.content && /\bdata-img-id=/.test(p.content)) {
      hydrateExplainImgsForDisplay(reviewContentHtml).then(h => {
        if (!reviewContentEl.isConnected || h === reviewContentHtml) return;
        reviewContentEl.innerHTML = parseLinks(h);
        fitExplainDisplay(reviewContentEl);
      }).catch(() => { });
    }

    const freshP = JSON.parse(localStorage.getItem('kg_points') || '[]').find(x => x.id === p.id) || p;

    const tagBox = el('div', { style: { display: 'flex', gap: '8px', marginTop: '16px', justifyContent: 'center' } });

    if (freshP.showDifficultyBeforeExpand) {
      const diff = freshP.difficulty || 5;
      tagBox.appendChild(el('div', {
        style: { padding: '4px 12px', background: diff >= 8 ? 'var(--danger)' : diff >= 5 ? 'var(--warn)' : 'var(--green)', color: '#fff', borderRadius: '20px', fontSize: '13px', fontWeight: 'bold' },
        text: `难记度: ${diff} / 10`
      }));
    }

    if (freshP.showReviewCountBeforeExpand) {
      tagBox.appendChild(el('div', {
        style: { padding: '4px 12px', background: 'var(--primary)', color: '#fff', borderRadius: '20px', fontSize: '13px', fontWeight: 'bold' },
        text: `已背: ${freshP.reviewCount || 0} 遍`
      }));
    }

    if (tagBox.children.length > 0) {
      card.appendChild(tagBox);
    }

    if (isExpanded) {
      const expandBox = el('div', { style: { width: '100%', marginTop: '20px', paddingTop: '18px', borderTop: '1px dashed rgba(0,0,0,0.12)', display: 'flex', flexDirection: 'column', gap: '14px' } });

      if (p.explanation) {
        const reviewExplainHtml = parseLinks(p.explanation);
        const reviewExplainBox = el('div', {
          style: {
            width: '100%', boxSizing: 'border-box', textAlign: 'left',
            fontSize: '14px', lineHeight: '1.75', color: 'var(--text)',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            background: 'rgba(142,202,230,0.08)', border: '1px solid rgba(142,202,230,0.25)',
            padding: '12px 14px', borderRadius: '10px',
            position: 'relative', isolation: 'isolate'
          },
          innerHTML: reviewExplainHtml
        });
        expandBox.appendChild(reviewExplainBox);
        fitExplainDisplay(reviewExplainBox);
        if (/\bdata-img-id=/.test(reviewExplainHtml)) {
          hydrateExplainImgsForDisplay(reviewExplainHtml).then(h => {
            if (h !== reviewExplainHtml) {
              reviewExplainBox.innerHTML = h;
              fitExplainDisplay(reviewExplainBox);
            }
          }).catch(() => { });
        }
      }

      const btnRow = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' } });

      if (p.imageIds && p.imageIds.length > 0) {
        btnRow.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '🖼 查看图片', onClick: () => openQuickImages(p.imageIds) }));
      }

      if (p.pdfFiles && p.pdfFiles.length > 0) {
        btnRow.appendChild(el('button', {
          class: 'btn btn-sm btn-ghost', text: '📄 打开 PDF',
          onClick: () => {
            window.location.hash = `#/pdf-viewer/${p.pdfFiles[0].id}?pointId=${p.id}`;
            mask.remove(); touchBar.remove(); window.onkeydown = null; document.body.style.overflow = '';
          }
        }));
      }

      if (btnRow.children.length > 0) expandBox.appendChild(btnRow);

      const history = freshP.reviewHistory || [];
      const forgotC = history.filter(h => h.rating === 'forgot').length;
      const vagueC = history.filter(h => h.rating === 'vague').length;
      const rememberC = history.filter(h => h.rating === 'remember').length;

      // 评分按钮：三等分铺满答案区，主文案 + 次数副文案，触控目标更大、视觉更整齐
      const rateBtn = (cls, num, label, count, rating) => el('button', {
        class: `btn ${cls}`,
        style: {
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0',
          height: '24px', minHeight: '24px', padding: '0 2px', borderRadius: '6px',
          fontSize: '11px', fontWeight: '600', lineHeight: '1.1'
        },
        onClick: () => rateCurrent(rating)
      }, [
        el('span', { text: `${num}. ${label}` }),
        el('span', { style: { fontSize: '8.5px', fontWeight: '500', opacity: '0.72', lineHeight: '1.05' }, text: `已评 ${count} 次` })
      ]);

      expandBox.appendChild(el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', width: '100%' } }, [
        rateBtn('btn-danger', '1', '忘了', forgotC, 'forgot'),
        rateBtn('btn-warning', '2', '模糊', vagueC, 'vague'),
        rateBtn('btn-success', '3', '记得', rememberC, 'remember'),
      ]));

      card.appendChild(expandBox);
    }

    cardArea.appendChild(card);
  }

  // 评分并切下一题
  function rateCurrent(rating) {
    const p = reviewQueue[currentIndex];
    store.ratePoint(p.id, rating);
    toastSuccess('已记录');
    if (currentIndex < reviewQueue.length - 1) {
      currentIndex++;
      isExpanded = false;
      renderCard();
    } else {
      if (confirm('太棒了，该文件夹已复习完毕！\n点击“确定”从头循环复习，点击“取消”退出。')) {
        currentIndex = 0;
        updateQueue(); // 重新洗牌或排序
        isExpanded = false;
        renderCard();
      } else {
        mask.remove();
        window.onkeydown = null;
        document.body.style.overflow = '';
        if (typeof renderFolderDetail === 'function') {
          renderFolderDetail({ params: { taskId: chapterId } });
        } else {
          window.location.reload();
        }
      }
    }
  }

  async function openQuickImages(imageIds) {
    const oldKeyDown = window.onkeydown;
    window.onkeydown = null;

    const imgMask = el('div', { class: 'confirm-mask', style: { zIndex: 999999, background: 'rgba(0,0,0,0.9)' } });
    const imgWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', padding: '20px', maxHeight: '80vh', overflowY: 'auto', justifyContent: 'center' } });
    imgMask.appendChild(el('h3', { text: '附件预览', style: { color: '#fff', textAlign: 'center', marginTop: '20px' } }));
    imgMask.appendChild(imgWrap);

    const { dbGet } = await import('../db.js');
    for (const id of imageIds) {
      const rec = await dbGet('images', id);
      if (rec && (rec.annotatedBlob || rec.originalBlob)) {
        const url = URL.createObjectURL(rec.annotatedBlob || rec.originalBlob);
        imgWrap.appendChild(el('img', { src: url, style: { maxWidth: '100%', maxHeight: '60vh', borderRadius: '8px', objectFit: 'contain' }, onLoad: () => URL.revokeObjectURL(url) }));
      }
    }

    const closeMask = () => {
      imgMask.remove();
      window.onkeydown = oldKeyDown;
    };

    const closeBtn = el('button', { class: 'btn btn-primary', text: '关闭 (Esc)', style: { position: 'fixed', bottom: '30px', left: '50%', transform: 'translateX(-50%)' }, onClick: closeMask });
    imgMask.appendChild(closeBtn);
    document.body.appendChild(imgMask);

    window.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMask();
      }
    };
  }

  // 键盘快捷键拦截
  window.onkeydown = (e) => {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

    //  L/S 快捷键
    if (e.key === 'l' || e.key === 'L' || e.key === 's' || e.key === 'S') {
      e.preventDefault();
      isRandomMode = (e.key === 'l' || e.key === 'L');
      updateQueue();
      currentIndex = 0;
      isExpanded = false;
      toastSuccess(isRandomMode ? '🔀 已开启乱序复习' : '🔢 已恢复顺序复习');
      renderTouchBar();
      renderCard();
      return;
    }

    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault(); isExpanded = !isExpanded; renderCard();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isExpanded) { rateCurrent('forgot'); }
      else { rateCurrent('remember'); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentIndex > 0) { currentIndex--; isExpanded = false; renderCard(); }
    } else if (e.key === 'Escape') {
      mask.remove(); window.onkeydown = null; document.body.style.overflow = '';
    } else if (e.key === '1' && isExpanded) { rateCurrent('forgot'); }
    else if (e.key === '2' && isExpanded) { rateCurrent('vague'); }
    else if (e.key === '3' && isExpanded) { rateCurrent('remember'); }
    else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      if (!isExpanded) { isExpanded = true; renderCard(); return; }
      const p = reviewQueue[currentIndex];
      if (p.imageIds?.length) openQuickImages(p.imageIds);
      else toastSuccess('无图片');
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      if (!isExpanded) { isExpanded = true; renderCard(); return; }

      const p = reviewQueue[currentIndex];
      const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');
      const realPoint = allPoints.find(x => x.id === p.id) || p;
      const pdfId = findPdfId(realPoint);

      if (pdfId) {
        window.location.hash = `#/pdf-viewer/${pdfId}?pointId=${p.id}`;
        mask.remove(); touchBar.remove(); window.onkeydown = null; document.body.style.overflow = '';
      } else {
        toastSuccess('无 PDF');
      }
    }
  };

  renderCard();
}

// ============ 专注列表复习模式 (Focus List) ============
export function startFocusListMode(points, chapterId) {
  if (!points || points.length === 0) return;

  let currentIndex = 0;
  let isExpanded = false;
  let isRandomMode = false; // 乱序模式开关

  // 建立独立的复习队列（不污染真实 DOM 和大纲）
  let reviewQueue = [...points];

  // 1. 获取当前页面所有的卡片 DOM
  const cardElements = Array.from(document.querySelectorAll('.point-card-container .card, #point-list .card'));
  if (cardElements.length === 0) return;

  let isBarExpanded = false;

  // 轻黄高亮常量（保留你原有的黄色设定）
  const HL_BORDER = '#FFD54F';
  const HL_SHADOW = '0 0 0 3px rgba(255,213,79,.35)';
  const CARD_DEFAULT_BORDER = '1px solid rgba(0,0,0,.05)';

  // 更新队列核心逻辑
  const updateQueue = () => {
    if (isRandomMode) {
      // 洗牌打乱
      reviewQueue = [...points];
      for (let i = reviewQueue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [reviewQueue[i], reviewQueue[j]] = [reviewQueue[j], reviewQueue[i]];
      }
    } else {
      // 按照原本 order 排序
      reviewQueue = [...points].sort((a, b) => (a.order || 0) - (b.order || 0));
    }
  };
  updateQueue(); // 初始化队列

  // 清空所有卡片样式的辅助函数
  const clearAllCards = () => {
    document.querySelectorAll('.card').forEach(c => {
      // 暴力清空所有样式（直接干掉行内样式的优先级）
      c.style.cssText = '';
      
      // 如果清除 cssText 后还有残留（某些浏览器的奇怪行为），强行针对边框重置
      c.style.border = '1px solid rgba(0,0,0,.05)';
      c.style.boxShadow = 'none';
      c.style.borderLeft = 'none';
      
      // 处理内层绿色背景
      const inner = c.querySelector('.point-card-content');
      if (inner) {
        inner.style.cssText = '';
        inner.style.setProperty('background', '', '');
        inner.style.setProperty('border-radius', '', '');
      }
    });
  };

  // 上色（绝对暴力版：直接操作 DOM 的底色）
  const paintCurrentCard = () => {
    const targetPoint = reviewQueue[currentIndex];
    if (!targetPoint) return;
    
    // 拿到当前选中卡片的 DOM
    const targetEl = document.querySelector(`.point-card-container[data-id="${targetPoint.id}"] .card`) || document.getElementById(`point-card-${targetPoint.id}`);

    // 1. 先把页面上的所有卡片（含大纲内的）强制洗白
    document.querySelectorAll('.card').forEach(c => {
      c.style.setProperty('border', CARD_DEFAULT_BORDER, 'important');
      c.style.setProperty('box-shadow', 'none', 'important');
      c.style.setProperty('border-left', '1px solid transparent', 'important');
      
      const inner = c.querySelector('.point-card-content');
      if (inner) {
        inner.style.setProperty('background', 'transparent', 'important');
      } else {
        c.style.setProperty('background', 'transparent', 'important');
      }
    });

    // 2. 单独给选中的卡片加上醒目的黄框和绿底
    if (targetEl) {
      targetEl.style.setProperty('border', '2px solid ' + HL_BORDER, 'important');
      targetEl.style.setProperty('box-shadow', HL_SHADOW, 'important');
      targetEl.style.setProperty('border-left', '4px solid #10B981', 'important');

      const inner = targetEl.querySelector('.point-card-content');
      if (inner) {
        inner.style.setProperty('background', 'rgba(16, 185, 129, 0.15)', 'important');
        inner.style.setProperty('border-radius', '6px', 'important');
      } else {
        targetEl.style.setProperty('background', 'rgba(16, 185, 129, 0.15)', 'important');
      }
    }
  };

  // 用法：切卡高亮定位
  const gotoCard = (idx) => {
    if (idx < 0 || idx >= reviewQueue.length) return;
    const keepExpanded = isExpanded;
    currentIndex = idx;
    highlightCard();
    if (keepExpanded) {
      isExpanded = true;
      highlightCard();
    }
    paintCurrentCard();
    const targetPoint = reviewQueue[currentIndex];
    const targetEl = document.querySelector(`.point-card-container[data-id="${targetPoint.id}"] .card`) || document.getElementById(`point-card-${targetPoint.id}`);
    if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // 底部「跳号」输入框的确认逻辑：手机数字键盘没有回车键，必须给一个可点的确认按钮
  const jumpFromInputFocus = (inputEl) => {
    const raw = parseInt(inputEl.value, 10);
    if (!raw || raw < 1 || raw > reviewQueue.length) {
      toastError(raw ? `超出范围（共 ${reviewQueue.length} 张）` : `请输入 1~${reviewQueue.length} 的序号`);
      inputEl.focus();
      return;
    }
    isExpanded = false;
    gotoCard(raw - 1);
    inputEl.value = '';
    inputEl.placeholder = `${currentIndex + 1}/${reviewQueue.length}`;
    inputEl.blur();
  };

  const renderFocusTouchBar = () => {
    const oldBar = document.getElementById('review-touch-bar');
    if (oldBar) oldBar.remove();

    const touchBar = el('div', {
      id: 'review-touch-bar',
      style: REVIEW_BAR_STYLE
    }, [
      // 退出
      el('button', {
        class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' }, text: '✕ 退出',
        onClick: () => {
          // 调用清理
          clearAllCards();
          
          // 如果你在首页或有渲染全局函数，强制刷新一次页面数据
          if (typeof window.__currentFolderRefresh === 'function') {
            window.__currentFolderRefresh();
          } else if (typeof renderFolderDetail === 'function') {
            renderFolderDetail({ params: { taskId: chapterId } });
          }

          touchBar.remove();
          window.onkeydown = null;
        }
      }),
      // 输入框
      el('input', {
        type: 'number', min: 1, max: reviewQueue.length, placeholder: `${currentIndex + 1}/${reviewQueue.length}`,
        style: REVIEW_BAR_INPUT,
        onKeyDown: (e) => {
          if (e.key === 'Enter') { e.preventDefault(); jumpFromInputFocus(e.target); }
        }
      }),
      // 确认跳转（手机数字键盘没有 Enter，点这个按钮即跳到该序号卡片）
      el('button', {
        class: 'btn btn-sm btn-primary', style: REVIEW_BAR_BTN, text: '跳转',
        title: '跳到输入序号的卡片',
        onClick: (e) => {
          const inp = e.currentTarget.previousElementSibling;
          if (inp && inp.tagName === 'INPUT') jumpFromInputFocus(inp);
        }
      }),
      // 翻转
      el('button', {
        class: 'btn btn-sm btn-primary', style: REVIEW_BAR_BTN, text: '翻转',
        onClick: () => { isExpanded = !isExpanded; highlightCard(); paintCurrentCard(); }
      }),
      // 展开/收起
      el('button', {
        class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' },
        text: isBarExpanded ? '收起' : '展开',
        onClick: () => { isBarExpanded = !isBarExpanded; renderFocusTouchBar(); }
      }),
      // 展开后的按钮组
      ...(isBarExpanded ? [
        el('div', { style: REVIEW_BAR_DIVIDER }),
        // 上一个
        el('button', {
          class: 'btn btn-sm btn-ghost', style: REVIEW_BAR_ARROW_BTN, text: '↑', title: '上一个',
          onClick: () => { if (currentIndex > 0) { currentIndex--; isExpanded = false; highlightCard(); paintCurrentCard(); } else { toastSuccess('已经是第一张了'); } }
        }),
        // 下一个
        el('button', {
          class: 'btn btn-sm btn-ghost', style: REVIEW_BAR_ARROW_BTN, text: '↓', title: '下一个',
          onClick: () => { if (currentIndex < reviewQueue.length - 1) { currentIndex++; isExpanded = false; highlightCard(); paintCurrentCard(); } else { toastSuccess('已经是最后一张了'); } }
        }),
        // 综合的乱序/顺序切换按钮
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_BTN, color: '#fff' },
          text: isRandomMode ? '🔀 乱序中' : '🔢 顺序中',
          onClick: () => {
            isRandomMode = !isRandomMode;
            updateQueue();
            currentIndex = 0;
            isExpanded = false;
            toastSuccess(isRandomMode ? '已开启乱序复习' : '已恢复顺序复习');
            renderFocusTouchBar();
            highlightCard();
            paintCurrentCard();
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_ICON_BTN, color: '#fff' }, text: '🖼', title: '图片',
          onClick: () => { const p = reviewQueue[currentIndex]; if (p.imageIds?.length) openQuickImages(p.imageIds); else toastSuccess('当前无图片'); }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { ...REVIEW_BAR_ICON_BTN, color: '#fff' }, text: '📄', title: 'PDF',
          onClick: () => {
            const p = reviewQueue[currentIndex];
            const realPoint = JSON.parse(localStorage.getItem('kg_points') || '[]').find(x => x.id === p.id) || p;
            const pdfId = findPdfId(realPoint);
            if (pdfId) { window.location.hash = `#/pdf-viewer/${pdfId}?pointId=${p.id}`; touchBar.remove(); window.onkeydown = null; }
            else toastSuccess('当前无 PDF');
          }
        }),
        el('div', { style: REVIEW_BAR_DIVIDER }),
        el('button', { class: 'btn btn-sm btn-danger', style: REVIEW_BAR_BTN, text: '1.忘了', onClick: () => rateCurrent('forgot') }),
        el('button', { class: 'btn btn-sm btn-warning', style: REVIEW_BAR_BTN, text: '2.模糊', onClick: () => rateCurrent('vague') }),
        el('button', { class: 'btn btn-sm btn-success', style: REVIEW_BAR_BTN, text: '3.记得', onClick: () => rateCurrent('remember') })
      ] : [])
    ]);

    document.body.appendChild(touchBar);
    paintCurrentCard();
  };

  renderFocusTouchBar();
  paintCurrentCard();

  // 3. 高亮并滚动到当前卡片（只负责滚动和展开，颜色交给 paintCurrentCard）
  function highlightCard() {
    const targetPoint = reviewQueue[currentIndex];
    if (!targetPoint) return;

    const el = document.querySelector(`.point-card-container[data-id="${targetPoint.id}"] .card`) || document.getElementById(`point-card-${targetPoint.id}`);
    
    if (el) {
      const parentOutline = el.closest('.sub-folder-container, .outline-cards-container');
      if (parentOutline && parentOutline.style.display === 'none') {
        parentOutline.style.display = 'flex';
      }
      setTimeout(() => { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50);

      const innerCard = el.querySelector('.point-card-content') || el;
      const contentBox = innerCard.children[1];
      if (contentBox) {
        if (isExpanded && typeof contentBox.__wbEnsureBody === 'function') contentBox.__wbEnsureBody();
        contentBox.style.display = isExpanded ? 'block' : 'none';
      }

      const inputEl = document.querySelector('#review-touch-bar input[type="number"]');
      if (inputEl) { inputEl.placeholder = `${currentIndex + 1}/${reviewQueue.length}`; }
    }
  }

  // 4. 评分并切下一题
  function rateCurrent(rating) {
    const p = reviewQueue[currentIndex];
    store.ratePoint(p.id, rating);
    if (rating === 'forgot') {
      store.incrementErrorCount(p.id);
    }
    toastSuccess('已记录');

    if (currentIndex < reviewQueue.length - 1) {
      currentIndex++;
      isExpanded = false;
      highlightCard();
      paintCurrentCard();
    } else {
      if (confirm('复习完毕！\n点击“确定”从头循环，点击“取消”退出。')) {
        currentIndex = 0;
        updateQueue(); // 重新洗牌或排序
        isExpanded = false;
        highlightCard();
        paintCurrentCard();
            } else {
        clearAllCards();
        const tb = document.getElementById('review-touch-bar');
        if (tb) tb.remove();
        window.onkeydown = null;
        if (typeof renderFolderDetail === 'function') {
          renderFolderDetail({ params: { taskId: chapterId } });
        } else {
          window.location.reload();
        }
      }
    }
  }

  // 5. 图片预览复用
  async function openQuickImages(imageIds) {
    const oldKeyDown = window.onkeydown;
    window.onkeydown = null;

    const imgMask = el('div', { class: 'confirm-mask', style: { zIndex: 999999, background: 'rgba(0,0,0,0.9)' } });
    const imgWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', padding: '20px', maxHeight: '80vh', overflowY: 'auto', justifyContent: 'center' } });
    imgMask.appendChild(el('h3', { text: '附件预览', style: { color: '#fff', textAlign: 'center', marginTop: '20px' } }));
    imgMask.appendChild(imgWrap);

    const { dbGet } = await import('../db.js');
    for (const id of imageIds) {
      const rec = await dbGet('images', id);
      if (rec && (rec.annotatedBlob || rec.originalBlob)) {
        const url = URL.createObjectURL(rec.annotatedBlob || rec.originalBlob);
        imgWrap.appendChild(el('img', { src: url, style: { maxWidth: '100%', maxHeight: '60vh', borderRadius: '8px', objectFit: 'contain' }, onLoad: () => URL.revokeObjectURL(url) }));
      }
    }

    const closeMask = () => {
      imgMask.remove();
      window.onkeydown = oldKeyDown;
    };

    const closeBtn = el('button', { class: 'btn btn-primary', text: '关闭 (Esc)', style: { position: 'fixed', bottom: '30px', left: '50%', transform: 'translateX(-50%)' }, onClick: closeMask });
    imgMask.appendChild(closeBtn);
    document.body.appendChild(imgMask);

    window.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMask();
      }
    };
  }

  // 6. 键盘快捷键拦截
  window.onkeydown = (e) => {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

    //  L/S 快捷键
    if (e.key === 'l' || e.key === 'L' || e.key === 's' || e.key === 'S') {
      e.preventDefault();
      isRandomMode = (e.key === 'l' || e.key === 'L');
      updateQueue();
      currentIndex = 0;
      isExpanded = false;
      toastSuccess(isRandomMode ? '🔀 已开启乱序复习' : '🔢 已恢复顺序复习');
      renderFocusTouchBar();
      highlightCard();
      paintCurrentCard();
      return;
    }

    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault(); isExpanded = !isExpanded; highlightCard(); paintCurrentCard();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); rateCurrent(isExpanded ? 'remember' : 'forgot');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); if (currentIndex > 0) { currentIndex--; isExpanded = false; highlightCard(); paintCurrentCard(); }
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault(); if (!isExpanded) { isExpanded = true; highlightCard(); paintCurrentCard(); return; }
      const p = reviewQueue[currentIndex]; if (p.imageIds?.length) openQuickImages(p.imageIds); else toastSuccess('无图片');
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      if (!isExpanded) { isExpanded = true; highlightCard(); paintCurrentCard(); return; }

      const p = reviewQueue[currentIndex];
      const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');
      const realPoint = allPoints.find(x => x.id === p.id) || p;

      let pdfId = null;
      if (realPoint.pdfFiles && realPoint.pdfFiles.length > 0) {
        pdfId = realPoint.pdfFiles[0].id;
      } else if (realPoint.pdfs && realPoint.pdfs.length > 0) {
        pdfId = realPoint.pdfs[0].id;
      } else if (realPoint.attachments) {
        const pdfAttach = realPoint.attachments.find(a => a.type === 'pdf' || (a.name && a.name.endsWith('.pdf')));
        if (pdfAttach) pdfId = pdfAttach.id || pdfAttach.pdfId;
      }

      if (pdfId) {
        window.location.hash = `#/pdf-viewer/${pdfId}?pointId=${p.id}`;
        const tb = document.getElementById('review-touch-bar');
        if (tb) tb.remove();
        window.onkeydown = null;
      } else {
        toastSuccess('当前卡片无 PDF');
      }
    } else if (e.key === '1' && isExpanded) { rateCurrent('forgot'); }
    else if (e.key === '2' && isExpanded) { rateCurrent('vague'); }
    else if (e.key === '3' && isExpanded) { rateCurrent('remember'); }
    else if (e.key === 'Escape') {
      clearAllCards();
      if (typeof window.__currentFolderRefresh === 'function') {
        window.__currentFolderRefresh();
      } else if (typeof renderFolderDetail === 'function') {
        renderFolderDetail({ params: { taskId: chapterId } });
      }
      const tb = document.getElementById('review-touch-bar');
      if (tb) tb.remove();
      window.onkeydown = null;
    }
  };

  // 初始化高亮第一张
  highlightCard();
}

// ================= 🔢 高级序号与排序管理面板 =================
export function openSortManager(currentFolderId) {
    if (ptSelected.size === 0) return toastError('请先勾选要操作的卡片');

    let savedFormats = [];
    try { savedFormats = JSON.parse(localStorage.getItem('kg_saved_sort_formats') || '[]'); } catch (e) { }
    let appliedFormats = [];
    try { appliedFormats = JSON.parse(localStorage.getItem('kg_applied_sort_formats') || '[]'); } catch (e) { }

    let activeTab = 'preset';
    let customPrefix = '第';
    let customSymbol = '{n}';
    let customSuffix = '题';
    let sortMode = 'manual';
    let startNumber = 1;

    let isPresetExpanded = true;
    let isSymbolExpanded = false;
    let isSavedExpanded = false;
    let isAppliedExpanded = false;
    let selectedSavedIndices = new Set();
    let activePresetIndex = 0;

    const commonSymbols = ['{n}', '●', '○', '■', '□', '◆', '◇', '★', '☆', '①', 'Ⅰ', '一', 'A', 'a'];
    const presets = [
        { name: '数字', p: (i) => `${i + 1}. `, icon: '1️⃣' },
        { name: '括号数字', p: (i) => `(${i + 1}) `, icon: '🅰️' },
        { name: '中文数字', p: (i) => { const n = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']; return (i + 1 <= 10 ? n[i + 1] : `十${n[(i + 1) % 10]}`) + '、'; }, icon: '🀄' },
        { name: '英文字母', p: (i) => `${String.fromCharCode(65 + i)}. `, icon: '🔤' },
        { name: '罗马数字', p: (i) => { const r = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']; return (r[i] || (i + 1)) + '. '; }, icon: '🏛️' },
        { name: '实心圆点', p: (i) => `● `, icon: '⚫' }
    ];

    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '95%', padding: '16px', maxHeight: '90vh', overflowY: 'auto' } });

    const renderPanel = () => {
        clear(box);
        box.appendChild(el('h3', { text: `🔢 排版与排序管理`, style: { marginTop: 0, marginBottom: '12px', fontSize: '16px' } }));

        // 把应用顺序、Tab、起始序号完美压扁在一行里
        const headerRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px', flexWrap: 'wrap' } }, [
            // 应用顺序下拉
            el('select', {
                value: sortMode, onchange: (e) => { sortMode = e.target.value; },
                style: { padding: '4px', borderRadius: '4px', border: '1px solid #ccc', background: 'var(--bg)', fontSize: '12px', maxWidth: '90px' }
            }, [
                el('option', { value: 'manual', text: '按手动顺序' }),
                el('option', { value: 'time-asc', text: '按时间旧->新' }),
                el('option', { value: 'time-desc', text: '按时间新->旧' }),
                el('option', { value: 'alpha-asc', text: '按首字母A->Z' }),
                el('option', { value: 'alpha-desc', text: '按首字母Z->A' })
            ]),
            // Tabs
            el('button', { class: `btn btn-sm ${activeTab === 'preset' ? 'btn-primary' : 'btn-ghost'}`, text: '常用', style: { padding: '2px 8px', fontSize: '12px', minHeight: '24px' }, onClick: () => { activeTab = 'preset'; renderPanel(); } }),
            el('button', { class: `btn btn-sm ${activeTab === 'custom' ? 'btn-primary' : 'btn-ghost'}`, text: '自定义', style: { padding: '2px 8px', fontSize: '12px', minHeight: '24px' }, onClick: () => { activeTab = 'custom'; renderPanel(); } }),
            el('button', { class: `btn btn-sm ${activeTab === 'manage' ? 'btn-primary' : 'btn-ghost'}`, text: '管理', style: { padding: '2px 8px', fontSize: '12px', minHeight: '24px' }, onClick: () => { activeTab = 'manage'; renderPanel(); } }),

            // 起始序号放在这里，并和 Tabs 并排
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', marginLeft: 'auto' } }, [
                el('span', { text: '起始序号', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                el('input', {
                    type: 'number', value: startNumber, min: '1',
                    onInput: (e) => { startNumber = parseInt(e.target.value) || 1; },
                    style: { width: '46px', padding: '2px 4px', borderRadius: '4px', border: '1px solid #ccc', background: 'var(--bg)', fontSize: '12px', textAlign: 'center' }
                })
            ])
        ]);
        box.appendChild(headerRow);

        // 预设面板压缩，不留白
        if (activeTab === 'preset') {
            const grid = el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } });
            presets.forEach((fmt, idx) => {
                const isSelected = activePresetIndex === idx;
                grid.appendChild(el('button', {
                    class: 'btn btn-ghost',
                    style: {
                        padding: '4px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        background: isSelected ? 'rgba(142,202,230,0.2)' : 'var(--bg)',
                        borderRadius: '4px', border: isSelected ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,0.05)',
                        transition: 'all 0.2s', minHeight: '32px' // 高度从 48px 压到 32px
                    },
                    onClick: () => { activePresetIndex = idx; renderPanel(); }
                }, [
                    el('span', { text: `${fmt.icon} ${fmt.name}`, style: { fontSize: '11px', color: isSelected ? 'var(--primary-dark)' : 'var(--text-2)' } }),
                    el('span', { text: fmt.p(0).trim(), style: { fontSize: '12px', fontWeight: 'bold', color: isSelected ? 'var(--primary)' : 'var(--text)' } }) // 只展示一个示例，省去两个拼接的宽度
                ]));
            });
            box.appendChild(grid);
        }

        // 自定义面板 (保持你原本的逻辑)
        if (activeTab === 'custom') {
            const previewBox = el('div', {
                style: { padding: '6px', background: 'rgba(142,202,230,0.1)', borderRadius: '6px', marginBottom: '8px', textAlign: 'center', fontSize: '13px', fontWeight: 'bold', color: 'var(--primary-dark)', border: '1px dashed var(--primary)', whiteSpace: 'pre-wrap' }
            });
            const updatePreview = () => {
                const base = customSymbol.replace(/{n}/g, '1');
                previewBox.textContent = `${customPrefix}${base}${customSuffix}  ${customPrefix}${customSymbol.replace(/{n}/g, '2')}${customSuffix}`;
            };

            box.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
                el('div', { style: { flex: '1' } }, [
                    el('label', { text: '前缀', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                    el('input', { type: 'text', value: customPrefix, onInput: (e) => { customPrefix = e.target.value; updatePreview(); }, style: { width: '100%', padding: '4px', marginTop: '2px', borderRadius: '4px', border: '1px solid #ccc' } })
                ]),
                el('div', { style: { flex: '1.5' } }, [
                    el('label', { text: '符号/数字位', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                    el('input', { type: 'text', value: customSymbol, placeholder: '{n}', onInput: (e) => { customSymbol = e.target.value; updatePreview(); }, style: { width: '100%', padding: '4px', marginTop: '2px', borderRadius: '4px', border: '1px solid #ccc' } })
                ]),
                el('div', { style: { flex: '1' } }, [
                    el('label', { text: '后缀', style: { fontSize: '12px', color: 'var(--text-2)' } }),
                    el('input', { type: 'text', value: customSuffix, onInput: (e) => { customSuffix = e.target.value; updatePreview(); }, style: { width: '100%', padding: '4px', marginTop: '2px', borderRadius: '4px', border: '1px solid #ccc' } })
                ])
            ]));

            box.appendChild(el('div', {
                style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' },
                onClick: () => { isSymbolExpanded = !isSymbolExpanded; renderPanel(); }
            }, [el('span', { text: '常用形状' }), el('span', { text: isSymbolExpanded ? '▾' : '▸' })]));

            if (isSymbolExpanded) {
                box.appendChild(el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' } }, [
                    ...commonSymbols.map(sym => el('button', {
                        class: 'btn btn-sm btn-ghost', text: sym, style: { padding: '0 4px', height: '22px', minHeight: 'auto', fontSize: '13px', background: 'var(--bg)' },
                        onClick: () => { customSymbol = sym; updatePreview(); renderPanel(); }
                    })),
                    el('button', {
                        class: 'btn btn-sm btn-ghost', text: '自定义', style: { padding: '0 4px', height: '22px', minHeight: 'auto', fontSize: '12px', background: 'var(--bg)' },
                        onClick: () => { const val = prompt('请输入自定义形状/字符', '✪'); if (val) { customSymbol = val; updatePreview(); renderPanel(); } }
                    })
                ]));
            }
            updatePreview();
            box.appendChild(previewBox);
        }

        // ============== 3. 管理 ==============
        if (activeTab === 'manage') {
            try { savedFormats = JSON.parse(localStorage.getItem('kg_saved_sort_formats') || '[]'); } catch (e) { savedFormats = []; }
            try { appliedFormats = JSON.parse(localStorage.getItem('kg_applied_sort_formats') || '[]'); } catch (e) { appliedFormats = []; }

            // ================== 收藏列表 ==================
            const savedHeader = el('div', {
                style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)', marginBottom: '6px', paddingBottom: '4px', borderBottom: '1px dashed rgba(0,0,0,0.05)' },
                onClick: () => { isSavedExpanded = !isSavedExpanded; renderPanel(); }
            }, [
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
                    el('span', { text: '⭐ 收藏列表' }),
                    el('span', { text: isSavedExpanded ? '▾' : '▸', style: { fontSize: '10px' } })
                ]),
                // 保存 -> 全选 -> 非全选 -> 删除
                el('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' }, onClick: (e) => e.stopPropagation() }, [
                    el('button', {
                        class: 'btn btn-sm btn-ghost', text: '💾 保存当前',
                        style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '11px', color: 'var(--primary-dark)', border: '1px solid var(--primary)', background: 'rgba(142,202,230,0.05)' },
                        onClick: () => {
                            const formatStr = `${customPrefix || ''}{n}${customSuffix || ''} `;
                            if (savedFormats.includes(formatStr)) return toastError('该格式已在收藏列表中');
                            savedFormats.push(formatStr);
                            localStorage.setItem('kg_saved_sort_formats', JSON.stringify(savedFormats));
                            isSavedExpanded = true;
                            renderPanel();
                            toastSuccess('已保存到收藏列表');
                        }
                    }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: () => { savedFormats.forEach((_, i) => selectedSavedIndices.add(i)); renderPanel(); } }),
                    el('button', { class: 'btn btn-sm btn-ghost', text: '非全选', style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: () => { selectedSavedIndices.clear(); renderPanel(); } }),
                    el('button', {
                        class: 'btn btn-sm btn-danger', text: `删除(${selectedSavedIndices.size})`, style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px' }, onClick: () => {
                            if (selectedSavedIndices.size === 0) return;
                            savedFormats = savedFormats.filter((_, i) => !selectedSavedIndices.has(i));
                            localStorage.setItem('kg_saved_sort_formats', JSON.stringify(savedFormats));
                            selectedSavedIndices.clear();
                            renderPanel();
                        }
                    })
                ])
            ]);
            box.appendChild(savedHeader);

            if (isSavedExpanded) {
                if (savedFormats.length === 0) {
                    box.appendChild(el('div', { text: '暂无收藏格式', style: { fontSize: '11px', color: 'var(--text-3)', marginBottom: '8px', paddingLeft: '4px' } }));
                } else {
                    // 渲染已经保存的格式列表
                    savedFormats.forEach((fmt, i) => {
                        const isChecked = selectedSavedIndices.has(i);
                        const display = fmt.replace(/{n}/g, '1').replace('$', '');

                        box.appendChild(el('div', {
                            style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 6px', background: isChecked ? 'rgba(142,202,230,0.2)' : 'var(--bg)', borderRadius: '4px', marginBottom: '3px', cursor: 'pointer', border: '1px solid ' + (isChecked ? 'var(--primary)' : 'transparent') },
                            onClick: () => { if (isChecked) selectedSavedIndices.delete(i); else selectedSavedIndices.add(i); renderPanel(); }
                        }, [
                            el('input', { type: 'checkbox', checked: isChecked, style: { pointerEvents: 'none', width: '12px', height: '12px', margin: 0 } }),
                            el('span', { text: display, style: { fontSize: '12px', flex: '1', fontWeight: 'bold' } }),
                            el('button', {
                                class: 'btn btn-sm btn-primary', text: '应用', style: { padding: '0 6px', height: '20px', minHeight: 'auto', fontSize: '11px' },
                                onClick: (e) => {
                                    e.stopPropagation();
                                    // 记录到应用列表（如果你有写这个函数的话，没有的话可以忽略）
                                    if (typeof addToApplied === 'function') addToApplied(fmt);
                                    // 执行排版
                                    applySort((idx) => fmt.replace(/{n}/g, idx + startNumber) + ' ', startNumber);
                                }
                            })
                        ]));
                    });
                }
            }

            // ================== 应用列表 ==================
            const appliedHeader = el('div', {
                style: { display: 'flex', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)', marginTop: '12px', marginBottom: '6px', paddingBottom: '4px', borderBottom: '1px dashed rgba(0,0,0,0.05)' },
                onClick: () => { isAppliedExpanded = !isAppliedExpanded; renderPanel(); }
            }, [el('span', { text: '📋 应用列表' }), el('span', { text: isAppliedExpanded ? '▾' : '▸' })]);
            box.appendChild(appliedHeader);

            if (isAppliedExpanded) {
                if (appliedFormats.length === 0) {
                    box.appendChild(el('div', { text: '暂无应用记录', style: { fontSize: '11px', color: 'var(--text-3)', marginBottom: '8px', paddingLeft: '4px' } }));
                } else {
                    appliedFormats.forEach((fmt, i) => {
                        const display = fmt.replace(/{n}/g, '1').replace('$', '');
                        box.appendChild(el('div', {
                            style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '6px', background: 'var(--bg)', borderRadius: '4px', marginBottom: '4px' }
                        }, [
                            el('span', { text: display, style: { fontSize: '12px', flex: '1', fontWeight: 'bold' } }),
                            el('button', {
                                class: 'btn btn-sm btn-primary', text: '应用', style: { padding: '0 8px', height: '22px', minHeight: 'auto', fontSize: '11px' },
                                onClick: (e) => {
                                    e.stopPropagation();
                                    addToApplied(fmt); // 再次点击也刷新记录
                                    applySort((idx) => fmt.replace(/{n}/g, idx + startNumber) + ' ', startNumber);
                                }
                            })
                        ]));
                    });
                }
            }

            // 记录应用到列表的核心方法
            function addToApplied(fmt) {
                appliedFormats = appliedFormats.filter(f => f !== fmt); // 去重
                appliedFormats.unshift(fmt); // 放到最前面
                if (appliedFormats.length > 10) appliedFormats.pop(); // 最多保留 10 条
                localStorage.setItem('kg_applied_sort_formats', JSON.stringify(appliedFormats));
            }
        }

        // 底部按钮
        box.appendChild(el('div', { style: { borderTop: '1px dashed rgba(0,0,0,0.1)', marginTop: '12px', paddingTop: '10px', display: 'flex', justifyContent: 'flex-end', gap: '6px' } }, [
            el('button', { class: 'btn btn-ghost btn-sm', text: '取消', onClick: () => mask.remove(), style: { padding: '4px 12px', fontSize: '12px' } }),
            el('button', {
                class: 'btn btn-primary btn-sm', text: '✅ 确认应用',
                style: { padding: '4px 16px', fontSize: '12px' },
                onClick: () => {
                    if (activeTab === 'custom') {
                        const s = customSymbol;
                        applySort((i) => `${customPrefix}${s.replace(/{n}/g, i + startNumber)}${customSuffix} `, startNumber);
                    } else if (activeTab === 'preset') {
                        const fmt = presets[activePresetIndex];
                        applySort((i) => {
                            const idx = i + startNumber;
                            if (fmt.name === '数字') return `${idx}. `;
                            if (fmt.name === '括号数字') return `(${idx}) `;
                            if (fmt.name === '英文字母') return `${String.fromCharCode(64 + idx)}. `;
                            if (fmt.name === '中文数字') {
                                const n = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
                                return (idx <= 10 ? n[idx] : `十${n[idx % 10]}`) + '、';
                            }
                            return fmt.p(i);
                        }, startNumber);
                    } else {
                        mask.remove();
                    }
                }
            })
        ]));
    };

    function applySort(getPrefixFn, startNumber) {
        let selectedPoints = Array.from(ptSelected).map(id => store.getPoint(id)).filter(Boolean);

        // 排序
        if (sortMode === 'time-asc') selectedPoints.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        else if (sortMode === 'time-desc') selectedPoints.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        else if (sortMode === 'alpha-asc') selectedPoints.sort((a, b) => (a.content || '').localeCompare(b.content || ''));
        else if (sortMode === 'alpha-desc') selectedPoints.sort((a, b) => (b.content || '').localeCompare(a.content || ''));
        else selectedPoints.sort((a, b) => (a.order || 0) - (b.order || 0));

        // 记录快照
        const snapshot = selectedPoints.map(p => ({ id: p.id, oldContent: p.content, oldOrder: p.order }));
        const sample = getPrefixFn(0).trim();
        snapshot.action = sample || '默认';
        snapshot.time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        globalUndoStack.push(snapshot);
        if (globalUndoStack.length > 20) globalUndoStack.shift();
        localStorage.setItem('kg_undo_stack', JSON.stringify(globalUndoStack));

        selectedPoints.forEach((p, index) => {
            const prefix = getPrefixFn(index);
            // 只改内容，不改 order，保证顺序不跑
            store.updatePoint(p.id, { content: prefix + p.content });
        });

        toastSuccess(`排版完成，共 ${selectedPoints.length} 张卡片`);
        mask.remove();
        if (typeof window.renderFolderGlobal === 'function') window.renderFolderGlobal();
    }

    renderPanel();
    mask.appendChild(box);
    document.body.appendChild(mask);
}

// ================= 文件夹的复制与移动核心逻辑 (带折叠+确认) =================
(function initTaskMoveCopy() {
    // 通用弹窗选择器
    const showFolderPicker = (actionType, onConfirm) => {
        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column' } });

        box.appendChild(el('h3', { text: actionType === 'copy' ? '📄 复制到...' : '🚚 移动到...', style: { marginTop: 0, marginBottom: '12px', fontSize: '16px' } }));
        box.appendChild(el('div', { text: '请选择目标文件夹：', style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' } }));

        const listWrap = el('div', { style: { flex: '1', overflowY: 'auto', border: '1px solid #ccc', borderRadius: '6px', padding: '4px', background: 'var(--bg)', maxHeight: '300px' } });

        // 状态记录
        let selectedId = 'root'; // 默认选中根目录
        const collapsedNodes = new Set(); // 记录收起状态的节点

        // 把所有有子级的节点默认设为收起
        const allTasks = store.getTasks();
        allTasks.forEach(t => {
            if (allTasks.some(child => child.parentId === t.id)) {
                collapsedNodes.add(t.id);
            }
        });

        const renderList = () => {
            clear(listWrap);

            // 1. 渲染“顶级文件夹”选项
            const rootItem = el('div', {
                style: {
                    padding: '6px 8px', cursor: 'pointer', borderRadius: '4px', fontSize: '13px',
                    display: 'flex', alignItems: 'center', gap: '4px',
                    background: selectedId === 'root' ? 'rgba(142,202,230,0.2)' : 'transparent',
                    fontWeight: selectedId === 'root' ? 'bold' : 'normal',
                    color: selectedId === 'root' ? 'var(--primary)' : 'var(--text)'
                },
                onClick: () => { selectedId = 'root'; renderList(); }
            }, [
                el('span', { text: '🌐', style: { opacity: 0.7 } }),
                el('span', { text: '设为顶级文件夹' })
            ]);
            listWrap.appendChild(rootItem);

            // 2. 渲染树形文件夹列表
            const renderTree = (parentId, depth = 0) => {
                const children = store.getTasks().filter(t => t.parentId === parentId);
                children.forEach(t => {
                    const hasChildren = allTasks.some(child => child.parentId === t.id);
                    const isCollapsed = collapsedNodes.has(t.id);
                    const isSelected = selectedId === t.id;

                    const row = el('div', {
                        style: {
                            padding: '4px 8px', paddingLeft: (depth * 12 + 4) + 'px', cursor: 'pointer', borderRadius: '4px', fontSize: '13px',
                            display: 'flex', alignItems: 'center', gap: '4px',
                            background: isSelected ? 'rgba(142,202,230,0.2)' : 'transparent',
                            fontWeight: isSelected ? 'bold' : 'normal',
                            color: isSelected ? 'var(--primary)' : 'var(--text)'
                        },
                        onClick: (e) => {
                            e.stopPropagation();
                            selectedId = t.id;
                            renderList();
                        }
                    }, [
                        // 折叠箭头
                        hasChildren ? el('span', {
                            style: { width: '14px', fontSize: '10px', color: 'var(--text-2)', cursor: 'pointer', textAlign: 'center' },
                            text: isCollapsed ? '▸' : '▾',
                            onClick: (e) => {
                                e.stopPropagation(); // 阻止触发行选中
                                if (isCollapsed) collapsedNodes.delete(t.id);
                                else collapsedNodes.add(t.id);
                                renderList();
                            }
                        }) : el('span', { style: { width: '14px' } }),

                        el('span', { text: '📁', style: { opacity: 0.7 } }),
                        el('span', { text: t.name })
                    ]);

                    listWrap.appendChild(row);

                    // 如果没收起，递归渲染子级
                    if (!isCollapsed) {
                        renderTree(t.id, depth + 1);
                    }
                });
            };

            renderTree(null, 0);
        };

        renderList();
        box.appendChild(listWrap);

        // 3. 底部按钮区
        box.appendChild(el('div', { style: { marginTop: '12px', display: 'flex', justifyContent: 'flex-end', gap: '8px' } }, [
            el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => mask.remove() }),
            el('button', {
                class: 'btn btn-sm btn-primary', text: '确认',
                onClick: () => {
                    onConfirm(selectedId === 'root' ? null : selectedId);
                    mask.remove();
                }
            })
        ]));

        mask.appendChild(box);
        mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
        document.body.appendChild(mask);
    };

    // 暴露同一套「文件夹树选择器」，让 PDF 的移动/复制也用这个弹窗（与文件夹完全一致）
    window.__showFolderPicker = showFolderPicker;

    // 挂载：复制到...
    window.copyTaskTo = (taskId) => {
        const task = store.getTask(taskId);
        if (!task) return;
        showFolderPicker('copy', (targetParentId) => {
            if (targetParentId === taskId) return toastError('不能复制到自己下面');
            if (typeof store.copyTask === 'function') {
                store.copyTask(taskId, targetParentId);
                toastSuccess('复制成功');
                if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal();
            } else {
                toastError('当前系统未配置复制功能');
            }
        });
    };

    // 挂载：移动到...
    window.moveTaskTo = (taskId) => {        const task = store.getTask(taskId);
        if (!task) return;
        showFolderPicker('move', (targetParentId) => {
            if (targetParentId === taskId) return toastError('不能移动到自己下面');
            let cur = targetParentId;
            while (cur) {
                if (cur === taskId) return toastError('不能移动到自己或子级里面');
                const p = store.getTask(cur);
                cur = p ? p.parentId : null;
            }

            store.updateTask(taskId, { parentId: targetParentId });
            toastSuccess('移动成功');
            if (typeof window.renderHomeGlobal === 'function') window.renderHomeGlobal();
        });
    };
})();