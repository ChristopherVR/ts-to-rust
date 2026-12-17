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
