/* 开机自启：HKCU Run 键，托盘里可开关。
 * 用 reg.exe 命令而不是裸调 Win32 Registry API——行为一致，代码短一个量级。 */

use std::process::Command;

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE_NAME: &str = "chengyu-desktop";

pub fn enabled() -> bool {
    Command::new("reg")
        .args(["query", RUN_KEY, "/v", VALUE_NAME])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn set(on: bool) -> bool {
    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().to_string(),
        Err(_) => return false,
    };
    let out = if on {
        Command::new("reg")
            .args(["add", RUN_KEY, "/v", VALUE_NAME, "/t", "REG_SZ", "/d", &exe, "/f"])
            .output()
    } else {
        Command::new("reg")
            .args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"])
            .output()
    };
    out.map(|o| o.status.success()).unwrap_or(false)
}
