const DB_NAME = 'kaogong_db';
const DB_VERSION = 7;   // v7：卡片从 kv 的「整数组一条记录」改成 cards 的「一张卡片一条记录」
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
      // kv：应用级大对象（卡片/文件夹/章节正文），从 localStorage 搬来，避免 5MB 限制
      ['images', 'patterns', 'audios', 'audio_chunks', 'ocr_cache', 'backups', 'attachments', 'versions', 'local_folder_handle', 'kv'].forEach(name => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      });
      if (!db.objectStoreNames.contains('pdfs')) {
        db.createObjectStore('pdfs', { keyPath: 'id' });
      }
      // v7：卡片按 id 分条存。改写一张卡片只写一条记录（几百字节），
      // 不再把整个数组结构化克隆重写一遍（几万张时每次保存要几百 ms）
      if (!db.objectStoreNames.contains('cards')) {
        const os = db.createObjectStore('cards', { keyPath: 'id' });
        os.createIndex('kind', 'kind', { unique: false });
      } else {
        const os = e.target.transaction.objectStore('cards');
        if (!os.indexNames.contains('kind')) os.createIndex('kind', 'kind', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    // 版本升级时若还有旧标签页占着数据库，浏览器会阻塞升级。这里给个提示，
    // 不 reject：用户关掉旧标签页后升级会自动继续，不必重刷。
    req.onblocked = () => {
      console.warn('[db] 数据库升级被其它标签页阻塞');
      import('./ui/toast.js').then(t => {
        t.toastError('还有其它标签页开着旧版本，正在等待它关闭以完成存储升级（关闭后自动继续）', { duration: 12000 });
      }).catch(() => { });
    };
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

/** 批量写：单事务提交，几百条一起落盘比逐条 dbPut 快一个数量级 */
export async function dbBulkPut(store, rows) {
  if (!rows || !rows.length) return 0;
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    rows.forEach(r => { try { os.put(r); } catch (e) { } });
    tx.oncomplete = () => res(rows.length);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('批量写入被中止'));
  });
}

/** 批量删：同样走一个事务 */
export async function dbDeleteMany(store, keys) {
  if (!keys || !keys.length) return 0;
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    keys.forEach(k => { try { os.delete(k); } catch (e) { } });
    tx.oncomplete = () => res(keys.length);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('批量删除被中止'));
  });
}

/** 按索引取一批（cards 按 kind 取某一类卡片） */
export async function dbAllByIndex(store, indexName, key) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).index(indexName).getAll(key);
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}

/** 按索引计数（迁移后校验条数用，不读记录本体） */
export async function dbCountByIndex(store, indexName, key) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).index(indexName).count(key);
    r.onsuccess = () => res(r.result || 0);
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

/**
 * 压缩回收：IndexedDB 删记录后不会立刻把磁盘空间还回去，
 * 反复改图片/标注会让「浏览器已用空间」里留下几十 MB 的"已删除未回收"区。
 * 做法：把所有分区读进内存（本应用数据通常只有几 MB）→ 删库 → 重建 → 原样写回。
 * 数据不丢，只是重新落盘一遍，让浏览器把废页真正释放。
 * 注意：必须关掉其它标签页，否则删库会被阻塞。
 */
export async function compactDatabase() {
  // 先把内存里防抖未落库的卡片数据刷进 IndexedDB，否则读出来的是一份旧快照，
  // 重建 + 刷新之后这几秒内的修改就白丢了
  try {
    const cs = await import('./cardStore.js');
    if (cs.flushCardStore) await cs.flushCardStore();
  } catch (e) { }

  const db = await openDB();
  const names = [...db.objectStoreNames];
  const dump = {};
  let total = 0;
  for (const n of names) {
    try {
      dump[n] = await dbAllRaw(n);
      total += (dump[n] || []).length;
    } catch (e) {
      dump[n] = [];
    }
  }

  // 1) 关库
  await new Promise(res => { try { db.close(); } catch (e) { } res(); });
  dbPromise = null;

  // 2) 删库（被其它标签页占用会 blocked，这里先等 1.2s 再看）
  await new Promise((res, rej) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    let done = false;
    const finish = (err) => { if (done) return; done = true; err ? rej(err) : res(); };
    r.onsuccess = () => finish();
    r.onerror = () => finish(r.error || new Error('删除数据库失败'));
    r.onblocked = () => setTimeout(() => finish(new Error('有其它标签页正在使用数据库，请关掉后重试')), 1200);
  });

  // 3) 重建并回写
  const ndb = await openDB();
  let restored = 0;
  for (const n of names) {
    const rows = dump[n] || [];
    if (!rows.length) continue;
    await new Promise((res, rej) => {
      const tx = ndb.transaction(n, 'readwrite');
      const os = tx.objectStore(n);
      rows.forEach(r => { try { os.put(r); } catch (e) { } });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    restored += rows.length;
  }
  // 卡片正文现在只存在这里，条数对不上必须显式报错，让用户去「本地文件夹 / 备份」恢复
  const kvWant = (dump['kv'] || []).length;
  if (kvWant) {
    const kvGot = (await dbAllRaw('kv')).length;
    if (kvGot !== kvWant) {
      throw new Error(`重写后元数据条数不一致（${kvGot}/${kvWant}），请用本地文件夹的「卡片数据.json」或备份恢复`);
    }
  }
  const cardWant = (dump['cards'] || []).length;
  if (cardWant) {
    const cardGot = (await dbAllRaw('cards')).length;
    if (cardGot !== cardWant) {
      throw new Error(`重写后卡片记录数不一致（${cardGot}/${cardWant}），请用本地文件夹的「卡片数据.json」或备份恢复`);
    }
  }
  return { total, restored };
}