/// `AbortController` and `AbortSignal`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// A signal is a shared handle (an `AbortController` and its `signal` are one state). Aborting
/// stores Node.js's default reason, a `DOMException` named `AbortError`; `AbortSignal.timeout`
/// aborts with a `TimeoutError` from a timer that, as in Node.js, does not keep the event loop
/// running. Event listeners are not provided. Std only.
pub mod __tsr_host_abort {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::sync::{Arc, Mutex};

    #[derive(Clone, Debug, Default)]
    pub struct AbortSignal(Arc<Mutex<Option<Reason>>>);

    /// Why a signal aborted: the `DOMException` `throwIfAborted` throws.
    #[derive(Clone, Copy, Debug)]
    enum Reason {
        Abort,
        Timeout,
    }

    impl PartialEq for AbortSignal {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for AbortSignal {}

    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct AbortController(AbortSignal);

    fn state(signal: &AbortSignal) -> ::std::sync::MutexGuard<'_, Option<Reason>> {
        signal
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn abort_with(signal: &AbortSignal, reason: Reason) {
        let mut state = state(signal);
        if state.is_none() {
            *state = Some(reason);
        }
    }

    /// `new AbortController()`.
    pub fn controller() -> AbortController {
        AbortController::default()
    }

    /// `controller.signal`.
    pub fn signal(controller: AbortController) -> AbortSignal {
        controller.0
    }

    /// `controller.abort()`: aborts the signal (once) with an `AbortError`.
    pub fn abort(controller: AbortController) {
        abort_with(&controller.0, Reason::Abort);
    }

    /// `signal.aborted`.
    pub fn aborted(signal: AbortSignal) -> bool {
        state(&signal).is_some()
    }

    /// `signal.throwIfAborted()`.
    pub fn throw_if_aborted(signal: AbortSignal) -> Result<(), Error> {
        match *state(&signal) {
            None => Ok(()),
            Some(Reason::Abort) => Err(Error::new(
                "AbortError",
                "This operation was aborted".encode_utf16().collect(),
            )),
            Some(Reason::Timeout) => Err(Error::new(
                "TimeoutError",
                "The operation was aborted due to timeout"
                    .encode_utf16()
                    .collect(),
            )),
        }
    }

    /// `signal?.aborted` of a signal that may be `undefined`.
    pub fn aborted_optional(signal: Option<AbortSignal>) -> Option<bool> {
        signal.map(aborted)
    }

    /// `signal?.throwIfAborted()` of a signal that may be `undefined`.
    pub fn throw_if_aborted_optional(signal: Option<AbortSignal>) -> Result<(), Error> {
        signal.map_or(Ok(()), throw_if_aborted)
    }

    /// `AbortSignal.abort()`: a signal already aborted.
    pub fn aborted_signal() -> AbortSignal {
        let signal = AbortSignal::default();
        abort_with(&signal, Reason::Abort);
        signal
    }

    // @helper host_abort_timeout
    /// `AbortSignal.timeout(delay)`: a signal that aborts after `delay` milliseconds (an
    /// integer from 0 to 2^32 - 1; the front end checks a literal, other values panic).
    pub fn timeout(delay: f64) -> AbortSignal {
        if !(0.0..=4_294_967_295.0).contains(&delay) || delay.fract() != 0.0 {
            ::std::panic!(
                "RangeError: AbortSignal.timeout of {delay} is not supported by compiled code"
            );
        }
        let signal = AbortSignal::default();
        let target = signal.clone();
        super::__tsr_async::set_background_timeout(delay, move || {
            abort_with(&target, Reason::Timeout);
            Ok(())
        });
        signal
    }
    // @end-helper
}
