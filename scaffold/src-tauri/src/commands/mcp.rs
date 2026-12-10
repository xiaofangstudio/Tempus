use serde_json::{json, Value};
use std::io::prelude::*;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;
use tauri::Manager;

use crate::AppState;

/* 内置 MCP 服务（Streamable HTTP）：
 * AI 客户端 POST http://127.0.0.1:<port>/mcp 即可读写工程、列出合成、发起渲染。
 * 方法仅支持本机回环，无任何外网行为。 */

static MCP_STOP: AtomicBool = AtomicBool::new(false);
static TOKEN_SEQ: AtomicU64 = AtomicU64::new(0);

/* 本地 MCP 口令：进程内一次性随机串。
 * 不引 rand 依赖；nanos + 原子序号做 XOR 混淆，足够阻止同机随手扫端口。
 * 每次启动重新生成，停止即失效。 */
pub fn make_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut x = nanos ^ seq.rotate_left(17) ^ 0x9e3779b97f4a7c15;
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    x ^= x >> 31;
    format!("tps_{:016x}{:08x}", x, seq as u32)
}

fn query_token(path: &str) -> Option<&str> {
    let q = path.split_once('?')?.1;
    for pair in q.split('&') {
        let (k, v) = pair.split_once('=')?;
        if k == "token" || k == "t" {
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn token_ok(headers: &std::collections::HashMap<String, String>, path: &str, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    if let Some(v) = headers.get("authorization") {
        let v = v.trim();
        let raw = v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")).unwrap_or(v);
        if raw == token {
            return true;
        }
    }
    if headers.get("x-api-key").map(|v| v.trim()) == Some(token) {
        return true;
    }
    query_token(path) == Some(token)
}

fn find_subseq(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

type Request = (String, String, std::collections::HashMap<String, String>, String);

/* 完整读取一个 HTTP 请求：先取头部，再按 Content-Length 补齐 body。
 * 旧实现只读一次 64KB，AI 写的大文件请求会被截断成非法 JSON。 */
fn read_request(stream: &mut std::net::TcpStream) -> Option<Request> {
    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut tmp = [0u8; 16384];
    let header_end;
    loop {
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 { return None; }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(p) = find_subseq(&buf, b"\r\n\r\n") { header_end = p; break; }
        if buf.len() > 8 * 1024 * 1024 { return None; }
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.lines();
    let request_line = lines.next()?.to_string();
    let mut headers = std::collections::HashMap::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let content_length: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut body: Vec<u8> = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 { break; }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_length);
    let body_str = String::from_utf8_lossy(&body).to_string();
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next().unwrap_or("/").to_string();
    Some((method, path, headers, body_str))
}

fn write_response(
    stream: &mut std::net::TcpStream,
    status: u16,
    content_type: &str,
    extra: &[(&str, String)],
    payload: &str,
) {
    let reason = match status {
        200 => "OK", 202 => "Accepted", 204 => "No Content",
        400 => "Bad Request", 401 => "Unauthorized", 404 => "Not Found", 405 => "Method Not Allowed", _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nAccess-Control-Allow-Headers: content-type, accept, authorization, x-api-key, mcp-session-id, mcp-protocol-version\r\nAccess-Control-Expose-Headers: mcp-session-id, mcp-protocol-version\r\n",
        status, reason, content_type
    );
    for (k, v) in extra {
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    head.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(payload.as_bytes());
    let _ = stream.flush();
}

pub fn start_server(app: tauri::AppHandle, port: u16, token: String) -> Result<u16, String> {
    MCP_STOP.store(false, Ordering::SeqCst);
    let listener = TcpListener::bind(format!("127.0.0.1:{}", port))
        .map_err(|e| format!("端口 {} 占用：{}", port, e))?;
    let actual_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if MCP_STOP.load(Ordering::SeqCst) { break; }
            let mut stream = match stream { Ok(s) => s, Err(_) => continue };
            let app = app.clone();
            let token = token.clone();
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(20)));
                let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(20)));
                let Some((method, path, headers, body)) = read_request(&mut stream) else { return };

                if method == "OPTIONS" {
                    write_response(&mut stream, 204, "text/plain", &[], "");
                    return;
                }
                if method == "GET" && (path == "/health" || path.starts_with("/health?")) {
                    write_response(&mut stream, 200, "application/json", &[],
                        &json!({ "ok": true, "server": "tempus", "transport": "streamable-http", "auth": "token" }).to_string());
                    return;
                }
                /* 除了健康检查，所有 /mcp 请求都必须带本次口令：
                 * Authorization: Bearer <token>、X-API-Key，或 ?token=<token>。 */
                if !token_ok(&headers, &path, &token) {
                    write_response(&mut stream, 401, "application/json",
                        &[("WWW-Authenticate", "Bearer".to_string())],
                        &json!({ "error": "unauthorized", "code": -32001, "hint": "在 Tempus 右侧 MCP 面板复制完整配置，口令随服务启动生成" }).to_string());
                    return;
                }
                /* Streamable HTTP 规范允许服务端不提供 GET SSE 流，但必须回 405；
                 * 客户端据此知道走 POST-only 即可。回 404 会让部分客户端直接判死。 */
                if method == "GET" {
                    write_response(&mut stream, 405, "application/json",
                        &[("Allow", "POST, OPTIONS".to_string())],
                        &json!({ "error": "SSE stream not offered; use POST /mcp", "code": -32000 }).to_string());
                    return;
                }
                if method != "POST" || !(path == "/mcp" || path.starts_with("/mcp?")) {
                    write_response(&mut stream, 404, "application/json", &[],
                        &json!({ "error": "仅支持 POST /mcp 与 GET /health" }).to_string());
                    return;
                }
                let proto = ("MCP-Protocol-Version", "2025-06-18".to_string());
                match handle_body(&app, &body) {
                    Some(v) => write_response(&mut stream, 200, "application/json", &[proto], &v.to_string()),
                    None => write_response(&mut stream, 202, "application/json", &[proto], ""),
                }
            });
        }
    });
    Ok(actual_port)
}

/* 批量 JSON-RPC：数组请求逐个处理，全部是通知时回 202 */
fn handle_body(app: &tauri::AppHandle, body: &str) -> Option<Value> {
    let msg: Value = serde_json::from_str(body).ok()?;
    match msg {
        Value::Array(items) => {
            let mut outs = Vec::new();
            for m in items {
                if let Some(v) = handle_rpc(app, m) { outs.push(v); }
            }
            if outs.is_empty() { None } else { Some(Value::Array(outs)) }
        }
        m => handle_rpc(app, m),
    }
}

fn handle_rpc(app: &tauri::AppHandle, msg: Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str())?.to_string();

    // notification（无 id）：初始化完成通知等
    if id.is_none() {
        return None;
    }
    let requested_version = msg
        .pointer("/params/protocolVersion")
        .and_then(|v| v.as_str())
        .map(String::from);
    let result = match method.as_str() {
        "initialize" => {
            // 客户端要什么版本就回什么版本（限已知集合），否则回我们最新的
            let version = match requested_version.as_deref() {
                Some("2025-06-18") | Some("2025-03-26") | Some("2024-11-05") => requested_version.unwrap(),
                _ => "2025-06-18".to_string(),
            };
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "tempus", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Tempus 编码动效工作室：人写/机写场景代码，逐帧渲染成 MP4。先看清工程入口再选写法：入口是 .co 就是 Copper 工程，动手前先 read_skill『tempus-copper.md』——Copper 的关键字全是 fn/str/int/list/dict/while 这些英文词，调用必须带括号（title(\"x\")），中文只出现在字符串和注释里；Tempus 对 Copper 只加函数（都在 lib/tempus.co），不加关键字、不加语法，不要自己发明写法。入口是 .tsx 才按 React 场景读『tempus-api.md』。动效方法论用 list_skills / read_skill 获取。音乐卡点必须先 analyze_audio：它会返回 BPM、每拍/每个音头的准确视频帧号；Copper 里把这些帧号换成秒传给 at()/page()，禁止猜 BPM。write_file 会自动触发应用内预览重编译；开启『AI 实况跟随』时还会把应用拉到前台并回放增删。"
            })
        }
        // MCP 协议要求 tools 是数组；TOOLS 常量为了给界面展示存的是 JSON 文本
        "tools/list" => json!({
            "tools": serde_json::from_str::<Value>(TOOLS).unwrap_or_else(|_| json!([]))
        }),
        "tools/call" => {
            let state = app.state::<AppState>();
            match tool_call(app, &state, &msg) {
                Ok(v) => json!({ "content": [ { "type": "text", "text": v } ] }),
                Err(e) => json!({ "content": [ { "type": "text", "text": e } ], "isError": true }),
            }
        }
        "ping" => json!({}),
        other => return Some(json!({
            "jsonrpc": "2.0", "id": id,
            "error": { "code": -32601, "message": format!("未知方法：{}", other) }
        })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn project_dir(state: &tauri::State<AppState>) -> PathBuf {
    PathBuf::from(state.project_dir.lock().map(|g| g.clone()).unwrap_or_default())
}

fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let p = root.join(rel);
    if !p.starts_with(root) {
        return Err("路径越出工程目录".into());
    }
    Ok(p)
}

fn asset_kind(name: &str) -> Option<&'static str> {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "mp3" | "wav" | "ogg" | "m4a" | "aac" | "flac" | "opus" | "weba" | "aiff" | "aif" => Some("audio"),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "svg" => Some("image"),
        "mp4" | "webm" => Some("video"),
        "woff" | "woff2" | "ttf" | "otf" => Some("font"),
        _ => None,
    }
}

fn walk_assets(root: &Path, dir: &Path, depth: u32, out: &mut Vec<Value>) {
    if depth > 4 || out.len() >= 200 { return; }
    let Ok(rd) = std::fs::read_dir(dir) else { return; };
    for e in rd.flatten() {
        if out.len() >= 200 { return; }
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if name.starts_with('.') || matches!(name.as_str(),
                "node_modules" | "out" | "dist" | "target" | "src-tauri" | "public") { continue; }
            walk_assets(root, &p, depth + 1, out);
            continue;
        }
        let Some(kind) = asset_kind(&name) else { continue; };
        let Ok(rel) = p.strip_prefix(root) else { continue; };
        out.push(json!({
            "path": rel.to_string_lossy().replace('\\', "/"),
            "kind": kind,
            "size": e.metadata().map(|m| m.len()).unwrap_or(0)
        }));
    }
}

/* 给目标文件找不冲突的名字：foo.png → foo-1.png */
fn unique_path(p: PathBuf) -> PathBuf {
    if !p.exists() { return p; }
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("asset").to_string();
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_string();
    for i in 1..1000 {
        let name = if ext.is_empty() { format!("{}-{}", stem, i) } else { format!("{}-{}.{}", stem, i, ext) };
        let cand = p.with_file_name(name);
        if !cand.exists() { return cand; }
    }
    p
}


/* ---------- 前端请求桥 ----------
 * create_file（模板在前端）、set_theme（存在 localStorage）只有前端能做。
 * 后端发 mcp-request，等前端 mcp_respond；超时就如实报错，不假装成功。 */
fn ask_frontend(
    app: &tauri::AppHandle,
    state: &tauri::State<AppState>,
    kind: &str,
    args: Value,
    secs: u64,
) -> Result<Value, String> {
    let id = state.mcp_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    state
        .mcp_pending
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, tx);

    let ok = app
        .emit("mcp-request", json!({ "reqId": id, "kind": kind, "args": args }))
        .is_ok();
    if !ok {
        state.mcp_pending.lock().map_err(|e| e.to_string())?.remove(&id);
        return Err("应用窗口不可用，无法执行（请先在 Tempus 里打开工程）".into());
    }

    let got = rx.recv_timeout(std::time::Duration::from_secs(secs));
    state.mcp_pending.lock().map_err(|e| e.to_string())?.remove(&id);
    match got {
        Ok(s) => serde_json::from_str::<Value>(&s)
            .map_err(|e| format!("前端返回的不是 JSON：{}", e)),
        Err(_) => Err(format!("等待应用响应超时（{} 秒）—— 工程窗口可能没打开", secs)),
    }
}

/* 画幅预设（与前端 core/frame.ts 保持一致；ffmpeg 要求偶数边长） */
fn presets() -> Vec<(&'static str, u32, u32)> {
    vec![
        ("16:9", 1920, 1080),
        ("9:16", 1080, 1920),
        ("1:1", 1080, 1080),
        ("4:5", 1080, 1350),
        ("2.39:1", 1920, 804),
        ("4:3", 1440, 1080),
    ]
}

fn even(n: u32) -> u32 {
    if n % 2 == 0 { n } else { n + 1 }
}

fn tool_call(app: &tauri::AppHandle, state: &tauri::State<AppState>, msg: &Value) -> Result<String, String> {
    let name = msg.pointer("/params/name").and_then(|n| n.as_str()).ok_or("缺少 tools/call name")?;
    let args = msg.pointer("/params/arguments").cloned().unwrap_or(json!({}));
    let root = project_dir(state);
    match name {
        "project_info" => {
            let p = root.join("project.json");
            let raw = std::fs::read_to_string(&p).map_err(|e| format!("读取 project.json 失败：{}", e))?;
            let comps = state.comps.lock().map_err(|e| e.to_string())?;
            Ok(json!({
                "project": serde_json::from_str::<Value>(&raw).unwrap_or(json!({})),
                "path": root.to_string_lossy(),
                "compositions": &*comps,
            }).to_string())
        }
        "list_files" => {
            let out = walk_tree(&root, &root, 0, 4)?;
            Ok(json!({ "files": out }).to_string())
        }
        "list_assets" => {
            let mut assets = Vec::new();
            walk_assets(&root, &root, 0, &mut assets);
            Ok(json!({ "assets": assets }).to_string())
        }
        "analyze_audio" => {
            /* AI 的耳朵：交给前端 WebAudio 解码（mp3/m4a/flac 都走系统解码器），
             * 返回 BPM、拍点、音头、波形与三频段能量，帧号按目标合成帧率算好。 */
            let rel = args.get("path").and_then(|p| p.as_str()).ok_or("缺少 path（工程内音频相对路径）")?;
            let norm = rel.replace('\\', "/");
            let p = safe_join(&root, &norm)?;
            if !p.is_file() { return Err(format!("音频不存在：{}", rel)); }
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if asset_kind(name) != Some("audio") {
                return Err(format!("不是支持的音频格式：{}", name));
            }
            let fps = args.get("fps").and_then(|v| v.as_u64()).unwrap_or_else(|| {
                std::fs::read_to_string(root.join("project.json")).ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .and_then(|v| v.get("fps").and_then(|f| f.as_u64()))
                    .unwrap_or(30)
            }).clamp(1, 120);
            let bpm_hint = args.get("bpm_hint").and_then(|v| v.as_f64());
            let res = ask_frontend(
                app, state, "analyze_audio",
                json!({ "path": norm, "fps": fps, "bpm_hint": bpm_hint }), 40,
            )?;
            Ok(res.to_string())
        }
        "import_asset" => {
            let source = args.get("source_path").and_then(|p| p.as_str()).ok_or("缺少 source_path（系统绝对路径）")?;
            let src = PathBuf::from(source);
            if !src.is_file() { return Err(format!("文件不存在：{}", source)); }
            let name = src.file_name().and_then(|s| s.to_str()).ok_or("文件名无效")?.to_string();
            let kind = asset_kind(&name).ok_or("不支持的素材类型（图片/音频/视频/字体）")?;
            let size = std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
            if size > 64 * 1024 * 1024 { return Err("素材超过 64MB".into()); }
            let rel = args.get("path").and_then(|p| p.as_str())
                .map(|p| p.trim_start_matches('/').to_string())
                .unwrap_or_else(|| format!("assets/{}", name));
            let rel = if rel.ends_with('/') { format!("{}{}", rel, name) } else { rel };
            let dest = unique_path(safe_join(&root, &rel)?);
            if let Some(parent) = dest.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
            std::fs::copy(&src, &dest).map_err(|e| format!("复制失败：{}", e))?;
            let rel_out = dest.strip_prefix(&root).unwrap_or(&dest).to_string_lossy().replace('\\', "/");
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.emit("mcp-assets-changed", rel_out.clone());
            }
            Ok(json!({ "ok": true, "path": rel_out, "kind": kind, "size": size,
                "usage": format!("staticFile(\"{}\")", rel_out) }).to_string())
        }
        "delete_file" => {
            let rel = args.get("path").and_then(|p| p.as_str()).ok_or("缺少 path")?;
            let norm = rel.replace('\\', "/");
            if norm == "project.json" { return Err("project.json 不能删除".into()); }
            let p = safe_join(&root, rel)?;
            if !p.is_file() { return Err("只能删除工程内的普通文件".into()); }
            std::fs::remove_file(&p).map_err(|e| e.to_string())?;
            if let Some(w) = app.get_webview_window("main") {
                let ev = if asset_kind(&norm).is_some() { "mcp-assets-changed" } else { "mcp-file-changed" };
                let _ = w.emit(ev, norm);
            }
            Ok(json!({ "ok": true, "deleted": rel }).to_string())
        }
        "rename_file" => {
            let from = args.get("from").and_then(|p| p.as_str()).ok_or("缺少 from")?;
            let to = args.get("to").and_then(|p| p.as_str()).ok_or("缺少 to")?;
            if from.replace('\\', "/") == "project.json" { return Err("project.json 不能重命名".into()); }
            let a = safe_join(&root, from)?;
            let b = safe_join(&root, to)?;
            if !a.is_file() { return Err("from 不是工程内的普通文件".into()); }
            if b.exists() { return Err("目标已存在，拒绝覆盖".into()); }
            if let Some(parent) = b.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
            std::fs::rename(&a, &b).map_err(|e| e.to_string())?;
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.emit("mcp-assets-changed", to.replace('\\', "/"));
            }
            Ok(json!({ "ok": true, "from": from, "to": to }).to_string())
        }
        "read_file" => {
            let rel = args.get("path").and_then(|p| p.as_str()).ok_or("缺少 path")?;
            let p = safe_join(&root, rel)?;
            let text = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
            Ok(text)
        }
        "write_file" => {
            let rel = args.get("path").and_then(|p| p.as_str()).ok_or("缺少 path")?;
            let content = args.get("content").and_then(|c| c.as_str()).ok_or("缺少 content")?;
            let p = safe_join(&root, rel)?;
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            /* 旧文本一起发给前端：开了「AI 实况跟随」时用它做一次瞬时 diff，
             * 让用户看到 AI 到底加了什么、删了什么，而不是文件突然变了。 */
            let old = std::fs::read_to_string(&p).unwrap_or_default();
            std::fs::write(&p, content).map_err(|e| e.to_string())?;
            // 触发前端重新编译：向窗口发事件
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.emit("mcp-file-changed", json!({
                    "path": rel,
                    "old": old,
                    "new": content,
                    "action": "write"
                }));
            }
            Ok(json!({ "ok": true, "written": rel }).to_string())
        }
        "get_compositions" => {
            let comps = state.comps.lock().map_err(|e| e.to_string())?;
            let marks = state.marks.lock().map_err(|e| e.to_string())?;
            Ok(json!({ "compositions": &*comps, "marks": &*marks }).to_string())
        }
        "render_video" => {
            let comp_id = args.get("comp_id").and_then(|c| c.as_str()).ok_or("缺少 comp_id")?;
            let out_path = args.get("out_path").and_then(|o| o.as_str()).map(String::from);
            let crf = args.get("crf").and_then(|c| c.as_u64()).unwrap_or(20) as u32;
            let doc = {
                let docs = state.docs.lock().map_err(|e| e.to_string())?;
                docs.get(comp_id).cloned().ok_or(format!("合成 {} 不存在或尚未编译（请在应用里先打开工程并编译一次）", comp_id))?
            };
            let comps = state.comps.lock().map_err(|e| e.to_string())?;
            let comp = comps.iter().find(|c| c.id == comp_id).cloned().ok_or("合成不存在")?;
            drop(comps);
            let out = out_path.unwrap_or_else(|| root.join("out").join(format!("{}.mp4", comp_id)).to_string_lossy().to_string());
            let req = crate::commands::render::RenderReq {
                html: doc,
                comp: crate::commands::render::Comp {
                    id: comp.id.clone(),
                    width: comp.width,
                    height: comp.height,
                    fps: comp.fps,
                    duration_in_frames: comp.durationInFrames,
                },
                out_path: out,
                crf,
                project_dir: root.to_string_lossy().to_string(),
                audio_path: None,
                parallel: None,
                fast_frames: None,
                resume: None,
                range: None,
                enc_threads: None,
            };
            // 复用渲染管线（阻塞直到完成）；渲染进度同样发 render-progress 事件
            let app2 = app.clone();
            let res = crate::commands::render::render_export_sync(app2, req);
            res
        }
        "export_still" => {
            let comp_id = args.get("comp_id").and_then(|c| c.as_str()).ok_or("缺少 comp_id")?;
            let frame = args.get("frame").and_then(|f| f.as_u64()).unwrap_or(0) as u32;
            let doc = {
                let docs = state.docs.lock().map_err(|e| e.to_string())?;
                docs.get(comp_id).cloned().ok_or(format!("合成 {} 不存在或尚未编译", comp_id))?
            };
            let comps = state.comps.lock().map_err(|e| e.to_string())?;
            let comp = comps.iter().find(|c| c.id == comp_id).cloned().ok_or("合成不存在")?;
            drop(comps);
            let f = frame.min(comp.durationInFrames.saturating_sub(1));
            let out = args.get("out_path").and_then(|o| o.as_str()).map(String::from)
                .unwrap_or_else(|| root.join("out").join(format!("{}-{}.png", comp_id, f)).to_string_lossy().to_string());
            let req = crate::commands::render::RenderReq {
                html: doc,
                comp: crate::commands::render::Comp {
                    id: comp.id.clone(), width: comp.width, height: comp.height,
                    fps: comp.fps, duration_in_frames: comp.durationInFrames,
                },
                out_path: out.clone(),
                crf: 20,
                project_dir: root.to_string_lossy().to_string(),
                audio_path: None, parallel: None, fast_frames: None,
                resume: None, range: None, enc_threads: None,
            };
            crate::commands::render::render_still_sync(req, f, &out)
        }
        "list_skills" => {
            let skills = crate::commands::skills::load_index().unwrap_or_default();
            Ok(json!({ "skills": skills }).to_string())
        }
        "read_skill" => {
            let file = args.get("file").and_then(|f| f.as_str()).ok_or("缺少 file")?;
            let text = crate::commands::skills::read_by_file(file)?;
            Ok(text)
        }

        /* ---- 新建文件：模板在前端，走请求桥 ---- */
        "create_file" => {
            let rel = args.get("path").and_then(|p| p.as_str()).ok_or("缺少 path")?;
            let kind = args.get("kind").and_then(|k| k.as_str()).unwrap_or("visual");
            if kind != "visual" && kind != "audio" {
                return Err("kind 只能是 visual（画面）或 audio（音频）".into());
            }
            let res = ask_frontend(
                app, state, "create_file",
                json!({ "path": rel, "kind": kind }), 12,
            )?;
            Ok(res.to_string())
        }

        /* ---- 画幅：project.json 后端直接写，UI 用事件同步 ---- */
        "set_frame" => {
            let mut w = args.get("width").and_then(|v| v.as_u64()).map(|v| v as u32);
            let mut h = args.get("height").and_then(|v| v.as_u64()).map(|v| v as u32);
            let preset = args.get("preset").and_then(|v| v.as_str());
            let mut frame_id: Option<String> = None;
            if let Some(p) = preset {
                let hit = presets().into_iter().find(|(id, _, _)| *id == p);
                match hit {
                    Some((id, pw, ph)) => { w = Some(pw); h = Some(ph); frame_id = Some(id.to_string()); }
                    None => return Err(format!("未知画幅预设 {}（可用：{}）", p,
                        presets().iter().map(|(i, _, _)| *i).collect::<Vec<_>>().join(", "))),
                }
            }
            let w = w.ok_or("缺少 width/height 或 preset")?;
            let h = h.ok_or("缺少 width/height 或 preset")?;
            if !(16..=7680).contains(&w) || !(16..=7680).contains(&h) {
                return Err("宽高需在 16 ~ 7680 之间".into());
            }
            let w = even(w);
            let h = even(h);

            let p = root.join("project.json");
            let raw = std::fs::read_to_string(&p).map_err(|e| format!("读取 project.json 失败：{}", e))?;
            let mut meta: Value = serde_json::from_str(&raw).map_err(|e| format!("project.json 不是合法 JSON：{}", e))?;
            let fps_out = {
                let obj = meta.as_object_mut().ok_or("project.json 不是对象")?;
                obj.insert("width".into(), json!(w));
                obj.insert("height".into(), json!(h));
                obj.insert("frame".into(), json!(frame_id.clone().unwrap_or_else(|| format!("{}x{}", w, h))));
                if let Some(fps) = args.get("fps").and_then(|v| v.as_u64()) {
                    if (1..=120).contains(&fps) { obj.insert("fps".into(), json!(fps as u32)); }
                }
                obj.get("fps").cloned().unwrap_or(json!(30))
            };
            std::fs::write(&p, serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?)
                .map_err(|e| format!("写入 project.json 失败：{}", e))?;
            /* 通知界面刷新（meta 变了，新建文件的模板尺寸也跟着变） */
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.emit("mcp-frame-changed", json!({ "width": w, "height": h }));
            }
            Ok(json!({
                "ok": true, "width": w, "height": h, "fps": fps_out,
                "frame": frame_id.clone().unwrap_or_else(|| format!("{}x{}", w, h)),
                "note": "已写入 project.json。已有合成里写死的 width/height 不会被改，新建文件与导出会用新画幅。"
            }).to_string())
        }

        /* ---- 主题：存在前端 localStorage，走请求桥 ---- */
        "set_theme" => {
            let t = args.get("theme").and_then(|v| v.as_str()).unwrap_or("toggle");
            if !["light", "dark", "toggle"].contains(&t) {
                return Err("theme 只能是 light / dark / toggle".into());
            }
            let res = ask_frontend(app, state, "set_theme", json!({ "theme": t }), 8)?;
            Ok(res.to_string())
        }

        /* ---- 多段合并渲染：按给定顺序逐段渲染再拼接（等价界面里的「序列器」） ---- */
        "sequencer_render" => {
            let ids = args.get("comp_ids").and_then(|v| v.as_array()).ok_or("缺少 comp_ids（数组，顺序即播放顺序）")?;
            let ids: Vec<String> = ids.iter().filter_map(|v| v.as_str().map(String::from)).collect();
            if ids.is_empty() {
                return Err("comp_ids 不能为空".into());
            }
            let crf = args.get("crf").and_then(|c| c.as_u64()).unwrap_or(20) as u32;
            let parallel = args.get("parallel").and_then(|c| c.as_u64()).map(|v| v as u32);
            let audio = args.get("audio_path").and_then(|a| a.as_str()).map(String::from)
                .filter(|s| !s.trim().is_empty());

            let state_docs = state.docs.lock().map_err(|e| e.to_string())?;
            let comps = state.comps.lock().map_err(|e| e.to_string())?;
            let picked: Vec<(String, crate::commands::render::Comp, String)> = ids
                .iter()
                .map(|id| {
                    let c = comps.iter().find(|c| &c.id == id)
                        .ok_or_else(|| format!("合成 {} 不存在或尚未编译", id))?;
                    let d = state_docs.get(id)
                        .ok_or_else(|| format!("合成 {} 尚未编译（请在应用里打开工程并编译一次）", id))?;
                    Ok((id.clone(), crate::commands::render::Comp {
                        id: c.id.clone(), width: c.width, height: c.height,
                        fps: c.fps, duration_in_frames: c.durationInFrames,
                    }, d.clone()))
                })
                .collect::<Result<Vec<_>, String>>()?;
            drop(state_docs);
            drop(comps);

            let out_dir = PathBuf::from(&root).join("out");
            std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let out_path = args.get("out_path").and_then(|o| o.as_str()).map(String::from)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| out_dir.join(format!("sequence-{}.mp4", stamp)).to_string_lossy().to_string());

            let mut segs: Vec<String> = Vec::new();
            let mut total_frames = 0u32;
            for (i, (id, comp, doc)) in picked.iter().enumerate() {
                let seg = out_dir.join(format!(".seq-{}.mp4", i)).to_string_lossy().to_string();
                let req = crate::commands::render::RenderReq {
                    html: doc.clone(),
                    comp: comp.clone(),
                    out_path: seg.clone(),
                    crf,
                    project_dir: root.to_string_lossy().to_string(),
                    audio_path: None,       // 音频统一在最后 concat 时混一次
                    parallel,
                    fast_frames: None,
                    resume: None,
                    range: None,
                    enc_threads: None,
                };
                crate::commands::render::render_export_sync(app.clone(), req)
                    .map_err(|e| format!("第 {} 段（{}）渲染失败：{}", i + 1, id, e))?;
                total_frames += comp.duration_in_frames;
                segs.push(seg);
            }

            crate::commands::render::video_concat(segs.clone(), out_path.clone(), audio.clone())
                .map_err(|e| format!("拼接失败：{}", e))?;

            Ok(json!({
                "ok": true,
                "out_path": out_path,
                "segments": ids,
                "segment_files": segs,
                "total_frames": total_frames,
                "audio": audio
            }).to_string())
        }

        other => Err(format!("未知工具：{}", other)),
    }
}

fn walk_tree(root: &Path, dir: &Path, depth: usize, max: usize) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    if depth > max { return Ok(out); }
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "out" || name == "node_modules" || name == "target" { continue; }
        let p = e.path();
        let rel = p.strip_prefix(root).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/");
        if p.is_dir() {
            out.push(json!({ "path": rel, "type": "dir" }));
            out.extend(walk_tree(root, &p, depth + 1, max)?);
        } else {
            out.push(json!({ "path": rel, "type": "file", "size": e.metadata().map(|m| m.len()).unwrap_or(0) }));
        }
    }
    Ok(out)
}

const TOOLS: &str = r#"[
  { "name": "project_info", "description": "获取 Tempus 工程信息：名称、入口、帧率、画布尺寸与已注册合成", "inputSchema": { "type": "object", "properties": {} } },
  { "name": "list_files", "description": "列出工程文件树（相对路径）", "inputSchema": { "type": "object", "properties": {} } },
  { "name": "read_file", "description": "读取工程内文件文本", "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] } },
  { "name": "write_file", "description": "写入工程内文件（会触发应用自动重新编译预览；开启 AI 实况跟随时还会前台回放改动）", "inputSchema": { "type": "object", "properties": { "path": { "type": "string" }, "content": { "type": "string" } }, "required": ["path", "content"] } },
  { "name": "get_compositions", "description": "列出全部合成（尺寸/帧率/时长）与标记", "inputSchema": { "type": "object", "properties": {} } },
  { "name": "render_video", "description": "渲染导出 MP4（阻塞直到完成）。comp_id 必填；out_path 可选（默认 工程/out/<id>.mp4）；crf 默认 20", "inputSchema": { "type": "object", "properties": { "comp_id": { "type": "string" }, "out_path": { "type": "string" }, "crf": { "type": "number" } }, "required": ["comp_id"] } },
  { "name": "list_skills", "description": "列出内置技能（动效方法论库）", "inputSchema": { "type": "object", "properties": {} } },
  { "name": "read_skill", "description": "读取指定技能全文（file 用 list_skills 返回的 file 字段）", "inputSchema": { "type": "object", "properties": { "file": { "type": "string" } }, "required": ["file"] } },
  { "name": "create_file", "description": "按内置模板新建文件（与应用里「新建文件」同一套模板，会自动带上工程画幅与帧率）。kind: visual=画面文件（Copper 工程下给 .co 模板，React 工程下给 registerComposition 骨架）/ audio=音频文件（Audio + 淡入淡出）；path 为工程内相对路径，如 src/scenes/Title.tsx 或 scenes/b.tsx 或 scenes/b.co", "inputSchema": { "type": "object", "properties": { "path": { "type": "string" }, "kind": { "type": "string", "enum": ["visual", "audio"] } }, "required": ["path"] } },
  { "name": "set_frame", "description": "设置工程画幅（写入 project.json）。可以传 preset（16:9 / 9:16 / 1:1 / 4:5 / 2.39:1 / 4:3），也可以传 width+height（自动取偶数），fps 可选。已有合成里写死的 width/height 不会被改。", "inputSchema": { "type": "object", "properties": { "preset": { "type": "string" }, "width": { "type": "number" }, "height": { "type": "number" }, "fps": { "type": "number" } } } },
  { "name": "set_theme", "description": "切换界面主题（浅色 / 暗色）。theme: light / dark / toggle（默认 toggle）", "inputSchema": { "type": "object", "properties": { "theme": { "type": "string", "enum": ["light", "dark", "toggle"] } } } },
  { "name": "sequencer_render", "description": "多段合并渲染（等价界面里的「序列器」）：按 comp_ids 给定顺序逐段渲染再拼接成一条成片。out_path 可选（默认 工程/out/sequence-<时间戳>.mp4）；crf 默认 20；parallel 为并行路数（1~8）；audio_path 可选，整条铺满。阻塞直到完成。", "inputSchema": { "type": "object", "properties": { "comp_ids": { "type": "array", "items": { "type": "string" } }, "out_path": { "type": "string" }, "crf": { "type": "number" }, "parallel": { "type": "number" }, "audio_path": { "type": "string" } }, "required": ["comp_ids"] } },
  { "name": "list_assets", "description": "列出工程素材（图片/音频/视频/字体），返回相对路径、类型与字节大小；用 staticFile(\"相对路径\") 引用", "inputSchema": { "type": "object", "properties": {} } },
  { "name": "analyze_audio", "description": "AI 的耳朵：分析工程内音频并返回 BPM、置信度、拍点（秒+视频帧号+小节拍序）、强拍、音头 onsets、480 点波形、低频/中频/高频能量（每 0.5 秒一点）。做音乐卡点、转场、文字踩点前必须先调用；用 beatFrames / onsetFrames 写 Sequence.from，不要猜 BPM。fps 不传则读 project.json。", "inputSchema": { "type": "object", "properties": { "path": { "type": "string", "description": "工程内音频相对路径，如 assets/bgm.mp3" }, "fps": { "type": "number", "description": "目标视频帧率，默认工程 fps" }, "bpm_hint": { "type": "number", "description": "已知 BPM 时可传，避免半速/倍速误判" } }, "required": ["path"] } },
  { "name": "import_asset", "description": "把系统里的素材复制进工程（默认 assets/），返回可直接用的 staticFile 路径。source_path 必须是绝对路径；path 可选，缺省按原文件名；重名自动加序号", "inputSchema": { "type": "object", "properties": { "source_path": { "type": "string" }, "path": { "type": "string" } }, "required": ["source_path"] } },
  { "name": "delete_file", "description": "删除工程内普通文件（project.json 不可删）。assets 删除会同步刷新素材表；源码删除会触发重编译", "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] } },
  { "name": "rename_file", "description": "重命名/移动工程内文件（不覆盖已有目标，project.json 不可改）", "inputSchema": { "type": "object", "properties": { "from": { "type": "string" }, "to": { "type": "string" } }, "required": ["from", "to"] } },
  { "name": "export_still", "description": "导出单帧无损 PNG（封面/缩略图/单帧检查）。comp_id 必填；frame 默认 0；out_path 可选（默认 工程/out/<id>-<frame>.png）", "inputSchema": { "type": "object", "properties": { "comp_id": { "type": "string" }, "frame": { "type": "number" }, "out_path": { "type": "string" } }, "required": ["comp_id"] } }
]"#;

#[tauri::command]
pub fn mcp_start(app: tauri::AppHandle, state: tauri::State<'_, AppState>, port: u32, project_dir: String) -> Result<serde_json::Value, String> {
    *state.project_dir.lock().map_err(|e| e.to_string())? = project_dir.clone();
    let token = make_token();
    *state.mcp_token.lock().map_err(|e| e.to_string())? = token.clone();
    let p = start_server(app, port as u16, token.clone())?;
    *state.mcp_port.lock().map_err(|e| e.to_string())? = p;
    crate::commands::logs::event("INFO", "mcp", "服务启动", &format!("127.0.0.1:{p}"));
    Ok(json!({ "port": p, "token": token }))
}

#[tauri::command]
pub fn mcp_stop(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let port = *state.mcp_port.lock().map_err(|e| e.to_string())?;
    if port != 0 {
        // 唤醒 accept 使监听线程退出并释放端口
        MCP_STOP.store(true, Ordering::SeqCst);
        let _ = std::net::TcpStream::connect(format!("127.0.0.1:{}", port));
        *state.mcp_port.lock().map_err(|e| e.to_string())? = 0;
        *state.mcp_token.lock().map_err(|e| e.to_string())? = String::new();
        crate::commands::logs::event("INFO", "mcp", "服务停止", &format!("port={port}"));
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_status(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    let port = *state.mcp_port.lock().map_err(|e| e.to_string())?;
    let token = state.mcp_token.lock().map_err(|e| e.to_string())?.clone();
    Ok(json!({ "running": port != 0, "port": port, "token": if port != 0 { token } else { String::new() } }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn h(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn accepts_bearer_api_key_and_query() {
        let t = "tps_deadbeef";
        assert!(token_ok(&h(&[("authorization", "Bearer tps_deadbeef")]), "/mcp", t));
        assert!(token_ok(&h(&[("x-api-key", "tps_deadbeef")]), "/mcp", t));
        assert!(token_ok(&h(&[]), "/mcp?token=tps_deadbeef", t));
        assert!(!token_ok(&h(&[("authorization", "Bearer nope")]), "/mcp", t));
        assert!(!token_ok(&h(&[]), "/mcp", ""));
    }

    #[test]
    fn token_is_unguessable_shape() {
        let a = make_token();
        let b = make_token();
        assert!(a.starts_with("tps_"));
        assert_ne!(a, b);
    }
}