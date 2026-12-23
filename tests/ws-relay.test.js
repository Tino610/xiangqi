#!/usr/bin/env node
/* ws-relay.test.js — tools/serve.js 内置 /ws 数据中继集成测试（服务器中转 · 非 P2P）。
 *
 * 真起 serve.js 子进程 + Node 原生 WebSocket 客户端，验证：
 *   静态文件仍可服务；房间配对（joined / peer-joined）；消息原样转发
 *   （中文/JSON 保真，含协议自身的 {t:'error'} 不被 hub 吞掉）；
 *   房间隔离；room-full / bad-room（srv-error）；peer-left 广播；
 *   无 peer 时消息丢弃且服务不崩。
 *
 * 用法: node tests/ws-relay.test.js     退出码: 0 全过；1 有失败。
 */
"use strict";
const { spawn } = require('child_process');
const path = require('path');

const PORT = 18923;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const HTTP_URL = `http://127.0.0.1:${PORT}`;

let passes = 0, fails = 0;
function ok(cond, msg) {
  if (cond) { passes++; console.log('  ok  -', msg); }
  else { fails++; console.log('  FAIL -', msg); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- 测试客户端：收消息入箱，next() 按谓词取 ---- */
function connect() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(WS_URL);
    const c = { ws, inbox: [], _waiters: [] };
    ws.addEventListener('message', ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      c.inbox.push(m);
      const keep = [];
      for (const w of c._waiters) { if (!w.done && w.pred(m)) { w.done = true; w.resolve(m); } else keep.push(w); }
      c._waiters = keep;
    });
    ws.addEventListener('error', () => {});
    ws.addEventListener('open', () => res(c));
    ws.addEventListener('close', () => rej(new Error('ws closed before open')));
    setTimeout(() => rej(new Error('ws connect timeout')), 3000);
  });
}
function next(c, pred, ms = 2500) {
  const hit = c.inbox.find(pred);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const w = { pred, done: false, resolve };
    c._waiters.push(w);
    setTimeout(() => { if (!w.done) reject(new Error('等待消息超时')); }, ms);
  });
}
const c_send = (c, obj) => c.ws.send(JSON.stringify(obj));

async function waitForServer(ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(HTTP_URL + '/xiangqi.html'); if (r.ok) { await r.arrayBuffer(); return; } } catch (e) {}
    await sleep(100);
  }
  throw new Error('serve.js 未在 ' + ms + 'ms 内就绪');
}

const srv = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'serve.js'), String(PORT)],
  { stdio: 'ignore' });
const killSrv = () => { try { srv.kill(); } catch (e) {} };
process.on('exit', killSrv);

const clients = [];
async function joinClient(room, name) {
  const c = await connect(); clients.push(c);
  c_send(c, { t: 'join', room, name: name || '' });
  return c;
}

(async () => {
  console.log('== W1. 启动与静态服务 ==');
  await waitForServer();
  {
    const res = await fetch(HTTP_URL + '/xiangqi.html');
    ok(res.status === 200, '静态文件 GET /xiangqi.html → 200');
    await res.arrayBuffer();
  }

  console.log('== W2. 房间配对 ==');
  let A, B;
  {
    A = await joinClient('TEST01', '甲');
    const j = await next(A, m => m.t === 'joined');
    ok(j.room === 'TEST01', '首人加入 → joined(回显房间号)');
    B = await joinClient('test01', '乙');       // 小写 → 服务端归一化大写
    const [pa, pb] = await Promise.all([
      next(A, m => m.t === 'peer-joined'),
      next(B, m => m.t === 'peer-joined'),
    ]);
    ok(pa.t === 'peer-joined' && pb.t === 'peer-joined', '第二人加入 → peer-joined 广播双方');
  }

  console.log('== W3. 原样转发（协议保真） ==');
  {
    c_send(A, { t: 'hello', v: 1, name: '中文字符🀄', wantSide: 'r', nonce: 'x9' });
    const hm = await next(B, m => m.t === 'hello');
    ok(hm.name === '中文字符🀄' && hm.v === 1 && hm.wantSide === 'r' && hm.nonce === 'x9', 'A→B hello 转发（中文/JSON 保真）');
    c_send(B, { t: 'error', reason: 'illegal-remote-move' });
    const em = await next(A, m => m.t === 'error');
    ok(em.t === 'error' && em.reason === 'illegal-remote-move', '协议自身 error 消息原样转发（未被 hub 吞掉）');
    c_send(B, { t: 'move', mv: 'h7e7', seq: 0 });
    const mm = await next(A, m => m.t === 'move');
    ok(mm.mv === 'h7e7' && mm.seq === 0, 'B→A move 转发');
  }

  console.log('== W4. 房间隔离与无 peer 丢弃 ==');
  let C;
  {
    C = await joinClient('OTHER', '丙');
    ok((await next(C, m => m.t === 'joined')).t === 'joined', '不同房间 → joined（不与 TEST01 配对）');
    c_send(C, { t: 'move', mv: 'a0a1', seq: 9 });        // 房内无 peer → 丢弃
    c_send(A, { t: 'move', mv: 'b2e2', seq: 1 });
    const bm = await next(B, m => m.t === 'move' && m.mv === 'b2e2');
    ok(bm.mv === 'b2e2', '同房间照常转发');
    await sleep(200);
    ok(C.inbox.every(m => m.t !== 'move'), '跨房间隔离：C 收不到 TEST01 的消息');
  }

  console.log('== W5. 错误处理（srv-error） ==');
  {
    const D = await joinClient('TEST01', '丁');
    ok((await next(D, m => m.t === 'srv-error')).reason === 'room-full', '第三人进满员房间 → srv-error room-full');
    const E = await joinClient('!!', '戊');
    ok((await next(E, m => m.t === 'srv-error')).reason === 'bad-room', '非法房间号 → srv-error bad-room');
  }

  console.log('== W6. 断开与存活 ==');
  {
    B.ws.close();
    ok((await next(A, m => m.t === 'peer-left')).t === 'peer-left', '对端断开 → peer-left 广播');
    c_send(A, { t: 'move', mv: 'a0a1', seq: 2 });        // 房间只剩 A：丢弃不报错
    await sleep(150);
    const F = await joinClient('NEW01', '己');
    ok((await next(F, m => m.t === 'joined')).t === 'joined', '丢弃与断开后服务存活（新房可建）');
  }

  console.log('== W7. 升级路径限制 ==');
  {
    let rejected=false, settled=false;
    await new Promise(resolve=>{
      const ws=new WebSocket(`ws://127.0.0.1:${PORT}/not-ws`);
      const done=value=>{
        if(settled) return;
        settled=true; rejected=value; resolve();
      };
      ws.addEventListener('open',()=>{ done(false); try{ ws.close(); }catch(e){} });
      ws.addEventListener('error',()=>done(true));
      ws.addEventListener('close',()=>done(true));
      setTimeout(()=>done(false),1000);
    });
    ok(rejected,'非 /ws WebSocket 升级被拒绝');
  }

  console.log('\n结果: ' + passes + ' 通过, ' + fails + ' 失败');
  for (const c of clients) { try { c.ws.close(); } catch (e) {} }
  killSrv();
  /* 等端口释放，避免父进程随后重跑时 EADDRINUSE */
  await sleep(100);
  if (fails) process.exitCode = 1;
})().catch(e => {
  console.log('RUNTIME ERROR:', (e && e.stack) || e);
  for (const c of clients) { try { c.ws.close(); } catch (e2) {} }
  killSrv();
  process.exitCode = 1;
});
