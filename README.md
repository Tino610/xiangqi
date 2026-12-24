# 中国象棋 · 人人对战 / 联网对战

![中国象棋游戏界面](res/xiangqi.png)

零运行时 npm 依赖的中国象棋网页游戏：`xiangqi.html`（UI）+ `engine.js`（规则引擎）+ `net.js`（联机协议）。
同设备双人对战开箱即玩，也可通过 WebRTC DataChannel 点对点联机对弈（无游戏服务器）。Zig/WASM 电脑增强版是可选构建产物，构建工具要求见下文。

## 功能

- **完整规则引擎**：马腿、象眼、塞炮口、过河兵、白脸将（将帅不可照面）、被将军必须应将，自动判定绝杀 / 困毙 / 重复局面判和。
- **同设备双人对战**，红先黑后，标准中文记谱面板（前/中/后同列区分）。
- **人机对战**：点击“🤖 电脑”可选择电脑执红、执黑或双方自动对弈；算法提供 ElephantEye 和随机着法，强度可选 1–4 层。支持整回合悔棋、拟人思考记录、红黑估算胜率及累计曲线、电脑常驻提示、默认关闭的人类提示（ElephantEye最高配置搜索排序）及棋盘起点/落点配对标记；联机或回放时自动暂停，增强版请使用 `dist/xiangqi.html`。
- **悔棋无步数上限**：从着法表重放重建棋盘，不存快照栈。
- **自动存档**：每步写入 localStorage，刷新/关闭不丢；对局中离开页面会弹确认提示。
- **合成音效**：Web Audio 实时合成（含物理建模的铜锣声），不加载任何音频文件。
- **标准协议数据**：局面用 FEN 编码，着法用规范坐标串（`h7e7` 式），结果为 PGN 惯例码；存档即标准对局记录，为联机（P2P）打底。旧版存档与旧格式棋谱不再支持。
- **棋谱导出 / 导入回放**：导出 TXT（记谱 + `FEN/MOVES/RESULT/ENDEDBY（可选）` 数据块）；导入时逐步校验合法性，支持单步 / 自动播放 / 调速 / 首尾跳转回放。
- **P2P 联机对战**：WebRTC DataChannel 直连，双方各跑同一引擎、着法逐步校验、fenKey 定期核对，局面不会分叉。手动信令（互传连接码，零基础设施）或中转信令（`tools/relay.js` 哑转发器，只看得到 SDP 看不到着法）；支持认输、求和、断线提示。无权威裁决/防外挂/可信计时（详见 PROTOCOL.md §7.1）。
- **阵营固定**：联机（三种模式一致）**创建对局/房间一方执红先行，加入方执黑**，不靠随机。
- **执黑视角**：联机执黑时棋盘旋转 180°显示（黑方在下、红方在上），纯视觉——
  坐标串、记谱、FEN、走子标记均不变，点击照常映射到真实格子。
- **服务器中转对战（非 P2P，可选）**：对局数据整条经 `tools/serve.js` 内置的 `/ws`
  WebSocket 中继转发，不建 WebRTC——跨 NAT / P2P 恒失败时的兜底通道，页面经 http
  访问时零配置。代价：服务器可见全部着法（无保密性，完整性仍由协议校验兜底）。
- **设置面板**：昵称、音效开关、联机参数（手动/中转/服务器模式、远端地址、STUN/TURN）持久化。
- **帮助面板**：❓ 帮助——三种联网方式的详细教程与常见连接问题排查；联机中状态栏与
  对局面板显示"我执X vs 对方昵称"（昵称取自设置）。
- **响应式**：视口窄于棋盘时整体等比缩放，移动端可玩。

## 快速开始

**本地对战**：用现代浏览器（Chrome / Firefox / Edge / Safari）直接打开 `xiangqi.html` 即可（需与 `engine.js`、`net.js` 同目录）。

**电脑对弈 / ElephantEye 增强版**：先执行 `node tools/build_html.mjs`，再用浏览器打开 `dist/xiangqi.html`。点击“🤖 电脑”可设置电脑阵营、算法和强度；默认使用 ElephantEye、深度 4。源页 `xiangqi.html` 不内嵌 WASM，选择 ElephantEye 时可能回退到随机着法，因此电脑对弈请使用生成后的 `dist/xiangqi.html`。

**联机对战**（推荐起本地服务，便于两机互访）：

```bash
node tools/serve.js          # 静态服务，默认 http://127.0.0.1:8000/xiangqi.html
                            # 局域网开放：HOST=0.0.0.0 node tools/serve.js
```

> 注意：直接用 `file://` 打开 `xiangqi.html` 时，浏览器可能限制 WebRTC 点对点连接
> （已有同机双 tab ICE 失败的实例）。联机对战请通过上面的 http 地址访问；
> 联机面板检测到 file:// 打开方式时也会给出提示。

点工具条"🌐 联机"：

- **手动信令**（默认，零依赖）：房主"创建对局"→ 把连接码发给对方 → 对方"加入对局"
  粘贴后生成应答连接码发回 → 房主粘贴应答 → 自动握手开局。跨 NAT 失败时在
  ⚙ 设置 → 高级 配置 STUN/TURN。
- **中转信令**：先运行 `node tools/relay.js`（默认端口 9001），在 ⚙ 设置填写中转
  地址；双方"中转：创建/加入房间"（同一房间号），信令自动完成。
- **服务器中转（非 P2P）**：⚙ 设置 → 连接模式选"服务器中转"，双方在同一 `serve.js`
  提供的页面里点"服务器中转：创建/加入房间"（同一房间号）。对局数据经服务器的
  `/ws` 转发，完全不依赖 WebRTC/STUN/TURN；同机双 tab 或跨 NAT 连不上 P2P 时用这个。
  注意此模式服务器可见着法（见 PROTOCOL.md §7.1/§7.2 方案 C）。

## Zig / WASM 构建说明

增强版核心位于 `zig/`：`evaluate.zig` 使用原引擎的位置价值表、中局/残局插值、攻击压力、车机动性和马被困评估；`search_enhanced.zig` 提供转位置表、将军扩展、杀着/历史启发和持续将军重复局面判断。`wasm_api.zig` 同时支持仅 FEN 和“起始 FEN + 完整着法序列”两种搜索输入，并提供兼容的详细 trace 接口与轻量静态评估接口；`ai_worker.js` 在 Web Worker 中执行搜索并实时回传每层进度。

### 构建依赖

- 已验证 **Zig 0.17.1**，使用 `wasm32-freestanding` 目标，不依赖 WASI。
- **Node.js**：HTML 构建脚本只使用内置模块；页面运行时仍无 npm 依赖。
- **Terser**：确保 `terser` 命令在 `PATH` 中，用于 JS 压缩和变量混淆。

### 构建增强版 HTML

```bash
zig version
node tools/build_html.mjs
```

构建会生成 `build/eleeye.wasm` 和 `dist/xiangqi.html`。脚本会内嵌 WASM、Worker、`engine.js`、`net.js` 和页面脚本，再进行压缩/混淆；不会覆盖开发版 `xiangqi.html`。电脑对弈请打开 `dist/xiangqi.html`，并可点“📖 学习”打开思考面板。

## 联机规则说明

- 联机对局禁用悔棋（无权威裁决，争议只能协商）；认输/求和即时生效或需对方同意。
- 双方引擎独立校验每一步并定期核对局面指纹（fenKey），不一致即终止对局。
- 联机遇局不写本地存档；结束后"再来一局"即回到本地模式。棋谱可正常导出（含认输/协议和结果）。

## 使用说明

| 操作 | 说明 |
|---|---|
| 点击棋子 | 选中；蓝点 = 可走位置，红圈 = 可吃子 |
| 再点已选棋子 | 取消选择 |
| 悔棋 | 回退一步（回放模式中 = 后退一步） |
| 重新开始 | 清档开新局 |
| 音效 | 合成音效开关 |
| 🌐 联机 | 创建/加入 P2P 对局、认输、求和、离开对局 |
| 导出棋谱 | 生成 TXT；回放模式中导出的是当前加载的棋谱 |
| 加载棋谱 | 校验通过后进入回放模式 |

## 测试

前置要求：Node.js ≥ 14（仅用内置 `vm` 模块，**无任何 npm 依赖**）。

```bash
node tests/run.js
```

- 运行器把 `engine.js` + `net.js` + `xiangqi.html` 内嵌 `<script>` 依次放入 vm 沙箱，配合最小 DOM 桩执行，**无需浏览器**；随后以子进程运行 `tests/engine.test.js`（引擎/记录校验）、`tests/net.test.js`（联机协议，双工传输桩模拟两端）、`tests/ws-relay.test.js`（真起 `tools/serve.js`，原生 WebSocket 客户端测 `/ws` 数据中继）与 `tests/relay.test.js`（真起 `tools/relay.js`，测信令通道语义）。
- 页面用例 **201 条断言，24 个分组**，覆盖 FEN/坐标串编解码、规则引擎、记谱、悔棋、判和、v2 存档、棋谱导出/导入/回放、配置、电脑对弈、连接码、响应式与动画接线、联机 UI 守卫、服务器中转、执黑翻转、中转信令时序、帮助与昵称（分组明细见 [DESIGN.md](DESIGN.md) 第 15 节）；另有单元测试 39 + 39 条与集成测试 14 + 10 条。
- 退出码：全部通过为 0，任一失败为 1，可直接接入 CI。
- 预期输出结尾五行：`结果: 201 通过, 0 失败`、`结果: 39 通过, 0 失败`、`结果: 39 通过, 0 失败`、`结果: 14 通过, 0 失败`、`结果: 10 通过, 0 失败`。

可选的真实浏览器验证：用 geckodriver 驱动 headless Firefox 加载页面，断言棋子数、记谱文本、缩放状态（需 Firefox 与 geckodriver）。

## 项目结构

```
xiangqi/
├── xiangqi.html      # UI 层（HTML + CSS + 联机接线，开发版）
├── ai_worker.js      # AI Web Worker：详细搜索与逐层进度
├── dist/             # 构建生成的单文件混淆版（含 WASM）
├── build/            # 构建生成的中间文件
├── zig/              # Zig 规则、评估、搜索与 WASM ABI
├── engine.js         # 规则引擎与标准协议（UMD：浏览器 XQ / Node require）
├── net.js            # 联机协议层 NetGame（UMD：浏览器 XQNet / Node require）
├── README.md         # 本文档
├── DESIGN.md         # 设计文档
├── PROTOCOL.md       # 标准协议与联机（P2P）设计
├── tools/
│   ├── serve.js      # 静态服务器 + /ws 数据中继（node tools/serve.js [端口]）
│   ├── relay.js      # 信令中转器（node tools/relay.js [端口]，默认 9001）
│   ├── wslib.js      # 手写 RFC6455 服务端共用库（relay.js / serve.js 共享）
│   └── build_html.mjs # Zig/WASM、内嵌资源与 HTML 混淆构建
└── tests/
    ├── run.js        # 测试运行器：DOM 桩 + vm 沙箱 + 子单元测试驱动
    ├── cases.js      # 页面用例（与游戏脚本共享词法作用域）
    ├── engine.test.js# 引擎/记录校验单元测试
    ├── net.test.js   # 联机协议单元测试
    └── ws-relay.test.js # serve.js /ws 数据中继集成测试（真 WebSocket）
```

## 文档

- [DESIGN.md](DESIGN.md)：架构、数据模型、规则引擎、对局引擎（Engine）、记谱、渲染与动画、持久化与悔棋、配置、回放、测试设计与取舍。
- [PROTOCOL.md](PROTOCOL.md)：标准协议（FEN / 坐标串 / 对局记录 / 配置）与联机 P2P 设计（已实现）。
- [ML_RESEARCH.md](ML_RESEARCH.md)：机器学习、无监督/自监督/强化学习调研、论文列表及 Zig/WASM 分阶段接入方案（调研文档，未实现）。

## ElephantEye 引用说明

本项目的 Zig 位置价值表及部分评估、搜索设计参考了原始 **ElephantEye - a Chinese Chess Program (UCCI Engine)**：

- 原始项目版本：3.31；作者/团队：Morning Yellow、ElephantEye Development Team。
- 原始项目网站：`www.xqbase.com`；原源码文件标注 copyright 2004–2016 www.xqbase.com。
- 原始许可声明：GNU Lesser General Public License **version 2 or (at your option) any later version**。参考和再分发相关代码/数据时，应保留原始版权与许可声明，并提供相应的 LGPL 许可文本；本 README 不替代原始许可证。
