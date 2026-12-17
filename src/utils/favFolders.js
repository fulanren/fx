/**
 * 常用文件夹（文件选择用）
 * - 用 File System Access API 的 showDirectoryPicker 让用户授权一个文件夹，
 *   目录句柄（FileSystemDirectoryHandle）可以直接存进 IndexedDB，刷新/重开浏览器后仍在。
 * - 存到既有对象仓库 local_folder_handle 里（id 以 'fav:' 开头），不用升数据库版本。
 * - 仅桌面 Chrome/Edge 等支持目录选择器的环境可用；不支持时调用方自动回落到系统文件选择框。
 */
import { dbPut, dbBulkPut, dbDeleteMany, dbAll } from '../db.js';

const STORE = 'local_folder_handle';
const PREFIX = 'fav:';
export const FAV_FOLDERS_CHANGED = 'kg-fav-folders-changed';

/** 当前环境是否支持选文件夹（需 HTTPS 或 localhost + 支持 showDirectoryPicker 的浏览器） */
export function isFavFolderSupported() {
  return typeof window !== 'undefined' && window.isSecureContext && typeof window.showDirectoryPicker === 'function';
}

function notifyChanged() {
  try { window.dispatchEvent(new CustomEvent(FAV_FOLDERS_CHANGED)); } catch (e) { }
}

/** 列出常用文件夹（按 order 升序） */
export async function listFavFolders() {
  try {
    const rows = await dbAll(STORE);
    return (rows || [])
      .filter(r => r && typeof r.id === 'string' && r.id.startsWith(PREFIX) && r.handle)
      .sort((a, b) => (a.order || 0) - (b.order || 0) || (a.addedAt || 0) - (b.addedAt || 0));
  } catch (e) {
    console.warn('[favFolders] 读取常用文件夹失败', e);
    return [];
  }
}

/** 把一个目录句柄加入常用文件夹（自动去重） */
export async function addFavFolderHandle(handle) {
  if (!handle) return { ok: false, msg: '未选择文件夹' };
  const rows = await listFavFolders();
  for (const r of rows) {
    try {
      if (r.handle && typeof r.handle.isSameEntry === 'function' && await r.handle.isSameEntry(handle)) {
        return { ok: false, duplicate: true, folder: r };
      }
    } catch (e) { /* 句柄失效则忽略，继续判重 */ }
  }
  const rec = {
    id: PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    handle,
    name: handle.name || '文件夹',
    addedAt: Date.now(),
    order: rows.length ? (rows[rows.length - 1].order || rows.length) + 1 : 1,
    lastUsedAt: 0,
  };
  await dbPut(STORE, rec);
  notifyChanged();
  return { ok: true, folder: rec };
}

/** 弹出系统目录选择器并加入常用文件夹（必须在用户点击等手势中调用） */
export async function pickAndAddFavFolder() {
  if (!isFavFolderSupported()) {
    return { ok: false, unsupported: true, msg: '当前浏览器不支持添加本地文件夹（需桌面版 Chrome/Edge 的 HTTPS 页面）' };
  }
  try {
    const handle = await window.showDirectoryPicker({ id: 'kg-fav-folders', mode: 'read' });
    return await addFavFolderHandle(handle);
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, canceled: true };
    return { ok: false, msg: '添加失败：' + ((e && e.message) || e) };
  }
}

/** 确认文件夹读取权限；interactive=true 时会在需要时弹出授权提示 */
export async function ensureFavPermission(folder, mode = 'read', interactive = true) {
  const handle = folder && folder.handle;
  if (!handle) return false;
  try {
    if (typeof handle.queryPermission === 'function') {
      let perm = await handle.queryPermission({ mode });
      if (perm === 'granted') return true;
      if (!interactive) return false;
    }
    if (typeof handle.requestPermission === 'function') {
      const perm2 = await handle.requestPermission({ mode });
      return perm2 === 'granted';
    }
    return true;
  } catch (e) {
    return false;
  }
}

/** 批量删除常用文件夹（只删记录，不删磁盘上的真实文件夹） */
export async function removeFavFolders(ids) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return;
  await dbDeleteMany(STORE, list);
  notifyChanged();
}

/** 重命名常用文件夹显示名称 */
export async function renameFavFolder(id, name) {
  const rows = await listFavFolders();
  const target = rows.find(r => r.id === id);
  if (!target) return false;
  const trimmed = String(name || '').trim();
  if (!trimmed) return false;
  await dbPut(STORE, { ...target, name: trimmed });
  notifyChanged();
  return true;
}

/** 按给定 id 顺序重排（批量写入一个事务） */
export async function reorderFavFolders(orderedIds) {
  const rows = await listFavFolders();
  const byId = new Map(rows.map(r => [r.id, r]));
  const next = [];
  (orderedIds || []).forEach((id, i) => {
    const r = byId.get(id);
    if (r) { next.push({ ...r, order: i + 1 }); byId.delete(id); }
  });
  byId.forEach(r => next.push(r));
  if (!next.length) return;
  await dbBulkPut(STORE, next);
  notifyChanged();
}

/** 记录最近使用时间（轻量，不阻塞界面） */
export async function touchFavFolder(folder) {
  if (!folder || !folder.id) return;
  try { await dbPut(STORE, { ...folder, lastUsedAt: Date.now() }); } catch (e) { }
}

/** 列出目录下一层内容：目录在前、文件在后，名称按中文习惯排序 */
export async function listDirEntries(handle) {
  const dirs = [];
  const files = [];
  if (!handle || typeof handle.values !== 'function') return { dirs, files };
  for await (const entry of handle.values()) {
    if (!entry) continue;
    if (entry.kind === 'directory') dirs.push({ name: entry.name, kind: 'directory', handle: entry });
    else files.push({ name: entry.name, kind: 'file', handle: entry });
  }
  const cmp = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  dirs.sort(cmp); files.sort(cmp);
  return { dirs, files };
}
