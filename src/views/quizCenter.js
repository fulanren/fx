// src/views/quizCenter.js
// 刷题中心：分类练习 / 出题设置 / 答题 / 答案解析 / 错题本 / 收藏 / 练习历史 / 用户报告 / 题目录入
// 题目来源：现有卡片（正文=题干，解释=解析）+ 手动录入（带选项/答案/解析/考点）

import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import * as quiz from '../utils/quizStore.js';
import { navigate } from '../router.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { createRichField, createPasteBtn, createImageImportBtn, applyRichHtml, openTextareaPasteDialog, saveRichImage, htmlToPlain, sanitizeRichHtml, openQuizImageSourceSheet, hydrateRichEditor } from '../utils/quizRich.js';
import { openRichEditorWindow } from './quizRichEditor.js';
import { openQuizImportModal } from './quizImport.js';
import { enableImageWidgets } from '../utils/imgWidget.js';
import { materialOfQuestion, updateMaterial, ensureMaterial, materialRefCount } from '../utils/quizMaterials.js';
import { openMarkSheet, createMarkOverlay } from './quizMarkTools.js';
import { buildTextToolbar } from './textToolbar.js';
import { getMark } from '../utils/quizMarks.js';
import { getDraft, saveDraft } from '../utils/quizDrafts.js';

// 答题页底部内联草稿区：重绘前 abort 上一次工具栏的事件监听，并移除本次创建的常驻面板
let inlineDraftAbort = null;

quiz.bindStore(store);

// 刷题中心富文本展示 / 字段样式（只注入一次）
(function injectQuizRichStyle() {
  if (document.getElementById('qz-rich-style')) return;
  const s = document.createElement('style');
  s.id = 'qz-rich-style';
  s.textContent = `
.qz-rich{position:relative;word-break:break-word;overflow-wrap:anywhere;}
.qz-rich img{max-width:100%;height:auto;}
.qz-rich-field{position:relative;word-break:break-word;overflow-wrap:anywhere;}
.qz-rich-field img{max-width:100%;height:auto;border-radius:6px;}
.qz-rich-field:empty:before{content:attr(data-placeholder);color:var(--text-3);pointer-events:none;}
.qz-rich-field:focus{border-color:var(--primary,#4A90E2)!important;box-shadow:0 0 0 2px rgba(74,144,226,.12);}
`;
  document.head.appendChild(s);
})();

// 用富文本 HTML（没有则回退纯文本）渲染展示节点
function richNode(tag, html, fallback, style) {
  const node = el(tag, { style });
  return applyRichHtml(node, html, fallback);
}
// 题目摘要 / 列表用纯文本（纯图片题给占位，避免空白行）
function stemText(q) {
  return (q && (q.stem || (q.stemHtml && /<img/i.test(q.stemHtml) ? '（图片）' : ''))) || '';
}
// 自定义题型的专属内容框（材料/背景等）：有内容才返回 { label, text, html }
function extraContentOf(q) {
  const m = materialOfQuestion(q);
  if (!m) return null;
  const label = (quiz.isCustomType(q.type) && quiz.getCustomTypeExtraLabel(q.type)) || m.label || '材料';
  return { label, text: m.text, html: m.html, id: m.id, shared: m.shared };
}

const BLUE = '#4A90E2';
const GREEN = '#2E9E5B';
const RED = '#EF476F';
const ORANGE = '#F5A623';

const pageTitle = () => document.getElementById('page-title');
const backBtn = () => document.getElementById('btn-back');

// 选项字母键：A..Z, AA, AB, ...（单题录入与批量录入共用）
function optionKeyAt(i) {
  let n = i + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
// 年份/地区展示：'2022 深圳' / '2021'
function yearRegionText(q) {
  if (!q) return '';
  return `${q.year || ''}${q.region ? ' ' + q.region : ''}`.trim();
}

// ============================================================
// 导出工具（Markdown 题本 / CSV 历史）
// ============================================================

function downloadTextFile(filename, text, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob(['\uFEFF' + text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
}

function quizFileStamp() {
  const d = new Date(); const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function fmtDateTimeSec(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ---------- 列表排序工具（收藏/错题等题目列表） ----------
function questionSize(q) {
  return [q.stem || '', ...((q.options || []).map(o => o.text || '')), q.answer || '', q.analysis || ''].join('').length;
}
function questionMetric(q, key, mastery) {
  if (key === 'name') return String(q.stem || '');
  if (key === 'size') return questionSize(q);
  if (key === 'count') {
    const mm = (mastery && mastery[q.id]) || {};
    return (mm.correctCount || 0) + (mm.wrongCount || 0);
  }
  if (key === 'fav') {
    const t = new Date(quiz.getFavoriteAt(q.id) || 0).getTime();
    return isNaN(t) ? 0 : t;
  }
  const t = new Date(q.createdAt || q.date || 0).getTime();
  return isNaN(t) ? 0 : t;
}
function questionSortModeInfo(mode) {
  const key = String(mode || 'default').replace(/_(asc|desc)$/, '');
  const dir = String(mode || '').endsWith('_desc') ? -1 : 1;
  return { key, dir };
}
function sortQuestionsByMode(list, mode, mastery) {
  if (!mode || mode === 'default') return list.slice();
  const { key, dir } = questionSortModeInfo(mode);
  return list.slice().sort((a, b) => {
    if (key === 'name') {
      const d = String(a.stem || '').localeCompare(String(b.stem || ''), 'zh');
      if (d) return dir * d;
    } else {
      const d = questionMetric(a, key, mastery) - questionMetric(b, key, mastery);
      if (d) return dir * d;
    }
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}
// 统一排序范围选项（手动分类树 / 卡片文件夹树）：value 规范为 root / m:<分类id> / c:<文件夹id>
function buildSortScopeOptions({ includeCard = true, rootLabel = '🌳 最外层（顶层分类 / 文件夹）' } = {}) {
  const out = [{ value: 'root', label: rootLabel }];
  const folders = quiz.getFolders() || [];
  const folderIds = new Set(folders.map(f => f.id));
  const byParentF = new Map();
  folders.forEach(f => {
    const p = f.parentId && folderIds.has(f.parentId) && f.parentId !== f.id ? f.parentId : null;
    if (!byParentF.has(p)) byParentF.set(p, []);
    byParentF.get(p).push(f);
  });
  const seenF = new Set();
  const walkF = (pid, depth, path) => {
    (byParentF.get(pid) || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh')).forEach(f => {
      if (seenF.has(f.id)) return;
      seenF.add(f.id);
      const full = path.concat(f.name || '未命名');
      out.push({ value: 'm:' + f.id, label: `${'　'.repeat(depth)}${depth ? '└ ' : '📁 '}${full.join(' / ')}` });
      walkF(f.id, depth + 1, full);
    });
  };
  walkF(null, 0, []);
  if (includeCard) {
    const tasks = (store.getTasks ? store.getTasks() : []) || [];
    const taskById = new Map(tasks.map(t => [t.id, t]));
    const byParentT = new Map();
    tasks.forEach(t => {
      const p = t.parentId && taskById.has(t.parentId) && t.parentId !== t.id ? t.parentId : null;
      if (!byParentT.has(p)) byParentT.set(p, []);
      byParentT.get(p).push(t);
    });
    const seenT = new Set();
    const walkT = (pid, depth, path) => {
      (byParentT.get(pid) || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name || '').localeCompare(String(b.name || ''), 'zh')).forEach(t => {
        if (seenT.has(t.id)) return;
        seenT.add(t.id);
        const full = path.concat(t.name || '未命名文件夹');
        out.push({ value: 'c:' + t.id, label: `${'　'.repeat(depth)}${depth ? '└ ' : '🗂 '}${full.join(' / ')}` });
        walkT(t.id, depth + 1, full);
      });
    };
    walkT(null, 0, []);
  }
  return out;
}
// 节点排序指标（与「分类练习排序」一致）
function treeNodeSortMetric(node, key) {
  if (key === 'name') return String(node.name || '');
  const qs = node.qs || [];
  if (!qs.length) return 0;
  if (key === 'size') return qs.reduce((s, q) => s + questionSize(q), 0);
  if (key === 'count') return qs.length;
  return Math.max(...qs.map(q => questionMetric(q, key, null)));
}
// 只排一组同级节点（按大小/数量/创建时间/名称）
function sortTreeNodeList(nodes, mode) {
  if (!mode || mode === 'default' || !nodes || nodes.length < 2) return;
  const { key, dir } = questionSortModeInfo(mode);
  nodes.sort((a, b) => {
    let d;
    if (key === 'name') d = String(a.name || '').localeCompare(String(b.name || ''), 'zh');
    else d = treeNodeSortMetric(a, key) - treeNodeSortMetric(b, key);
    if (d) return dir * d;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh') || String(a.key || '').localeCompare(String(b.key || ''));
  });
}
// 树形列表排序：只排所选范围（root 顶层 / 某个分类或文件夹）的直属下一层，更深层保持原顺序
function sortTreeByScope(roots, mode, scopeKey, mastery) {
  if (!mode || mode === 'default') return;
  const scope = scopeKey || 'root';
  if (scope === 'root') { sortTreeNodeList(roots, mode); return; }
  const stack = roots.slice();
  while (stack.length) {
    const n = stack.pop();
    if (n.key === scope) {
      sortTreeNodeList(n.children || [], mode);
      if (n.own && n.own.length) n.own = sortQuestionsByMode(n.own, mode, mastery);
      return;
    }
    if (n.children && n.children.length) stack.push(...n.children);
  }
}
// 分类练习排序：只排「所选范围的最外层同级」，不递归往下排
// scopeKey='root' 排顶层分类；scopeKey=分类/文件夹 key 时只排它的直属下一层
function sortHomeCategoryNodes(nodes, mode, scopeKey = 'root') {
  if (!mode || mode === 'default') return;
  const { key, dir } = questionSortModeInfo(mode);
  const metric = (node) => {
    if (key === 'name') return String(node.name || '');
    const qs = node.qs || [];
    if (!qs.length) return 0;
    if (key === 'size') return qs.reduce((s, q) => s + questionSize(q), 0);
    if (key === 'count') return qs.length;
    return Math.max(...qs.map(q => questionMetric(q, key, null)));
  };
  let target = null;
  if (!scopeKey || scopeKey === 'root') target = nodes;
  else {
    const stack = nodes.slice();
    while (stack.length) {
      const n = stack.pop();
      if (n.key === scopeKey) { target = n.children || []; break; }
      if (n.children && n.children.length) stack.push(...n.children);
    }
  }
  if (!target || target.length < 2) return;
  target.sort((a, b) => {
    const av = metric(a), bv = metric(b);
    const d = key === 'name' ? String(av).localeCompare(String(bv), 'zh') : (av - bv);
    if (d) return dir * d;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh') || String(a.key || '').localeCompare(String(b.key || ''));
  });
}

// 分类练习排序范围选项：顶层 + 手动分类树 / 卡片文件夹树（带层级路径）
function buildHomeSortScopeOptions() {
  const out = [{ value: 'root', label: '🌳 最外层（顶层分类）' }];
  const folders = quiz.getFolders() || [];
  const folderIds = new Set(folders.map(f => f.id));
  const byParentF = new Map();
  folders.forEach(f => {
    const p = f.parentId && folderIds.has(f.parentId) && f.parentId !== f.id ? f.parentId : null;
    if (!byParentF.has(p)) byParentF.set(p, []);
    byParentF.get(p).push(f);
  });
  const seenF = new Set();
  const walkF = (pid, depth, path) => {
    (byParentF.get(pid) || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh')).forEach(f => {
      if (seenF.has(f.id)) return;
      seenF.add(f.id);
      const nm = f.name || '未命名';
      const full = path.concat(nm);
      out.push({ value: f.id, label: `${'　'.repeat(depth)}${depth ? '└ ' : '📁 '}${full.join(' / ')}` });
      walkF(f.id, depth + 1, full);
    });
  };
  walkF(null, 0, []);

  const tasks = (store.getTasks ? store.getTasks() : []) || [];
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const byParentT = new Map();
  tasks.forEach(t => {
    const p = t.parentId && taskById.has(t.parentId) && t.parentId !== t.id ? t.parentId : null;
    if (!byParentT.has(p)) byParentT.set(p, []);
    byParentT.get(p).push(t);
  });
  const seenT = new Set();
  const walkT = (pid, depth, path) => {
    (byParentT.get(pid) || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name || '').localeCompare(String(b.name || ''), 'zh')).forEach(t => {
      if (seenT.has(t.id)) return;
      seenT.add(t.id);
      const nm = t.name || '未命名文件夹';
      const full = path.concat(nm);
      out.push({ value: 'card:' + t.id, label: `${'　'.repeat(depth)}${depth ? '└ ' : '🗂 '}${full.join(' / ')}` });
      walkT(t.id, depth + 1, full);
    });
  };
  walkT(null, 0, []);
  return out;
}

// 弹窗选项卡片（圆角卡片 + 圆形勾选，不带 .btn 类的固定高度，避免文字重叠）
function dialogOptionCard({ on = false, icon = '', text = '', desc = '', onClick }) {
  return el('button', {
    type: 'button',
    style: {
      display: 'flex', alignItems: 'flex-start', gap: '9px', width: '100%', boxSizing: 'border-box',
      padding: '9px 11px', border: `1px solid ${on ? BLUE : 'rgba(0,0,0,0.08)'}`,
      borderRadius: '10px', background: on ? 'rgba(74,144,226,.08)' : 'var(--card)',
      cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', flexShrink: '0',
      lineHeight: '1.45', boxShadow: 'none', outline: 'none',
    },
    onMouseEnter: (e) => { if (!on) e.currentTarget.style.borderColor = 'rgba(74,144,226,.45)'; },
    onMouseLeave: (e) => { if (!on) e.currentTarget.style.borderColor = 'rgba(0,0,0,0.08)'; },
    onClick,
  }, [
    el('span', {
      text: on ? '✓' : '',
      style: {
        width: '18px', height: '18px', flex: '0 0 18px', marginTop: '1px', borderRadius: '50%', boxSizing: 'border-box',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: '700',
        color: '#fff', border: `1.5px solid ${on ? BLUE : 'rgba(0,0,0,0.2)'}`, background: on ? BLUE : 'transparent',
      },
    }),
    el('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1', minWidth: 0 } }, [
      el('span', { text: (icon ? icon + ' ' : '') + text, style: { fontSize: '13px', fontWeight: '600', color: on ? BLUE : 'var(--text-1)' } }),
      desc ? el('span', { text: desc, style: { fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.45' } }) : null,
    ]),
  ]);
}

// 统一排序弹窗（分类练习 / 错题收藏 / 题目管理 / 练习历史共用）：同样的「排序方式」样式与列表；
// 有层级的列表带「排序范围」下拉（只排所选范围的直属同级，更深层保持原顺序）
function openSortChoiceDialog({ title, current, options, onPick, scope = null, hint = '' }) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
  const box = el('div', { class: 'confirm-box', style: { maxWidth: '360px', width: '92%', padding: '16px', display: 'flex', flexDirection: 'column', maxHeight: '86vh', overflow: 'hidden' } });
  const close = () => mask.remove();
  box.appendChild(el('h3', { text: title, style: { margin: '0 0 10px', fontSize: '15px', textAlign: 'center', color: 'var(--text-1)' } }));

  if (scope) {
    const opts = scope.options || [];
    if (!opts.some(o => o.value === (scope.value || 'root'))) scope.onChange('root');
    box.appendChild(el('div', { text: '排序范围', style: { fontSize: '11px', fontWeight: '600', color: 'var(--text-2)', marginBottom: '4px' } }));
    const sel = el('select', {
      style: {
        width: '100%', padding: '7px 9px', marginBottom: '4px', boxSizing: 'border-box', flexShrink: '0',
        borderRadius: '9px', border: '1px solid rgba(0,0,0,0.12)', background: 'var(--card)',
        color: 'var(--text-1)', fontSize: '12.5px', fontFamily: 'inherit', outline: 'none',
      },
      onChange: (e) => { scope.onChange(e.target.value || 'root'); },
    }, opts.map(o => el('option', { value: o.value, text: o.label })));
    sel.value = scope.value || 'root';
    box.appendChild(sel);
    box.appendChild(el('div', {
      text: scope.hint || '只排所选范围里的同级，更深层保持原顺序',
      style: { fontSize: '10.5px', color: 'var(--text-3)', marginBottom: '10px', lineHeight: '1.5', flexShrink: '0' },
    }));
  }
  if (hint) box.appendChild(el('div', { text: hint, style: { fontSize: '10.5px', color: 'var(--text-3)', textAlign: 'center', marginBottom: '8px', lineHeight: '1.5', flexShrink: '0' } }));

  box.appendChild(el('div', { text: '排序方式', style: { fontSize: '11px', fontWeight: '600', color: 'var(--text-2)', marginBottom: '4px' } }));
  const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', overflowY: 'auto', flex: '1', minHeight: 0, paddingRight: '2px' } });
  options.forEach(opt => {
    wrap.appendChild(dialogOptionCard({
      on: current === opt.id, icon: opt.icon || '', text: opt.text, desc: opt.desc,
      onClick: () => { onPick(opt.id); close(); },
    }));
  });
  box.appendChild(wrap);
  box.appendChild(el('button', {
    class: 'btn btn-sm btn-ghost', text: '取消',
    style: { width: '100%', marginTop: '10px', height: '34px', minHeight: '34px', fontSize: '13px', padding: '0', flexShrink: '0' },
    onClick: close,
  }));
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) close(); };
  document.body.appendChild(mask);
}

function openHomeCategorySortDialog(onDone) {
  const scopeOpts = buildHomeSortScopeOptions();
  if (!scopeOpts.some(o => o.value === (homeCatSortScope || 'root'))) homeCatSortScope = 'root';
  openSortChoiceDialog({
    title: '⇅ 分类练习排序',
    current: homeCatSort,
    scope: { options: scopeOpts, value: homeCatSortScope, onChange: (v) => { homeCatSortScope = v; onDone && onDone(); } },
    options: [
      { id: 'default', icon: '📋', text: '默认顺序', desc: '按分类名称 / 卡片文件夹顺序' },
      { id: 'name_asc', icon: '🔤', text: '名称 (A → Z)', desc: '按分类名称升序（拼音）' },
      { id: 'name_desc', icon: '🔤', text: '名称 (Z → A)', desc: '按分类名称降序（拼音）' },
      { id: 'size_desc', icon: '📦', text: '大小 (大 → 小)', desc: '分类内题目总字数多在前' },
      { id: 'size_asc', icon: '📦', text: '大小 (小 → 大)', desc: '分类内题目总字数少在前' },
      { id: 'count_desc', icon: '🔢', text: '数量 (多 → 少)', desc: '题目数量多的分类在前' },
      { id: 'count_asc', icon: '🔢', text: '数量 (少 → 多)', desc: '题目数量少的分类在前' },
      { id: 'created_desc', icon: '⏱️', text: '创建时间 (新 → 旧)', desc: '较新的分类在前' },
      { id: 'created_asc', icon: '⏱️', text: '创建时间 (旧 → 新)', desc: '较早的分类在前' },
    ],
    onPick: (id) => { homeCatSort = id; onDone && onDone(); },
  });
}

function openQuestionListSortDialog(refresh, isFavList = false) {
  const scopeOpts = buildSortScopeOptions();
  if (!scopeOpts.some(o => o.value === (qlistSortScope || 'root'))) qlistSortScope = 'root';
  openSortChoiceDialog({
    title: '⇅ 列表排序',
    current: qlistSort,
    scope: { options: scopeOpts, value: qlistSortScope, onChange: (v) => { qlistSortScope = v; refresh(); } },
    options: [
      { id: 'default', icon: '📋', text: '默认顺序', desc: '保持原始排列' },
      { id: 'name_asc', icon: '🔤', text: '名称 (A → Z)', desc: '按题干名称升序（拼音）' },
      { id: 'name_desc', icon: '🔤', text: '名称 (Z → A)', desc: '按题干名称降序（拼音）' },
      { id: 'size_desc', icon: '📦', text: '大小 (大 → 小)', desc: '题干+选项+答案+解析字数多在前' },
      { id: 'size_asc', icon: '📦', text: '大小 (小 → 大)', desc: '字数少在前' },
      { id: 'count_desc', icon: '🔢', text: '数量 (多 → 少)', desc: '已作答次数多在前' },
      { id: 'count_asc', icon: '🔢', text: '数量 (少 → 多)', desc: '已作答次数少在前' },
      { id: 'created_desc', icon: '⏱️', text: '创建时间 (新 → 旧)', desc: '新录入的排前面' },
      { id: 'created_asc', icon: '⏱️', text: '创建时间 (旧 → 新)', desc: '早录入的排前面' },
      ...(isFavList ? [
        { id: 'fav_desc', icon: '⭐', text: '收藏时间 (新 → 旧)', desc: '最近收藏的排前面' },
        { id: 'fav_asc', icon: '⭐', text: '收藏时间 (旧 → 新)', desc: '更早收藏的排前面' },
      ] : []),
    ],
    onPick: (id) => { qlistSort = id; refresh(); },
  });
}

function openManageSortDialog(refresh) {
  const scopeOpts = buildSortScopeOptions({ includeCard: false, rootLabel: '🌳 最外层（顶层分类）' });
  if (!scopeOpts.some(o => o.value === (manageSortScope || 'root'))) manageSortScope = 'root';
  openSortChoiceDialog({
    title: '⇅ 题目管理排序',
    current: manageSort,
    scope: { options: scopeOpts, value: manageSortScope, onChange: (v) => { manageSortScope = v; refresh(); } },
    hint: '所选范围的直属下级（子分类与直属题目）按排序方式排列，更深层保持原顺序',
    options: [
      { id: 'default', icon: '📋', text: '默认顺序', desc: '按分类名称排列，题目按录入顺序' },
      { id: 'name_asc', icon: '🔤', text: '名称 (A → Z)', desc: '按分类名称 / 题干升序（拼音）' },
      { id: 'name_desc', icon: '🔤', text: '名称 (Z → A)', desc: '按分类名称 / 题干降序（拼音）' },
      { id: 'size_desc', icon: '📦', text: '大小 (大 → 小)', desc: '题目/分类内总字数多在前' },
      { id: 'size_asc', icon: '📦', text: '大小 (小 → 大)', desc: '字数少在前' },
      { id: 'count_desc', icon: '🔢', text: '数量 (多 → 少)', desc: '题目/分类内题目数多在前' },
      { id: 'count_asc', icon: '🔢', text: '数量 (少 → 多)', desc: '题目数少在前' },
      { id: 'created_desc', icon: '⏱️', text: '创建时间 (新 → 旧)', desc: '较新录入的题目 / 较新创建的分类在前' },
      { id: 'created_asc', icon: '⏱️', text: '创建时间 (旧 → 新)', desc: '较早的在前' },
    ],
    onPick: (id) => { manageSort = id; refresh(); },
  });
}

function openHistorySortDialog(refresh) {
  openSortChoiceDialog({
    title: '⇅ 练习历史排序',
    current: historySort,
    options: [
      { id: 'default', icon: '📋', text: '默认顺序', desc: '最近完成的排前面' },
      { id: 'size_desc', icon: '⏱️', text: '大小·用时 (长 → 短)', desc: '练习用时长的在前' },
      { id: 'size_asc', icon: '⏱️', text: '大小·用时 (短 → 长)', desc: '练习用时短的在前' },
      { id: 'count_desc', icon: '🔢', text: '数量 (多 → 少)', desc: '题数多的在前' },
      { id: 'count_asc', icon: '🔢', text: '数量 (少 → 多)', desc: '题数少的在前' },
      { id: 'created_desc', icon: '⏱️', text: '创建时间 (新 → 旧)', desc: '最近完成的在前' },
      { id: 'created_asc', icon: '⏱️', text: '创建时间 (旧 → 新)', desc: '较早完成的在前' },
    ],
    onPick: (id) => { historySort = id; refresh(); },
  });
}

// 错题移除方式设置弹窗：答对自动移出 / 答对后保留需手动移出
function openWrongRemoveSettingDialog(refresh) {
  const cur = quiz.getSettings().wrongAutoRemove !== false;
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' } });
  const box = el('div', { class: 'confirm-box', style: { maxWidth: '340px', width: '92%', padding: '18px 16px 14px' } });
  const close = () => mask.remove();
  box.appendChild(el('h3', { text: '⚙️ 错题移除方式', style: { margin: '0 0 4px', fontSize: '15px', textAlign: 'center', color: 'var(--text-1)' } }));
  box.appendChild(el('div', { text: '订正答对时，如何处理「我的错题」里的题目', style: { fontSize: '11px', color: 'var(--text-3)', textAlign: 'center', marginBottom: '12px', lineHeight: '1.5' } }));
  const pick = (auto) => {
    quiz.saveSettings({ wrongAutoRemove: auto });
    close();
    toastSuccess(auto ? '已设置：答对后自动移出错题本' : '已设置：答对后仍保留，需手动移出');
    refresh();
  };
  const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
  [{ v: true, icon: '✅', t: '答对后自动移出', d: '订正答对后，自动从「我的错题」移除（默认）' },
   { v: false, icon: '📌', t: '答对后仍保留', d: '答对后仍留在错题本，需在错题行点「移出」手动移除' }].forEach(o => {
    wrap.appendChild(dialogOptionCard({
      on: cur === o.v, icon: o.icon, text: o.t, desc: o.d,
      onClick: () => pick(o.v),
    }));
  });
  box.appendChild(wrap);
  box.appendChild(el('div', { text: '也可在「设置」页的「刷题中心」分区修改', style: { fontSize: '10.5px', color: 'var(--text-3)', textAlign: 'center', marginTop: '10px', lineHeight: '1.5' } }));
  box.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { width: '100%', marginTop: '10px', height: '34px', minHeight: '34px', fontSize: '13px' }, onClick: close }));
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) close(); };
  document.body.appendChild(mask);
}

// 题目所属分类的完整路径（手动题走分类树，卡片题走卡片文件夹树）
function folderPathOfQuestion(q, folderById, taskById) {
  if (!q.folderId) return [];
  const parts = [];
  let cur = q.source === 'card' ? taskById.get(q.folderId) : folderById.get(q.folderId);
  let guard = 0;
  while (cur && guard++ < 100) {
    parts.unshift(cur.name || '未命名');
    const pid = cur.parentId;
    cur = pid ? (q.source === 'card' ? taskById.get(pid) : folderById.get(pid)) : null;
  }
  return parts.length ? parts : [q.folderName || '未分类'];
}

// 导出分组：按分类完整路径归组，key 与导出树节点 key 一致（m:手动分类 / c:卡片文件夹 / __none__ 未分类）
function groupQuestionsForExport(questions) {
  const folderById = new Map(quiz.getFolders().map(f => [f.id, f]));
  const taskById = new Map((store.getTasks ? store.getTasks() : []).map(t => [t.id, t]));
  const groups = new Map();
  questions.forEach(q => {
    const isCard = q.source === 'card';
    const path = folderPathOfQuestion(q, folderById, taskById);
    const label = path.length ? path.join(' / ') : '未分类';
    const key = (isCard ? 'c:' : 'm:') + (q.folderId || '__none__');
    if (!groups.has(key)) groups.set(key, { key, label, qs: [] });
    groups.get(key).qs.push(q);
  });
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh') || String(a.key).localeCompare(String(b.key)));
}

// 本机标注 / 草稿的纯文本（导出用，笔迹以条数说明）
function exportMarkText(q) {
  const out = [];
  const mk = getMark(q.id);
  const dft = getDraft(q.id);
  if (mk && mk.html) {
    const t = htmlToPlain(mk.html).trim();
    if (t) out.push(`标注：${t}`);
    if (Array.isArray(mk.strokes) && mk.strokes.length) out.push(`（含 ${mk.strokes.length} 条画笔笔迹）`);
  }
  if (dft && dft.html) {
    const t = htmlToPlain(dft.html).trim();
    if (t) out.push(`草稿：${t}`);
    if (Array.isArray(dft.strokes) && dft.strokes.length) out.push(`（草稿含 ${dft.strokes.length} 条笔迹）`);
  }
  return out.join('　');
}

// Markdown 答案条目（可带所属文件夹路径）
function mdAnswerItem(q, num, folderLabel) {
  let s = `**${num}.** `;
  if (folderLabel) s += `📁 ${folderLabel}　`;
  s += `**答案：** ${q.answer || '见解析'}\n\n`;
  if (q.analysis && q.analysis !== q.answer) s += `- **解析：** ${q.analysis}\n\n`;
  if (Array.isArray(q.points) && q.points.length) s += `- **考点：** ${q.points.join('、')}\n\n`;
  if (q.sourceName) s += `- **来源：** ${q.sourceName}\n\n`;
  return s;
}

// 文件夹区域导出计划：勾选的文件夹作为一个「区域」。区域默认收拢它和全部子文件夹的题目（先本文件夹直属题，再逐层子文件夹）；
// 若某个子文件夹也被单独勾选，则该子文件夹从上级区域中划出、单独成为一个区域；未勾选文件夹的直属题单独成组、答案进文末
function planFolderExportBlocks(questions, answerFolders) {
  const tree = buildExportTree(questions);
  const allowed = new Set(questions.map(q => q.id));
  const blocks = [];
  const isPicked = key => !!(answerFolders && answerFolders.has(key));
  const ownItems = (node, path) => (node.own || []).filter(q => allowed.has(q.id)).map(q => ({ q, path }));
  // 区域覆盖的题目：自身直属题 + 未被单独勾选的子孙文件夹（遇到单独勾选的子孙即截断，交给它自己的区域）
  const collectIncluded = (node, path) => {
    const out = ownItems(node, path);
    (node.children || []).forEach(k => {
      if (isPicked(k.key)) return;
      out.push(...collectIncluded(k, path + ' / ' + k.name));
    });
    return out;
  };
  // 区域内被单独勾选的子孙文件夹各自成区域（树顺序）
  const emitPickedDescendants = (node, path) => {
    (node.children || []).forEach(k => {
      const kp = path + ' / ' + k.name;
      if (isPicked(k.key)) {
        const items = collectIncluded(k, kp);
        if (items.length) blocks.push({ region: true, key: k.key, label: kp, items });
      }
      emitPickedDescendants(k, kp);
    });
  };
  const walk = (node, parentPath) => {
    const path = parentPath ? parentPath + ' / ' + node.name : node.name;
    if (isPicked(node.key)) {
      const items = collectIncluded(node, path);
      if (items.length) blocks.push({ region: true, key: node.key, label: path, items });
      emitPickedDescendants(node, path);
      return;
    }
    const own = ownItems(node, path);
    if (own.length) blocks.push({ region: false, key: node.key, label: path, items: own });
    (node.children || []).forEach(k => walk(k, path));
  };
  tree.forEach(src => (src.children || []).forEach(k => walk(k, '')));
  return blocks;
}

// 单题 Markdown 题块（不含答案）
function mdQuestionBlock(q, num, mastery, fav, extraMeta = [], includeMarks = false) {
  const meta = [quiz.typeText(q.type)];
  if (q.difficulty != null) meta.push(`难度 ${quiz.clampDifficulty(q.difficulty)}/10`);
  if (q.year && q.source !== 'card') meta.push(`${yearRegionText(q)} 年`);
  if (fav.has(q.id)) meta.push('⭐ 已收藏');
  const mm = mastery[q.id];
  if (mm && (mm.correctCount || mm.wrongCount)) meta.push(`对 ${mm.correctCount || 0} · 错 ${mm.wrongCount || 0}`);
  extraMeta.forEach(m => meta.push(m));
  const stem = String(q.stem || '（无题干）').trim().replace(/\s*\n+\s*/g, ' ');
  let md = `### ${num}. ${stem}\n\n`;
  md += `*${meta.join(' · ')}*\n\n`;
  if (Array.isArray(q.options) && q.options.length) {
    q.options.forEach(opt => { md += `- **${opt.key}.** ${opt.text}\n`; });
    md += '\n';
  }
  if (includeMarks) {
    const mt = exportMarkText(q);
    if (mt) md += `> ✏️ ${mt}\n\n`;
  }
  return md;
}

// answerPlace：question=每题后面；folder=所选文件夹作为区域（先列区域内全部题目，再列该区域答案与解析；未选的集中到最后）；end=全部题目之后
function buildQuestionsMarkdown(questions, { title, note = '', answerPlace = 'question', answerFolders = null, includeMarks = false } = {}) {
  const mastery = quiz.getAllMastery();
  const fav = new Set(quiz.getFavorites());
  let md = `# ${title}\n\n`;
  md += `> 导出时间：${new Date().toLocaleString('zh-CN')}　共 ${questions.length} 道`;
  if (note) md += `　${note}`;
  md += '\n\n';
  const inlineAns = answerPlace === 'question';
  if (answerPlace === 'folder') {
    const blocks = planFolderExportBlocks(questions, answerFolders);
    const numOf = new Map();
    let n = 0;
    blocks.forEach(b => b.items.forEach(it => { n++; numOf.set(it.q.id, n); }));
    const deferred = [];
    blocks.forEach(b => {
      if (b.region) {
        const subText = b.items.some(it => it.path !== b.label) ? `含子文件夹共 ${b.items.length} 道` : `共 ${b.items.length} 道`;
        md += `## 📁 ${b.label}（文件夹区域 · ${subText}）\n\n`;
        b.items.forEach(it => {
          md += mdQuestionBlock(it.q, numOf.get(it.q.id), mastery, fav, it.path !== b.label ? [`📁 ${it.path}`] : [], includeMarks);
          md += '---\n\n';
        });
        md += `### ✅ 答案与解析（📁 ${b.label}）\n\n`;
        b.items.forEach(it => { md += mdAnswerItem(it.q, numOf.get(it.q.id), ''); });
        md += '---\n\n';
      } else {
        md += `## 📁 ${b.label}\n\n`;
        b.items.forEach(it => {
          md += mdQuestionBlock(it.q, numOf.get(it.q.id), mastery, fav, [], includeMarks);
          md += '---\n\n';
          deferred.push({ q: it.q, label: b.label });
        });
      }
    });
    if (deferred.length) {
      md += `### ✅ 答案与解析（其余题目）\n\n`;
      deferred.forEach(({ q, label }) => { md += mdAnswerItem(q, numOf.get(q.id), label); });
    }
    return md;
  }
  const sorted = groupQuestionsForExport(questions);
  const numOf = new Map();
  let n = 0;
  sorted.forEach(g => g.qs.forEach(q => { n++; numOf.set(q.id, n); }));
  const deferred = [];
  sorted.forEach(g => {
    md += `## 📁 ${g.label}\n\n`;
    g.qs.forEach(q => {
      md += mdQuestionBlock(q, numOf.get(q.id), mastery, fav, [], includeMarks);
      if (inlineAns) {
        md += `**答案：** ${q.answer || '见解析'}\n\n`;
        if (q.analysis && q.analysis !== q.answer) md += `**解析：** ${q.analysis}\n\n`;
        if (Array.isArray(q.points) && q.points.length) md += `**考点：** ${q.points.join('、')}\n\n`;
        if (q.sourceName) md += `**来源：** ${q.sourceName}\n\n`;
      }
      md += '---\n\n';
    });
    if (!inlineAns) {
      g.qs.forEach(q => deferred.push({ q, label: g.label }));
    }
  });
  if (deferred.length) {
    md += `### ✅ 答案与解析（${answerPlace === 'folder' ? '其余题目' : '全部题目'}）\n\n`;
    deferred.forEach(({ q, label }) => { md += mdAnswerItem(q, numOf.get(q.id), label); });
  }
  return md;
}

function exportQuestionSet(questions, filenameBase, title, note, emptyTip) {
  if (!questions || !questions.length) { toastError(emptyTip || '没有可导出的题目'); return; }
  downloadTextFile(`${filenameBase}_${quizFileStamp()}.md`, buildQuestionsMarkdown(questions, { title, note }));
  toastSuccess(`已导出 ${questions.length} 道题（Markdown）`);
}

function exportHistoryCsv(sessions) {
  if (!sessions || !sessions.length) { toastError('还没有练习记录'); return; }
  const rows = [['序号', '完成时间', '模式', '题数', '答对', '答错', '正确率', '用时(分钟)']];
  sessions.forEach((s, i) => {
    const acc = s.total ? Math.round(s.correct / s.total * 100) : 0;
    const dur = s.durationMs ? Math.round(s.durationMs / 60000) : 0;
    rows.push([i + 1, fmtTime(s.finishedAt || s.startedAt), s.mode === 'recite' ? '背题练习' : '做题练习', s.total || 0, s.correct || 0, (s.total || 0) - (s.correct || 0), acc + '%', dur]);
  });
  const csv = rows.map(r => r.map(v => {
    const t = String(v == null ? '' : v);
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }).join(',')).join('\r\n');
  downloadTextFile(`刷题中心_练习历史_${quizFileStamp()}.csv`, csv, 'text/csv;charset=utf-8');
  toastSuccess(`已导出 ${sessions.length} 条练习记录（CSV）`);
}

let exportDirHandle = null; // 用户选择的导出文件夹（本次会话内记住；null 表示走默认/另存对话框）

// 保存导出文件：优先写入已选文件夹 → 另存为对话框选路径 → 浏览器默认下载
async function saveExportBlob(blob, fileName, mimeDesc, ext) {
  if (exportDirHandle) {
    try {
      if (exportDirHandle.requestPermission) {
        const perm = await exportDirHandle.requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') throw new Error('未授予文件夹写入权限');
      }
      const fh = await exportDirHandle.getFileHandle(fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(blob); await w.close();
      return 'dir';
    } catch (e) {
      console.warn('[quiz export] 写入所选文件夹失败，改用另存为/下载', e);
    }
  }
  if (window.showSaveFilePicker) {
    try {
      const baseType = (blob.type || 'application/octet-stream').split(';')[0];
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: mimeDesc, accept: { [baseType]: ['.' + ext] } }],
      });
      const w = await handle.createWritable();
      await w.write(blob); await w.close();
      return 'file';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'canceled';
      console.warn('[quiz export] 另存为失败，回退下载', e);
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'download';
}

// 导出选择树：手动题按分类树、卡片题按卡片文件夹树（只含本次可导出的题目）；父节点 qs 汇总全部子孙题目
function buildExportTree(questions) {
  quiz.ensureFoldersFromQuestions();
  const folders = quiz.getFolders();
  const folderById = new Map(folders.map(f => [f.id, f]));
  const tasks = store.getTasks();
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const sources = [];

  const manualQs = questions.filter(q => q.source !== 'card');
  if (manualQs.length) {
    const byParent = new Map();
    folders.forEach(f => {
      const p = f.parentId && folderById.has(f.parentId) && f.parentId !== f.id ? f.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(f);
    });
    const sortF = arr => arr.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh'));
    const ownBy = new Map();
    const unfiled = [];
    manualQs.forEach(q => {
      if (q.folderId && folderById.has(q.folderId)) {
        if (!ownBy.has(q.folderId)) ownBy.set(q.folderId, []);
        ownBy.get(q.folderId).push(q);
      } else unfiled.push(q);
    });
    const build = (f) => {
      const kids = sortF(byParent.get(f.id) || []).filter(x => x.id !== f.id).map(build).filter(Boolean);
      const own = ownBy.get(f.id) || [];
      const qs = own.concat(...kids.map(k => k.qs));
      if (!qs.length) return null;
      return { key: 'm:' + f.id, name: f.name, icon: f.icon || '📁', qs, own, children: kids };
    };
    const roots = sortF(byParent.get(null) || []).map(build).filter(Boolean);
    if (unfiled.length) roots.push({ key: 'm:__none__', name: '未分类', icon: '📂', qs: unfiled, own: unfiled, children: [] });
    sources.push({ key: 'src:manual', name: '手动录入题', icon: '✍️', qs: manualQs, children: roots });
  }

  const cardQs = questions.filter(q => q.source === 'card');
  if (cardQs.length) {
    const byParent = new Map();
    tasks.forEach(t => {
      const p = t.parentId && taskById.has(t.parentId) && t.parentId !== t.id ? t.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(t);
    });
    const sortT = arr => arr.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name || '').localeCompare(b.name || '', 'zh'));
    const ownBy = new Map();
    const unfiled = [];
    cardQs.forEach(q => {
      if (q.folderId && taskById.has(q.folderId)) {
        if (!ownBy.has(q.folderId)) ownBy.set(q.folderId, []);
        ownBy.get(q.folderId).push(q);
      } else unfiled.push(q);
    });
    const build = (t) => {
      const kids = sortT(byParent.get(t.id) || []).filter(x => x.id !== t.id).map(build).filter(Boolean);
      const own = ownBy.get(t.id) || [];
      const qs = own.concat(...kids.map(k => k.qs));
      if (!qs.length) return null;
      return { key: 'c:' + t.id, name: t.name || '未命名文件夹', icon: '📁', qs, own, children: kids };
    };
    const roots = sortT(byParent.get(null) || []).map(build).filter(Boolean);
    if (unfiled.length) roots.push({ key: 'c:__none__', name: '未分类（卡片题）', icon: '📂', qs: unfiled, own: unfiled, children: [] });
    sources.push({ key: 'src:card', name: '卡片题', icon: '🗂', qs: cardQs, children: roots });
  }
  return sources;
}

// 题本 PDF 用的打印版 HTML（按分类完整路径分组，含题型/难度/年份/收藏/对错次数、选项、答案、解析、考点、来源）
// answerPlace：question=每题后面；folder=所选文件夹作为区域（先列区域内全部题目，再列该区域答案与解析；未选的集中到最后）；end=全部题目之后
function buildQuestionBookHtml(questions, { title, note = '', answerPlace = 'question', answerFolders = null, includeMarks = false } = {}) {
  const mastery = quiz.getAllMastery();
  const fav = new Set(quiz.getFavorites());
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inlineAns = answerPlace === 'question';
  const answerItemHtml = (q, folderLabel) => {
    const num = numOf.get(q.id);
    let extra = '';
    if (q.analysis && q.analysis !== q.answer) extra += `<div style="font-size:11px;line-height:1.65;color:#333;margin-top:3px;white-space:pre-wrap;"><b>解析：</b>${esc(q.analysis)}</div>`;
    if (Array.isArray(q.points) && q.points.length) extra += `<div style="font-size:11px;line-height:1.6;color:#555;margin-top:2px;"><b>考点：</b>${esc(q.points.join('、'))}</div>`;
    if (q.sourceName) extra += `<div style="font-size:10px;line-height:1.6;color:#888;margin-top:2px;">来源：${esc(q.sourceName)}</div>`;
    return `<div class="ans-item" style="margin-bottom:9px;padding:6px 9px;border-bottom:1px solid #e6eef8;page-break-inside:avoid;break-inside:avoid;">
      <div style="font-size:12px;line-height:1.6;color:#222;">${folderLabel ? `<span style="color:#888;font-size:10.5px;">📁 ${esc(folderLabel)}　</span>` : ''}<b>${num}.</b> <span style="color:#0a7a3b;"><b>答案：</b>${esc(q.answer || '见解析')}</span></div>
      ${extra}
    </div>`;
  };
  const questionBlockHtml = (q, num, extraMeta = []) => {
    let markHtml = '';
    if (includeMarks) { const mt = exportMarkText(q); if (mt) markHtml = `<div style="font-size:11px;line-height:1.5;color:#8a6d1f;background:#fff9e8;border-left:3px solid #F5A623;border-radius:4px;padding:3px 7px;margin-top:3px;">✏️ ${esc(mt)}</div>`; }
    const meta = [quiz.typeText(q.type)];
    if (q.difficulty != null) meta.push(`难度 ${quiz.clampDifficulty(q.difficulty)}/10`);
    if (q.year && q.source !== 'card') meta.push(`${yearRegionText(q)} 年`);
    if (fav.has(q.id)) meta.push('⭐ 已收藏');
    const mm = mastery[q.id];
    if (mm && (mm.correctCount || mm.wrongCount)) meta.push(`对 ${mm.correctCount || 0} · 错 ${mm.wrongCount || 0}`);
    extraMeta.forEach(m => meta.push(m));
    let opts = '';
    if (Array.isArray(q.options) && q.options.length) {
      opts = `<div style="margin:3px 0 1px;">${q.options.map(o => `<div style="font-size:12px;line-height:1.6;padding-left:8px;">${esc(o.key)}. ${esc(o.text)}</div>`).join('')}</div>`;
    }
    let extra = '';
    let ansHtml = '';
    if (inlineAns) {
      ansHtml = `<div style="font-size:12px;line-height:1.55;color:#0a7a3b;margin-top:3px;"><b>答案：</b>${esc(q.answer || '见解析')}</div>`;
      if (q.analysis && q.analysis !== q.answer) extra += `<div style="font-size:11.5px;line-height:1.55;color:#444;margin-top:2px;"><b>解析：</b>${esc(q.analysis)}</div>`;
      if (Array.isArray(q.points) && q.points.length) extra += `<div style="font-size:11.5px;line-height:1.55;color:#444;margin-top:1px;"><b>考点：</b>${esc(q.points.join('、'))}</div>`;
      if (q.sourceName) extra += `<div style="font-size:11px;line-height:1.55;color:#777;margin-top:1px;"><b>来源：</b>${esc(q.sourceName)}</div>`;
    }
    const ex = extraContentOf(q);
    // 材料块可能很长：html2pdf 按 canvas 切片，若整段文字超出一页会被切断在半行。
    // 把材料按句号/分号拆成多个「不可再拆」的小段，让分页落在句子边界，材料完整不截断。
    const matText = ex ? String(ex.text || htmlToPlain(ex.html) || '') : '';
    const matChunks = [];
    matText.split(/\r?\n+/).forEach(line => {
      if (!line.trim()) return;
      if (line.length <= 90) { matChunks.push(line); return; }
      let cur = '';
      line.split(/(?<=[。！？；!?;])/).forEach(sent => {
        if (!sent) return;
        if (cur && (cur + sent).length > 90) { matChunks.push(cur); cur = sent; }
        else cur += sent;
      });
      if (cur) matChunks.push(cur);
    });
    const extraBlock = ex
      ? `<div style="font-size:12px;line-height:1.6;background:#f5f9ff;border-left:3px solid #4A90E2;border-radius:4px;padding:4px 7px;margin-bottom:4px;white-space:pre-wrap;page-break-inside:auto;break-inside:auto;"><b>${esc(ex.label)}：</b>${matChunks.map(c => `<span class="mat-chunk" style="display:block;page-break-inside:avoid;break-inside:avoid;">${esc(c)}</span>`).join('')}</div>`
      : '';
    // 题干主体（题干/元信息/选项/答案/解析/考点/标注）保持整块不拆，材料单独可跨页
    return `<div class="q-block" style="margin-bottom:11px;">
        ${extraBlock}
        <div class="q-main" style="page-break-inside:avoid;break-inside:avoid;">
          <div style="font-size:13px;font-weight:700;line-height:1.55;white-space:pre-wrap;">${num}. ${esc(q.stem || '（无题干）')}</div>
          <div style="font-size:10.5px;color:#666;margin-top:2px;">${esc(meta.join(' · '))}</div>
          ${opts}
          ${ansHtml}
          ${extra}
          ${markHtml}
        </div>
      </div>`;
  };
  const numOf = new Map();
  const grpTitleHtml = label => `<div class="grp-title" style="font-size:13px;font-weight:700;color:#1c3d66;border-bottom:1px solid #d8e4f3;padding-bottom:3px;margin:12px 0 7px;page-break-after:avoid;">📁 ${esc(label)}</div>`;
  const ansHeadingHtml = (label, strong = false) => strong
    ? `<div class="ans-heading" style="font-size:13px;font-weight:800;color:#1c3d66;margin:14px 0 6px;padding-top:6px;border-top:2px solid #4A90E2;page-break-after:avoid;">✅ 答案与解析（${esc(label)}）</div>`
    : `<div class="ans-heading" style="font-size:12px;font-weight:700;color:#1c3d66;margin:4px 0 5px;padding-top:4px;border-top:1px dashed #bcd3ee;page-break-after:avoid;">✅ 答案与解析（${esc(label)}）</div>`;
  const parts = [];
  if (answerPlace === 'folder') {
    const blocks = planFolderExportBlocks(questions, answerFolders);
    let n = 0;
    blocks.forEach(b => b.items.forEach(it => { n++; numOf.set(it.q.id, n); }));
    const deferred = [];
    blocks.forEach(b => {
      if (b.region) {
        const subText = b.items.some(it => it.path !== b.label) ? `含子文件夹共 ${b.items.length} 道` : `共 ${b.items.length} 道`;
        parts.push(grpTitleHtml(`${b.label}（文件夹区域 · ${subText}）`));
        b.items.forEach(it => parts.push(questionBlockHtml(it.q, numOf.get(it.q.id), it.path !== b.label ? [`📁 ${it.path}`] : [])));
        parts.push(ansHeadingHtml(`📁 ${b.label}`));
        b.items.forEach(it => parts.push(answerItemHtml(it.q, '')));
      } else {
        parts.push(grpTitleHtml(b.label));
        b.items.forEach(it => {
          parts.push(questionBlockHtml(it.q, numOf.get(it.q.id)));
          deferred.push({ q: it.q, label: b.label });
        });
      }
    });
    if (deferred.length) {
      parts.push(ansHeadingHtml('其余题目', true));
      deferred.forEach(({ q, label }) => parts.push(answerItemHtml(q, label)));
    }
  } else {
    const sorted = groupQuestionsForExport(questions);
    let n = 0;
    sorted.forEach(g => g.qs.forEach(q => { n++; numOf.set(q.id, n); }));
    const deferred = [];
    sorted.forEach(g => {
      parts.push(grpTitleHtml(g.label));
      g.qs.forEach(q => parts.push(questionBlockHtml(q, numOf.get(q.id))));
      if (!inlineAns) g.qs.forEach(q => deferred.push({ q, label: g.label }));
    });
    if (deferred.length) {
      parts.push(ansHeadingHtml(answerPlace === 'folder' ? '其余题目' : '全部题目', true));
      deferred.forEach(({ q, label }) => parts.push(answerItemHtml(q, label)));
    }
  }
  return `<div class="quiz-book" style="width:700px;background:#ffffff;color:#111111;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;padding:2px 4px;box-sizing:border-box;">
    <div style="font-size:19px;font-weight:800;border-bottom:2px solid #4A90E2;padding-bottom:6px;margin-bottom:4px;color:#1c3d66;">${esc(title)}</div>
    <div style="font-size:10.5px;color:#666;margin-bottom:6px;">导出时间：${esc(new Date().toLocaleString('zh-CN'))} · 共 ${questions.length} 道${note ? ' · ' + esc(note) : ''}</div>
    ${parts.join('')}
  </div>`;
}

async function generateQuestionPdfBlob(questions, { title, note = '', answerPlace = 'question', answerFolders = null, includeMarks = false, htmlOverride = null } = {}) {
  if (typeof window.html2pdf === 'undefined') throw new Error('PDF 组件未加载，请检查网络后刷新重试（也可改用 Markdown 格式导出）');
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-9999px;top:0;z-index:-1;';
  holder.innerHTML = (typeof htmlOverride === 'string' && htmlOverride.trim()) ? htmlOverride : buildQuestionBookHtml(questions, { title, note, answerPlace, answerFolders, includeMarks });
  document.body.appendChild(holder);
  try {
    return await window.html2pdf().set({
      margin: [10, 10, 12, 10],
      filename: 'question-book.pdf',
      image: { type: 'jpeg', quality: 0.96 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'], avoid: ['.q-main', '.mat-chunk', '.grp-title', '.ans-item', '.ans-heading'] },
    }).from(holder.firstElementChild).outputPdf('blob');
  } finally {
    holder.remove();
  }
}

// 导出题本弹窗：选择内容（分类树层级联动）→ 选择格式（PDF / Markdown）→ 选择保存文件夹
function openQuestionExportDialog({ questions, title = '📤 导出题本', filenameBase = '刷题中心_完整题本', docTitle = '🎯 刷题中心 · 完整题本', note = null, emptyTip = '没有可导出的题目' } = {}) {
  if (!questions || !questions.length) { toastError(emptyTip); return; }
  const selected = new Set(questions.map(q => q.id));
  let format = 'pdf';
  let answerPlace = 'question'; // 答案与解析位置：question=每题后面 / folder=所选文件夹后面 / end=全部题目后
  let includeMarks = true;      // 是否把本机标注/草稿一起导出（默认勾选）

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, alignItems: 'flex-start', padding: '20px' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '460px', width: '94%', maxHeight: '92vh', overflowY: 'auto', paddingTop: '0' } });

  // 顶栏（贴顶）
  const header = el('div', { style: {
    position: 'sticky', top: '0', zIndex: '3', background: 'var(--card)',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    margin: '0 -14px 8px', padding: '8px 14px', borderBottom: '1px solid var(--border, rgba(0,0,0,.1))',
  } }, [
    el('h3', { text: title, style: { margin: '0', fontSize: '14px' } }),
    el('button', { class: 'btn btn-sm btn-ghost', text: '✕', style: { padding: '2px 8px' }, onClick: () => mask.remove() }),
  ]);
  box.appendChild(header);

  const labelStyle = { fontSize: '11px', fontWeight: '700', color: 'var(--text-2)', marginBottom: '4px' };

  // 1. 导出内容（分类树层级联动）
  const summary = el('span', { style: { fontSize: '11px', color: BLUE, fontWeight: '600', marginLeft: 'auto' } });
  const smallBtn = (text, onClick) => el('button', {
    class: 'btn btn-sm btn-ghost', text,
    style: { minHeight: '0', padding: '2px 6px', fontSize: '11px', lineHeight: '1.4', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '5px' },
    onClick,
  });
  box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '4px' } }, [
    el('span', { text: '导出内容（勾选分类，父子联动）', style: { ...labelStyle, marginBottom: '0' } }),
    smallBtn('全选', () => { questions.forEach(q => selected.add(q.id)); renderTree(); refreshFolderPicker(); }),
    smallBtn('全不选', () => { selected.clear(); renderTree(); refreshFolderPicker(); }),
    summary,
  ]));

  const treeBox = el('div', { style: { border: '1px solid var(--border)', borderRadius: '8px', padding: '3px', maxHeight: '34vh', overflowY: 'auto', marginBottom: '8px' } });
  box.appendChild(treeBox);
  const tree = buildExportTree(questions);
  const expanded = new Set(tree.map(n => n.key)); // 导出树：默认只展开来源行，只露出第一层文件夹；文件夹行点 ▸/▾ 展开子分类与直属题目
  const updateSummary = () => { summary.textContent = `已选 ${selected.size} / ${questions.length} 道`; };
  const renderTree = () => {
    const st = treeBox.scrollTop;
    treeBox.innerHTML = '';
    const rowFor = (node, depth, isSource) => {
      const total = node.qs.length;
      const picked = node.qs.filter(q => selected.has(q.id)).length;
      const all = total > 0 && picked === total;
      const kids = node.children || [];
      const own = node.own || [];
      const hasKids = kids.length > 0 || own.length > 0;
      const isCollapsed = hasKids && !expanded.has(node.key);
      const cb = el('input', { type: 'checkbox', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE } });
      cb.checked = all;
      cb.indeterminate = picked > 0 && !all;
      cb.addEventListener('change', () => {
        if (all) node.qs.forEach(q => selected.delete(q.id));
        else node.qs.forEach(q => selected.add(q.id));
        renderTree();
        refreshFolderPicker();
      });
      const arrow = hasKids
        ? el('span', {
            text: isCollapsed ? '▸' : '▾', title: isCollapsed ? '展开子分类与题目' : '收起',
            style: { fontSize: '10px', color: 'var(--text-2)', flex: '0 0 auto', width: '12px', textAlign: 'center', lineHeight: '1', cursor: 'pointer', userSelect: 'none' },
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              isCollapsed ? expanded.add(node.key) : expanded.delete(node.key);
              renderTree();
            },
          })
        : el('span', { style: { width: '12px', flex: '0 0 auto' } });
      treeBox.appendChild(el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '3px', padding: '2px 4px',
          marginLeft: (depth * 10) + 'px', borderRadius: '5px',
          background: isSource ? 'rgba(74,144,226,.06)' : 'transparent',
        },
      }, [
        arrow,
        el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '5px', flex: '1', minWidth: 0, fontSize: '12px', cursor: 'pointer', lineHeight: '1.4', fontWeight: isSource ? '700' : '500' },
        }, [
          cb,
          node.icon ? el('span', { text: node.icon, style: { fontSize: '11px', flex: '0 0 auto' } }) : null,
          el('span', { text: node.name, style: { flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          el('span', { text: `${total} 道`, style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto' } }),
        ]),
      ]));
      if (isCollapsed) return;
      kids.forEach(k => rowFor(k, depth + 1, false));
      own.forEach(q => {
        const stem = String(q.stem || '（无题干）').trim().replace(/\s*\n+\s*/g, ' ');
        treeBox.appendChild(el('div', {
          title: stem,
          style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '1px 4px', marginLeft: ((depth + 1) * 10) + 'px', borderRadius: '5px' },
        }, [
          el('span', { style: { width: '12px', flex: '0 0 auto' } }),
          el('span', { text: '·', style: { fontSize: '11px', color: 'var(--text-3)', flex: '0 0 auto' } }),
          el('span', { text: quiz.typeText(q.type), style: { fontSize: '9.5px', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '4px', padding: '0 3px', flex: '0 0 auto', lineHeight: '1.5' } }),
          el('span', { text: stem, style: { fontSize: '10.5px', color: selected.has(q.id) ? 'var(--text-2)' : 'var(--text-3)', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
        ]));
      });
    };
    tree.forEach(n => rowFor(n, 0, true));
    treeBox.scrollTop = st;
    updateSummary();
  };

  // 2. 导出格式
  const fmtBtn = (value, label) => {
    const b = el('button', {
      class: 'btn btn-sm', text: label,
      style: { flex: '1', padding: '4px 8px', borderRadius: '7px', fontSize: '12px', lineHeight: '1.4', minHeight: '0' },
      onClick: () => { format = value; try { invalidatePreview(); } catch (_) { } paintFormat(); },
    });
    return b;
  };
  const pdfBtn = fmtBtn('pdf', '📄 PDF');
  const mdBtn = fmtBtn('md', '📝 Markdown');
  const paintFormat = () => {
    [[pdfBtn, 'pdf'], [mdBtn, 'md']].forEach(([b, v]) => {
      const active = format === v;
      b.style.border = `1.5px solid ${active ? BLUE : 'var(--border, rgba(0,0,0,.15))'}`;
      b.style.background = active ? 'rgba(74,144,226,.12)' : 'var(--bg)';
      b.style.color = active ? BLUE : 'var(--text)';
      b.style.fontWeight = active ? '700' : '500';
    });
  };
  box.appendChild(el('div', { style: labelStyle }, [el('span', { text: '导出格式' })]));
  box.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [pdfBtn, mdBtn]));
  paintFormat();

  // 2.2 是否带本机标注 / 草稿（默认勾选）
  const marksCb = el('input', { type: 'checkbox', style: { width: '13px', height: '13px', margin: '0', accentColor: BLUE } });
  marksCb.checked = includeMarks;
  marksCb.addEventListener('change', () => { includeMarks = marksCb.checked; invalidatePreview(); });
  box.appendChild(el('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: 'var(--text-2)', margin: '0 0 8px', cursor: 'pointer' } }, [
    marksCb,
    el('span', { text: '带本机标注 / 草稿' }),
    el('span', { text: '（勾选后把题干标注与草稿一起导出，仅导出你本机的标记）', style: { fontSize: '10px', color: 'var(--text-3)' } }),
  ]));

  // 2.5 答案与解析位置（每题后面 / 所选文件夹后面 / 全部题目后）
  const placeBtn = (value, label, title) => el('button', {
    class: 'btn btn-sm', text: label, title,
    style: { flex: '1', padding: '4px 4px', borderRadius: '7px', fontSize: '11.5px', lineHeight: '1.4', minHeight: '0' },
    onClick: () => { answerPlace = value; invalidatePreview(); paintPlace(); },
  });
  const placeBtns = [
    [placeBtn('question', '每题后面', '答案与解析紧跟在每道题之后'), 'question'],
    [placeBtn('folder', '文件夹后面', '答案与解析放在所选文件夹的题目之后（可选择哪些文件夹）'), 'folder'],
    [placeBtn('end', '全部题目后', '答案与解析统一放在所有题目之后'), 'end'],
  ];
  const answerFolders = new Set(); // 文件夹后模式：勾选的文件夹作为「区域」——区域内先列它和所有未单独勾选子文件夹的题目，再统一列这些题目的答案与解析
  const pickerExpanded = new Set(); // 默认全部收起，只显示第一层文件夹；点 ▸/▾ 展开本行子文件夹与题目
  const buildPickerEntry = (node, ancestors, parent, rootGroup) => {
    const entry = { node, ancestors, parent, rootGroup, own: node.own || [], children: [] };
    entry.children = (node.children || []).map(k => buildPickerEntry(k, [...ancestors, { key: node.key, name: node.name }], entry, rootGroup));
    return entry;
  };
  let pickerRoots = [];
  let pickerEntries = [];
  const knownPickerKeys = new Set(); // 已经出现过的文件夹 key（用户取消勾选后，后续内容变化不自动重新勾上）
  // 同级文件夹：同一父文件夹下的全部子文件夹（顶层则按同一来源分组）
  const siblingsOf = (entry) => entry.parent ? entry.parent.children : pickerRoots.filter(r => r.rootGroup === entry.rootGroup);
  // 按「导出内容」当前已勾选的题目，重建文件夹选择树：只列出被选中的分类和题目
  const syncPickerTree = () => {
    const pickedQs = questions.filter(q => selected.has(q.id));
    const pickedTree = pickedQs.length ? buildExportTree(pickedQs) : [];
    pickerRoots = [];
    pickedTree.forEach(s => (s.children || []).forEach(k => pickerRoots.push(buildPickerEntry(k, [], null, s.key))));
    pickerEntries = [];
    const collectPicker = (entry) => { pickerEntries.push(entry); entry.children.forEach(collectPicker); };
    pickerRoots.forEach(collectPicker);
    const curKeys = new Set(pickerEntries.map(en => en.node.key));
    for (const k of [...answerFolders]) if (!curKeys.has(k)) answerFolders.delete(k);
    for (const k of [...knownPickerKeys]) if (!curKeys.has(k)) knownPickerKeys.delete(k); // 分类重新被勾入导出内容时恢复默认勾选
    pickerEntries.forEach(en => {
      // 顶层文件夹默认勾选（区域自动覆盖整棵子树）；子文件夹默认不单独勾选，但可随时点选，单独成区域
      if (!knownPickerKeys.has(en.node.key)) { knownPickerKeys.add(en.node.key); if (!en.ancestors.length) answerFolders.add(en.node.key); }
    });
  };
  // 某文件夹作为区域时覆盖的题目数（父子互斥，勾选即可覆盖整棵子树）
  const pickerRegionCount = (entry) => entry.node.qs.length;
  // 勾选某文件夹：先取消其所有祖先与子孙（父子文件夹不能同时选），再勾选它以及它的同级文件夹
  const pickFolderExclusive = (entry) => {
    entry.ancestors.forEach(a => answerFolders.delete(a.key));
    const clearSub = (en) => { answerFolders.delete(en.node.key); en.children.forEach(clearSub); };
    siblingsOf(entry).forEach(en => {
      clearSub(en);
      answerFolders.add(en.node.key);
    });
  };
  function refreshFolderPicker() { syncPickerTree(); renderFolderPicker(); }
  const folderPickBox = el('div', { style: { border: '1px solid var(--border)', borderRadius: '8px', padding: '3px', maxHeight: '24vh', overflowY: 'auto' } });
  const pickerSum = el('span', { style: { fontSize: '10.5px', color: BLUE, fontWeight: '600', marginLeft: 'auto' } });
  const pickerSmallBtn = (text, onClick) => el('button', {
    class: 'btn btn-sm btn-ghost', text,
    style: { minHeight: '0', padding: '2px 6px', fontSize: '10.5px', lineHeight: '1.4', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '5px' },
    onClick,
  });
  const renderFolderPicker = () => {
    const st = folderPickBox.scrollTop;
    folderPickBox.innerHTML = '';
    if (!pickerEntries.length) {
      folderPickBox.appendChild(el('div', { text: '上方「导出内容」未勾选任何题目/分类，暂无可选文件夹', style: { fontSize: '10.5px', color: 'var(--text-3)', padding: '4px 6px', lineHeight: '1.5' } }));
      pickerSum.textContent = '已选 0 个区域';
      folderPickBox.scrollTop = st;
      return;
    }
    const rowFor = (entry, depth) => {
      const { node, own, children } = entry;
      const hasKids = children.length > 0 || own.length > 0;
      const open = hasKids && pickerExpanded.has(node.key);
      const checked = answerFolders.has(node.key);
      const cb = el('input', { type: 'checkbox', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE } });
      cb.checked = checked;
      cb.title = checked ? '取消勾选：该文件夹不再作为独立区域' : (entry.ancestors.length ? '勾选：该文件夹与同级文件夹一起作为区域（会自动取消其上级文件夹）' : '勾选：该文件夹（及同级文件夹）作为一个区域');
      cb.addEventListener('change', () => {
        if (answerFolders.has(node.key)) answerFolders.delete(node.key);
        else pickFolderExclusive(entry);
        renderFolderPicker();
      });
      const arrow = hasKids
        ? el('span', {
            text: open ? '▾' : '▸', title: open ? '收起' : '展开子文件夹与题目',
            style: { fontSize: '10px', color: 'var(--text-2)', flex: '0 0 auto', width: '12px', textAlign: 'center', lineHeight: '1', cursor: 'pointer', userSelect: 'none' },
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              open ? pickerExpanded.delete(node.key) : pickerExpanded.add(node.key);
              renderFolderPicker();
            },
          })
        : el('span', { style: { width: '12px', flex: '0 0 auto' } });
      const cntText = checked
        ? `区域 ${pickerRegionCount(entry)} 道`
        : ((own.length && children.length)
          ? `直属 ${own.length} 道 · 共 ${node.qs.length} 道`
          : (own.length ? `${own.length} 道` : `子文件夹共 ${node.qs.length} 道`));
      folderPickBox.appendChild(el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '3px', padding: '2px 4px',
          marginLeft: (depth * 10) + 'px', borderRadius: '5px',
          background: checked ? 'rgba(74,144,226,.07)' : 'transparent',
        },
      }, [
        arrow,
        el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '5px', flex: '1', minWidth: 0, fontSize: '11.5px', cursor: 'pointer', lineHeight: '1.4' },
        }, [
          cb,
          el('span', { text: node.icon || '📁', style: { fontSize: '11px', flex: '0 0 auto' } }),
          el('span', { text: node.name, style: { flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          el('span', { text: cntText, style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto' } }),
        ]),
      ]));
      if (!open) return;
      children.forEach(c => rowFor(c, depth + 1));
      own.forEach(q => {
        const stem = String(q.stem || '（无题干）').trim().replace(/\s*\n+\s*/g, ' ');
        folderPickBox.appendChild(el('div', {
          title: stem,
          style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '1px 4px', marginLeft: ((depth + 1) * 10) + 'px', borderRadius: '5px' },
        }, [
          el('span', { style: { width: '12px', flex: '0 0 auto' } }),
          el('span', { text: '·', style: { fontSize: '11px', color: 'var(--text-3)', flex: '0 0 auto' } }),
          el('span', { text: quiz.typeText(q.type), style: { fontSize: '9.5px', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '4px', padding: '0 3px', flex: '0 0 auto', lineHeight: '1.5' } }),
          el('span', { text: stem, style: { fontSize: '10.5px', color: 'var(--text-2)', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
        ]));
      });
    };
    pickerRoots.forEach(r => rowFor(r, 0));
    pickerSum.textContent = `已选 ${pickerEntries.filter(en => answerFolders.has(en.node.key)).length} 个区域`;
    folderPickBox.scrollTop = st;
  };
  const folderPickWrap = el('div', { style: { marginBottom: '8px' } }, [
    el('div', { style: { fontSize: '10px', color: 'var(--text-3)', marginBottom: '3px', lineHeight: '1.4' } }, [
      el('span', { text: '只列出上方「导出内容」已勾选的分类与题目（跟随导出内容联动）；顶层文件夹默认勾选为一个区域：先列出它及所有子文件夹已勾选的全部题目，再统一列出这些题目的答案与解析；父子文件夹不能同时勾选——勾选子文件夹会自动取消其上级文件夹并把它同级的文件夹一起勾上，勾选上级会取消其子孙；未勾选文件夹的题目答案统一放到文末「其余题目」。列表默认收起只列第一层，点 ▸ 展开子文件夹与题目' }),
    ]),
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '3px' } }, [
      pickerSmallBtn('全选', () => { answerFolders.clear(); pickerRoots.forEach(r => answerFolders.add(r.node.key)); renderFolderPicker(); }),
      pickerSmallBtn('全不选', () => { answerFolders.clear(); renderFolderPicker(); }),
      pickerSum,
    ]),
    folderPickBox,
  ]);
  syncPickerTree();
  renderFolderPicker();
  const paintPlace = () => {
    placeBtns.forEach(([b, v]) => {
      const active = answerPlace === v;
      b.style.border = `1.5px solid ${active ? BLUE : 'var(--border, rgba(0,0,0,.15))'}`;
      b.style.background = active ? 'rgba(74,144,226,.12)' : 'var(--bg)';
      b.style.color = active ? BLUE : 'var(--text)';
      b.style.fontWeight = active ? '700' : '500';
    });
    folderPickWrap.style.display = answerPlace === 'folder' ? '' : 'none';
  };
  box.appendChild(el('div', { style: labelStyle }, [el('span', { text: '答案与解析位置' })]));
  box.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, placeBtns.map(([b]) => b)));
  box.appendChild(folderPickWrap);
  paintPlace();

  // 3. 导出位置
  const dirLabel = el('span', { style: { fontSize: '11px', color: 'var(--text-2)', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } });
  const resetDirBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '改用默认', title: '不指定文件夹，导出时另选路径或使用默认下载目录',
    style: { minHeight: '0', padding: '2px 6px', fontSize: '10.5px', lineHeight: '1.4', color: 'var(--text-3)', flex: '0 0 auto' },
    onClick: () => { exportDirHandle = null; paintDir(); },
  });
  const paintDir = () => {
    if (exportDirHandle) dirLabel.textContent = `📁 ${exportDirHandle.name || '已选文件夹'}`;
    else if (window.showSaveFilePicker) dirLabel.textContent = '未指定（导出时可另选路径）';
    else dirLabel.textContent = '未指定（将保存到默认下载目录）';
    resetDirBtn.style.display = exportDirHandle ? '' : 'none';
  };
  const pickDirBtn = el('button', {
    class: 'btn btn-sm btn-ghost', text: '📁 选择文件夹',
    style: { minHeight: '0', padding: '3px 8px', fontSize: '11px', lineHeight: '1.4', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px', flex: '0 0 auto' },
    onClick: async () => {
      if (!window.showDirectoryPicker) { toastError('当前浏览器不支持选择文件夹，导出时可直接另存或下载到默认目录'); return; }
      try {
        const h = await window.showDirectoryPicker({ mode: 'readwrite' });
        exportDirHandle = h;
        paintDir();
        toastSuccess('已选择导出文件夹：' + (h.name || ''));
      } catch (e) {
        if (e && e.name !== 'AbortError') toastError('选择文件夹失败：' + (e.message || e));
      }
    },
  });
  if (!window.showDirectoryPicker) { pickDirBtn.style.opacity = '.5'; }
  box.appendChild(el('div', { style: labelStyle }, [el('span', { text: '导出位置' })]));
  box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', marginBottom: '10px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '7px', padding: '4px 6px' } }, [
    dirLabel, resetDirBtn, pickDirBtn,
  ]));
  paintDir();

  // ---- 题本预览 / 编辑窗口：所见即所得，可先用富文本工具调整排版再导出 PDF ----
  let editedHtml = null; // 用户编辑并保存后的题本 HTML；null=尚未编辑（用自动生成）
  const invalidatePreview = () => { editedHtml = null; };
  // 导出选项变化时让已编辑预览失效——包裹到几个关键 setter
  const origSelAdd = selected.add.bind(selected);
  const origSelDel = selected.delete.bind(selected);
  selected.add = (v) => { invalidatePreview(); return origSelAdd(v); };
  selected.delete = (v) => { invalidatePreview(); return origSelDel(v); };
  const origClear = selected.clear.bind(selected);
  selected.clear = () => { invalidatePreview(); return origClear(); };

  const openPreviewEditor = () => {
    const chosen = questions.filter(q => selected.has(q.id));
    if (!chosen.length) { toastError('请至少勾选一道题'); return; }
    const noteText = typeof note === 'function' ? note(chosen) : (note || '');
    const sourceHtml = editedHtml || buildQuestionBookHtml(chosen, {
      title: docTitle, note: noteText, answerPlace,
      answerFolders: answerPlace === 'folder' ? new Set(answerFolders) : null, includeMarks,
    });

    const pMask = el('div', { class: 'confirm-mask', style: { zIndex: 10000001, alignItems: 'flex-start', padding: '14px' } });
    const pBox = el('div', { class: 'confirm-box', style: { maxWidth: '860px', width: '98%', maxHeight: '94vh', display: 'flex', flexDirection: 'column', padding: '10px 12px' } });
    pBox.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px', flex: '0 0 auto' } }, [
      el('h3', { text: '👁 预览 / 编辑题本', style: { margin: '0', fontSize: '14px' } }),
      el('span', { text: '可直接编辑文字与排版，保存后按此内容导出 PDF', style: { fontSize: '10px', color: 'var(--text-3)' } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '✕', style: { padding: '2px 8px', marginLeft: '8px' }, onClick: () => pMask.remove() }),
    ]));

    const editor = el('div', {
      contenteditable: 'true', class: 'rich-text-editor qz-rich-field',
      'data-placeholder': '题本预览（可编辑）',
      style: { width: '100%', flex: '1', minHeight: '200px', overflowY: 'auto', padding: '8px 10px', fontSize: '13px', lineHeight: '1.55', outline: 'none', color: 'var(--text)', wordBreak: 'break-word', overflowWrap: 'anywhere', cursor: 'text', boxSizing: 'border-box', background: '#fff', border: '1px solid var(--border,rgba(0,0,0,.1))', borderRadius: '6px' },
    });
    editor.innerHTML = sanitizeRichHtml(sourceHtml);
    if (/data-img-id=/.test(editor.innerHTML)) hydrateRichEditor(editor);

    let savedRange = null, currentColor = '#000', isPanelOpen = false;
    const abort = new AbortController();
    const ctx = {
      get activeEditor() { return editor; },
      get currentColor() { return currentColor; }, set currentColor(v) { currentColor = v; },
      get savedRange() { return savedRange; }, set savedRange(v) { savedRange = v; },
      get isPanelOpen() { return isPanelOpen; }, set isPanelOpen(v) { isPanelOpen = v; },
      markLite: false, form: {}, explainInput: editor, contentInput: editor,
      docSignal: abort.signal, entityId: 'new',
      pushHistory: () => { }, queueSave: () => { },
      saveExplainRange: () => { try { const s = window.getSelection(); if (s && s.rangeCount) { const r = s.getRangeAt(0); if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange(); } } catch (_) { } },
      syncActiveForm: () => { },
      showImageSourceSheet: () => openQuizImageSourceSheet(editor),
      toastSuccess, toastError,
    };
    document.addEventListener('selectionchange', () => {
      try { const s = window.getSelection(); if (s && s.rangeCount) { const r = s.getRangeAt(0); if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange(); } } catch (_) { }
    }, { signal: abort.signal });

    const prevUndo = window.doUndoGlobal, prevRedo = window.doRedoGlobal;
    let toolbarNode = null;
    try { toolbarNode = buildTextToolbar(ctx, []).wrapper; toolbarNode.style.marginBottom = '4px'; } catch (e) { console.warn('[quiz export] 预览工具栏初始化失败', e); }
    if (toolbarNode) pBox.appendChild(toolbarNode);

    const scrollWrap = el('div', { style: { flex: '1', minHeight: '0', display: 'flex', overflow: 'hidden' } }, [editor]);
    pBox.appendChild(scrollWrap);
    pBox.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px', flex: '0 0 auto', justifyContent: 'flex-end' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '↺ 恢复默认预览', title: '放弃编辑，重新按当前选项生成', style: { marginRight: 'auto', padding: '4px 8px', fontSize: '11px' }, onClick: () => { editedHtml = null; pMask.remove(); openPreviewEditor(); } }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '4px 10px', fontSize: '11px' }, onClick: () => pMask.remove() }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '💾 保存并返回', style: { padding: '4px 10px', fontSize: '11px' },
        onClick: () => { editedHtml = sanitizeRichHtml(editor.innerHTML); pMask.remove(); toastSuccess('预览已保存，导出 PDF 将按此内容生成'); },
      }),
    ]));
    pMask.appendChild(pBox);
    pMask.onclick = (e) => { if (e.target === pMask) pMask.remove(); };
    const origRemove = pMask.remove.bind(pMask);
    pMask.remove = () => { try { abort.abort(); } catch (_) { } if (prevUndo === undefined) delete window.doUndoGlobal; else window.doUndoGlobal = prevUndo; if (prevRedo === undefined) delete window.doRedoGlobal; else window.doRedoGlobal = prevRedo; try { window.__wbDeselectImage?.(); } catch (_) { } document.querySelectorAll('.edit-point-panel, [data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (_) { } }); origRemove(); };
    document.body.appendChild(pMask);
    enableImageWidgets();
  };

  const doExport = async () => {
    const chosen = questions.filter(q => selected.has(q.id));
    if (!chosen.length) { toastError('请至少勾选一道题'); return; }
    const ext = format === 'pdf' ? 'pdf' : 'md';
    const fileName = `${filenameBase}_${quizFileStamp()}.${ext}`;
    const noteText = typeof note === 'function' ? note(chosen) : (note || '');
    const exportOpts = { title: docTitle, note: noteText, answerPlace, answerFolders: answerPlace === 'folder' ? new Set(answerFolders) : null, includeMarks };
    mask.remove();
    const whereText = (where) => where === 'dir' ? ` · 已保存到 ${exportDirHandle ? (exportDirHandle.name || '所选文件夹') : '所选文件夹'}`
      : where === 'file' ? '' : where === 'download' ? ' · 下载目录' : '';
    if (format === 'md') {
      const md = buildQuestionsMarkdown(chosen, exportOpts);
      const blob = new Blob(['\uFEFF' + md], { type: 'text/markdown;charset=utf-8' });
      try {
        const where = await saveExportBlob(blob, fileName, 'Markdown 文档', 'md');
        if (where === 'canceled') return;
        toastSuccess(`已导出 ${chosen.length} 道题（Markdown${whereText(where)}）`);
      } catch (e) { toastError('导出失败：' + (e.message || e)); }
      return;
    }
    toastSuccess('正在生成 PDF，请稍候…');
    try {
      const blob = await generateQuestionPdfBlob(chosen, { ...exportOpts, htmlOverride: editedHtml });
      const where = await saveExportBlob(blob, fileName, 'PDF 文档', 'pdf');
      if (where === 'canceled') return;
      toastSuccess(`已导出 ${chosen.length} 道题（PDF${whereText(where)}）`);
    } catch (e) {
      console.error('[quiz export] PDF 生成失败', e);
      toastError(e && e.message ? e.message : 'PDF 生成失败');
    }
  };

  box.appendChild(el('div', { style: { display: 'flex', gap: '6px' } }, [
    el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { flex: '1', minHeight: '0', padding: '5px 8px', fontSize: '12px' }, onClick: () => mask.remove() }),
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '👁 预览 / 编辑',
      title: '打开题本预览窗口，用富文本工具调整排版后再导出 PDF',
      style: { flex: '1', minHeight: '0', padding: '5px 8px', fontSize: '12px', color: BLUE, border: '1px solid rgba(74,144,226,.4)' },
      onClick: openPreviewEditor,
    }),
    el('button', { class: 'btn btn-sm btn-primary', text: '📤 导出', style: { flex: '1', minHeight: '0', padding: '5px 8px', fontSize: '12px' }, onClick: doExport }),
  ]));

  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
  renderTree();
}

function exportFullQuestionBook() {
  const all = quiz.getAllQuestions();
  if (!all.length) { toastError('题库为空，暂无可导出的题目'); return; }
  openQuestionExportDialog({
    questions: all,
    title: '📤 导出题本',
    filenameBase: '刷题中心_完整题本',
    docTitle: '🎯 刷题中心 · 完整题本',
    note: (chosen) => {
      const manual = chosen.filter(q => q.source === 'manual').length;
      return `（手动录入 ${manual} 道 · 卡片 ${chosen.length - manual} 道）`;
    },
    emptyTip: '题库为空，暂无可导出的题目',
  });
}

// ============================================================
// 主入口
// ============================================================
export function renderQuizCenter() {
  const view = document.getElementById('view');
  clear(view);
  pageTitle().textContent = '🎯 刷题中心';
  backBtn().classList.remove('hidden');

  let page = 'home';                 // home | practice | wrong | fav | history | report | manage | search
  let practice = null;               // 当前练习状态（支持保存/恢复）

  // ---------- 进度序列化 / 恢复（退出、刷新后可继续） ----------
  const serializePractice = (p) => {
    if (!p || !p.questions || !p.questions.length) return null;
    const answersById = {};
    Object.keys(p.answers || {}).forEach(k => {
      const q = p.questions[Number(k)];
      if (q) answersById[q.id] = p.answers[k];
    });
    const cur = p.questions[p.idx] || null;
    const revealQ = (p.revealIdx != null && p.revealIdx >= 0) ? p.questions[p.revealIdx] : null;
    return {
      id: p.id,
      questionIds: p.questions.map(q => q.id),
      answersById,
      currentId: cur ? cur.id : null,
      revealId: revealQ ? revealQ.id : null,
      mode: p.mode,
      startedAt: p.startedAt,
      folderId: p.folderId ?? null,
      answeredCount: p.answeredCount || 0,
      correctCount: p.correctCount || 0,
    };
  };
  const hydratePractice = (saved) => {
    if (!saved) return null;
    const byId = new Map(quiz.getAllQuestions().map(q => [q.id, q]));
    const questions = (saved.questionIds || []).map(id => byId.get(id)).filter(Boolean);
    if (!questions.length) return null;
    const answers = {};
    let answeredCount = 0, correctCount = 0;
    questions.forEach((q, i) => {
      const a = saved.answersById && saved.answersById[q.id];
      if (a) { answers[i] = a; answeredCount++; if (a.correct) correctCount++; }
    });
    let idx = saved.currentId ? questions.findIndex(q => q.id === saved.currentId) : 0;
    if (idx < 0) idx = 0;
    // 上次停在已作答的题（如看完结果后退出）时，优先接着做后面第一道未答题
    if (answers[idx]) {
      let nextUn = -1;
      for (let i = idx + 1; i < questions.length; i++) if (!answers[i]) { nextUn = i; break; }
      if (nextUn < 0) for (let i = 0; i < questions.length; i++) if (!answers[i]) { nextUn = i; break; }
      if (nextUn >= 0) idx = nextUn;
    }
    const revealIdx = saved.revealId ? questions.findIndex(q => q.id === saved.revealId) : -1;
    return {
      id: saved.id || ('s_' + Date.now().toString(36)),
      questions,
      idx,
      answers,
      revealIdx,
      mode: saved.mode === 'recite' ? 'recite' : 'quiz',
      startedAt: saved.startedAt || new Date().toISOString(),
      folderId: saved.folderId ?? null,
      answeredCount,
      correctCount,
    };
  };
  const persistProgress = () => {
    if (!practice || !practice.questions || !practice.questions.length) return;
    quiz.saveProgress(serializePractice(practice));
  };
  const resumePractice = () => {
    const saved = quiz.getProgress();
    if (!saved) { toastError('没有可继续的练习进度'); return; }
    const restored = hydratePractice(saved);
    if (!restored) { quiz.clearProgress(); toastError('上次练习的题目已不存在，已清除进度'); render(); return; }
    practice = restored;
    persistProgress();
    go('practice');
  };

  const go = (next) => {
    page = next;
    render();
  };

  const setBack = () => {
    backBtn().onclick = () => {
      if (page === 'home') { history.back(); return; }
      if (page === 'wrongReport') { go('wrong'); return; }
      if (page === 'practice') {
        confirmBox({ title: '退出练习', message: '当前进度会保存，回首页点「继续上次练习」可接着做。确定退出吗？', confirmText: '退出并保存' })
          .then(ok => {
            if (ok) {
              persistProgress();
              practice = null;
              go('home');
              toastSuccess('已保存练习进度，可在首页继续');
            }
          });
        return;
      }
      go('home');
    };
  };

  const render = () => {
    clear(view);
    setBack();
    if (page === 'home') { pageTitle().textContent = '🎯 刷题中心'; renderHome(view, { go, startPractice, resumePractice, refresh: render }); }
    else if (page === 'practice') renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice });
    else if (page === 'wrong') renderWrong(view, { go, startPractice, refresh: render });
    else if (page === 'wrongReport') renderWrongReport(view, { go, startPractice });
    else if (page === 'fav') renderFav(view, { go, startPractice, refresh: render });
    else if (page === 'history') { pageTitle().textContent = '🕘 练习历史'; renderHistory(view, { go, refresh: render }); }
    else if (page === 'report') renderReport(view, { go });
    else if (page === 'manage') renderManage(view, { go, refresh: render });
    else if (page === 'search') { pageTitle().textContent = '🔍 搜索题库'; renderQuizSearch(view, { startPractice }); }
  };

  // ---------- 启动一组练习 ----------
  const startPractice = (opts = {}) => {
    const settings = quiz.getSettings();
    const effSettings = { ...settings, ...(opts.settings || {}) };
    // 记录本次关键词到搜索历史（题库搜索页也会记录，这里覆盖出题模式的关键词）
    if (effSettings.keyword && String(effSettings.keyword).trim()) {
      try { quiz.addSearchHistory(String(effSettings.keyword).trim()); } catch (_) { }
    }
    // 单题练习（从收藏/错题列表点某一题）直接用指定题，不再按年份/难度过滤
    let questions = (opts.single && opts.pool && opts.pool.length)
      ? opts.pool.slice()
      : quiz.pickQuestions({
        folderId: opts.folderId != null ? opts.folderId : (settings.folderId ?? null),
        onlyFavorites: !!opts.onlyFavorites,
        onlyWrong: !!opts.onlyWrong,
        pool: opts.pool || null,
        settings: effSettings,
      });
    // 「从某题开始」：按题库顺序截取从该题起的后续题目（配合顺序练习，保持原顺序）
    if (opts.startIndex > 0 && opts.pool && opts.pool.length) {
      questions = opts.pool.slice(opts.startIndex);
    }
    if (!questions.length) {
      toastError(opts.onlyFavorites ? '收藏为空' : opts.onlyWrong ? '暂无错题' : '没有符合条件的题目，试试放宽筛选');
      return;
    }
    const mode = (opts.settings && opts.settings.mode) || settings.mode || 'quiz';
    practice = {
      id: 's_' + Date.now().toString(36),
      questions,
      idx: 0,
      revealIdx: -1,
      answers: {},                // idx -> { correct, chosen, durationMs, at }
      mode,
      startedAt: new Date().toISOString(),
      folderId: opts.folderId != null ? opts.folderId : null,
      answeredCount: 0,
      correctCount: 0,
    };
    persistProgress();
    go('practice');
  };

  // ---------- 单题作答 ----------
  const onAnswer = (idx, result) => {
    if (practice.answers[idx]) return; // 已作答不可改
    const q = practice.questions[idx];
    practice.answers[idx] = { ...result, at: new Date().toISOString() };
    if (result.correct) practice.correctCount++;
    practice.answeredCount++;
    quiz.addRecord({
      sessionId: practice.id,
      questionId: q.id,
      correct: !!result.correct,
      chosen: result.chosen || '',
      durationMs: result.durationMs || 0,
      mode: practice.mode,
    });
    const wasWrong = quiz.isWrongQuestion(q.id);
    const autoRemove = quiz.getSettings().wrongAutoRemove !== false;
    quiz.updateMastery(q.id, !!result.correct);
    if (result.correct && wasWrong && autoRemove) toastSuccess('✅ 答对，已自动移出错题本');
    persistProgress();
  };

  const toggleFav = (qid) => {
    const added = quiz.toggleFavorite(qid);
    toastSuccess(added ? '已收藏' : '已取消收藏');
  };

  const setPractice = (next) => { practice = next; persistProgress(); };

  // ---------- 完成练习 ----------
  const finishPractice = () => {
    if (!practice) { go('home'); return; }
    const total = practice.questions.length;
    const correct = practice.correctCount;
    const finishedAt = new Date().toISOString();
    quiz.saveSession({
      id: practice.id,
      mode: practice.mode,
      folderId: practice.folderId,
      total, correct,
      wrong: total - correct,
      startedAt: practice.startedAt,
      finishedAt,
      durationMs: new Date(finishedAt).getTime() - new Date(practice.startedAt).getTime(),
    });
    quiz.clearProgress(); // 已完成，清除未完成进度
    const last = practice;
    practice = null;

    // 成绩页
    clear(view);
    page = 'result';
    backBtn().onclick = () => go('home');
    renderResult(view, last, () => go('home'), () => {
      const pool = last.folderId != null ? quiz.getQuestionsInFolder(last.folderId, true) : quiz.getAllQuestions();
      openSettingsSheet(last.folderId != null ? { id: last.folderId, name: '本分类' } : null, pool, startPractice);
    });
  };

  render();
}

// ============================================================
// 练习首页
// ============================================================
let statsExpanded = false; // 统计区展开状态，默认收起
let quickExpanded = true; // 快捷入口展开状态，默认展开
let manualGroupExpanded = false; // 手动录入题分区展开状态，默认收起
let cardGroupExpanded = false;   // 卡片题分区展开状态，默认收起
const folderOpen = new Set();    // 题目管理页分类树展开状态
let folderMgrOpen = false;       // 题目管理页「分类管理」内联展开面板状态
const folderMgrSelected = new Set(); // 分类管理面板高亮选中的分类 id
let folderMgrTarget = null;      // 分类管理面板内正在选目标：'merge' | 'move' | null
let iconPickerFolderId = null;   // 正在展开图标列表的分类 id（null 表示未展开）
const folderToolsOpen = new Set(); // 已展开工具按钮的分类 id（默认收起，各行独立）
const homeFolderOpen = new Set();  // 首页分类练习：已展开子分类的分类 id（默认收起）
const homeFolderQuestionsOpen = new Set(); // 首页分类练习：已展开「题目列表」的分类 key（默认收起）
const qlistCollapsed = new Set(); // 错题 / 收藏列表：已收起的分类 key（默认展开）
const favSelected = new Set(); // 收藏列表：已勾选的题目 ID（用于全选/全不选/删除）
const wrongSelected = new Set(); // 错题列表：已勾选的题目 ID（批量移出/收藏/删除）
const manageSelected = new Set(); // 题目管理：已勾选的题目 ID（分类勾选联动子孙题目）
const historySelected = new Set(); // 练习历史：已勾选的记录 ID
const searchSelected = new Set();  // 题库搜索：已勾选的题目 ID
let qlistSort = 'default';     // 错题/收藏列表排序：default / name_* / size_* / count_* / created_* / fav_*
let qlistSortScope = 'root';   // 错题/收藏排序范围：'root' 最外层；'m:<分类id>' / 'c:<文件夹id>' 只排它的直属下一层
let homeCatSort = 'default';   // 分类练习列表排序：default / name_* / size_* / count_* / created_*
let homeCatSortScope = 'root'; // 分类练习排序范围：'root' 最外层；或分类/文件夹 key（只排它的直属下一层）
let manageSort = 'default';    // 题目管理列表排序：default / name_* / size_* / count_* / created_*
let manageSortScope = 'root';  // 题目管理排序范围：'root' 最外层；'m:<分类id>' 只排它的直属下一层
let historySort = 'default';   // 练习历史排序：default / size_* / count_* / created_*
let quizSearchQuery = '';      // 题库搜索关键词（返回/重绘时保留）
let wrongReportCat = 'all';    // 错题数据报告：当前选中的分类标签

function renderHome(view, { go, startPractice, resumePractice, refresh }) {
  const stats = quiz.getStats();

  // 顶部统计区：可展收，默认收起（与快捷入口同款折叠头）
  view.appendChild(foldBlock('🎯 刷题中心', '统计概览', statsExpanded, (open) => { statsExpanded = open; }, [
    statChip('已答题', stats.answered + ' 道', BLUE),
    statChip('正确率', stats.accuracy + '%', GREEN),
    statChip('练习天数', stats.practiceDays + ' 天', ORANGE),
    statChip('顽固错题', stats.stubborn + ' 道', RED),
  ], 'flex'));

  // 未完成练习：首页顶部显示「继续上次练习」（退出/刷新后进度仍在）
  const savedProgress = quiz.getProgress();
  if (savedProgress) {
    const liveIds = new Set(quiz.getAllQuestions().map(q => q.id));
    const ids = (savedProgress.questionIds || []).filter(id => liveIds.has(id));
    if (ids.length) {
      const answeredN = Object.keys(savedProgress.answersById || {}).filter(id => liveIds.has(id)).length;
      const curIdx = Math.max(0, ids.indexOf(savedProgress.currentId));
      const modeLabel = savedProgress.mode === 'recite' ? '背题' : '做题';
      view.appendChild(el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap',
          background: 'linear-gradient(135deg,#EAF4FF,#F3F8FF)', borderRadius: '10px', padding: '6px 10px',
          marginBottom: '8px', boxShadow: '0 2px 10px rgba(74,144,226,.08)',
        }
      }, [
        el('button', {
          class: 'btn btn-sm btn-primary', text: '▶️ 继续上次练习',
          style: { padding: '4px 10px', fontSize: '11.5px', minHeight: '0', flex: '0 0 auto' },
          onClick: () => resumePractice && resumePractice(),
        }),
        el('span', {
          text: `第 ${Math.min(curIdx + 1, ids.length)} / ${ids.length} 题 · 已答 ${answeredN} 道 · ${modeLabel}模式`,
          style: { fontSize: '11px', color: 'var(--text-2)', flex: '1', minWidth: '120px' },
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '清除',
          title: '清除保存的练习进度',
          style: { padding: '2px 7px', fontSize: '10.5px', minHeight: '0', color: RED, flex: '0 0 auto' },
          onClick: async (e) => {
            e.stopPropagation();
            if (await confirmBox({ title: '清除练习进度', message: '确定清除保存的上次练习进度吗？清除后需重新开始。', confirmText: '清除', danger: true })) {
              quiz.clearProgress();
              toastSuccess('已清除练习进度');
              refresh();
            }
          },
        }),
      ]));
    }
  }

  // 快捷入口：可展收，默认收起（与统计区同款折叠头）
  view.appendChild(foldBlock('快捷入口', '9 项', quickExpanded, (open) => { quickExpanded = open; }, [
    menuTile('🔍', '搜索题库', () => go('search')),
    menuTile('📝', '题目管理', () => go('manage')),
    menuTile('❗', '我的错题', () => go('wrong')),
    menuTile('⭐', '我的收藏', () => go('fav')),
    menuTile('📊', '用户报告', () => go('report')),
    menuTile('🕘', '练习历史', () => go('history')),
    menuTile('🎲', '随机练习', () => openSettingsSheet(null, quiz.getAllQuestions(), startPractice, { title: '🎲 随机练习' })),
    menuTile('❌', '错题重练', () => openSettingsSheet(null, quiz.getWrongQuestions(), startPractice, { title: '❌ 错题重练', onlyWrong: true })),
    menuTile('⭐', '收藏练习', () => openSettingsSheet(null, quiz.getAllQuestions().filter(q => quiz.isFavorite(q.id)), startPractice, { title: '⭐ 收藏练习', onlyFavorites: true })),
  ], 'flex'));

  // 分类练习列表：按来源分成「手动录入题」「卡片题」两区，各自可展收
  const m = quiz.getAllMastery();
  const allQs = quiz.getAllQuestions();
  const manualQs = allQs.filter(q => q.source === 'manual');
  const cardQs = allQs.filter(q => q.source === 'card');
  if (!allQs.length) {
    view.appendChild(sectionTitle('分类练习'));
    view.appendChild(emptyBox('还没有题目，点上方「题目管理」录入题目，或直接用现有卡片练习'));
    return;
  }
  // 单行分类（极矮）：展开箭头 + 图标 + 名称 + 已答/总数 + 进度条 + 百分比 + ▸；depth 每层缩进 8px
  // 右侧新增「展开题目」：列出本题目，点击任意一道即从该题开始顺序练习
  const folderRow = (node, depth) => {
    const gq = node.qs;
    const done = gq.filter(q => m[q.id] && m[q.id].correctCount > 0).length;
    const pct = gq.length ? Math.round(done / gq.length * 100) : 0;
    const hasKids = !!(node.children && node.children.length);
    const open = hasKids && homeFolderOpen.has(node.key);
    const qsOpen = homeFolderQuestionsOpen.has(node.key);
    const pb = progressBar(pct, true);
    pb.style.height = '5px';
    const wrap = el('div', { style: { marginLeft: (depth * 8) + 'px' } });
    wrap.appendChild(el('div', {
      style: {
        background: 'var(--card)', borderRadius: '8px', padding: '4px 8px',
        boxShadow: 'var(--shadow)', cursor: 'pointer', border: '1px solid transparent',
        display: 'flex', alignItems: 'center', gap: '5px', lineHeight: '1.35',
        minHeight: '26px', boxSizing: 'border-box',
      },
      onClick: () => openSettingsSheet({ id: node.id, name: node.name }, gq, startPractice),
      onMouseEnter: (e) => { e.currentTarget.style.borderColor = BLUE; },
      onMouseLeave: (e) => { e.currentTarget.style.borderColor = 'transparent'; },
    }, [
      hasKids
        ? el('span', {
            text: open ? '▾' : '▸', title: open ? '收起子分类' : '展开子分类',
            style: { fontSize: '10px', color: 'var(--text-2)', flex: '0 0 auto', width: '10px', textAlign: 'center', lineHeight: '1' },
            onClick: (e) => {
              e.stopPropagation();
              homeFolderOpen.has(node.key) ? homeFolderOpen.delete(node.key) : homeFolderOpen.add(node.key);
              refresh();
            },
          })
        : el('span', { style: { width: '10px', flex: '0 0 auto' } }),
      el('span', { text: node.icon || (node.id === '__none__' ? '📂' : '📁'), style: { fontSize: '12px', flex: '0 0 auto', lineHeight: '1' } }),
      el('span', { text: node.name, style: { fontWeight: '600', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1', minWidth: 0 } }),
      el('span', { text: `${done}/${gq.length}`, style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }),
      el('div', { style: { width: '48px', flex: '0 0 auto' } }, [pb]),
      el('span', { text: pct + '%', style: { fontSize: '11px', color: 'var(--text-2)', width: '28px', textAlign: 'right', flex: '0 0 auto' } }),
      el('span', {
        text: qsOpen ? '▾' : '▸',
        title: qsOpen ? '收起题目列表' : `展开题目列表（${gq.length} 道，可选择从哪题开始）`,
        style: { color: BLUE, fontSize: '11px', flex: '0 0 auto', lineHeight: '1' },
        onClick: (e) => {
          e.stopPropagation();
          homeFolderQuestionsOpen.has(node.key) ? homeFolderQuestionsOpen.delete(node.key) : homeFolderQuestionsOpen.add(node.key);
          refresh();
        },
      }),
    ]));
    // 展开题目列表：每题一行，点击从该题开始（顺序练习）
    if (qsOpen) {
      const listBox = el('div', { style: { margin: '3px 0 5px 12px', display: 'flex', flexDirection: 'column', gap: '2px', borderLeft: `2px solid rgba(74,144,226,.3)`, paddingLeft: '6px' } });
      if (!gq.length) {
        listBox.appendChild(el('div', { text: '（暂无题目）', style: { fontSize: '10.5px', color: 'var(--text-3)', padding: '2px 0' } }));
      } else {
        gq.forEach((q, i) => {
          const answered = !!(m[q.id] && (m[q.id].correctCount > 0 || m[q.id].wrongCount > 0));
          listBox.appendChild(el('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 6px',
              background: 'var(--bg)', borderRadius: '6px', cursor: 'pointer',
              fontSize: '11px', lineHeight: '1.4',
            },
            title: '点击：从这道题开始顺序练习',
            onClick: (e) => {
              e.stopPropagation();
              startPractice({ pool: gq, startIndex: i, settings: { order: 'sequential', count: gq.length - i } });
            },
          }, [
            el('span', { text: String(i + 1).padStart(2, '0'), style: { color: BLUE, fontWeight: '700', flex: '0 0 auto', fontSize: '10px' } }),
            el('span', { text: answered ? '✅' : '⬜', style: { flex: '0 0 auto', fontSize: '10px' } }),
            el('span', {
              text: (stemText(q) || '（无题干文字）').replace(/\s+/g, ' ').slice(0, 46),
              style: { flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' },
            }),
            el('span', { text: '▶', style: { color: BLUE, flex: '0 0 auto', fontSize: '9px' } }),
          ]));
        });
      }
      wrap.appendChild(listBox);
    }
    return wrap;
  };
  const buildTreeRows = (roots, unfiled, unfiledKey, unfiledName, unfiledIcon) => {
    const rows = [];
    const walk = (node, depth) => {
      rows.push(folderRow(node, depth));
      if (homeFolderOpen.has(node.key)) node.children.forEach(k => walk(k, depth + 1));
    };
    roots.forEach(n => walk(n, 0));
    if (unfiled.length) rows.push(folderRow({ key: unfiledKey, id: '__none__', name: unfiledName, icon: unfiledIcon, qs: unfiled, children: [] }, 0));
    if (!rows.length) return [el('div', { text: '暂无题目', style: { fontSize: '11px', color: 'var(--text-3)', padding: '4px 2px' } })];
    return rows;
  };
  const renderSourceGroup = (qs, source) => {
    if (source === 'manual') {
      // 手动录入题：与题目管理共用同一棵无限嵌套分类树，父分类统计与练习范围都含全部子孙分类
      quiz.ensureFoldersFromQuestions();
      const folders = quiz.getFolders();
      const byParent = new Map();
      folders.forEach(f => {
        const p = f.parentId || null;
        if (!byParent.has(p)) byParent.set(p, []);
        byParent.get(p).push(f);
      });
      const sortFolders = (arr) => arr.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      const buildNode = (folder) => {
        const kids = sortFolders(byParent.get(folder.id) || []).filter(f => f.id !== folder.id).map(buildNode).filter(Boolean);
        const gq = quiz.getQuestionsInFolder(folder.id, true);
        if (!gq.length) return null;
        return { key: folder.id, id: folder.id, name: folder.name, icon: folder.icon, qs: gq, children: kids };
      };
      const roots = sortFolders(byParent.get(null) || []).map(buildNode).filter(Boolean);
      sortHomeCategoryNodes(roots, homeCatSort, homeCatSortScope);
      return buildTreeRows(roots, qs.filter(q => !q.folderId), '__none__', '未分类', '📂');
    }
    // 卡片题：跟随卡片文件夹（kg_tasks，parentId 无限嵌套），父文件夹同样汇总子孙题目的进度与练习范围
    const tasks = store.getTasks();
    const taskById = new Map(tasks.map(t => [t.id, t]));
    const byParent = new Map();
    tasks.forEach(t => {
      const p = t.parentId && taskById.has(t.parentId) ? t.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(t);
    });
    const sortTasks = (arr) => arr.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name || '').localeCompare(b.name || '', 'zh'));
    const buildTaskNode = (task) => {
      const kids = sortTasks(byParent.get(task.id) || []).filter(t => t.id !== task.id).map(buildTaskNode).filter(Boolean);
      const ids = new Set([task.id]);
      const stack = [task.id];
      while (stack.length) {
        const id = stack.pop();
        (byParent.get(id) || []).forEach(c => { if (!ids.has(c.id)) { ids.add(c.id); stack.push(c.id); } });
      }
      const gq = qs.filter(q => q.folderId && ids.has(q.folderId));
      if (!gq.length) return null;
      return { key: 'card:' + task.id, id: task.id, name: task.name || '未命名文件夹', icon: '📁', qs: gq, children: kids };
    };
    const roots = sortTasks(byParent.get(null) || []).map(buildTaskNode).filter(Boolean);
    sortHomeCategoryNodes(roots, homeCatSort, homeCatSortScope);
    const unfiled = qs.filter(q => !q.folderId || !taskById.has(q.folderId));
    return buildTreeRows(roots, unfiled, 'card:__none__', '未分类', '📂');
  };
  view.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } }, [
    sectionTitle('分类练习'),
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '⇅ 排序',
      title: '按大小 / 数量 / 创建时间 升序或降序排列分类',
      style: { padding: '1px 7px', fontSize: '10px', minHeight: '0', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '5px', marginBottom: '4px', flex: '0 0 auto' },
      onClick: () => openHomeCategorySortDialog(refresh),
    }),
  ]));
  if (manualQs.length) {
    view.appendChild(foldBlock('✍️ 手动录入题', `${manualQs.length} 道`, manualGroupExpanded, (o) => { manualGroupExpanded = o; }, renderSourceGroup(manualQs, 'manual'), 'column'));
  }
  if (cardQs.length) {
    view.appendChild(foldBlock('🗂 卡片题', `${cardQs.length} 道`, cardGroupExpanded, (o) => { cardGroupExpanded = o; }, renderSourceGroup(cardQs, 'card'), 'column'));
  }

  // 底部：自定义刷题（只保留文字本身大小，无按钮底色与内边距）
  view.appendChild(el('div', { style: { textAlign: 'center', margin: '6px 0 1px' } }, [
    el('button', {
      class: 'btn btn-sm btn-ghost', text: '⚙️ 自定义刷题',
      style: { padding: '0', border: 'none', background: 'transparent', boxShadow: 'none', fontWeight: '600', fontSize: '11px', lineHeight: '1.4', color: BLUE },
      onClick: () => openSettingsSheet(null, quiz.getAllQuestions(), startPractice),
    }),
  ]));

  // 数据源说明（紧跟按钮，不再留空行）
  const cardCount = store.getPoints().length;
  const manualCount = quiz.getManualQuestions().length;
  view.appendChild(el('div', {
    text: `题库来源：卡片 ${cardCount} 道 · 手动录入 ${manualCount} 道`,
    style: { textAlign: 'center', fontSize: '10px', color: 'var(--text-3)', marginTop: '2px' }
  }));
}

// ============================================================
// 题库搜索（搜索题干/选项/答案/解析/考点/来源/分类等任何文字内容）
// ============================================================
function appendHighlightedText(parent, text, tokens) {
  const str = String(text == null ? '' : text);
  if (!str) return;
  if (!tokens || !tokens.length) { parent.appendChild(document.createTextNode(str)); return; }
  const re = new RegExp(tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let last = 0, m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(str.slice(last, m.index)));
    const mark = document.createElement('mark');
    mark.style.cssText = 'background:#FFD166;color:#2B2D42;padding:0 2px;border-radius:2px;';
    mark.textContent = m[0];
    parent.appendChild(mark);
    last = m.index + m[0].length;
    if (!m[0].length) re.lastIndex++;
  }
  if (last < str.length) parent.appendChild(document.createTextNode(str.slice(last)));
}
function searchSnippet(text, tokens, radius = 36) {
  const str = String(text || '').replace(/\s+/g, ' ').trim();
  if (!str) return '';
  if (str.length <= radius * 2) return str;
  const low = str.toLowerCase();
  let pos = -1;
  tokens.forEach(t => { const i = low.indexOf(t.toLowerCase()); if (i >= 0 && (pos < 0 || i < pos)) pos = i; });
  if (pos < 0) return str.slice(0, radius * 2) + '…';
  const from = Math.max(0, pos - radius);
  const to = Math.min(str.length, pos + radius * 2);
  return (from > 0 ? '…' : '') + str.slice(from, to) + (to < str.length ? '…' : '');
}

function renderQuizSearch(view, { startPractice }) {
  const allQs = quiz.getAllQuestions();
  const folderById = new Map(quiz.getFolders().map(f => [f.id, f]));
  const taskById = new Map((store.getTasks ? store.getTasks() : []).map(t => [t.id, t]));
  const mastery = quiz.getAllMastery();
  let records = [];

  allQs.forEach(q => {
    const pathArr = folderPathOfQuestion(q, folderById, taskById);
    const pathText = pathArr.length ? pathArr.join(' / ') : '未分类';
    const fields = [
      { key: 'stem', label: '题干', text: [stemText(q), htmlToPlain(q.stemHtml || '')].filter(Boolean).join(' ') },
      { key: 'extra', label: '专属内容', text: (() => { const m = materialOfQuestion(q); return [m && m.text, m && htmlToPlain(m.html)].filter(Boolean).join(' '); })() },
      { key: 'options', label: '选项', text: (q.options || []).map(o => `${o.key}. ${o.text || ''} ${htmlToPlain(o.html || '')}`).join(' ') },
      { key: 'answer', label: '答案', text: [q.answer || '', htmlToPlain(q.answerHtml || '')].filter(Boolean).join(' ') },
      { key: 'analysis', label: '解析', text: [q.analysis || '', htmlToPlain(q.analysisHtml || '')].filter(Boolean).join(' ') },
      { key: 'points', label: '考点', text: (q.points || []).join('、') },
      { key: 'source', label: '来源', text: q.sourceName || '' },
      { key: 'folder', label: '分类', text: [pathText, q.folderName || ''].filter(Boolean).join(' ') },
      { key: 'meta', label: '题型/年份', text: `${quiz.typeText(q.type)} ${yearRegionText(q)} ${q.date || ''} 难度${quiz.clampDifficulty(q.difficulty)}` },
    ].map(f => ({ ...f, text: f.text.replace(/\s+/g, ' ').trim() })).filter(f => f.text);
    const hay = fields.map(f => f.text).join(' \n ').toLowerCase();
    records.push({ q, pathText, fields, hay });
  });

  view.appendChild(el('div', {
    text: `题库共 ${allQs.length} 道题（手动录入 + 卡片题），可搜索题干、选项、答案、解析、考点、来源、分类、题型、年份等任意文字；多个关键词用空格分隔。`,
    style: { fontSize: '11px', color: 'var(--text-3)', lineHeight: '1.5', marginBottom: '6px' }
  }));

  const input = el('input', {
    type: 'search',
    placeholder: '🔍 搜索题库任何内容，如：时政 / 首要任务 / 通胀 / 选项文字…',
    value: quizSearchQuery,
    style: {
      width: '100%', padding: '9px 10px', fontSize: '14px', borderRadius: '10px',
      border: '1px solid var(--border, rgba(0,0,0,.12))', background: 'var(--bg)',
      color: 'var(--text)', outline: 'none', boxSizing: 'border-box', marginBottom: '8px'
    },
  });
  // 搜索历史：点击直接填入并搜索，可整体清除
  const historyWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', marginBottom: '6px' } });
  const paintHistory = () => {
    clear(historyWrap);
    const hist = quiz.getSearchHistory();
    if (!hist.length) {
      historyWrap.appendChild(el('span', { text: '🕘 暂无搜索历史', style: { fontSize: '10px', color: 'var(--text-3)' } }));
      return;
    }
    historyWrap.appendChild(el('span', { text: '🕘 历史：', style: { fontSize: '10.5px', color: 'var(--text-3)', flex: '0 0 auto' } }));
    hist.forEach(w => {
      historyWrap.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: w, title: '点击重新搜索',
        style: {
          padding: '2px 7px', fontSize: '10.5px', minHeight: '0', lineHeight: '1.5', color: BLUE,
          background: 'rgba(74,144,226,.10)', borderRadius: '5px',
          maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        },
        onClick: () => { quizSearchQuery = w; input.value = w; clearTimeout(timer); paint(); },
      }));
    });
    historyWrap.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '清除', title: '清除全部搜索历史',
      style: { padding: '2px 6px', fontSize: '10px', minHeight: '0', color: RED },
      onClick: () => {
        quiz.clearSearchHistory();
        paintHistory();
        toastSuccess('已清除搜索历史');
      },
    }));
  };

  const summary = el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '5px', minHeight: '16px' } });
  const batchWrap = el('div');
  const resultWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
  view.appendChild(input);
  view.appendChild(historyWrap);
  view.appendChild(summary);
  view.appendChild(batchWrap);
  view.appendChild(resultWrap);

  let timer = null;
  const paint = () => {
    const raw = String(quizSearchQuery || '').trim();
    const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
    clear(resultWrap);
    clear(batchWrap);
    if (!tokens.length) {
      summary.textContent = '输入关键词开始搜索';
      resultWrap.appendChild(emptyBox('🔍 输入关键词搜索题库里的任何内容（题干、选项、答案、解析、考点、来源、分类…）'));
      return;
    }
    const hits = records.filter(r => tokens.every(t => r.hay.includes(t)));
    const MAX = 120;
    const shown = hits.slice(0, MAX);
    summary.textContent = `找到 ${hits.length} 道匹配题目${hits.length > MAX ? `（仅显示前 ${MAX} 道，请细化关键词）` : ''} · 点击题目开始单题练习`;
    // 有有效搜索词时写入历史并刷新历史区
    if (raw) { quiz.addSearchHistory(raw); paintHistory(); }

    if (!hits.length) {
      searchSelected.clear();
      resultWrap.appendChild(emptyBox('没有找到包含这些关键词的题目，换个词试试'));
      return;
    }
    const hitIds = new Set(shown.map(r => r.q.id));
    for (const id of [...searchSelected]) if (!hitIds.has(id)) searchSelected.delete(id);

    // 批量操作条：全选 / 全不选 / 收藏所选 / 删除所选（仅手动题可删）
    const selCount = shown.filter(r => searchSelected.has(r.q.id)).length;
    batchWrap.appendChild(batchBar(selCount, shown.length, [
      { text: '全选', color: BLUE, onClick: () => { shown.forEach(r => searchSelected.add(r.q.id)); paint(); } },
      { text: '全不选', color: BLUE, onClick: () => { searchSelected.clear(); paint(); } },
      {
        text: `⭐ 收藏${selCount ? `（${selCount}）` : ''}`, color: BLUE, disabled: selCount === 0,
        onClick: () => {
          const picked = shown.filter(r => searchSelected.has(r.q.id));
          if (!picked.length) { toastError('请先勾选要收藏的题目'); return; }
          let n = 0;
          picked.forEach(({ q }) => { if (!quiz.isFavorite(q.id)) { quiz.toggleFavorite(q.id); n++; } });
          toastSuccess(n ? `已收藏 ${n} 道题目` : '所选题目均已在收藏中');
          paint();
        },
      },
      {
        text: `🗑 删除${selCount ? `（${selCount}）` : ''}`, color: RED, disabled: selCount === 0,
        onClick: async () => {
          const picked = shown.filter(r => searchSelected.has(r.q.id));
          const manualPicked = picked.filter(r => r.q.source !== 'card');
          if (!picked.length) { toastError('请先勾选要删除的题目'); return; }
          if (!manualPicked.length) { toastError('所选都是卡片题，不能从题库删除'); return; }
          if (!await confirmBox({
            title: '批量删除题目',
            message: `确定删除选中的 ${manualPicked.length} 道题目吗？${picked.length > manualPicked.length ? `\n\n（另有 ${picked.length - manualPicked.length} 道卡片题会跳过）` : ''}\n\n会移到回收站，30 天内可恢复。`,
            confirmText: '删除', danger: true,
          })) return;
          const delIds = new Set(manualPicked.map(r => r.q.id));
          quiz.deleteQuestionsSmart(manualPicked.map(r => r.q.id));
          records = records.filter(r => !delIds.has(r.q.id));
          searchSelected.clear();
          toastSuccess(`已删除 ${manualPicked.length} 道题目，可在回收站恢复`);
          paint();
        },
      },
    ]));

    shown.forEach(({ q, pathText, fields }) => {
      const mm = mastery[q.id] || {};
      const favAt = quiz.getFavoriteAt(q.id);
      const matchedFields = fields
        .filter(f => f.key !== 'stem' && tokens.some(t => f.text.toLowerCase().includes(t)))
        .slice(0, 2);
      const stemSpan = el('span', { style: { fontSize: '12.5px', fontWeight: '600', color: 'var(--text)', lineHeight: '1.45', wordBreak: 'break-word', flex: '1', minWidth: 0 } });
      appendHighlightedText(stemSpan, stemText(q).slice(0, 120) + (stemText(q).length > 120 ? '…' : ''), tokens);
      const rcb = el('input', { type: 'checkbox', title: '勾选题目（批量收藏/删除）', style: { width: '13px', height: '13px', margin: '1px 0 0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
      rcb.checked = searchSelected.has(q.id);
      rcb.addEventListener('click', (e) => e.stopPropagation());
      rcb.addEventListener('change', () => {
        if (rcb.checked) searchSelected.add(q.id); else searchSelected.delete(q.id);
        paint();
      });
      const row = el('div', {
        style: {
          background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', boxShadow: 'var(--shadow)',
          cursor: 'pointer', border: '1px solid transparent', display: 'flex', flexDirection: 'column', gap: '3px',
        },
        onMouseEnter: (e) => { e.currentTarget.style.borderColor = BLUE; },
        onMouseLeave: (e) => { e.currentTarget.style.borderColor = 'transparent'; },
        onClick: () => startPractice({ pool: [q], single: true, settings: { count: 1 } }),
      }, [
        el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '5px' } }, [rcb, stemSpan]),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } }, [
          el('span', { text: quiz.typeText(q.type), style: { fontSize: '9.5px', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '4px', padding: '0 4px', lineHeight: '1.6' } }),
          el('span', { text: '📁 ' + pathText, style: { fontSize: '10px', color: BLUE, background: 'rgba(74,144,226,.08)', borderRadius: '4px', padding: '0 4px', maxWidth: '46%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          el('span', { text: `错 ${mm.wrongCount || 0} 次`, style: { fontSize: '10px', color: 'var(--text-3)', whiteSpace: 'nowrap' } }),
          el('span', { text: `对 ${mm.correctCount || 0} 次`, style: { fontSize: '10px', color: 'var(--text-3)', whiteSpace: 'nowrap' } }),
          favAt ? el('span', { text: `收藏于 ${fmtDateTimeSec(favAt)}`, style: { fontSize: '10px', color: 'var(--text-3)', whiteSpace: 'nowrap' } }) : null,
          q.source === 'card' ? el('span', { text: '卡片题', style: { fontSize: '9.5px', color: 'var(--text-3)' } }) : el('span', { text: '手动录入', style: { fontSize: '9.5px', color: 'var(--text-3)' } }),
        ]),
        ...matchedFields.map(f => {
          const line = el('div', { style: { fontSize: '11px', color: 'var(--text-2)', lineHeight: '1.45', wordBreak: 'break-word' } });
          line.appendChild(el('span', { text: f.label + '：', style: { color: BLUE, fontWeight: '600' } }));
          appendHighlightedText(line, searchSnippet(f.text, tokens), tokens);
          return line;
        }),
      ]);
      resultWrap.appendChild(row);
    });
  };

  input.addEventListener('input', (e) => {
    quizSearchQuery = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(paint, 100);
  });
  paintHistory();
  paint();
  setTimeout(() => { try { input.focus(); } catch (_) { } }, 30);
}

function statChip(label, value, color) {
  return el('div', {
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
      background: 'var(--card)', borderRadius: '8px', padding: '5px 9px',
      boxShadow: 'var(--shadow)', whiteSpace: 'nowrap'
    }
  }, [
    el('span', { text: value, style: { fontSize: '12px', fontWeight: '700', color } }),
    el('span', { text: label, style: { fontSize: '11px', color: 'var(--text-2)' } }),
  ]);
}

function sectionTitle(text) {
  return el('div', { text, style: { fontSize: '13px', fontWeight: '700', color: 'var(--text)', margin: '2px 0 6px' } });
}

// 列表通用批量操作条：全选 / 全不选 / 删除等 + 已选计数
function batchBar(selCount, total, actions) {
  const btn = (a) => {
    const disabled = typeof a.disabled === 'function' ? a.disabled(selCount) : !!a.disabled;
    return el('button', {
      class: 'btn btn-sm btn-ghost', text: a.text, title: a.title || a.text,
      style: {
        minHeight: '0', padding: '2px 6px', fontSize: '10.5px', lineHeight: '1.45',
        color: disabled ? 'var(--text-3)' : (a.color || BLUE), background: 'rgba(74,144,226,.10)',
        borderRadius: '5px', opacity: disabled ? '.5' : '1', cursor: disabled ? 'not-allowed' : 'pointer',
      },
      disabled,
      onClick: a.onClick,
    });
  };
  return el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '6px', flexWrap: 'wrap' } }, [
    ...actions.map(btn),
    el('span', { text: `已选 ${selCount} / ${total}`, style: { fontSize: '10.5px', color: selCount ? BLUE : 'var(--text-3)', fontWeight: '600', marginLeft: 'auto' } }),
  ]);
}

// 统一折叠块：标题大小/样式与快捷入口一致，可展收，外部持有展开状态
function foldBlock(title, badge, expanded, onToggle, children, openDisplay = 'flex') {
  const isColumn = openDisplay === 'column';
  const bodyStyle = isColumn
    ? { display: expanded ? 'flex' : 'none', flexDirection: 'column', gap: '3px', marginTop: '4px' }
    : { display: expanded ? openDisplay : 'none', flexWrap: 'wrap', gap: '6px', marginTop: '6px' };
  const body = el('div', { style: bodyStyle }, children);
  const arrow = el('span', { text: expanded ? '▾' : '▸', style: { fontSize: '12px', color: 'var(--text-2)' } });
  const head = el('div', {
    style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' },
    onClick: () => {
      const open = body.style.display === 'none';
      body.style.display = open ? (isColumn ? 'flex' : openDisplay) : 'none';
      arrow.textContent = open ? '▾' : '▸';
      onToggle(open);
    },
  }, [
    el('div', { text: title, style: { fontSize: '13px', fontWeight: '700', color: '#2C5282' } }),
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
      el('span', { text: badge, style: { fontSize: '11px', color: 'var(--text-2)' } }),
      arrow,
    ]),
  ]);
  return el('div', {
    style: {
      background: 'linear-gradient(135deg,#EAF4FF,#F3F8FF)', borderRadius: '10px', padding: '6px 10px',
      marginBottom: '8px', boxShadow: '0 2px 10px rgba(74,144,226,.08)'
    }
  }, [head, body]);
}

function menuTile(icon, label, onClick) {
  return el('div', {
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
      background: 'var(--card)', borderRadius: '8px', padding: '5px 9px',
      boxShadow: 'var(--shadow)', cursor: 'pointer', whiteSpace: 'nowrap'
    },
    onClick,
  }, [
    el('span', { text: icon, style: { fontSize: '13px', lineHeight: '1' } }),
    el('span', { text: label, style: { fontSize: '11px', color: 'var(--text-2)' } }),
  ]);
}

function progressBar(pct, compact = false) {
  const h = compact ? '5px' : '8px';
  const r = compact ? '3px' : '4px';
  const wrap = el('div', { style: { flex: compact ? '1' : '1', width: compact ? '100%' : undefined, height: h, background: 'rgba(74,144,226,.14)', borderRadius: r, overflow: 'hidden' } });
  wrap.appendChild(el('div', { style: { width: pct + '%', height: '100%', background: BLUE, borderRadius: r, transition: 'width .3s' } }));
  return wrap;
}

function emptyBox(text) {
  return el('div', {
    style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '13px', padding: '40px 20px', lineHeight: '1.8' },
    text,
  });
}

// ============================================================
// 出题设置弹窗（做题/背题、年份、难度、题量）
// ============================================================
function openSettingsSheet(group, pool, startPractice, opts = {}) {
  const s = quiz.getSettings();
  let mode = s.mode;
  let year = s.year;
  let difficulty = quiz.normalizeDiffRange(s.difficulty);
  let count = Math.max(1, parseInt(s.count, 10) || 20);
  let order = s.order === 'sequential' ? 'sequential' : (s.order === 'keyword' ? 'keyword' : 'random');
  let keyword = (s.keyword && typeof s.keyword === 'string') ? s.keyword : '';
  const title = opts.title || (group ? `🎯 练习：${group.name}` : '⚙️ 自定义刷题');

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '94%', maxHeight: '90vh', overflowY: 'auto', padding: '7px 10px' } });

  // 统一的紧凑选项按钮：模式/顺序/年份/题数共用同一套视觉
  const optStyle = (active) => ({
    flex: '1', padding: '3px 2px', borderRadius: '6px', fontSize: '11.5px', lineHeight: '1.35',
    border: `1.4px solid ${active ? BLUE : 'transparent'}`,
    background: active ? 'rgba(74,144,226,.12)' : 'var(--bg)',
    color: active ? BLUE : 'var(--text)',
  });
  const paintOpt = (b, active) => {
    b.style.borderColor = active ? BLUE : 'transparent';
    b.style.background = active ? 'rgba(74,144,226,.12)' : 'var(--bg)';
    b.style.color = active ? BLUE : 'var(--text)';
  };
  const row = (children) => el('div', { style: { display: 'flex', gap: '5px', marginBottom: '4px' } }, children);

  // 年份/难度筛选只对「自己录入的题目」有意义；纯卡片题不显示这两个筛选
  const hasManual = pool.some(q => q.source === 'manual');
  const effYear = hasManual ? year : 'all';
  const effDiff = hasManual ? difficulty : [1, 10];

  box.appendChild(el('h3', { text: title, style: { margin: '0 0 1px', fontSize: '15px' } }));
  box.appendChild(el('div', { text: `可选题目 ${pool.length} 道`, style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '5px' } }));

  // 出题模式：做题 / 背题（同一行，去掉多余描述行，压缩留白）
  box.appendChild(subTitle('出题模式'));
  const modeBtns = [];
  const modeWrap = row([
    (() => {
      const b = el('button', { class: 'btn btn-sm', text: '做题模式 · 看题选答案', style: optStyle(mode === 'quiz'), onClick: () => { mode = 'quiz'; modeBtns.forEach(([v, e]) => paintOpt(e, v === mode)); } });
      modeBtns.push(['quiz', b]); return b;
    })(),
    (() => {
      const b = el('button', { class: 'btn btn-sm', text: '背题模式 · 直接看答案', style: optStyle(mode === 'recite'), onClick: () => { mode = 'recite'; modeBtns.forEach(([v, e]) => paintOpt(e, v === mode)); } });
      modeBtns.push(['recite', b]); return b;
    })(),
  ]);
  box.appendChild(modeWrap);

  // 练习顺序：乱序 / 顺序 / 关键词（所有刷题模块统一提供）
  box.appendChild(subTitle('练习顺序'));
  const orderBtns = [];
  const orderWrap = row([
    (() => {
      const b = el('button', { class: 'btn btn-sm', text: '🎲 乱序', style: optStyle(order === 'random'), onClick: () => { order = 'random'; orderBtns.forEach(([v, e]) => paintOpt(e, v === order)); syncKeyword(); } });
      orderBtns.push(['random', b]); return b;
    })(),
    (() => {
      const b = el('button', { class: 'btn btn-sm', text: '📋 顺序', style: optStyle(order === 'sequential'), onClick: () => { order = 'sequential'; orderBtns.forEach(([v, e]) => paintOpt(e, v === order)); syncKeyword(); } });
      orderBtns.push(['sequential', b]); return b;
    })(),
    (() => {
      const b = el('button', { class: 'btn btn-sm', text: '🔍 关键词', style: optStyle(order === 'keyword'), onClick: () => { order = 'keyword'; orderBtns.forEach(([v, e]) => paintOpt(e, v === order)); syncKeyword(); } });
      orderBtns.push(['keyword', b]); return b;
    })(),
  ]);
  box.appendChild(orderWrap);

  // 关键词输入 + 历史（选中「关键词」时显示）
  const kwBox = el('div', { style: { display: 'none', flexDirection: 'column', gap: '4px', margin: '2px 0 5px', padding: '6px', background: 'rgba(74,144,226,.06)', borderRadius: '8px' } });
  const kwInput = el('input', {
    type: 'search', value: keyword, placeholder: '只复习含关键词的题（空格分隔多个词）',
    style: { width: '100%', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: '1px solid var(--border,rgba(0,0,0,.12))', background: 'var(--bg)', color: 'var(--text)', outline: 'none', boxSizing: 'border-box' },
  });
  // 关键词命中列表：输入后实时列出匹配题目，点某题直接从该题开始练习
  const kwHits = el('div', { style: { display: 'none', flexDirection: 'column', gap: '4px', maxHeight: '190px', overflowY: 'auto', overscrollBehavior: 'contain', marginTop: '2px', padding: '1px 3px 1px 1px' } });
  const paintKwHits = () => {
    clear(kwHits);
    const raw = String(keyword || '').trim();
    if (!raw) { kwHits.style.display = 'none'; return; }
    const hits = quiz.questionsByKeyword(pool, raw);
    kwHits.style.display = 'flex';
    if (!hits.length) {
      kwHits.appendChild(el('div', { text: '没有匹配的题目，换个词试试', style: { fontSize: '10.5px', color: 'var(--text-3)', padding: '3px 2px' } }));
      return;
    }
    kwHits.appendChild(el('div', { text: `找到 ${hits.length} 道 · 点题目从该题开始：`, style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '2px' } }));
    hits.slice(0, 60).forEach((q, i) => {
      kwHits.appendChild(el('button', {
        type: 'button',
        text: `${i + 1}. ${stemText(q).slice(0, 52) || '（图片题）'}`,
        title: '从这道题开始练习',
        style: { textAlign: 'left', padding: '4px 8px', fontSize: '12px', lineHeight: '1.35', minHeight: '26px', borderRadius: '5px', border: '1px solid var(--border,rgba(0,0,0,.1))', background: 'var(--bg)', color: 'var(--text)', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: '0' },
        onClick: () => {
          try { quiz.addSearchHistory(raw); } catch (_) { }
          mask.remove();
          startPractice({ pool: [q], single: true });
        },
      }));
    });
  };
  kwInput.addEventListener('input', () => { keyword = kwInput.value; paintKwHits(); });
  const kwHist = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } });
  const paintKwHist = () => {
    clear(kwHist);
    const hist = quiz.getSearchHistory();
    if (!hist.length) { kwHist.appendChild(el('span', { text: '暂无搜索历史', style: { fontSize: '10px', color: 'var(--text-3)' } })); return; }
    kwHist.appendChild(el('span', { text: '历史：', style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto' } }));
    hist.forEach(w => {
      kwHist.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: w,
        title: '点击填入关键词',
        style: { padding: '1px 6px', fontSize: '10.5px', minHeight: '0', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '5px', maxWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        onClick: () => { keyword = w; kwInput.value = w; paintKwHits(); },
      }));
    });
    kwHist.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '清除', title: '清除搜索历史',
      style: { padding: '1px 5px', fontSize: '10px', minHeight: '0', color: RED },
      onClick: () => { quiz.clearSearchHistory(); paintKwHist(); },
    }));
  };
  paintKwHist();
  paintKwHits();
  kwBox.append(kwInput, kwHist, kwHits);
  box.appendChild(kwBox);
  const syncKeyword = () => { kwBox.style.display = order === 'keyword' ? 'flex' : 'none'; };
  syncKeyword();

  // 年份 + 难度：仅当题目池含「自己录入的题目」时才显示（压缩为两行）
  if (hasManual) {
    box.appendChild(subTitle('出题年份'));
    const years = [['all', '不限'], ['3', '近3年'], ['5', '近5年'], ['10', '近10年']];
    const yearBtns = [];
    box.appendChild(row(years.map(([v, label]) => {
      const b = el('button', { class: 'btn btn-sm', text: label, style: optStyle(year === v), onClick: () => { year = v; yearBtns.forEach(([vv, e]) => paintOpt(e, vv === year)); } });
      yearBtns.push([v, b]); return b;
    })));

    // 难度区间（双滑块合并至一行，1–10 级数字）
    const diffRangeText = (a, b) => `难度 ${a} – ${b} 级`;
    const diffLabel = el('div', { text: diffRangeText(difficulty[0], difficulty[1]), style: { fontSize: '10.5px', color: BLUE, marginBottom: '2px', fontWeight: '600' } });
    const sliderWrap = el('div', { style: { padding: '0 2px', marginBottom: '4px' } });
    const makeSlider = (idx) => {
      const sl = el('input', { type: 'range', min: '1', max: '10', step: '1', value: String(difficulty[idx]), style: { width: '100%', accentColor: BLUE, margin: '0', height: '14px' } });
      sl.addEventListener('input', (e) => {
        difficulty[idx] = Number(e.target.value);
        if (difficulty[0] > difficulty[1]) {
          if (idx === 0) difficulty[1] = difficulty[0]; else difficulty[0] = difficulty[1];
          sliders[0].value = difficulty[0]; sliders[1].value = difficulty[1];
        }
        diffLabel.textContent = diffRangeText(difficulty[0], difficulty[1]);
      });
      return sl;
    };
    const sliders = [makeSlider(0), makeSlider(1)];
    const sliderRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
      el('span', { text: '1级', style: { fontSize: '9.5px', color: 'var(--text-3)', flex: '0 0 auto' } }),
      el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', gap: '0' } }, [sliders[0], sliders[1]]),
      el('span', { text: '10级', style: { fontSize: '9.5px', color: 'var(--text-3)', flex: '0 0 auto' } }),
    ]);
    sliderWrap.append(diffLabel, sliderRow);
    box.appendChild(subTitle('出题难度（1–10 级）'));
    box.appendChild(sliderWrap);
  }

  // 每组题数：预设档位 + 可直接输入自定义题数（1–999）
  box.appendChild(subTitle('每组题数'));
  const countWrap = el('div', { style: { display: 'flex', gap: '5px', marginBottom: '5px', alignItems: 'stretch', flexWrap: 'wrap' } });
  const counts = [10, 15, 20, 25, 30];
  const countBtns = [];
  const customInp = el('input', {
    type: 'number', min: '1', max: '999', step: '1', inputMode: 'numeric',
    placeholder: '自定义', title: '自定义每组题数（1–999）',
    value: counts.includes(count) ? '' : String(count),
    style: {
      flex: '0 0 62px', width: '62px', minWidth: '0', padding: '3px 4px', borderRadius: '7px',
      fontSize: '11.5px', lineHeight: '1.4', textAlign: 'center', fontFamily: 'inherit', outline: 'none',
      border: '1.5px solid rgba(0,0,0,.12)', background: 'var(--bg)', color: 'var(--text)',
      boxSizing: 'border-box', appearance: 'textfield', MozAppearance: 'textfield',
    },
  });
  const paintCounts = () => {
    countBtns.forEach(([vv, el]) => { el.style.flex = '1 1 0'; el.style.minWidth = '30px'; el.style.padding = '4px 2px'; paintOpt(el, count === vv); });
    const custom = !counts.includes(count);
    customInp.style.borderColor = custom ? BLUE : 'rgba(0,0,0,.12)';
    customInp.style.background = custom ? 'rgba(74,144,226,.12)' : 'var(--bg)';
    customInp.style.color = custom ? BLUE : 'var(--text)';
    customInp.style.fontWeight = custom ? '700' : '400';
  };
  counts.forEach(v => {
    const b = el('button', {
      class: 'btn btn-sm', text: String(v),
      style: { ...optStyle(count === v), flex: '1 1 0', minWidth: '30px', padding: '4px 2px', fontSize: '11.5px' },
      onClick: () => { count = v; customInp.value = ''; paintCounts(); }
    });
    countBtns.push([v, b]);
    countWrap.appendChild(b);
  });
  customInp.addEventListener('input', () => {
    const n = parseInt(customInp.value, 10);
    if (Number.isFinite(n) && n >= 1) { count = Math.min(999, n); paintCounts(); }
  });
  customInp.addEventListener('blur', () => {
    const n = parseInt(customInp.value, 10);
    if (Number.isFinite(n) && n >= 1) { count = Math.min(999, Math.round(n)); customInp.value = counts.includes(count) ? '' : String(count); }
    else if (customInp.value !== '') { customInp.value = counts.includes(count) ? '' : String(count); }
    paintCounts();
  });
  countWrap.appendChild(customInp);
  box.appendChild(countWrap);
  paintCounts();

  box.appendChild(el('div', { class: 'confirm-actions' }, [
    el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
    el('button', {
      class: 'btn btn-primary', text: '开始练习',
      onClick: () => {
        const typed = parseInt(customInp.value, 10);
        if (Number.isFinite(typed) && typed >= 1) count = Math.min(999, typed);
        const effKeyword = order === 'keyword' ? String(keyword || '').trim() : '';
        if (order === 'keyword' && !effKeyword) { toastError('请先输入关键词'); return; }
        const effOrder = order;
        quiz.saveSettings({
          mode, year: effYear, difficulty: effDiff, count, order: effOrder, keyword: effKeyword,
          folderId: group ? (group.id === '__none__' ? null : group.id) : (quiz.getSettings().folderId ?? null),
        });
        if (effKeyword) quiz.addSearchHistory(effKeyword);
        mask.remove();
        startPractice({
          folderId: group ? (group.id === '__none__' ? null : group.id) : null,
          pool: opts.pool || (group ? pool : null),
          onlyWrong: !!opts.onlyWrong,
          onlyFavorites: !!opts.onlyFavorites,
          settings: { mode, year: effYear, difficulty: effDiff, count, order: effOrder, keyword: effKeyword },
        });
      }
    }),
  ]));
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

function subTitle(text) {
  return el('div', { text, style: { fontSize: '11px', fontWeight: '700', color: 'var(--text-2)', marginBottom: '3px', lineHeight: '1.35' } });
}

// 答题页底部「内联草稿区」：直接在页面上输入，和标注面板同一套标记工具（含智能/智能选择），
// 输入防抖自动保存到本题草稿。返回 { node, abort }，abort 用于重绘时清理常驻面板与监听。
function buildInlineDraft(q, onChange) {
  const existing = getDraft(q.id) || {};
  const abort = new AbortController();
  let savedRange = null, isPanelOpen = false, currentColor = '#000';
  const form = { content: '', explanation: '' };
  let histTimer = null;

  const editor = el('div', {
    contenteditable: 'true', class: 'rich-text-editor qz-rich-field',
    'data-placeholder': '在这里直接写本题草稿…（可粘贴 / 导入图片，先选中文字再点上方工具）',
    // 固定四行高度（13px × 1.55 × 4 ≈ 80px + 上下 padding），不再随内容长高，把空间留给材料
    style: { width: '100%', height: '88px', minHeight: '88px', maxHeight: '88px', overflowY: 'auto', padding: '4px 8px', fontSize: '13px', lineHeight: '1.55', outline: 'none', color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', cursor: 'text', boxSizing: 'border-box' },
  });
  editor.innerHTML = sanitizeRichHtml(existing.html || '');
  if (/data-img-id=/.test(editor.innerHTML)) hydrateRichEditor(editor);

  const ctx = {
    get activeEditor() { return editor; },
    get currentColor() { return currentColor; }, set currentColor(v) { currentColor = v; },
    get savedRange() { return savedRange; }, set savedRange(v) { savedRange = v; },
    get isPanelOpen() { return isPanelOpen; }, set isPanelOpen(v) { isPanelOpen = v; },
    markLite: true,
    form, explainInput: editor, contentInput: editor,
    docSignal: abort.signal, entityId: 'new',
    pushHistory: () => { }, queueSave: () => { },
    saveExplainRange: () => {
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const r = sel.getRangeAt(0);
          if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange();
        }
      } catch (_) { }
    },
    syncActiveForm: () => { },
    showImageSourceSheet: () => openQuizImageSourceSheet(editor),
    toastSuccess, toastError,
  };
  // 选区保存：先选中文字再点工具栏按钮才能生效
  document.addEventListener('selectionchange', () => {
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const r = sel.getRangeAt(0);
        if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) savedRange = r.cloneRange();
      }
    } catch (_) { }
  }, { signal: abort.signal });

  const prevUndo = window.doUndoGlobal, prevRedo = window.doRedoGlobal;
  let toolbarNode = null;
  try {
    const tb = buildTextToolbar(ctx, []);
    toolbarNode = tb.wrapper;
    toolbarNode.style.marginBottom = '0';
  } catch (err) {
    console.warn('[quizCenter] 内联草稿工具栏初始化失败', err);
  }
  // 撤销/重做：内联草稿只做「内容快照」轻量历史（execCommand 对 innerHTML 初始化内容不可靠）
  const history = [editor.innerHTML];
  let hIdx = 0;
  const record = () => {
    const html = editor.innerHTML;
    if (html === history[hIdx]) return;
    history.splice(hIdx + 1); history.push(html);
    if (history.length > 60) history.shift();
    hIdx = history.length - 1;
  };
  const applyIdx = (i) => {
    if (i < 0 || i >= history.length) return;
    hIdx = i; editor.innerHTML = history[hIdx];
    saveNow();
  };
  window.doUndoGlobal = () => { editor.focus(); applyIdx(hIdx - 1); };
  window.doRedoGlobal = () => { editor.focus(); applyIdx(hIdx + 1); };

  const saveNow = () => {
    clearTimeout(histTimer);
    record();
    const html = sanitizeRichHtml(editor.innerHTML);
    saveDraft(q.id, { ...existing, html });
    if (onChange) onChange();
  };
  editor.addEventListener('input', () => {
    clearTimeout(histTimer);
    histTimer = setTimeout(() => { record(); saveDraft(q.id, { ...(getDraft(q.id) || {}), html: sanitizeRichHtml(editor.innerHTML) }); }, 400);
  }, { signal: abort.signal });

  const wrap = el('div', {
    class: 'qz-inline-draft',
    style: { background: 'var(--card)', borderRadius: '8px', padding: '5px 7px', boxShadow: 'var(--shadow)', marginTop: '5px', border: '1px solid var(--border,rgba(0,0,0,.08))' },
  });
  wrap.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '3px' } }, [
    el('span', { text: '📝 本题草稿', style: { fontSize: '11px', fontWeight: '700', color: '#B9791A' } }),
    el('span', { text: '自动保存 · 先选中文字再点上方工具', style: { fontSize: '10px', color: 'var(--text-3)' } }),
    el('button', {
      type: 'button', class: 'btn btn-ghost', text: '⤢ 完整工具（画笔/图片）',
      title: '打开完整草稿面板，使用画笔、橡皮擦、导入图片',
      style: { marginLeft: 'auto', padding: '2px 6px', fontSize: '10px', minHeight: '0', color: BLUE },
      onClick: () => openMarkSheet({ question: q, mode: 'draft', onSaved: onChange }),
    }),
  ]));
  if (toolbarNode) wrap.appendChild(toolbarNode);
  wrap.appendChild(editor);
  enableImageWidgets();

  // 暴露清理函数：abort 监听 + 恢复全局撤销重做 + 移除本次创建的常驻浮层面板
  const destroy = () => {
    clearTimeout(histTimer);
    try { abort.abort(); } catch (_) { }
    try { window.__wbDeselectImage?.(); } catch (_) { }
    if (prevUndo === undefined) delete window.doUndoGlobal; else window.doUndoGlobal = prevUndo;
    if (prevRedo === undefined) delete window.doRedoGlobal; else window.doRedoGlobal = prevRedo;
    document.querySelectorAll('.edit-point-panel, [data-float-temp="1"]').forEach(p => { try { p.remove(); } catch (_) { } });
  };
  return { node: wrap, destroy };
}

// ============================================================
// 答题界面
// ============================================================
function renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice }) {
  if (!practice) { go('home'); return; }
  // 重绘前清理上一次内联草稿的事件监听与常驻面板，避免累积
  if (inlineDraftAbort) { try { inlineDraftAbort(); } catch (_) { } inlineDraftAbort = null; }
  clear(view); // 作答/翻题/收藏会递归重绘，先清空避免内容叠加
  const p = practice;
  const idx = p.idx;
  const q = p.questions[idx];
  if (!q) { finishPractice(); return; }
  const answered = p.answers[idx];
  const isRecite = p.mode === 'recite';
  const isLast = idx >= p.questions.length - 1;

  const goTo = (i) => {
    if (i < 0 || i >= p.questions.length) return;
    p.idx = i;
    p.revealIdx = -1;
    setPractice(p);
    renderPractice(view, { practice: p, go, finishPractice, onAnswer, toggleFav, setPractice });
  };

  // 交卷：有未作答题时列出题号，可点题号直达补答，也可仍然交卷
  const openSubmitDialog = () => {
    const missing = [];
    p.questions.forEach((_, i) => { if (!p.answers[i]) missing.push(i); });
    if (!missing.length) { finishPractice(); return; }
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 10000000 } });
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', width: '92%' } });
    box.appendChild(el('h3', { text: '📮 交卷前请确认' }));
    box.appendChild(el('p', { text: `还有 ${missing.length} 道题没有作答：`, style: { marginBottom: '4px' } }));
    const chips = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '124px', overflowY: 'auto', padding: '5px', background: 'var(--bg)', borderRadius: '8px', marginBottom: '6px' } });
    missing.forEach(i => {
      chips.appendChild(el('button', {
        type: 'button', text: `第 ${i + 1} 题`, title: '跳到这道未答题',
        style: { padding: '2px 7px', fontSize: '11px', lineHeight: '1.5', minHeight: '0', borderRadius: '6px', border: '1px solid rgba(239,71,111,.35)', background: 'rgba(239,71,111,.06)', color: RED, cursor: 'pointer' },
        onClick: () => { mask.remove(); goTo(i); },
      }));
    });
    box.appendChild(chips);
    box.appendChild(el('div', { text: '点题号可直接跳去补答；也可以跳过未答题直接交卷。', style: { fontSize: '10px', color: 'var(--text-3)', marginBottom: '7px' } }));
    box.appendChild(el('div', { class: 'confirm-actions', style: { justifyContent: 'flex-end', gap: '4px' } }, [
      el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
      el('button', {
        class: 'btn btn-ghost', text: '去补答',
        style: { border: '1px solid rgba(239,71,111,.4)', color: RED, background: 'rgba(239,71,111,.06)' },
        onClick: () => { mask.remove(); goTo(missing[0]); },
      }),
      el('button', { class: 'btn btn-primary', text: '仍然交卷', onClick: () => { mask.remove(); finishPractice(); } }),
    ]));
    mask.appendChild(box);
    mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
    document.body.appendChild(mask);
  };

  // 顶部进度条（极限紧凑）：左侧题号，右侧对错统计 + 交卷
  view.appendChild(el('div', { style: { marginBottom: '4px' } }, [
    el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '10px', color: 'var(--text-2)', lineHeight: '1.3', marginBottom: '2px' } }, [
      el('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } }, [
        el('span', { text: `${idx + 1} / ${p.questions.length}` }),
        // 题型标签放在进度数字后面（原在题干卡左上角）
        el('span', { text: quiz.typeText(q.type), style: { fontSize: '10px', lineHeight: '1.4', background: 'rgba(74,144,226,.12)', color: BLUE, padding: '0 5px', borderRadius: '4px' } }),
      ]),
      el('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: `✅ ${p.correctCount}  ❌ ${p.answeredCount - p.correctCount}` }),
        el('button', {
          type: 'button', text: '📮 交卷', title: '提前交卷（会提示未作答的题号）',
          style: { padding: '0 6px', fontSize: '10px', lineHeight: '1.6', minHeight: '0', border: '1px solid rgba(74,144,226,.35)', background: 'rgba(74,144,226,.08)', color: BLUE, borderRadius: '5px', cursor: 'pointer' },
          onClick: openSubmitDialog,
        }),
      ]),
    ]),
    progressBar(Math.round((idx + 1) / p.questions.length * 100), true),
  ]));

  // 题干卡（极限紧凑）：题型标签与题干同行，右侧收藏
  const card = el('div', {
    style: { background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', boxShadow: 'var(--shadow)', marginBottom: '4px', display: 'flex', alignItems: 'flex-start', gap: '6px' }
  });
  card.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px', flex: '0 0 auto', marginTop: '1px' } }, [
    q.points && q.points.length ? el('span', { text: q.points[0], style: { fontSize: '10px', lineHeight: '1.3', color: 'var(--text-3)', maxWidth: '56px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }) : null,
  ]));
  const stemCol = el('div', { style: { flex: '1', minWidth: 0, position: 'relative' } });
  const mark = getMark(q.id);
  if (mark && mark.html) {
    // 已有个人标注：显示标注后的题干/材料，并叠加画笔笔迹
    stemCol.appendChild(richNode('div', mark.html, '', { fontSize: '14px', lineHeight: '1.45', color: 'var(--text)' }));
    if (Array.isArray(mark.strokes) && mark.strokes.length) stemCol.appendChild(createMarkOverlay(mark.strokes));
  } else {
    const exCard = extraContentOf(q);
    if (exCard) {
      stemCol.appendChild(el('div', {
        class: 'qz-mat-block', 'data-qz-surface': 'mat:0',
        style: { background: 'rgba(74,144,226,.06)', border: '1px solid rgba(74,144,226,.14)', borderLeft: `3px solid ${BLUE}`, borderRadius: '6px', padding: '4px 7px', marginBottom: '4px', maxHeight: '56vh', overflowY: 'auto', overscrollBehavior: 'contain' }
      }, [
        el('div', { text: exCard.label, style: { fontSize: '10.5px', fontWeight: '700', color: BLUE, marginBottom: '1px' } }),
        richNode('div', exCard.html, exCard.text, { fontSize: '12.5px', lineHeight: '1.5', color: 'var(--text-2)' }),
      ]));
    }
    stemCol.appendChild(richNode('div', q.stemHtml, q.stem, { fontSize: '14px', lineHeight: '1.45', color: 'var(--text)' }));
  }
  card.appendChild(stemCol);
  const draft = getDraft(q.id);
  card.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px', flex: '0 0 auto' } }, [
    el('span', {
      text: '✏️', title: '标注题干 / 材料（画笔、橡皮擦、富文本）',
      style: { fontSize: '13px', lineHeight: '1.3', cursor: 'pointer', opacity: mark ? 1 : .55 },
      onClick: () => openMarkSheet({ question: q, onSaved: () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice }) }),
    }),
    el('span', {
      text: '📝', title: '本题草稿（文字 / 图片 / 画笔，方便与答案对照）',
      style: { fontSize: '13px', lineHeight: '1.3', cursor: 'pointer', opacity: draft ? 1 : .55 },
      onClick: () => openMarkSheet({ question: q, mode: 'draft', onSaved: () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice }) }),
    }),
    el('span', { text: '⭐', title: '收藏本题', style: { fontSize: '14px', lineHeight: '1.3', cursor: 'pointer', opacity: quiz.isFavorite(q.id) ? 1 : .3 }, onClick: () => { toggleFav(q.id); renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice }); } }),
  ]));
  view.appendChild(card);

  // 底部操作按钮：覆盖 .btn 的 44px 最小高度，真正紧凑
  const actBtn = (cls, text, style, onClick) => el('button', {
    class: cls, text,
    style: { padding: '5px 8px', fontSize: '12px', lineHeight: '1.3', minHeight: '0', ...style },
    onClick,
  });
  const actRow = (...btns) => el('div', { style: { display: 'flex', gap: '5px', marginTop: '4px' } }, btns);
  // 「查看答案」按钮统一放到底部导航行的最前面（「上一题」之前），此处只创建不挂载
  let navLeadBtn = null;

  // 背题模式：直接显示答案与解析
  if (isRecite) {
    const refreshAns = () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice });
    view.appendChild(answerBlock(q, null, true, '', refreshAns));
    view.appendChild(actRow(
      actBtn('btn btn-ghost', '😣 忘了', { flex: '1', color: RED }, () => {
        onAnswer(idx, { correct: false, chosen: '', durationMs: 0 });
        nextQuestion();
      }),
      actBtn('btn btn-primary', '😊 记得', { flex: '1' }, () => {
        onAnswer(idx, { correct: true, chosen: '', durationMs: 0 });
        nextQuestion();
      }),
    ));
  } else if (answered) {
    // 做题模式：已作答 → 显示结果与解析
    view.appendChild(answerBlock(q, answered, false, '', () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice })));
  } else {
    // 做题模式：作答区（极限紧凑）
    const answerArea = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
    const startTime = Date.now();

    const submit = (chosen, correct) => {
      onAnswer(idx, { correct, chosen, durationMs: Date.now() - startTime });
      renderPractice(view, { practice: p, go, finishPractice, onAnswer, toggleFav, setPractice });
    };

    const hasAnswerKey = !!(String(q.answer || '').trim() || (q.answerHtml && String(q.answerHtml).trim()));
    if (q.type === 'essay' || q.type === 'blank' || !q.options || !q.options.length || !hasAnswerKey) {
      // 卡片题/简答/填空：做题模式先只看题，点「查看答案」后再对照自评
      if (p.revealIdx === idx) {
        view.appendChild(answerBlock(q, null, true, '对照后自评是否答对', () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice })));
        view.appendChild(actRow(
          actBtn('btn btn-ghost', '❌ 没答对', { flex: '1', color: RED }, () => submit('自评', false)),
          actBtn('btn btn-primary', '✅ 答对了', { flex: '1' }, () => submit('自评', true)),
        ));
      } else {
        navLeadBtn = actBtn('btn btn-primary', '👀 查看答案', { padding: '5px 10px' }, () => {
          p.revealIdx = idx;
          renderPractice(view, { practice: p, go, finishPractice, onAnswer, toggleFav, setPractice });
        });
      }
    } else {
      q.options.forEach(opt => {
        answerArea.appendChild(el('button', {
          style: {
            display: 'flex', alignItems: 'center', gap: '6px', width: '100%', textAlign: 'left',
            padding: '6px 8px', borderRadius: '7px', border: '1px solid var(--border)',
            background: 'var(--card)', cursor: 'pointer', fontSize: '12.5px', lineHeight: '1.4', color: 'var(--text)'
          },
          onClick: () => {
            const chosen = opt.key;
            const correct = normalizeAnswer(q.answer) === chosen;
            submit(chosen, correct);
          }
        }, [
          el('span', { text: opt.key, style: { width: '20px', height: '20px', lineHeight: '20px', textAlign: 'center', borderRadius: '50%', background: 'rgba(74,144,226,.12)', color: BLUE, fontWeight: '700', fontSize: '11px', flexShrink: '0' } }),
          richNode('span', opt.html, opt.text, { flex: '1', minWidth: 0 }),
        ]));
      });
      view.appendChild(answerArea);
    }
  }

  // 底部导航：任何时候都可直接切上一题 / 下一题（无需先作答）；中间放明显的「写草稿」入口；最后一题变「交卷」
  const navDraft = getDraft(q.id);
  view.appendChild(el('div', { style: { display: 'flex', gap: '5px', marginTop: '5px', alignItems: 'center' } }, [
    navLeadBtn,
    el('button', {
      type: 'button', class: 'btn btn-ghost', text: '← 上一题',
      disabled: idx === 0,
      style: { padding: '5px 10px', fontSize: '12px', lineHeight: '1.3', minHeight: '0', opacity: idx === 0 ? '.4' : '1' },
      onClick: () => { if (idx > 0) goTo(idx - 1); },
    }),
    el('button', {
      type: 'button', class: 'btn btn-ghost',
      text: navDraft ? '📝 草稿·已写' : '📝 写草稿',
      title: '跳到下方草稿区直接输入（自动保存）',
      style: { padding: '5px 10px', fontSize: '12px', lineHeight: '1.3', minHeight: '0', color: navDraft ? '#B9791A' : 'var(--text-2)', border: '1px solid rgba(185,121,26,.35)' },
      onClick: () => {
        const box = view.querySelector('.qz-inline-draft [contenteditable=true]');
        if (box) { box.focus(); box.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
        else openMarkSheet({ question: q, mode: 'draft', onSaved: () => renderPractice(view, { practice, go, finishPractice, onAnswer, toggleFav, setPractice }) });
      },
    }),
    el('button', {
      type: 'button', class: 'btn btn-primary', text: isLast ? '📮 交卷' : '下一题 →',
      style: { padding: '5px 11px', fontSize: '12px', lineHeight: '1.3', minHeight: '0', marginLeft: 'auto' },
      onClick: () => { if (isLast) openSubmitDialog(); else goTo(idx + 1); },
    }),
  ]));

  // 底部内联草稿区：直接在此输入，无需弹窗；复用标记工具（含智能 / 智能选择），自动保存
  const inlineDraft = buildInlineDraft(q, () => {
    // 只更新「写草稿」按钮的已写标记，不整页重绘（避免打断输入）
    const draftBtn = view.querySelector('.qz-inline-draft')?.previousElementSibling?.querySelector('button[title^="跳到下方草稿区"]');
    if (draftBtn && !getDraft(q.id)) draftBtn.textContent = '📝 写草稿';
    else if (draftBtn && getDraft(q.id) && draftBtn.textContent === '📝 写草稿') draftBtn.textContent = '📝 草稿·已写';
  });
  inlineDraftAbort = inlineDraft.destroy;
  view.appendChild(inlineDraft.node);

  function nextQuestion() {
    if (idx >= p.questions.length - 1) { openSubmitDialog(); return; }
    goTo(idx + 1);
  }
}

function normalizeAnswer(a) {
  if (Array.isArray(a)) return a.slice().sort().join(',');
  return String(a || '').trim().toUpperCase();
}

function answerBlock(q, answered, showAnswerOnly, tip = '', refreshAns = null) {
  const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });

  if (answered) {
    const correct = answered.correct;
    // 极紧凑：对错、用时、你的答案、正确答案、全站正确率尽量并到同一行
    wrap.appendChild(el('div', {
      style: {
        background: correct ? 'rgba(46,158,91,.08)' : 'rgba(239,71,111,.08)',
        border: `1px solid ${correct ? GREEN : RED}`, borderRadius: '6px', padding: '3px 6px',
        display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: '8px', rowGap: '1px', lineHeight: '1.4',
      }
    }, [
      el('span', { text: correct ? '✅ 回答正确' : '❌ 回答错误', style: { fontWeight: '700', color: correct ? GREEN : RED, fontSize: '11.5px', lineHeight: '1.4', flex: '0 0 auto' } }),
      answered.durationMs != null ? el('span', { text: `⏱ ${(answered.durationMs / 1000).toFixed(1)} 秒`, style: { fontSize: '10px', color: 'var(--text-2)', lineHeight: '1.4', flex: '0 0 auto' } }) : null,
      !correct && answered.chosen ? el('span', { text: `你的答案：${answered.chosen}`, style: { fontSize: '11px', lineHeight: '1.4', color: RED, flex: '0 0 auto' } }) : null,
      el('span', { style: { fontSize: '11px', lineHeight: '1.4', color: GREEN, display: 'inline-flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px', maxWidth: '100%', flex: '0 1 auto', minWidth: 0 } }, [
        el('span', { text: '正确答案：' }),
        richNode('span', q.answerHtml, q.answer || '见解析', { fontSize: '11px', lineHeight: '1.4', color: GREEN, display: 'inline-block', verticalAlign: 'top' }),
      ]),
      typeof q.correctRate === 'number' && q.correctRate > 0 ? el('span', { text: `全站正确率 ${q.correctRate}%`, style: { fontSize: '10px', color: 'var(--text-3)', lineHeight: '1.4', marginLeft: 'auto', flex: '0 0 auto' } }) : null,
    ]));
  } else if (showAnswerOnly) {
    wrap.appendChild(el('div', {
      style: { background: 'rgba(74,144,226,.06)', border: '1px dashed rgba(74,144,226,.4)', borderRadius: '6px', padding: '5px 7px' }
    }, [
      el('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', marginBottom: '1px' } }, [
        el('span', { text: q.source === 'card' ? '💡 解释' : '📖 参考答案', style: { fontWeight: '700', color: BLUE, fontSize: '11px', lineHeight: '1.35', flex: '0 0 auto' } }),
        tip ? el('span', { text: tip, style: { fontSize: '10px', color: 'var(--text-3)' } }) : null,
      ]),
      richNode('div', q.answerHtml, q.answer || '（暂无参考答案）', { fontSize: '12.5px', lineHeight: '1.45' }),
    ]));
  }

  // 解析：只要有解析就显示；卡片题的答案即解释（上面已完整展示），避免重复
  const cardDup = q.source === 'card' && q.answer === q.analysis;
  const hasAnalysis = !!(q.analysis || (q.analysisHtml && String(q.analysisHtml).trim()));
  if (hasAnalysis && !cardDup) {
    wrap.appendChild(infoCard('💡 解析', q.analysis, q.analysisHtml));
  }
  // 考点
  if (q.points && q.points.length) {
    wrap.appendChild(el('div', { style: { background: 'var(--card)', borderRadius: '6px', padding: '5px 7px' } }, [
      el('div', { text: '🏷 考点', style: { fontSize: '10.5px', fontWeight: '700', color: 'var(--text-2)', marginBottom: '2px' } }),
      el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } }, q.points.map(pt => el('span', { text: pt, style: { fontSize: '10px', background: 'rgba(245,166,35,.12)', color: '#B9791A', padding: '0 4px', borderRadius: '4px' } }))),
    ]));
  }
  // 本题草稿（与答案对照）
  const dft = getDraft(q.id);
  if (dft && (dft.html || (Array.isArray(dft.strokes) && dft.strokes.length))) {
    const dftBox = el('div', { style: { position: 'relative', background: 'rgba(245,166,35,.07)', border: '1px solid rgba(245,166,35,.28)', borderRadius: '6px', padding: '5px 7px' } }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '2px' } }, [
        el('span', { text: '📝 我的草稿', style: { fontSize: '10.5px', fontWeight: '700', color: '#B9791A' } }),
        refreshAns ? el('span', {
          text: '编辑', title: '编辑草稿',
          style: { fontSize: '10px', color: BLUE, cursor: 'pointer', marginLeft: 'auto' },
          onClick: () => openMarkSheet({ question: q, mode: 'draft', onSaved: refreshAns }),
        }) : null,
      ]),
    ]);
    if (dft.html) dftBox.appendChild(richNode('div', dft.html, '', { fontSize: '12px', lineHeight: '1.5', color: 'var(--text-2)' }));
    if (Array.isArray(dft.strokes) && dft.strokes.length) dftBox.appendChild(createMarkOverlay(dft.strokes));
    wrap.appendChild(dftBox);
  }
  // 题目来源
  if (q.sourceName) {
    wrap.appendChild(el('div', { text: '题目来源：' + q.sourceName, style: { fontSize: '10px', color: 'var(--text-3)', padding: '0 2px' } }));
  }
  return wrap;
}

function infoCard(title, text, html) {
  return el('div', { style: { background: 'var(--card)', borderRadius: '6px', padding: '5px 7px' } }, [
    el('div', { text: title, style: { fontSize: '10.5px', fontWeight: '700', color: 'var(--text-2)', marginBottom: '1px' } }),
    richNode('div', html, text, { fontSize: '12px', lineHeight: '1.45' }),
  ]);
}

// ============================================================
// 成绩页
// ============================================================
function renderResult(view, last, onHome, onRetry) {
  const total = last.questions.length;
  const correct = last.correctCount;
  const wrong = total - correct;
  const accuracy = total ? Math.round(correct / total * 100) : 0;

  // 顶部成绩：图标、标题、得分、正确率与统计 chip 全部并到同一行（窄屏自动换行）
  view.appendChild(el('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: '6px',
      background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', boxShadow: 'var(--shadow)', marginBottom: '6px',
    }
  }, [
    el('span', { text: accuracy >= 80 ? '🎉' : accuracy >= 60 ? '👍' : '💪', style: { fontSize: '18px', lineHeight: '1' } }),
    el('span', { text: '本组练习完成', style: { fontSize: '12px', fontWeight: '700' } }),
    el('span', { text: `${correct} / ${total}`, style: { fontSize: '16px', fontWeight: '800', color: BLUE } }),
    el('span', { text: `正确率 ${accuracy}%`, style: { fontSize: '11px', color: 'var(--text-2)' } }),
    statChip('答对', String(correct), GREEN),
    statChip('答错', String(wrong), RED),
    statChip('题数', String(total), BLUE),
  ]));

  // 逐题回顾
  view.appendChild(sectionTitle('逐题回顾'));
  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
  last.questions.forEach((q, i) => {
    const a = last.answers[i];
    const ok = a && a.correct;
    list.appendChild(el('details', {
      style: { background: 'var(--card)', borderRadius: '8px', padding: '5px 8px', boxShadow: 'var(--shadow)' }
    }, [
      el('summary', { style: { cursor: 'pointer', fontSize: '12px', lineHeight: '1.4', display: 'flex', alignItems: 'center', gap: '5px' } }, [
        el('span', { text: ok ? '✅' : '❌' }),
        el('span', { text: `${i + 1}. ${stemText(q).slice(0, 24)}${stemText(q).length > 24 ? '…' : ''}`, style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
      ]),
      el('div', { style: { marginTop: '5px' } }, [
        richNode('div', q.stemHtml, q.stem, { fontSize: '12px', lineHeight: '1.45', marginBottom: '4px' }),
        answerBlock(q, a || { correct: false, chosen: '' }, !a),
      ]),
    ]));
  });
  view.appendChild(list);

  view.appendChild(el('div', { style: { display: 'flex', gap: '6px', margin: '8px 0 4px' } }, [
    el('button', { class: 'btn btn-ghost', text: '返回首页', style: { flex: '1', minHeight: '0', padding: '5px 8px', fontSize: '12px', lineHeight: '1.4' }, onClick: onHome }),
    el('button', { class: 'btn btn-primary', text: '再练一组', style: { flex: '1', minHeight: '0', padding: '5px 8px', fontSize: '12px', lineHeight: '1.4' }, onClick: onRetry }),
  ]));
}

// ============================================================
// 错题本 / 收藏（共用列表）
// ============================================================
function renderWrong(view, { go, startPractice, refresh }) {
  renderQuestionList(view, {
    title: '❗ 我的错题', go, startPractice, refresh,
    questions: quiz.getWrongQuestions(),
    emptyText: '还没有错题，答错的题会自动收集到这里',
    actionLabel: '错题重练', action: () => openSettingsSheet(null, quiz.getWrongQuestions(), startPractice, { title: '❌ 错题重练', onlyWrong: true }),
  });
}

function renderFav(view, { go, startPractice, refresh }) {
  const fav = new Set(quiz.getFavorites());
  const questions = quiz.getAllQuestions().filter(q => fav.has(q.id));
  renderQuestionList(view, {
    title: '⭐ 我的收藏', go, startPractice, refresh,
    questions,
    emptyText: '答题时点右上角 ⭐ 即可收藏题目',
    actionLabel: '收藏练习', action: () => openSettingsSheet(null, questions, startPractice, { title: '⭐ 收藏练习', onlyFavorites: true }),
  });
}

// ============================================================
// 错题数据报告：总览 / 分类标签 / 难度分布圆环 / 推荐整理 top5
// ============================================================
function renderWrongReport(view, { go, startPractice }) {
  pageTitle().textContent = '错题数据报告';
  const allWrong = quiz.getWrongQuestions();
  const mastery = quiz.getAllMastery();
  const stats = quiz.getStats();
  const folders = quiz.getFolders();
  const rootFolders = folders.filter(f => !f.parentId);

  // 分类标签：优先题库顶层分类（有错题的），没有分类时按考点首段分组
  const cats = [{ key: 'all', name: '全部', match: () => true }];
  if (rootFolders.length) {
    rootFolders.forEach(f => {
      const ids = new Set(quiz.getQuestionsInFolder(f.id, true).map(q => q.id));
      if (allWrong.some(q => ids.has(q.id))) cats.push({ key: 'f:' + f.id, name: f.name, match: q => ids.has(q.id) });
    });
  } else {
    const seg = p => String(p || '').split(/[-–—_/·：:]/)[0].trim();
    const names = [];
    allWrong.forEach(q => (q.points || []).forEach(p => { const s = seg(p); if (s && !names.includes(s)) names.push(s); }));
    names.forEach(n => cats.push({ key: 'p:' + n, name: n, match: q => (q.points || []).some(p => seg(p) === n) }));
  }
  if (!cats.some(c => c.key === wrongReportCat)) wrongReportCat = 'all';
  const curCat = cats.find(c => c.key === wrongReportCat) || cats[0];
  const wrongs = allWrong.filter(curCat.match);

  // 上次整理距今（无记录显示 —）
  const lastOrg = quiz.getWrongOrganizedAt ? quiz.getWrongOrganizedAt() : '';
  let daysSinceOrg = null;
  if (lastOrg) {
    const t = new Date(lastOrg).getTime();
    if (!isNaN(t)) daysSinceOrg = Math.max(0, Math.floor((Date.now() - t) / 86400000));
  }

  const statCol = (label, num, unit) => el('div', { style: { display: 'inline-flex', alignItems: 'baseline', gap: '2px', padding: '1px 7px', borderRadius: '999px', background: 'rgba(255,255,255,.18)', whiteSpace: 'nowrap' } }, [
    el('span', { text: String(num), style: { fontSize: '15px', fontWeight: '800', lineHeight: '1.2', fontVariantNumeric: 'tabular-nums' } }),
    unit ? el('span', { text: unit, style: { fontSize: '10px', opacity: '.9' } }) : null,
    el('span', { text: label, style: { fontSize: '10px', opacity: '.9', marginLeft: '2px' } }),
  ]);

  // 顶部蓝色总览卡（极紧凑）：返回 + 标题 + 三项统计同一行
  view.appendChild(el('div', {
    style: {
      background: 'linear-gradient(135deg,#4A9BFF 0%,#2F72E4 100%)', borderRadius: '10px', padding: '6px 9px',
      color: '#fff', marginBottom: '6px', boxShadow: '0 4px 12px rgba(61,139,255,.22)',
    }
  }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
      el('button', {
        type: 'button', text: '‹', title: '返回错题本',
        style: { background: 'rgba(255,255,255,.2)', border: 'none', color: '#fff', width: '22px', height: '22px', borderRadius: '50%', fontSize: '16px', lineHeight: '1', cursor: 'pointer', padding: '0', flex: '0 0 auto' },
        onClick: () => go('wrong'),
      }),
      el('span', { text: '错题数据报告', style: { fontSize: '13px', fontWeight: '700', letterSpacing: '.3px', flex: '0 0 auto' } }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', marginLeft: 'auto' } }, [
        statCol('总错题', allWrong.length, '道'),
        statCol('顽固错题', stats.stubborn || 0, '道'),
        daysSinceOrg == null ? statCol('距上次整理', '—', '') : statCol('距上次整理', daysSinceOrg, '天'),
      ]),
    ]),
  ]));

  // 分类标签（横向滚动胶囊）
  view.appendChild(el('div', { style: { display: 'flex', gap: '5px', overflowX: 'auto', padding: '0 2px 5px', marginBottom: '0' } },
    cats.map(c => el('button', {
      type: 'button', text: c.name,
      style: {
        flex: '0 0 auto', padding: '2px 10px', fontSize: '11px', borderRadius: '999px', minHeight: '0', border: 'none', lineHeight: '1.6',
        background: wrongReportCat === c.key ? BLUE : 'var(--card)', color: wrongReportCat === c.key ? '#fff' : 'var(--text-2)',
        fontWeight: wrongReportCat === c.key ? '700' : '500', boxShadow: '0 1px 4px rgba(0,0,0,.06)', cursor: 'pointer',
      },
      onClick: () => { wrongReportCat = c.key; go('wrongReport'); },
    }))
  ));

  if (!wrongs.length) {
    view.appendChild(emptyBox('该分类下暂无错题，继续保持～'));
    return;
  }

  // 难度分布：按个人正确率分档（简单 ≥70% / 一般 40%–70% / 困难 <40%）
  const diffOf = (q) => {
    const mm = mastery[q.id] || {};
    const c = mm.correctCount || 0, w = mm.wrongCount || 0;
    const acc = (c + w) > 0 ? c / (c + w) : 0;
    return acc >= 0.7 ? 'easy' : acc >= 0.4 ? 'mid' : 'hard';
  };
  const counts = { easy: 0, mid: 0, hard: 0 };
  wrongs.forEach(q => { counts[diffOf(q)]++; });
  const total = wrongs.length;
  const buckets = [
    { k: 'easy', name: '简单', desc: '正确率 70% 以上', short: '≥70%', color: '#2EC4B6' },
    { k: 'mid', name: '一般', desc: '正确率 40%–70%', short: '40%–70%', color: '#4A90E2' },
    { k: 'hard', name: '困难', desc: '正确率 40% 以下', short: '<40%', color: '#F5A623' },
  ].map(b => ({ ...b, n: counts[b.k], pct: total ? Math.round(counts[b.k] / total * 100) : 0 }));

  // 圆环（SVG 描边分段 + 段内百分比）——极紧凑尺寸
  const donut = el('div', { style: { width: '44px', height: '44px', flex: '0 0 auto' } });
  donut.innerHTML = (() => {
    const C = 2 * Math.PI * 38;
    let off = 0;
    const segs = buckets.map(b => {
      const frac = total ? b.n / total : 0;
      if (frac <= 0) return '';
      const len = frac * C;
      const html = `<circle cx="60" cy="60" r="38" fill="none" stroke="${b.color}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" fill-opacity="1" transform="rotate(-90 60 60)" />`;
      const midAng = ((off + len / 2) / C) * Math.PI * 2 - Math.PI / 2;
      const tx = 60 + 38 * Math.cos(midAng), ty = 60 + 38 * Math.sin(midAng);
      const txt = frac >= 0.09 ? `<text x="${tx.toFixed(1)}" y="${(ty + 7).toFixed(1)}" text-anchor="middle" font-size="22" font-weight="700" fill="#fff">${Math.round(frac * 100)}%</text>` : '';
      off += len;
      return html + txt;
    }).join('');
    return `<svg viewBox="0 0 120 120" width="44" height="44" style="display:block">`
      + `<circle cx="60" cy="60" r="38" fill="none" stroke="rgba(74,144,226,.12)" stroke-width="22" />`
      + segs + `</svg>`;
  })();

  // 标题、圆环与三档图例尽量并到同一行（窄屏自动换行），整体压小；档位区间与占比见悬停提示
  view.appendChild(el('div', {
    style: { background: 'var(--card)', borderRadius: '8px', padding: '4px 7px', marginBottom: '5px', boxShadow: 'var(--shadow)' }
  }, [
    el('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '3px 6px' } }, [
      el('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '11px', fontWeight: '700', color: 'var(--text)', flex: '0 0 auto', lineHeight: '1.3' } }, [
        el('span', { text: '📊', style: { fontSize: '11px' } }), el('span', { text: '难度分布' }),
      ]),
      donut,
      ...buckets.map(b => el('div', {
        title: `${b.name}：${b.desc}，${b.n} 道（${b.pct}%）`,
        style: { display: 'inline-flex', alignItems: 'baseline', gap: '2px', lineHeight: '1.35', whiteSpace: 'nowrap', flex: '0 0 auto' },
      }, [
        el('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: b.color, flex: '0 0 auto', alignSelf: 'center' } }),
        el('span', { text: b.name, style: { fontSize: '11px', fontWeight: '700', color: 'var(--text)' } }),
        el('span', { style: { fontSize: '11px', fontWeight: '700', color: BLUE } }, [
          el('span', { text: String(b.n) }),
          el('span', { text: '道', style: { fontSize: '9px', fontWeight: '500', color: 'var(--text-2)', marginLeft: '1px' } }),
        ]),
      ])),
    ]),
  ]));

  // 推荐整理 top5：按考点聚合（错题量多优先，其次简单题占比高）
  const groups = new Map();
  wrongs.forEach(q => {
    const name = (q.points && q.points[0]) ? String(q.points[0]).trim() : '未归类考点';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(q);
  });
  const top = [...groups.entries()].map(([name, qs]) => {
    const easyN = qs.filter(q => diffOf(q) === 'easy').length;
    return { name, qs, n: qs.length, easyPct: qs.length ? Math.round(easyN / qs.length * 100) : 0 };
  }).sort((a, b) => b.n - a.n || b.easyPct - a.easyPct).slice(0, 5);

  const goReview = (qs) => openSettingsSheet(null, qs.slice(), startPractice, {
    title: '📌 考点错题复习', onlyWrong: true, pool: qs.slice(),
  });

  const topCard = el('div', {
    style: { background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', marginBottom: '6px', boxShadow: 'var(--shadow)' }
  }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', fontWeight: '700', color: 'var(--text)', marginBottom: '2px' } }, [
      el('span', { text: '👍', style: { fontSize: '13px' } }), el('span', { text: '推荐整理 top5' }),
      el('span', { text: '*优先复习错题多、简单题占比高的考点', style: { fontSize: '9.5px', fontWeight: '400', color: 'var(--text-3)', marginLeft: '2px', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
    ]),
  ]);
  top.forEach(it => {
    topCard.appendChild(el('div', { style: { background: 'var(--bg)', borderRadius: '7px', padding: '3px 6px', marginBottom: '3px', display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } }, [
      el('span', { text: it.name, title: it.name, style: { fontSize: '11.5px', fontWeight: '700', color: 'var(--text)', flex: '1', minWidth: '70px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '1.4' } }),
      el('span', { style: { fontSize: '10.5px', color: 'var(--text-2)', whiteSpace: 'nowrap', flex: '0 0 auto' } }, [
        el('b', { text: String(it.n), style: { color: BLUE, fontSize: '11.5px' } }),
        el('span', { text: ' 道错题' }),
      ]),
      el('span', { style: { fontSize: '10.5px', color: 'var(--text-2)', whiteSpace: 'nowrap', flex: '0 0 auto' } }, [
        el('b', { text: it.easyPct + '%', style: { color: BLUE, fontSize: '11.5px' } }),
        el('span', { text: ' 简单题' }),
      ]),
      el('button', {
        type: 'button', class: 'btn btn-sm btn-primary', text: '去复习',
        style: { padding: '1px 10px', borderRadius: '999px', fontSize: '10.5px', minHeight: '0', height: '20px', lineHeight: '1.2', fontWeight: '700', flex: '0 0 auto' },
        onClick: () => goReview(it.qs),
      }),
    ]));
  });
  view.appendChild(topCard);
}

function renderQuestionList(view, { title, go, startPractice, questions, emptyText, actionLabel, action, refresh }) {
  pageTitle().textContent = title;
  const stats = quiz.getStats();
  const isFavList = title.includes('收藏');
  const isWrongList = title.includes('错题');
  const selected = isFavList ? favSelected : wrongSelected;
  if (!questions.length) { selected.clear(); view.appendChild(emptyBox(emptyText)); return; }
  const curIds = new Set(questions.map(q => q.id));
  for (const id of [...selected]) if (!curIds.has(id)) selected.delete(id);

  // 顶部一行：错题统计 chip（或总数）+ 右侧操作按钮
  const head = el('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' } });
  if (isWrongList) {
    head.appendChild(statChip('总错题', questions.length + ' 道', RED));
    head.appendChild(statChip('顽固错题', stats.stubborn + ' 道', ORANGE));
    head.appendChild(statChip('距上次', stats.daysSinceLast == null ? '—' : stats.daysSinceLast + ' 天', BLUE));
  } else {
    head.appendChild(el('span', { text: `共 ${questions.length} 道`, style: { fontSize: '11px', color: 'var(--text-3)' } }));
  }
  head.appendChild(el('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '4px' } }, [
    (() => {
      const sb = el('button', {
        class: 'btn btn-sm btn-ghost', text: '⇅ 排序',
        title: '按大小 / 数量 / 创建时间' + (isFavList ? ' / 收藏时间' : '') + ' 升序或降序排列',
        style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
        onClick: () => openQuestionListSortDialog(refresh, isFavList),
      });
      return sb;
    })(),
    isWrongList ? el('button', {
      class: 'btn btn-sm btn-ghost', text: '⚙️ 移除方式',
      title: '设置错题移除方式：答对自动移出 / 答对后仍保留（手动移出）',
      style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
      onClick: () => openWrongRemoveSettingDialog(refresh),
    }) : null,
    isWrongList ? el('button', {
      class: 'btn btn-sm btn-ghost', text: '📊 错题报告',
      title: '错题数据报告：总错题/顽固错题/距上次整理、分类难度分布与推荐整理考点',
      style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
      onClick: () => go('wrongReport'),
    }) : null,
    el('button', {
      class: 'btn btn-sm btn-ghost', text: isWrongList ? '📤 导出错题' : '📤 导出收藏',
      style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
      onClick: () => openQuestionExportDialog({
        questions,
        title: isWrongList ? '📤 导出错题' : '📤 导出收藏',
        filenameBase: isWrongList ? '刷题中心_错题' : '刷题中心_收藏',
        docTitle: isWrongList ? '❗ 我的错题' : '⭐ 我的收藏',
        emptyTip: isWrongList ? '还没有错题可导出' : '还没有收藏题可导出',
      }),
    }),
    el('button', {
      class: 'btn btn-sm btn-primary', text: actionLabel,
      style: { minHeight: '0', padding: '3px 9px', fontSize: '11px', lineHeight: '1.5' },
      onClick: action,
    }),
  ]));
  view.appendChild(head);

  // 批量管理条：收藏 / 错题列表均支持（勾选题目行与分类行左侧复选框，分类勾选联动全部子孙题目）
  if (isFavList || isWrongList) {
    const selCount = questions.filter(q => selected.has(q.id)).length;
    const pickedQs = () => questions.filter(q => selected.has(q.id));
    const actions = [
      { text: '全选', color: BLUE, onClick: () => { questions.forEach(q => selected.add(q.id)); refresh(); } },
      { text: '全不选', color: BLUE, onClick: () => { selected.clear(); refresh(); } },
    ];
    if (isWrongList) {
      actions.push({
        text: `移出错题${selCount ? `（${selCount}）` : ''}`, color: RED, disabled: selCount === 0,
        onClick: async () => {
          const list = pickedQs();
          if (!list.length) { toastError('请先勾选要移出的错题'); return; }
          if (!await confirmBox({ title: '批量移出错题', message: `确定将选中的 ${list.length} 道题移出错题本吗？\n\n之后再次答错会自动回到错题本。`, confirmText: '移出', danger: true })) return;
          let n = 0;
          list.forEach(q => { if (quiz.removeWrongQuestion(q.id)) n++; });
          selected.clear();
          toastSuccess(`已移出 ${n} 道错题`);
          refresh();
        },
      }, {
        text: `收藏${selCount ? `（${selCount}）` : ''}`, color: BLUE, disabled: selCount === 0,
        onClick: () => {
          const list = pickedQs();
          if (!list.length) { toastError('请先勾选要收藏的题目'); return; }
          let n = 0;
          list.forEach(q => { if (!quiz.isFavorite(q.id)) { quiz.toggleFavorite(q.id); n++; } });
          toastSuccess(n ? `已收藏 ${n} 道题目` : '所选题目均已在收藏中');
          refresh();
        },
      }, {
        text: `删除题目${selCount ? `（${selCount}）` : ''}`, color: RED, disabled: selCount === 0,
        onClick: async () => {
          const list = pickedQs();
          const manualPicked = list.filter(q => q.source !== 'card');
          if (!list.length) { toastError('请先勾选要删除的题目'); return; }
          if (!manualPicked.length) { toastError('所选都是卡片题，不能从题库删除，可点「移出错题」'); return; }
          if (!await confirmBox({
            title: '批量删除题目',
            message: `确定删除选中的 ${manualPicked.length} 道题目吗？${list.length > manualPicked.length ? `\n\n（另有 ${list.length - manualPicked.length} 道卡片题会跳过，可用「移出错题」处理）` : ''}\n\n会移到回收站，30 天内可恢复。`,
            confirmText: '删除', danger: true,
          })) return;
          quiz.deleteQuestionsSmart(manualPicked.map(q => q.id));
          selected.clear();
          toastSuccess(`已删除 ${manualPicked.length} 道题目，可在回收站恢复`);
          refresh();
        },
      });
    } else {
      actions.push({
        text: `🗑 删除${selCount ? `（${selCount}）` : ''}`, color: RED, disabled: selCount === 0,
        onClick: async () => {
          const list = pickedQs();
          if (!list.length) { toastError('请先勾选要删除的收藏'); return; }
          if (!await confirmBox({
            title: '删除收藏',
            message: `确定删除选中的 ${list.length} 道收藏吗？\n\n会移到回收站，30 天内可恢复。`,
            confirmText: '删除', danger: true,
          })) return;
          list.forEach(q => quiz.removeFavorite(q.id, { toRecycle: true, question: q }));
          selected.clear();
          toastSuccess(`已删除 ${list.length} 道收藏，可在回收站恢复`);
          refresh();
        },
      });
    }
    view.appendChild(batchBar(selCount, questions.length, actions));
  }

  // 按分类层级分组（与首页「分类练习」同一棵树）：文件夹行可展收，题目缩进归属其分类并标出完整分类路径
  quiz.ensureFoldersFromQuestions();
  const folders = quiz.getFolders();
  const folderById = new Map(folders.map(f => [f.id, f]));
  const tasks = store.getTasks();
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const m = quiz.getAllMastery();
  const wrongAtMap = quiz.getWrongAtMap();
  const orderedQuestions = questions;
  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } });

  const folderRow = (node, depth) => {
    const open = !qlistCollapsed.has(node.key);
    const rowKids = [];
    if (isFavList || isWrongList) {
      const picked = node.qs.filter(q => selected.has(q.id)).length;
      const all = node.qs.length > 0 && picked === node.qs.length;
      const fcb = el('input', { type: 'checkbox', title: '勾选/取消本分类及全部子分类题目', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
      fcb.checked = all;
      fcb.indeterminate = picked > 0 && !all;
      fcb.disabled = node.qs.length === 0;
      fcb.addEventListener('click', (e) => e.stopPropagation());
      fcb.addEventListener('change', () => {
        if (all) node.qs.forEach(q => selected.delete(q.id));
        else node.qs.forEach(q => selected.add(q.id));
        refresh();
      });
      rowKids.push(fcb);
    }
    return el('div', {
      style: {
        background: 'var(--card)', borderRadius: '6px', padding: '1px 6px',
        boxShadow: 'var(--shadow)', cursor: 'pointer', border: '1px solid transparent',
        display: 'flex', alignItems: 'center', gap: '4px', lineHeight: '1.25',
        marginLeft: (depth * 8) + 'px',
      },
      onClick: () => {
        qlistCollapsed.has(node.key) ? qlistCollapsed.delete(node.key) : qlistCollapsed.add(node.key);
        refresh();
      },
      onMouseEnter: (e) => { e.currentTarget.style.borderColor = BLUE; },
      onMouseLeave: (e) => { e.currentTarget.style.borderColor = 'transparent'; },
    }, [
      ...rowKids,
      el('span', { text: open ? '▾' : '▸', title: open ? '收起本分类' : '展开本分类', style: { fontSize: '9px', color: 'var(--text-2)', flex: '0 0 auto', width: '9px', textAlign: 'center', lineHeight: '1' } }),
      el('span', { text: node.icon || '📁', style: { fontSize: '11px', flex: '0 0 auto', lineHeight: '1' } }),
      el('span', { text: node.name, style: { fontWeight: '600', fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1', minWidth: 0 } }),
      el('span', { text: `${node.qs.length} 道`, style: { fontSize: '10px', color: 'var(--text-2)', flex: '0 0 auto' } }),
    ]);
  };

  const questionRow = (q, depth) => {
    const mm = m[q.id] || {};
    const path = folderPathOfQuestion(q, folderById, taskById);
    const pathText = path.length ? path.join(' / ') : '未分类';
    const rowKids = [];
    if (isFavList || isWrongList) {
      const on = selected.has(q.id);
      const qcb = el('input', { type: 'checkbox', title: '勾选题目', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
      qcb.checked = on;
      qcb.addEventListener('click', (e) => e.stopPropagation());
      qcb.addEventListener('change', () => {
        if (qcb.checked) selected.add(q.id); else selected.delete(q.id);
        refresh();
      });
      rowKids.push(qcb);
    }
    return el('div', {
      style: {
        background: 'var(--card)', borderRadius: '8px', padding: '5px 8px', boxShadow: 'var(--shadow)',
        display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, marginLeft: (depth * 8) + 'px',
      },
      onClick: () => startPractice({ pool: [q], single: true, settings: { count: 1 } }),
    }, [
      ...rowKids,
      el('span', { text: stemText(q).slice(0, 80) + (stemText(q).length > 80 ? '…' : ''), style: { fontSize: '12px', lineHeight: '1.4', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
      el('span', { text: '📁 ' + pathText, title: '所属分类：' + pathText, style: { fontSize: '10px', color: BLUE, background: 'rgba(74,144,226,.08)', padding: '0 4px', borderRadius: '4px', flex: '0 1 auto', maxWidth: '112px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
      el('span', { text: `错 ${mm.wrongCount || 0} 次`, style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto', whiteSpace: 'nowrap' } }),
      el('span', { text: `对 ${mm.correctCount || 0} 次`, style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto', whiteSpace: 'nowrap' } }),
      (() => {
        const favAt = quiz.getFavoriteAt(q.id);
        if (favAt) return el('span', {
          text: `收藏于 ${fmtDateTimeSec(favAt)}`,
          title: `收藏时间：${fmtDateTimeSec(favAt)}`,
          style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto', whiteSpace: 'nowrap' },
        });
        const wAt = isWrongList ? (wrongAtMap[q.id] || mm.lastWrongAt || '') : '';
        if (wAt) return el('span', {
          text: `答错于 ${fmtDateTimeSec(wAt)}`,
          title: `最近答错时间：${fmtDateTimeSec(wAt)}`,
          style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto', whiteSpace: 'nowrap' },
        });
        return null;
      })(),
      isWrongList ? el('button', {
        class: 'btn btn-sm btn-ghost', text: '移出',
        title: '从错题本移出（手动移除；再次答错会自动回到错题本）',
        style: { padding: '1px 6px', fontSize: '10px', lineHeight: '1.4', minHeight: '0', borderRadius: '5px', color: RED, background: 'rgba(239,71,111,.08)', flex: '0 0 auto' },
        onClick: (e) => {
          e.stopPropagation();
          if (quiz.removeWrongQuestion(q.id)) { toastSuccess('已移出错题本'); refresh(); }
          else toastError('这道题不在错题本中');
        },
      }) : null,
    ]);
  };

  const renderNode = (node, depth) => {
    list.appendChild(folderRow(node, depth));
    if (qlistCollapsed.has(node.key)) return;
    (node.children || []).forEach(k => renderNode(k, depth + 1));
    (node.own || []).forEach(q => list.appendChild(questionRow(q, depth + 1)));
  };

  // 手动录入题：按分类树（kg_quiz_folders）
  const manualQs = orderedQuestions.filter(q => q.source !== 'card');
  if (manualQs.length) {
    const byParent = new Map();
    folders.forEach(f => {
      const p = f.parentId && folderById.has(f.parentId) && f.parentId !== f.id ? f.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(f);
    });
    const sortF = arr => arr.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh'));
    const ownBy = new Map();
    const unfiled = [];
    manualQs.forEach(q => {
      if (q.folderId && folderById.has(q.folderId)) {
        if (!ownBy.has(q.folderId)) ownBy.set(q.folderId, []);
        ownBy.get(q.folderId).push(q);
      } else unfiled.push(q);
    });
    const build = (f) => {
      const kids = sortF(byParent.get(f.id) || []).filter(x => x.id !== f.id).map(build).filter(Boolean);
      const own = ownBy.get(f.id) || [];
      const qs = own.concat(...kids.map(k => k.qs));
      if (!qs.length) return null;
      return { key: 'm:' + f.id, name: f.name, icon: f.icon || '📁', own, qs, children: kids };
    };
    const roots = sortF(byParent.get(null) || []).map(build).filter(Boolean);
    sortTreeByScope(roots, qlistSort, qlistSortScope, m);
    roots.forEach(n => renderNode(n, 0));
    if (unfiled.length) renderNode({ key: 'm:__none__', name: '未分类', icon: '📂', own: unfiled, qs: unfiled, children: [] }, 0);
  }

  // 卡片题：按卡片文件夹树（kg_tasks）
  const cardQs = orderedQuestions.filter(q => q.source === 'card');
  if (cardQs.length) {
    const byParent = new Map();
    tasks.forEach(t => {
      const p = t.parentId && taskById.has(t.parentId) && t.parentId !== t.id ? t.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(t);
    });
    const sortT = arr => arr.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name || '').localeCompare(b.name || '', 'zh'));
    const ownBy = new Map();
    const unfiled = [];
    cardQs.forEach(q => {
      if (q.folderId && taskById.has(q.folderId)) {
        if (!ownBy.has(q.folderId)) ownBy.set(q.folderId, []);
        ownBy.get(q.folderId).push(q);
      } else unfiled.push(q);
    });
    const build = (t) => {
      const kids = sortT(byParent.get(t.id) || []).filter(x => x.id !== t.id).map(build).filter(Boolean);
      const own = ownBy.get(t.id) || [];
      const qs = own.concat(...kids.map(k => k.qs));
      if (!qs.length) return null;
      return { key: 'c:' + t.id, name: t.name || '未命名文件夹', icon: '📁', own, qs, children: kids };
    };
    const roots = sortT(byParent.get(null) || []).map(build).filter(Boolean);
    sortTreeByScope(roots, qlistSort, qlistSortScope, m);
    roots.forEach(n => renderNode(n, 0));
    if (unfiled.length) renderNode({ key: 'c:__none__', name: manualQs.length ? '未分类（卡片题）' : '未分类', icon: '📂', own: unfiled, qs: unfiled, children: [] }, 0);
  }

  view.appendChild(list);
}

// ============================================================
// 练习历史
// ============================================================
function historyMetric(s, key) {
  if (key === 'size') return s.durationMs || 0;
  if (key === 'count') return s.total || 0;
  const t = new Date(s.finishedAt || s.startedAt || 0).getTime();
  return isNaN(t) ? 0 : t;
}
function sortHistorySessions(list, mode) {
  if (!mode || mode === 'default') return list.slice().reverse();
  const { key, dir } = questionSortModeInfo(mode);
  return list.slice().sort((a, b) => {
    const d = (historyMetric(a, key) - historyMetric(b, key)) * dir;
    if (d) return d;
    const ta = new Date(a.finishedAt || a.startedAt || 0).getTime() || 0;
    const tb = new Date(b.finishedAt || b.startedAt || 0).getTime() || 0;
    return tb - ta;
  });
}
function renderHistory(view, { go, refresh }) {
  pageTitle().textContent = '🕘 练习历史';
  const sessions = sortHistorySessions(quiz.getSessions(), historySort);
  if (!sessions.length) { historySelected.clear(); view.appendChild(emptyBox('还没有练习记录，完成一组练习后会显示在这里')); return; }
  const curIds = new Set(sessions.map(s => s.id));
  for (const id of [...historySelected]) if (!curIds.has(id)) historySelected.delete(id);
  // 顶部一行：记录数 + 排序 / 导出 CSV / 清空按钮
  view.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', flexWrap: 'wrap' } }, [
    el('span', { text: `共 ${sessions.length} 组`, style: { fontSize: '11px', color: 'var(--text-3)' } }),
    el('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '⇅ 排序',
        title: '按大小（用时）/ 数量（题数）/ 创建时间（完成时间）升序或降序排列',
        style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
        onClick: () => openHistorySortDialog(refresh),
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📤 导出历史',
        style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '6px' },
        onClick: () => exportHistoryCsv(sessions),
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '清空记录',
        style: { minHeight: '0', padding: '3px 7px', fontSize: '11px', lineHeight: '1.5', color: RED },
        onClick: async () => {
          if (await confirmBox({ title: '清空记录', message: '将清空所有练习记录、错题与掌握度（题目保留），确定吗？', confirmText: '清空', danger: true })) {
            quiz.clearRecords(); go('home'); toastSuccess('已清空');
          }
        }
      }),
    ]),
  ]));
  // 批量操作条：全选 / 全不选 / 删除所选记录
  const selCount = sessions.filter(s => historySelected.has(s.id)).length;
  view.appendChild(batchBar(selCount, sessions.length, [
    { text: '全选', color: BLUE, onClick: () => { sessions.forEach(s => historySelected.add(s.id)); refresh(); } },
    { text: '全不选', color: BLUE, onClick: () => { historySelected.clear(); refresh(); } },
    {
      text: `🗑 删除所选${selCount ? `（${selCount}）` : ''}`, color: RED, disabled: selCount === 0,
      onClick: async () => {
        if (!selCount) { toastError('请先勾选要删除的记录'); return; }
        if (!await confirmBox({ title: '删除练习记录', message: `确定删除选中的 ${selCount} 条练习记录吗？\n\n只删除历史会话记录，不影响题目与错题统计。`, confirmText: '删除', danger: true })) return;
        const n = quiz.deleteSessions([...historySelected]);
        historySelected.clear();
        toastSuccess(`已删除 ${n} 条练习记录`);
        refresh();
      },
    },
  ]));
  // 每条记录单行：勾选 + 模式 + 用时/正确率/时间 + 得分（窄屏自动换行）
  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
  sessions.forEach(s => {
    const acc = s.total ? Math.round(s.correct / s.total * 100) : 0;
    const dur = s.durationMs ? Math.round(s.durationMs / 60000) : 0;
    const cb = el('input', { type: 'checkbox', title: '勾选这条记录', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
    cb.checked = historySelected.has(s.id);
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) historySelected.add(s.id); else historySelected.delete(s.id);
      refresh();
    });
    list.appendChild(el('div', {
      style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 6px', background: 'var(--card)', borderRadius: '8px', padding: '5px 8px', boxShadow: 'var(--shadow)', cursor: 'pointer' },
      onClick: () => {
        if (historySelected.has(s.id)) historySelected.delete(s.id); else historySelected.add(s.id);
        refresh();
      },
    }, [
      cb,
      el('span', { text: s.mode === 'recite' ? '📖 背题练习' : '📝 做题练习', style: { fontWeight: '600', fontSize: '12px', flex: '0 0 auto' } }),
      el('span', { text: fmtTime(s.finishedAt || s.startedAt), style: { fontSize: '10px', color: 'var(--text-3)' } }),
      el('span', { text: `正确率 ${acc}%`, style: { fontSize: '10px', color: 'var(--text-3)' } }),
      el('span', { text: `用时 ${dur} 分钟`, style: { fontSize: '10px', color: 'var(--text-3)' } }),
      el('span', { text: `${s.correct}/${s.total}`, style: { fontWeight: '700', fontSize: '12px', marginLeft: 'auto', color: acc >= 60 ? GREEN : RED } }),
    ]));
  });
  view.appendChild(list);
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ============================================================
// 用户报告
// ============================================================
function renderReport(view, { go }) {
  pageTitle().textContent = '📊 用户报告';
  const st = quiz.getStats();
  const hours = Math.floor(st.totalMs / 3600000);
  const mins = Math.floor((st.totalMs % 3600000) / 60000);

  // 标题、生成时间与 6 个统计 chip 合并到同一流式行（尽量一行放下，窄屏自动换行）
  view.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px', marginBottom: '6px' } }, [
    el('span', { text: '学习概览', style: { fontSize: '14px', fontWeight: '700' } }),
    el('span', { text: st.lastAt ? `生成时间：${fmtTime(st.lastAt)}` : '暂无数据', style: { fontSize: '10px', color: 'var(--text-3)', marginRight: '2px' } }),
    el('span', { style: { fontSize: '12px', fontWeight: '700', color: BLUE } }, [
      el('span', { text: st.answered + ' ' }),
      el('span', { text: '道 答题量', style: { fontSize: '10px', fontWeight: '500', color: 'var(--text-2)' } }),
    ]),
    reportCard('正确率', st.accuracy + '%', GREEN),
    reportCard('练习天数', st.practiceDays + ' 天', ORANGE),
    reportCard('练习组数', st.sessionCount + ' 组', '#9B6DD6'),
    reportCard('顽固错题', st.stubborn + ' 道', RED),
    reportCard('答题时长', `${hours}时${mins}分`, '#4A90E2'),
  ]));

  // 正确率趋势图
  view.appendChild(sectionTitle('正确率趋势（近 10 组）'));
  view.appendChild(trendChart(st.trend));

  // 最易错题 Top5
  const top = Array.from(st.wrongByQ.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length) {
    view.appendChild(sectionTitle('易错题 Top 5'));
    const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } });
    top.forEach(([qid, n], i) => {
      const q = quiz.getQuestion(qid) || quiz.getCardQuestion(qid.replace(/^card:/, ''));
      list.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--card)', borderRadius: '7px', padding: '4px 8px' } }, [
        el('span', { text: String(i + 1), style: { width: '18px', height: '18px', lineHeight: '18px', textAlign: 'center', borderRadius: '50%', background: 'rgba(239,71,111,.12)', color: RED, fontSize: '10px', fontWeight: '700', flex: '0 0 auto' } }),
        el('span', { text: (q ? q.stem : qid).slice(0, 28), style: { flex: '1', fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
        el('span', { text: `错 ${n} 次`, style: { fontSize: '10.5px', color: RED, flex: '0 0 auto' } }),
      ]));
    });
    view.appendChild(list);
  }
}

function reportCard(label, value, color) {
  return el('div', {
    style: {
      display: 'inline-flex', alignItems: 'center', gap: '3px',
      background: 'var(--card)', borderRadius: '6px', padding: '2px 7px',
      boxShadow: 'var(--shadow)', whiteSpace: 'nowrap',
    }
  }, [
    el('span', { text: value, style: { fontSize: '11.5px', fontWeight: '700', color } }),
    el('span', { text: label, style: { fontSize: '10px', color: 'var(--text-2)' } }),
  ]);
}

function trendChart(trend) {
  const wrap = el('div', { style: { background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', boxShadow: 'var(--shadow)' } });
  if (!trend.length) {
    wrap.appendChild(el('div', { text: '完成练习后这里会显示正确率趋势', style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '11px', padding: '6px 0' } }));
    return wrap;
  }
  const W = 320, H = 86, pad = 12;
  const pts = trend.map((t, i) => {
    const x = pad + (trend.length === 1 ? (W - 2 * pad) / 2 : i * (W - 2 * pad) / (trend.length - 1));
    const y = H - pad - (t.accuracy / 100) * (H - 2 * pad);
    return { x, y, t };
  });
  const line = pts.map(p => `${p.x},${p.y}`).join(' ');
  const area = `${pad},${H - pad} ${line} ${W - pad},${H - pad}`;
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none">
    <line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="rgba(0,0,0,.1)"/>
    <line x1="${pad}" y1="${pad}" x2="${W - pad}" y2="${pad}" stroke="rgba(0,0,0,.06)" stroke-dasharray="4 4"/>
    <polygon points="${area}" fill="rgba(74,144,226,.12)"/>
    <polyline points="${line}" fill="none" stroke="${BLUE}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${pts.map(p => `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="#fff" stroke="${BLUE}" stroke-width="2"><title>${p.t.accuracy}% · ${p.t.total}题</title></circle>`).join('')}
  </svg>`;
  wrap.appendChild(el('div', { innerHTML: svg }));
  wrap.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--text-3)', marginTop: '4px' } }, [
    el('span', { text: trend[0].at ? trend[0].at.slice(5, 10) : '' }),
    el('span', { text: trend[trend.length - 1].at ? trend[trend.length - 1].at.slice(5, 10) : '' }),
  ]));
  return wrap;
}

// ============================================================
// 分类树：无限嵌套，可新建/重命名/删除/移入
// ============================================================
// 打开分类选择器：onPick(folderId|null)；allowNew 时可就地新建子分类；excludeId 用于移动时排除自身及后代
function openFolderPicker({ title = '选择分类', folderId = null, onPick, allowNew = true, excludeId = null, excludeIds = [] }) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, alignItems: 'flex-start', padding: '0 20px 20px' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '92%', maxHeight: '100%', overflowY: 'auto', borderRadius: '0 0 14px 14px', paddingTop: '0' } });
  let picked = folderId;

  const header = el('div', { style: {
    position: 'sticky', top: '0', zIndex: '3', background: 'var(--card)',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    margin: '0 -14px 8px', padding: '8px 14px', borderBottom: '1px solid var(--border, rgba(0,0,0,.1))',
  } }, [
    el('h3', { text: title, style: { margin: '0', fontSize: '14px' } }),
    el('button', { class: 'btn btn-sm btn-ghost', text: '✕', style: { padding: '2px 8px' }, onClick: () => mask.remove() }),
  ]);
  box.appendChild(header);

  const treeBox = el('div', { style: { border: '1px solid var(--border)', borderRadius: '8px', padding: '4px', maxHeight: '46vh', overflowY: 'auto', marginBottom: '8px' } });
  box.appendChild(treeBox);
  const paint = () => {
    clear(treeBox);
    const folders = quiz.getFolders();
    const excluded = new Set();
    if (excludeId) quiz.folderWithDescendants(excludeId).forEach(x => excluded.add(x));
    excludeIds.forEach(id => { if (id) quiz.folderWithDescendants(id).forEach(x => excluded.add(x)); });
    // 未分类
    const row = (label, id, depth, disabled) => el('div', {
      text: `${'　'.repeat(depth)}${depth ? '└ ' : ''}${label}`,
      style: {
        padding: '5px 6px', borderRadius: '6px', cursor: disabled ? 'not-allowed' : 'pointer', fontSize: '12px',
        background: picked === id ? 'rgba(74,144,226,.14)' : 'transparent',
        color: disabled ? 'var(--text-3)' : (picked === id ? BLUE : 'var(--text)'),
        opacity: disabled ? '.5' : '1',
      },
      onClick: () => { if (disabled) return; picked = id; paint(); },
    });
    treeBox.appendChild(row('（未分类）', null, 0, false));
    const walk = (parentId, depth) => {
      folders.filter(f => (f.parentId || null) === parentId && !excluded.has(f.id))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
        .forEach(f => {
          treeBox.appendChild(row('📁 ' + f.name, f.id, depth, false));
          walk(f.id, depth + 1);
        });
    };
    walk(null, 0);
  };
  paint();

  if (allowNew) {
    const newIn = el('input', { type: 'text', placeholder: '新建子分类名称（建在当前选中之下）', style: { width: '100%', padding: '5px 7px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', outline: 'none', marginBottom: '8px' } });
    box.appendChild(newIn);
    box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginBottom: '8px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '＋ 新建分类', style: { fontSize: '11px', color: BLUE }, onClick: () => {
        const name = newIn.value.trim();
        if (!name) { toastError('请输入分类名称'); return; }
        const f = quiz.saveFolder({ name, parentId: picked });
        newIn.value = ''; picked = f.id; paint(); toastSuccess('分类已新建');
      } }),
    ]));
  }

  box.appendChild(el('div', { class: 'confirm-actions', style: { marginTop: '2px' } }, [
    el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
    el('button', { class: 'btn btn-primary', text: '确定', onClick: () => { onPick(picked); mask.remove(); } }),
  ]));
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

// 新建/重命名分类弹窗
function openFolderEditor(folder, refresh) {
  const isEdit = !!folder && !folder._newChild;
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', width: '92%' } });
  box.appendChild(el('h3', { text: isEdit ? '✏️ 重命名分类' : '＋ 新建分类', style: { marginTop: '0' } }));
  const nameIn = el('input', { type: 'text', placeholder: '分类名称', value: isEdit ? folder.name : '', style: { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px', outline: 'none', marginBottom: '10px' } });
  box.appendChild(nameIn);

  let parentId = folder ? (folder.parentId || null) : null;
  let parentFolder = folder ? quiz.getFolders().find(f => f.id === folder.parentId) : null;
  const parentLbl = el('div', { text: parentFolder ? `上级：${quiz.folderPath(parentId).join(' / ')}` : '上级：（顶层）', style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px' } });
  box.appendChild(parentLbl);
  box.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '10px' } }, [
    el('button', { class: 'btn btn-sm btn-ghost', text: parentFolder ? '更改上级…' : '选择上级…', style: { fontSize: '11px', color: BLUE }, onClick: () => {
      openFolderPicker({
        title: '选择上级分类', folderId: parentId, allowNew: false, excludeId: isEdit ? folder.id : null,
        onPick: (id) => {
          parentId = id;
          parentFolder = id ? quiz.getFolders().find(f => f.id === id) : null;
          parentLbl.textContent = parentFolder ? `上级：${quiz.folderPath(id).join(' / ')}` : '上级：（顶层）';
        },
      });
    } }),
    parentFolder ? el('button', { class: 'btn btn-sm btn-ghost', text: '设为顶层', style: { fontSize: '11px' }, onClick: () => { parentId = null; parentFolder = null; parentLbl.textContent = '上级：（顶层）'; } }) : null,
  ]));

  box.appendChild(el('div', { class: 'confirm-actions' }, [
    el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
    el('button', { class: 'btn btn-primary', text: '保存', onClick: () => {
      const name = nameIn.value.trim();
      if (!name) { toastError('请输入分类名称'); return; }
      if (isEdit) { quiz.renameFolder(folder.id, name); quiz.moveFolder(folder.id, parentId); toastSuccess('已更新'); }
      else { quiz.saveFolder({ name, parentId }); toastSuccess('分类已新建'); }
      mask.remove(); refresh();
    } }),
  ]));
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}

// ============================================================
// 题目录入 / 管理
// ============================================================
function renderManage(view, { go, refresh }) {
  pageTitle().textContent = '📝 题目管理';
  const manual = quiz.getManualQuestions();
  const manualIds = new Set(manual.map(q => q.id));
  for (const id of [...manageSelected]) if (!manualIds.has(id)) manageSelected.delete(id);

  // 紧凑按钮：与出题设置弹窗的 optStyle 观感一致（圆角7px / 1.5px边框 / 5px内边距）
  const manageBtnStyle = (primary) => ({
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: '100%', minWidth: '0', padding: '4px 4px', borderRadius: '7px', fontSize: '11px', lineHeight: '1.35',
    border: `1.5px solid ${primary ? BLUE : 'var(--border, rgba(0,0,0,.15))'}`,
    background: primary ? 'rgba(74,144,226,.12)' : 'var(--bg)',
    color: primary ? BLUE : 'var(--text)', fontWeight: '600',
    whiteSpace: 'nowrap', boxSizing: 'border-box', textAlign: 'center', height: 'auto',
  });
  view.appendChild(el('div', { style: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(86px, 1fr))',
    gap: '5px', marginBottom: '6px',
  } }, [
    el('button', { class: 'btn btn-sm', text: '➕ 手动录入', style: manageBtnStyle(true), onClick: () => openQuestionEditor(null, refresh) }),
    el('button', { class: 'btn btn-sm', text: '📋 批量录入', style: manageBtnStyle(true), onClick: () => openBatchEditor(refresh) }),
    el('button', {
      class: 'btn btn-sm', text: '📄 试卷导入',
      title: '导入 PDF / Word / Excel / 图片试卷：识别题目、匹配答案并预览后批量导入',
      style: manageBtnStyle(true),
      onClick: () => openQuizImportModal({
        examMode: true,
        pickFolder: (cb) => openFolderPicker({
          title: '选择试卷导入位置', allowNew: true,
          onPick: (id) => {
            const f = id ? quiz.getFolders().find(x => x.id === id) : null;
            cb(id, f ? f.name : '');
          },
        }),
        onDone: () => refresh(),
      }),
    }),
    el('button', { class: 'btn btn-sm', text: `🗂 分类管理${folderMgrOpen ? ' ▾' : ' ▸'}`, style: manageBtnStyle(folderMgrOpen), onClick: () => { folderMgrOpen = !folderMgrOpen; folderMgrTarget = null; refresh(); } }),
    el('button', { class: 'btn btn-sm', text: '卡片加入', style: manageBtnStyle(false), onClick: () => toastSuccess('现有卡片已自动纳入题库，无需重复加入') }),
    el('button', { class: 'btn btn-sm', text: '🧰 富文本', title: '富文本编辑窗口：与卡片编辑同一套工具栏，编辑后复制粘贴到录入框', style: manageBtnStyle(false), onClick: () => openRichEditorWindow({}) }),
    el('button', { class: 'btn btn-sm', text: '＋ 分类', style: manageBtnStyle(false), onClick: () => openFolderEditor(null, refresh) }),
    el('button', { class: 'btn btn-sm', text: '⇅ 排序', title: '按大小 / 数量 / 创建时间升序或降序排列分类与题目', style: manageBtnStyle(false), onClick: () => openManageSortDialog(refresh) }),
    el('button', { class: 'btn btn-sm', text: '📤 导出题本', title: '选择导出内容/格式/路径（PDF / Markdown）', style: manageBtnStyle(false), onClick: () => exportFullQuestionBook() }),
  ]));

  // 说明收成一行，点击展开/收起，默认收起
  const tip = el('div', {
    text: '手动录入支持单选/多选/判断/填空/简答，题干/选项/答案/解析支持粘贴图片与带格式文字（字段旁 📥 可选带格式/纯文本粘贴；右上「🧰 富文本」可直接用卡片工具栏排版后复制粘贴）；现有卡片会自动作为「简答题」纳入题库（正文=题干，解释=解析，带格式内容原样保留）。',
    style: { fontSize: '10px', color: 'var(--text-3)', lineHeight: '1.5', display: 'none', margin: '2px 0 6px' },
  });
  const tipArrow = el('span', { text: '▸', style: { fontSize: '11px' } });
  view.appendChild(el('div', {
    style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', marginBottom: '6px' },
    onClick: () => {
      const open = tip.style.display === 'none';
      tip.style.display = open ? 'block' : 'none';
      tipArrow.textContent = open ? '▾' : '▸';
    },
  }, [tipArrow, el('span', { text: '说明', style: { fontSize: '10px', color: 'var(--text-3)' } })]));
  view.appendChild(tip);

  quiz.ensureFoldersFromQuestions(); // 旧 folderName 懒迁移成分类节点
  quiz.cleanEmptiedFolders(); // 删空但残留的分类一并进回收站
  const folders = quiz.getFolders();
  const manageMastery = quiz.getAllMastery();
  // 题目管理排序：与「分类练习排序」一致，只排所选范围（默认最外层）的直属下一层，更深层保持原顺序
  const sortManageFolders = (arr, levelKey = 'root') => {
    const base = arr.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    if (!manageSort || manageSort === 'default') return base;
    const want = levelKey === 'root' ? 'root' : 'm:' + levelKey;
    if ((manageSortScope || 'root') !== want) return base;
    const { key, dir } = questionSortModeInfo(manageSort);
    const metric = (f) => {
      const fqs = quiz.getQuestionsInFolder(f.id, true);
      if (key === 'name') return 0;
      if (key === 'size') return fqs.reduce((s, q) => s + questionSize(q), 0);
      if (key === 'count') return fqs.length;
      if (key === 'fav') return 0;
      const times = [f.createdAt, ...fqs.map(q => q.createdAt)].filter(Boolean)
        .map(t => new Date(t).getTime()).filter(n => !isNaN(n));
      return times.length ? Math.max(...times) : 0;
    };
    return base.sort((a, b) => {
      const d = key === 'name'
        ? a.name.localeCompare(b.name, 'zh') * dir
        : (metric(a) - metric(b)) * dir;
      if (d) return d;
      return a.name.localeCompare(b.name, 'zh');
    });
  };
  // 分类的直属题目：只有把排序范围选到这个分类时才排序，更深/其它分类保持原顺序
  const sortManageOwnQuestions = (folderId) => {
    const list = quiz.getQuestionsInFolder(folderId, false);
    if (!manageSort || manageSort === 'default') return list;
    if ((manageSortScope || 'root') !== 'm:' + folderId) return list;
    return sortQuestionsByMode(list, manageSort, manageMastery);
  };
  const unfiled = quiz.getUnfiledQuestions();
  if (iconPickerFolderId && !folders.some(f => f.id === iconPickerFolderId)) iconPickerFolderId = null;

  // ---------- 分类管理：内联展开面板（非弹窗） ----------
  if (folderMgrOpen) {
    const selected = folderMgrSelected;
    [...selected].forEach(id => { if (!folders.some(f => f.id === id)) selected.delete(id); });

    const panel = el('div', { style: {
      border: '1px solid var(--border, rgba(0,0,0,.14))', borderBottom: 'none', borderRadius: '8px 8px 0 0',
      background: 'var(--card)', padding: '6px 8px 3px', marginBottom: '0', boxShadow: 'var(--shadow)',
    } });
    const countLbl = el('span', { id: 'folder-mgr-count', text: `已选 ${selected.size} 个`, style: { fontSize: '10px', color: 'var(--text-3)' } });
    // 与「分类管理」字样同字号的小按钮，带浅底色
    const actBtn = (text, color, bg, onClick) => el('button', {
      class: 'btn btn-sm btn-ghost', text,
      style: { padding: '1px 5px', fontSize: '11px', lineHeight: '1.4', color, border: 'none', background: bg, borderRadius: '5px', fontWeight: '400', minHeight: '0' },
      onClick,
    });
    panel.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flexWrap: 'wrap', marginBottom: '4px' } }, [
      el('span', { text: '🗂 分类管理', style: { fontSize: '11px', fontWeight: '600' } }),
      countLbl,
      actBtn('全选', 'var(--text-2)', 'var(--bg)', () => {
        if (!folders.length) { toastError('还没有分类，请先新建分类'); return; }
        folders.forEach(f => selected.add(f.id)); refresh();
      }),
      actBtn('全不选', 'var(--text-2)', 'var(--bg)', () => { selected.clear(); folderMgrTarget = null; refresh(); }),
      actBtn('合并选中至…', BLUE, 'rgba(74,144,226,.12)', () => {
        if (!selected.size) { toastError('请先勾选要合并的分类'); return; }
        folderMgrTarget = folderMgrTarget === 'merge' ? null : 'merge'; refresh();
      }),
      actBtn('移动到…', BLUE, 'rgba(74,144,226,.12)', () => {
        if (!selected.size) { toastError('请先勾选要移动的分类'); return; }
        folderMgrTarget = folderMgrTarget === 'move' ? null : 'move'; refresh();
      }),
      actBtn('设为顶层', 'var(--text-2)', 'var(--bg)', () => {
        if (!selected.size) { toastError('请先勾选分类'); return; }
        const n = quiz.moveFolders([...selected], null);
        toastSuccess(`已设 ${n} 个为顶层`); selected.clear(); folderMgrTarget = null; refresh();
      }),
      actBtn('删除选中', RED, 'rgba(239,71,111,.10)', async () => {
        if (!selected.size) { toastError('请先勾选要删除的分类'); return; }
        if (await confirmBox({ title: '批量删除分类', message: `确定删除选中的 ${selected.size} 个分类及其所有子分类吗？其中的题目会移到未分类。\n\n删除的分类会移到回收站，30 天内可恢复。`, confirmText: '删除', danger: true })) {
          const n = quiz.deleteFolders([...selected]);
          toastSuccess(`已删除 ${n} 个分类`); selected.clear(); folderMgrTarget = null; refresh();
        }
      }),
      el('span', {
        text: folders.length ? '点下方分类行高亮选中（可多选，再点取消）' : '还没有分类，请先点上方「＋ 分类」新建',
        style: { fontSize: '10px', color: 'var(--text-3)', marginLeft: 'auto' },
      }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '收起', style: { padding: '0 4px', fontSize: '11px', lineHeight: '1.4', color: 'var(--text-3)', minHeight: '0' }, onClick: () => { folderMgrOpen = false; folderMgrTarget = null; refresh(); } }),
    ]));

    // 面板内就地选目标（合并/移动），不再弹窗
    if (folderMgrTarget) {
      const mode = folderMgrTarget;
      const excluded = new Set();
      [...selected].forEach(id => { quiz.folderWithDescendants(id).forEach(x => excluded.add(x)); });
      const pick = el('div', { style: { background: 'var(--bg)', borderRadius: '6px', padding: '5px 7px', marginBottom: '6px', border: '1px dashed var(--border, rgba(0,0,0,.18))' } });
      pick.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '3px' } }, [
        el('span', { text: mode === 'merge' ? `选择合并目标（${selected.size} 个分类合并过去）：` : `选择移动位置（${selected.size} 个分类）：`, style: { fontSize: '11px', color: BLUE, fontWeight: '600' } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '1px 6px', fontSize: '11px' }, onClick: () => { folderMgrTarget = null; refresh(); } }),
      ]));
      const walkPick = (parentId, depth) => {
        folders.filter(f => (f.parentId || null) === parentId).sort((a, b) => a.name.localeCompare(b.name, 'zh')).forEach(f => {
          const disabled = excluded.has(f.id);
          pick.appendChild(el('div', {
            title: disabled ? '已选中或其子分类，不能作为目标' : '点击选为目标',
            style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '2px 3px', paddingLeft: (3 + depth * 12) + 'px', fontSize: '11px', borderRadius: '4px', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? '0.45' : '1' },
            onClick: disabled ? undefined : () => {
              const n = mode === 'merge' ? quiz.mergeFolders([...selected], f.id) : quiz.moveFolders([...selected], f.id);
              toastSuccess(mode === 'merge' ? `已合并 ${n} 个分类` : `已移动 ${n} 个分类`);
              selected.clear(); folderMgrTarget = null; refresh();
            },
          }, [
            el('span', { text: f.icon || '📁', style: { fontSize: '11px' } }),
            el('span', { text: f.name, style: { flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          ]));
          walkPick(f.id, depth + 1);
        });
      };
      walkPick(null, 0);
      if (!folders.length) pick.appendChild(el('div', { text: '还没有分类，请先点上方「＋ 分类」新建', style: { fontSize: '11px', color: 'var(--text-3)', padding: '4px 2px' } }));
      if (mode === 'move') {
        pick.appendChild(el('div', { style: { borderTop: '1px solid var(--border, rgba(0,0,0,.08))', marginTop: '4px', paddingTop: '4px' } }, [
          el('div', { text: '☰ 移到顶层（作为顶级分类）', style: { fontSize: '11px', cursor: 'pointer', padding: '2px 3px' }, onClick: () => {
            const n = quiz.moveFolders([...selected], null);
            toastSuccess(`已移动 ${n} 个分类到顶层`); selected.clear(); folderMgrTarget = null; refresh();
          } }),
        ]));
      }
      panel.appendChild(pick);
    }

    view.appendChild(panel);
  }

  if (!manual.length && !folders.length) {
    view.appendChild(emptyBox('还没有题目，点上方录入或新建分类'));
    return;
  }

  const miniBtn = (text, color, onClick, title) => el('button', {
    class: 'btn btn-sm btn-ghost', text, title: title || text,
    style: { padding: '0 5px', fontSize: '10px', borderRadius: '4px', color, flex: '0 0 auto', lineHeight: '1.5', minHeight: '0' }, onClick,
  });
  const typeText = (q) => quiz.typeText(q.type, true);

  // 题目行：勾选 + 题干 + 编辑/移入/删除
  const questionRow = (q) => {
    const cb = el('input', { type: 'checkbox', title: '勾选题目（可用于批量删除）', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
    cb.checked = manageSelected.has(q.id);
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) manageSelected.add(q.id); else manageSelected.delete(q.id);
      refresh();
    });
    return el('div', { title: typeText(q), style: {
      display: 'flex', alignItems: 'center', gap: '5px',
      padding: '3px 2px', borderBottom: '1px solid var(--border, rgba(0,0,0,.08))',
    } }, [
      cb,
      el('span', { text: stemText(q).slice(0, 32) + (stemText(q).length > 32 ? '…' : ''), style: { fontSize: '11px', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' } }),
      el('span', { text: typeText(q), style: { fontSize: '10px', color: BLUE, background: 'rgba(74,144,226,.10)', borderRadius: '4px', padding: '0 4px', flex: '0 0 auto', lineHeight: '1.5' } }),
      miniBtn('编辑', 'var(--text-2)', () => openQuestionEditor(q, refresh)),
      miniBtn('移入', BLUE, () => openFolderPicker({
        title: '移入分类', folderId: q.folderId, allowNew: true,
        onPick: (id) => { quiz.moveQuestionToFolder(q.id, id); toastSuccess('已移动'); refresh(); },
      })),
      miniBtn('删除', RED, async () => {
        if (await confirmBox({ title: '删除题目', message: '确定删除这道题吗？\n\n会移到回收站，30 天内可恢复。', confirmText: '删除', danger: true })) {
          quiz.deleteQuestionsSmart([q.id]); toastSuccess('已删除'); refresh();
        }
      }),
    ]);
  };

  // 批量操作条：全选 / 全不选 / 删除所选（分类行勾选联动全部子孙分类与题目）
  const manageSelCount = manual.filter(q => manageSelected.has(q.id)).length;
  view.appendChild(batchBar(manageSelCount, manual.length, [
    { text: '全选', color: BLUE, onClick: () => { manual.forEach(q => manageSelected.add(q.id)); refresh(); } },
    { text: '全不选', color: BLUE, onClick: () => { manageSelected.clear(); refresh(); } },
    {
      text: `🗑 删除所选${manageSelCount ? `（${manageSelCount}）` : ''}`, color: RED, disabled: manageSelCount === 0,
      onClick: async () => {
        const picked = manual.filter(q => manageSelected.has(q.id));
        if (!picked.length) { toastError('请先勾选要删除的题目'); return; }
        if (!await confirmBox({ title: '批量删除题目', message: `确定删除选中的 ${picked.length} 道题目吗？\n\n会移到回收站，30 天内可恢复。`, confirmText: '删除', danger: true })) return;
        quiz.deleteQuestionsSmart(picked.map(q => q.id));
        manageSelected.clear();
        toastSuccess(`已删除 ${picked.length} 道题目，可在回收站恢复`);
        refresh();
      },
    },
  ]));

  const root = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '0' } });

  // 分类行右侧图标：批量录入 / 新建子分类 / 折叠 / 新增题目 / 换图标 / 重命名 / 删除 / 展开收起全部
  const FOLDER_ICONS = ['📁', '📚', '📖', '📕', '📗', '📘', '🎯', '🧩', '🔖', '⭐'];
  const iconBtn = (emoji, title, onClick) => miniBtn(emoji, 'var(--text-2)', (e) => { e.stopPropagation(); onClick(); }, title);

  // 递归渲染一个分类节点（含其子分类与题目）
  const renderFolder = (folder, depth) => {
    const node = el('div', { style: { paddingLeft: (depth * 10) + 'px' } });
    const open = folderOpen.has(folder.id);
    const toolsOpen = folderToolsOpen.has(folder.id);
    const kids = sortManageFolders(folders.filter(f => (f.parentId || null) === folder.id), folder.id);
    const qs = quiz.getQuestionsInFolder(folder.id, true);
    const fcb = el('input', { type: 'checkbox', title: '勾选/取消本分类及全部子分类的题目', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: qs.length ? 'pointer' : 'not-allowed' } });
    const fPicked = qs.filter(q => manageSelected.has(q.id)).length;
    fcb.checked = qs.length > 0 && fPicked === qs.length;
    fcb.indeterminate = fPicked > 0 && fPicked < qs.length;
    fcb.disabled = qs.length === 0;
    fcb.addEventListener('click', (e) => e.stopPropagation());
    fcb.addEventListener('change', () => {
      if (fcb.checked) qs.forEach(q => manageSelected.add(q.id)); else qs.forEach(q => manageSelected.delete(q.id));
      refresh();
    });
    const nameSpan = el('span', { text: folder.name, style: { fontSize: '11px', fontWeight: '600', flex: '1', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: folderMgrOpen && folderMgrSelected.has(folder.id) ? BLUE : 'var(--text)' } });
    const header = el('div', { style: {
      display: 'flex', alignItems: 'center', gap: '4px', padding: '3px 2px', flexWrap: 'wrap',
      cursor: 'pointer', borderBottom: '1px solid var(--border, rgba(0,0,0,.08))', borderRadius: '5px',
      background: folderMgrOpen && folderMgrSelected.has(folder.id) ? 'rgba(74,144,226,.14)' : 'transparent',
      boxShadow: folderMgrOpen && folderMgrSelected.has(folder.id) ? `inset 0 0 0 1.5px ${BLUE}` : 'none',
    }, onClick: () => {
      if (folderMgrOpen) {
        folderMgrSelected.has(folder.id) ? folderMgrSelected.delete(folder.id) : folderMgrSelected.add(folder.id);
        const on = folderMgrSelected.has(folder.id);
        header.style.background = on ? 'rgba(74,144,226,.14)' : 'transparent';
        header.style.boxShadow = on ? `inset 0 0 0 1.5px ${BLUE}` : 'none';
        nameSpan.style.color = on ? BLUE : 'var(--text)';
        const cl = document.getElementById('folder-mgr-count');
        if (cl) cl.textContent = `已选 ${folderMgrSelected.size} 个`;
        return;
      }
      folderOpen.has(folder.id) ? folderOpen.delete(folder.id) : folderOpen.add(folder.id); refresh();
    }     }, [
      fcb,
      el('span', { text: open ? '▾' : '▸', title: '展开/收起', style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto', padding: '0 2px' }, onClick: (e) => { e.stopPropagation(); folderOpen.has(folder.id) ? folderOpen.delete(folder.id) : folderOpen.add(folder.id); refresh(); } }),
      el('span', { text: folder.icon || '📁', style: { fontSize: '12px', flex: '0 0 auto' } }),
      nameSpan,
      el('span', { text: `${qs.length}`, style: { fontSize: '10px', color: 'var(--text-3)', flex: '0 0 auto' } }),
      ...(toolsOpen ? [
      iconBtn('📋', '批量录入到本分类', () => openBatchEditor(refresh, folder)),
      iconBtn('📁', '新建子分类', () => openFolderEditor({ name: '', parentId: folder.id, _newChild: true }, refresh)),
      iconBtn('⊖', '折叠本分类', () => { folderOpen.delete(folder.id); refresh(); }),
      iconBtn('📄', '在本分类新增题目', () => openQuestionEditor(null, refresh, folder)),
      iconBtn('⇄', '合并至……', () => openFolderPicker({
        title: `将「${folder.name}」合并至…`, allowNew: false, folderId: folder.parentId || null, excludeId: folder.id,
        onPick: async (id) => {
          const targetName = id ? (quiz.getFolders().find(f => f.id === id) || {}).name : '未分类';
          if (await confirmBox({ title: '合并分类', message: `确定把「${folder.name}」合并至「${targetName}」吗？该分类会被删除，其题目与子分类会转入目标。`, confirmText: '合并', danger: true })) {
            quiz.mergeFolders([folder.id], id);
            toastSuccess('已合并'); refresh();
          }
        },
      })),
      iconBtn('🎨', '更换分类图标', () => {
        iconPickerFolderId = iconPickerFolderId === folder.id ? null : folder.id;
        refresh();
      }),
      iconBtn('✏️', '重命名/改上级', () => openFolderEditor(folder, refresh)),
      iconBtn('🗑', '删除分类', async () => {
        if (await confirmBox({ title: '删除分类', message: `确定删除「${folder.name}」及其所有子分类吗？其中的题目会移到未分类。\n\n删除的分类会移到回收站，30 天内可恢复。`, confirmText: '删除', danger: true })) {
          quiz.deleteFolder(folder.id); toastSuccess('已删除分类'); refresh();
        }
      }),
      ] : []),
      iconBtn(toolsOpen ? '‹' : '›', toolsOpen ? '收起工具' : '展开工具', () => {
        if (toolsOpen) {
          folderToolsOpen.delete(folder.id);
          if (iconPickerFolderId === folder.id) iconPickerFolderId = null;
        } else folderToolsOpen.add(folder.id);
        refresh();
      }),
    ]);
    node.appendChild(header);
    // 图标选择列表：当前图标高亮，点选即换
    if (toolsOpen && iconPickerFolderId === folder.id) {
      const curIcon = folder.icon || '📁';
      const picker = el('div', {
        style: {
          display: 'flex', flexWrap: 'wrap', gap: '3px', alignItems: 'center',
          padding: '4px 4px 5px', paddingLeft: ((depth + 1) * 10) + 'px',
          borderBottom: '1px solid var(--border, rgba(0,0,0,.08))', background: 'var(--bg)',
        },
        onClick: (e) => e.stopPropagation(),
      });
      picker.appendChild(el('span', { text: '图标：', style: { fontSize: '10px', color: 'var(--text-3)', marginRight: '2px' } }));
      FOLDER_ICONS.forEach(ic => {
        const active = curIcon === ic;
        picker.appendChild(el('button', {
          type: 'button', text: ic, title: active ? '当前图标' : '设为该图标',
          style: {
            width: '24px', height: '24px', padding: '0', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '14px', lineHeight: '1', borderRadius: '6px', cursor: 'pointer',
            border: active ? `1.5px solid ${BLUE}` : '1px solid transparent',
            background: active ? 'rgba(74,144,226,.16)' : 'transparent',
            boxShadow: active ? '0 0 0 2px rgba(74,144,226,.15)' : 'none',
          },
          onClick: (e) => {
            e.stopPropagation();
            if (curIcon !== ic) { quiz.saveFolder({ ...folder, icon: ic }); toastSuccess('图标已更换'); }
            iconPickerFolderId = null;
            refresh();
          },
        }));
      });
      node.appendChild(picker);
    }
    if (open) {
      kids.forEach(k => node.appendChild(renderFolder(k, depth + 1)));
      // 仅本分类直属题目（子分类题目在各子节点里显示）
      const own = sortManageOwnQuestions(folder.id);
      own.forEach(q => node.appendChild(el('div', { style: { paddingLeft: ((depth + 1) * 10) + 'px' } }, [questionRow(q)])));
    }
    return node;
  };

  // 未分类区
  if (unfiled.length) {
    const uOpen = folderOpen.has('__none__');
    const uToolsOpen = folderToolsOpen.has('__none__');
    const ucb = el('input', { type: 'checkbox', title: '勾选/取消全部未分类题目', style: { width: '13px', height: '13px', margin: '0', flex: '0 0 auto', accentColor: BLUE, cursor: 'pointer' } });
    const uPicked = unfiled.filter(q => manageSelected.has(q.id)).length;
    ucb.checked = unfiled.length > 0 && uPicked === unfiled.length;
    ucb.indeterminate = uPicked > 0 && uPicked < unfiled.length;
    ucb.addEventListener('click', (e) => e.stopPropagation());
    ucb.addEventListener('change', () => {
      if (ucb.checked) unfiled.forEach(q => manageSelected.add(q.id)); else unfiled.forEach(q => manageSelected.delete(q.id));
      refresh();
    });
    const uHead = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '3px 2px', flexWrap: 'wrap', cursor: 'pointer', borderBottom: '1px solid var(--border, rgba(0,0,0,.08))' }, onClick: () => {
      uOpen ? folderOpen.delete('__none__') : folderOpen.add('__none__'); refresh();
    } }, [
      ucb,
      el('span', { text: uOpen ? '▾' : '▸', style: { fontSize: '10px', color: 'var(--text-3)' } }),
      el('span', { text: '📂', style: { fontSize: '12px' } }),
      el('span', { text: '未分类', style: { fontSize: '11px', fontWeight: '600', flex: '1' } }),
      el('span', { text: `${unfiled.length}`, style: { fontSize: '10px', color: 'var(--text-3)' } }),
      ...(uToolsOpen ? [
      iconBtn('📋', '批量录入到未分类', () => openBatchEditor(refresh, {})),
      iconBtn('⊖', '折叠未分类', () => { folderOpen.delete('__none__'); refresh(); }),
      iconBtn('📄', '新增题目到未分类', () => openQuestionEditor(null, refresh, {})),
      iconBtn('⇄', '合并至……（把未分类题目并入某分类）', () => openFolderPicker({
        title: '将「未分类」的题目合并至…', allowNew: true, folderId: null,
        onPick: (id) => {
          if (!id) { toastError('请选择一个目标分类'); return; }
          const list = quiz.getUnfiledQuestions();
          list.forEach(q => quiz.moveQuestionToFolder(q.id, id));
          toastSuccess(`已将 ${list.length} 道未分类题目合并至目标分类`); refresh();
        },
      })),
      ] : []),
      iconBtn(uToolsOpen ? '‹' : '›', uToolsOpen ? '收起工具' : '展开工具', () => {
        uToolsOpen ? folderToolsOpen.delete('__none__') : folderToolsOpen.add('__none__');
        refresh();
      }),
    ]);
    root.appendChild(uHead);
    if (uOpen) unfiled.forEach(q => root.appendChild(el('div', { style: { paddingLeft: '10px' } }, [questionRow(q)])));
  }

  sortManageFolders(folders.filter(f => !f.parentId), 'root').forEach(f => root.appendChild(renderFolder(f, 0)));
  view.appendChild(root);
}

// 管理题型：调整顺序（全部题型）、自定义题型重命名 / 设置默认选项数量 / 删除
function openTypeManager({ onChange } = {}) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 10000000, alignItems: 'center', padding: '12px' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '520px', width: '96%', padding: '14px 16px', maxHeight: '88vh', overflowY: 'auto' } });
  let renamingId = '';
  let confirmDelId = '';

  const notify = () => { try { onChange && onChange(); } catch (_) { } };
  const close = () => { mask.remove(); notify(); };

  box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '6px' } }, [
    el('h3', { text: '⚙ 管理题型', style: { margin: '0', fontSize: '14px' } }),
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '✕', style: { padding: '2px 8px', minHeight: '0' }, onClick: close }),
  ]));
  box.appendChild(el('div', {
    text: '↑ ↓ 调整题型顺序（单题录入 / 批量录入 / 导入识别 / 展示同步）；自定义题型可重命名、设置专属内容框（如 材料 / 背景：录入该题型时出现独立富文本输入区，支持导入图片与选择粘贴格式）、默认选项数量或删除（正在使用的题目会改为多选 / 简答，题目内容不变）。',
    style: { fontSize: '10.5px', color: 'var(--text-3)', lineHeight: '1.55', marginBottom: '8px' },
  }));

  const listBox = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', marginBottom: '10px' } });
  box.appendChild(listBox);

  const paint = () => {
    clear(listBox);
    const choices = quiz.getTypeChoices();
    choices.forEach(([id, label], idx) => {
      const isCustom = quiz.isCustomType(id);
      const row = el('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap',
          padding: '5px 6px', borderRadius: '7px', border: '1px solid var(--border, rgba(0,0,0,.08))',
          background: 'var(--card)',
        }
      });

      const arrowStyle = (disabled) => ({ padding: '1px 6px', fontSize: '11px', minHeight: '0', opacity: disabled ? '.35' : '1', cursor: disabled ? 'not-allowed' : 'pointer' });
      row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '↑', title: '上移', disabled: idx === 0, style: arrowStyle(idx === 0), onClick: () => { if (quiz.moveTypeOrder(id, -1)) { paint(); notify(); } } }));
      row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '↓', title: '下移', disabled: idx === choices.length - 1, style: arrowStyle(idx === choices.length - 1), onClick: () => { if (quiz.moveTypeOrder(id, 1)) { paint(); notify(); } } }));

      if (isCustom && renamingId === id) {
        const inp = el('input', { type: 'text', value: label, placeholder: '题型名称（最多 12 字）', style: { flex: '1', minWidth: '100px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', outline: 'none', fontFamily: 'inherit' } });
        const save = () => {
          try {
            quiz.renameCustomType(id, inp.value);
            renamingId = '';
            paint(); notify();
            toastSuccess('已重命名，题目与导入识别同步生效');
          } catch (e) { toastError(e && e.message ? e.message : '重命名失败'); try { inp.focus(); } catch (_) { } }
        };
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { renamingId = ''; paint(); } });
        row.appendChild(inp);
        row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-primary', text: '保存', style: { padding: '2px 9px', fontSize: '11px', minHeight: '0' }, onClick: save }));
        row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '2px 9px', fontSize: '11px', minHeight: '0' }, onClick: () => { renamingId = ''; paint(); } }));
        setTimeout(() => { try { inp.focus(); inp.select(); } catch (_) { } }, 0);
        listBox.appendChild(row);
        return;
      }

      row.appendChild(el('span', { text: label, style: { fontSize: '12.5px', fontWeight: '600', color: 'var(--text)', flex: '1', minWidth: '60px', wordBreak: 'break-all' } }));
      row.appendChild(el('span', { text: isCustom ? '自定义' : '内置', style: { fontSize: '10px', color: isCustom ? BLUE : 'var(--text-3)', background: isCustom ? 'rgba(74,144,226,.1)' : 'var(--bg)', borderRadius: '4px', padding: '0 5px', lineHeight: '1.6', flex: '0 0 auto' } }));

      if (isCustom) {
        const cur = quiz.getCustomTypeOptionCount(id);
        const sel = el('select', { title: '新增 / 切换到该题型时默认生成的选项数量', style: { padding: '2px 4px', fontSize: '11px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', minHeight: '0' } }, [
          el('option', { value: '0', text: '默认选项：不预设' }),
          ...[2, 3, 4, 5, 6, 7, 8].map(n => el('option', { value: String(n), text: `默认选项：${n} 个` })),
        ]);
        sel.value = cur ? String(cur) : '0';
        sel.addEventListener('change', () => {
          try {
            const n = Number(sel.value);
            quiz.setCustomTypeOptionCount(id, n);
            toastSuccess(n ? `「${label}」默认 ${n} 个选项` : `「${label}」已取消默认选项数量`);
            notify();
          } catch (e) { toastError(e && e.message ? e.message : '设置失败'); }
        });
        row.appendChild(sel);
        // 专属内容框名称（如 材料 / 背景）：留空则无；设置后单题录入/编辑该题型时出现独立富文本输入区
        const extraIn = el('input', {
          type: 'text', value: quiz.getCustomTypeExtraLabel(id), placeholder: '专属内容框（如 材料）',
          title: '该题型的专属内容框名称；留空表示不需要。录入该题型题目时会在题干上方出现独立富文本输入区（可导入图片 / 选择粘贴格式）',
          style: { width: '116px', padding: '2px 5px', fontSize: '11px', minHeight: '0', borderRadius: '6px', border: '1px dashed var(--border, rgba(0,0,0,.2))', background: 'var(--bg)', color: 'var(--text)', outline: 'none', fontFamily: 'inherit' },
        });
        const saveExtra = () => {
          const v = extraIn.value.trim();
          if (v === quiz.getCustomTypeExtraLabel(id)) return;
          try {
            quiz.setCustomTypeExtraLabel(id, v);
            toastSuccess(v ? `「${label}」专属内容框：${v}` : `已清除「${label}」的专属内容框`);
            notify();
          } catch (e) {
            toastError(e && e.message ? e.message : '设置失败');
            extraIn.value = quiz.getCustomTypeExtraLabel(id);
          }
        };
        extraIn.addEventListener('change', saveExtra);
        extraIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); extraIn.blur(); } });
        row.appendChild(extraIn);
        row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '✎ 重命名', style: { padding: '2px 7px', fontSize: '11px', minHeight: '0', color: BLUE }, onClick: () => { renamingId = id; confirmDelId = ''; paint(); } }));
        row.appendChild(el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '删除', style: { padding: '2px 7px', fontSize: '11px', minHeight: '0', color: RED }, onClick: () => { confirmDelId = id; renamingId = ''; paint(); } }));
      }
      listBox.appendChild(row);

      if (isCustom && confirmDelId === id) {
        const used = quiz.countQuestionsByType(id);
        const fb = quiz.getCustomTypeOptionCount(id) >= 2 ? 'multiple' : 'essay';
        listBox.appendChild(el('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap',
            padding: '6px 8px', borderRadius: '7px', background: 'rgba(239,71,111,.07)',
            border: '1px solid rgba(239,71,111,.25)', fontSize: '11px', color: RED, lineHeight: '1.5',
          }
        }, [
          el('span', { text: used ? `删除后 ${used} 道该题型题目将改为「${quiz.typeText(fb, true)}」，题目内容不变。确定删除？` : `确定删除自定义题型「${label}」？`, style: { flex: '1', minWidth: '140px' } }),
          el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '确认删除', style: { padding: '2px 9px', fontSize: '11px', minHeight: '0' }, onClick: () => {
            const r = quiz.deleteCustomType(id, fb);
            confirmDelId = '';
            if (renamingId === id) renamingId = '';
            paint(); notify();
            toastSuccess(r.moved ? `已删除，${r.moved} 道题已改为「${quiz.typeText(r.fallbackType, true)}」` : '已删除自定义题型');
          } }),
          el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '2px 9px', fontSize: '11px', minHeight: '0' }, onClick: () => { confirmDelId = ''; paint(); } }),
        ]));
      }
    });
  };
  paint();

  box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } }, [
    el('button', { type: 'button', class: 'btn btn-primary', text: '完成', style: { padding: '4px 14px', fontSize: '12px', minHeight: '0' }, onClick: close }),
  ]));

  mask.appendChild(box);
  mask.addEventListener('click', e => { if (e.target === mask) close(); });
  document.body.appendChild(mask);
}

function openQuestionEditor(q, refresh, defaultFolder) {
  const isEdit = !!q;
  const d = q || { type: 'single', stem: '', options: [{ key: 'A', text: '' }, { key: 'B', text: '' }, { key: 'C', text: '' }, { key: 'D', text: '' }], answer: '', analysis: '', points: [], sourceName: '', year: new Date().getFullYear(), difficulty: 5, folderName: defaultFolder ? (defaultFolder.name || '') : '', folderId: defaultFolder ? (defaultFolder.id || null) : null };
  const matNow = materialOfQuestion(d);
  const shareCount = isEdit && matNow && matNow.shared ? Math.max(1, materialRefCount(matNow.id, quiz.getManualQuestions())) : 0;

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, alignItems: 'flex-start', padding: '0 20px 20px' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '560px', width: '94%', maxHeight: '100%', overflowY: 'auto', borderRadius: '0 0 14px 14px', paddingTop: '0' } });
  const closeEditor = () => { try { if (window.__wbDeselectImage) window.__wbDeselectImage(); } catch (_) { } mask.remove(); };
  // 顶部固定栏：标题与「富文本窗口 / 取消 / 保存」同行
  box.appendChild(el('div', { style: {
    position: 'sticky', top: '0', zIndex: '3', background: 'var(--card)',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap',
    margin: '0 -14px 8px', padding: '8px 14px', borderBottom: '1px solid var(--border, rgba(0,0,0,.1))',
  } }, [
    el('h3', { text: isEdit ? '✏️ 编辑题目' : '➕ 录入题目', style: { margin: '0', fontSize: '14px' } }),
    el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🧰 富文本窗口',
        title: '像卡片编辑一样用工具栏排版/插图，编辑好后复制粘贴到下方字段',
        style: { padding: '4px 8px', fontSize: '11px', color: BLUE },
        onClick: () => {
          try { if (window.__wbDeselectImage) window.__wbDeselectImage(); } catch (_) { }
          mask.style.display = 'none';
          openRichEditorWindow({ onClose: () => { mask.style.display = ''; } });
        },
      }),
      el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '4px 8px', fontSize: '11px' }, onClick: () => closeEditor() }),
      el('button', { class: 'btn btn-sm btn-primary', text: '保存', style: { padding: '4px 10px', fontSize: '11px' }, onClick: () => doSave() }),
    ]),
  ]));
  box.appendChild(el('div', {
    style: {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: '3px 10px',
      padding: '7px 9px', borderRadius: '8px', background: 'rgba(74,144,226,.06)',
      border: '1px solid rgba(74,144,226,.12)', marginBottom: '8px',
    }
  }, [
    ['🖼', '题干 / 选项 / 答案 / 解析都是富文本：可粘贴或导入图片（点选图片可缩放、移动、调尺寸）'],
    ['📥', '字段旁「粘贴」每次可选择带格式 / 纯文本 + 净化档位'],
    ['🧰', '右上角「富文本窗口」用完整工具栏排版后，复制粘贴到字段'],
  ].map(([ic, tx]) => el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '4px', fontSize: '10.5px', color: 'var(--text-2)', lineHeight: '1.5' } }, [
    el('span', { text: ic, style: { flex: '0 0 auto', fontSize: '11px', lineHeight: '1.5' } }),
    el('span', { text: tx, style: { flex: '1', minWidth: 0 } }),
  ]))));

  const input = (ph, val, h) => {
    const t = el('textarea', { placeholder: ph, style: { width: '100%', minHeight: h || '64px', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px', outline: 'none', resize: 'vertical', marginBottom: '10px', fontFamily: 'inherit' } });
    t.value = val || ''; // textarea 的 value 属性不会生效，必须写属性
    return t;
  };
  const line = (label, node) => el('div', {}, [el('div', { text: label, style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' } }), node]);
  // 富文本字段行：标题右侧带「📥 粘贴」（每次弹出 带格式 / 纯文本 + 净化档位）
  const richLine = (label, field) => el('div', { style: { marginBottom: '10px' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginBottom: '4px' } }, [
      el('div', { text: label, style: { fontSize: '12px', color: 'var(--text-2)' } }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px' } }, [
        createImageImportBtn(field.el),
        createPasteBtn(field.el, '📥 粘贴'),
      ]),
    ]),
    field.el,
  ]);

  // 题型（内置 + 自定义；与批量录入 / 导入识别共用同一份题型表，新增后全局联动）
  const typeWrap = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '6px', flexWrap: 'wrap', alignItems: 'center' } });
  let type = d.type;
  let typeBtns = [];
  const addTypeRow = el('div', { style: { display: 'none', gap: '4px', marginBottom: '8px', alignItems: 'center', flexWrap: 'wrap' } });
  const newTypeIn = el('input', { type: 'text', placeholder: '新题型名称，如 材料分析 / 不定项（最多 12 字）', style: { flex: '1', minWidth: '130px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', outline: 'none', fontFamily: 'inherit' } });
  // 可选：给新题型配一个专属内容框（如「材料」「背景」），录入该题型题目时出现富文本输入区（支持导入图片 / 选择粘贴格式）
  const newExtraIn = el('input', { type: 'text', placeholder: '专属内容框名（可选，如 材料）', title: '该题型专属内容框的名称；留空则只有常规题干/选项/答案/解析', style: { width: '140px', padding: '4px 8px', borderRadius: '6px', border: '1px dashed var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', outline: 'none', fontFamily: 'inherit' } });
  let refreshExtraSection = () => { };
  const confirmAddType = () => {
    try {
      const t = quiz.addCustomType(newTypeIn.value, newExtraIn.value);
      type = t.id;
      newTypeIn.value = '';
      newExtraIn.value = '';
      addTypeRow.style.display = 'none';
      renderTypeChips();
      renderOptions();
      refreshExtraSection();
      toastSuccess(`已添加题型「${t.label}」${t.extraLabel ? `（专属内容框「${t.extraLabel}」）` : ''}，已联动批量录入 / 导入识别`);
    } catch (e) { toastError(e && e.message ? e.message : '添加题型失败'); }
  };
  newTypeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAddType(); } });
  newExtraIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAddType(); } });
  addTypeRow.appendChild(newTypeIn);
  addTypeRow.appendChild(newExtraIn);
  addTypeRow.appendChild(el('button', { class: 'btn btn-sm btn-primary', text: '确定添加', style: { padding: '3px 10px', fontSize: '11.5px', minHeight: '0' }, onClick: confirmAddType }));
  addTypeRow.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { padding: '3px 8px', fontSize: '11.5px', minHeight: '0' }, onClick: () => { addTypeRow.style.display = 'none'; newTypeIn.value = ''; newExtraIn.value = ''; } }));
  const renderTypeChips = () => {
    clear(typeWrap); typeBtns = [];
    const choices = quiz.getTypeChoices();
    if (type && !choices.some(([v]) => v === type)) choices.push([type, quiz.typeText(type, true)]);
    choices.forEach(([v, label]) => {
      const b = el('button', { class: 'btn btn-sm', text: label, style: { fontSize: '12px', border: `2px solid ${type === v ? BLUE : 'transparent'}`, background: type === v ? 'rgba(74,144,226,.1)' : 'var(--bg)', color: type === v ? BLUE : 'var(--text)' }, onClick: () => {
        type = v; typeBtns.forEach(([vv, e]) => { e.style.borderColor = vv === type ? BLUE : 'transparent'; e.style.background = vv === type ? 'rgba(74,144,226,.1)' : 'var(--bg)'; e.style.color = vv === type ? BLUE : 'var(--text)'; });
        // 自定义题型：按预设的默认选项数量调整选项（保留已填内容）
        if (quiz.isCustomType(v)) {
          const n = quiz.getCustomTypeOptionCount(v);
          if (n) {
            syncOptionDraft();
            while (optionDraft.length < n) optionDraft.push({ key: keyAt(optionDraft.length), text: '', html: '' });
            if (optionDraft.length > n) optionDraft = optionDraft.slice(0, n);
            optionDraft.forEach((x, j) => { x.key = keyAt(j); });
          }
        }
        renderOptions();
        refreshExtraSection();
      } });
      typeBtns.push([v, b]); typeWrap.appendChild(b);
    });
    typeWrap.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '＋ 添加题型', title: '添加自定义题型（联动批量录入、导入识别与「纳入字段」）',
      style: { fontSize: '12px', border: `1px dashed ${BLUE}`, color: BLUE, padding: '4px 8px' },
      onClick: () => { addTypeRow.style.display = 'flex'; newTypeIn.focus(); },
    }));
    typeWrap.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost', text: '⚙ 管理', title: '管理题型：调整顺序 / 重命名 / 删除自定义题型 / 预设默认选项数量',
      style: { fontSize: '12px', color: 'var(--text-2)', padding: '4px 8px' },
      onClick: () => openTypeManager({
        onChange: () => {
          if (type && !quiz.getTypeChoices().some(([v]) => v === type)) type = 'single';
          renderTypeChips();
          renderOptions();
          refreshExtraSection();
        },
      }),
    }));
  };
  renderTypeChips();
  box.appendChild(line('题型', typeWrap));
  box.appendChild(addTypeRow);

  // 自定义题型的专属内容框（如「材料」「背景」）：题型设置里配置名称后在此出现，同样支持导入图片 / 选择粘贴格式
  const extraField = createRichField({
    html: matNow && matNow.html, plain: (matNow && matNow.text) || '',
    placeholder: '请输入专属内容…（可直接粘贴文字 / 图片）', minHeight: '80px',
  });
  const extraNameEl = el('div', { style: { fontSize: '12px', color: 'var(--text-2)', fontWeight: '600' } });
  const extraTagEl = el('span', { text: '专属内容框', style: { fontSize: '10px', color: BLUE, background: 'rgba(74,144,226,.1)', borderRadius: '4px', padding: '0 5px', lineHeight: '1.6' } });
  const extraSection = el('div', { style: { marginBottom: '10px' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginBottom: '4px', flexWrap: 'wrap' } }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' } }, [
        extraNameEl, extraTagEl,
        shareCount > 1 ? el('span', {
          text: `🔗 共享材料 · 被 ${shareCount} 道题引用，修改会同步到全部`,
          style: { fontSize: '10px', color: GREEN, background: 'rgba(46,158,91,.1)', borderRadius: '4px', padding: '0 5px', lineHeight: '1.6' },
        }) : null,
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px' } }, [
        createImageImportBtn(extraField.el),
        createPasteBtn(extraField.el, '📥 粘贴'),
      ]),
    ]),
    extraField.el,
  ]);
  box.appendChild(extraSection);
  // 自定义题型暂未配置专属内容框时，给一个就地开启入口（如「材料」「背景」）
  const extraQuickRow = el('div', { style: { display: 'none', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '8px', fontSize: '11px', color: 'var(--text-3)' } });
  const extraQuickText = el('span', { text: '' });
  const extraQuickBtn = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: '', style: { padding: '3px 8px', fontSize: '11px', minHeight: '0', color: BLUE, border: `1px dashed ${BLUE}`, background: 'rgba(74,144,226,.06)' } });
  extraQuickRow.appendChild(extraQuickText);
  extraQuickRow.appendChild(extraQuickBtn);
  box.appendChild(extraQuickRow);
  refreshExtraSection = () => {
    const lb = quiz.isCustomType(type) ? quiz.getCustomTypeExtraLabel(type) : '';
    // 题型配置了专属内容框，或题目本身已带专属内容（如 PDF 识别出的材料）时都显示该区块，可直接修改
    const hasEx = !!String(extraField.getPlain() || '').trim() || /<img/i.test(extraField.getHtml() || '');
    if (lb || hasEx) {
      const name = lb || '材料';
      extraNameEl.textContent = name;
      extraField.el.setAttribute('data-placeholder', `请输入${name}…（可直接粘贴文字 / 图片）`);
      extraSection.style.display = '';
      extraQuickRow.style.display = 'none';
    } else if (quiz.isCustomType(type)) {
      const name = quiz.typeText(type, true);
      extraSection.style.display = 'none';
      extraQuickText.textContent = `当前题型「${name}」没有专属内容框`;
      extraQuickBtn.textContent = `＋ 添加「${name}」专属输入框`;
      extraQuickBtn.onclick = () => {
        try {
          quiz.setCustomTypeExtraLabel(type, quiz.inferExtraLabel(name) || name);
          refreshExtraSection();
          toastSuccess(`已为「${name}」添加专属内容框（支持导入图片 / 选择粘贴格式）`);
        } catch (e) { toastError(e && e.message ? e.message : '设置失败'); }
      };
      extraQuickRow.style.display = 'flex';
    } else {
      extraSection.style.display = 'none';
      extraQuickRow.style.display = 'none';
    }
  };
  refreshExtraSection();

  const stemField = createRichField({
    html: d.stemHtml, plain: d.stem,
    placeholder: '请输入题干…（可直接粘贴文字 / 图片）', minHeight: '80px',
  });
  box.appendChild(richLine('题干', stemField));

  const optionsBox = el('div');
  box.appendChild(optionsBox);
  let optionFields = [];
  const keyAt = optionKeyAt;
  const defaultOptions = [{ key: 'A', text: '' }, { key: 'B', text: '' }, { key: 'C', text: '' }, { key: 'D', text: '' }];
  // 选项草稿：切换题型/增删时保留已填内容（含富文本与图片）
  let optionDraft = (d.options && d.options.length ? d.options : defaultOptions).map(o => ({ key: o.key, text: o.text || '', html: o.html || '' }));
  const syncOptionDraft = () => {
    optionFields.forEach((f, j) => {
      if (!optionDraft[j]) return;
      optionDraft[j].html = f.field.getHtml();
      optionDraft[j].text = f.field.getPlain();
    });
  };
  const renderOptions = () => {
    try { if (window.__wbDeselectImage) window.__wbDeselectImage(); } catch (_) { }
    clear(optionsBox);
    optionFields = [];
    // 自定义题型也可编辑选项（填了选项会保存，也可不填）
    if (type === 'single' || type === 'multiple' || quiz.isCustomType(type)) {
      optionDraft.forEach((o, idx) => {
        const field = createRichField({
          html: o.html, plain: o.text, placeholder: `选项 ${o.key}`,
          minHeight: '38px', singleLine: true,
          onChange: () => {
            const cur = optionFields[idx];
            if (cur && cur.field === field) { o.html = field.getHtml(); o.text = field.getPlain(); }
          },
        });
        optionFields.push({ key: o.key, field });
        const del = el('button', {
          class: 'btn btn-sm btn-ghost', text: '✕',
          style: { padding: '2px 7px', fontSize: '12px', color: RED, flex: '0 0 auto', marginTop: '4px' },
          onClick: () => {
            syncOptionDraft();
            if (optionDraft.length <= 2) { toastError('至少保留两个选项'); return; }
            optionDraft.splice(idx, 1);
            optionDraft.forEach((x, j) => { x.key = keyAt(j); });
            renderOptions();
          },
        });
        optionsBox.appendChild(el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '6px', marginBottom: '6px' } }, [
          el('span', { text: o.key, style: { width: '20px', fontWeight: '700', color: BLUE, flex: '0 0 auto', lineHeight: '38px' } }),
          el('div', { style: { flex: '1', minWidth: 0 } }, [field.el]),
          el('div', { style: { marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'center' } }, [
            createImageImportBtn(field.el, '🖼'),
            createPasteBtn(field.el, '📥'),
          ]),
          del,
        ]));
      });
      optionsBox.appendChild(el('button', {
        class: 'btn btn-sm btn-ghost', text: '＋ 添加选项',
        style: { padding: '4px 10px', fontSize: '12px', color: BLUE, marginTop: '2px', marginBottom: '8px' },
        onClick: () => {
          syncOptionDraft();
          optionDraft.push({ key: keyAt(optionDraft.length), text: '', html: '' });
          renderOptions();
        },
      }));
    } else if (type === 'judge') {
      optionsBox.appendChild(el('div', { text: '选项固定为：对 / 错', style: { fontSize: '12px', color: 'var(--text-3)', marginBottom: '8px' } }));
    }
  };
  renderOptions();

  const answerInitPlain = typeof d.answer === 'string' ? d.answer : (d.answer || []).join(',');
  const answerField = createRichField({
    html: d.answerHtml, plain: answerInitPlain,
    placeholder: '正确答案（单选填 A；多选填 A,C；判断填 对/错；填空/简答填参考答案，可粘贴图片）', minHeight: '44px',
  });
  box.appendChild(richLine('正确答案', answerField));
  const analysisField = createRichField({
    html: d.analysisHtml, plain: d.analysis,
    placeholder: '解析（可选，可粘贴文字 / 图片）', minHeight: '80px',
  });
  box.appendChild(richLine('解析', analysisField));
  const pointsIn = input('考点（多个用逗号分隔）', (d.points || []).join(','), '40px');
  box.appendChild(line('考点', pointsIn));
  const row = el('div', { style: { display: 'flex', gap: '8px' } });
  const folderIn = input('分类名称（可直接输入，或选择/新建）', d.folderName, '38px');
  let selFolderId = d.folderId || null;
  folderIn.addEventListener('input', () => { selFolderId = null; }); // 手输则改为按名称匹配
  // 年份精确到年月日（可选）：date 输入；d.date 为完整日期，旧数据回退到 d.year 的 1 月 1 日
  const initDate = d.date || (d.year ? `${d.year}-01-01` : '');
  const dateIn = el('input', { type: 'date', value: initDate, style: { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px', marginBottom: '10px' } });
  row.appendChild(el('div', { style: { flex: '1' } }, [
    el('div', { text: '分类', style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' } }),
    folderIn,
    el('button', { class: 'btn btn-sm btn-ghost', text: '📁 选择 / 新建分类…', style: { fontSize: '11px', color: BLUE, padding: '2px 6px' }, onClick: () => openFolderPicker({
      title: '选择 / 新建分类', folderId: selFolderId, allowNew: true,
      onPick: (id) => {
        selFolderId = id;
        const f = id ? quiz.getFolders().find(x => x.id === id) : null;
        folderIn.value = f ? f.name : '';
      },
    }) }),
  ]));
  row.appendChild(el('div', { style: { width: '150px' } }, [el('div', { text: '日期（可选）', style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '4px' } }), dateIn]));
  box.appendChild(row);
  const sourceIn = input('题目来源（可选）', d.sourceName, '38px');
  box.appendChild(line('题目来源', sourceIn));
  const initDiff = quiz.clampDifficulty(d.difficulty);
  const diffIn = el('input', { type: 'range', min: '1', max: '10', step: '1', value: String(initDiff), style: { flex: '1', accentColor: BLUE, margin: '0' } });
  const diffLbl = el('span', { text: `${initDiff} / 10`, style: { fontSize: '12px', color: BLUE, flex: '0 0 auto', width: '40px', textAlign: 'right' } });
  diffIn.addEventListener('input', e => { diffLbl.textContent = `${e.target.value} / 10`; });
  box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' } }, [
    el('span', { text: '难度（1–10 级）', style: { fontSize: '12px', color: 'var(--text-2)', flex: '0 0 auto' } }),
    diffIn, diffLbl,
  ]));

  function doSave() {
    const stemPlain = stemField.getPlain();
    if (!stemPlain && !stemField.hasImage()) { toastError('题干不能为空'); return; }
    let answer = answerField.getPlain().trim();
    if (type === 'multiple') answer = answer.split(/[,，\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean).join(',');
    else if (type === 'single' || type === 'judge') answer = answer.replace(/\s+/g, '');
    if (!answer) {
      if ((type === 'blank' || type === 'essay') && answerField.hasImage()) answer = '[图片]';
      else {
        toastError(['single', 'multiple', 'judge'].includes(type) ? '请填写正确答案（选择题填选项字母，判断题填 对/错）' : '请填写正确答案');
        return;
      }
    }
    const options = optionFields.map(x => ({ key: x.key, text: x.field.getPlain(), html: x.field.getHtml() }))
      .filter(o => o.text || /<img/i.test(o.html));
    if ((type === 'single' || type === 'multiple') && options.length < 2) { toastError('至少填写两个选项'); return; }
    const data = {
      ...(isEdit ? d : {}),
      source: 'manual', type,
      stem: stemPlain,
      stemHtml: stemField.getHtml(),
      options,
      answer,
      answerHtml: answerField.getHtml(),
      analysis: analysisField.getPlain(),
      analysisHtml: analysisField.getHtml(),
      points: pointsIn.value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      folderName: folderIn.value.trim(),
      folderId: selFolderId,
      date: dateIn.value || '',
      year: dateIn.value ? parseInt(dateIn.value.slice(0, 4), 10) : new Date().getFullYear(),
      sourceName: sourceIn.value.trim(),
      difficulty: quiz.clampDifficulty(diffIn.value),
    };
    // 专属内容框：共享材料写回材料记录（所有引用题同步），普通材料按内容去重建共享记录
    const exPlainNow = extraField.getPlain();
    const exHtmlNow = extraField.getHtml();
    const hasExNow = !!(String(exPlainNow || '').trim() || /<img/i.test(exHtmlNow || ''));
    if (matNow && matNow.shared && matNow.id) {
      updateMaterial(matNow.id, { text: exPlainNow, html: exHtmlNow });
      data.materialId = matNow.id;
      data.extraText = exPlainNow;
      data.extraHtml = exHtmlNow;
    } else if (hasExNow) {
      const m = ensureMaterial({ text: exPlainNow, html: exHtmlNow, label: (quiz.isCustomType(type) && quiz.getCustomTypeExtraLabel(type)) || '材料' });
      if (m) {
        data.materialId = m.id;
        data.extraText = exPlainNow;
        data.extraHtml = exHtmlNow;
      } else {
        delete data.materialId; delete data.extraText; delete data.extraHtml;
      }
    } else {
      delete data.materialId; delete data.extraText; delete data.extraHtml;
    }
    quiz.saveQuestion(data);
    closeEditor();
    toastSuccess(isEdit ? '已更新' : '题目已保存');
    refresh();
  }
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) closeEditor(); };
  document.body.appendChild(mask);
  // 字段里的图片与卡片编辑页同款：点选图片后可 8 向缩放 / 拖动 / 尺寸 / 重置 / 置顶 / 置底 / 移除
  enableImageWidgets();
}

// ============================================================
// 批量录入：分隔符可勾选/自定义，行内字段按分隔符切分，一次写盘
// ============================================================
function openBatchEditor(refresh, defaultFolder) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999, alignItems: 'flex-start', padding: '0 20px 20px' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '620px', width: '96%', maxHeight: '100%', overflowY: 'auto', padding: '0 12px 10px', borderRadius: '0 0 14px 14px' } });

  const tinyLabel = (t) => el('div', { text: t, style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '3px' } });
  const tinyInput = (ph, val, type) => el('input', {
    type: type || 'text', placeholder: ph, value: val || '',
    style: { width: '100%', padding: '4px 7px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '11px', outline: 'none', fontFamily: 'inherit' },
  });
  const tinyBtn = (text, color, bg, onClick) => el('button', {
    type: 'button', text,
    style: { padding: '4px 8px', fontSize: '11px', borderRadius: '6px', color, background: bg, border: '1px solid transparent', cursor: 'pointer', flex: '0 0 auto' },
    onClick,
  });

  // 批量录入里的图片：导入后存 IndexedDB images，并在文本框光标处插入 [[img:ID]] 占位符；
  // parseBatch 解析字段时把占位符转成 <img data-img-id> 写入对应 *Html 字段（题干/选项/答案/解析均可）。
  const BATCH_IMG_RE = /\[\[img:([A-Za-z0-9_-]+)\]\]/g;
  const escapeBatchHtml = (s) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const splitBatchField = (text) => {
    const raw = String(text || '');
    BATCH_IMG_RE.lastIndex = 0;
    if (!BATCH_IMG_RE.test(raw)) return { plain: raw, html: '' };
    const plain = raw.replace(/\[\[img:[A-Za-z0-9_-]+\]\]/g, '[图片]');
    const html = escapeBatchHtml(raw).replace(/\[\[img:([A-Za-z0-9_-]+)\]\]/g, (m, id) => `<img data-img-id="${id}" style="max-width:100%;height:auto;border-radius:6px;margin:4px 0;" />`);
    return { plain, html };
  };
  let batchTextarea = null;
  const insertBatchText = (text) => {
    if (!batchTextarea) return;
    const v = batchTextarea.value || '';
    const start = typeof batchTextarea.selectionStart === 'number' ? batchTextarea.selectionStart : v.length;
    const end = typeof batchTextarea.selectionEnd === 'number' ? batchTextarea.selectionEnd : start;
    batchTextarea.value = v.slice(0, start) + text + v.slice(end);
    const pos = start + text.length;
    try { batchTextarea.setSelectionRange(pos, pos); } catch (_) { }
    batchTextarea.focus();
    batchTextarea.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const importBatchImages = () => {
    const inp = el('input', { type: 'file', accept: 'image/*', multiple: 'true', style: { display: 'none' } });
    inp.addEventListener('change', async () => {
      const files = [...(inp.files || [])].filter(f => /^image\//i.test(f.type || ''));
      for (const f of files) {
        try {
          const info = await saveRichImage(f);
          insertBatchText(`[[img:${info.id}]]`);
        } catch (e) {
          console.warn('[batch] 图片导入失败', e);
          toastError('图片导入失败');
        }
      }
      if (files.length) toastSuccess(files.length > 1 ? `已导入 ${files.length} 张图片` : '已导入图片');
      inp.remove();
    });
    document.body.appendChild(inp);
    inp.click();
  };

  // 顶部固定栏：标题与「富文本窗口 / 取消 / 保存」同行，滚动时保持可见
  box.appendChild(el('div', { style: {
    position: 'sticky', top: '0', zIndex: '3', background: 'var(--card)',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    margin: '0 -12px 8px', padding: '8px 12px', borderBottom: '1px solid var(--border, rgba(0,0,0,.1))',
  } }, [
    el('h3', { text: '📋 批量录入题目', style: { margin: '0', fontSize: '14px' } }),
    el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
      (() => {
        const richBtn = tinyBtn('🧰 富文本窗口', BLUE, 'rgba(74,144,226,.1)', () => {
          mask.style.display = 'none';
          openRichEditorWindow({ onClose: () => { mask.style.display = ''; } });
        });
        richBtn.title = '像卡片编辑一样用工具栏排版/插图，编辑好后复制粘贴到下方批量输入框';
        return richBtn;
      })(),
      tinyBtn('取消', 'var(--text-2)', 'var(--bg)', () => mask.remove()),
      tinyBtn('保存', BLUE, 'rgba(74,144,226,.1)', saveAll),
    ]),
  ]));
  // 顶部说明：清爽的分点提示卡片（替代原来的一整段长文字）
  box.appendChild(el('div', {
    style: {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: '3px 10px',
      padding: '7px 9px', borderRadius: '8px', background: 'rgba(74,144,226,.06)',
      border: '1px solid rgba(74,144,226,.12)', marginBottom: '8px',
    }
  }, [
    ['📝', '每行一道题，按所选分隔符切分字段'],
    ['👀', '输入时下方实时预览识别结果'],
    ['🖼', '导入图片：光标处插入图片占位符（归属所在字段）'],
    ['📥', '粘贴：每次选择带格式 / 纯文本 + 净化档位'],
    ['🧰', '富文本窗口：复制内容粘贴后保留换行转为文字'],
    ['⬜', '选项少的题留空占位：连写分隔符跳过（如只有 ABC 写作 A|B|C|||答案）'],
  ].map(([ic, tx]) => el('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '4px', fontSize: '10.5px', color: 'var(--text-2)', lineHeight: '1.5' } }, [
    el('span', { text: ic, style: { flex: '0 0 auto', fontSize: '11px', lineHeight: '1.5' } }),
    el('span', { text: tx, style: { flex: '1', minWidth: 0 } }),
  ]))));

  // ---------- 题型（内置 + 自定义；与单题录入共用题型表，新增后联动同步） ----------
  let type = 'single';
  box.appendChild(tinyLabel('题型'));
  const typeWrap = el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '6px', alignItems: 'center' } });
  let typeBtns = [];
  const extraTouched = {}; // 用户手动点过纳入字段里的专属内容框开关（避免自动勾选覆盖手动取消）
  let refreshFieldChecks = () => {}; // 纳入字段区渲染钩子（含自定义题型的专属内容字段与排序）
  const addTypeRow = el('div', { style: { display: 'none', gap: '4px', marginBottom: '8px', alignItems: 'center', flexWrap: 'wrap' } });
  const newTypeIn = tinyInput('自定义题型名称，如 不定项 / 材料分析（最多 12 字）', '');
  newTypeIn.style.flex = '1'; newTypeIn.style.minWidth = '150px';
  const newExtraIn = tinyInput('专属内容框名（可选，如 材料）', '');
  newExtraIn.style.width = '140px'; newExtraIn.style.flex = '0 0 auto';
  const batchExtraTip = el('div', { style: { display: 'none', fontSize: '10.5px', color: BLUE, background: 'rgba(74,144,226,.07)', borderRadius: '6px', padding: '4px 7px', marginBottom: '6px', lineHeight: '1.5' } });
  const updateExtraTip = () => {
    const lb = quiz.isCustomType(type) ? quiz.getCustomTypeExtraLabel(type) : '';
    if (lb) { batchExtraTip.textContent = `该题型有专属内容框「${lb}」：勾选下方「纳入字段」中的「${lb}」即可在每行对应位置填写（支持富文本 / 导入图片占位符）；不勾选则保存后可在单题编辑里补填。`; batchExtraTip.style.display = ''; }
    else batchExtraTip.style.display = 'none';
  };
  const renderTypeChips = () => {
    clear(typeWrap); typeBtns = [];
    const choices = quiz.getTypeChoices();
    if (type && !choices.some(([v]) => v === type)) choices.push([type, quiz.typeText(type, true)]);
    choices.forEach(([v, label]) => {
      const b = tinyBtn(label, v === type ? BLUE : 'var(--text)', v === type ? 'rgba(74,144,226,.12)' : 'var(--bg)', () => {
        type = v;
        typeBtns.forEach(([vv, e]) => { e.style.color = vv === type ? BLUE : 'var(--text)'; e.style.background = vv === type ? 'rgba(74,144,226,.12)' : 'var(--bg)'; });
        // 选中带专属内容框的自定义题型时，默认勾上「纳入字段」中对应的专属内容字段（可手动取消）
        if (quiz.isCustomType(v) && quiz.getCustomTypeExtraLabel(v)) {
          const k = 'extra:' + v;
          if (!extraTouched[k]) fieldOn[k] = true;
        }
        refreshFieldChecks();
        updateExtraTip(); updateHint(); updatePreview();
      });
      typeBtns.push([v, b]); typeWrap.appendChild(b);
    });
    typeWrap.appendChild(el('button', {
      type: 'button', text: '＋ 添加题型', title: '添加自定义题型（同步到单题录入 / 导入识别 / 纳入字段）',
      style: { padding: '4px 8px', fontSize: '11px', borderRadius: '6px', color: BLUE, background: 'var(--bg)', border: `1px dashed ${BLUE}`, cursor: 'pointer', flex: '0 0 auto' },
      onClick: () => { addTypeRow.style.display = 'flex'; newTypeIn.focus(); },
    }));
    typeWrap.appendChild(el('button', {
      type: 'button', text: '⚙ 管理', title: '管理题型：调整顺序 / 重命名 / 专属内容框 / 删除自定义题型 / 预设默认选项数量',
      style: { padding: '4px 8px', fontSize: '11px', borderRadius: '6px', color: 'var(--text-2)', background: 'var(--bg)', border: '1px solid var(--border)', cursor: 'pointer', flex: '0 0 auto' },
      onClick: () => openTypeManager({
        onChange: () => {
          if (type && !quiz.getTypeChoices().some(([v]) => v === type)) type = 'single';
          renderTypeChips();
          refreshFieldChecks();
          updateExtraTip(); updateHint(); updatePreview();
        },
      }),
    }));
  };
  const confirmAddType = () => {
    try {
      const t = quiz.addCustomType(newTypeIn.value, newExtraIn.value);
      type = t.id;
      if (t.extraLabel || quiz.getCustomTypeExtraLabel(t.id)) fieldOn['extra:' + t.id] = true;
      newTypeIn.value = ''; newExtraIn.value = '';
      addTypeRow.style.display = 'none';
      renderTypeChips();
      refreshFieldChecks();
      updateExtraTip(); updateHint(); updatePreview();
      toastSuccess(`已添加题型「${t.label}」${t.extraLabel ? `（专属内容框「${t.extraLabel}」）` : ''}，已联动单题录入 / 导入识别，并出现在「纳入字段」`);
    } catch (e) { toastError(e && e.message ? e.message : '添加题型失败'); }
  };
  newTypeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAddType(); } });
  newExtraIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAddType(); } });
  addTypeRow.appendChild(newTypeIn);
  addTypeRow.appendChild(newExtraIn);
  addTypeRow.appendChild(tinyBtn('确定添加', BLUE, 'rgba(74,144,226,.12)', confirmAddType));
  addTypeRow.appendChild(tinyBtn('取消', 'var(--text-2)', 'var(--bg)', () => { addTypeRow.style.display = 'none'; newTypeIn.value = ''; newExtraIn.value = ''; }));
  renderTypeChips();
  box.appendChild(typeWrap);
  box.appendChild(addTypeRow);
  box.appendChild(batchExtraTip);
  updateExtraTip();

  // ---------- 分隔符格子（图4风格） ----------
  box.appendChild(tinyLabel('字段分隔符（点选；可自定义）'));
  // 显示标签与真实值分离：空格/换行用可见标签，解析时用真实字符
  const PRESET = [
    { v: '|', label: '|' }, { v: '，', label: '，' }, { v: ',', label: ',' }, { v: '、', label: '、' },
    { v: '；', label: '；' }, { v: ';', label: ';' }, { v: '：', label: '：' }, { v: ':', label: ':' },
    { v: '。', label: '。' }, { v: '.', label: '.' }, { v: '？', label: '？' }, { v: '?', label: '?' },
    { v: '！', label: '！' }, { v: '!', label: '!' }, { v: '—', label: '—' }, { v: '-', label: '-' },
    { v: '·', label: '·' }, { v: '/', label: '/' }, { v: '｜', label: '｜' },
    { v: ' ', label: '空格' }, { v: '\n', label: '↵' },
  ];
  let seps = PRESET.map(s => ({ ...s, on: s.v === '|' }));
  const sepWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '6px', borderRadius: '8px', background: 'var(--bg)', marginBottom: '6px' } });
  let delSelBtn = null;
  const renderSeps = () => {
    clear(sepWrap);
    seps.forEach(s => {
      sepWrap.appendChild(el('button', {
        type: 'button', text: s.label || s.v,
        title: s.on ? '已选，点击取消' : '点击选用',
        style: { minWidth: '26px', height: '24px', padding: '0 5px', fontSize: '12px', borderRadius: '6px', cursor: 'pointer', border: `1px solid ${s.on ? BLUE : 'var(--border, rgba(0,0,0,.15))'}`, background: s.on ? 'rgba(74,144,226,.12)' : 'var(--card)', color: s.on ? BLUE : 'var(--text)' },
        onClick: () => { s.on = !s.on; renderSeps(); updateHint(); updatePreview(); },
      }));
    });
    if (delSelBtn) delSelBtn.textContent = `删除选中(${seps.filter(s => s.on).length})`;
  };
  box.appendChild(sepWrap);

  const customIn = tinyInput('自定义分隔符，如 ###', '');
  customIn.style.flex = '1';
  customIn.style.minWidth = '90px';
  const sepTools = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' } }, [
    customIn,
    tinyBtn('添加', BLUE, 'rgba(74,144,226,.12)', () => {
      const v = customIn.value;
      if (!v) { toastError('请输入分隔符'); return; }
      const hit = seps.find(s => s.v === v);
      if (hit) hit.on = true; else seps.push({ v, label: v, on: true });
      customIn.value = ''; renderSeps(); updateHint(); updatePreview();
    }),
    tinyBtn('全选', 'var(--text-2)', 'var(--bg)', () => { seps.forEach(s => { s.on = true; }); renderSeps(); updateHint(); updatePreview(); }),
    tinyBtn('全不选', 'var(--text-2)', 'var(--bg)', () => { seps.forEach(s => { s.on = false; }); renderSeps(); updateHint(); updatePreview(); }),
  ]);
  delSelBtn = tinyBtn('删除选中(0)', RED, 'rgba(239,71,111,.08)', () => {
    const n = seps.filter(s => s.on).length;
    if (!n) { toastError('请先选中要删除的分隔符'); return; }
    seps = seps.filter(s => !s.on);
    renderSeps(); updateHint(); updatePreview(); toastSuccess(`已删除 ${n} 个`);
  });
  sepTools.appendChild(delSelBtn);
  box.appendChild(sepTools);
  renderSeps(); // 初次同步「删除选中(n)」计数

  // ---------- 纳入字段（答案之后，按勾选与自定义顺序；可留空但需占位） ----------
  // 选项 + 标准字段 + 自定义题型的专属内容字段（如 材料/背景）：每一项都可用 ↑ ↓ 调整顺序，顺序持久化保存
  const EXTRA_FIELDS = [
    ['analysis', '解析'], ['folder', '分类'], ['points', '考点'],
    ['year', '年份'], ['date', '日期'], ['source', '来源'], ['difficulty', '难度'],
  ];
  const FIELD_LABEL = Object.fromEntries(EXTRA_FIELDS);
  const BASE_FIELD_KEYS = ['options', ...EXTRA_FIELDS.map(([k]) => k)];
  const fieldOn = { options: true, analysis: true, folder: true, points: true, year: false, date: false, source: false, difficulty: false };
  box.appendChild(tinyLabel('纳入字段（勾选每行要包含的字段；答案后的字段按下列顺序，留空也要占位；每项都可用 ↑ ↓ 调整顺序）'));
  const fieldWrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 10px', marginBottom: '6px', alignItems: 'center' } });
  const fieldBoxes = [];
  const isCustomExtraKey = (k) => String(k).startsWith('extra:') && !!quiz.getCustomTypeExtraLabel(String(k).slice(6));
  const visibleFieldKeys = () => quiz.getBatchFieldOrder().filter(k => BASE_FIELD_KEYS.includes(k) || isCustomExtraKey(k));
  const addFieldCheck = (key, label, title) => {
    const cb = el('input', { type: 'checkbox', checked: !!fieldOn[key], title: title || '', style: { accentColor: BLUE, margin: '0 2px 0 0' } });
    cb.addEventListener('change', () => {
      fieldOn[key] = cb.checked;
      if (String(key).startsWith('extra:')) extraTouched[key] = true;
      updateHint(); updatePreview();
    });
    fieldBoxes.push([key, cb]);
    return el('label', { title: title || '', style: { display: 'inline-flex', alignItems: 'center', fontSize: '11px', color: 'var(--text-2)', cursor: 'pointer' } }, [cb, el('span', { text: label })]);
  };
  refreshFieldChecks = () => {
    clear(fieldWrap); fieldBoxes.length = 0;
    const keys = visibleFieldKeys();
    keys.forEach((key, idx) => {
      let label, title = '';
      if (key === 'options') {
        label = '选项';
        title = '勾选：题干后填写选项 A/B/C… 再填答案；取消：不写选项，直接 题干|答案|…';
      } else if (String(key).startsWith('extra:')) {
        const ct = quiz.getCustomType(key.slice(6));
        const lb = ct ? (quiz.getCustomTypeExtraLabel(ct.id) || ct.label) : '';
        label = lb;
        title = ct ? `自定义题型「${ct.label}」的专属内容框：勾选后每行可填写「${lb}」内容（支持 [[img:…]] 图片占位）` : '';
      } else {
        label = FIELD_LABEL[key];
      }
      const holder = el('span', { 'data-field-key': key, style: { display: 'inline-flex', alignItems: 'center', gap: '1px' } });
      holder.appendChild(addFieldCheck(key, label, title));
      const arrow = (dir, txt, disabled) => el('button', {
        type: 'button', text: txt, disabled,
        title: dir < 0 ? `上移「${label}」字段顺序` : `下移「${label}」字段顺序`,
        style: { padding: '0 3px', fontSize: '10px', lineHeight: '1.5', minHeight: '0', border: 'none', background: 'transparent', color: BLUE, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? '.3' : '1' },
        onClick: (e) => {
          e.preventDefault(); e.stopPropagation();
          if (quiz.moveBatchFieldOrder(key, dir)) {
            refreshFieldChecks();
            updateExtraTip(); updateHint(); updatePreview();
          }
        },
      });
      holder.appendChild(arrow(-1, '↑', idx === 0));
      holder.appendChild(arrow(1, '↓', idx === keys.length - 1));
      fieldWrap.appendChild(holder);
    });
  };
  box.appendChild(fieldWrap);
  refreshFieldChecks();
  const extraKeys = () => visibleFieldKeys().filter(k => k !== 'options' && fieldOn[k]);
  const fieldLabelOf = (k) => String(k).startsWith('extra:') ? (quiz.getCustomTypeExtraLabel(k.slice(6)) || quiz.typeText(k.slice(6), true)) : FIELD_LABEL[k];
  const fmtHint = el('div', { style: { fontSize: '10px', color: BLUE, background: 'rgba(74,144,226,.06)', borderRadius: '6px', padding: '5px 7px', lineHeight: '1.5', marginBottom: '6px' } });
  box.appendChild(fmtHint);

  const textIn = el('textarea', {
    placeholder: '每行一道题，例如：1+1等于几|2|3|4|5|B|||\n选项少的题留空占位：中国的首都是哪座城市|北京|上海|广州|||A|||',
    style: { width: '100%', minHeight: '140px', padding: '7px 8px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', lineHeight: '1.6', resize: 'vertical', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  });
  textIn.addEventListener('input', updatePreview);
  box.appendChild(textIn);
  batchTextarea = textIn;
  box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '5px', margin: '4px 0 6px', flexWrap: 'wrap' } }, [
    (() => {
      const imgBtn = tinyBtn('🖼 导入图片', BLUE, 'rgba(74,144,226,.08)', importBatchImages);
      imgBtn.title = '从本地选择图片（可多选），在光标处插入图片占位符并归属到所在字段';
      return imgBtn;
    })(),
    (() => {
      const impBtn = tinyBtn('📄 导入文件识别', BLUE, 'rgba(74,144,226,.08)', () => {
        openQuizImportModal({
          examMode: false,
          defaults: {
            folderId: pubFolderId,
            folderName: folderIn.value.trim(),
            date: dateIn.value || '',
            sourceName: sourceIn.value.trim(),
            difficulty: quiz.clampDifficulty(diffIn.value),
            analysis: analysisIn.value.trim(),
          },
          onDone: () => { mask.remove(); refresh(); },
        });
      });
      impBtn.title = '从 PDF / Word / Excel / 图片(OCR) / TXT 识别题目，支持无答案、一题一答案、章节共用答案、答案在题干后，并实时预览';
      return impBtn;
    })(),
    (() => {
      const pasteBtn = tinyBtn('📥 粘贴', BLUE, 'rgba(74,144,226,.08)', () => openTextareaPasteDialog(textIn));
      pasteBtn.title = '选择粘贴格式（带格式 / 纯文本 + 净化档位），从富文本窗口复制的内容会保留换行转为文字';
      return pasteBtn;
    })(),
    tinyBtn('填入示例', BLUE, 'rgba(74,144,226,.08)', () => {
      const active = activeSeps();
      const s = active.find(x => x !== '\n') || '|';
      const tail = extraKeys().map(() => s).join('');
      const ex = withOptions()
        ? `1+1等于几${s}2${s}3${s}4${s}5${s}6${s}B${tail}\n中国的首都是哪座城市${s}北京${s}上海${s}广州${s}${s}${s}A${tail}`
        : `中国的首都是哪里${s}北京${tail}\n地球是圆的吗${s}对${tail}`;
      textIn.value = ex; updatePreview();
    }),
  ]));

  const preview = el('div', { style: { fontSize: '10px', color: 'var(--text-2)', background: 'var(--card)', borderRadius: '8px', padding: '6px 8px', maxHeight: '104px', overflowY: 'auto', marginBottom: '8px' } });
  box.appendChild(preview);

  // ---------- 公共字段（每行未单独写时统一套用） ----------
  box.appendChild(tinyLabel('公共字段（行内未写时套用，可留空）'));
  const folderIn = tinyInput('分类名称', defaultFolder ? (defaultFolder.name || '') : '');
  let pubFolderId = defaultFolder ? (defaultFolder.id || null) : null;
  folderIn.addEventListener('input', () => { pubFolderId = null; });
  const dateIn = tinyInput('', '', 'date');
  const sourceIn = tinyInput('题目来源', '');
  const analysisIn = tinyInput('统一解析（可选）', '');
  const pubRow = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '6px', alignItems: 'center' } });
  [folderIn, dateIn, sourceIn].forEach(inp => { const w = el('div', { style: { flex: '1', minWidth: 0 } }, [inp]); w.style.flex = inp === dateIn ? '1.2' : '1'; pubRow.appendChild(w); });
  pubRow.appendChild(tinyBtn('📁', BLUE, 'rgba(74,144,226,.1)', () => openFolderPicker({
    title: '选择 / 新建分类', folderId: pubFolderId, allowNew: true,
    onPick: (id) => {
      pubFolderId = id;
      const f = id ? quiz.getFolders().find(x => x.id === id) : null;
      folderIn.value = f ? f.name : '';
    },
  })));
  // 给 📁 按钮补 title
  pubRow.lastChild.title = '选择 / 新建分类';
  box.appendChild(pubRow);
  box.appendChild(el('div', { style: { marginBottom: '8px' } }, [analysisIn]));
  const diffIn = el('input', { type: 'range', min: '1', max: '10', step: '1', value: '5', style: { flex: '1', accentColor: BLUE, margin: '0' } });
  const diffLbl = el('span', { text: '5 / 10', style: { fontSize: '11px', color: BLUE, flex: '0 0 auto', width: '42px', textAlign: 'right' } });
  diffIn.addEventListener('input', e => { diffLbl.textContent = `${e.target.value} / 10`; });
  box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' } }, [el('span', { text: '难度（1–10 级）', style: { fontSize: '11px', color: 'var(--text-2)', flex: '0 0 auto' } }), diffIn, diffLbl]));

  // ---------- 解析 ----------
  const escapeRe = (s) => s === '\n' ? '\\n' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const activeSeps = () => seps.filter(s => s.on).map(s => s.v);
  const splitLine = (line, active) => {
    if (!active.length) return [line.trim()];
    return line.split(new RegExp(active.map(escapeRe).join('|'), 'g')).map(s => s.trim());
  };
  const isBuiltinChoice = (t) => t === 'single' || t === 'multiple';
  const supportsOptions = (t) => isBuiltinChoice(t) || quiz.isCustomType(t);
  const withOptions = () => fieldOn.options && supportsOptions(type);

  function parseBatch() {
    const active = activeSeps();
    if (!active.length) return { list: [], errors: ['请至少选择一个分隔符'] };
    const hasNl = active.includes('\n');
    // 换行作分隔符时，题目之间用空行分隔；否则每行一道题
    const blocks = hasNl ? textIn.value.split(/\n\s*\n/) : textIn.value.split(/\r?\n/);
    const lines = blocks.map(s => s.trim()).filter(Boolean);
    const list = [], errors = [];
    const keys = extraKeys();
    const tail = keys.length;
    lines.forEach((line, li) => {
      const f = splitLine(line, active);
      let stem, answer, opts = [], extra = {};
      // 选项布局：须勾选「选项」；选择题必为选项布局，自定义题型按字段数量自动判断
      const optLayout = fieldOn.options && (isBuiltinChoice(type) || (quiz.isCustomType(type) && f.length > 2 + tail));
      if (optLayout) {
        const min = 3 + tail; // 题干 + 至少 2 个选项 + 答案 + 纳入字段
        if (f.length < min) { errors.push(`第 ${li + 1} 题：字段不足（至少 ${min} 段，实际 ${f.length}）`); return; }
        const ansIdx = f.length - 1 - tail;
        stem = f[0];
        // 选项个数可不同：不足的位置留空占位（连写分隔符产生空字段），过滤空字段后按顺序赋 A/B/C…；答案与纳入字段仍从行尾对齐
        opts = f.slice(1, ansIdx).filter(Boolean);
        answer = f[ansIdx] || '';
        keys.forEach((k, i) => { extra[k] = (f[ansIdx + 1 + i] || '').trim(); });
        if (opts.length < 2) { errors.push(`第 ${li + 1} 题：选项不足 2 个`); return; }
      } else {
        const need = 2 + tail;
        if (f.length < need) { errors.push(`第 ${li + 1} 题：字段不足（需要 ${need} 段，实际 ${f.length}）`); return; }
        stem = f[0]; answer = f[1];
        keys.forEach((k, i) => { extra[k] = (f[2 + i] || '').trim(); });
      }
      if (!stem) { errors.push(`第 ${li + 1} 题：题干为空`); return; }
      if (!answer) { errors.push(`第 ${li + 1} 题：答案为空`); return; }
      const hasImgTok = (s) => /\[\[img:[A-Za-z0-9_-]+\]\]/.test(String(s || ''));
      if (type === 'multiple' && !hasImgTok(answer)) answer = answer.split(/[,，、\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean).join(',');
      else if (type === 'judge' && !hasImgTok(answer)) {
        if (/^(对|√|是|t|y|true|1)$/i.test(answer)) answer = '对';
        else if (/^(错|×|否|f|n|false|0)$/i.test(answer)) answer = '错';
      } else answer = answer.trim();
      const date = extra.date || dateIn.value || '';
      const yrp = quiz.parseYearRegion(extra.year);
      const stemR = splitBatchField(stem);
      const ansR = splitBatchField(answer);
      const analysisRaw = extra.analysis || analysisIn.value.trim();
      const analysisR = splitBatchField(analysisRaw);
      // 专属内容字段（自定义题型「材料」等，来自纳入字段）：优先取当前题型对应字段；只勾选一个时也兼容其他题型录材料
      let extraRaw = '';
      if (quiz.isCustomType(type)) extraRaw = extra['extra:' + type] || '';
      if (!extraRaw) {
        const cks = keys.filter(k => String(k).startsWith('extra:'));
        if (cks.length === 1) extraRaw = extra[cks[0]] || '';
      }
      const extraR = extraRaw ? splitBatchField(extraRaw) : null;
      const qData = {
        source: 'manual', type, stem: stemR.plain,
        options: opts.map((t, i) => {
          const r = splitBatchField(t);
          const o = { key: optionKeyAt(i), text: r.plain };
          if (r.html) o.html = r.html;
          return o;
        }),
        answer: ansR.plain,
        analysis: analysisR.plain,
        points: extra.points ? extra.points.split(/[,，、]/).map(s => s.trim()).filter(Boolean) : [],
        folderName: extra.folder || folderIn.value.trim(),
        folderId: extra.folder ? null : pubFolderId,
        date,
        year: yrp.year > 0 ? yrp.year : (date ? parseInt(date.slice(0, 4), 10) : new Date().getFullYear()),
        region: yrp.region || '',
        sourceName: extra.source || sourceIn.value.trim(),
        difficulty: (() => {
          const raw = String(extra.difficulty || '').trim();
          const n = Number(raw);
          return raw !== '' && isFinite(n) && n > 0 ? quiz.clampDifficulty(n) : quiz.clampDifficulty(diffIn.value);
        })(),
      };
      if (stemR.html) qData.stemHtml = stemR.html;
      if (ansR.html) qData.answerHtml = ansR.html;
      if (analysisR.html) qData.analysisHtml = analysisR.html;
      if (extraR && extraR.plain) qData.extraText = extraR.plain;
      if (extraR && extraR.html) qData.extraHtml = extraR.html;
      list.push(qData);
    });
    return { list, errors };
  }

  function updateHint() {
    const active = activeSeps();
    const d = active.find(x => x !== '\n' && x !== ' ') || (active.includes(' ') ? '空格' : '↵');
    const tail = extraKeys().map(k => fieldLabelOf(k)).join(d);
    const tailStr = tail ? `${d}${tail}（留空占位）` : '';
    const head = active.includes('\n') ? '题目之间空一行；' : '每行一道题；';
    const noOptNote = !fieldOn.options && supportsOptions(type) ? '（已取消「选项」：按无选项录入）' : '';
    fmtHint.textContent = head + noOptNote + (withOptions()
      ? (quiz.isCustomType(type)
        ? `自定义题型：题干${d}选项A${d}选项B…${d}答案${tailStr}　·　选项至少 2 个；无选项时也可写成 题干${d}答案${tailStr}`
        : `题干${d}选项A${d}选项B${d}选项C${d}选项D${d}选项E${d}答案${tailStr}　·　选项至少 2 个；选项更少时留空占位（连写分隔符跳过，如只有 ABC：题干${d}A${d}B${d}C${d}${d}${d}答案…）`)
      : `题干${d}答案${tailStr}`);
  }

  function updatePreview() {
    const r = parseBatch();
    clear(preview);
    if (!textIn.value.trim()) { preview.textContent = '粘贴文本后，这里实时显示识别结果'; return; }
    preview.appendChild(el('div', { text: `识别 ${r.list.length} 道${r.errors.length ? ` · 跳过 ${r.errors.length} 行` : ''}`, style: { fontWeight: '700', color: r.list.length ? GREEN : RED, marginBottom: '3px' } }));
    r.list.slice(0, 3).forEach((q, i) => {
      preview.appendChild(el('div', { text: `${i + 1}. ${q.stem.slice(0, 26)} → ${q.options.map(o => o.key).join('')} 答:${String(q.answer).slice(0, 12)}`, style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }));
    });
    r.errors.slice(0, 3).forEach(e => preview.appendChild(el('div', { text: '⚠ ' + e, style: { color: RED } })));
    if (r.errors.length > 3) preview.appendChild(el('div', { text: `另有 ${r.errors.length - 3} 处问题`, style: { color: RED } }));
  }

  function saveAll() {
    const r = parseBatch();
    if (!r.list.length) { toastError('没有可保存的题目，请检查格式或分隔符'); return; }
    quiz.saveQuestions(r.list);
    mask.remove();
    toastSuccess(`已保存 ${r.list.length} 道题${r.errors.length ? `，跳过 ${r.errors.length} 行` : ''}`);
    refresh();
  }

  updateHint(); updatePreview();
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
  setTimeout(() => textIn.focus(), 0);
}
