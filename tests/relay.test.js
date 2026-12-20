#!/usr/bin/env node
/* relay.test.js — tools/relay.js 信令中转器集成测试（方案 B，真起进程 + 原生 WebSocket）。
 *
 * 覆盖：静态探活；房间配对（joined / peer-joined）；sig 原样转发（长 payload 保真）；
 * 无 peer 时 sig → error no-peer；peer-left 广播；room-full / bad-room；断开后存活。
 * 与 ws-relay.test.js（serve.js /ws 数据中继）互补：本文件只管信令通道语义。
 *
 * 用法: node tests/relay.test.js     退出码: 0 全过；1 有失败。
 */
"use strict";
const { spawn } = require('child_process');
const path = require('path');

const PORT = 18925;
const WS_URL = `ws://127.0.0.1:${PORT}/`;
const HTTP_URL = `http://127.0.0.1:${PORT}`;

let passes = 0, fails = 0;
function ok(cond, msg) {
  if (cond) { passes++; console.log('  ok  -', msg); }
  else { fails++; console.log('  FAIL -', msg); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
const send = (c, obj) => c.ws.send(JSON.stringify(obj));

async function waitForServer(ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(HTTP_URL + '/'); if (r.ok) { await r.text(); return; } } catch (e) {}
    await sleep(100);
  }
  throw new Error('relay.js 未在 ' + ms + 'ms 内就绪');
}

const srv = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'relay.js'), String(PORT)],
  { stdio: 'ignore' });
const killSrv = () => { try { srv.kill(); } catch (e) {} };
process.on('exit', killSrv);

const clients = [];
async function joinClient(room, name) {
  const c = await connect(); clients.push(c);
  send(c, { t: 'join', room, name: name || '' });
  return c;
}

(async () => {
  console.log('== R1. 启动与探活 ==');
  await waitForServer();
  {
    const res = await fetch(HTTP_URL + '/');
    ok(res.status === 200, 'HTTP 探活 → 200');
    await res.text();
  }

  console.log('== R2. 房间配对 ==');
  let A, B;
  {
    A = await joinClient('RLY01', '甲');
    ok((await next(A, m => m.t === 'joined')).room === 'RLY01', '首人加入 → joined');
    B = await joinClient('rly01', '乙');            // 小写归一化
    const [pa, pb] = await Promise.all([
      next(A, m => m.t === 'peer-joined'),
      next(B, m => m.t === 'peer-joined'),
    ]);
    ok(pa.t === 'peer-joined' && pb.t === 'peer-joined', '第二人加入 → peer-joined 广播双方');
  }

  console.log('== R3. sig 转发 ==');
  {
    const payload = 'XQ1:' + 'A'.repeat(4000) + '中文结尾';   // 接近真实连接码体量
    send(A, { t: 'sig', payload });
    const m = await next(B, x => x.t === 'sig');
    ok(m.payload === payload, 'A→B sig 原样转发（长 payload 保真）');
    send(B, { t: 'hello-ish', x: 1 });                        // 未知类型：哑转发器忽略
    send(A, { t: 'move', mv: 'h7e7', seq: 0 });
    await sleep(200);
    ok(B.inbox.every(x => x.t !== 'move' && x.t !== 'hello-ish'), '非 sig 消息不转发（信令通道语义）');
  }

  console.log('== R4. 错误处理 ==');
  {
    const C = await connect(); clients.push(C);
    send(C, { t: 'sig', payload: 'XQ1:orphan' });             // 未入房直接发 sig
    ok((await next(C, m => m.t === 'error')).reason === 'no-peer', '未入房发 sig → error no-peer');
    const D = await joinClient('RLY01', '丁');
    ok((await next(D, m => m.t === 'error')).reason === 'room-full', '第三人进满员房间 → room-full');
    const E = await joinClient('!!', '戊');
    ok((await next(E, m => m.t === 'error')).reason === 'bad-room', '非法房间号 → bad-room');
  }

  console.log('== R5. 断开与存活 ==');
  {
    B.ws.close();
    ok((await next(A, m => m.t === 'peer-left')).t === 'peer-left', '对端断开 → peer-left');
    const F = await joinClient('NEW01', '己');
    ok((await next(F, m => m.t === 'joined')).t === 'joined', '断开后服务存活（新房可建）');
  }

  console.log('\n结果: ' + passes + ' 通过, ' + fails + ' 失败');
  for (const c of clients) { try { c.ws.close(); } catch (e) {} }
  killSrv();
  await sleep(100);
  if (fails) process.exitCode = 1;
})().catch(e => {
  console.log('RUNTIME ERROR:', (e && e.stack) || e);
  for (const c of clients) { try { c.ws.close(); } catch (e2) {} }
  killSrv();
  process.exitCode = 1;
});
