#!/usr/bin/env node
/* 联机信令中转器（PROTOCOL.md §7.2 方案 B）：WebSocket 哑转发。
 *
 * 职责边界（诚实声明）：
 *   - 只按房间号配对两个客户端，然后原样互转 {t:"sig", payload}（XQ1 连接码）；
 *   - 无对局状态、无裁决、无存储：房间表只在内存，进程退出即消失；
 *   - 看得到 SDP 元数据，看不到着法——对局数据走 WebRTC 加密直连。
 *   - 对局数据本身的中转（非 P2P 模式）在 tools/serve.js 的 /ws 端点，勿混用。
 *
 * 用法: node tools/relay.js [端口]     默认 9001（与 ⚙ 设置 relayPort 默认一致）。
 * 零依赖：RFC6455 握手与帧解析见 tools/wslib.js（手写，仅支持文本消息）。
 */
"use strict";
const http = require('http');
const { attachUpgrade } = require('./wslib.js');

const PORT = parseInt(process.argv[2], 10) || 9001;
const HOST = process.env.HOST || '0.0.0.0';   // 中转器通常要对局域网/公网开放

/* ---------------- 房间管理 ---------------- */
/* rooms: Map<room, {clients:[connA, connB]}>，一房两人 */
const rooms = new Map();
function roomOf(conn) { for (const [r, v] of rooms) if (v.clients.includes(conn)) return r; return null; }
function peerOf(conn) {
  const r = roomOf(conn); if (!r) return null;
  const v = rooms.get(r);
  return v.clients.find(c => c !== conn) || null;
}

/* ---------------- HTTP 服务 + WebSocket 升级 ---------------- */
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('xiangqi relay: WebSocket only\n');
});
attachUpgrade(server, {
  onConnection(conn) {
    const state = { joined: false };
    conn.onMessage(msgs => {
      for (const text of msgs) {
        let m; try { m = JSON.parse(text); } catch (e) { continue; }
        handleMsg(conn, state, m);
      }
    });
    conn.onClose(() => cleanup(conn));
    console.log(`[relay] 客户端接入 ${conn.sock.remoteAddress}:${conn.sock.remotePort}`);
  },
});

function handleMsg(conn, state, m) {
  if (m && m.t === 'join' && !state.joined) {
    const room = String(m.room || '').toUpperCase().slice(0, 8);
    if (!/^[A-Z0-9]{1,8}$/.test(room)) { conn.send(JSON.stringify({ t: 'error', reason: 'bad-room' })); return; }
    state.joined = true; state.room = room;
    let v = rooms.get(room);
    if (!v) { v = { clients: [] }; rooms.set(room, v); }
    if (v.clients.length >= 2) { state.joined = false; conn.send(JSON.stringify({ t: 'error', reason: 'room-full' })); return; }
    v.clients.push(conn);
    console.log(`[relay] 房间 ${room}：${v.clients.length}/2（${m.name || '匿名'} 加入）`);
    if (v.clients.length === 2) {
      for (const c of v.clients) c.send(JSON.stringify({ t: 'peer-joined' }));
    } else {
      conn.send(JSON.stringify({ t: 'joined', room }));
    }
    return;
  }
  if (m && m.t === 'sig') {
    const peer = peerOf(conn);
    if (!peer) { conn.send(JSON.stringify({ t: 'error', reason: 'no-peer' })); return; }
    const payload = String(m.payload || '');
    if (payload.length > 256 * 1024) return;
    peer.send(JSON.stringify({ t: 'sig', payload }));   // 哑转发：不看内容
  }
  /* 其余类型一律忽略（哑转发器不维护任何对局语义） */
}
function cleanup(conn) {
  const r = roomOf(conn);
  if (!r) return;
  const v = rooms.get(r);
  if (v) {
    v.clients = v.clients.filter(c => c !== conn);
    if (v.clients.length === 0) { rooms.delete(r); console.log(`[relay] 房间 ${r} 清空`); }
    else for (const c of v.clients) c.send(JSON.stringify({ t: 'peer-left' }));
  }
}

server.listen(PORT, HOST, () => {
  console.log(`[relay] 信令中转器监听 ${HOST}:${PORT}（Ctrl-C 退出，房间表不持久化）`);
});
