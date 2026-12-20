/* ===== 象棋游戏测试用例 =====
 * 本文件由 tests/run.js 拼接到 xiangqi.html 内嵌脚本之后、
 * 在同一 vm 词法作用域内执行，因此可直接访问游戏的全部顶层绑定
 * （board / turn / moves / repCount / doMove / legalMoves / validSave 等）。
 *
 * 约定：
 *   ok(条件, 描述)  断言一条；失败计数并打印
 *   文件末尾若存在失败用例则 throw，run.js 据此返回退出码 1
 *   __store / __alerts / __blobs 为 run.js 注入的桩数据通道
 */
let fails = 0, passes = 0;
function ok(cond, msg) { if (cond) { passes++; console.log('  ok  -', msg); } else { fails++; console.log('  FAIL -', msg); } }

console.log('== 1. 启动 ==');
ok(board && board.length === 10, '棋盘生成');
ok(moves.length === 0 && turn === RED && !gameOver, '新局状态');
ok(pieceEls.flat().filter(Boolean).length === 32, '32 枚棋子全部渲染');
ok(document.getElementById('status').innerHTML.includes('红方走棋'), '状态栏显示红方走棋');

console.log('== 2. 走子、记谱与局面指纹 ==');
doMove(7, 7, 7, 4);
ok(moves.length === 1, '记谱已追加');
ok(moves[0].text === '炮二平五', '记谱文本正确: ' + moves[0].text);
ok(board[7][4] === 'C' && board[7][7] === null, '棋盘已更新');
ok(turn === BLACK, '轮到黑方');
ok(typeof moves[0].key === 'string' && moves[0].key.length === 91, '着法携带局面指纹(91字符)');
ok(repCount[moves[0].key] === 1, '新局面计数一次');
ok(pieceEls[7][4] && !pieceEls[7][7], '棋子元素已移交目标格(滑动动画接线)');

console.log('== 3. 悔棋 ==');
const k1 = moves[0].key;
document.getElementById('btnUndo').onclick();
ok(moves.length === 0 && turn === RED, '悔棋: 记谱与回合回退');
ok(board[7][7] === 'C' && board[7][4] === null, '悔棋: 棋盘还原');
ok(!(k1 in repCount), '悔棋: 重复计数同步清除');

console.log('== 4. 悔棋无步数上限(重建式) ==');
doMove(9, 1, 7, 2); doMove(0, 1, 2, 2); doMove(9, 7, 7, 6); doMove(0, 7, 2, 6);
ok(moves.length === 4, '已走 4 步');
document.getElementById('btnUndo').onclick();
ok(moves.length === 3, '悔一步');
for (let i = 0; i < 3; i++) document.getElementById('btnUndo').onclick();
ok(moves.length === 0, '全部悔完');
ok(JSON.stringify(board) === JSON.stringify(initBoard()), '棋盘与初始局面完全一致');
ok(turn === RED && lastMove === null, '回合与上一步标记还原');

console.log('== 5. 重复局面判和 ==');
board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
board[9][4] = 'K'; board[0][3] = 'k'; board[5][0] = 'R';
turn = RED; gameOver = false; matedKing = null; sel = null; legalTargets = []; moves = []; repCount = {};
repCount[posKey(board, turn)] = 1;
const cyc = [[5, 0, 6, 0], [0, 3, 1, 3], [6, 0, 5, 0], [1, 3, 0, 3]];
let ply = 0;
while (!gameOver && ply < 20) { const mm = cyc[ply % 4]; doMove(mm[0], mm[1], mm[2], mm[3]); ply++; }
ok(ply === 8 && gameOver, '第 8 步触发判和(同一局面第 3 次出现), 实际步数=' + ply);
ok(document.getElementById('ovTitle').textContent.includes('和棋'), '结算弹窗: ' + document.getElementById('ovTitle').textContent);
ok(moves[7].text.includes('重复判和'), '记谱标注判和');
const kBefore = moves[7].key;
document.getElementById('btnUndo').onclick();
ok(!gameOver && moves.length === 7, '判和后悔棋回到对局');
ok(repCount[kBefore] === 2, '悔棋后重复计数减为 2, 实际=' + (repCount[kBefore]));

console.log('== 6. 存档与恢复 ==');
restart();
doMove(7, 7, 7, 4); doMove(2, 1, 2, 4);
saveGame();
const goodSave = __store[SAVE_KEY];
const gs = JSON.parse(goodSave);
ok(gs.history === undefined, '存档不再包含悔棋栈(history)');
ok(Array.isArray(gs.moves) && gs.moves.length === 2 && gs.moves.every(function (m) { return !!m.key; }), '存档着法均带局面指纹');
ok(restoreGame() === true, '正常存档恢复成功');
ok(moves.length === 2 && turn === RED, '恢复后着法数与走子方正确');
ok(Object.keys(repCount).length === 3, '恢复后重复计数重建(3 个局面), 实际=' + Object.keys(repCount).length);
const bad = JSON.parse(goodSave); bad.board[9][4] = null;
__store[SAVE_KEY] = JSON.stringify(bad);
ok(restoreGame() === false, '拒绝: 缺将的存档');
const bad2 = JSON.parse(goodSave); bad2.turn = 'x';
__store[SAVE_KEY] = JSON.stringify(bad2);
ok(restoreGame() === false, '拒绝: 非法走子方');
const bad3 = JSON.parse(goodSave); bad3.moves[0].to = [99, 0];
__store[SAVE_KEY] = JSON.stringify(bad3);
ok(restoreGame() === false, '拒绝: 坐标越界');
const bad4 = JSON.parse(goodSave); bad4.board[0][0] = 'x';
__store[SAVE_KEY] = JSON.stringify(bad4);
ok(restoreGame() === false, '拒绝: 非法棋子字符');
const bad5 = JSON.parse(goodSave); bad5.moves[0].from = [1.5, 2];
__store[SAVE_KEY] = JSON.stringify(bad5);
ok(restoreGame() === false, '拒绝: 非整数坐标');
const bad6 = JSON.parse(goodSave); bad6.board = bad6.board.slice(0, 9);
__store[SAVE_KEY] = JSON.stringify(bad6);
ok(restoreGame() === false, '拒绝: 棋盘行数错误');
ok(validSave(null) === false && validSave({}) === false, 'validSave: 空数据拒绝');
__store[SAVE_KEY] = goodSave;
ok(restoreGame() === true, '合法存档仍可恢复');

console.log('== 7. 记谱: 同列多枚同类子 ==');
board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
board[9][4] = 'K'; board[0][4] = 'k';
board[6][2] = 'P'; board[5][2] = 'P'; board[4][2] = 'P'; board[3][2] = 'P';
ok(moveToNotation(board, 3, 2, 2, 2) === '前兵进一', '红 4 兵同列: 最前=前兵进一');
ok(moveToNotation(board, 4, 2, 4, 1) === '中兵平八', '红 4 兵同列: 第 2 枚=中兵平八');
ok(moveToNotation(board, 5, 2, 5, 1) === '后兵平八', '红 4 兵同列: 第 3 枚=后兵');
ok(moveToNotation(board, 6, 2, 6, 1) === '后兵平八', '红 4 兵同列: 第 4 枚也记后(约定)');
board[3][6] = 'p'; board[4][6] = 'p';
ok(moveToNotation(board, 4, 6, 5, 6) === '前卒进1', '黑 2 卒同列: 行号大者为前(黑用阿拉伯数字)');
ok(moveToNotation(board, 3, 6, 3, 5) === '后卒平6', '黑 2 卒同列: 后卒平6');

console.log('== 8. 导出棋谱 ==');
restart();
__alerts.length = 0; __blobs.length = 0;
document.getElementById('btnExport').onclick();
ok(__alerts.length === 1 && __blobs.length === 0, '无子可导时给出提示');
doMove(7, 7, 7, 4); doMove(0, 7, 2, 6);
__blobs.length = 0;
document.getElementById('btnExport').onclick();
ok(__blobs.length === 1 && String(__blobs[0]).includes('炮二平五'), '常规导出正常');
replayActive = true;
replayMoves = [{ from: [7, 7], to: [7, 4], side: RED, san: '炮二平五' }];
__blobs.length = 0;
document.getElementById('btnExport').onclick();
const content = String(__blobs[0]);
ok(__blobs.length === 1, '回放模式可导出');
ok(content.includes('坐标 红 7,7 7,4'), '回放导出包含所加载棋谱的坐标');
ok(!content.includes('坐标 黑'), '回放导出不再混入内存旧对局');
ok(content.includes('棋谱回放'), '回放导出结果行正确');
replayActive = false; replayMoves = [];

console.log('== 9. 回放基本功能 ==');
restart();
doMove(7, 7, 7, 4);
replayActive = true; replayMoves = [{ from: [7, 7], to: [7, 4], side: RED, san: '炮二平五' }]; replayPos = 0;
applyReplayPos();
ok(board[7][7] === 'C' && turn === RED, '回放: 起点为初始局面');
replayStep(1);
ok(replayPos === 1 && board[7][4] === 'C' && board[7][7] === null && turn === BLACK, '回放: 前进一步');
replayStep(-1);
ok(replayPos === 0 && board[7][7] === 'C', '回放: 后退一步');
replayActive = false; replayMoves = []; replayPos = 0;

console.log('== 10. 交互与响应式 ==');
restart();
onCell(7, 7);
ok(sel && sel[0] === 7 && sel[1] === 7, '点击选中棋子');
onCell(7, 7);
ok(sel === null, '再点已选中棋子取消选择');
ok(document.getElementById('boardHolder').style.width === '560px', '宽屏: 占位容器 560px');
document.documentElement.clientWidth = 400;
fitBoard();
ok(document.getElementById('boardHolder').style.width === '368px', '窄屏: 占位容器缩至 368px');
ok(String(document.getElementById('boardWrap').style.transform).indexOf('scale') === 0, '窄屏: 棋盘 transform 缩放');
document.documentElement.clientWidth = 1200;
fitBoard();
ok(document.getElementById('boardWrap').style.transform === '', '宽屏: 清除 transform');

console.log('== 11. 引擎回归 ==');
let cnt = 0; const b0 = initBoard();
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const p = b0[r][c]; if (p && sideOf(p) === RED) cnt += legalMoves(b0, r, c).length; }
ok(cnt === 44, '初始局面合法着法仍为 44');
restart();
const el0 = pieceEls[7][7];
doMove(7, 7, 7, 4);
ok(pieceEls[7][4] === el0 && pieceEls[7][7] === null, '棋子 DOM 元素复用(滑动动画生效)');
ok(el0.style.left === '254px', '元素坐标更新为目标格');

console.log('\n结果: ' + passes + ' 通过, ' + fails + ' 失败');
if (fails) throw new Error('存在失败用例');