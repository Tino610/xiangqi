# xiangqi.html 设计文档

面向本文件的后续维护者。文中函数名、变量名与代码一致。
数据协议（FEN、坐标串、对局记录、配置、联机预案）的完整设计见 **PROTOCOL.md**。

## 1. 设计目标

1. **零依赖、少文件**：`xiangqi.html`（样式+UI）+ `engine.js`（规则引擎）+ `net.js`（联机协议），无 npm 依赖、无构建步骤；浏览器直接打开或 `node tools/serve.js` 起服务均可玩。
2. **规则正确性优先**：规则引擎为不依赖 DOM 的纯函数，可独立验证（初始局面红方 44 个合法着法为基准）。
3. **标准协议**：局面用 FEN、着法用规范坐标串、结果为 PGN 惯例码；中文记谱仅作显示。为联机（P2P）打底。
4. **状态可恢复**：每步自动存档；悔棋/判和/回放共用同一份着法数据，天然一致。
5. **可测试**：逻辑不绑定浏览器，能在 Node vm 沙箱中整文件跑通。

## 2. 总体架构

三个 JS 单元 + 一个 HTML 骨架，`<script src>` 顺序加载（UMD：浏览器全局 / Node `require` 双导出）：

```
engine.js   规则引擎与标准协议（零 DOM）：常量、FEN/坐标串编解码、连接码 base64url、
            中文记谱、走法生成、class Engine、replayFrom/validRecord
net.js      联机协议层（零 DOM）：class NetGame——握手/阵营裁决/着法同步(seq+resync)/
            fenKey 核对/认输/和棋/心跳（PROTOCOL.md §7.3 消息状态机）
xiangqi.html
├── <style>   视觉层：木纹棋盘、棋子、走子标记、结算弹窗、回放条、设置面板、联机面板
├── <body>    骨架：状态栏 / 工具条（含 🌐 联机）/ 回放条 / 棋盘容器 / 记谱面板 /
│             设置弹窗(#cfgOverlay) / 联机弹窗(#netOverlay) / 帮助弹窗(#helpOverlay)
└── <script>  UI 层（"use strict"），从 XQ/XQNet 解构引擎后，模块依次为：
     1. 页面常量     CELL/MG/W/H、棋子显示字表 CN_RED/CN_BLK、SAVE_KEY(_V1)/CONFIG_KEY
     2. UI 状态      sel/legalTargets/moving/soundOn、回放状态（对局状态归 Engine）
     3. 音效引擎     Web Audio 合成（tone / gong）
     4. 棋盘绘制     drawBoard()：SVG 线、九宫斜线、炮兵位标记、楚河汉界
     5. 渲染层       pieceEls + render() / rebuildPieces() / renderRecord()
     6. 交互         onCell() / doMove()（本地或经 NetGame）/ moveVisuals() / endLabel()
     7. 持久化       saveGame() / restoreGame()（存档即对局记录；联机遇局不写档）
     8. 配置         DEFAULT_CONFIG/validConfig/loadConfig/saveConfig + 设置面板接线
     9. 控制         restart() / 悔棋 / 音效开关（联机中均有守卫）
     10. 棋谱导出    downloadFile() + 导出处理器（记谱 + FEN/MOVES/RESULT 数据块）
     11. 加载与回放  parseGameRecord() / applyReplayPos() / replayStep()
     12. 联机        RTCPeerConnection/DataChannel 接线 + 手动/中转信令 UI +
                     服务器中转（serve.js /ws 数据中继，非 P2P）+
                     NetGame 事件 → 动画/弹窗/状态栏（netEvent，moveVisuals 与本地共用）
     13. 启动与响应式 fitBoard()
```

数据流（本地）：**UI 事件 → Engine 改状态 → render()/renderRecord() → saveGame()**。
数据流（联机）：**本地 doMove → NetGame.sendMove（引擎校验+应用+广播）→ 对端
NetGame.feed → 引擎应用 → 'remote-move' 事件 → moveVisuals() 动画/音效/弹窗**。
传输层可插拔：手动/中转信令下是 DataChannel；服务器中转模式（PROTOCOL.md §7.2 方案 C）
下是 `tools/serve.js` `/ws` 的 WebSocket 房间中继——NetGame 协议状态机两种模式零差别。
规则引擎、记谱、协议编解码、Engine、NetGame 均不读 DOM；UI 只读状态、调命令。

## 3. 数据模型

### 3.1 棋盘

- `10 行 × 9 列`，`engine.board[r][c]` 为棋子字符或 `null`。行 0 为黑方底线，行 9 为红方底线；红方向上走（行号减小）。
- 大写 = 红、小写 = 黑（`sideOf()` 按大小写判定）。棋子字符与 FEN 完全一致，零转换。
- 初始局面由 `initBoard() = parseFen(INIT_FEN).board` 生成。
- 坐标 → 像素：`px(r,c) = [MG + c*CELL - 26, MG + r*CELL - 26]`（棋子直径 52px，居中于交叉点）。

### 3.2 着法条目（`engine.moves[]`）

```js
{ mv: 'h7e7', side, from: [r,c], to: [r,c], key: fenKey, text: '炮二平五（将军）', captured }
```

- `mv`：规范坐标串（列 a–i = 0–8，行 0–9 = 0–9，0 为黑方底线），**权威数据**。
- `text`：中文记谱 + 后缀（`（将军）` / `（绝杀）` / `（困毙）` / `（重复判和）`），渲染用，可重放派生。
- `key`：局面指纹 `fenKey()` = FEN 局面字段 + 走子方（w/b），供重复判和与读档重建。
- 着法表同时充当：记谱面板数据源、悔棋的"undo log"、导出棋谱的坐标数据、读档时重建重复计数的依据。

### 3.3 对局记录与存档（localStorage `xiangqi_save_v2`）

存档就是标准对局记录（`Engine.toRecord()`）：

```json
{ "format": "xiangqi-game-v2",
  "startFen": "rnbakabnr/…/RNBAKABNR w - - 0 1",
  "moves": ["h7e7", "b2e2", "..."],
  "result": "1-0 | 0-1 | 1/2-1/2 | *",
  "meta": { "date": "2026-12-20" } }
```

- 不存整盘快照与派生字段（lastMove/gameOver 等）——存档更小、永不与着法表失同步。
- `validRecord()` 校验：format、startFen 可解析、着法为合法坐标串、**逐步重放合法性**、`result` 与重放推演一致（防篡改）。任一不过即整档拒绝、开新局。
- **旧版存档（`xiangqi_save_v1`）已淘汰**：启动时检测到即删除，不迁移。

## 4. 规则引擎

纯函数层，不依赖 DOM：

- **`pseudoMoves(bd,r,c)`** 单子伪合法着法，按子力分支：将/士限九宫；象田字两步、塞象眼、不过河；马日字八向、查马腿；车射线；炮"直线走、隔一子吃"；兵一步向前、过河可横走、永不后退。`add()` 统一过滤越界与同色子。
- **`attacked(bd,r,c,bySide)`**：(r,c) 是否被 bySide 攻击。暴力遍历对方所有棋子的 `pseudoMoves`，另加**白脸将特判**：双方将帅同列且中间无遮挡视为互吃。
- **`legalMoves()`**：在棋盘副本上模拟走子，丢弃会使己方被将（含照面）的着法。
- **`hasAnyLegalMove()`**：一方是否有任何合法着法，绝杀/困毙判定的依据。
- **`fenKey(bd,side)`**：局面指纹（FEN 局面字段 + w/b），供重复判和。

判定顺序（`Engine.applyMove` 内）：先绝杀/困毙（对方无合法着法），再将军（对方被将），最后重复判和。

## 5. 对局引擎（Engine）

`class Engine`：纯逻辑状态机，API 与 C++ 版 `core::Game` 对齐（联机时服务器可跑同一引擎做权威校验，见 PROTOCOL.md §7）。

- 状态：`board / turn / startFen / side0 / moves / repCount / lastMove / gameOver / matedKing / result / endKind / winner`。
- 命令：`reset(startFen?)`、`setPosition(bd,side)`（回放/自定义局面）、`applyMove(mvStr|{from,to})`、`undo()`、`loadRecord(rec)`、`toRecord()`。
- 查询：`fen()`、`legalTargets(from)`。
- 事件：`addListener(fn)` / `removeListener(fn)`，任何状态变化后 `_notify()`（Phase 1 仅预留，UI 用显式渲染；联机驱动时用）。
- `applyMove` 返回 `{ok, text, suffix, captured, check, endKind}` 或 `{ok:false, reason}`（badmove/nopiece/wrongturn/illegal/over）。
- 配套纯函数：`boardAfterMoves(startBd,list,n)` 重放重建；`replayFrom(startFen,mvList)` 逐步校验重放（返回新 Engine 或 null）；`validRecord(rec)` 记录校验。

## 6. 记谱

标准中文记谱：

- 纵线编号：红用汉字数字、从红方右起（列 8 = "一" … 列 0 = "九"）；黑用阿拉伯数字、从黑方右起（列 0 = "1" … 列 8 = "9"）。
- 直线子力（车炮兵将）进/退记**步数**；斜线子力（马相仕）及一切平移记**目标纵线**。
- 同列同类多子：2 枚 = 前/后；3 枚 = 前/中/后；≥4 枚（只可能出现兵/卒）按常见软件惯例 前/中/后/后（官方记谱无唯一约定）。
- 记谱必须在走子**之前**调用（依赖走子前盘面）。

## 7. 渲染层

棋盘线由 SVG 一次性绘制；棋子与走子标记是绝对定位 div，叠在 SVG 上。渲染读取 `engine.*` 状态。

- **增量渲染 `render()`**：`pieceEls[r][c]` 缓存每格 DOM。空格 → 移除元素；有子无元素 → 创建；有子有元素 → 只更新类名（sel/lastmove/mated）并**重新绑定点击闭包**（元素复用，闭包须指向当前格子）。
- **走子动画（`doMove` 内）**：更新棋盘前把源格元素移交目标格并写入新 left/top，CSS `transition` 产生滑动；被吃子加 `.captured`（缩小淡出，220ms 后移除 DOM）；期间 `moving=true` 屏蔽点击（200ms 后解除）。
- **`rebuildPieces()`** = 清空 + render，用于悔棋 / 重开 / 回放 / 读档等整盘变化场景。
- 走子标记 `.mark`（蓝点/红圈）每次 render 重建，不复用。
- `renderRecord()`：回放模式显示 `replayList.slice(0,replayPos)`，否则 `engine.moves`。

## 8. 交互与状态

`onCell(r,c)`：

1. 对局结束 / 回放模式 / 动画期间忽略；
2. 已选中：点合法目标 → `doMove`；点同一棋子 → 取消选择；点同色其他子 → 改选；否则取消；
3. 未选中：点同色子 → 选中并计算 `legalTargets`。

`doMove()` 流程：`engine.applyMove()`（记谱在走子前、绝杀/困毙/将军/重复判和判定全在引擎内）→ 动画移交 → 音效 → 结算弹窗（`endLabel()` 把结果码转中文文案）→ `renderRecord` → `render` → `saveGame`。

## 9. 持久化与悔棋

- 每步存档；启动先 `restoreGame()`（顺带清理 v1 旧键），失败则 `restart()`；`beforeunload` 在对局进行中弹确认，防误丢。
- **悔棋为重建式**：不维护快照栈。`Engine.undo()` 弹出最后着法后从 `startFen` 重放重建棋盘；回合按奇偶恢复（相对 `side0`）；`lastMove` 取剩余着法表末项；重复计数同步回退。**步数无上限**。
- 读档 = `engine.loadRecord(rec)`：校验 + 重放，重建棋盘、着法表（含记谱文本）、`repCount` 与全部派生状态。

## 10. 重复局面判和

- 每步计算 `fenKey`（FEN 局面字段 + 走子方）累加 `repCount`；同一指纹第 **3** 次出现且对局未结束 → 弹窗"和棋"，记谱加 `（重复判和）`，`result='1/2-1/2'`。
- 悔棋同步递减计数，归零即删除条目，避免残留计数导致日后提前判和。
- 采用休闲棋常见的三次重复惯例，**非**完整亚洲规则（长将/长捉判负等未实现），见第 15 节。

## 11. 配置（`xiangqi_config_v1`）

设置面板（⚙）字段持久化到 localStorage，schema 与校验见 PROTOCOL.md §7.5：

- `DEFAULT_CONFIG` / `validConfig()`（端口 1–65535、mode 枚举、类型检查）/ `loadConfig()`（损坏回落默认）/ `saveConfig()`。
- Phase 1 启用：昵称、音效开关（工具条 🔊 按钮与面板复选框双向同步）；联机参数（手动/中转信令、远端 ip:port、STUN/TURN）UI 已就位但整体隐藏（`#cfgNet`），Phase 2 启用。
- 配置在创建/加入对局时读取，对局中不热加载。

## 12. 棋谱导出 / 导入与回放

导出 TXT 结构：

```
中国象棋对局棋谱
日期：…
结果：…

1. 炮二平五　炮2平5
2. …

--- 以下为回放数据，供程序加载使用，请勿修改或删除 ---
FEN rnbakabnr/…/RNBAKABNR w - - 0 1
MOVES h7e7 b2e2 …
RESULT 1-0
ENDEDBY resign
```

- **回放模式下的导出导出 `replayRec`**（当前加载的棋谱），而非内存旧对局；结果行按棋谱终局计算（绝杀/困毙/未分胜负）。
- **导入仅支持新格式**：`parseGameRecord()` 返回 `{kind:'record'|'legacy'|'invalid'}`；旧版 `坐标 红 7,7 7,4` 行判 legacy 并拒绝；`MOVES` 支持多行续写。record 再经 `validRecord`/`loadRecord` 逐步校验 + RESULT/endedBy 一致性核对 → 进入回放模式（防篡改）。
- **回放**：`applyReplayPos()` 从棋谱起始局面重放前 `replayPos` 步重建棋盘（借 `engine.setPosition` 承载显示状态）；走子方按奇偶推得；支持单步、自动播放（间隔可调、改间隔即时生效）、首尾跳转；末步自动停表。

## 13. 音效

Web Audio 实时合成，不加载资源：

- `tone()`：振荡器 + 指数包络，用于选子/走子/吃子/胜利琶音。
- `gong()`：铜锣物理建模——6 组**非谐波**分音（高频衰减更快、起音略高后滑向基频）+ 低频锣体 + 带通滤波白噪声敲击瞬态。
- 首次用户交互预热 AudioContext（`resume` 异步，避免首个音效丢失）；AudioContext 不可用时整链路安全降级为无声（测试沙箱即依赖此路径）。
- 开关持久化于配置 `sound`。

## 14. 响应式

`fitBoard()`：`scale = min(1, (视口宽 − 32) / 560)`，对 `#boardWrap` 施加 `transform: scale()`；占位容器 `#boardHolder` 同步写入缩放后的宽高以维持布局（transform 不占布局空间）。监听 `resize`。

## 15. 测试

`tests/run.js`（运行器）+ `tests/cases.js`（页面用例）+ `tests/engine.test.js` / `tests/net.test.js`（引擎与协议单元测试，Node 直接 require，由 run.js 以子进程一并执行），退出码可接 CI。

技术要点：游戏脚本与用例**拼接到同一 vm 编译单元**，用例与游戏代码共享词法作用域，可直接访问 `let/const` 顶层绑定（`engine`、`doMove`、`fenKey`、`config` 等）；DOM 用最小桩（元素/classList/localStorage 内存后端、FileReader 同步回调、Blob/alert 记录通道），`__store/__alerts/__blobs` 作为断言通道。

| 组 | 覆盖点 |
|---|---|
| 1 启动 | 棋盘生成、新局状态、初始 FEN、32 子渲染、状态栏 |
| 2 FEN | 编解码往返（初始/中局）、走子方 w/b/r、严格六字段及非法 FEN 拒绝 |
| 3 坐标串 | 编解码、90 格全范围往返、越界/畸形/非字符串拒绝 |
| 4 走子 | 记谱文本、坐标串、fenKey、动画移交、wrongturn、Engine 事件/loadRecord |
| 5 悔棋 | 状态回退、计数清除、无上限重建后与初始局面逐格一致 |
| 6 重复判和 | 8 步触发、弹窗、记谱标注、结果码、判和后悔棋计数回退 |
| 7 存档 | v2 记录结构、正常恢复、6 种篡改拒绝、v1 清理、损坏拒绝 |
| 8 记谱 | 红 4 兵同列前/中/后/后、黑卒前后次序与阿拉伯数字 |
| 9 导出 | 空局提示、记谱/FEN/MOVES/RESULT/ENDEDBY 数据块、回放导出不混入旧对局 |
| 10 解析 | 新格式（多行 MOVES、BOM）、legacy 拒绝、缺行/非法值拒绝 |
| 11 导入 | 端到端（FileReader 桩）：进入回放、非法着法/RESULT 拒绝、认输棋谱回导、退出回放 |
| 12 回放 | 起点、前进、后退 |
| 13 交互 | 选中、再点取消、点击走子链路、宽/窄屏缩放与占位容器宽高 |
| 14 配置 | 默认值、非法回落、持久化往返、保存按钮、音效应用 |
| 15 连接码 | XQ1 编解码往返（含 UTF-8）、原始 SDP 识别、非法输入拒绝 |
| 16 回归 | 初始局面 44 合法着法、绝杀/困毙/白脸将判定、DOM 元素复用、坐标更新 |
| 17 联机守卫 | netActive/netBusy 判定、联机中悔棋/重开/加载拦截、走子经 NetGame、不写存档、状态栏标识、结束后清理 |
| 18 服务器中转 | validConfig 接受 mode=server、srvWsUrl 同源/自定义/file:// 推导、netSrvBox 显隐、wantSide 接线（创建者 r/加入者 b） |
| 19 执黑翻转 | 本地常规朝向、执黑显示位旋转 180°（棋子移到镜像格）、执红/离开联机恢复常规朝向 |
| 20 中转信令时序 | 等待/事件两种到达顺序、离开对局清空队列 |
| 21 帮助与昵称 | 帮助面板、昵称文本显示与 HTML 转义（为空省略） |

页面用例规模：**177 条断言，21 个分组**。另有单元测试：`engine.test.js` 39 条
（UMD 导出、44 着基准、FEN/坐标串/连接码、Engine 行为、validRecord 防篡改、
认输/协议和记录、replayFrom）；`net.test.js` 39 条（握手时序容错、阵营裁决、
着法同步与 seq 缺口、resync/fen-check、绝杀 end 广播、认输/和棋、心跳与断开）；
`ws-relay.test.js` 14 条（真起 serve.js + 原生 WebSocket：房间配对、原样转发含
中文/协议 error 保真、房间隔离、room-full/bad-room、peer-left、断开后存活）；
`relay.test.js` 10 条（真起 relay.js：信令通道语义——joined/peer-joined、sig 长
payload 保真、非 sig 不转发、no-peer/room-full/bad-room、peer-left、断开后存活）。
中转信令全链路（建房→延迟加入→WebRTC 握手→着法互传）经 headless Firefox E2E 验证。
`tools/serve.js` 服务器中转模式另经 headless Firefox E2E 验证（双 tab 建房→加入→
开局→互走一着→求和终局全链路）。

## 16. 取舍与已知限制

1. 重复判和采用三次重复惯例；长将/长捉等亚洲规则条款未实现。
2. 同列 ≥4 枚同类子记谱无官方唯一约定，采用前/中/后/后。
3. 同设备人人对战之外，Phase 2 已实现 P2P 联机（WebRTC DataChannel，PROTOCOL.md §7）：无游戏服务器、无权威裁决、无防外挂、无可信计时（§7.1 信任模型）；`chat` 消息与 trickle ICE 留作后续优化。服务器中转模式（§7.2 方案 C）是中继而非权威——服务器可见着法、无保密性，完整性仍靠协议自校验。
4. 旧格式（v1 存档、旧坐标棋谱）彻底淘汰，不做兼容与迁移——换取代码简单。
5. `beforeunload` 提示是刻意的防丢棋保护。
6. 滑动动画只用于 `doMove`；悔棋/回放/读档为全量重建（无动画），换取实现简单。
7. 规则引擎为"暴力扫描 + 副本模拟"，人人在玩速度下绰绰有余；未做搜索优化（无 AI 故不需要）。
8. 回放借 `engine.setPosition` + 直接覆写派生字段承载显示状态（非 Engine 正式 API），联机化时再收敛。
9. 联机对局不写本地存档；认输/协议和棋谱依赖记录 `meta.endedBy` 通过校验（导出/导入已兼容）。断线重连（ICE restart + resync）协议消息已就绪、UI 未做。

## 17. 机器学习调研

详细的算法分类、arXiv 论文列表、数据/模型/训练方案、Zig/WASM 接入要点和验证计划见 [ML_RESEARCH.md](ML_RESEARCH.md)。该文档目前只是调研与设计方案，不改变现有规则引擎和联机协议。
