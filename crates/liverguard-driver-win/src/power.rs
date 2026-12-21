//! Keep-awake execution state for long-running background script execution.
//!
//! `SetThreadExecutionState` is scoped to the calling thread, so `KeepAwakeGuard`
//! must be created and dropped on the same worker thread that runs the script.

use std::marker::PhantomData;

use windows::Win32::System::Power::{
    SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
};

/// RAII guard that prevents Windows idle system and display sleep on the current thread.
pub struct KeepAwakeGuard {
    // Not `Send`: `SetThreadExecutionState` clears only the calling thread's state on Drop.
    _not_send: PhantomData<*const ()>,
}

impl KeepAwakeGuard {
    pub fn new(_reason: &str) -> Self {
        unsafe {
            let _ =
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
        }
        Self {
            _not_send: PhantomData,
        }
    }
}

impl Drop for KeepAwakeGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}
