/// `process.stdin`, embedded in generated code that uses it (see
/// docs/language/host-apis.md#standard-input).
///
/// A thread reads one chunk each time the program's stream asks (src/node-streams-stdin.ts), as
/// libuv reads while a handle is started: the event loop waits for it until the stream is
/// paused. A chunk that arrives after the pause stays here for the next read. Std only.
pub mod __tsr_host_stdin {
    #![allow(dead_code)]

    #[cfg(target_arch = "wasm32")]
    compile_error!("process.stdin is not supported on wasm32");

    // @helper host_stdin_terminal
    /// `isTTY` where the program only tests it.
    pub fn is_terminal() -> bool {
        ::std::io::IsTerminal::is_terminal(&::std::io::stdin())
    }

    /// `isTTY`: `true` for a terminal, `undefined` for a file or a pipe.
    pub fn is_tty() -> Option<bool> {
        is_terminal().then_some(true)
    }
    // @end-helper

    // @helper host_stdin_read
    use ::std::sync::{Mutex, MutexGuard};
    use ::std::vec::Vec;

    /// The most a read takes, as Node.js's streams read pipes and files.
    const CHUNK: usize = 65_536;

    type Callback = super::__tsr_func::Func<
        dyn Fn() -> Result<(), super::__tsr_error::Error> + Send + Sync,
    >;

    struct Input {
        /// The stream is reading: what to call when a chunk arrives.
        waiting: Option<Callback>,
        /// A chunk that has arrived and is not taken (empty at the end of the input), or why
        /// reading failed.
        arrived: Option<Result<Vec<u8>, ::std::string::String>>,
        /// Asks the reading thread for a chunk, and whether one is asked for.
        ask: Option<::std::sync::mpsc::Sender<()>>,
        asked: bool,
    }

    static INPUT: Mutex<Input> = Mutex::new(Input {
        waiting: None,
        arrived: None,
        ask: None,
        asked: false,
    });

    fn input() -> MutexGuard<'static, Input> {
        INPUT
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// What kind of input Node.js sees: 0 a terminal, 1 a file, 2 a pipe or a socket.
    pub fn kind() -> f64 {
        if ::std::io::IsTerminal::is_terminal(&::std::io::stdin()) {
            0.0
        } else if is_file() {
            1.0
        } else {
            2.0
        }
    }

    #[cfg(unix)]
    fn is_file() -> bool {
        use ::std::os::fd::AsFd as _;
        ::std::io::stdin()
            .as_fd()
            .try_clone_to_owned()
            .and_then(|handle| ::std::fs::File::from(handle).metadata())
            .is_ok_and(|metadata| metadata.is_file())
    }

    #[cfg(windows)]
    fn is_file() -> bool {
        use ::std::os::windows::io::AsHandle as _;
        ::std::io::stdin()
            .as_handle()
            .try_clone_to_owned()
            .and_then(|handle| ::std::fs::File::from(handle).metadata())
            .is_ok_and(|metadata| metadata.is_file())
    }

    #[cfg(not(any(unix, windows)))]
    fn is_file() -> bool {
        false
    }

    /// `handle.readStart()`: calls `callback` from the event loop once a chunk has arrived,
    /// which the loop waits for.
    pub fn read(callback: Callback) {
        super::__tsr_async::listen_outside();
        let mut state = input();
        state.waiting = Some(callback);
        super::__tsr_async::await_outside(true);
        if state.arrived.is_some() {
            deliver();
            return;
        }
        if !state.asked {
            state.asked = true;
            let ask = state.ask.get_or_insert_with(reader);
            let _ = ask.send(());
        }
    }

    /// `handle.readStop()`: the loop no longer waits for input.
    pub fn stop() {
        input().waiting = None;
        super::__tsr_async::await_outside(false);
    }

    /// The thread that reads, one chunk each time it is asked.
    fn reader() -> ::std::sync::mpsc::Sender<()> {
        let (ask, asked) = ::std::sync::mpsc::channel::<()>();
        ::std::thread::spawn(move || {
            let mut buffer = ::std::vec![0_u8; CHUNK];
            while asked.recv().is_ok() {
                let read = loop {
                    match ::std::io::Read::read(&mut ::std::io::stdin().lock(), &mut buffer) {
                        Err(error) if error.kind() == ::std::io::ErrorKind::Interrupted => {}
                        read => break read,
                    }
                };
                let mut state = input();
                state.asked = false;
                state.arrived = Some(match read {
                    Ok(length) => Ok(buffer[..length].to_vec()),
                    Err(error) => Err(::std::format!("read {}", error.kind())),
                });
                if state.waiting.is_some() {
                    deliver();
                }
            }
        });
        ask
    }

    /// Calls the waiting stream in a later turn of the loop, unless it stops reading first.
    fn deliver() {
        super::__tsr_async::post_outside(|| {
            let callback = {
                let mut state = input();
                if state.arrived.is_none() {
                    return Ok(());
                }
                state.waiting.take()
            };
            let Some(callback) = callback else {
                return Ok(());
            };
            super::__tsr_async::await_outside(false);
            (callback.0)()
        });
    }

    /// The chunk that arrived: empty at the end of the input (or when reading failed).
    pub fn take() -> Vec<u8> {
        let mut state = input();
        match state.arrived.take() {
            Some(Ok(chunk)) => chunk,
            Some(Err(failure)) => {
                state.arrived = Some(Err(failure));
                Vec::new()
            }
            None => Vec::new(),
        }
    }

    /// Whether reading failed.
    pub fn failed() -> bool {
        matches!(input().arrived, Some(Err(_)))
    }

    /// Why reading failed.
    pub fn error() -> super::__tsr_error::Error {
        let failure = match input().arrived.take() {
            Some(Err(failure)) => failure,
            _ => ::std::string::String::new(),
        };
        super::__tsr_error::Error::new("Error", failure.encode_utf16().collect())
    }
    // @end-helper
}
