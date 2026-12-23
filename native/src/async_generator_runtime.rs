/// JavaScript async generator objects and async iteration, embedded in generated code that
/// uses them (see docs/language/generators.md), on top of the promise runtime (`__tsr_async`)
/// and the generator runtime's `Step` and `Resume`.
///
/// An async generator's body is a Rust `async` block, like a generator's, that also awaits
/// promises. Its object keeps the queue of requests (`next`, `return`, `throw`) whose promises
/// it settles, as ECMAScript's AsyncGeneratorEnqueue, AsyncGeneratorResume,
/// AsyncGeneratorYield, AsyncGeneratorCompleteStep, AsyncGeneratorDrainQueue and
/// AsyncGeneratorAwaitReturn specify: the body runs when a request finds it suspended, a
/// `yield` settles the oldest request's promise and goes on with the next request at once if
/// there is one, an `await` in the body resumes it from the awaited promise's reaction job (the
/// body is polled with a waker that resumes it), and a done generator settles the requests
/// left. So the order of jobs is the one Node.js produces.
///
/// `for await` over arrays and other sync iterables goes through an async-from-sync iterator
/// (CreateAsyncFromSyncIterator): each value is resolved to a promise and its result settles a
/// promise one job later.
pub mod __tsr_agen {
    #![allow(dead_code)]

    use super::__tsr_async::Promise;
    use super::__tsr_error::Error;
    use super::__tsr_gen::{Gen, Resume, Step};
    use ::core::future::Future;
    use ::core::pin::Pin;
    use ::core::task::{Context, Poll, Waker};
    use ::std::boxed::Box;
    use ::std::collections::VecDeque;
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
    use ::std::task::Wake;
    use ::std::vec::Vec;

    /// How Node.js runs the entry module's code, for requests the host makes.
    const ENTRY: super::__tsr_async::Entry = super::__tsr_async::Entry::PromiseJob;

    type Body<R> = Pin<Box<dyn Future<Output = Result<R, Error>> + Send>>;

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What passes between an async generator object and its suspended body.
    struct Channel<T, R, N> {
        yielded: Option<T>,
        resume: Option<Result<Resume<N, R>, Error>>,
        forwarded: bool,
    }

    /// The body's end of its channel.
    pub struct Co<T, R = (), N = ()>(Arc<Mutex<Channel<T, R, N>>>);

    impl<T, R, N> Co<T, R, N> {
        pub fn forward_return(&self) {
            lock(&self.0).forwarded = true;
        }

        /// `yield value` (of a value already awaited): suspends the body, and resolves to how
        /// it is resumed.
        fn yield_value(&self, value: T) -> Suspend<T, R, N> {
            Suspend {
                channel: self.0.clone(),
                value: Some(value),
            }
        }

        pub async fn suspend(&self, value: T) -> Resume<N, R> {
            self.yield_value(value).await.unwrap_or_else(Resume::Throw)
        }

        /// V8 resumes a yield* delegate via next(reason) when a return promise
        /// rejects. Only an explicit throw request calls the delegate's throw.
        pub async fn delegate<I>(
            &self,
            value: T,
            sent: fn(N) -> I,
            rejected: fn(Error) -> I,
        ) -> Resume<I, R> {
            match self.yield_value(value).await {
                Ok(Resume::Next(input)) => Resume::Next(sent(input)),
                Ok(Resume::Return(result)) => Resume::Return(result),
                Ok(Resume::Throw(error)) => Resume::Throw(error),
                Err(error) => Resume::Next(rejected(error)),
            }
        }
    }

    /// The future of one `yield`: pending once (holding the yielded value), then resumed.
    struct Suspend<T, R, N> {
        channel: Arc<Mutex<Channel<T, R, N>>>,
        value: Option<T>,
    }

    impl<T, R, N> Unpin for Suspend<T, R, N> {}

    impl<T, R, N> Future for Suspend<T, R, N> {
        type Output = Result<Resume<N, R>, Error>;

        fn poll(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Self::Output> {
            match self.value.take() {
                Some(value) => {
                    lock(&self.channel).yielded = Some(value);
                    Poll::Pending
                }
                None => Poll::Ready(
                    lock(&self.channel)
                        .resume
                        .take()
                        .expect("an async generator body resumes with a completion"),
                ),
            }
        }
    }

    /// What settles the promise of a request with its iterator result (or error), in the job
    /// in which JavaScript resolves the request's promise.
    type Settle<T, R> = Box<dyn FnOnce(Result<Step<T, R>, Error>) + Send>;

    // Defer subscribing until this request reaches the front, preserving the order of
    // reactions on a shared promise. Conversion to an optional return needs no extra job.
    type Reaction<R> = Box<dyn FnOnce(Result<R, Error>) + Send>;
    type AwaitReturn<R> = Box<dyn FnOnce(Reaction<R>) + Send>;

    /// An async iterator: what `next(value)`, `return(value)` and `throw(error)` do.
    trait Source<T, R, N>: Send + Sync {
        // A method can throw before returning a promise. Only a returned
        // promise goes through the caller's await and its reaction job.
        fn resume(&self, how: Resume<N, R>, settle: Settle<T, R>) -> Result<(), Error>;
        fn forwarded_return(&self) -> bool;

        fn promised_return(&self, _: AwaitReturn<R>, _: Settle<T, R>) -> Result<(), Error> {
            Err(Error::new(
                "TypeError",
                "Expected an async generator".encode_utf16().collect(),
            ))
        }

        fn has_return(&self) -> bool {
            true
        }

        /// `[Symbol.asyncIterator]()` of an iterable that is not an iterator itself.
        fn iterate(&self) -> Option<Result<AsyncGen<T, R, N>, Error>> {
            None
        }
    }

    /// What makes each iterator of an async iterable that is not one itself.
    type Factory<T, R, N> = Box<dyn Fn() -> Result<AsyncGen<T, R, N>, Error> + Send + Sync>;

    struct Iterable<T, R, N> {
        factory: Factory<T, R, N>,
        /// The iterator a request without `iterate` reads (none in a program).
        current: Mutex<Option<AsyncGen<T, R, N>>>,
    }

    impl<T, R, N> Iterable<T, R, N> {
        fn current(&self) -> Result<AsyncGen<T, R, N>, Error> {
            let mut current = lock(&self.current);
            Ok(match &*current {
                Some(iterator) => iterator.clone(),
                None => current.insert((self.factory)()?).clone(),
            })
        }
    }

    impl<T, R, N> Source<T, R, N> for Iterable<T, R, N>
    where
        T: Send + 'static,
        R: Send + 'static,
        N: Send + 'static,
    {
        fn resume(&self, how: Resume<N, R>, settle: Settle<T, R>) -> Result<(), Error> {
            self.current()?.0.resume(how, settle)
        }

        fn forwarded_return(&self) -> bool {
            self.current()
                .is_ok_and(|iterator| iterator.0.forwarded_return())
        }

        fn iterate(&self) -> Option<Result<AsyncGen<T, R, N>, Error>> {
            Some((self.factory)())
        }
    }

    /// An object literal's methods return their own promises. Observing the settlement
    /// directly avoids inserting another promise reaction before the loop resumes.
    pub type Method<A, U> = Arc<dyn Fn(A) -> Result<Promise<U>, Error> + Send + Sync>;

    struct Methods<U, T, R, N> {
        next: Method<N, U>,
        ret: Option<Method<R, U>>,
        throw: Option<Method<Error, U>>,
        map: fn(U) -> Step<T, R>,
    }

    impl<U, T, R, N> Source<T, R, N> for Methods<U, T, R, N>
    where
        U: Clone + Send + 'static,
        T: 'static,
        R: Default + 'static,
    {
        fn forwarded_return(&self) -> bool {
            self.ret.is_none()
        }

        fn has_return(&self) -> bool {
            self.ret.is_some()
        }

        fn resume(&self, how: Resume<N, R>, settle: Settle<T, R>) -> Result<(), Error> {
            let map = self.map;
            let result = match (how, &self.throw) {
                (Resume::Next(sent), _) => (self.next)(sent)?,
                (Resume::Return(value), _) => match &self.ret {
                    Some(ret) => ret(value)?,
                    None => {
                        settle(Ok(Step::Done(value)));
                        return Ok(());
                    }
                },
                (Resume::Throw(error), Some(throw)) => throw(error)?,
                (Resume::Throw(_), None) => {
                    let missing = || {
                        Error::new(
                            "TypeError",
                            "The iterator does not provide a 'throw' method."
                                .encode_utf16()
                                .collect(),
                        )
                    };
                    let Some(ret) = &self.ret else {
                        return Err(missing());
                    };
                    ret(R::default())?.observe(move |outcome| {
                        settle(Err(outcome.err().unwrap_or_else(missing)));
                    });
                    return Ok(());
                }
            };
            result.observe(move |outcome| settle(outcome.map(map)));
            Ok(())
        }
    }

    /// An async generator object, or another async iterator compiled as one: a shared handle,
    /// and the node the cycle collector sees for an async generator object.
    pub struct AsyncGen<T, R = (), N = ()>(Arc<dyn Source<T, R, N>>, GenNode);

    impl<T, R, N> Clone for AsyncGen<T, R, N> {
        fn clone(&self) -> Self {
            Self(self.0.clone(), self.1.clone())
        }
    }

    // @object-cycles

    // @suspended-frames
    /// What the cycle collector sees of an async generator object, and traces through its
    /// suspended body: nothing unless the program has objects on reference cycles, which
    /// replaces these with `async_generator_cycles.rs`.
    #[derive(Clone, Default)]
    struct GenNode;
    type GenFrame = ::core::marker::PhantomData<()>;

    fn generator_node<T, R, N>(_: &Arc<Generator<T, R, N>>) -> GenNode {
        GenNode
    }

    /// The promise a request settles, as the collector traces it from the generator's queue.
    type Requested = ::core::marker::PhantomData<()>;

    /// Notes the promise the request being made settles, for the generator queueing it.
    fn requesting<U: Clone + Send + 'static>(_: &Promise<U>) {}

    /// The promise noted by `requesting`, taken once.
    fn requested() -> Requested {
        ::core::marker::PhantomData
    }
    // @suspended-frames-end

    /// Async generator objects compare by identity.
    impl<T, R, N> PartialEq for AsyncGen<T, R, N> {
        fn eq(&self, other: &Self) -> bool {
            ::core::ptr::addr_eq(Arc::as_ptr(&self.0), Arc::as_ptr(&other.0))
        }
    }

    impl<T, R, N> ::core::fmt::Debug for AsyncGen<T, R, N> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("[object AsyncGenerator]")
        }
    }

    impl<T, R, N> AsyncGen<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// An async generator whose body `start` makes from its end of the channel.
        pub fn new<B, F>(start: B) -> Self
        where
            B: FnOnce(Co<T, R, N>) -> F,
            F: Future<Output = Result<R, Error>> + Send + 'static,
        {
            Self::of_generator(Self::generator(start))
        }

        /// An async generator object, before it is wrapped as a handle.
        fn generator<B, F>(start: B) -> Arc<Generator<T, R, N>>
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
            Arc::new_cyclic(|this| Generator {
                machine: Mutex::new(Machine {
                    state: State::Start,
                    queue: VecDeque::new(),
                    body: Some(body),
                    frame: Default::default(),
                }),
                channel,
                this: this.clone(),
                buffered: ::core::sync::atomic::AtomicBool::new(false),
                mark: ::core::sync::atomic::AtomicU32::new(0),
            })
        }

        fn of_generator(generator: Arc<Generator<T, R, N>>) -> Self {
            let node = generator_node(&generator);
            Self(generator, node)
        }

        /// `next(value)`, `return(value)` or `throw(error)`: a promise of the iterator
        /// result, as `map` makes it (`Step`, or the value or `undefined`).
        pub fn request<U: Clone + Send + 'static>(
            &self,
            how: Resume<N, R>,
            map: fn(Step<T, R>) -> U,
        ) -> Result<Promise<U>, Error> {
            // Called by the host: the loop runs until the request is served.
            if !super::__tsr_async::running() {
                return super::__tsr_async::run_sync_in(ENTRY, || self.request(how, map));
            }
            let promise = Promise::pending();
            let target = promise.clone();
            requesting(&promise);
            let resumed = self.0.resume(
                how,
                Box::new(move |outcome| match outcome {
                    Ok(step) => target.resolve_value(map(step)),
                    Err(error) => target.reject(error),
                }),
            );
            // Another iterator queues no request.
            let _ = requested();
            resumed?;
            Ok(promise)
        }

        pub fn request_return<V, U>(
            &self,
            value: Promise<V>,
            map: fn(Step<T, R>) -> U,
        ) -> Result<Promise<U>, Error>
        where
            V: Clone + Send + Into<R> + 'static,
            U: Clone + Send + 'static,
        {
            if !super::__tsr_async::running() {
                return super::__tsr_async::run_sync_in(ENTRY, || self.request_return(value, map));
            }
            let promise = Promise::pending();
            let target = promise.clone();
            requesting(&promise);
            let resumed = self.0.promised_return(
                Box::new(move |resume| {
                    value.subscribe(Box::new(move |result| resume(result.map(Into::into))))
                }),
                Box::new(move |outcome| match outcome {
                    Ok(step) => target.resolve_value(map(step)),
                    Err(error) => target.reject(error),
                }),
            );
            let _ = requested();
            resumed?;
            Ok(promise)
        }

        /// `next()`: a promise of the iterator result.
        pub fn next(&self) -> Result<Promise<Step<T, R>>, Error> {
            self.request(Resume::Next(N::default()), ::core::convert::identity)
        }

        pub fn from_methods<U: Clone + Send + 'static>(
            next: Method<N, U>,
            ret: Option<Method<R, U>>,
            throw: Option<Method<Error, U>>,
            map: fn(U) -> Step<T, R>,
        ) -> Self {
            Self(
                Arc::new(Methods {
                    next,
                    ret,
                    throw,
                    map,
                }),
                Default::default(),
            )
        }

        pub fn forwarded_return(&self) -> bool {
            self.0.forwarded_return()
        }

        /// An async iterable that is not an iterator (an object whose
        /// `[Symbol.asyncIterator]()` makes one): each iteration asks `factory` for its own.
        pub fn iterable(
            factory: impl Fn() -> Result<Self, Error> + Send + Sync + 'static,
        ) -> Self {
            Self(
                Arc::new(Iterable {
                    factory: Box::new(factory),
                    current: Mutex::new(None),
                }),
                Default::default(),
            )
        }

        /// `[Symbol.asyncIterator]()`: a new iterator of an iterable, or the iterator itself.
        pub fn iterate(&self) -> Result<Self, Error> {
            self.0.iterate().unwrap_or_else(|| Ok(self.clone()))
        }

        pub fn finish(&self) -> Result<Promise<Step<T, R>>, Error> {
            self.request(Resume::Return(R::default()), ::core::convert::identity)
        }

        /// AsyncIteratorClose skips the await entirely when there is no return method.
        pub fn close(&self) -> Result<Option<Promise<Step<T, R>>>, Error> {
            self.0.has_return().then(|| self.finish()).transpose()
        }
    }

    impl<T: Clone + Send + 'static> AsyncGen<T> {
        /// `for await` over an array of values.
        pub fn from_values(items: Vec<T>) -> Self {
            Self::from_sync(Gen::from_vec(items), Promise::resolved)
        }

        /// `for await` over an array of promises.
        pub fn from_promises(items: Vec<Promise<T>>) -> Self {
            Self::from_sync(Gen::from_vec(items), Promise::adopt)
        }
    }

    impl<T, R, N> AsyncGen<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// `yield*` over an array of values, in a generator returning `R` and sent `N`.
        pub fn from_values_in(items: Vec<T>) -> Self {
            Self::from_sync(Gen::from_items(items), Promise::resolved)
        }

        /// `yield*` over an array of promises, in a generator returning `R` and sent `N`.
        pub fn from_promises_in(items: Vec<Promise<T>>) -> Self {
            Self::from_sync(Gen::from_items(items), Promise::adopt)
        }

        /// `for await` or `yield*` over a sync iterator of values.
        pub fn from_iterator(iterator: Gen<T, R, N>) -> Self {
            Self::from_sync(iterator, Promise::resolved)
        }

        /// `for await` or `yield*` over a sync iterator of promises.
        pub fn from_promise_iterator(iterator: Gen<Promise<T>, R, N>) -> Self {
            Self::from_sync(iterator, Promise::adopt)
        }

        /// An async-from-sync iterator whose values `wrap` resolves to promises.
        fn from_sync<P: Send + 'static>(iterator: Gen<P, R, N>, wrap: fn(P) -> Promise<T>) -> Self {
            Self(Arc::new(FromSync {
                iterator,
                wrap,
                return_value: ::core::convert::identity,
                complete: |value, settle| {
                    Promise::resolved(value).subscribe(Box::new(move |outcome| {
                        settle(outcome.map(Step::Done));
                    }));
                },
            }), Default::default())
        }

        /// Subscribe to a promised completion directly. Wrapping the promise as
        /// ordinary data would hide cleanup failures and resume the loop early.
        pub fn from_completing_iterator<P: Send + 'static, U: Clone + Send + 'static>(
            iterator: Gen<P, Option<Promise<U>>, N>,
            wrap: fn(P) -> Promise<T>,
            return_value: fn(R) -> Option<Promise<U>>,
        ) -> Self
        where
            R: From<U>,
        {
            Self(Arc::new(FromSync {
                iterator,
                wrap,
                return_value,
                complete: |value, settle| {
                    if let Some(promise) = value {
                        promise.subscribe(Box::new(move |outcome| {
                            settle(outcome.map(|value| Step::Done(R::from(value))));
                        }));
                    } else {
                        Promise::resolved(R::default()).subscribe(Box::new(move |outcome| {
                            settle(outcome.map(Step::Done));
                        }));
                    }
                },
            }), Default::default())
        }
    }

    enum State {
        /// Created; the body has not started (`suspended-start`).
        Start,
        /// Suspended at a `yield` (`suspended-yield`).
        Suspended,
        /// Running or awaiting (`executing`).
        Executing,
        /// Done, settling the requests left (`draining-queue`).
        Draining,
        /// Done (`completed`).
        Completed,
    }

    /// A request (AsyncGeneratorRequest): its completion, taken when the body resumes with
    /// it, and what settles its promise.
    struct Request<T, R, N> {
        completion: Option<Resume<N, AwaitReturn<R>>>,
        settle: Settle<T, R>,
        /// The promise `settle` settles, which it holds once.
        promise: Requested,
    }

    struct Machine<T, R, N> {
        state: State,
        queue: VecDeque<Request<T, R, N>>,
        /// The body, out while it is being polled.
        body: Option<Body<R>>,
        /// What the body holds that the cycle collector traces (dropped once it is done).
        frame: GenFrame,
    }

    /// An async generator object.
    struct Generator<T, R, N> {
        machine: Mutex<Machine<T, R, N>>,
        channel: Arc<Mutex<Channel<T, R, N>>>,
        this: Weak<Self>,
        /// Whether the generator is in a candidate buffer of the cycle collector.
        buffered: ::core::sync::atomic::AtomicBool,
        /// Its number plus one in the running collection, 0 outside one.
        mark: ::core::sync::atomic::AtomicU32,
    }

    impl<T, R, N> Source<T, R, N> for Generator<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        fn forwarded_return(&self) -> bool {
            lock(&self.channel).forwarded
        }

        fn promised_return(
            &self,
            value: AwaitReturn<R>,
            settle: Settle<T, R>,
        ) -> Result<(), Error> {
            let mut machine = lock(&self.machine);
            machine.queue.push_back(Request {
                completion: Some(Resume::Return(value)),
                settle,
                promise: requested(),
            });
            match machine.state {
                State::Start | State::Completed => {
                    machine.state = State::Draining;
                    machine.body = None;
                    machine.frame = Default::default();
                    drop(machine);
                    self.await_return();
                }
                State::Suspended => {
                    drop(machine);
                    self.resume_front();
                }
                State::Executing | State::Draining => {}
            }
            Ok(())
        }

        fn resume(&self, how: Resume<N, R>, settle: Settle<T, R>) -> Result<(), Error> {
            let mut machine = lock(&self.machine);
            match how {
                Resume::Next(sent) => {
                    if matches!(machine.state, State::Completed) {
                        drop(machine);
                        settle(Ok(Step::Done(R::default())));
                        return Ok(());
                    }
                    machine.queue.push_back(Request {
                        completion: Some(Resume::Next(sent)),
                        settle,
                        promise: requested(),
                    });
                    if matches!(machine.state, State::Start | State::Suspended) {
                        drop(machine);
                        self.resume_front();
                    }
                }
                Resume::Return(value) => {
                    drop(machine);
                    return self.promised_return(
                        Box::new(move |resume| Promise::resolved(value).subscribe(resume)),
                        settle,
                    );
                }
                Resume::Throw(error) => {
                    if matches!(machine.state, State::Start) {
                        machine.state = State::Completed;
                        machine.body = None;
                        machine.frame = Default::default();
                    }
                    if matches!(machine.state, State::Completed) {
                        drop(machine);
                        settle(Err(error));
                        return Ok(());
                    }
                    machine.queue.push_back(Request {
                        completion: Some(Resume::Throw(error)),
                        settle,
                        promise: requested(),
                    });
                    if matches!(machine.state, State::Suspended) {
                        drop(machine);
                        self.resume_front();
                    }
                }
            }
            Ok(())
        }
    }

    impl<T, R, N> Wake for Generator<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// An awaited promise settled: the body goes on.
        fn wake(self: Arc<Self>) {
            self.poll_body();
        }
    }

    impl<T, R, N> Generator<T, R, N>
    where
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// AsyncGeneratorResume with the oldest request's completion.
        fn resume_front(&self) {
            {
                let mut machine = lock(&self.machine);
                let started = !matches!(machine.state, State::Start);
                machine.state = State::Executing;
                let completion = machine
                    .queue
                    .front_mut()
                    .and_then(|request| request.completion.take())
                    .expect("a request to resume with");
                // The value sent to a body that has not started is dropped.
                drop(machine);
                if started && !self.resume_yield(completion) {
                    return;
                }
            }
            self.poll_body();
        }

        /// Keep return rejections distinct from explicit throw requests until
        /// the suspension point decides how to resume.
        fn resume_yield(&self, completion: Resume<N, AwaitReturn<R>>) -> bool {
            let how = match completion {
                Resume::Next(sent) => Resume::Next(sent),
                Resume::Throw(error) => Resume::Throw(error),
                Resume::Return(subscribe) => {
                    if let Some(this) = self.this.upgrade() {
                        subscribe(Box::new(move |result| {
                            lock(&this.channel).resume = Some(result.map(Resume::Return));
                            this.poll_body();
                        }));
                    }
                    return false;
                }
            };
            lock(&self.channel).resume = Some(Ok(how));
            true
        }

        /// Runs the body until it yields, awaits or completes.
        fn poll_body(&self) {
            let Some(this) = self.this.upgrade() else {
                return;
            };
            let waker = Waker::from(this.clone());
            loop {
                let Some(mut body) = lock(&self.machine).body.take() else {
                    return;
                };
                // An `await` in the body holds the generator through the waker.
                super::__tsr_async::enter_waiting(&this, &waker);
                let polled = body.as_mut().poll(&mut Context::from_waker(&waker));
                super::__tsr_async::leave_waiting();
                match polled {
                    Poll::Pending => {
                        let yielded = lock(&self.channel).yielded.take();
                        let mut machine = lock(&self.machine);
                        machine.body = Some(body);
                        // Awaiting: the awaited promise's reaction resumes the body.
                        let Some(value) = yielded else {
                            return;
                        };
                        // AsyncGeneratorYield: the oldest request is done; the body goes on
                        // with the next one at once, or suspends.
                        let request = machine
                            .queue
                            .pop_front()
                            .expect("a request is running the body");
                        let next = machine
                            .queue
                            .front_mut()
                            .map(|front| front.completion.take().expect("a pending request"));
                        if next.is_none() {
                            machine.state = State::Suspended;
                        }
                        drop(machine);
                        (request.settle)(Ok(Step::Yield(value)));
                        let Some(completion) = next else {
                            return;
                        };
                        if !self.resume_yield(completion) {
                            return;
                        }
                    }
                    Poll::Ready(outcome) => {
                        {
                            let mut machine = lock(&self.machine);
                            machine.state = State::Draining;
                            machine.frame = Default::default();
                        }
                        self.complete_step(outcome.map(Step::Done));
                        self.drain_queue();
                        return;
                    }
                }
            }
        }

        /// AsyncGeneratorCompleteStep: settles the oldest request's promise.
        fn complete_step(&self, outcome: Result<Step<T, R>, Error>) {
            let request = lock(&self.machine)
                .queue
                .pop_front()
                .expect("a request to complete");
            (request.settle)(outcome);
        }

        /// AsyncGeneratorDrainQueue: settles the requests left once the body is done.
        fn drain_queue(&self) {
            loop {
                let mut machine = lock(&self.machine);
                let Some(front) = machine.queue.front_mut() else {
                    machine.state = State::Completed;
                    return;
                };
                match front.completion.take() {
                    Some(Resume::Return(value)) => {
                        front.completion = Some(Resume::Return(value));
                        drop(machine);
                        self.await_return();
                        return;
                    }
                    Some(Resume::Throw(error)) => {
                        drop(machine);
                        self.complete_step(Err(error));
                    }
                    _ => {
                        drop(machine);
                        self.complete_step(Ok(Step::Done(R::default())));
                    }
                }
            }
        }

        /// AsyncGeneratorAwaitReturn: a `return(value)` request of a done generator settles
        /// once `value` is awaited.
        fn await_return(&self) {
            let value = {
                let mut machine = lock(&self.machine);
                let front = machine.queue.front_mut().expect("a return request");
                match front.completion.take() {
                    Some(Resume::Return(value)) => value,
                    _ => ::core::unreachable!("the oldest request returns"),
                }
            };
            let Some(this) = self.this.upgrade() else {
                return;
            };
            value(Box::new(move |outcome| {
                lock(&this.channel).forwarded = true;
                this.complete_step(outcome.map(Step::Done));
                this.drain_queue();
            }));
        }
    }

    /// An async-from-sync iterator (CreateAsyncFromSyncIterator).
    struct FromSync<P, T, Q, R, N> {
        iterator: Gen<P, Q, N>,
        wrap: fn(P) -> Promise<T>,
        return_value: fn(R) -> Q,
        complete: fn(Q, Settle<T, R>),
    }

    impl<P, T, Q, R, N> FromSync<P, T, Q, R, N>
    where
        P: Send + 'static,
        Q: Default + Send + 'static,
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        /// AsyncFromSyncIteratorContinuation: the result settles in the reaction job of the
        /// (yielded or returned) value's promise; when it rejects (with `close`), the sync
        /// iterator is closed first.
        fn continuation(&self, step: Step<P, Q>, close: bool, settle: Settle<T, R>) {
            let value = match step {
                Step::Done(value) => {
                    (self.complete)(value, settle);
                    return;
                }
                Step::Yield(value) => value,
            };
            let iterator = self.iterator.clone();
            (self.wrap)(value).subscribe(Box::new(move |outcome| match outcome {
                Ok(value) => settle(Ok(Step::Yield(value))),
                Err(error) => {
                    if close && iterator.has_return() {
                        // IteratorClose with a throw completion: its own failure is ignored.
                        let _ = iterator.finish();
                    }
                    settle(Err(error));
                }
            }));
        }
    }

    impl<P, T, Q, R, N> Source<T, R, N> for FromSync<P, T, Q, R, N>
    where
        P: Send + 'static,
        Q: Default + Send + 'static,
        T: Clone + Send + 'static,
        R: Clone + Default + Send + 'static,
        N: Default + Send + 'static,
    {
        fn forwarded_return(&self) -> bool {
            self.iterator.forwarded_return()
        }

        fn resume(&self, how: Resume<N, R>, settle: Settle<T, R>) -> Result<(), Error> {
            let (step, close) = match how {
                Resume::Next(sent) => (self.iterator.step(sent), true),
                // Without return(), the wrapper resolves immediately. Only a
                // real method result goes through the continuation job.
                Resume::Return(value) if !self.iterator.has_return() => {
                    settle(Ok(Step::Done(value)));
                    return Ok(());
                }
                Resume::Return(value) => (self.iterator.ret((self.return_value)(value)), false),
                // An array iterator has no `throw()`: TypeError (closing it does nothing).
                Resume::Throw(error) => (self.iterator.throw(error), true),
            };
            match step {
                Ok(step) => self.continuation(step, close, settle),
                Err(error) => settle(Err(error)),
            }
            Ok(())
        }
    }
}
