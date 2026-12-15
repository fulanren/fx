import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { navigate } from '../router.js';
import { fmtDate } from '../utils/date.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { dbGet } from '../db.js';

// 待复习管理页的乱序状态（模块级保存：评分/重绘后依然保持同一乱序顺序）
let reviewRandomMode = false;
let reviewRandomIds = null;

export function renderReview({ query }) {
  // 进来先清掉可能残留的旧悬浮条
  const oldBar = document.getElementById('review-touch-bar');
  if (oldBar) oldBar.remove();
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '待复习管理';
  document.getElementById('btn-back').classList.add('hidden');

  const filter = query.filter || 'due';
  let points;
  if (filter === 'error') {
    points = store.getPoints().filter(p => p.isErrorProne);
  } else if (filter === 'all') {
    points = store.getPoints();
  } else {
    points = store.getDuePoints();
  }

  // 乱序模式下按已保存的随机顺序重排（新出现的卡片按原顺序追加在后面）
  if (reviewRandomMode && Array.isArray(reviewRandomIds) && reviewRandomIds.length) {
    const orderMap = new Map(reviewRandomIds.map((id, i) => [id, i]));
    const fallback = reviewRandomIds.length + 100000;
    points = [...points].sort((a, b) => {
      const ia = orderMap.has(a.id) ? orderMap.get(a.id) : fallback + ((a.order || 0));
      const ib = orderMap.has(b.id) ? orderMap.get(b.id) : fallback + ((b.order || 0));
      return ia - ib;
    });
  }

  view.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '6px', flexWrap: 'wrap', alignItems: 'center' } }, [
    tabBtn('今日待复习', 'due', filter),
    tabBtn('易错', 'error', filter),
    tabBtn('全部', 'all', filter),
    // 【管理待复习】放在全部按钮后面
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '⚙️ 管理待复习',
      style: { padding: '0 8px', minHeight: '24px', height: '24px', fontSize: '12px', marginLeft: 'auto' },
      onClick: () => openDueManager(),
    }),
  ]));

  const streak = store.getStreak();
  if (streak > 0) {
    view.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '4px', lineHeight: '1.2' } }, [`🔥 连续打卡 ${streak} 天`]));
  }

  if (points.length === 0) {
    view.appendChild(el('div', { class: 'empty' }, [
      el('div', { class: 'empty-icon', text: '✅' }),
      el('div', { text: filter === 'due' ? '今日没有待复习的知识点' : '暂无数据' }),
    ]));
    return;
  }

  //全局键盘快捷键监听
  let activeCard = null; // 记录当前高亮的卡片 DOM
  let activeAnswer = null;
  let activeShowBtn = null;
  let activePoint = null;
  let currentIndex = 0;

  const cards = [];
  points.forEach((p, index) => {
    const cardObj = reviewCard(p, filter, index);
    view.appendChild(cardObj.el);
    cards.push(cardObj);
  });

  //平板专属：底部悬浮触控板
  const touchBar = el('div', {
    id: 'review-touch-bar',
    style: {
      position: 'fixed', bottom: '12px', left: '50%', transform: 'translateX(-50%)',
      background: 'rgba(43, 45, 66, 0.85)', backdropFilter: 'blur(10px)', padding: '6px 10px',
      borderRadius: '24px', display: 'flex', gap: '8px', zIndex: 9999,
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)'
    }
  }, [
    // 输入框（为了与其它页面保持统一，也可以不放，但放一个体验更好）
    el('input', {
      type: 'number', min: 1, max: cards.length, placeholder: `${currentIndex + 1}/${cards.length}`,
      style: { width: '42px', height: '24px', padding: '0 3px', borderRadius: '12px', border: 'none', textAlign: 'center', fontSize: '11px', color: '#333', outline: 'none' },
      onKeyDown: (e) => {
        if (e.key === 'Enter') {
          const val = parseInt(e.target.value);
          if (val >= 1 && val <= cards.length) {
            setActiveCard(cards[val - 1]);
            e.target.value = '';
            e.target.blur();
          } else { toastError('超出范围'); }
        }
      }
    }),
    // 上一个
    el('button', {
      class: 'btn btn-ghost', title: '上一个', style: { color: '#fff', fontSize: '16px', fontWeight: '700', lineHeight: '1', padding: '0', width: '26px', minHeight: '26px', height: '26px', borderRadius: '7px', background: 'rgba(255,255,255,0.2)', border: '1px solid rgba(255,255,255,0.38)' }, text: '↑',
      onClick: () => {
        const idx = cards.findIndex(c => c.el === activeCard);
        if (idx > 0) setActiveCard(cards[idx - 1]);
      }
    }),
    // 空格：展开答案
    el('button', {
      class: 'btn btn-primary', style: { fontSize: '13px', padding: '4px 14px', minHeight: '28px', height: '28px', borderRadius: '16px' }, text: '翻开答案',
      onClick: () => { if (activeShowBtn) activeShowBtn.click(); }
    }),
    // 下一个
    el('button', {
      class: 'btn btn-ghost', title: '下一个', style: { color: '#fff', fontSize: '16px', fontWeight: '700', lineHeight: '1', padding: '0', width: '26px', minHeight: '26px', height: '26px', borderRadius: '7px', background: 'rgba(255,255,255,0.2)', border: '1px solid rgba(255,255,255,0.38)' }, text: '↓',
      onClick: () => {
        const idx = cards.findIndex(c => c.el === activeCard);
        if (idx >= 0 && idx < cards.length - 1) setActiveCard(cards[idx + 1]);
      }
    }),
    el('div', { style: { width: '1px', height: '14px', background: 'rgba(255,255,255,0.2)' } }),
    // 乱序/顺序 合成一个切换按钮（显示当前状态，点一下切换）
    el('button', {
      class: 'btn btn-ghost', title: '切换乱序 / 顺序复习',
      style: { color: '#fff', fontSize: '12px', padding: '4px 8px', minHeight: '26px', height: '26px' },
      text: reviewRandomMode ? '🔀 乱序中' : '🔢 顺序中',
      onClick: () => {
        reviewRandomMode = !reviewRandomMode;
        if (reviewRandomMode) {
          const ids = points.map(p => p.id);
          for (let i = ids.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [ids[i], ids[j]] = [ids[j], ids[i]];
          }
          reviewRandomIds = ids;
          toastSuccess('已开启乱序复习');
        } else {
          reviewRandomIds = null;
          toastSuccess('已恢复顺序复习');
        }
        renderReview({ query: { filter } });
      }
    })
  ]);
  document.body.appendChild(touchBar);

  // 在返回时清理悬浮条
  const originalBackOnclick = document.getElementById('btn-back').onclick;
  document.getElementById('btn-back').onclick = () => {
    touchBar.remove();
    window.onkeydown = null;
    if (originalBackOnclick) originalBackOnclick();
  };

  // 设置第一张卡片为当前焦点
  if (cards.length > 0) {
    setActiveCard(cards[0]);
  }

  function setActiveCard(cardObj) {
    // 移除之前的边框
    if (activeCard) activeCard.style.border = '1px solid rgba(0,0,0,.05)';

    activeCard = cardObj.el;
    activeAnswer = cardObj.answer;
    activeShowBtn = cardObj.showBtn;
    activePoint = cardObj.p;
    currentIndex = cards.findIndex(c => c.el === activeCard);

    // 加上高亮边框
    activeCard.style.border = '2px solid var(--primary)';
    activeCard.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // 更新输入框
    const inputEl = touchBar.querySelector('input');
    if (inputEl) inputEl.placeholder = `${currentIndex + 1}/${cards.length}`;
  }

  // 绑定快捷键
  window.onkeydown = (e) => {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    if (!activeCard) return;

    // L 键乱序
    if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      reviewRandomMode = true;
      const ids = points.map(p => p.id);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      reviewRandomIds = ids;
      toastSuccess('🔀 已开启乱序复习');
      renderReview({ query: { filter } });
      return;
    }

    // S 键顺序
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      reviewRandomMode = false;
      reviewRandomIds = null;
      toastSuccess('🔢 已恢复顺序复习');
      renderReview({ query: { filter } });
      return;
    }

    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      // 模拟点击“显示答案”
      if (activeShowBtn) activeShowBtn.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      // 找下一张卡片
      const idx = cards.findIndex(c => c.el === activeCard);
      if (idx >= 0 && idx < cards.length - 1) {
        setActiveCard(cards[idx + 1]);
      } else {
        toastSuccess('已经是最后一张了');
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = cards.findIndex(c => c.el === activeCard);
      if (idx > 0) {
        setActiveCard(cards[idx - 1]);
      }
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      // 如果答案没显示，先不处理
      if (activeAnswer && activeAnswer.classList.contains('hidden')) return;

      const btnText = e.key === '1' ? '忘了' : e.key === '2' ? '模糊' : '记得';
      // 在当前卡片里找到对应的按钮并点击
      const btn = Array.from(activeAnswer.querySelectorAll('button')).find(b => b.textContent.includes(btnText));
      if (btn) btn.click();
    } else if (e.key === 'Escape') {
      window.onkeydown = null;
      touchBar.remove();
      navigate('#/');
    }
  };

  // 清理快捷键（离开页面时）
  document.getElementById('btn-back').onclick = () => {
    window.onkeydown = null;
    touchBar.remove();
    navigate('#/');
  };
}

function tabBtn(label, value, current) {
  return el('button', {
    class: `btn btn-sm ${value === current ? 'btn-primary' : 'btn-ghost'}`,
    text: label,
    onClick: () => navigate(`#/review?filter=${value}`),
  });
}

function reviewCard(p, filter, index) {
  const task = store.getTask(p.taskId || p.chapterId);
  const folderPath = (() => {
    if (!task) return '';
    const names = [], seen = new Set();
    let cur = task;
    while (cur && !seen.has(cur.id)) { seen.add(cur.id); names.unshift(cur.name || '未命名'); cur = cur.parentId ? store.getTask(cur.parentId) : null; }
    return names.join(' / ');
  })();

  const answer = el('div', { class: 'hidden', style: { marginTop: '8px', paddingTop: '8px', borderTop: '1px solid rgba(0,0,0,.06)' } }, [
    p.explanation ? el('div', { style: { marginBottom: '8px' } }, [
      el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '2px' }, text: '解释' }),
      el('div', { text: p.explanation, style: { whiteSpace: 'pre-wrap' } }),
    ]) : null,

    // 快捷查看附件
    (p.imageIds && p.imageIds.length > 0) || (p.pdfFiles && p.pdfFiles.length > 0) ? el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' } }, [
      p.imageIds && p.imageIds.length > 0 ? el('button', {
        class: 'btn btn-sm btn-ghost', text: `🖼 查看图片 (${p.imageIds.length})`,
        onClick: () => showImages(p.imageIds)
      }) : null,
      p.pdfFiles && p.pdfFiles.length > 0 ? el('button', {
        class: 'btn btn-sm btn-ghost', text: `📄 打开 PDF (${p.pdfFiles.length})`,
        onClick: () => window.location.hash = `#/pdf-viewer/${p.pdfFiles[0].id}?pointId=${p.id}`
      }) : null
    ]) : null,

    // 错题统计
    p.isErrorProne ? el('div', { style: { fontSize: '12px', color: 'var(--danger)', marginBottom: '6px' } }, [
      (() => {
        const s = store.getErrorStats(p);
        return `❗ 易错知识点 · 共复习 ${s.totalCount} 次，忘了 ${s.forgotCount} 次，错误率 ${s.errorRate}%`;
      })(),
    ]) : null,
    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '4px' } }, [
      `已背 ${p.reviewCount} 遍 · 难度 ${p.difficulty}/10 · 下次 ${fmtDate(p.nextReviewAt)}`,
    ]),
    el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, [
      ratingBtn('😣 忘了', 'forgot', p, filter),
      ratingBtn('😐 模糊', 'vague', p, filter),
      ratingBtn('😊 记得', 'remember', p, filter),
    ]),
    // 推迟/排除的恢复按钮
    p.excluded ? el('div', { style: { marginTop: '12px', padding: '8px', background: 'rgba(239,71,111,.08)', borderRadius: '6px', fontSize: '13px', color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
      el('span', { text: '⛔ 已从待复习排除' }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '恢复',
        onClick: () => { store.unexcludePoint(p.id); toastSuccess('已恢复'); renderReview({ query: { filter } }); },
      }),
    ]) : null,
    (!p.excluded && p.snoozedUntil) ? el('div', { style: { marginTop: '12px', padding: '8px', background: 'rgba(255,209,102,.15)', borderRadius: '6px', fontSize: '13px', color: '#8A6D1B', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
      el('span', { text: `⏰ 已推迟到 ${fmtDate(p.snoozedUntil)}` }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消推迟',
        onClick: () => { store.snoozePoint(p.id, null); toastSuccess('已取消推迟'); renderReview({ query: { filter } }); },
      }),
    ]) : null,
  ]);

  const showBtn = el('button', {
    class: 'btn btn-ghost btn-sm', text: '👁 显示答案 (空格)',
    style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '11px', flex: 'none' },
    onClick: (e) => {
      const hidden = answer.classList.toggle('hidden');
      e.target.textContent = hidden ? '👁 显示答案 (空格)' : '🙈 收起';
      // 展开后题目换行完整显示；收起时恢复单行，保持列表紧凑
      contentEl.style.whiteSpace = hidden ? 'nowrap' : 'pre-wrap';
      contentEl.style.overflow = hidden ? 'hidden' : 'visible';
      rowEl.style.alignItems = hidden ? 'center' : 'flex-start';
    },
  });

  const contentEl = el('span', {
    style: { fontWeight: '600', fontSize: '13px', lineHeight: '1.35', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '1 1 auto', minWidth: '0' },
    text: p.content, title: p.content,
  });

  const rowEl = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0' } }, [
    task ? el('span', {
      style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 1 auto', maxWidth: '28%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      text: `📁 ${folderPath}`, title: folderPath,
    }) : null,
    el('span', { style: { fontSize: '12px', color: 'var(--primary)', fontWeight: 'bold', flex: 'none' }, text: `#${index + 1}` }),
    contentEl,
    showBtn,
  ]);

  const cardEl = el('div', {
    class: 'card',
    style: { cursor: 'pointer', border: '1px solid rgba(0,0,0,.05)', transition: 'border 0.2s', padding: '4px 8px', marginBottom: '4px' },
    //平板体验核心：点击卡片任意位置，即可展开/收起解释
    onClick: (e) => {
      // 如果点到了里面的按钮，不触发卡片翻转
      if (e.target.tagName === 'BUTTON' || e.target.closest('button') || e.target.closest('.hidden')) return;
      if (showBtn) showBtn.click();
    }
  }, [
    rowEl,
    answer,
  ]);

  return { el: cardEl, answer, showBtn, p };
}

function ratingBtn(label, rating, point, filter) {
  return el('button', {
    class: 'btn btn-sm btn-ghost', text: label,
    onClick: () => {
      store.ratePoint(point.id, rating);
      if (rating === 'forgot') {
        store.incrementErrorCount(point.id);
      }
      toastSuccess('已记录');
      renderReview({ query: { filter } });
    },
  });
}

//预览图片弹窗
async function showImages(imageIds) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, background: 'rgba(0,0,0,0.9)' } });
  const imgWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', padding: '20px', maxHeight: '80vh', overflowY: 'auto', justifyContent: 'center' } });

  mask.appendChild(el('h3', { text: '附件预览', style: { color: '#fff', textAlign: 'center', marginTop: '20px' } }));
  mask.appendChild(imgWrap);

  for (const id of imageIds) {
    const rec = await dbGet('images', id);
    if (rec && (rec.annotatedBlob || rec.originalBlob)) {
      const url = URL.createObjectURL(rec.annotatedBlob || rec.originalBlob);
      imgWrap.appendChild(el('img', {
        src: url,
        style: { maxWidth: '100%', maxHeight: '60vh', borderRadius: '8px', objectFit: 'contain' },
        onLoad: () => URL.revokeObjectURL(url)
      }));
    }
  }

  const closeBtn = el('button', { class: 'btn btn-primary', text: '关闭', style: { position: 'fixed', bottom: '30px', left: '50%', transform: 'translateX(-50%)' }, onClick: () => mask.remove() });
  mask.appendChild(closeBtn);

  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

/** 管理待复习：批量设置下次复习日期 */
function openDueManager() {
  const allPoints = store.getPoints();
  const selected = new Set();

  const countEl = el('span', { style: { fontSize: '10px', color: 'var(--primary-dark)', marginLeft: 'auto' }, text: '' });
  const syncCount = () => { countEl.textContent = `已选 ${selected.size}`; };

  // 一行一条：勾选框 + 题目（省略号）+ 日期，跟待复习列表保持同样的紧凑节奏
  const list = el('div', { style: { maxHeight: '60vh', overflowY: 'auto', margin: '0 0 8px' } },
    allPoints.map(p => el('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 2px', borderBottom: '1px solid rgba(0,0,0,.05)', cursor: 'pointer', lineHeight: '1.2' } }, [
      el('input', {
        type: 'checkbox',
        style: { width: '13px', height: '13px', margin: '0', flex: 'none' },
        onChange: (e) => { if (e.target.checked) selected.add(p.id); else selected.delete(p.id); syncCount(); },
      }),
      el('span', { style: { flex: '1 1 auto', minWidth: '0', fontSize: '12px', fontWeight: '500', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: p.content.slice(0, 50), title: p.content }),
      el('span', { style: { flex: 'none', fontSize: '10px', color: 'var(--text-2)', whiteSpace: 'nowrap' }, text: p.nextReviewAt ? p.nextReviewAt.slice(0, 10) : '未设置' }),
    ]))
  );

  const btnStyle = { height: '24px', minHeight: '24px', padding: '0 8px', fontSize: '11px', borderRadius: '12px' };

  const mask = el('div', { class: 'confirm-mask' }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', maxHeight: '90vh', overflow: 'auto' } }, [
      el('h3', { text: '管理待复习' }),
      el('div', { style: { display: 'flex', alignItems: 'center', margin: '0 0 6px' } }, [
        el('span', { text: '勾选后批量设置下次复习日期', style: { fontSize: '11px', color: 'var(--text-2)' } }),
        countEl,
      ]),
      list,
      el('div', { class: 'confirm-actions', style: { flexWrap: 'wrap', gap: '4px' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: btnStyle, onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选', style: btnStyle,
          onClick: () => {
            allPoints.forEach(p => selected.add(p.id));
            list.querySelectorAll('input').forEach(cb => cb.checked = true);
            syncCount();
          },
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '设为今天', style: btnStyle,
          onClick: () => {
            if (selected.size === 0) { alert('请先勾选'); return; }
            const today = new Date().toISOString();
            selected.forEach(id => store.updatePoint(id, { nextReviewAt: today }));
            toastSuccess(`已设置 ${selected.size} 个知识点为今天复习`);
            mask.remove();
            renderReview({ query: { filter: 'due' } });
          },
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '设为明天', style: btnStyle,
          onClick: () => {
            if (selected.size === 0) { alert('请先勾选'); return; }
            const tomorrow = new Date();
            tomorrow.setDate(tomorrow.getDate() + 1);
            selected.forEach(id => store.updatePoint(id, { nextReviewAt: tomorrow.toISOString() }));
            toastSuccess(`已设置 ${selected.size} 个知识点为明天复习`);
            mask.remove();
            renderReview({ query: { filter: 'due' } });
          },
        }),
      ]),
    ]),
  ]);
  document.body.appendChild(mask);
}