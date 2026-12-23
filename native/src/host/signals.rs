/// `process.on('SIGINT' | 'SIGTERM' | 'SIGUSR1' | ..., listener)`, embedded in generated code
/// that listens for signals (see docs/language/host-apis.md#signals).
///
/// As in Node.js, a listener takes the place of the signal's default action, does not keep the
/// event loop running, and runs from the loop. Without listeners (none added yet, or all
/// removed) a signal ends the process. On Unix the signals are the operating system's; on
/// Windows, as in libuv, Ctrl+C is `SIGINT`, Ctrl+Break is `SIGBREAK` and closing the console
/// window is `SIGHUP`, a new size of the console window is `SIGWINCH`, and the other signals
/// never arrive.
pub mod __tsr_host_signals {
    #![allow(dead_code)]

    use ::std::sync::{Arc, Mutex, MutexGuard};
    use ::std::vec::Vec;

    #[cfg(target_arch = "wasm32")]
    compile_error!("process signal listeners are not supported on wasm32");

    type Outcome = Result<(), super::__tsr_error::Error>;

    /// A listener function: its identity (what `off` matches) and its call.
    pub trait Listener: Send + Sync + 'static {
        fn identity(&self) -> usize;
        fn call(&self, name: &str, number: f64) -> Outcome;
    }

    type Plain = super::__tsr_func::Func<dyn Fn() -> Outcome + Send + Sync>;
    type Named = super::__tsr_func::Func<dyn Fn(Vec<u16>) -> Outcome + Send + Sync>;
    type Numbered = super::__tsr_func::Func<dyn Fn(Vec<u16>, f64) -> Outcome + Send + Sync>;
    type Promised = Result<super::__tsr_async::Promise<()>, super::__tsr_error::Error>;
    type PlainAsync = super::__tsr_func::Func<dyn Fn() -> Promised + Send + Sync>;
    type NamedAsync = super::__tsr_func::Func<dyn Fn(Vec<u16>) -> Promised + Send + Sync>;
    type NumberedAsync = super::__tsr_func::Func<dyn Fn(Vec<u16>, f64) -> Promised + Send + Sync>;

    fn units(name: &str) -> Vec<u16> {
        name.encode_utf16().collect()
    }

    // @helper host_signals_plain
    impl Listener for Plain {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, _: &str, _: f64) -> Outcome {
            (self.0)()
        }
    }
    // @end-helper

    // @helper host_signals_named
    impl Listener for Named {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, name: &str, _: f64) -> Outcome {
            (self.0)(units(name))
        }
    }
    // @end-helper

    // @helper host_signals_numbered
    impl Listener for Numbered {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, name: &str, number: f64) -> Outcome {
            (self.0)(units(name), number)
        }
    }
    // @end-helper

    // An async listener's promise is ignored: its rejection is unhandled.
    // @helper host_signals_plain_async
    impl Listener for PlainAsync {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, _: &str, _: f64) -> Outcome {
            (self.0)().map(|_| ())
        }
    }
    // @end-helper

    // @helper host_signals_named_async
    impl Listener for NamedAsync {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, name: &str, _: f64) -> Outcome {
            (self.0)(units(name)).map(|_| ())
        }
    }
    // @end-helper

    // @helper host_signals_numbered_async
    impl Listener for NumberedAsync {
        fn identity(&self) -> usize {
            self.identity()
        }
        fn call(&self, name: &str, number: f64) -> Outcome {
            (self.0)(units(name), number).map(|_| ())
        }
    }
    // @end-helper

    struct Registration {
        /// Node.js's number of the signal.
        number: i32,
        id: u64,
        once: bool,
        call: Arc<dyn Listener>,
    }

    static LISTENERS: Mutex<(u64, Vec<Registration>)> = Mutex::new((0, Vec::new()));

    fn listeners() -> MutexGuard<'static, (u64, Vec<Registration>)> {
        LISTENERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// The signal's name and Node.js's number for it (the front end only passes these names).
    /// `SIGWINCH` is Windows's 28 there; the other signals Windows does not have never arrive,
    /// and are only told apart.
    fn signal(name: &[u16]) -> (&'static str, i32) {
        match ::std::string::String::from_utf16_lossy(name).as_str() {
            "SIGHUP" => ("SIGHUP", 1),
            "SIGINT" => ("SIGINT", 2),
            "SIGQUIT" => ("SIGQUIT", 3),
            "SIGTERM" => ("SIGTERM", 15),
            "SIGBREAK" => ("SIGBREAK", BREAK),
            other => *NUMBERS
                .iter()
                .find(|(name, _)| *name == other)
                .unwrap_or_else(|| ::std::unreachable!("no listeners for {other}")),
        }
    }

    /// `SIGBREAK` is Windows's 21, which is another signal's number elsewhere.
    const BREAK: i32 = if ::core::cfg!(windows) { 21 } else { -1 };

    #[cfg(unix)]
    const NUMBERS: &[(&str, i32)] = {
        use ::signal_hook::consts::signal::{
            SIGABRT, SIGALRM, SIGCHLD, SIGCONT, SIGPIPE, SIGTSTP, SIGTTIN, SIGTTOU, SIGUSR1,
            SIGUSR2, SIGWINCH,
        };
        &[
            ("SIGABRT", SIGABRT),
            ("SIGALRM", SIGALRM),
            ("SIGCHLD", SIGCHLD),
            ("SIGCONT", SIGCONT),
            ("SIGPIPE", SIGPIPE),
            ("SIGTSTP", SIGTSTP),
            ("SIGTTIN", SIGTTIN),
            ("SIGTTOU", SIGTTOU),
            ("SIGUSR1", SIGUSR1),
            ("SIGUSR2", SIGUSR2),
            ("SIGWINCH", SIGWINCH),
        ]
    };

    #[cfg(not(unix))]
    const NUMBERS: &[(&str, i32)] = &[
        ("SIGABRT", 22),
        ("SIGALRM", 14),
        ("SIGCHLD", 17),
        ("SIGCONT", 18),
        ("SIGPIPE", 13),
        ("SIGTSTP", 20),
        ("SIGTTIN", 23),
        ("SIGTTOU", 24),
        ("SIGUSR1", 10),
        ("SIGUSR2", 12),
        ("SIGWINCH", 28),
    ];

    /// `process.on(name, listener)`, `once` and `prependListener`.
    pub fn listen<L: Listener>(name: &[u16], listener: L, once: bool, prepend: bool) {
        let (_, number) = signal(name);
        super::__tsr_async::listen_outside();
        {
            let mut state = listeners();
            state.0 += 1;
            let registration = Registration {
                number,
                id: state.0,
                once,
                call: Arc::new(listener),
            };
            if prepend {
                state.1.insert(0, registration);
            } else {
                state.1.push(registration);
            }
        }
        watch::watch(number);
    }

    /// `process.off(name, listener)`: the last registration of the function.
    pub fn unlisten<L: Listener>(name: &[u16], listener: L) {
        let (_, number) = signal(name);
        let identity = listener.identity();
        let mut state = listeners();
        if let Some(index) = state
            .1
            .iter()
            .rposition(|entry| entry.number == number && entry.call.identity() == identity)
        {
            state.1.remove(index);
        }
    }

    /// A signal arrived, on the thread that watches for it: with no listener the process ends
    /// as it would without any, even while the program is busy.
    fn arrived(name: &'static str, number: i32) {
        if !listeners().1.iter().any(|entry| entry.number == number) {
            watch::default_action(number);
            return;
        }
        super::__tsr_async::post_outside(move || emit(name, number));
    }

    /// `process.emit(name, name, number)`: the listeners registered when it starts, in order.
    fn emit(name: &str, number: i32) -> Outcome {
        let current: Vec<(u64, bool, Arc<dyn Listener>)> = listeners()
            .1
            .iter()
            .filter(|entry| entry.number == number)
            .map(|entry| (entry.id, entry.once, Arc::clone(&entry.call)))
            .collect();
        for (id, once, call) in current {
            if once {
                listeners().1.retain(|entry| entry.id != id);
            }
            call.call(name, f64::from(number))?;
        }
        Ok(())
    }

    #[cfg(unix)]
    mod watch {
        use ::signal_hook::iterator::{Handle, Signals};

        static HANDLE: ::std::sync::OnceLock<Handle> = ::std::sync::OnceLock::new();

        /// The name of an operating system's signal (which is Node.js's number for it).
        fn name_of(signal: i32) -> Option<(&'static str, i32)> {
            use ::signal_hook::consts::signal::{SIGHUP, SIGINT, SIGQUIT, SIGTERM};
            match signal {
                SIGHUP => Some(("SIGHUP", signal)),
                SIGINT => Some(("SIGINT", signal)),
                SIGQUIT => Some(("SIGQUIT", signal)),
                SIGTERM => Some(("SIGTERM", signal)),
                _ => super::NUMBERS
                    .iter()
                    .find(|(_, number)| *number == signal)
                    .copied(),
            }
        }

        pub(super) fn watch(number: i32) {
            // `SIGBREAK` is Windows's.
            if number == super::BREAK {
                return;
            }
            let handle = HANDLE.get_or_init(|| {
                let mut signals =
                    Signals::new(::core::iter::empty::<i32>()).expect("a signal handler");
                let handle = signals.handle();
                ::std::thread::spawn(move || {
                    for signal in signals.forever() {
                        if let Some((name, number)) = name_of(signal) {
                            super::arrived(name, number);
                        }
                    }
                });
                handle
            });
            handle.add_signal(number).expect("a signal handler");
        }

        /// What the signal does with no handler: the process ends by it, stops or goes on.
        pub(super) fn default_action(number: i32) {
            let _ = ::signal_hook::low_level::emulate_default_handler(number);
        }
    }

    #[cfg(windows)]
    mod watch {
        use ::core::task::{Context, Poll, Waker};
        use ::std::sync::Arc;
        use ::std::vec::Vec;
        use ::tokio::signal::windows::{ctrl_break, ctrl_c, ctrl_close};

        static WATCHED: ::std::sync::Mutex<Vec<i32>> = ::std::sync::Mutex::new(Vec::new());

        struct Unpark(::std::thread::Thread);

        impl ::std::task::Wake for Unpark {
            fn wake(self: Arc<Self>) {
                self.0.unpark();
            }
        }

        /// A thread that reports each console event `poll` sees.
        fn report(
            name: &'static str,
            number: i32,
            mut poll: impl FnMut(&mut Context<'_>) -> Poll<Option<()>> + Send + 'static,
        ) {
            ::std::thread::spawn(move || {
                let waker = Waker::from(Arc::new(Unpark(::std::thread::current())));
                let mut context = Context::from_waker(&waker);
                loop {
                    match poll(&mut context) {
                        Poll::Ready(Some(())) => super::arrived(name, number),
                        Poll::Ready(None) => return,
                        Poll::Pending => ::std::thread::park(),
                    }
                }
            });
        }

        pub(super) fn watch(number: i32) {
            let mut watched = WATCHED
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner);
            if watched.contains(&number) {
                return;
            }
            watched.push(number);
            // The handler is installed here, before this returns.
            match number {
                2 => {
                    let mut events = ctrl_c().expect("a console control handler");
                    report("SIGINT", 2, move |context| events.poll_recv(context));
                }
                21 => {
                    let mut events = ctrl_break().expect("a console control handler");
                    report("SIGBREAK", 21, move |context| events.poll_recv(context));
                }
                1 => {
                    let mut events = ctrl_close().expect("a console control handler");
                    report("SIGHUP", 1, move |context| events.poll_recv(context));
                }
                28 => resizes(),
                _ => {}
            }
        }

        /// `SIGWINCH`, as libuv makes it on Windows: each change of the console window's size.
        fn resizes() {
            let mut size = ::terminal_size::terminal_size();
            ::std::thread::spawn(move || {
                loop {
                    ::std::thread::sleep(::std::time::Duration::from_millis(100));
                    let now = ::terminal_size::terminal_size();
                    if now != size {
                        size = now;
                        super::arrived("SIGWINCH", 28);
                    }
                }
            });
        }

        /// The process ends as Windows ends one without a handler (`STATUS_CONTROL_C_EXIT`); a
        /// resize is ignored.
        pub(super) fn default_action(number: i32) {
            if number != 28 {
                ::std::process::exit(0xC000_013A_u32.cast_signed());
            }
        }
    }

    /// Other targets have no signals.
    #[cfg(not(any(unix, windows)))]
    mod watch {
        pub(super) fn watch(_: i32) {}
        pub(super) fn default_action(_: i32) {}
    }
}
