/* 存档与状态回传命令。
 * desktop_save / desktop_load：把 SIM.serialize 的 JSON 镜像到
 * %APPDATA%/com.nasblance.chengyu/save.json（localStorage 仍是运行时主存，
 * 文件做灾备与换机迁移）。sync_ui：前端回传全量状态，托盘整体重建菜单。 */

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

fn save_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("save.json"))
}

#[tauri::command]
pub fn desktop_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = save_path(&app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desktop_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = save_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(_) => Ok(None),
    }
}

/* v3 交互形态：托盘菜单不再有动态内容，此命令保留为兼容空操作
 * （前端已改用 home-sync 广播驱动主页窗口） */
#[tauri::command]
pub fn sync_ui(_app: AppHandle, _state: serde_json::Value) {}

/* --dex 启动标记：前端就绪（desk_ready）后才发 dex 命令，避免事件早于 hook 注册而丢失 */
pub static START_DEX: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn desk_ready(app: AppHandle) {
    println!("[desktop] frontend booted in desk mode");
    if let Some(id) = START_DEX.lock().unwrap().take() {
        println!("[desktop] start-dex {id} dispatching");
        crate::desktop::enter_present(&app);
        if let Some(win) = crate::desktop::main_window(&app) {
            let _ = win.emit("desk-cmd", serde_json::json!({ "cmd": "dex", "food": id }));
        }
    }
}

/* JS 侧错误回传（window.onerror / unhandledrejection），桌面壳排障用 */
#[tauri::command]
pub fn desktop_log(msg: String) {
    println!("[js] {msg}");
}

/* 主页页脚展示的当前版本号（与 tauri.conf.json / Cargo.toml 同源） */
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/* ---------- 软件主页：托盘单击打开的独立管理窗口（左侧竖栏 tab） ---------- */

/* 设置持久化（显示模式等壳级设置），与存档分开 */
fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

pub fn load_settings(app: &AppHandle) {
    let Ok(path) = settings_path(app) else { return };
    if let Ok(text) = std::fs::read_to_string(path) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(mode) = v["display"].as_str() {
                crate::desktop::set_display_mode(mode);
            }
            if let Some(scheme) = v["scheme"].as_str() {
                crate::desktop::set_scheme(&scheme);
            }
        }
    }
}

fn save_setting(app: &AppHandle, key: &str, value: &str) {
    let Ok(path) = settings_path(app) else { return };
    let mut root: serde_json::Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    root[key] = serde_json::Value::String(value.to_string());
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, serde_json::to_string_pretty(&root).unwrap_or_default());
}

/* 切换显示模式：both = 全部屏幕；"m<N>" = 按 x 排序的第 N 块。
 * left / right 作为旧值仍被接受（自动映射）。落盘并立即重挂壁纸层。 */
#[tauri::command]
pub fn set_display(app: AppHandle, mode: String) -> Result<(), String> {
    let ok = mode == "both"
        || mode == "left"
        || mode == "right"
        || (mode.starts_with('m') && mode[1..].parse::<usize>().is_ok());
    if !ok {
        return Err(format!("unknown display mode: {mode}"));
    }
    crate::desktop::set_display_mode(&mode);
    save_setting(&app, "display", &mode);
    if let Err(e) = crate::desktop::attach(&app) {
        println!("[desktop] re-attach after display change failed: {e}");
    }
    println!("[desktop] display mode -> {mode}");
    Ok(())
}

/* 显示器清单（按 x 排序）：主页「显示」页据此动态生成选项 */
#[derive(serde::Serialize)]
pub struct DispInfo {
    index: usize,
    w: i32,
    h: i32,
    primary: bool,
}

#[tauri::command]
pub fn list_displays(app: AppHandle) -> Vec<DispInfo> {
    let primary_name: Option<String> = app
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().map(|s| s.to_string()));
    crate::desktop::monitors_xsorted(&app)
        .iter()
        .enumerate()
        .map(|(i, m)| DispInfo {
            index: i,
            w: m.size().width as i32,
            h: m.size().height as i32,
            primary: match (&primary_name, m.name()) {
                (Some(pn), Some(mn)) => pn == mn,
                _ => false,
            },
        })
        .collect()
}

/* 主页窗口的操作转发：协议与托盘 desk-cmd 完全一致（cmd/food(key)/v）。
 * 图鉴详情已改为主页窗口内的静态弹层（纯 DOM + 预染缩略图），点击不再
 * enter_present 把壁纸主窗拖走——桌面上的鱼缸全程不受影响。
 * present 模态仅剩 --dex=<id> 启动参数（调试/深链入口）还在用。 */
#[tauri::command]
pub fn home_cmd(app: AppHandle, cmd: String, key: Option<String>, v: Option<i64>) {
    if let Some(win) = crate::desktop::main_window(&app) {
        let payload = serde_json::json!({ "cmd": cmd, "food": key, "v": v });
        let _ = win.emit("desk-cmd", payload);
    }
}

/* present 模态开关（前端在 dexModal 关闭时调用收回） */
#[tauri::command]
pub fn present_window(app: AppHandle, on: bool) -> Result<(), String> {
    if on {
        crate::desktop::enter_present(&app);
    } else {
        crate::desktop::exit_present(&app);
    }
    Ok(())
}

/* 主页窗口开关（async：同步命令里 build 窗口会自锁） */
pub async fn toggle_home(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("home") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            crate::detail::hide(&app);          // 详情小窗跟着收起，别留在桌面上
            notify_home_vis(&app, false);
        } else {
            let _ = win.show();
            let _ = win.set_focus();
            notify_home_vis(&app, true);
        }
        return Ok(());
    }
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        "home",
        tauri::WebviewUrl::App("index.html?mode=home".into()),
    )
    .title("澄屿 · 水族主页")
    .inner_size(1180.0, 720.0)
    .min_inner_size(960.0, 600.0)
    .center()
    .resizable(true)
    /* 与主窗同一套 WebView2 参数（同一数据目录下参数必须一致，见 BROWSER_ARGS 注释） */
    .additional_browser_args(crate::desktop::BROWSER_ARGS)
    .build()
    .map_err(|e| format!("home window: {e}"))?;
    /* 移动 / 缩放时把详情小窗一起带走 */
    crate::detail::attach_home(&win);
    /* 必须前台化：后台窗口的 rAF/timer 会被 Chromium 节流，图鉴弹层依赖 rAF 渲染 */
    let _ = win.set_focus();
    notify_home_vis(&app, true);
    println!("[desktop] home window created");
    Ok(())
}

/* 主页可见性通知：主窗据此启停 0.35s 的 home-sync 全量广播（关闭时零 IPC 开销） */
fn notify_home_vis(app: &AppHandle, on: bool) {
    if let Some(win) = crate::desktop::main_window(&app) {
        let _ = win.emit("home-vis", on);
    }
}

#[tauri::command]
pub async fn home_window(app: AppHandle, toggle: bool) -> Result<(), String> {
    println!("[desktop] home_window toggle={toggle}");
    if toggle {
        toggle_home(app).await
    } else if let Some(win) = app.get_webview_window("home") {
        let _ = win.hide();
        crate::detail::hide(&app);
        notify_home_vis(&app, false);
        Ok(())
    } else {
        Ok(())
    }
}

/* Windows 系统通知：前端把繁殖 / 死亡 / 生病等事件转发过来 */
#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) {
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        println!("[desktop] notify failed: {e}");
    }
}
