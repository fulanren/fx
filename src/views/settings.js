
import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, dbPut } from '../db.js';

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
  { key: 'kg_tags', label: '🏷️ 全局标签' },
  { key: 'images', label: '🖼️ 图片（含笔迹）' },
  { key: 'pdfs', label: '📁 文档附件 (PDF)' },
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
        // 安全恢复按钮
        el('button', {
          class: 'btn btn-ghost btn-sm',
          text: '🛡️ 恢复安全快照',
          style: { color: 'var(--primary-dark)' },
          onClick: () => {
            const safety = localStorage.getItem('kg_sync_safety_backup');
            if (!safety) { toastError('没有找到可用的安全快照'); return; }
            if (!confirm('⚠️ 确定要恢复到上次上传前的状态吗？')) return;

            const data = JSON.parse(safety);
            localStorage.setItem('kg_tasks', data.kg_tasks);
            localStorage.setItem('kg_chapters', data.kg_chapters);
            localStorage.setItem('kg_points', data.kg_points);
            toastSuccess('已恢复，即将刷新页面...');
            setTimeout(() => window.location.reload(), 1000);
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
      //先查再覆盖
      const res = await fetch(fileUrl, {
        method: 'GET',
        headers: { 'Authorization': auth }
      });

      if (res.ok) {
        const backupData = await res.json();
        if (!backupData.data || !backupData.data.kg_tasks) {
          toastError('云端数据格式错误');
          return;
        }

        // 弹窗比对时间
        const cloudTime = new Date(backupData.timestamp || Date.now()).toLocaleString();
        const localPointCount = JSON.parse(localStorage.getItem('kg_points') || '[]').length;
        const cloudPointCount = backupData.data.kg_points.length;

        if (!confirm(`⚠️ 发现云端备份：\n时间：${cloudTime}\n云端知识点：${cloudPointCount} 个\n本地知识点：${localPointCount} 个\n\n确定要覆盖本地数据吗？（此操作不可逆）`)) {
          return;
        }

        // 执行覆盖
        localStorage.setItem('kg_tasks', JSON.stringify(backupData.data.kg_tasks));
        localStorage.setItem('kg_chapters', JSON.stringify(backupData.data.kg_chapters));
        localStorage.setItem('kg_points', JSON.stringify(backupData.data.kg_points));
        localStorage.setItem('kg_inbox', JSON.stringify(backupData.data.kg_inbox || []));
        localStorage.setItem('kg_settings', JSON.stringify(backupData.data.kg_settings || {}));

        toastSuccess('✅ 云端数据已覆盖本地，即将刷新页面...');
        setTimeout(() => window.location.reload(), 1500);
      } else if (res.status === 404) {
        toastError('云端暂无备份文件，请先点击上传。');
      } else {
        toastError(`下载失败，状态码: ${res.status}`);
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
              const macaronNew = ['#FF9F1C', '#9D4EDD', '#F15BB5']; // 新增3个马卡龙色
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
              el('option', { value: 'dark', text: '🌙 极客暗黑', selected: exportTheme === 'dark' })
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

          // 5. 导入专属模板 (PDF / DOC)
          (() => {
            let templateFile = null;
            const fileNameDisplay = el('span', {
              text: '未选择文件',
              style: { fontSize: '11px', color: 'var(--text-2)', marginLeft: '8px', maxWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
            });
            const fileInput = el('input', {
              type: 'file',
              accept: '.pdf,.doc,.docx',
              style: { display: 'none' },
              onChange: (e) => {
                const file = e.target.files[0];
                if (file) {
                  templateFile = file;
                  fileNameDisplay.textContent = file.name;
                  fileNameDisplay.style.color = 'var(--primary-dark)';
                  exportStylesState.templateFile = templateFile;
                }
              }
            });

            return el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' } }, [
              el('span', { text: '附加模板:', style: { fontSize: '12px', width: '50px', color: 'var(--text-2)' } }),

              // 帮助小问号
              el('span', {
                text: '❓',
                style: { cursor: 'pointer', fontSize: '12px', opacity: 0.6, marginLeft: '-2px' },
                onClick: (e) => {
                  e.stopPropagation();
                  showTemplateHelpModal();
                }
              }),

              el('button', {
                class: 'btn btn-ghost',
                style: { height: '22px', padding: '0 6px', fontSize: '12px', border: '1px dashed #ccc', minHeight: '0' },
                text: '📎 选择文件',
                onClick: () => fileInput.click()
              }),
              fileInput,
              fileNameDisplay
            ]);
          })() // 注意这行，必须是一个立即执行函数
        ])); // 这是 panelBody 的结束大括号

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
            style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px', cursor: 'pointer' },
            text: dataModulesExpanded ? '\u25be' : '\u25b8'
          });
          const toggleData = (e) => {
            e.preventDefault(); e.stopPropagation();
            dataModulesExpanded = !dataModulesExpanded;
            listWrap.style.display = dataModulesExpanded ? 'flex' : 'none';
            arrow.textContent = dataModulesExpanded ? '\u25be' : '\u25b8';
          };
          arrow.onClick = toggleData;
          return el('div', { style: { border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px', padding: '8px' } }, [
            el('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '6px', display: 'flex', justifyContent: 'space-between', cursor: 'pointer' }, onClick: toggleData }, [
              el('span', {}, [arrow, el('span', { text: '2. 数据模块' })]),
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
            // 列表的 gap 从 4px 改为 4px（保持），但里面的 padding 缩小
            el('div', { style: { display: dataModulesExpanded ? 'flex' : 'none', flexDirection: 'column', gap: '4px' } },
              MODULES.map(m => {
                const cb = el('input', {
                  type: 'checkbox', checked: selectedModules.has(m.key), onChange: (e) => {
                    if (e.target.checked) selectedModules.add(m.key); else selectedModules.delete(m.key);
                    updateModuleStatus();
                  },
                  style: { margin: 0, width: '14px', height: '14px' }
                });
                moduleCheckboxes[m.key] = cb;
                return el('label', {
                  style: {
                    display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px',
                    border: '1px solid rgba(0,0,0,0.06)', borderRadius: '4px',
                    background: 'var(--card)', padding: '4px 6px'
                  }
                }, [cb, el('span', { text: m.label })]);
              })
            )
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

// ================= 模板帮助弹窗 =================
function showTemplateHelpModal() {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 10005 }, onClick: (e) => { if (e.target === mask) mask.remove(); } }, [
    el('div', { class: 'confirm-box', style: { maxWidth: '500px', padding: '20px', lineHeight: '1.6', fontSize: '13px', color: 'var(--text-1)' }, onPointerdown: e => e.stopPropagation() }, [
      el('h3', { text: '📎 关于“附加模板”的说明', style: { marginTop: 0, color: 'var(--primary-dark)' } }),

      el('p', { text: '浏览器无法直接生成完美排版的 Word 或 PDF 文件。因此，你可以上传自己准备的精美模板，它会随“ZIP 完整包”一起保存。', style: { marginBottom: '12px' } }),

      el('div', { style: { background: 'var(--bg)', padding: '10px', borderRadius: '6px', borderLeft: '3px solid var(--primary)' } }, [
        el('strong', { text: '💡 怎么做自己的模板？' }),
        el('ul', { style: { paddingLeft: '20px', marginTop: '6px', marginBottom: 0 } }, [
          el('li', { text: '在 Word 中新建一个文档，设置好你喜欢的页边距、行距、字体和标题样式。' }),
          el('li', { text: '将你平时常用的答题卡、康奈尔笔记、或公文纸排版好。' }),
          el('li', { text: '保存为 .docx 或 .pdf 文件，并在导出时上传。' })
        ])
      ]),

      el('p', { text: '导出的 ZIP 包中，该文件会放在根目录。打开“复习打印版.html”时，顶部也会提示该模板的名称。', style: { marginTop: '12px', fontSize: '12px', color: 'var(--text-2)' } }),

      el('div', { class: 'confirm-actions', style: { marginTop: '16px' } }, [
        el('button', { class: 'btn btn-primary', text: '我知道了', onClick: () => mask.remove() })
      ])
    ])
  ]);
  document.body.appendChild(mask);
}

async function doExport(exportType, keysToExport, targetTaskIds, targetChapterIds, onlyError, includeImagesInDoc, imageExportVersion = 'all', targetPointIds = [], exportStyles = {}) {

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
            content += `**${i + 1}. ${p.content}**\n\n`;
            if (p.explanation) content += `> ${p.explanation.replace(/\n/g, '\n> ')}\n\n`;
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
              content += `${i + 1}. ${p.content}\n`;
              if (p.explanation) content += `   解释：${p.explanation.replace(/\n/g, '\n   ')}\n`;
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

      const isDark = exportStyles.theme === 'dark';
      const bgBody = isDark ? '#1a1a1a' : '#ffffff';
      const textColor = isDark ? '#e0e0e0' : '#2B2D42';
      const cardBg = isDark ? '#2d2d2d' : '#fafafa';
      const borderColor = isDark ? '#444' : '#eee';

      // 收集全局标签并生成顶部 HTML
      const allTags = new Set();
      exportPoints.forEach(p => {
        if (p.tags && Array.isArray(p.tags)) p.tags.forEach(t => allTags.add(t.text || t.html));
        if (p.statusTags && Array.isArray(p.statusTags)) p.statusTags.forEach(t => allTags.add(t.text || t.html));
      });
      const tagsHtml = Array.from(allTags).map(t =>
        `<span style="display:inline-block; padding:2px 8px; margin:4px; border-radius:4px; background:${themeColor}20; color:${themeColor}; border:1px solid ${themeColor}50; font-size:12px;">${t}</span>`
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
        body { ${fontStyle} line-height: 1.6; ${colorStyle} background: ${bgBody}; max-width: 800px; margin: 0 auto; padding: 20px; }
        h1 { ${h1Style} border-bottom: 2px solid ${themeColor}; padding-bottom: 8px; font-size: 24px; }
        h2 { ${h2Style} font-size: 18px; padding: 8px 12px; border-radius: 6px; background: ${cardBg}; border-left: 4px solid ${themeColor}; }
        u { text-decoration: underline !important; color: inherit !important; border-bottom: none !important; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; color-adjust: exact !important; }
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

    // 4. 导出大纲数据（把 PDF 大纲也带上）
    if (keysToExport.includes('kg_pdf_outlines')) {
      const outlines = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key.startsWith('kg_pdf_outline_')) {
          outlines[key] = JSON.parse(localStorage.getItem(key));
        }
      }
      localData.kg_pdf_outlines = outlines;
    }

    // 5. 导出标签（处理不同格式）
    if (keysToExport.includes('kg_tags')) {
      const allTags = new Set();
      exportPoints.forEach(p => {
        if (p.tags && Array.isArray(p.tags)) p.tags.forEach(t => allTags.add(t.text || t.html || t));
        if (p.statusTags && Array.isArray(p.statusTags)) p.statusTags.forEach(t => allTags.add(t.text || t.html || t));
      });
      localData.kg_tags = Array.from(allTags);
    }
    
    if (keysToExport.includes('kg_inbox')) localData.kg_inbox = JSON.parse(localStorage.getItem('kg_inbox') || '[]');
    if (keysToExport.includes('kg_settings')) localData.kg_settings = JSON.parse(localStorage.getItem('kg_settings') || '{}');

    const imgIds = new Set();
    const pdfIds = new Set();
    const imagesMap = {};
    const pdfsMap = {};

    if (keysToExport.includes('images') || keysToExport.includes('pdfs')) {
      exportPoints.forEach(p => {
        (p.imageIds || []).forEach(id => imgIds.add(id));
        (p.compositeImageIds || []).forEach(id => imgIds.add(id));
        (p.pdfFiles || []).forEach(pdf => pdfIds.add(pdf.id));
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
            width: rec.width || 0, height: rec.height || 0,
            source: rec.source || 'unknown', createdAt: rec.createdAt || new Date().toISOString(),
            name: rec.name || ''
          };
          const { originalBlob, annotatedBlob } = rec;
          if (imageExportVersion === 'all') {
            if (originalBlob) imgFolder.file(`${fileName}_original.png`, originalBlob);
            if (annotatedBlob) imgFolder.file(`${fileName}_annotated.png`, annotatedBlob);
          } else if (imageExportVersion === 'annotated') {
            if (annotatedBlob || originalBlob) imgFolder.file(`${fileName}_annotated.png`, annotatedBlob || originalBlob);
          } else if (imageExportVersion === 'original') {
            if (originalBlob || annotatedBlob) imgFolder.file(`${fileName}_original.png`, originalBlob || annotatedBlob);
          }
          finalImgCount++;
        } catch (e) { console.warn('跳过损坏图片', id); }
      }
    }

    if (keysToExport.includes('pdfs') && pdfIds.size > 0) {
      for (const pdfId of pdfIds) {
        try {
          const rec = await dbGet('pdfs', pdfId);
          if (!rec || !rec.blob) continue;
          let baseName = rec.name ? rec.name.replace(/\.pdf$/i, '') : `文档_${pdfId.slice(0, 6)}`;
          let fileName = `${baseName}_${pdfId.slice(0, 4)}.pdf`;
          pdfsMap[pdfId] = { name: rec.name || '未命名.pdf', createdAt: rec.createdAt || new Date().toISOString() };
          pdfFolder.file(fileName, rec.blob);
          finalPdfCount++;
        } catch (e) { console.warn('跳过损坏PDF', pdfId); }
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
      version: 8,
      exportedAt: new Date().toISOString(),
      modules: keysToExport,
      template: templateFileName, // 把模板名称写入元数据
      stats: { images: finalImgCount, pdfs: finalPdfCount },
      localData,
      imagesMap,
      pdfsMap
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
        htmlContent += `<div class="point-title">${p.content}</div>`;

        // 2. 渲染解释
        if (p.explanation) {
          htmlContent += `<div class="explanation">${p.explanation.replace(/\n/g, '<br>')}</div>`;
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
  toastSuccess('正在安全合并数据…');
  try {
    // 1. 取出当前所有的本地数据
    const currentTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
    const currentChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
    const currentPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

    const taskIdMap = {};
    const chapterIdMap = {};

    // ============ 工具函数：智能生成不重复的名字 ============
    function getUniqueName(baseName, existingNames, suffix = '(副本)') {
      if (!existingNames.includes(baseName)) return baseName;
      let counter = 1;
      let newName = `${baseName}${suffix}${counter}`;
      while (existingNames.includes(newName)) {
        counter++;
        newName = `${baseName}${suffix}${counter}`;
      }
      return newName;
    }

    // 兜底任务
    function getFallbackTask() {
      let t = currentTasks.find(x => x.name === '未分类导入的任务' && !x.deletedAt);
      if (!t) {
        t = { id: crypto.randomUUID(), name: '未分类导入的任务', order: currentTasks.length, createdAt: new Date().toISOString() };
        currentTasks.push(t);
      }
      return t;
    }

    // 兜底章节
    function getFallbackChapter() {
      let task = getFallbackTask();
      let c = currentChapters.find(x => x.taskId === task.id && x.name === '未分类导入的章节' && !x.deletedAt);
      if (!c) {
        c = { id: crypto.randomUUID(), taskId: task.id, name: '未分类导入的章节', order: 0, createdAt: new Date().toISOString() };
        currentChapters.push(c);
      }
      return c;
    }

    // ============ 2. 处理任务（查重） ============
    const importTasks = meta.localData?.kg_tasks || [];
    for (const t of importTasks) {
      // 收集现有的所有任务名
      const existingTaskNames = currentTasks.map(x => x.name);
      const uniqueName = getUniqueName(t.name, existingTaskNames);

      // 检查是否已经存在（如果同一个包多次导入，名字会被改掉，所以必然作为新任务存入）
      const newId = crypto.randomUUID();
      taskIdMap[t.id] = newId;
      currentTasks.push({ ...t, id: newId, name: uniqueName });
    }

    // ============ 3. 处理章节（查重） ============
    const importChapters = meta.localData?.kg_chapters || [];
    for (const c of importChapters) {
      const mappedTaskId = taskIdMap[c.taskId];
      const finalTaskId = mappedTaskId || getFallbackTask().id;

      // 收集当前任务下的所有章节名
      const existingChNames = currentChapters.filter(x => x.taskId === finalTaskId).map(x => x.name);
      const uniqueName = getUniqueName(c.name, existingChNames);

      const newId = crypto.randomUUID();
      chapterIdMap[c.id] = newId;
      currentChapters.push({ ...c, id: newId, taskId: finalTaskId, name: uniqueName });
    }

    // ============ 4. 处理知识点（查重） ============
    const importPoints = meta.localData?.kg_points || [];
    for (const p of importPoints) {
      const mappedChapterId = chapterIdMap[p.chapterId];
      const finalChapterId = mappedChapterId || getFallbackChapter().id;

      // 收集当前章节下的所有知识点内容
      const existingContents = currentPoints.filter(x => x.chapterId === finalChapterId).map(x => x.content);

      let finalContent = p.content;
      if (existingContents.includes(finalContent)) {
        // 如果内容重复，在末尾加上 (导入1), (导入2)
        let counter = 1;
        while (existingContents.includes(`${p.content} (导入${counter})`)) {
          counter++;
        }
        finalContent = `${p.content} (导入${counter})`;
      }

      currentPoints.push({ ...p, id: crypto.randomUUID(), chapterId: finalChapterId, content: finalContent });
    }

    // ============ 5. 处理图片、PDF ============
    if (selectedModules.includes('images')) {
      const imgFolder = zip.folder('images');
      if (imgFolder) {
        const imgFiles = [];
        imgFolder.forEach((path, f) => { if (!f.dir) imgFiles.push(f); });
        const groupedImages = {};
        imgFiles.forEach(f => {
          const match = f.name.match(/(.+)_([a-zA-Z0-9]{4})_(original|annotated)\.png$/);
          if (match) {
            const id = match[2];
            if (!groupedImages[id]) groupedImages[id] = {};
            groupedImages[id][match[3]] = f;
          }
        });

        for (const id of Object.keys(groupedImages)) {
          const group = groupedImages[id];
          const imgMeta = meta.imagesMap[id] || {};
          let originalBlob = null;
          let annotatedBlob = null;
          if (group.original) originalBlob = await group.original.async('blob');
          if (group.annotated) annotatedBlob = await group.annotated.async('blob');

          await dbPut('images', {
            id: id,
            name: imgMeta.name || `导入图片_${id.slice(0, 4)}`,
            originalBlob: originalBlob || annotatedBlob,
            annotatedBlob: annotatedBlob || originalBlob,
            width: imgMeta.width || 800,
            height: imgMeta.height || 600,
            source: imgMeta.source || 'imported',
            createdAt: imgMeta.createdAt || new Date().toISOString()
          });
        }
      }
    }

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
          const pdfId = match[1];

          const pdfBlob = await file.async('blob');
          const pdfMeta = meta.pdfsMap[pdfId] || {};

          // 查重 PDF 名字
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

          await dbPut('pdfs', {
            id: pdfId,
            blob: pdfBlob,
            name: finalName,
            createdAt: pdfMeta.createdAt || new Date().toISOString()
          });
        }
      }
    }

    // ============ 6. 保存 ============
    localStorage.setItem('kg_tasks', JSON.stringify(currentTasks));
    localStorage.setItem('kg_chapters', JSON.stringify(currentChapters));
    localStorage.setItem('kg_points', JSON.stringify(currentPoints));

    toastSuccess('安全合并成功！1秒后刷新…');
    setTimeout(() => window.location.reload(), 1000);

  } catch (err) {
    console.error(err);
    toastError('恢复失败：' + err.message);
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

//JSON 合并逻辑
function mergeImportedData(tasks, chapters, points) {
  const existingTasks = JSON.parse(localStorage.getItem('kg_tasks') || '[]');
  const existingChapters = JSON.parse(localStorage.getItem('kg_chapters') || '[]');
  const existingPoints = JSON.parse(localStorage.getItem('kg_points') || '[]');

  const newTasks = tasks.filter(t => !existingTasks.some(et => et.id === t.id));
  const newChapters = chapters.filter(c => !existingChapters.some(ec => ec.id === c.id));
  const newPoints = points.filter(p => !existingPoints.some(ep => ep.id === p.id));

  localStorage.setItem('kg_tasks', JSON.stringify([...existingTasks, ...newTasks]));
  localStorage.setItem('kg_chapters', JSON.stringify([...existingChapters, ...newChapters]));
  localStorage.setItem('kg_points', JSON.stringify([...existingPoints, ...newPoints]));

  toastSuccess(`成功导入 ${newTasks.length} 任务, ${newChapters.length} 章节, ${newPoints.length} 知识点！`);
  setTimeout(() => window.location.reload(), 1000);
}
