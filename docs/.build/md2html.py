#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""保真把本项目的两份 Markdown 文档转成符合 workbuddy-docx html_rules 的单文件 HTML。
内容一字不改，只做结构映射：封面 + 目录(nav.doc-toc) + 正文(语义 section)。
"""
import html
import re
import sys
import os

CSS = r"""
:root {
  --typography-fontFamily-body: "SimSun", "宋体", serif;
  --typography-fontFamily-heading: "SimHei", "黑体", "Microsoft YaHei", sans-serif;
  --typography-fontFamily-mono: "Consolas", "Courier New", monospace;
  --typography-fontSize-h1: 20pt;
  --typography-fontSize-h2: 15pt;
  --typography-fontSize-h3: 13pt;
  --typography-fontSize-body: 12pt;
  --typography-fontSize-small: 10.5pt;
  --typography-fontSize-cover: 30pt;
  --typography-fontSize-cover-sub: 14pt;
  --typography-lineHeight-body: 1.6;
  --typography-fontWeight-bold: 700;
  --typography-fontWeight-normal: 400;
  --layout-margin: 2.6cm;
  --layout-contentWidth: 15.6cm;
  --color-primary: #1565C0;
  --color-text: #212121;
  --color-muted: #616161;
  --color-border: #E0E0E0;
  --color-code-bg: #F2F4F7;
  --color-quote-bg: #EEF4FB;
  --color-th-bg: #E8EEF7;
  --fs-h1: var(--typography-fontSize-h1);
  --fs-h2: var(--typography-fontSize-h2);
  --fs-h3: var(--typography-fontSize-h3);
  --fs-body: var(--typography-fontSize-body);
  --fs-small: var(--typography-fontSize-small);
  --fs-cover: var(--typography-fontSize-cover);
  --fs-cover-sub: var(--typography-fontSize-cover-sub);
  --ff-heading: var(--typography-fontFamily-heading);
  --ff-body: var(--typography-fontFamily-body);
  --ff-mono: var(--typography-fontFamily-mono);
  --lh-body: var(--typography-lineHeight-body);
  --fw-bold: var(--typography-fontWeight-bold);
  --fw-normal: var(--typography-fontWeight-normal);
  --margin-page: var(--layout-margin);
  --page-content-width: var(--layout-contentWidth);
  --spacing-paragraph: 0.6em;
  --spacing-section: 1.4em;
  --spacing-block: 0.9em;
}
@page {
  margin: var(--margin-page);
  @bottom-center { content: "第 " counter(page) " 页"; }
}
@page cover { @bottom-center { content: none; } }
section[role="cover"] { page: cover; }
body {
  max-width: var(--page-content-width);
  margin-left: auto;
  margin-right: auto;
  font-family: var(--ff-body);
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  color: var(--color-text);
}
h1, h2, h3 { font-family: var(--ff-heading); font-weight: var(--fw-bold); color: var(--color-primary); }
h1 { font-size: var(--fs-h1); margin-top: var(--spacing-section); margin-bottom: var(--spacing-block); }
h2 { font-size: var(--fs-h2); margin-top: var(--spacing-block); margin-bottom: var(--spacing-paragraph); }
h3 { font-size: var(--fs-h3); margin-top: var(--spacing-block); margin-bottom: var(--spacing-paragraph); }
p { font-family: var(--ff-body); font-size: var(--fs-body); line-height: var(--lh-body); text-indent: 2em; margin: var(--spacing-paragraph) 0; }
.cover-title { font-family: var(--ff-heading); font-size: var(--fs-cover); font-weight: var(--fw-bold); color: var(--color-primary); text-align: center; text-indent: 0; margin-top: 5cm; }
.cover-sub { font-family: var(--ff-body); font-size: var(--fs-cover-sub); color: var(--color-muted); text-align: center; text-indent: 0; margin: var(--spacing-block) 0; }
.cover-meta { font-family: var(--ff-body); font-size: var(--fs-body); color: var(--color-muted); text-align: center; text-indent: 0; line-height: 2; }
.toc-title { font-family: var(--ff-heading); font-size: var(--fs-h1); font-weight: var(--fw-bold); color: var(--color-primary); text-align: center; text-indent: 0; margin-bottom: var(--spacing-section); }
.toc-list, .toc-list ol, .toc-list ul { list-style: none; }
.toc-list { font-family: var(--ff-body); font-size: var(--fs-body); line-height: 1.9; }
.toc-list li { text-indent: 0; }
.toc-list ol { margin-left: 1.5em; }
.toc-list a { color: var(--color-text); text-decoration: none; }
blockquote { border-left: 3px solid var(--color-primary); background: var(--color-quote-bg); padding: var(--spacing-paragraph); margin: var(--spacing-block) 0; }
blockquote p { text-indent: 0; margin: 0; color: var(--color-muted); }
pre { font-family: var(--ff-mono); font-size: var(--fs-small); background: var(--color-code-bg); padding: var(--spacing-paragraph); line-height: 1.4; white-space: pre-wrap; margin: var(--spacing-block) 0; }
code { font-family: var(--ff-mono); font-size: var(--fs-small); background: var(--color-code-bg); }
p code, li code, td code, h1 code, h2 code, h3 code { padding: 0 2px; }
ul, ol { font-family: var(--ff-body); font-size: var(--fs-body); line-height: var(--lh-body); margin: var(--spacing-paragraph) 0; padding-left: 2em; }
li { text-indent: 0; margin: 2px 0; }
table { border-collapse: collapse; width: 100%; margin: var(--spacing-block) 0; font-family: var(--ff-body); font-size: var(--fs-small); }
th, td { border: 1px solid var(--color-border); padding: 5px 7px; text-align: left; vertical-align: top; }
th { background: var(--color-th-bg); font-weight: var(--fw-bold); color: var(--color-text); }
td p { text-indent: 0; margin: 0; font-size: var(--fs-small); }
.note { font-family: var(--ff-body); font-size: var(--fs-small); color: var(--color-muted); text-indent: 0; }
"""


def inline(text):
    """行内：加粗、行内代码。先代码占位再转义，避免代码内标记被处理。"""
    holds = []

    def stash(m):
        holds.append('<code>' + html.escape(m.group(1)) + '</code>')
        return '\x00%d\x00' % (len(holds) - 1)

    text = re.sub(r'`([^`]+)`', stash, text)
    # 转义其余文本中的尖括号（保留 & 由 html.escape 处理）
    text = text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    text = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', text)
    for i, v in enumerate(holds):
        text = text.replace('\x00%d\x00' % i, v)
    return text


def slug(i):
    return 'sec-%d' % i


def convert(md_path, title_hint=None):
    lines = open(md_path, encoding='utf-8').read().split('\n')
    cover_title = ''
    meta_lines = []
    headings = []  # (level, text, id)
    body = []
    i = 0
    n = len(lines)
    hcounter = 0

    # 第一遍：抽取 # 文档标题与紧随的 > 元信息（放封面）；其余进正文
    while i < n and lines[i].strip() == '':
        i += 1
    if i < n and lines[i].startswith('# '):
        cover_title = lines[i][2:].strip()
        i += 1
        while i < n:
            s = lines[i].strip()
            if s == '':
                i += 1
                continue
            if s.startswith('> '):
                meta_lines.append(s[2:].strip())
                i += 1
            elif s == '---':
                i += 1
                break
            else:
                break

    while i < n:
        line = lines[i]
        s = line.strip()

        # 空行
        if s == '':
            i += 1
            continue

        # 分隔线——忽略（html_rules 禁止装饰性 hr）
        if re.fullmatch(r'-{3,}', s):
            i += 1
            continue

        # 代码块
        if s.startswith('```'):
            i += 1
            block = []
            while i < n and not lines[i].strip().startswith('```'):
                block.append(html.escape(lines[i]))
                i += 1
            i += 1  # 跳过结束 ```
            body.append('<pre>' + '\n'.join(block) + '</pre>')
            continue

        # 标题 ## -> h1, ### -> h2, #### -> h3
        mh = re.match(r'^(#{2,4})\s+(.*)$', s)
        if mh:
            level = len(mh.group(1)) - 1  # ## -> 1
            text = mh.group(2).strip()
            hcounter += 1
            sid = slug(hcounter)
            headings.append((level, text, sid))
            body.append('<h%d id="%s">%s</h%d>' % (level, sid, inline(text), level))
            i += 1
            continue

        # 表格
        if s.startswith('|') and i + 1 < n and re.match(r'^\s*\|[\s:\-|]+\|\s*$', lines[i + 1]):
            header = [c.strip() for c in s.strip('|').split('|')]
            i += 2  # 跳过表头与分隔行
            rows = []
            while i < n and lines[i].strip().startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            t = ['<table><thead><tr>']
            for c in header:
                t.append('<th>%s</th>' % inline(c))
            t.append('</tr></thead><tbody>')
            for r in rows:
                t.append('<tr>')
                for c in r:
                    t.append('<td>%s</td>' % inline(c))
                t.append('</tr>')
            t.append('</tbody></table>')
            body.append(''.join(t))
            continue

        # 引用块
        if s.startswith('> '):
            q = []
            while i < n and lines[i].strip().startswith('> '):
                q.append('<p>%s</p>' % inline(lines[i].strip()[2:].strip()))
                i += 1
            body.append('<blockquote>%s</blockquote>' % ''.join(q))
            continue

        # 无序列表
        if re.match(r'^[-*]\s+', s):
            items = []
            while i < n and re.match(r'^\s*[-*]\s+', lines[i]):
                items.append('<li>%s</li>' % inline(re.sub(r'^\s*[-*]\s+', '', lines[i])))
                i += 1
            body.append('<ul>%s</ul>' % ''.join(items))
            continue

        # 有序列表
        if re.match(r'^\d+\.\s+', s):
            items = []
            while i < n and re.match(r'^\s*\d+\.\s+', lines[i]):
                items.append('<li>%s</li>' % inline(re.sub(r'^\s*\d+\.\s+', '', lines[i])))
                i += 1
            body.append('<ol>%s</ol>' % ''.join(items))
            continue

        # 普通段落——合并连续行
        para = [s]
        i += 1
        while i < n:
            t = lines[i].strip()
            if t == '' or t.startswith('#') or t.startswith('|') or t.startswith('> '):
                break
            if re.match(r'^\s*[-*]\s+', lines[i]) or re.match(r'^\s*\d+\.\s+', lines[i]):
                break
            if t.startswith('```') or re.fullmatch(r'-{3,}', t):
                break
            para.append(t)
            i += 1
        body.append('<p>%s</p>' % inline(' '.join(para)))

    # 目录
    toc = ['<nav class="doc-toc" aria-label="文档目录">',
           '<p class="toc-title">目录</p>', '<ol class="toc-list">']
    open_level = 0
    for level, text, sid in headings:
        if level == 1:
            if open_level:
                toc.append('</ol></li>')
                open_level = 0
            toc.append('<li><a href="#%s">%s</a>' % (sid, inline(text)))
            open_level = 1
        else:
            if not open_level:
                toc.append('<ol>')
                open_level = 2
            else:
                toc.append('<ol>')
            toc.append('<li><a href="#%s">%s</a></li>' % (sid, inline(text)))
            toc.append('</ol>')
    if open_level:
        toc.append('</li>')
    toc.append('</ol></nav>')

    cover = ['<section role="cover">',
             '<p class="cover-title">%s</p>' % inline(cover_title or title_hint or '文档'),
             '<p class="cover-sub">资料复习系统 · 项目文档</p>']
    if meta_lines:
        cover.append('<p class="cover-meta">%s</p>' % '<br>'.join(inline(m) for m in meta_lines))
    cover.append('</section>')

    cover2 = ['<section role="cover">'] + toc + ['</section>']

    content = ['<section role="body" data-page-restart="1" data-margin-top="2.6cm" data-margin-bottom="2.6cm" data-margin-left="2.6cm" data-margin-right="2.6cm">']
    content += body
    # 末节禁止以 div 收尾；末尾为 table/pre/ul/ol/p/h 均可。确保至少有一个 p 垫底
    content.append('<p class="note">— 文档结束 —</p>')
    content.append('</section>')

    doc = '''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="docx-page-size" content="A4">
<title>%s</title>
<style>%s</style>
</head>
<body>
%s
%s
%s
</body>
</html>
''' % (html.escape(cover_title or title_hint or '文档'), CSS,
       '\n'.join(cover), '\n'.join(cover2), '\n'.join(content))
    return doc


if __name__ == '__main__':
    src, dst = sys.argv[1], sys.argv[2]
    out = convert(src)
    with open(dst, 'w', encoding='utf-8') as f:
        f.write(out)
    print('written', dst, len(out), 'chars')
