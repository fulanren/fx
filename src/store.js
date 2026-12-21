import { uuid } from './utils/id.js';
import { now, addDays, todayStart, isDue } from './utils/date.js';
import { dbAll, dbDelete } from './db.js';
// 卡片/文件夹/章节正文改由 IndexedDB 承载（localStorage 只有 5~10MB，几千张卡片就写满）
import { CARD_KEYS, isCardKey, getCardArray, setCardArray, cardStoreReady, cardRevision, flushCardStore } from './cardStore.js';

// 回收站自动清理入口，由 main.js 在 boot 阶段调用
export function autoCleanRecycleBin() {
  const bin = read(K.recycle);
  const now = Date.now();
  const keep = bin.filter(item => {
    const expire = new Date(item.expireAt).getTime();
    return expire > now; // 保留没过期的
  });

  if (keep.length !== bin.length) {
    // 过期被清掉的 PDF 条目，本体也要跟着删（否则文件永远留在本机）
    const expiredPdfIds = Array.from(new Set(bin
      .filter(item => !keep.includes(item) && item.type === 'pdf' && item.payload && item.payload.pdfId)
      .map(item => item.payload.pdfId)));

    write(K.recycle, keep);
    expiredPdfIds.forEach(pid => purgePdfBlobIfOrphan(pid));
    // 同步清理无引用的孤立图片
    cleanOrphanImages();
  }
}

const K = {
  tasks: 'kg_tasks',
  chapters: 'kg_chapters',
  points: 'kg_points',
  recycle: 'kg_recycle_bin',
  streak: 'kg_streak',
  lastReview: 'kg_last_review_at',
  patterns: 'kg_patterns',
  folderPdfs: 'kg_folder_pdfs',
};

function read(key) {
  if (cardStoreReady() && isCardKey(key)) {
    const arr = getCardArray(key);
    if (arr) return arr;
  }
  try { return JSON.parse(localStorage.getItem(key) || '[]'); }
  catch { return []; }
}
function write(key, val) {
  // 卡片类键：内存 + IndexedDB（不受 localStorage 5MB 限制，失败会弹提示）
  if (cardStoreReady() && isCardKey(key)) {
    setCardArray(key, val);
    setSaveStatus('saved');
    scheduleLocalMirror();
    return true;
  }
  try {
    localStorage.setItem(key, JSON.stringify(val));
    setSaveStatus('saved');
    scheduleLocalMirror();
    return true;
  } catch (e) {
    setSaveStatus('failed');
    console.error('写盘失败', e);
    return false;
  }
}

// ===== 本地文件夹镜像：把 kg_* 快照写成真实 JSON 文件（不阻塞主流程） =====
const CARD_MIRROR_FILE = '卡片数据.json';
let _lfMirror = null;
let mirrorTimer = null;
let lastMirrorSig = '';
let lastMirrorPermOk = null;

function warnMirrorPaused(perm) {
  try {
    import('./ui/toast.js').then(t => {
      if (perm === 'prompt') {
        // 刷新后浏览器要求重新确认一次：不用跑设置页，点一下就能恢复
        t.toastError('本地文件夹待授权（刷新后浏览器要求确认一次），卡片镜像暂停中', {
          duration: 8000,
          action: {
            label: '立即恢复',
            onClick: async () => {
              try {
                const lf = _lfMirror || await import('./utils/localFolder.js');
                const ok = await lf.ensureLocalFolderPermission();
                if (ok) {
                  lastMirrorPermOk = true;
                  lastMirrorSig = '';
                  localMirrorTick();
                  t.toastSuccess('已恢复授权，卡片快照继续同步');
                } else {
                  t.toastError('仍未获得授权，可到「设置 → 存储用量与瘦身」重新绑定文件夹');
                }
              } catch (e) { }
            }
          }
        });
        return;
      }
      t.toastError('本地文件夹权限被拒绝，卡片镜像已暂停。请到「设置 → 存储用量与瘦身」重新授权。', {
        duration: 8000,
        action: { label: '去设置', onClick: () => { location.hash = '#/settings'; } }
      });
    }).catch(() => { });
  } catch (e) { }
}

async function localMirrorTick() {
  try {
    if (!_lfMirror) _lfMirror = await import('./utils/localFolder.js');
    if (!(_lfMirror.isLocalFolderBound && _lfMirror.isLocalFolderBound())) return;
    const perm = await _lfMirror.checkLocalFolderPermission();
    if (perm !== 'granted') {
      if (lastMirrorPermOk !== false) { lastMirrorPermOk = false; warnMirrorPaused(perm); }
      return;
    }
    lastMirrorPermOk = true;
    const snap = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith('kg_')) continue;
      if (CARD_KEYS.includes(k)) continue;   // 卡片走版本号，不参与上面的序列化
      snap[k] = localStorage.getItem(k);
    }
    // 签名用「卡片版本号 + 其它键的 JSON」：几万张卡片时不必把几十 MB 全序列化一遍
    const sig = cardRevision() + '|' + JSON.stringify(snap);
    if (sig === lastMirrorSig) return;
    // 卡片三键已搬到 IndexedDB，localStorage 里可能已删掉；从门面同步取，
    // 保证「卡片数据.json」这份兜底快照仍然是全量
    CARD_KEYS.forEach(k => {
      try {
        const v = localStorage.getItem(k);
        if (typeof v === 'string') snap[k] = v;
      } catch (e) { }
    });
    const ok = await _lfMirror.writeLocalJson(CARD_MIRROR_FILE, {
      version: 1, savedAt: Date.now(), data: snap
    });
    if (ok) lastMirrorSig = sig;
  } catch (e) { /* 镜像失败不影响主流程 */ }
}

function scheduleLocalMirror() {
  if (mirrorTimer) clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => { mirrorTimer = null; localMirrorTick(); }, 1500);
}

/** 权限刚恢复时立即补写一次快照（设置页「重新授权」、提示条「立即恢复」用） */
export function flushLocalMirrorNow() {
  lastMirrorPermOk = null;
  lastMirrorSig = '';
  scheduleLocalMirror();
}

// 兜底：覆盖不经过 write() 的直接 localStorage.setItem
setInterval(() => { localMirrorTick(); }, 30000);

// 刷新后浏览器会把文件系统权限退回 'prompt'：
// 用户第一次点击/按键时自动申请恢复（手势内申请才有效），成功后立即续写快照
if (typeof window !== 'undefined') {
  import('./utils/localFolder.js').then(lf => {
    if (!lf.isLocalFolderBound()) return;
    lf.installAutoPermissionRestore(() => {
      lastMirrorPermOk = null;   // 重新判定，避免重复弹暂停提醒
      lastMirrorSig = '';        // 强制重写一次
      localMirrorTick();
      import('./ui/toast.js').then(t => t.toastSuccess('本地文件夹授权已恢复，卡片快照继续同步')).catch(() => { });
    });
  }).catch(() => { });
}

/** 从本地文件夹的 JSON 快照恢复卡片（设置页按钮用） */
export async function restoreCardsFromLocalFolder() {  if (!_lfMirror) _lfMirror = await import('./utils/localFolder.js');
  const snap = await _lfMirror.readLocalJson(CARD_MIRROR_FILE);
  if (!snap || !snap.data || typeof snap.data !== 'object') {
    return { ok: false, msg: '本地文件夹里没有找到「卡片数据.json」，或没有读取权限。' };
  }
  let count = 0;
  Object.keys(snap.data).forEach(k => {
    if (k.startsWith('kg_') && typeof snap.data[k] === 'string') {
      localStorage.setItem(k, snap.data[k]);
      count++;
    }
  });
  if (count) scheduleLocalMirror();
  return { ok: true, count, savedAt: snap.savedAt };
}

// ============ 保存状态 ============
let status = 'saved';
const statusListeners = [];
export function setSaveStatus(s) {
  status = s;
  statusListeners.forEach(fn => fn(s));
}
export function getSaveStatus() { return status; }
export function onSaveStatus(fn) { statusListeners.push(fn); }

// 写盘防抖（保留给未来高频操作）
const pending = new Map();
let flushTimer = null;
function scheduleWrite(key, val) {
  pending.set(key, val);
  setSaveStatus('saving');
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flushNow(); }, 200);
}
export function flushNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  for (const [k, v] of pending) { write(k, v); notify(k, v); }
  pending.clear();
}
export function flushAll() { flushNow(); flushCardStore().catch(() => { }); }

const listeners = [];
function notify(key, val) { listeners.forEach(fn => fn(key, val)); }
export function subscribe(fn) {
  listeners.push(fn); return () => {
    const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1);
  };
}

// ============ PDF 本体清理 ============
// 只有「没有任何挂载、回收站里也没有条目引用」时才真删，避免误删还在用的文件。
// 页笔迹（images: pdf_<pdfId>_page_<n>）及其上的文字/胶带/纸张键一并清掉。
const PDF_SIDE_KEYS = [
  'kg_pdf_bookmarks_', 'kg_outline_bookmarks_', 'kg_pdf_outline_', 'kg_outline_',
  'kg_pdf_progress_', 'kg_pdf_links_', 'kg_pdf_zoom_', 'kg_pdf_search_history_',
  'kg_pdf_scroll_', 'kg_pdf_level_'
];

export function purgePdfBlobIfOrphan(pdfId) {
  if (!pdfId) return false;
  const mounted = read(K.folderPdfs).some(x => x.pdfId === pdfId && !x.deletedAt);
  const inBin = read(K.recycle).some(x => x.type === 'pdf' && x.payload && x.payload.pdfId === pdfId);
  if (mounted || inBin) return false;

  (async () => {
    try {
      const pagePrefix = `pdf_${pdfId}_page_`;
      const imgs = await dbAll('images');
      for (const rec of imgs) {
        const rid = String((rec && rec.id) || '');
        if (!rid.startsWith(pagePrefix)) continue;
        try {
          localStorage.removeItem('kg_text_' + rid);
          localStorage.removeItem('kg_tape_' + rid);
          localStorage.removeItem('kg_paper_' + rid);
        } catch (e) { }
        await dbDelete('images', rid);
      }

      PDF_SIDE_KEYS.forEach(k => { try { localStorage.removeItem(k + pdfId); } catch (e) { } });
      await dbDelete('pdfs', pdfId);

      // 卡片里指向这份 PDF 的引用与占位图一并摘掉，避免留下「已丢失」条目
      const pts = read(K.points);
      let changed = false;
      pts.forEach(p => {
        if (Array.isArray(p.linkedPdfs) && p.linkedPdfs.some(x => x && x.pdfId === pdfId)) {
          p.linkedPdfs = p.linkedPdfs.filter(x => !(x && x.pdfId === pdfId));
          changed = true;
        }
        if (Array.isArray(p.pdfFiles) && p.pdfFiles.some(x => x && x.id === pdfId)) {
          p.pdfFiles = p.pdfFiles.filter(x => !(x && x.id === pdfId));
          changed = true;
        }
        if (Array.isArray(p.imageIds) && p.imageIds.some(id => String(id).startsWith(pagePrefix))) {
          p.imageIds = p.imageIds.filter(id => !String(id).startsWith(pagePrefix));
          changed = true;
        }
      });
      if (changed) write(K.points, pts);

      cleanOrphanImages();
      try { window.dispatchEvent(new CustomEvent('kg-pdf-purged', { detail: { pdfId } })); } catch (e) { }
    } catch (e) {
      console.warn('清理 PDF 本体失败', e);
    }
  })();
  return true;
}

// ============ 回收站 ============
// 递归收集任务及其所有子文件夹 id（兼容 parentId 嵌套，带防环保护）
function collectTaskFamily(taskId) {
  const tasks = read(K.tasks);
  const ids = new Set();
  if (!taskId) return ids;
  const queue = [taskId];
  let guard = 0;
  while (queue.length && guard++ < 500) {
    const id = queue.shift();
    if (ids.has(id)) continue;
    ids.add(id);
    tasks.forEach(t => {
      if (t.parentId === id && !ids.has(t.id)) queue.push(t.id);
    });
  }
  return ids;
}

export function pushRecycle(type, obj) {
  const bin = read(K.recycle);
  bin.push({
    id: uuid(),
    type,
    payload: JSON.parse(JSON.stringify(obj)),
    deletedAt: now(),
    expireAt: new Date(Date.now() + 30 * 86400000).toISOString(),
  });
  write(K.recycle, bin);
}
// 迁移：把回收站里「逐题平铺、但同属一个分类」的刷题中心题目条目合并成一个文件夹条目，
// 这样整体预览/回收站里显示成「整个文件夹」而不是几十道题逐条铺开。带 question 快照，可整体恢复。
export function compactQuizRecycleFolders() {
  const bin = read(K.recycle);
  const byFolder = new Map();
  bin.forEach(it => {
    const p = it && it.payload;
    if (!it || it.type !== 'quiz' || !p || p.kind !== 'question' || !p.folderName) return;
    if (!byFolder.has(p.folderName)) byFolder.set(p.folderName, []);
    byFolder.get(p.folderName).push(it);
  });
  const collapsed = new Set();
  const need = [];
  byFolder.forEach(items => {
    if (items.length < 2) return; // 单题不强行合并
    const first = items[0].payload;
    const questions = items.map(it => {
      const p = it.payload;
      return {
        id: p.questionId || (p.question && p.question.id),
        folderId: p.question && p.question.folderId,
        folderName: p.folderName,
        question: p.question,
        favorite: p.favorite, favoriteAt: p.favoriteAt, mastery: p.mastery, records: p.records,
      };
    }).filter(sv => sv.id && sv.question);
    if (!questions.length) return;
    items.forEach(it => collapsed.add(it.id));
    need.push({
      id: uuid(), type: 'quiz',
      payload: {
        kind: 'folder', name: first.folderName, deletedWithQuestions: true,
        folders: [], questions, folderName: first.folderName,
      },
      deletedAt: items[items.length - 1].deletedAt,
      expireAt: items[items.length - 1].expireAt,
    });
  });
  if (!collapsed.size) return 0;
  const next = bin.filter(it => !collapsed.has(it.id)).concat(need);
  write(K.recycle, next);
  return need.length;
}
export function getRecycleBin() {
  const bin = read(K.recycle);
  const pointsData = read(K.points);
  const tasksData = read(K.tasks);
  const taskById = new Map(tasksData.map(t => [t.id, t]));
  // 用 Map 代替每个回收站条目都 pointsData.find(...)：回收站条目 × 全部卡片 = O(N×M)，
  // 条目多时（尤其带很多图片/合成图）进回收站会明显卡顿
  const pointById = new Map(pointsData.map(pt => [pt.id, pt]));

  return bin.map(item => {
    // 只处理图片 / 合成图类型
    if (!['image', 'composite'].includes(item.type)) return item;
    const p = item.payload;
    if (!p || !p.pointId) return item;

    // 找到图片所属的卡片
    const point = pointById.get(p.pointId);
    if (!point) return item;

    // 补全卡片名
    p.pointName = (point.name || point.content || '未命名卡片').replace(/<[^>]+>/g, '').slice(0, 30);

    // 文件夹名直接按卡片 taskId 反查（章节层已废弃）
    let folderName = '根目录/未分类';
    const folder = point.taskId ? taskById.get(point.taskId) : null;
    if (folder) folderName = (folder.name || '未命名文件夹').replace(/<[^>]+>/g, '').slice(0, 20);
    p.folderName = folderName;

    return item;
  });
}
export function restoreRecycle(id) {
  const bin = getRecycleBin();
  const index = bin.findIndex(x => x.id === id);
  if (index === -1) return false;

  const item = bin[index];
  const data = item.payload;

  if (!data) return false;

  // 1. 恢复任务（连同子文件夹一起恢复）
  if (item.type === 'task') {
    const familyIds = collectTaskFamily(data.id);
    const tasks = read(K.tasks);
    const filtered = tasks.filter(t => t.id !== data.id);
    data.deletedAt = null;
    filtered.forEach(t => { if (familyIds.has(t.id)) t.deletedAt = null; });
    filtered.push(data);
    write(K.tasks, filtered);

    const chapters = read(K.chapters);
    chapters.forEach(c => { if (c.taskId && familyIds.has(c.taskId)) c.deletedAt = null; });
    write(K.chapters, chapters);

    const chIds = new Set(chapters.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
    const points = read(K.points);
    points.forEach(p => {
      if (familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)) p.deletedAt = null;
    });
    write(K.points, points);

    // 文件夹回来时，里面跟着软删的 PDF 挂载也要复活
    const fpdfsRestore = read(K.folderPdfs);
    let fpdfsRestoreChanged = false;
    fpdfsRestore.forEach(x => {
      if (x.deletedAt && familyIds.has(x.folderId)) { x.deletedAt = null; fpdfsRestoreChanged = true; }
    });
    if (fpdfsRestoreChanged) write(K.folderPdfs, fpdfsRestore);
  }
  // 2. 恢复章节
  else if (item.type === 'chapter') {
    const tasks = read(K.tasks);
    const chapters = read(K.chapters);

    // 兜底：如果它原本的任务被彻底删了，建一个未分类
    if (!tasks.some(t => t.id === data.taskId)) {
      const fallbackId = uuid();
      tasks.push({ id: fallbackId, name: '未分类恢复的任务', createdAt: now() });
      write(K.tasks, tasks);
      data.taskId = fallbackId;
    }

    const filtered = chapters.filter(c => c.id !== data.id);
    data.deletedAt = null;
    filtered.push(data);
    write(K.chapters, filtered);

    // 把属于这个章节的所有知识点也复活（兼容两层直挂 taskId）
    const points = read(K.points);
    points.forEach(p => {
      if (p.chapterId === data.id || p.taskId === data.id) p.deletedAt = null;
    });
    write(K.points, points);
  }
  // 3. 恢复知识点
  else if (item.type === 'point') {
    const tasks = read(K.tasks);
    const chapters = read(K.chapters);
    const points = read(K.points);

    if (data.taskId) {
      // 两层：父任务在就直接复活；父任务没了则归入"未分类恢复的任务"
      if (!tasks.some(t => t.id === data.taskId)) {
        let fallbackTask = tasks.find(t => t.name === '未分类恢复的任务');
        if (!fallbackTask) {
          fallbackTask = { id: uuid(), name: '未分类恢复的任务', createdAt: now() };
          tasks.push(fallbackTask);
          write(K.tasks, tasks);
        }
        data.taskId = fallbackTask.id;
      }
    } else if (data.chapterId) {
      // 旧数据：检查父章节在不在，不在则重建兜底章节
      if (!chapters.some(c => c.id === data.chapterId)) {
        let fallbackTask = tasks.find(t => t.name === '未分类恢复的任务');
        if (!fallbackTask) {
          fallbackTask = { id: uuid(), name: '未分类恢复的任务', createdAt: now() };
          tasks.push(fallbackTask);
          write(K.tasks, tasks);
        }
        const fallbackChapterId = uuid();
        chapters.push({ id: fallbackChapterId, taskId: fallbackTask.id, name: '未分类恢复的章节', createdAt: now() });
        write(K.chapters, chapters);
        data.chapterId = fallbackChapterId;
      }
    }

    const filtered = points.filter(p => p.id !== data.id);
    data.deletedAt = null;

    // 同名防冲突：恢复时若已有同名卡片，自动补 (1)(2)...
    let baseName = data.content || '未命名卡片';
    let finalName = baseName;
    let counter = 1;
    const stripHtml = (s) => (s || '').replace(/<[^>]+>/g, '').trim();
    const hasDup = (name) => filtered.some(p => !p.deletedAt && stripHtml(p.content) === name);
    while (hasDup(stripHtml(finalName))) {
      finalName = `${baseName} (${counter})`;
      counter++;
    }
    data.content = finalName;

    filtered.push(data);
    write(K.points, filtered);
  }
  // 4. 恢复图片引用（将图片重新挂回原卡片）
  else if (item.type === 'image') {
    const pts = read(K.points);
    const pi = pts.findIndex(p => p.id === data.pointId && !p.deletedAt);
    if (pi >= 0) {
      if (!pts[pi].imageIds) pts[pi].imageIds = [];
      if (!pts[pi].imageIds.includes(data.imageId)) {
        pts[pi].imageIds.push(data.imageId);
      }
      pts[pi].updatedAt = now();
      write(K.points, pts);
    }
  }
  // 5. 恢复附件（把附件对象重新挂回原实体）
  else if (item.type === 'attachment') {
    const keyMap = { task: K.tasks, chapter: K.chapters, point: K.points };
    const key = keyMap[data.entity];
    if (key) {
      const list = read(key);
      const ei = list.findIndex(x => x.id === data.entityId);
      if (ei >= 0) {
        if (!list[ei].attachments) list[ei].attachments = [];
        if (!list[ei].attachments.some(a => a.id === data.attachment.id)) {
          list[ei].attachments.push(data.attachment);
        }
        list[ei].updatedAt = now();
        write(key, list);
      }
    }
  }

  // 6. 恢复 PDF 挂载（文件本体还在本机，30 天内都能还原）
  else if (item.type === 'pdf') {
    const tasks = read(K.tasks);
    let folderId = data.folderId;
    if (!tasks.some(t => t.id === folderId && !t.deletedAt)) {
      let fb = tasks.find(t => t.name === '未分类恢复的任务' && !t.deletedAt);
      if (!fb) {
        fb = { id: uuid(), name: '未分类恢复的任务', createdAt: now(), order: tasks.length };
        tasks.push(fb);
        write(K.tasks, tasks);
      }
      folderId = fb.id;
    }

    const rec = { ...data, folderId };
    delete rec.deletedAt;
    delete rec.folderName;
    delete rec.pdfName;

    const list = read(K.folderPdfs);
    if (!list.some(x => x.id === rec.id && !x.deletedAt)) {
      list.push(rec);
      write(K.folderPdfs, list);
    }
  }

  // 7. 恢复刷题中心条目（收藏 / 题目 / 分类）
  else if (item.type === 'quiz') {
    const kind = data.kind;
    if (kind === 'fav') {
      const ids = read('kg_quiz_favorites', []);
      if (data.questionId && !ids.includes(data.questionId)) {
        ids.push(data.questionId);
        write('kg_quiz_favorites', ids);
      }
      if (data.questionId && data.favoriteAt) {
        const fm = read('kg_quiz_favorite_at', {});
        if (!fm[data.questionId]) { fm[data.questionId] = data.favoriteAt; write('kg_quiz_favorite_at', fm); }
      }
    } else if (kind === 'question') {
      if (data.question && data.question.id) {
        const qs = read('kg_quiz_questions', []);
        if (!qs.some(q => q.id === data.question.id)) {
          qs.push(data.question);
          write('kg_quiz_questions', qs);
        }
        if (data.favorite) {
          const ids = read('kg_quiz_favorites', []);
          if (!ids.includes(data.question.id)) {
            ids.push(data.question.id);
            write('kg_quiz_favorites', ids);
          }
          if (data.favoriteAt) {
            const fm = read('kg_quiz_favorite_at', {});
            if (!fm[data.question.id]) { fm[data.question.id] = data.favoriteAt; write('kg_quiz_favorite_at', fm); }
          }
        }
        if (data.mastery) {
          const m = read('kg_quiz_mastery', {});
          if (!m[data.question.id]) { m[data.question.id] = data.mastery; write('kg_quiz_mastery', m); }
        }
        if (Array.isArray(data.records) && data.records.length) {
          const recs = read('kg_quiz_records', []);
          const has = new Set(recs.map(r => r.id));
          let dirty = false;
          data.records.forEach(r => { if (r && r.id && !has.has(r.id)) { recs.push(r); dirty = true; } });
          if (dirty) {
            recs.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
            write('kg_quiz_records', recs);
          }
        }
      }
    } else if (kind === 'folder') {
      const folders = read('kg_quiz_folders', []);
      const existing = new Set(folders.map(f => f.id));
      const addFolders = (data.folders || []).filter(f => f && f.id && !existing.has(f.id));
      if (addFolders.length) {
        addFolders.forEach(f => existing.add(f.id));
        addFolders.forEach(f => { if (f.parentId && !existing.has(f.parentId)) f.parentId = null; });
        write('kg_quiz_folders', folders.concat(addFolders));
      }
      if (Array.isArray(data.questions) && data.questions.length) {
        const qs = read('kg_quiz_questions', []);
        let dirty = false;
        data.questions.forEach(sv => {
          if (!sv || !sv.id) return;
          let q = qs.find(x => x.id === sv.id);
          // 题目随文件夹一起被删除：恢复时把题目本体、收藏、掌握度、作答记录一起还原
          if (!q && data.deletedWithQuestions && sv.question && sv.question.id) {
            q = JSON.parse(JSON.stringify(sv.question));
            qs.push(q);
            dirty = true;
            if (sv.favorite) {
              const ids = read('kg_quiz_favorites', []);
              if (!ids.includes(sv.id)) { ids.push(sv.id); write('kg_quiz_favorites', ids); }
              if (sv.favoriteAt) {
                const fm = read('kg_quiz_favorite_at', {});
                if (!fm[sv.id]) { fm[sv.id] = sv.favoriteAt; write('kg_quiz_favorite_at', fm); }
              }
            }
            if (sv.mastery) {
              const m = read('kg_quiz_mastery', {});
              if (!m[sv.id]) { m[sv.id] = sv.mastery; write('kg_quiz_mastery', m); }
            }
            if (Array.isArray(sv.records) && sv.records.length) {
              const recs = read('kg_quiz_records', []);
              const has = new Set(recs.map(r => r.id));
              let rd = false;
              sv.records.forEach(r => { if (r && r.id && !has.has(r.id)) { recs.push(r); rd = true; } });
              if (rd) {
                recs.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
                write('kg_quiz_records', recs);
              }
            }
          }
          if (q && !q.folderId) {
            q.folderId = sv.folderId;
            if (sv.folderName) q.folderName = sv.folderName;
            dirty = true;
          }
        });
        if (dirty) write('kg_quiz_questions', qs);
      }
    }
  }

  // 从回收站移除
  bin.splice(index, 1);
  write(K.recycle, bin);

  return true;
}
export function purgeRecycle(id) {
  const bin = read(K.recycle);
  const item = bin.find(x => x.id === id);
  write(K.recycle, bin.filter(x => x.id !== id));

  // 彻底删除一张卡片：回收站条目删掉后，那条软删记录也要从 kg_points 里真正移除。
  // 否则它永远留在数组里（界面看不见），几万张规模下白占体积，还会被一起导出。
  if (item && item.type === 'point' && item.payload && item.payload.id) {
    const pid = item.payload.id;
    const list = read(K.points);
    const next = list.filter(p => p.id !== pid);
    if (next.length !== list.length) {
      write(K.points, next);
      if (typeof cleanOutlinesForDeletedPoints === 'function') cleanOutlinesForDeletedPoints([pid]);
    }
  }

  // 彻底删除文件夹/章节条目时，连带物理删除里面已软删的卡片，避免留下看不到、占空间的孤儿
  if (item && item.payload && (item.type === 'task' || item.type === 'chapter')) {
    const doomed = [];
    if (item.type === 'task') {
      const familyIds = collectTaskFamily(item.payload.id);
      const chapters = read(K.chapters);
      const chIds = new Set(chapters.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
      read(K.points).forEach(p => {
        if (familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)) doomed.push(p.id);
      });
    } else {
      const cid = item.payload.id;
      read(K.points).forEach(p => { if (p.chapterId === cid || p.taskId === cid) doomed.push(p.id); });
    }
    if (doomed.length) {
      const s = new Set(doomed);
      write(K.points, read(K.points).filter(p => !s.has(p.id)));
      cleanOutlinesForDeletedPoints(doomed);
    }
  }

  // 彻底删除文件夹时，连带清掉里面（已软删）的 PDF 挂载与本体
  if (item && item.payload && (item.type === 'task' || item.type === 'chapter')) {
    const familyIds = item.type === 'task' ? collectTaskFamily(item.payload.id) : null;
    const selfId = item.payload.id;
    const fpdfs = read(K.folderPdfs);
    const doomedMounts = fpdfs.filter(x => familyIds ? familyIds.has(x.folderId) : x.folderId === selfId);
    if (doomedMounts.length) {
      const doomedIds = new Set(doomedMounts.map(x => x.id));
      write(K.folderPdfs, fpdfs.filter(x => !doomedIds.has(x.id)));
      Array.from(new Set(doomedMounts.map(x => x.pdfId))).forEach(pid => purgePdfBlobIfOrphan(pid));
    }
  }

  // 彻底删除一条 PDF 条目：本体 + 页笔迹 + 书签/大纲/进度/链接 一起清
  if (item && item.type === 'pdf' && item.payload && item.payload.pdfId) {
    purgePdfBlobIfOrphan(item.payload.pdfId);
  }

  cleanOrphanImages(); //彻底删除时顺便清理垃圾
}

// 一键清理无归属孤儿卡片：归属文件夹已被删除，界面看不到也用不到
// 判定与导出面板「无归属卡片」保持一致：只看 taskId 是否指向未软删的文件夹
export function purgeOrphanPoints() {
  const taskIds = new Set(read(K.tasks).filter(t => !t.deletedAt).map(t => t.id));
  const points = read(K.points);
  const doomed = points.filter(p => {
    if (p.deletedAt) return false;
    return !p.taskId || !taskIds.has(p.taskId);
  }).map(p => p.id);
  if (doomed.length) {
    const s = new Set(doomed);
    write(K.points, points.filter(p => !s.has(p.id)));
    cleanOutlinesForDeletedPoints(doomed);
    cleanOrphanImages();
  }
  return doomed.length;
}


export function emptyRecycle() {
  const bin = read(K.recycle);
  const pdfIds = Array.from(new Set(bin
    .filter(x => x.type === 'pdf' && x.payload && x.payload.pdfId)
    .map(x => x.payload.pdfId)));
  write(K.recycle, []);
  pdfIds.forEach(pid => purgePdfBlobIfOrphan(pid));
  cleanOrphanImages(); //清空回收站时顺便清理垃圾
}

// ============ 回收站：展开文件夹，逐项恢复 / 彻底删除 ============
function recycleChildName(obj) {
  const raw = (obj && (obj.name || obj.content || obj.id)) || '未命名';
  return String(raw).replace(/<[^>]+>/g, '').slice(0, 40);
}

// 读取某个已删除文件夹里的内容（只列已软删的子项）
export function getRecycleChildren(recycleItemId) {
  const bin = read(K.recycle);
  const item = bin.find(x => x.id === recycleItemId);
  if (!item || !item.payload) return [];
  const data = item.payload;
  const result = [];
  const push = (kind, obj) => result.push({
    kind,
    id: obj.id,
    name: recycleChildName(obj),
    deletedAt: obj.deletedAt || ''
  });

  if (item.type === 'task') {
    const familyIds = collectTaskFamily(data.id);
    const tasks = read(K.tasks);
    tasks.filter(t => t.deletedAt && familyIds.has(t.id) && t.id !== data.id)
      .forEach(t => push('task', t));

    const chapters = read(K.chapters);
    const chIds = new Set(chapters.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
    chapters.filter(c => c.deletedAt && c.taskId && familyIds.has(c.taskId))
      .forEach(c => push('chapter', c));

    const points = read(K.points);
    points.filter(p => p.deletedAt &&
      (familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)))
      .forEach(p => push('point', p));

    // 文件夹里跟着软删的 PDF 也列出来，方便单独恢复/彻底删除
    read(K.folderPdfs).filter(x => x.deletedAt && familyIds.has(x.folderId))
      .forEach(x => push('pdf', x));
  } else if (item.type === 'chapter') {
    const points = read(K.points);
    points.filter(p => p.deletedAt && (p.chapterId === data.id || p.taskId === data.id))
      .forEach(p => push('point', p));
  } else if (item.type === 'quiz' && data.kind === 'folder') {
    // 刷题中心整体删除的分类：条目本身就是顶层分类，内容列出被删的子分类 + 受影响的题目（已移到未分类）
    const folders = Array.isArray(data.folders) ? data.folders : [];
    const ids = new Set(folders.filter(f => f && f.id).map(f => f.id));
    folders.forEach(f => {
      if (!f || !f.id) return;
      if (!f.parentId || !ids.has(f.parentId)) return; // 顶层（父级未被一起删）即条目本身，不重复列
      push('quizFolder', { id: f.id, name: f.name || '未命名分类' });
    });
    const qs = read('kg_quiz_questions');
    (Array.isArray(data.questions) ? data.questions : []).forEach(sv => {
      if (!sv || !sv.id) return;
      const q = qs.find(x => x && x.id === sv.id);
      const stemSrc = q || (data.deletedWithQuestions && sv.question) || null;
      const stem = stemSrc ? String(stemSrc.stem || stemSrc.content || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
      push('quizQuestion', { id: sv.id, name: stem ? stem.slice(0, 40) : '（题目暂不在题库）' });
    });
  }
  return result;
}

// 恢复文件夹里的单个子项；父文件夹还在回收站时，自动兜底到“未分类恢复的任务”
export function restoreRecycleChild(recycleItemId, kind, childId) {
  const bin = read(K.recycle);
  const item = bin.find(x => x.id === recycleItemId);
  if (!item || !item.payload) return false;

  const ensureLiveTask = (preferredId) => {
    const tasks = read(K.tasks);
    const task = tasks.find(t => t.id === preferredId && !t.deletedAt) ||
      tasks.find(t => t.name === '未分类恢复的任务' && !t.deletedAt);
    if (task) return task.id;
    const fresh = { id: uuid(), name: '未分类恢复的任务', createdAt: now(), order: tasks.length };
    tasks.push(fresh);
    write(K.tasks, tasks);
    return fresh.id;
  };

  if (kind === 'task') {
    const tasks = read(K.tasks);
    const t = tasks.find(x => x.id === childId && x.deletedAt);
    if (!t) return false;
    const familyIds = collectTaskFamily(childId);
    tasks.forEach(x => { if (familyIds.has(x.id)) x.deletedAt = null; });
    write(K.tasks, tasks);
    const chapters = read(K.chapters);
    chapters.forEach(c => { if (c.taskId && familyIds.has(c.taskId)) c.deletedAt = null; });
    write(K.chapters, chapters);
    const chIds = new Set(chapters.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
    const points = read(K.points);
    points.forEach(p => {
      if (familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)) p.deletedAt = null;
    });
    write(K.points, points);
    return true;
  }

  if (kind === 'chapter') {
    const chapters = read(K.chapters);
    const c = chapters.find(x => x.id === childId && x.deletedAt);
    if (!c) return false;
    c.taskId = ensureLiveTask(c.taskId);
    c.deletedAt = null;
    write(K.chapters, chapters);
    const points = read(K.points);
    points.forEach(p => {
      if (p.chapterId === childId || p.taskId === childId) {
        p.deletedAt = null;
        p.taskId = c.taskId;
      }
    });
    write(K.points, points);
    return true;
  }

  if (kind === 'point') {
    const points = read(K.points);
    const p = points.find(x => x.id === childId && x.deletedAt);
    if (!p) return false;
    const parentId = ensureLiveTask(p.taskId || p.chapterId);
    p.taskId = parentId;
    p.chapterId = parentId;
    p.deletedAt = null;
    write(K.points, points);
    return true;
  }

  if (kind === 'pdf') {
    const list = read(K.folderPdfs);
    const rec = list.find(x => x.id === childId && x.deletedAt);
    if (!rec) return false;
    rec.folderId = ensureLiveTask(rec.folderId);
    rec.deletedAt = null;
    write(K.folderPdfs, list);
    return true;
  }

  // 刷题中心分类回收站：恢复子分类（连同其子孙）或恢复某道题目的分类归属
  if (kind === 'quizFolder' || kind === 'quizQuestion') {
    if (item.type !== 'quiz' || item.payload.kind !== 'folder') return false;
    const data = item.payload;
    const snapFolders = Array.isArray(data.folders) ? data.folders : [];
    const snapQuestions = Array.isArray(data.questions) ? data.questions : [];
    const liveFolders = read('kg_quiz_folders', []);
    const liveIds = new Set(liveFolders.map(f => f && f.id));

    const family = new Set();
    if (kind === 'quizFolder') {
      if (!snapFolders.some(f => f && f.id === childId)) return false;
      family.add(childId);
      let grew = true;
      while (grew) {
        grew = false;
        snapFolders.forEach(f => {
          if (f && f.parentId && family.has(f.parentId) && f.id && !family.has(f.id)) { family.add(f.id); grew = true; }
        });
      }
    } else {
      const sv = snapQuestions.find(x => x && x.id === childId);
      if (!sv) return false;
      // 原分类还在回收站时，只把该分类节点恢复出来（父级仍不在则升为顶层），避免题目挂到看不见的分类
      if (sv.folderId && !liveIds.has(sv.folderId) && snapFolders.some(f => f && f.id === sv.folderId)) family.add(sv.folderId);
    }

    let folderRestored = false;
    if (family.size) {
      const add = snapFolders.filter(f => f && family.has(f.id) && !liveIds.has(f.id));
      if (add.length) {
        add.forEach(f => liveIds.add(f.id));
        add.forEach(f => {
          const copy = { ...f };
          if (copy.parentId && !liveIds.has(copy.parentId)) copy.parentId = null;
          liveFolders.push(copy);
        });
        write('kg_quiz_folders', liveFolders);
        folderRestored = true;
      }
    }

    const qs = read('kg_quiz_questions', []);
    let qChanged = false;
    const restoredQ = new Set();
    snapQuestions.forEach(sv => {
      if (!sv || !sv.id) return;
      const hit = kind === 'quizQuestion' ? sv.id === childId : (sv.folderId && family.has(sv.folderId));
      if (!hit) return;
      let q = qs.find(x => x && x.id === sv.id);
      // 题目随文件夹一起被删除：单独恢复该题时把题目本体也还原
      if (!q && data.deletedWithQuestions && sv.question && sv.question.id) {
        q = JSON.parse(JSON.stringify(sv.question));
        qs.push(q);
        qChanged = true;
        if (sv.favorite) {
          const ids = read('kg_quiz_favorites', []);
          if (!ids.includes(sv.id)) { ids.push(sv.id); write('kg_quiz_favorites', ids); }
          if (sv.favoriteAt) {
            const fm = read('kg_quiz_favorite_at', {});
            if (!fm[sv.id]) { fm[sv.id] = sv.favoriteAt; write('kg_quiz_favorite_at', fm); }
          }
        }
        if (sv.mastery) {
          const m = read('kg_quiz_mastery', {});
          if (!m[sv.id]) { m[sv.id] = sv.mastery; write('kg_quiz_mastery', m); }
        }
        if (Array.isArray(sv.records) && sv.records.length) {
          const recs = read('kg_quiz_records', []);
          const has = new Set(recs.map(r => r.id));
          let rd = false;
          sv.records.forEach(r => { if (r && r.id && !has.has(r.id)) { recs.push(r); rd = true; } });
          if (rd) write('kg_quiz_records', recs);
        }
      }
      if (q && !q.folderId && sv.folderId && liveIds.has(sv.folderId)) {
        q.folderId = sv.folderId;
        const nf = liveFolders.find(f => f.id === sv.folderId);
        q.folderName = sv.folderName || (nf && nf.name) || '';
        qChanged = true;
        restoredQ.add(sv.id);
      } else if (q && q.folderId) {
        restoredQ.add(sv.id); // 题目已被移到其它分类，这条归属快照作废
      }
    });
    if (qChanged) write('kg_quiz_questions', qs);
    if (!folderRestored && !restoredQ.size) return false;

    data.folders = snapFolders.filter(f => !f || !family.has(f.id));
    data.questions = snapQuestions.filter(sv => !sv || !restoredQ.has(sv.id));
    const empty = (!data.folders || data.folders.length === 0) && (!data.questions || data.questions.length === 0);
    write(K.recycle, empty ? bin.filter(x => x.id !== recycleItemId) : bin);
    return true;
  }
  return false;
}

// 彻底删除文件夹里的单个子项；删文件夹时会连带删掉它内部的内容
export function purgeRecycleChild(recycleItemId, kind, childId) {
  const bin = read(K.recycle);
  const item = bin.find(x => x.id === recycleItemId);
  if (!item || !item.payload) return false;

  // 刷题中心分类回收站：彻底删除某个子分类（连同其子孙）或某道题目的归属快照。
  // 题目/分类当时已移出回收站流程（题目仍在未分类、分类已删），这里只清快照，不动题库里的题目。
  if (kind === 'quizFolder' || kind === 'quizQuestion') {
    if (item.type !== 'quiz' || item.payload.kind !== 'folder') return false;
    const data = item.payload;
    const folders = Array.isArray(data.folders) ? data.folders : [];
    const questions = Array.isArray(data.questions) ? data.questions : [];
    if (kind === 'quizQuestion') {
      const nextQ = questions.filter(sv => !sv || sv.id !== childId);
      if (nextQ.length === questions.length) return false;
      data.questions = nextQ;
    } else {
      if (!folders.some(f => f && f.id === childId)) return false;
      const family = new Set([childId]);
      let grew = true;
      while (grew) {
        grew = false;
        folders.forEach(f => {
          if (f && f.parentId && family.has(f.parentId) && f.id && !family.has(f.id)) { family.add(f.id); grew = true; }
        });
      }
      data.folders = folders.filter(f => !f || !family.has(f.id));
      data.questions = questions.filter(sv => !sv || !family.has(sv.folderId));
    }
    const empty = (!data.folders || data.folders.length === 0) && (!data.questions || data.questions.length === 0);
    write(K.recycle, empty ? bin.filter(x => x.id !== recycleItemId) : bin);
    return true;
  }

  let doomed = [];
  if (kind === 'task') {
    const tasks = read(K.tasks);
    const familyIds = collectTaskFamily(childId);
    write(K.tasks, tasks.filter(t => !familyIds.has(t.id)));
    const chapters = read(K.chapters);
    const chIds = new Set(chapters.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
    write(K.chapters, chapters.filter(c => !(c.taskId && familyIds.has(c.taskId))));
    const points = read(K.points);
    doomed = points.filter(p =>
      familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)
    ).map(p => p.id);
  } else if (kind === 'chapter') {
    const chapters = read(K.chapters);
    write(K.chapters, chapters.filter(c => c.id !== childId));
    const points = read(K.points);
    doomed = points.filter(p => p.chapterId === childId || p.taskId === childId).map(p => p.id);
  } else if (kind === 'point') {
    doomed = [childId];
  } else if (kind === 'pdf') {
    const list = read(K.folderPdfs);
    const rec = list.find(x => x.id === childId);
    if (!rec) return false;
    write(K.folderPdfs, list.filter(x => x.id !== childId));
    purgePdfBlobIfOrphan(rec.pdfId);
    cleanOrphanImages();
    return true;
  } else {
    return false;
  }

  const points = read(K.points);
  const doomedSet = new Set(doomed);
  write(K.points, points.filter(p => !doomedSet.has(p.id)));
  cleanOutlinesForDeletedPoints(doomed);
  cleanOrphanImages();
  return true;
}

// ============ 任务 ============
export function getTasks() {
  return read(K.tasks).filter(t => !t.deletedAt).sort((a, b) => a.order - b.order);
}
export function getTask(id) { return read(K.tasks).find(t => t.id === id); }
// 修改 createTask，添加附件字段
export function createTask(patch) {
  const list = read(K.tasks);
  const t = {
    id: uuid(),
    name: patch.name || '未命名文件夹',
    note: patch.note || '',
    parentId: patch.parentId || null, // 记录父文件夹 ID
    imageIds: [],
    pdfFiles: [],
    order: list.filter(x => !x.deletedAt && x.parentId === (patch.parentId || null)).length, // 按同级排序
    createdAt: now(),
    updatedAt: now(),
  };
  list.push(t);
  write(K.tasks, list);
  return t;
}

// 【已废弃章节层】保留函数名做兼容：等价于在指定文件夹下新建一个子文件夹（无限嵌套）。
// 返回值仍是 { id, taskId, name }，老调用方拿 .id 当归属 ID 用也不会出错。
export function createChapter(patch) {
  const tasks = getTasks();
  let parentId = patch.taskId || null;
  if (!parentId || !tasks.some(t => t.id === parentId)) parentId = null;

  const t = createTask({
    name: patch.name || '未命名文件夹',
    parentId,
    note: patch.note || '',
  });
  return { id: t.id, taskId: parentId, name: t.name, createdAt: t.createdAt, updatedAt: t.updatedAt };
}

// ============ 一次性迁移：章节层 → 子文件夹 ============
// 旧模型：文件夹(task) → 章节(chapter) → 卡片(point)
// 新模型：文件夹(task, 可无限嵌套 parentId) → 卡片(point)
// 迁移把每个章节原样转成「其父文件夹下的子文件夹」，卡片归属改写到新文件夹，
// 并把回收站里的「章节」条目转成「文件夹」条目。跑完 kg_chapters 恒为空。
export function migrateChaptersToFolders() {
  let chapters = [];
  try { chapters = JSON.parse(localStorage.getItem(K.chapters) || '[]'); } catch (_) { chapters = []; }
  if (!Array.isArray(chapters) || chapters.length === 0) return 0;

  const tasks = read(K.tasks);
  const points = read(K.points);
  const taskIds = new Set(tasks.map(t => t.id));
  const map = new Map();       // 章节 id → 新文件夹 id
  let created = 0;

  // 按父文件夹分组，保持同级的 order 顺序
  const byParent = new Map();
  chapters.forEach(c => {
    const key = (c.taskId && taskIds.has(c.taskId)) ? c.taskId : '__root__';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(c);
  });

  byParent.forEach((list, key) => {
    list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const parentId = key === '__root__' ? null : key;
    const base = tasks.filter(t => !t.deletedAt && (t.parentId || null) === parentId).length;

    list.forEach((c, i) => {
      const nid = uuid();
      map.set(c.id, nid);
      const nt = {
        id: nid,
        name: c.name || '未命名文件夹',
        note: c.note || '',
        parentId,
        imageIds: Array.isArray(c.imageIds) ? c.imageIds : [],
        pdfFiles: Array.isArray(c.pdfFiles) ? c.pdfFiles : [],
        attachments: Array.isArray(c.attachments) ? c.attachments : [],
        order: base + i,
        createdAt: c.createdAt || now(),
        updatedAt: now(),
        migratedFromChapter: c.id,   // 留痕，便于排查
      };
      if (c.deletedAt) nt.deletedAt = c.deletedAt;
      tasks.push(nt);
      created++;
    });
  });

  // 卡片归属改写到新文件夹（taskId 与 chapterId 同步镜像，兼容所有老读取路径）
  let moved = 0;
  points.forEach(p => {
    let target = null;
    if (p.chapterId && map.has(p.chapterId)) target = map.get(p.chapterId);
    else if (p.taskId && map.has(p.taskId)) target = map.get(p.taskId); // 老 bug 把章节 id 写进了 taskId
    if (target) {
      p.taskId = target;
      p.chapterId = target;
      p.updatedAt = now();
      moved++;
    }
  });

  // 回收站：章节条目 → 文件夹条目
  const bin = read(K.recycle);
  let binFixed = 0;
  bin.forEach(item => {
    if (item.type !== 'chapter' || !item.payload) return;
    item.type = 'task';
    if (map.has(item.payload.id)) item.payload.id = map.get(item.payload.id);
    item.payload.parentId = (item.payload.taskId && taskIds.has(item.payload.taskId)) ? item.payload.taskId : null;
    delete item.payload.taskId;
    binFixed++;
  });

  write(K.tasks, tasks);
  write(K.points, points);
  write(K.chapters, []);   // 章节层彻底清空，此后不再存在
  if (binFixed) write(K.recycle, bin);
  return created;
}
export function updateTask(id, patch) {
  const list = read(K.tasks);
  const i = list.findIndex(t => t.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...patch, updatedAt: now() };
  write(K.tasks, list);
  return list[i];
}
export function deleteTask(id) {
  const list = read(K.tasks);
  const t = list.find(x => x.id === id);
  if (!t) return;
  pushRecycle('task', t);

  // 连同所有子文件夹一起软删，子项不再单独进回收站条目，而是挂在父条目下展开查看
  const familyIds = collectTaskFamily(id);
  const stamp = now();
  list.forEach(x => { if (familyIds.has(x.id) && !x.deletedAt) x.deletedAt = stamp; });
  write(K.tasks, list);

  const chs = read(K.chapters);
  chs.forEach(c => { if (c.taskId && familyIds.has(c.taskId) && !c.deletedAt) c.deletedAt = stamp; });
  write(K.chapters, chs);

  const chIds = new Set(chs.filter(c => c.taskId && familyIds.has(c.taskId)).map(c => c.id));
  const pts = read(K.points);
  pts.forEach(p => {
    if (p.deletedAt) return;
    if (familyIds.has(p.taskId) || familyIds.has(p.chapterId) || chIds.has(p.chapterId)) p.deletedAt = stamp;
  });
  write(K.points, pts);

  // 文件夹级 PDF 一并软删，避免删了文件夹还留着孤儿 PDF 条目
  const fpdfs = read(K.folderPdfs);
  let fpdfChanged = false;
  fpdfs.forEach(x => {
    if (!x.deletedAt && familyIds.has(x.folderId)) { x.deletedAt = stamp; fpdfChanged = true; }
  });
  if (fpdfChanged) write(K.folderPdfs, fpdfs);
}

export function mergeTasks(sourceIds, targetId, dedupe = false, newName = null, sortMode = 'keep') {
  const tasks = read(K.tasks);
  const chapters = read(K.chapters);
  const points = read(K.points);
  const target = tasks.find(t => t.id === targetId);
  if (!target) return;
  if (newName) target.name = newName;
  sourceIds.forEach(sid => {
    const s = tasks.find(t => t.id === sid);
    if (!s) return;
    chapters.filter(c => c.taskId === sid && !c.deletedAt).forEach(c => {
      if (dedupe) {
        const dup = chapters.find(x => x.taskId === targetId && !x.deletedAt && x.name === c.name);
        if (dup) { c.deletedAt = now(); return; }
      }
      c.taskId = targetId;
    });
    // 两层：把直挂在源任务下的知识点也并入目标任务
    points.filter(p => p.taskId === sid && !p.deletedAt).forEach(p => {
      if (dedupe) {
        const dup = points.find(x => x.taskId === targetId && !x.deletedAt && x.content === p.content);
        if (dup) { p.deletedAt = now(); return; }
      }
      p.taskId = targetId;
    });
    s.deletedAt = now();
    pushRecycle('task', s);
  });
  const targetChapters = chapters.filter(c => c.taskId === targetId && !c.deletedAt);
  sortItems(targetChapters, sortMode);
  targetChapters.forEach((c, i) => c.order = i);
  // 两层：合并后对目标任务下的知识点也排序并重编 order
  const targetPoints = points.filter(p => p.taskId === targetId && !p.deletedAt);
  sortItems(targetPoints, sortMode);
  targetPoints.forEach((p, i) => p.order = i);
  write(K.tasks, tasks);
  write(K.chapters, chapters);
  write(K.points, points);
}

export function mergeChapters(sourceIds, targetId, dedupe = false, newName = null, sortMode = 'keep') {
  const chapters = read(K.chapters);
  const points = read(K.points);
  const target = chapters.find(c => c.id === targetId);
  if (!target) return;
  if (newName) target.name = newName;
  sourceIds.forEach(sid => {
    const s = chapters.find(c => c.id === sid);
    if (!s) return;
    points.filter(p => p.chapterId === sid && !p.deletedAt).forEach(p => {
      if (dedupe) {
        const dup = points.find(x => x.chapterId === targetId && !x.deletedAt && x.content === p.content);
        if (dup) { p.deletedAt = now(); return; }
      }
      p.chapterId = targetId;
    });
    s.deletedAt = now();
    pushRecycle('chapter', s);
  });
  const targetPoints = points.filter(p => p.chapterId === targetId && !p.deletedAt);
  sortItems(targetPoints, sortMode);
  targetPoints.forEach((p, i) => p.order = i);
  write(K.chapters, chapters);
  write(K.points, points);
}

function sortItems(list, mode) {
  if (mode === 'name-asc') return list.sort((a, b) => (a.name || a.content || '').localeCompare(b.name || b.content || ''));
  if (mode === 'name-desc') return list.sort((a, b) => (b.name || b.content || '').localeCompare(a.name || a.content || ''));
  if (mode === 'date-asc') return list.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  if (mode === 'date-desc') return list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list;
}

// ============ 章节 ============
export function getChapters(taskId) {
  return read(K.chapters).filter(c => c.taskId === taskId && !c.deletedAt).sort((a, b) => a.order - b.order);
}
export function getChapter(id) { return read(K.chapters).find(c => c.id === id); }
export function updateChapter(id, patch) {
  const list = read(K.chapters);
  const i = list.findIndex(c => c.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...patch, updatedAt: now() };
  write(K.chapters, list);
  return list[i];
}
export function deleteChapter(id) {
  const list = read(K.chapters);
  const c = list.find(x => x.id === id);
  if (!c) return;
  pushRecycle('chapter', c);
  const stamp = now();
  c.deletedAt = stamp;
  write(K.chapters, list);
  const pts = read(K.points);
  pts.forEach(p => {
    if (!p.deletedAt && (p.chapterId === id || p.taskId === id)) p.deletedAt = stamp;
  });
  write(K.points, pts);
}

// ============ 知识点 ============
export function getPoints(taskId) {
  const allPoints = read(K.points).filter(p => !p.deletedAt);

  // 如果传了 taskId，就按文件夹过滤（兼容旧版的 chapterId 数据）
  if (taskId !== undefined) {
    return allPoints.filter(p => (p.taskId === taskId || p.chapterId === taskId)).sort((a, b) => a.order - b.order);
  }

  // 如果没传参数，就返回所有未删除的卡片（用于首页散落卡片展示）
  return allPoints.sort((a, b) => a.order - b.order);
}

// 按任务收集"活"知识点：优先 taskId 直挂；兼容旧数据经由 chapter 归属该任务
function livePointsOfTask(taskId) {
  const points = read(K.points);
  const chapters = read(K.chapters);
  const chIds = new Set(chapters.filter(c => c.taskId === taskId).map(c => c.id));
  return points.filter(p => !p.deletedAt && (p.taskId === taskId || (p.chapterId && chIds.has(p.chapterId))));
}

export function getPoint(id) {
  return read(K.points).find(p => p.id === id);
}
export function createPoint(patch) {
  const list = read(K.points);

  // 先确定当前归属。新建卡片必须排在同文件夹所有卡片之后：
  // 不能用「卡片数量」当 order——大纲收编的卡片常带较大的历史 order（导入/拖拽后），
  // 数量会小于已有最大 order，导致新卡片被排到大纲第一节前面。
  const currentTaskId = patch.taskId || patch.chapterId || null;
  const siblings = list.filter(x => (x.taskId === currentTaskId || x.chapterId === currentTaskId) && !x.deletedAt);
  const newOrder = siblings.reduce((max, x) => Math.max(max, Number(x.order) || 0), -1) + 1;

  const p = {
    id: uuid(),
    chapterId: patch.chapterId || patch.taskId || null,
    taskId: patch.taskId || patch.chapterId || null,

    content: patch.content || '未命名卡片',
    explanation: patch.explanation || '',
    contentFormat: patch.contentFormat || 'html',        // （content 实际含 editor-link HTML）
    explanationFormat: patch.explanationFormat || 'html',
    outline: patch.outline || null,                      // 预留，大纲落地后用）
    imageIds: patch.imageIds || [],
    compositeImageIds: patch.compositeImageIds || [],
    files: patch.files || [],
    reviewCount: 0,
    difficulty: patch.difficulty || 5,
    intervalDays: 0,
    nextReviewAt: now(),
    reviewHistory: [],
    isErrorProne: patch.isErrorProne || false,

    // 排在同文件夹末尾，不会插到大纲前面
    order: newOrder,
    createdAt: now(),
    updatedAt: now(),
  };

  list.push(p);
  write(K.points, list);
  return p;
}

export function updatePoint(id, patch) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === id);
  if (i < 0) return null;

  // 改了 content/explanation 但没声明格式，按内容嗅探（兜老调用方）
  if (patch.content !== undefined && patch.contentFormat === undefined) {
    const s = String(patch.content || '');
    patch.contentFormat = s.includes('<') ? 'html' : 'text';
  }
  if (patch.explanation !== undefined && patch.explanationFormat === undefined) {
    const s = String(patch.explanation || '').trim();
    patch.explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
  }

  // 如果更新了 taskId，顺手把 chapterId 也同步更新，保证双向兼容
  if (patch.taskId !== undefined) {
    patch.chapterId = patch.taskId;
  } else if (patch.chapterId !== undefined) {
    patch.taskId = patch.chapterId;
  }

  list[i] = { ...list[i], ...patch, updatedAt: now() };
  write(K.points, list);
  return list[i];
}
// ============ 单张删除（已合并清理逻辑） ============
export function deletePoint(id) {
  const list = read(K.points);
  const p = list.find(x => x.id === id);
  if (!p) return;

  pushRecycle('point', p);
  p.deletedAt = now();
  write(K.points, list);

  // 清理大纲绑定，防止侧边栏幽灵卡片
  if (typeof cleanOutlinesForDeletedPoints === 'function') {
    cleanOutlinesForDeletedPoints([id]);
  }
}

// ============ 自评 ============
export function ratePoint(id, rating, durationMs = 0) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === id);
  if (i < 0) return null;
  const p = list[i];
  const prev = p.intervalDays || 0;
  let next = rating === 'forgot' ? 1
    : rating === 'vague' ? (prev ? Math.round(prev * 1.5) : 1)
      : (prev ? Math.round(prev * 2.2) : 2);
  const d = p.difficulty || 5;
  next = Math.max(1, Math.round(next * (d <= 3 ? 1.2 : d >= 8 ? 0.8 : 1)));
  p.intervalDays = next;
  p.reviewCount = (p.reviewCount || 0) + 1;
  p.nextReviewAt = addDays(now(), next);
  p.reviewHistory = [...(p.reviewHistory || []), {
    at: now(), rating, durationMs, prevInterval: prev, nextInterval: next,
  }].slice(-50);
  p.updatedAt = now();
  write(K.points, list);
  updateStreak();
  return p;
}

// ============ 今日待复习 ============
export function getDuePoints() {
  const nowMs = Date.now();
  return read(K.points).filter(p => {
    if (p.deletedAt) return false;
    if (p.excluded) return false;
    if (p.snoozedUntil && new Date(p.snoozedUntil).getTime() > nowMs) return false;
    return isDue(p.nextReviewAt);
  }).sort((a, b) => {
    const da = (a.difficulty || 5) * 2 + Math.max(0, Math.floor((Date.now() - new Date(a.nextReviewAt)) / 86400000)) * 1.5;
    const db = (b.difficulty || 5) * 2 + Math.max(0, Math.floor((Date.now() - new Date(b.nextReviewAt)) / 86400000)) * 1.5;
    return db - da;
  });
}

// ============ 推迟 / 排除 ============
export function snoozePoint(id, untilIso) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === id);
  if (i < 0) return;
  if (untilIso) list[i].snoozedUntil = untilIso;
  else delete list[i].snoozedUntil;
  list[i].updatedAt = now();
  write(K.points, list);
}

export function excludePoint(id) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === id);
  if (i < 0) return;
  list[i].excluded = true;
  list[i].updatedAt = now();
  write(K.points, list);
}

export function unexcludePoint(id) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === id);
  if (i < 0) return;
  list[i].excluded = false;
  delete list[i].snoozedUntil;
  list[i].updatedAt = now();
  write(K.points, list);
}

// ============ 批量操作 ============
export function batchDeletePoints(ids) {
  const list = read(K.points);
  const deletedIds = new Set(); // 记录真正被删掉的卡片 ID

  ids.forEach(id => {
    const p = list.find(x => x.id === id);
    if (p) {
      pushRecycle('point', p);
      p.deletedAt = now();
      deletedIds.add(id);
    }
  });
  write(K.points, list);

  // 清理大纲里对这些卡片的绑定，防止侧边栏“幽灵卡片”
  if (typeof cleanOutlinesForDeletedPoints === 'function') {
    cleanOutlinesForDeletedPoints(Array.from(deletedIds));
  }
}

// ============ 清理辅助函数 ============
function cleanOutlinesForDeletedPoints(deletedIds) {
  if (!deletedIds || deletedIds.length === 0) return;
  try {
    const outlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
    let changed = false;

    outlines.forEach(o => {
      (o.links || []).forEach(link => {
        // 1. 从 cardIds 数组里剔除被删的卡片
        if (link.cardIds && Array.isArray(link.cardIds)) {
          const originalLen = link.cardIds.length;
          link.cardIds = link.cardIds.filter(cid => !deletedIds.includes(cid));
          if (link.cardIds.length !== originalLen) changed = true;
        }

        // 2. 如果起点或终点被删了，也将其清空（防止渲染出错）
        if (link.startType === 'point' && link.startId && deletedIds.includes(link.startId)) {
          link.startId = null;
          link.startName = null;
          changed = true;
        }
        if (link.endType === 'point' && link.endId && deletedIds.includes(link.endId)) {
          link.endId = null;
          link.endName = null;
          changed = true;
        }
      });
    });

    // 如果有修改，立刻写回 localStorage
    if (changed) {
      localStorage.setItem('kg_custom_outlines', JSON.stringify(outlines));
    }
  } catch (e) {
    console.error('清理大纲残留卡片失败', e);
  }
}

export function batchUpdatePoints(ids, patch) {
  const list = read(K.points);
  ids.forEach(id => {
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list[i] = { ...list[i], ...patch, updatedAt: now() };
  });
  write(K.points, list);
}

export function batchMovePoints(ids, targetFolderId) {
  const list = read(K.points);
  const chapters = read(K.chapters);

  // targetFolderId 可能是 task.id（两层），也可能是旧 chapter.id（三层），统一解析成权威 taskId
  const asChapter = chapters.find(c => c.id === targetFolderId);
  const resolvedTaskId = asChapter ? asChapter.taskId : targetFolderId;

  ids.forEach(id => {
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) {
      list[i].taskId = resolvedTaskId;   // 写入权威归属
      delete list[i].chapterId;          // 清除残留，避免与 getRecycleBin / getPoints 双口径打架
      list[i].updatedAt = now();
    }
  });
  write(K.points, list);
}

export function batchRatePoints(ids, rating) {
  ids.forEach(id => ratePoint(id, rating));
}

// ============ 排序 ============
export function reorderTasks(orderedIds) {
  const list = read(K.tasks);
  orderedIds.forEach((id, idx) => {
    const t = list.find(x => x.id === id);
    if (t) t.order = idx;
  });
  write(K.tasks, list);
}

export function reorderChapters(taskId, orderedIds) {
  const list = read(K.chapters);
  orderedIds.forEach((id, idx) => {
    const c = list.find(x => x.id === id && x.taskId === taskId);
    if (c) c.order = idx;
  });
  write(K.chapters, list);
}

export function reorderPoints(parentId, orderedIds) {
  const list = read(K.points);
  orderedIds.forEach((id, idx) => {
    // 两层：按 taskId 匹配；旧三层：按 chapterId 匹配
    const p = list.find(x => x.id === id && (x.taskId === parentId || x.chapterId === parentId));
    if (p) p.order = idx;
  });
  write(K.points, list);
}

export function movePoint(id, direction) {
  const p = getPoint(id);
  if (!p) return;
  // 两层：用 taskId 获取兄弟；旧三层兜底用 chapterId
  const parentId = p.taskId || p.chapterId;
  const siblings = getPoints(parentId);
  const idx = siblings.findIndex(x => x.id === id);
  const target = direction === 'up' ? idx - 1 : idx + 1;
  if (target < 0 || target >= siblings.length) return;
  const ids = siblings.map(x => x.id);
  [ids[idx], ids[target]] = [ids[target], ids[idx]];
  reorderPoints(parentId, ids);
}

export function moveChapter(id, direction) {
  const c = getChapter(id);
  if (!c) return;
  const siblings = getChapters(c.taskId);
  const idx = siblings.findIndex(x => x.id === id);
  const target = direction === 'up' ? idx - 1 : idx + 1;
  if (target < 0 || target >= siblings.length) return;
  const ids = siblings.map(x => x.id);
  [ids[idx], ids[target]] = [ids[target], ids[idx]];
  reorderChapters(c.taskId, ids);
}

// ============ 连续打卡 ============
function updateStreak() {
  const last = localStorage.getItem(K.lastReview);
  const today = todayStart().toISOString();
  if (last) {
    const ld = new Date(last);
    ld.setHours(0, 0, 0, 0);
    const diff = Math.floor((new Date(today) - ld) / 86400000);
    if (diff === 0) return;
    if (diff === 1) {
      const s = Number(localStorage.getItem(K.streak) || '0');
      localStorage.setItem(K.streak, String(s + 1));
    } else localStorage.setItem(K.streak, '1');
  } else localStorage.setItem(K.streak, '1');
  localStorage.setItem(K.lastReview, today);
}
export function getStreak() {
  return Number(localStorage.getItem(K.streak) || '0');
}

// ============ 速记收件箱 ============
export function getInbox() {
  return read('kg_inbox').filter(i => !i.consumed).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}
export function addInbox(content) {
  const list = read('kg_inbox');
  const item = { id: uuid(), content, createdAt: now(), consumed: false };
  list.push(item);
  write('kg_inbox', list);
  return item;
}
export function consumeInbox(id) {
  const list = read('kg_inbox');
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) { list[i].consumed = true; write('kg_inbox', list); }
}
export function deleteInbox(id) {
  write('kg_inbox', read('kg_inbox').filter(x => x.id !== id));
}

// ============ 全局搜索 ============
export function searchAll(query) {
  const q = query.trim().toLowerCase();
  if (!q) return { tasks: [], chapters: [], points: [] };
  const tasks = getTasks().filter(t =>
    t.name.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q)
  );
  const chapters = read(K.chapters).filter(c => !c.deletedAt && (
    c.name.toLowerCase().includes(q) ||
    (c.book || '').toLowerCase().includes(q) ||
    (c.note || '').toLowerCase().includes(q)
  ));
  const points = read(K.points).filter(p => !p.deletedAt && (
    (p.content || '').toLowerCase().includes(q) ||
    (p.explanation || '').toLowerCase().includes(q)
  ));
  return { tasks, chapters, points };
}

// ============ 设置 ============
export function getSettings() {
  try { return JSON.parse(localStorage.getItem('kg_settings') || '{}'); }
  catch { return {}; }
}
export function updateSettings(patch) {
  const s = { ...getSettings(), ...patch };
  localStorage.setItem('kg_settings', JSON.stringify(s));
  return s;
}
// 侧边栏挂载配置 (默认错题本在顶部，倒计时在底部)
export function getSidebarConfig() {
  try {
    return JSON.parse(localStorage.getItem('kg_sidebar_config') || '{"errorBookPos":"top","countdownPos":"bottom","countdownSize":"medium"}');
  } catch { return {}; }
}
export function updateSidebarConfig(patch) {
  const cfg = { ...getSidebarConfig(), ...patch };
  localStorage.setItem('kg_sidebar_config', JSON.stringify(cfg));
}

// ============ 胶带 / 纸张 / 花样 ============
export function getTape(imageId) {
  try { return JSON.parse(localStorage.getItem(`kg_tape_${imageId}`) || '[]'); }
  catch { return []; }
}
export function saveTape(imageId, items) {
  try { localStorage.setItem(`kg_tape_${imageId}`, JSON.stringify(items)); return true; }
  catch (e) { console.error('胶带存储失败', e); return false; }
}

export function getPaper(imageId) {
  try { return JSON.parse(localStorage.getItem(`kg_paper_${imageId}`) || '[]'); }
  catch { return []; }
}
export function savePaper(imageId, items) {
  try { localStorage.setItem(`kg_paper_${imageId}`, JSON.stringify(items)); return true; }
  catch (e) { console.error('纸张存储失败', e); return false; }
}

export function deleteImageAssets(imageId) {
  localStorage.removeItem(`kg_tape_${imageId}`);
  localStorage.removeItem(`kg_paper_${imageId}`);
}

export function getPatterns() {
  try { return JSON.parse(localStorage.getItem('kg_patterns') || '[]'); }
  catch { return []; }
}
export function savePatterns(list) {
  localStorage.setItem('kg_patterns', JSON.stringify(list));
}
export function addPattern(pattern) {
  const list = getPatterns();
  list.push(pattern);
  localStorage.setItem('kg_patterns', JSON.stringify(list));
}
export function removePattern(id) {
  savePatterns(getPatterns().filter(p => p.id !== id));
}

// ============ 图片关联 ============
export function addImageToPoint(pointId, imageId) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === pointId);
  if (i < 0) return;
  if (!list[i].imageIds) list[i].imageIds = [];
  if (!list[i].imageIds.includes(imageId)) list[i].imageIds.push(imageId);
  list[i].updatedAt = now();
  write(K.points, list);
}

export function removeImageFromPoint(pointId, imageId) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === pointId);
  if (i < 0) return;

  const point = list[i];
  // 通过卡片的 taskId 反查所属文件夹名（chapters 用 taskId 绑定任务）
  const chapters = read(K.chapters);
  const folder = point.taskId ? chapters.find(c => c.taskId === point.taskId) : null;

  pushRecycle('image', {
    imageId,
    pointId,
    pointName: point.content || '未命名卡片',
    folderName: folder ? (folder.name || '未命名文件夹') : '根目录/未分类'
  });

  point.imageIds = (point.imageIds || []).filter(id => id !== imageId);
  point.updatedAt = now();
  write(K.points, list);
}

export function addCompositeToPoint(pointId, imageId) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === pointId);
  if (i < 0) return;
  if (!list[i].compositeImageIds) list[i].compositeImageIds = [];
  if (!list[i].compositeImageIds.includes(imageId)) list[i].compositeImageIds.push(imageId);
  list[i].updatedAt = now();
  write(K.points, list);
}
// ============ 附件 ============
export function addAttachment(entity, entityId, attachment) {
  const keyMap = { task: K.tasks, chapter: K.chapters, point: K.points };
  const key = keyMap[entity];
  if (!key) return;
  const list = read(key);
  const i = list.findIndex(x => x.id === entityId);
  if (i < 0) return;
  if (!list[i].attachments) list[i].attachments = [];
  list[i].attachments.push(attachment);
  list[i].updatedAt = now();
  write(key, list);
}

export function removeAttachment(entity, entityId, attachmentId) {
  const keyMap = { task: K.tasks, chapter: K.chapters, point: K.points };
  const key = keyMap[entity];
  if (!key) return;
  const list = read(key);
  const i = list.findIndex(x => x.id === entityId);
  if (i < 0) return;
  // 删除前先推入回收站（保留 storedFileId，不物理删，恢复时直接挂回原实体）
  const removed = (list[i].attachments || []).find(a => a.id === attachmentId);
  if (removed) pushRecycle('attachment', { entity, entityId, attachment: removed });
  list[i].attachments = (list[i].attachments || []).filter(a => a.id !== attachmentId);
  list[i].updatedAt = now();
  write(key, list);
}

export function getAttachments(entity, entityId) {
  const keyMap = { task: K.tasks, chapter: K.chapters, point: K.points };
  const key = keyMap[entity];
  if (!key) return [];
  const item = read(key).find(x => x.id === entityId);
  return item?.attachments || [];
}

// ============ 文字对象 ============
export function getTextItems(imageId) {
  try { return JSON.parse(localStorage.getItem(`kg_text_${imageId}`) || '[]'); }
  catch { return []; }
}
export function saveTextItems(imageId, items) {
  try { localStorage.setItem(`kg_text_${imageId}`, JSON.stringify(items)); return true; }
  catch { return false; }
}
export function deleteTextItems(imageId) {
  localStorage.removeItem(`kg_text_${imageId}`);
}

// ============ 图层顺序 ============
const LAYER_ORDER_KEY = 'kg_layer_order';

export function getLayerOrder() {
  try {
    const v = JSON.parse(localStorage.getItem(LAYER_ORDER_KEY) || 'null');
    if (Array.isArray(v) && v.length === 5) return v;
  } catch { }
  return ['base', 'paper', 'stroke', 'text', 'tape'];
}

export function saveLayerOrder(order) {
  try { localStorage.setItem(LAYER_ORDER_KEY, JSON.stringify(order)); return true; }
  catch { return false; }
}

export function mergePoints(sourceIds, targetId, dedupe = false, newName = null, sortMode = 'keep', mergeMode = 'concat', saveMode = 'overwrite', customExplanation = null) {
  const list = read(K.points);
  const target = list.find(p => p.id === targetId);
  if (!target) return;

  let finalTargetId = targetId;

  // 1. 克隆新卡片 (另存模式)
  if (saveMode === 'saveAs') {
    finalTargetId = uuid();
    const newTarget = JSON.parse(JSON.stringify(target));
    newTarget.id = finalTargetId;

    // 防重名
    let baseName = newName || target.content;
    let finalName = baseName;
    let counter = 1;
    while (list.some(p => p.content === finalName && !p.deletedAt)) {
      finalName = `${baseName} (${counter})`;
      counter++;
    }
    newTarget.content = finalName;
    newTarget.createdAt = now();
    newTarget.updatedAt = now();
    list.push(newTarget);
  } else {
    if (newName) target.content = newName;
  }

  const finalTarget = list.find(p => p.id === finalTargetId);

  // 2. 处理合并逻辑
  const selectedItems = sourceIds.map(id => list.find(p => p.id === id)).filter(Boolean);

  if (mergeMode === 'concat') {
    //直接使用用户在弹窗里编辑好的 `customExplanation`
    if (customExplanation !== null) {
      finalTarget.explanation = customExplanation;
    } else {
      // 兜底：如果没传，就按老逻辑拼接
      const allExplanations = [target.explanation, ...selectedItems.map(s => s.explanation)].filter(Boolean);
      finalTarget.explanation = allExplanations.join('<br><br>');
    }

    // 合并图片等其他附属数据
    const allImages = [target, ...selectedItems].flatMap(p => p.imageIds || []);
    finalTarget.imageIds = [...new Set(allImages)];

    finalTarget.difficulty = Math.max(target.difficulty || 5, ...selectedItems.map(s => s.difficulty || 5));
    finalTarget.reviewCount = [target, ...selectedItems].reduce((sum, p) => sum + (p.reviewCount || 0), 0);

    const allDates = [target, ...selectedItems].map(p => p.nextReviewAt).filter(Boolean).sort();
    if (allDates.length > 0) finalTarget.nextReviewAt = allDates[0];

  } else {
    // 关联模式
    if (!finalTarget.linkedPointIds) finalTarget.linkedPointIds = [];
    selectedItems.forEach(s => {
      if (!finalTarget.linkedPointIds.includes(s.id)) finalTarget.linkedPointIds.push(s.id);
    });
  }

  // 3. 清理源卡片 (如果选了覆盖)
  sourceIds.forEach(sid => {
    if (sid === targetId) return;
    const s = list.find(p => p.id === sid);
    if (!s) return;

    if (saveMode === 'overwrite') {
      s.deletedAt = now();
      pushRecycle('point', s);
    }
  });

  finalTarget.updatedAt = now();
  write(K.points, list);
}

// ============ 学习统计 ============
export function getStats() {
  const tasks = getTasks();
  const allChapters = tasks.flatMap(t => getChapters(t.id));
  // 两层：直接以"全量活知识点"统计，避免经由 chapter 链路漏掉直挂 taskId 的卡片
  const allPoints = read(K.points).filter(p => !p.deletedAt);
  const now = Date.now();
  const weekAgo = now - 7 * 86400000;

  // 本周复习数
  let weekReviews = 0;
  allPoints.forEach(p => {
    (p.reviewHistory || []).forEach(r => {
      if (new Date(r.at).getTime() >= weekAgo) weekReviews++;
    });
  });

  // 难度分布
  const diffDist = { low: 0, mid: 0, high: 0 };
  allPoints.forEach(p => {
    const d = p.difficulty || 5;
    if (d <= 3) diffDist.low++;
    else if (d <= 7) diffDist.mid++;
    else diffDist.high++;
  });

  // 掌握度（已背遍数）
  const mastered = allPoints.filter(p => p.reviewCount >= 3).length;
  const learning = allPoints.filter(p => p.reviewCount > 0 && p.reviewCount < 3).length;
  const newPoints = allPoints.filter(p => p.reviewCount === 0).length;

  // 每日复习数（最近 7 天）
  const dailyReviews = [];
  for (let i = 6; i >= 0; i--) {
    const dayStart = now - i * 86400000;
    const dayEnd = dayStart + 86400000;
    const d = new Date(dayStart);
    let count = 0;
    allPoints.forEach(p => {
      (p.reviewHistory || []).forEach(r => {
        const t = new Date(r.at).getTime();
        if (t >= dayStart && t < dayEnd) count++;
      });
    });
    dailyReviews.push({
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      count,
    });
  }

  return {
    totalPoints: allPoints.length,
    totalChapters: allChapters.length,
    totalTasks: tasks.length,
    weekReviews,
    diffDist,
    mastered,
    learning,
    newPoints,
    dailyReviews,
    streak: getStreak(),
    dueCount: getDuePoints().length,
    errorCount: allPoints.filter(p => p.isErrorProne).length,
  };
}

// ============ 考试倒计时 ============
export function getExamCountdown() {
  try {
    return JSON.parse(localStorage.getItem('kg_exam_countdown') || 'null');
  } catch { return null; }
}
export function saveExamCountdown(data) {
  localStorage.setItem('kg_exam_countdown', JSON.stringify(data));
}
export function clearExamCountdown() {
  localStorage.removeItem('kg_exam_countdown');
}

// ============ 错题统计 ============
export function getErrorStats(point) {
  const history = point.reviewHistory || [];
  const forgotCount = history.filter(r => r.rating === 'forgot').length;
  const totalCount = history.length;
  const errorRate = totalCount > 0 ? Math.round(forgotCount / totalCount * 100) : 0;
  return { forgotCount, totalCount, errorRate };
}

export function incrementErrorCount(pointId) {
  const list = read(K.points);
  const i = list.findIndex(p => p.id === pointId);
  if (i < 0) return;
  list[i].errorCount = (list[i].errorCount || 0) + 1;
  list[i].isErrorProne = true;
  list[i].updatedAt = now();
  write(K.points, list);
}

// ============ 标注模板 ============
const TEMPLATE_KEY = 'kg_annotator_templates';

export function getTemplates() {
  try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || '[]'); }
  catch { return []; }
}

export function saveTemplates(list) {
  localStorage.setItem(TEMPLATE_KEY, JSON.stringify(list));
}

export function addTemplate(template) {
  const list = getTemplates();
  list.push({ ...template, id: crypto.randomUUID(), createdAt: new Date().toISOString() });
  saveTemplates(list);
  return list;
}

export function deleteTemplate(id) {
  const list = getTemplates().filter(t => t.id !== id);
  saveTemplates(list);
  return list;
}

//支持跨级粘贴/复制的 Task（递归复制子文件夹）
export function copyTask(taskId, targetParentId = null) {
  const tasks = read(K.tasks);
  const chapters = read(K.chapters);
  const points = read(K.points);

  const task = tasks.find(t => t.id === taskId);
  if (!task) return false;

  // 内部递归：复制一个任务及其全部子孙文件夹
  function deepCopyTask(srcTaskId, destParentId) {
    const src = tasks.find(t => t.id === srcTaskId);
    if (!src) return null;

    const newId = uuid();
    // 顶层加"副本"后缀，子文件夹保持原名（父级已标识副本）
    const newName = srcTaskId === taskId ? `${src.name} (副本)` : src.name;
    const siblingCount = tasks.filter(x => !x.deletedAt && x.parentId === destParentId).length;
    const newT = { ...src, id: newId, name: newName, parentId: destParentId, order: siblingCount, createdAt: now(), updatedAt: now() };
    tasks.push(newT);

    // 复制该任务下的章节（旧三层兼容）
    const srcChapters = chapters.filter(c => c.taskId === srcTaskId && !c.deletedAt);
    const chMap = {};
    srcChapters.forEach(c => {
      const newCid = uuid();
      chMap[c.id] = newCid;
      chapters.push({ ...c, id: newCid, taskId: newId, createdAt: now(), updatedAt: now() });
    });

    // 复制该任务下的知识点（两层 + 旧三层兼容）
    const chIds = srcChapters.map(c => c.id);
    // 旧三层：经 chapter 归属的卡片
    points.filter(p => chIds.includes(p.chapterId) && !p.deletedAt).forEach(p => {
      const newCid = chMap[p.chapterId];
      points.push({ ...p, id: uuid(), taskId: newId, chapterId: newCid || undefined, createdAt: now(), updatedAt: now() });
    });
    // 两层：直挂 taskId 的卡片（排除已被上面复制的）
    points.filter(p => p.taskId === srcTaskId && !p.deletedAt && !(p.chapterId && chIds.includes(p.chapterId))).forEach(p => {
      points.push({ ...p, id: uuid(), taskId: newId, createdAt: now(), updatedAt: now() });
    });

    // 递归复制子文件夹
    const childTasks = tasks.filter(t => t.parentId === srcTaskId && !t.deletedAt);
    childTasks.forEach(child => deepCopyTask(child.id, newId));

    return newId;
  }

  deepCopyTask(taskId, targetParentId);

  write(K.tasks, tasks);
  write(K.chapters, chapters);
  write(K.points, points);
  return true;
}

// 章节已废弃：按「复制文件夹（含卡片）」处理，老调用方无需改动
export function copyChapter(chapterId) {
  return copyTask(chapterId, null);
}

export function pasteData(targetId = null) {
  const raw = localStorage.getItem('kg_clipboard_copy');
  if (!raw) return { success: false, msg: '剪贴板为空' };
  const data = JSON.parse(raw);

  const tasks = read(K.tasks);
  const chapters = read(K.chapters);
  const points = read(K.points);

  if (data.type === 'task') {
    // 粘贴任务
    const newTaskId = uuid();
    const newTask = { ...data.task, id: newTaskId, name: `${data.task.name} (副本)`, order: tasks.length, createdAt: now(), updatedAt: now() };
    tasks.push(newTask);

    // 重建章节和知识点
    const chapterMap = {};
    data.chapters.forEach(c => {
      const newCid = uuid();
      chapterMap[c.id] = newCid;
      chapters.push({ ...c, id: newCid, taskId: newTaskId, createdAt: now(), updatedAt: now() });
    });

    data.points.forEach(p => {
      const newCid = chapterMap[p.chapterId];
      if (newCid) {
        points.push({ ...p, id: uuid(), chapterId: newCid, createdAt: now(), updatedAt: now() });
      }
    });

    write(K.tasks, tasks);
    write(K.chapters, chapters);
    write(K.points, points);
    return { success: true, msg: '任务已粘贴（含子内容）' };
  }

  if (data.type === 'chapter') {
    // 旧剪贴板里的「章节」：按子文件夹粘贴（章节层已废弃，不再写 kg_chapters）
    let finalParentId = targetId;
    if (!finalParentId) {
      const origParent = data.chapter.taskId;
      finalParentId = tasks.some(t => t.id === origParent && !t.deletedAt) ? origParent : null;
    }

    const newFolderId = uuid();
    tasks.push({
      id: newFolderId,
      name: `${data.chapter.name || '未命名文件夹'} (副本)`,
      parentId: finalParentId,
      imageIds: [], pdfFiles: [], attachments: [],
      order: tasks.filter(t => !t.deletedAt && (t.parentId || null) === (finalParentId || null)).length,
      createdAt: now(), updatedAt: now(),
    });

    data.points.forEach(p => {
      points.push({ ...p, id: uuid(), taskId: newFolderId, chapterId: newFolderId, createdAt: now(), updatedAt: now() });
    });

    write(K.tasks, tasks);
    write(K.points, points);
    return { success: true, msg: '文件夹已粘贴（含卡片）' };
  }

  return { success: false, msg: '未知的数据类型' };
}

// ============ 垃圾清理引擎 ============
export async function cleanOrphanImages() {
  if (window.__importing) return 0;   // 导入期间冻结清理，防止图片被当孤儿删
  try {
    const { dbAll, dbDelete } = await import('./db.js'); // 动态引入避免循环依赖

    // 1. 获取所有有效的知识点
    const points = read(K.points).filter(p => !p.deletedAt);
    const activeImageIds = new Set();
    const activePdfIds = new Set();

    points.forEach(p => {
      if (p.imageIds) p.imageIds.forEach(id => activeImageIds.add(id));
      if (p.pdfFiles) p.pdfFiles.forEach(f => activePdfIds.add(f.id));
    });

    // 回收站里待恢复的图片，删除其 blob 前必须保护，否则恢复会指向已丢失的数据
    const recycle = read(K.recycle);
    recycle.forEach(r => {
      if (r.type === 'image' && r.payload && r.payload.imageId) activeImageIds.add(r.payload.imageId);
    });

    // 2. 扫描 IndexedDB 里的 images
    const allImages = await dbAll('images');
    let deletedCount = 0;

    for (const img of allImages) {
      // 如果是 PDF 占位图，根据 pdfId 校验；如果是普通图片，根据 id 校验
      const isPdf = img.type === 'pdf_placeholder';
      const isActive = isPdf ? activePdfIds.has(img.pdfId) : activeImageIds.has(img.id);

      if (!isActive) {
        await dbDelete('images', img.id);
        if (isPdf && img.pdfId) {
          await dbDelete('pdfs', img.pdfId); // 顺便把真实的 PDF 文件也删了
        }
        // 顺便清理关联的胶带和纸张本地存储
        localStorage.removeItem(`kg_tape_${img.id}`);
        localStorage.removeItem(`kg_paper_${img.id}`);
        localStorage.removeItem(`kg_text_${img.id}`);
        deletedCount++;
      }
    }

    // 扫描 IndexedDB 里的附件 storedFileId：被活实体引用或在回收站里的保留，其余物理删除
    const activeStoredIds = new Set();
    [...read(K.tasks), ...read(K.chapters), ...read(K.points)].filter(x => !x.deletedAt).forEach(ent => {
      (ent.attachments || []).forEach(a => { if (a.storedFileId) activeStoredIds.add(a.storedFileId); });
    });
    recycle.forEach(r => {
      if (r.type === 'attachment' && r.payload && r.payload.attachment && r.payload.attachment.storedFileId) activeStoredIds.add(r.payload.attachment.storedFileId);
    });
    let allAttachments = [];
    try { allAttachments = await dbAll('attachments'); } catch (_) { allAttachments = []; }
    for (const att of allAttachments) {
      if (!activeStoredIds.has(att.id)) {
        await dbDelete('attachments', att.id);
        deletedCount++;
      }
    }

    return deletedCount;
  } catch (e) {
    console.error('清理垃圾图片失败:', e);
    return 0;
  }
}

// 一次性迁移：把旧三层"只挂 chapterId"的卡片归一成权威 taskId
export function normalizePointOwnership() {
  const points = read(K.points);
  const chapters = read(K.chapters);
  const chMap = new Map(chapters.map(c => [c.id, c.taskId]));

  let migrated = 0;
  points.forEach(p => {
    if (!p.taskId && p.chapterId && chMap.has(p.chapterId)) {
      p.taskId = chMap.get(p.chapterId);
      delete p.chapterId;
      p.updatedAt = now();
      migrated++;
    }
  });

  write(K.points, points);
  return migrated;
}

// ============ 文件夹级 PDF：直接挂在文件夹下，不建卡片 ============
// 存储：kg_folder_pdfs = [{ id, pdfId, folderId, name, pages, order, createdAt, updatedAt }]
// 真正的文件体在 IndexedDB 的 pdfs 表（pdfId 指向它）。
export function getFolderPdfs(folderId) {
  const list = read(K.folderPdfs).filter(x => !x.deletedAt);
  const scoped = folderId === undefined ? list : list.filter(x => x.folderId === folderId);
  return scoped.sort((a, b) => (a.order || 0) - (b.order || 0));
}

export function getFolderPdf(id) {
  return read(K.folderPdfs).find(x => x.id === id && !x.deletedAt) || null;
}

export function addFolderPdf(patch) {
  const list = read(K.folderPdfs);
  const folderId = patch.folderId || null;
  const rec = {
    id: uuid(),
    pdfId: patch.pdfId,
    folderId,
    name: patch.name || '未命名 PDF',
    pages: patch.pages || 0,
    order: list.filter(x => x.folderId === folderId && !x.deletedAt).length,
    createdAt: now(),
    updatedAt: now(),
  };
  list.push(rec);
  write(K.folderPdfs, list);
  return rec;
}

export function updateFolderPdf(id, patch) {
  const list = read(K.folderPdfs);
  const rec = list.find(x => x.id === id);
  if (!rec) return null;
  Object.assign(rec, patch, { updatedAt: now() });
  write(K.folderPdfs, list);
  return rec;
}

// 软删除：保留回收站语义，便于以后恢复
export function removeFolderPdf(id) {
  const list = read(K.folderPdfs);
  const rec = list.find(x => x.id === id);
  if (!rec) return false;
  rec.deletedAt = now();
  write(K.folderPdfs, list);
  return true;
}

// 删除 PDF：从文件夹摘掉，同时进回收站（30 天内可还原）。
// 文件本体仍在 IndexedDB，只有「回收站里彻底删除 / 清空 / 过期清理」时才真删。
export function deleteFolderPdf(id) {
  const list = read(K.folderPdfs);
  const i = list.findIndex(x => x.id === id && !x.deletedAt);
  if (i < 0) return false;
  const rec = list[i];
  const folder = read(K.tasks).find(t => t.id === rec.folderId);

  pushRecycle('pdf', {
    ...rec,
    folderName: folder ? (folder.name || '') : '',
    pdfName: rec.name || ''
  });

  list.splice(i, 1);
  write(K.folderPdfs, list);
  return true;
}

// ============ 归属校验：只认「有效文件夹」，章节层已废弃 ============
// 旧版会把文件夹 ID 转成章节 ID 甚至自动新建章节，正是"卡片建成却消失"的根源。
// 现在只做校验：是有效（未删除）文件夹就原样返回，否则 null 交给调用方兜底。
export function getValidChapterId(folderId) {
  if (!folderId) return null;
  const t = getTask(folderId);
  return (t && !t.deletedAt) ? folderId : null;
}

// 挂载到全局，供非模块环境调用
window.getValidChapterId = getValidChapterId;
