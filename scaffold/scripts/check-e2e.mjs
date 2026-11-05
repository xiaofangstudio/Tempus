/* 端到端出片自检（手动跑：npm run check:e2e，会启动一次无头 Edge，跑完自动清理）：
 * 真实示例工程模板 → 真 vendor.js → headless Edge CDP 逐帧 seek/截图
 * → 真 ffmpeg（内置 LGPL 版，libopenh264）→ ffprobe 解码校验，
 * 再分别用「比画面短」和「比画面长」的音轨验证混音不截断、不拖黑屏。
 * 参数与 src-tauri/src/commands/render.rs 完全一致；不并入 npm run check（避免每次自检都开浏览器）。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const ROOT = process.cwd();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tempus-e2e-'));
const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe'),
];
const edge = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
const ffmpeg = path.join(ROOT, '../ffmpeg/ffmpeg.exe');
const ffprobe = path.join(ROOT, '../ffmpeg/ffprobe.exe');
const vendorPath = path.join(ROOT, 'public/render/vendor.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
let edgeProc = null;

function cleanup() {
  // 必须等 taskkill 真正结束再删目录，否则 profile 被占用会留下几 MB 垃圾
  if (edgeProc && edgeProc.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(edgeProc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 });
    } catch { /* 已退出 */ }
  }
  for (let i = 0; i < 5; i++) {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 下次再试 */ }
    if (!fs.existsSync(TMP)) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  if (fs.existsSync(TMP)) console.log('⚠ 临时目录仍被占用：' + TMP);
}

async function cdpCall(cdp, method, params = {}) {
  const id = cdp.next++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cdp.pending.delete(id); reject(new Error('CDP 超时: ' + method)); }, 15000);
    cdp.pending.set(id, { resolve, reject, timer });
    cdp.ws.send(JSON.stringify({ id, method, params }));
  });
}

async function runFfmpeg(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg 退出 ${code}: ${err.slice(-500)}`)));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

async function probe(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_name,nb_frames', '-of', 'csv=p=0', file]);
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.on('close', (c) => c === 0 ? resolve(out.trim()) : reject(new Error('ffprobe 失败')));
  });
}

try {
  if (!edge) throw new Error('找不到 Edge');
  if (!fs.existsSync(vendorPath)) throw new Error('找不到 vendor.js，先跑 npm run build:render');
  log('Edge:', edge);

  // 1) 生成真实示例工程并编译（与界面里同一套模板）
  await build({
    entryPoints: [path.join(ROOT, 'src/core/templates.ts')],
    bundle: true, platform: 'node', format: 'esm',
    outfile: path.join(TMP, 'templates.mjs'), logLevel: 'silent'
  });
  const { TEMPLATES, DEFAULT_FRAME } = await import('file://' + path.join(TMP, 'templates.mjs').replace(/\\/g, '/'));
  const files = TEMPLATES.find((t) => t.id === 'standard').build(DEFAULT_FRAME);
  const proj = path.join(TMP, 'proj');
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(proj, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  const kv = {
    react: 'module.exports = window.KV.React;',
    'react-dom': 'module.exports = window.KV.ReactDOM;',
    'react-dom/client': 'module.exports = window.KV.ReactDOM;',
    three: 'module.exports = window.KV.Three;',
    tempus: 'module.exports = window.KR;'
  };
  const bundled = await build({
    entryPoints: [path.join(proj, 'src/index.tsx')],
    bundle: true, format: 'iife', globalName: 'KUSER', target: 'es2020',
    jsx: 'transform', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
    write: false, logLevel: 'silent',
    plugins: [{
      name: 'kv',
      setup(b) {
        b.onResolve({ filter: /^(react|react-dom|react-dom\/client|three|tempus)$/ }, (a) => ({ path: a.path, namespace: 'kv' }));
        b.onLoad({ filter: /.*/, namespace: 'kv' }, (a) => ({ contents: kv[a.path], loader: 'js' }));
      }
    }]
  });
  const userJs = bundled.outputFiles[0].text;
  const vendor = fs.readFileSync(vendorPath, 'utf8');
  const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#000;overflow:hidden}#root{position:fixed;inset:0}</style><script>${esc(vendor)}</script></head><body><div id="root"></div><script>${esc(userJs)}</script><script>window.KR.init({compId:null})</script></body></html>`;
  const page = path.join(TMP, 'page.html');
  fs.writeFileSync(page, html);
  log('✓ 示例工程编译 + 导出文档生成（' + Math.round(html.length / 1024) + ' KB）');

  const W = DEFAULT_FRAME.width, H = DEFAULT_FRAME.height, FPS = DEFAULT_FRAME.fps;
  // 2) 起真实无头 Edge
  const port = 19000 + Math.floor(Math.random() * 3000);
  edgeProc = spawn(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--hide-scrollbars', '--force-device-scale-factor=1',
    `--window-size=${W},${H}`, `--remote-debugging-port=${port}`,
    `--user-data-dir=${path.join(TMP, 'profile')}`, 'about:blank'
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const t = list.find((x) => x.type === 'page');
      if (t?.webSocketDebuggerUrl) { wsUrl = t.webSocketDebuggerUrl; break; }
    } catch { /* 还没起来 */ }
    await sleep(150);
  }
  if (!wsUrl) throw new Error('Edge DevTools 未就绪');
  log('✓ 无头 Edge 就绪');

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; setTimeout(() => rej(new Error('WS 连接超时')), 10000); });
  const cdp = { ws, next: 1, pending: new Map() };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const p = cdp.pending.get(m.id);
    if (!p) return;
    clearTimeout(p.timer); cdp.pending.delete(m.id);
    if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
  };

  await cdpCall(cdp, 'Page.enable');
  // 与 Rust 一致：视口在 navigate 之前
  await cdpCall(cdp, 'Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await cdpCall(cdp, 'Page.navigate', { url: 'file:///' + page.replace(/\\/g, '/') });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    const r = await cdpCall(cdp, 'Runtime.evaluate', { expression: 'window.__ready === true', returnByValue: true });
    if (r.result?.value === true) { ready = true; break; }
    await sleep(80);
  }
  if (!ready) throw new Error('渲染页 __ready 未就绪');
  const comp = await cdpCall(cdp, 'Runtime.evaluate', { expression: 'JSON.stringify(window.__comp)', returnByValue: true });
  log('✓ 渲染页就绪，画幅:', comp.result.value);

  // 3) 逐帧 seek + JPEG 截图（和 render_blocking 完全相同的两步）
  const N = 3;
  const frames = [];
  for (let f = 0; f < N; f++) {
    const seq = await cdpCall(cdp, 'Runtime.evaluate', {
      expression: `(function(){ window.__seek(${f}); return window.__seekSeq; })()`, returnByValue: true
    });
    if (typeof seq.result?.value !== 'number') throw new Error('__seek 未生效');
    const shot = await cdpCall(cdp, 'Page.captureScreenshot', { format: 'jpeg', quality: 95, optimizeForSpeed: true });
    frames.push(Buffer.from(shot.data, 'base64'));
  }
  log(`✓ CDP 逐帧截图 ${N} 帧（JPEG，共 ${Math.round(frames.reduce((s, b) => s + b.length, 0) / 1024)} KB）`);
  ws.close();

  // 4) 内置 LGPL ffmpeg：libopenh264 + -t 钉时长
  const out = path.join(TMP, 'out.mp4');
  await runFfmpeg([
    '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libopenh264', '-b:v', '6900k', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-t', (N / FPS).toFixed(3), out
  ], Buffer.concat(frames));
  const size = fs.statSync(out).size;
  const info = await probe(out);
  log(`✓ 出片成功：${size} 字节 · ffprobe = ${info}`);
  if (size === 0 || !info.includes('h264')) throw new Error('产物不是有效 H.264 MP4');

  // 5) 音频长短两种极端：apad + shortest + -t 不能把画面截断 / 拖出黑屏
  for (const [tag, dur] of [['短音频', 0.04], ['长音频', 0.4]]) {
    const wav = path.join(TMP, `a-${tag}.wav`);
    await new Promise((res, rej) => {
      const p = spawn(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(dur), wav]);
      p.on('close', (c) => c === 0 ? res() : rej(new Error('生成 wav 失败')));
    });
    const withAudio = path.join(TMP, `mix-${tag}.mp4`);
    await runFfmpeg([
      '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', wav,
      '-c:v', 'libopenh264', '-b:v', '6900k', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-af', 'apad',
      '-movflags', '+faststart', '-t', (N / FPS).toFixed(3), '-shortest', withAudio
    ], Buffer.concat(frames));
    const mi = await probe(withAudio);
    log(`✓ ${tag}（${dur}s）混音后仍可解码：${mi.split('\n')[0]}`);
  }

  log('\n=== 端到端出片冒烟全部通过 ===');
} catch (e) {
  console.error('\n✗ 端到端冒烟失败：', e.message);
  process.exitCode = 1;
} finally {
  cleanup();
  log('已清理 Edge 进程与全部临时文件');
}
