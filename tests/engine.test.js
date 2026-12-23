#!/usr/bin/env node
/* engine.js / net.js 单元测试（Node 直接 require，不经 vm 沙箱）。
 * 与网页版共享同一引擎文件——本文件保证 UMD 导出在 Node 下行为正确，
 * 也是 C++ 版将来交叉验证的用例数据基准。
 * 用法: node tests/engine.test.js   退出码 0 全过 / 1 有失败 */
"use strict";
const XQ = require('../engine.js');
const { NetGame } = require('../net.js');

let fails = 0, passes = 0;
function ok(cond, msg) { if (cond) { passes++; console.log('  ok  -', msg); } else { fails++; console.log('  FAIL -', msg); } }
function emptyBoard() { return Array.from({ length: XQ.ROWS }, () => Array(XQ.COLS).fill(null)); }

console.log('== E1. 导出与基准 ==');
ok(typeof XQ.Engine === 'function' && typeof XQ.parseFen === 'function', 'UMD 导出完整');
ok(typeof NetGame === 'function', 'net.js NetGame 导出');
{
  const e = new XQ.Engine();
  let n = 0;
  for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
    const p = e.board[r][c];
    if (p && XQ.sideOf(p) === 'r') n += XQ.legalMoves(e.board, r, c).length;
  }
  ok(n === 44, '初始局面红方 44 个合法着法（基准）');
}

console.log('== E2. FEN / 坐标串 ==');
{
  const pf = XQ.parseFen(XQ.INIT_FEN);
  ok(pf && XQ.boardToFen(pf.board, pf.side) === XQ.INIT_FEN, 'FEN 往返: 初始局面');
  ok(XQ.parseFen(XQ.INIT_FEN.replace(' w ', ' r ')).side === 'r', '走子方 r 宽容兼容为红');
  ok(XQ.parseFen('bad fen') === null, '拒绝: 非法 FEN');
  ok(XQ.moveToStr([7, 7], [7, 4]) === 'h7e7', '坐标串: h7e7');
  ok(XQ.moveFromStr('b2e2') !== null && XQ.moveFromStr('e4') === null, '坐标串解析与拒绝');
  ok(XQ.parseFen(XQ.INIT_FEN.split(' ').slice(0,2).join(' '))===null &&
     XQ.parseFen(XQ.INIT_FEN+' extra')===null, '拒绝: FEN 字段数量或附加字段错误');
}

console.log('== E3. 连接码 ==');
{
  const code = XQ.encodeConnCode('offer', 'v=0\r\n测试 SDP');
  const dec = XQ.decodeConnCode(code);
  ok(dec && !dec.raw && dec.t === 'offer' && dec.sdp === 'v=0\r\n测试 SDP', 'XQ1 连接码往返（含中文）');
  ok(XQ.decodeConnCode('v=0 raw').raw === true, '原始 SDP 宽容识别');
  ok(XQ.decodeConnCode('junk') === null, '拒绝: 非连接码');
  let malformed=null, malformedThrew=false;
  try{ malformed=XQ.decodeConnCode('XQ1:ppYtI0FZUA'); }catch(e){ malformedThrew=true; }
  ok(!malformedThrew&&malformed===null, '拒绝: 非法 UTF-8 连接码不抛异常');
}

console.log('== E4. Engine 行为 ==');
{
  const e = new XQ.Engine();
  let notified = 0;
  e.addListener(() => notified++);
  ok(e.applyMove('h7e7').ok && e.moves.length === 1, 'applyMove 正常着法');
  ok(e.applyMove('h7e7').reason === 'nopiece', '拒绝: 重复走同一空位');
  ok(e.applyMove('b2e2').ok, '黑方应手');
  ok(notified === 2, 'listener 每次状态变更触发');
  ok(e.undo() && e.moves.length === 1 && e.turn === 'b', 'undo 回退一步');
  ok(typeof e.fen() === 'string' && e.fen().endsWith(' b - - 0 1'), 'fen() 输出标准 FEN，悔棋后轮到黑方');
  const rec = e.toRecord();
  ok(XQ.validRecord(rec), 'toRecord → validRecord');
  ok(new XQ.Engine().loadRecord(rec), 'loadRecord 重建');
}

console.log('== E5. validRecord 防篡改 ==');
{
  const e = new XQ.Engine();
  e.applyMove('h7e7'); e.applyMove('b2e2'); e.applyMove('h0g2');
  const good = e.toRecord();
  ok(XQ.validRecord(good), '合法记录通过');
  const b1 = JSON.parse(JSON.stringify(good)); b1.moves[0] = 'h9e7';
  ok(!XQ.validRecord(b1), '拒绝: 篡改着法');
  const b2 = JSON.parse(JSON.stringify(good)); b2.format = 'other';
  ok(!XQ.validRecord(b2), '拒绝: 错误 format');
  const b3 = JSON.parse(JSON.stringify(good)); b3.result = '9-9';
  ok(!XQ.validRecord(b3), '拒绝: 非法结果码');
  const b4 = JSON.parse(JSON.stringify(good)); b4.moves.push('a0a1');
  ok(!XQ.validRecord(b4), '拒绝: 多余着法');
  const b5 = JSON.parse(JSON.stringify(good)); b5.result = '1-0';
  ok(!XQ.validRecord(b5), '拒绝: 结果与推演不符');
  const missingResult=JSON.parse(JSON.stringify(good)); delete missingResult.result;
  ok(!XQ.validRecord(missingResult), '拒绝: 缺结果码');
}

console.log('== E6. 认输 / 协议和棋 ==');
{
  const e = new XQ.Engine();
  e.applyMove('h7e7');
  ok(e.resign('b') && e.result === '1-0' && e.endKind === 'resign', 'resign: 黑认输红胜');
  const rec = e.toRecord();
  ok(rec.meta.endedBy === 'resign' && XQ.validRecord(rec), '认输记录 valid（endedBy 放行）');
  const badEnded=JSON.parse(JSON.stringify(rec)); badEnded.result='*';
  ok(!XQ.validRecord(badEnded), '拒绝: endedBy 与 * 结果矛盾');
  const e2 = new XQ.Engine();
  ok(e2.loadRecord(rec) && e2.gameOver && e2.result === '1-0', '认输记录可回读');
  const e3 = new XQ.Engine();
  e3.applyMove('h7e7'); e3.applyMove('b2e2');
  ok(e3.agreeDraw() && e3.result === '1/2-1/2' && e3.endKind === 'agreement', 'agreeDraw');
  const rec3 = e3.toRecord();
  ok(XQ.validRecord(rec3), '协议和记录 valid');
  const bad = JSON.parse(JSON.stringify(rec3)); bad.meta.endedBy = 'resign';
  ok(!XQ.validRecord(bad), '拒绝: endedBy 与结果码矛盾');
  const e4 = new XQ.Engine();
  e4.resign('r');
  ok(e4.resign('b') === false, '终局后 resign 返回 false');
}

console.log('== E7. replayFrom ==');
{
  ok(XQ.replayFrom(XQ.INIT_FEN, ['h7e7', 'b2e2']) !== null, '合法序列重放');
  ok(XQ.replayFrom(XQ.INIT_FEN, ['h9e7']) === null, '拒绝: 非法首步');
  ok(XQ.replayFrom(XQ.INIT_FEN, 'notarray') === null, '拒绝: 非数组');
}

console.log(`\n结果: ${passes} 通过, ${fails} 失败`);
if (fails) process.exit(1);
