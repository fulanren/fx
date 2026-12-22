// src/utils/visionOcr.js
// 视觉大模型 OCR —— 把图片交给多模态大模型，直接识别表格行列 / 流程层级 / 交叉对应关系。
// 与 Tesseract 的关系：配置了视觉模型且启用时，ocrOnly.js 的 runOCRBlob 优先走本通道；
// 未配置 / 调用失败时回退 Tesseract（离线仍可用）。
// 配置存 localStorage['kg_vision_ai_config']；接口走 OpenAI 兼容 /chat/completions。
// 纯函数部分（prompt 构造 / 响应解析 / HTML 构造）不碰 DOM，便于 node 直接测试。
import { mermaidToGraph, pairsToGraph, buildGraphHtml } from './ocrFlow.js';

// 常见视觉模型预设（baseUrl 均为 OpenAI 兼容端点，用户可完全自定义）
export const VISION_PRESETS = [
  { id: 'dashscope', label: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max', hint: '国内直连，需在百炼开通并获取 API Key' },
  { id: 'glm', label: '智谱 GLM-4V', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-plus', hint: '国内直连，需在智谱开放平台获取 API Key' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', hint: '需海外网络与 API Key' },
  { id: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: '任何兼容 /chat/completions 的服务' },
];

const CONFIG_KEY = 'kg_vision_ai_config';

export function readVisionConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    return {
      enabled: !!c.enabled,
      provider: c.provider || 'dashscope',
      baseUrl: c.baseUrl || '',
      apiKey: c.apiKey || '',
      model: c.model || '',
    };
  } catch (_) {
    return { enabled: false, provider: 'dashscope', baseUrl: '', apiKey: '', model: '' };
  }
}

export function saveVisionConfig(cfg) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      enabled: !!(cfg && cfg.enabled),
      provider: (cfg && cfg.provider) || 'dashscope',
      baseUrl: String((cfg && cfg.baseUrl) || '').trim().replace(/\/+$/, ''),
      apiKey: String((cfg && cfg.apiKey) || '').trim(),
      model: String((cfg && cfg.model) || '').trim(),
    }));
    return true;
  } catch (_) { return false; }
}

export function isVisionEnabled() {
  const c = readVisionConfig();
  return !!(c.enabled && c.baseUrl && c.apiKey && c.model);
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/** 按识别模式给出 system prompt（纯函数） */
export function buildVisionPrompt(mode = 'text') {
  const base = [
    '你是一个中文学习资料的 OCR 助手。请仔细观察图片，把其中的文字与图形结构准确转成 JSON。',
    '严格只输出一个 JSON 对象，不要输出任何解释文字，也不要用 markdown 代码块包裹。',
    'JSON 格式（字段名固定）：',
    '{',
    '  "kind": "table" | "flow" | "cross" | "text",',
    '  "text": "按阅读顺序的完整文字，保留段落换行",',
    '  "tableHtml": "kind=table 时图片的表格 HTML（<table><tr><th>/<td>，合并单元格用 rowspan/colspan）；否则空字符串",',
    '  "mermaid": "kind=flow 时层级流程图/思维导图的 Mermaid 代码（flowchart LR 或 flowchart TD）；否则空字符串",',
    '  "pairs": "kind=cross 时 [{\"left\":\"左侧条目\",\"right\":\"它连到的右侧内容\"}]；否则空数组",',
    '  "title": "对应表或流程图的简短标题，可为空"',
    '}',
    'kind 判断规则：',
    '- 主体是规则表格（有行列线或多列对齐）→ table',
    '- 主体是层级脑图/思维导图/树状流程（节点层层分支，无交叉连线）→ flow',
    '- 主体是若干条线把左侧条目交叉连到右侧条目（对应关系图），或箭头指向多个并列表现 → cross',
    '- 其它纯文字 → text',
    '要求：中文逐字准确识别，不要音译、不要臆造乱码英文；tableHtml 必须完整含表头与数据行；',
    'mermaid 节点文字用识别出的中文、连线方向按图中层级；pairs 必须忠实列出每一条对应，不遗漏。',
  ].join('\n');
  let hint = '';
  if (mode === 'table') {
    hint = [
      '',
      '【表格识别专项规则 —— 必须严格遵守，否则结果作废】',
      '1. 先数清表格共有几列（以表头行为准），tableHtml 的每一行都必须严格保持这个列数，不能多列、少列或把两列挤成一列。',
      '2. 第一行是表头，必须用 <th>；其余行用 <td>。用 <thead><tr>…</tr></thead><tbody>…</tbody> 包裹。',
      '3. 合并单元格必须还原：一个格纵向跨 N 行用 rowspan="N"，横向跨 N 列用 colspan="N"，被合并掉的位置不要再重复写文字。',
      '4. 表格外的独立段落（表格上方的引言、下方的说明文字）放进 text 字段，不要塞进 tableHtml；tableHtml 里只放表格本身的格子。',
      '5. 逐字准确：中文原样抄录，不要臆造、不要截断、不要漏字；括号、标点、引号（含「」和""）都要保留。',
      '6. 表格的最后一行（如「方法论」行）也必须收进 tableHtml，不要遗漏到表格外。',
      '7. 即使某格看起来跨了多列，也要按它在原图中实际占据的列宽写 colspan；左侧标签列（如「概念/含义/作用/关键词/方法论」）每格占一列、不要合并到相邻数据列。',
      '8. tableHtml 必须是真正的 HTML 标签字符串，不要用 markdown 的 |---| 语法。',
      '示例（5 列、首列是行标签、部分格横向合并）：',
      '<table><thead><tr><th>概念</th><th>主要矛盾</th><th>次要矛盾</th><th>主要方面</th><th>次要方面</th></tr></thead><tbody>',
      '<tr><td>含义</td><td>处于支配地位，对事物的发展起决定性作用的矛盾</td><td>处于服从地位，对事物起影响作用的矛盾</td><td>处于支配地位、起主导作用的方面</td><td>处于被支配地位的方面</td></tr>',
      '<tr><td>作用</td><td>对事物发展起决定作用</td><td>对事物发展有一定影响</td><td>对事物的性质起决定作用</td><td>对事物的性质有一定的影响</td></tr>',
      '<tr><td>作用</td><td colspan="2">聚焦"怎么办"（解决、处理问题）</td><td colspan="2">聚焦"怎么看"（认识、分析问题）</td></tr>',
      '<tr><td>关键词</td><td colspan="2">重点、中心、核心…</td><td colspan="2">主流、方向、大局…</td></tr>',
      '<tr><td>方法论</td><td colspan="4">坚持"两点论"和"重点论"的统一…</td></tr>',
      '</tbody></table>',
      '注意：上面示例只是格式演示，实际输出请以你看到的图片内容为准，不要照抄示例文字。',
    ].join('\n');
  } else if (mode === 'flow') {
    hint = [
      '',
      '【流程图 / 对应关系图识别专项规则 —— 必须严格遵守，否则结果作废】',
      '0. 先判断图类型，只选一个 kind：',
      '   - 层级脑图/思维导图/树状流程（一个根节点向右或向下层层分叉，分支之间没有交叉连线）→ kind="flow"',
      '   - 交叉对应关系图（左侧一列短标签、右侧一列编号或长条目，中间有连线把两侧条目交叉相连）→ kind="cross"',
      '   - 更像是普通文字或规则表格 → kind="text" 或 "table"',
      '',
      '【kind=flow：层级脑图 / 思维导图】',
      '1. mermaid 用 flowchart LR（图横向展开）或 flowchart TD（图纵向展开）；根节点写在最前面。',
      '2. 逐层列出所有节点，父子关系按图中连线；同一个父节点的多个子节点必须各占一行，不能漏节点、不能把兄弟节点串成一条链。',
      '3. 节点文字必须用识别出的中文原文，完整保留；长文字用 <br/> 换行（Mermaid 节点内 <br/> 合法），英文与数字原样保留。',
      '4. 节点 label 用双引号包裹，label 内的英文双引号改成中文引号；mermaid 字段只要代码本身，不要用 markdown 代码块包裹。',
      '5. text 字段留空或只放标题，不要把 mermaid 代码再重复一遍。',
      '示例（仅示意格式，实际以图中文字为准）：',
      'flowchart LR',
      '  A["哲学基本问题"] --> B["思维和存在的关系问题"]',
      '  A --> C["物质和意识的关系问题"]',
      '  B --> D["第一性"]',
      '  D --> E["唯物主义"]',
      '  E --> F["古代朴素唯物主义"]',
      '',
      '【kind=cross：交叉对应关系图】',
      '6. pairs 必须一条连线一项：left 是左侧条目原文，right 是它连到的右侧条目原文（含编号如「1.」、含该条目的全部换行文字），不要漏、不要凭左右位置猜，要顺着线看。',
      '7. 右侧条目有多行时用 \\n 连接、完整抄录；不要把两条右侧条目合并成一个，也不要把一条拆成两条。',
      '8. 图中手写的圈、勾、箭头、下划线、批改符号是批注，不是对应连线；只把真正连接左右两列文字的线计入 pairs。',
      '9. kind=cross 时 mermaid 留空；text 里也只放标题或简短说明，不要重复 pairs 内容。',
      '10. title 可写图的简短标题，没有就填空字符串。',
      '示例（仅示意格式，实际以图中文字为准）：',
      '{"kind":"cross","text":"","tableHtml":"","mermaid":"","pairs":[{"left":"思想上搞自由主义","right":"1. 立山头、拉圈子，排斥异己……"},{"left":"政治上搞投机主义","right":"2. 私心很重，眼里只有自己的一亩三分地……"}],"title":""}',
    ].join('\n');
  } else {
    hint = '\n只需准确提取纯文字。';
  }
  return base + hint;
}

/** 从模型返回内容里解析 JSON（容忍 ```json 包裹 / 前后解释文字）（纯函数） */
export function parseVisionResponse(content) {
  let s = String(content == null ? '' : content).trim();
  if (!s) return null;
  // 只在整段被围栏包裹时拆外层；mermaid 字段里可能自带 ```mermaid 围栏，
  // 用非贪婪匹配会在内部围栏处提前截断，所以要求匹配到字符串末尾。
  if (/^```/i.test(s)) {
    const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```\s*$/i);
    if (fence) s = fence[1].trim();
  }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  s = s.slice(a, b + 1);
  let obj;
  try { obj = JSON.parse(s); } catch (_) { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const kind = ['table', 'flow', 'cross', 'text'].indexOf(obj.kind) >= 0 ? obj.kind : 'text';
  let pairs = obj.pairs;
  if (!Array.isArray(pairs)) pairs = [];
  pairs = pairs.map(p => {
    if (Array.isArray(p)) return { left: String(p[0] || '').trim(), right: String(p[1] || '').trim() };
    if (!p || typeof p !== 'object') return null;
    // 模型偶尔用 leftText/rightText、from/to 等字段名，统一兼容
    const left = p.left || p.leftText || p.from || p.source || p.label || '';
    const right = p.right || p.rightText || p.to || p.target || p.value || p.description || '';
    const norm = (v) => Array.isArray(v) ? v.map(x => String(x || '')).join('\n').trim() : String(v || '').trim();
    return { left: norm(left), right: norm(right) };
  }).filter(p => p && (p.left || p.right));
  let mermaid = String(obj.mermaid || '').trim();
  const mFence = mermaid.match(/```(?:mermaid)?\s*([\s\S]*?)```/i);
  if (mFence) mermaid = mFence[1].trim();
  return {
    kind,
    text: String(obj.text || '').trim(),
    tableHtml: String(obj.tableHtml || '').trim(),
    mermaid,
    pairs,
    title: String(obj.title || '').trim(),
  };
}

/** 清洗视觉模型返回的表格 HTML，只保留 table 片段并加应用样式类（纯函数） */
export function normalizeTableHtml(html) {
  let s = String(html || '').trim();
  const i = s.indexOf('<table');
  const j = s.lastIndexOf('</table>');
  if (i < 0 || j < 0) return '';
  s = s.slice(i, j + 8);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/\son\w+\s*=\s*(["'])[^"']*\1/gi, '');
  if (!/\bclass\s*=/.test(s.slice(0, s.indexOf('>') + 1))) {
    s = s.replace(/<table/i, '<table class="kg-ocr-table"');
  } else {
    s = s.replace(/<table([^>]*)class\s*=\s*(["'])([^"']*)\2/i, (m, pre, q, cls) => `<table${pre}class=${q}kg-ocr-table ${cls}${q}`);
  }
  return s;
}

/** 表格 HTML → 纯文本（node 环境无 DOM，用轻量正则）（纯函数） */
export function plainFromTableHtml(html) {
  return String(html || '')
    .replace(/<\/(tr|th|td)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').trim();
}

/**
 * 判断 text 是否基本是表格内容的重复（纯函数）。
 * 把 text / 表格 plain 都压成「只留中文/字母/数字」的连续串，
 * 若 text 的绝大部分字符都能在表格 plain 里顺序找到（覆盖率 >= 0.85），视为重复。
 */
export function isTextCoveredByTable(text, tablePlain) {
  const clean = (s) => String(s || '').replace(/[\s\u27E6\u27E7]/g, '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const t = clean(text);
  const p = clean(tablePlain);
  if (!t) return true;
  if (!p) return false;
  // 视觉模型常把两列文字交错写进 text，整句匹配不到。改用短片段覆盖率：
  // 一行里大部分四字片段能在表格里找到，就视为表格内容的重复。
  const chars = new Set(p);
  const grams = new Set();
  for (let i = 0; i + 4 <= p.length; i++) grams.add(p.slice(i, i + 4));
  const lines = String(text || '').split('\n').map(x => clean(x)).filter(Boolean);
  if (!lines.length) return true;
  let covered = 0;
  for (const line of lines) {
    if (p.indexOf(line) >= 0) { covered += line.length; continue; }
    let hitChars = 0;
    for (const ch of line) if (chars.has(ch)) hitChars++;
    let total = 0, hit = 0;
    for (let i = 0; i + 4 <= line.length; i += 2) {
      total++;
      if (grams.has(line.slice(i, i + 4))) hit++;
    }
    const cov = Math.max(hitChars / line.length, total ? hit / total : 0);
    if (cov >= 0.6) covered += line.length;
  }
  const total = lines.reduce((s, l) => s + l.length, 0);
  return total > 0 && covered / total >= 0.75;
}

/** 交叉对应关系 → HTML 表（纯函数；原图由 ocrOnly 层拼在前面） */
export function buildPairsHtml(pairs, title) {
  const nl = (s) => esc(s).replace(/\r?\n/g, '<br>');
  const rows = (pairs || []).map(p =>
    '<tr><td class="kg-cross-left">' + nl(p.left) + '</td><td class="kg-cross-right">' + nl(p.right) + '</td></tr>'
  ).join('');
  if (!rows) return '';
  return '<div class="kg-vision-cross">'
    + (title ? '<div class="kg-vision-cross-title">' + esc(title) + '</div>' : '')
    + '<table class="kg-ocr-table kg-vision-pairs"><thead><tr><th>条目</th><th>对应表现</th></tr></thead><tbody>'
    + rows + '</tbody></table></div>';
}

/** 交叉对应关系 → 纯文本（纯函数） */
export function buildPairsPlain(pairs, title) {
  const lines = [];
  if (title) lines.push(title);
  (pairs || []).forEach(p => lines.push((p.left || '—') + ' → ' + (p.right || '—')));
  return lines.join('\n');
}

/**
 * 把视觉模型解析结果转成与 runOCRBlob 兼容的结构。
 * 表格用占位符走现有回填机制；flow 把 mermaid 放进 text；cross 产出 html + 纯文本。
 * @param {Object} parsed parseVisionResponse 的结果
 * @param {string} mode 识别模式
 * @param {number} tableOffset 多页 PDF 的表格占位符偏移
 */
export function visionToOcrResult(parsed, mode, tableOffset = 0) {
  const kind = parsed.kind || 'text';
  const out = {
    text: String(parsed.text || '').trim(),
    tables: [], flow: false, kind,
    html: '', pairs: [], mermaid: '', vision: true,
  };
  if (kind === 'table') {
    const html = normalizeTableHtml(parsed.tableHtml);
    if (html) {
      const ph = '\u27E6TBL' + (tableOffset || 0) + '\u27E7';
      const plain = plainFromTableHtml(html);
      out.tables = [{ placeholder: ph, html, plain }];
      // 视觉模型常把表格文字重复塞进 text；若 text 基本已被表格覆盖，只保留表格占位符，
      // 避免导入后「表格 + 一坨重复文字」。只把表格外的独立文字留在 text 里。
      let extraText = String(out.text || '').trim();
      if (extraText && isTextCoveredByTable(extraText, plain)) extraText = '';
      out.text = ph + (extraText ? '\n' + extraText : '');
    } else {
      out.kind = 'text';
    }
  } else if (kind === 'flow') {
    const m = parsed.mermaid && /flowchart|graph\s/.test(parsed.mermaid)
      ? parsed.mermaid
      : 'flowchart LR\n  n0["' + esc(parsed.title || out.text.slice(0, 40) || '流程图') + '"]';
    out.mermaid = m;
    // 视觉模型识别出的层级 + 连线 → 位置化文字块画布；连线预置，用户可在编辑器增删/改色
    const g = mermaidToGraph(m);
    out.html = buildGraphHtml(g.nodes, g.edges);
    out.text = String(parsed.title || out.text || '').trim();
    out.flow = true;
  } else if (kind === 'cross') {
    out.pairs = parsed.pairs || [];
    // 交叉对应图：按原位置摆文字块，视觉模型识别出的配对预置为连线，用户可自行改连
    const g = pairsToGraph(out.pairs, parsed.title);
    out.html = buildGraphHtml(g.nodes, g.edges);
    out.text = buildPairsPlain(out.pairs, parsed.title);
  }
  return out;
}

function httpError(status, raw) {
  let detail = '';
  try {
    const j = JSON.parse(raw);
    detail = (j.error && (j.error.message || j.error.code)) || j.message || '';
  } catch (_) { detail = String(raw || '').slice(0, 120); }
  if (status === 401 || status === 403) return '视觉模型密钥无效或无权限（HTTP ' + status + '）' + (detail ? '：' + detail : '');
  if (status === 429) return '视觉模型调用太频繁或额度不足（HTTP 429）';
  if (status >= 500) return '视觉模型服务暂时不可用（HTTP ' + status + '）';
  return '视觉模型请求失败（HTTP ' + status + '）' + (detail ? '：' + detail : '');
}

/**
 * 调用视觉模型识别图片。
 * @param {string} base64Image data:image/... 或裸 base64
 * @param {string} mode text/table/flow
 * @param {Object} opts { timeout, onProgress }
 * @returns {Object} visionToOcrResult 结构
 */
export async function visionRecognize(base64Image, mode = 'text', opts = {}) {
  const cfg = readVisionConfig();
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) throw new Error('视觉模型未配置完整，请在设置页填写');
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const img = /^data:/i.test(base64Image) ? base64Image : 'data:image/jpeg;base64,' + base64Image;
  const body = {
    model: cfg.model,
    messages: [
      { role: 'system', content: buildVisionPrompt(mode) },
      { role: 'user', content: [
        { type: 'text', text: '请识别这张图片：' },
        { type: 'image_url', image_url: { url: img } },
      ] },
    ],
    temperature: 0,
    max_tokens: 4096,
  };
  const controller = new AbortController();
  const ms = opts.timeout || 120000;
  const timer = setTimeout(() => controller.abort(), ms);
  let res, raw;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    raw = await res.text();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('视觉模型响应超时（' + Math.round(ms / 1000) + ' 秒）');
    throw new Error('无法连接视觉模型：' + ((e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(httpError(res.status, raw));
  let data;
  try { data = JSON.parse(raw); } catch (_) { throw new Error('视觉模型返回内容不是合法 JSON'); }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  const parsed = parseVisionResponse(content);
  if (!parsed) throw new Error('视觉模型返回格式无法解析（未找到 JSON 对象）');
  return visionToOcrResult(parsed, mode, opts.tableOffset || 0);
}

/** 测试连接：发一张最小的 1x1 图片，验证端点/密钥/模型可用 */
export async function testVisionConfig(cfg) {
  const baseUrl = String((cfg && cfg.baseUrl) || '').trim().replace(/\/+$/, '');
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  const model = String((cfg && cfg.model) || '').trim();
  if (!baseUrl || !apiKey || !model) throw new Error('请先填写 API 地址、密钥和模型名');
  const url = baseUrl + '/chat/completions';
  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: '只输出一个 JSON 对象：{"kind":"text","text":"ok","tableHtml":"","mermaid":"","pairs":[],"title":""}' },
          { role: 'user', content: [{ type: 'text', text: 'test' }, { type: 'image_url', image_url: { url: tiny } }] },
        ],
        temperature: 0, max_tokens: 64,
      }),
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(httpError(res.status, raw));
    return { ok: true };
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('连接超时（30 秒）');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
