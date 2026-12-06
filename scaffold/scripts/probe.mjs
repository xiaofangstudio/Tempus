/* 探针：在预览 iframe 里看 canvas / 场景 / 报错。用法：node scripts/probe.mjs 9336 "表达式" */

const port = process.argv[2] ?? '9336';
const expr = process.argv[3] ?? '1';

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
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params = {}) {
  return new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
}
const r = await send('Runtime.evaluate', {
  expression: `(() => { const f = document.querySelector('iframe'); const d = f && f.contentDocument; return (function(d){ ${expr} })(d); })()`,
  awaitPromise: true, returnByValue: true
});
console.log(JSON.stringify(r.result, null, 1).slice(0, 3000));
ws.close();
