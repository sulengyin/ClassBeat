//! 给未来"设置窗口"和调试预留的命令（页面目前不需要 IPC，一律走本地 HTTP）。
//!
//! 这些命令也方便维护者用 `tauri dev` 时在控制台里直接调：
//!   await window.__TAURI_INTERNALS__.invoke('app_status')

use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::{logging, server, ui, window, AppState};

#[tauri::command]
pub fn app_status(app: AppHandle) -> serde_json::Value {
    let st = app.state::<AppState>();
    json!({
        "product": crate::config::APP_NAME,
        "version": env!("CARGO_PKG_VERSION"),
        "shell": true,
        "port": st.port(),
        "serverRunning": st.server.is_running(),
        "installRoot": st.paths.install_root.to_string_lossy(),
        "dataDir": st.paths.data.to_string_lossy(),
        "logDir": st.paths.logs.to_string_lossy(),
    })
}

#[tauri::command]
pub fn restart_server(app: AppHandle) {
    restart_server_inner(&app);
}

/// 托盘与命令共用：停掉旧进程 → 重新拉起 → 重开大屏（页面里的 SSE 会自己重连）。
pub fn restart_server_inner(app: &AppHandle) {
    logging::info("手动重启后台服务");
    server::stop(app);
    server::boot(app.clone());
}

#[tauri::command]
pub fn open_screen_window(app: AppHandle) {
    window::show_or_open(&app);
}

/// 查询大屏窗口当前是否 OS 级全屏。
///
/// 页面「全屏」按钮的文字必须取自掌控状态的这一层（窗口），
/// 不能再读 `document.fullscreenElement`——那是 DOM 的另一套状态，
/// 与本窗口的 `set_fullscreen` 互不同步（2026-12-03 真机 bug）。
#[tauri::command]
pub fn screen_fullscreen_state(app: AppHandle) -> bool {
    /* 拿不到窗口或读取失败时必须回 false：真值未知时回 true 会让前端
       误判"已经全屏"，规则页恢复就会跳过 set_fullscreen，导航随后把窗口
       打回小窗（2026-12-06 复发根因③）。 */
    let on = app
        .get_webview_window("screen")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false);
    logging::info(&format!("查询大屏全屏状态：{on}"));
    on
}

/// 切换大屏窗口的 OS 级全屏，返回切换后的真实状态。
/// 前端据此回写按钮文字，保证"看到的"就是"窗口实际的"。
#[tauri::command]
pub fn screen_set_fullscreen(app: AppHandle, on: bool) -> bool {
    let mut result = on;
    if let Some(w) = app.get_webview_window("screen") {
        match w.set_fullscreen(on) {
            Ok(()) => result = w.is_fullscreen().unwrap_or(on),
            Err(e) => logging::error(&format!("切换全屏失败：{e}")),
        }
    }
    result
}

#[tauri::command]
pub fn open_phone(app: AppHandle) {
    window::open_phone(&app);
}

#[tauri::command]
pub fn open_logs(app: AppHandle) {
    let dir = app.state::<AppState>().paths.logs.clone();
    ui::open_folder(&dir);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::shutdown(&app);
}
