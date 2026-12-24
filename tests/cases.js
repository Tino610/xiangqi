/* ===== 象棋游戏测试用例（标准协议版，设计见 PROTOCOL.md §8） =====
 * 本文件由 tests/run.js 拼接到 xiangqi.html 内嵌脚本之后、
 * 在同一 vm 词法作用域内执行，因此可直接访问游戏的全部顶层绑定
 * （engine / doMove / boardToFen / parseFen / validRecord / config 等）。
 *
 * 约定：
 *   ok(条件, 描述)  断言一条；失败计数并打印
 *   文件末尾若存在失败用例则 throw，run.js 据此返回退出码 1
 *   __store / __alerts / __blobs 为 run.js 注入的桩数据通道
 */
let fails = 0, passes = 0;
function ok(cond, msg) { if (cond) { passes++; console.log('  ok  -', msg); } else { fails++; console.log('  FAIL -', msg); } }
function emptyBoard(){ return Array.from({ length: ROWS }, () => Array(COLS).fill(null)); }

console.log('== 1. 启动 ==');
restart();
ok(engine.board && engine.board.length === 10, '棋盘生成');
ok(engine.moves.length === 0 && engine.turn === RED && !engine.gameOver, '新局状态');
ok(engine.fen() === INIT_FEN, '初始 FEN 正确');
ok(pieceEls.flat().filter(Boolean).length === 32, '32 枚棋子全部渲染');
ok(document.getElementById('status').innerHTML.includes('红方走棋'), '状态栏显示红方走棋');

console.log('== 2. FEN 编解码 ==');
ok(fenPosition(initBoard()) === INIT_FEN.split(' ')[0], '初始局面 FEN 字段与常量一致');
const pf0 = parseFen(INIT_FEN);
ok(pf0 && boardToFen(pf0.board, pf0.side) === INIT_FEN, 'FEN 编码往返: 初始局面');
ok(parseFen(INIT_FEN.replace(' w ', ' b ')).side === BLACK, '走子方 b=黑');
ok(parseFen(INIT_FEN.replace(' w ', ' r ')).side === RED, '走子方 r 宽容兼容为红');
ok(parseFen(INIT_FEN.split(' ')[0]) === null, '拒绝: 缺走子方字段');
ok(parseFen(INIT_FEN.replace('k', 'x')) === null, '拒绝: 非法棋子字符');
ok(parseFen(INIT_FEN.replace(/^rnbakabnr/, 'rnbakabnkr')) === null, '拒绝: 黑方双将');
ok(parseFen(INIT_FEN.split(' ')[0].split('/').slice(0, 9).join('/') + ' w - - 0 1') === null, '拒绝: 行数错误');
ok(parseFen(null) === null && parseFen(123) === null, '拒绝: 非字符串输入');
const eMid = new Engine();
eMid.applyMove('h7e7'); eMid.applyMove('b2e2');
const midFen = eMid.fen();
const pm = parseFen(midFen);
ok(pm && boardToFen(pm.board, pm.side) === midFen, 'FEN 编解码往返: 中局');

console.log('== 3. 规范坐标串 ==');
ok(moveToStr([7, 7], [7, 4]) === 'h7e7', '坐标串编码: h7e7');
ok(moveToStr([0, 0], [9, 8]) === 'a0i9', '坐标串编码: a0i9');
const mp = moveFromStr('h7e7');
ok(mp && mp.from[0] === 7 && mp.from[1] === 7 && mp.to[0] === 7 && mp.to[1] === 4, '坐标串解码');
ok(moveFromStr('j7e7') === null, '拒绝: 列越界(j)');
ok(moveFromStr('h10e7') === null, '拒绝: 两位行号');
ok(moveFromStr('h7e') === null, '拒绝: 长度不足');
ok(moveFromStr('') === null && moveFromStr(null) === null && moveFromStr(123) === null, '拒绝: 空/非字符串');
let rtOk = true;
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const s = moveToStr([r, c], [(r + 1) % ROWS, (c + 1) % COLS]);
  const b = moveFromStr(s);
  if (!b || b.from[0] !== r || b.from[1] !== c || moveToStr(b.from, b.to) !== s) rtOk = false;
}
ok(rtOk, '坐标串 90 格全范围往返一致');

console.log('== 4. 走子、记谱与局面指纹 ==');
restart();
doMove(7, 7, 7, 4);
ok(engine.moves.length === 1, '记谱已追加');
ok(engine.moves[0].text === '炮二平五', '记谱文本正确: ' + engine.moves[0].text);
ok(engine.moves[0].mv === 'h7e7', '着法携带规范坐标串');
ok(engine.board[7][4] === 'C' && engine.board[7][7] === null, '棋盘已更新');
ok(engine.turn === BLACK, '轮到黑方');
ok(engine.moves[0].key === fenKey(engine.board, engine.turn), '着法携带 fenKey 指纹');
ok(engine.repCount[engine.moves[0].key] === 1, '新局面计数一次');
ok(pieceEls[7][4] && !pieceEls[7][7], '棋子元素已移交目标格(滑动动画接线)');
ok(engine.applyMove('i9h7').reason === 'wrongturn', 'Engine: 非己方回合拒绝');
restart();
const eL = new Engine();
let notified = 0;
eL.addListener(() => notified++);
eL.reset(INIT_FEN); eL.applyMove('h7e7'); eL.undo();
ok(notified === 3, 'Engine: addListener 通知(reset/applyMove/undo)');
const eR = new Engine();
ok(eR.loadRecord({ format: RECORD_FORMAT, startFen: INIT_FEN, moves: ['h7e7', 'b2e2'], result: '*' }) === true, 'Engine: loadRecord 成功');
ok(eR.moves.length === 2 && eR.turn === RED, 'Engine: loadRecord 重建状态');
ok(eR.loadRecord({ format: RECORD_FORMAT, startFen: INIT_FEN, moves: ['h7e8'], result: '1-0' }) === false, 'Engine: loadRecord 拒绝结果不符');

console.log('== 5. 悔棋 ==');
restart();
doMove(7, 7, 7, 4);
const k1 = engine.moves[0].key;
document.getElementById('btnUndo').onclick();
ok(engine.moves.length === 0 && engine.turn === RED, '悔棋: 记谱与回合回退');
ok(engine.board[7][7] === 'C' && engine.board[7][4] === null, '悔棋: 棋盘还原');
ok(!(k1 in engine.repCount), '悔棋: 重复计数同步清除');
doMove(9, 1, 7, 2); doMove(0, 1, 2, 2); doMove(9, 7, 7, 6); doMove(0, 7, 2, 6);
ok(engine.moves.length === 4, '已走 4 步');
document.getElementById('btnUndo').onclick();
ok(engine.moves.length === 3, '悔一步');
for (let i = 0; i < 3; i++) document.getElementById('btnUndo').onclick();
ok(engine.moves.length === 0, '全部悔完(步数无上限)');
ok(JSON.stringify(engine.board) === JSON.stringify(initBoard()), '棋盘与初始局面完全一致');
ok(engine.turn === RED && engine.lastMove === null, '回合与上一步标记还原');

console.log('== 6. 重复局面判和 ==');
restart();
const bd6 = emptyBoard();
bd6[9][4] = 'K'; bd6[0][3] = 'k'; bd6[5][0] = 'R';
engine.setPosition(bd6, RED);
const cyc = [[5, 0, 6, 0], [0, 3, 1, 3], [6, 0, 5, 0], [1, 3, 0, 3]];
let ply = 0;
while (!engine.gameOver && ply < 20) { const mm = cyc[ply % 4]; doMove(mm[0], mm[1], mm[2], mm[3]); ply++; }
ok(ply === 8 && engine.gameOver, '第 8 步触发判和(同一局面第 3 次出现), 实际步数=' + ply);
ok(document.getElementById('ovTitle').textContent.includes('和棋'), '结算弹窗: ' + document.getElementById('ovTitle').textContent);
ok(engine.moves[7].text.includes('重复判和'), '记谱标注判和');
ok(engine.result === '1/2-1/2' && engine.endKind === 'repetition', '结果码与终局类型正确');
const kBefore = engine.moves[7].key;
document.getElementById('btnUndo').onclick();
ok(!engine.gameOver && engine.moves.length === 7, '判和后悔棋回到对局');
ok(engine.repCount[kBefore] === 2, '悔棋后重复计数减为 2, 实际=' + engine.repCount[kBefore]);

console.log('== 7. 存档与恢复(v2) ==');
restart();
doMove(7, 7, 7, 4); doMove(2, 1, 2, 4);
saveGame();
const goodSave = __store[SAVE_KEY];
const gs = JSON.parse(goodSave);
ok(gs.format === RECORD_FORMAT, '存档为标准对局记录格式');
ok(gs.startFen === INIT_FEN, '存档含起始 FEN');
ok(Array.isArray(gs.moves) && gs.moves.length === 2 && gs.moves[0] === 'h7e7', '存档着法为坐标串');
ok(gs.result === '*' && gs.meta && gs.meta.date, '存档含结果码与元数据');
ok(restoreGame() === true, '正常存档恢复成功');
ok(engine.moves.length === 2 && engine.turn === RED, '恢复后着法数与走子方正确');
ok(Object.keys(engine.repCount).length === 3, '恢复后重复计数重建(3 个局面), 实际=' + Object.keys(engine.repCount).length);
const bad1 = JSON.parse(goodSave); bad1.moves[0] = 'h9e7';
__store[SAVE_KEY] = JSON.stringify(bad1);
ok(restoreGame() === false, '拒绝: 非法着法(篡改)');
const bad2 = JSON.parse(goodSave); bad2.format = 'other';
__store[SAVE_KEY] = JSON.stringify(bad2);
ok(restoreGame() === false, '拒绝: format 不符');
const bad3 = JSON.parse(goodSave); bad3.startFen = INIT_FEN.replace(' w ', ' x ');
__store[SAVE_KEY] = JSON.stringify(bad3);
ok(restoreGame() === false, '拒绝: 起始 FEN 非法');
const bad4 = JSON.parse(goodSave); bad4.result = '9-9';
__store[SAVE_KEY] = JSON.stringify(bad4);
ok(restoreGame() === false, '拒绝: 非法结果码');
const bad5 = JSON.parse(goodSave); bad5.moves = bad5.moves.concat(['a0a1']);
__store[SAVE_KEY] = JSON.stringify(bad5);
ok(restoreGame() === false, '拒绝: 回合不符的多余着法');
const bad6 = JSON.parse(goodSave); bad6.result = '1-0';
__store[SAVE_KEY] = JSON.stringify(bad6);
ok(restoreGame() === false, '拒绝: 结果码与着法推演不符');
ok(validRecord(null) === false && validRecord({}) === false, 'validRecord: 空数据拒绝');
__store[SAVE_KEY_V1] = '{"board":[]}';
__store[SAVE_KEY] = goodSave;
ok(restoreGame() === true, '合法存档仍可恢复');
ok(__store[SAVE_KEY_V1] === undefined, 'v1 旧存档被清理(不迁移)');
__store[SAVE_KEY] = 'not json';
ok(restoreGame() === false, '拒绝: 损坏的存档');

console.log('== 8. 记谱: 同列多枚同类子 ==');
const bd8 = emptyBoard();
bd8[9][4] = 'K'; bd8[0][4] = 'k';
bd8[6][2] = 'P'; bd8[5][2] = 'P'; bd8[4][2] = 'P'; bd8[3][2] = 'P';
ok(moveToNotation(bd8, 3, 2, 2, 2) === '前兵进一', '红 4 兵同列: 最前=前兵进一');
ok(moveToNotation(bd8, 4, 2, 4, 1) === '中兵平八', '红 4 兵同列: 第 2 枚=中兵平八');
ok(moveToNotation(bd8, 5, 2, 5, 1) === '后兵平八', '红 4 兵同列: 第 3 枚=后兵');
ok(moveToNotation(bd8, 6, 2, 6, 1) === '后兵平八', '红 4 兵同列: 第 4 枚也记后(约定)');
bd8[3][6] = 'p'; bd8[4][6] = 'p';
ok(moveToNotation(bd8, 4, 6, 5, 6) === '前卒进1', '黑 2 卒同列: 行号大者为前(黑用阿拉伯数字)');
ok(moveToNotation(bd8, 3, 6, 3, 5) === '后卒平6', '黑 2 卒同列: 后卒平6');

console.log('== 9. 棋谱导出 ==');
restart();
__alerts.length = 0; __blobs.length = 0;
document.getElementById('btnExport').onclick();
ok(__alerts.length === 1 && __blobs.length === 0, '无子可导时给出提示');
doMove(7, 7, 7, 4); doMove(0, 7, 2, 6);
__blobs.length = 0;
document.getElementById('btnExport').onclick();
ok(__blobs.length === 1, '常规导出正常');
const content = String(__blobs[0]);
ok(content.includes('炮二平五'), '导出含中文记谱');
ok(content.includes('FEN ' + INIT_FEN), '导出含起始 FEN');
ok(content.includes('MOVES h7e7 h0g2'), '导出含坐标着法数据块');
ok(/RESULT \*/.test(content), '导出含结果码');
restart();
doMove(7, 7, 7, 4); doMove(0, 7, 2, 6);
replayActive = true;
replayRec = { startFen: INIT_FEN, moves: ['h7e7'], result: '*', endKind: null, winner: null };
replayList = [{ from: [7, 7], to: [7, 4], side: RED, text: '炮二平五', mv: 'h7e7', captured: null }];
__blobs.length = 0;
document.getElementById('btnExport').onclick();
ok(__blobs.length === 1, '回放模式可导出');
const rc = String(__blobs[0]);
ok(rc.includes('MOVES h7e7') && !rc.includes('h0g2'), '回放导出为所加载棋谱(不混入旧对局)');
ok(rc.includes('棋谱回放'), '回放导出结果行正确');
replayActive = false; replayRec = null; replayList = [];
restart();
doMove(7, 7, 7, 4);
engine.resign('b');
__blobs.length = 0;
document.getElementById('btnExport').onclick();
const resignedTxt = String(__blobs[0]);
ok(resignedTxt.includes('ENDEDBY resign'), '认输导出含 endedBy');

console.log('== 10. 棋谱解析(仅新格式) ==');
const txt10 = ['中国象棋对局棋谱', '1. 炮二平五　炮2平5', '',
  '--- 以下为回放数据，供程序加载使用，请勿修改或删除 ---',
  'FEN ' + INIT_FEN, 'MOVES h7e7 b2e2', 'h0g2', 'RESULT *'].join('\n');
const p10 = parseGameRecord('\ufeff' + txt10);
ok(p10.kind === 'record' && p10.moves.length === 3 && p10.moves[2] === 'h0g2', '新格式解析(含 MOVES 多行续写与 BOM)');
ok(parseGameRecord('坐标 红 7,7 7,4').kind === 'legacy', '旧版坐标行: 拒绝(legacy)');
ok(parseGameRecord('MOVES h7e7').kind === 'invalid', '拒绝: 缺 FEN 行');
ok(parseGameRecord('FEN ' + INIT_FEN).kind === 'invalid', '拒绝: 缺 MOVES 数据');
ok(parseGameRecord('FEN ' + INIT_FEN + '\nMOVES h7e7\nRESULT 9-9').kind === 'invalid', '拒绝: 非法 RESULT');
ok(parseGameRecord('FEN ' + INIT_FEN + '\nMOVES h7z9\nRESULT *').kind === 'invalid', '拒绝: MOVES 非法着法');
ok(parseGameRecord('标题行\n随便说说\n').kind === 'invalid', '拒绝: 无数据块');
ok(parseGameRecord('FEN ' + INIT_FEN + '\nMOVES h7e7\nRESULT 1-0\nENDEDBY bogus').kind === 'invalid', '拒绝: 非法 endedBy');

console.log('== 11. 棋谱导入(端到端) ==');
restart();
doMove(7, 7, 7, 4);
__alerts.length = 0;
const fl = document.getElementById('fileLoad');
fl.files = [{ _text: 'FEN ' + INIT_FEN + '\nMOVES h7e7 b2e2\nRESULT *' }];
fl.onchange();
ok(replayActive === true, '导入成功进入回放模式');
ok(replayList.length === 2 && replayList[0].text === '炮二平五', '回放着法重建(含记谱)');
ok(document.getElementById('replayBar').style.display === 'flex', '回放条显示');
__alerts.length = 0;
fl.files = [{ _text: 'FEN ' + INIT_FEN + '\nMOVES b0b0\nRESULT *' }];
fl.onchange();
ok(replayActive === true && __alerts.some(a => a.includes('校验未通过')), '拒绝: 非法着法棋谱');
__alerts.length = 0;
fl.files = [{ _text: 'FEN ' + INIT_FEN + '\nMOVES h7e7\nRESULT 1-0' }];
fl.onchange();
ok(__alerts.some(a => a.includes('不符')), '拒绝: RESULT 与推演不符');
document.getElementById('rbExit').onclick();
fl.files = [{ _text: resignedTxt }];
fl.onchange();
ok(replayActive === true && replayRec.endedBy === 'resign' &&
   replayRec.result === '1-0' && replayRec.endKind === 'resign', '认输棋谱可回导');
document.getElementById('rbExit').onclick();
ok(!replayActive && engine.moves.length === 0, '退出回放并开新局');

console.log('== 12. 回放基本功能 ==');
restart();
replayActive = true;
replayRec = { startFen: INIT_FEN, moves: ['h7e7'], result: '*', endKind: null, winner: null };
replayList = [{ from: [7, 7], to: [7, 4], side: RED, text: '炮二平五', mv: 'h7e7', captured: null }];
replayPos = 0;
applyReplayPos();
ok(engine.board[7][7] === 'C' && engine.turn === RED, '回放: 起点为初始局面');
replayStep(1);
ok(replayPos === 1 && engine.board[7][4] === 'C' && engine.board[7][7] === null && engine.turn === BLACK, '回放: 前进一步');
replayStep(-1);
ok(replayPos === 0 && engine.board[7][7] === 'C', '回放: 后退一步');
document.getElementById('rbExit').onclick();

console.log('== 13. 交互与响应式 ==');
restart();
onCell(7, 7);
ok(sel && sel[0] === 7 && sel[1] === 7, '点击选中棋子');
onCell(7, 7);
ok(sel === null, '再点已选中棋子取消选择');
onCell(7, 7); onCell(7, 4);
ok(engine.moves.length === 1 && engine.board[7][4] === 'C', '点击走子完整链路');
restart();
ok(document.getElementById('boardHolder').style.width === '560px', '宽屏: 占位容器 560px');
document.documentElement.clientWidth = 400;
fitBoard();
ok(document.getElementById('boardHolder').style.width === '368px', '窄屏: 占位容器缩至 368px');
ok(String(document.getElementById('boardWrap').style.transform).indexOf('scale') === 0, '窄屏: 棋盘 transform 缩放');
document.documentElement.clientWidth = 1200;
fitBoard();
ok(document.getElementById('boardWrap').style.transform === '', '宽屏: 清除 transform');

console.log('== 14. 配置 ==');
ok(config.format === CONFIG_FORMAT && config.net.mode === 'manual' && config.net.relayPort === 9001, '默认配置');
ok(config.sound === true && typeof config.player.name === 'string', '默认配置字段完整');
ok(validConfig({ format: 'other' }) === false, '拒绝: format 不符');
const cfgBadPort = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); cfgBadPort.net.relayPort = 99999;
ok(validConfig(cfgBadPort) === false, '拒绝: 端口越界');
const cfgBadMode = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); cfgBadMode.net.mode = 'magic';
ok(validConfig(cfgBadMode) === false, '拒绝: 未知 mode');
const cfgBadSound = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); cfgBadSound.sound = 'yes';
ok(validConfig(cfgBadSound) === false, '拒绝: sound 非布尔');
__store[CONFIG_KEY] = 'broken';
ok(loadConfig().format === CONFIG_FORMAT, '损坏配置回落默认');
config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
config.player.name = '测试'; config.sound = false;
config.net.mode = 'relay'; config.net.relayHost = '192.168.1.10'; config.net.relayPort = 1234;
saveConfig();
const back = loadConfig();
ok(back.player.name === '测试' && back.sound === false && back.net.relayHost === '192.168.1.10' && back.net.relayPort === 1234, '配置持久化往返');
applySoundConfig();
ok(document.getElementById('btnSound').textContent.includes('关'), '音效配置应用到按钮');
configToForm(config);
document.getElementById('cfgSave').onclick();
ok(JSON.parse(__store[CONFIG_KEY]).player.name === '测试', '保存按钮写入配置');
delete __store[CONFIG_KEY];
config = loadConfig(); applySoundConfig();
ok(config.sound === true && config.player.name === '', '恢复默认配置');

console.log('== 15. 连接码(XQ1) ==');
const code15 = encodeConnCode('offer', 'v=0\r\ntest sdp');
ok(code15.startsWith('XQ1:'), '连接码魔数前缀');
const dec15 = decodeConnCode(code15);
ok(dec15 && !dec15.raw && dec15.t === 'offer' && dec15.sdp === 'v=0\r\ntest sdp', '连接码编解码往返');
const dec15u = decodeConnCode(encodeConnCode('answer', 'v=0\r\n中文与\n换行'));
ok(dec15u && dec15u.sdp === 'v=0\r\n中文与\n换行', '连接码 UTF-8 内容往返');
const dec15raw = decodeConnCode('v=0 raw sdp here');
ok(dec15raw && dec15raw.raw && dec15raw.sdp === 'v=0 raw sdp here', '原始 SDP 识别');
ok(decodeConnCode('XQ2:abc') === null, '拒绝: 错误魔数');
ok(decodeConnCode('XQ1:!!!') === null, '拒绝: 非法 base64');
ok(decodeConnCode('XQ1:' + b64urlEncode(JSON.stringify({ v: 2, t: 'offer', sdp: 'x' }))) === null, '拒绝: 版本不符');
ok(decodeConnCode('') === null && decodeConnCode(null) === null, '拒绝: 空输入');

console.log('== 16. 引擎与规则回归 ==');
let cnt = 0; const b0 = initBoard();
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const p = b0[r][c]; if (p && sideOf(p) === RED) cnt += legalMoves(b0, r, c).length; }
ok(cnt === 44, '初始局面合法着法仍为 44');
const bm = emptyBoard();                       // 绝杀: 双车拉杀
bm[0][3] = 'k'; bm[9][4] = 'K'; bm[0][8] = 'R'; bm[1][0] = 'R';
ok(inCheck(bm, BLACK) && !hasAnyLegalMove(bm, BLACK), '绝杀局面判定');
const sm = emptyBoard();                       // 困毙: 兵+车封宫
sm[0][0] = 'k'; sm[9][4] = 'K'; sm[1][1] = 'P'; sm[1][8] = 'R';
ok(!inCheck(sm, BLACK) && !hasAnyLegalMove(sm, BLACK), '困毙局面判定');
const fb = emptyBoard();                       // 白脸将
fb[9][4] = 'K'; fb[0][4] = 'k';
ok(inCheck(fb, RED) && inCheck(fb, BLACK), '白脸将: 同列照面互吃');
restart();
const el0 = pieceEls[7][7];
doMove(7, 7, 7, 4);
ok(pieceEls[7][4] === el0 && pieceEls[7][7] === null, '棋子 DOM 元素复用(滑动动画生效)');
ok(el0.style.left === '254px', '元素坐标更新为目标格');
restart();

console.log('== 17. 联机 UI 守卫（Phase 2） ==');
ok(netActive() === false && netBusy() === false, '初始无会话: netActive/netBusy 均 false');
// 注入伪 NetGame（与页面代码同词法作用域，可直接替换绑定）
const sentMv = [];
net = { state: 'playing', mySide: 'r', sendMove(mv) { sentMv.push(mv); return { ok: true, text: '炮二平五', check: false, captured: null }; } };
ok(netActive() === true && netBusy() === true, '对局中: netActive/netBusy true');
{
  __alerts.length = 0;
  const n0 = engine.moves.length;
  document.getElementById('btnUndo').onclick();
  ok(__alerts.length === 1 && engine.moves.length === n0, '联机中悔棋被拦截并提示');
  const fenBefore = engine.fen();
  restart();
  ok(__alerts.length === 2 && engine.fen() === fenBefore, '联机中重开被拦截');
  __alerts.length = 0;
  document.getElementById('btnLoad').onclick();
  ok(__alerts.length === 1, '联机中加载棋谱被拦截');
}
{
  doMove(7, 7, 7, 4);                            // 联机路径: 经 net.sendMove 广播
  ok(sentMv.length === 1 && sentMv[0] === 'h7e7', '本地走子改经 NetGame.sendMove');
  ok(!__store[SAVE_KEY], '联机对局不写本地存档');
}
{
  // 远着渲染链路：引擎已应用（NetGame.feed 职责）→ netEvent 驱动 moveVisuals
  net = null; restart();                            // 干净本地局面（解除上一块伪会话）
  engine.applyMove('h7e7');                         // 红先黑后：先走红着（不动 DOM，仅造局面）
  rebuildPieces();
  const elB2 = pieceEls[2][1];                      // 黑炮（重建后取新元素引用）
  engine.applyMove('b2e2');
  netEvent('remote-move', { mv: 'b2e2', result: { ok: true, check: false, captured: null } });
  ok(pieceEls[2][4] === elB2 && pieceEls[2][1] === null, '远着经 netEvent 复用棋子元素滑动');
  ok(engine.moves.length === 2, '远着记谱已渲染');
  // 终局弹窗
  engine.resign('b');
  netEvent('end', { result: '1-0', endKind: 'resign', winner: 'r' });
  ok(document.getElementById('overlay')._cls.has('show'), 'end 事件弹出结算');
  ok(document.getElementById('ovTitle').textContent.includes('红方胜'), '认输结算文案');
  net = null;
  document.getElementById('overlay').classList.remove('show');
  restart();
}
{
  net = { state: 'playing', mySide: 'r' };
  render();
  ok(document.getElementById('status').innerHTML.includes('联机中'), '状态栏显示联机信息');
  net.state = 'ended';
  ok(netActive() === true && netBusy() === false, '已结束: 可重开但会话仍在');
  restart();                                      // ended → 清理会话并开新局
  ok(net === null && engine.moves.length === 0 && !engine.gameOver, '结束后重开清理会话并复位');
  ok(document.getElementById('status').innerHTML.includes('红方走棋'), '清理后状态栏恢复正常');
}

console.log('== 18. 服务器中转（非 P2P） ==');
{
  const cfgSrv = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); cfgSrv.net.mode = 'server';
  ok(validConfig(cfgSrv) === true, "validConfig 接受 mode 'server'");
  const savedMode = config.net.mode;
  config.net.mode = 'server';
  /* srvWsUrl：同源缺省 → ws://<页面源>/ws */
  ok(srvWsUrl() === 'ws://127.0.0.1:8000/ws', 'srvWsUrl: 同源缺省 /ws');
  config.net.relayHost = '1.2.3.4'; config.net.relayPort = 1234; config.net.relayTLS = true;
  config.net.relayPath = '';
  ok(srvWsUrl() === 'wss://1.2.3.4:1234/ws', 'srvWsUrl: 自定义地址 + wss + 缺省端点');
  config.net.relayPath = 'myws';
  ok(srvWsUrl() === 'wss://1.2.3.4:1234/myws', 'srvWsUrl: 相对路径自动补 /');
  config.net.relayHost = ''; config.net.relayPath = '/';
  const protoSaved = location.protocol;
  location.protocol = 'file:';
  ok(srvWsUrl() === null, 'srvWsUrl: file:// 无同源服务器 → null');
  location.protocol = protoSaved;
  /* 面板显隐：server 模式显示 netSrvBox；加入房间后隐藏 */
  renderNetPanel();
  ok(document.getElementById('netSrvBox').style.display === '', 'server 模式: 显示 netSrvBox');
  ok(document.getElementById('netManualBox').style.display === 'none', 'server 模式: 隐藏手动信令区');
  ok(document.getElementById('netRelayBox').style.display === 'none', 'server 模式: 隐藏中转信令区');
  netSrvJoined = true;
  renderNetPanel();
  ok(document.getElementById('netSrvBox').style.display === 'none', '已加入房间: 隐藏 netSrvBox');
  netSrvJoined = false;
  config.net.mode = savedMode;
  renderNetPanel();
  ok(document.getElementById('netSrvBox').style.display === 'none', 'manual 模式: 隐藏 netSrvBox');
  /* wantSide 接线（创建者执红 / 加入者执黑）：srvConnectRoom 在 await 之前同步建好 NetGame，
     WebSocket 桩只需存在（onopen 永不触发，异步段不会执行） */
  const savedWS = globalThis.WebSocket;
  globalThis.WebSocket = class { constructor(url){ this.url=url; this.readyState=0; } send(){} close(){ this.readyState=3; } };
  config.net.mode = 'server';
  srvConnectRoom(true);
  ok(net && net.wantSide === 'r' && netRole === 'host', '服务器中转: 创建者执红 (wantSide=r)');
  net = null; ws = null; netRole = null;
  srvConnectRoom(false);
  ok(net && net.wantSide === 'b' && netRole === 'guest', '服务器中转: 加入者执黑 (wantSide=b)');
  net = null; ws = null; netRole = null;
  config.net.mode = savedMode;
  globalThis.WebSocket = savedWS;
}

console.log('== 19. 执黑视角翻转（棋盘旋转180°） ==');
{
  rebuildPieces();
  ok(pieceEls[0][0].style.left === '14px' && pieceEls[0][0].style.top === '14px', '本地: 常规朝向（黑车在左上）');
  ok(pieceEls[9][8].style.left === '494px' && pieceEls[9][8].style.top === '554px', '本地: 红车在右下');
  net = { state: 'playing', mySide: 'b' };
  rebuildPieces();
  /* px(r,c) 翻转后：(0,0)黑车 → 显示位 (9,8)=(494,554)；(9,8)红车 → (14,14) */
  ok(pieceEls[0][0].style.left === '494px' && pieceEls[0][0].style.top === '554px', '执黑: 黑车显示到右下');
  ok(pieceEls[9][8].style.left === '14px' && pieceEls[9][8].style.top === '14px', '执黑: 红车显示到左上');
  /* 仅显示翻转：点击闭包/记谱数据仍是真实坐标 */
  ok(pieceEls[0][0]._removed === undefined && pieceEls[0][0].onclick !== null, '执黑: 棋子元素可点击（闭包为真实坐标）');
  net = { state: 'playing', mySide: 'r' };
  rebuildPieces();
  ok(pieceEls[0][0].style.left === '14px' && pieceEls[0][0].style.top === '14px', '执红: 保持常规朝向');
  net = null;
  rebuildPieces();
  ok(pieceEls[0][0].style.left === '14px', '离开联机: 恢复常规朝向');
}

console.log('== 20. 中转信令时序（延迟发 offer） ==');
{
  relayPeerJoined = false; relayPeerWaiters = [];
  relayWaitPeer();
  const waitQueued = relayPeerWaiters.length === 1;
  wsMessage({ t: 'peer-joined' });
  ok(waitQueued && relayPeerWaiters.length === 0, '等待先到可被 peer-joined 唤醒');
  relayPeerJoined = false; relayPeerWaiters = [];
  wsMessage({ t: 'peer-joined' });     // 先收到配对事件
  relayWaitPeer();                    // 后等待应直接完成
  ok(relayPeerWaiters.length === 0, '事件先到后等待直接完成');
  netRole = 'host';
  netTeardown();                      // 离开会话
  ok(relayPeerWaiters.length === 0 && netRole === null, '离开对局清空等待队列（防跨会话误触发）');
}

console.log('== 21. 帮助面板与对手昵称 ==');
{
  const help=document.getElementById('helpOverlay');
  ok(!help._cls.has('show'), '帮助面板默认隐藏');
  document.getElementById('btnHelp').onclick();
  ok(help._cls.has('show'), '顶栏帮助按钮打开面板');
  document.getElementById('helpClose').onclick();
  ok(!help._cls.has('show'), '关闭按钮收起面板');
  document.getElementById('netHelpBtn').onclick();
  ok(help._cls.has('show'), '联机面板内帮助入口同样可打开');
  document.getElementById('helpClose').onclick();
  net = { state:'playing', mySide:'r', peerName:'小明<svg onload=alert(1)>' };
  render();
  ok(document.getElementById('status').innerHTML.includes('vs 小明&lt;svg onload=alert(1)&gt;') &&
     !document.getElementById('status').innerHTML.includes('<svg onload=alert(1)>'), '状态栏显示对手昵称并转义 HTML');
  updateNetGameInfo();
  ok(document.getElementById('netGameInfo').textContent.includes('vs 小明<svg onload=alert(1)>'), '对局面板以文本显示对手昵称');
  net = { state:'playing', mySide:'b' };
  render(); updateNetGameInfo();
  ok(!document.getElementById('status').innerHTML.includes(' vs ') &&
     !document.getElementById('netGameInfo').textContent.includes(' vs '), '对手昵称为空时不显示 vs');
  net = null; restart();
}

console.log('== 22. 电脑配置与自动落子 ==');
{
  const legacy=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); delete legacy.ai;
  ok(validConfig(legacy), '旧配置缺 ai 字段仍可兼容');
  const bad=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); bad.ai.strength=9;
  ok(!validConfig(bad), '拒绝无效电脑强度');
  config=JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  config.ai={enabled:true,side:'both',algorithm:'random',strength:4};
  configToForm(config);
  const aiForm=readFormToConfig();
  ok(aiForm&&aiForm.ai.enabled&&aiForm.ai.side==='both'&&aiForm.ai.algorithm==='random'&&aiForm.ai.strength===4, '电脑配置表单往返');
  const badAlgorithm=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); badAlgorithm.ai.algorithm='js';
  ok(!validConfig(badAlgorithm), '移除 JS 算法配置');
  config=JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  config.ai={enabled:true,side:'red',algorithm:'eleeye',strength:1};
  engine.reset(INIT_FEN); moving=false; cancelAi(); render();
  ok(document.getElementById('status').innerHTML.includes('ElephantEye'), '界面展示 ElephantEye');
  ok(aiBlocksHuman()&&aiTurn(), '电脑阵营回合阻止人工输入并请求自动走子');
  config.ai.algorithm='random';
  const randomMove=aiRandomMove(engine);
  ok(!!randomMove, '随机算法返回着法');
  doMove(randomMove.from[0],randomMove.from[1],randomMove.to[0],randomMove.to[1],true);
  ok(engine.moves.length===1, '电脑着法复用自动落子管线');
  net={state:'playing'};
  ok(!aiTurn(), '联机模式暂停电脑');
  net=null; config=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); cancelAi(); restart();
}

console.log('== 23. 人机整回合悔棋与学习面板 ==');
{
  restart();
  config=JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  config.ai={enabled:true,side:'black',algorithm:'random',strength:1};
  engine.reset(INIT_FEN);
  engine.applyMove('h7e7'); engine.applyMove('b2e2');
  aiPanelVisible=true; aiPaused=false; cancelAi();
  document.getElementById('btnUndo').onclick();
  ok(engine.moves.length===0&&engine.turn===RED, '电脑已应答后整回合悔棋回到人类选择点');
  ok(aiTimer===null&&!aiPaused&&!aiTurn(), '整回合悔棋后不会自动调度电脑');
  engine.applyMove('h7e7');
  scheduleAi(0);
  document.getElementById('btnUndo').onclick();
  ok(engine.moves.length===0&&aiTimer===null, '思考中的悔棋清除待执行电脑任务');
  config.ai.side='red'; engine.reset(INIT_FEN);
  aiThinking=true; aiTimer=setTimeout(()=>{},1000);
  document.getElementById('btnUndo').onclick();
  ok(aiPaused&&aiTimer===null, '首次思考尚未落子时也能取消并暂停');
  engine.reset(INIT_FEN);
  engine.applyMove('h7e7'); engine.applyMove('b2e2'); engine.applyMove('h7h8');
  document.getElementById('btnUndo').onclick();
  ok(engine.moves.length===1&&engine.turn===BLACK, '电脑执红时也回退完整一轮');
  engine.reset(INIT_FEN); engine.applyMove('h7e7');
  document.getElementById('btnUndo').onclick();
  ok(engine.moves.length===1&&aiPaused&&!aiTurn()&&!aiBlocksHuman(), '没有人类着法时暂停并允许手动接管');
  aiPanelVisible=true;
  aiContext=analysisContext();
  aiTrace=[{depth:1,score:9,nodes:100,hasBestMove:true,bestMove:'h7e7'}];
  aiAnalysis={result:{depth:1,nodes:100,score:9,completed:true,pv:['h7e7']},context:aiContext,pvText:['炮二平五']};
  aiMood='我觉得炮二平五更稳一些。'; renderAiPanel();
  ok(document.getElementById('aiPanel').style.display==='block', '学习面板可打开');
  ok(document.getElementById('aiTrace').innerHTML.includes('第 1 层')&&document.getElementById('aiPv').innerHTML.includes('炮二平五'), '学习面板显示逐层结果和 PV');
  document.getElementById('aiPersonaToggle').onchange.call({checked:false});
  ok(aiPersona===false&&!document.getElementById('aiExplanation').textContent.includes('我觉得'), '拟人化讲解可关闭');
  document.getElementById('btnLearn').onclick();
  ok(document.getElementById('aiPanel').style.display==='none', '学习按钮可收起面板');
  config=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); aiPanelVisible=false; cancelAi(); restart();
}

console.log('== 24. 胜率、局面评估与人类复盘 ==');
{
  restart(); cancelAi();
  const neutral=winRates(0,RED), mate=winRates(10000,BLACK);
  ok(neutral.red===50&&neutral.black===50&&mate.red===0&&mate.black===100, '红黑估算胜率换算与必胜方向正确');
  const initialContext=analysisContext(), initialEval=evaluatePosition(initialContext);
  ok(initialEval&&initialEval.moves.length===44&&initialEval.currentWin.red+initialEval.currentWin.black===100, '当前局面枚举44个着法且胜率归一');
  engine.reset(INIT_FEN);
  const before=analysisContext(), beforeEval=evaluatePosition(before), mv='h7e7';
  engine.applyMove(mv);
  const after=analysisContext(), review=analyzeHumanMove(before,beforeEval,mv,after);
  ok(review&&review.move===mv&&typeof review.label==='string'&&review.beforeWin&&review.afterWin, '人类落子生成前后评估与过错标签');
  aiPanelVisible=true; positionMoves=evaluatePosition(after); aiMood=humanAnalysisText(review); renderAiPanel();
  const panelText=document.getElementById('aiWinRates').innerHTML+document.getElementById('aiPositionEval').innerHTML+document.getElementById('aiHumanReview').innerHTML;
  ok(panelText.includes('红方')&&panelText.includes('黑方')&&panelText.includes('走子评估')&&panelText.includes('估算胜率'), '学习面板显示红黑胜率、着法评估和人类复盘');
  aiStage='search'; renderAiPanel();
  const searching=document.getElementById('aiChain').innerHTML.includes('3 逐层')&&document.getElementById('aiChain').innerHTML.includes('active');
  aiStage='done'; renderAiPanel();
  ok(searching&&document.getElementById('aiChain').innerHTML.includes('5 落子'), '思考链清晰显示搜索阶段和完成阶段');
  config=JSON.parse(JSON.stringify(DEFAULT_CONFIG)); aiPanelVisible=false; cancelAi(); restart();
}

console.log('\n结果: ' + passes + ' 通过, ' + fails + ' 失败');
if (fails) throw new Error('存在失败用例');
