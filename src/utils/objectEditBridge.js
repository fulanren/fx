// src/utils/objectEditBridge.js
// 就地编辑的「表格 / 关系图」与主富文本工具栏之间的桥接。
//
// 背景：表格单元格、关系图文字块都是嵌在主编辑器(ctx.activeEditor)里的
// contenteditable。原本在对象浮层里另外塞了一排格式工具，现在改成直接用主工具栏
// 那排工具作用在对象内容上。execCommand 本身能作用于嵌套选区，但对象编辑器还需要
// 在格式操作前后做两件事：给自己的本地撤销栈快照、格式后刷新/重画连线并入全局历史；
// 「主题底色」也要改成给选中的单元格 / 文字块上底色，而不是给整个编辑器换背景。
//
// 对象编辑器打开时注册自己，关闭时注销；主工具栏在格式操作前后调用这里的方法。
// 没有对象在编辑时，所有方法都是空操作，主工具栏行为完全不变。

let active = null;
const editors = new Set();

/**
 * 注册当前正在就地编辑的对象（表格与关系图可同时打开，各自注册）。
 * @param {{root:HTMLElement, beforeFormat?:Function, afterFormat?:Function, themeColor?:Function}} api
 * @returns {Function} 注销函数
 */
export function registerObjectEditor(api) {
  active = api;
  editors.add(api);
  return () => { editors.delete(api); if (active === api) active = null; };
}

export function getObjectEditor() { return active; }

/** 按选区找到对应的对象编辑器；未传 range 时取当前选区 */
const editorForRange = (range) => {
  let r = range;
  if (!r) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) r = sel.getRangeAt(0);
  }
  if (!r) return null;
  for (const api of editors) {
    if (!api || !api.root) continue;
    try {
      if (api.root.contains(r.startContainer) || api.root.contains(r.endContainer)) return api;
    } catch (_) { }
  }
  return null;
};

/** 选区（或显式传入的 range）是否落在正在编辑的对象内部 */
export function selectionInsideObject(range) {
  return !!editorForRange(range);
}

/** 格式操作前：让对应对象编辑器快照本地历史。返回是否由对象接管 */
export function objectBeforeFormat(range) {
  const api = editorForRange(range);
  if (!api) return false;
  try { if (api.beforeFormat) api.beforeFormat(); } catch (_) { }
  return true;
}

/**
 * 格式操作后：刷新 / 重画连线 + 派发 input + 并入全局历史。
 * 返回是否由对象接管（主工具栏据此跳过自己的 pushHistoryGlobal，避免重复记步）。
 */
export function objectAfterFormat(range) {
  const api = editorForRange(range);
  if (!api) return false;
  try { if (api.afterFormat) api.afterFormat(); } catch (_) { }
  return true;
}

/**
 * 主题底色：若选区在对象内，交给对应对象处理（给选中的单元格 / 文字块上底色）。
 * @returns {boolean} 已接管返回 true，主工具栏应跳过「给整个编辑器换背景」
 */
export function objectThemeColor(color, range) {
  const api = editorForRange(range);
  if (!api || typeof api.themeColor !== 'function') return false;
  try { return api.themeColor(color) !== false; } catch (_) { return false; }
}
