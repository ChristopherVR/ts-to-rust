    /// What other threads deliver besides host operations (signals, standard input): callbacks
    /// that run in the loop's poll phase, in the order they arrived.
    struct Outside {
        events: VecDeque<Job>,
        /// An event the loop must not end before is expected (a read of standard input).
        awaited: bool,
    }

    static OUTSIDE: Mutex<Outside> = Mutex::new(Outside {
        events: VecDeque::new(),
        awaited: false,
    });
    static ARRIVED: Condvar = Condvar::new();
    /// Whether the program takes outside events at all.
    static LISTENING: AtomicBool = AtomicBool::new(false);

    /// Has the loop take outside events.
    pub fn listen_outside() {
        LISTENING.store(true, Ordering::SeqCst);
    }

    /// Whether the loop must wait for an outside event before it can end.
    pub fn await_outside(awaited: bool) {
        lock(&OUTSIDE).awaited = awaited;
        ARRIVED.notify_all();
    }

    /// Delivers a callback from any thread: the loop runs it in its poll phase, and an error
    /// it returns is uncaught.
    pub fn post_outside(callback: impl FnOnce() -> Result<(), Error> + Send + 'static) {
        lock(&OUTSIDE).events.push_back(Box::new(move || {
            if let Err(error) = callback() {
                uncaught(&error);
            }
        }));
        ARRIVED.notify_all();
    }

    /// The program has ended: what arrives, or would, no longer keeps the loop running.
    fn halt_outside() {
        LISTENING.store(false, Ordering::SeqCst);
        let events = {
            let mut outside = lock(&OUTSIDE);
            outside.awaited = false;
            ::core::mem::take(&mut outside.events)
        };
        // (Dropped outside the lock, as what a callback holds may post.)
        drop(events);
    }

    fn next_outside() -> Option<Job> {
        if !LISTENING.load(Ordering::SeqCst) {
            return None;
        }
        lock(&OUTSIDE).events.pop_front()
    }

    fn outside_awaited() -> bool {
        LISTENING.load(Ordering::SeqCst) && lock(&OUTSIDE).awaited
    }

    /// Waits until an outside event arrives, the host operation finishes or `deadline` passes.
    #[cfg(not(target_arch = "wasm32"))]
    fn wait_outside(host: Option<&HostSlot>, deadline: Option<Instant>) {
        let mut outside = lock(&OUTSIDE);
        while outside.events.is_empty() && !host.is_some_and(HostSlot::finished) {
            outside = match deadline {
                Some(deadline) => {
                    let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                        return;
                    };
                    ARRIVED
                        .wait_timeout(outside, left)
                        .unwrap_or_else(::std::sync::PoisonError::into_inner)
                        .0
                }
                None => ARRIVED
                    .wait(outside)
                    .unwrap_or_else(::std::sync::PoisonError::into_inner),
            };
        }
    }

