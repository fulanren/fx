const DB_NAME = 'kaogong_db';
const DB_VERSION = 5;
let dbPromise = null;

// ---- 存储后端适配：本地文件夹（桌面） + 写入前预算检查 ----
let _lf = null;
async function lf() {
  if (_lf) return _lf;
  try { _lf = await import('./utils/localFolder.js'); } catch (e) { _lf = {}; }
  return _lf;
}
let _budget = null;
async function budget() {
  if (_budget) return _budget;
  try { _budget = await import('./utils/storageBudget.js'); } catch (e) { _budget = {}; }
  return _budget;
}

// 本地文件夹模式下：把 PDF 的 blob 写成真实文件，record 里留下 localFile + fileSize
async function pdfPut(value) {
  const mod = await lf();
  let v = value;
  if (mod.isLocalFolderBound && mod.isLocalFolderBound() && value && value.blob && value.blob.size != null) {
    const fileName = await mod.writeLocalPdf(value.id, value.blob);
    if (fileName) v = { ...value, blob: null, localFile: fileName, fileSize: value.blob.size };
  } else {
    const b = await budget();
    if (b.checkStorageBudget && value && value.blob && value.blob.size != null) {
      const chk = await b.checkStorageBudget(value.blob.size);
      if (!chk.ok) throw Object.assign(new Error(chk.msg), { name: 'QuotaExceededError' });
    }
  }
  return v;
}

// 读取时把本地文件还原成真实 File（getFile 只读元数据不读字节）
// dbAll 也必须还原：有调用点会把 dbAll 的记录再 dbPut 回去，占位对象会写坏文件
async function pdfGet(rec) {
  if (!rec) return rec;
  const mod = await lf();
  if (!rec.localFile || !(mod.isLocalFolderBound && mod.isLocalFolderBound())) return rec;
  const file = await mod.readLocalPdf(rec.localFile);
  if (file) return { ...rec, blob: file };
  return { ...rec, blob: null, localMissing: true };
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      ['images', 'patterns', 'audios', 'audio_chunks', 'ocr_cache', 'backups', 'attachments', 'versions', 'local_folder_handle'].forEach(name => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      });
      if (!db.objectStoreNames.contains('pdfs')) {
        db.createObjectStore('pdfs', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function dbPut(store, value) {
  const db = await openDB();
  const v = (store === 'pdfs') ? await pdfPut(value) : value;
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const r = tx.objectStore(store).put(v);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function dbGet(store, key) {
  const db = await openDB();
  const rec = await new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return (store === 'pdfs') ? pdfGet(rec) : rec;
}

// ============ 图片内存缓存 ============
const imageCache = new Map();

export async function getImageCached(imageId) {
  if (imageCache.has(imageId)) return imageCache.get(imageId);
  const img = await dbGet('images', imageId);
  if (img) imageCache.set(imageId, img);
  return img;
}

export async function putImageCached(record) {
  await dbPut('images', record);
  imageCache.set(record.id, record);
}

export async function deleteImageCached(imageId) {
  await dbDelete('images', imageId);
  imageCache.delete(imageId);
}

export function clearImageCache() {
  imageCache.clear();
}

export async function dbDelete(store, key) {
  if (store === 'pdfs') {
    const mod = await lf();
    if (mod.isLocalFolderBound && mod.isLocalFolderBound()) {
      const rec = await dbGet('pdfs', key);
      if (rec && rec.localFile) await mod.deleteLocalPdf(rec.localFile);
    }
  }
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const r = tx.objectStore(store).delete(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function dbAll(store) {
  const db = await openDB();
  const rows = await new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  if (store !== 'pdfs') return rows;
  return Promise.all(rows.map(r => pdfGet(r)));
}

/** 不做本地文件还原的原始读取（统计占用用，避免逐个读磁盘） */
export async function dbAllRaw(store) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function storageSelfCheck() {
  try {
    await dbPut('backups', { id: '__sc__', at: Date.now() });
    await dbDelete('backups', '__sc__');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e };
  }
}