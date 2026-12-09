/**
 * PDF 渲染清晰度（统一出入口）
 *
 * 以前的问题：
 *  1) 位图按「PDF 原始尺寸 × 1.5」生成，再用 CSS 100% 铺满容器。容器比位图宽、
 *     或屏幕像素比是 2/3 时，浏览器把位图放大 → 文字发虚（就是"导入的文件很模糊"）。
 *  2) 导入时选的清晰度只写进了图片记录的 pdfQuality，阅读器里又被一个全局变量
 *     覆盖，两处打架 → 选了也没反应（"选清晰度并没作用"）。
 *
 * 现在的规则：
 *  - 档位：auto（默认，按屏幕像素密度渲染）+ 0.7 / 0.8 / 0.9 / 1 / 1.1 / 1.2 / 1.3 / 1.5 / 2 / 2.2 / 2.3 / 2.5 / 3
 *  - 生效优先级：这份 PDF 自己存过的档位 → 导入时选的档位 → 全局默认 → auto
 *  - 阅读器里切换档位，只影响当前这份 PDF，不再悄悄改全局默认
 */

const KEY_DEFAULT = 'kg_pdf_render_quality';       // 全局默认（没单独设过的 PDF 用它）
const docKey = (pdfId) => `kg_pdf_level_${pdfId}`;  // 单份 PDF 的档位

export const RENDER_LEVELS = [
  { id: 'auto', name: '自动（跟随屏幕）', desc: '按屏幕像素密度渲染，位图与屏幕 1:1，文字最锐利' },
  { id: '0.7', name: '极速 0.7x', desc: '最省内存，字较糊，只适合超长文档快速找内容' },
  { id: '0.8', name: '流畅 0.8x', desc: '内存占用最低，滚动最快，字偏软' },
  { id: '0.9', name: '轻快 0.9x', desc: '省内存，适合百页以上文档' },
  { id: '1', name: '标准 1.0x', desc: '最省内存、滚动最顺，字会偏软' },
  { id: '1.1', name: '标准 1.1x', desc: '比 1.0 略清楚，内存几乎不增' },
  { id: '1.2', name: '舒适 1.2x', desc: '日常阅读推荐，清晰与流畅兼顾' },
  { id: '1.3', name: '舒适 1.3x', desc: '比 1.2 再清楚一点' },
  { id: '1.5', name: '高清 1.5x', desc: '清晰度与内存平衡' },
  { id: '2', name: '超清 2.0x', desc: '小字、表格、公式建议用这档' },
  { id: '2.2', name: '超清 2.2x', desc: '表格公式更清楚，内存略高' },
  { id: '2.3', name: '精细 2.3x', desc: '细字更锐利，长文档略卡' },
  { id: '2.5', name: '精细 2.5x', desc: '接近打印观感，页数多会卡' },
  { id: '3', name: '极清 3.0x', desc: '打印级，占内存最多，页数多会卡' }
];

const NUMERIC_LEVELS = RENDER_LEVELS.filter(l => l.id !== 'auto').map(l => l.id);

/** 把任意输入规整成合法档位 id，非法返回 '' */
export function normalizeLevel(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (s === 'auto') return 'auto';
  const n = Number(s);
  if (!isFinite(n) || n <= 0) return '';
  // 旧数据里 1.4 / 1.8 这类非配置档归到最近的一档，不丢失用户「想省内存」的意图
  let best = '', bestDiff = Infinity;
  for (const id of NUMERIC_LEVELS) {
    const diff = Math.abs(Number(id) - n);
    if (diff < bestDiff) { bestDiff = diff; best = id; }
  }
  return best;
}

/** 全局默认档位 */
export function getDefaultLevel() {
  try { return normalizeLevel(localStorage.getItem(KEY_DEFAULT)) || 'auto'; } catch (e) { return 'auto'; }
}

export function setDefaultLevel(id) {
  const lv = normalizeLevel(id) || 'auto';
  try { localStorage.setItem(KEY_DEFAULT, lv); } catch (e) { }
  return lv;
}

/** 单份 PDF 存过的档位 */
export function getDocLevel(pdfId) {
  if (!pdfId) return '';
  try { return normalizeLevel(localStorage.getItem(docKey(pdfId))); } catch (e) { return ''; }
}

/** 给单份 PDF 存档位；传空则清除（回到跟随导入/全局） */
export function setDocLevel(pdfId, id) {
  if (!pdfId) return;
  const lv = normalizeLevel(id);
  try {
    if (lv) localStorage.setItem(docKey(pdfId), lv);
    else localStorage.removeItem(docKey(pdfId));
  } catch (e) { }
}

/**
 * 算出这份 PDF 该用哪一档
 * @param {string} pdfId
 * @param {string|number} [recordLevel] 导入时选的档位（images 里 pdf_placeholder.renderLevel）
 */
export function resolveDocLevel(pdfId, recordLevel) {
  const own = getDocLevel(pdfId);
  if (own) return own;
  const fromRecord = normalizeLevel(recordLevel);
  if (fromRecord) return fromRecord;
  return getDefaultLevel();
}

/**
 * 计算某一页该用的缩放（相对 PDF 1.0）
 * @param {number} baseWidth page.getViewport({scale:1}).width
 * @param {number} cssWidth  这一页实际显示的 CSS 宽度
 * @param {string} level     档位 id
 * @param {number} dpr       window.devicePixelRatio
 */
export function computePageScale(baseWidth, cssWidth, level, dpr = 1) {
  const base = Number(baseWidth) > 0 ? Number(baseWidth) : 612;
  const cssW = Number(cssWidth) > 0 ? Number(cssWidth) : 0;
  const ratio = Number(dpr) > 0 ? Number(dpr) : 1;

  let scale;
  const lv = normalizeLevel(level) || 'auto';
  if (lv === 'auto') {
    // 没量到宽度时给保守值，DOM 有宽度后会重算
    scale = cssW > 0 ? (cssW * Math.min(ratio, 3)) / base : 2;
  } else {
    scale = Number(lv);
  }

  if (!isFinite(scale) || scale <= 0) scale = cssW > 0 ? cssW / base : 1.5;
  return Math.min(4, Math.max(0.7, scale));   // 最低档 0.7x，不能再夹到 0.8
}

/** 由页面基础尺寸与缩放算位图尺寸（整数，至少 1px） */
export function computeBitmapSize(baseWidth, baseHeight, scale) {
  return {
    width: Math.max(1, Math.floor((Number(baseWidth) || 1) * scale)),
    height: Math.max(1, Math.floor((Number(baseHeight) || 1) * scale))
  };
}

/**
 * 给「转成图片保存 / 生成封面」这类场景用：必须落到一个具体倍数
 * auto 没有 DOM 可量，取 2.0（也就是超清），别让导出的图发虚
 */
export function numericScaleForLevel(level) {
  const lv = normalizeLevel(level) || 'auto';
  if (lv === 'auto') return 2;
  const n = Number(lv);
  return isFinite(n) && n > 0 ? n : 2;
}
