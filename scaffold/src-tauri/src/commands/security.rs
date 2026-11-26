/* 工程密码：不联网、不加依赖的小型安全模块。
 *
 * 设计取舍：
 * - 密码不落明文，只存「盐 + 迭代 SHA-256」摘要，工程被拷走也看不到原密码；
 * - 密码写在工程自己的 project.json（security 字段），跟着工程包一起走，
 *   换机器打开仍然认；
 * - 校验用常量时间比较，避免按字节提前返回；
 * - 打开工程 / 导出工程包两道门都由前端或命令层调用同一个 verify，逻辑只有一份。 */

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MIN_LEN: usize = 8;
const MAX_LEN: usize = 64;
const ITERATIONS: u32 = 100_000;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Security {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub salt: String,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub iterations: u32,
    #[serde(default)]
    pub hint: String,
    #[serde(default = "default_true")]
    pub require_on_open: bool,
    #[serde(default = "default_true")]
    pub protect_export: bool,
    #[serde(default)]
    pub updated_at: String,
}

fn default_true() -> bool { true }

impl Default for Security {
    fn default() -> Self {
        Self {
            enabled: false,
            salt: String::new(),
            hash: String::new(),
            iterations: 0,
            hint: String::new(),
            require_on_open: true,
            protect_export: true,
            updated_at: String::new(),
        }
    }
}

#[derive(Serialize)]
pub struct SecurityStatus {
    pub enabled: bool,
    pub hint: String,
    #[serde(rename = "requireOnOpen")]
    pub require_on_open: bool,
    #[serde(rename = "protectExport")]
    pub protect_export: bool,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&Security> for SecurityStatus {
    fn from(s: &Security) -> Self {
        Self {
            enabled: s.enabled,
            hint: s.hint.clone(),
            require_on_open: s.require_on_open,
            protect_export: s.protect_export,
            updated_at: s.updated_at.clone(),
        }
    }
}

fn project_json(dir: &str) -> PathBuf {
    Path::new(dir).join("project.json")
}

fn read_json(dir: &str) -> Result<Value, String> {
    let p = project_json(dir);
    let text = std::fs::read_to_string(&p).map_err(|e| format!("读取 project.json 失败：{}", e))?;
    serde_json::from_str(&text).map_err(|e| format!("project.json 不是合法 JSON：{}", e))
}

fn write_json(dir: &str, v: &Value) -> Result<(), String> {
    let p = project_json(dir);
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    // 先写临时文件再改名：写到一半崩溃不会把工程弄坏
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入 project.json 失败：{}", e))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("替换 project.json 失败：{}", e))
}

pub fn security_of(dir: &str) -> Security {
    read_json(dir)
        .ok()
        .and_then(|v| v.get("security").cloned())
        .and_then(|s| serde_json::from_value::<Security>(s).ok())
        .unwrap_or_default()
}

fn save_security(dir: &str, sec: &Security) -> Result<(), String> {
    let mut v = read_json(dir)?;
    if !v.is_object() {
        return Err("project.json 顶层不是对象，无法写入安全设置".into());
    }
    let obj = v.as_object_mut().unwrap();
    obj.insert("security".into(), serde_json::to_value(sec).map_err(|e| e.to_string())?);
    write_json(dir, &v)
}

fn validate_password(pw: &str) -> Result<(), String> {
    let chars = pw.chars().count();
    if chars < MIN_LEN { return Err(format!("密码至少 {} 位（当前 {} 位）", MIN_LEN, chars)); }
    if chars > MAX_LEN { return Err(format!("密码最多 {} 位", MAX_LEN)); }
    let has_letter = pw.chars().any(|c| c.is_alphabetic());
    let has_digit = pw.chars().any(|c| c.is_ascii_digit());
    if !has_letter || !has_digit {
        return Err("密码要同时包含字母和数字，别用纯数字（容易被猜）".into());
    }
    Ok(())
}

fn secret_hash(password: &str, salt: &str, iterations: u32) -> String {
    let mut buf = Vec::with_capacity(salt.len() + password.len());
    buf.extend_from_slice(salt.as_bytes());
    buf.extend_from_slice(password.as_bytes());
    let mut h = sha256(&buf);
    for _ in 1..iterations.max(1) {
        let mut feed = Vec::with_capacity(32 + salt.len());
        feed.extend_from_slice(&h);
        feed.extend_from_slice(salt.as_bytes());
        h = sha256(&feed);
    }
    hex(&h)
}

fn verify_hash(password: &str, sec: &Security) -> bool {
    if !sec.enabled { return true; }
    if sec.hash.is_empty() { return false; }
    let got = secret_hash(password, &sec.salt, sec.iterations.max(1));
    constant_time_eq(got.as_bytes(), sec.hash.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    let mut diff = 0u8;
    for i in 0..a.len() { diff |= a[i] ^ b[i]; }
    diff == 0
}

fn new_salt(dir: &str) -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let pid = std::process::id() as u128;
    let seed = format!("{}:{}:{}:{}", nanos, pid, dir, nanos.rotate_left(17));
    let h = sha256(seed.as_bytes());
    hex(&h[..16])
}

#[tauri::command]
pub fn lock_status(project_dir: String) -> Result<SecurityStatus, String> {
    Ok(SecurityStatus::from(&security_of(&project_dir)))
}

/* 打开工程前的校验：未设密码直接放行；设置了就必须给对。
 * 这里的“错了”不告诉调用方具体哪里错，前端只显示剩余尝试次数。 */
#[tauri::command]
pub fn lock_verify(project_dir: String, password: String) -> Result<bool, String> {
    let sec = security_of(&project_dir);
    Ok(verify_hash(&password, &sec))
}

/* 设置密码：工程已有密码时必须先给旧密码；hint / 两道保护开关一并保存。 */
#[tauri::command]
pub fn lock_set(
    project_dir: String,
    current_password: Option<String>,
    new_password: String,
    hint: Option<String>,
    require_on_open: Option<bool>,
    protect_export: Option<bool>,
) -> Result<SecurityStatus, String> {
    if !Path::new(&project_dir).is_dir() { return Err("工程目录不存在".into()); }
    let old = security_of(&project_dir);
    if old.enabled {
        let cur = current_password.unwrap_or_default();
        if !verify_hash(&cur, &old) { return Err("当前密码不正确".into()); }
    }
    validate_password(&new_password)?;
    // 不允许把密码设成工程名：这是最容易被猜到的组合
    if let Ok(v) = read_json(&project_dir) {
        if let Some(name) = v.get("name").and_then(|n| n.as_str()) {
            if new_password.eq_ignore_ascii_case(name) {
                return Err("密码不能和工程名相同".into());
            }
        }
    }
    let salt = new_salt(&project_dir);
    let sec = Security {
        enabled: true,
        hash: secret_hash(&new_password, &salt, ITERATIONS),
        salt,
        iterations: ITERATIONS,
        hint: hint.unwrap_or_default().trim().chars().take(60).collect(),
        require_on_open: require_on_open.unwrap_or(true),
        protect_export: protect_export.unwrap_or(true),
        updated_at: crate::commands::project::now_string(),
    };
    save_security(&project_dir, &sec)?;
    Ok(SecurityStatus::from(&sec))
}

#[tauri::command]
pub fn lock_disable(project_dir: String, password: String) -> Result<SecurityStatus, String> {
    let sec = security_of(&project_dir);
    if sec.enabled && !verify_hash(&password, &sec) {
        return Err("密码不正确，无法移除".into());
    }
    let off = Security { enabled: false, ..Default::default() };
    save_security(&project_dir, &off)?;
    Ok(SecurityStatus::from(&off))
}

/* 只改保护开关（不改密码）：例如“导出工程包也要密码”临时关掉 */
#[tauri::command]
pub fn lock_options(
    project_dir: String,
    password: String,
    require_on_open: bool,
    protect_export: bool,
) -> Result<SecurityStatus, String> {
    let mut sec = security_of(&project_dir);
    if !sec.enabled { return Err("当前工程还没有设置密码".into()); }
    if !verify_hash(&password, &sec) { return Err("密码不正确".into()); }
    sec.require_on_open = require_on_open;
    sec.protect_export = protect_export;
    sec.updated_at = crate::commands::project::now_string();
    save_security(&project_dir, &sec)?;
    Ok(SecurityStatus::from(&sec))
}

/* 导出工程包时的第二道门：只有「导出也要密码」打开时才校验 */
pub fn verify_export(dir: &str, password: Option<&str>) -> Result<(), String> {
    let sec = security_of(dir);
    if !sec.enabled || !sec.protect_export { return Ok(()); }
    let pw = password.unwrap_or("");
    if pw.is_empty() { return Err("这个工程设置了密码：导出工程包需要密码".into()); }
    if !verify_hash(pw, &sec) { return Err("密码不正确，工程包没有导出".into()); }
    Ok(())
}

/* 给前端做密码强度提示用：只返回规则结果，不接触密码本体 */
#[tauri::command]
pub fn lock_password_policy(password: String, project_name: Option<String>) -> Result<Value, String> {
    let chars = password.chars().count();
    let letter = password.chars().any(|c| c.is_alphabetic());
    let digit = password.chars().any(|c| c.is_ascii_digit());
    let symbol = password.chars().any(|c| !c.is_alphanumeric());
    let len_ok = chars >= MIN_LEN && chars <= MAX_LEN;
    let mixed_ok = letter && digit;
    let not_name = project_name.map(|n| !password.eq_ignore_ascii_case(&n)).unwrap_or(true);
    let score = [len_ok, mixed_ok, symbol, not_name].iter().filter(|x| **x).count();
    Ok(json!({
        "ok": len_ok && mixed_ok && not_name,
        "length": chars,
        "lenOk": len_ok,
        "mixedOk": mixed_ok,
        "symbol": symbol,
        "notName": not_name,
        "score": score,
        "min": MIN_LEN,
        "max": MAX_LEN
    }))
}

/* ---------- SHA-256（纯实现，避免为一个密码校验拖入整条加密依赖链） ---------- */

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&bits.to_be_bytes());

    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d) = (h[0], h[1], h[2], h[3]);
        let (mut e, mut f, mut g, mut hh) = (h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(t1);
            d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a); h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c); h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e); h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g); h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for i in 0..8 { out[i * 4..i * 4 + 4].copy_from_slice(&h[i].to_be_bytes()); }
    out
}

pub fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes { s.push_str(&format!("{:02x}", b)); }
    s
}

pub fn sha256_hex(data: &str) -> String {
    hex(&sha256(data.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_fips_vectors() {
        assert_eq!(
            hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hex(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn password_hash_roundtrip() {
        let salt = "0123456789abcdef";
        let sec = Security {
            enabled: true,
            salt: salt.into(),
            hash: secret_hash("hello1234", salt, 1000),
            iterations: 1000,
            ..Default::default()
        };
        assert!(verify_hash("hello1234", &sec));
        assert!(!verify_hash("hello12345", &sec));
        assert!(!verify_hash("", &sec));
    }

    #[test]
    fn weak_passwords_are_rejected() {
        assert!(validate_password("12345678").is_err());
        assert!(validate_password("abcdefgh").is_err());
        assert!(validate_password("a1234567").is_ok());
    }

    #[test]
    fn project_lock_roundtrip() {
        let dir = std::env::temp_dir().join(format!("tempus-lock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("project.json"),
            r#"{"name":"Demo","width":1920,"height":1080,"fps":30,"frame":"16:9"}"#,
        ).unwrap();
        let d = dir.to_string_lossy().to_string();
        lock_set(d.clone(), None, "demo1234".into(), Some("提示".into()), Some(true), Some(true)).unwrap();
        assert!(lock_status(d.clone()).unwrap().enabled);
        assert!(lock_verify(d.clone(), "demo1234".into()).unwrap());
        assert!(!lock_verify(d.clone(), "wrong1234".into()).unwrap());
        lock_options(d.clone(), "demo1234".into(), false, false).unwrap();
        assert!(!lock_status(d.clone()).unwrap().require_on_open);
        lock_disable(d.clone(), "demo1234".into()).unwrap();
        assert!(!lock_status(d).unwrap().enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

