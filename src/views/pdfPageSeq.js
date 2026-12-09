// src/views/pdfPageSeq.js
// 纯函数：只算「新文档的页序列」和「旧页 → 新页」映射，不碰 DOM / 不碰存储。
// 目的：页号迁移这种算错就毁数据的逻辑，要能被独立测试（node 可直接 import 本文件）。
//
// seq 元素：
//   { kind:'old',   page }          原文档第 page 页
//   { kind:'ext',   page }          外部文档第 page 页（build 时补 doc 引用）
//   { kind:'blank', w, h }          空白页
// oldToNew 用「数组下标 = 旧页号」，值为新页号；被删掉的页为 undefined。

// 删除页
export function seqDelete(total, delPages) {
  const del = new Set((delPages || []).map(Number).filter(n => n > 0 && n <= total));
  if (del.size === 0) throw new Error('没有要删除的页');
  if (del.size >= total) throw new Error('不能把整本 PDF 的页全部删除');

  const seq = []; const oldToNew = []; let n = 0;
  for (let p = 1; p <= total; p++) {
    if (del.has(p)) continue;
    seq.push({ kind: 'old', page: p });
    oldToNew[p] = ++n;
  }
  return { seq, oldToNew, newTotal: n };
}

// 插入空白页：在第 afterPage 页之后插 count 张（afterPage=0 表示插到最前）
export function seqInsertBlank(total, afterPage, count, w, h) {
  const c = Math.max(1, Math.min(50, parseInt(count) || 1));
  const at = Math.max(0, parseInt(afterPage) || 0);

  const seq = []; const oldToNew = []; let n = 0;
  const pushBlank = () => { for (let k = 0; k < c; k++) { seq.push({ kind: 'blank', w, h }); n++; } };

  for (let p = 1; p <= total; p++) {
    if (p === at + 1) pushBlank();      // at=0 → 第 1 页前插入
    seq.push({ kind: 'old', page: p });
    oldToNew[p] = ++n;
  }
  if (at >= total) pushBlank();          // 插到最后一页之后
  return { seq, oldToNew, newTotal: n };
}

// 复制页：把 list 里的页复制一份，插到第 afterPage 页之后。
// 副本用 kind:'copy' 标记 —— 它不参与 oldToNew（否则同一旧页号会出现两次，映射就歧义了）。
export function seqDuplicate(total, list, afterPage) {
  const pages = [...new Set((list || []).map(Number).filter(n => n > 0 && n <= total))].sort((a, b) => a - b);
  if (pages.length === 0) throw new Error('没有选中页');
  const at = Math.max(0, parseInt(afterPage) || 0);

  const seq = []; const oldToNew = []; let n = 0;
  const pushCopies = () => { pages.forEach(src => { seq.push({ kind: 'copy', page: src }); n++; }); };

  if (at <= 0) pushCopies();                       // 插到最前

  for (let p = 1; p <= total; p++) {
    seq.push({ kind: 'old', page: p });
    oldToNew[p] = ++n;
    if (at > 0 && at < total && p === at) pushCopies();
  }
  if (at >= total) pushCopies();                   // 插到最后（含 at==total）

  return { seq, oldToNew, newTotal: n };
}

// 合并外部 PDF：mode = 'start' | 'end' | 'after'（after 时 at=第几页之后）
export function seqMerge(total, extTotal, mode, at) {
  let m = mode || 'end';
  let pos = parseInt(at) || 0;
  if (m === 'after' && pos <= 0) { m = 'start'; pos = 0; }   // 「第 0 页后」→ 视作最前，否则外部页会丢

  const seq = []; const oldToNew = []; let n = 0;
  const pushExt = () => { for (let k = 1; k <= extTotal; k++) { seq.push({ kind: 'ext', page: k }); n++; } };

  if (m === 'start') pushExt();
  for (let p = 1; p <= total; p++) {
    seq.push({ kind: 'old', page: p });
    oldToNew[p] = ++n;
    if (m === 'after' && p === pos) pushExt();
  }
  if (m === 'end' || (m === 'after' && pos >= total)) pushExt();

  return { seq, oldToNew, newTotal: n };
}

// 校验：newTotal == seq.length；每个原页（kind:'old'）必须恰好出现一次，
// 且其位置 == oldToNew[页号]；'copy' / 'ext' / 'blank' 不参与映射。
export function validateSeq(seq, oldToNew, newTotal, total) {
  const problems = [];
  if (seq.length !== newTotal) problems.push(`seq 长度 ${seq.length} != newTotal ${newTotal}`);

  const seenOld = new Map();
  seq.forEach((it, i) => {
    if (it.kind !== 'old') return;
    const newNo = i + 1;
    if (seenOld.has(it.page)) problems.push(`旧页 ${it.page} 在原页序列中出现了不止一次`);
    seenOld.set(it.page, newNo);
    if (oldToNew[it.page] !== newNo) problems.push(`旧页 ${it.page} 映射成 ${oldToNew[it.page]}，实际落在 ${newNo}`);
  });

  for (let p = 1; p <= total; p++) {
    const n = oldToNew[p];
    if (n === undefined) {
      if (seenOld.has(p)) problems.push(`旧页 ${p} 无映射却仍在 seq 中`);
    } else if (n < 1 || n > newTotal) {
      problems.push(`旧页 ${p} 映射到越界页号 ${n}`);
    } else if (!seenOld.has(p)) {
      problems.push(`旧页 ${p} 有映射但没出现在 seq 中`);
    }
  }

  return problems;
}

// 把「键名里带页号」的一批数据按 oldToNew 重命名（用于 kg_text_ / kg_tape_ / kg_paper_）。
// api: { get(key), set(key, val), remove(key) } —— 传 localStorage 或测试用的 Map 包装都行
// pageKey(n): 返回「页 n」对应的键名片段（调用方拼前缀）
// 采用「读全部 → 全删 → 写回」的顺序：页号互换/前移时不会互相覆盖（如 3→2 撞上还没搬走的 2）。
// 指向已删除页的数据不会被写回，等于随页一起丢弃。
export function movePageKeyedValues(api, prefixes, total, oldToNew, pageKey) {
  const bag = {};
  (prefixes || []).forEach(pf => { bag[pf] = {}; });

  for (let p = 1; p <= total; p++) {
    const k = pageKey(p);
    (prefixes || []).forEach(pf => {
      const v = api.get(pf + k);
      if (v !== null && v !== undefined) bag[pf][p] = v;
    });
  }
  for (let p = 1; p <= total; p++) {
    const k = pageKey(p);
    (prefixes || []).forEach(pf => api.remove(pf + k));
  }

  let moved = 0;
  for (let p = 1; p <= total; p++) {
    const to = oldToNew[p];
    if (!to) continue;
    const k = pageKey(to);
    (prefixes || []).forEach(pf => {
      const v = bag[pf][p];
      if (v === null || v === undefined) return;
      api.set(pf + k, v);
      moved++;
    });
  }
  return moved;
}

// 哪些页需要按新 PDF 重建底图？
// 只挑「页号发生位移」且「原页有记录」的页：oldToNew[p] === p 的页位置和内容都没变，
// 原底图仍然正确，不必重画。返回的是「新页号」列表。
export function pagesToRebuild(presentPages, oldToNew, total) {
  const out = [];
  const has = presentPages instanceof Set ? presentPages : null;
  for (let p = 1; p <= total; p++) {
    const n = oldToNew[p];
    if (!n) continue;                 // 该旧页被删
    if (n === p) continue;            // 位置没动
    if (has && !has.has(p)) continue; // 该页没有底图记录
    out.push(n);
  }
  return out;
}

// ============================================================
// 引用迁移：把各种「存着页号」的数据按 oldToNew 重算。
// 全部为纯函数（不碰存储），便于单测；碰到「指向已删除页」的引用一律丢弃。
// ============================================================

// 书签：[{page, note}] 或 [页码数字] 两种历史格式都兼容
export function remapBookmarks(list, oldToNew) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach(b => {
    const oldP = typeof b === 'number' ? b : Number(b && b.page);
    const n = oldToNew[oldP];
    if (!n) return;
    out.push(typeof b === 'number' ? n : { ...b, page: n });
  });
  return out;
}

// 自定义大纲树：[{ title, page, children[], expanded }]
// 纯分组节点（没有 page）保留，只递归子节点；子节点全被删的空分组也保留（避免误删用户输入的文字）
export function remapOutlineTree(nodes, oldToNew) {
  if (!Array.isArray(nodes)) return [];
  const out = [];
  nodes.forEach(nd => {
    if (!nd || typeof nd !== 'object') return;
    const kids = Array.isArray(nd.children) ? remapOutlineTree(nd.children, oldToNew) : null;
    const oldP = Number(nd.page);

    if (!oldP) {                                  // 分组节点：没有页码
      out.push(kids ? { ...nd, children: kids } : { ...nd });
      return;
    }
    const n = oldToNew[oldP];
    if (!n) return;                               // 指向已删除页 → 节点移除
    out.push({ ...nd, page: n, ...(kids ? { children: kids } : {}) });
  });
  return out;
}

// 上次阅读页：字符串数字 → 新页号；原页被删则返回 null（表示删掉这条记录）
export function remapProgress(raw, oldToNew) {
  const p = parseInt(raw);
  if (!p) return null;
  return oldToNew[p] || null;
}

// 页内跳转链接：[{ sourcePage, targetPage, targetPdfId?, targetTitle? }]
//  - 源页被删 → 链接失效，整条丢弃
//  - 目标指向本文档（无 targetPdfId 或等于 pdfId）且目标页被删 → 丢弃
//  - 跨文档链接（targetPdfId 是别的 PDF）的目标页号不动，只改 sourcePage
export function remapLinks(list, oldToNew, pdfId) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach(l => {
    if (!l || typeof l !== 'object') return;
    const src = oldToNew[Number(l.sourcePage)];
    if (!src) return;
    const next = { ...l, sourcePage: src };

    const sameDoc = !l.targetPdfId || l.targetPdfId === pdfId;
    if (sameDoc && l.targetPage) {
      const tgt = oldToNew[Number(l.targetPage)];
      if (!tgt) return;
      next.targetPage = tgt;
      if (next.targetTitle && /^第\s*\d+\s*页$/.test(String(next.targetTitle).trim())) {
        next.targetTitle = `第 ${tgt} 页`;
      }
    }
    out.push(next);
  });
  return out;
}
