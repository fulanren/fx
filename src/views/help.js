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
  // 帮助正文里的 emoji / 符号图标必须和紧随其后的词组绑成整体，不能在图标与文字之间断行。
  // 只用 U+2060 对 emoji 并不可靠（部分浏览器仍会在 emoji 后断行，如「❗我的错题」），
  // 因此把「图标 + 空格 + 紧随词组」整体包进 white-space:nowrap 的 span；U+2060 作为双保险保留。
  function glueHelpIcons(root) {
    const ICON = /[\p{Extended_Pictographic}\u2190-\u21FF\u2300-\u27BF\u25A0-\u25FF\u2B00-\u2BFF](?:\uFE0F|\u200D[\p{Extended_Pictographic}\u2190-\u21FF\u2300-\u27BF\u25A0-\u25FF\u2B00-\u2BFF]|\u{1F3FB}-\u{1F3FF})*/gu;
    // 词组字符：中日韩汉字 / 字母 / 数字 / 百分号；遇到空格或标点即止。
    const WORD = /[\p{Script=Han}a-zA-Z0-9％%]/u;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    nodes.forEach(node => {
      if (node.parentElement && node.parentElement.closest('style, code, script')) return;
      const text = node.nodeValue;
      if (!text) return;
      ICON.lastIndex = 0;
      if (!ICON.test(text)) return;
      ICON.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let pos = 0, m;
      while ((m = ICON.exec(text))) {
        const iconStart = m.index, iconEnd = iconStart + m[0].length;
        // 图标后的空格收掉，连同紧随词组一起绑定
        let p = iconEnd;
        while (p < text.length && /[ \t]/.test(text[p])) p++;
        let q = p;
        while (q < text.length && WORD.test(text[q])) q++;
        if (q === p) {
          // 后面没有可绑的词组（图标结尾/连续图标）：保留图标原文即可
          frag.appendChild(document.createTextNode(text.slice(pos, iconEnd)));
          pos = iconEnd;
          continue;
        }
        if (iconStart > pos) frag.appendChild(document.createTextNode(text.slice(pos, iconStart)));
        const span = document.createElement('span');
        span.style.whiteSpace = 'nowrap';
        span.textContent = m[0] + '\u2060' + text.slice(p, q);
        frag.appendChild(span);
        pos = q;
      }
      if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
      if (frag.childNodes.length) node.parentNode.replaceChild(frag, node);
    });
  }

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
      glueHelpIcons(contentDiv);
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
    <div style="margin-bottom: 10px; color: var(--text-2);">下面是资源总览页「文件夹下拉 / 筛选 / 列表标签」最常见的 12 个问题，逐条点击展开查看。</div>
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
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 从「图片来源」面板导入的图片 / PDF，为什么现在能在总览里看到了？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">总览现在会<b>补扫本机图片库与 PDF 库</b>：凡是从「选择图片来源」面板导入的图片、从 PDF 选页导入的页面，以及在富文本编辑窗口里插图、新建卡片还没保存时暂存的文件，即使<b>没有关联到任何卡片</b>，也会出现在总览里，统一归入「🗂 未归属」分组（列表里标灰字「未关联卡片」），可正常预览、搜索、导出；点该标签会提示它未关联卡片。<b>注意</b>：「🔍 图片/PDF选页识别文字」只提取文字、<b>本来就不保存文件本体</b>，所以这类不会出现在总览里。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 文件夹里的图片显示灰色「数据丢失」、点进去提示"图片数据丢失"，而真实图片却跑到了「未归属」？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">这是图片关联 id 失联：卡片的 <code>imageIds</code>（图文附件）、<code>compositeImageIds</code>、正文 <code>data-img-id</code> 里残留了失效 id（图片本体已从库里移走或换过 id），而这些图片的<b>真实副本仍在本机图片库里、且自带正确的文件夹归属</b>，于是被当成「未归属」。<b>打开资源总览时会自动还原</b>：把「未归属」里带正确文件夹标签的真实图片，按原位置接回卡片的失效引用（含正文插图），顶部提示「✅ 已自动还原 N 处」；刷新后灰色占位和「未归属」重复项都会消失，点进去可正常标注。<b>数量不匹配、仍接不回去的失效引用</b>会继续显示灰色占位，此时点该图片右上角 <b>ℹ️ 详情 →「🔗 手动重新关联到一张真实图片」</b>，从候选里指定一张即可。真正本体已删、库里也没有副本的图片才会一直显示「数据丢失」。如果不想重新关联、只想清掉这些灰色占位，用 <b>☑ 多选 → 全选 / 勾选 → 🗑 批量删除</b> 即可：它会同时移除卡片 <code>imageIds</code>、<code>compositeImageIds</code>、<code>pdfFiles</code> 和正文 <code>data-img-id</code> 里的失效引用，灰色占位立即消失，正文文字不受影响。</div>
    </details>
    <details style="margin-bottom: 8px; border: 1px solid rgba(0,0,0,.08); border-radius: 8px;">
      <summary style="cursor: pointer; padding: 10px 12px; font-weight: 600; color: var(--primary-dark); background: rgba(0,0,0,.03); border-radius: 8px;">❓ 资源总览里只想选中某一个文件夹的图片，怎么操作？</summary>
      <div style="padding: 10px 14px; line-height: 1.8;">树状视图按资料库文件夹层级展示，像目录树一样逐级缩进，每层标题左侧都有 <b>▾ / ▸</b> 展收按钮（点箭头或标题均可收起/展开本文件夹及其子目录），右侧有 <b>全选 / 全不选</b> 两个按钮，只作用于<b>本文件夹及子文件夹</b>，不影响其它分支：点「全选」会自动进入多选模式并勾选该分支全部文件；点「全不选」只取消这一分支的勾选，其它分支已选的仍保留。顶部工具条的 <b>「▸ 全部收起 / ▾ 全部展开」</b>可一键控制全部层级，折叠状态会记住；顶部「全选 / 全不选」则作用于当前筛选出的全部文件。</div>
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

    <div style="margin-bottom: 8px;"><b>👉 搜索历史与管理：</b><br>搜索/替换弹窗会自动记住最近的查找内容，点「历史记录 (N)」展开后可直接点选复用；点「管理」支持 <b>全选 / 全不选 / 删除(n)</b>。<br>文件夹页的 <b>🔍 搜索</b> 弹窗也自带搜索历史（最近 20 条），点词直接重搜；展开后可用「管理 / 全选 / 全不选 / 删除(n)」批量清理；结果行右侧的 <b>⇅ 排序</b> 支持相关度、名称拼音 A-Z / Z-A、创建与修改时间（新/旧），并记住上次选择。</div>
    <div style="margin-bottom: 8px;"><b>👉 排版撤销 / 重做：</b><br>卡片编辑页工具栏的 <b>↶ / ↷</b> 用于撤销、重做文字内容和样式（详见第 13 节工具栏说明）。<b>表格 / 关系图里的每一次编辑也并入这条历史</b>：改单元格、插入删除行列、合并拆分、改关系图节点/连线/颜色/文字等，都会作为一步记进主工具栏的 ↶ / ↷，关掉工具浮层后仍可统一撤销、重做（工具浮层里的「撤销 / 重做」也能用，两级历史同步）。<b>用主工具栏 ↶ / ↷ 回退时，正在编辑的工具浮层会一起收起</b>（内容已被整体还原，浮层不再锚定旧对象）。</div>
  `));

  container.appendChild(createSection('🖼️ 4. 附件、PDF 与多模态录入', `
    <div style="margin-bottom: 8px;"><b>👉 多源极速录入：</b><br>点击输入框右侧的 <code>📷</code>，在「选择图片来源」面板里按需选择：<br>
      · <b>📷 拍照识别文字</b>：拍照后自动 OCR 提取文字并插入输入框（不保存图片本体）；<br>
      · <b>🔍 图片/PDF选页识别文字</b>：选一张图片或 PDF，只提取文字插入输入框，<b>不保存文件本体</b>；<br>
      · <b>🖼️ 导入本地图片</b>：可多选图片，<b>只单纯导入图片</b>，不自动识别文字；<br>
      · <b>📄 从 PDF 选页</b>：可多选 PDF，勾选页面后把选中的页作为图片插入当前编辑框，<b>同样只导入图片、不自动识别文字</b>。<br>
      <span style="color:var(--danger)">⚠️ 离线注意：默认离线 OCR 的语言包和识别引擎体积较大，不随页面预缓存。<b>第一次使用前必须先联网用一次</b>，让它下载并落盘，之后断网才能识别（详见第 10 节「离线使用说明」）。若启用了下面的 AI 视觉识别，则识别时需联网。</span></div>
    <div style="margin-bottom: 8px;"><b>👉 识别模式（纯文本 / 表格 / 流程图）：</b><br>「选择图片来源」面板顶部有一行<b>识别模式</b>切换：<b>📝 纯文本</b>（按阅读顺序提取文字，默认）、<b>▦ 表格</b>（还原为真正的表格，插入后带边框、首行作表头）、<b>🔀 流程图</b>（层级脑图 / 交叉对应图都插入一张<b>关系图画布</b>：文字块按原图位置摆放，连线/箭头也识别出来，可再用编辑器手动改）。选择会<b>记住</b>，拍照识别与「图片/PDF选页识别文字」都按当前模式识别；刷题中心「导入文件识别」里的图片 / 扫描页 OCR 也遵循同一模式偏好。<br><b>表格识别已优化：</b>离线 OCR 改用「逐行词间隙投票定列 + 按列归位」重建，规则表格能准确还原列数与表头、不再把整行挤成一格；长文字单元格不再填平列间隙导致列数变少，全空的多余列会自动去掉，横向合并行的 colspan 按起始列保留，文字很短的首行才当表头；表格区域的文字会被整体替换成表格，不会在表格外漏出一行、也不会在下方重复出现；<b>合并单元格</b>（跨行/跨列）在离线模式下只能近似，<b>想要连合并单元格、表头、末行都精准还原，建议启用下面的 AI 视觉识别</b>（视觉模型会按专项规则数清列数、用 rowspan/colspan 还原合并格、把表格外的说明文字单独保留，不会重复堆在表格里）。单元格里的长文字可自动换行，不会撑破题干卡片。<br><b>表格可以手动调整：</b>识别出的表格若行列不准，<b>先点选表格</b>（出现控制条）再点<b>「✎ 编辑表格」</b>，或点富文本工具栏的<b>▦ 调整表格</b>进入<b>就地编辑</b>（不再弹窗），可套用表格样式、单元格样式、条件格式（突出显示/数据条/色阶/图标集），插入或删除行列，调整行高列宽、隐藏行列，自动求和/填充/清除/排序/查找替换，批量删除空行空列/空格/文本/批注/超链接/0值/非数字，合并或拆分单元格、按关键字拆行、合并相同列，以及组合/取消组合/分类汇总/分级显示；<b>改动实时写回正文、无需保存</b>，改完点工具浮层右上角<b>「✓ 完成」</b>即可收起工具（支持撤销/重做）。<b>平板上多选</b>：点工具栏左侧的<b>「☐ 多选模式」</b>（按钮变蓝、旁边显示「已选 N 个」），再逐个点单元格即可追加/取消选择，无需键盘 Ctrl/Shift；<b>合并单元格</b>会按阅读顺序把各格内容<b>直接相连</b>拼在一起（不换行），不再丢失其它格子的文字。所有功能已收进<b>一行式工具栏</b>：点「套用表格格式 / 单元格样式 / 条件格式 / 插入 / 删除 / 格式 / 编辑 / 批量删除 / 拆分合并表格 / 组合·分级」主按钮，会在下方<b>就地展开一整行该组的子功能列表</b>（像 Excel 功能区那样占据版面，不是悬浮下拉），点另一个主按钮切换、再点同一个收起（窄屏可左右滑动）；工具栏<b>最右侧常驻「↶ 撤销 / ↷ 重做」</b>，不必展开任何分组即可随时撤销/重做。「批量删除 / 文本」只清除<b>选中</b>单元格里匹配关键字的文本（未选中会提示）。<b>选中多个单元格</b>：平板上点工具栏左侧<b>「☐ 多选模式」</b>开启后逐个点选（再点关闭），电脑上按住 <b>Ctrl / Shift</b> 逐个点选；旁边实时显示「已选 N 个」；也可<b>按住滑动</b>（鼠标或手指）框选划过的整片单元格区域，合并单元格会按实际范围一并选中，框选后同样可复制/粘贴/删除。<b>单元格间复制粘贴</b>：选中单元格后按 <b>Ctrl/Cmd+C</b> 复制、选中目标格按 <b>Ctrl/Cmd+V</b> 粘贴（保留文字格式），平板上可点工具栏最右侧常驻的<b>「⧉ 复制 / 📋 粘贴」</b>按钮；多选时复制多格、粘贴会写入各选中格，粘贴后可撤销。<br><b>从 Excel / WPS 粘贴表格：</b>在 Excel 里框选一片单元格复制，直接粘到<b>卡片正文、解释框、题目富文本字段（题干/选项/答案/解析/材料）</b>，会自动转成<b>可点选、缩放、编辑的表格对象</b>——行列、合并单元格（跨行/跨列）都会保留，基础文字样式（加粗/颜色等）也跟着带过来，不再是一堆乱码样式或挤成一坨的纯文字；只复制单个单元格时仍按普通文字粘贴。在<b>表格编辑器</b>里先选中一个格子再按 <b>Ctrl/Cmd+V</b>（或点工具栏「📋 粘贴」），会把 Excel 的多行数据<b>从该格开始铺开</b>、不够时自动补行补列。在<b>批量录入文本框</b>粘贴 Excel 表格，会按 Tab 分列、按行拆成题目字段，走现有批量解析。<br><b>表格 / 关系图就地编辑（不再弹窗）：</b>点选表格或关系图后，点控制条上的<b>「✎ 编辑表格 / 编辑关系图」</b>（或富文本工具栏的「调整表格 / 编辑关系图」），<b>不再弹出遮挡正文的窗口</b>——工具会就地在对象旁边列出来，对象本身直接在正文里变成可编辑，<b>改动即改即生效</b>、无需保存，进入编辑时<b>表格保持原来的宽度、不会被撑满整行</b>，编辑中可用<b>鼠标滚轮或双指捏合</b>缩放表格（仅视觉缩放，不写进正文），改完点右上角<b>「✓ 完成」</b>收起工具；若直接点卡片底部<b>「保存」</b>，也会先自动收起编辑条并洗净临时编辑态，不会把「编辑中」写进正文，重开后仍能正常点选并调出编辑面板。工具条会<b>内联停靠在「内容 / 文字解释」编辑框下方</b>留的一小块位置里，<b>不再悬浮成弹窗、不遮挡主工具栏（含「背景高亮」那排）和其他按钮</b>，并已<b>压紧留白、尽量把工具排在一行</b>；点右上角<b>「✓ 完成」工具区就收起、不再占位置</b>；结构工具（增删行列、合并、连线、颜色、尺寸等）和文字工具<b>全部一起列出</b>。<br><b>主工具栏的文字格式工具直接作用于表格 / 关系图内容（不再单独列一排格式工具）：</b>表格 / 关系图就地编辑时<b>不再另外摆一排文字格式条</b>，直接用卡片编辑页<b>主工具栏那一排工具</b>即可：字号、行距、对齐、主题底色、加粗、斜体、插入符号、下划线/删除线/波浪线、文字颜色、背景高亮，以及<b>清除格式、格式刷（先选中带格式的文字点一下，再选中目标文字点一下）、插入本地图片、引用块、挖空/遮挡（点遮挡块可切换显示/隐藏）、插入数学公式（输入 LaTeX 用 KaTeX 渲染）、智能选择☑️、复制📋、粘贴📥、剪切✂️、缩进⌞</b>等，只要先选中对象里的文字就会作用到选中的单元格文字 / 文字块文字上。<b>表格</b>：点进单元格、拖动选中里面的文字，再点主工具栏即可加粗/改色/高亮等；「主题底色」会给<b>选中的单元格</b>上底色（未选则给当前单元格）。<b>关系图</b>：先<b>双击文字块</b>进入编辑（光标落在点击处，可拖动选中想要的文字，不再整块全选），再点主工具栏；「主题底色」给该<b>文字块</b>上底色（字号变化后连线会自动重画）。每次格式操作都会并入主工具栏的撤销/重做，颜色同样支持长按收藏、共用收藏色盘。<b>表格编辑器里粘贴按上一版直接带格式粘贴</b>（不分纯文本 / 带格式、不弹面板）：点「📋 粘贴」或 Ctrl+V 都会保留字体、颜色、<b>底色、竖排与字号</b>，Excel 多行多列自动铺开；正文 / 文字解释里的主工具栏「粘贴📥」仍每次弹出「选择粘贴格式」面板（带格式 / 纯文本 + 五档净化）。<br><b>流程图识别已改进：</b>流程模式下会先判断图类型——<b>层级脑图/思维导图</b>（一个根层层分叉）按层级还原为<b>可见的树状文字 + 连线</b>（Mermaid 只作内部中转，不再把代码贴进卡片），兄弟节点各自成行、不会串成一条链；<b>交叉对应图</b>（左侧一列短标签、右侧一列编号长条目，中间有交叉连线）本地先输出「左侧条目 / 右侧条目」两栏文字，<b>启用 AI 视觉识别</b>后则按连线自动配对并插入「原图 + 对应关系表」——手写的圈、勾、箭头、下划线属于批注，不会当成对应连线。复杂图建议走 AI 视觉通道。<br><b>关系图可以手动调整（位置 / 连线 / 颜色）：</b>识别出的脑图或对应图是一张<b>可编辑画布</b>——文字块按原图位置摆放，连线/箭头已尽量识别出来。<b>先点选画布</b>（出现控制条）再点<b>「✎ 编辑关系图」</b>，或点富文本工具栏的<b>编辑关系图</b>进入<b>就地编辑</b>（不再弹窗，若正文里还没有关系图，点它会提示「请先选中一张关系图」，不会再弹出空白画布）；<b>拖动</b>文字块改位置、<b>双击</b>文字块改字（光标定位到点击处、可自由选中部分文字）、增删文字块；点<b>连线</b>后依次点两个块即可<b>手动连线</b>（自动配不准时自己连），点连线可删除或清空重连；右侧<b>🎨 颜色面板</b>：先点选<b>背景 / 框底色 / 框线 / 文字 / 连线 / 箭头</b>中的一个目标，色盘会显示该目标<b>记忆的颜色</b>，点色块即改、每个目标各自记住；色盘与全站<b>共用一个收藏色库</b>——长按色块可收藏 / 取消收藏，点「管理」可<b>全选 / 全不选 / 删除</b>收藏色，自定义取色器也能用；色块已<b>缩小并排得更紧凑</b>，还加了<b>「透明色」棋盘格色块</b>（可把框底色等设为透明）。另有<b>📐 尺寸</b>面板：<b>画布（白色背景框）宽高</b>与<b>选中的文字块宽高</b>都可单独调整，点「应用画布 / 应用块」生效、连线自动跟随；选中块还可用<b>「块－ / 块＋」</b>或<b>拖动右下角蓝色把手</b>（已固定在右下角，不再错位顶部）直接放大 / 缩小；另有<b>「适应内容」</b>按钮，按所有文字块的位置和大小自动把画布调整到刚好包住全部内容，不用手动量宽高；<b>刚导入 / 打开关系图时画布也会自动按内容收紧，按文字块真实宽度贴合、不会再空出右侧半块</b>。<b>框选多个块</b>：在画布空白处按住拖出一个矩形，<b>只要碰到的文字块都会选中</b>（点单个块仍是单选）；<b>连线很好点中</b>：点在线上或线附近（鼠标约 10px、触屏约 14px）都会选中最近的一条线并高亮；<b>连线折点</b>：<b>不再自动在段中点插点</b>——点选连线后，<b>直接在连线上按住拖出</b>即可在你按下位置添加折点并顺势拖动微调；或点<b>「添加折点」</b>进入放置模式，线上会显示蓝色虚线预览圆，<b>点连线上你想要的位置</b>即在该处放折点（可继续拖动，Esc 退出）；已有折点显示实心圆并带<b>放大的透明命中圈</b>，<b>按住即可拖动改位置</b>（鼠标/触屏都好抓）、<b>双击折点或选中后点「删除折点」</b>可删，折点随图保存。<b>形状更多调法</b>：除矩形/圆角/椭圆/菱形/便签外，还能给选中块加<b>草图 / 阴影</b>、<b>上移一层 / 下移一层 / 置顶 / 置底</b>，并可<b>复制样式 / 粘贴样式</b>批量套用。<b>连线形状</b>可选<b>直线 / 圆角折线 / 曲线 / 弧线 / 大括号 / 中括号 / 一对多 / 多对一 / 总线</b>（脑图括号线那种圆角折线，外加 { } 大括号、[ ] 中括号、T 型分叉与汇聚等），选中某条连线单点即改该线形状、未选中则设新连线默认；同一中心分出多条或汇聚到一点的多条<b>同形状连线会自动共用一条括号 / 分叉 / 汇流脊线</b>。另有<b>「⑂ 一对多」「⑃ 多对一」连续连线工具</b>：先点中心块，再依次点多个分支块（或来源块）即可一次画出多组括号/分叉连线，Esc 或再点按钮结束。<b>🗺 画布选项</b>参照绘图工具：<b>网格</b>显示开关与间距、<b>连接箭头</b>显示开关、<b>连接点</b>显示开关、<b>参考线</b>（拖动时对齐辅助线）、<b>画布底色</b>显示开关；<b>🔍 缩放</b>可放大/缩小/<b>适应</b>（等比缩放到刚好完整展示整张图），也能<b>直接用鼠标滚轮（鼠标滑动）或平板上双指捏合</b>来缩放画布；<b>关系图按内容自动收紧画布并按可用宽度等比完整展示，右边框贴合最右文字块/折点、不再被撑到输入框右边缘，也不再出现需要拉动的滚动条与虚线画布框</b>；<b>⬭ 形状</b>可把选中文字块改成矩形/圆角/椭圆/菱形/便签（未选中则设新增块默认）。<b>形状库</b>（点「▸ 形状库」展开）内置<b>通用 / 杂项 / 基本 / 箭头 / 流程图 / 实体关系 / UML</b> 七大类上百种形状：点形状即可<b>插入新块</b>或<b>套用到选中块</b>，形状可<b>拖动排序</b>；<b>点形状左上角 ☆ 设为常用</b>后，会固定显示在<b>「连线形状」</b>组的<b>常用形状</b>行里，点一下即插入 / 套用、也可拖动排序，再点 ★ 移出；支持<b>把别处复制的 SVG 粘贴进来</b>做自定义形状、<b>新建 / 删除分类</b>、<b>恢复默认库</b>（自定义与排序自动记住）。<b>✨ 样式</b>面板对选中块提供<b>快速样式色板</b>及<b>填充色 / 线条色 / 类型(实线·渐变·无) / 线型(实线·圆点·虚线·交叉排线·之字形) / 透明度</b>（0% 不透明、100% 全透明，只作用于形状底色与描边、文字保持清晰，滑块轨道更细），配合草图效果，<b>普通文字块与形状库 SVG 形状都生效</b>。这些画布选项会随图一起保存。<b>界面已再压紧</b>：<b>「节点 / 连线」直接固定在「编辑关系图」标题后</b>（不随下方工具区滚动），<b>颜色 / 尺寸 / 样式 / 形状 / 画布选项 / 缩放各组标题压成一行小按钮、默认全收起</b>，点按钮展开对应组，<b>可同时展开多个、互不冲突，展开状态会自动记住</b>，收起时只占一行、不铺满、不挡正文；<b>连线形状 / 常用形状 / 基础形状与形状库整合在同一个「⬭ 形状 / 连线形状」组</b>（形状库默认收起，形状缩略图更小）；样式里的<b>填充/线条色块缩为上部快速色块的一半</b>、<b>数字输入框再缩窄</b>、<b>透明度显示百分比</b>、<b>连线与形状描边更细</b>、选中块<b>右下角缩放把手缩到最小可见</b>；<b>「应用块」后的「适应内容▾」</b>可展开 / 再点收起<b>「⬚ 适应 / 排布」</b>选项（展开后变为「适应内容▴」，与组标题双向同步、状态记忆）：<b>尺寸</b>（对应内容适应·长文字在 210px 内换行不横撑 / 统一尺寸 / 统一宽 / 统一高 / 一键智能适应）、<b>对齐</b>（居左 / 水平居中 / 居右 / 居上 / 垂直居中 / 居下）、<b>排列</b>（排成一排 / 排成一列 / 自动排布错开重叠 / 画布适应），多选按所选块包围盒对齐、单选按画布对齐；形状库 SVG 粘贴框已压紧到一行高度、不留大块空白；<b>选中连线改为蓝色高亮发光</b>（保持细实线，不再粗虚线+大箭头）；<b>形状组新增明显的「＋ 添加形状」入口</b>（展开形状库粘贴 SVG，可填名称），<b>删除分类会先弹「确定删除」确认框</b>；<b>形状库新增搜索与搜索历史</b>（跨分类按名称/分类筛选，输入的关键词存本地，点历史词即可再搜、可清空历史）；<b>「恢复文字块」</b>可把套用过形状/库 SVG 的选中块一键还原成普通文字块（同时清除形状样式变量）；<b>「⚙ 连线设置」</b>可设置<b>箭头样式（实心三角/开放 V/圆点/方块/无）、箭头大小（小/中/大）、箭头指向（末端/始端/两端/不显示）、线条粗细（1–4px）与虚实（实线/虚线/点线/点划线）</b>，选中连线时只改该线、未选中则应用到全部连线并作为新连线默认，设置随图保存。<b>关系图工具条里的「撤销 / 重做」已修正</b>：打开时即压入初始快照，第一次编辑就能撤销；撤销后自动对齐选中态到恢复后的对应节点，接着点「矩形 / 椭圆」或形状库形状仍会生效。<b>改动实时写回正文、无需保存</b>：工具条<b>内联停靠在编辑框下方、不悬浮遮挡其他按钮</b>，所有改动支持撤销/重做；<b>点主工具栏 ↶/↷ 后，正在编辑的表格/关系图工具条会自动重开到恢复后的对象上，不会消失、也不会再调不出来</b>；<b>表格与关系图面板可以同时展开</b>，且「✓ 完成」前的<b>「▾ 收起 / ▸ 展开」</b>可在编辑过程中随时收起/展开任一面板（收起只隐藏工具、保留编辑状态，再点「展开」即恢复），改完点右上角<b>「✓ 完成」</b>结束编辑。<b>工具栏固定在画布上方</b>：颜色/尺寸/连线形状/画布选项/缩放/形状/节点连线等工具组不会随画布滚动被带走，工具区本身可滚动，不会再出现「画布挡住工具」的情况；画布按容器宽度自动等比完整展示、不再出现需要拉动的滚动条与虚线框。交叉图原先自动配对不准的，可用「清空连线」后自己连。<b>删除块 / 删除连线 / 清空连线都会先弹确认框</b>（清空连线会提示当前连线条数），点「取消」不改动、点确认才执行，避免误触；删除后仍可用「撤销」恢复。<br><b>升级后界面还是旧的？</b>本应用离线缓存会尽量用本地文件加速打开；若你发现编辑器缺少<b>颜色面板 / 尺寸面板 / 画布选项</b>、或关系图点选后没有控制条，说明浏览器还在用旧版本缓存——页面底部会弹出<b>「发现新版本 → 立即刷新」</b>提示，点它刷新即可用上最新功能；也可手动按 <b>Ctrl+Shift+R</b> 强制刷新一次。<br><b>关系图 / 表格像图片一样独立编辑：</b>插入正文后，<b>关系图和表格都是独立对象</b>——在内容区/文字解释区<b>点一下即可选中</b>，出现与图片同款的控制条：8 个手柄<b>整体等比缩放</b>（关系图的文字块、连线、箭头和表格的单元格一起放大缩小）、<b>拖动移动</b>、<b>📋 复制 / 📄 粘贴</b>（表格、关系图、图片都能整块复制粘贴，按 <b>Ctrl/Cmd+C / X / V</b> 或点控制条按钮，粘贴后保留大小、位置、样式与图片，可直接再撤销）、📐 尺寸档位/自定义宽高、置顶/置底、重置、移除；<b>移动 / 缩放只作用于当前对象，不会带动后面的关系图/表格，也不会叠在一起</b>（拖动/放大碰到其它对象会自动挡住，刷新后旧数据里若已经叠放会自动顺延分离，表格拖动时也不会缩窄）；控制条浮在页面上、不会写进正文。选中后点控制条上的<b>「✎ 编辑名字 / ✎ 编辑表格」</b>才进入对应编辑器做精细调整（不再双击直接打开，避免误触）；也可直接点富文本工具栏的<b>「调整表格 / 编辑关系图」</b>——会优先编辑你<b>最近点选</b>的那张表格/关系图，即使光标还停在题干里也不会找错对象。</div>
    <div style="margin-bottom: 8px;"><b>👉 AI 视觉识别（可选，更准）：</b><br>默认用<b>离线 OCR</b>（Tesseract，只认文字和坐标，表格行列 / 合并单元格 / 流程图连线容易错）。在 <b>设置 → 🤖 AI 视觉识别</b> 里填入任意<b>兼容 OpenAI 格式的多模态大模型</b>（如通义千问 qwen-vl、智谱 GLM-4V、OpenAI 等，内置三家预设可一键填入地址与模型名，再填自己的 API Key 并保存、可先「测试连接」），勾选启用后即可。启用时识别<b>优先走视觉模型</b>，能直接看懂表格行列 / 合并单元格、脑图分支层级、以及红色交叉箭头表达的对应关系，并<b>智能区分输出</b>：<br>
      · <b>规则表格</b> → 结构化 HTML 表格（行列、合并单元格更准）；<br>
      · <b>层级脑图 / 思维导图</b> → Mermaid 流程图代码；<br>
      · <b>交叉对应图</b>（左侧条目用箭头连到右侧多条表现） → <b>原图 + 对应关系表</b>，忠实还原每一条配对，不再硬塞成 Mermaid。<br>
      <span style="color:var(--text-2)">API Key 仅存本机浏览器、不上传；视觉模型调用失败或无网络时<b>自动回退离线 OCR</b>，不会中断识别。视觉模型按服务商计费，识别 accuracy 取决于所用模型能力。</span></div>
    <div style="margin-bottom: 8px;"><b>👉 文件来源面板（常用文件夹）：</b><br>选图片/PDF 时会先弹出文件来源面板：可点常用文件夹直接勾选里面的图片或 PDF，也可点「📱 从设备选择」走系统文件选择框。文件列表每行显示 <b>34×34 缩略图 + 文件名 + 第二行「修改时间 · 文件大小」</b>；默认按 <b>时间↓（最新在上）</b> 排序，可切换 时间↑ / 名称，也可点「＋ 添加常用文件夹」并调整常用文件夹顺序。</div>
    <div style="margin-bottom: 8px;"><b>👉 图片也算正文内容：</b><br>内容区 / 文字解释区里的图片属于卡片内容，<b>只有图片（没有文字）也可以保存卡片</b>；图片会插入编辑框并显示，在内容区或解释区删除图片时，下方图文附件列表里对应的图片记录也会<b>同步删除</b>。内容区 / 文字解释区里<b>拖动过而变成绝对定位的表格 / 关系图</b>，在卡片列表、复习页与刷题中心展示时也会按最低点（含缩放）自动撑开容器，<b>不会压住标题、不会落到卡片外看不见</b>。</div>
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

  container.appendChild(createSection('🎯 5.5 刷题中心', `
    <style>
      .help-qz > div { margin: 0 0 12px !important; padding: 8px 10px 8px 12px !important; background: rgba(74,144,226,.05); border-left: 3px solid rgba(74,144,226,.55); border-radius: 0 6px 6px 0; font-size: 13px !important; line-height: 1.62 !important; }
      .help-qz > div > b:first-child { display: inline-block; margin-bottom: 4px; color: #1c3d66; font-size: 13.5px; }
      .help-qz > div:last-child { background: transparent; border-left-color: transparent; padding-top: 2px !important; color: var(--text-2); font-size: 12px !important; }
    </style>
    <div class="help-qz">
    <div style="margin-bottom: 8px;"><b>👉 入口：</b><br>在文件夹页右下角悬浮菜单里，<b>「导入 PDF」按钮下面、「查看/插入大纲」按钮上面</b>的 <b>🎯 靶心图标</b>就是刷题中心。点开后是一套完整的练习系统。</div>
    <div style="margin-bottom: 8px;"><b>👉 题库来源（两种）：</b><br>① <b>现有卡片自动入库</b>——每张卡片的正文当题干、解释当解析，作为「简答题」练习，无需重复录入（卡片正文/解释里的<b>加粗、颜色等格式与图片会原样保留</b>，答题与解析里照常显示）；② <b>手动录入</b>——在「📝 题目管理」里点「➕ 手动录入」，支持单选、多选、判断、填空、简答，可填正确答案、解析、考点、分类、日期、难度（1–10 级数字）和题目来源。</div>
    <div style="margin-bottom: 8px;"><b>👉 自定义题型（全局联动并纳入字段）：</b><br>单题录入与批量录入的「题型」一栏末尾都有<b>「＋ 添加题型」</b>，输入名称（最多 12 字，不可与内置/已有题型重名）即可新增（如 不定项、材料分析、公文写作），名称右侧还能可选填写<b>「专属内容框名」</b>（如 材料 / 背景，留空时若题型名含 材料/背景/资料/案例/情境/阅读 会自动带上同名专属内容框；旧数据如「材料」题型也会自动出现专属输入框，没有时可点「＋ 添加「X」专属输入框」一键开启，在管理面板或管理输入框清空即可关闭）；保存后立即联动到另一处录入弹窗、批量录入的「纳入字段」（新增的自定义题型会以「专属内容框名」自动出现在纳入字段里）与题型按钮、文件导入的题型下拉、整体预览里的题型调整，以及练习、错题、收藏、搜索、导出、管理列表等全站题型显示。单题录入里自定义题型可像选择题一样增删选项（不强制至少 2 个选项），答案按普通文本保存。批量录入里自定义题型既支持 <code>题干|选项A|选项B|…|答案</code> 也可写成 <code>题干|答案</code>（按字段数量自动判断是否带选项）。批量录入的「纳入字段」会把新增的自定义题型（如「材料」）作为<b>专属内容字段</b>列在最后（不再有泛用的「题型」字段）：勾选后每行末尾可填写该题型的专属内容（如材料正文，支持图片占位），例如 <code>题干|A|B|C|D|答案|解析|…|材料正文</code>，保存时写入该题的专属内容；选中带专属内容框的自定义题型时会自动勾上对应字段，也可手动取消；<b>「纳入字段」里的每一项都可调整顺序</b>——选项、解析、分类、考点、年份、日期、来源、难度以及自定义题型的专属内容字段旁都带 <b>↑ / ↓</b>，点一下即可上移/下移，答案后各字段的占位顺序与格式提示、识别预览实时跟着变化，顺序会被记住（与题型栏 / 题型管理面板的题型顺序相互独立）。<b>管理题型</b>：题型一栏末尾的「⚙ 管理」可打开题型管理面板——用 <b>↑ / ↓</b> 调整所有题型（内置 + 自定义）的显示顺序（单题录入、批量录入、导入识别下拉、展示与导出同步生效）；自定义题型可<b>✎ 重命名</b>、设置<b>专属内容框</b>（不只是名称栏，题型管理面板里每个自定义题型也有一格「专属内容框（如 材料）」可随时填写或清空）：设置后，单题录入/编辑选中该题型时，会在这道题的题干上方出现一个<b>独立富文本输入区</b>（标题即所设名称，如「材料」），和其他字段一样带<b>「🖼 导入图片」</b>与<b>「📥 粘贴」</b>（每次弹出「选择粘贴格式」：带格式 / 纯文本 + 五档净化）；导入识别的整体预览里把某题题型改为该题型时，也会出现对应的专属内容输入框；保存后专属内容随题目入库（extraText / extraHtml），练习与背题模式下显示在题干上方（浅蓝左边框区块，图片照常显示/可调），题本导出与题库搜索也会包含它；（不预设 / 2–8 个，单题录入里切到该题型时自动生成对应数量的选项并保留已填内容）、<b>删除</b>（若已有题目使用该题型，删除时会提示并把它们改为「多选」或「简答」，题目内容与答案不受影响）。批量「纳入字段」里的年份也可写「2022 深圳」这样的年份+地区。</div>
    <div style="margin-bottom: 8px;"><b>👉 题目字段富文本与图片：</b><br>手动录入弹窗里的<b>题干、选项、正确答案、解析</b>都是富文本字段，可直接 <b>Ctrl+V 粘贴截图/图片</b>，也可点字段旁的 <b>「🖼 导入图片」</b>从本地选图（可多选，图片自动压缩存入本地图片库，随题目显示在答题、解析与编辑页），还可粘贴带格式文字。<b>字段旁「📥 粘贴」</b>每次都会弹出「选择粘贴格式」面板：<b>带格式粘贴</b>保留加粗/颜色/图片等格式，<b>纯文本粘贴</b>只留文字；下方五档深度净化（保留空格换行 / 仅去多余空格 / 仅去行内空白 / 仅去换行 / 彻底净化）会被记住并同步到直接 Ctrl+V。录入弹窗右上角「🧰 富文本窗口」（题目管理页顶部也有「🧰 富文本」）会打开一个与卡片编辑页<b>同一套工具</b>的富文本编辑窗口（字号/行距/颜色/高亮/对齐/符号/公式/引用/挖空/清格式/撤销重做等）；窗口底部有「🖼 图片来源」与工具栏 📥 粘贴，点「🖼 图片来源」弹出与卡片编辑页相同的<b>选择图片来源</b>面板：<b>📷 拍照识别文字</b>（拍/选一张图，OCR 后把文字插入窗口）、<b>🔍 图片/PDF选页识别文字</b>（选图片或 PDF 并勾选页面，只提取文字插入、不保存文件）、<b>🖼️ 导入本地图片</b>（可多选，压缩存入本地图片库并插入窗口）、<b>📄 从 PDF 选页</b>（选 PDF 与页面后把选中页作为图片插入窗口）；编辑好后点「📋 复制全部（带格式）」，回到录入弹窗在字段旁点 📥 粘贴（或直接 Ctrl+V）即可。题干/选项/答案/解析保存时同时保留纯文本与 HTML，导出题本仍输出纯文字；图片与题目文本分开存储，删题不会立即删图片文件。<b>图片可随时调整</b>：手动录入弹窗与富文本编辑窗口里的图片都与卡片编辑页同款——点一下图片即选中（出现控制框与工具条），可 8 向拖拽缩放、拖动移动位置，工具条提供实时尺寸显示、<b>↺ 重置</b>（恢复原始大小与位置）、<b>置顶 / 置底</b>（调整图层，置底沉到文字后面）、<b>📐 尺寸</b>（25%–150% 预设档位或直接输入宽高，等比自动换算，实时生效）、<b>🗑 移除</b>（从字段中删掉该图）；调整后的尺寸与位置随字段 HTML 保存，答题与导出时保持同样排版。</div>
    <div style="margin-bottom: 8px;"><b>👉 批量录入与自定义分隔符：</b><br>在「📝 题目管理」点「📋 批量录入」。弹窗顶部固定「🧰 富文本窗口 / 取消 / 保存」，滚动时也一直在。字段用分隔符切开：单选/多选为 <code>题干|选项A|选项B|…|答案</code>，判断/填空/简答为 <code>题干|答案</code>。批量输入框旁有「🖼 导入图片」（在光标处插入图片占位符，解析时归属到所在字段并保存为对应 HTML 图片，题干/选项/答案/解析均可）与「📥 粘贴」，与单题字段一样每次弹出「选择粘贴格式」（带格式 / 纯文本 + 五档净化）；从富文本窗口复制的内容粘贴后会保留换行转为文字（批量按行识别题目，净化只作用于每行文字，不会把多行并成一行）。分隔符可点选常用符号（<code>|</code>、<code>，</code>、<code>；</code>、空格、<code>↵</code>换行等，可多选），也可在「自定义」框输入后点「添加」；另有「全选 / 全不选 / 删除选中(n)」。<b>选了换行作分隔符时，题目之间要空一行</b>。「纳入字段」包含<b>「选项」</b>开关（默认勾选：每行按「题干|选项A|选项B…|答案」录入；取消勾选：不写选项，按「题干|答案|…」录入，适合材料类等无选项题），以及答案之后可跟的字段（解析/分类/考点/年份/日期/来源/难度）和新增自定义题型自动带出的专属内容字段（如「材料」）；<b>每一项都可用 ↑ ↓ 调整顺序</b>（可把某字段移到最前或任意位置，顺序会保存，格式提示与解析按新顺序生效），按该顺序占位，留空也要写出分隔符；分类、日期、来源、解析、难度（1–10 级数字，行内也可写 1–10 的数字，如 <code>8</code>）也能在下方「公共字段」统一设置，行内未写时自动套用。输入时下方<b>实时预览</b>识别数量与每题答案，点「保存」一次写入；格式有误的行会提示行号并跳过，不影响其他题。<b>选项个数不同的题可混着写</b>：每行选项个数可以不一样（比如有的题 ABCDE 五个选项、有的只有 ABC 三个），少的题在对应位置<b>留空占位</b>——用连续的分隔符跳过对应区域（连写几个分隔符就跳过几个字段），例如只有 ABC 三选项时写 <code>题干|A|B|C|||答案|解析…</code>（C 后面连写 3 个 <code>|</code> 跳过 D、E 两个区域再到答案）；答案与后面的纳入字段按行尾对齐，所以题目之间可以任意混合 2–8 个选项。弹窗顶部说明改为分点提示卡片（每行一道题 / 实时预览 / 导入图片占位 / 粘贴格式 / 富文本换行 / 留空占位），格式提示行会示例「题干|选项A|选项B|选项C|选项D|选项E|答案…」，「填入示例」同时给出一行 5 选项、一行 3 选项（留空占位）的写法。<b>文件识别与预览导入</b>：输入框上方新增「📄 导入文件识别」，可选 <b>PDF（文字版自动提取、扫描页自动 OCR）/ Word(.docx) / Excel(.xlsx、.xls) / CSV / 图片(OCR) / TXT·MD</b>（可多选），识别文字会填入文本框并可展开「查看 / 编辑识别文本」手动修正后实时重新解析；下方实时预览每道题的题型、题干、选项、答案与解析。<b>答案布局可自动判断或手动切换</b>：① 文件中没有答案（无答案题照常导入，答案留空）；② 一题一答案（题干/选项后紧跟「答案：A」等，或底部逐题列出）；③ 一章/一节共用答案（按章节标题分组，组内答案块可逐题对应或同组共用，也可写「本节答案：…」）；④ 答案放在所有题干后（支持「1. A」「1-5 ABCDA」「ABCDA…」连续答案串、按题号或顺序匹配；<b>末尾没有「参考答案」标题、题号重新从 1 开始并紧跟【答案】的答案表也自动识别</b>，如「1.（2022国家）【答案】D【正确率】92%…」；【答案】/[答案]、【解析】/[解析] 均可，其余统计信息（如易错项等）自动忽略，【正确率】单独提取为题目正确率）；支持题型自动识别（单选/多选/判断/填空/简答，可手动指定）与答案后的「解析：…」。PDF 提取文字时会自动识别<b>左右双栏版面</b>（先左栏后右栏），不会把两栏内容拼到同一行；题干里的分项编号（1）（2）（3）不会被误当成新题目。<b>图片 / 扫描页 OCR 还会按文字坐标自动重建规则表格</b>：连续多行、每行多个上下对齐的单元格会被识别成真正的表格，导入后题干或材料里以带边框的表格显示（首行作表头），文字不再被挤成一坨；只识别规则表格（合并单元格 / 斜线表头 / 无边框表格可能识别不准，可在「查看 / 编辑识别文本」里手动修正）。<b>年份、地区与正确率识别</b>：答案表条目开头的年份/地区标注（如「5.（2021 多省）【答案】D【正确率】59%」）、题首标注（如「（2022 深圳）…」「（2022 国家）…」）、行内或元信息里的「正确率：59% /【正确率】59%」「年份：2022」「地区：深圳」都会提取为题目<b>年份</b>（含地区，显示为「2022 深圳」而不是只留 2022）与<b>正确率</b>，地区另存到题目的 region 字段；在内嵌预览与整体预览中显示，整体预览「✏ 调整」的年份输入框可直接写「2022 深圳」修改；确认导入后写入题目的年份、地区与全站正确率（练习作答后在答案区显示「全站正确率 59%」）。<b>分页讲义/幻灯片类 PDF</b>：每页独立收尾上一题，支持带说明的题型标题（如「1.单项选择题：备选项中…」作为章节）、（1）（2）小题编号、无标点连写选项（A数据服务企业成本上升 / B现有…）、题干括号内嵌答案（如「…不包括（D）。」「…关系是（BC）。」→ 自动提取答案并清理为「（）」）；同一道题在多页重复（原题页/答案页/讲解页）会按题干+选项自动去重并合并答案、年份与正确率；讲义里的讲解备注与提纲（如「1.标题：1行」）会被忽略；没有题号的独立主观题页（如论证评价、材料作文）也会自动识别为简答题。<b>材料与参考答案自动补全</b>：题干里引用了「材料N」（如 根据材料1 / 材料2 / 材料3、4、5）时，会自动把对应材料正文作为该题的<b>专属内容（材料）</b>一并识别——带「材料N：」标题的按标题收集，卷首没有标题的整段材料（如 材料1 的分段正文）按题目后的正文页收集，材料段落与「答案要点」交错排版（材料第 3 段排在答案页之后）也能收全；材料只收正文页，讲义里的段落提纲/摘要小页不会混入。导入预览里每道题会标出「材料（共 N 字）」摘要，整体预览的题目卡片上方有可滚动的材料区块（点「✏ 调整」可查看/修改完整材料，导入后练习与背题在题干上方显示材料区块，题本导出与搜索也包含它）。主观题（内容摘要 / 辨析题 / 论证评价题 / 文章写作等）的<b>参考答案按页收集</b>：「摘要：…」写入答案（去掉标题前缀）、「答案要点：」与后续「（3）A：…」续页合并为完整答案并整理分段、辨析题「错误。…或者…」写入答案；写作类没有独立答案页时，把范文/素材段落写入答案、把「主题 / 总论点 / 观点 / 文章结构」写作提纲写入解析；如果材料正文被误并进了题干，会自动从题干剪掉避免重复。<b>一篇材料多个题干也能识别</b>：不管材料有没有「材料N：」标题（如「材料一：」「资料：」），还是只写在第一题前面的卷首段落、或「阅读以下材料，回答1～3题」这类引导语之后，都会收集为材料；题干写「材料一 / 材料2 / 给定资料2」按编号对应，没写编号的题干会自动沿用前面那份材料（同一份材料下的多个题干共享同一份材料），材料夹在两道题之间时会先从上一题题干里剪掉、再归给后面的题。预览里长答案/长解析在整体预览中可滚动查看全文；单题编辑与导入整体预览里，题目只要带专属内容（材料），即使不是自定义题型也会显示「材料」富文本区，可继续修改。<b>一份材料对应多道题（共享材料）：</b>同一份材料被多个题干引用时（如「材料一」带出 2～3 道小题），导入会按内容去重存为一份共享材料，这些题都引用它；整体预览与内嵌预览里每题材料处标「🔗 共享材料」，在任一题点「✏ 调整」改材料，所有引用这道题的题干同步更新（预览、练习、搜索、题本导出都读到同一份），不用逐题重复粘贴；<b>整体预览按材料分组展示</b>——同一份材料只放一份，以「一、二、三、…」编号，后面接着列使用这份材料的题目（题号按显示顺序 1 2 3… 连续编号），不再在每道题下重复整段材料，材料标题旁可直接「✏ 编辑材料」，无材料的题集中列在分组之后。旧数据（题内自带材料、没有共享标记）照常显示；备份导出会带上共享材料，恢复后引用关系不丢。Excel/CSV 会按表头自动映射列（题干、选项A–H 或 选项1–8、答案、解析、考点、分类、年份、日期、来源、难度、题型），无表头则按普通文本解析。</div>
    <div style="margin-bottom: 8px;"><b>👉 分类管理（无限嵌套）：</b><br>「📝 题目管理」顶部新增<b>「📄 试卷导入」</b>：选择 PDF / Word / Excel / CSV / 图片 / TXT 后，在预览弹窗里填<b>试卷名称、年份（月、日可选：不选月/日时只记年份，选了月可再选日，天数随年月自动调整）、来源</b>并可「📁 选择位置」指定上级分类；识别后点统计行右侧<b>「🔍 整体预览」</b>可全屏逐题查看全部导入内容（含完整题干、选项、答案、解析、章节、考点，以及试卷名称/日期/来源/分类位置），在整体预览底部也能直接「确认导入」；整体预览里每题左上角有复选框，底部提供<b>「全选 / 非全选（反选）/ 删除」</b>：勾选若干题后点「删除」会弹出确认框（点「确定删除」才执行，「取消」放弃），删除后题目从预览和导入结果中移除，统计、内嵌预览与「确认导入 N 道」同步更新；<b>预览框可调整</b>：整张预览弹窗与整体预览框都能拖右下角手柄改变大小，整体预览框右上角还有「− / ＋」缩放与「⤢」最大化/还原，弹窗内嵌预览列表下方可上下拖动调整高度（双击恢复默认）；整体预览里每道题右上角可点<b>「✏ 调整」</b>直接修改题型、题干、选项（可增删）、答案、解析、章节、考点，保存后立即同步到内嵌预览、统计与最终导入结果；默认「按试卷名新建 / 复用分类」（同名同位置自动复用），确认后把整张试卷的题目批量写入该分类并自动套用年份与来源；同样支持四种答案布局自动识别与实时预览，无答案题也可导入。点「＋ 分类」新建分类；每个分类一行，点名称展开/收起该分类下的题目，可继续显示子分类。分类行尾的图标依次是：<b>📋</b> 批量录入到本分类、<b>📁</b> 新建子分类、<b>⊖</b> 折叠本分类、<b>📄</b> 在本分类新增题目、<b>⇄</b> 合并至……（选目标分类，本分类的题目与子分类转入目标后删除本分类，可合并到「未分类」）、<b>🎨</b> 更换分类图标（点开行内图标列表，当前图标高亮，点选即换）、<b>✏️</b> 重命名或改上级（可设为顶层）、<b>🗑</b> 删除分类及其所有子分类（里面的题目会移到未分类，不会丢题）、<b>‹ / ›</b> 收起/展开<b>本行自己</b>前面的那一排工具按钮（工具默认收起，各行独立控制不会影响其他分类；展开后只剩本行显示工具，点 ‹ 收起，按钮变成 ›）。从 📋 / 📄 录入时会自动带入当前分类。「未分类」行也有 <b>⇄</b> 合并至……，可把全部未分类题目并入任意分类（还能在弹窗里就地新建目标分类）。顶部「🗂 分类管理」不是弹窗，而是在题目管理页内直接展开的面板（再点一次按钮或点面板右上角「收起」折叠）；面板展开后不再重复列出分类，直接点页面里已有的分类行即可高亮选中（再点取消，可多选；展开/收起子级改点行首的 ▸/▾），一次<b>合并选中至… / 移动到… / 设为顶层 / 删除选中</b>，并有全选、全不选；点「合并/移动」后目标分类会在面板内就地列出，点一下即执行。父子同时勾选时只处理最上层，避免重复。弹窗和分类选择器的标题栏都贴住屏幕顶边并吸附固定，操作提示显示在弹窗之上。旧题目里手填的分类名会自动转成分类节点。题目行尾的「移入」可把题目移到任意分类（含新建）。录入/批量录入弹窗的分类框既能直接输入，也能点「📁 选择/新建分类」从分类树里挑或就地新建；弹窗顶部贴住屏幕顶端，标题与「取消 / 保存」始终固定可见。</div>
    <div style="margin-bottom: 8px;"><b>👉 分类练习与出题设置：</b><br>首页「分类练习」按分类树层级列出分类：手动录入题走题库分类树，卡片题走卡片文件夹树（都支持无限嵌套，父分类的题数、已掌握进度与练习范围都含全部子孙分类；卡片题按卡片文件夹汇总，点父文件夹能练到整个文件夹树下的卡片题）。有子分类的行首带 ▸/▾，点箭头展开/收起子分类（默认收起，子分类每层缩进 8px，行高约 26px、名称 12px，比「卡片题」等 13px 分组标题小一号，显示分类图标、已答/总数、进度条与百分比）。「分类练习」标题右侧有「⇅ 排序」：可按<b>名称</b>（拼音 A→Z / Z→A）、大小（题目总字数）/ 数量（题目数）/ 创建时间 升序或降序排列分类（分类行变高后文字略大，但不大于分组标题）。排序<b>只作用于所选范围的最外层同级</b>：默认只排最顶层分类，不会递归改掉更深层顺序；也可在「排序范围」下拉里选择某个分类/文件夹，只排它<b>直属的下一层</b>，更深层仍保持原顺序（依此类推，每个文件夹只影响自己那一层）。<b>所有「⇅ 排序」统一同一套弹窗与排序方式</b>：分类练习、错题/收藏列表、题目管理共用同一套「排序范围 + 排序方式」（名称 A→Z / Z→A、大小 大→小 / 小→大、数量 多→少 / 少→多、创建时间 新→旧 / 旧→新；收藏列表另有收藏时间），练习历史也用同一套排序方式（大小按用时、数量按题数、创建时间按完成时间）；凡是带层级的列表都只排所选范围的直属同级，更深层保持原顺序。点任意分类或「⚙️ 自定义刷题」进入设置：可选<b>做题模式</b>（看题选答案/自评）或<b>背题模式</b>（直接看答案自评记得/忘了）、<b>出题年份</b>（不限/近3年/近5年/近10年）、<b>难度区间</b>（双滑块，数字 1–10 级，10 最难）、<b>每组题数</b>（预设 10/15/20/25/30，也可在最右侧输入框<b>自定义 1–999</b> 任意题数，输入后高亮显示自定义值）。<b>所有刷题入口统一设置</b>：分类练习、⚙️ 自定义刷题、随机练习、错题重练、收藏练习、错题报告推荐复习、成绩页「再练一组」都打开同一套设置弹窗，均可选择<b>练习顺序</b>——🎲 乱序（随机打乱）/ 📋 顺序（按题库原顺序）/ 🔍 关键词（只复习含关键词的题，多个词空格分隔）；做题模式与背题模式已合并到同一行紧凑显示，年份与难度滑块也压到同一行，整体留白更少。<b>关键词搜索会记住历史</b>：选「关键词」后输入框下方列出最近搜过的词，点一下即填入，「清除」可清空；输入关键词后下方会<b>实时列出所有匹配的题目</b>（序号 + 题干摘要），列表<b>每项压缩为紧凑单行、减少留白，超出高度仍可在列表内上下滑动</b>，点任意一道即<b>从该题开始练习</b>，题库搜索页也有同样的历史区。分类练习的每个文件夹行右侧新增<b>「展开题目列表」（▾/▸）</b>：点开后按顺序列出该分类的题目序号、题干摘要与已答/未答标记，点任意一道即<b>从该题开始顺序练习</b>。设置会记住，下次直接沿用。<br><b>练习进度会保存</b>：练习中点返回退出时弹出「当前进度会保存，回首页点『继续上次练习』可接着做」，确定后保存当前题号、已答记录与对错；每答一题、翻题都会自动落盘，刷新/关闭页面也不丢。回到刷题中心首页顶部会出现「▶️ 继续上次练习（第 x / y 题 · 已答 n 道 · 做题/背题模式）」与「清除」按钮，点继续从上次停下的题接着答；完成整组练习后自动清除进度。<b>直接翻题与交卷提示</b>：答题界面底部始终有「← 上一题 / 下一题 →」（做题模式未作答、已作答、背题模式都可直接按，无需先作答；已答过的题回去会显示当时的结果与解析），顶部也有「📮 交卷」按钮，最后一题的「下一题」会变成「📮 交卷」；交卷时若还有未作答的题，会弹出「交卷前请确认」列出所有未作答题号（如「第 2、5、8 题」），点题号可直接跳去补答，也可「去补答」或「仍然交卷」。<br><b>🔍 搜索题库</b>：快捷入口（首页默认展开）第一项（共 9 项）打开题库搜索页，可搜索<b>题库里的任何文字内容</b>——题干（含富文本文字）、选项、正确答案、解析、考点、题目来源、分类完整路径、题型/年份/日期/难度；多个关键词用空格分隔（全部命中），结果高亮关键词并显示命中的字段片段（如「解析：…」「选项：…」）、所属分类、错/对次数与收藏时间；点任意结果直接开始该题单题练习。搜索框下方有<b>「🕘 历史」区</b>：自动记住最近搜过的词，点词即重新搜索，「清除」可一键清空。侧边栏顶部的 🔍 搜索仍只搜卡片与文件夹，两者互不影响。</div>
    <div style="margin-bottom: 8px;"><b>👉 答题与解析：</b><br>做题模式逐题作答，答完把对错、用时、你的答案、正确答案与全站正确率（录入时填写）压缩在同一行显示（答案卡更矮更紧凑，窄屏自动换行）；只要题目有解析，结果下方就会显示「💡 解析」（以及考点、题目来源），背题模式同样显示「📖 参考答案」+「💡 解析」（卡片题的参考答案就是卡片解释）；做题模式下的简答题/填空题/卡片题与选择题流程一致：先只看题，点底部导航行最前面（「← 上一题」左侧）的「👀 查看答案」后才显示参考答案与解析，再自评「没答对 / 答对了」。答题页为极限紧凑排版（<b>题型标签放在顶部进度行「1 / 9」后面</b>、自评提示并入答案卡标题行、操作按钮去掉 44px 最小高度压到文字高度，题干/解析/考点卡片间距与内边距都已收紧）。右上角 ⭐ 收藏题目。<b>做题时可以标注题干 / 材料、写本题草稿</b>：<b>草稿直接在答题页底部输入</b>：底部导航行下方有内联的「📝 本题草稿」区，点进去即可打字，<b>输入自动保存</b>（无需弹窗）；草稿输入框<b>固定只占四行高度</b>（超出在框内滚动），把剩余空间尽量留给上方的材料区（材料区可显示更高），答题页下方不再有大片留白；点「📝 写草稿」按钮会跳到该草稿区，顶部的「⤢ 完整工具（画笔/图片）」可打开完整草稿面板使用画笔、橡皮擦与导入图片。标注面板仍从题干卡右上角「✏️ 标注」打开。标注与草稿（含底部内联草稿）共用同一套顶部工具——字号 / 行距 / 对齐 / <b>✦ 智能（主题）</b> / <b>☑️ 智能选择（全选 / 按句 / 按字数）</b> / 加粗 / 斜体 / 下划线 / 文字颜色 / 背景高亮 / 插入符号 / <b>↶ 撤销 / ↷ 重做</b> / <b>清格式</b>（<b>不含</b>搜替、链接、复制 / 粘贴 / 剪切、格式刷、引用 / 挖空 / 公式、清空全文）；撤销 / 重做基于内容快照历史栈，文字输入停顿、格式操作、画笔 / 橡皮擦 / 清空笔迹都会记一步，可逐条回退 / 重做。先选中文字再点工具即可应用（工具会记住选区）。<b>背景高亮 / 文字颜色等面板弹出后，点面板外面的任意位置（含编辑区、其它区域）面板会自动收起</b>。标注 / 草稿均加 <b>🖌 画笔</b>（粗细 − / + 调节（按钮已调小），<b>默认 2</b>、范围 1–40，预设色<b>沿用「背景高亮」面板同款</b>（粉红 / 深蓝黑 / 青 / 深青 + 斜纹透明），方形色块；点「🎨 画笔颜色」打开与文字颜色同款面板，含 <b>⭐ 收藏 / 自定义 / 管理 / 取消</b> 与 <b>⇩ 内联</b> 切换，色块长按可拖动排序，收藏色与管理弹窗共用同一套颜色库）与 <b>🧽 橡皮擦</b>（粗细 − / + 调节，<b>默认 7（比画笔大 5）</b>、范围 1–80，圆形 / 方形；选中后按钮会高亮、下方显示橡皮专属的粗细与形状选项，触屏按线段擦除、擦得更干净；<b>已去掉框选范围擦除</b>）；<b>笔迹跟随文本</b>：内容滚动时笔迹会跟着文字一起移动，不会与文本错位；<b>材料内的笔迹按材料块锚定</b>，材料滚动时笔迹跟着材料文字走，不会被画布留在原位。标注面板里的材料区会尽量占据剩余高度，减少下方空白。<b>材料与题目分开滚动</b>：题干上方的材料区块可独立滚动，滑动材料时题目保持固定、不跟着材料一起滚；启用画笔 / 橡皮后仍可用鼠标滚轮、材料右侧的 <b>⇅</b> 滑动手柄，或在材料上触屏纵向拖动手势滚动材料，不必先退出画笔。「清空笔迹」有二次确认，「清除标注 / 草稿」清空整条记录。草稿面板与底部内联草稿都支持「🖼 导入图片」：插入后点一下图片即可选中，出现与卡片编辑页同款的<b>控制框与工具条</b>（8 向缩放、拖动、↺ 重置、置顶 / 置底、📐 尺寸、🗑 移除），并能直接用画笔在图片上画线；演算 / 摘抄后<b>在答案区与参考答案同屏对照</b>（答案卡里显示「📝 我的草稿」，可点「编辑」）。标注 / 草稿只保存在本机、不修改题目本体，翻题 / 刷新 / 错题重练后仍在，练习页会在题干上方叠加笔迹；<b>导出题本 / 错题 / 收藏时可在弹窗勾选「带本机标注 / 草稿」</b>把标记一起导出（<b>默认勾选</b>，笔迹以条数说明）。全部答完进入成绩页，可逐题回顾、再练一组。</div>
    <div style="margin-bottom: 8px;"><b>👉 错题 / 收藏 / 历史 / 导出：</b><br>成绩页把图标、标题、得分、正确率与答对/答错/题数统计并到同一行，逐题回顾与底部按钮均收紧；「❗ 我的错题」「⭐ 我的收藏」顶部统计/总数与「导出错题 / 导出收藏」「错题重练 / 收藏练习」按钮同一行，错题与收藏内容按分类层级分组显示（手动题按分类树、卡片题按卡片文件夹树，与首页同一棵树）：文件夹行带 ▾/▸ 可点开/收起（默认展开），题目缩进归属于其分类，并在行内标出完整分类路径（如「12 / 123」）、错/对次数与<b>时间（精确到时分秒）</b>——已收藏的显示<b>「收藏于 YYYY-MM-DD HH:mm:ss」</b>；错题本里未收藏的题目显示<b>「答错于 YYYY-MM-DD HH:mm:ss」</b>（最近答错时间，老数据从作答记录回溯）；错题行右侧还有「移出」按钮可手动移出错题本。列表顶部有「⇅ 排序」（与分类练习同一套弹窗）：可选「排序范围」（默认最外层，只排该范围的直属分类与直属题目，更深层保持原顺序），再按名称（拼音 A→Z / Z→A）、大小（题干+选项+答案+解析字数）、数量（作答次数）、创建时间（收藏页另有收藏时间）升序或降序排列；错题本顶部另有「⚙️ 移除方式」可切换错题移除方式（见下方）。「🕘 练习历史」顶部记录数、「⇅ 排序」、「导出历史」与「清空记录」同一行，每条记录单行显示模式、时间、正确率、用时与得分（窄屏自动换行）；练习历史支持按大小（练习用时）、数量（题数）、创建时间（完成时间）升序或降序排列（同一套排序弹窗样式）。「📝 题目管理」顶部也有「⇅ 排序」（同一套弹窗，带排序范围）：默认只排最外层顶层分类，选了某个分类就排它的直属子分类与直属题目；分类行按名称/大小（分类内全部子孙题目总字数）/数量（题目数）/创建时间（分类或其中题目的最新创建时间），题目按名称/大小/数量/创建时间升序或降序排列。<b>导出题本</b>：「📝 题目管理」顶部「📤 导出题本」打开导出弹窗——① <b>导出内容</b>：按分类树勾选要导出的题目，层级列表与「文件夹后面」列表同样式：默认收起只留第一层文件夹（来源行展开，文件夹行收起），点行首 ▸/▾ 展开/收起子分类并列出该文件夹的直属题目（只读：题型小标签 + 题干）；唯一区别是这里的分类勾选保留父子联动（勾父级全选/取消全部子孙题目，部分选中显示半选；手动题走分类树、卡片题走卡片文件夹树），附「全选 / 全不选」与已选数量；② <b>导出格式</b>：PDF（A4 排版，按分类完整路径分组，含题型/难度/年份/收藏/对错次数、选项、答案、解析、考点、来源）或 Markdown；③ <b>答案与解析位置</b>：「每题后面」（紧跟每道题）、「文件夹后面」（列表与「导出内容」联动：只列出导出内容中已勾选的分类与题目，数量也只统计已勾选项；默认收起只显示第一层文件夹，点左侧箭头 ▸ 展开子文件夹及直属题目；顶层文件夹默认勾选为一个区域——先列出它及所有子文件夹中已勾选的全部题目，再统一列出这些题目的答案与解析；父子文件夹不能同时勾选（勾选子文件夹会自动取消其上级，并把与其同级的文件夹一起勾上；勾选上级会取消其子孙；「全选」只勾选顶层文件夹，每个顶层区域已覆盖整棵子树）；未勾选文件夹的题目答案统一放到文末「其余题目」）、「全部题目后」（统一放在所有题目之后）；④ <b>导出位置</b>：「📁 选择文件夹」可指定保存目录（浏览器支持时），未指定则导出时可另选路径或使用默认下载目录。弹窗底部另有<b>「👁 预览 / 编辑」</b>按钮：点开后按当前选项生成题本预览，可<b>直接用与卡片编辑页同款的富文本工具栏</b>（样式 / 加粗 / 斜体 / 下划线 / 删除线 / 字体色 / 背景高亮 / 对齐 / 撤销重做 / 清格式 / 智能 / 紧凑 / 段落 / 字号等）修改文字与排版，「💾 保存并返回」后<b>导出 PDF 即按编辑后的内容生成</b>（「↺ 恢复默认预览」可放弃修改重新生成）；答案区排版也已优化（去掉刺眼浅蓝块、解析与来源分行、避免答案跨页断裂）；<b>长材料块可自然跨页</b>，不再因整题"不可分页"而在页末被裁掉末尾内容。改动导出内容 / 格式 / 答案位置 / 带标注等选项后，已编辑的预览会自动失效并重新生成。错题页「📤 导出错题」、收藏页「📤 导出收藏」使用同一弹窗；历史页「📤 导出历史」导出 CSV 表格（序号/完成时间/模式/题数/答对/答错/正确率/用时）。数据导出弹窗的「数据模块」新增「🎯 刷题中心（题目/分类/记录）」，勾选后 ZIP / JSON 备份会带上题目、共享材料、分类、收藏（含收藏时间）、掌握度、作答记录、练习会话、出题设置、未完成练习进度、上次整理错题时间、自定义题型与题型顺序、批量录入字段顺序、搜索历史，以及<b>本机标注与草稿</b>；导入时安全合并（题目/分类/记录/题型按 id 合并，收藏与搜索历史取并集，掌握度保留较新，标注 / 草稿按题目 id 覆盖，设置覆盖同名字段，顺序类以备份为准），同名文件夹与题目不会重复；导入写入后会自动等卡片/文件夹落盘到 IndexedDB 再刷新，不会出现「提示合并成功、刷新后又变空」。<br>答错的题自动进「❗ 我的错题」，点单题可重练。<b>错题移除方式可设置</b>：在错题本顶部「⚙️ 移除方式」或「设置」页的「🎯 刷题中心」分区二选一——① <b>答对后自动移出</b>（默认）：订正答对即自动从错题本移除（答对时有提示，之后再次答错会重新回到错题本）；② <b>答对后仍保留（手动移出）</b>：答对后仍留在错题本，需在错题行点「移出」手动移除；之后再次答错会自动清除移出标记、重新回到错题本。两种方式下，错题重练、我的错题列表与「错题重练」抽题范围保持一致；「⭐ 我的收藏」可练收藏题，收藏页与错题页都支持左侧复选框勾选（题目行/分类行）与顶部批量操作条「全选 / 全不选 / 移出错题 / 收藏 / 删除题目 / 删除」等：<b>分类行勾选会联动其全部子孙分类的题目</b>（全选/部分选中半选/未选三态自动随子项变化，勾选子分类也会更新父分类状态），删除前有确认弹窗；「📝 题目管理」的题目行与分类行同样有复选框和批量条（全选/全不选/删除所选），分类勾选联动子分类及其中全部题目；「🕘 练习历史」每条记录可勾选，支持全选/全不选/删除所选记录（只删会话记录，不影响题目与错题统计）；「🔍 搜索题库」结果也可勾选，支持全选/全不选/收藏所选/删除所选（卡片题跳过，仅删除手动题）。删除的收藏、题目与分类都会进入回收站最上面的「刷题中心」分组，30 天内可恢复；<b>删除题目时会联动处理分类</b>：若某分类（含其子分类）下的题目被删空，分类本身也会一并删除，回收站里显示成<b>整个文件夹条目</b>而不是几十道题逐题平铺（父子类一起删空时合为一个文件夹；没删空的分类保留，其题目照常逐题进回收站）；题目管理页再次打开时也会自动把这种「被删空但残留」的分类收进回收站。文件夹条目带「▸ 内容(N)」——展开可看到被删的题目，支持勾选/批量恢复、批量彻底删除；恢复文件夹时题目本体、收藏、掌握度与作答记录一起回到原分类，彻底删除后不可恢复。整体删除的分类条目同样带「▸ 内容(N)」——展开可看到被删的子分类和移到未分类的题目，支持勾选/批量恢复、批量彻底删除，恢复子分类会连同其子孙和归属题目一起回填，彻底删除只清快照（题目仍留在未分类），分类恢复时归属题目重新归回，彻底删除后不可恢复；回收站里历史遗留的同分类散题会自动合并成文件夹条目显示；若回收站看不到该分组，多为离线缓存未更新，刷新一次即可）；「📊 错题报告」：「❗ 我的错题」顶部「📤 导出错题」前面的<b>「📊 错题报告」</b>按钮点开进入<b>错题数据报告</b>页，整体采用紧凑单行排版：顶部蓝色总览卡把返回箭头、标题、<b>总错题</b>、<b>顽固错题</b>（错 ≥3 次）与<b>距上次整理已过天数</b>并到同一行（手动移出或答对自动移出错题本时记为「整理」，没有记录显示 —）；下方可横向切换<b>分类标签</b>（题库顶层分类中有错题的分类，没有分类时按考点首段分组，另有「全部」）；「📊 难度分布」压成单行卡片：小圆环图（简单 ≥70%、一般 40%–70%、困难 <40%）与「简单 / 一般 / 困难」三档图例及各档题数尽量排在同一行（悬停图例可看完整正确率区间与占比，窄屏自动换行）；「👍 推荐整理 top5」按考点聚合当前分类的错题，每个考点一行列出名称、错题量、简单题占比与「去复习」按钮（按错题量多、简单题占比高排序取前 5），点「去复习」直接开始该考点错题练习。「📊 用户报告」把「学习概览」标题、生成时间与答题量/正确率/练习天数/练习组数/顽固错题/答题时长统计合并到同一流式行，趋势图卡片与无数据提示同步收紧留白，用趋势图展示近 10 组正确率并统计易错 Top5。</div>
    <div style="margin-top: 8px; color: var(--text-2); font-size: 12px;">提示：刷题中心的练习记录、收藏与掌握度独立存于本机（kg_quiz_*），与错题本（易错标记）是两套体系，互不影响。本页正文（含 5.5 各条）里的图标已与紧随其后的文字绑定，不会再在「📷 拍照」「🖼 导入图片」这类图标与文字之间断行。</div>
    </div>
  `));

  container.appendChild(createSection('⏰ 6. 倒计时与侧边栏配置', `
    <div style="margin-bottom: 8px;"><b>👉 多考试倒计时：</b><br>去「考试倒计时」页面添加多个目标。在列表里勾选「侧边栏显示」才会出现在侧边栏上。支持批量管理。</div>
    <div style="margin-bottom: 8px;"><b>👉 界面个性化：</b><br>去「设置」的「外观与侧边栏」中，可自由选择“错题本”和“倒计时”在侧边栏的显示位置（顶部/中部/底部），以及倒计时的字体大小。「设置」里的「🧩 自定义顶栏快捷按钮」可自由勾选要显示在顶栏的快捷按钮，其中包括 📥 导入 PDF、🎯 刷题中心、📑 查看/插入大纲、📦 批量新建、📁 新建文件夹、➕ 新建卡片（默认全部勾选，勾选后直接显示在顶栏，和悬浮球里的功能一致；这 6 个同功能按钮在顶栏里也用右下角同款的彩色圆形图标，大小已缩到与同行普通图标一致，并固定在顶栏最前面）；「📁 资源总览」默认收起（需要时可在设置里重新勾选）；右下角悬浮球按钮始终常驻显示，不再需要开关。</div>
  `));

  container.appendChild(createSection('☁️ 7. 存储容量、数据安全与云同步', `
    <div style="margin-bottom: 8px;"><b>👉 存储限制（额度由浏览器按设备分配）：</b><br>网页不能自行设定或调高配额——浏览器先按设备算出总额度，再分给本站。桌面 Chrome/Edge 通常可用磁盘的约 60%，额度会随硬盘大小变化；手机/平板由系统封顶，普通网页模式常被限制在几 GB，装成 PWA 并“添加到主屏幕”会宽松一些但仍受系统约束。另外权限申请只是防止浏览器自动清理数据，并不会增加额度。</div>
    <div style="margin-bottom: 8px; background: rgba(46,204,113,.12); border: 1px solid var(--success); border-radius: 8px; padding: 10px 12px; line-height: 1.8;"><b style="color: var(--success);">💾 存储不够用？去「设置 → 存储用量与瘦身」扩容（推荐）</b><br><b>操作路径：Chrome/Edge →「设置 → 存储用量与瘦身」→ 点「绑定本地文件夹」</b>，之后新导入的 PDF 会写成真实文件，<b>卡片数据会自动同步一份「卡片数据.json」到同一个文件夹</b>；整个文件夹拷走即可迁移/备份全部资料，上限就是磁盘剩余空间，浏览器额度不再增长。<br><b>⚠️ 刷新后要再确认一次：</b>文件系统权限是会话级的，浏览器刷新/重开后一定退回待确认状态——这是浏览器规定，不是故障。此时<b>点页面任意地方就会自动重新申请</b>，也会弹一条提醒带「立即恢复」按钮；设置页文件夹框会显示黄字「待授权」，点「重新授权」同样可恢复，卡片本身从不丢失。换设备后点「恢复卡片」可从 JSON 一键写回。<br><b>支持范围：</b>桌面 Chrome/Edge 86+、安卓平板 Chrome 132+/三星浏览器 29+（均需 HTTPS）；iPad（Safari 等 iOS 浏览器）不支持，会自动回落到浏览器额度，功能不受影响。<br>手机/iPad 请定期用「导出数据」存网盘并清理本地空间。</div>
    <div style="margin-bottom: 8px;"><b>👉 一键瘦身：</b><br>去设置页点击「🧹 一键清理废弃图片」，系统会物理删除无关联的孤儿图片和 PDF。</div>
    <div style="margin-bottom: 8px;"><b>👉 WebDAV 云同步：</b><br>设置页最下方填入坚果云账号。上传前自动生成“安全快照”，下载前支持恢复。</div>
    <div style="margin-bottom: 8px;"><b>👉 多标签页防冲突：</b><br>多标签页打开系统会亮红条警告，防止数据覆盖。每日首次打开会自动生成快照。</div>
    <div style="margin-bottom: 8px;"><b>👉 「导出数据」ZIP 里到底装了什么（v14 起）：</b><br>
      数据：文件夹结构、卡片、<b>自定义大纲层级</b>、PDF 大纲与书签、标签、速记、系统设置；勾选「🎯 刷题中心」模块时还包括题目、分类、收藏、掌握度、作答记录、练习会话、出题设置、进度、自定义题型/顺序、批量字段顺序、搜索历史、<b>本机标注与草稿</b>；<br>
      文件：图片与笔迹（<code>images/</code>）、<b>PDF 本体（<code>pdfs/</code>）</b>、其他附件（<code>files/</code>）；<br>
      <b>各类文件统一按资料库文件夹树归档</b>：<code>images/文件夹名/…/原图/</code> 与 <code>images/文件夹名/…/标注后图/</code>（笔迹层 <code>_stroke</code> / <code>_paperstroke</code> 也放在「标注后图」里）；<code>pdfs/文件夹名/…/原名.pdf</code>（不带 id 后缀）；<code>files/文件夹名/…/附件名_id.扩展名</code>。无归属的文件落在各自的 <code>未归类/</code> 下，同一目录重名自动加 <code> (1)</code>。<br>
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
      <span style="color:var(--text-2)">备份 ZIP 所需的打包组件（JSZip）已随应用自托管并预缓存，不再依赖外部 CDN；断网或 cdnjs 不通时也能正常「导入备份 / 导出数据」。</span><br>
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
    <div style="margin-bottom: 8px;"><b>👉 面板排序可拖动：</b><br>符号面板的符号格、色板颜色、收藏颜色/符号、断句/按句符号、智能选择标签、打乱符号格等列表，都可以<b>长按拖动调整顺序</b>（平板/手机触屏同样支持：手指按住约 0.3 秒后直接拖动），松手自动保存，下次打开保持你的顺序；<b>符号格在触屏上长按只用于拖动排序，不再误触发收藏</b>，收藏请用面板右上角「⭐ 收藏」或「⚙️ 管理」。</div>
  `));

  container.appendChild(createSection('🛠️ 13. 卡片的基本信息 - 全功能工具栏详解', `
    <div style="margin-bottom: 8px; color: var(--text-2);">在「文字解释」输入框上方，集成了极其强大的富文本编辑工具。从左到右依次为：</div>
    <div style="margin-bottom: 8px; color: var(--text-2);">卡片编辑页底部「删除该卡片」会移入回收站，删除后<b>退出编辑卡片页，回到进入时所在的文件夹</b>（从哪个章节点进来就回哪个章节，不会跳到别的章节），并<b>停在删除前卡片原来所在的列表位置，不会自动跳回顶部</b>；从文件夹页点卡片「✏️ 编辑」时会把当前章节带进编辑页。在文件夹页展开卡片后直接点卡片上的「🗑 删除」，删除后则<b>停留在当前文件夹</b>、不会跳到之前打开过的其他章节。</div>
    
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
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">U 文字修饰</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>超强排版利器！</b>提供单实线、双实线、波浪线、点状线、加粗线等多种样式。支持自定义线条颜色并收藏。<b>应用新线条时会自动清掉选区内旧的下划线/线条，红色划线不会再被原有黑线盖住；文字颜色与背景高亮保持不变。</b><b>内置“清除选中”功能：先划选被弄乱格式的文字，点此按钮一键拔除杂乱样式；<b>只作用于选中的那几个字</b>，相邻文字的下划线原样保留；只清线条修饰、保留文字颜色与背景，彩色下划线会被彻底去掉而不会残留成黑线。</b></td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🎨 色板</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">文字颜色与荧光笔高亮。支持收藏常用颜色。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">↶ ↷</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>撤销与重做。</b>自动保存文字内容、解释内容、背景/边框样式与光标位置的快照历史（最多 500 步、保留 3 天）；输入停顿约 0.8 秒自动合并为一步，粘贴、回车、清空、打乱、格式操作等会立即记录。撤销后再做新操作会截断重做分支。<b>表格 / 关系图的编辑也计入这同一条历史</b>：就地编辑时改单元格、插入/删除行列、合并拆分、改节点/连线/颜色/文字，每一步都会记进 ↶ / ↷，关掉工具浮层后仍可回退（浮层自带的撤销 / 重做也同步）。<b>新建卡片有独立历史</b>：粘贴后点撤销只会回到本卡片粘贴前的状态，不会把上一张卡片的内容撤回来。清空选中/全部、打乱等操作都可以用 ↶ 撤销。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🗑 清除格式</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;"><b>带红色叉号图标。</b>只清除选中文字的所有格式（变成无格式黑字）。旁边红色的垃圾桶是<b>“清空”</b>按钮：点击后会弹出选择框，可选<b>「清空选中」</b>（只删除当前选中的文字，未选中时会提示先选中要清空的文字）或<b>「清空全部」</b>（清空当前输入框的全部文字和样式）；选「清空全部」后还会弹出二次确认框，点<b>「清空」</b>才会执行，点「取消」则放弃。清空后可用工具栏的 <b>↶ 撤销</b> 恢复。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">🔗 链接</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">插入双向链接（长按正文链接可重置/删除/跳转）。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">右侧状态区</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">实时显示光标所在处的<b>字号、行距、对齐方式</b>，并显示你剪贴板当前的状态和字数。</td></tr>
        <tr><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px; text-align: center;">收起</td><td style="border: 1px solid rgba(0,0,0,.12); padding: 6px;">点击可把整排工具栏折叠起来，节省屏幕空间。</td></tr>
      </tbody>
    </table>
    <div style="margin-top: 8px; color: var(--danger); font-size: 12px; font-weight: bold;">💡 小提示：所有的格式操作，系统都会自动记住当前正在操作的是「内容区」还是「解释区」，绝对不会串台。</div>
    <div style="margin-top: 8px;"><b>👉 面板列表可拖动排序：</b><br>符号面板的符号格、文字/高亮色板、收藏颜色、收藏符号、断句/按句符号管理弹窗、智能选择标签、打乱符号面板等列表，都可以<b>长按拖动调整顺序</b>（平板/手机触屏同样支持：手指按住约 0.3 秒后直接拖动），松手后自动保存，下次打开保持你的顺序；符号格触屏长按不会误收藏（改用「⭐ 收藏」按钮）。</div>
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

    <div style="margin-bottom: 10px; color: var(--text-2);">从侧边栏点击「🗑 回收站」进入。所有被删除的文件夹、卡片（以及刷题中心删除的题目 / 分类 / 收藏，显示在最上面的「刷题中心」分组）都会先进这里，<b>默认保留 30 天</b>，过期后由系统自动清理。刚删错的东西第一时间来这里找回来。</div>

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
      <b>⇅ 排序</b>：支持 删除时间（最新 / 最旧优先）、名称（拼音 A-Z / Z-A）、大小（字数最多 / 最少优先）、数量（多 / 少优先，按展开内容/子项数）、创建时间（新 / 旧优先，无创建时间按删除时间），均可升序/降序。<br>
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
      <div style="margin-top:6px;line-height:1.95;">① 进入任意一个文件夹页面（大纲是文件夹页的功能）。<br>② 点顶部「查看/插入大纲」按钮，打开「📑 大纲管理」面板。<br>③ 点「+ 上级」新建顶层大纲；想放在某个大纲下面，先选中它再点「+ 子级」；平级则点「+ 同级」。<br>④ 输入大纲名称并确定。<br>⑤ 在弹出的选择器里先展开文件夹、点起始卡片作为「起点」。<br>⑥ 再点结尾卡片作为「终点」。<br>⑦ 到「📋 确认大纲包含范围」里勾选中间要包含的卡片（起终点已强制选中）→ 确认完成。<br>⑧ 以后想调整顺序：在文件夹页长按卡片拖动到新位置，松手即保存，大纲起止范围会自动跟着变。<br>⑨ 点顶部「☑ 批量」进入批量选择时，<b>大纲分组仍然显示且默认展开</b>，卡片照常可勾选；点大纲表头可随时<b>收起 / 展开</b>（批量内的折叠只是临时状态，不会改掉普通模式里记住的展开状态）。<br>⑩ 批量模式下，每个大纲表头右侧有<b>「全选 / 全不选」</b>小按钮，点一下就把<b>该大纲（含子大纲）内的所有卡片</b>一次性选中或取消，不影响其他大纲和游离卡片；顶部「全选 / 全不选」仍是整文件夹范围。<br>⑪ 用「➕ 新建卡片」录入的新卡片会<b>排在同文件夹所有卡片之后（即大纲之后）</b>，不会插到第一节大纲前面；想改变位置可在文件夹页长按拖动。</div>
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