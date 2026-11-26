/* 崩溃日志：不联网、不引第三方，写到本机 %LOCALAPPDATA%\Tempus\logs。
 *
 * 目标是“用户闪退后能拿到东西”：
 *   - 每天一份 tempus-YYYY-MM-DD.log（启动、前端异常、后端主动记录）
 *   - 每次 panic 额外落一份 crash-*.log（线程、位置、payload、backtrace）
 *   - 设置页能直接打开日志目录，并预览最近一次崩溃
 *
 * 时间统一用 UTC + Z，避免本地时区/夏令时把时间线弄乱；文件名里的冒号换掉。
 */

use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn log_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("Tempus").join("logs")
}

/* 1970-01-01 起的天数 → 公历年月日（Howard Hinnant 的 civil_from_days） */
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

fn stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y, m, d, rem / 3600, (rem % 3600) / 60, rem % 60
    )
}

fn day_file() -> PathBuf {
    let s = stamp();
    log_dir().join(format!("tempus-{}.log", &s[..10]))
}

fn truncate(mut s: String, max: usize) -> String {
    s = s.replace('\0', "");
    if s.chars().count() > max {
        let cut: String = s.chars().take(max).collect();
        format!("{cut}\n…（已截断）")
    } else {
        s
    }
}

fn append(path: &PathBuf, body: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(body.as_bytes());
    }
}

pub fn event(level: &str, scope: &str, message: &str, detail: &str) {
    let line = format!(
        "{} [{:<5}] {:<12} {}{}\n",
        stamp(),
        level,
        scope,
        message,
        if detail.is_empty() { String::new() } else { format!("\n  {}", detail.replace('\n', "\n  ")) }
    );
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    append(&day_file(), &truncate(line, 12000));
}

fn crash_file() -> PathBuf {
    log_dir().join(format!(
        "crash-{}-{}.log",
        stamp().replace(':', "-"),
        std::process::id()
    ))
}

pub fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current()
            .name()
            .unwrap_or("<unnamed>")
            .to_string();
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string panic>".to_string()
        };
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let body = format!(
            "Tempus panic\nversion: {}\npid: {}\nthread: {}\nlocation: {}\npayload: {}\n\nbacktrace:\n{}\n",
            env!("CARGO_PKG_VERSION"),
            std::process::id(),
            thread,
            location,
            payload,
            backtrace
        );
        let body = truncate(body, 24000);
        event("PANIC", "rust", &format!("panic @ {location}"), &payload);
        let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        append(&crash_file(), &body);
        drop(_guard);
        default_hook(info);
    }));
}

pub fn init() {
    let _ = fs::create_dir_all(log_dir());
    install_panic_hook();
    event(
        "INFO",
        "app",
        "Tempus 启动",
        &format!(
            "version={} pid={} os={}",
            env!("CARGO_PKG_VERSION"),
            std::process::id(),
            std::env::consts::OS
        ),
    );
}

fn last_crash() -> Option<Value> {
    let dir = log_dir();
    let mut newest: Option<(SystemTime, PathBuf)> = None;
    for ent in fs::read_dir(dir).ok()?.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if !name.starts_with("crash-") || !name.ends_with(".log") {
            continue;
        }
        let modified = ent.metadata().and_then(|m| m.modified()).ok();
        if let Some(m) = modified {
            if newest.as_ref().map(|(t, _)| m > *t).unwrap_or(true) {
                newest = Some((m, ent.path()));
            }
        }
    }
    let (_, path) = newest?;
    let text = fs::read_to_string(&path).ok()?;
    Some(json!({
        "path": path.to_string_lossy(),
        "text": truncate(text, 8000)
    }))
}

#[tauri::command]
pub fn app_log(level: String, scope: String, message: String, detail: Option<String>) -> Result<(), String> {
    event(
        &level.chars().take(8).collect::<String>(),
        &scope.chars().take(24).collect::<String>(),
        &message.chars().take(300).collect::<String>(),
        &detail.unwrap_or_default(),
    );
    Ok(())
}

#[tauri::command]
pub fn logs_info() -> Result<Value, String> {
    Ok(json!({
        "dir": log_dir().to_string_lossy(),
        "lastCrash": last_crash()
    }))
}

#[tauri::command]
pub fn logs_open() -> Result<(), String> {
    let dir = log_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开日志目录失败：{e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开日志目录失败：{e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持自动打开日志目录".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_date_epoch() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20682), (2026, 8, 17));
    }

    #[test]
    fn log_dir_is_under_tempus() {
        assert!(log_dir().ends_with("Tempus/logs") || log_dir().ends_with("Tempus\\logs"));
    }
}
