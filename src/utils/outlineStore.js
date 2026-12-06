// src/utils/outlineStore.js
// 统一大纲存储：不绑定具体文件类型。
// - 新键：kg_outline_{fileId}（fileId 可以是 pdf/doc/zip/image 的 id）
// - 兼容旧键：kg_pdf_outline_{pdfId}（只读，读到后自动迁移到新键）
// - 书签同理：kg_outline_bookmarks_{fileId} / 旧 kg_pdf_bookmarks_{pdfId}
// 值的结构由调用方决定（树或扁平数组），本模块只负责存取，不做结构校验。

const PREFIX = 'kg_outline_';
const OLD_PREFIX = 'kg_pdf_outline_';
const BOOKMARK_PREFIX = 'kg_outline_bookmarks_';
const OLD_BOOKMARK_PREFIX = 'kg_pdf_bookmarks_';

export function outlineKey(fileId) { return `${PREFIX}${fileId}`; }
export function bookmarkKey(fileId) { return `${BOOKMARK_PREFIX}${fileId}`; }

/** 读大纲：优先新键，回退旧键；读到旧键自动迁移到新键并删旧键 */
export function getOutline(fileId) {
    if (!fileId) return null;
    const newKey = outlineKey(fileId);
    const raw = localStorage.getItem(newKey);
    if (raw) {
        try { return JSON.parse(raw); } catch { return null; }
    }
    const oldKey = `${OLD_PREFIX}${fileId}`;
    const oldRaw = localStorage.getItem(oldKey);
    if (oldRaw) {
        try {
            const val = JSON.parse(oldRaw);
            // 自动迁移
            localStorage.setItem(newKey, oldRaw);
            localStorage.removeItem(oldKey);
            return val;
        } catch { return null; }
    }
    return null;
}

export function saveOutline(fileId, outline) {
    if (!fileId) return false;
    try {
        localStorage.setItem(outlineKey(fileId), JSON.stringify(outline));
        return true;
    } catch (e) { console.error('大纲存储失败', e); return false; }
}

export function deleteOutline(fileId) {
    if (!fileId) return;
    localStorage.removeItem(outlineKey(fileId));
    localStorage.removeItem(`${OLD_PREFIX}${fileId}`);
}

export function getBookmarks(fileId) {
    if (!fileId) return [];
    const raw = localStorage.getItem(bookmarkKey(fileId));
    if (raw) { try { return JSON.parse(raw); } catch { return []; } }
    const oldRaw = localStorage.getItem(`${OLD_BOOKMARK_PREFIX}${fileId}`);
    if (oldRaw) {
        try {
            const val = JSON.parse(oldRaw);
            localStorage.setItem(bookmarkKey(fileId), oldRaw);
            localStorage.removeItem(`${OLD_BOOKMARK_PREFIX}${fileId}`);
            return val;
        } catch { return []; }
    }
    return [];
}

export function saveBookmarks(fileId, list) {
    if (!fileId) return false;
    try { localStorage.setItem(bookmarkKey(fileId), JSON.stringify(list)); return true; }
    catch (e) { console.error('书签存储失败', e); return false; }
}

/** 收集全站所有大纲（导出用）。返回 { fileId: outline } */
export function collectAllOutlines() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith(PREFIX)) {
            const fileId = k.slice(PREFIX.length);
            try { out[fileId] = JSON.parse(localStorage.getItem(k)); } catch { }
        } else if (k.startsWith(OLD_PREFIX)) {
            const fileId = k.slice(OLD_PREFIX.length);
            if (!out[fileId]) {
                try { out[fileId] = JSON.parse(localStorage.getItem(k)); } catch { }
            }
        }
    }
    return out;
}

/** 收集全站所有书签（导出用）。返回 { fileId: bookmarks[] } */
export function collectAllBookmarks() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith(BOOKMARK_PREFIX)) {
            const fileId = k.slice(BOOKMARK_PREFIX.length);
            try { out[fileId] = JSON.parse(localStorage.getItem(k)); } catch { }
        } else if (k.startsWith(OLD_BOOKMARK_PREFIX)) {
            const fileId = k.slice(OLD_BOOKMARK_PREFIX.length);
            if (!out[fileId]) {
                try { out[fileId] = JSON.parse(localStorage.getItem(k)); } catch { }
            }
        }
    }
    return out;
}