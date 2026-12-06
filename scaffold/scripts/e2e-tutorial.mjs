/* 只截教程面板：点「帮助」→「教程：Copper」，再切到 TSX 对照。 */

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '9336';
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', '..', '.shots', 'copper');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page' && /tauri\.localhost/.test(t.url)) ?? list[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
}
async function shot(name) {
  await send('Page.bringToFront');
  await sleep(400);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) { await writeFile(path.join(outDir, name), Buffer.from(r.result.data, 'base64')); console.log('  截图', name); }
  else console.log('  截图失败', name);
}

await mkdir(outDir, { recursive: true });

/* 重启后停在欢迎页：从「最近工程」第一条进去，省掉文件夹对话框 */
if (await evaluate(`!!document.querySelector('.welcome')`)) {
  console.log('  在欢迎页，打开最近工程');
  await evaluate(`(() => { const r = document.querySelector('.wl-recent-item'); if (r) { r.click(); return 1; } return 0; })()`);
  await sleep(4000);
}

console.log(await evaluate(`(() => {
  const roots = [...document.querySelectorAll('.mb-root')];
  const help = roots.find(r => r.querySelector('.mb-title')?.textContent.trim() === '帮助');
  if (!help) return 'no-menu';
  help.querySelector('.mb-title').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  return 'clicked';
})()`));
await sleep(500);
await shot('08-帮助菜单.png');

console.log(await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.mb-row')];
  const t = rows.find(r => r.textContent.includes('教程') && !r.textContent.includes('TSX') && !r.textContent.includes('当前'));
  if (!t) return 'no-row:' + rows.map(r=>r.textContent.trim()).join('|');
  t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  t.click();
  return 'ok';
})()`));
await sleep(700);
console.log(await evaluate(`(() => ({ open: !!document.querySelector('.tut'), title: document.querySelector('.tut-title')?.textContent ?? '', n: document.querySelectorAll('.tut-nav-item').length }))()`));
await shot('09-教程-Copper.png');

await evaluate(`(() => { const b = document.querySelectorAll('.tut-switch .chip')[0]; if (b) { b.click(); return 'ok'; } return 'no'; })()`);
await sleep(500);
await shot('10-教程-TSX.png');

ws.close();
console.log('done');
