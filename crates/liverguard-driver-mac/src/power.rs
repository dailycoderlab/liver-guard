//! Keep-awake activity assertion for long-running background script execution.
//!
//! macOS may throttle background apps with App Nap or put the display/system to
//! sleep during idle loops (which pauses ScreenCaptureKit capture). Holding a
//! `KeepAwakeGuard` on the run scope disables both until dropped.

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_foundation::{NSActivityOptions, NSObjectProtocol, NSProcessInfo, NSString};

/// RAII guard that keeps the process out of App Nap and prevents idle display/system sleep.
pub struct KeepAwakeGuard {
    activity: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

// The opaque activity token is never mutated after creation and is only passed
// once to `NSProcessInfo.endActivity:` (which Apple documents as thread-safe) on Drop.
unsafe impl Send for KeepAwakeGuard {}

impl KeepAwakeGuard {
    /// Start an activity assertion with a human-readable reason visible in `pmset -g assertions`.
    pub fn new(reason: &str) -> Self {
        let info = NSProcessInfo::processInfo();
        let options =
            NSActivityOptions::UserInitiated | NSActivityOptions::IdleDisplaySleepDisabled;
        let reason = NSString::from_str(reason);
        let activity = info.beginActivityWithOptions_reason(options, &reason);
        Self { activity }
    }
}

impl Drop for KeepAwakeGuard {
    fn drop(&mut self) {
        let info = NSProcessInfo::processInfo();
        unsafe {
            info.endActivity(&self.activity);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_starts_and_releases_cleanly() {
        let guard = KeepAwakeGuard::new("LiverGuard unit test");
        drop(guard);
    }
}
