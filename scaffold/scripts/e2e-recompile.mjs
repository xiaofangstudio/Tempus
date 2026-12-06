/* 触发一次重新编译并截几帧：node scripts/e2e-recompile.mjs 9336 40 120 */

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '9336';
const frames = (process.argv.slice(3).length ? process.argv.slice(3) : ['60']).map(Number);
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', '..', '.shots', 'copper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page' && /tauri\.localhost/.test(t.url)) ?? list[0];
if (!page) throw new Error('没找到 Tempus 页面');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});

function send(method, params = {}) {
  return new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description ?? ''));
  return r.result?.result?.value;
}

await mkdir(outDir, { recursive: true });

const closed = await evaluate(`(() => {
  const x = document.querySelector('.tut .tut-head .icon-btn');
  if (x) { x.click(); return 'closed'; }
  return 'none';
})()`);
await sleep(400);

const re = await evaluate(`(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true }));
  return 'sent';
})()`);
console.log('重编译', re, closed);
await sleep(5000);

// 播放中截图会漂帧：先停住
const paused = await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.title || '').includes('播放/暂停'));
  if (!b) return 'no-btn';
  if (b.className.includes('active')) { b.click(); return 'paused'; }
  return 'already-paused';
})()`);
console.log('暂停', paused);

const status = await evaluate(`document.querySelector('.sb-right')?.textContent ?? ''`);
console.log('状态', status);

for (const f of frames) {
  await evaluate(`(() => {
    if (typeof window.__appSeek === 'function') { window.__appSeek(${f}); return 'app'; }
    const list = [...document.querySelectorAll('iframe')];
    for (const el of list) {
      const w = el.contentWindow;
      if (w && typeof w.__seek === 'function') { w.__seek(${f}); return 'iframe'; }
    }
    return 'no-seek';
  })()`);
  await sleep(2400);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) {
    await writeFile(path.join(outDir, `3d-${String(f).padStart(3, '0')}.png`), Buffer.from(r.result.data, 'base64'));
    console.log('  帧', f);
  }
}

ws.close();
console.log('done');
