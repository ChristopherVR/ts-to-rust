// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

//! JavaScript promises, async functions and the event loop, embedded in generated code that
//! uses them (see docs/language/async.md).
//!
//! One event loop per thread, driven by `run`: a microtask queue (promise reaction jobs and
//! `queueMicrotask`), timers (`setTimeout`, `setInterval`) on the wall clock, or on a virtual
//! clock when the program was compiled with `--virtual-clock`, and host tasks (the completions
//! of host operations such as `crypto.subtle.digest`, possibly from other threads). Promise
//! jobs are queued and run exactly as ECMAScript specifies them, and timers are kept in
//! Node.js's lists (lib/internal/timers.js), so the order of `await`, `.then` callbacks,
//! `queueMicrotask` and timers is the one Node.js produces. Promises are `Send + Sync` handles
//! (`Arc<Mutex<..>>`), like class instances.

#![allow(dead_code)]

use super::__tsr_error::Error;
use ::core::cell::Cell;
use ::core::future::Future;
use ::core::pin::Pin;
use ::core::sync::atomic::{AtomicBool, Ordering};
use ::core::task::{Context, Poll, Waker};
use ::std::boxed::Box;
use ::std::cell::RefCell;
use ::std::collections::VecDeque;
use ::std::string::String;
use ::std::sync::{Arc, Condvar, Mutex, MutexGuard};
use ::std::task::Wake;
#[cfg(not(target_arch = "wasm32"))]
use ::std::time::{Duration, Instant};
use ::std::vec::Vec;

/// Whether timers run on a virtual clock (`--virtual-clock`): when only timers are left,
/// the clock jumps to the next one instead of waiting for it.
const VIRTUAL_CLOCK: bool = false;

/// A queued job: a promise reaction, a microtask or a timer callback.
type Job = Box<dyn FnOnce() + Send>;
/// What runs when a promise settles (inside a reaction job).
type Reaction<T> = Box<dyn FnOnce(Result<T, Error>) + Send>;

pub enum Then<T, F> {
    Value(T),
    Method(F),
}

// Promises as nodes of the cycle collector (`__tsr_object`), inserted into `__tsr_async` when
// the program has both (see docs/language/classes.md#reference-cycles). A traced value
// holding a promise passes it to the collection with the function tracing its value type;
// the collection locks the promise's state like an object's, counts the handles to it, and
// follows its fulfilled value. A pending promise also passes what its reactions hold that
// the collector can see: the frames of `then` and `finally` callbacks (the values they
// captured), the promise a `then` settles, and the async function an `await` resumes,
// itself a node that passes its captured values (with the locals it moved into its frame
// while it waits) and the promise it settles, and a combinator's reaction passes the promise
// the combinator settles, which follows the values the combinator gathered. A rejected
// promise follows the class instance it was rejected with. Everything else (other
// reactions, observers) stays untraced, so the objects it reaches count as held from
// outside.

/// What one reaction of a pending promise holds that the collector traces.
enum Held {
    /// A callback's frame, which only the callback holds.
    Frame(super::__tsr_object::FrameRef),
    /// A promise or an async function the reaction holds once.
    Node(::std::sync::Weak<dyn super::__tsr_object::Erased + Send + Sync>),
    /// The values a combinator gathered so far, which the promise it settles traces
    /// (every reaction holding them holds that promise too).
    Values(::std::sync::Weak<dyn GatheredValues>, ValuesHook),
}

/// Passes the handles the values a combinator gathered hold (`AnyValue`s of the types
/// the emitter knows).
pub type ValuesHook = fn(&[Option<AnyValue>], &mut super::__tsr_object::Tracer);

/// How the collector traces the values `Promise.all` gathered.
type Values = Option<ValuesHook>;

/// The values a combinator gathered so far.
trait GatheredValues: Send + Sync {
    fn trace_values(&self, hook: ValuesHook, tracer: &mut super::__tsr_object::Tracer);
}

impl<F: Send> GatheredValues for Mutex<Gather<F>> {
    fn trace_values(&self, hook: ValuesHook, tracer: &mut super::__tsr_object::Tracer) {
        // A busy lock: a value is arriving; the values count as held from outside.
        if let Ok(gather) = self.try_lock() {
            hook(&gather.values, tracer);
        }
    }
}

/// Lets the promise a combinator settles trace the values it gathered: the reactions
/// holding them each hold that promise (a pending one traces the promise, a queued one
/// holds it from outside), so they can only be garbage together with it.
fn trace_gathered<R: Clone + Send + 'static, F: Send + 'static>(
    result: &Promise<R>,
    gather: &Arc<Mutex<Gather<F>>>,
    traced: Values,
) {
    if let Some(hook) = traced {
        let values: ::std::sync::Weak<dyn GatheredValues> =
            Arc::downgrade(gather) as ::std::sync::Weak<Mutex<Gather<F>>>;
        lock(&result.0).frames.push(Held::Values(values, hook));
    }
}

/// `Promise.all` whose result traces the values it gathered with `hook`.
pub fn all_traced<T: Clone + Send + 'static>(
    promises: Vec<Promise<T>>,
    hook: ValuesHook,
) -> Promise<Vec<T>> {
    gather_array(promises.iter().map(Promise::erased).collect(), Some(hook))
}

/// `Promise.allSettled` whose result traces the values it gathered with `hook`.
pub fn all_settled_traced<T: Clone + Send + 'static, R: Clone + Send + 'static>(
    promises: Vec<Promise<T>>,
    map: fn(Result<T, Error>) -> R,
    hook: ValuesHook,
) -> Promise<Vec<R>> {
    gather_array(
        promises
            .iter()
            .map(|promise| promise.settled(map))
            .collect(),
        Some(hook),
    )
}

/// `all_erased` whose result traces the values it gathered with `hook`.
pub fn all_erased_traced<R: Clone + Send + 'static>(
    promises: Vec<Erased>,
    finish: impl FnOnce(Vec<Option<AnyValue>>) -> R + Send + 'static,
    hook: ValuesHook,
) -> Promise<R> {
    gather(promises, finish, Some(hook))
}

type Frames = Vec<Held>;

/// What a waiting async function holds that the collector traces: its frame (the values
/// it captured) and the promise it settles, which its body holds once.
#[derive(Default)]
struct TaskFrame(Option<(super::__tsr_object::Kept, Settles)>);

/// The promise an async function settles, as a node of the collection.
type Settles = ::std::sync::Weak<dyn super::__tsr_object::Erased + Send + Sync>;

type Waiting = (::std::sync::Weak<dyn super::__tsr_object::Erased + Send + Sync>, Waker);

::std::thread_local! {
    /// The suspended computations (async functions, async generators) being polled on this
    /// thread, innermost last, with the wakers they are polled with.
    static WAITING: ::core::cell::RefCell<Vec<Waiting>> =
        const { ::core::cell::RefCell::new(Vec::new()) };
}

/// Marks `node`, a suspended computation the collector can trace, as polled with `waker`
/// until `leave_waiting`: an `await` it reaches holds it through that waker.
pub fn enter_waiting<W: super::__tsr_object::Erased + Send + Sync + 'static>(
    node: &Arc<W>,
    waker: &Waker,
) {
    let weak: ::std::sync::Weak<dyn super::__tsr_object::Erased + Send + Sync> =
        Arc::downgrade(node) as ::std::sync::Weak<W>;
    let _ = WAITING.try_with(|waiting| waiting.borrow_mut().push((weak, waker.clone())));
}

pub fn leave_waiting() {
    let left = WAITING.try_with(|waiting| waiting.borrow_mut().pop());
    drop(left);
}

/// The suspended computation an `await` polled with `waker` resumes, when its reaction
/// holds it through that waker (and nothing else polls the awaiting future).
fn task_frames(waker: &Waker) -> Frames {
    WAITING
        .try_with(|waiting| match waiting.borrow().last() {
            Some((node, polled)) if polled.will_wake(waker) => {
                ::std::vec![Held::Node(node.clone())]
            }
            _ => Vec::new(),
        })
        .unwrap_or_default()
}

fn add_frames(frames: &mut Frames, more: Frames) {
    frames.extend(more);
}

/// What a combinator's reaction (`Promise.all`, `race`, `any`, `allSettled`) holds that the
/// collector traces: the promise it settles, which it holds once. That promise traces what
/// the combinator gathered so far when the program gave it a hook (see `all_traced`).
fn settles<U: Clone + Send + 'static>(promise: &Promise<U>) -> Frames {
    ::std::vec![held_promise(promise)]
}

fn trace_held(held: &[Held], tracer: &mut super::__tsr_object::Tracer) {
    for held in held {
        match held {
            Held::Frame(frame) => frame.trace(tracer),
            Held::Node(node) => {
                if let Some(node) = node.upgrade() {
                    let node: Arc<dyn super::__tsr_object::Erased> = node;
                    tracer.visit_erased(&node);
                }
            }
            Held::Values(values, hook) => {
                if let Some(values) = values.upgrade() {
                    values.trace_values(*hook, tracer);
                }
            }
        }
    }
}

fn held_promise<U: Clone + Send + 'static>(promise: &Promise<U>) -> Held {
    // A collection may find it alive through another handle: dropping that one makes it a
    // candidate again, as for a promise a traced value holds.
    let _ = promise.0.rebuffer.set(rebuffer::<U>);
    let node: ::std::sync::Weak<dyn super::__tsr_object::Erased + Send + Sync> =
        Arc::downgrade(&promise.0) as ::std::sync::Weak<Shared<U>>;
    Held::Node(node)
}

impl super::__tsr_object::Erased for Task {
    fn buffer_once(&self) -> bool {
        !self.buffered.load(Ordering::Relaxed) && !self.buffered.swap(true, Ordering::Relaxed)
    }

    fn unbuffer(&self) {
        self.buffered.store(false, Ordering::Relaxed);
    }

    fn finish(&self, garbage: bool) {
        self.mark.store(0, Ordering::Relaxed);
        if garbage {
            self.buffered.store(true, Ordering::Relaxed);
        }
    }

    fn mark(&self) -> u32 {
        self.mark.load(Ordering::Relaxed)
    }

    fn number(&self, mark: u32) {
        self.mark.store(mark, Ordering::Relaxed);
    }

    fn try_lock(&self) -> Option<super::__tsr_object::Guard<'_>> {
        let state: &Mutex<dyn super::__tsr_object::Locked> = &self.state;
        super::__tsr_object::Guard::try_mutex(state)
    }
}

impl super::__tsr_object::Locked for TaskState {
    fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
        if self.future.is_some()
            && let Some((frame, promise)) = &self.frame.0
        {
            frame.trace(tracer);
            if let Some(promise) = promise.upgrade() {
                let promise: Arc<dyn super::__tsr_object::Erased> = promise;
                tracer.visit_erased(&promise);
            }
        }
    }

    fn clear(&mut self) {
        // Nothing can resume the async function any more: drop its body.
        let future = self.future.take();
        let frame = ::core::mem::take(&mut self.frame);
        drop((future, frame));
    }
}

/// `spawn` of an async function whose captured values are in `frame` (its body reads
/// them through a borrow of the frame).
pub fn spawn_traced<T: Clone + Send + 'static, S: Send + Sync + 'static>(
    frame: super::__tsr_object::Frame<S>,
    body: impl Future<Output = Result<T, Error>> + Send + 'static,
) -> Promise<T> {
    let promise = Promise::pending();
    let target = promise.clone();
    let settles = task_target(&promise);
    Task::start_with(
        async move { target.complete(body.await) },
        TaskFrame(Some((frame.erased(), settles))),
    );
    promise
}

/// `spawn_promise` with the captured values in `frame`.
pub fn spawn_promise_traced<T: Clone + Send + 'static, S: Send + Sync + 'static>(
    frame: super::__tsr_object::Frame<S>,
    body: impl Future<Output = Result<Promise<T>, Error>> + Send + 'static,
) -> Promise<T> {
    let promise = Promise::pending();
    let target = promise.clone();
    let settles = task_target(&promise);
    Task::start_with(
        async move { target.complete_promise(body.await) },
        TaskFrame(Some((frame.erased(), settles))),
    );
    promise
}

/// The promise as a node of the collection, for what holds it once and traces it (an
/// async generator's request, see `async_generator_cycles.rs`).
pub fn held_node<T: Clone + Send + 'static>(promise: &Promise<T>) -> Settles {
    task_target(promise)
}

fn task_target<T: Clone + Send + 'static>(promise: &Promise<T>) -> Settles {
    let _ = promise.0.rebuffer.set(rebuffer::<T>);
    Arc::downgrade(&promise.0) as ::std::sync::Weak<Shared<T>>
}

/// A `then` callback, with the frame of the values it captured when it has one.
pub type Framed<F> = (Option<super::__tsr_object::FrameRef>, F);

impl<T: Clone + Send + 'static> Promise<T> {
    /// `then` with callbacks holding frames: the promise traces them while it is pending.
    pub fn then_traced<U: Clone + Send + 'static>(
        &self,
        fulfilled: Framed<impl FnOnce(T) -> Result<U, Error> + Send + 'static>,
        rejected: Framed<impl FnOnce(Error) -> Result<U, Error> + Send + 'static>,
    ) -> Promise<U> {
        let derived = Promise::pending();
        let target = derived.clone();
        let held = framed_held(fulfilled.0, rejected.0, &derived);
        let (fulfilled, rejected) = (fulfilled.1, rejected.1);
        self.subscribe_with(
            Box::new(move |outcome| {
                target.complete(match outcome {
                    Ok(value) => fulfilled(value),
                    Err(error) => rejected(error),
                });
            }),
            held,
        );
        derived
    }

    /// `then_promise` with callbacks holding frames.
    pub fn then_promise_traced<U: Clone + Send + 'static>(
        &self,
        fulfilled: Framed<impl FnOnce(T) -> Result<Promise<U>, Error> + Send + 'static>,
        rejected: Framed<impl FnOnce(Error) -> Result<Promise<U>, Error> + Send + 'static>,
    ) -> Promise<U> {
        let derived = Promise::pending();
        let target = derived.clone();
        let held = framed_held(fulfilled.0, rejected.0, &derived);
        let (fulfilled, rejected) = (fulfilled.1, rejected.1);
        self.subscribe_with(
            Box::new(move |outcome| {
                target.complete_promise(match outcome {
                    Ok(value) => fulfilled(value),
                    Err(error) => rejected(error),
                });
            }),
            held,
        );
        derived
    }

    /// `finally` with a callback holding a frame.
    pub fn finally_traced<V: Clone + Send + 'static>(
        &self,
        on_finally: Framed<impl FnOnce() -> Result<Promise<V>, Error> + Send + 'static>,
    ) -> Self {
        let (frame, on_finally) = on_finally;
        let shared = Arc::new(Mutex::new(Some(on_finally)));
        let other = Arc::clone(&shared);
        self.then_promise_traced(
            (
                frame,
                move |value| {
                    let waited: Promise<V> = take_once(&shared)()?;
                    Ok(waited.then(move |_| Ok(value), Err))
                },
            ),
            (
                None,
                move |error| {
                    let waited: Promise<V> = take_once(&other)()?;
                    Ok(waited.then(move |_| Err(error), Err))
                },
            ),
        )
    }

    /// `finally_value` with a callback holding a frame.
    pub fn finally_value_traced<V>(
        &self,
        on_finally: Framed<impl FnOnce() -> Result<V, Error> + Send + 'static>,
    ) -> Self {
        let (frame, on_finally) = on_finally;
        self.finally_traced((frame, move || on_finally().map(|_| Promise::direct(()))))
    }
}

fn framed_held<U: Clone + Send + 'static>(
    fulfilled: Option<super::__tsr_object::FrameRef>,
    rejected: Option<super::__tsr_object::FrameRef>,
    derived: &Promise<U>,
) -> Frames {
    let mut held: Frames = fulfilled.into_iter().chain(rejected).map(Held::Frame).collect();
    held.push(held_promise(derived));
    held
}

impl<T: Clone + Send + 'static> super::__tsr_object::Erased for Shared<T> {
    fn buffer_once(&self) -> bool {
        !self.buffered.load(Ordering::Relaxed) && !self.buffered.swap(true, Ordering::Relaxed)
    }

    fn unbuffer(&self) {
        self.buffered.store(false, Ordering::Relaxed);
    }

    fn finish(&self, garbage: bool) {
        self.mark.store(0, Ordering::Relaxed);
        if garbage {
            self.buffered.store(true, Ordering::Relaxed);
        }
    }

    fn mark(&self) -> u32 {
        self.mark.load(Ordering::Relaxed)
    }

    fn number(&self, mark: u32) {
        self.mark.store(mark, Ordering::Relaxed);
    }

    fn try_lock(&self) -> Option<super::__tsr_object::Guard<'_>> {
        let inner: &Mutex<dyn super::__tsr_object::Locked> = &self.inner;
        super::__tsr_object::Guard::try_mutex(inner)
    }
}

impl<T: Clone + Send + 'static> super::__tsr_object::Locked for Inner<T> {
    fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
        match (&self.state, self.hook) {
            (State::Fulfilled(value), Some(hook)) => hook(value, tracer),
            (State::Pending(_), _) => trace_held(&self.frames, tracer),
            (State::Rejected(error), _) => trace_error(error, tracer),
            _ => {}
        }
    }

    fn clear(&mut self) {
        // Nothing can reach the promise any more: drop what it holds.
        let state = ::core::mem::replace(&mut self.state, State::Pending(Vec::new()));
        let observers = ::core::mem::take(&mut self.observers);
        let init = self.then_init.take();
        let frames = ::core::mem::take(&mut self.frames);
        drop((state, observers, init, frames));
    }
}

/// Passes the handles a rejection's thrown object holds (a class instance, see
/// `__tsr_thrown_trace`), and those of its cause and aggregated errors, each while only
/// this error holds it: a copy of the error elsewhere (a `catch` holding it) holds the
/// same value, so its objects count as held from outside.
fn trace_error(error: &Error, tracer: &mut super::__tsr_object::Tracer) {
    for thrown in [&error.value, &error.instance].into_iter().flatten() {
        if Arc::strong_count(thrown) == 1 {
            super::__tsr_thrown_trace(&**thrown, tracer);
        }
    }
    if let Some(cause) = &error.cause
        && Arc::strong_count(cause) == 1
    {
        trace_error(cause, tracer);
    }
    if let Some(errors) = &error.errors
        && Arc::strong_count(errors) == 1
    {
        for error in errors.iter() {
            trace_error(error, tracer);
        }
    }
}

/// What a queued reaction keeps of the rejected promise it reacts to: its copy of the
/// error holds the thrown object too, so a collection meanwhile finds the promise alive;
/// once the reaction ran, the promise is a candidate again.
struct Reacted<T: Clone + Send + 'static>(Option<::std::sync::Weak<Shared<T>>>);

fn reacted<T: Clone + Send + 'static>(
    promise: &Promise<T>,
    outcome: &Result<T, Error>,
) -> Reacted<T> {
    Reacted(match outcome {
        Err(error) if holds_thrown(error) => Some(Arc::downgrade(&promise.0)),
        _ => None,
    })
}

impl<T: Clone + Send + 'static> Drop for Reacted<T> {
    fn drop(&mut self) {
        if let Some(node) = self.0.take().and_then(|node| node.upgrade()) {
            released(&node);
        }
    }
}

/// A rejected promise the unhandled-rejection check or a reaction let go of may now only
/// be held by a garbage cycle.
fn released<T: Clone + Send + 'static>(node: &Arc<Shared<T>>) {
    if let Some(rebuffer) = node.rebuffer.get() {
        rebuffer(node);
    }
}

/// Whether a rejection's error can hold objects (see `trace_error`).
fn holds_thrown(error: &Error) -> bool {
    error.value.is_some()
        || error.instance.is_some()
        || error.cause.is_some()
        || error.errors.is_some()
}

fn rebuffer<T: Clone + Send + 'static>(node: &Arc<Shared<T>>) {
    use super::__tsr_object::Erased as _;
    // A settled promise whose value the collector does not trace leads nowhere: as a
    // candidate it would only be found alive, and lose its turn before what holds it
    // (traced later in the same collection) could give it a hook.
    let leads = match node.inner.try_lock() {
        Ok(inner) => match inner.state {
            State::Pending(_) => true,
            State::Fulfilled(_) => inner.hook.is_some(),
            State::Rejected(ref error) => holds_thrown(error),
        },
        Err(_) => true,
    };
    if leads && Arc::strong_count(node) > 1 && node.buffer_once() {
        let node: Arc<dyn super::__tsr_object::Erased> = node.clone();
        super::__tsr_object::candidate(Arc::downgrade(&node));
    }
}

impl<T: Clone + Send + 'static> Promise<T> {
    /// Passes this promise to a collection tracing a value holding it; `hook` passes the
    /// handles its fulfilled value holds.
    pub fn trace(
        &self,
        tracer: &mut super::__tsr_object::Tracer,
        hook: fn(&T, &mut super::__tsr_object::Tracer),
    ) {
        if self.0.mark.load(Ordering::Relaxed) == 0 {
            // Unnumbered, so the collection does not hold its lock.
            let mut inner = match self.0.inner.try_lock() {
                Ok(inner) => Some(inner),
                Err(::std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
                Err(::std::sync::TryLockError::WouldBlock) => None,
            };
            if let Some(inner) = inner.as_mut() {
                inner.hook.get_or_insert(hook);
            }
            drop(inner);
            let _ = self.0.rebuffer.set(rebuffer::<T>);
        }
        let node: Arc<dyn super::__tsr_object::Erased> = self.0.clone();
        tracer.visit_erased(&node);
    }
}

impl<T: Clone + Send + 'static> Resolver<T> {
    /// Passes the promise these resolving functions settle to a collection.
    pub fn trace(
        &self,
        tracer: &mut super::__tsr_object::Tracer,
        hook: fn(&T, &mut super::__tsr_object::Tracer),
    ) {
        self.0.trace(tracer, hook);
        if let Some(marker) = &self.1 {
            marker.trace(tracer, hook);
        }
    }
}

impl<T> Drop for Promise<T> {
    fn drop(&mut self) {
        if let Some(rebuffer) = self.0.rebuffer.get() {
            rebuffer(&self.0);
        }
    }
}


/// A rejected promise, checked for a handler once the microtask queue is empty.
trait Tracked: Send + Sync {
    fn unhandled(&self) -> Option<Error>;
    /// The check let go of the promise.
    fn released(self: Arc<Self>);
}

type Restart = Box<dyn Fn() -> Job + Send>;

/// A `setTimeout` or `setInterval` timer in its list.
struct Timer {
    /// The id `setTimeout` returned (`clearTimeout` removes the timer).
    id: u64,
    /// The delay after its coercion to 1..2^31 - 1, before truncation (`_idleTimeout`).
    timeout: f64,
    /// The loop time it was set at (`_idleStart`).
    start: f64,
    /// The timer does not keep the loop running (an unref'd timer in Node.js).
    background: bool,
    job: Job,
}

/// Node.js's `TimersList`: the timers of one whole-millisecond duration, in the order they
/// were set (so also in due order).
struct TimerList {
    msecs: f64,
    /// When the list's first timer is due.
    expiry: f64,
    /// Orders lists of the same expiry; renewed each time the list waits again.
    id: u64,
    /// Tells a list from a later one of the same duration.
    instance: u64,
    timers: VecDeque<Timer>,
}

#[derive(Default)]
struct EventLoop {
    running: bool,
    microtasks: VecDeque<Job>,
    /// The timer lists (Node.js's `timerListMap` and `timerListQueue`).
    lists: Vec<TimerList>,
    /// The last list id and list instance handed out.
    list_id: u64,
    list_instance: u64,
    /// The loop's time origin (wall clock) and the virtual clock, in milliseconds.
    origin: Option<Origin>,
    virtual_now: f64,
    /// `process.nextTick` callbacks, which run before the microtask queue.
    ticks: VecDeque<Job>,
    /// The last timer id handed out.
    last_id: u64,
    /// The intervals not cleared yet (one may be running).
    intervals: Vec<u64>,
    /// Timeouts keep their reference flag after firing and cancellation.
    unrefed: ::std::collections::HashSet<u64>,
    /// A fresh job for a completed timeout whose handle may be refreshed.
    restart: ::std::collections::HashMap<u64, (f64, Restart)>,
    rejected: Vec<Arc<dyn Tracked>>,
    /// Timer warnings (the warning's name and message), written on the next tick as
    /// Node.js's `process.emitWarning` does.
    warnings: Vec<(&'static str, String)>,
    /// Host operations in the order they started, each completed by a job that settles its
    /// promise (see `host_ready` and `host_thread`).
    host: VecDeque<Arc<HostSlot>>,
    /// `setImmediate` callbacks (Node.js's check phase), with their ids.
    immediates: VecDeque<(u64, Job)>,
    /// Whether the loop is running host tasks (Node.js's poll phase).
    polling: bool,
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
        #[cfg(target_arch = "wasm32")]
        wake_runs();
    }

    /// Waits until the operation has finished or `deadline` passes.
    #[cfg(not(target_arch = "wasm32"))]
    fn wait_until(&self, deadline: Instant) {
        let mut job = lock(&self.job);
        while job.is_none() {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return;
            };
            job = self
                .done
                .wait_timeout(job, left)
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
                .0;
        }
    }

    fn finished(&self) -> bool {
        lock(&self.job).is_some()
    }

    /// Waits until the operation has finished.
    fn take_wait(&self) {
        let mut job = lock(&self.job);
        while job.is_none() {
            job = self
                .done
                .wait(job)
                .unwrap_or_else(::std::sync::PoisonError::into_inner);
        }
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
    // `wasm32` has no threads: the work runs at once and still settles in a host task.
    #[cfg(target_arch = "wasm32")]
    {
        let outcome = work();
        slot.fill(Box::new(move || target.complete(outcome)));
    }
    #[cfg(not(target_arch = "wasm32"))]
    ::std::thread::spawn(move || {
        let outcome = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(work));
        slot.fill(Box::new(move || match outcome {
            Ok(outcome) => target.complete(outcome),
            Err(panic) => ::std::panic::resume_unwind(panic),
        }));
    });
    promise
}

/// A host operation the host completes later through the returned `HostDone` (a browser
/// API's promise on `wasm32`, or work on another thread): the promise settles in a host
/// task once `done` is called, in the order the operations started.
pub fn host_pending<T: Clone + Send + 'static>() -> (Promise<T>, HostDone<T>) {
    let promise = Promise::pending();
    let done = HostDone {
        slot: host_slot(),
        target: promise.clone(),
    };
    (promise, done)
}

/// Completes a host operation started with `host_pending`.
pub struct HostDone<T> {
    slot: Arc<HostSlot>,
    target: Promise<T>,
}

impl<T: Clone + Send + 'static> HostDone<T> {
    pub fn done(self, outcome: Result<T, Error>) {
        let target = self.target;
        self.slot.fill(Box::new(move || target.complete(outcome)));
    }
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
        assert!(
            state.running,
            "a job queue was attached outside __tsr_async::run"
        );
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
    match with_loop(|state| state.parked.remove(&id)) {
        Some(job) => job(),
        None => assert!(
            HALTED.get(),
            "a shared promise job runs on the thread that queued it"
        ),
    }
}

/// `setImmediate(callback)`: runs in the loop's check phase, after timers and host tasks
/// that are due and before the clock moves. Returns its id.
pub fn set_immediate(job: Box<dyn FnOnce() + Send>) -> u64 {
    let id = next_id();
    with_loop(|state| {
        assert!(
            state.running,
            "an immediate was set outside __tsr_async::run"
        );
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

/// A callback that work done on Node.js's thread pool runs when it completes: it runs in a
/// host task (the poll phase) and an error it throws is uncaught.
/// Work queued from a host task completes in the next turn's poll phase, after this turn's
/// immediates.
pub fn host_callback(callback: impl FnOnce() -> Result<(), Error> + Send + 'static) {
    let (promise, done) = host_pending::<()>();
    promise.observe(move |_| {
        if let Err(error) = callback() {
            uncaught(&error);
        }
    });
    if with_loop(|state| state.polling) {
        set_immediate(Box::new(move || done.done(Ok(()))));
    } else {
        done.done(Ok(()));
    }
}

/// `clearImmediate(handle)` in compiled code, of a handle that may be `undefined`; an id of
/// no pending immediate (or of a timer) does nothing.
pub fn clear_optional_immediate(id: Option<f64>) {
    if let Some(id) = id {
        with_loop(|state| state.immediates.retain(|(other, _)| *other as f64 != id));
    }
}

/// A timer for another engine's callback (an interop package's `setTimeout`): `job` runs
/// after `delay` milliseconds, coerced as Node.js does, in the same timer lists as the
/// program's timers; a `background` timer does not keep the loop running. Returns its id
/// (`clear_timer` removes it).
pub fn set_host_timer(delay: f64, background: bool, job: Box<dyn FnOnce() + Send>) -> u64 {
    let id = next_id();
    arm(id, coerce_delay(delay), background, job);
    id
}

/// The next run of a host interval, counted from the loop time `since` at which this run
/// started, as Node.js counts it.
pub fn set_host_interval(
    delay: f64,
    since: f64,
    background: bool,
    job: Box<dyn FnOnce() + Send>,
) -> u64 {
    let id = next_id();
    insert(id, coerce_delay(delay), since, background, job);
    id
}

/// The loop time, in milliseconds.
pub fn loop_time() -> f64 {
    now()
}

/// Makes a pending timer keep the loop running or not (`timeout.ref()`, `unref()`).
pub fn set_timer_background(id: u64, background: bool) {
    with_loop(|state| {
        for timer in state
            .lists
            .iter_mut()
            .flat_map(|list| list.timers.iter_mut())
        {
            if timer.id == id {
                timer.background = background;
            }
        }
    });
}

pub fn timer_ref(id: f64) -> f64 {
    with_loop(|state| state.unrefed.remove(&(id as u64)));
    set_timer_background(id as u64, false);
    id
}

pub fn timer_unref(id: f64) -> f64 {
    with_loop(|state| state.unrefed.insert(id as u64));
    set_timer_background(id as u64, true);
    id
}

pub fn timer_has_ref(id: f64) -> bool {
    with_loop(|state| !state.unrefed.contains(&(id as u64)))
}

pub fn immediate_has_ref(id: f64) -> bool {
    timer_has_ref(id)
        && with_loop(|state| {
            state
                .immediates
                .iter()
                .any(|(other, _)| *other as f64 == id)
        })
}

/// An uncaught exception from a microtask or timer callback, or an unhandled rejection,
/// ends the program as Node.js's default does: the error goes to stderr and the process
/// exits with code 1. Node.js prints the error's `stack` between the throw site and its
/// version; compiled code has no stack, so it prints the stack's first line, the error's
/// `name: message` (ending with CRLF on Windows, as Node.js's does). In a test build
/// (`cfg(test)`) it panics with that line instead, so a test harness reports it rather
/// than exiting.
fn uncaught(error: &Error) {
    uncaught_as(error, "uncaughtException");
}

fn uncaught_as(error: &Error, origin: &str) {
    if ERROR_EVENTS
        .get()
        .is_some_and(|(uncaught, _)| uncaught(error, origin))
    {
        return;
    }
    fatal(error.uncaught_line())
}

/// An unhandled rejection: Node.js's `UnhandledPromiseRejection` line for a reason that is
/// not an Error (see `Error::rejection_line`), else the error's own line.
fn unhandled_rejection(error: &Error) {
    if ERROR_EVENTS.get().is_some_and(|(_, rejection)| rejection(error)) {
        return;
    }
    match error.rejection_line() {
        ::core::option::Option::Some(line) => fatal(line),
        ::core::option::Option::None => uncaught(error),
    }
}

/// The `process` events of a program that listens for them (native/src/host/process.rs):
/// 'beforeExit' when the loop runs out of work, 'exit' when nothing came of it, and 'exit'
/// before an uncaught error is reported (giving the process's status). Once `ended`, the
/// program's one run is over.
#[derive(Clone, Copy)]
pub struct ProcessEvents {
    pub before_exit: fn() -> Result<(), Error>,
    pub exit: fn() -> Result<(), Error>,
    pub fatal: fn() -> i32,
    pub ended: fn() -> bool,
}

/// The listeners of a program's 'uncaughtException' and 'unhandledRejection': whether
/// one took the error, given its origin for the first.
type ErrorEvents = (fn(&Error, &str) -> bool, fn(&Error) -> bool);

static ERROR_EVENTS: ::std::sync::OnceLock<ErrorEvents> = ::std::sync::OnceLock::new();

pub fn listen_errors(uncaught: fn(&Error, &str) -> bool, rejection: fn(&Error) -> bool) {
    ERROR_EVENTS.get_or_init(|| (uncaught, rejection));
}

/// Whether an 'uncaughtException' listener takes what the module code threw, with the
/// origin Node.js gives it (an ES module's evaluation is a promise).
pub fn taken(error: &Error, origin: &str) -> bool {
    ERROR_EVENTS
        .get()
        .is_some_and(|(uncaught, _)| uncaught(error, origin))
}

/// What `init` needs of the program's `process` when the module code fails.
#[derive(Clone, Copy)]
pub struct ModuleProcess {
    /// Nothing took what the module code threw: `process.exitCode` is 1.
    pub failed: fn(),
    /// `process.exitCode ??= 13`, for a top-level `await` nothing settles: whether it was
    /// unset.
    pub unsettled: fn() -> bool,
    /// The status the process ends with.
    pub status: fn() -> i32,
}

impl ModuleProcess {
    /// A program that does not use `process.exitCode` or `process.exit`.
    pub const NONE: Self = Self {
        failed: || {},
        unsettled: || true,
        status: || 13,
    };
}

::std::thread_local! {
    /// Module code threw and nothing took it: no more work of the program runs.
    static HALTED: Cell<bool> = const { Cell::new(false) };
    /// The module of `init` has a top-level `await` that has not settled.
    static EVALUATING: Cell<bool> = const { Cell::new(false) };
}

/// Drops all queued work, as Node.js's process ending does.
fn halt() {
    HALTED.set(true);
    let dropped = with_loop(|state| {
        let kept = EventLoop {
            running: state.running,
            origin: state.origin,
            external: state.external.clone(),
            ..EventLoop::default()
        };
        ::core::mem::replace(state, kept)
    });
    // (Dropped outside the borrow: what a job holds may use the loop.)
    drop(dropped);
}

/// Runs `report` in the last of `jobs` promise jobs, each queued by the one before.
fn after_jobs(jobs: u32, report: Job) {
    if jobs == 0 {
        report();
    } else {
        enqueue(Box::new(move || after_jobs(jobs - 1, report)));
    }
}

/// The module code threw `error`: unless a listener `takes` it, the error is kept for
/// `init` to return, and nothing queued runs, as Node.js runs nothing before it exits.
fn module_threw<E: Clone>(
    error: E,
    origin: &str,
    take: fn(&E, &str) -> bool,
    exports: bool,
    failure: &Mutex<Option<E>>,
) {
    let handled = take(&error, origin);
    // A library whose module failed is never used, however the error was handled.
    if exports || !handled {
        *lock(failure) = Some(error);
    }
    if handled {
        LOADING.set(false);
    } else {
        halt();
    }
}

/// `process`'s 'exit' with status 1, when the module code halted the program.
fn module_exit(process: ModuleProcess) {
    if !HALTED.get() {
        return;
    }
    match PROCESS_EVENTS.get() {
        Some(events) => {
            (events.fatal)();
        }
        None => (process.failed)(),
    }
    // What the 'exit' listeners queued does not run.
    halt();
}

/// `init` of module code without a top-level `await` that can throw: `run` runs it.
/// Node.js ends a CommonJS module's program at once, and an ES module's four promise jobs
/// later, running only the promise jobs queued until then: no `process.nextTick`
/// callbacks, timers or immediates. `exports`: the program goes on after it.
///
/// # Panics
///
/// As `run` does.
pub fn load_module<E: Clone + Send + 'static>(
    entry: Entry,
    exports: bool,
    take: fn(&E, &str) -> bool,
    process: ModuleProcess,
    run: impl FnOnce() -> Result<(), E>,
) -> Result<(), E> {
    if running() {
        return run();
    }
    begin();
    let _running = Running;
    LOADING.set(exports);
    let failure = Arc::new(Mutex::new(None));
    if let Err(error) = run() {
        if entry == Entry::PromiseJob {
            let failure = Arc::clone(&failure);
            after_jobs(
                4,
                Box::new(move || {
                    module_threw(error, "unhandledRejection", take, exports, &failure);
                }),
            );
        } else {
            module_threw(error, "uncaughtException", take, exports, &failure);
        }
    }
    drive_entry(entry);
    module_exit(process);
    LOADING.set(false);
    lock(&failure).take().map_or(Ok(()), Err)
}

/// `load_module` of an ES module with a top-level `await`: `run` starts its evaluation.
/// One that nothing settles ends the process with status 13 (or `process.exitCode`) and
/// Node.js's warning, after 'beforeExit' and 'exit'.
///
/// # Panics
///
/// As `run` does.
pub fn load_waiting_module(
    exports: bool,
    process: ModuleProcess,
    run: impl FnOnce() -> Promise<()>,
) -> Result<(), Error> {
    begin();
    let _running = Running;
    LOADING.set(exports);
    EVALUATING.set(true);
    let failure = Arc::new(Mutex::new(None));
    let module = run();
    let kept = Arc::clone(&failure);
    module.subscribe(Box::new(move |outcome| {
        EVALUATING.set(false);
        if let Err(error) = outcome {
            after_jobs(
                4,
                Box::new(move || {
                    module_threw(error, "unhandledRejection", taken, exports, &kept);
                }),
            );
        }
    }));
    drive_entry(Entry::PromiseJob);
    if !HALTED.get() && EVALUATING.get() {
        unsettled_exit(process);
    }
    module_exit(process);
    LOADING.set(false);
    lock(&failure).take().map_or(Ok(()), Err)
}

/// The loop ran out of work while the entry module still waits.
#[cfg_attr(test, allow(unused_variables))]
fn unsettled_exit(process: ModuleProcess) -> ! {
    let warning = "Warning: Detected unsettled top-level await";
    #[cfg(test)]
    ::std::panic!("{warning}");
    #[cfg(not(test))]
    {
        flush_warnings();
        if (process.unsettled)() {
            ::std::eprintln!("{warning}");
        }
        emit_exit();
        ::std::process::exit((process.status)())
    }
}

/// Node.js's 'exit' once the loop has ended, and the promise jobs (not `process.nextTick`
/// callbacks) its listeners queued.
fn emit_exit() {
    if let Some(events) = PROCESS_EVENTS.get() {
        if let Err(error) = (events.exit)() {
            uncaught(&error);
        }
        while let Some(job) = next_microtask() {
            job();
        }
        check_rejections();
    }
}

static PROCESS_EVENTS: ::std::sync::OnceLock<ProcessEvents> = ::std::sync::OnceLock::new();

pub fn listen_process(events: ProcessEvents) {
    PROCESS_EVENTS.get_or_init(|| events);
}

/// An uncaught error of code the loop does not run (an 'exit' listener in `process.exit`).
pub fn report_uncaught(error: &Error) -> ! {
    fatal(error.uncaught_line())
}

fn fatal(line: ::std::string::String) -> ! {
    #[cfg(test)]
    ::std::panic!("{line}");
    #[cfg(all(not(test), target_arch = "wasm32"))]
    {
        flush_warnings();
        super::__tsr_js::write_line(line.as_bytes(), true);
        ::std::panic!("{line}")
    }
    #[cfg(all(not(test), not(target_arch = "wasm32")))]
    {
        flush_warnings();
        let status = PROCESS_EVENTS.get().map_or(1, |events| (events.fatal)());
        // Node.js ends the lines of a fatal error with CRLF on Windows (an inspected object
        // can have several).
        let end = if ::core::cfg!(windows) { "\r\n" } else { "\n" };
        let text = line.replace('\n', end);
        ::std::eprint!("{text}{end}");
        ::std::process::exit(status)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(::std::sync::PoisonError::into_inner)
}

enum State<T> {
    Pending(Vec<Reaction<T>>),
    Fulfilled(T),
    Rejected(Error),
}

type ThenInit<T> = Box<dyn FnOnce(Resolver<T>) + Send>;

struct Inner<T> {
    state: State<T>,
    /// A handler was added (HostPromiseRejectionTracker's "handle").
    handled: bool,
    /// The promise's resolving functions were used ([[AlreadyResolved]]).
    resolved: bool,
    /// A value an async function or callback returned, wrapped only to share one result
    /// type with returned promises: resolving with it fulfills at once.
    direct: bool,
    /// Like a direct value, a returned thenable is only assimilated when
    /// the enclosing function actually resolves (after any finally block).
    then_init: Option<ThenInit<T>>,
    /// Called at once when the promise settles (see `Promise::observe`).
    observers: Vec<Reaction<T>>,
    /// Passes the handles a fulfilled value holds to the cycle collector (set when a traced
    /// value holding the promise is traced; see `Promise::trace`).
    hook: Hook<T>,
    /// What the pending reactions hold that the cycle collector traces.
    frames: Frames,
    /// The promise this one is a view of (`Promise::seen_as`): it has no state of its own.
    source: Option<Arc<dyn Source<T>>>,
}

/// The promise a view of another type stands for.
trait Source<T>: Send + Sync {
    fn subscribe(&self, reaction: Reaction<T>, frames: Frames);
    fn observe(&self, observer: Reaction<T>);
    fn outcome(&self) -> Option<Result<T, Error>>;
    fn mark_handled(&self);
    /// The value to fulfill with at once (see `Inner::direct`).
    fn direct(&self) -> Option<T>;
    /// The identity of the promise itself.
    fn identity(&self) -> usize;
}

struct Seen<V, T> {
    promise: Promise<V>,
    map: Arc<dyn Fn(V) -> Result<T, Error> + Send + Sync>,
}

impl<V: Clone + Send + 'static, T: 'static> Source<T> for Seen<V, T> {
    fn subscribe(&self, reaction: Reaction<T>, frames: Frames) {
        let map = Arc::clone(&self.map);
        self.promise.subscribe_with(
            Box::new(move |outcome| reaction(outcome.and_then(|value| map(value)))),
            frames,
        );
    }

    fn observe(&self, observer: Reaction<T>) {
        let map = Arc::clone(&self.map);
        self.promise
            .observe(move |outcome| observer(outcome.and_then(|value| map(value))));
    }

    fn outcome(&self) -> Option<Result<T, Error>> {
        self.promise
            .outcome()
            .map(|outcome| outcome.and_then(|value| (self.map)(value)))
    }

    fn mark_handled(&self) {
        self.promise.mark_handled();
    }

    fn direct(&self) -> Option<T> {
        self.promise
            .direct_value()
            .and_then(|value| (self.map)(value).ok())
    }

    fn identity(&self) -> usize {
        self.promise.identity()
    }
}

/// How a promise's value is traced: nothing unless the program has objects on reference
/// cycles, which replaces this with a function of the collector's `Tracer`.
type Hook<T> = Option<fn(&T, &mut super::__tsr_object::Tracer)>;

/// A promise's state, and what the cycle collector keeps about it (see
/// `__tsr_object::Erased`): a promise reached from a traced value is a node of the graph
/// the collector scans, so a cycle through its fulfilled value is reclaimed.
struct Shared<T> {
    inner: Mutex<Inner<T>>,
    /// Whether the promise is in a candidate buffer.
    buffered: AtomicBool,
    /// Its number plus one in the running collection, 0 outside one.
    mark: ::core::sync::atomic::AtomicU32,
    /// Buffers the promise as a candidate when a handle to it is dropped while others
    /// remain; set once the promise has been traced.
    rebuffer: ::std::sync::OnceLock<fn(&Arc<Shared<T>>)>,
}

impl<T> ::core::ops::Deref for Shared<T> {
    type Target = Mutex<Inner<T>>;
    fn deref(&self) -> &Mutex<Inner<T>> {
        &self.inner
    }
}

/// A JavaScript promise: pending, fulfilled or rejected, with its reactions.
pub struct Promise<T>(Arc<Shared<T>>);

impl<T> Clone for Promise<T> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

impl<T> PartialEq for Promise<T> {
    /// Views of one promise are that promise.
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.identity() == other.identity()
    }
}

impl<T> Promise<T> {
    fn identity(&self) -> usize {
        match &lock(&self.0).source {
            Some(source) => source.identity(),
            None => Arc::as_ptr(&self.0).cast::<()>() as usize,
        }
    }
}

impl<T> ::core::fmt::Debug for Promise<T> {
    fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
        f.write_str("Promise")
    }
}

impl<T: Clone + Send + 'static> Tracked for Shared<T> {
    fn unhandled(&self) -> Option<Error> {
        let inner = lock(self);
        match &inner.state {
            State::Rejected(error) if !inner.handled => Some(error.clone()),
            _ => None,
        }
    }

    fn released(self: Arc<Self>) {
        released(&self);
    }
}

impl<T: Clone + Send + 'static> Promise<T> {
    fn with_state(state: State<T>, resolved: bool, direct: bool) -> Self {
        Self(Arc::new(Shared {
            inner: Mutex::new(Inner {
                state,
                handled: false,
                resolved,
                direct,
                then_init: None,
                observers: Vec::new(),
                hook: Default::default(),
                frames: Default::default(),
                source: None,
            }),
            buffered: AtomicBool::new(false),
            mark: ::core::sync::atomic::AtomicU32::new(0),
            rebuffer: ::std::sync::OnceLock::new(),
        }))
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

    pub fn thenable(defer: bool, method: impl FnOnce(Resolver<T>) + Send + 'static) -> Self {
        Self::then_getter(defer, move || Ok(Then::Method(method)))
    }

    // Get(then) runs synchronously when resolution is claimed. Only calling
    // the retrieved function happens in the NewPromiseResolveThenableJob.
    pub fn then_getter<F>(
        defer: bool,
        get: impl FnOnce() -> Result<Then<T, F>, Error> + Send + 'static,
    ) -> Self
    where
        F: FnOnce(Resolver<T>) + Send + 'static,
    {
        let promise = Self::pending();
        let init: ThenInit<T> = Box::new(move |resolver| match get() {
            Ok(Then::Value(value)) => resolver.resolve(value),
            Ok(Then::Method(method)) => enqueue(Box::new(move || method(resolver))),
            Err(error) => resolver.reject(error),
        });
        if defer {
            lock(&promise.0).then_init = Some(init);
        } else {
            init(promise.resolver());
        }
        promise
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

    pub fn resolver(&self) -> Resolver<T> {
        Resolver(self.clone(), None)
    }

    /// `new Promise(executor)`: the promise and its resolving functions.
    pub fn with_resolvers() -> (Self, Resolver<T>) {
        let promise = Self::pending();
        let resolver = promise.resolver();
        (promise, resolver)
    }

    /// Settles a pending promise and queues its reactions (FulfillPromise, RejectPromise).
    fn settle(&self, outcome: Result<T, Error>) {
        let (reactions, observers) = self.transition(&outcome);
        for reaction in reactions {
            let outcome = outcome.clone();
            let reacted = reacted(self, &outcome);
            enqueue(Box::new(move || {
                // Kept until the reaction ran.
                let _reacted = reacted;
                reaction(outcome);
            }));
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
        let source = self.source();
        if let Some(source) = source {
            source.observe(Box::new(observer));
            return;
        }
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
            let State::Pending(reactions) = ::core::mem::replace(&mut inner.state, state)
            else {
                ::core::unreachable!("a promise settles once");
            };
            let observers = ::core::mem::take(&mut inner.observers);
            // The reactions leave for their jobs, with what they hold.
            inner.frames = Default::default();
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
        self.adopt_claimed(other);
    }

    fn adopt_claimed(&self, other: Self) {
        let direct = other.direct_value();
        let init = lock(&other.0).then_init.take();
        if let Some(init) = init {
            // Reuse the unexposed marker only for its AlreadyResolved
            // flag. Nested resolution still targets the original promise,
            // so resolving it with itself rejects rather than deadlocking.
            let resolver = Resolver(self.clone(), Some(other));
            init(resolver);
        } else if let Some(value) = direct {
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

    /// `promise` seen as a promise of another type, for a promise a `then` or `catch`
    /// handler returns where the derived promise holds a wider value
    /// (`load().catch(async (e: Error) => e.message.length)` of a `Promise<string>`).
    /// Resolving with the result adopts `promise` itself, with the same jobs, and converts
    /// its value with `map` as it passes on. The result can only be adopted: it settles
    /// nothing itself.
    pub fn adopting<V: Clone + Send + 'static>(
        promise: Promise<V>,
        map: impl FnOnce(V) -> Result<T, Error> + Send + 'static,
    ) -> Self {
        let view = Self::pending();
        let init: ThenInit<T> = Box::new(move |resolver: Resolver<T>| {
            let complete = move |outcome: Result<V, Error>| match outcome.and_then(map) {
                Ok(value) => resolver.resolve(value),
                Err(error) => resolver.reject(error),
            };
            // `adopt_claimed` of `promise`, its value converted.
            let direct = promise.direct_value();
            let init = lock(&promise.0).then_init.take();
            if let Some(init) = init {
                // A thenable: its `then` settles a stand-in that passes the outcome on at
                // once.
                let stand_in = Promise::<V>::pending();
                stand_in.observe(complete);
                init(Resolver(stand_in, Some(promise)));
            } else if let Some(value) = direct {
                complete(Ok(value));
            } else {
                enqueue(Box::new(move || {
                    promise.subscribe(Box::new(complete));
                }));
            }
        });
        lock(&view.0).then_init = Some(init);
        view
    }

    /// Promise.try invokes the callback synchronously. Only a returned
    /// promise or thenable needs the extra resolution step.
    pub fn attempt(outcome: Result<T, Error>) -> Self {
        let result = Self::pending();
        result.complete(outcome);
        result
    }

    pub fn attempt_promise(outcome: Result<Self, Error>) -> Self {
        let result = Self::pending();
        result.complete_promise(outcome);
        result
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
        self.subscribe_with(reaction, Frames::default());
    }

    /// `subscribe` with what the reaction holds that the cycle collector traces while it
    /// waits (see `Frames`).
    fn subscribe_with(&self, reaction: Reaction<T>, frames: Frames) {
        let source = self.source();
        if let Some(source) = source {
            source.subscribe(reaction, frames);
            return;
        }
        let mut inner = lock(&self.0);
        inner.handled = true;
        // finally and the combinators perform PromiseResolve just before
        // subscribing. In particular the whole input array is evaluated first.
        if let Some(init) = inner.then_init.take() {
            // A getter can re-enter user code or reject this very promise.
            drop(inner);
            init(self.resolver());
            inner = lock(&self.0);
        }
        let ready = match &mut inner.state {
            State::Pending(reactions) => {
                reactions.push(reaction);
                add_frames(&mut inner.frames, frames);
                return;
            }
            State::Fulfilled(value) => Ok(value.clone()),
            State::Rejected(error) => Err(error.clone()),
        };
        drop(inner);
        let reacted = reacted(self, &ready);
        enqueue(Box::new(move || {
            let _reacted = reacted;
            reaction(ready);
        }));
    }

    /// The settled outcome, if any.
    fn outcome(&self) -> Option<Result<T, Error>> {
        let source = self.source();
        if let Some(source) = source {
            return source.outcome();
        }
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
    pub fn finally_value<V>(
        &self,
        on_finally: impl FnOnce() -> Result<V, Error> + Send + 'static,
    ) -> Self {
        self.finally(move || on_finally().map(|_| Promise::direct(())))
    }

    /// Erases the value type, for `Promise.all` over promises of different types.
    pub fn erased(&self) -> Erased {
        let promise = self.clone();
        Erased(Box::new(move |reaction, frames| {
            promise.subscribe_with(
                Box::new(move |outcome| {
                    reaction(
                        outcome
                            .map(|value| Box::new(value) as Box<dyn ::core::any::Any + Send>),
                    );
                }),
                frames,
            );
        }))
    }

    // Turn either outcome into a fulfilled result in the input's reaction itself.
    // Chaining a separate then here would add a microtask before gathering.
    pub fn settled<R: Send + 'static>(
        &self,
        map: impl FnOnce(Result<T, Error>) -> R + Send + 'static,
    ) -> Erased {
        let promise = self.clone();
        Erased(Box::new(move |reaction, frames| {
            promise.subscribe_with(
                Box::new(move |outcome| reaction(Ok(Box::new(map(outcome))))),
                frames,
            );
        }))
    }

    fn mark_handled(&self) {
        let source = self.source();
        match source {
            Some(source) => source.mark_handled(),
            None => lock(&self.0).handled = true,
        }
    }

    fn source(&self) -> Option<Arc<dyn Source<T>>> {
        lock(&self.0).source.clone()
    }

    /// The value a returned promise wraps (see `Inner::direct`).
    fn direct_value(&self) -> Option<T> {
        let source = self.source();
        if let Some(source) = source {
            return source.direct();
        }
        let inner = lock(&self.0);
        match &inner.state {
            State::Fulfilled(value) if inner.direct => Some(value.clone()),
            _ => None,
        }
    }

    /// Whether the function that gave this promise returned a value, not a promise.
    pub fn is_direct(&self) -> bool {
        match self.source() {
            Some(source) => source.direct().is_some(),
            None => lock(&self.0).direct,
        }
    }

    /// The value it returned, where `is_direct` holds.
    pub fn returned_value(&self) -> T {
        self.direct_value()
            .unwrap_or_else(|| unreachable!("the function returned a promise"))
    }

    /// `promise` seen as a promise of a wider type (`Promise<number>` where a
    /// `Promise<number | undefined>` is expected): the same promise, so it settles and
    /// runs reactions as `promise` does and equals it, each reaction seeing the value
    /// converted with `map`.
    pub fn seen_as<V: Clone + Send + 'static>(
        promise: Promise<V>,
        map: impl Fn(V) -> Result<T, Error> + Send + Sync + 'static,
    ) -> Self {
        let view = Self::with_state(State::Pending(Vec::new()), true, false);
        lock(&view.0).source = Some(Arc::new(Seen {
            promise,
            map: Arc::new(map),
        }));
        view
    }
}

impl<T: Clone + Send + 'static> Promise<T> {
    /// `seen_as` where `map` makes an object: it is called once, and each reaction sees
    /// the same value.
    pub fn seen_once_as<V: Clone + Send + 'static>(
        promise: Promise<V>,
        map: impl Fn(V) -> Result<T, Error> + Send + Sync + 'static,
    ) -> Self {
        let made: Mutex<Option<T>> = Mutex::new(None);
        Self::seen_as(promise, move |value| {
            let mut made = lock(&made);
            if let Some(value) = &*made {
                return Ok(value.clone());
            }
            let value = map(value)?;
            *made = Some(value.clone());
            Ok(value)
        })
    }
}

fn take_once<F>(shared: &Mutex<Option<F>>) -> F {
    lock(shared).take().expect("runs once")
}

/// The resolving functions of a promise made by `new Promise(executor)`.
pub struct Resolver<T>(Promise<T>, Option<Promise<T>>);

impl<T> Clone for Resolver<T> {
    fn clone(&self) -> Self {
        Self(self.0.clone(), self.1.clone())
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
    fn claim(&self) -> bool {
        self.1.as_ref().unwrap_or(&self.0).first_resolution()
    }

    /// `resolve(value)`.
    pub fn resolve(&self, value: T) {
        if self.claim() {
            self.0.settle(Ok(value));
        }
    }

    /// `resolve(promise)`: adopts the promise's state.
    pub fn resolve_promise(&self, promise: Promise<T>) {
        if self.claim() {
            self.0.adopt_claimed(promise);
        }
    }

    /// `reject(error)`.
    pub fn reject(&self, error: Error) {
        if self.claim() {
            self.0.settle(Err(error));
        }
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

/// A promise of any value type, for combinators over promises of different types: it
/// subscribes a reaction, with what the reaction holds that the cycle collector traces.
pub struct Erased(Box<dyn FnOnce(AnyReaction, Frames) + Send>);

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
    gather_array(promises.iter().map(Promise::erased).collect(), Values::default())
}

pub fn all_settled<T: Clone + Send + 'static, R: Clone + Send + 'static>(
    promises: Vec<Promise<T>>,
    map: fn(Result<T, Error>) -> R,
) -> Promise<Vec<R>> {
    gather_array(
        promises
            .iter()
            .map(|promise| promise.settled(map))
            .collect(),
        Values::default(),
    )
}

fn gather_array<T: Clone + Send + 'static>(
    promises: Vec<Erased>,
    traced: Values,
) -> Promise<Vec<T>> {
    gather(
        promises,
        |mut values| {
            (0..values.len())
                .map(|index| take::<T>(&mut values, index))
                .collect()
        },
        traced,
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
    gather(promises, finish, Values::default())
}

/// `all_erased`, with how the collector traces the values gathered.
fn gather<R: Clone + Send + 'static>(
    promises: Vec<Erased>,
    finish: impl FnOnce(Vec<Option<AnyValue>>) -> R + Send + 'static,
    traced: Values,
) -> Promise<R> {
    let result = Promise::pending();
    let count = promises.len();
    let gather = Arc::new(Mutex::new(Gather {
        values: (0..count).map(|_| None).collect(),
        remaining: 1,
        finish: Some(finish),
    }));
    trace_gathered(&result, &gather, traced);
    for (index, promise) in promises.into_iter().enumerate() {
        lock(&gather).remaining += 1;
        let gather = Arc::clone(&gather);
        let result = result.clone();
        let frames = settles(&result);
        (promise.0)(
            Box::new(move |outcome| match outcome {
                Ok(value) => {
                    lock(&gather).values[index] = Some(value);
                    gathered(&gather, &result);
                }
                Err(error) => result.reject(error),
            }),
            frames,
        );
    }
    gathered(&gather, &result);
    result
}

/// `Promise.race(promises)`: settled like the first promise to settle.
pub fn race<T: Clone + Send + 'static>(promises: Vec<Promise<T>>) -> Promise<T> {
    let result = Promise::pending();
    for promise in promises {
        let target = result.clone();
        let frames = settles(&target);
        promise.subscribe_with(Box::new(move |outcome| target.complete(outcome)), frames);
    }
    result
}

/// `Promise.any(promises)`: fulfilled like the first promise to fulfill, or rejected with
/// an `AggregateError` once all reject.
pub fn any<T: Clone + Send + 'static>(promises: Vec<Promise<T>>) -> Promise<T> {
    let result = Promise::pending();
    // The reasons, by position, and how many promises have not rejected (and this call).
    let gather = Arc::new(Mutex::new((vec![None; promises.len()], 1_usize)));
    let rejected = |gather: &Mutex<(Vec<Option<Error>>, usize)>, target: &Promise<T>| {
        let mut state = lock(gather);
        state.1 -= 1;
        if state.1 == 0 {
            let errors = state.0.iter_mut().filter_map(Option::take).collect();
            drop(state);
            target.reject(Error::aggregate(
                errors,
                "All promises were rejected".encode_utf16().collect(),
            ).frameless());
        }
    };
    for (index, promise) in promises.into_iter().enumerate() {
        lock(&gather).1 += 1;
        let target = result.clone();
        let gather = Arc::clone(&gather);
        let frames = settles(&target);
        promise.subscribe_with(
            Box::new(move |outcome| match outcome {
                Ok(value) => target.resolve_value(value),
                Err(error) => {
                    lock(&gather).0[index] = Some(error);
                    rejected(&gather, &target);
                }
            }),
            frames,
        );
    }
    rejected(&gather, &result);
    result
}

/// The code of a module an `import()` runs, and what running it gave.
pub type ImportRun = fn() -> Result<(), Error>;
pub type ImportRan = Mutex<Option<Result<(), Error>>>;

/// `import(specifier)` of a module of the program: a promise of `value()` (what the program
/// reads from the module namespace), settled when Node.js 24 settles the import's promise.
/// Node's loader takes 8 jobs for a module already instantiated (`loaded`); the first import
/// of another module instantiates its graph, which takes `9 + 2 * height` jobs from that
/// call (`height`: the depth of the loader's depth-first walk of the module's static imports),
/// and an import while that is in flight waits for it as well as for its own 8 jobs. `job` is
/// the module's instantiation, shared by every import of it, and `graph` those of the other
/// modules it imports statically: they are instantiated with it, whether or not an import of
/// their own is in flight (see docs/modules/resolution.md).
///
/// `runs`: the modules of it whose code runs when it is loaded, each once, in order, `5 + 2 * height`
/// jobs from the call (2 where another import instantiated the module). The first that throws ends
/// that, and rejects this import and every later one.
pub fn import<T: Clone + Send + 'static>(
    job: &'static Mutex<Option<Promise<()>>>,
    graph: Vec<&'static Mutex<Option<Promise<()>>>>,
    loaded: bool,
    height: usize,
    runs: Vec<(&'static ImportRan, ImportRun)>,
    value: impl FnOnce() -> T + Send + 'static,
) -> Promise<T> {
    fn hops(count: usize) -> Promise<()> {
        let mut promise = Promise::resolved(());
        for _ in 0..count {
            promise = promise.then(Ok, Err);
        }
        promise
    }
    fn run(runs: &[(&'static ImportRan, ImportRun)]) -> Result<(), Error> {
        for (ran, run) in runs {
            let known = lock(ran).clone();
            let outcome = known.unwrap_or_else(|| {
                let outcome = run();
                *lock(ran) = Some(outcome.clone());
                outcome
            });
            outcome?;
        }
        Ok(())
    }
    let (promise, resolver) = Promise::with_resolvers();
    if !runs.is_empty() {
        let instantiated = lock(job)
            .as_ref()
            .is_some_and(|job| !matches!(lock(&job.0).state, State::Pending(_)));
        let jobs = if instantiated { 2 } else { 5 + 2 * height };
        let runs = runs.clone();
        let _ = hops(jobs - 1).then(
            move |()| {
                let _ = run(&runs);
                Ok(())
            },
            Err,
        );
    }
    hops(5).subscribe(Box::new(move |_| {
        // The loader looks for the instantiation here, six jobs after the call.
        let instantiated = if loaded {
            Promise::resolved(())
        } else {
            lock(job)
                .get_or_insert_with(|| {
                    hops(2 + 2 * height).then(
                        move |()| {
                            for module in graph {
                                *lock(module) = Some(Promise::resolved(()));
                            }
                            Ok(())
                        },
                        Err,
                    )
                })
                .clone()
        };
        instantiated.subscribe(Box::new(move |_| match run(&runs) {
            Ok(()) => resolver.resolve(value()),
            Err(error) => resolver.reject(error),
        }));
    }));
    promise
}

/// `import(specifier)` of a path that names no file: Node's loader rejects it with
/// `error` (its `ERR_MODULE_NOT_FOUND`) after its resolution's jobs, each time.
pub fn import_missing<T: Clone + Send + 'static>(error: Error) -> Promise<T> {
    let mut hops = Promise::resolved(());
    for _ in 0..HOPS_MISSING {
        hops = hops.then(Ok, Err);
    }
    let (promise, resolver) = Promise::with_resolvers();
    hops.subscribe(Box::new(move |_| resolver.reject(error)));
    promise
}
const HOPS_MISSING: usize = 3;

/// `queueMicrotask(callback)`.
pub fn queue_microtask(callback: impl FnOnce() -> Result<(), Error> + Send + 'static) {
    enqueue(Box::new(move || {
        if let Err(error) = callback() {
            uncaught(&error);
        }
    }));
}

::std::thread_local! {
    /// The virtual clock is on for this thread's event loops (see `VIRTUAL_CLOCK`).
    static VIRTUAL: Cell<bool> = const { Cell::new(VIRTUAL_CLOCK) };
}

/// Runs this thread's later event loops on the virtual clock (as `--virtual-clock` does
/// for a whole program), or on the wall clock.
pub fn use_virtual_clock(on: bool) {
    VIRTUAL.with(|cell| cell.set(on));
}

fn virtual_clock() -> bool {
    VIRTUAL.with(Cell::get)
}

/// `process.nextTick(callback)`: runs once the current job ends, before any microtask.
pub fn next_tick(callback: impl FnOnce() -> Result<(), Error> + Send + 'static) {
    with_loop(|state| {
        state.ticks.push_back(Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        }));
    });
}

/// The virtual time all event loops have skipped, in milliseconds (see `skipped_time`).
static SKIPPED: Mutex<f64> = Mutex::new(0.0);

/// The milliseconds the virtual clock has jumped ahead over the program's lifetime, which
/// `performance.now()` and `Date.now()` add to the real time that passed (always 0 on the
/// wall clock).
pub fn skipped_time() -> f64 {
    *lock(&SKIPPED)
}

/// The loop's time in whole milliseconds, as libuv's `uv_now` after `uv_update_time`
/// (Node.js's `getLibuvNow`): the wall clock since the loop started, or the virtual clock.
fn loop_now(state: &EventLoop) -> f64 {
    if virtual_clock() {
        return state.virtual_now;
    }
    state.origin.map_or(0.0, |origin| elapsed_ms(&origin))
}

/// The loop's time origin: an `Instant`, or on `wasm32` (whose `std` has no clock) the
/// host's `performance.now()`.
#[cfg(not(target_arch = "wasm32"))]
type Origin = Instant;
#[cfg(target_arch = "wasm32")]
type Origin = f64;

#[cfg(not(target_arch = "wasm32"))]
fn origin_now() -> Origin {
    Instant::now()
}

#[cfg(target_arch = "wasm32")]
fn origin_now() -> Origin {
    super::__tsr_js::monotonic_ms()
}

/// Whole milliseconds since `origin`, as libuv counts them.
#[cfg(not(target_arch = "wasm32"))]
fn elapsed_ms(origin: &Origin) -> f64 {
    origin.elapsed().as_millis() as f64
}

#[cfg(target_arch = "wasm32")]
fn elapsed_ms(origin: &Origin) -> f64 {
    (super::__tsr_js::monotonic_ms() - origin).floor().max(0.0)
}

fn now() -> f64 {
    with_loop(|state| loop_now(state))
}

/// `TIMEOUT_MAX` in Node.js: 2^31 - 1 milliseconds.
const TIMEOUT_MAX: f64 = 2_147_483_647.0;

static WARNED_NEGATIVE: AtomicBool = AtomicBool::new(false);
static WARNED_NAN: AtomicBool = AtomicBool::new(false);

/// A timer delay as Node.js's `Timeout` coerces it: a number that is not from 1 to
/// 2^31 - 1 milliseconds is 1, with the warning Node.js emits (a negative number and NaN
/// warn once per process, an overflow every time).
fn coerce_delay(delay: f64) -> f64 {
    if (1.0..=TIMEOUT_MAX).contains(&delay) {
        return delay;
    }
    let warning = if delay > TIMEOUT_MAX {
        Some((
            "TimeoutOverflowWarning",
            "does not fit into a 32-bit signed integer.",
        ))
    } else if delay < 0.0 && !WARNED_NEGATIVE.swap(true, Ordering::Relaxed) {
        Some(("TimeoutNegativeWarning", "is a negative number."))
    } else if delay.is_nan() && !WARNED_NAN.swap(true, Ordering::Relaxed) {
        Some(("TimeoutNaNWarning", "is not a number."))
    } else {
        None
    };
    if let Some((kind, text)) = warning {
        let message = ::std::format!(
            "{} {text}\nTimeout duration was set to 1.",
            number_text(delay)
        );
        with_loop(|state| state.warnings.push((kind, message)));
    }
    1.0
}

/// ECMAScript Number::toString of a delay, for a warning.
fn number_text(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value == 0.0 {
        return "0".into();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    if value.is_infinite() {
        return ::std::format!("{sign}Infinity");
    }
    // Rust's shortest round-trip digits are the ones ECMAScript chooses.
    let scientific = ::std::format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().unwrap_or(0) + 1;
    let body = if k <= n && n <= 21 {
        digits + &"0".repeat((n - k) as usize)
    } else if 0 < n && n <= 21 {
        ::std::format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        ::std::format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let e_sign = if e < 0 { '-' } else { '+' };
        let fraction = if k == 1 {
            String::new()
        } else {
            ::std::format!(".{}", &digits[1..])
        };
        ::std::format!("{}{fraction}e{e_sign}{}", &digits[..1], e.abs())
    };
    ::std::format!("{sign}{body}")
}

/// Queues a process warning of the kind `name` (`ExperimentalWarning`, ...), written on the
/// next tick as Node.js's `process.emitWarning` writes it (see `write_warning`).
pub fn emit_warning(name: &'static str, message: String) {
    with_loop(|state| state.warnings.push((name, message)));
}

/// Writes the pending warnings to stderr (see `write_warning`).
fn flush_warnings() {
    let warnings = with_loop(|state| ::core::mem::take(&mut state.warnings));
    for (name, message) in warnings {
        write_warning(None, name, &message);
    }
}

/// The Node.js options in `NODE_OPTIONS` that decide whether a warning is written.
#[cfg(not(target_arch = "wasm32"))]
fn node_option(option: &str) -> bool {
    ::std::env::var("NODE_OPTIONS")
        .is_ok_and(|options| options.split_whitespace().any(|token| token == option))
}

/// Whether Node.js would write the warning `name` (with `code`): not under `--no-warnings`
/// (or `NODE_NO_WARNINGS=1`), `--disable-warning` of its code or name, or for a deprecation
/// `--no-deprecation`, given in `NODE_OPTIONS`.
#[cfg(not(target_arch = "wasm32"))]
fn warning_shown(code: Option<&str>, name: &str) -> bool {
    if ::std::env::var("NODE_NO_WARNINGS").is_ok_and(|value| value == "1")
        || node_option("--no-warnings")
        || (name == "DeprecationWarning" && node_option("--no-deprecation"))
    {
        return false;
    }
    let disabled = ::std::env::var("NODE_OPTIONS").unwrap_or_default();
    let mut tokens = disabled.split_whitespace();
    while let Some(token) = tokens.next() {
        let value = match token.strip_prefix("--disable-warning") {
            Some("") => tokens.next().unwrap_or(""),
            Some(rest) => rest.strip_prefix('=').unwrap_or("\u{0}"),
            None => continue,
        };
        if value == name || code.is_some_and(|code| code == value) {
            return false;
        }
    }
    true
}

/// The `--trace-warnings` (or `--trace-deprecation`) hint was written: Node.js writes it
/// after the first warning only.
static HINT_SHOWN: AtomicBool = AtomicBool::new(false);

/// Writes a process warning as Node.js's default `warning` listener does:
/// `(node:<pid>) [<code>] <name>: <message>`, the first one followed by the hint about the
/// flag that traces it. A `wasm32` program has no process: its warnings go to the host
/// console as `(program) <name>: <message>`.
fn write_warning(code: Option<&str>, name: &str, message: &str) {
    let text = if message.is_empty() {
        String::from(name)
    } else {
        ::std::format!("{name}: {message}")
    };
    #[cfg(target_arch = "wasm32")]
    {
        let _ = code;
        super::__tsr_js::write_line(::std::format!("(program) {text}").as_bytes(), true);
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if !warning_shown(code, name) {
            return;
        }
        let pid = ::std::process::id();
        let mut line = match code.filter(|code| !code.is_empty()) {
            Some(code) => ::std::format!("(node:{pid}) [{code}] {text}"),
            None => ::std::format!("(node:{pid}) {text}"),
        };
        if !HINT_SHOWN.swap(true, Ordering::Relaxed) {
            let flag = if name == "DeprecationWarning" {
                "--trace-deprecation"
            } else {
                "--trace-warnings"
            };
            line.push_str(&::std::format!(
                "\n(Use `node {flag} ...` to show where the warning was created)"
            ));
        }
        ::std::eprintln!("{line}");
    }
}

/// The deprecated functions that have warned, by the front end's number for each
/// `util.deprecate` call, and the deprecation codes warned about.
static DEPRECATED: Mutex<(
    ::std::collections::BTreeSet<u32>,
    ::std::collections::BTreeSet<Vec<u16>>,
)> = Mutex::new((
    ::std::collections::BTreeSet::new(),
    ::std::collections::BTreeSet::new(),
));

/// A call of a function `util.deprecate` wrapped (number `id`): Node.js's
/// `getDeprecationWarningEmitter`. The first call of each wrapper emits the warning, unless
/// one with the same code already did (or `--no-deprecation` is given); `process.emitWarning`
/// writes it in a `process.nextTick` callback (at once when no event loop runs).
pub fn deprecation_warning(id: u32, has_code: u32, message: &[u16], code: &[u16]) {
    #[cfg(not(target_arch = "wasm32"))]
    if node_option("--no-deprecation") {
        return;
    }
    {
        let mut warned = lock(&DEPRECATED);
        if !warned.0.insert(id) {
            return;
        }
        if has_code != 0 && !warned.1.insert(code.to_vec()) {
            return;
        }
    }
    let message = String::from_utf16_lossy(message);
    let code = (has_code != 0).then(|| String::from_utf16_lossy(code));
    let write = move || write_warning(code.as_deref(), "DeprecationWarning", &message);
    if with_loop(|state| state.running) {
        next_tick(move || {
            write();
            Ok(())
        });
    } else {
        write();
    }
}

/// Whether `util.isDeepStrictEqual` has met a cycle in this process (and `on` switches it on):
/// Node.js then compares with its memo algorithm from that call on (src/node-util.mjs).
pub fn deep_cycles(on: bool) -> bool {
    static CYCLES: ::std::sync::atomic::AtomicBool = ::std::sync::atomic::AtomicBool::new(false);
    if on {
        CYCLES.store(true, ::std::sync::atomic::Ordering::Relaxed);
    }
    CYCLES.load(::std::sync::atomic::Ordering::Relaxed)
}

/// Where Node.js would do something compiled code does not reproduce (src/node-util.mjs
/// writes the call): a panic naming it, rather than a different result.
pub fn unsupported(message: &[u16]) {
    panic!("{}", String::from_utf16_lossy(message));
}

/// Node.js's `insert`: appends a timer to the list of its whole-millisecond duration,
/// making the list if there is none.
fn insert(id: u64, timeout: f64, start: f64, background: bool, job: Job) {
    with_loop(|state| {
        assert!(state.running, "a timer was set outside __tsr_async::run");
        let msecs = timeout.trunc();
        let timer = Timer {
            id,
            timeout,
            start,
            background,
            job,
        };
        if let Some(list) = state.lists.iter_mut().find(|list| list.msecs == msecs) {
            list.timers.push_back(timer);
            return;
        }
        state.list_id += 1;
        state.list_instance += 1;
        state.lists.push(TimerList {
            msecs,
            expiry: start + msecs,
            id: state.list_id,
            instance: state.list_instance,
            timers: VecDeque::from([timer]),
        });
    });
}

/// Sets a timer running `job` after `delay` (coerced) milliseconds from now.
fn arm(id: u64, delay: f64, background: bool, job: Job) {
    let start = now();
    insert(id, delay, start, background, job);
}

fn next_id() -> u64 {
    with_loop(|state| {
        state.last_id += 1;
        state.last_id
    })
}

/// `setTimeout(callback, delay)`: returns the timer's id.
pub fn set_timeout(
    delay: f64,
    callback: impl FnOnce() -> Result<(), Error> + Send + 'static,
) -> f64 {
    let id = next_id();
    arm(
        id,
        coerce_delay(delay),
        false,
        Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        }),
    );
    id as f64
}

pub fn set_refreshable_timeout<F>(delay: f64, callback: F) -> f64
where
    F: FnOnce() -> Result<(), Error> + Clone + Send + 'static,
{
    let id = next_id();
    let delay = coerce_delay(delay);
    let restart = move || -> Job {
        let callback = callback.clone();
        Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        })
    };
    arm(id, delay, false, restart());
    with_loop(|state| state.restart.insert(id, (delay, Box::new(restart))));
    id as f64
}

pub fn timer_refresh(handle: f64) -> f64 {
    let id = handle as u64;
    let pending = with_loop(|state| {
        for list in &mut state.lists {
            if let Some(index) = list.timers.iter().position(|timer| timer.id == id) {
                let timer = list.timers.remove(index)?;
                return Some((timer.timeout, timer.job));
            }
        }
        state
            .restart
            .get(&id)
            .map(|(delay, restart)| (*delay, restart()))
    });
    if let Some((delay, job)) = pending {
        arm(id, delay, !timer_has_ref(handle), job);
    }
    handle
}

/// A timer that does not keep the event loop running (Node.js's unref'd timers, such as
/// `AbortSignal.timeout`'s): it runs only while other work is left.
pub fn set_background_timeout(
    delay: f64,
    callback: impl FnOnce() -> Result<(), Error> + Send + 'static,
) {
    let id = next_id();
    arm(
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
/// milliseconds until it is cleared; returns its id. As in Node.js, the next run is
/// counted from the loop time before the callback ran and scheduled after it returns,
/// unless the callback cleared the interval.
pub fn set_interval<F>(delay: f64, callback: F) -> f64
where
    F: FnOnce() -> Result<(), Error> + Clone + Send + 'static,
{
    let id = next_id();
    with_loop(|state| state.intervals.push(id));
    let delay = coerce_delay(delay);
    insert(id, delay, now(), false, repeat(id, delay, callback));
    id as f64
}

fn repeat<F>(id: u64, delay: f64, callback: F) -> Job
where
    F: FnOnce() -> Result<(), Error> + Clone + Send + 'static,
{
    Box::new(move || {
        let start = now();
        if let Err(error) = callback.clone()() {
            uncaught(&error);
        }
        if with_loop(|state| state.intervals.contains(&id)) {
            insert(
                id,
                delay,
                start,
                !timer_has_ref(id as f64),
                repeat(id, delay, callback),
            );
        }
    })
}

/// `clearTimeout(id)` and `clearInterval(id)` (which clear either kind): removes the timer,
/// and its list once empty (Node.js's `unenroll`, which finds the list by the timer's
/// untruncated delay, so a list of a fractional delay stays until it is due); an id of no
/// pending timer does nothing.
pub fn clear_timer(id: f64) {
    with_loop(|state| {
        if id > 0.0 && id.fract() == 0.0 {
            state.restart.remove(&(id as u64));
        }
        state.intervals.retain(|&interval| interval as f64 != id);
        let found = state
            .lists
            .iter_mut()
            .enumerate()
            .find_map(|(index, list)| {
                let position = list.timers.iter().position(|timer| timer.id as f64 == id)?;
                let timer = list.timers.remove(position)?;
                Some((index, timer.timeout))
            });
        if let Some((index, timeout)) = found
            && state.lists[index].timers.is_empty()
            && timeout.fract() == 0.0
        {
            state.lists.remove(index);
        }
    });
}

/// `clearTimeout(handle)` of a handle that may be `undefined` or `null`.
pub fn clear_optional_timer(id: Option<f64>) {
    if let Some(id) = id {
        clear_timer(id);
    }
}

/// An async function's body, polled from the reaction job that resumes it. While it
/// waits, the cycle collector reaches it through the reaction of the promise it awaits
/// (see `promise_cycles.rs`).
struct Task {
    state: Mutex<TaskState>,
    /// Whether the task is in a candidate buffer.
    buffered: AtomicBool,
    /// Its number plus one in the running collection, 0 outside one.
    mark: ::core::sync::atomic::AtomicU32,
}

struct TaskState {
    future: Option<Pin<Box<dyn Future<Output = ()> + Send>>>,
    /// What the body holds that the cycle collector traces.
    frame: TaskFrame,
}

impl Wake for Task {
    fn wake(self: Arc<Self>) {
        Self::resume(&self);
    }
}

impl Task {
    fn resume(task: &Arc<Self>) {
        let waker = Waker::from(Arc::clone(task));
        // An async function resumes only while it waits, but a collection of another
        // thread may hold its state for a moment.
        let mut slot = lock(&task.state);
        enter_waiting(task, &waker);
        let ready = slot.future.as_mut().is_some_and(|future| {
            future
                .as_mut()
                .poll(&mut Context::from_waker(&waker))
                .is_ready()
        });
        leave_waiting();
        if ready {
            let done = TaskState {
                future: None,
                frame: Default::default(),
            };
            let finished = ::core::mem::replace(&mut *slot, done);
            drop(slot);
            drop(finished);
        }
    }

    fn start(future: impl Future<Output = ()> + Send + 'static) {
        Self::start_with(future, Default::default());
    }

    fn start_with(future: impl Future<Output = ()> + Send + 'static, frame: TaskFrame) {
        let task = Arc::new(Self {
            state: Mutex::new(TaskState {
                future: Some(Box::pin(future)),
                frame,
            }),
            buffered: AtomicBool::new(false),
            mark: ::core::sync::atomic::AtomicU32::new(0),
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
            let frames = task_frames(&waker);
            promise.subscribe_with(
                Box::new(move |settled| {
                    *lock(&outcome) = Some(settled);
                    waker.wake();
                }),
                frames,
            );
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

/// Node.js's `processTicksAndRejections`: writes pending warnings and runs the queued
/// `process.nextTick` callbacks (its next-tick queue), then every queued microtask, and
/// again while those queued more ticks; then ends the program if a promise rejected
/// meanwhile is still unhandled (Node.js's default `--unhandled-rejections=throw`).
/// With a shared job queue attached, that queue (another engine's next ticks and jobs) is
/// drained too, until all are empty.
fn run_microtasks() {
    loop {
        flush_warnings();
        while let Some(job) = with_loop(|state| state.ticks.pop_front()) {
            job();
        }
        while let Some(job) = next_microtask() {
            job();
        }
        let external = with_loop(|state| state.external.clone());
        if let Some(external) = external
            && let Err(error) = external.drain()
        {
            uncaught(&error);
        }
        if with_loop(|state| state.microtasks.is_empty() && state.ticks.is_empty()) {
            // What an 'unhandledRejection' listener queues runs now, as in Node.js.
            check_rejections();
            if with_loop(|state| state.microtasks.is_empty() && state.ticks.is_empty()) {
                break;
            }
        }
    }
}

/// Ends the program if a promise rejected so far is still unhandled.
fn check_rejections() {
    let rejected = with_loop(|state| ::core::mem::take(&mut state.rejected));
    for promise in rejected {
        if let Some(error) = promise.unhandled() {
            unhandled_rejection(&error);
        }
        promise.released();
    }
}

/// The list due first: the least expiry, then the least list id.
fn first_list(state: &EventLoop) -> Option<usize> {
    (0..state.lists.len()).min_by(|&a, &b| {
        let (a, b) = (&state.lists[a], &state.lists[b]);
        a.expiry.total_cmp(&b.expiry).then(a.id.cmp(&b.id))
    })
}

/// When the next list is due, if any.
fn next_expiry() -> Option<f64> {
    with_loop(|state| first_list(state).map(|index| state.lists[index].expiry))
}

/// Node.js's `processTimers(now)`: runs the lists due at `now`, in expiry order, with the
/// microtasks between them.
fn process_timers(now: f64) {
    let mut ran_list = false;
    loop {
        let due = with_loop(|state| {
            let index = first_list(state)?;
            let list = &state.lists[index];
            (list.expiry <= now).then_some((list.instance, list.msecs))
        });
        let Some((instance, msecs)) = due else {
            return;
        };
        if ran_list {
            run_microtasks();
        } else {
            ran_list = true;
        }
        list_on_timeout(instance, msecs, now);
    }
}

enum Next {
    Run(u64),
    Wait,
    Done,
}

/// Node.js's `listOnTimeout(list, now)`: runs the list's timers that are due at `now`, in
/// the order they were set, with the microtasks between them; a list with later timers
/// waits again (with a new id), an empty one goes.
fn list_on_timeout(instance: u64, msecs: f64, now: f64) {
    let mut ran_timer = false;
    loop {
        let next = with_loop(|state| {
            let Some(index) = state
                .lists
                .iter()
                .position(|list| list.instance == instance)
            else {
                return Next::Done;
            };
            let Some(timer) = state.lists[index].timers.front() else {
                state.lists.remove(index);
                return Next::Done;
            };
            let start = timer.start;
            if now - start < msecs {
                state.list_id += 1;
                let list = &mut state.lists[index];
                list.expiry = (start + msecs).max(now + 1.0);
                list.id = state.list_id;
                return Next::Wait;
            }
            Next::Run(timer.id)
        });
        let Next::Run(id) = next else {
            return;
        };
        // Node picks the due timer before draining ticks. Clearing it cancels
        // this callback, but refreshing the selected timer still runs it now.
        if ran_timer {
            run_microtasks();
        }
        let job = with_loop(|state| {
            let list = state
                .lists
                .iter_mut()
                .find(|list| list.instance == instance)?;
            let index = list.timers.iter().position(|timer| timer.id == id)?;
            list.timers.remove(index).map(|timer| timer.job)
        });
        if let Some(job) = job {
            ran_timer = true;
            job();
        }
    }
}

/// The job completing the oldest host operation, once it has finished.
fn next_host_task() -> Option<Job> {
    let slot = with_loop(|state| state.host.pop_front())?;
    Some(slot.take())
}

/// The oldest host operation that has not completed yet.
fn oldest_host() -> Option<Arc<HostSlot>> {
    with_loop(|state| state.host.front().cloned())
}

/// Whether a timer that keeps the loop running is left (Node.js's timer reference count).
fn refed_timers() -> bool {
    with_loop(|state| {
        state
            .lists
            .iter()
            .any(|list| list.timers.iter().any(|timer| !timer.background))
    })
}

/// Node.js's check phase: runs the immediates set so far, in order, with the microtasks
/// after each. Returns whether any ran.
fn run_immediates() -> bool {
    let immediates: Vec<u64> =
        with_loop(|state| state.immediates.iter().map(|(id, _)| *id).collect());
    for &id in &immediates {
        let job = with_loop(|state| {
            let index = state
                .immediates
                .iter()
                .position(|(other, _)| *other == id)?;
            state.immediates.remove(index).map(|(_, job)| job)
        });
        if let Some(job) = job {
            job();
            run_microtasks();
        }
    }
    !immediates.is_empty()
}

struct Running;

impl Drop for Running {
    fn drop(&mut self) {
        end_run();
    }
}

/// Ends a run on this thread. The timers and immediates that did not keep it running
/// (unref'd ones) stay for the next run, as they would in a Node.js process that goes on,
/// and so do the ids handed out and the clock, which handles kept by the program refer to.
fn end_run() {
    #[cfg(not(target_arch = "wasm32"))]
    let failed = ::std::thread::panicking();
    #[cfg(target_arch = "wasm32")]
    let failed = false;
    let ended = with_loop(|state| {
        let ended = ::core::mem::take(state);
        if failed || HALTED.get() {
            return ended;
        }
        let mut ended = ended;
        let kept = EventLoop {
            lists: ::core::mem::take(&mut ended.lists),
            list_id: ended.list_id,
            list_instance: ended.list_instance,
            origin: ended.origin,
            virtual_now: ended.virtual_now,
            last_id: ended.last_id,
            intervals: ::core::mem::take(&mut ended.intervals),
            unrefed: ::core::mem::take(&mut ended.unrefed),
            restart: ::core::mem::take(&mut ended.restart),
            immediates: ::core::mem::take(&mut ended.immediates),
            ..EventLoop::default()
        };
        *state = kept;
        ended
    });
    // (Dropped outside the borrow: what a job holds may use the loop.)
    drop(ended);
}

/// Starts a run on this thread.
fn begin() {
    assert!(
        !PROCESS_EVENTS.get().is_some_and(|events| (events.ended)()),
        "a run after the process's 'exit': a program that listens for 'beforeExit' or 'exit' runs one entry export"
    );
    HALTED.set(false);
    EVALUATING.set(false);
    with_loop(|state| {
        assert!(!state.running, "__tsr_async::run cannot be nested");
        state.running = true;
        state.origin.get_or_insert_with(origin_now);
    });
}

/// What the loop does once the work that is ready has run (see `run_ready`).
enum Step {
    /// Nothing that keeps the loop running is left.
    Exit,
    /// The loop waits for the oldest unfinished host operation or the next timer list.
    Wait(Option<Arc<HostSlot>>, Option<f64>),
    /// The loop gives the host a turn (a run's promise settled, so its caller can see it):
    /// on `wasm32` it goes on in a new host task, elsewhere a nested run is over.
    Yield,
}

/// Whether the loop should give the host a turn (see `Step::Yield`; on other targets, when
/// a nested run is over).
#[cfg(not(target_arch = "wasm32"))]
fn yield_requested() -> bool {
    SETTLED.get()
}

#[cfg(not(target_arch = "wasm32"))]
::std::thread_local! {
    /// The promise a nested run waits for has settled (see `run_nested`).
    static SETTLED: Cell<bool> = const { Cell::new(false) };
}

#[cfg(target_arch = "wasm32")]
fn yield_requested() -> bool {
    PUMP.with(|cell| cell.borrow().yielding)
}

/// Runs turns of the loop until nothing that keeps it running is left, or until it has to
/// wait for a timer or a host completion.
///
/// Each turn runs the timers due (Node.js's timers phase), then the host tasks whose
/// operations have finished, in the order they started (its poll phase), then the
/// immediates (its check phase, after which the turn starts again). On the virtual clock
/// only host operations are waited for: with none, the clock moves to the next timer. Out
/// of work, an attached engine gets Node.js's 'beforeExit' (which may queue more) and
/// 'exit'.
fn run_ready() -> Step {
    loop {
        if yield_requested() {
            return Step::Yield;
        }
        if !alive() {
            // (A module that still waits has 'beforeExit' before the process ends.)
            if HALTED.get() || LOADING.get() && !EVALUATING.get() {
                return Step::Exit;
            }
            // Out of work: Node.js's 'beforeExit', which may queue more, then 'exit'.
            let external = with_loop(|state| state.external.clone());
            let events = PROCESS_EVENTS.get();
            if let Some(external) = &external {
                if let Err(error) = external.before_exit() {
                    uncaught(&error);
                }
                run_microtasks();
                if alive() {
                    continue;
                }
            }
            if let Some(events) = events {
                if let Err(error) = (events.before_exit)() {
                    uncaught(&error);
                }
                run_microtasks();
                if alive() {
                    continue;
                }
            }
            if EVALUATING.get() {
                return Step::Exit;
            }
            if let Some(external) = &external
                && let Err(error) = external.exit()
            {
                uncaught(&error);
            }
            emit_exit();
            return Step::Exit;
        }
        // Timers phase.
        let now = now();
        if next_expiry().is_some_and(|expiry| expiry <= now) {
            process_timers(now);
            run_microtasks();
            if !alive() || yield_requested() {
                continue;
            }
        }
        // Poll phase: host operations that have finished, in the order they started.
        with_loop(|state| state.polling = true);
        while oldest_host().is_some_and(|slot| slot.finished()) {
            if let Some(job) = next_host_task() {
                job();
                run_microtasks();
            }
            if yield_requested() {
                break;
            }
        }
        with_loop(|state| state.polling = false);
        if yield_requested() {
            continue;
        }
        // Check phase: the immediates set so far, each followed by the microtasks it
        // queued; then the loop goes round again without waiting.
        if run_immediates() {
            continue;
        }
        if !alive() {
            continue;
        }
        let host = oldest_host();
        let expiry = next_expiry();
        if virtual_clock() {
            if host.is_some() {
                return Step::Wait(host, None);
            }
            if let Some(expiry) = expiry {
                with_loop(|state| {
                    if expiry > state.virtual_now {
                        *lock(&SKIPPED) += expiry - state.virtual_now;
                        state.virtual_now = expiry;
                    }
                });
            }
            continue;
        }
        return Step::Wait(host, expiry);
    }
}

/// Runs every microtask, timer, host task and immediate until nothing that keeps the loop
/// running is left, sleeping until the next timer or host completion whenever it has to
/// wait.
#[cfg(not(target_arch = "wasm32"))]
fn drive() {
    run_microtasks();
    loop {
        let (host, expiry) = match run_ready() {
            Step::Exit | Step::Yield => break,
            Step::Wait(host, expiry) => (host, expiry),
        };
        let deadline = expiry.map(|expiry| {
            let origin = with_loop(|state| state.origin).unwrap_or_else(Instant::now);
            origin + Duration::from_millis(expiry.max(0.0) as u64)
        });
        match (host, deadline) {
            (Some(slot), Some(deadline)) => slot.wait_until(deadline),
            (Some(slot), None) => slot.take_wait(),
            (None, Some(deadline)) => {
                if let Some(left) = deadline.checked_duration_since(Instant::now()) {
                    ::std::thread::sleep(left);
                }
            }
            (None, None) => {}
        }
    }
}

/// On `wasm32` the loop cannot block its thread (a browser's main thread never may): a
/// synchronous run does the work that is ready, and fails if it would have to wait.
#[cfg(target_arch = "wasm32")]
fn drive() {
    run_microtasks();
    if !matches!(run_ready(), Step::Exit) {
        ::std::panic!(
            "a synchronous run left timers or host operations pending, which wasm32 cannot wait for; return a promise instead"
        );
    }
}

/// Whether the loop has work that keeps it running (Node.js's `uv_loop_alive`): a host
/// operation, an immediate or a timer that is not unref'd.
fn alive() -> bool {
    with_loop(|state| {
        !state.host.is_empty()
            || state
                .immediates
                .iter()
                .any(|(id, _)| !state.unrefed.contains(id))
    }) || refed_timers()
}

/// Runs a synchronous export that may start asynchronous work: when no run is in progress,
/// `body` runs in one, and every job and timer it leads to runs before this returns, as
/// Node.js runs them before it exits. Inside a run (a call the program or a Rust callback
/// makes), `body` just runs, and what it starts is the running loop's.
///
/// On `wasm32` the loop cannot wait: the work that is ready runs, and this returns while
/// the host's event loop runs the timers and host operations left.
///
/// # Panics
///
/// As `run` does.
pub fn run_sync<T>(body: impl FnOnce() -> T) -> T {
    run_sync_in(Entry::Task, body)
}

::std::thread_local! {
    /// Whether the run is of module code whose exports are used after it: when it is out
    /// of work the process goes on, so 'beforeExit' and 'exit' wait for the end of the
    /// export's run.
    static LOADING: ::core::cell::Cell<bool> = const { ::core::cell::Cell::new(false) };
}

/// A run of module code that cannot throw, of a program with exports.
pub fn loading<T>(run: impl FnOnce() -> T) -> T {
    LOADING.set(true);
    let result = run();
    LOADING.set(false);
    result
}

/// `run_sync` for an entry of the given kind (see `Entry`).
///
/// # Panics
///
/// As `run` does.
pub fn run_sync_in<T>(entry: Entry, body: impl FnOnce() -> T) -> T {
    #[cfg(target_arch = "wasm32")]
    {
        enter_run(entry, body)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if running() {
            return body();
        }
        begin();
        let _running = Running;
        let value = body();
        drive_entry(entry);
        value
    }
}

/// How Node.js runs the entry module's code, which decides when `process.nextTick`
/// callbacks queued by it run.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Entry {
    /// A CommonJS module: its code runs as a task, so its ticks run before any promise job.
    Task,
    /// An ES module: its evaluation is a promise job, so the promise jobs it queues (and
    /// those they queue) run before its ticks.
    PromiseJob,
}

/// `drive` after the entry's code ran: for an ES module, the promise jobs it queued run
/// first, then its ticks (Node.js drains V8's queue after a module's evaluation, before
/// its own tick queue).
fn drive_entry(entry: Entry) {
    if entry == Entry::PromiseJob {
        while let Some(job) = next_microtask() {
            job();
        }
    }
    drive();
}

/// Runs a program to completion: `start` (which calls an async function), then every
/// microtask, timer, host task and immediate (see `drive`), as Node.js does before it
/// exits. Returns how the promise `start` made settled; a rejection is the host's to
/// handle.
///
/// # Panics
///
/// When called by a Rust callback of a run in progress whose own work the promise waits
/// for (see `run_nested`). A promise that never settles ends the process with status 13, as
/// a top-level `await` of it does in Node.js; an unhandled rejection or an uncaught
/// exception in a callback ends it too (see `uncaught`).
pub fn run<T: Clone + Send + 'static>(start: impl FnOnce() -> Promise<T>) -> Result<T, Error> {
    run_in(Entry::Task, start)
}

/// `run` for an entry of the given kind (see `Entry`).
///
/// # Panics
///
/// As `run` does.
pub fn run_in<T: Clone + Send + 'static>(
    entry: Entry,
    start: impl FnOnce() -> Promise<T>,
) -> Result<T, Error> {
    #[cfg(not(target_arch = "wasm32"))]
    if running() {
        return run_nested(start);
    }
    begin();
    let _running = Running;
    let promise = start();
    promise.mark_handled();
    if promise.outcome().is_none() {
        EVALUATING.set(true);
        promise.observe(|_| EVALUATING.set(false));
    }
    drive_entry(entry);
    match promise.outcome() {
        Some(outcome) => outcome,
        None => unsettled_exit(PROCESS),
    }
}

/// The program's `process` (see `ModuleProcess`).
const PROCESS: ModuleProcess = ModuleProcess::NONE;

/// `run` inside a run: a Rust function the program calls back calls an exported async
/// function and wants its result, which JavaScript code could not wait for. The loop runs
/// until the promise settles; what is left goes on in the run in progress.
///
/// # Panics
///
/// When the loop runs out of work first: only the code that called back could settle the
/// promise. And in a program with interop packages, whose engine is in the middle of a call.
#[cfg(not(target_arch = "wasm32"))]
fn run_nested<T: Clone + Send + 'static>(
    start: impl FnOnce() -> Promise<T>,
) -> Result<T, Error> {
    assert!(!attached(), "__tsr_async::run cannot be nested");
    let promise = start();
    promise.mark_handled();
    if promise.outcome().is_none() {
        // (The process goes on after it: no 'beforeExit' or 'exit' yet.)
        let loading = LOADING.replace(true);
        let evaluating = EVALUATING.replace(false);
        let polling = with_loop(|state| state.polling);
        let settled = SETTLED.replace(false);
        promise.observe(|_| SETTLED.set(true));
        drive();
        SETTLED.set(settled);
        with_loop(|state| state.polling = polling);
        EVALUATING.set(evaluating);
        LOADING.set(loading);
    }
    promise.outcome().expect(
        "an exported async function called inside another export waits for work only that export can do once the call has returned",
    )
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
    run_result_in(Entry::Task, start)
}

/// `run_result` for an entry of the given kind (see `Entry`).
///
/// # Panics
///
/// As `run` does.
pub fn run_result_in<T: Clone + Send + 'static>(
    entry: Entry,
    start: impl FnOnce() -> Result<Promise<T>, Error>,
) -> Result<T, Error> {
    run_in(entry, || start().unwrap_or_else(Promise::rejected))
}

/// The event loop of a `wasm32` thread, which cannot block: `pump` runs the work that is
/// ready, and a host timer or a host completion schedules the next `pump` while the host's
/// own event loop runs (a browser renders, other events fire).
#[cfg(target_arch = "wasm32")]
#[derive(Default)]
struct Pump {
    /// A `pump` is running (a completion during it schedules another).
    running: bool,
    /// The host timer of the next `pump`, and the loop time it is for (`None`: at once).
    timer: Option<(Option<f64>, super::__tsr_js::Timeout)>,
    /// A run's promise settled: the loop gives the host a turn at the next phase.
    yielding: bool,
    /// The timer whose callback is the running `pump`, dropped once it has returned.
    spent: Option<super::__tsr_js::Timeout>,
}

#[cfg(target_arch = "wasm32")]
::std::thread_local! {
    static PUMP: RefCell<Pump> = RefCell::new(Pump::default());
}

/// Schedules a `pump` at loop time `at` (or at once), unless one is due no later.
#[cfg(target_arch = "wasm32")]
fn schedule(at: Option<f64>) {
    PUMP.with(|cell| {
        let mut state = cell.borrow_mut();
        // Not inside its own callback any more (a pump schedules only after it ran).
        if !state.running {
            state.spent = None;
        }
        if let Some((due, _)) = &state.timer {
            let sooner = match (at, due) {
                (_, None) => false,
                (None, Some(_)) => true,
                (Some(at), Some(due)) => at < *due,
            };
            if !sooner {
                return;
            }
        }
        if let Some((_, timer)) = state.timer.take() {
            timer.cancel();
        }
        let delay = at.map_or(0.0, |at| (at - now()).max(0.0));
        state.timer = Some((at, super::__tsr_js::set_timeout(delay, pump)));
    });
}

/// A host operation finished: its task runs in the next `pump`.
#[cfg(target_arch = "wasm32")]
fn wake_runs() {
    if running() {
        schedule(None);
    }
}

/// Runs the work that is ready (see `run_ready`), then schedules the next `pump` for the
/// next timer list, or waits for a host completion; out of work, the loop ends and the
/// runs waiting for it wake.
#[cfg(target_arch = "wasm32")]
fn pump() {
    let nested = PUMP.with(|cell| {
        let mut pump = cell.borrow_mut();
        pump.spent = pump.timer.take().map(|(_, timer)| timer);
        ::core::mem::replace(&mut pump.running, true)
    });
    if nested || !running() {
        return;
    }
    run_microtasks();
    let step = run_ready();
    PUMP.with(|cell| {
        let mut pump = cell.borrow_mut();
        pump.running = false;
        if let Step::Exit = step
            && let Some((_, timer)) = pump.timer.take()
        {
            timer.cancel();
        }
    });
    match step {
        Step::Exit => {
            end_run();
        }
        // A completion during the run already scheduled the next pump.
        Step::Yield => {
            PUMP.with(|cell| cell.borrow_mut().yielding = false);
            schedule(None);
        }
        Step::Wait(host, expiry) => {
            if host.as_ref().is_some_and(|slot| slot.finished()) {
                schedule(None);
            } else if let Some(expiry) = expiry {
                schedule(Some(expiry));
            }
        }
    }
}

/// `run` on `wasm32`, where the loop cannot block: a future of how the promise `start`
/// made settled, ready as soon as it settles (as a JavaScript caller sees it); the loop
/// goes on with the timers and host operations left, as Node.js's does. It runs at once
/// up to its first wait, as `run` does. A run started while the loop runs joins it.
///
/// # Panics
///
/// As `run_sync` does. The future of a promise that never settles is never ready.
#[cfg(target_arch = "wasm32")]
pub fn run_future_in<T: Clone + Send + 'static>(
    entry: Entry,
    start: impl FnOnce() -> Promise<T>,
) -> Run<T> {
    let promise = enter_run(entry, || {
        let promise = start();
        promise.mark_handled();
        promise
    });
    Run {
        promise,
        watching: false,
    }
}

#[cfg(target_arch = "wasm32")]
::std::thread_local! {
    /// Code of the program the host called is running: a call it makes back joins it.
    static ENTERED: Cell<bool> = const { Cell::new(false) };
}

/// Calls `body` as the host's call into the program, then runs the work that is ready; the
/// host's event loop runs the rest (see `pump`). A call made while code of the program runs
/// only runs `body`, and one made while the loop waits joins it.
#[cfg(target_arch = "wasm32")]
fn enter_run<T>(entry: Entry, body: impl FnOnce() -> T) -> T {
    if ENTERED.get() || PUMP.with(|cell| cell.borrow().running) {
        return body();
    }
    let first = !running();
    if first {
        begin();
    }
    ENTERED.set(true);
    let value = body();
    ENTERED.set(false);
    if first && entry == Entry::PromiseJob {
        while let Some(job) = next_microtask() {
            job();
        }
    }
    pump();
    value
}

/// `run_result` on `wasm32` (see `run_future_in`).
#[cfg(target_arch = "wasm32")]
pub fn run_result_future_in<T: Clone + Send + 'static>(
    entry: Entry,
    start: impl FnOnce() -> Result<Promise<T>, Error>,
) -> Run<T> {
    run_future_in(entry, || start().unwrap_or_else(Promise::rejected))
}

/// A run in progress on `wasm32` (see `run_future_in`).
#[cfg(target_arch = "wasm32")]
pub struct Run<T> {
    promise: Promise<T>,
    /// Its promise wakes this future.
    watching: bool,
}

#[cfg(target_arch = "wasm32")]
impl<T> Unpin for Run<T> {}

#[cfg(target_arch = "wasm32")]
impl<T: Clone + Send + 'static> Future for Run<T> {
    type Output = Result<T, Error>;

    fn poll(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        if let Some(outcome) = self.promise.outcome() {
            return Poll::Ready(outcome);
        }
        if !self.watching {
            self.watching = true;
            let waker = context.waker().clone();
            self.promise.observe(move |_| {
                PUMP.with(|cell| cell.borrow_mut().yielding = true);
                waker.wake();
            });
        }
        Poll::Pending
    }
}
