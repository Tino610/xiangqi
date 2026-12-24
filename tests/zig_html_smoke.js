'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const XQ = require('../engine.js');

async function main() {
  const htmlPath = path.join(__dirname, '..', 'dist', 'xiangqi.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (/<script src="(?:engine|net)\.js"/.test(html)) {
    throw new Error('dist HTML still has external engine/net scripts');
  }
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  if (scripts.length < 4) throw new Error('dist HTML does not contain engine/net/Zig/main scripts');
  const context = vm.createContext({
    console, TextEncoder, TextDecoder, WebAssembly, Uint8Array, DataView,
    Array, Object, String, Error, Promise, setTimeout, clearTimeout,
  });
  for (let i = 0; i < 3; ++i) vm.runInContext(scripts[i], context, { filename: `dist-script-${i}.js` });
  const ready = await context.XQZig.ready;
  if (!ready || context.XQZig.error) throw new Error(`Zig initialization failed: ${context.XQZig.error}`);
  const fen = XQ.INIT_FEN;
  const moves = context.XQZig.legalMoves(fen);
  if (moves.length !== 44) throw new Error(`expected 44 initial moves, got ${moves.length}`);
  const result = context.XQZig.search(fen, 2, 100000);
  if (!result.hasBestMove || result.pv.length === 0) throw new Error('Zig search returned no PV');
  const engine = new XQ.Engine();
  for (const move of result.pv) {
    if (!engine.applyMove(move).ok) throw new Error(`Zig PV move rejected by JS: ${move}`);
  }
  const rootResult = context.XQZig.searchRoot(fen, 2, 100000);
  if (!rootResult.rootMoves.length) throw new Error('Zig root search returned no candidates');
  for (let i = 0; i < rootResult.rootMoves.length; ++i) {
    const root = rootResult.rootMoves[i];
    if (i > 0 && rootResult.rootMoves[i - 1].score < root.score) throw new Error('Zig root candidates are not sorted');
    const candidateEngine = new XQ.Engine();
    if (!candidateEngine.applyMove(root.mv).ok) throw new Error(`Zig root move rejected by JS: ${root.mv}`);
  }
  if (rootResult.rootMoves[0].mv !== result.pv[0]) throw new Error('Zig root best move differs from regular search');
  console.log(`Zig HTML smoke: passed (${moves.length} moves, ${result.pv.length}-ply PV, ${rootResult.rootMoves.length} root candidates)`);
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
