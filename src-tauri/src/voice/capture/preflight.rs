//! COM enumeration cannot be cancelled. Keep at most one in flight, including
//! after the caller's deadline; do not detach another worker on each retry.
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) struct PreflightGate(AtomicBool);
pub(super) struct PreflightPermit(&'static AtomicBool);
impl PreflightGate {
    pub(super) const fn new() -> Self {
        Self(AtomicBool::new(false))
    }
    pub(super) fn enter(&'static self) -> Option<PreflightPermit> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| PreflightPermit(&self.0))
    }
}
impl Drop for PreflightPermit {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_deadlines_cannot_accumulate_workers() {
        static GATE: PreflightGate = PreflightGate::new();
        let worker = GATE.enter().unwrap();
        for _ in 0..1000 {
            assert!(GATE.enter().is_none());
        }
        drop(worker);
        assert!(GATE.enter().is_some());
    }
}
