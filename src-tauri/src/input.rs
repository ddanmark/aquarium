/* 光标跟随与遮挡检测：15Hz 轮询，把光标位置 / 鱼缸是不是看不见了（被别的窗口盖住）
 * 推给前端。只读不拦截——不装钩子、不给别的进程发消息，杀软无感。
 * 光标坐标映射到虚拟屏幕（鱼缸覆盖全部显示器）。
 * 锁屏判定 ~2s 一次（WTS），与「被窗口盖住」走同一条挂起通道，但原因分开报（前端的开关只管后者）。 */

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TOOLWINDOW,
    WS_EX_TRANSPARENT,
};

use crate::desktop;

static SESSION_LOCKED: AtomicBool = AtomicBool::new(false);

/* 供 watcher 等模块查询（锁屏期间不做 attach） */
pub fn is_session_locked() -> bool {
    SESSION_LOCKED.load(Ordering::Relaxed)
}

#[derive(Serialize, Clone)]
struct CursorPayload {
    x: i32,
    y: i32,
    nx: f64,
    ny: f64,
    desk: bool,
}

#[derive(Serialize, Clone)]
struct VisibilityPayload {
    hidden: bool,
    reason: &'static str, // "lock" 锁屏 / "cover" 被别的窗口盖住
}

#[derive(Serialize, Clone)]
struct PowerPayload {
    battery: bool,
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/* ---------- 缸被别的窗口盖住了吗 ----------
 * 老办法只看前台窗口（盖住缸体 ≥97%，或者在缸体所在那块屏上最大化），漏两种情况：
 *   - 两个窗口并排各盖一半，前台只是其中之一；
 *   - 最大化的窗口上头有个小对话框拿着焦点，前台成了那个小窗。
 * 现在求「所有看得见的窗口」盖住缸体面积的并集。只读顶层窗口的矩形、样式和 DWM 的 cloaked 状态，
 * 不给别的进程发任何消息（既不会把别人卡住，也不会被卡住）。跳过这些不算盖住：
 *   - 桌面自己（Progman / WorkerW）；
 *   - 本进程的窗口（主页窗、展示模式下临时浮到前台的主窗——把它算进去会自己把自己停了）；
 *   - 不可见、最小化的窗口，以及被 DWM 隐藏的窗口（cloaked：别的虚拟桌面上的窗口、收起的开始菜单、
 *     输入法宿主那种铺满全屏的壳层窗口——实测本机就有一个，不排除掉壁纸会被永久判成「被盖住」）；
 *   - 基本是透明的分层窗口：点击穿透的悬浮层、带工具窗样式的窗口阴影和桌面小部件。
 * 按 40px 一格采样、看格心落在哪些窗口矩形里：边界误差最多半格，而判定容差是 3%。 */
const CELL: i32 = 40;
const COVER_STREAK: u32 = 4; // 连续量到几次「盖住」才算数

struct CoverCtx {
    tank: RECT,
    pid: u32,
    cols: i32,
    rows: i32,
    cells: Vec<bool>,
    coverers: Vec<(String, usize)>, // 诊断用：占缸体 ≥3% 的窗口（类名，盖住的格数；互相重叠的会重复计）
}

/* 与窗口矩形 [lo, hi) 相交的格子范围 [a, b)：格心 = 原点 + 格号 × 格宽 + 半格 */
fn cell_span(lo: i32, hi: i32, origin: i32, n: i32) -> (i32, i32) {
    let half = CELL / 2;
    let a = ((lo - origin - half) as f64 / CELL as f64).ceil().max(0.0) as i32;
    let b = ((hi - origin - half) as f64 / CELL as f64).ceil().min(n as f64) as i32;
    (a.min(n), b.max(0))
}

#[cfg(test)]
mod tests {
    use super::{cell_span, CELL};

    /* 格号 c 的格心 = 原点 + c × 格宽 + 半格：格心落在 [lo, hi) 里的格子，必须恰好是 [a, b)，且不越界 */
    #[test]
    fn cell_span_matches_cell_centres() {
        for origin in [0, -13, 40, -1920] {
            for lo in -240..240 {
                for hi in lo..=240 {
                    let (a, b) = cell_span(lo, hi, origin, 10);
                    for c in 0..10 {
                        let centre = origin + c * CELL + CELL / 2;
                        assert_eq!(
                            lo <= centre && centre < hi,
                            a <= c && c < b,
                            "origin {origin} lo {lo} hi {hi} cell {c} -> ({a}, {b})"
                        );
                    }
                }
            }
        }
    }
}

unsafe extern "system" fn cover_cb(hwnd: HWND, l: LPARAM) -> windows::core::BOOL {
    let ctx = &mut *(l.0 as *mut CoverCtx);
    if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
        return true.into();
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    let cls = class_of(hwnd);
    if pid == ctx.pid || cls == "Progman" || cls == "WorkerW" {
        return true.into();
    }
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
    let layered = ex & WS_EX_LAYERED.0 != 0;
    // 分层窗口里点击穿透的（取色、高亮、皮肤）和带工具窗样式的（窗口阴影、桌面小部件）基本是透明的，
    // 盖着也看得见鱼缸。实测本机：企业微信的阴影窗 PerryShadowWnd 算成了盖住 55%
    if layered && (ex & WS_EX_TRANSPARENT.0 != 0 || ex & WS_EX_TOOLWINDOW.0 != 0) {
        return true.into();
    }
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        &mut cloaked as *mut u32 as *mut _,
        std::mem::size_of::<u32>() as u32,
    );
    if cloaked != 0 {
        return true.into();
    }
    let mut r = RECT::default();
    if GetWindowRect(hwnd, &mut r).is_err() {
        return true.into();
    }
    let t = &ctx.tank;
    if r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom {
        return true.into();
    }
    let (c0, c1) = cell_span(r.left, r.right, t.left, ctx.cols);
    let (r0, r1) = cell_span(r.top, r.bottom, t.top, ctx.rows);
    for y in r0..r1 {
        for x in c0..c1 {
            ctx.cells[(y * ctx.cols + x) as usize] = true;
        }
    }
    let n = ((c1 - c0) * (r1 - r0)).max(0) as usize;
    if n * 100 >= ctx.cells.len() * 3 {
        ctx.coverers.push((cls, n));
    }
    true.into()
}

/* 缸体被盖住的千分比（0 ~ 1000），外加盖着的都是些什么窗口（写日志用） */
fn covered_permille(app: &AppHandle) -> (u32, String) {
    let (ax, ay, aw, ah) = desktop::selected_rect(app);
    let (cols, rows) = ((aw + CELL - 1) / CELL, (ah + CELL - 1) / CELL);
    if cols <= 0 || rows <= 0 {
        return (0, String::new());
    }
    let mut ctx = CoverCtx {
        tank: RECT { left: ax, top: ay, right: ax + aw, bottom: ay + ah },
        pid: unsafe { GetCurrentProcessId() },
        cols,
        rows,
        cells: vec![false; (cols * rows) as usize],
        coverers: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(cover_cb), LPARAM(&mut ctx as *mut CoverCtx as isize));
    }
    let total = ctx.cells.len();
    let hit = ctx.cells.iter().filter(|c| **c).count();
    ctx.coverers.sort_by(|a, b| b.1.cmp(&a.1));
    let who: Vec<String> = ctx
        .coverers
        .iter()
        .map(|(cls, n)| format!("{} {}%", cls, n * 100 / total))
        .collect();
    ((hit * 1000 / total) as u32, who.join(", "))
}

/* 锁屏判定：WTSQuerySessionInformation 的 SessionFlags。
 * 权威且不受进程提权影响——OpenInputDesktop 在提权进程下锁屏仍能打开（实测踩坑）。
 * Win10+ 语义：WTS_SESSIONSTATE_LOCK=0，UNLOCK=1。 */
fn session_locked() -> bool {
    use windows::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSINFOEXW, WTS_CURRENT_SESSION,
        WTSSessionInfoEx,
    };
    unsafe {
        let mut buf = windows::core::PWSTR::null();
        let mut bytes = 0u32;
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buf, &mut bytes)
            .is_err()
        {
            return false;
        }
        let flags = if buf.is_null() {
            1i32 // 查询异常时按未锁处理
        } else {
            let info = buf.as_ptr() as *const WTSINFOEXW;
            (*info).Data.WTSInfoExLevel1.SessionFlags
        };
        WTSFreeMemory(buf.as_ptr() as _);
        flags == 0
    }
}

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_hidden: Option<bool> = None;
        let mut last_battery: Option<bool> = None;
        let mut tick: u32 = 0;
        let mut covered_streak = 0u32; // 连续几次量到「盖住」
        let mut cover_hidden = false;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(66));
            tick = tick.wrapping_add(1);
            /* 电源状态 ~10 秒查一次：电池供电时前端把渲染降到 30fps */
            if tick % 150 == 0 {
                let mut st = SYSTEM_POWER_STATUS::default();
                if unsafe { GetSystemPowerStatus(&mut st) }.is_ok() {
                    let battery = st.ACLineStatus == 0 && st.BatteryFlag != 128; // 128 = 无电池
                    if last_battery != Some(battery) {
                        last_battery = Some(battery);
                        if let Some(win) = crate::desktop::main_window(&app) {
                            let _ = win.emit("desk-power", PowerPayload { battery });
                        }
                        println!("[desktop] power: battery={}", battery);
                    }
                }
            }
            /* 锁屏 ~2 秒查一次：锁屏与被窗口盖住走同一条挂起通道 */
            if tick % 30 == 0 {
                let locked = session_locked();
                if locked != SESSION_LOCKED.load(Ordering::Relaxed) {
                    SESSION_LOCKED.store(locked, Ordering::Relaxed);
                    println!("[desktop] session {}", if locked { "locked" } else { "unlocked" });
                    if locked {
                        if let Some(win) = crate::desktop::main_window(&app) {
                            last_hidden = Some(true);
                            let _ = win.emit("desk-visibility", VisibilityPayload { hidden: true, reason: "lock" });
                        }
                    }
                }
            }
            if SESSION_LOCKED.load(Ordering::Relaxed) {
                continue; // 锁屏期间不需要光标 / 遮挡轮询
            }
            let Some(win) = crate::desktop::main_window(&app) else { continue };

            let mut pt = POINT::default();
            let _ = unsafe { GetCursorPos(&mut pt) };
            let mon = desktop::selected_rect_pub(&app);
            let nx = if mon.right > mon.left {
                (pt.x - mon.left) as f64 / (mon.right - mon.left) as f64
            } else {
                0.5
            };
            let ny = if mon.bottom > mon.top {
                (pt.y - mon.top) as f64 / (mon.bottom - mon.top) as f64
            } else {
                0.5
            };

            let fg = unsafe { GetForegroundWindow() };
            let fg_class = class_of(fg);
            let desk_active = fg_class == "Progman" || fg_class == "WorkerW";

            /* 遮挡 ~0.13s 量一次（已经停了就每拍都量，好尽快恢复）。连续 COVER_STREAK 次都盖住 ≥97%
             * 才算数——切窗口、弹菜单的一瞬间不至于把鱼缸停了；露出来一次就立刻恢复。 */
            let mut hidden = cover_hidden;
            if tick % 2 == 0 || cover_hidden {
                let (cov, who) = covered_permille(&app);
                if tick == 2 {
                    println!("[desktop] cover at start: {}‰ [{}]", cov, who); // 启动时留一笔，方便查「一开就停」
                }
                covered_streak = if cov >= 970 { covered_streak.saturating_add(1) } else { 0 };
                let now_hidden = covered_streak >= COVER_STREAK;
                if now_hidden != cover_hidden {
                    cover_hidden = now_hidden;
                    println!(
                        "[desktop] cover: {} ({}‰) [{}]",
                        if cover_hidden { "hidden" } else { "visible" },
                        cov,
                        who
                    );
                }
                hidden = cover_hidden;
            }

            /* 前台不是桌面时鱼不反应：光标事件降到 ~2Hz 省事件流 */
            if desk_active || tick % 8 == 0 {
                let _ = win.emit(
                    "desk-cursor",
                    CursorPayload {
                        x: pt.x,
                        y: pt.y,
                        nx: nx.clamp(0.0, 1.0),
                        ny: ny.clamp(0.0, 1.0),
                        desk: desk_active,
                    },
                );
            }
            /* 解锁后走正常流：last_hidden 仍为 true（锁屏时设的），这里会补发 false */
            if last_hidden != Some(hidden) {
                last_hidden = Some(hidden);
                let _ = win.emit(
                    "desk-visibility",
                    VisibilityPayload { hidden, reason: if hidden { "cover" } else { "" } },
                );
            }
        }
    });
}
