    // Async generator objects as nodes of the cycle collector (`__tsr_object`), inserted into
    // `__tsr_agen` when the program has both (see docs/language/classes.md#reference-cycles). A
    // traced value holding an async generator object passes it to the collection, which locks
    // its state like an object's, counts the handles to it, and, while its body is suspended,
    // follows the values the body captured (in a frame the body reads through a borrow). An
    // `await` in the body holds the generator through its waker, so the awaited promise traces
    // it (see `enter_waiting`). The locals the body moved into its frame while it waits are
    // traced with it, and so are the promises of the requests waiting in its queue; locals it
    // could not move and the values requests send stay untraced, so the objects they reach
    // count as held from outside.

    /// The node of an async generator object (`None` for other async iterators).
    type GenNode = Option<Weak<dyn super::__tsr_object::Erased + Send + Sync>>;

    /// What a suspended body holds that the collector traces: its frame.
    #[derive(Default)]
    struct GenFrame(Option<super::__tsr_object::Kept>);

    /// The promise a queued request settles, which its settling function holds once.
    type Requested = Option<Weak<dyn super::__tsr_object::Erased + Send + Sync>>;

    ::std::thread_local! {
        /// The promise of the request being made on this thread (see `requesting`).
        static REQUESTING: ::core::cell::RefCell<Requested> =
            const { ::core::cell::RefCell::new(None) };
    }

    fn requesting<U: Clone + Send + 'static>(promise: &Promise<U>) {
        let node = super::__tsr_async::held_node(promise);
        let _ = REQUESTING.try_with(|requesting| *requesting.borrow_mut() = Some(node));
    }

    fn requested() -> Requested {
        REQUESTING
            .try_with(|requesting| requesting.borrow_mut().take())
            .ok()
            .flatten()
    }

    fn generator_node<T, R, N>(generator: &Arc<Generator<T, R, N>>) -> GenNode
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        let node: Weak<dyn super::__tsr_object::Erased + Send + Sync> =
            Arc::downgrade(generator) as Weak<Generator<T, R, N>>;
        Some(node)
    }

    impl<T, R, N> super::__tsr_object::Erased for Generator<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        fn buffer_once(&self) -> bool {
            use ::core::sync::atomic::Ordering;
            !self.buffered.load(Ordering::Relaxed) && !self.buffered.swap(true, Ordering::Relaxed)
        }

        fn unbuffer(&self) {
            self.buffered.store(false, ::core::sync::atomic::Ordering::Relaxed);
        }

        fn finish(&self, garbage: bool) {
            use ::core::sync::atomic::Ordering;
            self.mark.store(0, Ordering::Relaxed);
            if garbage {
                self.buffered.store(true, Ordering::Relaxed);
            }
        }

        fn mark(&self) -> u32 {
            self.mark.load(::core::sync::atomic::Ordering::Relaxed)
        }

        fn number(&self, mark: u32) {
            self.mark.store(mark, ::core::sync::atomic::Ordering::Relaxed);
        }

        fn try_lock(&self) -> Option<super::__tsr_object::Guard<'_>> {
            let machine: &Mutex<dyn super::__tsr_object::Locked> = &self.machine;
            super::__tsr_object::Guard::try_mutex(machine)
        }
    }

    impl<T, R, N> super::__tsr_object::Locked for Machine<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
            // A body being polled is out of the machine: its frame is not traced then.
            if self.body.is_some()
                && let Some(frame) = &self.frame.0
            {
                frame.trace(tracer);
            }
            // The promises of the requests waiting for results (their reactions may hold
            // what asked: an async function or generator awaiting one).
            for request in &self.queue {
                if let Some(promise) = request.promise.as_ref().and_then(Weak::upgrade) {
                    let promise: Arc<dyn super::__tsr_object::Erased> = promise;
                    tracer.visit_erased(&promise);
                }
            }
        }

        fn clear(&mut self) {
            // Nothing can resume the generator or ask for its results any more: drop its body,
            // what it captured and its requests.
            self.state = State::Completed;
            let body = self.body.take();
            let frame = ::core::mem::take(&mut self.frame);
            let queue = ::core::mem::take(&mut self.queue);
            drop((body, frame, queue));
        }
    }

    impl<T, R, N> AsyncGen<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// Passes this async generator object to a collection tracing a value holding it.
        pub fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
            if let Some(node) = self.1.as_ref().and_then(Weak::upgrade) {
                let node: Arc<dyn super::__tsr_object::Erased> = node;
                tracer.visit_erased(&node);
            }
        }

        /// `new` of an async generator whose captured values are in `frame` (its body reads
        /// them through a borrow of the frame).
        pub fn new_traced<S, B, F>(frame: super::__tsr_object::Frame<S>, start: B) -> Self
        where
            S: Send + Sync + 'static,
            B: FnOnce(Co<T, R, N>) -> F,
            F: Future<Output = Result<R, Error>> + Send + 'static,
        {
            let generator = Self::generator(start);
            lock(&generator.machine).frame = GenFrame(Some(frame.erased()));
            Self::of_generator(generator)
        }
    }

    impl<T, R, N> Drop for AsyncGen<T, R, N> {
        fn drop(&mut self) {
            use super::__tsr_object::Erased as _;
            // Another handle remains: the generator may now only be held by a garbage cycle.
            if let Some(node) = self.1.as_ref().and_then(Weak::upgrade)
                && Arc::strong_count(&node) > 2
                && node.buffer_once()
            {
                let node: Arc<dyn super::__tsr_object::Erased> = node;
                super::__tsr_object::candidate(Arc::downgrade(&node));
            }
        }
    }
