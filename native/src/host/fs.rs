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
    use ::std::path::PathBuf;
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

    /// libuv's code and description of an I/O error.
    fn code(error: &::std::io::Error) -> (&'static str, &'static str) {
        #[cfg(windows)]
        if error.raw_os_error() == Some(123) {
            // ERROR_INVALID_NAME, which libuv reports as ENOENT.
            return ("ENOENT", "no such file or directory");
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

    fn failure(code: (&str, &str), syscall: &str, path: Option<&str>) -> Error {
        let (code, description) = code;
        let message = match path {
            Some(path) => ::std::format!("{code}: {description}, {syscall} '{}'", shown(path)),
            None => ::std::format!("{code}: {description}, {syscall}"),
        };
        Error::new("Error", message.encode_utf16().collect())
    }

    fn io_failure(error: &::std::io::Error, syscall: &str, path: &str) -> Error {
        failure(code(error), syscall, Some(path))
    }

    const IS_DIRECTORY: (&str, &str) = ("EISDIR", "illegal operation on a directory");

    fn read(path: &str) -> Result<Vec<u8>, Error> {
        // Node.js opens a directory, then fails to read it.
        if ::std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(failure(IS_DIRECTORY, "read", None));
        }
        ::std::fs::read(path).map_err(|error| io_failure(&error, "open", path))
    }

    fn decode(bytes: &[u8], latin1: bool) -> Vec<u16> {
        if latin1 {
            bytes.iter().map(|&byte| u16::from(byte)).collect()
        } else {
            String::from_utf8_lossy(bytes).encode_utf16().collect()
        }
    }

    fn write(path: &str, data: &[u8]) -> Result<(), Error> {
        if ::std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
            return Err(failure(IS_DIRECTORY, "open", Some(path)));
        }
        ::std::fs::write(path, data).map_err(|error| io_failure(&error, "open", path))
    }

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

    /// `readFileSync(path)`.
    pub fn read_file(path: &[u16]) -> Result<Vec<u8>, Error> {
        read(&path_of(path))
    }

    /// `readFileSync(path, 'utf8' | 'latin1')`.
    pub fn read_file_text(path: &[u16], latin1: bool) -> Result<Vec<u16>, Error> {
        Ok(decode(&read(&path_of(path))?, latin1))
    }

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
        !path.contains('\0') && ::std::fs::metadata(PathBuf::from(path)).is_ok()
    }

    /// `readdirSync(path)`.
    pub fn read_dir(path: &[u16]) -> Result<Vec<Vec<u16>>, Error> {
        list(&path_of(path))
    }

    /// `mkdirSync(path, { recursive })`.
    pub fn mkdir(path: &[u16], recursive: bool) -> Result<(), Error> {
        make(&path_of(path), recursive)
    }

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
            .map_err(|error| io_failure(&error, "write", path))
    }

    fn remove_file(path: &str) -> Result<(), Error> {
        ::std::fs::remove_file(path).map_err(|error| io_failure(&error, "unlink", path))
    }

    fn remove_entry(path: &str, recursive: bool, force: bool) -> Result<(), Error> {
        match ::std::fs::symlink_metadata(path) {
            Ok(meta) => {
                if meta.is_dir() {
                    if !recursive {
                        return Err(failure(
                            ("ERR_FS_EISDIR", "Path is a directory"),
                            "rm",
                            Some(path),
                        ));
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

    fn rename_entry(old_path: &str, new_path: &str) -> Result<(), Error> {
        ::std::fs::rename(old_path, new_path).map_err(|error| io_failure(&error, "rename", old_path))
    }

    fn copy_entry(src: &str, dest: &str) -> Result<(), Error> {
        ::std::fs::copy(src, dest)
            .map(|_| ())
            .map_err(|error| io_failure(&error, "copyfile", src))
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

    /// `copyFileSync(src, dest)`.
    pub fn copy_file(src: &[u16], dest: &[u16]) -> Result<(), Error> {
        copy_entry(&path_of(src), &path_of(dest))
    }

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
    // @end-helper
}
