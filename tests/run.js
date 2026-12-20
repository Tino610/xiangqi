#!/usr/bin/env node
/* 象棋游戏测试运行器
 *
 * 在 Node 的 vm 沙箱中原样执行 xiangqi.html 内嵌的 <script>，
 * 配合最小 DOM 桩运行 cases.js 中的全部用例。无需浏览器、无需第三方依赖。
 *
 * 用法:   node tests/run.js
 * 退出码: 0 全部通过；1 任一用例失败或发生运行时错误（可直接用于 CI）。
 */
"use strict";
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const htmlPath = path.join(__dirname, '..', 'xiangqi.html');
const casesPath = path.join(__dirname, 'cases.js');

const html = fs.readFileSync(htmlPath, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到内嵌 <script>:', htmlPath); process.exit(1); }
const gameJs = m[1];
const engineJs = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
const netJs = fs.readFileSync(path.join(__dirname, '..', 'net.js'), 'utf8');
const cases = fs.readFileSync(casesPath, 'utf8');

/* ---------------- 最小 DOM 桩 ---------------- */
function makeEl(id) {
  const el = {
    id, style: {}, children: [], _cls: new Set(),
    textContent: '', innerHTML: '', value: '1000', disabled: false, files: [],
    scrollTop: 0, scrollHeight: 0, onclick: null, onchange: null,
    appendChild(ch) { el.children.push(ch); return ch; },
    remove() { el._removed = true; },
    setAttribute() {}, click() {}, addEventListener() {},
    querySelectorAll() { return []; },
  };
  el.classList = {
    add(...c) { c.forEach(x => el._cls.add(x)); },
    remove(...c) { c.forEach(x => el._cls.delete(x)); },
    toggle(c, f) { if (f === undefined) f = !el._cls.has(c); if (f) el._cls.add(c); else el._cls.delete(c); return f; },
    contains(c) { return el._cls.has(c); },
  };
  Object.defineProperty(el, 'className', {
    get() { return [...el._cls].join(' '); },
    set(v) { el._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  return el;
}

const els = {};          // getElementById 缓存
const store = {};        // localStorage 内存后端
const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  Math, Date, JSON, parseInt, parseFloat, Number, String, Boolean, Array, Object, Set, Map, isNaN,
  document: {
    getElementById(id) { return els[id] || (els[id] = makeEl(id)); },
    createElement(tag) { return makeEl('<' + tag + '>'); },
    addEventListener() {},
    body: makeEl('body'),
    documentElement: { clientWidth: 1200 },   // 默认宽屏；用例中可改写以测试响应式
  },
  window: { addEventListener() {} },          // 无 AudioContext：音效路径安全降级
  /* http 页面桩：服务器中转（非 P2P）同源 /ws 地址推导依赖 location；
     onFileProtocol() 对 http: 与缺省（file:）均判 false，不影响旧用例 */
  location: { protocol: 'http:', host: '127.0.0.1:8000' },
  localStorage: {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  },
  __store: store,        // 供用例直接读写存档
  __alerts: [],          // 供用例断言 alert 内容
  __blobs: [],           // 供用例断言导出文件内容
};
sandbox.alert = msg => { sandbox.__alerts.push(String(msg)); };
sandbox.confirm = () => true;
/* FileReader 桩：readAsText 同步把 file._text 填入 result 并回调 onload，
   供用例模拟"选择文件 → 解析棋谱"的完整导入链路 */
sandbox.FileReader = function () {
  this.result = undefined;
  this.readAsText = (f) => {
    this.result = f && f._text;
    if (this.onload) this.onload();
  };
};
sandbox.Blob = function (parts) { sandbox.__blobs.push(parts ? parts[0] : ''); };
sandbox.URL = { createObjectURL: () => 'blob:test', revokeObjectURL() {} };

vm.createContext(sandbox);
/* 游戏脚本与用例拼接到同一编译单元：用例与游戏代码共享词法作用域，
   可直接访问 board/turn/doMove 等 let/const 绑定 */
try {
  vm.runInContext(engineJs + '\n;' + netJs + '\n;' + gameJs + '\n;' + cases, sandbox, { filename: 'xiangqi.js' });
} catch (e) {
  if (e && e.message === '存在失败用例') {
    process.exitCode = 1;
  } else {
    console.log('RUNTIME ERROR:', (e && e.stack) || e);
    process.exitCode = 1;
  }
}

/* ---- engine.js / net.js 单元测试（Node 直接 require 的独立文件） ---- */
const { spawnSync } = require('child_process');
for (const t of ['engine.test.js', 'net.test.js', 'ws-relay.test.js', 'relay.test.js']) {
  console.log(`\n===== tests/${t} =====`);
  const r = spawnSync(process.execPath, [path.join(__dirname, t)], { stdio: 'inherit' });
  if (r.status !== 0) process.exitCode = 1;
}
