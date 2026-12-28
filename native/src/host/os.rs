/// `node:os`: operating system metadata (`platform`, `arch`, `EOL`, `endianness`, `type`,
/// `tmpdir`, `homedir`, `availableParallelism`). Std only.
pub mod __tsr_host_os {
    #![allow(dead_code)]

    use ::std::vec::Vec;

    pub fn platform() -> Vec<u16> {
        let name = match ::std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        };
        name.encode_utf16().collect()
    }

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

    pub fn machine() -> Vec<u16> {
        let name = match (::std::env::consts::OS, ::std::env::consts::ARCH) {
            ("macos" | "windows", "aarch64") => "arm64",
            (_, "x86") => "i686",
            (_, other) => other,
        };
        name.encode_utf16().collect()
    }

    pub fn eol() -> Vec<u16> {
        let s = if cfg!(windows) { "\r\n" } else { "\n" };
        s.encode_utf16().collect()
    }

    pub fn dev_null() -> Vec<u16> {
        let s = if cfg!(windows) { "\\\\.\\nul" } else { "/dev/null" };
        s.encode_utf16().collect()
    }

    pub fn endianness() -> Vec<u16> {
        let s = if cfg!(target_endian = "little") {
            "LE"
        } else {
            "BE"
        };
        s.encode_utf16().collect()
    }

    pub fn os_type() -> Vec<u16> {
        let name = match ::std::env::consts::OS {
            "windows" => "Windows_NT",
            "macos" => "Darwin",
            "linux" => "Linux",
            "freebsd" => "FreeBSD",
            "openbsd" => "OpenBSD",
            "netbsd" => "NetBSD",
            other => other,
        };
        name.encode_utf16().collect()
    }

    pub fn tmpdir() -> Vec<u16> {
        let dir = ::std::env::temp_dir();
        let raw = dir.to_string_lossy();
        let trimmed = if cfg!(windows) {
            if raw.len() > 3 && (raw.ends_with('\\') || raw.ends_with('/')) {
                &raw[..raw.len() - 1]
            } else {
                &raw
            }
        } else if raw.len() > 1 && raw.ends_with('/') {
            &raw[..raw.len() - 1]
        } else {
            &raw
        };
        trimmed.encode_utf16().collect()
    }

    pub fn homedir() -> Vec<u16> {
        #[cfg(windows)]
        let home = ::std::env::var_os("USERPROFILE").or_else(|| {
            let drive = ::std::env::var_os("HOMEDRIVE")?;
            let path = ::std::env::var_os("HOMEPATH")?;
            let mut full = drive;
            full.push(path);
            Some(full)
        });
        #[cfg(not(windows))]
        let home = ::std::env::var_os("HOME");
        home.map(|h| h.to_string_lossy().encode_utf16().collect())
            .unwrap_or_default()
    }

    pub fn available_parallelism() -> f64 {
        ::std::thread::available_parallelism()
            .map(|n| n.get() as f64)
            .unwrap_or(1.0)
    }
}
