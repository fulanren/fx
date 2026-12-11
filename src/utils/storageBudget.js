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

/** 额度说明文案：不再写死 10GB */
export function quotaHint(info, isPWA = false) {
  if (!info) return '当前浏览器不支持查询存储额度。';
  const mode = isPWA ? '独立 App 模式' : '普通网页模式';
  return `浏览器按设备分配额度：可用 ${formatBytes(info.quota)}，已用 ${formatBytes(info.usage)}，` +
    `剩余 ${formatBytes(info.free)}（${info.percent.toFixed(1)}% · ${mode}）。` +
    `桌面端额度通常随磁盘大小变化，手机/平板由系统封顶；额度无法由网页自行调高。`;
}
