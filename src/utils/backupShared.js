/**
 * 数据备份（导出/导入）共享的小工具与模块清单。
 * 单独成文件：顶部快捷按钮「导入数据 / 导出数据」只需加载对应弹窗模块，
 * 不必连带解析整个设置页（settings.js）以及其它大模块，避免冷启动第一次点击卡顿。
 */
import { el } from './dom.js';

export const MODULES = [
  { key: 'kg_tasks', label: '📁 文件夹（结构）' },
  { key: 'kg_points', label: '💡 知识点（含笔记）' },
  { key: 'kg_folder_pdfs', label: '📕 文件夹里的 PDF（含文件本体）' },
  { key: 'kg_custom_outlines', label: '📋 自定义大纲（层级）' },
  { key: 'kg_outlines', label: '📋 大纲与书签' },
  { key: 'kg_tags', label: '🏷️ 全局标签' },
  { key: 'images', label: '🖼️ 图片（含笔迹/卡片内 PDF）' },
  { key: 'files', label: '📎 其它附件（DOC/ZIP）' },
  { key: 'kg_inbox', label: '📬 速记收件箱' },
  { key: 'kg_quiz', label: '🎯 刷题中心（题目/分类/记录）' },
  { key: 'kg_settings', label: '⚙️ 系统设置' },
];

export function getCustomColors() {
  return JSON.parse(localStorage.getItem('kg_export_custom_colors') || '[]');
}

// ================= 辅助：颜色管理弹窗 =================
export function showCustomColorManager(savedColors, onSave) {
  const colorInput = el('input', { type: 'color', value: '#5FA8C7', style: { width: '100%', height: '40px', cursor: 'pointer', border: 'none', borderRadius: '4px' } });
  const colorText = el('input', { type: 'text', value: '#5FA8C7', style: { flex: '1', padding: '6px', borderRadius: '4px', border: '1px solid #ccc' } });

  // 互相联动
  colorInput.oninput = (e) => { colorText.value = e.target.value; };
  colorText.oninput = (e) => { colorInput.value = e.target.value; };

  const currentColors = [...savedColors];
  const selectedColors = new Set(); // 记录选中的颜色

  const listEl = el('div', {
    style: {
      position: 'absolute',      // 绝对定位铺满外层
      top: '0', left: '0', right: '0', bottom: '0',
      display: 'flex',
      flexWrap: 'wrap',
      gap: '6px',                // 色块之间的间距
      alignItems: 'center',
      alignContent: 'center',
      padding: '0 6px',          // 左右留白
      margin: 0,
      lineHeight: '1'            // 干掉默认行高下沉
    }
  });

  const renderList = () => {
    listEl.innerHTML = '';
    if (currentColors.length === 0) {
      listEl.innerHTML = '<span style="color:#999;font-size:11px;">暂无收藏</span>';
      return;
    }
    currentColors.forEach((c) => {
      const isSelected = selectedColors.has(c);
      const cDiv = el('div', {
        style: {
          width: '16px', height: '16px', // 稍微调至 16px，视觉大小更舒服
          borderRadius: '4px',
          background: c, cursor: 'pointer',
          border: isSelected ? '2px solid var(--primary-dark)' : '1px solid rgba(0,0,0,0.15)',
          boxSizing: 'border-box',
          position: 'relative',
          transition: 'all 0.1s'
        },
        title: isSelected ? '已选中' : '点击选中/取消',
        onClick: () => {
          if (selectedColors.has(c)) selectedColors.delete(c);
          else selectedColors.add(c);
          renderList();
        }
      });

      // 选中时打的小勾
      if (isSelected) {
        cDiv.appendChild(el('span', {
          text: '✓',
          style: { position: 'absolute', top: '-5px', right: '-5px', background: 'var(--primary-dark)', color: '#fff', fontSize: '8px', borderRadius: '50%', width: '10px', height: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }
        }));
      }
      listEl.appendChild(cDiv);
    });
  };
  renderList();

  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 10005 }, onClick: (e) => { if (e.target === mask) mask.remove(); } }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '280px', padding: '12px', width: '100%' }, onPointerdown: e => e.stopPropagation() }, [

      el('h3', { text: '🎨 管理自定义颜色', style: { margin: '0 0 10px 0', fontSize: '14px' } }),

      // ================= 输入区域 =================
      el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '10px' } }, [
        el('input', {
          type: 'color',
          value: colorText.value || '#5FA8C7',
          style: { width: '24px', height: '24px', padding: '0', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', flexShrink: 0 },
          onInput: (e) => { colorText.value = e.target.value; }
        }),
        el('input', {
          type: 'text',
          value: colorText.value || '#5FA8C7',
          style: { flex: 1, height: '24px', padding: '0 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', width: '60px' }, // width固定小
          onInput: (e) => {
            if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) e.target.previousElementSibling.value = e.target.value;
          },
          onKeydown: (e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.target.nextElementSibling.click(); }
          }
        }),
        el('button', {
          class: 'btn btn-primary',
          style: { padding: '0 8px', height: '24px', fontSize: '12px', flexShrink: 0, minHeight: 'auto' }, // 高度强制 24px
          text: '添加',
          onClick: () => {
            const val = colorText.value.trim();
            if (val && !currentColors.includes(val)) {
              currentColors.push(val);
              renderList();
            }
          }
        })
      ]),

      // ================= 已收藏列表与工具栏 =================
      // 操作栏：极简字号
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } }, [
        el('div', { style: { fontSize: '11px', color: 'var(--text-2)' }, text: '已收藏（点击选中）：' }),
        el('div', { style: { display: 'flex', gap: '6px' } }, [
          el('span', {
            text: '全选', style: { fontSize: '11px', color: 'var(--primary)', cursor: 'pointer' }, onClick: () => {
              selectedColors.clear(); currentColors.forEach(c => selectedColors.add(c)); renderList();
            }
          }),
          el('span', {
            text: '非全选', style: { fontSize: '11px', color: 'var(--primary)', cursor: 'pointer' }, onClick: () => {
              selectedColors.clear(); renderList();
            }
          }),
          el('span', {
            text: '删除', style: { fontSize: '11px', color: 'var(--danger)', cursor: 'pointer' }, onClick: () => {
              if (selectedColors.size === 0) return;
              for (let i = currentColors.length - 1; i >= 0; i--) {
                if (selectedColors.has(currentColors[i])) currentColors.splice(i, 1);
              }
              selectedColors.clear(); renderList();
            }
          })
        ])
      ]),

      // 列表容器：极限压缩，固定最大高度，超出可滚动
      el('div', {
        style: {
          position: 'relative',    // 必须让外层是相对定位
          padding: '0',            // 移除内边距，全靠内层绝对定位控制
          border: '1px solid #eee',
          borderRadius: '4px',
          background: 'var(--bg)',
          height: '26px',          // 死死锁住高度，不多占一分
          overflow: 'hidden',
          boxSizing: 'border-box'
        }
      }, [
        listEl
      ]),

      // 底部按钮：紧凑
      el('div', { class: 'confirm-actions', style: { marginTop: '12px', gap: '8px' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', style: { height: '26px', padding: '0 12px', fontSize: '12px' }, onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-primary', text: '保存', style: { height: '26px', padding: '0 12px', fontSize: '12px' }, onClick: () => {
            onSave(currentColors);
            mask.remove();
          }
        })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}
