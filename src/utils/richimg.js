// src/utils/richimg.js
// 富文本图片工具：objectURL 缓存 / 水合 / 导出用 base64 化 / 自包含 HTML
// 从 editPoint.js 顶部抽出，editPoint.js 与 settings.js 共用。
// 兼容两种 <img>：① <img data-img-id="xxx">（migrateBase64 / doSave 落库形态，无 src）
//                 ② <img src="data:..." data-img-id="xxx">（未迁移的老数据）
import { getImageCached } from '../db.js';
import { fitGraphStages, graphContentBounds } from './imgWidget.js';

const __imgUrlCache = new Map();

/** 导出 HTML / 打印页里的关系图基础样式：与主界面一致，直接完整展示、无滚动条与虚线框 */
export const GRAPH_EXPORT_CSS = `
.kg-graph .kg-graph-stage{position:relative;max-width:none;overflow:visible;border:none;zoom:var(--kg-fit-zoom,1);background:#fff}
.kg-graph .kg-graph-lines{position:absolute;left:0;top:0;pointer-events:none;overflow:visible}
.kg-graph .kg-graph-line{stroke:var(--kg-line-color,#c0392b);stroke-width:1.2;fill:none}
.kg-graph .kg-graph-arrow{fill:var(--kg-arrow-color,#c0392b)}
.kg-graph .kg-graph-node{position:absolute;box-sizing:border-box;padding:4px 8px;border:1px solid var(--kg-node-border,#c0392b);border-radius:6px;background:var(--kg-node-bg,#fff);color:var(--kg-node-color,#222);font-size:13px;line-height:1.4;text-align:center;word-break:break-word}
.kg-graph .kg-graph-node>.kg-node-shape{position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;overflow:visible}
.kg-graph .kg-graph-node>.kg-graph-node-text{position:relative;z-index:1;display:inline-block;max-width:100%}`;

export function imgObjectUrl(id, blob) {
    if (__imgUrlCache.has(id)) return __imgUrlCache.get(id);
    const u = URL.createObjectURL(blob);
    __imgUrlCache.set(id, u);
    return u;
}

export function revokeImgUrl(id) {
    const u = __imgUrlCache.get(id);
    if (u) { URL.revokeObjectURL(u); __imgUrlCache.delete(id); }
}

/** 渲染进编辑框前调用：把 data-img-id 换成 objectURL（仅内存，不落库） */
export async function hydrateExplainImgs(html) {
    if (!html) return html || '';
    const ids = [...new Set([...html.matchAll(/data-img-id="([^"]+)"/g)].map(m => m[1]))];
    const map = new Map();
    // 并行取多张图，避免 explanation 里图片一多就一张接一张串行等 IndexedDB
    await Promise.all(ids.map(async id => {
        const rec = await getImageCached(id);
        const blob = rec && (rec.annotatedBlob || rec.originalBlob);
        if (blob instanceof Blob && blob.size > 0) map.set(id, imgObjectUrl(id, blob));
    }));
    return html.replace(/<img[^>]*>/g, tag => {
        const m = tag.match(/data-img-id="([^"]+)"/);
        if (!m) return tag;
        const u = map.get(m[1]) || '';
        let out = tag.replace(/\s*src="[^"]*"/, '');
        return u ? out.replace(/^<img/, `<img src="${u}"`) : out;
    });
}

/**
 * 列表/复习等只读展示用：水合 objectURL，并规范编辑态保存的图片样式。
 * - 编辑页拖过的图片是 position:absolute/left/top/width/height/z-index：原样保留，
 *   容器需 position:relative（见 fitExplainDisplay），这样列表与编辑页显示位置一致；
 * - 普通流式图片：去掉残留偏移，宽度自适应；
 * - 取不到图片数据的（无 src）直接移除，避免留下空占位框。
 */
export async function hydrateExplainImgsForDisplay(html) {
    if (!html) return html || '';
    const hydrated = await hydrateExplainImgs(html);
    return hydrated.replace(/<img[^>]*>/g, tag => {
        if (!/\bdata-img-id=/.test(tag)) return tag;
        if (!/\ssrc="/.test(tag)) return ''; // 无图数据，不留空框
        const sm = tag.match(/\sstyle="([^"]*)"/i);
        const decls = [];
        if (sm) {
            sm[1].split(';').forEach(decl => {
                const idx = decl.indexOf(':');
                if (idx < 0) return;
                const prop = decl.slice(0, idx).trim().toLowerCase();
                const val = decl.slice(idx + 1).trim();
                if (prop && val) decls.push({ prop, val });
            });
        }
        const posDecl = decls.find(d => d.prop === 'position');
        if (posDecl && posDecl.val.toLowerCase() === 'absolute') {
            // 自由定位图片：保留坐标/尺寸/层级，和编辑卡片内一致
            const hasRadius = decls.some(d => d.prop === 'border-radius');
            const style = decls.map(d => `${d.prop}:${d.val}`).join(';') + (hasRadius ? '' : ';border-radius:8px');
            return sm ? tag.replace(sm[0], ` style="${style}"`) : tag.replace(/^<img/i, `<img style="${style}"`);
        }
        const kept = decls.filter(d =>
            !/^(position|left|top|right|bottom|transform|z-index|max-width|max-height|height|display|margin)$/.test(d.prop)
            && !(d.prop === 'width' && d.val.toLowerCase() === 'auto')
        ).map(d => `${d.prop}:${d.val}`);
        const style = 'max-width:100%;height:auto;display:block;margin:6px 0;border-radius:8px;' + kept.join(';');
        if (sm) return tag.replace(sm[0], ` style="${style}"`);
        return tag.replace(/^<img/i, `<img style="${style}"`);
    });
}

/** 列表解释框里绝对定位的图片/表格/关系图不占文档流：按最低点撑开容器高度，避免盖住上方文字、落到卡片外或被裁掉 */
export function fitExplainDisplay(box) {
  if (!box) return;
  fitGraphStages(box);
  let maxBottom = 0;
  box.querySelectorAll('img, .kg-graph, table.kg-ocr-table').forEach(n => {
    // 兼容旧版 relative 偏移：直接归零让它回到正常文字流，避免漂移/压住其它内容
    if (n.style.position === 'relative' && (parseFloat(n.style.left) || parseFloat(n.style.top))) {
      n.style.position = ''; n.style.left = ''; n.style.top = '';
      return;
    }
    if (getComputedStyle(n).position !== 'absolute') return;
    // 表格/关系图用 zoom 等比缩放，元素坐标与视觉高度都会跟着放大
    const z = n.tagName === 'IMG' ? 1 : (parseFloat(n.style.zoom) || 1);
    const top = parseFloat(n.style.top) || 0;
    const h = (parseFloat(n.style.height) || n.offsetHeight || 0) * z;
    if (h > 0) maxBottom = Math.max(maxBottom, top * z + h + 8);
  });
  if (maxBottom > 0) {
    const cur = parseFloat(box.style.minHeight) || 0;
    if (cur < maxBottom) box.style.minHeight = Math.ceil(maxBottom) + 'px';
  }
}

/** 仅导出用：把 data-img-id 换成 base64，产出自包含 HTML（不写回 store） */
export async function explainToSelfContained(html) {
    if (!html) return '';
    const ids = [...new Set([...html.matchAll(/data-img-id="([^"]+)"/g)].map(m => m[1]))];
    const map = new Map();
    for (const id of ids) {
        const rec = await getImageCached(id);
        const blob = rec && (rec.annotatedBlob || rec.originalBlob);
        if (!(blob instanceof Blob) || blob.size === 0) continue;
        map.set(id, await new Promise(res => {
            const r = new FileReader(); r.onloadend = () => res(r.result); r.readAsDataURL(blob);
        }));
    }
    return html.replace(/<img[^>]*>/g, tag => {
        const m = tag.match(/data-img-id="([^"]+)"/);
        if (!m) return tag;
        if (/src="data:/.test(tag)) return tag;
        const u = map.get(m[1]); if (!u) return tag;
        return tag.replace(/\s*src="[^"]*"/, '').replace(/^<img/, `<img src="${u}"`);
    });
}

/** 导出用：按节点/折点收紧过宽画布，让导出页的关系图右边框也贴合最右内容 */
function trimGraphStageHtml(html) {
    if (typeof DOMParser === 'undefined' || !html || !html.includes('kg-graph-stage')) return html;
    return html.replace(/<div class="kg-graph"[^>]*>[\s\S]*?<\/div><\/div>/g, chunk => {
        const doc = new DOMParser().parseFromString(chunk, 'text/html');
        const st = doc.querySelector('.kg-graph-stage');
        if (!st) return chunk;
        const b = graphContentBounds(st);
        if (!b) return chunk;
        const wm = (st.style.width || '').match(/^(\d+)px$/), hm = (st.style.height || '').match(/^(\d+)px$/);
        const cw = wm ? Number(wm[1]) : st.offsetWidth, ch = hm ? Number(hm[1]) : st.offsetHeight;
        const fitW = Math.max(200, Math.ceil(b.right + 12)), fitH = Math.max(140, Math.ceil(b.bottom + 12));
        if (cw - fitW <= 100 && ch - fitH <= 100) return chunk;
        let out = chunk.replace(/(<div class="kg-graph-stage"[^>]*style="[^"]*?)width:\s*\d+px/, '$1width:' + fitW + 'px');
        out = out.replace(/(<div class="kg-graph-stage"[^>]*style="[^"]*?)height:\s*\d+px/, '$1height:' + fitH + 'px');
        out = out.replace(/(<svg class="kg-graph-lines"[^>]*?)width="\d+"/, '$1width="' + fitW + '"');
        out = out.replace(/(<svg class="kg-graph-lines"[^>]*?)height="\d+"/, '$1height="' + fitH + '"');
        out = out.replace(/(<svg class="kg-graph-lines"[^>]*?)viewBox="[^"]*"/, '$1viewBox="0 0 ' + fitW + ' ' + fitH + '"');
        return out;
    });
}

/**
 * 导出专用：批量把 data-img-id 转 base64（一次取全部 blob，比逐张快）。
 * - 保留原有 src="data:..."（不重复转）
 * - 取不到 blob 时保留原 tag（不产生破图占位，由上层决定是否过滤）
 * 用于 settings.js 的 HTML/Word/PDF 导出前清洗 explanation。
 */
export async function hydrateForExport(html) {
    if (!html) return '';
    html = trimGraphStageHtml(html);
    // 关系图：导出页按 A4 正文宽（约 760px）等比缩放，直接完整展示、不出现拉动滚动条
    let out = html.replace(/<div class="kg-graph-stage"([^>]*?)>/g, (m, attrs) => {
        const sm = attrs.match(/style="([^"]*)"/);
        const wm = sm && sm[1].match(/width:\s*(\d+)px/);
        const w = wm ? Number(wm[1]) : 0;
        const z = w > 760 ? Math.max(0.3, Math.round((760 / w) * 1000) / 1000) : 1;
        const clean = sm ? sm[1].replace(/;?\s*--kg-fit-zoom:\s*[\d.]+/g, '') : '';
        const style = clean + (clean && !clean.endsWith(';') ? ';' : '') + '--kg-fit-zoom:' + z;
        return sm ? `<div class="kg-graph-stage"${attrs.replace(sm[0], `style="${style}"`)}>` : `<div class="kg-graph-stage"${attrs} style="--kg-fit-zoom:${z}">`;
    });
    const ids = [...new Set([...out.matchAll(/data-img-id="([^"]+)"/g)].map(m => m[1]))];
    if (ids.length === 0) return out;
    const map = new Map();
    await Promise.all(ids.map(async id => {
        try {
            const rec = await getImageCached(id);
            const blob = rec && (rec.annotatedBlob || rec.originalBlob);
            if (!(blob instanceof Blob) || blob.size === 0) return;
            const dataUrl = await new Promise(res => {
                const r = new FileReader(); r.onloadend = () => res(r.result); r.readAsDataURL(blob);
            });
            map.set(id, dataUrl);
        } catch (_) { /* 单张失败不影响整体 */ }
    }));
    return out.replace(/<img[^>]*>/g, tag => {
        const m = tag.match(/data-img-id="([^"]+)"/);
        if (!m) return tag;
        if (/src="data:/.test(tag)) return tag; // 已是 base64
        const u = map.get(m[1]);
        if (!u) return tag; // 取不到就保留原样
        return tag.replace(/\s*src="[^"]*"/, '').replace(/^<img/, `<img src="${u}"`);
    });
}