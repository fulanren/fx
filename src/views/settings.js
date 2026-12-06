
import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, dbPut } from '../db.js';
import { hydrateForExport } from '../utils/richimg.js';
import { toMarkdown as rtToMarkdown, toPlain as rtToPlain } from '../utils/richtext.js';

// ================= 辅助：颜色管理弹窗 =================
function showCustomColorManager(savedColors, onSave) {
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
      alignItems: 'center',      // 垂直居中
      alignContent: 'center',    // 多行时也居中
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
    el('div', { class: 'confirm-box', style: { maxWidth: '280px', padding: '12px', width: '100%' }, onPointerdown: e => e.stopPropagation() }, [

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

// ================= 辅助：获取自定义颜色 =================
function getCustomColors() {
  return JSON.parse(localStorage.getItem('kg_export_custom_colors') || '[]');
}

const MODULES = [
  { key: 'kg_tasks', label: '📁 文件夹（结构）' },
  { key: 'kg_points', label: '💡 知识点（含笔记）' },
  { key: 'kg_outlines', label: '📋 大纲与书签（PDF/DOC/ZIP 通用）' },
  { key: 'kg_tags', label: '🏷️ 全局标签' },
  { key: 'images', label: '🖼️ 图片（含笔迹）' },
  { key: 'files', label: '📁 文档附件（PDF/DOC/ZIP）' },
  { key: 'kg_inbox', label: '📬 速记收件箱' },
  { key: 'kg_settings', label: '⚙️ 系统设置' },
];

export function renderSettings() {
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '设置';
  document.getElementById('btn-back').classList.remove('hidden');

  //每次离开设置页，自动刷新一次页面以更新顶栏
  document.getElementById('btn-back').onclick = () => {
    location.reload();
  };

  // ============ 1. 外观与侧边栏 ============
  view.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('span', { text: '🎨 外观与侧边栏' })]),
    el('div', { class: 'section-body', style: { paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '16px' } }, [

      // 暗黑模式
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('span', { text: '🌙 暗黑模式', style: { fontSize: '14px', fontWeight: '500' } }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '切换主题',
          onClick: () => {
            const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
            if (isDark) {
              document.documentElement.removeAttribute('data-theme');
              localStorage.setItem('kg_theme', 'light');
              toastSuccess('已切换为浅色模式');
            } else {
              document.documentElement.setAttribute('data-theme', 'dark');
              localStorage.setItem('kg_theme', 'dark');
              toastSuccess('已切换为暗黑模式');
            }
          }
        })
      ]),

      // 分隔线
      el('div', { style: { borderTop: '1px dashed rgba(0,0,0,.1)' } }),

      // 错题本位置
      (() => {
        let config = {};
        try { config = JSON.parse(localStorage.getItem('kg_sidebar_config') || '{}'); } catch { }
        const currentPos = config.errorBookPos || 'bottom';

        return el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
          el('span', { text: '❌ 错题本在侧边栏的位置', style: { fontSize: '14px', fontWeight: '500' } }),
          el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            ['top', 'middle', 'bottom'].map(pos => el('button', {
              class: `btn btn-sm ${currentPos === pos ? 'btn-primary' : 'btn-ghost'}`,
              text: pos === 'top' ? '顶部' : pos === 'middle' ? '中部' : '底部',
              onClick: () => {
                const newConfig = { ...config, errorBookPos: pos };
                localStorage.setItem('kg_sidebar_config', JSON.stringify(newConfig));
                toastSuccess('已保存，刷新后生效');
                renderSettings(); // 重新渲染当前页以更新按钮状态
              }
            }))
          )
        ]);
      })(),

      // 倒计时位置与大小
      (() => {
        let config = {};
        try { config = JSON.parse(localStorage.getItem('kg_sidebar_config') || '{}'); } catch { }
        const currentPos = config.countdownPos || 'bottom';
        const currentSize = config.countdownSize || 'medium';

        return el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
          el('span', { text: '⏰ 倒计时在侧边栏的显示', style: { fontSize: '14px', fontWeight: '500' } }),

          // 位置
          el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            ['top', 'middle', 'bottom'].map(pos => el('button', {
              class: `btn btn-sm ${currentPos === pos ? 'btn-primary' : 'btn-ghost'}`,
              text: `位置：${pos === 'top' ? '顶部' : pos === 'middle' ? '中部' : '底部'}`,
              onClick: () => {
                const newConfig = { ...config, countdownPos: pos };
                localStorage.setItem('kg_sidebar_config', JSON.stringify(newConfig));
                toastSuccess('已保存，刷新后生效');
                renderSettings(); // 重新渲染
              }
            }))
          ),

          // 大小
          el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' } },
            ['small', 'medium', 'large'].map(size => el('button', {
              class: `btn btn-sm ${currentSize === size ? 'btn-primary' : 'btn-ghost'}`,
              text: `大小：${size === 'small' ? '小' : size === 'medium' ? '中' : '大'}`,
              onClick: () => {
                const newConfig = { ...config, countdownSize: size };
                localStorage.setItem('kg_sidebar_config', JSON.stringify(newConfig));
                toastSuccess('已保存，刷新后生效');
                renderSettings(); // 重新渲染
              }
            }))
          )
        ]);
      })()

    ])
  ]));

  // ============ 2. 数据备份与恢复 ============
  view.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('span', { text: '💾 数据备份与恢复' })]),
    el('div', { class: 'section-body', style: { paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '16px' } }, [
      el('div', { style: { fontSize: '13px', color: 'var(--text-2)', lineHeight: '1.6' } }, [
        '支持导出为各类格式。如果需要离线打印，推荐导出 PDF 或 HTML。',
      ]),
      el('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-primary', text: '📦 导出数据', onClick: () => openExportModal() }),
        el('button', { class: 'btn btn-danger', text: '📥 导入备份', style: { background: 'rgba(239,71,111,.1)', color: 'var(--danger)' }, onClick: () => openImportModal() })
      ])
    ])
  ]));

  // ============ 3. 存储用量与瘦身 ============
  let storageUsageEl = null;
  let storageProgressEl = null;

  const updateStorageUsage = async () => {
    try {
      storageUsageEl = document.getElementById('storage-usage');
      storageProgressEl = document.getElementById('storage-progress');

      if (!storageUsageEl || !storageProgressEl) return;

      if (navigator.storage && navigator.storage.persist) {
        await navigator.storage.persist();
      }

      if (navigator.storage && navigator.storage.estimate) {
        const estimate = await navigator.storage.estimate();
        const usageMB = (estimate.usage / (1024 * 1024)).toFixed(1);
        const quotaMB = (estimate.quota / (1024 * 1024)).toFixed(0);
        const percent = Math.min(100, (estimate.usage / estimate.quota) * 100).toFixed(1);

        let displayStr;
        // 检测是否在 PWA 独立模式运行
        const isPWA = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
        const modeText = isPWA ? '（独立 App 模式）' : '（普通网页模式）';

        if (Number(quotaMB) <= 10500) {
          displayStr = `已用 ${usageMB} MB / 额度上限 ${quotaMB} MB (${percent}%) ${modeText}。空间受设备余量影响。`;
        } else {
          displayStr = `已用 ${usageMB} MB / 实际额度 ${quotaMB} MB (${percent}%) ${modeText}`;
        }

        storageUsageEl.textContent = displayStr;
        storageProgressEl.style.width = `${percent}%`;
        storageProgressEl.style.background = Number(percent) > 80 ? 'var(--danger)' : 'var(--success)';
      } else {
        storageUsageEl.textContent = '当前浏览器不支持获取存储配额信息。';
      }
    } catch (e) {
      console.error('获取存储信息失败', e);
      if (storageUsageEl) storageUsageEl.textContent = '计算存储用量失败';
    }
  };

  const storageCard = el('div', { class: 'card', style: { padding: '20px', marginBottom: '16px' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '600', fontSize: '15px', marginBottom: '16px' } }, [
      (() => {
        const icon = el('span', { style: { display: 'flex' } });
        icon.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>`;
        return icon;
      })(),
      el('span', { text: '存储用量与瘦身' })
    ]),
    el('div', { style: { background: 'var(--bg)', padding: '12px 16px', borderRadius: '8px', marginBottom: '16px', border: '1px solid rgba(0,0,0,.04)' } }, [
      el('div', { id: 'storage-usage', style: { fontSize: '13px', color: 'var(--text-1)', marginBottom: '8px', fontWeight: '500' }, text: '正在计算…' }),
      el('div', { style: { width: '100%', height: '8px', background: 'rgba(0,0,0,0.06)', borderRadius: '4px', overflow: 'hidden' } }, [
        el('div', { id: 'storage-progress', style: { width: '0%', height: '100%', background: 'var(--success)', borderRadius: '4px', transition: 'width 0.3s' } })
      ])
    ]),
    el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' } }, [
      el('button', {
        class: 'btn btn-sm btn-ghost',
        style: { background: 'rgba(239,71,111,0.1)', color: 'var(--danger)', border: 'none' },
        text: '🧹 一键清理废弃图片',
        onClick: async () => {
          if (!confirm('确定要清理吗？这会删除所有未关联到任何卡片的图片和 PDF，释放大量空间。')) return;
          toastSuccess('正在扫描并清理...');
          const count = await store.cleanOrphanImages();
          toastSuccess(`清理完成！共删除了 ${count} 个废弃文件。`);
          updateStorageUsage();
        }
      }),
      el('div', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '💡 清理未关联的废弃图片、PDF，可释放大量空间' })
    ])
  ]);

  view.appendChild(storageCard);
  updateStorageUsage();

  // ============ 4. 自定义顶栏快捷按钮 ============
  view.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('span', { text: '🧩 自定义顶栏快捷按钮' })]),
    el('div', { class: 'section-body', style: { paddingTop: '12px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start' } }, [
      el('div', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '勾选需要的按钮，保存后生效。' }),

      (() => {
        //  统一使用数组格式
        let prefs = [];
        try {
          const saved = JSON.parse(localStorage.getItem('kg_topbar_prefs') || '[]');
          // 如果之前存的是对象，强行转成数组
          if (Array.isArray(saved)) {
            prefs = saved;
          } else if (typeof saved === 'object' && saved !== null) {
            prefs = Object.keys(saved).filter(k => saved[k] === true);
          }
        } catch (e) { prefs = []; }

        // 如果没有任何配置，给默认值
        if (prefs.length === 0) prefs = ['home', 'resources', 'trash', 'help', 'settings'];

        const checkboxes = [
          { id: 'theme', label: '🌙 切换主题' },
          { id: 'quickNote', label: '🌩️ 速记' },
          { id: 'review', label: '🎯 复习' },
          { id: 'search', label: '🔍 搜索' },
          { id: 'export', label: '📤 导出数据' },
          { id: 'import', label: '📥 导入数据' },
          { id: 'template', label: '📑 资料模板' },
          { id: 'importDoc', label: '📄 文档导入' },
          { id: 'home', label: '🏠 背诵首页' },
          { id: 'resources', label: '📁 资源总览' },
          { id: 'inbox', label: '📬 速记收件箱' },
          { id: 'countdown', label: '⏰ 考试倒计时' },
          { id: 'trash', label: '🗑 回收站' },
          { id: 'help', label: '❓ 帮助' },
          { id: 'settings', label: '⚙️ 设置页' },
          { id: 'backToTop', label: '🚀 回到顶部' }
        ];

        const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: '12px' } });

        checkboxes.forEach(tool => {
          const isChecked = prefs.includes(tool.id);

          const label = document.createElement('label');
          label.style.cssText = 'display: flex; align-items: center; gap: 10px; font-size: 14px; cursor: pointer; user-select: none; margin: 0; padding: 0;';
          label.innerHTML = `<input type="checkbox" class="topbar-pref-cb" value="${tool.id}" ${isChecked ? 'checked' : ''} style="width: 20px; height: 20px; accent-color: var(--primary); cursor: pointer; margin: 0; padding: 0;"> <span style="pointer-events: none;">${tool.label}</span>`;

          list.appendChild(label);
        });

        // 全选/全不选
        const selectAllRow = document.createElement('div');
        selectAllRow.style.cssText = 'display: flex; gap: 8px; margin-top: 8px;';

        const btnAll = document.createElement('button');
        btnAll.className = 'btn btn-sm btn-ghost';
        btnAll.textContent = '全选';
        btnAll.onclick = (e) => {
          e.preventDefault();
          list.querySelectorAll('input').forEach(inp => inp.checked = true);
        };

        const btnNone = document.createElement('button');
        btnNone.className = 'btn btn-sm btn-ghost';
        btnNone.textContent = '全不选';
        btnNone.onclick = (e) => {
          e.preventDefault();
          list.querySelectorAll('input').forEach(inp => inp.checked = false);
        };
        selectAllRow.appendChild(btnAll);
        selectAllRow.appendChild(btnNone);

        // 保存按钮
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn btn-primary btn-sm';
        saveBtn.textContent = '💾 保存并应用';
        saveBtn.style.cssText = 'margin-top: 16px; padding: 6px 16px; font-size: 14px; width: auto;';
        saveBtn.onclick = () => {
          //  读取勾选状态，严格保存为数组格式
          const checkedIds = [];
          list.querySelectorAll('input[type="checkbox"]').forEach(inp => {
            if (inp.checked) checkedIds.push(inp.value);
          });
          localStorage.setItem('kg_topbar_prefs', JSON.stringify(checkedIds));

          toastSuccess('已保存，正在刷新...');
          setTimeout(() => location.reload(), 500);
        };

        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'display: flex; flex-direction: column; align-items: flex-start; width: 100%;';
        wrapper.appendChild(list);
        wrapper.appendChild(selectAllRow);
        wrapper.appendChild(saveBtn);
        return wrapper;
      })()
    ])
  ]));

  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(({ usage, quota }) => {
      const percent = Math.round((usage / quota) * 100);
      const usageMB = (usage / (1024 * 1024)).toFixed(1);
      const quotaMB = (quota / (1024 * 1024)).toFixed(0);
      const elUsage = document.getElementById('storage-usage');
      if (elUsage) {
        elUsage.innerHTML = `当前已用：<b>${usageMB} MB</b> / 约 ${quotaMB} MB (${percent}%)<br><br>
        <span style="color:${percent > 80 ? 'var(--danger)' : 'var(--text-2)'}">
          ${percent > 80 ? '⚠️ 存储空间即将耗尽，建议尽快导出备份并清理不用的图片。' : '存储空间充足。'}
        </span>`;
      }
    });
  }

  // =================云同步面板 加在这里 =================
  const davSettings = JSON.parse(localStorage.getItem('kg_webdav_settings') || '{}');

  view.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('span', { text: '☁️ WebDAV 云同步' })]),
    el('div', { class: 'section-body', style: { paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' } }, [
      el('div', { style: { fontSize: '13px', color: 'var(--text-2)' } }, [
        '支持坚果云等 WebDAV 网盘，建议使用应用密码。',
      ]),

      el('div', { class: 'field' }, [
        el('label', { text: 'WebDAV 地址' }),
        el('input', { id: 'dav-url', type: 'text', placeholder: '例如 https://dav.jianguoyun.com/dav/', value: davSettings.url || '' })
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: '账号 / 邮箱' }),
        el('input', { id: 'dav-user', type: 'text', placeholder: '你的账号', value: davSettings.user || '' })
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: '应用密码' }),
        el('input', { id: 'dav-pass', type: 'password', placeholder: '生成的第三方应用密码', value: davSettings.pass || '' })
      ]),

      //在按钮组的上面加自动同步勾选框
      el('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer', marginTop: '4px' } }, [
        el('input', {
          type: 'checkbox',
          checked: localStorage.getItem('kg_webdav_autosync') === '1',
          onChange: (e) => {
            localStorage.setItem('kg_webdav_autosync', e.target.checked ? '1' : '0');
            toastSuccess(e.target.checked ? '已开启自动同步' : '已关闭自动同步');
          }
        }),
        el('span', { text: '开启后台自动同步（仅在应用关闭/切换时上传）' })
      ]),

      el('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } }, [
        el('button', {
          class: 'btn btn-ghost btn-sm', text: '保存配置', onClick: () => {
            const url = document.getElementById('dav-url').value.trim();
            const user = document.getElementById('dav-user').value.trim();
            const pass = document.getElementById('dav-pass').value.trim();
            localStorage.setItem('kg_webdav_settings', JSON.stringify({ url, user, pass }));
            toastSuccess('配置已保存');
          }
        }),
        el('button', { class: 'btn btn-primary btn-sm', text: '⬆️ 上传备份', onClick: () => syncWebDAV('upload') }),
        el('button', { class: 'btn btn-danger btn-sm', text: '⬇️ 下载覆盖', onClick: () => syncWebDAV('download') }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          text: '🛡️ 恢复安全快照',
          style: { color: 'var(--primary-dark)' },
          onClick: async () => {
            const safety = localStorage.getItem('kg_sync_safety_backup');
            if (!safety) { toastError('没有找到可用的安全快照'); return; }

            let data;
            try {
              data = JSON.parse(safety);
            } catch (e) {
              toastError('安全快照已损坏，无法恢复');
              return;
            }

            // 快照可能有两种形态：① 字符串（旧版 upload 存的）② 对象（新版存）
            const pick = (v) => {
              if (v == null) return null;
              if (typeof v === 'string') {
                try { return JSON.parse(v); } catch { return null; }
              }
              return v;
            };
            const tasks = pick(data.kg_tasks) || [];
            const chapters = pick(data.kg_chapters) || [];
            const points = pick(data.kg_points) || [];

            if (!confirm(`⚠️ 确定要恢复到上次上传前的状态吗？\n\n快照包含：\n· 任务 ${tasks.length} 个\n· 章节 ${chapters.length} 个\n· 知识点 ${points.length} 个\n\n（大纲/书签/胶带/纸张不在快照内，不会被改动）`)) return;

            // 覆盖前先把“当前状态”再存一份，防止恢复错也回不去
            const currentBackup = {
              kg_tasks: localStorage.getItem('kg_tasks') || '[]',
              kg_chapters: localStorage.getItem('kg_chapters') || '[]',
              kg_points: localStorage.getItem('kg_points') || '[]',
              kg_inbox: localStorage.getItem('kg_inbox') || '[]',
              kg_settings: localStorage.getItem('kg_settings') || '{}',
              savedAt: new Date().toISOString(),
            };
            localStorage.setItem('kg_pre_restore_backup', JSON.stringify(currentBackup));

            window.__importing = true;
            try {
              // 补 format 兜底（幂等，老快照也能安全恢复）
              points.forEach(p => {
                if (p.contentFormat === undefined) {
                  const s = String(p.content || '');
                  p.contentFormat = s.includes('<') ? 'html' : 'text';
                }
                if (p.explanationFormat === undefined) {
                  const s = String(p.explanation || '').trim();
                  p.explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
                }
                if (p.outline === undefined) p.outline = null;
              });

              localStorage.setItem('kg_tasks', JSON.stringify(tasks));
              localStorage.setItem('kg_chapters', JSON.stringify(chapters));
              localStorage.setItem('kg_points', JSON.stringify(points));

              toastSuccess('已恢复安全快照，即将刷新…');
              setTimeout(() => window.location.reload(), 1000);
            } catch (e) {
              console.error(e);
              toastError('恢复失败：' + e.message);
            } finally {
              window.__importing = false;
            }
          }
        }),
      ])
    ])
  ]));
}

// ============ WebDAV 同步核心逻辑 ============
async function syncWebDAV(action) {
  const settings = JSON.parse(localStorage.getItem('kg_webdav_settings') || '{}');
  if (!settings.url || !settings.user || !settings.pass) {
    toastError('请先填写并保存 WebDAV 账号信息');
    return;
  }

  const auth = 'Basic ' + btoa(`${settings.user}:${settings.pass}`);
  const baseUrl = settings.url.endsWith('/') ? settings.url : settings.url + '/';
  const fileName = '资料复习系统_云端备份.json';
  const fileUrl = baseUrl + fileName;

  if (action === 'upload') {
    toastSuccess('正在打包并上传云端...');
    try {
      //在上传前，先在本地备份一份当前的状态
      const currentBackup = {
        kg_tasks: localStorage.getItem('kg_tasks') || '[]',
        kg_chapters: localStorage.getItem('kg_chapters') || '[]',
        kg_points: localStorage.getItem('kg_points') || '[]',
      };
      localStorage.setItem('kg_sync_safety_backup', JSON.stringify(currentBackup));

      const backupData = {
        version: 1,
        timestamp: Date.now(),
        data: {
          kg_tasks: JSON.parse(localStorage.getItem('kg_tasks') || '[]'),
          kg_chapters: JSON.parse(localStorage.getItem('kg_chapters') || '[]'),
          kg_points: JSON.parse(localStorage.getItem('kg_points') || '[]'),
          kg_inbox: JSON.parse(localStorage.getItem('kg_inbox') || '[]'),
          kg_settings: JSON.parse(localStorage.getItem('kg_settings') || '{}'),
        }
      };

      const res = await fetch(fileUrl, {
        method: 'PUT',
        headers: {
          'Authorization': auth,
          'Content-Type': 'application/json;charset=utf-8'
        },
        body: JSON.stringify(backupData, null, 2)
      });

      if (res.ok || res.status === 201 || res.status === 204) {
        toastSuccess('✅ 云同步成功！');
      } else {
        toastError(`上传失败，状态码: ${res.status}。请检查账号或目录权限。`);
      }
    } catch (err) {
      console.error(err);
      toastError('上传失败，可能是跨域(CORS)限制或网络断开。');
    }
  }

  else if (action === 'download') {
    toastSuccess('正在获取云端信息...');
    try {
      const res = await fetch(fileUrl, {
        method: 'GET',
        headers: { 'Authorization': auth }
      });

      if (!res.ok) {
        if (res.status === 404) toastError('云端暂无备份文件，请先点击上传。');
        else toastError(`下载失败，状态码: ${res.status}`);
        return;
      }

      const backupData = await res.json();
      if (!backupData.data || !backupData.data.kg_tasks) {
        toastError('云端数据格式错误');
        return;
      }

      const cloudTasks = backupData.data.kg_tasks || [];
      const cloudChapters = backupData.data.kg_chapters || [];
      const cloudPoints = backupData.data.kg_points || [];
      const cloudInbox = backupData.data.kg_inbox || [];
      const cloudSettings = backupData.data.kg_settings || {};

      const cloudTime = new Date(backupData.timestamp || Date.now()).toLocaleString();
      const localPointCount = JSON.parse(localStorage.getItem('kg_points') || '[]').length;

      if (!confirm(`⚠️ 发现云端备份：\n时间：${cloudTime}\n云端知识点：${cloudPoints.length} 个\n本地知识点：${localPointCount} 个\n\n确定要覆盖本地数据吗？（此操作不可逆，但覆盖前会自动生成一份本地安全快照）`)) {
        return;
      }

      // ============ 覆盖前：自动生成安全快照（含大纲/胶带/纸张/文字）============
      const safeSnapshot = {
        kg_tasks: localStorage.getItem('kg_tasks') || '[]',
        kg_chapters: localStorage.getItem('kg_chapters') || '[]',
        kg_points: localStorage.getItem('kg_points') || '[]',
        kg_inbox: localStorage.getItem('kg_inbox') || '[]',
        kg_settings: localStorage.getItem('kg_settings') || '{}',
        savedAt: new Date().toISOString(),
      };
      // 把 kg_outline_* / kg_outline_bookmarks_* / kg_tape_* / kg_paper_* / kg_text_* 一起塞进快照
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith('kg_outline_') || k.startsWith('kg_pdf_outline_') ||
          k.startsWith('kg_outline_bookmarks_') || k.startsWith('kg_pdf_bookmarks_') ||
          k.startsWith('kg_tape_') || k.startsWith('kg_paper_') || k.startsWith('kg_text_')) {
          try { safeSnapshot[k] = localStorage.getItem(k); } catch (_) { }
        }
      }
      localStorage.setItem('kg_pre_cloud_overwrite_backup', JSON.stringify(safeSnapshot));

      // ============ 开始覆盖 ============
      window.__importing = true;
      try {
        // 1. 补 format 兜底（幂等，老云端数据也能安全覆盖）
        cloudPoints.forEach(p => {
          if (p.contentFormat === undefined) {
            const s = String(p.content || '');
            p.contentFormat = s.includes('<') ? 'html' : 'text';
          }
          if (p.explanationFormat === undefined) {
            const s = String(p.explanation || '').trim();
            p.explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
          }
          if (p.outline === undefined) p.outline = null;
        });

        // 2. 写库
        localStorage.setItem('kg_tasks', JSON.stringify(cloudTasks));
        localStorage.setItem('kg_chapters', JSON.stringify(cloudChapters));
        localStorage.setItem('kg_points', JSON.stringify(cloudPoints));
        localStorage.setItem('kg_inbox', JSON.stringify(cloudInbox));
        localStorage.setItem('kg_settings', JSON.stringify(cloudSettings));

        // 3. 大纲孤儿检测：云端没带大纲，本地大纲的 fileId 若在云端 pdfFiles 里找不到，提示用户
        const cloudPdfIds = new Set();
        cloudPoints.forEach(p => (p.pdfFiles || []).forEach(f => { if (f.id) cloudPdfIds.add(f.id); }));
        const orphanOutlines = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          const m = k.match(/^kg_outline_(.+)$/) || k.match(/^kg_pdf_outline_(.+)$/);
          if (m && !cloudPdfIds.has(m[1])) orphanOutlines.push(m[1]);
        }
        if (orphanOutlines.length > 0) {
          console.warn('[云同步] 以下大纲可能成为孤儿（云端无对应 PDF）：', orphanOutlines);
          toastError(`注意：${orphanOutlines.length} 个大纲在云端找不到对应文件，已保留但可能失效`);
        }

        toastSuccess('✅ 云端数据已覆盖本地，即将刷新…');
        setTimeout(() => window.location.reload(), 1500);
      } catch (e) {
        console.error(e);
        toastError('覆盖失败：' + e.message);
      } finally {
        window.__importing = false;
      }
    } catch (err) {
      console.error(err);
      toastError('下载失败，可能是跨域(CORS)限制或网络断开。');
    }
  }
}

// ============ 导出弹窗============
export function openExportModal(defaultTaskId = null, defaultChapterId = null) {
  let currentFormat = 'zip';
  let onlyError = false;
  let includeImagesInDoc = false;
  let imageExportVersion = 'all';

  // 提前声明样式状态对象，供 IIFE 和 doExport 共享
  const exportStylesState = {
    theme: 'macaron',
    density: 'normal',
    size: 'medium',
    color: '#5FA8C7'
  };

  const selectedModules = new Set(MODULES.map(m => m.key));
  const selectedTaskIds = new Set(defaultTaskId ? [defaultTaskId] : []);
  const selectedChapterIds = new Set(defaultChapterId ? [defaultChapterId] : []);
  const selectedPointIds = new Set();

  const tasks = store.getTasks();
  const taskListEl = el('div', { style: { maxHeight: '200px', overflowY: 'auto' } });
  const imgCheckboxWrap = el('label', { style: { display: 'none', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', marginBottom: '12px', padding: '8px', background: 'rgba(142,202,230,.08)', borderRadius: '6px' } }, [
    el('input', { type: 'checkbox', checked: includeImagesInDoc, onChange: (e) => { includeImagesInDoc = e.target.checked; } }),
    el('span', { text: '📸 在文档中嵌入解释图片', style: { color: 'var(--primary-dark)', fontWeight: '600' } })
  ]);

  const sizeWarningEl = el('div', { style: { display: 'none', fontSize: '12px', color: 'var(--danger)', marginTop: '8px', fontWeight: 'bold' } });

  // 导出提示框变量
  const exportTip = el('div', {
    style: {
      display: 'none', padding: '8px 10px', marginBottom: '8px', background: 'rgba(142, 202, 230, 0.15)',
      border: '1px solid var(--primary)', borderRadius: '6px', fontSize: '12px', color: 'var(--primary-dark)', lineHeight: '1.4'
    }
  });
  imgCheckboxWrap.appendChild(sizeWarningEl);

  // 选择导出图片的版本
  const imgVersionWrap = el('div', { style: { display: 'none', marginBottom: '8px', padding: '8px', background: 'var(--bg)', borderRadius: '6px' } }, [
    el('div', { style: { fontSize: '12px', fontWeight: '600', marginBottom: '6px' }, text: '图片导出格式' }),
    el('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, [
      ...[
        { val: 'all', label: '全部保留' },
        { val: 'annotated', label: '仅笔迹图' },
        { val: 'original', label: '仅原图' }
      ].map(opt => el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer', color: 'var(--text-2)' } }, [
        el('input', {
          type: 'radio', name: 'imgVersion', value: opt.val, checked: imageExportVersion === opt.val,
          style: { margin: 0, width: '14px', height: '14px' },
          onChange: () => { imageExportVersion = opt.val; }
        }),
        el('span', { text: opt.label })
      ]))
    ])
  ]);

  async function checkStorageSize() {
    if (!selectedModules.has('images')) {
      sizeWarningEl.style.display = 'none';
      return;
    }
    try {
      // 简单估算：遍历所有选中的知识点图片
      let totalSize = 0;
      // 把 store.getAllPoints() 改成安全的读取方式
      const allPoints = store.getPoints ? store.getPoints() : JSON.parse(localStorage.getItem('kg_points') || '[]');
      for (const p of allPoints) {
        for (const id of (p.imageIds || [])) {
          const dbGet = window.dbGet || (async () => null); // 确保有 dbGet
          const rec = await dbGet('images', id);
          if (rec && rec.originalBlob) totalSize += rec.originalBlob.size;
        }
      }
      const sizeMB = (totalSize / (1024 * 1024)).toFixed(1);
      if (sizeMB > 50) {
        sizeWarningEl.textContent = `⚠️ 包含图片体积约 ${sizeMB} MB，建议在电脑端操作以防卡顿。`;
        sizeWarningEl.style.display = 'block';
      } else {
        sizeWarningEl.style.display = 'none';
      }
    } catch (e) { console.warn('容量计算失败', e); }
  }

  function renderOnlyError() {
    // 强制刷新错题勾选框的 UI（通过重新生成整个弹窗太慢，这里只更新局部文字）
    const elCheck = document.querySelector('span:has(> span:contains("🔥 仅导出"))');
    // 上面这句选择器可能不兼容，我们用最简单的方法：重绘整个范围区域（利用闭包）
  }

  // 展开/折叠状态（跨重绘保留），顶层默认收起
  const expandedIds = new Set(store.getTasks().map(f => f.id)); // 默认展开，子文件夹卡片直接可见
  let dataModulesExpanded = true; // 数据模块列表折叠状态（默认展开）

  // 临时记录哪些文件夹被展开了
  const expandedFolders = new Set();
  let allCardsCache = [];

  // 联动勾选函数（选父级自动全选子级和卡片）
  const toggleTaskRecursive = (taskId, isChecked) => {
    const allTasks = store.getTasks();
    const allPoints = store.getPoints();

    // 1. 处理自己
    if (isChecked) selectedTaskIds.add(taskId);
    else selectedTaskIds.delete(taskId);

    // 2. 递归处理所有子孙文件夹和卡片
    const processChildren = (parentId) => {
      const childTasks = allTasks.filter(t => t.parentId === parentId);
      childTasks.forEach(t => {
        if (isChecked) selectedTaskIds.add(t.id);
        else selectedTaskIds.delete(t.id);
        processChildren(t.id);
      });

      const childCards = allPoints.filter(p => (p.taskId === parentId || p.chapterId === parentId) && !p.deletedAt);
      childCards.forEach(p => {
        if (isChecked) selectedPointIds.add(p.id);
        else selectedPointIds.delete(p.id);
      });
    };
    processChildren(taskId);
  };

  const renderTaskTree = () => {
    taskListEl.innerHTML = '';

    const allTasks = store.getTasks ? store.getTasks() : [];
    const allPoints = store.getPoints ? store.getPoints() : [];

    if (allTasks.length === 0) {
      taskListEl.appendChild(el('div', { text: '暂无文件夹', style: { fontSize: '12px', color: '#999', padding: '8px' } }));
      return;
    }

    // 递归渲染节点
    const renderNode = (node, level = 0, isLast = false) => {
      const isExpanded = expandedFolders.has(node.id);
      const isChecked = selectedTaskIds.has(node.id);

      const childCards = allPoints.filter(p => (p.taskId === node.id || p.chapterId === node.id) && !p.deletedAt);
      const subTasks = allTasks.filter(t => t.parentId === node.id);
      const hasChildren = childCards.length > 0 || subTasks.length > 0;

      // 目录树的每一层缩进用 paddingLeft + 虚线边框实现
      const wrap = el('div', {
        style: {
          position: 'relative',
          paddingLeft: level > 0 ? '16px' : '0',
          marginBottom: '2px'
        }
      });

      // 如果处于子级，画一根向下的虚线引导线
      if (level > 0) {
        wrap.style.borderLeft = '1px dashed rgba(0,0,0,0.15)';
        wrap.style.marginLeft = '8px';
      }

      // 1. 文件夹行
      const headRow = el('div', {
        style: {
          display: 'flex', alignItems: 'center', padding: '4px 0', gap: '6px',
          position: 'relative'
        }
      }, [
        // 如果处于子级，在左侧画一根短的横向连接线
        level > 0 ? el('div', { style: { position: 'absolute', left: '-16px', top: '50%', width: '16px', height: '1px', borderTop: '1px dashed rgba(0,0,0,0.15)' } }) : null,

        // 展开/收起箭头
        el('span', {
          text: hasChildren ? (isExpanded ? '▾' : '▸') : '·',
          style: { width: '14px', cursor: hasChildren ? 'pointer' : 'default', color: '#666', fontSize: '11px', display: 'flex', justifyContent: 'center', userSelect: 'none' },
          onClick: (e) => {
            e.stopPropagation();
            if (!hasChildren) return;
            if (isExpanded) expandedFolders.delete(node.id);
            else expandedFolders.add(node.id);
            renderTaskTree();
          }
        }),
        // 勾选框
        el('input', {
          type: 'checkbox',
          checked: isChecked,
          style: { margin: 0, cursor: 'pointer' },
          onChange: (e) => {
            e.stopPropagation();
            // 调用联动勾选函数
            toggleTaskRecursive(node.id, e.target.checked);
            if (e.target.checked && hasChildren) expandedFolders.add(node.id);
            renderTaskTree();
          }
        }),
        // 文件夹名称
        el('span', {
          text: `📁 ${node.name || '未命名'}`,
          style: { fontSize: '13px', fontWeight: '600', cursor: 'pointer', flex: '1', userSelect: 'none' },
          onClick: () => {
            if (hasChildren) {
              if (isExpanded) expandedFolders.delete(node.id);
              else expandedFolders.add(node.id);
              renderTaskTree();
            }
          }
        }),
        // 卡片数量统计
        el('span', { text: `${childCards.length} 张卡片`, style: { fontSize: '11px', color: '#999', flexShrink: 0 } })
      ]);
      wrap.appendChild(headRow);

      // 2. 展开后的子文件夹和卡片
      if (isExpanded) {
        // 渲染子文件夹
        subTasks.forEach((sub, idx) => {
          wrap.appendChild(renderNode(sub, level + 1, idx === subTasks.length - 1 && childCards.length === 0));
        });

        // 渲染卡片（带缩进和勾选框）
        childCards.forEach((card, idx) => {
          const cardChecked = selectedPointIds.has(card.id);
          const cardPlainText = card.content ? card.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';

          wrap.appendChild(el('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '6px',
              padding: '4px 0',
              position: 'relative',
              borderLeft: '1px dashed rgba(0,0,0,0.15)', // 继续往下画虚线
              marginLeft: '8px',
              paddingLeft: '16px'
            }
          }, [
            // 卡片左侧的横向连接线
            el('div', { style: { position: 'absolute', left: 0, top: '50%', width: '16px', height: '1px', borderTop: '1px dashed rgba(0,0,0,0.15)' } }),

            el('input', {
              type: 'checkbox',
              checked: cardChecked,
              style: { margin: 0, cursor: 'pointer' },
              onChange: (e) => {
                e.stopPropagation();
                if (e.target.checked) selectedPointIds.add(card.id);
                else selectedPointIds.delete(card.id);
              }
            }),
            el('span', {
              text: `💡 ${cardPlainText}`,
              style: { fontSize: '12px', color: 'var(--text-2)', flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
            })
          ]));
        });
      }

      return wrap;
    };

    // 渲染根文件夹
    const roots = allTasks.filter(t => !t.parentId || !allTasks.some(x => x.id === t.parentId));
    roots.forEach(root => taskListEl.appendChild(renderNode(root, 0)));

    // 渲染无归属 / 幽灵 taskId 的卡片 
    const taskIdSet = new Set(allTasks.map(t => t.id));
    const orphanCards = allPoints.filter(p => !p.deletedAt && (!p.taskId || !taskIdSet.has(p.taskId)));
    if (orphanCards.length > 0) {
      const orphanWrap = el('div', { style: { marginTop: '8px', borderTop: '1px dashed rgba(0,0,0,0.1)', paddingTop: '6px' } });
      orphanWrap.appendChild(el('div', {
        style: { fontSize: '12px', fontWeight: '600', color: 'var(--danger)', padding: '4px 0' },
        text: `⚠️ 无归属卡片 (${orphanCards.length} 张，taskId 指向已不存在的文件夹)`
      }));
      orphanCards.forEach(card => {
        const cardPlainText = card.content ? card.content.replace(/<[^>]+>/g, '').trim().substring(0, 30) : '无内容';
        orphanWrap.appendChild(el('label', {
          style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 0 3px 16px', fontSize: '12px', cursor: 'pointer' }
        }, [
          el('input', {
            type: 'checkbox',
            checked: selectedPointIds.has(card.id),
            style: { margin: 0, cursor: 'pointer' },
            onChange: (e) => {
              if (e.target.checked) selectedPointIds.add(card.id);
              else selectedPointIds.delete(card.id);
            }
          }),
          el('span', { text: `💡 ${cardPlainText}`, style: { color: 'var(--text-2)' } })
        ]));
      });
      taskListEl.appendChild(orphanWrap);
    }


  };

  // 初次渲染
  renderTaskTree();

  const moduleCheckboxes = {};
  function updateModuleStatus() {
    const isZip = currentFormat === 'zip';
    const isDoc = ['pdf', 'html', 'docx'].includes(currentFormat);

    imgCheckboxWrap.style.display = isDoc ? 'flex' : 'none';
    imgVersionWrap.style.display = (isZip && selectedModules.has('images')) ? 'block' : 'none';

    MODULES.forEach(m => {
      const cb = moduleCheckboxes[m.key];
      if (!cb) return;
      if (!isZip && (m.key === 'images' || m.key === 'pdfs' || m.key === 'kg_settings' || m.key === 'kg_inbox')) {
        cb.disabled = true;
        cb.checked = false;
        selectedModules.delete(m.key);
        cb.parentElement.style.opacity = '0.5';
      } else {
        cb.disabled = false;
        cb.checked = selectedModules.has(m.key);
        cb.parentElement.style.opacity = '1';
      }
    });
    checkStorageSize();

    //动态更新导出提示文字
    if (currentFormat === 'zip') {
      const hasImg = selectedModules.has('images');
      const hasPdf = selectedModules.has('pdfs');
      let fileTypes = [];
      if (hasImg) fileTypes.push('🖼️图片');
      if (hasPdf) fileTypes.push('📁PDF');

      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>ZIP 完整包</b>包含：<br>` +
        `• <b>数据</b>：任务、知识点及复习进度<br>` +
        (fileTypes.length > 0 ? `• <b>附件</b>：${fileTypes.join('、')}<br>` : '') +
        `• <b>打印版</b>：一份精美的 HTML 复习书`;
    } else if (currentFormat === 'json') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>JSON 数据</b> 仅包含纯文本结构与复习进度，<b>不包含图片和 PDF</b>。适用于轻量备份。`;
    } else if (currentFormat === 'markdown') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>Markdown</b> 将按章节生成带文字的 .md 文件，<b>不包含图片和 PDF</b>。适合导入 Obsidian 等软件。`;
    } else if (currentFormat === 'txt') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>纯文本 TXT</b> 仅包含文字内容，没有任何格式和图片。`;
    } else if (currentFormat === 'html') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>网页 HTML</b> 将生成单文件网页，<b>包含所有嵌入的图片</b>。可直接在浏览器阅读或打印为 PDF。`;
    } else if (currentFormat === 'docx') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>Word 文档</b> 将生成可编辑的 .docx 文件，<b>包含所有文字和图片</b>。适合在电脑上二次编辑。`;
    } else if (currentFormat === 'pdf') {
      exportTip.style.display = 'block';
      exportTip.innerHTML = `💡 <b>打印 PDF</b> 将唤起系统打印窗口。保存后即为带图 PDF，图片独占一页，中文完全清晰。`;
    } else {
      exportTip.style.display = 'none';
    }
  }

  // 2. 全选/反选阻止事件冒泡
  const toggleAllModules = (e) => {
    e.preventDefault();
    e.stopPropagation(); // 阻止 details 折叠
    const allChecked = MODULES.every(m => selectedModules.has(m.key) || moduleCheckboxes[m.key]?.disabled);
    MODULES.forEach(m => {
      if (moduleCheckboxes[m.key] && !moduleCheckboxes[m.key].disabled) {
        if (allChecked) selectedModules.delete(m.key);
        else selectedModules.add(m.key);
        moduleCheckboxes[m.key].checked = !allChecked;
      }
    });
  };

  const toggleAllScope = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const allChecked = tasks.every(t => selectedTaskIds.has(t.id));
    tasks.forEach(t => {
      if (allChecked) {
        selectedTaskIds.delete(t.id);
      } else {
        selectedTaskIds.add(t.id);
      }
    });
    renderTaskTree(); // 强制刷新 DOM
  };

  const mask = el('div', {
    class: 'confirm-mask',
    style: { zIndex: 9999 },
    onClick: (e) => {
      if (e.target === mask) mask.remove();
    }
  }, [
    el('div', {
      class: 'confirm-box',
      style: { maxWidth: '520px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
      onPointerdown: (e) => e.stopPropagation()
    }, [
      el('h3', { text: '📦 导出数据', style: { margin: '0 0 12px 0', flexShrink: '0', paddingLeft: '8px' } }),

      // 提示语
      el('div', {
        style: { margin: '0 10px 8px', padding: '8px', background: 'rgba(255, 209, 102, 0.15)', border: '1px solid rgba(255, 209, 102, 0.5)', borderRadius: '6px', fontSize: '12px', color: '#B47D00', lineHeight: '1.4' }
      }, [
        el('strong', { text: '💡 提示：' }),
        el('span', { text: '如果需要更好适配该网页排版等，请务必选择「ZIP 完整包」，并勾选「图片」与「PDF」。' }),
        el('br'),
        el('span', { text: '其他格式（如 JSON/TXT）仅包含文字，导入后将无法还原图片和 PDF。' })
      ]),

      // 导出样式设置面板（全新升级版）
      (() => {
        // 恢复上次设置（记忆）
        const mem = JSON.parse(localStorage.getItem('kg_export_style_memory') || '{}');
        let exportTheme = mem.theme || 'macaron';
        let exportDensity = mem.density || 'normal';
        let exportSize = mem.size || 'medium';
        let exportColor = mem.color || '#5FA8C7';

        let isExpanded = false; // 默认收起

        const panelBody = el('div', { style: { display: 'none', marginTop: '10px' } });
        const arrowIcon = el('span', { text: '▸', style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px', transition: 'transform 0.2s' } });

        const stylePanel = el('div', { style: { margin: '0 10px 8px', padding: '8px 10px', background: 'rgba(0,0,0,0.02)', borderRadius: '6px', border: '1px solid rgba(0,0,0,0.05)' } }, [

          // 头部：标题 + 展开按钮
          el('div', {
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' },
            onClick: () => {
              isExpanded = !isExpanded;
              panelBody.style.display = isExpanded ? 'block' : 'none';
              arrowIcon.style.transform = isExpanded ? 'rotate(90deg)' : 'rotate(0deg)';
            }
          }, [
            el('div', { style: { fontWeight: '600', fontSize: '13px', display: 'flex', alignItems: 'center' } }, [
              arrowIcon,
              el('span', { text: '🎨 导出样式设置' })
            ])
          ]),

          panelBody
        ]);

        // 将内容放入 Body，减小间距
        panelBody.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [

          // 1. 颜色选择
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '主题色:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            ...(() => {
              const preset = ['#5FA8C7', '#EF476F', '#06D6A0', '#FFD166', '#8338EC'];
              const macaronNew = ['#FF9F1C', '#9D4EDD', '#F15BB5']; // 3个马卡龙色
              const customs = getCustomColors();
              return [...preset, ...macaronNew, ...customs].map(c =>
                el('div', {
                  style: { width: '16px', height: '16px', borderRadius: '50%', background: c, cursor: 'pointer', border: exportColor === c ? '2px solid #000' : '1px solid transparent', transition: 'all 0.1s', boxSizing: 'border-box' },
                  onClick: (e) => {
                    exportColor = c;
                    const parent = e.target.parentElement;
                    parent.querySelectorAll('div').forEach(div => div.style.border = '1px solid transparent');
                    e.target.style.border = '2px solid #000';
                    syncState();
                  }
                })
              );
            })(),
            // 管理收藏按钮
            el('div', {
              style: { width: '16px', height: '16px', borderRadius: '50%', background: '#f0f0f0', border: '1px dashed #999', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '10px', color: '#666' },
              title: '管理自定义颜色',
              text: '+',
              onClick: (e) => {
                e.stopPropagation();
                showCustomColorManager(getCustomColors(), (newColors) => {
                  localStorage.setItem('kg_export_custom_colors', JSON.stringify(newColors));

                  // 直接关闭当前弹窗，重新打开以刷新颜色列表
                  mask.remove();
                  openExportModal(defaultTaskId, defaultChapterId);
                });
              }
            })
          ]),

          // 2. 样式选择
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '样式:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none' },
              onChange: (e) => { exportTheme = e.target.value; syncState(); }
            }, [
              el('option', { value: 'macaron', text: '🍬 马卡龙卡片', selected: exportTheme === 'macaron' }),
              el('option', { value: 'classic', text: '📄 经典白纸', selected: exportTheme === 'classic' }),
              el('option', { value: 'dark', text: '🌙 极客暗黑', selected: exportTheme === 'dark' }),
              el('option', { value: 'cream', text: '☕ 护眼牛皮纸', selected: exportTheme === 'cream' }),
              el('option', { value: 'grid', text: '📐 方格手账风', selected: exportTheme === 'grid' }),
              el('option', { value: 'minimal', text: '🍃 极简绿意', selected: exportTheme === 'minimal' })
            ])
          ]),

          // 3. 紧凑度 (文字塞满版)
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '紧凑度:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', textOverflow: 'ellipsis' },
              onChange: (e) => { exportDensity = e.target.value; if (e.target.nextElementSibling) e.target.nextElementSibling.value = ''; syncState(); }
            }, [
              el('option', { value: 'compact', text: '📦 紧凑排版 8px (留白极少，极省纸)', selected: exportDensity === 'compact' }),
              el('option', { value: 'normal', text: '📏 适中排版 12px (默认，视觉舒适)', selected: exportDensity === 'normal' }),
              el('option', { value: 'loose', text: '🍃 宽松排版 20px (留白多，方便做笔记)', selected: exportDensity === 'loose' }),
              el('option', { value: 'custom', text: '⚙️ 自定义(输入)', selected: exportDensity === 'custom' })
            ]),
            el('input', {
              type: 'number', placeholder: 'px', min: '0', max: '100',
              value: typeof exportDensity === 'number' ? exportDensity : '',
              style: { width: '45px', padding: '2px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', textAlign: 'center' },
              onChange: (e) => { const val = parseInt(e.target.value); if (!isNaN(val)) { exportDensity = val; syncState(); } else { e.target.value = ''; } }
            })
          ]),

          // 4. 字体大小 (文字塞满版)
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('span', { text: '字体大小:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('select', {
              style: { flex: 1, padding: '2px 6px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', outline: 'none', textOverflow: 'ellipsis' },
              onChange: (e) => { exportSize = e.target.value; if (e.target.nextElementSibling) e.target.nextElementSibling.value = ''; syncState(); }
            }, [
              el('option', { value: 'small', text: '小号 12px (适合平板，一页多看)', selected: exportSize === 'small' }),
              el('option', { value: 'medium', text: '中号 14px (默认，标准阅读大小)', selected: exportSize === 'medium' }),
              el('option', { value: 'large', text: '大号 16px (适合打印，护眼)', selected: exportSize === 'large' }),
              el('option', { value: 'custom', text: '⚙️ 自定义(输入)', selected: exportSize === 'custom' })
            ]),
            el('input', {
              type: 'number', placeholder: 'px', min: '10', max: '50',
              value: typeof exportSize === 'number' ? exportSize : '',
              style: { width: '45px', padding: '2px', borderRadius: '4px', border: '1px solid #ccc', fontSize: '12px', textAlign: 'center' },
              onChange: (e) => { const val = parseInt(e.target.value); if (!isNaN(val)) { exportSize = val; syncState(); } else { e.target.value = ''; } }
            })
          ]),

          // 5. 实时预览与编辑
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' } }, [
            el('span', { text: '效果预览:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),
            el('button', {
              class: 'btn btn-ghost',
              style: { height: '24px', padding: '0 10px', fontSize: '12px', border: '1px solid #ccc', minHeight: '0', color: 'var(--primary-dark)', background: 'rgba(142,202,230,0.1)' },
              text: '👁️ 预览并编辑效果',
              onClick: () => {
                // 临时关闭导出弹窗，防止层级遮挡
                mask.style.display = 'none';
                showHtmlPreviewModal(exportStylesState);
              }
            })
          ])
        ]));

        // 状态同步与记忆引擎
        const syncState = () => {
          exportStylesState.theme = exportTheme;
          exportStylesState.density = exportDensity;
          exportStylesState.size = exportSize;
          exportStylesState.color = exportColor;
          // 写入本地记忆
          localStorage.setItem('kg_export_style_memory', JSON.stringify(exportStylesState));
        };

        // 首次初始化执行一次同步
        syncState();

        return stylePanel;
      })(),

      //只有一个滚动容器
      el('div', {
        style: { flex: '1', overflowY: 'auto', padding: '4px 10px 10px 8px', display: 'flex', flexDirection: 'column', gap: '8px' }
      }, [

        // 1. 格式
        el('div', { class: 'section', style: { border: '1px solid rgba(0,0,0,.1)', boxShadow: 'none', flexShrink: '0' } }, [
          el('div', { class: 'section-body', style: { padding: '10px' } }, [
            exportTip, //动态提示框插在这里
            el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px' }, text: '1. 导出格式' }),
            el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' } },
              [
                ['zip', '📦 ZIP 完整包'], ['json', '📄 JSON 数据'], ['markdown', '📝 Markdown'],
                ['txt', '📑 纯文本 TXT'], ['html', '🌐 网页 HTML'], ['pdf', '🖨️ 打印 PDF'],
                ['docx', '📝 Word 文档（doc）']
              ].map(([fmt, label]) => el('label', { style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '12px', color: 'var(--text-1)' } }, [
                el('input', {
                  type: 'radio', name: 'exportFmt', value: fmt, checked: currentFormat === fmt,
                  style: { margin: 0, width: '14px', height: '14px' }, // 缩小单选框
                  onChange: (e) => {
                    if (e.target.checked) {
                      currentFormat = fmt;
                      updateModuleStatus();
                    }
                  }
                }),
                el('span', { text: label })
              ]))
            )
          ])
        ]),

        // 2. 数据模块（标题可点击折叠/展开模块列表）
        (() => {
          const listWrap = el('div', { style: { display: dataModulesExpanded ? 'flex' : 'none', flexDirection: 'column', gap: '4px' } },
            MODULES.map(m => {
              const cb = el('input', {
                type: 'checkbox', checked: selectedModules.has(m.key), onChange: (e) => {
                  if (e.target.checked) selectedModules.add(m.key); else selectedModules.delete(m.key);
                  updateModuleStatus();
                }
              });
              moduleCheckboxes[m.key] = cb;
              return el('label', {
                style: {
                  display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12px',
                  border: '1px solid rgba(0,0,0,0.08)', borderRadius: '6px',
                  background: 'var(--card)', padding: '4px 8px'
                }
              }, [cb, el('span', { text: m.label })]);
            })
          );

          const arrow = el('span', {
            style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px', transition: 'transform 0.2s', display: 'inline-block' },
            text: dataModulesExpanded ? '▾' : '▸'
          });

          const toggleData = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            dataModulesExpanded = !dataModulesExpanded;
            listWrap.style.display = dataModulesExpanded ? 'flex' : 'none';
            arrow.textContent = dataModulesExpanded ? '▾' : '▸';
          };

          return el('div', { style: { border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px', padding: '8px' } }, [
            el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px', display: 'flex', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' }, onClick: toggleData }, [
              el('div', { style: { display: 'flex', alignItems: 'center' } }, [
                arrow,
                el('span', { text: '2. 数据模块' })
              ]),
              el('button', {
                type: 'button', class: 'btn btn-sm btn-ghost', text: '全选/反选', style: { padding: '2px 8px', minHeight: '22px', fontSize: '11px' },
                onClick: (e) => {
                  e.preventDefault(); e.stopPropagation();
                  const allChecked = MODULES.every(m => selectedModules.has(m.key) || moduleCheckboxes[m.key]?.disabled);
                  MODULES.forEach(m => {
                    if (moduleCheckboxes[m.key] && !moduleCheckboxes[m.key].disabled) {
                      if (allChecked) selectedModules.delete(m.key);
                      else selectedModules.add(m.key);
                      moduleCheckboxes[m.key].checked = !allChecked;
                    }
                  });
                  updateModuleStatus();
                }
              })
            ]),
            listWrap
          ]);
        })(),
        // 3. 范围与过滤
        el('div', { style: { border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px', padding: '8px' } }, [
          el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px' }, text: '3. 范围与过滤' }),

          // 1. 把说明文字提到最前面
          el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '6px' }, text: '指定要导出的文件夹（不选则代表全部；勾选父文件夹会自动包含其下所有子文件夹）：' }),

          // 2. 紧跟任务列表容器
          taskListEl,

          // 下面的内容依次排开
          imgCheckboxWrap,
          imgVersionWrap,

          // 错题过滤
          el('label', {
            style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', margin: '8px 0', padding: '6px 8px', background: 'rgba(239,71,111,.08)', borderRadius: '6px' }
          }, [
            el('input', {
              type: 'checkbox', checked: onlyError,
              style: { margin: 0, width: '14px', height: '14px' },
              onChange: (e) => { onlyError = e.target.checked; }
            }),
            el('span', { text: '🔥 仅导出易错/难记度≥7 的知识点（错题本）', style: { color: 'var(--danger)', fontWeight: '600' } })
          ]),

          // 全选/反选按钮平铺
          el('div', { style: { display: 'flex', gap: '8px', marginBottom: '8px' } }, [
            el('button', {
              type: 'button',
              class: 'btn btn-sm btn-ghost',
              text: '☑️ 全选文件夹',
              style: { flex: '1', padding: '4px', minHeight: '28px', fontSize: '12px', background: 'rgba(95,168,199,.1)', color: 'var(--primary-dark)' },
              onClick: (e) => {
                e.preventDefault(); e.stopPropagation();
                const roots = tasks.filter(f => !f.parentId || !tasks.some(x => x.id === f.parentId));
                const allRootSelected = roots.length > 0 && roots.every(r => selectedTaskIds.has(r.id));
                selectedTaskIds.clear();
                selectedPointIds.clear();
                if (!allRootSelected) roots.forEach(r => selectedTaskIds.add(r.id));
                renderTaskTree();
              }
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-sm btn-ghost',
              text: '⬜ 全不选',
              style: { flex: '1', padding: '4px', minHeight: '28px', fontSize: '12px', background: 'rgba(0,0,0,.03)', color: 'var(--text-2)' },
              onClick: (e) => {
                e.preventDefault(); e.stopPropagation();
                selectedTaskIds.clear();
                selectedChapterIds.clear();
                selectedPointIds.clear();
                renderTaskTree();
              }
            })
          ])
        ])

      ]),

      el('div', { class: 'confirm-actions', style: { marginTop: '16px', flexShrink: '0' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() }),
        el('button', {
          class: 'btn btn-primary', text: '开始导出',
          onClick: () => {
            // 直接从界面上抓取选中的 radio
            const checkedRadio = document.querySelector('input[name="exportFmt"]:checked');
            if (checkedRadio) {
              currentFormat = checkedRadio.value;
            }

            if (currentFormat === 'zip' && selectedModules.size === 0) { toastError('至少选择一个模块'); return; }
            mask.remove();
            // 直接读取 mask 上挂载的样式参数
            doExport(
              currentFormat,
              Array.from(selectedModules),
              Array.from(selectedTaskIds),
              Array.from(selectedChapterIds),
              onlyError,
              includeImagesInDoc,
              imageExportVersion,
              Array.from(selectedPointIds),
              exportStylesState // 👈 传入我们在弹窗顶部定义好的新变量
            );
          }
        })
      ])
    ])
  ]);
  document.body.appendChild(mask);
  updateModuleStatus();
}

// ================= 实时预览与编辑弹窗（多排版 + 完美兼容 Word 复制粘贴） =================
function showHtmlPreviewModal(currentStyles, realSampleData = null) {
  const themeColor = currentStyles.color || '#5FA8C7';

  let densityPadding = '12px';
  if (currentStyles.density === 'compact') densityPadding = '8px';
  else if (currentStyles.density === 'loose') densityPadding = '20px';
  else if (typeof currentStyles.density === 'number') densityPadding = `${currentStyles.density}px`;

  let fontSize = '14px';
  if (currentStyles.size === 'small') fontSize = '12px';
  else if (currentStyles.size === 'large') fontSize = '16px';
  else if (typeof currentStyles.size === 'number') fontSize = `${currentStyles.size}px`;

  let bgBody = '#ffffff', textColor = '#2B2D42', cardBg = '#fafafa', borderColor = '#eee', fontFamily = "'PingFang SC', sans-serif", extraStyles = '';
  const isDark = currentStyles.theme === 'dark';

  if (isDark) { bgBody = '#1a1a1a'; textColor = '#e0e0e0'; cardBg = '#2d2d2d'; borderColor = '#444'; }
  else if (currentStyles.theme === 'cream') { bgBody = '#fcf8f2'; textColor = '#4a3f35'; cardBg = '#f5eee6'; borderColor = '#e8dbd0'; fontFamily = "'Georgia', 'KaiTi', serif"; }
  else if (currentStyles.theme === 'grid') { bgBody = '#ffffff'; textColor = '#333333'; cardBg = '#ffffff'; borderColor = '#d0d0d0'; fontFamily = "'Courier New', monospace"; extraStyles = `body { background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px; }`; }
  else if (currentStyles.theme === 'minimal') { bgBody = '#f7fdf9'; textColor = '#2c4c3b'; cardBg = '#edf7f1'; borderColor = '#cce3d5'; }

  // 1. 真实数据渲染（如果你传了数据，就渲染真实卡片，否则渲染假数据）
  let sampleTitle = "资料复习_排版预览";
  let sampleFolder = "📚 行测 - 资料分析";
  let samplePoints = "";

  if (realSampleData && realSampleData.length > 0) {
    sampleTitle = realSampleData[0].title || sampleTitle;
    sampleFolder = realSampleData[0].folderName || sampleFolder;
    samplePoints = realSampleData.map(p => `
      <div class="point-item">
        <div class="point-title">${p.content || '无内容'}</div>
        <div class="point-explain">${p.explanation || ''}</div>
      </div>
    `).join('');
  } else {
    samplePoints = `
      <div class="point-item">
        <div class="point-title">1. 基期量的计算公式是什么？ <span class="tag">*重点</span> <span class="tag">公式</span></div>
        <div class="point-explain">基期量 = 现期量 / (1 + 增长率)。<br>当增长率较小时，可以使用化除为乘进行估算。</div>
      </div>
      <div class="point-item">
        <div class="point-title">2. 什么是比重差？</div>
        <div class="point-explain">比重差 = 现期比重 - 基期比重 = (A/B) * ((a-b)/(1+a))。<br>判断比重升降：只需比较 a 和 b 的大小即可。</div>
      </div>
    `;
  }

  let sampleHtml = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><style>
      body { font-family: ${fontFamily}; line-height: 1.6; color: ${textColor}; background: ${bgBody}; padding: 30px; margin: 0; outline: none; }
      h1 { color: ${themeColor}; font-size: 26px; font-weight: bold; margin-bottom: 20px; border-bottom: 2px solid ${borderColor}; padding-bottom: 10px; }
      h2 { color: ${textColor}; font-size: 20px; font-weight: bold; margin-top: 24px; margin-bottom: 12px; }
      .point-item { margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px dashed ${borderColor}; }
      .point-title { font-size: ${fontSize}; font-weight: 600; margin-bottom: 8px; line-height: 1.5; }
      .point-explain { font-size: ${fontSize}; color: ${isDark ? '#bbb' : '#555'}; line-height: 1.6; }
      .tag { display:inline-block; padding: 0 6px; margin-right:6px; border-radius:4px; background:${themeColor}15; color:${themeColor}; font-size: 12px; font-weight: normal; }
      ${extraStyles}
    </style></head><body contenteditable="true">
      <h1>${sampleTitle}</h1>
      <h2>${sampleFolder}</h2>
      ${samplePoints}
    </body></html>
  `;

  const iframe = el('iframe', {
    style: { width: '100%', height: '100%', border: 'none', background: bgBody }
  });

  //  1. 动态背景状态管理
  let currentBg = { type: 'preset', value: currentStyles.theme }; // type: preset | color | image
  const getBgStyle = () => {
    if (currentBg.type === 'preset') {
      if (currentBg.value === 'dark') return `background: #1a1a1a; color: #e0e0e0;`;
      if (currentBg.value === 'cream') return `background: #fcf8f2; color: #4a3f35; font-family: 'Georgia', 'KaiTi', serif;`;
      if (currentBg.value === 'grid') return `background: #ffffff; background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px;`;
      if (currentBg.value === 'minimal') return `background: #f7fdf9; color: #2c4c3b;`;
      return `background: #ffffff; color: #2B2D42;`; // classic / macaron
    }
    if (currentBg.type === 'color') return `background: ${currentBg.value};`;
    if (currentBg.type === 'image') return `background: url(${currentBg.value}) center/cover no-repeat fixed; background-color: #fff;`;
    return '';
  };

  const updateIframeBg = () => {
    const doc = iframe.contentWindow.document;
    doc.body.style.cssText = `padding: 30px; margin: 0; outline: none; font-family: 'PingFang SC', sans-serif; ${getBgStyle()}`;
  };

  // 读取本地自定义样式
  const getCustomBgs = () => JSON.parse(localStorage.getItem('kg_custom_bg_styles') || '[]');
  const saveCustomBgs = (list) => localStorage.setItem('kg_custom_bg_styles', JSON.stringify(list));

  //  2. 背景管理面板（带右侧实时缩略图 + 确认应用）
  const showBgManager = () => {
    const maskBg = el('div', { class: 'confirm-mask', style: { zIndex: 100000 }, onClick: (e) => { if (e.target === maskBg) maskBg.remove(); } });

    let tempBg = { ...currentBg };
    let isFavExpanded = false; // 收藏列表默认收起
    let isManageMode = false;  // 收藏管理模式
    const selectedFavs = new Set();

    // --- 1. 缩略图生成逻辑 ---
    const updatePreviewThumb = (bgData) => {
      let bgStyle = 'background: #ffffff;';
      let textCol = '#2B2D42';
      let fFamily = "'PingFang SC', sans-serif";

      if (bgData.type === 'preset') {
        if (bgData.value === 'dark') { bgStyle = 'background: #1a1a1a;'; textCol = '#e0e0e0'; }
        else if (bgData.value === 'cream') { bgStyle = 'background: #fcf8f2;'; textCol = '#4a3f35'; fFamily = "'Georgia', 'KaiTi', serif"; }
        else if (bgData.value === 'grid') { bgStyle = 'background: #ffffff; background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 10px 10px;'; }
        else if (bgData.value === 'minimal') { bgStyle = 'background: #f7fdf9;'; textCol = '#2c4c3b'; }
      } else if (bgData.type === 'color') {
        bgStyle = `background: ${bgData.value};`;
      } else if (bgData.type === 'image') {
        bgStyle = `background: url(${bgData.value}) center/cover;`;
      }

      return el('div', {
        style: {
          width: '80px', height: '113px', // A4 比例缩小
          ...cssObjFromStr(bgStyle),
          border: '1px solid #ddd', borderRadius: '4px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
          padding: '8px', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', gap: '4px',
          transition: 'all 0.2s'
        }
      }, [
        el('div', { style: { fontSize: '9px', fontWeight: 'bold', color: themeColor } }, ['资料复习']),
        el('div', { style: { fontSize: '7px', fontWeight: 'bold', color: textCol, fontFamily: fFamily } }, ['1. 基期量公式']),
        el('div', { style: { fontSize: '5px', color: textCol, fontFamily: fFamily, opacity: 0.7 } }, ['基期量 = 现期量 / (1+r)']),
        el('div', { style: { width: '100%', height: '1px', background: '#eee', margin: '2px 0' } }),
        el('div', { style: { fontSize: '7px', fontWeight: 'bold', color: textCol, fontFamily: fFamily } }, ['2. 比重差']),
      ]);
    };

    const cssObjFromStr = (str) => {
      const obj = {};
      str.split(';').forEach(item => {
        if (!item.trim()) return;
        const [k, v] = item.split(':');
        const key = k.trim().replace(/-([a-z])/g, (g) => g[1].toUpperCase());
        obj[key] = v.trim();
      });
      return obj;
    };

    const thumbContainer = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 } }, [
      updatePreviewThumb(tempBg)
    ]);

    const hoverThumb = (bgData) => {
      thumbContainer.innerHTML = '';
      thumbContainer.appendChild(updatePreviewThumb(bgData));
    };

    // 渲染收藏列表的逻辑
    const renderFavList = () => {
      const favContainer = document.getElementById('bg-fav-container');
      if (!favContainer) return;
      favContainer.innerHTML = '';

      const list = getCustomBgs();

      if (isManageMode) {
        favContainer.appendChild(el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '6px', color: 'var(--text-2)' } }, [
          el('span', {
            text: `已选 ${selectedFavs.size} 个`, style: { cursor: 'pointer' }, onClick: () => {
              list.forEach(c => selectedFavs.add(c.id)); renderFavList();
            }
          }),
          el('span', {
            text: '删除选中', style: { color: 'var(--danger)', cursor: 'pointer', fontWeight: 'bold' }, onClick: () => {
              if (selectedFavs.size === 0) return;
              saveCustomBgs(list.filter(c => !selectedFavs.has(c.id)));
              selectedFavs.clear(); isManageMode = false; renderFavList(); toastSuccess('已删除');
            }
          })
        ]));
      }

      const grid = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } });
      if (list.length === 0 && !isManageMode) {
        grid.appendChild(el('span', { text: '暂无收藏', style: { fontSize: '11px', color: '#999', lineHeight: '20px' } }));
      }

      list.forEach(item => {
        const isImg = item.type === 'image';
        const isSel = selectedFavs.has(item.id);

        grid.appendChild(el('div', {
          style: {
            width: '16px', height: '16px', borderRadius: '3px', cursor: 'pointer',
            border: isSel ? '2px solid var(--primary-dark)' : '1px solid rgba(0,0,0,0.1)',
            background: isImg ? `url(${item.value}) center/cover` : item.value,
            position: 'relative', boxSizing: 'border-box'
          },
          onMouseEnter: () => { if (!isManageMode) hoverThumb({ type: item.type, value: item.value }); },
          onMouseLeave: () => { if (!isManageMode) hoverThumb(tempBg); },
          onClick: () => {
            if (isManageMode) {
              if (isSel) selectedFavs.delete(item.id); else selectedFavs.add(item.id);
              renderFavList();
            } else {
              tempBg = { type: item.type, value: item.value };
              hoverThumb(tempBg);
            }
          },
          onDblClick: () => {
            if (!isManageMode && confirm('删除该收藏吗？')) {
              saveCustomBgs(list.filter(c => c.id !== item.id));
              renderFavList();
            }
          }
        }, [
          isSel ? el('span', { text: '✓', style: { position: 'absolute', top: '-4px', right: '-4px', background: 'var(--primary-dark)', color: '#fff', fontSize: '8px', borderRadius: '50%', width: '10px', height: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' } }) : null
        ]));
      });
      favContainer.appendChild(grid);
    };

    // --- 2. 左侧操作面板 UI ---
    const leftPanel = el('div', { style: { flex: '1', minWidth: '0', display: 'flex', flexDirection: 'column' } }, [

      // 预设样式三列
      el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '4px', marginBottom: '8px' } }, [
        ['macaron', '🍬 马卡龙'], ['classic', '📄 经典白纸'], ['dark', '🌙 极客暗黑'],
        ['cream', '☕ 护眼牛皮'], ['grid', '📐 方格手账'], ['minimal', '🍃 极简绿意']
      ].map(([val, label]) => {
        const isActive = tempBg.type === 'preset' && tempBg.value === val;
        const btn = el('button', {
          class: 'btn btn-sm ' + (isActive ? 'btn-primary' : 'btn-ghost'),
          text: label,
          style: { padding: '6px 2px', fontSize: '11px', justifyContent: 'center', whiteSpace: 'nowrap' },
          onMouseEnter: () => hoverThumb({ type: 'preset', value: val }),
          onMouseLeave: () => hoverThumb(tempBg),
          onClick: () => {
            tempBg = { type: 'preset', value: val };
            hoverThumb(tempBg);
            const btns = leftPanel.querySelectorAll('.preset-btn');
            btns.forEach(b => {
              if (b.dataset.val === val) b.className = 'btn btn-sm btn-primary preset-btn';
              else b.className = 'btn btn-sm btn-ghost preset-btn';
            });
          }
        });
        btn.classList.add('preset-btn');
        btn.dataset.val = val;
        return btn;
      })),

      el('div', { style: { borderTop: '1px dashed #ccc', margin: '4px 0 8px 0' } }),

      // 颜色 / 图片
      el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', style: { flex: '1', fontSize: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' },
          onClick: () => {
            const input = document.createElement('input');
            input.type = 'color';
            input.value = tempBg.type === 'color' ? tempBg.value : '#ffffff';
            input.oninput = (e) => {
              tempBg = { type: 'color', value: e.target.value };
              hoverThumb(tempBg);
              const pv = document.getElementById('tmp-color-preview');
              if (pv) pv.style.background = e.target.value;
            };
            input.onchange = (e) => {
              tempBg = { type: 'color', value: e.target.value };
              hoverThumb(tempBg);
              const pv = document.getElementById('tmp-color-preview');
              if (pv) pv.style.background = e.target.value;
            };
            input.click();
          }
        }, [
          el('span', { text: '🎨 选颜色' }),
          el('span', {
            id: 'tmp-color-preview',
            style: {
              width: '14px', height: '14px', borderRadius: '3px',
              background: tempBg.type === 'color' ? tempBg.value : '#fff',
              border: '1px solid #ccc', display: 'inline-block'
            }
          })
        ]),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '🖼️ 传图片', style: { flex: '1', fontSize: '12px' },
          onClick: () => {
            const fileInput = document.createElement('input');
            fileInput.type = 'file'; fileInput.accept = 'image/*,.pdf';
            fileInput.onchange = async (e) => {
              const file = e.target.files[0];
              if (!file) return;
              if (file.type === 'application/pdf') {
                const arrayBuffer = await file.arrayBuffer();
                const pdfjs = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
                const page = await pdfjs.getPage(1);
                const vp = page.getViewport({ scale: 1.5 });
                const canvas = document.createElement('canvas');
                canvas.width = vp.width; canvas.height = vp.height;
                await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
                tempBg = { type: 'image', value: canvas.toDataURL('image/jpeg', 0.8) };
                hoverThumb(tempBg);
              } else {
                const reader = new FileReader();
                reader.onload = (ev) => {
                  tempBg = { type: 'image', value: ev.target.result };
                  hoverThumb(tempBg);
                };
                reader.readAsDataURL(file);
              }
            };
            fileInput.click();
          }
        })
      ]),

      el('div', { style: { borderTop: '1px dashed #ccc', margin: '4px 0 8px 0' } }),

      // 收藏区头部
      el('div', { style: { fontSize: '12px', fontWeight: 'bold', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, [
        el('div', {
          style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '2px', color: 'var(--text-2)' },
          onClick: () => { isFavExpanded = !isFavExpanded; renderFavList(); document.getElementById('bg-fav-container').style.display = isFavExpanded ? 'block' : 'none'; }
        }, [
          el('span', { id: 'fav-arrow', text: isFavExpanded ? '▾' : '▸' }),
          el('span', { text: '我的收藏' })
        ]),
        el('div', { style: { display: 'flex', gap: '6px' } }, [
          el('button', {
            class: 'btn btn-sm btn-ghost', text: '收藏当前', style: { height: '20px', padding: '0 6px', fontSize: '11px' },
            onClick: () => {
              if (tempBg.type === 'preset') return toastError('预设无需收藏');
              const list = getCustomBgs();
              list.push({ id: Date.now().toString(), ...tempBg });
              saveCustomBgs(list);
              toastSuccess('已收藏');
              isFavExpanded = true;
              renderFavList();
              document.getElementById('bg-fav-container').style.display = 'block';
              document.getElementById('fav-arrow').textContent = '▾';
            }
          }),
          el('button', {
            class: 'btn btn-sm btn-ghost', text: isManageMode ? '完成' : '管理', style: { height: '20px', padding: '0 6px', fontSize: '11px' },
            onClick: () => {
              isManageMode = !isManageMode;
              selectedFavs.clear();
              renderFavList();
              if (isManageMode && !isFavExpanded) {
                isFavExpanded = true;
                document.getElementById('bg-fav-container').style.display = 'block';
                document.getElementById('fav-arrow').textContent = '▾';
              }
            }
          })
        ])
      ]),

      // 收藏列表容器
      el('div', { id: 'bg-fav-container', style: { display: 'none', marginTop: '6px', minHeight: '20px' } })
    ]);

    // 首次渲染收藏列表
    setTimeout(renderFavList, 0);

    // --- 3. 右侧预览区 ---
    const rightPanel = el('div', {
      style: { width: '100px', flexShrink: '0', background: 'var(--bg)', borderRadius: '8px', padding: '10px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', border: '1px solid rgba(0,0,0,0.05)' }
    }, [
      el('div', { text: '预览', style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px', alignSelf: 'flex-start', fontWeight: 'bold' } }),

      el('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', marginBottom: '10px' } }, [
        thumbContainer
      ]),

      // 缩小版确认按钮
      el('button', {
        class: 'btn btn-primary',
        text: '✅ 应用',
        style: {
          width: '100%',
          height: '24px',          //  强制高度为 24px（原来差不多 48px）
          minHeight: '24px',       //  防止被默认样式撑高
          padding: '0 8px',        //  左右留点边，上下不留
          fontSize: '12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        },
        onMousedown: (e) => e.preventDefault(), // 防止失去焦点
        onClick: () => {
          currentBg = { ...tempBg };
          updateIframeBg();
          maskBg.remove();
        }
      })
    ]);

    // --- 4. 组装弹窗 ---
    const box = el('div', {
      class: 'confirm-box',
      style: { maxWidth: '420px', padding: '12px', display: 'flex', flexDirection: 'row', gap: '12px', alignItems: 'stretch' },
      onPointerdown: e => e.stopPropagation()
    }, [
      leftPanel,
      rightPanel
    ]);

    maskBg.appendChild(box);
    document.body.appendChild(maskBg);
  };

  // 确保焦点 + 执行命令
  const execCmd = (cmd, val = null) => {
    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    doc.body.focus();
    doc.execCommand('styleWithCSS', false, true);
    doc.execCommand(cmd, false, val);
    updateStatus();
  };

  //  监听 iframe 里的 Ctrl+V，处理从 Word 粘贴的内容
  const handlePaste = (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');

    if (html) {
      // 如果剪贴板里有 HTML（说明是从 Word、网页或其他富文本处复制的）
      // 用浏览器原生的 insertHTML 插入，最大程度保留样式
      document.execCommand('insertHTML', false, html);
    } else if (text) {
      // 纯文本兜底
      document.execCommand('insertText', false, text);
    }
  };

  // 状态栏更新
  const statusBar = el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', fontSize: '12px', color: 'var(--text-2)' } });

  const updateStatus = () => {
    const doc = iframe.contentWindow?.document;
    if (!doc) return;

    // 使用 requestAnimationFrame 确保 DOM 选区已完全更新
    requestAnimationFrame(() => {
      statusBar.innerHTML = '';
      const sel = doc.getSelection();
      let node = null;

      if (sel && sel.rangeCount > 0) {
        node = sel.getRangeAt(0).startContainer;
      } else {
        node = doc.body;
      }

      if (node.nodeType === 3) node = node.parentNode; // 文本节点转元素节点
      if (!node || node === doc.body) {
        // 没选中或刚聚焦时，显示默认
        const chip = (txt) => el('span', { text: txt, style: { background: 'rgba(142,202,230,.18)', color: 'var(--primary-dark)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap', fontSize: '11px' } });
        statusBar.appendChild(chip(`默认`));
        return;
      }

      const cs = doc.defaultView.getComputedStyle(node);

      // 字号：如果计算出来是 16px，就显示 16px；如果用户有选中的特定 span，会精确显示其字号
      const fs = Math.round(parseFloat(cs.fontSize) || 14);

      // 行距：计算 line-height 与 fontSize 的比例
      let lh = '1.0';
      if (cs.lineHeight === 'normal') {
        lh = '默认';
      } else {
        lh = (parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)).toFixed(2);
      }

      // 对齐方式
      const taMap = { left: '左', center: '中', right: '右', justify: '两端', start: '左', end: '右' };
      const ta = taMap[cs.textAlign] || '左';

      const chip = (txt) => el('span', { text: txt, style: { background: 'rgba(142,202,230,.18)', color: 'var(--primary-dark)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap', fontSize: '11px' } });

      statusBar.appendChild(chip(`${fs}px`));
      statusBar.appendChild(chip(`行距 ${lh}`));
      statusBar.appendChild(chip(`对齐 ${ta}`));
    });
  };

  // 通用 SVG 按钮生成
  const createBtn = (svgStr, title, onClick) => el('button', {
    class: 'btn btn-sm btn-ghost',
    style: { padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '32px', height: '32px', borderRadius: '6px', background: 'transparent', cursor: 'pointer' },
    title: title,
    onMousedown: (e) => e.preventDefault(),
    onClick: (e) => { e.preventDefault(); onClick(); }
  }, [el('span', { innerHTML: svgStr, style: { display: 'flex', width: '18px', height: '18px', pointerEvents: 'none' } })]);

  const mask = el('div', {
    class: 'confirm-mask', style: { zIndex: 99999 }, onClick: (e) => {
      if (e.target === mask) {
        document.querySelectorAll('.confirm-mask').forEach(m => { if (m.style.display === 'none') m.style.display = ''; });
        mask.remove();
      }
    }
  }, [
    el('div', { class: 'confirm-box', style: { width: '95vw', maxWidth: '1000px', height: '92vh', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', borderRadius: '12px' }, onPointerDown: e => e.stopPropagation() }, [

      //  顶部工具栏
      el('div', { style: { padding: '8px 12px', background: '#fff', borderBottom: '1px solid #eaeaea', display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } }, [

        // 1. 剪贴板
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`, '复制到剪贴板', async () => {
          const doc = iframe.contentWindow.document;
          const sel = doc.getSelection();
          if (!sel.rangeCount || sel.isCollapsed) return toastError('请先选中要复制的内容');
          doc.body.focus();
          doc.execCommand('copy');
          toastSuccess('已复制！可以直接去 Word 里 Ctrl+V 粘贴了');
        }),

        // 替换后的粘贴按钮（支持选择模式）
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`, '粘贴', async () => {
          const maskPaste = el('div', { class: 'confirm-mask', style: { zIndex: 100001 }, onClick: (e) => { if (e.target === maskPaste) maskPaste.remove(); } });
          const boxPaste = el('div', { class: 'confirm-box', style: { maxWidth: '300px', padding: '16px', textAlign: 'center' } }, [
            el('h3', { text: '选择粘贴模式', style: { fontSize: '15px', marginBottom: '16px' } }),
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
              el('button', {
                class: 'btn btn-primary', text: '带格式粘贴 (完美兼容 Word)',
                onClick: async () => {
                  maskPaste.remove();
                  try {
                    const items = await navigator.clipboard.read();
                    for (const item of items) {
                      if (item.types.includes('text/html')) {
                        const blob = await item.getType('text/html');
                        const html = await blob.text();
                        execCmd('insertHTML', html);
                        return;
                      }
                    }
                    toastError('剪贴板中没有带格式的内容，已尝试纯文本粘贴');
                    const text = await navigator.clipboard.readText();
                    execCmd('insertText', text);
                  } catch (e) { toastError('请使用快捷键 Ctrl+V 粘贴'); }
                }
              }),
              el('button', {
                class: 'btn btn-ghost', text: '纯文本粘贴 (去除样式)',
                onClick: async () => {
                  maskPaste.remove();
                  try {
                    const text = await navigator.clipboard.readText();
                    execCmd('insertText', text);
                  } catch (e) { toastError('请使用快捷键 Ctrl+V 粘贴'); }
                }
              }),
              el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => maskPaste.remove() })
            ])
          ]);
          maskPaste.appendChild(boxPaste);
          document.body.appendChild(maskPaste);
        }),

        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg>`, '剪切', () => execCmd('cut')),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 2. 文字格式（去掉了斜体和下划线）
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path></svg>`, '加粗', () => execCmd('bold')),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 背景与样式按钮
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="15"></line></svg>`, '背景与样式', showBgManager),

        // 3. 排版对齐
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="15" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '左对齐', () => execCmd('justifyLeft')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="6" y1="12" x2="18" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '居中', () => execCmd('justifyCenter')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="9" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>`, '右对齐', () => execCmd('justifyRight')),

        el('div', { style: { width: '1px', height: '20px', background: '#e0e0e0', margin: '0 4px' } }),

        // 4. 撤销/清空
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path></svg>`, '撤销', () => execCmd('undo')),
        createBtn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 7v6h-6"></path><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path></svg>`, '重做', () => execCmd('redo')),

        el('button', {
          class: 'btn btn-sm btn-ghost',
          style: { padding: '0 8px', fontSize: '12px', color: '#d63031', height: '32px', display: 'flex', alignItems: 'center', gap: '4px' },
          title: '清空全部',
          onMousedown: (e) => e.preventDefault(),
          onClick: (e) => {
            e.preventDefault();
            if (confirm('⚠️ 确定要清空当前预览里的所有内容吗？')) {
              const doc = iframe.contentWindow.document;
              doc.body.innerHTML = '<h1>新文档</h1><p>在这里开始输入内容...</p>';
              updateStatus();
            }
          }
        }, [
          el('span', { innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`, style: { display: 'flex', pointerEvents: 'none' } }),
          el('span', { text: '清空' })
        ]),

        // 说明提示 ?
        el('div', {
          style: {
            width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(142,202,230,.2)',
            color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', marginRight: '8px'
          },
          text: '?',
          title: '说明',
          onClick: () => {
            const tipMask = el('div', { class: 'confirm-mask', style: { zIndex: 100002 }, onClick: (e) => { if (e.target === tipMask) tipMask.remove(); } });
            const tipBox = el('div', { class: 'confirm-box', style: { maxWidth: '380px', padding: '20px', lineHeight: '1.6' } }, [
              el('h3', { text: '💡 排版小提示', style: { marginTop: 0, fontSize: '16px' } }),
              el('p', { text: '您可以在这里直接使用快捷键 Ctrl+V 粘贴内容。', style: { fontSize: '13px' } }),
              el('div', { style: { background: 'var(--bg)', padding: '10px', borderRadius: '6px', borderLeft: '3px solid var(--primary)', fontSize: '13px' } }, [
                el('strong', { text: '关于 Word 样式：' }),
                el('br'),
                el('span', { text: '只要您在 Word 里设置好字体、加粗、高亮或表格，Ctrl+C 复制后再到此处 Ctrl+V，我会自动识别并保留这些复杂样式！' })
              ]),
              el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '16px' } }, [
                el('button', { class: 'btn btn-primary btn-sm', text: '我知道了', onClick: () => tipMask.remove() })
              ])
            ]);
            tipMask.appendChild(tipBox);
            document.body.appendChild(tipMask);
          }
        }),

        // 状态栏
        statusBar,

        // 保存并返回
        el('button', {
          class: 'btn btn-sm btn-primary', text: '✅ 保存并返回',
          style: { marginLeft: '12px', padding: '0 16px', height: '32px' },
          onMousedown: (e) => e.preventDefault(),
          onClick: (e) => {
            e.preventDefault();
            document.querySelectorAll('.confirm-mask').forEach(m => { if (m.style.display === 'none') m.style.display = ''; });
            mask.remove();
          }
        })
      ]),

      // iframe 渲染区
      el('div', { style: { flex: 1, overflow: 'hidden', background: '#f5f5f5', padding: '16px' } }, [
        el('div', { style: { width: '100%', height: '100%', background: '#fff', boxShadow: '0 2px 12px rgba(0,0,0,0.08)', borderRadius: '4px', overflow: 'hidden' } }, [iframe])
      ])
    ])
  ]);

  document.body.appendChild(mask);

  // 写入并开启编辑模式
  const doc = iframe.contentWindow.document;
  doc.open(); doc.write(sampleHtml); doc.close();

  // 首次加载应用一次自定义背景状态
  setTimeout(() => {
    doc.body.focus();
    updateIframeBg(); 
    updateStatus();
  }, 100);

  // 监听 iframe 的粘贴事件（处理从 Word 粘贴过来的情况）
  doc.body.addEventListener('paste', handlePaste);

  // 监听输入和选区变化
  doc.addEventListener('selectionchange', updateStatus);
  doc.addEventListener('input', updateStatus);

  // 鼠标松开、键盘抬起、点击时，强制刷新状态
  doc.addEventListener('mouseup', () => setTimeout(updateStatus, 10));
  doc.addEventListener('keyup', () => setTimeout(updateStatus, 10));
  doc.addEventListener('click', () => setTimeout(updateStatus, 10));

  // 首次渲染让焦点进入 iframe
  setTimeout(() => {
    doc.body.focus();
    updateStatus();
  }, 100);
}

export async function doExport(exportType, keysToExport, targetTaskIds, targetChapterIds, onlyError, includeImagesInDoc, imageExportVersion = 'all', targetPointIds = [], exportStyles = {}) {

  // 解析用户上传的 Word 模板样式
  let templateStyles = {};
  if (exportStyles.templateFile && (exportStyles.templateFile.name.endsWith('.docx') || exportStyles.templateFile.name.endsWith('.doc'))) {
    try {
      if (window.mammoth) {
        const arrayBuffer = await exportStyles.templateFile.arrayBuffer();
        // 使用 mammoth 将模板转为简易 HTML，以便提取内联样式
        const result = await window.mammoth.convertToHtml({ arrayBuffer });
        const doc = new DOMParser().parseFromString(result.value, 'text/html');

        // 提取正文样式（找第一个 <p> 或者直接取 body 样式）
        const firstP = doc.querySelector('p');
        if (firstP) {
          templateStyles.bodyFont = firstP.style.fontFamily || null;
          templateStyles.bodyColor = firstP.style.color || null;
        }

        // 提取 H1 样式（作为主标题样式）
        const h1 = doc.querySelector('h1');
        if (h1) {
          templateStyles.h1Color = h1.style.color || null;
          templateStyles.h1Align = h1.style.textAlign || 'center';
        }

        // 提取 H2 样式（作为文件夹标题样式）
        const h2 = doc.querySelector('h2');
        if (h2) {
          templateStyles.h2Color = h2.style.color || null;
        }

        console.log('✅ 成功提取 Word 模板样式:', templateStyles);
      }
    } catch (e) {
      console.warn('⚠️ Word 模板解析失败，将使用默认样式', e);
    }
  }

  try {
    const hasScope = targetTaskIds.length > 0 || targetChapterIds.length > 0;

    let exportTasks = [];
    let exportChapters = [];
    let exportPoints = [];

    // 仅按「文件夹树」（kg_tasks，靠 parentId 分层级）界定导出范围；知识点用 taskId 关联文件夹
    const allTasks = store.getTasks();                                   // 非删除文件夹（含 parentId）
    const allPoints = JSON.parse(localStorage.getItem('kg_points') || '[]').filter(p => !p.deletedAt);
    const allChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]').filter(c => !c.deletedAt);

    // parentId → 子文件夹，用于把「选中的文件夹」向下展开为整棵子树
    const scopeChildMap = {};
    allTasks.forEach(f => {
      const pid = f.parentId || '__root__';
      (scopeChildMap[pid] = scopeChildMap[pid] || []).push(f);
    });
    const collectSubtree = (id, out) => {
      out.add(id);
      (scopeChildMap[id] || []).forEach(c => collectSubtree(c.id, out));
    };

    // 范围内文件夹 id 集合：未选任何 = 全部；否则 = 选中项 + 其全部后代（联动：勾父即勾全部子）
    // 知识点归属键：新数据用 taskId，旧数据兜底 chapterId
    const folderOf = (p) => p.taskId || p.chapterId;

    const scopeFolderIds = new Set();
    if (hasScope) {
      targetTaskIds.forEach(fid => collectSubtree(fid, scopeFolderIds));
    } else {
      allTasks.forEach(f => scopeFolderIds.add(f.id));
    }

    // 如果传了勾选的卡片 ID，直接按卡片“精准打击”
    if (targetPointIds.length > 0) {
      let filtered = allPoints.filter(p => targetPointIds.includes(p.id));

      if (onlyError) {
        filtered = filtered.filter(p => p.isErrorProne || (p.difficulty || 0) >= 7);
      }

      exportPoints = filtered.map(p => ({ ...p, chapterId: folderOf(p) }));

      // 自动反向补全它们所属的文件夹，防止导出时没有章节标题
      const neededTaskIds = new Set(filtered.map(p => folderOf(p)));
      exportTasks = allTasks.filter(t => neededTaskIds.has(t.id));
      exportChapters = exportTasks.map(f => ({ id: f.id, taskId: f.id, name: f.name, order: f.order || 0 }));

    } else {
      // 如果没勾选具体卡片，就按原来的文件夹范围逻辑
      if (keysToExport.includes('kg_tasks') || hasScope) {
        exportTasks = allTasks.filter(f => scopeFolderIds.has(f.id));
      }
      exportChapters = exportTasks.map(f => ({ id: f.id, taskId: f.id, name: f.name, order: f.order || 0 }));

      if (keysToExport.includes('kg_points') || exportType !== 'zip') {
        let filtered = allPoints;
        if (hasScope) filtered = allPoints.filter(p => scopeFolderIds.has(folderOf(p)));
        if (onlyError) {
          filtered = filtered.filter(p => p.isErrorProne || (p.difficulty || 0) >= 7);
        }
        exportPoints = filtered.map(p => ({ ...p, chapterId: folderOf(p) }));
      }
    }

    // zip 备份写入真实章节，避免把上面用于渲染分组的 pseudo 章节写回数据
    const realChaptersForZip = hasScope
      ? allChapters.filter(c => scopeFolderIds.has(c.taskId))
      : allChapters;

    // 智能命名（放在最前面供全函数使用）
    let fileNamePrefix = '全量复习';
    if (exportTasks.length === 1 && exportChapters.length === 0) fileNamePrefix = exportTasks[0].name;
    else if (exportChapters.length === 1) fileNamePrefix = exportChapters[0].name;
    else if (exportTasks.length === 1) fileNamePrefix = exportTasks[0].name;

    // ================= 1. JSON =================
    if (exportType === 'json') {
      const data = { tasks: exportTasks, chapters: exportChapters, points: exportPoints };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      downloadBlob(blob, `资料复习数据_${new Date().toISOString().slice(0, 10)}.json`);
      return;
    }

    // ================= 2. Markdown =================
    if (exportType === 'markdown') {
      let content = `# 资料复习导出\n生成时间：${new Date().toLocaleString()}\n\n`;
      exportTasks.forEach(t => {
        const chs = exportChapters.filter(c => c.taskId === t.id);
        if (chs.length === 0) return;
        content += `## 📚 ${t.name}\n\n`;
        chs.forEach(c => {
          const pts = exportPoints.filter(p => p.chapterId === c.id);
          if (pts.length === 0) return;
          content += `### 📖 ${c.name}\n\n`;
          pts.forEach((p, i) => {
            const contentMd = rtToMarkdown(p.content || '', p.contentFormat || 'html');
            content += `**${i + 1}. ${contentMd}**\n\n`;
            if (p.explanation) {
              const expMd = rtToMarkdown(p.explanation, p.explanationFormat || 'html');
              if (expMd) content += `> ${expMd.replace(/\n/g, '\n> ')}\n\n`;
            }
          });
        });
      });
      const blob = new Blob(['\uFEFF' + content], { type: 'text/markdown;charset=utf-8' });
      downloadBlob(blob, `资料复习_${new Date().toISOString().slice(0, 10)}.md`);
      return;
    }

    // ================= 3. TXT / Anki =================
    if (exportType === 'txt' || exportType === 'anki') {
      let content = '';
      if (exportType === 'anki') {
        exportTasks.forEach(t => {
          const chs = exportChapters.filter(c => c.taskId === t.id);
          chs.forEach(c => {
            const pts = exportPoints.filter(p => p.chapterId === c.id);
            pts.forEach(p => {
              const front = p.content.replace(/\n/g, '<br>');
              const back = (p.explanation || '无解释').replace(/\n/g, '<br>');
              content += `${front}\t${back}\n`;
            });
          });
        });
      } else {
        content += `资料复习导出\n生成时间：${new Date().toLocaleString()}\n\n`;
        exportTasks.forEach(t => {
          const chs = exportChapters.filter(c => c.taskId === t.id);
          if (chs.length === 0) return;
          content += `=== ${t.name} ===\n\n`;
          chs.forEach(c => {
            const pts = exportPoints.filter(p => p.chapterId === c.id);
            if (pts.length === 0) return;
            content += `--- ${c.name} ---\n\n`;
            pts.forEach((p, i) => {
              const contentPlain = rtToPlain(p.content || '', p.contentFormat || 'html');
              content += `${i + 1}. ${contentPlain}\n`;
              if (p.explanation) {
                const expPlain = rtToPlain(p.explanation, p.explanationFormat || 'html');
                if (expPlain) content += `   解释：${expPlain.replace(/\n/g, '\n   ')}\n`;
              }
              content += '\n';
            });
          });
        });
      }
      const blob = new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' });
      downloadBlob(blob, `资料复习_${exportType === 'anki' ? 'Anki卡片_' : ''}${new Date().toISOString().slice(0, 10)}.txt`);
      return;
    }

    // ================= 4 & 5. HTML & PDF & Word =================
    if (exportType === 'html' || exportType === 'pdf' || exportType === 'docx') {

      // 根据选项生成动态样式
      const themeColor = exportStyles.color || '#5FA8C7';

      // 兼容预设值（compact/normal/loose）和自定义数字输入
      let densityPadding = '12px';
      if (exportStyles.density === 'compact') densityPadding = '8px';
      else if (exportStyles.density === 'loose') densityPadding = '20px';
      else if (typeof exportStyles.density === 'number') densityPadding = `${exportStyles.density}px`;

      // 兼容预设值（small/medium/large）和自定义数字输入
      let fontSize = '14px';
      if (exportStyles.size === 'small') fontSize = '12px';
      else if (exportStyles.size === 'large') fontSize = '16px';
      else if (typeof exportStyles.size === 'number') fontSize = `${exportStyles.size}px`;

      // 根据主题动态切换全套配色
      let bgBody = '#ffffff';
      let textColor = '#2B2D42';
      let cardBg = '#fafafa';
      let borderColor = '#eee';
      let fontFamily = "'PingFang SC', 'Microsoft YaHei', sans-serif";
      let extraStyles = ''; // 用于注入特殊背景等 CSS

      const isDark = exportStyles.theme === 'dark';

      if (isDark) {
        bgBody = '#1a1a1a'; textColor = '#e0e0e0'; cardBg = '#2d2d2d'; borderColor = '#444';
      } else if (exportStyles.theme === 'cream') {
        bgBody = '#fcf8f2'; textColor = '#4a3f35'; cardBg = '#f5eee6'; borderColor = '#e8dbd0'; fontFamily = "'Georgia', 'KaiTi', serif";
      } else if (exportStyles.theme === 'grid') {
        bgBody = '#ffffff'; textColor = '#333333'; cardBg = '#ffffff'; borderColor = '#d0d0d0'; fontFamily = "'Courier New', monospace";
        extraStyles = `body { background-image: linear-gradient(#f0f0f0 1px, transparent 1px), linear-gradient(90deg, #f0f0f0 1px, transparent 1px); background-size: 20px 20px; }`;
      } else if (exportStyles.theme === 'minimal') {
        bgBody = '#f7fdf9'; textColor = '#2c4c3b'; cardBg = '#edf7f1'; borderColor = '#cce3d5';
      }

      // 收集全局标签并生成顶部 HTML
      // 统一把标签对象/字符串转成可安全嵌入的 HTML 片段
      function tagToHtml(tag) {
        if (tag == null) return '';
        if (typeof tag === 'string') {
          // 字符串可能是纯文本，也可能已是 HTML；含 '<' 视为 HTML
          return tag.includes('<') ? tag : `<span>${tag.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</span>`;
        }
        if (typeof tag === 'object') {
          if (tag.html && typeof tag.html === 'string') return tag.html;
          if (tag.text && typeof tag.text === 'string') return `<span>${String(tag.text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</span>`;
        }
        return '';
      }

      const allTags = new Set();
      exportPoints.forEach(p => {
        if (p.tags && Array.isArray(p.tags)) p.tags.forEach(t => {
          const html = tagToHtml(t);
          if (html) allTags.add(html);
        });
        if (p.statusTags && Array.isArray(p.statusTags)) p.statusTags.forEach(t => {
          const html = tagToHtml(t);
          if (html) allTags.add(html);
        });
      });
      const tagsHtml = Array.from(allTags).map(html =>
        `<span style="display:inline-block; padding:2px 8px; margin:4px; border-radius:4px; background:${themeColor}20; color:${themeColor}; border:1px solid ${themeColor}50; font-size:12px;">${html}</span>`
      ).join('');

      // 构建正文
      let bodyHtml = `<h1>${fileNamePrefix}</h1>`;

      // 如果有模板文件，在文档最上方显示下载区
      if (exportStyles.templateFile) {
        const tf = exportStyles.templateFile;
        // 把文件转成 Base64 供 HTML 下载
        const fileReader = new FileReader();
        // 注意：由于 HTML 构建是同步的，这里如果用异步转换会导致排版错乱。
        // 为了保持简单和稳妥，HTML 里我们可以只显示“已绑定模板”的视觉提示，或者用 objectURL。
        // 最干净的做法是直接做一个占位提示。
        bodyHtml += `<div style="padding: 12px; margin-bottom: 20px; background: #f0f8ff; border-left: 4px solid ${themeColor}; border-radius: 4px;">
          <strong style="color: ${themeColor};">📎 包含专属参考模板：</strong> ${tf.name}<br>
          <span style="font-size: 12px; color: #666;">（如果您是通过 ZIP 导出的，可以在压缩包内找到该文件）</span>
        </div>`;
      }

      exportTasks.forEach(t => {
        const chs = exportChapters.filter(c => c.taskId === t.id);
        if (chs.length === 0) return;

        bodyHtml += `<div style="margin-top:30px; page-break-inside: avoid;">`;
        bodyHtml += `<h2 style="color:${themeColor}; margin-bottom: 12px;">📚 ${t.name}</h2>`;

        chs.forEach(c => {
          const pts = exportPoints.filter(p => p.chapterId === c.id);
          if (pts.length === 0) return;

          bodyHtml += `<h3 style="color:${textColor}; margin-top: 16px;">📖 ${c.name}</h3>`;

          pts.forEach((p) => {
            let rawExplain = p.explanation || '';
            // 强拆下划线+剔除透明度逻辑...
            rawExplain = rawExplain.replace(/<span[^>]*style="[^"]*(?:border-bottom|text-decoration:\s*underline)[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '<u style="text-decoration: underline; color: inherit;">$1</u>');
            rawExplain = rawExplain.replace(/background-color:\s*rgba?\(([^)]+)\)/gi, (match, p1) => {
              const parts = p1.split(',').map(s => s.trim());
              if (parts.length === 4) {
                const r = parseInt(parts[0]).toString(16).padStart(2, '0');
                const g = parseInt(parts[1]).toString(16).padStart(2, '0');
                const b = parseInt(parts[2]).toString(16).padStart(2, '0');
                return `background-color: #${r}${g}${b}`;
              }
              return match;
            });

            // 提取标签，直接保留原始 HTML 或文本
            const pointTags = [];
            if (p.tags && Array.isArray(p.tags)) pointTags.push(...p.tags);
            if (p.statusTags && Array.isArray(p.statusTags)) pointTags.push(...p.statusTags);

            const pointTagsHtml = pointTags.map(tag => {
              // 如果你的标签本身存的就是带样式的 HTML 字符串，直接用！
              let htmlStr = tag.html || tag.text || tag;
              // 为了紧凑，强制把里面的 <p>, <div> 换成 <span>，并去掉自带的 margin
              htmlStr = htmlStr.replace(/<(p|div)[^>]*>/gi, '<span style="display:inline-block;">').replace(/<\/(p|div)>/gi, '</span>');
              return htmlStr;
            }).join('');

            // 构建单张卡片
            bodyHtml += `<div class="point-item" style="padding: ${densityPadding}; border-bottom: 1px dashed ${borderColor}; page-break-inside: avoid; margin-bottom: 12px;">`;

            // 用 line-height: 1.2 和 margin: 0 强制压扁所有缝隙
            bodyHtml += `<div style="display: flex; flex-direction: column; align-items: flex-start; line-height: 1.2;">`;

            // 内容
            bodyHtml += `<div class="point-title" style="font-size: ${fontSize}; color:${textColor}; font-weight: bold; margin: 0; padding: 0;">${p.content}</div>`;

            // 标签
            if (pointTagsHtml) {
              bodyHtml += `<div style="margin: 0; padding: 0; font-size: 12px;">${pointTagsHtml}</div>`;
            }

            bodyHtml += `</div>`; // 闭合

            // 解释框
            if (rawExplain) {
              bodyHtml += `<div class="point-explain" style="font-size: ${fontSize}; color:${isDark ? '#bbb' : '#444'}; background: ${cardBg}; padding: ${densityPadding}; border-radius: 6px; border-left: 3px solid ${themeColor}; margin-top: 6px;">${rawExplain}</div>`;
            }

            bodyHtml += `</div>`;
          });
        });

        bodyHtml += `</div>`; // 闭合文件夹外层
      });

      // 动态合并模板样式
      const fontStyle = templateStyles.bodyFont ? `font-family: ${templateStyles.bodyFont};` : `font-family: 'PingFang SC', sans-serif;`;
      const colorStyle = templateStyles.bodyColor ? `color: ${templateStyles.bodyColor};` : `color: ${textColor};`;
      const h1Style = templateStyles.h1Color ? `color: ${templateStyles.h1Color}; text-align: ${templateStyles.h1Align};` : `color: ${themeColor}; text-align: center;`;
      const h2Style = templateStyles.h2Color ? `color: ${templateStyles.h2Color};` : `color: ${themeColor};`;

      const cssStyles = `
        @page { size: A4; margin: 20mm; }
        body { font-family: ${fontFamily}; line-height: 1.6; color: ${textColor}; background: ${bgBody}; max-width: 800px; margin: 0 auto; padding: 20px; }
        h1 { color: ${themeColor}; font-size: 26px; font-weight: bold; margin-bottom: 20px; border-bottom: 2px solid ${borderColor}; padding-bottom: 10px; }
        h2 { color: ${textColor}; font-size: 20px; font-weight: bold; margin-top: 24px; margin-bottom: 12px; }
        h3 { color: ${textColor}; font-size: 16px; font-weight: bold; margin-top: 16px; }
        .point-item { margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px dashed ${borderColor}; page-break-inside: avoid; }
        .point-title { font-size: ${fontSize}; font-weight: 600; margin-bottom: 8px; line-height: 1.5; }
        .point-explain { font-size: ${fontSize}; color: ${isDark ? '#bbb' : '#555'}; line-height: 1.6; }
        .tag { display:inline-block; padding: 0 6px; margin-right:6px; border-radius:4px; background:${themeColor}15; color:${themeColor}; font-size: 12px; font-weight: normal; border: 1px solid ${themeColor}30; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; color-adjust: exact !important; }
        ${extraStyles}
      `;

      const htmlContent = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${fileNamePrefix}</title><style>${cssStyles}</style></head><body>${bodyHtml}</body></html>`;

      if (exportType === 'html' || exportType === 'docx') {
        const ext = exportType === 'html' ? '.html' : '.doc';
        const mime = exportType === 'html' ? 'text/html;charset=utf-8' : 'application/msword;charset=utf-8';

        // 如果是 Word，加入 Word 专属命名空间和兼容样式
        const docHtml = exportType === 'docx'
          ? `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='utf-8'><title>${fileNamePrefix}</title><style>${cssStyles}</style></head><body>${bodyHtml}</body></html>`
          : htmlContent;

        const blob = new Blob(['\uFEFF' + docHtml], { type: mime });
        downloadBlob(blob, `资料复习_${new Date().toISOString().slice(0, 10)}${ext}`);
      }
      else if (exportType === 'pdf') {
        toastSuccess('正在生成 PDF，请在弹出的打印窗口中选择“另存为 PDF”');

        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed'; iframe.style.right = '0'; iframe.style.bottom = '0';
        iframe.style.width = '0'; iframe.style.height = '0'; iframe.style.border = '0';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow.document;
        doc.open(); doc.write(htmlContent); doc.close();

        // 等图片和排版加载完唤起打印
        let attempts = 0;
        const triggerPrint = () => {
          const imgs = doc.images;
          let allLoaded = true;
          for (let i = 0; i < imgs.length; i++) {
            if (!imgs[i].complete) { allLoaded = false; break; }
          }
          if (allLoaded || attempts > 50) {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
            setTimeout(() => { if (document.body.contains(iframe)) document.body.removeChild(iframe); }, 2000);
          } else {
            attempts++; setTimeout(triggerPrint, 100);
          }
        };
        setTimeout(triggerPrint, 300);
      }
      return;
    }

    // ================= 6. ZIP =================
    if (!window.JSZip) { toastError('JSZip 未加载'); return; }
    const zip = new JSZip();

    const localData = {};

    // 1. 导出文件夹（保留 parentId 完整层级）
    if (keysToExport.includes('kg_tasks')) {
      localData.kg_tasks = exportTasks.map(t => ({
        ...t,
        // 确保 parentId 不丢失，若是根目录则设为 null
        parentId: t.parentId || null
      }));
    }

    // 2. 导出知识点（完美兼容扁平化和旧版章节挂载）
    if (keysToExport.includes('kg_points')) {
      localData.kg_points = exportPoints.map(p => ({
        ...p,
        // 优先使用 taskId 挂载，如果旧数据只有 chapterId，则保留 chapterId 以便兼容
        taskId: p.taskId || p.chapterId || null,
        chapterId: p.chapterId || null
      }));
    }

    // 3. 兼容旧版章节数据（如果系统里还有幽灵章节）
    if (keysToExport.includes('kg_chapters')) {
      localData.kg_chapters = realChaptersForZip || [];
    }

    // 4. 导出大纲与书签（不绑定文件类型，PDF/DOC/ZIP 通用）
    if (keysToExport.includes('kg_outlines')) {
      const { collectAllOutlines, collectAllBookmarks } = await import('../utils/outlineStore.js');
      localData.kg_outlines = collectAllOutlines();           // { fileId: outlineTree }
      localData.kg_outline_bookmarks = collectAllBookmarks(); // { fileId: bookmarks[] }
      // 兼容旧键，旧导入器也能读
      localData.kg_pdf_outlines = localData.kg_outlines;
    }

    // 5. 导出标签（统一结构，便于导入还原）
    if (keysToExport.includes('kg_tags')) {
      // 标签可能是 {text, html} 对象，也可能是纯字符串；统一成 { name, html } 结构
      const tagMap = new Map(); // key = 去重键，value = { name, html }
      const normalizeTag = (t) => {
        if (t == null) return null;
        if (typeof t === 'string') {
          return { name: t, html: '' };
        }
        if (typeof t === 'object') {
          const name = t.text || t.name || '';
          const html = t.html || '';
          if (!name && !html) return null;
          return { name, html };
        }
        return null;
      };
      exportPoints.forEach(p => {
        (p.tags || []).forEach(t => {
          const n = normalizeTag(t);
          if (n) tagMap.set(n.name || n.html, n);
        });
        (p.statusTags || []).forEach(t => {
          const n = normalizeTag(t);
          if (n) tagMap.set(n.name || n.html, n);
        });
      });
      localData.kg_tags = Array.from(tagMap.values());
    }

    if (keysToExport.includes('kg_inbox')) localData.kg_inbox = JSON.parse(localStorage.getItem('kg_inbox') || '[]');
    if (keysToExport.includes('kg_settings')) localData.kg_settings = JSON.parse(localStorage.getItem('kg_settings') || '{}');
    // 胶带 / 纸张 / 文字对象（都按 imageId 存在 localStorage，键名 kg_tape_{id} 等）
    const collectPrefixed = (prefix) => {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          try { out[k] = JSON.parse(localStorage.getItem(k)); } catch (_) { }
        }
      }
      return out;
    };
    localData.kg_tape = collectPrefixed('kg_tape_');
    localData.kg_paper = collectPrefixed('kg_paper_');
    localData.kg_text = collectPrefixed('kg_text_');

    const imgIds = new Set();
    const pdfIds = new Set();
    const imagesMap = {};
    const pdfsMap = {};

    // 收集所有需要导出的图片 / PDF / 附件文件 id
    const otherFileIds = new Set();   // DOC/ZIP/其他附件（走 attachments 表）
    if (keysToExport.includes('images') || keysToExport.includes('pdfs') || keysToExport.includes('files')) {
      exportPoints.forEach(p => {
        (p.imageIds || []).forEach(id => imgIds.add(id));
        (p.compositeImageIds || []).forEach(id => imgIds.add(id));
        (p.pdfFiles || []).forEach(pdf => { if (pdf && pdf.id) pdfIds.add(pdf.id); });
        // 附件：storedFileId 指向 IndexedDB 的 attachments 表
        (p.attachments || []).forEach(a => {
          if (!a) return;
          if (a.storedFileId) {
            // 根据扩展名/kind 分流到 pdfIds 或 otherFileIds
            const name = String(a.name || a.fileName || '').toLowerCase();
            const isPdf = a.kind === 'pdf' || name.endsWith('.pdf');
            if (isPdf) pdfIds.add(a.storedFileId);
            else otherFileIds.add(a.storedFileId);
          }
        });
      });
    }

    const imgFolder = zip.folder('images');
    const pdfFolder = zip.folder('pdfs');
    let finalImgCount = 0;
    let finalPdfCount = 0;

    if (keysToExport.includes('images') && imgIds.size > 0) {
      for (const id of imgIds) {
        try {
          const rec = await dbGet('images', id);
          if (!rec) continue;
          if (rec.type === 'pdf_placeholder' && rec.pdfId) {
            pdfIds.add(rec.pdfId);
            continue;
          }
          let baseName = rec.name ? rec.name.replace(/\.[^.]+$/, '') : `图片_${id.slice(0, 6)}`;
          let fileName = `${baseName}_${id.slice(0, 4)}`;
          imagesMap[id] = {
            width: rec.width || 0, height: rec.height || 0, dpr: rec.dpr || 1,
            source: rec.source || 'unknown', createdAt: rec.createdAt || new Date().toISOString(),
            name: rec.name || '', group: rec.group || '',
            type: rec.type || 'image', pdfId: rec.pdfId || null, pdfName: rec.pdfName || '',
          };
          const { originalBlob, annotatedBlob, strokeBlob, paperStrokeBlob } = rec;
          if (imageExportVersion === 'all') {
            if (originalBlob) imgFolder.file(`${fileName}_original.png`, originalBlob);
            if (annotatedBlob) imgFolder.file(`${fileName}_annotated.png`, annotatedBlob);
          } else if (imageExportVersion === 'annotated') {
            if (annotatedBlob || originalBlob) imgFolder.file(`${fileName}_annotated.png`, annotatedBlob || originalBlob);
          } else if (imageExportVersion === 'original') {
            if (originalBlob || annotatedBlob) imgFolder.file(`${fileName}_original.png`, originalBlob || annotatedBlob);
          }
          // 笔迹层与纸张笔迹层：只要存在就带（与 imageExportVersion 无关，因为它是“可重新编辑”的关键）
          if (strokeBlob) imgFolder.file(`${fileName}_stroke.png`, strokeBlob);
          if (paperStrokeBlob) imgFolder.file(`${fileName}_paperstroke.png`, paperStrokeBlob);
          finalImgCount++;
        } catch (e) { console.warn('跳过损坏图片', id); }
      }
    }

    // 文档附件导出（PDF / DOC / ZIP / 图片占位图统一走 files）
    const filesMap = {};
    let finalFileCount = 0;

    if (keysToExport.includes('files') && (pdfIds.size > 0 || otherFileIds.size > 0)) {
      const filesFolder = zip.folder('files');

      // 1. PDF（沿用 pdfs 表）
      for (const fileId of pdfIds) {
        try {
          const rec = await dbGet('pdfs', fileId);
          if (!rec || !rec.blob) continue;
          let baseName = (rec.name || `文档_${fileId.slice(0, 6)}`).replace(/\.pdf$/i, '');
          let fileName = `${baseName}_${fileId.slice(0, 4)}.pdf`;
          filesMap[fileId] = {
            kind: 'pdf',
            name: rec.name || '未命名.pdf',
            createdAt: rec.createdAt || new Date().toISOString(),
            outline: await (async () => {
              try { const m = await import('../utils/outlineStore.js'); return m.getOutline(fileId); } catch { return null; }
            })(),
          };
          filesFolder.file(fileName, rec.blob);
          finalFileCount++;
        } catch (e) { console.warn('跳过损坏PDF', fileId); }
      }

      // 2. DOC / ZIP / 其他（走 files 表，若你还没建 files 表，这段先注释掉）
      for (const fileId of otherFileIds) {
        try {
          const rec = await dbGet('files', fileId);
          if (!rec || !rec.blob) continue;
          const ext = rec.ext || (rec.name ? '.' + rec.name.split('.').pop() : '');
          let baseName = (rec.name || `附件_${fileId.slice(0, 6)}`).replace(/\.[^.]+$/, '');
          let fileName = `${baseName}_${fileId.slice(0, 4)}${ext}`;
          filesMap[fileId] = {
            kind: rec.kind || 'file',
            name: rec.name || `附件${ext}`,
            ext,
            createdAt: rec.createdAt || new Date().toISOString(),
            outline: await (async () => {
              try { const m = await import('../utils/outlineStore.js'); return m.getOutline(fileId); } catch { return null; }
            })(),
          };
          filesFolder.file(fileName, rec.blob);
          finalFileCount++;
        } catch (e) { console.warn('跳过损坏附件', fileId); }
      }
    }

    // 处理用户自定义上传的模板文件打包
    let templateFileName = null;
    if (exportStyles.templateFile) {
      templateFileName = exportStyles.templateFile.name;
      // 把用户上传的 PDF/DOC 放进 ZIP 根目录
      zip.file(`【附加模板】_${templateFileName}`, exportStyles.templateFile);

      // 加个说明文件，让用户解压时知道这是干嘛的
      zip.file('模板使用说明.txt', `您在此次导出中绑定了专属模板：${templateFileName}\n该文件已和您的复习数据一起打包，方便您在其它设备上使用。`);
    }

    const meta = {
      version: 9,
      schemaVersion: Number(localStorage.getItem('kg_schema_version') || 1),
      exportedAt: new Date().toISOString(),
      modules: keysToExport,
      template: templateFileName,
      stats: { images: finalImgCount, pdfs: finalPdfCount, files: finalFileCount },
      localData,
      imagesMap,
      pdfsMap,
      filesMap,
    };
    zip.file('meta.json', JSON.stringify(meta, null, 2));

    // 内嵌 HTML 打印版
    if (keysToExport.includes('kg_points')) {
      // 如果传入了模板文件，我们把文件名传给 buildPrintHTML，以便在 HTML 顶部做展示
      const htmlContent = await buildPrintHTML(exportTasks, exportChapters, exportPoints, fileNamePrefix, templateFileName);
      zip.file(`${fileNamePrefix}_复习打印版.html`, htmlContent);
    }

    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    downloadBlob(blob, `资料复习全量包_${new Date().toISOString().slice(0, 10)}.zip`);

  } catch (err) {
    console.error('导出详细错误:', err);
    toastError('导出失败: ' + (err.message || '未知错误'));
    alert('导出失败详情：\n' + err.stack);
  }
}

// ============ 抽离的公共函数：生成打印版 HTML ============
async function buildPrintHTML(exportTasks, exportChapters, exportPoints, fileNamePrefix, templateFileName = null) {
  let htmlContent = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${fileNamePrefix} - 打印版</title><style>
    body { font-family: 'PingFang SC', 'Microsoft YaHei', 'SimHei', sans-serif; line-height: 1.6; color: #000; max-width: 900px; margin: 0 auto; padding: 20px; }
    h1 { text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; }
    h2 { border-bottom: 2px solid #8ECAE6; padding-bottom: 4px; margin-top: 30px; page-break-after: avoid; }
    h3 { color: #333; margin-top: 20px; page-break-after: avoid; }
    
    /* 知识点卡片：把所有内容包在一起 */
    .point { margin-bottom: 24px; padding: 12px; border: 1px solid #eee; border-left: 4px solid #FFD166; border-radius: 6px; page-break-inside: avoid; background: #fff; }
    .point-title { font-size: 16px; font-weight: bold; margin-bottom: 8px; color: #333; }
    .explanation { color: #333; font-size: 14px; margin-bottom: 12px; background: #f9f9f9; padding: 8px; border-radius: 4px; }
    
    /* 附件相册网格 */
    .attachment-gallery { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
    .attachment-item { flex: 0 0 auto; max-width: 100%; border: 1px solid #ddd; border-radius: 4px; overflow: hidden; background: #fff; }
    .attachment-title { font-size: 12px; color: #555; text-align: center; padding: 4px; background: #f0f0f0; border-bottom: 1px solid #ddd; }
    .attachment-item img { max-width: 100%; max-height: 300px; object-fit: contain; display: block; }
    
    @media print { body { padding: 0; max-width: 100%; } }
  </style></head><body>\n`;

  htmlContent += `<h1>${fileNamePrefix} - 复习资料</h1>\n`;

  // 如果有模板文件，在标题下方插入一个提示框
  if (templateFileName) {
    htmlContent += `<div style="padding: 12px; margin-bottom: 20px; background: #f0f8ff; border-left: 4px solid #5FA8C7; border-radius: 4px; page-break-inside: avoid;">
      <strong style="color: #5FA8C7;">📎 当前排版样式提取自模板：</strong> ${templateFileName}<br>
      <span style="font-size: 12px; color: #666;">（原文件已随 ZIP 包一同保存，如遇排版差异，请以原模板为准）</span>
    </div>`;
  }

  for (const t of exportTasks) {
    const chs = exportChapters.filter(c => c.taskId === t.id);
    if (chs.length === 0) continue;
    htmlContent += `<h2>📚 ${t.name}</h2>\n`;

    for (const c of chs) {
      const pts = exportPoints.filter(p => p.chapterId === c.id);
      if (pts.length === 0) continue;
      htmlContent += `<h3>📖 ${c.name}</h3>\n`;

      for (const p of pts) {
        // 1. 先渲染知识点卡片外壳和标题
        htmlContent += `<div class="point">`;
        htmlContent += `<div class="point-title">${window.parseLinks ? window.parseLinks(p.content) : p.content}</div>`;

        // 2. 渲染解释
        const safeExplain = await hydrateForExport(p.explanation || '');
        if (safeExplain) {
          htmlContent += `<div class="explanation">${safeExplain.replace(/\n/g, '<br>')}</div>`;
        }

        // 3. 收集并渲染所有图片/PDF
        const allImageIds = [...(p.imageIds || []), ...(p.compositeImageIds || [])];
        if (allImageIds.length > 0) {
          htmlContent += `<div class="attachment-gallery">`;

          for (const imgId of allImageIds) {
            const rec = await dbGet('images', imgId);
            if (!rec) continue;

            if (rec.type === 'pdf_placeholder' && rec.pdfId) {
              const pdfRec = await dbGet('pdfs', rec.pdfId);
              if (pdfRec && pdfRec.blob) {
                try {
                  const buf = await pdfRec.blob.arrayBuffer();
                  const pdfjs = await window.pdfjsLib.getDocument({ data: buf }).promise;
                  const page = await pdfjs.getPage(1);
                  const vp = page.getViewport({ scale: 1.0 });
                  const canvas = document.createElement('canvas');
                  canvas.width = vp.width; canvas.height = vp.height;
                  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
                  const base64 = canvas.toDataURL('image/jpeg', 0.85);

                  htmlContent += `<div class="attachment-item">
                    <div class="attachment-title">📄 ${rec.pdfName || 'PDF'}</div>
                    <img src="${base64}">
                  </div>`;
                } catch (e) { console.warn('PDF转图失败', e); }
              }
            } else if (rec.annotatedBlob || rec.originalBlob) {
              const blob = rec.annotatedBlob || rec.originalBlob;
              const base64 = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.readAsDataURL(blob);
              });

              htmlContent += `<div class="attachment-item">
                <div class="attachment-title">🖼 图片</div>
                <img src="${base64}">
              </div>`;
            }
          }

          htmlContent += `</div>`; // 闭合相册容器
        }

        htmlContent += `</div>\n`; // 闭合知识点卡片
      }
    }
  }
  htmlContent += `</body></html>`;
  return htmlContent;
}

// ============ 统一下载封装 ============
async function downloadBlob(blob, filename) {
  if (window.showSaveFilePicker) {
    try {
      const ext = filename.split('.').pop().toLowerCase();
      let acceptType = 'application/octet-stream';
      if (ext === 'json') acceptType = 'application/json';
      if (ext === 'md') acceptType = 'text/markdown';
      if (ext === 'txt') acceptType = 'text/plain';
      if (ext === 'html') acceptType = 'text/html';
      if (ext === 'zip') acceptType = 'application/zip';
      if (ext === 'pdf') acceptType = 'application/pdf';

      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: '导出文件', accept: { [acceptType]: ['.' + ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      toastSuccess('文件已保存');
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename; //这里绝对忠实于传入的文件名，不会乱改后缀
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 2000);
  toastSuccess('已开始下载');
}

// ============ 导入弹窗 ============
export function openImportModal() {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 } }, [
    el('div', { class: 'confirm-box', style: { maxWidth: '480px', textAlign: 'center' } }, [
      el('h3', { text: '📥 导入数据' }),

      // 导入提示
      el('div', {
        style: { margin: '0 0 16px', padding: '10px', background: 'rgba(142, 202, 230, 0.1)', border: '1px solid rgba(142, 202, 230, 0.3)', borderRadius: '8px', fontSize: '12px', color: 'var(--primary-dark)', lineHeight: '1.5', textAlign: 'left' }
      }, [
        el('strong', { text: '💡 提示：' }),
        el('span', { text: '为了100%还原所有文字、图片和PDF，请上传由本系统导出的 .zip 包。' }),
        el('br'),
        el('span', { text: '如果导入 .md / .txt / .pdf 等外部文件，系统会尝试提取文字，但无法还原图片。' })
      ]),

      el('div', {
        id: 'drop-zone',
        style: { border: '2px dashed var(--primary)', borderRadius: '12px', padding: '40px 20px', background: 'rgba(142,202,230,0.05)', cursor: 'pointer', transition: 'all 0.2s', marginBottom: '20px' },
        onDragover: (e) => { e.preventDefault(); e.target.style.background = 'rgba(142,202,230,0.15)'; },
        onDragleave: (e) => { e.preventDefault(); e.target.style.background = 'rgba(142,202,230,0.05)'; },
        onDrop: (e) => {
          e.preventDefault();
          e.target.style.background = 'rgba(142,202,230,0.05)';
          const file = e.dataTransfer.files[0];
          if (file) doImportFile(file, mask);
        },
        onClick: () => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = '.zip,.json,.md,.txt,.html,.pdf';
          input.onchange = (e) => { if (e.target.files[0]) doImportFile(e.target.files[0], mask); };
          input.click();
        }
      }, [
        el('div', { style: { fontSize: '32px', marginBottom: '8px' }, text: '📁' }),
        el('div', { style: { fontWeight: '600', color: 'var(--primary-dark)' }, text: '点击选择或拖拽文件到此处' }),
      ]),
      el('div', { class: 'confirm-actions', style: { justifyContent: 'center' } }, [
        el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => mask.remove() })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}

async function doImportParse(file, mask) {
  if (!window.JSZip) { toastError('JSZip 未加载'); return; }
  toastSuccess('正在解析备份文件…');

  try {
    const zip = await JSZip.loadAsync(file);
    const metaFile = zip.file('meta.json');
    if (!metaFile) throw new Error('缺少 meta.json 数据');
    const meta = JSON.parse(await metaFile.async('string'));
    mask.remove();

    // 识别可用模块
    const availableModules = MODULES.filter(m => {
      if (m.key === 'images') return Object.keys(meta.imagesMap || {}).length > 0;
      if (m.key === 'pdfs') return Object.keys(meta.pdfsMap || {}).length > 0;
      return meta.localData && meta.localData[m.key];
    });

    const selected = new Set(availableModules.map(m => m.key));

    const confirmMask = el('div', { class: 'confirm-mask', style: { zIndex: 9999 } }, [
      el('div', { class: 'confirm-box', style: { maxWidth: '400px' } }, [
        el('h3', { text: '恢复哪些数据？' }),
        el('p', { style: { fontSize: '13px', color: 'var(--text-2)', marginBottom: '12px' }, text: '勾选你要恢复的模块：' }),
        el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '20px' } },
          availableModules.map(m => el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' } }, [
            el('input', { type: 'checkbox', checked: true, onChange: (e) => { if (e.target.checked) selected.add(m.key); else selected.delete(m.key); } }),
            el('span', { text: m.label })
          ]))
        ),
        el('div', { style: { fontSize: '12px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.1)', padding: '8px', borderRadius: '6px', marginBottom: '16px' } }, '✨ 安全合并模式：不会覆盖旧数据，同名内容会自动加上序号。'),
        el('div', { class: 'confirm-actions' }, [
          el('button', { class: 'btn btn-ghost', text: '取消', onClick: () => confirmMask.remove() }),
          el('button', {
            class: 'btn btn-primary', text: '确定恢复',
            onClick: async () => {
              if (selected.size === 0) { toastError('至少选一项'); return; }
              confirmMask.remove();
              await doImportApply(zip, meta, Array.from(selected));
            }
          })
        ])
      ])
    ]);
    document.body.appendChild(confirmMask);

  } catch (err) {
    console.error(err);
    toastError('解析失败：' + err.message);
  }
}

async function doImportApply(zip, meta, selectedModules) {
  window.__importing = true;
  try {
    // 1. 取出当前所有的本地数据
    const currentTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
    const currentChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
    const currentPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

    // 2. 提取备份数据
    const importTasks = meta.localData?.kg_tasks || [];
    const importChapters = meta.localData?.kg_chapters || [];
    const importPoints = meta.localData?.kg_points || [];

    const taskIdMap = {};
    const chapterIdMap = {};

    // ============ 工具函数 ============
    function getUniqueName(baseName, existingNames, suffix = '') {
      let cleanBase = String(baseName || '未命名').replace(/\s*\((?:导入|副本)?\d*\)$/g, '').replace(/\s*\(副本\)$/g, '').trim();
      if (!cleanBase) cleanBase = baseName || '未命名';
      if (!existingNames.includes(cleanBase)) return cleanBase;
      let counter = 1;
      let newName = `${cleanBase} (${counter})`;
      while (existingNames.includes(newName)) { counter++; newName = `${cleanBase} (${counter})`; }
      return newName;
    }

    const getPureText = (html) => {
      if (!html) return '';
      const div = document.createElement('div');
      div.innerHTML = html;
      return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
    };

    // ============ 1.5 重名预检（强制分步版） ============
    let decisions = { tasks: new Map(), chapters: new Map(), points: new Map() };
    let customNames = new Map();
    let step = 1; // 1 = 文件夹，2 = 卡片

    while (step <= 2) {
      if (step === 1) {
        // --- 第一步：检测文件夹 ---
        const taskConflicts = [];
        const taskNameMap = new Map();
        currentTasks.filter(t => !t.deletedAt).forEach(t => taskNameMap.set(`${t.parentId || '__root__'}::${t.name}`, t));
        importTasks.forEach(t => {
          const key = `${t.parentId || '__root__'}::${t.name}`;
          if (taskNameMap.has(key)) {
            taskConflicts.push({ incoming: t, existing: taskNameMap.get(key), type: 'task' });
          }
        });

        if (taskConflicts.length > 0) {
          const result = await showConflictResolver(
            { tasks: taskConflicts, chapters: [], points: [] },
            [
              { text: '取消导入', action: 'cancel', class: 'btn-ghost' },
              { text: '下一步 ➡', action: 'next', class: 'btn-primary' }
            ]
          );
          if (!result || result.action === 'cancel') { window.__importing = false; return; }
          // 合并决策
          if (result.decisions?.tasks) result.decisions.tasks.forEach((v, k) => decisions.tasks.set(k, v));
          if (result.customNames) result.customNames.forEach((v, k) => customNames.set(k, v));
        }
        step = 2;

      } else if (step === 2) {
        // --- 第二步：强制检测所有卡片（不管附名还是覆盖） ---
        // 我们先算出目标文件夹映射（用于查重）
        const previewTaskIdMap = {};
        importTasks.forEach(t => {
          const decision = decisions?.tasks?.get(t.id) || 'rename';
          if (decision === 'skip') {
            previewTaskIdMap[t.id] = null;
          } else if (decision === 'overwrite') {
            const existing = currentTasks.find(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null) && x.name === t.name);
            previewTaskIdMap[t.id] = existing ? existing.id : t.id;
          } else {
            previewTaskIdMap[t.id] = 'NEW_FOLDER_PLACEHOLDER'; // 新文件夹
          }
        });

        const pointConflicts = [];
        const pointTextMap = new Map();
        currentPoints.filter(p => !p.deletedAt).forEach(p => {
          const owner = p.taskId || p.chapterId || '__none__';
          pointTextMap.set(`${owner}::${getPureText(p.content)}`, p);
        });

        importPoints.forEach(p => {
          const targetTaskId = previewTaskIdMap[p.taskId];
          if (!targetTaskId) return; // 父文件夹被忽略

          // 如果要去的是全新的文件夹（NEW_FOLDER_PLACEHOLDER），我们依然把它列为“待确认冲突”。
          // 这样你就可以在第二步里，强制给它改名，或者选择覆盖/忽略！
          if (targetTaskId === 'NEW_FOLDER_PLACEHOLDER') {
            // 因为是新文件夹，不存在老数据，existing 给个空壳占位即可
            pointConflicts.push({ incoming: p, existing: { content: '（全新文件夹，无重名）' }, type: 'point' });
          } else {
            // 去老文件夹，正常对比
            const key = `${targetTaskId}::${getPureText(p.content)}`;
            if (pointTextMap.has(key)) {
              pointConflicts.push({ incoming: p, existing: pointTextMap.get(key), type: 'point' });
            }
          }
        });

        if (pointConflicts.length > 0) {
          const result = await showConflictResolver(
            { tasks: [], chapters: [], points: pointConflicts },
            [
              { text: '取消导入', action: 'cancel', class: 'btn-ghost' },
              { text: '⬅ 上一步', action: 'back', class: 'btn-ghost' },
              { text: '完成导入', action: 'finish', class: 'btn-primary' }
            ]
          );
          if (!result || result.action === 'cancel') { window.__importing = false; return; }

          if (result.action === 'back') {
            step = 1; // 回到第一步
            continue;
          }

          if (result.decisions?.points) result.decisions.points.forEach((v, k) => decisions.points.set(k, v));
          if (result.customNames) result.customNames.forEach((v, k) => customNames.set(k, v));
        }
        break; // 完成预检
      }
    }

    window.__finalDecisions = decisions;
    window.__customImportNames = customNames;

    // ============ 2. 处理任务 ============
    for (const t of importTasks) {
      const decision = window.__finalDecisions?.tasks?.get(t.id) || 'rename';
      if (decision === 'skip') { taskIdMap[t.id] = null; continue; }

      const existing = currentTasks.find(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null) && x.name === t.name);

      if (decision === 'overwrite' && existing) {
        Object.assign(existing, t, { id: existing.id, parentId: t.parentId || null, updatedAt: new Date().toISOString() });
        taskIdMap[t.id] = existing.id;
        continue;
      }

      const newId = crypto.randomUUID();
      taskIdMap[t.id] = newId;
      const siblingNames = currentTasks.filter(x => !x.deletedAt && (x.parentId || null) === (t.parentId || null)).map(x => x.name);
      const uniqueName = window.__customImportNames?.get(t.id) || getUniqueName(t.name, siblingNames);

      currentTasks.push({ ...t, id: newId, name: uniqueName, parentId: t.parentId || null });
    }

    // ============ 3. 处理章节 ============
    for (const c of importChapters) {
      if (taskIdMap[c.taskId] === null) { chapterIdMap[c.id] = null; continue; }
      const finalTaskId = taskIdMap[c.taskId];

      // 如果没有匹配到任务，直接跳过该章节
      if (!finalTaskId) { chapterIdMap[c.id] = null; continue; }

      const decision = window.__finalDecisions?.chapters?.get(c.id) || 'rename';
      if (decision === 'skip') { chapterIdMap[c.id] = null; continue; }

      const existing = currentChapters.find(x => !x.deletedAt && x.taskId === finalTaskId && x.name === c.name);

      if (decision === 'overwrite' && existing) {
        Object.assign(existing, c, { id: existing.id, taskId: finalTaskId, updatedAt: new Date().toISOString() });
        chapterIdMap[c.id] = existing.id;
        continue;
      }

      const newId = crypto.randomUUID();
      chapterIdMap[c.id] = newId;
      const siblingNames = currentChapters.filter(x => !x.deletedAt && x.taskId === finalTaskId).map(x => x.name);
      const uniqueName = window.__customImportNames?.get(c.id) || getUniqueName(c.name, siblingNames);

      currentChapters.push({ ...c, id: newId, taskId: finalTaskId, name: uniqueName });
    }

    // ============ 4. 处理知识点 ============
    for (const p of importPoints) {
      if (chapterIdMap[p.chapterId] === null || taskIdMap[p.taskId] === null) continue;
      const finalTaskId = taskIdMap[p.taskId];
      if (!finalTaskId) continue;

      const decision = window.__finalDecisions?.points?.get(p.id) || 'rename';
      if (decision === 'skip') continue;

      let rawText = getPureText(p.content);

      // 如果用户自定义了名字，优先使用
      let finalContent = window.__customImportNames?.get(p.id) || p.content;

      // 如果用户选了覆盖
      if (decision === 'overwrite') {
        const existing = currentPoints.find(x => {
          if (x.deletedAt) return false;
          const ownerMatch = (x.taskId === finalTaskId) || (x.chapterId === finalTaskId);
          return ownerMatch && getPureText(x.content) === rawText;
        });

        if (existing) {
          // 覆盖旧卡片
          Object.assign(existing, p, {
            id: existing.id,
            taskId: finalTaskId,
            chapterId: finalTaskId,
            contentFormat: p.contentFormat || 'html',
            explanationFormat: p.explanationFormat || (String(p.explanation || '').trim().startsWith('<') ? 'html' : (p.explanation ? 'text' : 'html')),
            updatedAt: new Date().toISOString()
          });
          continue;
        }
      }

      // 附名 / 新文件夹 / 忽略之外的正常新建
      currentPoints.push({
        ...p,
        id: crypto.randomUUID(),
        taskId: finalTaskId,
        chapterId: finalTaskId,
        content: finalContent,
        contentFormat: p.contentFormat || 'html',
        explanationFormat: p.explanationFormat || (String(p.explanation || '').trim().startsWith('<') ? 'html' : (p.explanation ? 'text' : 'html'))
      });
    }

    // ============ 5a. 先导 PDF ============
    const pdfIdMap = {};
    if (selectedModules.includes('pdfs') || selectedModules.includes('images')) {
      const pdfFolder = zip.folder('pdfs');
      if (pdfFolder) {
        const pdfFiles = [];
        pdfFolder.forEach((path, f) => { if (!f.dir) pdfFiles.push(f); });
        const { dbAll } = await import('../db.js');
        const existingPdfs = await dbAll('pdfs');
        const existingNames = existingPdfs.map(p => p.name);

        for (const file of pdfFiles) {
          const match = file.name.match(/_([a-zA-Z0-9]{4})\.pdf$/);
          if (!match) continue;
          const oldPdfId = match[1];
          const newPdfId = crypto.randomUUID();
          pdfIdMap[oldPdfId] = newPdfId;

          const pdfBlob = await file.async('blob');
          const pdfMeta = meta.pdfsMap[oldPdfId] || {};

          let finalName = pdfMeta.name || '导入的文档.pdf';
          if (existingNames.includes(finalName)) {
            const extIdx = finalName.lastIndexOf('.');
            const base = extIdx > -1 ? finalName.slice(0, extIdx) : finalName;
            const ext = extIdx > -1 ? finalName.slice(extIdx) : '.pdf';
            let counter = 1;
            while (existingNames.includes(`${base}(${counter})${ext}`)) { counter++; }
            finalName = `${base}(${counter})${ext}`;
          }
          existingNames.push(finalName);

          await dbPut('pdfs', { id: newPdfId, blob: pdfBlob, name: finalName, createdAt: pdfMeta.createdAt || new Date().toISOString() });
        }
      }
    }

    // ============ 5a-2. 导入 DOC/ZIP/其他附件 ============
    const otherFileIdMap = {};
    if (selectedModules.includes('files')) {
      const filesFolder = zip.folder('files');
      if (filesFolder) {
        const files = [];
        filesFolder.forEach((path, f) => { if (!f.dir) files.push(f); });
        const { dbAll } = await import('../db.js');
        const existingFiles = await dbAll('attachments');
        const existingNames = new Set(existingFiles.map(f => f.name || ''));

        for (const file of files) {
          const match = file.name.match(/_([a-zA-Z0-9]{4})(\.[^.]+)?$/);
          if (!match) continue;
          const oldFileId = match[1];
          const newFileId = crypto.randomUUID();
          otherFileIdMap[oldFileId] = newFileId;

          const blob = await file.async('blob');
          const fileMeta = meta.filesMap?.[oldFileId] || {};
          let finalName = fileMeta.name || `导入附件${match[2] || ''}`;
          if (existingNames.has(finalName)) {
            const extIdx = finalName.lastIndexOf('.');
            const base = extIdx > -1 ? finalName.slice(0, extIdx) : finalName;
            const ext = extIdx > -1 ? finalName.slice(extIdx) : '';
            let counter = 1;
            while (existingNames.has(`${base}(${counter})${ext}`)) { counter++; }
            finalName = `${base}(${counter})${ext}`;
          }
          existingNames.add(finalName);

          await dbPut('attachments', {
            id: newFileId, blob, name: finalName,
            kind: fileMeta.kind || 'file', ext: fileMeta.ext || match[2] || '',
            createdAt: fileMeta.createdAt || new Date().toISOString(),
          });
        }
      }
    }

    // ============ 5b. 再导图片 ============
    if (selectedModules.includes('images')) {
      const imgFolder = zip.folder('images');
      if (imgFolder) {
        const imgFiles = [];
        imgFolder.forEach((path, f) => { if (!f.dir) imgFiles.push(f); });
        const groupedImages = {};
        imgFiles.forEach(f => {
          const match = f.name.match(/(.+)_([a-zA-Z0-9]{4})_(original|annotated|stroke|paperstroke)\.png$/);
          if (match) {
            const id = match[2];
            if (!groupedImages[id]) groupedImages[id] = {};
            groupedImages[id][match[3]] = f;
          }
        });

        for (const id of Object.keys(groupedImages)) {
          const group = groupedImages[id];
          const imgMeta = meta.imagesMap[id] || {};
          let originalBlob = null, annotatedBlob = null, strokeBlob = null, paperStrokeBlob = null;
          if (group.original) originalBlob = await group.original.async('blob');
          if (group.annotated) annotatedBlob = await group.annotated.async('blob');
          if (group.stroke) strokeBlob = await group.stroke.async('blob');
          if (group.paperstroke) paperStrokeBlob = await group.paperstroke.async('blob');

          const mappedPdfId = imgMeta.pdfId ? (pdfIdMap[imgMeta.pdfId] || imgMeta.pdfId) : null;

          await dbPut('images', {
            id: id, name: imgMeta.name || `导入图片_${id.slice(0, 4)}`,
            originalBlob: originalBlob || annotatedBlob, annotatedBlob: annotatedBlob || originalBlob,
            strokeBlob: strokeBlob || undefined, paperStrokeBlob: paperStrokeBlob || undefined,
            width: imgMeta.width || 800, height: imgMeta.height || 600, dpr: imgMeta.dpr || 1,
            source: imgMeta.source || 'imported', group: imgMeta.group || '',
            type: imgMeta.type || 'image', pdfId: mappedPdfId, pdfName: imgMeta.pdfName || '',
            createdAt: imgMeta.createdAt || new Date().toISOString()
          });
        }
      }
    }

    // ============ 5c. 重建 PDF 引用 ============
    if (Object.keys(pdfIdMap).length > 0) {
      currentPoints.forEach(p => {
        if (Array.isArray(p.pdfFiles)) p.pdfFiles = p.pdfFiles.map(pf => ({ ...pf, id: pdfIdMap[pf.id] || pf.id }));
      });
    }

    // 重建 attachments[].storedFileId
    if (Object.keys(otherFileIdMap).length > 0) {
      currentPoints.forEach(p => {
        if (Array.isArray(p.attachments)) {
          p.attachments = p.attachments.map(a => ({ ...a, storedFileId: otherFileIdMap[a.storedFileId] || a.storedFileId }));
        }
      });
    }

    // ============ 6. 还原大纲 / 书签 / 胶带 / 纸张 / 文字 ============
    const { saveOutline, saveBookmarks } = await import('../utils/outlineStore.js');
    const fileIdMap = {};
    Object.assign(fileIdMap, pdfIdMap || {});
    if (typeof otherFileIdMap === 'object' && otherFileIdMap) Object.assign(fileIdMap, otherFileIdMap);

    const importOutlines = meta.localData?.kg_outlines || meta.localData?.kg_pdf_outlines || {};
    Object.entries(importOutlines).forEach(([oldFileId, val]) => {
      saveOutline(fileIdMap[oldFileId] || oldFileId, val);
    });

    const importBookmarks = meta.localData?.kg_outline_bookmarks || {};
    Object.entries(importBookmarks).forEach(([oldFileId, val]) => {
      saveBookmarks(fileIdMap[oldFileId] || oldFileId, val);
    });

    const restorePrefixed = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      Object.entries(obj).forEach(([k, v]) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } });
    };
    restorePrefixed(meta.localData?.kg_tape);
    restorePrefixed(meta.localData?.kg_paper);
    restorePrefixed(meta.localData?.kg_text);

    // ============ 7. 兜底 ============
    currentPoints.forEach(p => {
      if (p.contentFormat === undefined) p.contentFormat = String(p.content || '').includes('<') ? 'html' : 'text';
      if (p.explanationFormat === undefined) {
        const s = String(p.explanation || '').trim();
        p.explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
      }
      if (p.outline === undefined) p.outline = null;
    });

    // ============ 8. 保存 ============
    localStorage.setItem('kg_tasks', JSON.stringify(currentTasks));
    localStorage.setItem('kg_chapters', JSON.stringify(currentChapters));
    localStorage.setItem('kg_points', JSON.stringify(currentPoints));

    window.__importing = false;
    toastSuccess('安全合并成功！1秒后刷新…');
    setTimeout(() => window.location.reload(), 1000);

  } catch (err) {
    console.error(err);
    toastError('恢复失败：' + err.message);
    window.__importing = false;
  }
}

async function doImportFile(file, mask) {
  const ext = file.name.split('.').pop().toLowerCase();
  mask.remove();

  if (ext === 'zip') {
    // 👉 走原有 ZIP 恢复逻辑
    doImportParse(file, el('div'));
  }
  else if (ext === 'json') {
    toastSuccess('正在解析 JSON 数据...');
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      // 兼容两种结构：纯数据对象，或者备份包里的 localData
      const tasks = data.tasks || data.localData?.kg_tasks || [];
      const chapters = data.chapters || data.localData?.kg_chapters || [];
      const points = data.points || data.localData?.kg_points || [];

      if (tasks.length === 0 && chapters.length === 0 && points.length === 0) {
        toastError('JSON 内未找到有效知识点数据'); return;
      }

      // 导入逻辑（按 ID 合并）
      mergeImportedData(tasks, chapters, points);
    } catch (e) { toastError('JSON 解析失败：' + e.message); }
  }
  else if (ext === 'md' || ext === 'txt') {
    toastSuccess('正在解析文本...');
    try {
      const text = await file.text();
      parseMarkdownOrText(text, file.name.replace(/\.[^/.]+$/, ""));
    } catch (e) { toastError('读取失败：' + e.message); }
  }
  else if (ext === 'html') {
    toastSuccess('正在解析 HTML...');
    try {
      const text = await file.text();
      parseHtml(text, file.name.replace(/\.[^/.]+$/, ""));
    } catch (e) { toastError('读取失败：' + e.message); }
  }
  else if (ext === 'pdf') {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
      el('div', { class: 'confirm-box', style: { maxWidth: '340px', textAlign: 'center' } }, [
        el('h3', { text: '📄 正在解析 PDF' }),
        el('div', { id: 'pdf-import-status', style: { fontSize: '13px', color: 'var(--text-2)', margin: '16px 0' }, text: '准备中...' }),
        el('div', { style: { width: '100%', height: '8px', background: '#eee', borderRadius: '4px', overflow: 'hidden' } }, [
          el('div', { id: 'pdf-import-bar', style: { width: '0%', height: '100%', background: 'var(--primary)', transition: 'width 0.2s' } })
        ])
      ])
    ]);
    document.body.appendChild(mask);

    const statusEl = document.getElementById('pdf-import-status');
    const barEl = document.getElementById('pdf-import-bar');

    try {
      const buf = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
      const total = pdf.numPages;

      let fullText = '';
      const pageImages = []; //存储每一页的截图

      for (let i = 1; i <= total; i++) {
        statusEl.textContent = `正在读取第 ${i} / ${total} 页...`;
        barEl.style.width = `${Math.round((i / total) * 100)}%`;

        const page = await pdf.getPage(i);

        // 1. 渲染整页为高清图片并存库
        const vp = page.getViewport({ scale: 2 });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;

        const imgBlob = await new Promise(r => c.toBlob(r, 'image/png'));
        const imgId = crypto.randomUUID();
        await dbPut('images', {
          id: imgId, originalBlob: imgBlob, annotatedBlob: imgBlob,
          width: c.width, height: c.height, dpr: 2, createdAt: new Date().toISOString()
        });
        pageImages.push(imgId); // 存下图片 ID 供后面绑定

        // 2. 尝试提取文字
        const content = await page.getTextContent();
        let pageText = content.items.map(item => item.str).join(' ').trim();

        // 3. 如果没文字，用 OCR 提取
        if (pageText.length < 10) {
          statusEl.textContent = `第 ${i} / ${total} 页无原生文字，正在进行 OCR 识别...`;
          const result = await window.Tesseract.recognize(imgBlob, 'chi_sim+eng', {
            logger: m => {
              if (m.status === 'recognizing text') {
                statusEl.textContent = `第 ${i} / ${total} 页 OCR 识别中... ${Math.round(m.progress * 100)}%`;
              }
            }
          });
          pageText = result.data.text.trim();
        }

        fullText += pageText + '\n\n';
      }

      mask.remove();

      if (!fullText.trim()) {
        toastError('未识别到任何有效文字');
        return;
      }

      //将识别出的文字和生成的整页截图一起传给解析器
      await parseMarkdownOrText(fullText, file.name.replace(/\.[^/.]+$/, ""), pageImages);

    } catch (e) {
      mask.remove();
      console.error(e);
      toastError('PDF 解析失败：' + e.message);
    }
  }
  else {
    toastError('不支持的文件格式');
  }
}

//智能解析纯文本 / Markdown（支持提取图片）
async function parseMarkdownOrText(text, filename, images = []) {
  const lines = text.split('\n');
  const pointsToAdd = [];
  let currentContent = '';

  lines.forEach(line => {
    line = line.trim();
    if (line.startsWith('#') || line.startsWith('===') || line.startsWith('---')) {
      if (currentContent) { pointsToAdd.push(currentContent); currentContent = ''; }
      return;
    }
    if (line === '') {
      if (currentContent) { pointsToAdd.push(currentContent); currentContent = ''; }
    } else {
      const cleanLine = line.replace(/^(\d+\.|\-|\*)\s*/, '');
      currentContent += (currentContent ? '\n' : '') + cleanLine;
    }
  });
  if (currentContent) pointsToAdd.push(currentContent);

  if (pointsToAdd.length === 0) { toastError('未找到有效文本'); return; }

  const task = store.createTask({ name: `导入_${filename}` });
  const chapter = store.createChapter({ taskId: task.id, name: '导入内容' });

  //遍历生成知识点，并分配图片
  for (let i = 0; i < pointsToAdd.length; i++) {
    const content = pointsToAdd[i].slice(0, 1000);
    const imageIds = [];

    // 如果传入了图片（针对 PDF 的整页截图，或者 HTML 里的图）
    // 这里我们做简单映射：如果图片数量等于段落数量，就一一对应；
    // 否则，如果只有一张图，就全给第一个知识点。
    if (images.length > 0) {
      if (images.length === pointsToAdd.length) {
        imageIds.push(images[i]);
      } else if (images.length === 1) {
        imageIds.push(images[0]);
      } else {
        // 多图多段落随机分配，或者按比例分配
        imageIds.push(images[Math.floor(i * images.length / pointsToAdd.length)]);
      }
    }

    store.createPoint({
      chapterId: chapter.id,
      content: content,
      imageIds: imageIds //存入图文附件
    });
  }

  toastSuccess(`成功导入 ${pointsToAdd.length} 个知识点！${images.length > 0 ? `(包含 ${images.length} 张截图)` : ''}`);
  setTimeout(() => window.location.reload(), 1000);
}

//智能解析 HTML
function parseHtml(html, filename) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  // 获取所有文本内容
  const text = doc.body.innerText || doc.body.textContent || '';
  parseMarkdownOrText(text, filename);
}

// JSON 合并逻辑（带重名弹窗 + 决策执行）
async function mergeImportedData(tasks, chapters, points) {
  const existingTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
  const existingChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
  const existingPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

  const taskIdMap = {};
  const chapterIdMap = {};

  // ============ 工具函数 ============
  const getUniqueName = (baseName, usedSet, suffix = '') => {
    let cleanBase = String(baseName || '未命名').replace(/\s*\((?:导入|副本)?\d*\)$/g, '').replace(/\s*\(副本\)$/g, '').trim();
    if (!cleanBase) cleanBase = baseName || '未命名';
    if (!usedSet.has(cleanBase)) return cleanBase;
    let counter = 1;
    let name = `${cleanBase} (${counter})`;
    while (usedSet.has(name)) { counter++; name = `${cleanBase} (${counter})`; }
    return name;
  };

  const getPureText = (html) => {
    if (!html) return '';
    const div = document.createElement('div');
    div.innerHTML = html;
    return (div.textContent || div.innerText || '').replace(/\s+/g, '').trim();
  };

  // ============ 1. 重名预检 ============
  const conflicts = { tasks: [], chapters: [], points: [] };

  const taskNameMap = new Map();
  existingTasks.filter(t => !t.deletedAt).forEach(t => {
    taskNameMap.set(`${t.parentId || '__root__'}::${t.name}`, t);
  });
  tasks.forEach(t => {
    const key = `${t.parentId || '__root__'}::${t.name || '未命名文件夹'}`;
    if (taskNameMap.has(key)) conflicts.tasks.push({ incoming: t, existing: taskNameMap.get(key), type: 'task' });
  });

  const chapterNameMap = new Map();
  existingChapters.filter(c => !c.deletedAt).forEach(c => {
    chapterNameMap.set(`${c.taskId}::${c.name}`, c);
  });
  chapters.forEach(c => {
    const key = `${c.taskId}::${c.name || '未命名章节'}`;
    if (chapterNameMap.has(key)) conflicts.chapters.push({ incoming: c, existing: chapterNameMap.get(key), type: 'chapter' });
  });

  const pointTextMap = new Map();
  existingPoints.filter(p => !p.deletedAt).forEach(p => {
    const owner = p.taskId || p.chapterId || '__none__';
    pointTextMap.set(`${owner}::${getPureText(p.content)}`, p);
  });
  points.forEach(p => {
    // 只有当目标文件夹是确定的（说明它没有冲突，或者本来就是全新文件夹），才去比对里面有没有同名卡片
    const owner = targetTaskId || targetChapterId || '__none__';
    const key = `${owner}::${getPureText(p.content)}`;
    if (pointTextMap.has(key)) {
      conflicts.points.push({ incoming: p, existing: pointTextMap.get(key), type: 'point' });
    }
  });

  const totalConflicts = conflicts.tasks.length + conflicts.chapters.length + conflicts.points.length;
  let decisions = null;
  let customNames = null;

  if (totalConflicts > 0) {
    const result = await showConflictResolver(conflicts);
    if (!result) return; // 取消导入
    decisions = result.decisions;
    customNames = result.customNames;
  }

  // ============ 2. 处理任务 ============
  const existingTaskIds = new Set(existingTasks.map(t => t.id));
  const existingTaskNames = new Set(existingTasks.map(t => t.name || ''));
  const newTasks = [];

  tasks.forEach(t => {
    if (!t || !t.id) return;
    const decision = decisions?.tasks?.get(t.id) || 'rename';

    const existing = existingTasks.find(x =>
      !x.deletedAt &&
      (x.parentId || null) === (t.parentId || null) &&
      x.name === t.name
    );

    if (decision === 'skip') {
      taskIdMap[t.id] = null;
      return;
    }

    // 覆盖模式：保留原 ID 和名字
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, t, { id: existing.id, updatedAt: new Date().toISOString() });
      taskIdMap[t.id] = existing.id;
      return;
    }

    // 附名模式
    const customName = customNames?.get(t.id);
    const finalName = customName || getUniqueName(t.name || '未命名文件夹', existingTaskNames);
    existingTaskNames.add(finalName);

    const newId = existingTaskIds.has(t.id) ? crypto.randomUUID() : t.id;
    taskIdMap[t.id] = newId;
    newTasks.push({ ...t, id: newId, name: finalName, createdAt: t.createdAt || new Date().toISOString() });
  });

  // ============ 3. 处理章节 ============
  const existingChapterIds = new Set(existingChapters.map(c => c.id));
  const newChapters = [];
  const chapterNamesByTask = {};
  existingChapters.forEach(c => {
    const tid = c.taskId || '__none__';
    (chapterNamesByTask[tid] = chapterNamesByTask[tid] || new Set()).add(c.name || '');
  });

  chapters.forEach(c => {
    if (!c || !c.id) return;
    if (taskIdMap[c.taskId] === null) { chapterIdMap[c.id] = null; return; }

    const decision = decisions?.chapters?.get(c.id) || 'rename';

    // 强制使用映射后的任务 ID
    const mappedTaskId = taskIdMap[c.taskId];
    if (!mappedTaskId) { chapterIdMap[c.id] = null; return; }

    const nameSet = (chapterNamesByTask[mappedTaskId] = chapterNamesByTask[mappedTaskId] || new Set());
    const existing = existingChapters.find(x => !x.deletedAt && x.taskId === mappedTaskId && x.name === c.name);

    if (decision === 'skip') { chapterIdMap[c.id] = null; return; }

    // 覆盖模式
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, c, { id: existing.id, taskId: mappedTaskId, updatedAt: new Date().toISOString() });
      chapterIdMap[c.id] = existing.id;
      return;
    }

    // 附名模式
    const customName = customNames?.get(c.id);
    const finalName = customName || getUniqueName(c.name || '未命名章节', nameSet);
    nameSet.add(finalName);

    const newId = existingChapterIds.has(c.id) ? crypto.randomUUID() : c.id;
    chapterIdMap[c.id] = newId;
    newChapters.push({ ...c, id: newId, taskId: mappedTaskId, name: finalName, createdAt: c.createdAt || new Date().toISOString() });
  });

  // ============ 4. 处理知识点 ============
  const existingPointIds = new Set(existingPoints.map(p => p.id));
  const newPoints = [];

  // 仅基于 mappedTaskId 来归类
  const contentByTask = {};
  existingPoints.forEach(p => {
    if (p.deletedAt) return;
    const k = p.taskId || p.chapterId || '__none__';
    (contentByTask[k] = contentByTask[k] || new Set()).add(getPureText(p.content));
  });

  points.forEach(p => {
    if (!p || !p.id) return;
    if (chapterIdMap[p.chapterId] === null || taskIdMap[p.taskId] === null) return;

    const decision = decisions?.points?.get(p.id) || 'rename';

    // 强制使用映射后的归属，丢弃所有原 p.taskId
    const finalTaskId = taskIdMap[p.taskId];
    if (!finalTaskId) return;

    const set = (contentByTask[finalTaskId] = contentByTask[finalTaskId] || new Set());
    const pure = getPureText(p.content);

    // 严格在当前目标 task 下找重名
    const existing = existingPoints.find(x => {
      if (x.deletedAt) return false;
      // 强制双向匹配一致性
      const ownerMatch = (x.taskId === finalTaskId) || (x.chapterId === finalTaskId);
      return ownerMatch && getPureText(x.content) === pure;
    });

    if (decision === 'skip') return;

    // 覆盖模式：保留原名，覆盖内容
    // 如果选了覆盖，且找到了同名卡片
    if (decision === 'overwrite' && existing) {
      Object.assign(existing, p, {
        id: existing.id,
        taskId: finalTaskId,
        chapterId: finalTaskId,
        updatedAt: new Date().toISOString()
      });
      return; // 👈 注意：在 forEach 里，return 就等同于 continue，直接进入下一张卡片
    }

    // 附名模式
    let finalContent = customNames?.get(p.id) || p.content || '';
    if (!customNames?.has(p.id) && pure) {
      let counter = 1;
      let candidate = `${finalContent} (${counter})`;
      while (currentPoints.some(x =>
        !x.deletedAt &&
        ((x.taskId === finalTaskId) || (x.chapterId === finalTaskId)) &&
        getPureText(x.content) === getPureText(candidate)
      ) || set.has(getPureText(candidate))) {
        counter++;
        candidate = `${finalContent} (${counter})`;
        if (counter > 500) break;
      }
      finalContent = candidate;
    }

    set.add(getPureText(finalContent));

    // format 兜底
    let contentFormat = p.contentFormat;
    if (contentFormat === undefined) contentFormat = String(p.content || '').includes('<') ? 'html' : 'text';
    let explanationFormat = p.explanationFormat;
    if (explanationFormat === undefined) {
      const s = String(p.explanation || '').trim();
      explanationFormat = (s.startsWith('<') || s.includes('class="')) ? 'html' : (s ? 'text' : 'html');
    }

    const newId = existingPointIds.has(p.id) ? crypto.randomUUID() : p.id;
    newPoints.push({
      ...p,
      id: newId,
      taskId: finalTaskId,
      chapterId: finalTaskId, // 强制保持一致
      content: finalContent,
      contentFormat,
      explanationFormat,
      outline: p.outline === undefined ? null : p.outline,
    });
  });

  // ============ 5. 保存 ============
  localStorage.setItem('kg_tasks', JSON.stringify([...existingTasks, ...newTasks]));
  localStorage.setItem('kg_chapters', JSON.stringify([...existingChapters, ...newChapters]));
  localStorage.setItem('kg_points', JSON.stringify([...existingPoints, ...newPoints]));

  toastSuccess(`成功导入 ${newTasks.length} 任务, ${newChapters.length} 章节, ${newPoints.length} 知识点！`);
  setTimeout(() => window.location.reload(), 1000);
}

// ============ 导入重名冲突处理弹窗 ============
function showConflictResolver(conflicts, footerButtons = []) {
  return new Promise((resolve) => {
    const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } });
    const box = el('div', {
      class: 'confirm-box',
      style: { maxWidth: '680px', width: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: '16px' }
    });

    const decisions = { tasks: new Map(), chapters: new Map(), points: new Map() };
    const customNames = new Map();

    const initDecision = (type, items) => {
      items.forEach(it => decisions[type].set(it.incoming.id, 'rename'));
    };
    initDecision('tasks', conflicts.tasks);
    initDecision('chapters', conflicts.chapters);
    initDecision('points', conflicts.points);

    const total = conflicts.tasks.length + conflicts.chapters.length + conflicts.points.length;

    // 区分步骤标题
    const isFirstStep = conflicts.tasks.length > 0;
    const titleText = isFirstStep ? `第 1 步：处理文件夹重名 (${total}处)` : `第 2 步：处理卡片内容 (${total}处)`;

    box.appendChild(el('h3', {
      text: `⚠️ ${titleText}`,
      style: { margin: '0 0 6px 0', fontSize: '16px' }
    }));

    // 说明文字
    box.appendChild(el('div', {
      text: isFirstStep ? '选好文件夹的处理方式后，请点“下一步”检查卡片。' : '可以在这里对卡片改名、忽略，或覆盖原有卡片。',
      style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '10px' }
    }));

    // 全局工具栏
    const toolbar = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px', borderBottom: '1px dashed rgba(0,0,0,.1)', paddingBottom: '10px' } });
    const makeBatchBtn = (label, value, color) => el('button', {
      class: 'btn btn-sm btn-ghost', text: label, style: { fontSize: '12px', padding: '4px 10px', background: color || 'var(--bg)' },
      onClick: () => {
        ['tasks', 'chapters', 'points'].forEach(type => conflicts[type].forEach(it => decisions[type].set(it.incoming.id, value)));
        renderList();
      }
    });
    toolbar.appendChild(makeBatchBtn('✅ 全部新建(附名)', 'rename', 'rgba(142,202,230,.15)'));
    toolbar.appendChild(makeBatchBtn('🔄 全部覆盖旧项', 'overwrite', 'rgba(255,209,102,.15)'));
    toolbar.appendChild(makeBatchBtn('⏭ 全部忽略', 'skip', 'rgba(239,71,111,.1)'));
    box.appendChild(toolbar);

    const listWrap = el('div', { style: { flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' } });

    const renderGroup = (title, type, items) => {
      if (items.length === 0) return null;
      const group = el('div', { style: { border: '1px solid rgba(0,0,0,.08)', borderRadius: '6px', padding: '6px 8px', background: 'var(--card)' } });
      const headRow = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' } });

      const groupCb = el('input', {
        type: 'checkbox', checked: true, style: { width: '16px', height: '16px', cursor: 'pointer', margin: 0 },
        onChange: (e) => { items.forEach(it => decisions[type].set(it.incoming.id, e.target.checked ? 'rename' : 'skip')); renderList(); }
      });
      headRow.appendChild(groupCb);
      headRow.appendChild(el('span', { text: `${title} (${items.length})`, style: { fontWeight: '600', fontSize: '13px', flex: '1' } }));

      const makeMiniBtn = (label, val) => el('button', { class: 'btn btn-sm btn-ghost', text: label, style: { fontSize: '11px', padding: '2px 6px', minHeight: 'auto', height: '22px' }, onClick: () => { items.forEach(it => decisions[type].set(it.incoming.id, val)); renderList(); } });
      headRow.appendChild(makeMiniBtn('附名', 'rename'));
      headRow.appendChild(makeMiniBtn('覆盖', 'overwrite'));
      group.appendChild(headRow);

      items.forEach(it => {
        const current = decisions[type].get(it.incoming.id) || 'rename';
        const isChecked = current !== 'skip';
        const customName = customNames.get(it.incoming.id);
        const nameOf = (obj) => type === 'point' ? ((obj.content || '').replace(/<[^>]+>/g, '').trim().slice(0, 40) || '未命名') : (obj.name || obj.content || '未命名');

        // 判断是否真的是“已存在同名”
        const isRealConflict = it.existing && it.existing.id !== 'PLACEHOLDER';

        const row = el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 4px 4px 12px', borderTop: '1px dashed rgba(0,0,0,.04)', fontSize: '12px', cursor: 'pointer', opacity: isChecked ? '1' : '0.5' } });

        row.appendChild(el('input', { type: 'checkbox', checked: isChecked, style: { width: '14px', height: '14px', cursor: 'pointer', margin: 0 }, onChange: (e) => { decisions[type].set(it.incoming.id, e.target.checked ? 'rename' : 'skip'); renderList(); } }));

        const titleBox = el('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', overflow: 'hidden' } });
        titleBox.innerHTML = `<div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; ${customName ? 'color:var(--primary-dark);' : ''}">
          📥 ${customName || nameOf(it.incoming)} ${customName ? '<span style="font-size:10px; background:rgba(142,202,230,.2); padding:1px 4px; border-radius:4px; margin-left:4px;">已自定义</span>' : ''}
        </div>
        <div style="font-size:11px; color:${isRealConflict ? 'var(--danger)' : 'var(--text-2)'}; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${isRealConflict ? '⚠️ 已存在同名' : '✨ 全新内容'}
        </div>`;
        row.appendChild(titleBox);

        if (isChecked) {
          // 根据类型，定制绝对无歧义的文案
          let optRename = '作为新项目并自动加(1)';
          let optOverwrite = '覆盖同名旧项目';

          if (type === 'task') {
            optRename = '新建文件夹 (自动附名)';
            optOverwrite = '覆盖旧文件夹';
          } else if (type === 'point') {
            optRename = '作为新卡片 (保留原名)';
            optOverwrite = '覆盖旧卡片';
          }

          const select = el('select', {
            style: { fontSize: '12px', padding: '2px 4px', borderRadius: '4px', border: '1px solid #ccc', background: 'var(--bg)', color: 'var(--text-1)' },
            onChange: (e) => {
              decisions[type].set(it.incoming.id, e.target.value);
              if (e.target.value === 'skip') renderList();
            }
          }, [
            el('option', { value: 'rename', text: optRename, selected: current === 'rename' }),
            el('option', { value: 'overwrite', text: optOverwrite, selected: current === 'overwrite' }),
            el('option', { value: 'skip', text: '忽略此项目', selected: current === 'skip' }),
          ]);

          select.addEventListener('click', (e) => e.stopPropagation());
          row.appendChild(select);

          // 编辑按钮
          const editBtn = el('button', {
            class: 'btn btn-sm btn-ghost',
            text: '✏️',
            style: { padding: '0 6px', height: '22px', minHeight: '22px', fontSize: '12px', color: 'var(--primary-dark)', background: 'rgba(142,202,230,.1)' },
            onClick: (e) => {
              e.preventDefault(); e.stopPropagation();
              const oldName = customName || nameOf(it.incoming);
              const promptResult = prompt('请输入新的名称（当前：' + oldName + '）：', oldName);
              if (promptResult !== null) {
                const trimmed = promptResult.trim();
                if (trimmed && trimmed !== oldName) {
                  customNames.set(it.incoming.id, trimmed);
                  decisions[type].set(it.incoming.id, 'rename');
                } else if (!trimmed) {
                  customNames.delete(it.incoming.id);
                }
                renderList();
              }
            }
          });
          row.appendChild(editBtn);
        } else {
          row.appendChild(el('span', { text: '⏭ 已跳过', style: { fontSize: '12px', color: 'var(--text-2)' } }));
        }
        group.appendChild(row);
      });
      return group;
    };

    function renderList() {
      listWrap.innerHTML = '';
      const gt = renderGroup('📁 文件夹', 'tasks', conflicts.tasks);
      if (gt) listWrap.appendChild(gt);
      const gc = renderGroup('📖 章节', 'chapters', conflicts.chapters);
      if (gc) listWrap.appendChild(gc);
      const gp = renderGroup('💡 知识点', 'points', conflicts.points);
      if (gp) listWrap.appendChild(gp);
    }
    renderList();
    box.appendChild(listWrap);

    // ================= 底部按钮区域 =================
    const footer = el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px', borderTop: '1px solid #eee', paddingTop: '12px' } });

    footerButtons.forEach(btnConf => {
      // 我们可以根据步骤动态改名，让按钮更直观
      let btnText = btnConf.text;
      if (btnConf.action === 'next') btnText = '下一步 ➡';
      if (btnConf.action === 'finish') btnText = '完成导入';

      footer.appendChild(el('button', {
        class: `btn ${btnConf.class || 'btn-ghost'}`,
        text: btnText,
        style: btnConf.style || {},
        onClick: () => {
          mask.remove();
          resolve({ action: btnConf.action, decisions, customNames });
        }
      }));
    });

    // 兜底取消按钮
    if (!footerButtons.some(b => b.text === '取消导入')) {
      footer.appendChild(el('button', { class: 'btn btn-ghost', text: '取消导入', onClick: () => { mask.remove(); resolve(null); } }));
    }

    box.appendChild(footer);
    mask.appendChild(box);
    document.body.appendChild(mask);
  });
}
