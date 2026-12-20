// src/utils/quizMaterials.js
// 共享材料：一份材料（正文/HTML）以独立记录保存，可被多道题通过 materialId 引用。
// - 导入识别时按内容去重建立材料，多篇题干引用同一份
// - 编辑其中一道题的材料时写回材料记录，所有引用它的题同步更新
// - 旧数据（题目内嵌 extraText/extraHtml、无 materialId）照常显示，可在导入/编辑时升级为共享材料

const KEY = 'kg_quiz_materials';

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (_) { return []; }
}
function write(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); return true; }
  catch (e) { console.warn('[quizMaterials] 写盘失败', e); return false; }
}

const flat = (s) => String(s || '').replace(/\s+/g, '');
const keyOf = (text, html) => flat(text) + '|' + flat(html);

export function getMaterials() { return read(); }

export function getMaterial(id) {
  if (!id) return null;
  return read().find(m => m.id === id) || null;
}

/** 按内容去重建材料；已存在则直接复用其 id（同一份材料可挂多道题） */
export function ensureMaterial({ text = '', html = '', label = '材料' } = {}) {
  const t = String(text || ''), h = String(html || '');
  if (!t.trim() && !/<img/i.test(h)) return null;
  const key = keyOf(t, h);
  const list = read();
  const hit = list.find(m => m.key === key);
  if (hit) return hit;
  const now = new Date().toISOString();
  const m = {
    id: 'mat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    key, label: label || '材料', text: t, html: h,
    createdAt: now, updatedAt: now,
  };
  list.push(m);
  write(list);
  return m;
}

/** 更新材料正文：所有引用它的题下次读取即为新内容 */
export function updateMaterial(id, { text, html, label } = {}) {
  const list = read();
  const i = list.findIndex(m => m.id === id);
  if (i < 0) return null;
  const m = { ...list[i] };
  if (typeof text === 'string') m.text = text;
  if (typeof html === 'string') m.html = html;
  if (typeof label === 'string' && label.trim()) m.label = label.trim();
  m.key = keyOf(m.text, m.html);
  m.updatedAt = new Date().toISOString();
  list[i] = m;
  write(list);
  return m;
}

export function deleteMaterial(id) {
  write(read().filter(m => m.id !== id));
}

/** 导入确认前调用：把题里内嵌的材料升级成共享材料，同内容只存一份 */
export function bindMaterialsToQuestions(questions, label = '材料') {
  const list = read();
  let changed = false;
  (questions || []).forEach(q => {
    if (!q || q.materialId) return;
    const t = String(q.extraText || ''), h = String(q.extraHtml || '');
    if (!t.trim() && !/<img/i.test(h)) return;
    const key = keyOf(t, h);
    let m = list.find(x => x.key === key);
    if (!m) {
      const now = new Date().toISOString();
      m = { id: 'mat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + list.length.toString(36), key, label, text: t, html: h, createdAt: now, updatedAt: now };
      list.push(m);
    }
    q.materialId = m.id;
    changed = true;
  });
  if (changed) write(list);
  return questions || [];
}

/** 读材料：共享记录优先，回退旧的内嵌字段 */
export function materialOfQuestion(q) {
  if (!q) return null;
  if (q.materialId) {
    const m = getMaterial(q.materialId);
    if (m) return { id: m.id, label: m.label || '材料', text: String(m.text || ''), html: String(m.html || ''), shared: true };
  }
  const text = String(q.extraText || '').trim();
  const html = String(q.extraHtml || '').trim();
  if (!text && !(html && /<img/i.test(html))) return null;
  return { id: null, label: q.materialLabel || '材料', text, html, shared: false };
}

/** 材料引用数（供「修改会同步 N 道题」提示用） */
export function materialRefCount(id, questions) {
  if (!id || !Array.isArray(questions)) return 0;
  return questions.filter(q => q && q.materialId === id).length;
}
