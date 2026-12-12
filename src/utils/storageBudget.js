/**
 * 存储额度统一出口
 * - 浏览器不允许网页设定/调高 IndexedDB 配额，额度由浏览器按设备算好。
 * - 这里只做「读取真实额度 + 写入前预判剩余空间 + 展示格式化」。
 * - 配额本身来自 navigator.storage.estimate().quota，桌面端随磁盘变化，移动端由系统封顶。
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** 读取真实额度；不支持时返回 null（不代表 0，别拦截写入） */
export async function getStorageInfo() {
  if (!(navigator.storage && navigator.storage.estimate)) return null;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    if (!quota) return null;
    const free = Math.max(0, quota - usage);
    return { usage, quota, free, percent: Math.min(100, (usage / quota) * 100) };
  } catch (e) {
    return null;
  }
}

/** 是否可以持久化（防自动清理）；这不会增加额度 */
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (e) { }
  return false;
}

/** 人类可读的体积 */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n >= GB) return (n / GB).toFixed(n >= 10 * GB ? 0 : 1) + ' GB';
  if (n >= MB) return (n / MB).toFixed(n >= 100 * MB ? 0 : 1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

/**
 * 写入前预判：剩余空间是否够放这份数据。
 * 预留 8% 余量，避免"刚好够"时浏览器内部开销导致 QuotaExceeded。
 * @returns {{ok:boolean, info:object|null, msg:string}}
 */
export async function checkStorageBudget(bytes) {
  const info = await getStorageInfo();
  if (!info) return { ok: true, info: null, msg: '' }; // 读不到就不拦，交给浏览器报错
  if (!Number.isFinite(bytes) || bytes <= 0) return { ok: true, info, msg: '' };

  const reserve = Math.max(info.quota * 0.08, 64 * MB);
  if (bytes + reserve <= info.free) return { ok: true, info, msg: '' };

  return {
    ok: false,
    info,
    msg: `剩余空间约 ${formatBytes(info.free)}，本次要写入 ${formatBytes(bytes)}，空间不足。` +
      `请先到「设置 → 存储用量与瘦身」导出备份并清理，或绑定本地文件夹（桌面 Chrome/Edge）。`
  };
}

/**
 * 估算一条 IndexedDB 记录的体积：Blob 取真实 size，字符串按 UTF-16 字节算。
 * 用于「占用明细」把每条 store 都摊开，避免所有未知都堆到「其他」里。
 */
export function estimateRecordBytes(rec, depth = 0) {
  if (rec == null || depth > 4) return 0;
  if (typeof Blob !== 'undefined' && rec instanceof Blob) return rec.size || 0;
  if (typeof ArrayBuffer !== 'undefined' && rec instanceof ArrayBuffer) return rec.byteLength || 0;
  if (typeof rec === 'string') return rec.length * 2;
  if (typeof rec === 'number' || typeof rec === 'boolean') return 8;
  if (typeof rec !== 'object') return 0;
  let n = 0;
  for (const k in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, k)) continue;
    n += estimateRecordBytes(rec[k], depth + 1);
  }
  return n;
}

/**
 * 统计 Cache Storage 各分区的真实体积（离线外壳 / 运行时）。
 * 单个响应读 blob 大小，代价可控：只会发生在用户主动点「占用明细」时。
 */
export async function cacheStats() {
  if (typeof caches === 'undefined') return { total: 0, parts: [] };
  const parts = [];
  let total = 0;
  try {
    const names = await caches.keys();
    for (const name of names) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      let bytes = 0;
      let blobProbe = 0;      // 兜底读 blob 的次数上限，避免大缓存把页面卡住
      for (const req of reqs) {
        try {
          const res = await cache.match(req);
          if (!res) continue;
          const len = parseInt(res.headers.get('content-length') || '', 10);
          if (Number.isFinite(len) && len > 0) {
            bytes += len;
            continue;
          }
          if (blobProbe >= 60) continue;
          blobProbe++;
          const blob = await res.clone().blob();
          bytes += blob.size || 0;
        } catch (e) { }
      }
      if (bytes > 0) parts.push({ name, bytes, entries: reqs.length });
      total += bytes;
    }
  } catch (e) { }
  parts.sort((a, b) => b.bytes - a.bytes);
  return { total, parts };
}

/**
 * 折中清理：只删「可再下载」的跨源缓存（OCR 语言包 / wasm / CDN 库），
 * 同源应用外壳与 vendor 一律不动，保证离线仍能开页面。
 * @param {number} maxBytes 清理目标：清到不超过这个体积
 * @returns {Promise<number>} 实际释放字节
 */
export async function trimCaches(maxBytes = 64 * MB) {
  if (typeof caches === 'undefined') return 0;
  let freed = 0;
  try {
    const origin = self.location.origin;
    const items = [];
    const names = await caches.keys();
    for (const name of names) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      for (const req of reqs) {
        // 同源（应用代码 / vendor / 图标）不参与清理
        let sameOrigin = false;
        try { sameOrigin = new URL(req.url).origin === origin; } catch (e) { sameOrigin = true; }
        if (sameOrigin) continue;
        let size = 0;
        try {
          const res = await cache.match(req);
          if (res) {
            const len = parseInt(res.headers.get('content-length') || '', 10);
            size = (Number.isFinite(len) && len > 0) ? len : ((await res.clone().blob()).size || 0);
          }
        } catch (e) { }
        items.push({ cache, req, size });
      }
    }
    items.sort((a, b) => b.size - a.size);
    // 只按「可删除的跨源部分」计算总量：同源外壳与 vendor 一律保留
    let current = items.reduce((s, it) => s + it.size, 0);
    for (const it of items) {
      if (current <= maxBytes) break;
      try {
        await it.cache.delete(it.req);
        current -= it.size;
        freed += it.size;
      } catch (e) { }
    }
  } catch (e) { }
  return freed;
}

/**
 * 启动兜底：离线缓存超过阈值就裁到目标体积（只删跨源、可再下载的资源）。
 * 每会话只跑一次；OCR 语言包会在下次识别时按需重新下载，不会长期堆到 70MB+。
 */
export async function autoTrimCacheOnBoot(limitBytes = 40 * MB, targetBytes = 28 * MB) {
  if (typeof caches === 'undefined') return 0;
  try {
    if (sessionStorage.getItem('kg_cache_trimmed') === '1') return 0;
    const s = await cacheStats();
    if (s.total <= limitBytes) return 0;
    const freed = await trimCaches(targetBytes);
    sessionStorage.setItem('kg_cache_trimmed', '1');
    return freed;
  } catch (e) {
    return 0;
  }
}

/**
 * 控制台诊断：一条命令打印「每个 IndexedDB 分区 + 每个缓存 + 缓存里最大的 15 个文件」。
 * 用法：F12 → Console → kgStorageReport()
 */
export async function storageReport() {
  const info = await getStorageInfo();
  const lines = [];
  lines.push(`===== 总占用 ${info ? formatBytes(info.usage) + ' / 配额 ' + formatBytes(info.quota) : '读不到配额'} =====`);

  const stores = ['images', 'pdfs', 'attachments', 'audios', 'audio_chunks', 'patterns', 'ocr_cache', 'backups', 'versions'];
  lines.push('\n--- IndexedDB 分区 ---');
  try {
    const { dbAllRaw } = await import('../db.js');
    for (const s of stores) {
      try {
        const rows = await dbAllRaw(s);
        let bytes = 0;
        const fieldBytes = {};
        rows.forEach(r => {
          bytes += estimateRecordBytes(r);
          // 记一下最大的字段，方便判断是原图还是标注图占的
          for (const k of ['originalBlob', 'annotatedBlob', 'strokeBlob', 'blob', 'fileSize', 'text']) {
            const v = r && r[k];
            const b = v && typeof v.size === 'number' ? v.size : (typeof v === 'string' ? v.length * 2 : 0);
            if (b > 0) fieldBytes[k] = (fieldBytes[k] || 0) + b;
          }
        });
        const top = Object.entries(fieldBytes).sort((a, b) => b[1] - a[1]).slice(0, 3)
          .map(([k, v]) => `${k} ${formatBytes(v)}`).join(' / ');
        lines.push(`${s.padEnd(14)} ${formatBytes(bytes).padStart(9)}  ${String(rows.length).padStart(4)} 条  ${top}`);
      } catch (e) {
        lines.push(`${s.padEnd(14)} 读取失败`);
      }
    }
  } catch (e) {
    lines.push('IndexedDB 读取失败：' + (e.message || e));
  }

  lines.push('\n--- Cache Storage（离线缓存） ---');
  try {
    const names = await caches.keys();
    const big = [];
    for (const name of names) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      let bytes = 0;
      let probe = 0;
      for (const req of reqs) {
        let size = 0;
        try {
          const res = await cache.match(req);
          if (!res) continue;
          const len = parseInt(res.headers.get('content-length') || '', 10);
          if (Number.isFinite(len) && len > 0) size = len;
          else if (probe < 80) { probe++; size = (await res.clone().blob()).size || 0; }
        } catch (e) { }
        bytes += size;
        big.push({ name, url: req.url, size });
      }
      lines.push(`${name.padEnd(18)} ${formatBytes(bytes).padStart(9)}  ${reqs.length} 条`);
    }
    big.sort((a, b) => b.size - a.size);
    lines.push('\n单文件 Top 15：');
    big.slice(0, 15).forEach((it, i) => {
      lines.push(`${String(i + 1).padStart(2)}. ${formatBytes(it.size).padStart(9)}  [${it.name}]  ${it.url}`);
    });
  } catch (e) {
    lines.push('缓存读取失败：' + (e.message || e));
  }

  const text = lines.join('\n');
  console.log(text);
  return text;
}

/** 额度说明文案：不再写死 10GB */
export function quotaHint(info, isPWA = false) {
  if (!info) return '当前浏览器不支持查询存储额度。';
  const mode = isPWA ? '独立 App 模式' : '普通网页模式';
  return `浏览器按设备分配额度：可用 ${formatBytes(info.quota)}，已用 ${formatBytes(info.usage)}，` +
    `剩余 ${formatBytes(info.free)}（${info.percent.toFixed(1)}% · ${mode}）。` +
    `桌面端额度通常随磁盘大小变化，手机/平板由系统封顶；额度无法由网页自行调高。`;
}
