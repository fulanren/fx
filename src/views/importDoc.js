import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { dbPut } from '../db.js';
import { cleanPastedText } from '../utils/pasteClean.js';


// ============ 富文本粘贴工具（Word/Excel 格式保留） ============
// 说明：Word/Excel 复制出的 HTML 带大量私有标签(mso/o:p/xml 等)，
// 这里做白名单清洗，只保留可见格式（字体/颜色/加粗/下划线/表格等）。
const RICH_KEEP_TAGS = new Set(['B','STRONG','I','EM','U','S','STRIKE','SUB','SUP','FONT','SPAN','A','BR','P','DIV','UL','OL','LI','H1','H2','H3','H4','H5','H6','TABLE','THEAD','TBODY','TR','TD','TH']);
const RICH_DROP_TAGS = new Set(['SCRIPT','STYLE','HEAD','META','LINK','TITLE','IFRAME','OBJECT','SVG','FORM','INPUT','BUTTON','TEXTAREA','SELECT']);
const RICH_KEEP_STYLE = ['color', 'background', 'background-color', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'font-family'];
// 宽松保留：除 Office 私有/不可见属性外，所有能影响外观的样式都保留
// （字号/颜色/字体/加粗/下划线/对齐/行高/字距/边距/边框……都可能承载原文档格式）
const RICH_DROP_STYLE_PREFIX = ['mso-', '-ms-', '-webkit-', '-moz-', '-o-'];
const RICH_DROP_STYLE_EXACT = ['display', 'position', 'float', 'left', 'right', 'top', 'bottom', 'z-index', 'visibility', 'overflow', 'overflow-x', 'overflow-y', 'cursor', 'zoom', 'behavior', 'content', 'quotes'];
// 核心：把 Word/Excel HTML 的 <style> class 样式内联化，做到"原样保真、脱离 style 块也能显示"
function isVisibleStyle(prop) {
  const p = String(prop || '').trim().toLowerCase();
  if (!p) return false;
  if (/^(mso-|-[a-z]+-)/.test(p)) return false;
  const drop = ['display', 'position', 'float', 'left', 'right', 'top', 'bottom', 'z-index',
    'visibility', 'overflow', 'overflow-x', 'overflow-y', 'cursor', 'zoom', 'behavior',
    'content', 'quotes', 'tab-size', 'layout-grid', 'mso-number-format', '-ms-interpolation-mode'];
  if (drop.includes(p)) return false;
  return true;
}

function parseCssRules(cssText) {
  const rules = [];
  const clean = String(cssText || '').replace(/<!--|-->/g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const selText = m[1].trim();
    const decls = m[2].trim();
    if (!selText || !decls || selText.startsWith('@')) continue;
    const selectors = selText.split(',').map(s => s.trim()).filter(Boolean);
    rules.push({ selectors, decls });
  }
  return rules;
}

function applyDeclString(el, declStr) {
  String(declStr || '').split(';').forEach(d => {
    const i = d.indexOf(':');
    if (i < 0) return;
    const prop = d.slice(0, i).trim().toLowerCase();
    const val = d.slice(i + 1).trim();
    if (!prop || !val || !isVisibleStyle(prop)) return;
    try { el.style.setProperty(prop, val); } catch (e) {}
  });
}

function inlineStylesheets(html) {
  if (!html) return '';
  let doc;
  try { doc = new DOMParser().parseFromString(String(html), 'text/html'); }
  catch (e) { return String(html); }
  const styleTexts = Array.from(doc.querySelectorAll('style')).map(s => s.textContent || '').join('\n');
  const rules = parseCssRules(styleTexts);
  const allEls = Array.from(doc.body.querySelectorAll('*'));
  allEls.forEach(el => {
    const originalInline = el.getAttribute('style') || '';
    // class 规则按出现顺序应用，后出现的覆盖先出现的
    rules.forEach(r => {
      r.selectors.forEach(sel => {
        let matched = false;
        try { matched = el.matches(sel); } catch (e) { return; }
        if (matched) applyDeclString(el, r.decls);
      });
    });
    // 元素原有内联样式优先级最高，最后覆盖
    applyDeclString(el, originalInline);
    // <font color/size/face> 转内联
    if (el.tagName === 'FONT') {
      const color = el.getAttribute('color');
      const face = el.getAttribute('face');
      const size = el.getAttribute('size');
      if (color) el.style.setProperty('color', color);
      if (face) el.style.setProperty('font-family', face);
      if (size && /^[1-7]$/.test(size)) {
        const map = { '1': '10px', '2': '13px', '3': '16px', '4': '18px', '5': '24px', '6': '32px', '7': '48px' };
        el.style.setProperty('font-size', map[size]);
      }
    }
  });
  // 样式已内联，删除 style 块（避免污染卡片所在页面全局样式）
  Array.from(doc.querySelectorAll('style')).forEach(s => s.remove());
  // 解包 Office 私有标签（保留内容）
  const privates = ['o:p', 'v:shape', 'v:rect', 'v:line', 'v:roundrect', 'w:pict', 'xml'];
  privates.forEach(tag => {
    Array.from(doc.body.querySelectorAll(tag)).forEach(el => {
      if (!el.parentNode) return;
      while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
      el.remove();
    });
  });
  return doc.body.innerHTML;
}

function preserveRichHtml(html) {
  if (!html) return '';
  try { window.__kgRawPasteHtml = String(html); } catch (e) {}
  let doc;
  try { doc = new DOMParser().parseFromString(String(html), 'text/html'); }
  catch (e) { return String(html); }
  // 1) 样式内联化（核心）
  const inlined = inlineStylesheets(doc.documentElement.outerHTML);
  // 2) 安全清理：删除可执行/表单类标签与事件属性，但保留全部样式/class/表格
  try { doc = new DOMParser().parseFromString('<body>' + inlined + '</body>', 'text/html'); }
  catch (e) { return inlined; }
  const DROP = ['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'META', 'LINK', 'TITLE', 'BASE', 'STYLE'];
  Array.from(doc.body.querySelectorAll('*')).forEach(el => {
    if (DROP.includes(el.tagName.toUpperCase())) { el.remove(); return; }
    Array.from(el.attributes).forEach(a => {
      const n = a.name.toLowerCase();
      if (n.startsWith('on')) el.removeAttribute(a.name);
      if ((n === 'href' || n === 'src') && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    });
  });
  const out = doc.body.innerHTML;
  try { window.__kgCleanPasteHtml = out; } catch (e) {}
  return out;
}

// 文本转义（原块内，保真核心未含，单独补回）
function richEscapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 兼容旧调用点：清洗入口 = 保真内联（不再丢样式）
function sanitizeRichHtml(html) {
  return preserveRichHtml(html);
}


// 依据净化模式清理 HTML 里文本节点的行内空白（保留 Tab 分隔 / 块级换行）
// 批量解析里「换行 = 一张卡片」，所以这里的 all 只清行内、保留换行；br 才是把多行并成一行。
function purifyRichHtml(html, cleanMode) {
  if (cleanMode === 'none' || !html) return html;
  let src = html;
  if (cleanMode === 'br') {
    // 去换行：<br> 与块级标签边界都删掉 → 整段并成一行（只生成一张卡）
    src = src.replace(/<br\s*\/?>/gi, '')
      .replace(/<\/?(?:p|div|li|h[1-6]|tr|blockquote|section|article|pre)(?:\s[^>]*)?>/gi, '');
  }
  let doc;
  try { doc = new DOMParser().parseFromString('<body>' + src + '</body>', 'text/html'); }
  catch (e) { return src; }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(n => {
    let v = n.nodeValue;
    if (cleanMode === 'space') v = v.replace(/ {2,}/g, ' ');
    else if (cleanMode === 'newline' || cleanMode === 'br') v = v.replace(/[\r\n]+/g, '').replace(/ +/g, '');
    else if (cleanMode === 'all') v = v.replace(/[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g, '');
    n.nodeValue = v;
  });
  return doc.body.innerHTML;
}

// 把富文本框 DOM 拆成「行」，每行保留 HTML 片段（Excel 表格按 <tr> 拆行、<td> 用 Tab 连接）
function richEditorToLines(editor) {
  const lines = [];
  const pushLine = (rawHtml) => {
    const tmp = document.createElement('div');
    tmp.innerHTML = rawHtml;
    const txt = (tmp.textContent || '').replace(/\u00a0/g, ' ').trim();
    if (txt) lines.push(rawHtml.trim());
  };
  let buf = '';
  const flush = () => { if (buf) { pushLine(buf); buf = ''; } };
  const walk = (node) => {
    if (node.nodeType === 3) { buf += richEscapeHtml(node.nodeValue); return; }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') { flush(); return; }
    if (tag === 'table') {
      flush();
      Array.from(node.querySelectorAll('tr')).forEach(tr => {
        const cells = Array.from(tr.children).filter(c => ['td', 'th'].includes(c.tagName.toLowerCase()));
        if (!cells.length) return;
        pushLine(cells.map(c => c.innerHTML.trim()).join('\t'));
      });
      return;
    }
    if (['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
      flush();
      pushLine(node.innerHTML);
      return;
    }
    if (tag === 'ul' || tag === 'ol') { node.childNodes.forEach(walk); return; }
    buf += node.outerHTML;
  };
  Array.from(editor.childNodes).forEach(walk);
  flush();
  return lines;
}

// 把一行 HTML 按分隔符拆成 [词语HTML, 解释HTML]，HTML 标签不被切断
function splitLineHtml(lineHtml) {
  const tmp = document.createElement('div');
  tmp.innerHTML = lineHtml;
  // 每行的分隔符优先级：Tab > 竖线 > 连续破折号/横线 > 3+空格。
  // 用单个正则一次匹配完整分隔符串，避免 “--” 在 “---” 上只吃掉两个横线、残留一个。
  const SEP_RE = /\t+|\|+|\u2014{1,2}|-{2,}| {3,}|\u00a0{3,}/;
  let found = null;
  const walker = document.createTreeWalker(tmp, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    const m = SEP_RE.exec(n.nodeValue);
    if (m) { found = { node: n, index: m.index, len: m[0].length }; break; }
  }
  if (!found) return [lineHtml.trim(), ''];
  const leftRange = document.createRange();
  leftRange.setStart(tmp, 0);
  leftRange.setEnd(found.node, found.index);
  const rightRange = document.createRange();
  rightRange.setStart(found.node, found.index + found.len);
  rightRange.setEnd(tmp, tmp.childNodes.length);
  const l = document.createElement('div');
  const r = document.createElement('div');
  l.appendChild(leftRange.cloneContents());
  r.appendChild(rightRange.cloneContents());
  const tidy = (div) => {
    while (div.firstChild && div.firstChild.nodeType === 3 && !div.firstChild.nodeValue.trim()) div.removeChild(div.firstChild);
    while (div.lastChild && div.lastChild.nodeType === 3 && !div.lastChild.nodeValue.trim()) div.removeChild(div.lastChild);
    return div.innerHTML.trim();
  };
  return [tidy(l), tidy(r)];
}

// 富文本框占位提示样式（幂等注入）
function ensureRichPasteStyle() {
  if (document.getElementById('kg-rich-paste-style')) return;
  const s = document.createElement('style');
  s.id = 'kg-rich-paste-style';
  s.textContent = '[data-kg-placeholder]:empty::before{content:attr(data-kg-placeholder);color:var(--text-3,#aaa);pointer-events:none;}';
  document.head.appendChild(s);
}

// 全局变量，防止重复解析
let isImporting = false;

// ============ 目标章节解析 / 待处理数据读取 / 重名自动加后缀 ============
// 以下每个函数都带降级保护：任一依赖缺失或异常时，退回稳定版行为，绝不抛出致命错误。

// 统一解析目标归属：章节层已废弃，直接把「文件夹 ID」当归属。
// 卡片归属字段 taskId 与 chapterId 在 store 层互为镜像，所以返回文件夹 ID 即可，绝不新建子层。
function resolveTargetChapterId(taskId, taskName) {
  if (taskId && typeof store.getTask === 'function' && store.getTask(taskId)) return taskId;
  return null;
}

// 读取本次待处理的卡片（移动=页面选中集合，其余=剪贴板）；任何异常都返回空数组。
function collectSelectedItems(actionText) {
  try {
    if (actionText === '移动') {
      if (!window.ptSelected || typeof store.getPoint !== 'function') return [];
      return Array.from(window.ptSelected).map(id => store.getPoint(id)).filter(Boolean);
    }
    const raw = localStorage.getItem('kg_clipboard_points');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

// HTML -> 纯文本（去除全部空白），用于重名比较
function getPureText(html) {
  if (!html) return '';
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
}

// 确认框：优先用项目原生 confirmBox（动态加载，模块缺失不会导致本模块加载失败），
// 加载失败或未导出该函数时降级为浏览器原生 confirm。
async function askConfirm(title, message, confirmText) {
  try {
    const mod = await import('../ui/confirm.js');
    if (typeof mod.confirmBox === 'function') {
      return await mod.confirmBox({ title: title, message: message, confirmText: confirmText });
    }
  } catch (e) { /* 模块不存在或被移除：静默降级 */ }
  return window.confirm(title + '\n' + message);
}

// 重名检测：发现重名时询问是否自动加 (1)(2) 后缀。
// 返回处理后的数组；用户取消返回 null；检测过程任何异常都返回原数组（不阻断导入/移动）。
async function applyDuplicateSuffix(items, chapterId) {
  let existingTexts = [];
  try {
    const existingPoints = store.getPoints(chapterId) || [];
    existingTexts = existingPoints.map(p => getPureText(p.content));
  } catch (e) {
    return items;
  }

  let hasDuplicates = false;
  items.forEach(p => {
    const pText = getPureText(p.content);
    const baseText = pText.replace(/\s*\(\d+\)$/, '');
    if (baseText && existingTexts.some(t => t === pText || t === baseText || t.startsWith(baseText + '('))) {
      hasDuplicates = true;
    }
  });
  if (!hasDuplicates) return items;

  const ok = await askConfirm('发现重名',
    '目标文件夹中已存在同名卡片。\n是否要自动加上 (1)、(2) 后缀继续保存？',
    '加后缀保存');
  if (!ok) return null;

  return items.map(p => {
    // 先剥离自带后缀，避免 A (1) 变成 A (1) (2)
    const baseText = getPureText(p.content).replace(/\s*\(\d+\)$/, '');
    if (!baseText) return p;
    let counter = 1;
    while (existingTexts.includes(baseText + ' (' + counter + ')') ||
      existingTexts.includes(baseText + '(' + counter + ')')) {
      counter++;
      if (counter > 500) break; // 防御性上限，绝不死循环
    }
    return { ...p, content: p.content + ' <span>(' + counter + ')</span>' };
  });
}


// 选择导入方式
export function globalImportDocModal(presetFolderId = null) {
  if (isImporting) return toastError('正在导入中，请稍候...');

  // 从文件夹页悬浮球的「导入文件」进来时，已经知道目标文件夹，就不再让用户选一遍
  const pickTarget = (cb) => {
    if (presetFolderId && store.getTask && store.getTask(presetFolderId)) return cb(presetFolderId);
    chooseTargetChapter(false, cb);
  };

  const mask = el('div', { class: 'confirm-mask' }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '440px' } }, [
      el('h3', { text: '📄 文档导入 / 批量解析' }),
      el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '请选择导入模式：' }),

      el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
        // 直接批量解析
        el('button', {
          class: 'btn btn-primary', text: '⁂ 一键批量解析文本 (从 Excel/Word 复制)',
          onClick: () => {
            mask.remove();
            openDirectBatchParser();
          }
        }),

        el('button', {
          class: 'btn btn-ghost', text: '📑 智能解析大纲（导入文件）',
          onClick: () => {
            mask.remove();
            uploadFile(true);
          }
        }),

        // 【新增】Excel/Word 直导入（保留颜色/字号等格式）
        el('button', {
          class: 'btn btn-primary', text: '📊 Excel/Word 直导入（保留颜色字号）',
          style: { background: 'var(--primary-dark)', color: '#fff' },
          onClick: () => {
            mask.remove();
            pickTarget((chapterId) => importOfficeFile(chapterId));
          }
        }),

        // 全部作为纯知识点（导入到当前文件夹）
        el('button', {
          class: 'btn btn-ghost', text: '📄 全部作为纯知识点（导入到当前文件夹）',
          onClick: () => {
            mask.remove();
            pickTarget((chapterId) => uploadFile(false, chapterId));
          }
        }),
      ]),
      el('div', { class: 'confirm-actions', style: { marginTop: '16px' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}

// 导入文件前的「预览 + 确认」：选完文件先弹窗，确认后才真正解析写库
function confirmFileImport(file, modeLabel, targetName) {
  return new Promise((resolve) => {
    const size = file.size || 0;
    const sizeText = size < 1024 ? size + ' B' : size < 1024 * 1024 ? (size / 1024).toFixed(1) + ' KB' : (size / 1024 / 1024).toFixed(2) + ' MB';
    const ext = (file.name.split('.').pop() || '').toLowerCase();

    const previewBox = el('div', {
      style: { marginTop: '10px', padding: '10px', background: 'var(--bg)', borderRadius: '8px', fontSize: '12px', color: 'var(--text-2)', maxHeight: '180px', overflowY: 'auto', textAlign: 'left', whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
      text: '⏳ 正在生成内容预览…'
    });
    const info = (label, value) => el('div', { style: { display: 'flex', gap: '8px', marginBottom: '3px', fontSize: '12px' } }, [
      el('span', { style: { color: 'var(--text-2)', minWidth: '64px', fontSize: '12px' }, text: label }),
      el('b', { style: { color: 'var(--text)', fontWeight: '600', fontSize: '12px' }, text: String(value || '') })
    ]);

    const mask = el('div', { class: 'confirm-mask' });
    const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '460px', textAlign: 'left' } }, [
      el('h3', { text: '👀 导入文件预览', style: { marginBottom: '12px' } }),
      info('📄 文件名：', file.name),
      info('📦 大小：', sizeText),
      info('🎯 模式：', modeLabel),
      info('📁 目标：', targetName || '（未指定）'),
      previewBox,
      el('div', { class: 'confirm-actions', style: { marginTop: '16px', justifyContent: 'flex-end', gap: '8px' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => { mask.remove(); resolve(false); } }),
        el('button', { class: 'btn btn-primary', text: '✅ 确认导入', onClick: () => { mask.remove(); resolve(true); } })
      ])
    ]);
    mask.appendChild(box);
    document.body.appendChild(mask);

    if (ext === 'txt' || ext === 'md') {
      file.text().then(txt => {
        if (!previewBox.isConnected) return;
        const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 8);
        previewBox.textContent = lines.length ? '内容预览（前 8 行）：\n' + lines.map(l => '· ' + l).join('\n') : '（文件为空或无可预览文本）';
      }).catch(() => { if (previewBox.isConnected) previewBox.textContent = '（内容预览读取失败，可直接确认导入）'; });
    } else if (ext === 'xlsx') {
      (async () => {
        try {
          const { ensureJsZipAsync } = await import('../utils/deps.js');
          if (!await ensureJsZipAsync()) throw new Error('打包组件未加载，请检查网络后重试');
          const rows = await parseXlsxFile(file);
          if (!previewBox.isConnected) return;
          const lines = rows.slice(0, 6).map((cells, i) => {
            const html = cells.map(c => c.html || richEscapeHtml(c.text || '')).join(' &nbsp;|&nbsp; ');
            return `<div style="margin-bottom:3px;"><span style="color:var(--text-3);">${i + 1}.</span> ${html || '（空行）'}</div>`;
          });
          previewBox.innerHTML = `📊 内容预览（前 ${Math.min(6, rows.length)} / ${rows.length} 行，每行 = 1 张卡片）：<div style="margin-top:6px;">${lines.join('') || '（表格为空）'}</div>`;
        } catch (err) {
          if (previewBox.isConnected) previewBox.textContent = '📊 Excel 表格：将按行解析为卡片，保留单元格颜色、字号等格式。\n（内容预览失败：' + err.message + '，确认后仍可正常导入）';
        }
      })();
    } else if (ext === 'docx') {
      (async () => {
        try {
          if (!window.mammoth) throw new Error('Word 解析库未加载');
          const arrayBuffer = await file.arrayBuffer();
          const result = await window.mammoth.convertToHtml({ arrayBuffer });
          const doc = new DOMParser().parseFromString(result.value, 'text/html');
          const blocks = Array.from(doc.body.children)
            .filter(n => (n.textContent || '').trim()).slice(0, 8);
          if (!previewBox.isConnected) return;
          previewBox.innerHTML = `📝 内容预览（前 ${blocks.length} 段，每段 = 1 张卡片）：<div style="margin-top:6px;">` +
            blocks.map((b, i) => `<div style="margin-bottom:3px;"><span style="color:var(--text-3);">${i + 1}.</span> ${b.outerHTML}</div>`).join('') + '</div>';
        } catch (err) {
          if (previewBox.isConnected) previewBox.textContent = '📝 Word 文档：将按段落解析为卡片，保留加粗、颜色、字号与图片。\n（内容预览失败：' + err.message + '，确认后仍可正常导入）';
        }
      })();
    } else {
      previewBox.textContent = '（此类型暂无内容预览，确认后将直接解析导入）';
    }
  });
}

// 创建带进度的等待遮罩
function createLoadingMask(title) {
  const textEl = el('div', { style: { marginTop: '12px', fontSize: '14px', fontWeight: '600', color: 'var(--primary-dark)' }, text: title });
  const subTextEl = el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginTop: '4px' }, text: '请勿关闭页面...' });
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999, flexDirection: 'column' } }, [
    el('div', { style: { background: 'var(--card)', padding: '24px', borderRadius: '16px', boxShadow: 'var(--shadow-lg)', display: 'flex', flexDirection: 'column', alignItems: 'center' } }, [
      el('div', { style: { fontSize: '32px', animation: 'spin 1s linear infinite' }, text: '⚙️' }),
      textEl,
      subTextEl
    ])
  ]);
  document.body.appendChild(mask);
  return {
    update: (msg) => { textEl.textContent = msg; },
    close: () => { mask.remove(); }
  };
}

// 智能解析纯文本大纲
async function parseOutlineToDB(text, onProgress) {
  let currentTask = null;
  let currentChapter = null;
  let countT = 0, countC = 0, countP = 0;

  // 层级约定（章节层已废弃，全部映射成文件夹层级）：
  //   # 名称 / # 文件夹：名称        → 顶层文件夹
  //   ## 名称 / ## 文件夹：名称      → 当前文件夹下的子文件夹（兼容旧的「## 章节：」）
  //   ### 知识点：内容 / ### 内容    → 一张卡片
  const topFolderRegex = /^#\s+(?:文件夹[：:]\s*)?(.+)$/;
  const subFolderRegex = /^##\s+(?:文件夹|章节)?[：:]?\s*(.+)$/;
  const pointHeadRegex = /^###\s*(?:知识点[：:]\s*)?(.+)$/;
  const explanationRegex = /^(解释|解析)[：:]\s*(.*)$/;

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line) continue;

    // 二级标题 → 当前文件夹下的子文件夹（必须先于 # 判断，否则「## 文件夹：x」会被当成顶层）
    const subMatch = line.match(subFolderRegex);
    if (subMatch) {
      const name = subMatch[1].trim();
      if (!currentTask) { currentTask = store.createTask({ name: '默认导入文件夹' }); countT++; }
      currentChapter = store.createTask({ name, parentId: currentTask.id });
      countC++;
      if (onProgress) onProgress(`正在创建子文件夹：${name}`);
      continue;
    }

    // 一级标题 → 顶层文件夹
    const topMatch = line.match(topFolderRegex);
    if (topMatch) {
      const name = topMatch[1].trim();
      currentTask = store.createTask({ name });
      countT++;
      currentChapter = null;
      if (onProgress) onProgress(`正在创建文件夹：${name}`);
      continue;
    }

    // 卡片行：支持「### 知识点：内容」、- 、1. 或纯文本
    const headMatch = line.match(pointHeadRegex);
    if (headMatch) line = headMatch[1].trim();

    if (!currentTask) { currentTask = store.createTask({ name: '默认导入文件夹' }); countT++; }
    if (!currentChapter) { currentChapter = currentTask; }

    let content = line.replace(/^[-*]\s*/, '').replace(/^\d+\.\s*/, '');
    let explanation = '';

    // 检查是否是解释（如果下一行有解释）
    if (i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      const expMatch = nextLine.match(explanationRegex);
      if (expMatch) {
        explanation = expMatch[2].trim();
        i++; // 跳过下一行
      }
    }

    if (content) {
      store.createPoint({ taskId: currentChapter.id, content, explanation });
      countP++;
      if (countP % 10 === 0 && onProgress) onProgress(`已处理 ${countP} 个知识点...`);
    }
  }
  return { countT, countC, countP };
}


// ============ 方案1：xlsx 文件直导入（用 JSZip 解析 Office Open XML，完整保留样式） ============
// 项目自托管 JSZip（ocr-assets/jszip/jszip.min.js），按需补载，无需外部 CDN 也能解析。
// 只读取当前激活工作表第一张，按行拆分；第1列=内容，第2列=解释，整行样式内联化。
async function parseXlsxFile(file, onProgress) {
  const { ensureJsZipAsync } = await import('../utils/deps.js');
  const JSZip = await ensureJsZipAsync();
  if (!JSZip) throw new Error('打包组件未加载，请检查网络后重试');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const readTxt = async (name) => {
    const f = zip.file(name);
    return f ? await f.async('string') : '';
  };

  // 1) 共享字符串
  const shared = [];
  const ss = await readTxt('xl/sharedStrings.xml');
  if (ss) {
    const d = new DOMParser().parseFromString(ss, 'application/xml');
    Array.from(d.getElementsByTagName('si')).forEach(si => {
      shared.push(Array.from(si.getElementsByTagName('t')).map(t => t.textContent || '').join(''));
    });
  }

  // 2) 样式：fonts / cellXfs -> 内联 style 串
  const fonts = [], cellXfs = [];
  const st = await readTxt('xl/styles.xml');
  if (st) {
    const d = new DOMParser().parseFromString(st, 'application/xml');
    Array.from(d.getElementsByTagName('font')).forEach(f => {
      let css = '';
      const color = f.getElementsByTagName('color')[0];
      if (color) {
        const rgb = color.getAttribute('rgb');
        if (rgb) css += 'color:#' + rgb.slice(-6) + ';';
        else if (color.getAttribute('theme')) css += ''; // 主题色无法直接映射，跳过
      }
      const sz = f.getElementsByTagName('sz')[0];
      if (sz) css += 'font-size:' + parseFloat(sz.getAttribute('val')) + 'pt;';
      const name = f.getElementsByTagName('name')[0];
      if (name) css += 'font-family:' + name.getAttribute('val') + ';';
      if (f.getElementsByTagName('b').length) css += 'font-weight:700;';
      if (f.getElementsByTagName('i').length) css += 'font-style:italic;';
      if (f.getElementsByTagName('u').length) css += 'text-decoration:underline;';
      fonts.push(css);
    });
    const xfs = d.getElementsByTagName('cellXfs')[0];
    if (xfs) Array.from(xfs.getElementsByTagName('xf')).forEach(xf => {
      const fi = parseInt(xf.getAttribute('fontId') || '0', 10);
      cellXfs.push(fonts[fi] || '');
    });
  }

  // 3) 工作表（取第一张 sheet1，或 workbook 指定的第一张）
  let sheetPath = 'xl/worksheets/sheet1.xml';
  if (!zip.file(sheetPath)) {
    const names = Object.keys(zip.files).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    if (names.length) sheetPath = names.sort()[0];
  }
  const sheetXml = await readTxt(sheetPath);
  if (!sheetXml) return [];
  const sd = new DOMParser().parseFromString(sheetXml, 'application/xml');
  const rows = [];
  Array.from(sd.getElementsByTagName('row')).forEach(row => {
    const cells = [];
    Array.from(row.getElementsByTagName('c')).forEach(c => {
      const t = c.getAttribute('t');
      const sIdx = parseInt(c.getAttribute('s') || '0', 10);
      let val = '';
      if (t === 's') {
        const v = c.getElementsByTagName('v')[0];
        if (v) val = shared[parseInt(v.textContent, 10)] || '';
      } else if (t === 'inlineStr') {
        const isEl = c.getElementsByTagName('is')[0];
        if (isEl) val = Array.from(isEl.getElementsByTagName('t')).map(x => x.textContent || '').join('');
      } else {
        const v = c.getElementsByTagName('v')[0];
        if (v) val = v.textContent || '';
      }
      const style = cellXfs[sIdx] || '';
      const span = style ? '<span style="' + style + '">' + richEscapeHtml(val) + '</span>' : richEscapeHtml(val);
      cells.push({ text: val, html: span });
    });
    rows.push(cells);
  });
  return rows;
}

// 直接导入 docx/xlsx 文件到指定文件夹（格式保留）
async function importOfficeFile(targetChapterId) {
  if (isImporting) return toastError('正在导入中，请稍候...');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.docx,.xlsx';
  input.onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const ch = store.getTask(targetChapterId);
    const ok = await confirmFileImport(file, 'Excel/Word 直导入（保留格式）', ch ? ch.name : '（散落卡片）');
    if (!ok) return;
    isImporting = true;
    const loading = createLoadingMask('正在读取文件...');
    try {
      let count = 0;
      if (/\.xlsx$/i.test(file.name)) {
        loading.update('正在解析 Excel 表格...');
        const rows = await parseXlsxFile(file, (m) => loading.update(m));
        rows.forEach((cells, idx) => {
          if (idx % 20 === 0) loading.update(`已处理 ${idx} / ${rows.length} 行...`);
          const content = cells[0] ? cells[0].html : '';
          const explanation = cells[1] ? cells[1].html : '';
          const plain = cells.map(c => c.text).join('').replace(/\u00a0/g, ' ').trim();
          if (plain) {
            store.createPoint({ taskId: targetChapterId, content: content || richEscapeHtml(plain), explanation, contentFormat: 'html', explanationFormat: 'html' });
            count++;
          }
        });
      } else if (/\.docx$/i.test(file.name)) {
        if (!window.mammoth) { loading.close(); toastError('Word 解析库未加载，请刷新页面'); return; }
        loading.update('正在解析 Word 文档...');
        const arrayBuffer = await file.arrayBuffer();
        const result = await window.mammoth.convertToHtml({ arrayBuffer });
        // mammoth 输出的 HTML 保留加粗/斜体/标题/列表等；走保真内联化
        const rich = preserveRichHtml(result.value);
        const holder = document.createElement('div');
        holder.innerHTML = rich;
        const lines = [];
        Array.from(holder.childNodes).forEach(n => {
          if (n.nodeType === 3) { const t = (n.textContent || '').trim(); if (t) lines.push(richEscapeHtml(t)); }
          else if (n.nodeType === 1) { const h = n.outerHTML; if ((n.textContent || '').trim()) lines.push(h); }
        });
        lines.forEach((h, idx) => {
          if (idx % 20 === 0) loading.update(`已处理 ${idx} / ${lines.length} 段...`);
          const [content, explanation] = splitLineHtml(h);
          if (content) { store.createPoint({ taskId: targetChapterId, content, explanation, contentFormat: 'html', explanationFormat: 'html' }); count++; }
        });
      } else {
        loading.close();
        toastError('仅支持 .docx / .xlsx 文件');
        return;
      }
      loading.close();
      toastSuccess(`导入完成！生成 ${count} 张卡片（格式已保留）`);
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      loading.close();
      console.error(err);
      toastError('导入失败：' + err.message);
    } finally {
      isImporting = false;
    }
  };
  input.click();
}

// 读取文件
function uploadFile(isOutline, targetChapterId = null) {
  if (isImporting) return;
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.txt,.md,.docx';
  fileInput.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const ch = targetChapterId ? store.getTask(targetChapterId) : null;
    const ok = await confirmFileImport(file, isOutline ? '智能解析大纲' : '全部作为纯知识点', ch ? ch.name : (isOutline ? '按文件标题自动新建文件夹' : '（散落卡片）'));
    if (!ok) return;
    isImporting = true;

    const loading = createLoadingMask('正在读取文件...');

    try {
      if (file.name.endsWith('.docx')) {
        if (!window.mammoth) { toastError('Word解析库未加载，请刷新页面'); return; }
        loading.update('正在解析 Word 文档（图文精准匹配）…');
        const arrayBuffer = await file.arrayBuffer();

        const result = await window.mammoth.convertToHtml({ arrayBuffer }, {
          convertImage: window.mammoth.images.imgElement(function (image) {
            return image.read("base64").then(function (imageBuffer) {
              return { src: "data:" + image.contentType + ";base64," + imageBuffer };
            });
          })
        });

        const html = result.value;
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        let currentTask = null;
        let currentChapter = null;
        let countT = 0, countC = 0, countP = 0, countImg = 0;
        const nodes = Array.from(doc.body.children);

        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          const tag = node.tagName.toLowerCase();
          const text = node.textContent.trim();
          const imgs = Array.from(node.querySelectorAll('img'));

          if (i % 10 === 0) loading.update(`正在解析第 ${i + 1} / ${nodes.length} 个段落...`);

          if (isOutline && (tag === 'h1' || tag === 'h2')) {
            if (tag === 'h1') {
              currentTask = store.createTask({ name: text || '默认导入任务' });
              countT++;
              currentChapter = null;
            } else if (tag === 'h2') {
              if (!currentTask) { currentTask = store.createTask({ name: '默认导入任务' }); countT++; }
              currentChapter = store.createTask({ name: text || '默认导入文件夹', parentId: currentTask.id });
              countC++;
            }
            continue;
          }

          if (text || imgs.length > 0) {
            if (!currentTask) { currentTask = store.createTask({ name: '默认导入任务' }); countT++; }
            if (!currentChapter) { currentChapter = currentTask; }

            const imageIds = [];
            for (const img of imgs) {
              const src = img.getAttribute('src');
              if (!src || !src.startsWith('data:image')) continue;
              const base64Data = src.split(',')[1];
              const mimeMatch = src.match(/data:([^;]+);/);
              const mime = mimeMatch ? mimeMatch[1] : 'image/png';
              const byteCharacters = atob(base64Data);
              const byteNumbers = new Array(byteCharacters.length);
              for (let j = 0; j < byteCharacters.length; j++) {
                byteNumbers[j] = byteCharacters.charCodeAt(j);
              }
              const blob = new Blob([new Uint8Array(byteNumbers)], { type: mime });

              const imgId = crypto.randomUUID();
              const imgObj = new Image();
              imgObj.src = src;
              await new Promise(r => { imgObj.onload = r; imgObj.onerror = r; });

              await dbPut('images', {
                id: imgId,
                originalBlob: blob,
                annotatedBlob: blob,
                width: imgObj.width || 800,
                height: imgObj.height || 600,
                dpr: window.devicePixelRatio || 1,
                source: 'upload',
                createdAt: new Date().toISOString(),
              });
              imageIds.push(imgId);
              countImg++;
            }

            const point = store.createPoint({
              taskId: currentChapter.id,
              content: text || `【图片附件】`
            });
            countP++;

            if (imageIds.length > 0) {
              store.updatePoint(point.id, { imageIds });
            }
          }
        }

        loading.close();
        toastSuccess(`导入完成！生成 ${countT} 个文件夹，${countC} 个子文件夹，${countP} 张卡片，${countImg} 张图片！`);
        setTimeout(() => location.reload(), 1500);
      } else {
        const text = await file.text();
        if (isOutline) {
          const res = await parseOutlineToDB(text, (msg) => loading.update(msg));
          loading.close();
          toastSuccess(`成功导入 ${res.countT} 个文件夹，${res.countC} 个子文件夹，${res.countP} 张卡片`);
          setTimeout(() => location.reload(), 1000);
        } else {
          const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
          if (lines.length === 0) { loading.close(); toastError('文档为空'); return; }
          loading.update(`正在批量创建 ${lines.length} 个知识点...`);

          lines.forEach((content, idx) => {
            store.createPoint({ taskId: targetChapterId, content });
            if (idx % 20 === 0) loading.update(`已处理 ${idx} / ${lines.length} 个...`);
          });

          loading.close();
          toastSuccess(`成功导入 ${lines.length} 个知识点`);
          setTimeout(() => location.reload(), 1000);
        }
      }
    } catch (err) {
      loading.close();
      console.error(err);
      toastError('读取失败：' + err.message);
    } finally {
      isImporting = false;
    }
  };
  fileInput.click();
}

// 选目标文件夹弹窗（树形展示 + 就地新建文件夹），回调传文件夹 id
function chooseTargetChapter(taskOnly, callback) {
  const ALL = store.getTasks() || [];
  let pickedId = '';            // 选中的文件夹 id（空=散落卡片）
  let pickedName = '';
  const childrenOf = (pid) => ALL.filter(t => (t.parentId || null) === pid && !t.deletedAt);

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

  // —— 新建文件夹内联区（默认收起）——
  let newName = '';
  let parentForNew = null;
  let parentForNewName = '根目录';
  const parentLabel = el('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '父级：🌍 根目录' });
  const newArea = el('div', {
    style: { display: 'none', flexDirection: 'column', gap: '8px', padding: '12px', background: 'rgba(142,202,230,.08)', border: '1px dashed rgba(142,202,230,.5)', borderRadius: '8px', margin: '8px 0' }
  }, [
    el('div', { style: { fontSize: '13px', fontWeight: '700', color: 'var(--primary-dark)' }, text: '➕ 新建文件夹' }),
    el('input', {
      type: 'text', placeholder: '输入新文件夹名称…',
      style: { width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #ccc', fontSize: '13px', outline: 'none' },
      onInput: (e) => { newName = e.target.value; }
    }),
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }, [
      parentLabel,
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '选择父级',
        style: { height: '26px', minHeight: '26px', fontSize: '12px', padding: '0 10px' },
        onClick: () => {
          const pm = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
          const pl = el('div', { style: { maxHeight: '260px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px', margin: '8px 0' } });
          const pickParent = (id, name) => {
            parentForNew = id; parentForNewName = name;
            parentLabel.textContent = `父级：${id ? '📁 ' + name : '🌍 根目录'}`;
            pm.remove();
          };
          pl.appendChild(el('div', {
            style: { padding: '8px 10px', background: 'rgba(142,202,230,.15)', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: '600' },
            text: '🌍 根目录', onClick: () => pickParent(null, '根目录')
          }));
          ALL.forEach(t => el && pl.appendChild(el('div', {
            style: { padding: '6px 10px', background: 'var(--bg)', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', marginTop: '2px' },
            text: `📁 ${t.name}`, onClick: () => pickParent(t.id, t.name)
          })));
          const pb = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px' } }, [
            el('h3', { text: '选择父级文件夹', style: { fontSize: '15px' } }), pl,
            el('div', { class: 'confirm-actions' }, [el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => pm.remove() })])
          ]);
          pm.appendChild(pb); document.body.appendChild(pm);
        }
      })
    ]),
    el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: '创建并选中',
        style: { height: '28px', fontSize: '12px', padding: '0 14px' },
        onClick: () => {
          const nm = newName.trim();
          if (!nm) return toastError('请输入新文件夹名称');
          const t = store.createTask({ name: nm, parentId: parentForNew || null });
          pickedId = t.id; pickedName = nm;
          mask.remove();
          callback(resolveTargetChapterId(t.id, nm));
        }
      })
    ])
  ]);

  // —— 文件夹树 ——
  const tree = el('div', { style: { maxHeight: '46vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px', margin: '8px 0' } });
  const rowBase = { padding: '8px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' };
  const buildTree = (parentId, depth) => {
    childrenOf(parentId).forEach(t => {
      const kids = childrenOf(t.id);
      const row = el('div', {
        style: { ...rowBase, marginLeft: `${depth * 16}px`, background: 'var(--bg)' },
        onClick: () => {
          pickedId = t.id; pickedName = t.name;
          mask.remove();
          callback(resolveTargetChapterId(t.id, t.name));
        }
      }, [
        el('span', { text: `${kids.length ? '📂' : '📁'} ${t.name}` }),
        el('span', { style: { fontSize: '11px', color: 'var(--primary-dark)' }, text: '选它 →' })
      ]);
      tree.appendChild(row);
      buildTree(t.id, depth + 1);
    });
  };
  // 根目录选项
  tree.appendChild(el('div', {
    style: { ...rowBase, background: 'rgba(142,202,230,.15)', fontWeight: '600' },
    onClick: () => { mask.remove(); callback(null); }
  }, [
    el('span', { text: '🌍 散落卡片（不选文件夹）' }),
    el('span', { style: { fontSize: '11px', color: 'var(--primary-dark)' }, text: '选它 →' })
  ]));
  buildTree(null, 0);

  const toggleNew = el('button', {
    class: 'btn btn-sm btn-ghost', text: '➕ 新建文件夹',
    style: { height: '28px', fontSize: '12px', padding: '0 12px' },
    onClick: () => { newArea.style.display = newArea.style.display === 'none' ? 'flex' : 'none'; }
  });

  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '440px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' } }, [
    el('h3', { text: '📁 选择导入到的文件夹', style: { marginBottom: '4px' } }),
    el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' }, text: '点「选它」即可导入到该文件夹；也可在下方新建。' }),
    tree,
    newArea,
    el('div', { class: 'confirm-actions', style: { justifyContent: 'space-between' } }, [
      el('button', { class: 'btn btn-ghost', text: '取消', style: { flex: '0 0 auto' }, onClick: () => mask.remove() }),
      toggleNew
    ])
  ]);
  mask.appendChild(box);
  document.body.appendChild(mask);
}

//把旧的调用名，自动转发给新的独立批量导入模块
export { batchImportModal as globalBatchImportModal } from './batchImport.js';

// ============ 通用：选择目标文件夹（支持粘贴、移动、嵌套新建） ============
export function showPasteOptionsModal(onConfirm, defaultChapterId, defaultTaskId, actionText = '粘贴') {
  let targetMode = (defaultChapterId || defaultTaskId) ? 'current' : 'other';
  let selectedOtherChapterId = null;
  let selectedOtherTaskId = null;
  let selectedOtherTaskName = '';

  let newFolderName = '';
  let newFolderParentTaskId = null;
  let newFolderParentTaskName = '根目录';

  const targetSection = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '10px' } });

  const renderTargetOptions = () => {
    targetSection.innerHTML = '';

    // 通用选项样式
    const rowStyle = (isActive) => ({
      padding: '8px 12px',
      background: isActive ? 'rgba(142,202,230,.12)' : 'var(--bg)',
      border: `1px solid ${isActive ? 'var(--primary)' : 'rgba(0,0,0,0.05)'}`,
      borderRadius: '6px',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      cursor: 'pointer',
      transition: 'all 0.15s'
    });

    // 1. 当前层级 / 根目录
    if (defaultChapterId || defaultTaskId) {
      targetSection.appendChild(el('div', {
        style: rowStyle(targetMode === 'current'),
        onClick: () => { targetMode = 'current'; renderTargetOptions(); }
      }, [
        el('input', { type: 'radio', checked: targetMode === 'current', style: { width: '16px', height: '16px' }, readOnly: true }),
        el('span', { style: { fontWeight: '600', fontSize: '13px' }, text: `${actionText}到当前文件夹` })
      ]));
    } else {
      targetSection.appendChild(el('div', {
        style: rowStyle(targetMode === 'current'),
        onClick: () => { targetMode = 'current'; renderTargetOptions(); }
      }, [
        el('input', { type: 'radio', checked: targetMode === 'current', style: { width: '16px', height: '16px' }, readOnly: true }),
        el('span', { style: { fontWeight: '600', fontSize: '13px' }, text: `${actionText}到当前根目录` })
      ]));
    }

    // 2. 其他文件夹
    targetSection.appendChild(el('div', {
      style: rowStyle(targetMode === 'other'),
      onClick: (e) => { if (e.target.tagName === 'BUTTON') return; targetMode = 'other'; renderTargetOptions(); }
    }, [
      el('input', { type: 'radio', checked: targetMode === 'other', style: { width: '16px', height: '16px' }, readOnly: true }),
      el('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minWidth: '100px' } }, [
        el('span', { style: { fontWeight: '600', fontSize: '13px' }, text: `📂 ${actionText}到其他文件夹` }),
        targetMode === 'other' ? el('span', { style: { fontSize: '11px', color: selectedOtherTaskId ? 'var(--primary-dark)' : 'var(--danger)', marginTop: '2px' }, text: selectedOtherTaskId ? `✅ 已选：${selectedOtherTaskName}` : '⚠️ 请点击右侧按钮选择' }) : null
      ]),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '🔍 选择',
        style: { height: '24px', minHeight: '24px', fontSize: '12px', padding: '0 8px' },
        onClick: (e) => {
          e.stopPropagation();
          const tasks = store.getTasks();
          if (tasks.length === 0) return toastError('还没有创建文件夹');

          const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
          const list = el('div', { style: { maxHeight: '250px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px', margin: '8px 0' } });

          tasks.forEach(t => {
            // 过滤掉无效的卡片作为文件夹
            if (!t || t.type === 'point') return;

            list.appendChild(el('div', {
              style: { fontWeight: '600', fontSize: '12px', padding: '6px 10px', background: 'rgba(142,202,230,.1)', borderRadius: '6px', cursor: 'pointer', marginTop: '2px' },
              text: `📁 ${t.name}`,
              onClick: () => {
                selectedOtherChapterId = resolveTargetChapterId(t.id, t.name);
                selectedOtherTaskId = t.id;
                selectedOtherTaskName = t.name;
                targetMode = 'other'; mask.remove(); renderTargetOptions();
              }
            }));
          });
          const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', padding: '12px' } }, [
            el('h3', { text: '选择目标文件夹', style: { margin: '0 0 8px 0', fontSize: '15px' } }), list,
            el('div', { class: 'confirm-actions' }, [el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => mask.remove() })])
          ]);
          mask.appendChild(box); document.body.appendChild(mask);
        }
      })
    ]));

    // 3. 新建文件夹
    targetSection.appendChild(el('div', {
      style: {
        ...rowStyle(targetMode === 'new'),
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '6px'
      },
      onClick: (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
        targetMode = 'new'; renderTargetOptions();
      }
    }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        el('input', { type: 'radio', checked: targetMode === 'new', style: { width: '16px', height: '16px' }, readOnly: true }),
        el('span', { style: { fontWeight: '600', fontSize: '13px' }, text: `➕ 新建文件夹并${actionText}` }),
      ]),
      targetMode === 'new' ? el('div', { style: { paddingLeft: '24px', display: 'flex', flexDirection: 'column', gap: '6px' } }, [
        el('input', {
          type: 'text', placeholder: '请输入新文件夹名称...',
          value: newFolderName,
          style: { width: '100%', padding: '6px 10px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none' },
          onClick: (e) => e.stopPropagation(),
          onFocus: (e) => e.stopPropagation(),
          onInput: (e) => { newFolderName = e.target.value; }
        }),
        el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--card)', padding: '6px 10px', borderRadius: '4px', border: '1px solid rgba(0,0,0,0.05)' } }, [
          el('span', { style: { fontSize: '11px', color: 'var(--text-2)' }, text: `父级位置：${newFolderParentTaskName}` }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '选择',
            style: { height: '22px', minHeight: '22px', fontSize: '11px', padding: '0 6px' },
            onClick: (e) => {
              e.stopPropagation();
              const tasks = store.getTasks().filter(t => t && t.type !== 'point');
              const parentMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
              const parentList = el('div', { style: { maxHeight: '250px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px', margin: '8px 0' } });

              parentList.appendChild(el('div', {
                style: { fontWeight: '600', fontSize: '12px', padding: '8px 10px', background: 'rgba(142,202,230,.15)', borderRadius: '4px', cursor: 'pointer', color: 'var(--primary-dark)', border: '1px solid var(--primary)' },
                text: `🌍 根目录（不放在现有文件夹内）`,
                onClick: (ev) => { ev.stopPropagation(); newFolderParentTaskId = null; newFolderParentTaskName = '根目录'; parentMask.remove(); renderTargetOptions(); }
              }));

              tasks.forEach(t => {
                parentList.appendChild(el('div', {
                  style: { fontWeight: '600', fontSize: '12px', padding: '6px 10px', background: 'var(--bg)', borderRadius: '4px', cursor: 'pointer', marginTop: '2px' },
                  text: `📁 ${t.name}`,
                  onClick: (ev) => { ev.stopPropagation(); newFolderParentTaskId = t.id; newFolderParentTaskName = t.name; parentMask.remove(); renderTargetOptions(); }
                }));
              });

              const parentBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', padding: '12px' } }, [
                el('h3', { text: '选择父级位置', style: { margin: '0 0 8px 0', fontSize: '15px' } }),
                parentList,
                el('div', { class: 'confirm-actions' }, [el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: (ev) => { ev.stopPropagation(); parentMask.remove(); } })])
              ]);
              parentMask.appendChild(parentBox);
              document.body.appendChild(parentMask);
            }
          })
        ])
      ]) : null
    ]));
  };

  renderTargetOptions();

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '440px', padding: '16px' } }, [
      el('h3', { text: `📥 ${actionText}目标`, style: { margin: '0 0 4px 0', fontSize: '16px' } }),
      el('p', { text: '请选择归档位置', style: { fontSize: '12px', color: 'var(--text-2)', margin: '0 0 12px 0' } }),
      targetSection,
      el('div', { class: 'confirm-actions', style: { marginTop: '12px' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { height: '28px', fontSize: '13px', padding: '0 16px' }, onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-sm btn-primary', text: `确认${actionText}`,
          style: { height: '28px', fontSize: '13px', padding: '0 16px' },
          onClick: async () => {
            let finalChapterId = defaultChapterId;
            let finalTaskId = defaultTaskId;

            if (targetMode === 'current') {
              if (!finalTaskId && !finalChapterId) return toastError('没有当前层级，请选择其他文件夹或新建');
            } else if (targetMode === 'other') {
              if (!selectedOtherTaskId) return toastError('请先点击右侧「🔍 选择」挑选目标');
              finalTaskId = selectedOtherTaskId;
              finalChapterId = selectedOtherChapterId;
            } else if (targetMode === 'new') {
              if (!newFolderName.trim()) return toastError('请输入新文件夹名称');
              const newName = newFolderName.trim();
              const taskPatch = { name: newName };
              if (newFolderParentTaskId) taskPatch.parentId = newFolderParentTaskId;
              const newTask = store.createTask(taskPatch);
              finalTaskId = newTask.id;
              finalChapterId = resolveTargetChapterId(newTask.id, newName);
            }

            if (!finalTaskId) return toastError('请选择有效目标');

            mask.remove();

            // 移动/粘贴前的重名检测与自动加后缀。
            // 取不到待处理数据时，行为与稳定版完全一致（只传三个参数，不惊动调用方）。
            const itemsToProcess = collectSelectedItems(actionText);
            if (itemsToProcess.length === 0) {
              onConfirm(finalChapterId, finalTaskId, '目标位置');
              return;
            }
            const finalItems = await applyDuplicateSuffix(itemsToProcess, finalChapterId);
            if (finalItems === null) return; // 用户在重名确认框里取消
            onConfirm(finalChapterId, finalTaskId, '目标位置', finalItems);
          }
        })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}

// ============ 批量解析专用：选择粘贴格式弹窗 ============
// 带格式粘贴：完整保留 Word/Excel 的可见格式（白名单清洗后 insertHTML）；
// 纯文本粘贴：按净化模式清理行内空白，Tab/换行始终保留（卡片分隔）。
function openBatchPasteFormatModal(onPaste) {
  const pMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
  let cleanMode = 'none'; // none | space | newline | all

  // 纯文本按行包成 <div>，换行=卡片分隔；各档净化作用于每行内部
  const plainToHtml = (text) => {
    const flat = text.replace(/\u00a0/g, ' ');
    // 仅去换行：所有行并成一行 → 只生成一张卡
    if (cleanMode === 'br') {
      return '<div>' + (richEscapeHtml(cleanPastedText(flat, 'br')) || '<br>') + '</div>';
    }
    return text.split('\n').map(line => {
      const l = cleanPastedText(line.replace(/\u00a0/g, ' '), cleanMode);
      return '<div>' + (richEscapeHtml(l) || '<br>') + '</div>';
    }).join('');
  };

  // 净化结果提示：br 会合并成一张卡，其余档保留换行
  const pasteNote = () => cleanMode === 'none' ? '已纯文本粘贴'
    : (cleanMode === 'br' ? '已粘贴（已去换行，并成一张卡）' : '已粘贴（已净化行内空白，保留换行分隔）');

  // 未授权剪贴板读取时，提示用户按 Ctrl+V，从 paste 事件读取外部复制的带格式/纯文本内容
  const waitPasteInBatch = (withFormat) => {
    const tip = el('div', {
      style: { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', background: '#1D3557', color: '#fff', padding: '10px 18px', borderRadius: '10px', zIndex: 9999999, fontSize: '14px', boxShadow: '0 4px 14px rgba(0,0,0,.3)' },
      text: '📋 请按 Ctrl+V（或右键粘贴），5 秒内有效'
    });
    document.body.appendChild(tip);
    const finish = () => { tip.remove(); document.removeEventListener('paste', onPasteHandler, true); };
    const onPasteHandler = (e) => {
      e.preventDefault(); e.stopImmediatePropagation(); finish();
      const cd = e.clipboardData || window.clipboardData;
      if (!cd) return toastError('无法读取剪贴板');
      const html = cd.getData('text/html');
      const text = cd.getData('text/plain') || '';
      if (withFormat) {
        if (html) {
          let rich = sanitizeRichHtml(html);
          rich = purifyRichHtml(rich, cleanMode);
          onPaste(rich);
          toastSuccess('已带格式粘贴（保留字体/颜色/表格等）');
        } else if (text) {
          onPaste(plainToHtml(text));
          toastSuccess('剪贴板无格式，已按纯文本粘贴');
        } else toastError('剪贴板为空');
      } else {
        if (!text) {
          if (html) {
            const tmp = document.createElement('div'); tmp.innerHTML = html;
            const t = tmp.textContent || '';
            if (t) { onPaste(plainToHtml(t)); return toastSuccess('已纯文本粘贴'); }
          }
          return toastError('剪贴板为空');
        }
        onPaste(plainToHtml(text));
        toastSuccess(pasteNote());
      }
    };
    document.addEventListener('paste', onPasteHandler, true);
    setTimeout(() => { if (tip.isConnected) { finish(); toastError('已取消粘贴'); } }, 5000);
  };

  const radioRow = (value, label, checked) => el('label', {
    style: { flex: '1 1 45%', padding: '6px', fontSize: '12px', border: '1px solid #ccc', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', background: 'var(--bg)', whiteSpace: 'nowrap' }
  }, [
    el('input', { type: 'radio', name: 'batchCleanMode', value, checked, onChange: () => cleanMode = value }), label
  ]);

  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', padding: '16px', textAlign: 'center' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' } }, [
      el('h3', { text: '选择粘贴格式', style: { fontSize: '15px', marginBottom: '0' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { padding: '2px 12px', fontSize: '12px', color: 'var(--text-3)', minHeight: '24px' },
        onClick: () => pMask.remove()
      })
    ]),
    el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginBottom: '4px' } }, [
      el('button', {
        class: 'btn btn-sm btn-primary', text: '带格式粘贴',
        style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
        onClick: async () => {
          pMask.remove();
          try {
            const perm = navigator.permissions && await navigator.permissions.query({ name: 'clipboard-read' });
            if (perm && perm.state === 'granted') {
              const items = await navigator.clipboard.read();
              for (const item of items) {
                if (item.types.includes('text/html')) {
                  const html = await (await item.getType('text/html')).text();
                  let rich = sanitizeRichHtml(html);
                  rich = purifyRichHtml(rich, cleanMode);
                  onPaste(rich);
                  return toastSuccess('已带格式粘贴（保留字体/颜色/表格等）');
                }
              }
              const text = await navigator.clipboard.readText();
              if (text) { onPaste(plainToHtml(text)); return toastSuccess('剪贴板无格式，已按纯文本粘贴'); }
            }
          } catch (e) { /* 静默失败，走 Ctrl+V */ }
          waitPasteInBatch(true);
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '纯文本粘贴',
        style: { flex: '1', padding: '8px 0', fontSize: '13px', minHeight: '32px' },
        onClick: async () => {
          pMask.remove();
          try {
            const perm = navigator.permissions && await navigator.permissions.query({ name: 'clipboard-read' });
            if (perm && perm.state === 'granted') {
              const text = await navigator.clipboard.readText();
              if (text) { onPaste(plainToHtml(text)); return toastSuccess(pasteNote()); }
            }
          } catch (e) { /* 静默失败，走 Ctrl+V */ }
          waitPasteInBatch(false);
        }
      })
    ]),
    el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)', marginTop: '4px', marginBottom: '12px' } }),
    el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '8px', textAlign: 'left' }, text: '✨ 深度净化（这里换行=卡片分隔；「彻底净化」只清行内，「仅去换行」才并成一张卡）：' }),
    el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center' } }, [
      radioRow('none', '保留空格、换行', true),
      radioRow('space', '仅去多余空格', false),
      radioRow('newline', '仅去行内空白', false),
      radioRow('br', '仅去换行', false),
      radioRow('all', '彻底净化行内', false)
    ])
  ]);
  pMask.appendChild(box);
  document.body.appendChild(pMask);
}

// ============ 一键批量解析粘贴文本 ============
function openDirectBatchParser() {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });

  // 状态变量
  let targetTaskId = ''; // 选中的目标文件夹 ID
  let newFolderName = ''; // 新建文件夹的名字
  let newFolderParentTaskId = ''; // 新建文件夹的父级 ID

  const tasks = store.getTasks();

  // 1. 下拉框
  const taskSelect = el('select', {
    style: { width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid rgba(0,0,0,.1)', marginBottom: '12px', fontSize: '14px', background: 'var(--bg)' }
  });

  // 2. 新建文件夹区域（初始隐藏）
  const newFolderArea = el('div', { style: { display: 'none', background: 'rgba(142,202,230,0.08)', padding: '12px', borderRadius: '8px', marginBottom: '12px', border: '1px dashed rgba(142,202,230,0.5)' } }, [
    el('div', { style: { fontSize: '13px', fontWeight: 'bold', marginBottom: '8px', color: 'var(--primary-dark)' }, text: '➕ 新建文件夹设置' }),
    el('input', {
      type: 'text', placeholder: '请输入新文件夹名称...',
      style: { width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ccc', fontSize: '13px', outline: 'none', marginBottom: '8px' },
      onInput: (e) => { newFolderName = e.target.value; }
    }),
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--card)', padding: '8px 12px', borderRadius: '6px', border: '1px solid rgba(0,0,0,0.05)' } }, [
      el('span', { id: 'parent-folder-display', style: { fontSize: '12px', color: 'var(--text-2)' }, text: '父级位置：🌍 根目录' }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '选择目录',
        onClick: () => {
          // 弹出小窗选父级
          const pMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
          const pList = el('div', { style: { maxHeight: '300px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', margin: '12px 0' } });

          pList.appendChild(el('div', {
            style: { fontWeight: '600', fontSize: '13px', padding: '10px 12px', background: 'rgba(142,202,230,.15)', borderRadius: '6px', cursor: 'pointer', color: 'var(--primary-dark)', border: '1px solid var(--primary)' },
            text: `🌍 根目录（不放在现有文件夹内）`,
            onClick: () => { newFolderParentTaskId = ''; document.getElementById('parent-folder-display').textContent = '父级位置：🌍 根目录'; pMask.remove(); }
          }));

          tasks.forEach(t => {
            pList.appendChild(el('div', {
              style: { fontWeight: '600', fontSize: '13px', padding: '8px 12px', background: 'var(--bg)', borderRadius: '6px', cursor: 'pointer', marginTop: '4px' },
              text: `📁 ${t.name}`,
              onClick: () => { newFolderParentTaskId = t.id; document.getElementById('parent-folder-display').textContent = `父级位置：${t.name}`; pMask.remove(); }
            }));
          });

          const pBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px' } }, [
            el('h3', { text: '选择父级目录' }), pList,
            el('div', { class: 'confirm-actions' }, [el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => pMask.remove() })])
          ]);
          pMask.appendChild(pBox); document.body.appendChild(pMask);
        }
      })
    ])
  ]);

  // 渲染下拉框选项
  const renderOptions = () => {
    taskSelect.innerHTML = '';
    taskSelect.appendChild(el('option', { value: '', text: '-- 存入散落卡片（不选文件夹） --' }));

    // 扁平化渲染所有文件夹，带上层级缩进
    const buildOptions = (parentId, depth) => {
      tasks.filter(t => (t.parentId || null) === parentId).forEach(t => {
        const prefix = '　'.repeat(depth);
        taskSelect.appendChild(el('option', { value: t.id, text: `${prefix}📁 ${t.name}` }));
        buildOptions(t.id, depth + 1);
      });
    };
    buildOptions(null, 0);

    // 加一个新建选项
    taskSelect.appendChild(el('option', { value: '__NEW__', text: '➕ 新建文件夹并导入...', style: { fontWeight: 'bold', color: 'var(--primary-dark)' } }));
  };

  renderOptions();

  // 监听下拉框切换
  taskSelect.onchange = (e) => {
    const val = e.target.value;
    if (val === '__NEW__') {
      newFolderArea.style.display = 'block';
      targetTaskId = '';
    } else {
      newFolderArea.style.display = 'none';
      targetTaskId = val;
    }
  };

  // 粘贴框（富文本：所见即所得保留 Word/Excel 格式）
  ensureRichPasteStyle();
  const textarea = el('div', {
    contenteditable: 'true',
    'data-kg-placeholder': '支持多行批量导入！\n格式 1：词语 --- 解释\n格式 2：词语 | 解释\n格式 3：词语 制表符(Tab) 解释（直接从 Excel 复制默认就是这个）\n\n如果没有分隔符，将自动按每行生成一张卡片（带格式粘贴会完整保留字体/颜色/字号/加粗/表格样式）。',
    style: { width: '100%', minHeight: '200px', maxHeight: '420px', overflowY: 'auto', padding: '10px', borderRadius: '8px', border: '1px solid rgba(0,0,0,.1)', marginBottom: '12px', outline: 'none', fontFamily: 'inherit', lineHeight: '1.5', fontSize: '13px', background: 'var(--bg)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }
  });
  // 直接 Ctrl+V 也走白名单清洗，避免 Word 私有标签混入
  textarea.addEventListener('paste', (e) => {
    e.preventDefault();
    const html = (e.clipboardData || window.clipboardData).getData('text/html');
    const text = (e.clipboardData || window.clipboardData).getData('text/plain') || '';
    const rich = html ? sanitizeRichHtml(html) : text.split('\n').map(l => '<div>' + (richEscapeHtml(l) || '<br>') + '</div>').join('');
    document.execCommand('insertHTML', false, rich);
  });

  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '650px', width: '90vw' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' } }, [
      el('h3', { text: '🍉 批量解析并生成卡片', style: { marginBottom: '0' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '取消',
        style: { padding: '2px 12px', fontSize: '12px', color: 'var(--text-3)', minHeight: '24px' },
        onClick: () => mask.remove()
      })
    ]),
    el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' }, text: '提示：你可以直接从 Excel 里复制“词语”和“解释”两列，粘贴进来。' }),

    el('div', { style: { fontSize: '13px', fontWeight: 'bold', marginBottom: '4px' }, text: '📁 选择导入到哪个文件夹：' }),
    taskSelect,
    newFolderArea, //  新建文件夹的 UI

    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' } }, [
      el('span', { style: { fontSize: '13px', fontWeight: 'bold' }, text: '📝 粘贴解析内容：' }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '📥 粘贴',
        style: { padding: '2px 10px', fontSize: '12px', minHeight: '24px' },
        title: '选择粘贴格式（带格式 / 纯文本 + 净化）',
        onClick: () => openBatchPasteFormatModal((html) => {
          textarea.focus();
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(textarea);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('insertHTML', false, html);
        })
      })
    ]),
    textarea,

    el('div', { class: 'confirm-actions' }, [
      el('button', {
        class: 'btn btn-primary', text: '🍉 立即解析并导入',
        onClick: () => {
          if (!textarea.textContent.trim()) return toastError('内容为空');

          let finalTaskId = targetTaskId;
          let chapterId = '';

          // 处理新建文件夹逻辑
          if (taskSelect.value === '__NEW__') {
            if (!newFolderName.trim()) return toastError('请输入新文件夹名称');
            const newTask = store.createTask({
              name: newFolderName.trim(),
              parentId: newFolderParentTaskId || null
            });
            finalTaskId = newTask.id;
            // 调用顶部的安全解析函数，自动创建或获取隐藏章节
            chapterId = resolveTargetChapterId(finalTaskId, newFolderName.trim());
          }
          // 处理选择已有文件夹逻辑
          else if (finalTaskId) {
            // 同样调用安全解析函数，去拿隐藏章节
            const taskObj = store.getTasks().find(t => t.id === finalTaskId);
            chapterId = resolveTargetChapterId(finalTaskId, taskObj ? taskObj.name : '批量导入');
          }

          // 按行拆分（行内保留 Word/Excel 的 HTML 格式）
          const lines = richEditorToLines(textarea);
          let count = 0;

          lines.forEach(lineHtml => {
            const [content, explanation] = splitLineHtml(lineHtml);
            const plain = (() => {
              const d = document.createElement('div'); d.innerHTML = content;
              return (d.textContent || '').replace(/\u00a0/g, ' ').trim();
            })();
            if (plain) {
              store.createPoint({
                taskId: chapterId || null,
                content: content,
                explanation: explanation
              });
              count++;
            }
          });

          mask.remove();
          toastSuccess(`成功解析并导入了 ${count} 张卡片！`);

          if (finalTaskId) {
            if (location.hash !== `#/folder/${finalTaskId}`) {
              window.location.hash = `#/folder/${finalTaskId}`;
            } else {
              window.location.reload();
            }
          } else {
            if (location.hash === '#/' || location.hash === '') {
              window.location.reload();
            } else {
              window.location.hash = '#/';
            }
          }
        }
      })
    ])
  ]);

  mask.appendChild(box);
  document.body.appendChild(mask);
  setTimeout(() => textarea.focus(), 100);
}