/**
 * 常用文件夹 · 文件来源选择面板
 * 点「图片/PDF识别文字」「导入本地图片」「从 PDF 选页」时先弹出本面板：
 *   - 列出常用文件夹（点了直接浏览里面的图片/PDF 并勾选）
 *   - ➕ 添加常用文件夹（调系统目录选择器，一次授权长期可用）
 *   - 🗂 管理：批量勾选删除、重命名、上下移动顺序
 *   - 📱 从设备选择文件：保留原来的系统文件选择框
 * 不支持目录选择器的浏览器（手机部分浏览器/Safari）直接走系统文件选择框，不增加额外点击。
 */
import { el } from '../utils/dom.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import {
  isFavFolderSupported, listFavFolders, pickAndAddFavFolder, ensureFavPermission,
  removeFavFolders, renameFavFolder, reorderFavFolders, touchFavFolder, listDirEntries,
} from '../utils/favFolders.js';

let activeChooserSheet = null;

/** 按 accept 规则（扩展名 / MIME）判断文件是否可选 */
function buildMatcher(accept) {
  const parts = String(accept || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return () => true;
  const exts = parts.filter(p => p.startsWith('.'));
  const types = parts.filter(p => !p.startsWith('.') && p.includes('/'));
  return (name, file) => {
    const lower = String(name || '').toLowerCase();
    if (exts.some(ext => lower.endsWith(ext))) return true;
    if (types.some(t => t === '*/*')) return true;
    const ft = (file && file.type ? file.type : '').toLowerCase();
    if (ft && types.some(t => t === ft || (t.endsWith('/*') && ft.startsWith(t.slice(0, -1))))) return true;
    // 部分系统/空 MIME 时按常见图片/PDF 扩展名兜底
    if (types.includes('image/*') && /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i.test(lower)) return true;
    if ((types.includes('application/pdf') || exts.includes('.pdf')) && lower.endsWith('.pdf')) return true;
    return false;
  };
}

function fileIcon(name) {
  const lower = String(name || '').toLowerCase();
  if (/\.pdf$/.test(lower)) return '📄';
  if (/\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/.test(lower)) return '🖼️';
  if (/\.(docx?|txt|md|rtf)$/.test(lower)) return '📝';
  return '📎';
}

function fmtSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(1) + ' MB';
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const date = d.getFullYear() === now.getFullYear()
    ? `${d.getMonth() + 1}/${d.getDate()}`
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isImageName(name) {
  return /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i.test(String(name || ''));
}

/** 系统文件选择框（原逻辑，作为「从设备选择文件」与不支持环境时的回落） */
function nativePickFiles({ accept, multiple, onFiles }) {
  const input = document.createElement('input');
  input.type = 'file';
  if (accept) input.accept = accept;
  input.multiple = !!multiple;
  input.style.display = 'none';
  let done = false;
  input.onchange = () => {
    done = true;
    const files = Array.from(input.files || []);
    try { input.remove(); } catch (e) { }
    if (files.length) onFiles(files);
  };
  // 用户取消时浏览器不触发 change：在窗口重新获得焦点后清理节点
  const cleanup = () => {
    setTimeout(() => { if (!done) { try { input.remove(); } catch (e) { } } }, 800);
    window.removeEventListener('focus', cleanup);
  };
  window.addEventListener('focus', cleanup);
  document.body.appendChild(input);
  input.click();
}

/** 在常用文件夹里浏览并选择文件，返回 Promise<File[] | null> */
function openFolderBrowser(folder, { accept = '', multiple = true } = {}) {
  return new Promise((resolve) => {
    const matcher = buildMatcher(accept);
    const pathStack = [{ name: folder.name || '文件夹', handle: folder.handle }];
    const selected = new Map(); // handle -> entry
    let displayedFiles = [];
    let busy = false;
    let metaToken = 0;              // 每次切目录/关闭递增，取消过期的元数据/缩略图回填
    const rowRefs = new Map();      // entry -> { row, cb, metaEl, thumbEl }
    const thumbUrls = new Set();    // 已创建的预览图 objectURL，切目录/关闭时统一释放

    const cleanupThumbs = () => {
      for (const u of thumbUrls) { try { URL.revokeObjectURL(u); } catch (e) { } }
      thumbUrls.clear();
    };

    const mask = el('div', {
      style: {
        position: 'fixed', inset: '0', background: 'rgba(0,0,0,.45)', zIndex: '1000001',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '12px', boxSizing: 'border-box'
      },
    });
    const box = el('div', {
      style: {
        width: '100%', maxWidth: '420px', maxHeight: '82vh', background: 'var(--card)',
        borderRadius: '14px', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        boxShadow: '0 10px 40px rgba(0,0,0,.25)'
      },
    });
    const closeBrowser = (files) => {
      metaToken++;
      cleanupThumbs();
      try { mask.remove(); } catch (e) { }
      resolve(files);
    };
    const header = el('div', {
      style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 8px 4px', flexShrink: '0' }
    });
    const titleWrap = el('div', { style: { flex: '1', minWidth: '0' } });
    const pathLine = el('div', { style: { fontSize: '12px', color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } });
    const infoLine = el('div', { style: { fontSize: '11px', color: 'var(--text-3)', marginTop: '2px' } });
    titleWrap.append(el('div', { style: { fontSize: '14px', fontWeight: '700', color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, [el('span', { text: '📁 ' }), el('span', { text: folder.name || '文件夹' })]), pathLine, infoLine);
    const closeBtn = el('button', {
      class: 'btn btn-sm btn-ghost', text: '✕', title: '关闭并返回新建卡片',
      style: { width: '26px', height: '26px', minHeight: '0', padding: '0', fontSize: '14px', flexShrink: '0' },
      onClick: () => closeBrowser(null)
    });
    // 排序切换：修改时间倒序（新→旧） → 修改时间正序（旧→新） → 名称
    const SORT_STATES = [
      { mode: 'time-desc', label: '时间↓', title: '当前按修改时间倒序（新→旧），点击切换为：修改时间 正序（旧→新）' },
      { mode: 'time-asc', label: '时间↑', title: '当前按修改时间正序（旧→新），点击切换为：按名称排序' },
      { mode: 'name', label: '名称', title: '当前按名称排序，点击切换为：修改时间 倒序（新→旧）' },
    ];
    let sortMode = 'time-desc';
    const sortBtn = el('button', {
      class: 'btn btn-sm btn-ghost', text: SORT_STATES[0].label, title: SORT_STATES[0].title,
      style: { height: '26px', minHeight: '0', padding: '0 6px', fontSize: '11px', flexShrink: '0', color: 'var(--text)' },
      onClick: () => changeSort()
    });
    header.append(titleWrap, sortBtn, closeBtn);

    const listBox = el('div', {
      style: { flex: '1', overflowY: 'auto', padding: '2px 8px 6px', WebkitOverflowScrolling: 'touch' }
    });

    const footer = el('div', {
      style: { padding: '6px 8px calc(6px + env(safe-area-inset-bottom))', borderTop: '1px solid rgba(0,0,0,.06)', display: 'flex', gap: '4px', alignItems: 'center', flexShrink: '0' }
    });

    const backBtn = el('button', {
      class: 'btn btn-sm btn-ghost', text: '↑ 上级',
      style: { height: '28px', minHeight: '0', padding: '0 8px', fontSize: '12px', display: 'none', flexShrink: '0' },
      onClick: () => { if (pathStack.length > 1) { pathStack.pop(); loadDir(); } }
    });
    header.insertBefore(backBtn, titleWrap);

    let footerAllBtn = null;
    let footerOkBtn = null;
    const syncFooter = () => {
      if (!multiple) return;
      const n = selected.size;
      if (footerAllBtn) footerAllBtn.textContent = (n > 0 && n >= displayedFiles.length) ? '全不选' : '全选';
      if (footerOkBtn) {
        footerOkBtn.textContent = `确定选择${n ? ' (' + n + ')' : ''}`;
        footerOkBtn.style.opacity = n ? '1' : '0.55';
      }
    };
    const updateFooter = () => {
      footer.innerHTML = '';
      footerAllBtn = null;
      footerOkBtn = null;
      if (multiple) {
        footerAllBtn = el('button', {
          class: 'btn btn-sm btn-ghost', text: '全选',
          style: { height: '24px', minHeight: '0', padding: '0 10px', fontSize: '11.5px' },
          onClick: () => {
            if (!displayedFiles.length) return;
            if (selected.size >= displayedFiles.length) selected.clear();
            else displayedFiles.forEach(entry => selected.set(entry.handle, entry));
            refreshSelectionUI();
          }
        });
        footerOkBtn = el('button', {
          class: 'btn btn-sm btn-primary',
          text: '确定选择',
          style: { flex: '1', height: '24px', minHeight: '0', padding: '0 10px', fontSize: '11.5px' },
          onClick: () => { if (!selected.size) return; finishSelection(); }
        });
        footer.append(
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '返回', title: '返回新建卡片',
            style: { height: '24px', minHeight: '0', padding: '0 8px', fontSize: '11.5px' },
            onClick: () => closeBrowser(null)
          }),
          footerAllBtn,
          footerOkBtn
        );
        syncFooter();
      } else {
        footer.append(el('div', {
          text: '点一个文件即可选中',
          style: { flex: '1', fontSize: '11.5px', color: 'var(--text-2)' }
        }), el('button', {
          class: 'btn btn-sm btn-ghost', text: '返回', title: '返回新建卡片',
          style: { height: '24px', minHeight: '0', padding: '0 10px', fontSize: '11.5px' },
          onClick: () => closeBrowser(null)
        }));
      }
    };

    const enterDir = (entry) => {
      pathStack.push({ name: entry.name, handle: entry.handle });
      loadDir();
    };

    async function finishSelection(entriesOverride) {
      if (busy) return;
      const entries = entriesOverride || displayedFiles.filter(e => selected.has(e.handle));
      if (!entries.length) return;
      busy = true;
      try {
        const files = [];
        for (const entry of entries) {
          try {
            // 元数据阶段已取过 File 的直接复用，避免再次读盘
            files.push(entry._file || await entry.handle.getFile());
          } catch (e) { console.warn('[favFolder] 读取文件失败', e); }
        }
        if (!files.length) {
          toastError('读取文件失败（文件可能已被移动或删除）');
          return;
        }
        closeBrowser(files);
      } finally {
        busy = false;
      }
    }

    /** 只刷新所有行的勾选/高亮状态（不重建 DOM，保留已加载的预览图） */
    function refreshSelectionUI() {
      for (const [entry, refs] of rowRefs) {
        const sel = selected.has(entry.handle);
        if (refs.cb) refs.cb.checked = sel;
        if (refs.row) refs.row.style.background = sel ? 'rgba(142,202,230,.18)' : 'transparent';
      }
      syncFooter();
    }

    const metaText = (file) => file ? [fmtTime(file.lastModified), fmtSize(file.size)].filter(Boolean).join(' · ') : '';
    const cmpName = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    let sortBusy = false;

    function sortedFiles() {
      const arr = lastFiles.slice();
      if (sortMode === 'name') { arr.sort(cmpName); return arr; }
      const dir = sortMode === 'time-desc' ? -1 : 1;
      arr.sort((a, b) => {
        const am = a._file ? a._file.lastModified : 0;
        const bm = b._file ? b._file.lastModified : 0;
        if (am !== bm) return dir * (am - bm);
        return cmpName(a, b);
      });
      return arr;
    }

    /** 给缩略图容器套上已缓存的图片 objectURL（切排序重绘时复用，不重复读盘/建 URL） */
    function applyThumb(refs, entry) {
      if (!refs || !refs.thumbEl) return;
      if (entry._thumbFailed || !entry._thumbUrl) {
        refs.thumbEl.textContent = fileIcon(entry.name);
        return;
      }
      if (refs.thumbEl.dataset.thumbUrl === entry._thumbUrl && refs.thumbEl.firstChild) return;
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
      img.onerror = () => {
        entry._thumbFailed = true;
        if (entry._thumbUrl) {
          try { URL.revokeObjectURL(entry._thumbUrl); } catch (e) { }
          thumbUrls.delete(entry._thumbUrl);
          entry._thumbUrl = null;
        }
        try { img.remove(); } catch (e) { }
        refs.thumbEl.dataset.thumbUrl = '';
        refs.thumbEl.textContent = fileIcon(entry.name);
      };
      img.src = entry._thumbUrl;
      refs.thumbEl.textContent = '';
      refs.thumbEl.dataset.thumbUrl = entry._thumbUrl;
      refs.thumbEl.appendChild(img);
    }

    /** 把还没读过的文件元数据（修改时间 / 大小 / File 对象）全部读出来，供按修改时间排序 */
    async function ensureAllFiles(token) {
      const missing = lastFiles.filter(e => !e._file);
      let idx = 0;
      const worker = async () => {
        while (idx < missing.length) {
          if (token !== metaToken) return;
          const entry = missing[idx++];
          try { entry._file = await entry.handle.getFile(); } catch (e) { /* 单个文件失败保留占位 */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, missing.length || 1) }, worker));
    }

    /** 点击排序按钮：修改时间倒序 → 修改时间正序 → 名称 循环 */
    async function changeSort() {
      if (sortBusy) return;
      const curIdx = SORT_STATES.findIndex(s => s.mode === sortMode);
      const next = SORT_STATES[(curIdx + 1) % SORT_STATES.length];
      sortMode = next.mode;
      const token = ++metaToken; // 作废上一轮尚未完成的元数据/缩略图回填
      rowRefs.clear();
      if (sortMode !== 'name') {
        sortBusy = true;
        sortBtn.disabled = true;
        sortBtn.textContent = '读取中…';
        try { await ensureAllFiles(token); } catch (e) { }
        sortBusy = false;
        sortBtn.disabled = false;
        if (token !== metaToken) return; // 期间已切目录或关闭
        sortBtn.textContent = next.label;
        sortBtn.title = next.title;
      } else {
        sortBtn.textContent = next.label;
        sortBtn.title = next.title;
      }
      if (token !== metaToken) return;
      renderRows();
    }

    /** 渐进加载每个文件的修改时间 / 大小 / 图片缩略图（最多 6 个并发，切目录自动作废） */
    function startMetaLoad(token) {
      const queue = lastFiles.slice();
      let active = 0;
      const pump = () => {
        if (token !== metaToken) return;
        while (active < 6 && queue.length) {
          const entry = queue.shift();
          active++;
          (async () => {
            try {
              let file = entry._file;
              if (!file) {
                file = await entry.handle.getFile();
                entry._file = file;
              }
              if (token !== metaToken) return;
              const refs = rowRefs.get(entry);
              if (!refs) return;
              if (refs.metaEl) refs.metaEl.textContent = metaText(file);
              if (isImageName(entry.name) || (file.type || '').startsWith('image/')) {
                if (!entry._thumbUrl && !entry._thumbFailed) {
                  let url = null;
                  try { url = URL.createObjectURL(file); } catch (e) { url = null; }
                  if (url) { entry._thumbUrl = url; thumbUrls.add(url); }
                  else entry._thumbFailed = true;
                }
                applyThumb(refs, entry);
              }
            } catch (e) {
              // 单个文件读取失败：保留图标占位，不影响其它行
            } finally {
              active--;
              pump();
            }
          })();
        }
      };
      pump();
    }

    function renderRows() {
      listBox.innerHTML = '';
      rowRefs.clear();
      const dirs = lastDirs;
      const files = sortedFiles();
      displayedFiles = files;
      const token = metaToken;
      if (!dirs.length && !files.length) {
        listBox.appendChild(el('div', {
          text: lastRawFileCount > 0 ? '没有符合条件的文件' : '这个文件夹是空的',
          style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '12px 8px' }
        }));
        syncFooter();
        return;
      }
      dirs.forEach(d => {
        listBox.appendChild(el('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', borderRadius: '6px',
            cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid rgba(0,0,0,.04)'
          },
          onClick: () => enterDir(d),
        }, [
          el('span', { text: '📁', style: { fontSize: '15px' } }),
          el('span', { text: d.name, style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          el('span', { text: '›', style: { color: 'var(--text-3)', fontSize: '13px' } }),
        ]));
      });
      const frag = document.createDocumentFragment();
      files.forEach(entry => {
        const isSel = selected.has(entry.handle);
        const cb = multiple ? el('input', {
          type: 'checkbox',
          style: { width: '15px', height: '15px', flexShrink: '0', accentColor: 'var(--primary)', pointerEvents: 'none' }
        }) : null;
        if (cb) cb.checked = isSel;
        const thumbEl = el('span', {
          text: fileIcon(entry.name),
          style: {
            width: '34px', height: '34px', flexShrink: '0', borderRadius: '5px',
            background: 'var(--bg)', border: '1px solid rgba(0,0,0,.04)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            overflow: 'hidden', fontSize: '16px', color: 'var(--text-3)'
          }
        });
        const metaEl = el('span', {
          text: entry._file ? metaText(entry._file) : '',
          style: {
            fontSize: '10px', color: 'var(--text-3)', lineHeight: '13px', height: '13px',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
          }
        });
        const row = el('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px', borderRadius: '6px',
            cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid rgba(0,0,0,.04)',
            background: isSel ? 'rgba(142,202,230,.18)' : 'transparent'
          },
          onClick: () => {
            if (busy) return;
            if (!multiple) { finishSelection([entry]); return; }
            if (selected.has(entry.handle)) selected.delete(entry.handle);
            else selected.set(entry.handle, entry);
            // 只更新当前行，避免重绘整表丢失滚动位置与缩略图
            if (cb) cb.checked = selected.has(entry.handle);
            row.style.background = selected.has(entry.handle) ? 'rgba(142,202,230,.18)' : 'transparent';
            syncFooter();
          }
        }, [
          cb,
          thumbEl,
          el('span', {
            style: { flex: '1', minWidth: '0', display: 'flex', flexDirection: 'column' }
          }, [
            el('span', {
              text: entry.name,
              style: { fontSize: '12.5px', lineHeight: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
            }),
            metaEl,
          ]),
          multiple ? null : el('span', { text: '选择 ›', style: { fontSize: '11px', color: 'var(--primary)', flexShrink: '0' } }),
        ]);
        const refs = { row, cb, metaEl, thumbEl };
        rowRefs.set(entry, refs);
        if (entry._thumbUrl) applyThumb(refs, entry);
        frag.appendChild(row);
      });
      listBox.appendChild(frag);
      syncFooter();
      startMetaLoad(token);
    }

    let lastDirs = [], lastFiles = [], lastRawFileCount = 0;

    async function loadDir(retryAfterPerm = true) {
      const cur = pathStack[pathStack.length - 1];
      // 切目录/重试：作废上一批尚未完成的元数据与缩略图
      const token = ++metaToken;
      cleanupThumbs();
      rowRefs.clear();
      sortBtn.disabled = true;
      backBtn.style.display = pathStack.length > 1 ? '' : 'none';
      pathLine.textContent = pathStack.map(p => p.name).join(' / ');
      listBox.innerHTML = '';
      infoLine.textContent = '';
      listBox.appendChild(el('div', { text: '正在读取文件夹…', style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '18px 0' } }));
      try {
        const { dirs, files } = await listDirEntries(cur.handle);
        if (token !== metaToken) return;
        const matchFiles = files.filter(f => matcher(f.name));
        lastDirs = dirs;
        lastFiles = matchFiles;
        lastRawFileCount = files.length;
        displayedFiles = matchFiles;
        selected.clear();
        infoLine.textContent = multiple
          ? `${matchFiles.length} 个可选文件${dirs.length ? '，' + dirs.length + ' 个子文件夹' : ''}（可多选）`
          : `${matchFiles.length} 个可选文件${dirs.length ? '，' + dirs.length + ' 个子文件夹' : ''}`;
        // 默认按修改时间倒序：先把所有文件的修改时间读出来再排，避免先按名称闪现再跳序
        if (sortMode !== 'name' && matchFiles.length) {
          listBox.textContent = '';
          const tip = el('div', { text: '正在读取修改时间并排序…', style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '18px 0' } });
          listBox.appendChild(tip);
          await ensureAllFiles(token);
          if (token !== metaToken) return;
        }
        sortBtn.disabled = false;
        renderRows();
      } catch (e) {
        if (token !== metaToken) return;
        // 权限可能刚刚被撤销/过期：尝试重新申请一次
        if (retryAfterPerm) {
          try {
            const ok = await ensureFavPermission(folder, 'read', true);
            if (ok) return loadDir(false);
          } catch (err) { }
        }
        console.warn('[favFolder] 读取目录失败', e);
        sortBtn.disabled = false;
        listBox.innerHTML = '';
        listBox.appendChild(el('div', {
          text: '无法读取这个文件夹（权限被拒绝，或文件夹已被移动/删除）',
          style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '12px', padding: '18px 12px', lineHeight: '1.6' }
        }));
        updateFooter();
      }
    }

    // 点遮罩、✕、返回都直接关闭本层（并通知上层把来源面板一并关掉，一步回到新建卡片）
    mask.addEventListener('click', (e) => { if (e.target === mask) closeBrowser(null); });
    box.append(header, listBox, footer);
    mask.appendChild(box);
    document.body.appendChild(mask);
    updateFooter();
    loadDir();
  });
}

/**
 * 打开文件来源选择面板
 * @param {{accept?:string, multiple?:boolean, title?:string, hint?:string, onFiles:(files:File[])=>any}} opts
 */
export async function openFileSourceChooser(opts = {}) {
  const { accept = '', multiple = true, title = '选择文件', hint = '', onFiles } = opts;

  // 不支持目录选择器的浏览器：沿用系统文件选择框，不增加多余步骤
  if (!isFavFolderSupported()) {
    nativePickFiles({ accept, multiple, onFiles });
    return;
  }

  // 同一时间只允许一个来源面板
  if (activeChooserSheet) { try { activeChooserSheet.remove(); } catch (e) { } activeChooserSheet = null; }
  document.querySelectorAll('.fav-source-sheet').forEach(n => n.remove());

  // 先立刻把面板弹出来（不等待 IndexedDB 读取常用文件夹），冷启动第一次点也不会有"按了没反应"的迟滞
  let folders = [];
  let foldersLoaded = false;
  let foldersReqId = 0;
  let manageMode = false;
  let selected = new Set();
  let busyPick = false;

  const sheet = el('div', {
    class: 'fav-source-sheet',
    style: {
      position: 'fixed', inset: '0', background: 'rgba(0,0,0,0.4)', zIndex: '999999',
      display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'
    },
  });
  activeChooserSheet = sheet;
  const removeSheet = () => {
    try { sheet.remove(); } catch (e) { }
    if (activeChooserSheet === sheet) activeChooserSheet = null;
  };
  sheet.addEventListener('click', (e) => { if (e.target === sheet) removeSheet(); });

  const panel = el('div', {
    style: {
      background: 'var(--card)', borderTopLeftRadius: '16px', borderTopRightRadius: '16px',
      padding: '6px 8px calc(6px + env(safe-area-inset-bottom))',
      display: 'flex', flexDirection: 'column', gap: '3px',
      maxHeight: '86vh', overflowY: 'auto', boxSizing: 'border-box'
    },
  });
  sheet.appendChild(panel);
  document.body.appendChild(sheet);

  const rowStyle = {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 8px', borderRadius: '0',
    background: 'var(--bg)', border: 'none', borderBottom: '1px solid rgba(0,0,0,.05)', fontSize: '12.5px',
    color: 'var(--text)', cursor: 'pointer', boxSizing: 'border-box'
  };
  // 列表容器：整体圆角+外框，行与行紧贴无缝隙
  const listWrapStyle = {
    display: 'flex', flexDirection: 'column', gap: '0', borderRadius: '8px',
    overflow: 'hidden', border: '1px solid rgba(0,0,0,.05)', background: 'var(--bg)'
  };

  const openFolder = async (folder) => {
    if (busyPick) return;
    busyPick = true;
    try {
      const ok = await ensureFavPermission(folder, 'read', true);
      if (!ok) {
        toastError('无法访问该文件夹，请重新授权（或检查文件夹是否已移动/删除）');
        return;
      }
      await touchFavFolder(folder);
      const files = await openFolderBrowser(folder, { accept, multiple });
      // 不管选中还是取消，都关掉来源面板：取消/返回时一步回到新建卡片面板
      removeSheet();
      if (files && files.length) {
        try { await onFiles(files); } catch (e) { console.error('[favFolder] 处理文件失败', e); toastError('处理文件失败：' + ((e && e.message) || e)); }
      }
    } finally {
      busyPick = false;
    }
  };

  const renderNormal = () => {
    panel.innerHTML = '';
    panel.appendChild(el('div', {
      text: title, style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '13px', fontWeight: '700' }
    }));
    if (hint) {
      panel.appendChild(el('div', { text: hint, style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '11.5px', marginTop: '-2px' } }));
    }

    if (folders.length) {
      const head = el('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '2px' }
      }, [
        el('span', { text: '📁 常用文件夹', style: { fontSize: '13px', fontWeight: '600', color: 'var(--text-2)' } }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '管理',
          style: { height: '24px', minHeight: '0', padding: '0 8px', fontSize: '11.5px' },
          onClick: () => { manageMode = true; selected = new Set(); renderManage(); }
        })
      ]);
      panel.appendChild(head);
      const list = el('div', { style: listWrapStyle });
      folders.forEach(f => {
        list.appendChild(el('div', {
          style: { ...rowStyle, borderBottom: '1px solid rgba(0,0,0,.05)' },
          onClick: () => openFolder(f),
        }, [
          el('span', { text: '📁', style: { fontSize: '15px', flexShrink: '0' } }),
          el('span', { text: f.name, style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: '600' } }),
          el('span', { text: '选择文件 ›', style: { fontSize: '11px', color: 'var(--primary)', flexShrink: '0' } }),
        ]));
      });
      panel.appendChild(list);
    } else if (!foldersLoaded) {
      panel.appendChild(el('div', {
        text: '正在读取常用文件夹…',
        style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', lineHeight: '1.6', padding: '10px', background: 'var(--bg)', borderRadius: '8px' }
      }));
    } else {
      panel.appendChild(el('div', {
        text: '还没有常用文件夹。添加后，选文件时可以直接从里面挑，不用每次都逐层找文件夹。',
        style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', lineHeight: '1.6', padding: '6px', background: 'var(--bg)', borderRadius: '8px' }
      }));
    }

    panel.appendChild(el('button', {
      class: 'btn btn-ghost',
      style: { padding: '4px 10px', fontSize: '12.5px', background: 'var(--bg)', minHeight: '0' },
      onClick: async () => {
        const r = await pickAndAddFavFolder();
        if (r.ok) {
          toastSuccess(`已添加常用文件夹「${r.folder.name}」`);
          foldersReqId++;
          folders = await listFavFolders();
          foldersLoaded = true;
          renderNormal();
        } else if (r.duplicate) {
          toastError(`「${r.folder.name}」已在常用文件夹中`);
        } else if (!r.canceled && r.msg) {
          toastError(r.msg);
        }
      }
    }, '➕ 添加常用文件夹'));

    panel.appendChild(el('button', {
      class: 'btn btn-ghost',
      style: { padding: '4px 10px', fontSize: '12.5px', background: 'var(--bg)', minHeight: '0' },
      onClick: () => { removeSheet(); nativePickFiles({ accept, multiple, onFiles }); }
    }, '📱 从设备选择文件'));

    panel.appendChild(el('button', {
      class: 'btn btn-ghost',
      style: { padding: '4px 10px', fontSize: '12.5px', color: 'var(--text-2)', minHeight: '0' },
      onClick: removeSheet
    }, '取消'));
  };

  const renderManage = () => {
    panel.innerHTML = '';
    const allSelected = folders.length > 0 && selected.size >= folders.length;
    panel.appendChild(el('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }
    }, [
      el('div', { text: '管理常用文件夹', style: { fontSize: '14px', fontWeight: '700', color: 'var(--text)' } }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '完成',
        style: { height: '24px', minHeight: '0', padding: '0 10px', fontSize: '12px' },
        onClick: () => { manageMode = false; selected.clear(); renderNormal(); }
      })
    ]));
    panel.appendChild(el('div', {
      text: '勾选可批量删除；也可以重命名、调整顺序。删除不会影响电脑里的真实文件夹。',
      style: { fontSize: '11.5px', color: 'var(--text-3)', lineHeight: '1.45', marginTop: '-2px' }
    }));

    const toolRow = el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost',
        text: allSelected ? '取消全选' : '全选',
        style: { height: '22px', minHeight: '0', padding: '0 8px', fontSize: '11.5px' },
        onClick: () => {
          if (allSelected) selected.clear();
          else folders.forEach(f => selected.add(f.id));
          renderManage();
        }
      }),
      el('span', { text: `共 ${folders.length} 个，已选 ${selected.size} 个`, style: { fontSize: '11.5px', color: 'var(--text-2)' } }),
    ]);
    panel.appendChild(toolRow);

    const list = el('div', { style: listWrapStyle });
    if (!folders.length) {
      list.appendChild(el('div', { text: '暂无常用文件夹', style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '12px 0' } }));
    }
    folders.forEach((f, idx) => {
      const isSel = selected.has(f.id);
      const cb = el('input', { type: 'checkbox', style: { width: '14px', height: '14px', flexShrink: '0', accentColor: 'var(--primary)', pointerEvents: 'none' } });
      cb.checked = isSel;
      const moveBtn = (label, title, delta, disabled) => el('button', {
        class: 'btn btn-sm btn-ghost', text: label, title,
        style: { width: '21px', height: '21px', minHeight: '0', padding: '0', fontSize: '11px', flexShrink: '0', opacity: disabled ? '0.3' : '1' },
        onClick: async (e) => {
          e.stopPropagation();
          if (disabled) return;
          const ids = folders.map(x => x.id);
          const ni = idx + delta;
          if (ni < 0 || ni >= ids.length) return;
          [ids[idx], ids[ni]] = [ids[ni], ids[idx]];
          await reorderFavFolders(ids);
          folders = await listFavFolders();
          renderManage();
        }
      });
      const row = el('div', {
        style: { ...rowStyle, cursor: 'default', gap: '3px', padding: '2px 5px', background: isSel ? 'rgba(142,202,230,.16)' : 'var(--bg)' },
        onClick: () => {
          if (selected.has(f.id)) selected.delete(f.id); else selected.add(f.id);
          renderManage();
        }
      }, [
        cb,
        el('span', { text: '📁', style: { fontSize: '13px', flexShrink: '0', marginLeft: '1px' } }),
        el('span', { text: f.name, style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: '600', fontSize: '12px' } }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '✏️', title: '重命名',
          style: { width: '21px', height: '21px', minHeight: '0', padding: '0', fontSize: '11px', flexShrink: '0' },
          onClick: async (e) => {
            e.stopPropagation();
            const name = prompt('重命名常用文件夹：', f.name);
            if (name === null) return;
            const ok = await renameFavFolder(f.id, name);
            if (ok) { folders = await listFavFolders(); renderManage(); }
            else if (!String(name).trim()) toastError('名称不能为空');
          }
        }),
        moveBtn('↑', '上移', -1, idx === 0),
        moveBtn('↓', '下移', 1, idx === folders.length - 1),
      ]);
      list.appendChild(row);
    });
    panel.appendChild(list);

    panel.appendChild(el('div', { style: { display: 'flex', gap: '6px' } }, [
      el('button', {
        class: 'btn btn-danger',
        text: `🗑 删除所选${selected.size ? ' (' + selected.size + ')' : ''}`,
        style: { flex: '1', padding: '4px 8px', fontSize: '12.5px', minHeight: '0', opacity: selected.size ? '1' : '0.55' },
        onClick: async () => {
          if (!selected.size) return;
          const n = selected.size;
          const ok = await confirmBox({
            title: '删除常用文件夹',
            message: `确定从常用列表中移除选中的 ${n} 个文件夹吗？\n（只移除快捷入口，不会删除电脑里的真实文件）`,
            confirmText: '删除', danger: true
          });
          if (!ok) return;
          await removeFavFolders([...selected]);
          selected.clear();
          folders = await listFavFolders();
          toastSuccess(`已移除 ${n} 个常用文件夹`);
          if (!folders.length) { manageMode = false; renderNormal(); } else renderManage();
        }
      }),
      el('button', {
        class: 'btn btn-ghost', text: '完成',
        style: { flex: '1', padding: '4px 8px', fontSize: '12.5px', minHeight: '0' },
        onClick: () => { manageMode = false; selected.clear(); renderNormal(); }
      })
    ]));
  };

  renderNormal();
  // 常用文件夹列表异步回填：读完之前面板已经可点「添加/从设备/取消」，不会被冷启动的 IndexedDB 打开拖住
  const reqId = ++foldersReqId;
  Promise.resolve().then(() => listFavFolders()).then((list) => {
    if (reqId !== foldersReqId) return;
    folders = Array.isArray(list) ? list : [];
    foldersLoaded = true;
    if (activeChooserSheet !== sheet) return;
    if (manageMode) renderManage(); else renderNormal();
  }).catch(() => {
    if (reqId !== foldersReqId) return;
    foldersLoaded = true;
    if (activeChooserSheet !== sheet) return;
    if (!manageMode) renderNormal();
  });
}
