//! Global input arbitration for concurrent multi-window automation.
//!
//! Screen capture (`bounds`, `capture`) stays completely lock-free so every
//! window can run OpenCV matching in parallel. Only physical pointer/keyboard
//! injection acquires the fair FIFO [`InputArbitrator`].

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use liverguard_ir::{Bounds, Rect};
use liverguard_vision::Frame;
use serde::Serialize;

use crate::driver::{Driver, DriverError, DriverResult, PointerAction};

/// Current input arbitration state of a single window runner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InputState {
    /// Capturing, matching, or sleeping (does not hold or wait for input lock).
    Idle,
    /// Ready to inject input, waiting in the FIFO queue for another window to finish.
    WaitingLock,
    /// Currently holding the global input lock and injecting pointer/keyboard events.
    Injecting,
}

pub type InputStateSink = Arc<dyn Fn(InputState) + Send + Sync>;

struct ArbitratorInner {
    next_ticket: u64,
    holder: Option<u64>,
    queue: VecDeque<u64>,
}

/// Fair FIFO mutex for desktop pointer & keyboard injection that honours stop flags.
#[derive(Clone)]
pub struct InputArbitrator {
    inner: Arc<(Mutex<ArbitratorInner>, Condvar)>,
}

impl Default for InputArbitrator {
    fn default() -> Self {
        Self::new()
    }
}

impl InputArbitrator {
    pub fn new() -> Self {
        Self {
            inner: Arc::new((
                Mutex::new(ArbitratorInner {
                    next_ticket: 1,
                    holder: None,
                    queue: VecDeque::new(),
                }),
                Condvar::new(),
            )),
        }
    }

    /// Acquire exclusive input access in FIFO order, waking up promptly if `stop` is set.
    pub fn acquire(&self, stop: &AtomicBool) -> DriverResult<InputLease> {
        let (lock, cvar) = &*self.inner;
        let mut state = lock.lock().unwrap();
        if stop.load(Ordering::Relaxed) {
            return Err(DriverError::Stopped);
        }
        let ticket = state.next_ticket;
        state.next_ticket = state.next_ticket.wrapping_add(1).max(1);
        state.queue.push_back(ticket);

        loop {
            if stop.load(Ordering::Relaxed) {
                if let Some(pos) = state.queue.iter().position(|&t| t == ticket) {
                    state.queue.remove(pos);
                }
                cvar.notify_all();
                return Err(DriverError::Stopped);
            }
            if state.holder.is_none() && state.queue.front() == Some(&ticket) {
                state.queue.pop_front();
                state.holder = Some(ticket);
                return Ok(InputLease {
                    inner: self.inner.clone(),
                    ticket,
                });
            }
            let (guard, _) = cvar.wait_timeout(state, Duration::from_millis(20)).unwrap();
            state = guard;
        }
    }
}

/// RAII guard representing exclusive ownership of the global input lock.
pub struct InputLease {
    inner: Arc<(Mutex<ArbitratorInner>, Condvar)>,
    ticket: u64,
}

impl Drop for InputLease {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.inner;
        if let Ok(mut state) = lock.lock() {
            if state.holder == Some(self.ticket) {
                state.holder = None;
                cvar.notify_all();
            }
        }
    }
}

/// A `Driver` wrapper that serialises physical input through a shared [`InputArbitrator`]
/// while keeping `bounds`, `capture`, and `ax_at` lock-free.
pub struct ArbitratedDriver<D: Driver> {
    inner: D,
    arbitrator: InputArbitrator,
    stop: Arc<AtomicBool>,
    tx_lease: Option<InputLease>,
    on_state: Option<InputStateSink>,
}

impl<D: Driver> ArbitratedDriver<D> {
    pub fn new(
        inner: D,
        arbitrator: InputArbitrator,
        stop: Arc<AtomicBool>,
        on_state: Option<InputStateSink>,
    ) -> Self {
        Self {
            inner,
            arbitrator,
            stop,
            tx_lease: None,
            on_state,
        }
    }

    fn emit(&self, state: InputState) {
        if let Some(sink) = &self.on_state {
            sink(state);
        }
    }

    fn with_input_lock<T>(&mut self, f: impl FnOnce(&mut D) -> DriverResult<T>) -> DriverResult<T> {
        if self.tx_lease.is_some() {
            return f(&mut self.inner);
        }
        self.begin_input_transaction()?;
        let result = f(&mut self.inner);
        self.end_input_transaction();
        result
    }
}

impl<D: Driver> Drop for ArbitratedDriver<D> {
    fn drop(&mut self) {
        if self.tx_lease.take().is_some() {
            self.emit(InputState::Idle);
        }
    }
}

impl<D: Driver> Driver for ArbitratedDriver<D> {
    fn bounds(&mut self) -> DriverResult<Bounds> {
        self.inner.bounds()
    }

    fn capture(&mut self) -> DriverResult<Frame> {
        self.inner.capture()
    }

    fn tap(&mut self, x: f64, y: f64, duration_ms: u32) -> DriverResult<()> {
        self.with_input_lock(|d| d.tap(x, y, duration_ms))
    }

    fn swipe(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, duration_ms: u32) -> DriverResult<()> {
        self.with_input_lock(|d| d.swipe(x1, y1, x2, y2, duration_ms))
    }

    fn pointer(&mut self, action: PointerAction, x: f64, y: f64) -> DriverResult<()> {
        self.inner.pointer(action, x, y)
    }

    fn pointer_position(&mut self) -> DriverResult<Option<(f64, f64)>> {
        self.inner.pointer_position()
    }

    fn check_input(&mut self, points: &[(f64, f64)]) -> DriverResult<()> {
        self.inner.check_input(points)
    }

    fn begin_input_transaction(&mut self) -> DriverResult<()> {
        if self.tx_lease.is_some() {
            return Ok(());
        }
        self.emit(InputState::WaitingLock);
        match self.arbitrator.acquire(&self.stop) {
            Ok(lease) => {
                self.tx_lease = Some(lease);
                self.emit(InputState::Injecting);
                Ok(())
            }
            Err(err) => {
                self.emit(InputState::Idle);
                Err(err)
            }
        }
    }

    fn end_input_transaction(&mut self) {
        if self.tx_lease.take().is_some() {
            self.emit(InputState::Idle);
        }
    }

    fn key(&mut self, name: &str) -> DriverResult<()> {
        self.with_input_lock(|d| d.key(name))
    }

    fn text(&mut self, value: &str) -> DriverResult<()> {
        self.with_input_lock(|d| d.text(value))
    }

    fn ax_at(&mut self, x: f64, y: f64) -> DriverResult<Option<Rect>> {
        self.inner.ax_at(x, y)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::thread;
    use std::time::Instant;

    #[test]
    fn arbitrator_enforces_mutual_exclusion() {
        let arb = InputArbitrator::new();
        let stop = Arc::new(AtomicBool::new(false));
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for _ in 0..4 {
            let arb = arb.clone();
            let stop = stop.clone();
            let active = active.clone();
            let max_active = max_active.clone();
            handles.push(thread::spawn(move || {
                for _ in 0..5 {
                    let _lease = arb.acquire(&stop).unwrap();
                    let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                    max_active.fetch_max(now, Ordering::SeqCst);
                    thread::sleep(Duration::from_millis(5));
                    active.fetch_sub(1, Ordering::SeqCst);
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(max_active.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn arbitrator_aborts_wait_when_stopped() {
        let arb = InputArbitrator::new();
        let stop_holder = Arc::new(AtomicBool::new(false));
        let _lease = arb.acquire(&stop_holder).unwrap();

        let stop_waiter = Arc::new(AtomicBool::new(false));
        let stop_trigger = stop_waiter.clone();
        let arb_waiter = arb.clone();
        let started = Instant::now();
        let waiter = thread::spawn(move || arb_waiter.acquire(&stop_waiter));

        thread::sleep(Duration::from_millis(30));
        stop_trigger.store(true, Ordering::Relaxed);
        let res = waiter.join().unwrap();
        assert!(matches!(res, Err(DriverError::Stopped)));
        assert!(started.elapsed() < Duration::from_millis(300));
    }

    #[test]
    fn arbitrator_is_fifo() {
        let arb = InputArbitrator::new();
        let stop = Arc::new(AtomicBool::new(false));
        let order = Arc::new(Mutex::new(Vec::new()));

        let lease0 = arb.acquire(&stop).unwrap();
        let mut handles = Vec::new();
        for id in 1..=3 {
            let arb = arb.clone();
            let stop = stop.clone();
            let order = order.clone();
            handles.push(thread::spawn(move || {
                let _lease = arb.acquire(&stop).unwrap();
                order.lock().unwrap().push(id);
            }));
            // Give each thread a moment to enqueue its ticket in order.
            thread::sleep(Duration::from_millis(15));
        }
        drop(lease0);
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(*order.lock().unwrap(), vec![1, 2, 3]);
    }
}
