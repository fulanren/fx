// src/utils/quizStore.js
// 刷题中心数据层：题库（卡片来源 + 手动录入）、练习记录、收藏、掌握度、出题设置、统计。
// 全部走 localStorage，键统一 kg_quiz_*，与卡片主库（kg_points）解耦：
// 卡片来源的题目只存 cardId 引用，正文/解析读取时动态取卡片，避免重复和过期。

const K = {
  questions: 'kg_quiz_questions',   // 手动录入的题目
  folders: 'kg_quiz_folders',       // 分类树 [{id,name,parentId}]，可无限嵌套
  records: 'kg_quiz_records',       // 每次作答记录
  sessions: 'kg_quiz_sessions',     // 每组练习会话
  favorites: 'kg_quiz_favorites',   // 收藏的题目 ID
  favoriteAt: 'kg_quiz_favorite_at', // 收藏时间 { [questionId]: ISO }
  mastery: 'kg_quiz_mastery',       // 题目掌握度
  settings: 'kg_quiz_settings',     // 出题设置
  progress: 'kg_quiz_progress',     // 未完成练习的进度（退出/刷新后可继续）
  wrongOrganizedAt: 'kg_quiz_wrong_organized_at', // 上次整理错题的时间（答对自动移出 / 手动移出时更新）
  types: 'kg_quiz_types',           // 自定义题型 [{id,label,createdAt,optionCount}]（内置题型固定，自定义全局联动）
  typeOrder: 'kg_quiz_type_order',  // 题型显示顺序（内置 + 自定义 id 数组，可上下调整）
  batchFieldOrder: 'kg_quiz_batch_field_order', // 批量录入「纳入字段」顺序（options / 字段 key / extra:<题型id>，全部字段可上下调整）
  searchHistory: 'kg_quiz_search_history',  // 搜索历史词（题库搜索 + 出题关键词共用）
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (e) { return fallback; }
}
function write(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; }
  catch (e) { console.warn('[quizStore] 写盘失败', e); return false; }
}

// ---------- 回收站（刷题中心模块） ----------
// 删除的题目 / 分类 / 收藏进回收站（kg_recycle_bin，type=quiz），30 天内可恢复
function cleanStem(q, fallback = '未命名') {
  const t = String((q && q.stem) || fallback || '').replace(/\s+/g, ' ').trim();
  return t.slice(0, 60) || '未命名';
}
function pushQuizRecycle(payload) {
  try {
    if (_store && typeof _store.pushRecycle === 'function') _store.pushRecycle('quiz', payload);
  } catch (e) { console.warn('[quizStore] 写入回收站失败', e); }
}

// ---------- 题目 ID ----------
export const cardQuestionId = (cardId) => `card:${cardId}`;
export const isCardQuestion = (id) => typeof id === 'string' && id.startsWith('card:');

// ---------- 手动题目 ----------
export function getManualQuestions() {
  const arr = read(K.questions, []);
  return Array.isArray(arr) ? arr : [];
}

export function getQuestion(id) {
  if (!id) return null;
  if (isCardQuestion(id)) return null; // 卡片题由 getCardQuestion 提供
  return getManualQuestions().find(q => q.id === id) || null;
}

export function saveQuestion(q) {
  const list = getManualQuestions();
  const now = new Date().toISOString();
  const next = { ...q };
  if (!next.id) next.id = 'q_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  next.createdAt = next.createdAt || now;
  next.updatedAt = now;
  const i = list.findIndex(x => x.id === next.id);
  if (i >= 0) list[i] = next; else list.push(next);
  write(K.questions, list);
  return next;
}

// 批量写入：一次读、一次写，避免逐题 saveQuestion 反复序列化整张题库
export function saveQuestions(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const all = getManualQuestions();
  const now = new Date().toISOString();
  const added = list.map((q, i) => {
    const next = { ...q };
    if (!next.id) next.id = 'q_' + Date.now().toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6);
    next.createdAt = next.createdAt || now;
    next.updatedAt = now;
    all.push(next);
    return next;
  });
  write(K.questions, all);
  return added;
}

export function deleteQuestion(id) {
  const q = getQuestion(id);
  const wasFav = getFavorites().includes(id);
  const m0 = read(K.mastery, {});
  const records = getRecords().filter(r => r.questionId === id);
  if (q) {
    pushQuizRecycle({
      kind: 'question', name: cleanStem(q), questionId: id,
      question: JSON.parse(JSON.stringify(q)),
      favorite: wasFav, favoriteAt: getFavoriteAt(id),
      mastery: m0[id] ? JSON.parse(JSON.stringify(m0[id])) : null,
      records: JSON.parse(JSON.stringify(records)),
      folderName: q.folderName || '',
    });
  }
  write(K.questions, getManualQuestions().filter(q => q.id !== id));
  // 同时清掉收藏/掌握度/记录，避免残留（快照已保存在回收站）
  removeFavorite(id);
  const m = read(K.mastery, {});
  if (m[id]) { delete m[id]; write(K.mastery, m); }
  const recs = getRecords().filter(r => r.questionId !== id);
  write(K.records, recs);
}

/**
 * 批量删除题目，并把「删空了的分类」一并删除：
 * - 若某分类（含子孙）在本次删除后不再有任何题目，则整个分类连同里面的题目打包成一个
 *   kind:'folder' 回收站条目（deletedWithQuestions=true，questions 里带完整题目快照），
 *   回收站里显示成「整个文件夹」而不是逐题平铺；恢复时文件夹与题目一起回来。
 * - 未删空的分类，其题目照常逐题进回收站，分类保留。
 */
export function deleteQuestionsSmart(ids) {
  const uniq = [...new Set((ids || []).filter(Boolean))];
  const all = getManualQuestions();
  const picked = all.filter(q => uniq.includes(q.id));
  if (!picked.length) return { questions: 0, folders: 0 };
  const rest = all.filter(q => !uniq.includes(q.id));
  const folders = getFolders();
  const m0 = read(K.mastery, {});
  const favs = getFavorites();
  const favAt = getAllFavoriteAt();
  const recs = getRecords();

  // 按「家族根」聚合：父子分类一起删空时只生成一个文件夹条目，家族内所有题目一起进快照
  const rootOf = (fid) => {
    let cur = folders.find(f => f.id === fid), guard = 0;
    while (cur && cur.parentId && guard++ < 50) {
      const parent = folders.find(f => f.id === cur.parentId);
      if (!parent) break;
      cur = parent;
    }
    return cur ? cur.id : fid;
  };
  const families = new Map(); // rootId -> { fam:Set, empty:boolean }
  picked.forEach(q => {
    if (!q.folderId) return;
    const root = rootOf(q.folderId);
    if (!families.has(root)) families.set(root, { fam: folderWithDescendants(root), empty: true });
  });
  families.forEach(f => { if (rest.some(q => f.fam.has(q.folderId))) f.empty = false; });

  const packedIds = new Set();
  const doomedFolders = new Set();
  families.forEach((f, root) => {
    if (!f.empty) return;
    const fsnap = folders.filter(x => f.fam.has(x.id));
    const topNames = fsnap.filter(x => !x.parentId || !f.fam.has(x.parentId)).map(x => x.name).filter(Boolean);
    const rootNode = folders.find(x => x.id === root);
    const group = picked.filter(q => q.folderId && f.fam.has(q.folderId));
    pushQuizRecycle({
      kind: 'folder', name: topNames.length > 1 ? `${topNames[0]} 等 ${topNames.length} 个分类` : (topNames[0] || (rootNode && rootNode.name) || '分类'),
      deletedWithQuestions: true,
      folders: JSON.parse(JSON.stringify(fsnap)),
      questions: group.map(q => ({
        id: q.id, folderId: q.folderId, folderName: q.folderName || '',
        question: JSON.parse(JSON.stringify(q)),
        favorite: favs.includes(q.id), favoriteAt: favAt[q.id] || '',
        mastery: m0[q.id] ? JSON.parse(JSON.stringify(m0[q.id])) : null,
        records: JSON.parse(JSON.stringify(recs.filter(r => r.questionId === q.id))),
      })),
      folderName: topNames.join('、'),
    });
    group.forEach(q => packedIds.add(q.id));
    f.fam.forEach(id => doomedFolders.add(id));
  });

  // 未随分类打包的题目：逐题进回收站
  picked.filter(q => !packedIds.has(q.id)).forEach(q => {
    pushQuizRecycle({
      kind: 'question', name: cleanStem(q), questionId: q.id,
      question: JSON.parse(JSON.stringify(q)),
      favorite: favs.includes(q.id), favoriteAt: favAt[q.id] || '',
      mastery: m0[q.id] ? JSON.parse(JSON.stringify(m0[q.id])) : null,
      records: JSON.parse(JSON.stringify(recs.filter(r => r.questionId === q.id))),
      folderName: q.folderName || '',
    });
  });

  // 删除题目本体 + 收藏/掌握度/记录快照
  write(K.questions, rest);
  picked.forEach(q => {
    if (favs.includes(q.id)) removeFavorite(q.id);
    if (m0[q.id]) delete m0[q.id];
  });
  write(K.mastery, m0);
  const delIds = new Set(uniq);
  write(K.records, recs.filter(r => !delIds.has(r.questionId)));
  if (doomedFolders.size) writeFolders(folders.filter(f => !doomedFolders.has(f.id)));
  return { questions: picked.length, folders: doomedFolders.size };
}

/**
 * 清理「被删空」的历史分类：分类下没有任何题目（含子孙），且回收站里存在引用该分类名的
 * 刷题中心条目（说明它是被删空的，而不是用户新建的空分类），则把分类一并删除并写入回收站。
 */
export function cleanEmptiedFolders() {
  const folders = getFolders();
  if (!folders.length) return 0;
  const qs = getManualQuestions();
  const used = new Set(qs.map(q => q.folderId).filter(Boolean));
  // 有子分类的分类不能算空壳（保留结构）
  const hasChild = new Set(folders.filter(f => f.parentId).map(f => f.parentId));
  // 回收站里出现过的刷题中心分类名
  let recycledNames = new Set();
  try {
    if (_store && typeof _store.getRecycleBin === 'function') {
      (_store.getRecycleBin() || []).forEach(it => {
        const p = it && it.payload;
        if (!p || it.type !== 'quiz') return;
        if (p.folderName) p.folderName.split('、').forEach(n => recycledNames.add(n.trim()));
        if (p.name && (p.kind === 'folder' || p.kind === 'question')) recycledNames.add(String(p.name).trim());
      });
    }
  } catch (_) { }
  const doomed = folders.filter(f => !used.has(f.id) && !hasChild.has(f.id) && recycledNames.has(f.name));
  if (!doomed.length) return 0;
  const doomedIds = new Set(doomed.map(f => f.id));
  pushQuizRecycle({
    kind: 'folder', name: doomed.length > 1 ? `${doomed[0].name} 等 ${doomed.length} 个分类` : doomed[0].name,
    folders: JSON.parse(JSON.stringify(doomed)), questions: [], folderName: doomed.map(f => f.name).join('、'),
  });
  writeFolders(folders.filter(f => !doomedIds.has(f.id)));
  return doomed.length;
}

// ---------- 分类树（无限嵌套） ----------
// 节点：{ id, name, parentId }；parentId 为 null 表示顶层。
// 题目用 folderId 指向节点；旧数据只有 folderName 时按名称懒迁移成节点。
export function getFolders() {
  const arr = read(K.folders, []);
  return Array.isArray(arr) ? arr : [];
}

function writeFolders(list) { write(K.folders, list); }

// 懒迁移：把题目里出现过的 folderName 建成顶层分类，并回填 folderId
export function ensureFoldersFromQuestions() {
  const folders = getFolders();
  const byName = new Map(folders.filter(f => !f.parentId).map(f => [f.name, f.id]));
  const qs = getManualQuestions();
  let dirtyF = false, dirtyQ = false;
  qs.forEach(q => {
    if (q.folderId) {
      if (!folders.some(f => f.id === q.folderId)) { q.folderId = null; dirtyQ = true; }
      return;
    }
    const name = (q.folderName || '').trim();
    if (!name) return;
    if (!byName.has(name)) {
      const id = 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      folders.push({ id, name, parentId: null });
      byName.set(name, id); dirtyF = true;
    }
    q.folderId = byName.get(name); dirtyQ = true;
  });
  if (dirtyF) writeFolders(folders);
  if (dirtyQ) write(K.questions, qs);
  return folders;
}

export function saveFolder(folder) {
  const list = getFolders();
  const now = new Date().toISOString();
  const next = { ...folder };
  if (!next.id) next.id = 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  next.name = (next.name || '未命名分类').trim();
  next.parentId = next.parentId || null;
  next.createdAt = next.createdAt || now;
  const i = list.findIndex(x => x.id === next.id);
  if (i >= 0) list[i] = next; else list.push(next);
  writeFolders(list);
  return next;
}

export function renameFolder(id, name) {
  const list = getFolders();
  const f = list.find(x => x.id === id);
  if (!f) return null;
  f.name = (name || '').trim() || f.name;
  writeFolders(list);
  // 同步题目里冗余的 folderName
  const qs = getManualQuestions();
  let dirty = false;
  qs.forEach(q => { if (q.folderId === id && q.folderName !== f.name) { q.folderName = f.name; dirty = true; } });
  if (dirty) write(K.questions, qs);
  return f;
}

function collectDoomedFolders(ids) {
  const list = getFolders();
  const doomed = new Set();
  ids.forEach(id => {
    if (!id) return;
    doomed.add(id);
    let changed = true;
    while (changed) {
      changed = false;
      list.forEach(f => { if (f.parentId && doomed.has(f.parentId) && !doomed.has(f.id)) { doomed.add(f.id); changed = true; } });
    }
  });
  return { doomed, list };
}

// 删除分类前把分类及受影响题目快照推进回收站
function pushFolderDeletionRecycle(doomed, list) {
  const doomedFolders = list.filter(f => doomed.has(f.id));
  if (!doomedFolders.length) return;
  const affected = getManualQuestions()
    .filter(q => doomed.has(q.folderId))
    .map(q => ({ id: q.id, folderId: q.folderId, folderName: q.folderName || '' }));
  const topNames = doomedFolders.filter(f => !f.parentId || !doomed.has(f.parentId)).map(f => f.name).filter(Boolean);
  const name = topNames.length > 1 ? `${topNames[0]} 等 ${topNames.length} 个分类` : (topNames[0] || doomedFolders[0].name || '分类');
  pushQuizRecycle({
    kind: 'folder', name,
    folders: JSON.parse(JSON.stringify(doomedFolders)),
    questions: affected,
    folderName: topNames.join('、'),
  });
}

// 删除分类：子孙一并删除；其上题目移到未分类（folderId/folderName 清空）；进回收站可恢复
export function deleteFolder(id) {
  const { doomed, list } = collectDoomedFolders([id]);
  if (!doomed.size) return 0;
  pushFolderDeletionRecycle(doomed, list);
  writeFolders(list.filter(f => !doomed.has(f.id)));
  const qs = getManualQuestions();
  let dirty = false;
  qs.forEach(q => { if (doomed.has(q.folderId)) { q.folderId = null; q.folderName = ''; dirty = true; } });
  if (dirty) write(K.questions, qs);
  return doomed.size;
}

// 取某节点的全部后代 id（含自身）
export function folderWithDescendants(id) {
  const list = getFolders();
  const set = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    list.forEach(f => { if (f.parentId && set.has(f.parentId) && !set.has(f.id)) { set.add(f.id); changed = true; } });
  }
  return set;
}

// 从根到该节点的名称路径
export function folderPath(id) {
  const list = getFolders();
  const byId = new Map(list.map(f => [f.id, f]));
  const parts = [];
  let cur = byId.get(id), guard = 0;
  while (cur && guard++ < 100) { parts.unshift(cur.name); cur = cur.parentId ? byId.get(cur.parentId) : null; }
  return parts;
}

// 分类下的题目（默认含子分类）
export function getQuestionsInFolder(folderId, includeDescendants = true) {
  const ids = includeDescendants ? folderWithDescendants(folderId) : new Set([folderId]);
  return getManualQuestions().filter(q => ids.has(q.folderId));
}

// 取未分类题目
export function getUnfiledQuestions() {
  return getManualQuestions().filter(q => !q.folderId);
}

// 把题目移动到指定分类（folderId 为 null 表示未分类）
export function moveQuestionToFolder(questionId, folderId) {
  const qs = getManualQuestions();
  const q = qs.find(x => x.id === questionId);
  if (!q) return false;
  q.folderId = folderId || null;
  const f = folderId ? getFolders().find(x => x.id === folderId) : null;
  q.folderName = f ? f.name : '';
  write(K.questions, qs);
  return true;
}

// 移动分类到新的上级（防止移到自身或自身后代）
export function moveFolder(id, newParentId) {
  if (newParentId === id) return false;
  if (newParentId && folderWithDescendants(id).has(newParentId)) return false;
  const list = getFolders();
  const f = list.find(x => x.id === id);
  if (!f) return false;
  f.parentId = newParentId || null;
  writeFolders(list);
  return true;
}

// 批量合并分类到目标：源分类自身的题目改挂目标，源分类的直接子分类改挂目标，源分类节点删除。
// 若多个源存在父子关系，只处理最上层，子级会随父级一起改挂，避免重复。
export function mergeFolders(sourceIds, targetId) {
  const list = getFolders();
  const target = targetId ? list.find(f => f.id === targetId) : null;
  const set = new Set(sourceIds.filter(id => id && id !== targetId && list.some(f => f.id === id)));
  if (!set.size) return 0;
  const effective = [...set].filter(id => {
    let cur = list.find(f => f.id === id);
    while (cur && cur.parentId) {
      if (set.has(cur.parentId)) return false;
      cur = list.find(f => f.id === cur.parentId);
    }
    return true;
  });
  if (!effective.length) return 0;
  const eff = new Set(effective);
  const qs = getManualQuestions();
  let dirtyQ = false;
  qs.forEach(q => {
    if (eff.has(q.folderId)) { q.folderId = targetId || null; q.folderName = target ? target.name : ''; dirtyQ = true; }
  });
  list.forEach(f => { if (eff.has(f.parentId)) f.parentId = targetId || null; });
  writeFolders(list.filter(f => !eff.has(f.id)));
  if (dirtyQ) write(K.questions, qs);
  return effective.length;
}

// 批量删除分类（含各自子孙），其中题目移到未分类
export function deleteFolders(ids) {
  const { doomed, list } = collectDoomedFolders(ids);
  if (!doomed.size) return 0;
  pushFolderDeletionRecycle(doomed, list);
  writeFolders(list.filter(f => !doomed.has(f.id)));
  const qs = getManualQuestions();
  let dirty = false;
  qs.forEach(q => { if (doomed.has(q.folderId)) { q.folderId = null; q.folderName = ''; dirty = true; } });
  if (dirty) write(K.questions, qs);
  return doomed.size;
}

// 批量移动分类到新上级；会跳过目标为自身或自身后代的情况
export function moveFolders(ids, parentId) {
  const list = getFolders();
  let n = 0;
  ids.forEach(id => {
    if (!id || id === parentId) return;
    if (parentId && folderWithDescendants(id).has(parentId)) return;
    const f = list.find(x => x.id === id);
    if (!f) return;
    f.parentId = parentId || null;
    n++;
  });
  if (n) writeFolders(list);
  return n;
}

// ---------- 卡片题目（动态取正文） ----------
// 需要外部注入 store 模块，避免循环依赖
let _store = null;
export function bindStore(store) { _store = store; }

function taskNameOf(id, tasks) {
  const t = tasks.find(x => x.id === id);
  return t ? (t.name || '未命名文件夹') : '未分类';
}

export function getCardQuestion(cardId) {
  if (!_store) return null;
  const p = _store.getPoint(cardId);
  if (!p || p.deletedAt) return null;
  const tasks = _store.getTasks();
  const fid = p.taskId || p.chapterId || null;
  return {
    id: cardQuestionId(cardId),
    source: 'card',
    cardId,
    folderId: fid,
    folderName: taskNameOf(fid, tasks),
    type: 'essay',
    stem: stripHtml(p.content || ''),
    stemHtml: p.content || '',            // 保留卡片正文的格式与图片（data-img-id）
    options: [],
    answer: stripHtml(p.explanation || ''),
    answerHtml: p.explanation || '',
    analysis: stripHtml(p.explanation || ''),
    analysisHtml: p.explanation || '',
    points: [],
    sourceName: '',
    year: new Date(p.createdAt || Date.now()).getFullYear(),
    difficulty: clampDifficulty(p.difficulty),
    correctRate: 0,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------- 汇总题库 ----------
// opts: { folderId, source:'card'|'manual', includeCards:true }
export function getAllQuestions(opts = {}) {
  const { folderId, source, includeCards = true } = opts;
  let list = getManualQuestions().slice();

  if (includeCards && source !== 'manual' && _store) {
    const cards = _store.getPoints(); // 全部未删除卡片
    cards.forEach(p => {
      const q = getCardQuestion(p.id);
      if (q) list.push(q);
    });
  }

  if (source === 'card') list = list.filter(q => q.source === 'card');
  if (folderId != null) list = list.filter(q => (q.folderId || null) === folderId);
  return list;
}

// 按文件夹分组（练习首页用）
export function getGroups() {
  const groups = new Map();
  getAllQuestions().forEach(q => {
    const key = q.folderId || '__none__';
    if (!groups.has(key)) groups.set(key, { id: key, name: q.folderName || '未分类', total: 0 });
    groups.get(key).total++;
  });
  return Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

// ---------- 收藏 ----------
export function getFavorites() {
  const arr = read(K.favorites, []);
  return Array.isArray(arr) ? arr : [];
}
export function isFavorite(id) { return getFavorites().includes(id); }
export function getAllFavoriteAt() {
  const m = read(K.favoriteAt, {});
  const fm = m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  // 老数据只有收藏 ID：首次读取时补一个当前时间，之后保持稳定
  let dirty = false;
  const nowIso = new Date().toISOString();
  getFavorites().forEach(id => { if (!fm[id]) { fm[id] = nowIso; dirty = true; } });
  if (dirty) write(K.favoriteAt, fm);
  return fm;
}
export function getFavoriteAt(id) { return getAllFavoriteAt()[id] || ''; }
export function toggleFavorite(id) {
  const arr = getFavorites();
  const i = arr.indexOf(id);
  const fm = getAllFavoriteAt();
  if (i >= 0) { arr.splice(i, 1); delete fm[id]; }
  else { arr.push(id); fm[id] = new Date().toISOString(); }
  write(K.favorites, arr);
  write(K.favoriteAt, fm);
  return i < 0;
}
export function removeFavorite(id, opts = {}) {
  const arr = getFavorites();
  const fm = getAllFavoriteAt();
  const favAt = fm[id] || '';
  write(K.favorites, arr.filter(x => x !== id));
  if (fm[id]) { delete fm[id]; write(K.favoriteAt, fm); }
  if (opts.toRecycle) {
    const q = opts.question || null;
    pushQuizRecycle({
      kind: 'fav', name: cleanStem(q, String(id || '未命名')), questionId: id,
      favorites: [id], folderName: (q && q.folderName) || '',
      favoriteAt: favAt,
    });
  }
}

// ---------- 掌握度 ----------
export function getMastery(id) {
  const m = read(K.mastery, {});
  return m[id] || { correctCount: 0, wrongCount: 0, lastCorrect: null, lastAt: null, streak: 0 };
}
export function getAllMastery() { return read(K.mastery, {}); }
export function updateMastery(id, correct) {
  const m = read(K.mastery, {});
  const prev = m[id] || { correctCount: 0, wrongCount: 0, lastCorrect: null, lastAt: null, streak: 0 };
  const nowIso = new Date().toISOString();
  const autoRemove = getSettings().wrongAutoRemove !== false;
  const wasWrongInBook = isWrongMastery(prev, autoRemove);
  const next = {
    ...prev,
    correctCount: prev.correctCount + (correct ? 1 : 0),
    wrongCount: prev.wrongCount + (correct ? 0 : 1),
    lastCorrect: correct,
    lastAt: nowIso,
    streak: correct ? (prev.streak || 0) + 1 : 0,
  };
  if (correct) {
    next.lastWrongAt = prev.lastWrongAt || null;
  } else {
    // 再次答错：记录答错时间，并清除「已手动移出错题本」标记，重新回到错题本
    next.lastWrongAt = nowIso;
    next.wrongCleared = false;
  }
  m[id] = next;
  write(K.mastery, m);
  if (correct && wasWrongInBook && autoRemove) touchWrongOrganized();
  return next;
}

// ---------- 错题移除方式 ----------
// 设置 wrongAutoRemove（默认 true）：答对后是否自动移出错题本。
//  - true ：答对后 lastCorrect=true → 不再出现在错题本（再次答错会回来）
//  - false：答对后仍保留在错题本，需在错题行点「移出」手动移除（wrongCleared=true）
// 手动移出只打标记、保留错/对次数统计；之后再次答错会自动恢复进错题本。
export function isWrongMastery(x, auto = getSettings().wrongAutoRemove !== false) {
  if (!x || !(x.wrongCount > 0)) return false;
  if (x.wrongCleared) return false;
  if (auto && x.lastCorrect === true) return false;
  return true;
}

export function isWrongQuestion(id) {
  const m = getAllMastery();
  return isWrongMastery(m[id], getSettings().wrongAutoRemove !== false);
}

export function removeWrongQuestion(id) {
  const m = read(K.mastery, {});
  const prev = m[id];
  if (!prev || !(prev.wrongCount > 0)) return false;
  m[id] = { ...prev, wrongCleared: true };
  write(K.mastery, m);
  touchWrongOrganized();
  return true;
}

// 上次整理错题的时间：移出错题本（手动/自动）时更新；老数据回退到最近一次答对时间
export function touchWrongOrganized() {
  write(K.wrongOrganizedAt, new Date().toISOString());
}
export function getWrongOrganizedAt() {
  const v = read(K.wrongOrganizedAt, '');
  if (v) return v;
  // 兼容旧数据：取掌握度里最近一次「答对」的时间
  let latest = '';
  const m = read(K.mastery, {});
  Object.keys(m || {}).forEach(id => {
    const x = m[id];
    if (x && x.lastCorrect === true && x.lastAt && (!latest || String(x.lastAt) > latest)) latest = x.lastAt;
  });
  return latest || '';
}

// 各题最近一次答错时间（老数据没有 lastWrongAt 时从作答记录回溯）
export function getWrongAtMap() {
  const m = getAllMastery();
  const out = {};
  Object.keys(m).forEach(id => { if (m[id] && m[id].lastWrongAt) out[id] = m[id].lastWrongAt; });
  getRecords().forEach(r => {
    if (!r || r.correct !== false || !r.questionId || !r.at) return;
    if (!out[r.questionId] || String(r.at) > String(out[r.questionId])) out[r.questionId] = r.at;
  });
  return out;
}

// ---------- 未完成练习进度 ----------
export function getProgress() {
  const p = read(K.progress, null);
  if (!p || typeof p !== 'object' || !Array.isArray(p.questionIds) || !p.questionIds.length) return null;
  return p;
}
export function saveProgress(p) {
  if (!p) { try { localStorage.removeItem(K.progress); } catch (_) { } return; }
  write(K.progress, p);
}
export function clearProgress() {
  try { localStorage.removeItem(K.progress); } catch (_) { }
}

// ---------- 作答记录 / 会话 ----------
export function addRecord(rec) {
  const list = getRecords();
  list.push({ id: 'r_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), ...rec });
  write(K.records, list);
}
export function getRecords() {
  const arr = read(K.records, []);
  return Array.isArray(arr) ? arr : [];
}
export function getSessions() {
  const arr = read(K.sessions, []);
  return Array.isArray(arr) ? arr : [];
}
export function saveSession(s) {
  const list = getSessions();
  const i = list.findIndex(x => x.id === s.id);
  if (i >= 0) list[i] = s; else list.push(s);
  write(K.sessions, list);
  return s;
}
export function deleteSessions(ids) {
  const set = new Set(ids || []);
  const list = getSessions();
  const next = list.filter(s => !set.has(s.id));
  const removed = list.length - next.length;
  if (removed) write(K.sessions, next);
  return removed;
}
export function clearRecords() {
  write(K.records, []);
  write(K.sessions, []);
  write(K.mastery, {});
}

// ---------- 题型（内置 + 自定义，单题录入 / 批量录入 / 导入识别 / 展示共用） ----------
export const QUIZ_TYPE_LABELS = { single: '单选题', multiple: '多选题', judge: '判断题', blank: '填空题', essay: '简答题' };
export const QUIZ_TYPE_SHORT = { single: '单选', multiple: '多选', judge: '判断', blank: '填空', essay: '简答' };
const BUILTIN_TYPE_ORDER = ['single', 'multiple', 'judge', 'blank', 'essay'];

/** 年份/地区：'2022 深圳' → { year: 2022, region: '深圳' }；只有年份也兼容（'2022' / 2022） */
export function parseYearRegion(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { year: 0, region: '' };
  const m = s.match(/((?:19|20)\d{2})/);
  if (!m) return { year: 0, region: s.replace(/^[（(\s]+/, '').replace(/[）)\s]+$/, '').trim() };
  const year = parseInt(m[1], 10);
  const region = s.slice(m.index + m[0].length)
    .replace(/^[年\s·,，、\-—/]+/, '')
    .replace(/[）)\s]+$/, '')
    .trim();
  return { year, region };
}

export function getCustomTypes() {
  const arr = read(K.types, []);
  return Array.isArray(arr) ? arr.filter(t => t && t.id && t.label) : [];
}

export function isCustomType(type) {
  return getCustomTypes().some(t => t.id === type);
}

export function getCustomType(id) {
  return getCustomTypes().find(t => t.id === id) || null;
}

/** 自定义题型预设的默认选项数量（未设置或无效返回 0） */
export function getCustomTypeOptionCount(type) {
  const ct = getCustomTypes().find(t => t.id === type);
  const n = Number(ct && ct.optionCount);
  return isFinite(n) && n >= 2 ? Math.max(2, Math.min(8, Math.round(n))) : 0;
}

/** 题型显示顺序：内置 + 自定义，可整体上下调整；新增/旧数据自动补到末尾 */
export function getTypeOrder() {
  const customIds = getCustomTypes().map(t => t.id);
  const valid = new Set([...BUILTIN_TYPE_ORDER, ...customIds]);
  const saved = read(K.typeOrder, []);
  const out = [];
  if (Array.isArray(saved)) saved.forEach(id => { if (valid.has(id) && !out.includes(id)) out.push(id); });
  BUILTIN_TYPE_ORDER.forEach(id => { if (!out.includes(id)) out.push(id); });
  customIds.forEach(id => { if (!out.includes(id)) out.push(id); });
  return out;
}

/** 题型选项列表：[[id, 短标签], …]，按 getTypeOrder() 顺序 */
export function getTypeChoices() {
  return getTypeOrder().map(id => [id, BUILTIN_TYPE_ORDER.includes(id) ? QUIZ_TYPE_SHORT[id] : (getCustomType(id) || {}).label || '题目']);
}

/** 调整题型顺序：dir = -1 上移 / +1 下移；返回是否移动成功 */
export function moveTypeOrder(id, dir) {
  const order = getTypeOrder();
  const i = order.indexOf(id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= order.length) return false;
  [order[i], order[j]] = [order[j], order[i]];
  write(K.typeOrder, order);
  return true;
}

const BATCH_FIELD_BASE = ['options', 'analysis', 'folder', 'points', 'year', 'date', 'source', 'difficulty'];

/** 批量录入「纳入字段」的显示/占位顺序（选项 + 解析/分类/考点/年份/日期/来源/难度 + 自定义题型的专属内容字段） */
export function getBatchFieldOrder() {
  const extraKeys = getTypeOrder()
    .map(id => ({ id }))
    .filter(o => getCustomTypeExtraLabel(o.id))
    .map(o => 'extra:' + o.id);
  const valid = [...BATCH_FIELD_BASE, ...extraKeys];
  const saved = read(K.batchFieldOrder, []);
  const out = [];
  if (Array.isArray(saved)) saved.forEach(k => { if (valid.includes(k) && !out.includes(k)) out.push(k); });
  valid.forEach(k => { if (!out.includes(k)) out.push(k); });
  return out;
}

/** 调整「纳入字段」顺序：dir = -1 上移 / +1 下移；返回是否移动成功 */
export function moveBatchFieldOrder(key, dir) {
  const order = getBatchFieldOrder();
  const i = order.indexOf(key);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= order.length) return false;
  [order[i], order[j]] = [order[j], order[i]];
  write(K.batchFieldOrder, order);
  return true;
}

/** 题型展示文字：short=true 用短标签（单选/多选/自定义名），否则用长标签（单选题/自定义名） */
export function typeText(type, short = false) {
  if (BUILTIN_TYPE_ORDER.includes(type)) return short ? QUIZ_TYPE_SHORT[type] : QUIZ_TYPE_LABELS[type];
  const ct = getCustomTypes().find(t => t.id === type || t.label === type);
  if (ct) return ct.label;
  return '题目';
}

/** 把文字（单选 / 单选题 / 不定项 / 自定义 id 等）归一为题型的 id；识别不了返回 '' */
export function findTypeByLabel(raw) {
  const s = String(raw || '').replace(/\s+/g, '').trim();
  if (!s) return '';
  if (BUILTIN_TYPE_ORDER.includes(s)) return s;
  if (/^(?:单选|单选题|单项选择|单项选择题)$/.test(s)) return 'single';
  if (/^(?:多选|多选题|多项选择|多项选择题)$/.test(s)) return 'multiple';
  if (/^(?:判断|判断题|对错题|是非题)$/.test(s)) return 'judge';
  if (/^(?:填空|填空题)$/.test(s)) return 'blank';
  if (/^(?:简答|简答题|问答|问答题|主观题|论述题|综合题)$/.test(s)) return 'essay';
  const list = getCustomTypes();
  const ct = list.find(t => t.id === s || t.label === s)
    || list.find(t => t.label === s.replace(/题$/, ''));
  return ct ? ct.id : '';
}

const RESERVED_TYPE_NAMES = (() => {
  const set = new Set([...BUILTIN_TYPE_ORDER, ...BUILTIN_TYPE_ORDER.map(k => QUIZ_TYPE_LABELS[k]), ...BUILTIN_TYPE_ORDER.map(k => QUIZ_TYPE_SHORT[k])]);
  ['单项选择', '单项选择题', '多项选择', '多项选择题', '对错题', '是非题', '问答', '问答题', '主观题', '论述题', '综合题'].forEach(x => set.add(x));
  return set;
})();
function cleanTypeName(label) {
  const name = String(label || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('请输入题型名称');
  if ([...name].length > 12) throw new Error('题型名称最多 12 个字');
  if (RESERVED_TYPE_NAMES.has(name)) throw new Error('该题型已存在');
  return name;
}

/** 从题型名推断专属内容框名（材料分析→材料、背景→背景 等；无则返回 ''） */
export function inferExtraLabel(label) {
  const m = String(label || '').match(/材料|背景|资料|案例|情境|阅读/);
  return m ? m[0] : '';
}

/** 自定义题型的专属内容框名称（如「材料」「背景」；未设置返回 ''；旧数据/同名题型自动推断） */
export function getCustomTypeExtraLabel(type) {
  const ct = getCustomTypes().find(t => t.id === type);
  if (!ct) return '';
  if (ct.extraLabelSet) return typeof ct.extraLabel === 'string' ? ct.extraLabel.trim() : '';
  // 旧数据/未手动清空过：优先用已保存名称，否则按题型名自动推断（材料/背景/资料/案例/情境/阅读）
  const saved = typeof ct.extraLabel === 'string' ? ct.extraLabel.trim() : '';
  return saved || inferExtraLabel(ct.label);
}

function cleanExtraLabel(label) {
  const name = String(label == null ? '' : label).replace(/\s+/g, ' ').trim();
  if ([...name].length > 12) throw new Error('专属内容框名称最多 12 个字');
  return name;
}

/** 新增自定义题型（全局持久化，重名/超长报错）；extraLabel 可选：该题型的专属内容框名称（如 材料） */
export function addCustomType(label, extraLabel = '') {
  const name = cleanTypeName(label);
  const extra = cleanExtraLabel(extraLabel) || inferExtraLabel(name);
  const dup = getCustomTypes().some(t => t.label.toLowerCase() === name.toLowerCase());
  if (dup) throw new Error('该题型已存在');
  const list = getCustomTypes();
  const t = { id: 'ct_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), label: name, optionCount: 0, extraLabel: extra, extraLabelSet: !!extra, createdAt: new Date().toISOString() };
  list.push(t);
  write(K.types, list);
  return t;
}

/** 设置 / 清除自定义题型的专属内容框名称（空 = 无专属内容框，显式保存空值避免被自动推断覆盖） */
export function setCustomTypeExtraLabel(id, label) {
  const list = getCustomTypes();
  const t = list.find(x => x.id === id);
  if (!t) throw new Error('题型不存在');
  t.extraLabel = cleanExtraLabel(label); // 空字符串也保留，表示用户明确关闭
  t.extraLabelSet = true;
  t.updatedAt = new Date().toISOString();
  write(K.types, list);
  return t;
}

/** 重命名自定义题型（题目按题型 id 存储，改名后全局即时生效） */
export function renameCustomType(id, label) {
  const list = getCustomTypes();
  const t = list.find(x => x.id === id);
  if (!t) throw new Error('题型不存在');
  const name = cleanTypeName(label);
  const dup = list.some(x => x.id !== id && (x.label === name || x.label.toLowerCase() === name.toLowerCase()));
  if (dup) throw new Error('该题型已存在');
  t.label = name;
  t.updatedAt = new Date().toISOString();
  write(K.types, list);
  return t;
}

/** 设置自定义题型默认选项数量（0 = 不预设；2–8 个） */
export function setCustomTypeOptionCount(id, count) {
  const list = getCustomTypes();
  const t = list.find(x => x.id === id);
  if (!t) throw new Error('题型不存在');
  const n = Number(count);
  t.optionCount = isFinite(n) && n >= 2 ? Math.max(2, Math.min(8, Math.round(n))) : 0;
  write(K.types, list);
  return t;
}

/** 使用某题型的题目数量（手动题库；卡片题固定单选） */
export function countQuestionsByType(type) {
  return getManualQuestions().filter(q => q && q.type === type).length;
}

/** 删除自定义题型：正在使用它的题目改归 fallbackType（默认：有选项预设→多选，其余→简答），题目内容不变 */
export function deleteCustomType(id, fallbackType = 'essay') {
  const list = getCustomTypes();
  const ct = list.find(t => t.id === id);
  if (!ct) return { deleted: false, moved: 0, fallbackType };
  const valid = [...BUILTIN_TYPE_ORDER, ...list.filter(t => t.id !== id).map(t => t.id)];
  const fb = valid.includes(fallbackType) ? fallbackType : 'essay';
  const qs = getManualQuestions();
  let moved = 0;
  qs.forEach(q => { if (q && q.type === id) { q.type = fb; moved++; } });
  if (moved) write(K.questions, qs);
  write(K.types, list.filter(t => t.id !== id));
  const order = read(K.typeOrder, []);
  if (Array.isArray(order)) write(K.typeOrder, order.filter(x => x !== id));
  return { deleted: true, moved, fallbackType: fb };
}

// ---------- 出题设置 ----------
// 难度统一为数字 1–10 级（10 = 最难）
const DEFAULT_SETTINGS = { mode: 'quiz', year: 'all', difficulty: [1, 10], count: 20, order: 'random', keyword: '', wrongAutoRemove: true };

// 难度取值统一：任意数字收敛到 1–10 整数，非法值回退 fallback
export function clampDifficulty(v, fallback = 5) {
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, Math.round(n)));
}

// 难度区间归一：兼容旧版 0–100 百分比（出现 0 或 >10 时按百分比换算成 1–10 级）
export function normalizeDiffRange(arr) {
  let a = Array.isArray(arr) ? arr : [1, 10];
  let lo = Number(a[0]), hi = Number(a[1]);
  if (!isFinite(lo)) lo = 1;
  if (!isFinite(hi)) hi = 10;
  if (lo === 0 || hi === 0 || hi > 10 || lo > 10) {
    lo = Math.round(lo / 10); hi = Math.round(hi / 10);
  }
  lo = Math.max(1, Math.min(10, Math.round(lo)));
  hi = Math.max(1, Math.min(10, Math.round(hi)));
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  return [lo, hi];
}

// 旧版手动题难度是 1–5 尺度、设置是 0–100 百分比：首次升级时一次性迁移到 1–10 级
const DIFF_SCALE_KEY = 'kg_quiz_diff_scale10';
function migrateDifficultyScale() {
  try {
    if (localStorage.getItem(DIFF_SCALE_KEY) === '1') return;
    const qs = read(K.questions, []);
    if (Array.isArray(qs) && qs.length) {
      let changed = false;
      qs.forEach(q => {
        if (!q || typeof q !== 'object') return;
        const n = Number(q.difficulty);
        if (!isFinite(n) || n <= 0) { q.difficulty = 5; changed = true; return; }
        const next = n <= 5 ? Math.max(1, Math.min(10, Math.round(n * 2))) : Math.max(1, Math.min(10, Math.round(n)));
        if (next !== q.difficulty) { q.difficulty = next; changed = true; }
      });
      if (changed) write(K.questions, qs);
    }
    const st = read(K.settings, null);
    if (st && typeof st === 'object' && Array.isArray(st.difficulty)) {
      st.difficulty = normalizeDiffRange(st.difficulty);
      write(K.settings, st);
    }
    localStorage.setItem(DIFF_SCALE_KEY, '1');
  } catch (e) { /* 隐私模式等写盘失败时保持懒兼容 */ }
}
migrateDifficultyScale();

export function getSettings() {
  const s = read(K.settings, {});
  const merged = { ...DEFAULT_SETTINGS, ...(s || {}) };
  merged.difficulty = normalizeDiffRange(merged.difficulty);
  return merged;
}
export function saveSettings(patch) {
  const next = { ...getSettings(), ...(patch || {}) };
  next.difficulty = normalizeDiffRange(next.difficulty);
  write(K.settings, next);
  return next;
}

// ---------- 搜索历史（题库搜索 + 出题关键词共用） ----------
const HISTORY_MAX = 12;
export function getSearchHistory() {
  const arr = read(K.searchHistory, []);
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()).slice(0, HISTORY_MAX) : [];
}
export function addSearchHistory(term) {
  const t = String(term || '').trim();
  if (!t) return getSearchHistory();
  const list = getSearchHistory().filter(x => x !== t);
  list.unshift(t);
  const next = list.slice(0, HISTORY_MAX);
  write(K.searchHistory, next);
  return next;
}
export function clearSearchHistory() {
  write(K.searchHistory, []);
  return [];
}

// ---------- 关键词匹配（题干/材料/选项/答案/解析/考点/来源/分类/题型/年份等任意文字） ----------
function plainOf(html) {
  return String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
export function questionHaystack(q) {
  if (!q) return '';
  const parts = [
    q.stem || '', plainOf(q.stemHtml),
    q.answer || '', plainOf(q.answerHtml),
    q.analysis || '', plainOf(q.analysisHtml),
    (q.points || []).join('、'),
    q.sourceName || '', q.folderName || '', q.date || '',
    typeText(q.type), String(q.year || ''),
    (q.options || []).map(o => `${o.key || ''}. ${o.text || ''} ${plainOf(o.html)}`).join(' '),
  ];
  // 专属内容 / 共享材料：直接读材料记录（避免与 quizMaterials 循环依赖）
  try {
    const matId = q.materialId;
    let mat = null;
    if (matId) {
      const arr = JSON.parse(localStorage.getItem('kg_quiz_materials') || '[]');
      mat = Array.isArray(arr) ? arr.find(m => m.id === matId) : null;
    }
    const extraText = (mat && mat.text) || q.extraText || '';
    const extraHtml = (mat && mat.html) || q.extraHtml || '';
    parts.push(extraText, plainOf(extraHtml));
  } catch (e) { /* 材料读取失败不影响其它字段 */ }
  return parts.join(' \n ').toLowerCase();
}
export function questionsByKeyword(list, keyword) {
  const raw = String(keyword || '').trim().toLowerCase();
  if (!raw) return list.slice();
  const tokens = raw.split(/\s+/).filter(Boolean);
  const cache = new Map();
  return (list || []).filter(q => {
    if (!cache.has(q.id)) cache.set(q.id, questionHaystack(q));
    const hay = cache.get(q.id);
    return tokens.every(t => hay.includes(t));
  });
}

// ---------- 筛选 + 抽题 ----------
// settings: { mode, year, difficulty:[min,max] (1–10 级), count, order:'random'|'sequential', keyword:'' }
export function pickQuestions({ folderId, settings = {}, onlyFavorites = false, onlyWrong = false, pool = null } = {}) {
  const s = { ...getSettings(), ...settings };
  let list = pool ? pool.slice() : getAllQuestions();

  if (onlyFavorites) {
    const fav = new Set(getFavorites());
    list = list.filter(q => fav.has(q.id));
  }
  if (onlyWrong) {
    const m = getAllMastery();
    const auto = s.wrongAutoRemove !== false;
    list = list.filter(q => isWrongMastery(m[q.id], auto));
  }
  // 按分类抽题时包含其全部子分类，与分类树层级联动；已传入 pool 时池子已按分类范围筛好（含子孙），不再二次过滤
  if (folderId != null && !pool) {
    const ids = folderWithDescendants(folderId);
    list = list.filter(q => ids.has(q.folderId));
  }

  // 年份筛选
  if (s.year && s.year !== 'all') {
    const n = parseInt(s.year, 10);
    const curYear = new Date().getFullYear();
    if (!isNaN(n)) list = list.filter(q => (q.year || curYear) >= curYear - n);
  }
  // 难度筛选（1–10 级数字区间）
  const [dMin, dMax] = normalizeDiffRange(s.difficulty);
  list = list.filter(q => {
    const d = clampDifficulty(q.difficulty);
    return d >= dMin && d <= dMax;
  });
  // 关键词筛选：只复习包含关键词的题
  if (s.keyword && String(s.keyword).trim()) list = questionsByKeyword(list, s.keyword);

  // 顺序 / 乱序：顺序练习按题库原顺序（保持插入顺序），乱序则洗牌
  if (s.order === 'sequential') {
    // list 已按题库顺序（或传入 pool 顺序），保持不动
  } else {
    list = shuffle(list);
  }
  const count = Math.max(1, parseInt(s.count, 10) || 20);
  return list.slice(0, count);
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- 错题 ----------
export function getWrongQuestions() {
  const m = getAllMastery();
  const all = getAllQuestions();
  const auto = getSettings().wrongAutoRemove !== false;
  return all.filter(q => isWrongMastery(m[q.id], auto));
}

// ---------- 统计（用户报告） ----------
export function getStats() {
  const recs = getRecords();
  const sessions = getSessions();
  const answered = recs.length;
  const correct = recs.filter(r => r.correct).length;
  const accuracy = answered ? Math.round((correct / answered) * 1000) / 10 : 0;
  const totalMs = recs.reduce((s, r) => s + (r.durationMs || 0), 0);

  // 练习天数（去重日期）
  const days = new Set(recs.map(r => (r.at || '').slice(0, 10)).filter(Boolean));
  const practiceDays = days.size;

  // 近 10 次会话趋势（正确率）
  const trend = sessions.slice(-10).map(s => ({
    at: s.finishedAt || s.startedAt,
    accuracy: s.total ? Math.round((s.correct / s.total) * 100) : 0,
    total: s.total || 0,
  }));

  // 按题目统计错次（易错项）
  const wrongByQ = new Map();
  recs.forEach(r => {
    if (!r.correct) wrongByQ.set(r.questionId, (wrongByQ.get(r.questionId) || 0) + 1);
  });

  // 顽固错题：错 ≥ 3 次
  const stubborn = Array.from(wrongByQ.values()).filter(n => n >= 3).length;

  // 距上次整理：最后一次练习距今
  const lastAt = recs.length ? recs[recs.length - 1].at : null;
  let daysSinceLast = null;
  if (lastAt) {
    daysSinceLast = Math.floor((Date.now() - new Date(lastAt).getTime()) / 86400000);
  }

  return {
    answered, correct, accuracy, totalMs, practiceDays,
    sessionCount: sessions.length, trend, wrongByQ, stubborn, lastAt, daysSinceLast,
  };
}

// 复习/背诵计时统计（用于「距上次整理」显示）
export function getLastPracticeAt() {
  const recs = getRecords();
  return recs.length ? recs[recs.length - 1].at : null;
}
