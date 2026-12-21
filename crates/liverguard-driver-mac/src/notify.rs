//! Native macOS desktop notifications.
//!
//! Packaged `.app` builds use `UNUserNotificationCenter` (`UserNotifications.framework`)
//! with a delegate that presents banners even when LiverGuard is frontmost, and report
//! real authorization / delivery errors instead of silently dropping them.
//!
//! Unbundled development binaries (e.g. `tauri dev` running `target/debug/...`) cannot
//! instantiate `UNUserNotificationCenter` because macOS throws an exception when no
//! `.app` bundle proxy exists; those fall back to `osascript`'s `display notification`.

use std::process::Command;
use std::ptr::NonNull;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationSettings,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

const SETTINGS_TIMEOUT: Duration = Duration::from_secs(5);
const AUTH_PROMPT_TIMEOUT: Duration = Duration::from_secs(60);
const DELIVER_TIMEOUT: Duration = Duration::from_secs(5);

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "LiverGuardNotificationDelegate"]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            completion_handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            completion_handler.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }
    }
);

impl NotificationDelegate {
    fn new() -> Retained<Self> {
        unsafe { msg_send![Self::alloc(), init] }
    }
}

/// Holds the process-wide notification delegate alive (UNUserNotificationCenter.delegate is weak).
struct RetainedDelegate(#[allow(dead_code)] Retained<NotificationDelegate>);

unsafe impl Send for RetainedDelegate {}
unsafe impl Sync for RetainedDelegate {}

static DELEGATE: OnceLock<RetainedDelegate> = OnceLock::new();

/// True only when running from a packaged `.app` bundle with a bundle identifier.
pub fn has_app_bundle() -> bool {
    let bundle = NSBundle::mainBundle();
    let Some(id) = bundle.bundleIdentifier() else {
        return false;
    };
    let path = bundle.bundlePath().to_string();
    !id.to_string().is_empty() && path.ends_with(".app")
}

/// Install the foreground-banner delegate early when running as a `.app` bundle.
pub fn prepare() {
    if has_app_bundle() {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        install_delegate(&center);
    }
}

fn install_delegate(center: &UNUserNotificationCenter) {
    let holder = DELEGATE.get_or_init(|| RetainedDelegate(NotificationDelegate::new()));
    let proto = ProtocolObject::from_ref(&*holder.0);
    center.setDelegate(Some(proto));
}

/// Deliver a native macOS banner notification.
pub fn send(title: &str, body: &str) -> Result<(), String> {
    if has_app_bundle() {
        send_via_user_notifications(title, body)
    } else {
        send_via_osascript(title, body)
    }
}

fn authorization_status(
    center: &UNUserNotificationCenter,
) -> Result<UNAuthorizationStatus, String> {
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        let status = unsafe { settings.as_ref().authorizationStatus() };
        let _ = tx.send(status);
    });
    center.getNotificationSettingsWithCompletionHandler(&block);
    rx.recv_timeout(SETTINGS_TIMEOUT)
        .map_err(|_| "查询系统通知权限超时".to_string())
}

fn request_authorization(center: &UNUserNotificationCenter) -> Result<bool, String> {
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |granted: Bool, err: *mut NSError| {
        let result = if err.is_null() {
            Ok(granted.as_bool())
        } else {
            let msg = unsafe { (&*err).localizedDescription().to_string() };
            Err(msg)
        };
        let _ = tx.send(result);
    });
    let options = UNAuthorizationOptions::Alert
        | UNAuthorizationOptions::Sound
        | UNAuthorizationOptions::Badge;
    center.requestAuthorizationWithOptions_completionHandler(options, &block);
    rx.recv_timeout(AUTH_PROMPT_TIMEOUT)
        .map_err(|_| "等待系统通知授权超时".to_string())?
}

fn send_via_user_notifications(title: &str, body: &str) -> Result<(), String> {
    let center = UNUserNotificationCenter::currentNotificationCenter();
    install_delegate(&center);

    match authorization_status(&center)? {
        UNAuthorizationStatus::Denied => {
            return Err(
                "系统通知权限已关闭，请在「系统设置 → 通知 → LiverGuard」中开启横幅通知"
                    .to_string(),
            );
        }
        UNAuthorizationStatus::NotDetermined => {
            if !request_authorization(&center)? {
                return Err(
                    "未授予系统通知权限，请在「系统设置 → 通知 → LiverGuard」中允许通知"
                        .to_string(),
                );
            }
        }
        _ => {}
    }

    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));

    let id = NSUUID::UUID().UUIDString();
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);

    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |err: *mut NSError| {
        let result = if err.is_null() {
            Ok(())
        } else {
            let msg = unsafe { (&*err).localizedDescription().to_string() };
            Err(msg)
        };
        let _ = tx.send(result);
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&block));
    rx.recv_timeout(DELIVER_TIMEOUT)
        .map_err(|_| "发送系统通知超时".to_string())?
}

fn send_via_osascript(title: &str, body: &str) -> Result<(), String> {
    let output = Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv) sound name \"default\"",
            "-e",
            "end run",
            "--",
            title,
            body,
        ])
        .output()
        .map_err(|e| format!("调用 osascript 发送系统通知失败：{e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("osascript 返回错误状态：{}", output.status)
        } else {
            format!("系统通知发送失败：{stderr}")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unbundled_test_binary_reports_no_app_bundle() {
        assert!(!has_app_bundle());
    }
}
