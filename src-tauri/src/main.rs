/* 澄屿桌面壳：入口。
 * 窗口先隐藏，setup 里挂上 WorkerW 再显示到壁纸层；
 * 退出前脱离壁纸层并触发桌面重绘，避免留黑块。 */

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
mod config;
mod desktop;
mod detail;
mod input;
mod logs;
mod tray;

use tauri::{Manager, RunEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use windows::core::w;
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Threading::CreateMutexW;

/* 托盘/热键侧打开主页：spawn 到 async 运行时（窗口 build 不能在主线程同步做） */
pub fn run_home_toggle(app: &tauri::AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = config::toggle_home(handle).await {
            println!("[desktop] home toggle failed: {e}");
        }
    });
}

fn main() {
    /* 单实例：重复启动直接退出，避免两个鱼缸叠在壁纸层 */
    let mutex = unsafe { CreateMutexW(None, false, w!("Local\\chengyu-desktop-aquarium")) };
    if mutex.is_ok() && unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        println!("[desktop] already running, exiting");
        return;
    }
    std::mem::forget(mutex);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(|window, event| {
            /* 主页窗口点 X 只是隐藏，不销毁（下次托盘秒开）；详情小窗跟着收 */
            if window.label() == "home" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    detail::hide(window.app_handle());
                }
            } else if window.label() == detail::LABEL {
                match event {
                    /* 详情窗也不走销毁：留着 WebView，下次开卡片直接换内容秒开 */
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                        detail::notify_closed(window.app_handle());
                    }
                    tauri::WindowEvent::Destroyed => {
                        detail::notify_closed(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            config::desktop_save,
            config::desktop_load,
            config::sync_ui,
            config::desk_ready,
            config::notify,
            config::desktop_log,
            config::home_cmd,
            config::home_window,
            config::present_window,
            config::set_display,
            config::list_displays,
            config::app_version,
            detail::detail_open,
            detail::detail_close,
            detail::detail_take,
            detail::detail_frame,
            detail::detail_action,
            logs::log_append,
            logs::log_read,
            logs::log_clear
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            config::load_settings(&handle);
            /* 全局热键：Ctrl+Alt+F 投喂 · Ctrl+Alt+P 暂停 · Ctrl+Alt+H 主页。
             * 逐个注册：某个键被其他应用占用时不影响其余（启动日志留痕）。 */
            let hs = handle.global_shortcut();
            let ok_f = hs.on_shortcut("ctrl+alt+f", |app, _s, event| {
                if event.state == ShortcutState::Pressed {
                    tray::emit_cmd(app, "feed", Some("flake"), None);
                }
            }).is_ok();
            let ok_p = hs.on_shortcut("ctrl+alt+p", |app, _s, event| {
                if event.state == ShortcutState::Pressed {
                    tray::emit_cmd(app, "pause", None, None);
                }
            }).is_ok();
            let ok_h = hs.on_shortcut("ctrl+alt+h", |app, _s, event| {
                if event.state == ShortcutState::Pressed {
                    crate::run_home_toggle(app);
                }
            }).is_ok();
            println!("[desktop] hotkeys: feed={} pause={} home={}", ok_f, ok_p, ok_h);
            if let Some(arg) = std::env::args().find(|a| a.starts_with("--dex=")) {
                *config::START_DEX.lock().unwrap() = Some(arg[6..].to_string());
            }
            match desktop::attach(&handle) {
                Ok(()) => {
                    desktop::spawn_watcher(handle.clone());
                    input::spawn(handle.clone());
                    tray::init(&handle)?;
                    if let Some(win) = crate::desktop::main_window(&handle) {
                        let _ = win.show();
                        /* show 内部的激活会把窗口顶到图标层之上，立刻修回 */
                        desktop::ensure_below_icons(&handle);
                    }
                }
                Err(e) => {
                    /* 兜底：嵌入失败降级为普通观赏窗口 */
                    println!("[desktop] embed failed: {e}, degrade to normal window");
                    if let Some(win) = crate::desktop::main_window(&handle) {
                        let _ = win.set_skip_taskbar(false);
                        let _ = win.center();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                    tray::init(&handle)?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            desktop::detach(handle);
        }
    });
}
