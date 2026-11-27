/* WorkerW 壁纸嵌入：把主窗口挂到桌面图标层之下。
 * 挂载策略（v2，修复"盖住图标 / 不全屏"）：
 *   - 图标层 SHELLDLL_DefView 的宿主窗口（Progman 或某个 WorkerW）是"锚"；
 *   - 0x052C 触发后轮询找壁纸 WorkerW（锚的下一个顶层兄弟）→ 挂上去，天然在图标之下；
 *   - 找不到壁纸层时兜底挂"锚"本身，并显式插到 DefView 正下方
 *     （不能挂 Progman 了事：图标层若已移入别的顶层 WorkerW，Progman 的任何
 *      子窗口都会渲染在它之上，整屏盖住图标——实测踩坑）；
 *   - 尺寸覆盖整个虚拟屏幕（多屏拼接），坐标按父窗口客户区原点换算；
 *   - watcher：锁屏期间不动手，解锁瞬间 / 父窗失效 / 尺寸漂移时自动修复。 */

use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, Monitor, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_INVALIDATE};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW,
    GetDesktopWindow, GetSystemMetrics, GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
    IsWindow, IsWindowVisible, SendMessageTimeoutW, SetWindowLongPtrW, SetParent, SetWindowPos,
    ShowWindow, GA_PARENT, GWL_EXSTYLE, GW_CHILD, GW_HWNDNEXT,
    HWND_BOTTOM, SMTO_NORMAL, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    SW_RESTORE, WINDOW_EX_STYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

const ATTACH_MSG: u32 = 0x052C;

/* WebView2 启动参数（三个窗口必须完全一致，否则同一数据目录下会创建失败）。
 * 关键项：关掉 Chromium 的原生窗口遮挡检测与后台节流。
 * 壁纸窗永远"被别的窗口盖着"，最小化/还原别的程序会让遮挡检测把它判成
 * occluded，rAF 直接停摆——表现就是"副屏操作几下，鱼就不动了，点一下别的
 * 软件又活过来"。这个开关是关掉该行为的官方做法。 */
pub const BROWSER_ARGS: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion",
    " --disable-backgrounding-occluded-windows",
    " --disable-renderer-backgrounding",
    " --disable-background-timer-throttling",
    " --autoplay-policy=no-user-gesture-required"
);

/* 显示模式：both = 虚拟屏全铺；"m<N>" = 按 x 排序的第 N 块显示器；
 * left / right 为旧值（分别映射首/末屏），兼容旧 settings.json */
static DISPLAY_MODE: Mutex<String> = Mutex::new(String::new());

pub fn set_display_mode(mode: &str) {
    *DISPLAY_MODE.lock().unwrap() = mode.to_string();
}

pub fn display_mode() -> String {
    DISPLAY_MODE.lock().unwrap().clone()
}

pub fn monitors_xsorted(app: &AppHandle) -> Vec<Monitor> {
    let mut ms: Vec<Monitor> = app.available_monitors().unwrap_or_default();
    ms.sort_by_key(|m| (m.position().x, m.position().y));
    ms
}

/* 展示方案（fancy/standard/eco/still）：前端 scheme-changed 后自适配渲染参数 */
static SCHEME: Mutex<String> = Mutex::new(String::new());

pub fn set_scheme(mode: &str) {
    *SCHEME.lock().unwrap() = mode.to_string();
}

pub fn get_scheme() -> String {
    SCHEME.lock().unwrap().clone()
}
/* 鱼缸实际覆盖的屏幕矩形（attach / watcher / 光标映射都用它） */
pub fn selected_rect(app: &AppHandle) -> (i32, i32, i32, i32) {
    let ms = monitors_xsorted(app);
    let mode = display_mode();
    match mode.as_str() {
        "both" | "" => return virtual_rect(),
        "left" => {
            if !ms.is_empty() {
                let p = ms[0].position();
                let s = ms[0].size();
                return (p.x, p.y, s.width as i32, s.height as i32);
            }
        }
        "right" => {
            if !ms.is_empty() {
                let m = ms.last().unwrap();
                let p = m.position();
                let s = m.size();
                return (p.x, p.y, s.width as i32, s.height as i32);
            }
        }
        m if m.starts_with('m') => {
            if let Ok(idx) = m[1..].parse::<usize>() {
                if let Some(mon) = ms.get(idx) {
                    let p = mon.position();
                    let s = mon.size();
                    return (p.x, p.y, s.width as i32, s.height as i32);
                }
            }
        }
        _ => {}
    }
    virtual_rect()
}

pub fn selected_rect_pub(app: &AppHandle) -> RECT {
    let (l, t, r, b) = selected_rect(app);
    RECT { left: l, top: t, right: l + r, bottom: t + b }
}

fn shell_exstyle() -> WINDOW_EX_STYLE {
    // 不用 WS_EX_LAYERED：不透明壁纸层用不上，还引入分层窗口初始化的坑
    WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/* 主窗当前用的 label。正常是 "main"；重建后变成 "main-r1"、"main-r2"……
 * 为什么不复用 "main"：父窗（explorer 的 WorkerW）被销毁时，HWND 随之消失，
 * Tauri 那条 webview 记录再也等不到 Destroyed 事件，同 label 建窗会一直报
 * "a webview with label `main` already exists"（2026-11-25 实测，debug 版日志）。
 * 所以每次重建换一个 label，全壳统一经 main_label()/main_window() 取当前那个；
 * capabilities 里用 "main*" 把重建出来的窗一并授权。 */
static MAIN_LABEL: Mutex<String> = Mutex::new(String::new());
static REBUILD_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

pub fn main_label() -> String {
    let l = MAIN_LABEL.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if l.is_empty() {
        "main".to_string()
    } else {
        l
    }
}

pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(&main_label())
}

fn find_progman() -> HWND {
    unsafe { FindWindowW(w!("Progman"), PCWSTR::null()) }.unwrap_or_default()
}

/* 图标层锚点：包含 SHELLDLL_DefView 直属子窗口的顶层窗口 */
struct HostCtx {
    host: HWND,
    defview: HWND,
}

impl Default for HostCtx {
    fn default() -> Self {
        Self { host: HWND::default(), defview: HWND::default() }
    }
}

unsafe extern "system" fn enum_cb(hwnd: HWND, l: LPARAM) -> BOOL {
    let ctx = &mut *(l.0 as *mut HostCtx);
    if let Ok(defview) = FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), PCWSTR::null()) {
        if !defview.is_invalid() {
            ctx.host = hwnd;
            ctx.defview = defview;
            return BOOL::from(false); // 找到即停
        }
    }
    BOOL::from(true)
}

fn find_host() -> HostCtx {
    let mut ctx = HostCtx::default();
    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut HostCtx as isize));
    }
    ctx
}

/* 壁纸 WorkerW：锚点宿主的下一个顶层兄弟 */
fn find_wallpaper_workerw(host: HWND) -> Option<HWND> {
    let next = unsafe { GetWindow(host, GW_HWNDNEXT) }.ok()?;
    if !next.is_invalid() && class_of(next) == "WorkerW" {
        Some(next)
    } else {
        None
    }
}

/* 虚拟屏幕（所有显示器拼成的桌面）物理矩形 */
pub fn virtual_rect() -> (i32, i32, i32, i32) {
    unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    }
}

pub fn apply_exstyle(hwnd: HWND, on: bool) {
    unsafe {
        let cur = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let bits = shell_exstyle().0;
        let next = if on { cur | bits } else { cur & !bits };
        let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next as isize);
    }
}

/* 挂载到壁纸层；失败兜底挂图标宿主；再失败返回 Err（调用方降级普通窗口） */
pub fn attach(app: &AppHandle) -> Result<(), String> {
    let win = main_window(app).ok_or("main window missing")?;
    let hwnd = win.hwnd().map_err(|e| e.to_string())?;

    let progman = find_progman();
    if progman.is_invalid() {
        return Err("Progman not found".into());
    }
    /* 先请系统生成 WorkerW，再轮询枚举（shell 生成有延迟） */
    unsafe {
        let _ = SendMessageTimeoutW(progman, ATTACH_MSG, WPARAM(0), LPARAM(0), SMTO_NORMAL, 1000, None);
    }
    let mut host = HostCtx::default();
    let mut wallpaper = None;
    for _ in 0..5 {
        host = find_host();
        if !host.host.is_invalid() {
            wallpaper = find_wallpaper_workerw(host.host);
            if wallpaper.is_some() {
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    if host.host.is_invalid() {
        return Err("icon layer (SHELLDLL_DefView) not found".into());
    }

    let (target, insert_after) = match wallpaper {
        Some(w) => (w, None),                    // 壁纸层：贴底，图标宿主天然在其上
        None => (host.host, Some(host.defview)), // 兜底：挂锚点，紧贴图标层之下
    };

    /* 锁屏过渡等场景可能把窗口最小化：先恢复，否则 SetWindowPos 只会挪动最小化框 */
    if unsafe { IsIconic(hwnd) }.as_bool() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
    }

    /* 覆盖整个虚拟屏幕；SetWindowPos 的坐标相对父窗口客户区 */
    let (vx, vy, vw, vh) = selected_rect(app);
    let mut pr = RECT::default();
    let _ = unsafe { GetWindowRect(target, &mut pr) };
    let (cx, cy) = (vx - pr.left, vy - pr.top);

    unsafe {
        SetParent(hwnd, Some(target)).map_err(|e| format!("SetParent: {e}"))?;
    }
    apply_exstyle(hwnd, true);
    unsafe {
        /* SWP_NOACTIVATE 必须带：激活会把窗口顶到兄弟层最上，覆盖插入位置（实测踩坑） */
        let r = SetWindowPos(
            hwnd,
            insert_after.or(Some(HWND_BOTTOM)),
            cx,
            cy,
            vw,
            vh,
            SWP_SHOWWINDOW | SWP_FRAMECHANGED | SWP_NOACTIVATE,
        );
        println!("[desktop] SetWindowPos ok={}", r.is_ok());
    }

    /* 回读校验并留痕，方便诊断"不全屏 / 盖图标" */
    let mut rb = RECT::default();
    let _ = unsafe { GetWindowRect(hwnd, &mut rb) };
    let icons_visible = unsafe { IsWindowVisible(host.defview) }.as_bool();
    println!(
        "[desktop] attached: parent={} wallpaper={} iconsVisible={}",
        class_of(target),
        wallpaper.is_some(),
        icons_visible
    );
    println!(
        "[desktop] childRect=({},{},{},{}) expect=({},{},{},{})",
        rb.left, rb.top, rb.right, rb.bottom, cx, cy, cx + vw, cy + vh
    );
    Ok(())
}

/* Z 序自检：兜底拓扑下若我们的窗口跑到图标层之上（win.show() 激活、
 * 其他应用抢焦点等都可能触发），插回 DefView 正下方。 */
fn above_icons(hwnd: HWND, host: &HostCtx) -> bool {
    let mut cur = unsafe { GetWindow(host.host, GW_CHILD) }.unwrap_or_default();
    for _ in 0..16 {
        if cur.is_invalid() {
            break;
        }
        if cur == host.defview {
            return false; // 先遇到图标层 → 我们在它之下 ✓
        }
        if cur == hwnd {
            return true; // 先遇到我们 → 盖住图标 ✗
        }
        cur = unsafe { GetWindow(cur, GW_HWNDNEXT) }.unwrap_or_default();
    }
    false
}

pub fn ensure_below_icons(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    let Ok(hwnd) = win.hwnd() else { return };
    let host = find_host();
    if host.host.is_invalid() || host.defview.is_invalid() {
        return;
    }
    let parent = unsafe { GetAncestor(hwnd, GA_PARENT) };
    if parent.is_invalid() || parent != host.host {
        return; // 挂在壁纸 WorkerW 时图标宿主天然在上，无需处理
    }
    if above_icons(hwnd, &host) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(host.defview),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
        println!("[desktop] z-order repaired (below icons)");
    }
}

/* 前台展示模式：图鉴等需要交互的模态场景——主窗临时脱离壁纸层变前台全屏窗口，
 * 结束后挂回。与已废弃的管理面板不同：这是短暂模态（看完图鉴即收回）。 */
static PRESENTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn is_presenting() -> bool {
    PRESENTING.load(std::sync::atomic::Ordering::Relaxed)
}

/* ---------- 壁纸主窗被销毁后的重建（v0.1.18） ----------
 * 主窗是 SetParent 到 explorer 的 WorkerW 下的**子窗口**：explorer 一退出/崩溃，
 * 系统会销毁它名下所有窗口，主窗跟着陪葬（2026-11-25 实测：18:39:25 explorer 崩，
 * 之后进程里只剩主页窗，桌面没鱼、模拟与自动保存一起停摆）。
 * 子窗口没法在父窗口消失时幸存，唯一出路是整窗重建：换一个 label（见 MAIN_LABEL）、
 * 同 WebView2 参数建一个新窗，再挂回壁纸层。页面从 localStorage 的存档恢复（每 6 秒一存），
 * lastReal 会让 SIM 补算离线进度，损失上限约一个保存周期。 */
static REBUILDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static RETRY_AFTER: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/* 窗口对象在、HWND 也有效才算活着。父窗被销毁后，Tauri 的 webview 记录并不会消失
 * （HWND 先没了，Destroyed 事件不会来），`hwnd()` 仍会给一个失效的句柄，所以必须再过一道
 * `IsWindow`——只判 Option 会把死窗当成活的，永远不重建（实测踩坑）。 */
fn main_window_alive(app: &AppHandle) -> bool {
    let Some(win) = main_window(app) else { return false };
    let Ok(hwnd) = win.hwnd() else { return false };
    !hwnd.is_invalid() && unsafe { IsWindow(Some(hwnd)) }.as_bool()
}

pub fn rebuild_main(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if REBUILDING.swap(true, Ordering::SeqCst) {
        return; // 上一轮还在建，别叠窗
    }
    /* 连续失败时退避 10 秒，别每 2 秒重试一次刷屏 */
    if let Some(t) = *RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) {
        if std::time::Instant::now() < t {
            REBUILDING.store(false, Ordering::SeqCst);
            return;
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        /* present 标记先复位：窗口都没了，再"展示中"会让 watcher 永远跳过重建 */
        PRESENTING.store(false, Ordering::Relaxed);

        /* 换 label：旧的那条 webview 记录已经清不掉（HWND 先没了，等不到 Destroyed），
         * 只能另起一个 label 建新窗，见 MAIN_LABEL 注释 */
        let seq = REBUILD_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
        let label = format!("main-r{seq}");
        *MAIN_LABEL.lock().unwrap_or_else(|e| e.into_inner()) = label.clone();

        let built = WebviewWindowBuilder::new(
            &handle,
            &label,
            WebviewUrl::App("index.html?mode=desk".into()),
        )
        .title("澄屿 · 桌面水族箱")
        .inner_size(1280.0, 720.0)
        .position(0.0, 0.0)
        .decorations(false)
        .shadow(false)
        .resizable(true)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        /* 与 tauri.conf.json / 主页窗同一串参数（同一数据目录下必须一致，见 BROWSER_ARGS 注释） */
        .additional_browser_args(BROWSER_ARGS)
        .build();

        match built {
            Ok(win) => {
                if let Err(e) = attach(&handle) {
                    println!("[desktop] rebuild attach failed: {e}");
                }
                let _ = win.show();
                ensure_below_icons(&handle);
                *RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) = None;
                println!("[desktop] main window rebuilt after shell restart");
                notify_rebuilt(&handle);
            }
            Err(e) => {
                println!("[desktop] rebuild failed: {e}");
                *RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(std::time::Instant::now() + std::time::Duration::from_secs(10));
            }
        }
        REBUILDING.store(false, Ordering::SeqCst);
    });
}

/* 重建是用户看得见的状态变化（鱼缸先是整块没了），给一条系统通知，
 * 免得玩家以为鱼自己蒸发了 */
fn notify_rebuilt(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app
        .notification()
        .builder()
        .title("澄屿 · 桌面水缸已自动挂回")
        .body("资源管理器重启过，鱼缸窗口被一起关掉了；已重建并从存档恢复。")
        .show();
}

/* present 小窗尺寸：只展示单个物种的 3D 模型 */
const PRESENT_W: i32 = 480;
const PRESENT_H: i32 = 400;

pub fn enter_present(app: &AppHandle) {
    if is_presenting() {
        return;
    }
    let Some(win) = main_window(app) else { return };
    let Ok(hwnd) = win.hwnd() else { return };
    PRESENTING.store(true, std::sync::atomic::Ordering::Relaxed);
    unsafe {
        let _ = SetParent(hwnd, None);
    }
    apply_exstyle(hwnd, false);
    /* 小窗居中所选屏幕区域（不铺满全屏——用户只要一个可关闭的小窗口） */
    let (vx, vy, vw, vh) = selected_rect(app);
    let px = vx + (vw - PRESENT_W) / 2;
    let py = vy + (vh - PRESENT_H) / 3;
    let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
    let _ = win.set_size(PhysicalSize::new(PRESENT_W.max(1) as u32, PRESENT_H.max(1) as u32));
    let _ = win.show();
    let _ = win.set_focus();
    let _ = win.set_always_on_top(true);   // 保证盖在桌面/图标上，收起时还原
    println!("[desktop] present mode on ({PRESENT_W}x{PRESENT_H})");
}

pub fn exit_present(app: &AppHandle) {
    if !is_presenting() {
        return;
    }
    let Some(win) = main_window(app) else { return };
    PRESENTING.store(false, std::sync::atomic::Ordering::Relaxed);
    let _ = win.set_always_on_top(false);
    if let Err(e) = attach(app) {
        println!("[desktop] re-attach after present failed: {e}");
    }
    println!("[desktop] present mode off");
}

/* 退出前脱离并让系统重绘壁纸层，避免留黑块 */
pub fn detach(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = SetParent(hwnd, None);
        }
        apply_exstyle(hwnd, false);
        let _ = unsafe {
            let desktop = GetDesktopWindow();
            RedrawWindow(Some(desktop), None, None, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN)
        };
    }
}

/* 自愈 watcher：
 * - 主窗被系统销毁（explorer 崩溃/重启，子窗口连坐）→ 整窗重建（v0.1.18）
 * - 锁屏期间（WTS 判定）绝不 attach，解锁后按需修复
 * - 父窗口失效（explorer 重启但窗口还在）→ 重挂
 * - 尺寸/位置漂移（shell 重排、DPI 变化）→ 重挂
 * - 被最小化（锁屏过渡 / 用户误操作）→ 恢复并重新铺满 */
pub fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        /* 先判窗口死活：present 期间窗口只是脱离壁纸层，仍是活的，
         * 所以"没了就重建"必须排在 present 跳过之前，否则展示中被销毁就再也不重建了 */
        if !main_window_alive(&app) {
            println!("[desktop] main window gone (shell restart?), rebuilding");
            rebuild_main(&app);
            continue;
        }
        if crate::input::is_session_locked() || is_presenting() {
            continue;
        }
        let Some(win) = main_window(&app) else { continue };
        let Ok(hwnd) = win.hwnd() else { continue };

        if unsafe { IsIconic(hwnd) }.as_bool() {
            println!("[desktop] window minimized, restoring");
            unsafe {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
        }

        let parent = unsafe { GetAncestor(hwnd, GA_PARENT) };
        let parent_ok =
            !parent.is_invalid() && unsafe { IsWindow(Some(parent)) }.as_bool();

        /* 尺寸校验：子窗口矩形应恰好覆盖虚拟屏（父客户区相对坐标） */
        let mut rect_ok = parent_ok;
        if parent_ok {
            let mut r = RECT::default();
            let _ = unsafe { GetWindowRect(hwnd, &mut r) };
            let mut pr = RECT::default();
            let _ = unsafe { GetWindowRect(parent, &mut pr) };
            let (vx, vy, vw, vh) = selected_rect(&app);
            rect_ok = (r.left - (vx - pr.left)).abs() <= 2
                && (r.top - (vy - pr.top)).abs() <= 2
                && ((r.right - r.left) - vw).abs() <= 2
                && ((r.bottom - r.top) - vh).abs() <= 2;
        }

        if !parent_ok || !rect_ok {
            println!("[desktop] repair: parentOk={} rectOk={}", parent_ok, rect_ok);
            if let Err(e) = attach(&app) {
                println!("[desktop] re-attach failed: {e}");
            }
        } else {
            ensure_below_icons(&app);
        }
    });
}
