// src/utils/richimg.js
// 富文本图片工具：objectURL 缓存 / 水合 / 导出用 base64 化 / 自包含 HTML
// 从 editPoint.js 顶部抽出，editPoint.js 与 settings.js 共用。
// 兼容两种 <img>：① <img data-img-id="xxx">（migrateBase64 / doSave 落库形态，无 src）
//                 ② <img src="data:..." data-img-id="xxx">（未迁移的老数据）
import { getImageCached } from '../db.js';

const __imgUrlCache = new Map();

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

/** 列表解释框里绝对定位图片不占文档流：按图片底部撑开容器高度，避免盖住下方内容/被裁掉 */
export function fitExplainDisplay(box) {
    if (!box) return;
    let maxBottom = 0;
    box.querySelectorAll('img').forEach(im => {
        if (getComputedStyle(im).position !== 'absolute') return;
        const top = parseFloat(im.style.top) || 0;
        const h = parseFloat(im.style.height) || im.offsetHeight || 0;
        if (h > 0) maxBottom = Math.max(maxBottom, top + h + 8);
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

/**
 * 导出专用：批量把 data-img-id 转 base64（一次取全部 blob，比逐张快）。
 * - 保留原有 src="data:..."（不重复转）
 * - 取不到 blob 时保留原 tag（不产生破图占位，由上层决定是否过滤）
 * 用于 settings.js 的 HTML/Word/PDF 导出前清洗 explanation。
 */
export async function hydrateForExport(html) {
    if (!html) return '';
    const ids = [...new Set([...html.matchAll(/data-img-id="([^"]+)"/g)].map(m => m[1]))];
    if (ids.length === 0) return html;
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
    return html.replace(/<img[^>]*>/g, tag => {
        const m = tag.match(/data-img-id="([^"]+)"/);
        if (!m) return tag;
        if (/src="data:/.test(tag)) return tag; // 已是 base64
        const u = map.get(m[1]);
        if (!u) return tag; // 取不到就保留原样
        return tag.replace(/\s*src="[^"]*"/, '').replace(/^<img/, `<img src="${u}"`);
    });
}