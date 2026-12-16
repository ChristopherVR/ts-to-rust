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

    /// `process.uptime()`: seconds since the process started measuring uptime.
    pub fn uptime() -> f64 {
        start_instant().elapsed().as_secs_f64()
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
        let nanos = start_instant().elapsed().as_nanos();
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

    /// The status the process ends with when the program returns normally: `process.exitCode`,
    /// or 0. A Rust `main` that runs compiled code ends with it as Node.js would
    /// (`std::process::exit(generated::__tsr_host_process::exit_status())`).
    pub fn exit_status() -> i32 {
        stored().unwrap_or(0)
    }

    /// `process.exit(code)`: standard output is flushed, then the process ends with the code,
    /// or without one with `process.exitCode` (or 0). A code that is not a safe integer is
    /// Node.js's RangeError, a panic here.
    pub fn exit(code: Option<f64>) -> ! {
        if let Some(code) = code {
            match exit_code_of(code) {
                Ok(code) => *stored() = Some(code),
                Err(message) => super::__tsr_uncaught::fail(format_args!(
                    "RangeError [ERR_OUT_OF_RANGE]: {message}"
                )),
            }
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
