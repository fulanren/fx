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
    for (const id of ids) {
        const rec = await getImageCached(id);
        const blob = rec && (rec.annotatedBlob || rec.originalBlob);
        if (blob instanceof Blob && blob.size > 0) map.set(id, imgObjectUrl(id, blob));
    }
    return html.replace(/<img[^>]*>/g, tag => {
        const m = tag.match(/data-img-id="([^"]+)"/);
        if (!m) return tag;
        const u = map.get(m[1]) || '';
        let out = tag.replace(/\s*src="[^"]*"/, '');
        return u ? out.replace(/^<img/, `<img src="${u}"`) : out;
    });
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