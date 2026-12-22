// src/utils/richFormat.js
// 自包含「文字格式条」：把主工具栏那排格式工具（字号/行距/对齐/主题底色/加粗/斜体/
// 符号/文字修饰/文字颜色/背景高亮）带到任意 contenteditable 容器里——
// 目前用于表格编辑器单元格、关系图编辑器文字块。
//
// 设计要点：
//   - 点按钮时选区会丢：所有按钮 mousedown 阻止默认，模块内保存/恢复选区(lastRange)。
//   - 每次格式操作前后回调 beforeApply/afterApply，交由调用方 snapshot 进撤销历史。
//   - 颜色类复用全站色盘(renderColorPicker)，自动带收藏色与长按收藏。
//   - 不依赖主 textToolbar 的 ctx，独立可用。
import { el } from './dom.js';
import { renderColorPicker } from '../ui/colorPicker.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { cleanPastedText, cleanPastedHtml, PASTE_CLEAN_MODES } from './pasteClean.js';

const ICON = {
  fontSize: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V4h16v3"></path><path d="M9 20h6"></path><path d="M12 4v16"></path></svg>`,
  lineHeight: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="21" y1="6" x2="3" y2="6"></line><line x1="21" y1="12" x2="3" y2="12"></line><line x1="21" y1="18" x2="3" y2="18"></line><polyline points="7 10 3 14 7 18"></polyline><polyline points="17 10 21 14 17 18"></polyline></svg>`,
  align: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="21" y1="6" x2="3" y2="6"></line><line x1="21" y1="12" x2="13" y2="12"></line><line x1="21" y1="18" x2="3" y2="18"></line><line x1="3" y1="10" x2="3" y2="14"></line></svg>`,
  theme: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 9 9 3-9 3-3 9-3-9-9-3 9-3z"></path></svg>`,
  bold: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path></svg>`,
  italic: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="4" x2="10" y2="4"></line><line x1="14" y1="20" x2="5" y2="20"></line><line x1="15" y1="4" x2="9" y2="20"></line></svg>`,
  symbol: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`,
  underline: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v7a6 6 0 0 0 6 6 6 6 0 0 0 6-6V3"></path><line x1="4" y1="21" x2="20" y2="21"></line></svg>`,
  color: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10c1.1 0 2-.9 2-2 0-.33-.08-.66-.22-.97-.14-.3-.22-.62-.22-.97 0-.83.67-1.5 1.5-1.5h3.5c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8z"></path><circle cx="6.5" cy="11.5" r="1.5"></circle><circle cx="9.5" cy="7.5" r="1.5"></circle><circle cx="14.5" cy="7.5" r="1.5"></circle><circle cx="17.5" cy="11.5" r="1.5"></circle></svg>`,
  highlight: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#FFD166" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 9 9 3-9 3-3 9-3-9-9-3 9-3z"></path></svg>`,
  clearFormat: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--text-2)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15l6-6 5 5-6 6H3z"></path><path d="M13 5l6 6"></path><path d="M18 3l3 3"></path></svg>`,
  brush: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#e0536a" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4l6 6-8 8-6-6z"></path><path d="M6 12c-2 0-3 1.5-3 3 0 1.7-1 3-1 3s3 0 4-1.5c.6-.9.5-2 .5-2.5"></path></svg>`,
  image: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#4a90e2" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="8.5" cy="9" r="1.5"></circle><path d="M21 16l-5-5-6 7"></path></svg>`,
  quote: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--text-2)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7H4v5h4V9c0 3-1 4-3 5"></path><path d="M17 7h-3v5h4V9c0 3-1 4-3 5"></path></svg>`,
  mask: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--text-2)" stroke-width="2" fill="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="6" width="16" height="12" rx="2"></rect></svg>`,
  formula: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#4a90e2" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5h14L12 12l7 7H5"></path></svg>`,
  smartSelect: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#8e6fd6" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"></rect><path d="M8 12l3 3 5-6"></path></svg>`,
  copy: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#4a90e2" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"></rect><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"></path></svg>`,
  paste: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#2f9e6f" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"></path><path d="M8 11l4 4 4-4"></path><rect x="4" y="17" width="16" height="4" rx="1"></rect></svg>`,
  cut: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#e0536a" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="8.5" y1="8.5" x2="20" y2="20"></line><line x1="8.5" y1="15.5" x2="20" y2="4"></line></svg>`,
  indent: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--text-2)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"></path><path d="M8 9l-4 3 4 3"></path><path d="M16 19h4"></path></svg>`,
  globe: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="#4a90e2" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><line x1="3" y1="12" x2="21" y2="12"></line><path d="M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"></path></svg>`,
  link: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--text-2)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`,
  delete: `<svg viewBox="0 0 24 24" width="16" height="16" stroke="var(--danger, #e0536a)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`,
};

/**
 * 生成文字格式条。
 * @param {Object} opts
 * @param {Function} opts.getRoot  返回当前可编辑根容器（无编辑器时为 null）
 * @param {Function} [opts.beforeApply] 格式操作前调用（调用方 snapshot）
 * @param {Function} [opts.afterApply]  格式操作后调用（调用方 refresh / redraw）
 * @param {Function} [opts.onThemeColor] (color)=>void 主题底色：给选中单元格/文字块上底色；不传则退化为文字高亮
 * @param {boolean} [opts.compact=true] 紧凑尺寸
 * @returns {HTMLElement}
 */
export function createRichFormatBar(opts = {}) {
  const { getRoot, beforeApply, afterApply, onThemeColor, onOpenPasteDialog } = opts;
  const compact = opts.compact !== false;
  let lastRange = null;          // 模块内保存的最近选区（限 root 内）
  let popup = null;              // 当前展开的面板
  let popupOwner = null;         // 面板归属按钮

  // 监听选区变化：只要落在可编辑根内就记住，供面板点选后恢复
  const onSelChange = () => {
    const root = getRoot && getRoot();
    if (!root) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    if (root.contains(r.startContainer)) lastRange = r.cloneRange();
  };
  document.addEventListener('selectionchange', onSelChange);

  const restoreSel = () => {
    const root = getRoot && getRoot();
    if (!root) return false;
    const sel = window.getSelection();
    // 选区仍在 root 内则直接用
    if (sel && sel.rangeCount && root.contains(sel.anchorNode)) return true;
    // 否则恢复记住的选区
    if (lastRange && root.contains(lastRange.startContainer)) {
      try { sel.removeAllRanges(); sel.addRange(lastRange); return true; } catch (_) { }
    }
    return false;
  };

  const hasTextSelection = () => {
    const sel = window.getSelection();
    return !!(sel && sel.rangeCount && !sel.isCollapsed);
  };

  // 统一执行：前回调（让调用方激活编辑态/快照）→ 恢复选区 → 改 DOM → 记住新选区 → 后回调
  const run = (fn) => {
    const root = getRoot && getRoot();
    if (!root) { toastError('请先点进单元格 / 文字块再使用格式工具'); return; }
    // beforeApply 可能重新激活 contenteditable（关系图文字块失焦后会被移除），必须先做
    beforeApply && beforeApply();
    if (!restoreSel()) { toastError('请先选中要格式化的文字'); return; }
    try {
      fn();
      const sel = window.getSelection();
      const curRoot = getRoot && getRoot();
      if (curRoot && sel && sel.rangeCount && curRoot.contains(sel.anchorNode)) lastRange = sel.getRangeAt(0).cloneRange();
      afterApply && afterApply();
    } catch (e) {
      toastError('格式操作失败：' + (e && e.message || e));
    }
  };

  // 自定义包裹（字号/行距/文字修饰用 inline span，换行也连贯）
  const wrapSel = (styleCss) => {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const frag = range.extractContents();
    const span = document.createElement('span');
    span.style.cssText = 'display:inline;box-decoration-break:clone;-webkit-box-decoration-break:clone;' + styleCss;
    span.appendChild(frag);
    range.insertNode(span);
    const nr = document.createRange();
    nr.selectNodeContents(span);
    sel.removeAllRanges();
    sel.addRange(nr);
    lastRange = nr.cloneRange();
    return true;
  };

  // 设置选区所在块级元素的行距（表格=单元格，关系图=文字块）
  const setLineHeight = (v) => {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const root = getRoot();
    let n = sel.getRangeAt(0).startContainer;
    if (n.nodeType === Node.TEXT_NODE) n = n.parentElement;
    while (n && n !== root) {
      if (n.nodeType === Node.ELEMENT_NODE && /^(TD|TH|P|DIV|LI)$/i.test(n.tagName)) {
        n.style.lineHeight = v;
        return;
      }
      n = n.parentElement;
    }
    // 找不到块级元素（如直接是文字块的 span），退化为包裹 span
    wrapSel('line-height:' + v + ';');
  };

  const exec = (cmd, val = null) => {
    document.execCommand('styleWithCSS', false, true);
    if (val === null) document.execCommand(cmd, false, null);
    else document.execCommand(cmd, false, val);
  };

  // ---------- 面板：定位到按钮下方，点外部关闭 ----------
  const closePopup = () => {
    if (popup) { popup.remove(); popup = null; }
    popupOwner = null;
  };
  const openPopup = (anchor, build) => {
    if (popupOwner === anchor) { closePopup(); return; }
    closePopup();
    popup = el('div', {
      class: 'kg-rfmt-popup',
      // 点面板内任何控件都不让编辑区失焦，保住选区（关系图文字块失焦即结束编辑）
      onMousedown: (e) => e.preventDefault(),
      style: {
        position: 'fixed', zIndex: '100000090', background: 'var(--card, #fff)',
        border: '1px solid var(--border, #ddd)', borderRadius: '8px', padding: '8px',
        boxShadow: '0 8px 24px rgba(0,0,0,.18)', display: 'flex', flexWrap: 'wrap',
        gap: '4px', alignItems: 'center', maxWidth: 'min(92vw, 420px)',
      },
    });
    document.body.appendChild(popup);
    build(popup);
    const r = anchor.getBoundingClientRect();
    const w = popup.offsetWidth, h = popup.offsetHeight;
    popup.style.left = Math.max(6, Math.min(r.left, window.innerWidth - w - 6)) + 'px';
    popup.style.top = (r.bottom + h + 6 > window.innerHeight ? Math.max(6, r.top - h - 6) : r.bottom + 6) + 'px';
    popupOwner = anchor;
  };
  // 点面板外部关闭（延迟注册，避免与本次 click 冲突）
  document.addEventListener('pointerdown', (e) => {
    if (!popup) return;
    if (popup.contains(e.target) || (popupOwner && popupOwner.contains(e.target))) return;
    closePopup();
  });

  const mkBtn = (svgHtml, title, onClick) => {
    const b = el('button', {
      class: 'btn btn-sm btn-ghost kg-rfmt-btn',
      title,
      style: {
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        minWidth: compact ? '26px' : '32px', height: compact ? '26px' : '32px',
        padding: compact ? '2px' : '4px', touchAction: 'manipulation', userSelect: 'none',
      },
      // 关键：阻止按钮抢焦点，保住当前选区
      onMousedown: (e) => e.preventDefault(),
      onPointerdown: (e) => { if (e.pointerType !== 'mouse') e.preventDefault(); },
      onClick: (e) => { e.preventDefault(); onClick(b); },
    });
    b.innerHTML = svgHtml;
    return b;
  };
  const chip = (label, onClick) => el('button', {
    class: 'btn btn-sm btn-ghost', text: label,
    style: { minWidth: '34px', height: '26px', padding: '2px 6px', fontSize: '12px' },
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => { e.preventDefault(); onClick(); },
  });

  const bar = el('div', {
    class: 'kg-rfmt-bar',
    style: { display: 'flex', flexWrap: 'wrap', gap: '3px', alignItems: 'center' },
  });

  // 1) 字号
  bar.appendChild(mkBtn(ICON.fontSize, '字号', (b) => openPopup(b, (p) => {
    [12, 14, 16, 18, 20, 24, 28, 32].forEach(px => p.appendChild(chip(String(px), () => {
      run(() => { if (!wrapSel('font-size:' + px + 'px;')) toastError('请先选中文字'); });
      closePopup();
    })));
  })));

  // 2) 行距
  bar.appendChild(mkBtn(ICON.lineHeight, '行距', (b) => openPopup(b, (p) => {
    ['1', '1.3', '1.5', '1.8', '2'].forEach(v => p.appendChild(chip(v, () => { run(() => setLineHeight(v)); closePopup(); })));
  })));

  // 3) 对齐
  bar.appendChild(mkBtn(ICON.align, '对齐', (b) => openPopup(b, (p) => {
    [['左', 'justifyLeft'], ['中', 'justifyCenter'], ['右', 'justifyRight'], ['两端', 'justifyFull']].forEach(([label, cmd]) =>
      p.appendChild(chip(label, () => { run(() => exec(cmd)); closePopup(); })));
  })));

  // 4) 主题底色：优先给选中的单元格 / 文字块上底色，否则退化高亮
  bar.appendChild(mkBtn(ICON.theme, '主题底色（给选中单元格 / 文字块上底色）', (b) => openPopup(b, (p) => {
    p.appendChild(renderColorPicker({
      current: '#FFF2CC',
      onChange: (color) => {
        run(() => {
          if (typeof onThemeColor === 'function') onThemeColor(color);
          else exec('hiliteColor', color);
        });
        closePopup();
      },
    }));
  })));

  // 5) 加粗
  bar.appendChild(mkBtn(ICON.bold, '加粗', () => run(() => { if (hasTextSelection()) exec('bold'); else toastError('请先选中文字'); })));
  // 6) 斜体
  bar.appendChild(mkBtn(ICON.italic, '斜体', () => run(() => { if (hasTextSelection()) exec('italic'); else toastError('请先选中文字'); })));

  // 7) 符号
  bar.appendChild(mkBtn(ICON.symbol, '插入符号', (b) => openPopup(b, (p) => {
    const syms = ['。', '；', '、', '→', '←', '↑', '↓', '↔', '★', '☆', '✓', '✗', '×', '÷', '±', '∞', '①', '②', '③', '€', '£', '¥', '§', '¶'];
    syms.forEach(s => p.appendChild(chip(s, () => { run(() => exec('insertText', s)); closePopup(); })));
  })));

  // 8) 文字修饰（下划线 / 删除线 / 波浪线）
  bar.appendChild(mkBtn(ICON.underline, '文字修饰（下划线 / 删除线 / 波浪线）', (b) => openPopup(b, (p) => {
    [['下划线', 'text-decoration:underline;'],
     ['删除线', 'text-decoration:line-through;'],
     ['波浪线', 'text-decoration:underline wavy;'],
     ['清除修饰', 'text-decoration:none;']].forEach(([label, css]) =>
      p.appendChild(chip(label, () => { run(() => wrapSel(css)); closePopup(); })));
  })));

  // 9) 文字颜色
  bar.appendChild(mkBtn(ICON.color, '文字颜色', (b) => openPopup(b, (p) => {
    p.appendChild(renderColorPicker({ current: '#222222', onChange: (color) => { run(() => exec('foreColor', color)); closePopup(); } }));
  })));

  // 10) 背景高亮
  bar.appendChild(mkBtn(ICON.highlight, '背景高亮', (b) => openPopup(b, (p) => {
    p.appendChild(renderColorPicker({ current: '#FFD166', onChange: (color) => { run(() => exec('hiliteColor', color)); closePopup(); } }));
  })));

  // 分隔符：以下是「内容工具」（与主工具栏同款）
  bar.appendChild(el('span', { style: { width: '1px', height: '18px', background: 'var(--border, #ddd)', margin: '0 2px' } }));

  // 11) 清除格式
  bar.appendChild(mkBtn(ICON.clearFormat, '清除格式', () => run(() => exec('removeFormat'))));

  // 12) 格式刷：复制当前选区样式 → 应用到下一次选中文字
  let brushStyles = null;
  const brushBtn = mkBtn(ICON.brush, '格式刷（先选中带格式的文字点一下，再选中目标文字点一下）', () => {
    if (!brushStyles) {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) { toastError('请先选中带有格式的文字'); return; }
      let node = sel.getRangeAt(0).startContainer;
      if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      const cs = window.getComputedStyle(node);
      brushStyles = {
        color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize,
        fontWeight: cs.fontWeight, fontStyle: cs.fontStyle, textDecoration: cs.textDecoration,
      };
      brushBtn.style.background = 'rgba(142,202,230,.4)';
      toastError('格式已复制，请选中目标文字再点一次格式刷');
    } else {
      run(() => {
        const s = brushStyles;
        wrapSel(`color:${s.color};background-color:${s.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'transparent' : s.backgroundColor};font-size:${s.fontSize};font-weight:${s.fontWeight};font-style:${s.fontStyle};text-decoration:${s.textDecoration};`);
      });
      brushStyles = null;
      brushBtn.style.background = '';
    }
  });
  bar.appendChild(brushBtn);

  // 隐藏的文件选择框（插入图片用）
  const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      run(() => {
        const img = document.createElement('img');
        img.src = dataUrl;
        img.style.cssText = 'max-width:100%;height:auto;border-radius:6px;margin:4px 0;';
        const sel = window.getSelection();
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(img);
        const nr = document.createRange();
        nr.setStartAfter(img); nr.collapse(true);
        sel.removeAllRanges(); sel.addRange(nr);
      });
    };
    reader.readAsDataURL(f);
    fileInput.value = '';
  });

  // 13) 插入图片
  bar.appendChild(mkBtn(ICON.image, '插入本地图片', () => fileInput.click()));

  // 14) 引用块
  bar.appendChild(mkBtn(ICON.quote, '引用块', () => run(() => {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toastError('请先选中要引用的文字'); return; }
    const range = sel.getRangeAt(0);
    const frag = range.extractContents();
    const quote = document.createElement('span');
    quote.style.cssText = 'display:block;border-left:3px solid var(--primary,#4a90e2);padding:2px 10px;margin:4px 0;color:var(--muted-foreground);background:rgba(74,144,226,.06);box-decoration-break:clone;-webkit-box-decoration-break:clone;';
    quote.appendChild(frag);
    range.insertNode(quote);
    const nr = document.createRange();
    nr.selectNodeContents(quote);
    sel.removeAllRanges(); sel.addRange(nr);
  })));

  // 15) 挖空/遮挡：选中文字点一下变遮挡，点遮挡块可切换显示/隐藏
  bar.appendChild(mkBtn(ICON.mask, '挖空/遮挡（点遮挡块可切换显示）', () => run(() => {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toastError('请先选中要遮挡的文字'); return; }
    const range = sel.getRangeAt(0);
    const frag = range.extractContents();
    const span = document.createElement('span');
    span.className = 'mask-block';
    span.dataset.isMasked = 'true';
    span.dataset.originalColor = 'rgba(255,209,102,0.3)';
    span.style.cssText = 'background:rgba(255,209,102,0.3);color:transparent;cursor:pointer;border-radius:3px;padding:0 4px;transition:all .2s;user-select:none;display:inline;';
    span.appendChild(frag);
    span.onclick = function (e) {
      e.stopPropagation();
      const hidden = this.dataset.isMasked === 'true';
      this.dataset.isMasked = hidden ? 'false' : 'true';
      this.style.setProperty('color', hidden ? 'inherit' : 'transparent', 'important');
      this.style.setProperty('background', hidden ? 'rgba(255,209,102,0.3)' : 'rgba(255,209,102,0.3)', 'important');
    };
    range.insertNode(span);
  })));

  // 16) 数学公式：弹出输入框，用 KaTeX 渲染后插入
  bar.appendChild(mkBtn(ICON.formula, '插入数学公式', (b) => openPopup(b, (p) => {
    p.style.flexDirection = 'column';
    p.style.alignItems = 'stretch';
    p.style.width = '280px';
    const input = el('input', {
      type: 'text', placeholder: '输入 LaTeX，如 x^2+\\frac{1}{2}',
      style: { width: '100%', boxSizing: 'border-box', padding: '6px', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '6px' },
    });
    const preview = el('div', { style: { minHeight: '28px', padding: '6px', fontSize: '13px', color: 'var(--muted-foreground)', wordBreak: 'break-all' } , text: '预览' });
    const inputEv = () => {
      const v = input.value.trim();
      if (!v) { preview.textContent = '预览'; return; }
      if (window.katex && window.katex.renderToString) {
        try { preview.innerHTML = window.katex.renderToString(v, { throwOnError: false }); return; } catch (_) { }
      }
      preview.textContent = v;
    };
    input.addEventListener('input', inputEv);
    const insert = el('button', {
      class: 'btn btn-sm btn-primary', text: '插入公式',
      style: { marginTop: '4px' },
      onMousedown: (e) => e.preventDefault(),
      onClick: () => {
        const v = input.value.trim();
        if (!v) { toastError('请先输入公式'); return; }
        run(() => {
          let html;
          if (window.katex && window.katex.renderToString) {
            try { html = '<span class="katex-inline">' + window.katex.renderToString(v, { throwOnError: false, displayMode: false }) + '</span>'; }
            catch (_) { html = document.createTextNode(v).textContent; }
          } else html = v;
          const sel = window.getSelection();
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const tpl = document.createElement('template');
          tpl.innerHTML = html;
          const frag = tpl.content;
          const last = frag.lastChild;
          range.insertNode(frag);
          if (last) { const nr = document.createRange(); nr.setStartAfter(last); nr.collapse(true); sel.removeAllRanges(); sel.addRange(nr); }
        });
        closePopup();
      },
    });
    p.appendChild(input); p.appendChild(preview); p.appendChild(insert);
    setTimeout(() => input.focus(), 0);
  })));

  // ---------- 与主工具栏同款的内容工具（前 5 个）：智能选择 / 复制 / 粘贴 / 剪切 / 缩进 ----------
  bar.appendChild(el('span', { style: { width: '1px', height: '18px', background: 'var(--border, #ddd)', margin: '0 2px' } }));

  // 17) 智能选择：全选当前根 / 按句 / 按字数（与主工具栏 ☑️ 一致，作用于编辑根）
  bar.appendChild(mkBtn(ICON.smartSelect, '智能选择（全选 / 按句 / 按字数）', (b) => openPopup(b, (p) => {
    const root = getRoot && getRoot();
    if (!root) { closePopup(); toastError('请先点进单元格 / 文字块'); return; }
    const selectAll = () => {
      const sel = window.getSelection(); const r = document.createRange();
      r.selectNodeContents(root); sel.removeAllRanges(); sel.addRange(r); lastRange = r.cloneRange();
    };
    p.appendChild(chip('全选', () => { selectAll(); closePopup(); }));
    p.appendChild(chip('第一句', () => {
      const text = root.textContent || '';
      const idx = text.search(/[。！？!?；;]/);
      selectChars(root, 0, idx < 0 ? text.length : idx + 1); closePopup();
    }));
    p.appendChild(chip('前 10 字', () => { const text = root.textContent || ''; selectChars(root, 0, Math.min(10, text.length)); closePopup(); }));
    p.appendChild(chip('后 10 字', () => { const text = root.textContent || ''; selectChars(root, Math.max(0, text.length - 10), text.length); closePopup(); }));
  })));

  // 选中 root 内第 start~end 个字符（按文本节点遍历）
  function selectChars(root, start, end) {
    const sel = window.getSelection();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node, pos = 0, r = document.createRange(), began = false, done = false;
    while ((node = walker.nextNode()) && !done) {
      const len = node.data.length;
      if (!began && pos + len > start) { r.setStart(node, start - pos); began = true; }
      if (began && pos + len >= end) { r.setEnd(node, end - pos); done = true; }
      pos += len;
    }
    if (began) {
      if (!done) r.setEnd(root, root.childNodes.length);
      sel.removeAllRanges(); sel.addRange(r); lastRange = r.cloneRange();
    }
  }

  // 18) 复制：把选中内容以 text/html + text/plain 写入系统剪贴板 + 应用内剪贴板
  const copyRich = async () => {
    const root = getRoot && getRoot();
    if (!root) { toastError('请先点进单元格 / 文字块'); return; }
    beforeApply && beforeApply();
    if (!restoreSel()) { toastError('请先选中要复制的文字'); return; }
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toastError('请先选中要复制的文字'); return; }
    const div = document.createElement('div');
    div.appendChild(sel.getRangeAt(0).cloneContents());
    const html = div.innerHTML, text = div.textContent || '';
    try { localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html, text, ts: Date.now() })); localStorage.setItem('kg_clipboard_text', text); } catch (_) { }
    let ok = false;
    try {
      if (window.isSecureContext && navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
        ok = true;
      }
    } catch (_) { }
    if (!ok) {
      const tmp = document.createElement('div');
      tmp.contentEditable = 'true'; tmp.innerHTML = html;
      tmp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(tmp);
      const rr = document.createRange(); rr.selectNodeContents(tmp);
      const s2 = window.getSelection(); s2.removeAllRanges(); s2.addRange(rr);
      try { ok = document.execCommand('copy'); } catch (_) { }
      s2.removeAllRanges(); document.body.removeChild(tmp);
    }
    toastSuccess(ok ? '已复制（带格式）' : '已存入应用内剪贴板');
  };
  bar.appendChild(mkBtn(ICON.copy, '复制选中文字（带格式）', () => copyRich()));

  // 19) 粘贴：弹出「选择粘贴格式」面板（由调用方负责读剪贴板并插入）
  bar.appendChild(mkBtn(ICON.paste, '粘贴（可选纯文本 / 带格式 + 五档净化）', () => {
    if (typeof onOpenPasteDialog === 'function') onOpenPasteDialog();
    else toastError('当前编辑器不支持粘贴面板');
  }));

  // 20) 剪切：复制后删除选区
  bar.appendChild(mkBtn(ICON.cut, '剪切选中文字（带格式）', () => {
    const root = getRoot && getRoot();
    if (!root) { toastError('请先点进单元格 / 文字块'); return; }
    beforeApply && beforeApply();
    if (!restoreSel()) { toastError('请先选中要剪切的文字'); return; }
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toastError('请先选中要剪切的文字'); return; }
    const div = document.createElement('div');
    div.appendChild(sel.getRangeAt(0).cloneContents());
    const html = div.innerHTML, text = div.textContent || '';
    try { localStorage.setItem('kg_rich_clipboard', JSON.stringify({ html, text, ts: Date.now() })); localStorage.setItem('kg_clipboard_text', text); } catch (_) { }
    const write = async () => {
      try {
        if (window.isSecureContext && navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
          await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
          })]);
        }
      } catch (_) { }
    };
    write();
    run(() => { const s = window.getSelection(); if (s.rangeCount && !s.isCollapsed) s.getRangeAt(0).deleteContents(); });
    toastSuccess('已剪切');
  }));

  // 21) 缩进：插入全角空格
  bar.appendChild(mkBtn(ICON.indent, '插入空格缩进', (b) => openPopup(b, (p) => {
    [1, 2, 4, 8].forEach(n => p.appendChild(chip(n + '格', () => { run(() => exec('insertText', '\u3000'.repeat(n))); closePopup(); })));
  })));

  // 22) 插入链接：给选中文字加超链接
  bar.appendChild(mkBtn(ICON.link, '插入链接（给选中文字加超链接）', () => {
    if (!restoreSel() || !hasTextSelection()) { toastError('请先选中要加链接的文字'); return; }
    const url = window.prompt('请输入链接地址（网址请带 http:// 或 https://）', 'https://');
    if (!url || !url.trim()) return;
    run(() => exec('createLink', url.trim()));
  }));

  // 23) 删除选中文字：只删除当前选中的文字
  bar.appendChild(mkBtn(ICON.delete, '删除选中文字（只删选区，不清空整格）', () => {
    run(() => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) { toastError('请先选中要删除的文字'); return; }
      sel.getRangeAt(0).deleteContents();
    });
  }));

  // 提供销毁钩子（弹窗移除时调用，解绑选区监听）
  bar._destroyRichFormat = () => {
    document.removeEventListener('selectionchange', onSelChange);
    closePopup();
    if (fileInput && fileInput.parentNode) fileInput.parentNode.removeChild(fileInput);
  };
  return bar;
}

/**
 * 读取系统剪贴板的 text/html + text/plain，读不到时回退应用内剪贴板。
 * @returns {Promise<{html:string,text:string}>}
 */
export async function readRichClipboard() {
  let html = '', text = '';
  try {
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!html && item.types.includes('text/html')) { try { html = await (await item.getType('text/html')).text(); } catch (_) { } }
        if (!text && item.types.includes('text/plain')) { try { text = await (await item.getType('text/plain')).text(); } catch (_) { } }
      }
    }
  } catch (_) { }
  if (!html || !text) {
    try {
      const internal = JSON.parse(localStorage.getItem('kg_rich_clipboard') || 'null');
      if (internal) { if (!html && internal.html) html = internal.html; if (!text && internal.text) text = internal.text; }
    } catch (_) { }
  }
  if (!text) text = localStorage.getItem('kg_clipboard_text') || '';
  return { html, text };
}

/**
 * 通用「选择粘贴格式」面板（表格 / 关系图编辑器共用）。
 * 与主工具栏那套一致：带格式 / 纯文本 + 五档净化，选择会被记住。
 * @param {(withFormat:boolean, cleanMode:string)=>void} onConfirm 读取剪贴板并插入由调用方完成
 */
export function openRichPasteDialog(onConfirm) {
  let pref = { withFormat: true, cleanMode: 'all' };
  try {
    const saved = JSON.parse(localStorage.getItem('kg_paste_pref') || 'null');
    if (saved && typeof saved.withFormat === 'boolean') pref = saved;
  } catch (_) { }
  let cleanMode = pref.cleanMode || 'all';

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: '100000095' } });
  const doPaste = (withFormat) => {
    try { localStorage.setItem('kg_paste_pref', JSON.stringify({ withFormat, cleanMode })); } catch (_) { }
    mask.remove();
    onConfirm(withFormat, cleanMode);
  };
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', padding: '16px', textAlign: 'center' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' } }, [
      el('h3', { text: '选择粘贴格式', style: { fontSize: '15px', marginBottom: '0' } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '2px 12px', fontSize: '12px', color: 'var(--text-3)', minHeight: '24px' }, onClick: () => mask.remove() }),
    ]),
    el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginBottom: '4px' } }, [
      el('button', { class: 'btn btn-sm btn-primary', text: '带格式粘贴', style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' }, onClick: () => doPaste(true) }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '纯文本粘贴', style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' }, onClick: () => doPaste(false) }),
    ]),
    el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '4px', marginBottom: '12px' } }),
    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '8px', textAlign: 'left' }, text: '深度净化（从轻到重）：' }),
    el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center' } },
      PASTE_CLEAN_MODES.map(([value, label]) => el('label', {
        style: { flex: '1 1 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)', whiteSpace: 'nowrap' },
      }, [el('input', { type: 'radio', name: 'rfCleanMode', value, checked: cleanMode === value, onChange: () => cleanMode = value }), label]))
    ),
    el('div', { style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '12px', textAlign: 'center' }, text: '带格式保留字体 / 颜色 / 底色；纯文本只留文字' }),
  ]);
  mask.appendChild(box);
  document.body.appendChild(mask);
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
}
