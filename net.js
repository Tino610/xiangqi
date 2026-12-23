/* net.js — 联机对局协议层（PROTOCOL.md §7.3），浏览器 / Node 共享（UMD）。
 * 纯逻辑：不依赖 DOM 与 RTCPeerConnection；传输层由调用方注入
 * （transport = { send(obj) } ，收到消息调 net.feed(obj)，断开调 net.peerLeft()）。
 * WebRTC / WebSocket / UI 接线见 xiangqi.html；测试见 tests/net.test.js。
 *
 * 信任模型（PROTOCOL.md §7.1）：双方各跑同一引擎，着法按 seq 顺序应用并逐一
 * 校验，fenKey 定期/终局核对 → 局面不可能分叉；无权威裁决。
 *
 * 信封 { t, ... }：
 *   hello {v,name,wantSide,nonce}  握手（wantSide: 'r'|'b'|null）；先解决阵营再 ready
 *   ready {}                       阵营已定、本地就绪
 *   move {mv,seq}                  seq = 该步在着法表中的下标（0 起）
 *   resync {have}                  "我只有前 have 步"→ 对端回 sync
 *   sync {startFen,moves,count}    全量着法表，重放重建
 *   fen-check {key,seq}            局面指纹核对，不一致 → desync 断开
 *   resign {}                      发送方认输
 *   draw-offer / draw-accept / draw-decline {}
 *   end {result,endKind,winner}    终局广播（交叉核对，双方引擎结论应一致）
 *   error {reason}                 致命错误（非法着法等），随后断开
 *   ping {ts} / pong {ts}          心跳与 RTT
 */
(function (g) {
  "use strict";
  const XQ = g.XQ || (typeof require === 'function' ? require('./engine.js') : null);
  const PROTO_VERSION = 1;

  class NetGame {
    /* engine: 本页 XQ.Engine 实例；transport: {send(obj)}；opts: {name, wantSide} */
    constructor(engine, transport, opts) {
      this.engine = engine;
      this.t = transport;
      this.name = String((opts && opts.name) || '').slice(0, 24);
      const requested=opts&&opts.wantSide;
      this.wantSide=requested==='r'||requested==='b'?requested:null;
      this.nonce = Math.random().toString(36).slice(2, 12);
      this.state = 'connecting';                            // connecting→negotiating→playing→ended→closed
      this.mySide = null;
      this.peerName = '';
      this.onEvent = null;                                  // (type, data) => void
      this.fenCheckEvery = 5;                               // 每 N 步核对一次 fenKey
      this._myHelloSent = false;
      this._readySent = false;
      this._peerReady = false;
      this._endSent = false;
      this._fenMoves = 0;
    }

    emit(type, data) { if (this.onEvent) this.onEvent(type, data || {}); }
    send(msg) { try { this.t.send(msg); } catch (e) { this._closed('send-failed'); } }

    /* 传输层报告通道打开：发起握手。
       注意：hello 可能在 opened() 之前就已到达（对端通道先打开），
       状态机对此容错——协商不依赖 opened 的调用时机。 */
    opened() {
      if (this.state === 'closed') return;
      if (this.state === 'connecting') this.state = 'negotiating';
      if (!this._myHelloSent) this._sendHello();
      this.emit('status', { state: this.state });
      this._maybeStart();
    }
    _sendHello() {
      this._myHelloSent = true;
      this.send({ t: 'hello', v: PROTO_VERSION, name: this.name,
                  wantSide: this.wantSide, nonce: this.nonce });
    }

    /* 接收一条消息（JSON 已解析）。协议违例 → fatal 并断开 */
    feed(m) {
      if (!m || typeof m !== 'object' || !m.t) return;
      if (this.state === 'closed') return;
      switch (m.t) {
        case 'hello': this._onHello(m); break;
        case 'ready': this._onReady(m); break;
        case 'move': this._onMove(m); break;
        case 'resync': this._onResyncReq(m); break;
        case 'sync': this._onSync(m); break;
        case 'fen-check': this._onFenCheck(m); break;
        case 'resign': this._onResign(m); break;
        case 'draw-offer':
          if (this.state === 'playing') this.emit('peer-draw-offer', {});
          break;
        case 'draw-accept': this._onDrawAccept(m); break;
        case 'draw-decline':
          if (this.state === 'playing') this.emit('peer-draw-decline', {});
          break;
        case 'end': this._onEnd(m); break;
        case 'error':
          this.emit('fatal', { reason: String(m.reason || 'peer-error') });
          this._closed('peer-error');
          break;
        case 'ping': this.send({ t: 'pong', ts: m.ts }); break;
        case 'pong': this.emit('rtt', { ms: Date.now() - (m.ts || 0) }); break;
        default: break;                                      // 未知消息类型：忽略（前向兼容）
      }
    }

    /* ---- 握手与协商 ---- */
    _onHello(m) {
      if (m.v !== PROTO_VERSION) {
        this.emit('fatal', { reason: 'proto-version' });
        this._closed('proto-mismatch');
        return;
      }
      const theirs=m.wantSide==null?null:m.wantSide;
      if((theirs!==null&&theirs!=='r'&&theirs!=='b')||
         typeof m.nonce!=='string'||!m.nonce||m.nonce===this.nonce){
        this.emit('fatal', { reason: 'hello-invalid' });
        this._closed('hello-invalid');
        return;
      }
      this.peerName = String(m.name || '').slice(0, 24);
      if (!this._myHelloSent) this._sendHello();            // 回握手
      if (this.mySide) return;                              // 已解决过阵营
      /* 阵营裁决（双方独立计算、结论互补）：
         意愿互补 → 各自按意愿；意愿相同或一方无意愿 → nonce 小者执红 */
      const mine = this.wantSide;
      let side;
      if (mine && theirs && mine !== theirs) side = mine;
      else if (mine && !theirs) side = mine;
      else if (!mine && theirs) side = theirs === 'r' ? 'b' : 'r';
      else side = this.nonce < m.nonce ? 'r' : 'b';
      this.mySide = side;
      if (!this._readySent) { this._readySent = true; this.send({ t: 'ready' }); }
      this._maybeStart();
    }
    _onReady() {
      if (this._peerReady) return;
      this._peerReady = true;
      this._maybeStart();
    }
    _maybeStart() {
      if (this.state === 'closed' || this.state === 'ended' || this.state === 'playing') return;
      if (!this.mySide || !this._peerReady) return;
      this.state = 'playing';
      this.sendFenCheck();                                  // 开局先核对一次
      this.emit('start', { mySide: this.mySide, peerName: this.peerName });
      this.emit('status', { state: this.state });
    }

    /* ---- 对局 ---- */
    /* 本地走子：先经引擎校验并应用，成功才广播。返回 applyMove 的结果 */
    sendMove(mv) {
      if (this.state !== 'playing') return { ok: false, reason: 'state' };
      if (this.engine.turn !== this.mySide) return { ok: false, reason: 'wrongturn' };
      const str=typeof mv==='string'?mv:
        (mv&&Array.isArray(mv.from)&&Array.isArray(mv.to)?XQ.moveToStr(mv.from,mv.to):null);
      if(!str||!XQ.moveFromStr(str)) return { ok: false, reason: 'badmove' };
      const r = this.engine.applyMove(str);
      if (!r.ok) return r;
      this.send({ t: 'move', mv: str, seq: this.engine.moves.length - 1 });
      this._afterLocalMove();
      return r;
    }
    _onMove(m) {
      if (this.state !== 'playing') return;
      const expected = this.engine.moves.length;
      if (m.seq !== expected) {
        if (typeof m.seq === 'number' && m.seq < expected) return;   // 重复/迟到：忽略
        this.send({ t: 'resync', have: expected });                  // 缺口：请求补全
        return;
      }
      if(typeof m.mv!=='string'||!XQ.moveFromStr(m.mv)){
        this.send({ t: 'error', reason: 'illegal-remote-move' });
        this.emit('fatal', { reason: 'illegal-remote-move' });
        this._closed('illegal-remote-move');
        return;
      }
      const r = this.engine.applyMove(m.mv);
      if (!r.ok) {
        this.send({ t: 'error', reason: 'illegal-remote-move' });
        this.emit('fatal', { reason: 'illegal-remote-move' });
        this._closed('illegal-remote-move');
        return;
      }
      this.emit('remote-move', { mv: m.mv, result: r });
      if (this.engine.gameOver) { this._sendEndCheck(); return; }
      if (++this._fenMoves % this.fenCheckEvery === 0) this.sendFenCheck();
    }
    _afterLocalMove() {
      if (this.engine.gameOver) { this._sendEndCheck(); return; }
      if (++this._fenMoves % this.fenCheckEvery === 0) this.sendFenCheck();
    }

    /* ---- 同步与校验 ---- */
    _onResyncReq() {
      if(this.state!=='playing') return;
      this.send({ t: 'sync', startFen: this.engine.startFen,
                  moves: this.engine.moves.map(m => m.mv),
                  count: this.engine.moves.length });
    }
    _onSync(m) {
      if(this.state!=='playing') return;
      if(!Array.isArray(m.moves)||m.count!==m.moves.length||
         m.moves.some(mv=>!XQ.moveFromStr(mv))){
        this.emit('fatal', { reason: 'sync-invalid' });
        this._closed('sync-invalid');
        return;
      }
      const st=XQ.replayFrom(m.startFen,m.moves);
      const localStart=XQ.parseFen(this.engine.startFen);
      const remoteStart=XQ.parseFen(m.startFen);
      if(!st||!localStart||!remoteStart||
         XQ.fenKey(localStart.board,localStart.side)!==XQ.fenKey(remoteStart.board,remoteStart.side)){
        this.emit('fatal', { reason: 'sync-invalid' });
        this._closed('sync-invalid');
        return;
      }
      const e=this.engine;
      e.startFen=st.startFen; e.side0=st.side0;
      e.board=st.board; e.turn=st.turn;
      e.moves=st.moves; e.repCount=st.repCount; e.lastMove=st.lastMove;
      e.gameOver=st.gameOver; e.matedKing=st.matedKing;
      e.result=st.result; e.endKind=st.endKind; e.winner=st.winner;
      this._fenMoves=e.moves.length;
      this.emit('resynced', { count: e.moves.length });
      if(e.gameOver) this._sendEndCheck();
    }
    sendFenCheck() {
      this.send({ t: 'fen-check', key: XQ.fenKey(this.engine.board, this.engine.turn),
                  seq: this.engine.moves.length });
    }
    _onFenCheck(m) {
      if(this.state!=='playing') return;
      if(typeof m.key!=='string'||!Number.isInteger(m.seq)){
        this.emit('desync', { reason: 'fen-check-invalid' });
        this._closed('desync');
        return;
      }
      const expected=this.engine.moves.length;
      if(m.seq<expected) return;                         // 过期校验直接忽略
      if(m.seq>expected){
        this.send({ t: 'resync', have: expected });
        return;
      }
      const key=XQ.fenKey(this.engine.board,this.engine.turn);
      if(m.key!==key){
        this.emit('desync', { key: m.key, mine: key, seq: m.seq });
        this._closed('desync');
      }
    }
    /* ---- 终局相关 ---- */
    resignGame() {
      if (this.state !== 'playing' || !this.mySide) return false;
      if(!this.engine.resign(this.mySide)) return false;
      this.send({ t: 'resign' });
      this._finish();
      return true;
    }
    _onResign() {
      if(this.state!=='playing'||this.engine.gameOver||!this.mySide) return;
      this.engine.resign(this.mySide === 'r' ? 'b' : 'r');  // 对方认输 → 我方胜
      this._finish();
    }
    offerDraw() {
      if (this.state !== 'playing') return false;
      this.send({ t: 'draw-offer' });
      return true;
    }
    acceptDraw() {
      if (this.state !== 'playing') return false;
      if(!this.engine.agreeDraw()) return false;
      this.send({ t: 'draw-accept' });
      this._finish();
      return true;
    }
    declineDraw() {
      if (this.state !== 'playing') return false;
      this.send({ t: 'draw-decline' });
      return true;
    }
    _onDrawAccept() {
      if(this.state!=='playing'||this.engine.gameOver) return;
      this.engine.agreeDraw();
      this._finish();
    }
    /* 终局广播：交叉核对用；只发一次 */
    _sendEndCheck() {
      if (this._endSent) return;
      this._endSent = true;
      this.send({ t: 'end', result: this.engine.result,
                  endKind: this.engine.endKind, winner: this.engine.winner });
      this._finish();
    }
    _onEnd(m) {
      if(this.state==='ended'||this.state==='closed') return;
      if(this.state!=='playing') return;
      const resultOK=m.result==='1-0'||m.result==='0-1'||m.result==='1/2-1/2';
      const kindOK=m.result==='1/2-1/2'
        ? (m.endKind==='repetition'||m.endKind==='agreement')
        : (m.endKind==='checkmate'||m.endKind==='stalemate'||m.endKind==='resign');
      const winnerOK=m.result==='1/2-1/2'?m.winner===null:
        m.winner===(m.result==='1-0'?'r':'b');
      if(!resultOK||!kindOK||!winnerOK||!this.engine.gameOver||
         this.engine.result!==m.result||this.engine.endKind!==m.endKind||
         this.engine.winner!==m.winner){
        this.emit('desync', { reason: 'end-mismatch', theirs: m.result, mine: this.engine.result });
        this._closed('desync');
        return;
      }
      this._finish();
    }
    _finish() {
      if (this.state === 'ended' || this.state === 'closed') return;
      this.state = 'ended';
      this.emit('end', { result: this.engine.result, endKind: this.engine.endKind,
                         winner: this.engine.winner });
      this.emit('status', { state: this.state });
    }

    /* 传输层报告断开（对端关闭/ICE 失败） */
    peerLeft() {
      if (this.state === 'closed') return;
      this._closed('peer-left');
      this.emit('peer-left', {});
    }
    /* 主动离开对局 */
    leave() {
      if (this.state === 'closed') return;
      this._closed('left');
      this.emit('status', { state: 'closed' });
    }
    _closed(reason) {
      this.state = 'closed';
      this._closeReason = reason;
      try { if (this.t && this.t.close) this.t.close(); } catch (e) {}
    }
  }

  g.XQNet = { NetGame, PROTO_VERSION };
  if (typeof module === 'object' && module.exports) module.exports = g.XQNet;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
