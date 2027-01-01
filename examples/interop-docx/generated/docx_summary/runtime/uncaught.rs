// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

//! Uncaught built-in errors, embedded in generated code whose runtimes raise them.

/// A built-in error (such as the `RangeError` of `repeat` with a negative count) where no
/// `catch` can observe it: the program has no `try` statement and no async code. It ends
/// the program as Node.js reports an uncaught error: the error's `name: message` line on
/// standard error (ending with CRLF on Windows, as Node.js's does) and exit code 1. A test
/// build (`cfg(test)`) or a `wasm32` instance panics with that line instead.
#[cold]
#[inline(never)]
pub fn fail(line: ::core::fmt::Arguments<'_>) -> ! {
    #[cfg(any(test, target_arch = "wasm32"))]
    ::std::panic!("{line}");
    #[cfg(not(any(test, target_arch = "wasm32")))]
    {
        let end = if ::core::cfg!(windows) { "\r\n" } else { "\n" };
        ::std::eprint!("{line}{end}");
        ::std::process::exit(1)
    }
}
