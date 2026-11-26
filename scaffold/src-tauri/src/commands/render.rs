use base64::Engine;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tungstenite::{WebSocket, stream::MaybeTlsStream};

use crate::commands::project::{find_browser, find_ffmpeg};
use crate::commands::security::sha256_hex;
use crate::AppState;

#[derive(Deserialize, Clone)]
pub struct RenderReq {
    pub html: String,
    pub comp: Comp,
    #[serde(rename = "outPath")]
    pub out_path: String,
    pub crf: u32,
    #[serde(rename = "projectDir")]
    pub project_dir: String,
    /** 前端用 OfflineAudioContext 混好的整条音轨（WAV 临时文件）；None 表示无声 */
    #[serde(rename = "audioPath", default)]
    pub audio_path: Option<String>,
    /** 并行渲程序数（None = 后端按 CPU 核数自动决定，1 = 强制串行） */
    #[serde(default)]
    pub parallel: Option<u32>,
    /** 极速截图：JPEG 高质量代替 PNG，帧传输/解码开销大幅下降；false 走无损 PNG */
    #[serde(rename = "fastFrames", default)]
    pub fast_frames: Option<bool>,
    /** 断点重续：true（默认）= 复用上次未完成的分段与帧；false = 清掉重渲 */
    #[serde(default)]
    pub resume: Option<bool>,
    /** 内部用：本次只渲染 [start, end) 帧（并行分段时由后端自己填） */
    #[serde(skip)]
    pub range: Option<(u32, u32)>,
    /** 内部用：本段 ffmpeg 编码线程上限，避免 n 路 × 全核超订 */
    #[serde(skip)]
    pub enc_threads: Option<u32>,
}

#[derive(Deserialize, Clone, Serialize)]
pub struct Comp {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(rename = "durationInFrames")]
    pub duration_in_frames: u32,
}

#[derive(Clone, Serialize)]
pub struct SegProgress {
    pub route: u32,
    pub done: u32,
    pub total: u32,
}

#[derive(Clone, Serialize)]
pub struct RenderProgress {
    pub frame: u32,
    pub total: u32,
    pub stage: String,
    #[serde(rename = "outPath", skip_serializing_if = "Option::is_none")]
    pub out_path: Option<String>,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /** 并行时每一路的明细（串行时省略） */
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segments: Option<Vec<SegProgress>>,
    /** 实测速度：帧/秒 */
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    /** 预计剩余秒数 */
    #[serde(rename = "etaSec", skip_serializing_if = "Option::is_none")]
    pub eta_sec: Option<f64>,
    #[serde(rename = "elapsedSec", skip_serializing_if = "Option::is_none")]
    pub elapsed_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routes: Option<u32>,
}

/* 全局进度聚合器：n 路并行各自只更新自己的 AtomicU32，
 * 任何一路报进度时都汇总成「整条片子」的 frame/total —— 前端不会再看到百分比乱跳。
 * 同时按时间节流，避免 8 路 × 每帧事件把 UI 打爆。 */
struct Tracker {
    app: AppHandle,
    total: u32,
    routes: u32,
    parts: Vec<Arc<AtomicU32>>,
    spans: Vec<u32>,
    start: Instant,
    last_emit: Mutex<Instant>,
    out_path: String,
    /** 这一趟开始时已恢复的帧数（续渲时 > 0） */
    initial: u32,
}

impl Tracker {
    fn new(app: AppHandle, total: u32, spans: Vec<u32>, out_path: String, initial: Vec<u32>) -> Arc<Self> {
        let routes = spans.len() as u32;
        let restored: u32 = initial.iter().sum();
        let parts = spans.iter().zip(initial.iter()).map(|(_, d)| Arc::new(AtomicU32::new(*d))).collect();
        Arc::new(Self {
            app, total, routes, parts, spans, start: Instant::now(),
            last_emit: Mutex::new(Instant::now() - Duration::from_secs(1)),
            out_path,
            initial: restored,
        })
    }

    fn set_route(&self, route: u32, done: u32) {
        if let Some(a) = self.parts.get(route as usize) {
            a.store(done, Ordering::Relaxed);
        }
    }

    fn emit(&self, stage: &str, force: bool, done: bool, error: Option<String>) {
        if !force {
            if let Ok(mut last) = self.last_emit.lock() {
                if last.elapsed() < Duration::from_millis(90) { return; }
                *last = Instant::now();
            }
        }
        let frame: u32 = self.parts.iter().map(|a| a.load(Ordering::Relaxed)).sum();
        let elapsed = self.start.elapsed().as_secs_f64();
        // 恢复断点时 parts 里已经带着上次的进度：速度只按「这一趟真正渲了多少帧」算，
        // 否则续渲一开始就显示一个虚高的几十帧每秒
        let processed = frame.saturating_sub(self.initial);
        let speed = if elapsed > 0.4 && processed > 0 { Some(processed as f64 / elapsed) } else { None };
        let eta_sec = speed
            .filter(|s| *s > 0.05 && done == false && frame < self.total)
            .map(|s| (self.total.saturating_sub(frame)) as f64 / s);
        let segments = if self.routes > 1 {
            Some(self.parts.iter().zip(self.spans.iter()).enumerate().map(|(i, (a, t))| SegProgress {
                route: i as u32,
                done: a.load(Ordering::Relaxed).min(*t),
                total: *t,
            }).collect())
        } else { None };
        emit(&self.app, RenderProgress {
            frame: frame.min(self.total), total: self.total,
            stage: stage.into(),
            out_path: Some(self.out_path.clone()),
            done, error, segments, speed, eta_sec,
            elapsed_sec: Some(elapsed),
            routes: if self.routes > 1 { Some(self.routes) } else { None },
        });
    }
}

fn emit(app: &AppHandle, p: RenderProgress) {
    let _ = app.emit("render-progress", p);
}

/* 取 ffmpeg 错误输出的尾部（最后几行才是真正的原因），避免半截 UTF-8 */
fn error_tail(s: &str, max_chars: usize) -> String {
    let t = s.trim();
    if t.is_empty() { return "（ffmpeg 未输出错误详情）".into(); }
    let tail: String = t.chars().rev().take(max_chars).collect::<Vec<_>>().into_iter().rev().collect();
    tail
}

/* 端口 / 临时目录的唯一化：并行多路同时启动时，
 * bind(0) 释放后立刻被另一路抢到、以及共用 session 目录互相 remove_dir_all，
 * 是「并行反而更慢甚至失败」的两个根因。 */
fn next_port() -> u16 {
    static BASE: OnceLock<u16> = OnceLock::new();
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let b = *BASE.get_or_init(|| 18000 + (std::process::id() % 30000) as u16);
    b.wrapping_add((SEQ.fetch_add(1, Ordering::Relaxed) % 20000) as u16)
}

fn next_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn auto_routes(total: u32, requested: Option<u32>) -> u32 {
    let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(4);
    let want = requested.unwrap_or_else(|| {
        if cores >= 16 { 6 } else if cores >= 8 { 4 } else if cores >= 4 { 2 } else { 1 }
    });
    // 太短的片子不值得开多个浏览器：每段至少约 20 帧
    let useful = (total / 20).max(1);
    want.clamp(1, 8).min(useful).min(total.max(1))
}

/* 内置 ffmpeg 是 LGPL 构建，只有 libopenh264；GPL 构建才有 libx264。
 * 硬编码 libx264 会让「根目录 Tempus.exe 用内置 ffmpeg」这条路径直接编码失败。
 * 这里按实际可用的编码器挑，并配对应参数（openh264 没有 preset/crf，只有码率）。 */
#[derive(Clone, Copy, PartialEq, Eq)]
enum Encoder { X264, OpenH264, MediaFoundation, Mpeg4 }

fn pick_encoder(ffmpeg: &str) -> Encoder {
    static CACHE: OnceLock<(String, Encoder)> = OnceLock::new();
    if let Some((p, e)) = CACHE.get() {
        if p == ffmpeg { return *e; }
    }
    let text = Command::new(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let e = if text.contains("libx264") { Encoder::X264 }
        else if text.contains("libopenh264") { Encoder::OpenH264 }
        else if text.contains("h264_mf") { Encoder::MediaFoundation }
        else { Encoder::Mpeg4 };
    let _ = CACHE.set((ffmpeg.to_string(), e));
    e
}

fn encoder_args(enc: Encoder, crf: u32) -> Vec<String> {
    let bitrate = (9000i64 - (crf as i64 - 14) * 350).clamp(1200, 9000).to_string() + "k";
    match enc {
        Encoder::X264 => vec![
            "-c:v".into(), "libx264".into(),
            "-preset".into(), "veryfast".into(),
            "-crf".into(), crf.to_string(),
            "-pix_fmt".into(), "yuv420p".into(),
        ],
        Encoder::OpenH264 => vec![
            "-c:v".into(), "libopenh264".into(),
            "-b:v".into(), bitrate,
            "-pix_fmt".into(), "yuv420p".into(),
        ],
        Encoder::MediaFoundation => vec![
            "-c:v".into(), "h264_mf".into(),
            "-b:v".into(), bitrate,
            "-pix_fmt".into(), "yuv420p".into(),
        ],
        Encoder::Mpeg4 => vec![
            "-c:v".into(), "mpeg4".into(),
            "-q:v".into(), (((crf as f32 - 14.0) / 2.0 + 2.0).clamp(2.0, 10.0) as u32).to_string(),
            "-pix_fmt".into(), "yuv420p".into(),
        ],
    }
}

struct Cdp {
    ws: WebSocket<MaybeTlsStream<std::net::TcpStream>>,
    next_id: u64,
}

impl Cdp {
    fn connect(url: &str) -> Result<Self, String> {
        let (ws, _resp) = tungstenite::connect(url)
            .map_err(|e| format!("DevTools WebSocket 连接失败：{}", e))?;
        Ok(Self { ws, next_id: 1 })
    }

    fn send(&mut self, method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let msg = serde_json::json!({ "id": id, "method": method, "params": params });
        self.ws
            .send(tungstenite::Message::Text(msg.to_string()))
            .map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if Instant::now() > deadline {
                return Err(format!("CDP 响应超时：{}", method));
            }
            let m = self.ws.read().map_err(|e| e.to_string())?;
            if let tungstenite::Message::Text(t) = m {
                let v: serde_json::Value = serde_json::from_str(&t).map_err(|e| e.to_string())?;
                if v.get("id").and_then(|x| x.as_u64()) == Some(id) {
                    if let Some(err) = v.get("error") {
                        return Err(format!("CDP 错误：{}", err));
                    }
                    return Ok(v.get("result").cloned().unwrap_or(serde_json::Value::Null));
                }
                // 事件消息（loadEventFired 等）直接丢弃
            }
        }
    }

    fn eval(&mut self, expr: &str) -> Result<serde_json::Value, String> {
        let r = self.send(
            "Runtime.evaluate",
            serde_json::json!({ "expression": expr, "returnByValue": true, "awaitPromise": false }),
        )?;
        Ok(r.get("result").and_then(|r| r.get("value")).cloned().unwrap_or(serde_json::Value::Null))
    }

    fn eval_async(&mut self, expr: &str) -> Result<serde_json::Value, String> {
        let r = self.send(
            "Runtime.evaluate",
            serde_json::json!({ "expression": expr, "returnByValue": true, "awaitPromise": true }),
        )?;
        Ok(r.get("result").and_then(|r| r.get("value")).cloned().unwrap_or(serde_json::Value::Null))
    }

    /* 截图：默认 JPEG 高质量。1080p PNG 每帧 1~3MB 且编码慢，
     * 通过 CDP websocket 传 base64 再让 ffmpeg 解 PNG 是逐帧渲染最大的一块开销；
     * JPEG q95 体积约 1/6，画质在 CRF 20 的成片里看不出差别。 */
    fn screenshot(&mut self, jpeg: bool) -> Result<Vec<u8>, String> {
        let params = if jpeg {
            serde_json::json!({
                "format": "jpeg", "quality": 92, "optimizeForSpeed": true,
                "fromSurface": true, "captureBeyondViewport": false
            })
        } else {
            serde_json::json!({
                "format": "png", "optimizeForSpeed": true,
                "fromSurface": true, "captureBeyondViewport": false
            })
        };
        let r = self.send("Page.captureScreenshot", params)?;
        let b64 = r
            .get("data")
            .and_then(|d| d.as_str())
            .ok_or("截图返回缺少 data")?;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("base64 解码失败：{}", e))
    }
}

fn kill_tree(child: &mut Child) {
    let pid = child.id().to_string();
    let _ = Command::new("taskkill")
        .args(["/PID", &pid, "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
}

/* ---------- 导出素材表 ----------
 *
 * 预览 iframe 用父窗口的 blob: URL，但导出跑在独立的无头 Edge（file:// 页面），
 * blob: 在这里不存在。旧版导出文档没注入素材表，staticFile('assets/x.png')
 * 会原样返回相对路径，图片/视频/字体在成片里全部丢失。
 *
 * 这里在写 page.html 前统一注入「相对路径 → file:///绝对路径」，
 * UI 导出、序列器、MCP 渲染、自检都走同一条路；浏览器加
 * --allow-file-access-from-files 放行本地文件。 */

const EXPORT_MEDIA_EXT: &[&str] = &[
    "mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "weba", "aiff", "aif",
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg",
    "mp4", "webm", "woff", "woff2", "ttf", "otf",
];

fn media_ext_ok(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    EXPORT_MEDIA_EXT.contains(&ext.as_str())
}

fn file_url(path: &Path) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/");
    if !s.starts_with('/') { s.insert(0, '/'); }
    let mut out = String::from("file://");
    for b in s.as_bytes() {
        let keep = b.is_ascii_alphanumeric()
            || matches!(*b, b'/' | b':' | b'-' | b'_' | b'.' | b'~');
        if keep { out.push(*b as char); }
        else { out.push_str(&format!("%{:02X}", b)); }
    }
    out
}

fn collect_media(root: &Path, dir: &Path, depth: u32, out: &mut Vec<(String, String)>) {
    if depth > 4 || out.len() >= 80 { return; }
    let Ok(rd) = std::fs::read_dir(dir) else { return; };
    for e in rd.flatten() {
        if out.len() >= 80 { return; }
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if name.starts_with('.') || matches!(name.as_str(),
                "node_modules" | "out" | "dist" | "target" | "src-tauri" | "public") { continue; }
            collect_media(root, &p, depth + 1, out);
            continue;
        }
        if !media_ext_ok(&name) { continue; }
        if e.metadata().map(|m| m.len()).unwrap_or(0) > 64 * 1024 * 1024 { continue; }
        let Ok(rel) = p.strip_prefix(root) else { continue; };
        let rel = rel.to_string_lossy().replace('\\', "/");
        out.push((rel, file_url(&p)));
    }
}

fn export_media_table(project_dir: &str) -> serde_json::Map<String, serde_json::Value> {
    let mut map = serde_json::Map::new();
    if project_dir.trim().is_empty() { return map; }
    let root = PathBuf::from(project_dir);
    if !root.is_dir() { return map; }
    let mut found = Vec::new();
    collect_media(&root, &root, 0, &mut found);
    for (rel, url) in found {
        map.insert(rel, serde_json::Value::String(url));
    }
    map
}

fn strip_media_scripts(html: &mut String) {
    const MARK: &str = "<script>window.__MEDIA=";
    loop {
        let Some(start) = html.find(MARK) else { break; };
        let Some(rel_end) = html[start..].find("</script>") else { break; };
        let end = start + rel_end + "</script>".len();
        html.replace_range(start..end, "");
    }
}

fn inject_media_table(html: &str, project_dir: &str) -> String {
    let table = export_media_table(project_dir);
    if table.is_empty() { return html.to_string(); }
    let mut doc = html.to_string();
    strip_media_scripts(&mut doc);
    let script = format!(
        "<script>window.__MEDIA={};</script>",
        serde_json::Value::Object(table)
    );
    if let Some(pos) = doc.find("<script") {
        doc.insert_str(pos, &script);
    } else {
        doc.push_str(&script);
    }
    doc
}

/* 等当前帧的字体与图片真正解码完成再截图。
 * 旧版只等 window.__ready（React 首帧提交），图片可能还在加载，导出片头会出现空图。
 * 用 300ms 上限兜底：坏图/远程图不能把整条渲染拖死。 */
const WAIT_MEDIA_JS: &str = r#"(async()=>{
  try { await document.fonts.ready; } catch(e) {}
  const imgs = Array.from(document.images || []);
  await Promise.race([
    Promise.all(imgs.map(img => {
      if (img.complete) return (img.decode ? img.decode().catch(()=>{}) : Promise.resolve());
      return new Promise(res => {
        img.addEventListener('load', res, { once: true });
        img.addEventListener('error', res, { once: true });
      });
    })),
    new Promise(res => setTimeout(res, 300))
  ]);
  await new Promise(res => requestAnimationFrame(() => res(true)));
  return true;
})()"#;



#[tauri::command]
pub async fn render_export(app: AppHandle, state: tauri::State<'_, AppState>, req: RenderReq) -> Result<String, String> {
    let cancel = Arc::clone(&state.render_cancel);
    tauri::async_runtime::spawn_blocking(move || render_dispatch(app, &cancel, req))
        .await
        .map_err(|e| e.to_string())?
}

/* MCP 等同步调用方使用的入口 */
pub fn render_export_sync(app: AppHandle, req: RenderReq) -> Result<String, String> {
    let state = app.state::<AppState>();
    let cancel = Arc::clone(&state.render_cancel);
    render_dispatch(app, &cancel, req)
}

/* ---------- 断点续渲：帧级检查点 ----------
 *
 * 一次导出 = 若干分段；每段渲染成独立的 mp4「零件」。每渲染完一段就把
 * 「这一段的帧进度 + 已落盘零件」写进工程里的 .tempus/render-jobs/<key>/job.json。
 * 取消、崩溃、关机之后再点导出，已完成的分段直接复用，未完成的从断点帧续上。
 * key 里带 html 指纹 / 画幅 / 帧率 / 帧数 / CRF / 截图模式 / 并行路数：
 * 任何一项变了就是另一条片子，不会拿旧断点拼错。 */
fn job_root(project_dir: &str) -> PathBuf {
    PathBuf::from(project_dir).join(".tempus").join("render-jobs")
}

fn job_key(html: &str, comp: &Comp, crf: u32, fast: bool, routes: u32) -> String {
    let seed = format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}",
        sha256_hex(html), comp.id, comp.width, comp.height, comp.fps,
        comp.duration_in_frames, crf, fast, routes
    );
    let h = sha256_hex(&seed);
    format!("{}-{}-{}", &h[..16], comp.duration_in_frames, routes)
}

#[derive(Clone, Serialize, Deserialize)]
struct JobSeg {
    start: u32,
    end: u32,
    done: u32,
    parts: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct JobManifest {
    key: String,
    total: u32,
    routes: u32,
    crf: u32,
    fast: bool,
    out_path: String,
    created: u64,
    updated: u64,
    segs: Vec<JobSeg>,
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs()).unwrap_or(0)
}

fn load_job(dir: &Path) -> Option<JobManifest> {
    let text = std::fs::read_to_string(dir.join("job.json")).ok()?;
    serde_json::from_str::<JobManifest>(&text).ok()
}

fn save_job(dir: &Path, m: &JobManifest) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("job.json.tmp");
    std::fs::write(&tmp, serde_json::to_string(m).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("job.json")).map_err(|e| e.to_string())
}

/* 已落盘的帧才算数：零件文件不存在 / 是 0 字节，就把该段进度归零重来 */
fn sanitize_job(dir: &Path, m: &mut JobManifest) {
    for s in &mut m.segs {
        if s.done == 0 {
            // 没落盘的进度一律不算，旧零件也清掉，避免拼进半截片段
            s.parts.clear();
            continue;
        }
        let ok = s.parts.last().map(|p| {
            let f = dir.join(p);
            std::fs::metadata(&f).map(|x| x.len() > 0).unwrap_or(false)
        }).unwrap_or(false);
        if !ok {
            s.done = 0;
            s.parts.clear();
        }
        // 零件路径只允许是 job 目录内的纯文件名
        s.parts.retain(|p| !p.contains('/') && !p.contains('\\') && !p.contains(".."));
    }
}

fn job_done(m: &JobManifest) -> u32 {
    m.segs.iter().map(|s| s.done).sum()
}

#[derive(Serialize)]
pub struct ResumeInfo {
    pub key: String,
    pub done: u32,
    pub total: u32,
    pub routes: u32,
    #[serde(rename = "updatedAt")]
    pub updated_at: u64,
    #[serde(rename = "outPath")]
    pub out_path: String,
}

#[tauri::command]
pub fn render_probe(
    project_dir: String, html: String, comp: Comp, crf: u32,
    fast_frames: Option<bool>, parallel: Option<u32>,
) -> Option<ResumeInfo> {
    let total = comp.duration_in_frames.max(1);
    let routes = auto_routes(total, parallel);
    let fast = fast_frames.unwrap_or(true);
    let key = job_key(&html, &comp, crf, fast, routes);
    let dir = job_root(&project_dir).join(&key);
    let mut m = load_job(&dir)?;
    sanitize_job(&dir, &mut m);
    let done = job_done(&m);
    if done == 0 { return None; }
    Some(ResumeInfo {
        key,
        done,
        total,
        routes,
        updated_at: m.updated,
        out_path: m.out_path,
    })
}

#[tauri::command]
pub fn render_discard(
    project_dir: String, html: String, comp: Comp, crf: u32,
    fast_frames: Option<bool>, parallel: Option<u32>,
) -> Result<(), String> {
    let total = comp.duration_in_frames.max(1);
    let routes = auto_routes(total, parallel);
    let key = job_key(&html, &comp, crf, fast_frames.unwrap_or(true), routes);
    let dir = job_root(&project_dir).join(&key);
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
}

/* 串行 vs 并行：并行时把帧区间等分，每段开一个无头浏览器 + 一条 ffmpeg，
 * 各自渲成无声片段，最后统一 concat（音频在这时一次性混进去）。
 * 不传 parallel 时按 CPU 核数自动开并行 —— 这是默认路径，MCP / 序列器都吃到。 */
fn render_dispatch(app: AppHandle, cancel: &Arc<AtomicBool>, req: RenderReq) -> Result<String, String> {
    cancel.store(false, Ordering::SeqCst);
    let total = req.comp.duration_in_frames.max(1);
    let n = auto_routes(total, req.parallel);
    let cores = std::thread::available_parallelism().map(|x| x.get() as u32).unwrap_or(4);
    let fast = req.fast_frames.unwrap_or(true);

    let out_path = if req.out_path.trim().is_empty() {
        PathBuf::from(&req.project_dir).join("out").join(format!("{}.mp4", req.comp.id))
    } else {
        PathBuf::from(&req.out_path)
    };
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let out_str = out_path.to_string_lossy().to_string();

    let bounds: Vec<(u32, u32)> = (0..n)
        .map(|i| (total * i / n, total * (i + 1) / n))
        .filter(|(s, e)| e > s)
        .collect();
    let spans: Vec<u32> = bounds.iter().map(|(s, e)| e - s).collect();
    let routes = spans.len() as u32;

    let key = job_key(&req.html, &req.comp, req.crf, fast, routes);
    let job_dir = job_root(&req.project_dir).join(&key);
    if req.resume.unwrap_or(true) {
        std::fs::create_dir_all(&job_dir).map_err(|e| e.to_string())?;
    } else {
        let _ = std::fs::remove_dir_all(&job_dir);
        std::fs::create_dir_all(&job_dir).map_err(|e| e.to_string())?;
    }

    let mut manifest = load_job(&job_dir).filter(|m| {
        m.segs.len() == bounds.len() && m.segs.iter().zip(bounds.iter())
            .all(|(s, b)| s.start == b.0 && s.end == b.1)
    });
    if manifest.is_none() {
        manifest = Some(JobManifest {
            key: key.clone(),
            total,
            routes,
            crf: req.crf,
            fast,
            out_path: out_str.clone(),
            created: unix_now(),
            updated: unix_now(),
            segs: bounds.iter().map(|(s, e)| JobSeg {
                start: *s, end: *e, done: 0, parts: Vec::new(),
            }).collect(),
        });
    }
    let mut mf = manifest.unwrap();
    sanitize_job(&job_dir, &mut mf);
    mf.updated = unix_now();
    mf.out_path = out_str.clone();
    let _ = save_job(&job_dir, &mf);

    let initial: Vec<u32> = mf.segs.iter().map(|s| s.done).collect();
    let resumed: u32 = initial.iter().sum();
    let tracker = Tracker::new(app.clone(), total, spans.clone(), out_str.clone(), initial.clone());
    let stage = if resumed > 0 {
        format!("继续渲染 · 已恢复 {}/{} 帧", resumed, total)
    } else if routes > 1 {
        format!("并行渲染 · {} 路", routes)
    } else {
        "逐帧渲染".into()
    };
    tracker.emit(&stage, true, false, None);

    let pending: Vec<(usize, u32, u32, u32, String)> = mf.segs.iter().enumerate()
        .filter(|(_, s)| s.done < s.end - s.start)
        .map(|(i, s)| {
            let from = s.start + s.done;
            (i, from, s.end, s.done, format!("seg{}-p{}.mp4", i, s.parts.len()))
        })
        .collect();

    if !pending.is_empty() {
        let mut handles = Vec::new();
        for (i, from, end, base, part_name) in pending {
            let mut r = req.clone();
            r.range = Some((from, end));
            r.parallel = Some(1);
            r.audio_path = None;              // 音频统一在 concat 阶段混
            r.resume = Some(false);
            r.enc_threads = if routes > 1 { Some((cores / routes).max(1)) } else { None };
            r.out_path = job_dir.join(&part_name).to_string_lossy().to_string();
            let c2 = Arc::clone(cancel);
            let t2 = Arc::clone(&tracker);
            let part_for_result = part_name.clone();
            handles.push((i, part_for_result, std::thread::spawn(move || {
                render_blocking(c2.as_ref(), r, t2, i as u32, base)
            })));
        }

        let mut first_err: Option<String> = None;
        let mut cancelled = false;
        for (idx, part, h) in handles {
            match h.join() {
                Ok(Ok(out)) => {
                    let part_path = job_dir.join(&part);
                    let size = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
                    if out.cancelled {
                        cancelled = true;
                        if out.frames > 0 && size > 0 {
                            let s = &mut mf.segs[idx];
                            s.parts.push(part.clone());
                            s.done = (s.done + out.frames).min(s.end - s.start);
                        }
                    } else if size > 0 {
                        let s = &mut mf.segs[idx];
                        s.parts.push(part.clone());
                        s.done = s.end - s.start;
                    } else if first_err.is_none() {
                        first_err = Some("分段渲染完成但产物是 0 字节".into());
                    }
                }
                Ok(Err(e)) => { if first_err.is_none() { first_err = Some(e); } }
                Err(_) => { if first_err.is_none() { first_err = Some("并行渲染线程崩溃".into()); } }
            }
            mf.updated = unix_now();
            let _ = save_job(&job_dir, &mf);
        }
        if cancelled {
            mf.updated = unix_now();
            let _ = save_job(&job_dir, &mf);
            tracker.emit("已取消 · 断点已保存", true, false, None);
            return Err("已取消（断点已保存，下次导出会接着渲）".into());
        }
        if let Some(e) = first_err {
            mf.updated = unix_now();
            let _ = save_job(&job_dir, &mf);
            tracker.emit("失败", true, true, Some(e.clone()));
            return Err(e);
        }
    }

    tracker.emit("拼接片段", true, false, None);
    let mut ordered: Vec<String> = Vec::new();
    for s in &mf.segs {
        for p in &s.parts {
            let full = job_dir.join(p);
            if std::fs::metadata(&full).map(|m| m.len() > 0).unwrap_or(false) {
                ordered.push(full.to_string_lossy().to_string());
            }
        }
    }
    if ordered.is_empty() {
        tracker.emit("失败", true, true, Some("没有产出任何片段".into()));
        return Err("没有产出任何片段".into());
    }
    let audio = req.audio_path.clone().filter(|p| !p.trim().is_empty());
    let res = video_concat(ordered, out_str.clone(), audio);
    match res {
        Ok(()) => {
            let _ = std::fs::remove_dir_all(&job_dir);
            tracker.emit("完成", true, true, None);
            Ok(out_str)
        }
        Err(e) => {
            let _ = save_job(&job_dir, &mf);
            tracker.emit("失败", true, true, Some(e.clone()));
            Err(e)
        }
    }
}

struct RangeOut {
    cancelled: bool,
    frames: u32,
}

fn render_blocking(
    cancel: &AtomicBool,
    req: RenderReq,
    tracker: Arc<Tracker>,
    route: u32,
    progress_base: u32,
) -> Result<RangeOut, String> {
    let total = req.comp.duration_in_frames.max(1);
    let (f_start, f_end) = req.range.unwrap_or((0, total));
    let span = f_end.saturating_sub(f_start).max(1);
    let out_path = if req.out_path.trim().is_empty() {
        PathBuf::from(&req.project_dir).join("out").join(format!("{}.mp4", req.comp.id))
    } else {
        PathBuf::from(&req.out_path)
    };
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let (browser, _) = find_browser().ok_or_else(|| {
        "未找到 Edge 或 Chrome（Windows 10/11 自带 Edge，请勿卸载）。导出依赖它逐帧截图。".to_string()
    })?;
    let ffmpeg = find_ffmpeg().ok_or_else(|| "未找到 ffmpeg.exe（应随应用一同安装）".to_string())?;

    // 会话临时目录：每一路必须唯一，否则并行的各段会互相删掉对方的 page.html / profile
    let session = std::env::temp_dir().join(format!(
        "tempus-render-{}-{}-{}", std::process::id(), route, next_seq()
    ));
    let _ = std::fs::remove_dir_all(&session);
    std::fs::create_dir_all(&session).map_err(|e| e.to_string())?;
    let page = session.join("page.html");
    std::fs::write(&page, inject_media_table(&req.html, &req.project_dir)).map_err(|e| e.to_string())?;
    let profile = session.join("profile");
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;

    let port = next_port();
    let mut browser_child = Command::new(&browser)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-sync",
            "--disable-default-apps",
            "--disable-component-update",
            "--disable-background-networking",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--disable-features=CalculateNativeWinOcclusion,Translate,BackForwardCache,MediaRouter,OptimizationHints,AutofillServerCommunication",
            "--force-color-profile=srgb",
            "--mute-audio",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            /* 导出页在 file:// 下，素材表指向 file:/// 绝对路径；
             * 不加这个开关 Chromium 会把跨目录本地文件当越权资源拒绝。 */
            "--allow-file-access-from-files",
            /* 新版 Chromium 默认拒绝带 Origin 的 CDP WebSocket；WebView 侧连自己的调试端口必须放行 */
            "--remote-allow-origins=*",
            &format!("--remote-debugging-port={}", port),
            &format!("--user-data-dir={}", profile.to_string_lossy()),
            // 视口一开始就设成画幅尺寸，避免首帧按默认 800×600 布局后再被拉伸
            &format!("--window-size={},{}", req.comp.width, req.comp.height),
            "about:blank",
        ])
        /* WebView2 的调试参数会经环境变量继承给子进程；若不剥掉，
         * 渲染 Edge 会被强制占用别的调试端口，应用这边永远等不到 DevTools。 */
        .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动浏览器失败：{}", e))?;

    let cleanup = |child: &mut Child| {
        kill_tree(child);
        let _ = std::fs::remove_dir_all(&session);
    };

    let result = (|| -> Result<RangeOut, String> {
        // 等 DevTools 就绪
        let http_base = format!("http://127.0.0.1:{}", port);
        let mut ws_url = None;
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if cancel.load(Ordering::SeqCst) { return Ok(RangeOut { cancelled: true, frames: 0 }); }
            if let Ok(body) = mini_get(&format!("{}/json/list", http_base)) {
                if let Ok(list) = serde_json::from_str::<serde_json::Value>(&body) {
                    if let Some(pages) = list.as_array() {
                        for t in pages {
                            if t.get("type").and_then(|x| x.as_str()) == Some("page") {
                                if let Some(u) = t.get("webSocketDebuggerUrl").and_then(|x| x.as_str()) {
                                    ws_url = Some(u.to_string());
                                    break;
                                }
                            }
                        }
                    }
                }
                if ws_url.is_some() { break; }
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        let ws_url = ws_url.ok_or_else(|| "浏览器 DevTools 未就绪（headless 模式可能不被支持，请更新 Edge）".to_string())?;

        let mut cdp = Cdp::connect(&ws_url)?;
        let _ = cdp.send("Page.enable", serde_json::json!({}));
        /* 视口必须在 navigate 之前定好：否则页面按默认视口完成首帧布局，
         * 之后再 override 只会改截图尺寸，React 里按 window.innerWidth 排的版就错位了。 */
        cdp.send(
            "Emulation.setDeviceMetricsOverride",
            serde_json::json!({
                "width": req.comp.width, "height": req.comp.height,
                "deviceScaleFactor": 1, "mobile": false
            }),
        )?;
        let page_url = format!("file:///{}", page.to_string_lossy().replace('\\', "/"));
        cdp.send("Page.navigate", serde_json::json!({ "url": page_url }))?;

        // 等待渲染层就绪
        let deadline = Instant::now() + Duration::from_secs(12);
        loop {
            if cancel.load(Ordering::SeqCst) { return Ok(RangeOut { cancelled: true, frames: 0 }); }
            if Instant::now() > deadline { return Err("渲染页加载超时".into()); }
            let v = cdp.eval("window.__ready === true")?;
            if v == serde_json::json!(true) { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = cdp.eval_async(WAIT_MEDIA_JS);

        // ffmpeg 管道
        let jpeg = req.fast_frames.unwrap_or(true);
        let mut args: Vec<String> = vec![
            "-y".into(),
            "-f".into(), "image2pipe".into(),
            "-framerate".into(), req.comp.fps.to_string(),
            "-c:v".into(), (if jpeg { "mjpeg" } else { "png" }).into(),
            "-i".into(), "-".into(),
        ];
        let has_audio = req.audio_path.as_ref().map(|p| !p.trim().is_empty()).unwrap_or(false);
        if has_audio {
            args.push("-i".into());
            args.push(req.audio_path.clone().unwrap());
        }
        let enc = pick_encoder(&ffmpeg);
        args.extend(encoder_args(enc, req.crf));
        if let Some(t) = req.enc_threads.filter(|_| enc != Encoder::MediaFoundation) {
            args.extend(["-threads".into(), t.to_string()]);
        }
        if has_audio {
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-af".into(), "apad".into()]);
        }
        args.extend(["-movflags".into(), "+faststart".into()]);
        args.extend(["-t".into(), format!("{:.3}", span as f64 / req.comp.fps.max(1) as f64)]);
        if has_audio { args.push("-shortest".into()); }
        args.push(out_path.to_string_lossy().to_string());

        let mut ff = Command::new(&ffmpeg)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("启动 ffmpeg 失败：{}", e))?;
        let mut ff_in = ff.stdin.take().ok_or("无法写入 ffmpeg 管道")?;
        let err_pipe = ff.stderr.take();
        let err_reader = std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            if let Some(mut r) = err_pipe { let _ = r.read_to_end(&mut buf); }
            String::from_utf8_lossy(&buf).to_string()
        });

        let mut cancelled = false;
        let mut err_msg: Option<String> = None;
        let mut done_frames: u32 = 0;
        for f in f_start..f_end {
            if cancel.load(Ordering::SeqCst) { cancelled = true; break; }
            let step = (|| -> Result<(), String> {
                let seq = cdp.eval(&format!("(function(){{ window.__seek({}); return window.__seekSeq; }})()", f))?;
                if seq.as_u64().is_none() { return Err("渲染页 __seek 未生效".into()); }
                let _ = cdp.eval_async(WAIT_MEDIA_JS);
                let img = cdp.screenshot(jpeg)?;
                ff_in.write_all(&img).map_err(|e| {
                    format!("写入 ffmpeg 管道失败（编码器很可能已退出：{}）。{}\n",
                        e, "请在「设置 → 出片自检」里查看 ffmpeg 与编码器是否正常。")
                })?;
                Ok(())
            })();
            if let Err(e) = step { err_msg = Some(e); break; }
            done_frames += 1;
            tracker.set_route(route, progress_base + done_frames);
            tracker.emit("逐帧渲染", false, false, None);
        }
        tracker.set_route(route, progress_base + done_frames);
        tracker.emit("逐帧渲染", true, false, None);
        drop(ff_in);
        if err_msg.is_some() {
            let _ = kill_tree(&mut ff);
        }
        let status = ff.wait().map_err(|e| e.to_string())?;
        let ff_err = err_reader.join().unwrap_or_default();

        if let Some(e) = err_msg {
            let _ = std::fs::remove_file(&out_path);
            return Err(e);
        }
        if cancelled {
            let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            if status.success() && size > 0 {
                return Ok(RangeOut { cancelled: true, frames: done_frames });
            }
            let _ = std::fs::remove_file(&out_path);
            return Ok(RangeOut { cancelled: true, frames: 0 });
        }
        if !status.success() {
            let _ = std::fs::remove_file(&out_path);
            return Err(format!("ffmpeg 编码失败：{}", error_tail(&ff_err, 700)));
        }
        let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
        if size == 0 {
            let _ = std::fs::remove_file(&out_path);
            return Err(format!("ffmpeg 未产出有效 MP4（文件为 0 字节）：{}", error_tail(&ff_err, 500)));
        }
        Ok(RangeOut { cancelled: false, frames: done_frames })
    })();

    cleanup(&mut browser_child);
    result
}


#[tauri::command]
pub async fn render_still(
    _app: AppHandle,
    req: RenderReq,
    frame: u32,
    out_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cancel = AtomicBool::new(false);
        render_still_blocking(&cancel, req, frame, &out_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/* MCP 同步入口：导出单帧 PNG */
pub fn render_still_sync(req: RenderReq, frame: u32, out_path: &str) -> Result<String, String> {
    let cancel = AtomicBool::new(false);
    render_still_blocking(&cancel, req, frame, out_path)
}

fn render_still_blocking(    cancel: &AtomicBool,
    req: RenderReq,
    frame: u32,
    out_path: &str,
) -> Result<String, String> {
    let total = req.comp.duration_in_frames.max(1);
    let f = frame.min(total - 1);
    let (browser, _) = find_browser().ok_or_else(|| {
        "未找到 Edge 或 Chrome（Windows 10/11 自带 Edge，请勿卸载）。导出依赖它截图。".to_string()
    })?;
    let session = std::env::temp_dir().join(format!(
        "tempus-still-{}-{}", std::process::id(), next_seq()
    ));
    let _ = std::fs::remove_dir_all(&session);
    std::fs::create_dir_all(&session).map_err(|e| e.to_string())?;
    let page = session.join("page.html");
    std::fs::write(&page, inject_media_table(&req.html, &req.project_dir)).map_err(|e| e.to_string())?;
    let profile = session.join("profile");
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    let port = next_port();

    let mut child = Command::new(&browser)
        .args([
            "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
            "--disable-extensions", "--disable-sync", "--disable-default-apps",
            "--disable-component-update", "--disable-background-networking",
            "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--disable-features=CalculateNativeWinOcclusion,Translate,BackForwardCache,MediaRouter,OptimizationHints,AutofillServerCommunication",
            "--force-color-profile=srgb", "--mute-audio", "--hide-scrollbars",
            "--force-device-scale-factor=1", "--allow-file-access-from-files",
            "--remote-allow-origins=*",
            &format!("--remote-debugging-port={}", port),
            &format!("--user-data-dir={}", profile.to_string_lossy()),
            &format!("--window-size={},{}", req.comp.width, req.comp.height),
            "about:blank",
        ])
        .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动浏览器失败：{}", e))?;

    let result = (|| -> Result<String, String> {
        let http_base = format!("http://127.0.0.1:{}", port);
        let mut ws_url = None;
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if cancel.load(Ordering::SeqCst) { return Err("已取消".into()); }
            if let Ok(body) = mini_get(&format!("{}/json/list", http_base)) {
                if let Ok(list) = serde_json::from_str::<serde_json::Value>(&body) {
                    if let Some(pages) = list.as_array() {
                        for t in pages {
                            if t.get("type").and_then(|x| x.as_str()) == Some("page") {
                                if let Some(u) = t.get("webSocketDebuggerUrl").and_then(|x| x.as_str()) {
                                    ws_url = Some(u.to_string());
                                    break;
                                }
                            }
                        }
                    }
                }
                if ws_url.is_some() { break; }
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        let ws_url = ws_url.ok_or_else(|| "浏览器 DevTools 未就绪（headless 模式可能不被支持，请更新 Edge）".to_string())?;
        let mut cdp = Cdp::connect(&ws_url)?;
        let _ = cdp.send("Page.enable", serde_json::json!({}));
        cdp.send("Emulation.setDeviceMetricsOverride", serde_json::json!({
            "width": req.comp.width, "height": req.comp.height,
            "deviceScaleFactor": 1, "mobile": false
        }))?;
        let page_url = format!("file:///{}", page.to_string_lossy().replace('\\', "/"));
        cdp.send("Page.navigate", serde_json::json!({ "url": page_url }))?;

        let deadline = Instant::now() + Duration::from_secs(12);
        loop {
            if cancel.load(Ordering::SeqCst) { return Err("已取消".into()); }
            if Instant::now() > deadline { return Err("渲染页加载超时".into()); }
            if cdp.eval("window.__ready === true")? == serde_json::json!(true) { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let seq = cdp.eval(&format!("(function(){{ window.__seek({}); return window.__seekSeq; }})()", f))?;
        if seq.as_u64().is_none() { return Err("渲染页 __seek 未生效".into()); }
        let _ = cdp.eval_async(WAIT_MEDIA_JS);
        let png = cdp.screenshot(false)?;
        if let Some(parent) = Path::new(out_path).parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(out_path, png).map_err(|e| e.to_string())?;
        Ok(out_path.to_string())
    })();

    let _ = Command::new("taskkill")
        .args(["/PID", &child.id().to_string(), "/T", "/F"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&session);
    result
}


fn http_response_complete(raw: &[u8]) -> bool {
    let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n") else { return false; };
    let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    let body = &raw[split + 4..];
    if head.contains("transfer-encoding: chunked") {
        // 最后一个块是 "0\r\n\r\n"，收到它说明 body 已完整
        return body.ends_with(b"0\r\n\r\n") || body.ends_with(b"0\r\n");
    }
    if let Some(pos) = head.find("content-length:") {
        let n: usize = head[pos + 15..]
            .split("\r\n").next().unwrap_or("")
            .trim().parse().unwrap_or(0);
        return body.len() >= n;
    }
    false
}

fn mini_get(url: &str) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::net::TcpStream;
    // 解析 http://host:port/path
    let rest = url.strip_prefix("http://").ok_or("仅支持 http")?;
    let (hostport, path) = rest.split_once('/').ok_or("URL 无路径")?;
    let mut stream = TcpStream::connect(hostport).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_millis(900))).ok();
    write!(stream, "GET /{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", path, hostport).map_err(|e| e.to_string())?;

    /* 新版 Edge 的 DevTools HTTP 接口会忽略 Connection: close 并保持连接，
     * read_to_end 会一直等到超时；这里自己判断响应是否已经收完整。 */
    let mut raw = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                if http_response_complete(&raw) { break; }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    if raw.is_empty() { return Err("DevTools 没有返回内容".into()); }

    /* Edge 的 DevTools HTTP 接口可能用 Transfer-Encoding: chunked 回包。
     * 旧实现按行读 body，会把块长度（十六进制行）一起塞进 JSON，解析必失败，
     * 表现就是“DevTools 未就绪”。这里按字节切头并正确解 chunk。 */
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n");
    let (head, body) = match split {
        Some(i) => (&raw[..i], &raw[i + 4..]),
        None => (&raw[..], &raw[..0]),
    };
    let head_text = String::from_utf8_lossy(head).to_ascii_lowercase();
    let chunked = head_text.contains("transfer-encoding: chunked");
    if !chunked {
        return Ok(String::from_utf8_lossy(body).to_string());
    }

    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < body.len() {
        let line_end = match body[pos..].windows(2).position(|w| w == b"\r\n") {
            Some(i) => pos + i,
            None => break,
        };
        let size_text = String::from_utf8_lossy(&body[pos..line_end]).trim().to_string();
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("0").trim(), 16).unwrap_or(0);
        pos = line_end + 2;
        if size == 0 { break; }
        let end = (pos + size).min(body.len());
        out.extend_from_slice(&body[pos..end]);
        pos = end + 2; // 跳过块尾 CRLF
    }
    Ok(String::from_utf8_lossy(&out).to_string())
}

#[tauri::command]
pub fn render_cancel(state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.cancel();
    Ok(())
}

/* 多段拼接：序列器（Sequencer）按顺序渲染每一段后，用 concat 合成一条成片。
 * 各段参数一致时直接 stream copy（快）；不一致则重编码兜底。
 * audio_path 可选：整条时间线只铺一条配乐。 */
#[derive(Clone, Serialize)]
pub struct DoctorItem {
    pub ok: bool,
    pub label: String,
    pub detail: String,
}

fn enc_name(e: Encoder) -> &'static str {
    match e {
        Encoder::X264 => "libx264（最优）",
        Encoder::OpenH264 => "libopenh264（内置 LGPL 版）",
        Encoder::MediaFoundation => "h264_mf（Windows 硬件编码）",
        Encoder::Mpeg4 => "mpeg4（兜底，兼容性略差）",
    }
}

/* 出片自检：不只是列环境参数，而是真的用当前工程渲 3 帧、编出 MP4 再验大小。
 * 用户点一下就能确认「这个工程现在到底能不能出片」，不用等整条片子渲完才知道。 */
#[tauri::command]
pub fn doctor(
    app: AppHandle,
    project_dir: String,
    html: Option<String>,
    comp: Option<Comp>,
) -> Result<Vec<DoctorItem>, String> {
    let mut out: Vec<DoctorItem> = Vec::new();

    let browser = find_browser();
    out.push(DoctorItem {
        ok: browser.is_some(),
        label: "无头浏览器".into(),
        detail: browser.map(|(p, k)| format!("{} · {}", k, p))
            .unwrap_or_else(|| "未找到 Edge / Chrome，逐帧截图无法进行".into()),
    });

    let ffmpeg = find_ffmpeg();
    out.push(DoctorItem {
        ok: ffmpeg.is_some(),
        label: "ffmpeg".into(),
        detail: ffmpeg.clone().unwrap_or_else(|| "未找到 ffmpeg.exe（应随应用一同安装）".into()),
    });
    if let Some(f) = &ffmpeg {
        out.push(DoctorItem { ok: true, label: "H.264 编码器".into(), detail: enc_name(pick_encoder(f)).into() });
    }

    // 工程 out/ 与系统临时目录都要能写，否则渲染到一半才失败
    let probe = PathBuf::from(&project_dir).join("out").join(format!(".doctor-{}", next_seq()));
    let writable = (|| -> std::io::Result<()> {
        if let Some(p) = probe.parent() { std::fs::create_dir_all(p)?; }
        std::fs::write(&probe, b"ok")?;
        std::fs::remove_file(&probe)?;
        Ok(())
    })().is_ok();
    out.push(DoctorItem {
        ok: writable,
        label: "工程输出目录可写".into(),
        detail: if writable { probe.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default() } else { "无法写入 out/，检查磁盘权限或剩余空间".into() },
    });

    match (html.filter(|h| !h.is_empty()), comp, ffmpeg) {
        (Some(h), Some(c), Some(_f)) => {
            let mut sc = c.clone();
            sc.duration_in_frames = sc.duration_in_frames.clamp(1, 3);
            let tmp = std::env::temp_dir()
                .join(format!("tempus-doctor-{}-{}.mp4", std::process::id(), next_seq()));
            let req = RenderReq {
                html: h,
                comp: sc.clone(),
                out_path: tmp.to_string_lossy().to_string(),
                crf: 22,
                project_dir: project_dir.clone(),
                audio_path: None,
                parallel: Some(1),
                fast_frames: Some(true),
                resume: Some(false),
                range: None,
                enc_threads: None,
            };
            let cancel = Arc::new(AtomicBool::new(false));
            match render_dispatch(app, &cancel, req) {
                Ok(p) => {
                    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    out.push(DoctorItem {
                        ok: size > 0,
                        label: "试渲 3 帧并编出 MP4".into(),
                        detail: if size > 0 {
                            format!("通过 · {}×{} · {}fps · 实际产出 {} 字节（临时文件已删）",
                                sc.width, sc.height, sc.fps, size)
                        } else { "产出文件为 0 字节，编码链有问题".into() },
                    });
                    let _ = std::fs::remove_file(&p);
                }
                Err(e) => out.push(DoctorItem { ok: false, label: "试渲 3 帧并编出 MP4".into(), detail: e }),
            }
            let _ = std::fs::remove_file(&tmp);
        }
        _ => out.push(DoctorItem {
            ok: true,
            label: "试渲 3 帧并编出 MP4".into(),
            detail: "跳过：当前工程还没编译出画面（先打开工程并编译一次）".into(),
        }),
    }
    Ok(out)
}

#[tauri::command]
pub fn video_concat(paths: Vec<String>, out: String, audio_path: Option<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Err("没有可拼接的片段".into());
    }
    let ffmpeg = find_ffmpeg().ok_or_else(|| "未找到 ffmpeg.exe（应随应用一同安装）".to_string())?;
    // 唯一目录：并行渲染 / 多次导出可能同时调 concat，共用目录会互相删 list.txt
    let work = std::env::temp_dir().join(format!("tempus-concat-{}-{}", std::process::id(), next_seq()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;

    let list = work.join("list.txt");
    let mut body = String::new();
    for p in &paths {
        let norm = p.replace('\\', "/").replace('\'', "'\\''");
        body.push_str(&format!("file '{}'\n", norm));
    }
    std::fs::write(&list, body).map_err(|e| e.to_string())?;

    let joined = work.join("joined.mp4");
    let run = |args: &[&std::ffi::OsStr]| -> Result<(), String> {
        let o = Command::new(&ffmpeg)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("ffmpeg 启动失败：{}", e))?;
        if o.status.success() { Ok(()) }
        else { Err(format!("ffmpeg 执行失败：{}", error_tail(&String::from_utf8_lossy(&o.stderr), 600))) }
    };

    // 1) 直接拼接（同编码/同尺寸时最快）
    let copy_ok = run(&[
        std::ffi::OsStr::new("-y"),
        std::ffi::OsStr::new("-f"), std::ffi::OsStr::new("concat"),
        std::ffi::OsStr::new("-safe"), std::ffi::OsStr::new("0"),
        std::ffi::OsStr::new("-i"), list.as_os_str(),
        std::ffi::OsStr::new("-c"), std::ffi::OsStr::new("copy"),
        joined.as_os_str(),
    ]).is_ok();

    let base = if copy_ok {
        joined.clone()
    } else {
        // 2) 兜底：重编码（尺寸/帧率不一致时）——同样按本机可用编码器来
        let reenc = work.join("rejoined.mp4");
        let mut cmd: Vec<String> = vec![
            "-y".into(), "-f".into(), "concat".into(),
            "-safe".into(), "0".into(),
            "-i".into(), list.to_string_lossy().to_string(),
        ];
        cmd.extend(encoder_args(pick_encoder(&ffmpeg), 20));
        cmd.push(reenc.to_string_lossy().to_string());
        let os: Vec<&std::ffi::OsStr> = cmd.iter().map(|s| std::ffi::OsStr::new(s.as_str())).collect();
        run(&os)?;
        reenc
    };

    if let Some(a) = audio_path.filter(|p| !p.trim().is_empty()) {
        run(&[
            std::ffi::OsStr::new("-y"),
            std::ffi::OsStr::new("-i"), base.as_os_str(),
            std::ffi::OsStr::new("-i"), std::ffi::OsStr::new(&a),
            std::ffi::OsStr::new("-c:v"), std::ffi::OsStr::new("copy"),
            std::ffi::OsStr::new("-c:a"), std::ffi::OsStr::new("aac"),
            std::ffi::OsStr::new("-b:a"), std::ffi::OsStr::new("192k"),
            std::ffi::OsStr::new("-af"), std::ffi::OsStr::new("apad"),
            std::ffi::OsStr::new("-shortest"),
            std::ffi::OsStr::new("-movflags"), std::ffi::OsStr::new("+faststart"),
            std::ffi::OsStr::new(&out),
        ])?;
    } else {
        std::fs::copy(&base, &out).map_err(|e| format!("输出失败：{}", e))?;
    }
    let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    if size == 0 { return Err("拼接后未产出有效 MP4（文件为 0 字节）".into()); }

    let _ = std::fs::remove_dir_all(&work);
    Ok(())
}

#[cfg(test)]
mod media_injection_tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos()).unwrap_or(0);
        let p = std::env::temp_dir().join(format!("tempus-test-{}-{}-{}", tag, std::process::id(), n));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn file_url_percent_encodes_space_and_unicode() {
        let u = file_url(Path::new("D:/我的 素材/a.png"));
        assert!(u.starts_with("file:///D:/"));
        assert!(u.contains("%20"));
        assert!(u.contains("%E6%88%91"), "中文应转成 UTF-8 百分号编码：{}", u);
        assert!(!u.contains(' '));
    }

    #[test]
    fn export_table_scans_assets_and_skips_node_modules() {
        let root = temp_root("media");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("assets/a b.png"), b"x").unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        std::fs::write(root.join("node_modules/ignore.png"), b"x").unwrap();

        let table = export_media_table(&root.to_string_lossy());
        assert!(table.contains_key("assets/a b.png"));
        assert!(!table.contains_key("node_modules/ignore.png"));
        assert!(table.get("assets/a b.png").and_then(|v| v.as_str()).unwrap().contains("%20"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn injection_replaces_preview_blob_table_before_vendor() {
        let root = temp_root("inject");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("assets/cover.png"), b"x").unwrap();
        let html = r#"<html><head><script>window.__MEDIA={"assets/cover.png":"blob:http://x"};</script><script>vendor</script></head><body></body></html>"#;

        let out = inject_media_table(html, &root.to_string_lossy());
        assert!(!out.contains("blob:http://x"), "旧的预览 blob 表必须被剥掉");
        assert!(out.contains("file:///"), "必须注入 file:/// 素材表");
        let media_pos = out.find("window.__MEDIA=").unwrap();
        let vendor_pos = out.find("<script>vendor</script>").unwrap();
        assert!(media_pos < vendor_pos, "素材表必须在 vendor 之前生效");
        let _ = std::fs::remove_dir_all(&root);
    }
}

