use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

fn app_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("tempus"))
}

fn recent_file(app: &tauri::AppHandle) -> PathBuf {
    app_data_dir(app).join("recent.json")
}

fn unique_dir(base: &Path, name: &str) -> PathBuf {
    let mut candidate = base.join(name);
    let mut i = 2;
    while candidate.exists() {
        candidate = base.join(format!("{}-{}", name, i));
        i += 1;
    }
    candidate
}

#[derive(Deserialize)]
pub struct NewProjectArgs {
    pub dir: String,
    pub name: String,
    pub files: std::collections::HashMap<String, String>,
}

#[tauri::command]
pub fn project_new(app: tauri::AppHandle, args: NewProjectArgs) -> Result<String, String> {
    let base = Path::new(&args.dir);
    if !base.is_dir() {
        return Err(format!("目录不存在：{}", args.dir));
    }
    let safe_name = args.name.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "-");
    let proj = unique_dir(base, &safe_name);
    std::fs::create_dir_all(&proj).map_err(|e| e.to_string())?;
    for (rel, content) in &args.files {
        let p = proj.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&p, content).map_err(|e| e.to_string())?;
    }
    let path = proj.to_string_lossy().to_string();
    recent_push(app, path.clone(), safe_name)?;
    Ok(path)
}

#[tauri::command]
pub fn recent_get(app: tauri::AppHandle) -> Vec<RecentItem> {
    let p = recent_file(&app);
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RecentItem {
    pub name: String,
    pub path: String,
    #[serde(rename = "lastOpened")]
    pub last_opened: String,
}

#[tauri::command]
pub fn recent_push(app: tauri::AppHandle, path: String, name: String) -> Result<(), String> {
    let dir = app_data_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut list: Vec<RecentItem> = recent_get(app.clone());
    list.retain(|r| r.path != path);
    list.insert(0, RecentItem {
        name,
        path: path.clone(),
        last_opened: now_string(),
    });
    list.truncate(10);
    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    std::fs::write(recent_file(&app), json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn recent_remove(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let mut list: Vec<RecentItem> = recent_get(app.clone());
    list.retain(|r| r.path != path);
    let dir = app_data_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    std::fs::write(recent_file(&app), json).map_err(|e| e.to_string())
}

pub fn now_string() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    // 简单换算为 UTC 日期时间（不依赖外部库）
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let (y, mo, d) = civil_from_days(days as i64);
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", y, mo, d, (h + 8) % 24, m, s)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[tauri::command]
pub fn pick_folder(title: String) -> Option<String> {
    rfd::FileDialog::new().set_title(&title).pick_folder().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn pick_save_file(title: String, default_name: String, ext: String) -> Option<String> {
    let mut dlg = rfd::FileDialog::new().set_title(&title);
    if !default_name.is_empty() {
        dlg = dlg.set_file_name(&default_name);
    }
    if !ext.is_empty() {
        dlg = dlg.add_filter(&format!("*.{}", ext), &[&ext]);
    }
    dlg.save_file().map(|p| p.to_string_lossy().to_string())
}

/* 打开文件对话框（旧版导入工程包错用了“保存”对话框，选不到已有 .tempus） */
#[tauri::command]
pub fn pick_open_file(title: String, exts: Vec<String>) -> Option<String> {
    let mut dlg = rfd::FileDialog::new().set_title(&title);
    for e in &exts {
        dlg = dlg.add_filter(&format!("*.{}", e), &[e.as_str()]);
    }
    dlg.pick_file().map(|p| p.to_string_lossy().to_string())
}

/* 多选文件（素材批量导入） */
#[tauri::command]
pub fn pick_open_files(title: String, exts: Vec<String>) -> Vec<String> {
    let mut dlg = rfd::FileDialog::new().set_title(&title);
    if !exts.is_empty() {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
        dlg = dlg.add_filter("支持的素材", &refs);
    }
    dlg.pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

fn walk_files(dir: &Path, out: &mut Vec<(PathBuf, String)>) -> Result<(), String> {
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if name == "out" || name.starts_with('.') { continue; }
            walk_files(&p, out)?;
        } else {
            out.push((p.clone(), name));
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct SourceFile {
    pub path: String,
    pub text: String,
}

#[derive(Serialize)]
pub struct IndexEntry {
    pub name: String,
    pub path: String,
    pub rel: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Serialize)]
pub struct ProjectBundle {
    /** project.json 原文；缺失时为 None（前端给出人话错误） */
    pub meta: Option<String>,
    pub sources: Vec<SourceFile>,
    pub files: Vec<IndexEntry>,
    pub security: crate::commands::security::SecurityStatus,
    /** 后端这一趟走了多久（毫秒），给「导入更快」一个可验证的数字 */
    pub ms: u64,
}

fn is_skip_dir(name: &str) -> bool {
    matches!(name, "node_modules" | ".git" | "out" | "dist" | "target" | ".tempus" | ".cache")
        || name.starts_with('.')
}

/* 工程一次装载：project.json + 全部源码 + 文件索引，一趟 IPC 搞定。
 * 以前打开工程要四五次跨进程往返，先读 meta、再批量读源码、Ctrl+P 又逐目录列一遍；
 * 目录一深，光是索引就要几百毫秒。现在一次遍历、并行读文件。 */
#[tauri::command]
pub fn project_bundle(root: String) -> Result<ProjectBundle, String> {
    let started = Instant::now();
    let base = Path::new(&root);
    if !base.is_dir() {
        return Err(format!("工程目录不存在：{}", root));
    }
    let mut index: Vec<IndexEntry> = Vec::new();
    let mut candidates: Vec<(PathBuf, String)> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![base.to_path_buf()];

    while let Some(dir) = stack.pop() {
        let rd = match std::fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            let is_dir = p.is_dir();
            if is_dir {
                if !is_skip_dir(&name) { stack.push(p); }
                continue;
            }
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            let rel = p.strip_prefix(base)
                .map(|x| x.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| name.clone());
            if index.len() < 3000 {
                index.push(IndexEntry {
                    name: name.clone(),
                    path: p.to_string_lossy().to_string(),
                    rel: rel.clone(),
                    is_dir: false,
                    size,
                });
            }
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
            if matches!(ext.as_str(), "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "css" | "json" | "md" | "html")
                && size <= 4 * 1024 * 1024
                && candidates.len() < 800
            {
                candidates.push((p, rel));
            }
        }
    }
    index.sort_by(|a, b| a.rel.to_lowercase().cmp(&b.rel.to_lowercase()));

    let sources = read_texts_parallel(&candidates);
    let meta = std::fs::read_to_string(base.join("project.json")).ok();
    let security = crate::commands::security::SecurityStatus::from(
        &crate::commands::security::security_of(&root),
    );

    Ok(ProjectBundle {
        meta,
        sources,
        files: index,
        security,
        ms: started.elapsed().as_millis() as u64,
    })
}

/* 多线程读源码：机械盘 / 大工程下比逐个 read_to_string 快一截。
 * 线程数按核数但不超过 6 —— 这里主要是 IO，开太多反而抢。 */
fn read_texts_parallel(files: &[(PathBuf, String)]) -> Vec<SourceFile> {
    if files.is_empty() { return Vec::new(); }
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let workers = cores.min(6).max(1).min(files.len());
    if workers <= 1 || files.len() < 12 {
        return files.iter().filter_map(|(p, _rel)| {
            std::fs::read_to_string(p).ok().map(|text| SourceFile {
                path: p.to_string_lossy().replace('\\', "/"),
                text,
            })
        }).collect();
    }
    let chunk = (files.len() + workers - 1) / workers;
    let mut out: Vec<SourceFile> = Vec::with_capacity(files.len());
    std::thread::scope(|s| {
        let mut handles = Vec::new();
        for part in files.chunks(chunk) {
            handles.push(s.spawn(move || {
                let mut v = Vec::with_capacity(part.len());
                for (p, _rel) in part {
                    if let Ok(text) = std::fs::read_to_string(p) {
                        v.push(SourceFile {
                            path: p.to_string_lossy().replace('\\', "/"),
                            text,
                        });
                    }
                }
                v
            }));
        }
        for h in handles {
            if let Ok(v) = h.join() { out.extend(v); }
        }
    });
    out
}


#[tauri::command]
pub fn project_export_zip(project_dir: String, out_path: String, password: Option<String>) -> Result<(), String> {
    let dir = Path::new(&project_dir);
    if !dir.is_dir() {
        return Err(format!("工程目录不存在：{}", project_dir));
    }
    // 「导出工程包也要密码」打开时，这里就是第二道门；工程包本身仍带密码摘要
    crate::commands::security::verify_export(&project_dir, password.as_deref())?;
    let mut files: Vec<(PathBuf, String)> = Vec::new();
    walk_files(dir, &mut files)?;
    let file = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::FileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (p, _) in &files {
        let rel = p.strip_prefix(dir).map_err(|e| e.to_string())?
            .to_string_lossy().replace('\\', "/");
        zip.start_file(rel, opts).map_err(|e| e.to_string())?;
        let data = std::fs::read(p).map_err(|e| e.to_string())?;
        zip.write_all(&data).map_err(|e| e.to_string())?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize, Clone)]
pub struct ImportProgress {
    pub done: usize,
    pub total: usize,
    pub name: String,
}

/* .tempus 工程包导入：多线程并行解压 + 进度事件。
 * 旧版一个线程逐个 entry 读进内存再写盘，带 assets 的工程包会卡好几秒；
 * 现在按 entry 轮询分给多条线程，各自开一个 ZipArchive 解自己那一份。 */
#[tauri::command]
pub fn project_import_zip(app: tauri::AppHandle, zip_path: String, dest_dir: String) -> Result<String, String> {
    let started = Instant::now();
    let f = std::fs::File::open(&zip_path).map_err(|e| format!("打不开工程包：{}", e))?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| format!("不是有效的 zip：{}", e))?;
    let total = archive.len();
    let mut entries: Vec<(String, bool)> = Vec::with_capacity(total);
    for i in 0..total {
        let e = archive.by_index(i).map_err(|e| e.to_string())?;
        entries.push((e.name().replace('\\', "/"), e.is_dir()));
    }
    drop(archive);

    // 工程包可能是在「工程文件夹里再打包」的：所有文件都在同一个顶层目录下。
    // 找到 project.json 的位置，若整个包都在这个前缀里，就把它剥掉，导入后仍是标准工程。
    let prefix = entries.iter()
        .find(|(n, _)| n.ends_with("project.json") && !n.starts_with("__MACOSX"))
        .map(|(n, _)| n.trim_end_matches("project.json").to_string())
        .filter(|p| !p.is_empty())
        .filter(|p| entries.iter().all(|(n, _)| n == p || n.starts_with(p)))
        .unwrap_or_default();

    let stem = Path::new(&zip_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "导入工程".into());
    let dest = unique_dir(Path::new(&dest_dir), &stem);
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    let jobs: Vec<(usize, String, bool)> = entries.into_iter().enumerate()
        .filter(|(_, (n, _))| {
            !n.starts_with("__MACOSX/")
                && !n.ends_with(".DS_Store")
                && !n.contains("..")
                && n.len() < 512
        })
        .map(|(i, (n, d))| (i, n.strip_prefix(&prefix).unwrap_or(&n).to_string(), d))
        .filter(|(_, n, d)| !n.is_empty() || *d)
        .collect();
    let total_jobs = jobs.len();

    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let workers = cores.min(8).max(1).min(total_jobs.max(1));
    let jobs = Arc::new(jobs);
    let done = Arc::new(AtomicUsize::new(0));
    let errors: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));

    std::thread::scope(|s| {
        for worker in 0..workers {
            let jobs = Arc::clone(&jobs);
            let errors = Arc::clone(&errors);
            let done = Arc::clone(&done);
            let last_emit = Arc::clone(&last_emit);
            let dest = dest.clone();
            let zip_path = zip_path.clone();
            let app = app.clone();
            s.spawn(move || {
                let mut archive = match std::fs::File::open(&zip_path)
                    .ok()
                    .and_then(|f| zip::ZipArchive::new(f).ok())
                {
                    Some(a) => a,
                    None => {
                        errors.lock().unwrap().push("解压线程打不开工程包".into());
                        return;
                    }
                };
                for i in (worker..jobs.len()).step_by(workers) {
                    let (entry_index, rel, is_dir) = &jobs[i];
                    let out = dest.join(rel);
                    let res = (|| -> Result<(), String> {
                        if *is_dir {
                            std::fs::create_dir_all(&out).map_err(|e| e.to_string())
                        } else {
                            if let Some(p) = out.parent() {
                                std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
                            }
                            let mut entry = archive.by_index(*entry_index).map_err(|e| e.to_string())?;
                            // 先写 .part 再改名：导入中途崩溃不会留下半截源码
                            let file_name = out.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                            let tmp = out.with_file_name(format!("{}.part", file_name));
                            let mut buf = Vec::with_capacity(entry.size() as usize);
                            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                            std::fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
                            std::fs::rename(&tmp, &out).map_err(|e| e.to_string())
                        }
                    })();
                    if let Err(e) = res { errors.lock().unwrap().push(format!("{}：{}", rel, e)); }
                    let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                    let mut last = last_emit.lock().unwrap();
                    if last.elapsed() >= Duration::from_millis(80) || n == total_jobs {
                        *last = Instant::now();
                        let _ = app.emit("project-import-progress", ImportProgress {
                            done: n,
                            total: total_jobs,
                            name: rel.clone(),
                        });
                    }
                }
            });
        }
    });

    if let Some(e) = errors.lock().unwrap().first() {
        return Err(format!("导入失败：{}", e));
    }
    if !dest.join("project.json").is_file() {
        return Err("压缩包里没有 project.json，不是 Tempus 工程包".into());
    }
    let name = serde_json::from_str::<serde_json::Value>(
        &std::fs::read_to_string(dest.join("project.json")).map_err(|e| e.to_string())?
    )
    .ok()
    .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(String::from))
    .unwrap_or(stem);
    let path = dest.to_string_lossy().to_string();
    recent_push(app, path.clone(), name)?;
    let _ = started.elapsed();
    Ok(path)
}

#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    if Path::new(&path).is_dir() {
        Command::new("explorer").arg(&path).spawn().map_err(|e| e.to_string())?;
    } else {
        Command::new("cmd").args(["/c", "start", "", &path]).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct EnvInfo {
    pub edge: Option<String>,
    pub chrome: Option<String>,
    pub ffmpeg: Option<String>,
}

pub fn find_browser() -> Option<(String, &'static str)> {
    let candidates: [(String, &str); 8] = [
        (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".into(), "edge"),
        (r"C:\Program Files\Microsoft\Edge\Application\msedge.exe".into(), "edge"),
        (format!(r"{}\AppData\Local\Microsoft\Edge\Application\msedge.exe", std::env::var("LOCALAPPDATA").unwrap_or_default()), "edge"),
        (r"C:\Program Files\Google\Chrome\Application\chrome.exe".into(), "chrome"),
        (r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".into(), "chrome"),
        (format!(r"{}\AppData\Local\Google\Chrome\Application\chrome.exe", std::env::var("LOCALAPPDATA").unwrap_or_default()), "chrome"),
        (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge_proxy.exe".into(), "edge"),
        (r"C:\Program Files\Google\Chrome Beta\Application\chrome.exe".into(), "chrome"),
    ];
    for (p, kind) in candidates {
        if Path::new(&p).is_file() {
            return Some((p, kind));
        }
    }
    None
}

pub fn find_ffmpeg() -> Option<String> {
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let candidates = [
        exe_dir.join("ffmpeg").join("ffmpeg.exe"),
        exe_dir.join("src-tauri").join("ffmpeg").join("ffmpeg.exe"),
    ];
    for p in candidates {
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    // PATH 里找
    if which_ok("ffmpeg") { return Some("ffmpeg".into()); }
    None
}

fn which_ok(name: &str) -> bool {
    Command::new(name).arg("-version").output().map(|o| o.status.success()).unwrap_or(false)
}

#[tauri::command]
pub fn detect_env() -> EnvInfo {
    let browser = find_browser();
    let (edge, chrome) = match browser {
        Some((p, "edge")) => (Some(p), None),
        Some((p, _)) => (None, Some(p)),
        None => (None, None),
    };
    EnvInfo { edge, chrome, ffmpeg: find_ffmpeg() }
}
