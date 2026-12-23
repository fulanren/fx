import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, dbPut, dbAll } from '../db.js';
import { MODULES } from '../utils/backupShared.js';
import { flushCardStore } from '../cardStore.js';

// 卡片/文件夹已改存 IndexedDB（cardStore 内存 + 1.2s 防抖落库）：
// 导入后若直接 reload，防抖还没触发，内存里的新数据就丢了 —— 必须先刷盘再刷新
async function flushCardsThenReload(delay = 400) {
  try { await flushCardStore(); } catch (e) { console.warn('导入后写入 IndexedDB 失败', e); }
  setTimeout(() => window.location.reload(), delay);
}
// 注意：richimg / richtext / deps(OCR) 不再顶层静态引入：
// 导入弹窗第一次打开就不必连带解析这些大模块，只在真正用到 OCR 时再动态加载。

// ============ 刷题中心数据恢复（ZIP 的 kg_quiz 模块 / JSON 里的 kg_quiz 共用） ============
// 安全合并：题目/分类/记录/会话按 id 合并，收藏取并集，掌握度保留 lastAt 较新，设置覆盖同名字段
function applyQuizImportData(qz) {
  if (!qz || typeof qz !== 'object') return false;
  try {
    const readQuiz = (k, fb) => {
      try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? fb : v; }
      catch (_) { return fb; }
    };
    const mergeById = (cur, inc) => {
      const map = new Map((Array.isArray(cur) ? cur : []).filter(x => x && x.id).map(x => [x.id, x]));
      (Array.isArray(inc) ? inc : []).forEach(x => { if (x && x.id) map.set(x.id, x); });
      return Array.from(map.values());
    };
    // 分类：按 id 合并；父级不在合并结果里则回落为顶层
    const mergedFolders = mergeById(readQuiz('kg_quiz_folders', []), qz.folders);
    const folderById = new Map(mergedFolders.map(f => [f.id, f]));
    const folders = mergedFolders.map(f => ({
      ...f,
      parentId: f.parentId && folderById.has(f.parentId) && f.parentId !== f.id ? f.parentId : null,
    }));
    localStorage.setItem('kg_quiz_folders', JSON.stringify(folders));
    const folderIds = new Set(folders.map(f => f.id));
    // 题目：按 id 合并；所属分类不在合并结果里则移到未分类
    const questions = mergeById(readQuiz('kg_quiz_questions', []), qz.questions).map(q => {
      if (q && q.folderId && !folderIds.has(q.folderId)) return { ...q, folderId: null, folderName: '' };
      return q;
    });
    localStorage.setItem('kg_quiz_questions', JSON.stringify(questions));
    // 共享材料：按 id 合并，题目里的 materialId 继续指向同一份材料
    const curMaterials = readQuiz('kg_quiz_materials', []);
    const incMaterials = Array.isArray(qz.materials) ? qz.materials : [];
    const matById = new Map((Array.isArray(curMaterials) ? curMaterials : []).map(m => [m.id, m]));
    incMaterials.forEach(m => { if (m && m.id && !matById.has(m.id)) matById.set(m.id, m); });
    localStorage.setItem('kg_quiz_materials', JSON.stringify([...matById.values()]));
    // 收藏：并集去重
    const curFav = readQuiz('kg_quiz_favorites', []);
    const favSet = new Set([...(Array.isArray(curFav) ? curFav : []), ...(Array.isArray(qz.favorites) ? qz.favorites : [])]);
    localStorage.setItem('kg_quiz_favorites', JSON.stringify([...favSet]));
    // 掌握度：同一题保留 lastAt 较新的记录
    const mergedMastery = readQuiz('kg_quiz_mastery', {});
    const incMastery = qz.mastery && typeof qz.mastery === 'object' ? qz.mastery : {};
    Object.keys(incMastery).forEach(id => {
      const inc = incMastery[id], cur = mergedMastery[id];
      if (!cur || String((inc && inc.lastAt) || '') >= String(cur.lastAt || '')) mergedMastery[id] = inc;
    });
    localStorage.setItem('kg_quiz_mastery', JSON.stringify(mergedMastery));
    // 作答记录 / 练习会话：按 id 去重合并
    const mergeUnique = (key, incArr) => {
      const cur = readQuiz(key, []);
      const map = new Map((Array.isArray(cur) ? cur : []).filter(x => x && x.id).map(x => [x.id, x]));
      (Array.isArray(incArr) ? incArr : []).forEach(x => { if (x && x.id && !map.has(x.id)) map.set(x.id, x); });
      localStorage.setItem(key, JSON.stringify(Array.from(map.values())));
    };
    mergeUnique('kg_quiz_records', qz.records);
    mergeUnique('kg_quiz_sessions', qz.sessions);
    // 出题设置：导入的值覆盖同名字段
    if (qz.settings && typeof qz.settings === 'object') {
      const curS = readQuiz('kg_quiz_settings', {});
      localStorage.setItem('kg_quiz_settings', JSON.stringify({ ...curS, ...qz.settings }));
    }
    // 收藏时间：并入同名字段的值
    if (qz.favoriteAt && typeof qz.favoriteAt === 'object') {
      localStorage.setItem('kg_quiz_favorite_at', JSON.stringify({ ...readQuiz('kg_quiz_favorite_at', {}), ...qz.favoriteAt }));
    }
    // 单个文本文件键：备份里有值才覆盖（避免旧备份把现有数据清空）
    const restoreQuizText = (key, val) => {
      if (val !== undefined && val !== null) localStorage.setItem(key, JSON.stringify(val));
    };
    restoreQuizText('kg_quiz_progress', qz.progress);
    restoreQuizText('kg_quiz_wrong_organized_at', qz.wrongOrganizedAt);
    // 数组键：按 id 合并（题型/题型顺序里的项有 id）；顺序类数组直接以备份为准
    if (Array.isArray(qz.types) && qz.types.length) {
      localStorage.setItem('kg_quiz_types', JSON.stringify(mergeById(readQuiz('kg_quiz_types', []), qz.types)));
    }
    if (Array.isArray(qz.typeOrder) && qz.typeOrder.length) localStorage.setItem('kg_quiz_type_order', JSON.stringify(qz.typeOrder));
    if (Array.isArray(qz.batchFieldOrder) && qz.batchFieldOrder.length) localStorage.setItem('kg_quiz_batch_field_order', JSON.stringify(qz.batchFieldOrder));
    if (Array.isArray(qz.searchHistory)) {
      const set = new Set([...readQuiz('kg_quiz_search_history', []), ...qz.searchHistory]);
      localStorage.setItem('kg_quiz_search_history', JSON.stringify([...set]));
    }
    // 本机标注 / 草稿：按题目 id 合并，备份里的同题记录覆盖本地（更完整/更新）
    const mergeMarkMap = (key, inc) => {
      if (!inc || typeof inc !== 'object') return;
      const merged = { ...readQuiz(key, {}) };
      Object.keys(inc).forEach(id => { merged[id] = inc[id]; });
      localStorage.setItem(key, JSON.stringify(merged));
    };
    mergeMarkMap('kg_quiz_marks', qz.marks);
    mergeMarkMap('kg_quiz_drafts', qz.drafts);
    // 备份里的难度已是 1–10 尺度，打上迁移标记避免再次换算
    localStorage.setItem('kg_quiz_diff_scale10', '1');
    console.log(`✅ 恢复刷题中心：题目 ${questions.length} 道、分类 ${folders.length} 个`);
    return true;
  } catch (e) {
    console.warn('恢复刷题中心数据失败', e);
    return false;
  }
}

// ============ 导入弹窗 ============
export function openImportModal() {
  // 隐藏的文件选择框常驻在弹窗里：避免每次点击临时创建 input 在部分手机浏览器上延迟弹出选择框
  const fileInput = el('input', {
    type: 'file', accept: '.zip,.json,.md,.txt,.html,.pdf',
    style: { display: 'none' },
    onChange: (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) doImportFile(f, mask);
      try { e.target.value = ''; } catch (err) { }
    }
  });
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 } }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '480px', textAlign: 'center' } }, [
      el('h3', { text: '📥 导入数据' }),

      // 导入提示
      el('div', {
        style: { margin: '0 0 16px', padding: '10px', background: 'rgba(142, 202, 230, 0.1)', border: '1px solid rgba(142, 202, 230, 0.3)', borderRadius: '8px', fontSize: '12px', color: 'var(--primary-dark)', lineHeight: '1.5', textAlign: 'left' }
      }, [
        el('strong', { text: '💡 提示：' }),
        el('span', { text: '为了100%还原所有文字、图片和PDF，请上传由本系统导出的 .zip 包。' }),
        el('br'),
        el('span', { text: '如果导入 .md / .txt / .pdf 等外部文件，系统会尝试提取文字，但无法还原图片。' }),
        el('br'),
        el('span', { text: '开始导入后会先自动备份一次；同名文件夹默认「覆盖」，用于修复上次导入的层级问题。' })
      ]),

      el('div', {
        id: 'drop-zone',
        style: { border: '2px dashed var(--primary)', borderRadius: '12px', padding: '40px 20px', background: 'rgba(142,202,230,0.05)', cursor: 'pointer', transition: 'all 0.2s', marginBottom: '20px' },
        onDragover: (e) => { e.preventDefault(); e.target.style.background = 'rgba(142,202,230,0.15)'; },
        onDragleave: (e) => { e.preventDefault(); e.target.style.background = 'rgba(142,202,230,0.05)'; },
        onDrop: (e) => {
          e.preventDefault();
          e.target.style.background = 'rgba(142,202,230,0.05)';
          const file = e.dataTransfer.files[0];
          if (file) doImportFile(file, mask);
        },
        onClick: () => { try { fileInput.value = ''; } catch (e) { } fileInput.click(); }
      }, [
        el('div', { style: { fontSize: '32px', marginBottom: '8px' }, text: '📁' }),
        el('div', { style: { fontWeight: '600', color: 'var(--primary-dark)' }, text: '点击选择或拖拽文件到此处' }),
      ]),
      el('div', { class: 'confirm-actions', style: { justifyContent: 'center', gap: '8px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '⚡ 先备份一次',
          title: '立即导出全量 zip 并在本机留存一份，可在设置页一键恢复',
          onClick: async (e) => {
            const btn = e.currentTarget;
            if (btn.disabled) return;
            btn.disabled = true;
            const old = btn.textContent;
            btn.textContent = '备份中…';
            try {
              const { quickBackup } = await import('./settingsExport.js');
              await quickBackup({ silent: true });
            } catch (err) { }
            btn.disabled = false;
            btn.textContent = old;
          }
        }),
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
      ])
    ])
  ]);
  document.body.appendChild(mask);
  mask.appendChild(fileInput);
}

async function doImportParse(file, mask) {
  // JSZip 自托管优先 + 按需补载：即使首屏空闲加载还没跑完、或外部 CDN 不通也能导入备份
  const { ensureJsZipAsync } = await import('../utils/deps.js');
  const JSZip = await ensureJsZipAsync();
  if (!JSZip) { toastError('打包组件加载失败，请检查网络后重试'); return; }
  toastSuccess('正在解析备份文件…');

  try {
    const zip = await JSZip.loadAsync(file);
    const metaFile = zip.file('meta.json');
    if (!metaFile) throw new Error('缺少 meta.json 数据');
    const meta = JSON.parse(await metaFile.async('string'));
    mask.remove();

    // 识别可用模块
    const availableModules = MODULES.filter(m => {
      if (m.key === 'images') return Object.keys(meta.imagesMap || {}).length > 0;
      if (m.key === 'pdfs') return Object.keys(meta.pdfsMap || {}).length > 0;
      if (m.key === 'files') return Object.keys(meta.filesMap || {}).length > 0
        || Object.keys(zip.files).some(p => /^files[\\/]/.test(p) && !zip.files[p].dir);
      const v = meta.localData && meta.localData[m.key];
      if (Array.isArray(v)) return v.length > 0;   // 空数组（如没有大纲）就不给勾选项
      return !!v;
    });

    const selected = new Set(availableModules.map(m => m.key));

    const confirmMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 } }, [
      el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px' } }, [
        el('h3', { text: '恢复哪些数据？' }),
        el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '勾选你要恢复的模块：' }),
        el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '20px' } },
          availableModules.map(m => el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' } }, [
            el('input', { type: 'checkbox', checked: true, onChange: (e) => { if (e.target.checked) selected.add(m.key); else selected.delete(m.key); } }),
            el('span', { text: m.label })
          ]))
        ),
        el('div', { style: { fontSize: '12px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.1)', padding: '8px', borderRadius: '6px', marginBottom: '16px' } }, '✨ 安全合并模式：不会覆盖旧数据，同名内容会自动加上序号。'),
        el('div', { class: 'confirm-actions' }, [
          el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => confirmMask.remove() }),
          el('button', {
            class: 'btn btn-primary', text: '确定恢复',
            onClick: async () => {
              if (selected.size === 0) { toastError('至少选一项'); return; }
              confirmMask.remove();
              // 恢复前要不要备份，交给用户自己决定。
              // 以前这里无条件调 quickBackup()，结果一点「确定恢复」就被拽去系统的「另存为」窗口，
              // 像是被强制导出了一份包；现在改成三选一：先备份 / 直接恢复 / 取消。
              const choice = await confirmBox({
                title: '恢复前是否先备份当前数据？',
                message: '安全合并模式一般不会丢数据。选择「先备份」会再弹出「另存为」窗口，把现有内容另存一份 zip 备用。',
                confirmText: '先备份再恢复',
                cancelText: '取消',
                extra: { label: '直接恢复', value: 'skip' }
              });
              if (!choice) return;                       // 取消，什么都不做
              await doImportApply(zip, meta, Array.from(selected), { backup: choice !== 'skip' });
            }
          })
        ])
      ])
    ]);
    document.body.appendChild(confirmMask);

  } catch (err) {
    console.error(err);
    toastError('解析失败：' + err.message);
  }
}

async function doImportApply(zip, meta, selectedModules, opts = {}) {
  // 是否在导入前自动做一次全量备份：由调用方（恢复前询问框）决定，默认保留旧行为
  const doBackup = opts.backup !== false;
  window.__importing = true;
  try {
    // 0. 导入前全量备份（可选）：覆盖同名文件夹会改写原有记录，先留一份退路
    if (doBackup) {
      let backupOk = false;
      try {
        const { quickBackup } = await import('./settingsExport.js');
        const bk = await quickBackup({ silent: true });
        backupOk = !!(bk && bk.ok);
      } catch (e) {
        console.warn('导入前自动备份失败', e);
      }
      if (!backupOk) {
        // 备份失败不再中止恢复：动态 import 在网络抖动时会失败，
        // 以前这里直接 return，表现为「一个文件夹都导不进去」。恢复本身是安全合并，继续即可。
        toastError('自动备份没能完成（多为网络问题或取消了另存为），恢复仍会继续；可在恢复后到「设置 → 数据备份」手动导出。', { duration: 6000 });
      }
      toastSuccess('已在本机留存导入前备份，可在「设置 → 数据备份」一键恢复', { duration: 4000 });
    }

    // 1. 取出当前所有的本地数据
    const currentTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
    const currentChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
    const currentPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

    // 2. 提取备份数据
    const importTasks = meta.localData?.kg_tasks || [];
    const importChapters = meta.localData?.kg_chapters || [];
    const importPoints = meta.localData?.kg_points || [];

    const taskIdMap = {};
    const chapterIdMap = {};
    const pointIdMap = {};   // 卡片旧 id → 新 id（自定义大纲的 links.cardIds 要用）

    // ============ 工具函数 ============
    function getUniqueName(baseName, existingNames, suffix = '') {
      let cleanBase = String(baseName || '未命名').replace(/\s*\((?:导入|副本)?\d*\)$/g, '').replace(/\s*\(副本\)$/g, '').trim();
      if (!cleanBase) cleanBase = baseName || '未命名';
      if (!existingNames.includes(cleanBase)) return cleanBase;
      let counter = 1;
      let newName = `${cleanBase} (${counter})`;
      while (existingNames.includes(newName)) { counter++; newName = `${cleanBase} (${counter})`; }
      return newName;
    }

    const getPureText = (html) => {
      if (!html) return '';
      const div = document.createElement('div');
      div.innerHTML = html;
      return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
    };

    // ============ 1.5 重名预检（强制分步版） ============
    let decisions = { tasks: new Map(), chapters: new Map(), points: new Map() };
    let customNames = new Map();
    let step = 1; // 1 = 文件夹，2 = 卡片

    while (step <= 2) {
      if (step === 1) {
        // --- 第一步：检测文件夹 ---
        const taskConflicts = [];
        const taskNameMap = new Map();
        currentTasks.filter(t => !t.deletedAt).forEach(t => taskNameMap.set(`${t.parentId || '__root__'}::${t.name}`, t));
        importTasks.forEach(t => {
          const key = `${t.parentId || '__root__'}::${t.name}`;
          if (taskNameMap.has(key)) {
            taskConflicts.push({ incoming: t, existing: taskNameMap.get(key), type: 'task' });
          }
        });

        if (taskConflicts.length > 0) {
          const result = await showConflictResolver(
            { tasks: taskConflicts, chapters: [], points: [] },
            [
              { text: '取消导入', action: 'cancel', class: 'btn-ghost' },
              { text: '下一步 ➡', action: 'next', class: 'btn-primary' }
            ]
          );
          if (!result || result.action === 'cancel') { window.__importing = false; return; }
          // 合并决策
          if (result.decisions?.tasks) result.decisions.tasks.forEach((v, k) => decisions.tasks.set(k, v));
          if (result.customNames) result.customNames.forEach((v, k) => customNames.set(k, v));
        }
        step = 2;

      } else if (step === 2) {
        // --- 第二步：强制检测所有卡片（不管附名还是覆盖） ---
        // 我们先算出目标文件夹映射（用于查重）
        const previewTaskIdMap = {};
        importTasks.forEach(t => {
          const decision = decisions?.tasks?.get(t.id) || 'rename';
          if (decision === 'skip') {
            previewTaskIdMap[t.id] = null;
          } else if (decision === 'overwrite') {
            const existing = currentTasks.find(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null) && x.name === t.name);
            previewTaskIdMap[t.id] = existing ? existing.id : t.id;
          } else {
            previewTaskIdMap[t.id] = 'NEW_FOLDER_PLACEHOLDER'; // 新文件夹
          }
        });

        const pointConflicts = [];
        const pointTextMap = new Map();
        currentPoints.filter(p => !p.deletedAt).forEach(p => {
          const owner = p.taskId || p.chapterId || '__none__';
          pointTextMap.set(`${owner}::${getPureText(p.content)}`, p);
        });

        importPoints.forEach(p => {
          const targetTaskId = previewTaskIdMap[p.taskId];
          if (!targetTaskId) return; // 父文件夹被忽略

          // 如果要去的是全新的文件夹（NEW_FOLDER_PLACEHOLDER），我们依然把它列为“待确认冲突”。
          // 这样你就可以在第二步里，强制给它改名，或者选择覆盖/忽略！
          if (targetTaskId === 'NEW_FOLDER_PLACEHOLDER') {
            // 因为是新文件夹，不存在老数据，existing 给个空壳占位即可
            pointConflicts.push({ incoming: p, existing: { content: '（全新文件夹，无重名）' }, type: 'point' });
          } else {
            // 去老文件夹，正常对比
            const key = `${targetTaskId}::${getPureText(p.content)}`;
            if (pointTextMap.has(key)) {
              pointConflicts.push({ incoming: p, existing: pointTextMap.get(key), type: 'point' });
            }
          }
        });

        if (pointConflicts.length > 0) {
          const result = await showConflictResolver(
            { tasks: [], chapters: [], points: pointConflicts },
            [
              { text: '取消导入', action: 'cancel', class: 'btn-ghost' },
              { text: '⬅ 上一步', action: 'back', class: 'btn-ghost' },
              { text: '完成导入', action: 'finish', class: 'btn-primary' }
            ]
          );
          if (!result || result.action === 'cancel') { window.__importing = false; return; }

          if (result.action === 'back') {
            step = 1; // 回到第一步
            continue;
          }

          if (result.decisions?.points) result.decisions.points.forEach((v, k) => decisions.points.set(k, v));
          if (result.customNames) result.customNames.forEach((v, k) => customNames.set(k, v));
        }
        break; // 完成预检
      }
    }

    window.__finalDecisions = decisions;
    window.__customImportNames = customNames;

    // ============ 2. 处理任务 ============
    // 两遍走：第一遍只定 id / 决策，祖先一律先置空；第二遍再回填 parentId。
    // 旧包的 parentId 是「备份里的 id」，必须换成新 id —— 直接沿用会让子文件夹指向
    // 本机不存在的父级：主栏树（按 parentId 递归）里整片消失，只剩第一个根文件夹，
    // 而侧边栏（孤儿提升为根）却全都能显示，看上去就是「层级错位 + 主栏缺项」。
    for (const t of importTasks) {
      const decision = window.__finalDecisions?.tasks?.get(t.id) || 'rename';
      if (decision === 'skip') { taskIdMap[t.id] = null; continue; }

      const existing = currentTasks.find(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null) && x.name === t.name);

      if (decision === 'overwrite' && existing) {
        Object.assign(existing, t, { id: existing.id, updatedAt: new Date().toISOString() });
        taskIdMap[t.id] = existing.id;
        continue;
      }

      const newId = crypto.randomUUID();
      taskIdMap[t.id] = newId;
      const siblingNames = currentTasks.filter(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null)).map(x => x.name);
      const uniqueName = window.__customImportNames?.get(t.id) || getUniqueName(t.name, siblingNames);

      currentTasks.push({ ...t, id: newId, name: uniqueName, parentId: null, deletedAt: null });
    }

    // 第二遍：parentId 换成新 id；父级被忽略 / 找不到时落到根，至少不会凭空消失
    for (const t of importTasks) {
      const newId = taskIdMap[t.id];
      if (!newId) continue;
      const oldParent = t.parentId || null;
      let finalParent = null;
      if (oldParent) {
        if (taskIdMap[oldParent] !== undefined) finalParent = taskIdMap[oldParent];      // 备份内的父级：走映射
        else if (currentTasks.some(x => x.id === oldParent)) finalParent = oldParent;    // 本来就是本机现有文件夹
      }
      const rec = currentTasks.find(x => x.id === newId);
      if (rec) rec.parentId = finalParent;
    }

    // ============ 3. 处理章节 ============
    for (const c of importChapters) {
      if (taskIdMap[c.taskId] === null) { chapterIdMap[c.id] = null; continue; }
      const finalTaskId = taskIdMap[c.taskId];

      // 如果没有匹配到任务，直接跳过该章节
      if (!finalTaskId) { chapterIdMap[c.id] = null; continue; }

      const decision = window.__finalDecisions?.chapters?.get(c.id) || 'rename';
      if (decision === 'skip') { chapterIdMap[c.id] = null; continue; }

      const existing = currentChapters.find(x => !x.deletedAt && x.taskId === finalTaskId && x.name === c.name);

      if (decision === 'overwrite' && existing) {
        Object.assign(existing, c, { id: existing.id, taskId: finalTaskId, updatedAt: new Date().toISOString() });
        chapterIdMap[c.id] = existing.id;
        continue;
      }

      const newId = crypto.randomUUID();
      chapterIdMap[c.id] = newId;
      const siblingNames = currentChapters.filter(x => !x.deletedAt && x.taskId === finalTaskId).map(x => x.name);
      const uniqueName = window.__customImportNames?.get(c.id) || getUniqueName(c.name, siblingNames);

      currentChapters.push({ ...c, id: newId, taskId: finalTaskId, name: uniqueName });
    }

    // ============ 4. 处理知识点 ============
    for (const p of importPoints) {
      if (chapterIdMap[p.chapterId] === null || taskIdMap[p.taskId] === null) continue;
      const finalTaskId = taskIdMap[p.taskId];
      if (!finalTaskId) continue;

      const decision = window.__finalDecisions?.points?.get(p.id) || 'rename';
      if (decision === 'skip') continue;

      let rawText = getPureText(p.content);

      // 如果用户自定义了名字，优先使用
      let finalContent = window.__customImportNames?.get(p.id) || p.content;

      // 如果用户选了覆盖
      if (decision === 'overwrite') {
        const existing = currentPoints.find(x => {
          if (x.deletedAt) return false;
          const ownerMatch = (x.taskId === finalTaskId) || (x.chapterId === finalTaskId);
          return ownerMatch && getPureText(x.content) === rawText;
        });

        if (existing) {
          // 覆盖旧卡片
          Object.assign(existing, p, {
            id: existing.id,
            taskId: finalTaskId,
            chapterId: finalTaskId,
            contentFormat: p.contentFormat || 'html',
            explanationFormat: p.explanationFormat || (String(p.explanation || '').trim().startsWith('<') ? 'html' : (p.explanation ? 'text' : 'html')),
            updatedAt: new Date().toISOString()
          });
          pointIdMap[p.id] = existing.id;
          continue;
        }
      }

      // 附名 / 新文件夹 / 忽略之外的正常新建
      const newPointId = crypto.randomUUID();
      pointIdMap[p.id] = newPointId;
      currentPoints.push({
        ...p,
        id: newPointId,
        taskId: finalTaskId,
        chapterId: finalTaskId,
        content: finalContent,
        contentFormat: p.contentFormat || 'html',
        explanationFormat: p.explanationFormat || (String(p.explanation || '').trim().startsWith('<') ? 'html' : (p.explanation ? 'text' : 'html'))
      });
    }

    // ============ 4b. 自定义大纲（层级 + 卡片引用全部换成新 id） ============
    if (selectedModules.includes('kg_custom_outlines')) {
      try {
        const importOutlines = meta.localData?.kg_custom_outlines || [];
        if (importOutlines.length > 0) {
          const currentOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');

          // 老包里的 outline.taskId 可能没有：从它包含的卡片反推归属文件夹
          const deriveTask = (o) => {
            const ids = [];
            (o.links || []).forEach(l => (l.cardIds || []).forEach(id => { const n = pointIdMap[id]; if (n) ids.push(n); }));
            const hit = currentPoints.find(p => ids.includes(p.id));
            return hit ? (hit.taskId || hit.chapterId || null) : null;
          };
          const mapTask = (tid) => {
            if (!tid) return null;
            if (taskIdMap[tid] === null) return null;          // 该文件夹被用户忽略
            if (taskIdMap[tid]) return taskIdMap[tid];
            return currentTasks.some(t => t.id === tid) ? tid : null;
          };

          const resolvedTask = new Map();
          importOutlines.forEach(o => {
            resolvedTask.set(o.id, o.taskId ? mapTask(o.taskId) : deriveTask(o));
          });

          // 同名去重（同一个包重复导入不会变两份）
          const existKey = new Set(currentOutlines.map(o => `${o.taskId || ''}|${o.text || ''}`));

          const kept = importOutlines.filter(o => {
            const tid = resolvedTask.get(o.id);
            if (!tid) return false;                             // 找不到归属文件夹，丢掉
            if (existKey.has(`${tid}|${o.text || ''}`)) return false;
            existKey.add(`${tid}|${o.text || ''}`);
            return true;
          });

          // 先统一分配新 id，再挂父子关系
          const outlineIdMap = {};
          kept.forEach((o, idx) => {
            outlineIdMap[o.id] = 'ol_' + Date.now() + '_' + (idx + 1) + Math.random().toString(36).slice(2, 5);
          });

          const newOutlines = kept.map(o => ({
            ...o,
            id: outlineIdMap[o.id],
            taskId: resolvedTask.get(o.id),
            parentId: (o.parentId && outlineIdMap[o.parentId]) || null,
            collapsed: !!o.collapsed,
            links: (o.links || []).map(l => ({
              ...l,
              cardIds: (l.cardIds || []).map(id => pointIdMap[id]).filter(Boolean),
              startId: pointIdMap[l.startId] || null,
              endId: pointIdMap[l.endId] || null
            })).filter(l => (l.cardIds || []).length > 0 || l.startId || l.endId)
          }));

          localStorage.setItem('kg_custom_outlines', JSON.stringify([...currentOutlines, ...newOutlines]));
          console.log(`✅ 恢复自定义大纲 ${newOutlines.length} 个（原 ${importOutlines.length} 个）`);
        }
      } catch (e) {
        console.warn('恢复自定义大纲失败', e);
      }
    }

    // ============ 5a. 先导 PDF ============
    const pdfIdMap = {};
    const needPdfFiles = selectedModules.includes('pdfs') || selectedModules.includes('images')
      || selectedModules.includes('kg_folder_pdfs') || Object.keys(meta.pdfsMap || {}).length > 0;
    if (needPdfFiles) {
      const pdfFolder = zip.folder('pdfs');
      if (pdfFolder) {
        // 递归扫描 pdfs/ 下全部层级（与 images/ 一致按资料库文件夹树归档）
        const pdfFiles = Object.keys(zip.files)
          .filter(p => /^pdfs[\\/]/.test(p) && !zip.files[p].dir)
          .map(p => ({ path: p.replace(/^pdfs[\\/]/, '').replace(/\\/g, '/'), file: zip.files[p] }));
        const existingPdfs = await dbAll('pdfs');
        const existingNames = existingPdfs.map(p => p.name);

        // 新包（v12 起）文件名不带 id，靠 meta.pdfsMap[*].path 反查；旧包仍是 名字_id.pdf
        const pathToId = {};
        Object.keys(meta.pdfsMap || {}).forEach(id => {
          const p = meta.pdfsMap[id] && meta.pdfsMap[id].path;
          if (p) pathToId[p] = id;
        });

        for (const { path, file } of pdfFiles) {
          let oldPdfId = pathToId[path] || null;
          let pdfMeta = oldPdfId ? (meta.pdfsMap?.[oldPdfId] || null) : null;

          if (!oldPdfId) {
            // 旧包兜底：文件名尾部带 4 位或完整 uuid
            const match = file.name.match(/_([A-Za-z0-9-]{4,36})\.pdf$/i);
            if (!match) {
              // Windows 下包内分隔符可能是 \，再按 filename 匹配一次 manifest
              const byName = Object.keys(pathToId).find(k => k.replace(/\\/g, '/').endsWith('/' + file.name) || k === file.name);
              if (byName) { oldPdfId = pathToId[byName]; pdfMeta = meta.pdfsMap?.[oldPdfId] || null; }
            } else {
              const raw = match[1];
              if (raw.length <= 6) {
                const fullKey = Object.keys(meta.pdfsMap || {}).find(k => k.slice(0, 4) === raw);
                if (fullKey) { oldPdfId = fullKey; pdfMeta = meta.pdfsMap[fullKey]; }
              } else if (meta.pdfsMap?.[raw]) {
                oldPdfId = raw; pdfMeta = meta.pdfsMap[raw];
              }
            }
          }
          if (!oldPdfId) { console.warn('跳过无法识别归属的 PDF', path); continue; }

          const newPdfId = crypto.randomUUID();
          pdfIdMap[oldPdfId] = newPdfId;

          const pdfBlob = await file.async('blob');

          let finalName = (pdfMeta && pdfMeta.name)
            || file.name.replace(/_[A-Za-z0-9-]{4,36}\.pdf$/i, '') + '.pdf'
            || '导入的文档.pdf';
          if (!/\.pdf$/i.test(finalName)) finalName += '.pdf';
          if (existingNames.includes(finalName)) {
            const extIdx = finalName.lastIndexOf('.');
            const base = extIdx > -1 ? finalName.slice(0, extIdx) : finalName;
            const ext = extIdx > -1 ? finalName.slice(extIdx) : '.pdf';
            let counter = 1;
            while (existingNames.includes(`${base} (${counter})${ext}`)) { counter++; }
            finalName = `${base} (${counter})${ext}`;
          }
          existingNames.push(finalName);

          await dbPut('pdfs', { id: newPdfId, blob: pdfBlob, name: finalName, createdAt: (pdfMeta && pdfMeta.createdAt) || new Date().toISOString() });
        }
      }
    }

    // ============ 5a-2. 导入 DOC/ZIP/其他附件 ============
    // 旧备份包把 PDF 也放在 files/ 里（名字只有 4 位 id）。这里识别出来直接还原成
    // pdfs 表记录，并补进 pdfIdMap —— 不然恢复后卡片附件/文件夹 PDF 都指不到文件。
    const otherFileIdMap = {};
    const needPdf = needPdfFiles;
    if (selectedModules.includes('files') || needPdf) {
      const filesFolder = zip.folder('files');
      if (filesFolder) {
        // 递归扫描 files/ 下全部层级（v14 起按资料库文件夹树归档；旧版平铺包照常识别）
        const files = Object.keys(zip.files)
          .filter(p => /^files[\\/]/.test(p) && !zip.files[p].dir)
          .map(p => zip.files[p]);
        const existingFiles = await dbAll('attachments');
        const existingNames = new Set(existingFiles.map(f => f.name || ''));
        const existingPdfs = await dbAll('pdfs');
        const existingPdfNames = existingPdfs.map(p => p.name || '');

        // v14：filesMap[*].path 记了精确路径，文件名不匹配时按路径兜底
        const pathToFileId = {};
        Object.keys(meta.filesMap || {}).forEach(id => {
          const rel = meta.filesMap[id] && meta.filesMap[id].path;
          if (rel) pathToFileId[String(rel).replace(/\\/g, '/')] = id;
        });

        for (const file of files) {
          const match = String(file.name || '').match(/_([a-zA-Z0-9-]{4,36})(\.[^.]+)?$/i);
          const relPath = String(file.name || '').replace(/\\/g, '/').replace(/^files\//, '');
          let oldFileId = pathToFileId[relPath] || (match ? match[1] : null);
          if (!oldFileId) continue;
          const ext = match ? (match[2] || '') : '';
          let fileMeta = meta.filesMap?.[oldFileId] || null;
          if (!fileMeta && oldFileId.length <= 6) {
            const fullKey = Object.keys(meta.filesMap || {}).find(k => k.slice(0, 4) === oldFileId);
            if (fullKey) { oldFileId = fullKey; fileMeta = meta.filesMap[fullKey]; }
          }
          const metaName = String((fileMeta && fileMeta.name) || '');
          const isPdf = ext.toLowerCase() === '.pdf' || (fileMeta && fileMeta.kind === 'pdf') || /\.pdf$/i.test(metaName);

          const blob = await file.async('blob');

          if (isPdf) {
            if (!needPdf) continue;   // 用户没勾任何跟 PDF 有关的模块
            const newPdfId = crypto.randomUUID();
            pdfIdMap[oldFileId] = newPdfId;

            let finalName = metaName || (file.name.replace(/_[A-Za-z0-9-]{4,36}(\.pdf)?$/i, '') + '.pdf') || '导入的文档.pdf';
            if (!/\.pdf$/i.test(finalName)) finalName += '.pdf';
            if (existingPdfNames.includes(finalName)) {
              const b = finalName.replace(/\.pdf$/i, '');
              let counter = 1;
              while (existingPdfNames.includes(`${b} (${counter}).pdf`)) { counter++; }
              finalName = `${b} (${counter}).pdf`;
            }
            existingPdfNames.push(finalName);
            await dbPut('pdfs', { id: newPdfId, blob, name: finalName, createdAt: (fileMeta && fileMeta.createdAt) || new Date().toISOString() });
            continue;
          }

          if (!selectedModules.includes('files')) continue;

          const newFileId = crypto.randomUUID();
          otherFileIdMap[oldFileId] = newFileId;
          let finalName = metaName || `导入附件${ext}`;
          if (existingNames.has(finalName)) {
            const extIdx = finalName.lastIndexOf('.');
            const base = extIdx > -1 ? finalName.slice(0, extIdx) : finalName;
            const ext2 = extIdx > -1 ? finalName.slice(extIdx) : '';
            let counter = 1;
            while (existingNames.has(`${base} (${counter})${ext2}`)) { counter++; }
            finalName = `${base} (${counter})${ext2}`;
          }
          existingNames.add(finalName);

          await dbPut('attachments', {
            id: newFileId, blob, name: finalName,
            kind: (fileMeta && fileMeta.kind) || 'file', ext: (fileMeta && fileMeta.ext) || ext,
            createdAt: (fileMeta && fileMeta.createdAt) || new Date().toISOString(),
          });
        }
      }
    }

    // ============ 5b. 再导图片 ============
    if (selectedModules.includes('images')) {
      // 递归扫描 images/ 下全部层级（v13 起按资料库文件夹树 + 原图/标注后图 归档；旧版平铺包照常识别）
      const imgFiles = Object.keys(zip.files)
        .filter(p => /^images[\\/]/.test(p) && !zip.files[p].dir)
        .map(p => zip.files[p]);
      if (imgFiles.length) {
        const groupedImages = {};
        imgFiles.forEach(f => {
          const fullPath = String(f.name || '').replace(/\\/g, '/');
          const match = fullPath.match(/(.+)_([a-zA-Z0-9]{4})_(original|annotated|stroke|paperstroke)\.png$/i);
          if (match) {
            const id = match[2];
            if (!groupedImages[id]) groupedImages[id] = {};
            groupedImages[id][match[3].toLowerCase()] = f;
          }
        });
        // v13：meta.imagesMap[*].paths 记了精确路径，文件名不匹配时按路径兜底
        Object.keys(meta.imagesMap || {}).forEach(id => {
          const paths = meta.imagesMap[id] && meta.imagesMap[id].paths;
          if (!paths) return;
          Object.keys(paths).forEach(kind => {
            const rel = String(paths[kind] || '').replace(/\\/g, '/');
            const f = rel && zip.file(rel);
            if (f && !f.dir) {
              if (!groupedImages[id]) groupedImages[id] = {};
              if (!groupedImages[id][kind]) groupedImages[id][kind] = f;
            }
          });
        });

        for (const id of Object.keys(groupedImages)) {
          const group = groupedImages[id];
          const imgMeta = meta.imagesMap[id] || {};
          let originalBlob = null, annotatedBlob = null, strokeBlob = null, paperStrokeBlob = null;
          if (group.original) originalBlob = await group.original.async('blob');
          if (group.annotated) annotatedBlob = await group.annotated.async('blob');
          if (group.stroke) strokeBlob = await group.stroke.async('blob');
          if (group.paperstroke) paperStrokeBlob = await group.paperstroke.async('blob');

          const mappedPdfId = imgMeta.pdfId ? (pdfIdMap[imgMeta.pdfId] || imgMeta.pdfId) : null;

          await dbPut('images', {
            id: id, name: imgMeta.name || `导入图片_${id.slice(0, 4)}`,
            originalBlob: originalBlob || annotatedBlob, annotatedBlob: annotatedBlob || originalBlob,
            strokeBlob: strokeBlob || undefined, paperStrokeBlob: paperStrokeBlob || undefined,
            width: imgMeta.width || 800, height: imgMeta.height || 600, dpr: imgMeta.dpr || 1,
            source: imgMeta.source || 'imported', group: imgMeta.group || '',
            type: imgMeta.type || 'image', pdfId: mappedPdfId, pdfName: imgMeta.pdfName || '',
            createdAt: imgMeta.createdAt || new Date().toISOString()
          });
        }
      }
    }

    // ============ 5c. 重建 PDF 引用 ============
    if (Object.keys(pdfIdMap).length > 0) {
      currentPoints.forEach(p => {
        if (Array.isArray(p.pdfFiles)) p.pdfFiles = p.pdfFiles.map(pf => ({ ...pf, id: pdfIdMap[pf.id] || pf.id }));
      });
    }

    // 重建 attachments[].storedFileId
    if (Object.keys(otherFileIdMap).length > 0) {
      currentPoints.forEach(p => {
        if (Array.isArray(p.attachments)) {
          p.attachments = p.attachments.map(a => ({ ...a, storedFileId: otherFileIdMap[a.storedFileId] || a.storedFileId }));
        }
      });
    }

    // ============ 5c-2. 文件夹里的 PDF（挂载记录、页数、状态标签）============
    if (selectedModules.includes('kg_folder_pdfs')) {
      const incoming = Array.isArray(meta.localData && meta.localData.kg_folder_pdfs) ? meta.localData.kg_folder_pdfs : [];
      if (incoming.length) {
        let currentFp = [];
        try { currentFp = JSON.parse(localStorage.getItem('kg_folder_pdfs') || '[]'); } catch (e) { currentFp = []; }

        const foldersAlsoImported = selectedModules.includes('kg_tasks');
        const namesByFolder = new Map();
        const namesIn = (folderId) => {
          const k = String(folderId || '');
          if (!namesByFolder.has(k)) {
            namesByFolder.set(k, currentFp.filter(x => !x.deletedAt && String(x.folderId || '') === k).map(x => String(x.name || '')));
          }
          return namesByFolder.get(k);
        };

        for (const f of incoming) {
          if (!f || !f.pdfId) continue;

          let newFolderId = f.folderId || null;
          if (foldersAlsoImported) {
            if (f.folderId && taskIdMap[f.folderId] === null) continue;  // 目标文件夹被忽略了
            newFolderId = (f.folderId && taskIdMap[f.folderId]) || newFolderId;
          }

          const newPdfId = pdfIdMap[f.pdfId] || f.pdfId;
          // 同一文件夹里已经挂着同一份文件：跳过，别恢复出重复行
          if (currentFp.some(x => !x.deletedAt && (x.folderId || null) === newFolderId && x.pdfId === newPdfId)) continue;

          const names = namesIn(newFolderId);
          const base = String(f.name || '未命名 PDF');
          let finalName = base;
          let counter = 1;
          while (names.some(n => n.toLowerCase() === finalName.toLowerCase())) {
            finalName = `${base} (${counter})`;
            counter++;
          }
          names.push(finalName);

          currentFp.push({
            id: crypto.randomUUID(),
            pdfId: newPdfId,
            folderId: newFolderId,
            name: finalName,
            pages: f.pages || 0,
            order: typeof f.order === 'number' ? f.order : names.length - 1,
            statusTags: Array.isArray(f.statusTags) ? f.statusTags : [],
            createdAt: f.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
        }

        localStorage.setItem('kg_folder_pdfs', JSON.stringify(currentFp));
      }
    }

    // ============ 6. 还原大纲 / 书签 / 胶带 / 纸张 / 文字 ============
    // 直接内联写入，避免动态 import 在网络抖动时失败导致整个恢复中断（原 outlineStore.js 的去重/迁移逻辑）
    const saveOutline = (id, val) => {
      if (!id) return false;
      try { localStorage.setItem('kg_outline_' + id, JSON.stringify(val)); return true; }
      catch (e) { console.error('大纲存储失败', e); return false; }
    };
    const saveBookmarks = (id, val) => {
      if (!id) return false;
      try { localStorage.setItem('kg_outline_bookmarks_' + id, JSON.stringify(val)); return true; }
      catch (e) { console.error('书签存储失败', e); return false; }
    };
    const fileIdMap = {};
    Object.assign(fileIdMap, pdfIdMap || {});
    if (typeof otherFileIdMap === 'object' && otherFileIdMap) Object.assign(fileIdMap, otherFileIdMap);

    const importOutlines = meta.localData?.kg_outlines || meta.localData?.kg_pdf_outlines || {};
    Object.entries(importOutlines).forEach(([oldFileId, val]) => {
      saveOutline(fileIdMap[oldFileId] || oldFileId, val);
    });

    const importBookmarks = meta.localData?.kg_outline_bookmarks || {};
    Object.entries(importBookmarks).forEach(([oldFileId, val]) => {
      saveBookmarks(fileIdMap[oldFileId] || oldFileId, val);
    });

    const restorePrefixed = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      Object.entries(obj).forEach(([k, v]) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } });
    };
    restorePrefixed(meta.localData?.kg_tape);
    restorePrefixed(meta.localData?.kg_paper);
    restorePrefixed(meta.localData?.kg_text);

    // ============ 6b. 刷题中心（kg_quiz：题目/分类/收藏/掌握度/记录/设置） ============
    if (selectedModules.includes('kg_quiz')) {
      applyQuizImportData(meta.localData?.kg_quiz);
    }

    // ============ 7. 兜底 ============
    currentPoints.forEach(p => {
      if (p.contentFormat === undefined) p.contentFormat = String(p.content || '').includes('<') ? 'html' : 'text';
      if (p.explanationFormat === undefined) {
        const s = String(p.explanation || '').trim();
        p.explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
      }
      if (p.outline === undefined) p.outline = null;
    });

    // ============ 8. 保存 ============
    localStorage.setItem('kg_tasks', JSON.stringify(currentTasks));
    localStorage.setItem('kg_chapters', JSON.stringify(currentChapters));
    localStorage.setItem('kg_points', JSON.stringify(currentPoints));

    window.__importing = false;
    toastSuccess('合并成功，文件夹层级已按备份对齐，正在刷新…');
    await flushCardsThenReload(400);

  } catch (err) {
    console.error(err);
    toastError('恢复失败：' + err.message);
    window.__importing = false;
  }
}

async function doImportFile(file, mask) {
  const ext = file.name.split('.').pop().toLowerCase();
  mask.remove();

  if (ext === 'zip') {
    // 走原有 ZIP 恢复逻辑
    doImportParse(file, el('div'));
  }
  else if (ext === 'json') {
    toastSuccess('正在解析 JSON 数据...');
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      // 兼容两种结构：纯数据对象，或者备份包里的 localData
      const tasks = data.tasks || data.localData?.kg_tasks || [];
      const chapters = data.chapters || data.localData?.kg_chapters || [];
      const points = data.points || data.localData?.kg_points || [];
      const quizPack = data.kg_quiz || data.localData?.kg_quiz || null;

      if (!quizPack && tasks.length === 0 && chapters.length === 0 && points.length === 0) {
        toastError('JSON 内未找到有效知识点数据'); return;
      }
      if (quizPack) applyQuizImportData(quizPack);

      // 导入逻辑（按 ID 合并）
      if (tasks.length > 0 || chapters.length > 0 || points.length > 0) {
        mergeImportedData(tasks, chapters, points);
      } else {
        toastSuccess('已合并刷题中心数据，正在刷新…');
        await flushCardsThenReload(400);
      }
    } catch (e) { toastError('JSON 解析失败：' + e.message); }
  }
  else if (ext === 'md' || ext === 'txt') {
    toastSuccess('正在解析文本...');
    try {
      const text = await file.text();
      parseMarkdownOrText(text, file.name.replace(/\.[^/.]+$/, ""));
    } catch (e) { toastError('读取失败：' + e.message); }
  }
  else if (ext === 'html') {
    toastSuccess('正在解析 HTML...');
    try {
      const text = await file.text();
      parseHtml(text, file.name.replace(/\.[^/.]+$/, ""));
    } catch (e) { toastError('读取失败：' + e.message); }
  }
  else if (ext === 'pdf') {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
      el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '340px', textAlign: 'center' } }, [
        el('h3', { text: '📄 正在解析 PDF' }),
        el('div', { id: 'pdf-import-status', style: { fontSize: '13px', color: 'var(--text-2)', margin: '16px 0' }, text: '准备中...' }),
        el('div', { style: { width: '100%', height: '8px', background: '#eee', borderRadius: '4px', overflow: 'hidden' } }, [
          el('div', { id: 'pdf-import-bar', style: { width: '0%', height: '100%', background: 'var(--primary)', transition: 'width 0.2s' } })
        ])
      ])
    ]);
    document.body.appendChild(mask);

    const statusEl = document.getElementById('pdf-import-status');
    const barEl = document.getElementById('pdf-import-bar');

    try {
      const buf = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
      const total = pdf.numPages;

      let fullText = '';
      const pageImages = []; //存储每一页的截图

      for (let i = 1; i <= total; i++) {
        statusEl.textContent = `正在读取第 ${i} / ${total} 页...`;
        barEl.style.width = `${Math.round((i / total) * 100)}%`;

        const page = await pdf.getPage(i);

        // 1. 渲染整页为高清图片并存库
        const vp = page.getViewport({ scale: 2 });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;

        const imgBlob = await new Promise(r => c.toBlob(r, 'image/png'));
        const imgId = crypto.randomUUID();
        await dbPut('images', {
          id: imgId, originalBlob: imgBlob, annotatedBlob: imgBlob,
          width: c.width, height: c.height, dpr: 2, createdAt: new Date().toISOString()
        });
        pageImages.push(imgId); // 存下图片 ID 供后面绑定

        // 2. 尝试提取文字
        const content = await page.getTextContent();
        let pageText = content.items.map(item => item.str).join(' ').trim();

        // 3. 如果没文字，用 OCR 提取
        if (pageText.length < 10) {
          statusEl.textContent = `第 ${i} / ${total} 页无原生文字，正在进行 OCR 识别...`;
          const { ocrRecognize } = await import('../utils/deps.js');
          const result = await ocrRecognize(imgBlob, 'chi_sim+eng', {
            logger: m => {
              if (m.status === 'recognizing text') {
                statusEl.textContent = `第 ${i} / ${total} 页 OCR 识别中... ${Math.round(m.progress * 100)}%`;
              }
            }
          });
          pageText = result.data.text.trim();
        }

        fullText += pageText + '\n\n';
      }

      mask.remove();

      if (!fullText.trim()) {
        toastError('未识别到任何有效文字');
        return;
      }

      //将识别出的文字和生成的整页截图一起传给解析器
      await parseMarkdownOrText(fullText, file.name.replace(/\.[^/.]+$/, ""), pageImages);

    } catch (e) {
      mask.remove();
      console.error(e);
      toastError('PDF 解析失败：' + e.message);
    }
  }
  else {
    toastError('不支持的文件格式');
  }
}

//智能解析纯文本 / Markdown（支持提取图片）
async function parseMarkdownOrText(text, filename, images = []) {
  const lines = text.split('\n');
  const pointsToAdd = [];
  let currentContent = '';

  lines.forEach(line => {
    line = line.trim();
    if (line.startsWith('#') || line.startsWith('===') || line.startsWith('---')) {
      if (currentContent) { pointsToAdd.push(currentContent); currentContent = ''; }
      return;
    }
    if (line === '') {
      if (currentContent) { pointsToAdd.push(currentContent); currentContent = ''; }
    } else {
      const cleanLine = line.replace(/^(\d+\.|\-|\*)\s*/, '');
      currentContent += (currentContent ? '\n' : '') + cleanLine;
    }
  });
  if (currentContent) pointsToAdd.push(currentContent);

  if (pointsToAdd.length === 0) { toastError('未找到有效文本'); return; }

  // 章节层已废弃：卡片直接落在新建的「导入_文件名」文件夹下
  const task = store.createTask({ name: `导入_${filename}` });

  //遍历生成知识点，并分配图片
  for (let i = 0; i < pointsToAdd.length; i++) {
    const content = pointsToAdd[i].slice(0, 1000);
    const imageIds = [];

    // 如果传入了图片（针对 PDF 的整页截图，或者 HTML 里的图）
    // 这里我们做简单映射：如果图片数量等于段落数量，就一一对应；
    // 否则，如果只有一张图，就全给第一个知识点。
    if (images.length > 0) {
      if (images.length === pointsToAdd.length) {
        imageIds.push(images[i]);
      } else if (images.length === 1) {
        imageIds.push(images[0]);
      } else {
        // 多图多段落随机分配，或者按比例分配
        imageIds.push(images[Math.floor(i * images.length / pointsToAdd.length)]);
      }
    }

    store.createPoint({
      taskId: task.id,
      content: content,
      imageIds: imageIds //存入图文附件
    });
  }

  toastSuccess(`成功导入 ${pointsToAdd.length} 个知识点！${images.length > 0 ? `(包含 ${images.length} 张截图)` : ''}`);
  await flushCardsThenReload(400);
}

//智能解析 HTML
function parseHtml(html, filename) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  // 获取所有文本内容
  const text = doc.body.innerText || doc.body.textContent || '';
  parseMarkdownOrText(text, filename);
}

// JSON 合并逻辑（带重名弹窗 + 决策执行）
async function mergeImportedData(tasks, chapters, points) {
  const existingTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
  const existingChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
  const existingPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

  const taskIdMap = {};
  const chapterIdMap = {};

  // ============ 工具函数 ============
  const getUniqueName = (baseName, usedSet, suffix = '') => {
    let cleanBase = String(baseName || '未命名').replace(/\s*\((?:导入|副本)?\d*\)$/g, '').replace(/\s*\(副本\)$/g, '').trim();
    if (!cleanBase) cleanBase = baseName || '未命名';
    if (!usedSet.has(cleanBase)) return cleanBase;
    let counter = 1;
    let name = `${cleanBase} (${counter})`;
    while (usedSet.has(name)) { counter++; name = `${cleanBase} (${counter})`; }
    return name;
  };

  const getPureText = (html) => {
    if (!html) return '';
    const div = document.createElement('div');
    div.innerHTML = html;
    return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
  };

  // ============ 1. 重名预检 ============
  const conflicts = { tasks: [], chapters: [], points: [] };

  const taskNameMap = new Map();
  existingTasks.filter(t => !t.deletedAt).forEach(t => {
    taskNameMap.set(`${t.parentId || '__root__'}::${t.name}`, t);
  });
  tasks.forEach(t => {
    const key = `${t.parentId || '__root__'}::${t.name || '未命名文件夹'}`;
    if (taskNameMap.has(key)) conflicts.tasks.push({ incoming: t, existing: taskNameMap.get(key), type: 'task' });
  });

  const chapterNameMap = new Map();
  existingChapters.filter(c => !c.deletedAt).forEach(c => {
    chapterNameMap.set(`${c.taskId}::${c.name}`, c);
  });
  chapters.forEach(c => {
    const key = `${c.taskId}::${c.name || '未命名文件夹'}`;
    if (chapterNameMap.has(key)) conflicts.chapters.push({ incoming: c, existing: chapterNameMap.get(key), type: 'chapter' });
  });

  const pointTextMap = new Map();
  existingPoints.filter(p => !p.deletedAt).forEach(p => {
    const owner = p.taskId || p.chapterId || '__none__';
    pointTextMap.set(`${owner}::${getPureText(p.content)}`, p);
  });
  points.forEach(p => {
    // 目标归属要等文件夹决策完才确定；这里先按备份里的归属找同名卡片
    const owner = p.taskId || p.chapterId || '__none__';
    const key = `${owner}::${getPureText(p.content)}`;
    if (pointTextMap.has(key)) {
      conflicts.points.push({ incoming: p, existing: pointTextMap.get(key), type: 'point' });
    }
  });

  const totalConflicts = conflicts.tasks.length + conflicts.chapters.length + conflicts.points.length;
  let decisions = null;
  let customNames = null;

  if (totalConflicts > 0) {
    const result = await showConflictResolver(conflicts);
    if (!result) return; // 取消导入
    decisions = result.decisions;
    customNames = result.customNames;
  }

  // ============ 2. 处理任务 ============
  const existingTaskIds = new Set(existingTasks.map(t => t.id));
  const existingTaskNames = new Set(existingTasks.map(t => t.name || ''));
  const newTasks = [];

  tasks.forEach(t => {
    if (!t || !t.id) return;
    const decision = decisions?.tasks?.get(t.id) || 'rename';

    const existing = existingTasks.find(x =>
      !x.deletedAt &&
      (x.parentId || null) === (t.parentId || null) &&
      x.name === t.name
    );

    if (decision === 'skip') {
      taskIdMap[t.id] = null;
      return;
    }

    // 覆盖模式：保留原 ID 和名字
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, t, { id: existing.id, updatedAt: new Date().toISOString() });
      taskIdMap[t.id] = existing.id;
      return;
    }

    // 附名模式
    const customName = customNames?.get(t.id);
    const finalName = customName || getUniqueName(t.name || '未命名文件夹', existingTaskNames);
    existingTaskNames.add(finalName);

    const newId = existingTaskIds.has(t.id) ? crypto.randomUUID() : t.id;
    taskIdMap[t.id] = newId;
    newTasks.push({ ...t, id: newId, name: finalName, createdAt: t.createdAt || new Date().toISOString() });
  });

  // 父子关系重映射：嵌套文件夹导入后 parentId 必须指向「新 id」，否则层级会断
  const remapParent = (obj) => {
    if (obj && obj.parentId && taskIdMap[obj.parentId] !== undefined) obj.parentId = taskIdMap[obj.parentId];
  };
  newTasks.forEach(remapParent);
  existingTasks.forEach(remapParent);

  // ============ 3. 处理章节 ============
  const existingChapterIds = new Set(existingChapters.map(c => c.id));
  const newChapters = [];
  const chapterNamesByTask = {};
  existingChapters.forEach(c => {
    const tid = c.taskId || '__none__';
    (chapterNamesByTask[tid] = chapterNamesByTask[tid] || new Set()).add(c.name || '');
  });

  chapters.forEach(c => {
    if (!c || !c.id) return;
    if (taskIdMap[c.taskId] === null) { chapterIdMap[c.id] = null; return; }

    const decision = decisions?.chapters?.get(c.id) || 'rename';

    // 强制使用映射后的任务 ID
    const mappedTaskId = taskIdMap[c.taskId];
    if (!mappedTaskId) { chapterIdMap[c.id] = null; return; }

    const nameSet = (chapterNamesByTask[mappedTaskId] = chapterNamesByTask[mappedTaskId] || new Set());
    const existing = existingChapters.find(x => !x.deletedAt && x.taskId === mappedTaskId && x.name === c.name);

    if (decision === 'skip') { chapterIdMap[c.id] = null; return; }

    // 覆盖模式
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, c, { id: existing.id, taskId: mappedTaskId, updatedAt: new Date().toISOString() });
      chapterIdMap[c.id] = existing.id;
      return;
    }

    // 附名模式
    const customName = customNames?.get(c.id);
    const finalName = customName || getUniqueName(c.name || '未命名文件夹', nameSet);
    nameSet.add(finalName);

    const newId = existingChapterIds.has(c.id) ? crypto.randomUUID() : c.id;
    chapterIdMap[c.id] = newId;
    newChapters.push({ ...c, id: newId, taskId: mappedTaskId, name: finalName, createdAt: c.createdAt || new Date().toISOString() });
  });

  // ============ 4. 处理知识点 ============
  const existingPointIds = new Set(existingPoints.map(p => p.id));
  const newPoints = [];

  // 仅基于 mappedTaskId 来归类
  const contentByTask = {};
  existingPoints.forEach(p => {
    if (p.deletedAt) return;
    const k = p.taskId || p.chapterId || '__none__';
    (contentByTask[k] = contentByTask[k] || new Set()).add(getPureText(p.content));
  });

  points.forEach(p => {
    if (!p || !p.id) return;
    if (chapterIdMap[p.chapterId] === null || taskIdMap[p.taskId] === null) return;

    const decision = decisions?.points?.get(p.id) || 'rename';

    // 强制使用映射后的归属，丢弃所有原 p.taskId
    const finalTaskId = taskIdMap[p.taskId];
    if (!finalTaskId) return;

    const set = (contentByTask[finalTaskId] = contentByTask[finalTaskId] || new Set());
    const pure = getPureText(p.content);

    // 严格在当前目标 task 下找重名
    const existing = existingPoints.find(x => {
      if (x.deletedAt) return false;
      // 强制双向匹配一致性
      const ownerMatch = (x.taskId === finalTaskId) || (x.chapterId === finalTaskId);
      return ownerMatch && getPureText(x.content) === pure;
    });

    if (decision === 'skip') return;

    // 覆盖模式：保留原名，覆盖内容
    // 如果选了覆盖，且找到了同名卡片
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, p, {
        id: existing.id,
        taskId: finalTaskId,
        chapterId: finalTaskId,
        updatedAt: new Date().toISOString()
      });
      return; // 注意：在 forEach 里，return 就等同于 continue，直接进入下一张卡片
    }

    // 附名模式
    let finalContent = customNames?.get(p.id) || p.content || '';
    if (!customNames?.has(p.id) && pure) {
      let counter = 1;
      let candidate = `${finalContent} (${counter})`;
      while (existingPoints.some(x =>
        !x.deletedAt &&
        ((x.taskId === finalTaskId) || (x.chapterId === finalTaskId)) &&
        getPureText(x.content) === getPureText(candidate)
      ) || set.has(getPureText(candidate))) {
        counter++;
        candidate = `${finalContent} (${counter})`;
        if (counter > 500) break;
      }
      finalContent = candidate;
    }

    set.add(getPureText(finalContent));

    // format 兜底
    let contentFormat = p.contentFormat;
    if (contentFormat === undefined) contentFormat = String(p.content || '').includes('<') ? 'html' : 'text';
    let explanationFormat = p.explanationFormat;
    if (explanationFormat === undefined) {
      const s = String(p.explanation || '').trim();
      explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
    }

    const newId = existingPointIds.has(p.id) ? crypto.randomUUID() : p.id;
    newPoints.push({
      ...p,
      id: newId,
      taskId: finalTaskId,
      chapterId: finalTaskId, // 强制保持一致
      content: finalContent,
      contentFormat,
      explanationFormat,
      outline: p.outline === undefined ? null : p.outline,
    });
  });

  // ============ 5. 保存 ============
  localStorage.setItem('kg_tasks', JSON.stringify([...existingTasks, ...newTasks]));
  localStorage.setItem('kg_chapters', JSON.stringify([...existingChapters, ...newChapters]));
  localStorage.setItem('kg_points', JSON.stringify([...existingPoints, ...newPoints]));

  toastSuccess(`成功导入 ${newTasks.length} 个文件夹, ${newChapters.length} 个子文件夹, ${newPoints.length} 张卡片！`);
  await flushCardsThenReload(400);
}

// ============ 导入重名冲突处理弹窗 ============
function showConflictResolver(conflicts, footerButtons = []) {
  return new Promise((resolve) => {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const box = el('div', {
      class: 'confirm-box confirm-box--compact',
      style: { maxWidth: '680px', width: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: '16px' }
    });

    const decisions = { tasks: new Map(), chapters: new Map(), points: new Map() };
    const customNames = new Map();

    const isRealConflict = (it) => !!(it.existing && it.existing.id !== 'PLACEHOLDER');

    // 同名项的默认处理方式：记住上次的选择（首次保守用「另存 (1)」）。
    // 真冲突才套用这个默认值，全新内容始终新建。
    const MODE_KEY = 'kg_import_conflict_mode';
    let curMode = (() => {
      try {
        const v = localStorage.getItem(MODE_KEY);
        return (v === 'overwrite' || v === 'rename') ? v : 'rename';
      } catch (e) { return 'rename'; }
    })();
    const saveMode = (m) => { try { localStorage.setItem(MODE_KEY, m); } catch (e) { } };

    const initDecision = (type, items) => {
      items.forEach(it => decisions[type].set(it.incoming.id, isRealConflict(it) ? curMode : 'rename'));
    };
    initDecision('tasks', conflicts.tasks);
    initDecision('chapters', conflicts.chapters);
    initDecision('points', conflicts.points);

    const total = conflicts.tasks.length + conflicts.chapters.length + conflicts.points.length;

    // 区分步骤标题
    const isFirstStep = conflicts.tasks.length > 0;
    const titleText = isFirstStep ? `第 1 步：处理文件夹重名 (${total}处)` : `第 2 步：处理卡片内容 (${total}处)`;

    box.appendChild(el('h3', {
      text: `⚠️ ${titleText}`,
      style: { margin: '0 0 6px 0', fontSize: '16px' }
    }));

    // 说明文字
    box.appendChild(el('div', {
      text: isFirstStep
        ? '下方每一项都可以单独选「覆盖」或「另存 (1)」，也可以先用下面两个按钮一次性设好。'
        : '同名卡片同理：可逐项选覆盖或另存，也可以整批设置。',
      style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' }
    }));

    // 本次处理方式：两个明确的单选按钮，一键切全部，并记住上次选择
    const modeHint = el('span', { style: { fontSize: '11px', color: 'var(--text-2)', marginLeft: '4px' } });
    const modeBtnRename = el('button', { class: 'btn btn-sm btn-ghost', text: '另存为 (1)', onClick: () => applyMode('rename') });
    const modeBtnOverwrite = el('button', { class: 'btn btn-sm btn-ghost', text: '覆盖旧项', onClick: () => applyMode('overwrite') });
    const modeRow = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '8px', padding: '6px 8px', background: 'rgba(142,202,230,.08)', border: '1px solid rgba(142,202,230,.25)', borderRadius: '6px' }
    }, [
      el('span', { style: { fontSize: '12px', fontWeight: '600' }, text: '同名项统一处理：' }),
      modeBtnRename, modeBtnOverwrite, modeHint,
    ]);
    const paintMode = () => {
      const on = 'btn btn-sm btn-primary', off = 'btn btn-sm btn-ghost';
      modeBtnRename.className = curMode === 'rename' ? on : off;
      modeBtnOverwrite.className = curMode === 'overwrite' ? on : off;
      modeHint.textContent = curMode === 'overwrite'
        ? '→ 用备份里的版本更新旧项，卡片不删除，层级会一并修正'
        : '→ 旧项保持不动，导入内容另存为「名字 (1)」';
    };
    function applyMode(m) {
      curMode = m;
      saveMode(m);
      ['tasks', 'chapters', 'points'].forEach(type => conflicts[type].forEach(it => {
        decisions[type].set(it.incoming.id, isRealConflict(it) ? m : 'rename');
      }));
      paintMode();
      renderList();
    }
    paintMode();
    box.appendChild(modeRow);

    // 全局工具栏
    const toolbar = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px', borderBottom: '1px dashed rgba(0,0,0,.1)', paddingBottom: '10px' } });
    const makeBatchBtn = (icon, label, value, color) => el('button', {
      class: 'btn btn-sm btn-ghost',
      style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px', lineHeight: '1', height: '26px', minHeight: '26px', padding: '0 10px', fontSize: '12px', background: color || 'var(--bg)' },
      onClick: () => {
        ['tasks', 'chapters', 'points'].forEach(type => conflicts[type].forEach(it => {
          // 「覆盖」只作用于已存在同名项；全新内容保持新建，避免显示成「覆盖旧项目」
          if (value === 'overwrite' && !isRealConflict(it)) return;
          decisions[type].set(it.incoming.id, value);
        }));
        if (value !== 'skip') { curMode = value; saveMode(value); paintMode(); }
        renderList();
      }
    }, [
      el('span', { text: icon, style: { display: 'inline-flex', alignItems: 'center', height: '14px', lineHeight: '1', fontSize: '12px' } }),
      el('span', { text: label, style: { display: 'inline-flex', alignItems: 'center', lineHeight: '1' } }),
    ]);
    toolbar.appendChild(makeBatchBtn('✅', '全部另存 (1)', 'rename', 'rgba(142,202,230,.15)'));
    toolbar.appendChild(makeBatchBtn('🔄', '全部覆盖旧项（修正层级用这个）', 'overwrite', 'rgba(255,209,102,.28)'));
    toolbar.appendChild(makeBatchBtn('⏭', '全部忽略', 'skip', 'rgba(239,71,111,.1)'));
    box.appendChild(toolbar);

    const listWrap = el('div', { style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' } });

    const collapsedGroups = new Set();   // 折叠状态：tasks / chapters / points

    const renderGroup = (title, type, items) => {
      if (items.length === 0) return null;
      const isCollapsed = collapsedGroups.has(type);
      const group = el('div', { style: { border: '1px solid rgba(0,0,0,.08)', borderRadius: '6px', padding: '6px 8px', background: 'var(--card)' } });
      const toggleGroup = () => {
        if (collapsedGroups.has(type)) collapsedGroups.delete(type); else collapsedGroups.add(type);
        renderList();
      };
      const headRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: isCollapsed ? '0' : '4px' } });

      headRow.appendChild(el('span', {
        text: isCollapsed ? '▶' : '▼',
        style: { width: '12px', flex: 'none', textAlign: 'center', fontSize: '10px', color: 'var(--text-2)', cursor: 'pointer' },
        onClick: (e) => { e.stopPropagation(); toggleGroup(); }
      }));

      const groupCb = el('input', {
        type: 'checkbox', checked: true, style: { width: '16px', height: '16px', cursor: 'pointer', margin: 0 },
        onChange: (e) => {
          items.forEach(it => decisions[type].set(it.incoming.id,
            e.target.checked ? (isRealConflict(it) ? curMode : 'rename') : 'skip'));
          renderList();
        }
      });
      headRow.appendChild(groupCb);
      headRow.appendChild(el('span', {
        text: `${title} (${items.length})${isCollapsed ? ' · 已折叠' : ''}`,
        style: { fontWeight: '600', fontSize: '13px', flex: '1', cursor: 'pointer', userSelect: 'none' },
        onClick: () => toggleGroup()
      }));

      const makeMiniBtn = (label, val) => el('button', { class: 'btn btn-sm btn-ghost', text: label, style: { fontSize: '11px', padding: '2px 6px', minHeight: 'auto', height: '22px' }, onClick: () => { items.forEach(it => decisions[type].set(it.incoming.id, val)); renderList(); } });
      headRow.appendChild(makeMiniBtn('附名', 'rename'));
      headRow.appendChild(makeMiniBtn('覆盖', 'overwrite'));
      group.appendChild(headRow);

      const body = el('div', { style: { display: isCollapsed ? 'none' : 'block' } });
      group.appendChild(body);

      items.forEach(it => {
        const current = decisions[type].get(it.incoming.id) || 'rename';
        const isChecked = current !== 'skip';
        const customName = customNames.get(it.incoming.id);
        const nameOf = (obj) => type === 'points' ? ((obj.content || '').replace(/<[^>]+>/g, '').trim().slice(0, 40) || '未命名') : (obj.name || obj.content || '未命名');

        // 判断是否真的是“已存在同名”
        const isRealConflict = it.existing && it.existing.id !== 'PLACEHOLDER';

        const row = el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 4px 4px 12px', borderTop: '1px dashed rgba(0,0,0,.04)', fontSize: '12px', cursor: 'pointer', opacity: isChecked ? '1' : '0.5' } });

        row.appendChild(el('input', { type: 'checkbox', checked: isChecked, style: { width: '14px', height: '14px', cursor: 'pointer', margin: 0 }, onChange: (e) => { decisions[type].set(it.incoming.id, e.target.checked ? (isRealConflict ? curMode : 'rename') : 'skip'); renderList(); } }));

        const titleBox = el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', overflow: 'hidden' } });
        titleBox.innerHTML = `<div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; ${customName ? 'color:var(--primary-dark);' : ''}">
          📥 ${customName || nameOf(it.incoming)} ${customName ? '<span style="font-size:10px; background:rgba(142,202,230,.2); padding:1px 4px; border-radius:4px; margin-left:4px;">已自定义</span>' : ''}
        </div>
        <div style="font-size:11px; color:${isRealConflict ? 'var(--danger)' : 'var(--text-2)'}; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${isRealConflict ? '⚠️ 已存在同名' : '✨ 全新内容'}
        </div>`;
        row.appendChild(titleBox);

        if (isChecked) {
          // 根据类型，定制绝对无歧义的文案
          let optRename = '另存为新项目「名字 (1)」';
          let optOverwrite = '覆盖同名旧项目';

          if (type === 'tasks') {
            optRename = '另存为「名字 (1)」';
            optOverwrite = '覆盖旧文件夹';
          } else if (type === 'points') {
            optRename = '另存为新卡片「名字 (1)」';
            optOverwrite = '覆盖旧卡片';
          }

          const select = el('select', {
            style: { fontSize: '12px', padding: '2px 4px', borderRadius: '4px', border: '1px solid #ccc', background: 'var(--bg)', color: 'var(--text-1)' },
            onChange: (e) => {
              decisions[type].set(it.incoming.id, e.target.value);
              if (e.target.value === 'skip') renderList();
            }
          }, [
            el('option', { value: 'rename', text: optRename, selected: current === 'rename' }),
            el('option', { value: 'overwrite', text: optOverwrite, selected: current === 'overwrite' }),
            el('option', { value: 'skip', text: '忽略此项目', selected: current === 'skip' }),
          ]);

          select.addEventListener('click', (e) => e.stopPropagation());
          row.appendChild(select);

          // 编辑按钮
          const editBtn = el('button', {
            class: 'btn btn-sm btn-ghost',
            text: '✏️',
            style: { padding: '0 6px', height: '22px', minHeight: '22px', fontSize: '12px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.1)' },
            onClick: (e) => {
              e.preventDefault(); e.stopPropagation();
              const oldName = customName || nameOf(it.incoming);
              const promptResult = prompt('请输入新的名称（当前：' + oldName + '）：', oldName);
              if (promptResult !== null) {
                const trimmed = promptResult.trim();
                if (trimmed && trimmed !== oldName) {
                  customNames.set(it.incoming.id, trimmed);
                  decisions[type].set(it.incoming.id, 'rename');
                } else if (!trimmed) {
                  customNames.delete(it.incoming.id);
                }
                renderList();
              }
            }
          });
          row.appendChild(editBtn);
        } else {
          row.appendChild(el('span', { text: '⏭ 已跳过', style: { fontSize: '12px', color: 'var(--text-2)' } }));
        }
        body.appendChild(row);
      });
      return group;
    };

    function renderList() {
      const keepTop = listWrap.scrollTop;
      listWrap.innerHTML = '';
      const gt = renderGroup('📁 文件夹', 'tasks', conflicts.tasks);
      if (gt) listWrap.appendChild(gt);
      const gc = renderGroup('📁 子文件夹', 'chapters', conflicts.chapters);
      if (gc) listWrap.appendChild(gc);
      const gp = renderGroup('💡 知识点', 'points', conflicts.points);
      if (gp) listWrap.appendChild(gp);
      listWrap.scrollTop = keepTop;
    }
    renderList();
    box.appendChild(listWrap);

    // ================= 底部按钮区域 =================
    const footer = el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px', borderTop: '1px solid #eee', paddingTop: '12px' } });

    footerButtons.forEach(btnConf => {
      // 我们可以根据步骤动态改名，让按钮更直观
      let btnText = btnConf.text;
      if (btnConf.action === 'next') btnText = '下一步 ➡';
      if (btnConf.action === 'finish') btnText = '完成导入';

      footer.appendChild(el('button', {
        class: `btn ${btnConf.class || 'btn-ghost'}`,
        text: btnText,
        style: btnConf.style || {},
        onClick: () => {
          mask.remove();
          resolve({ action: btnConf.action, decisions, customNames });
        }
      }));
    });

    // 兜底取消按钮
    if (!footerButtons.some(b => b.text === '取消导入')) {
      footer.appendChild(el('button', { class: 'btn btn-ghost', text: '取消导入', onClick: () => { mask.remove(); resolve(null); } }));
    }

    box.appendChild(footer);
    mask.appendChild(box);
    document.body.appendChild(mask);
  });
}


// ============ 一键恢复上次备份 ============
export async function restoreLastBackup() {
  let rec = null;
  try {
    const { dbGet } = await import('../db.js');
    rec = await dbGet('backups', 'last_auto_backup');
  } catch (e) { }
  if (!rec || !rec.blob) {
    toastError('本机还没有自动留存的备份。请先点一次「📦 导出数据」全量包，之后就能一键恢复了。');
    return;
  }
  const ago = Math.floor((Date.now() - new Date(rec.savedAt).getTime()) / 86400000);
  const when = new Date(rec.savedAt).toLocaleString();
  const ok = await confirmBox({
    title: '↩️ 恢复上次备份',
    message: `备份时间：${when}${ago > 0 ? `（${ago} 天前）` : ''}\n卡片数：${rec.points || '未知'}\n大小：${(rec.size / 1024 / 1024).toFixed(1)} MB\n\n恢复采用安全合并模式，不会删除现有数据。覆盖前会先生成本地快照。确定继续吗？`,
    confirmText: '确定恢复', danger: true
  });
  if (!ok) return;
  // 恢复前先留一份当前数据快照
  try {
    const items = ['kg_tasks', 'kg_chapters', 'kg_points', 'kg_custom_outlines', 'kg_inbox', 'kg_settings', 'kg_quiz_questions', 'kg_quiz_materials', 'kg_quiz_folders', 'kg_quiz_favorites', 'kg_quiz_mastery', 'kg_quiz_records', 'kg_quiz_sessions', 'kg_quiz_settings'];
    const data = {};
    items.forEach(k => { try { data[k] = JSON.parse(localStorage.getItem(k) || '[]'); } catch { data[k] = []; } });
    localStorage.setItem('kg_restore_snapshot', JSON.stringify({ at: new Date().toISOString(), data }));
  } catch (e) { console.warn('恢复前快照失败', e); }

  try {
    const fakeFile = new File([rec.blob], rec.name || 'last_backup.zip', { type: 'application/zip' });
    await doImportParse(fakeFile, el('div'));
  } catch (e) {
    toastError('恢复失败：' + e.message);
  }
}
