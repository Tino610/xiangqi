import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasmPath = path.join(root, 'build', 'eleeye.wasm');
const workerPath = path.join(root, 'ai_worker.js');
const outputPath = path.join(root, 'dist', 'xiangqi.html');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function minifyJs(source, name) {
  try {
    return run('terser', ['--compress', '--mangle', '--format', 'comments=false'], { input: source });
  } catch (error) {
    throw new Error(`Unable to minify ${name}: ${error.message}`);
  }
}

// Protect script/style bodies while removing markup whitespace and comments.
function minifyHtml(source) {
  const blocks = [];
  const protectedSource = source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (block) => {
    blocks.push(block);
    return `___ELEEYE_BLOCK_${blocks.length - 1}___`;
  });
  let result = protectedSource
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><');
  for (let i = 0; i < blocks.length; ++i) {
    result = result.split(`___ELEEYE_BLOCK_${i}___`).join(blocks[i]);
  }
  return result;
}

const zigArgs = [
  'build-exe', 'zig/wasm_api.zig',
  '-target', 'wasm32-freestanding',
  '-O', 'ReleaseSmall',
  '-fno-entry', '--export-memory',
  '--export=eleeye_version',
  '--export=eleeye_reset_allocator',
  '--export=eleeye_alloc',
  '--export=eleeye_legal_moves',
  '--export=eleeye_evaluate',
  '--export=eleeye_search',
  '--export=eleeye_search_history',
  '--export=eleeye_search_detailed',
  '--export=eleeye_search_history_detailed',
  '--export=eleeye_search_root',
  '--export=eleeye_search_history_root',
  `-femit-bin=${wasmPath}`,
];
fs.mkdirSync(path.dirname(wasmPath), { recursive: true });
run('zig', zigArgs, { stdio: 'inherit' });

const wasmBase64 = fs.readFileSync(wasmPath).toString('base64');
const workerSource = minifyJs(fs.readFileSync(workerPath, 'utf8'), 'AI worker');
const engineJs = fs.readFileSync(path.join(root, 'engine.js'), 'utf8');
const netJs = fs.readFileSync(path.join(root, 'net.js'), 'utf8');
const sourceHtml = fs.readFileSync(path.join(root, 'xiangqi.html'), 'utf8');
const mainMatch = sourceHtml.match(/<script>([\s\S]*?)<\/script>/);
if (!mainMatch) throw new Error('Could not find the main inline script in xiangqi.html');

const loader = String.raw`(function () {
  var wasm = null;
  var api = { ready: null, legalMoves: null, search: null, searchRoot: null, evaluate: null, error: null, version: 0, workerSource: __AI_WORKER_SOURCE__, wasmBase64: '__WASM_BASE64__' };
  globalThis.XQZig = api;
  function decodeBase64(text) {
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var bytes = [];
    var accumulator = 0;
    var bits = 0;
    for (var i = 0; i < text.length; ++i) {
      var value = alphabet.indexOf(text[i]);
      if (value < 0) {
        if (text[i] === '=') break;
        continue;
      }
      accumulator = (accumulator << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((accumulator >> bits) & 255);
        accumulator &= (1 << bits) - 1;
      }
    }
    return new Uint8Array(bytes);
  }
  function withBuffers(input, outputSize, callback) {
    wasm.eleeye_reset_allocator();
    var inputPtr = wasm.eleeye_alloc(input.length);
    var outputPtr = wasm.eleeye_alloc(outputSize);
    if (!inputPtr || !outputPtr) throw new Error('Zig arena allocation failed');
    new Uint8Array(wasm.memory.buffer, inputPtr, input.length).set(input);
    var status = callback(inputPtr, outputPtr);
    var output = new Uint8Array(wasm.memory.buffer, outputPtr, outputSize).slice();
    return { status: status, output: output };
  }
  api.legalMoves = function (fen) {
    if (!wasm) throw new Error('Zig engine is not ready');
    var input = new TextEncoder().encode(String(fen));
    var call = withBuffers(input, 2048, function (inputPtr, outputPtr) {
      return wasm.eleeye_legal_moves(inputPtr, input.length, outputPtr, 2048);
    });
    if (call.status < 0) throw new Error('Zig rejected FEN: ' + call.status);
    var text = new TextDecoder().decode(call.output.subarray(0, call.status * 4));
    return text.match(/.{4}/g) || [];
  };
  api.evaluate = function (fen) {
    if (!wasm) throw new Error('Zig engine is not ready');
    var input = new TextEncoder().encode(String(fen));
    wasm.eleeye_reset_allocator();
    var inputPtr = wasm.eleeye_alloc(input.length);
    if (!inputPtr) throw new Error('Zig arena allocation failed');
    new Uint8Array(wasm.memory.buffer, inputPtr, input.length).set(input);
    return wasm.eleeye_evaluate(inputPtr, input.length);
  };
  api.search = function (fen, depth, nodes, history) {
    if (!wasm) throw new Error('Zig engine is not ready');
    var useHistory = !!(history && wasm.eleeye_search_history);
    var input;
    if (useHistory) {
      input = new TextEncoder().encode(history.startFen + '\n' + (history.moves || []).join('\n'));
    } else {
      input = new TextEncoder().encode(String(fen));
    }
    var actualDepth = depth === undefined ? 4 : depth;
    var actualNodes = nodes === undefined ? 1000000 : nodes;
    var call = withBuffers(input, 2048, function (inputPtr, outputPtr) {
      if (useHistory) return wasm.eleeye_search_history(inputPtr, input.length, actualDepth, actualNodes, outputPtr, 2048);
      return wasm.eleeye_search(inputPtr, input.length, actualDepth, actualNodes, outputPtr, 2048);
    });
    if (call.status !== 0) throw new Error('Zig search failed: ' + call.status);
    var view = new DataView(call.output.buffer, call.output.byteOffset, call.output.byteLength);
    var pvLength = view.getUint16(14, true);
    var text = new TextDecoder().decode(call.output.subarray(16, 16 + pvLength * 4));
    return {
      score: view.getInt32(0, true),
      depth: view.getUint32(4, true),
      nodes: view.getUint32(8, true),
      hasBestMove: !!view.getUint8(12),
      completed: !!view.getUint8(13),
      pv: text.match(/.{4}/g) || []
    };
  };
  api.searchRoot = function (fen, depth, nodes, history) {
    if (!wasm) throw new Error('Zig engine is not ready');
    var useHistory = !!(history && wasm.eleeye_search_history_root);
    var input;
    if (useHistory) {
      input = new TextEncoder().encode(history.startFen + '\n' + (history.moves || []).join('\n'));
    } else {
      input = new TextEncoder().encode(String(fen));
    }
    var actualDepth = depth === undefined ? 4 : depth;
    var actualNodes = nodes === undefined ? 1000000 : nodes;
    var call = withBuffers(input, 2048, function (inputPtr, outputPtr) {
      if (useHistory) return wasm.eleeye_search_history_root(inputPtr, input.length, actualDepth, actualNodes, outputPtr, 2048);
      return wasm.eleeye_search_root(inputPtr, input.length, actualDepth, actualNodes, outputPtr, 2048);
    });
    if (call.status !== 0) throw new Error('Zig root search failed: ' + call.status);
    var view = new DataView(call.output.buffer, call.output.byteOffset, call.output.byteLength);
    var rootLength = view.getUint16(14, true);
    var flags = view.getUint16(16, true);
    var version = view.getUint16(18, true);
    var required = view.getUint32(20, true);
    if (version !== 1 || required > call.output.length || rootLength > 16) throw new Error('invalid root search response');
    var rootMoves = [];
    var offset = 24;
    for (var i = 0; i < rootLength; ++i) {
      rootMoves.push({
        score: view.getInt32(offset, true),
        mv: new TextDecoder().decode(call.output.subarray(offset + 4, offset + 8))
      });
      offset += 8;
    }
    return {
      score: view.getInt32(0, true),
      depth: view.getUint32(4, true),
      nodes: view.getUint32(8, true),
      hasBestMove: !!view.getUint8(12),
      completed: !!view.getUint8(13),
      rootTruncated: !!(flags & 1),
      rootMoves: rootMoves
    };
  };
  api.ready = (async function () {
    try {
      var bytes = decodeBase64('__WASM_BASE64__');
      var instantiated = await WebAssembly.instantiate(bytes, { env: { xq_search_progress: function () {} } });
      wasm = instantiated.instance.exports;
      api.version = wasm.eleeye_version();
      return true;
    } catch (error) {
      api.error = String(error);
      return false;
    }
  })();
})();`;

const loaderWithAssets = loader
  .split('__WASM_BASE64__').join(wasmBase64)
  .replace('__AI_WORKER_SOURCE__', JSON.stringify(workerSource));
const loaderJs = minifyJs(loaderWithAssets, 'Zig loader');
const engineMin = minifyJs(engineJs, 'engine.js');
const netMin = minifyJs(netJs, 'net.js');
const mainMin = minifyJs(mainMatch[1], 'xiangqi.html inline script');
let html = minifyHtml(sourceHtml);
html = html.replace('<script src="engine.js"></script>', () => `<script>${engineMin}</script>`);
html = html.replace('<script src="net.js"></script>', () => `<script>${netMin}</script>`);
html = html.replace(mainMatch[0], () => `<script>${loaderJs}</script>\n<script>${mainMin}</script>`);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, html);
console.log(`Built ${outputPath}`);
console.log(`WASM: ${fs.statSync(wasmPath).size} bytes; HTML: ${fs.statSync(outputPath).size} bytes`);
