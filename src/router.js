// src/router.js
// 路由：hash 路由，支持浏览器返回

const routes = [];
let currentCleanup = null;

// ============ 顶部轻量加载进度条 ============
// 懒加载页面首次 import 时（预缓存未就绪 / 弱网）旧页面还在原地，
// 点按钮后像"没反应"。在路由切换开始时先亮一条进度条，点击立刻有反馈。
let _loadingBar = null;
let _loadingCount = 0;
function ensureLoadingBar() {
  if (_loadingBar && _loadingBar.isConnected) return _loadingBar;
  if (!document.getElementById('kg-route-loading-style')) {
    const st = document.createElement('style');
    st.id = 'kg-route-loading-style';
    st.textContent = '@keyframes kgRouteLoadSlide{0%{left:-40%}100%{left:100%}}';
    document.head.appendChild(st);
  }
  const bar = document.createElement('div');
  bar.id = 'kg-route-loading-bar';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;height:2px;z-index:999999;pointer-events:none;opacity:0;transition:opacity .12s;overflow:hidden;';
  const inner = document.createElement('div');
  inner.style.cssText = 'position:absolute;top:0;bottom:0;width:40%;background:linear-gradient(90deg,transparent,var(--primary,#8ECAE6),var(--primary-dark,#5FA8C7),transparent);animation:kgRouteLoadSlide .8s linear infinite;';
  bar.appendChild(inner);
  document.body.appendChild(bar);
  _loadingBar = bar;
  return bar;
}
function showRouteLoading() {
  const bar = ensureLoadingBar();
  _loadingCount++;
  bar.style.opacity = '1';
}
function hideRouteLoading() {
  _loadingCount = Math.max(0, _loadingCount - 1);
  if (_loadingCount === 0 && _loadingBar) _loadingBar.style.opacity = '0';
}
function nextPaint() {
  return new Promise((res) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(res, 0));
    } else {
      setTimeout(res, 0);
    }
  });
}

// ============ 注册路由 ============
export function register(path, handler) {
  const keys = [];
  const pattern = path.replace(/:[^/]+/g, (m) => {
    keys.push(m.slice(1));
    return '([^/]+)';
  });
  routes.push({ re: new RegExp('^' + pattern + '$'), keys, handler });
}

// ============ 导航 ============
export function navigate(hash) {
  if (location.hash === hash) return render();
  location.hash = hash;
}

// ============ 渲染当前路由 ============
export async function render() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, queryStr] = h.split('?');
  const query = Object.fromEntries(new URLSearchParams(queryStr || ''));

  for (const r of routes) {
    const m = path.match(r.re);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));

      // 清理上一个页面的资源
      if (currentCleanup) {
        try { currentCleanup(); } catch { }
        currentCleanup = null;
      }

      try {
        showRouteLoading();
        // 先把进度条画出来（避免懒加载/同步渲染阻塞时点击毫无反馈）
        await nextPaint();
        const result = await r.handler({ params, query });
        if (typeof result === 'function') currentCleanup = result;
      } catch (e) {
        console.error('页面渲染失败:', path, e);
        document.getElementById('view').innerHTML =
          '<div class="empty"><div class="empty-icon">⚠️</div>页面加载失败：' + (e && e.message ? e.message : '未知错误') + '</div>';
      } finally {
        hideRouteLoading();
      }

      updateNav(path);
      return;
    }
  }

  // 旧链接兜底（章节层已废弃，全部归到文件夹页）
  if (path.startsWith('/chapter/') || path.startsWith('/chapter-list/') || path.startsWith('/edit-chapter/')) {
    const id = path.split('/')[2];
    if (id) {
      window.location.replace(`#/folder/${id}`);
      return;
    }
    window.location.replace('#/');
    return;
  }

  // 没有匹配的路由
  document.getElementById('view').innerHTML =
    '<div class="empty"><div class="empty-icon">🤔</div>页面不存在</div>';
}

// ============ 启动路由 ============
export function startRouter() {
  window.addEventListener('hashchange', render);
  render();
}

// ============ 返回上一页 ============
export function goBack() {
  if (history.length > 1 && location.hash && location.hash !== '#/') history.back();
  else location.hash = '#/';
}

// ============ 底部导航高亮（预留） ============
function updateNav() { }
