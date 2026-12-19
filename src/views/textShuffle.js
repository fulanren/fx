// src/views/textShuffle.js
// 卡片编辑富文本工具栏的「🔀 打乱顺序」（紧跟格式刷）：
// 按所选节点符号，把当前编辑框正文 / 文字解释里的文字切块后随机打乱顺序；
// 如果编辑框里有选中的文字，则只打乱选中的那一段。
// 符号面板沿用「管理断句符号」的格式：恢复默认 / 取消 / 完成 / 打乱 + 符号方格 + 自定义添加 + 全选 / 全不选 / 删除(n)。
import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { enableDragReorder } from '../ui/reorder.js';

const LS_LIST = 'kg_shuffle_seps';
const LS_SELECTED = 'kg_shuffle_selected';

// 常用节点符号：中文形式 + 英文形式 + 换行 + 空格（顺序即面板里的展示顺序）
export const SHUFFLE_DEFAULT_SEPS = [
  '。', '！', '？', '；', '，', '、', '：', '…', '—',
  '.', '!', '?', ';', ',', ':', '...', '-', '"', "'",
  '\n', ' '
];
// 默认只选中一个节点符号（中文逗号「，」）
const SHUFFLE_DEFAULT_SELECTED = ['，'];
// 旧版默认（一次选中 7 个 / 上一版默认选中「。」）：读到旧默认时自动升级为只选中「，」
const SHUFFLE_OLD_DEFAULT_SELECTED = ['。', '！', '？', '.', '!', '?', '\n'];
const SHUFFLE_PREV_DEFAULT_SELECTED = ['。'];

function isOldDefaultSelected(saved) {
  const same = (arr, target) => arr.length === target.length && arr.every(s => target.includes(s));
  return same(saved, SHUFFLE_OLD_DEFAULT_SELECTED) || same(saved, SHUFFLE_PREV_DEFAULT_SELECTED);
}

/** 符号在格子里的显示文字（换行 / 空格不能真的显示成空白格） */
function sepDisplay(sep) {
  if (sep === '\n') return '↵';
  if (sep === ' ') return '␣';
  if (sep === '\t') return '⇥';
  return sep;
}
function sepTitle(sep) {
  if (sep === '\n') return '↵ (换行)';
  if (sep === ' ') return '␣ (空格)';
  if (sep === '\t') return '⇥ (制表符)';
  return sep;
}

function loadList() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_LIST) || '[]');
    if (Array.isArray(saved) && saved.length) {
      const list = [...new Set(saved.filter(s => typeof s === 'string' && s.length))];
      if (list.length) return list;
    }
  } catch (e) { }
  return [...SHUFFLE_DEFAULT_SEPS];
}

function loadSelected(list) {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_SELECTED) || '[]');
    if (Array.isArray(saved)) {
      if (!isOldDefaultSelected(saved)) {
        const set = new Set(saved.filter(s => list.includes(s)));
        if (set.size) return set;
      }
    }
  } catch (e) { }
  return new Set(SHUFFLE_DEFAULT_SELECTED.filter(s => list.includes(s)));
}

/** 取当前要打乱的编辑框：优先显式传入的，其次最近获得焦点的 .rich-text-editor，再其次可见编辑框 */
function getTargetEditor(preferred) {
  if (preferred && preferred.isConnected) return preferred;
  const last = window.__kgLastRichEditor;
  if (last && last.isConnected) {
    try { if (last.offsetParent !== null || document.body.contains(last)) return last; } catch (e) { }
  }
  const eds = [...document.querySelectorAll('.rich-text-editor')].filter(e => e.isConnected);
  const visible = eds.find(e => e.offsetParent !== null);
  return visible || eds[0] || null;
}

/**
 * 把编辑框内某个边界点换算成「整篇字符流」里的下标。
 * 字符流 = 所有文本节点的字符 + 每个 <br> 记作 1 个 '\n'（与切块遍历顺序一致）。
 */
function pointToCharIndex(editor, container, offset) {
  try {
    const r = document.createRange();
    r.setStart(editor, 0);
    r.setEnd(container, offset);
    let count = r.toString().length;
    editor.querySelectorAll('br').forEach(br => {
      try { if (r.comparePoint(br, 0) >= 0) count++; } catch (e) { }
    });
    return count;
  } catch (e) { return 0; }
}

/** 读取编辑框里当前选中的文字区间 {start,end}；没有选中（或选区不在编辑框内）返回 null */
export function getEditorSelectionRange(editor) {
  if (!editor) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  let startNode = r.startContainer, endNode = r.endContainer;
  if (!editor.contains(startNode) || !editor.contains(endNode)) return null;
  if (startNode === editor && r.startOffset >= editor.childNodes.length) return null;
  const start = pointToCharIndex(editor, startNode, r.startOffset);
  const end = pointToCharIndex(editor, endNode, r.endOffset);
  if (end <= start) return null;
  return { start, end };
}

/**
 * 纯文本切块 + 打乱写回编辑框（保留块内原有 HTML 样式/图片，用 Range 克隆每个块）。
 * @param {HTMLElement} editor 编辑框
 * @param {string[]} symbols 节点符号
 * @param {{start:number,end:number}|null} region 只打乱字符流中的这段区间（选中文字）；null 表示整篇
 * @returns {{ok:boolean, blocks?:number, reason?:string}}
 */
export function shuffleEditorContent(editor, symbols, region = null) {
  if (!editor) return { ok: false, reason: 'no-editor' };
  const seps = [...new Set((symbols || []).filter(s => typeof s === 'string' && s.length))]
    .sort((a, b) => b.length - a.length); // 长符号优先匹配（如 ... 先于 .）
  if (!seps.length) return { ok: false, reason: 'empty-seps' };

  // 1. 遍历文本节点（<br> 视作 \n，可参与换行节点匹配），建立每个字符前后对应的定位点
  const fullChars = [];
  const charStarts = [];
  const charPoints = [];
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
      if (node.nodeName === 'BR') return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    }
  });
  let n;
  while ((n = walker.nextNode())) {
    if (n.nodeType === 3) {
      const text = n.nodeValue || '';
      for (let i = 0; i < text.length; i++) {
        fullChars.push(text[i]);
        charStarts.push({ node: n, offset: i });
        charPoints.push({ node: n, offset: i + 1 });
      }
    } else if (n.nodeName === 'BR' && n.parentNode) {
      const p = n.parentNode;
      const idx = Array.prototype.indexOf.call(p.childNodes, n);
      fullChars.push('\n');
      charStarts.push({ node: p, offset: idx });
      charPoints.push({ node: p, offset: idx + 1 });
    }
  }
  const full = fullChars.join('');
  if (!full) return { ok: false, reason: 'no-text' };
  const total = fullChars.length;

  // 2. 计算本次要打乱的字符区间（部分选中 vs 整篇）
  let regionStart = region ? Math.max(0, Math.min(total, region.start)) : 0;
  let regionEnd = region ? Math.max(0, Math.min(total, region.end)) : total;
  if (regionEnd <= regionStart) { regionStart = 0; regionEnd = total; }
  const isPartial = !(regionStart === 0 && regionEnd >= total);
  // 字符下标 → DOM 边界点（0 为区间开头/整篇开头；total 为整篇结尾）
  const boundaryPoint = (k) => {
    if (k <= 0) return { node: editor, offset: 0 };
    if (k >= total) return { node: editor, offset: editor.childNodes.length };
    return charPoints[k - 1];
  };
  // 克隆字符区间 [s, e) 的 HTML 片段（保留原有样式/图片）；空区间返回 null
  const cloneCharRange = (s, e) => {
    if (e <= s) return null;
    try {
      const sp = boundaryPoint(s), ep = boundaryPoint(e);
      const r = document.createRange();
      r.setStart(sp.node, sp.offset);
      r.setEnd(ep.node, ep.offset);
      if (r.collapsed) return null;
      let f = r.cloneContents();
      if (!f.childNodes.length) return null;
      // 起止点都落在同一个文本节点里时，cloneContents 不会带上外层样式元素
      // （如 <span style="color:red">甲。乙</span> 里单独克隆「乙」），这里补回祖先外壳
      if (sp.node === ep.node && sp.node !== editor) {
        let parent = sp.node.parentNode;
        while (parent && parent !== editor && parent.nodeType === 1) {
          const wrap = parent.cloneNode(false);
          wrap.appendChild(f);
          f = wrap;
          parent = parent.parentNode;
        }
      }
      return f.childNodes.length ? f : null;
    } catch (err) { return null; }
  };

  // 3. 扫描区间内所有节点符号（记录字符位置）
  const sepSpans = [];
  let i = regionStart;
  while (i < regionEnd) {
    let hit = '';
    for (const s of seps) {
      if (full.startsWith(s, i) && i + s.length <= regionEnd) { hit = s; break; }
    }
    if (hit) {
      sepSpans.push({ start: i, end: i + hit.length });
      i += hit.length;
    } else {
      i++;
    }
  }
  if (sepSpans.length < 1) return { ok: false, reason: 'no-boundary' };

  // 4. 把区间拆成「文字块」和「节点符号」：符号片段固定在原位，只有文字块参与洗牌
  const sepFrags = sepSpans.map(sp => cloneCharRange(sp.start, sp.end));
  const parts = [];
  let cursor = regionStart;
  for (const sp of sepSpans) {
    const frag = cloneCharRange(cursor, sp.start);
    parts.push({ frag, movable: !!frag });
    cursor = sp.end;
  }
  const tailFrag = cloneCharRange(cursor, regionEnd);
  parts.push({ frag: tailFrag, movable: !!tailFrag });
  // 空槽（相邻符号之间 / 末尾符号之后）保持为空，不参与交换，符号不会跟着文字跑
  const movableParts = parts.filter(p => p.movable);
  if (movableParts.length < 2) return { ok: false, reason: 'too-few-blocks' };

  // 5. Fisher-Yates 打乱文字块；保证和原顺序不同
  const original = movableParts.map(p => p.frag);
  const shuffled = original.slice();
  const shuffleOnce = () => {
    for (let k = shuffled.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [shuffled[k], shuffled[j]] = [shuffled[j], shuffled[k]];
    }
  };
  const sameOrder = () => shuffled.every((f, idx) => f === original[idx]);
  shuffleOnce();
  let tries = 0;
  while (sameOrder() && tries < 8) { shuffleOnce(); tries++; }
  if (sameOrder()) { // 两块时仍然有一半概率撞回原序，直接交换
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }

  // 6. 按「打乱后的文字块 + 原位节点符号」重新拼回区间并写回编辑框
  const outFrag = document.createDocumentFragment();
  let mi = 0;
  parts.forEach((p, idx) => {
    if (p.movable) outFrag.appendChild(shuffled[mi++]);
    if (idx < sepFrags.length && sepFrags[idx]) outFrag.appendChild(sepFrags[idx]);
  });
  const insertedNodes = [...outFrag.childNodes];
  const firstNode = insertedNodes[0];
  const lastNode = insertedNodes[insertedNodes.length - 1];
  try {
    const rr = document.createRange();
    const rsp = boundaryPoint(regionStart), rep = boundaryPoint(regionEnd);
    rr.setStart(rsp.node, rsp.offset);
    rr.setEnd(rep.node, rep.offset);
    rr.deleteContents();
    rr.insertNode(outFrag);
  } catch (e) {
    return { ok: false, reason: 'write-failed' };
  }

  try { editor.focus(); } catch (e) { }
  try {
    const sel = window.getSelection();
    if (sel) {
      if (isPartial && firstNode && lastNode) {
        // 保持打乱后的这一段仍处于选中状态，方便继续操作
        const sr = document.createRange();
        sr.setStartBefore(firstNode);
        sr.setEndAfter(lastNode);
        sel.removeAllRanges();
        sel.addRange(sr);
      } else {
        const r = document.createRange();
        r.selectNodeContents(editor);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
  } catch (e) { }
  try { if (typeof window.__wbDeselectImage === 'function') window.__wbDeselectImage(); } catch (e) { }
  try { editor.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { }
  try { if (typeof window.pushHistoryGlobal === 'function') window.pushHistoryGlobal(); } catch (e) { }

  return { ok: true, blocks: movableParts.length };
}

/** 工具栏按钮入口：弹出节点符号面板（记住上次的符号列表与选择） */
export function openShufflePanel(preferredEditor = null) {
  const editor = getTargetEditor(preferredEditor);
  if (!editor) {
    toastError('请先进入卡片编辑页，点一下正文或文字解释后再试');
    return;
  }
  // 打开面板前先把「选中的文字区间」记下来（之后点面板按钮焦点会移走）
  const selectedRegion = getEditorSelectionRange(editor);
  const scopeText = '选中文字';

  document.querySelectorAll('.kg-shuffle-mask').forEach(x => x.remove());

  let currentList = loadList();
  let currentSelected = loadSelected(currentList);

  const msk = el('div', { class: 'confirm-mask kg-shuffle-mask', style: { zIndex: 9999999 } });
  const mBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', width: '100%', padding: '14px', boxSizing: 'border-box' } });
  msk.appendChild(mBox);
  msk.addEventListener('click', (e) => { if (e.target === msk) msk.remove(); });

  // 保存当前符号列表与选中项，返回本次选中的节点符号
  const persistSelection = () => {
    const picked = currentList.filter(s => currentSelected.has(s));
    try {
      localStorage.setItem(LS_LIST, JSON.stringify(currentList));
      localStorage.setItem(LS_SELECTED, JSON.stringify(picked));
    } catch (e) { }
    return picked;
  };

  const renderPanel = () => {
    mBox.innerHTML = '';

    // 顶部操作栏：恢复默认 / 标题 / 取消 / 完成 / 打乱（打乱在完成后面）
    mBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '4px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '恢复默认',
        style: { fontSize: '11px', padding: '0 6px', height: '24px', minHeight: '24px', color: 'var(--text-2)', border: '1px solid rgba(0,0,0,0.1)', flexShrink: '0' },
        onClick: () => {
          currentList = [...SHUFFLE_DEFAULT_SEPS];
          currentSelected = new Set(SHUFFLE_DEFAULT_SELECTED.filter(s => currentList.includes(s)));
          renderPanel();
        }
      }),
      el('h3', { text: '打乱顺序', style: { fontSize: '14px', margin: 0, fontWeight: 'bold', whiteSpace: 'nowrap' } }),
      el('div', { style: { display: 'flex', gap: '5px', flexShrink: '0' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '取消',
          style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px', background: 'var(--bg)' },
          onClick: () => msk.remove()
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '完成',
          style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px' },
          onClick: () => {
            const picked = persistSelection();
            if (!picked.length) { toastError('请至少选择一个符号作为节点'); return; }
            try { localStorage.setItem(LS_LIST, JSON.stringify(currentList)); } catch (e) { }
            msk.remove();
            toastSuccess('打乱符号已保存，选中文字后点「🔀」即可打乱');
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: '打乱',
          style: { padding: '0 8px', height: '24px', minHeight: '24px', fontSize: '12px', background: 'var(--danger)', borderColor: 'var(--danger)' },
          onClick: () => {
            // 只对选中的文字打乱：没有选中内容时提示，不执行
            const region = selectedRegion || getEditorSelectionRange(editor);
            if (!region) {
              msk.remove();
              toastError('还没选中要打乱的内容，请先选中文字再点「🔀」');
              return;
            }
            const picked = persistSelection();
            if (!picked.length) { toastError('请至少选择一个符号作为节点'); return; }
            try { localStorage.setItem(LS_LIST, JSON.stringify(currentList)); } catch (e) { }
            msk.remove();
            const res = shuffleEditorContent(editor, picked, region);
            if (res.ok) {
              toastSuccess(`已按 ${picked.length} 个节点符号打乱 ${res.blocks} 块（${scopeText}）`);
            } else if (res.reason === 'too-few-blocks') {
              toastError(`「${scopeText}」里至少要有两处所选符号才能打乱`);
            } else if (res.reason === 'no-boundary') {
              toastError(`「${scopeText}」里没有找到所选符号作为节点`);
            } else if (res.reason === 'no-text') {
              toastError('当前编辑框没有文字可打乱');
            } else {
              toastError('打乱失败');
            }
          }
        })
      ])
    ]));

    mBox.appendChild(el('div', {
      style: { fontSize: '10.5px', color: 'var(--text-3)', textAlign: 'left', lineHeight: '1.4', marginBottom: '8px' },
      text: `作用范围：仅选中的文字（需先在正文/文字解释里选中要打乱的内容）· 点选作为节点的符号（可多选），点「打乱」按符号切块并随机打乱顺序；符号和选择会记住，下次直接沿用。`
    }));

    // 符号方格：用 grid 自动换行铺满，绝不出现横向滑动条
    const listWrap = el('div', {
      style: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(26px, 1fr))', gap: '4px',
        width: '100%', boxSizing: 'border-box', overflowX: 'hidden', marginBottom: '10px'
      }
    });
    currentList.forEach(sep => {
      const isSel = currentSelected.has(sep);
      const sepTile = el('div', {
        style: {
          height: '26px', padding: '0',
          borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '12px', cursor: 'pointer', boxSizing: 'border-box',
          border: `1px solid ${isSel ? 'var(--danger)' : 'rgba(0,0,0,0.1)'}`,
          background: isSel ? 'rgba(239,71,111,0.1)' : 'var(--bg)',
          color: isSel ? 'var(--danger)' : 'var(--text)',
          position: 'relative', userSelect: 'none'
        },
        title: `${sepTitle(sep)} · 长按拖动排序`,
        'data-sep-sort': '1',
        onClick: () => {
          if (currentSelected.has(sep)) currentSelected.delete(sep);
          else currentSelected.add(sep);
          renderPanel();
        }
      }, [
        isSel ? el('span', {
          text: '✓',
          style: {
            position: 'absolute', top: '-4px', right: '-4px',
            fontSize: '10px', color: '#fff', background: 'var(--danger)',
            borderRadius: '50%', width: '12px', height: '12px',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }
        }) : null,
        el('span', { text: sepDisplay(sep) })
      ]);
      sepTile._sepValue = sep;
      listWrap.appendChild(sepTile);
    });
    mBox.appendChild(listWrap);
    enableDragReorder(listWrap, '[data-sep-sort="1"]', (nodes) => {
      const next = nodes.map(n => n._sepValue).filter(s => typeof s === 'string');
      if (next.length !== currentList.length) return;
      currentList = next;
    });

    // 自定义 + 添加 + 全选 / 全不选 / 删除(n)
    const inputEl = el('input', {
      type: 'text', placeholder: '自定义', maxLength: '3',
      style: { flex: '1', minWidth: '0', padding: '4px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', boxSizing: 'border-box' }
    });
    const addCustom = () => {
      const raw = inputEl.value;
      const trimmed = raw.trim();
      // 允许添加空格：纯空格或面板里的 ␣ 标记统一存成半角空格 ' '
      let val = trimmed ? trimmed : (raw.length ? ' ' : '');
      if (val === '␣') val = ' ';
      if (!val) return;
      if (currentList.includes(val)) { toastError('该符号已存在'); return; }
      currentList.push(val);
      inputEl.value = '';
      renderPanel();
    };
    inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } });

    mBox.appendChild(el('div', { style: { display: 'flex', flexWrap: 'nowrap', gap: '4px', alignItems: 'center', width: '100%' } }, [
      inputEl,
      el('button', { class: 'btn btn-sm btn-primary', text: '添加', style: { height: '26px', minHeight: '26px', padding: '0 8px', flexShrink: '0', fontSize: '12px' }, onClick: addCustom }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { fontSize: '11px', padding: '0 4px', minHeight: '24px', height: '24px', flexShrink: '0' }, onClick: () => { currentList.forEach(s => currentSelected.add(s)); renderPanel(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '全不选', style: { fontSize: '11px', padding: '0 4px', minHeight: '24px', height: '24px', flexShrink: '0' }, onClick: () => { currentSelected.clear(); renderPanel(); } }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: `删除(${currentSelected.size})`,
        style: { fontSize: '11px', padding: '0 4px', minHeight: '24px', height: '24px', flexShrink: '0' },
        onClick: async () => {
          const count = currentSelected.size;
          if (count === 0) return;
          const confirmP = confirmBox({
            title: '删除符号',
            message: `确定删除选中的 ${count} 个节点符号吗？`,
            confirmText: '删除',
            danger: true
          });
          // confirmBox 的遮罩 z-index 低于本面板：刚插入的确认框拉到最上层，否则会被压在下面点不到
          document.querySelectorAll('.confirm-mask:not(.kg-shuffle-mask)').forEach(cm => {
            cm.style.zIndex = '10000000';
          });
          const ok = await confirmP;
          if (!ok) return;
          currentList = currentList.filter(s => !currentSelected.has(s));
          currentSelected.clear();
          renderPanel();
        }
      })
    ]));
  };

  renderPanel();
  document.body.appendChild(msk);
}
