import { el } from '../utils/dom.js';
import { confirmBox } from '../ui/confirm.js';
import { toastSuccess, toastError } from '../ui/toast.js';
function readArr(key) {
  try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

/** 扫描全部数据，返回问题列表。每项 { level, title, detail, fixLabel, fix } */
function scan() {
  const issues = [];
  const tasks = readArr('kg_tasks');
  const chapters = readArr('kg_chapters');
  const points = readArr('kg_points');
  const outlines = readArr('kg_custom_outlines');

  const taskIds = new Set(tasks.map(t => t.id));
  const chapterIds = new Set(chapters.map(c => c.id));
  const pointIds = new Set(points.map(p => p.id));
  const folderIds = new Set([...taskIds, ...chapterIds]);
  const livePoints = points.filter(p => !p.deletedAt);

  // --- 1) 孤儿卡片：归属字段存在但指向不存在的文件夹 ---
  const orphans = livePoints.filter(p => {
    const owner = p.taskId || p.chapterId;
    return owner && !folderIds.has(owner);
  });
  if (orphans.length) {
    issues.push({
      level: 'warn',
      title: `孤儿卡片 ${orphans.length} 张`,
      detail: '这些卡片记录的归属文件夹/章节已不存在，可能显示异常。修复会把它们的归属清空，变为"未分类"卡片（内容不丢失）。',
      fixLabel: '归位到未分类',
      fix: () => {
        const all = readArr('kg_points');
        let n = 0;
        all.forEach(p => {
          const owner = p.taskId || p.chapterId;
          if (!p.deletedAt && owner && !folderIds.has(owner)) { p.taskId = null; p.chapterId = null; n++; }
        });
        localStorage.setItem('kg_points', JSON.stringify(all));
        return `已将 ${n} 张卡片归位到未分类`;
      }
    });
  }

  // --- 2) 重复 ID ---
  const dupCheck = (list, label, key) => {
    const seen = new Map();
    const dups = [];
    list.forEach(x => {
      if (!x || !x.id) return;
      if (seen.has(x.id)) dups.push(x); else seen.set(x.id, x);
    });
    if (dups.length) {
      issues.push({
        level: 'danger',
        title: `${label}存在 ${dups.length} 个重复 ID`,
        detail: '重复 ID 会导致数据错乱。修复将保留首次出现的那条，删除其余重复项（先自动备份）。',
        fixLabel: '去重（自动备份后）',
        fix: async () => {
          const all = readArr(key);
          const keep = [];
          const ids = new Set();
          let removed = 0;
          all.forEach(x => {
            if (x && x.id && ids.has(x.id)) { removed++; return; }
            if (x && x.id) ids.add(x.id);
            keep.push(x);
          });
          localStorage.setItem(key, JSON.stringify(keep));
          return `已清理 ${removed} 条重复记录`;
        }
      });
    }
  };
  dupCheck(tasks, '文件夹', 'kg_tasks');
  dupCheck(chapters, '章节', 'kg_chapters');
  dupCheck(livePoints, '卡片', 'kg_points');

  // --- 3) 大纲失效起止点 / 归属 ---
  let brokenStart = 0, brokenEnd = 0, brokenParent = 0;
  outlines.forEach(o => {
    if (o.parentId && !outlines.some(x => x.id === o.parentId)) brokenParent++;
    (o.links || []).forEach(l => {
      const s = l.startId || l.linkId;
      const e = l.endId;
      if (s && !pointIds.has(s)) brokenStart++;
      if (e && !pointIds.has(e)) brokenEnd++;
    });
  });
  if (brokenStart || brokenEnd || brokenParent) {
    issues.push({
      level: 'warn',
      title: `大纲失效引用 ${brokenStart + brokenEnd + brokenParent} 处`,
      detail: `起点失效 ${brokenStart} 处、终点失效 ${brokenEnd} 处、父大纲失效 ${brokenParent} 处。修复会清空这些失效引用，大纲与卡片本身保留。`,
      fixLabel: '清空失效引用',
      fix: () => {
        const all = readArr('kg_custom_outlines');
        const ids = new Set(all.map(o => o.id));
        let n = 0;
        all.forEach(o => {
          if (o.parentId && !ids.has(o.parentId)) { o.parentId = null; n++; }
          (o.links || []).forEach(l => {
            if (l.startId && !pointIds.has(l.startId)) { l.startId = null; l.startName = null; n++; }
            if (l.linkId && !pointIds.has(l.linkId)) { l.linkId = null; n++; }
            if (l.endId && !pointIds.has(l.endId)) { l.endId = null; l.endName = null; n++; }
          });
        });
        localStorage.setItem('kg_custom_outlines', JSON.stringify(all));
        return `已清空 ${n} 处失效引用`;
      }
    });
  }

  // --- 4) 大纲里引用了软删/不存在卡片但仍在 links 中的数量（提示，不强制修） ---
  const allLinkedIds = new Set();
  outlines.forEach(o => (o.links || []).forEach(l => {
    if (l.cardIds) l.cardIds.forEach(id => allLinkedIds.add(id));
    if (l.startId) allLinkedIds.add(l.startId);
    if (l.endId) allLinkedIds.add(l.endId);
  }));
  let ghostRef = 0;
  allLinkedIds.forEach(id => { if (!pointIds.has(id)) ghostRef++; });
  if (ghostRef && !(brokenStart || brokenEnd)) {
    issues.push({
      level: 'info',
      title: `大纲含 ${ghostRef} 个已删除卡片的引用`,
      detail: '删除卡片后大纲里仍保留其 ID。通常不影响使用；若大纲显示异常，可清理这些引用。',
      fixLabel: '清理已删卡片引用',
      fix: () => {
        const all = readArr('kg_custom_outlines');
        let n = 0;
        all.forEach(o => (o.links || []).forEach(l => {
          if (l.cardIds) {
            const before = l.cardIds.length;
            l.cardIds = l.cardIds.filter(id => pointIds.has(id));
            n += before - l.cardIds.length;
          }
        }));
        localStorage.setItem('kg_custom_outlines', JSON.stringify(all));
        return `已清理 ${n} 个引用`;
      }
    });
  }

  // --- 5) 快捷键冲突（若注册表已初始化） ---
  try {
    const conflicts = (window.__kgShortcutAudit && window.__kgShortcutAudit.conflicts()) || [];
    conflicts.forEach(c => {
      issues.push({
        level: 'warn',
        title: `快捷键冲突：${c.combo}`,
        detail: '该组合键被多处绑定：' + c.owners.map(o => o.desc).join('、') + '。后注册的处理器可能不生效。',
        fixLabel: null
      });
    });
  } catch (e) { }

  return issues;
}

export function openDataDoctor() {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 } });
  const box = el('div', { class: 'confirm-box', style: { maxWidth: '620px', maxHeight: '86vh', overflowY: 'auto', textAlign: 'left' } });
  box.appendChild(el('h3', { text: '🩺 数据体检' }));
  const tip = el('div', { style: { fontSize: '12px', color: 'var(--text-2)', lineHeight: '1.6', marginBottom: '12px' } },
    '检查孤儿卡片、重复 ID、大纲失效引用与快捷键冲突。修复前会自动生成本地安全快照，不会删除你的原始数据。');
  box.appendChild(tip);
  const result = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  box.appendChild(result);
  const actions = el('div', { class: 'confirm-actions', style: { marginTop: '16px' } });
  const btnScan = el('button', { class: 'btn btn-primary btn-sm', text: '开始体检' });
  const btnClose = el('button', { class: 'btn btn-ghost btn-sm', text: '关闭', onClick: () => mask.remove() });
  actions.appendChild(btnScan);
  actions.appendChild(btnClose);
  box.appendChild(actions);
  mask.appendChild(box);
  document.body.appendChild(mask);
  mask.addEventListener('click', e => { if (e.target === mask) mask.remove(); });

  async function snapshot() {
    try {
      const items = ['kg_tasks', 'kg_chapters', 'kg_points', 'kg_custom_outlines', 'kg_inbox', 'kg_settings'];
      const data = {};
      items.forEach(k => { data[k] = readArr(k); });
      localStorage.setItem('kg_doctor_snapshot', JSON.stringify({ at: new Date().toISOString(), data }));
    } catch (e) { console.warn('体检快照失败', e); }
  }

  function render() {
    result.innerHTML = '';
    const issues = scan();
    if (!issues.length) {
      result.appendChild(el('div', { style: { padding: '16px', textAlign: 'center', color: 'var(--green)', background: 'rgba(46,204,113,.08)', borderRadius: '8px', fontSize: '14px' } },
        '✅ 没有发现问题，数据很健康。'));
      return;
    }
    issues.forEach(is => {
      const color = is.level === 'danger' ? 'var(--danger)' : is.level === 'warn' ? 'var(--warn)' : 'var(--primary)';
      const card = el('div', { style: { border: '1px solid var(--border)', borderRadius: '8px', padding: '12px', background: 'var(--card)' } }, [
        el('div', { style: { fontWeight: '600', color, fontSize: '14px', marginBottom: '6px' } }, is.title),
        el('div', { style: { fontSize: '12px', color: 'var(--text-2)', lineHeight: '1.6' } }, is.detail),
        is.fixLabel ? el('button', {
          class: 'btn btn-sm btn-ghost', text: is.fixLabel, style: { marginTop: '10px' },
          onClick: async () => {
            const ok = await confirmBox({
              title: '确认修复',
              message: is.detail + '\n\n修复前会先生成快照，确定继续吗？',
              confirmText: '确定修复', danger: is.level === 'danger'
            });
            if (!ok) return;
            await snapshot();
            try {
              const msg = await is.fix();
              toastSuccess(msg || '修复完成');
              render();
            } catch (e) { toastError('修复失败：' + e.message); }
          }
        }) : null
      ]);
      result.appendChild(card);
    });
  }
  btnScan.onclick = render;
  render();
}
