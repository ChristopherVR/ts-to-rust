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

    /// `process.exit(code)`: standard output is flushed, then the process ends with the code
    /// (`undefined` is 0). A code that is not an integer is Node.js's RangeError, a panic here.
    pub fn exit(code: Option<f64>) -> ! {
        let code = code.unwrap_or(0.0);
        if code.fract() != 0.0 || !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&code) {
            ::std::panic!(
                "RangeError [ERR_OUT_OF_RANGE]: The value of \"code\" is out of range. It must be an integer. Received {code}"
            );
        }
        let _ = ::std::io::Write::flush(&mut ::std::io::stdout());
        ::std::process::exit(code as i32)
    }
}
