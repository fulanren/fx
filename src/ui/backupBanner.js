import { el } from '../utils/dom.js';
import * as store from '../store.js';

/**
 * 备份提醒：给定当前数据状态，决定要不要提醒、提醒什么。
 * 逻辑从 main.js 的 checkBackupSafety 抽出来，首页流式黄条和
 * 非首页的固定条共用一份，避免文案/条件两处走样。
 */
export function getBackupReminder() {
  const lastBackup = localStorage.getItem('kg_last_backup_at');
  const today = new Date().toISOString().slice(0, 10);

  // 今天已点过「今天不提醒」
  if (localStorage.getItem('kg_backup_dismissed_at') === today) return null;

  let pointCount = 0;
  try {
    // 直接读内存中的卡片数组：原写法 JSON.parse(整个 kg_points 字符串) 在首页每次渲染都执行，
    // 卡片多时是白白的同步开销
    pointCount = store.getPoints().length;
  } catch (e) { }

  const lastTime = lastBackup ? new Date(lastBackup).getTime() : 0;
  const daysSince = lastTime ? (Date.now() - lastTime) / 86400000 : null;

  // 首次使用、还没数据：不打扰
  if (!lastBackup && pointCount === 0) return null;

  if (!lastBackup) {
    return { msg: `你已录入 ${pointCount} 张卡片，但还从未备份过。数据只存在本机浏览器，建议现在导出一份。`, days: 0, today };
  }
  if (daysSince > 7) {
    return { msg: `已经 ${Math.floor(daysSince)} 天没有备份了！数据只存在本机浏览器，建议现在导出一份存到电脑里。`, days: Math.floor(daysSince), today };
  }
  return null; // 7 天内备份过，不打扰
}

export function dismissBackupReminder(node) {
  try { localStorage.setItem('kg_backup_dismissed_at', new Date().toISOString().slice(0, 10)); } catch (e) { }
  if (node && node.remove) node.remove();
}

export function goQuickBackup(node) {
  if (node && node.remove) node.remove();
  window.location.hash = '#/settings';
  // 到设置页后直接执行一键备份
  setTimeout(() => {
    import('../views/settingsExport.js').then(m => m.quickBackup()).catch(() => { });
  }, 350);
}

/**
 * 首页顶部「超薄提示条」的统一外观：18px 高、11px 字、14px 按钮（按钮上下各留 2px 黄边）。
 * 尺寸和「📁 我的文件夹」那栏一致，三栏摞在一起不会一高一矮。
 *
 * 为什么全内联：这两条以前靠 main.css 的 `#view > .kg-top-banner` 控制，
 * 一旦样式没跟上（缓存/顺序），两条高度、按钮大小就会不一致，× 也对不齐。
 * 现在尺寸全写在内联样式里，CSS 只做同值兜底，谁也不会打架。
 * 右侧留 24px：给绝对定位的 × 让位，两条的 × 因此永远在同一条竖线上。
 */
export const TOP_BANNER_STYLE = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'nowrap',
  gap: '3px',
  boxSizing: 'border-box',
  width: 'auto',
  height: '18px',
  minHeight: '18px',
  padding: '0 24px 0 8px',
  margin: '0 -16px 0',        // 通栏：抵消 #view 的左右 16px 内边距，贴住屏幕两边
  borderRadius: '0 0 6px 6px',
  fontSize: '11px',
  lineHeight: '18px',
  flexShrink: '0',
  position: 'relative',
  overflow: 'hidden',
  background: '#FFF4D6',
  color: '#8A6D1B'
};

/** 提示条里的小按钮：14px 高、10px 字（条 18px → 上下各留 2px，不再挤）。不挂 .btn，避免旧 CSS 的 !important 尺寸把条撑高 */
export function topBannerBtn(text, onClick, opts = {}) {
  const primary = !!opts.primary;
  return el('button', {
    text,
    title: opts.title || '',
    style: {
      // 14px 而不是 18px：上下各留 2px 黄边，两条紧贴时按钮不会粘成一整块
      height: '14px', minHeight: '14px', lineHeight: '14px',
      padding: '0 6px', margin: '0',
      fontSize: '10px', fontFamily: 'inherit', fontWeight: primary ? '600' : '400',
      borderRadius: '4px', border: '0', cursor: 'pointer', boxSizing: 'border-box',
      flexShrink: '0', whiteSpace: 'nowrap',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      background: primary ? 'var(--primary-dark, #5FA8C7)' : 'rgba(0,0,0,0.055)',
      color: primary ? '#fff' : 'inherit'
    },
    onClick
  });
}

/** 提示条右端的 ×：绝对定位，两条条的 × 必然上下对齐 */
export function topBannerClose(onClick, title = '关闭') {
  return el('button', {
    class: 'banner-close',
    text: '✕',
    title,
    style: {
      position: 'absolute', top: '50%', right: '6px', transform: 'translateY(-50%)',
      width: '14px', height: '14px', minHeight: '14px', padding: '0', margin: '0',
      lineHeight: '14px', fontSize: '10px', fontFamily: 'inherit',
      border: '0', background: 'transparent', color: 'inherit', cursor: 'pointer',
      boxSizing: 'border-box',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center'
    },
    onClick
  });
}

/**
 * 首页顶部的流式备份黄条：和「今日待复习」同尺寸（18px 高、11px 字、14px 按钮），
 * 两条相邻无缝，第一条贴顶栏、最后一条贴「我的文件夹」。
 */
export function createBackupBanner() {
  const info = getBackupReminder();
  if (!info) return null;

  const bar = el('div', {
    class: 'banner banner-warn kg-top-banner',
    style: { ...TOP_BANNER_STYLE, cursor: 'pointer' },
    onClick: () => goQuickBackup(bar)
  }, [
    el('span', {
      class: 'banner-text',
      text: '⚠️ ' + info.msg,
      style: {
        flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        color: '#8A6D1B', fontWeight: '600', fontSize: '11px', lineHeight: '18px'
      }
    }),
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flexShrink: '0', height: '14px' } }, [
      topBannerBtn('立即备份', (e) => { e.stopPropagation(); goQuickBackup(bar); }, { primary: true }),
      topBannerBtn('今天不提醒', (e) => { e.stopPropagation(); dismissBackupReminder(bar); }),
      topBannerClose((e) => { e.stopPropagation(); dismissBackupReminder(bar); }, '关闭（今天不再提醒）')
    ])
  ]);
  return bar;
}
