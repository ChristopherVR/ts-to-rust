/// JavaScript promises, async functions and the event loop, embedded in generated code that
/// uses them (see the README, "Async functions and promises").
///
/// One event loop per thread, driven by `run`: a microtask queue (promise reaction jobs and
/// `queueMicrotask`), timers (`setTimeout`) on a virtual clock and host tasks (the completions of
/// host operations such as `crypto.subtle.digest`, possibly from other threads). Promise jobs are queued and
/// run exactly as ECMAScript specifies them, so the order of `await`, `.then` callbacks,
/// `queueMicrotask` and timers is the one Node.js produces. Promises are `Send + Sync` handles
/// (`Arc<Mutex<..>>`), like class instances.
pub mod __tsr_async {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::core::future::Future;
    use ::core::pin::Pin;
    use ::core::task::{Context, Poll, Waker};
    use ::std::boxed::Box;
    use ::std::cell::RefCell;
    use ::std::collections::VecDeque;
    use ::std::sync::{Arc, Condvar, Mutex, MutexGuard};
    use ::std::task::Wake;
    use ::std::vec::Vec;

    /// A queued job: a promise reaction, a microtask or a timer callback.
    type Job = Box<dyn FnOnce() + Send>;
    /// What runs when a promise settles (inside a reaction job).
    type Reaction<T> = Box<dyn FnOnce(Result<T, Error>) + Send>;

    /// A rejected promise, checked for a handler once the microtask queue is empty.
    trait Tracked: Send + Sync {
        fn unhandled(&self) -> Option<Error>;
    }

    struct Timer {
        due: f64,
        order: u64,
        /// The id `setTimeout` returned (`clearTimeout` removes the timer).
        id: u64,
        /// The timer does not keep the loop running (an unref'd timer in Node.js).
        background: bool,
        job: Job,
    }

    #[derive(Default)]
    struct EventLoop {
        running: bool,
        microtasks: VecDeque<Job>,
        timers: Vec<Timer>,
        /// The virtual clock, in milliseconds.
        now: f64,
        order: u64,
        /// The last timer id handed out.
        last_id: u64,
        /// The intervals not cleared yet (one may be running).
        intervals: Vec<u64>,
        rejected: Vec<Arc<dyn Tracked>>,
        /// Host operations in the order they started, each completed by a job that settles its
        /// promise (see `host_ready` and `host_thread`).
        host: VecDeque<Arc<HostSlot>>,
        /// `setImmediate` callbacks (Node.js's check phase), with their ids.
        immediates: VecDeque<(u64, Job)>,
        /// A job queue this loop shares with another engine (see `attach`), and the jobs it
        /// holds for this loop by id.
        external: Option<Arc<dyn External>>,
        parked: ::std::collections::HashMap<u64, Job>,
        last_parked: u64,
    }

    /// A job queue shared with another engine (an embedded JavaScript engine in interop mode):
    /// once attached, every job of this loop is queued there, so the jobs of both run in one
    /// order. `enqueue` queues the parked job `id` (the engine runs it with `run_parked`);
    /// `drain` runs that queue until it is empty (a microtask checkpoint).
    /// `before_exit` and `exit` are Node.js's `process` events of a program's end: the loop
    /// calls `before_exit` (then runs a microtask checkpoint) whenever it runs out of work,
    /// and goes on if that queued more; else it calls `exit` and ends.
    pub trait External: Send + Sync {
        fn enqueue(&self, id: u64);
        fn drain(&self) -> Result<(), Error>;
        fn before_exit(&self) -> Result<(), Error> {
            Ok(())
        }
        fn exit(&self) -> Result<(), Error> {
            Ok(())
        }
    }

    /// Where a host operation leaves the job that completes it.
    #[derive(Default)]
    struct HostSlot {
        job: Mutex<Option<Job>>,
        done: Condvar,
    }

    impl HostSlot {
        fn fill(&self, job: Job) {
            *lock(&self.job) = Some(job);
            self.done.notify_all();
        }

        /// Waits until the operation has finished, and takes its job.
        fn take(&self) -> Job {
            let mut job = lock(&self.job);
            loop {
                if let Some(job) = job.take() {
                    return job;
                }
                job = self
                    .done
                    .wait(job)
                    .unwrap_or_else(::std::sync::PoisonError::into_inner);
            }
        }
    }

    fn host_slot() -> Arc<HostSlot> {
        let slot = Arc::new(HostSlot::default());
        with_loop(|state| {
            assert!(
                state.running,
                "a host operation started outside __tsr_async::run"
            );
            state.host.push_back(Arc::clone(&slot));
        });
        slot
    }

    /// A host operation that has already finished (its work ran synchronously): the promise
    /// settles in a host task, as one completed by Node.js's thread pool does.
    pub fn host_ready<T: Clone + Send + 'static>(outcome: Result<T, Error>) -> Promise<T> {
        let promise = Promise::pending();
        let target = promise.clone();
        host_slot().fill(Box::new(move || target.complete(outcome)));
        promise
    }

    /// A host operation whose work runs on a thread of its own (file and network I/O): the
    /// promise settles in a host task once it finishes. A panic in the work resumes on the
    /// event loop's thread.
    pub fn host_thread<T: Clone + Send + 'static>(
        work: impl FnOnce() -> Result<T, Error> + Send + 'static,
    ) -> Promise<T> {
        let promise = Promise::pending();
        let target = promise.clone();
        let slot = host_slot();
        ::std::thread::spawn(move || {
            let outcome = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(work));
            slot.fill(Box::new(move || match outcome {
                Ok(outcome) => target.complete(outcome),
                Err(panic) => ::std::panic::resume_unwind(panic),
            }));
        });
        promise
    }

    ::std::thread_local! {
        static LOOP: RefCell<EventLoop> = RefCell::new(EventLoop::default());
    }

    fn with_loop<R>(f: impl FnOnce(&mut EventLoop) -> R) -> R {
        LOOP.with(|cell| f(&mut cell.borrow_mut()))
    }

    /// Queues a job on the microtask queue (HostEnqueuePromiseJob).
    fn enqueue(job: Job) {
        let external = with_loop(|state| {
            assert!(
                state.running,
                "a promise job was queued outside __tsr_async::run"
            );
            match &state.external {
                Some(external) => {
                    state.last_parked += 1;
                    state.parked.insert(state.last_parked, job);
                    Some((Arc::clone(external), state.last_parked))
                }
                None => {
                    state.microtasks.push_back(job);
                    None
                }
            }
        });
        if let Some((external, id)) = external {
            external.enqueue(id);
        }
    }

    /// Whether an event loop runs on this thread.
    pub fn running() -> bool {
        with_loop(|state| state.running)
    }

    /// Whether this thread's loop shares its job queue already.
    pub fn attached() -> bool {
        with_loop(|state| state.external.is_some())
    }

    /// Shares this thread's job queue with another engine for the rest of the run: the jobs
    /// queued so far move there first, in order.
    pub fn attach(external: Arc<dyn External>) {
        let moved: Vec<Job> = with_loop(|state| {
            assert!(state.running, "a job queue was attached outside __tsr_async::run");
            state.external = Some(Arc::clone(&external));
            state.microtasks.drain(..).collect()
        });
        for job in moved {
            enqueue(job);
        }
    }

    /// Runs the parked job `id` (the shared queue reached it).
    ///
    /// # Panics
    ///
    /// When this thread's loop holds no such job (it belongs to another thread's loop).
    pub fn run_parked(id: u64) {
        let job = with_loop(|state| state.parked.remove(&id))
            .expect("a shared promise job runs on the thread that queued it");
        job();
    }

    /// `setImmediate(callback)`: runs in the loop's check phase, after timers and host tasks
    /// that are due and before the clock moves. Returns its id.
    pub fn set_immediate(job: Box<dyn FnOnce() + Send>) -> u64 {
        let id = next_id();
        with_loop(|state| {
            assert!(state.running, "an immediate was set outside __tsr_async::run");
            state.immediates.push_back((id, job));
        });
        id
    }

    /// `clearImmediate(id)`.
    pub fn clear_immediate(id: u64) {
        with_loop(|state| state.immediates.retain(|(other, _)| *other != id));
    }

    /// `setImmediate(callback)` in compiled code: its id. An error the callback throws is
    /// uncaught, as in a timer.
    pub fn set_immediate_callback(
        callback: impl FnOnce() -> Result<(), Error> + Send + 'static,
    ) -> f64 {
        set_immediate(Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        })) as f64
    }

    /// `clearImmediate(handle)` in compiled code, of a handle that may be `undefined`; an id of
    /// no pending immediate (or of a timer) does nothing.
    pub fn clear_optional_immediate(id: Option<f64>) {
        if let Some(id) = id {
            with_loop(|state| state.immediates.retain(|(other, _)| *other as f64 != id));
        }
    }

    /// A timer for another engine's callback: `job` runs after `delay` (already coerced as
    /// Node.js does) virtual milliseconds; a `background` timer does not keep the loop
    /// running. Returns its id (`clear_timer` removes it).
    pub fn set_host_timer(delay: f64, background: bool, job: Box<dyn FnOnce() + Send>) -> u64 {
        let id = next_id();
        arm_timer(id, coerce_delay(delay), background, job);
        id
    }

    /// Makes a pending timer keep the loop running or not (`timeout.ref()`, `unref()`).
    pub fn set_timer_background(id: u64, background: bool) {
        with_loop(|state| {
            for timer in &mut state.timers {
                if timer.id == id {
                    timer.background = background;
                }
            }
        });
    }

    /// An uncaught exception from a microtask or timer callback ends the program, as in Node.js.
    fn uncaught(error: &Error) -> ! {
        ::std::panic!("Uncaught {error}")
    }

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    enum State<T> {
        Pending(Vec<Reaction<T>>),
        Fulfilled(T),
        Rejected(Error),
    }

    struct Inner<T> {
        state: State<T>,
        /// A handler was added (HostPromiseRejectionTracker's "handle").
        handled: bool,
        /// The promise's resolving functions were used ([[AlreadyResolved]]).
        resolved: bool,
        /// A value an async function or callback returned, wrapped only to share one result
        /// type with returned promises: resolving with it fulfills at once.
        direct: bool,
        /// Called at once when the promise settles (see `Promise::observe`).
        observers: Vec<Reaction<T>>,
    }

    /// A JavaScript promise: pending, fulfilled or rejected, with its reactions.
    pub struct Promise<T>(Arc<Mutex<Inner<T>>>);

    impl<T> Clone for Promise<T> {
        fn clone(&self) -> Self {
            Self(Arc::clone(&self.0))
        }
    }

    impl<T> PartialEq for Promise<T> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<T> ::core::fmt::Debug for Promise<T> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Promise")
        }
    }

    impl<T: Clone + Send + 'static> Tracked for Mutex<Inner<T>> {
        fn unhandled(&self) -> Option<Error> {
            let inner = lock(self);
            match &inner.state {
                State::Rejected(error) if !inner.handled => Some(error.clone()),
                _ => None,
            }
        }
    }

    impl<T: Clone + Send + 'static> Promise<T> {
        fn with_state(state: State<T>, resolved: bool, direct: bool) -> Self {
            Self(Arc::new(Mutex::new(Inner {
                state,
                handled: false,
                resolved,
                direct,
                observers: Vec::new(),
            })))
        }

        /// A pending promise, settled by `resolve_value`, `resolve_promise` or `reject` (the
        /// async generator runtime's requests).
        pub fn pending() -> Self {
            Self::with_state(State::Pending(Vec::new()), false, false)
        }

        /// `Promise.resolve(value)` of a value that is not a promise.
        pub fn resolved(value: T) -> Self {
            Self::with_state(State::Fulfilled(value), true, false)
        }

        /// A value returned where a promise may also be returned (see `Inner::direct`).
        pub fn direct(value: T) -> Self {
            Self::with_state(State::Fulfilled(value), true, true)
        }

        /// `Promise.reject(error)`.
        pub fn rejected(error: Error) -> Self {
            let promise = Self::pending();
            promise.reject(error);
            promise
        }

        /// `Promise.resolve(promise)`: the promise itself.
        pub fn adopt(promise: Self) -> Self {
            promise
        }

        /// `new Promise(executor)`: the promise and its resolving functions.
        pub fn with_resolvers() -> (Self, Resolver<T>) {
            let promise = Self::pending();
            let resolver = Resolver(promise.clone());
            (promise, resolver)
        }

        /// Settles a pending promise and queues its reactions (FulfillPromise, RejectPromise).
        fn settle(&self, outcome: Result<T, Error>) {
            let (reactions, observers) = self.transition(&outcome);
            for reaction in reactions {
                let outcome = outcome.clone();
                enqueue(Box::new(move || reaction(outcome)));
            }
            for observer in observers {
                observer(outcome.clone());
            }
        }

        /// Settles a pending promise from inside the job that settled the promise it stands
        /// for (a promise of another engine): its reactions run at once, in order, as the jobs
        /// that promise's settling queued would have.
        fn settle_inline(&self, outcome: Result<T, Error>) {
            if !self.first_resolution() {
                return;
            }
            let (reactions, observers) = self.transition(&outcome);
            for observer in observers {
                observer(outcome.clone());
            }
            for reaction in reactions {
                reaction(outcome.clone());
            }
        }

        /// Calls `observer` with the outcome as soon as the promise settles (at once when it
        /// has), not in a job: another engine's promise that stands for this one settles at the
        /// same moment. The promise counts as handled.
        pub fn observe(&self, observer: impl FnOnce(Result<T, Error>) + Send + 'static) {
            let ready = {
                let mut inner = lock(&self.0);
                inner.handled = true;
                match &inner.state {
                    State::Pending(_) => {
                        inner.observers.push(Box::new(observer));
                        return;
                    }
                    State::Fulfilled(value) => Ok(value.clone()),
                    State::Rejected(error) => Err(error.clone()),
                }
            };
            observer(ready);
        }

        fn transition(&self, outcome: &Result<T, Error>) -> (Vec<Reaction<T>>, Vec<Reaction<T>>) {
            let (reactions, observers, track) = {
                let mut inner = lock(&self.0);
                let state = match &outcome {
                    Ok(value) => State::Fulfilled(value.clone()),
                    Err(error) => State::Rejected(error.clone()),
                };
                let State::Pending(reactions) = ::core::mem::replace(&mut inner.state, state) else {
                    ::core::unreachable!("a promise settles once");
                };
                let observers = ::core::mem::take(&mut inner.observers);
                (reactions, observers, outcome.is_err() && !inner.handled)
            };
            if track {
                let tracked: Arc<dyn Tracked> = self.0.clone();
                with_loop(|state| state.rejected.push(tracked));
            }
            (reactions, observers)
        }

        /// Uses the resolving functions once: later calls do nothing.
        fn first_resolution(&self) -> bool {
            let mut inner = lock(&self.0);
            !::core::mem::replace(&mut inner.resolved, true)
        }

        /// The promise's resolve function called with a value that is not a promise.
        pub fn resolve_value(&self, value: T) {
            if self.first_resolution() {
                self.settle(Ok(value));
            }
        }

        /// The promise's reject function.
        pub fn reject(&self, error: Error) {
            if self.first_resolution() {
                self.settle(Err(error));
            }
        }

        /// The promise's resolve function called with a promise: it adopts that promise's
        /// state through a NewPromiseResolveThenableJob, whose `then` reaction settles this
        /// one (two jobs later than resolving with a value).
        fn resolve_promise(&self, other: Self) {
            if !self.first_resolution() {
                return;
            }
            let direct = {
                let inner = lock(&other.0);
                match &inner.state {
                    State::Fulfilled(value) if inner.direct => Some(value.clone()),
                    _ => None,
                }
            };
            if let Some(value) = direct {
                self.settle(Ok(value));
            } else if *self == other {
                self.settle(Err(Error::new(
                    "TypeError",
                    "Chaining cycle detected for promise #<Promise>"
                        .encode_utf16()
                        .collect(),
                )));
            } else {
                let target = self.clone();
                enqueue(Box::new(move || {
                    other.subscribe(Box::new(move |outcome| target.settle(outcome)));
                }));
            }
        }

        fn complete(&self, outcome: Result<T, Error>) {
            match outcome {
                Ok(value) => self.resolve_value(value),
                Err(error) => self.reject(error),
            }
        }

        fn complete_promise(&self, outcome: Result<Self, Error>) {
            match outcome {
                Ok(promise) => self.resolve_promise(promise),
                Err(error) => self.reject(error),
            }
        }

        /// PerformPromiseThen with a native reaction: runs in a job once the promise settles.
        pub fn subscribe(&self, reaction: Box<dyn FnOnce(Result<T, Error>) + Send>) {
            let mut inner = lock(&self.0);
            inner.handled = true;
            let ready = match &mut inner.state {
                State::Pending(reactions) => {
                    reactions.push(reaction);
                    return;
                }
                State::Fulfilled(value) => Ok(value.clone()),
                State::Rejected(error) => Err(error.clone()),
            };
            drop(inner);
            enqueue(Box::new(move || reaction(ready)));
        }

        /// The settled outcome, if any.
        fn outcome(&self) -> Option<Result<T, Error>> {
            match &lock(&self.0).state {
                State::Pending(_) => None,
                State::Fulfilled(value) => Some(Ok(value.clone())),
                State::Rejected(error) => Some(Err(error.clone())),
            }
        }

        /// `promise.then(onFulfilled, onRejected)` with callbacks returning values.
        pub fn then<U: Clone + Send + 'static>(
            &self,
            fulfilled: impl FnOnce(T) -> Result<U, Error> + Send + 'static,
            rejected: impl FnOnce(Error) -> Result<U, Error> + Send + 'static,
        ) -> Promise<U> {
            let derived = Promise::pending();
            let target = derived.clone();
            self.subscribe(Box::new(move |outcome| {
                target.complete(match outcome {
                    Ok(value) => fulfilled(value),
                    Err(error) => rejected(error),
                });
            }));
            derived
        }

        /// `promise.then(onFulfilled, onRejected)` with callbacks returning promises (a value
        /// is returned as `Promise::direct`).
        pub fn then_promise<U: Clone + Send + 'static>(
            &self,
            fulfilled: impl FnOnce(T) -> Result<Promise<U>, Error> + Send + 'static,
            rejected: impl FnOnce(Error) -> Result<Promise<U>, Error> + Send + 'static,
        ) -> Promise<U> {
            let derived = Promise::pending();
            let target = derived.clone();
            self.subscribe(Box::new(move |outcome| {
                target.complete_promise(match outcome {
                    Ok(value) => fulfilled(value),
                    Err(error) => rejected(error),
                });
            }));
            derived
        }

        /// `promise.finally(onFinally)`: `onFinally` returns a promise to wait for (or
        /// `Promise::direct(())` for a value), then the original outcome passes through.
        pub fn finally<V: Clone + Send + 'static>(
            &self,
            on_finally: impl FnOnce() -> Result<Promise<V>, Error> + Send + 'static,
        ) -> Self {
            let shared = Arc::new(Mutex::new(Some(on_finally)));
            let other = Arc::clone(&shared);
            // thenFinally / catchFinally: `PromiseResolve(C, result).then(() => outcome)`.
            self.then_promise(
                move |value| {
                    let waited: Promise<V> = take_once(&shared)()?;
                    Ok(waited.then(move |_| Ok(value), Err))
                },
                move |error| {
                    let waited: Promise<V> = take_once(&other)()?;
                    Ok(waited.then(move |_| Err(error), Err))
                },
            )
        }

        /// `promise.finally(onFinally)` with an `onFinally` that returns no promise.
        pub fn finally_value(
            &self,
            on_finally: impl FnOnce() -> Result<(), Error> + Send + 'static,
        ) -> Self {
            self.finally(move || on_finally().map(|()| Promise::direct(())))
        }

        /// Erases the value type, for `Promise.all` over promises of different types.
        pub fn erased(&self) -> Erased {
            let promise = self.clone();
            Erased(Box::new(move |reaction| {
                promise.subscribe(Box::new(move |outcome| {
                    reaction(outcome.map(|value| Box::new(value) as Box<dyn ::core::any::Any + Send>));
                }));
            }))
        }

        fn mark_handled(&self) {
            lock(&self.0).handled = true;
        }
    }

    fn take_once<F>(shared: &Mutex<Option<F>>) -> F {
        lock(shared).take().expect("runs once")
    }

    /// The resolving functions of a promise made by `new Promise(executor)`.
    pub struct Resolver<T>(Promise<T>);

    impl<T> Clone for Resolver<T> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    impl<T> PartialEq for Resolver<T> {
        fn eq(&self, other: &Self) -> bool {
            self.0 == other.0
        }
    }

    impl<T> ::core::fmt::Debug for Resolver<T> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Resolver")
        }
    }

    impl<T: Clone + Send + 'static> Resolver<T> {
        /// `resolve(value)`.
        pub fn resolve(&self, value: T) {
            self.0.resolve_value(value);
        }

        /// `resolve(promise)`: adopts the promise's state.
        pub fn resolve_promise(&self, promise: Promise<T>) {
            self.0.resolve_promise(promise);
        }

        /// `reject(error)`.
        pub fn reject(&self, error: Error) {
            self.0.reject(error);
        }

        /// Settles the promise from inside the job that settled the promise of another engine
        /// it stands for: its reactions run at once (see `Promise::settle_inline`).
        pub fn settle_inline(&self, outcome: Result<T, Error>) {
            self.0.settle_inline(outcome);
        }
    }

    type AnyValue = Box<dyn ::core::any::Any + Send>;

    /// What runs when an erased promise settles.
    type AnyReaction = Box<dyn FnOnce(Result<AnyValue, Error>) + Send>;

    /// A promise of any value type, for combinators over promises of different types.
    pub struct Erased(Box<dyn FnOnce(AnyReaction) + Send>);

    /// The `index`th value of a `Promise.all` result over erased promises.
    pub fn take<T: 'static>(values: &mut [Option<AnyValue>], index: usize) -> T {
        *values[index]
            .take()
            .and_then(|value| value.downcast::<T>().ok())
            .expect("Promise.all element of the expected type")
    }

    /// `Promise.all(promises)`: fulfilled with every value in order once all fulfill, or
    /// rejected with the first rejection.
    pub fn all<T: Clone + Send + 'static>(promises: Vec<Promise<T>>) -> Promise<Vec<T>> {
        all_erased(
            promises.iter().map(Promise::erased).collect(),
            |mut values| {
                (0..values.len())
                    .map(|index| take::<T>(&mut values, index))
                    .collect()
            },
        )
    }

    struct Gather<F> {
        values: Vec<Option<AnyValue>>,
        remaining: usize,
        finish: Option<F>,
    }

    /// One more `Promise.all` element fulfilled (or the input ended): resolves the result
    /// once nothing remains.
    fn gathered<R, F>(gather: &Mutex<Gather<F>>, result: &Promise<R>)
    where
        R: Clone + Send + 'static,
        F: FnOnce(Vec<Option<AnyValue>>) -> R,
    {
        let mut state = lock(gather);
        state.remaining -= 1;
        if state.remaining == 0 {
            let values = ::core::mem::take(&mut state.values);
            let finish = state.finish.take().expect("Promise.all resolves once");
            drop(state);
            result.resolve_value(finish(values));
        }
    }

    /// `Promise.all` over erased promises; `finish` builds the result from the values.
    pub fn all_erased<R: Clone + Send + 'static>(
        promises: Vec<Erased>,
        finish: impl FnOnce(Vec<Option<AnyValue>>) -> R + Send + 'static,
    ) -> Promise<R> {
        let result = Promise::pending();
        let count = promises.len();
        let gather = Arc::new(Mutex::new(Gather {
            values: (0..count).map(|_| None).collect(),
            remaining: 1,
            finish: Some(finish),
        }));
        for (index, promise) in promises.into_iter().enumerate() {
            lock(&gather).remaining += 1;
            let gather = Arc::clone(&gather);
            let result = result.clone();
            (promise.0)(Box::new(move |outcome| match outcome {
                Ok(value) => {
                    lock(&gather).values[index] = Some(value);
                    gathered(&gather, &result);
                }
                Err(error) => result.reject(error),
            }));
        }
        gathered(&gather, &result);
        result
    }

    /// `Promise.race(promises)`: settled like the first promise to settle.
    pub fn race<T: Clone + Send + 'static>(promises: Vec<Promise<T>>) -> Promise<T> {
        let result = Promise::pending();
        for promise in promises {
            let target = result.clone();
            promise.subscribe(Box::new(move |outcome| target.complete(outcome)));
        }
        result
    }

    /// `Promise.any(promises)`: fulfilled like the first promise to fulfill, or rejected with
    /// an `AggregateError` once all reject.
    pub fn any<T: Clone + Send + 'static>(promises: Vec<Promise<T>>) -> Promise<T> {
        let result = Promise::pending();
        let remaining = Arc::new(Mutex::new(1_usize));
        let aggregate = || {
            Error::new(
                "AggregateError",
                "All promises were rejected".encode_utf16().collect(),
            )
        };
        for promise in promises {
            *lock(&remaining) += 1;
            let target = result.clone();
            let remaining = Arc::clone(&remaining);
            promise.subscribe(Box::new(move |outcome| match outcome {
                Ok(value) => target.resolve_value(value),
                Err(_) => {
                    let mut left = lock(&remaining);
                    *left -= 1;
                    if *left == 0 {
                        drop(left);
                        target.reject(aggregate());
                    }
                }
            }));
        }
        let mut left = lock(&remaining);
        *left -= 1;
        if *left == 0 {
            drop(left);
            result.reject(aggregate());
        }
        result
    }

    /// `import(specifier)` of a module of the program: a promise of `value()` (what the program
    /// reads from the module namespace), settled when Node.js 24 settles the import's promise.
    /// Node's loader takes 8 jobs for a module already instantiated (`loaded`); the first import
    /// of another module instantiates its graph, which takes `9 + 2 * height` jobs from that
    /// call (`height`: the depth of the loader's depth-first walk of the module's static imports),
    /// and an import while that is in flight waits for it as well as for its own 8 jobs. `job` is
    /// the module's instantiation, shared by every import of it (see docs/modules/resolution.md).
    pub fn import<T: Clone + Send + 'static>(
        job: &'static Mutex<Option<Promise<()>>>,
        loaded: bool,
        height: usize,
        value: impl FnOnce() -> T + Send + 'static,
    ) -> Promise<T> {
        fn hops(count: usize) -> Promise<()> {
            let mut promise = Promise::resolved(());
            for _ in 0..count {
                promise = promise.then(Ok, Err);
            }
            promise
        }
        let instantiated = if loaded {
            Promise::resolved(())
        } else {
            lock(job)
                .get_or_insert_with(|| hops(9 + 2 * height))
                .clone()
        };
        let (promise, resolver) = Promise::with_resolvers();
        hops(5).subscribe(Box::new(move |_| {
            instantiated.subscribe(Box::new(move |_| resolver.resolve(value())));
        }));
        promise
    }

    /// `queueMicrotask(callback)`.
    pub fn queue_microtask(callback: impl FnOnce() -> Result<(), Error> + Send + 'static) {
        enqueue(Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        }));
    }

    /// The virtual time all event loops have skipped, in milliseconds (see `skipped_time`).
    static SKIPPED: Mutex<f64> = Mutex::new(0.0);

    /// The milliseconds the virtual clock has jumped ahead over the program's lifetime, which
    /// `performance.now()` adds to the real time that passed.
    pub fn skipped_time() -> f64 {
        *lock(&SKIPPED)
    }

    fn skip(delta: f64) {
        *lock(&SKIPPED) += delta;
    }

    /// A timer delay: like Node.js, a delay that is not a number from 1 to 2^31 - 1
    /// milliseconds is 1.
    fn coerce_delay(delay: f64) -> f64 {
        if (1.0..=2_147_483_647.0).contains(&delay) {
            delay
        } else {
            1.0
        }
    }

    /// Adds a timer running `job` after `delay` virtual milliseconds.
    fn arm(id: u64, delay: f64, job: Job) {
        arm_timer(id, delay, false, job);
    }

    fn arm_timer(id: u64, delay: f64, background: bool, job: Job) {
        with_loop(|state| {
            assert!(state.running, "a timer was set outside __tsr_async::run");
            let order = state.order;
            state.order += 1;
            state.timers.push(Timer {
                due: state.now + delay,
                order,
                id,
                background,
                job,
            });
        });
    }

    fn next_id() -> u64 {
        with_loop(|state| {
            state.last_id += 1;
            state.last_id
        })
    }

    /// `setTimeout(callback, delay)`: a timer on the virtual clock; returns its id.
    pub fn set_timeout(
        delay: f64,
        callback: impl FnOnce() -> Result<(), Error> + Send + 'static,
    ) -> f64 {
        let id = next_id();
        arm(
            id,
            coerce_delay(delay),
            Box::new(move || {
                if let Err(error) = callback() {
                    uncaught(&error);
                }
            }),
        );
        id as f64
    }

    /// A timer that does not keep the event loop running (Node.js's unref'd timers, such as
    /// `AbortSignal.timeout`'s): it runs only while other work is left.
    pub fn set_background_timeout(
        delay: f64,
        callback: impl FnOnce() -> Result<(), Error> + Send + 'static,
    ) {
        let id = next_id();
        arm_timer(
            id,
            coerce_delay(delay),
            true,
            Box::new(move || {
                if let Err(error) = callback() {
                    uncaught(&error);
                }
            }),
        );
    }

    /// `setInterval(callback, delay)`: a timer that runs a copy of `callback` every `delay`
    /// virtual milliseconds until it is cleared; returns its id. As in Node.js, the next run is
    /// scheduled after the callback returns, unless the callback cleared the interval.
    pub fn set_interval<F>(delay: f64, callback: F) -> f64
    where
        F: FnOnce() -> Result<(), Error> + Clone + Send + 'static,
    {
        let id = next_id();
        with_loop(|state| state.intervals.push(id));
        repeat(id, coerce_delay(delay), callback);
        id as f64
    }

    fn repeat<F>(id: u64, delay: f64, callback: F)
    where
        F: FnOnce() -> Result<(), Error> + Clone + Send + 'static,
    {
        arm(
            id,
            delay,
            Box::new(move || {
                if let Err(error) = callback.clone()() {
                    uncaught(&error);
                }
                if with_loop(|state| state.intervals.contains(&id)) {
                    repeat(id, delay, callback);
                }
            }),
        );
    }

    /// `clearTimeout(id)` and `clearInterval(id)` (which clear either kind): removes the timer;
    /// an id of no pending timer does nothing.
    pub fn clear_timer(id: f64) {
        with_loop(|state| {
            state.timers.retain(|timer| timer.id as f64 != id);
            state.intervals.retain(|&interval| interval as f64 != id);
        });
    }

    /// `clearTimeout(handle)` of a handle that may be `undefined` or `null`.
    pub fn clear_optional_timer(id: Option<f64>) {
        if let Some(id) = id {
            clear_timer(id);
        }
    }

    /// An async function's body, polled from the reaction job that resumes it.
    struct Task {
        future: Mutex<Option<Pin<Box<dyn Future<Output = ()> + Send>>>>,
    }

    impl Wake for Task {
        fn wake(self: Arc<Self>) {
            Self::resume(&self);
        }
    }

    impl Task {
        fn resume(task: &Arc<Self>) {
            let waker = Waker::from(Arc::clone(task));
            let mut slot = task
                .future
                .try_lock()
                .expect("an async function resumes only while it waits");
            if let Some(future) = slot.as_mut()
                && future
                    .as_mut()
                    .poll(&mut Context::from_waker(&waker))
                    .is_ready()
            {
                *slot = None;
            }
        }

        fn start(future: impl Future<Output = ()> + Send + 'static) {
            let task = Arc::new(Self {
                future: Mutex::new(Some(Box::pin(future))),
            });
            Self::resume(&task);
        }
    }

    /// Calls an async function: its body runs at once, up to its first `await`, and its
    /// promise settles with what the body returns or throws.
    pub fn spawn<T: Clone + Send + 'static>(
        body: impl Future<Output = Result<T, Error>> + Send + 'static,
    ) -> Promise<T> {
        let promise = Promise::pending();
        let target = promise.clone();
        Task::start(async move { target.complete(body.await) });
        promise
    }

    /// `spawn` for a body that may return a promise, which the async function's promise
    /// adopts (a value is returned as `Promise::direct`).
    pub fn spawn_promise<T: Clone + Send + 'static>(
        body: impl Future<Output = Result<Promise<T>, Error>> + Send + 'static,
    ) -> Promise<T> {
        let promise = Promise::pending();
        let target = promise.clone();
        Task::start(async move { target.complete_promise(body.await) });
        promise
    }

    /// `await promise`: resumes the async function in the promise's reaction job.
    pub struct Wait<T> {
        promise: Option<Promise<T>>,
        outcome: Arc<Mutex<Option<Result<T, Error>>>>,
    }

    /// `await promise`.
    pub fn wait<T: Clone + Send + 'static>(promise: Promise<T>) -> Wait<T> {
        Wait {
            promise: Some(promise),
            outcome: Arc::new(Mutex::new(None)),
        }
    }

    /// `await value` of a value that is not a promise: `await Promise.resolve(value)`.
    pub fn wait_value<T: Clone + Send + 'static>(value: T) -> Wait<T> {
        wait(Promise::resolved(value))
    }

    impl<T: Clone + Send + 'static> Future for Wait<T> {
        type Output = Result<T, Error>;

        fn poll(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
            if let Some(promise) = self.promise.take() {
                let waker = context.waker().clone();
                let outcome = Arc::clone(&self.outcome);
                promise.subscribe(Box::new(move |settled| {
                    *lock(&outcome) = Some(settled);
                    waker.wake();
                }));
                return Poll::Pending;
            }
            match lock(&self.outcome).take() {
                Some(outcome) => Poll::Ready(outcome),
                None => Poll::Pending,
            }
        }
    }

    impl<T> Unpin for Wait<T> {}

    fn next_microtask() -> Option<Job> {
        with_loop(|state| state.microtasks.pop_front())
    }

    /// Runs every queued microtask, then ends the program if a promise rejected meanwhile is
    /// still unhandled (Node.js's default `--unhandled-rejections=throw`).
    fn run_microtasks() {
        loop {
            while let Some(job) = next_microtask() {
                job();
            }
            let external = with_loop(|state| state.external.clone());
            if let Some(external) = external
                && let Err(error) = external.drain()
            {
                uncaught(&error);
            }
            if with_loop(|state| state.microtasks.is_empty()) {
                break;
            }
        }
        let rejected = with_loop(|state| ::core::mem::take(&mut state.rejected));
        for promise in rejected {
            if let Some(error) = promise.unhandled() {
                ::std::panic!("Uncaught (in promise) {error}");
            }
        }
    }

    /// The next timer to run, advancing the virtual clock to its due time. With `advance`
    /// false, only a timer already due runs (host operations finish before the clock moves).
    fn next_timer(advance: bool) -> Option<Job> {
        with_loop(|state| {
            let index = (0..state.timers.len()).min_by(|&a, &b| {
                let (a, b) = (&state.timers[a], &state.timers[b]);
                a.due.total_cmp(&b.due).then(a.order.cmp(&b.order))
            })?;
            if !advance && state.timers[index].due > state.now {
                return None;
            }
            // Only timers that keep the loop running move the clock.
            if advance && state.timers.iter().all(|timer| timer.background) {
                return None;
            }
            let timer = state.timers.swap_remove(index);
            if timer.due > state.now {
                skip(timer.due - state.now);
                state.now = timer.due;
            }
            Some(timer.job)
        })
    }

    /// The job completing the oldest host operation, once it has finished.
    fn next_host_task() -> Option<Job> {
        let slot = with_loop(|state| state.host.pop_front())?;
        Some(slot.take())
    }

    struct Running;

    impl Drop for Running {
        fn drop(&mut self) {
            with_loop(|state| *state = EventLoop::default());
        }
    }

    /// Starts a run on this thread.
    fn begin() {
        with_loop(|state| {
            assert!(!state.running, "__tsr_async::run cannot be nested");
            *state = EventLoop {
                running: true,
                ..EventLoop::default()
            };
        });
    }

    /// Runs every microtask, timer, host task and immediate until none is left.
    fn drive() {
        loop {
            run_microtasks();
            // Timers already due run first (Node.js's timers phase), then host tasks in the
            // order their operations started (its poll phase); only then does the clock move.
            if let Some(job) = next_timer(false).or_else(next_host_task) {
                job();
                continue;
            }
            // Node.js's check phase: the immediates set so far, each followed by the
            // microtasks it queued.
            let immediates: Vec<u64> =
                with_loop(|state| state.immediates.iter().map(|(id, _)| *id).collect());
            if !immediates.is_empty() {
                for id in immediates {
                    let job = with_loop(|state| {
                        let index = state.immediates.iter().position(|(other, _)| *other == id)?;
                        state.immediates.remove(index).map(|(_, job)| job)
                    });
                    if let Some(job) = job {
                        job();
                        run_microtasks();
                    }
                }
                continue;
            }
            let Some(job) = next_timer(true) else {
                // Out of work: Node.js's 'beforeExit', which may queue more, then 'exit'.
                let Some(external) = with_loop(|state| state.external.clone()) else {
                    break;
                };
                if let Err(error) = external.before_exit() {
                    uncaught(&error);
                }
                run_microtasks();
                if alive() {
                    continue;
                }
                if let Err(error) = external.exit() {
                    uncaught(&error);
                }
                break;
            };
            job();
        }
    }

    /// Whether the loop has work that keeps it running (Node.js's `uv_loop_alive`).
    fn alive() -> bool {
        with_loop(|state| {
            !state.host.is_empty()
                || !state.immediates.is_empty()
                || state.timers.iter().any(|timer| !timer.background)
        })
    }

    /// Runs a synchronous export (in a program that keeps packages as JavaScript): when no
    /// run is in progress, `body` runs in one, and every job and timer it leads to (a timer a
    /// package sets) runs before this returns, as Node.js runs them before it exits. Inside a
    /// run, `body` just runs.
    ///
    /// # Panics
    ///
    /// As `run` does.
    pub fn run_sync<T>(body: impl FnOnce() -> T) -> T {
        if running() {
            return body();
        }
        begin();
        let _running = Running;
        let value = body();
        drive();
        value
    }

    /// Runs a program to completion: `start` (which calls an async function), then every
    /// microtask and timer until none is left, as Node.js does before it exits. Returns how
    /// the promise `start` made settled; a rejection is the host's to handle.
    ///
    /// # Panics
    ///
    /// When called while a run is in progress on this thread, on an unhandled rejection or
    /// an uncaught exception in a callback (as Node.js exits with them), and when the promise
    /// never settles.
    pub fn run<T: Clone + Send + 'static>(start: impl FnOnce() -> Promise<T>) -> Result<T, Error> {
        begin();
        let _running = Running;
        let promise = start();
        promise.mark_handled();
        drive();
        promise
            .outcome()
            .expect("the promise settles before the event loop runs out of work")
    }

    /// `run` for a start that can fail before it makes its promise (as a throw while
    /// evaluating an async function's arguments does): the failure is the result.
    ///
    /// # Panics
    ///
    /// As `run` does.
    pub fn run_result<T: Clone + Send + 'static>(
        start: impl FnOnce() -> Result<Promise<T>, Error>,
    ) -> Result<T, Error> {
        run(|| start().unwrap_or_else(Promise::rejected))
    }
}
