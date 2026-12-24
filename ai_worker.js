'use strict';

/* The build injects the WASM payload at runtime. Keeping this file standalone
 * lets the generated single-file HTML create a Blob worker without WASI. */
let wasm = null;
let initError = null;
let activeRequestId = 0;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeBase64(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = [];
  let accumulator = 0;
  let bits = 0;
  for (let i = 0; i < text.length; ++i) {
    const value = alphabet.indexOf(text[i]);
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

function readMove(output, offset) {
  return decoder.decode(output.subarray(offset, offset + 4));
}

function parseDetailed(output) {
  if (output.length < 24) throw new Error('short detailed search response');
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  const pvLength = view.getUint16(14, true);
  const traceLength = view.getUint16(16, true);
  const version = view.getUint16(18, true);
  const required = 24 + pvLength * 4 + traceLength * 20;
  if (version !== 1 || required > output.length) throw new Error('invalid detailed search response');
  const pvText = decoder.decode(output.subarray(24, 24 + pvLength * 4));
  const trace = [];
  let offset = 24 + pvLength * 4;
  for (let i = 0; i < traceLength; ++i) {
    const hasBestMove = !!view.getUint8(offset + 16);
    trace.push({
      depth: view.getUint32(offset, true),
      score: view.getInt32(offset + 4, true),
      nodes: view.getUint32(offset + 8, true),
      hasBestMove,
      bestMove: hasBestMove ? readMove(output, offset + 12) : null,
    });
    offset += 20;
  }
  return {
    score: view.getInt32(0, true),
    depth: view.getUint32(4, true),
    nodes: view.getUint32(8, true),
    hasBestMove: !!view.getUint8(12),
    completed: !!view.getUint8(13),
    pv: pvText.match(/.{4}/g) || [],
    trace,
  };
}

function searchDetailed(fen, depth, nodes, history) {
  if (!wasm) throw new Error('Zig engine is not ready');
  const useHistory = !!(history && wasm.eleeye_search_history_detailed);
  const input = useHistory
    ? encoder.encode(history.startFen + '\n' + (history.moves || []).join('\n'))
    : encoder.encode(String(fen));
  const outputSize = 8192;
  wasm.eleeye_reset_allocator();
  const inputPtr = wasm.eleeye_alloc(input.length);
  const outputPtr = wasm.eleeye_alloc(outputSize);
  if (!inputPtr || !outputPtr) throw new Error('Zig arena allocation failed');
  new Uint8Array(wasm.memory.buffer, inputPtr, input.length).set(input);
  const status = useHistory
    ? wasm.eleeye_search_history_detailed(inputPtr, input.length, depth, nodes, outputPtr, outputSize)
    : wasm.eleeye_search_detailed(inputPtr, input.length, depth, nodes, outputPtr, outputSize);
  const output = new Uint8Array(wasm.memory.buffer, outputPtr, outputSize).slice();
  if (status !== 0) throw new Error('Zig detailed search failed: ' + status);
  return parseDetailed(output);
}

function parseRoot(output) {
  if (output.length < 24) throw new Error('short root search response');
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  const rootLength = view.getUint16(14, true);
  const flags = view.getUint16(16, true);
  const version = view.getUint16(18, true);
  const required = view.getUint32(20, true);
  if (version !== 1 || required > output.length || rootLength > 16) {
    throw new Error('invalid root search response');
  }
  const rootMoves = [];
  let offset = 24;
  for (let i = 0; i < rootLength; ++i) {
    rootMoves.push({ score: view.getInt32(offset, true), mv: readMove(output, offset + 4) });
    offset += 8;
  }
  return {
    score: view.getInt32(0, true),
    depth: view.getUint32(4, true),
    nodes: view.getUint32(8, true),
    hasBestMove: !!view.getUint8(12),
    completed: !!view.getUint8(13),
    rootTruncated: !!(flags & 1),
    rootMoves,
  };
}

function searchRoot(fen, depth, nodes, history) {
  if (!wasm) throw new Error('Zig engine is not ready');
  const useHistory = !!(history && wasm.eleeye_search_history_root);
  const input = useHistory
    ? encoder.encode(history.startFen + '\n' + (history.moves || []).join('\n'))
    : encoder.encode(String(fen));
  const outputSize = 2048;
  wasm.eleeye_reset_allocator();
  const inputPtr = wasm.eleeye_alloc(input.length);
  const outputPtr = wasm.eleeye_alloc(outputSize);
  if (!inputPtr || !outputPtr) throw new Error('Zig arena allocation failed');
  new Uint8Array(wasm.memory.buffer, inputPtr, input.length).set(input);
  const status = useHistory
    ? wasm.eleeye_search_history_root(inputPtr, input.length, depth, nodes, outputPtr, outputSize)
    : wasm.eleeye_search_root(inputPtr, input.length, depth, nodes, outputPtr, outputSize);
  const output = new Uint8Array(wasm.memory.buffer, outputPtr, outputSize).slice();
  if (status !== 0) throw new Error('Zig root search failed: ' + status);
  return parseRoot(output);
}

function reportProgress(depth, score, nodes, hasBest, fromRow, fromCol, toRow, toCol) {
  const bestMove = hasBest
    ? String.fromCharCode(97 + fromCol) + fromRow + String.fromCharCode(97 + toCol) + toRow
    : null;
  self.postMessage({
    type: 'progress',
    requestId: activeRequestId,
    entry: { depth, score, nodes, hasBestMove: !!hasBest, bestMove },
  });
}

async function init() {
  try {
    const bytes = decodeBase64('__AI_WORKER_WASM_BASE64__');
    const instantiated = await WebAssembly.instantiate(bytes, {
      env: { xq_search_progress: reportProgress },
    });
    wasm = instantiated.instance.exports;
  } catch (error) {
    initError = error;
  }
}

const ready = init();

self.onmessage = async function (event) {
  const message = event.data || {};
  if (message.type !== 'search' && message.type !== 'searchRoot') return;
  const requestId = message.requestId;
  try {
    await ready;
    if (initError) throw initError;
    activeRequestId = requestId;
    const result = message.type === 'searchRoot'
      ? searchRoot(message.fen, message.depth, message.nodes, message.history)
      : searchDetailed(message.fen, message.depth, message.nodes, message.history);
    self.postMessage({ type: 'result', requestId, result });
  } catch (error) {
    self.postMessage({
      type: 'error',
      requestId,
      error: String((error && error.message) || error),
    });
  }
};
