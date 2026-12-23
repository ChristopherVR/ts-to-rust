/// Readings of the running process (`process.memoryUsage`, `cpuUsage`, `uptime`, `title` and
/// others), embedded in generated code that uses them (see
/// docs/language/host-apis.md#process-information). The values are the compiled program's own,
/// as they are the Node.js process's under Node.js.
pub mod __tsr_host_procinfo {
    #![allow(dead_code)]

    use ::std::vec::Vec;

    // @helper host_proc_heap
    #[cfg(target_arch = "wasm32")]
    compile_error!("process.memoryUsage is not supported on wasm32");

    /// Counts the bytes the program has allocated: the heap of `process.memoryUsage()`. The
    /// counter is the global allocator of every program that reads it.
    #[global_allocator]
    static ALLOCATOR: ::cap::Cap<::std::alloc::System> =
        ::cap::Cap::new(::std::alloc::System, usize::MAX);

    /// `heapUsed`: the bytes allocated and not freed. Never 0, as in Node.js (a ratio of the
    /// two heap fields stays a number).
    pub fn heap_used() -> f64 {
        ALLOCATOR.allocated().max(1) as f64
    }

    /// `heapTotal`: the most that has been allocated at once.
    pub fn heap_total() -> f64 {
        ALLOCATOR.max_allocated() as f64
    }
    // @end-helper

    // @helper host_proc_rss
    /// `rss`: the resident set, as Node.js reads it (the working set on Windows).
    pub fn rss() -> f64 {
        let usage = ::memory_stats::memory_stats().expect("the process's memory use");
        usage.physical_mem as f64
    }
    // @end-helper

    // @helper host_proc_cpu
    /// `[user, system]` of `process.cpuUsage()`, in microseconds.
    pub fn cpu() -> Vec<f64> {
        let now = usage();
        ::std::vec![now[0], now[1]]
    }
    // @end-helper

    // @helper host_proc_resources
    /// The fields of `process.resourceUsage()`, in Node.js's order.
    pub fn resources() -> Vec<f64> {
        usage().to_vec()
    }
    // @end-helper

    // @helper host_proc_usage
    /// libuv's `uv_getrusage`.
    #[cfg(unix)]
    fn usage() -> [f64; 16] {
        use ::nix::sys::resource::{UsageWho, getrusage};
        let usage = getrusage(UsageWho::RUSAGE_SELF).expect("the process's resource use");
        let micros = |time: ::nix::sys::time::TimeVal| {
            time.tv_sec() as f64 * 1e6 + time.tv_usec() as f64
        };
        // macOS counts the maximum resident set in bytes, the others in kilobytes.
        let max_rss = if cfg!(target_vendor = "apple") {
            usage.max_rss() / 1024
        } else {
            usage.max_rss()
        };
        [
            micros(usage.user_time()),
            micros(usage.system_time()),
            max_rss as f64,
            usage.shared_integral() as f64,
            usage.unshared_data_integral() as f64,
            usage.unshared_stack_integral() as f64,
            usage.minor_page_faults() as f64,
            usage.major_page_faults() as f64,
            usage.full_swaps() as f64,
            usage.block_reads() as f64,
            usage.block_writes() as f64,
            usage.ipc_sends() as f64,
            usage.ipc_receives() as f64,
            usage.signals() as f64,
            usage.voluntary_context_switches() as f64,
            usage.involuntary_context_switches() as f64,
        ]
    }

    /// libuv's `uv_getrusage`: the times to the millisecond, and the counters Windows keeps
    /// (file system reads and writes are not read, and are 0).
    #[cfg(windows)]
    fn usage() -> [f64; 16] {
        let process = ::winsafe::HPROCESS::GetCurrentProcess();
        let (_, _, kernel, user) = process
            .GetProcessTimes()
            .expect("the process's processor times");
        let micros = |time: ::winsafe::FILETIME| (ticks(time) / 10_000 * 1_000) as f64;
        let memory = process
            .GetProcessMemoryInfo()
            .expect("the process's memory use");
        let mut fields = [0.0; 16];
        fields[0] = micros(user);
        fields[1] = micros(kernel);
        fields[2] = (memory.PeakWorkingSetSize / 1024) as f64;
        fields[7] = f64::from(memory.PageFaultCount);
        fields
    }

    #[cfg(not(any(unix, windows)))]
    fn usage() -> [f64; 16] {
        ::std::panic!("process.cpuUsage is not supported on this system")
    }
    // @end-helper

    // @helper host_proc_ticks
    /// A `FILETIME` in units of 100 nanoseconds.
    #[cfg(windows)]
    fn ticks(time: ::winsafe::FILETIME) -> u64 {
        u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime)
    }
    // @end-helper

    // @helper host_proc_uptime
    /// `process.uptime()`: seconds since the process was created.
    #[cfg(windows)]
    pub fn uptime() -> f64 {
        let (created, _, _, _) = ::winsafe::HPROCESS::GetCurrentProcess()
            .GetProcessTimes()
            .expect("the process's start time");
        let now = ticks(::winsafe::GetSystemTimeAsFileTime());
        now.saturating_sub(ticks(created)) as f64 / 1e7
    }

    /// `process.uptime()`: the system's uptime less the process's start since boot, both as
    /// `/proc` gives them (the start in hundredths of a second).
    #[cfg(target_os = "linux")]
    pub fn uptime() -> f64 {
        let read = |path: &str| ::std::fs::read_to_string(path).expect("/proc is readable");
        let system: f64 = read("/proc/uptime")
            .split_whitespace()
            .next()
            .and_then(|seconds| seconds.parse().ok())
            .expect("the system's uptime");
        let stat = read("/proc/self/stat");
        // The fields after the command's name, which may hold spaces; the start is the 22nd.
        let start: f64 = stat
            .rsplit_once(')')
            .and_then(|(_, rest)| rest.split_whitespace().nth(19))
            .and_then(|ticks| ticks.parse().ok())
            .expect("the process's start time");
        (system - start / 100.0).max(0.0)
    }

    /// Elsewhere: seconds since the first call.
    #[cfg(not(any(windows, target_os = "linux")))]
    pub fn uptime() -> f64 {
        static START: ::std::sync::OnceLock<::std::time::Instant> = ::std::sync::OnceLock::new();
        START
            .get_or_init(::std::time::Instant::now)
            .elapsed()
            .as_secs_f64()
    }
    // @end-helper

    // @helper host_proc_ppid
    /// `process.ppid`.
    #[cfg(unix)]
    pub fn ppid() -> f64 {
        f64::from(::std::os::unix::process::parent_id())
    }

    /// `process.ppid`.
    #[cfg(windows)]
    pub fn ppid() -> f64 {
        let mut processes = ::winsafe::HPROCESSLIST::CreateToolhelp32Snapshot(
            ::winsafe::co::TH32CS::SNAPPROCESS,
            None,
        )
        .expect("the list of processes");
        let current = ::winsafe::GetCurrentProcessId();
        for entry in processes.iter_processes() {
            let entry = entry.expect("the list of processes");
            if entry.th32ProcessID == current {
                return f64::from(entry.th32ParentProcessID);
            }
        }
        0.0
    }

    #[cfg(not(any(unix, windows)))]
    pub fn ppid() -> f64 {
        0.0
    }
    // @end-helper

    // @helper host_proc_paths
    fn units(text: &::std::ffi::OsStr) -> Vec<u16> {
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

    /// `process.argv0`: the first argument as the program was given it.
    pub fn argv0() -> Vec<u16> {
        ::std::env::args_os()
            .next()
            .map(|argument| units(&argument))
            .unwrap_or_default()
    }

    /// `process.execPath`: the path of the running executable.
    pub fn exec_path() -> Vec<u16> {
        let path = ::std::env::current_exe().expect("the executable's path");
        units(path.as_os_str())
    }
    // @end-helper

    // @helper host_proc_title
    static TITLE: ::std::sync::Mutex<Option<Vec<u16>>> = ::std::sync::Mutex::new(None);

    fn stored_title() -> ::std::sync::MutexGuard<'static, Option<Vec<u16>>> {
        TITLE
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// `process.title`: what was last assigned, else `argv0`.
    pub fn title() -> Vec<u16> {
        stored_title().clone().unwrap_or_else(argv0)
    }

    /// `process.title = title`: also the console window's title on Windows, and the name of the
    /// process on Linux (its first 15 bytes).
    pub fn set_title(title: &[u16]) {
        *stored_title() = Some(title.to_vec());
        show_title(&::std::string::String::from_utf16_lossy(title));
    }

    #[cfg(windows)]
    fn show_title(title: &str) {
        let output = ::console::Term::stdout();
        if output.is_term() {
            output.set_title(title);
        } else {
            ::console::Term::stderr().set_title(title);
        }
    }

    #[cfg(target_os = "linux")]
    fn show_title(title: &str) {
        if let Ok(name) = ::std::ffi::CString::new(title) {
            // A name the system refuses leaves the old one, which changes nothing else.
            let _ = ::nix::sys::prctl::set_name(&name);
        }
    }

    #[cfg(not(any(windows, target_os = "linux")))]
    fn show_title(_: &str) {}
    // @end-helper

    // @helper host_proc_warning
    /// Whether a warning is the process's first, which says how to trace warnings.
    pub fn warning_hint() -> bool {
        static HINTED: ::std::sync::atomic::AtomicBool = ::std::sync::atomic::AtomicBool::new(false);
        !HINTED.swap(true, ::std::sync::atomic::Ordering::Relaxed)
    }
    // @end-helper
}
