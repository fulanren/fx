import { dbGet, dbPut } from '../db.js';
// ============ 通用长按提示 ============
function attachLongPressTooltip(btn, text) {
  let timer = null;
  let tooltipEl = null;

  // 阻止系统默认的长按菜单
  btn.style.webkitTouchCallout = 'none';
  btn.style.userSelect = 'none';
  btn.style.touchAction = 'manipulation';

  const show = () => {
    if (tooltipEl) return;
    const rect = btn.getBoundingClientRect();
    tooltipEl = document.createElement('div');
    tooltipEl.style.cssText = `
      position: fixed; left: ${rect.left + rect.width / 2}px; top: ${rect.top - 40}px; 
      transform: translateX(-50%); background: rgba(43,45,66,.95); color: #fff; 
      padding: 6px 12px; border-radius: 6px; font-size: 12px; white-space: nowrap; 
      pointer-events: none; z-index: 999999; box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      animation: fadeInUp 0.2s;
    `;
    tooltipEl.textContent = text;
    document.body.appendChild(tooltipEl);
    if (navigator.vibrate) navigator.vibrate(30); // 手机/平板震动反馈
  };

  const hide = () => { if (tooltipEl) { tooltipEl.remove(); tooltipEl = null; } };

  // 触摸事件
  btn.addEventListener('touchstart', (e) => {
    timer = setTimeout(show, 500);
  }, { passive: true });
  btn.addEventListener('touchend', () => { clearTimeout(timer); setTimeout(hide, 1500); });
  btn.addEventListener('touchmove', () => { clearTimeout(timer); hide(); });

  // 鼠标事件
  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') timer = setTimeout(show, 500);
  });
  btn.addEventListener('pointerup', () => { if (timer) clearTimeout(timer); setTimeout(hide, 1500); });
  btn.addEventListener('pointerleave', () => { if (timer) clearTimeout(timer); hide(); });
}

const TOOLS = [
  { id: 'pen', label: '✏️', name: '画笔' },
  { id: 'highlighter', label: '🖍', name: '荧光笔' },
  { id: 'eraser', label: '🧽', name: '橡皮' },
  { id: 'circle-erase', label: '⭕', name: '圈擦' },
  { id: 'text', label: 'T', name: '文字' },
  { id: 'shape', label: '▱', name: '形状' },
  { id: 'tape', label: '🎗️', name: '胶带' },
  { id: 'paper', label: '📄', name: '纸张' },
  { id: 'hand', label: '✋', name: '抓手' },
  { id: 'eyedropper', label: '💧', name: '吸管' },
];

const DEFAULT_TOP_BAR_CONFIG = {
  'pdfNav': true, //默认显示
  'zoomMenu': true,
  '←': false, '→': false, '↑': false, '↓': false,
  '🔍+': true, '🔍-': true, '1:1': true,
  '↶': true, '🗑': true, '➕': false, '📚': true, '💾': true, '🔒': false
};

const DEFAULT_MODE_BAR_CONFIG = {
  'pen-first': true, 'finger-draw': true, 'pen-only': true
};

function getTopBarConfig() {
  try { return JSON.parse(localStorage.getItem('kg_topbar_config') || 'null') || { ...DEFAULT_TOP_BAR_CONFIG }; }
  catch { return { ...DEFAULT_TOP_BAR_CONFIG }; }
}
function getModeBarConfig() {
  try { return JSON.parse(localStorage.getItem('kg_modebar_config') || 'null') || { ...DEFAULT_MODE_BAR_CONFIG }; }
  catch { return { ...DEFAULT_MODE_BAR_CONFIG }; }
}

const DEFAULT_LAYER_ORDER = ['base', 'shape', 'stroke', 'text', 'tape', 'paper', 'paperStroke'];

const imageCache = new Map();

async function getImageCached(id) {
  if (imageCache.has(id)) return imageCache.get(id);
  const rec = await dbGet('images', id);
  imageCache.set(id, rec);
  return rec;
}
export async function putImageCached(rec) {
  await dbPut('images', rec);
  imageCache.set(rec.id, rec);
}

// ============ 顶栏按钮 ============
const styleId = 'annotator-compact-header';
if (!document.getElementById(styleId)) {
  const style = document.createElement('style');
  style.id = styleId;
  style.innerHTML = `
      /* 缩小菜单按钮、返回按钮 */
      .topbar .icon-btn, #btn-back {
        width: 28px !important;
        height: 28px !important;
        min-width: 28px !important;
        font-size: 16px !important;
        border-radius: 8px !important;
        padding: 0 !important;
      }
      /* 顶栏间距 */
      .topbar {
        gap: 4px !important;
        padding-left: 8px !important;
      }
      /* 缩放页码输入框（只限顶栏动态区，避免误伤智能选择/其它面板的数字框） */
      #topbar-dynamic input[type="number"][min="1"] {
        width: 36px !important;
        height: 26px !important;
        padding: 0 2px !important;
        text-align: center !important;
      }
    `;
  document.head.appendChild(style);
}

function showLoading(text = '正在保存并加载，请稍候...') {
  let mask = document.getElementById('global-loading-mask');
  if (mask) mask.remove(); // 防止重复创建

  mask = document.createElement('div');
  mask.id = 'global-loading-mask';
  mask.style.cssText = `
    position: fixed; inset: 0; background: rgba(0,0,0,0.6);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    z-index: 999999; color: #fff; font-size: 16px; font-weight: bold;
    backdrop-filter: blur(2px); transition: opacity 0.2s;
  `;

  // 加上一个简单的转圈圈动画
  mask.innerHTML = `
    <div style="width: 40px; height: 40px; border: 4px solid rgba(255,255,255,0.3); border-top-color: #fff; border-radius: 50%; animation: spin 1s linear infinite; margin-bottom: 16px;"></div>
    <div>${text}</div>
    <style>@keyframes spin { 100% { transform: rotate(360deg); } }</style>
  `;

  document.body.appendChild(mask);
}

function hideLoading() {
  const mask = document.getElementById('global-loading-mask');
  if (mask) {
    mask.style.opacity = '0';
    setTimeout(() => mask.remove(), 200);
  }
}

// 把加载遮罩控制挂到全局，供翻页等异步流程调用
window.showLoading = showLoading;
window.hideLoading = hideLoading;


export { attachLongPressTooltip, TOOLS, DEFAULT_TOP_BAR_CONFIG, DEFAULT_MODE_BAR_CONFIG, getTopBarConfig, getModeBarConfig, DEFAULT_LAYER_ORDER, getImageCached };
