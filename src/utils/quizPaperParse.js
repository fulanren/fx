// src/utils/quizPaperParse.js
// 把试卷 / 文档 / OCR 得到的文字解析成题目（纯函数，不依赖 DOM 与存储）。
// 支持四种答案布局：
//   none    文件里没有答案
//   each    一题对应一答案（题干/选项后紧跟「答案：A」等，或底部按题号逐题列出）
//   section 一章 / 一节对应一答案（按章节标题分组，组内共用答案或按组内题号/顺序对应）
//   bottom  答案统一放在所有题干之后（题号、1-5 区间、连续字母等）
// 另外支持 Excel/CSV：按表头把一行映射成一道题，再交给同一套文本解析。

const SECTION_HEAD_RE = /^(?:第\s*[一二三四五六七八九十百千0-9]+\s*[章节部分篇单元课]|[一二三四五六七八九十]+\s*[、.．]\s*\S|[（(]\s*[一二三四五六七八九十]+\s*[)）]\s*\S|(?:Section|Part|Chapter)\s+[0-9IVX]+|\d{1,2}\s*[、.．]\s*(?:单项|多项|选择|判断|填空|简答|论述|分析|问答|单选|多选|综合))/i;
const ANSWER_HEAD_RE = /^(?:【\s*)?(?:参考答案(?:及|与)?解析?|参考答案|答案(?:及|与)解析|答案部分|标准答案|答案汇总|答案专区)\s*(?:】)?\s*[:：]?\s*$/;
const PLAIN_ANSWER_HEAD_RE = /^(?:【\s*答案\s*】|答案)\s*[:：]?\s*$/;
const ANSWER_MARK_RE = /(?:【\s*(?:参考答案|正确答案|标准答案|答案)\s*】|\[\s*(?:参考答案|正确答案|标准答案|答案)\s*\]|(?:参考|正确|标准)?答案\s*[:：])/g;
const ANALYSIS_MARK_RE = /(?:【\s*(?:答案解析|解析|分析)\s*】|\[\s*(?:答案解析|解析|分析)\s*\]|(?:答案解析|解析|分析)\s*[:：])/g;
// 统计类标记（正确率 / 易错项等）不参与答案解析
const STATS_MARK_RE = /(?:[【\[]\s*(?:全站|全网)?(?:正确率|错误率|答题率|易错率|易错项|作答次数|做题人数|难度)\s*[】\]]?\s*[:：]?\s*[0-9]+(?:\.[0-9]+)?%?|(?:全站|全网)?(?:正确率|错误率|易错率)\s*[:：]\s*[0-9]+(?:\.[0-9]+)?%?)/g;
const META_LINE_RE = /^(题型|分类|文件夹|考点|知识点|年份|地区|考区|日期|来源|出处|难度|正确率)\s*[:：]\s*(.*)$/;
const TYPE_HINT_PREFIX_RE = /^\s*[【\[（(]\s*(单选|多选|判断|填空|简答|单项选择|多项选择|单项选择题|多项选择题|判断题|填空题|简答题)\s*[】\]）)]\s*/;

const isPageNoise = (s) => /^(?:[-—－]?\s*\d{1,4}\s*[-—－]?|第\s*\d+\s*页(?:\s*[,，]?\s*共\s*\d+\s*页)?|\d+\s*\/\s*\d+)$/.test(s);

function cleanSpace(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}
function stripStatsNoise(s) {
  return String(s == null ? '' : s).replace(STATS_MARK_RE, '');
}
/** 解析百分比数值（如「59%」→ 59）；不合法返回 null */
function parseRateNumber(raw) {
  const m = String(raw == null ? '' : raw).match(/(\d+(?:\.\d+)?)\s*%?/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return isFinite(n) && n >= 0 && n <= 100 ? n : null;
}
/** 从「【正确率】59%」等文本提取正确率数值 */
function extractRateMeta(text) {
  const s = String(text || '');
  const re = /(?:[【\[]\s*(?:全站|全网)?\s*正确率\s*[】\]]|(?:全站|全网)?\s*正确率)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%?/;
  const m = s.match(re);
  return m ? parseRateNumber(m[1]) : null;
}
/** 把统计标记转换成可随条目保留的临时 token，避免逐条统计信息丢失 */
function markStatsRateTokens(s) {
  return String(s == null ? '' : s).replace(STATS_MARK_RE, (m0) => {
    const r = extractRateMeta(m0);
    return r != null ? ` \u0001R${r}\u0001 ` : ' ';
  });
}
function takeRateTokens(s) {
  let rate = null;
  const text = String(s == null ? '' : s).replace(/\u0001R(\d+(?:\.\d+)?)\u0001/g, (_, v) => {
    if (rate == null) rate = parseRateNumber(v);
    return ' ';
  }).replace(/[ \t]+/g, ' ').trim();
  return { text, rate };
}
/** 题首的年份/地区标注：（2021 多省）（2022 深圳） */
function extractYearFromAnnotation(text) {
  const m = String(text || '').match(/^[（(]\s*((?:19|20)\d{2})\s*([^）)\n]{0,16})[)）]/);
  return m ? { year: m[1], region: (m[2] || '').replace(/^[年\s·,，、\-—/]+/, '').trim() } : null;
}
/** '2022 深圳' / '2022年深圳' → { year:'2022', region:'深圳' } */
function splitYearRegion(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^((?:19|20)\d{2})\s*(.*)$/);
  if (!m) return { year: s, region: '' };
  return { year: m[1], region: (m[2] || '').replace(/^[年\s·,，、\-—/]+/, '').trim() };
}
function cleanBlockText(s) {
  return String(s == null ? '' : s)
    .split('\n')
    .map(x => x.replace(/\u3000/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
function decodeEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(parseInt(n, 10)); } catch (_) { return ''; } });
}

function optionKeyAt(i) {
  let n = i + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function parseSectionHeading(line) {
  const t = String(line || '').trim();
  if (!t) return null;
  // 「1.单项选择题：备选项中只有一个最符合题意…」这类带说明的题型标题
  let thm = t.match(/^(\d{1,2}\s*[、.．]\s*(?:单项选择题|多项选择题|选择题|判断题|填空题|简答题|论述题|综合题))\s*[:：].*$/);
  if (thm) return { title: thm[1].replace(/\s+/g, ''), rest: '' };
  if (t.length > 64) return null;
  if (/[？?]$/.test(t)) return null;
  // 「1. 单项选择题」这类章节标题（不带冒号、不是题目）
  if (/^\d{1,2}\s*[、.．]\s*(?:单项选择题|多项选择题|选择题|判断题|填空题|简答题|论述题|综合题)(?:\s*[（(][^）)]*[)）])?\s*$/.test(t)) {
    return { title: t, rest: '' };
  }
  let m = t.match(/^(第\s*[一二三四五六七八九十百千0-9]+\s*[章节部分篇单元课](?:\s*[^\s:：]{0,16})?)\s*(?:[:：]\s*(.*))?$/);
  if (m) {
    // 「第一章 题目的编号？」这类太长/带问号的已排除；带冒号的说明冒号后是本行附带的答案内容
    return { title: m[1].trim(), rest: (m[2] || '').trim() };
  }
  m = t.match(/^([一二三四五六七八九十]+)\s*[、.．]\s*(.*)$/);
  if (m) {
    const rest = (m[2] || '').trim();
    // 跳过「一、科技文献阅读（50分）--40min」这类考试时间分配/目录页
    if (/--\s*\d+\s*min\b/i.test(t)) return null;
    // 一、单项选择题（每题 2 分） 这类章节标题；或答案里的「一、1-5 ABCDA」
    if (rest.length <= 30 || /^(?:单项|多项|选择|判断|填空|简答|论述|分析|问答|单选|多选|综合|参考|答案)/.test(rest) || /^\d|\b[A-H]{2,}/.test(rest)) {
      return { title: t.replace(/[:：].*$/, '').trim(), rest: /[:：]/.test(t) ? t.replace(/^[^:：]*[:：]\s*/, '').trim() : '' };
    }
  }
  m = t.match(/^[（(]\s*([一二三四五六七八九十]+)\s*[)）]\s*(.*)$/);
  if (m) {
    const rest = (m[2] || '').trim();
    if (rest.length <= 30) return { title: t, rest: '' };
  }
  if (/^(?:Section|Part|Chapter)\s+[0-9IVX]+/i.test(t)) return { title: t, rest: '' };
  return null;
}

function matchQuestionStart(line) {
  const t = String(line || '').trim();
  if (!t || isPageNoise(t)) return null;
  // 「1. 单项选择题（每题2分）」是章节标题，不是题目；但「1. 判断：…」是题目
  if (/^\d{1,2}\s*[、.．]\s*(?:单项选择题|多项选择题|选择题|判断题|填空题|简答题|论述题|综合题)(?:\s*[（(][^）)]*[)）])?\s*$/.test(t)) return null;
  let m = t.match(/^(?:第\s*)?(\d{1,4})\s*(?:题)?\s*[.、．)）:：]\s*(?!\d)(.*)$/);
  if (m) return { num: parseInt(m[1], 10), rest: (m[2] || '').trim() };
  m = t.match(/^[（(]\s*(\d{1,4})\s*[)）]\s*(.*)$/);
  if (m) return { num: parseInt(m[1], 10), rest: (m[2] || '').trim(), kind: 'paren' };
  m = t.match(/^第\s*(\d{1,4})\s*题\s*[:：.、]?\s*(.*)$/);
  if (m) return { num: parseInt(m[1], 10), rest: (m[2] || '').trim() };
  m = t.match(/^(\d{1,4})\s+(?=[\u4e00-\u9fa5【（(“"A-Za-z])(.*)$/);
  if (m && !/^\d+\s*(?:年|月|日|分|元|个|道|页|%|％)/.test(t)) return { num: parseInt(m[1], 10), rest: (m[2] || '').trim() };
  return null;
}

function findMarker(text, re) {
  re.lastIndex = 0;
  const m = re.exec(text);
  return m ? { index: m.index, end: re.lastIndex, text: m[0] } : null;
}

function normalizeJudgeToken(v) {
  const s = String(v || '').trim();
  if (/^(?:对|正确|√|✓|是|t|true|y|yes|1)$/i.test(s)) return '对';
  if (/^(?:错|错误|×|✕|✗|x|否|f|false|n|no|0)$/i.test(s)) return '错';
  return s;
}

/** 在一段「答案文本」里拆出答案与解析（无题号时用） */
function parseAnswerChunkContent(content) {
  const full = String(content || '').trim();
  if (!full) return { answer: '', analysis: '' };
  let s = full;
  let analysis = '';
  const am = findMarker(s, ANALYSIS_MARK_RE);
  if (am) {
    s = s.slice(0, am.index).trim();
    analysis = full.slice(am.end).trim();
  }
  s = s.replace(/^[:：\s]+/, '').replace(/^(?:正确答案|参考答案|答案)\s*[:：]?\s*/, '').trim();
  // 选择题答案：A / A,C / ABD，可能带括号或句点，后面跟解释时归入解析
  const letterM = s.match(/^[（(]?\s*([A-Ha-h](?:[\s、,，/]*[A-Ha-h])*)\s*[)）]?(?:[.。])?(?=$|[\s。；;，,])/);
  if (letterM) {
    const letters = (letterM[1].match(/[A-Ha-h]/g) || []).map(c => c.toUpperCase());
    if (letters.length) {
      let rest = s.slice(letterM[0].length).replace(/^[。；;:：\s]+/, '').trim();
      if (rest && !analysis) analysis = rest;
      return { answer: letters.join(','), analysis };
    }
  }
  // 判断答案
  const judgeM = s.match(/^(正确|错误|对|错|√|×|✕|T|F|t|f|是|否)(?=$|[\s。；;，,])/);
  if (judgeM) {
    let rest = s.slice(judgeM[0].length).replace(/^[。；;:：\s]+/, '').trim();
    return { answer: normalizeJudgeToken(judgeM[1]), analysis: analysis || rest || '' };
  }
  // 其余（填空/简答/多行）：首行是答案，其余行归解析
  const lines = s.split('\n').map(x => x.trim()).filter(Boolean);
  if (lines.length > 1) {
    return { answer: lines[0], analysis: analysis || lines.slice(1).join(' ') };
  }
  return { answer: s, analysis };
}

/**
 * 解析答案区文本（所有题干之后 / 章节答案块）
 * 返回：{ map: Map<number,{answer,analysis}>, entries:[{num,answer,analysis}], seq:[{answer,analysis}], single:{answer,analysis}|null }
 */
export function parseAnswerSheet(rawText) {
  // 去掉混在答案区里的单独页码行（如双栏 PDF 页脚的数字）
  const noPage = String(rawText || '').split('\n').filter(l => !/^\s*\d{1,4}\s*$/.test(l)).join('\n');
  const text = cleanBlockText(markStatsRateTokens(noPage));
  const map = new Map();
  const entries = [];
  if (!text) return { map, entries, seq: [], single: null };
  const rangeRe = /(\d{1,4})\s*[-~—–至到]\s*(\d{1,4})\s*题?\s*[:：、.．]?\s*([A-Ha-h对错√×✕正确错误]+(?:\s+[A-Ha-h对错√×✕正确错误]+)*)/g;
  let rm;
  const rangeMatched = [];
  while ((rm = rangeRe.exec(text))) {
    const start = parseInt(rm[1], 10), end = parseInt(rm[2], 10);
    if (!(end >= start) || end - start > 400) continue;
    const keyStr = rm[3].replace(/\s+/g, '');
    const tokens = [];
    if (keyStr.length === end - start + 1) {
      // 逐个字符（字母或 对/错）
      if (/^[对错√×✕正确错误]+$/.test(keyStr) && /[正确错误]/.test(keyStr)) {
        // 「正确错误正确」这类按 2 字切；否则逐字
        if (keyStr.length === end - start + 1 && /^[对错√×✕]+$/.test(keyStr)) for (const ch of keyStr) tokens.push(normalizeJudgeToken(ch));
        else {
          const parts = keyStr.match(/正确|错误|对|错|√|×|✕/g) || [];
          if (parts.length === end - start + 1) parts.forEach(p => tokens.push(normalizeJudgeToken(p)));
        }
      } else if (/^[A-Ha-h]+$/.test(keyStr)) {
        for (const ch of keyStr) tokens.push(ch.toUpperCase());
      }
    }
    if (!tokens.length) {
      const parts = rm[3].split(/[\s、,，]+/).filter(Boolean);
      if (parts.length === end - start + 1) parts.forEach(p => {
        const letters = (p.match(/[A-Ha-h]/g) || []).map(c => c.toUpperCase());
        tokens.push(letters.length ? letters.join(',') : normalizeJudgeToken(p));
      });
    }
    if (!tokens.length) continue;
    for (let i = start; i <= end && i - start < tokens.length; i++) {
      map.set(i, { answer: tokens[i - start], analysis: '' });
    }
    rangeMatched.push(rm[0]);
  }
  // 逐题编号条目：1. A / 1、答案：B / 1.A 解析：... （支持同一行多题）
  const entryRe = /(?:^|[\s，,；;])(\d{1,4})\s*[.、．)）:：]\s*(?!\d)/g;
  const marks = [];
  let em;
  const skippedRanges = [];
  while ((em = entryRe.exec(text))) {
    const idx = em.index + (em[0].length - em[0].replace(/^\s+/, '').length);
    // 若落在 1-5 ABCDA 这种区间写法的「5」上，忽略
    const absIdx = em.index + em[0].indexOf(em[1]);
    const inRange = rangeMatched.some(r => text.indexOf(r) <= absIdx && absIdx < text.indexOf(r) + r.length);
    if (inRange) continue;
    const num = parseInt(em[1], 10);
    if (num <= 0 || num > 2000) continue;
    marks.push({ num, contentStart: em.index + em[0].length, start: em.index });
  }
  marks.forEach((mk, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : text.length;
    let content = text.slice(mk.contentStart, end).trim();
    // 答案条目可能带年份/地区标注：1.（2022国家）\n【答案】D【正确率】92%
    let year = '';
    let region = '';
    const ya = extractYearFromAnnotation(content);
    if (ya) { year = ya.year; region = ya.region; }
    content = content.replace(/^(?:[（(][^）)\n]{1,30}[)）]\s*)+/, '').trim();
    const amk = findMarker(content, ANSWER_MARK_RE);
    if (amk && amk.index <= 6) {
      content = content.slice(amk.end).trim();
    }
    const acc = takeRateTokens(content);
    content = acc.text;
    if (!content) return;
    const parsed = parseAnswerChunkContent(content);
    if (parsed.answer) {
      const info = { ...parsed };
      if (year) info.year = year;
      if (region) info.region = region;
      if (acc.rate != null) info.correctRate = acc.rate;
      map.set(mk.num, info);
      entries.push({ num: mk.num, ...info });
    }
  });
  if (map.size) {
    entries.sort((a, b) => a.num - b.num);
    return { map, entries, seq: entries.slice(), single: null };
  }
  // 没有题号：可能是连续字母串 / 空格分隔的答案序列 / 一段共用答案
  const compact = takeRateTokens(text).text.replace(/[\s,，、;；]/g, '');
  if (/^[A-Ha-h]{2,200}$/.test(compact)) {
    const seq = compact.split('').map(ch => ({ answer: ch.toUpperCase(), analysis: '' }));
    return { map, entries: [], seq, single: null };
  }
  if (/^[对错√×✕]{2,200}$/.test(compact)) {
    const seq = compact.split('').map(ch => ({ answer: normalizeJudgeToken(ch), analysis: '' }));
    return { map, entries: [], seq, single: null };
  }
  const tokens = takeRateTokens(text).text.split(/[\s,，、;；\n]+/).map(s => s.trim()).filter(Boolean);
  if (tokens.length > 1 && tokens.length <= 200 && tokens.every(tk => /^(?:[A-Ha-h]{1,4}|[对错√×✕]|正确|错误)$/.test(tk))) {
    const seq = tokens.map(tk => {
      const letters = (tk.match(/[A-Ha-h]/g) || []).map(c => c.toUpperCase());
      return { answer: letters.length ? letters.join(',') : normalizeJudgeToken(tk), analysis: '' };
    });
    return { map, entries: [], seq, single: null };
  }
  const singleAcc = takeRateTokens(text);
  const single = parseAnswerChunkContent(singleAcc.text);
  if (single.answer && singleAcc.rate != null) single.correctRate = singleAcc.rate;
  return { map, entries: [], seq: [], single: single.answer ? single : null };
}

/** 选项切分：找到从 A 开始、字母连续的选项标记（A. / A、/ A) / （A）等） */
function splitOptions(text) {
  const src = String(text || '');
  const re = /(^|[\s。；;？?！!，,）)】])(?:[（(]\s*([A-Ha-h])\s*[)）]|([A-Ha-h])\s*[.、．:：)）])/g;
  const marks = [];
  let m;
  while ((m = re.exec(src))) {
    const letter = (m[2] || m[3] || '').toUpperCase();
    const start = m.index + m[1].length;
    marks.push({ letter, start, contentStart: re.lastIndex });
  }
  let chain = null;
  for (let i = 0; i < marks.length; i++) {
    if (marks[i].letter !== 'A') continue;
    const c = [marks[i]];
    let expected = 'B';
    for (let j = i + 1; j < marks.length && c.length < 10; j++) {
      if (marks[j].letter === expected) {
        c.push(marks[j]);
        expected = String.fromCharCode(expected.charCodeAt(0) + 1);
      }
    }
    if (c.length >= 2) { chain = c; break; }
  }
  if (!chain) {
    const byLines = splitOptionsByLines(src);
    return byLines || { stem: src, options: [] };
  }
  const stem = src.slice(0, chain[0].start).trim();
  const options = chain.map((mk, idx) => {
    const end = idx + 1 < chain.length ? chain[idx + 1].start : src.length;
    const raw = src.slice(mk.contentStart, end).replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
    return { key: optionKeyAt(idx), text: raw };
  }).filter(o => o.text);
  if (options.length < 2) return { stem: src, options: [] };
  return { stem, options };
}

/** 行首选项标记：A. xxx / A、xxx / A) xxx / A：xxx / Axxx（无标点） */
function matchOptionLine(line, letter) {
  const t = String(line || '').trim();
  if (!t) return null;
  if (t[0] && t[0].toUpperCase() !== letter) return null;
  let rest = t.slice(1);
  // 无标点时要求紧跟非空白内容，且不能是英文单词/数字开头（避免把 A股 以外的英文词当选项）
  const withPunct = rest.match(/^\s*[.、．:：)）]\s*(.*)$/);
  if (withPunct) {
    const v = withPunct[1].trim();
    return v || null;
  }
  if (/^[A-Za-z0-9]/.test(rest)) return null;
  rest = rest.replace(/^\s+/, '');
  return rest || null;
}
function splitOptionsByLines(src) {
  const lines = String(src || '').split('\n');
  for (let st = 0; st < lines.length; st++) {
    const a = matchOptionLine(lines[st], 'A');
    if (!a) continue;
    const chain = [{ content: a }];
    let expected = 1;
    for (let j = st + 1; j < lines.length && chain.length < 8; j++) {
      const letter = String.fromCharCode(65 + expected);
      const v = matchOptionLine(lines[j], letter);
      if (v) { chain.push({ content: v }); expected++; }
    }
    if (chain.length >= 2) {
      return {
        stem: lines.slice(0, st).join('\n').trim(),
        options: chain.map(c => ({ text: cleanSpace(c.content) })),
      };
    }
  }
  return null;
}
/** 题干行尾括号内的答案：（D）。/（BC）→ 返回并清理题干 */
function extractInlineParenAnswer(stem) {
  const s = String(stem || '');
  const re = /[（(]\s*([A-Ha-h](?:\s*[、,，/]?\s*[A-Ha-h]){0,3})\s*[)）](?=[。．.]?(?:\r?\n|$))/g;
  let m, hit = null;
  while ((m = re.exec(s))) {
    const letters = (m[1].match(/[A-Ha-h]/g) || []).map(c => c.toUpperCase()).join('');
    if (!letters || letters.length > 4) continue;
    hit = { letters, index: m.index, text: m[0] };
  }
  return hit;
}

function extractMetaLines(lines) {
  const meta = {};
  const rest = [];
  for (const raw of lines) {
    const line = raw.trim();
    const mm = line.match(META_LINE_RE);
    if (mm) {
      const key = { 题型: 'type', 分类: 'folder', 文件夹: 'folder', 考点: 'points', 知识点: 'points', 年份: 'year', 地区: 'region', 考区: 'region', 日期: 'date', 来源: 'source', 出处: 'source', 难度: 'difficulty', 正确率: 'correctRate' }[mm[1]];
      if (key) {
        const val = (mm[2] || '').trim();
        if (key === 'correctRate') {
          const n = parseRateNumber(val);
          if (n != null) meta.correctRate = n;
        } else if (key === 'year') {
          const yp = splitYearRegion(val);
          if (yp.year) meta.year = yp.year;
          if (yp.region && !meta.region) meta.region = yp.region;
        } else meta[key] = val;
        continue;
      }
    }
    rest.push(line);
  }
  return { meta, rest };
}

function parseBlock(block) {
  const { meta, rest } = extractMetaLines(block.lines);
  const rawText = rest.join('\n');
  const inlineRate = extractRateMeta(rawText);
  const fullText = stripStatsNoise(rawText).trim();
  let text = fullText;
  if (!text) return null;
  let analysis = '';
  let answerRaw = '';

  const am = findMarker(text, ANALYSIS_MARK_RE);
  const nm = findMarker(text, ANSWER_MARK_RE);
  if (am && nm) {
    if (nm.index < am.index) {
      answerRaw = fullText.slice(nm.end, am.index).trim();
      analysis = fullText.slice(am.end).trim();
      text = fullText.slice(0, nm.index).trim();
    } else {
      text = fullText.slice(0, am.index).trim();
      analysis = fullText.slice(am.end).trim();
      // 极少数「解析在前、答案在后」：从解析里再抠出答案标记
      const nm2 = findMarker(analysis, ANSWER_MARK_RE);
      if (nm2) {
        const before = analysis.slice(0, nm2.index).trim();
        const after = analysis.slice(nm2.end).trim();
        if (/^[A-Ha-h对错√×✕\s,，、]{1,12}(?:\n|$)/.test(after)) {
          answerRaw = after.split('\n')[0].trim();
          analysis = [before, after.split('\n').slice(1).join('\n').trim()].filter(Boolean).join('\n');
        }
      }
    }
  } else if (nm) {
    text = fullText.slice(0, nm.index).trim();
    answerRaw = fullText.slice(nm.end).trim();
  } else if (am) {
    text = fullText.slice(0, am.index).trim();
    analysis = fullText.slice(am.end).trim();
  }

  // 没写「答案：」时，最后一行如果只是 A/AB/对/错 也当答案
  if (!answerRaw) {
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    const last = lines[lines.length - 1];
    if (last && lines.length >= 2 && /^(?:[（(]?[A-Ha-h]{1,4}[)）]?|[对错√×✕]|正确|错误)[.。]?$/.test(last) && !/^[A-Ha-h]\s*[.、．)）]/.test(last)) {
      answerRaw = last;
      text = lines.slice(0, -1).join('\n').trim();
    }
  }

  let answer = '';
  if (answerRaw) {
    const arr = answerRaw.split('\n').map(s => s.trim()).filter(Boolean);
    if (arr.length) {
      // 只有第一行是答案；如果答案像长句子（非选择/判断）则保留整段
      const first = arr[0];
      const restLines = arr.slice(1).join('\n').trim();
      if (/^(?:[（(]?\s*[A-Ha-h](?:[\s、,，/]*[A-Ha-h])*\s*[)）]?|[对错√×✕]|正确|错误|[A-Ha-h]{1,4})$/.test(first) && first.length <= 12) {
        answer = first;
        if (restLines && !analysis) analysis = restLines;
      } else if (restLines && /^[A-Ha-h对错√×✕\s,，、.。]+$/.test(first) && first.replace(/[\s,，、.。]/g, '').length <= 8) {
        answer = first;
        if (restLines && !analysis) analysis = restLines;
      } else {
        answer = arr.join(' ');
      }
    }
  }

  let hintType = '';
  const preM = text.match(TYPE_HINT_PREFIX_RE);
  if (preM) {
    hintType = /多选|多项/.test(preM[1]) ? 'multiple' : /判断/.test(preM[1]) ? 'judge' : /填空/.test(preM[1]) ? 'blank' : /简答/.test(preM[1]) ? 'essay' : 'single';
    text = text.slice(preM[0].length).trim();
  }
  if (meta.type) {
    const mt = meta.type;
    const mapped = /多选|多项/.test(mt) ? 'multiple' : /判断/.test(mt) ? 'judge' : /填空/.test(mt) ? 'blank' : /简答|论述|问答|主观/.test(mt) ? 'essay' : /单选|单项|选择/.test(mt) ? 'single' : '';
    if (mapped) hintType = mapped;
  }

  const { stem, options } = splitOptions(text);
  let stemText = stem;
  let inlineAnswer = '';
  if (!answerRaw) {
    const hit = extractInlineParenAnswer(stemText);
    if (hit) {
      inlineAnswer = hit.letters;
      stemText = stemText.slice(0, hit.index) + '（）' + stemText.slice(hit.index + hit.text.length);
    }
  }
  const cleanStem = cleanSpace(stemText);
  if (!cleanStem && !options.length) return null;
  // 讲义/提纲类编号（1.标题：… / 2.开头：…）不是题目
  if (!options.length && /^(?:标题|开头|主体|结尾|总论点|分论点|观点|点题|主题|文章结构|本身特点|现状|好处|坏处|对策|例子|原理效应)\s*[:：]/.test(cleanStem)) return null;

  const outMeta = { ...meta };
  if (outMeta.correctRate == null && inlineRate != null) outMeta.correctRate = inlineRate;
  if (outMeta.correctRate != null) {
    const n = parseRateNumber(outMeta.correctRate);
    if (n != null) outMeta.correctRate = n; else delete outMeta.correctRate;
  }
  const ya = extractYearFromAnnotation(cleanStem);
  if (ya) {
    if (!outMeta.year) outMeta.year = ya.year;
    if (ya.region && !outMeta.region) outMeta.region = ya.region;
  }

  return {
    num: block.num,
    sectionIndex: block.sectionIndex,
    startLine: block.startLine,
    stem: cleanStem,
    options,
    answerRaw: answer || inlineAnswer,
    analysis: cleanBlockText(analysis),
    meta: outMeta,
    hintType,
  };
}

function inferType(q, sectionHint, typeMode) {
  if (typeMode && typeMode !== 'auto') return typeMode;
  if (q.hintType) return q.hintType;
  const opts = q.options || [];
  if (sectionHint) {
    // 章节标题里写了题型、且能匹配上时优先（防止没答案时判错）
    if (opts.length >= 2) {
      if (sectionHint === 'judge' && opts.length === 2 && opts.every(o => /^(?:对|错|正确|错误|√|×|T|F|true|false)$/i.test(o.text))) return 'judge';
      if (sectionHint === 'multiple') return 'multiple';
      if (sectionHint === 'single') return 'single';
    } else if (sectionHint === 'judge' || sectionHint === 'blank' || sectionHint === 'essay') return sectionHint;
  }
  if (opts.length >= 2) {
    if (opts.length === 2 && opts.every(o => /^(?:对|错|正确|错误|√|×|T|F|true|false|是|否)$/i.test(o.text))) return 'judge';
    if (/[,，、\s]/.test(q.answerRaw) && /[A-Ha-h]/.test(q.answerRaw)) {
      const letters = (q.answerRaw.match(/[A-Ha-h]/g) || []);
      if (letters.length >= 2) return 'multiple';
    }
    if (/[A-Ha-h]{2,}/.test(q.answerRaw) && q.answerRaw.replace(/[^A-Ha-h]/g, '').length >= 2 && /^[A-Ha-h\s,，、.。]+$/.test(q.answerRaw)) return 'multiple';
    return 'single';
  }
  if (/^(?:对|错|正确|错误|√|×|✕)$/.test(String(q.answerRaw || '').trim())) return 'judge';
  if (/(?:辨析题|内容摘要|摘要题|写一篇|议论文|作文|简述|论述|简答题|论证评价|科技实务|自拟题目)/.test(q.stem || '')) return 'essay';
  if (/[？?]|简答|论述|分析/.test(q.stem) && (q.answerRaw || '').length > 12) return 'essay';
  if ((q.answerRaw || '').length > 24) return 'essay';
  return 'blank';
}

function normalizeFinalAnswer(type, raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (type === 'judge') {
    const m = s.match(/^[（(]?\s*([A-Ha-h])\s*[)）]?/);
    if (m && /^(?:[A-Ha-h][.、．)）]?)$/.test(s.replace(/\s/g, ''))) {
      const idx = m[1].toUpperCase().charCodeAt(0) - 65;
      return idx === 0 ? '对' : idx === 1 ? '错' : normalizeJudgeToken(s);
    }
    return normalizeJudgeToken(s.replace(/[。.]$/, ''));
  }
  if (type === 'single' || type === 'multiple') {
    const mk = s.match(/[A-Ha-h]/g) || [];
    const letters = [...new Set(mk.map(c => c.toUpperCase()))].filter(c => {
      const idx = c.charCodeAt(0) - 65;
      return idx >= 0 && idx < 12;
    });
    if (letters.length) {
      letters.sort();
      return type === 'single' ? letters[0] : letters.join(',');
    }
    // 答案可能是文字（例如对/错没归一化），按原文保留
    return s;
  }
  return s.replace(/[。；;]\s*$/, '').trim();
}

function sectionTypeHint(title) {
  const t = String(title || '');
  if (/多选|多项/.test(t)) return 'multiple';
  if (/单选|单项/.test(t)) return 'single';
  if (/判断/.test(t)) return 'judge';
  if (/填空/.test(t)) return 'blank';
  if (/简答|论述|问答|主观|分析|辨析/.test(t)) return 'essay';
  return '';
}

function splitAnswerHeadingLine(line) {
  const t = String(line || '').trim();
  if (!t) return null;
  // 「一、AB」「二、对」：标题只有序号，后面是答案
  let m = t.match(/^([一二三四五六七八九十]+)\s*[、.．]\s*(.*)$/);
  if (m) {
    const rest = (m[2] || '').trim();
    if (!rest) return { title: m[1] + '、', rest: '' };
    const answerLike = /^(?:\d{1,4}\s*[-~—–至到]\s*\d{1,4}.*|[A-Ha-h对错√×✕\s,，、]+|[正确错误]{2,})$/.test(rest) && rest.length <= 80;
    if (answerLike) return { title: m[1] + '、', rest };
    if (rest.length <= 24 && /^(?:单项|多项|选择|判断|填空|简答|论述|综合|参考|答案)/.test(rest)) return { title: t, rest: '' };
    return null;
  }
  // 「第一章：答案」「第一章 基础」
  m = t.match(/^(第\s*[一二三四五六七八九十百千0-9]+\s*[章节部分篇单元课])(?:\s+[^\s:：]{0,16})?\s*(?:[:：]\s*(.*))?$/);
  if (m && !/[？?]$/.test(t)) {
    const titleBase = m[1].trim();
    const titleExtra = t.slice(t.indexOf(m[1]) + m[1].length).split(/[:：]/)[0].trim();
    const title = (titleBase + (titleExtra ? ' ' + titleExtra : '')).trim();
    const rest = m[2] != null ? m[2].trim() : (/:|：/.test(t) ? t.replace(/^[^:：]*[:：]\s*/, '').trim() : '');
    return { title, rest };
  }
  const hd = parseSectionHeading(t);
  return hd;
}

function splitAnswerSections(answerText) {
  const lines = cleanBlockText(answerText).split('\n');
  const chunks = [];
  let cur = null;
  for (const line of lines) {
    const hd = splitAnswerHeadingLine(line);
    if (hd) {
      cur = { title: hd.title, lines: [] };
      if (hd.rest) cur.lines.push(hd.rest);
      chunks.push(cur);
      continue;
    }
    if (!cur) { cur = { title: '', lines: [] }; chunks.push(cur); }
    cur.lines.push(line);
  }
  return chunks.map(c => ({ title: c.title, text: c.lines.join('\n').trim() })).filter(c => c.title || c.text);
}

function findAnswerSectionIndex(lines) {
  let strong = -1;
  let plain = -1;
  let plainCount = 0;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (ANSWER_HEAD_RE.test(t)) strong = i;
    else if (PLAIN_ANSWER_HEAD_RE.test(t)) { plain = i; plainCount++; }
  });
  if (strong >= 0) return strong;
  if (plain >= 0 && plainCount === 1 && plain > lines.length * 0.35) return plain;
  return -1;
}

function parseBodyLines(lines) {
  const blocks = [];
  const sections = [];
  const sharedAnswers = new Map(); // sectionIndex -> {answer, analysis}
  let current = null;
  let sectionIndex = -1;
  let lastNum = 0;
  let skipParenSeq = false, skipParenLast = 0; // 题干内分项（1）（2）（3）序列
  const isOptLine = (l) => /^[A-H]\s*[.、．:：)）]?\s*\S/.test(String(l || '').trim());
  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li];
    // 分页符：讲义/幻灯片 PDF 每页独立，翻页后上一题结束，避免把下一页材料/讲解并进题干
    if (/^\s*\f\s*$/.test(rawLine)) {
      let j = li + 1;
      while (j < lines.length && !String(lines[j] || '').trim()) j++;
      const nextLine = j < lines.length ? String(lines[j] || '').trim() : '';
      let nextAnsLike = false;
      if (nextLine) {
        ANSWER_MARK_RE.lastIndex = 0; ANALYSIS_MARK_RE.lastIndex = 0;
        nextAnsLike = ANSWER_MARK_RE.test(nextLine) || ANALYSIS_MARK_RE.test(nextLine) || /^(?:答案|解析|分析)\s*[:：]/.test(nextLine);
        ANSWER_MARK_RE.lastIndex = 0; ANALYSIS_MARK_RE.lastIndex = 0;
      }
      if (current && !nextAnsLike) {
        const curNonEmpty = current.lines.filter(l => l && l.trim());
        const curLines = curNonEmpty.length;
        const curHasOpt = curNonEmpty.filter(isOptLine).length >= 2;
        const nextIsOpt = isOptLine(nextLine);
        // 注入的无题号主观题页（900. 901. …）只占一页，翻页即收尾，不吞后一页阅读材料
        const injectedPrompt = curLines === 1 && /^9\d{2}\.\s/.test(String(curNonEmpty[0] || '').trim());
        if (curHasOpt || ((curLines >= 2 || injectedPrompt) && !nextIsOpt)) current = null;
      }
      continue;
    }
    const line = String(rawLine || '').trim();
    if (!line || isPageNoise(line)) continue;
    // 章节共用答案行：本节答案：A（不并入题目）
    const sharedM = line.match(/^(?:本节|本章|本部分|本单元|第\s*[一二三四五六七八九十0-9]+\s*[章节部分])(?:的)?(?:参考)?答案\s*[:：]\s*(.*)$/);
    if (sharedM && sharedM[1].trim()) {
      const parsed = parseAnswerChunkContent(sharedM[1]);
      if (parsed.answer) sharedAnswers.set(sectionIndex, parsed);
      current = null;
      continue;
    }
    const hd = parseSectionHeading(line);
    if (hd) {
      // 如果这一行是题目（例如「1. ...」）则不是章节标题，但 parseSectionHeading 不会匹配数字开头 + 点的普通题
      sections.push({ title: hd.title, hint: sectionTypeHint(hd.title) });
      sectionIndex = sections.length - 1;
      current = null;
      skipParenSeq = false;
      continue;
    }
    const qs = matchQuestionStart(line);
    if (qs && qs.num <= 2000) {
      // 答案要点（（1）A：… / B：…）不是题目
      if (qs.kind === 'paren' && /^[A-H]\s*[:：]/.test(qs.rest || '')) continue;
      if (skipParenSeq && current && qs.kind === 'paren' && qs.num > skipParenLast) {
        skipParenLast = qs.num;
        current.lines.push(line);
        continue;
      }
      // 上一题已收尾（翻页/章节结束，current 为空）后，任何题号（含重复页的同一题号）都作为新块开始
      let accept = !current || blocks.length === 0 || qs.num === 1 || qs.num > lastNum || qs.num === lastNum + 1;
      // 题干里的分项编号（1）（2）（3）不是新题：括号编号重新从 1 开始只在上一题已完整（有选项/答案）时才当新题组
      if (qs.kind === 'paren' && blocks.length && qs.num === 1 && lastNum !== 0) {
        if (!current) accept = true; // 新章节/翻页后重新从（1）开始
        else {
          const prevText = current.lines.join('\n');
          const hasOpts = (prevText.match(/(?:^|\n)\s*[A-D]\s*[.、．)）]?\s*\S/g) || []).length >= 2;
          const hasAns = ANSWER_MARK_RE.test(prevText) || ANALYSIS_MARK_RE.test(prevText);
          ANSWER_MARK_RE.lastIndex = 0; ANALYSIS_MARK_RE.lastIndex = 0;
          accept = hasOpts || hasAns;
        }
      }
      if (accept) {
        current = { num: qs.num, lines: qs.rest ? [qs.rest] : [], sectionIndex, startLine: li };
        blocks.push(current);
        lastNum = qs.num;
        skipParenSeq = false;
        continue;
      }
      if (qs.kind === 'paren' && current) {
        skipParenSeq = true;
        skipParenLast = qs.num;
      }
    }
    if (current) current.lines.push(line);
  }
  return { blocks, sections, sharedAnswers, blockStartLines: blocks.map(b => b.startLine) };
}

/** 末尾没有「参考答案」标题时的答案区：题号重新从小号开始且紧跟答案标记（如「1.（2022国家）\n【答案】D【正确率】92%」） */
function findTrailingAnswerKeyStart(lines) {
  let maxNum = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || isPageNoise(t)) continue;
    const qs = matchQuestionStart(t);
    if (qs && qs.num > maxNum) maxNum = qs.num;
    if (maxNum < 2) continue;
    const m = t.match(/^(?:第\s*)?(\d{1,4})\s*(?:题)?\s*[.、．)）:：]\s*(?!\d)(.*)$/);
    if (!m) continue;
    const num = parseInt(m[1], 10);
    const rest = (m[2] || '').trim();
    if (num > 1) continue; // 只接受重新从 1 开始的答案区
    const look = [rest, lines[i + 1] || '', lines[i + 2] || ''].join('\n');
    ANSWER_MARK_RE.lastIndex = 0;
    if (!ANSWER_MARK_RE.test(look)) continue;
    ANSWER_MARK_RE.lastIndex = 0;
    // 题干行本身应很短（只有年份/地区标注或直接跟答案）；正常长题干的内联答案不算
    const beforeMarker = rest.split(/(?:【\s*(?:参考答案|正确答案|标准答案|答案)\s*】|\[\s*(?:参考答案|正确答案|标准答案|答案)\s*\]|(?:参考|正确|标准)?答案\s*[:：])/)[0].trim();
    if (beforeMarker.length > 26) continue;
    // 后续确实还有多条答案条目
    const tail = lines.slice(i).join('\n');
    const markerCount = (tail.match(/(?:【\s*(?:参考答案|正确答案|标准答案|答案)\s*】|\[\s*(?:参考答案|正确答案|标准答案|答案)\s*\])/g) || []).length;
    if (markerCount >= 2) return i;
  }
  return -1;
}

/**
 * 主解析入口
 * @param {string} rawText
 * @param {{answerMode?: string, typeMode?: string}} opts
 * @returns {{questions:Array, errors:Array<string>, mode:string, modeLabel:string, stats:object}}
 */
/** 分页讲义/幻灯片：把没有题号的独立主观题页（论证评价 / 写作等）转成带虚拟题号的题干 */
function injectStandalonePromptPages(text) {
  if (!text.includes('\f')) return text;
  let seq = 900;
  const pages = text.split('\f').map(page => {
    const lines = page.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length || lines.length > 12) return page;
    const joined = lines.join('');
    if (joined.length < 20 || joined.length > 360) return page;
    if (/^\s*\d{1,4}\s*[.、．)）]/.test(joined) || /^[（(]\s*\d{1,4}\s*[)）]/.test(joined)) return page;
    const isEval = /(?:论证评价题|科技实务题|文章写作题)/.test(joined) && /(?:指出其中|论证错误|作答|写一篇|撰写|说明理由)/.test(joined);
    const isWriting = /(?:自拟题目|自拟标题|围绕.{0,14}话题)/.test(joined) && /(?:写一篇|撰写一篇).{0,16}(?:议论文|文章|作文)/.test(joined) && /(?:材料|给定|参考)/.test(joined);
    if (isEval || isWriting) return `${seq++}. ${joined}`;
    return page;
  });
  return pages.join('\f');
}

/* ============================================================
 * 分页讲义 / 幻灯片 PDF：补全「材料」（专属内容）与「参考答案」
 * 这类 PDF 每页一屏、同一道题常重复多页（原题 / 讲解 / 答案），材料与答案单独成页，
 * 材料还可能与答案页交错（例如 材料2 的第三段排在「答案要点」之后）。
 * 这里按页做后处理：给题目定位所在页 → 按题干引用的「材料N」收集材料写入 extraText →
 * 对无选项的主观题收集答案页（摘要 / 答案要点 / 辨析判断 / 范文与写作提纲）写入 answer / analysis。
 * 非分页文本直接跳过，不影响原有解析。
 * ============================================================ */
const HANDOUT_MATERIAL_HEAD_RE = /^材料\s*(\d{1,2})\s*[:：]\s*(.*)$/;
const HANDOUT_ANSWER_HEAD_RE = /^(?:【\s*)?(?:(参考答案(?:及|与)?解析?|答案要点|答案解析|答案及解析|答案与解析|标准答案|参考范文|写作思路)\s*(?:】)?\s*[:：]?\s*(.*)|(摘要|范文|解析|答案)\s*(?:】)?\s*[:：]\s*(.*))$/;
const HANDOUT_ANSWER_ITEM_RE = /^[（(]\s*\d{1,2}\s*[)）]\s*A\s*[:：]/;
const HANDOUT_JUDGE_ANSWER_RE = /^(?:正确|错误|对|错|√|×|✕)(?:[。.，,；;：:\s]|$)/;
const HANDOUT_OUTLINE_LINE_RE = /^(?:主题|总论点|分论点|观点|本身特点|现状|好处|坏处|对策|原理效应|例子|文章结构|标题|开头|主体|结尾|点题|解题)\s*[:：]/;

function handoutPageInfo(raw) {
  const lines = String(raw || '').split('\n').map(s => s.replace(/\u3000/g, ' ').trim()).filter(Boolean);
  const text = lines.join('\n');
  const flat = text.replace(/\s+/g, '');
  const optCount = lines.filter(l => /^[A-H]\s*[.、．:：)）]?\s*\S/.test(l)).length;
  return { lines, text, flat, body: lines.join(''), chars: flat.length, optCount, noise: false, prompt: false };
}

function handoutPageIsPrompt(pg) {
  if (!pg.lines.length || !pg.chars) return false;
  const first = pg.lines[0];
  // 「1.单项选择题：…」题型说明页：只有后面紧跟（1）…小题时才算题目页
  if (/^\d{1,2}\s*[.、．]\s*(?:单项选择题|多项选择题|选择题|判断题|填空题|简答题|论述题|综合题)/.test(first)) {
    return pg.lines.some(l => /^[（(]\s*\d{1,4}\s*[)）]\s*\S/.test(l));
  }
  // 考试时间分配页（如「一、科技文献阅读（50分）--40min」）
  if (/--\s*\d+\s*min\b/i.test(first)) return false;
  if (/^\d{1,4}\s*[.、．]\s*(?!\d)/.test(first)) {
    // 写作讲义提纲「1.标题：1行」不是题目
    if (/^\d{1,2}\s*[.、．]\s*(?:标题|开头|主体|结尾|总论点|分论点)\s*[:：]/.test(first)) return false;
    return true;
  }
  if (/^[（(]\s*\d{1,4}\s*[)）]\s*A\s*[:：]/.test(first)) return false; // 「（3）A：…」是答案要点条目，不是小题号
  if (/^[（(]\s*\d{1,4}\s*[)）]\s*\S/.test(first)) return true;
  if (/^[一二三四五六七八九十]+\s*[、.．]\s*\S/.test(first)) return true;
  // 无题号的独立主观题页（内容摘要 / 自拟题目写议论文）
  if (pg.chars <= 420 && /(?:自拟题目|自拟标题|写一篇.{0,8}(?:议论文|文章|作文)|内容摘要)/.test(pg.flat) && /(?:要求|材料)/.test(pg.flat)) return true;
  return false;
}

function handoutAnswerHead(pg) {
  const first = pg.lines[0] || '';
  const m = first.match(HANDOUT_ANSWER_HEAD_RE);
  if (!m) return null;
  const label = m[1] || m[3] || '';
  const firstRest = m[2] != null ? m[2] : (m[4] || '');
  const rest = [firstRest, ...pg.lines.slice(1)].filter(s => s && s.trim()).join('\n').trim();
  return label && rest ? { label, text: rest } : null;
}

function handoutPageIsOutline(pg) {
  const first = pg.lines[0] || '';
  if (/^(?:主题|总论点|分论点|观点|文章结构)\s*[:：]/.test(first)) return true;
  let hits = 0;
  for (const l of pg.lines) if (HANDOUT_OUTLINE_LINE_RE.test(l)) hits++;
  return hits >= 2;
}

function handoutPageIsProse(pg) {
  if (pg.noise || pg.prompt) return false;
  if (pg.optCount >= 2) return false;
  if (pg.chars < 120) return false;
  if (HANDOUT_MATERIAL_HEAD_RE.test(pg.lines[0] || '')) return false;
  // 讲义讲解页（「段1：…」「结合摘要…」「A项…」）不是材料正文
  if (/^(?:段|段落|部分)\s*[0-9一二三四五六七八九十]+\s*[:：]/.test(pg.lines[0] || '')) return false;
  if (/^(?:结合摘要|根据摘要|根据专有名词|要根据选项|此题关于|根据选项|[A-H](?:项|选项))/.test(pg.lines[0] || '')) return false;
  if (handoutAnswerHead(pg) || HANDOUT_ANSWER_ITEM_RE.test(pg.lines[0] || '') || HANDOUT_JUDGE_ANSWER_RE.test(pg.lines[0] || '')) return false;
  if (handoutPageIsOutline(pg)) return false;
  return true;
}

/** 中文/阿拉伯数字材料编号 → 整数（支持 一…九十九） */
function parseMaterialNum(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const cn = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^十$/.test(s)) return 10;
  let m = s.match(/^十([一二三四五六七八九])$/);
  if (m) return 10 + cn[m[1]];
  m = s.match(/^([一二三四五六七八九])十([一二三四五六七八九])?$/);
  if (m) return cn[m[1]] * 10 + (m[2] ? cn[m[2]] : 0);
  if (s.length === 1 && cn[s]) return cn[s];
  return 0;
}

/** 题干里引用的材料编号列表：材料1 / 材料一 / 给定资料2 / 材料3、4、5 / 材料3-5 */
function handoutRefMaterialNums(stem) {
  const out = [];
  const NUM = '[0-9一二三四五六七八九十两]{1,3}';
  const re = new RegExp(`(?:材料|资料)\\s*(${NUM}(?:\\s*[、,，和及与~～\\-—至到]\\s*${NUM})*)`, 'g');
  let m;
  while ((m = re.exec(String(stem || '')))) {
    const seg = m[1];
    const range = seg.match(new RegExp(`^(${NUM})\\s*[~～\\-—至到]\\s*(${NUM})$`));
    if (range) {
      const a = parseMaterialNum(range[1]), b = parseMaterialNum(range[2]);
      if (a > 0 && b >= a && b - a <= 9) { for (let n = a; n <= b; n++) if (!out.includes(n)) out.push(n); continue; }
    }
    seg.split(/\s*[、,，和及与]\s*/).forEach(x => {
      const n = parseMaterialNum(x);
      if (n > 0 && n < 100 && !out.includes(n)) out.push(n);
    });
  }
  return out;
}

function enrichPagedHandout(rawText, questions) {
  const src = String(rawText || '');
  if (!questions || !questions.length || src.indexOf('\f') < 0) return;
  const pages = src.replace(/\r\n?/g, '\n').replace(/\u3000/g, ' ').split(/\n?\f\n?/).map((raw, i) => {
    const pg = handoutPageInfo(raw);
    pg.i = i;
    pg.noise = !pg.chars || pg.chars < 12 || /^(?:今日作业|复盘[:：]?|联考.{0,10}试题分配)/.test(pg.flat);
    pg.prompt = !pg.noise && handoutPageIsPrompt(pg);
    return pg;
  });
  if (pages.length < 3) return;
  const normQ = (s) => String(s || '').replace(/\s+/g, '');

  // 题目定位到所在页：取题干开头去空白后在页文本里匹配
  const qPage = new Map();
  questions.forEach((q, qi) => {
    const fq = normQ(q.stem);
    if (!fq) return;
    const probes = [fq.slice(0, 30), fq.slice(0, 20), fq.slice(0, 12)].filter(x => x.length >= 6);
    for (const probe of probes) {
      const hit = pages.find(pg => !pg.noise && pg.flat.indexOf(probe) >= 0);
      if (hit) { qPage.set(qi, hit.i); break; }
    }
  });
  if (!qPage.size) return;

  // 该页之后「下一道不同的题」所在页：跳过同一题的重复放映页（题干前缀相同的题页）
  const nextPromptAfter = (pIdx, qPrefix) => {
    for (let i = pIdx + 1; i < pages.length; i++) {
      const pg = pages[i];
      if (!pg.prompt) continue;
      if (qPrefix && pg.flat.indexOf(qPrefix) >= 0) continue;
      return i;
    }
    return pages.length;
  };

  const joinProse = (list) => {
    let out = '';
    list.forEach(pg => {
      const block = String(pg.body || '').trim();
      if (!block) return;
      if (!out) { out = block; return; }
      out += /[。！？；…）】”"』」]$/.test(out) ? '\n' + block : block;
    });
    return out;
  };

  // 方式一：带「材料N：」标题页（可能一页多个材料，也可能与答案页交错）
  const materialFromHeading = (n) => {
    for (let i = 0; i < pages.length; i++) {
      const pg = pages[i];
      if (pg.prompt || pg.noise) continue;
      let start = -1;
      for (let li = 0; li < pg.lines.length; li++) {
        const m = pg.lines[li].match(HANDOUT_MATERIAL_HEAD_RE);
        if (m && parseInt(m[1], 10) === n) { start = li; break; }
      }
      if (start < 0) continue;
      let end = pg.lines.length;
      for (let li = start + 1; li < pg.lines.length; li++) {
        if (HANDOUT_MATERIAL_HEAD_RE.test(pg.lines[li])) { end = li; break; }
      }
      const head = pg.lines[start].match(HANDOUT_MATERIAL_HEAD_RE);
      let block = ('材料' + head[1] + '：\n' + [head[2] || '', ...pg.lines.slice(start + 1, end)].join('')).trim();
      for (let j = i + 1; j < pages.length; j++) {
        const np = pages[j];
        if (np.prompt) break;
        if (np.noise) continue;
        if (np.lines.some(l => HANDOUT_MATERIAL_HEAD_RE.test(l))) break;
        if (handoutPageIsProse(np)) {
          block += /[。！？；…）】”"』」]$/.test(block) ? '\n' + np.body.trim() : np.body.trim();
          continue;
        }
        // 材料与答案要点交错排版：跳过答案页，继续收后面的材料段落
        if (handoutAnswerHead(np) || HANDOUT_ANSWER_ITEM_RE.test(np.lines[0] || '') || HANDOUT_JUDGE_ANSWER_RE.test(np.lines[0] || '')) continue;
        break;
      }
      return block;
    }
    return '';
  };

  // 方式二：没有「材料N：」标题（如 材料1 在卷首正文）：取最早引用它的题目之后、下一道不同题之前的全部正文页
  const materialFromRegion = (n) => {
    const refs = [];
    questions.forEach((q, qi) => {
      if (!handoutRefMaterialNums(q.stem).includes(n)) return;
      const p = qPage.get(qi);
      if (p == null) return;
      refs.push({ p, fq: normQ(q.stem) });
    });
    refs.sort((a, b) => a.p - b.p);
    for (const r of refs) {
      const end = nextPromptAfter(r.p, r.fq.slice(0, 30));
      const prose = [];
      for (let i = r.p + 1; i < end; i++) {
        const pg = pages[i];
        if (pg && !pg.noise && handoutPageIsProse(pg)) prose.push(pg);
      }
      const txt = joinProse(prose);
      if (txt) return txt;
    }
    return '';
  };

  // 1) 材料 → extraText（专属内容），并把误并进题干的材料正文剪掉
  const matCache = new Map();
  const getMaterial = (n) => {
    if (matCache.has(n)) return matCache.get(n);
    const t = materialFromHeading(n) || materialFromRegion(n) || '';
    matCache.set(n, t);
    return t;
  };
  const cutAtFlatIdx = (orig, flatIdx) => {
    const s = String(orig || '');
    let seen = 0;
    for (let i = 0; i < s.length; i++) {
      if (!/\s/.test(s[i])) {
        if (seen >= flatIdx) return s.slice(0, i);
        seen++;
      }
    }
    return s;
  };
  questions.forEach((q, qi) => {
    const nums = handoutRefMaterialNums(q.stem);
    if (!nums.length) return;
    const mats = [];
    nums.forEach(n => { const t = getMaterial(n); if (t) mats.push(t); });
    if (!mats.length) return;
    if (!q.extraText) q.extraText = mats.join('\n\n');
    let sf = normQ(q.stem);
    for (const t of mats) {
      const probe = normQ(t).slice(0, 24);
      if (probe.length < 8) continue;
      const idx = sf.indexOf(probe);
      if (idx > 0) { q.stem = cutAtFlatIdx(q.stem, idx).trim(); sf = normQ(q.stem); }
    }
  });

  // 未在题干写明「材料N」的题目：按页收集相邻材料正文页；同一材料下的后续题干沿用同一份材料
  {
    let lastGroupMat = '';
    questions.forEach((q, qi) => {
      if (q.extraText) { lastGroupMat = q.extraText; return; }
      const p = qPage.get(qi);
      if (p == null) { if (lastGroupMat) q.extraText = lastGroupMat; return; }
      let prevP = -1, nextP = pages.length;
      questions.forEach((_, j) => {
        if (j === qi) return;
        const pj = qPage.get(j);
        if (pj == null) return;
        if (pj < p && pj > prevP) prevP = pj;
        if (pj > p && pj < nextP) nextP = pj;
      });
      const collectProse = (a, b) => {
        const list = [];
        for (let i = a + 1; i < b; i++) {
          const pg = pages[i];
          if (!pg || pg.noise || pg.prompt) continue;
          if (handoutPageIsProse(pg)) list.push(pg);
        }
        return joinProse(list);
      };
      let txt = prevP >= 0 ? collectProse(prevP, p) : '';
      if (!txt) txt = collectProse(p, nextP);
      if (!txt) txt = lastGroupMat;
      if (txt) { q.extraText = txt; lastGroupMat = txt; }
    });
  }

  // 2) 主观题参考答案：把答案页（答案要点 / 摘要 / 辨析判断）合并；无独立答案页的写作类用范文段落 + 提纲
  const formatAnswerBlock = (text) => {
    const flat = String(text || '').replace(/\s*\n\s*/g, '').trim();
    if (!flat) return '';
    return flat
      .replace(/\s*(?=[（(]\s*\d{1,2}\s*[)）]\s*A\s*[:：])/g, '\n')
      .replace(/\s*(?=B\s*[:：])/g, '\n')
      .replace(/\s*(?=或者\s*(?:正确|错误|对|错|√|×))/g, '\n')
      .replace(/^\n+/, '')
      .trim();
  };
  const pageRichText = (pg) => {
    const paras = [];
    let cur = '';
    const flush = () => { if (cur.trim()) paras.push(cur.trim()); cur = ''; };
    for (const line of pg.lines) {
      if (/^【\d{2,4}】$/.test(line)) continue; // 字数标注（如【540】）
      const lm = line.match(/^【([^】]{1,18})】\s*(.*)$/);
      if (lm) { flush(); paras.push('【' + lm[1] + '】'); if (lm[2]) cur = lm[2]; continue; }
      cur += line;
    }
    flush();
    return paras.join('\n');
  };
  const pageOutlineText = (pg) => pg.lines.filter(l => !/^【\d{2,4}】$/.test(l)).join('\n');

  questions.forEach((q, qi) => {
    if (Array.isArray(q.options) && q.options.length) return; // 客观题答案走答案解析区
    if (q.answer) return;
    const p = qPage.get(qi);
    if (p == null) return;
    const end = nextPromptAfter(p, normQ(q.stem).slice(0, 30));
    const answers = [];
    const prosePages = [];
    const outlinePages = [];
    for (let i = p + 1; i < end; i++) {
      const pg = pages[i];
      if (!pg || pg.noise) continue;
      const ah = handoutAnswerHead(pg);
      if (ah) { const t = formatAnswerBlock(ah.text); if (t) answers.push(t); continue; }
      if (HANDOUT_ANSWER_ITEM_RE.test(pg.lines[0] || '')) { const t = formatAnswerBlock(pg.text); if (t) answers.push(t); continue; }
      if (HANDOUT_JUDGE_ANSWER_RE.test(pg.lines[0] || '')) { const t = formatAnswerBlock(pg.text); if (t) answers.push(t); continue; }
      if (pg.prompt) continue;
      if (handoutPageIsProse(pg)) { prosePages.push(pg); continue; }
      if (handoutPageIsOutline(pg)) { outlinePages.push(pg); continue; }
    }
    if (answers.length) { q.answer = answers.join('\n').trim(); return; }
    if (prosePages.length) {
      const ans = prosePages.map(pageRichText).filter(Boolean).join('\n\n').trim();
      if (ans) q.answer = ans;
      if (!q.analysis && outlinePages.length) {
        const ana = outlinePages.map(pageOutlineText).filter(Boolean).join('\n\n').trim();
        if (ana) q.analysis = ana;
      }
    }
  });
}

/* ============================================================
 * 通用「一篇材料多个题干」材料提取（普通文本 / Word / 常规 PDF 均适用）
 * - 支持带标题的材料块：「材料1：」「材料一：」「给定资料2：」「资料：」
 * - 支持材料引导语：「阅读以下材料，回答1~3题」→ 其后的正文段落归为材料
 * - 支持没有标题、直接写在第一题前面的卷首材料（正文段落）
 * - 题干写明「材料N / 材料一 / 给定资料2」按编号对应；未写编号的题干按位置沿用前面那份材料
 * - 材料若被误并进上一题题干，会从题干里剪掉；已有 extraText（如分页讲义解析结果）不覆盖
 * ============================================================ */
const GEN_MAT_HEAD_RE = /^(?:[（(【\[]\s*)?(?:给定|阅读|参考)?(?:材料|资料)\s*([0-9一二三四五六七八九十两]{1,3})?\s*(?:[】\])）])?\s*(?:[:：.、．]\s*(.*)|$)/;
const GEN_MAT_INTRO_RE = /^(?:请)?(?:阅读|根据|结合|参考)(?:以下|下面|下列|给定|所给)?(?:的)?(?:材料|资料|文字|短文)(?:[，,。：:、\s]|并|回答|完成|作答|写)/;

function enrichSharedMaterials(rawText, bodyLines, questions, blockStartLines) {
  const lines = bodyLines || [];
  if (!lines.length || !questions.length) return;
  const blockStarts = new Set(blockStartLines || []);
  const firstBlockLine = (blockStartLines && blockStartLines.length)
    ? Math.min(...blockStartLines.filter(n => typeof n === 'number'))
    : lines.length;
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  const isOptLine = (l) => /^[A-H]\s*[.、．:：)）]?\s*\S/.test(String(l || '').trim());
  const isBreakLine = (l) => !String(l || '').trim() || /^\s*\f\s*$/.test(String(l || ''));
  const isNoise = (l) => {
    const t = String(l || '').trim();
    if (!t || isPageNoise(t)) return true;
    const flat = norm(t);
    if (/^(?:今日作业|复盘[:：]?)/.test(flat)) return true;
    if (/试卷试题分配$/.test(flat)) return true;
    if (/^--?\s*\d+\s*min/i.test(t)) return true;
    return false;
  };
  const isStopLine = (l) => {
    const t = String(l || '').trim();
    if (!t) return true;
    if (parseSectionHeading(t)) return true;
    if (GEN_MAT_HEAD_RE.test(t)) return true;
    if (GEN_MAT_INTRO_RE.test(t)) return true;
    if (ANSWER_HEAD_RE.test(t)) return true;
    if (/^(?:【\s*)?(?:参考|正确|标准)?(?:答案|解析|分析)(?:解析|要点)?\s*(?:】|[:：]|$)/.test(t)) return true;
    if (/^(?:【\s*(?:参考答案|正确答案|标准答案|答案解析|答案)\s*】|\[\s*(?:参考答案|正确答案|标准答案|答案)\s*\])/.test(t)) return true;
    if (isOptLine(t)) return true;
    if (HANDOUT_OUTLINE_LINE_RE.test(t)) return true;
    if (/^(?:段|段落|部分)\s*[0-9一二三四五六七八九十]+\s*[:：]/.test(t)) return true;
    if (/^【\d{2,4}】$/.test(t)) return true;
    return false;
  };
  const isPreSkip = (l, li) => {
    const t = String(l || '').trim();
    if (!t || isNoise(t)) return true;
    if (blockStarts.has(li)) return true;
    if (parseSectionHeading(t)) return true;
    if (isStopLine(t)) return true;
    if (matchQuestionStart(t)) return true;
    if (/^(?:联考|事业单位|综合应用能力|职业能力倾向测验|考试时间|注意事项|满分|姓名|准考证|试卷|真题|模拟|参考答案)/.test(t)) return true;
    if (/--?\s*\d+\s*min/i.test(t)) return true;
    if (/（\s*\d+\s*分\s*）/.test(t) && t.length < 40) return true;
    return false;
  };

  const joinChunks = (chunks) => {
    let out = '';
    chunks.forEach(c => {
      const s = String(c || '').trim();
      if (!s) return;
      if (!out) { out = s; return; }
      out += /[。！？；…）】”"』」.!?]$/.test(out) ? '\n' + s : s;
    });
    return out;
  };

  const mats = [];
  let cur = null;
  const flushCurChunk = () => {
    if (cur && cur.cur && cur.cur.trim()) {
      cur.chunks.push(cur.cur.trim());
      cur.cur = '';
    }
  };
  const closeCur = () => {
    if (!cur) return;
    flushCurChunk();
    const body = joinChunks(cur.chunks);
    if (body) {
      const full = cur.headLine ? (cur.headLine + '\n' + body) : body;
      mats.push({ num: cur.num, explicit: cur.explicit, startLine: cur.startLine, endLine: cur.endLine, text: full });
    }
    cur = null;
  };

  // 卷首材料（没有「材料：」标题）
  const pre = { chunks: [], cur: '' };
  let preStartLine = -1, preEndLine = -1, preLineCount = 0;
  let explicitBeforeFirst = false;
  const flushPreChunk = () => {
    if (pre.cur && pre.cur.trim()) { pre.chunks.push(pre.cur.trim()); pre.cur = ''; }
  };

  for (let li = 0; li < lines.length; li++) {
    const rawLine = String(lines[li] || '');
    const line = rawLine.trim();
    if (isBreakLine(rawLine)) {
      if (cur) cur.pendingBreak = true;
      if (li < firstBlockLine) flushPreChunk();
      continue;
    }
    const atBlockStart = blockStarts.has(li);
    if (!atBlockStart) {
      const hm = line.match(GEN_MAT_HEAD_RE);
      if (hm) {
        closeCur();
        const wordPart = line.slice(0, hm[0].length);
        const prefix = /资料/.test(wordPart) && !/材料/.test(wordPart) ? '资料' : '材料';
        const label = hm[1] || '';
        cur = {
          num: parseMaterialNum(label), explicit: true, headLine: `${prefix}${label}：`,
          chunks: [], cur: '', startLine: li, endLine: li, pendingBreak: false,
        };
        if (li < firstBlockLine) explicitBeforeFirst = true;
        const rest = (hm[2] || '').trim();
        if (rest) { cur.cur = rest; cur.endLine = li; }
        continue;
      }
      if (GEN_MAT_INTRO_RE.test(line)) {
        closeCur();
        cur = { num: 0, explicit: false, headLine: '', chunks: [], cur: '', startLine: li, endLine: li, pendingBreak: false };
        if (li < firstBlockLine) explicitBeforeFirst = true;
        continue;
      }
    }
    if (atBlockStart) {
      closeCur();
      if (li < firstBlockLine) flushPreChunk();
      continue;
    }
    if (cur) {
      if (isNoise(line)) continue;
      if (isStopLine(line)) { closeCur(); continue; }
      if (cur.pendingBreak) { flushCurChunk(); cur.pendingBreak = false; }
      cur.cur += line;
      cur.endLine = li;
      continue;
    }
    // 第一题之前的正文段落：作为无标题的卷首材料候选
    if (li < firstBlockLine && !explicitBeforeFirst) {
      if (isPreSkip(line, li) || line.length < 8) { flushPreChunk(); continue; }
      if (preStartLine < 0) preStartLine = li;
      preLineCount++;
      preEndLine = li;
      pre.cur += line;
    }
  }
  closeCur();
  if (pre.cur && pre.cur.trim()) { pre.chunks.push(pre.cur.trim()); pre.cur = ''; }
  if (!explicitBeforeFirst && preLineCount >= 2) {
    const preText = joinChunks(pre.chunks);
    if (norm(preText).length >= 60 && !/^(?:联考|事业单位|综合应用能力|职业能力倾向测验)/.test(preText)) {
      mats.push({ num: 0, explicit: false, startLine: preStartLine, endLine: preEndLine, text: preText });
    }
  }
  if (!mats.length) return;

  const byNum = new Map();
  mats.forEach(m => { if (m.num > 0 && !byNum.has(m.num)) byNum.set(m.num, m); });
  const sorted = mats.slice().sort((a, b) => a.startLine - b.startLine);
  const scopeOf = (lineNo) => {
    let hit = null;
    for (const m of sorted) { if (m.startLine < lineNo) hit = m; else break; }
    return hit;
  };
  const cutFlat = (orig, flatIdx) => {
    const s = String(orig || '');
    let seen = 0;
    for (let i = 0; i < s.length; i++) {
      if (!/\s/.test(s[i])) {
        if (seen >= flatIdx) return s.slice(0, i);
        seen++;
      }
    }
    return s;
  };

  questions.forEach(q => {
    const qStart = typeof q._startLine === 'number' ? q._startLine : -1;
    if (!q.extraText) {
      const refs = handoutRefMaterialNums(q.stem);
      let txt = '';
      if (refs.length) {
        const picked = [];
        refs.forEach(n => { const m = byNum.get(n); if (m && !picked.includes(m)) picked.push(m); });
        if (picked.length) txt = picked.map(m => m.text).join('\n\n');
      }
      if (!txt && qStart >= 0) {
        const sc = scopeOf(qStart);
        if (sc) txt = sc.text;
      }
      if (txt) q.extraText = txt;
    }
    // 材料正文若被误并进题干，剪掉（保留题干自身文字）
    if (q.stem) {
      let sf = norm(q.stem);
      for (const m of mats) {
        const probe = norm(m.text).slice(0, 24);
        if (probe.length < 10) continue;
        const idx = sf.indexOf(probe);
        if (idx > 0) {
          q.stem = cutFlat(q.stem, idx).trim();
          sf = norm(q.stem);
        }
      }
    }
  });
}

export function parsePaperText(rawText, opts = {}) {
  const answerMode = opts.answerMode || 'auto';
  const typeMode = opts.typeMode || 'auto';
  let text = String(rawText || '').replace(/\r\n?/g, '\n').replace(/\u3000/g, ' ');
  text = injectStandalonePromptPages(text);
  const errors = [];
  if (!text.trim()) {
    return { questions: [], errors: ['没有可解析的文字'], mode: 'none', modeLabel: '无内容', stats: { total: 0, answered: 0, unanswered: 0, sections: 0 } };
  }
  const lines = text.split('\n');
  let ansHeadIdx = findAnswerSectionIndex(lines);
  let bodyLines, answerText;
  if (ansHeadIdx >= 0) {
    bodyLines = lines.slice(0, ansHeadIdx);
    answerText = lines.slice(ansHeadIdx + 1).join('\n').trim();
  } else {
    const keyIdx = findTrailingAnswerKeyStart(lines);
    ansHeadIdx = keyIdx;
    bodyLines = keyIdx >= 0 ? lines.slice(0, keyIdx) : lines;
    answerText = keyIdx >= 0 ? lines.slice(keyIdx).join('\n').trim() : '';
  }

  const { blocks, sections, sharedAnswers, blockStartLines } = parseBodyLines(bodyLines);
  if (!blocks.length) {
    return { questions: [], errors: ['没有识别到带题号的题目（需形如「1. 题干」并按行排列）'], mode: 'none', modeLabel: '未识别到题目', stats: { total: 0, answered: 0, unanswered: 0, sections: 0 } };
  }
  const parsedBlocks = blocks.map(parseBlock).filter(Boolean);
  if (!parsedBlocks.length) {
    return { questions: [], errors: ['识别到题号但题干为空'], mode: 'none', modeLabel: '未识别到题目', stats: { total: 0, answered: 0, unanswered: 0, sections: 0 } };
  }

  // 自动判断答案布局
  let mode = answerMode;
  let autoNote = '';
  if (mode === 'auto') {
    const inlineCount = parsedBlocks.filter(b => b.answerRaw).length;
    const secChunks = answerText ? splitAnswerSections(answerText) : [];
    const secMatched = sections.length >= 2 && secChunks.filter(c => c.title).length >= 2;
    if (answerText && ansHeadIdx >= 0 && ANSWER_HEAD_RE.test((lines[ansHeadIdx] || '').trim()) && secMatched) mode = 'section';
    else if (answerText) mode = inlineCount >= parsedBlocks.length ? 'each' : 'bottom';
    else if (sharedAnswers.size) mode = 'section';
    else if (inlineCount > 0) mode = 'each';
    else mode = 'none';
    autoNote = `自动判断：${modeLabelOf(mode)}`;
  }
  const modeLabel = modeLabelOf(mode);

  // 给原始解析结果先默认归一化类型/答案（用于内联答案）
  const sheetBottom = answerText ? parseAnswerSheet(answerText) : null;

  let questions = parsedBlocks.map(b => {
    const sec = b.sectionIndex >= 0 ? sections[b.sectionIndex] : null;
    const type = inferType(b, sec ? sec.hint : '', typeMode);
    let sectionTitle = sec ? sec.title : '';
    // 独立主观题（辨析/论证评价/写作/摘要…）不应沿用上一个选择题章节
    if (!(b.options || []).length) {
      const st = String(b.stem || '');
      const km = st.match(/(辨析题|论述题|简答题|写作题|论证评价题|科技实务题|文章写作|名词解释|判断题)/);
      if (km) sectionTitle = km[1];
      else if (/自拟题目|写一篇.{0,8}(?:议论文|文章|作文)/.test(st)) sectionTitle = '文章写作';
      else if (/摘要/.test(st)) sectionTitle = '科技文献阅读';
    }
    const q = {
      num: b.num,
      type,
      stem: b.stem,
      options: type === 'judge' ? [] : b.options.map((o, i) => ({ key: optionKeyAt(i), text: o.text })),
      answer: normalizeFinalAnswer(type, b.answerRaw),
      analysis: b.analysis,
      sectionIndex: b.sectionIndex,
      section: sectionTitle,
      meta: b.meta || {},
      inlineAnswer: normalizeFinalAnswer(type, b.answerRaw),
      _startLine: b.startLine,
    };
    if (type === 'multiple' && q.answer && /^[A-H](,[A-H])*$/.test(q.answer) && !q.answer.includes(',')) {
      // 多选题答案至少保留原样（单个字母也可能是只选一个）
    }
    return q;
  });

  const applyAns = (q, a) => {
    if (!a) return false;
    const type = q.type;
    let ans = normalizeFinalAnswer(type, a.answer);
    if (!ans) return false;
    q.answer = ans;
    if (a.analysis && !q.analysis) q.analysis = a.analysis;
    if (!q.meta) q.meta = {};
    if (a.year && !q.meta.year) q.meta.year = String(a.year);
    if (a.region && !q.meta.region) q.meta.region = String(a.region);
    if (a.correctRate != null && q.meta.correctRate == null) q.meta.correctRate = a.correctRate;
    return true;
  };

  if (mode === 'none') {
    questions.forEach(q => { q.answer = ''; });
  } else if (mode === 'each') {
    // 每题自带的「答案：」优先；缺的再从答案区按题号/顺序补
    const need = questions.filter(q => !q.answer);
    if (need.length && sheetBottom) {
      let matched = 0;
      questions.forEach((q, i) => {
        if (q.answer) return;
        let a = sheetBottom.map.get(q.num) || sheetBottom.map.get(i + 1);
        if (!a && !sheetBottom.map.size && sheetBottom.seq[i]) a = sheetBottom.seq[i];
        if (a && applyAns(q, a)) matched++;
      });
      if (!matched && sheetBottom.map.size) {
        // 题号不匹配时按出现顺序补齐
        sheetBottom.entries.forEach((e, i) => {
          if (questions[i] && !questions[i].answer) applyAns(questions[i], e);
        });
      }
    }
  } else if (mode === 'bottom') {
    questions.forEach(q => { q.answer = ''; }); // 以底部答案区为准
    if (!sheetBottom) {
      errors.push('没有找到答案区（如「参考答案」标题），已保留内联答案');
      questions.forEach(q => { if (q.inlineAnswer) q.answer = q.inlineAnswer; });
    } else {
      let matched = 0;
      questions.forEach((q, i) => {
        let a = sheetBottom.map.get(q.num);
        if (!a) a = sheetBottom.map.get(i + 1);
        if (!a && !sheetBottom.map.size && sheetBottom.seq[i]) a = sheetBottom.seq[i];
        if (a && applyAns(q, a)) matched++;
      });
      if (!matched && sheetBottom.map.size) {
        sheetBottom.entries.forEach((e, i) => { if (questions[i]) applyAns(questions[i], e); });
      }
      if (!matched && !sheetBottom.seq.length && sheetBottom.single && questions.length === 1) {
        applyAns(questions[0], sheetBottom.single);
      }
      if (!questions.some(q => q.answer)) errors.push('答案区里的内容没能匹配到题号');
    }
  } else if (mode === 'section') {
    // 章节共用答案：章节答案块 / 章节里「本节答案：」/ 内联逐题答案
    questions.forEach(q => { q.answer = q.inlineAnswer || ''; });
    if (answerText) {
      const chunks = splitAnswerSections(answerText);
      const titled = chunks.filter(c => c.title);
      const secList = sections.map((s, i) => ({ i, title: s.title })).filter(s => questions.some(q => q.sectionIndex === s.i));
      const chunkForSection = new Map();
      if (titled.length) {
        // 先按标题匹配，再按顺序匹配
        const used = new Set();
        secList.forEach(sec => {
          const norm = x => String(x || '').replace(/[\s:：、.．（）()]/g, '');
          const hit = titled.find((c, idx) => !used.has(idx) && (norm(c.title) === norm(sec.title) || norm(c.title).includes(norm(sec.title)) || norm(sec.title).includes(norm(c.title))));
          if (hit) { used.add(titled.indexOf(hit)); chunkForSection.set(sec.i, hit); }
        });
        if (chunkForSection.size === 0 && titled.length >= secList.length) {
          secList.forEach((sec, idx) => { if (titled[idx]) chunkForSection.set(sec.i, titled[idx]); });
        }
      } else if (chunks.length === 1 && chunks[0].text) {
        // 没有章节标题的答案区：退回全卷题号匹配
        const sheet = parseAnswerSheet(answerText);
        questions.forEach((q, i) => {
          if (q.answer) return;
          let a = sheet.map.get(q.num) || sheet.map.get(i + 1) || (!sheet.map.size ? sheet.seq[i] : null);
          if (a) applyAns(q, a);
        });
      }
      // 按章节块套答案
      secList.forEach(sec => {
        const secQs = questions.filter(q => q.sectionIndex === sec.i);
        if (!secQs.length) return;
        const shared = sharedAnswers.get(sec.i);
        const chunk = chunkForSection.get(sec.i);
        if (shared) {
          secQs.forEach(q => { if (!q.answer) applyAns(q, shared); });
          return;
        }
        if (!chunk || !chunk.text) return;
        const sheet = parseAnswerSheet(chunk.text);
        const needQ = secQs.filter(q => !q.answer);
        if (!needQ.length) return;
        if (sheet.map.size) {
          let matched = 0;
          secQs.forEach((q, idx) => {
            if (q.answer) return;
            const a = sheet.map.get(q.num) || sheet.map.get(idx + 1) || sheet.map.get(needQ.indexOf(q) + 1);
            if (a && applyAns(q, a)) matched++;
          });
          if (!matched) sheet.entries.forEach((e, i) => { if (secQs[i] && !secQs[i].answer) applyAns(secQs[i], e); });
        } else if (sheet.seq.length) {
          if (sheet.seq.length === 1) {
            secQs.forEach(q => { if (!q.answer) applyAns(q, sheet.seq[0]); });
          } else {
            needQ.forEach((q, i) => { if (sheet.seq[i]) applyAns(q, sheet.seq[i]); });
          }
        } else if (sheet.single) {
          // 一章/一节一个答案：组内未单独给答案的题目共用
          secQs.forEach(q => { if (!q.answer) applyAns(q, sheet.single); });
        }
      });
    } else if (sharedAnswers.size) {
      questions.forEach(q => {
        const a = sharedAnswers.get(q.sectionIndex);
        if (a) applyAns(q, a);
      });
    } else if (!questions.some(q => q.answer)) {
      // 没有独立答案区、也没有内联答案，但章节标题里可能带「答案：A」；已由 sharedAnswers 处理
      errors.push('没有找到章节答案（请在答案区用「第一章：答案」或「本节答案：…」）');
    }
    // 有些文件把每章答案依次附在正文最后一题后面；若仍全空，尝试按底部题号再兜底一次
    if (!questions.some(q => q.answer) && sheetBottom) {
      questions.forEach((q, i) => {
        const a = sheetBottom.map.get(q.num) || sheetBottom.map.get(i + 1);
        if (a) applyAns(q, a);
      });
    }
  }

  // 清理答案残留符号（例如选择题答案带括号）
  questions.forEach(q => {
    if (q.type === 'single' && /^[A-H]$/.test(q.answer)) return;
    if (q.type === 'multiple' && /^[A-H](,[A-H])+$/.test(q.answer)) return;
    if (q.type === 'judge' && (q.answer === '对' || q.answer === '错')) return;
    q.answer = String(q.answer || '').trim().replace(/^[（(]\s*|\s*[)）]$/g, '');
  });

  // 讲义/幻灯片 PDF 常有同一道题重复多页（原题页、答案页、讲解页）：按题干+选项去重并合并答案/年份/正确率
  {
    const sigOf = (q) => {
      const norm = (x) => String(x || '')
        .replace(/[（(]\s*[A-Ha-h]{0,4}\s*[)）]/g, '（）')
        .replace(/[\s，,。．.、；;：:？?！!“”"']/g, '')
        .toLowerCase();
      return norm(q.stem) + '||' + (q.options || []).map(o => norm(o.text)).join('|');
    };
    const normStem = (x) => String(x || '')
      .replace(/[（(]\s*[A-Ha-h]{0,4}\s*[)）]/g, '（）')
      .replace(/[\s，,。．.、；;：:？?！!“”"']/g, '')
      .toLowerCase();
    const mergeInto = (old, q) => {
      if (!old.answer && q.answer) old.answer = q.answer;
      if (!old.analysis && q.analysis) old.analysis = q.analysis;
      if (!old.meta) old.meta = {};
      const qm = q.meta || {};
      for (const k of Object.keys(qm)) {
        if (old.meta[k] == null || old.meta[k] === '') old.meta[k] = qm[k];
      }
      if ((!old.options || !old.options.length) && q.options && q.options.length) old.options = q.options;
      // 无选项主观题：保留更简短干净的题干（不带讲义备注尾巴）
      if (!(old.options || []).length && q.stem && old.stem && q.stem.length < old.stem.length && normStem(old.stem).includes(normStem(q.stem))) old.stem = q.stem;
    };
    const kept = [];
    const bySig = new Map();
    for (const q of questions) {
      const sig = sigOf(q);
      if (bySig.has(sig)) { mergeInto(bySig.get(sig), q); continue; }
      // 无选项重复页：一页题干带讲解尾注、另一页没有，按包含关系合并
      const ns = normStem(q.stem);
      let loose = null;
      if (!(q.options || []).length && ns.length >= 8) {
        for (const k of kept) {
          if ((k.options || []).length) continue;
          const ks = normStem(k.stem);
          if (ks.length >= 8 && (ns.includes(ks) || ks.includes(ns))) { loose = k; break; }
        }
      }
      if (loose) { mergeInto(loose, q); continue; }
      bySig.set(sig, q);
      kept.push(q);
    }
    questions = kept;
  }

  // 分页讲义：补全材料（专属内容）与主观题参考答案（非分页文本自动跳过）
  try { enrichPagedHandout(rawText, questions); } catch (e) { console.warn('[quizPaperParse] 分页讲义补全材料/答案失败', e); }
  // 通用「一篇材料多个题干」：无标题/无编号引用/材料夹在题干之间等布局，补齐缺材料的题目
  try { enrichSharedMaterials(rawText, bodyLines, questions, blockStartLines); } catch (e) { console.warn('[quizPaperParse] 共享材料补全失败', e); }
  questions.forEach(q => { delete q._startLine; });

  const stats = {
    total: questions.length,
    answered: questions.filter(q => q.answer && q.answer !== '').length,
    unanswered: questions.filter(q => !q.answer).length,
    sections: new Set(questions.map(q => q.section || '').filter(Boolean)).size,
  };
  return { questions, errors, mode, modeLabel, autoNote, stats, sections };
}

function modeLabelOf(mode) {
  return ({
    none: '文件中没有答案',
    each: '一题一答案',
    section: '按章/节共用答案',
    bottom: '答案放在所有题干后',
    auto: '自动识别',
  })[mode] || mode;
}

// ============================================================
// Excel / CSV 行 → 试卷文本（按表头把列映射成题目块）
// ============================================================
function normHeader(s) {
  return String(s == null ? '' : s).replace(/[\s　]/g, '').replace(/[（(].*?[)）]/g, '').toLowerCase();
}
function detectHeaderRow(cells) {
  const map = { stem: -1, options: [], optionRaw: -1, answer: -1, analysis: -1, points: -1, folder: -1, year: -1, date: -1, source: -1, difficulty: -1, type: -1 };
  const seqOpts = [];
  cells.forEach((raw, idx) => {
    const h = normHeader(raw);
    if (!h) return;
    if (/^(?:题干|题目|问题|试题|题目内容|题干内容|question|stem|title|题目描述)$/.test(h) || (/题干|题目|问题/.test(h) && !/答案|解析|分类|选项|题型|来源|年份|难度/.test(h))) {
      if (map.stem < 0) map.stem = idx; return;
    }
    let om = h.match(/^(?:选项|option)?([a-h])$/i) || h.match(/^(?:选项|option)([a-h])$/i);
    if (om) { map.options.push([idx, om[1].toUpperCase()]); return; }
    om = h.match(/^(?:选项|option)([1-8])$/i);
    if (om) { seqOpts.push([idx, 'ABCDEFGH'[parseInt(om[1], 10) - 1]]); return; }
    if (/^(?:选项|options?)$/.test(h)) { map.optionRaw = idx; return; }
    if (/答案|answer/.test(h) && !/解析|分析|解释/.test(h)) { map.answer = idx; return; }
    if (/解析|分析|解释|explanation|analysis/.test(h)) { map.analysis = idx; return; }
    if (/考点|知识点|标签|tag|point/.test(h)) { map.points = idx; return; }
    if (/分类|文件夹|章节|folder|category/.test(h)) { map.folder = idx; return; }
    if (/^(?:年份|年度|year)$/.test(h)) { map.year = idx; return; }
    if (/日期|时间|date/.test(h)) { map.date = idx; return; }
    if (/来源|出处|试卷|source/.test(h)) { map.source = idx; return; }
    if (/难度|difficulty/.test(h)) { map.difficulty = idx; return; }
    if (/^(?:题型|类型|type)$/.test(h)) { map.type = idx; return; }
  });
  if (seqOpts.length) map.options.push(...seqOpts);
  // 按字母顺序排选项列
  map.options.sort((a, b) => a[1].localeCompare(b[1]));
  return map;
}

function stripOptionPrefix(text, key) {
  return String(text || '').replace(new RegExp('^\\s*[（(]?\\s*' + key + '\\s*[)）]?\\s*[.、．:：]\\s*'), '').trim();
}
function stripNumberPrefix(text) {
  return String(text || '').replace(/^\s*(?:第\s*)?\d{1,4}\s*(?:题)?\s*[.、．)）:：]\s*/, '').trim();
}

/** 把 Excel/CSV 的行数组转换成可交给 parsePaperText 的带编号题块文本；没有表头则按普通文本行拼接 */
export function rowsToPaperText(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const normRows = rows.map(r => (r || []).map(c => String(c == null ? '' : c).replace(/\s+/g, ' ').trim()));
  let headerIdx = -1, map = null;
  for (let i = 0; i < Math.min(normRows.length, 4); i++) {
    const r = normRows[i];
    if (!r.some(Boolean)) continue;
    const m = detectHeaderRow(r);
    if (m.stem >= 0 && (m.answer >= 0 || m.options.length >= 2 || m.analysis >= 0 || m.points >= 0 || m.type >= 0)) {
      headerIdx = i; map = m; break;
    }
  }
  if (!map) {
    // 没表头：把每行非空单元格按空格连接成普通文本（如果本来就是自然语言试卷则直接可用）
    return normRows.map(r => r.filter(Boolean).join(' ')).filter(Boolean).join('\n');
  }
  const blocks = [];
  let n = 1;
  const dataRows = normRows.slice(headerIdx + 1);
  for (const r of dataRows) {
    if (!r.some(Boolean)) continue;
    const stemRaw = r[map.stem] || '';
    if (!stemRaw) continue;
    const lines = [];
    if (map.type >= 0 && r[map.type]) lines.push(`题型：${r[map.type]}`);
    lines.push(`${n}. ${stripNumberPrefix(stemRaw)}`);
    let opts = map.options.map(([idx, key]) => ({ key, text: stripOptionPrefix(r[idx] || '', key) })).filter(o => o.text);
    if (!opts.length && map.optionRaw >= 0 && r[map.optionRaw]) {
      const oe = detectHeaderRow([]); void oe;
      const rawOpts = r[map.optionRaw];
      // 「A. xx B. yy」或「xx|yy|zz」都尽量识别
      if (/[A-H]\s*[.、．)）:：]/.test(rawOpts)) {
        const { options } = splitOptions(rawOpts);
        opts = options;
      } else if (rawOpts.includes('|')) {
        opts = rawOpts.split('|').map(s => s.trim()).filter(Boolean).map((t, i) => ({ key: optionKeyAt(i), text: t }));
      }
    }
    opts.forEach(o => lines.push(`${o.key}. ${o.text}`));
    if (map.answer >= 0 && r[map.answer]) lines.push(`答案：${r[map.answer]}`);
    if (map.analysis >= 0 && r[map.analysis]) lines.push(`解析：${r[map.analysis]}`);
    if (map.points >= 0 && r[map.points]) lines.push(`考点：${r[map.points]}`);
    if (map.folder >= 0 && r[map.folder]) lines.push(`分类：${r[map.folder]}`);
    if (map.year >= 0 && r[map.year]) lines.push(`年份：${r[map.year]}`);
    if (map.date >= 0 && r[map.date]) lines.push(`日期：${r[map.date]}`);
    if (map.source >= 0 && r[map.source]) lines.push(`来源：${r[map.source]}`);
    if (map.difficulty >= 0 && r[map.difficulty]) lines.push(`难度：${r[map.difficulty]}`);
    blocks.push(lines.join('\n'));
    n++;
  }
  return blocks.join('\n\n');
}

/** CSV 文本 → 行数组（支持引号、逗号、换行） */
export function parseCsvRows(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// 供文件解析器复用的小工具
export const parseHelpers = { normalizeJudgeToken, optionKeyAt };
