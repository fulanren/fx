import * as store from '../store.js';

// 主题唯一真相源：优先 kg_theme（按钮写入），其次 kg_settings.theme
function currentTheme() {
  const legacy = localStorage.getItem('kg_theme');
  if (legacy === 'dark' || legacy === 'light') return legacy;
  return store.getSettings().theme || 'system';
}

export function applyTheme() {
  const theme = currentTheme();
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}

export function initTheme() {
  applyTheme();
  const mq = matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', () => {
    if (currentTheme() === 'system') applyTheme();
  });
}

export function setTheme(theme) {
  localStorage.setItem('kg_theme', theme);
  store.updateSettings({ theme });
  applyTheme();
}

// 切换主题，返回切换后的主题名
export function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}
