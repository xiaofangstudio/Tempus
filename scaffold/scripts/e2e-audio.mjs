/* 验音频：时间线播放时配乐必须跟着走，拖到任意帧要精确对齐。
 * 用法：node scripts/e2e-audio.mjs 9336 "Copper 验收-7" */

const port = process.argv[2] ?? '9336';
const projName = process.argv[3] ?? 'Copper 验收-7';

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
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params = {}) {
  return new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description ?? ''));
  return r.result?.result?.value;
}

/* 1) 在欢迎页就点最近工程 */
const opened = await evaluate(`(() => {
  if (!document.querySelector('.welcome')) return 'already-in-workspace';
  const items = [...document.querySelectorAll('.wl-recent-item')];
  const hit = items.find((el) => (el.textContent || '').includes(${JSON.stringify(projName)}));
  if (!hit) return 'no-recent:' + items.length;
  hit.click();
  return 'clicked';
})()`);
console.log('打开工程', opened);

/* 2) 等工作台与预览就绪 */
let ready = null;
for (let i = 0; i < 80; i++) {
  ready = await evaluate(`(() => {
    const dot = document.querySelector('.ws-dot');
    const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow && x.contentWindow.__seek);
    return { dot: dot ? dot.className : '', status: (document.querySelector('.status-bar')?.textContent || '').slice(0, 60), hasIframe: !!f };
  })()`);
  if (ready?.hasIframe && /ok/.test(ready.dot)) break;
  await sleep(500);
}
console.log('工作台', JSON.stringify(ready));

/* 3) 静音键先取消，避免上次留下的 0 音量 */
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.preview-controls button')].find((x) => /取消静音/.test(x.title || ''));
  if (b) b.click();
  return 'unmuted';
})()`);

/* 4) 回到第 0 帧，看有没有挂上音轨 */
const st0 = await evaluate(`(() => {
  const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow && x.contentWindow.__seek);
  if (!f) return { err: 'no-iframe' };
  const w = f.contentWindow;
  w.__seek(0);
  return { auto: w.__AUTO_MUSIC || null, audio: (w.__audioState ? w.__audioState() : null), slots: (w.__collectAudio ? w.__collectAudio().length : -1) };
})()`);
await sleep(800);
console.log('第 0 帧', JSON.stringify(st0));

/* 5) 点主播放键，等 1.2 秒，看时间是否在走 */
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.preview-controls button')].find((x) => /^播放\\/暂停/.test(x.title || ''));
  if (!b) return 'no-play-button';
  b.click();
  return 'playing';
})()`);
await sleep(1400);
const stPlay = await evaluate(`(() => {
  const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow && x.contentWindow.__seek);
  const w = f.contentWindow;
  return { frame: w.__frame, audio: (w.__audioState ? w.__audioState() : null) };
})()`);
console.log('播放 1.4s', JSON.stringify(stPlay));

/* 6) 暂停并跳到第 120 帧：音频应精确落在 4.0 秒 */
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.preview-controls button')].find((x) => /^播放\\/暂停/.test(x.title || ''));
  if (b) b.click();
  return 'paused';
})()`);
await sleep(300);
const stSeek = await evaluate(`(() => {
  const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow && x.contentWindow.__seek);
  const w = f.contentWindow;
  w.__seek(120);
  return { audio: (w.__audioState ? w.__audioState() : null) };
})()`);
await sleep(500);
const stSeek2 = await evaluate(`(() => {
  const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow && x.contentWindow.__seek);
  const w = f.contentWindow;
  return { frame: w.__frame, audio: (w.__audioState ? w.__audioState() : null) };
})()`);
console.log('跳 120 帧', JSON.stringify(stSeek2));

ws.close();
console.log('done');
