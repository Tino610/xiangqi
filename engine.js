/* engine.js — 象棋规则引擎与标准协议（浏览器 / Node / 测试共享，规则零分叉）
 * 设计见 PROTOCOL.md / DESIGN.md。UMD 导出：浏览器全局 XQ，Node module.exports。
 * 内容：常量、FEN/坐标串编解码、连接码 base64url、中文记谱、规则引擎、
 *       对局引擎 Engine、记录重放校验。不含任何 DOM 依赖。 */
(function (g) {
  "use strict";

  /* ============ 基本常量 ============ */
  const ROWS=10, COLS=9;                                 // 棋盘 10 行 9 列
  const RED='r', BLACK='b';                              // 大写=红方，小写=黑方
  const RECORD_FORMAT='xiangqi-game-v2';                 // 对局记录格式
  const RESULT_CODES=['1-0','0-1','1/2-1/2','*'];        // PGN 惯例结果码
  const INIT_FEN='rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

function initBoard(){ return parseFen(INIT_FEN).board; }
const sideOf=p=>p?p.toUpperCase()===p?RED:BLACK:null;
const inBoard=(r,c)=>r>=0&&r<ROWS&&c>=0&&c<COLS;

/* ============ 协议：FEN 与规范坐标串 ============ */
/* FEN 6 字段：<局面> <走子方 w=红/b=黑> - - <半回合> <全回合>；rank 0（黑方底线）在前。
   棋子字符大写红（K帥 A仕 B相 N馬 R車 C炮 P兵）、小写黑——与内部棋盘表示一致。 */
function fenPosition(bd){
  let s='';
  for(let r=0;r<ROWS;r++){
    let run=0;
    for(let c=0;c<COLS;c++){
      const p=bd[r][c];
      if(!p){ run++; continue; }
      if(run){ s+=run; run=0; }
      s+=p;
    }
    if(run) s+=run;
    if(r<ROWS-1) s+='/';
  }
  return s;
}
function sideToFen(s){ return s===RED?'w':'b'; }
function fenToSide(t){
  t=String(t).toLowerCase();
  if(t==='w'||t==='r') return RED;                   // 宽容兼容 r=红
  if(t==='b') return BLACK;
  return null;
}
function boardToFen(bd,side){ return fenPosition(bd)+' '+sideToFen(side)+' - - 0 1'; }
/* 局面指纹（判和/校验用）：FEN 局面字段 + 走子方，取代旧 posKey */
function fenKey(bd,side){ return fenPosition(bd)+' '+sideToFen(side); }
function parseFen(fen){
  if(typeof fen!=='string') return null;
  const parts=fen.trim().split(/\s+/);
  if(parts.length!==6||parts[2]!=='-'||parts[3]!=='-') return null;
  if(!/^\d+$/.test(parts[4])||!/^[1-9]\d*$/.test(parts[5])) return null;
  const side=fenToSide(parts[1]);
  if(!side) return null;
  const rows=parts[0].split('/');
  if(rows.length!==ROWS) return null;
  const valid=new Set(['K','A','B','N','R','C','P','k','a','b','n','r','c','p']);
  const bd=[]; let kK=0, kk=0;
  for(const row of rows){
    const line=[];
    for(const ch of row){
      if(ch>='1'&&ch<='9'){ for(let i=0;i<+ch;i++) line.push(null); }
      else if(valid.has(ch)){ line.push(ch); if(ch==='K') kK++; else if(ch==='k') kk++; }
      else return null;
    }
    if(line.length!==COLS) return null;
    bd.push(line);
  }
  if(kK!==1||kk!==1) return null;                    // 双方各恰一个将/帅
  return { board:bd, side };
}
/* 规范坐标串：<起列><起行><止列><止行>；列 a-i = 0-8，行 0-9 = 0-9（0=黑方底线）。
   如 红炮 (7,7)→(7,4) 记作 h7e7。风格与 UCI-象棋实现一致。 */
function moveToStr(from,to){
  return String.fromCharCode(97+from[1])+from[0]+String.fromCharCode(97+to[1])+to[0];
}
function moveFromStr(s){
  if(typeof s!=='string') return null;
  const m=s.match(/^([a-i])([0-9])([a-i])([0-9])$/);
  if(!m) return null;
  return { from:[+m[2], m[1].charCodeAt(0)-97], to:[+m[4], m[3].charCodeAt(0)-97] };
}
/* 连接码 base64url：手写实现，不依赖 atob/btoa（浏览器与测试沙箱通用）。
   联机信令（Phase 2）用：XQ1:<base64url(JSON{v,t,sdp})> */
const B64CH='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64urlEncode(str){
  const bytes=[];
  for(const ch of str){
    const cp=ch.codePointAt(0);
    if(cp<0x80) bytes.push(cp);
    else if(cp<0x800) bytes.push(0xC0|(cp>>6), 0x80|(cp&63));
    else if(cp<0x10000) bytes.push(0xE0|(cp>>12), 0x80|((cp>>6)&63), 0x80|(cp&63));
    else bytes.push(0xF0|(cp>>18), 0x80|((cp>>12)&63), 0x80|((cp>>6)&63), 0x80|(cp&63));
  }
  let out='';
  for(let i=0;i<bytes.length;i+=3){
    const b0=bytes[i], b1=bytes[i+1], b2=bytes[i+2];
    out+=B64CH[b0>>2];
    out+=B64CH[((b0&3)<<4)|((b1===undefined)?0:(b1>>4))];
    out+=(b1===undefined)?'':B64CH[((b1&15)<<2)|((b2===undefined)?0:(b2>>6))];
    out+=(b2===undefined)?'':B64CH[b2&63];
  }
  return out.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
let B64IDX=null;
function b64urlDecode(s){
  if(!B64IDX){ B64IDX={}; for(let i=0;i<B64CH.length;i++) B64IDX[B64CH[i]]=i; }
  if(typeof s!=='string') s=String(s);
  if(!/^[A-Za-z0-9+/_-]*={0,2}$/.test(s)) return null;
  const eq=s.indexOf('=');
  const body=eq<0?s:s.slice(0,eq);
  const padding=eq<0?0:s.length-eq;
  if(body.length%4===1) return null;
  const expected=(4-body.length%4)%4;
  if(padding&&(padding!==expected||s.length%4!==0)) return null;
  const normalized=body.replace(/-/g,'+').replace(/_/g,'/');
  const padded=normalized+'='.repeat(expected);
  const bytes=[];
  for(let i=0;i<padded.length;i+=4){
    const q=[];
    for(let j=0;j<4;j++){
      const ch=padded[i+j];
      if(ch==='=') q.push(-1);
      else{ const v=B64IDX[ch]; if(v===undefined) return null; q.push(v); }
    }
    if(q[0]===-1||q[1]===-1) return null;
    const n=(q[0]<<18)|(q[1]<<12)|((q[2]===-1?0:q[2])<<6)|(q[3]===-1?0:q[3]);
    bytes.push((n>>16)&255);
    if(q[2]!==-1) bytes.push((n>>8)&255);
    if(q[3]!==-1) bytes.push(n&255);
  }
  let out='', i=0;                                   // 严格 UTF-8 解码
  while(i<bytes.length){
    const b0=bytes[i++]; let cp, extra, min;
    if(b0<0x80){ out+=String.fromCharCode(b0); continue; }
    if(b0>=0xC2&&b0<=0xDF){ cp=b0&0x1F; extra=1; min=0x80; }
    else if(b0>=0xE0&&b0<=0xEF){ cp=b0&0x0F; extra=2; min=0x800; }
    else if(b0>=0xF0&&b0<=0xF4){ cp=b0&0x07; extra=3; min=0x10000; }
    else return null;
    if(i+extra>bytes.length) return null;
    for(let j=0;j<extra;j++){
      const b=bytes[i++];
      if((b&0xC0)!==0x80) return null;
      cp=(cp<<6)|(b&0x3F);
    }
    if(cp<min||cp>0x10FFFF||(cp>=0xD800&&cp<=0xDFFF)) return null;
    out+=String.fromCodePoint(cp);
  }
  return out;
}
function encodeConnCode(t,sdp){ return 'XQ1:'+b64urlEncode(JSON.stringify({v:1,t,sdp})); }
function decodeConnCode(code){
  const s=String(code||'').trim();
  if(!s) return null;
  if(/^v=0/.test(s)) return { raw:true, t:null, sdp:s };   // 原始 SDP：offer/answer 由本地角色决定
  if(!s.startsWith('XQ1:')) return null;
  let json;
  try{ json=b64urlDecode(s.slice(4)); }catch(e){ return null; }
  if(json===null) return null;
  let obj; try{ obj=JSON.parse(json); }catch(e){ return null; }
  if(!obj||obj.v!==1||typeof obj.sdp!=='string'||!obj.sdp) return null;
  if(obj.t!=='offer'&&obj.t!=='answer') return null;
  return { raw:false, t:obj.t, sdp:obj.sdp };
}

const CN_NUM=['一','二','三','四','五','六','七','八','九'];
// 记谱专用棋子名（常用简体写法，与棋盘上的繁体棋子字面不同但约定俗成）
const NOTATION_NAME={
  r:{ k:'帅', a:'仕', b:'相', n:'马', r:'车', c:'炮', p:'兵' },
  b:{ k:'将', a:'士', b:'象', n:'马', r:'车', c:'炮', p:'卒' }
};

/* ============ 走法生成 ============ */
function pseudoMoves(bd,r,c){
  const p=bd[r][c]; if(!p) return [];
  const side=sideOf(p), t=p.toLowerCase(), mv=[];
  const add=(rr,cc)=>{ if(inBoard(rr,cc)&&sideOf(bd[rr][cc])!==side) mv.push([rr,cc]); };
  const ray=(dr,dc,captureOnly)=>{
    let rr=r+dr,cc=c+dc;
    while(inBoard(rr,cc)){
      if(captureOnly){ if(bd[rr][cc]){ add(rr,cc); break; } }
      else{
        if(bd[rr][cc]){ add(rr,cc); break; }
        mv.push([rr,cc]);
      }
      rr+=dr; cc+=dc;
    }
  };
  switch(t){
    case 'k': // 将/帅：九宫内一步直走
      for(const[dr,dc]of[[1,0],[-1,0],[0,1],[0,-1]]){
        const rr=r+dr,cc=c+dc;
        if(cc<3||cc>5) continue;
        if(side===RED&&!(rr>=7&&rr<=9))continue;
        if(side===BLACK&&!(rr>=0&&rr<=2))continue;
        add(rr,cc);
      }break;
    case 'a': // 士：九宫内斜一步
      for(const[dr,dc]of[[1,1],[1,-1],[-1,1],[-1,-1]]){
        const rr=r+dr,cc=c+dc;
        if(cc<3||cc>5)continue;
        if(side===RED&&!(rr>=7&&rr<=9))continue;
        if(side===BLACK&&!(rr>=0&&rr<=2))continue;
        add(rr,cc);
      }break;
    case 'b': // 象：田字斜两步，塞象眼，不过河
      for(const[dr,dc]of[[2,2],[2,-2],[-2,2],[-2,-2]]){
        const rr=r+dr,cc=c+dc;
        if(!inBoard(rr,cc))continue;
        if(side===RED&&rr<5)continue;
        if(side===BLACK&&rr>4)continue;
        if(bd[r+dr/2][c+dc/2])continue; // 塞象眼
        add(rr,cc);
      }break;
    case 'n': // 马：日字，蹩马腿
      for(const[dr,dc,lr,lc]of[[-2,-1,-1,0],[-2,1,-1,0],[2,-1,1,0],[2,1,1,0],[-1,-2,0,-1],[1,-2,0,-1],[-1,2,0,1],[1,2,0,1]]){
        if(!inBoard(r+dr,c+dc))continue;
        if(bd[r+lr][c+lc])continue; // 蹩马腿
        add(r+dr,c+dc);
      }break;
    case 'r': // 车：直线
      ray(1,0);ray(-1,0);ray(0,1);ray(0,-1);break;
    case 'c': // 炮：直线走，隔一子吃
      for(const[dr,dc]of[[1,0],[-1,0],[0,1],[0,-1]]){
        let rr=r+dr,cc=c+dc,screen=false;
        while(inBoard(rr,cc)){
          const q=bd[rr][cc];
          if(!screen){ if(q) screen=true; else mv.push([rr,cc]); }
          else{ if(q){ if(sideOf(q)!==side) mv.push([rr,cc]); break; } }
          rr+=dr;cc+=dc;
        }
      }break;
    case 'p': // 兵/卒：一次一步，过河可横走，永不后退
      const fwd=side===RED?-1:1;
      add(r+fwd,c);
      const crossed=side===RED? r<=4 : r>=5;
      if(crossed){ add(r,c-1); add(r,c+1); }
      break;
  }
  return mv;
}

/* 找将 */
function findKing(bd,side){
  const k= side===RED?'K':'k';
  for(let r=0;r<ROWS;r++)for(let c=0;c<COLS;c++) if(bd[r][c]===k) return [r,c];
  return null;
}
/* (r,c) 是否被 bySide 攻击（含白脸将规则） */
function attacked(bd,r,c,bySide){
  for(let i=0;i<ROWS;i++)for(let j=0;j<COLS;j++){
    const p=bd[i][j];
    if(p&&sideOf(p)===bySide){
      if(pseudoMoves(bd,i,j).some(([rr,cc])=>rr===r&&cc===c)) return true;
    }
  }
  // 白脸将：bySide 的将/帅与受攻击格的将/帅同列照面，视为互吃
  const k=findKing(bd,bySide);
  if(k&&k[1]===c){
    let blocked=false;
    const lo=Math.min(k[0],r),hi=Math.max(k[0],r);
    for(let rr=lo+1;rr<hi;rr++) if(bd[rr][c]){ blocked=true;break; }
    if(!blocked) return true;
  }
  return false;
}
function inCheck(bd,side){
  const k=findKing(bd,side);
  return k? attacked(bd,k[0],k[1], side===RED?BLACK:RED) : false;
}
/* 合法走法（不能送将/送帅照面） */
function legalMoves(bd,r,c){
  const p=bd[r][c]; if(!p)return[];
  const side=sideOf(p);
  return pseudoMoves(bd,r,c).filter(([rr,cc])=>{
    const copy=bd.map(row=>row.slice());
    copy[rr][cc]=copy[r][c]; copy[r][c]=null;
    return !inCheck(copy,side);
  });
}
function hasAnyLegalMove(bd,side){
  for(let r=0;r<ROWS;r++)for(let c=0;c<COLS;c++){
    const p=bd[r][c];
    if(p&&sideOf(p)===side&&legalMoves(bd,r,c).length) return true;
  }
  return false;
}

/* ============ 中文记谱 ============ */
/* 标准中文记谱：红方用汉字数字（九→一，从红方右侧起），黑方用阿拉伯数字（1→9，从黑方右侧起）。
   直线子力（车炮兵将）进退记"步数"，斜线子力（马相仕）及所有平移动记"目标纵线"。
   同列同类子力自动加 前/中/后 区分。必须在走子之前调用。 */
function moveToNotation(bd, fr, fc, tr, tc){
  const p=bd[fr][fc], side=sideOf(p), t=p.toLowerCase(), isRed=side===RED;
  const name=NOTATION_NAME[side][t];
  const fileOf=c=> isRed ? CN_NUM[8-c] : String(c+1);
  // 找同列的同种己方棋子，用于 前/后 区分
  const same=[];
  for(let r=0;r<ROWS;r++){
    const q=bd[r][fc];
    if(q&&sideOf(q)===side&&q.toLowerCase()===t) same.push(r);
  }
  let head;
  if(same.length>=2){
    // 红方行号小者为"前"，黑方行号大者为"前"
    const sorted= isRed ? same.slice().sort((a,b)=>a-b) : same.slice().sort((a,b)=>b-a);
    const idx=sorted.indexOf(fr);
    // 2枚:前/后；3枚:前/中/后；
    // 4枚及以上(只可能出现兵/卒)：官方记谱无唯一约定，按常见软件惯例
    // 前三枚用 前/中/后，其余一律记"后"
    let pos;
    if(sorted.length===2) pos = idx===0?'前':'后';
    else if(idx<3) pos=['前','中','后'][idx];
    else pos='后';
    head=pos+name;
  }else{
    head=name+fileOf(fc);
  }
  const dr=tr-fr, fwd= isRed ? dr<0 : dr>0;
  if(tc===fc){                       // 纵线移动：记步数
    const verb=fwd?'进':'退', steps=Math.abs(dr);
    return head+verb+(isRed?CN_NUM[steps-1]:String(steps));
  }
  if(tr===fr) return head+'平'+fileOf(tc);          // 横线移动：记目标纵线
  return head+(fwd?'进':'退')+fileOf(tc);           // 斜线（马相仕）：记目标纵线
}

/* ============ 对局引擎（纯逻辑状态机，不含 DOM） ============
   API 与 C++ 版 core::Game 对齐（tryMove/undo/reset/loadFen/addListener），
   联机时服务器可跑同一引擎做权威校验。UI 只负责渲染与输入。 */
/* 从起始棋盘重放 list 的前 n 步，得到局面（悔棋/回放共用） */
function boardAfterMoves(startBd,list,n){
  const bd=startBd.map(row=>row.slice());
  for(let i=0;i<n;i++){
    const m=list[i];
    bd[m.to[0]][m.to[1]]=bd[m.from[0]][m.from[1]];
    bd[m.from[0]][m.from[1]]=null;
  }
  return bd;
}
class Engine {
  constructor(){ this._ls=[]; this.reset(INIT_FEN); }
  addListener(fn){ this._ls.push(fn); }
  removeListener(fn){ const i=this._ls.indexOf(fn); if(i>=0) this._ls.splice(i,1); }
  _notify(){ for(const fn of this._ls) fn(this); }

  /* 开新局：startFen 缺省为初始局面；非法 FEN 返回 false */
  reset(startFen){
    const pf=parseFen(startFen||INIT_FEN);
    if(!pf) return false;
    this.startFen=boardToFen(pf.board,pf.side);
    this.side0=pf.side;
    this.board=pf.board;
    this.turn=pf.side;
    this.moves=[]; this.repCount={}; this.repCount[fenKey(this.board,this.turn)]=1;
    this.lastMove=null; this.gameOver=false; this.matedKing=null;
    this.result='*'; this.endKind=null; this.winner=null;
    this._notify();
    return true;
  }
  /* 替换棋盘与走子方（回放/自定义局面用）：清空着法表与派生状态 */
  setPosition(bd,side){
    this.startFen=boardToFen(bd,side);
    this.side0=side;
    this.board=bd; this.turn=side;
    this.moves=[]; this.repCount={}; this.repCount[fenKey(bd,side)]=1;
    this.lastMove=null; this.gameOver=false; this.matedKing=null;
    this.result='*'; this.endKind=null; this.winner=null;
    this._notify();
  }
  fen(){ return boardToFen(this.board,this.turn); }
  legalTargets(from){
    const p=this.board[from[0]][from[1]];
    if(!p) return [];
    return legalMoves(this.board,from[0],from[1]);
  }
  /* 走子：mv 为坐标串（'h7e7'）或 {from,to}。
     成功返回 {ok:true, text, suffix, captured, mover, check, endKind}；
     失败返回 {ok:false, reason}（badmove/nopiece/wrongturn/illegal/over）。 */
  applyMove(mv){
    if(this.gameOver) return {ok:false,reason:'over'};
    const pos = typeof mv==='string' ? moveFromStr(mv)
              : (mv && Array.isArray(mv.from) && Array.isArray(mv.to) ? mv : null);
    if(!pos) return {ok:false,reason:'badmove'};
    const [fr,fc]=pos.from, [tr,tc]=pos.to;
    if(!inBoard(fr,fc)||!inBoard(tr,tc)) return {ok:false,reason:'badmove'};
    const p=this.board[fr][fc];
    if(!p) return {ok:false,reason:'nopiece'};
    if(sideOf(p)!==this.turn) return {ok:false,reason:'wrongturn'};
    if(!legalMoves(this.board,fr,fc).some(([rr,cc])=>rr===tr&&cc===tc)) return {ok:false,reason:'illegal'};
    const note=moveToNotation(this.board,fr,fc,tr,tc);   // 记谱必须在走子之前
    const captured=this.board[tr][tc]||null;
    const mover=this.turn;
    this.board[tr][tc]=p; this.board[fr][fc]=null;
    this.lastMove={from:[fr,fc],to:[tr,tc]};
    this.turn = this.turn===RED?BLACK:RED;
    let suffix='';
    if(!hasAnyLegalMove(this.board,this.turn)){          // 对方无合法着法：绝杀/困毙
      this.gameOver=true;
      this.matedKing=findKing(this.board,this.turn);
      this.endKind = inCheck(this.board,this.turn) ? 'checkmate' : 'stalemate';
      this.winner = this.turn===RED?BLACK:RED;
      this.result = this.winner===RED?'1-0':'0-1';
      suffix = this.endKind==='checkmate'?'（绝杀）':'（困毙）';
    }else if(inCheck(this.board,this.turn)){
      suffix='（将军）';
    }
    const key=fenKey(this.board,this.turn);              // 重复局面判和：同一局面第三次出现
    this.repCount[key]=(this.repCount[key]||0)+1;
    if(!this.gameOver && this.repCount[key]>=3){
      this.gameOver=true; this.endKind='repetition'; this.winner=null; this.result='1/2-1/2';
      suffix='（重复判和）';
    }
    this.moves.push({ mv:moveToStr([fr,fc],[tr,tc]), side:mover, from:[fr,fc], to:[tr,tc],
                      key, text:note+suffix, captured });
    this._notify();
    return { ok:true, text:note+suffix, suffix, captured, mover,
             check:!this.gameOver && inCheck(this.board,this.turn),
             endKind:this.gameOver?this.endKind:null };
  }
  /* 悔棋：从起始局面重放重建（步数无上限），同步回退重复计数与派生状态 */
  undo(){
    if(!this.moves.length) return false;
    const last=this.moves[this.moves.length-1];
    if(this.repCount[last.key]>0){
      this.repCount[last.key]--;
      if(this.repCount[last.key]<=0) delete this.repCount[last.key];
    }
    this.moves.pop();
    const base=parseFen(this.startFen);
    this.board=boardAfterMoves(base.board,this.moves,this.moves.length);
    this.turn = this.moves.length%2===0 ? this.side0 : (this.side0===RED?BLACK:RED);
    this.lastMove = this.moves.length ? {from:this.moves[this.moves.length-1].from, to:this.moves[this.moves.length-1].to} : null;
    this.gameOver=false; this.matedKing=null; this.result='*'; this.endKind=null; this.winner=null;
    this._notify();
    return true;
  }
  /* 认输（联机协议用）：bySide 为认输方，对方获胜。终局后调用返回 false */
  resign(bySide){
    if(this.gameOver) return false;
    this.gameOver=true; this.endKind='resign';
    this.winner = bySide===RED?BLACK:RED;
    this.result = this.winner===RED?'1-0':'0-1';
    this._notify();
    return true;
  }
  /* 协议和棋（双方同意）：终局后调用返回 false */
  agreeDraw(){
    if(this.gameOver) return false;
    this.gameOver=true; this.endKind='agreement'; this.winner=null; this.result='1/2-1/2';
    this._notify();
    return true;
  }
  /* 序列化为标准对局记录（存档/导出/联机同步共用）。
     meta.endedBy 记录非棋局终局的结束方式（resign=认输 / agreement=协议和棋），
     此类结果的着法序列本身推演不到终局，validRecord 依据该字段放行。 */
  toRecord(){
    const meta={ date:new Date().toISOString().slice(0,10) };
    if(this.endKind==='resign'||this.endKind==='agreement') meta.endedBy=this.endKind;
    return { format:RECORD_FORMAT, startFen:this.startFen,
             moves:this.moves.map(m=>m.mv), result:this.result, meta };
  }
  /* 导入对局记录：校验 + 重放，失败返回 false */
  loadRecord(rec){
    if(!validRecord(rec)) return false;
    const st=replayFrom(rec.startFen,rec.moves);
    if(!st) return false;
    this.startFen=st.startFen; this.side0=st.side0;
    this.board=st.board; this.turn=st.turn;
    this.moves=st.moves; this.repCount=st.repCount; this.lastMove=st.lastMove;
    this.gameOver=st.gameOver; this.matedKing=st.matedKing;
    this.result=st.result; this.endKind=st.endKind; this.winner=st.winner;
    const eb=rec.meta&&rec.meta.endedBy;
    if(!this.gameOver && (eb==='resign'||eb==='agreement') && rec.result && rec.result!=='*'){
      this.gameOver=true; this.endKind=eb; this.result=rec.result;
      this.winner = eb==='agreement' ? null : (rec.result==='1-0'?RED:BLACK);
    }
    this._notify();
    return true;
  }
}

/* 从起始局面逐步重放校验：任一步非法（或终局后仍有着法）返回 null */
function replayFrom(startFen,mvList){
  const eng=new Engine();
  if(!eng.reset(startFen)) return null;
  if(!Array.isArray(mvList)) return null;
  for(const mv of mvList){
    const r=eng.applyMove(mv);
    if(!r.ok) return null;
  }
  return eng;
}
/* 记录校验：格式、FEN、着法串、逐步重放合法性、result 与重放推演一致（防篡改） */
function validRecord(rec){
  if(!rec||typeof rec!=='object'||rec.format!==RECORD_FORMAT) return false;
  if(!parseFen(rec.startFen)) return false;
  if(!Array.isArray(rec.moves)) return false;
  for(const mv of rec.moves) if(!moveFromStr(mv)) return false;
  if(typeof rec.result!=='string'||RESULT_CODES.indexOf(rec.result)<0) return false;
  const st=replayFrom(rec.startFen,rec.moves);
  if(!st) return false;
  const result=rec.result||'*';
  const eb=rec.meta&&rec.meta.endedBy;
  if(eb!=null){
    if(eb!=='resign'&&eb!=='agreement') return false;
    if(st.result!=='*'||result==='*') return false;
    if(eb==='resign'&&result!=='1-0'&&result!=='0-1') return false;
    if(eb==='agreement'&&result!=='1/2-1/2') return false;
  }
  if(result!==st.result){
    // 认输/协议和棋：着法推演不到终局，凭 meta.endedBy 与结果码自洽性放行
    const okEnd=st.result==='*'&&result!=='*'&&eb!=null;
    if(!okEnd) return false;
  }
  return true;
}

  g.XQ = {
    ROWS, COLS, RED, BLACK, INIT_FEN, RECORD_FORMAT, RESULT_CODES,
    initBoard, sideOf, inBoard,
    fenPosition, sideToFen, fenToSide, boardToFen, fenKey, parseFen,
    moveToStr, moveFromStr,
    b64urlEncode, b64urlDecode, encodeConnCode, decodeConnCode,
    CN_NUM, NOTATION_NAME, moveToNotation,
    pseudoMoves, findKing, attacked, inCheck, legalMoves, hasAnyLegalMove,
    boardAfterMoves, Engine, replayFrom, validRecord
  };
  if (typeof module === 'object' && module.exports) module.exports = g.XQ;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
