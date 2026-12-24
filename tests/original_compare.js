'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const XQ = require('../engine.js');

const root = path.join(__dirname, '..');
const originalPath = path.join(root, 'build', 'eleeye-original');
const wasmPath = process.env.WASM_PATH ? path.resolve(process.env.WASM_PATH) : path.join(root, 'build', 'eleeye.wasm');
const comparisonOutput = process.env.COMPARE_OUT ? path.resolve(process.env.COMPARE_OUT) : path.join(root, 'build', 'original_compare.json');
let seed = 0x51f15eed;
function random() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}
function legalMoves(engine) {
  const parsed = XQ.parseFen(engine.fen());
  const moves = [];
  for (let row = 0; row < 10; ++row) for (let col = 0; col < 9; ++col) {
    const piece = parsed.board[row][col];
    if (!piece || XQ.sideOf(piece) !== parsed.side) continue;
    for (const [toRow, toCol] of XQ.legalMoves(parsed.board, row, col)) {
      moves.push(XQ.moveToStr([row, col], [toRow, toCol]));
    }
  }
  return moves.sort();
}
function originalToJs(move) {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(move)) return null;
  return move[0] + String(9 - Number(move[1])) + move[2] + String(9 - Number(move[3]));
}
function runOriginal(fen, depth) {
  const input = `ucci\nsetoption usebook false\nposition fen ${fen}\ngo depth ${depth}\nquit\n`;
  const run = spawnSync(originalPath, { input, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  if (run.error || run.status !== 0) throw new Error(`original engine failed: ${run.error || run.stderr || run.status}`);
  const best = run.stdout.match(/^bestmove\s+(\S+)/m);
  const infos = [...run.stdout.matchAll(/^info depth (\d+) score (-?\d+) pv([^\n]*)$/gm)];
  const last = infos[infos.length - 1];
  const nodes = run.stdout.match(/^info time \d+ nodes (\d+)/m);
  return {
    best: best ? originalToJs(best[1]) : null,
    score: last ? Number(last[2]) : null,
    pv: last ? (last[3].trim().match(/\S+/g) || []).map(originalToJs) : [],
    nodes: nodes ? Number(nodes[1]) : null,
  };
}
async function main() {
  if (!fs.existsSync(originalPath)) throw new Error('build/eleeye-original missing; run tools/build_original.sh');
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), { env: { xq_search_progress() {} } });
  const api = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  function runZig(fen, depth) {
    const input = encoder.encode(fen);
    api.eleeye_reset_allocator();
    const inputPtr = api.eleeye_alloc(input.length);
    const outputPtr = api.eleeye_alloc(2048);
    new Uint8Array(api.memory.buffer, inputPtr, input.length).set(input);
    const started = Date.now();
    const status = api.eleeye_search(inputPtr, input.length, depth, 1000000, outputPtr, 2048);
    const elapsed = Date.now() - started;
    if (status !== 0) throw new Error(`Zig search failed: ${status}`);
    const bytes = new Uint8Array(api.memory.buffer, outputPtr, 2048);
    const view = new DataView(api.memory.buffer, outputPtr, 2048);
    const pvLength = view.getUint16(14, true);
    const text = decoder.decode(bytes.slice(16, 16 + pvLength * 4));
    return {
      best: text.match(/.{4}/g)?.[0] || null,
      pv: text.match(/.{4}/g) || [],
      score: view.getInt32(0, true),
      depth: view.getUint32(4, true),
      nodes: view.getUint32(8, true),
      completed: !!view.getUint8(13),
      elapsed,
    };
  }
  const fens = [XQ.INIT_FEN];
  for (let game = 0; game < 6; ++game) {
    const engine = new XQ.Engine();
    for (let ply = 0; ply < 16; ++ply) {
      if (ply % 4 === 0) fens.push(engine.fen());
      const moves = legalMoves(engine);
      if (!moves.length) break;
      engine.applyMove(moves[Math.floor(random() * moves.length)]);
    }
  }
  let agreements = 0;
  let originalLegal = 0;
  let zigLegal = 0;
  const rows = [];
  for (let i = 0; i < fens.length; ++i) {
    const fen = fens[i];
    const depth = i === 0 ? 4 : 3;
    const original = runOriginal(fen, depth);
    const zig = runZig(fen, depth);
    function legal(fenValue, move) {
      if (!move) return false;
      const engine = new XQ.Engine();
      if (!engine.reset(fenValue)) return false;
      return engine.applyMove(move).ok;
    }
    const originalOk = legal(fen, original.best);
    const zigOk = legal(fen, zig.best);
    if (originalOk) ++originalLegal;
    if (zigOk) ++zigLegal;
    if (original.best && original.best === zig.best) ++agreements;
    rows.push({ fen, depth, original, zig, originalLegal: originalOk, zigLegal: zigOk });
    console.log(`${i}: original=${original.best} zig=${zig.best} agree=${original.best === zig.best} originalLegal=${originalOk} zigLegal=${zigOk}`);
  }
  const summary = { positions: fens.length, agreements, originalLegal, zigLegal, rows };
  fs.writeFileSync(comparisonOutput, JSON.stringify(summary, null, 2));
  console.log(`comparison positions: ${fens.length}, best-move agreements: ${agreements}, original legal: ${originalLegal}, Zig legal: ${zigLegal}`);
  if (originalLegal !== fens.length || zigLegal !== fens.length) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
