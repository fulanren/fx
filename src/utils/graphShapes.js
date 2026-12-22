// src/utils/graphShapes.js
// 关系图形状库：内置通用/杂项/基本/箭头/流程图/实体关系/UML 七大类形状，
// 支持自定义形状（从别处复制 SVG 粘贴）、新建分类、拖动排序，全部存 localStorage。
// 形状以 viewBox 0 0 100 60 的内联 SVG 绘制，填充/描边用 CSS 变量，便于样式面板统一调整。

const LS_KEY = 'kg_graph_shape_lib_v1';
// 默认常用形状（可从形状库点 ☆ 自由增删，持久化在 localStorage）
const DEFAULT_FAVS = ['general:round', 'general:diamond', 'flow:terminator', 'flow:decision'];

// 生成带统一描边样式的 path（fill/stroke 走 CSS 变量）
const p = (d, extra = '') =>
  `<path d="${d}" fill="var(--kg-node-fill, transparent)" stroke="var(--kg-node-stroke, currentColor)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>${extra}`;
// 纯文字形状（无轮廓）
const txt = (label) => `<text x="50" y="35" text-anchor="middle" font-size="16" fill="var(--kg-node-stroke, currentColor)">${label}</text>`;
// 多元素组合
const g = (...parts) => parts.join('');

// ---------- 内置形状（[id, 名称, SVG body]） ----------
const GENERAL = [
  ['rect', '矩形', p('M3 3 H97 V57 H3 Z')],
  ['round', '圆角矩形', p('M15 3 H85 Q97 3 97 15 V45 Q97 57 85 57 H15 Q3 57 3 45 V15 Q3 3 15 3 Z')],
  ['text', '文本', txt('Text')],
  ['heading', '标题', g(p('M20 24 H80 M20 36 H60', ''), txt('Heading'))],
  ['ellipse', '椭圆', p('M50 3 A47 27 0 1 1 49 3 Z')],
  ['square', '正方形', p('M20 3 H80 V57 H20 Z')],
  ['circle', '圆', p('M50 3 A27 27 0 1 1 49 3 Z')],
  ['cylinder', '圆柱', p('M20 12 V48 A30 9 0 0 0 80 48 V12') + p('M20 12 A30 9 0 0 1 80 12 A30 9 0 0 1 20 12 Z')],
  ['diamond', '菱形', p('M50 3 L97 30 L50 57 L3 30 Z')],
  ['parallelogram', '平行四边形', p('M24 3 H97 L76 57 H3 Z')],
  ['hexagon', '六边形', p('M24 3 H76 L97 30 L76 57 H24 L3 30 Z')],
  ['triangle', '三角形', p('M50 3 L97 57 H3 Z')],
  ['trapezoid', '梯形', p('M24 3 H76 L97 57 H3 Z')],
  ['cloud', '云', p('M22 45 A14 14 0 0 1 24 18 A18 18 0 0 1 58 14 A16 16 0 0 1 80 45 Z')],
  ['wave', '波浪底文档', p('M6 3 H94 V45 Q80 55 66 45 Q50 35 34 45 Q20 55 6 45 Z')],
  ['document', '文档', p('M14 3 H70 L90 20 V57 H14 Z M70 3 V20 H90')],
  ['cube', '立方体', p('M30 14 L50 4 L74 16 L54 27 Z M30 14 V44 L54 56 V27 M54 27 L74 16 V45 L54 56')],
  ['table', '表格', p('M6 6 H94 V54 H6 Z M6 22 H94 M6 38 H94 M36 6 V54 M66 6 V54')],
  ['callout', '对话气泡', p('M12 8 H88 Q95 8 95 16 V42 Q95 50 87 50 H40 L22 60 L26 50 H12 Q5 50 5 42 V16 Q5 8 12 8 Z')],
  ['person', '人形', g(p('M50 5 A9 9 0 1 1 49 5 Z'), p('M50 15 V38 M32 24 H68 M50 38 L34 56 M50 38 L66 56'))],
  ['database', '数据库', p('M22 12 V48 A28 8 0 0 0 78 48 V12 M22 12 A28 8 0 0 1 78 12 A28 8 0 0 1 22 12 Z M22 30 A28 8 0 0 0 78 30')],
  ['arrow', '箭头', p('M6 24 H70 V12 L96 30 L70 48 V36 H6 Z')],
  ['bidir', '双向箭头', p('M30 24 H70 V12 L96 30 L70 48 V36 H30 V48 L4 30 L30 12 Z')],
];

const MISC = [
  ['text', '文本', txt('Text')],
  ['attribute', '属性值', g(txt('Attribute'), p('M30 44 H70'))],
  ['link', '链接', g(txt('Link'), p('M40 46 Q50 54 60 46'))],
  ['variable', '变量文本', txt('Variable txt')],
  ['list', '列表', g(p('M20 12 H26 M20 24 H26 M20 36 H26'), p('M34 12 H82 M34 24 H82 M34 36 H82'))],
  ['table1', '表格', p('M8 8 H92 V52 H8 Z M8 20 H92 M8 32 H92 M8 44 H92 M38 8 V52 M68 8 V52')],
  ['table2', '空表格', p('M8 8 H92 V52 H8 Z M8 30 H92 M50 8 V52')],
  ['sql', 'SQL 表', g(p('M8 6 H92 V54 H8 Z M8 20 H92'), txt('Item'))],
  ['stripe', '条纹表', p('M8 8 H92 V52 H8 Z M8 20 H92 M8 32 H92 M8 44 H92')],
  ['diamond', '菱形', p('M50 4 L96 30 L50 56 L4 30 Z')],
  ['cube', '立方体', p('M30 14 L50 4 L74 16 L54 27 Z M30 14 V44 L54 56 V27 M54 27 L74 16 V45 L54 56')],
  ['braceL', '左大括号', p('M40 4 Q26 4 26 30 Q26 56 40 56 Q32 56 32 30 Q32 4 40 4 Z')],
  ['braceR', '右大括号', p('M60 4 Q74 4 74 30 Q74 56 60 56 Q68 56 68 30 Q68 4 60 4 Z')],
  ['gear', '齿轮', p('M50 8 L54 16 L64 12 L68 22 L78 22 L77 32 L86 38 L79 46 L84 55 L74 57 L70 66 L60 62 L52 70 L44 63 L34 66 L31 56 L21 55 L25 46 L18 39 L26 32 L24 22 L34 22 L38 12 L48 16 Z M50 24 A12 12 0 1 0 49 24 Z')],
  ['dots', '圆点', g(p('M50 6 A7 7 0 1 1 49 6 Z'), p('M30 26 A7 7 0 1 1 29 26 Z'), p('M70 26 A7 7 0 1 1 69 26 Z'), p('M50 46 A7 7 0 1 1 49 46 Z'))],
  ['tagBox', '图标框', p('M8 12 H92 V48 H8 Z M30 12 V48')],
  ['arrowUp', '上箭头', p('M44 54 V18 L32 18 L50 4 L68 18 H56 V54 Z')],
  ['line', '直线', p('M8 30 H92')],
  ['dot', '实心圆', p('M50 20 A15 15 0 1 1 49 20 Z', '')],
  ['corner', '直角', p('M20 8 V46 H80')],
  ['card', '卡片', p('M12 10 H88 V50 H12 Z M12 26 H88')],
];

const BASIC = [
  ['line', '线', p('M6 30 H94')],
  ['vline', '竖线', p('M50 6 V54')],
  ['corner', '角', p('M20 8 V52 H88')],
  ['octagon', '八边形', p('M28 4 H72 L96 28 V32 L72 56 H28 L4 32 V28 Z')],
  ['roundRect', '圆角矩形', p('M14 4 H86 Q96 4 96 14 V46 Q96 56 86 56 H14 Q4 56 4 46 V14 Q4 4 14 4 Z')],
  ['square', '正方形', p('M22 4 H78 V56 H22 Z')],
  ['star4', '四角星', p('M50 2 Q54 26 98 30 Q54 34 50 58 Q46 34 2 30 Q46 26 50 2 Z')],
  ['star', '五角星', p('M50 4 L61 23 L83 26 L67 42 L71 64 L50 54 L29 64 L33 42 L17 26 L39 23 Z')],
  ['explosion', '爆炸形', p('M50 3 L60 18 L80 8 L76 26 L96 30 L76 36 L84 54 L64 46 L50 60 L36 46 L16 54 L24 36 L4 30 L24 26 L20 8 L40 18 Z')],
  ['cloud', '云', p('M20 46 A14 14 0 0 1 22 20 A18 18 0 0 1 56 16 A16 16 0 0 1 78 46 Z')],
  ['triangle', '三角形', p('M50 4 L96 56 H4 Z')],
  ['trapezoid', '梯形', p('M26 4 H74 L96 56 H4 Z')],
  ['heart', '心形', p('M50 54 C10 30 20 8 40 12 C48 14 50 22 50 22 C50 22 52 14 60 12 C80 8 90 30 50 54 Z')],
  ['hexagon', '六边形', p('M26 4 H74 L96 30 L74 56 H26 L4 30 Z')],
  ['crescent', '月牙', p('M62 6 A26 26 0 1 0 62 54 A20 20 0 1 1 62 6 Z')],
  ['noSign', '禁止', p('M50 4 A26 26 0 1 1 49 4 Z M30 30 H70')],
  ['pentagon', '五边形', p('M50 4 L96 24 L78 56 H22 L4 24 Z')],
  ['flag', '旗帜', p('M24 4 V56 M26 8 H86 L70 24 L86 40 H26 Z')],
  ['callout', '对话', p('M10 8 H90 Q96 8 96 16 V42 Q96 50 88 50 H38 L20 60 L24 50 H10 Q4 50 4 42 V16 Q4 8 10 8 Z')],
  ['smile', '笑脸', p('M50 4 A26 26 0 1 1 49 4 Z M36 24 A3 3 0 1 1 35 24 Z M64 24 A3 3 0 1 1 63 24 Z M34 36 Q50 50 66 36')],
  ['check', '对勾', p('M20 32 L42 52 L82 10')],
  ['wave', '波浪', p('M6 30 Q22 12 38 30 T70 30 T94 30')],
  ['x', '叉', p('M20 12 L80 48 M80 12 L20 48')],
  ['envelope', '信封', p('M6 14 H94 V50 H6 Z M6 14 L50 36 L94 14')],
  ['pill', '药丸', p('M20 20 A15 15 0 0 1 50 20 L80 40 A15 15 0 0 1 50 40 Z M35 12 L65 48')],
  ['person', '人', g(p('M50 6 A9 9 0 1 1 49 6 Z'), p('M50 16 V38 M32 24 H68 M50 38 L34 56 M50 38 L66 56'))],
  ['user', '用户', g(p('M50 6 A12 12 0 1 1 49 6 Z'), p('M26 54 A24 20 0 0 1 74 54'))],
];

const ARROWS = [
  ['right', '右箭头', p('M6 24 H70 V10 L96 30 L70 50 V36 H6 Z')],
  ['left', '左箭头', p('M94 24 H30 V10 L4 30 L30 50 V36 H94 Z')],
  ['up', '上箭头', p('M44 54 V18 H30 L50 4 L70 18 H56 V54 Z')],
  ['down', '下箭头', p('M44 6 V42 H30 L50 56 L70 42 H56 V6 Z')],
  ['rightBlock', '实心右箭头', p('M6 22 H70 V8 L96 30 L70 52 V38 H6 Z')],
  ['rightDouble', '双线右箭头', p('M6 20 H66 V8 L96 30 L66 52 V40 H6 M6 30 H58')],
  ['bidir', '双向箭头', p('M32 22 H68 V10 L96 30 L68 50 V38 H32 V50 L4 30 L32 10 Z')],
  ['bend', '折箭头', p('M8 50 V24 H70 V10 L94 24 L70 38 V32 H16 V50 Z')],
  ['loop', '回转箭头', p('M20 46 A22 22 0 1 1 78 40 M78 40 L78 26 M78 40 L64 40')],
  ['cross', '交叉箭头', p('M10 10 L90 50 M10 50 L90 10 M84 6 L90 10 L84 16 M84 46 L90 50 L84 54')],
  ['curve', '曲线箭头', p('M8 48 Q40 4 88 20 M88 20 L74 20 M88 20 L82 32')],
  ['solidTri', '三角箭头', p('M20 14 L88 30 L20 46 Z')],
  ['dash', '虚线箭头', p('M8 30 H86 M86 30 L72 18 M86 30 L72 42')],
  ['diag', '斜箭头', p('M10 50 L90 10 M90 10 L70 14 M90 10 L86 30')],
];

const FLOW = [
  ['terminator', '起止', p('M16 4 H84 A26 26 0 0 1 84 56 H16 A26 26 0 0 1 16 4 Z')],
  ['process', '处理', p('M4 4 H96 V56 H4 Z')],
  ['decision', '判断', p('M50 3 L97 30 L50 57 L3 30 Z')],
  ['data', '数据', p('M24 4 H96 L76 56 H4 Z')],
  ['document', '文档', p('M6 4 H94 V56 H6 Z M6 18 H94')],
  ['predefined', '预定义处理', p('M4 4 H96 V56 H4 Z M14 4 V56 M86 4 V56')],
  ['manualInput', '手工输入', p('M4 16 L96 4 V56 L4 44 Z')],
  ['connector', '连接符', p('M50 6 A24 24 0 1 1 49 6 Z')],
  ['storage', '存储', p('M18 4 H82 L96 18 V56 H4 V18 Z')],
  ['display', '显示', p('M4 12 L24 4 H96 L76 12 Z M4 12 V52 L24 56 H96 L76 52 V12')],
  ['delay', '延迟', p('M4 4 H76 Q96 4 96 30 Q96 56 76 56 H4 Z')],
  ['preparation', '准备', p('M16 4 H84 L96 30 L84 56 H16 L4 30 Z')],
  ['database', '数据库', p('M24 12 V48 A26 8 0 0 0 76 48 V12 M24 12 A26 8 0 0 1 76 12 A26 8 0 0 1 24 12 Z')],
  ['loopLimit', '循环界限', p('M4 4 H96 V20 H4 Z M4 40 H96 V56 H4 Z')],
  ['or', '或', p('M8 6 Q50 30 8 54 Q40 30 8 6 Z M92 6 Q50 30 92 54 Q60 30 92 6 Z')],
  ['sum', '汇总', p('M50 4 A46 26 0 0 1 50 56 A46 26 0 0 1 50 4 Z M14 30 H86')],
  ['sort', '排序', p('M20 4 H80 L96 30 L80 56 H20 L4 30 Z M4 30 H96')],
  ['card', '卡片', p('M8 8 H92 V52 H8 Z M8 24 H92')],
  ['note', '注释', p('M4 4 H96 V44 L78 56 H4 Z M4 44 H78 V56')],
];

const ER = [
  ['entity', '实体', p('M4 4 H96 V56 H4 Z')],
  ['weakEntity', '弱实体', p('M4 4 H96 V56 H4 Z M10 10 H90 V50 H10 Z')],
  ['attr', '属性', p('M50 4 A46 26 0 1 1 49 4 Z')],
  ['keyAttr', '主属性', p('M50 4 A46 26 0 1 1 49 4 Z M20 30 H80')],
  ['multiAttr', '多值属性', p('M50 4 A46 26 0 1 1 49 4 Z M50 4 A40 22 0 1 1 49 4 Z')],
  ['derivedAttr', '派生属性', p('M50 4 A46 26 0 1 1 49 4 Z M18 30 H82')],
  ['relationship', '关系', p('M50 3 L97 30 L50 57 L3 30 Z')],
  ['weakRel', '弱关系', p('M50 3 L97 30 L50 57 L3 30 Z M50 12 L88 30 L50 48 L12 30 Z')],
  ['line', '连线', p('M4 30 H96')],
  ['dashed', '虚线', p('M4 30 H20 M32 30 H48 M60 30 H76 M88 30 H96')],
  ['thick', '粗线', p('M4 26 H96 V34 H4 Z')],
  ['double', '双线', p('M4 26 H96 M4 34 H96')],
  ['entityN', '多实体', p('M4 4 H96 V56 H4 Z M28 4 V56 M72 4 V56')],
  ['note', '注释', p('M4 4 H96 V44 L78 56 H4 Z')],
  ['table', '表', p('M8 6 H92 V54 H8 Z M8 22 H92 M8 38 H92')],
];

const UML = [
  ['class', '类', p('M4 4 H96 V56 H4 Z M4 22 H96')],
  ['classOps', '类(含操作)', p('M4 4 H96 V56 H4 Z M4 20 H96 M4 38 H96')],
  ['object', '对象', p('M4 4 H96 V56 H4 Z M4 22 H96 M50 22 V56')],
  ['package', '包', p('M6 14 H40 V6 H64 L74 14 H94 V54 H6 Z')],
  ['component', '组件', p('M10 4 H90 V56 H10 Z M10 16 H90 M24 10 L34 16 L24 22')],
  ['node', '节点', p('M24 4 H76 L96 30 L76 56 H24 L4 30 Z')],
  ['interface', '接口', p('M50 4 A46 26 0 1 1 49 4 Z M14 30 H86')],
  ['note', '注释', p('M4 4 H96 V42 L78 56 H4 Z')],
  ['usecase', '用例', p('M50 3 A47 27 0 1 1 49 3 Z')],
  ['actor', '参与者', g(p('M50 6 A9 9 0 1 1 49 6 Z'), p('M50 16 V36 M30 24 H70 M50 36 L32 56 M50 36 L68 56'))],
  ['state', '状态', p('M16 4 H84 A26 26 0 0 1 84 56 H16 A26 26 0 0 1 16 4 Z')],
  ['initial', '初始状态', p('M50 14 A20 20 0 1 1 49 14 Z')],
  ['final', '终止状态', p('M50 12 A22 22 0 1 1 49 12 Z M50 4 A14 14 0 1 1 49 4 Z')],
  ['decision', '判定', p('M50 3 L97 30 L50 57 L3 30 Z')],
  ['fork', '分叉', p('M8 30 H92 M50 16 V44')],
  ['lifeline', '生命线', p('M50 4 V56 M4 30 H96')],
  ['message', '消息', p('M6 20 H94 M94 20 L82 14 M94 20 L82 26')],
  ['fragment', '片段', p('M6 6 H94 V54 H6 Z M6 22 H32 M32 6 V54')],
];

// 内置分类定义
const BUILTIN = [
  { id: 'general', name: '通用', shapes: GENERAL },
  { id: 'misc', name: '杂项', shapes: MISC },
  { id: 'basic', name: '基本', shapes: BASIC },
  { id: 'arrows', name: '箭头', shapes: ARROWS },
  { id: 'flow', name: '流程图', shapes: FLOW },
  { id: 'er', name: '实体关系', shapes: ER },
  { id: 'uml', name: 'UML', shapes: UML },
];

// ---------- 持久化：只存覆盖层（顺序 / 自定义分类 / 追加形状），内置形状始终来自代码 ----------
function blank() { return { order: [], customCats: [], customShapes: {}, removed: [], shapeOrder: {}, favs: DEFAULT_FAVS.slice() }; }
function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return blank();
    const o = JSON.parse(raw);
    return {
      order: Array.isArray(o.order) ? o.order : [],
      customCats: Array.isArray(o.customCats) ? o.customCats : [],
      customShapes: (o.customShapes && typeof o.customShapes === 'object') ? o.customShapes : {},
      removed: Array.isArray(o.removed) ? o.removed : [],
      shapeOrder: (o.shapeOrder && typeof o.shapeOrder === 'object') ? o.shapeOrder : {},
      favs: Array.isArray(o.favs) ? o.favs : DEFAULT_FAVS.slice(),
    };
  } catch (_) { return blank(); }
}
function save(o) { try { localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch (_) { } }

const builtinMap = () => new Map(BUILTIN.map(c => [c.id, c]));

// 返回全部分类（含内置 + 自定义），按用户顺序，形状含内置 + 追加
export function getCategories() {
  const o = load();
  const bm = builtinMap();
  const all = new Map();
  // 内置分类
  BUILTIN.forEach(c => {
    const shapes = c.shapes
      .filter(s => !(o.removed || []).includes(c.id + ':' + s.id))
      .map(([id, name, body]) => ({ id, name, body, fullId: c.id + ':' + id, builtin: true }));
    (o.customShapes[c.id] || []).forEach(s => shapes.push({ ...s, fullId: c.id + ':' + s.id, builtin: false }));
    // 应用用户拖动后的形状顺序
    const ord = o.shapeOrder && o.shapeOrder[c.id];
    if (ord) {
      const map = new Map(shapes.map(s => [s.id, s]));
      const sorted = [];
      ord.forEach(id => { if (map.has(id)) { sorted.push(map.get(id)); map.delete(id); } });
      map.forEach(s => sorted.push(s));
      shapes.length = 0; shapes.push(...sorted);
    }
    all.set(c.id, { id: c.id, name: c.name, builtin: true, shapes });
  });
  // 自定义分类
  o.customCats.forEach(c => {
    const shapes = (o.customShapes[c.id] || []).map(s => ({ ...s, fullId: c.id + ':' + s.id, builtin: false }));
    const ord = o.shapeOrder && o.shapeOrder[c.id];
    if (ord) {
      const map = new Map(shapes.map(s => [s.id, s]));
      const sorted = [];
      ord.forEach(id => { if (map.has(id)) { sorted.push(map.get(id)); map.delete(id); } });
      map.forEach(s => sorted.push(s));
      shapes.length = 0; shapes.push(...sorted);
    }
    all.set(c.id, { id: c.id, name: c.name, builtin: false, shapes });
  });
  // 排序
  const order = [...o.order];
  const arr = [];
  order.forEach(id => { if (all.has(id)) { arr.push(all.get(id)); all.delete(id); } });
  all.forEach(c => arr.push(c));
  return arr;
}

export function setCategoryOrder(ids) {
  const o = load(); o.order = ids.slice(); save(o);
}
export function moveCategory(fromIdx, toIdx) {
  const cats = getCategories(); const o = load();
  const ids = cats.map(c => c.id);
  const [m] = ids.splice(fromIdx, 1);
  ids.splice(toIdx, 0, m);
  o.order = ids; save(o);
}
export function moveShape(catId, fromIdx, toIdx) {
  const o = load();
  const cat = getCategories().find(c => c.id === catId);
  if (!cat) return;
  // 把当前分类的完整形状顺序固化到 customShapes，并隐藏其余内置形状
  const ids = cat.shapes.map(s => s.id);
  const [m] = ids.splice(fromIdx, 1);
  ids.splice(toIdx, 0, m);
  // 按 id 顺序固化到 shapeOrder，getCategories 读取它
  o.shapeOrder = o.shapeOrder || {};
  o.shapeOrder[catId] = ids;
  save(o);
}

export function addCategory(name) {
  const o = load();
  const id = 'u' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  o.customCats.push({ id, name: String(name || '新分类').slice(0, 16) });
  o.customShapes[id] = o.customShapes[id] || [];
  save(o);
  return id;
}
export function renameCategory(id, name) {
  const o = load();
  const c = o.customCats.find(x => x.id === id);
  if (c) { c.name = String(name || c.name).slice(0, 16); save(o); }
}
export function removeCategory(id) {
  const o = load();
  o.customCats = o.customCats.filter(x => x.id !== id);
  delete o.customShapes[id];
  save(o);
}
export function addCustomShape(catId, shape) {
  const o = load();
  o.customShapes[catId] = o.customShapes[catId] || [];
  const id = shape.id || ('s' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36));
  o.customShapes[catId].push({ id, name: String(shape.name || '自定义').slice(0, 20), body: shape.body, viewBox: shape.viewBox || '0 0 100 60' });
  save(o);
  return id;
}
export function removeCustomShape(catId, shapeId) {
  const o = load();
  if (o.customShapes[catId]) o.customShapes[catId] = o.customShapes[catId].filter(s => s.id !== shapeId);
  save(o);
}
export function resetLibrary() { try { localStorage.removeItem(LS_KEY); } catch (_) { } }

 // 按 fullId 找形状
export function findShape(fullId) {
  for (const c of getCategories()) {
    const s = c.shapes.find(x => x.fullId === fullId);
    if (s) return s;
  }
  return null;
}

// ---------- 常用形状（从形状库点 ☆ 收藏，显示在「连线形状」组里，可拖动排序） ----------
export function getFavorites() {
  const o = load();
  return (o.favs || []).map(fullId => findShape(fullId)).filter(Boolean);
}
export function isFavorite(fullId) {
  return (load().favs || []).includes(fullId);
}
export function toggleFavorite(fullId) {
  const o = load();
  o.favs = o.favs || [];
  const i = o.favs.indexOf(fullId);
  if (i >= 0) o.favs.splice(i, 1);
  else o.favs.push(fullId);
  save(o);
  return i < 0;
}
export function moveFavorite(fromIdx, toIdx) {
  const o = load();
  o.favs = o.favs || [];
  if (fromIdx < 0 || fromIdx >= o.favs.length || toIdx < 0 || toIdx >= o.favs.length) return;
  const [m] = o.favs.splice(fromIdx, 1);
  o.favs.splice(toIdx, 0, m);
  save(o);
}

// ---------- 形状渲染 ----------
// 生成放入节点的 SVG 背景（body 为内部标记）
export function shapeSvg(shape) {
  if (!shape) return '';
  const vb = shape.viewBox || '0 0 100 60';
  return `<svg class="kg-node-shape" viewBox="${vb}" preserveAspectRatio="none" aria-hidden="true">${shape.body || ''}</svg>`;
}

// 从粘贴的文本解析形状：支持完整 <svg>、<path>/<g> 片段；返回 {name, body, viewBox} 或 null
export function parsePastedShape(text) {
  if (!text || typeof text !== 'string') return null;
  let s = text.trim();
  // 提取 <svg ...>...</svg>
  const svgMatch = s.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i);
  let body = '', viewBox = '0 0 100 60';
  if (svgMatch) {
    body = svgMatch[1];
    const vb = s.match(/viewBox\s*=\s*["']([^"']+)["']/i);
    if (vb) viewBox = vb[1];
  } else {
    // 去掉外层 markdown 代码围栏
    s = s.replace(/^```[\w-]*\s*/, '').replace(/```$/, '').trim();
    if (/<(path|g|rect|circle|ellipse|polygon|polyline|line)\b/i.test(s)) body = s;
    else return null;
  }
  // 简易清理：移除 script / on* / foreignObject / 事件属性
  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son\w+\s*=\s*["'][^"']*["']/gi, '')
    .replace(/\s(href|xlink:href)\s*=\s*["']javascript:[^"']*["']/gi, '');
  if (!body.trim()) return null;
  // 统一填充/描边为 CSS 变量，便于样式面板控制：仅替换显式 fill/stroke 颜色值
  body = body
    .replace(/\sfill\s*=\s*["'](?!none|var\()[^"']*["']/gi, ' fill="var(--kg-node-fill, transparent)"')
    .replace(/\sstroke\s*=\s*["'](?!none|var\()[^"']*["']/gi, ' stroke="var(--kg-node-stroke, currentColor)"');
  return { name: '自定义形状', body, viewBox };
}
