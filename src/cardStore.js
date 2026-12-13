/**
 * 卡片数据存储层：IndexedDB 承载 + localStorage 同步门面
 *
 * 背景：kg_points / kg_tasks / kg_chapters 原来是整坨 JSON 存在 localStorage。
 * 每个 origin 的 localStorage 只有 5~10MB，纯文本卡片约 4KB/张，两千多张就会写满，
 * 而 write() 失败时只把保存状态点变红，看起来像"莫名其妙没保存"。IndexedDB 走的是
 * 浏览器几 GB 的配额，几万张卡片毫无压力。
 *
 * 难点：全站有几十处 `JSON.parse(localStorage.getItem('kg_points'))`，逐个改成
 * async 会大面积破坏同步渲染。所以这里做一层"门面"：把这三个键的
 * getItem / setItem / removeItem 重定向到内存数组（同步、无 await），内存再防抖写
 * IndexedDB。除了 store.js 的 read/write 走快路径，其它调用点一行都不用改。
 *
 * 数据流：
 *   启动 → hydrateCardStore()：cards 分区按 id 分条读 → 灌内存；旧格式则一次性迁移
 *   写   → setCardArray(内存) → 1.2s 防抖 → 与上次落库快照 diff 出「哪几张变了」
 *        → 只把这些 id 写回 IndexedDB（dirty 集合），删掉的按 tomb 集合删记录
 *   读   → getCardArray(内存)（同步）
 */
import { dbGet, dbPut, dbBulkPut, dbDelete, dbDeleteMany, dbAllByIndex, dbCountByIndex } from './db.js';

export const CARD_KEYS = ['kg_points', 'kg_tasks', 'kg_chapters'];
const CARD_KEY_SET = new Set(CARD_KEYS);
const CARDS_STORE = 'cards';    // v7：一张卡片一条记录（keyPath: id）
const META_STORE = 'kv';        // 只剩元数据 + 迁移标记
const META_ID = '__cards_meta__';
const SEP = '\u0001';           // kind 与卡片 id 之间的分隔符，防止两类卡片 id 撞车

const mem = new Map();        // key -> 数组（运行期唯一真源）
const jsonCache = new Map();  // key -> 序列化字符串（懒算，写时失效）
const timers = new Map();     // key -> 防抖定时器
const persisted = new Map();  // kind -> Map(cid -> 快照)，用来 diff 出「哪一张变了」
const dirty = new Map();      // kind -> Set(cid)  待写（dirty 集合）
const tomb = new Map();       // kind -> Set(cid)  待删
let counts = {};              // kind -> 条数（写进元数据，方便诊断）
let ready = false;            // IndexedDB 就绪后才启用门面
let hydrating = null;
let rev = 0;                  // 数据版本号：镜像快照靠它判断"卡片是否有变化"，避免序列化几十 MB

export function isCardKey(key) { return CARD_KEY_SET.has(key); }
export function cardStoreReady() { return ready; }
export function cardRevision() { return rev; }

/** 同步取数组；未就绪返回 null，让调用方回落到 localStorage */
export function getCardArray(key) {
  if (!ready) return null;
  let arr = mem.get(key);
  if (!Array.isArray(arr)) { arr = []; mem.set(key, arr); }
  return arr;
}

/** 同步写内存 + 防抖落库 */
export function setCardArray(key, arr) {
  mem.set(key, arr);
  jsonCache.delete(key);
  rev++;
  schedulePersist(key);
}

function schedulePersist(key, delay) {
  if (!ready) return;
  const old = timers.get(key);
  if (old) clearTimeout(old);
  timers.set(key, setTimeout(() => { timers.delete(key); persist(key); }, delay || 1200));
}

const recId = (kind, cid) => kind + SEP + cid;

function newId() {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { }
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * 一张卡片的指纹：标量字段浅拷贝 + 容器字段（options/attachments/tags…）的 JSON。
 * 正文是字符串，靠取值比较就够快；容器都很小，序列化一次不贵。
 * 这样既不用把几万张卡片整体 JSON.stringify（几百 ms），也能抓到
 * `list[i].attachments.push(...)` 这种改嵌套字段的写法。
 */
function snapCard(card) {
  const flat = {};
  const nested = {};
  for (const k in card) {
    if (!Object.prototype.hasOwnProperty.call(card, k)) continue;
    const v = card[k];
    if (v !== null && typeof v === 'object') {
      try { nested[k] = JSON.stringify(v); } catch (e) { nested[k] = '\u0000'; }
    } else {
      flat[k] = v;
    }
  }
  return { flat, nested };
}

function sameSnap(a, b) {
  for (const k in a.flat) if (!(k in b.flat) || !Object.is(a.flat[k], b.flat[k])) return false;
  for (const k in b.flat) if (!(k in a.flat)) return false;
  for (const k in a.nested) if (a.nested[k] !== b.nested[k]) return false;
  for (const k in b.nested) if (!(k in a.nested)) return false;
  return true;
}

/** 比对内存数组与上次落库快照：变化的进 dirty，消失的进 tomb */
function collectDirty(kind) {
  const arr = mem.get(kind) || [];
  const prev = persisted.get(kind) || new Map();
  let d = dirty.get(kind); if (!d) { d = new Set(); dirty.set(kind, d); }
  let t = tomb.get(kind); if (!t) { t = new Set(); tomb.set(kind, t); }
  const seen = new Set();
  const next = new Map();
  for (const card of arr) {
    if (!card || typeof card !== 'object') continue;
    // 没有 id 就没法按 id 增量写，补一个（这类记录本来就不该存在）
    if (card.id == null || card.id === '') card.id = newId();
    const cid = String(card.id);
    seen.add(cid);
    const s = snapCard(card);
    next.set(cid, s);
    const old = prev.get(cid);
    if (!old || !sameSnap(old, s)) { d.add(cid); t.delete(cid); }
  }
  prev.forEach((_, cid) => { if (!seen.has(cid)) { t.add(cid); d.delete(cid); } });
  persisted.set(kind, next);
  counts[kind] = arr.length;
  return { d, t };
}

async function persist(kind) {
  if (!ready) return { wrote: 0, removed: 0 };
  const revAtStart = rev;
  const { d, t } = collectDirty(kind);
  if (!d.size && !t.size) return { wrote: 0, removed: 0 };

  const byId = new Map();
  (mem.get(kind) || []).forEach(c => { if (c && c.id != null) byId.set(String(c.id), c); });
  const rows = [];
  for (const cid of d) {
    const data = byId.get(cid);
    if (data) rows.push({ id: recId(kind, cid), kind, cid, data });
  }
  const tombList = [...t];
  const dels = tombList.map(cid => recId(kind, cid));

  try {
    if (rows.length) await dbBulkPut(CARDS_STORE, rows);
    if (dels.length) await dbDeleteMany(CARDS_STORE, dels);
  } catch (e) {
    // dirty / tomb 都留着，下次 flush 会带上这批一起重试；数据还在内存里，不会丢
    console.error('[cardStore] 写 IndexedDB 失败', kind, e);
    try {
      const tt = await import('./ui/toast.js');
      tt.toastError('卡片保存失败：' + ((e && e.message) || e) + '（数据还在内存里，请先导出备份）', { duration: 8000 });
    } catch (_) { }
    return { wrote: 0, removed: 0, error: e };
  }

  // 只清「这次确实写进去的那批」：写库是异步的，期间如果同一张又被改动，
  // 下面的重新 diff 会把它补回 dirty，不会漏掉
  rows.forEach(r => d.delete(r.cid));
  tombList.forEach(cid => t.delete(cid));
  // 写库期间又发生过写入（rev 变了）才需要重新 diff；否则省掉这趟 3 万条比对
  if (rev !== revAtStart) {
    const again = collectDirty(kind);
    if (again.d.size || again.t.size) schedulePersist(kind, 300);
  }
  await saveMeta(kind);
  return { wrote: rows.length, removed: dels.length };
}

async function saveMeta(kind) {
  try {
    if (kind) counts[kind] = (mem.get(kind) || []).length;
    await dbPut(META_STORE, { id: META_ID, v: 2, counts: { ...counts }, savedAt: Date.now() });
  } catch (e) { }
}

/** 立即把所有待写数据落库（切页/关页/压缩回收前用） */
export async function flushCardStore() {
  if (!ready) return;
  for (const [key, t] of timers) { clearTimeout(t); timers.delete(key); }
  for (const key of CARD_KEYS) {
    try { await persist(key); } catch (e) { }
  }
}

/**
 * 启动时调用一次（main.js 的 boot 第一步）。
 * - cards 分区 + 元数据标记已是新格式 → 直接按 kind 读出来灌内存；
 * - 还是 v6 的「整数组存在 kv」→ 拆成按 id 分条存，校验条数后删旧记录；
 * - 更早的 localStorage 存量 → 同样搬进 cards，校验后再删 localStorage 旧键；
 * - 任何一步失败 → 整体回退 localStorage（ready 保持 false），不会丢数据。
 */
export async function hydrateCardStore() {
  if (ready) return { restored: 0, migrated: 0 };
  if (hydrating) return hydrating;
  hydrating = (async () => {
    const moved = [];        // 已经删掉 localStorage 键的（失败时要写回）
    const legacyUsed = [];   // 已经搬走的 v6 整数组记录（失败时保留原记录，不删）
    try {
      const meta = await dbGet(META_STORE, META_ID);
      if (meta && Number(meta.v) >= 2) {
        let restored = 0;
        for (const key of CARD_KEYS) {
          const rows = await dbAllByIndex(CARDS_STORE, 'kind', key);
          const list = [];
          const snaps = new Map();
          rows.forEach(r => {
            const c = r && r.data;
            if (!c || typeof c !== 'object') return;
            list.push(c);
            if (c.id != null) snaps.set(String(c.id), snapCard(c));
          });
          mem.set(key, list);
          persisted.set(key, snaps);
          counts[key] = list.length;
          restored += list.length;
        }
        // 兜底提示：新格式里一张都没有、localStorage 却还有旧副本，多半是迁移没写完；
        // 不自动恢复（避免把用户故意删掉的卡片又变回来），只在控制台留一条线索。
        // 注意必须在 ready = true 之前判断，否则读到的已是门面里的内存值
        if (restored === 0) {
          try {
            const stale = CARD_KEYS.filter(k => {
              const v = localStorage.getItem(k);
              return v && v !== '[]';
            });
            if (stale.length) console.warn('[cardStore] cards 分区为空，但 localStorage 仍有旧副本：', stale.join(', '));
          } catch (e) { }
        }
        ready = true;
        return { restored, migrated: 0, cleaned: 0 };
      }

      let restored = 0, migrated = 0, cleaned = 0;
      for (const key of CARD_KEYS) {
        let arr = [];
        const legacy = await dbGet(META_STORE, key);   // v6 的「整数组一条记录」
        if (legacy && Array.isArray(legacy.list)) {
          arr = legacy.list;
          legacyUsed.push(key);
        } else {
          try { arr = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { arr = []; }
          if (!Array.isArray(arr)) arr = [];
        }
        arr.forEach(c => { if (c && (c.id == null || c.id === '')) c.id = newId(); });
        mem.set(key, arr);
        counts[key] = arr.length;

        if (arr.length) {
          const rows = arr.map(c => ({ id: recId(key, String(c.id)), kind: key, cid: String(c.id), data: c }));
          await dbBulkPut(CARDS_STORE, rows);
          const back = await dbCountByIndex(CARDS_STORE, 'kind', key);
          if (back !== arr.length) throw new Error('迁移校验失败：' + key);
          migrated += arr.length;
          restored += arr.length;
        }
        // 确认已按 id 落库，才删 localStorage 里的旧副本
        try {
          if (localStorage.getItem(key) !== null) { localStorage.removeItem(key); moved.push(key); cleaned++; }
        } catch (e) { }
      }

      const snaps = new Map();
      try {
        for (const key of CARD_KEYS) {
          const m = new Map();
          (mem.get(key) || []).forEach(c => { if (c && c.id != null) m.set(String(c.id), snapCard(c)); });
          snaps.set(key, m);
          persisted.set(key, m);
        }
        await dbPut(META_STORE, { id: META_ID, v: 2, counts: { ...counts }, savedAt: Date.now() });
      } catch (e) { }
      // 迁移整体成功后才删旧的整数组记录（中途失败时它们还是唯一的兜底）
      for (const key of legacyUsed) {
        try { await dbDelete(META_STORE, key); } catch (e) { }
      }
      ready = true;
      return { restored, migrated, cleaned };
    } catch (e) {
      console.error('[cardStore] 初始化失败，退回 localStorage', e);
      ready = false;
      // 把已经搬走但没能整体就绪的键写回 localStorage，避免"看不到数据"
      for (const key of moved) {
        try {
          if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(mem.get(key) || []));
        } catch (_) { }
      }
      mem.clear(); jsonCache.clear(); persisted.clear(); dirty.clear(); tomb.clear();
      return { restored: 0, migrated: 0, error: e };
    } finally {
      hydrating = null;
    }
  })();
  return hydrating;
}

/** 安装 localStorage 门面（幂等，import 即生效） */
export function installCardStorageShim() {
  if (typeof Storage === 'undefined' || typeof localStorage === 'undefined') return;
  const proto = Storage.prototype;
  if (proto.__kgCardShimInstalled) return;
  proto.__kgCardShimInstalled = true;

  const rawGet = proto.getItem;
  const rawSet = proto.setItem;
  const rawRemove = proto.removeItem;
  const rawKey = proto.key;
  const lenDesc = Object.getOwnPropertyDescriptor(proto, 'length');
  const nativeLen = (self) => (lenDesc && lenDesc.get ? lenDesc.get.call(self) : 0);
  // 物理上不在 localStorage、但门面要"假装存在"的键（顺序稳定，追加在末尾）
  const virtualKeys = (self) => CARD_KEYS.filter(k => rawGet.call(self, k) === null);

  proto.getItem = function (key) {
    if (ready && this === localStorage && CARD_KEY_SET.has(key)) {
      let s = jsonCache.get(key);
      if (s === undefined) {
        try { s = JSON.stringify(mem.get(key) || []); } catch (e) { s = '[]'; }
        jsonCache.set(key, s);
      }
      return s;
    }
    return rawGet.call(this, key);
  };

  proto.setItem = function (key, value) {
    if (ready && this === localStorage && CARD_KEY_SET.has(key)) {
      try {
        const arr = JSON.parse(value);
        if (Array.isArray(arr)) {
          mem.set(key, arr);
          jsonCache.set(key, String(value));
          rev++;
          schedulePersist(key);
        }
      } catch (e) {
        console.warn('[cardStore] setItem 收到非法 JSON，已忽略', key);
      }
      return;
    }
    return rawSet.call(this, key, value);
  };

  proto.removeItem = function (key) {
    if (ready && this === localStorage && CARD_KEY_SET.has(key)) {
      mem.set(key, []);
      jsonCache.set(key, '[]');
      rev++;
      schedulePersist(key);
      return;
    }
    return rawRemove.call(this, key);
  };

  // 大量代码靠 `for (i<localStorage.length) localStorage.key(i)` 遍历所有 kg_ 键
  // （导出、备份、清空、草稿回收）。卡片键物理上已不在 localStorage，
  // 这里把它们补进 length/key 的枚举结果，否则导出会得到一份"没有卡片"的备份。
  proto.key = function (i) {
    if (ready && this === localStorage) {
      const n = nativeLen(this);
      if (i < n) return rawKey.call(this, i);
      const vk = virtualKeys(this);
      const j = i - n;
      return j >= 0 && j < vk.length ? vk[j] : null;
    }
    return rawKey.call(this, i);
  };

  if (lenDesc && lenDesc.get) {
    Object.defineProperty(proto, 'length', {
      configurable: true,
      enumerable: lenDesc.enumerable,
      get() {
        if (ready && this === localStorage) return nativeLen(this) + virtualKeys(this).length;
        return nativeLen(this);
      }
    });
  }
}

// 门面必须在任何模块读 localStorage 之前装好：store.js / main.js 顶部 import 本模块即可
installCardStorageShim();

// 关页/切后台时把内存里没落库的数据补写一次（setTimeout 防抖可能来不及）
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { flushCardStore(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushCardStore();
  });
}
