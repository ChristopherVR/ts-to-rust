/// `process.stdout` and `process.stderr`: `write`, `isTTY`, `columns` and `rows`, embedded in
/// generated code that uses them (see docs/language/host-apis.md#process).
///
/// Node.js writes to files and pipes synchronously on Windows and to files everywhere, and a
/// write that the operating system takes at once completes synchronously on any stream, so the
/// bytes are written where the call stands, after anything `console.log` wrote before.
pub mod __tsr_host_stdio {
    #![allow(dead_code)]

    #[cfg(target_arch = "wasm32")]
    compile_error!("process.stdout and process.stderr are not supported on wasm32: use console");

    // @helper host_stdio_write
    fn send(descriptor: u32, bytes: &[u8]) -> bool {
        use ::std::io::Write as _;
        // As Node.js's `console`, a write that fails (a reader that closed its end) is dropped.
        if descriptor == 2 {
            let mut stream = ::std::io::stderr().lock();
            let _ = stream.write_all(bytes);
            let _ = stream.flush();
        } else {
            let mut stream = ::std::io::stdout().lock();
            let _ = stream.write_all(bytes);
            let _ = stream.flush();
        }
        true
    }

    /// `write(text)`: the string in UTF-8, a lone surrogate as U+FFFD. The stream takes it all.
    pub fn write(descriptor: u32, text: &[u16]) -> bool {
        send(descriptor, ::std::string::String::from_utf16_lossy(text).as_bytes())
    }

    /// `write(bytes)`.
    pub fn write_bytes(descriptor: u32, bytes: &[u8]) -> bool {
        send(descriptor, bytes)
    }
    // @end-helper

    // @helper host_stdio_terminal
    /// The columns and rows of the terminal the stream is, or `None` for a file or a pipe.
    fn size(descriptor: u32) -> Option<(f64, f64)> {
        let found = if descriptor == 2 {
            ::terminal_size::terminal_size_of(::std::io::stderr())
        } else {
            ::terminal_size::terminal_size_of(::std::io::stdout())
        };
        found.map(|(width, height)| (f64::from(width.0), f64::from(height.0)))
    }

    /// `isTTY`: `true` for a terminal, `undefined` for a file or a pipe.
    pub fn is_tty(descriptor: u32) -> Option<bool> {
        size(descriptor).map(|_| true)
    }

    /// `isTTY` where the program only tests it.
    pub fn is_terminal(descriptor: u32) -> bool {
        size(descriptor).is_some()
    }

    /// `columns`: the terminal's width, `undefined` for a file or a pipe.
    pub fn columns(descriptor: u32) -> Option<f64> {
        size(descriptor).map(|(columns, _)| columns)
    }

    /// `rows`: the terminal's height, `undefined` for a file or a pipe.
    pub fn rows(descriptor: u32) -> Option<f64> {
        size(descriptor).map(|(_, rows)| rows)
    }
    // @end-helper
}
