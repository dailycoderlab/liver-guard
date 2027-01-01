//! Accessibility element lookup.
//!
//! When the target is a native control this is strictly better than any image
//! detector: the system reports the exact element frame. Games draw their own UI
//! and have an empty accessibility tree, so this is an opportunistic first
//! candidate, never the only path. Every failure mode returns `None`.

use std::ffi::c_void;

use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation::base::{CFRelease, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::geometry::{CGPoint, CGSize};
use liverguard_ir::Rect;

type AXUIElementRef = *const c_void;
type AXError = i32;
type AXValueRef = *const c_void;

const AX_SUCCESS: AXError = 0;
const AX_VALUE_CGPOINT: i32 = 1;
const AX_VALUE_CGSIZE: i32 = 2;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyElementAtPosition(
        application: AXUIElementRef,
        x: f32,
        y: f32,
        element: *mut AXUIElementRef,
    ) -> AXError;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> AXError;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: CFStringRef) -> AXError;
    fn AXValueGetValue(value: AXValueRef, kind: i32, out: *mut c_void) -> bool;
    /// Stable macOS SPI mapping an AX window element to its `CGWindowID`.
    fn _AXUIElementGetWindow(element: AXUIElementRef, window_id: *mut u32) -> AXError;
}

/// Owns a retained CF object and releases it on drop.
struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn attribute(element: AXUIElementRef, name: &str) -> Option<Owned> {
    let key = CFString::new(name);
    let mut value: CFTypeRef = std::ptr::null();
    let status =
        unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    (status == AX_SUCCESS && !value.is_null()).then(|| Owned(value))
}

fn element_frame(element: AXUIElementRef) -> Option<Rect> {
    let position = attribute(element, "AXPosition")?;
    let size = attribute(element, "AXSize")?;
    let mut point = CGPoint::new(0.0, 0.0);
    let mut extent = CGSize::new(0.0, 0.0);
    unsafe {
        if !AXValueGetValue(
            position.0,
            AX_VALUE_CGPOINT,
            &mut point as *mut _ as *mut c_void,
        ) || !AXValueGetValue(
            size.0,
            AX_VALUE_CGSIZE,
            &mut extent as *mut _ as *mut c_void,
        ) {
            return None;
        }
    }
    Some(Rect::new(point.x, point.y, extent.width, extent.height))
}

fn window_matches(element: AXUIElementRef, window_number: u32, expected_bounds: Rect) -> bool {
    let mut wid: u32 = 0;
    if unsafe { _AXUIElementGetWindow(element, &mut wid) } == AX_SUCCESS && wid != 0 {
        return wid == window_number;
    }
    if let Some(frame) = element_frame(element) {
        let close = |a: f64, b: f64| (a - b).abs() <= 2.0;
        return close(frame.x, expected_bounds.x)
            && close(frame.y, expected_bounds.y)
            && close(frame.w, expected_bounds.w)
            && close(frame.h, expected_bounds.h);
    }
    false
}

/// True when the app's currently focused AX window is `window_number`.
/// Returns `None` if the app exposes no Accessibility window tree (e.g. fullscreen games).
pub fn is_window_focused(pid: i32, window_number: u32, expected_bounds: Rect) -> Option<bool> {
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    if app.0.is_null() {
        return None;
    }
    let focused = attribute(app.0, "AXFocusedWindow")?;
    Some(window_matches(focused.0, window_number, expected_bounds))
}

/// Raise and make a specific window the key/main window of its owning app.
/// Needed on macOS because `NSRunningApplication::activateWithOptions` only
/// activates the process, leaving another window of the same app as key window.
pub fn focus_window(pid: i32, window_number: u32, expected_bounds: Rect) -> bool {
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    if app.0.is_null() {
        return false;
    }
    let Some(windows_ref) = attribute(app.0, "AXWindows") else {
        return false;
    };
    let array = windows_ref.0 as CFArrayRef;
    let count = unsafe { CFArrayGetCount(array) };
    for index in 0..count {
        let win = unsafe { CFArrayGetValueAtIndex(array, index) } as AXUIElementRef;
        if win.is_null() || !window_matches(win, window_number, expected_bounds) {
            continue;
        }
        let main_key = CFString::new("AXMain");
        let focused_key = CFString::new("AXFocusedWindow");
        let raise_action = CFString::new("AXRaise");
        let cf_true = CFBoolean::true_value();
        unsafe {
            AXUIElementSetAttributeValue(
                win,
                main_key.as_concrete_TypeRef(),
                cf_true.as_CFTypeRef(),
            );
            AXUIElementSetAttributeValue(app.0, focused_key.as_concrete_TypeRef(), win);
            AXUIElementPerformAction(win, raise_action.as_concrete_TypeRef());
        }
        return true;
    }
    false
}

/// Frame of the UI element under a global point, if the system exposes one.
pub fn element_at(x: f64, y: f64) -> Option<Rect> {
    unsafe {
        let system = Owned(AXUIElementCreateSystemWide());
        if system.0.is_null() {
            return None;
        }
        let mut element: AXUIElementRef = std::ptr::null();
        if AXUIElementCopyElementAtPosition(system.0, x as f32, y as f32, &mut element)
            != AX_SUCCESS
            || element.is_null()
        {
            return None;
        }
        let element = Owned(element);

        let position = attribute(element.0, "AXPosition")?;
        let size = attribute(element.0, "AXSize")?;
        let mut point = CGPoint::new(0.0, 0.0);
        let mut extent = CGSize::new(0.0, 0.0);
        if !AXValueGetValue(
            position.0,
            AX_VALUE_CGPOINT,
            &mut point as *mut _ as *mut c_void,
        ) || !AXValueGetValue(
            size.0,
            AX_VALUE_CGSIZE,
            &mut extent as *mut _ as *mut c_void,
        ) {
            return None;
        }
        // Zero-sized elements (containers, separators) are not clickable targets.
        (extent.width >= 2.0 && extent.height >= 2.0)
            .then(|| Rect::new(point.x, point.y, extent.width, extent.height))
    }
}
