/**
 * 导入 PDF 时的清晰度选择器
 *
 * 这里的档位和阅读器（utils/pdfRender.js）是同一套，选完会存进
 * images 记录的 renderLevel，阅读器打开这份 PDF 就按这个档位渲染。
 *  - auto：阅读时按屏幕像素密度渲染（最锐利，推荐）；
 *          若用于「把页面转成图片保存」，按 2.0x 出图
 *  - 1 / 1.5 / 2 / 3：固定倍数
 */

import { RENDER_LEVELS, numericScaleForLevel } from './pdfRender.js';

// 兼容老代码：仍可按倍数查询
export const QUALITY_LEVELS = RENDER_LEVELS.map(lv => ({
  level: lv.id,
  scale: numericScaleForLevel(lv.id),
  name: lv.name,
  desc: lv.desc,
  def: lv.id === 'auto'
}));

export const DEFAULT_SCALE = 2;

export function getQuality(scale) {
  const n = Number(scale);
  const exact = QUALITY_LEVELS.find(q => q.scale === n && q.level !== 'auto');
  return exact || QUALITY_LEVELS.find(q => q.def) || QUALITY_LEVELS[0];
}

/**
 * 构建内嵌式清晰度选择器
 * @param {{collapsed?:boolean, title?:string}} [opts]
 * @returns {{box: HTMLElement, getScale: () => number, getLevel: () => string}}
 */
export function buildQualityPicker(opts = {}) {
  const collapsed = !!opts.collapsed;
  const titleText = opts.title || '阅读清晰度';

  const box = document.createElement('div');
  box.className = 'pq-quality';
  box.style.cssText = 'margin:6px 0 10px;border:1px solid var(--border,#e2e8f0);border-radius:8px;padding:8px 10px;background:var(--bg-soft,#f7fafc);';

  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none;';
  const title = document.createElement('span');
  title.textContent = titleText;
  title.style.cssText = 'font-size:13px;font-weight:600;color:var(--text-1,#243447);';
  const cur = document.createElement('span');
  cur.style.cssText = 'flex:1;font-size:12px;color:var(--text-2,#64748b);';
  const caret = document.createElement('span');
  caret.textContent = collapsed ? '▸' : '▾';
  caret.style.cssText = 'font-size:12px;color:#94a3b8;';
  head.append(title, cur, caret);

  const list = document.createElement('div');
  list.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:8px;';
  if (collapsed) list.style.display = 'none';

  let checkedLevel = 'auto';

  QUALITY_LEVELS.forEach(q => {
    const row = document.createElement('label');
    row.style.cssText = 'display:grid;grid-template-columns:auto 1fr auto;gap:2px 10px;align-items:center;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;background:#fff;transition:.15s;';

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'pqScale';
    radio.value = q.level;
    radio.style.accentColor = '#3d9bbd';
    if (q.def) radio.checked = true;
    radio.addEventListener('change', () => {
      if (radio.checked) { checkedLevel = q.level; cur.textContent = q.name; }
    });

    const nameEl = document.createElement('span');
    nameEl.style.cssText = 'font-size:13px;font-weight:600;color:#243447;';
    const defTag = q.def
      ? ' <em style="font-style:normal;font-size:10px;color:#fff;background:#3d9bbd;border-radius:3px;padding:1px 4px;margin-left:4px;">推荐</em>'
      : '';
    nameEl.innerHTML = q.name + defTag;

    const sizeEl = document.createElement('span');
    sizeEl.textContent = q.level === 'auto' ? '最清晰' : `约 ${q.scale}x`;
    sizeEl.style.cssText = 'font-size:11px;color:#94a3b8;white-space:nowrap;';

    const descEl = document.createElement('span');
    descEl.textContent = q.desc;
    descEl.style.cssText = 'grid-column:2 / 4;font-size:11px;color:#64748b;line-height:1.4;';

    row.append(radio, nameEl, sizeEl, descEl);
    row.addEventListener('click', (e) => { if (e.target !== radio) { radio.checked = true; radio.dispatchEvent(new Event('change')); } });
    list.append(row);
  });

  cur.textContent = (QUALITY_LEVELS.find(q => q.level === checkedLevel) || QUALITY_LEVELS[0]).name;

  head.addEventListener('click', () => {
    const open = list.style.display !== 'none';
    list.style.display = open ? 'none' : 'flex';
    caret.textContent = open ? '▸' : '▾';
  });

  box.append(head, list);
  return {
    box,
    getLevel: () => checkedLevel,
    getScale: () => numericScaleForLevel(checkedLevel)
  };
}
