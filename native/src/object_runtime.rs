/// Class instances, embedded in generated code that uses them (see docs/language/classes.md).
///
/// An object has JavaScript reference identity behind an `Arc<RwLock<..>>` handle. Copies of a
/// handle alias one object. A lock is held only inside `with` / `with_mut`, for a field read,
/// write or in-place change, never across a call.
///
/// Reference counting frees an object when its last handle goes away. Objects that can be part
/// of a reference cycle (their hierarchy's fields can lead back to the hierarchy: `CYCLIC`) are
/// also reclaimed by a synchronous trial-deletion collector in the style of Bacon and Rajan:
///
/// - Dropping a handle that is not the object's last makes the object a candidate root of a
///   garbage cycle; it is buffered once (a weak reference in a buffer of the current thread).
/// - Creating an object of a cyclic class runs a collection once the buffer holds `threshold`
///   candidates (at least `MIN_THRESHOLD`, otherwise the previous visit count plus its
///   survivors, to avoid repeatedly scanning a growing live graph). One collection runs
///   at a time across threads.
/// - A collection numbers and write-locks objects as it reaches them through traced fields,
///   counting the references among them. An object already locked by anyone is treated as
///   alive and its references are external. An object is alive when its handle count exceeds
///   the internal count (a local, a static or an untraced value holds a handle) or an alive object
///   reaches it. The rest is garbage: nothing outside reaches it, and while its locks are held
///   nothing can obtain a handle to it. Its values are dropped under the locks, which drops the
///   handles among them, and the objects are freed when the collection lets go of them.
///
/// JavaScript has no finalizers here, so when a cycle is reclaimed is unobservable; a
/// collection only frees objects the program can no longer reach.
pub mod __tsr_object {
    #![allow(dead_code)]

    use ::std::cell::{Cell, OnceCell, RefCell};
    use ::std::sync::atomic::{AtomicBool, Ordering};
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock, RwLockWriteGuard, TryLockError, Weak};
    use ::std::vec::Vec;

    /// The object type of one class hierarchy (the enum of its concrete classes).
    pub trait Object: 'static {
        /// Whether an object of this type can be part of a reference cycle.
        const CYCLIC: bool = false;

        /// Passes every handle held by a field that can lead back to this hierarchy.
        fn trace(&self, _tracer: &mut Tracer) {}
    }

    /// Number newly reached objects and record each edge while its source stays locked.
    pub struct Tracer {
        incoming: Vec<u32>,
        found: Vec<Arc<dyn Erased>>,
        edges: Vec<u32>,
    }

    impl Tracer {
        fn visit<T: Object>(&mut self, node: &Arc<Node<T>>) {
            let mut mark = node.mark.load(Ordering::Relaxed);
            if mark == 0 {
                self.incoming.push(0);
                mark = self.incoming.len() as u32;
                node.mark.store(mark, Ordering::Relaxed);
                self.found.push(node.clone());
            }
            self.incoming[mark as usize - 1] += 1;
            self.edges.push(mark - 1);
        }

        /// Passes a node of another runtime (a promise, see `__tsr_async`) to the collection.
        pub fn visit_erased(&mut self, node: &Arc<dyn Erased>) {
            let mut mark = node.mark();
            if mark == 0 {
                self.incoming.push(0);
                mark = self.incoming.len() as u32;
                node.number(mark);
                self.found.push(node.clone());
            }
            self.incoming[mark as usize - 1] += 1;
            self.edges.push(mark - 1);
        }
    }

    struct Node<T> {
        /// Whether the object is in a candidate buffer.
        buffered: AtomicBool,
        /// Its number plus one in the running collection's subgraph, 0 outside one (written
        /// only by the collection holding `COLLECTING`).
        mark: ::std::sync::atomic::AtomicU32,
        /// `None` once a collection has reclaimed the object (nothing can read it then).
        value: RwLock<Option<T>>,
    }

    #[cfg(debug_assertions)]
    static LIVE: ::std::sync::atomic::AtomicUsize = ::std::sync::atomic::AtomicUsize::new(0);

    /// The number of objects not yet freed (debug builds only).
    #[cfg(debug_assertions)]
    pub fn live_objects() -> usize {
        LIVE.load(Ordering::SeqCst)
    }

    impl<T> Drop for Node<T> {
        fn drop(&mut self) {
            #[cfg(debug_assertions)]
            LIVE.fetch_sub(1, Ordering::SeqCst);
        }
    }

    pub struct Handle<T: Object>(Arc<Node<T>>);

    /// The key a value `JSON.stringify` writes is reached by.
    #[derive(Clone, Default)]
    pub enum JsonKey {
        #[default]
        Root,
        Index(usize),
        Property(::std::borrow::Cow<'static, str>),
    }

    impl JsonKey {
        fn describe(&self) -> ::std::string::String {
            match self {
                Self::Index(index) => ::std::format!("index {index}"),
                Self::Property(key) if !key.is_empty() => ::std::format!("property '{key}'"),
                _ => "<anonymous>".into(),
            }
        }
    }

    /// The arrays and objects `JSON.stringify` is writing (how each was reached, its identity
    /// and its constructor), the key of the value written next, and the failure of the call.
    #[derive(Default)]
    struct JsonState {
        open: ::std::vec::Vec<(JsonKey, usize, &'static str)>,
        key: JsonKey,
        failure: ::core::option::Option<::std::string::String>,
    }

    ::std::thread_local! {
        static JSON: ::std::cell::RefCell<JsonState> = ::std::cell::RefCell::default();
    }

    /// The key of the value written next.
    pub fn json_key(key: JsonKey) {
        JSON.with(|state| state.borrow_mut().key = key);
    }

    /// V8's message when the value written held a circular structure.
    pub fn json_failure() -> ::core::option::Option<::std::vec::Vec<u16>> {
        JSON.with(|state| state.borrow_mut().failure.take())
            .map(|message| message.encode_utf16().collect())
    }

    /// An array or object `JSON.stringify` is writing: one met again (by its address; 0 for a
    /// value without identity) closes a circular structure, and is not written.
    pub struct JsonOpen;

    impl JsonOpen {
        pub fn new(address: usize, constructor: &'static str) -> ::core::option::Option<Self> {
            JSON.with(|state| {
                let state = &mut *state.borrow_mut();
                let key = ::std::mem::take(&mut state.key);
                if state.failure.is_some() {
                    return ::core::option::Option::None;
                }
                let start = state.open.iter().position(|entry| address != 0 && entry.1 == address);
                let ::core::option::Option::Some(start) = start else {
                    state.open.push((key, address, constructor));
                    return ::core::option::Option::Some(Self);
                };
                let line = |entry: &(JsonKey, usize, &'static str)| {
                    ::std::format!(
                        "\n    |     {} -> object with constructor '{}'",
                        entry.0.describe(),
                        entry.2
                    )
                };
                let mut message = ::std::format!(
                    "Converting circular structure to JSON\n    --> starting at object with constructor '{}'",
                    state.open[start].2
                );
                let middle = &state.open[start + 1..];
                if middle.len() > 3 {
                    message.extend(middle[..2].iter().map(line));
                    message.push_str("\n    |     ...");
                    message.push_str(&line(&middle[middle.len() - 1]));
                } else {
                    message.extend(middle.iter().map(line));
                }
                message.push_str(&::std::format!("\n    --- {} closes the circle", key.describe()));
                state.failure = ::core::option::Option::Some(message);
                ::core::option::Option::None
            })
        }
    }

    impl Drop for JsonOpen {
        fn drop(&mut self) {
            JSON.with(|state| state.borrow_mut().open.pop());
        }
    }

    /// Passes an operand evaluated before a lock is taken into the read made under it.
    pub fn operand<A, R>(value: A, read: impl FnOnce(A) -> R) -> R {
        read(value)
    }

    #[cold]
    #[inline(never)]
    fn reclaimed() -> ! {
        ::core::panic!("an object reclaimed as unreachable was used")
    }

    impl<T: Object> Handle<T> {
        pub fn new(value: T) -> Self {
            if T::CYCLIC {
                poll();
            }
            #[cfg(debug_assertions)]
            LIVE.fetch_add(1, Ordering::SeqCst);
            Self(Arc::new(Node {
                buffered: AtomicBool::new(false),
                mark: ::std::sync::atomic::AtomicU32::new(0),
                value: RwLock::new(Some(value)),
            }))
        }

        /// Reads the object under a shared lock released when `read` returns.
        #[inline]
        pub fn with<R>(&self, read: impl FnOnce(&T) -> R) -> R {
            let guard = self.0.value.read().unwrap_or_else(PoisonError::into_inner);
            match &*guard {
                Some(value) => read(value),
                None => reclaimed(),
            }
        }

        /// Changes the object under an exclusive lock released when `write` returns.
        #[inline]
        pub fn with_mut<R>(&self, write: impl FnOnce(&mut T) -> R) -> R {
            let mut guard = self.0.value.write().unwrap_or_else(PoisonError::into_inner);
            match &mut *guard {
                Some(value) => write(value),
                None => reclaimed(),
            }
        }

        /// JavaScript `===` on objects: the same object.
        #[inline]
        pub fn same(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }

        /// Passes this handle to a collection tracing the object holding it.
        pub fn trace(&self, tracer: &mut Tracer) {
            tracer.visit(&self.0);
        }

        /// A reference that does not keep the object alive (see `Env`; `WeakMap` keys and
        /// `WeakRef` targets).
        pub fn downgrade(&self) -> WeakHandle<T> {
            WeakHandle(Arc::downgrade(&self.0))
        }

        /// The object's identity: its address, which no other object takes while a handle or
        /// a weak handle to it exists (a reclaimed object's node stays allocated until then).
        pub fn address(&self) -> usize {
            Arc::as_ptr(&self.0).addr()
        }

        /// Another handle to this object, of no particular class (see `Env`).
        pub fn env(&self) -> Env
        where
            T: Send + Sync,
        {
            Env(Some(self.0.clone()))
        }
    }

    /// The handle a closure keeps to its environment (the object holding the values it
    /// captured): owned function values hold the environment (`Env`), so the collector traces
    /// it through them, and the closure reads it through this weak reference while called.
    pub struct WeakHandle<T: Object>(Weak<Node<T>>);

    impl<T: Object> WeakHandle<T> {
        /// Reads the object under a shared lock released when `read` returns. A function
        /// value holding the environment is being called, so the environment is alive.
        #[inline]
        pub fn with<R>(&self, read: impl FnOnce(&T) -> R) -> R {
            let node = self.0.upgrade().unwrap_or_else(|| reclaimed());
            let guard = node.value.read().unwrap_or_else(PoisonError::into_inner);
            match &*guard {
                Some(value) => read(value),
                None => reclaimed(),
            }
        }

        /// The object while it is alive: neither freed with its last handle nor reclaimed by a
        /// collection. A collection reclaiming it holds its lock, so this waits for the
        /// collection to finish and then finds it gone; a handle made before a collection
        /// counts as one held from outside, which keeps the object alive.
        pub fn upgrade(&self) -> Option<Handle<T>> {
            let node = self.0.upgrade()?;
            let reclaimed = node.value.read().unwrap_or_else(PoisonError::into_inner).is_none();
            if reclaimed { None } else { Some(Handle(node)) }
        }

        /// Whether the object is still alive, without making a handle (an object a collection
        /// has locked counts as alive until the collection decides).
        pub fn alive(&self) -> bool {
            let Some(node) = self.0.upgrade() else {
                return false;
            };
            match node.value.try_read() {
                Ok(guard) => guard.is_some(),
                Err(TryLockError::Poisoned(guard)) => guard.into_inner().is_some(),
                Err(TryLockError::WouldBlock) => true,
            }
        }
    }

    /// The environment an owned function value holds (`None` for a closure capturing no
    /// object): one handle, of any class.
    #[derive(Default)]
    pub struct Env(Option<Arc<dyn Erased + Send + Sync>>);

    // @weak-env
    /// The environment a closure that refers to itself finds its function value's in (see
    /// `__tsr_func`'s slot): weak, so the closure does not keep it alive.
    pub struct WeakEnv(Option<Weak<dyn Erased + Send + Sync>>);

    impl WeakEnv {
        /// The environment, while the closure reading itself is called (so it is alive).
        pub fn upgrade(&self) -> Env {
            Env(self.0.as_ref().and_then(Weak::upgrade))
        }
    }

    impl Env {
        pub fn downgrade(&self) -> WeakEnv {
            WeakEnv(self.0.as_ref().map(Arc::downgrade))
        }
    }
    // @weak-env-end

    impl Env {
        pub fn trace(&self, tracer: &mut Tracer) {
            if let Some(node) = &self.0 {
                let node: Arc<dyn Erased> = node.clone();
                tracer.visit_erased(&node);
            }
        }
    }

    impl Clone for Env {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    impl Drop for Env {
        fn drop(&mut self) {
            // As for `Handle`: the environment may now only be held by a garbage cycle.
            if let Some(node) = &self.0
                && Arc::strong_count(node) > 1
                && node.buffer_once()
            {
                let node: Arc<dyn Erased> = node.clone();
                buffer(Arc::downgrade(&node));
            }
        }
    }

    impl<T: Object> Clone for Handle<T> {
        #[inline]
        fn clone(&self) -> Self {
            Self(Arc::clone(&self.0))
        }
    }

    impl<T: Object> Drop for Handle<T> {
        #[inline]
        fn drop(&mut self) {
            // Another handle remains: the object may now only be held by a garbage cycle.
            if T::CYCLIC
                && Arc::strong_count(&self.0) > 1
                && !self.0.buffered.load(Ordering::Relaxed)
                && !self.0.buffered.swap(true, Ordering::Relaxed)
            {
                let weak: Weak<Node<T>> = Arc::downgrade(&self.0);
                buffer(weak);
            }
        }
    }

    impl<T: Object> PartialEq for Handle<T> {
        fn eq(&self, other: &Self) -> bool {
            self.same(other)
        }
    }

    impl<T: Object> Eq for Handle<T> {}

    impl<T: Object> ::core::fmt::Debug for Handle<T> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            write!(f, "[object {:p}]", Arc::as_ptr(&self.0))
        }
    }

    /// The object a shared cell is (see `Shared`): it holds one value.
    pub trait Holds: Object + Send + Sync {
        type Value: Clone;
        fn wrap(value: Self::Value) -> Self;
        fn value(&self) -> &Self::Value;
        fn value_mut(&mut self) -> &mut Self::Value;
    }

    /// A local shared by a function and the closures capturing it, when its value can hold
    /// objects on a cycle through function values: an object, so the collector traces it.
    pub struct Shared<O: Holds>(Handle<O>);

    impl<O: Holds> Shared<O> {
        pub fn new(value: O::Value) -> Self {
            Self(Handle::new(O::wrap(value)))
        }

        pub fn get(&self) -> O::Value {
            self.0.with(|object| object.value().clone())
        }

        pub fn set(&self, value: O::Value) {
            let old = self.0.with_mut(|object| ::core::mem::replace(object.value_mut(), value));
            drop(old);
        }

        pub fn trace(&self, tracer: &mut Tracer) {
            self.0.trace(tracer);
        }
    }

    impl<O: Holds> Clone for Shared<O> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    impl<O: Holds> PartialEq for Shared<O> {
        fn eq(&self, other: &Self) -> bool {
            self.0.same(&other.0)
        }
    }

    impl<O: Holds> ::core::fmt::Debug for Shared<O> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Cell")
        }
    }

    /// What a suspended computation keeps that the collector can trace: the values it
    /// captured (see `Frame`).
    pub trait Traced: Send + Sync {
        fn trace(&self, tracer: &mut Tracer);
    }

    struct FrameBox<S> {
        value: S,
        trace: fn(&S, &mut Tracer),
        /// The locals the body moved out of its future while it is suspended (see `spill`).
        spilled: Mutex<Option<Arc<dyn Traced>>>,
        /// The locals nested functions borrow, which the body keeps in cells (see `local`).
        locals: Mutex<Vec<Weak<dyn Traced>>>,
    }

    impl<S: Send + Sync> Traced for FrameBox<S> {
        fn trace(&self, tracer: &mut Tracer) {
            (self.trace)(&self.value, tracer);
            // A busy lock: the body is moving its locals; they count as held from outside.
            if let Ok(spilled) = self.spilled.try_lock()
                && let Some(spilled) = &*spilled
            {
                spilled.trace(tracer);
            }
            if let Ok(locals) = self.locals.try_lock() {
                for local in locals.iter() {
                    // Only the body's cell and this upgrade: a cell held more often than that
                    // is not traced, so its objects count as held from outside.
                    if let Some(local) = local.upgrade()
                        && Arc::strong_count(&local) == 2
                    {
                        local.trace(tracer);
                    }
                }
            }
        }
    }

    /// A local of a suspending body that nested functions borrow (see `Frame::local`).
    struct LocalCell<V> {
        value: V,
        trace: fn(&V, &mut Tracer),
    }

    impl<V: Send + Sync> Traced for LocalCell<V> {
        fn trace(&self, tracer: &mut Tracer) {
            (self.trace)(&self.value, tracer);
        }
    }

    /// The cell of a local nested functions borrow: the body owns it, and reads the value
    /// through a borrow of it (see `Frame::local`).
    pub struct FrameLocal<V>(Arc<LocalCell<V>>);

    impl<V> ::core::ops::Deref for FrameLocal<V> {
        type Target = V;
        #[inline]
        fn deref(&self) -> &V {
            &self.0.value
        }
    }

    /// The locals a body keeps across one `await` or `yield` (see `Frame::spill`).
    struct SpillCell<V> {
        value: Mutex<Option<V>>,
        trace: fn(&V, &mut Tracer),
    }

    impl<V: Send> Traced for SpillCell<V> {
        fn trace(&self, tracer: &mut Tracer) {
            if let Ok(value) = self.value.try_lock()
                && let Some(value) = &*value
            {
                (self.trace)(value, tracer);
            }
        }
    }

    /// Locals moved into a frame for one suspension (see `Frame::spill`).
    pub struct Spill<V>(Arc<SpillCell<V>>);

    impl<V> Spill<V> {
        /// Gives the locals back to the body that resumed.
        pub fn restore(self) -> V {
            self.0
                .value
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take()
                .expect("spilled locals are restored once")
        }
    }

    /// The values a suspended computation captured that can hold objects on a cycle through
    /// it: a promise reaction's callback, an async function's or a generator's body. The body
    /// reads them through a borrow of the frame, never copying them out, so the handles they
    /// hold are the frame's own. What holds the computation (a pending promise's reaction, a
    /// waiting async function, a generator object) traces them through the frame; a frame
    /// held more often than expected is not traced, so its objects count as held from
    /// outside.
    pub struct Frame<S>(Arc<FrameBox<S>>);

    impl<S: Send + Sync + 'static> Frame<S> {
        pub fn new(value: S, trace: fn(&S, &mut Tracer)) -> Self {
            Self(Arc::new(FrameBox {
                value,
                trace,
                spilled: Mutex::new(None),
                locals: Mutex::new(Vec::new()),
            }))
        }

        /// Keeps a local that nested functions borrow (so the body cannot move it into the
        /// frame when it suspends) in a cell the body owns and the frame traces while the
        /// body is its only holder. The value never changes: the body and the functions read
        /// it through a borrow of the cell, so the handles it holds are the cell's own.
        pub fn local<V: Send + Sync + 'static>(&self, value: V, trace: fn(&V, &mut Tracer)) -> FrameLocal<V> {
            let cell = Arc::new(LocalCell { value, trace });
            let traced: Arc<dyn Traced> = cell.clone();
            let mut locals = self.0.locals.lock().unwrap_or_else(PoisonError::into_inner);
            // Cells of locals that went out of scope (a loop declares one per iteration).
            locals.retain(|local| local.strong_count() > 0);
            locals.push(Arc::downgrade(&traced));
            drop(locals);
            FrameLocal(cell)
        }

        /// Moves the locals a suspending body keeps across an `await` or a `yield` out of its
        /// future and into the frame, which its holder traces, until `Spill::restore`. A body
        /// suspends at one point at a time, so the frame holds one set of spilled locals.
        pub fn spill<V: Send + 'static>(&self, value: V, trace: fn(&V, &mut Tracer)) -> Spill<V> {
            let cell = Arc::new(SpillCell {
                value: Mutex::new(Some(value)),
                trace,
            });
            let traced: Arc<dyn Traced> = cell.clone();
            let previous = self
                .0
                .spilled
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .replace(traced);
            drop(previous);
            Spill(cell)
        }

        #[inline]
        pub fn get(&self) -> &S {
            &self.0.value
        }

        /// Another handle to the frame: the one the computation's holder traces.
        pub fn share(&self) -> Self {
            Self(Arc::clone(&self.0))
        }

        /// A reference to a frame one callback holds, for the promise holding the callback.
        pub fn weak(&self) -> FrameRef {
            let frame: Arc<dyn Traced> = self.0.clone();
            FrameRef(Arc::downgrade(&frame))
        }

        /// The frame as its holder keeps it.
        pub fn erased(self) -> Kept {
            Kept(self.0)
        }
    }

    /// A frame a callback holds once (see `Frame::weak`).
    pub struct FrameRef(Weak<dyn Traced>);

    impl FrameRef {
        /// Passes the frame's handles while the callback is its only holder.
        pub fn trace(&self, tracer: &mut Tracer) {
            if let Some(frame) = self.0.upgrade()
                && Arc::strong_count(&frame) == 2
            {
                frame.trace(tracer);
            }
        }
    }

    /// A frame its holder shares with the body it suspended (see `Frame::share`).
    pub struct Kept(Arc<dyn Traced>);

    impl Kept {
        /// Passes the frame's handles while only the holder and its body hold the frame.
        pub fn trace(&self, tracer: &mut Tracer) {
            if Arc::strong_count(&self.0) <= 2 {
                self.0.trace(tracer);
            }
        }
    }

    /// A static class field: a lazily initialized shared cell.
    pub struct Static<T>(RwLock<T>);

    impl<T> Static<T> {
        pub fn new(value: T) -> Self {
            Self(RwLock::new(value))
        }

        pub fn with<R>(&self, read: impl FnOnce(&T) -> R) -> R {
            read(&self.0.read().unwrap_or_else(PoisonError::into_inner))
        }

        pub fn with_mut<R>(&self, write: impl FnOnce(&mut T) -> R) -> R {
            write(&mut self.0.write().unwrap_or_else(PoisonError::into_inner))
        }
    }

    /// Buffers a node of another runtime (a promise) whose handle is dropped while others
    /// remain, as `Handle`'s drop does for an object: it may now only be held by a garbage cycle.
    pub fn candidate(node: Weak<dyn Erased>) {
        buffer(node);
    }

    /// A node the collector has locked: an object (`RwLock`) or a promise (`Mutex`).
    pub enum Guard<'a> {
        Object(RwLockWriteGuard<'a, dyn Locked + 'a>),
        Mutex(MutexGuard<'a, dyn Locked + 'a>),
    }

    impl<'a> Guard<'a> {
        /// Locks a promise's state for the collector, unless another thread holds it.
        pub fn try_mutex(mutex: &'a Mutex<dyn Locked + 'a>) -> Option<Self> {
            match mutex.try_lock() {
                Ok(guard) => Some(Guard::Mutex(guard)),
                Err(TryLockError::Poisoned(poisoned)) => Some(Guard::Mutex(poisoned.into_inner())),
                Err(TryLockError::WouldBlock) => None,
            }
        }
    }

    impl<'a> ::core::ops::Deref for Guard<'a> {
        type Target = dyn Locked + 'a;
        fn deref(&self) -> &(dyn Locked + 'a) {
            match self {
                Guard::Object(guard) => &**guard,
                Guard::Mutex(guard) => &**guard,
            }
        }
    }

    impl<'a> ::core::ops::DerefMut for Guard<'a> {
        fn deref_mut(&mut self) -> &mut (dyn Locked + 'a) {
            match self {
                Guard::Object(guard) => &mut **guard,
                Guard::Mutex(guard) => &mut **guard,
            }
        }
    }

    /// A node seen by the collector: an object of any class, or a promise.
    pub trait Erased {
        /// Marks it as buffered unless it is (whether it was not), for a cyclic type.
        fn buffer_once(&self) -> bool;
        fn unbuffer(&self);
        /// Clear the traversal mark. Garbage stays buffered while it is reclaimed.
        fn finish(&self, garbage: bool);
        fn mark(&self) -> u32;
        /// Numbers it (discovery) or clears its number.
        fn number(&self, mark: u32);
        fn try_lock(&self) -> Option<Guard<'_>>;
    }

    /// A node write-locked by the collector.
    pub trait Locked {
        fn trace(&self, tracer: &mut Tracer);
        /// Drops the value of an unreachable object.
        fn clear(&mut self);
    }

    impl<T: Object> Erased for Node<T> {
        fn buffer_once(&self) -> bool {
            T::CYCLIC && !self.buffered.load(Ordering::Relaxed) && !self.buffered.swap(true, Ordering::Relaxed)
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

        fn try_lock(&self) -> Option<Guard<'_>> {
            // Erase the value before locking so the guards fit in one vector.
            // This avoids a heap allocation per object on every collection.
            let value: &RwLock<dyn Locked> = &self.value;
            match value.try_write() {
                Ok(guard) => Some(Guard::Object(guard)),
                Err(TryLockError::Poisoned(poisoned)) => Some(Guard::Object(poisoned.into_inner())),
                Err(TryLockError::WouldBlock) => None,
            }
        }
    }

    impl<T: Object> Locked for Option<T> {
        fn trace(&self, tracer: &mut Tracer) {
            if let Some(value) = self {
                value.trace(tracer);
            }
        }

        fn clear(&mut self) {
            drop(self.take());
        }
    }

    /// Fewest buffered candidates that start a collection.
    const MIN_THRESHOLD: usize = 1024;

    /// Held by the one collection running at a time (of any thread).
    static COLLECTING: ::std::sync::Mutex<()> = ::std::sync::Mutex::new(());

    struct Collector {
        roots: RefCell<Vec<Weak<dyn Erased>>>,
        threshold: Cell<usize>,
    }

    impl Drop for Collector {
        // A thread ending: its candidates are collected now. Handles dropped meanwhile cannot
        // be buffered any more; their objects are left unbuffered for other threads.
        fn drop(&mut self) {
            let roots = ::core::mem::take(self.roots.get_mut());
            if !roots.is_empty() {
                let _running = COLLECTING.lock().unwrap_or_else(PoisonError::into_inner);
                scan(roots);
            }
        }
    }

    ::std::thread_local! {
        static COLLECTOR: Collector = const {
            Collector {
                roots: RefCell::new(Vec::new()),
                threshold: Cell::new(MIN_THRESHOLD),
            }
        };
    }

    fn buffer(node: Weak<dyn Erased>) {
        let refused = COLLECTOR
            .try_with(|collector| match collector.roots.try_borrow_mut() {
                Ok(mut roots) => {
                    roots.push(node);
                    None
                }
                Err(_) => Some(node),
            })
            .unwrap_or(None);
        if let Some(node) = refused.and_then(|node| node.upgrade()) {
            node.unbuffer();
        }
    }

    /// Collects the garbage cycles among the buffered candidates of this thread now, waiting
    /// for a collection another thread is running.
    pub fn collect() {
        let _ = COLLECTOR.try_with(|collector| {
            let running = COLLECTING.lock().unwrap_or_else(PoisonError::into_inner);
            run(collector, running);
        });
    }

    #[inline]
    fn poll() {
        let _ = COLLECTOR.try_with(|collector| {
            if collector.roots.borrow().len() >= collector.threshold.get() {
                // Another thread is collecting: keep the candidates for a later poll.
                let running = match COLLECTING.try_lock() {
                    Ok(running) => running,
                    Err(::std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                    Err(::std::sync::TryLockError::WouldBlock) => return,
                };
                run(collector, running);
            }
        });
    }

    fn run(collector: &Collector, running: ::std::sync::MutexGuard<'_, ()>) {
        let roots = ::core::mem::take(&mut *collector.roots.borrow_mut());
        // Clearing garbage drops handles, which may buffer new candidates (objects outside
        // it) for the next collection.
        let (visited, survivors) = scan(roots);
        drop(running);
        collector.threshold.set(visited.saturating_add(survivors).max(MIN_THRESHOLD));
    }

    /// Each frontier holds its references at stable addresses until the write
    /// guards borrowing them have been released. Discovery can append another
    /// frontier without moving any reference already borrowed.
    struct Batch {
        nodes: Vec<Arc<dyn Erased>>,
        next: OnceCell<Box<Batch>>,
    }

    impl Drop for Batch {
        fn drop(&mut self) {
            // Release the frontiers of a deep graph iteratively.
            let mut next = self.next.take();
            while let Some(mut batch) = next {
                next = batch.next.take();
            }
        }
    }

    /// Trial deletion over the objects reachable from `roots`, freeing the unreachable ones.
    /// Returns the numbers visited and still alive.
    fn scan(roots: Vec<Weak<dyn Erased>>) -> (usize, usize) {
        // Discover the subgraph: every object reachable from a candidate through traced
        // fields, numbered in `nodes` order (its mark is its index plus one), each held once by
        // `nodes`.
        let mut nodes: Vec<Arc<dyn Erased>> = Vec::with_capacity(roots.len());
        for root in roots {
            if let Some(node) = root.upgrade() {
                node.unbuffer();
                if node.mark() == 0 {
                    nodes.push(node);
                    node_number(&nodes);
                }
            }
        }
        let mut tracer = Tracer {
            incoming: vec![0; nodes.len()],
            found: Vec::new(),
            edges: Vec::with_capacity(nodes.len()),
        };
        let mut starts = Vec::with_capacity(nodes.len() + 1);
        let first = Batch { nodes, next: OnceCell::new() };
        let mut batch = &first;
        let mut nodes = Vec::with_capacity(first.nodes.len());
        let mut locked = Vec::with_capacity(first.nodes.len());
        loop {
            for node in &batch.nodes {
                let guard = node.try_lock();
                starts.push(tracer.edges.len());
                if let Some(guard) = &guard {
                    guard.trace(&mut tracer);
                }
                nodes.push(node);
                locked.push(guard);
            }
            if tracer.found.is_empty() {
                break;
            }
            batch = batch.next.get_or_init(|| Box::new(Batch {
                nodes: ::std::mem::take(&mut tracer.found),
                next: OnceCell::new(),
            }));
        }
        starts.push(tracer.edges.len());
        // Alive: an object the collector could not lock, one with a handle held from outside
        // the subgraph (`nodes` holds one handle to each), and everything those reach.
        let mut alive = vec![false; nodes.len()];
        let mut pending = Vec::new();
        for (position, node) in nodes.iter().enumerate() {
            if locked[position].is_none()
                || Arc::strong_count(node) - 1 > tracer.incoming[position] as usize
            {
                alive[position] = true;
                pending.push(position);
            }
        }
        while let Some(position) = pending.pop() {
            for &to in &tracer.edges[starts[position]..starts[position + 1]] {
                if !alive[to as usize] {
                    alive[to as usize] = true;
                    pending.push(to as usize);
                }
            }
        }
        // The garbage: marked as buffered (dropping handles to it buffers nothing), then its
        // values dropped, which drops the handles among them and those to objects outside.
        // `nodes` still holds every object, so none is freed while its lock is held.
        let mut survivors = 0;
        for (node, &live) in nodes.iter().zip(&alive) {
            survivors += usize::from(live);
            node.finish(!live);
        }
        for (position, guard) in locked.iter_mut().enumerate() {
            if let (false, Some(guard)) = (alive[position], guard) {
                guard.clear();
            }
        }
        drop(locked);
        (nodes.len(), survivors)
    }

    /// Numbers the object just pushed to `nodes`.
    fn node_number(nodes: &[Arc<dyn Erased>]) {
        if let Some(node) = nodes.last() {
            node.number(nodes.len() as u32);
        }
    }
}
