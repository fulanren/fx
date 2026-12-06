// src/utils/richtext.js
// 富文本转换：HTML 真源 → Markdown / 纯文本 / 自包含 HTML
// 依赖探测：window.TurndownService（可选，没有走手写降级）、window.katex（有则渲染公式）
// 编辑器落库形态：explanation/content 均为 HTML 字符串（contentFormat/explanationFormat 默认 'html'）
//  - <span class="editor-link" data-link="[[type:id:name]]">name</span> → [[name]]（MD）/ 保留（HTML）
//  - <span class="math-node" data-latex="..."> → $latex$（若存在；落库一般已是 $latex$，走兜底）
//  - <img data-img-id="xxx"> → MD: ![](images/xxx.png)；HTML: 由调用方先 hydrateForExport

const LINK_RE = /\[\[(folder|point|img|pdf):([a-zA-Z0-9-]+):([^\]]+)\]\]/;

function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function stripHtml(html) {
    if (!html) return '';
    const div = document.createElement('div');
    div.innerHTML = html;
    return (div.textContent || div.innerText || '').replace(/\u00a0/g, ' ').trim();
}

// ---------- HTML → Markdown ----------
export function toMarkdown(html, format = 'html') {
    if (!html) return '';
    if (format === 'md') return html;
    if (format === 'text') return html;

    if (window.TurndownService) {
        const td = new window.TurndownService({
            headingStyle: 'atx', codeBlockStyle: 'fenced',
            bulletListMarker: '-', emDelimiter: '*', strongDelimiter: '**',
        });
        td.addRule('editorLink', {
            filter: node => node.nodeName === 'SPAN' && node.classList && node.classList.contains('editor-link'),
            replacement: (content, node) => {
                const raw = node.getAttribute('data-link') || '';
                const m = raw.match(LINK_RE);
                return m ? `[[${m[3]}]]` : content;
            }
        });
        td.addRule('mathNode', {
            filter: node => node.nodeName === 'SPAN' && node.classList && node.classList.contains('math-node'),
            replacement: (content, node) => `$${node.getAttribute('data-latex') || ''}$`
        });
        td.addRule('imgDataId', {
            filter: 'img',
            replacement: (content, node) => {
                const id = node.getAttribute('data-img-id');
                if (id) return `![](images/${id}.png)`;
                const src = node.getAttribute('src') || '';
                if (src.startsWith('data:')) return `![image](${src})`;
                if (src) return `![](${src})`;
                return '';
            }
        });
        return td.turndown(html);
    }

    // 降级：手写子集转换（不引库也能用）
    let s = html;
    s = s.replace(/<span[^>]*class="[^"]*editor-link[^"]*"[^>]*data-link="([^"]*)"[^>]*>([\s\S]*?)<\/span>/gi, (m, raw, inner) => {
        const mm = raw.match(LINK_RE);
        return mm ? `[[${mm[3]}]]` : inner;
    });
    s = s.replace(/<span[^>]*class="[^"]*math-node[^"]*"[^>]*data-latex="([^"]*)"[^>]*>[\s\S]*?<\/span>/gi, (m, latex) => `$${latex}$`);
    s = s.replace(/<img[^>]*data-img-id="([^"]+)"[^>]*>/gi, (m, id) => `![](images/${id}.png)`);
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|h[1-6]|li)>/gi, '\n\n');
    s = s.replace(/<li[^>]*>/gi, '- ');
    s = s.replace(/<h([1-6])[^>]*>/gi, (m, n) => '#'.repeat(Number(n)) + ' ');
    s = s.replace(/<(b|strong)[^>]*>/gi, '**').replace(/<\/(b|strong)>/gi, '**');
    s = s.replace(/<(i|em)[^>]*>/gi, '*').replace(/<\/(i|em)>/gi, '*');
    s = s.replace(/<u[^>]*>/gi, '').replace(/<\/u>/gi, '');
    s = s.replace(/<[^>]+>/g, '');
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim();
}

// ---------- HTML → 纯文本 ----------
export function toPlain(html, format = 'html') {
    if (!html) return '';
    if (format === 'text') return html;
    if (format === 'md') return html;
    return stripHtml(html);
}

// ---------- 任意格式 → 自包含 HTML ----------
export function toHtml(text, format = 'html') {
    if (!text) return '';
    if (format === 'text') return escapeHtml(text).replace(/\n/g, '<br>');
    if (format === 'md') {
        let s = escapeHtml(text);
        s = s.replace(/^###### (.*)$/gm, '<h6>$1</h6>')
            .replace(/^##### (.*)$/gm, '<h5>$1</h5>')
            .replace(/^#### (.*)$/gm, '<h4>$1</h4>')
            .replace(/^### (.*)$/gm, '<h3>$1</h3>')
            .replace(/^## (.*)$/gm, '<h2>$1</h2>')
            .replace(/^# (.*)$/gm, '<h1>$1</h1>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.+?)\*/g, '<em>$1</em>')
            .replace(/!\[(.*?)\]\((.*?)\)/g, '<img alt="$1" src="$2" style="max-width:100%">')
            .replace(/\[\[(.+?)\]\]/g, '<span class="editor-link">$1</span>')
            .replace(/\n/g, '<br>');
        return s;
    }
    // html：把 $latex$ 渲染成 KaTeX（有 katex 时）
    let s = text;
    if (window.katex && window.katex.renderToString) {
        s = s.replace(/(^|[^$])\$([^$\n]+?)\$(?!\$)/g, (m, pre, latex) => {
            try {
                const html = window.katex.renderToString(latex, { throwOnError: false, displayMode: false });
                return `${pre}<span class="katex-inline">${html}</span>`;
            } catch (_) { return m; }
        });
    }
    return s;
}

// ---------- 便捷封装 ----------
export function pointExplainToMarkdown(p) { return toMarkdown(p.explanation || '', p.explanationFormat || 'html'); }
export function pointExplainToPlain(p) { return toPlain(p.explanation || '', p.explanationFormat || 'html'); }
export function pointExplainToHtml(p) { return toHtml(p.explanation || '', p.explanationFormat || 'html'); }
export function pointContentToPlain(p) { return toPlain(p.content || '', p.contentFormat || 'html'); }