/// `AbortController` and `AbortSignal`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// A signal is a shared handle (an `AbortController` and its `signal` are one state). Aborting
/// stores the first reason, defaulting to a `DOMException` named `AbortError`; `AbortSignal.timeout`
/// aborts with a `TimeoutError` from a timer that, as in Node.js, does not keep the event loop
/// running. Event listeners are not provided to programs; host operations (`fetch`) watch a
/// signal with `on_abort`. Std only.
pub mod __tsr_host_abort {
    #![allow(dead_code)]

    use super::__tsr_error::{Error, Primitive};
    use ::std::sync::{Arc, Mutex, OnceLock, Weak};

    #[derive(Clone, Debug, Default)]
    pub struct AbortSignal(Arc<State>);

    #[derive(Debug, Default)]
    struct State {
        reason: OnceLock<Arc<Error>>,
        // Composite signals subscribe directly to their original sources so
        // dropping an intermediate signal cannot break a chain of any() calls.
        sources: Vec<AbortSignal>,
        dependents: Mutex<Vec<Weak<State>>>,
        /// Host operations to stop when the signal aborts (see `on_abort`).
        listeners: Listeners,
    }

    type Listener = Box<dyn FnOnce(Error) + Send>;

    #[derive(Default)]
    struct Listeners(Mutex<Vec<Listener>>);

    impl ::core::fmt::Debug for Listeners {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Listeners")
        }
    }

    /// Runs the listeners of a state that has just aborted.
    fn notify(state: &State, reason: &Arc<Error>) {
        let listeners = ::core::mem::take(
            &mut *state
                .listeners
                .0
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner),
        );
        for listener in listeners {
            listener(Error::clone(reason));
        }
    }

    /// Calls `listener` with the reason when `signal` aborts (at once if it has), for a host
    /// operation that stops then.
    pub fn on_abort(signal: &AbortSignal, listener: impl FnOnce(Error) + Send + 'static) {
        if let Some(reason) = signal.0.reason.get() {
            listener(Error::clone(reason));
            return;
        }
        signal
            .0
            .listeners
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
            .push(Box::new(listener));
    }

    impl PartialEq for AbortSignal {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for AbortSignal {}

    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct AbortController(AbortSignal);

    fn dependents(signal: &AbortSignal) -> ::std::sync::MutexGuard<'_, Vec<Weak<State>>> {
        signal
            .0
            .dependents
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn abort_with(signal: &AbortSignal, reason: Arc<Error>) {
        if signal.0.reason.set(reason.clone()).is_ok() {
            notify(&signal.0, &reason);
            let targets: Vec<Arc<State>> = dependents(signal)
                .drain(..)
                .filter_map(|weak| weak.upgrade())
                .collect();
            for target in targets {
                if target.reason.set(reason.clone()).is_ok() {
                    notify(&target, &reason);
                }
            }
        }
    }

    /// AbortSignal.any takes the first already aborted input in array order,
    /// otherwise the first future abort, independent of input order.
    pub fn any(signals: Vec<AbortSignal>) -> AbortSignal {
        let mut seen = ::std::collections::HashSet::new();
        let mut state = State::default();
        for signal in signals {
            if let Some(reason) = signal.0.reason.get() {
                let result = AbortSignal::default();
                abort_with(&result, reason.clone());
                return result;
            }
            let sources = if signal.0.sources.is_empty() {
                ::std::slice::from_ref(&signal)
            } else {
                &signal.0.sources
            };
            for source in sources {
                if seen.insert(Arc::as_ptr(&source.0)) {
                    state.sources.push(source.clone());
                }
            }
        }
        let result = AbortSignal(Arc::new(state));
        for source in &result.0.sources {
            let mut targets = dependents(source);
            if let Some(reason) = source.0.reason.get() {
                let _ = result.0.reason.set(reason.clone());
                break;
            }
            if targets.len() == targets.capacity() {
                targets.retain(|target| target.strong_count() != 0);
            }
            targets.push(Arc::downgrade(&result.0));
        }
        result
    }

    /// `new AbortController()`.
    pub fn controller() -> AbortController {
        AbortController::default()
    }

    /// `controller.signal`.
    pub fn signal(controller: AbortController) -> AbortSignal {
        controller.0
    }

    fn default_reason() -> Error {
        Error::dom_exception(
            "AbortError",
            "This operation was aborted".encode_utf16().collect(),
        )
    }

    pub fn abort(controller: AbortController) {
        abort_reason(controller, default_reason());
    }

    pub fn abort_reason(controller: AbortController, reason: Error) {
        let reason = match reason.reason() {
            Some(Primitive::Undefined) => default_reason(),
            _ => reason,
        };
        abort_with(&controller.0, Arc::new(reason));
    }

    /// `signal.aborted`.
    pub fn aborted(signal: AbortSignal) -> bool {
        signal.0.reason.get().is_some()
    }

    /// Read the stored thrown value. Cloning Error keeps its JavaScript identity.
    pub fn reason(signal: AbortSignal) -> Error {
        reason_optional(Some(signal))
    }

    pub fn reason_optional(signal: Option<AbortSignal>) -> Error {
        signal
            .as_ref()
            .and_then(|signal| signal.0.reason.get())
            .map_or_else(
                || Error::primitive(Primitive::Undefined, "undefined".encode_utf16().collect()),
                |reason| (**reason).clone(),
            )
    }

    /// `signal.throwIfAborted()`.
    pub fn throw_if_aborted(signal: AbortSignal) -> Result<(), Error> {
        signal.0.reason.get().map_or(Ok(()), |e| Err((**e).clone()))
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
        aborted_signal_reason(default_reason())
    }

    pub fn aborted_signal_reason(reason: Error) -> AbortSignal {
        let controller = controller();
        abort_reason(controller.clone(), reason);
        signal(controller)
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
            let reason = Error::dom_exception(
                "TimeoutError",
                "The operation was aborted due to timeout"
                    .encode_utf16()
                    .collect(),
            );
            abort_with(&target, Arc::new(reason));
            Ok(())
        });
        signal
    }
    // @end-helper
}
