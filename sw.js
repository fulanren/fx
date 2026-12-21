/* ============================================================
 * 资料复习系统 · 离线 Service Worker（完整版）
 * 用法：直接覆盖项目根目录的 sw.js（你原来的版本是 fetch 直通，等于没缓存）
 *
 * 策略
 *   install  预缓存「应用外壳 + 核心 JS/CSS」；大体积 wasm/语言包不预缓存
 *   activate 删除旧版本缓存并立即接管已打开页面
 *   fetch    导航 NetworkFirst（断网回落 index.html）
 *            应用代码/样式（src/ assets/）NetworkFirst：改了立即生效，断网回落缓存
 *            字体 / wasm / 语言包 CacheFirst（体量大、很少变）
 *            跨源第三方库（CDN）与残留请求 Stale-While-Revalidate
 *            非 GET 一律放行
 *
 * 三条硬规矩
 *   1) SW 里没有 document，禁止 import src/ 下任何模块；路径一律用 self.location 解析，
 *      因此部署在 /fx/ 这种子目录（manifest.json 的 id 就是 "/fx/"）也照样正确。
 *   2) 预缓存清单不宜过大：iOS Safari 的 Cache 配额有限，且 install 里任一请求失败
 *      可能让整批回滚，所以这里逐个 add + catch，缺文件只跳过不报错。
 *   3) 改了代码/样式必须把 VERSION 加一号，否则用户端仍拿旧缓存
 *      （这是"明明改了却没生效"的第一嫌疑）。
 * ============================================================ */

/* 缓存版本号：缓存名由它派生（kg-shell-vN / kg-runtime-vN）。
 * 规则：改了任何 JS/CSS 就把 N 加一号，新 SW 接管时 activate 会自动删掉旧缓存。
 * 注意回退：从高版本改回小号（例如 v3→v1）时，如果老机器上还留着同名的 kg-shell-v1，
 * 可能命中其中过期条目 —— 装完硬刷新一次（Ctrl+Shift+R）即可清掉。 */
const VERSION = 'v1';                  // v1（本轮）：帮助 5.5 排版优化（条目浅蓝底+左边框+紧凑行距）；「清除选中」按选区边界拆分外层样式节点，只清选中的字、相邻下划线保留，且只清线条保留文字色/背景、彩色下划线彻底去除不残留黑线；应用彩色线条前先清选区旧线（含 <u> 的 UA 黑下划线），红色划线不再被旧黑线盖住；帮助正文全文排查：图标连同紧随词组整体包进 nowrap span（U+2060 双保险），emoji 与文字不再断行；批量选择页大纲默认展开且表头可收起/展开（临时状态），每个大纲表头新增「全选/全不选」只作用于本大纲（含子大纲）卡片；新建卡片 order 改为同文件夹最大 order+1，不再排到大纲第一节前面；从文件夹页点编辑会带上当前章节，删卡后留在进入时章节；批量选择页保留大纲分组（强制展开可勾选）；删除卡片后退出编辑页、回到进入时所在文件夹（不跳别的章节）并停在删除前卡片原来的列表位置不跳顶；修复文件夹页卡片直接删除后跳到「之前打开过的其他章节」（大纲变化监听器只绑一次却闭包捕获首次 params，改为按当前 URL 文件夹重绘）；顶栏 6 个同功能按钮改用右下角同款彩色圆形图标（尺寸缩到 28px/图标 16px，与同行普通图标一致）并固定在顶栏最前面、资源总览默认收起；此前同版本号功能：导出的长材料不再被 PDF 裁断——材料块改为可自然跨页、题干主体单独设不可分页；此前同版本号功能：关键词命中列表再压缩（每项 padding 4px8px、minHeight 26px、gap 4px、高 190px，保留可滑动）；此前同版本号功能：题型标签移到进度行「1/9」后；导出弹窗「带本机标注/草稿」默认勾选；导出题本新增「👁 预览/编辑」窗口（富文本工具调整排版后按此导出 PDF）+ 答案区排版优化；全局导出数据「刷题中心」模块补齐标注/草稿/搜索历史/题型/进度等键（导入同步恢复）；此前同版本号功能：答题页草稿固定四行高度、材料区增高（maxHeight 56vh）、下方不再大片留白；「查看答案」按钮移到「上一题」前面（导航行首位）；关键词命中列表加大行距与内边距（每项 38px、gap 7px、高 240px）并可独立滑动；此前同版本号功能：画笔颜色改为与文字颜色同款面板（⭐收藏/自定义/管理/取消/⇩内联 + 色块长按排序 + 共用收藏色库）；标注面板材料区占满剩余高度、减少下方空白；笔迹按 editor/材料块锚定并随材料滚动，画笔/橡皮模式下可滚轮/⇅ 手柄/触屏纵向拖动滚动材料；草稿与标注图片启用卡片同款选中缩放工具条（内联草稿也可导入图片）；此前同版本号功能：草稿改为答题页底部内联输入（自动保存、无需弹窗，完整工具仍可打开）+ 精简工具栏补☑️智能选择按钮（全选/按句/按字数）；此前同版本号功能：关键词模式实时列出匹配题目列表（点题从该题开始）+ 画笔预设色沿用背景高亮同款（粉红/深蓝黑/青/深青+斜纹透明）+ 材料区块独立滚动（滑材料题目不跟着滚）；此前同版本号功能：标注/草稿工具栏保留智能(主题)按钮 + 撤销重做改为内容快照历史栈（文字/格式/画笔/橡皮擦均可回退）+ 清格式在精简模式保留 + 各工具行/输入框留白压缩；粗细 −/+ 按钮调小 + 橡皮擦默认改 7（比画笔大 5）、触屏按线段擦除修复、选中态更明显；底部导航加明显「写草稿」按钮、草稿面板沿用顶部工具；笔迹改内容坐标、滚动时跟随文本；此前同版本号功能：分类练习文件夹可展开题目列表、点题从该题开始 + 所有刷题入口统一设置弹窗（乱序/顺序/关键词，只复习含关键词的题）+ 出题模式压缩排版 + 搜索历史（题库搜索 + 出题关键词共用）+ 画笔预设色改与背景高亮同款（方形色块）+ 高亮/颜色面板点外部自动收起；此前同版本号功能：每题草稿（文字/图片/画笔，图片可画线，答案区对照）+ 标注工具精简（只留选中标记工具、字号前工具与清空全文去掉、选区可应用）+ 画笔/橡皮粗细 −/+（默认2、去掉框选范围）+ 清空笔迹确认 + 导出可勾选带标注/草稿 + 符号格触屏长按只排序不收藏；此前同版本号功能：删除题目时联动删空分类，回收站按整个文件夹显示（可恢复题目本体/收藏/掌握度/记录）；整体预览按材料分组——同材料只显示一份并以「一、二、…」编号，后面接着列题目（1 2 3…），材料可直接编辑；v3：一份材料共享给多道题（导入去重、编辑一处同步全部、备份带上共享材料）+ 做题页题干/材料标注（沿用富文本工具去搜替/链接，新增画笔/橡皮擦，可框选范围擦除、按题保存）；v2：答题反馈（对错/用时/答案/全站正确率）与错题报告「难度分布」压小并尽量同一行；自定义刷题「每组题数」可自定义（1–999）；首页快捷入口默认展开；所有「⇅ 排序」（分类练习/错题收藏/题目管理/练习历史）统一为同一套弹窗与排序方式（带层级的加排序范围，只排所选范围直属同级）；v1：PDF/文本「一篇材料多个题干」材料归属优化（材料一、给定资料、无标题卷首材料、无编号题干沿用共享材料、夹在题间材料自动剪除）+ 整体预览每题复选框、全选 / 非全选（反选）/ 删除（带确定确认框）；此前历史功能：分页讲义补全材料与主观题答案、纳入字段全部可 ↑↓ 排序、自定义题型与专属内容框、顶栏快捷按钮默认全部勾选（原悬浮球 6 按钮）
const PRECACHE = 'kg-shell-' + VERSION;
const RUNTIME = 'kg-runtime-' + VERSION;
const RUNTIME_MAX = 200;               // 运行时缓存条目上限，超出按先进先出清

/** 相对 SW 自身位置解析绝对 URL：缓存 key 的规范形态，子目录部署安全 */
const abs = (p) => new URL(p, self.location.href).href;

/* ---------- 预缓存清单：装完立刻断网也能开页面、能标注与导出 ---------- */
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/styles/main.css',

  /* 核心运行时代码 */
  './src/main.js',
  './src/router.js',
  './src/store.js',
  './src/cardStore.js',
  './src/db.js',
  './src/autosave.js',
  './src/migrate.js',
  './src/utils/deps.js',
  './src/utils/ocrFilter.js',
  './ocr-assets/tesseract/tesseract.min.js',
  './ocr-assets/tesseract/worker.min.js',
  './src/utils/dom.js',
  './src/utils/id.js',
  './src/utils/date.js',
  './src/utils/platform.js',
  './src/utils/pdfRender.js',
  './src/utils/pdfQuality.js',
  './src/utils/storageBudget.js',
  './src/utils/localFolder.js',
  './src/utils/floatPanel.js',
  './src/utils/pasteClean.js',
  './src/ui/toast.js',
  './src/ui/confirm.js',

  /* 懒加载的主要视图：点进去才 import，不预先抓就会"断网后进不去卡片" */
  './src/views/pdfViewer.js',
  './src/views/editPoint.js',
  './src/views/imageList.js',
  './src/views/annotator.js',
  './src/views/home.js',
  './src/views/chapter.js',
  './src/views/editTask.js',
  './src/views/review.js',
  './src/views/recycle.js',
  './src/views/search.js',
  './src/views/audio.js',
  './src/views/stats.js',
  './src/views/composer.js',
  './src/views/pdfImport.js',
  './src/views/pdfTextImport.js',
  './src/ui/attachmentModal.js',
  './src/utils/searchEngine.js',

  /* 第三方库不再进预缓存清单：全部改走 CDN（见 src/utils/deps.js 与 index.html 的 <script>），
   * 首次联网使用时由下面 fetch 的第 2 条规则（跨源 Stale-While-Revalidate，兼容 opaque 响应）
   * 自动落进 kg-runtime，之后断网照样可用。这里原来那 11 条 ./vendor/* 指向的目录已不存在，
   * 每次 install 都是 404 被 catch 跳过，纯属噪音，已移除。 */

  /* ==== 由 sw_check.py 自动补齐 ==== */
  './src/ui/colorPicker.js',
  './src/ui/mergeModal.js',
  './src/ui/reminder.js',
  './src/ui/reorder.js',
  './src/ui/shortcuts.js',
  './src/ui/sortable.js',
  './src/ui/speech.js',
  './src/ui/theme.js',
  './src/utils/canvas.js',
  './src/utils/emojiReplacer.js',
  './src/views/ankiExport.js',
  './src/views/annotatorPaper.js',
  './src/views/annotatorTape.js',
  './src/views/annotatorText.js',
  './src/views/batchImport.js',
  './src/views/countdownPage.js',
  './src/views/errorBook.js',
  './src/views/exporter.js',
  './src/views/help.js',
  './src/views/importDoc.js',
  './src/views/inbox.js',
  './src/views/ocr.js',
  './src/views/ocrOnly.js',
  './src/views/patternCrop.js',
  './src/views/pdfImportMode.js',
  './src/views/resourceOverview.js',
  './src/views/settings.js',
  './src/views/template.js',
  './src/views/uploadPdf.js',

  /* ==== 拆分后的新模块（缺这些会导致断网进不去标注/设置/编辑页）==== */
  './src/views/annotatorShared.js',
  './src/views/annotatorTextLink.js',
  './src/views/annotatorPdfPanel.js',
  './src/views/annotatorPdfScroll.js',
  './src/views/annotatorEye.js',
  './src/views/pdfPageOps.js',
  './src/views/pdfPageSeq.js',
  './src/views/editPointHelpers.js',
  './src/views/pdfViewerActions.js',
  './src/views/pdfViewerTools.js',
  './src/views/settingsExport.js',
  './src/views/settingsImport.js',
  './src/views/textToolbar.js',
  './src/views/textToolbarContent.js',
  './src/views/textToolbarPanels.js',
  './src/utils/favFolders.js',
  './src/utils/backupShared.js',
  './src/views/favFolderPicker.js',
  './src/views/textShuffle.js',
  './src/utils/quizStore.js',
  './src/utils/quizPaperParse.js',
  './src/views/quizImport.js',
  './src/utils/quizRich.js',
  './src/views/quizRichEditor.js',
  './src/views/quizCenter.js',
  // 首页/编辑页静态依赖但此前漏掉的（首次点击要回源网络的主因之一）
  './src/ui/backupBanner.js',
  './src/utils/imgWidget.js',
  './src/utils/migrateBase64.js',

  /* ==== 静态依赖闭包（断网必修）====
   * 下面 5 个是被已预缓存页面「静态 import」的：chapter.js → chapterCard/chapterReview，
   * editPoint.js → linkBtn，settings/settingsExport/settingsImport → richtext/richimg。
   * 缺了它们不是"某个功能用不了"，而是断网点进这些页直接模块解析失败、整页白屏。 */
  './src/views/chapterCard.js',      // 卡片列表（149 KB，卡片页主体）
  './src/views/chapterReview.js',    // 复习模式（61 KB）
  './src/views/linkBtn.js',          // 卡片内链接按钮
  './src/utils/richtext.js',         // 富文本 ↔ Markdown（导出/导入/设置都在用）
  './src/utils/richimg.js',          // 解析里的图片转 objectURL

  /* ==== 高频动态页 ==== */
  './src/utils/outlineStore.js',     // PDF 大纲/书签：导入导出时动态引用，失败会被 catch 吞掉，断网会静默丢大纲
  './src/ui/dataDoctor.js',          // 设置里的「🩺 数据体检」

  /* tesseract 的 core wasm（约 3.9MB）与中英文语言包（约 4.6MB）故意不预缓存：
   * 它们只在第一次用 OCR 时才需要，交给下面的 CacheFirst 在联网期间自动落盘即可。
   * 放进来会让 install 变慢、易超配额、失败率上升。
   * 注意源已换成国内可达镜像（cdnjs / npmmirror / jsdelivr-gcore），
   * 换源后地址变了，旧缓存不会命中，首次 OCR 会重新下载一次。 */

];

/* ---------- install：逐个抓，任一文件缺失只跳过，不拖垮整个安装 ---------- */
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(PRECACHE);
    for (const rel of SHELL) {
      try {
        const url = abs(rel);
        // 新版本必须优先从网络拿最新文件（cache: 'reload' 绕过 HTTP 缓存），不跳过同名缓存里的旧条目。
        // 之前这里先 caches.match(url) 复用「任意旧版本缓存」，导致升了 VERSION 仍把旧 JS 原样复制进新缓存；
        // 版本号重置为 v1 时也可能遇到历史同名 kg-shell-v1，所以每次安装都全量重取覆盖。
        try {
          await cache.add(new Request(url, { cache: 'reload' }));
        } catch (netErr) {
          const old = await caches.match(url);
          if (old) await cache.put(url, old.clone());
        }
      } catch (err) {
      }
    }
    await self.skipWaiting();
  })());
});

/* ---------- activate：清掉旧版本缓存，立即接管所有已打开页面 ---------- */
self.addEventListener('activate', (e) => {
  const keep = [PRECACHE, RUNTIME];
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !keep.includes(k)).map(k => caches.delete(k)));
    await self.clients.claim();
    const all = await self.clients.matchAll({ type: 'window' });
    all.forEach(c => c.postMessage({ type: 'SW_READY', version: VERSION }));
  })());
});

/* ---------- message：页面主动要求换新 / 预热一批资源 ---------- */
self.addEventListener('message', (e) => {
  const d = e.data;
  if (d === 'SKIP_WAITING' || (d && d.type === 'SKIP_WAITING')) self.skipWaiting();
  if (d && d.type === 'PRECACHE' && Array.isArray(d.urls)) {
    e.waitUntil((async () => {
      const c = await caches.open(RUNTIME);
      for (const u of d.urls) {
        try { await c.add(new Request(u, { cache: 'reload' })); } catch (_) { }
      }
    })());
  }
});

/** 可缓存的静态资源后缀（含 wasm / 语言包 / 字体） */
const STATIC_RE = /\.(js|mjs|css|html|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|json|map|pdf|traineddata(\.gz)?)$/i;

/** 弱网兜底：网络优先但不等死。超过时限就先返回缓存，网络响应在后台继续写回缓存。
 *  旧逻辑直接 await fetch(no-store) 没有超时：手机信号差/CDN 卡住时会一直等 TCP 超时，
 *  PWA 启动画面（资料复习系统）就会卡很久。 */
const NAV_TIMEOUT = 1200;    // 页面导航（index.html）
const CODE_TIMEOUT = 600;    // 应用 JS/CSS：模块依赖是分波加载的，超时要短，否则每层都等一次
const delay = (ms) => new Promise(r => setTimeout(r, ms));
function raceTimeout(promise, ms) {
  return Promise.race([promise, delay(ms).then(() => null)]);
}

/** 运行时缓存按先进先出裁剪，防止无限膨胀挤掉预缓存 */
async function trim(cacheName, max) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= max) return;
    await Promise.all(keys.slice(0, keys.length - max).map(r => cache.delete(r)));
  } catch (_) { /* 配额错误吞掉，不影响本次请求 */ }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                 // 写操作绝不拦截

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  /* 1) 页面导航（冷启动 / 点桌面图标）：先联网，慢/断网回落缓存里的 index.html */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(PRECACHE);
      const indexPath = abs('./index.html');
      const cached = (await cache.match(indexPath)) || (await caches.match(abs('./')));
      // no-store：绕过 HTTP 启发式缓存。本地静态服务器（python http.server / 类似工具）
      // 不发 Cache-Control，浏览器会按 (now - Last-Modified)/10 自己缓存一段时间，
      // 于是「改了 JS、刷新还是旧界面」——NetworkFirst 也就名存实亡了。
      const netPromise = fetch(req, { cache: 'no-store' }).then(async (res) => {
        if (res && res.ok) {
          try { await cache.put(indexPath, res.clone()); } catch (_) { }
        }
        return res;
      });
      if (!cached) {
        try {
          return await netPromise;
        } catch (err) {
          return new Response(
            '<!doctype html><meta charset="utf-8">'
            + '<body style="font-family:system-ui,sans-serif;padding:28px;line-height:1.7">'
            + '<h3>离线，且本机尚未缓存应用外壳</h3>'
            + '<p>请先在有网络时打开一次本应用，让它把 index.html 与 src/ 抓下来；'
            + '之后断网即可正常使用。</p></body>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      }
      netPromise.catch(() => { });
      const fresh = await raceTimeout(netPromise.then(r => (r && r.ok ? r : null)).catch(() => null), NAV_TIMEOUT);
      return fresh || cached;
    })());
    return;
  }

  /* 2) 跨源请求（万一某处还残留 CDN 硬编码）：Stale-While-Revalidate */
  if (!sameOrigin) {
    if (!STATIC_RE.test(url.pathname)) return;

    /* 2a) 大体积资源（OCR 语言包 / core wasm）仍然缓存，保证断网也能识别，
     *     但入缓存前统一去掉 query 串、并配合页面侧的「缓存体积上限」自动裁剪，
     *     避免同一个文件因 ?v= 不同被重复存成多份（这是缓存膨胀到 70MB+ 的主因）。 */

    e.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req).then(res => {
        // CDN 脚本以 no-cors 加载，响应是 opaque（res.ok 恒为 false）——必须一并缓存，
        // 否则离线时 PDF / OCR / 导出等第三方库全部加载失败。
        if (res && (res.ok || res.type === 'opaque')) {
          // 统一去掉 query 再入缓存：CDN / OCR 每次带的 ?v= / ?t= 不同，
          // 按原样 put 会为同一个文件堆出多份副本（卡片多、OCR 多时尤其明显）。
          const keyUrl = url.origin + url.pathname;
          cache.put(keyUrl, res.clone()).then(() => trim(RUNTIME, RUNTIME_MAX)).catch(() => { });
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })());
    return;
  }

  /* 3) 带 query 且不像静态资源的同源请求（接口式调用）不缓存，避免污染 */
  if (url.search && !STATIC_RE.test(url.pathname)) return;

  /* 4) 同源静态资源 */
  if (STATIC_RE.test(url.pathname)) {
    /* 4a) 应用代码与样式：NetworkFirst —— 联网时永远拿最新版，断网才回落缓存。
     * 这是"覆盖了 JS/CSS 却没生效"的根治：CacheFirst 会一直返回旧代码。 */
    const isAppCode = /\/src\/|\/assets\/|\/index\.html$/.test(url.pathname);
    if (isAppCode) {
      e.respondWith((async () => {
        const cache = await caches.open(RUNTIME);
        const shell = await caches.open(PRECACHE);
        // 之前只查 RUNTIME：预缓存（PRECACHE）里的懒加载页面永远命中不了，
        // 于是每个页面「第一次点进去」都必须回源等网络（弱网/移动端就是卡 1~2 秒）。
        // 现在 RUNTIME → PRECACHE 依次查，命中就先出页面，再在后台静默刷新到 RUNTIME。
        let cached = await cache.match(req);
        if (!cached) cached = await shell.match(req, { ignoreSearch: true });
        // no-store：见导航分支的说明。没有它，本地服务器的 JS 会被浏览器启发式缓存，
        // 刷新时直接吃本地副本，改了代码也看不到变化。
        const netPromise = fetch(req, { cache: 'no-store' }).then(async (res) => {
          if (res && res.ok && res.type === 'basic') {
            try {
              await cache.put(req, res.clone());
              trim(RUNTIME, RUNTIME_MAX);
            } catch (_) { }
          }
          return res;
        });
        if (!cached) return netPromise;
        netPromise.catch(() => { });
        // 有缓存时不再干等 600ms 网络：快网 120ms 内拿到新代码就用新的，否则立即用缓存（后台继续写入）
        const fresh = await raceTimeout(netPromise.then(r => (r && r.ok ? r : null)).catch(() => null), 120);
        return fresh || cached;
      })());
      return;
    }

    /* 4b) vendor / wasm / 字体 / tessdata：体量大且很少变，继续 CacheFirst */
    e.respondWith((async () => {
      const isVendor = url.pathname.indexOf('vendor/') !== -1;
      const hit = await caches.match(req, { ignoreSearch: isVendor });   // vendor 带 ?v= 也命中同一份
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok && res.type === 'basic') {
          const cache = await caches.open(RUNTIME);
          await cache.put(req, res.clone());
          trim(RUNTIME, RUNTIME_MAX);
        }
        return res;
      } catch (err) {
        /* 断网且从未缓存：对 pdf worker / wasm 明确报 504，让上层出中文提示而不是静默白屏 */
        if (/(\.wasm$|pdf\.worker)/.test(url.pathname)) {
          return new Response('offline-missing-asset', { status: 504 });
        }
        throw err;
      }
    })());
    return;
  }

  /* 5) 其余同源请求：默认放行 */
});

/* 未捕获错误打日志，方便手机连电脑用 chrome://inspect 排查 */
self.addEventListener('error', (e) => console.error('[SW] error', e.message));
