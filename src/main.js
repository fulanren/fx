import { migrate, cleanExpiredDrafts, cleanRecycleBin } from './migrate.js';
import { storageSelfCheck } from './db.js';
import { getStorageInfo, formatBytes } from './utils/storageBudget.js';
import { register, startRouter, navigate } from './router.js';
import { flushAll } from './store.js';
import * as store from './store.js';
import { initTheme, toggleTheme, themeLabel, themeIcon } from './ui/theme.js';
import { initShortcuts } from './ui/shortcuts.js';
import { el } from './utils/dom.js';
import { renderHome, renderSidebar } from './views/home.js';
import { renderFolderDetail } from './views/chapter.js';
// 其它页面视图改为路由注册时按需 import（见下方「路由注册」）：
// 之前全部静态 import，启动时一次要下载/解析 76 个模块约 2.7MB，弱网手机首屏要等很久。
import { toastError, toastSuccess } from './ui/toast.js';
import { getBackupReminder } from './ui/backupBanner.js';
import { initEmojiReplacer } from './utils/emojiReplacer.js';
import { ensurePdfJs } from './utils/deps.js';
import { dbPut } from './db.js';
import { uuid } from './utils/id.js';
import { loadToolPrefs, FAB_TOOL_STYLE, FAB_TOOL_IDS } from './utils/floatPanel.js';

let hasShownGlobalError = false;
window.addEventListener('error', (e) => {
  //如果是跨域导致的 Script error，直接 return 忽略掉！
  if (e.message === 'Script error.' || !e.error) return;

  console.error('系统级错误:', e.error || e.message);

  if (hasShownGlobalError) return;
  hasShownGlobalError = true;

  const toast = document.createElement('div');
  toast.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#EF476F;color:#fff;padding:10px 20px;border-radius:8px;z-index:999999;font-size:14px;box-shadow:0 4px 12px rgba(0,0,0,.2);';
  toast.textContent = '⚠️ 页面发生了一点小错误，请刷新重试';
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.remove();
    hasShownGlobalError = false;
  }, 3000);
});

async function boot() {
  // 0. 卡片/文件夹/章节正文已搬到 IndexedDB（localStorage 只有 5~10MB）：
  //    必须先把数据灌进内存再跑迁移，否则后面的 migrate() 会读到空数组
  try {
    const { hydrateCardStore } = await import('./cardStore.js');
    const r = await hydrateCardStore();
    if (r && r.migrated) console.log(`[cardStore] 已迁移 ${r.migrated} 条到 IndexedDB`);
    if (r && r.error) toastError('卡片数据初始化失败，已退回 localStorage：' + ((r.error && r.error.message) || r.error));
  } catch (e) { console.warn('[cardStore] hydrate 失败', e); }

  // 1. 基础数据迁移与清理
  migrate();
  // 章节层 → 子文件夹（一次性；跑完 kg_chapters 恒为空，系统只剩「文件夹 + 卡片」）
  try {
    const n = store.migrateChaptersToFolders();
    if (n > 0) console.log(`[migrate] 章节转子文件夹：${n} 个`);
  } catch (e) { console.warn('[migrate] 章节转子文件夹失败：', e && e.message); }
  store.autoCleanRecycleBin();
  await migrateImageNames();

  // 2. 存储自检
  const check = await storageSelfCheck();
  if (!check.ok) { showStorageError(); return; }

  if (navigator.storage?.persist) {
    // 不阻塞首屏：持久化授权放后台申请
    try { navigator.storage.persist().catch(() => { }); } catch (e) { }
  }

  // 3. 过期数据清理与主题初始化
  cleanExpiredDrafts();
  cleanRecycleBin();
  initTheme();
  ensurePdfJs();   // 开机预热：把 pdf.js worker 指向本地 vendor
  //延迟 5 秒后，执行“每日数据自动快照”，保障数据安全
  setTimeout(() => { autoSnapshot(); }, 5000);

  // 记录最近获得焦点的富文本编辑框（顶栏「🔀 打乱顺序」据此决定打乱正文还是文字解释）
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (t && t.closest) {
      const ed = t.closest('.rich-text-editor');
      if (ed) window.__kgLastRichEditor = ed;
    }
  }, true);

  // 5. 自定义顶栏快捷按钮
  const btnMore = document.getElementById('btn-more');
  if (btnMore) {
    const topbarActions = document.getElementById('topbar-actions');
    // 当前所在文件夹 id（导入 PDF / 批量新建 / 新建卡片在顶栏里也按当前文件夹生效）
    const currentFolderIdFromHash = () => {
      const m = location.hash.match(/^#\/folder\/([a-zA-Z0-9-]+)/) || location.hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/);
      return m ? m[1] : null;
    };

    const ALL_TOOLS = [
      {
        id: 'theme', icon: '🌙', title: '切换主题', action: () => {
          const next = toggleTheme();
          renderTopbarTools();
          toastSuccess('已切换为' + themeLabel(next));
        }
      },

      {
        id: 'quickNote', icon: '🌩️', title: '速记', action: () => {
          const text = prompt('🌩️ 速记：随手记下灵感或错题');
          if (text && text.trim()) { store.addInbox(text.trim()); toastSuccess('已存入速记收件箱'); }
        }
      },
      { id: 'review', icon: '🎯', title: '去复习', href: '#/review' },
      { id: 'search', icon: '🔍', title: '全局搜索', href: '#/search' },
      { id: 'export', icon: '📤', title: '导出数据', action: () => import('./views/settingsExport.js').then(m => m.openExportModal()) },
      { id: 'import', icon: '📥', title: '导入数据', action: () => import('./views/settingsImport.js').then(m => m.openImportModal()) },
      { id: 'template', icon: '📑', title: '资料模板', href: '#/template' },
      { id: 'importDoc', icon: '📄', title: '文档导入', action: () => import('./views/importDoc.js').then(m => m.globalImportDocModal()) },
      { id: 'home', icon: '🏠', title: '首页', href: '#/' },
      { id: 'resources', icon: '📁', title: '资源总览', href: '#/resources' },
      { id: 'inbox', icon: '📬', title: '速记收件箱', href: '#/inbox' },
      { id: 'countdown', icon: '⏰', title: '考试倒计时', href: '#/countdown' },
      { id: 'trash', icon: '🗑', title: '回收站', href: '#/trash' },
      { id: 'help', icon: '❓', title: '帮助', href: '#/help' },
      { id: 'settings', icon: '⚙️', title: '设置页', href: '#/settings' },
      {
        id: 'backToTop', icon: '🚀', title: '回到顶部', action: () => {
          const scrollContainer = document.querySelector('.pdf-scroll-container') || document.getElementById('view') || window;
          if (scrollContainer === window) window.scrollTo({ top: 0, behavior: 'smooth' });
          else scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
        }
      },
      // 原右下角悬浮球按钮：悬浮球里永远都有，也可以勾选成顶栏快捷按钮
      {
        id: 'fabImport', icon: '📥', title: '导入 PDF', action: () => {
          openFolderFileImport(currentFolderIdFromHash());
        }
      },
      {
        id: 'fabQuiz', icon: '🎯', title: '刷题中心', action: () => {
          try { navigate('#/quiz'); } catch (e) { location.hash = '#/quiz'; }
        }
      },
      {
        id: 'fabOutline', icon: '📑', title: '查看/插入大纲', action: () => {
          if (typeof window.openOutlineManagerGlobal === 'function') window.openOutlineManagerGlobal();
          else toastError('大纲组件未加载');
        }
      },
      {
        id: 'fabBatch', icon: '📦', title: '批量新建', action: () => {
          openBatchCreateModal(currentFolderIdFromHash());
        }
      },
      {
        id: 'fabFolder', icon: '📁', title: '新建文件夹', action: () => promptCreateFolder()
      },
      {
        id: 'fabCard', icon: '➕', title: '新建卡片', action: () => {
          const fid = currentFolderIdFromHash();
          try { navigate(fid ? `#/edit-point/new?taskId=${fid}` : '#/edit-point/new'); }
          catch (e) { location.hash = fid ? `#/edit-point/new?taskId=${fid}` : '#/edit-point/new'; }
        }
      },
    ];

    // 统一读取数组格式（与右下角悬浮球按钮共用同一份配置，含默认值/一次性迁移）
    let prefs = loadToolPrefs();

    // 「打乱顺序」按钮已移到卡片编辑的富文本工具栏（格式刷后面），清掉旧配置里残留的顶栏项
    prefs = prefs.filter(id => id !== 'shuffle');
    try {
      localStorage.setItem('kg_topbar_prefs', JSON.stringify(prefs));
    } catch (e) { }

    function renderTopbarTools() {
      topbarActions.querySelectorAll('.topbar-tool-btn').forEach(el => el.remove());

      // 与右下角悬浮球同款的 6 个彩色按钮排在顶栏最前面，其余快捷按钮保持原顺序在后
      const orderedPrefs = [
        ...FAB_TOOL_IDS.filter(id => prefs.includes(id)),
        ...prefs.filter(id => !FAB_TOOL_IDS.includes(id))
      ];
      orderedPrefs.forEach(id => {
        const tool = ALL_TOOLS.find(t => t.id === id);
        if (!tool) return;

        // 与右下角同功能的 6 个按钮：顶栏也用右下角同款彩色圆形 SVG 图标
        const fabStyle = FAB_TOOL_STYLE[id];
        const btn = el('button', {
          class: 'btn btn-sm btn-ghost topbar-tool-btn' + (fabStyle ? ' topbar-fab-icon' : ''),
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '0', marginRight: '4px', width: '36px', height: '36px',
            borderRadius: fabStyle ? '50%' : '8px',
            background: fabStyle ? fabStyle.bg : 'rgba(142, 202, 230, 0.12)',
            color: fabStyle ? fabStyle.color : '',
            position: 'relative'
          },
          text: fabStyle ? '' : (tool.id === 'theme' ? themeIcon() : tool.icon),
          innerHTML: fabStyle ? `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round">${fabStyle.svg}</svg>` : undefined,
          title: tool.title,
          onClick: (e) => {
            e.stopPropagation();
            if (tool.href) window.location.hash = tool.href;
            else if (tool.action) tool.action();
          },
          onPointerdown: () => {
            if (tool.id === 'import' && typeof window.__preloadImportModal === 'function') window.__preloadImportModal();
            else if (tool.id === 'export' && typeof window.__preloadExportModal === 'function') window.__preloadExportModal();
          }
        });
        topbarActions.insertBefore(btn, btnMore);
      });
    }
    renderTopbarTools();

    btnMore.onclick = (e) => {
      e.stopPropagation();
      openMoreMenu();
    };
  }

  // ============ 全局剪贴板嗅探（智能放行编辑器版） ============
  window.addEventListener('paste', (e) => {
    // 1. 如果是普通的 input/textarea，直接放行，让浏览器原生粘贴
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

    // 2. 如果焦点在富文本编辑器里，或者在任何 contenteditable 元素里，直接放行！
    if (document.activeElement.isContentEditable || document.activeElement.closest('.rich-text-editor')) {
      return; // 不拦截事件，沿用浏览器原生粘贴逻辑
    }

    const text = e.clipboardData.getData('text');
    const items = e.clipboardData.items;
    let hasImage = false;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) { hasImage = true; break; }
    }
    if (!text && !hasImage) return;

    // 只有不在富文本里，也没有选输入框的时候，才弹“极速记录”小窗
    e.preventDefault();
    openPasteCreateModal(text, hasImage);
  });

  // ============ 存储空间预警 ============
  getStorageInfo().then((info) => {
    if (!info) return;
    if (info.percent > 80) {
      const view = document.getElementById('view');
      if (view && location.hash === '#/') {
        const banner = el('div', {
          class: 'banner banner-danger',
          style: { background: '#FFE5E5', color: '#EF476F', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px', fontWeight: '600' }
        }, [
          el('span', { text: `⚠️ 浏览器分配额度已用 ${info.percent.toFixed(0)}%（剩余 ${formatBytes(info.free)}），请备份或清理；桌面端可绑定本地文件夹扩容。` })
        ]);
        view.insertBefore(banner, view.firstChild);
      }
    }
  });

  // ============ 路由注册（按需加载：进入对应页面时才加载那一页的代码） ============
  const lazyView = (loader, name) => async (ctx) => {
    const m = await loader();
    const fn = m && m[name];
    return typeof fn === 'function' ? fn(ctx) : undefined;
  };
  register('/', renderHome);
  register('/folder/:taskId', renderFolderDetail);
  register('/edit-task/:id', lazyView(() => import('./views/editTask.js'), 'renderEditTask'));
  register('/edit-point/:id', lazyView(() => import('./views/editPoint.js'), 'renderEditPoint'));
  register('/review', lazyView(() => import('./views/review.js'), 'renderReview'));
  register('/trash', lazyView(() => import('./views/recycle.js'), 'renderRecycle'));
  register('/search', lazyView(() => import('./views/search.js'), 'renderSearch'));
  register('/inbox', lazyView(() => import('./views/inbox.js'), 'renderInbox'));
  register('/annotate/:id', lazyView(() => import('./views/annotator.js'), 'renderAnnotator'));
  register('/composer', lazyView(() => import('./views/composer.js'), 'renderComposer'));
  register('/settings', lazyView(() => import('./views/settings.js'), 'renderSettings'));
  register('/help', lazyView(() => import('./views/help.js'), 'renderHelp'));
  register('/template', lazyView(() => import('./views/template.js'), 'renderTemplate'));
  register('/countdown', lazyView(() => import('./views/countdownPage.js'), 'renderCountdownPage'));
  register('/error-book', lazyView(() => import('./views/errorBook.js'), 'renderErrorBook'));
  register('/pdf-viewer/:id', lazyView(() => import('./views/pdfViewer.js'), 'renderPdfViewer'));
  register('/upload-pdf/:id', lazyView(() => import('./views/uploadPdf.js'), 'renderUploadPdf'));
  register('/resources', lazyView(() => import('./views/resourceOverview.js'), 'renderResourceOverview'));
  register('/quiz', lazyView(() => import('./views/quizCenter.js'), 'renderQuizCenter'));

  // ============ 懒加载页面空闲预热 ============
  // 「首次点入很卡」的根因：每个页面模块都要等第一次点击才开始 import（网络 + 解析）。
  // 启动并画完首屏后，按用户最常点的入口排序，空闲时分批预热；每步只加载一个模块，
  // 不再像以前那样一上来先解析 500KB+ 的编辑页 + 工具栏，把主线程占住导致其它点击更卡。
  const __preloadCache = new Map();
  function preload(key, loader) {
    if (__preloadCache.has(key)) return __preloadCache.get(key);
    const p = loader().catch((e) => {
      console.warn('[preload] ' + key + ' 预热失败', e);
      __preloadCache.delete(key);
      return null;
    });
    __preloadCache.set(key, p);
    return p;
  }
  const preloadEditPoint = () => preload('editPoint', () => import('./views/editPoint.js'));
  const preloadSettings = () => preload('settings', () => import('./views/settings.js'));
  const preloadImportModal = () => preload('importModal', () => import('./views/settingsImport.js'));
  const preloadExportModal = () => preload('exportModal', () => import('./views/settingsExport.js'));
  window.__preloadEditPoint = preloadEditPoint;
  window.__preloadSettings = preloadSettings;
  window.__preloadImportModal = preloadImportModal;
  window.__preloadExportModal = preloadExportModal;

  const __warmQueue = [
    { run: preloadImportModal },        // 「导入数据」弹窗（⋮ 菜单 / 顶栏常用）
    { hash: '#/trash', run: () => preload('recycle', () => import('./views/recycle.js')) },
    { hash: '#/resources', run: () => preload('resources', () => import('./views/resourceOverview.js')) },
    { hash: '#/help', run: () => preload('help', () => import('./views/help.js')) },
    { hash: '#/quiz', run: () => preload('quiz', () => import('./views/quizCenter.js')) },  // 刷题中心
    { hash: '#/settings', run: preloadSettings },
    { hash: '#/edit-point/', run: preloadEditPoint },   // 编辑页最大，放后面，避免抢前面小页面的主线程
    { run: preloadExportModal },        // 导出模块体积最大，最低优先级
  ];
  const __idle = (fn, timeout) => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => fn(), { timeout: timeout || 1500 });
    } else {
      setTimeout(fn, 500);
    }
  };
  (function scheduleWarmup() {
    let i = 0;
    const step = () => {
      if (i >= __warmQueue.length) return;
      const item = __warmQueue[i++];
      // 当前已经在该页面（模块显然已加载），跳过
      if (item.hash && location.hash.startsWith(item.hash)) { __idle(step, 1200); return; }
      __idle(() => {
        // 用户若已主动点开，import 直接命中模块缓存，不会重复下载
        Promise.resolve().then(item.run).catch(() => { }).finally(() => {
          // 每加载完一个让出主线程，给点击/输入留响应窗口
          setTimeout(() => __idle(step, 1500), 120);
        });
      }, 1600);
    };
    step();
  })();

  startRouter();

  // ============ 全局返回按钮统一逻辑 ============
  const btnBack = document.getElementById('btn-back');
  if (btnBack) {
    btnBack.onclick = (e) => {
      if (e) e.preventDefault();

      const hash = location.hash;

      // 1. 如果在编辑知识点页，优先复用 goBack() 逻辑（读 taskId 精准跳转）
      if (hash.startsWith('#/edit-point/')) {
        if (typeof window.__editPointGoBack === 'function') {
          window.__editPointGoBack();
        } else if (typeof goBack === 'function') {
          goBack();
        } else {
          // 兜底：如果 goBack 不存在，则直接从 hash 匹配 taskId
          const taskMatch = hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/);
          if (taskMatch && taskMatch[1]) {
            window.location.replace(`#/folder/${taskMatch[1]}`);
          } else {
            window.location.replace(`#/`);
          }
        }
        return;
      }

      // 2. 其他页面的返回逻辑（统一使用 navigate 或 location.replace，避免历史栈乱跳）
      if (hash.startsWith('#/edit-task/')) {
        navigate('#/');
      } else if (hash.startsWith('#/edit-chapter/')) {
        navigate('#/');
      } else if (hash.startsWith('#/chapter/')) {
        navigate('#/');
      } else if (hash.startsWith('#/chapter-list/')) {
        navigate('#/');
      } else if (hash.startsWith('#/pdf-viewer/') || hash.startsWith('#/annotate/')) {
        const match = hash.match(/[?&]returnUrl=([^&]+)/);
        if (match) {
          const returnUrl = decodeURIComponent(match[1]);
          if (returnUrl !== hash) { window.location.hash = returnUrl; return; }
        }
        const pointMatch = hash.match(/[?&]pointId=([^&]+)/);
        if (pointMatch && pointMatch[1]) { navigate(`#/edit-point/${pointMatch[1]}`); return; }
        navigate('#/resources');
      } else {
        // 3. 默认兜底：不用 history.back()，直接回首页
        navigate('#/');
      }
    };
    btnBack.style.pointerEvents = 'auto';
    btnBack.style.zIndex = '9999';
  }

  // 全局快捷键统一在 ui/shortcuts.js 注册（含冲突检测），此处不再重复绑定，避免一次按键触发两次。
  initShortcuts();
  initSidebar();

  // ===== 弹窗遮罩跟随「可见视口」=====
  // 手机上地址栏/底部工具栏会盖掉布局视口的一部分，position:fixed + inset:0 铺的是布局视口，
  // 弹窗按它居中就会整体偏下（底部几乎贴边）。CSS 已改用 100dvh，这里再用 visualViewport 兜底，
  // 兼容不认 dvh 的旧 WebView，也顺手处理键盘弹出后弹窗被挡住的情况。
  (function syncConfirmMaskHeight() {
    const vv = window.visualViewport;
    if (!vv) return;
    const apply = (mask) => {
      if (!mask || !mask.classList || !mask.classList.contains('confirm-mask')) return;
      const h = Math.round(vv.height);
      if (h > 0 && mask.style.height !== h + 'px') mask.style.height = h + 'px';
    };
    const applyAll = () => document.querySelectorAll('.confirm-mask').forEach(apply);
    vv.addEventListener('resize', applyAll);
    vv.addEventListener('scroll', applyAll);
    // 新插入的遮罩也要同步（弹窗都是 body 下动态加的）
    new MutationObserver((muts) => {
      muts.forEach(m => m.addedNodes && m.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (n.classList && n.classList.contains('confirm-mask')) apply(n);
        else if (n.querySelectorAll) n.querySelectorAll('.confirm-mask').forEach(apply);
      }));
    }).observe(document.body, { childList: true, subtree: true });
    applyAll();
  })();

  window.addEventListener('resize', () => {
    if (location.hash === '' || location.hash === '#/') renderSidebar();
  });

  window.addEventListener('beforeunload', () => { flushAll(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushAll();
  });

  import('./ui/reminder.js').then(({ initReminder }) => initReminder());
}

// ============ 辅助函数们 ============

function openMoreMenu() {
  const existing = document.getElementById('more-menu');
  if (existing) { existing.remove(); return; }
  const items = [
    { icon: '🏠', label: '背诵', href: '#/' },
    { icon: '📁', label: '资源总览', href: '#/resources' },
    { icon: '🎯', label: '待复习管理', href: '#/review' },
    { icon: '🔍', label: '搜索', href: '#/search' },
    { icon: '🌩️', label: '速记', href: '#/inbox' },
    { icon: '📤', label: '导出数据', action: 'export' },
    { icon: '📥', label: '导入备份', action: 'import' },
    { icon: '📑', label: '资料模板', href: '#/template' },
    { icon: '📄', label: '批量/导入文件', action: 'importDoc' },
    { icon: '📋', label: '批量粘贴', action: 'batchImport' },
    { icon: '⏰', label: '考试倒计时', href: '#/countdown' },
    { icon: '🗑', label: '回收站', href: '#/trash' },
    { icon: '❓', label: '帮助', href: '#/help' },
    { icon: '⚙️', label: '设置', href: '#/settings' },
  ];
  const menu = el('div', {
    id: 'more-menu',
    style: {
      position: 'fixed', top: '56px', right: '12px', background: 'var(--card)',
      borderRadius: '12px', boxShadow: 'var(--shadow-lg)', padding: '6px',
      zIndex: '9999', minWidth: '200px', display: 'flex', flexDirection: 'column', gap: '2px',
      border: '1px solid rgba(0,0,0,0.1)', maxHeight: '80vh', overflowY: 'auto'
    },
  });

  items.forEach(it => {
    const elStyle = { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', borderRadius: '8px', textDecoration: 'none', color: 'var(--text)', fontSize: '15px', cursor: 'pointer' };
    if (it.href) {
      menu.appendChild(el('a', { href: it.href, style: elStyle, onClick: () => menu.remove() }, [
        el('span', { text: it.icon }), el('span', { text: it.label })
      ]));
    } else if (it.action) {
      // 鼠标移到菜单项就提前取对应模块；触屏点击前的短间隙也能受益
      const warm = () => {
        try {
          if (it.action === 'import' && window.__preloadImportModal) window.__preloadImportModal();
          else if (it.action === 'export' && window.__preloadExportModal) window.__preloadExportModal();
          else if (it.action === 'importDoc' || it.action === 'batchImport') {
            if (!window.__preloadImportDoc) window.__preloadImportDoc = import('./views/importDoc.js').catch(() => null);
            window.__preloadImportDoc();
          }
        } catch (e) { }
      };
      menu.appendChild(el('div', {
        style: elStyle,
        onPointerenter: warm,
        onPointerdown: warm,
        onClick: async () => {
          menu.remove();
          if (it.action === 'importDoc') { import('./views/importDoc.js').then(m => m.globalImportDocModal()); }
          else if (it.action === 'batchImport') {
            const hash = window.location.hash;
            const chapterMatch = hash.match(/#\/chapter\/([a-zA-Z0-9-]+)/);
            const currentChapId = chapterMatch ? chapterMatch[1] : null;
            import('./views/importDoc.js').then(m => m.globalBatchImportModal(currentChapId));
          }
          else if (it.action === 'export') { import('./views/settingsExport.js').then(m => m.openExportModal()); }
          else if (it.action === 'import') { import('./views/settingsImport.js').then(m => m.openImportModal()); }
        }
      }, [el('span', { text: it.icon }), el('span', { text: it.label })]));
    }
  });
  document.body.appendChild(menu);
  // 打开「更多」菜单就顺手预热导入/导出弹窗：默认顶栏没有这两个按钮，
  // 之前从 ⋮ 点「导入备份」是第一次才 import（72KB 起等），点了很久才弹窗。
  try {
    if (window.__preloadImportModal) window.__preloadImportModal();
    if (window.__preloadExportModal) window.__preloadExportModal();
    if (!window.__preloadImportDoc) window.__preloadImportDoc = import('./views/importDoc.js').catch(() => null);
  } catch (e) { }
  setTimeout(() => {
    const close = (e) => {
      if (!menu.contains(e.target) && e.target.id !== 'btn-more' && !e.target.closest('#btn-more')) {
        menu.remove(); document.removeEventListener('pointerdown', close, true);
      }
    };
    document.addEventListener('pointerdown', close, true);
  }, 50);
}

function initSidebar() {
  const sidebar = document.getElementById('sidebar');
  const resizer = document.getElementById('sidebar-resizer');
  const closeBtn = document.getElementById('sidebar-close');
  const menuBtn = document.getElementById('btn-menu');
  if (!sidebar) return;
  const savedW = Number(localStorage.getItem('kg_sidebar_width') || 280);
  if (savedW >= 200 && savedW <= 600) document.documentElement.style.setProperty('--sidebar-w', savedW + 'px');
  // 如果用户从来没设置过，默认就是收起的（true）
  const savedState = localStorage.getItem('kg_sidebar_collapsed');
  const collapsed = savedState === null ? true : savedState === '1';
  if (collapsed) sidebar.classList.add('collapsed');
  function toggleSidebar(force) {
    const isCollapsed = force !== undefined ? !force : !sidebar.classList.contains('collapsed');
    sidebar.classList.toggle('collapsed', isCollapsed);
    localStorage.setItem('kg_sidebar_collapsed', isCollapsed ? '1' : '0');

    if (isCollapsed) {
      sidebar.style.setProperty('width', '0', 'important');
      sidebar.style.setProperty('padding', '0', 'important');
      sidebar.style.setProperty('display', 'none', 'important');
    } else {
      sidebar.style.removeProperty('width');
      sidebar.style.removeProperty('padding');
      sidebar.style.removeProperty('display');
    }

    if (window.innerWidth < 1024) {
      if (!isCollapsed) {
        sidebar.classList.add('overlay');
        document.body.classList.add('sidebar-open');
      } else {
        sidebar.classList.remove('overlay');
        document.body.classList.remove('sidebar-open');
      }
      document.getElementById('main').style.marginLeft = '0';
    } else {
      sidebar.classList.remove('overlay');
      document.body.classList.remove('sidebar-open');
    }

    if (!isCollapsed) {
      // 1. 广播大纲/数据改变事件，确保全局状态同步
      window.dispatchEvent(new Event('kg-outline-changed'));

      // 2. 重绘侧边栏
      if (typeof window.renderSidebar === 'function') {
        window.renderSidebar();
      } else if (typeof renderSidebar === 'function') {
        renderSidebar(); // 如果是在同文件内直接调用的
      }
    }
  }
  if (closeBtn) closeBtn.addEventListener('click', () => toggleSidebar(false));
  if (menuBtn) menuBtn.addEventListener('click', () => toggleSidebar());
  let dragging = false, startX = 0, startW = 0;
  if (resizer) {
    resizer.addEventListener('pointerdown', (e) => { dragging = true; startX = e.clientX; startW = sidebar.offsetWidth; resizer.setPointerCapture(e.pointerId); document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'; });
    resizer.addEventListener('pointermove', (e) => { if (!dragging) return; const w = Math.max(200, Math.min(600, startW + (e.clientX - startX))); document.documentElement.style.setProperty('--sidebar-w', w + 'px'); });
    resizer.addEventListener('pointerup', (e) => { if (!dragging) return; dragging = false; resizer.releasePointerCapture(e.pointerId); document.body.style.cursor = ''; document.body.style.userSelect = ''; localStorage.setItem('kg_sidebar_width', String(sidebar.offsetWidth)); });
    resizer.addEventListener('dblclick', () => { document.documentElement.style.setProperty('--sidebar-w', '280px'); localStorage.setItem('kg_sidebar_width', '280'); });
  }
  window.addEventListener('resize', () => {
    if (sidebar.classList.contains('collapsed')) { document.body.classList.remove('sidebar-open'); return; }
    if (window.innerWidth < 1024) { sidebar.classList.add('overlay'); document.body.classList.add('sidebar-open'); }
    else { sidebar.classList.remove('overlay'); document.body.classList.remove('sidebar-open'); }
  });
  if (!collapsed && window.innerWidth < 1024) { sidebar.classList.add('overlay'); document.body.classList.add('sidebar-open'); }
}

function showStorageError() {
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="empty" style="max-width:500px;margin:40px auto">
      <div class="empty-icon">⚠️</div>
      <div style="font-size:17px;font-weight:600;margin-bottom:12px">存储不可用</div>
      <div style="text-align:left;font-size:14px;line-height:1.8;color:var(--text-2)">
        当前打开方式不支持数据持久化，你的内容将无法保存。<br><br>
        <b>请改用以下方式打开：</b><br>
        • Windows：双击项目根目录的 <code>start.bat</code><br>
        • macOS：双击 <code>start.command</code><br>
        • 或手动运行 <code>python -m http.server 8080</code> 后访问 <code>http://localhost:8080</code>
      </div>
    </div>
  `;
}

// ============ 全局长按提示 ============
function attachLongPressTooltip(btn, text) {
  let timer = null;
  let tooltipEl = null;
  btn.style.userSelect = 'none';
  btn.style.webkitUserSelect = 'none';
  btn.style.webkitTouchCallout = 'none';
  btn.style.touchAction = 'manipulation';
  btn.setAttribute('draggable', 'false');
  const show = () => {
    if (tooltipEl) return;
    const rect = btn.getBoundingClientRect();
    tooltipEl = document.createElement('div');
    tooltipEl.style.cssText = `position: fixed; left: ${rect.left + rect.width / 2}px; top: ${rect.bottom + 8}px; transform: translateX(-50%); background: rgba(43,45,66,.95); color: #fff; padding: 6px 12px; border-radius: 6px; font-size: 12px; white-space: nowrap; pointer-events: none; z-index: 999999; box-shadow: 0 4px 12px rgba(0,0,0,0.3);`;
    tooltipEl.textContent = text;
    document.body.appendChild(tooltipEl);
    if (navigator.vibrate) navigator.vibrate(40);
  };
  const hide = () => { if (tooltipEl) { tooltipEl.remove(); tooltipEl = null; } };
  btn.addEventListener('touchstart', function (e) { e.preventDefault(); e.stopPropagation(); timer = setTimeout(show, 350); }, { passive: false });
  btn.addEventListener('touchend', function (e) { e.preventDefault(); clearTimeout(timer); setTimeout(hide, 1000); }, { passive: false });
  btn.addEventListener('touchmove', function (e) { clearTimeout(timer); hide(); }, { passive: true });
  btn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') timer = setTimeout(show, 500); });
  btn.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') { clearTimeout(timer); setTimeout(hide, 1000); } });
  btn.addEventListener('pointerleave', () => { clearTimeout(timer); hide(); });
}

// ============ 一次性迁移 ============
async function migrateImageNames() {
  if (localStorage.getItem('kg_migrated_imgname') === '1') return;
  try {
    const { dbAll, dbPut } = await import('./db.js');
    const all = await dbAll('images');
    let count = 0;
    for (const r of all) {
      if (r.type === 'pdf_placeholder') continue;
      if (!r.name) { r.name = `图片_${r.id.slice(0, 6)}`; await dbPut('images', r); count++; }
    }
    localStorage.setItem('kg_migrated_imgname', '1');
  } catch (e) { }
}

// ============ 自动云同步拦截 ============
window.addEventListener('beforeunload', () => {
  if (localStorage.getItem('kg_webdav_autosync') !== '1') return;
  const settings = JSON.parse(localStorage.getItem('kg_webdav_settings') || '{}');
  if (!settings.url || !settings.user || !settings.pass) return;
  const auth = 'Basic ' + btoa(`${settings.user}:${settings.pass}`);
  const baseUrl = settings.url.endsWith('/') ? settings.url : settings.url + '/';
  const fileName = '资料复习系统_云端备份.json';
  const backupData = { version: 1, timestamp: Date.now(), data: { kg_tasks: JSON.parse(localStorage.getItem('kg_tasks') || '[]'), kg_chapters: JSON.parse(localStorage.getItem('kg_chapters') || '[]'), kg_points: JSON.parse(localStorage.getItem('kg_points') || '[]'), kg_inbox: JSON.parse(localStorage.getItem('kg_inbox') || '[]'), kg_settings: JSON.parse(localStorage.getItem('kg_settings') || '{}') } };
  fetch(baseUrl + fileName, { method: 'PUT', headers: { 'Authorization': auth, 'Content-Type': 'application/json;charset=utf-8' }, body: JSON.stringify(backupData), keepalive: true }).catch(() => { });
});

// ============ 防止全站锁死 ============
setInterval(() => {
  if (document.body.style.overflow === 'hidden') {
    document.body.style.overflow = 'auto';
  }
  if (document.documentElement.style.overflow === 'hidden') {
    document.documentElement.style.overflow = 'auto';
  }
}, 500);

// ============ 全局粘贴事件 ============
window.addEventListener('paste', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  const text = e.clipboardData.getData('text');
  const items = e.clipboardData.items;
  let hasImage = false;
  for (let i = 0; i < items.length; i++) {
    if (items[i].type.indexOf('image') !== -1) { hasImage = true; break; }
  }
  if (!text && !hasImage) return;
  e.preventDefault();
  openPasteCreateModal(text, hasImage);
});

function openPasteCreateModal(text, hasImage) {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
  const textarea = el('textarea', { value: text || '', placeholder: hasImage ? '[包含图片，请去编辑页粘贴上传]' : '粘贴的内容...', style: { width: '100%', minHeight: '80px', padding: '10px', borderRadius: '8px', border: '1px solid rgba(0,0,0,.1)', marginBottom: '12px', outline: 'none', resize: 'vertical' } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px' } }, [
    el('h3', { text: '🌩️ 极速记录' }), textarea,
    el('div', { class: 'confirm-actions' }, [
      el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
      el('button', {
        class: 'btn btn-primary', text: '存入收集箱', onClick: () => {
          const val = textarea.value.trim(); if (!val) return;
          store.createPoint({ content: val }); mask.remove(); toastSuccess('已存入收集箱');
          if (location.hash === '#/' || location.hash === '') renderHome();
        }
      })
    ])
  ]);
  mask.appendChild(box); document.body.appendChild(mask); setTimeout(() => textarea.focus(), 100);
}

// ============ 全局：防键盘遮挡与解除滚动锁死 ============
document.addEventListener('focusin', (e) => {
  const target = e.target;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
    // 每次输入框聚焦时，强行确保页面可以滚动
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'auto';
    const view = document.getElementById('view');
    if (view) {
      view.style.overflowY = 'auto';
    }

    setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 300);
  }
});

//监听全站点击，随时准备解除任何不该有的滚动锁定
document.addEventListener('click', () => {
  const html = document.documentElement;
  const body = document.body;
  if (html.style.overflow === 'hidden') html.style.overflow = 'auto';
  if (body.style.overflow === 'hidden') body.style.overflow = 'auto';
});

// ============ 通用手势 ============
window.attachSwipeAction = function (container, onDelete, onStar) {
  let startX = 0, startY = 0, currentX = 0;
  const content = container.querySelector('.point-card-content');
  if (!content) return;
  let isSwiping = false;
  content.addEventListener('touchstart', (e) => { if (e.touches.length !== 1) return; startX = e.touches[0].clientX; startY = e.touches[0].clientY; currentX = 0; isSwiping = false; content.style.transition = 'none'; }, { passive: true });
  content.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const diffX = e.touches[0].clientX - startX; const diffY = e.touches[0].clientY - startY;
    if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 10) { isSwiping = true; currentX = Math.max(-80, Math.min(80, diffX)); content.style.transform = `translateX(${currentX}px)`; }
  }, { passive: true });
  content.addEventListener('touchend', (e) => {
    content.style.transition = 'transform 0.2s cubic-bezier(0.25, 0.8, 0.25, 1)';
    if (isSwiping) { e.stopPropagation(); e.preventDefault(); if (currentX < -40) content.style.transform = 'translateX(-80px)'; else if (currentX > 40) content.style.transform = 'translateX(80px)'; else content.style.transform = 'translateX(0)'; }
  });
  content.addEventListener('click', (e) => {
    if (isSwiping) return;
    if (content.style.transform && content.style.transform !== 'translateX(0px)') { content.style.transform = 'translateX(0)'; e.stopPropagation(); e.preventDefault(); }
  }, true);
};

// ============ 全局：回到顶部火箭（已取消） ============
// 原先右下角的 🚀 悬浮按钮与 fab 抽屉里的「回到顶部」功能重复，
// 且会在没有 fab 的页面单独冒出来，故移除创建逻辑；顺手清掉可能残留的旧节点。
const staleRocket = document.getElementById('global-back-to-top');
if (staleRocket) staleRocket.remove();

function updateBackToTopVisibility() {
  // 如果用户设置里隐藏了回到顶部，就直接返回
  if (localStorage.getItem('kg_hide_back_to_top') === '1') {
    const btnTop = document.getElementById('fab-back-to-top');
    const btnBottom = document.getElementById('fab-back-to-bottom');
    if (btnTop) btnTop.style.display = 'none';
    if (btnBottom) btnBottom.style.display = 'none';
    return;
  }

  let scrollTop = 0;
  let scrollHeight = 0;
  let clientHeight = 0;

  const pdfContainer = document.querySelector('.pdf-scroll-container');
  const viewContainer = document.getElementById('view');

  if (pdfContainer && viewContainer && viewContainer.contains(pdfContainer)) {
    scrollTop = pdfContainer.scrollTop;
    scrollHeight = pdfContainer.scrollHeight;
    clientHeight = pdfContainer.clientHeight;
  } else if (viewContainer) {
    scrollTop = viewContainer.scrollTop;
    scrollHeight = viewContainer.scrollHeight;
    clientHeight = viewContainer.clientHeight;
  } else {
    scrollTop = window.scrollY;
    scrollHeight = document.body.scrollHeight;
    clientHeight = window.innerHeight;
  }

  const fabBackToTop = document.getElementById('fab-back-to-top');
  const fabBackToBottom = document.getElementById('fab-back-to-bottom');
  const drawer = document.getElementById('fab-hidden-drawer');

  // ================= 1. 回到顶部逻辑 =================
  if (fabBackToTop) {
    if (scrollTop > 50) {
      if (fabBackToTop.style.display === 'none') {
        fabBackToTop.style.display = 'flex';
        if (drawer && drawer.style.display === 'none') drawer.style.display = 'flex';
      }
    } else {
      if (fabBackToTop.style.display !== 'none') {
        fabBackToTop.style.display = 'none';
      }
    }
  }

  // ================= 2. 回到底部逻辑 =================
  if (fabBackToBottom) {
    // 计算距离底部的距离
    const distanceToBottom = scrollHeight - scrollTop - clientHeight;

    // 如果距离底部大于 50px（说明下面还有内容），就显示回到底部按钮
    if (distanceToBottom > 50) {
      if (fabBackToBottom.style.display === 'none') {
        fabBackToBottom.style.display = 'flex';
        // 如果父级抽屉被收起了，也一并亮出来
        if (drawer && drawer.style.display === 'none') drawer.style.display = 'flex';
      }
    } else {
      if (fabBackToBottom.style.display !== 'none') {
        fabBackToBottom.style.display = 'none';
      }
    }
  }

  // ================= 3. 旧火箭逻辑（已移除，改为 fab 抽屉内的「回到顶部」） =================
}

window.addEventListener('scroll', updateBackToTopVisibility, true);
document.addEventListener('DOMContentLoaded', () => {
  const view = document.getElementById('view');
  if (view) view.addEventListener('scroll', updateBackToTopVisibility, { passive: true });
});

// ============ 全局路由切换清理============
window.addEventListener('hashchange', () => {
  const topbar = document.getElementById('topbar');
  if (topbar) topbar.style.display = '';

  // 离开编辑页时，恢复被 editPoint 隐藏（而非删除）的画板按钮
  ['btn-done', 'pdf-nav-prev', 'pdf-nav-next', 'pdf-nav-label'].forEach(id => {
    const n = document.getElementById(id);
    if (n && n.dataset.hiddenByEditPoint === '1' && !location.hash.startsWith('#/edit-point/')) {
      n.style.display = '';
    }
  });

  const view = document.getElementById('view');
  if (view) {
    // 强制清空所有内联样式，让 CSS 文件重新接管
    view.style.cssText = '';

    // 默认移除 PDF 专属类名
    view.classList.remove('pdf-active-view');

    // 如果是 PDF 页面，打上专属类名
    if (location.hash.startsWith('#/pdf-viewer/')) {
      view.classList.add('pdf-active-view');
    }
    // 注意：我们不需要在这里写 padding、overflow 等内联样式了！
    // 它们全都会由 main.css 里的 `#view` 和 `#view.pdf-active-view` 完美控制。
  }

  // 进入标注页时，隐藏顶栏多余的全局按钮
  const topbarActions = document.getElementById('topbar-actions');
  if (topbarActions) {
    if (location.hash.startsWith('#/annotate/')) {
      // 进入画板，把除了“更多(⋮)”以外的所有动态按钮全部隐藏
      topbarActions.querySelectorAll('.topbar-tool-btn').forEach(btn => {
        btn.style.display = 'none';
      });
    } else {
      // 离开画板，恢复显示
      topbarActions.querySelectorAll('.topbar-tool-btn').forEach(btn => {
        btn.style.display = 'flex'; // 注意这里要恢复成 flex，才能保持图标居中
      });
    }
  }

  // 下面是原有的组件清理逻辑（保持不变）
  if (!location.hash.startsWith('#/annotate/') && window.__annotatorCleanup) {
    window.__annotatorCleanup();
  }
  // 就地标注的悬浮工具条挂在 body 上，离开阅读器要收掉
  if (!location.hash.startsWith('#/pdf-viewer/') && window.__pdfAnnotateOn && window.__pdfInlineCleanup) {
    window.__pdfInlineCleanup();
  }

  const oldTouchBar = document.getElementById('review-touch-bar');
  if (oldTouchBar) oldTouchBar.remove();

  const oldQuickNote = document.getElementById('floating-folder-menu');
  if (oldQuickNote) oldQuickNote.remove();

  const fab = document.getElementById('fab-quick-note');
  if (fab) {
    const hidePages = ['#/annotate/', '#/edit-point/', '#/edit-chapter/', '#/edit-task/'];
    const shouldHide = hidePages.some(page => location.hash.startsWith(page));
    fab.style.display = shouldHide ? 'none' : 'flex';
  }

  setTimeout(updateBackToTopVisibility, 100);
  if (view) view.addEventListener('scroll', updateBackToTopVisibility, { passive: true });
});

// 启动全局 Emoji 替换魔法
initEmojiReplacer();

// ============ 联网状态可见（离线角标） ============
(function initNetworkBadge() {
  let badge = null;
  let hideTimer = null;
  let dismissed = false;   // 用户手动点 × 收起后，本次离线期间不再弹出（恢复在线后重置）
  const removeBadge = () => {
    if (badge) { badge.remove(); badge = null; }
  };
  const show = (online) => {
    if (online) {
      // 恢复在线：淡出并移除角标，同时重置手动关闭状态
      dismissed = false;
      removeBadge();
      return;
    }
    if (badge || dismissed) return;
    badge = document.createElement('div');
    badge.id = 'kg-network-badge';
    badge.style.cssText = 'position:fixed;top:0;left:0;right:0;background:#6B4E16;color:#FFF6D8;padding:6px 30px 6px 12px;text-align:center;font-size:12px;z-index:999998;box-shadow:0 2px 8px rgba(0,0,0,.12);';
    const txt = document.createElement('span');
    txt.textContent = '📴 当前离线：卡片、标注、导出、复习可用；OCR 拍照识别需联网预热后才能用。';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭离线提示';
    closeBtn.setAttribute('aria-label', '关闭离线提示');
    closeBtn.style.cssText = 'position:absolute;right:6px;top:50%;transform:translateY(-50%);width:20px;height:20px;min-height:0;padding:0;border:none;border-radius:4px;background:rgba(255,255,255,.14);color:#FFF6D8;font-size:15px;line-height:20px;text-align:center;cursor:pointer;touch-action:manipulation;';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissed = true;
      removeBadge();
    });
    badge.append(txt, closeBtn);
    document.body.appendChild(badge);
  };
  window.addEventListener('offline', () => show(false));
  window.addEventListener('online', () => show(true));
  // 启动即检测一次（含 navigator.onLine 为 false 的场景）
  setTimeout(() => show(navigator.onLine !== false), 1500);
  window.__kgNetworkBadge = { show, dismiss: () => { dismissed = true; removeBadge(); } };
})();

// ============ 数据保命机制 ============
function checkBackupSafety() {
  // 首页的黄条由 home.js 渲染（和「今日待复习」同尺寸、严丝合缝），这里不再叠加 fixed 条，
  // 否则会盖住顶栏、两条大小也对不上。其它页面仍用贴顶固定条提醒。
  const hash = window.location.hash || '';
  if (!hash || hash === '#/' || hash.startsWith('#/?')) return;

  const info = getBackupReminder();
  if (!info) return;

  // 已有则先移除，避免重复叠加
  const old = document.getElementById('kg-backup-warning');
  if (old) old.remove();

  const warningBar = document.createElement('div');
  warningBar.id = 'kg-backup-warning';
  // 尺寸对齐首页黄条：24px 高、11.5px 字、20px 按钮
  warningBar.style.cssText = 'position:fixed;top:0;left:0;right:0;box-sizing:border-box;height:24px;background:#FFF4D6;color:#8A6D1B;padding:2px 12px;font-size:11.5px;line-height:20px;z-index:999999;display:flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;';
  const label = document.createElement('span');
  label.textContent = '⚠️ ' + info.msg;
  label.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;';
  const btnGo = document.createElement('button');
  btnGo.className = 'btn btn-sm btn-primary';
  btnGo.style.cssText = 'padding:0 6px;height:20px;min-height:20px;line-height:20px;font-size:11px;flex-shrink:0;';
  btnGo.textContent = '立即备份';
  const goBackup = () => {
    warningBar.remove();
    location.hash = '#/settings';
    // 到设置页后直接执行一键备份
    setTimeout(() => { import('./views/settingsExport.js').then(m => m.quickBackup()).catch(() => { }); }, 350);
  };
  btnGo.onclick = (e) => { e.stopPropagation(); goBackup(); };
  warningBar.onclick = goBackup; // 点黄条任意处也能进入操作
  const btnLater = document.createElement('button');
  btnLater.className = 'btn btn-sm btn-ghost';
  btnLater.textContent = '今天不提醒';
  btnLater.style.cssText = 'padding:0 6px;height:20px;min-height:20px;line-height:20px;font-size:11px;flex-shrink:0;';
  btnLater.onclick = (e) => {
    e.stopPropagation();
    localStorage.setItem('kg_backup_dismissed_at', info.today);
    warningBar.remove();
  };
  const btnClose = document.createElement('button');
  btnClose.textContent = '✕';
  btnClose.title = '关闭（今天不再提醒）';
  btnClose.style.cssText = 'background:none;border:none;color:#8A6D1B;font-size:12px;line-height:1;cursor:pointer;padding:0 2px;flex-shrink:0;';
  btnClose.onclick = (e) => {
    e.stopPropagation();
    localStorage.setItem('kg_backup_dismissed_at', info.today);
    warningBar.remove();
  };
  warningBar.appendChild(label);
  warningBar.appendChild(btnGo);
  warningBar.appendChild(btnLater);
  warningBar.appendChild(btnClose);
  document.body.appendChild(warningBar);
  // 不再自动消失，直到用户处理
}

// 在启动时调用
setTimeout(checkBackupSafety, 2000);

// ============ 启动应用 ============
boot().catch(e => {
  console.error('启动失败', e);
  toastError('启动失败：' + e.message);
});

// ============ 多标签页防冲突机制 ============
(function initMultiTabGuard() {
  // 生成一个唯一的标签页 ID
  const tabId = Math.random().toString(36).substring(2, 9);

  // 页面加载时，广播自己的存在
  localStorage.setItem('kg_active_tab', JSON.stringify({ tabId, time: Date.now() }));

  // 监听 storage 变化（当其他标签页写入时触发）
  window.addEventListener('storage', (e) => {
    // 如果检测到其他标签页刚发了心跳，且当前页面不是最新活跃的
    if (e.key === 'kg_active_tab') {
      try {
        const data = JSON.parse(e.newValue);
        if (data && data.tabId !== tabId && Date.now() - data.time < 3000) {
          // 显示一个持久化警告条
          let warn = document.getElementById('kg-multitab-warn');
          if (!warn) {
            warn = document.createElement('div');
            warn.id = 'kg-multitab-warn';
            warn.style.cssText = 'position:fixed;top:0;left:0;right:0;background:var(--danger);color:#fff;padding:8px;text-align:center;font-size:13px;z-index:999999;font-weight:bold;';
            warn.textContent = '⚠️ 警告：检测到您在其他标签页打开了本系统，同时编辑可能会导致数据相互覆盖！请关闭多余的标签页。';
            document.body.appendChild(warn);
          }
        }
      } catch (err) { }
    }
  });
})();

// ============ 全局通用：长按 500ms 自动显示功能提示 ============
(function initGlobalLongPress() {
  let timer = null;
  let tooltipEl = null;

  const show = (target, text) => {
    if (!text) return;
    if (tooltipEl) tooltipEl.remove();

    const rect = target.getBoundingClientRect();
    tooltipEl = document.createElement('div');
    tooltipEl.style.cssText = `
      position: fixed; left: ${rect.left + rect.width / 2}px; top: ${rect.bottom + 8}px; 
      transform: translateX(-50%); background: rgba(43,45,66,.95); color: #fff; 
      padding: 6px 12px; border-radius: 6px; font-size: 12px; white-space: nowrap; 
      pointer-events: none; z-index: 999999; box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      animation: slideUp 0.2s ease-out;
    `;
    tooltipEl.textContent = text;
    document.body.appendChild(tooltipEl);
    if (navigator.vibrate) navigator.vibrate(30); // 手机端震动反馈
  };

  const hide = () => {
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  };

  // ============ 原有的长按提示气泡逻辑 ============
  document.addEventListener('pointerdown', (e) => {
    const target = e.target.closest('button, .btn, .tool-btn, .topbar-tool-btn, .tape-chip, .fab, #btn-more');
    if (!target) return;

    let tipText = target.getAttribute('title') ||
      target.getAttribute('data-tooltip') ||
      target.getAttribute('aria-label') ||
      (target.innerText ? target.innerText.trim() : '') ||
      (target.textContent ? target.textContent.trim() : '');

    if (!tipText || tipText.length > 10 || tipText.includes('\n')) {
      const html = target.innerHTML.toLowerCase();
      if (html.includes('svg') || html.includes('img')) {
        if (target.id === 'btn-more') tipText = '更多功能';
        else if (target.id === 'btn-back') tipText = '返回上一页';
        else if (target.id === 'btn-menu') tipText = '展开侧边栏';
        else if (target.classList.contains('topbar-tool-btn')) tipText = target.title || '快捷功能';
        else tipText = '按钮';
      } else {
        return;
      }
    }

    timer = setTimeout(() => {
      show(target, tipText);
    }, 500);
  }, { passive: true });

  document.addEventListener('pointerup', () => {
    clearTimeout(timer);
    setTimeout(hide, 1500);
  }, { passive: true });

  document.addEventListener('pointermove', () => {
    clearTimeout(timer);
    hide();
  }, { passive: true });

  document.addEventListener('pointercancel', () => {
    clearTimeout(timer);
    hide();
  }, { passive: true });

  //全局双向链接长按拦截器
  document.addEventListener('pointerdown', (e) => {
    const linkEl = e.target.closest('.knowledge-link');
    if (!linkEl) return;

    const startX = e.clientX;
    const startY = e.clientY;

    const linkTimer = setTimeout(() => {
      if (navigator.vibrate) navigator.vibrate(50);

      const url = linkEl.getAttribute('data-link-url');

      const oldMenu = document.getElementById('global-link-menu');
      if (oldMenu) oldMenu.remove();

      const rect = linkEl.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.id = 'global-link-menu';
      menu.style.cssText = `
        position: fixed; top: ${rect.bottom + 8}px; left: ${Math.max(10, rect.left)}px;
        background: var(--card); border: 1px solid rgba(0,0,0,.1); box-shadow: 0 8px 24px rgba(0,0,0,0.15);
        border-radius: 8px; padding: 4px; display: flex; flex-direction: column; z-index: 999999;
      `;

      const isEditPage = window.location.hash.includes('/edit-point/') || window.location.hash.includes('/edit-chapter/');

      const createBtn = (text, color, onClick, disabled = false) => {
        const btn = document.createElement('button');
        btn.className = 'btn btn-sm btn-ghost';
        btn.textContent = text;
        btn.style.cssText = `justify-content: flex-start; color: ${color}; font-size: 13px; padding: 8px 16px; opacity: ${disabled ? 0.5 : 1}; pointer-events: ${disabled ? 'none' : 'auto'};`;
        btn.onclick = (ev) => { ev.stopPropagation(); onClick(); menu.remove(); };
        return btn;
      };

      menu.appendChild(createBtn('🚀 前往', 'var(--primary)', () => { window.location.hash = url; }));
      // 改在 pointerdown 里触发跳转，并给个小延迟
      btn.onpointerdown = (ev) => {
        ev.preventDefault();
        setTimeout(() => {
          window.location.hash = route;
        }, 50);
      };
      menu.appendChild(createBtn('🔄 重置', '#B8860B', () => { window.location.hash = url; }));
      menu.appendChild(createBtn('🗑 删除', 'var(--danger)', () => {
        if (!isEditPage) return alert('请先进入编辑页面才能删除该连接');
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNode(linkEl);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('delete');
        const editor = document.querySelector('.rich-text-editor');
        if (editor) editor.dispatchEvent(new Event('input', { bubbles: true }));
      }, !isEditPage));
      menu.appendChild(createBtn('✖ 取消', 'var(--text-2)', () => { }));

      document.body.appendChild(menu);

      setTimeout(() => {
        document.addEventListener('pointerdown', (ev) => {
          if (!menu.contains(ev.target)) menu.remove();
        }, { once: true });
      }, 10);

    }, 500);

    const cancelLinkTimer = () => clearTimeout(linkTimer);
    linkEl.addEventListener('pointerup', cancelLinkTimer, { once: true });
    linkEl.addEventListener('pointermove', (ev) => {
      if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) cancelLinkTimer();
    }, { once: true });
    linkEl.addEventListener('pointerleave', cancelLinkTimer, { once: true });
  });

  // 供管理面板联动闪烁使用
  window.flashLink = function (id, isOn) {
    // 放宽查找，只要 data-link 里包含该 ID 的都算
    const links = document.querySelectorAll(`.knowledge-link[data-link-id="${id}"], .editor-link[data-link*="${id}"]`);

    links.forEach(link => {
      if (isOn) {
        link.dataset.origBg = link.style.background;
        link.dataset.origColor = link.style.color;

        link.style.transition = 'none';
        link.style.background = 'rgba(255, 209, 102, 0.9)';
        link.style.color = '#2B2D42';
        link.style.borderRadius = '4px';
        link.style.padding = '0 4px';

        // 强行滚动到屏幕中间
        link.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        link.style.transition = 'background 0.2s, color 0.2s';
        link.style.background = link.dataset.origBg || 'transparent';
        link.style.color = link.dataset.origColor || '#5C6BC0';
        link.style.padding = '0';
      }
    });
  };

})();

// ============ 每日数据自动快照机制 ============
async function autoSnapshot() {
  const today = new Date().toISOString().split('T')[0];
  const lastSnap = localStorage.getItem('kg_last_snapshot');
  if (lastSnap === today) return;
  try {
    // 快照改存 IndexedDB（backups 分区，只留最近一份）：
    // 以前是写 kg_snapshot_<日期> 到 localStorage，几万张卡片一份就几十 MB，
    // 会直接把 localStorage 顶爆，而且这些键没有任何读取方。
    const snapshotData = {
      tasks: JSON.parse(localStorage.getItem('kg_tasks') || '[]'),
      chapters: JSON.parse(localStorage.getItem('kg_chapters') || '[]'),
      points: JSON.parse(localStorage.getItem('kg_points') || '[]'),
      timestamp: new Date().toISOString()
    };
    await dbPut('backups', { id: 'snap_latest', at: Date.now(), data: snapshotData });
    localStorage.setItem('kg_last_snapshot', today);
  } catch (e) {
    console.warn('[snapshot] 每日快照失败：', e && e.message);
  }
}

// ================= 文件夹级「导入文件」（Word / PDF） =================
function pickImportFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    document.body.appendChild(input);
    input.click();
    setTimeout(() => { try { input.remove(); } catch (e) { } }, 60000);
  });
}

function pickImportFiles(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.style.display = 'none';
    input.onchange = () => resolve(Array.from(input.files || []));
    document.body.appendChild(input);
    input.click();
    setTimeout(() => { try { input.remove(); } catch (e) { } }, 60000);
  });
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 把整篇 HTML 拆成块级片段，每个块渲染成一张卡片
function splitHtmlBlocks(html) {
  try {
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    const blocks = Array.from(doc.body.children)
      .map(n => n.outerHTML.trim())
      .filter(h => h && h.replace(/<[^>]+>/g, ' ').trim().length > 0);
    if (blocks.length) return blocks;
    return html && html.trim() ? [html] : [];
  } catch (e) {
    return html && html.trim() ? [html] : [];
  }
}

function ensureSheetJs() {
  if (window.XLSX) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = () => resolve(!!window.XLSX);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

function parseCsvRows(text) {
  const rows = [];
  let row = [], cell = '', inQuote = false;
  const src = String(text || '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuote) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else { inQuote = false; }
      } else cell += ch;
    } else if (ch === '"') inQuote = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

function rowsToTableHtml(rows) {
  const body = rows.map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
  return `<table border="1" cellspacing="0" cellpadding="4" style="border-collapse:collapse;width:100%;font-size:13px">${body}</table>`;
}

// 统一导入：PDF 挂文件夹；Word/Excel/txt/md/csv 解析成卡片
async function importFileToFolder(file, folderId, autoOpen = false) {
  const name = file.name || '未命名文件';
  const ext = (name.split('.').pop() || '').toLowerCase();

  if (ext === 'pdf') {
    if (!ensurePdfJs()) throw new Error('PDF 引擎未加载');
    const pdfId = uuid();

    // 同一文件夹内不许重名：重名给「名称 (1)」「名称 (2)」……
    // （跨文件夹可以同名，跟文件管理器的直觉一致）
    const baseName = name.replace(/\.pdf$/i, '').trim() || '未命名 PDF';
    const usedNames = new Set(store.getFolderPdfs(folderId).map(x => String(x.name || '')));
    const lowerUsed = new Set([...usedNames].map(n => n.toLowerCase()));
    let finalBase = baseName;
    let counter = 1;
    while (lowerUsed.has(finalBase.toLowerCase())) {
      finalBase = `${baseName} (${counter})`;
      counter++;
    }
    const finalPdfName = `${finalBase}.pdf`;

    await dbPut('pdfs', { id: pdfId, blob: file, name: finalPdfName, createdAt: new Date().toISOString() });
    let pages = 0;
    try {
      const doc = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      pages = doc.numPages || 0;
    } catch (e) { console.warn('读取 PDF 页数失败', e); }
    store.addFolderPdf({ pdfId, folderId, name: finalBase, pages });
    if (autoOpen) navigate(`#/pdf-viewer/${pdfId}?folderId=${folderId || ''}`);
    return 'pdf';
  }

  if (ext === 'doc') throw new Error('旧版 .doc 不支持，请先另存为 .docx');

  if (ext === 'txt' || ext === 'md') {
    const text = await file.text();
    const paras = text.split(/\r?\n\s*\r?\n/).map(s => s.trim()).filter(Boolean);
    const list = paras.length ? paras : [text.trim()].filter(Boolean);
    if (!list.length) throw new Error('文件内容为空');
    list.forEach(p => store.createPoint({ taskId: folderId, content: `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>` }));
    return 'card';
  }

  if (ext === 'csv') {
    const rows = parseCsvRows(await file.text());
    if (!rows.length) throw new Error('CSV 内容为空');
    store.createPoint({ taskId: folderId, content: rowsToTableHtml(rows) });
    return 'card';
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const ready = await ensureSheetJs();
    if (!ready) throw new Error('Excel 解析库加载失败（需要联网）');
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    if (!rows.length) throw new Error('表格内容为空');
    store.createPoint({ taskId: folderId, content: rowsToTableHtml(rows) });
    return 'card';
  }

  if (ext === 'docx') {
    if (!window.mammoth) throw new Error('Word 解析库未加载，请刷新页面');
    const { value: html } = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    const blocks = splitHtmlBlocks(html);
    if (!blocks.length) throw new Error('文档里没有可导入的内容');
    blocks.forEach(b => store.createPoint({ taskId: folderId, content: b }));
    return 'card';
  }

  throw new Error('不支持的类型：.' + ext);
}

async function openFolderFileImport(folderId) {
  if (!folderId) return toastError('请先进入一个文件夹再导入文件');
  // 只导入 PDF（Word / Excel / txt 的入口已下线）
  const files = await pickImportFiles('.pdf,application/pdf');
  if (!files || !files.length) return;
  const autoOpen = files.length === 1;
  let ok = 0;
  const fails = [];
  for (const f of files) {
    try { await importFileToFolder(f, folderId, autoOpen); ok++; }
    catch (e) { fails.push(`${f.name}：${e.message || e}`); }
  }
  if (ok > 0) toastSuccess(`已导入 ${ok} 个 PDF（清晰度默认「自动」，在阅读器里点 🔎 可改）`);
  if (fails.length) toastError(`${fails.length} 个失败 · ${fails[0]}`);
  if (typeof window.renderFolderGlobal === 'function') window.renderFolderGlobal();
  // 侧边栏也列 PDF，导入完同步一次
  if (typeof window.renderSidebar === 'function') window.renderSidebar();
}

// 让文件夹里的 PDF 卡片等其它模块也能调起统一导入
window.__openFolderFileImport = openFolderFileImport;

// 新建文件夹（悬浮球与顶栏快捷按钮共用）
function promptCreateFolder() {
  let folderName = prompt('请输入新建文件夹的名称：');
  if (!folderName || !folderName.trim()) return;
  let finalName = folderName.trim();
  const currentTaskId = window.location.hash.includes('#/folder/') ? window.location.hash.split('#/folder/')[1].split('?')[0] : null;
  const siblings = currentTaskId ? store.getTasks().filter(t => t.parentId === currentTaskId) : store.getTasks().filter(t => !t.parentId);
  let baseName = finalName;
  let counter = 1;
  while (siblings.some(t => t.name === finalName)) {
    finalName = `${baseName} (${counter})`;
    counter++;
  }
  const newTask = store.createTask({ name: finalName, parentId: currentTaskId || null });
  toastSuccess(`文件夹「${finalName}」已创建`);

  // 强制刷新侧边栏
  if (typeof window.renderSidebarGlobal === 'function') {
    window.renderSidebarGlobal();
  } else if (typeof window.renderSidebar === 'function') {
    window.renderSidebar();
  }

  if (currentTaskId) navigate(`#/folder/${currentTaskId}?focusId=${newTask.id}`);
  else navigate(`#/?focusId=${newTask.id}`);
  setTimeout(() => {
    const allCards = Array.from(document.querySelectorAll('.card'));
    const targetCard = allCards.find(card => card.textContent.includes(finalName));
    if (targetCard) {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetCard.style.transition = 'background 0.5s';
      targetCard.style.background = 'rgba(142,202,230,0.3)';
      setTimeout(() => { targetCard.style.background = 'transparent'; }, 1500);
    }
  }, 200);
}

// ================= 全局通用悬浮球 (新建卡片 + 新建文件夹) =================
// 悬浮球按钮永远显示（不再受设置开关控制）；同样的功能也可以勾选成顶栏快捷按钮。
export function renderFAB(viewContainer, currentFolderId = null) {
  const oldFab = document.getElementById('global-fab-group');
  if (oldFab) oldFab.remove();

  let isExpanded = false;
  const btnSize = '36px';

  const fabGroup = el('div', {
    id: 'global-fab-group',
    style: {
      position: 'fixed',
      bottom: '24px',
      right: '20px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      zIndex: 9999999, // 改大！必须大过页面所有元素
      alignItems: 'center',
      pointerEvents: 'auto' // 确保不会被其他透明层拦截点击
    }
  });

  // ================= 1. 隐藏抽屉区 =================
  const hiddenDrawer = el('div', {
    id: 'fab-hidden-drawer',
    style: {
      display: 'none',
      flexDirection: 'column',
      gap: '8px',
      alignItems: 'center'
    }
  }, [
    // 回到顶部
    el('div', {
      id: 'fab-back-to-top',
      title: '回到顶部',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#FFE5E9', color: '#EF476F',
        display: 'none', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
      onClick: () => {
        const scrollContainer = document.querySelector('.pdf-scroll-container') || document.getElementById('view') || window;
        if (scrollContainer === window) window.scrollTo({ top: 0, behavior: 'smooth' });
        else scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }),

    // 回到底部按钮
    el('div', {
      id: 'fab-back-to-bottom',
      title: '回到底部',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#E0F7FA', color: '#00BCD4', // 这里采用了清新的青色/浅蓝配色
        display: 'none', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>`,
      onClick: () => {
        const scrollContainer = document.querySelector('.pdf-scroll-container') || document.getElementById('view') || window;
        if (scrollContainer === window) {
          window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
        } else {
          scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
        }
      }
    }),

    // 导入 PDF —— 放在「查看/插入大纲」前面
    el('div', {
      title: '导入 PDF',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#CDEFF7', color: '#0B6E7F',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
      onClick: () => openFolderFileImport(activeFolderId || finalFolderId)
    }),

    // 🎯 刷题中心 —— 放在「导入 PDF」下面、「查看/插入大纲」上面
    el('div', {
      title: '刷题中心',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#FFD8A8', color: '#9C4F00',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1.5" fill="currentColor"></circle></svg>`,
      onClick: () => {
        try { navigate('#/quiz'); } catch (e) { location.hash = '#/quiz'; }
      }
    }),

    // 插入大纲按钮
    el('div', {
      title: '查看/插入大纲',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#E6D3FF', color: '#6B46C1',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>`,
      onClick: () => {
        if (typeof window.openOutlineManagerGlobal === 'function') {
          window.openOutlineManagerGlobal();
        } else {
          toastError('大纲组件未加载');
        }
      }
    }),

    // 批量新建
    el('div', {
      title: '批量新建',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#B5E48C', color: '#1F4E31',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `
        <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          <line x1="12" y1="11" x2="12" y2="17"></line>
          <line x1="9" y1="14" x2="15" y2="14"></line>
        </svg>
      `,
      onClick: () => {
        if (typeof openBatchCreateModal === 'function') openBatchCreateModal(currentFolderId);
      }
    }),

    // 新建文件夹
    el('div', {
      title: '新建文件夹',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: '#FFD166', color: '#2B2D42',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`,
      onClick: () => promptCreateFolder()
    })
  ]);

  fabGroup.appendChild(hiddenDrawer);

  // ================= 2. 固定按钮：新建卡片 =================
  // 优先用调用方传入的真实 folderId（renderFolderDetail 传的就是当前文件夹），
  // 其次才是 URL；window.currentFolderId 全项目从未赋值，不能再当前置来源。
  let activeFolderId = currentFolderId || window.currentFolderId;
  const hashMatch = location.hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/) || location.hash.match(/^#\/folder\/([a-zA-Z0-9-]+)/);
  if (hashMatch && hashMatch[1]) {
    activeFolderId = hashMatch[1];
  }

  // ================= 3. 固定按钮：新建卡片 =================
  // 即使在极端情况（如刷新时 activeFolderId 丢失），也强行从 URL 中提取
  let finalFolderId = activeFolderId;
  if (!finalFolderId && location.hash.startsWith('#/folder/')) {
    finalFolderId = location.hash.split('#/folder/')[1].split('?')[0];
  }

  // 只要当前在文件夹页面，绝对要显示加号按钮（可在设置里关闭「新建卡片」悬浮球）
  if (finalFolderId && location.hash.startsWith('#/folder/')) {
    fabGroup.appendChild(el('div', {
      title: '新建卡片',
      style: {
        width: btnSize, height: btnSize, minHeight: btnSize, padding: '0',
        background: 'var(--primary)', color: '#fff',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
        boxShadow: 'none', border: 'none', outline: 'none'
      },
      innerHTML: `<svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
      onClick: () => {
        if (typeof navigate === 'function') {
          navigate(`#/edit-point/new?taskId=${finalFolderId}`);
        } else {
          window.location.hash = `#/edit-point/new?taskId=${finalFolderId}`;
        }
      },
    }));
  }

  // ================= 3. 展开/收起小箭头 =================
  const toggleBtn = el('div', {
    title: '更多操作',
    style: {
      width: '24px', height: '24px', minHeight: '24px', padding: '0',
      background: 'var(--card)', color: 'var(--text-2)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      borderRadius: '50%', cursor: 'pointer', boxSizing: 'border-box',
      boxShadow: 'none', border: '1px solid rgba(0,0,0,0.1)', outline: 'none',
      marginTop: '2px'
    },
    innerHTML: `<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round" style="transition: transform 0.2s; transform: rotate(${isExpanded ? '180deg' : '0deg'});"><polyline points="18 15 12 9 6 15"></polyline></svg>`,
    onClick: (e) => {
      e.stopPropagation();
      isExpanded = !isExpanded;
      hiddenDrawer.style.display = isExpanded ? 'flex' : 'none';
      const svg = toggleBtn.querySelector('svg');
      if (svg) svg.style.transform = `rotate(${isExpanded ? '180deg' : '0deg'})`;
    }
  });

  fabGroup.appendChild(toggleBtn);
  viewContainer.appendChild(fabGroup);
}

// ================= 批量新建模态框 =================
function openBatchCreateModal(folderId) {
  let type = 'point'; // 'point' | 'folder'
  let mode = 'list';  // 'list' (按行输入) | 'count' (按数量生成)
  let autoSuffix = true;
  let tempFolders = [];

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column' } });

  // 统一的刷新函数，防止跳回首页
  const refreshCurrentView = () => {
    // 1. 刷新侧边栏
    if (typeof window.renderSidebar === 'function') window.renderSidebar();
    window.dispatchEvent(new Event('kg-outline-changed'));

    // 2. 根据当前路由判断刷新哪里
    const hash = window.location.hash;
    if (hash.includes('/folder/')) {
      // 当前在文件夹内：提取 ID，原地刷新
      const currentFolderId = hash.split('/folder/')[1].split('?')[0];
      if (typeof window.renderFolderGlobal === 'function') {
        window.renderFolderGlobal();
      } else if (typeof renderFolderDetail === 'function') {
        renderFolderDetail({ params: { taskId: currentFolderId }, query: {} });
      }
    } else {
      // 当前在首页：刷新首页
      if (typeof renderHome === 'function') {
        renderHome();
      } else if (typeof window.renderHomeGlobal === 'function') {
        window.renderHomeGlobal();
      }
    }
  };

  const renderPanel = () => {
    box.innerHTML = '';
    box.appendChild(el('h3', { text: '📦 批量新建', style: { fontSize: '16px', marginBottom: '12px' } }));

    // 双色区分风：左侧浅蓝，右侧浅绿
    box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '16px', fontSize: '12px', flexWrap: 'nowrap' } }, [

      // 左侧：新建类型（浅蓝色系）
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: '新建类型：', style: { color: 'var(--text-2)', whiteSpace: 'nowrap' } }),
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('div', {
            text: '卡片',
            style: { padding: '4px 12px', cursor: 'pointer', borderRadius: '6px', border: `1px solid ${type === 'point' ? 'var(--primary)' : 'rgba(142, 202, 230, 0.3)'}`, fontWeight: type === 'point' ? '600' : '400', background: type === 'point' ? 'var(--primary)' : 'rgba(142, 202, 230, 0.15)', color: type === 'point' ? '#fff' : 'var(--primary-dark)', transition: 'all 0.2s' },
            onClick: () => { type = 'point'; renderPanel(); }
          }),
          el('div', {
            text: '文件夹',
            style: { padding: '4px 12px', cursor: 'pointer', borderRadius: '6px', border: `1px solid ${type === 'folder' ? 'var(--primary)' : 'rgba(142, 202, 230, 0.3)'}`, fontWeight: type === 'folder' ? '600' : '400', background: type === 'folder' ? 'var(--primary)' : 'rgba(142, 202, 230, 0.15)', color: type === 'folder' ? '#fff' : 'var(--primary-dark)', transition: 'all 0.2s' },
            onClick: () => { type = 'folder'; renderPanel(); }
          })
        ])
      ]),

      // 右侧：命名形式（浅绿色系）
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('span', { text: '命名形式：', style: { color: 'var(--text-2)', whiteSpace: 'nowrap' } }),
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('div', {
            text: '按行',
            style: { padding: '4px 12px', cursor: 'pointer', borderRadius: '6px', border: `1px solid ${mode === 'list' ? '#9ED373' : 'rgba(158, 211, 115, 0.4)'}`, fontWeight: mode === 'list' ? '600' : '400', background: mode === 'list' ? '#9ED373' : 'rgba(158, 211, 115, 0.15)', color: mode === 'list' ? '#fff' : '#4E7E2D', transition: 'all 0.2s' },
            onClick: () => { mode = 'list'; renderPanel(); }
          }),
          el('div', {
            text: '按量',
            style: { padding: '4px 12px', cursor: 'pointer', borderRadius: '6px', border: `1px solid ${mode === 'count' ? '#9ED373' : 'rgba(158, 211, 115, 0.4)'}`, fontWeight: mode === 'count' ? '600' : '400', background: mode === 'count' ? '#9ED373' : 'rgba(158, 211, 115, 0.15)', color: mode === 'count' ? '#fff' : '#4E7E2D', transition: 'all 0.2s' },
            onClick: () => { mode = 'count'; renderPanel(); }
          })
        ])
      ])

    ]));

    // 输入区
    const inputWrapper = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' } });

    let textarea, baseNameInput, countInput;

    if (mode === 'list') {
      textarea = el('textarea', {
        placeholder: '每行输入一个名称，支持直接粘贴多行...',
        style: { width: '100%', height: '120px', padding: '10px', borderRadius: '8px', border: '1px solid #ccc', fontSize: '13px', resize: 'vertical', outline: 'none' }
      });
      inputWrapper.appendChild(textarea);
    } else {
      baseNameInput = el('input', { type: 'text', placeholder: '基础名称 (如：第1题)', style: { width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ccc', fontSize: '13px', outline: 'none' } });
      inputWrapper.appendChild(baseNameInput);
    }
    box.appendChild(inputWrapper);

    // 底部极简一行（数量 + 勾选 + 按钮）
    const footerRow = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '4px' } }, [
      // 左侧：数量与自动后缀
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        mode === 'count' ? el('input', { type: 'number', min: '1', max: '100', value: '10', style: { width: '45px', padding: '4px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none' } }) : null,
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap' } }, [
          el('input', { type: 'checkbox', checked: autoSuffix, onChange: (e) => autoSuffix = e.target.checked, style: { width: '14px', height: '14px', margin: 0 } }),
          el('span', { text: '自动加后缀' })
        ])
      ]),
      // 右侧：操作按钮
      el('div', { style: { display: 'flex', gap: '6px', flexShrink: 0 } }, [
        el('button', { class: 'btn btn-ghost btn-sm', text: '取消', style: { padding: '0 10px', fontSize: '12px', minHeight: '28px' }, onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-primary btn-sm', text: '开始生成', style: { padding: '0 12px', fontSize: '12px', minHeight: '28px' },
          onClick: () => {
            let names = [];
            if (mode === 'list') {
              names = textarea.value.split('\n').map(s => s.trim()).filter(Boolean);
            } else {
              const baseName = baseNameInput.value.trim();
              const countEl = footerRow.querySelector('input[type="number"]');
              const count = countEl ? parseInt(countEl.value) : 0;

              if (!baseName) return toastError('请输入基础名称');
              if (!count || count < 1) return toastError('请输入正确的数量');
              for (let i = 1; i <= count; i++) {
                names.push(`${baseName} (${i})`);
              }
            }

            if (names.length === 0) return toastError('请输入内容');

            if (type === 'point') {
              // 注意：这里传入的 folderId 可能是 null
              const existingPoints = store.getPoints(folderId || null) || [];
              const existingContents = new Set(existingPoints.map(p => p.content));
              let count = 0;

              names.forEach(name => {
                let finalName = name;
                if (autoSuffix) {
                  let counter = 1;
                  while (existingContents.has(finalName)) {
                    finalName = `${name} (${counter})`;
                    counter++;
                  }
                }
                existingContents.add(finalName);

                // 创建卡片
                store.createPoint({ taskId: folderId || null, content: finalName });
                count++;
              });
              toastSuccess(`成功创建 ${count} 张卡片`);
              mask.remove();
              refreshCurrentView(); // 使用新的刷新逻辑

            } else {
              tempFolders = [...names];
              renderFolderReview();
            }
          }
        })
      ])
    ]);
    box.appendChild(footerRow);
  };

  const renderFolderReview = () => {
    box.innerHTML = '';
    box.appendChild(el('h3', { text: '📁 确认文件夹名称', style: { fontSize: '16px', marginBottom: '12px' } }));
    box.appendChild(el('div', { text: '你可以点击旁边的笔修改名字', style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '12px' } }));

    const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '250px', overflowY: 'auto', marginBottom: '16px' } });

    tempFolders.forEach((name, i) => {
      list.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '8px', background: 'var(--bg)', borderRadius: '6px' } }, [
        el('span', { text: '📁', style: { fontSize: '16px' } }),
        el('span', { text: name, style: { flex: '1', fontSize: '13px', fontWeight: '500' } }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '✏️', style: { padding: '0 4px', height: '24px', minHeight: 'auto' },
          onClick: () => {
            const newName = prompt('修改名称：', name);
            if (newName && newName.trim()) {
              tempFolders[i] = newName.trim();
              renderFolderReview();
            }
          }
        })
      ]));
    });
    box.appendChild(list);

    box.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } }, [
      el('button', { class: 'btn btn-ghost btn-sm', text: '返回', onClick: renderPanel }),
      el('button', {
        class: 'btn btn-primary btn-sm', text: '确认创建',
        onClick: () => {
          const existingTasks = store.getTasks() || [];
          const existingNames = new Set(existingTasks.map(t => t.name));
          let count = 0;

          tempFolders.forEach(name => {
            let finalName = name;
            if (autoSuffix) {
              let counter = 1;
              while (existingNames.has(finalName)) {
                finalName = `${name} (${counter})`;
                counter++;
              }
            }
            existingNames.add(finalName);
            store.createTask({ name: finalName, parentId: folderId || null });
            count++;
          });

          toastSuccess(`成功创建 ${count} 个文件夹`);
          mask.remove();
          refreshCurrentView(); // 使用新的刷新逻辑
        }
      })
    ]));
  };

  renderPanel();
  mask.appendChild(box);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}


// ================= 全局大纲管理器 =================
window.openOutlineManagerGlobal = function () {
  // 1. 初始化数据
  // allOutlines = 全量（所有文件夹），outlineData = 当前文件夹可见的那一份。
  // 管理器只操作本文件夹，落盘时再与全量合并，别的文件夹的大纲不会被写掉。
  let allOutlines = [];
  try {
    allOutlines = JSON.parse(localStorage.getItem('kg_custom_outlines') || '[]');
    allOutlines.forEach(node => {
      if (!node.id) node.id = 'ol_' + Math.random().toString(36).substr(2, 9);
      if (node.linkId && !node.links) {
        node.links = [{ startId: node.linkId, startName: node.linkName, startType: node.linkType, endId: null, endName: null, endType: null }];
        delete node.linkId; delete node.linkName; delete node.linkType;
      } else if (!node.links) { node.links = []; }
      if (node.parentId === undefined) node.parentId = null;
    });
  } catch (e) { allOutlines = []; }

  // ================= 按文件夹隔离 =================
  // 每个文件夹只显示自己的大纲：优先看 node.taskId（新建时绑定），
  // 老数据没有 taskId 就按 links/卡片归属推断。
  const resolveFolderId = () => {
    const hash = window.location.hash || '';
    const mFolder = hash.match(/#\/folder\/([^/?#]+)/);
    if (mFolder) return decodeURIComponent(mFolder[1]);
    const mPoint = hash.match(/#\/edit-point\/([^/?#]+)/);
    if (mPoint) {
      try {
        const p = (store.getPoints() || []).find(x => x.id === decodeURIComponent(mPoint[1]));
        if (p && p.taskId) return p.taskId;
      } catch (e) { }
    }
    return null;
  };
  const folderId = resolveFolderId();
  const folderCardIds = folderId
    ? new Set(((store.getPoints && store.getPoints()) || []).filter(p => p.taskId === folderId).map(p => p.id))
    : null;

  const inFolderScope = (n) => {
    if (!folderId) return true;                       // 首页 / 非文件夹页：不隔离
    if (n.taskId) return n.taskId === folderId;       // 有归属就看归属
    if (!n.links || n.links.length === 0) return false; // 无归属又没链接：留给创建它的文件夹
    return n.links.some(l => {
      if (Array.isArray(l.cardIds)) return l.cardIds.some(id => folderCardIds.has(id));
      if (l.startType === 'point' && l.startId && folderCardIds.has(l.startId)) return true;
      if (l.endType === 'point' && l.endId && folderCardIds.has(l.endId)) return true;
      return false;
    });
  };

  let outlineData = [];
  if (!folderId) {
    outlineData = allOutlines.slice();
  } else {
    // 命中的节点 + 祖先 + 子孙都保留，避免大纲树被拦腰截断
    const byId = new Map(allOutlines.map(o => [o.id, o]));
    const keepIds = new Set();
    allOutlines.forEach(o => { if (inFolderScope(o)) keepIds.add(o.id); });
    Array.from(keepIds).forEach(id => {
      let cur = byId.get(id), guard = 0;
      while (cur && guard++ < 200) {
        const pid = cur.parentId || cur.parentOutlineId;
        if (!pid) break;
        keepIds.add(pid);
        cur = byId.get(pid);
      }
    });
    let grew = true;
    while (grew) {
      grew = false;
      allOutlines.forEach(o => {
        const pid = o.parentId || o.parentOutlineId;
        if (pid && keepIds.has(pid) && !keepIds.has(o.id)) { keepIds.add(o.id); grew = true; }
      });
    }
    outlineData = allOutlines.filter(o => keepIds.has(o.id));
  }

  // 落盘：本文件夹的（含改/删）+ 其它文件夹原样保留
  const writeOutlines = () => {
    if (folderId) outlineData.forEach(n => { if (!n.taskId) n.taskId = folderId; });
    const keepIds = new Set(outlineData.map(n => n.id));
    const others = allOutlines.filter(n => !keepIds.has(n.id) && !inFolderScope(n));
    allOutlines = [...others, ...outlineData];
    localStorage.setItem('kg_custom_outlines', JSON.stringify(allOutlines));
  };

  const isEditPage = window.location.hash.includes('/edit-point/');
  const activeEditor = isEditPage ? (document.querySelector('.rich-text-editor') || null) : null;

  const msk = el('div', { class: 'confirm-mask', style: { zIndex: 9999999 } });
  const mBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '480px', padding: '16px' } });
  // 一律走作用域合并写入，绝不能直接写 outlineData（会丢掉别的文件夹的大纲）
  const saveOutline = writeOutlines;

  let batchSelectedIds = new Set();
  let selectedOutlineId = null;

  // 获取所有子孙节点
  const getAllDescendants = (id) => {
    let res = [];
    const children = outlineData.filter(n => n.parentId === id);
    children.forEach(c => { res.push(c.id); res = res.concat(getAllDescendants(c.id)); });
    return res;
  };

  // 检查同级重名
  const isDuplicateName = (name, parentId, excludeId = null) => {
    return outlineData.some(n => n.parentId === parentId && n.id !== excludeId && n.text === name);
  };

  // 递归勾选联动
  const toggleSelectWithChildren = (id, isChecked) => {
    if (isChecked) {
      batchSelectedIds.add(id);
      getAllDescendants(id).forEach(childId => batchSelectedIds.add(childId));
    } else {
      batchSelectedIds.delete(id);
      getAllDescendants(id).forEach(childId => batchSelectedIds.delete(childId));
    }
  };

  // ================= 快捷新建节点 =================
  const createNode = (parentId) => {
    const name = prompt('请输入名称：', '新大纲');
    if (!name || !name.trim()) return;
    const finalName = name.trim();
    if (isDuplicateName(finalName, parentId)) return toastError('同级目录下已存在同名大纲');

    // 归属当前文件夹（folderId 已按 hash / 卡片所属文件夹解析好，编辑页也能正确绑定）
    const currentFolderId = folderId;

    const newNode = {
      // 加入随机后缀，防止 Date.now() 在同一毫秒内生成相同 ID
      id: 'ol_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      text: finalName,
      parentId: parentId,
      taskId: currentFolderId, // 自动绑定到当前所在文件夹
      collapsed: false,
      showOnList: true,
      links: []
    };

    // 1. 找到当前父节点下的所有兄弟节点
    const siblings = outlineData.filter(n => n.parentId === parentId);

    if (siblings.length === 0) {
      // 如果没有兄弟节点，说明它是这个父级下的第一个，直接 push 没问题
      outlineData.push(newNode);
    } else {
      // 2. 如果有兄弟节点，找到最后一个兄弟节点的位置，插在它后面
      const lastSibling = siblings[siblings.length - 1];
      const lastIdx = outlineData.findIndex(n => n.id === lastSibling.id);

      if (lastIdx !== -1) {
        outlineData.splice(lastIdx + 1, 0, newNode);
      } else {
        // 兜底：如果因为数据混乱没找到，直接放最后
        outlineData.push(newNode);
      }
    }

    selectedOutlineId = newNode.id;

    // 创建后立刻存盘
    writeOutlines();

    renderManager();
    // 通知侧边栏和底层页面实时刷新
    if (typeof window.renderSidebar === 'function') {
      window.renderSidebar();
    }
    window.dispatchEvent(new Event('kg-outline-changed'));

    toastSuccess(`大纲「${finalName}」已创建`);
  };

  // 编辑弹窗
  const openEditDialog = (node) => {
    const editMask = el('div', { class: 'confirm-mask', style: { zIndex: 99999999 } });
    const editBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '360px', width: '90%', padding: '16px' } });
    const textarea = el('textarea', { style: { width: '100%', height: '100px', padding: '8px', borderRadius: '6px', border: '1px solid #ccc', fontSize: '13px', outline: 'none', marginBottom: '10px', resize: 'vertical', boxSizing: 'border-box' } });
    textarea.value = node.text || '';

    const toolbar = el('div', { style: { display: 'flex', gap: '6px', marginBottom: '16px', flexWrap: 'wrap' } });
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '复制', style: { padding: '0 8px', height: '24px', fontSize: '11px' }, onClick: () => { if (!textarea.value) return; navigator.clipboard.writeText(textarea.value); toastSuccess('已复制'); } }));
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 8px', height: '24px', fontSize: '11px' }, onClick: () => { textarea.focus(); textarea.select(); } }));
    toolbar.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '删除', style: { padding: '0 8px', height: '24px', fontSize: '11px', color: 'var(--danger)' }, onClick: () => { textarea.value = ''; textarea.focus(); } }));

    editBox.appendChild(el('h3', { text: '编辑大纲', style: { fontSize: '15px', marginBottom: '10px', fontWeight: 'bold' } }));
    editBox.appendChild(textarea);
    editBox.appendChild(toolbar);

    editBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '取消', style: { height: '28px' }, onClick: () => editMask.remove() }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '保存', style: { height: '28px' }, onClick: () => {
          const newText = textarea.value.trim();
          if (!newText) return toastError('名称不能为空');
          if (isDuplicateName(newText, node.parentId, node.id)) return toastError('同级目录下已存在同名大纲');
          node.text = newText;
          saveOutline(); renderManager(); editMask.remove(); toastSuccess('已保存');
        }
      })
    ]));

    editMask.appendChild(editBox);
    editMask.onclick = (ev) => { if (ev.target === editMask) editMask.remove(); };
    document.body.appendChild(editMask);
    setTimeout(() => { textarea.focus(); textarea.select(); }, 100);
  };

  const openStartEndSelector = (node, onComplete) => {
    let step = 'start';
    let tempStart = null;
    let tempEnd = null;
    // 重绘弹窗时保留列表滚动位置与搜索词：选完起点/终点后停留在刚才点的地方，不弹回顶部
    let selectorScrollTop = 0;
    let selectorKeyword = '';
    const allTasks = store.getTasks() || [];
    const parentOutline = outlineData.find(o => o.id === (node.parentId || node.parentOutlineId));

    // 起讫点选择器只展示「当前大纲所在文件夹」里的内容（见下方 scopeFolderId），
    // 不再把全库文件夹都列出来。
    const allPointsData = JSON.parse(localStorage.getItem('kg_points') || '[]');
    let availablePoints = allPointsData.filter(p => !p.deletedAt)
      .sort((a, b) => (a.order || 0) - (b.order || 0));

    // 保留全局任务树，renderAll 里按 parentId 递归渲染
    let availableTasks = allTasks.slice();

    // ================= 限定在当前文件夹内 =================
    // 用户要求：建立连接大纲时只出现「它所在文件夹」里的文件，
    // 而不是全库所有文件夹（原来会把别处的文件夹也列出来，选着乱）。
    const scopeFolderId = (() => {
      if (node.taskId) return node.taskId;
      const hash = window.location.hash || '';
      const mFolder = hash.match(/#\/folder\/([^/?#]+)/);
      if (mFolder) return decodeURIComponent(mFolder[1]);
      const mPoint = hash.match(/#\/edit-point\/([^/?#]+)/);
      if (mPoint) {
        const hit = availablePoints.find(x => x.id === decodeURIComponent(mPoint[1]));
        if (hit) return hit.taskId || hit.chapterId || null;
      }
      return null;
    })();

    // 当前文件夹 + 所有子孙文件夹的 id：卡片挂在其中任何一个都算「本文件夹内」
    let scopeFolderIds = null;
    if (scopeFolderId) {
      const ids = new Set([scopeFolderId]);
      let grew = true;
      while (grew) {
        grew = false;
        allTasks.forEach(t => {
          if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) { ids.add(t.id); grew = true; }
        });
      }
      // 老数据的 chapterId 可能指向 kg_chapters 里的「章节」而不是文件夹，
      // 这里把章节映射回它所属的文件夹，否则这些卡片会被误判为「不在本文件夹」。
      const chapterToTask = new Map();
      try {
        (JSON.parse(localStorage.getItem('kg_chapters') || '[]') || []).forEach(c => {
          if (c && c.id && c.taskId) chapterToTask.set(c.id, c.taskId);
        });
      } catch (e) { }
      const folderOfPoint = (p) => {
        if (p.taskId && ids.has(p.taskId)) return p.taskId;
        if (p.chapterId && ids.has(p.chapterId)) return p.chapterId;
        const t = p.chapterId ? chapterToTask.get(p.chapterId) : null;
        return t && ids.has(t) ? t : null;
      };
      scopeFolderIds = ids;
      // 统一把 taskId 补齐成文件夹 id（只改展示用的副本，不动库里的数据），
      // 这样 renderAll 的 taskId===文件夹 过滤和起终点区间取序都能对上。
      availablePoints = availablePoints
        .filter(p => !!folderOfPoint(p))
        .map(p => ({ ...p, taskId: folderOfPoint(p) }));
      // 根目录自身不参与列表（它就是「本文件夹」），只留它下面的子文件夹
      availableTasks = availableTasks.filter(t => ids.has(t.id) && t.id !== scopeFolderId);
    }

    // ================= 父大纲范围限制 =================
    // 上级大纲直接连过的文件夹（子级时也要能选它们作起终点）
    let parentFolderIds = new Set();
    if (parentOutline) {
      const parentPointsSet = new Set();

      // 优先使用父大纲的 cardIds 来限制子大纲可选范围
      if (parentOutline.links && parentOutline.links.length > 0) {
        parentOutline.links.forEach(link => {
          if (link.startType === 'folder' && link.startId) parentFolderIds.add(link.startId);
          if (link.endType === 'folder' && link.endId) parentFolderIds.add(link.endId);
          if (link.cardIds && link.cardIds.length > 0) {
            link.cardIds.forEach(id => parentPointsSet.add(id));
          } else if (link.startType === 'point' && link.endType === 'point' && link.startId && link.endId) {
            const startIdx = availablePoints.findIndex(p => p.id === link.startId);
            const endIdx = availablePoints.findIndex(p => p.id === link.endId);
            if (startIdx !== -1 && endIdx !== -1) {
              const min = Math.min(startIdx, endIdx), max = Math.max(startIdx, endIdx);
              availablePoints.slice(min, max + 1).forEach(p => parentPointsSet.add(p.id));
            }
          } else {
            if (link.startType === 'point' && link.startId) parentPointsSet.add(link.startId);
            if (link.endType === 'point' && link.endId) parentPointsSet.add(link.endId);
          }
        });
      }
      // 上级大纲还没连接任何东西 → 子级没有可选范围（不再退化成"全部都列"）
      availablePoints = parentPointsSet.size > 0
        ? availablePoints.filter(p => parentPointsSet.has(p.id))
        : [];
      availableTasks = [];
    }

    // ================= 同级大纲已占用范围剔除 =================
    // 用户规则：同级大纲之间不重复连接同一批文件/卡片。
    // 例：22/33/44 已被同级大纲连走时，新建同级大纲的列表里只出现未关联的 34。
    // 只排除「其他同级节点」；当前节点自身的连接保留，编辑时仍能看到并改回原文件。
    const siblingOutlines = outlineData.filter(n =>
      n.id !== node.id &&
      (n.parentId || null) === (node.parentId || null) &&
      (n.parentOutlineId || null) === (node.parentOutlineId || null)
    );
    const siblingFolderIds = new Set();
    const siblingPointIds = new Set();
    siblingOutlines.forEach(sib => {
      (sib.links || []).forEach(link => {
        if (link.startType === 'folder' && link.startId) siblingFolderIds.add(link.startId);
        if (link.endType === 'folder' && link.endId) siblingFolderIds.add(link.endId);
        if (Array.isArray(link.cardIds)) link.cardIds.forEach(id => { if (id) siblingPointIds.add(id); });
        if (link.startType === 'point' && link.startId) siblingPointIds.add(link.startId);
        if (link.endType === 'point' && link.endId) siblingPointIds.add(link.endId);
      });
    });
    // 连过某文件夹里的卡片，也算这个文件夹已与同级大纲关联，文件夹本身也不再出现
    allPointsData.forEach(p => {
      if (p && siblingPointIds.has(p.id)) {
        const fid = p.taskId || p.chapterId;
        if (fid) siblingFolderIds.add(fid);
      }
    });
    if (siblingFolderIds.size) {
      availableTasks = availableTasks.filter(t => !siblingFolderIds.has(t.id));
      siblingFolderIds.forEach(id => parentFolderIds.delete(id));
    }
    if (siblingPointIds.size) {
      availablePoints = availablePoints.filter(p => !siblingPointIds.has(p.id));
    }

    if (availablePoints.length === 0) {
      setTimeout(() => toastError(parentOutline
        ? '上级大纲还没有连接任何文件，先给上级大纲加起讫点'
        : '当前文件夹里没有可连接的卡片'), 100);
    }

    const selectorMask = el('div', { class: 'confirm-mask', style: { zIndex: 999999999 } });
    const selectorBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '380px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column', maxHeight: '80vh' } });

    const renderSelector = () => {
      // 记住重绘前的滚动位置：切换 起点→终点 时列表重建，这里把位置带过去
      const prevTree = selectorBox.querySelector('.kg-sel-tree');
      if (prevTree) selectorScrollTop = prevTree.scrollTop;
      selectorBox.innerHTML = '';
      selectorBox.appendChild(el('h3', { text: step === 'start' ? '1️⃣ 选择起点' : '2️⃣ 选择终点', style: { fontSize: '15px', margin: '0 0 10px 0', color: step === 'start' ? 'var(--primary)' : 'var(--danger)' } }));

      if (step === 'end' && tempStart) {
        selectorBox.appendChild(el('div', { style: { padding: '4px 8px', background: 'rgba(142, 202, 230, 0.15)', border: '1px dashed var(--primary)', borderRadius: '4px', marginBottom: '8px', fontSize: '11px' } }, [
          el('span', { text: '🎈 起点：', style: { color: 'var(--primary-dark)', fontWeight: 'bold' } }),
          el('span', { text: tempStart.name, style: { color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
        ]));
      }

      const searchInput = el('input', { type: 'text', placeholder: '搜索...', style: { width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ccc', fontSize: '13px', outline: 'none', marginBottom: '10px', boxSizing: 'border-box' } });
      selectorBox.appendChild(searchInput);

      // 只列文件后条数通常不多：列表按内容自适应高度（flex 不伸、minHeight 归零），
      // 一个文件时框就只有一行高，不再留 56px 空框；文件多时才在 46vh 内滚动。
      const treeContainer = el('div', { class: 'kg-sel-tree', style: { flex: '0 1 auto', overflowY: 'auto', border: '1px solid rgba(0,0,0,0.1)', borderRadius: '6px', padding: '5px', background: 'var(--bg)', minHeight: '0', maxHeight: '46vh' } });
      selectorBox.appendChild(treeContainer);

      const footer = el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' } });
      if (step === 'end' && tempStart) footer.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '重选起点', onClick: () => { step = 'start'; tempStart = null; tempEnd = null; renderSelector(); } }));
      footer.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => selectorMask.remove() }));

      if (step === 'end') {
        footer.appendChild(el('button', {
          class: 'btn btn-sm btn-primary', text: '下一步：选择范围', onClick: () => {
            if (!tempEnd) return toastError('请选择终点');

            // 1. 提取起止点之间的所有卡片
            // 只在"同一个文件夹内"取相邻卡片，避免全局 order 相邻时
            // 把别的文件夹/之前清掉的卡片混进范围里。跨文件夹时只取起终点两张。
            const folderIdOf = (p) => p && (p.taskId || p.chapterId) || null;
            const startFolder = folderIdOf(availablePoints.find(p => p.id === tempStart.id));
            const endFolder = folderIdOf(availablePoints.find(p => p.id === tempEnd.id));
            let rangePoints;
            if (startFolder && endFolder && startFolder === endFolder) {
              // 同一文件夹：只在该文件夹的卡片里按 order 取相邻段
              const sameFolder = availablePoints.filter(p => folderIdOf(p) === startFolder);
              const sIdx = sameFolder.findIndex(p => p.id === tempStart.id);
              const eIdx = sameFolder.findIndex(p => p.id === tempEnd.id);
              const minIdx = Math.min(sIdx, eIdx), maxIdx = Math.max(sIdx, eIdx);
              rangePoints = sameFolder.slice(minIdx, maxIdx + 1);
            } else {
              // 跨文件夹（或含文件夹作为起终点）：只取起终点本身，不混入中间卡片
              const sp = availablePoints.find(p => p.id === tempStart.id);
              const ep = availablePoints.find(p => p.id === tempEnd.id);
              rangePoints = [];
              if (sp && sp.type !== 'folder') rangePoints.push(sp);
              if (ep && ep.type !== 'folder' && ep.id !== tempStart.id) rangePoints.push(ep);
            }

            // 2. 创建范围选择弹窗
            const rangeMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999999999 } });
            const rangeBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column' } });

            // 记录选中的卡片 ID（默认全选）
            const selectedRangeIds = new Set(rangePoints.map(p => p.id));

            rangeBox.appendChild(el('h3', { text: '📋 确认大纲包含范围', style: { fontSize: '15px', margin: '0 0 8px 0', fontWeight: 'bold' } }));
            rangeBox.appendChild(el('div', { text: '请勾选要包含在此大纲中的卡片：', style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' } }));

            // 全选/非全选按钮
            rangeBox.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
              el('button', {
                class: 'btn btn-sm btn-ghost', text: '全选', style: { flex: '1', height: '24px', fontSize: '12px' }, onClick: () => {
                  rangePoints.forEach(p => selectedRangeIds.add(p.id));
                  renderRangeList();
                }
              }),
              el('button', {
                class: 'btn btn-sm btn-ghost', text: '非全选', style: { flex: '1', height: '24px', fontSize: '12px' }, onClick: () => {
                  selectedRangeIds.clear();
                  renderRangeList();
                }
              })
            ]));

            const listWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '250px', overflowY: 'auto', border: '1px solid #eee', padding: '6px', borderRadius: '6px', background: 'var(--bg)' } });

            const renderRangeList = () => {
              listWrap.innerHTML = '';
              rangePoints.forEach(p => {
                const isChecked = selectedRangeIds.has(p.id);
                const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();

                // 起点和终点强制选中，不允许取消
                const isEdge = p.id === tempStart.id || p.id === tempEnd.id;

                listWrap.appendChild(el('label', {
                  style: {
                    display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', cursor: isEdge ? 'not-allowed' : 'pointer',
                    background: isEdge ? 'rgba(142, 202, 230, 0.1)' : 'transparent',
                    borderRadius: '4px', fontSize: '13px', opacity: isEdge ? 0.8 : 1
                  }
                }, [
                  el('input', {
                    type: 'checkbox',
                    checked: isChecked,
                    disabled: isEdge,
                    style: { width: '14px', height: '14px', margin: 0 },
                    onChange: (e) => {
                      if (isEdge) return;
                      if (e.target.checked) selectedRangeIds.add(p.id);
                      else selectedRangeIds.delete(p.id);
                    }
                  }),
                  el('span', { text: isEdge ? `[${p.id === tempStart.id ? '起点' : '终点'}] ` : '', style: { color: 'var(--primary)', fontWeight: 'bold' } }),
                  el('span', { text: pText.substring(0, 25) + (pText.length > 25 ? '...' : ''), style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
                ]));
              });
            };

            renderRangeList();
            rangeBox.appendChild(listWrap);

            // 底部按钮
            rangeBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' } }, [
              el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => rangeMask.remove() }),
              el('button', {
                class: 'btn btn-sm btn-primary', text: '确认并保存', onClick: () => {
                  if (!node.links) node.links = [];

                  // 不仅存起点终点，把中间涉及的所有卡片 ID 全部算出来
                  let allLinkedIds = [];
                  // 如果 tempStart 和 tempEnd 之间存在卡片序列，全量抓取
                  if (tempStart && tempStart.type === 'point' && tempEnd && tempEnd.type === 'point') {
                    // 区间只在「本次可选范围」里按 order 取（可用列表已限定本文件夹/上级大纲范围），
                    // 不再拿全库顺序切，避免把别的文件夹的卡片塞进 cardIds。
                    const allPts = availablePoints.length ? availablePoints : (store.getPoints() || []);
                    const startIdx = allPts.findIndex(x => x.id === tempStart.id);
                    const endIdx = allPts.findIndex(x => x.id === tempEnd.id);
                    if (startIdx !== -1 && endIdx !== -1) {
                      const min = Math.min(startIdx, endIdx), max = Math.max(startIdx, endIdx);
                      allLinkedIds = allPts.slice(min, max + 1).map(p => p.id);
                    }
                  } else {
                    // 如果起点终点相同，或有一边是文件夹，直接按单点处理
                    if (tempStart && tempStart.type === 'point') allLinkedIds.push(tempStart.id);
                    if (tempEnd && tempEnd.type === 'point' && tempEnd.id !== tempStart?.id) allLinkedIds.push(tempEnd.id);
                  }

                  node.links.push({
                    startId: tempStart.id,
                    startName: tempStart.name,
                    startType: tempStart.type,
                    endId: tempEnd.id,
                    endName: tempEnd.name,
                    endType: tempEnd.type,
                    cardIds: allLinkedIds // 把整个区间的卡片 ID 数组全存进去
                  });

                  // 1. 强行落盘
                  writeOutlines();

                  rangeMask.remove();
                  selectorMask.remove();
                  if (onComplete) onComplete();

                  // 连接/范围变更后，必须清空渲染缓存并重画主区域，
                  // 否则侧边栏与卡片区仍用旧缓存，看起来"没更新"。
                  window.__renderedCardIds = null;
                  if (window.__kgGroupedCardIds) window.__kgGroupedCardIds.clear();

                  // 通知侧边栏和底层页面实时刷新
                  if (typeof window.renderSidebar === 'function') window.renderSidebar();
                  window.dispatchEvent(new Event('kg-outline-changed'));

                  setTimeout(() => {
                    if (typeof window.__currentFolderRefresh === 'function') {
                      window.__currentFolderRefresh();
                    } else if (typeof window.renderFolderGlobal === 'function') {
                      window.renderFolderGlobal();
                    } else if (window.location.hash.includes('/folder/')) {
                      window.dispatchEvent(new HashChangeEvent('hashchange'));
                    }
                  }, 100);

                  toastSuccess('范围已保存');
                }
              })
            ]));

            rangeMask.appendChild(rangeBox);
            document.body.appendChild(rangeMask);
          }
        }));
      }
      selectorBox.appendChild(footer);


      // 可展开的文件夹树 + 卡片：点文件夹箭头展开/收起，点卡片/文件夹选为起讫点。
      // 展开状态记忆在全局 Set，选中起/终点后重渲染不丢失。
      if (!window.__kgSelectorExpanded) window.__kgSelectorExpanded = new Set();
      const expandedSet = window.__kgSelectorExpanded;

      // 父级大纲：默认展开本文件夹下的所有子文件夹，一眼能看到全部卡片（仍可点箭头收起）
      if (scopeFolderId && !parentOutline) {
        availableTasks.forEach(t => { if (t.id !== scopeFolderId) expandedSet.add(t.id); });
      }

      const makeSelectHandler = (selected) => {
        if (step === 'start') { tempStart = selected; step = 'end'; renderSelector(); }
        else { tempEnd = selected; renderSelector(); }
      };

      const renderAll = (keyword = '') => {
        treeContainer.innerHTML = '';
        const kw = (keyword || '').toLowerCase();
        let visibleCount = 0;

        const isSel = (item, type) =>
          (tempStart && tempStart.type === type && tempStart.id === item.id) ||
          (tempEnd && tempEnd.type === type && tempEnd.id === item.id);

        // 渲染一个容器里的内容：parentId 匹配的子文件夹 + 归属该文件夹的卡片
        const renderInto = (container, parentId, depth) => {
          // 子级大纲：只出现上级大纲所连接范围里的文件/文件夹（availablePoints 已按父范围过滤），
          // 扁平列成一张列表，行尾灰字标出卡片属于哪个子文件夹。
          // 父级大纲（无 parentId）走下面的树：列出本文件夹全部子文件夹 + 全部卡片。
          if (scopeFolderId && parentId === scopeFolderId && parentOutline) {
            availablePoints.forEach(p => {
              const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();
              if (kw && !pText.toLowerCase().includes(kw)) return;
              const homeFolder = allTasks.find(t => t.id === (p.taskId || p.chapterId));
              const homeName = homeFolder && homeFolder.id !== scopeFolderId ? (homeFolder.name || '') : '';
              visibleCount++;
              const sel = isSel(p, 'point');
              container.appendChild(el('div', {
                style: {
                  display: 'flex', alignItems: 'center', padding: '4px 8px', borderRadius: '5px', fontSize: '13px', cursor: 'pointer',
                  background: sel ? 'rgba(226,90,120,0.18)' : 'transparent',
                  borderLeft: sel ? '3px solid var(--danger)' : '3px solid transparent'
                },
                onClick: () => makeSelectHandler({ id: p.id, name: pText.substring(0, 20), type: 'point' })
              }, [
                el('span', { text: '📄', style: { marginRight: '6px', flexShrink: '0' } }),
                el('span', { text: pText.substring(0, 40) || '未命名卡片', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
                homeName && el('span', {
                  text: homeName, title: homeName,
                  style: { flexShrink: '0', marginLeft: '8px', fontSize: '10.5px', color: 'var(--text-3)', maxWidth: '38%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
                })
              ]));
            });

            // 上级大纲把「文件夹本身」当起终点时，文件夹也要能选
            parentFolderIds.forEach(fid => {
              const f = allTasks.find(t => t.id === fid);
              if (!f) return;
              if (kw && !(f.name || '').toLowerCase().includes(kw)) return;
              visibleCount++;
              const sel = isSel(f, 'folder');
              container.appendChild(el('div', {
                style: {
                  display: 'flex', alignItems: 'center', padding: '4px 8px', borderRadius: '5px', fontSize: '13px', cursor: 'pointer',
                  background: sel ? 'rgba(142,202,230,0.22)' : 'transparent',
                  borderLeft: sel ? '3px solid var(--primary)' : '3px solid transparent'
                },
                onClick: () => makeSelectHandler({ id: f.id, name: f.name, type: 'folder' })
              }, [
                el('span', { text: '📁', style: { marginRight: '6px', flexShrink: '0' } }),
                el('span', { text: f.name || '未命名文件夹', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
              ]));
            });
            return;
          }

          const folders = availableTasks.filter(t => (t.parentId || null) === parentId);
          folders.forEach(f => {
            const childCards = availablePoints.filter(p => (p.taskId === f.id || p.chapterId === f.id));
            const hasSub = availableTasks.some(t => t.parentId === f.id) || childCards.length > 0;
            const selfMatch = !kw || (f.name || '').toLowerCase().includes(kw);
            const childrenMatch = !kw || childCards.some(p => (p.content || '').toLowerCase().includes(kw));
            if (!selfMatch && !childrenMatch) return;
            visibleCount++;

            const expanded = !!kw || expandedSet.has(f.id);
            const sel = isSel(f, 'folder');
            const row = el('div', {
              style: {
                display: 'flex', alignItems: 'center', padding: '5px 4px', borderRadius: '4px', fontSize: '13px', cursor: 'pointer',
                background: sel ? 'rgba(142,202,230,0.22)' : 'transparent', borderLeft: sel ? '3px solid var(--primary)' : '3px solid transparent'
              }
            });
            const arrow = el('span', {
              text: hasSub ? (expanded ? '▾' : '▸') : '·',
              style: { display: 'inline-block', width: '14px', flexShrink: '0', fontSize: '11px', color: 'var(--text-3)', textAlign: 'center' }
            });
            row.appendChild(arrow);
            row.appendChild(el('span', { text: '📁', style: { marginRight: '6px' } }));
            row.appendChild(el('span', { text: f.name || '未命名文件夹', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }));
            row.onclick = () => makeSelectHandler({ id: f.id, name: f.name, type: 'folder' });
            arrow.onclick = (ev) => {
              ev.stopPropagation();
              if (!hasSub) return;
              if (expandedSet.has(f.id)) expandedSet.delete(f.id); else expandedSet.add(f.id);
              renderAll(keyword);
            };
            container.appendChild(row);

            if (expanded && hasSub) {
              const childWrap = el('div', { style: { marginLeft: '14px' } });
              container.appendChild(childWrap);
              renderInto(childWrap, f.id, depth + 1);
            }
          });

          // 子大纲连接时父大纲范围限制会把 availableTasks 清空，
          // 此时若仍按 taskId===parentId 过滤，卡片都有归属就一张都显示不出来。
          // 这种场景直接平铺全部可用卡片（已按父大纲范围过滤过），保证看得到、选得到。
          const flatAll = availableTasks.length === 0 &&
            (parentId === null || (scopeFolderId && parentId === scopeFolderId));
          const cards = flatAll
            ? availablePoints.slice()
            : availablePoints.filter(p => {
              const tid = p.taskId || p.chapterId;
              return (tid || null) === parentId;
            });
          cards.forEach(p => {
            const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();
            if (kw && !pText.toLowerCase().includes(kw)) return;
            visibleCount++;
            const sel = isSel(p, 'point');
            container.appendChild(el('div', {
              style: {
                display: 'flex', alignItems: 'center', padding: '5px 4px', borderRadius: '4px', fontSize: '13px', cursor: 'pointer',
                background: sel ? 'rgba(226,90,120,0.18)' : 'transparent', borderLeft: sel ? '3px solid var(--danger)' : '3px solid transparent'
              },
              onClick: () => makeSelectHandler({ id: p.id, name: pText.substring(0, 20), type: 'point' })
            }, [
              el('span', { text: '📄', style: { marginRight: '6px' } }),
              el('span', { text: pText.substring(0, 30) || '未命名卡片', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
            ]));
          });
        };

        // 本文件夹内：直接从当前文件夹开始渲染（不显示它自己那一行）；
        // 首页打开管理器时仍从根开始，游离卡片归到根层
        renderInto(treeContainer, scopeFolderId || null, 0);

        if (visibleCount === 0) {
          treeContainer.appendChild(el('div', {
            text: scopeFolderId ? '本文件夹里没有可连接的文件了（已连接的不会重复出现）' : '没有匹配的文件夹或卡片',
            style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '12px', padding: '20px' }
          }));
        }
      };

      searchInput.oninput = (e) => {
        selectorKeyword = e.target.value;
        // 搜索是重新过滤列表，滚动位置回到顶部更符合直觉
        selectorScrollTop = 0;
        renderAll(selectorKeyword.trim().toLowerCase());
      };
      // 恢复上次搜索词与滚动位置（重绘后仍停在刚点过的终点处）
      searchInput.value = selectorKeyword;
      renderAll(selectorKeyword.trim().toLowerCase());
      treeContainer.scrollTop = selectorScrollTop;
    };

    renderSelector();
    selectorMask.appendChild(selectorBox);
    selectorMask.onclick = (e) => { if (e.target === selectorMask) selectorMask.remove(); };
    document.body.appendChild(selectorMask);
  };

  // ================= 批量管理面板 =================
  const openMgrPanel = () => {
    // 保持原样不变
    const mgrMask = el('div', { class: 'confirm-mask', style: { zIndex: 99999999 } });
    const mgrBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px', width: '90%', padding: '16px', display: 'flex', flexDirection: 'column', maxHeight: '85vh' } });
    let targetId = null;
    let relation = 'child';

    const renderMgrPanel = () => {
      mgrBox.innerHTML = '';
      mgrBox.appendChild(el('h3', { text: '⚙️ 大纲批量移动/复制', style: { fontSize: '15px', marginBottom: '12px', fontWeight: 'bold' } }));

      const headerRow = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' } }, [
        el('div', { style: { fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)' } }, ['未归属大纲的游离卡片（勾选后可移入/复制到目标大纲）']),
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '全选', style: { padding: '0 6px', height: '20px', fontSize: '11px', background: 'var(--bg)' }, onClick: () => {
              batchSelectedIds.clear();
              freeCards.forEach(p => batchSelectedIds.add(p.id));
              renderMgrPanel();
            }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '全不选', style: { padding: '0 6px', height: '20px', fontSize: '11px', background: 'var(--bg)' }, onClick: () => {
              batchSelectedIds.clear();
              renderMgrPanel();
            }
          })
        ])
      ]);
      mgrBox.appendChild(headerRow);

      const treeContainer = el('div', { style: { height: '160px', overflowY: 'auto', border: '1px solid #ccc', borderRadius: '6px', padding: '4px', marginBottom: '8px', background: 'var(--bg)' } });

      const occupiedIds = new Set();
      outlineData.forEach(n => {
        (n.links || []).forEach(link => {
          if (link.startType === 'point' && link.startId && link.endType === 'point' && link.endId) {
            const allPts = store.getPoints();
            const si = allPts.findIndex(p => p.id === link.startId);
            const ei = allPts.findIndex(p => p.id === link.endId);
            if (si !== -1 && ei !== -1) {
              allPts.slice(Math.min(si, ei), Math.max(si, ei) + 1).forEach(p => occupiedIds.add(p.id));
            }
          } else {
            if (link.startType === 'point' && link.startId) occupiedIds.add(link.startId);
            if (link.endType === 'point' && link.endId) occupiedIds.add(link.endId);
          }
        });
      });

      const currentFolderId = window.location.hash.split('#/folder/')[1]?.split('?')[0] || null;
      const folderPoints = store.getPoints(currentFolderId) || [];
      const freeCards = folderPoints.filter(p => !occupiedIds.has(p.id) && !p.deletedAt);

      if (freeCards.length === 0) {
        treeContainer.appendChild(el('div', { text: '当前没有游离卡片', style: { textAlign: 'center', color: 'var(--text-3)', fontSize: '12px', padding: '20px' } }));
      } else {
        freeCards.forEach(p => {
          const isChecked = batchSelectedIds.has(p.id);
          const pText = (p.content || '').replace(/<[^>]+>/g, '').trim();

          treeContainer.appendChild(el('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '4px',
              padding: '2px 4px',
              borderRadius: '4px', cursor: 'pointer',
              background: isChecked ? 'rgba(142, 202, 230, 0.1)' : 'transparent',
            },
            onClick: (ev) => {
              ev.stopPropagation();
              if (isChecked) batchSelectedIds.delete(p.id); else batchSelectedIds.add(p.id);
              renderMgrPanel();
            }
          }, [
            el('input', { type: 'checkbox', checked: isChecked, style: { pointerEvents: 'none', margin: 0, width: '14px', height: '14px' } }),
            el('span', { text: '📄 ' + (pText.substring(0, 30) || '未命名卡片'), style: { fontSize: '13px', color: isChecked ? 'var(--primary-dark)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } })
          ]));
        });
      }

      mgrBox.appendChild(treeContainer);

      const headerRow2 = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' } }, [
        el('div', { style: { fontSize: '12px', fontWeight: 'bold', color: 'var(--text-2)' } }, ['移动/复制到（目标位置）：']),
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('button', {
            class: 'btn btn-sm btn-primary', text: '移动',
            style: { height: '26px', minHeight: '26px', fontSize: '12px', padding: '0 12px' },
            onClick: () => processBatch(false)
          }),
          el('button', {
            class: 'btn btn-sm btn-primary', text: '复制',
            style: { height: '26px', minHeight: '26px', fontSize: '12px', padding: '0 12px', background: 'var(--text-2)' },
            onClick: () => processBatch(true)
          })
        ])
      ]);
      mgrBox.appendChild(headerRow2);

      const targetText = targetId ? outlineData.find(n => n.id === targetId)?.text : '🌐 设为顶级大纲';

      const targetDisplay = el('div', {
        style: {
          padding: '8px 10px',
          border: '1px solid #ccc',
          borderRadius: '6px',
          background: 'var(--bg)',
          cursor: 'pointer',
          fontSize: '13px',
          color: targetId ? 'var(--text)' : 'var(--danger)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '12px'
        }
      }, [
        el('span', { text: targetText }),
        el('span', { text: '▾', style: { fontSize: '10px' } })
      ]);

      targetDisplay.onclick = (e) => {
        e.stopPropagation();
        const oldPopup = document.getElementById('target-popup');
        if (oldPopup) { oldPopup.remove(); return; }

        const popup = el('div', {
          id: 'target-popup',
          style: {
            position: 'relative', background: 'var(--card)', padding: '4px',
            borderRadius: '6px', boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.05)', border: '1px solid #ccc',
            height: '150px', overflowY: 'auto', width: '100%', boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column', gap: '0px', marginTop: '4px', marginBottom: '12px'
          }
        });

        const renderPopupTree = (parentId, depth = 0) => {
          outlineData.filter(n => n.parentId === parentId).forEach(n => {
            const isSel = targetId === n.id;
            const indentPx = depth * 10;
            popup.appendChild(el('div', {
              style: {
                marginLeft: indentPx + 'px', paddingLeft: '4px', paddingTop: '5px', paddingBottom: '5px',
                cursor: 'pointer', background: isSel ? 'rgba(142, 202, 230, 0.2)' : 'transparent',
                borderRadius: '0 4px 4px 0', color: isSel ? 'var(--primary-dark)' : 'var(--text)',
                fontSize: '13px', fontWeight: isSel ? 'bold' : 'normal',
                borderLeft: depth > 0 ? '2px solid rgba(142, 202, 230, 0.6)' : 'none',
                width: `calc(100% - ${indentPx}px)`, boxSizing: 'border-box', display: 'block'
              },
              onClick: (ev) => {
                ev.stopPropagation(); targetId = n.id; popup.remove(); renderMgrPanel();
              }
            }, n.text));
            renderPopupTree(n.id, depth + 1);
          });
        };
        renderPopupTree(null, 0);

        targetDisplay.insertAdjacentElement('afterend', popup);

        setTimeout(() => {
          document.addEventListener('pointerdown', function closePopup(ev) {
            if (!popup.contains(ev.target) && ev.target !== targetDisplay) { popup.remove(); document.removeEventListener('pointerdown', closePopup); }
          });
        }, 10);
      };
      mgrBox.appendChild(targetDisplay);

      mgrBox.appendChild(el('button', {
        class: 'btn btn-sm btn-primary',
        text: '关闭面板',
        style: { width: '100%', height: '32px', marginTop: '16px' },
        onClick: () => mgrMask.remove()
      }));
    };

    const processBatch = (isCopy) => {
      if (batchSelectedIds.size === 0) {
        return toastError('请先在列表勾选要操作的游离卡片');
      }
      if (targetId === null) {
        return toastError('请先点击【移动/复制到】选择一个目标大纲！');
      }

      const targetNode = outlineData.find(n => n.id === targetId);
      if (!targetNode) return toastError('目标大纲不存在');
      if (!targetNode.links) targetNode.links = [];

      const cardNameOf = (cid) => {
        try {
          const p = (typeof store.getPoint === 'function')
            ? store.getPoint(cid)
            : (store.getPoints() || []).find(x => x && x.id === cid);
          return ((p && p.content) || '').substring(0, 10);
        } catch (e) { return ''; }
      };
      let successCount = 0;

      batchSelectedIds.forEach(cid => {
        const exist = targetNode.links.some(l => l.startId === cid || l.endId === cid);
        if (!exist) {
          targetNode.links.push({
            startId: cid,
            startName: cardNameOf(cid),
            startType: 'point',
            endId: cid,
            endName: cardNameOf(cid),
            endType: 'point'
          });
          successCount++;
        }
      });

      batchSelectedIds.clear();
      saveOutline();
      renderManager();
      mgrMask.remove();
      toastSuccess(`成功将 ${successCount} 张卡片${isCopy ? '复制' : '移入'}到大纲「${targetNode.text}」中`);

      window.__renderedCardIds = null;
      if (typeof window.renderFolderGlobal === 'function') {
        try { window.renderFolderGlobal(); } catch (e) { }
      } else if (window.location.hash.includes('/folder/')) {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
    };

    renderMgrPanel();
    mgrMask.appendChild(mgrBox);
    mgrMask.onclick = (e) => { if (e.target === mgrMask) mgrMask.remove(); };
    document.body.appendChild(mgrMask);
  };

  // ================= 主界面渲染 =================
  const renderManager = () => {
    mBox.innerHTML = '';

    mBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } }, [
      el('h3', { text: '📑 大纲管理', style: { fontSize: '15px', margin: 0, fontWeight: 'bold' } }),
      el('div', { style: { display: 'flex', gap: '4px' } }, [
        el('button', { class: 'btn btn-sm btn-ghost', text: '+ 上级', onClick: () => createNode(null) }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '+ 同级',
          onClick: () => {
            if (!selectedOutlineId) return createNode(null);
            const selected = outlineData.find(n => n.id === selectedOutlineId);
            createNode(selected ? selected.parentId : null);
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '+ 子级',
          onClick: () => {
            if (!selectedOutlineId) return toastError('请先选中一个节点');
            createNode(selectedOutlineId);
          }
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost',
          text: outlineData.some(n => n.showOnList) ? '👁️' : '👁️‍🗨️',
          style: { padding: '0 4px', height: '20px', fontSize: '12px', color: 'var(--text-2)' },
          onClick: () => {
            const isAnyOpen = outlineData.some(n => n.showOnList);
            outlineData.forEach(n => { n.showOnList = !isAnyOpen; });
            writeOutlines();
            renderManager();
            window.__renderedCardIds = null;
            for (let i = 0; i < localStorage.length; i++) {
              const key = localStorage.key(i);
              if (key && key.startsWith('kg_outline_collapsed_')) localStorage.removeItem(key);
            }
            const view = document.getElementById('view');
            if (view) view.innerHTML = '<div style="text-align:center; padding:20px; color:#999;">正在更新大纲显隐...</div>';
            setTimeout(() => {
              if (window.location.hash.includes('/folder/')) window.dispatchEvent(new HashChangeEvent('hashchange'));
              else if (typeof window.renderFolderGlobal === 'function') window.renderFolderGlobal();
              else window.location.reload();
            }, 100);
            toastSuccess(isAnyOpen ? '已隐藏大纲' : '已显示大纲');
          }
        }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '⚙️ 管理', style: { padding: '0 6px', height: '20px', fontSize: '11px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.15)' }, onClick: () => openMgrPanel() })
      ])
    ]));

    const listContainer = el('div', {
      style: {
        // 矮屏（手机可见区 ~650px）不要硬顶 400px，否则底部「全选/确认并保存」被顶出屏幕
        maxHeight: 'min(400px, calc(100dvh - 200px))',
        overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px', marginBottom: '8px', padding: '0'
      }
    });

    const renderTree = (parentId, depth = 0) => {
      outlineData.filter(n => n.parentId === parentId).forEach((node) => {
        const indent = depth * 10;
        const isSelected = selectedOutlineId === node.id;
        const isBatchSel = batchSelectedIds.has(node.id);
        const hasLinks = node.links && node.links.length > 0;
        const hasChildren = outlineData.some(n => n.parentId === node.id);
        const isCollapsed = node.collapsed;

        const nodeWrapper = el('div', {
          style: {
            marginLeft: indent + 'px',
            border: isSelected ? '1px solid var(--primary)' : (isBatchSel ? '1px solid var(--primary)' : (hasLinks && !isCollapsed ? '1px solid rgba(142, 202, 230, 0.3)' : '1px solid rgba(0,0,0,0.06)')),
            borderRadius: '4px',
            background: isSelected ? 'rgba(142, 202, 230, 0.1)' : (isBatchSel ? 'rgba(142, 202, 230, 0.05)' : (hasLinks && !isCollapsed ? 'rgba(142, 202, 230, 0.03)' : 'var(--bg)')),
            overflow: 'hidden',
            transition: 'all 0.2s',
            marginBottom: '2px',
            padding: '0'
          }
        });

        const headerRow = el('div', {
          style: { display: 'flex', alignItems: 'center', gap: '4px', padding: '2px 6px', minHeight: '24px' }
        }, [
          el('input', {
            type: 'checkbox',
            checked: isBatchSel,
            style: { margin: 0, width: '14px', height: '14px', flexShrink: 0 },
            onChange: (e) => {
              e.stopPropagation();
              // 调用已有的联动函数，实现父选子选、父消子消
              toggleSelectWithChildren(node.id, e.target.checked);
              renderManager();
            }
          }),
          el('span', {
            style: { width: '14px', fontSize: '10px', color: 'var(--text-2)', cursor: 'pointer', textAlign: 'center', fontWeight: 'bold' },
            text: (hasLinks || hasChildren) ? (isCollapsed ? '▸' : '▾') : '·',
            onClick: (e) => { e.stopPropagation(); node.collapsed = !node.collapsed; saveOutline(); renderManager(); }
          }),

          // 点文字负责选中（高亮），不负责打钩
          el('span', {
            text: node.text,
            style: { flex: '1', fontSize: '13px', fontWeight: '500', color: hasLinks ? 'var(--primary-dark)' : 'var(--text)', cursor: 'pointer' },
            onClick: (e) => { e.stopPropagation(); selectedOutlineId = node.id; renderManager(); }
          }),

          // 右侧按钮组
          el('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' }, onClick: (e) => e.stopPropagation() }, [

            // 1. 常驻显示：🔗 链接按钮
            el('button', {
              class: 'btn btn-sm btn-ghost',
              text: hasLinks ? `🔗${node.links.length}` : '🔗',
              style: { padding: '0 4px', height: '20px', minHeight: 'auto', fontSize: '11px', color: hasLinks ? 'var(--primary)' : 'var(--text-3)' },
              onClick: () => {
                const linkMask = el('div', { class: 'confirm-mask', style: { zIndex: 99999999 } });
                const linkBox = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px', width: '90%', padding: '12px 16px', display: 'flex', flexDirection: 'column' } });
                linkBox.appendChild(el('h3', { text: '🔗 管理起讫点', style: { fontSize: '14px', margin: '0 0 10px 0', fontWeight: 'bold' } }));
                const linksWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '10px', maxHeight: '200px', overflowY: 'auto' } });
                if (!node.links) node.links = [];
                if (node.links.length === 0) {
                  linksWrap.appendChild(el('div', { text: '暂无关联', style: { fontSize: '12px', color: 'var(--text-3)', textAlign: 'center', padding: '8px 0' } }));
                } else {
                  node.links.forEach((link, idx) => {
                    linksWrap.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 8px', background: 'var(--bg)', borderRadius: '4px', fontSize: '12px' } }, [
                      el('span', { text: `起: ${link.startName}` }),
                      el('span', { text: '➡️' }),
                      el('span', { text: link.endName ? `讫: ${link.endName}` : '未选择' }),
                      el('button', { class: 'btn btn-sm btn-ghost', text: '✖', style: { marginLeft: 'auto', padding: '0 4px', height: '20px', minHeight: 'auto', color: 'var(--danger)' }, onClick: () => { node.links.splice(idx, 1); saveOutline(); renderManager(); linkMask.remove(); } })
                    ]));
                  });
                }
                linkBox.appendChild(linksWrap);
                linkBox.appendChild(el('button', { class: 'btn btn-sm btn-primary', text: '+ 添加起讫点', style: { height: '30px', minHeight: '30px', fontSize: '13px', marginBottom: '12px' }, onClick: () => { openStartEndSelector(node, () => { linkMask.remove(); renderManager(); }); } }));
                linkBox.appendChild(el('div', { style: { display: 'flex', justifyContent: 'flex-end' } }, [el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', style: { height: '26px', minHeight: '26px', fontSize: '12px', padding: '0 12px' }, onClick: () => linkMask.remove() })]));
                linkMask.appendChild(linkBox); linkMask.onclick = (e) => { if (e.target === linkMask) linkMask.remove(); }; document.body.appendChild(linkMask);
              }
            }),

            // 2. 触发展开的箭头（调小并变灰）
            el('button', {
              class: 'btn btn-sm btn-ghost',
              text: node._showMore ? '▶' : '◀',
              style: { padding: '0 2px', height: '18px', minHeight: '18px', fontSize: '8px', color: 'var(--text-3)' },
              onClick: (e) => {
                e.stopPropagation();
                node._showMore = !node._showMore;
                renderManager();
              }
            })
          ])
        ]);

        nodeWrapper.appendChild(headerRow);

        // 绝对定位，向左展开
        if (node._showMore) {
          nodeWrapper.style.position = 'relative';

          const moreActions = el('div', {
            style: {
              position: 'absolute',
              right: '50px',
              top: '2px',
              display: 'flex', gap: '4px',
              background: 'var(--bg)', padding: '0 4px',
              borderRadius: '4px', border: '1px solid rgba(0,0,0,0.08)',
              boxShadow: '-4px 0 12px rgba(0,0,0,0.05)',
              zIndex: 10
            }
          }, [
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '⬆️',
              style: { fontSize: '11px', height: '22px', padding: '0 6px', minHeight: '22px' },
              onClick: (e) => {
                e.stopPropagation();
                const siblings = outlineData.filter(n => n.parentId === node.parentId);
                const idx = siblings.findIndex(n => n.id === node.id);
                if (idx > 0) {
                  const prevSibling = siblings[idx - 1];
                  const prevIdxGlobal = outlineData.findIndex(n => n.id === prevSibling.id);
                  const currentIdxGlobal = outlineData.findIndex(n => n.id === node.id);
                  outlineData[prevIdxGlobal] = node;
                  outlineData[currentIdxGlobal] = prevSibling;
                  saveOutline(); renderManager();
                }
              }
            }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '⬇️',
              style: { fontSize: '11px', height: '22px', padding: '0 6px', minHeight: '22px' },
              onClick: (e) => {
                e.stopPropagation();
                const siblings = outlineData.filter(n => n.parentId === node.parentId);
                const idx = siblings.findIndex(n => n.id === node.id);
                if (idx > -1 && idx < siblings.length - 1) {
                  const nextSibling = siblings[idx + 1];
                  const nextIdxGlobal = outlineData.findIndex(n => n.id === nextSibling.id);
                  const currentIdxGlobal = outlineData.findIndex(n => n.id === node.id);
                  outlineData[nextIdxGlobal] = node;
                  outlineData[currentIdxGlobal] = nextSibling;
                  saveOutline(); renderManager();
                }
              }
            }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '✏️',
              style: { fontSize: '11px', height: '22px', padding: '0 6px', minHeight: '22px' },
              onClick: (e) => { e.stopPropagation(); openEditDialog(node); }
            }),
            el('button', {
              class: 'btn btn-sm btn-ghost', text: '🗑️',
              style: { fontSize: '11px', height: '22px', padding: '0 6px', minHeight: '22px', color: 'var(--danger)' },
              onClick: (e) => {
                e.stopPropagation();
                const descendants = getAllDescendants(node.id);
                const msg = descendants.length > 0
                  ? `确定删除【${node.text}】及其下属的 ${descendants.length} 个子级吗？它们包含的卡片将自动变为游离卡片。`
                  : `确定删除【${node.text}】吗？它包含的卡片将自动变为游离卡片。`;

                if (window.confirm(msg)) {
                  const idsToRemove = new Set([node.id, ...descendants]);

                  // 1. 只删除大纲数据，保留卡片
                  outlineData = outlineData.filter(n => !idsToRemove.has(n.id));

                  if (selectedOutlineId === node.id) selectedOutlineId = null;
                  batchSelectedIds.clear();

                  saveOutline();
                  renderManager();

                  // 2. 强行通知侧边栏刷新
                  if (typeof window.renderSidebar === 'function') window.renderSidebar();
                  window.dispatchEvent(new Event('kg-outline-changed'));

                  toastSuccess('已删除');

                  // 清空主界面渲染时的全局缓存
                  window.__renderedCardIds = null;
                  if (window.__kgGroupedCardIds) {
                    window.__kgGroupedCardIds.clear();
                  }

                  if (typeof window.renderFolderGlobal === 'function') {
                    window.renderFolderGlobal();
                  } else if (window.location.hash.includes('/folder/')) {
                    window.dispatchEvent(new HashChangeEvent('hashchange'));
                  }
                }
              }
            })
          ]);
          nodeWrapper.appendChild(moreActions);
        }
        listContainer.appendChild(nodeWrapper);
        if (!isCollapsed) renderTree(node.id, depth + 1);
      });
    };

    renderTree(null, 0);
    if (listContainer.children.length === 0) {
      listContainer.appendChild(el('div', { text: '暂无大纲', style: { fontSize: '12px', color: 'var(--text-3)', textAlign: 'center', padding: '10px' } }));
    }
    mBox.appendChild(listContainer);

    // ================= 底部按钮区 =================
    mBox.appendChild(el('div', { style: { display: 'flex', gap: '6px', marginTop: '12px', alignItems: 'center' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '全选',
        style: { flex: '1', height: '32px', fontSize: '12px', padding: '0' },
        onClick: () => { outlineData.forEach(n => batchSelectedIds.add(n.id)); renderManager(); }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '非全选',
        style: { flex: '1', height: '32px', fontSize: '12px', padding: '0' },
        onClick: () => { batchSelectedIds.clear(); renderManager(); }
      }),
      el('button', {
        class: 'btn btn-sm btn-danger', text: `删除(${batchSelectedIds.size})`,
        style: { flex: '1', height: '32px', fontSize: '12px', padding: '0' },
        onClick: () => {
          if (batchSelectedIds.size === 0) return toastError('请先勾选要删除的大纲');
          const selectedOutlineIds = Array.from(batchSelectedIds).filter(id => outlineData.some(o => o.id === id));
          if (selectedOutlineIds.length === 0) return toastError('未选中任何大纲');

          if (window.confirm(`确定删除选中的 ${selectedOutlineIds.length} 个大纲及其下属所有子级吗？\n\n它们包含的卡片将自动变为游离卡片。`)) {
            // 1. 递归获取所有子孙节点
            const getAllDescendants = (id) => {
              let res = [];
              const children = outlineData.filter(n => n.parentId === id);
              children.forEach(c => { res.push(c.id); res = res.concat(getAllDescendants(c.id)); });
              return res;
            };

            let idsToRemove = new Set();
            selectedOutlineIds.forEach(id => {
              idsToRemove.add(id);
              getAllDescendants(id).forEach(cid => idsToRemove.add(cid));
            });

            // 2. 只删除大纲数据（保留卡片）
            outlineData = outlineData.filter(n => !idsToRemove.has(n.id));
            batchSelectedIds.clear();
            saveOutline();
            renderManager();

            // 3. 通知侧边栏刷新
            if (typeof window.renderSidebar === 'function') window.renderSidebar();
            window.dispatchEvent(new Event('kg-outline-changed'));

            toastSuccess('已删除');

            // 清空主界面渲染时的全局缓存 
            window.__renderedCardIds = null;
            if (window.__kgGroupedCardIds) {
              window.__kgGroupedCardIds.clear();
            }

            // 4. 刷新主界面
            if (typeof window.renderFolderGlobal === 'function') {
              window.renderFolderGlobal();
            } else if (window.location.hash.includes('/folder/')) {
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            }
          }
        }
      }),
      el('button', {
        class: 'btn btn-sm btn-ghost', text: '关闭',
        style: { flex: '1', height: '32px', fontSize: '12px', background: 'var(--bg)' },
        onClick: () => msk.remove()
      }),
      el('button', {
        class: 'btn btn-sm btn-primary', text: '确认并保存',
        onClick: () => {
          // 将树状结构强制深度优先压平
          const flattenTree = (parentId = null, result = []) => {
            const children = outlineData.filter(n => (n.parentId || null) === parentId);
            children.forEach(child => {
              result.push(child);
              flattenTree(child.id, result);
            });
            return result;
          };

          const allNodes = flattenTree(null);
          const orphanNodes = outlineData.filter(n => !allNodes.includes(n));
          outlineData = [...allNodes, ...orphanNodes];

          // 1. 强行落盘
          writeOutlines();

          // 2. 关闭弹窗
          msk.remove();
          if (typeof mgrMask !== 'undefined') mgrMask.remove();

          // 通知侧边栏和底层页面实时刷新
          if (typeof window.renderSidebar === 'function') window.renderSidebar();
          window.dispatchEvent(new Event('kg-outline-changed'));

          // 3. 页面刷新
          const view = document.getElementById('view');
          if (view) view.innerHTML = '<div style="text-align:center; padding:20px; color:#999;">正在更新大纲...</div>';

          setTimeout(() => {
            if (typeof window.__currentFolderRefresh === 'function') {
              window.__currentFolderRefresh();
            } else {
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            }
          }, 100);

          if (typeof toastSuccess === 'function') toastSuccess('大纲层级已整理并保存');
        }
      })
    ]));
  };

  // 初始化运行
  renderManager();
  msk.appendChild(mBox);
  msk.onclick = (e) => { if (e.target === msk) msk.remove(); };
  document.body.appendChild(msk);
};

// ================= 悬浮球终极守卫（独立挂载） =================
(function startFABGuard() {
  const guard = setInterval(() => {
    // 只在文件夹页面生效（悬浮球按钮常驻，不再受设置开关控制）
    if (!window.location.hash.includes('#/folder/')) return;

    const fabGroup = document.getElementById('global-fab-group');
    if (!fabGroup) return; // 如果连容器都没渲染出来，先等下一次循环

    // 检查容器里有没有那个蓝色加号
    const hasPlusBtn = Array.from(fabGroup.children).some(child =>
      child.title === '新建卡片' || (child.innerHTML && child.innerHTML.includes('M12 5v14'))
    );

    if (!hasPlusBtn) {
      // 提取文件夹 ID
      const hashMatch = window.location.hash.match(/[?&]taskId=([a-zA-Z0-9-]+)/) || window.location.hash.match(/^#\/folder\/([a-zA-Z0-9-]+)/);
      const activeFolderId = hashMatch && hashMatch[1] ? hashMatch[1] : window.currentFolderId;

      if (activeFolderId) {
        // 手搓加号
        const plusBtn = document.createElement('div');
        plusBtn.title = '新建卡片';
        plusBtn.style.cssText = 'width: 36px; height: 36px; min-height: 36px; padding: 0; background: var(--primary); color: #fff; display: flex; align-items: center; justify-content: center; border-radius: 50%; cursor: pointer; box-sizing: border-box; box-shadow: none; border: none; outline: none; margin-bottom: 8px;';
        plusBtn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';

        plusBtn.onclick = () => {
          if (typeof navigate === 'function') {
            navigate(`#/edit-point/new?taskId=${activeFolderId}`);
          } else {
            window.location.hash = `#/edit-point/new?taskId=${activeFolderId}`;
          }
        };

        // 插到容器最上面
        fabGroup.insertBefore(plusBtn, fabGroup.firstChild);
        console.log('✅ 悬浮球守卫已强行补齐蓝色加号');
      }
    }
  }, 300); // 每 300ms 检查一次
})();

// 全局大纲变化监听
window.addEventListener('kg-outline-changed', () => {
  const kgSb = window.renderSidebar || window.renderSidebarGlobal;
  if (typeof kgSb === 'function') kgSb();
});

window.store = store;

// 控制台诊断：kgStorageReport() 打印每个分区 / 每个缓存 / 缓存里最大的文件
window.kgStorageReport = () => import('./utils/storageBudget.js').then(m => m.storageReport());

/**
 * 一次性修复：把「父级已不存在」的孤儿文件夹提升为根。
 * 导入旧备份时如果 parentId 沿用了备份里的旧 id，子文件夹就会既不是根、又找不到父，
 * 结果主栏整片消失（侧边栏因为做了孤儿兜底所以还能看见）。
 * 用法：F12 → kgFixOrphanFolders()
 */
window.kgFixOrphanFolders = () => {
  let raw = [];
  try { raw = JSON.parse(localStorage.getItem('kg_tasks') || '[]'); } catch (e) { return 0; }
  const ids = new Set(raw.map(t => t.id));
  let fixed = 0;
  raw.forEach(t => {
    if (t.parentId && !ids.has(t.parentId)) {
      t.parentId = null;
      t.updatedAt = new Date().toISOString();
      fixed++;
    }
  });
  if (fixed > 0) {
    localStorage.setItem('kg_tasks', JSON.stringify(raw));
    try { window.dispatchEvent(new HashChangeEvent('hashchange')); } catch (e) { }
  }
  console.log(`✅ 已把 ${fixed} 个孤儿文件夹提升到根层级，刷新后生效`);
  return fixed;
};

