// src/utils/quizMarks.js
// 做题过程中的个性化标注：题干 / 材料富文本修改 + 画笔笔迹，按题目 id 存本地。
// 标注只作用于当前用户，不修改题目本体；同一题在练习页 / 解析页都能看到。

const KEY = 'kg_quiz_marks';

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}
function write(obj) {
  try { localStorage.setItem(KEY, JSON.stringify(obj)); return true; }
  catch (e) { console.warn('[quizMarks] 写盘失败', e); return false; }
}

export function getMarks() { return read(); }

export function getMark(questionId) {
  if (!questionId) return null;
  const m = read()[questionId];
  return m && typeof m === 'object' ? m : null;
}

export function saveMark(questionId, data) {
  if (!questionId) return false;
  const all = read();
  all[questionId] = { ...(data || {}), updatedAt: new Date().toISOString() };
  return write(all);
}

export function deleteMark(questionId) {
  if (!questionId) return false;
  const all = read();
  delete all[questionId];
  return write(all);
}
