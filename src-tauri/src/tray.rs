/* 托盘（v3 交互形态）：右键只留 主页 / 开机自启 / 退出；
 * 全部管理功能收进主页窗口（左侧竖栏 tab，见 js/home.js）。
 * 左键单击 = 打开/收起主页。 */

use std::sync::Mutex;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Wry};

use crate::autostart;

static TRAY_ICON: Mutex<Option<TrayIcon<Wry>>> = Mutex::new(None);

pub fn emit_cmd(app: &AppHandle, cmd: &str, food: Option<&str>, v: Option<i64>) {
    if let Some(win) = crate::desktop::main_window(app) {
        let payload = serde_json::json!({ "cmd": cmd, "food": food, "v": v });
        let _ = win.emit("desk-cmd", payload);
    }
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    if TRAY_ICON.lock().unwrap().is_some() {
        return Ok(());
    }
    let home = MenuItem::with_id(app, "home", "水族主页", true, None::<&str>)?;
    let autostart_item =
        CheckMenuItem::with_id(app, "autostart", "开机自启", true, autostart::enabled(), None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &home,
            &PredefinedMenuItem::separator(app)?,
            &autostart_item,
            &MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("澄屿 · 桌面水族箱")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "quit" => app.exit(0),
            "home" => crate::run_home_toggle(app),
            "autostart" => {
                let next = !autostart::enabled();
                autostart::set(next);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::run_home_toggle(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let tray = builder.build(app)?;
    *TRAY_ICON.lock().unwrap() = Some(tray);
    Ok(())
}
