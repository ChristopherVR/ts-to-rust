/// JavaScript generator objects, embedded in generated code that uses them (see
/// docs/language/generators.md).
///
/// A generator function's body is a Rust `async` block: its state machine is the generator's.
/// `yield value` is `co.suspend(value).await`, which stores the value in the channel the body
/// shares with its generator object and returns `Pending`; `next()` polls the body once with a
/// no-op waker and takes the stored value. The body never waits for anything else, so a body
/// that finishes polling has returned (or thrown). No thread and no event loop is involved, and
/// a generator object is a `Send + Sync` handle (`Arc<Mutex<..>>`) with JavaScript's identity.
///
/// `Gen<T, R, N>` yields `T`, returns `R` and is sent `N` by `next(value)`. `R` and `N` hold
/// `undefined` (`()`, or `None` of an `Option`): their `Default` is the value a done generator
/// gives and the value `next()` without an argument sends. A suspended `yield` resolves to how
/// the body is resumed (`Resume`): with a sent value, or with a return or throw completion, from
/// which the body returns or throws through its `finally` blocks (which may yield again, as in
/// JavaScript).
pub mod __tsr_gen {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::core::future::Future;
    use ::core::pin::Pin;
    use ::core::task::{Context, Poll, Waker};
    use ::std::boxed::Box;
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
    use ::std::vec::Vec;

    type Body<R> = Pin<Box<dyn Future<Output = Result<R, Error>> + Send>>;

    /// A `next()` or `return()` method of an iterator written by hand, as a function of what
    /// it is called with (which it ignores).
    pub type Method<A, T, R> = Arc<dyn Fn(A) -> Result<Step<T, R>, Error> + Send + Sync>;

    /// The `next()`, `return()` and `throw()` methods of an iterator written by hand.
    type Methods<T, R, N> = (
        Method<N, T, R>,
        Option<Method<R, T, R>>,
        Option<Method<Error, T, R>>,
    );

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How a suspended body is resumed: `next(value)`, `return(value)` or `throw(error)`.
    pub enum Resume<N, R> {
        Next(N),
        Return(R),
        Throw(Error),
    }

    /// An iterator result: `{ value, done: false }` (`Yield`) or `{ value, done: true }`.
    #[derive(Clone, Debug, PartialEq)]
    pub enum Step<T, R> {
        Yield(T),
        Done(R),
    }

    impl<T, R> Step<T, R> {
        /// `result.done`.
        pub fn done(&self) -> bool {
            matches!(self, Self::Done(_))
        }

        /// `result.value` of a result TypeScript narrowed to `done: false`.
        pub fn into_yielded(self) -> T {
            match self {
                Self::Yield(value) => value,
                Self::Done(_) => ::core::panic!("the iterator result is done"),
            }
        }

        /// `result.value` of a result TypeScript narrowed to `done: true`.
        pub fn into_returned(self) -> R {
            match self {
                Self::Done(value) => value,
                Self::Yield(_) => ::core::panic!("the iterator result is not done"),
            }
        }

        /// The yielded value, `None` once done.
        pub fn into_option(self) -> Option<T> {
            match self {
                Self::Yield(value) => Some(value),
                Self::Done(_) => None,
            }
        }
    }

    impl<T> Step<T, ()> {
        /// An iterator result read as `T | undefined` (done when undefined).
        pub fn from_option(value: Option<T>) -> Self {
            value.map_or(Step::Done(()), Step::Yield)
        }
    }

    impl<T> Step<T, Option<T>> {
        /// `result.value` of a generator returning values of the type it yields (or
        /// `undefined` once done).
        pub fn into_either(self) -> Option<T> {
            match self {
                Self::Yield(value) => Some(value),
                Self::Done(value) => value,
            }
        }
    }

    impl<T> Step<T, T> {
        /// `result.value` when the yielded and returned values have one type.
        pub fn into_value(self) -> T {
            match self {
                Self::Yield(value) | Self::Done(value) => value,
            }
        }
    }

    /// What passes between a generator object and its suspended body: the value a `yield`
    /// gives out, and how the body is resumed.
    struct Channel<T, R, N> {
        yielded: Option<T>,
        resume: Option<Resume<N, R>>,
        forwarded: bool,
    }

    /// The body's end of its channel.
    pub struct Co<T, R = (), N = ()>(Arc<Mutex<Channel<T, R, N>>>);

    impl<T, R, N> Co<T, R, N> {
        /// A void body propagated the caller's return through its finally blocks.
        pub fn forward_return(&self) {
            lock(&self.0).forwarded = true;
        }

        /// `yield value`: suspends the body, and resolves to how it is resumed.
        pub fn suspend(&self, value: T) -> Suspend<T, R, N> {
            Suspend {
                channel: self.0.clone(),
                value: Some(value),
            }
        }
    }

    /// The future of one `yield`: pending once (holding the yielded value), then resumed.
    pub struct Suspend<T, R, N> {
        channel: Arc<Mutex<Channel<T, R, N>>>,
        value: Option<T>,
    }

    impl<T, R, N> Unpin for Suspend<T, R, N> {}

    impl<T, R, N> Future for Suspend<T, R, N> {
        type Output = Resume<N, R>;

        fn poll(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Resume<N, R>> {
            match self.value.take() {
                Some(value) => {
                    lock(&self.channel).yielded = Some(value);
                    Poll::Pending
                }
                None => Poll::Ready(
                    lock(&self.channel)
                        .resume
                        .take()
                        .expect("a generator body resumes with a completion"),
                ),
            }
        }
    }

    enum State<R> {
        /// Created; the body has not started (`suspendedStart`).
        Start(Body<R>),
        /// Suspended at a `yield` (`suspendedYield`).
        Suspended(Body<R>),
        /// Returned or threw (`completed`).
        Done,
    }

    struct Inner<T, R, N> {
        state: State<R>,
        /// What the suspended body holds that the cycle collector traces.
        frame: GenFrame,
        channel: Arc<Mutex<Channel<T, R, N>>>,
        /// An iterator written by hand: its `next()` and `return()` methods, called for each
        /// request (it has no state of its own: it is never done, and never running).
        methods: Option<Methods<T, R, N>>,
    }

    /// What makes each iterator of an iterable that is not one itself.
    type Factory<T, R, N> = Arc<dyn Fn() -> Result<Gen<T, R, N>, Error> + Send + Sync>;

    /// A generator object: a shared handle, so copies alias one generator.
    pub struct Gen<T, R = (), N = ()>(Arc<Shared<T, R, N>>);

    /// A generator's state, and what the cycle collector keeps about it (see
    /// `generator_cycles.rs`): a generator reached from a traced value is a node of the graph
    /// the collector scans, which follows the values its suspended body captured.
    struct Shared<T, R, N> {
        inner: Mutex<Inner<T, R, N>>,
        /// Whether the generator is in a candidate buffer.
        buffered: ::core::sync::atomic::AtomicBool,
        /// Its number plus one in the running collection, 0 outside one.
        mark: ::core::sync::atomic::AtomicU32,
        /// Set for an iterable that is not an iterator (see `Gen::iterable`).
        factory: ::std::sync::OnceLock<Factory<T, R, N>>,
        /// Buffers the generator as a candidate when a handle to it is dropped while others
        /// remain; set once the generator has been traced.
        rebuffer: ::std::sync::OnceLock<Rebuffer<T, R, N>>,
    }

    type Rebuffer<T, R, N> = fn(&Arc<Shared<T, R, N>>);

    impl<T, R, N> ::core::ops::Deref for Shared<T, R, N> {
        type Target = Mutex<Inner<T, R, N>>;
        fn deref(&self) -> &Mutex<Inner<T, R, N>> {
            &self.inner
        }
    }

    fn shared<T, R, N>(inner: Inner<T, R, N>) -> Arc<Shared<T, R, N>> {
        Arc::new(Shared {
            inner: Mutex::new(inner),
            buffered: ::core::sync::atomic::AtomicBool::new(false),
            mark: ::core::sync::atomic::AtomicU32::new(0),
            factory: ::std::sync::OnceLock::new(),
            rebuffer: ::std::sync::OnceLock::new(),
        })
    }

    // @object-cycles

    // @suspended-frames
    /// What the cycle collector traces through a suspended body: nothing unless the program
    /// has objects on reference cycles, which replaces this with `generator_cycles.rs`.
    type GenFrame = ::core::marker::PhantomData<()>;

    /// The generator an erased adapter forwards to, as the adapter's body holds it.
    type Adapted<T, R, N> = Gen<T, R, N>;

    fn adapted<T, R, N>(inner: Gen<T, R, N>) -> (Adapted<T, R, N>, GenFrame) {
        (inner, ::core::marker::PhantomData)
    }

    fn forwarded<T, R, N>(adapted: &Adapted<T, R, N>) -> &Gen<T, R, N> {
        adapted
    }
    // @suspended-frames-end

    // Array.from closes the iterator if the mapper throws, preserving the
    // mapper error even when the iterator's return method also fails.
    struct MapGuard<F: Fn()> {
        open: bool,
        close: F,
    }

    impl<F: Fn()> MapGuard<F> {
        fn step<T>(&mut self, step: Result<Option<T>, Error>) -> Option<Result<T, Error>> {
            self.open = matches!(step, Ok(Some(_)));
            step.transpose()
        }
    }

    impl<F: Fn()> Drop for MapGuard<F> {
        fn drop(&mut self) {
            if self.open {
                (self.close)();
            }
        }
    }

    impl<T, R, N> Clone for Gen<T, R, N> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    /// Generator objects compare by identity.
    impl<T, R, N> PartialEq for Gen<T, R, N> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<T, R, N> ::core::fmt::Debug for Gen<T, R, N> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("[object Generator]")
        }
    }

    impl<T: Send + 'static, R: Default + Send + 'static, N: Default + Send + 'static> Gen<T, R, N> {
        /// An iterable that is not an iterator (an array, or an object whose
        /// `[Symbol.iterator]()` makes one): each iteration asks `factory` for its own.
        pub fn iterable(
            factory: impl Fn() -> Result<Self, Error> + Send + Sync + 'static,
        ) -> Self {
            let factory: Factory<T, R, N> = Arc::new(factory);
            // (Every iteration goes through `iterate`; a direct `next()` reads one iterator.)
            let current = Mutex::new(None::<Self>);
            let make = factory.clone();
            let iterable = Self::from_methods(
                Arc::new(move |sent| {
                    let iterator = {
                        let mut current = lock(&current);
                        match &*current {
                            Some(iterator) => iterator.clone(),
                            None => current.insert(make()?).clone(),
                        }
                    };
                    iterator.step(sent)
                }),
                None,
                None,
            );
            // A new generator's cell is empty.
            let _ = iterable.0.factory.set(factory);
            iterable
        }

        /// `[Symbol.iterator]()`: a new iterator of an iterable, or the iterator itself.
        pub fn iterate(&self) -> Result<Self, Error> {
            self.0
                .factory
                .get()
                .map_or_else(|| Ok(self.clone()), |factory| factory())
        }

        /// A generator whose body `start` makes from its end of the channel.
        pub fn new<B, F>(start: B) -> Self
        where
            B: FnOnce(Co<T, R, N>) -> F,
            F: Future<Output = Result<R, Error>> + Send + 'static,
        {
            let channel = Arc::new(Mutex::new(Channel {
                yielded: None,
                resume: None,
                forwarded: false,
            }));
            let body: Body<R> = Box::pin(start(Co(channel.clone())));
            Self(shared(Inner {
                state: State::Start(body),
                frame: Default::default(),
                channel,
                methods: None,
            }))
        }

        /// An iterator literal with its own `next()` and optional `return()` and `throw()`.
        pub fn from_methods(
            next: Method<N, T, R>,
            ret: Option<Method<R, T, R>>,
            throw: Option<Method<Error, T, R>>,
        ) -> Self {
            Self(shared(Inner {
                state: State::Done,
                frame: Default::default(),
                channel: Arc::new(Mutex::new(Channel {
                    yielded: None,
                    resume: None,
                    forwarded: false,
                })),
                methods: Some((next, ret, throw)),
            }))
        }

        // A running generator holds its lock. Only generators have a running
        // state, so a busy lock means there are no custom methods.
        fn methods(&self) -> Option<Methods<T, R, N>> {
            match self.0.try_lock() {
                Ok(inner) => inner.methods.clone(),
                Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner().methods.clone(),
                Err(TryLockError::WouldBlock) => None,
            }
        }

        pub fn has_return(&self) -> bool {
            self.methods().is_none_or(|(_, ret, _)| ret.is_some())
        }

        pub fn forwarded_return(&self) -> bool {
            let inner = lock(&self.0);
            match &inner.methods {
                Some((_, ret, _)) => ret.is_none(),
                None => lock(&inner.channel).forwarded,
            }
        }

        /// `next()`: the next value, or `None` once the generator is done. A body that throws
        /// fails the call and completes the generator.
        pub fn next(&self) -> Result<Option<T>, Error> {
            self.resume(Resume::Next(N::default()))
                .map(Step::into_option)
        }

        /// The first `count` values (`const [a, b] = iterator`), then `return()` unless the
        /// iterator was done before them.
        pub fn take_first(&self, count: usize) -> Result<Vec<T>, Error> {
            let mut values = Vec::new();
            while values.len() < count {
                match self.next()? {
                    Some(value) => values.push(value),
                    None => return Ok(values),
                }
            }
            self.finish()?;
            Ok(values)
        }

        /// `next(value)`: the iterator result.
        pub fn step(&self, sent: N) -> Result<Step<T, R>, Error> {
            self.resume(Resume::Next(sent))
        }

        /// `return()` (as `for...of` calls it): completes the generator, running the `finally`
        /// blocks around the `yield` it is suspended at. `Some` when a `finally` block yields
        /// instead (the generator stays suspended).
        pub fn finish(&self) -> Result<Option<T>, Error> {
            self.resume(Resume::Return(R::default()))
                .map(Step::into_option)
        }

        /// `return(value)`: the iterator result.
        pub fn ret(&self, value: R) -> Result<Step<T, R>, Error> {
            self.resume(Resume::Return(value))
        }

        /// `throw(error)`: resumes the body with a throw at its `yield`; the iterator result.
        pub fn throw(&self, error: Error) -> Result<Step<T, R>, Error> {
            self.resume(Resume::Throw(error))
        }

        /// Every value left (spread, `Array.from`).
        pub fn drain(&self) -> Result<Vec<T>, Error> {
            if let Some(factory) = self.0.factory.get() {
                return factory()?.drain();
            }
            let mut items = Vec::new();
            while let Some(item) = self.next()? {
                items.push(item);
            }
            Ok(items)
        }

        /// The iterator is open only between a successful yield and the
        /// next step. Neither exhaustion nor a throwing next() calls return().
        pub fn map_steps(&self) -> impl Iterator<Item = Result<T, Error>> + '_ {
            let mut guard = MapGuard {
                open: false,
                close: || { let _ = self.finish(); },
            };
            ::std::iter::from_fn(move || guard.step(self.next()))
        }

        /// This generator as an iterator returning and sent nothing (where an `Iterable<T>`
        /// is expected): an adapter forwarding `next()`, `return()` and `throw()` to it.
        pub fn erased(&self) -> Gen<T> {
            if self.0.factory.get().is_some() {
                let iterable = self.clone();
                return Gen::iterable(move || iterable.iterate().map(|iterator| iterator.erased()));
            }
            // An iterator literal need not be exhausted by a done result.
            // Preserve absent methods as well, including across for-await.
            if let Some((next, ret, throw)) = self.methods() {
                let erase = |step: Step<T, R>| Step::from_option(step.into_option());
                return Gen::from_methods(
                    Arc::new(move |()| next(N::default()).map(erase)),
                    ret.map(|f| -> Method<(), T, ()> {
                        Arc::new(move |()| f(R::default()).map(erase))
                    }),
                    throw.map(|f| -> Method<Error, T, ()> {
                        Arc::new(move |error| f(error).map(erase))
                    }),
                );
            }
            let (inner, frame) = adapted(self.clone());
            let generator = Gen::new(move |co| async move {
                let inner = forwarded(&inner);
                let mut step = inner.next()?;
                while let Some(value) = step {
                    step = match co.suspend(value).await {
                        Resume::Next(()) => inner.next()?,
                        Resume::Return(()) => match inner.finish()? {
                            None => {
                                co.forward_return();
                                return Ok(());
                            }
                            left => left,
                        },
                        Resume::Throw(error) => inner.throw(error)?.into_option(),
                    };
                }
                Ok(())
            });
            // The adapter traces the generator it forwards to while it is suspended.
            lock(&generator.0).frame = frame;
            generator
        }

        fn resume(&self, how: Resume<N, R>) -> Result<Step<T, R>, Error> {
            // @host-run
            if let Some((next, ret, throw)) = self.methods() {
                return match (how, ret) {
                    (Resume::Next(sent), _) => next(sent),
                    (Resume::Return(value), Some(ret)) => ret(value),
                    // No `return()` method: done with the value given.
                    (Resume::Return(value), None) => Ok(Step::Done(value)),
                    (Resume::Throw(error), ret) => {
                        if let Some(throw) = throw {
                            return throw(error);
                        }
                        if let Some(ret) = ret {
                            ret(R::default())?;
                        }
                        Err(Error::new(
                            "TypeError",
                            "The iterator does not provide a 'throw' method."
                                .encode_utf16()
                                .collect(),
                        ))
                    }
                };
            }
            let mut inner = match self.0.try_lock() {
                Ok(inner) => inner,
                Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                Err(TryLockError::WouldBlock) => {
                    return Err(Error::new(
                        "TypeError",
                        "Generator is already running".encode_utf16().collect(),
                    ));
                }
            };
            let step = Self::run_body(&mut inner, how);
            if matches!(inner.state, State::Done) {
                // A done generator keeps nothing its body captured.
                inner.frame = Default::default();
            }
            step
        }

        /// Resumes the body of a generator that is not running, under its lock.
        fn run_body(inner: &mut Inner<T, R, N>, how: Resume<N, R>) -> Result<Step<T, R>, Error> {
            let mut body = match (::core::mem::replace(&mut inner.state, State::Done), how) {
                (State::Done | State::Start(_), Resume::Return(value)) => {
                    // `return()` before the body starts completes it without running it.
                    lock(&inner.channel).forwarded = true;
                    return Ok(Step::Done(value));
                }
                (State::Done | State::Start(_), Resume::Throw(error)) => return Err(error),
                (State::Done, Resume::Next(_)) => return Ok(Step::Done(R::default())),
                // The value sent to a body that has not started is dropped.
                (State::Start(body), Resume::Next(_)) => body,
                (State::Suspended(body), how) => {
                    lock(&inner.channel).resume = Some(how);
                    body
                }
            };
            match body.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
                Poll::Pending => {
                    let value = lock(&inner.channel)
                        .yielded
                        .take()
                        .expect("a generator body suspends only at yield");
                    inner.state = State::Suspended(body);
                    Ok(Step::Yield(value))
                }
                Poll::Ready(outcome) => outcome.map(Step::Done),
            }
        }
    }

    impl<T: Send + 'static, R: Default + Send + 'static, N: Default + Send + 'static> Gen<T, R, N> {
        /// A collection iterator. Poll the source even after a done result:
        /// a live URLSearchParams iterator can acquire more entries.
        pub fn from_items(items: impl IntoIterator<Item = T, IntoIter: Send + 'static>) -> Self {
            // Collection iterators have neither return nor throw. Leaving a
            // loop early must leave their remaining elements available.
            let iter = Mutex::new(items.into_iter());
            Self::from_methods(
                Arc::new(move |_| {
                    Ok(lock(&iter)
                        .next()
                        .map_or_else(|| Step::Done(R::default()), Step::Yield))
                }),
                None,
                None,
            )
        }
    }

    impl<T: Send + 'static> Gen<T> {
        /// An iterator over a copy of an array's elements.
        pub fn from_vec(items: Vec<T>) -> Self {
            Self::from_items(items)
        }
    }
}
