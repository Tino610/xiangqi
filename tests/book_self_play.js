'use strict';
const fs = require('fs');
const path = require('path');
const XQ = require('../engine.js');
const { UcciClient } = require('./self_play_compare.js');

const root = path.join(__dirname, '..');
const fens = fs.readFileSync(process.env.BOOK_FENS || path.join(root, 'build', 'book_fens.txt'), 'utf8').trim().split('\n').filter(Boolean);
const wasmPath = process.env.WASM_PATH ? path.resolve(process.env.WASM_PATH) : path.join(root, 'build', 'eleeye.wasm');
const games = Number(process.env.GAMES || 20);
const maxPlies = Number(process.env.MAX_PLIES || 80);
const depth = Number(process.env.DEPTH || 2);
const outputPath = process.env.COMPARE_OUT ? path.resolve(process.env.COMPARE_OUT) : path.join(root, 'build', 'book_self_play.json');

async function main() {
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), { env: { xq_search_progress() {} } });
  const api = instance.exports;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  function zigMove(engine) {
    const useHistory = typeof api.eleeye_search_history === 'function';
    const input = encoder.encode(useHistory ? engine.startFen + '\n' + engine.moves.map((record) => record.mv).join('\n') : engine.fen());
    api.eleeye_reset_allocator();
    const inputPtr = api.eleeye_alloc(input.length);
    const outputPtr = api.eleeye_alloc(2048);
    new Uint8Array(api.memory.buffer, inputPtr, input.length).set(input);
    const status = useHistory ? api.eleeye_search_history(inputPtr, input.length, depth, 1000000, outputPtr, 2048) : api.eleeye_search(inputPtr, input.length, depth, 1000000, outputPtr, 2048);
    if (status !== 0) throw new Error(`Zig search failed: ${status}`);
    const bytes = new Uint8Array(api.memory.buffer, outputPtr, 2048);
    const view = new DataView(api.memory.buffer, outputPtr, 2048);
    const length = view.getUint16(14, true);
    const text = decoder.decode(bytes.slice(16, 16 + length * 4));
    return text.match(/.{4}/g)?.[0] || null;
  }
  const original = new UcciClient();
  await original.init();
  const rows = [];
  const summary = { variant: wasmPath, depth, games, maxPlies, zigWins: 0, originalWins: 0, draws: 0, limits: 0, errors: 0 };
  try {
    for (let game = 0; game < games; ++game) {
      const fen = fens[Math.floor((game + 0.5) * fens.length / games)];
      const originalSide = game % 2 === 0 ? 'r' : 'b';
      const engine = new XQ.Engine();
      if (!engine.reset(fen)) throw new Error(`invalid start FEN: ${fen}`);
      let error = null;
      for (let ply = 0; ply < maxPlies && !engine.gameOver; ++ply) {
        const move = engine.turn === originalSide ? await original.bestMove(engine.fen(), depth) : zigMove(engine);
        if (!move || !engine.applyMove(move).ok) {
          error = `illegal move at ply ${ply}: ${move}`;
          break;
        }
      }
      if (error) ++summary.errors;
      const result = error ? 'error' : engine.gameOver ? engine.result : 'move-limit';
      if (!error) {
        if (result === '1/2-1/2') ++summary.draws;
        else if (result === 'move-limit') ++summary.limits;
        else {
          const winner = result === '1-0' ? 'r' : 'b';
          if (winner === originalSide) ++summary.originalWins;
          else ++summary.zigWins;
        }
      }
      rows.push({ game, startFen: fen, originalSide, result, endKind: engine.endKind, plies: engine.moves.length, error, moves: engine.moves.map((record) => record.mv) });
      console.log(`${game + 1}/${games}: ${result}, plies=${engine.moves.length}, originalSide=${originalSide}`);
    }
  } finally {
    await original.close();
  }
  fs.writeFileSync(outputPath, JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary));
  if (summary.errors) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
