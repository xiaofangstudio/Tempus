/* 把预览定格到指定帧并截图，用来验收画面本身。
 * 用法：node scripts/e2e-frames.mjs 9336 20 90 200 */

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '9336';
const frames = (process.argv.slice(3).length ? process.argv.slice(3) : ['20', '90', '200']).map(Number);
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

/* 先关掉教程之类的弹窗，不然挡着预览 */
await evaluate(`(() => {
  const x = document.querySelector('.tut .tut-head .icon-btn');
  if (x) { x.click(); return 'closed'; }
  const mask = document.querySelector('.modal-mask');
  if (mask) { mask.click(); return 'mask'; }
  return 'none';
})()`);
await sleep(500);

const probe = await evaluate(`(() => {
  const f = [...document.querySelectorAll('iframe')];
  return { count: f.length, hasSeek: f.map(x => !!(x.contentWindow && x.contentWindow.__seek)) };
})()`);
console.log('iframe', JSON.stringify(probe));

for (const f of frames) {
  const ok = await evaluate(`(() => {
    const list = [...document.querySelectorAll('iframe')];
    for (const el of list) {
      const w = el.contentWindow;
      if (w && typeof w.__seek === 'function') { w.__seek(${f}); return 'ok'; }
    }
    return 'no-seek';
  })()`);
  await sleep(700);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data;
  if (data) {
    await writeFile(path.join(outDir, `frame-${String(f).padStart(3, '0')}.png`), Buffer.from(data, 'base64'));
    console.log('  帧', f, ok);
  } else {
    console.log('  截图失败', f);
  }
}

ws.close();
console.log('done');
