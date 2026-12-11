import * as store from '../store.js';

// 主题唯一真相源：优先 kg_theme（按钮写入），其次 kg_settings.theme
// 配色模式 6 种 + 字号 3 档
export const THEMES = [
  { id: 'system',   label: '跟随系统', icon: '🖥️' },
  { id: 'light',    label: '浅色',     icon: '☀️' },
  { id: 'dark',     label: '暗黑',     icon: '🌙' },
  { id: 'sepia',    label: '护眼',     icon: '📜' },
  { id: 'dim',      label: '柔和黑',   icon: '🌆' },
  { id: 'contrast', label: '高对比',   icon: '◑' }
];
export const FONTS = [
  { id: 'small',  label: '小字' },
  { id: 'normal', label: '常规' },
  { id: 'large',  label: '大字' }
];

const THEME_IDS = THEMES.map(t => t.id);
const FONT_IDS = FONTS.map(f => f.id);

function currentTheme() {
  const legacy = localStorage.getItem('kg_theme');
  if (THEME_IDS.includes(legacy)) return legacy;
  const t = store.getSettings().theme;
  return THEME_IDS.includes(t) ? t : 'system';
}

export function getTheme() { return currentTheme(); }
export function getFont() {
  const f = localStorage.getItem('kg_font') || store.getSettings().font;
  return FONT_IDS.includes(f) ? f : 'normal';
}
export function themeLabel(id) {
  const t = THEMES.find(x => x.id === id);
  return t ? t.label : (id === 'dark' ? '暗黑' : '浅色');
}
export function themeIcon() {
  const id = currentTheme();
  const t = THEMES.find(x => x.id === id);
  return t ? t.icon : '🌙';
}

export function applyTheme() {
  const root = document.documentElement;
  const theme = currentTheme();
  // system 按系统深浅解析成实际配色；其余模式直接作为 data-theme
  const resolved = theme === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-font', getFont());
}

export function initTheme() {
  applyTheme();
  const mq = matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', () => {
    if (currentTheme() === 'system') applyTheme();
  });
}

export function setTheme(theme) {
  if (!THEME_IDS.includes(theme)) theme = 'system';
  localStorage.setItem('kg_theme', theme);
  store.updateSettings({ theme });
  applyTheme();
  return theme;
}

export function setFont(font) {
  if (!FONT_IDS.includes(font)) font = 'normal';
  localStorage.setItem('kg_font', font);
  store.updateSettings({ font });
  applyTheme();
  return font;
}

// 顶栏按钮：按模式列表顺序循环，返回切换后的主题 id
export function toggleTheme() {
  const cur = currentTheme();
  const idx = THEME_IDS.indexOf(cur);
  const next = THEME_IDS[(idx + 1) % THEME_IDS.length];
  return setTheme(next);
}
