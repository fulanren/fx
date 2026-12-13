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
      let blobProbe = 0;      // 兜底读 blob 的次数上限，避免超大缓存把页面卡住
      let unmeasured = 0;
      for (const req of reqs) {
        try {
          const res = await cache.match(req);
          if (!res) continue;
          const len = parseInt(res.headers.get('content-length') || '', 10);
          if (Number.isFinite(len) && len > 0) {
            bytes += len;
            continue;
          }
          // 没有 content-length 就必须读 blob 才知道大小；上限放宽到 400 条，
          // 否则 sanity 里那些没带长度的条目会被当成 0，总量严重低估
          if (blobProbe >= 400) { unmeasured++; continue; }
          blobProbe++;
          const blob = await res.clone().blob();
          bytes += blob.size || 0;
        } catch (e) { unmeasured++; }
      }
      if (bytes > 0) parts.push({ name, bytes, entries: reqs.length, unmeasured });
      total += bytes;
    }
  } catch (e) { }
  parts.sort((a, b) => b.bytes - a.bytes);
  return { total, parts };
}

/**
 * 控制台诊断：一条命令打印「每个 IndexedDB 分区 + 每个缓存 + 缓存里最大的 15 个文件」。
 * 用法：F12 → Console → kgStorageReport()
 */
export async function storageReport() {
  const info = await getStorageInfo();
  const lines = [];
  lines.push(`===== 总占用 ${info ? formatBytes(info.usage) + ' / 配额 ' + formatBytes(info.quota) : '读不到配额'} =====`);

  // 浏览器自己给出的分项（Chrome 121+ 有 usageDetails，能直接看出 indexedDB / caches / localStorage）
  try {
    const est = await navigator.storage.estimate();
    if (est && est.usageDetails) {
      lines.push('--- 浏览器自报分项 (usageDetails) ---');
      Object.entries(est.usageDetails).forEach(([k, v]) => {
        lines.push(`${k.padEnd(14)} ${formatBytes(v)}`);
      });
    }
  } catch (e) { }

  // 枚举本 origin 下所有 IndexedDB 数据库（不只本应用），把"别人的"也找出来
  lines.push('\n--- IndexedDB 数据库 ---');
  const openNamed = (name) => new Promise((res, rej) => {
    const r = indexedDB.open(name);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  let anyDb = false;
  try {
    const dbs = (indexedDB.databases ? await indexedDB.databases() : []) || [];
    for (const d of dbs) {
      if (!d || !d.name) continue;
      anyDb = true;
      let db = null;
      try { db = await openNamed(d.name); } catch (e) { lines.push(`[${d.name}] 打不开`); continue; }
      const names = [...db.objectStoreNames];
      let dbBytes = 0;
      const detail = [];
      for (const s of names) {
        try {
          const rows = await new Promise((res, rej) => {
            const tx = db.transaction(s, 'readonly');
            const r = tx.objectStore(s).getAll();
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
          });
          let bytes = 0;
          const fieldBytes = {};
          (rows || []).forEach(r => {
            bytes += estimateRecordBytes(r);
            for (const k of ['originalBlob', 'annotatedBlob', 'strokeBlob', 'blob', 'fileSize', 'text', 'data', 'value']) {
              const v = r && r[k];
              const b = v && typeof v.size === 'number' ? v.size : (typeof v === 'string' ? v.length * 2 : 0);
              if (b > 0) fieldBytes[k] = (fieldBytes[k] || 0) + b;
            }
          });
          dbBytes += bytes;
          const top = Object.entries(fieldBytes).sort((a, b) => b[1] - a[1]).slice(0, 3)
            .map(([k, v]) => `${k} ${formatBytes(v)}`).join(' / ');
          detail.push(`    ${String(s).padEnd(18)} ${formatBytes(bytes).padStart(9)}  ${String((rows || []).length).padStart(4)} 条  ${top}`);
        } catch (e) {
          detail.push(`    ${String(s).padEnd(18)} 读取失败`);
        }
      }
      lines.push(`[${d.name}] 合计 ${formatBytes(dbBytes)}`);
      detail.forEach(l => lines.push(l));
      try { db.close(); } catch (e) { }
    }
    if (!anyDb) lines.push('（浏览器不支持枚举数据库，请用 Chrome/Edge 打开）');
  } catch (e) {
    lines.push('IndexedDB 枚举失败：' + (e.message || e));
  }


  lines.push('\n--- Cache Storage（离线缓存） ---');
  try {
    const names = await caches.keys();
    const big = [];
    let cacheSum = 0, unmeasured = 0;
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
          else if (probe < 400) { probe++; size = (await res.clone().blob()).size || 0; }
          else { size = -1; unmeasured++; }   // -1 = 读不出大小，下面单独提示
        } catch (e) { unmeasured++; }
        bytes += Math.max(0, size);
        big.push({ name, url: req.url, size: Math.max(0, size) });
      }
      lines.push(`${name.padEnd(18)} ${formatBytes(bytes).padStart(9)}  ${reqs.length} 条`);
      cacheSum += bytes;
    }
    // 和浏览器自报的 usageDetails.caches 对照：差出来的部分就是「已删除未回收」的空间
    try {
      const est = await navigator.storage.estimate();
      const reported = Number((est && est.usageDetails && est.usageDetails.caches) || 0);
      if (reported > 0) {
        const gap = reported - cacheSum;
        lines.push(`\n合计：本页可读出 ${formatBytes(cacheSum)} / 浏览器自报 caches ${formatBytes(reported)}` +
          (gap > 1024 * 1024
            ? ` → 差 ${formatBytes(gap)} 是「已删除未回收」的旧缓存页，删缓存或 Clear site data 才会真正还回去`
            : '（基本一致）'));
      }
      if (unmeasured > 0) lines.push(`有 ${unmeasured} 条读不出大小，合计值会偏低`);
    } catch (e) { }
    big.sort((a, b) => b.size - a.size);
    lines.push('\n单文件 Top 15：');
    big.slice(0, 15).forEach((it, i) => {
      lines.push(`${String(i + 1).padStart(2)}. ${formatBytes(it.size).padStart(9)}  [${it.name}]  ${it.url}`);
    });

    // 外壳缓存到底装了什么：卡片再多它也不会涨，看清楚就不会误清
    const shell = big.filter(it => /shell/i.test(it.name) && it.size > 0);
    if (shell.length) {
      const shellBytes = shell.reduce((s, it) => s + it.size, 0);
      const head = shell.slice(0, 12);
      const headBytes = head.reduce((s, it) => s + it.size, 0);
      lines.push(`\n外壳缓存逐文件（${shell.length} 条 / ${formatBytes(shellBytes)}，全部是本应用自身的 HTML/CSS/JS）：`);
      head.forEach((it, i) => {
        const rel = it.url.replace(/^https?:\/\/[^/]+\//, '');
        lines.push(`${String(i + 1).padStart(2)}. ${formatBytes(it.size).padStart(9)}  ${rel}`);
      });
      if (shell.length > head.length) {
        lines.push(`     …其余 ${shell.length - head.length} 条合计 ${formatBytes(shellBytes - headBytes)}`);
      }
    }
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
