/* 事件日志落盘：按类型分文件，永久保留，只有主页「清空」按钮会删除。
 *
 * 目录优先放在安装目录（exe 同级）的 logs/ 下，方便玩家直接在资源管理器里翻；
 * 如果装在 Program Files 且当前用户没有写权限，自动退到
 * %APPDATA%/com.nasblance.chengyu/logs，并把真实路径回传给主页显示。
 *
 * 文件格式：一行一个 JSON（UTF-8），字段 t/day/time/type/text。
 * 不按大小轮转——用户要求保留全部日志；清空是显式操作。 */

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

/// (内部类型, 文件名)。文件名用中文，玩家打开安装目录能直接看懂。
const LOG_TYPES: [(&str, &str); 5] = [
    ("auto", "管家"),
    ("good", "好消息"),
    ("warn", "警告"),
    ("bad", "坏消息"),
    ("info", "信息"),
];

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());

fn cn_name(ty: &str) -> &'static str {
    LOG_TYPES
        .iter()
        .find(|(id, _)| *id == ty)
        .map(|(_, name)| *name)
        .unwrap_or("信息")
}

/// 目录可写才算数：create_dir_all 成功不代表能落文件（Program Files 常见）。
fn writable(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-test");
    let ok = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&probe)
        .and_then(|mut f| f.write_all(b"ok"))
        .is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn resolve_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = LOG_DIR.get() {
        return Ok(dir.clone());
    }
    /* 1) 安装目录：exe 同级的 logs/ */
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let dir = parent.join("logs");
            if writable(&dir) {
                let _ = LOG_DIR.set(dir.clone());
                return Ok(dir);
            }
        }
    }
    /* 2) 安装目录只读（perMachine 安装 / UAC）→ 用户配置目录 */
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("logs");
    if writable(&dir) {
        let _ = LOG_DIR.set(dir.clone());
        return Ok(dir);
    }
    Err("无法创建日志目录（安装目录与用户配置目录都不可写）".to_string())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 追加一行。纯文件逻辑，方便单测。
fn append_line(dir: &Path, entry: &serde_json::Value) -> Result<(), String> {
    let ty = entry
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("info");
    let ty = if LOG_TYPES.iter().any(|(id, _)| *id == ty) {
        ty
    } else {
        "info"
    };
    /* 防止某条事件把整块磁盘写爆：单条正文截到 4000 字符 */
    let text: String = entry
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(4000)
        .collect();
    let line = serde_json::json!({
        "t": entry.get("t").and_then(|v| v.as_u64()).unwrap_or_else(now_ms),
        "day": entry.get("day").cloned().unwrap_or(serde_json::json!(1)),
        "time": entry.get("time").cloned().unwrap_or(serde_json::json!("")),
        "type": ty,
        "text": text,
    });

    let path = dir.join(format!("{}.log", cn_name(ty)));
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开日志文件失败 {}: {e}", path.display()))?;
    let mut buf = serde_json::to_string(&line).map_err(|e| e.to_string())?;
    buf.push('\n');
    f.write_all(buf.as_bytes())
        .map_err(|e| format!("写入日志失败: {e}"))
}

/// 读取目录下 5 个类型文件，按真实时间倒序。坏行跳过，不影响其余日志。
fn read_entries(dir: &Path) -> Vec<serde_json::Value> {
    let mut entries: Vec<serde_json::Value> = Vec::new();
    for (ty, name) in LOG_TYPES {
        let path = dir.join(format!("{name}.log"));
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(line) {
                if v.get("type").is_none() {
                    v["type"] = serde_json::json!(ty);
                }
                entries.push(v);
            }
        }
    }
    entries.sort_by(|a, b| {
        let ta = a.get("t").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("t").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });
    entries
}

fn clear_files(dir: &Path) -> Result<(), String> {
    for (_, name) in LOG_TYPES {
        let path = dir.join(format!("{name}.log"));
        if path.exists() {
            std::fs::remove_file(&path)
                .map_err(|e| format!("删除日志文件失败 {}: {e}", path.display()))?;
        }
    }
    Ok(())
}

/// 追加一条事件。entry: { t, day, time, type, text }
#[tauri::command]
pub fn log_append(app: AppHandle, entry: serde_json::Value) -> Result<(), String> {
    let dir = resolve_dir(&app)?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    append_line(&dir, &entry)
}

/// 读取全部日志：{ dir, entries }，entries 按真实时间倒序。
#[tauri::command]
pub async fn log_read(app: AppHandle) -> Result<serde_json::Value, String> {
    let dir = resolve_dir(&app)?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = read_entries(&dir);
    Ok(serde_json::json!({
        "dir": dir.to_string_lossy(),
        "entries": entries,
    }))
}

/// 清空全部日志文件。只由主页的「清空」按钮调用。
#[tauri::command]
pub fn log_clear(app: AppHandle) -> Result<(), String> {
    let dir = resolve_dir(&app)?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    clear_files(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tmp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "chengyu-log-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn append_read_clear_roundtrip() {
        let dir = tmp("rt");
        append_line(
            &dir,
            &json!({"t": 1000, "day": 3, "time": "10:00", "type": "good", "text": "生了 3 只"}),
        )
        .unwrap();
        append_line(
            &dir,
            &json!({"t": 2000, "day": 3, "time": "10:05", "type": "warn", "text": "氨氮偏高"}),
        )
        .unwrap();
        /* 未知类型落到「信息」 */
        append_line(
            &dir,
            &json!({"t": 3000, "day": 4, "time": "08:00", "type": "oops", "text": "未知"}),
        )
        .unwrap();

        assert!(dir.join("好消息.log").exists());
        assert!(dir.join("警告.log").exists());
        assert!(dir.join("信息.log").exists());

        let entries = read_entries(&dir);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["text"], "未知");
        assert_eq!(entries[1]["text"], "氨氮偏高");
        assert_eq!(entries[2]["type"], "good");

        clear_files(&dir).unwrap();
        assert!(read_entries(&dir).is_empty());
        assert!(!dir.join("警告.log").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
