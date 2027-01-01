//! The only place the desktop app knows which OS it runs on.

use liverguard_engine::Driver;
use liverguard_ir::{Bounds, Rect};
use serde::{Deserialize, Serialize};

/// What a script drives: the whole display or a single window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Surface {
    FullScreen,
    Window { number: i64 },
}

impl Surface {
    pub fn fallback_label(self) -> String {
        match self {
            Surface::FullScreen => "整个屏幕".to_string(),
            Surface::Window { number } => format!("窗口 #{number}"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRow {
    pub number: i64,
    pub owner: String,
    pub title: String,
    pub bounds: Rect,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionInfo {
    pub platform: &'static str,
    pub accessibility: bool,
    pub screen_recording: bool,
    pub owner: String,
    pub problems: Vec<String>,
    pub ok: bool,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use liverguard_driver_mac::{notify, permissions, power, window, MacDriver, SurfaceSelector};

    /// macOS menu bar icons always open their menu on click; Windows toggles the window on left click.
    pub const TRAY_MENU_ON_LEFT_CLICK: bool = true;

    pub struct KeepAwakeGuard(#[allow(dead_code)] power::KeepAwakeGuard);

    pub fn keep_awake(reason: &str) -> KeepAwakeGuard {
        KeepAwakeGuard(power::KeepAwakeGuard::new(reason))
    }

    /// True when macOS asks the app to reopen (e.g. clicking its Dock icon) with no visible window.
    pub fn is_reopen_without_windows(event: &tauri::RunEvent) -> bool {
        matches!(
            event,
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            }
        )
    }

    pub fn make_driver(surface: Surface) -> Box<dyn Driver> {
        let selector = match surface {
            Surface::FullScreen => SurfaceSelector::FullScreen,
            Surface::Window { number } => SurfaceSelector::Window {
                number: u32::try_from(number).ok(),
                query: None,
            },
        };
        Box::new(MacDriver::new(selector))
    }

    pub fn list_windows() -> Vec<WindowRow> {
        window::list_windows(true, false)
            .into_iter()
            .map(|w| WindowRow {
                number: w.number as i64,
                label: w.to_string(),
                owner: w.owner,
                title: w.title,
                bounds: Rect::new(w.bounds.x, w.bounds.y, w.bounds.w, w.bounds.h),
            })
            .collect()
    }

    fn info(state: permissions::PermissionState) -> PermissionInfo {
        let owner = permissions::owner_label();
        PermissionInfo {
            platform: "macos",
            accessibility: state.accessibility,
            screen_recording: state.screen_recording,
            problems: state.problems(&owner),
            ok: state.ok(),
            owner,
        }
    }

    pub fn permissions() -> PermissionInfo {
        info(permissions::current_state())
    }

    pub fn request_permissions() -> PermissionInfo {
        info(permissions::request_missing())
    }

    pub fn open_permission_settings(kind: &str) {
        permissions::open_settings(kind);
    }

    pub fn open_external_url(url: &str) -> Result<(), String> {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开浏览器：{e}"))
    }

    pub fn prepare_process() {
        notify::prepare();
    }

    pub fn send_system_notification(
        _app: &tauri::AppHandle,
        title: &str,
        body: &str,
        _request_if_needed: bool,
    ) -> Result<(), String> {
        notify::send(title, body)
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use liverguard_driver_win::{capture, power, window, SurfaceSelector, WinDriver};
    use tauri_plugin_notification::{NotificationExt, PermissionState};

    pub const TRAY_MENU_ON_LEFT_CLICK: bool = false;

    pub struct KeepAwakeGuard(#[allow(dead_code)] power::KeepAwakeGuard);

    pub fn keep_awake(reason: &str) -> KeepAwakeGuard {
        KeepAwakeGuard(power::KeepAwakeGuard::new(reason))
    }

    pub fn is_reopen_without_windows(_event: &tauri::RunEvent) -> bool {
        false
    }

    pub fn make_driver(surface: Surface) -> Box<dyn Driver> {
        let selector = match surface {
            Surface::FullScreen => SurfaceSelector::FullScreen,
            Surface::Window { number } => SurfaceSelector::Window {
                number: Some(number as isize),
                query: None,
            },
        };
        Box::new(WinDriver::new(selector))
    }

    pub fn list_windows() -> Vec<WindowRow> {
        window::list_windows()
            .into_iter()
            .map(|w| WindowRow {
                number: w.number as i64,
                label: w.to_string(),
                owner: w.owner,
                title: w.title,
                bounds: Rect::new(w.bounds.x, w.bounds.y, w.bounds.w, w.bounds.h),
            })
            .collect()
    }

    pub fn permissions() -> PermissionInfo {
        let supported = capture::is_supported();
        PermissionInfo {
            platform: "windows",
            accessibility: true,
            screen_recording: supported,
            owner: "LiverGuard".to_string(),
            problems: if supported {
                vec![]
            } else {
                vec!["需要 Windows 10 1803 或更高版本才能使用 Windows Graphics Capture".to_string()]
            },
            ok: supported,
        }
    }

    pub fn request_permissions() -> PermissionInfo {
        permissions()
    }

    pub fn open_permission_settings(_kind: &str) {}

    pub fn open_external_url(url: &str) -> Result<(), String> {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开浏览器：{e}"))
    }

    /// Coordinates must be physical pixels, so opt out of DPI virtualization.
    pub fn prepare_process() {
        liverguard_driver_win::init_dpi_awareness();
    }

    pub fn send_system_notification(
        app: &tauri::AppHandle,
        title: &str,
        body: &str,
        request_if_needed: bool,
    ) -> Result<(), String> {
        let notifier = app.notification();
        if let Ok(state) = notifier.permission_state() {
            match state {
                PermissionState::Denied => {
                    return Err(
                        "系统通知权限被拒绝，请在系统设置的「通知」里允许 LiverGuard".to_string(),
                    );
                }
                PermissionState::Prompt | PermissionState::PromptWithRationale
                    if request_if_needed =>
                {
                    if matches!(notifier.request_permission(), Ok(PermissionState::Denied)) {
                        return Err(
                            "系统通知权限被拒绝，请在系统设置的「通知」里允许 LiverGuard"
                                .to_string(),
                        );
                    }
                }
                _ => {}
            }
        }
        notifier
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod imp {
    use super::*;

    pub const TRAY_MENU_ON_LEFT_CLICK: bool = false;

    pub struct KeepAwakeGuard;

    pub fn keep_awake(_reason: &str) -> KeepAwakeGuard {
        KeepAwakeGuard
    }

    pub fn is_reopen_without_windows(_event: &tauri::RunEvent) -> bool {
        false
    }

    pub fn make_driver(_surface: Surface) -> Box<dyn Driver> {
        unimplemented!("this platform is not supported yet (macOS and Windows only)")
    }

    pub fn list_windows() -> Vec<WindowRow> {
        vec![]
    }

    pub fn permissions() -> PermissionInfo {
        PermissionInfo {
            platform: "other",
            accessibility: false,
            screen_recording: false,
            owner: String::new(),
            problems: vec![
                "this platform is not supported yet (macOS and Windows only)".to_string(),
            ],
            ok: false,
        }
    }

    pub fn request_permissions() -> PermissionInfo {
        permissions()
    }

    pub fn open_permission_settings(_kind: &str) {}

    pub fn open_external_url(_url: &str) -> Result<(), String> {
        Err("当前平台暂不支持自动打开浏览器".to_string())
    }

    pub fn prepare_process() {}

    pub fn send_system_notification(
        _app: &tauri::AppHandle,
        _title: &str,
        _body: &str,
        _request_if_needed: bool,
    ) -> Result<(), String> {
        Err("当前平台暂不支持系统通知".to_string())
    }
}

pub use imp::{
    is_reopen_without_windows, keep_awake, list_windows, make_driver, open_external_url,
    open_permission_settings, permissions, prepare_process, request_permissions,
    send_system_notification, TRAY_MENU_ON_LEFT_CLICK,
};

/// Logical point of a pixel in a frame.
pub fn pixel_to_global(bounds: &Bounds, px: f64, py: f64) -> (f64, f64) {
    (bounds.x + px / bounds.scale, bounds.y + py / bounds.scale)
}
