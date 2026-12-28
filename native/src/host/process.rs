/// `process`: the command line, environment variables, current directory, platform and exit,
/// embedded in generated code that uses them (see docs/language/host-apis.md).
///
/// Strings come from the operating system as Node.js reads them: on Windows as UTF-16 (kept
/// exactly), elsewhere as UTF-8 with U+FFFD for malformed bytes. Std only.
pub mod __tsr_host_process {
    #![allow(dead_code)]

    use ::std::ffi::OsStr;
    use ::std::vec::Vec;

    fn units(text: &OsStr) -> Vec<u16> {
        #[cfg(windows)]
        {
            use ::std::os::windows::ffi::OsStrExt;
            text.encode_wide().collect()
        }
        #[cfg(not(windows))]
        {
            text.to_string_lossy().encode_utf16().collect()
        }
    }

    /// `process.argv`: the executable's path twice (for Node.js's executable and script), then
    /// the arguments. Each read is a new array.
    pub fn argv() -> Vec<Vec<u16>> {
        let executable = match ::std::env::current_exe() {
            Ok(path) => units(path.as_os_str()),
            Err(error) => ::std::panic!("cannot read the executable's path: {error}"),
        };
        let mut out = ::std::vec![executable.clone(), executable];
        out.extend(::std::env::args_os().skip(1).map(|arg| units(&arg)));
        out
    }

    /// `process.env[name]`: undefined for a variable that is not set (or a name the operating
    /// system cannot look up: empty, or with `=` after its first character or a null).
    pub fn env(name: &[u16]) -> Option<Vec<u16>> {
        let name = ::std::string::String::from_utf16_lossy(name);
        if name.is_empty() || name[1..].contains('=') || name.contains('\0') {
            return None;
        }
        ::std::env::var_os(name).map(|value| units(&value))
    }

    /// `'NAME' in process.env` and `Object.hasOwn(process.env, 'NAME')`.
    pub fn env_has(name: &[u16]) -> bool {
        env(name).is_some()
    }

    /// Snapshot of `process.env` entries for `Object.keys`, `Object.values`, `Object.entries`,
    /// and `{ ...process.env }`. Skips Windows hidden drive variables (`=C:`) as Node.js does.
    pub fn env_entries() -> Vec<(Vec<u16>, Option<Vec<u16>>)> {
        ::std::env::vars_os()
            .filter_map(|(k, v)| {
                let key = units(&k);
                if key.first() == Some(&u16::from(b'=')) {
                    return None;
                }
                Some((key, Some(units(&v))))
            })
            .collect()
    }

    /// `process.cwd()`.
    pub fn cwd() -> Vec<u16> {
        match ::std::env::current_dir() {
            Ok(directory) => units(directory.as_os_str()),
            Err(error) => ::std::panic!("process.cwd() failed: {error}"),
        }
    }

    /// `process.platform`: Node.js's name of the operating system.
    pub fn platform() -> Vec<u16> {
        let name = match ::std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        };
        name.encode_utf16().collect()
    }

    /// `process.arch`: Node.js's name of the CPU architecture.
    pub fn arch() -> Vec<u16> {
        let name = match ::std::env::consts::ARCH {
            "x86_64" => "x64",
            "x86" => "ia32",
            "aarch64" => "arm64",
            "arm" => "arm",
            "riscv64" => "riscv64",
            "powerpc64" => "ppc64",
            "s390x" => "s390x",
            other => other,
        };
        name.encode_utf16().collect()
    }

    /// `process.pid`: the current process identifier.
    pub fn pid() -> f64 {
        f64::from(::std::process::id())
    }

    static START: ::std::sync::OnceLock<::std::time::Instant> = ::std::sync::OnceLock::new();

    fn start_instant() -> ::std::time::Instant {
        *START.get_or_init(::std::time::Instant::now)
    }

    /// `process.chdir(directory)`.
    pub fn chdir(directory: &[u16]) -> Result<(), super::__tsr_error::Error> {
        let path = ::std::string::String::from_utf16_lossy(directory);
        ::std::env::set_current_dir(&path).map_err(|error| {
            let (code, desc) = match error.kind() {
                ::std::io::ErrorKind::NotFound => ("ENOENT", "no such file or directory"),
                ::std::io::ErrorKind::NotADirectory => ("ENOTDIR", "not a directory"),
                ::std::io::ErrorKind::PermissionDenied => ("EACCES", "permission denied"),
                _ => ("ENOENT", "no such file or directory"),
            };
            super::__tsr_error::Error::new(
                "Error",
                ::std::format!("{code}: {desc}, chdir '{path}'")
                    .encode_utf16()
                    .collect(),
            )
        })
    }

    // @helper host_process_hrtime
    /// `process.hrtime.bigint()`: monotonic nanoseconds as a `BigInt`.
    pub fn hrtime_bigint() -> super::__tsr_bigint::BigInt {
        // The origin is arbitrary; Node.js's readings are never 0.
        let nanos = start_instant().elapsed().as_nanos() + 1;
        super::__tsr_bigint::BigInt::from_u64(nanos as u64)
    }
    // @end-helper

    /// `process.exitCode`, as Node.js keeps it (a 32-bit integer).
    static EXIT_CODE: ::std::sync::Mutex<Option<i32>> = ::std::sync::Mutex::new(None);

    fn stored() -> ::std::sync::MutexGuard<'static, Option<i32>> {
        EXIT_CODE
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// ECMAScript's Number::toString for the numbers Node.js's messages show.
    fn number_text(value: f64) -> ::std::string::String {
        if value.is_nan() {
            return "NaN".into();
        }
        if value.is_infinite() {
            return if value > 0.0 { "Infinity" } else { "-Infinity" }.into();
        }
        if value == 0.0 {
            return "0".into();
        }
        let sign = if value < 0.0 { "-" } else { "" };
        // The shortest digits that round-trip, and the decimal exponent.
        let scientific = ::std::format!("{:e}", value.abs());
        let (mantissa, exponent) = scientific.split_once('e').expect("{:e} has an exponent");
        let digits: ::std::string::String = mantissa.chars().filter(|c| *c != '.').collect();
        let k = digits.len() as i64;
        let n = exponent.parse::<i64>().expect("an exponent") + 1;
        let zeros = |count: i64| "0".repeat(usize::try_from(count).unwrap_or(0));
        let body = if k <= n && n <= 21 {
            ::std::format!("{digits}{}", zeros(n - k))
        } else if 0 < n && n <= 21 {
            let (whole, fraction) = digits.split_at(usize::try_from(n).unwrap_or(0));
            ::std::format!("{whole}.{fraction}")
        } else if -6 < n && n <= 0 {
            ::std::format!("0.{}{digits}", zeros(-n))
        } else {
            let (first, rest) = digits.split_at(1);
            let point = if rest.is_empty() { "" } else { "." };
            let sign = if n - 1 < 0 { "-" } else { "+" };
            ::std::format!("{first}{point}{rest}e{sign}{}", (n - 1).abs())
        };
        ::std::format!("{sign}{body}")
    }

    // Node.js's `addNumericalSeparator`: `_` before each group of three from the end.
    fn separated(text: &str) -> ::std::string::String {
        let start = usize::from(text.starts_with('-'));
        let mut end = text.len();
        let mut rest = ::std::string::String::new();
        while end >= start + 4 {
            rest = ::std::format!("_{}{rest}", &text[end - 3..end]);
            end -= 3;
        }
        ::std::format!("{}{rest}", &text[..end])
    }

    /// Node.js's validation of an exit code: an integer within the safe range, kept as ToInt32
    /// of it; otherwise its RangeError's message.
    fn exit_code_of(code: f64) -> Result<i32, ::std::string::String> {
        const SAFE: f64 = 9_007_199_254_740_991.0;
        let received = |range: &str| {
            let text = number_text(code);
            let shown = if code.fract() == 0.0 && code.abs() > 4_294_967_296.0 {
                separated(&text)
            } else {
                text
            };
            ::std::format!(
                "The value of \"code\" is out of range. It must be {range}. Received {shown}"
            )
        };
        if !code.is_finite() || code.fract() != 0.0 {
            return Err(received("an integer"));
        }
        if code.abs() > SAFE {
            return Err(received(">= -9007199254740991 && <= 9007199254740991"));
        }
        // ToInt32 of a safe integer.
        let wrapped = (code as i64).rem_euclid(1 << 32);
        Ok(i32::try_from(if wrapped >= 1 << 31 {
            wrapped - (1 << 32)
        } else {
            wrapped
        })
        .expect("a 32-bit value"))
    }

    // @helper host_process_events
    /// A listener of `process`'s 'beforeExit' or 'exit': the identity of its function (what
    /// `removeListener` matches) and its call with the exit code.
    struct Registration {
        before_exit: bool,
        id: u64,
        identity: usize,
        once: bool,
        call: Listener,
    }

    type Listener = ::std::sync::Arc<
        dyn Fn(f64) -> Result<(), super::__tsr_error::Error> + Send + Sync,
    >;

    struct Listeners {
        list: Vec<Registration>,
        last: u64,
        /// 'exit' is being or has been emitted (`process._exiting`).
        exiting: bool,
        /// The program ran to its end with listeners.
        ended: bool,
    }

    static LISTENERS: ::std::sync::Mutex<Listeners> = ::std::sync::Mutex::new(Listeners {
        list: Vec::new(),
        last: 0,
        exiting: false,
        ended: false,
    });

    fn listeners() -> ::std::sync::MutexGuard<'static, Listeners> {
        LISTENERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// Has the event loop call the listeners.
    fn listen_events() {
        ON_EXIT.get_or_init(|| emit_exit_for_exit);
        super::__tsr_async::listen_process(super::__tsr_async::ProcessEvents {
            before_exit: emit_before_exit,
            exit: finish,
            fatal: fatal_exit,
            ended: has_ended,
        });
    }

    fn register(before_exit: bool, identity: usize, once: bool, prepend: bool, call: Listener) {
        listen_events();
        let mut state = listeners();
        state.last += 1;
        let registration = Registration {
            before_exit,
            id: state.last,
            identity,
            once,
            call,
        };
        if prepend {
            state.list.insert(0, registration);
        } else {
            state.list.push(registration);
        }
    }

    /// `process.removeListener(event, listener)`: the last registration of the function.
    fn remove(before_exit: bool, identity: usize) {
        let mut state = listeners();
        if let Some(index) = state
            .list
            .iter()
            .rposition(|entry| entry.before_exit == before_exit && entry.identity == identity)
        {
            state.list.remove(index);
        }
    }

    /// `process.emit(event, code)`: the listeners registered when it starts, in order.
    fn emit(before_exit: bool, code: f64) -> Result<(), super::__tsr_error::Error> {
        let current: Vec<(u64, bool, Listener)> = listeners()
            .list
            .iter()
            .filter(|entry| entry.before_exit == before_exit)
            .map(|entry| (entry.id, entry.once, ::std::sync::Arc::clone(&entry.call)))
            .collect();
        for (id, once, call) in current {
            if once {
                listeners().list.retain(|entry| entry.id != id);
            }
            call(code)?;
        }
        Ok(())
    }

    /// The loop ran out of work: 'beforeExit', with `process.exitCode` (or 0).
    fn emit_before_exit() -> Result<(), super::__tsr_error::Error> {
        emit(true, f64::from(exit_status()))
    }

    /// 'exit', once: whether this call is the one that emits it.
    fn start_exiting() -> bool {
        !::std::mem::replace(&mut listeners().exiting, true)
    }

    /// The end of the program's run: 'exit'. A program that listens for its end runs once.
    fn finish() -> Result<(), super::__tsr_error::Error> {
        if listeners().list.is_empty() {
            return Ok(());
        }
        listeners().ended = true;
        if start_exiting() {
            emit(false, f64::from(exit_status()))?;
        }
        Ok(())
    }

    fn has_ended() -> bool {
        listeners().ended
    }

    /// `process.exit`'s 'exit' event.
    fn emit_exit_for_exit() {
        if start_exiting()
            && let Err(error) = emit(false, f64::from(exit_status()))
        {
            super::__tsr_async::report_uncaught(&error);
        }
    }

    /// An uncaught error: `process.exitCode` is 1 and 'exit' is emitted before the error is
    /// reported; the status the process then ends with.
    pub fn fatal_exit() -> i32 {
        if start_exiting() {
            *stored() = Some(1);
            if let Err(error) = emit(false, 1.0) {
                ::std::eprintln!("{}", error.uncaught_line());
            }
        }
        stored().unwrap_or(1)
    }

    type Plain = super::__tsr_func::Func<
        dyn Fn() -> Result<(), super::__tsr_error::Error> + Send + Sync,
    >;
    type Coded = super::__tsr_func::Func<
        dyn Fn(f64) -> Result<(), super::__tsr_error::Error> + Send + Sync,
    >;
    type PlainAsync = super::__tsr_func::Func<
        dyn Fn() -> Result<super::__tsr_async::Promise<()>, super::__tsr_error::Error>
            + Send
            + Sync,
    >;
    type CodedAsync = super::__tsr_func::Func<
        dyn Fn(f64) -> Result<super::__tsr_async::Promise<()>, super::__tsr_error::Error>
            + Send
            + Sync,
    >;

    pub fn listen(before_exit: bool, listener: Plain, once: bool, prepend: bool) {
        let identity = listener.identity();
        let call = move |_| {
            // The whole listener, not only its function: its environment must stay alive.
            let listener = &listener;
            (listener.0)()
        };
        register(before_exit, identity, once, prepend, ::std::sync::Arc::new(call));
    }

    pub fn listen_code(before_exit: bool, listener: Coded, once: bool, prepend: bool) {
        let identity = listener.identity();
        let call = move |code| {
            let listener = &listener;
            (listener.0)(code)
        };
        register(before_exit, identity, once, prepend, ::std::sync::Arc::new(call));
    }

    /// An async listener's promise is ignored: its rejection is unhandled.
    pub fn listen_async(before_exit: bool, listener: PlainAsync, once: bool, prepend: bool) {
        let identity = listener.identity();
        let call = move |_| {
            let listener = &listener;
            (listener.0)().map(|_| ())
        };
        register(before_exit, identity, once, prepend, ::std::sync::Arc::new(call));
    }

    pub fn listen_async_code(before_exit: bool, listener: CodedAsync, once: bool, prepend: bool) {
        let identity = listener.identity();
        let call = move |code| {
            let listener = &listener;
            (listener.0)(code).map(|_| ())
        };
        register(before_exit, identity, once, prepend, ::std::sync::Arc::new(call));
    }

    pub fn unlisten(before_exit: bool, listener: Plain) {
        remove(before_exit, listener.identity());
    }

    pub fn unlisten_code(before_exit: bool, listener: Coded) {
        remove(before_exit, listener.identity());
    }
    // @end-helper

    // @helper host_process_errors
    /// A listener of 'uncaughtException' (`rejection` false) or 'unhandledRejection'.
    struct Handler {
        rejection: bool,
        id: u64,
        once: bool,
        call: ErrorCall,
    }

    type ErrorCall = ::std::sync::Arc<
        dyn Fn(super::__tsr_error::Error, Vec<u16>) -> Result<(), super::__tsr_error::Error>
            + Send
            + Sync,
    >;

    static HANDLERS: ::std::sync::Mutex<(u64, Vec<Handler>)> =
        ::std::sync::Mutex::new((0, Vec::new()));

    fn handlers() -> ::std::sync::MutexGuard<'static, (u64, Vec<Handler>)> {
        HANDLERS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn handle(rejection: bool, once: bool, prepend: bool, call: ErrorCall) {
        super::__tsr_async::listen_errors(catch_uncaught, catch_rejection);
        let mut state = handlers();
        state.0 += 1;
        let handler = Handler {
            rejection,
            id: state.0,
            once,
            call,
        };
        if prepend {
            state.1.insert(0, handler);
        } else {
            state.1.push(handler);
        }
    }

    pub fn on_uncaught<F>(listener: F, once: bool, prepend: bool)
    where
        F: FnOnce(super::__tsr_error::Error, Vec<u16>) -> Result<(), super::__tsr_error::Error>
            + Clone
            + Send
            + Sync
            + 'static,
    {
        let call = move |error, origin| listener.clone()(error, origin);
        handle(false, once, prepend, ::std::sync::Arc::new(call));
    }

    pub fn on_rejection<F>(listener: F, once: bool, prepend: bool)
    where
        F: FnOnce(super::__tsr_error::Error) -> Result<(), super::__tsr_error::Error>
            + Clone
            + Send
            + Sync
            + 'static,
    {
        let call = move |error, _| listener.clone()(error);
        handle(true, once, prepend, ::std::sync::Arc::new(call));
    }

    /// Calls the listeners of one of the two events, if there are any.
    fn dispatch(rejection: bool, error: &super::__tsr_error::Error, origin: &str) -> bool {
        let current: Vec<(u64, bool, ErrorCall)> = handlers()
            .1
            .iter()
            .filter(|entry| entry.rejection == rejection)
            .map(|entry| (entry.id, entry.once, ::std::sync::Arc::clone(&entry.call)))
            .collect();
        let handled = !current.is_empty();
        for (id, once, call) in current {
            if once {
                handlers().1.retain(|entry| entry.id != id);
            }
            // An error a listener throws ends the process with status 7.
            if let Err(thrown) = call(error.clone(), origin.encode_utf16().collect()) {
                ::std::eprintln!("{}", thrown.uncaught_line());
                ::std::process::exit(7);
            }
        }
        handled
    }

    fn catch_uncaught(error: &super::__tsr_error::Error, origin: &str) -> bool {
        dispatch(false, error, origin)
    }

    /// An unhandled rejection goes to 'unhandledRejection' listeners, or else to
    /// 'uncaughtException' ones, as an `UnhandledPromiseRejection` for a reason that is not
    /// an Error.
    fn catch_rejection(error: &super::__tsr_error::Error) -> bool {
        if dispatch(true, error, "") {
            return true;
        }
        match error.rejection_line() {
            Some(line) => {
                let message = line
                    .strip_prefix("UnhandledPromiseRejection: ")
                    .unwrap_or(&line);
                let wrapped = super::__tsr_error::Error::new(
                    "UnhandledPromiseRejection",
                    message.encode_utf16().collect(),
                );
                dispatch(false, &wrapped, "unhandledRejection")
            }
            None => dispatch(false, error, "unhandledRejection"),
        }
    }
    // @end-helper

    /// Reading `process.exitCode`.
    pub fn exit_code() -> Option<f64> {
        stored().map(f64::from)
    }

    /// `process.exitCode = code`: `undefined` clears it; a code that is not a safe integer is
    /// Node.js's RangeError.
    pub fn set_exit_code(code: Option<f64>) -> Result<(), super::__tsr_error::Error> {
        let value = match code {
            None => None,
            Some(code) => Some(exit_code_of(code).map_err(|message| {
                super::__tsr_error::Error::new("RangeError", message.encode_utf16().collect())
            })?),
        };
        *stored() = value;
        Ok(())
    }

    /// Module code threw and nothing took it: the process would end with status 1.
    pub fn load_failed() {
        *stored() = Some(1);
    }

    /// `process.exitCode ??= 13`, for a top-level `await` nothing settles: whether it was unset.
    pub fn unsettled() -> bool {
        let mut code = stored();
        let unset = code.is_none();
        if unset {
            *code = Some(13);
        }
        unset
    }

    /// The status the process ends with when the program returns normally: `process.exitCode`,
    /// or 0. A Rust `main` that runs compiled code ends with it as Node.js would
    /// (`std::process::exit(generated::__tsr_host_process::exit_status())`).
    pub fn exit_status() -> i32 {
        stored().unwrap_or(0)
    }

    /// Emits the 'exit' event for `process.exit` (set by `process.on`).
    static ON_EXIT: ::std::sync::OnceLock<fn()> = ::std::sync::OnceLock::new();

    /// `process.exit(code)` with an argument: `process.exitCode = code` first, so `undefined`
    /// clears it.
    pub fn exit_with(code: Option<f64>) -> ! {
        if code.is_none() {
            *stored() = None;
        }
        exit(code)
    }

    /// `process.exit(code)`: standard output is flushed, then the process ends with the code,
    /// or without one with `process.exitCode` (or 0), after the 'exit' listeners. A code that
    /// is not a safe integer is Node.js's RangeError, a panic here.
    pub fn exit(code: Option<f64>) -> ! {
        if let Some(code) = code {
            match exit_code_of(code) {
                Ok(code) => *stored() = Some(code),
                Err(message) => super::__tsr_uncaught::fail(format_args!(
                    "RangeError [ERR_OUT_OF_RANGE]: {message}"
                )),
            }
        }
        if let Some(emit) = ON_EXIT.get() {
            emit();
        }
        // A `wasm32` program has no process to end: the instance stops.
        #[cfg(target_arch = "wasm32")]
        ::std::panic!("process.exit({})", exit_status());
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = ::std::io::Write::flush(&mut ::std::io::stdout());
            ::std::process::exit(exit_status())
        }
    }
}
