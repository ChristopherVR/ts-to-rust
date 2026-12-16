    // Promises as nodes of the cycle collector (`__tsr_object`), inserted into `__tsr_async` when
    // the program has both (see docs/language/classes.md#reference-cycles). A traced value
    // holding a promise passes it to the collection with the function tracing its value type;
    // the collection locks the promise's state like an object's, counts the handles to it, and
    // follows its fulfilled value. Everything else a promise holds (reactions, observers, a
    // rejection) stays untraced, so the objects it reaches count as held from outside.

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
            if let (Some(hook), State::Fulfilled(value)) = (self.hook, &self.state) {
                hook(value, tracer);
            }
        }

        fn clear(&mut self) {
            // Nothing can reach the promise any more: drop what it holds.
            let state = ::core::mem::replace(&mut self.state, State::Pending(Vec::new()));
            let observers = ::core::mem::take(&mut self.observers);
            let init = self.then_init.take();
            drop((state, observers, init));
        }
    }

    fn rebuffer<T: Clone + Send + 'static>(node: &Arc<Shared<T>>) {
        use super::__tsr_object::Erased as _;
        if Arc::strong_count(node) > 1 && node.buffer_once() {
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
