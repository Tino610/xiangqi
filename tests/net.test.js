#!/usr/bin/env node
/* net.js 联机协议测试：双工传输桩模拟两端对局。
 * 用法: node tests/net.test.js   退出码 0 全过 / 1 有失败 */
"use strict";
const XQ = require('../engine.js');
const { NetGame } = require('../net.js');

let fails = 0, passes = 0;
function ok(cond, msg) { if (cond) { passes++; console.log('  ok  -', msg); } else { fails++; console.log('  FAIL -', msg); } }

/* 传输对：A/B 的消息互投对方 NetGame.feed（深拷贝模拟真实序列化边界） */
function mk(w1, w2) {
  let n1, n2;
  const ta = { send(m) { n2.feed(JSON.parse(JSON.stringify(m))); }, close() {} };
  const tb = { send(m) { n1.feed(JSON.parse(JSON.stringify(m))); }, close() {} };
  const e1 = new XQ.Engine(), e2 = new XQ.Engine();
  n1 = new NetGame(e1, ta, { name: 'A', wantSide: w1 });
  n2 = new NetGame(e2, tb, { name: 'B', wantSide: w2 });
  return { n1, n2, e1, e2 };
}

console.log('== N1. 握手与协商 ==');
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  ok(t.n1.mySide === 'r' && t.n2.mySide === 'b', '互补意愿按意愿分配');
  ok(t.n1.state === 'playing' && t.n2.state === 'playing', '交换 ready 后双方开局');
}
{
  const t = mk('r', 'b');
  t.n2.opened(); t.n1.opened();               // 反序：B 通道先打开
  ok(t.n1.state === 'playing' && t.n2.state === 'playing', 'opened 顺序无关（hello 先到也容错）');
}
{
  let allOk = true;
  for (let i = 0; i < 20; i++) {
    const t = mk(null, null);
    t.n1.opened(); t.n2.opened();
    if (!(t.n1.mySide && t.n2.mySide && t.n1.mySide !== t.n2.mySide &&
          t.n1.state === 'playing' && t.n2.state === 'playing')) allOk = false;
  }
  ok(allOk, '双方无意愿：nonce 裁决 20 次均互补且开局');
  allOk = true;
  for (let i = 0; i < 20; i++) {
    const t = mk('r', 'r');
    t.n1.opened(); t.n2.opened();
    if (!(t.n1.mySide !== t.n2.mySide && t.n1.state === 'playing')) allOk = false;
  }
  ok(allOk, '双方同要红：20 次裁决互补（恰一人执红）');
}
{
  const t = mk('r', 'b');
  t.n1.feed({ t: 'hello', v: 99, name: 'X' });
  ok(t.n1.state === 'closed', '协议版本不符 → 断开');
}

console.log('== N2. 对局同步 ==');
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  const r = t.n1.sendMove({ from: [7, 7], to: [7, 4] });
  ok(r.ok && t.e1.moves.length === 1, '本地走子成功');
  ok(t.e2.moves.length === 1 && t.e2.moves[0].mv === 'h7e7', '远端着法已应用');
  ok(t.e1.turn === t.e2.turn && XQ.fenKey(t.e1.board, t.e1.turn) === XQ.fenKey(t.e2.board, t.e2.turn), '双方局面一致');
  const r2 = t.n2.sendMove('b2e2');
  ok(r2.ok && t.e2.moves.length === 2, '轮到方走子成功');
  ok(JSON.stringify(t.e1.moves.map(m => m.mv)) === JSON.stringify(t.e2.moves.map(m => m.mv)), '着法表一致');
  ok(t.n2.sendMove('h0g2').reason === 'wrongturn', '非己方回合拒绝走子');
}
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  t.n1.sendMove('h7e7');
  t.n2.feed({ t: 'move', mv: 'h0g2', seq: 5 });          // 伪造缺口
  ok(t.e2.moves.length === 1, 'seq 缺口不直接应用');
  t.n2.feed({ t: 'move', mv: 'h0g2', seq: 1 });
  ok(t.e2.moves.length === 2 && t.e2.moves[1].mv === 'h0g2', '补齐 seq 后应用');
  t.n2.feed({ t: 'move', mv: 'b2e2', seq: 1 });          // 重复迟到
  ok(t.e2.moves.length === 2, '重复消息忽略');
}
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  t.n1.sendMove('h7e7');
  t.n2.feed({ t: 'move', mv: 'e0e5', seq: 1 });          // 黑将一次走五格：规则非法
  ok(t.n2.state === 'closed', '非法远端着法 → error 并断开');
}

console.log('== N3. resync / fen-check ==');
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  t.n1.sendMove('h7e7'); t.n2.sendMove('b2e2');
  t.n1.engine.applyMove('h9g7');                         // 模拟广播丢失：A 走了但 B 没收到
  ok(t.e1.moves.length === 3 && t.e2.moves.length === 2, '制造缺口：A 3 步 B 2 步');
  // B 缺步 → B 发 resync（消息到达 A）→ A 以全量着法表应答 sync → B 重放重建
  t.n1.feed({ t: 'resync', have: 2 });
  ok(t.e2.moves.length === 3, 'resync 后重放补全到 3 步');
  ok(XQ.fenKey(t.e1.board, t.e1.turn) === XQ.fenKey(t.e2.board, t.e2.turn), 'resync 后局面一致');
}
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  t.n2.feed({ t: 'fen-check', key: 'fake-key', seq: 0 });
  ok(t.n2.state === 'closed', 'fenKey 不符 → desync 断开');
}

console.log('== N4. 终局：绝杀广播一致 ==');
{
  // 手工摆一个红方一步绝杀的局面，验证 end 交叉核对
  const bd = XQ.initBoard();
  for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) bd[r][c] = null;
  bd[0][0] = 'k'; bd[9][8] = 'K';
  bd[2][8] = 'R'; bd[1][4] = 'R';                        // 双车错：一线控宫、一线照将
  const fen = XQ.boardToFen(bd, 'r');
  let n1, n2;
  const ta = { send(m) { n2.feed(JSON.parse(JSON.stringify(m))); }, close() {} };
  const tb = { send(m) { n1.feed(JSON.parse(JSON.stringify(m))); }, close() {} };
  const e1 = new XQ.Engine(); e1.reset(fen);
  const e2 = new XQ.Engine(); e2.reset(fen);
  n1 = new NetGame(e1, ta, { wantSide: 'r' });
  n2 = new NetGame(e2, tb, { wantSide: 'b' });
  const ends = [];
  n1.onEvent = (ty, d) => { if (ty === 'end') ends.push([1, d.result, d.endKind]); };
  n2.onEvent = (ty, d) => { if (ty === 'end') ends.push([2, d.result, d.endKind]); };
  n1.opened(); n2.opened();
  n1.sendMove('i2i0');                                   // 边车照将，另一车封线 → 绝杀
  ok(e1.gameOver && e2.gameOver, '双方引擎均判绝杀');
  ok(ends.length === 2 && ends[0][1] === '1-0' && ends[1][1] === '1-0', 'end 广播两端结论一致');
  ok(n1.state === 'ended' && n2.state === 'ended', '双方进入 ended');
}

console.log('== N5. 认输 / 和棋 ==');
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  t.n2.resignGame();
  ok(t.e1.result === '1-0' && t.e1.endKind === 'resign', '对方认输 → 我方胜');
  ok(t.e2.result === '1-0' && t.n1.state === 'ended' && t.n2.state === 'ended', '双方 ended 一致');
  const rec = t.e1.toRecord();
  ok(rec.meta.endedBy === 'resign' && XQ.validRecord(rec), '认输对局可导出为合法记录');
}
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  let gotOffer = false;
  t.n2.onEvent = (ty) => { if (ty === 'peer-draw-offer') gotOffer = true; };
  t.n1.offerDraw();
  ok(gotOffer, '提和送达对方');
  t.n2.acceptDraw();
  ok(t.e1.result === '1/2-1/2' && t.e2.result === '1/2-1/2', '接受后双方协议和');
  ok(n_ok(t), 'ended 状态');
  function n_ok(x) { return x.n1.state === 'ended' && x.n2.state === 'ended'; }
}
{
  const t = mk('r', 'b');
  t.n1.opened(); t.n2.opened();
  let declined = false;
  t.n1.onEvent = (ty) => { if (ty === 'peer-draw-decline') declined = true; };
  t.n1.offerDraw(); t.n2.declineDraw();
  ok(declined && t.n1.state === 'playing' && t.e1.result === '*', '拒和后市局继续');
}

console.log('== N6. 心跳与断开 ==');
{
  const t = mk('r', 'b');
  let rtt = null;
  t.n1.onEvent = (ty, d) => { if (ty === 'rtt') rtt = d.ms; };
  t.n1.opened(); t.n2.opened();
  t.n1.send({ t: 'ping', ts: Date.now() - 50 });
  ok(rtt !== null && rtt >= 40 && rtt <= 200, 'ping/pong 往返测 RTT');
  let left = false;
  t.n2.onEvent = (ty) => { if (ty === 'peer-left') left = true; };
  t.n2.peerLeft();                                       // 传输层报告断开（各端独立感知）
  ok(left && t.n2.state === 'closed', 'peerLeft → 断开并通知 UI');
  let st = null;
  t.n1.onEvent = (ty) => { if (ty === 'status') st = ty; };
  t.n1.leave();
  ok(t.n1.state === 'closed' && st === 'status', 'leave 主动离开');
}

console.log('== N7. 非法消息校验 ==');
{
  const t=mk('r','b');
  t.n1.feed({t:'move',mv:'h7e7',seq:0});
  ok(t.n1.state==='connecting'&&t.e1.moves.length===0,'握手前远端着法不应用');
}
{
  const t=mk('r','b');
  t.n1.feed({t:'hello',v:1,name:'X',wantSide:'bad',nonce:'n'});
  ok(t.n1.state==='closed'&&t.n1.mySide===null,'非法 wantSide → 断开');
}
{
  const t=mk('r','b'); t.n1.opened(); t.n2.opened();
  t.n1.feed({t:'end',result:'*',endKind:'resign',winner:'r'});
  ok(t.n1.state==='closed'&&!t.e1.gameOver,'非法 end 不进入 ended');
}
{
  const t=mk('r','b'); t.n1.opened(); t.n2.opened();
  t.n1.engine.agreeDraw();
  t.n1.feed({t:'end',result:'1/2-1/2',endKind:'repetition',winner:'r'});
  ok(t.n1.state==='closed','终局 metadata 不一致 → desync');
}
{
  const t=mk('r','b'); t.n1.opened(); t.n2.opened();
  t.n1.feed({t:'sync',startFen:XQ.INIT_FEN,moves:[],count:1});
  ok(t.n1.state==='closed','sync count 不一致 → 断开');
}

{
  const a=mk('r','b'), b=mk('r','b');
  a.n1.opened(); a.n2.opened(); b.n1.opened(); b.n2.opened();
  a.n1.feed({t:'move',mv:{from:[7,7],to:[7,4]},seq:0});
  b.n1.feed({t:'sync',startFen:XQ.INIT_FEN,moves:[{from:[7,7],to:[7,4]}],count:1});
  ok(a.n1.state==='closed'&&b.n1.state==='closed','非坐标串远端消息 → 断开');
}

console.log(`\n结果: ${passes} 通过, ${fails} 失败`);
if (fails) process.exit(1);
