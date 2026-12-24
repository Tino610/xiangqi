'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const XQ = require('../engine.js');

const root = path.join(__dirname, '..');
const originalPath = path.join(root, 'build', 'eleeye-original');
const wasmPath = process.env.WASM_PATH ? path.resolve(process.env.WASM_PATH) : path.join(root, 'build', 'eleeye.wasm');
const depth = Number(process.argv[2] || 2);
const maxPlies = Number(process.argv[3] || 60);
const originalSide = process.argv[4] || 'r';

function originalToJs(move) {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(move)) return null;
  return move[0] + String(9 - Number(move[1])) + move[2] + String(9 - Number(move[3]));
}

class UcciClient {
  constructor() {
    this.child = spawn(originalPath, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.buffer = '';
    this.waiters = [];
    this.child.stdout.on('data', (chunk) => this.onData(chunk.toString()));
    this.child.stderr.on('data', () => {});
  }
  onData(text) {
    this.buffer += text;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      for (let i = this.waiters.length - 1; i >= 0; --i) {
        if (this.waiters[i].regex.test(line)) {
          const waiter = this.waiters[i];
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(line);
        }
      }
    }
  }
  waitFor(regex, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const waiter = { regex, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(new Error(`UCCI timeout: ${regex}`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  send(line) { this.child.stdin.write(line + '\n'); }
  async init() {
    const ready = this.waitFor(/^ucciok$/);
    this.send('ucci');
    await ready;
    this.send('setoption usebook false');
    const readyOk = this.waitFor(/^readyok$/);
    this.send('isready');
    await readyOk;
  }
  async bestMove(fen, searchDepth) {
    const response = this.waitFor(/^(bestmove|nobestmove)\b/);
    this.send(`position fen ${fen}`);
    this.send(`go depth ${searchDepth}`);
    const line = await response;
    if (line.startsWith('nobestmove')) return null;
    return originalToJs(line.split(/\s+/)[1]);
  }
  async close() {
    this.send('quit');
    await new Promise((resolve) => this.child.once('exit', resolve));
  }
}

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
  const engine = new XQ.Engine();
  const original = new UcciClient();
  await original.init();
  let error = null;
  try {
    for (let ply = 0; ply < maxPlies && !engine.gameOver; ++ply) {
      const isOriginal = engine.turn === originalSide;
      const move = isOriginal ? await original.bestMove(engine.fen(), depth) : zigMove(engine);
      if (!move || !engine.applyMove(move).ok) {
        error = `illegal or missing move at ply ${ply}: ${move}`;
        break;
      }
    }
  } finally {
    await original.close();
  }
  if (error) throw new Error(error);
  const result = engine.gameOver ? engine.result : 'move-limit';
  console.log(JSON.stringify({ variant: wasmPath, depth, originalSide, result, plies: engine.moves.length, fen: engine.fen() }));
}
module.exports = { UcciClient, originalToJs };
if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
  });
}
