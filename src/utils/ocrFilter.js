// src/utils/ocrFilter.js
// OCR 结果清洗：丢弃低置信度碎片、纯符号和疑似随机乱码，只保留像正常文字的内容。
// 背景：图片里的图形/噪点也会被 Tesseract 硬“认”成 ABR / xzgGY / i4 / ! | 这类碎片，
// 直接插进正文毫无意义。这里按 Tesseract 的词级置信度 + 字符构成 + 版面间距统一过滤。
// 返回：{ ok, text, reason?, conf?, ratio?, stats?, lowQuality? }

const CJK_CHAR_RE = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/;
// 纯常见标点（可贴到前一个词后面保留句读）
const PUNCT_ONLY_RE = /^[.,;:!?、。，；：！？…—"'“”‘’()\[\]{}（）《》<>%]+$/;
// 纯数学/关系运算符（公式里的 = + - × ÷ 等；保留它们，但不算作“文字证据”）
const OP_ONLY_RE = /^[=+\-×÷±<>≤≥≠≈→←⇒⇔~^%]+$/;
// 正常句读/括号/百分号等：不算噪声
const SOFT_PUNCT_RE = /[.,;:!?、。，；：！？…—"'“”‘’()\[\]{}（）《》<>%]/;
// 两端可直接剥掉的噪声符号（保留 - + = / \ # @ $ & * 等可能出现在公式/编号里的符号）
const EDGE_JUNK = new Set('|!?.,:;\'"`~^_—–…·•\\/'.split(''));
// 允许出现在最终文本里的字符（用于计算有效字符占比）
const ALLOWED_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffA-Za-z0-9\s\u3000-\u303f\uff00-\uffef.,!?;:'"()\[\]{}\-—–…·、。，！？；：“”‘’（）《》<>%+=/\\&#@$~*]/;

// 置信度阈值故意放低：平板/手机拍照的光线、倾斜、分辨率差，正常中文/英文置信度常在 40~60，
// 阈值太高会把整页真文字都当成乱码丢掉。乱码主要靠下面的字符构成/间距/孤立碎片规则挡。
const MIN_WORD_CONF = 20;     // 单个词低于这个置信度直接丢（只挡接近 0 的噪声）
const MIN_SEGMENT_CONF = 25;  // 一行/一段平均置信度低于这个丢
const MIN_RESULT_CONF = 25;   // 整张结果平均置信度低于这个丢
const MIN_CJK_CONF = 45;      // 少数字（2~3 个汉字）片段的最低平均置信度；4 字以上整句直接放行
const GAP_SPLIT_FACTOR = 2.2; // 词间距超过字高 2.2 倍视为两段（防止散落碎片互相“壮胆”）

function statsOf(s) {
  let cjk = 0, latin = 0, digit = 0, other = 0;
  for (const ch of s) {
    if (CJK_CHAR_RE.test(ch)) cjk++;
    else if (/[A-Za-z]/.test(ch)) latin++;
    else if (/[0-9]/.test(ch)) digit++;
    else if (!/\s/.test(ch) && !SOFT_PUNCT_RE.test(ch)) other++;
  }
  return { cjk, latin, digit, other, meaningful: cjk + latin + digit };
}

function stripEdge(s) {
  let a = 0, b = s.length;
  const junk = (ch) => EDGE_JUNK.has(ch) || /\s/.test(ch);
  while (a < b && junk(s[a])) a++;
  while (b > a && junk(s[b - 1])) b--;
  return s.slice(a, b);
}

function caseTransitions(s) {
  let t = 0, prev = '';
  for (const ch of s) {
    if (!/[A-Za-z]/.test(ch)) continue;
    const cur = (ch >= 'a' && ch <= 'z') ? 'L' : 'U';
    if (prev && cur !== prev) t++;
    prev = cur;
  }
  return t;
}

function boxOf(b) {
  if (!b) return null;
  if (Array.isArray(b) && b.length >= 4) {
    const [x0, y0, x1, y1] = b.map(Number);
    return [x0, y0, x1, y1].every(Number.isFinite) ? { x0, y0, x1, y1 } : null;
  }
  const x0 = Number(b.x0), y0 = Number(b.y0), x1 = Number(b.x1), y1 = Number(b.y1);
  return [x0, y0, x1, y1].every(Number.isFinite) ? { x0, y0, x1, y1 } : null;
}

function tokenHeight(t) {
  if (!t.bbox) return 0;
  const h = Math.abs(t.bbox.y1 - t.bbox.y0);
  return Number.isFinite(h) ? h : 0;
}

/**
 * 评估单个词：返回 null 表示丢弃；{ punct:true } 表示标点；其余为保留的词
 * 字段：text / conf / bbox / cjk / latin / digit / meaningful / strong / weak
 */
function judgeWord(word) {
  const raw = typeof word === 'string' ? word : ((word && typeof word.text === 'string') ? word.text : '');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const conf = (word && typeof word.confidence === 'number' && isFinite(word.confidence)) ? word.confidence : null;
  const bbox = boxOf(word && word.bbox);

  if (PUNCT_ONLY_RE.test(trimmed)) {
    return { text: trimmed, conf, bbox, punct: true, strong: false, weak: false, meaningful: 0 };
  }
  if (OP_ONLY_RE.test(trimmed)) {
    return { text: trimmed, conf, bbox, op: true, strong: false, weak: false, meaningful: 0 };
  }

  const core = stripEdge(trimmed);
  if (!core) return null;
  const st = statsOf(core);
  if (st.meaningful === 0) return null;
  if (st.other > st.meaningful) return null;

  const base = {
    text: core, conf, bbox,
    cjk: st.cjk, latin: st.latin, digit: st.digit, meaningful: st.meaningful,
  };

  // ---- 含汉字 ----
  if (st.cjk > 0) {
    if (st.cjk >= 2) return { ...base, strong: true, weak: false };
    // 单个汉字：夹着符号/拉丁+数字多半是噪声（如 “-局”“x局4”）
    // 不按单字置信度丢弃：Tesseract 偶尔给正常汉字个位数置信度（如“管”=6.9），丢了会缺字；
    // 是否整段可信交给 isSubstantiveSegment 的整段汉字数与平均置信度判断。
    if (st.other > 0) return null;
    if (st.latin > 0 && st.digit > 0) return null;
    if (st.latin > 0 || st.digit > 0) return { ...base, strong: false, weak: true };
    return { ...base, strong: false, weak: true };
  }

  // ---- 纯数字 ----
  if (st.latin === 0) {
    if (st.digit === 0) return null;
    const digits = core.replace(/[^0-9]/g, '');
    if (digits.length === 1 && conf !== null && conf < MIN_WORD_CONF) return null;
    if (conf !== null && conf < 12) return null;
    if (digits.length >= 2) return { ...base, strong: true, weak: false };
    return { ...base, strong: false, weak: true };
  }

  // ---- 含拉丁字母（可能混数字） ----
  const letters = core.replace(/[^A-Za-z]/g, '');
  const digits = core.replace(/[^0-9]/g, '');
  const allUpper = letters === letters.toUpperCase();
  const hasVowel = /[aeiouyAEIOUY]/.test(letters);

  // 单个字母（O / l / I 这类）
  if (letters.length === 1 && digits.length === 0) {
    if (conf !== null && conf < 25) return null;
    return { ...base, strong: false, weak: true };
  }
  if (conf !== null && conf < MIN_WORD_CONF) return null;
  // xzgGY / abcDE：小写开头后突然连续多个大写
  if (/^[a-z]+[A-Z]{2,}$/.test(letters)) return null;
  // aBcD：短串大小写反复横跳
  if (letters.length >= 3 && letters.length <= 6 && caseTransitions(letters) >= 3 && (conf === null || conf < 75)) return null;
  // i4 / l0：小写字母 + 单个数字的两位串，且置信度偏低（高置信的 2x / x2 等公式片段保留）
  if (letters.length === 1 && digits.length === 1 && /[a-z]/.test(letters) && conf !== null && conf < 55) return null;
  // 无元音的小写/混合大小写串（xzg / qwrty）不像正常单词；全大写按缩写保留（PDF / CPU / HTML）
  if (!hasVowel && letters.length >= 2 && letters.length <= 6 && !allUpper) return null;
  // 字母数字混杂且置信度偏低的短串
  if (digits.length > 0 && letters.length >= 2 && conf !== null && conf < 60) return null;

  return { ...base, strong: letters.length >= 4, weak: false };
}

/** 判断一段（同一行内相邻的一组词）是否够“像正常文字” */
function isSubstantiveSegment(seg) {
  // 非标点、非运算符、非孤立单字/单字母的词
  const evid = seg.filter(t => !t.punct && !t.op && !t.weak);
  const opCount = seg.filter(t => t.op).length;
  const alnumCount = seg.filter(t => !t.punct && !t.op && t.meaningful > 0).length;

  // 汉字按整段累计：Tesseract 的 chi_sim 经常把中文拆成逐字词（“数”“据”“库”），
  // 不能只认“单个词里 ≥2 个汉字”，否则整句中文会被误杀。
  let cjkTotal = 0, cjkConfSum = 0, cjkConfN = 0;
  for (const t of seg) {
    if (t.punct || t.op || !t.cjk) continue;
    cjkTotal += t.cjk;
    if (typeof t.conf === 'number') { cjkConfSum += t.conf; cjkConfN++; }
  }
  const cjkConf = cjkConfN ? cjkConfSum / cjkConfN : null;
  // 2~3 个汉字：需要平均置信度过关（挡住噪点被认成“下一一”这种短词）；
  // 4 个汉字以上：整句基本不可能是噪声，置信度低也保留。
  if (cjkTotal >= 2 && (cjkConf === null || cjkConf >= MIN_CJK_CONF || cjkTotal >= 4)) return true;

  let maxLatin = 0;
  let maxDigit = 0;
  let total = 0;
  let confSum = 0, confN = 0;
  for (const t of evid) {
    if (t.latin > maxLatin) maxLatin = t.latin;
    if (t.digit > maxDigit) maxDigit = t.digit;
    total += t.meaningful;
    if (typeof t.conf === 'number') { confSum += t.conf; confN++; }
  }
  const avgConf = confN ? confSum / confN : null;
  if (avgConf !== null && avgConf < MIN_SEGMENT_CONF) return false;

  // 明确可信：4 个字母以上的词 / 两位以上数字
  if (maxLatin >= 4 || maxDigit >= 2) return true;
  // 公式行（如 x = 5、a + b）：运算符两边至少有 2 个字母数字片段
  if (opCount > 0 && alnumCount >= 2) return true;
  if (!evid.length) return false;
  // 多个短词组合（如 “the cat”），需要总字符足够多；“ABR BE”只有 5 个字符会被挡住
  if (evid.length >= 2 && total >= 6 && (avgConf === null || avgConf >= 60)) return true;
  return false;
}

function joinTokens(seg) {
  let out = '';
  let prevOp = false;
  for (const t of seg) {
    if (!t.text) continue;
    if (!out) { out = t.text; prevOp = !!t.op; continue; }
    const prev = out[out.length - 1];
    const next = t.text[0];
    const prevWord = /[A-Za-z0-9]/.test(prev) || /[.,;:!?%)\]}]/.test(prev);
    const nextWord = /[A-Za-z0-9(\[{]/.test(next);
    if (prevOp || t.op || (prevWord && nextWord)) out += ' ';
    out += t.text;
    prevOp = !!t.op;
  }
  return out.trim();
}

function splitByGap(tokens) {
  const hs = tokens.map(tokenHeight).filter(h => h > 0).sort((a, b) => a - b);
  const medH = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
  if (!medH) return [tokens];
  const segs = [];
  let cur = [];
  let prev = null;
  for (const t of tokens) {
    if (prev && t.bbox && prev.bbox) {
      const gap = t.bbox.x0 - prev.bbox.x1;
      if (gap > Math.max(12, medH * GAP_SPLIT_FACTOR) && cur.length) {
        segs.push(cur);
        cur = [];
      }
    }
    cur.push(t);
    if (t.bbox) prev = t;
  }
  if (cur.length) segs.push(cur);
  return segs;
}

function processStructuredLine(line) {
  const rawWords = Array.isArray(line && line.words) ? line.words : [];
  const tokens = [];
  for (const w of rawWords) {
    const j = judgeWord(w);
    if (!j) continue;
    if (j.punct) {
      if (tokens.length) tokens[tokens.length - 1].text += j.text;
      continue;
    }
    tokens.push(j);
  }
  if (!tokens.length) return { ok: false, text: '', tokens: [] };
  const keptText = [];
  const usedTokens = [];
  for (const seg of splitByGap(tokens)) {
    if (!isSubstantiveSegment(seg)) continue;
    keptText.push(joinTokens(seg));
    usedTokens.push(...seg);
  }
  if (!keptText.length) return { ok: false, text: '', tokens: [] };
  return { ok: true, text: keptText.join('  '), tokens: usedTokens };
}

function processPlainLine(line) {
  const parts = String(line || '').trim().split(/\s+/).filter(Boolean);
  const tokens = [];
  for (const p of parts) {
    const j = judgeWord(p);
    if (!j) continue;
    if (j.punct) {
      if (tokens.length) tokens[tokens.length - 1].text += j.text;
      continue;
    }
    tokens.push(j);
  }
  if (!tokens.length) return { ok: false, text: '', tokens: [] };
  if (!isSubstantiveSegment(tokens)) return { ok: false, text: '', tokens: [] };
  return { ok: true, text: joinTokens(tokens), tokens };
}

function collectStructuredLines(data) {
  if (!data || typeof data !== 'object') return null;
  const lines = [];
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    if (Array.isArray(node.words) && node.words.length) { lines.push(node); return; }
    for (const key of ['blocks', 'paragraphs', 'lines']) {
      if (Array.isArray(node[key])) walk(node[key], depth + 1);
    }
  };
  if (Array.isArray(data.blocks)) walk(data.blocks, 0);
  if (!lines.length && Array.isArray(data.lines)) walk(data.lines, 0);
  if (!lines.length && Array.isArray(data.words) && data.words.length) {
    // v4 扁平 words：按 y 中心聚成行
    const ws = data.words.filter(w => w && boxOf(w.bbox));
    ws.sort((a, b) => (Number(a.bbox.y0) - Number(b.bbox.y0)) || (Number(a.bbox.x0) - Number(b.bbox.x0)));
    const grouped = [];
    for (const w of ws) {
      const b = boxOf(w.bbox);
      const cy = (b.y0 + b.y1) / 2;
      const h = Math.max(1, b.y1 - b.y0);
      const last = grouped[grouped.length - 1];
      if (last && Math.abs(cy - last.cy) <= Math.max(h, last.h) * 0.6) {
        last.words.push(w);
      } else {
        grouped.push({ words: [w], cy, h });
      }
    }
    for (const g of grouped) {
      g.words.sort((a, b) => Number(a.bbox.x0) - Number(b.bbox.x0));
      lines.push({ words: g.words });
    }
  }
  return lines.length ? lines : null;
}

/**
 * 清洗一次 OCR 的完整结果
 * @param {object} data Tesseract 返回的 data（含 blocks/lines/words/confidence 等）
 * @param {string} rawText OCR 原始文本（data.text）
 * @returns {{ok:boolean, text:string, reason?:string, conf?:number|null, ratio?:number, lowQuality?:boolean, stats?:object}}
 */
export function filterOcrResult(data, rawText) {
  const raw = typeof rawText === 'string' ? rawText : (data && typeof data.text === 'string' ? data.text : '');
  if (!raw || !raw.trim()) return { ok: false, text: '', reason: 'empty', lowQuality: false };

  const outLines = [];
  const allTokens = [];
  let structured = null;
  try { structured = collectStructuredLines(data); } catch (e) { structured = null; }

  if (structured && structured.length) {
    for (const line of structured) {
      const r = processStructuredLine(line);
      if (r.ok && r.text) { outLines.push(r.text); allTokens.push(...r.tokens); }
    }
  } else {
    for (const ln of raw.split(/\r?\n/)) {
      const r = processPlainLine(ln);
      if (r.ok && r.text) { outLines.push(r.text); allTokens.push(...r.tokens); }
    }
  }

  const text = outLines.join('\n').trim();
  if (!text) return { ok: false, text: '', reason: 'gibberish', lowQuality: true };

  // 整段平均置信度兜底
  let avgConf = null;
  const confs = allTokens.map(t => t.conf).filter(c => typeof c === 'number' && isFinite(c));
  if (confs.length) avgConf = confs.reduce((a, b) => a + b, 0) / confs.length;
  else if (data && typeof data.confidence === 'number' && isFinite(data.confidence)) avgConf = data.confidence;
  if (avgConf !== null && avgConf < MIN_RESULT_CONF) {
    return { ok: false, text: '', reason: 'low-confidence', conf: avgConf, lowQuality: true };
  }

  // 有效字符占比（防止残留生僻符号）
  const compact = text.replace(/\s+/g, '');
  let allowed = 0;
  for (const ch of compact) if (ALLOWED_CHAR_RE.test(ch)) allowed++;
  const ratio = compact.length ? allowed / compact.length : 0;
  if (ratio < 0.8) {
    return { ok: false, text: '', reason: 'symbols', conf: avgConf, ratio, lowQuality: true };
  }

  const st = statsOf(compact);
  return { ok: true, text, conf: avgConf, ratio, stats: st };
}
