/// `performance.now()`, embedded in generated code that uses it (see
/// docs/language/host-apis.md).
///
/// Milliseconds since the program's first reading, from the monotonic clock, plus the virtual
/// time the event loop's timers have skipped (so a program that waits 100 ms on a timer sees
/// at least 100 ms pass, as it would in Node.js). Std only.
pub mod __tsr_host_time {
    #![allow(dead_code)]

    use ::std::sync::OnceLock;
    #[cfg(not(target_arch = "wasm32"))]
    use ::std::time::Instant;

    #[cfg(not(target_arch = "wasm32"))]
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    static TIME_ORIGIN: OnceLock<f64> = OnceLock::new();
    #[cfg(target_arch = "wasm32")]
    static ORIGIN: OnceLock<f64> = OnceLock::new();

    /// `performance.now()`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn performance_now() -> f64 {
        let origin = *ORIGIN.get_or_init(Instant::now);
        origin.elapsed().as_secs_f64() * 1000.0 + super::__tsr_async::skipped_time()
    }

    /// `performance.timeOrigin`: milliseconds since the Unix epoch when the origin was set.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn performance_time_origin() -> f64 {
        *TIME_ORIGIN.get_or_init(|| {
            let _ = ORIGIN.get_or_init(Instant::now);
            ::std::time::SystemTime::now()
                .duration_since(::std::time::UNIX_EPOCH)
                .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
        })
    }

    /// `performance.now()` on `wasm32`, from the host's clock (the program's first reading is
    /// its origin, as on other targets).
    #[cfg(target_arch = "wasm32")]
    pub fn performance_now() -> f64 {
        let origin = *ORIGIN.get_or_init(super::__tsr_js::monotonic_ms);
        super::__tsr_js::monotonic_ms() - origin + super::__tsr_async::skipped_time()
    }

    #[cfg(target_arch = "wasm32")]
    pub fn performance_time_origin() -> f64 {
        *TIME_ORIGIN.get_or_init(|| {
            let _ = ORIGIN.get_or_init(super::__tsr_js::monotonic_ms);
            super::__tsr_js::epoch_ms()
        })
    }
}
