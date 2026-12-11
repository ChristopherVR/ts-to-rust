/// `performance.now()`, embedded in generated code that uses it (see
/// docs/language/host-apis.md).
///
/// Milliseconds since the program's first reading, from the monotonic clock, plus the virtual
/// time the event loop's timers have skipped (so a program that waits 100 ms on a timer sees
/// at least 100 ms pass, as it would in Node.js). Std only.
pub mod __tsr_host_time {
    #![allow(dead_code)]

    use ::std::sync::OnceLock;
    use ::std::time::Instant;

    static ORIGIN: OnceLock<Instant> = OnceLock::new();

    /// `performance.now()`.
    pub fn performance_now() -> f64 {
        let origin = *ORIGIN.get_or_init(Instant::now);
        origin.elapsed().as_secs_f64() * 1000.0 + super::__tsr_async::skipped_time()
    }
}
