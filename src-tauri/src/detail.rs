/* 独立详情小窗：商店 / 居民点开卡片时那扇「3D + 资料」浮窗。
 *
 * 为什么必须是独立窗口：主页窗口是普通窗口，WebView 只能画在自己窗口内。
 * 用户要的是「浮在软件外面右侧、不挡软件内部」，那就只能是第二个窗口——
 * 无边框、透明、不进任务栏、不抢焦点，钉在主页窗口右侧外面，跟着它移动。
 *
 * 主页窗最大化 / 全屏，或者屏幕右侧放不下时，`detail_open` 返回 ok:false，
 * 前端自己回退到「窗内浮层」形态（纵向浮层，见 style.css 的 .home-float）。
 *
 * 3D 画面不走这个窗口的 WebGL：主页窗已经在跑实时流（主窗推 JPEG），
 * 这里只负责收帧显示，避免第三个 WebGL 上下文把 WebView2 卡死（见
 * docs/桌面化方案 3.7 / 6.29）。旋转、滚轮等手势通过 detail_action 回传主页窗。
 */

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const LABEL: &str = "detail";
const W_LOGICAL: f64 = 400.0;   // 窗口逻辑宽（CSS 像素，含投影留白）
const H_LOGICAL: f64 = 700.0;   // 商店资料长，窗口整体加高；实际高度按屏幕高度夹取
const GAP: f64 = 10.0;          // 与主页窗口之间的间隙

/* 最近一次详情内容：新窗口 load 完会调 detail_take 取它 */
static LAST: Mutex<Option<Value>> = Mutex::new(None);

fn set_last(v: Option<Value>) {
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = v;
}

fn get_last() -> Option<Value> {
    LAST.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/* 算出详情窗应该出现在哪（逻辑坐标）+ 实际高度。None = 放不下 / 主页没开 */
fn target_pos(app: &AppHandle) -> Option<(f64, f64, f64)> {
    let home = app.get_webview_window("home")?;
    if !home.is_visible().unwrap_or(false) {
        return None;
    }
    if home.is_maximized().unwrap_or(false)
        || home.is_fullscreen().unwrap_or(false)
        || home.is_minimized().unwrap_or(false)
    {
        return None;
    }
    let scale = home.scale_factor().unwrap_or(1.0);
    let pos = home.outer_position().ok()?;
    let size = home.outer_size().ok()?;
    let x_phys = pos.x as f64 + size.width as f64 + GAP * scale;
    let mut y_phys = pos.y as f64;
    let mut h = H_LOGICAL;
    if let Ok(Some(mon)) = home.current_monitor() {
        let mpos = mon.position();
        let msz = mon.size();
        let left = mpos.x as f64;
        let top = mpos.y as f64;
        let right = left + msz.width as f64;
        let bottom = top + msz.height as f64;
        /* 留 6px 余量，别贴着屏幕边缘 */
        if x_phys + W_LOGICAL * scale > right - 6.0 {
            return None;
        }
        /* 高度先夹到「屏幕高 - 任务栏/边距」，再保证整窗落在屏内 */
        let avail = (msz.height as f64 - 52.0 * scale).max(420.0 * scale);
        if h * scale > avail {
            h = avail / scale;
        }
        if y_phys + h * scale > bottom - 8.0 {
            y_phys = (bottom - 8.0 - h * scale).max(top);
        }
    }
    Some((x_phys / scale, y_phys / scale, h))
}

/* 主页窗移动 / 改尺寸 / 缩放变化时把详情窗跟过去 */
pub fn follow(app: &AppHandle) {
    let Some(detail) = app.get_webview_window(LABEL) else { return };
    if !detail.is_visible().unwrap_or(false) {
        return;
    }
    let Some(home) = app.get_webview_window("home") else {
        let _ = detail.hide();
        return;
    };
    match target_pos(app) {
        Some((x, y, h)) => {
            /* outer_size 是物理像素，h 是逻辑像素，比较前先乘缩放因子 */
            let sc = detail.scale_factor().unwrap_or(1.0);
            let cur = detail.outer_size().map(|s| s.height).unwrap_or(0) as f64;
            if (cur - h * sc).abs() > 4.0 {
                let _ = detail.set_size(tauri::LogicalSize::new(W_LOGICAL, h));
            }
            let _ = detail.set_position(tauri::LogicalPosition::new(x, y));
        }
        /* 主页窗最大化 / 最小化 / 隐藏 → 详情窗没地方站了，收起并让前端改走窗内浮层。
         * 不是这几种情况（比如只是被挪到屏幕右边缘）就别收，让它留在原地，
         * 免得「拖一下窗口详情就没了」。 */
        None => {
            let gone = !home.is_visible().unwrap_or(false)
                || home.is_minimized().unwrap_or(false)
                || home.is_maximized().unwrap_or(false)
                || home.is_fullscreen().unwrap_or(false);
            if gone {
                let _ = detail.hide();
                let _ = home.emit("detail-host-hidden", json!({ "why": "host-gone" }));
            }
        }
    }
}

/* 主页窗建好时挂一次窗口事件：移动/缩放跟随，销毁时清状态 */
pub fn attach_home(home: &tauri::WebviewWindow) {
    let app = home.app_handle().clone();
    home.on_window_event(move |e| match e {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            follow(&app);
        }
        WindowEvent::Destroyed => {
            if let Some(d) = app.get_webview_window(LABEL) {
                let _ = d.close();
            }
            set_last(None);
        }
        _ => {}
    });
}

/* 主页窗隐藏（托盘收起）时一并收起详情窗 */
pub fn hide(app: &AppHandle) {
    if let Some(d) = app.get_webview_window(LABEL) {
        let _ = d.hide();
    }
}

/* 打开（或换内容）详情窗。payload: {specId, html, thumb, emoji, title} */
#[tauri::command]
pub async fn detail_open(app: AppHandle, payload: Value) -> Result<Value, String> {
    let Some((x, y, h)) = target_pos(&app) else {
        /* 让前端知道为什么没开成——它据此决定走窗内浮层 */
        let why = match app.get_webview_window("home") {
            None => "no-home",
            Some(h) if h.is_maximized().unwrap_or(false) => "maximized",
            Some(h) if h.is_fullscreen().unwrap_or(false) => "fullscreen",
            _ => "no-room",
        };
        return Ok(json!({ "ok": false, "why": why }));
    };
    set_last(Some(payload.clone()));

    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.set_size(tauri::LogicalSize::new(W_LOGICAL, h));
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
        let _ = win.show();
        let _ = win.emit("detail-show", payload);
        return Ok(json!({ "ok": true, "reused": true }));
    }

    let win = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("float.html".into()))
        .title("澄屿 · 详情")
        .inner_size(W_LOGICAL, h)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(true)
        .always_on_top(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        /* 与主窗 / 主页窗同一套 WebView2 参数（同一数据目录下参数必须一致） */
        .additional_browser_args(crate::desktop::BROWSER_ARGS)
        .build()
        .map_err(|e| format!("detail window: {e}"))?;

    /* 页面 ready 后自己调 detail_take 取内容；这里的 emit 只是兜底 */
    let _ = win.emit("detail-show", payload);
    let _ = win.show();
    Ok(json!({ "ok": true, "reused": false }))
}

/* 主动收起（主页切 tab / 关掉卡片时调，与手势里的 act=close 等价） */
#[tauri::command]
pub fn detail_close(app: AppHandle) {
    hide(&app);
    set_last(None);
}

/* 页面加载完来取内容（新建窗口时 emit 可能早于脚本注册监听） */
#[tauri::command]
pub fn detail_take() -> Option<Value> {
    get_last()
}

/* 主页窗 → 详情窗的实时帧（JPEG dataURL）。主页窗每帧调一次 */
#[tauri::command]
pub fn detail_frame(app: AppHandle, url: String) {
    let _ = app.emit_to(LABEL, "detail-frame", url);
}

/* 详情窗的互动（拖动旋转 / 滚轮 / 按钮 / 关闭）→ 转发给主页窗执行。
 * data 是自由结构：orbit 带 dx/dy，zoom 带 d，cmd 带 {cmd,id,v}，
 * 用一个 Value 省得每加一种手势就改一次签名。 */
#[tauri::command]
pub fn detail_action(app: AppHandle, act: String, data: Option<Value>) {
    if let Some(home) = app.get_webview_window("home") {
        let _ = home.emit("detail-act", json!({ "act": act, "data": data }));
    }
    /* 关闭走这里：先收起窗口，主页窗那边收到 act=close 再清状态、停流 */
    if act == "close" {
        hide(&app);
    }
}

/* 详情窗被系统关掉（Alt+F4 等）时通知主页窗 */
pub fn notify_closed(app: &AppHandle) {
    set_last(None);
    if let Some(home) = app.get_webview_window("home") {
        let _ = home.emit("detail-act", json!({ "act": "closed", "data": null }));
    }
}
