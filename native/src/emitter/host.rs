//! The host platform layer: host APIs that are not ECMAScript (`atob`, `structuredClone`, Web
//! Crypto, ...), implemented by runtime modules under `native/src/host/` on vetted crates.
//!
//! The front end (`src/host.mjs`) lowers each use to an `Expr::Host` (or, for an operation that
//! changes a local typed array in place, a `Stmt::HostUpdate`) naming an operation of the table
//! below. A module that uses an operation embeds its runtime fragment, and the crates the
//! fragment needs are listed in the module header as `// Cargo dependency: ...` lines, which the
//! command line writes to `<output>.deps.toml`. Nothing is embedded or listed for unused APIs.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::Expr;
use crate::types::{Host, Scalar, Typed};

// Preserve the runtime kind even if formatting would give two values the
// same text. Only a string in the first position is a format string.
fn console_wrapper(ty: Scalar) -> Result<String> {
    let arg = format!("self::{CONSOLE}::Arg");
    if let Some(members) = ty.union_members() {
        let path = super::union_path(ty);
        let mut arms = Vec::new();
        for member in members {
            let variant = ty.union_variant(member).expect("a union member");
            let value = if member == Scalar::symbol() {
                format!("{arg}::Symbol(value.text())")
            } else {
                format!("{}(value)", console_wrapper(member)?)
            };
            arms.push(format!("{path}::{variant}(value) => {value}"));
        }
        return Ok(format!("|item: {ty}| match item {{ {} }}", arms.join(", ")));
    }
    Ok(match ty {
        Scalar::Text => format!("{arg}::Text"),
        Scalar::F64 => format!("{arg}::Number"),
        Scalar::Bool => format!("{arg}::Bool"),
        _ if ty == Scalar::symbol() => format!("|item: {ty}| {arg}::Symbol(item.text())"),
        _ => return invalid("unsupported console argument"),
    })
}

/// How an operation's argument is passed to its runtime function.
#[derive(Clone, Copy)]
enum Param {
    /// A `process` listener of errors nothing else handles: a callback of the error, with
    /// `true` of its origin too.
    ErrorListener(bool),
    /// An owned value of the type (cloned from a place).
    Value(fn() -> Scalar),
    /// A string, borrowed as `&[u16]`.
    Text,
    /// Bytes, borrowed as `&[u8]`.
    Bytes,
    /// A Uint8Array local or changed parameter, borrowed as `&mut [u8]`.
    MutableBytes,
    /// A DataView's visible window, borrowed as `&[u8]`.
    DataView,
    /// The native-endian bytes of the visible numeric typed array elements.
    TypedBytes,
    /// An iterator of native-endian byte arrays, one per typed element.
    TypedElements,
    Number,
    Bool,
    /// A compile-time integer (a literal the front end computed), such as key usage bits.
    Bits,
    /// Web Crypto key usages: a literal of their codes as decimal digits (`0` for none),
    /// passed as a `&[u8]` of the codes in order.
    Usages,
    /// Integer pairs the front end computed (Zstandard parameters): a literal `key:value`
    /// list joined with `;` (`-` for none), passed as a `&[(i32, i32)]`.
    Pairs,
}

/// What an operation returns.
#[derive(Clone, Copy)]
enum Returns {
    Type(fn() -> Scalar),
    /// The type of its argument at this index (`structuredClone`, `getRandomValues`).
    Argument(usize),
}

pub(crate) struct Op {
    name: &'static str,
    module: &'static str,
    /// The Rust function the operation calls, or a unit value named in upper case (`Crypto`).
    function: &'static str,
    fragment: Option<&'static str>,
    params: &'static [Param],
    returns: Returns,
    /// The operation can throw (the call returns `Result`).
    pub(crate) throws: bool,
}

fn crypto() -> Scalar {
    Scalar::host(Host::Crypto)
}

fn subtle() -> Scalar {
    Scalar::host(Host::Subtle)
}

fn key() -> Scalar {
    Scalar::host(Host::CryptoKey)
}

fn text() -> Scalar {
    Scalar::Text
}

fn promised_bytes() -> Scalar {
    Scalar::promise(Scalar::typed_of(Typed::U8)).expect("a promise of bytes")
}

fn key_pair() -> Scalar {
    Scalar::host(Host::CryptoKeyPair)
}

fn promised_pair() -> Scalar {
    Scalar::promise(key_pair()).expect("a promise of a key pair")
}

fn dynamic() -> Scalar {
    Scalar::dynamic()
}

fn promised_key() -> Scalar {
    Scalar::promise(key()).expect("a promise of a key")
}

fn promised_bool() -> Scalar {
    Scalar::promise(Scalar::Bool).expect("a promise of a boolean")
}

fn decoder() -> Scalar {
    Scalar::host(Host::TextDecoder)
}

fn blob() -> Scalar {
    Scalar::host(Host::Blob)
}

fn blobs() -> Scalar {
    Scalar::array(blob()).expect("an array of blobs")
}

fn buffer() -> Scalar {
    Scalar::host(Host::Buffer)
}

fn buffers() -> Scalar {
    Scalar::array(buffer()).expect("an array of buffers")
}

fn boolean() -> Scalar {
    Scalar::Bool
}

fn void() -> Scalar {
    Scalar::Void
}

fn number() -> Scalar {
    Scalar::F64
}

fn optional_number() -> Scalar {
    Scalar::OptionalNumber
}

fn controller() -> Scalar {
    Scalar::host(Host::AbortController)
}

fn abort_signal() -> Scalar {
    Scalar::host(Host::AbortSignal)
}

fn optional_signal() -> Scalar {
    Scalar::optional(abort_signal()).expect("an optional signal")
}

/// An `onabort` handler, or `null`.
fn optional_abort_listener() -> Scalar {
    Scalar::optional(abort_listener()).expect("an optional listener")
}

/// An `abort` event listener.
fn abort_listener() -> Scalar {
    Scalar::func(vec![], Scalar::Void).expect("an abort listener")
}

/// A `process` listener taking the exit code.
fn code_listener() -> Scalar {
    Scalar::func(vec![Scalar::F64], Scalar::Void).expect("a process listener")
}

fn async_listener() -> Scalar {
    Scalar::func(vec![], promised_void()).expect("an async process listener")
}

fn async_code_listener() -> Scalar {
    Scalar::func(vec![Scalar::F64], promised_void()).expect("an async process listener")
}

/// A signal listener taking the signal's name.
fn name_listener() -> Scalar {
    Scalar::func(vec![Scalar::Text], Scalar::Void).expect("a signal listener")
}

/// One taking its name and number.
fn numbered_listener() -> Scalar {
    Scalar::func(vec![Scalar::Text, Scalar::F64], Scalar::Void).expect("a signal listener")
}

fn async_name_listener() -> Scalar {
    Scalar::func(vec![Scalar::Text], promised_void()).expect("an async signal listener")
}

fn async_numbered_listener() -> Scalar {
    Scalar::func(vec![Scalar::Text, Scalar::F64], promised_void())
        .expect("an async signal listener")
}

fn signals() -> Scalar {
    Scalar::array(abort_signal()).expect("an array of abort signals")
}

fn optional_bool() -> Scalar {
    Scalar::optional(Scalar::Bool).expect("an optional boolean")
}

fn texts() -> Scalar {
    Scalar::array(Scalar::Text).expect("an array of strings")
}

fn optional_texts() -> Scalar {
    Scalar::optional(texts()).expect("an optional array of strings")
}

fn text_rows() -> Scalar {
    Scalar::array(texts()).expect("an array of string arrays")
}

fn promised_dynamic() -> Scalar {
    Scalar::promise(Scalar::dynamic()).expect("a promise of a dynamic value")
}

fn promised_text() -> Scalar {
    Scalar::promise(Scalar::Text).expect("a promise of a string")
}

fn promised_texts() -> Scalar {
    Scalar::promise(texts()).expect("a promise of strings")
}

fn promised_void() -> Scalar {
    Scalar::promise(Scalar::Void).expect("a promise of nothing")
}

fn never() -> Scalar {
    Scalar::never()
}

fn optional_text() -> Scalar {
    Scalar::OptionalText
}

fn url() -> Scalar {
    Scalar::host(Host::Url)
}

fn optional_url() -> Scalar {
    Scalar::optional(url()).expect("an optional URL")
}

fn search_params() -> Scalar {
    Scalar::host(Host::UrlSearchParams)
}

fn node_hash() -> Scalar {
    Scalar::host(Host::Hash)
}

fn bytes() -> Scalar {
    Scalar::typed_of(Typed::U8)
}

fn response() -> Scalar {
    Scalar::host(Host::Response)
}

fn promised_response() -> Scalar {
    Scalar::promise(response()).expect("a promise of a response")
}

fn headers() -> Scalar {
    Scalar::host(Host::Headers)
}

fn formdata() -> Scalar {
    Scalar::host(Host::FormData)
}
fn stats() -> Scalar {
    Scalar::host(Host::Stats)
}
fn dirent() -> Scalar {
    Scalar::host(Host::Dirent)
}
fn spawn_sync_result() -> Scalar {
    Scalar::host(Host::SpawnSyncResult)
}
fn dirents() -> Scalar {
    Scalar::array(dirent()).expect("dirents")
}
fn promised_dirents() -> Scalar {
    Scalar::promise(dirents()).expect("promised dirents")
}
fn optional_stats() -> Scalar {
    Scalar::optional(stats()).expect("optional stats")
}
fn promised_stats() -> Scalar {
    Scalar::promise(stats()).expect("promised stats")
}

fn optional_headers() -> Scalar {
    Scalar::optional(headers()).expect("optional headers")
}

fn fetch_input() -> Scalar {
    Scalar::host(Host::FetchInput)
}

fn request() -> Scalar {
    Scalar::host(Host::Request)
}

fn request_init() -> Scalar {
    Scalar::host(Host::RequestInit)
}

fn optional_init() -> Scalar {
    Scalar::optional(request_init()).expect("an optional request init")
}

fn body_stream() -> Scalar {
    Scalar::host(Host::BodyStream)
}

fn optional_body_stream() -> Scalar {
    Scalar::optional(body_stream()).expect("an optional body stream")
}

fn body_reader() -> Scalar {
    Scalar::host(Host::BodyReader)
}

fn read_result() -> Scalar {
    Scalar::host(Host::ReadResult)
}

fn promised_read_result() -> Scalar {
    Scalar::promise(read_result()).expect("a promise of a read result")
}

fn optional_bytes() -> Scalar {
    Scalar::optional(bytes()).expect("optional bytes")
}

fn promised_blob() -> Scalar {
    Scalar::promise(blob()).expect("a promise of a blob")
}

fn canvas() -> Scalar {
    Scalar::host(Host::Canvas)
}

fn context2d() -> Scalar {
    Scalar::host(Host::Context2d)
}

fn optional_context() -> Scalar {
    Scalar::optional(context2d()).expect("an optional context")
}

fn gradient() -> Scalar {
    Scalar::host(Host::Gradient)
}

fn path2d() -> Scalar {
    Scalar::host(Host::Path2d)
}

fn image_data() -> Scalar {
    Scalar::host(Host::ImageData)
}

fn numbers() -> Scalar {
    Scalar::array(Scalar::F64).expect("an array of numbers")
}

/// The callback of `canvas.toBlob`.
fn blob_callback() -> Scalar {
    Scalar::func(
        vec![Scalar::optional(blob()).expect("an optional blob")],
        Scalar::Void,
    )
    .expect("a blob callback")
}

fn performance_entry() -> Scalar {
    Scalar::host(Host::PerformanceEntry)
}

fn number_format() -> Scalar {
    Scalar::host(Host::NumberFormat)
}

fn plural_rules() -> Scalar {
    Scalar::host(Host::PluralRules)
}

fn date_time_format() -> Scalar {
    Scalar::host(Host::DateTimeFormat)
}

fn list_format() -> Scalar {
    Scalar::host(Host::ListFormat)
}

fn relative_time_format() -> Scalar {
    Scalar::host(Host::RelativeTimeFormat)
}

fn display_names() -> Scalar {
    Scalar::host(Host::DisplayNames)
}

fn collator() -> Scalar {
    Scalar::host(Host::Collator)
}

fn segmenter() -> Scalar {
    Scalar::host(Host::Segmenter)
}

fn performance_entries() -> Scalar {
    Scalar::array(performance_entry()).expect("an array of performance entries")
}

/// The callback of `inflate(data, callback)` and the other asynchronous decompressions of
/// `node:zlib`: `(error: Error | null, result: Buffer) => void`.
fn zlib_callback() -> Scalar {
    Scalar::func(vec![optional_error(), buffer()], Scalar::Void).expect("a zlib callback")
}

fn optional_error() -> Scalar {
    Scalar::optional(Scalar::error()).expect("an optional error")
}

/// A zlib callback whose result parameter is optional (`result?: Buffer`).
fn zlib_optional_callback() -> Scalar {
    Scalar::func(
        vec![
            optional_error(),
            Scalar::optional(buffer()).expect("an optional buffer"),
        ],
        Scalar::Void,
    )
    .expect("a zlib callback")
}

/// The crate the JavaScript host bridge of a `wasm32` build needs (`native/src/host/js.rs`).
pub(crate) const WASM_BINDGEN: &str = r#"wasm32:wasm-bindgen = "=0.2.130""#;

const BLOB: &str = "__tsr_host_blob";
const BASE64: &str = "__tsr_host_base64";
const CRYPTO: &str = "__tsr_host_crypto";
const BUFFER: &str = "__tsr_host_buffer";
const NODE_BUFFER: &str = "__tsr_host_node_buffer";
const URI: &str = "__tsr_host_uri";
const ENCODING: &str = "__tsr_host_encoding";
const TIME: &str = "__tsr_host_time";
const FS: &str = "__tsr_host_fs";
const ABORT: &str = "__tsr_host_abort";
const CONSOLE: &str = "__tsr_host_console";
const PATH: &str = "__tsr_host_path";
const LOCALTIME: &str = "__tsr_host_localtime";
const LOCALE: &str = "__tsr_host_locale";
const CASE: &str = "__tsr_host_case";
const INTL: &str = "__tsr_host_intl";
const LOCALE_TAGS: &str = "__tsr_host_locale_tags";
/// The generated tables of the formats compiled for locales chosen at run time.
const LOCALE_TABLES: &str = "__tsr_host_locale_tables";
/// The generated texts of compiled formats chosen at run time.
const LOCALE_TEXTS: &str = "__tsr_host_locale_texts";
pub(super) const ICU: &str = "__tsr_host_icu";
const PROCESS: &str = "__tsr_host_process";
const PROCINFO: &str = "__tsr_host_procinfo";
const STDIO: &str = "__tsr_host_stdio";
const STDIN: &str = "__tsr_host_stdin";
const SIGNALS: &str = "__tsr_host_signals";
const URL: &str = "__tsr_host_url";
const FETCH: &str = "__tsr_host_fetch";
const FORMDATA: &str = "__tsr_host_formdata";
const OS: &str = "__tsr_host_os";
const CHILD_PROCESS: &str = "__tsr_host_child_process";
const NODE_CRYPTO: &str = "__tsr_host_node_crypto";
const ZLIB: &str = "__tsr_host_zlib";
const CANVAS: &str = "__tsr_host_canvas";

/// Runtime modules another module's source uses (embedded along with it).
const MODULE_NEEDS: &[(&str, &[&str])] = &[
    (URL, &[PATH]),
    (FETCH, &[URL, PATH, BLOB, ABORT, BASE64]),
    (CANVAS, &[BLOB]),
    (NODE_CRYPTO, &[NODE_BUFFER]),
    (ZLIB, &[NODE_BUFFER]),
    (CHILD_PROCESS, &[NODE_BUFFER]),
    (LOCALE_TABLES, &[LOCALE_TAGS, LOCALE]),
];
/// The event loop (native/src/async_runtime.rs), embedded with promises.
const ASYNC: &str = "__tsr_async";

/// The crates a runtime fragment needs (`None` for the parts outside fragments).
type FragmentCrates = (Option<&'static str>, &'static [&'static str]);

/// The runtime modules: name, source and the crates of their fragments.
const MODULES: &[(&str, &str, &[FragmentCrates])] = &[
    (BLOB, include_str!("../host/blob.rs"), &[]),
    (super::buffers::VIEWS, include_str!("../host/views.rs"), &[]),
    (BASE64, include_str!("../host/base64.rs"), &[]),
    (BUFFER, include_str!("../host/buffer.rs"), &[]),
    (NODE_BUFFER, include_str!("../host/node_buffer.rs"), &[]),
    (URI, include_str!("../host/uri.rs"), &[]),
    (
        ENCODING,
        include_str!("../host/encoding.rs"),
        &[
            (Some("host_legacy_text"), &[r#"encoding_rs = "=0.8.35""#]),
            (Some("host_table_text"), &[]),
        ],
    ),
    (TIME, include_str!("../host/time.rs"), &[]),
    // std natively; on `wasm32` the Node.js host's own `node:fs`.
    (
        FS,
        include_str!("../host/fs.rs"),
        &[(
            None,
            &[
                r#"wasm32:js-sys = "=0.3.107""#,
                r#"wasm32:wasm-bindgen = "=0.2.130""#,
            ],
        )],
    ),
    (ABORT, include_str!("../host/abort.rs"), &[]),
    (CONSOLE, include_str!("../host/console.rs"), &[]),
    (PATH, include_str!("../host/path.rs"), &[]),
    (PROCESS, include_str!("../host/process.rs"), &[]),
    // Readings of the process, each with the crates it needs: none needs `unsafe` here.
    (
        PROCINFO,
        include_str!("../host/procinfo.rs"),
        &[
            (
                Some("host_proc_heap"),
                &[r#"native:cap = { version = "=0.1.2", features = ["stats"] }"#],
            ),
            (
                Some("host_proc_rss"),
                &[r#"native:memory-stats = "=1.2.0""#],
            ),
            (
                Some("host_proc_cpu"),
                &[
                    r#"windows:winsafe = { version = "=0.0.29", features = ["kernel", "psapi"] }"#,
                    r#"unix:nix = { version = "=0.31.4", default-features = false, features = ["process", "resource"] }"#,
                ],
            ),
            (
                Some("host_proc_resources"),
                &[
                    r#"windows:winsafe = { version = "=0.0.29", features = ["kernel", "psapi"] }"#,
                    r#"unix:nix = { version = "=0.31.4", default-features = false, features = ["process", "resource"] }"#,
                ],
            ),
            (
                Some("host_proc_uptime"),
                &[r#"windows:winsafe = { version = "=0.0.29", features = ["kernel", "psapi"] }"#],
            ),
            (
                Some("host_proc_ppid"),
                &[r#"windows:winsafe = { version = "=0.0.29", features = ["kernel", "psapi"] }"#],
            ),
            (
                Some("host_proc_title"),
                &[
                    r#"windows:console = "=0.16.8""#,
                    r#"unix:nix = { version = "=0.31.4", default-features = false, features = ["process", "resource"] }"#,
                ],
            ),
        ],
    ),
    (
        STDIO,
        include_str!("../host/stdio.rs"),
        &[
            (Some("host_stdio_write"), &[]),
            (
                Some("host_stdio_terminal"),
                &[r#"native:terminal_size = "=0.4.4""#],
            ),
        ],
    ),
    (FORMDATA, include_str!("../host/formdata.rs"), &[]),
    (STDIN, include_str!("../host/stdin.rs"), &[]),
    // signal-hook on Unix and tokio's console events on Windows: neither needs `unsafe` here.
    (
        SIGNALS,
        include_str!("../host/signals.rs"),
        &[(
            None,
            &[
                r#"unix:signal-hook = "=0.3.18""#,
                r#"windows:tokio = { version = "=1.55.0", default-features = false, features = ["signal"] }"#,
                // `SIGWINCH` on Windows is a change of the console window's size.
                r#"native:terminal_size = "=0.4.4""#,
            ],
        )],
    ),
    (OS, include_str!("../host/os.rs"), &[]),
    (CHILD_PROCESS, include_str!("../host/child_process.rs"), &[]),
    (
        ZLIB,
        include_str!("../host/zlib.rs"),
        &[
            (
                Some("host_zlib_inflate"),
                &[
                    r#"flate2 = { version = "=1.1.9", default-features = false, features = ["zlib-rs"] }"#,
                    r#"zlib-rs = "=0.6.9""#,
                ],
            ),
            (
                Some("host_brotli"),
                &[
                    r#"alloc-no-stdlib = "=3.0.0""#,
                    r#"alloc-stdlib = "=0.3.0""#,
                    r#"brotli-decompressor = "=6.4.2""#,
                ],
            ),
            // The encoder shares the decoder's copy of the static dictionary.
            (
                Some("host_brotli_encode"),
                &[r#"brotli-decompressor = "=6.4.2""#],
            ),
            // Node.js's zstd, the C library, built as Node.js builds it; on `wasm32`, Node.js's
            // own `node:zlib`.
            (
                Some("host_zstd"),
                &[
                    r#"native:zstd-safe = { version = "=7.2.4", default-features = false, features = ["std", "experimental", "zstdmt", "no_asm"] }"#,
                    r#"native:zstd-sys = { version = "=2.0.16", default-features = false }"#,
                    r#"wasm32:js-sys = "=0.3.107""#,
                    r#"wasm32:wasm-bindgen = "=0.2.130""#,
                ],
            ),
        ],
    ),
    (
        NODE_CRYPTO,
        include_str!("../host/node_crypto.rs"),
        &[
            (
                Some("host_node_hash"),
                &[
                    r#"hmac = "=0.12.1""#,
                    r#"md-5 = "=0.10.6""#,
                    r#"ripemd = "=0.1.3""#,
                    r#"sha1 = "=0.10.7""#,
                    r#"sha2 = "=0.10.9""#,
                    r#"sha3 = "=0.10.8""#,
                ],
            ),
            (
                Some("host_node_random"),
                &[
                    r#"native:getrandom = "=0.3.4""#,
                    r#"wasm32:wasm-bindgen = "=0.2.130""#,
                ],
            ),
        ],
    ),
    // ureq natively; on `wasm32` the JavaScript host's own `fetch`.
    (
        FETCH,
        include_str!("../host/fetch.rs"),
        &[(
            None,
            &[
                r#"native:ureq = { version = "=3.6.0", default-features = false, features = ["rustls", "gzip"] }"#,
                r#"wasm32:js-sys = "=0.3.107""#,
                r#"wasm32:wasm-bindgen = "=0.2.130""#,
            ],
        )],
    ),
    // tiny-skia natively; on `wasm32` the JavaScript host's own canvas.
    (
        CANVAS,
        include_str!("../host/canvas.rs"),
        &[(
            None,
            &[
                r#"native:tiny-skia = "=0.12.0""#,
                r#"native:svgtypes = "=0.16.2""#,
                r#"wasm32:js-sys = "=0.3.107""#,
                r#"wasm32:wasm-bindgen = "=0.2.130""#,
            ],
        )],
    ),
    (
        URL,
        include_str!("../host/url.rs"),
        &[(
            None,
            &[
                r#"idna = "=1.1.0""#,
                r#"idna_adapter = "=1.2.2""#,
                r#"icu_normalizer = "=2.4.0""#,
                r#"icu_properties = "=2.4.0""#,
                r#"icu_normalizer_data = "=2.4.0""#,
                r#"icu_properties_data = "=2.4.0""#,
            ],
        )],
    ),
    // The default locale of the Date locale methods: the user locale on Windows, the
    // environment on Unix, the JavaScript host's on `wasm32`.
    (
        LOCALE,
        include_str!("../host/locale.rs"),
        &[(
            None,
            &[
                r#"native:current_locale = "=0.1.1""#,
                r#"wasm32:js-sys = "=0.3.107""#,
                r#"wasm32:wasm-bindgen = "=0.2.130""#,
            ],
        )],
    ),
    // toLocaleUpperCase / toLocaleLowerCase with the rules of the locale's language.
    (
        CASE,
        concat!(
            include_str!("../host/case.rs"),
            "\n",
            include_str!("../host/case_data.rs")
        ),
        &[],
    ),
    // Locales chosen when the program runs (native/src/host/locale_tags.rs).
    (
        LOCALE_TAGS,
        concat!(
            include_str!("../host/locale_aliases.rs"),
            "\n",
            include_str!("../host/locale_tags.rs")
        ),
        &[],
    ),
    (LOCALE_TABLES, "", &[]),
    (LOCALE_TEXTS, "", &[]),
    // Intl.NumberFormat and Intl.PluralRules with specs resolved at conversion (src/intl.mjs).
    (INTL, include_str!("../host/intl.rs"), &[]),
    // Intl.Collator and Intl.Segmenter on ICU4X, with the data the front end chose (followed
    // by `__tsr_host_icu_data`, see `icu_data`).
    (
        ICU,
        include_str!("../host/icu.rs"),
        &[
            (
                None,
                &[
                    r#"icu_locale_core = { version = "=2.4.0", features = ["alloc"] }"#,
                    r#"icu_provider = { version = "=2.4.0", features = ["deserialize_postcard_1", "serde", "sync"] }"#,
                ],
            ),
            (
                Some("host_collator"),
                &[
                    r#"icu_collator = { version = "=2.4.1", default-features = false, features = ["serde"] }"#,
                    r#"icu_normalizer = "=2.4.0""#,
                ],
            ),
            (
                Some("host_segmenter"),
                &[
                    r#"icu_segmenter = { version = "=2.4.0", default-features = false, features = ["serde"] }"#,
                ],
            ),
            (
                Some("host_word_segmenter"),
                &[
                    r#"icu_normalizer = "=2.4.0""#,
                    r#"icu_properties = "=2.4.0""#,
                ],
            ),
        ],
    ),
    (
        LOCALTIME,
        concat!(
            include_str!("../host/localtime.rs"),
            "\n",
            include_str!("../host/windows_zones.rs"),
            "\n",
            include_str!("../host/zone_ids.rs"),
            "\n",
            include_str!("../host/date_names.rs")
        ),
        &[
            (
                None,
                &[
                    r#"jiff = { version = "=0.2.22", default-features = false, features = ["std", "tz-system", "tzdb-bundle-always"] }"#,
                    r#"jiff-tzdb = "=0.1.5""#,
                    // The registry, for ICU's Windows time zone detection.
                    r#"native:windows-registry = "=0.6.1""#,
                ],
            ),
            (
                Some("host_date_text"),
                &[r#"native:current_locale = "=0.1.1""#],
            ),
        ],
    ),
    (
        CRYPTO,
        include_str!("../host/crypto.rs"),
        &[
            (
                Some("host_random"),
                &[
                    r#"native:getrandom = "=0.3.4""#,
                    r#"wasm32:wasm-bindgen = "=0.2.130""#,
                ],
            ),
            (
                Some("host_subtle"),
                &[
                    r#"aes = "=0.8.4""#,
                    r#"cbc = { version = "=0.1.2", features = ["alloc"] }"#,
                    r#"hmac = "=0.12.1""#,
                    r#"sha1 = "=0.10.7""#,
                    r#"sha2 = "=0.10.9""#,
                    r#"sha3 = "=0.10.8""#,
                ],
            ),
            (
                Some("host_subtle_gen"),
                &[
                    r#"native:getrandom = "=0.3.4""#,
                    r#"wasm32:wasm-bindgen = "=0.2.130""#,
                ],
            ),
            (
                Some("host_subtle_asym"),
                &[
                    r#"ed25519-dalek = { version = "=2.2.0", default-features = false, features = ["std"] }"#,
                    r#"native:getrandom = "=0.3.4""#,
                    r#"p256 = { version = "=0.13.2", default-features = false, features = ["ecdh", "ecdsa", "pkcs8", "std"] }"#,
                    r#"p384 = { version = "=0.13.1", default-features = false, features = ["ecdh", "ecdsa", "pkcs8", "std"] }"#,
                    r#"p521 = { version = "=0.13.3", default-features = false, features = ["ecdh", "ecdsa", "pkcs8", "std"] }"#,
                    r#"pkcs8 = "=0.10.2""#,
                    r#"rand_core = "=0.6.4""#,
                    r#"rsa = { version = "=0.9.10", default-features = false, features = ["hazmat", "std", "u64_digit"] }"#,
                    r#"spki = "=0.7.3""#,
                    r#"wasm32:wasm-bindgen = "=0.2.130""#,
                    r#"x25519-dalek = { version = "=2.0.1", default-features = false, features = ["static_secrets"] }"#,
                ],
            ),
        ],
    ),
];

macro_rules! op {
    ($name:literal, $module:expr, $function:literal, $fragment:expr, [$($param:expr),*], $returns:expr, $throws:literal) => {
        Op {
            name: $name,
            module: $module,
            function: $function,
            fragment: $fragment,
            params: &[$($param),*],
            returns: $returns,
            throws: $throws,
        }
    };
}

use Param::{
    Bits, Bool, Bytes, DataView, ErrorListener, Number, Pairs, Text, TypedBytes, Usages, Value,
};

const OPS: &[Op] = &[
    op!(
        "fetch",
        FETCH,
        "fetch",
        None,
        [Value(fetch_input), Value(optional_init)],
        Returns::Type(promised_response),
        false
    ),
    op!(
        "fetch.inputText",
        FETCH,
        "input_text",
        None,
        [Text],
        Returns::Type(fetch_input),
        false
    ),
    op!(
        "fetch.inputUrl",
        FETCH,
        "input_url",
        None,
        [Value(url)],
        Returns::Type(fetch_input),
        false
    ),
    op!(
        "fetch.inputRequest",
        FETCH,
        "input_request",
        None,
        [Value(request)],
        Returns::Type(fetch_input),
        false
    ),
    op!(
        "fetch.init",
        FETCH,
        "init",
        None,
        [
            Value(optional_text),
            Value(optional_headers),
            Bool,
            Value(bytes),
            Value(optional_text),
            Value(optional_signal),
            Value(texts),
            Value(texts)
        ],
        Returns::Type(request_init),
        false
    ),
    op!(
        "request.new",
        FETCH,
        "request_new",
        None,
        [Value(fetch_input), Value(optional_init)],
        Returns::Type(request),
        true
    ),
    op!(
        "request.url",
        FETCH,
        "request_url",
        None,
        [Value(request)],
        Returns::Type(text),
        false
    ),
    op!(
        "request.method",
        FETCH,
        "request_method",
        None,
        [Value(request)],
        Returns::Type(text),
        false
    ),
    op!(
        "request.headers",
        FETCH,
        "request_headers",
        None,
        [Value(request)],
        Returns::Type(headers),
        false
    ),
    op!(
        "request.bodyUsed",
        FETCH,
        "request_body_used",
        None,
        [Value(request)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "request.clone",
        FETCH,
        "request_clone",
        None,
        [Value(request)],
        Returns::Type(request),
        true
    ),
    op!(
        "request.text",
        FETCH,
        "request_text",
        None,
        [Value(request)],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "request.bytes",
        FETCH,
        "request_bytes",
        None,
        [Value(request)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "request.json",
        FETCH,
        "request_json",
        Some("host_fetch_json"),
        [Value(request)],
        Returns::Type(promised_dynamic),
        false
    ),
    op!(
        "request.blob",
        FETCH,
        "request_blob",
        None,
        [Value(request)],
        Returns::Type(promised_blob),
        false
    ),
    op!(
        "response.error",
        FETCH,
        "response_error",
        None,
        [],
        Returns::Type(response),
        false
    ),
    op!(
        "response.type",
        FETCH,
        "response_type",
        None,
        [Value(response)],
        Returns::Type(text),
        false
    ),
    op!(
        "response.clone",
        FETCH,
        "response_clone",
        None,
        [Value(response)],
        Returns::Type(response),
        true
    ),
    op!(
        "response.redirect",
        FETCH,
        "response_redirect",
        None,
        [Text, Value(optional_number)],
        Returns::Type(response),
        true
    ),
    op!(
        "response.jsonBody",
        FETCH,
        "response_json_body",
        None,
        [Value(optional_text), Bool],
        Returns::Type(bytes),
        true
    ),
    op!(
        "response.new",
        FETCH,
        "response_new",
        None,
        [
            Bool,
            Value(bytes),
            Value(optional_text),
            Value(optional_number),
            Value(optional_text),
            Value(optional_headers)
        ],
        Returns::Type(response),
        true
    ),
    op!(
        "response.turns",
        FETCH,
        "response_turns",
        None,
        [Value(response), Value(number)],
        Returns::Type(response),
        false
    ),
    op!(
        "requestinit.turns",
        FETCH,
        "init_turns",
        None,
        [Value(request_init), Value(number)],
        Returns::Type(request_init),
        false
    ),
    op!(
        "fetch.blobTurns",
        FETCH,
        "blob_turns",
        None,
        [Value(blob)],
        Returns::Type(number),
        false
    ),
    op!(
        "formdata.turns",
        FORMDATA,
        "formdata_turns",
        None,
        [Value(formdata)],
        Returns::Type(number),
        false
    ),
    op!(
        "response.blob",
        FETCH,
        "response_blob",
        None,
        [Value(response)],
        Returns::Type(promised_blob),
        false
    ),
    op!(
        "response.body",
        FETCH,
        "response_body",
        None,
        [Value(response)],
        Returns::Type(optional_body_stream),
        false
    ),
    op!(
        "stream.locked",
        FETCH,
        "stream_locked",
        None,
        [Value(body_stream)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "stream.getReader",
        FETCH,
        "stream_reader",
        None,
        [Value(body_stream)],
        Returns::Type(body_reader),
        true
    ),
    op!(
        "stream.cancel",
        FETCH,
        "stream_cancel",
        None,
        [Value(body_stream)],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "reader.read",
        FETCH,
        "reader_read",
        None,
        [Value(body_reader)],
        Returns::Type(promised_read_result),
        false
    ),
    op!(
        "reader.cancel",
        FETCH,
        "reader_cancel",
        None,
        [Value(body_reader)],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "reader.releaseLock",
        FETCH,
        "reader_release",
        None,
        [Value(body_reader)],
        Returns::Type(void),
        false
    ),
    op!(
        "result.done",
        FETCH,
        "result_done",
        None,
        [Value(read_result)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "result.value",
        FETCH,
        "result_value",
        None,
        [Value(read_result)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "result.valueOptional",
        FETCH,
        "result_value_optional",
        None,
        [Value(read_result)],
        Returns::Type(optional_bytes),
        false
    ),
    op!(
        "fetch.empty",
        FETCH,
        "empty_body",
        None,
        [],
        Returns::Type(bytes),
        false
    ),
    op!(
        "fetch.utf8",
        FETCH,
        "utf8",
        None,
        [Text],
        Returns::Type(bytes),
        false
    ),
    op!(
        "fetch.blobBytes",
        FETCH,
        "blob_bytes",
        None,
        [Value(blob)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "fetch.blobType",
        FETCH,
        "blob_type",
        None,
        [Value(blob)],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "headers.new",
        FETCH,
        "headers_new",
        None,
        [],
        Returns::Type(headers),
        false
    ),
    op!(
        "headers.copy",
        FETCH,
        "headers_copy",
        None,
        [Value(headers)],
        Returns::Type(headers),
        false
    ),
    op!(
        "headers.of",
        FETCH,
        "headers_of",
        None,
        [Value(texts), Value(texts)],
        Returns::Type(headers),
        true
    ),
    op!(
        "headers.append",
        FETCH,
        "headers_append",
        None,
        [Value(headers), Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "headers.set",
        FETCH,
        "headers_set",
        None,
        [Value(headers), Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "headers.delete",
        FETCH,
        "headers_delete",
        None,
        [Value(headers), Text],
        Returns::Type(void),
        true
    ),
    op!(
        "headers.get",
        FETCH,
        "headers_get",
        None,
        [Value(headers), Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "headers.has",
        FETCH,
        "headers_has",
        None,
        [Value(headers), Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "headers.getSetCookie",
        FETCH,
        "headers_set_cookies",
        None,
        [Value(headers)],
        Returns::Type(texts),
        false
    ),
    op!(
        "headers.keys",
        FETCH,
        "headers_names",
        None,
        [Value(headers)],
        Returns::Type(texts),
        false
    ),
    op!(
        "headers.values",
        FETCH,
        "headers_values",
        None,
        [Value(headers)],
        Returns::Type(texts),
        false
    ),
    op!(
        "response.status",
        FETCH,
        "response_status",
        None,
        [Value(response)],
        Returns::Type(number),
        false
    ),
    op!(
        "response.ok",
        FETCH,
        "response_ok",
        None,
        [Value(response)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "response.statusText",
        FETCH,
        "response_status_text",
        None,
        [Value(response)],
        Returns::Type(text),
        false
    ),
    op!(
        "response.url",
        FETCH,
        "response_url",
        None,
        [Value(response)],
        Returns::Type(text),
        false
    ),
    op!(
        "response.redirected",
        FETCH,
        "response_redirected",
        None,
        [Value(response)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "response.headers",
        FETCH,
        "response_headers",
        None,
        [Value(response)],
        Returns::Type(headers),
        false
    ),
    op!(
        "response.bodyUsed",
        FETCH,
        "response_body_used",
        None,
        [Value(response)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "response.hasBody",
        FETCH,
        "response_has_body",
        None,
        [Value(response)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "response.bodyBytes",
        FETCH,
        "response_body_bytes",
        None,
        [Value(response)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "response.mimeType",
        FETCH,
        "response_mime_type",
        None,
        [Value(response)],
        Returns::Type(text),
        false
    ),
    op!(
        "request.id",
        FETCH,
        "request_id",
        None,
        [Value(request)],
        Returns::Type(number),
        false
    ),
    op!(
        "request.hasBody",
        FETCH,
        "request_has_body",
        None,
        [Value(request)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "request.bodyBytes",
        FETCH,
        "request_body_bytes",
        None,
        [Value(request)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "request.mimeType",
        FETCH,
        "request_mime_type",
        None,
        [Value(request)],
        Returns::Type(text),
        false
    ),
    op!(
        "fetch.bytesBuffer",
        FETCH,
        "bytes_buffer",
        None,
        [Bytes],
        Returns::Type(bytes),
        false
    ),
    op!(
        "fetch.blobOf",
        FETCH,
        "blob_of",
        None,
        [Bytes, Text],
        Returns::Type(blob),
        false
    ),
    op!(
        "response.id",
        FETCH,
        "response_id",
        None,
        [Value(response)],
        Returns::Type(number),
        false
    ),
    op!(
        "response.text",
        FETCH,
        "response_text",
        None,
        [Value(response)],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "response.json",
        FETCH,
        "response_json",
        Some("host_fetch_json"),
        [Value(response)],
        Returns::Type(promised_dynamic),
        false
    ),
    op!(
        "response.bytes",
        FETCH,
        "response_bytes",
        None,
        [Value(response)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "url.new",
        URL,
        "new",
        None,
        [Text, Value(optional_text)],
        Returns::Type(url),
        true
    ),
    op!(
        "url.parse",
        URL,
        "parse",
        None,
        [Text, Value(optional_text)],
        Returns::Type(optional_url),
        false
    ),
    op!(
        "url.canParse",
        URL,
        "can_parse",
        None,
        [Text, Value(optional_text)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "url.get",
        URL,
        "get",
        None,
        [Bits, Value(url)],
        Returns::Type(text),
        false
    ),
    op!(
        "url.setHref",
        URL,
        "set",
        None,
        [Bits, Value(url), Text],
        Returns::Type(void),
        true
    ),
    op!(
        "url.set",
        URL,
        "set_part",
        None,
        [Bits, Value(url), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "url.searchParams",
        URL,
        "search_params",
        None,
        [Value(url)],
        Returns::Type(search_params),
        false
    ),
    op!(
        "url.fileURLToPath",
        URL,
        "file_url_to_path_text",
        None,
        [Bits, Text],
        Returns::Type(text),
        true
    ),
    op!(
        "url.fileURLToPathOfUrl",
        URL,
        "file_url_to_path_url",
        None,
        [Bits, Value(url)],
        Returns::Type(text),
        true
    ),
    op!(
        "url.pathToFileURL",
        URL,
        "path_to_file_url",
        None,
        [Bits, Text],
        Returns::Type(url),
        true
    ),
    op!(
        "params.new",
        URL,
        "params",
        None,
        [Value(optional_text)],
        Returns::Type(search_params),
        false
    ),
    op!(
        "params.copy",
        URL,
        "params_copy",
        None,
        [Value(search_params)],
        Returns::Type(search_params),
        false
    ),
    op!(
        "params.rows",
        URL,
        "params_rows",
        None,
        [Value(text_rows)],
        Returns::Type(search_params),
        true
    ),
    op!(
        "params.of",
        URL,
        "params_of",
        None,
        [Value(texts), Value(texts)],
        Returns::Type(search_params),
        false
    ),
    op!(
        "params.size",
        URL,
        "size",
        None,
        [Value(search_params)],
        Returns::Type(number),
        false
    ),
    op!(
        "params.get",
        URL,
        "param",
        None,
        [Value(search_params), Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "params.getAll",
        URL,
        "param_all",
        None,
        [Value(search_params), Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "params.has",
        URL,
        "has",
        None,
        [Value(search_params), Text, Value(optional_text)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "params.append",
        URL,
        "append",
        None,
        [Value(search_params), Text, Text],
        Returns::Type(void),
        false
    ),
    op!(
        "params.set",
        URL,
        "set_param",
        None,
        [Value(search_params), Text, Text],
        Returns::Type(void),
        false
    ),
    op!(
        "params.delete",
        URL,
        "delete",
        None,
        [Value(search_params), Text, Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "params.sort",
        URL,
        "sort",
        None,
        [Value(search_params)],
        Returns::Type(void),
        false
    ),
    op!(
        "params.toString",
        URL,
        "params_text",
        None,
        [Value(search_params)],
        Returns::Type(text),
        false
    ),
    op!(
        "process.argv",
        PROCESS,
        "argv",
        None,
        [],
        Returns::Type(texts),
        false
    ),
    op!(
        "process.env",
        PROCESS,
        "env",
        None,
        [Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "process.envHas",
        PROCESS,
        "env_has",
        None,
        [Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.cwd",
        PROCESS,
        "cwd",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.platform",
        PROCESS,
        "platform",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.arch",
        PROCESS,
        "arch",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.pid",
        PROCESS,
        "pid",
        None,
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.uptime",
        PROCINFO,
        "uptime",
        Some("host_proc_uptime"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.rss",
        PROCINFO,
        "rss",
        Some("host_proc_rss"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.heapUsed",
        PROCINFO,
        "heap_used",
        Some("host_proc_heap"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.heapTotal",
        PROCINFO,
        "heap_total",
        Some("host_proc_heap"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.cpu",
        PROCINFO,
        "cpu",
        Some("host_proc_cpu"),
        [],
        Returns::Type(numbers),
        false
    ),
    op!(
        "process.resources",
        PROCINFO,
        "resources",
        Some("host_proc_resources"),
        [],
        Returns::Type(numbers),
        false
    ),
    op!(
        "process.ppid",
        PROCINFO,
        "ppid",
        Some("host_proc_ppid"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.title",
        PROCINFO,
        "title",
        Some("host_proc_title"),
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.setTitle",
        PROCINFO,
        "set_title",
        Some("host_proc_title"),
        [Text],
        Returns::Type(void),
        false
    ),
    op!(
        "process.argv0",
        PROCINFO,
        "argv0",
        Some("host_proc_paths"),
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.execPath",
        PROCINFO,
        "exec_path",
        Some("host_proc_paths"),
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.warningHint",
        PROCINFO,
        "warning_hint",
        Some("host_proc_warning"),
        [],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.chdir",
        PROCESS,
        "chdir",
        None,
        [Text],
        Returns::Type(void),
        true
    ),
    op!(
        "process.hrtimeBigint",
        PROCESS,
        "hrtime_bigint",
        Some("host_process_hrtime"),
        [],
        Returns::Type(Scalar::bigint),
        false
    ),
    op!(
        "os.platform",
        OS,
        "platform",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!("os.arch", OS, "arch", None, [], Returns::Type(text), false),
    op!("os.eol", OS, "eol", None, [], Returns::Type(text), false),
    op!(
        "os.devNull",
        OS,
        "dev_null",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "cp.spawnSync",
        CHILD_PROCESS,
        "spawn_sync",
        None,
        [
            Text,
            Value(texts),
            Value(optional_text),
            Value(optional_bytes),
            Text
        ],
        Returns::Type(spawn_sync_result),
        false
    ),
    op!(
        "cp.execFileSync",
        CHILD_PROCESS,
        "exec_file_sync",
        None,
        [
            Text,
            Value(texts),
            Value(optional_text),
            Value(optional_bytes)
        ],
        Returns::Type(buffer),
        true
    ),
    op!(
        "cp.execFileSyncText",
        CHILD_PROCESS,
        "exec_file_sync_text",
        None,
        [
            Text,
            Value(texts),
            Value(optional_text),
            Value(optional_bytes),
            Text
        ],
        Returns::Type(text),
        true
    ),
    op!(
        "cp.resultPid",
        CHILD_PROCESS,
        "result_pid",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(number),
        false
    ),
    op!(
        "cp.resultStatus",
        CHILD_PROCESS,
        "result_status",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "cp.resultError",
        CHILD_PROCESS,
        "result_error",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(optional_error),
        false
    ),
    op!(
        "cp.resultStdoutBuf",
        CHILD_PROCESS,
        "result_stdout_buf",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "cp.resultStderrBuf",
        CHILD_PROCESS,
        "result_stderr_buf",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "cp.resultStdoutText",
        CHILD_PROCESS,
        "result_stdout_text",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(text),
        true
    ),
    op!(
        "cp.resultStderrText",
        CHILD_PROCESS,
        "result_stderr_text",
        None,
        [Value(spawn_sync_result)],
        Returns::Type(text),
        true
    ),
    op!(
        "case.map",
        CASE,
        "locale_case",
        Some("host_case"),
        [Text, Text, Bool],
        Returns::Type(text),
        false
    ),
    op!(
        "case.mapList",
        CASE,
        "locale_case_list",
        Some("host_case"),
        [Text, Value(texts), Text, Bool],
        Returns::Type(text),
        false
    ),
    op!(
        "case.problem",
        CASE,
        "tag_problem",
        Some("host_case"),
        [Text],
        Returns::Type(text),
        false
    ),
    op!(
        "case.problems",
        CASE,
        "tags_problem",
        Some("host_case"),
        [Value(texts)],
        Returns::Type(text),
        false
    ),
    op!(
        "time.intlZone",
        LOCALTIME,
        "intl_zone",
        None,
        [Text],
        Returns::Type(number),
        false
    ),
    op!(
        "time.zoneId",
        LOCALTIME,
        "time_zone_id",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.resolveLocale",
        LOCALE_TABLES,
        "resolve",
        None,
        [Value(texts), Number],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.withDigits",
        INTL,
        "with_digits",
        None,
        [
            Text,
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Text
        ],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.digitsProblem",
        INTL,
        "digits_problem",
        None,
        [
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Value(optional_number),
            Text
        ],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.copiedTexts",
        INTL,
        "copied_texts",
        None,
        [Value(texts)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.keyProblem",
        INTL,
        "key_problem",
        None,
        [Text, Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.supportedValues",
        INTL,
        "supported_values",
        None,
        [Text, Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.canonicalLocales",
        LOCALE_TAGS,
        "canonical_locales",
        None,
        [Value(texts)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.supportedLocales",
        LOCALE_TABLES,
        "supported_locales",
        None,
        [Value(texts), Number],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.currencyIndex",
        INTL,
        "currency_index",
        None,
        [Text, Text],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.currencySpec",
        INTL,
        "currency_spec",
        None,
        [Text, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.currencyTableSpec",
        INTL,
        "currency_table_spec",
        None,
        [Text, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.currencyProblem",
        INTL,
        "currency_problem",
        None,
        [Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.armNumber",
        LOCALE_TEXTS,
        "arm_number",
        None,
        [Number, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.armText",
        LOCALE_TEXTS,
        "arm_text",
        None,
        [Number, Number],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.localeProblem",
        LOCALE_TAGS,
        "problem_of",
        None,
        [Value(texts)],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.localeStop",
        LOCALE_TAGS,
        "stop",
        None,
        [Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.localeStopList",
        LOCALE_TAGS,
        "stop_list",
        None,
        [Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.localeStopNumber",
        LOCALE_TAGS,
        "stop_number",
        None,
        [Text],
        Returns::Type(number),
        false
    ),
    op!(
        "locale.default",
        LOCALE,
        "default_tag",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberFormat",
        INTL,
        "number_format",
        None,
        [Number, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberFormatParts",
        INTL,
        "number_format_parts",
        None,
        [Number, Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.numberFormatText",
        INTL,
        "number_format_text",
        None,
        [Text, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberFormatTextParts",
        INTL,
        "number_format_text_parts",
        None,
        [Text, Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.numberFormatTextWith",
        INTL,
        "number_format_text_with",
        None,
        [Text, Value(number_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberFormatTextPartsWith",
        INTL,
        "number_format_text_parts_with",
        None,
        [Text, Value(number_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.numberFormatNew",
        INTL,
        "NumberFormat::new",
        None,
        [Text],
        Returns::Type(number_format),
        false
    ),
    op!(
        "intl.numberFormatWith",
        INTL,
        "number_format_with",
        None,
        [Number, Value(number_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberFormatPartsWith",
        INTL,
        "number_format_parts_with",
        None,
        [Number, Value(number_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.pluralRulesNew",
        INTL,
        "PluralRules::new",
        None,
        [Text],
        Returns::Type(plural_rules),
        false
    ),
    op!(
        "intl.pluralSelectWith",
        INTL,
        "plural_select_with",
        None,
        [Number, Value(plural_rules)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.dateFormatWith",
        INTL,
        "date_format_with",
        None,
        [Number, Value(date_time_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.dateRangeWith",
        INTL,
        "date_range_with",
        None,
        [Number, Number, Value(date_time_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.dateRangePartsWith",
        INTL,
        "date_range_parts_with",
        None,
        [Number, Number, Value(date_time_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.datePartsWith",
        INTL,
        "date_parts_with",
        None,
        [Number, Value(date_time_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.unsupportedDateFormat",
        INTL,
        "unsupported_date_format",
        None,
        [Text],
        Returns::Type(date_time_format),
        false
    ),
    op!(
        "intl.numberRange",
        INTL,
        "number_range",
        None,
        [Number, Number, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberRangeParts",
        INTL,
        "number_range_parts",
        None,
        [Number, Number, Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.numberRangeWith",
        INTL,
        "number_range_with",
        None,
        [Number, Number, Value(number_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.numberRangePartsWith",
        INTL,
        "number_range_parts_with",
        None,
        [Number, Number, Value(number_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.listFormat",
        INTL,
        "list_format",
        None,
        [Value(texts), Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.listFormatParts",
        INTL,
        "list_format_parts",
        None,
        [Value(texts), Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.listFormatNew",
        INTL,
        "ListFormat::new",
        None,
        [Text],
        Returns::Type(list_format),
        false
    ),
    op!(
        "intl.listFormatWith",
        INTL,
        "list_format_with",
        None,
        [Value(texts), Value(list_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.listFormatPartsWith",
        INTL,
        "list_format_parts_with",
        None,
        [Value(texts), Value(list_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.partField",
        INTL,
        "part_field",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.collatorNew",
        ICU,
        "Collator::new",
        Some("host_collator"),
        [Number],
        Returns::Type(collator),
        false
    ),
    op!(
        "intl.collatorCompare",
        ICU,
        "collator_compare",
        Some("host_collator"),
        [Text, Text, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.collatorCompareWith",
        ICU,
        "collator_compare_with",
        Some("host_collator"),
        [Text, Text, Value(collator)],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.segmenterNew",
        ICU,
        "Segmenter::new",
        Some("host_segmenter"),
        [Number],
        Returns::Type(segmenter),
        false
    ),
    op!(
        "intl.segment",
        ICU,
        "segment",
        Some("host_segmenter"),
        [Text, Number],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.segmentWith",
        ICU,
        "segment_with",
        Some("host_segmenter"),
        [Text, Value(segmenter)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.segmentIndex",
        ICU,
        "segment_index",
        None,
        [Text],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.segmentText",
        ICU,
        "segment_text",
        None,
        [Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.segmentWordLike",
        ICU,
        "segment_word_like",
        None,
        [Text],
        Returns::Type(optional_bool),
        false
    ),
    op!(
        "intl.segmentPosition",
        ICU,
        "segment_position",
        None,
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.partFieldOptional",
        INTL,
        "part_field_optional",
        None,
        [Bits, Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.relativeFormat",
        INTL,
        "relative_format",
        None,
        [Number, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.someParts",
        INTL,
        "some_parts",
        None,
        [Value(texts)],
        Returns::Type(optional_texts),
        false
    ),
    op!(
        "intl.displayValid",
        INTL,
        "display_valid",
        None,
        [Text, Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "intl.displayOf",
        INTL,
        "display_of",
        None,
        [Text, Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.displayNamesNew",
        INTL,
        "DisplayNames::new",
        None,
        [Text],
        Returns::Type(display_names),
        false
    ),
    op!(
        "intl.displayValidWith",
        INTL,
        "display_valid_with",
        None,
        [Text, Value(display_names)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "intl.displayOfWith",
        INTL,
        "display_of_with",
        None,
        [Text, Value(display_names)],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "intl.relativeFormatParts",
        INTL,
        "relative_format_parts",
        None,
        [Number, Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.relativeTimeFormatNew",
        INTL,
        "RelativeTimeFormat::new",
        None,
        [Text],
        Returns::Type(relative_time_format),
        false
    ),
    op!(
        "intl.relativeUnit",
        INTL,
        "relative_unit",
        None,
        [Text],
        Returns::Type(number),
        false
    ),
    op!(
        "intl.relativeFormatWith",
        INTL,
        "relative_format_with",
        None,
        [Number, Number, Value(relative_time_format)],
        Returns::Type(text),
        false
    ),
    op!(
        "intl.relativeFormatPartsWith",
        INTL,
        "relative_format_parts_with",
        None,
        [Number, Number, Value(relative_time_format)],
        Returns::Type(texts),
        false
    ),
    op!(
        "intl.pluralSelect",
        INTL,
        "plural_select",
        None,
        [Number, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "locale.listed",
        LOCALE,
        "listed",
        None,
        [Text, Text],
        Returns::Type(|| Scalar::Bool),
        false
    ),
    op!(
        "locale.unsupported",
        LOCALE,
        "unsupported",
        None,
        [Text],
        Returns::Type(text),
        false
    ),
    op!(
        "locale.unsupportedList",
        LOCALE,
        "unsupported_list",
        None,
        [Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "locale.unsupportedNumber",
        LOCALE,
        "unsupported_number",
        None,
        [Text],
        Returns::Type(number),
        false
    ),
    op!(
        "os.endianness",
        OS,
        "endianness",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "os.type",
        OS,
        "os_type",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "os.tmpdir",
        OS,
        "tmpdir",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "os.homedir",
        OS,
        "homedir",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "os.availableParallelism",
        OS,
        "available_parallelism",
        None,
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "os.machine",
        OS,
        "machine",
        None,
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "process.write",
        STDIO,
        "write",
        Some("host_stdio_write"),
        [Bits, Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.writeBytes",
        STDIO,
        "write_bytes",
        Some("host_stdio_write"),
        [Bits, Bytes],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.isTTY",
        STDIO,
        "is_tty",
        Some("host_stdio_terminal"),
        [Bits],
        Returns::Type(optional_bool),
        false
    ),
    op!(
        "process.isTerminal",
        STDIO,
        "is_terminal",
        Some("host_stdio_terminal"),
        [Bits],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.columns",
        STDIO,
        "columns",
        Some("host_stdio_terminal"),
        [Bits],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "process.rows",
        STDIO,
        "rows",
        Some("host_stdio_terminal"),
        [Bits],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "process.exitCode",
        PROCESS,
        "exit_code",
        None,
        [],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "process.setExitCode",
        PROCESS,
        "set_exit_code",
        None,
        [Value(optional_number)],
        Returns::Type(void),
        true
    ),
    op!(
        "process.exit",
        PROCESS,
        "exit",
        None,
        [Value(optional_number)],
        Returns::Type(never),
        false
    ),
    op!(
        "process.exitWith",
        PROCESS,
        "exit_with",
        None,
        [Value(optional_number)],
        Returns::Type(never),
        false
    ),
    op!(
        "process.onUncaught",
        PROCESS,
        "on_uncaught",
        Some("host_process_errors"),
        [ErrorListener(true), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.onRejection",
        PROCESS,
        "on_rejection",
        Some("host_process_errors"),
        [ErrorListener(false), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signal",
        SIGNALS,
        "listen",
        Some("host_signals_plain"),
        [Text, Value(abort_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignal",
        SIGNALS,
        "unlisten",
        Some("host_signals_plain"),
        [Text, Value(abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signalName",
        SIGNALS,
        "listen",
        Some("host_signals_named"),
        [Text, Value(name_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignalName",
        SIGNALS,
        "unlisten",
        Some("host_signals_named"),
        [Text, Value(name_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signalNameNumber",
        SIGNALS,
        "listen",
        Some("host_signals_numbered"),
        [Text, Value(numbered_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignalNameNumber",
        SIGNALS,
        "unlisten",
        Some("host_signals_numbered"),
        [Text, Value(numbered_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signalAsync",
        SIGNALS,
        "listen",
        Some("host_signals_plain_async"),
        [Text, Value(async_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignalAsync",
        SIGNALS,
        "unlisten",
        Some("host_signals_plain_async"),
        [Text, Value(async_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signalNameAsync",
        SIGNALS,
        "listen",
        Some("host_signals_named_async"),
        [Text, Value(async_name_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignalNameAsync",
        SIGNALS,
        "unlisten",
        Some("host_signals_named_async"),
        [Text, Value(async_name_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.signalNameNumberAsync",
        SIGNALS,
        "listen",
        Some("host_signals_numbered_async"),
        [Text, Value(async_numbered_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unsignalNameNumberAsync",
        SIGNALS,
        "unlisten",
        Some("host_signals_numbered_async"),
        [Text, Value(async_numbered_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.stdinIsTTY",
        STDIN,
        "is_tty",
        Some("host_stdin_terminal"),
        [],
        Returns::Type(optional_bool),
        false
    ),
    op!(
        "process.stdinIsTerminal",
        STDIN,
        "is_terminal",
        Some("host_stdin_terminal"),
        [],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.stdinKind",
        STDIN,
        "kind",
        Some("host_stdin_read"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "process.stdinRead",
        STDIN,
        "read",
        Some("host_stdin_read"),
        [Value(abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.stdinStop",
        STDIN,
        "stop",
        Some("host_stdin_read"),
        [],
        Returns::Type(void),
        false
    ),
    op!(
        "process.stdinTake",
        STDIN,
        "take",
        Some("host_stdin_read"),
        [],
        Returns::Type(bytes),
        false
    ),
    op!(
        "process.stdinFailed",
        STDIN,
        "failed",
        Some("host_stdin_read"),
        [],
        Returns::Type(boolean),
        false
    ),
    op!(
        "process.stdinError",
        STDIN,
        "error",
        Some("host_stdin_read"),
        [],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "process.listen",
        PROCESS,
        "listen",
        Some("host_process_events"),
        [Bool, Value(abort_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.listenCode",
        PROCESS,
        "listen_code",
        Some("host_process_events"),
        [Bool, Value(code_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.listenAsync",
        PROCESS,
        "listen_async",
        Some("host_process_events"),
        [Bool, Value(async_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.listenAsyncCode",
        PROCESS,
        "listen_async_code",
        Some("host_process_events"),
        [Bool, Value(async_code_listener), Bool, Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unlisten",
        PROCESS,
        "unlisten",
        Some("host_process_events"),
        [Bool, Value(abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "process.unlistenCode",
        PROCESS,
        "unlisten_code",
        Some("host_process_events"),
        [Bool, Value(code_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "path.join",
        PATH,
        "join",
        None,
        [Bits, Value(texts)],
        Returns::Type(text),
        false
    ),
    op!(
        "path.resolve",
        PATH,
        "resolve",
        None,
        [Bits, Value(texts)],
        Returns::Type(text),
        false
    ),
    op!(
        "path.normalize",
        PATH,
        "normalize",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.isAbsolute",
        PATH,
        "is_absolute",
        None,
        [Bits, Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "path.relative",
        PATH,
        "relative",
        None,
        [Bits, Text, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.dirname",
        PATH,
        "dirname",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.basename",
        PATH,
        "basename",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.basenameSuffix",
        PATH,
        "basename_suffix",
        None,
        [Bits, Text, Value(optional_text)],
        Returns::Type(text),
        false
    ),
    op!(
        "path.extname",
        PATH,
        "extname",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.toNamespacedPath",
        PATH,
        "to_namespaced_path",
        None,
        [Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.parsePart",
        PATH,
        "parse_part",
        None,
        [Bits, Bits, Text],
        Returns::Type(text),
        false
    ),
    op!(
        "path.format",
        PATH,
        "format",
        None,
        [
            Bits,
            Value(optional_text),
            Value(optional_text),
            Value(optional_text),
            Value(optional_text),
            Value(optional_text)
        ],
        Returns::Type(text),
        false
    ),
    op!(
        "path.sep",
        PATH,
        "sep",
        None,
        [Bits],
        Returns::Type(text),
        false
    ),
    op!(
        "path.delimiter",
        PATH,
        "delimiter",
        None,
        [Bits],
        Returns::Type(text),
        false
    ),
    op!(
        "abortedOptional",
        ABORT,
        "aborted_optional",
        None,
        [Value(optional_signal)],
        Returns::Type(optional_bool),
        false
    ),
    op!(
        "abort.addListener",
        ABORT,
        "add_listener",
        Some("host_abort_events"),
        [Value(optional_signal), Value(abort_listener), Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "abort.setHandler",
        ABORT,
        "set_handler",
        Some("host_abort_events"),
        [Value(abort_signal), Value(optional_abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "abort.removeListener",
        ABORT,
        "remove_listener",
        Some("host_abort_events"),
        [Value(optional_signal), Value(abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "throwIfAbortedOptional",
        ABORT,
        "throw_if_aborted_optional",
        None,
        [Value(optional_signal)],
        Returns::Type(void),
        true
    ),
    op!(
        "abortController",
        ABORT,
        "controller",
        None,
        [],
        Returns::Type(controller),
        false
    ),
    op!(
        "abortSignal",
        ABORT,
        "signal",
        None,
        [Value(controller)],
        Returns::Type(abort_signal),
        false
    ),
    op!(
        "abort",
        ABORT,
        "abort",
        None,
        [Value(controller)],
        Returns::Type(void),
        false
    ),
    op!(
        "aborted",
        ABORT,
        "aborted",
        None,
        [Value(abort_signal)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "throwIfAborted",
        ABORT,
        "throw_if_aborted",
        None,
        [Value(abort_signal)],
        Returns::Type(void),
        true
    ),
    op!(
        "abortedSignal",
        ABORT,
        "aborted_signal",
        None,
        [],
        Returns::Type(abort_signal),
        false
    ),
    op!(
        "signalReason",
        ABORT,
        "reason",
        None,
        [Value(abort_signal)],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "signalReasonOptional",
        ABORT,
        "reason_optional",
        None,
        [Value(optional_signal)],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "abortReason",
        ABORT,
        "abort_reason",
        None,
        [Value(controller), Value(Scalar::error)],
        Returns::Type(void),
        false
    ),
    op!(
        "abortedSignalReason",
        ABORT,
        "aborted_signal_reason",
        None,
        [Value(Scalar::error)],
        Returns::Type(abort_signal),
        false
    ),
    op!(
        "abortAny",
        ABORT,
        "any",
        None,
        [Value(signals)],
        Returns::Type(abort_signal),
        false
    ),
    op!(
        "abortTimeout",
        ABORT,
        "timeout",
        Some("host_abort_timeout"),
        [Number],
        Returns::Type(abort_signal),
        false
    ),
    op!(
        "fs.openStream",
        FS,
        "open_stream",
        Some("host_fs_streams"),
        [Text, Text],
        Returns::Type(number),
        false
    ),
    op!(
        "fs.readStream",
        FS,
        "read_stream",
        Some("host_fs_streams"),
        [Number, Number, Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "fs.writeStream",
        FS,
        "write_stream",
        Some("host_fs_streams"),
        [Number, Bytes],
        Returns::Type(boolean),
        false
    ),
    op!(
        "fs.streamFailed",
        FS,
        "stream_failed",
        Some("host_fs_streams"),
        [],
        Returns::Type(boolean),
        false
    ),
    op!(
        "fs.streamError",
        FS,
        "stream_error",
        Some("host_fs_streams"),
        [],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "fs.closeStream",
        FS,
        "close_stream",
        Some("host_fs_streams"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "fs.readStdin",
        FS,
        "read_stdin",
        Some("host_fs_stdin"),
        [],
        Returns::Type(bytes),
        true
    ),
    op!(
        "fs.readStdinText",
        FS,
        "read_stdin_text",
        Some("host_fs_stdin"),
        [Bool],
        Returns::Type(text),
        true
    ),
    op!(
        "fs.readFileSync",
        FS,
        "read_file",
        None,
        [Text],
        Returns::Type(bytes),
        true
    ),
    op!(
        "fs.readFileTextSync",
        FS,
        "read_file_text",
        None,
        [Text, Bool],
        Returns::Type(text),
        true
    ),
    op!(
        "fs.writeFileTextSync",
        FS,
        "write_file_text",
        None,
        [Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.writeFileBytesSync",
        FS,
        "write_file_bytes",
        None,
        [Text, Bytes],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.existsSync",
        FS,
        "exists",
        None,
        [Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "fs.readdirSync",
        FS,
        "read_dir",
        None,
        [Text],
        Returns::Type(texts),
        true
    ),
    op!(
        "fs.readdirRecursiveSync",
        FS,
        "read_dir_recursive",
        None,
        [Text],
        Returns::Type(texts),
        true
    ),
    op!(
        "fs.readdirDirentsSync",
        FS,
        "read_dir_dirents",
        None,
        [Text, Bool],
        Returns::Type(dirents),
        true
    ),
    op!(
        "fs.mkdirSync",
        FS,
        "mkdir",
        None,
        [Text, Bool],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.appendFileTextSync",
        FS,
        "append_file_text",
        None,
        [Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.appendFileBytesSync",
        FS,
        "append_file_bytes",
        None,
        [Text, Bytes],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.unlinkSync",
        FS,
        "unlink",
        None,
        [Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.rmSync",
        FS,
        "rm",
        None,
        [Text, Bool, Bool],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.renameSync",
        FS,
        "rename",
        None,
        [Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.copyFileSync",
        FS,
        "copy_file",
        None,
        [Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.cpSync",
        FS,
        "cp",
        None,
        [Text, Text, Bool, Bool, Bool],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.statSync",
        FS,
        "stat",
        None,
        [Text],
        Returns::Type(stats),
        true
    ),
    op!(
        "fs.statOptionalSync",
        FS,
        "stat_optional",
        None,
        [Text],
        Returns::Type(optional_stats),
        true
    ),
    op!(
        "fs.lstatSync",
        FS,
        "lstat",
        None,
        [Text],
        Returns::Type(stats),
        true
    ),
    op!(
        "fs.lstatOptionalSync",
        FS,
        "lstat_optional",
        None,
        [Text],
        Returns::Type(optional_stats),
        true
    ),
    op!(
        "fs.realpathSync",
        FS,
        "realpath",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "fs.linkSync",
        FS,
        "link",
        None,
        [Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.symlinkSync",
        FS,
        "symlink",
        None,
        [Text, Text, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.readlinkSync",
        FS,
        "readlink",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "fs.chmodSync",
        FS,
        "chmod",
        None,
        [Text, Number],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.utimesSync",
        FS,
        "utimes",
        None,
        [Text, Number, Number],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.mkdtempSync",
        FS,
        "mkdtemp",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "fs.rmdirSync",
        FS,
        "rmdir",
        None,
        [Text],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.truncateSync",
        FS,
        "truncate",
        None,
        [Text, Number],
        Returns::Type(void),
        true
    ),
    op!(
        "fs.accessSync",
        FS,
        "access",
        None,
        [Text],
        Returns::Type(void),
        true
    ),
    op!(
        "stats.isFile",
        FS,
        "stats_is_file",
        None,
        [Value(stats)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "dirent.name",
        FS,
        "dirent_name",
        None,
        [Value(dirent)],
        Returns::Type(text),
        false
    ),
    op!(
        "dirent.parentPath",
        FS,
        "dirent_parent_path",
        None,
        [Value(dirent)],
        Returns::Type(text),
        false
    ),
    op!(
        "dirent.isFile",
        FS,
        "dirent_is_file",
        None,
        [Value(dirent)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "dirent.isDirectory",
        FS,
        "dirent_is_dir",
        None,
        [Value(dirent)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "dirent.isSymbolicLink",
        FS,
        "dirent_is_symlink",
        None,
        [Value(dirent)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "stats.isDirectory",
        FS,
        "stats_is_dir",
        None,
        [Value(stats)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "stats.isSymbolicLink",
        FS,
        "stats_is_symlink",
        None,
        [Value(stats)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "stats.size",
        FS,
        "stats_size",
        None,
        [Value(stats)],
        Returns::Type(number),
        false
    ),
    op!(
        "stats.mtimeMs",
        FS,
        "stats_mtime_ms",
        None,
        [Value(stats)],
        Returns::Type(number),
        false
    ),
    op!(
        "stats.atimeMs",
        FS,
        "stats_atime_ms",
        None,
        [Value(stats)],
        Returns::Type(number),
        false
    ),
    op!(
        "stats.ctimeMs",
        FS,
        "stats_ctime_ms",
        None,
        [Value(stats)],
        Returns::Type(number),
        false
    ),
    op!(
        "stats.birthtimeMs",
        FS,
        "stats_birthtime_ms",
        None,
        [Value(stats)],
        Returns::Type(number),
        false
    ),
    op!(
        "fs.readFile",
        FS,
        "read_file_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "fs.readFileText",
        FS,
        "read_file_text_async",
        Some("host_fs_promises"),
        [Text, Bool],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "fs.writeFileText",
        FS,
        "write_file_text_async",
        Some("host_fs_promises"),
        [Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.writeFileBytes",
        FS,
        "write_file_bytes_async",
        Some("host_fs_promises"),
        [Text, Bytes],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.readdir",
        FS,
        "read_dir_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_texts),
        false
    ),
    op!(
        "fs.readdirRecursive",
        FS,
        "read_dir_recursive_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_texts),
        false
    ),
    op!(
        "fs.readdirDirents",
        FS,
        "read_dir_dirents_async",
        Some("host_fs_promises"),
        [Text, Bool],
        Returns::Type(promised_dirents),
        false
    ),
    op!(
        "fs.mkdir",
        FS,
        "mkdir_async",
        Some("host_fs_promises"),
        [Text, Bool],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.appendFileText",
        FS,
        "append_file_text_async",
        Some("host_fs_promises"),
        [Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.appendFileBytes",
        FS,
        "append_file_bytes_async",
        Some("host_fs_promises"),
        [Text, Bytes],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.unlink",
        FS,
        "unlink_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.rm",
        FS,
        "rm_async",
        Some("host_fs_promises"),
        [Text, Bool, Bool],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.rename",
        FS,
        "rename_async",
        Some("host_fs_promises"),
        [Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.copyFile",
        FS,
        "copy_file_async",
        Some("host_fs_promises"),
        [Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.cp",
        FS,
        "cp_async",
        Some("host_fs_promises"),
        [Text, Text, Bool, Bool, Bool],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.stat",
        FS,
        "stat_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_stats),
        false
    ),
    op!(
        "fs.lstat",
        FS,
        "lstat_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_stats),
        false
    ),
    op!(
        "fs.realpath",
        FS,
        "realpath_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "fs.link",
        FS,
        "link_async",
        Some("host_fs_promises"),
        [Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.symlink",
        FS,
        "symlink_async",
        Some("host_fs_promises"),
        [Text, Text, Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.readlink",
        FS,
        "readlink_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "fs.chmod",
        FS,
        "chmod_async",
        Some("host_fs_promises"),
        [Text, Number],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.utimes",
        FS,
        "utimes_async",
        Some("host_fs_promises"),
        [Text, Number, Number],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.mkdtemp",
        FS,
        "mkdtemp_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "fs.rmdir",
        FS,
        "rmdir_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.truncate",
        FS,
        "truncate_async",
        Some("host_fs_promises"),
        [Text, Number],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "fs.access",
        FS,
        "access_async",
        Some("host_fs_promises"),
        [Text],
        Returns::Type(promised_void),
        false
    ),
    op!(
        "performanceNow",
        TIME,
        "performance_now",
        None,
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "performanceTimeOrigin",
        TIME,
        "performance_time_origin",
        None,
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "performance.mark",
        TIME,
        "performance_mark",
        Some("host_performance_entries"),
        [Text, Value(optional_number), Value(dynamic)],
        Returns::Type(performance_entry),
        true
    ),
    op!(
        "performance.measure",
        TIME,
        "performance_measure",
        Some("host_performance_entries"),
        [
            Text,
            Bits,
            Value(optional_text),
            Value(optional_number),
            Value(optional_text),
            Value(optional_number),
            Value(optional_number),
            Value(optional_text),
            Value(dynamic)
        ],
        Returns::Type(performance_entry),
        true
    ),
    op!(
        "performance.getEntries",
        TIME,
        "performance_get_entries",
        Some("host_performance_entries"),
        [],
        Returns::Type(performance_entries),
        false
    ),
    op!(
        "performance.getEntriesByName",
        TIME,
        "performance_get_entries_by_name",
        Some("host_performance_entries"),
        [Text, Value(optional_text)],
        Returns::Type(performance_entries),
        false
    ),
    op!(
        "performance.getEntriesByType",
        TIME,
        "performance_get_entries_by_type",
        Some("host_performance_entries"),
        [Text],
        Returns::Type(performance_entries),
        false
    ),
    op!(
        "performance.clearMarks",
        TIME,
        "performance_clear_marks",
        Some("host_performance_entries"),
        [Value(optional_text)],
        Returns::Type(void),
        true
    ),
    op!(
        "performance.clearMeasures",
        TIME,
        "performance_clear_measures",
        Some("host_performance_entries"),
        [Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "performanceEntry.name",
        TIME,
        "entry_name",
        Some("host_performance_entries"),
        [Value(performance_entry)],
        Returns::Type(text),
        false
    ),
    op!(
        "performanceEntry.entryType",
        TIME,
        "entry_type",
        Some("host_performance_entries"),
        [Value(performance_entry)],
        Returns::Type(text),
        false
    ),
    op!(
        "performanceEntry.startTime",
        TIME,
        "entry_start_time",
        Some("host_performance_entries"),
        [Value(performance_entry)],
        Returns::Type(number),
        false
    ),
    op!(
        "performanceEntry.duration",
        TIME,
        "entry_duration",
        Some("host_performance_entries"),
        [Value(performance_entry)],
        Returns::Type(number),
        false
    ),
    op!(
        "performanceEntry.detail",
        TIME,
        "entry_detail",
        Some("host_performance_entries"),
        [Value(performance_entry)],
        Returns::Type(dynamic),
        false
    ),
    op!(
        "formdata.new",
        FORMDATA,
        "formdata_new",
        None,
        [],
        Returns::Type(formdata),
        false
    ),
    op!(
        "formdata.append",
        FORMDATA,
        "formdata_append",
        None,
        [Value(formdata), Text, Text],
        Returns::Type(void),
        false
    ),
    op!(
        "formdata.set",
        FORMDATA,
        "formdata_set",
        None,
        [Value(formdata), Text, Text],
        Returns::Type(void),
        false
    ),
    op!(
        "formdata.appendBlob",
        FORMDATA,
        "formdata_append_blob",
        Some("host_formdata_blob"),
        [Value(formdata), Text, Value(blob), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "formdata.setBlob",
        FORMDATA,
        "formdata_set_blob",
        Some("host_formdata_blob"),
        [Value(formdata), Text, Value(blob), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "formdata.delete",
        FORMDATA,
        "formdata_delete",
        None,
        [Value(formdata), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "formdata.get",
        FORMDATA,
        "formdata_get",
        None,
        [Value(formdata), Text],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "formdata.getAll",
        FORMDATA,
        "formdata_get_all",
        None,
        [Value(formdata), Text],
        Returns::Type(texts),
        false
    ),
    op!(
        "formdata.has",
        FORMDATA,
        "formdata_has",
        None,
        [Value(formdata), Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "formdata.body",
        FORMDATA,
        "formdata_body",
        None,
        [Value(formdata)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "formdata.contentType",
        FORMDATA,
        "formdata_content_type",
        None,
        [Value(formdata)],
        Returns::Type(optional_text),
        false
    ),
    op!(
        "util.deprecationWarning",
        ASYNC,
        "deprecation_warning",
        None,
        [Bits, Bits, Text, Text],
        Returns::Type(void),
        false
    ),
    op!(
        "util.deepCycles",
        ASYNC,
        "deep_cycles",
        None,
        [Bool],
        Returns::Type(boolean),
        false
    ),
    op!(
        "util.unsupported",
        ASYNC,
        "unsupported",
        None,
        [Text],
        Returns::Type(void),
        false
    ),
    op!(
        "timerRef",
        ASYNC,
        "timer_ref",
        None,
        [Value(number)],
        Returns::Type(number),
        false
    ),
    op!(
        "timerUnref",
        ASYNC,
        "timer_unref",
        None,
        [Value(number)],
        Returns::Type(number),
        false
    ),
    op!(
        "timerRefresh",
        ASYNC,
        "timer_refresh",
        None,
        [Value(number)],
        Returns::Type(number),
        false
    ),
    op!(
        "timerHasRef",
        ASYNC,
        "timer_has_ref",
        None,
        [Value(number)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "immediateHasRef",
        ASYNC,
        "immediate_has_ref",
        None,
        [Value(number)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "clearTimer",
        ASYNC,
        "clear_timer",
        None,
        [Value(number)],
        Returns::Type(void),
        false
    ),
    op!(
        "clearOptionalImmediate",
        ASYNC,
        "clear_optional_immediate",
        None,
        [Value(optional_number)],
        Returns::Type(void),
        false
    ),
    op!(
        "clearOptionalTimer",
        ASYNC,
        "clear_optional_timer",
        None,
        [Value(optional_number)],
        Returns::Type(void),
        false
    ),
    op!(
        "textDecoder",
        ENCODING,
        "text_decoder",
        None,
        [Text, Bool, Bool],
        Returns::Type(decoder),
        true
    ),
    op!(
        "zlib.decompress",
        ZLIB,
        "decompress",
        Some("host_zlib_inflate"),
        [Bits, Bytes],
        Returns::Type(buffer),
        true
    ),
    op!(
        "zlib.inflateCallback",
        ZLIB,
        "inflate_callback",
        Some("host_zlib_inflate_callback"),
        [Bits, Bytes, Value(zlib_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.inflateCallbackOptional",
        ZLIB,
        "inflate_callback_optional",
        Some("host_zlib_inflate_callback"),
        [Bits, Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliDecompress",
        ZLIB,
        "brotli_decompress",
        Some("host_brotli"),
        [Bytes],
        Returns::Type(buffer),
        true
    ),
    op!(
        "zlib.brotliCallback",
        ZLIB,
        "brotli_callback",
        Some("host_brotli_callback"),
        [Bytes, Value(zlib_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliCallbackOptional",
        ZLIB,
        "brotli_callback_optional",
        Some("host_brotli_callback"),
        [Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliCompress",
        ZLIB,
        "brotli_compress",
        Some("host_brotli_encode"),
        [Bits, Bits, Bytes],
        Returns::Type(buffer),
        false
    ),
    op!(
        "zlib.brotliCompressCallback",
        ZLIB,
        "brotli_compress_callback",
        Some("host_brotli_compress_callback"),
        [Bits, Bits, Bytes, Value(zlib_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliCompressCallbackOptional",
        ZLIB,
        "brotli_compress_callback_optional",
        Some("host_brotli_compress_callback"),
        [Bits, Bits, Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliDecoderOpen",
        ZLIB,
        "brotli_decoder_open",
        Some("host_brotli_decoder"),
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliDecoderWrite",
        ZLIB,
        "brotli_decoder_write",
        Some("host_brotli_decoder"),
        [Number, Bytes],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.brotliDecoderFinish",
        ZLIB,
        "brotli_decoder_finish",
        Some("host_brotli_decoder"),
        [Number],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.brotliDecoderChunk",
        ZLIB,
        "brotli_decoder_chunk",
        Some("host_brotli_decoder"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.brotliDecoderClose",
        ZLIB,
        "brotli_decoder_close",
        Some("host_brotli_decoder"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliEncoderOpen",
        ZLIB,
        "brotli_encoder_open",
        Some("host_brotli_encoder"),
        [],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliEncoderWrite",
        ZLIB,
        "brotli_encoder_write",
        Some("host_brotli_encoder"),
        [Number, Bytes],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliEncoderFinish",
        ZLIB,
        "brotli_encoder_finish",
        Some("host_brotli_encoder"),
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliEncoderChunk",
        ZLIB,
        "brotli_encoder_chunk",
        Some("host_brotli_encoder"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.brotliEncoderClose",
        ZLIB,
        "brotli_encoder_close",
        Some("host_brotli_encoder"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.zstdCompress",
        ZLIB,
        "zstd_compress",
        Some("host_zstd"),
        [Pairs, Number, Bytes],
        Returns::Type(buffer),
        true
    ),
    op!(
        "zlib.zstdDecompress",
        ZLIB,
        "zstd_decompress",
        Some("host_zstd"),
        [Pairs, Bytes],
        Returns::Type(buffer),
        true
    ),
    op!(
        "zlib.zstdCompressCallback",
        ZLIB,
        "zstd_compress_callback",
        Some("host_zstd_callback"),
        [Pairs, Number, Bytes, Value(zlib_callback)],
        Returns::Type(void),
        true
    ),
    op!(
        "zlib.zstdCompressCallbackOptional",
        ZLIB,
        "zstd_compress_callback_optional",
        Some("host_zstd_callback"),
        [Pairs, Number, Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        true
    ),
    op!(
        "zlib.zstdDecompressCallback",
        ZLIB,
        "zstd_decompress_callback",
        Some("host_zstd_callback"),
        [Pairs, Bytes, Value(zlib_callback)],
        Returns::Type(void),
        true
    ),
    op!(
        "zlib.zstdDecompressCallbackOptional",
        ZLIB,
        "zstd_decompress_callback_optional",
        Some("host_zstd_callback"),
        [Pairs, Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        true
    ),
    op!(
        "zlib.zlibHandleOpen",
        ZLIB,
        "zlib_handle_open",
        Some("host_zlib_handle"),
        [Number, Number, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.zlibHandleWrite",
        ZLIB,
        "zlib_handle_write",
        Some("host_zlib_handle"),
        [Number, Number, Bytes, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.zlibHandleOutput",
        ZLIB,
        "zlib_handle_output",
        Some("host_zlib_handle"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.zlibHandleError",
        ZLIB,
        "zlib_handle_error",
        Some("host_zlib_handle"),
        [Number],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.handleTurn",
        ZLIB,
        "handle_turn",
        Some("host_handle_turn"),
        [Value(abort_listener)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.zlibHandleClose",
        ZLIB,
        "zlib_handle_close",
        Some("host_zlib_handle"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.brotliHandleOpen",
        ZLIB,
        "brotli_handle_open",
        Some("host_brotli_handle"),
        [Number, Number, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliHandleWrite",
        ZLIB,
        "brotli_handle_write",
        Some("host_brotli_handle"),
        [Number, Number, Bytes, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.brotliHandleOutput",
        ZLIB,
        "brotli_handle_output",
        Some("host_brotli_handle"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.brotliHandleError",
        ZLIB,
        "brotli_handle_error",
        Some("host_brotli_handle"),
        [Number],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.brotliHandleClose",
        ZLIB,
        "brotli_handle_close",
        Some("host_brotli_handle"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.zstdHandleOpen",
        ZLIB,
        "zstd_handle_open",
        Some("host_zstd_handle"),
        [Number, Pairs, Number],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.zstdHandleWrite",
        ZLIB,
        "zstd_handle_write",
        Some("host_zstd_handle"),
        [Number, Number, Bytes, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.zstdHandleOutput",
        ZLIB,
        "zstd_handle_output",
        Some("host_zstd_handle"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.zstdHandleError",
        ZLIB,
        "zstd_handle_error",
        Some("host_zstd_handle"),
        [Number],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.zstdHandleClose",
        ZLIB,
        "zstd_handle_close",
        Some("host_zstd_handle"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.webAdapted",
        ZLIB,
        "web_adapted",
        None,
        [Value(Scalar::error)],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.reasonTruthy",
        ZLIB,
        "reason_truthy",
        None,
        [Value(Scalar::error)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "zlib.reasonError",
        ZLIB,
        "reason_error",
        None,
        [Value(Scalar::error)],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.abortError",
        ZLIB,
        "abort_error",
        None,
        [],
        Returns::Type(Scalar::error),
        false
    ),
    op!(
        "zlib.compress",
        ZLIB,
        "compress",
        Some("host_zlib_deflate"),
        [Bits, Bytes],
        Returns::Type(buffer),
        false
    ),
    op!(
        "zlib.compressCallback",
        ZLIB,
        "compress_callback",
        Some("host_zlib_compress_callback"),
        [Bits, Bytes, Value(zlib_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.compressCallbackOptional",
        ZLIB,
        "compress_callback_optional",
        Some("host_zlib_compress_callback"),
        [Bits, Bytes, Value(zlib_optional_callback)],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.deflaterOpen",
        ZLIB,
        "deflater_open",
        Some("host_zlib_deflater"),
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.deflaterWrite",
        ZLIB,
        "deflater_write",
        Some("host_zlib_deflater"),
        [Number, Bytes],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.deflaterFinish",
        ZLIB,
        "deflater_finish",
        Some("host_zlib_deflater"),
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.deflaterChunk",
        ZLIB,
        "deflater_chunk",
        Some("host_zlib_deflater"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.deflaterClose",
        ZLIB,
        "deflater_close",
        Some("host_zlib_deflater"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.inflaterOpen",
        ZLIB,
        "inflater_open",
        Some("host_zlib_inflater"),
        [Number],
        Returns::Type(number),
        false
    ),
    op!(
        "zlib.inflaterWrite",
        ZLIB,
        "inflater_write",
        Some("host_zlib_inflater"),
        [Number, Bytes],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.inflaterFinish",
        ZLIB,
        "inflater_finish",
        Some("host_zlib_inflater"),
        [Number],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.inflaterChunk",
        ZLIB,
        "inflater_chunk",
        Some("host_zlib_inflater"),
        [Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "zlib.inflaterClose",
        ZLIB,
        "inflater_close",
        Some("host_zlib_inflater"),
        [Number],
        Returns::Type(void),
        false
    ),
    op!(
        "zlib.crc32",
        ZLIB,
        "crc32",
        None,
        [Bytes, Number],
        Returns::Type(number),
        true
    ),
    op!(
        "zlib.utf8",
        ZLIB,
        "utf8",
        None,
        [Text],
        Returns::Type(bytes),
        false
    ),
    op!(
        "nodeCrypto.createHash",
        NODE_CRYPTO,
        "create_hash",
        Some("host_node_hash"),
        [Bits],
        Returns::Type(node_hash),
        false
    ),
    op!(
        "nodeCrypto.createHmac",
        NODE_CRYPTO,
        "create_hmac",
        Some("host_node_hash"),
        [Bits, Bytes],
        Returns::Type(node_hash),
        false
    ),
    op!(
        "nodeCrypto.createHmacText",
        NODE_CRYPTO,
        "create_hmac_text",
        Some("host_node_hash"),
        [Bits, Text],
        Returns::Type(node_hash),
        false
    ),
    op!(
        "nodeCrypto.update",
        NODE_CRYPTO,
        "update",
        Some("host_node_hash"),
        [Value(node_hash), Bytes],
        Returns::Type(node_hash),
        true
    ),
    op!(
        "nodeCrypto.updateText",
        NODE_CRYPTO,
        "update_text",
        Some("host_node_hash"),
        [Value(node_hash), Text, Text],
        Returns::Type(node_hash),
        true
    ),
    op!(
        "nodeCrypto.digest",
        NODE_CRYPTO,
        "digest",
        Some("host_node_hash"),
        [Value(node_hash)],
        Returns::Type(buffer),
        true
    ),
    op!(
        "nodeCrypto.digestText",
        NODE_CRYPTO,
        "digest_text",
        Some("host_node_hash"),
        [Value(node_hash), Text],
        Returns::Type(text),
        true
    ),
    op!(
        "nodeCrypto.copy",
        NODE_CRYPTO,
        "copy",
        Some("host_node_hash"),
        [Value(node_hash)],
        Returns::Type(node_hash),
        true
    ),
    op!(
        "nodeCrypto.hashBytes",
        NODE_CRYPTO,
        "hash_bytes",
        Some("host_node_hash"),
        [Bits, Bytes],
        Returns::Type(buffer),
        false
    ),
    op!(
        "nodeCrypto.hashText",
        NODE_CRYPTO,
        "hash_text",
        Some("host_node_hash"),
        [Bits, Bytes, Text],
        Returns::Type(text),
        true
    ),
    op!(
        "nodeCrypto.utf8",
        NODE_CRYPTO,
        "utf8",
        Some("host_node_hash"),
        [Text],
        Returns::Type(bytes),
        false
    ),
    op!(
        "nodeCrypto.pbkdf2Sync",
        NODE_CRYPTO,
        "pbkdf2_sync",
        Some("host_node_hash"),
        [Bytes, Bytes, Number, Number, Bits],
        Returns::Type(buffer),
        true
    ),
    op!(
        "nodeCrypto.hkdfSync",
        NODE_CRYPTO,
        "hkdf_sync",
        Some("host_node_hash"),
        [Bits, Bytes, Bytes, Bytes, Number],
        Returns::Type(bytes),
        true
    ),
    op!(
        "nodeCrypto.randomBytes",
        NODE_CRYPTO,
        "random_bytes",
        Some("host_node_random"),
        [Number],
        Returns::Type(buffer),
        true
    ),
    op!(
        "nodeCrypto.randomInt",
        NODE_CRYPTO,
        "random_int",
        Some("host_node_random"),
        [Number, Number],
        Returns::Type(number),
        true
    ),
    op!(
        "nodeCrypto.randomFillSync",
        NODE_CRYPTO,
        "random_fill_sync",
        Some("host_node_random"),
        [Value(buffer), Number, Value(optional_number)],
        Returns::Type(buffer),
        true
    ),
    op!(
        "nodeCrypto.randomUUID",
        NODE_CRYPTO,
        "random_uuid",
        Some("host_node_random"),
        [],
        Returns::Type(text),
        false
    ),
    op!(
        "nodeCrypto.timingSafeEqual",
        NODE_CRYPTO,
        "timing_safe_equal",
        None,
        [Bytes, Bytes],
        Returns::Type(boolean),
        true
    ),
    op!(
        "textDecoderLegacy",
        ENCODING,
        "text_decoder_legacy",
        Some("host_legacy_text"),
        [Text, Bool, Bool],
        Returns::Type(decoder),
        true
    ),
    op!(
        "textDecoderTable",
        ENCODING,
        "text_decoder_table",
        Some("host_table_text"),
        [Text, Bool, Bool, Text],
        Returns::Type(decoder),
        true
    ),
    op!(
        "textDecoderLegacyTable",
        ENCODING,
        "text_decoder_legacy_table",
        Some("host_legacy_table_text"),
        [Text, Bool, Bool, Text],
        Returns::Type(decoder),
        true
    ),
    op!(
        "textDecoderKnown",
        ENCODING,
        "known_decoder",
        None,
        [Text, Bool, Bool],
        Returns::Type(decoder),
        false
    ),
    op!(
        "textDecodeChunk",
        ENCODING,
        "decode_chunk",
        None,
        [Value(decoder), Bytes, Bool],
        Returns::Type(text),
        true
    ),
    op!(
        "textDecodeEmpty",
        ENCODING,
        "decode_empty",
        None,
        [Value(decoder), Bool],
        Returns::Type(text),
        true
    ),
    op!(
        "textDecode",
        ENCODING,
        "decode",
        None,
        [Value(decoder), Bytes],
        Returns::Type(text),
        true
    ),
    op!(
        "textDecoderEncoding",
        ENCODING,
        "encoding",
        None,
        [Value(decoder)],
        Returns::Type(text),
        false
    ),
    op!(
        "textDecoderFatal",
        ENCODING,
        "fatal",
        None,
        [Value(decoder)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "textDecoderIgnoreBom",
        ENCODING,
        "ignore_bom",
        None,
        [Value(decoder)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "decodeSingleByte",
        ENCODING,
        "decode_single_byte",
        None,
        [Bits, Bool, Bytes],
        Returns::Type(text),
        true
    ),
    op!(
        "encodeURIComponent",
        URI,
        "encode_uri_component",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "encodeURI",
        URI,
        "encode_uri",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "decodeURIComponent",
        URI,
        "decode_uri_component",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "decodeURI",
        URI,
        "decode_uri",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "atob",
        BASE64,
        "atob",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "btoa",
        BASE64,
        "btoa",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "blob.nativeEndings",
        BLOB,
        "native_endings",
        Some("host_blob_endings"),
        [Text],
        Returns::Type(boolean),
        true
    ),
    op!(
        "blob.fromText",
        BLOB,
        "from_text",
        None,
        [Text, Bool],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.fromTyped",
        BLOB,
        "from_bytes",
        None,
        [TypedBytes],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.fromView",
        BLOB,
        "from_view",
        None,
        [DataView],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.fromBytes",
        BLOB,
        "from_bytes",
        None,
        [Value(bytes)],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.build",
        BLOB,
        "build",
        None,
        [Value(blobs), Text],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.streamEntries",
        BLOB,
        "stream_entries",
        Some("host_blob_stream"),
        [Value(blob)],
        Returns::Type(number),
        false
    ),
    op!(
        "blob.streamGap",
        BLOB,
        "stream_gap",
        Some("host_blob_stream"),
        [Value(blob), Number],
        Returns::Type(boolean),
        false
    ),
    op!(
        "blob.streamPart",
        BLOB,
        "stream_part",
        Some("host_blob_stream"),
        [Value(blob), Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "blob.size",
        BLOB,
        "size",
        None,
        [Value(blob)],
        Returns::Type(number),
        false
    ),
    op!(
        "blob.type",
        BLOB,
        "media_type",
        None,
        [Value(blob)],
        Returns::Type(text),
        false
    ),
    op!(
        "blob.slice",
        BLOB,
        "slice",
        None,
        [Value(blob), Value(number), Value(number), Text],
        Returns::Type(blob),
        false
    ),
    op!(
        "blob.arrayBuffer",
        BLOB,
        "array_buffer",
        Some("host_blob_promises"),
        [Value(blob)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "blob.bytes",
        BLOB,
        "bytes",
        Some("host_blob_promises"),
        [Value(blob)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "blob.text",
        BLOB,
        "text",
        Some("host_blob_promises"),
        [Value(blob)],
        Returns::Type(promised_text),
        false
    ),
    op!(
        "buffer.alloc",
        NODE_BUFFER,
        "alloc",
        None,
        [Number],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.allocNumber",
        NODE_BUFFER,
        "alloc_number",
        None,
        [Number, Number],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.allocText",
        NODE_BUFFER,
        "alloc_text",
        None,
        [Number, Text, Text],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.allocBuffer",
        NODE_BUFFER,
        "alloc_buffer",
        None,
        [Number, Value(buffer), Bool],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.concat",
        NODE_BUFFER,
        "concat",
        None,
        [Value(buffers)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.concatLength",
        NODE_BUFFER,
        "concat_length",
        None,
        [Value(buffers), Number],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.byteLength",
        NODE_BUFFER,
        "byte_length",
        None,
        [Text, Text],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.fromText",
        NODE_BUFFER,
        "from_text",
        None,
        [Text, Text],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.wrap",
        NODE_BUFFER,
        "wrap",
        None,
        [Value(buffer), Value(number), Value(optional_number)],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.fromBytes",
        NODE_BUFFER,
        "from_bytes",
        None,
        [Value(bytes)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.bytes",
        NODE_BUFFER,
        "bytes",
        None,
        [Value(buffer)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "buffer.length",
        NODE_BUFFER,
        "length",
        None,
        [Value(buffer)],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.optionalGet",
        NODE_BUFFER,
        "optional_get",
        None,
        [Value(buffer), Number],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "buffer.write",
        NODE_BUFFER,
        "write",
        None,
        [
            Value(buffer),
            Text,
            Value(optional_number),
            Value(optional_number),
            Text
        ],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.fillNumber",
        NODE_BUFFER,
        "fill_number",
        None,
        [
            Value(buffer),
            Number,
            Value(optional_number),
            Value(optional_number)
        ],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.fillText",
        NODE_BUFFER,
        "fill_text",
        None,
        [
            Value(buffer),
            Text,
            Value(optional_number),
            Value(optional_number),
            Text
        ],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.fillBuffer",
        NODE_BUFFER,
        "fill_buffer",
        None,
        [
            Value(buffer),
            Value(buffer),
            Value(optional_number),
            Value(optional_number),
            Bool
        ],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.compare",
        NODE_BUFFER,
        "compare",
        None,
        [Value(buffer), Value(buffer)],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.compareRange",
        NODE_BUFFER,
        "compare_range",
        None,
        [
            Value(buffer),
            Value(buffer),
            Number,
            Value(optional_number),
            Number,
            Value(optional_number)
        ],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.at",
        NODE_BUFFER,
        "at",
        None,
        [Value(buffer), Number],
        Returns::Type(optional_number),
        false
    ),
    op!(
        "buffer.join",
        NODE_BUFFER,
        "join",
        None,
        [Value(buffer), Text],
        Returns::Type(text),
        false
    ),
    op!(
        "buffer.copyBytesFrom",
        NODE_BUFFER,
        "copy_bytes_from",
        None,
        [Param::TypedElements, Number, Value(optional_number)],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.copy",
        NODE_BUFFER,
        "copy",
        None,
        [
            Value(buffer),
            Value(buffer),
            Number,
            Number,
            Value(optional_number)
        ],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.copyToBytes",
        NODE_BUFFER,
        "copy_to_bytes",
        None,
        [
            Value(buffer),
            Param::MutableBytes,
            Number,
            Number,
            Value(optional_number)
        ],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.copyWithin",
        NODE_BUFFER,
        "copy_within",
        None,
        [Value(buffer), Number, Number, Number],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.reverse",
        NODE_BUFFER,
        "reverse",
        None,
        [Value(buffer)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.sort",
        NODE_BUFFER,
        "sort",
        None,
        [Value(buffer)],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.swap",
        NODE_BUFFER,
        "swap",
        None,
        [Value(buffer), Number],
        Returns::Type(buffer),
        true
    ),
    op!(
        "buffer.set",
        NODE_BUFFER,
        "set",
        None,
        [Value(buffer), Number, Number],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.slice",
        NODE_BUFFER,
        "slice",
        None,
        [Value(buffer), Number, Number],
        Returns::Type(buffer),
        false
    ),
    op!(
        "buffer.readNumber",
        NODE_BUFFER,
        "read_number",
        Some("host_buffer_number"),
        [Value(buffer), Number, Number, Bool, Bool, Bool],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.writeNumber",
        NODE_BUFFER,
        "write_number",
        Some("host_buffer_number"),
        [Value(buffer), Number, Number, Number, Bool, Bool, Bool],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.readBigInt",
        NODE_BUFFER,
        "read_bigint",
        Some("host_buffer_bigint"),
        [Value(buffer), Number, Bool, Bool],
        Returns::Type(Scalar::bigint),
        true
    ),
    op!(
        "buffer.writeBigInt",
        NODE_BUFFER,
        "write_bigint",
        Some("host_buffer_bigint"),
        [Value(buffer), Value(Scalar::bigint), Number, Bool, Bool],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.searchText",
        NODE_BUFFER,
        "search_text",
        None,
        [Value(buffer), Text, Number, Text, Bool],
        Returns::Type(number),
        true
    ),
    op!(
        "buffer.searchByte",
        NODE_BUFFER,
        "search_byte",
        None,
        [Value(buffer), Number, Number, Text, Bool],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.searchBuffer",
        NODE_BUFFER,
        "search_buffer",
        None,
        [Value(buffer), Value(buffer), Number, Text, Bool],
        Returns::Type(number),
        false
    ),
    op!(
        "buffer.string",
        NODE_BUFFER,
        "string",
        None,
        [Value(buffer), Text, Number, Number],
        Returns::Type(text),
        true
    ),
    op!(
        "buffer.validEncoding",
        NODE_BUFFER,
        "valid_encoding",
        None,
        [Text],
        Returns::Type(boolean),
        false
    ),
    op!(
        "buffer.isBuffer",
        NODE_BUFFER,
        "is_buffer",
        None,
        [Value(buffer)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "buffer.isBytes",
        NODE_BUFFER,
        "is_bytes",
        None,
        [Value(bytes)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "bufferFrom",
        BUFFER,
        "slice_from",
        None,
        [Value(bytes), Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "bufferRange",
        BUFFER,
        "slice_range",
        None,
        [Value(bytes), Number, Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "crypto",
        CRYPTO,
        "Crypto",
        None,
        [],
        Returns::Type(crypto),
        false
    ),
    op!(
        "subtle",
        CRYPTO,
        "subtle",
        None,
        [Value(crypto)],
        Returns::Type(subtle),
        false
    ),
    op!(
        "getRandomValues",
        CRYPTO,
        "random_array",
        Some("host_random"),
        [Value(crypto), Value(bytes)],
        Returns::Argument(1),
        true
    ),
    op!(
        "randomUUID",
        CRYPTO,
        "random_uuid",
        Some("host_random"),
        [Value(crypto)],
        Returns::Type(text),
        false
    ),
    op!(
        "digest",
        CRYPTO,
        "digest",
        Some("host_subtle"),
        [Value(subtle), Text, Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "importAesCbc",
        CRYPTO,
        "import_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importHmac",
        CRYPTO,
        "import_hmac",
        Some("host_subtle"),
        [Value(subtle), Bytes, Text, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "encryptAesCbc",
        CRYPTO,
        "encrypt_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "decryptAesCbc",
        CRYPTO,
        "decrypt_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "signHmac",
        CRYPTO,
        "sign_hmac",
        Some("host_subtle"),
        [Value(subtle), Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "verifyHmac",
        CRYPTO,
        "verify_hmac",
        Some("host_subtle"),
        [Value(subtle), Value(key), Bytes, Bytes],
        Returns::Type(promised_bool),
        false
    ),
    op!(
        "key.type",
        CRYPTO,
        "key_type",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(text),
        false
    ),
    op!(
        "key.extractable",
        CRYPTO,
        "key_extractable",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "key.usages",
        CRYPTO,
        "key_usages",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(texts),
        false
    ),
    op!(
        "key.algorithmName",
        CRYPTO,
        "key_algorithm_name",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(text),
        false
    ),
    op!(
        "importAesCtr",
        CRYPTO,
        "import_aes_ctr",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importAesGcm",
        CRYPTO,
        "import_aes_gcm",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importAesKw",
        CRYPTO,
        "import_aes_kw",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importPbkdf2",
        CRYPTO,
        "import_pbkdf2",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importHkdf",
        CRYPTO,
        "import_hkdf",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "exportKeyRaw",
        CRYPTO,
        "export_key_raw",
        Some("host_subtle"),
        [Value(subtle), Value(key)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "encryptAesCtr",
        CRYPTO,
        "encrypt_aes_ctr",
        Some("host_subtle"),
        [Value(subtle), Bytes, Number, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "decryptAesCtr",
        CRYPTO,
        "decrypt_aes_ctr",
        Some("host_subtle"),
        [Value(subtle), Bytes, Number, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "encryptAesGcm",
        CRYPTO,
        "encrypt_aes_gcm",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bytes, Number, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "decryptAesGcm",
        CRYPTO,
        "decrypt_aes_gcm",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bytes, Number, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "wrapKeyUnrecognized",
        CRYPTO,
        "wrap_key_unrecognized",
        Some("host_subtle"),
        [Value(subtle), Value(key), Value(key)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "unwrapKeyUnrecognized",
        CRYPTO,
        "unwrap_key_unrecognized",
        Some("host_subtle"),
        [Value(subtle), Bytes, Value(key), Bool],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "wrapKeyRaw",
        CRYPTO,
        "wrap_key_raw",
        Some("host_subtle"),
        [
            Value(subtle),
            Value(key),
            Value(key),
            Number,
            Bytes,
            Number,
            Bytes
        ],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "unwrapKeyRaw",
        CRYPTO,
        "unwrap_key_raw",
        Some("host_subtle"),
        [
            Value(subtle),
            Bytes,
            Value(key),
            Number,
            Bytes,
            Number,
            Bytes,
            Number,
            Text,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "wrapKey",
        CRYPTO,
        "wrap_key",
        Some("host_subtle_wrap"),
        [
            Value(subtle),
            Number,
            Value(key),
            Value(key),
            Number,
            Bytes,
            Number,
            Bytes
        ],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "unwrapKey",
        CRYPTO,
        "unwrap_key",
        Some("host_subtle_wrap"),
        [
            Value(subtle),
            Number,
            Bytes,
            Value(key),
            Number,
            Bytes,
            Number,
            Bytes,
            Number,
            Text,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "deriveBitsPbkdf2",
        CRYPTO,
        "derive_bits_pbkdf2",
        Some("host_subtle"),
        [Value(subtle), Bytes, Number, Text, Value(key), Number],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "deriveBitsHkdf",
        CRYPTO,
        "derive_bits_hkdf",
        Some("host_subtle"),
        [Value(subtle), Text, Bytes, Bytes, Value(key), Number],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "deriveKeyPbkdf2Aes",
        CRYPTO,
        "derive_key_pbkdf2_aes",
        Some("host_subtle"),
        [
            Value(subtle),
            Bytes,
            Number,
            Text,
            Value(key),
            Number,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "deriveKeyHkdfAes",
        CRYPTO,
        "derive_key_hkdf_aes",
        Some("host_subtle"),
        [
            Value(subtle),
            Text,
            Bytes,
            Bytes,
            Value(key),
            Number,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "deriveKeyPbkdf2Hmac",
        CRYPTO,
        "derive_key_pbkdf2_hmac",
        Some("host_subtle"),
        [
            Value(subtle),
            Bytes,
            Number,
            Text,
            Value(key),
            Text,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "deriveKeyHkdfHmac",
        CRYPTO,
        "derive_key_hkdf_hmac",
        Some("host_subtle"),
        [
            Value(subtle),
            Text,
            Bytes,
            Bytes,
            Value(key),
            Text,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "generateAesKey",
        CRYPTO,
        "generate_aes_key",
        Some("host_subtle_gen"),
        [Value(subtle), Number, Number, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "generateHmacKey",
        CRYPTO,
        "generate_hmac_key",
        Some("host_subtle_gen"),
        [Value(subtle), Text, Number, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "key.algorithmLength",
        CRYPTO,
        "key_algorithm_length",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(number),
        false
    ),
    op!(
        "key.algorithmCurve",
        CRYPTO,
        "key_algorithm_curve",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(text),
        false
    ),
    op!(
        "key.algorithmHash",
        CRYPTO,
        "key_algorithm_hash",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(text),
        true
    ),
    op!(
        "key.algorithmModulusLength",
        CRYPTO,
        "key_algorithm_modulus_length",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(number),
        false
    ),
    op!(
        "key.algorithmPublicExponent",
        CRYPTO,
        "key_algorithm_public_exponent",
        Some("host_subtle"),
        [Value(key)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "keyPair.publicKey",
        CRYPTO,
        "pair_public_key",
        Some("host_subtle_asym"),
        [Value(key_pair)],
        Returns::Type(key),
        false
    ),
    op!(
        "keyPair.privateKey",
        CRYPTO,
        "pair_private_key",
        Some("host_subtle_asym"),
        [Value(key_pair)],
        Returns::Type(key),
        false
    ),
    op!(
        "importAsymmetric",
        CRYPTO,
        "import_asymmetric",
        Some("host_subtle_asym"),
        [Value(subtle), Number, Bytes, Number, Text, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "exportKeySpki",
        CRYPTO,
        "export_key_spki",
        Some("host_subtle_asym"),
        [Value(subtle), Value(key)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "exportKeyPkcs8",
        CRYPTO,
        "export_key_pkcs8",
        Some("host_subtle_asym"),
        [Value(subtle), Value(key)],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "generateKeyPair",
        CRYPTO,
        "generate_key_pair",
        Some("host_subtle_asym"),
        [Value(subtle), Number, Text, Bool, Usages],
        Returns::Type(promised_pair),
        false
    ),
    op!(
        "generateRsaKeyPair",
        CRYPTO,
        "generate_rsa_key_pair",
        Some("host_subtle_asym"),
        [Value(subtle), Number, Number, Bytes, Text, Bool, Usages],
        Returns::Type(promised_pair),
        false
    ),
    op!(
        "signAsymmetric",
        CRYPTO,
        "sign_asymmetric",
        Some("host_subtle_asym"),
        [Value(subtle), Number, Text, Number, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "verifyAsymmetric",
        CRYPTO,
        "verify_asymmetric",
        Some("host_subtle_asym"),
        [
            Value(subtle),
            Number,
            Text,
            Number,
            Value(key),
            Bytes,
            Bytes
        ],
        Returns::Type(promised_bool),
        false
    ),
    op!(
        "encryptRsaOaep",
        CRYPTO,
        "encrypt_rsa_oaep",
        Some("host_subtle_asym"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "decryptRsaOaep",
        CRYPTO,
        "decrypt_rsa_oaep",
        Some("host_subtle_asym"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "deriveBitsAgreement",
        CRYPTO,
        "derive_bits_agreement",
        Some("host_subtle_asym"),
        [Value(subtle), Number, Value(key), Value(key), Number],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "deriveKeyAgreementAes",
        CRYPTO,
        "derive_key_agreement_aes",
        Some("host_subtle_asym"),
        [
            Value(subtle),
            Number,
            Value(key),
            Value(key),
            Number,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "deriveKeyAgreementHmac",
        CRYPTO,
        "derive_key_agreement_hmac",
        Some("host_subtle_asym"),
        [
            Value(subtle),
            Number,
            Value(key),
            Value(key),
            Text,
            Number,
            Bool,
            Usages
        ],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "exportKeyJwk",
        CRYPTO,
        "export_key_jwk",
        Some("host_subtle_jwk"),
        [Value(subtle), Value(key)],
        Returns::Type(promised_dynamic),
        false
    ),
    op!(
        "importKeyJwk",
        CRYPTO,
        "import_key_jwk",
        Some("host_subtle_jwk"),
        [Value(subtle), Value(dynamic), Number, Text, Bool, Usages],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "canvas.new",
        CANVAS,
        "canvas_new",
        None,
        [Number, Number],
        Returns::Type(canvas),
        false
    ),
    op!(
        "canvas.width",
        CANVAS,
        "canvas_width",
        None,
        [Value(canvas)],
        Returns::Type(number),
        false
    ),
    op!(
        "canvas.height",
        CANVAS,
        "canvas_height",
        None,
        [Value(canvas)],
        Returns::Type(number),
        false
    ),
    op!(
        "canvas.setWidth",
        CANVAS,
        "canvas_set_width",
        None,
        [Value(canvas), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "canvas.setHeight",
        CANVAS,
        "canvas_set_height",
        None,
        [Value(canvas), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "canvas.getContext",
        CANVAS,
        "canvas_context",
        None,
        [Value(canvas), Text],
        Returns::Type(optional_context),
        false
    ),
    op!(
        "canvas.toDataURL",
        CANVAS,
        "canvas_data_url",
        None,
        [Value(canvas), Value(optional_text)],
        Returns::Type(text),
        false
    ),
    op!(
        "canvas.toBlob",
        CANVAS,
        "canvas_to_blob",
        Some("host_canvas_blob"),
        [Value(canvas), Value(blob_callback), Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "canvas.convertToBlob",
        CANVAS,
        "canvas_convert_to_blob",
        Some("host_canvas_blob"),
        [Value(canvas), Value(optional_text)],
        Returns::Type(promised_blob),
        false
    ),
    op!(
        "ctx.canvas",
        CANVAS,
        "context_canvas",
        None,
        [Value(context2d)],
        Returns::Type(canvas),
        false
    ),
    op!(
        "ctx.save",
        CANVAS,
        "context_save",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.restore",
        CANVAS,
        "context_restore",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.reset",
        CANVAS,
        "context_reset",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.resetTransform",
        CANVAS,
        "context_reset_transform",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.beginPath",
        CANVAS,
        "context_begin_path",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.closePath",
        CANVAS,
        "context_close_path",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.stroke",
        CANVAS,
        "context_stroke",
        None,
        [Value(context2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.scale",
        CANVAS,
        "context_scale",
        None,
        [Value(context2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.translate",
        CANVAS,
        "context_translate",
        None,
        [Value(context2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.rotate",
        CANVAS,
        "context_rotate",
        None,
        [Value(context2d), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.transform",
        CANVAS,
        "context_transform",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setTransform",
        CANVAS,
        "context_set_transform",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.moveTo",
        CANVAS,
        "context_move_to",
        None,
        [Value(context2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.lineTo",
        CANVAS,
        "context_line_to",
        None,
        [Value(context2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.quadraticCurveTo",
        CANVAS,
        "context_quadratic_curve_to",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.bezierCurveTo",
        CANVAS,
        "context_bezier_curve_to",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.rect",
        CANVAS,
        "context_rect",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.fillRect",
        CANVAS,
        "context_fill_rect",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.strokeRect",
        CANVAS,
        "context_stroke_rect",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.clearRect",
        CANVAS,
        "context_clear_rect",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setFillColor",
        CANVAS,
        "context_set_fill_color",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setStrokeColor",
        CANVAS,
        "context_set_stroke_color",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setFillGradient",
        CANVAS,
        "context_set_fill_gradient",
        None,
        [Value(context2d), Value(gradient)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setStrokeGradient",
        CANVAS,
        "context_set_stroke_gradient",
        None,
        [Value(context2d), Value(gradient)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.fillStyle",
        CANVAS,
        "context_fill_color",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.strokeStyle",
        CANVAS,
        "context_stroke_color",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.lineWidth",
        CANVAS,
        "context_line_width",
        None,
        [Value(context2d)],
        Returns::Type(number),
        false
    ),
    op!(
        "ctx.setLineWidth",
        CANVAS,
        "context_set_line_width",
        None,
        [Value(context2d), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.globalAlpha",
        CANVAS,
        "context_global_alpha",
        None,
        [Value(context2d)],
        Returns::Type(number),
        false
    ),
    op!(
        "ctx.setGlobalAlpha",
        CANVAS,
        "context_set_global_alpha",
        None,
        [Value(context2d), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.miterLimit",
        CANVAS,
        "context_miter_limit",
        None,
        [Value(context2d)],
        Returns::Type(number),
        false
    ),
    op!(
        "ctx.setMiterLimit",
        CANVAS,
        "context_set_miter_limit",
        None,
        [Value(context2d), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.lineDashOffset",
        CANVAS,
        "context_line_dash_offset",
        None,
        [Value(context2d)],
        Returns::Type(number),
        false
    ),
    op!(
        "ctx.setLineDashOffset",
        CANVAS,
        "context_set_line_dash_offset",
        None,
        [Value(context2d), Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.lineCap",
        CANVAS,
        "context_line_cap",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setLineCap",
        CANVAS,
        "context_set_line_cap",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.lineJoin",
        CANVAS,
        "context_line_join",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setLineJoin",
        CANVAS,
        "context_set_line_join",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.globalCompositeOperation",
        CANVAS,
        "context_composite",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setGlobalCompositeOperation",
        CANVAS,
        "context_set_composite",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.font",
        CANVAS,
        "context_font",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setFont",
        CANVAS,
        "context_set_font",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.textAlign",
        CANVAS,
        "context_text_align",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setTextAlign",
        CANVAS,
        "context_set_text_align",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.textBaseline",
        CANVAS,
        "context_text_baseline",
        None,
        [Value(context2d)],
        Returns::Type(text),
        false
    ),
    op!(
        "ctx.setTextBaseline",
        CANVAS,
        "context_set_text_baseline",
        None,
        [Value(context2d), Text],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.imageSmoothingEnabled",
        CANVAS,
        "context_image_smoothing",
        None,
        [Value(context2d)],
        Returns::Type(boolean),
        false
    ),
    op!(
        "ctx.setImageSmoothingEnabled",
        CANVAS,
        "context_set_image_smoothing",
        None,
        [Value(context2d), Bool],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.setLineDash",
        CANVAS,
        "context_set_line_dash",
        None,
        [Value(context2d), Value(numbers)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.getLineDash",
        CANVAS,
        "context_line_dash",
        None,
        [Value(context2d)],
        Returns::Type(numbers),
        false
    ),
    op!(
        "ctx.arc",
        CANVAS,
        "context_arc",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Bool
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.ellipse",
        CANVAS,
        "context_ellipse",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Bool
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.fill",
        CANVAS,
        "context_fill",
        None,
        [Value(context2d), Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.fillPath",
        CANVAS,
        "context_fill_path",
        None,
        [Value(context2d), Value(path2d), Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.strokePath",
        CANVAS,
        "context_stroke_path",
        None,
        [Value(context2d), Value(path2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.clip",
        CANVAS,
        "context_clip",
        None,
        [Value(context2d), Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.clipPath",
        CANVAS,
        "context_clip_path",
        None,
        [Value(context2d), Value(path2d), Value(optional_text)],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.createLinearGradient",
        CANVAS,
        "context_linear_gradient",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(gradient),
        false
    ),
    op!(
        "ctx.createRadialGradient",
        CANVAS,
        "context_radial_gradient",
        None,
        [
            Value(context2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(gradient),
        true
    ),
    op!(
        "gradient.addColorStop",
        CANVAS,
        "gradient_add_color_stop",
        None,
        [Value(gradient), Number, Text],
        Returns::Type(void),
        true
    ),
    op!(
        "imageData.new",
        CANVAS,
        "image_data_new",
        None,
        [Number, Number],
        Returns::Type(image_data),
        true
    ),
    op!(
        "ctx.createImageData",
        CANVAS,
        "context_create_image_data",
        None,
        [Value(context2d), Number, Number],
        Returns::Type(image_data),
        true
    ),
    op!(
        "imageData.width",
        CANVAS,
        "image_data_width",
        None,
        [Value(image_data)],
        Returns::Type(number),
        false
    ),
    op!(
        "imageData.height",
        CANVAS,
        "image_data_height",
        None,
        [Value(image_data)],
        Returns::Type(number),
        false
    ),
    op!(
        "imageData.data",
        CANVAS,
        "image_data_bytes",
        None,
        [Value(image_data)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "imageData.set",
        CANVAS,
        "image_data_set",
        None,
        [Value(image_data), Bytes, Number],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.putImageData",
        CANVAS,
        "context_put_image_data",
        None,
        [Value(context2d), Value(image_data), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "ctx.getImageData",
        CANVAS,
        "context_get_image_data",
        None,
        [Value(context2d), Number, Number, Number, Number],
        Returns::Type(image_data),
        true
    ),
    op!(
        "ctx.drawCanvas",
        CANVAS,
        "context_draw_canvas",
        None,
        [
            Value(context2d),
            Value(canvas),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.drawCanvasAt",
        CANVAS,
        "context_draw_canvas_at",
        None,
        [Value(context2d), Value(canvas), Number, Number],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.drawCanvasSized",
        CANVAS,
        "context_draw_canvas_sized",
        None,
        [
            Value(context2d),
            Value(canvas),
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.fillText",
        CANVAS,
        "context_fill_text",
        None,
        [
            Value(context2d),
            Text,
            Number,
            Number,
            Value(optional_number)
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.strokeText",
        CANVAS,
        "context_stroke_text",
        None,
        [
            Value(context2d),
            Text,
            Number,
            Number,
            Value(optional_number)
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "ctx.measureText",
        CANVAS,
        "context_measure_text",
        None,
        [Value(context2d), Text],
        Returns::Type(number),
        true
    ),
    op!(
        "path.new",
        CANVAS,
        "path_new",
        None,
        [],
        Returns::Type(path2d),
        false
    ),
    op!(
        "path.copy",
        CANVAS,
        "path_copy",
        None,
        [Value(path2d)],
        Returns::Type(path2d),
        false
    ),
    op!(
        "path.svg",
        CANVAS,
        "path_svg",
        None,
        [Text],
        Returns::Type(path2d),
        false
    ),
    op!(
        "path.moveTo",
        CANVAS,
        "path_move_to",
        None,
        [Value(path2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "path.lineTo",
        CANVAS,
        "path_line_to",
        None,
        [Value(path2d), Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "path.quadraticCurveTo",
        CANVAS,
        "path_quadratic_curve_to",
        None,
        [Value(path2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "path.bezierCurveTo",
        CANVAS,
        "path_bezier_curve_to",
        None,
        [
            Value(path2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number
        ],
        Returns::Type(void),
        false
    ),
    op!(
        "path.rect",
        CANVAS,
        "path_rect",
        None,
        [Value(path2d), Number, Number, Number, Number],
        Returns::Type(void),
        false
    ),
    op!(
        "path.closePath",
        CANVAS,
        "path_close",
        None,
        [Value(path2d)],
        Returns::Type(void),
        false
    ),
    op!(
        "path.arc",
        CANVAS,
        "path_arc",
        None,
        [Value(path2d), Number, Number, Number, Number, Number, Bool],
        Returns::Type(void),
        true
    ),
    op!(
        "path.ellipse",
        CANVAS,
        "path_ellipse",
        None,
        [
            Value(path2d),
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Number,
            Bool
        ],
        Returns::Type(void),
        true
    ),
    op!(
        "path.addPath",
        CANVAS,
        "path_add",
        None,
        [Value(path2d), Value(path2d)],
        Returns::Type(void),
        false
    ),
];

/// The host operation named `name`.
pub(crate) fn op(name: &str) -> Option<&'static Op> {
    OPS.iter().find(|op| op.name == name)
}

/// The ICU4X data payloads, collation and segmentation data the compiler carries
/// (scripts/icu-data.mjs): a count, each payload's end offset, then the payloads.
static ICU_PAYLOADS: &[u8] = include_bytes!("../host/icu_data.bin");

/// The data of word segmentation (scripts/icu-word-data.mjs): ICU4C's word break rules (with
/// and without POSIX) and dictionaries, in the layout of `ICU_PAYLOADS`.
static ICU_WORD: &[u8] = include_bytes!("../host/icu_word.bin");

/// Payload `index` of `ICU_PAYLOADS` or `ICU_WORD`.
fn icu_payload(data: &'static [u8], index: usize) -> &'static [u8] {
    let word = |at: usize| {
        let bytes = &data[at..at + 4];
        u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize
    };
    let start = 4 + 4 * word(0);
    let from = if index == 0 {
        0
    } else {
        word(4 + 4 * (index - 1))
    };
    &data[start + from..start + word(4 + 4 * index)]
}

/// A payload as a Rust string literal of its base64, in lines.
fn base64_literal(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len() / 3 * 4 + 4);
    for chunk in bytes.chunks(3) {
        let bits = chunk.iter().enumerate().fold(0_u32, |bits, (at, byte)| {
            bits | u32::from(*byte) << (16 - 8 * at)
        });
        for at in 0..=chunk.len() {
            encoded.push(char::from(ALPHABET[(bits >> (18 - 6 * at) & 63) as usize]));
        }
    }
    let mut out = String::from("\"");
    for (at, line) in encoded.as_bytes().chunks(96).enumerate() {
        if at > 0 {
            out.push_str("\\\n         ");
        }
        out.push_str(std::str::from_utf8(line).expect("base64"));
    }
    out + "\""
}

/// `__tsr_host_locale_tables`: for each `Intl` call whose locale is chosen at run time, the
/// format of every locale Node.js has (src/intl-runtime.mjs).
fn locale_tables(tables: &[String]) -> String {
    let mut out = String::from(
        "\n/// The formats of the locales of Node.js's ICU (CLDR, Unicode, Inc., Unicode License v3:\n\
         /// https://www.unicode.org/license.txt) for locales chosen at run time.\n\
         pub mod __tsr_host_locale_tables {\n\
         \x20   use super::__tsr_host_locale_tags as tags;\n\
         \x20   use ::std::sync::OnceLock;\n\
         \x20   use ::std::vec::Vec;\n\n",
    );
    out.push_str(&format!(
        "    static TABLES: [&str; {}] = [\n",
        tables.len()
    ));
    for table in tables {
        out.push_str(&format!("        {table:?},\n"));
    }
    out.push_str("    ];\n");
    out.push_str(&format!(
        "    static CACHE: [OnceLock<tags::Table>; {}] = [const {{ OnceLock::new() }}; {}];\n",
        tables.len(),
        tables.len()
    ));
    out.push_str(
        "\n    /// The number of the format of the requested locales in table `table`.\n\
         \x20   pub fn resolve(requested: Vec<Vec<u16>>, table: f64) -> f64 {\n\
         \x20       let index = table as usize;\n\
         \x20       tags::resolve(\n\
         \x20           &requested,\n\
         \x20           tags::table(TABLES[index], &CACHE[index]),\n\
         \x20           super::__tsr_host_locale::default_tag,\n\
         \x20       )\n\
         \x20   }\n\n\
         \x20   /// The requested tags with an available locale in table `table`.\n\
         \x20   pub fn supported_locales(requested: Vec<Vec<u16>>, table: f64) -> Vec<Vec<u16>> {\n\
         \x20       tags::supported_locales(&requested, TABLES[table as usize])\n\
         \x20   }\n",
    );
    out.push_str("}\n");
    out
}

/// `__tsr_host_locale_texts`: the texts of compiled formats chosen at run time, and for each
/// place that reads one, each choice's text.
fn locale_texts((strings, columns): (&[String], &[Vec<u32>])) -> String {
    let mut out = String::from(
        "\n/// Formats of Node.js's ICU (CLDR, Unicode, Inc., Unicode License v3) chosen at run time.\n\
         pub mod __tsr_host_locale_texts {\n\
         \x20   use ::std::vec::Vec;\n",
    );
    // The texts share most of their fields: each is kept as a list of pieces, split after
    // the separators of a format's fields.
    let mut pieces: Vec<&str> = Vec::new();
    let mut numbered: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let texts: Vec<String> = strings
        .iter()
        .map(|text| {
            let numbers: Vec<String> = text
                .split_inclusive(['\u{1}', '\u{5}', '\u{f}'])
                .map(|piece| {
                    numbered
                        .entry(piece)
                        .or_insert_with(|| {
                            pieces.push(piece);
                            pieces.len() - 1
                        })
                        .to_string()
                })
                .collect();
            numbers.join(",")
        })
        .collect();
    out.push_str(&format!(
        "\n    static PIECES: [&str; {}] = [\n",
        pieces.len()
    ));
    for piece in &pieces {
        out.push_str(&format!("        {piece:?},\n"));
    }
    out.push_str(&format!(
        "    ];\n    static TEXTS: [&[u32]; {}] = [\n",
        texts.len()
    ));
    for numbers in texts {
        out.push_str(&format!("        &[{numbers}],\n"));
    }
    out.push_str(&format!(
        "    ];\n    static COLUMNS: [&[u32]; {}] = [\n",
        columns.len()
    ));
    for column in columns {
        let numbers: Vec<String> = column.iter().map(u32::to_string).collect();
        out.push_str(&format!("        &[{}],\n", numbers.join(",")));
    }
    out.push_str(
        "    ];\n\n\
         \x20   /// The text of format number `arm` in column `column`.\n\
         \x20   pub fn arm_text(arm: f64, column: f64) -> Vec<u16> {\n\
         \x20       TEXTS[COLUMNS[column as usize][arm as usize] as usize]\n\
         \x20           .iter()\n\
         \x20           .flat_map(|&piece| PIECES[piece as usize].encode_utf16())\n\
         \x20           .collect()\n\
         \x20   }\n\n\
         \x20   /// The number of format number `arm` in column `column`.\n\
         \x20   pub fn arm_number(arm: f64, column: f64) -> f64 {\n\
         \x20       f64::from(COLUMNS[column as usize][arm as usize])\n\
         \x20   }\n",
    );
    out.push_str("}\n");
    out
}

/// `__tsr_host_icu_data`: the program's collator and segmenter specs and the payloads they load
/// (base64, decoded by `__tsr_host_icu` on first use).
fn icu_data(icu: &crate::ir::IcuData) -> String {
    let mut out = String::from(
        "\n/// The data of `__tsr_host_icu`: generated by icu4x-datagen 2.3.0 from CLDR 48.2 and Unicode 17\n\
         /// (Unicode, Inc., Unicode License v3: https://www.unicode.org/license.txt).\n\
         pub mod __tsr_host_icu_data {\n    #![allow(dead_code)]\n\n",
    );
    let specs = |name: &str, list: &[String]| {
        let mut text = format!("    pub static {name}: [&str; {}] = [\n", list.len());
        for spec in list {
            text.push_str(&format!("        {spec:?},\n"));
        }
        text + "    ];\n"
    };
    out.push_str(&specs("COLLATORS", &icu.collators));
    out.push_str(&specs("SEGMENTERS", &icu.segmenters));
    out.push_str(&format!(
        "    pub static PAYLOADS: [&str; {}] = [\n",
        icu.payloads.len()
    ));
    for &index in &icu.payloads {
        out.push_str(&format!(
            "        {},\n",
            base64_literal(icu_payload(ICU_PAYLOADS, index))
        ));
    }
    out.push_str("    ];\n");
    // Word segmentation: the rules its segmenters use (`word|locale|posix`) and every dictionary,
    // since the text is known only at run time.
    let word = |posix: &str| {
        icu.segmenters
            .iter()
            .any(|spec| spec.starts_with("word|") && spec.ends_with(posix))
    };
    if word("|") || word("|posix") {
        out.push_str(
            "    /// ICU4C 78.2's word break rules (word.brk, word_POSIX.brk) and dictionaries (Thai,\n\
             \x20   /// Lao, Burmese, Khmer, Chinese and Japanese), from Node.js 24.14.1's ICU data (Unicode,\n\
             \x20   /// Inc., Unicode License v3: https://www.unicode.org/license.txt).\n\
             \x20   pub static WORD: [&str; 7] = [\n",
        );
        for index in 0..7 {
            let used = match index {
                0 => word("|"),
                1 => word("|posix"),
                _ => true,
            };
            let bytes = if used {
                icu_payload(ICU_WORD, index)
            } else {
                &[]
            };
            out.push_str(&format!("        {},\n", base64_literal(bytes)));
        }
        out.push_str("    ];\n");
    }
    out + "}\n"
}

/// The in-place operations of `Stmt::HostUpdate`: the operation, its runtime and fragment, and
/// the Rust function taking the other arguments and then the typed array as a mutable slice.
const UPDATES: &[(&str, &str, &str, &[Param])] = &[(
    "getRandomValues",
    CRYPTO,
    "get_random_values",
    &[Value(crypto)],
)];

/// Whether a host operation (or in-place host operation) can throw.
pub(crate) fn throws(name: &str, update: bool) -> bool {
    if update {
        return true;
    }
    if name.starts_with("views.") {
        return super::buffers::throws(name);
    }
    op(name).is_some_and(|op| op.throws)
}

/// Whether a type is a float typed array (`getRandomValues` rejects them).
fn float_array(ty: Scalar) -> bool {
    matches!(ty.typed(), Some(Typed::F16 | Typed::F32 | Typed::F64))
}

/// Whether a type can be copied by `structuredClone` with an exact result: primitives, strings,
/// and arrays, records, dictionaries, `Map`s, `Set`s and typed arrays of them. Functions, class
/// instances (which lose their prototype), promises and host objects cannot.
fn clonable(ty: Scalar, records: &dyn Fn(&str) -> Option<Vec<Scalar>>, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    if matches!(ty, Scalar::F64 | Scalar::Bool | Scalar::Text) || ty.typed().is_some() {
        return true;
    }
    // (A property that only holds `undefined`, or never anything, is copied as it is.)
    if ty == Scalar::bigint() || ty == Scalar::unit() {
        return true;
    }
    if let Some(inner) = ty.defined() {
        return clonable(inner, records, depth + 1);
    }
    if let Some(element) = ty.element() {
        return clonable(element, records, depth + 1);
    }
    if let Some(value) = ty.dict_value() {
        return clonable(value, records, depth + 1);
    }
    if let Some(key) = ty.map_key() {
        return ty
            .map_value()
            .is_none_or(|value| clonable(value, records, depth + 1))
            && clonable(key, records, depth + 1);
    }
    if let Some(members) = ty.union_members() {
        return members
            .iter()
            .all(|member| clonable(*member, records, depth + 1));
    }
    if let Some(name) = ty.record_name() {
        return records(&name).is_some_and(|fields| {
            fields
                .iter()
                .all(|field| clonable(*field, records, depth + 1))
        });
    }
    false
}

impl Emitter<'_> {
    fn host_module(&self, module: &str) -> Result<()> {
        if self.uses_global_name(module) {
            return invalid(format!(
                "module binding conflicts with the host runtime {module}"
            ));
        }
        Ok(())
    }

    fn host_argument(&self, param: Param, arg: &Expr, scope: &Scopes) -> Result<String> {
        match param {
            Param::ErrorListener(origin) => {
                let mut params = vec![Scalar::error()];
                if origin {
                    params.push(Scalar::Text);
                }
                self.detached(arg, scope, &params, Scalar::Void)
            }
            Param::Value(ty) => {
                // A local array is copied (a parameter is borrowed).
                if let Expr::Variable { name } = arg
                    && let Some(local) = scope.get(name)
                    && local.ty.is_collection()
                {
                    if local.ty != ty() {
                        return invalid(format!(
                            "host argument requires {}, got {}",
                            ty(),
                            local.ty
                        ));
                    }
                    let emitted = self.emitted_name(name, scope);
                    return Ok(if local.borrowed {
                        format!("{emitted}.to_vec()")
                    } else {
                        format!("{emitted}.clone()")
                    });
                }
                self.owned_value(arg, scope)?.expect(ty(), "host argument")
            }
            Param::Text => self.text_view(arg, scope),
            Param::Bytes => {
                let value = self.expression(arg, scope)?;
                // A DataView is the bytes it views (`&[u8]` as well): node:zlib reads them.
                if value.ty == Scalar::DataView {
                    return Ok(value.rust);
                }
                value.expect(Scalar::Bytes, "host byte argument")
            }
            Param::MutableBytes => {
                if let Expr::ByteSubarray { input, args } = arg {
                    // The frontend holds both bounds before the call, so
                    // neither can conflict with this mutable borrow.
                    let target = self.host_argument(param, input, scope)?;
                    let args = self.numeric_arguments(args, scope)?;
                    let [start, end] = args.as_slice() else {
                        return invalid("expected two bounds for a mutable byte window");
                    };
                    self.require_helpers(&["subarray_mut", "text_window", "text_integer"]);
                    let helper = self.text_module();
                    return Ok(format!(
                        "self::{helper}::subarray_mut({target}, {start}, {end})"
                    ));
                }
                let Expr::Variable { name } = arg else {
                    return invalid("a mutable byte argument requires a local");
                };
                let (emitted, ty) = self.mutable_sequence(name, scope, "host byte argument")?;
                if ty.typed() != Some(Typed::U8) {
                    return invalid("a mutable byte argument requires a Uint8Array");
                }
                Ok(format!("&mut {emitted}[..]"))
            }
            Param::DataView => self
                .expression(arg, scope)?
                .expect(Scalar::DataView, "host DataView argument"),
            Param::TypedBytes | Param::TypedElements => {
                let ty = self.expression_type(arg, scope)?;
                let (kind, view) = if ty == Scalar::Bytes {
                    (
                        Some(Typed::U8),
                        format!("({})", self.expression(arg, scope)?.rust),
                    )
                } else {
                    (ty.typed(), self.array_view(arg, scope)?)
                };
                let convert = match kind {
                    Some(Typed::F16) => {
                        // Float16 elements are stored as already-rounded f32 values.
                        self.require_helpers(&["data_view_float_bits"]);
                        let helper = self.data_view_module();
                        format!(
                            "|value| (self::{helper}::float_bits::<2>(::core::primitive::f64::from(value)) as u16).to_ne_bytes()"
                        )
                    }
                    Some(Typed::View) | None => return invalid("expected a numeric typed array"),
                    Some(kind) => format!("::core::primitive::{}::to_ne_bytes", kind.rust()),
                };
                if matches!(param, Param::TypedElements) {
                    Ok(format!("{view}.iter().copied().map({convert})"))
                } else {
                    Ok(format!(
                        "{view}.iter().copied().flat_map({convert}).collect()"
                    ))
                }
            }
            Param::Number => self
                .expression(arg, scope)?
                .expect(Scalar::F64, "host number argument"),
            Param::Bool => self
                .expression(arg, scope)?
                .expect(Scalar::Bool, "host boolean argument"),
            Param::Usages => match arg {
                Expr::Literal { value, .. }
                    if value.bytes().all(|digit| matches!(digit, b'0'..=b'8')) =>
                {
                    let codes: Vec<String> = value
                        .bytes()
                        .filter(|digit| *digit != b'0')
                        .map(|digit| format!("{}_u8", digit - b'0'))
                        .collect();
                    Ok(format!("&[{}]", codes.join(", ")))
                }
                _ => invalid("Web Crypto usages must be a literal"),
            },
            Param::Bits => match arg {
                Expr::Literal { value, .. } if value.parse::<u32>().is_ok() => {
                    Ok(format!("{value}_u32"))
                }
                _ => invalid("host operation requires an integer literal"),
            },
            Param::Pairs => {
                let Expr::Literal { value, .. } = arg else {
                    return invalid("host operation requires a literal of integer pairs");
                };
                let mut pairs = Vec::new();
                for pair in value.split(';').filter(|pair| *pair != "-") {
                    let parsed = pair.split_once(':').and_then(|(key, value)| {
                        Some((key.parse::<i32>().ok()?, value.parse::<i32>().ok()?))
                    });
                    let Some((key, value)) = parsed else {
                        return invalid("host operation requires a literal of integer pairs");
                    };
                    pairs.push(format!("({key}_i32, {value}_i32)"));
                }
                Ok(format!("&[{}]", pairs.join(", ")))
            }
        }
    }

    /// `Expr::Host`: a call of the operation's runtime function.
    pub(super) fn host_expression(
        &self,
        name: &str,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        if name == "structuredClone" {
            return self.structured_clone(args, scope);
        }
        if name == "util.callbackifyReason" {
            let [arg] = args else {
                return invalid("host operation util.callbackifyReason takes 1 argument");
            };
            let reason = self
                .expression(arg, scope)?
                .expect(Scalar::error(), "callbackify rejection reason")?;
            return Ok((
                Scalar::error(),
                format!("self::__tsr_error::Error::callbackify_reason({reason})"),
            ));
        }
        if name == "process.envDict" {
            self.host_module(PROCESS)?;
            let Some(dict) = Scalar::dict(Scalar::OptionalText) else {
                return invalid("process.env dictionary type unavailable");
            };
            return Ok((
                dict,
                format!("self::__tsr_dict::Dict::from_entries(self::{PROCESS}::env_entries())"),
            ));
        }
        if name == "abort.abortError" {
            let [arg] = args else {
                return invalid("host operation abort.abortError takes 1 argument");
            };
            self.host_module(ABORT)?;
            let signal = self
                .expression(arg, scope)?
                .expect(Scalar::host(Host::AbortSignal), "AbortSignal")?;
            return Ok((
                Scalar::error(),
                format!("self::{ABORT}::abort_error({signal})"),
            ));
        }
        if let Some(function) = name.strip_prefix("console.") {
            return self.console(function, args, scope);
        }
        if name.starts_with("views.") {
            return self.views_expression(name, args, scope, propagate);
        }
        let Some(op) = op(name) else {
            return invalid(format!("unknown host operation {name}"));
        };
        if op.params.len() != args.len() {
            return invalid(format!(
                "host operation {name} takes {} arguments",
                op.params.len()
            ));
        }
        self.host_module(op.module)?;
        if let Some(fragment) = op.fragment {
            self.require_helpers(&[fragment]);
            match fragment {
                // A word segmenter runs ICU4C's rules and dictionaries.
                "host_segmenter"
                    if self
                        .icu
                        .segmenters
                        .iter()
                        .any(|spec| spec.starts_with("word|")) =>
                {
                    self.require_helpers(&["host_word_segmenter"]);
                }
                "host_legacy_table_text" => {
                    self.require_helpers(&["host_legacy_text", "host_table_text"]);
                }
                "host_subtle_gen" | "host_subtle_asym" => self.require_helpers(&["host_subtle"]),
                // A JSON Web Key of an EC, Ed25519, X25519 or RSA key uses their runtime.
                "host_subtle_jwk" => self.require_helpers(&["host_subtle", "host_subtle_asym"]),
                // The callback forms of node:zlib decompress, then call back.
                "host_zlib_inflate_callback" => {
                    self.require_helpers(&["host_zlib_inflate", "host_zlib_callback"]);
                }
                // The case runtime maps text with the program's own text runtime.
                "host_case" => {
                    if self.text_module() != "__tsr_text_ops" {
                        return invalid(
                            "locale case mapping needs the text runtime under its own name",
                        );
                    }
                    self.require_helpers(&["change_case", "text_vec"]);
                }
                "host_zlib_inflater" => self.require_helpers(&["host_zlib_inflate"]),
                "host_proc_cpu" | "host_proc_resources" => {
                    self.require_helpers(&["host_proc_usage", "host_proc_ticks"]);
                }
                "host_proc_uptime" => self.require_helpers(&["host_proc_ticks"]),
                "host_proc_title" => self.require_helpers(&["host_proc_paths"]),
                "host_zlib_compress_callback" => {
                    self.require_helpers(&["host_zlib_deflate", "host_zlib_callback"]);
                }
                "host_zlib_deflater" => self.require_helpers(&["host_zlib_deflate"]),
                "host_brotli_callback" => {
                    self.require_helpers(&["host_brotli", "host_zlib_callback"])
                }
                "host_brotli_compress_callback" => {
                    self.require_helpers(&["host_brotli_encode", "host_zlib_callback"])
                }
                "host_brotli_encoder" => self.require_helpers(&["host_brotli_encode"]),
                "host_zstd_callback" => self.require_helpers(&["host_zstd", "host_zlib_callback"]),
                "host_brotli_decoder" => self.require_helpers(&["host_brotli"]),
                "host_zlib_handle" => {
                    self.require_helpers(&["host_zlib_inflate", "host_zlib_deflate"]);
                }
                "host_brotli_handle" => {
                    self.require_helpers(&["host_brotli", "host_brotli_encode"]);
                }
                "host_zstd_handle" => self.require_helpers(&["host_zstd"]),
                // Entries sort with the runtime of `Array.prototype.sort`.
                "host_performance_entries" => {
                    self.require_helpers(&["array_timsort"]);
                    if self.array_module() != "__tsr_array_ops" {
                        return invalid("module binding conflicts with the array runtime");
                    }
                }
                // Wrapping exports and imports in any format, and RSA-OAEP wraps.
                "host_subtle_wrap" => {
                    self.require_helpers(&["host_subtle", "host_subtle_asym", "host_subtle_jwk"])
                }
                _ => {}
            }
        }
        let result = match op.returns {
            Returns::Type(ty) => ty(),
            Returns::Argument(index) => {
                let ty = self.expression_type(&args[index], scope)?;
                if name == "getRandomValues"
                    && !matches!(
                        ty.typed(),
                        Some(
                            Typed::I8
                                | Typed::U8
                                | Typed::U8Clamped
                                | Typed::I16
                                | Typed::U16
                                | Typed::I32
                                | Typed::U32
                                | Typed::I64
                                | Typed::U64
                                | Typed::F16
                                | Typed::F32
                                | Typed::F64
                        )
                    )
                {
                    return invalid("getRandomValues fills a typed array");
                }
                ty
            }
        };
        // A float array: Node.js throws a TypeMismatchError (after evaluating the array).
        let function = if name == "getRandomValues" && float_array(result) {
            "reject_random_array"
        } else {
            op.function
        };
        let mut rendered = Vec::new();
        for (index, (param, arg)) in op.params.iter().zip(args).enumerate() {
            let param = match (op.returns, param) {
                // The typed array `getRandomValues` fills: whichever integer kind it is.
                (Returns::Argument(at), Param::Value(_)) if at == index => {
                    rendered.push(
                        self.owned_value(arg, scope)?
                            .expect(result, "host argument")?,
                    );
                    continue;
                }
                _ => *param,
            };
            rendered.push(self.host_argument(param, arg, scope)?);
        }
        let path = format!("self::{}::{function}", op.module);
        // A unit value (`Crypto`) is the value itself; anything else is called, with or without
        // arguments.
        let call = if function.starts_with(|c: char| c.is_ascii_uppercase()) && op.params.is_empty()
        {
            path
        } else {
            format!("{path}({})", rendered.join(", "))
        };
        Ok((
            result,
            if op.throws && propagate {
                self.must_propagate(&call)?
            } else {
                call
            },
        ))
    }

    /// The console runtime (`util.inspect` and `util.format`) and the helpers it calls: the
    /// program's own number and JSON conversions.
    pub(super) fn require_console(&self) -> Result<()> {
        self.host_module(CONSOLE)?;
        let text = self.text_module().to_owned();
        let int = self.int_module().to_owned();
        if text != "__tsr_text_ops" || int != "__tsr_int_ops" {
            return invalid(
                "console output needs the text and number runtimes under their own names",
            );
        }
        self.require_helpers(&[
            "to_number",
            "parse_int",
            "parse_float",
            "text_space",
            "text_vec",
            "json_quote",
            "number_text",
        ]);
        Ok(())
    }

    /// Preserve primitive argument types for the console formatter. Spreads
    /// snapshot their elements before subsequent arguments can change them.
    fn console(&self, function: &str, args: &[Expr], scope: &Scopes) -> Result<(Scalar, String)> {
        match function {
            "group_end" if !args.is_empty() => {
                return invalid("console.groupEnd takes no arguments");
            }
            "dir" | "inspect" if args.len() > 1 => {
                return invalid(format!("console.{function} takes at most one argument"));
            }
            "dir_with" | "inspect_with" if args.len() != 9 => {
                return invalid(format!(
                    "console.{function} takes a value and eight options"
                ));
            }
            "log" | "error" | "assert" | "assert_spread" | "dir" | "group" | "group_end"
            | "count" | "count_reset" | "time" | "time_end" | "format" | "inspect" | "dir_with"
            | "inspect_with" | "table" => {}
            _ => return invalid(format!("unknown console function {function}")),
        }
        let (condition, args) = if function == "assert" {
            let Some((test, rest)) = args.split_first() else {
                return invalid("console.assert needs a condition");
            };
            let test = self
                .expression(test, scope)?
                .expect(Scalar::Bool, "console.assert condition")?;
            (format!("{test}, "), rest)
        } else {
            (String::new(), args)
        };
        self.require_console()?;
        if matches!(function, "count" | "count_reset" | "time" | "time_end") {
            let Some([label]) = args.get(..) else {
                return invalid(format!("console.{function} needs a label"));
            };
            let label = self
                .expression(label, scope)?
                .expect(Scalar::Text, "console label")?;
            return Ok((
                Scalar::Void,
                format!("self::{CONSOLE}::{function}(&({label}))"),
            ));
        }
        // `console.table(data, properties)`: the value, then the columns when given.
        let (args, columns) = match args {
            [data, columns] if function == "table" => {
                let view = self.array_view(columns, scope)?;
                (::core::slice::from_ref(data), Some(format!("Some({view})")))
            }
            _ => (args, None),
        };
        // `util.inspect(value, options)` and `console.dir(value, options)`: the options in
        // `Options`'s order (depth, compact, compact: true, breakLength, sorted, showHidden,
        // maxArrayLength, maxStringLength).
        let (args, options) = if matches!(function, "dir_with" | "inspect_with") {
            let (value, rest) = args.split_at(1);
            let mut fields = Vec::new();
            for ((name, ty), option) in [
                ("depth", Scalar::F64),
                ("compact", Scalar::F64),
                ("compact_all", Scalar::Bool),
                ("break_length", Scalar::F64),
                ("sorted", Scalar::Bool),
                ("show_hidden", Scalar::Bool),
                ("max_array_length", Scalar::F64),
                ("max_string_length", Scalar::F64),
            ]
            .into_iter()
            .zip(rest)
            {
                let value = self
                    .expression(option, scope)?
                    .expect(ty, "inspect option")?;
                fields.push(format!("{name}: {value}"));
            }
            (
                value,
                Some(format!(
                    "self::{CONSOLE}::Options {{ {} }}",
                    fields.join(", ")
                )),
            )
        } else {
            (args, None)
        };
        let mut values = Vec::new();
        let mut spread = false;
        for arg in args {
            if let Expr::Inspect { value, shape } = arg {
                values.push((false, self.inspect_argument(value, shape, scope)?));
                continue;
            }
            let ty = self.expression_type(arg, scope)?;
            if let Some(item) = self.console_typed(ty, arg, scope)? {
                values.push((false, item));
                continue;
            }
            let element = ty.element();
            if matches!(function, "dir" | "inspect") && element.is_some() {
                return invalid(format!("console.{function} does not take a spread"));
            }
            let nullable = ty.defined().and_then(Scalar::defined);
            let scalar = element.or(nullable).unwrap_or(ty);
            let wrap = console_wrapper(scalar)?;
            let item = if let Some(element) = element {
                spread = true;
                let view = self.array_view(arg, scope)?;
                let copy = if element == Scalar::Text || element.union_members().is_some() {
                    "cloned"
                } else {
                    "copied"
                };
                format!("({view}).iter().{copy}().map({wrap})")
            } else {
                let rust = self.owned_value(arg, scope)?.rust;
                if nullable.is_some() {
                    format!("self::{CONSOLE}::nullable({rust}, {wrap})")
                } else if scalar.union_members().is_some() || scalar == Scalar::symbol() {
                    format!("self::{CONSOLE}::argument({rust}, {wrap})")
                } else {
                    format!("{wrap}({rust})")
                }
            };
            values.push((element.is_some(), item));
        }
        if let Some(options) = options {
            let Some((_, value)) = values.pop() else {
                return invalid(format!("console.{function} takes a value"));
            };
            let (result, function) = if function == "inspect_with" {
                (Scalar::Text, "inspected_with")
            } else {
                (Scalar::Void, function)
            };
            return Ok((
                result,
                format!(
                    "{{ let __tsr_inspected = {value}; self::{CONSOLE}::{function}(&__tsr_inspected, {options}) }}"
                ),
            ));
        }
        if function == "table" {
            let Some((_, data)) = values.pop() else {
                return invalid("console.table takes data");
            };
            self.require_helpers(&["host_console_widths"]);
            let columns =
                columns.unwrap_or_else(|| String::from("None::<&[::std::vec::Vec<u16>]>"));
            return Ok((
                Scalar::Void,
                format!("self::{CONSOLE}::table(&{data}, {columns})"),
            ));
        }
        let arguments = if spread {
            let list = self.fresh_local_name("__tsr_console", scope);
            let mut block = format!("{{ let mut {list} = ::std::vec::Vec::new(); ");
            for (many, value) in values {
                let op = if many { "extend" } else { "push" };
                block.push_str(&format!("{list}.{op}({value}); "));
            }
            format!("&{block}{list} }}")
        } else {
            let items = values
                .into_iter()
                .map(|(_, value)| value)
                .collect::<Vec<_>>();
            format!("&[{}]", items.join(", "))
        };
        // `util.format` and `util.inspect`: the text the console would write.
        let (result, function) = match function {
            "format" => (Scalar::Text, "format_text"),
            "inspect" => (Scalar::Text, "inspected"),
            _ => (Scalar::Void, function),
        };
        Ok((
            result,
            format!("self::{CONSOLE}::{function}({condition}{arguments})"),
        ))
    }

    /// A typed array console argument, shown as `util.inspect` shows it, or `None` for another
    /// value.
    fn console_typed(&self, ty: Scalar, arg: &Expr, scope: &Scopes) -> Result<Option<String>> {
        let kind = match ty.typed() {
            Some(Typed::View) => return Ok(None),
            Some(kind) => kind,
            None if ty == Scalar::Bytes => Typed::U8,
            None => return Ok(None),
        };
        let name = match kind {
            Typed::U8 | Typed::View => "Uint8Array",
            Typed::U8Clamped => "Uint8ClampedArray",
            Typed::I8 => "Int8Array",
            Typed::U16 => "Uint16Array",
            Typed::I16 => "Int16Array",
            Typed::U32 => "Uint32Array",
            Typed::I32 => "Int32Array",
            Typed::F16 => "Float16Array",
            Typed::F32 => "Float32Array",
            Typed::F64 => "Float64Array",
            Typed::I64 => "BigInt64Array",
            Typed::U64 => "BigUint64Array",
        };
        let view = if ty == Scalar::Bytes {
            self.expression(arg, scope)?
                .expect(Scalar::Bytes, "typed array")?
        } else {
            self.array_view(arg, scope)?
        };
        let items = match kind {
            Typed::I64 | Typed::U64 => {
                let from = if kind == Typed::I64 {
                    "from_i64"
                } else {
                    "from_u64"
                };
                format!(
                    "self::{CONSOLE}::bigints(({view}).iter().map(|&value| self::__tsr_bigint::to_text(&self::__tsr_bigint::BigInt::{from}(value), 10.0)))"
                )
            }
            Typed::F64 => format!("self::{CONSOLE}::numbers(({view}).iter().copied())"),
            _ => format!(
                "self::{CONSOLE}::numbers(({view}).iter().map(|&value| ::core::primitive::f64::from(value)))"
            ),
        };
        Ok(Some(format!("self::{CONSOLE}::typed({name:?}, {items})")))
    }

    /// Whether `structuredClone` copies a value of the type exactly (see `clonable`).
    pub(super) fn clonable_value(&self, ty: Scalar) -> bool {
        let records = |name: &str| {
            self.records
                .get(name)
                .map(|fields| fields.iter().map(|(field, _)| field.ty).collect())
        };
        clonable(ty, &records, 0)
    }

    /// `structuredClone(value)` of a clonable value: an owned copy (values never share).
    pub(super) fn structured_clone(
        &self,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<(Scalar, String)> {
        let [value] = args else {
            return invalid("structuredClone takes one value");
        };
        let ty = self.expression_type(value, scope)?;
        if ty == Scalar::date() {
            let rendered = self.expression(value, scope)?.rust;
            return Ok((ty, format!("({rendered}).copy()")));
        }
        if ty == Scalar::regexp() {
            let rendered = self.expression(value, scope)?.rust;
            return Ok((ty, format!("({rendered}).copy()")));
        }
        if ty == Scalar::host(Host::Blob) {
            self.host_module(BLOB)?;
            let rendered = self.expression(value, scope)?.rust;
            return Ok((ty, format!("self::{BLOB}::clone_blob(&({rendered}))")));
        }
        if ty.defined() == Some(Scalar::date()) {
            let rendered = self.expression(value, scope)?.rust;
            return Ok((
                ty,
                format!("({rendered}).as_ref().map(|__tsr_d| __tsr_d.copy())"),
            ));
        }
        if !self.clonable_value(ty) {
            // (Dates inside it: each is copied once.)
            if self.holds_handle(ty, 0)? {
                return self.clone_call(crate::ir::WeakOp::Clone, args, &[], scope);
            }
            return invalid(format!("structuredClone cannot copy {ty}"));
        }
        if let Some((place, ty)) = self.place(value, scope)? {
            // A borrowed parameter is already a reference, as is a narrowed optional place
            // (`x.as_ref().expect(..)`).
            let borrowed = matches!(value, Expr::Unwrap { .. })
                || matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
            let reference = if borrowed { place } else { format!("&{place}") };
            return Ok((ty, format!("::std::borrow::ToOwned::to_owned({reference})")));
        }
        let value = self.expression(value, scope)?;
        Ok((value.ty, value.rust))
    }

    /// `crypto.getRandomValues` of a typed array of type `ty` held in a field or a shared
    /// handle (`Mutation::RandomFill`): the rendered crypto argument and the function filling a
    /// `&mut [T]` after it.
    pub(super) fn random_fill(
        &self,
        object: &Expr,
        ty: Scalar,
        scope: &Scopes,
    ) -> Result<(String, String)> {
        self.host_module(CRYPTO)?;
        self.require_helpers(&["host_random"]);
        let function = match ty.typed() {
            Some(Typed::F16 | Typed::F32 | Typed::F64) => "reject_random_values",
            Some(
                Typed::I8
                | Typed::U8
                | Typed::U8Clamped
                | Typed::I16
                | Typed::U16
                | Typed::I32
                | Typed::U32
                | Typed::I64
                | Typed::U64,
            ) => "get_random_values",
            _ => return invalid("getRandomValues fills a typed array"),
        };
        let object = self.host_argument(Value(crypto), object, scope)?;
        Ok((object, format!("self::{CRYPTO}::{function}")))
    }

    /// `Stmt::HostUpdate`: an operation changing the typed array in the local `name`.
    pub(super) fn host_update(
        &self,
        name: &str,
        op: &str,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<String> {
        let Some((_, module, function, params)) = UPDATES.iter().find(|(known, ..)| *known == op)
        else {
            return invalid(format!("unknown in-place host operation {op}"));
        };
        if params.len() != args.len() {
            return invalid(format!(
                "host operation {op} takes {} arguments",
                params.len()
            ));
        }
        self.host_module(module)?;
        self.require_helpers(&["host_random"]);
        let (emitted, ty) = self.mutable_sequence(name, scope, op)?;
        // A float array: Node.js throws a TypeMismatchError.
        let function = if float_array(ty) {
            "reject_random_values"
        } else {
            function
        };
        if !float_array(ty)
            && !matches!(
                ty.typed(),
                Some(
                    Typed::I8
                        | Typed::U8
                        | Typed::U8Clamped
                        | Typed::I16
                        | Typed::U16
                        | Typed::I32
                        | Typed::U32
                        | Typed::I64
                        | Typed::U64
                )
            )
        {
            return invalid("getRandomValues fills an integer typed array");
        }
        let mut rendered = Vec::new();
        for (param, arg) in params.iter().zip(args) {
            rendered.push(self.host_argument(*param, arg, scope)?);
        }
        rendered.push(format!("&mut {emitted}[..]"));
        let call = format!("self::{module}::{function}({})", rendered.join(", "));
        Ok(format!("{};", self.must_propagate(&call)?))
    }

    /// The runtime modules the output uses, and the crates they need (sorted `Cargo.toml`
    /// dependency lines).
    pub(super) fn host_runtimes(&self) -> (String, Vec<&'static str>) {
        let enabled = self.helper_fragments.borrow();
        let mut out = String::new();
        let mut crates = Vec::new();
        // Uncaught thrown data prints with the console's `util.inspect`.
        let used = |module: &str| {
            self.output.borrow().contains(&format!("self::{module}::"))
                || module == CONSOLE && self.data_reasons
        };
        let needed = |module: &str| {
            used(module)
                || MODULE_NEEDS
                    .iter()
                    .any(|(user, needs)| needs.contains(&module) && used(user))
        };
        for (module, source, fragments) in MODULES {
            if !needed(module) {
                continue;
            }
            if *module == LOCALE_TABLES {
                out.push_str(&locale_tables(self.locale_tables));
                continue;
            }
            if *module == LOCALE_TEXTS {
                out.push_str(&locale_texts(self.locale_texts));
                continue;
            }
            out.push('\n');
            super::emit_helper(&mut out, source, &enabled, module, module);
            if *module == ICU {
                out.push_str(&icu_data(self.icu));
            }
            for (fragment, needs) in *fragments {
                if fragment.is_none_or(|fragment| enabled.contains(fragment)) {
                    crates.extend_from_slice(needs);
                }
            }
        }
        crates.sort_unstable();
        crates.dedup();
        (out, crates)
    }
}
