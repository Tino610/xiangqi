/* wslib.js — 手写 RFC6455 服务端共用库（serve.js 数据中继 / relay.js 信令中转共享）。
 * 零依赖；仅支持文本消息（浏览器客户端帧恒掩码）。自 relay.js 抽取，行为不变。
 *
 * attachUpgrade(httpServer, opts)：
 *   opts.path         可选，限定升级路径（如 '/ws'）；缺省接受任意路径。
 *   opts.onConnection(conn, req)  101 握手完成后回调。
 *   conn = { sock, send(text), onMessage(cb), onClose(cb) }
 *     send(text)      发送一条文本消息（服务端帧不掩码）。
 *     onMessage(cb)   cb(texts: string[])——每批解析出的完整文本消息。
 *     onClose(cb)     连接关闭（对端 close 帧/错误/断开）时回调，用于房间清理。
 * 协议语义（房间配对、转发规则）由各工具自行实现，本库不感知。 */
"use strict";
const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MSG = 256 * 1024;                    // 单消息上限，防滥用

function encodeFrame(text, op = 0x81) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.from([op, len]); }
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = op; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = op; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}
function sendFrame(sock, text) {
  try { sock.write(encodeFrame(text)); } catch (e) {}
}
/* 增量帧解析器：每连接一个实例。解析失败（超限时）抛错，由调用方断开连接。 */
function makeParser(onMessage, onPing) {
  let buf = Buffer.alloc(0);
  let fragBuf = [];                            // 分片消息累积（浏览器一般不分片，稳妥起见）
  return function feed(chunk) {
    buf = Buffer.concat([buf, chunk]);
    const msgs = [];
    for (;;) {
      if (buf.length < 2) break;
      const b0 = buf[0], b1 = buf[1];
      const fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (buf.length < off + 2) break; len = buf.readUInt16BE(off); off += 2; }
      else if (len === 127) {
        if (buf.length < off + 8) break;
        const big = buf.readBigUInt64BE(off);
        if (big > BigInt(MAX_MSG)) throw new Error('too large');
        len = Number(big); off += 8;
      }
      if (len > MAX_MSG) throw new Error('too large');
      let mask = null;
      if (masked) { if (buf.length < off + 4) break; mask = buf.subarray(off, off + 4); off += 4; }
      if (buf.length < off + len) break;
      let payload = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);
      if (mask) {
        payload = Buffer.from(payload);        // 解除掩码（客户端→服务端恒掩码）
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      if (op === 0x8) { throw new Error('close'); }
      if (op === 0x9) { if (onPing) onPing(payload); continue; }   // ping → 回 pong
      if (op === 0x0) { fragBuf.push(payload); }       // 续帧
      else { fragBuf = [payload]; }
      if (fin) {
        const full = Buffer.concat(fragBuf); fragBuf = [];
        if (op === 0x1 || op === 0x0) {
          const text = full.toString('utf8');
          if (text.length <= MAX_MSG) msgs.push(text);
        }
      }
    }
    onMessage(msgs);
  };
}

function attachUpgrade(httpServer, opts = {}) {
  httpServer.on('upgrade', (req, sock) => {
    if (opts.path) {
      let p;
      try { p = new URL(req.url, 'http://x').pathname; } catch (e) { sock.destroy(); return; }
      if (p !== opts.path) { sock.destroy(); return; }
    }
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { sock.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    sock.write('HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.setNoDelay(true);

    let onMessageCb = () => {}, onCloseCb = () => {};
    const feed = makeParser(msgs => onMessageCb(msgs),
      pingPayload => { try { sock.write(encodeFrame(pingPayload.toString('utf8'), 0x8A)); } catch (e) {} });
    sock.on('data', chunk => {
      try { feed(chunk); }
      catch (e) { try { sock.end(); } catch (e2) {} sock.destroy(); }
    });
    sock.on('close', () => onCloseCb());
    sock.on('error', () => { try { sock.destroy(); } catch (e) {} });

    const conn = {
      sock,
      send: text => sendFrame(sock, text),
      onMessage(cb) { onMessageCb = cb; },
      onClose(cb) { onCloseCb = cb; },
    };
    if (opts.onConnection) opts.onConnection(conn, req);
  });
}

module.exports = { WS_GUID, MAX_MSG, encodeFrame, sendFrame, makeParser, attachUpgrade };
