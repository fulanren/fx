// src/views/annotatorEye.js
// 标注页「护眼」：只是显示层的滤镜，绝不动画布数据（导出、保存的图片不受影响）
// 模式：off / green(米绿) / sepia(米黄) / night(夜间)

const KEY = 'kg_ann_eye_mode';

export const EYE_MODES = [
  { id: 'off', label: '关闭', bg: null, tint: null },
  { id: 'green', label: '🌿 米绿', bg: '#F0F5E9', tint: 'rgba(240,245,233,0.42)' },
  { id: 'sepia', label: '🟡 米黄', bg: '#FBF3DC', tint: 'rgba(250,236,200,0.5)' },
  { id: 'night', label: '🌙 夜间', bg: '#121212', tint: 'rgba(0,0,0,0.42)' },
];

export function getEyeMode() {
  let v = 'off';
  try { v = localStorage.getItem(KEY) || 'off'; } catch (e) { }
  if (!EYE_MODES.some(m => m.id === v)) v = 'off';
  return v;
}

export function setEyeMode(id) {
  try { localStorage.setItem(KEY, id); } catch (e) { }
}

export function getEyeModeDef(id) {
  return EYE_MODES.find(m => m.id === (id || getEyeMode())) || EYE_MODES[0];
}

// 给「大背景」上色（标注页的点阵底、连读页的底色）
export function applyEyeBackground(node, id) {
  if (!node) return;
  const def = getEyeModeDef(id);
  if (def.bg) {
    node.style.background = def.bg;
    node.style.backgroundImage = 'none';
  } else {
    node.style.background = '';
    node.style.backgroundImage = '';
  }
}

// 给「画布区」叠一层色调（pointer-events:none，不影响落笔和保存）
// host 必须是 position:relative/absolute 的元素（.annotator-canvas-wrap）
export function applyEyeTint(host, id) {
  if (!host) return;
  const def = getEyeModeDef(id);
  let layer = host.querySelector('.ann-eye-tint');
  if (!def.tint) {
    if (layer) layer.remove();
    return;
  }
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'ann-eye-tint';
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:60;border-radius:inherit;';
    host.appendChild(layer);
  }
  layer.style.background = def.tint;
  layer.style.mixBlendMode = def.id === 'night' ? 'normal' : 'multiply';
}
