/* ============================================================
 * 资料复习系统 · 离线 Service Worker（完整版）
 * 用法：直接覆盖项目根目录的 sw.js（你原来的版本是 fetch 直通，等于没缓存）
 *
 * 策略
 *   install  预缓存「应用外壳 + 核心 JS/CSS」；大体积 wasm/语言包不预缓存
 *   activate 删除旧版本缓存并立即接管已打开页面
 *   fetch    导航 NetworkFirst（断网回落 index.html）
 *            应用代码/样式（src/ assets/）NetworkFirst：改了立即生效，断网回落缓存
 *            字体 / wasm / 语言包 CacheFirst（体量大、很少变）
 *            跨源第三方库（CDN）与残留请求 Stale-While-Revalidate
 *            非 GET 一律放行
 *
 * 三条硬规矩
 *   1) SW 里没有 document，禁止 import src/ 下任何模块；路径一律用 self.location 解析，
 *      因此部署在 /fx/ 这种子目录（manifest.json 的 id 就是 "/fx/"）也照样正确。
 *   2) 预缓存清单不宜过大：iOS Safari 的 Cache 配额有限，且 install 里任一请求失败
 *      可能让整批回滚，所以这里逐个 add + catch，缺文件只跳过不报错。
 *   3) 改了代码/样式必须把 VERSION 加一号，否则用户端仍拿旧缓存
 *      （这是"明明改了却没生效"的第一嫌疑）。
 * ============================================================ */

/* 缓存版本号：缓存名由它派生（kg-shell-vN / kg-runtime-vN）。
 * 规则：改了任何 JS/CSS 就把 N 加一号，新 SW 接管时 activate 会自动删掉旧缓存。
 * 注意回退：从高版本改回小号（例如 v3→v1）时，如果老机器上还留着同名的 kg-shell-v1，
 * 可能命中其中过期条目 —— 装完硬刷新一次（Ctrl+Shift+R）即可清掉。 */
const VERSION = 'v1';                  // v1（本轮）：资源总览文件夹默认全展开（不再沿用旧收起记忆）、黄条压到 1px；上轮：资源总览目录树缩进幅度调小（每级 8px + 1px 细竖线）；上轮：资源总览列表行压矮贴顶、无缝隙、底部细黄条，顶部工具栏压紧；上轮：资源总览文件夹分组改为目录树式逐级展收（每层独立展收+全选/全不选+顶部总展收与记忆）；上轮：PDF/其它附件与图片统一按资料库文件夹树归档（pdfs/、files/ 层级一致并修复其它附件读取与导入模块识别）；上轮：资源总览每个文件夹分组加独立「全选/全不选」；上轮：导出 ZIP 图片按资料库文件夹树归档，分「原图 / 标注后图」子目录并兼容旧包导入；上轮：修复资源总览批量删除灰色「数据丢失」占位后没反应（同步清理正文 data-img-id 等四类失效引用）；上轮：文件夹内搜索加搜索历史（全选/全不选/删除）与结果排序；上轮：修复导入备份 JSZip 未加载（自托管 + 按需补载）；上轮：关系图选中框与画布右边框贴合最右文字块/折点，不再撑到输入框右边缘；上轮：修复对象移动/缩放刷新后叠放错位（拖动保留表格宽度、加碰撞约束、旧叠放数据载入自动顺延分离）；上轮：表格/关系图/图片对象可复制粘贴（Ctrl+C/X/V 与对象工具条按钮，粘贴绕过五档净化）；对象移动/缩放改为文档流内 relative+transform，不再带动关系图或叠在一起；上轮：关系图按容器宽度自动等比完整展示（去滚动条与虚线画布框，不写回正文）；「适应内容▾」可展开/再点收回「⬚ 适应 / 排布」（▾/▴ 与组标题双向同步、状态记忆；对应内容适应、统一尺寸/宽/高、六向对齐、排成一排/一列）；上轮：表格与关系图面板可同时展开，完成按钮前加「▾ 收起 / ▸ 展开」；上轮：多选「适应内容」改为换行适应＋统一尺寸＋自动排布＋画布适应，并压紧形状库 SVG 粘贴框留白；上轮：关系图折点改为用户自己定位——移除自动中点插点，支持在连线上按住拖出折点或「添加折点」放置模式点选位置，折点拖动稳定可移；上轮：关系图新增「恢复文字块」（形状/库 SVG 还原普通文字块）与「⚙ 连线设置」（箭头样式/大小/指向、线粗细/虚实，选中改该线、未选中改全部并作默认）；上轮：修正关系图透明度语义（0% 不透明→100% 全透明，细滑块、只影响形状底色/描边）、填充/线条色块缩为快速色块一半、工具组标题压成一行且可同时展开多个并记忆（kg_graph_tool_open_v1）；上轮：修复关系图「撤销」跳步与撤销后选中态失效（初始压入历史快照、history 存操作前状态、restore 按序号恢复选中节点/连线，撤销后点矩形/库形状正常生效）；选中连线改蓝色高亮发光细实线；形状组新增明显「＋ 添加形状」入口与形状名称输入；删除分类加确定确认框；形状库新增跨分类搜索与本地搜索历史（kg_graph_shape_search_v1，可点历史词/清空）；上轮：关系图工具条再压紧——「节点/连线」固定在「编辑关系图」标题后，颜色/尺寸/样式/形状/画布选项/缩放默认收起点标题展开，连线形状+常用形状+基础形状+形状库整合到同一「形状/连线形状」组且形状库默认收起、形状缩略图更小；样式色块与数字框缩窄、透明度显示百分比、连线与形状描边变细、右下角缩放把手缩到 6px 最小可见，「应用块」后新增「适应内容」按选中块文字自动收紧大小；上轮：修复文字解释区拖动过的表格/关系图在卡片列表与复习页不撑高、看不见（按绝对定位最低点含缩放撑开容器）；上轮：修复保存时表格/关系图编辑态被写进正文、保存后两个都调不出编辑面板（保存前静默收起编辑条并洗净编辑态，载入/撤销时清理残留，编辑态点击仅在工具条打开时放行）；上轮：修复主工具栏撤销/重做后表格/关系图编辑面板消失且无法调出（restoreHistoryState 按对象位置自动重开工具条、工具栏兜底跨内容/解释找对象）；修复关系图样式面板填充/线条/快速样式对普通CSS文字块不生效（同步写 background-color/border-color）；「节点 / 连线」工具组移到顶部并吸顶；上轮：修复关系图连线难选中（点线附近鼠标10px/触屏14px即选中最近连线+pointerdown直选，不再被框选清空）；修正选中块右下角缩放把手被[data-points]连接点样式覆盖错位到顶部(显式left/top:auto、12px蓝色把手)；形状库新增☆常用收藏，收藏的形状固定显示在「连线形状」组的常用形状行(点用/拖动排序/持久化)；上轮：关系图样式面板控件缩小(快速色块22x16/取色24x18/下拉11px/滑块54px)；表格编辑器粘贴改回上一版直接带格式粘贴(不分纯文本/带格式、不弹面板，保留Excel底色竖排字号)；上轮：双击文字块改为点击处放光标(不再全选、允许选中部分文字)；色盘缩小(DOT 16px/gap 5px)并新增透明色块(allowTransparent)；关系图加「添加折点」按钮与「块－/块＋」缩放及右下角把手拖拽缩放；上轮：表格/关系图编辑中支持滚轮(鼠标滑动)与双指捏合缩放(视觉scale不写正文/历史)；关系图新增形状库(通用/杂项/基本/箭头/流程图/实体关系/UML 七大类，点击插入或套用选中块、拖动排序、粘贴自定义SVG、新建/删除分类、恢复默认，localStorage 持久化 src/utils/graphShapes.js)；新增形状样式面板(快速样式/填充/线条色/实线渐变无/圆点虚线交叉排线之字形/不透明度/草图，走CSS变量);上轮：关系图画布按节点真实渲染宽度收紧(去右侧空白)；工具面板压紧统一控件尺寸；新增画布拖框框选(碰上即选中)；连线折点编辑(控制点拖动/中点新增/双击或按钮删除，data-pts 持久化，快照/全局历史剔除辅助DOM)；形状面板加草图/阴影/上移下移层/置顶置底/复制粘贴样式；上轮：表格/关系图工具条改为内联停靠在编辑框（内容/文字解释）下方 .field 内、点完成即收起（去掉 fixed/定位跟随/主工具栏避让）；关系图画布按节点包围盒自适应（buildGraphHtml 动态宽高 + 打开时静默收紧），去掉导入后右侧半块空白；上轮：表格/关系图就地编辑浮层压紧留白（缩窄 maxWidth、精简提示与 legend、按钮排一行、CSS 收紧 .kg-inline-editor-bar 按钮）并新增 .kg-main-toolbar 标识，定位时避让主工具栏（含背景高亮那排）不遮挡；关系图尺寸面板新增「适应内容」按钮按所有文字块包围盒自动定画布宽高；上轮：修复表格进入编辑态被 width:100% 撑满（改回沿用 .kg-ocr-table 的 width:auto/max-width:100%）；主工具栏撤销/重做整体还原内容后静默收起表格/关系图工具浮层（避免浮层锚定已被替换的旧对象，新增 _kgSilentClose 不污染撤销栈）；上轮：表格/关系图不再单独放一排文字格式工具，改用卡片编辑页主工具栏那排工具直接作用在单元格/关系图文字块选中的文字上（新增 src/utils/objectEditBridge.js 桥接：格式前后快照/刷新/重画连线并入全局撤销重做，主题底色改为给选中单元格/文字块上底色）；上轮：表格/关系图编辑内容并入主工具栏撤销重做；表格/关系图改为「就地编辑·实时生效」——点「✎ 编辑表格/关系图」不再弹模态窗，工具浮层就地列在对象旁、跟随滚动，对象直接在正文里可编辑、改动即写回、无需取消/保存，改完点「✓ 完成」收起；结构工具（增删行列/合并/连线/颜色/尺寸等）与文字工具全部一起列出；imgWidget 放过编辑态对象的内部点击；格式条再补「🔗 插入链接 / 🗑 删除选中文字」；上轮：粘贴格式可选 + 补齐格式条工具——表格编辑器/关系图编辑器「粘贴📥」每次弹出「选择粘贴格式」面板（带格式/纯文本 + 五档净化，记住偏好；Ctrl+V 表格按偏好直接粘）；新增 excelPaste 格级样式保留（底色/竖排 writing-mode/字号/对齐写到 td，带格式粘贴保留 Excel 红字竖排蓝绿底，纯文本只留文字）；格式条补齐主工具栏前 5 个工具（智能选择☑️/复制📋/粘贴📥/剪切✂️/缩进⌞，复制剪切写系统+应用内剪贴板），共 21 个工具；上轮：关系图编辑器工具栏固定在画布上方、不随画布滚动被带走（工具区自身可滚动）、画布单独滚动，解决「画布挡住工具」；文字格式条再接入 6 个内容工具（清除格式/格式刷/插入本地图片/引用块/挖空遮挡/插入数学公式，公式用 KaTeX 渲染），表格编辑器与关系图编辑器同步获得；上轮：表格编辑器与关系图编辑器内新增「文字格式条」——把主富文本工具栏那排工具（字号/行距/对齐/主题底色/加粗/斜体/符号/文字修饰/文字颜色/背景高亮）带进单元格与关系图文字块，选中文字即可格式化并进撤销历史；复用全站色盘与收藏色；新模块 src/utils/richFormat.js 已加入预缓存；上轮：修复「改了代码却仍是旧界面/工具分组消失」——根因 fetch 对应用代码先查 RUNTIME 缓存，而 install 只用 reload 刷新了 PRECACHE，RUNTIME 里 NetworkFirst 缓存的旧 graphEditor.js 等副本一直没清、被优先命中；install 时清空 RUNTIME 里的 /src/ /assets/ /index.html 旧条目回落到新 PRECACHE；实测关系图编辑器 7 组工具全在（颜色/尺寸/连线形状/画布选项/缩放/形状/节点连线），截图只显示一组是旧缓存；上轮：修复「调整表格弹窗里表格空白」——被点选的表格带 imgWidget 对象化样式(position:absolute/left/top/zoom)，clone 进弹窗后相对错误祖先定位跑出可视区；编辑时清掉这些行内样式用正常流展示，保存前再还原保证正文位置/缩放不丢；上轮：Excel/WPS 粘贴成可编辑表格——新增 src/utils/excelPaste.js 把剪贴板里的 Excel 单元格（HTML 带 mso/xl 样式的 table 或 Tab 分隔纯文本）转成 table.kg-ocr-table（保行列/合并单元格/基础文字样式），接入卡片正文/解释框、题目富文本字段、表格编辑器（从选中格铺开并自动补行补列）、批量录入（按 Tab 分行列）；单格复制仍按普通文字，不影响原五档净化；上轮：表格编辑器支持按住滑动框选划过的单元格区域（矩形相交判定，兼容合并单元格，可与多选模式累加，拖拽后抑制 click 不误清）；上轮：单元格间复制粘贴——选中格 Ctrl/Cmd+C/V 或工具栏常驻「⧉复制/📋粘贴」按钮，内部剪贴板保留格式、外部粘贴只取纯文本，粘贴可撤销；上轮：表格工具栏最右侧常驻撤销/重做（新增 future 栈与 redo，修正 undo 语义：history 存操作前快照，撤销把当前态压入 future）；批量删除「文本」只清选中单元格；上轮：修复删除单元格没反应(未选中给提示、选中后 innerHTML 清空+成功提示)与自动求和崩溃(合并单元格列数不齐致 numOf(undefined)→textOf 读 textContent 报错，textOf/numOf 兜底 undefined；新增行改用 insertRowLike 补单元格)；上轮：修复「插入行上方/下方没反应」——insertRow 只建空 <tr> 没有 <td> 故无高度不可见，改为 insertRowLike 按参考行单元格数(含 colspan)补齐 <td>；上轮：合并单元格内容改为直接相连（不再用 <br> 换行）；上轮：表格工具栏与展开行紧凑化（gap 5→3px、按钮 min-height 30/38→22px、padding 4px 12px→2px 6px、展开行 padding/margin 8→4px，提高选择器优先级覆盖 .confirm-box .btn）；上轮：修复「没有关系图时点编辑关系图弹出空白画布」——openGraphEditor 找不到画布时改为 toast 提示并返回，不再自动新建空画布（与表格编辑器一致）；上轮：表格工具栏由悬浮下拉改为「列表展开」——点主按钮在下方就地展开一整行子功能(占据文档流、切换组、再点收起)；上轮：工具栏「调整表格/编辑关系图」优先编辑最近点选的对象（imgWidget 导出 getLastPicked，解决选区停在题干时找不到表格）；页面打开主动 reg.update() 检查更新、更新提示文案明确「旧版需刷新」；上轮：表格编辑器取消/保存固定在弹窗右上角（固定头部+独立滚动内容，滚动表格时按钮不动）；进入编辑器改为「先点选对象→点控制条上的 ✎编辑按钮」，移除双击直接进入（避免误触，imgWidget 派发 kg-object-edit 事件由 textToolbar 打开）；上轮：表格编辑器——新增平板友好的「多选模式」按钮（无需键盘 Ctrl/Shift，逐个点选并显示已选数量，再点可取消）；合并单元格按阅读顺序拼接各格内容不再丢失；10 组功能按钮收进一行式工具栏，子功能改成下拉面板（点外部收起、触摸目标加大）；上轮：修复「改了代码却仍是旧界面」：index.html 的 SW 更新提示不再只判断 reg.waiting（skipWaiting+claim 后它几乎不出现），改为监听 controllerchange/updatefound，新 SW 接管后弹「发现新版本→立即刷新」；上轮：关系图编辑器「删除块/删除连线/清空连线」加确认弹窗(清空提示条数、取消不改动，确认框层级高于编辑器；confirmBox 新增可选 zIndex 参数)；上轮：关系图/表格提升为正文独立对象——点选即可像图片一样整体等比缩放/拖动/调尺寸(控制浮层不进正文)；上轮：关系图支持弯曲连线(直线/圆角折线/曲线)+画布选项(网格/箭头/连接点/参考线/背景/缩放/形状)+自定义色块改方形；上轮：关系图编辑器增强——颜色面板改为共用一个色盘（选中目标显示其记忆色，复用全站 kg_fav_colors 收藏色库，长按收藏/管理全选非全选删除）；新增尺寸面板可调画布与选中文字块宽高、连线随画布；取消/保存按钮固定在弹窗右上角；此前同版本号功能：流程图/对应图改为「位置化文字块 + 手动连线」关系图画布——脑图/交叉图不再强行树化或自动配对，按 OCR 坐标摆放文字块；连线/箭头也识别出来（视觉模型预置），用户可在新增的「编辑关系图」里拖动、双击改字、增删文字块、手动连线、删除连线，并用独立颜色面板调背景/框/文字/线/箭头颜色；此前同版本号功能：新增表格调整编辑器——双击表格或工具栏「调整表格」打开，支持套用表格/单元格样式、条件格式（突出显示/数据条/色阶/图标集）、插入删除行列、行高列宽与隐藏、求和填充清除排序查找替换、批量删除、拆分合并、组合分级与撤销，确认后写回富文本；此前同版本号功能：流程图结果改为可视化树状图——Mermaid 只作内部中转，不再把代码贴进卡片；本地与视觉链路都输出带层级的文字+CSS 连线 HTML，无富文本环境回退为带 ├─/└─ 的文字大纲；各入口 toast 与 PDF 多页聚合同步；此前同版本号功能：表格识别再改进——列边界改用「逐行词间隙投票」定位，修复长文字单元格填平列间隙导致 5 列错成 3 列、表头两格挤成一格；自动删掉全空尾列；合并单元格按起始列归位保住 colspan；首行仅在明显短于数据行时才用 th；原文行按表格词汇片段覆盖率整段吞掉，消除表格外漏文字与下方重复；视觉链路去重也改用短片段覆盖率，兼容两列文字交错输出；此前同版本号功能：流程图识别再改进——自动区分「层级脑图」与「交叉对应图」：脑图按主轴分层归位生成 Mermaid（多根选面积最大者作根、兄弟节点不再串成链），交叉图本地输出左右两栏文字并提示启用视觉配对；AI 视觉 flow 模式 prompt 增两类图判别标准/输出规则/示例（脑图节点用 <br/> 换行、交叉图 pairs 按线配对且忽略手写批注），pairs 解析兼容 leftText/from 等字段与数组形式、对应表多行转 <br>；此前同版本号功能：表格识别优化——本地 OCR 重建改用「全局词投影空白带」定位列边界、按词中心归位重组每行，修复居中文字/合并单元格导致的列数错乱与整行挤成一坨（规则表格 5 列准确还原、首行作表头、跨列格 colspan）；AI 视觉识别表格 prompt 增加专项规则+示例（先数列数、表头用 th、合并单元格 rowspan/colspan、表格外文字放 text、末行不漏、逐字准确），并去掉视觉模型重复塞进 text 的表格内容避免「表格+一坨重复文字」；OCR 表格单元格允许长文字换行不再顶破布局；此前同版本号功能：资源总览图片自愈增强——不再只扫正文 data-img-id，而是覆盖 imageIds/compositeImageIds/正文三类失效引用；用图片自带 group（文件夹路径）把「未归属」的真实孤儿图按位置接回原卡片，消除灰色「数据丢失」占位；匹配不到时保留失效引用并提供 ℹ️ 详情→「手动重新关联到一张真实图片」兜底；此前同版本号功能：新增 AI 视觉大模型 OCR 通道（设置页可配置 OpenAI 兼容多模态模型，优先识别表格行列/流程层级/交叉对应，失败回退 Tesseract）——表格按行列+合并单元格还原为 HTML、层级脑图出 Mermaid、交叉对应图出「原图+对应关系表」；此前同版本号功能：修复资源总览「图片数据丢失 + 真实图跑到未归属」——打开总览时自愈：正文 data-img-id 引用的真实图片按失效 id 位置接回卡片 imageIds、清除失效引用并提示；此前同版本号功能：图片/PDF 识别新增「纯文本/表格/流程图」模式切换（流程图输出 Mermaid 代码，模式偏好全站共用、记住上次选择）；资源总览补扫本机图片/PDF 库，把从「图片来源」面板导入但未关联卡片的未归属文件也显示出来；此前同版本号功能：图片/扫描页 OCR 按词坐标重建规则表格（连续多行多列→HTML table，占位符穿过题目解析后回填到题干/材料富文本）；帮助 5.5 排版优化（条目浅蓝底+左边框+紧凑行距）；「清除选中」按选区边界拆分外层样式节点，只清选中的字、相邻下划线保留，且只清线条保留文字色/背景、彩色下划线彻底去除不残留黑线；应用彩色线条前先清选区旧线（含 <u> 的 UA 黑下划线），红色划线不再被旧黑线盖住；帮助正文全文排查：图标连同紧随词组整体包进 nowrap span（U+2060 双保险），emoji 与文字不再断行；批量选择页大纲默认展开且表头可收起/展开（临时状态），每个大纲表头新增「全选/全不选」只作用于本大纲（含子大纲）卡片；新建卡片 order 改为同文件夹最大 order+1，不再排到大纲第一节前面；从文件夹页点编辑会带上当前章节，删卡后留在进入时章节；批量选择页保留大纲分组（强制展开可勾选）；删除卡片后退出编辑页、回到进入时所在文件夹（不跳别的章节）并停在删除前卡片原来的列表位置不跳顶；修复文件夹页卡片直接删除后跳到「之前打开过的其他章节」（大纲变化监听器只绑一次却闭包捕获首次 params，改为按当前 URL 文件夹重绘）；顶栏 6 个同功能按钮改用右下角同款彩色圆形图标（尺寸缩到 28px/图标 16px，与同行普通图标一致）并固定在顶栏最前面、资源总览默认收起；此前同版本号功能：导出的长材料不再被 PDF 裁断——材料块改为可自然跨页、题干主体单独设不可分页；此前同版本号功能：关键词命中列表再压缩（每项 padding 4px8px、minHeight 26px、gap 4px、高 190px，保留可滑动）；此前同版本号功能：题型标签移到进度行「1/9」后；导出弹窗「带本机标注/草稿」默认勾选；导出题本新增「👁 预览/编辑」窗口（富文本工具调整排版后按此导出 PDF）+ 答案区排版优化；全局导出数据「刷题中心」模块补齐标注/草稿/搜索历史/题型/进度等键（导入同步恢复）；此前同版本号功能：答题页草稿固定四行高度、材料区增高（maxHeight 56vh）、下方不再大片留白；「查看答案」按钮移到「上一题」前面（导航行首位）；关键词命中列表加大行距与内边距（每项 38px、gap 7px、高 240px）并可独立滑动；此前同版本号功能：画笔颜色改为与文字颜色同款面板（⭐收藏/自定义/管理/取消/⇩内联 + 色块长按排序 + 共用收藏色库）；标注面板材料区占满剩余高度、减少下方空白；笔迹按 editor/材料块锚定并随材料滚动，画笔/橡皮模式下可滚轮/⇅ 手柄/触屏纵向拖动滚动材料；草稿与标注图片启用卡片同款选中缩放工具条（内联草稿也可导入图片）；此前同版本号功能：草稿改为答题页底部内联输入（自动保存、无需弹窗，完整工具仍可打开）+ 精简工具栏补☑️智能选择按钮（全选/按句/按字数）；此前同版本号功能：关键词模式实时列出匹配题目列表（点题从该题开始）+ 画笔预设色沿用背景高亮同款（粉红/深蓝黑/青/深青+斜纹透明）+ 材料区块独立滚动（滑材料题目不跟着滚）；此前同版本号功能：标注/草稿工具栏保留智能(主题)按钮 + 撤销重做改为内容快照历史栈（文字/格式/画笔/橡皮擦均可回退）+ 清格式在精简模式保留 + 各工具行/输入框留白压缩；粗细 −/+ 按钮调小 + 橡皮擦默认改 7（比画笔大 5）、触屏按线段擦除修复、选中态更明显；底部导航加明显「写草稿」按钮、草稿面板沿用顶部工具；笔迹改内容坐标、滚动时跟随文本；此前同版本号功能：分类练习文件夹可展开题目列表、点题从该题开始 + 所有刷题入口统一设置弹窗（乱序/顺序/关键词，只复习含关键词的题）+ 出题模式压缩排版 + 搜索历史（题库搜索 + 出题关键词共用）+ 画笔预设色改与背景高亮同款（方形色块）+ 高亮/颜色面板点外部自动收起；此前同版本号功能：每题草稿（文字/图片/画笔，图片可画线，答案区对照）+ 标注工具精简（只留选中标记工具、字号前工具与清空全文去掉、选区可应用）+ 画笔/橡皮粗细 −/+（默认2、去掉框选范围）+ 清空笔迹确认 + 导出可勾选带标注/草稿 + 符号格触屏长按只排序不收藏；此前同版本号功能：删除题目时联动删空分类，回收站按整个文件夹显示（可恢复题目本体/收藏/掌握度/记录）；整体预览按材料分组——同材料只显示一份并以「一、二、…」编号，后面接着列题目（1 2 3…），材料可直接编辑；v3：一份材料共享给多道题（导入去重、编辑一处同步全部、备份带上共享材料）+ 做题页题干/材料标注（沿用富文本工具去搜替/链接，新增画笔/橡皮擦，可框选范围擦除、按题保存）；v2：答题反馈（对错/用时/答案/全站正确率）与错题报告「难度分布」压小并尽量同一行；自定义刷题「每组题数」可自定义（1–999）；首页快捷入口默认展开；所有「⇅ 排序」（分类练习/错题收藏/题目管理/练习历史）统一为同一套弹窗与排序方式（带层级的加排序范围，只排所选范围直属同级）；v1：PDF/文本「一篇材料多个题干」材料归属优化（材料一、给定资料、无标题卷首材料、无编号题干沿用共享材料、夹在题间材料自动剪除）+ 整体预览每题复选框、全选 / 非全选（反选）/ 删除（带确定确认框）；此前历史功能：分页讲义补全材料与主观题答案、纳入字段全部可 ↑↓ 排序、自定义题型与专属内容框、顶栏快捷按钮默认全部勾选（原悬浮球 6 按钮）
const PRECACHE = 'kg-shell-' + VERSION;
const RUNTIME = 'kg-runtime-' + VERSION;
const RUNTIME_MAX = 200;               // 运行时缓存条目上限，超出按先进先出清

/** 相对 SW 自身位置解析绝对 URL：缓存 key 的规范形态，子目录部署安全 */
const abs = (p) => new URL(p, self.location.href).href;

/* ---------- 预缓存清单：装完立刻断网也能开页面、能标注与导出 ---------- */
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/styles/main.css',

  /* 核心运行时代码 */
  './src/main.js',
  './src/router.js',
  './src/store.js',
  './src/cardStore.js',
  './src/db.js',
  './src/autosave.js',
  './src/migrate.js',
  './src/utils/deps.js',
  './src/utils/ocrFilter.js',
  './ocr-assets/tesseract/tesseract.min.js',
  './ocr-assets/tesseract/worker.min.js',
  './ocr-assets/jszip/jszip.min.js',     // 导入备份 / ZIP 导出 / xlsx 解析必需，自托管免 CDN 502
  './src/utils/dom.js',
  './src/utils/id.js',
  './src/utils/date.js',
  './src/utils/platform.js',
  './src/utils/pdfRender.js',
  './src/utils/pdfQuality.js',
  './src/utils/storageBudget.js',
  './src/utils/localFolder.js',
  './src/utils/floatPanel.js',
  './src/utils/pasteClean.js',
  './src/utils/excelPaste.js',
  './src/utils/richFormat.js',       // 粘贴格式面板 / 读剪贴板（表格单元格粘贴用）
  './src/utils/objectEditBridge.js', // 就地编辑表格/关系图 ↔ 主工具栏格式工具桥接
  './src/utils/objectClipboard.js',  // 表格/关系图/图片对象的复制粘贴（系统+应用内剪贴板）
  './src/utils/graphShapes.js',      // 关系图形状库：七大内置分类 + 自定义/新建/排序 + 样式变量
  './src/ui/toast.js',
  './src/ui/confirm.js',

  /* 懒加载的主要视图：点进去才 import，不预先抓就会"断网后进不去卡片" */
  './src/views/pdfViewer.js',
  './src/views/editPoint.js',
  './src/views/imageList.js',
  './src/views/annotator.js',
  './src/views/home.js',
  './src/views/chapter.js',
  './src/views/editTask.js',
  './src/views/review.js',
  './src/views/recycle.js',
  './src/views/search.js',
  './src/views/audio.js',
  './src/views/stats.js',
  './src/views/composer.js',
  './src/views/pdfImport.js',
  './src/views/pdfTextImport.js',
  './src/ui/attachmentModal.js',
  './src/utils/searchEngine.js',

  /* 第三方库不再进预缓存清单：全部改走 CDN（见 src/utils/deps.js 与 index.html 的 <script>），
   * 首次联网使用时由下面 fetch 的第 2 条规则（跨源 Stale-While-Revalidate，兼容 opaque 响应）
   * 自动落进 kg-runtime，之后断网照样可用。这里原来那 11 条 ./vendor/* 指向的目录已不存在，
   * 每次 install 都是 404 被 catch 跳过，纯属噪音，已移除。 */

  /* ==== 由 sw_check.py 自动补齐 ==== */
  './src/ui/colorPicker.js',
  './src/ui/mergeModal.js',
  './src/ui/reminder.js',
  './src/ui/reorder.js',
  './src/ui/shortcuts.js',
  './src/ui/sortable.js',
  './src/ui/speech.js',
  './src/ui/theme.js',
  './src/utils/canvas.js',
  './src/utils/emojiReplacer.js',
  './src/views/ankiExport.js',
  './src/views/annotatorPaper.js',
  './src/views/annotatorTape.js',
  './src/views/annotatorText.js',
  './src/views/batchImport.js',
  './src/views/countdownPage.js',
  './src/views/errorBook.js',
  './src/views/exporter.js',
  './src/views/help.js',
  './src/views/importDoc.js',
  './src/views/inbox.js',
  './src/views/ocr.js',
  './src/views/ocrOnly.js',
  './src/utils/ocrTable.js',        // OCR 词坐标→表格（ocrOnly/quizImport 静态依赖）
  './src/utils/ocrFlow.js',         // OCR 词坐标→Mermaid 流程图（ocrOnly 静态依赖）
  './src/utils/ocrMode.js',         // 识别模式偏好与切换行（editPoint/quizRich/quizImport 静态依赖）
  './src/utils/visionOcr.js',       // AI 视觉大模型 OCR 通道（ocrOnly/settings 静态依赖）
  './src/views/patternCrop.js',
  './src/views/pdfImportMode.js',
  './src/views/resourceOverview.js',
  './src/views/settings.js',
  './src/views/template.js',
  './src/views/uploadPdf.js',

  /* ==== 拆分后的新模块（缺这些会导致断网进不去标注/设置/编辑页）==== */
  './src/views/annotatorShared.js',
  './src/views/annotatorTextLink.js',
  './src/views/annotatorPdfPanel.js',
  './src/views/annotatorPdfScroll.js',
  './src/views/annotatorEye.js',
  './src/views/pdfPageOps.js',
  './src/views/pdfPageSeq.js',
  './src/views/editPointHelpers.js',
  './src/views/pdfViewerActions.js',
  './src/views/pdfViewerTools.js',
  './src/views/settingsExport.js',
  './src/views/settingsImport.js',
  './src/views/textToolbar.js',
  './src/views/tableEditor.js',       // 表格调整编辑器（工具栏与双击表格入口）
  './src/views/graphEditor.js',       // 关系图编辑器（位置化文字块 + 手动连线 + 等比完整展示）
  './src/views/textToolbarContent.js',
  './src/views/textToolbarPanels.js',
  './src/utils/favFolders.js',
  './src/utils/backupShared.js',
  './src/views/favFolderPicker.js',
  './src/views/textShuffle.js',
  './src/utils/quizStore.js',
  './src/utils/quizPaperParse.js',
  './src/views/quizImport.js',
  './src/utils/quizRich.js',
  './src/views/quizRichEditor.js',
  './src/views/quizCenter.js',
  // 首页/编辑页静态依赖但此前漏掉的（首次点击要回源网络的主因之一）
  './src/ui/backupBanner.js',
  './src/utils/imgWidget.js',         // 对象化缩放 + 关系图按容器宽度等比完整展示
  './src/utils/migrateBase64.js',

  /* ==== 静态依赖闭包（断网必修）====
   * 下面 5 个是被已预缓存页面「静态 import」的：chapter.js → chapterCard/chapterReview，
   * editPoint.js → linkBtn，settings/settingsExport/settingsImport → richtext/richimg。
   * 缺了它们不是"某个功能用不了"，而是断网点进这些页直接模块解析失败、整页白屏。 */
  './src/views/chapterCard.js',      // 卡片列表（149 KB，卡片页主体）
  './src/views/chapterReview.js',    // 复习模式（61 KB）
  './src/views/linkBtn.js',          // 卡片内链接按钮
  './src/utils/richtext.js',         // 富文本 ↔ Markdown（导出/导入/设置都在用）
  './src/utils/richimg.js',          // 图片转 objectURL + 关系图展示/导出等比完整展示

  /* ==== 高频动态页 ==== */
  './src/utils/outlineStore.js',     // PDF 大纲/书签：导入导出时动态引用，失败会被 catch 吞掉，断网会静默丢大纲
  './src/ui/dataDoctor.js',          // 设置里的「🩺 数据体检」

  /* tesseract 的 core wasm（约 3.9MB）与中英文语言包（约 4.6MB）故意不预缓存：
   * 它们只在第一次用 OCR 时才需要，交给下面的 CacheFirst 在联网期间自动落盘即可。
   * 放进来会让 install 变慢、易超配额、失败率上升。
   * 注意源已换成国内可达镜像（cdnjs / npmmirror / jsdelivr-gcore），
   * 换源后地址变了，旧缓存不会命中，首次 OCR 会重新下载一次。 */

];

/* ---------- install：逐个抓，任一文件缺失只跳过，不拖垮整个安装 ---------- */
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(PRECACHE);
    for (const rel of SHELL) {
      try {
        const url = abs(rel);
        // 新版本必须优先从网络拿最新文件（cache: 'reload' 绕过 HTTP 缓存），不跳过同名缓存里的旧条目。
        // 之前这里先 caches.match(url) 复用「任意旧版本缓存」，导致升了 VERSION 仍把旧 JS 原样复制进新缓存；
        // 版本号重置为 v1 时也可能遇到历史同名 kg-shell-v1，所以每次安装都全量重取覆盖。
        try {
          await cache.add(new Request(url, { cache: 'reload' }));
        } catch (netErr) {
          const old = await caches.match(url);
          if (old) await cache.put(url, old.clone());
        }
      } catch (err) {
      }
    }
    // 清掉 RUNTIME 里残留的旧应用代码副本。
    // 根因：fetch 对应用代码是 NetworkFirst，先查 RUNTIME(kg-runtime-vN) 再查 PRECACHE。
    // 之前每次 install 只用 cache:'reload' 刷新了 PRECACHE，RUNTIME 里由 NetworkFirst
    // 缓存下来的旧 graphEditor.js / tableEditor.js 等副本没被清理，后续请求会优先命中
    // 这些旧副本 —— 于是「代码明明更新了、界面却一直是旧的」，表现为新工具分组"消失"。
    // 每次 install（sw.js 内容变化触发）清一次，让应用代码回落到全新的 PRECACHE。
    try {
      const rt = await caches.open(RUNTIME);
      const keys = await rt.keys();
      const stale = keys.filter(r => {
        const p = new URL(r.url).pathname;
        return p.indexOf('/src/') !== -1 || p.indexOf('/assets/') !== -1 || /\/index\.html$/.test(p);
      });
      await Promise.all(stale.map(r => rt.delete(r)));
    } catch (_) { }
    await self.skipWaiting();
  })());
});

/* ---------- activate：清掉旧版本缓存，立即接管所有已打开页面 ---------- */
self.addEventListener('activate', (e) => {
  const keep = [PRECACHE, RUNTIME];
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !keep.includes(k)).map(k => caches.delete(k)));
    await self.clients.claim();
    const all = await self.clients.matchAll({ type: 'window' });
    all.forEach(c => c.postMessage({ type: 'SW_READY', version: VERSION }));
  })());
});

/* ---------- message：页面主动要求换新 / 预热一批资源 ---------- */
self.addEventListener('message', (e) => {
  const d = e.data;
  if (d === 'SKIP_WAITING' || (d && d.type === 'SKIP_WAITING')) self.skipWaiting();
  if (d && d.type === 'PRECACHE' && Array.isArray(d.urls)) {
    e.waitUntil((async () => {
      const c = await caches.open(RUNTIME);
      for (const u of d.urls) {
        try { await c.add(new Request(u, { cache: 'reload' })); } catch (_) { }
      }
    })());
  }
});

/** 可缓存的静态资源后缀（含 wasm / 语言包 / 字体） */
const STATIC_RE = /\.(js|mjs|css|html|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|json|map|pdf|traineddata(\.gz)?)$/i;

/** 弱网兜底：网络优先但不等死。超过时限就先返回缓存，网络响应在后台继续写回缓存。
 *  旧逻辑直接 await fetch(no-store) 没有超时：手机信号差/CDN 卡住时会一直等 TCP 超时，
 *  PWA 启动画面（资料复习系统）就会卡很久。 */
const NAV_TIMEOUT = 1200;    // 页面导航（index.html）
const CODE_TIMEOUT = 600;    // 应用 JS/CSS：模块依赖是分波加载的，超时要短，否则每层都等一次
const delay = (ms) => new Promise(r => setTimeout(r, ms));
function raceTimeout(promise, ms) {
  return Promise.race([promise, delay(ms).then(() => null)]);
}

/** 运行时缓存按先进先出裁剪，防止无限膨胀挤掉预缓存 */
async function trim(cacheName, max) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= max) return;
    await Promise.all(keys.slice(0, keys.length - max).map(r => cache.delete(r)));
  } catch (_) { /* 配额错误吞掉，不影响本次请求 */ }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                 // 写操作绝不拦截

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  /* 1) 页面导航（冷启动 / 点桌面图标）：先联网，慢/断网回落缓存里的 index.html */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(PRECACHE);
      const indexPath = abs('./index.html');
      const cached = (await cache.match(indexPath)) || (await caches.match(abs('./')));
      // no-store：绕过 HTTP 启发式缓存。本地静态服务器（python http.server / 类似工具）
      // 不发 Cache-Control，浏览器会按 (now - Last-Modified)/10 自己缓存一段时间，
      // 于是「改了 JS、刷新还是旧界面」——NetworkFirst 也就名存实亡了。
      const netPromise = fetch(req, { cache: 'no-store' }).then(async (res) => {
        if (res && res.ok) {
          try { await cache.put(indexPath, res.clone()); } catch (_) { }
        }
        return res;
      });
      if (!cached) {
        try {
          return await netPromise;
        } catch (err) {
          return new Response(
            '<!doctype html><meta charset="utf-8">'
            + '<body style="font-family:system-ui,sans-serif;padding:28px;line-height:1.7">'
            + '<h3>离线，且本机尚未缓存应用外壳</h3>'
            + '<p>请先在有网络时打开一次本应用，让它把 index.html 与 src/ 抓下来；'
            + '之后断网即可正常使用。</p></body>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      }
      netPromise.catch(() => { });
      const fresh = await raceTimeout(netPromise.then(r => (r && r.ok ? r : null)).catch(() => null), NAV_TIMEOUT);
      return fresh || cached;
    })());
    return;
  }

  /* 2) 跨源请求（万一某处还残留 CDN 硬编码）：Stale-While-Revalidate */
  if (!sameOrigin) {
    if (!STATIC_RE.test(url.pathname)) return;

    /* 2a) 大体积资源（OCR 语言包 / core wasm）仍然缓存，保证断网也能识别，
     *     但入缓存前统一去掉 query 串、并配合页面侧的「缓存体积上限」自动裁剪，
     *     避免同一个文件因 ?v= 不同被重复存成多份（这是缓存膨胀到 70MB+ 的主因）。 */

    e.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req).then(res => {
        // CDN 脚本以 no-cors 加载，响应是 opaque（res.ok 恒为 false）——必须一并缓存，
        // 否则离线时 PDF / OCR / 导出等第三方库全部加载失败。
        if (res && (res.ok || res.type === 'opaque')) {
          // 统一去掉 query 再入缓存：CDN / OCR 每次带的 ?v= / ?t= 不同，
          // 按原样 put 会为同一个文件堆出多份副本（卡片多、OCR 多时尤其明显）。
          const keyUrl = url.origin + url.pathname;
          cache.put(keyUrl, res.clone()).then(() => trim(RUNTIME, RUNTIME_MAX)).catch(() => { });
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })());
    return;
  }

  /* 3) 带 query 且不像静态资源的同源请求（接口式调用）不缓存，避免污染 */
  if (url.search && !STATIC_RE.test(url.pathname)) return;

  /* 4) 同源静态资源 */
  if (STATIC_RE.test(url.pathname)) {
    /* 4a) 应用代码与样式：NetworkFirst —— 联网时永远拿最新版，断网才回落缓存。
     * 这是"覆盖了 JS/CSS 却没生效"的根治：CacheFirst 会一直返回旧代码。 */
    const isAppCode = /\/src\/|\/assets\/|\/index\.html$/.test(url.pathname);
    if (isAppCode) {
      e.respondWith((async () => {
        const cache = await caches.open(RUNTIME);
        const shell = await caches.open(PRECACHE);
        // 之前只查 RUNTIME：预缓存（PRECACHE）里的懒加载页面永远命中不了，
        // 于是每个页面「第一次点进去」都必须回源等网络（弱网/移动端就是卡 1~2 秒）。
        // 现在 RUNTIME → PRECACHE 依次查，命中就先出页面，再在后台静默刷新到 RUNTIME。
        let cached = await cache.match(req);
        if (!cached) cached = await shell.match(req, { ignoreSearch: true });
        // no-store：见导航分支的说明。没有它，本地服务器的 JS 会被浏览器启发式缓存，
        // 刷新时直接吃本地副本，改了代码也看不到变化。
        const netPromise = fetch(req, { cache: 'no-store' }).then(async (res) => {
          if (res && res.ok && res.type === 'basic') {
            try {
              await cache.put(req, res.clone());
              trim(RUNTIME, RUNTIME_MAX);
            } catch (_) { }
          }
          return res;
        });
        if (!cached) return netPromise;
        netPromise.catch(() => { });
        // 有缓存时不再干等 600ms 网络：快网 120ms 内拿到新代码就用新的，否则立即用缓存（后台继续写入）
        const fresh = await raceTimeout(netPromise.then(r => (r && r.ok ? r : null)).catch(() => null), 120);
        return fresh || cached;
      })());
      return;
    }

    /* 4b) vendor / wasm / 字体 / tessdata：体量大且很少变，继续 CacheFirst */
    e.respondWith((async () => {
      const isVendor = url.pathname.indexOf('vendor/') !== -1;
      const hit = await caches.match(req, { ignoreSearch: isVendor });   // vendor 带 ?v= 也命中同一份
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok && res.type === 'basic') {
          const cache = await caches.open(RUNTIME);
          await cache.put(req, res.clone());
          trim(RUNTIME, RUNTIME_MAX);
        }
        return res;
      } catch (err) {
        /* 断网且从未缓存：对 pdf worker / wasm 明确报 504，让上层出中文提示而不是静默白屏 */
        if (/(\.wasm$|pdf\.worker)/.test(url.pathname)) {
          return new Response('offline-missing-asset', { status: 504 });
        }
        throw err;
      }
    })());
    return;
  }

  /* 5) 其余同源请求：默认放行 */
});

/* 未捕获错误打日志，方便手机连电脑用 chrome://inspect 排查 */
self.addEventListener('error', (e) => console.error('[SW] error', e.message));
