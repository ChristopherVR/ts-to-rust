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
/// `return()` (`finish`) resumes a suspended body with a return completion: the suspended
/// `yield` resolves to `true`, and the body returns from that point, running its `finally`
/// blocks (which may yield again, as in JavaScript).
pub mod __tsr_gen {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::core::future::Future;
    use ::core::pin::Pin;
    use ::core::task::{Context, Poll, Waker};
    use ::std::boxed::Box;
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
    use ::std::vec::Vec;

    type Body = Pin<Box<dyn Future<Output = Result<(), Error>> + Send>>;

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What passes between a generator object and its suspended body: the value a `yield`
    /// gives out, and whether the body is resumed to return.
    struct Channel<T> {
        yielded: Option<T>,
        returning: bool,
    }

    /// The body's end of its channel.
    pub struct Co<T>(Arc<Mutex<Channel<T>>>);

    impl<T> Co<T> {
        /// `yield value`: suspends the body. Resolves to `true` when the generator is resumed by
        /// `return()`, and the body must then return.
        pub fn suspend(&self, value: T) -> Suspend<T> {
            Suspend {
                channel: self.0.clone(),
                value: Some(value),
            }
        }
    }

    /// The future of one `yield`: pending once (holding the yielded value), then resumed.
    pub struct Suspend<T> {
        channel: Arc<Mutex<Channel<T>>>,
        value: Option<T>,
    }

    impl<T> Unpin for Suspend<T> {}

    impl<T> Future for Suspend<T> {
        type Output = bool;

        fn poll(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<bool> {
            match self.value.take() {
                Some(value) => {
                    lock(&self.channel).yielded = Some(value);
                    Poll::Pending
                }
                None => Poll::Ready(lock(&self.channel).returning),
            }
        }
    }

    enum State {
        /// Created; the body has not started (`suspendedStart`).
        Start(Body),
        /// Suspended at a `yield` (`suspendedYield`).
        Suspended(Body),
        /// Returned or threw (`completed`).
        Done,
    }

    struct Inner<T> {
        state: State,
        channel: Arc<Mutex<Channel<T>>>,
    }

    /// A generator object: a shared handle, so copies alias one generator.
    pub struct Gen<T>(Arc<Mutex<Inner<T>>>);

    impl<T> Clone for Gen<T> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    /// Generator objects compare by identity.
    impl<T> PartialEq for Gen<T> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<T> ::core::fmt::Debug for Gen<T> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("[object Generator]")
        }
    }

    impl<T: Send + 'static> Gen<T> {
        /// A generator whose body `start` makes from its end of the channel.
        pub fn new<B, F>(start: B) -> Self
        where
            B: FnOnce(Co<T>) -> F,
            F: Future<Output = Result<(), Error>> + Send + 'static,
        {
            let channel = Arc::new(Mutex::new(Channel {
                yielded: None,
                returning: false,
            }));
            let body: Body = Box::pin(start(Co(channel.clone())));
            Self(Arc::new(Mutex::new(Inner {
                state: State::Start(body),
                channel,
            })))
        }

        /// An iterator over a copy of an array's elements.
        pub fn from_vec(items: Vec<T>) -> Self {
            Self::new(|co| async move {
                for item in items {
                    if co.suspend(item).await {
                        break;
                    }
                }
                Ok(())
            })
        }

        /// `next()`: the next value, or `None` once the generator is done. A body that throws
        /// fails the call and completes the generator.
        pub fn next(&self) -> Result<Option<T>, Error> {
            self.resume(false)
        }

        /// `return()`: completes the generator, running the `finally` blocks around the `yield`
        /// it is suspended at. `Some` when a `finally` block yields instead (the generator
        /// stays suspended).
        pub fn finish(&self) -> Result<Option<T>, Error> {
            self.resume(true)
        }

        /// Every value left (spread, `Array.from`).
        pub fn drain(&self) -> Result<Vec<T>, Error> {
            let mut items = Vec::new();
            while let Some(item) = self.next()? {
                items.push(item);
            }
            Ok(items)
        }

        fn resume(&self, returning: bool) -> Result<Option<T>, Error> {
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
            let mut body = match ::core::mem::replace(&mut inner.state, State::Done) {
                State::Done => return Ok(None),
                // `return()` before the body starts completes it without running it.
                State::Start(_) if returning => return Ok(None),
                State::Start(body) | State::Suspended(body) => body,
            };
            lock(&inner.channel).returning = returning;
            match body.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
                Poll::Pending => {
                    let value = lock(&inner.channel)
                        .yielded
                        .take()
                        .expect("a generator body suspends only at yield");
                    inner.state = State::Suspended(body);
                    Ok(Some(value))
                }
                Poll::Ready(outcome) => outcome.map(|()| None),
            }
        }
    }
}
