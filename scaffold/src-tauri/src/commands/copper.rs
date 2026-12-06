/* Copper 内置内核：Tempus 直接链接 Copper 语言本体（scaffold/src-tauri/copper），
 * 不再启动外部 copper-run.exe，也不依赖任何运行时文件。
 *
 * 契约没变：脚本最后调用 tempus.export()，它读 TEMPUS_SCENE_OUT 写场景 JSON，
 * 这里读回来交给前端。变的只是执行引擎——从子进程搬进了本进程。
 *
 * 两条硬要求：
 * 1. 解析必须跑在 64MB 栈线程上（Copper 递归下降在默认栈里几十层就溢出）；
 * 2. 同一时刻只跑一份，因为 TEMPUS_SCENE_OUT 是进程级环境变量。 */

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

/// 串行闸门：环境变量是进程级的，两个预览同时跑会互相踩路径
static COPPER_LOCK: Mutex<()> = Mutex::new(());

/// Copper 递归下降要的栈：内核自己规定 64MB（见 copper/src/limits.rs）
const STACK: usize = 64 * 1024 * 1024;

#[tauri::command]
pub fn copper_build(entry: String, timeout_ms: Option<u64>) -> Result<String, String> {
    let entry_path = PathBuf::from(&entry);
    if !entry_path.is_file() {
        return Err(format!("找不到脚本：{entry}"));
    }
    let src = std::fs::read_to_string(&entry_path)
        .map_err(|e| format!("读不了脚本（{e}）。脚本要存成 UTF-8。"))?;

    let file_name = entry_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "main.co".to_string());
    let base: Option<PathBuf> = entry_path.parent().map(Path::to_path_buf);

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_path = std::env::temp_dir().join(format!("tempus-scene-{stamp}.json"));
    let _ = std::fs::remove_file(&out_path);

    let _guard = COPPER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    std::env::set_var("TEMPUS_SCENE_OUT", &out_path);

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let fname = file_name.clone();
    let bclone = base.clone();
    std::thread::Builder::new()
        .stack_size(STACK)
        .spawn(move || {
            let r = copper::run_from(&fname, &src, bclone.as_deref())
                .map(|_| ())
                .map_err(|e| e.to_string());
            let _ = tx.send(r);
        })
        .map_err(|e| format!("起不了 Copper 线程：{e}"))?;

    let limit = Duration::from_millis(timeout_ms.unwrap_or(20_000));
    let outcome = rx.recv_timeout(limit);
    if let Err(msg) = match outcome {
        Ok(r) => r,
        Err(mpsc::RecvTimeoutError::Timeout) => Err(format!(
            "Copper 脚本跑了超过 {} 秒还没结束，已放弃这次预览。检查是不是有停不下来的循环。",
            limit.as_secs()
        )),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err("Copper 线程意外退出，没拿到场景。".to_string())
        }
    } {
        let _ = std::fs::remove_file(&out_path);
        return Err(msg);
    }

    let json = std::fs::read_to_string(&out_path).map_err(|_| {
        "脚本跑完了，但没有交出场景。检查最后一句是不是 export。".to_string()
    })?;
    let _ = std::fs::remove_file(&out_path);
    if json.trim().is_empty() {
        return Err("export 写出来的场景是空的。检查场景里有没有内容。".to_string());
    }
    Ok(json)
}
