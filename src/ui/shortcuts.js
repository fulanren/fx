import { navigate } from '../router.js';

// 全局快捷键注册表：集中登记，重复绑定会被检测并提示
const REGISTRY = new Map();   // key -> { combos:[...], desc, handler }（先注册者生效）
const OWNERS = new Map();     // key -> Map(id -> { desc, scope })（记录所有占用者，供冲突体检）
const WARNED = new Set();

function comboKey(e) {
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.metaKey) parts.push('Meta');
  if (e.altKey) parts.push('Alt');
  let k = e.key;
  if (k === ' ') k = 'Space';
  if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join('+');
}

/** 注册一个快捷键；重复的组合键会给出冲突提示，但两者都会保留（不擅自改变行为） */
export function registerShortcut(combos, desc, handler, scope = 'global') {
  const list = Array.isArray(combos) ? combos : [combos];
  const id = desc + '|' + scope;
  for (const combo of list) {
    const key = String(combo).toLowerCase();
    const prev = REGISTRY.get(key);
    // 每次注册都记入 OWNERS，重复的 combo 会积累多个 owner 供体检展示
    if (!OWNERS.has(key)) OWNERS.set(key, new Map());
    OWNERS.get(key).set(id, { id, combo, desc, scope });
    if (prev && prev.id !== id && !WARNED.has(key + '|' + id)) {
      WARNED.add(key + '|' + id);
      const msg = `⚠️ 快捷键冲突：「${combo}」同时绑定了「${prev.desc}」和「${desc}」，后者可能不生效。`;
      console.warn(msg);
      if (typeof window !== 'undefined' && window.__kgToastWarn) window.__kgToastWarn(msg);
    }
    // REGISTRY 只保留首个处理器，保持"先注册者生效"的既有行为，不改变实际触发逻辑
    if (!prev) REGISTRY.set(key, { id, combos: list, desc, handler, scope });
  }
}

/** 返回当前所有注册项，供设置页展示 */
export function listShortcuts() {
  const seen = new Set();
  const out = [];
  REGISTRY.forEach(v => {
    if (seen.has(v.id)) return;
    seen.add(v.id);
    out.push({ combos: v.combos, desc: v.desc, scope: v.scope });
  });
  return out;
}

/** 返回冲突列表，供设置页展示 */
export function listShortcutConflicts() {
  const out = [];
  OWNERS.forEach((owners, key) => {
    if (owners.size < 2) return;
    out.push({
      combo: key,
      owners: Array.from(owners.values()).map(v => ({ desc: v.desc, scope: v.scope }))
    });
  });
  return out;
}

export function initShortcuts() {
  // 先注册全局快捷键（这里列出的即系统中实际生效的绑定）
  registerShortcut(['Ctrl+K', 'Meta+K'], '全局搜索', () => navigate('#/search'));
  registerShortcut(['Esc'], '关闭弹窗', () => {
    const masks = document.querySelectorAll('.confirm-mask, .modal-mask');
    const visible = Array.from(masks).filter(m => getComputedStyle(m).display !== 'none');
    if (visible.length) {
      // 交给各弹窗自己的取消逻辑，避免误关非最上层
      const last = visible[visible.length - 1];
      last.click();
      return;
    }
  });
  registerShortcut(['N'], '新建文件夹/卡片', () => {
    const hash = location.hash;
    if (hash.startsWith('#/folder/')) {
      const folderId = hash.split('/')[2].split('?')[0];
      navigate(`#/edit-point/new?taskId=${folderId}`);
    } else if (hash === '#/' || hash === '') {
      navigate('#/edit-task/new');
    }
  });

  window.addEventListener('keydown', (e) => {
    const key = comboKey(e);
    const entry = REGISTRY.get(key.toLowerCase());
    if (!entry) return;
    const tag = document.activeElement?.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
    // Esc 在输入框里也要能关弹窗；其余快捷键在输入框内不触发
    if (isInput && key !== 'Esc') return;
    e.preventDefault();
    try { entry.handler(e); } catch (err) { console.error('快捷键执行失败', err); }
  });

  // 暴露给设置页做冲突体检
  window.__kgShortcutAudit = { list: listShortcuts, conflicts: listShortcutConflicts };
}
