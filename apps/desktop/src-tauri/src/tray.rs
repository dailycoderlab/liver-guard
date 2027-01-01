//! System tray icon, dynamic status menu, and main-window show/hide helpers.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::AppState;
use crate::platform;

const TRAY_ID: &str = "main-tray";
const MENU_STATUS: &str = "tray_status";
const MENU_TOGGLE: &str = "tray_toggle";
const MENU_STOP: &str = "tray_stop";
const MENU_QUIT: &str = "tray_quit";

/// Frontend event asking the UI to confirm quitting (running script / unsaved edits).
pub const QUIT_REQUESTED_EVENT: &str = "app-quit-requested";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayRunStatus {
    Idle,
    Running {
        script: String,
        round: u32,
        total_rounds: u32,
    },
    RunningMany {
        count: usize,
    },
    Stopping {
        script: String,
    },
    StoppingMany {
        count: usize,
    },
}

pub struct TrayState<R: Runtime = tauri::Wry> {
    status_item: MenuItem<R>,
    toggle_item: MenuItem<R>,
    stop_item: MenuItem<R>,
}

impl<R: Runtime> TrayState<R> {
    pub fn sync_window_visible(&self, visible: bool) {
        let label = if visible {
            "隐藏主窗口"
        } else {
            "显示主窗口"
        };
        let _ = self.toggle_item.set_text(label);
    }

    pub fn set_run_status(&self, app: &AppHandle<R>, status: TrayRunStatus) {
        let (menu_text, tooltip, can_stop, stop_label) = format_status(&status);
        let _ = self.status_item.set_text(&menu_text);
        let _ = self.stop_item.set_text(stop_label);
        let _ = self.stop_item.set_enabled(can_stop);
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(&tooltip));
        }
    }
}

fn format_status(status: &TrayRunStatus) -> (String, String, bool, &'static str) {
    match status {
        TrayRunStatus::Idle => (
            "状态：空闲".to_string(),
            "LiverGuard — 空闲".to_string(),
            false,
            "停止脚本",
        ),
        TrayRunStatus::Running {
            script,
            round,
            total_rounds,
        } => {
            let detail = if *total_rounds > 1 {
                format!("{script}（第 {round}/{total_rounds} 轮）")
            } else {
                script.clone()
            };
            (
                format!("运行中：{detail}"),
                format!("LiverGuard — 运行中：{detail}"),
                true,
                "停止脚本",
            )
        }
        TrayRunStatus::RunningMany { count } => (
            format!("运行中：{count} 个窗口"),
            format!("LiverGuard — 运行中：{count} 个窗口"),
            true,
            "停止全部任务",
        ),
        TrayRunStatus::Stopping { script } => (
            format!("正在停止：{script}"),
            format!("LiverGuard — 正在停止：{script}"),
            false,
            "停止脚本",
        ),
        TrayRunStatus::StoppingMany { count } => (
            format!("正在停止：{count} 个窗口"),
            format!("LiverGuard — 正在停止：{count} 个窗口"),
            false,
            "停止全部任务",
        ),
    }
}

pub fn init(app: &tauri::App) -> tauri::Result<()> {
    let status_item = MenuItem::with_id(app, MENU_STATUS, "状态：空闲", false, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, MENU_TOGGLE, "隐藏主窗口", true, None::<&str>)?;
    let stop_item = MenuItem::with_id(app, MENU_STOP, "停止脚本", false, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 LiverGuard", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&status_item, &toggle_item, &stop_item, &sep, &quit_item],
    )?;

    app.manage(TrayState {
        status_item,
        toggle_item,
        stop_item,
    });

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("LiverGuard — 空闲")
        .show_menu_on_left_click(platform::TRAY_MENU_ON_LEFT_CLICK)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_TOGGLE => toggle_main_window(app),
            MENU_STOP => {
                let state = app.state::<AppState>();
                state.request_stop_all("tray");
                state.sync_tray(app);
            }
            MENU_QUIT => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if !platform::TRAY_MENU_ON_LEFT_CLICK {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    toggle_main_window(tray.app_handle());
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

pub fn set_run_status(app: &AppHandle, status: TrayRunStatus) {
    if let Some(tray) = app.try_state::<TrayState>() {
        tray.set_run_status(app, status);
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Some(tray) = app.try_state::<TrayState>() {
        tray.sync_window_visible(true);
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    if let Some(tray) = app.try_state::<TrayState>() {
        tray.sync_window_visible(false);
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        hide_main_window(app);
    } else {
        show_main_window(app);
    }
}

/// Ask the frontend to run the unified quit flow (confirm active run / unsaved edits),
/// falling back to direct exit if the main window is no longer present.
pub fn request_quit(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        let _ = app.emit(QUIT_REQUESTED_EVENT, ());
    } else {
        let state = app.state::<AppState>();
        state.mark_exiting();
        state.stop_live();
        state.request_stop_all("quit");
        app.exit(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_labels_cover_idle_single_and_multi_round() {
        let (menu, tip, stop, stop_label) = format_status(&TrayRunStatus::Idle);
        assert_eq!(menu, "状态：空闲");
        assert_eq!(tip, "LiverGuard — 空闲");
        assert!(!stop);
        assert_eq!(stop_label, "停止脚本");

        let (menu, tip, stop, stop_label) = format_status(&TrayRunStatus::Running {
            script: "契灵".into(),
            round: 1,
            total_rounds: 1,
        });
        assert_eq!(menu, "运行中：契灵");
        assert_eq!(tip, "LiverGuard — 运行中：契灵");
        assert!(stop);
        assert_eq!(stop_label, "停止脚本");

        let (menu, tip, stop, _) = format_status(&TrayRunStatus::Running {
            script: "契灵".into(),
            round: 3,
            total_rounds: 10,
        });
        assert_eq!(menu, "运行中：契灵（第 3/10 轮）");
        assert_eq!(tip, "LiverGuard — 运行中：契灵（第 3/10 轮）");
        assert!(stop);

        let (menu, tip, stop, stop_label) = format_status(&TrayRunStatus::RunningMany { count: 3 });
        assert_eq!(menu, "运行中：3 个窗口");
        assert_eq!(tip, "LiverGuard — 运行中：3 个窗口");
        assert!(stop);
        assert_eq!(stop_label, "停止全部任务");

        let (menu, _, stop, _) = format_status(&TrayRunStatus::Stopping {
            script: "契灵".into(),
        });
        assert_eq!(menu, "正在停止：契灵");
        assert!(!stop);

        let (menu, _, stop, stop_label) = format_status(&TrayRunStatus::StoppingMany { count: 2 });
        assert_eq!(menu, "正在停止：2 个窗口");
        assert!(!stop);
        assert_eq!(stop_label, "停止全部任务");
    }
}
