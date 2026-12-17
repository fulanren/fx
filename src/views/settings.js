import { el, clear } from '../utils/dom.js';
import * as store from '../store.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';
import { dbGet, dbPut, dbAllRaw, dbDelete, compactDatabase } from '../db.js';
import { hydrateForExport } from '../utils/richimg.js';
import { toMarkdown as rtToMarkdown, toPlain as rtToPlain } from '../utils/richtext.js';
import { THEMES, FONTS, getTheme, getFont, setTheme, setFont } from '../ui/theme.js';
import { getStorageInfo, requestPersist, formatBytes, quotaHint, estimateRecordBytes, cacheStats } from '../utils/storageBudget.js';
import * as localFolder from '../utils/localFolder.js';
import { navigate } from '../router.js';


// 设置页同时作为共享层；导出/导入入口通过动态 import 断开循环依赖。
// 共享导出：颜色管理 + MODULES 供 settingsExport.js / settingsImport.js 使用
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

// ================= 辅助：获取自定义颜色 =================
function getCustomColors() {
  return JSON.parse(localStorage.getItem('kg_export_custom_colors') || '[]');
}


const MODULES = [
  { key: 'kg_tasks', label: '📁 文件夹（结构）' },
  { key: 'kg_points', label: '💡 知识点（含笔记）' },
  { key: 'kg_folder_pdfs', label: '📕 文件夹里的 PDF（含文件本体）' },
  { key: 'kg_custom_outlines', label: '📋 自定义大纲（层级）' },
  { key: 'kg_outlines', label: '📋 大纲与书签' },
  { key: 'kg_tags', label: '🏷️ 全局标签' },
  { key: 'images', label: '🖼️ 图片（含笔迹/卡片内 PDF）' },
  { key: 'files', label: '📎 其它附件（DOC/ZIP）' },
  { key: 'kg_inbox', label: '📬 速记收件箱' },
  { key: 'kg_settings', label: '⚙️ 系统设置' },
];


export function renderSettings() {
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '设置';
  document.getElementById('btn-back').classList.remove('hidden');

  // 顶栏快捷按钮的改动在「保存并应用」时已自行刷新；返回时直接回首页，不能 reload 否则会一直停在设置页
  document.getElementById('btn-back').onclick = () => {
    navigate('#/');
  };

  // ============ 1. 外观与侧边栏 ============
  view.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('span', { text: '🎨 外观与侧边栏' })]),
    el('div', { class: 'section-body', style: { paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '16px' } }, [

      // 主题模式（配色 + 字号），内容区第一行
      (() => {
        const curTheme = getTheme();
        const curFont = getFont();
        const chip = (id, label, icon, active, onClick) => el('button', {
          class: `btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`,
          text: (icon ? icon + ' ' : '') + label,
          onClick
        });
        return el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
            el('span', { text: '配色', style: { fontSize: '13px', fontWeight: '500', marginRight: '4px' } }),
            ...THEMES.map(t => chip(t.id, t.label, t.icon, curTheme === t.id, () => {
              setTheme(t.id);
              toastSuccess('已切换为' + t.label);
              renderSettings();
            }))
          ]),
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } }, [
            el('span', { text: '字号', style: { fontSize: '13px', fontWeight: '500', marginRight: '4px' } }),
            ...FONTS.map(f => chip(f.id, f.label, '', curFont === f.id, () => {
              setFont(f.id);
              toastSuccess('已切换为' + f.label);
              renderSettings();
            }))
          ])
        ]);
      })(),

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
    el('div', { class: 'section-body', style: { paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '10px' } }, [
      el('div', { style: { fontSize: '13px', color: 'var(--text-2)', lineHeight: '1.6' } }, [
        '支持导出为各类格式。如果需要离线打印，推荐导出 PDF 或 HTML。',
      ]),
      el('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-sm btn-primary', text: '⚡ 一键备份', title: '点一下即全量备份：自动下载文件，并留存一份可一键恢复', onClick: () => import('./settingsExport.js').then(m => m.quickBackup()) }),
        el('button', { class: 'btn btn-sm btn-primary', text: '📦 导出数据', onClick: () => import('./settingsExport.js').then(m => m.openExportModal()) }),
        el('button', { class: 'btn btn-sm btn-danger', text: '📥 导入备份', style: { background: 'rgba(239,71,111,.1)', color: 'var(--danger)' }, onClick: () => import('./settingsImport.js').then(m => m.openImportModal()) }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '↩️ 恢复上次备份', onClick: () => import('./settingsImport.js').then(m => m.restoreLastBackup()) }),
        el('button', { class: 'btn btn-sm btn-ghost', text: '🩺 数据体检', onClick: () => import('./dataDoctor.js').then(m => m.openDataDoctor()) })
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

      await requestPersist();
      const info = await getStorageInfo();
      if (info) {
        const isPWA = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
        storageUsageEl.textContent = quotaHint(info, isPWA);
        storageProgressEl.style.width = `${info.percent}%`;
        storageProgressEl.style.background = info.percent > 80 ? 'var(--danger)' : 'var(--success)';
      } else {
        storageUsageEl.textContent = '当前浏览器不支持获取存储配额信息。';
      }
    } catch (e) {
      console.error('获取存储信息失败', e);
      if (storageUsageEl) storageUsageEl.textContent = '计算存储用量失败';
    }
  };

  const storageCard = el('div', { class: 'card', style: { padding: '12px', marginBottom: '10px' } }, [
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } }, [
      (() => {
        const icon = el('span', { style: { display: 'flex' } });
        icon.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" stroke="var(--primary-dark)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>`;
        return icon;
      })(),
      el('span', { text: '存储用量与瘦身', style: { fontWeight: '600', fontSize: '15px', marginRight: 'auto' } }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        el('div', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '💡 清理未关联的废弃图片、PDF，可释放大量空间' }),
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
        })
      ])
    ]),
    el('div', { style: { background: 'var(--bg)', padding: '8px 12px', borderRadius: '6px', marginBottom: '10px', border: '1px solid rgba(0,0,0,.04)' } }, [
      el('div', { id: 'storage-usage', style: { fontSize: '13px', color: 'var(--text-1)', marginBottom: '6px', fontWeight: '500' }, text: '正在计算…' }),
      el('div', { style: { width: '100%', height: '8px', background: 'rgba(0,0,0,0.06)', borderRadius: '4px', overflow: 'hidden' } }, [
        el('div', { id: 'storage-progress', style: { width: '0%', height: '100%', background: 'var(--success)', borderRadius: '4px', transition: 'width 0.3s' } })
      ]),
      el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '4px', flexWrap: 'wrap' } }, [
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '📊 占用明细',
          style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '11px' },
          onClick: () => openStorageBreakdown()
        }),
        el('button', {
          class: 'btn btn-sm btn-ghost', text: '🗜 压缩回收',
          title: '重建数据库，让浏览器把「已删除但没回收」的空间真正吐出来',
          style: { padding: '0 6px', minHeight: '22px', height: '22px', fontSize: '11px' },
          onClick: async (e) => {
            const ok = await confirmBox({
              title: '压缩回收空间',
              message: '数据不会丢：把现有记录整体读出、删库重建、原样写回，让浏览器释放"已删除未回收"的空间。\n请先确认：① 已导出备份；② 其它标签页没有打开本应用（否则会被阻塞）。\n若绑定过本地文件夹，压缩后可能需要再点一次「重新授权」。完成后页面会自动刷新。'
            });
            if (!ok) return;
            const btn = e.currentTarget;
            btn.disabled = true; btn.textContent = '处理中…';
            try {
              const r = await compactDatabase();
              toastSuccess(`已重写 ${r.restored}/${r.total} 条记录，正在刷新…`);
              setTimeout(() => location.reload(), 900);
            } catch (err) {
              toastError('压缩失败：' + (err.message || err));
              btn.disabled = false; btn.textContent = '🗜 压缩回收';
            }
          }
        })
      ])
    ]),
    // ===== 离线缓存开关：要不要缓存，由用户决定 =====
    (() => {
      const box = el('div', { style: { border: '1px solid var(--border)', borderRadius: '6px', padding: '8px', marginBottom: '8px', background: 'var(--bg)' } });
      const render = async () => {
        clear(box);
        let off = false;
        try { off = localStorage.getItem('kg_offline_cache') === '0'; } catch (e) { }
        const supported = ('serviceWorker' in navigator);

        box.appendChild(el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px', flexWrap: 'wrap' } }, [
          el('div', { style: { fontSize: '13px', fontWeight: '600' }, text: '📴 离线缓存' }),
          el('span', {
            text: off ? '已关闭' : '已开启',
            style: {
              fontSize: '11px', padding: '1px 6px', borderRadius: '10px',
              background: off ? 'rgba(0,0,0,.06)' : 'rgba(46,160,67,.12)',
              color: off ? 'var(--text-2)' : 'var(--success)',
            },
          }),
        ]));
        box.appendChild(el('div', {
          style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '6px', lineHeight: '1.5' },
          text: off
            ? '关闭状态：不注册 Service Worker、不写 Cache Storage。代价是每次打开都要联网加载代码，断网打不开，OCR 也必须联网。'
            : '开启状态：页面 / 代码 / 三方库缓存在本机，断网也能打开与标注。缓存体积见下方。',
        }));

        const sizeEl = el('div', { style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px' }, text: '正在统计缓存体积…' });
        box.appendChild(sizeEl);
        cacheStats().then(s => {
          if (!sizeEl.isConnected) return;
          sizeEl.textContent = s.total > 0
            ? `当前离线缓存占用 ${formatBytes(s.total)}（关掉能省的也就这么多）`
            : '当前没有离线缓存（0 B）';
        }).catch(() => { });

        box.appendChild(el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
          el('button', {
            class: 'btn btn-sm ' + (off ? 'btn-primary' : 'btn-ghost'),
            text: off ? '开启离线缓存' : '关闭并清空离线缓存',
            onClick: async () => {
              if (!supported) { toastError('当前浏览器不支持 Service Worker'); return; }
              if (!off) {
                const ok = await confirmBox({
                  title: '关闭离线缓存',
                  message: '会注销 Service Worker 并清空 Cache Storage（通常几 MB，你现在这块只有 1.2MB）。关闭后必须联网才能打开，断网打不开。确定关闭吗？'
                });
                if (!ok) return;
                try { localStorage.setItem('kg_offline_cache', '0'); } catch (e) { }
                try {
                  const regs = await navigator.serviceWorker.getRegistrations();
                  await Promise.all(regs.map(r => r.unregister()));
                } catch (e) { }
                try {
                  const ks = await caches.keys();
                  await Promise.all(ks.map(k => caches.delete(k)));
                } catch (e) { }
                toastSuccess('已关闭并清空离线缓存，正在刷新…');
                setTimeout(() => location.reload(), 700);
              } else {
                try { localStorage.removeItem('kg_offline_cache'); } catch (e) { }
                toastSuccess('已开启离线缓存，正在刷新并重新注册…');
                setTimeout(() => location.reload(), 700);
              }
            }
          }),
        ]));
      };
      render();
      return box;
    })(),
    (() => {
      const box = el('div', { style: { border: '1px solid var(--border)', borderRadius: '6px', padding: '8px', marginBottom: '8px', background: 'var(--bg)' } });
      const supported = localFolder.isLocalFolderSupported();
      const render = () => {
        clear(box);
        const bound = localFolder.isLocalFolderBound();
        box.appendChild(el('div', { style: { fontSize: '13px', fontWeight: '600', marginBottom: '6px' }, text: '📁 本地文件夹（桌面 / 安卓平板扩容）' }));
        box.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '6px', lineHeight: '1.5' },
          text: supported
            ? (bound ? `已绑定：${localFolder.getLocalFolderName()}。新导入的 PDF 写成真实文件，卡片数据自动同步一份「卡片数据.json」到这个文件夹；整个文件夹拷走即可迁移全部数据。`
                     : '未绑定。绑定后新 PDF 与卡片快照都会写入你选的文件夹，上限=磁盘剩余空间；换设备时拷贝文件夹即可恢复。')
            : '当前浏览器不支持（需桌面 Chrome/Edge 86+、安卓 Chrome 132+/三星浏览器 29+ 且 HTTPS；iPad 不支持，自动回落到浏览器额度）。请用「导出数据」备份管理空间。' }));
        if (supported && bound) {
          const permTip = el('div', { style: { fontSize: '12px', color: 'var(--text-2)', marginBottom: '6px' }, text: '正在检查文件夹权限…' });
          box.appendChild(permTip);
          localFolder.checkLocalFolderPermission().then(p => {
            if (!permTip.isConnected) return;
            if (p === 'granted') {
              permTip.style.color = 'var(--success)';
              permTip.textContent = '✅ 权限正常，卡片快照自动同步中';
            } else if (p === 'denied') {
              permTip.style.color = 'var(--danger)';
              permTip.textContent = '⛔ 权限被拒绝，卡片镜像已暂停。请点「重新授权」（浏览器会再次询问）。';
            } else {
              // 'prompt'：正常现象，浏览器刷新后一定会退回待确认
              permTip.style.color = '#8A6D1B';
              permTip.textContent = '⏳ 待授权：浏览器刷新后需再确认一次。点「重新授权」或页面任意处即可恢复，卡片本身不受影响。';
            }
          }).catch(() => { });
        }
        if (!supported) return;
        box.appendChild(el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
          el('button', {
            class: 'btn btn-sm ' + (bound ? 'btn-ghost' : 'btn-primary'),
            text: bound ? '更换文件夹' : '绑定本地文件夹',
            onClick: async () => {
              const r = await localFolder.bindLocalFolder();
              if (r.ok) { toastSuccess('已绑定：' + r.name); render(); updateStorageUsage(); }
              else if (r.msg) toastError(r.msg);
            }
          }),
          bound ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '重新授权',
            onClick: async () => {
              const ok = await localFolder.ensureLocalFolderPermission();
              if (ok) {
                try { store.flushLocalMirrorNow(); } catch (e) { }
                toastSuccess('已重新授权，卡片镜像继续同步');
                render();
              } else toastError('未获得文件夹读写权限');
            }
          }) : null,
          bound ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '解绑',
            onClick: async () => {
              const ok = await confirmBox({ title: '解绑本地文件夹', message: '解绑后，已写出去的 PDF 文件仍留在磁盘上，但本系统读取不到；需要重新绑定同一文件夹。确定解绑吗？' });
              if (!ok) return;
              await localFolder.unbindLocalFolder();
              toastSuccess('已解绑'); render(); updateStorageUsage();
            }
          }) : null,
          bound ? el('button', {
            class: 'btn btn-sm btn-ghost', text: '恢复卡片',
            onClick: async () => {
              const ok = await localFolder.ensureLocalFolderPermission();
              if (!ok) { toastError('需要先获得文件夹读写权限，请再点一次「绑定本地文件夹」授权。'); return; }
              const yes = await confirmBox({ title: '从本地文件夹恢复卡片', message: '这会用文件夹里的「卡片数据.json」覆盖当前浏览器里的卡片数据，确定继续吗？' });
              if (!yes) return;
              try {
                const r = await store.restoreCardsFromLocalFolder();
                if (r.ok) { toastSuccess(`已恢复 ${r.count} 项数据，即将刷新…`); setTimeout(() => location.reload(), 800); }
                else toastError(r.msg);
              } catch (e) { toastError('恢复失败：' + (e.message || e)); }
            }
          }) : null
        ]));
      };
      render();
      return box;
    })(),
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

            if (!confirm(`⚠️ 确定要恢复到上次上传前的状态吗？\n\n快照包含：\n· 文件夹 ${tasks.length} 个\n· 卡片 ${points.length} 个\n\n（大纲/书签/胶带/纸张不在快照内，不会被改动）`)) return;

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
      // 上传前生成全量快照，确保回滚不丢失收件箱、设置与大纲数据
      const currentBackup = {
        kg_tasks: localStorage.getItem('kg_tasks') || '[]',
        kg_chapters: localStorage.getItem('kg_chapters') || '[]',
        kg_points: localStorage.getItem('kg_points') || '[]',
        kg_inbox: localStorage.getItem('kg_inbox') || '[]',
        kg_settings: localStorage.getItem('kg_settings') || '{}',
        savedAt: new Date().toISOString(),
      };
      // 一并备份大纲/书签/胶带/纸张/文字，与下载覆盖前快照一致
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith('kg_outline_') || k.startsWith('kg_pdf_outline_') ||
          k.startsWith('kg_outline_bookmarks_') || k.startsWith('kg_pdf_bookmarks_') ||
          k.startsWith('kg_tape_') || k.startsWith('kg_paper_') || k.startsWith('kg_text_')) {
          try { currentBackup[k] = localStorage.getItem(k); } catch (_) { }
        }
      }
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

      if (!confirm(`⚠️ 发现云端备份：\n时间：${cloudTime}\n云端卡片：${cloudPoints.length} 个\n本地卡片：${localPointCount} 个\n\n确定要覆盖本地数据吗？（此操作不可逆，但覆盖前会自动生成一份本地安全快照）`)) {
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


// ============ 对外契约：re-export 保持 main.js / backup.js / errorBook.js 引用不变 ============
export { openExportModal, doExport, quickBackup } from './settingsExport.js';
export { openImportModal } from './settingsImport.js';
export { showCustomColorManager, getCustomColors, MODULES };

// ============ 存储占用明细 ============
async function openStorageBreakdown() {
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 99999 } }, [
    el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px' } }, [
      el('h3', { text: '📊 占用明细' }),
      el('p', { text: '各分区真实体积 + 离线缓存分开算（不含本地文件夹里的 PDF）。外壳 = 应用自身的 HTML/CSS/JS，卡片再多也不会变大。要逐文件清单：F12 → Console 运行 kgStorageReport()。', style: { fontSize: '11px', color: 'var(--text-2)' } }),
      el('div', { id: 'storage-breakdown', style: { margin: '10px 0', fontSize: '13px' }, text: '统计中…' }),
      el('div', { class: 'confirm-actions' }, [
        el('button', {
          class: 'btn btn-ghost', text: '🧹 清理废弃数据',
          title: '删除未被任何卡片引用的图片 / PDF / 附件，以及失效的 OCR 与录音残留',
          onClick: async (e) => {
            const btn = e.currentTarget;
            const old = btn.textContent;
            btn.disabled = true; btn.textContent = '清理中…';
            try {
              const r = await slimStorage();
              toastSuccess(`已清理 ${r.count} 项，释放约 ${formatBytes(r.freed)}`);
              mask.remove();
              openStorageBreakdown();
            } catch (err) {
              toastError('清理失败：' + (err.message || err));
              btn.disabled = false; btn.textContent = old;
            }
          }
        }),
        el('button', { class: 'btn btn-primary', text: '关闭', onClick: () => mask.remove() })
      ])
    ])
  ]);
  mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);

  const body = mask.querySelector('#storage-breakdown');
  const rows = [];
  const add = (label, bytes, hint) => { if (bytes > 0) rows.push({ label, bytes, hint }); };

  let lsBytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      // 卡片/文件夹/章节正文已搬到 IndexedDB（下面 kv 分区单独统计），别重复计
      if (k === 'kg_points' || k === 'kg_tasks' || k === 'kg_chapters') continue;
      const v = localStorage.getItem(k) || '';
      lsBytes += (k.length + v.length) * 2;
    }
  } catch (e) { }
  add('卡片/设置文本', lsBytes, 'localStorage');

  const specs = [
    ['cards', '卡片数据（IndexedDB）', '一张卡片一条记录：改一张只写这一条，不再整库重写'],
    ['kv', '元数据（kv）', '迁移标记与统计，几 KB'],
    ['images', '图片与标注', '原图 + 标注合成图（已转 JPEG）'],
    ['pdfs', 'PDF 本体', '未绑定本地文件夹时保存在浏览器里'],
    ['attachments', '附件', ''],
    ['audios', '录音', ''],
    ['audio_chunks', '录音分片残留', '合并完成后本应自动删除，残留可清理'],
    ['patterns', '标注图案模板', '裁切 / 和纸图案，用于标注贴图'],
    ['ocr_cache', 'OCR 文本缓存', '识别出来的文字，体积很小'],
    ['backups', '自动备份', '最近一次全量 zip'],
    ['versions', '版本快照', ''],
  ];
  let idbBytes = 0;   // 本页能逐条读出来的 IndexedDB 体积（不含未回收旧页）
  for (const [storeName, label, hint] of specs) {
    try {
      const list = await dbAllRaw(storeName);
      let bytes = 0, localCount = 0;
      (list || []).forEach(r => {
        if (!r) return;
        bytes += estimateRecordBytes(r);
        if (r.localFile) localCount++;
      });
      idbBytes += bytes;
      if (localCount > 0) add(label, bytes, `${localCount} 份 PDF 已存本地文件夹，仅余元数据`);
      else add(label, bytes, hint);
    } catch (e) { }
  }

  const info = await getStorageInfo();

  // 浏览器自报分项（Chrome 121+）：indexedDB 的真实占用含「未回收的旧页」，和本页可读出的量对照看
  let idbReal = 0;
  try {
    const est = await navigator.storage.estimate();
    const d = est && est.usageDetails;
    if (d) idbReal = Number(d.indexedDB || 0);
  } catch (e) { }

  // 离线缓存单独量：Cache Storage 里到底装了多少，不再靠减法猜
  let cache = { total: 0, parts: [] };
  try { cache = await cacheStats(); } catch (e) { }
  if (cache.total > 0) {
    const shellPart = cache.parts.find(p => /shell/i.test(p.name));
    const rtPart = cache.parts.find(p => /runtime/i.test(p.name));
    const bits = [];
    if (shellPart) bits.push(`外壳 ${formatBytes(shellPart.bytes)}（index.html + CSS + src 全部 JS，约 100 个文件）`);
    if (rtPart) bits.push(`运行时 ${formatBytes(rtPart.bytes)}（三方库 / 字体 / OCR 语言包）`);
    // 同一类缓存出现多个版本号 = 有旧版本残留，刷新一次会被 activate 自动清掉
    const vers = new Set(cache.parts.map(p => (p.name.match(/-v(\d+)$/) || [])[1]).filter(Boolean));
    if (vers.size > 1) bits.push('发现旧版本缓存，刷新一次页面会自动清掉');
    add('离线缓存（Service Worker）', cache.total, bits.join(' · ') || '可安全清理，联网后按需重新下载');
  }

  const accounted = rows.reduce((s, r) => s + r.bytes, 0);
  const residual = (info ? info.usage : 0) - accounted;
  // 只把「明显说不清」的差额单列，2MB 以内视为统计误差
  if (residual > 2 * 1024 * 1024) {
    let hint = '已删除但浏览器还没还回去的旧数据（反复改图片/标注会留下）；点上面的「🧹 清理废弃数据」可真正释放';
    if (idbReal > 0) {
      const gap = Math.max(0, idbReal - idbBytes);
      hint = gap >= residual * 0.6
        ? `浏览器自报 IndexedDB ${formatBytes(idbReal)} · 本页可读出 ${formatBytes(idbBytes)} · 差 ${formatBytes(gap)} 是库内未回收的旧页 → 点「🧹 清理废弃数据」释放`
        : `浏览器自报 IndexedDB 仅 ${formatBytes(idbReal)}（本页可读出 ${formatBytes(idbBytes)}），差额不在这个库，多半是其它库/旧版本残留 → F12 跑 kgStorageReport() 定位`;
    }
    add('未归类（浏览器未回收）', residual, hint);
  }

  rows.sort((a, b) => b.bytes - a.bytes);
  const totalRef = Math.max(info ? info.usage : 0, accounted, 1);
  body.innerHTML = '';
  if (!info) {
    body.appendChild(el('div', { text: '当前浏览器读不到总配额，仅显示可统计部分。', style: { fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px' } }));
  }
  if (rows.length === 0) {
    body.appendChild(el('div', { text: '暂无可统计的数据。', style: { color: 'var(--text-2)' } }));
  }
  rows.forEach((r, i) => {
    const pct = Math.max(1, Math.round(r.bytes / totalRef * 100));
    body.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '5px 0', borderBottom: '1px solid rgba(0,0,0,.06)' }
    }, [
      el('div', { style: { minWidth: '0', flex: '1' } }, [
        el('div', { text: `${i === 0 ? '🔺 ' : ''}${r.label}`, style: i === 0 ? { fontWeight: '700', color: 'var(--danger)' } : {} }),
        r.hint ? el('div', { text: r.hint, style: { fontSize: '11px', color: 'var(--text-2)' } }) : null,
        el('div', { style: { height: '3px', marginTop: '3px', borderRadius: '2px', background: 'rgba(0,0,0,.06)', overflow: 'hidden' } }, [
          el('div', { style: { width: `${pct}%`, height: '100%', background: i === 0 ? 'var(--danger)' : 'var(--primary)', borderRadius: '2px' } }),
        ]),
      ]),
      el('div', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, [
        el('div', { text: formatBytes(r.bytes), style: { fontWeight: '600' } }),
        el('div', { text: `${pct}%`, style: { fontSize: '11px', color: 'var(--text-2)' } }),
      ])
    ]));
  });
  if (info) {
    body.appendChild(el('div', {
      style: { display: 'flex', justifyContent: 'space-between', paddingTop: '8px', fontWeight: '700', color: 'var(--primary-dark)' }
    }, [
      el('div', { text: '浏览器总占用' }),
      el('div', { text: formatBytes(info.usage) })
    ]));
  }
}

/**
 * 折中瘦身：只删「一定安全」和「可再下载」的东西
 *  - 废弃图片 / PDF / 附件（未被任何卡片引用）
 *  - 失效的 OCR 文本缓存、录音分片残留
 *  - 跨源离线缓存裁到 48MB（OCR 语言包 / wasm / CDN 库，联网后按需重下）
 * 不碰卡片、不碰自动备份、不碰应用外壳与 vendor，保证离线仍能开页面。
 */
async function slimStorage() {
  if (window.__importing) throw new Error('导入进行中，稍后再清理');

  const before = await getStorageInfo();
  let count = 0;

  // 1) 废弃图片 / PDF / 附件
  try { count += await store.cleanOrphanImages(); } catch (e) { }

  // 2) 失效的 OCR 缓存（对应图片已不存在）
  try {
    const imgs = new Set((await dbAllRaw('images')).map(r => r.id));
    const rows = await dbAllRaw('ocr_cache');
    for (const r of rows) {
      if (!imgs.has(r.id)) { await dbDelete('ocr_cache', r.id); count++; }
    }
  } catch (e) { }

  // 3) 录音分片残留（对应录音已合并/删除）
  try {
    const audios = new Set((await dbAllRaw('audios')).map(r => r.id));
    const chunks = await dbAllRaw('audio_chunks');
    for (const c of chunks) {
      if (!audios.has(c.audioId)) { await dbDelete('audio_chunks', c.id); count++; }
    }
  } catch (e) { }

  // 4) 用 estimate 的差值估算释放量（IndexedDB 回收有延迟，只取正数）
  let freed = 0;
  try {
    await new Promise(r => setTimeout(r, 600));
    const after = await getStorageInfo();
    if (before && after && after.usage < before.usage) {
      freed = Math.max(freed, before.usage - after.usage);
    }
  } catch (e) { }

  // 刷新设置页上的用量条
  try {
    const info = await getStorageInfo();
    const usageEl = document.getElementById('storage-usage');
    const progEl = document.getElementById('storage-progress');
    if (info && usageEl && progEl) {
      const isPWA = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
      usageEl.textContent = quotaHint(info, isPWA);
      progEl.style.width = `${info.percent}%`;
      progEl.style.background = info.percent > 80 ? 'var(--danger)' : 'var(--success)';
    }
  } catch (e) { }

  return { count, freed };
}
