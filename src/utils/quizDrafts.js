// src/utils/quizDrafts.js
// 做题过程中的草稿：每题一份，含富文字（可插图）与画笔笔迹，按题目 id 存本地。
// 与标注（quizMarks）分开：标注作用于题干/材料本身，草稿用于演算、摘抄、与答案对照。

const KEY = 'kg_quiz_drafts';

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}
function write(obj) {
  try { localStorage.setItem(KEY, JSON.stringify(obj)); return true; }
  catch (e) { console.warn('[quizDrafts] 写盘失败', e); return false; }
}

export function getDrafts() { return read(); }

export function getDraft(questionId) {
  if (!questionId) return null;
  const d = read()[questionId];
  return d && typeof d === 'object' ? d : null;
}

export function saveDraft(questionId, data) {
  if (!questionId) return false;
  const all = read();
  all[questionId] = { ...(data || {}), updatedAt: new Date().toISOString() };
  return write(all);
}

export function deleteDraft(questionId) {
  if (!questionId) return false;
  const all = read();
  delete all[questionId];
  return write(all);
}
