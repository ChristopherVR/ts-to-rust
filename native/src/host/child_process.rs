/// `node:child_process`: synchronous child processes (`execFileSync`, `spawnSync`),
/// embedded in generated code that uses them (see docs/language/host-apis.md).
pub mod __tsr_host_child_process {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use super::__tsr_host_node_buffer::{self as buffer, Buffer};
    use ::std::string::String;
    use ::std::vec::Vec;

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn decode(bytes: Vec<u8>, encoding: &[u16]) -> Result<Vec<u16>, Error> {
        let len = bytes.len() as f64;
        buffer::string(buffer::from_bytes(bytes), encoding, 0.0, len)
    }

    /// Result of `spawnSync(command, args?, options?)`.
    #[derive(Clone, Debug)]
    pub struct SpawnSyncResult {
        pub pid: f64,
        pub stdout: Vec<u8>,
        pub stderr: Vec<u8>,
        pub status: Option<f64>,
        pub error: Option<Error>,
        pub encoding: Vec<u16>,
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn run_command(
        file: &str,
        args: &[Vec<u16>],
        cwd: Option<Vec<u16>>,
        input: Option<Vec<u8>>,
        encoding: Vec<u16>,
    ) -> SpawnSyncResult {
        use ::std::io::Write;
        use ::std::process::{Command, Stdio};

        let mut cmd = Command::new(file);
        for arg in args {
            cmd.arg(String::from_utf16_lossy(arg));
        }
        if let Some(dir) = cwd {
            cmd.current_dir(String::from_utf16_lossy(&dir));
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        if input.is_some() {
            cmd.stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let msg = ::std::format!("spawnSync {file} {err}");
                return SpawnSyncResult {
                    pid: 0.0,
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    status: None,
                    error: Some(Error::new("Error", units(&msg))),
                    encoding,
                };
            }
        };
        let pid = f64::from(child.id());
        if let Some(bytes) = input
            && let Some(mut stdin) = child.stdin.take()
        {
            let _ = stdin.write_all(&bytes);
        }
        match child.wait_with_output() {
            Ok(out) => SpawnSyncResult {
                pid,
                stdout: out.stdout,
                stderr: out.stderr,
                status: out.status.code().map(f64::from),
                error: None,
                encoding,
            },
            Err(err) => {
                let msg = ::std::format!("spawnSync {file} {err}");
                SpawnSyncResult {
                    pid,
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    status: None,
                    error: Some(Error::new("Error", units(&msg))),
                    encoding,
                }
            }
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn run_command(
        _file: &str,
        _args: &[Vec<u16>],
        _cwd: Option<Vec<u16>>,
        _input: Option<Vec<u8>>,
        _encoding: Vec<u16>,
    ) -> SpawnSyncResult {
        ::std::panic!("Error: node:child_process is not supported on wasm32")
    }

    /// `spawnSync(command, args?, options?)`.
    pub fn spawn_sync(
        file: &[u16],
        args: Vec<Vec<u16>>,
        cwd: Option<Vec<u16>>,
        input: Option<Vec<u8>>,
        encoding: &[u16],
    ) -> SpawnSyncResult {
        run_command(
            &String::from_utf16_lossy(file),
            &args,
            cwd,
            input,
            encoding.to_vec(),
        )
    }

    /// `execFileSync(file, args?, options?)` returning a `Buffer`.
    pub fn exec_file_sync(
        file: &[u16],
        args: Vec<Vec<u16>>,
        cwd: Option<Vec<u16>>,
        input: Option<Vec<u8>>,
    ) -> Result<Buffer, Error> {
        let name = String::from_utf16_lossy(file);
        let result = run_command(&name, &args, cwd, input, Vec::new());
        if let Some(err) = result.error {
            return Err(err);
        }
        if result.status != Some(0.0) {
            let msg = ::std::format!("Command failed: {name}");
            return Err(Error::new("Error", units(&msg)));
        }
        Ok(buffer::from_bytes(result.stdout))
    }

    /// `execFileSync(file, args?, { encoding })` returning a `string`.
    pub fn exec_file_sync_text(
        file: &[u16],
        args: Vec<Vec<u16>>,
        cwd: Option<Vec<u16>>,
        input: Option<Vec<u8>>,
        encoding: &[u16],
    ) -> Result<Vec<u16>, Error> {
        let name = String::from_utf16_lossy(file);
        let result = run_command(&name, &args, cwd, input, encoding.to_vec());
        if let Some(err) = result.error {
            return Err(err);
        }
        if result.status != Some(0.0) {
            let msg = ::std::format!("Command failed: {name}");
            return Err(Error::new("Error", units(&msg)));
        }
        decode(result.stdout, encoding)
    }

    pub fn result_pid(r: SpawnSyncResult) -> f64 {
        r.pid
    }
    pub fn result_status(r: SpawnSyncResult) -> Option<f64> {
        r.status
    }
    pub fn result_error(r: SpawnSyncResult) -> Option<Error> {
        r.error
    }
    pub fn result_stdout_buf(r: SpawnSyncResult) -> Buffer {
        buffer::from_bytes(r.stdout)
    }
    pub fn result_stderr_buf(r: SpawnSyncResult) -> Buffer {
        buffer::from_bytes(r.stderr)
    }
    pub fn result_stdout_text(r: SpawnSyncResult) -> Result<Vec<u16>, Error> {
        decode(r.stdout, &r.encoding)
    }
    pub fn result_stderr_text(r: SpawnSyncResult) -> Result<Vec<u16>, Error> {
        decode(r.stderr, &r.encoding)
    }
}
