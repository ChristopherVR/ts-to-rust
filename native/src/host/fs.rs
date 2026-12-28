/// `node:fs` and `node:fs/promises` (reading and writing whole files, listing and making
/// directories), embedded in generated code that uses them (see docs/language/host-apis.md).
///
/// Errors are Node.js's: `<CODE>: <description>, <syscall> '<path>'`, where on Windows the path
/// is the absolute one Node.js reports. An operating-system error that has no libuv code here
/// panics rather than throw a different error. The promise functions run their work on a
/// thread of their own and settle in a host task of the event loop. Std only.
pub mod __tsr_host_fs {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::io::ErrorKind;
    use ::std::string::String;
    use ::std::vec::Vec;

    /// A path argument (a string of UTF-16 code units, which Node.js converts to UTF-8 with
    /// U+FFFD for a lone surrogate).
    fn path_of(path: &[u16]) -> String {
        let path = String::from_utf16_lossy(path);
        if path.contains('\0') {
            ::std::panic!("TypeError: a path with a null byte is not supported by compiled code");
        }
        path
    }

    /// The path an error message names: on Windows the absolute path (Node.js resolves it),
    /// elsewhere the path as given.
    fn shown(path: &str) -> String {
        if cfg!(windows)
            && !path.is_empty()
            && let Ok(absolute) = ::std::path::absolute(path)
        {
            return absolute.to_string_lossy().into_owned();
        }
        path.into()
    }

    /// The system errors the standard library's kinds do not tell apart, or have no name for.
    #[cfg(windows)]
    fn system_code(number: i32) -> Option<&'static str> {
        Some(match number {
            // ERROR_INVALID_NAME, ERROR_TOO_MANY_OPEN_FILES, ERROR_NOT_ENOUGH_MEMORY,
            // ERROR_NOT_SAME_DEVICE, ERROR_WRITE_PROTECT, ERROR_DISK_FULL and
            // ERROR_CANT_RESOLVE_FILENAME, as libuv translates them.
            123 => "ENOENT",
            4 => "EMFILE",
            8 => "ENOMEM",
            17 => "EXDEV",
            19 => "EROFS",
            112 => "ENOSPC",
            1921 => "ELOOP",
            _ => return None,
        })
    }

    #[cfg(unix)]
    fn system_code(number: i32) -> Option<&'static str> {
        Some(match number {
            1 => "EPERM",
            5 => "EIO",
            6 => "ENXIO",
            12 => "ENOMEM",
            18 => "EXDEV",
            19 => "ENODEV",
            22 => "EINVAL",
            23 => "ENFILE",
            24 => "EMFILE",
            26 => "ETXTBSY",
            27 => "EFBIG",
            28 => "ENOSPC",
            30 => "EROFS",
            40 if !cfg!(target_vendor = "apple") => "ELOOP",
            62 if cfg!(target_vendor = "apple") => "ELOOP",
            _ => return None,
        })
    }

    #[cfg(not(any(windows, unix)))]
    fn system_code(_number: i32) -> Option<&'static str> {
        None
    }

    /// libuv's description of a code `system_code` gives.
    fn description(code: &str) -> &'static str {
        match code {
            "ENOENT" => "no such file or directory",
            "EPERM" => "operation not permitted",
            "EIO" => "i/o error",
            "ENXIO" => "no such device or address",
            "ENOMEM" => "not enough memory",
            "EXDEV" => "cross-device link not permitted",
            "ENODEV" => "no such device",
            "EINVAL" => "invalid argument",
            "ENFILE" => "file table overflow",
            "EMFILE" => "too many open files",
            "ETXTBSY" => "text file is busy",
            "EFBIG" => "file too large",
            "ENOSPC" => "no space left on device",
            "EROFS" => "read-only file system",
            "ELOOP" => "too many symbolic links encountered",
            _ => ::std::unreachable!("an error code without a description: {code}"),
        }
    }

    /// libuv's code and description of an I/O error.
    fn code(error: &::std::io::Error) -> (&'static str, &'static str) {
        if let Some(code) = error.raw_os_error().and_then(system_code) {
            return (code, description(code));
        }
        match error.kind() {
            ErrorKind::NotFound => ("ENOENT", "no such file or directory"),
            ErrorKind::AlreadyExists => ("EEXIST", "file already exists"),
            ErrorKind::NotADirectory => ("ENOTDIR", "not a directory"),
            ErrorKind::IsADirectory => ("EISDIR", "illegal operation on a directory"),
            ErrorKind::DirectoryNotEmpty => ("ENOTEMPTY", "directory not empty"),
            ErrorKind::ResourceBusy => ("EBUSY", "resource busy or locked"),
            ErrorKind::InvalidFilename => ("ENAMETOOLONG", "name too long"),
            ErrorKind::PermissionDenied if cfg!(windows) => ("EPERM", "operation not permitted"),
            ErrorKind::PermissionDenied => ("EACCES", "permission denied"),
            _ => ::std::panic!("an I/O error compiled code cannot report as Node.js does: {error}"),
        }
    }

    /// libuv's (negative) error number of a code, as Node.js's `error.errno` gives it.
    fn errno(code: &str) -> f64 {
        // Windows, macOS and other systems (Linux's numbers).
        let (windows, mac, other) = match code {
            "ENOENT" => (-4058, -2, -2),
            "EEXIST" => (-4075, -17, -17),
            "ENOTDIR" => (-4052, -20, -20),
            "EISDIR" => (-4068, -21, -21),
            "ENOTEMPTY" => (-4051, -66, -39),
            "EBUSY" => (-4082, -16, -16),
            "ENAMETOOLONG" => (-4064, -63, -36),
            "EPERM" => (-4048, -1, -1),
            "EACCES" => (-4092, -13, -13),
            "EIO" => (-4070, -5, -5),
            "ENXIO" => (-4033, -6, -6),
            "ENOMEM" => (-4057, -12, -12),
            "EXDEV" => (-4037, -18, -18),
            "ENODEV" => (-4059, -19, -19),
            "EINVAL" => (-4071, -22, -22),
            "ENFILE" => (-4061, -23, -23),
            "EMFILE" => (-4066, -24, -24),
            "ETXTBSY" => (-4038, -26, -26),
            "EFBIG" => (-4036, -27, -27),
            "ENOSPC" => (-4055, -28, -28),
            "EROFS" => (-4043, -30, -30),
            "ELOOP" => (-4067, -62, -40),
            _ => ::std::unreachable!("an error code without a libuv number: {code}"),
        };
        f64::from(if cfg!(windows) {
            windows
        } else if cfg!(target_vendor = "apple") {
            mac
        } else {
            other
        })
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    /// Node.js's error for a failed system call on `path` (and `dest`): `errno`, `code`,
    /// `syscall`, `path` and `dest` are its own properties.
    fn system_failure(code: (&str, &str), syscall: &'static str, path: Option<&str>, dest: Option<&str>) -> Error {
        use super::__tsr_error::Property;
        let (code, description) = code;
        let path = path.map(shown);
        let dest = dest.map(shown);
        let message = match (&path, &dest) {
            (Some(path), Some(dest)) => ::std::format!("{code}: {description}, {syscall} '{path}' -> '{dest}'"),
            (Some(path), None) => ::std::format!("{code}: {description}, {syscall} '{path}'"),
            _ => ::std::format!("{code}: {description}, {syscall}"),
        };
        let mut properties = ::std::vec![
            ("errno", Property::Number(errno(code))),
            ("code", Property::Text(units(code))),
            ("syscall", Property::Text(units(syscall))),
        ];
        if let Some(path) = path {
            properties.push(("path", Property::Text(units(&path))));
        }
        if let Some(dest) = dest {
            properties.push(("dest", Property::Text(units(&dest))));
        }
        Error::system("Error", units(&message), code, false, properties)
    }

    fn failure(code: (&str, &str), syscall: &'static str, path: Option<&str>) -> Error {
        system_failure(code, syscall, path, None)
    }

    fn io_failure(error: &::std::io::Error, syscall: &'static str, path: &str) -> Error {
        failure(code(error), syscall, Some(path))
    }

    /// Node.js's `SystemError` of `rm` on a directory without `recursive`.
    fn rm_directory(path: &str) -> Error {
        use super::__tsr_error::Property;
        // POSIX's EISDIR on every system, and the path as given.
        let message = ::std::format!("Path is a directory: rm returned EISDIR (is a directory) {path}");
        let info = ::std::vec![
            ("code", Property::Text(units("EISDIR"))),
            ("message", Property::Text(units("is a directory"))),
            ("path", Property::Text(units(path))),
            ("syscall", Property::Text(units("rm"))),
            ("errno", Property::Number(21.0)),
        ];
        let properties = ::std::vec![
            ("code", Property::Text(units("ERR_FS_EISDIR"))),
            ("info", Property::Object(info)),
            ("errno", Property::Number(21.0)),
            ("syscall", Property::Text(units("rm"))),
            ("path", Property::Text(units(path))),
        ];
        Error::system("SystemError", units(&message), "ERR_FS_EISDIR", true, properties)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn exists_at(path: &str) -> bool {
        ::std::fs::metadata(path).is_ok()
    }

    const IS_DIRECTORY: (&str, &str) = ("EISDIR", "illegal operation on a directory");

    #[cfg(not(target_arch = "wasm32"))]
    fn read(path: &str) -> Result<Vec<u8>, Error> {
        // Node.js opens a directory, then fails to read it.
        if ::std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(failure(IS_DIRECTORY, "read", None));
        }
        let mut file =
            ::std::fs::File::open(path).map_err(|error| io_failure(&error, "open", path))?;
        let mut data = Vec::new();
        ::std::io::Read::read_to_end(&mut file, &mut data)
            .map_err(|error| failure(code(&error), "read", None))?;
        Ok(data)
    }

    fn decode(bytes: &[u8], latin1: bool) -> Vec<u16> {
        if latin1 {
            bytes.iter().map(|&byte| u16::from(byte)).collect()
        } else {
            String::from_utf8_lossy(bytes).encode_utf16().collect()
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn write(path: &str, data: &[u8]) -> Result<(), Error> {
        if ::std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(failure(IS_DIRECTORY, "open", Some(path)));
        }
        let mut file =
            ::std::fs::File::create(path).map_err(|error| io_failure(&error, "open", path))?;
        ::std::io::Write::write_all(&mut file, data)
            .map_err(|error| failure(code(&error), "write", None))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn list(path: &str) -> Result<Vec<Vec<u16>>, Error> {
        let entries =
            ::std::fs::read_dir(path).map_err(|error| io_failure(&error, "scandir", path))?;
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| io_failure(&error, "scandir", path))?;
            names.push(entry.file_name().to_string_lossy().into_owned());
        }
        // libuv sorts entries on POSIX systems; Windows lists them in the file system's order.
        if !cfg!(windows) {
            names.sort_unstable();
        }
        Ok(names
            .iter()
            .map(|name| name.encode_utf16().collect())
            .collect())
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn list_recursive(path: &str) -> Result<Vec<Vec<u16>>, Error> {
        let sep = if cfg!(windows) { '\\' } else { '/' };
        let mut out = Vec::new();
        let mut stack: Vec<(String, String)> = ::std::vec![(String::from(path), String::new())];
        while let Some((dir, prefix)) = stack.pop() {
            let entries =
                ::std::fs::read_dir(&dir).map_err(|error| io_failure(&error, "scandir", &dir))?;
            let mut batch: Vec<(String, bool)> = Vec::new();
            for entry in entries {
                let entry = entry.map_err(|error| io_failure(&error, "scandir", &dir))?;
                let name = entry.file_name().to_string_lossy().into_owned();
                let is_dir = entry
                    .file_type()
                    .map(|ft| ft.is_dir() && !ft.is_symlink())
                    .unwrap_or(false);
                batch.push((name, is_dir));
            }
            if !cfg!(windows) {
                batch.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            }
            let mut subdirs = Vec::new();
            for (name, is_dir) in batch {
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    ::std::format!("{prefix}{sep}{name}")
                };
                out.push(rel.encode_utf16().collect());
                if is_dir {
                    let child_dir = if dir.ends_with('/') || (cfg!(windows) && dir.ends_with('\\')) {
                        ::std::format!("{dir}{name}")
                    } else {
                        ::std::format!("{dir}{sep}{name}")
                    };
                    subdirs.push((child_dir, rel));
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }
        Ok(out)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn list_dirents(path: &str, recursive: bool) -> Result<Vec<Dirent>, Error> {
        let sep = if cfg!(windows) { '\\' } else { '/' };
        let mut out = Vec::new();
        let mut stack: Vec<String> = ::std::vec![String::from(path)];
        while let Some(dir) = stack.pop() {
            let entries =
                ::std::fs::read_dir(&dir).map_err(|error| io_failure(&error, "scandir", &dir))?;
            let mut batch: Vec<(String, bool, bool, bool)> = Vec::new();
            for entry in entries {
                let entry = entry.map_err(|error| io_failure(&error, "scandir", &dir))?;
                let name = entry.file_name().to_string_lossy().into_owned();
                let ft = entry.file_type().ok();
                let is_symlink = ft.as_ref().is_some_and(|t| t.is_symlink());
                let is_dir = !is_symlink && ft.as_ref().is_some_and(|t| t.is_dir());
                let is_file = !is_symlink && ft.as_ref().is_some_and(|t| t.is_file());
                batch.push((name, is_file, is_dir, is_symlink));
            }
            if !cfg!(windows) {
                batch.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            }
            let parent_u16: Vec<u16> = dir.encode_utf16().collect();
            let mut subdirs = Vec::new();
            for (name, is_file, is_dir, is_symlink) in batch {
                out.push(Dirent {
                    name: name.encode_utf16().collect(),
                    parent_path: parent_u16.clone(),
                    is_file,
                    is_dir,
                    is_symlink,
                });
                if recursive && is_dir {
                    let child_dir = if dir.ends_with('/') || (cfg!(windows) && dir.ends_with('\\')) {
                        ::std::format!("{dir}{name}")
                    } else {
                        ::std::format!("{dir}{sep}{name}")
                    };
                    subdirs.push(child_dir);
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }
        Ok(out)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn make(path: &str, recursive: bool) -> Result<(), Error> {
        let made = if recursive {
            if ::std::fs::metadata(path).is_ok_and(|metadata| !metadata.is_dir()) {
                return Err(failure(
                    ("EEXIST", "file already exists"),
                    "mkdir",
                    Some(path),
                ));
            }
            ::std::fs::create_dir_all(path)
        } else {
            ::std::fs::create_dir(path)
        };
        made.map_err(|error| io_failure(&error, "mkdir", path))
    }

    // On `wasm32` the file system is the JavaScript host's: Node.js's own `node:fs`, found with
    // `process.getBuiltinModule`, so results and error messages are Node.js's. A browser has no
    // file system, and a call there stops the instance with a panic that says so.
    #[cfg(target_arch = "wasm32")]
    use self::node::{
        access_entry, append, chmod_entry, copy_entry, cp_entry, exists_at, link_entry, list,
        list_dirents, list_recursive, make, mkdtemp_entry, read, readlink_entry, realpath_entry,
        remove_entry, remove_file, rename_entry, rmdir_entry, stat_entry, stat_entry_optional,
        symlink_entry, truncate_entry, utimes_entry, write,
    };

    #[cfg(target_arch = "wasm32")]
    mod node {
        use super::{Dirent, Error, Stats};
        use ::js_sys::{Array, Function, Object, Reflect, Uint8Array};
        use ::std::string::String;
        use ::std::vec::Vec;
        use ::wasm_bindgen::{JsCast, JsValue};

        ::std::thread_local! {
            static FS: JsValue = builtin();
        }

        /// `process.getBuiltinModule('node:fs')`, or a panic outside Node.js.
        fn builtin() -> JsValue {
            let global = ::js_sys::global();
            let process = Reflect::get(&global, &JsValue::from_str("process")).unwrap_or(JsValue::UNDEFINED);
            let loader = if process.is_object() {
                Reflect::get(&process, &JsValue::from_str("getBuiltinModule")).unwrap_or(JsValue::UNDEFINED)
            } else {
                JsValue::UNDEFINED
            };
            let module = loader
                .dyn_ref::<Function>()
                .and_then(|loader| loader.call1(&process, &JsValue::from_str("node:fs")).ok())
                .filter(JsValue::is_object);
            module.unwrap_or_else(|| {
                ::std::panic!(
                    "Error: file I/O on wasm32 needs a Node.js host (process.getBuiltinModule('node:fs')); this JavaScript host has no file system"
                )
            })
        }

        /// The Error Node.js threw, with its name and message.
        fn thrown(error: JsValue) -> Error {
            let field = |key: &str| {
                Reflect::get(&error, &JsValue::from_str(key))
                    .ok()
                    .and_then(|value| value.as_string())
            };
            let name = field("name").unwrap_or_else(|| String::from("Error"));
            let message = field("message").unwrap_or_else(|| error.as_string().unwrap_or_default());
            let Some(code) = field("code") else {
                return Error::new(&name, message.encode_utf16().collect());
            };
            // A system error's own properties, in Node.js's order.
            let mut properties = Vec::new();
            for key in ["errno", "code", "syscall", "path", "dest"] {
                let value = Reflect::get(&error, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED);
                if let Some(number) = value.as_f64() {
                    properties.push((key, super::super::__tsr_error::Property::Number(number)));
                } else if let Some(text) = value.as_string() {
                    properties.push((key, super::super::__tsr_error::Property::Text(text.encode_utf16().collect())));
                }
            }
            Error::system(&name, message.encode_utf16().collect(), &code, name != "Error", properties)
        }

        /// `fs[name](...args)`.
        fn call(name: &str, args: &[JsValue]) -> Result<JsValue, Error> {
            FS.with(|fs| {
                let method: Function = Reflect::get(fs, &JsValue::from_str(name))
                    .map_err(thrown)?
                    .unchecked_into();
                let list: Array = args.iter().collect();
                method.apply(fs, &list).map_err(thrown)
            })
        }

        fn text(value: &str) -> JsValue {
            JsValue::from_str(value)
        }

        fn bytes(data: &[u8]) -> JsValue {
            Uint8Array::from(data).into()
        }

        fn options(entries: &[(&str, bool)]) -> JsValue {
            let object = Object::new();
            for (key, value) in entries {
                Reflect::set(&object, &JsValue::from_str(key), &JsValue::from_bool(*value))
                    .expect("a plain object takes a property");
            }
            object.into()
        }

        fn string(value: JsValue) -> Vec<u16> {
            value.as_string().unwrap_or_default().encode_utf16().collect()
        }

        pub(super) fn read(path: &str) -> Result<Vec<u8>, Error> {
            Ok(Uint8Array::new(&call("readFileSync", &[text(path)])?).to_vec())
        }

        pub(super) fn write(path: &str, data: &[u8]) -> Result<(), Error> {
            call("writeFileSync", &[text(path), bytes(data)]).map(drop)
        }

        pub(super) fn append(path: &str, data: &[u8]) -> Result<(), Error> {
            call("appendFileSync", &[text(path), bytes(data)]).map(drop)
        }

        pub(super) fn list(path: &str) -> Result<Vec<Vec<u16>>, Error> {
            let names: Array = call("readdirSync", &[text(path)])?.unchecked_into();
            Ok(names.iter().map(string).collect())
        }

        pub(super) fn list_recursive(path: &str) -> Result<Vec<Vec<u16>>, Error> {
            let names: Array =
                call("readdirSync", &[text(path), options(&[("recursive", true)])])?
                    .unchecked_into();
            Ok(names.iter().map(string).collect())
        }

        pub(super) fn list_dirents(path: &str, recursive: bool) -> Result<Vec<Dirent>, Error> {
            let opts = options(&[("withFileTypes", true), ("recursive", recursive)]);
            let entries: Array = call("readdirSync", &[text(path), opts])?.unchecked_into();
            let mut out = Vec::new();
            for entry in entries.iter() {
                let test = |method: &str| {
                    Reflect::get(&entry, &JsValue::from_str(method))
                        .ok()
                        .and_then(|m| m.dyn_into::<Function>().ok())
                        .and_then(|m| m.call0(&entry).ok())
                        .is_some_and(|v| v.is_truthy())
                };
                let name = Reflect::get(&entry, &JsValue::from_str("name"))
                    .map(string)
                    .unwrap_or_default();
                let parent_path = Reflect::get(&entry, &JsValue::from_str("parentPath"))
                    .map(string)
                    .unwrap_or_default();
                out.push(Dirent {
                    name,
                    parent_path,
                    is_file: test("isFile"),
                    is_dir: test("isDirectory"),
                    is_symlink: test("isSymbolicLink"),
                });
            }
            Ok(out)
        }

        pub(super) fn make(path: &str, recursive: bool) -> Result<(), Error> {
            call("mkdirSync", &[text(path), options(&[("recursive", recursive)])]).map(drop)
        }

        pub(super) fn exists_at(path: &str) -> bool {
            call("existsSync", &[text(path)]).is_ok_and(|value| value.is_truthy())
        }

        pub(super) fn remove_file(path: &str) -> Result<(), Error> {
            call("unlinkSync", &[text(path)]).map(drop)
        }

        pub(super) fn remove_entry(path: &str, recursive: bool, force: bool) -> Result<(), Error> {
            call("rmSync", &[text(path), options(&[("recursive", recursive), ("force", force)])]).map(drop)
        }

        pub(super) fn rename_entry(old_path: &str, new_path: &str) -> Result<(), Error> {
            call("renameSync", &[text(old_path), text(new_path)]).map(drop)
        }

        pub(super) fn copy_entry(src: &str, dest: &str) -> Result<(), Error> {
            call("copyFileSync", &[text(src), text(dest)]).map(drop)
        }

        pub(super) fn cp_entry(
            src: &str,
            dest: &str,
            recursive: bool,
            force: bool,
            error_on_exist: bool,
        ) -> Result<(), Error> {
            let opts = options(&[
                ("recursive", recursive),
                ("force", force),
                ("errorOnExist", error_on_exist),
            ]);
            call("cpSync", &[text(src), text(dest), opts]).map(drop)
        }

        pub(super) fn stat_entry(path: &str, follow: bool) -> Result<Stats, Error> {
            let stats = call(if follow { "statSync" } else { "lstatSync" }, &[text(path)])?;
            Ok(stats_from_js(&stats))
        }

        pub(super) fn stat_entry_optional(path: &str, follow: bool) -> Result<Option<Stats>, Error> {
            let options = Object::new();
            let _ = Reflect::set(&options, &JsValue::from_str("throwIfNoEntry"), &JsValue::FALSE);
            let stats = call(
                if follow { "statSync" } else { "lstatSync" },
                &[text(path), options.into()],
            )?;
            if stats.is_undefined() {
                return Ok(None);
            }
            Ok(Some(stats_from_js(&stats)))
        }

        fn stats_from_js(stats: &JsValue) -> Stats {
            let test = |method: &str| {
                Reflect::get(stats, &JsValue::from_str(method))
                    .ok()
                    .and_then(|method| method.dyn_into::<Function>().ok())
                    .and_then(|method| method.call0(stats).ok())
                    .is_some_and(|value| value.is_truthy())
            };
            let number = |key: &str| {
                Reflect::get(stats, &JsValue::from_str(key))
                    .ok()
                    .and_then(|value| value.as_f64())
                    .unwrap_or(0.0)
            };
            Stats {
                is_file: test("isFile"),
                is_dir: test("isDirectory"),
                is_symlink: test("isSymbolicLink"),
                size: number("size"),
                mtime_ms: number("mtimeMs"),
                atime_ms: number("atimeMs"),
                ctime_ms: number("ctimeMs"),
                birthtime_ms: number("birthtimeMs"),
            }
        }

        pub(super) fn realpath_entry(path: &str) -> Result<Vec<u16>, Error> {
            call("realpathSync", &[text(path)]).map(string)
        }

        pub(super) fn link_entry(existing: &str, new_path: &str) -> Result<(), Error> {
            call("linkSync", &[text(existing), text(new_path)]).map(drop)
        }

        pub(super) fn symlink_entry(target: &str, path: &str, kind: &str) -> Result<(), Error> {
            if kind.is_empty() {
                call("symlinkSync", &[text(target), text(path)]).map(drop)
            } else {
                call("symlinkSync", &[text(target), text(path), text(kind)]).map(drop)
            }
        }

        pub(super) fn readlink_entry(path: &str) -> Result<Vec<u16>, Error> {
            call("readlinkSync", &[text(path)]).map(string)
        }

        pub(super) fn chmod_entry(path: &str, mode: f64) -> Result<(), Error> {
            call("chmodSync", &[text(path), JsValue::from_f64(mode)]).map(drop)
        }

        pub(super) fn utimes_entry(path: &str, atime: f64, mtime: f64) -> Result<(), Error> {
            call(
                "utimesSync",
                &[text(path), JsValue::from_f64(atime), JsValue::from_f64(mtime)],
            )
            .map(drop)
        }

        pub(super) fn mkdtemp_entry(prefix: &str) -> Result<Vec<u16>, Error> {
            call("mkdtempSync", &[text(prefix)]).map(string)
        }

        pub(super) fn rmdir_entry(path: &str) -> Result<(), Error> {
            call("rmdirSync", &[text(path)]).map(drop)
        }

        pub(super) fn truncate_entry(path: &str, len: f64) -> Result<(), Error> {
            let size = if len.is_finite() && len > 0.0 { len.trunc() } else { 0.0 };
            call("truncateSync", &[text(path), JsValue::from_f64(size)]).map(drop)
        }

        pub(super) fn access_entry(path: &str) -> Result<(), Error> {
            call("accessSync", &[text(path)]).map(drop)
        }
    }

    /// `readFileSync(path)`.
    pub fn read_file(path: &[u16]) -> Result<Vec<u8>, Error> {
        read(&path_of(path))
    }

    /// `readFileSync(path, 'utf8' | 'latin1')`.
    pub fn read_file_text(path: &[u16], latin1: bool) -> Result<Vec<u16>, Error> {
        Ok(decode(&read(&path_of(path))?, latin1))
    }
    // @helper host_fs_stdin

    /// `readFileSync(0)`: the rest of standard input.
    pub fn read_stdin() -> Result<Vec<u8>, Error> {
        // A `wasm32-unknown-unknown` program would read an empty input.
        #[cfg(target_arch = "wasm32")]
        compile_error!("readFileSync(0) is not supported on wasm32");
        let mut bytes = Vec::new();
        ::std::io::Read::read_to_end(&mut ::std::io::stdin().lock(), &mut bytes).map_err(
            |error| {
                // libuv reads a descriptor without blocking where its owner set it so.
                if error.kind() == ErrorKind::WouldBlock {
                    let message = "EAGAIN: resource temporarily unavailable, read";
                    return Error::system("Error", units(message), "EAGAIN", false, Vec::new());
                }
                failure(code(&error), "read", None)
            },
        )?;
        Ok(bytes)
    }

    /// `readFileSync(0, 'utf8' | 'latin1')`.
    pub fn read_stdin_text(latin1: bool) -> Result<Vec<u16>, Error> {
        Ok(decode(&read_stdin()?, latin1))
    }
    // @end-helper

    /// `writeFileSync(path, text)`: the text as UTF-8.
    pub fn write_file_text(path: &[u16], data: &[u16]) -> Result<(), Error> {
        write(&path_of(path), String::from_utf16_lossy(data).as_bytes())
    }

    /// `writeFileSync(path, bytes)`.
    pub fn write_file_bytes(path: &[u16], data: &[u8]) -> Result<(), Error> {
        write(&path_of(path), data)
    }

    /// `existsSync(path)`.
    pub fn exists(path: &[u16]) -> bool {
        let path = String::from_utf16_lossy(path);
        !path.contains('\0') && exists_at(&path)
    }

    /// `readdirSync(path)`.
    pub fn read_dir(path: &[u16]) -> Result<Vec<Vec<u16>>, Error> {
        list(&path_of(path))
    }

    /// `readdirSync(path, { recursive: true })`.
    pub fn read_dir_recursive(path: &[u16]) -> Result<Vec<Vec<u16>>, Error> {
        list_recursive(&path_of(path))
    }

    /// `readdirSync(path, { withFileTypes: true, recursive })`.
    pub fn read_dir_dirents(path: &[u16], recursive: bool) -> Result<Vec<Dirent>, Error> {
        list_dirents(&path_of(path), recursive)
    }

    pub fn dirent_name(d: Dirent) -> Vec<u16> {
        d.name
    }
    pub fn dirent_parent_path(d: Dirent) -> Vec<u16> {
        d.parent_path
    }
    pub fn dirent_is_file(d: Dirent) -> bool {
        d.is_file
    }
    pub fn dirent_is_dir(d: Dirent) -> bool {
        d.is_dir
    }
    pub fn dirent_is_symlink(d: Dirent) -> bool {
        d.is_symlink
    }

    /// `mkdirSync(path, { recursive })`.
    pub fn mkdir(path: &[u16], recursive: bool) -> Result<(), Error> {
        make(&path_of(path), recursive)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn append(path: &str, data: &[u8]) -> Result<(), Error> {
        use ::std::io::Write;
        if ::std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(failure(IS_DIRECTORY, "open", Some(path)));
        }
        let mut file = ::std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| io_failure(&error, "open", path))?;
        file.write_all(data)
            .map_err(|error| failure(code(&error), "write", None))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn remove_file(path: &str) -> Result<(), Error> {
        ::std::fs::remove_file(path).map_err(|error| io_failure(&error, "unlink", path))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn remove_entry(path: &str, recursive: bool, force: bool) -> Result<(), Error> {
        match ::std::fs::symlink_metadata(path) {
            Ok(meta) => {
                if meta.is_dir() {
                    if !recursive {
                        return Err(rm_directory(path));
                    }
                    ::std::fs::remove_dir_all(path).map_err(|error| io_failure(&error, "rm", path))
                } else {
                    ::std::fs::remove_file(path).map_err(|error| io_failure(&error, "rm", path))
                }
            }
            Err(error) if force && error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(io_failure(&error, "rm", path)),
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn rename_entry(old_path: &str, new_path: &str) -> Result<(), Error> {
        ::std::fs::rename(old_path, new_path).map_err(|error| {
            system_failure(code(&error), "rename", Some(old_path), Some(new_path))
        })
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn copy_entry(src: &str, dest: &str) -> Result<(), Error> {
        ::std::fs::copy(src, dest)
            .map(|_| ())
            .map_err(|error| system_failure(code(&error), "copyfile", Some(src), Some(dest)))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn link_entry(existing: &str, new_path: &str) -> Result<(), Error> {
        ::std::fs::hard_link(existing, new_path)
            .map_err(|error| system_failure(code(&error), "link", Some(existing), Some(new_path)))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn symlink_entry(target: &str, path: &str, kind: &str) -> Result<(), Error> {
        #[cfg(unix)]
        let res = {
            let _ = kind;
            ::std::os::unix::fs::symlink(target, path)
        };
        #[cfg(windows)]
        let res = {
            let is_dir = match kind {
                "dir" | "junction" => true,
                "file" => false,
                _ => ::std::fs::metadata(target).is_ok_and(|m| m.is_dir()),
            };
            if is_dir {
                ::std::os::windows::fs::symlink_dir(target, path)
            } else {
                ::std::os::windows::fs::symlink_file(target, path)
            }
        };
        res.map_err(|error| system_failure(code(&error), "symlink", Some(target), Some(path)))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn readlink_entry(path: &str) -> Result<Vec<u16>, Error> {
        let target =
            ::std::fs::read_link(path).map_err(|error| io_failure(&error, "readlink", path))?;
        let s = target.to_string_lossy();
        let trimmed = if cfg!(windows) {
            s.strip_prefix(r"\\?\").unwrap_or(&s)
        } else {
            &s
        };
        Ok(units(trimmed))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn chmod_entry(path: &str, mode: f64) -> Result<(), Error> {
        let bits = mode as u32;
        #[cfg(unix)]
        let perms = {
            use ::std::os::unix::fs::PermissionsExt;
            ::std::fs::Permissions::from_mode(bits)
        };
        #[cfg(windows)]
        let perms = {
            let mut perms = ::std::fs::metadata(path)
                .map_err(|error| io_failure(&error, "chmod", path))?
                .permissions();
            perms.set_readonly((bits & 0o200) == 0);
            perms
        };
        ::std::fs::set_permissions(path, perms).map_err(|error| io_failure(&error, "chmod", path))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn utimes_entry(path: &str, atime: f64, mtime: f64) -> Result<(), Error> {
        fn to_system_time(secs: f64) -> ::std::time::SystemTime {
            let secs = if secs.is_finite() { secs } else { 0.0 };
            if secs >= 0.0 {
                ::std::time::UNIX_EPOCH + ::std::time::Duration::from_secs_f64(secs)
            } else {
                ::std::time::UNIX_EPOCH
                    .checked_sub(::std::time::Duration::from_secs_f64(-secs))
                    .unwrap_or(::std::time::UNIX_EPOCH)
            }
        }
        let file = ::std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|error| io_failure(&error, "utime", path))?;
        let times = ::std::fs::FileTimes::new()
            .set_accessed(to_system_time(atime))
            .set_modified(to_system_time(mtime));
        file.set_times(times)
            .map_err(|error| io_failure(&error, "utime", path))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn cp_entry(
        src: &str,
        dest: &str,
        recursive: bool,
        force: bool,
        error_on_exist: bool,
    ) -> Result<(), Error> {
        let sep = if cfg!(windows) { '\\' } else { '/' };
        let meta = ::std::fs::metadata(src)
            .map_err(|error| io_failure(&error, "stat", src))?;
        if meta.is_dir() && !recursive {
            return Err(failure(IS_DIRECTORY, "cp", Some(src)));
        }
        let mut stack: Vec<(String, String)> = ::std::vec![(String::from(src), String::from(dest))];
        while let Some((from, to)) = stack.pop() {
            let m = ::std::fs::metadata(&from)
                .map_err(|error| io_failure(&error, "stat", &from))?;
            if m.is_dir() {
                ::std::fs::create_dir_all(&to)
                    .map_err(|error| io_failure(&error, "mkdir", &to))?;
                let entries = ::std::fs::read_dir(&from)
                    .map_err(|error| io_failure(&error, "scandir", &from))?;
                for entry in entries {
                    let entry = entry.map_err(|error| io_failure(&error, "scandir", &from))?;
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let child_from = ::std::format!("{from}{sep}{name}");
                    let child_to = ::std::format!("{to}{sep}{name}");
                    stack.push((child_from, child_to));
                }
            } else {
                if ::std::fs::symlink_metadata(&to).is_ok() && !force {
                    if error_on_exist {
                        let message = ::std::format!(
                            "Path is a file: cp returned EEXIST (file already exists) {to}"
                        );
                        return Err(Error::new("SystemError", units(&message)));
                    }
                    continue;
                }
                if let Some(parent) = ::std::path::Path::new(&to).parent()
                    && !parent.as_os_str().is_empty()
                {
                    let _ = ::std::fs::create_dir_all(parent);
                }
                ::std::fs::copy(&from, &to)
                    .map(|_| ())
                    .map_err(|error| system_failure(code(&error), "copyfile", Some(&from), Some(&to)))?;
            }
        }
        Ok(())
    }

    /// `appendFileSync(path, text)`.
    pub fn append_file_text(path: &[u16], data: &[u16]) -> Result<(), Error> {
        append(&path_of(path), String::from_utf16_lossy(data).as_bytes())
    }

    /// `appendFileSync(path, bytes)`.
    pub fn append_file_bytes(path: &[u16], data: &[u8]) -> Result<(), Error> {
        append(&path_of(path), data)
    }

    /// `unlinkSync(path)`.
    pub fn unlink(path: &[u16]) -> Result<(), Error> {
        remove_file(&path_of(path))
    }

    /// `rmSync(path, { recursive, force })`.
    pub fn rm(path: &[u16], recursive: bool, force: bool) -> Result<(), Error> {
        remove_entry(&path_of(path), recursive, force)
    }

    /// `renameSync(oldPath, newPath)`.
    pub fn rename(old_path: &[u16], new_path: &[u16]) -> Result<(), Error> {
        rename_entry(&path_of(old_path), &path_of(new_path))
    }

    /// `node:fs` `Stats`: metadata snapshot of a file or directory.
    #[derive(Clone, Debug)]
    pub struct Stats {
        pub is_file: bool,
        pub is_dir: bool,
        pub is_symlink: bool,
        pub size: f64,
        pub mtime_ms: f64,
        pub atime_ms: f64,
        pub ctime_ms: f64,
        pub birthtime_ms: f64,
    }

    /// `node:fs` `Dirent`: directory entry from `readdirSync(..., { withFileTypes: true })`.
    #[derive(Clone, Debug)]
    pub struct Dirent {
        pub name: Vec<u16>,
        pub parent_path: Vec<u16>,
        pub is_file: bool,
        pub is_dir: bool,
        pub is_symlink: bool,
    }

    fn system_time_ms(time: ::std::io::Result<::std::time::SystemTime>) -> f64 {
        match time {
            Ok(t) => match t.duration_since(::std::time::UNIX_EPOCH) {
                Ok(d) => d.as_secs_f64() * 1000.0,
                Err(e) => -(e.duration().as_secs_f64() * 1000.0),
            },
            Err(_) => 0.0,
        }
    }

    fn stats_from_meta(meta: &::std::fs::Metadata) -> Stats {
        let mtime_ms = system_time_ms(meta.modified());
        let atime_ms = system_time_ms(meta.accessed());
        let birthtime_ms = system_time_ms(meta.created());
        Stats {
            is_file: meta.is_file(),
            is_dir: meta.is_dir(),
            is_symlink: meta.file_type().is_symlink(),
            size: meta.len() as f64,
            mtime_ms,
            atime_ms,
            ctime_ms: mtime_ms,
            birthtime_ms,
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn stat_entry(path: &str, follow: bool) -> Result<Stats, Error> {
        let meta = if follow {
            ::std::fs::metadata(path).map_err(|error| io_failure(&error, "stat", path))?
        } else {
            ::std::fs::symlink_metadata(path).map_err(|error| io_failure(&error, "lstat", path))?
        };
        Ok(stats_from_meta(&meta))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn stat_entry_optional(path: &str, follow: bool) -> Result<Option<Stats>, Error> {
        let meta = if follow {
            ::std::fs::metadata(path)
        } else {
            ::std::fs::symlink_metadata(path)
        };
        match meta {
            Ok(meta) => Ok(Some(stats_from_meta(&meta))),
            Err(error)
                if matches!(
                    error.kind(),
                    ::std::io::ErrorKind::NotFound | ::std::io::ErrorKind::NotADirectory
                ) =>
            {
                Ok(None)
            }
            Err(error) => Err(io_failure(
                &error,
                if follow { "stat" } else { "lstat" },
                path,
            )),
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn realpath_entry(path: &str) -> Result<Vec<u16>, Error> {
        let canon = ::std::fs::canonicalize(path)
            .map_err(|error| io_failure(&error, "lstat", path))?;
        let s = canon.to_string_lossy();
        let trimmed = if cfg!(windows) {
            s.strip_prefix(r"\\?\").unwrap_or(&s)
        } else {
            &s
        };
        Ok(trimmed.encode_utf16().collect())
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn mkdtemp_entry(prefix: &str) -> Result<Vec<u16>, Error> {
        use ::std::collections::hash_map::RandomState;
        use ::std::hash::{BuildHasher, Hasher};
        const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        for attempt in 0..64u64 {
            let mut h = RandomState::new().build_hasher();
            h.write_u64(attempt);
            let mut seed = h.finish();
            let mut candidate = String::from(prefix);
            for _ in 0..6 {
                let idx = (seed as usize) % ALPHABET.len();
                candidate.push(ALPHABET[idx] as char);
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            }
            match ::std::fs::create_dir(&candidate) {
                Ok(()) => return Ok(candidate.encode_utf16().collect()),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(io_failure(&e, "mkdtemp", &candidate)),
            }
        }
        Err(failure(("EEXIST", "file already exists"), "mkdtemp", Some(prefix)))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn rmdir_entry(path: &str) -> Result<(), Error> {
        ::std::fs::remove_dir(path).map_err(|error| io_failure(&error, "rmdir", path))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn truncate_entry(path: &str, len: f64) -> Result<(), Error> {
        let size = if len.is_finite() && len > 0.0 { len as u64 } else { 0 };
        let file = ::std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|error| io_failure(&error, "open", path))?;
        file.set_len(size)
            .map_err(|error| io_failure(&error, "ftruncate", path))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn access_entry(path: &str) -> Result<(), Error> {
        ::std::fs::metadata(path)
            .map(|_| ())
            .map_err(|error| io_failure(&error, "access", path))
    }

    /// `statSync(path)`.
    pub fn stat(path: &[u16]) -> Result<Stats, Error> {
        stat_entry(&path_of(path), true)
    }

    /// `statSync(path, { throwIfNoEntry: false })`.
    pub fn stat_optional(path: &[u16]) -> Result<Option<Stats>, Error> {
        stat_entry_optional(&path_of(path), true)
    }

    /// `lstatSync(path)`.
    pub fn lstat(path: &[u16]) -> Result<Stats, Error> {
        stat_entry(&path_of(path), false)
    }

    /// `lstatSync(path, { throwIfNoEntry: false })`.
    pub fn lstat_optional(path: &[u16]) -> Result<Option<Stats>, Error> {
        stat_entry_optional(&path_of(path), false)
    }

    /// `realpathSync(path)`.
    pub fn realpath(path: &[u16]) -> Result<Vec<u16>, Error> {
        realpath_entry(&path_of(path))
    }

    /// `linkSync(existingPath, newPath)`.
    pub fn link(existing: &[u16], new_path: &[u16]) -> Result<(), Error> {
        link_entry(&path_of(existing), &path_of(new_path))
    }

    /// `symlinkSync(target, path, type?)`.
    pub fn symlink(target: &[u16], path: &[u16], kind: &[u16]) -> Result<(), Error> {
        symlink_entry(&path_of(target), &path_of(path), &path_of(kind))
    }

    /// `readlinkSync(path)`.
    pub fn readlink(path: &[u16]) -> Result<Vec<u16>, Error> {
        readlink_entry(&path_of(path))
    }

    /// `chmodSync(path, mode)`.
    pub fn chmod(path: &[u16], mode: f64) -> Result<(), Error> {
        chmod_entry(&path_of(path), mode)
    }

    /// `utimesSync(path, atime, mtime)`.
    pub fn utimes(path: &[u16], atime: f64, mtime: f64) -> Result<(), Error> {
        utimes_entry(&path_of(path), atime, mtime)
    }

    /// `mkdtempSync(prefix)`.
    pub fn mkdtemp(prefix: &[u16]) -> Result<Vec<u16>, Error> {
        mkdtemp_entry(&path_of(prefix))
    }

    /// `rmdirSync(path)`.
    pub fn rmdir(path: &[u16]) -> Result<(), Error> {
        rmdir_entry(&path_of(path))
    }

    /// `truncateSync(path, len?)`.
    pub fn truncate(path: &[u16], len: f64) -> Result<(), Error> {
        truncate_entry(&path_of(path), len)
    }

    /// `accessSync(path)`.
    pub fn access(path: &[u16]) -> Result<(), Error> {
        access_entry(&path_of(path))
    }

    pub fn stats_is_file(s: Stats) -> bool { s.is_file }
    pub fn stats_is_dir(s: Stats) -> bool { s.is_dir }
    pub fn stats_is_symlink(s: Stats) -> bool { s.is_symlink }
    pub fn stats_size(s: Stats) -> f64 { s.size }
    pub fn stats_mtime_ms(s: Stats) -> f64 { s.mtime_ms }
    pub fn stats_atime_ms(s: Stats) -> f64 { s.atime_ms }
    pub fn stats_ctime_ms(s: Stats) -> f64 { s.ctime_ms }
    pub fn stats_birthtime_ms(s: Stats) -> f64 { s.birthtime_ms }

    /// `copyFileSync(src, dest)`.
    pub fn copy_file(src: &[u16], dest: &[u16]) -> Result<(), Error> {
        copy_entry(&path_of(src), &path_of(dest))
    }

    /// `cpSync(src, dest, { recursive, force, errorOnExist })`.
    pub fn cp(
        src: &[u16],
        dest: &[u16],
        recursive: bool,
        force: bool,
        error_on_exist: bool,
    ) -> Result<(), Error> {
        cp_entry(&path_of(src), &path_of(dest), recursive, force, error_on_exist)
    }

    // @helper host_fs_streams
    /// The files of node:fs's streams by handle (`None`: a directory, which Node.js opens
    /// and fails to read).
    type Streams = (u64, Vec<(u64, Option<::std::fs::File>)>);

    static STREAMS: ::std::sync::Mutex<Streams> = ::std::sync::Mutex::new((0, Vec::new()));

    fn streams() -> ::std::sync::MutexGuard<'static, Streams> {
        STREAMS
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn open_file(path: &[u16], flags: &[u16]) -> Result<f64, Error> {
        let path = path_of(path);
        let mut options = ::std::fs::OpenOptions::new();
        match String::from_utf16_lossy(flags).as_str() {
            "r" => options.read(true),
            "r+" => options.read(true).write(true),
            "w" => options.write(true).create(true).truncate(true),
            "w+" => options.read(true).write(true).create(true).truncate(true),
            "wx" => options.write(true).create_new(true),
            "a" => options.append(true).create(true),
            "a+" => options.read(true).append(true).create(true),
            "ax" => options.append(true).create_new(true),
            other => ::std::panic!("TypeError: unsupported file flags {other}"),
        };
        let file = match options.open(&path) {
            Ok(file) => Some(file),
            Err(_)
                if String::from_utf16_lossy(flags) == "r"
                    && ::std::path::Path::new(&path).is_dir() =>
            {
                None
            }
            Err(error) => return Err(io_failure(&error, "open", &path)),
        };
        let mut state = streams();
        state.0 += 1;
        let handle = state.0;
        state.1.push((handle, file));
        Ok(handle as f64)
    }

    fn with_stream<T>(
        handle: f64,
        syscall: &'static str,
        run: impl FnOnce(&mut ::std::fs::File) -> ::std::io::Result<T>,
    ) -> Result<T, Error> {
        let mut state = streams();
        let Some((_, file)) = state.1.iter_mut().find(|(id, _)| *id == handle as u64) else {
            return Err(failure(("EBADF", "bad file descriptor"), syscall, None));
        };
        let Some(file) = file else {
            let directory = ("EISDIR", "illegal operation on a directory");
            return Err(failure(directory, syscall, None));
        };
        run(file).map_err(|error| failure(code(&error), syscall, None))
    }

    fn read_file_at(handle: f64, size: f64, position: f64) -> Result<Vec<u8>, Error> {
        use ::std::io::{Read, Seek};
        with_stream(handle, "read", |file| {
            file.seek(::std::io::SeekFrom::Start(position as u64))?;
            let mut data = ::std::vec![0; size as usize];
            let count = file.read(&mut data)?;
            data.truncate(count);
            Ok(data)
        })
    }

    static FAILURE: ::std::sync::Mutex<Option<Error>> = ::std::sync::Mutex::new(None);

    fn failed_stream() -> ::std::sync::MutexGuard<'static, Option<Error>> {
        FAILURE
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn kept<T>(result: Result<T, Error>) -> Option<T> {
        match result {
            Ok(value) => Some(value),
            Err(error) => {
                *failed_stream() = Some(error);
                None
            }
        }
    }

    /// Whether a stream operation failed since its error was last taken.
    pub fn stream_failed() -> bool {
        failed_stream().is_some()
    }

    /// The error of the failed operation.
    pub fn stream_error() -> Error {
        failed_stream()
            .take()
            .expect("a failed file stream operation")
    }

    /// The new stream's handle, or -1.
    pub fn open_stream(path: &[u16], flags: &[u16]) -> f64 {
        kept(open_file(path, flags)).unwrap_or(-1.0)
    }

    /// The bytes at `position`, none at the end or after a failure.
    pub fn read_stream(handle: f64, size: f64, position: f64) -> Vec<u8> {
        kept(read_file_at(handle, size, position)).unwrap_or_default()
    }

    pub fn write_stream(handle: f64, data: &[u8]) -> bool {
        use ::std::io::Write;
        kept(with_stream(handle, "write", |file| file.write_all(data))).is_some()
    }

    pub fn close_stream(handle: f64) {
        streams().1.retain(|(id, _)| *id != handle as u64);
    }
    // @end-helper

    // @helper host_fs_promises
    use super::__tsr_async::{Promise, host_thread};

    /// `readFile(path)` of `node:fs/promises`.
    pub fn read_file_async(path: &[u16]) -> Promise<Vec<u8>> {
        let path = path_of(path);
        host_thread(move || read(&path))
    }

    /// `readFile(path, 'utf8' | 'latin1')` of `node:fs/promises`.
    pub fn read_file_text_async(path: &[u16], latin1: bool) -> Promise<Vec<u16>> {
        let path = path_of(path);
        host_thread(move || Ok(decode(&read(&path)?, latin1)))
    }

    /// `writeFile(path, text)` of `node:fs/promises`.
    pub fn write_file_text_async(path: &[u16], data: &[u16]) -> Promise<()> {
        let path = path_of(path);
        let data = String::from_utf16_lossy(data);
        host_thread(move || write(&path, data.as_bytes()))
    }

    /// `writeFile(path, bytes)` of `node:fs/promises`.
    pub fn write_file_bytes_async(path: &[u16], data: &[u8]) -> Promise<()> {
        let path = path_of(path);
        let data = data.to_vec();
        host_thread(move || write(&path, &data))
    }

    /// `readdir(path)` of `node:fs/promises`.
    pub fn read_dir_async(path: &[u16]) -> Promise<Vec<Vec<u16>>> {
        let path = path_of(path);
        host_thread(move || list(&path))
    }

    /// `readdir(path, { recursive: true })` of `node:fs/promises`.
    pub fn read_dir_recursive_async(path: &[u16]) -> Promise<Vec<Vec<u16>>> {
        let path = path_of(path);
        host_thread(move || list_recursive(&path))
    }

    /// `readdir(path, { withFileTypes: true, recursive })` of `node:fs/promises`.
    pub fn read_dir_dirents_async(path: &[u16], recursive: bool) -> Promise<Vec<Dirent>> {
        let path = path_of(path);
        host_thread(move || list_dirents(&path, recursive))
    }

    /// `mkdir(path, { recursive })` of `node:fs/promises`.
    pub fn mkdir_async(path: &[u16], recursive: bool) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || make(&path, recursive))
    }

    /// `appendFile(path, text)` of `node:fs/promises`.
    pub fn append_file_text_async(path: &[u16], data: &[u16]) -> Promise<()> {
        let path = path_of(path);
        let data = String::from_utf16_lossy(data);
        host_thread(move || append(&path, data.as_bytes()))
    }

    /// `appendFile(path, bytes)` of `node:fs/promises`.
    pub fn append_file_bytes_async(path: &[u16], data: &[u8]) -> Promise<()> {
        let path = path_of(path);
        let data = data.to_vec();
        host_thread(move || append(&path, &data))
    }

    /// `unlink(path)` of `node:fs/promises`.
    pub fn unlink_async(path: &[u16]) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || remove_file(&path))
    }

    /// `rm(path, { recursive, force })` of `node:fs/promises`.
    pub fn rm_async(path: &[u16], recursive: bool, force: bool) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || remove_entry(&path, recursive, force))
    }

    /// `rename(oldPath, newPath)` of `node:fs/promises`.
    pub fn rename_async(old_path: &[u16], new_path: &[u16]) -> Promise<()> {
        let old_path = path_of(old_path);
        let new_path = path_of(new_path);
        host_thread(move || rename_entry(&old_path, &new_path))
    }

    /// `copyFile(src, dest)` of `node:fs/promises`.
    pub fn copy_file_async(src: &[u16], dest: &[u16]) -> Promise<()> {
        let src = path_of(src);
        let dest = path_of(dest);
        host_thread(move || copy_entry(&src, &dest))
    }

    /// `cp(src, dest, { recursive, force, errorOnExist })` of `node:fs/promises`.
    pub fn cp_async(
        src: &[u16],
        dest: &[u16],
        recursive: bool,
        force: bool,
        error_on_exist: bool,
    ) -> Promise<()> {
        let src = path_of(src);
        let dest = path_of(dest);
        host_thread(move || cp_entry(&src, &dest, recursive, force, error_on_exist))
    }

    /// `stat(path)` of `node:fs/promises`.
    pub fn stat_async(path: &[u16]) -> Promise<Stats> {
        let path = path_of(path);
        host_thread(move || stat_entry(&path, true))
    }

    /// `lstat(path)` of `node:fs/promises`.
    pub fn lstat_async(path: &[u16]) -> Promise<Stats> {
        let path = path_of(path);
        host_thread(move || stat_entry(&path, false))
    }

    /// `realpath(path)` of `node:fs/promises`.
    pub fn realpath_async(path: &[u16]) -> Promise<Vec<u16>> {
        let path = path_of(path);
        host_thread(move || realpath_entry(&path))
    }

    /// `link(existingPath, newPath)` of `node:fs/promises`.
    pub fn link_async(existing: &[u16], new_path: &[u16]) -> Promise<()> {
        let existing = path_of(existing);
        let new_path = path_of(new_path);
        host_thread(move || link_entry(&existing, &new_path))
    }

    /// `symlink(target, path, type?)` of `node:fs/promises`.
    pub fn symlink_async(target: &[u16], path: &[u16], kind: &[u16]) -> Promise<()> {
        let target = path_of(target);
        let path = path_of(path);
        let kind = path_of(kind);
        host_thread(move || symlink_entry(&target, &path, &kind))
    }

    /// `readlink(path)` of `node:fs/promises`.
    pub fn readlink_async(path: &[u16]) -> Promise<Vec<u16>> {
        let path = path_of(path);
        host_thread(move || readlink_entry(&path))
    }

    /// `chmod(path, mode)` of `node:fs/promises`.
    pub fn chmod_async(path: &[u16], mode: f64) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || chmod_entry(&path, mode))
    }

    /// `utimes(path, atime, mtime)` of `node:fs/promises`.
    pub fn utimes_async(path: &[u16], atime: f64, mtime: f64) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || utimes_entry(&path, atime, mtime))
    }

    /// `mkdtemp(prefix)` of `node:fs/promises`.
    pub fn mkdtemp_async(prefix: &[u16]) -> Promise<Vec<u16>> {
        let prefix = path_of(prefix);
        host_thread(move || mkdtemp_entry(&prefix))
    }

    /// `rmdir(path)` of `node:fs/promises`.
    pub fn rmdir_async(path: &[u16]) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || rmdir_entry(&path))
    }

    /// `truncate(path, len?)` of `node:fs/promises`.
    pub fn truncate_async(path: &[u16], len: f64) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || truncate_entry(&path, len))
    }

    /// `access(path)` of `node:fs/promises`.
    pub fn access_async(path: &[u16]) -> Promise<()> {
        let path = path_of(path);
        host_thread(move || access_entry(&path))
    }
    // @end-helper
}
