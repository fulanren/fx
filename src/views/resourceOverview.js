


import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { dbGet, dbPut, dbDelete, dbAll } from '../db.js';
import { navigate } from '../router.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { uuid } from '../utils/id.js';

export async function renderResourceOverview() {
    const view = document.getElementById('view');
    clear(view);
    document.getElementById('page-title').textContent = '📁 资源总览';
    document.getElementById('btn-back').classList.remove('hidden');
    document.getElementById('btn-back').onclick = () => history.back();

    let allFiles = [];
    let currentFilter = 'all';
    let searchQuery = '';
    let viewMode = 'tree';
    let isMulti = false;
    let selectedIds = new Set();
    let fileTags = JSON.parse(localStorage.getItem('kg_file_tags') || '{}');
    let currentTagFilter = 'all';
    // 树状视图里被收起的文件夹分组（按名路径记忆；默认全展开，旧版收起记忆不再沿用）
    let collapsedSections = new Set();
    try { collapsedSections = new Set(JSON.parse(localStorage.getItem('kg_resource_group_collapsed_v2') || '[]')); } catch { collapsedSections = new Set(); }
    const saveCollapsedSections = () => {
        try { localStorage.setItem('kg_resource_group_collapsed_v2', JSON.stringify([...collapsedSections])); } catch { /* 忽略存储限制 */ }
    };
    let visibleGroupPaths = [];

    // 图片懒加载共享 observer（整个页面只建 1 个；每次重绘前断开重建，避免残留旧节点）
    let _sharedImgObserver = null;
    const _lazyImgRecords = new WeakMap();

    view.appendChild(el('div', { style: { padding: '20px', textAlign: 'center', color: 'var(--text-2)' }, text: '正在扫描资料库...' }));

    // 并行读两个表；卡片直接走内存门面，避免再把整份 kg_points 大 JSON 反序列化一遍
    const [allImages, allPdfs] = await Promise.all([dbAll('images'), dbAll('pdfs')]);
    const imgMap = new Map(allImages.map(i => [i.id, i]));
    const pdfMap = new Map(allPdfs.map(p => [p.id, p]));
    // 章节层已废弃：直接读全量卡片，用 taskId 反查所属文件夹（支持无限嵌套路径）
    const tasks = store.getTasks();
    const taskMap = new Map(tasks.map(t => [t.id, t]));
    const allPoints = (store.getPoints() || []).filter(p => p && !p.deletedAt);

    // 提取一段富文本 HTML 里所有 data-img-id（正文插图只以 data-img-id 引用，不进 imageIds）
    function extractRichImgIds(html) {
        const out = [];
        if (typeof html !== 'string' || html.indexOf('data-img-id') < 0) return out;
        const re = /data-img-id=["']([^"']+)["']/g;
        let m;
        while ((m = re.exec(html)) !== null) out.push(m[1]);
        return out;
    }

    // —— 自愈：把「未归属的孤儿真实图片」还原回它原本所在的文件夹卡片 ——
    // 现象（用户截图）：文件夹分组里只剩灰色「数据丢失」占位（点进去报"图片数据丢失"），
    //   而真实缩略图全跑到「未归属」；部分真实图虽带正确的文件夹标签，仍显示"未关联卡片"。
    // 根因：卡片 imageIds / compositeImageIds / 正文 data-img-id 里残留失效 id（images 表查不到），
    //   而真实图片记录仍在 images 表、自身 group 已指向正确文件夹，只是没被任何卡片引用。
    // 修复（见 taskPathMap 之后的自愈块）：
    //   ① 正文里有效但未被引用的图片补进 imageIds；
    //   ② 卡片各来源的失效 id，用「同文件夹(group 匹配)的孤儿真实图片」按位置回填；
    //   ③ 仍匹配不到的失效 id 才移除，避免继续显示灰色占位。
    //   ④ pdf_ 开头的 id 是 PDF 页面动态引用、允许查不到，予以保留。
    let healedCount = 0;

    // 任务即文件夹：用 kg_tasks 的 parentId 向上拼出「任务名路径」作为文件夹层级（如 1/2）
    function buildTaskPathMap(taskList) {
        const byId = new Map(taskList.map(t => [t.id, t]));
        function pathOf(t, guard) {
            guard = guard || new Set();
            if (!t || guard.has(t.id)) return '';
            guard.add(t.id);
            const name = t.name || '';
            if (t.parentId && byId.has(t.parentId)) {
                const p = pathOf(byId.get(t.parentId), guard);
                return p ? (p + '/' + name) : name;
            }
            return name;
        }
        const m = new Map();
        taskList.forEach(t => m.set(t.id, pathOf(t)));
        return m;
    }
    const taskPathMap = buildTaskPathMap(tasks);

    // —— 自愈主逻辑（依赖 taskPathMap 的文件夹名路径）——
    // 收集「孤儿真实图片」：images 表里有实体 blob、但没被任何卡片引用的图片。
    // 先扫出所有仍被有效引用的 id（imageIds / compositeImageIds / 正文 data-img-id / pdfFiles）。
    const _referencedIds = new Set();
    for (const p of allPoints) {
        (p.imageIds || []).forEach(id => _referencedIds.add(id));
        (p.compositeImageIds || []).forEach(id => _referencedIds.add(id));
        [...extractRichImgIds(p.content), ...extractRichImgIds(p.explanation)].forEach(id => _referencedIds.add(id));
        (p.pdfFiles || []).forEach(pdf => { if (pdf && pdf.id) _referencedIds.add(pdf.id); });
    }
    // 孤儿池：按图片自带的 group（文件夹名路径）分桶；group 为空的单列，供无线索时兜底
    const orphanBuckets = new Map(); // group -> [rec]
    const orphanNoGroup = [];
    for (const rec of allImages) {
        if (rec.type === 'pdf_placeholder') continue;
        if (_referencedIds.has(rec.id)) continue;
        if (!rec.originalBlob && !rec.annotatedBlob) continue; // 没有实体，不算可还原的真实图
        const g = (rec.group || '').trim();
        if (g) {
            if (!orphanBuckets.has(g)) orphanBuckets.set(g, []);
            orphanBuckets.get(g).push(rec);
        } else {
            orphanNoGroup.push(rec);
        }
    }
    const isPdfPhId = (id) => typeof id === 'string' && id.indexOf('pdf_') === 0;
    // 从某个文件夹桶里取一张孤儿图（用完桶再退回无分组池）
    function takeOrphan(folder) {
        const b = orphanBuckets.get(folder);
        if (b && b.length) return b.shift();
        if (orphanNoGroup.length) return orphanNoGroup.shift();
        return null;
    }

    for (const point of allPoints) {
        // 该卡片的文件夹名路径（与图片 group 同一口径）
        const folder = taskPathMap.get(point.taskId) || '';
        const ids = Array.isArray(point.imageIds) ? point.imageIds : [];
        const compIds = Array.isArray(point.compositeImageIds) ? point.compositeImageIds : [];

        // 正文里"有效但未进 imageIds"的图片，先补进 imageIds（旧逻辑保留）
        const richValid = [...new Set([...extractRichImgIds(point.content), ...extractRichImgIds(point.explanation)])]
            .filter(id => imgMap.has(id) && imgMap.get(id).type !== 'pdf_placeholder' && !ids.includes(id));

        // imageIds 的失效 id（images 表查不到、且非 pdf_ 动态引用）
        const deadIds = ids.filter(id => !imgMap.has(id) && !isPdfPhId(id));
        // compositeImageIds 的失效 id
        const deadComp = compIds.filter(id => !imgMap.has(id) && !isPdfPhId(id));

        // 正文 data-img-id 里的失效 id（图片被删/换 id，HTML 里留着旧引用）
        const deadRich = [...new Set([...extractRichImgIds(point.content), ...extractRichImgIds(point.explanation)])]
            .filter(id => !imgMap.has(id) && !isPdfPhId(id));

        const need = deadIds.length + deadComp.length + deadRich.length;
        if (!need && !richValid.length) continue;

        // 修复顺序：imageIds 失效位 → composite 失效位 → 正文失效位 → 剩余正文有效图
        // 统一从一个"回填队列"取：优先正文有效图，其次同文件夹孤儿图
        const refill = [...richValid];
        const grab = () => {
            const r = refill.length ? refill.shift() : takeOrphan(folder);
            if (r) _referencedIds.add(r.id); // 已写回卡片，标记为已引用，避免再出现在手动关联候选里
            return r;
        };

        let patched = 0;
        // 回填不到图时保留原失效 id（显示为灰色占位，仍可手动重新关联），绝不静默丢弃用户引用
        const fixedIds = ids.map(id => {
            if (!imgMap.has(id) && !isPdfPhId(id)) { const r = grab(); if (r) { patched++; return r.id; } return id; }
            return id;
        });
        const fixedComp = compIds.map(id => {
            if (!imgMap.has(id) && !isPdfPhId(id)) { const r = grab(); if (r) { patched++; return r.id; } return id; }
            return id;
        });

        // 正文 HTML 里的失效 data-img-id 替换成回填的真实 id
        let newContent = point.content, newExplain = point.explanation;
        const rewriteRich = (html) => {
            if (typeof html !== 'string' || html.indexOf('data-img-id') < 0) return html;
            return html.replace(/data-img-id=["']([^"']+)["']/g, (full, id) => {
                if (imgMap.has(id) || isPdfPhId(id)) return full;
                const r = grab();
                if (r) { patched++; return full.replace(id, r.id); }
                return full; // 无图可补，保留原样（下面仍会作为 lost 占位显示）
            });
        };
        newContent = rewriteRich(newContent);
        newExplain = rewriteRich(newExplain);
        // 剩余正文有效图（richValid 未被消耗的）追加进 imageIds
        while (refill.length) { fixedIds.push(refill.shift()); patched++; }

        if (patched) {
            point.imageIds = fixedIds;
            point.compositeImageIds = fixedComp;
            point.content = newContent;
            point.explanation = newExplain;
            try { store.updatePoint(point.id, { imageIds: fixedIds, compositeImageIds: fixedComp, content: newContent, explanation: newExplain }); }
            catch (e) { console.warn('[资源总览] 图片自愈写回失败', e); }
            healedCount += patched;
        }
    }

    let lostCount = 0;

    // 同一个文件 id 可能被同张卡片重复引用（imageIds 与 compositeImageIds 都含它、数组内重复），
    // 或被多张卡片引用。列表按【文件 id】去重只显示一行，避免「勾一个却选中一堆」。
    const seenFileKeys = new Set();
    function pushFile(entry) {
        // 同一文件被同文件夹的多张卡片重复引用只留一行；
        // 但被不同文件夹的卡片引用时各留一行，否则筛选其它文件夹会一张都看不到。
        const key = entry.type + ':' + entry.id + '|' + (entry.pointFolder || '') + '|' + ((entry.rec && entry.rec.group) || '');
        if (seenFileKeys.has(key)) return false;
        seenFileKeys.add(key);
        allFiles.push(entry);
        return true;
    }

    function pickName(obj, fallback) {
        if (!obj) return fallback;
        return obj.name || obj.pdfName || obj.filename || obj.title || fallback;
    }

    allPoints.forEach(point => {
        const task = taskMap.get(point.taskId) || taskMap.get(point.chapterId);
        const taskName = task ? (task.name || task.id) : '未归属文件夹';
        const chapterName = '';
        // 维度A：卡片所属文件夹 = 该卡片 taskId 对应任务的名路径（用 parentId 拼出，如 1/2）
        const pointFolder = taskPathMap.get(point.taskId) || '';
        const _startIdx = allFiles.length;

        // 记录引用来源（img/composite/pdf/rich），复制到其它文件夹时挂回对应数组
        const imgRefs = [
            ...(point.imageIds || []).map(id => ({ id, kind: 'img' })),
            ...(point.compositeImageIds || []).map(id => ({ id, kind: 'composite' }))
        ];
        // 富文本正文 / 解析里的插图只以 data-img-id 写在 HTML 中，并不会进 imageIds 数组。
        // 必须一并扫描，否则这些图片会在下面「补扫 images 表」时被误判成「未归属」，
        // 用户看到的就是「文件夹里只剩灰色丢失占位、真实图全跑到未归属」。
        const _refSeen = new Set(imgRefs.map(r => r.id));
        for (const id of [...extractRichImgIds(point.content), ...extractRichImgIds(point.explanation)]) {
            if (_refSeen.has(id)) continue;
            _refSeen.add(id);
            imgRefs.push({ id, kind: 'rich' });
        }
        imgRefs.forEach(({ id, kind }) => {
            if (imgMap.has(id)) {
                const rec = imgMap.get(id);
                if (rec.type === 'pdf_placeholder') {
                    pushFile({ type: 'pdf', id: rec.pdfId || id, rec: pdfMap.get(rec.pdfId) || { id: rec.pdfId || id, name: pickName(rec, rec.pdfId || id), blob: null }, taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: kind });
                } else {
                    pushFile({ type: 'img', id, rec, taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: kind });
                }
            } else {
                const isPdfPh = typeof id === 'string' && id.indexOf('pdf_') === 0;
                if (isPdfPh) {
                    if (pushFile({ type: 'pdf', id, rec: { id, name: id, pdfName: id, blob: null, lost: true }, taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: kind })) lostCount++;
                } else {
                    if (pushFile({ type: 'img', id, rec: { id, name: '图片_' + String(id).slice(0, 6), blob: null, lost: true }, taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: kind })) lostCount++;
                }
            }
        });

        (point.pdfFiles || []).forEach(pdf => {
            if (pdfMap.has(pdf.id)) {
                pushFile({ type: 'pdf', id: pdf.id, rec: pdfMap.get(pdf.id), taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: 'pdf' });
            } else {
                if (pushFile({ type: 'pdf', id: pdf.id, rec: { id: pdf.id, name: pickName(pdf, 'PDF_' + String(pdf.id).slice(0, 6)), pdfName: pickName(pdf, 'PDF'), blob: null, lost: true }, taskName, chapterName, pointContent: point.content, pointId: point.id, pointFolder, refKind: 'pdf' })) lostCount++;
            }
        });
        // 维度B：卡片内文件夹 = 图片/PDF 自身的 group（批量移动写入，目前多未赋值）
        // 同时记录 taskId 与卡片路径，供右侧标签点击跳转 / 筛选
        for (let i = _startIdx; i < allFiles.length; i++) {
            allFiles[i].pointFolder = pointFolder;
            allFiles[i].taskId = point.taskId;
            allFiles[i].fileGroup = (allFiles[i].rec && allFiles[i].rec.group) || '';
        }
    });

    // 未关联到任何卡片的文件也要露出：从「图片来源」面板导入的图片/PDF、
    // 富文本编辑窗口插图、以及新建卡片未保存时的暂存图，都只落在 images/pdfs 表却不在 imageIds 里。
    // 上面按卡片扫描看不到它们，这里补扫两张表，按 id 去重后归到「未归属」。
    const linkedIds = new Set(allFiles.map(f => f.type + ':' + f.id));
    for (const rec of allImages) {
        if (linkedIds.has('img:' + rec.id)) continue;
        if (rec.type === 'pdf_placeholder') {
            const pid = rec.pdfId || rec.id;
            if (!linkedIds.has('pdf:' + pid)) {
                pushFile({ type: 'pdf', id: pid, rec: pdfMap.get(pid) || { id: pid, name: pickName(rec, rec.pdfId || pid), blob: null }, taskName: '未归属文件夹', chapterName: '', pointContent: '（未关联卡片）', pointId: '', pointFolder: '', refKind: 'orphan' });
                linkedIds.add('pdf:' + pid);
            }
            continue;
        }
        pushFile({ type: 'img', id: rec.id, rec, taskName: '未归属文件夹', chapterName: '', pointContent: '（未关联卡片）', pointId: '', pointFolder: '', refKind: 'orphan' });
        linkedIds.add('img:' + rec.id);
    }
    for (const rec of allPdfs) {
        if (linkedIds.has('pdf:' + rec.id)) continue;
        pushFile({ type: 'pdf', id: rec.id, rec, taskName: '未归属文件夹', chapterName: '', pointContent: '（未关联卡片）', pointId: '', pointFolder: '', refKind: 'orphan' });
        linkedIds.add('pdf:' + rec.id);
    }

    view.innerHTML = '';

    if (allFiles.length === 0) {
        view.appendChild(el('div', { class: 'empty', text: '系统里还没有上传过任何图片或 PDF 附件（含未关联卡片的文件）。' }));
        return;
    }

    // 若本次自愈把失效引用重新接回了真实图片，给出提示
    if (healedCount > 0) {
        view.appendChild(el('div', { style: { padding: '6px 11px', background: '#E8F6EC', color: '#1B7A3D', fontSize: '11px', lineHeight: '1.4', borderBottom: '1px solid rgba(0,0,0,.06)' }, text: '✅ 已自动还原 ' + healedCount + ' 处图片：把「未归属」里带正确文件夹归属的真实图片接回了原卡片的失效引用，灰色「数据丢失」占位与「未归属」重复项已消除。' }));
    }

    // 若存在仅留关联记录（内容丢失）的附件，顶部给出醒目提示
    if (lostCount > 0) {
        view.appendChild(el('div', { style: { padding: '6px 11px', background: '#FFF4E5', color: '#B26A00', fontSize: '11px', lineHeight: '1.4', borderBottom: '1px solid rgba(0,0,0,.06)' }, text: '⚠️ 仍有 ' + lostCount + ' 个附件找不到实际内容（既无本体、也无同文件夹的可还原图片），点开详情可手动重新关联到一张真实图片。' }));
    }

    // ================= 2. 顶部工具栏 =================
    const topBar = el('div', { class: 'kg-res-bar', style: { padding: '4px 10px', background: 'var(--card)', borderBottom: '2px solid #8ECAE6', boxShadow: '0 1px 0 rgba(142,202,230,.25)', display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center', position: 'sticky', top: '0', zIndex: '10' } });
    view.appendChild(topBar);

    const searchInput = el('input', {
        type: 'text', placeholder: '🔍 搜索文件名或知识点内容...',
        style: { flex: '1', minWidth: '140px', height: '24px', boxSizing: 'border-box', padding: '2px 10px', borderRadius: '12px', border: '1px solid rgba(0,0,0,.1)', fontSize: '12px', outline: 'none' },
        onInput: (e) => { searchQuery = e.target.value.toLowerCase(); renderContent(); }
    });
    topBar.appendChild(searchInput);

    const filterGroup = el('div', { style: { display: 'flex', gap: '2px', background: 'var(--bg)', padding: '1px', borderRadius: '6px' } }, [
        el('button', { class: 'btn btn-sm btn-primary', text: '全部', onClick: (e) => { currentFilter = 'all'; updateFilterBtns(e.target); renderContent(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '📄 PDF', onClick: (e) => { currentFilter = 'pdf'; updateFilterBtns(e.target); renderContent(); } }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '🖼 图片', onClick: (e) => { currentFilter = 'img'; updateFilterBtns(e.target); renderContent(); } })
    ]);
    topBar.appendChild(filterGroup);

    const viewToggle = el('button', {
        class: 'btn btn-sm btn-ghost', text: '📋 列表', title: '切换视图', onClick: (e) => {
            viewMode = viewMode === 'tree' ? 'flat' : 'tree';
            e.target.textContent = viewMode === 'tree' ? '📋 列表' : '🗂 树状';
            renderContent();
        }
    });
    topBar.appendChild(viewToggle);

    // 总展收：一键收起 / 展开当前所有文件夹分组（双向切换，状态记忆）
    let collapseAllBtn = null;
    const updateCollapseAllBtn = () => {
        if (!collapseAllBtn) return;
        const anyOpen = visibleGroupPaths.some(p => !collapsedSections.has(p));
        collapseAllBtn.textContent = anyOpen ? '▸ 全部收起' : '▾ 全部展开';
        collapseAllBtn.title = anyOpen ? '收起所有文件夹分组' : '展开所有文件夹分组';
    };
    collapseAllBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '▸ 全部收起', title: '一键收起 / 展开所有文件夹分组',
        onClick: () => {
            if (!visibleGroupPaths.length) return;
            const anyOpen = visibleGroupPaths.some(p => !collapsedSections.has(p));
            visibleGroupPaths.forEach(p => {
                if (anyOpen) collapsedSections.add(p); else collapsedSections.delete(p);
            });
            saveCollapsedSections();
            renderContent();
        }
    });
    topBar.appendChild(collapseAllBtn);

    // ===== 文件夹过滤：可切换「按文件所属文件夹 / 按卡片所属文件夹」两个维度 =====
    // groupDim: 'file' = 图片/PDF 自身所属文件夹; 'point' = 卡片(知识点)所属文件夹
    let groupDim = 'point';   // 'point'=按所属卡片的文件夹；'file'=按卡片内(图片/PDF)的文件夹
    let currentGroupFilter = 'all';
    let folderById = new Map();       // namePath -> 树节点（同路径合并后代表节点）
    let folderIdByPath = new Map();  // namePath -> 首个匹配 taskId（兼容旧调用）
    const collapsedFolders = new Set(); // 下拉里被折叠的文件夹 namePath

    function groupOf(f) {
        return (groupDim === 'point' ? f.pointFolder : f.fileGroup) || '';
    }
    // 判断资源在当前维度下的文件夹路径是否落在「选中文件夹节点」及其所有子文件夹内。
    // 下拉 value 用「任务名路径」(如 11/22)，资源记录 pointFolder / fileGroup 同为名路径，
    // 父带子 = 等于选中路径，或以 选中路径 + '/' 开头。
    function inFolder(g, sel) {
        return !!g && (g === sel || g.startsWith(sel + '/'));
    }

    // 文件夹筛选：同名合并成一个节点，点开后再选具体是哪一条完整路径
    const groupBox = el('div', { style: { position: 'relative' } });
    const groupBtn = el('button', {
        class: 'btn btn-sm btn-ghost',
        style: { display: 'flex', alignItems: 'center', gap: '6px', maxWidth: '220px' },
        title: '选择文件夹筛选'
    });
    const groupBtnText = el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: '📁 全部文件夹' });
    groupBtn.appendChild(groupBtnText);
    groupBtn.appendChild(el('span', { text: '▾', style: { flexShrink: '0', fontSize: '10px' } }));
    const groupPanel = el('div', {
        style: { display: 'none', position: 'absolute', top: '100%', left: '0', marginTop: '4px', minWidth: '270px', maxWidth: '380px', maxHeight: '340px', overflowY: 'auto', background: 'var(--card)', border: '1px solid rgba(0,0,0,.12)', borderRadius: '10px', boxShadow: '0 6px 18px rgba(0,0,0,.14)', zIndex: '50', padding: '6px' }
    });
    groupBox.appendChild(groupBtn);
    groupBox.appendChild(groupPanel);

    function closeGroupPanel() { groupPanel.style.display = 'none'; }
    groupBtn.onclick = (e) => {
        e.stopPropagation();
        groupPanel.style.display = (groupPanel.style.display === 'none') ? 'block' : 'none';
    };
    document.addEventListener('click', (e) => { if (!groupBox.contains(e.target)) closeGroupPanel(); });

    function panelItem(text, title, active, onClick, extraStyle) {
        return el('div', {
            title: title || text,
            style: Object.assign({
                display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                background: active ? 'rgba(37,99,235,.1)' : 'transparent',
                color: active ? 'var(--primary-dark)' : 'var(--text-1)',
                fontWeight: active ? '600' : '400'
            }, extraStyle || {}),
            text,
            onClick
        });
    }
    function updateGroupBtn() {
        let txt;
        if (currentGroupFilter === 'all') txt = '📁 全部文件夹';
        else if (currentGroupFilter === 'none') txt = '🗂 未归属';
        else {
            const node = folderById.get(currentGroupFilter);
            txt = node ? ('📁 ' + node.namePath) : '📁 全部文件夹';
        }
        groupBtnText.textContent = txt;
        groupBtn.title = txt;
    }
    function applyGroupFilter(key) {
        currentGroupFilter = key;
        closeGroupPanel();
        updateGroupBtn();
        renderContent();
    }
    function refreshGroupSelect() {
        const tree = buildTaskFolderTree();
        clear(groupPanel);
        folderById = new Map();
        folderIdByPath = new Map();

        // 按「名路径」组装成真正的层级树：父路径 → 子路径嵌套；同一路径重复项合并
        const nodeByPath = new Map();
        const roots = [];
        tree.forEach(n => {
            const key = n.namePath || n.id;
            folderById.set(key, n);
            if (!folderIdByPath.has(key)) folderIdByPath.set(key, n.id);
            if (nodeByPath.has(key)) return;
            const node = { name: n.name, namePath: key, children: [] };
            const parts = key.split('/');
            const parentPath = parts.slice(0, -1).join('/');
            const parent = parentPath ? nodeByPath.get(parentPath) : null;
            if (parent) parent.children.push(node); else roots.push(node);
            nodeByPath.set(key, node);
        });

        // 当前筛选路径上的各级祖先自动展开
        if (currentGroupFilter && currentGroupFilter !== 'all' && currentGroupFilter !== 'none') {
            const parts = currentGroupFilter.split('/');
            for (let i = 1; i < parts.length; i++) collapsedFolders.delete(parts.slice(0, i).join('/'));
        }

        groupPanel.appendChild(panelItem('📁 全部文件夹', '', currentGroupFilter === 'all', () => applyGroupFilter('all')));
        groupPanel.appendChild(panelItem('🗂 未归属', '', currentGroupFilter === 'none', () => applyGroupFilter('none')));
        groupPanel.appendChild(el('div', { style: { height: '1px', background: 'rgba(0,0,0,.08)', margin: '5px 2px' } }));

        roots.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN', { numeric: true }));
        const walk = (node, depth) => {
            const hasKids = node.children.length > 0;
            const collapsed = hasKids && collapsedFolders.has(node.namePath);
            const active = currentGroupFilter === node.namePath;
            const row = el('div', {
                title: node.namePath,
                style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '5px 8px', paddingLeft: (8 + depth * 14) + 'px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', background: active ? 'rgba(37,99,235,.1)' : 'transparent' },
                onClick: () => applyGroupFilter(node.namePath)
            });
            if (hasKids) {
                row.appendChild(el('span', {
                    text: collapsed ? '▸' : '▾',
                    style: { flexShrink: '0', fontSize: '10px', width: '12px', textAlign: 'center', color: 'var(--text-2)' },
                    onClick: (e) => {
                        e.stopPropagation();
                        if (collapsedFolders.has(node.namePath)) collapsedFolders.delete(node.namePath);
                        else collapsedFolders.add(node.namePath);
                        refreshGroupSelect();
                    }
                }));
            } else {
                row.appendChild(el('span', { text: '', style: { width: '12px', flexShrink: '0' } }));
            }
            row.appendChild(el('span', {
                text: (hasKids ? '📂 ' : '📁 ') + node.name,
                style: { overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: active ? '600' : '400', color: active ? 'var(--primary-dark)' : 'var(--text-1)' }
            }));
            groupPanel.appendChild(row);
            if (hasKids && !collapsed) node.children.forEach(c => walk(c, depth + 1));
        };
        roots.forEach(r => walk(r, 0));
        updateGroupBtn();
    }
    const dimToggle = el('button', {
        class: 'btn btn-sm btn-ghost', text: '🃏 按卡片夹', title: '点击切换：按所属卡片的文件夹 ⇄ 按卡片内文件(图片/PDF)的文件夹',
        onClick: () => {
            groupDim = groupDim === 'point' ? 'file' : 'point';
            dimToggle.textContent = groupDim === 'point' ? '🃏 按卡片夹' : '📁 按文件夹';
            currentGroupFilter = 'all';
            refreshGroupSelect();
            renderContent();
        }
    });
    refreshGroupSelect();
    topBar.appendChild(dimToggle);
    topBar.appendChild(groupBox);
    const exportBtns = el('div', { style: { display: 'flex', gap: '4px' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '⬇ JSON', title: '导出当前总览为 JSON', onClick: exportJSON }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '⬇ CSV', title: '导出当前总览为 CSV', onClick: exportCSV })
    ]);
    topBar.appendChild(exportBtns);

    const multiBtn = el('button', {
        class: 'btn btn-sm btn-ghost', text: '☑ 多选', onClick: () => {
            isMulti = !isMulti;
            selectedIds.clear();
            multiBtn.className = `btn btn-sm ${isMulti ? 'btn-danger' : 'btn-ghost'}`;
            multiBtn.textContent = isMulti ? '✕ 退出' : '☑ 多选';
            renderContent();

            //点击多选时，动态显示或隐藏“全选”按钮
            if (isMulti) {
                topBar.appendChild(selectAllBtn);
                topBar.appendChild(deselectAllBtn);
            } else {
                selectAllBtn.remove();
                deselectAllBtn.remove();
            }
        }
    });
    topBar.appendChild(multiBtn);

    // 全选 / 全不选按钮
    const selectAllBtn = el('button', {
        class: 'btn btn-sm btn-ghost',
        text: '全选',
        title: '全选当前列表',
        onClick: () => {
            // 找到当前过滤后的列表
            let filtered = allFiles;
            if (currentFilter !== 'all') filtered = filtered.filter(f => f.type === currentFilter);
            if (searchQuery) {
                filtered = filtered.filter(f =>
                    (f.rec.name || f.rec.pdfName || '').toLowerCase().includes(searchQuery) ||
                    (f.pointContent || '').toLowerCase().includes(searchQuery)
                );
            }
            // 与当前列表口径一致：叠加文件夹筛选
            if (currentGroupFilter === 'none') {
                filtered = filtered.filter(f => !groupOf(f));
            } else if (currentGroupFilter !== 'all') {
                let node = folderById.get(currentGroupFilter);
                if (!node) {
                    const nid = folderIdByPath.get(currentGroupFilter);
                    if (nid) node = folderById.get(nid);
                }
                if (node) filtered = filtered.filter(f => inFolder(groupOf(f), node.namePath));
            }
            if (currentTagFilter !== 'all') {
                filtered = filtered.filter(f => fileTags[f.id] && fileTags[f.id].includes(currentTagFilter));
            }

            // 把当前过滤出的所有文件 ID 加进选中集合
            filtered.forEach(f => selectedIds.add(f.id));
            renderContent(); // 重新渲染界面，高亮选中的文件
        }
    });

    const deselectAllBtn = el('button', {
        class: 'btn btn-sm btn-ghost',
        text: '全不选',
        title: '取消全选',
        onClick: () => {
            selectedIds.clear();
            renderContent();
        }
    });

    // 只有开启多选模式时，才显示这两个按钮
    if (isMulti) {
        topBar.appendChild(selectAllBtn);
        topBar.appendChild(deselectAllBtn);
    }

    function buildOverviewData() {
        return {
            生成时间: new Date().toLocaleString('zh-CN'),
            统计: { 附件总数: allFiles.length, 图片数: allFiles.filter(f => f.type === 'img').length, PDF数: allFiles.filter(f => f.type === 'pdf').length, 内容丢失数: lostCount },
            附件: allFiles.map(f => ({ 类型: f.type === 'pdf' ? 'PDF' : '图片', 名称: f.rec.name || f.rec.pdfName || '未命名', 内容状态: f.rec.lost ? '已丢失(仅关联)' : '正常', 所属卡片文件夹: f.pointFolder || '（未分组）', 卡片内文件夹: f.fileGroup || '（未分组）', 所属卡片: f.pointContent || '（空卡片）', 文件夹: f.taskName }))
        };
    }
    function downloadText(filename, content, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
    }
    // 支持「选择保存路径」：优先弹系统另存为对话框，浏览器不支持时回退普通下载
    async function saveAs(filename, content, blobMime, acceptMime, exts, description) {
        const blob = new Blob([content], { type: blobMime });
        if (window.showSaveFilePicker) {
            try {
                const handle = await window.showSaveFilePicker({
                    suggestedName: filename,
                    types: [{ description: description, accept: { [acceptMime]: exts } }]
                });
                const writable = await handle.createWritable();
                await writable.write(blob);
                await writable.close();
                toastSuccess('已保存到所选位置');
                return;
            } catch (err) {
                if (err && err.name === 'AbortError') return;
            }
        }
        downloadText(filename, content, blobMime);
        toastSuccess('已导出（当前浏览器不支持选路径，已用默认下载）');
    }
    async function exportJSON() {
        await saveAs('资源总览_' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(buildOverviewData(), null, 2), 'application/json;charset=utf-8', 'application/json', ['.json'], 'JSON 文件');
    }
    async function exportCSV() {
        const rows = [['类型', '名称', '内容状态', '所属卡片文件夹', '卡片内文件夹', '所属卡片', '文件夹']];
        allFiles.forEach(f => rows.push([f.type === 'pdf' ? 'PDF' : '图片', f.rec.name || f.rec.pdfName || '未命名', f.rec.lost ? '已丢失(仅关联)' : '正常', f.pointFolder || '（未分组）', f.fileGroup || '（未分组）', String(f.pointContent || '').replace(/\s+/g, ' '), f.taskName || '']));
        const csv = '\uFEFF' + rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
        await saveAs('资源总览_' + new Date().toISOString().slice(0, 10) + '.csv', csv, 'text/csv;charset=utf-8', 'text/csv', ['.csv'], 'CSV 文件');
    }
    function updateFilterBtns(activeBtn) {
        filterGroup.querySelectorAll('.btn').forEach(b => b.className = 'btn btn-sm btn-ghost');
        activeBtn.className = 'btn btn-sm btn-primary';
    }

    const batchBar = el('div', { style: { display: 'none', position: 'fixed', bottom: '20px', left: '50%', transform: 'translateX(-50%)', background: 'rgba(43,45,66,.95)', padding: '8px 16px', borderRadius: '24px', zIndex: '9999', alignItems: 'center', gap: '12px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)' } });
    view.appendChild(batchBar);

    const contentWrap = el('div', { style: { padding: '0 8px 80px' } });
    view.appendChild(contentWrap);

    // ================= 3. 核心渲染 =================
    function renderContent() {
        if (_sharedImgObserver) { _sharedImgObserver.disconnect(); _sharedImgObserver = null; }
        contentWrap.innerHTML = '';

        let filtered = allFiles;
        if (currentFilter !== 'all') filtered = filtered.filter(f => f.type === currentFilter);
        if (searchQuery) {
            filtered = filtered.filter(f => (f.rec.name || f.rec.pdfName || '').toLowerCase().includes(searchQuery) || (f.pointContent || '').toLowerCase().includes(searchQuery));
        }
        // 文件夹过滤（按选中节点及其所有子文件夹）—— 维度A用 taskId 精确匹配，规避重名冲突
        if (currentGroupFilter === 'none') {
            filtered = filtered.filter(f => !groupOf(f));
        } else if (currentGroupFilter !== 'all') {
            let node = folderById.get(currentGroupFilter);
            if (!node) {
                const nid = folderIdByPath.get(currentGroupFilter);
                if (nid) node = folderById.get(nid);
            }
            if (node) {
                // 统一按名路径匹配：pointFolder / fileGroup 都是名路径，
                // 选一个节点即命中该路径及其所有子路径（含同名文件夹），与下拉去重口径一致。
                filtered = filtered.filter(f => inFolder(groupOf(f), node.namePath));
            }
        }

        if (filtered.length === 0) {
            visibleGroupPaths = [];
            collapseAllBtn.style.display = 'none';
            contentWrap.appendChild(el('div', { class: 'empty', style: { padding: '40px', color: 'var(--text-2)', textAlign: 'center' }, text: '没有找到匹配的文件' }));
            updateBatchBar();
            return;
        }

        //加上这行标签过滤
        if (currentTagFilter !== 'all') {
            filtered = filtered.filter(f => fileTags[f.id] && fileTags[f.id].includes(currentTagFilter));
        }

        if (filtered.length === 0) {
            visibleGroupPaths = [];
            collapseAllBtn.style.display = 'none';
            contentWrap.appendChild(el('div', { class: 'empty', style: { padding: '40px', color: 'var(--text-2)', textAlign: 'center' }, text: '没有找到匹配的文件' }));
            updateBatchBar();
            return;
        }

        if (viewMode === 'tree') {
            collapseAllBtn.style.display = '';
            renderTreeView(filtered);
            updateCollapseAllBtn();
        } else {
            collapseAllBtn.style.display = 'none';
            visibleGroupPaths = [];
            renderFlatView(filtered);
        }

        updateBatchBar();
    }

    // 懒加载图片核心逻辑：全页共用一个 IntersectionObserver
    // （原来每张卡片 new 一个，附件一多首次进入要创建几百个 observer，明显卡顿）
    function lazyLoadImage(container, imgRec) {
        if (!imgRec || (!imgRec.annotatedBlob && !imgRec.originalBlob)) return;
        if (!_sharedImgObserver) {
            _sharedImgObserver = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    const target = entry.target;
                    _sharedImgObserver && _sharedImgObserver.unobserve(target);
                    const rec = _lazyImgRecords.get(target);
                    if (!rec) return;
                    const blob = rec.annotatedBlob || rec.originalBlob;
                    if (blob) {
                        const url = URL.createObjectURL(blob);
                        const img = el('img', { src: url, style: { width: '100%', height: '100%', objectFit: 'cover' }, onLoad: () => URL.revokeObjectURL(url) });
                        target.innerHTML = '';
                        target.appendChild(img);
                    }
                });
            }, { rootMargin: '200px' });
        }
        _lazyImgRecords.set(container, imgRec);
        _sharedImgObserver.observe(container);
    }

    function renderTreeView(data) {
        // 分组口径与侧边栏 / 文件夹下拉完全一致：按 kg_tasks 的「任务名路径」(pointFolder) 归类。
        // 现在按路径拆成真正的层级目录树，每层都能像目录树一样独立展收，
        // 「全选 / 全不选」也作用于该文件夹及其所有子文件夹。
        const root = { name: '', path: '', children: new Map(), items: [] };
        const ensureNode = (pathStr) => {
            const parts = String(pathStr || '').split('/').map(s => s.trim()).filter(Boolean);
            let cur = root;
            parts.forEach((part, i) => {
                const p = parts.slice(0, i + 1).join('/');
                if (!cur.children.has(part)) cur.children.set(part, { name: part, path: p, children: new Map(), items: [] });
                cur = cur.children.get(part);
            });
            return cur;
        };
        data.forEach(f => ensureNode(f.pointFolder).items.push(f));

        // 未归属到任何文件夹的资源统一作为一个顶层节点
        const topNodes = [...root.children.values()];
        if (root.items.length) {
            let none = topNodes.find(n => n.path === '__none__');
            if (!none) {
                none = { name: '未归属', path: '__none__', children: new Map(), items: [] };
                topNodes.push(none);
            }
            none.items.push(...root.items);
        }
        const cmp = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN', { numeric: true });
        const allNodes = [];
        const collectNodes = (list) => {
            list.sort(cmp).forEach(n => { allNodes.push(n); collectNodes([...n.children.values()]); });
        };
        collectNodes(topNodes);

        visibleGroupPaths = allNodes.map(n => n.path);
        updateCollapseAllBtn();
        const miniBtnStyle = { height: '18px', minHeight: '18px', lineHeight: '18px', padding: '0 5px', fontSize: '10px', borderRadius: '4px', flexShrink: '0' };
        const subtreeIds = (node) => {
            const ids = node.items.map(it => it.id);
            node.children.forEach(child => ids.push(...subtreeIds(child)));
            return ids;
        };
        const enableMulti = () => {
            if (isMulti) return;
            isMulti = true;
            multiBtn.className = 'btn btn-sm btn-danger';
            multiBtn.textContent = '✕ 退出';
            topBar.appendChild(selectAllBtn);
            topBar.appendChild(deselectAllBtn);
        };
        const renderNode = (node, depth) => {
            const collapsed = collapsedSections.has(node.path);
            const hasKids = node.children.size > 0;
            const groupIds = subtreeIds(node);
            const wrap = el('div', {
                style: {
                    marginLeft: '0',
                    paddingLeft: (depth ? 8 : 0) + 'px',
                    borderLeft: depth ? '1px solid rgba(142,202,230,.55)' : 'none'
                }
            });
            const section = el('div', { class: 'card', style: { marginBottom: '0', padding: '2px 8px', borderRadius: '0', border: 'none', borderBottom: '1px solid #FFD54F', boxShadow: 'none', cursor: 'default', background: 'var(--card)' } });
            const head = el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', height: '18px', marginBottom: collapsed || !node.items.length ? '0' : '2px' } });
            const toggleGroup = () => {
                if (collapsedSections.has(node.path)) collapsedSections.delete(node.path);
                else collapsedSections.add(node.path);
                saveCollapsedSections();
                renderContent();
            };
            head.appendChild(el('button', {
                class: 'btn btn-sm btn-ghost', text: collapsed ? '▸' : '▾',
                title: collapsed ? `展开「${node.name}」` : `收起「${node.name}」`,
                style: Object.assign({}, miniBtnStyle, { padding: '0 4px' }),
                onClick: (e) => { e.stopPropagation(); toggleGroup(); }
            }));
            const titleSpan = el('span', {
                style: { color: 'var(--primary-dark)', fontSize: '12px', lineHeight: '18px', fontWeight: '700', flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' },
                text: (hasKids ? '📂 ' : '📁 ') + node.name + `  (${groupIds.length})`,
                title: (node.path === '__none__' ? '未归属' : node.path) + (collapsed ? '（点击展开）' : '（点击收起）'),
                onClick: toggleGroup
            });
            head.appendChild(titleSpan);
            head.appendChild(el('button', {
                class: 'btn btn-sm btn-ghost', text: '全选',
                title: `全选「${node.name}」及其子文件夹的 ${groupIds.length} 个文件（不影响其它文件夹）`,
                style: miniBtnStyle,
                onClick: (e) => {
                    e.stopPropagation();
                    enableMulti();
                    groupIds.forEach(id => selectedIds.add(id));
                    renderContent();
                }
            }));
            head.appendChild(el('button', {
                class: 'btn btn-sm btn-ghost', text: '全不选',
                title: `取消「${node.name}」及其子文件夹的全选（不影响其它文件夹）`,
                style: miniBtnStyle,
                onClick: (e) => {
                    e.stopPropagation();
                    groupIds.forEach(id => selectedIds.delete(id));
                    renderContent();
                }
            }));
            section.appendChild(head);
            if (!collapsed) {
                if (node.items.length) {
                    const grid = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
                    node.items.forEach(item => grid.appendChild(createFileCard(item)));
                    section.appendChild(grid);
                }
            }
            wrap.appendChild(section);
            if (!collapsed && hasKids) {
                [...node.children.values()].sort(cmp).forEach(child => wrap.appendChild(renderNode(child, depth + 1)));
            }
            return wrap;
        };
        topNodes.forEach(n => contentWrap.appendChild(renderNode(n, 0)));
    }

    // 跳到该资源所属卡片的「真实文件夹页」：路由 #/folder/{taskId}（任务即文件夹）
    function goToPointFolder(item) {
        if (!item.taskId) { toastError('该资源未关联到卡片，属于「未归属」资源'); return; }
        navigate('#/folder/' + item.taskId);
    }
    // 按文件夹筛选（dim: 'point' 卡片文件夹 / 'file' 卡片内文件文件夹）
    // 下拉 value 统一为名路径；入参 target 在维度A可能是 taskId，维度B是名路径。
    function filterByGroup(target, dim) {
        if (dim) groupDim = dim;
        if (dimToggle) dimToggle.textContent = groupDim === 'point' ? '🃏 按卡片夹' : '📁 按文件夹';
        let key = 'all';
        if (groupDim === 'point') {
            if (!target) key = 'none';
            else {
                // taskId → 名路径（若传入的已是名路径则直接用）
                key = taskPathMap.get(target) || target;
                if (!folderById.has(key)) key = 'all';
            }
        } else {
            if (!target) key = 'none';
            else key = folderById.has(target) ? target : 'none';
        }
        currentGroupFilter = key;
        refreshGroupSelect();
        renderContent();
        const shown = (key !== 'all' && folderById.get(key)) ? folderById.get(key).name : (target || '未分组');
        toastSuccess('已按' + (groupDim === 'point' ? '所属卡片' : '卡片内文件') + '文件夹筛选：' + shown);
    }

    // 渲染扁平列表视图（紧凑：无行间隙、最小留白）
    function renderFlatView(data) {
        const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '0', background: 'var(--card)', borderRadius: '8px', overflow: 'hidden', border: '1px solid rgba(0,0,0,.06)' } });

        data.forEach((item, rowIdx) => {
            const row = el('div', {
                style: { display: 'flex', alignItems: 'center', gap: '7px', padding: '0 8px', minHeight: '22px', background: 'var(--card)', borderBottom: '1px solid #FFE082', cursor: 'pointer' },
                onClick: () => handleItemClick(item)
            });

            if (isMulti) {
                row.appendChild(el('input', {
                    type: 'checkbox', checked: selectedIds.has(item.id), style: { margin: '0', flexShrink: '0' },
                    onClick: (e) => e.stopPropagation(),
                    onChange: (e) => {
                        e.stopPropagation();
                        if (e.target.checked) selectedIds.add(item.id); else selectedIds.delete(item.id);
                        updateBatchBar();
                    }
                }));
            }

            //判断类型，分别获取缩略图
            const thumbBox = el('div', { style: { width: '17px', height: '21px', borderRadius: '3px', overflow: 'hidden', background: '#eee', flexShrink: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(0,0,0,.08)' } });

            if (item.type === 'pdf') {
                thumbBox.style.background = '#FFF0F0';

                // 如果有存过封面，直接显示
                if (item.rec.coverUrl) {
                    thumbBox.appendChild(el('img', { src: item.rec.coverUrl, style: { width: '100%', height: '100%', objectFit: 'cover' } }));
                } else {
                    // 没有封面，先显示图标
                    thumbBox.appendChild(el('span', { style: { fontSize: '10px' }, text: '📄' }));

                    //在后台悄悄生成第一页的缩略图
                    if (item.rec.blob) {
                        (async () => {
                            try {
                                const buf = await item.rec.blob.arrayBuffer();
                                const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
                                const page = await pdf.getPage(1);
                                const vp = page.getViewport({ scale: 0.3 });
                                const c = document.createElement('canvas');
                                c.width = vp.width; c.height = vp.height;
                                await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                                const url = c.toDataURL('image/jpeg', 0.8);

                                // 替换掉图标
                                thumbBox.innerHTML = '';
                                thumbBox.appendChild(el('img', { src: url, style: { width: '100%', height: '100%', objectFit: 'cover' } }));

                                // 偷偷存进数据库（下次就秒出了）
                                item.rec.coverUrl = url;
                                const { dbPut } = await import('../db.js');
                                await dbPut('pdfs', item.rec);
                            } catch (e) { console.warn('PDF封面生成失败', e); }
                        })();
                    }
                }
            } else {
                const blob = item.rec.annotatedBlob || item.rec.originalBlob;
                if (blob) {
                    const url = URL.createObjectURL(blob);
                    thumbBox.appendChild(el('img', { src: url, style: { width: '100%', height: '100%', objectFit: 'cover' }, onLoad: () => URL.revokeObjectURL(url) }));
                } else {
                    thumbBox.appendChild(el('span', { style: { fontSize: '10px' }, text: '🖼' }));
                }
            }

            row.appendChild(thumbBox);

            //修复文件名显示，PDF 用 pdfName，图片用 name
            const displayName = item.type === 'pdf' ? (item.rec.name || '未命名 PDF') : (item.rec.name || '未命名图片');

            row.appendChild(el('span', { style: { flex: '1', fontSize: '12px', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '1.25' }, text: displayName }));
            // —— 右侧归属区：所属卡片（点击跳转）+ 所属文件夹（点击筛选） ——
            row.appendChild(el('span', {
                title: item.pointId
                    ? '所属卡片：' + (item.pointContent || '(空卡片)') + '\n点击打开该卡片所在的真实文件夹页'
                    : '该资源未关联到卡片（从图片来源面板导入 / 富文本插图等），可正常预览使用',
                style: { fontSize: '10px', padding: '1px 5px', background: item.pointId ? '#EAF1FF' : '#f0f0f0', borderRadius: '4px', color: item.pointId ? 'var(--primary-dark)' : '#888', whiteSpace: 'nowrap', cursor: 'pointer', maxWidth: '110px', overflow: 'hidden', textOverflow: 'ellipsis', border: '1px solid rgba(37,99,235,.15)', flexShrink: '0', lineHeight: '1.4' },
                text: '🃏 ' + (item.pointId ? (item.pointContent || '卡片').toString().slice(0, 10) : '未关联卡片'),
                onClick: (e) => { e.stopPropagation(); goToPointFolder(item); }
            }));
            if (item.fileGroup) {
                row.appendChild(el('span', {
                    title: '卡片内文件夹（图片/PDF 自身分组）：' + item.fileGroup + '\n点击按【卡片内文件】筛选',
                    style: { fontSize: '10px', padding: '1px 5px', background: 'var(--bg)', borderRadius: '4px', color: 'var(--primary-dark)', whiteSpace: 'nowrap', cursor: 'pointer', flexShrink: '0', lineHeight: '1.4' },
                    text: `🗂 ${item.fileGroup}`,
                    onClick: (e) => { e.stopPropagation(); filterByGroup(item.fileGroup, 'file'); }
                }));
            }
            {
                // 列表模式：所属卡片文件夹标签始终显示，无归属时灰字标「未归属」，点击可筛到未归属分组
                const fp = item.pointFolder || '';
                row.appendChild(el('span', {
                    title: '所属卡片文件夹（按任务层级）：' + (fp || '未归属') + '\n点击按【所属卡片文件夹】筛选',
                    style: { fontSize: '10px', padding: '1px 5px', background: fp ? '#F1E8FF' : '#f0f0f0', borderRadius: '4px', color: fp ? '#6B3FB0' : '#888', whiteSpace: 'nowrap', cursor: 'pointer', flexShrink: '0', lineHeight: '1.4' },
                    text: '📁 ' + (fp || '未归属'),
                    onClick: (ev) => {
                        ev.stopPropagation();
                        if (fp) filterByGroup(item.taskId, 'point');
                        else { currentGroupFilter = 'none'; refreshGroupSelect(); renderContent(); }
                    }
                }));
            }

            list.appendChild(row);
        });
        contentWrap.appendChild(list);
    }

    function createFileCard(item) {
        const card = el('div', {
            style: { position: 'relative', width: '40px', height: '50px', background: '#eee', borderRadius: '6px', overflow: 'hidden', cursor: 'pointer', border: selectedIds.has(item.id) ? '2px solid var(--primary)' : '1px solid rgba(0,0,0,.05)' },
            onClick: () => handleItemClick(item)
        });

        // 右上角详情小按钮
        const infoBtn = el('button', {
            style: { position: 'absolute', top: '1px', right: '1px', background: 'rgba(0,0,0,0.5)', color: '#fff', border: 'none', borderRadius: '50%', width: '11px', height: '11px', fontSize: '7px', lineHeight: '11px', zIndex: '5', cursor: 'pointer', padding: '0' },
            text: 'ℹ️',
            onClick: (e) => { e.stopPropagation(); showFileDetails(item); }
        });

        if (isMulti) {
            card.appendChild(el('input', {
                type: 'checkbox', checked: selectedIds.has(item.id), style: { position: 'absolute', top: '4px', left: '4px', zIndex: '2' },
                onClick: (e) => e.stopPropagation(),
                onChange: (e) => {
                    e.stopPropagation();
                    if (e.target.checked) selectedIds.add(item.id); else selectedIds.delete(item.id);
                    card.style.border = e.target.checked ? '3px solid var(--primary)' : '1px solid rgba(0,0,0,.05)';
                    updateBatchBar();
                }
            }));
        } else {
            card.appendChild(infoBtn);
        }

        if (item.type === 'pdf') {
            card.style.background = '#FFF0F0';
            card.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '4px' } }, [
                el('span', { style: { fontSize: '16px' }, text: '📄' }),
                el('span', { style: { fontSize: '7px', color: '#EF476F', textAlign: 'center', wordBreak: 'break-all', maxHeight: '15px', overflow: 'hidden', lineHeight: '1.1' }, text: item.rec.name })
            ]));
        } else {
            // 图片懒加载占位
            const lazyBox = el('div', { style: { width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', color: '#ccc' }, text: '🖼' });
            card.appendChild(lazyBox);
            lazyLoadImage(lazyBox, item.rec);
        }

        if (item.rec.lost) {
            card.appendChild(el('div', { title: '内容已丢失（仅保留关联记录）', style: { position: 'absolute', bottom: '0', left: '0', right: '0', fontSize: '6px', color: '#B26A00', background: 'rgba(255,244,229,.92)', textAlign: 'center', padding: '0', lineHeight: '1.1' }, text: '⚠' }));
        }
        return card;
    }

    function handleItemClick(item) {
        if (isMulti) {
            if (selectedIds.has(item.id)) selectedIds.delete(item.id); else selectedIds.add(item.id);
            renderContent();
            return;
        }
        if (item.type === 'pdf') {
            navigate(`#/pdf-viewer/${item.id}?pointId=${item.pointId || ''}&returnUrl=${encodeURIComponent('#/resources')}`);
        } else {
            navigate(`#/annotate/${item.id}?pointId=${item.pointId}`);
        }
    }

    // 手动重新关联：把某个失效引用接到一张真实图片上（自愈配对不了的兜底）
    function openRelinkDialog(item, parentMask) {
        // 候选 = 仍未归属的真实图片（自愈桶里剩余的 + 无分组池里剩余的），按 id 去重
        const candidates = [];
        const candSeen = new Set();
        const addCand = (rec) => {
            if (!rec || candSeen.has(rec.id)) return;
            if (!rec.originalBlob && !rec.annotatedBlob) return;
            candSeen.add(rec.id);
            candidates.push(rec);
        };
        orphanBuckets.forEach(b => b.forEach(addCand));
        orphanNoGroup.forEach(addCand);
        // 还有一类：images 表里存在、但在 allFiles 里显示为「未归属」的（上面两池已覆盖绝大部分）
        for (const rec of allImages) {
            if (rec.type === 'pdf_placeholder' || !_referencedIds.has(rec.id)) addCand(rec);
        }

        const relinkMask = el('div', { class: 'confirm-mask', style: { zIndex: 100000 }, onClick: (e) => { if (e.target === relinkMask) relinkMask.remove(); } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px' } }, [
            el('h3', { text: '🔗 重新关联图片' }),
            el('p', { style: { fontSize: '12px', color: 'var(--text-2)', margin: '8px 0' }, text: '失效引用：' + (item.rec.name || item.id) + '。请选择一张真实图片接回该卡片：' })
        ]);
        if (!candidates.length) {
            box.appendChild(el('div', { style: { padding: '16px', textAlign: 'center', color: 'var(--text-2)', fontSize: '13px' }, text: '当前没有可关联的未归属真实图片。请先在「图片来源」面板导入图片，或到图片列表把一张图片放入对应文件夹。' }));
        } else {
            const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '320px', overflowY: 'auto', marginBottom: '12px' } });
            candidates.forEach(rec => {
                const btn = el('button', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 8px', background: 'var(--bg)', border: '1px solid rgba(0,0,0,.08)', borderRadius: '6px', cursor: 'pointer', textAlign: 'left' } });
                const tb = el('span', { style: { width: '28px', height: '28px', flexShrink: '0', borderRadius: '4px', overflow: 'hidden', background: '#eee', display: 'flex', alignItems: 'center', justifyContent: 'center' }, text: '🖼' });
                const blob = rec.annotatedBlob || rec.originalBlob;
                if (blob) { const url = URL.createObjectURL(blob); tb.appendChild(el('img', { src: url, style: { width: '100%', height: '100%', objectFit: 'cover' }, onLoad: () => URL.revokeObjectURL(url) })); tb.textContent = ''; }
                btn.appendChild(tb);
                btn.appendChild(el('span', { style: { flex: '1', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: rec.name || rec.id }));
                if (rec.group) btn.appendChild(el('span', { style: { fontSize: '10px', color: 'var(--primary-dark)', flexShrink: '0' }, text: '🗂' + rec.group.split('/').pop() }));
                btn.onclick = () => {
                    const pt = allPoints.find(p => p.id === item.pointId);
                    if (!pt) { toastError('未找到该卡片，无法关联'); return; }
                    const oldId = item.id;
                    let changed = false;
                    if (item.refKind === 'composite') {
                        pt.compositeImageIds = (pt.compositeImageIds || []).map(id => id === oldId ? rec.id : id); changed = true;
                    } else if (item.refKind === 'rich') {
                        const rw = (html) => typeof html === 'string' ? html.replace(new RegExp('data-img-id=("|\')' + oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\1', 'g'), m => m.replace(oldId, rec.id)) : html;
                        pt.content = rw(pt.content); pt.explanation = rw(pt.explanation); changed = true;
                    } else {
                        pt.imageIds = (pt.imageIds || []).map(id => id === oldId ? rec.id : id); changed = true;
                    }
                    if (changed) {
                        try { store.updatePoint(pt.id, { imageIds: pt.imageIds, compositeImageIds: pt.compositeImageIds, content: pt.content, explanation: pt.explanation }); }
                        catch (e) { console.warn('[资源总览] 手动关联写回失败', e); }
                        // 从候选池移除，避免重复关联
                        candSeen.add(rec.id);
                        for (const b of orphanBuckets.values()) { const i = b.findIndex(x => x.id === rec.id); if (i >= 0) b.splice(i, 1); }
                        const ni = orphanNoGroup.findIndex(x => x.id === rec.id); if (ni >= 0) orphanNoGroup.splice(ni, 1);
                        relinkMask.remove();
                        if (parentMask && parentMask.parentNode) parentMask.remove();
                        toastSuccess('已重新关联，正在刷新列表…');
                        renderContent();
                    }
                };
                list.appendChild(btn);
            });
            box.appendChild(list);
        }
        box.appendChild(el('div', { class: 'confirm-actions' }, [
            el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => relinkMask.remove() })
        ]));
        relinkMask.appendChild(box);
        document.body.appendChild(relinkMask);
    }

    // 文件详情弹窗
    function showFileDetails(item) {
        let sizeText = '未知';
        let typeText = item.type === 'pdf' ? 'PDF 文档' : '图片';
        let dimensionText = '';

        if (item.type === 'pdf') {
            if (item.rec.blob) sizeText = (item.rec.blob.size / 1024 / 1024).toFixed(2) + ' MB';
            dimensionText = item.rec.pdfPages ? `共 ${item.rec.pdfPages} 页` : '页数未知';
        } else {
            if (item.rec.originalBlob) sizeText = (item.rec.originalBlob.size / 1024).toFixed(1) + ' KB';
            dimensionText = `${item.rec.width || 0} × ${item.rec.height || 0} px`;
        }

        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 }, onClick: (e) => { if (e.target === mask) mask.remove(); } }, [
            el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '320px' } }, [
                el('h3', { text: 'ℹ️ 资源详情' }),
                el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '13px', margin: '16px 0' } }, [
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '文件名' }), el('span', { style: { fontWeight: '600', wordBreak: 'break-all', textAlign: 'right' }, text: item.rec.name || item.rec.pdfName || '未命名' })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '类型' }), el('span', { text: typeText })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '大小' }), el('span', { text: sizeText })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '尺寸/页数' }), el('span', { text: dimensionText })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '所属文件夹' }), el('span', { text: item.taskName || '（未归属）', style: { maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '创建时间' }), el('span', { text: item.rec.createdAt ? new Date(item.rec.createdAt).toLocaleString() : '未知' })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '所属卡片文件夹' }), el('span', { text: item.pointFolder || '（未分组）', style: { fontWeight: '600' } })]),
                    el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { style: { color: 'var(--text-2)' }, text: '卡片内文件夹' }), el('span', { text: item.fileGroup || '（未分组）' })]),
                    el('div', { style: { display: item.rec.lost ? 'flex' : 'none', flexDirection: 'column', alignItems: 'center', gap: '6px', background: '#FFF4E5', padding: '8px', borderRadius: '6px' } }, [
                        el('span', { style: { color: '#B26A00', fontSize: '12px' }, text: '⚠ 该附件内容已丢失（仅保留关联记录，无法预览）' }),
                        el('button', { class: 'btn btn-sm btn-primary', text: '🔗 手动重新关联到一张真实图片', onClick: () => openRelinkDialog(item, mask) })
                    ]),
                    //加上标签输入框
                    el('div', { style: { marginTop: '12px', borderTop: '1px solid rgba(0,0,0,.05)', paddingTop: '12px' } }, [
                        el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '6px' }, text: '自定义标签 (用逗号隔开)' }),
                        el('input', {
                            type: 'text',
                            value: (fileTags[item.id] || []).join(', '),
                            placeholder: '例如：错题, 必看, 申论',
                            style: { width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid rgba(0,0,0,.1)' },
                            onInput: (e) => {
                                const tags = e.target.value.split(/[,，]/).map(t => t.trim()).filter(Boolean);
                                fileTags[item.id] = tags;
                                localStorage.setItem('kg_file_tags', JSON.stringify(fileTags));
                                renderTags();
                            }
                        })
                    ]),
                ]),
                el('div', { class: 'confirm-actions' }, [
                    el('button', { class: 'btn btn-primary', text: '关闭', onClick: () => mask.remove() })
                ])
            ])
        ]);
        document.body.appendChild(mask);
    }

    // ===== 批量「移动 / 复制到」弹窗（同一套目标文件夹选择器） =====
    function openMoveCopyDialog(mode) {
        const isCopy = mode === 'copy';
        const getFolders = () => JSON.parse(localStorage.getItem('kg_all_folders') || '[]');
        let folders = getFolders();

        const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
        const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', display: 'flex', flexDirection: 'column' } }, [
            el('h3', { text: (isCopy ? '复制 ' : '移动 ') + selectedIds.size + ' 个文件' }),
            el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: isCopy ? '请选择要复制到的目标文件夹：' : '请选择要移动到的目标文件夹：' }),
        ]);
        mask.appendChild(box);

        const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '250px', overflowY: 'auto', marginBottom: '16px' } });

        async function moveFilesTo(targetGroup) {
            toastSuccess('正在移动...');
            for (const id of Array.from(selectedIds)) {
                const item = allFiles.find(f => f.id === id);
                const storeName = item && item.type === 'pdf' ? 'pdfs' : 'images';
                const rec = await dbGet(storeName, id);
                if (rec) {
                    if (targetGroup) rec.group = targetGroup;
                    else delete rec.group;
                    await dbPut(storeName, rec);
                }
            }
            toastSuccess('移动成功');
            selectedIds.clear();
            isMulti = false;
            renderResourceOverview();
        }

        async function copyFilesTo(targetGroup) {
            toastSuccess('正在复制...');
            for (const id of Array.from(selectedIds)) {
                const item = allFiles.find(f => f.id === id);
                if (!item) continue;
                const pt = item.pointId ? store.getPoint(item.pointId) : null;
                if (item.type === 'img') {
                    const rec = await dbGet('images', id);
                    if (!rec) continue;
                    const newId = uuid();
                    const copy = { ...rec, id: newId, createdAt: new Date().toISOString() };
                    if (targetGroup) copy.group = targetGroup; else delete copy.group;
                    await dbPut('images', copy);
                    if (pt) {
                        if (item.refKind === 'composite') {
                            const arr = Array.isArray(pt.compositeImageIds) ? pt.compositeImageIds.slice() : [];
                            arr.push(newId);
                            store.updatePoint(pt.id, { compositeImageIds: arr });
                        } else {
                            const arr = Array.isArray(pt.imageIds) ? pt.imageIds.slice() : [];
                            arr.push(newId);
                            store.updatePoint(pt.id, { imageIds: arr });
                        }
                    }
                } else if (item.type === 'pdf') {
                    const rec = await dbGet('pdfs', id);
                    if (!rec) continue;
                    const newId = uuid();
                    const copy = { ...rec, id: newId, createdAt: new Date().toISOString() };
                    if (targetGroup) copy.group = targetGroup; else delete copy.group;
                    await dbPut('pdfs', copy);
                    if (pt) {
                        const oldEntry = (pt.pdfFiles || []).find(pf => (pf.id || pf.pdfId) === id) || {};
                        const arr = Array.isArray(pt.pdfFiles) ? pt.pdfFiles.slice() : [];
                        arr.push(Object.assign({}, oldEntry, { id: newId, name: oldEntry.name || item.rec.name || 'PDF' }));
                        store.updatePoint(pt.id, { pdfFiles: arr });
                    }
                }
            }
            toastSuccess('复制成功');
            selectedIds.clear();
            isMulti = false;
            renderResourceOverview();
        }

        function renderFolders() {
            list.innerHTML = '';
            list.appendChild(el('div', {
                style: { padding: '8px 10px', background: 'var(--bg)', borderRadius: '8px', cursor: 'pointer', border: '1px solid rgba(0,0,0,.05)', fontSize: '13px', fontWeight: '600' },
                text: isCopy ? '📄 未分组（不放入文件夹）' : '📄 移出文件夹 (未分组)',
                onClick: async () => {
                    if (isCopy) await copyFilesTo(null); else await moveFilesTo(null);
                    mask.remove();
                }
            }));
            if (folders.length === 0) {
                list.appendChild(el('div', { style: { fontSize: '13px', color: 'var(--text-2)', textAlign: 'center', padding: '10px' }, text: '暂无其他文件夹' }));
            } else {
                [...folders].sort((a, b) => a.split('/').join('\u0000').localeCompare(b.split('/').join('\u0000'))).forEach(f => {
                    const lv = (f.match(/\//g) || []).length;
                    const leaf = f.split('/').pop();
                    list.appendChild(el('div', {
                        title: f,
                        style: { padding: '8px 10px', paddingLeft: (10 + lv * 16) + 'px', background: 'var(--bg)', borderRadius: '8px', cursor: 'pointer', border: '1px solid rgba(0,0,0,.05)', fontSize: '13px' },
                        text: (lv ? '　'.repeat(lv) : '') + '📁 ' + leaf,
                        onClick: async () => {
                            if (isCopy) await copyFilesTo(f); else await moveFilesTo(f);
                            mask.remove();
                        }
                    }));
                });
            }
        }

        renderFolders();
        box.appendChild(list);

        box.appendChild(el('div', { class: 'confirm-actions', style: { justifyContent: 'space-between' } }, [
            el('button', {
                class: 'btn btn-primary', text: isCopy ? '📁+ 新建文件夹并复制' : '📁+ 新建文件夹并移入',
                onClick: async () => {
                    const newName = prompt('输入新文件夹名称：');
                    if (!newName || !newName.trim()) return;
                    const finalName = newName.trim();
                    if (!folders.includes(finalName)) {
                        folders.push(finalName);
                        localStorage.setItem('kg_all_folders', JSON.stringify(folders));
                    }
                    if (isCopy) await copyFilesTo(finalName); else await moveFilesTo(finalName);
                    mask.remove();
                }
            }),
            el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
        ]));

        document.body.appendChild(mask);
    }

    function updateBatchBar() {
        if (isMulti && selectedIds.size > 0) {
            batchBar.style.display = 'flex';
            batchBar.innerHTML = '';
            batchBar.appendChild(el('span', { style: { color: '#fff', fontSize: '13px', fontWeight: 'bold' }, text: `已选 ${selectedIds.size} 项` }));
            batchBar.appendChild(el('div', { style: { width: '1px', height: '16px', background: 'rgba(255,255,255,0.3)' } }));
            // 批量移动到文件夹
            batchBar.appendChild(el('button', {
                class: 'btn btn-sm btn-primary', text: '📁 移动到...',
                onClick: () => openMoveCopyDialog('move')
            }));
            // 批量复制到文件夹
            batchBar.appendChild(el('button', {
                class: 'btn btn-sm btn-primary', text: '📄 复制到...',
                onClick: () => openMoveCopyDialog('copy')
            }));
            batchBar.appendChild(el('button', {
                class: 'btn btn-sm btn-danger', text: '🗑 批量删除', onClick: async () => {
                    const picked = allFiles.filter(f => selectedIds.has(f.id));
                    const allLost = picked.length > 0 && picked.every(f => f.rec && f.rec.lost);
                    if (!confirm(allLost
                        ? `确定清除选中的 ${picked.length} 个失效关联吗？（只移除卡片里指向不存在图片的引用，不影响正文文字）`
                        : `确定彻底删除选中的 ${selectedIds.size} 个文件吗？（不可恢复）`)) return;
                    toastSuccess('正在删除...');
                    const killSet = new Set(selectedIds);
                    const count = killSet.size;
                    // 只删实际存在的记录；灰色占位（失效引用）本来就没有实体，关键是清掉卡片里的引用
                    for (const id of killSet) {
                        if (imgMap.has(id)) await dbDelete('images', id);
                        if (pdfMap.has(id)) await dbDelete('pdfs', id);
                    }
                    // 清理正文富文本里的 data-img-id 引用：<img> 整标签删除，其它元素只去掉该属性，
                    // 否则重绘时扫正文又会把「灰色数据丢失占位」重新生成，表现为「已删除但没反应」
                    const cleanHtmlRefs = (html) => {
                        if (typeof html !== 'string' || html.indexOf('data-img-id') < 0) return html;
                        return html
                            .replace(/<img\b[^>]*>/gi, tag => {
                                const m = tag.match(/data-img-id=["']([^"']+)["']/i);
                                return m && killSet.has(m[1]) ? '' : tag;
                            })
                            .replace(/\sdata-img-id=["']([^"']+)["']/gi, (full, id) => killSet.has(id) ? '' : full);
                    };
                    let cleanedPoints = 0;
                    store.getPoints().forEach(p => {
                        const patch = {};
                        if (Array.isArray(p.imageIds) && p.imageIds.some(i => killSet.has(i))) patch.imageIds = p.imageIds.filter(i => !killSet.has(i));
                        if (Array.isArray(p.compositeImageIds) && p.compositeImageIds.some(i => killSet.has(i))) patch.compositeImageIds = p.compositeImageIds.filter(i => !killSet.has(i));
                        if (Array.isArray(p.pdfFiles) && p.pdfFiles.some(pf => pf && killSet.has(pf.id))) patch.pdfFiles = p.pdfFiles.filter(pf => !(pf && killSet.has(pf.id)));
                        const newContent = cleanHtmlRefs(p.content);
                        const newExplain = cleanHtmlRefs(p.explanation);
                        if (newContent !== p.content) patch.content = newContent;
                        if (newExplain !== p.explanation) patch.explanation = newExplain;
                        if (Object.keys(patch).length) { store.updatePoint(p.id, patch); cleanedPoints++; }
                    });
                    // 顺手清掉被删文件的自定义标签
                    if (Object.keys(fileTags).some(id => killSet.has(id))) {
                        Object.keys(fileTags).forEach(id => { if (killSet.has(id)) delete fileTags[id]; });
                        try { localStorage.setItem('kg_file_tags', JSON.stringify(fileTags)); } catch (_) { }
                    }
                    selectedIds.clear(); isMulti = false;
                    multiBtn.className = 'btn btn-sm btn-ghost'; multiBtn.textContent = '☑ 多选';
                    toastSuccess(`已删除 ${count} 项` + (cleanedPoints ? `，并清理了 ${cleanedPoints} 张卡片的关联` : ''));
                    await renderResourceOverview();
                }
            }));
        } else {
            batchBar.style.display = 'none';
        }
    }

    renderContent();
}

/* ========== 用 kg_tasks + parentId 建树（与侧边栏一致） ========== */
function buildTaskFolderTree() {
    let tasks = [];
    try { tasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]'); } catch (e) { tasks = []; }
    tasks = tasks.filter(t => t && !t.deletedAt);

    // 1. 建索引
    const map = new Map();
    tasks.forEach(t => map.set(t.id, { ...t, children: [] }));

    // 2. 挂父子；parentId 为空或找不到父 → 视为根
    const roots = [];
    map.forEach(node => {
        const pid = node.parentId;
        if (pid && map.has(pid)) map.get(pid).children.push(node);
        else roots.push(node);
    });

    // 3. 按 order 排序（有则排，无则按名字）
    const sortRec = list => {
        list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name)));
        list.forEach(n => sortRec(n.children));
    };
    sortRec(roots);

    // 3.5 给每个节点算「任务名路径」(如 11/22)，与资源记录 pointFolder / fileGroup 口径一致
    const namePath = new Map();
    const calcPath = (node, parentPath) => {
        const p = parentPath ? (parentPath + '/' + (node.name || '')) : String(node.name || '');
        namePath.set(node.id, p);
        node.children.forEach(c => calcPath(c, p));
    };
    roots.forEach(r => calcPath(r, ''));

    // 4. 深度优先摊平成 [{id, name, namePath, depth, hasChildren}]
    const flat = [];
    const walk = (list, depth) => list.forEach(n => {
        flat.push({ id: n.id, name: n.name, namePath: namePath.get(n.id), depth, hasChildren: n.children.length > 0 });
        walk(n.children, depth + 1);
    });
    walk(roots, 0);
    // 5. 按「名路径」排序，保证父在前、子紧随，与侧边栏顺序一致（同层按名字数字感知比较）
    flat.sort((a, b) => {
        const pa = String(a.namePath).split('/'), pb = String(b.namePath).split('/');
        const len = Math.max(pa.length, pb.length);
        for (let i = 0; i < len; i++) {
            if (pa[i] === undefined) return -1;
            if (pb[i] === undefined) return 1;
            const c = String(pa[i]).localeCompare(String(pb[i]), 'zh-CN', { numeric: true });
            if (c !== 0) return c;
        }
        return 0;
    });
    return flat;
}

/* 取某文件夹节点及其所有后代的 taskId 集合 */
function collectTaskIdsWithDescendants(taskId) {
    let tasks = [];
    try { tasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]'); } catch (e) { tasks = []; }
    const ids = new Set([taskId]);
    let changed = true;
    while (changed) {                 // 迭代向下收集，避免递归
        changed = false;
        tasks.forEach(t => {
            if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) { ids.add(t.id); changed = true; }
        });
    }
    return ids;
}