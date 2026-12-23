# 标准协议升级设计（网页版 → 联机准备）

面向后续实现者。目标：把 `xiangqi.html` 的数据表示统一到标准格式，
为联机版（P2P 对弈）打底。**Phase 1 不改变任何玩法与操作**（UI、交互不变），
只升级内部数据与文件格式；**旧格式（v1 存档、旧坐标棋谱）直接淘汰，不做兼容**。

修订记录：
- r4（2026-12-20）：Phase 1 已实现并通过测试（130 断言）；补充 MOVES 多行续写的解析支持。
- r3（2026-12-20）：新增配置系统：手动信令详细流程、远端 ip:port（中转地址）配置、设置面板。
- r2（2026-12-20）：取消旧格式兼容；联机预案由 C/S 改为 P2P。
- r1：初版。

## 0. 设计原则

1. **标准优先**：局面 = FEN，着法 = 规范坐标串，结果 = PGN 惯例代码。
2. **中文记谱只是显示**：不作为存储/传输格式，由着法表派生。
3. **单一数据源**：着法表（+ 起始 FEN）是唯一事实，棋盘/回合/重复计数/记谱全部由重放派生——延续现有"重建式"哲学。
4. **引擎与 UI 分离**：规则引擎可被本地 UI 或远端对局驱动，API 与 C++ 版 `core::Game` 对齐，两版可交叉验证。
5. **不留旧格式**：v1 存档与旧版棋谱文件不迁移、不解析，检测到即忽略；代码零迁移负担。
6. **Phase 1 维持单文件零依赖**；联机时（Phase 2）再把引擎抽成共享模块。

## 1. 局面编码：FEN

采用中国象棋标准 FEN，6 字段空格分隔：

```
<局面> <走子方> - - <半回合计数> <全回合号>
```

初始局面：

```
rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1
```

约定（与现有代码、C++ `include/xiangqi/core/notation.hpp` 一致）：

- **行序**：rank 0（黑方底线）在前，逐行 `/` 分隔。与 `board[r][c]` 的 r 序一致，零转换。
- **棋子字符**：大写红（K帥 A仕 B相 N馬 R車 C炮 P兵）、小写黑。现有内部表示已完全兼容。
- **走子方**：`w` = 红，`b` = 黑。解析时宽容：`r` 亦接受为红（兼容他软件）。
- **空位**：`1`–`9` 数字压缩。
- **后 4 字段**：Phase 1 固定输出 `- - 0 1`（无 50 着规则，计数无意义），解析时只校验字段及数值格式，不参与规则。字段保留，未来规则可直接启用。

新增纯函数：

```js
boardToFen(bd, side)          // → 6 字段 FEN 字符串
parseFen(fen)                 // → { board, side } 或 null（非法）
fenKey(fen)                   // 局面字段 + 走子方，判重/校验用（取代 posKey）
```

校验规则与现有 `validSave()` 一致：必须为 6 字段，10×9、字符集合法、双方各恰一个 K/k，半回合/全回合数为有效非负整数（全回合从 1 开始）。

## 2. 着法编码：规范坐标串

UCI 风格字符串 `<起列><起行><止列><止行>`：

- 列 file = `a`–`i` ↔ 列 0–8（从左到右，与 board 的 c 一致）
- 行 rank = `0`–`9` ↔ 行 0–9（**0 = 黑方底线**，与 board 的 r 一致）

示例：红炮 (7,7)→(7,4) 记作 `h7e7`；黑炮 (2,1)→(2,4) 记作 `b2e2`。

- 与 UCI-象棋实现（Pikafish 等）的坐标风格一致；rank 基准以本文档为准，
  将来对接引擎若行序不同，仅需一处偏移映射。
- 新增：`moveToStr(from,to)` / `moveFromStr(str)`（越界、格式错返回 null）。
- `moves[]` 条目升级：

```js
{ mv: 'h7e7', side: 'r', from: [r,c], to: [r,c], key: fenKey, text: '炮二平五（将军）' }
```

`mv` 为权威；`text`（中文记谱 + 将军/绝杀后缀）渲染时由重放派生，不再持久化依赖。

**重复局面判和**：`posKey`（自定义 91 字符）替换为 `fenKey`（FEN 局面字段 + 走子方）。
信息等价、格式标准，判和逻辑不变（三次重复）。

## 3. 对局记录（Game Record）：v2 结构

唯一权威的对局数据，存档、导出、导入、联机同步共用：

```json
{
  "format": "xiangqi-game-v2",
  "startFen": "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
  "moves": ["h7e7", "b2e2", "h2e5", "..."],
  "result": "1-0",
  "meta": { "date": "2026-12-20", "red": "", "black": "" }
}
```

- `startFen`：起始局面（Phase 1 恒为初始局面；预留残局/让子扩展）。
- `moves`：规范坐标串数组，顺序即着法顺序，奇偶推走子方（红先）。
- `result`：PGN 惯例——`1-0` 红胜 / `0-1` 黑胜 / `1/2-1/2` 和 / `*` 未下完。
  现有中文结果文案（"绝杀！红方胜！"等）仅作 UI 显示，由 result + 终局类型派生。
- `meta`：可选元数据（日期、棋手名），联机版复用。

派生内容（全部由 `startFen + moves` 重放得到，不存储）：
棋盘、走子方、中文记谱文本、重复计数、`gameOver`、`matedKing`、胜负原因。

## 4. 存储：v2 存档

- 新键 `xiangqi_save_v2`，内容**就是** §3 的 record（外加可选 `meta`）。
  不再存整盘快照、不再存 `lastMove`/`gameOver` 等派生字段——存档更小、永不与着法表失同步。
- 写入时机不变（每步）。
- **旧档处理**：启动时若存在 `xiangqi_save_v1`，直接删除并开新局，不迁移、不解析。
- 校验 `validRecord()`：`format` 匹配、`startFen` 可解析且合法、`moves` 为坐标串数组，
  并**逐步重放校验合法性**（与棋谱导入校验同策略，天然防篡改）。

## 5. 棋谱导出 / 导入（仅新格式）

TXT 导出：人类可读记谱 + 机器可读数据块：

```
中国象棋对局棋谱
日期：…
结果：绝杀！红方胜！

1. 炮二平五　炮8平5
2. …

--- 以下为回放数据，供程序加载使用，请勿修改或删除 ---
FEN rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1
MOVES h7e7 b2e2 h2e5 …
RESULT 1-0
ENDEDBY resign
```

- 导入只识别上述数据块（`FEN` / `MOVES` / `RESULT`，以及可选的 `ENDEDBY`；`MOVES` 亦可用多行续写）；
  旧版 `坐标 红 7,7 7,4` 行**不再支持**，检测到即拒绝并提示。
- 导入流程不变：解析 → 逐步重放校验 → 进入回放模式。
- 可选：导出/导入 `.json`（即 §3 record 本体），零解析成本，留作后续。

## 6. 交互层：引擎 ↔ UI 解耦

现状 `doMove()` 混合了规则、状态、渲染、音效。重构为引擎类（纯逻辑、无 DOM）：

```js
class Engine {
  // 状态
  fen(); turn(); moves(); result(); isOver();
  legalTargets(from);            // 选中子 → 可走点（UI 蓝点/红圈数据源）
  // 命令
  applyMove(mvStr);              // 校验 + 走子，返回 { ok, reason }
  undo();                        // 仅本地模式（联机禁用，见 §7）
  reset(startFen?);
  loadRecord(record);            // 导入/读档/联机同步共用入口
  applyRemoteMoves(mvList);      // 对端来着批量应用（按序校验，P2P 用）
  // 事件（对齐 C++ core::Game 的 addListener/Listener）
  addListener(fn);               // 任何状态变化后回调
}
```

- UI 订阅引擎事件渲染；存档 = `engine.toRecord()` 序列化。
- API 命名与 C++ 版对齐（`tryMove`/`undo`/`reset`/`loadFen`/`addListener`），
  两版行为可用同一组用例交叉验证（初始局面 44 合法着法等回归基准共用）。
- 音效、动画仍留在 UI 层，由事件驱动。

## 7. 联机协议（Phase 2，已实现：P2P 结构 + 可选服务器中转）

> 实现落点：协议状态机 `net.js`（`NetGame`，Node 可测）；传输与 UI 接线在
> `xiangqi.html`"联机"段；信令中转器 `tools/relay.js`；数据中继 `tools/serve.js` 的
> `/ws` 端点（WebSocket 服务端共用库 `tools/wslib.js`）；测试 `tests/net.test.js`、
> `tests/ws-relay.test.js`。与本文的差异见各节"实现注"。

**默认无游戏服务器**。两个浏览器经 WebRTC DataChannel（DTLS 加密、有序可靠可选）直连，
对局数据完全 P2P；不存在裁判方，完整性靠**确定性重放 + 哈希核对**保证。
另提供可选的**服务器中转模式**（§7.2 方案 C）：对局数据经 `tools/serve.js` 的
WebSocket 中继转发，不走 WebRTC——协议状态机（§7.3）在两种模式下完全相同。

### 7.1 信任模型（诚实声明）

- **能保证**：双方从同一 `startFen` 出发、按 `seq` 顺序应用着法、每步经同一引擎做
  合法性校验，并对 `fenKey` 定期/终局核对 → 局面不可能分叉，非法着法无法进入对局。
- **不能保证（P2P 固有）**：无权威裁决（断线先后、争议判罚）；无法防外挂引擎辅助
  （离线软件分析）；无可信时间源，计时只能各端本地执行。
  若将来需要这些能力，可平滑演进为服务器权威模式（§7 消息格式不变，仅把校验点上移）。
- **服务器中转模式（方案 C）的差异**：中继进程可见**全部着法**（方案 B 的信令中转
  看不到），因此该模式只有传输中继、没有保密性；完整性不受影响——双方仍各自校验
  每条着法并核对 `fenKey`，被篡改/注入的消息会触发 desync 断开。对保密性有要求时
  用方案 A/B（对局数据走 WebRTC 加密直连）。

### 7.2 连接建立（信令）

WebRTC 建连需要交换 SDP/ICE，两种方案，由配置 `net.mode` 选择（§7.5）。

**方案 A · 手动信令（mode=manual，零依赖默认）**

双方手工传递"连接码"，全程无任何基础设施。连接码格式：

```
XQ1:<base64url(JSON{v:1, t:"offer"|"answer", sdp:"…"})>
```

`XQ1` 为格式魔数（版本号）；同时宽容接受粘贴原始 SDP（以 `v=0` 开头自动识别）。

房主（创建对局）：

1. 点"创建对局"→ 建立 `RTCPeerConnection` + DataChannel（label `game`，有序可靠）；
2. `createOffer` → `setLocalDescription` → 等待 `icegatheringstate === "complete"`
   （无 STUN 时局域网通常秒级完成；UI 显示"正在收集网络信息…"）；
3. 生成连接码填入文本框，一键"复制"（可选下载为 .txt）。

客方（加入对局）：

4. 粘贴房主连接码 →"解析"→ `setRemoteDescription` → `createAnswer` →
   等待收集完成 → 生成应答连接码回传房主。

房主：

5. 粘贴应答连接码 → `setRemoteDescription` → `ondatachannel` / `onopen` → 进入 §7.3 协商。

错误处理：解析失败提示"连接码无效"；ICE failed 或 60s 超时 → 提示重试或改用中转模式。
ICE failed 文案区分场景（`iceFailMsg()`）：`file://` 打开时提示改用 `tools/serve.js`
http 访问（实测真实浏览器环境 file:// 同机双开可能 ICE 失败，headless 下则正常）；
跨 NAT 场景提示配置 STUN/TURN。
Phase 2 统一**不做 trickle**（收集完 ICE 才生成连接码），省去附加的候选转发通道；
trickle 留作后续优化。

**方案 B · 中转信令（mode=relay，可选）**

在设置面板配置远端地址（§7.5）：`relayHost`（ip 或域名）+ `relayPort` + 可选
`relayPath` / `relayTLS` 开关，拼成 `ws(s)://host:port/path`。

中转进程是**哑转发器**（几十行即可实现）：

- 客户端连入后发 `{t:"join", room:"ABC123", name}`；按房间号配对（一房两人，先到的等待）；
- 之后把双方的 `{t:"sig", payload}` 原样互转，payload 即方案 A 的同款连接码；
- 任一方断开即拆房间；中转只留内存房间表，不落盘、不记录。

实现注（时序与容错）：
- **房主延迟发 offer**：relay 在房内无 peer 时丢弃消息，而真实流程房主总是先建房、
  对方后加入——房主生成连接码后须等收到 `peer-joined`（配对完成）再发送，
  否则客方永远收不到 offer（页面侧 `relayWaitPeer()` 等待队列实现）。
- **直连建立后中转断开不算错误**：信令完成、DataChannel 打开后中转即完成使命，
  此后再断开不终止对局（游戏数据走 WebRTC 直连，不依赖中转存活）。
- **中转连接 10 秒超时**：`wsConnect` 带 10s 连接超时，地址不通不再无限卡住，
  失败弹排错指引（确认中继进程在跑、设置中地址/端口正确、代理扩展对本地地址放行直连）。
  "正在收集网络信息…"提示只在 ICE 收集阶段显示，连接/等待配对阶段不出现，避免误导。

安全边界：浏览器**不能被动监听端口**，`ip:port` 只能指向"客户端 → 中转"的主动连接；
对局数据仍走 WebRTC 加密直通道，中转只看得到 SDP 元数据，**看不到着法**。
它不是游戏 C/S——无对局状态、无裁决、无存储。

**方案 C · 服务器中转（mode=server，非 P2P，可选）**

对局数据整条经服务器 WebSocket 转发，不建 WebRTC 连接——绕开 ICE/STUN/TURN，
跨 NAT 也能连通；适合"从同一台 server 上开两个 tab/设备访问"或 P2P 恒失败的
网络环境。中继端点内置在静态服务器 `tools/serve.js` 的 **`/ws`**（与页面同端口，
`node tools/serve.js` 一并拉起），实现为按房间配对的哑转发：

- 客户端连入后发 `{t:"join", room:"ABC123", name}`（房间号 1–8 位大写字母数字）；
  一房两人，先到的等待，第三人进房 → `{t:"srv-error", reason:"room-full"}`；
  非法房间号 → `srv-error {reason:"bad-room"}`；
- 首人加入回 `{t:"joined", room}`；第二人加入时**双方**都收到 `{t:"peer-joined"}`
  （各自随后经 `NetGame.opened()` 发起 §7.3 握手）；
- 之后除 `join` 外的消息**原样转发**给对端（不解析、不改写；含协议自身的
  `{t:"error"}`——故 hub 自发错误用 `srv-error` 类型避免混淆）；房内无对端时丢弃；
- 任一方断开 → 对端收 `{t:"peer-left"}` 并拆房间；房间表只在内存。

页面经 http/https 访问时缺省连**同源** `ws(s)://<页面源>/ws`（`relayHost` 留空即可，
零配置）；`relayHost` 填写时指向自定义中继（`relayPath` 缺省 `/ws`）。
`file://` 打开且未填 `relayHost` 时无处可连，UI 提示先运行 `tools/serve.js`。
信任模型差异见 §7.1（服务器可见着法，无保密性；完整性仍由协议兜底）。

**NAT 穿透**：局域网/同 NAT 一般可直连；跨 NAT 需 STUN（`net.stunUrls`，每行一条
`stun:host:port`）或自托管 TURN（`net.turnUrl` / `turnUser` / `turnPass`）兜底；
仍失败可改用方案 C（服务器中转，不依赖 P2P）。

### 7.3 对局协商与消息

DataChannel 上传 JSON，信封 `{ "t": "<类型>", … }`，双方各跑一份同一引擎：

| 消息 | 说明 |
|---|---|
| `hello {v, name, wantSide?, nonce}` | 握手：协议版本、昵称、阵营意愿；先握手者执红（或按 nonce 随机/指定） |
| `ready` | 双方就绪，开始 |
| `move {mv, seq}` | 仅轮到己方时发送；接收方经引擎校验，非法 → `error {reason}` 并断开 |
| `sync {moves[], seq}` / `resync {untilSeq}` | 断线重连/缺口时交换全量着法表，重放重建（P2P 版"快照同步"） |
| `fen-check {key, seq}` | 定期或终局核对局面指纹，不一致 → desync 告警/断开 |
| `resign` / `draw-offer` / `draw-accept` / `draw-decline` | 认输、提和及应答 |
| `end {result}` | 终局广播；result 由各自引擎独立判定（绝杀/困毙/重复/认输/协议和），两端结论应一致，可交叉核对 |
| `chat {text}` | 可选聊天 |
| `ping` / `pong` | 心跳与 RTT |

**实现注（Phase 2）**：
- `chat` 未实现（表格保留为扩展位）；`hello.wantSide` 支持 `r`/`b`/缺省，
  双方意愿互补按意愿、相同或均缺省按 nonce 小者执红（双方独立计算、结论互补）。
  UI 接线已固定阵营规则：**创建对局/房间一方 wantSide='r'（执红先行），
  加入方 wantSide='b'（执黑）**——意愿互补 → 阵营确定，不再依赖 nonce 随机
  （三种模式一致；nonce 裁决仅作 wantSide 缺省时的兜底）。
- `move.seq` = 该步在着法表中的下标（0 起）；收到 `seq` 大于期望 → 回 `resync`，
  对端以 `sync {startFen, moves, count}` 应答，接收方 `replayFrom` 全量重建。
- `fen-check` 在开局、每 5 步与终局发送；不一致 → `desync` 告警并断开。
- 阵营与视角（纯 UI，不涉协议）：创建对局/房间方 `wantSide='r'`、加入方 `'b'`；
  执黑一方**棋盘旋转 180° 显示**（`px()` 单点映射翻转，SVG 盘面 180° 对称无需重绘），
  坐标串/记谱/FEN/标记数据不变。
- 对手昵称展示（纯 UI）：`hello.name` 存为 `peerName`，状态栏与对局面板显示
  "我执X vs 昵称"（昵称为空则省略）；❓ 帮助面板内置三种联网方式教程与排查指引。
- 认输/协议和的终局不经过 `move`：`resign`/`draw-accept` 各自落地为引擎终态
  （`endKind` = `resign` / `agreement`），`end` 消息仅作交叉核对，两端结论不一致即 desync。
- 对局记录扩展：认输/协议和的结果码推演不到终局，记录 `meta.endedBy`
  取值 `resign`/`agreement`，`validRecord` 依据它放行（棋谱导出/导入已兼容）。

### 7.4 流程要点

- **悔棋**：联机禁用（`undo` 是本地功能）；争议局面按 §7.1 无裁决，只能协商重开。
- **断线**：ICE restart 后由任一方发起 `resync`，全量着法表重放即恢复，无需服务器存档。
- **异步对弈**：不需要 P2P 的"你一步我一步"场景，用 §5 棋谱导出/导入即可（零基础设施），
  与实时 P2P 互补。
- **共享引擎**：Phase 2 把规则引擎从 HTML 抽为 `engine.js`（浏览器全局 + CommonJS 双导出），
  页面可内联或 `<script src>` 引用，Node 测试/工具加载同一文件——规则零分叉。

### 7.5 配置项与设置面板

统一配置存储，键 `xiangqi_config_v1`：

```json
{
  "format": "xiangqi-config-v1",
  "player": { "name": "" },
  "net": {
    "mode": "manual",
    "relayHost": "",
    "relayPort": 9001,
    "relayPath": "/",
    "relayTLS": false,
    "stunUrls": [],
    "turnUrl": "",
    "turnUser": "",
    "turnPass": ""
  },
  "sound": true
}
```

- `validConfig()` 校验：`format` 匹配、`mode` 枚举、端口为 1–65535 整数、ws 地址可拼装；
  任一不过整体回落默认值（与存档同策略，配置损坏不阻塞游戏）。
- `mode` 枚举 `manual | relay | server`。`server`（服务器中转，§7.2 方案 C）复用同一
  地址配置槽：`relayHost` 留空 = 当前页面同源 `/ws`（serve.js 零配置，此时
  `relayPath` 缺省 `/` 解释为 `/ws`）；填写则拼 `ws(s)://host:port/path` 指向自定义中继。
- 配置在"创建/加入对局"时读取一次，对局中不热加载。

设置面板（工具条新增"⚙ 设置"入口，弹窗）：

| 分组 | 字段 | 说明 |
|---|---|---|
| 棋手 | 昵称 `player.name` | 显示于握手 `hello` 与记谱 |
| 连接 | 模式单选：手动信令 / 中转信令 / 服务器中转（非 P2P） | 均已实现（§7.2） |
| 连接 | 远端地址：host 输入框 + 端口数字框 + 路径 + wss 开关 | `mode=relay/server` 可编辑；relay 拼 `ws(s)://host:port/path`；server 留空 = 同源 `/ws` |
| 连接 | 房间号输入（中转模式加入用） | 实现注：房间号输入在 🌐 联机面板内（会话态，不入配置存储）；房主创建时随机生成 6 位码展示 |
| 高级（折叠） | STUN 列表（每行一条）、TURN url/user/pass | 跨 NAT 时填写 |
| 声音 | 音效开关 `sound` | 与现有工具条 🔊 按钮同步 |

点"保存"即校验、持久化到 localStorage 并关闭；"恢复默认"一键重置。

## 8. 测试计划（随 Phase 1 落地）

新增/改造测试组（`tests/cases.js`，沿用 vm 沙箱方案）：

1. FEN 编解码往返：初始局面、中局、空盘；非法 FEN 拒绝（行列数、字符、双将）。
2. 坐标串：编解码往返、越界/畸形拒绝、与 `[r,c]` 互转一致。
3. 存档：v2 正常恢复、篡改着法（非法着法）拒绝、`format` 不符拒绝、v1 旧键被忽略清除。
4. 棋谱导入导出：新格式往返、缺 `FEN`/`MOVES` 行拒绝、旧版 `坐标 …` 文件被拒绝。
5. 判和回归：`fenKey` 替换 `posKey` 后，8 步三次重复判和、悔棋计数回退行为不变。
6. 引擎接口：`Engine` 与现有全局逻辑结果一致（44 合法着法基准、绝杀/困毙判定）。
7. 配置：默认值、非法 JSON / 端口越界 / mode 非法 → 回落默认、合法配置往返、音效开关持久化。
8. 连接码：`XQ1` base64url 编解码往返、非法魔数/非法 JSON 拒绝、原始 SDP（`v=0`）识别。

Phase 2 再补：P2P 消息编解码、乱序/非法着法拒绝、resync 重建一致性、fen-check desync 检测、
中转房间配对逻辑（Node 单测）。

## 9. 分阶段

| 阶段 | 内容 | 交付 |
|---|---|---|
| Phase 1（本次升级） | FEN/坐标串引擎、v2 存档（弃 v1）、棋谱仅新格式、Engine 事件接口、配置系统（存储 + 面板骨架：昵称/音效；net 区隐藏）、测试 | 单文件 `xiangqi.html`，玩法不变 |
| Phase 2（联机）✅ 已完成 | 抽 `engine.js`（HTML 去重副本，`<script src>` 引用）、WebRTC DataChannel、手动信令 UI（§7.2 A）、中转信令 `tools/relay.js` + 远端地址配置（§7.2 B / §7.5）、§7.3 协议实现（`net.js`）、联机 UI、`tests/engine.test.js` / `tests/net.test.js` | P2P 对弈 |
| Phase 2.5（服务器中转）✅ 已完成 | `tools/serve.js` 内置 `/ws` 数据中继（`tools/wslib.js` 共用 RFC6455 库）、服务器中转模式 UI 与 `srvWsUrl` 地址推导（§7.2 C）、`tests/ws-relay.test.js` 集成测试 | 非 P2P 兜底通道 |
| Phase 3（可选） | TURN 接入、trickle 优化、接入引擎对弈（UCI/XQF 适配层）、计时、亚洲规则（长将/长捉判负）、演进服务器权威模式 | 增强 |

## 10. 待确认决策

1. 走子方字段输出 `w`/`b`（解析兼容 `r`）——是否认可？
2. rank 基准 `0 = 黑方底线`（与内部 board、C++ 版一致）——是否认可？
3. `result` 采用 PGN 惯例 `1-0 / 0-1 / 1/2-1/2 / *`——是否认可？
4. `posKey` 替换为 `fenKey`（判和逻辑不变）——是否认可？
5. 中转默认端口暂取 `9001`、STUN 默认列表暂为空（不依赖外部服务，用户自行填写）——是否认可？
6. 棋谱除 TXT 外是否同步提供 `.json` 导出/导入？
7. 设置面板是否把现有工具条"🔊 音效"按钮收编为面板内开关（工具条保留快捷入口）？
