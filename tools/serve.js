#!/usr/bin/env node
/* 极简静态文件服务器：为网页版提供 http 服务（联机版分发用）。
 * 用法: node tools/serve.js [端口]     默认 8000，服务仓库根目录。
 * 零依赖；只处理 GET/HEAD，路径限定在仓库根内（防目录穿越）。
 *
 * 另内置 WebSocket 数据中继（/ws，见文件尾）：网页「服务器中转（非 P2P）」
 * 模式用——按房间配对两个客户端并原样转发对局消息，与静态服务同端口，
 * 页面经 http 访问时零配置（应用自动连 ws://<页面源>/ws）。 */
"use strict";
const http = require('http');
const fs = require('fs');
const path = require('path');
const { attachUpgrade } = require('./wslib.js');

const ROOT = path.resolve(__dirname, '..');
const PORT = parseInt(process.argv[2], 10) || 8000;
const HOST = process.env.HOST || '127.0.0.1';    // 局域网联机对战时用 HOST=0.0.0.0 node tools/serve.js
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt':  'text/plain; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
};

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end();
  }
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { res.writeHead(400); return res.end(); }
  let file = path.normalize(path.join(ROOT, p === '/' ? '/xiangqi.html' : p));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
});

/* ---------------- 数据中继（/ws，服务器模式 · 非 P2P） ----------------
 * 按房间号配对两个客户端，然后原样互转 NetGame 协议消息（hello/ready/move/…）。
 * 服务器不解读对局语义、无裁决、无存储（房间表仅内存，退出即消失）。
 * 控制消息（服务器→客户端）：joined / peer-joined / peer-left / srv-error
 * （srv-error 而非 error：对局协议自身也有 {t:'error'} 消息，须原样转发，不可混用）。
 * 客户端控制消息仅 join，其余一律原样转发给Peer（无 peer 时丢弃）。
 * 注意：与 relay.js（信令中转，看不到着法）不同，此处服务器可见全部着法，
 * 完整性仍由协议层 fenKey/重放校验兜底（不一致 → desync 断开），但保密性没有。 */
const rooms = new Map();
function roomOf(conn) { for (const [r, v] of rooms) if (v.clients.includes(conn)) return r; return null; }
function peerOf(conn) {
  const r = roomOf(conn); if (!r) return null;
  const v = rooms.get(r);
  return v.clients.find(c => c !== conn) || null;
}
attachUpgrade(server, {
  path:'/ws',
  onConnection(conn) {
    const state = { joined: false };
    conn.onMessage(msgs => {
      for (const text of msgs) {
        let m; try { m = JSON.parse(text); } catch (e) { continue; }
        if (m && m.t === 'join' && !state.joined) {
          const room = String(m.room || '').toUpperCase().slice(0, 8);
          if (!/^[A-Z0-9]{1,8}$/.test(room)) { conn.send(JSON.stringify({ t: 'srv-error', reason: 'bad-room' })); continue; }
          state.joined = true; state.room = room;
          let v = rooms.get(room);
          if (!v) { v = { clients: [] }; rooms.set(room, v); }
          if (v.clients.length >= 2) { state.joined = false; conn.send(JSON.stringify({ t: 'srv-error', reason: 'room-full' })); continue; }
          v.clients.push(conn);
          console.log(`[serve] 数据中继 房间 ${room}：${v.clients.length}/2（${m.name || '匿名'} 加入）`);
          if (v.clients.length === 2) { for (const c of v.clients) c.send(JSON.stringify({ t: 'peer-joined' })); }
          else conn.send(JSON.stringify({ t: 'joined', room }));
          continue;
        }
        if (!state.joined) continue;              // 未入房：丢弃
        const peer = peerOf(conn);
        if (!peer) continue;                      // 无 peer：丢弃（客户端在 peer-joined 后才发消息）
        peer.send(text);                          // 原样转发：不解析、不改写
      }
    });
    conn.onClose(() => {
      const r = roomOf(conn);
      if (!r) return;
      const v = rooms.get(r);
      if (v) {
        v.clients = v.clients.filter(c => c !== conn);
        if (v.clients.length === 0) { rooms.delete(r); console.log(`[serve] 数据中继 房间 ${r} 清空`); }
        else for (const c of v.clients) c.send(JSON.stringify({ t: 'peer-left' }));
      }
    });
    console.log(`[serve] 数据中继 客户端接入 ${conn.sock.remoteAddress}:${conn.sock.remotePort}`);
  },
});

server.listen(PORT, HOST, () => {
  console.log(`xiangqi web: http://${HOST}:${PORT}/xiangqi.html  (root: ${ROOT})`);
  console.log(`xiangqi 数据中继: ws://${HOST}:${PORT}/ws  （服务器模式 · 非 P2P，对局数据经此转发）`);
});
