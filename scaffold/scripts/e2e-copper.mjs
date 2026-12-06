/* Copper 通道的端到端验收：真窗口里走一遍「新建 → 选 Copper → 创建 → 预览 → 教程」，
 * 每一步截图存到 .shots/copper/。用法：node scripts/e2e-copper.mjs [port] */

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '9336';
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', '..', '.shots', 'copper');
const projDir = path.join(here, '..', '..', '.shots', 'proj').replace(/\\/g, '/');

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
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + JSON.stringify(r.result.exceptionDetails.exception?.description ?? ''));
  return r.result?.result?.value;
}

async function shot(name) {
  await send('Page.bringToFront');
  await sleep(450);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data;
  if (!data) {
    console.log('  截图失败', name, JSON.stringify(r).slice(0, 200));
    return;
  }
  await writeFile(path.join(outDir, name), Buffer.from(data, 'base64'));
  console.log('  截图', name);
}

await mkdir(outDir, { recursive: true });

/* 1. 每次跑之前先确保存项目录 —— 新建对话框自己不会弹文件夹选择器 */
await evaluate(`localStorage.setItem('tempus.newProjectDir', ${JSON.stringify(projDir)}); 1`);
await evaluate('location.reload(); 1');
await sleep(2600);

/* 2. 欢迎页 */
await evaluate(`document.querySelector('.welcome') ? 1 : 0`);
await shot('01-欢迎页.png');

/* 3. 打开新建对话框 */
await evaluate(`document.querySelector('.wl-act.primary').click(); 1`);
await sleep(700);
await shot('02-新建-默认TSX.png');

/* 4. 切到 Copper */
await evaluate(`(() => { const b = [...document.querySelectorAll('.npd-lang-btn')]; const t = b[1]; if (!t) return 'no-btn'; t.click(); return 'ok'; })()`);
await sleep(600);
await shot('03-新建-选Copper.png');

/* 5. 选标准工程（第二张卡） */
await evaluate(`(() => { const c = [...document.querySelectorAll('.npd-tpl')]; if (c[1]) { c[1].click(); return 'ok'; } return 'no-card'; })()`);
await sleep(350);
await shot('04-新建-标准模板.png');

/* 6. 填名字并创建 */
const name = 'Copper 验收';
await evaluate(`(() => {
  const inp = document.querySelector('.npd .form-row input[type=text]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, ${JSON.stringify(name)});
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  return inp.value;
})()`);
await sleep(200);
await evaluate(`(() => { const b = [...document.querySelectorAll('.modal .btn')].find(x => x.textContent.trim() === '创建'); if (!b) return 'no-create'; b.click(); return 'ok'; })()`);
await sleep(4500);

/* 7. 工作台 */
const state = await evaluate(`(() => ({
  ws: !!document.querySelector('.ws'),
  tabs: [...document.querySelectorAll('.tab, .ed-tab')].map(x => x.textContent.trim()).slice(0, 8),
  dot: document.querySelector('.ws-dot')?.className ?? '',
  status: document.querySelector('.sb-right')?.textContent ?? document.querySelector('.statusbar')?.textContent ?? ''
}))()`);
console.log('  工作台状态', JSON.stringify(state));
await shot('05-工作台.png');

/* 8. 教程（F1） */
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F1', code: 'F1', windowsVirtualKeyCode: 112 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F1', code: 'F1', windowsVirtualKeyCode: 112 });
await sleep(800);
const tut = await evaluate(`(() => ({ open: !!document.querySelector('.tut'), title: document.querySelector('.tut-title')?.textContent ?? '' }))()`);
console.log('  教程', JSON.stringify(tut));
await shot('06-教程-Copper.png');

/* 9. 切到 TSX 教程对照 */
await evaluate(`(() => { const b = [...document.querySelectorAll('.tut-switch .chip')][0]; if (b) { b.click(); return 'ok'; } return 'no'; })()`);
await sleep(500);
await shot('07-教程-TSX.png');

ws.close();
console.log('done');
