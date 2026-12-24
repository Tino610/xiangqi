'use strict';
const fs = require('fs');
const path = require('path');
const XQ = require('../engine.js');

const wasmPath = path.join(__dirname, '..', 'build', 'eleeye.wasm');
const initialFen = XQ.INIT_FEN;
let seed = 0x51f15eed;
function random() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}
function legalMoves(engine) {
  const parsed = XQ.parseFen(engine.fen());
  const moves = [];
  for (let row = 0; row < 10; ++row) {
    for (let col = 0; col < 9; ++col) {
      const piece = parsed.board[row][col];
      if (!piece || XQ.sideOf(piece) !== parsed.side) continue;
      for (const [toRow, toCol] of XQ.legalMoves(parsed.board, row, col)) {
        moves.push(XQ.moveToStr([row, col], [toRow, toCol]));
      }
    }
  }
  return moves.sort();
}
function randomBoardFen() {
  const board = Array.from({ length: 10 }, () => Array(9).fill(null));
  const squares = [];
  for (let row = 0; row < 10; ++row) for (let col = 0; col < 9; ++col) squares.push([row, col]);
  for (let i = squares.length - 1; i > 0; --i) {
    const j = Math.floor(random() * (i + 1));
    [squares[i], squares[j]] = [squares[j], squares[i]];
  }
  board[squares[0][0]][squares[0][1]] = 'K';
  board[squares[1][0]][squares[1][1]] = 'k';
  const chars = ['A', 'B', 'N', 'R', 'C', 'P', 'a', 'b', 'n', 'r', 'c', 'p'];
  const count = 2 + Math.floor(random() * 25);
  for (let i = 2; i < count + 2; ++i) {
    const [row, col] = squares[i];
    board[row][col] = chars[Math.floor(random() * chars.length)];
  }
  return XQ.boardToFen(board, random() < 0.5 ? 'w' : 'b');
}

async function main() {
  const bytes = fs.readFileSync(wasmPath);
  const { instance } = await WebAssembly.instantiate(bytes, { env: { xq_search_progress() {} } });
  const api = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  function zigMoves(fen) {
    const input = encoder.encode(fen);
    api.eleeye_reset_allocator();
    const inputPtr = api.eleeye_alloc(input.length);
    const outputPtr = api.eleeye_alloc(2048);
    if (!inputPtr || !outputPtr) throw new Error('WASM allocation failed');
    new Uint8Array(api.memory.buffer, inputPtr, input.length).set(input);
    const count = api.eleeye_legal_moves(inputPtr, input.length, outputPtr, 2048);
    if (count < 0) throw new Error(`Zig rejected ${fen}: ${count}`);
    const text = decoder.decode(new Uint8Array(api.memory.buffer, outputPtr, count * 4));
    return (text.match(/.{4}/g) || []).sort();
  }

  const fens = [];
  const expected = [];
  for (let game = 0; game < 12; ++game) {
    const engine = new XQ.Engine();
    for (let ply = 0; ply < 30; ++ply) {
      const moves = legalMoves(engine);
      fens.push(engine.fen());
      expected.push(moves);
      if (!moves.length) break;
      const move = moves[Math.floor(random() * moves.length)];
      const result = engine.applyMove(move);
      if (!result.ok) throw new Error(`JS rejected ${move}: ${result.reason}`);
    }
  }
  for (let i = 0; i < 1200; ++i) {
    const fen = randomBoardFen();
    const engine = new XQ.Engine();
    if (!engine.reset(fen)) throw new Error(`invalid generated FEN: ${fen}`);
    fens.push(fen);
    expected.push(legalMoves(engine));
  }

  let differences = 0;
  for (let i = 0; i < fens.length; ++i) {
    const actual = zigMoves(fens[i]);
    if (JSON.stringify(actual) !== JSON.stringify(expected[i])) {
      ++differences;
      if (differences <= 5) {
        console.error(`difference at ${i}: ${fens[i]}`);
        console.error(`  JS: ${expected[i].join(' ')}`);
        console.error(`  Zig: ${actual.join(' ')}`);
      }
    }
  }
  console.log(`Zig differential positions: ${fens.length}, differences: ${differences}`);
  if (differences) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
