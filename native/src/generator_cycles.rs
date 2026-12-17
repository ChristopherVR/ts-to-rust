    // Generator objects as nodes of the cycle collector (`__tsr_object`), inserted into
    // `__tsr_gen` when the program has both (see docs/language/classes.md#reference-cycles). A
    // traced value holding a generator passes it to the collection, which locks its state like
    // an object's, counts the handles to it, and, while its body is suspended, follows the
    // values the body captured: they are in a frame the generator shares with its body, which
    // reads them through a borrow, and the locals the body moved into the frame at its `yield`.
    // Locals it could not move stay untraced, so the objects they reach count as held from
    // outside.

    /// What a suspended body holds that the collector traces: its frame.
    #[derive(Default)]
    struct GenFrame(Option<super::__tsr_object::Kept>);

    /// The generator an erased adapter forwards to, in a frame the adapter's body reads it
    /// through: the adapter traces it while suspended.
    type Adapted<T, R, N> = super::__tsr_object::Frame<Gen<T, R, N>>;

    fn adapted<T: Send + 'static, R: Send + 'static, N: Send + 'static>(
        inner: Gen<T, R, N>,
    ) -> (Adapted<T, R, N>, GenFrame) {
        let frame = super::__tsr_object::Frame::new(inner, |inner, tracer| inner.trace(tracer));
        let kept = frame.share().erased();
        (frame, GenFrame(Some(kept)))
    }

    fn forwarded<T: Send + 'static, R: Send + 'static, N: Send + 'static>(
        adapted: &Adapted<T, R, N>,
    ) -> &Gen<T, R, N> {
        adapted.get()
    }

    impl<T: Send + 'static, R: Send + 'static, N: Send + 'static> super::__tsr_object::Erased
        for Shared<T, R, N>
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
            let inner: &Mutex<dyn super::__tsr_object::Locked> = &self.inner;
            super::__tsr_object::Guard::try_mutex(inner)
        }
    }

    impl<T: Send + 'static, R: Send + 'static, N: Send + 'static> super::__tsr_object::Locked
        for Inner<T, R, N>
    {
        fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
            if let (State::Start(_) | State::Suspended(_), Some(frame)) = (&self.state, &self.frame.0)
            {
                frame.trace(tracer);
            }
        }

        fn clear(&mut self) {
            // Nothing can resume the generator any more: drop its body and what it captured.
            let state = ::core::mem::replace(&mut self.state, State::Done);
            let frame = ::core::mem::take(&mut self.frame);
            let methods = self.methods.take();
            drop((state, frame, methods));
        }
    }

    fn rebuffer<T: Send + 'static, R: Send + 'static, N: Send + 'static>(
        node: &Arc<Shared<T, R, N>>,
    ) {
        use super::__tsr_object::Erased as _;
        if Arc::strong_count(node) > 1 && node.buffer_once() {
            let node: Arc<dyn super::__tsr_object::Erased> = node.clone();
            super::__tsr_object::candidate(Arc::downgrade(&node));
        }
    }

    impl<T: Send + 'static, R: Send + 'static, N: Send + 'static> Gen<T, R, N> {
        /// Passes this generator to a collection tracing a value holding it.
        pub fn trace(&self, tracer: &mut super::__tsr_object::Tracer) {
            let _ = self.0.rebuffer.set(rebuffer::<T, R, N>);
            let node: Arc<dyn super::__tsr_object::Erased> = self.0.clone();
            tracer.visit_erased(&node);
        }
    }

    impl<T: Send + 'static, R: Default + Send + 'static, N: Default + Send + 'static> Gen<T, R, N> {
        /// `new` of a generator whose captured values are in `frame` (its body reads them
        /// through a borrow of the frame).
        pub fn new_traced<S, B, F>(frame: super::__tsr_object::Frame<S>, start: B) -> Self
        where
            S: Send + Sync + 'static,
            B: FnOnce(Co<T, R, N>) -> F,
            F: Future<Output = Result<R, Error>> + Send + 'static,
        {
            let generator = Self::new(start);
            lock(&generator.0).frame = GenFrame(Some(frame.erased()));
            generator
        }
    }

    impl<T, R, N> Drop for Gen<T, R, N> {
        fn drop(&mut self) {
            if let Some(rebuffer) = self.0.rebuffer.get() {
                rebuffer(&self.0);
            }
        }
    }
