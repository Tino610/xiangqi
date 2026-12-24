'use strict';
const fs = require('fs');
const path = require('path');
const XQ = require('../engine.js');
const { UcciClient } = require('./self_play_compare.js');

const root = path.join(__dirname, '..');
const fensPath = process.env.BOOK_FENS || path.join(root, 'build', 'book_fens.txt');
const wasmPath = process.env.WASM_PATH ? path.resolve(process.env.WASM_PATH) : path.join(root, 'build', 'eleeye.wasm');
const searchLimit = Number(process.env.SEARCH_LIMIT || 0);
const depth = Number(process.env.DEPTH || 2);
const outputPath = process.env.COMPARE_OUT ? path.resolve(process.env.COMPARE_OUT) : path.join(root, 'build', 'book_validation.json');
const fens = fs.readFileSync(fensPath, 'utf8').trim().split('\n').filter(Boolean);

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
function isLegal(fen, move) {
  if (!move) return false;
  const engine = new XQ.Engine();
  if (!engine.reset(fen)) return false;
  return engine.applyMove(move).ok;
}

async function main() {
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), { env: { xq_search_progress() {} } });
  const api = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  function zigLegal(fen) {
    const input = encoder.encode(fen);
    api.eleeye_reset_allocator();
    const inputPtr = api.eleeye_alloc(input.length);
    const outputPtr = api.eleeye_alloc(2048);
    new Uint8Array(api.memory.buffer, inputPtr, input.length).set(input);
    const count = api.eleeye_legal_moves(inputPtr, input.length, outputPtr, 2048);
    if (count < 0) return null;
    const text = decoder.decode(new Uint8Array(api.memory.buffer, outputPtr, count * 4));
    return (text.match(/.{4}/g) || []).sort();
  }
  function zigSearch(fen) {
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
    const length = view.getUint16(14, true);
    const text = decoder.decode(bytes.slice(16, 16 + length * 4));
    return {
      best: text.match(/.{4}/g)?.[0] || null,
      pv: text.match(/.{4}/g) || [],
      score: view.getInt32(0, true),
      completedDepth: view.getUint32(4, true),
      nodes: view.getUint32(8, true),
      completed: !!view.getUint8(13),
      elapsed,
    };
  }

  let invalid = 0;
  let differences = 0;
  for (let i = 0; i < fens.length; ++i) {
    const engine = new XQ.Engine();
    if (!engine.reset(fens[i])) {
      ++invalid;
      continue;
    }
    const expected = legalMoves(engine);
    const actual = zigLegal(fens[i]);
    if (actual === null || JSON.stringify(actual) !== JSON.stringify(expected)) {
      ++differences;
      if (differences <= 3) console.error(`legal difference at ${i}: ${fens[i]}`);
    }
    if ((i + 1) % 1000 === 0) console.log(`legal progress: ${i + 1}/${fens.length}`);
  }
  console.log(`book legal positions: ${fens.length}, invalid: ${invalid}, differences: ${differences}`);

  const summary = { positions: fens.length, invalid, differences, search: null };
  if (searchLimit > 0) {
    const stride = Math.max(1, Math.floor(fens.length / searchLimit));
    const selected = [];
    for (let i = 0; i < fens.length && selected.length < searchLimit; i += stride) selected.push(fens[i]);
    const original = new UcciClient();
    await original.init();
    let agreements = 0;
    let originalLegal = 0;
    let zigLegal = 0;
    let originalNoMove = 0;
    const rows = [];
    try {
      for (let i = 0; i < selected.length; ++i) {
        const fen = selected[i];
        const originalMove = await original.bestMove(fen, depth);
        const zig = zigSearch(fen);
        const originalOk = isLegal(fen, originalMove);
        const zigOk = isLegal(fen, zig.best);
        if (!originalMove) ++originalNoMove;
        if (originalOk) ++originalLegal;
        if (zigOk) ++zigLegal;
        if (originalMove && originalMove === zig.best) ++agreements;
        rows.push({ fen, originalMove, zig, originalLegal: originalOk, zigLegal: zigOk });
        if ((i + 1) % 100 === 0) console.log(`search progress: ${i + 1}/${selected.length}`);
      }
    } finally {
      await original.close();
    }
    summary.search = { depth, selected: selected.length, agreements, originalLegal, zigLegal, originalNoMove, rows };
    console.log(`book search: depth=${depth}, positions=${selected.length}, agreements=${agreements}, originalLegal=${originalLegal}, zigLegal=${zigLegal}, originalNoMove=${originalNoMove}`);
  }
  fs.writeFileSync(outputPath, JSON.stringify(summary, null, 2));
  if (invalid || differences) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
