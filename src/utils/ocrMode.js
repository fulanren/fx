// src/utils/ocrMode.js
// 图片/PDF 识别模式：纯文本 / 表格 / 流程图（Mermaid 代码）。
// 选择结果记在 localStorage，卡片编辑页与富文本编辑窗口共用同一份偏好。
import { el } from './dom.js';

export const OCR_MODES = [
  { key: 'text', label: '纯文本', icon: '📝', hint: '按阅读顺序提取文字' },
  { key: 'table', label: '表格', icon: '▦', hint: '重建表格：启用 AI 视觉识别时按行列/合并单元格还原，否则按词坐标重建规则表格' },
  { key: 'flow', label: '流程图', icon: '🔀', hint: '智能区分：层级脑图出 Mermaid，交叉对应图出「原图 + 对应关系表」；未启用 AI 时按词坐标近似生成 Mermaid' },
];

const OCR_MODE_KEY = 'kg_ocr_mode';

export function readOcrMode() {
  try {
    const m = localStorage.getItem(OCR_MODE_KEY);
    return OCR_MODES.some(x => x.key === m) ? m : 'text';
  } catch (_) { return 'text'; }
}

export function saveOcrMode(mode) {
  try { localStorage.setItem(OCR_MODE_KEY, mode); } catch (_) { }
}

/** 底部「选择图片来源」面板里的识别模式切换行；选中即记住 */
export function buildOcrModePicker() {
  const current = readOcrMode();
  const row = el('div', { style: { display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap', marginBottom: '2px' } });
  row.appendChild(el('span', { style: { fontSize: '12px', color: 'var(--text-2)', alignSelf: 'center', marginRight: '2px' }, text: '识别模式' }));
  OCR_MODES.forEach(m => {
    const btn = el('button', {
      class: 'btn btn-sm ' + (m.key === current ? 'btn-primary' : 'btn-ghost'),
      text: m.icon + ' ' + m.label,
      title: m.hint,
      style: { padding: '5px 10px', fontSize: '12px', minHeight: '0' },
      onClick: () => {
        saveOcrMode(m.key);
        [...row.querySelectorAll('button')].forEach(b => { b.className = 'btn btn-sm btn-ghost'; });
        btn.className = 'btn btn-sm btn-primary';
      },
    });
    row.appendChild(btn);
  });
  return row;
}
