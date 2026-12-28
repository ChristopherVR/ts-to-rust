/// `AbortController` and `AbortSignal`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// A signal is a shared handle (an `AbortController` and its `signal` are one state). Aborting
/// stores the first reason, defaulting to a `DOMException` named `AbortError`; `AbortSignal.timeout`
/// aborts with a `TimeoutError` from a timer that, as in Node.js, does not keep the event loop
/// running. Host operations (`fetch`) watch a signal with `on_abort`; a program's `abort` event
/// listeners (`addEventListener('abort', ...)`) run after them, in the order they were added.
/// Std only.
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
        /// The program's `abort` event listeners, by function identity.
        events: Events,
    }

    /// An `abort` event listener: its function's identity, whether it is removed when it runs
    /// (`once`), and the call.
    type EventListener = (usize, bool, Arc<dyn Fn() + Send + Sync>);

    #[derive(Default)]
    struct Events(Mutex<Vec<EventListener>>);

    impl ::core::fmt::Debug for Events {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Events")
        }
    }

    fn events(state: &State) -> ::std::sync::MutexGuard<'_, Vec<EventListener>> {
        state
            .events
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// Fires the `abort` event: each listener registered when it fires, unless an earlier one
    /// removed it.
    fn fire(state: &State) {
        let registered: Vec<usize> = events(state).iter().map(|listener| listener.0).collect();
        for identity in registered {
            let call = {
                let mut listeners = events(state);
                let Some(at) = listeners.iter().position(|listener| listener.0 == identity) else {
                    continue;
                };
                let call = listeners[at].2.clone();
                if listeners[at].1 {
                    listeners.remove(at);
                }
                call
            };
            call();
        }
    }

    /// Adds an `abort` listener (a function already added is not added again).
    pub fn listen(signal: &AbortSignal, identity: usize, once: bool, call: Arc<dyn Fn() + Send + Sync>) {
        let mut listeners = events(&signal.0);
        if !listeners.iter().any(|listener| listener.0 == identity) {
            listeners.push((identity, once, call));
        }
    }

    /// Removes an `abort` listener by its function's identity.
    pub fn unlisten(signal: &AbortSignal, identity: usize) {
        events(&signal.0).retain(|listener| listener.0 != identity);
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
            // As the DOM's signal abort: the dependent signals take the reason first, then the
            // events fire, the source's before its dependents'.
            let aborted: Vec<Arc<State>> = targets
                .into_iter()
                .filter(|target| target.reason.set(reason.clone()).is_ok())
                .collect();
            fire(&signal.0);
            for target in aborted {
                notify(&target, &reason);
                fire(&target);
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

    /// Node.js's `AbortError` (`code: 'ABORT_ERR'`, `cause: signal.reason`) for aborted timers.
    pub fn abort_error(signal: AbortSignal) -> Error {
        Error::coded_plain(
            "AbortError",
            "ABORT_ERR",
            "The operation was aborted".encode_utf16().collect(),
        )
        .with_cause(reason(signal))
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

    // @helper host_abort_events
    /// `signal.addEventListener('abort', listener, { once })` (also of a signal that may be
    /// `undefined`, with `?.`). An error the listener throws is reported as uncaught, as
    /// Node.js reports an error thrown by an event listener.
    pub fn add_listener(
        signal: Option<AbortSignal>,
        listener: super::__tsr_func::Func<dyn Fn() -> Result<(), Error> + Send + Sync>,
        once: bool,
    ) {
        let Some(signal) = signal else {
            return;
        };
        let identity = listener.identity();
        let call = move || {
            // The whole listener, not only its function: its environment must stay alive.
            let listener = &listener;
            if let Err(error) = (listener.0)() {
                super::__tsr_async::queue_microtask(move || Err(error));
            }
        };
        listen(&signal, identity, once, Arc::new(call));
    }

    /// `signal.onabort = listener` (or `null`). As in Node.js, the handler becomes a listener
    /// when it is first set, and keeps that place when it is replaced or cleared.
    pub fn set_handler(
        signal: AbortSignal,
        listener: Option<super::__tsr_func::Func<dyn Fn() -> Result<(), Error> + Send + Sync>>,
    ) {
        let call: Arc<dyn Fn() + Send + Sync> = match listener {
            Some(listener) => Arc::new(move || {
                let listener = &listener;
                if let Err(error) = (listener.0)() {
                    super::__tsr_async::queue_microtask(move || Err(error));
                }
            }),
            None => Arc::new(|| {}),
        };
        let mut listeners = events(&signal.0);
        match listeners.iter_mut().find(|listener| listener.0 == HANDLER) {
            Some(handler) => handler.2 = call,
            None => listeners.push((HANDLER, false, call)),
        }
    }

    /// The identity of the `onabort` handler's place among the listeners.
    const HANDLER: usize = usize::MAX;

    /// `signal.removeEventListener('abort', listener)`.
    pub fn remove_listener(
        signal: Option<AbortSignal>,
        listener: super::__tsr_func::Func<dyn Fn() -> Result<(), Error> + Send + Sync>,
    ) {
        if let Some(signal) = signal {
            unlisten(&signal, listener.identity());
        }
    }
    // @end-helper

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
