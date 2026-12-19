import { el, clear } from '../utils/dom.js';

export function renderHelp() {
  const view = document.getElementById('view');
  clear(view);
  document.getElementById('page-title').textContent = '❓ 帮助中心';
  document.getElementById('btn-back').classList.remove('hidden');
  document.getElementById('btn-back').onclick = () => history.back();

  view.style.padding = '16px';
  view.style.display = 'block';
  view.style.overflowY = 'auto';

  const container = el('div', { style: { width: '100%', maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: '0px' } });
  view.appendChild(container);

  container.appendChild(el('h2', { text: '📖 资料复习 - 终极操作手册', style: { textAlign: 'center', marginBottom: '4px', color: 'var(--primary-dark)', fontSize: '20px' } }));

  // ================= 🔍 帮助内搜索 =================
  const searchBox = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--card)', border: '1px solid rgba(0,0,0,.08)', borderRadius: '8px', padding: '8px 10px', marginBottom: '4px' } });
  const searchInput = el('input', {
    type: 'search',
    placeholder: '🔍 搜索帮助内容（标题或正文）…',
    style: { flex: '1', minWidth: '0', padding: '8px 10px', fontSize: '14px', border: '1px solid rgba(0,0,0,.12)', borderRadius: '6px', outline: 'none', background: 'var(--bg)', color: 'var(--text)' }
  });
  const searchCount = el('span', { text: '', style: { fontSize: '12px', color: 'var(--text-2)', flexShrink: '0', whiteSpace: 'nowrap' } });
  const searchClear = el('button', {
    class: 'btn btn-sm btn-ghost', text: '清除',
    style: { flexShrink: '0', padding: '0 8px', height: '32px', fontSize: '12px', display: 'none' },
    onClick: () => { searchInput.value = ''; applyHelpSearch(''); }
  });
  searchBox.appendChild(searchInput);
  searchBox.appendChild(searchCount);
  searchBox.appendChild(searchClear);
  container.appendChild(searchBox);

  function applyHelpSearch(raw) {
    const q = (raw || '').trim().toLowerCase();
    let hit = 0;
    container.querySelectorAll('.help-section').forEach(sec => {
      // 正文改为展开时才注入 DOM，搜索用建节时缓存的纯文本（标题 + 正文去标签）
      const hay = sec.__searchText !== undefined ? sec.__searchText : (sec.textContent || '').toLowerCase();
      const matched = !q || hay.includes(q);
      sec.style.display = matched ? '' : 'none';
      if (typeof sec.__setOpen === 'function') sec.__setOpen(!!q && matched);
      if (matched && q) hit++;
    });
    searchCount.textContent = q ? `${hit} 节命中` : '';
    searchClear.style.display = q ? '' : 'none';
  }
  searchInput.addEventListener('input', (e) => applyHelpSearch(e.target.value));

  // ================= 🚨 全局红字警告 =================
  container.appendChild(el('div', {
    style: {
      background: 'rgba(239,71,111,0.1)', border: '1px solid var(--danger)', color: 'var(--danger)',
      padding: '12px', borderRadius: '8px 8px 0 0', fontSize: '13px', fontWeight: 'bold', lineHeight: '1.6', marginBottom: '0px'
    }
  }, [
    el('div', { text: '🚨 数据绝对安全警告（必读）' }),
    el('div', { text: '1. 【清除缓存极高危】在浏览器设置里清除数据时：勾选⚠️“清除网页数据/Cookie/站点数据/IndexedDB（不同浏览器稍许不同，若不确定要勾选哪些可先测试一下）”！这等同于把本系统彻底格式化。如果一定要清理，请只清理“缓存的图片和文件”。', style: { fontWeight: 'normal', marginTop: '4px' } }),
    el('div', { text: '2. 【换浏览器/换设备】数据完全隔离，请务必先用【导出数据】功能打包 ZIP 备份。', style: { fontWeight: 'normal', marginTop: '4px' } }),
    el('div', { text: '3. 【安装到本地】如果你想下载安装为独立 App（PWA），必须在浏览器弹出的权限弹窗中点击“允许”，否则会安装失败。若没弹窗，就前往本地权限打开允许', style: { fontWeight: 'normal', marginTop: '4px' } })
  ]));

  // ================= 💾 存储扩容醒目提示（顶部常驻） =================
  container.appendChild(el('div', {
    style: {
      background: 'rgba(46,204,113,.12)', border: '1px solid var(--success)', color: 'var(--text-1)',
      padding: '5px 8px', borderRadius: '0', fontSize: '12px', lineHeight: '1.45', marginBottom: '0px',
      display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap'
    }
  }, [
    el('span', { text: '💾', style: { fontSize: '13px' } }),
    el('span', { text: '空间不够？把 PDF 和卡片都存到磁盘：', style: { fontWeight: 'bold', color: 'var(--success)' } }),
    el('span', { text: '桌面 Chrome/Edge 到「设置 → 存储用量与瘦身」点「绑定本地文件夹」，PDF 写成真实文件、卡片自动同步「卡片数据.json」，整个文件夹拷走即可迁移；刷新后浏览器会要求确认一次授权，点页面任意处或提示里的「立即恢复」即可（安卓平板也支持；iPad 自动回落）。' })
  ]));

  // ================= 核心折叠面板生成器 =================
  function createSection(title, htmlContent) {
    let isOpen = false;
    let bodyReady = false;

    const contentDiv = document.createElement('div');
    contentDiv.className = 'help-section-body';
    // 首屏只渲染 22 个标题行；95KB 正文 HTML 等到「点开这一节」或「搜索命中」时才注入。
    // 之前一进帮助页就把全部正文 innerHTML 解析一遍，平板上首次点入会明显卡顿。
    const injectBody = () => {
      if (bodyReady) return;
      bodyReady = true;
      contentDiv.innerHTML = htmlContent;
    };
    contentDiv.style.display = 'none';
    contentDiv.style.padding = '8px 14px';
    contentDiv.style.fontSize = '14px';
    contentDiv.style.lineHeight = '1.8';
    contentDiv.style.color = 'var(--text-2)';
    contentDiv.style.borderTop = '1px solid rgba(0,0,0,.05)';
    contentDiv.style.overflowWrap = 'break-word';

    const arrow = el('span', { text: '▸', style: { color: 'var(--text-2)', fontSize: '12px', transition: 'transform 0.2s' } });

    const sectionEl = el('div', {
      class: 'help-section',
      style: { background: 'var(--card)', borderRadius: '0', boxShadow: 'var(--shadow)', overflow: 'hidden', borderBottom: '2px solid #87CEEB' }
    }, [
      el('div', {
        class: 'help-section-head',
        style: { padding: '9px 14px', fontSize: '15px', fontWeight: '600', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
        onClick: () => sectionEl.__setOpen(!isOpen)
      }, [
        el('span', { text: title }),
        arrow
      ]),
      contentDiv
    ]);

    // 供帮助内搜索统一展开/收起，保持 isOpen 与视觉同步
    sectionEl.__setOpen = (open) => {
      isOpen = open;
      if (open) injectBody();
      contentDiv.style.display = open ? 'block' : 'none';
      arrow.style.transform = open ? 'rotate(90deg)' : 'rotate(0deg)';
    };
    // 搜索用文本快照：标题 + 正文去标签（小写），避免搜索时依赖已注入的 DOM
    sectionEl.__searchText = ((title || '') + ' ' + String(htmlContent || '').replace(/<[^>]*>/g, ' ')).toLowerCase();
    return sectionEl;
  }

  // ================= 插入内容 =================

  container.appendChild(createSection('📚 1. 资料库与全能文件夹管理', `
    <div style="margin-bottom: 8px;"><b>👉 无限层级的树状结构：</b><br>系统支持「文件夹 -> 子文件夹 -> 卡片」的无限极嵌套。在首页、侧边栏均以树状展示，点击小三角可快速折叠或展开。</div>
    <div style="margin-bottom: 8px;"><b>👉 全能管理面板（批量操作）：</b><br>在首页点击顶部的「⚙️ 管理」按钮，进入文件夹的高级管理模式。此时每个文件夹左侧会出现勾选框，支持<b>全选、全不选、批量删除</b>。</div>
    <div style="margin-bottom: 8px;"><b>👉 跨级复制与移动（杀手锏）：</b><br>在管理模式下，一键「复制」或「移动」选中的文件夹。系统会弹出全能归档面板，让你选择粘贴到<b>“当前层级”、“其他现有文件夹”、或“新建文件夹并归入”</b>。</div>
    <div style="margin-bottom: 8px;"><b>👉 散落卡片特殊管理：</b><br>无归属的卡片进入首页“散落卡片”区。点击「☑ 多选」同样支持全选、复制、粘贴、移入指定文件夹及批量删除。</div>
  `));

  container.appendChild(createSection('📊 2. 资源总览页（文件夹视图）常见问答 FAQ', `
    <div style="margin-bottom: 10px; color: var(--text-2);">下面是资源总览页「文件夹下拉 / 筛选 / 列表标签」最常见的 10 个问题，逐条点击展开查看。</div>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 资源总览页顶部那两个开关（按卡片文件夹 / 按文件文件夹）是做什么的？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">它们是<b>两个互斥视角</b>：<b>「按卡片文件夹」</b>按<b>知识点卡片</b>所属文件夹归类筛选；<b>「按文件文件夹」</b>按<b>附件文件</b>的分组归类。两个开关的下拉展示<b>同一棵文件夹树</b>，只是底层匹配字段不同（前者匹配卡片的文件夹归属，后者匹配文件的分组）。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 下拉里的文件夹树是从哪来的？和左侧侧边栏一致吗？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">完全一致。下拉直接读取系统唯一文件夹数据源（<code>kg_tasks</code>），按 <code>parentId</code> 递归还原层级，并<b>按深度缩进</b>逐层显示任务名，跟侧边栏一样。<b>📂 表示有子文件夹</b>，<b>📄 表示末端节点</b>。例如：📂 11 →（缩进）📂 22 →（缩进）📄 11 / 📄 12。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 选中一个父文件夹，它下面子文件夹里的卡片会自动出来吗？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">会。选中任意父节点，系统会把它<b>本身 + 下面所有层级的子文件夹</b>里的卡片一并筛出来，不需要逐个子文件夹去点。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 我有两个同名「11 (副本)」，筛选会不会把它们串在一起？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">不会。即使下拉里两个选项文字一模一样，底层也用<b>每个文件夹各自的唯一 ID</b> 作区分——你点中哪个就只筛哪个的子树。显示文字不变，区分在内部完成。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 下拉里那几个「全部 / 无任务归属 / 未分组文件」是什么意思？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">三个固定特殊选项：<b>「📁 全部卡片文件夹 / 全部文件文件夹」</b>＝不筛选、看全部；<b>「🗂 无任务归属」</b>＝列出没归到任何文件夹的散落卡片；<b>「🗂 未分组文件」</b>＝文件视角下还没分组的文件。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 列表模式下，怎么知道每条记录属于哪个文件夹？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">切到列表视图后，<b>每一行右侧始终显示</b>该记录的完整文件夹路径标签（如「📁 11/22」）；没有归属的显示灰字「未归属」。<b>直接点这枚标签就能按该文件夹筛选</b>，省得再去下拉里翻。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 点击卡片名称会发生什么？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">会直接跳转到它所属文件夹的页面（路由 <code>#/folder/文件夹ID</code>）。注意目前只<b>跳到文件夹页</b>，还不会自动高亮那张具体的卡片。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 「按文件文件夹」这一栏几乎是空的，是不是坏了？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">不是故障，是数据现状——文件记录里暂时还没写入「所属分组(group)」字段，所以文件视角下绝大多数落进「🗂 未分组文件」。等你用 <b>「📁 移动到…」批量把文件分进文件夹</b>之后，这棵树会自动出现内容，无需额外操作。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 顶部黄色「共有 N 个附件仅保留了关联记录」是什么意思？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">说明这些图片/PDF 的<b>实际文件已不在本机存储</b>（多为换设备、清缓存或文件被瘦身），系统只剩名称与归属。<b style="color:var(--danger)">这类条目点击或预览可能打不开</b>，属预期现象；但名称、所属关系仍可正常浏览、搜索和导出。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 怎么导出、怎么批量多选？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">顶部提供 <b>JSON / CSV 一键导出</b>（会弹出路径选择），并有 <b>「☑ 多选」</b> 批量操作。导出表里保留了「文件夹」等溯源列，仅用于表格溯源，不影响界面分组展示。</div>
    </details>
  `));

  container.appendChild(createSection('🔍 3. 批量查找替换与特殊字符处理 (进阶)', `
    <div style="margin-bottom: 8px;"><b>👉 支持多种替换模式：</b><br>在批量选择页面，点击「🔍 查找替换」即可调出高级面板。支持<b>普通文本替换</b>和<b>序列自动替换</b>（如将 <code>1.</code> 批量转为 <code>一、</code>）。</div>
    <div style="margin-bottom: 8px;"><b>👉 序列递进与前后缀：</b><br>勾选“序列自动替换”后，可设置数字/中文/字母递进。还能自定义在数字前加符号（如 <code>(1)</code>）或在后加符号（如 <code>1、</code>）。支持指定特定序号（如只替换第 4、6、7 个）。</div>
    <div style="margin-bottom: 8px;"><b>👉 常用场景一键套用：</b><br>内置了 9 种超实用场景（删混合序号、删空行、去首尾空格等），点击「📋 套用」即可一键填入，无需手写正则表达式。</div>

    <div style="margin-top: 12px; margin-bottom: 8px; border-top: 1px dashed rgba(0,0,0,.1); padding-top: 12px;"><b>👉 极客教程：如何查找换行、空格等特殊字符？</b><br>
    查找框内置了正则表达式（RegExp）引擎。直接打字搜不到“换行”或“Tab 空白”，必须输入特定的代码：</div>
    
    <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 12px;">
      <thead><tr style="background: rgba(142,202,230,.1);"><th style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: left; width: 90px;">查找目标</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: left; width: 100px;">输入代码</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: left;">举例说明与进阶用法</th></tr></thead>
      <tbody>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">换行符</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;"><code>\\n</code></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">输入 <code>\\n</code> 即可匹配所有换行。如果想删除“空行”（连续两个换行），查找框输入 <code>\\n\\n</code>，替换框留空即可。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">所有空白符</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;"><code>\\s</code></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">匹配空格、Tab 制表符、换行等一切看不见的空白。输入 <code>\\s+</code> 可以匹配连续的一大段空白。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">行首位置</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;"><code>^</code></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">比如你想在所有段落的开头加上一个符号，查找框输入 <code>^</code>，替换框输入 <code>★ </code>。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">行尾位置</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;"><code>$</code></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">比如你想在每句话结尾加句号，查找框输入 <code>$</code>，替换框输入 <code>。</code>。</td></tr>
      </tbody>
    </table>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">💡 实战场景 1：如何把从 PDF 复制的“超级多回车”变成“单个回车”？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">
        从 PDF 复制文字时，经常会带有一大堆空行。<br>
        1. 查找框输入：<code>(\\n)\\s*\\n</code><br>
        2. 替换框输入：<code>\\n</code><br>
        3. 点【全部替换】。这会把所有的连续多个换行，全部强制压缩成 1 个换行。
      </div>
    </details>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">💡 实战场景 2：如何把文字前后的所有空格都删掉？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">
        1. 查找框输入：<code>^\\s+|\\s+$</code><br>
        2. 替换框留空。<br>
        3. 点【全部替换】。这代表“清除每一行开头的所有空白”以及“清除每一行末尾的所有空白”。
      </div>
    </details>

    <div style="margin-bottom: 8px;"><b>👉 搜索历史与管理：</b><br>搜索/替换弹窗会自动记住最近的查找内容，点「历史记录 (N)」展开后可直接点选复用；点「管理」支持 <b>全选 / 全不选 / 删除(n)</b>。</div>
    <div style="margin-bottom: 8px;"><b>👉 排版撤销 / 重做：</b><br>卡片编辑页工具栏的 <b>↶ / ↷</b> 用于撤销、重做文字内容和样式（详见第 13 节工具栏说明）。</div>
  `));

  container.appendChild(createSection('🖼️ 4. 附件、PDF 与多模态录入', `
    <div style="margin-bottom: 8px;"><b>👉 多源极速录入：</b><br>点击输入框右侧的 <code>📷</code>，在「选择图片来源」面板里按需选择：<br>
      · <b>📷 拍照识别文字</b>：拍照后自动 OCR 提取文字并插入输入框（不保存图片本体）；<br>
      · <b>🔍 图片/PDF选页识别文字</b>：选一张图片或 PDF，只提取文字插入输入框，<b>不保存文件本体</b>；<br>
      · <b>🖼️ 导入本地图片</b>：可多选图片，<b>只单纯导入图片</b>，不自动识别文字；<br>
      · <b>📄 从 PDF 选页</b>：可多选 PDF，勾选页面后把选中的页作为图片插入当前编辑框，<b>同样只导入图片、不自动识别文字</b>。<br>
      <span style="color:var(--danger)">⚠️ 离线注意：OCR 的语言包和识别引擎体积较大，不随页面预缓存。<b>第一次使用 OCR 前必须先联网用一次</b>，让它下载并落盘，之后断网才能识别（详见第 10 节「离线使用说明」）。</span></div>
    <div style="margin-bottom: 8px;"><b>👉 文件来源面板（常用文件夹）：</b><br>选图片/PDF 时会先弹出文件来源面板：可点常用文件夹直接勾选里面的图片或 PDF，也可点「📱 从设备选择」走系统文件选择框。文件列表每行显示 <b>34×34 缩略图 + 文件名 + 第二行「修改时间 · 文件大小」</b>；默认按 <b>时间↓（最新在上）</b> 排序，可切换 时间↑ / 名称，也可点「＋ 添加常用文件夹」并调整常用文件夹顺序。</div>
    <div style="margin-bottom: 8px;"><b>👉 图片也算正文内容：</b><br>内容区 / 文字解释区里的图片属于卡片内容，<b>只有图片（没有文字）也可以保存卡片</b>；图片会插入编辑框并显示，在内容区或解释区删除图片时，下方图文附件列表里对应的图片记录也会<b>同步删除</b>。</div>
    <div style="margin-bottom: 8px;"><b>👉 画质自由选择：</b><br>导入 PDF 时可以选清晰度，共 14 档：<b>自动（默认，最锐利）/ 0.7x / 0.8x / 0.9x / 1.0x / 1.1x / 1.2x / 1.3x / 1.5x / 2.0x / 2.2x / 2.3x / 2.5x / 3.0x</b>；选完记在这份 PDF 上，阅读器里点 <code>🔎</code> 可随时改（第 11 节有全表）。</div>
    <div style="margin-bottom: 8px;"><b>👉 图文附件管理：</b><br>支持批量上传、重名自动加后缀、图片自动压缩、视图切换、批量移动、导出 ZIP、批量删除。</div>
    <div style="margin-bottom: 8px;"><b>👉 PDF 高级阅读：</b><br>支持双指缩放、单双页、全屏。支持大纲与书签自动顺延页码。支持框选截图、划词提取、插入新页面（横线/方格/答题卡）。</div>
    <div style="margin-bottom: 8px;"><b>👉 文件夹里的 PDF 批量标注、删除与还原：</b><br>勾选多份 PDF 可「🎨 批量标注」依次开工；点「🗑」删除会先进回收站，30 天内可还原，只有彻底删除才清文件本体。<b>详细步骤见第 22 节「文件夹里的 PDF」。</b></div>
  `));

  container.appendChild(createSection('❗ 5. 错题本与沉浸式重练', `
    <div style="margin-bottom: 8px;"><b>👉 错题录入与分类：</b><br>点击「➕ 新增错题」快速录入。编辑卡片时可设置错因（📚 知识盲区 / ✏️ 粗心大意），错题本支持按错因过滤。</div>
    <div style="margin-bottom: 8px;"><b>👉 错题本全能管理：</b><br>点击「⚙️ 管理」，支持全选、批量删除、复制、粘贴到其他文件夹等全套操作。</div>
    <div style="margin-bottom: 8px;"><b>👉 间隔算法：</b><br>点击「🎯 开始重练」全屏展示题目。自评“记得”拉长下次复习间隔；“忘了”则重置到 1 天。</div>
  `));

  container.appendChild(createSection('⏰ 6. 倒计时与侧边栏配置', `
    <div style="margin-bottom: 8px;"><b>👉 多考试倒计时：</b><br>去「考试倒计时」页面添加多个目标。在列表里勾选「侧边栏显示」才会出现在侧边栏上。支持批量管理。</div>
    <div style="margin-bottom: 8px;"><b>👉 界面个性化：</b><br>去「设置」的「外观与侧边栏」中，可自由选择“错题本”和“倒计时”在侧边栏的显示位置（顶部/中部/底部），以及倒计时的字体大小。</div>
  `));

  container.appendChild(createSection('☁️ 7. 存储容量、数据安全与云同步', `
    <div style="margin-bottom: 8px;"><b>👉 存储限制（额度由浏览器按设备分配）：</b><br>网页不能自行设定或调高配额——浏览器先按设备算出总额度，再分给本站。桌面 Chrome/Edge 通常可用磁盘的约 60%，额度会随硬盘大小变化；手机/平板由系统封顶，普通网页模式常被限制在几 GB，装成 PWA 并“添加到主屏幕”会宽松一些但仍受系统约束。另外权限申请只是防止浏览器自动清理数据，并不会增加额度。</div>
    <div style="margin-bottom: 8px; background: rgba(46,204,113,.12); border: 1px solid var(--success); border-radius: 8px; padding: 10px 12px; line-height: 1.8;"><b style="color: var(--success);">💾 存储不够用？去「设置 → 存储用量与瘦身」扩容（推荐）</b><br><b>操作路径：Chrome/Edge →「设置 → 存储用量与瘦身」→ 点「绑定本地文件夹」</b>，之后新导入的 PDF 会写成真实文件，<b>卡片数据会自动同步一份「卡片数据.json」到同一个文件夹</b>；整个文件夹拷走即可迁移/备份全部资料，上限就是磁盘剩余空间，浏览器额度不再增长。<br><b>⚠️ 刷新后要再确认一次：</b>文件系统权限是会话级的，浏览器刷新/重开后一定退回待确认状态——这是浏览器规定，不是故障。此时<b>点页面任意地方就会自动重新申请</b>，也会弹一条提醒带「立即恢复」按钮；设置页文件夹框会显示黄字「待授权」，点「重新授权」同样可恢复，卡片本身从不丢失。换设备后点「恢复卡片」可从 JSON 一键写回。<br><b>支持范围：</b>桌面 Chrome/Edge 86+、安卓平板 Chrome 132+/三星浏览器 29+（均需 HTTPS）；iPad（Safari 等 iOS 浏览器）不支持，会自动回落到浏览器额度，功能不受影响。<br>手机/iPad 请定期用「导出数据」存网盘并清理本地空间。</div>
    <div style="margin-bottom: 8px;"><b>👉 一键瘦身：</b><br>去设置页点击「🧹 一键清理废弃图片」，系统会物理删除无关联的孤儿图片和 PDF。</div>
    <div style="margin-bottom: 8px;"><b>👉 WebDAV 云同步：</b><br>设置页最下方填入坚果云账号。上传前自动生成“安全快照”，下载前支持恢复。</div>
    <div style="margin-bottom: 8px;"><b>👉 多标签页防冲突：</b><br>多标签页打开系统会亮红条警告，防止数据覆盖。每日首次打开会自动生成快照。</div>
    <div style="margin-bottom: 8px;"><b>👉 「导出数据」ZIP 里到底装了什么（v12 起）：</b><br>
      数据：文件夹结构、卡片、<b>自定义大纲层级</b>、PDF 大纲与书签、标签、速记、系统设置；<br>
      文件：图片与笔迹（<code>images/</code>）、<b>PDF 本体（<code>pdfs/</code>）</b>、其他附件（<code>files/</code>）；<br>
      <b>PDF 按归属归档</b>：<code>pdfs/文件夹名/…</code>，卡片里导入的 PDF 落在 <code>pdfs/文件夹名/卡片摘要/…</code>；文件名就是 PDF 原名，<b>不带 id 后缀</b>，同一目录重名自动加 <code> (1)</code>。<br>
      <b>文件夹里的 PDF（📕）也会一起备份</b>——包括名字、页数、排序和状态标签，恢复后文件夹里照原样列出来。<br>
      <b>自定义大纲（📋）</b>会连同父子层级、包含的卡片一起搬过去：恢复时大纲 id、父级 id、卡片 id 全部换成新的，同文件夹同名的自动跳过，不会重复生成。<br>
      恢复时一律安全合并：同文件夹里重名就自动改成 <code>名字 (1)</code>、<code>名字 (2)</code>；同一份文件已经挂过就不重复挂。旧版备份包（PDF 放在 <code>files/</code>、名字只带 4 位 id）也能识别，会自动还原成真正的 PDF，而不是当成附件。</div>
    <div style="margin-bottom: 8px;"><b>👉 导出时 PDF 勾在哪：</b><br>
      「导出数据」弹窗里先选「📦 ZIP 完整包」，再看 <b>第 2 块「数据模块」</b>（两列小方块）。PDF 对应两项：<br>
      · <b>📕 文件夹里的 PDF（含文件本体）</b> —— 用悬浮球导入到文件夹的 PDF；<br>
      · <b>🖼️ 图片（含笔迹/卡片内 PDF）</b> —— 卡片里「+ 加 PDF」导入的 PDF 跟着这一项走。<br>
      两项都要勾，恢复后 PDF 才点得开。数据模块被折叠时点标题前的 ▸ 展开即可。<br>
      同在这块里的 <b>📋 自定义大纲（层级）</b> 勾上才会备份大纲结构；不勾只搬卡片，大纲会散。</div>
    <div style="margin-bottom: 8px;"><b>👉 范围树怎么用：</b><br>
      每个文件夹后面显示 <code>n 张卡片 · n 个 PDF</code>；展开后有 <b>大纲 / 💡 游离卡片 / 📕 PDF</b> 三组，点组标题的 ▸ 就能收起/展开。<br>
      大纲组里按层级列出大纲，<b>大纲下的卡片直接显示在它下面</b>；没归入任何大纲的卡片落在「游离卡片」组。<br>
      卡片与 PDF 都能单独取消勾选（PDF 取消后名字变灰划线，本体也不进包）。</div>
  `));

  container.appendChild(createSection('🎨 8. 沉浸式标注画板', `
    <div style="margin-bottom: 8px;"><b>👉 全功能笔刷：</b><br>支持圆珠笔、钢笔、毛笔、铅笔（0.01 极细精度），压感渲染极佳。</div>
    <div style="margin-bottom: 8px;"><b>👉 记忆胶带与图层：</b><br>独立图层遮挡重点。点击胶带可快速显隐；橡皮擦除自动记录路径。支持自定义花样和图层顺序调整。</div>
    <div style="margin-bottom: 8px;"><b>👉 扩展画布：</b><br>支持按像素向四周扩展白边，原图居中不变形，不覆盖原有笔记。</div>
  `));

  container.appendChild(createSection('⌨️ 9. 极客快捷键与平板手势', `
    <div style="margin-bottom: 8px;">在电脑端，你可以完全脱离鼠标：</div>
    <div style="margin-bottom: 4px;"><code>Ctrl + K</code> / <code>/</code>：唤起全局搜索。</div>
    <div style="margin-bottom: 4px;"><code>N</code>：在文件夹下新建卡片。</div>
    <div style="margin-bottom: 4px;"><code>空格键</code>：复习时翻开答案。</div>
    <div style="margin-bottom: 4px;"><code>1 / 2 / 3</code>：极速自评。</div>
    <div style="margin-bottom: 4px;"><code>Ctrl + Z</code>：画板内撤销操作。</div>
    <div style="margin-top: 12px;"><b>👉 平板专属手势：</b><br>全局长按任意按钮 500ms 弹出气泡提示；部分卡片支持左滑删除、右滑标星；输入框聚焦时自动躲避软键盘。</div>
  `));

  container.appendChild(createSection('📱 10. 全平台安装指南 (PWA)', `
    <div style="margin-bottom: 8px;"><b>👉 电脑端安装（Edge / Chrome）：</b><br>
    在地址栏右侧点击类似“电脑屏幕带向下箭头”的小图标（或在右上角菜单里找“安装应用”），即可安装为独立桌面 App，以后像微信一样双击打开。</div>

    <div style="margin-bottom: 8px;"><b>👉 iPad / iPhone 安装 (Safari 浏览器)：</b><br>
    苹果系统极其严格，必须用自带的 <b>Safari 浏览器</b>。<br>
    1. 在 Safari 打开网址。<br>
    2. 点击顶部地址栏右侧的「分享」按钮（方框带向上箭头）。<br>
    3. 往下滑，找到并点击 <b>「添加到主屏幕」</b>，然后点“添加”。<br>
    点开桌面图标，就是全屏无地址栏的沉浸式体验。</div>

    <div style="margin-bottom: 8px;"><b>👉 安卓平板 / 手机安装（强烈推荐 Chrome）：</b><br>
    安卓系统碎片化严重，很多自带浏览器（如某些华为、小米自带浏览器，或夸克、百度 App）根本不支持真正的 PWA 安装，点了没反应或者只生成一个带网址的普通书签。<br>
    <b>💡 终极建议：</b>务必去应用商店下载一个 <b>Google Chrome 浏览器</b>。<br>
    1. 用 Chrome 打开网址。<br>
    2. 点击右上角三个点 <code>⋮</code>。<br>
    3. 选择 <b>「安装应用」</b> 或 <b>「添加到主屏幕」</b>。<br>
    Chrome 的兼容性是目前全世界最好的，保证一键安装，全屏独立运行！</div>

    <div style="margin-bottom: 8px;"><b>👉 为什么点安装“没反应”？</b><br>
    如果你之前装过旧版本，或者点了没反应，请去浏览器设置里 <b>清除该网站的缓存和 Cookie</b>。如果依然不行，请打开浏览器的 <b>无痕模式 / 隐私模式</b>，输入网址再点安装。</div>

    <div style="margin-bottom: 8px; margin-top: 16px; border-top: 1px dashed rgba(0,0,0,.1); padding-top: 16px;">
      <b>👉 安装好了，但是“下载”列表里为什么找不到？</b><br>
      <span style="color: var(--danger);">这是一个常见的误区：PWA 应用不是普通的安装包（像 APK 或 EXE），它不需要“下载”。</span>
      当你点击“添加到主屏幕”时，浏览器只是把当前的“网址”和“图标”打包成了一个快捷方式。所以，<b>去浏览器的“下载记录”里是绝对找不到它的！</b> 所有的系统代码都是在您点击图标的那一瞬间，由浏览器实时加载的。
    </div>

    <div style="margin-bottom: 8px;">
      <b>👉 那到底去哪里找？</b><br>
      1. 去平板的<b>系统桌面</b>向左或向右滑，或者打开平板底部的<b>“所有应用 / 应用抽屉”</b>。<br>
      2. 有些平板会自动把它放进一个叫“浏览器快捷方式”或“推荐应用”的系统文件夹里。仔细找找名为“资料复习”的图标。
    </div>

    <div style="margin-bottom: 8px;">
      <b>👉 如何判断它是不是真正的独立 App？</b><br>
      去桌面点击打开那个新建的图标：<br>
      - <b>如果是真的 PWA App：</b>打开后，顶部<b>没有</b>浏览器的地址栏、没有底部的浏览器黑边、没有任何多余按钮，直接全屏展示你的系统。<br>
      - <b>如果只是普通书签快捷方式：</b>打开后，顶部依然有网址栏。这说明你用的这款平板自带浏览器阉割了 PWA 全屏功能。<br>
    </div>

    <div style="margin-bottom: 8px; margin-top: 16px; border-top: 1px dashed rgba(0,0,0,.1); padding-top: 16px;">
      <b>👉 离线使用说明（重要，请先看一遍）：</b><br>
      系统用 Service Worker（SW）把<b>页面、代码、样式</b>缓存到本地，联网打开过一次后，断网也能正常打开、录卡片、做标注、导入导出。<br>
      1. <b>首次必须联网打开一次并刷新一次</b>，SW 才完成安装和预缓存；F12 → Application → Service Workers 显示 <code>Activated</code> 即成功。<br>
      2. <b>⚠️ OCR 是唯一例外：</b>拍照识别用的<b>识别引擎与中英文语言包不预缓存</b>（引擎约 3.9MB、中文包约 2MB、英文包约 3MB），为避免安装失败和设备存储吃紧，SW <b>故意不预缓存</b>它们。所以<b>联网状态下先成功用一次 OCR</b>（拍一张图识别一次），让它下载并存入本地缓存，之后断网才能正常识别。换设备或清理站点缓存后，同样需要重新联网用一次。<br><b>📴 要不要离线缓存由你决定：</b>「设置 → 存储用量与瘦身 → 离线缓存」可以一键关闭并清空（注销 SW + 删除 Cache Storage）。<b>关闭后必须联网才能打开</b>，断网打不开、OCR 也不能用；缓存本身通常只有 1–2MB，关掉省不了多少，别指望靠它回收大空间。<br><b>🧹 存储数字虚高怎么办：</b>IndexedDB 删记录后空间不会立刻归还，反复改图片/标注会留下「已删除未回收」区。到「设置 → 存储用量与瘦身 → 🗜 压缩回收」重建一次数据库即可真正释放（先导出备份，并关掉其它标签页）。<br>
      <span style="color:var(--text-2)">这些资源已固定到国内可直连的源（引擎脚本走 cdnjs、wasm 走 npmmirror、语言包走 jsdelivr 的 gcore 节点），不需要翻墙。若仍提示「识别引擎没有返回错误信息」，基本就是这个网络连不上上述域名，换个网络再试即可。</span><br>
      3. <b>数据按域名隔离：</b>换网址（例如从 <code>localhost</code> 换到 <code>github.io</code>）等于全新空库，旧数据不会自动跟过去，请用「设置 → 导出数据 ZIP / 导入」搬家。<br>
      4. 手机/平板断网识别失败时，先检查是不是第 2 点没做——这是最常见的原因，不是功能坏了。
    </div>
  `));

  container.appendChild(createSection('⚙️ 11. PDF 清晰度怎么选（含 14 档画质）', `
    <div style="margin-bottom: 8px;"><b>👉 导入时的清晰度选择：</b><br>点「加 PDF」时会弹出「阅读清晰度」面板，共 <b>14 档</b>：自动 + 0.7 / 0.8 / 0.9 / 1.0 / 1.1 / 1.2 / 1.3 / 1.5 / 2.0 / 2.2 / 2.3 / 2.5 / 3.0。选完记在这份 PDF 上，阅读器点 <code>🔎</code> 可随时改，只影响当前这份。</div>
    <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 8px;">
      <thead><tr style="background: rgba(0,0,0,.05);"><th style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: left;">档位</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">缩放比</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: left;">说明</th></tr></thead>
      <tbody>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>自动（跟随屏幕，默认推荐）</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">按屏幕算</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">位图宽 = 页面显示宽 × 屏幕像素比，位图与屏幕 1:1，不再被拉伸，文字最锐利</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>极速 0.7x / 流畅 0.8x / 轻快 0.9x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">0.7 / 0.8 / 0.9</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">最省内存、滚动最快，字较糊，只适合超长文档快速找内容</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>标准 1.0x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">1.0</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">最省内存、滚动最顺，字会偏软，适合页数特别多的文档</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>标准 1.1x / 舒适 1.2x / 舒适 1.3x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">1.1 / 1.2 / 1.3</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">低倍区间细分，按设备性能挑一档，日常阅读推荐 1.2x</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>高清 1.5x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">1.5</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">清晰度与内存平衡</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>超清 2.0x / 2.2x / 2.3x / 2.5x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">2.0 / 2.2 / 2.3 / 2.5</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">小字、表格、公式建议用这档；倍数越高越清楚，内存也越高</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;"><b>极清 3.0x</b></td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: center;">3.0</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">打印级，占内存最多，页数多会卡</td></tr>
      </tbody>
    </table>
    <div style="margin-bottom: 8px;"><b>👉 默认档位：</b><br>不手动选就是 <b>「自动」</b>，也就是最清晰的那档；从文件夹悬浮球「导入 PDF」进来的文件同样走自动。</div>
    <div style="margin-bottom: 8px;"><b>👉 老文件为什么现在变清楚了：</b><br>以往存在 <code>pdfQuality</code> 里的 1.0～1.3 低倍档位会让文字发虚，新版改为按配置档位精确匹配；想省内存可手动降到 0.7～0.9x。</div>
    <div style="margin-bottom: 8px;"><b>👉 顺手看一眼当前位图：</b><br>打开阅读器顶部 <code>🔎</code> 面板，底部会显示「当前页面位图 W × H px，显示宽度约 X px（屏幕像素比 n）」，位图宽 ≥ 显示宽 就不会虚。</div>
  `));

  container.appendChild(createSection('✍️ 12. 富文本编辑器与高级工具', `
    <div style="margin-bottom: 8px;"><b>👉 多格式混排：</b><br>在「文字解释」输入框中，支持加粗、斜体、下划线、无级调字号、行距、对齐方式，以及文字变色和荧光笔高亮。</div>
    <div style="margin-bottom: 8px;"><b>👉 防退防闪退机制：</b><br>点击工具栏修改格式时，系统会自动锁定你的文字选区，绝不丢失；双击输入文字时，底层画布全局锁死，彻底杜绝打字光标闪退。</div>
    <div style="margin-bottom: 8px;"><b>👉 高级双向链接：</b><br>在解释框里输入 <code>[[</code> 即可唤起全局检索，直接插入一张卡片或文件夹的跳转链接。点击链接可直达，长按链接可重置或删除。</div>
    <div style="margin-bottom: 8px;"><b>👉 数学公式与符号：</b><br>点击 <code>∑</code> 调出 KaTeX 公式面板，支持搜索、预览和收藏。插入的公式双击可重新编辑。点击 <code>☆</code> 可调出<b>插入形状/符号面板</b>，支持一键插入常用几何图形、特殊标点、箭头，还能一键上传自定义 SVG/PNG 图形，并支持收藏常用符号。</div>
    <div style="margin-bottom: 8px;"><b>👉 打乱顺序（🔀）：</b><br>按钮紧跟在「格式刷」后面，在选中一段文字后点击可打开节点符号面板（默认选中中文逗号「，」）；点「打乱」只打乱<b>当前选中的文字</b>，未选中时会提示先选中。节点符号本身留在原位，只有各段文字互换位置。面板支持中英文符号（含换行 ↵、空格 ␣）、自定义添加、恢复默认、删除确认和拖动排序，设置自动记住。</div>
    <div style="margin-bottom: 8px;"><b>👉 清空（🗑）：</b><br>点击后可选择<b>「清空选中」</b>（只删除当前选中的文字）或<b>「清空全部」</b>（清空当前输入框的全部文字和样式，会再弹出确认框，点「清空」才执行）。</div>
    <div style="margin-bottom: 8px;"><b>👉 面板排序可拖动：</b><br>符号面板的符号格、色板颜色、收藏颜色/符号、断句/按句符号、智能选择标签、打乱符号格等列表，都可以<b>长按拖动调整顺序</b>，松手自动保存，下次打开保持你的顺序。</div>
  `));

  container.appendChild(createSection('🛠️ 13. 卡片的基本信息 - 全功能工具栏详解', `
    <div style="margin-bottom: 8px; color: var(--text-2);">在「文字解释」输入框上方，集成了极其强大的富文本编辑工具。从左到右依次为：</div>
    
    <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 12px;">
      <thead><tr style="background: rgba(0,0,0,.05);"><th style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: left; width: 90px;">按钮图标</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: left;">功能说明与使用技巧</th></tr></thead>
      <tbody>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">☑️ 智能选择</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>快捷选择神器！</b>点击弹出面板，支持一键【全选全部】。下方还集成了<b>按符号选</b>（中英文标点如 。！？；，、：…— . ! ? ; , : ... - 等，可自由勾选并拖动排序）、<b>按句数选</b>（如从光标处往后选 2 句，默认拦截符含中英文标点、换行 ↵ 和空格 ␣）、<b>按字数选</b>（如往后选 15 个字）。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">␣ 插入空格</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">一键在光标处插入全角空格。支持加减号和快捷按钮（1格/2格/4格等），非常适合做申论首行缩进或排版对齐。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">📋 复制</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>点一下直接带格式复制</b>（保留字体、颜色、高亮等样式）。如果提前选中了部分文字，则只复制选中的内容；未选中则复制全框。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">📥 粘贴</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>每次点击都弹出「选择粘贴格式」面板</b>：可选<b>带格式粘贴</b>或<b>纯文本粘贴</b>，再选五档净化——<b>保留空格、换行 / 仅去多余空格 / 仅去行内空白 / 仅去换行 / 彻底净化</b>（默认最后一档）。前四档<b>只动空格或换行、保留 Tab 分隔</b>；<b>「彻底净化」会把标签、空格、换行、全角空格一起清掉，只剩一段连续文字</b>（等于纯文字单行，格式全丢）。选择会被记住并同步到编辑框原生粘贴。内部复制、外部复制都按这里所选粘贴。遇到浏览器无法读取剪贴板时，可直接按 <code>Ctrl+V</code> 原生粘贴。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">✂️ 剪切</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">将选中的文字剪切到系统剪贴板，并从输入框中移除。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🖌️ 格式刷</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>神仙功能。</b>先选中一段带有颜色/字号/加粗的文字，点击格式刷，再去划选另一段文字，瞬间让其保持完全相同的样式。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🔀 打乱顺序</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>紧跟格式刷按钮。</b>先选中要打乱的文字，点击 <b>🔀</b> 打开节点符号面板（默认选中「，」），点 <b>「打乱」</b> 即可把选中文字按所选符号切段后随机换序——<b>只换文字块，节点符号固定原位不跟着动</b>；<b>未选中文字时会提示先选中</b>。面板可添加/删除自定义符号（删除有确认）、恢复默认、拖动排序；默认符号含中英文标点与换行 <code>↵</code>、空格 <code>␣</code>，设置会被记住。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">❝ 引用块</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">把选中的文字变成带左侧竖线的引用样式。点击后弹出面板，支持批量管理（全选/删除等），<b>且严格区分“内容区”和“解释区”</b>的引用。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">⬛ 挖空/遮挡</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">将选中的文字变成带底色的遮挡块（类似刮刮乐）。<b>点击正文遮挡块可来回显隐文字</b>。支持自定义颜色、多选批量管理（分内容/解释两区），<b>背诵神器。</b></td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">∑ 公式库</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">支持 LaTeX 语法的 KaTeX 公式面板。内置各学科常用公式，支持实时预览与收藏。已使用的公式会自动归类到内容/解释两区，双击正文公式可重新编辑。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">☆ 插入形状</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>全新功能！</b>插入常用几何图形（□ △ ○ ☆ 等）、数学符号、箭头。支持在顶部自定义取色；支持上传自定义 PNG/SVG 图形；可右键或点击收藏常用形状；面板底部提供强大的管理功能。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">T 字号</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">调整选中文字的字号。支持快捷增减、输入自定义数字。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">三 行距</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">调整段落行距，让大段文字排版更舒适。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">左 对齐</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">点击后可选择左对齐、居中、右对齐、两端对齐。<b>两端对齐</b>可强制字与字之间拉开间隙铺满整行。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🎨 主题</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">改变当前输入框的背景色、边框色和透明度，甚至支持上传图片作为背景，并可将常用背景收藏。适合区分不同重要程度的笔记。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">B I U</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">基础格式：<b>加粗</b>、<i>斜体</i>、<u>下划线</u>。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">U 文字修饰</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>超强排版利器！</b>提供单实线、双实线、波浪线、点状线、加粗线等多种样式。支持自定义线条颜色并收藏。<b>内置“清除选中”功能：先划选被弄乱格式的文字，点此按钮一键拔除杂乱样式。</b></td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🎨 色板</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">文字颜色与荧光笔高亮。支持收藏常用颜色。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">↶ ↷</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>撤销与重做。</b>自动保存文字内容、解释内容、背景/边框样式与光标位置的快照历史（最多 500 步、保留 3 天）；输入停顿约 0.8 秒自动合并为一步，粘贴、回车、清空、打乱、格式操作等会立即记录。撤销后再做新操作会截断重做分支。<b>新建卡片有独立历史</b>：粘贴后点撤销只会回到本卡片粘贴前的状态，不会把上一张卡片的内容撤回来。清空选中/全部、打乱等操作都可以用 ↶ 撤销。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🗑 清除格式</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>带红色叉号图标。</b>只清除选中文字的所有格式（变成无格式黑字）。旁边红色的垃圾桶是<b>“清空”</b>按钮：点击后会弹出选择框，可选<b>「清空选中」</b>（只删除当前选中的文字，未选中时会提示先选中要清空的文字）或<b>「清空全部」</b>（清空当前输入框的全部文字和样式）；选「清空全部」后还会弹出二次确认框，点<b>「清空」</b>才会执行，点「取消」则放弃。清空后可用工具栏的 <b>↶ 撤销</b> 恢复。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🔗 链接</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">插入双向链接（长按正文链接可重置/删除/跳转）。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">右侧状态区</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">实时显示光标所在处的<b>字号、行距、对齐方式</b>，并显示你剪贴板当前的状态和字数。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">收起</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">点击可把整排工具栏折叠起来，节省屏幕空间。</td></tr>
      </tbody>
    </table>
    <div style="margin-top: 8px; color: var(--danger); font-size: 12px; font-weight: bold;">💡 小提示：所有的格式操作，系统都会自动记住当前正在操作的是「内容区」还是「解释区」，绝对不会串台。</div>
    <div style="margin-top: 8px;"><b>👉 面板列表可拖动排序：</b><br>符号面板的符号格、文字/高亮色板、收藏颜色、收藏符号、断句/按句符号管理弹窗、智能选择标签、打乱符号面板等列表，都可以<b>长按拖动调整顺序</b>，松手后自动保存，下次打开保持你的顺序。</div>
    <div style="margin-top: 8px;"><b>👉 手机上键盘挡住按钮怎么办？</b><br>底部「图/PDF、删除该卡片、退出、保存」这一排是<b>固定在屏幕底部</b>的，软键盘弹起来也留在键盘上方，不会跟着正文滚走；而工具栏弹出的各种面板（字号、行距、颜色、符号、公式、智能选择…）会自动避开这一排——下方放不下就往上翻、还放不下就压缩高度在面板内部滚动，<b>绝不会再压住保存按钮</b>。</div>
  `));

  container.appendChild(createSection('🔄 14. 如何安全更新至最新版本（保证数据不丢失）', `
    <div style="margin-bottom: 10px;"><b>核心结论：</b><br>你的文件夹树和卡片正文存在浏览器的 <b>IndexedDB</b>（<code>kaogong_db</code> 的 <code>cards</code> 分区，旧版本存放在 <code>localStorage</code>，启动时会自动迁移）；而 <code>resourceOverview.js</code>、<code>help.js</code> 只是逻辑代码。<b>换代码 = 只换“怎么读数据”，不动“数据本身”</b>，所以正常更新不会丢数据。</div>
    <div style="margin-bottom: 8px; color: var(--danger);"><b>⚠️ 真正会丢数据的是这几件事，更新时务必绕开：</b></div>
    <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 10px;">
      <thead><tr style="background: rgba(239,71,111,.08);"><th style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: left;">危险操作</th><th style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px; text-align: left;">为什么危险</th></tr></thead>
      <tbody>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">DevTools / 浏览器设置里点“清除站点数据 / Clear site data / 清除 Cookie / 清除 IndexedDB”</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">连带清空 localStorage，数据全没</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">把桌面应用“卸载”再重装</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">部分浏览器会顺带清站点数据</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">换打开方式（原 file:// 双击，改用 http://127.0.0.1，或反之）</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">origin 变了＝读另一个 localStorage 桶，看似丢了其实存了两份</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">用无痕 / 隐私窗口打开</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">关掉窗口即清空</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">换浏览器 / 换电脑</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 5px 6px;">localStorage 不跨设备同步</td></tr>
      </tbody>
    </table>
    <div style="margin-bottom: 8px;"><b>👉 安全的操作是：</b>注销 Service Worker、删除 CacheStorage 缓存条目、硬刷新——这三个都<b>不碰 localStorage</b>。</div>
    <div style="margin-bottom: 8px; margin-top: 12px; border-top: 1px dashed rgba(0,0,0,.12); padding-top: 12px;"><b>📌 标准更新流程（5 步，照做即可）</b></div>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">🔧 第 1 步　更新前先备份（每次都要做，约 10 秒）</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">打开应用 → 按 <code>F12</code> → Console → 运行备份脚本里的 <code>kgBackupToFile()</code>，会下载一个带时间戳的 <code>.json</code>。<b>把它存到项目目录外面</b>（桌面/文档），防止下次覆盖代码时被一起删。顺手跑 <code>kgStatus()</code>，把“kg_ 键数量 / 数组元素合计”记下来，更新后对账。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">🔧 第 2 步　覆盖代码文件</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">按你平时的加载方式覆盖 <code>views/resourceOverview.js</code>、<code>views/help.js</code> 等更新后的文件。这一步不用关浏览器，也不用关窗口。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">🔧 第 3 步　让 Service Worker 缓存失效（PWA 卡旧代码就在这）</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">三选一：<br>① <b>最正规</b>：改 <code>sw.js</code> 里的缓存版本号 <code>VERSION</code>（当前从 <code>v1</code> 开始，每次发版 +1，如 <code>v1</code>→<code>v2</code>），新 SW 接管后会自动删掉旧缓存。<br>② <b>最快捷</b>：F12 → Console 跑 <code>kgRefreshNoDataLoss()</code>（只注销 SW + 清空 CacheStorage，明确不动数据）。<br>③ <b>调试用</b>：F12 → Network 勾选 <b>Update on reload</b> 和 <b>Disable cache</b>，再 <code>Ctrl+Shift+R</code>。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">🔧 第 4 步　重开桌面应用</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">把桌面图标打开的<b>所有窗口全部关掉</b>（SW 只有在没有旧文档引用时才会接管），再重新双击图标打开。若界面自带“发现新版本，点击更新”提示条，点它一次更干净。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">🔧 第 5 步　校验数据是否还在</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">新窗口 F12 → Console 跑 <code>kgVerify()</code>，打印 <code>kg_tasks</code> 条数、根节点数量、所有 <code>kg_</code> 键。数字和第 1 步记的一致 → 更新成功；若显示“缺失关键键”红字 → 立刻跑 <code>kgRestorePick()</code> 选第 1 步那个 json 恢复，再刷新。</div>
    </details>
    <div style="margin-bottom: 8px; margin-top: 12px; border-top: 1px dashed rgba(0,0,0,.12); padding-top: 12px;"><b>📌 我属于哪种加载方式？（决定第 3 步要不要做）</b><br>
      - 地址栏是 <code>http://localhost:xxxx</code> 或 <code>https://…</code> → 有 PWA + SW，<b>必须做第 3 步</b>，否则覆盖一万次文件，页面读的还是旧缓存。<br>
      - 地址栏是 <code>file:index.html</code> → 没有 SW 缓存层，“添加到桌面”只是快捷方式，覆盖文件后 <code>Ctrl+F5</code> 即可；跑 <code>kgRefreshNoDataLoss()</code> 会提示“未发现 SW/缓存”，属正常。<br>
      - 进一步确认：F12 → Application 左侧有没有 <b>Service Workers</b> 与 <b>Manifest</b> 两个区块，有就是真 PWA。</div>
    <div style="margin-bottom: 8px;"><b>👉 配套辅助脚本：</b><br>此前交付的 <code>PWA更新数据备份辅助脚本.js</code> 提供 <code>kgStatus()</code> 看概况、<code>kgBackupToFile()</code> 备份、<code>kgBackupToClipboard()</code> 复制、<code>kgRestorePick()</code> 恢复、<code>kgRefreshNoDataLoss()</code> 只清缓存、<code>kgVerify()</code> 自检。脚本全程<b>只读</b> localStorage，不会删除或覆盖任何数据。</div>
  `));

  container.appendChild(createSection('🎯 15. 智能选择面板详解（极大提升复制效率）', `
    <div style="margin-bottom: 8px; color: var(--text-2);">点击工具栏最左侧的 <b>☑️ 智能选择</b> 按钮，可以调出这个极其强大的面板：</div>
    
    <div style="margin-bottom: 8px;"><b>👉 1. 按符号选择：</b><br>适用于需要精准截取到特定标点的情况。面板上会展示一排圆圈标签，默认包含<b>常见中文符号和英文符号</b>（如 <code>。！？；，、：…—</code> 与 <code>. ! ? ; , : ... -</code> 等）。你可以自由点选需要的高亮符号，然后点击【选中到下一个符号】，系统就会从光标处一直往后选，直到碰到你选中的任何一个符号停止。旁边的 <b>⚙️ 齿轮</b> 可以自由增删符号、恢复默认，删除符号会弹出确认；标签和管理弹窗里的符号都支持<b>长按拖动排序</b>。</div>
    
    <div style="margin-bottom: 8px;"><b>👉 2. 按句选择：</b><br>不受上方圆圈勾选的影响，它使用一套独立、精简的“大句号拦截符”。默认包含<b>中英文句末/分句符号、换行 <code>↵</code> 和空格 <code>␣</code></b>（空格默认显示为 <code>␣</code>；符号格里的 <code>↵</code> 代表回车、<code>␣</code> 代表空格）。比如输入选 2 句，它就会从光标开始，遇到第 2 个拦截符才停下。点齿轮可单独管理“按句”的拦截符，符号格同样可拖动排序、增删并恢复默认。</div>
    
    <div style="margin-bottom: 8px;"><b>👉 3. 按字数选择：</b><br>从光标位置开始，精准向后截取指定的字符数量，不多不少。</div>
    
    <div style="margin-bottom: 8px;"><b>👉 4. 记忆功能：</b><br>无论是你设置的字数、句数，还是自定义的标点符号，系统都会自动保存。下次打开面板依然是你上次的配置。</div>
    <div style="margin-bottom: 8px;"><b>👉 5. 带样式的文字照样精准选：</b><br>即使光标前后或文字中带有<b>背景高亮、加粗、颜色</b>等排版样式，按符号 / 按句数 / 按字数选择依然准确，不会因样式而选不中或选偏。</div>
    <div style="margin-bottom: 8px;"><b>👉 6. 顺序可自定义：</b><br>智能选择面板里的符号标签、以及点齿轮打开的断句/按句符号管理弹窗，都可以<b>长按拖动调整顺序</b>并自动保存，按你觉得顺手的顺序排列。</div>
  `));


  container.appendChild(createSection('🗑️ 16. 回收站：删除、恢复与彻底清理', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 点侧边栏「🗑 回收站」进入。<br>② 找内容：可用顶部搜索框按名称过滤，或点「⇅ 排序」按删除时间 / 名称 / 大小排列。<br>③ 恢复单个：点该条右侧的「恢复」（前方显示「余 N 天」），内容回到原位。<br>④ 恢复文件夹里的部分卡片：点该文件夹的「▸ 内容(N)」展开 → 勾选要恢复的子项（点行或勾选框）→ 点「批量恢复」；只恢复一张就直接点它右侧的「恢复」。<br>⑤ 批量处理：点「☑ 批量」→「全选 / 非全选」→「批量恢复」或「批量删除」→ 结束点「完成」。<br>⑥ 彻底删除：点该条右侧的「⋮」展开 → 可看到精确到时分秒的删除时间 → 点「彻底删除」→ 弹窗里点「删除」确认（不可撤销）。<br>⑦ 全部清空：点底部「清空回收站」→ 确认框点「清空」。</div>
    </div>

    <div style="margin-bottom: 10px; color: var(--text-2);">从侧边栏点击「🗑 回收站」进入。所有被删除的文件夹、卡片都会先进这里，<b>默认保留 30 天</b>，过期后由系统自动清理。刚删错的东西第一时间来这里找回来。</div>

    <div style="margin-bottom: 8px;"><b>👉 逐项恢复 / 彻底删除：</b><br>每条记录都有「恢复」按钮，其前方显示剩余的保留天数（<b>余 N 天</b>）。点该条右侧的 <b>⋮</b> 可展开更多操作：里面会显示<b>精确到时分秒的删除时间</b>（格式 <code>YYYY-MM-DD HH:mm:ss</code>），并在其后提供「彻底删除」按钮。<b>恢复</b>会把内容放回原来的位置；<b>彻底删除</b>不可撤销，会弹二次确认框，确认后从本机永久移除。</div>

    <div style="margin-bottom: 8px;"><b>👉 删除文件夹时，里面的内容怎么办？</b><br>删除文件夹会连带把它内部的子文件夹、卡片一起收进回收站，但<b>不会在列表里铺满一整屏</b>，而是收在该文件夹那一条里。点条目右侧的「▸ 内容(N)」即可展开，看到里面被删的每一张卡片和子文件夹。</div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(142,202,230,.08); border-radius: 8px;">
      <b>📂 展开文件夹内容后，支持整套批量操作：</b><br>
      - 顶部一排工具条：<b>全选 / 非全选 / 批量恢复 / 批量删除</b>，右侧实时显示「已选 N/M」。<br>
      - 每个子项左侧有勾选框，<b>点整行也能勾选</b>；但点「恢复 / 彻底删除」按钮不会误触发勾选。<br>
      - 每个文件夹各自记住自己的勾选状态，互不干扰；选中行会高亮。<br>
      - 单独恢复某张卡片时，如果它的父文件夹还在回收站，会自动落到「未分类恢复的任务」，不会出现找不到主人的孤儿卡片。
    </div>

    <div style="margin-bottom: 8px;"><b>👉 顶栏三大工具：</b><br>
      <b>☑ 批量</b>：进入多选模式，可全选 / 非全选 / 批量恢复 / 批量删除，完成后点「完成」退出。<br>
      <b>⇅ 排序</b>：支持 6 种顺序——删除时间（最新 / 最旧优先）、名称（拼音 A-Z / Z-A）、大小（字数最多 / 最少优先）。<br>
      <b>搜索框</b>：在回收站内按名称快速过滤。
    </div>

    <div style="margin-bottom: 8px; color: var(--danger);"><b>👉 清空回收站：</b><br>列表底部的「清空回收站」会永久删除全部内容，务必先确认没有需要找回的东西。清空后，展开状态和勾选记录也会一并重置。</div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(123,201,111,.10); border-radius: 8px;">
      <b>📕 回收站里的 PDF 是单独一类：</b><br>
      - 被删除的 PDF 会单独成组，标题显示「PDF（n）」，图标是 📕，和文件夹、卡片互不混淆。<br>
      - 点「恢复」回到原文件夹；<b>如果原文件夹已经被彻底删除</b>，会自动落到「未分类恢复的任务」，不会找不到主人。<br>
      - 删除文件夹时里面跟着一起删掉的 PDF，在该文件夹条目的「▸ 内容(N)」里也会以 📕 列出，可单独恢复或单独彻底删除。<br>
      - PDF 的<b>文件本体只在这三种情况下才真正清掉</b>：回收站里点「彻底删除」、点「清空回收站」、或满 30 天被系统自动清理。在此之前随时可还原。
    </div>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 为什么我新删的文件夹，展开后子项不全？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">旧数据只会显示<b>当时已经一起被删掉</b>的子项。把文件夹重新删一次，它内部的全部内容才会完整收入回收站。</div>
    </details>
  `));

  container.appendChild(createSection('📑 17. 自定义大纲：卡片排版与层级管理', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 进入任意一个文件夹页面（大纲是文件夹页的功能）。<br>② 点顶部「查看/插入大纲」按钮，打开「📑 大纲管理」面板。<br>③ 点「+ 上级」新建顶层大纲；想放在某个大纲下面，先选中它再点「+ 子级」；平级则点「+ 同级」。<br>④ 输入大纲名称并确定。<br>⑤ 在弹出的选择器里先展开文件夹、点起始卡片作为「起点」。<br>⑥ 再点结尾卡片作为「终点」。<br>⑦ 到「📋 确认大纲包含范围」里勾选中间要包含的卡片（起终点已强制选中）→ 确认完成。<br>⑧ 以后想调整顺序：在文件夹页长按卡片拖动到新位置，松手即保存，大纲起止范围会自动跟着变。</div>
    </div>

    <div style="margin-bottom: 10px; color: var(--text-2);">大纲是文件夹页里的「卡片分组 + 排序」工具：把一段连续卡片圈成一个大纲，还能在大纲里再套子大纲，形成层级。入口在文件夹页的「查看/插入大纲」按钮。</div>

    <div style="margin-bottom: 8px;"><b>👉 新建一个大纲（三步）：</b><br>
      1. 在「📑 大纲管理」面板点 <b>+ 上级 / + 同级 / + 子级</b>，输入名称。<br>
      2. 按提示<b>先选起点、再选终点</b>。选择器是一棵可展开的文件夹树，能看到所有文件夹和卡片，展开状态会记住。<br>
      3. 在「📋 确认大纲包含范围」里勾选要包含的卡片，起点和终点强制选中，中间卡片按需挑选，确认即可。
    </div>

    <div style="margin-bottom: 8px;"><b>👉 起止点之外，还能精确圈定卡片：</b><br>大纲会记住起点到终点之间的所有卡片 ID。之后即使把终点卡片删掉，大纲里的其他卡片也不会跟着消失——系统会按记下来的 ID 精准抓取，而不是重新切范围。</div>

    <div style="margin-bottom: 8px;"><b>👉 子大纲（大纲套大纲）：</b><br>先选中一个大纲节点，再点 <b>+ 子级</b>。创建子大纲时，可选范围会自动限定在父大纲圈住的那一段里，不会跨到别的大纲抢卡片。子大纲在侧边栏和文件夹页里都会以缩进层级显示。<b>如果子大纲里的卡片被删光了</b>，这个子大纲会自动取消，剩下的卡片归给父大纲，不留空壳。</div>

    <div style="margin-bottom: 8px;"><b>👉 拖拽排版，边界自动跟随：</b><br>在文件夹页「📁 大纲内的卡片（长按拖拽调整顺序）」区域，长按卡片拖动即可换序。松手保存后，系统会<b>重新计算每个大纲的起止边界</b>——例如原本圈住 1~3，你把第 2 张拖到第 4 张后面，大纲范围会自动跟着顺延，不会错位。</div>

    <div style="margin-bottom: 8px;"><b>👉 ⚙️ 管理面板（批量移动 / 复制）：</b><br>勾选「未归属大纲的游离卡片」，选择目标大纲后，可一次性<b>移入或复制</b>多张卡片；目标也可以选「🌐 设为顶级大纲」，把卡片从大纲里释放出来。适合整理大批量卡片。</div>

    <div style="margin-bottom: 8px;"><b>👉 显隐与删除：</b><br>面板上的眼睛按钮可一键<b>显示 / 隐藏全部大纲</b>（只影响展示，不删数据）。删除大纲时只删大纲结构，<b>里面的卡片会保留下来变成游离卡片</b>，不会连卡片一起删掉。</div>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 主界面看得到大纲，侧边栏却是空的？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">已修复：早期在非文件夹页面创建的大纲没有绑定文件夹 ID，主界面照常显示，但侧边栏按文件夹严格过滤把它挡掉了。现在只要大纲本身没绑定文件夹、或它的卡片属于当前文件夹，侧边栏都会显示。<b>如果仍不显示，尝试刷新页面</b>让侧边栏重新读取。</div>
    </details>
  `));

  container.appendChild(createSection('📄 18. 文档批量导入与 Word / Excel 联动', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 点侧边栏「📄 文档导入」进入。<br>② 选模式：粘贴文字选「⁂ 一键批量解析文本」；直接读文件选「📊 Excel/Word 直导入（保留颜色字号）」；按标题生成层级选「📑 智能解析大纲」。<br>③ 若粘贴：在 Excel / Word 里复制好两列 → 回页面点「📥 粘贴」→ 要颜色字号选「带格式粘贴」，只要文字选「纯文本粘贴」；下方五档净化决定空格/换行怎么处理（<b>「彻底净化」= 纯文字单行，格式与换行全丢</b>）；也可直接 Ctrl+V 贴进富文本框。<br>④ 选目标文件夹：在弹窗文件夹树里点目标行的「选它 →」；要新建就点「➕ 新建文件夹」→ 填名称、选父级 →「创建并选中」；不想归类就选「🌍 散落卡片」。<br>⑤ 点「🍉 立即解析并导入」，按行拆好的卡片就进文件夹了。</div>
    </div>

    <div style="margin-bottom: 10px; color: var(--text-2);">从侧边栏「📄 文档导入」进入，一次可以生成几十上百张卡片。导入前会先让你<b>选择导入到哪个文件夹</b>。</div>

    <div style="margin-bottom: 8px;"><b>👉 四种导入模式，按需选：</b><br>
      <b>⁂ 一键批量解析文本</b>：从 Excel / Word 复制两列文字直接粘贴，按行拆成卡片，最常用（粘贴前弹窗里可选五档净化，默认<b>保留原样</b>）。<br>
      <b>📑 智能解析大纲</b>：导入文件，按标题层级自动生成大纲结构。<br>
      <b>📊 Excel/Word 直导入（保留颜色字号）</b>：直接选 .xlsx / .docx 文件读取，不依赖剪贴板。<br>
      <b>📄 全部作为纯知识点</b>：导入到当前文件夹，每行当一张独立卡片。
    </div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(46,196,182,.08); border-left:3px solid var(--primary); border-radius: 8px;">
      <b>👀 导入文件前的「预览 + 确认」：</b>选「📑 智能解析大纲」「📊 Excel/Word 直导入」「📄 全部作为纯知识点」这三种模式时，选好文件后<b>不会立刻导入</b>，会先弹出预览窗，显示文件名、大小、导入模式和目标文件夹；.txt / .md 还会列出前 8 行内容，Word/Excel 会提示保留哪些格式。<br>
      确认没问题点「✅ 确认导入」才真正解析写库；点「取消」则不产生任何卡片。这样能避免选错文件或导错文件夹。<br>
      「⁂ 一键批量解析文本」是粘贴模式，走它自己的「选择粘贴格式」步骤，不受此影响。
    </div>

    <div style="margin-bottom: 8px;"><b>👉 选择导入到的文件夹：</b><br>弹窗里是完整的文件夹树，逐级缩进显示，每行点「选它 →」即可定为导入目标。顶部有「🌍 散落卡片（不选文件夹）」。底部「➕ 新建文件夹」可以输入名称、指定父级（根目录或某个现有文件夹），<b>创建并选中一步完成</b>，不用退出重来。</div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(142,202,230,.08); border-radius: 8px;">
      <b>🎨 关于 Word / Excel 的格式：</b><br>
      粘贴框是<b>富文本框</b>，贴进去是什么样，生成的卡片就是什么样，所见即所得。<b>点「📥 粘贴」每次都会弹出「选择粘贴格式」面板</b>：可选带格式/纯文本，以及五档净化（保留空格、换行 / 仅去多余空格 / 仅去行内空白 / 仅去换行 / <b>彻底净化</b>，默认最后一档）。前四档只动空格或换行、<b>保留 Tab 分隔</b>；<b>「彻底净化」会连标签、空格、换行、全角空格一起清掉</b>。选择会被记住。带格式会保留字体、颜色、字号、加粗、下划线、表格边框等可见样式，并把样式压平到每个文字上，卡片脱离原文件也能显示；纯文本只保留文字。<br>
      <b>直导入 xlsx</b> 能读出颜色、字号、加粗、斜体、下划线；<b>docx 走语义转换</b>，只保留加粗 / 斜体 / 标题 / 列表这类结构格式，<b>纯颜色和字号会丢</b>——要颜色字号请走「带格式粘贴」或 xlsx 直导入。
    </div>

    <div style="margin-bottom: 8px;"><b>👉 两列内容怎么拆成「词语 + 解释」：</b><br>支持 Excel 复制的两列、Tab 制表符、竖线 <code>|</code>、<code>---</code> 分隔、连续多个空格等常见分隔方式，按行自动拆分，且<b>不会把 HTML 标签切断</b>。批量解析里<b>换行就是卡片分隔</b>：深度净化的「彻底净化行内」只清行内（仍按行分卡），「仅去换行」才会把多行并成一张卡。</div>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 从 Excel 复制进来颜色 / 字号还是没显示？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">按 <code>F12</code> 打开控制台，输入 <code>copy(window.__kgRawPasteHtml)</code>，把抓到的原始 HTML 发给开发者，就能精确定位样式写法并补上。老版本 .xlsx（非 .xlsx 新格式）可能读不出来，建议另存为 .xlsx 后重试。</div>
    </details>
  `));

  container.appendChild(createSection('🎯 19. 待复习管理（普通卡片复习）', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 点顶栏「🎯 去复习」、首页「待复习管理」，或首页顶部黄条「📌 今日待复习 N 个知识点」进入。<br>② 先看卡片正面（问题），想好答案后点「翻开答案」。<br>③ 用「⬆️ / ⬇️」切上一张 / 下一张；也可在序号框直接输入数字跳到指定卡片。<br>④ 复习完自评「记得 / 忘了」：记得会拉长下次间隔，忘了安排明天再来。<br>⑤ 批量改期：点「⚙️ 管理待复习」→ 勾选卡片 → 点「设为今天复习 / 设为明天复习」，或「从待复习排除」（之后可在顶部「恢复」）。</div>
    </div>

    <div style="margin-bottom: 10px; color: var(--text-2);">和错题本的「沉浸式重练」不同，这里是<b>所有知识点卡片</b>的复习队列。入口：顶栏「🎯 去复习」、首页「待复习管理」，或首页顶部黄条「📌 今日待复习 N 个知识点」。</div>

    <div style="margin-bottom: 8px;"><b>👉 全屏复习：</b><br>打开后是全屏卡片，先只显示问题，点「翻开答案」看解释，用「⬆️ / ⬇️」切换上一张 / 下一张，也可以在序号框里直接输入数字跳转到指定卡片。</div>

    <div style="margin-bottom: 8px;"><b>👉 ⚙️ 管理待复习（批量排期）：</b><br>勾选知识点后可批量设置下次复习日期：「设为今天复习」「设为明天复习」；也可以把卡片<b>从待复习中排除</b>（顶部会显示「⛔ 已从待复习排除」，旁边可「恢复」），或对已推迟的卡片「取消推迟」。</div>

    <div style="margin-bottom: 8px;"><b>👉 自评影响间隔：</b><br>复习完自评「记得 / 忘了」，记得会拉长下次复习的间隔，忘了则重置为明天再来。配合卡片编辑页的错因标记，形成完整的复习闭环。</div>
  `));

  container.appendChild(createSection('📬 20. 速记收件箱与资料模板', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 速记：点顶栏「🌩️ 速记 / 📬 速记收件箱」。<br>② 在顶部输入框写一句话 → 按回车即存入，不打断当前操作；进去后可用「全选 / 全不选」批量整理。<br>③ 模板：点顶栏「📑 资料模板」→「➕ 新建模板」。<br>④ 填名称、分类、卡片正文、文字解释 → 点「保存模板」。<br>⑤ 正文用标记自动成结构：<code>## 文件夹：</code> 建子文件夹、<code>### 知识点：</code> 建卡片、<code>解释：</code> 写解析、空行分隔。<br>⑥ 列表里可搜索、<b>全选 / 全不选 / 批量删除</b>，单条可「✏️ 编辑」或删除。</div>
    </div>

    <div style="margin-bottom: 8px;"><b>👉 📬 速记收件箱：</b><br>入口在顶栏「🌩️ 速记 / 📬 速记收件箱」，顶部输入框随时记一句话，回车即存，不会打断当前操作。适合先把零散想法扔进来，之后再统一整理成卡片。进入后可「全选 / 全不选」，批量处理。</div>

    <div style="margin-bottom: 8px;"><b>👉 📑 资料模板：</b><br>入口在顶栏「📑 资料模板」。点「➕ 新建模板」填写名称、分类、卡片正文和文字解释；列表支持搜索、<b>全选 / 全不选 / 批量删除</b>，每条可「✏️ 编辑」或单独删除。</div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(142,202,230,.08); border-radius: 8px;">
      <b>模板内容用简单标记自动生成结构：</b><br>
      <code>## 文件夹：</code> 开头的是文件夹名，每个自动创建一个子文件夹（旧写法「## 章节：」仍然兼容）。<br>
      <code>### 知识点：</code> 开头的是知识点内容，每行生成一个知识点。<br>
      <code>解释：</code> 开头的是知识点的解释，可以省略。<br>
      <b>空行</b>用于分隔不同知识点。
    </div>
  `));

  container.appendChild(createSection('🧩 21. 图片 / PDF 合并页', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 从标注页或卡片附件进入「合并」页面。<br>② 点图片 / PDF 缩略图切换选中状态（再点一次取消），也可点「☑ 全选」。<br>③ 需要外部文件：点「从本地选择图片加入合并」或「从本地选择 PDF 加入合并」，导入后可挑模式。<br>④ 设置合并后的「宽度」、图片「间距」，并在「样式」里调胶带风格。<br>⑤ 点「生成并保存」，完成后选择后续操作。<br>⑥ 若某张缩略图显示「已丢失」，先恢复原文件再合并。</div>
    </div>

    <div style="margin-bottom: 10px; color: var(--text-2);">合并页用于把多张图片或 PDF 页面拼成一张长图 / 长页，方便打印和背诵。从标注或卡片附件进入「合并」页面。</div>
    <div style="margin-bottom: 8px;"><b>👉 选择参与合并的文件：</b><br>点击图片 / PDF 缩略图即可切换选中状态，右上角可「从选择区移除」。支持「☑ 全选 / 全部取消」，也能「从本地选择图片加入合并」或「从本地选择 PDF 加入合并」，导入的文件可选择模式。</div>
    <div style="margin-bottom: 8px;"><b>👉 排版参数：</b><br>可设置合并后的<b>宽度</b>、图片之间的<b>间距</b>，以及在「样式」里调整胶带风格。点「重置为知识点原有文件」可清空外部导入，恢复原状。</div>
    <div style="margin-bottom: 8px;"><b>👉 生成：</b><br>调整满意后点「生成并保存」，完成后可选择后续操作。若某张图片的文件已丢失，缩略图会显示「已丢失」，需要先恢复原文件再合并。</div>
  `));

  container.appendChild(createSection('📕 22. 文件夹里的 PDF：批量标注与删除还原', `
    <div style="margin-bottom:12px;padding:10px 14px;background:rgba(46,196,182,.08);border-left:3px solid var(--primary);border-radius:6px;">
      <b style="color:var(--primary-dark);">🛠️ 批量标注：具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 打开放着 PDF 的那个文件夹页。<br>② 点顶部「☑ 批量」进入批量模式，PDF 行左侧会出现复选框。<br>③ <b>至少勾选两份</b> PDF（点整行即勾选，选中行会变蓝）。<br>④ 点顶部「🎨 批量标注 (n)」——括号里的 n 就是<b>已勾选的份数</b>。<br>⑤ 系统立即打开第一份，并且<b>从它上次停留的页码</b>开始，不是死板跳第 1 页。<br>⑥ 标完点左上角返回「‹」，顶部提示「批量标注：还剩 n 份」，自动跳到下一份。<br>⑦ 队列走完，自动回到你原来那个文件夹。</div>
    </div>

    <div style="margin-bottom: 8px;"><b>👉 按钮上的数字是什么意思：</b><br>「🎨 批量标注 (n)」里的 n 完全等于<b>你勾了几份 PDF</b>。只勾一份，它自然只打开一份，这是正常的，不是功能坏了。</div>

    <div style="margin-bottom: 8px;"><b>👉 队列寿命：</b><br>待标注的队列只存在<b>当前标签页</b>里。刷新页面、关掉标签页、开新窗口，队列就没了；已经标完的笔迹是保存好的，不会丢。</div>

    <div style="margin-bottom: 8px;"><b>👉 想中途退出批量：</b><br>连点几次返回把队列走完，或直接刷新页面（已标的都不会丢）。</div>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 我点了批量标注，怎么只有一个文件？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">看按钮上的数字：如果显示「批量标注 (1)」，说明你只勾选了 1 份 PDF。回到文件夹页，把要一起标的 PDF 都勾上（勾完数字会变成 2、3…），再点一次即可。</div>
    </details>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 标完第一份后没有自动跳下一份？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">要<b>点标注页左上角的返回「‹」</b>才会进入下一份——直接关窗口或刷新页面会丢队列。跳转时会提示「批量标注：还剩 n 份」，看到这句就说明队列还在正常工作。</div>
    </details>

    <div style="margin-bottom:12px;margin-top:14px;padding:10px 14px;background:rgba(239,71,111,.08);border-left:3px solid var(--danger);border-radius:6px;">
      <b style="color:var(--danger);">🛠️ 删除 PDF：具体操作步骤（跟着做）</b>
      <div style="margin-top:6px;line-height:1.95;">① 在文件夹页找到 PDF 行，点右侧「⋮」展开操作。<br>② 点最后的「🗑」→ 弹窗提示「删除 PDF」→ 点「删除」确认。<br>③ 该 PDF 从文件夹消失，同时进入侧边栏「🗑 回收站」，单独成组「PDF（n）」。<br>④ 想还原：回收站里点它右侧「恢复」，就回到原文件夹。<br>⑤ 想彻底清掉：回收站点「彻底删除」→ 再确认一次「删除」。<br>⑥ <b>批量删除（卡片和 PDF 已合并成一个按钮）</b>：点顶部「☑ 批量」→ 勾选若干张卡片和/或若干份 PDF → 点右侧「🗑 删除 (n)」。n 是<b>卡片数 + PDF 数</b>的总和，一次把它们全部送进回收站，不用分开删两次。</div>
    </div>

    <div style="margin-bottom: 8px;"><b>👉 删除 vs 彻底删除的区别（重点）：</b><br>点「🗑 删除」只是<b>移到回收站</b>，文件本体还留在本机，<b>30 天内随时能还原</b>。真正从本机删除，要再进回收站点「彻底删除」（或「清空回收站」，或满 30 天被自动清理）。</div>

    <div style="margin-bottom: 8px; padding: 10px 12px; background: rgba(142,202,230,.08); border-radius: 8px;">
      <b>🧹 彻底删除一份 PDF 时会连带清掉：</b><br>
      - 文件本体（IndexedDB 里的 PDF 原始数据）<br>
      - 这份 PDF 每一页的笔迹图，以及页上贴的文字、胶带、纸张<br>
      - 它的书签、自定义大纲与大纲书签、阅读进度、页内链接、缩放与搜索历史、连读缓存<br>
      - 卡片里指向这份 PDF 的关联与占位记录，避免留下「已丢失」的空条目
    </div>

    <div style="margin-bottom: 8px;"><b>👉 同一份 PDF 挂在多个文件夹怎么办：</b><br>用「📄 复制到」把一份 PDF 复制到多个文件夹时，这些只是同一文件的多个入口。<b>只有最后一个入口也被彻底删除，才会动文件本体</b>；只要还有一处挂载（或还在回收站里），文件就不会被删掉。</div>

    <div style="margin-bottom: 8px;"><b>👉 两个入口打开阅读器，功能一致：</b><br>不管是从卡片「+ 加 PDF」还是文件夹「导入 PDF」进去，工具栏（重命名 / 书签 / 划词提取 / 插入页 / 多选 / 缩略图 / 大纲 / 搜索）都一样可用。<br>唯一差别是「要落到某张卡片」的动作（PDF 标注、截图存卡、划词提取存知识点、再导入 PDF）：卡片入口直接挂到那张卡；<b>文件夹入口会在当前文件夹里自动建一张「📕 文件名」承接卡</b>，同一份 PDF 只建一次，后续操作都挂在它下面。再导入的 PDF 会直接挂进当前文件夹，不用回文件夹页操作。</div>

    <div style="margin-bottom: 8px;"><b>👉 删除整个文件夹会怎样：</b><br>文件夹连同里面的子文件夹、卡片、PDF 一起进回收站。恢复到文件夹时，<b>里面的 PDF 会一起回来</b>；彻底删除文件夹时，里面的 PDF 本体也会一起清掉。</div>

    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 我只想让它不在这个文件夹，不想进回收站？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">那应该用「🚚 移动」把它挪到别的文件夹，或用「📄 复制到」多放一份再删掉这处。删除＝进回收站，这是设计如此，避免手滑丢文件。</div>
    </details>
  `));

  container.appendChild(el('div', { style: { textAlign: 'center', color: 'var(--text-2)', fontSize: '12px', marginTop: '20px', marginBottom: '40px' }, text: '资料复习' }));
}