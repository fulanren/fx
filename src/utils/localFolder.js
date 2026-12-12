/**
 * 本地文件夹后端（File System Access API）
 * - 仅桌面 Chrome/Edge 支持，需 HTTPS 或 localhost，需用户手势授权。
 * - 绑定后，新写入的 PDF 以真实文件写到用户选的文件夹，空间上限=磁盘剩余，
 *   不再占用浏览器 IndexedDB 配额；记录仍留在 IndexedDB，只是 blob 换成句柄引用。
 * - 不支持的浏览器（含 iOS Safari）自动回落到 IndexedDB，行为完全不变。
 */

const KEY_NAME = 'kg_local_folder_name';
const HANDLE_STORE = 'local_folder_handle';

let cachedHandle = null;

/** 是否支持本地文件夹后端 */
export function isLocalFolderSupported() {
  return !!(typeof window !== 'undefined' && window.isSecureContext && window.showDirectoryPicker);
}

/** 当前是否已绑定（有名字即视为绑定） */
export function isLocalFolderBound() {
  try { return !!localStorage.getItem(KEY_NAME); } catch (e) { return false; }
}

export function getLocalFolderName() {
  try { return localStorage.getItem(KEY_NAME) || ''; } catch (e) { return ''; }
}

/** 从 IndexedDB 读取目录句柄（懒加载 + 缓存）；失败返回 null */
export async function getLocalFolderHandle() {
  if (cachedHandle) return cachedHandle;
  try {
    const { dbGet } = await import('../db.js');
    const rec = await dbGet(HANDLE_STORE, 'root');
    cachedHandle = rec && rec.handle ? rec.handle : null;
  } catch (e) {
    cachedHandle = null;
  }
  return cachedHandle;
}

/** 检查读写权限；返回 'granted' | 'prompt' | 'denied' | 'none' */
export async function checkLocalFolderPermission() {
  const handle = await getLocalFolderHandle();
  if (!handle || !handle.queryPermission) return 'none';
  try { return await handle.queryPermission({ mode: 'readwrite' }); } catch (e) { return 'none'; }
}

/**
 * 让用户选一个文件夹并绑定。必须在用户点击等手势里调用。
 * @returns {{ok:boolean, name:string, msg:string}}
 */
export async function bindLocalFolder() {
  if (!isLocalFolderSupported()) {
    return { ok: false, name: '', msg: '当前浏览器/环境不支持本地文件夹写入（需桌面 Chrome/Edge + HTTPS）。' };
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      const ask = await handle.requestPermission({ mode: 'readwrite' });
      if (ask !== 'granted') return { ok: false, name: '', msg: '未获得文件夹写入权限。' };
    }
    const { dbPut } = await import('../db.js');
    await dbPut(HANDLE_STORE, { id: 'root', handle, name: handle.name });
    cachedHandle = handle;
    try { localStorage.setItem(KEY_NAME, handle.name); } catch (e) { }
    return { ok: true, name: handle.name, msg: '' };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, name: '', msg: '' };
    return { ok: false, name: '', msg: '绑定失败：' + ((e && e.message) || e) };
  }
}

/** 解绑：只删绑定关系和句柄，不动已写入的文件 */
export async function unbindLocalFolder() {
  cachedHandle = null;
  try {
    const { dbDelete } = await import('../db.js');
    await dbDelete(HANDLE_STORE, 'root');
  } catch (e) { }
  try { localStorage.removeItem(KEY_NAME); } catch (e) { }
}

/** 把 Blob 写入本地文件夹，返回相对文件名；失败返回 null（调用方回落到 IndexedDB） */
export async function writeLocalPdf(pdfId, blob) {
  const handle = await getLocalFolderHandle();
  if (!handle) return null;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return null;
    const fileName = String(pdfId).replace(/[^a-zA-Z0-9_-]/g, '') + '.pdf';
    const fh = await handle.getFileHandle(fileName, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    return fileName;
  } catch (e) {
    return null;
  }
}

/** 从本地文件夹读回 Blob；失败返回 null */
export async function readLocalPdf(fileName) {
  const handle = await getLocalFolderHandle();
  if (!handle || !fileName) return null;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return null;
    const fh = await handle.getFileHandle(fileName);
    return await fh.getFile();
  } catch (e) {
    return null;
  }
}

/** 删除本地文件夹里的文件 */
export async function deleteLocalPdf(fileName) {
  const handle = await getLocalFolderHandle();
  if (!handle || !fileName) return false;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return false;
    await handle.removeEntry(fileName);
    return true;
  } catch (e) {
    return false;
  }
}

/** 写一个 JSON 文件到绑定文件夹（卡片快照等），成功返回 true */
export async function writeLocalJson(fileName, data) {
  const handle = await getLocalFolderHandle();
  if (!handle || !fileName) return false;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return false;
    const fh = await handle.getFileHandle(fileName, { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(data));
    await w.close();
    return true;
  } catch (e) {
    return false;
  }
}

/** 从绑定文件夹读回 JSON，失败返回 null */
export async function readLocalJson(fileName) {
  const handle = await getLocalFolderHandle();
  if (!handle || !fileName) return null;
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return null;
    const fh = await handle.getFileHandle(fileName);
    const file = await fh.getFile();
    return JSON.parse(await file.text());
  } catch (e) {
    return null;
  }
}

/** 在用户手势里确保读写权限；恢复按钮点击时先调这个 */
export async function ensureLocalFolderPermission() {
  const handle = await getLocalFolderHandle();
  if (!handle || !handle.requestPermission) return false;
  try {
    let p = await handle.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted') p = await handle.requestPermission({ mode: 'readwrite' });
    return p === 'granted';
  } catch (e) {
    return false;
  }
}

/**
 * 刷新后自愈：文件系统权限是会话级的，浏览器重开/刷新后会退回 'prompt'。
 * 这里挂一个一次性监听，用户第一次点击/按键时立刻申请恢复（手势内 requestPermission 才有效），
 * 已授权时它直接返回 'granted'、不会弹窗，所以无副作用。
 */
let autoRestoreInstalled = false;
export function installAutoPermissionRestore(onRestored) {
  if (autoRestoreInstalled || typeof document === 'undefined') return;
  if (!isLocalFolderBound()) return;
  // 用户在本次会话里已拒绝过，就不再反复弹窗打扰
  try { if (sessionStorage.getItem('kg_lf_perm_skip') === '1') return; } catch (e) { }
  autoRestoreInstalled = true;

  getLocalFolderHandle(); // 预热句柄，让手势里能同步拿到

  let finished = false;
  const onGesture = () => {
    if (finished) return;
    const h = cachedHandle;
    if (!h || !h.requestPermission) return; // 句柄还没读出来，等下一次手势
    finished = true;
    remove();
    Promise.resolve(h.requestPermission({ mode: 'readwrite' }))
      .then((p) => {
        if (p === 'granted') {
          try { sessionStorage.removeItem('kg_lf_perm_skip'); } catch (e) { }
          if (typeof onRestored === 'function') onRestored();
        } else {
          try { sessionStorage.setItem('kg_lf_perm_skip', '1'); } catch (e) { }
        }
      })
      .catch(() => { });
  };
  const remove = () => {
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
  };
  document.addEventListener('pointerdown', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
}
