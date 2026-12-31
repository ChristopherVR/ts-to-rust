---
title: Host APIs
---

# Host APIs


Host APIs are the parts of a JavaScript runtime that ECMAScript does not define: `atob`, `structuredClone`, Web Crypto and the like. The compiler implements them in a **host platform layer**: each API is a runtime module under `native/src/host/`, built on a widely used, vetted Rust crate where one is needed, embedded in the generated module only when the program uses it, and tested against Node.js byte for byte (known test vectors plus randomized cross-checks; see `test/host-apis.test.mjs`).

Packages are not part of this layer: they are compiled from source (see [Modules and packages](../modules/index.md)).

A built-in module can be imported by name (`import { readFileSync } from 'node:fs'`) or whole, by default, namespace or `import x = require` (`import * as fs from 'node:fs'`, `import os from 'os'`, `import { promises as fsp } from 'node:fs'`, `fs.promises`): a module imported whole is only used for its members, as if each were imported by name. `node:process` is imported whole (`import process from 'node:process'`, the global `process`). Using the module object itself as a value (passing it on, or reading a function of it without calling it) fails at conversion.

## How it works

A host module is imported by name, or as a namespace or default (`import fs from 'node:fs'`, `import * as os from 'os'`) whose binding is used only to read members (`fs.readFileSync(...)`, the type `fs.Stats`; `src/host-namespaces.mjs` rewrites those to named imports); one used as a value is refused.

`src/host.mjs` recognizes each supported form by the standard library declaration the type checker resolves it to (not by name alone), and lowers it to a `host` operation of the IR. The emitter (`native/src/emitter/host.rs`) calls the operation's runtime function and embeds the runtime fragment it needs. Each fragment names the crates it needs, at exact versions; the generated module lists them in its header and the command line writes them to `<output>.deps.toml` (see [Generated code](../generated-code.md#cargo-dependencies)). A program that uses no host API, or only std-only ones, needs no crate.

| Runtime | Provides | Crates |
|---|---|---|
| `__tsr_host_base64` | `atob`, `btoa` | none (std) |
| `__tsr_host_uri` | `encodeURIComponent`, `encodeURI`, `decodeURIComponent`, `decodeURI` | none (std) |
| `__tsr_host_encoding` | `TextDecoder` for labels computed at run time, the single-byte encodings, and Shift_JIS, EUC-JP, Big5 and EUC-KR with tables derived from Node.js | none (std); `encoding_rs = "=0.8.35"` for GBK and gb18030 |
| `__tsr_host_intl` | `Intl.NumberFormat`, `Number.prototype.toLocaleString`, `Intl.PluralRules` and `Intl.RelativeTimeFormat` (see [Numbers](numbers.md#locale-formatting)) | none (std) |
| `__tsr_host_time` | `performance.now()`, `performance.mark` and `performance.measure` and their entries | none (std) |
| `__tsr_host_abort` | `AbortController`, `AbortSignal` | none (std) |
| `__tsr_host_fs` | `node:fs`, `node:fs/promises` | none (std); `js-sys = "=0.3.107"` and `wasm-bindgen = "=0.2.130"` on `wasm32`, where Node.js's own `node:fs` does the I/O |
| `__tsr_host_os` | `node:os` | none (std) |
| `__tsr_host_child_process` | `node:child_process` (`execFileSync`, `spawnSync`) | none (std) |
| `__tsr_host_node_crypto` | `node:crypto` hashes, HMACs, `pbkdf2Sync`, `hkdfSync`, `randomBytes`, `randomInt`, `randomFillSync`, `randomUUID`, `timingSafeEqual` (see [`node:crypto`](#node-js-crypto-nodecrypto)) | `md-5 = "=0.10.6"`, `sha1 = "=0.10.7"`, `sha2 = "=0.10.9"`, `sha3 = "=0.10.8"`, `ripemd = "=0.1.3"`, `hmac = "=0.12.1"` for hashes; `getrandom = "=0.3.4"` for random values on targets other than `wasm32`, `wasm-bindgen = "=0.2.130"` on `wasm32` (the host's `crypto.getRandomValues`) |
| `__tsr_host_zlib` | `node:zlib` compression, decompression and `crc32` (see [`node:zlib`](#node-js-zlib-nodezlib)); compression is the runtime's own port of Node.js's zlib and Brotli | `flate2 = "=1.1.9"` (feature `zlib-rs`) and `zlib-rs = "=0.6.9"` for zlib, raw deflate and gzip; `brotli-decompressor = "=6.4.2"`, `alloc-no-stdlib = "=3.0.0"` and `alloc-stdlib = "=0.3.0"` for Brotli (Brotli compression needs only `brotli-decompressor`, for its static dictionary); `zstd-safe = "=7.2.4"` (features `std`, `experimental`, `zstdmt`, `no_asm`) and `zstd-sys = "=2.0.16"` for Zstandard on targets other than `wasm32` (zstd is C, so these need a C compiler), `js-sys = "=0.3.107"` and `wasm-bindgen = "=0.2.130"` on `wasm32`, where Node.js's own `node:zlib` does the work |
| `__tsr_host_console` | Console output, inspection of primitives, groups and assertions | none (std) |
| `__tsr_host_path` | `node:path` | none (std) |
| `__tsr_host_process` | `process` | none (std) |
| `__tsr_host_procinfo` | [process information](#process-information) | `cap = "=0.1.2"` (feature `stats`) for the heap of `process.memoryUsage`, `memory-stats = "=1.2.0"` for `rss`; `nix = "=0.31.4"` (features `process`, `resource`) on Unix and `winsafe = "=0.0.29"` (features `kernel`, `psapi`) and `console = "=0.16.8"` on Windows for processor times, `uptime`, `ppid` and `title` |
| `__tsr_host_stdio` | `process.stdout` and `process.stderr` writes, `isTTY`, `columns` and `rows` | none (std); `terminal_size = "=0.4.4"` for `columns` and `rows` on targets other than `wasm32` |
| `__tsr_host_stdin` | [`process.stdin`](#standard-input) | none (std) |
| `__tsr_host_signals` | [signal listeners](#signals) | `signal-hook = "=0.3.18"` on Unix; `tokio = "=1.55.0"` (feature `signal`) on Windows; `terminal_size = "=0.4.4"` for `SIGWINCH` |
| `__tsr_host_localtime` | local time of `Date` (see [Dates](dates.md#local-time)) | `jiff = "=0.2.22"` (features `std`, `tz-system`, `tzdb-bundle-always`), `jiff-tzdb = "=0.1.5"`, `windows-registry = "=0.6.1"` (not wasm32), plus `current_locale = "=0.1.1"` for [strings with time zone names](dates.md#strings-with-time-zone-names) |
| `__tsr_async` (the event loop) | timer ids, `setInterval`, `clearTimeout`, `clearInterval` | none (std) |
| `__tsr_host_buffer` | `new Uint8Array(buffer, offset, length)` of an `ArrayBuffer` result | none (std) |
| `__tsr_host_node_buffer` | Node.js `Buffer` allocation, shared views, encoding and decoding | none (std) |
| `__tsr_host_blob` | In-memory Blob construction, slicing and asynchronous reads | none (std) |
| `__tsr_host_crypto`, random part | `crypto.getRandomValues`, `crypto.randomUUID` | `getrandom = "=0.3.4"` on targets other than `wasm32`; `wasm-bindgen = "=0.2.130"` on `wasm32`, where the host's `crypto.getRandomValues` is the source |
| `__tsr_host_crypto`, subtle part | `crypto.subtle` | `sha1 = "=0.10.7"`, `sha2 = "=0.10.9"`, `sha3 = "=0.10.8"`, `hmac = "=0.12.1"`, `aes = "=0.8.4"`, `cbc = "=0.1.2"` (feature `alloc`) |
| `__tsr_host_crypto`, asymmetric part | ECDSA, ECDH, Ed25519, X25519, RSA-OAEP, RSA-PSS, RSASSA-PKCS1-v1_5, `spki`/`pkcs8` keys | `p256 = "=0.13.2"`, `p384 = "=0.13.1"`, `p521 = "=0.13.3"` (features `ecdh`, `ecdsa`, `pkcs8`, `std`), `ed25519-dalek = "=2.2.0"`, `x25519-dalek = "=2.0.1"` (feature `static_secrets`), `rsa = "=0.9.10"` (features `hazmat`, `std`, `u64_digit`), `pkcs8 = "=0.10.2"`, `spki = "=0.7.3"`, `rand_core = "=0.6.4"`, `getrandom = "=0.3.4"` |
| `__tsr_host_crypto`, JWK part | `importKey('jwk', ...)`, `exportKey('jwk', ...)` | none (uses the asymmetric part and [dynamic values](dynamic-values.md)) |
| (inline) | `structuredClone` | none |
| `__tsr_host_fetch` | `fetch`, `Response`, `Headers` (see [`fetch`](#fetch)) | `ureq = "=3.6.0"` (features `rustls`, `gzip`) on targets other than `wasm32`; `js-sys = "=0.3.107"` and `wasm-bindgen = "=0.2.130"` on `wasm32` |
| `__tsr_host_canvas` | Canvas 2D with `--target browser` (see [Canvas](#canvas)) | `tiny-skia = "=0.12.0"` and `svgtypes = "=0.16.2"` on targets other than `wasm32`; `js-sys = "=0.3.107"` and `wasm-bindgen = "=0.2.130"` on `wasm32` |
| `__tsr_js` | On `wasm32` only: the JavaScript host's clock, `Math.random` seed, console and timers (see [WebAssembly](../generated-code.md#webassembly)) | `wasm-bindgen = "=0.2.130"`, for `wasm32` only |

### Feature detection

The compiled program's host has these APIs, as Node.js does: `typeof globalThis.crypto` is `'object'`, `typeof crypto.getRandomValues` is `'function'`, and `globalThis.crypto?.subtle` and `crypto?.getRandomValues` test true. These fold at compile time, so a detection branch for a missing API is not compiled. `typeof process` is `'object'` (see [`process`](#process)). `typeof fetch`, `typeof Headers` and `typeof Response` are `'function'`. Other non-ECMAScript globals (`document`, `window`, ...) are absent: `typeof document` and `typeof globalThis.document` are `'undefined'` (see [host detection](control-flow.md)), and a use of them fails at conversion. A member of a built-in prototype that the program's lib files do not declare, read through a cast to detect it (`(Uint8Array.prototype as Uint8Array & { toBase64?: () => string }).toBase64`), is `undefined` as in Node.js 24, and so is a `const` initialized with that read: its tests fold, and the fallback branch is compiled. With `--target browser` (see [Canvas](#canvas)), `typeof document` and `typeof window` are `'object'` and `typeof OffscreenCanvas`, `typeof Path2D` and `typeof ImageData` are `'function'`.

### Async operations and the event loop

Async host operations return the compiler's `Promise` and settle on the embedded event loop (see [Async functions and promises](async.md)) when Node.js's do:

- an argument error that Node.js reports before its first `await` (an unknown digest name, an invalid key length, an IV of the wrong length) rejects the returned promise at once;
- the errors Node.js reports one job later (a key without the needed usage or of another algorithm) reject one job later;
- a finished operation (a digest, a ciphertext, a failed decryption) settles in a **host task**, a macrotask as a completion from Node.js's thread pool is.

Host tasks run in the order their operations started (see [Host tasks](async.md#host-tasks)). (In Node.js a completion races a timer that is already due; compiled code always runs timers already due first, then host tasks.) Work that runs on another thread (file and network I/O, see [What fails closed](#what-fails-closed)) queues its completion the same way, so it never runs in the middle of a job. CPU-bound work (digests, ciphers) runs when the operation starts and only its completion is queued, which nothing can observe.

## Base64: `atob` and `btoa`

`atob(text)` is HTML's forgiving-base64 decode: ASCII whitespace (tab, line feed, form feed, carriage return, space) is ignored, `=` padding is optional but must complete the last group when present, and leftover bits are dropped. `btoa(text)` encodes a string of code units up to U+00FF. Both throw Node.js's errors:

- `InvalidCharacterError: Invalid character` for a character outside the alphabet (or above U+00FF for `btoa`), misplaced or excess padding;
- `InvalidCharacterError: The string to be decoded is not correctly encoded.` when one character is left over.

The decision order matches Node.js (simdutf) on 200,000 random inputs. A `catch` can test `error instanceof DOMException` and read the error's `name`, `message` and `code`.

## URI coding

`encodeURIComponent`, `encodeURI`, `decodeURIComponent` and `decodeURI` of strings are ECMAScript's Encode and Decode over UTF-16 code units. `encodeURI` keeps `;/?:@&=+$,#` and `decodeURI` leaves their escapes escaped. A lone surrogate, a `%` without two hexadecimal digits, and escapes that are not one well-formed UTF-8 sequence (a stray continuation byte, an overlong form, a surrogate, a code point above U+10FFFF, a truncated sequence) throw `URIError: URI malformed`, as V8 does; `instanceof URIError` holds. The results match Node.js on randomized inputs built from every edge case.

## `TextDecoder`

Decoders whose label and options are literals are configured at compile time (see [Bytes and binary data](bytes.md#textdecoder)); the host layer adds:

- **Every WHATWG label**, matched as Node.js matches it: exactly, or after lowercasing and trimming ASCII whitespace (`' Latin1\n'` is `windows-1252`). The table is Node.js's own.
- **The single-byte encodings** (`windows-1250` to `windows-1258`, `windows-874`, the `iso-8859-*` family, `koi8-r`, `koi8-u`, `ibm866`, `macintosh`, `x-mac-cyrillic`, `x-user-defined`), decoded by WHATWG's index tables, which Node.js uses too. Note that `latin1`, `ascii` and `iso-8859-1` are all `windows-1252`. A byte the encoding does not map is U+FFFD, or with `fatal` a `TypeError: The encoded data was not valid for encoding <name>`. Node.js caches one fatal decoder for `iso-8859-8` and `iso-8859-8-i`, so its error names whichever of the two was made first in the process; compiled code does the same.
- **Decoders as values**: `new TextDecoder(label, { fatal, ignoreBOM })` with a label computed at run time (`` `windows-${page}` ``) and options that are expressions, stored in locals, fields, maps and returned. An unknown label (or `replacement`, `hz-gb-2312`, `iso-2022-kr`) throws `RangeError: The "<label>" encoding is not supported` at construction; `decoder.decode(bytes)`, `decoder.encoding`, `decoder.fatal` and `decoder.ignoreBOM` read it. Each `new TextDecoder(...)` is its own object: `===` compares identity, as in JavaScript. A decoder with a literal label and literal options (`new TextDecoder('latin1').encoding`) is known at compile time, so its properties are constants.

- **GBK and gb18030** (`gbk`, `gb2312`, `chinese`, `gb18030`, ...), decoded by WHATWG's gb18030 decoder (the `encoding_rs` crate). Node.js decodes them with ICU, whose results match WHATWG's: one-shot and fatal decodes agree on every two-byte input and on hundreds of thousands of random inputs, streamed decodes on random chunkings. A leading U+FEFF is kept, as in Node.js. The decoder is embedded when the label is a literal or its type is a union of literals that names one of them (`label === 'gbk' ? 'gbk' : 'gb18030'`); a decoder made from a label of type `string` that names one panics (`TextDecoder: the gbk encoding is not supported by compiled code`). One streamed case differs in Node.js: when a four-byte sequence's first two or three bytes end one chunk and the next chunk shows the sequence malformed, ICU throws or drops bytes even without `fatal`. Compiled code panics there (`TextDecoder: a malformed gbk sequence split across streamed chunks is not supported by compiled code`) rather than guess. With `fatal`, that case throws the usual `TypeError` in both. A module-level decoder for GBK or gb18030 fails at conversion.

- **Shift_JIS, EUC-JP, Big5 and EUC-KR** (`shift_jis`, `sjis`, `euc-jp`, `big5`, `euc-kr`, `ks_c_5601-1987`, ...). Node.js decodes them with ICU's own converters, whose mapping tables and error handling are not WHATWG's: Big5 `0x88 0x62` is U+F325, not U+00CA U+0304; EUC-KR `0x81` is U+0081 and `0xC9 0xA1` is U+E000 (ICU's EUC-KR has no Windows-949 extension); Shift_JIS `0x80` is U+FFFD. WHATWG's decoders (`encoding_rs`) give another result than Node.js 24 for 2,644 of the 65,536 two-byte Shift_JIS inputs, 14,681 EUC-JP, 7,145 Big5 and 17,267 EUC-KR ones. So the compiler derives a decoding table from its own Node.js when it converts a decoder (`src/legacy-text.mjs`): which bytes start a sequence, what each two-byte (and EUC-JP three-byte) sequence decodes to, which bytes an invalid sequence leaves to decode again, and what an unfinished sequence gives at the end. The decoder follows the table, one-shot, streamed and `fatal` (any U+FFFD is an error, as in Node.js, and a fatal error starts the next chunk afresh). The tests check the table on every two- and three-byte input and the compiled decoder on random inputs and chunkings against Node.js. The label must be a literal or a union of literals (the table is part of the program: 16,000 to 50,000 UTF-16 units). Recompiling with another Node.js picks up its ICU's tables. One streamed case differs in Node.js: when the first bytes of an EUC-JP three-byte sequence (`0x8F`) end one chunk and the next chunk shows the sequence malformed, ICU throws even without `fatal` or decodes bytes twice; compiled code panics there (`TextDecoder: a malformed euc-jp sequence split across streamed chunks is not supported by compiled code`) rather than guess.

- **ISO-2022-JP** (`iso-2022-jp`, `csiso2022jp`). Node.js decodes it with ICU's stateful converter, which differs from WHATWG's decoder (`encoding_rs`) in escape sequences: an escape cut off at the end gives one U+FFFD in ICU but U+FFFD and the bytes in WHATWG's, ICU takes `ESC O` with the byte after it, and it accepts `ESC ( H` and `ESC & @`. The runtime is a port of ICU's converter (version 0 of `ucnv2022.cpp`, with the escape table and state changes it uses) run inside the parts of ICU's `ucnv_toUnicode` that Node.js reaches: the bytes of a rejected escape that ICU decodes again, the end of a streamed escape, and Node.js's output limit, which throws `TypeError [ERR_ENCODING_INVALID_ENCODED_DATA]` even without `fatal` when an escape split across chunks leaves more output than the chunk's room. Its JIS X 0208 table is derived from the compiler's Node.js, like the tables above. The tests compare it with Node.js on every one- and two-byte input, on a hash of every three-byte input that starts with ESC, and on 30,000 random inputs over escape bytes in random chunkings, with and without `fatal`; a model of it in JavaScript matched Node.js on more than a million more. The label must be a literal or a union of literals, as for the four encodings above. A decoder made at run time for one of these five encodings, from a label of type `string`, panics (`TextDecoder: the iso-2022-jp encoding is not supported by compiled code`) rather than decode differently.

### Streaming decode

`decoder.decode(chunk, { stream: true })` returns the text available so far. A chunk can end inside a UTF-8 character, a UTF-16 code unit or a surrogate pair. The decoder retains up to three unfinished bytes, and strips a leading BOM once per stream unless `ignoreBOM` is true. Aliases and calls through a private module-level decoder share this state.

```ts
export function decodePair(first: Uint8Array, last: Uint8Array): string {
  const decoder = new TextDecoder();
  return decoder.decode(first, { stream: true }) + decoder.decode(last);
}
```

The second argument must be an object literal with an optional boolean `stream` expression. Omitting the input or passing `undefined` supplies an empty chunk. Omitting `stream` or setting it to `false` flushes the stream, so `decoder.decode()` finishes a series of chunks. Incomplete input at the end produces U+FFFD or throws a catchable `TypeError` with `fatal: true`. A flush resets the decoder even when it throws. After a fatal error mid-stream, the next chunk continues with Node's recovery behavior and the previous BOM decision.

## Timers and `performance.now()`

`setTimeout(callback, delay, ...args)` and `setInterval(callback, delay, ...args)` return the timer's id (a number; Node.js returns a `Timeout` object, which is truthy and converts to a number the same way) and can be used as values: stored in locals, fields and optional fields. `clearTimeout(id)` and `clearInterval(id)` remove either kind (as in Node.js); an id of `undefined` or of no pending timer does nothing. An interval runs a copy of its callback each time (its captures cannot change, see [Captures](async.md#captures)) and is scheduled again after the callback returns unless the callback cleared it, as Node.js does. Timers wait real time, in Node.js's order (see [Timers](async.md#timers), also for the `--virtual-clock` option).

`performance.now()` is the milliseconds since the program first read it, from the monotonic clock (Node.js counts from the process start), plus, on the virtual clock, the time the event loop's timers skipped: waiting 100 ms on a timer advances it by about 100 ms, as in Node.js. Its value is never folded at compile time.

User timing follows Node.js's performance timeline, on the same clock:

- `performance.mark(name, options?)` and `performance.measure(name, startOrOptions?, endMark?)` return the entry they add: a `PerformanceMark` or `PerformanceMeasure` whose `name`, `entryType`, `startTime`, `duration` and `detail` can be read. Options are an object literal: `{ startTime, detail }` for a mark; `{ start, end, duration, detail }` for a measure, where `start` and `end` are mark names or times. Measures compute their start and duration as Node.js's do: from the latest mark of a name, from 0 without a start, to `performance.now()` without an end.
- `detail` is cloned as a [dynamic value](dynamic-values.md) (primitives, records and arrays of them), as `structuredClone` copies it; without one, or with `undefined` or `null`, it is `null`. A function, class instance, `Date`, `Map` or `Set` as the detail fails at conversion, and an object of the program inside one held by `unknown` or `any` stops the program.
- `getEntries()`, `getEntriesByName(name, type?)` and `getEntriesByType(type)` return the marks and measures sorted by `startTime` as Node.js sorts them (V8's stable sort, also for a `NaN` time), and an unknown type returns none. `clearMarks(name?)` and `clearMeasures(name?)` remove entries; clearing marks also forgets their times.
- Node.js's errors are thrown: a `SyntaxError` `DOMException` for a mark that has not been set (`The "a" performance mark has not been set`), a `TypeError` for a negative time (`-1 is not a valid timestamp`), for conflicting options and for a mark named after one of Node.js's milestones (`nodeStart`, `loopStart`, ...).

Times are not deterministic, so tests compare entries' names, types, order and the relations of their times. Reading a milestone (`performance.measure('x', 'nodeStart')`) fails at conversion when the name is a literal, since its time depends on how Node.js started; a name computed at run time reads the milestones as the start of the program's clock (0, and -1 for `loopStart` and `loopExit`, Node.js's values before its event loop starts). Node.js also records a `resource` entry for each `fetch`, which compiled code does not, so in a program that calls `fetch`, `getEntries()`, `getEntriesByName` without a type and `getEntriesByType` of `'resource'` or of a type computed at run time fail at conversion. Entries are objects of their own: their methods (`toJSON`), the `PerformanceObserver` API and the other `performance` members fail at conversion.

`setImmediate(callback, ...args)` runs the callback in the event loop's check phase: after the current job's microtasks and the timers and host tasks already due, and before the clock moves on, so an immediate set from a timer callback runs before a `setTimeout(..., 0)` set there, as in Node.js. Immediates set while immediates run wait for the next turn. It returns an id that `clearImmediate` takes (`undefined` does nothing). Node.js races an immediate against a timer set from the main script (which runs first depends on how long the process took to start); compiled code always runs the immediate first, one of Node.js's two orders.

A resolve function can be passed directly as a timer or immediate callback (`new Promise<void>(resolve => setTimeout(resolve, ms))`, see [Promises](async.md)). `typeof` of a timer or immediate id is `'object'`, Node.js's `Timeout` and `Immediate` objects, where the id is a call of `setTimeout`, `setInterval` or `setImmediate` or a variable or property that an assignment in its file stores one in; `typeof` of such a variable that may be `undefined` fails at conversion (testing it, as in `if (this.timer)`, works), and arithmetic on ids gives numbers other than Node.js's. A declaration can name the handle's type (`NodeJS.Timeout | null`, `ReturnType<typeof setTimeout>`, `NodeJS.Immediate`), in a local, field or module binding. Passing a handle, or a value holding one, to `console`, `util.format`, `util.inspect`, `String`, `JSON.stringify`, a template string or string `+` fails at conversion: Node.js shows the object (or an id of its own).

Inferred handles and `ReturnType<typeof setTimeout>` expose Node's methods. An explicit `number` annotation keeps the numeric id for cancellation but hides the methods from TypeScript. See [Callback arguments](async.md#callback-arguments) for extra arguments and spreads.

- `ref()` and `unref()` return the same handle. `hasRef()` reports its flag. A timeout or interval keeps that flag after completion or cancellation. An immediate loses its reference on cancellation or just before its callback runs.
- `refresh()` on a timeout or interval restarts its original delay, preserving the handle, reference flag and callback arguments. It can restart a completed timeout. Clearing the timer prevents subsequent refreshes. Immediates have no `refresh()`.

In programs using `refresh()`, the runtime retains timeout callbacks and their captures until cancellation or the end of the event loop run, even if the program drops its last copy of the handle. Handle identity and state are local to that run.

## `AbortController` and `AbortSignal`

`new AbortController()` creates a controller whose `signal` property returns the same shared signal each time. Read `signal.aborted` or call `signal.throwIfAborted()` to check for cancellation. Optional signals support `signal?.aborted`, `signal?.reason` and `signal?.throwIfAborted()`.

`controller.abort(reason?)` and `AbortSignal.abort(reason?)` accept the same reasons as `throw`, including primitives, supported data objects, errors and DOM exceptions. Omitting the reason or passing `undefined` selects Node.js's default `AbortError: This operation was aborted`. An explicit `null` stays `null`. Later calls still evaluate their arguments. The signal keeps the first reason and `throwIfAborted()` throws that value.

`signal.reason` is `undefined` until the signal aborts. Afterward it returns the original value, preserving object identity across reads, `throwIfAborted()`, and signals combined with `AbortSignal.any()`. A local saved before cancellation stays `undefined`. Use `signal.aborted` to test for cancellation because a reason can be falsy. You can narrow a reason with `typeof`, inspect error names and messages, read data properties, or pass it on to another controller.

```ts
export function cancellation(): string {
  const source = new AbortController();
  const combined = AbortSignal.any([source.signal]);
  source.abort();
  const same = combined.reason === source.signal.reason;
  return String(same) + ' ' + String(combined.reason?.name); // "true AbortError"
}
```

`AbortSignal.timeout(ms)` aborts with `TimeoutError: The operation was aborted due to timeout`. Like Node.js's unref'd timer, it does not keep the program running.

`AbortSignal.any(signals)` creates a distinct signal from an array of signals. If any inputs have already aborted, it takes the reason of the first aborted input in array order. Otherwise the first future abort wins, including a timeout. Nested combinations work even when intermediate signals go out of scope. Changing the input array later has no effect. `AbortSignal.any([])` never aborts.

`signal.addEventListener('abort', listener, options?)` and `signal.removeEventListener('abort', listener)` (also through `signal?.`) take a function of no arguments: an arrow, or a local closure or function value, which the signal holds. As in the DOM, a function is added once, `{ once: true }` removes it when it runs, removal matches the same function value, and listeners run in the order they were added, after the signal has aborted (`signal.aborted` is true), the source's before those of an `AbortSignal.any` signal that depends on it. A listener added later, or removed while others run, does not run. An error a listener throws is reported as uncaught. Other event types and capture listeners fail at conversion.

`signal.onabort = listener` sets the signal's handler, a function of no arguments, and `signal.onabort = null` clears it. As in Node.js, the handler takes its place among the listeners when it is first set (even to `null`) and keeps that place when it is replaced or cleared later. Reading `onabort`, and compound assignments to it, fail at conversion.

## `DOMException`

`new DOMException(message?, name?)` accepts a string message and an optional string name (literal or runtime). The defaults are an empty message and `"Error"`. You can store the exception in a local, throw it, reject a promise with it or use it as an abort reason. A reference to the same exception keeps its identity.

Use `instanceof DOMException` to narrow a caught value, rejection reason or abort reason before reading `name`, `message` or the legacy numeric `code`. This also works for DOM exceptions created by base64 conversion, Web Crypto and cancellation. A DOM exception is an `Error` in Node.js. A name such as `"SyntaxError"` gives it code 12 and leaves `instanceof SyntaxError` false. Unrecognized names give code 0.

```ts
export function decode(text: string): string {
  try {
    return atob(text);
  } catch (error) {
    if (error instanceof DOMException) return error.name + ' (' + error.code + ')';
    throw error;
  }
}
```

## Blob

Use the global `Blob` constructor or import it by name from `node:buffer` or `buffer`. An in-memory Blob snapshots its parts after all constructor arguments have been evaluated.

```ts
export async function read(): Promise<string> {
  const bytes = new Uint8Array([65, 66]);
  const blob = new Blob([bytes, 'C'], { type: 'Text/Plain' });
  bytes[0] = 90;
  return blob.type + ' ' + await blob.slice(1).text(); // text/plain BC
}
```

- `new Blob(parts?, options?)` accepts strings, numeric typed arrays, DataViews, ArrayBuffers, Buffers and other Blobs. A literal list may combine these forms. Arrays and spreads also work where the compiler can represent the element type.
- Int8, Uint8, Uint8Clamped, Int16, Uint16, Int32, Uint32, Float16, Float32, Float64, BigInt64 and BigUint64 arrays (also views of a [shared `ArrayBuffer`](bytes.md#shared-arraybuffers)) contribute their visible bytes in the target machine's native byte order. Float16 values occupy two bytes each. Include `esnext.float16` in the TypeScript libraries for `Float16Array`.
- An inline `subarray(start, end)` or a local `const` window used only as a direct Blob part preserves its element bounds. The constructor sees writes to the underlying array made before the snapshot, including those made by the options expression.
- A DataView contributes only its visible bytes, starting at its byte offset. The DataView constructor validates its bounds before the following arguments run. The Blob copies the bytes after evaluating those arguments. A local DataView window used only as a direct Blob part permits writes to the backing bytes after its last snapshot, outside loops and closures.
- Pass options as an object literal. Strings encode as UTF-8 with replacement for lone surrogates. The default `endings: 'transparent'` preserves line endings. `'native'` normalizes LF and CRLF to the platform convention. An invalid endings string throws a catchable TypeError.
- `size` counts bytes. `type` lowercases printable ASCII and becomes empty for a value containing other characters. `slice(start?, end?, contentType?)` selects bytes, accepts negative offsets from the end and defaults to an empty media type.
- `text()` decodes UTF-8 with replacement and consumes an initial UTF-8 BOM. `arrayBuffer()` and `bytes()` return promises for independent copies. A direct `await blob.bytes()` gives a mutable copy. Keep a reused promise's result read-only because multiple consumers can observe it.

- `stream()` gives a byte stream of the [streams runtime](#streams) (BYOB readers, `tee()` and `pipeThrough` included) with Node's chunks: one per part of the Blob, each a turn of the event loop apart, as Node's reader visits them. Its chunk type is `Uint8Array`; a stream annotated `ReadableStream<Uint8Array<ArrayBuffer>>` does not take it.

File-backed sources are unsupported.

## Node.js Buffer

Use the global `Buffer` or a named import from `node:buffer` or `buffer`. A Buffer owns a view into shared storage. `slice` and `subarray` create new views, so writing a byte through one view changes the others. `Buffer.from(buffer)`, `new Uint8Array(buffer)` and `Uint8Array.from(buffer)` copy the visible bytes.

```ts
import { Buffer } from 'node:buffer';

export function edit(): string {
  const bytes = Buffer.from('abc');
  const copy = Buffer.from(bytes);
  const view = bytes.slice(1);
  view[0] = 90;
  return bytes.toString() + '/' + copy.toString(); // aZc/abc
}
```

- `Buffer.alloc(size, fill?, encoding?)` zeroes the bytes or repeats a number, string, Buffer or Uint8Array. The fill argument can be an optional union of these types.
- `buf.fill(value, offset?, end?, encoding?)` repeats the same patterns in the visible range and returns the original view. A string can also use `fill(text, encoding)` or `fill(text, offset, encoding)`. An empty string fills with zeroes. An empty byte pattern throws a `TypeError` for a nonempty range. Overlapping Buffer patterns use the bytes captured after all arguments run and before the first write.
- `Buffer.concat(list, totalLength?)` accepts Buffers and Uint8Arrays in the same list, including array spreads. Each view contributes only its visible bytes. For example, `Buffer.concat([Buffer.from('ab').slice(1), Uint8Array.of(99)]).toString()` returns `'bc'`. The copy happens after all arguments run, so changes to the inputs during argument evaluation are visible. Later writes leave the result unchanged.
- Omitting `totalLength` or passing `undefined` uses the sum of the input lengths. A shorter length truncates the result and a longer one adds zeroes. An empty list always gives an empty Buffer.
- `Buffer.from` accepts a string with optional encoding, a number array, a numeric typed array or another Buffer. Typed arrays, including `Uint8ClampedArray` and inline numeric subarrays, contribute one byte per visible element. For example, `Buffer.from(new Uint16Array([258, 511]))` contains 2 and 255. The copy happens after argument evaluation, including any writes made by an ignored encoding expression.
- `Buffer.copyBytesFrom(view, offset?, length?)` copies the native bytes of a numeric typed array or Buffer. Both bounds count elements, so `Buffer.copyBytesFrom(new Uint16Array(3), 1, 2)` produces four bytes. Empty views skip bounds validation. An offset at or beyond the end returns an empty Buffer before validating the length. Writes to the original after the copy leave the new Buffer unchanged.
- `Buffer.copyBytesFrom` also accepts unions such as `Buffer | Uint8Array | Uint16Array | Float32Array`. Each call uses the element width of the selected view.
- `toString(encoding?, start?, end?)`, `Buffer.byteLength` and `Buffer.isEncoding` support UTF-8, UTF-16LE, Latin-1, ASCII, hex, base64, base64url and Node's encoding aliases.
- `buf.write(text, offset?, length?, encoding?)` writes into the visible view and returns the number of bytes written. You can pass the encoding in place of either numeric argument. Writes stop at the end of the view, before an incomplete UTF-8 character or UTF-16LE code unit. For example, `Buffer.alloc(3).write('A🙂')` writes only the byte for `A` and returns 1. Invalid offsets, lengths and encodings throw before the write.
- `Buffer.byteLength(value, encoding?)` counts encoded bytes for strings and visible bytes for Buffers, ArrayBuffers, supported numeric typed arrays and DataViews. For example, `Buffer.byteLength(new Uint16Array(3))` returns 6. Binary inputs ignore the encoding after evaluating the argument.
- Read `length`, `byteLength` and indexed bytes. An out-of-range read yields `undefined`. An out-of-range assignment has no effect. `Buffer.isBuffer` distinguishes Buffers from ordinary Uint8Arrays, including in unions. It evaluates an optional or nullable Buffer input once and returns `false` for `null` and `undefined`.
- Indexed assignments, arithmetic and bitwise compound assignments, and prefix and postfix updates work in statements and expressions. The view and index are evaluated once. The old byte is read before the right side runs, even if that code changes an overlapping view. The assignment result is the number before byte conversion. For example, incrementing 255 with `++buf[0]!` returns 256 and stores 0. Logical assignments (`??=`, `||=`, `&&=`) skip the right side when no write is needed.
- `at(index)` counts negative indexes from the end of the view. `join(separator?)` formats visible bytes as decimal numbers with a comma by default.
- `Buffer.compare(left, right)` and `buf.compare(target, targetStart?, targetEnd?, sourceStart?, sourceEnd?)` compare unsigned bytes in order and return -1, 0 or 1. End offsets are exclusive. A start past the end selects an empty range. Invalid offsets throw a catchable `RangeError`. `buf.equals(other)` checks byte equality. All three accept Buffers and Uint8Arrays, including unions of the two.
- `buf.copy(target, targetStart?, sourceStart?, sourceEnd?)` returns the number of bytes copied. It clips to the available space and preserves the original bytes when Buffer views overlap. The target can also be a stable writable Uint8Array local, parameter or subarray of one. A Uint8Array stored in an object field is unsupported as a destination. Fractional positions round down, non-finite positions become zero and invalid ranges throw a catchable `RangeError` before the copy.
- `reverse()`, numeric `sort()`, `copyWithin(target, start, end?)`, `swap16()`, `swap32()` and `swap64()` change the visible bytes and return the same Buffer. Swapping a view whose length is not a multiple of the word size throws a catchable `RangeError` before any bytes change. A custom Buffer sort comparator is unsupported.
- `indexOf`, `lastIndexOf` and `includes` search the visible bytes for a string, a number converted to one byte, a Buffer or a Uint8Array. A union of these types also works. Offsets count bytes from the start of the view, or from the end for negative values. An empty search string matches at the offset clamped to the view.
- Pass the encoding after the offset or in its place. An optional `number | string` argument selects the offset or encoding at runtime. For example, `archive.lastIndexOf('504b0506', 'hex')` returns the byte offset of the last ZIP end-of-central-directory signature, or `-1`. UTF-16LE searches use whole code units and still return byte offsets.
- Compiled searches encode unpaired surrogates like `Buffer.from`. UTF-8 replaces them with U+FFFD, UTF-16LE preserves them, and Latin-1 and ASCII keep the low byte. For portable UTF-8 searches, pass `Buffer.from(needle)` directly. Some Node versions can terminate when searching for a string containing an unpaired surrogate.
- Invalid allocation lengths, fill patterns and encodings can throw catchable errors. The runtime preserves error names and messages. Node-specific error codes are unavailable.

The legacy forms `Buffer(input, ...)` and `new Buffer(input, ...)` accept the same inputs as `Buffer.from`. A numeric argument allocates zero-filled bytes and uses the size checks of `Buffer.alloc`. Compiled programs omit Node's constructor deprecation warning. Unsafe allocation remains unsupported.

### Wrapping an ArrayBuffer

`Buffer.from(data, byteOffset?, length?)` and the legacy constructors can share the bytes of a fresh `new ArrayBuffer(size)`. A local `const` binding can supply several overlapping Buffer views and expose `data.byteLength`. Mixing those views with other consumers, such as a DataView or a Uint8Array, fails at conversion. The runtime checks offsets and lengths before truncation and throws a catchable `RangeError` for invalid bounds.

```ts
const data = new ArrayBuffer(4);
const all = Buffer.from(data);
const middle = Buffer.from(data, 1, 2);
middle[0] = 65;
// all.toString('hex') is '00410000'
```

For an existing Buffer `b`, `Buffer.from(b.buffer, b.byteOffset, b.byteLength)` makes a distinct view sharing the visible bytes. The final argument can also be `b.length`. All three references must name the same Buffer. Access to the rest of a Node allocation pool is unsupported. Use `Buffer.from(b)` for an independent copy.

### Numeric Buffer reads and writes

Offsets count bytes from the start of the current view. Fixed-width methods default to offset zero. Reads return the decoded value. Writes change the shared bytes and return the offset immediately after the written value. Use `LE` for little-endian order and `BE` for big-endian order. Both `UInt` and `Uint` spellings work.

| Value | Read and write forms |
| --- | --- |
| Signed or unsigned integer | `readInt8()`, `writeUInt8(value)`, and 16- or 32-bit methods with an endian suffix such as `readUInt32LE(offset)` |
| Integer of 1–6 bytes | `readIntBE(offset, byteLength)`, `writeUintLE(value, offset, byteLength)` and their signed, unsigned and endian variants |
| Floating point | `Float` for 32 bits and `Double` for 64 bits, such as `writeFloatBE(value, offset)` and `readDoubleLE(offset)` |
| 64-bit integer | `BigInt64`, `BigUInt64` and `BigUint64` with an endian suffix. Values use JavaScript `bigint` |

```ts
const bytes = Buffer.alloc(6);
const view = bytes.subarray(1, 5);
const next = view.writeUInt16LE(0x1234); // 2
view.writeInt16BE(-2, next);
bytes.toString('hex'); // '003412fffe00'
view.readUInt16BE(); // 0x3412
```

Invalid byte lengths, offsets outside the view and integer values outside the method's range throw a catchable `RangeError`. A failed write leaves the bytes untouched.

## Node.js file system: `node:fs` and `node:fs/promises`

Named imports of these functions (also from `fs` and `fs/promises`):

| Function | Notes |
|---|---|
| `readFileSync(path)`, `readFile(path)` | The file's bytes, typed `Uint8Array` (Node.js returns a `Buffer`). The bytes of a read, also kept in a `const` or taken with `subarray` or `slice`, convert to a string as the Buffer does: `data.toString()`, `String(data)`, a template, `+`; `Buffer.isBuffer(data)` is `true`. Printing them and `JSON.stringify` fail at conversion, as for every Buffer. So does showing or converting bytes that may be a file's but cannot be traced to the read (a parameter, a field, an array), and `slice` of them in a program that writes bytes, since a Buffer's `slice` shares memory: copy them with `new Uint8Array(data)`. |
| `readFileSync(0)`, `readFileSync(0, encoding)` | All of standard input, a `Buffer` or a string. The descriptor is the literal `0`, a constant holding it or `process.stdin.fd`; other descriptors fail at conversion. `readFileSync('/dev/stdin')` reads that path, where the system has it. |
| `readFileSync(path, encoding)`, `readFile(path, encoding)` | `encoding` is the literal `'utf8'`, `'utf-8'` or `'latin1'` (or `{ encoding }`): malformed UTF-8 reads as U+FFFD, and a byte order mark is kept, as in Node.js. |
| `writeFileSync(path, data)`, `writeFile(path, data)` | A string is written as UTF-8 (a lone surrogate as U+FFFD); a `Uint8Array` as is. |
| `appendFileSync(path, data)`, `appendFile(path, data)` | Appends a string (UTF-8) or `Uint8Array` to a file, creating it if needed. |
| `existsSync(path)` | Never throws. |
| `readdirSync(path, options?)`, `readdir(path, options?)` | Entry names (or `Dirent` objects with `name`, `parentPath`, `path`, `isFile()`, `isDirectory()`, `isSymbolicLink()` when `{ withFileTypes: true }`), with optional `{ recursive: true }`, sorted on POSIX systems as libuv sorts them and in the file system's order on Windows, as Node.js lists them. |
| `mkdirSync(path, { recursive })`, `mkdir(path, { recursive })` | The result (the first directory made) is not available. |
| `unlinkSync(path)`, `unlink(path)` | Removes a file. |
| `rmSync(path, { recursive, force })`, `rm(path, { recursive, force })` | Removes a file or directory. |
| `renameSync(oldPath, newPath)`, `rename(oldPath, newPath)` | Renames a file or directory. |
| `copyFileSync(src, dest)`, `copyFile(src, dest)` | Copies a file. |
| `cpSync(src, dest, options?)`, `cp(src, dest, options?)` | Copies a file or directory, with `{ recursive?, force?, errorOnExist? }`. |
| `statSync(path, options?)`, `stat(path)`, `lstatSync(path, options?)`, `lstat(path)` | Returns `Stats` (`isFile()`, `isDirectory()`, `isSymbolicLink()`, `size`, `mtimeMs`, `atimeMs`, `ctimeMs`, `birthtimeMs`, `mtime`, `atime`, `ctime`, `birthtime`). `statSync` and `lstatSync` accept `{ throwIfNoEntry?: boolean }`, returning `undefined` when `throwIfNoEntry: false` and the entry does not exist. |
| `realpathSync(path)`, `realpath(path)` | Resolves canonical path. |
| `linkSync(existingPath, newPath)`, `link(existingPath, newPath)` | Creates a hard link. |
| `symlinkSync(target, path, type?)`, `symlink(target, path, type?)` | Creates a symbolic link (`type`: `'file'`, `'dir'`, or `'junction'`). |
| `readlinkSync(path)`, `readlink(path)` | Reads the target path of a symbolic link. |
| `chmodSync(path, mode)`, `chmod(path, mode)` | Sets file permissions (numeric mode; toggles read-only on Windows as libuv does). |
| `utimesSync(path, atime, mtime)`, `utimes(path, atime, mtime)` | Sets file access and modification timestamps (`number` in seconds or `Date`). |
| `mkdtempSync(prefix)`, `mkdtemp(prefix)` | Creates a unique temporary directory with 6 random characters appended. |
| `rmdirSync(path)`, `rmdir(path)` | Removes an empty directory. |
| `truncateSync(path, len?)`, `truncate(path, len?)` | Truncates a file to `len` bytes (default 0). |
| `accessSync(path)`, `access(path)` | Checks whether a path exists. |

A program without `@types/node` sees the compiler's own declarations of exactly these functions (`src/host-node.d.ts`), so anything else is a type error; with `@types/node`, other functions and forms fail at conversion. Paths are strings (a lone surrogate becomes U+FFFD, as Node.js converts it); a path with a null byte panics.

Errors are Node.js's `Error`s with its messages: `ENOENT: no such file or directory, open '<path>'`, `EISDIR: illegal operation on a directory, read`, `ENOTDIR: not a directory, scandir '<path>'`, `EEXIST: file already exists, mkdir '<path>'`, `ENOENT: no such file or directory, rename '<path>' -> '<dest>'`, and the `EACCES`, `EPERM`, `ENOTEMPTY`, `EBUSY`, `ENAMETOOLONG`, `ENOSPC`, `EROFS`, `EMFILE`, `ENFILE`, `EXDEV`, `ELOOP`, `EIO`, `EINVAL`, `ENXIO`, `ENODEV`, `ENOMEM`, `EFBIG` and `ETXTBSY` ones. On Windows the message names the absolute path, as Node.js's does. An operating-system error without a libuv code here panics rather than report differently. Like Node.js's, each error has the own enumerable properties `errno` (libuv's number on the platform: -4058 for `ENOENT` on Windows, -2 on Linux and macOS), `code`, `syscall`, and `path` and `dest` when the call names them, which `e.code`, `JSON.stringify(e)`, `Object.keys(e)`, `'code' in e` and `Object.hasOwn` read. `rmSync` of a directory without `recursive` throws Node.js's `SystemError [ERR_FS_EISDIR]` with its `code`, `info`, `errno`, `syscall` and `path`.

```ts
try {
  return readFileSync(path, 'utf8');
} catch (e) {
  if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
  throw e;
}
```

`NodeJS.ErrnoException` (declared in `src/host-node.d.ts` when the program has no `@types/node`) is an `Error`: an assertion to it reads `code`, `errno`, `syscall` and `path`, and so does a local it is stored in (`const err = e as NodeJS.ErrnoException`). `e.code` of `e: any`, and of an `Error` narrowed by `'code' in e`, read them too.

The `node:fs/promises` functions run their work on a thread of their own and settle in a [host task](#async-operations-and-the-event-loop), after the current job's microtasks, in the order they started. (In Node.js, concurrent operations can finish in either order, and a long one can race a timer that is already due.)

## `console`

`console.log(...)`, `console.info(...)`, `console.debug(...)` and `console.dirxml(...)` write a line to standard output. `console.error(...)` and `console.warn(...)` write to standard error. They accept strings, numbers, booleans, symbols, `null` and `undefined`, including unions and optional values, and other values, shown as `util.inspect` shows them: arrays, tuples, records, class instances, maps, sets, dates, bigints, typed arrays and string-keyed dictionaries, nested to any depth, optional or nullable, and arrays with holes (`[ 1, <1 empty item>, 'x' ]`). The arguments after an object must not be able to change it (Node.js shows it after every argument has run): reads, operators, conditionals, templates of primitives, new Errors and built-in calls that only read (string and number methods, `Object.keys`, `Math`, `includes`, `indexOf`, `slice`, `join` of primitives, `Map.get`, `Set.has`, and `JSON.stringify` in a program without a `toJSON`) cannot; calls of the program's functions can. The runtime (`native/src/host/console.rs`) is a port of Node.js's `lib/internal/util/inspect.js`: the line breaking at `breakLength` 80, `compact: 3` grouping of short entries, aligned number and string columns past six array elements (measured in columns as Node.js's ICU measures them, so wide and combining characters align too), `<n empty items>` for holes, `... n more items` past 100 elements, quoting and escaping of strings and keys, `[Object]` and `[Array]` past depth 2, and `<ref *1>` and `[Circular *1]` for class instances that refer back to themselves. Class instances show their class name and own fields in Node.js's order (parameter properties, then declared fields, base class first). Unions of different object types fail at conversion, and so do classes extending `Error` or a built-in class, classes with function-valued fields, index signatures or `Symbol.toStringTag`, and a value a format specifier would convert with code of the program (`%j` of a class with `toJSON`, `%s` of one with `toString`, `%d` of one with `valueOf`, `%j` of a bigint) when the format string is computed or contains that specifier. An empty call writes a blank line. You can spread strings, numeric typed arrays, Buffers and arrays of strings, numbers, booleans or symbols. Each spread captures its elements before the next argument runs.

Only an initial string supplies format specifiers. A symbol prints as `Symbol(description)`, including for `%s` and `%o`. Numeric specifiers produce `NaN` for a symbol and `%j` produces `undefined`.

When the first argument is a string, Node.js's `util.format` specifiers `%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%c` and `%%` apply. Remaining arguments follow, separated by spaces. For example, `console.log('%s %j', -0, -0)` prints `-0 0`.

`console.group(...)` and `console.groupCollapsed(...)` print a label when given arguments, then indent each line on both streams by two more spaces. `console.groupEnd()` removes one level of indentation. Calling it outside a group has no effect.

`console.dir(value, options?)` inspects a value as `util.inspect(value, options)` does (strings quoted and escaped). The options are those of `util.inspect` (see [`node:util`](#node-js-util-nodeutil)).

`%o` shows a value with `showHidden` and depth 4, as Node.js does (`[length]` of arrays, the `[BYTES_PER_ELEMENT]`, `[length]`, `[byteLength]`, `[byteOffset]` and `[buffer]` of typed arrays, and `[Getter]`, `[Setter]` and `[Getter/Setter]` for a class's accessors). `%O` shows it as `util.inspect` does. `%j` writes JSON (`[Circular]` for a cycle). `%s` of an object shows it with depth 0.

A `const` naming a method (`const log = console.log`, `const { log, error: fail } = console`, `console.log.bind(console)`) writes as the method does wherever it is used; an exported one, or one in an object literal, fails at conversion.

`console.table(data, properties?)` draws Node.js's table of an array, object, `Map`, `Set` or class instance, with a column for each property of its rows (or for each of `properties`); other values are logged as they are. A cell shows a value as `util.inspect` does on one line, with three elements of an array and no depth for an object of more than two properties. A table of an object that holds itself stops the program.

`console.assert(condition, ...messages)` evaluates all arguments and writes an assertion message to standard error only when the condition is falsy. A leading spread supplies the condition from the first argument after expansion. An empty argument list fails the assertion.

`console.count(label?)`, `console.countReset(label?)`, `console.time(label?)` and `console.timeEnd(label?)` maintain per-label counters and timers (default label `'default'`).

## Node.js child processes: `node:child_process`

`execFileSync(file, args?, options?)` and `spawnSync(command, args?, options?)`, imported from `node:child_process` or `child_process`.

- Options: `{ cwd?, input?, encoding? }`, where `input` is a `string`, `Buffer`, or `Uint8Array`, and `encoding` is a literal encoding name (`'utf8'`, `'latin1'`, `'hex'`, `'base64'`, `'buffer'`, etc.).
- `execFileSync` returns a `string` when a text `encoding` is given and a `Buffer` otherwise, throwing an `Error` on spawn failure or non-zero exit status.
- `spawnSync` returns a `SpawnSyncReturns<T>` with `pid`, `status` (`number | null`), `error` (`Error | undefined`), `stdout`, and `stderr`.

## Node.js paths: `node:path`

`node:path`, `path`, `node:path/posix` and `node:path/win32` (and the same without `node:`), imported by default, namespace (`import * as path`) or named imports, including `posix` and `win32`. The functions are a line-by-line port of Node.js 24's `lib/path.js` over UTF-16 code units, so every result is Node.js's, including Windows device names (`CON:`, `COM1:`), UNC and `\\?\` roots, and case-insensitive drive comparison with Unicode case mapping. They match Node.js on thousands of generated paths for both variants.

| Form | Notes |
|---|---|
| `join(...paths)`, `resolve(...paths)` | Spread arguments of a `string[]` are allowed. `resolve` reads the current directory when it runs and, for `win32.resolve` of a drive-relative path, the `=C:` environment variable, as Node.js does. |
| `normalize`, `isAbsolute`, `relative`, `dirname`, `basename(path, suffix?)`, `extname`, `toNamespacedPath` | |
| `parse(path)` | Returns a `{ root, dir, base, ext, name }` record. The path expression runs once. |
| `format(parts)` | Accepts a literal or stored record with optional string properties `root`, `dir`, `base`, `ext` and `name`, including the result of `parse`. Literal fields run in source order even when `base` overrides `name` and `ext`. |
| `sep`, `delimiter` | |
| `path.posix`, `path.win32` | The variants. The default is `win32` on Windows and `posix` elsewhere, chosen when the program runs. |

Path modules and functions can have local or module-level `const` aliases. For example, `const p = path.win32` and `const { join: combine, sep } = p` keep the Windows variant. Literal bracket access, optional calls and aliases of `process.getBuiltinModule('node:path')` work too. Variant chains such as `path.posix.win32` select the last variant.

The compiler resolves these aliases statically. Use a separate declaration for each alias or destructuring pattern. Mutable aliases, exporting an alias, using the module as data, passing a path function as a callback and `matchesGlob` remain unsupported.

## URLs: `URL`, `URLSearchParams` and `node:url`

The WHATWG `URL` and `URLSearchParams` globals (also imported from `node:url` or `url`), with the URL Standard's parser as Node.js 24 has it (ada 3.4.2): the parser's states, IPv4 in every radix, IPv6 compression, opaque hosts, percent-encode sets, Windows drive letters in `file:` URLs, and every setter's state override. They match Node.js on the web-platform-tests' URL data and setter tests and on tens of thousands of generated inputs.

| Form | Notes |
|---|---|
| `new URL(url, base?)` | A `TypeError` `Invalid URL` when it fails, as in Node.js. `base` is a string or a `URL`. |
| `URL.parse(url, base?)`, `URL.canParse(url, base?)` | `null` and `false` instead of throwing. |
| `href`, `origin`, `protocol`, `username`, `password`, `host`, `hostname`, `port`, `pathname`, `search`, `hash` | Reads and assignment statements except to read-only `origin`. Assigning an invalid `href` throws a `TypeError`. |
| `url.searchParams` | The same `URLSearchParams` object on every read, kept in step with the URL in both directions. |
| `String(url)`, `\`${url}\``, `url.toString()`, `url.toJSON()` | The `href`. |
| `new URLSearchParams(init?)` | Pass a string (a leading `?` is skipped), another `URLSearchParams`, an object literal of strings or a `string[][]` of name and value pairs. |
| `get`, `getAll`, `has(name, value?)`, `append`, `set`, `delete(name, value?)`, `sort()`, `size`, `toString()` | |
| `fileURLToPath(url, { windows }?)`, `pathToFileURL(path, { windows }?)` | `url` is a string or a `URL`; the `windows` option is a literal, and without it the variant is the platform's, chosen when the program runs. Node.js's errors (`The URL must be of scheme file`, `File URL path must be absolute`, ...) are reproduced. |

`URL`s compare by identity. The `node:fs` functions above also take a `file:` `URL` as the path, converted as `fileURLToPath` converts it.

URL component assignments support `=`, `+=`, `||=`, `&&=` and `??=` with dot or string-literal bracket access. An update such as `url.search += '&page=2'` reads the old value before evaluating the right side. An absent component reads as an empty string, so `||=` supplies a default and `??=` skips the right side.

`new URLSearchParams(url.searchParams)` copies the current entries, including duplicates. Later edits to either list stay independent. A row with fewer or more than two strings throws a `TypeError`. Object literals support shorthand properties and literal keys. Their values run in source order, then array-index keys appear first in numeric order.

`for (const [name, value] of params)` and `params.entries()` visit pairs in order, including duplicate names. You can loop over `params.keys()` or `params.values()` with a single name. As a statement, `params.forEach((value, name, owner) => { ... })` passes the original parameters as `owner`. Each step reads the current list, so appending, deleting or assigning to the associated URL's `search` can change what the loop visits next. When specifying TypeScript libraries explicitly with `DOM`, include `DOM.Iterable` for iterator declarations.

You can store these iterators, use `.next()`, or resume after `break`. Each entry is a fresh pair. Spreading `[...params]` or calling `Array.from(params)` collects the current entries. The default iterator also works with `yield*` and `for await...of`.

`URLSearchParams` decodes names and values as Node.js does, which differs from the standard in one corner: where an escape is not UTF-8, Node.js decodes the text byte by byte and keeps only the low byte of each non-ASCII character (`'%e2%82\u{E000}'` decodes to U+FFFD U+0000), and so does the compiled program. For `pathToFileURL` of a UNC path whose server name is invalid, Node.js aborts the process and the compiled program panics.

Domain names go through UTS #46 processing (the `idna` crate 1.1.0 with ICU4X 2.4.0 data). Node.js 24.14.1 uses Unicode 17 data; ICU4X 2.4.0's is newer, so a domain that uses a character assigned after Unicode 17 is accepted where Node.js rejects it.

### File streams

`createReadStream(path, options?)` and `createWriteStream(path, options?)`, imported from `node:fs` or read from its namespace, make [`node:stream`](#node-js-streams-nodestream) streams (`src/node-streams-fs.ts`): a `Readable<Buffer>` (a `Readable<string>` with the utf8 encoding) and a `Writable<Buffer>`, with `pipe`, `pipeline`, `for await`, `events.once` and [`readline`](#node-js-readline-nodereadline). Each open, read, write and close runs in a later turn of the event loop. The options are an object literal of `flags`, `encoding` (utf8 only), `start`, `end` (reading) and `highWaterMark`, or the encoding itself. Errors are Node.js's, on the stream's `'error'` event. The `'open'` and `'ready'` events, `path`, `bytesRead`, `fd` options and the other options fail at conversion.

### `fs.promises` and `node:timers/promises`

`fs.promises` is `node:fs/promises`. `setTimeout(delay, value?, options?)`, `setImmediate(value?, options?)` and `scheduler.wait(delay?, options?)` of `node:timers/promises` resolve from the timer's or immediate's callback, as Node.js's do, and support `{ signal }` (`AbortSignal`, rejecting with `AbortError` / `ABORT_ERR` and `cause: signal.reason`); `ref` and `setInterval` fail at conversion.

### `import.meta`, `__dirname` and `__filename`

`import.meta.url` is the `file:` URL of the module's source file, and `import.meta.dirname` and `import.meta.filename` its directory and path, fixed when the program is compiled (as Node.js reports the location of the module it runs). `new URL('data.json', import.meta.url)` therefore names a file next to the source. [`import.meta.resolve()`](../modules/resolution.md#module-loading) resolves paths, URLs, Node builtins and package specifiers at conversion time. It accepts constant strings and finite string literal unions, including calls through local constant aliases. `__dirname` and `__filename` are the same in a CommonJS module (`.cts`) and fail at conversion in an ES module, where Node.js throws a `ReferenceError`.

## `process`

Node.js's `process` global (from `@types/node`, or the compiler's own declaration of these members without it):

| Member | Notes |
|---|---|
| `process.argv` | A new `string[]` each read: the executable's path twice (where Node.js has its executable and the script), then the arguments. Changing it in place (`process.argv.push(...)`, assigning an element) fails at conversion, as does handing it to a function that changes it where another read could miss the change; copy it first. |
| `process.env.NAME`, `process.env[name]` | `string \| undefined`, read from the environment when the expression runs. `Object.keys(process.env)`, `Object.values(process.env)`, `Object.entries(process.env)`, `'NAME' in process.env`, `Object.hasOwn(process.env, name)`, and `{ ...process.env }` are also supported. Assigning to `process.env` fails at conversion. |
| `process.cwd()` | |
| `process.platform` | Node.js's name of the operating system the program runs on (`'win32'`, `'linux'`, `'darwin'`, ...). |
| `process.arch` | Node.js's CPU architecture name (`'x64'`, `'arm64'`, ...). |
| `process.pid`, `process.ppid` | The identifiers of this process and its parent. |
| `process.uptime()` | Seconds since the process was created (on systems other than Windows and Linux, since the first call). |
| `process.memoryUsage()`, `process.memoryUsage.rss()`, `process.cpuUsage(previous?)`, `process.resourceUsage()`, `process.title`, `process.execPath`, `process.argv0`, `process.emitWarning(...)` | See [process information](#process-information). |
| `process.hrtime.bigint()`, `process.hrtime(previous?)` | Monotonic nanoseconds as a `bigint`, or `[seconds, nanoseconds]` (less those of `previous`). |
| `process.stdout.write(chunk, encoding?, callback?)`, `process.stderr.write` | A string (UTF-8) or a `Buffer` or `Uint8Array`, written at once; returns `true`. The callback runs from a `process.nextTick` callback with `null`, as when Node.js's operating system takes the bytes synchronously (files, and pipes and terminals that are not full). |
| `process.stdout.isTTY`, `columns`, `rows` (and `stderr`'s) | As Node.js: `isTTY` is `true` or `undefined`; `columns` and `rows` are the terminal's size. Where the output is not a terminal they are `undefined`, so read them with a fallback (`process.stdout.columns ?? 80`). |
| `source.pipe(process.stdout)`, `pipeline(..., process.stdout)` (and `stderr`) | A [`node:stream`](#node-js-streams-nodestream) or node:zlib stream piped into the output. `pipe` never ends it, and must be a statement; `pipeline` ends it, and a second `pipeline` into the same output throws (in Node.js it never completes, and leaves the stream broken). On Linux and macOS, where the output is a pipe, Node.js also loses everything written to it after that `pipeline` (`write EPIPE`); compiled programs write it. |
| `process.stdin` | A [stream](#standard-input) of standard input, and `process.stdin.isTTY` (`true` or `undefined`). `import { stdin, stdout, stderr } from 'node:process'` names the three streams. |
| `process.chdir(directory)` | Changes the current working directory. |
| `process.version` | `'v24.14.1'`, the Node.js release the host layer is verified against. |
| `process.versions` | Node.js 24.14.1's versions (`node`, `v8`, `uv`, `unicode`, `tz`, ...): property reads (`process.versions.node`), dynamic reads (`process.versions[k]`), `'node' in process.versions`, `Object.hasOwn(process.versions, name)`, `Object.keys`/`values`/`entries` and spreading (`{ ...process.versions }`). |
| `process.exitCode` | Reads, and `process.exitCode = code` (a number or `undefined`). Node.js's validation: a code that is not a safe integer throws its `RangeError` (`The value of "code" is out of range. ...`), and the code is kept as a 32-bit integer (`2 ** 32 + 5` reads as 5). |
| `process.exit(code?)` | Sets `process.exitCode` to `code` when given (`process.exit(undefined)` clears it), emits [`'exit'`](#exit-events), flushes standard output and ends the process with `process.exitCode` (or 0). A code that is not a safe integer panics (Node.js throws its `RangeError`). Pending timers and promises do not run, as in Node.js. |
| `process.on(event, listener)`, `once`, `addListener`, `prependListener`, `prependOnceListener`, `off`, `removeListener` | Of the [`'beforeExit'` and `'exit'` events](#exit-events), named by a literal. |
| `process.on(signal, listener)`, `once`, `off` and the other ways to listen | Of [signals](#signals). |
| `process.getBuiltinModule(name)` | A literal name of a module above (`'node:fs'`, `'path'`, `'node:url'`, ...), called directly (`process.getBuiltinModule('node:path').join(a, b)`) or bound to a `const` whose functions are called; the module is resolved as an import of it is. Other names fail at conversion (Node.js would return the module). |

On Windows the strings are the operating system's UTF-16 exactly; elsewhere they are decoded from UTF-8 with U+FFFD for malformed bytes, as Node.js decodes them. See [Async functions and promises](async.md#built-ins) for `process.nextTick`. Other members (`process.emit`, `process.kill`, `process.umask`, ...) fail at conversion, and so do listeners of other events (`'warning'`, the signals not [listed](#signals), ...).

### Names taken off `process`

A `const` may take members and streams off `process`, and each later use of the name is the member: `const { argv, env, exit } = process`, `const { stdin, stdout } = process`, `const input = process.stdin`, `const variables = process.env`. `const { PORT = '3000' } = process.env` and `const { columns = 80 } = process.stdout` read the values where the statement is, with their defaults; so do `const { argv } = process` (and `import { argv } from 'node:process'`), `exitCode` and `title`. A name that is exported, used before its declaration or in a type (`typeof input`) leaves the declaration as written, which fails at conversion. The members are also named imports of `node:process`.

### Process information

The readings are the compiled program's own, as they are the Node.js process's under Node.js, so their values differ as two runs' do; some also differ in kind:

| Member | In a compiled program |
|---|---|
| `memoryUsage()` | `rss` is the resident set (`memoryUsage.rss()` alone too). `heapUsed` is the bytes the program has allocated and not freed, at least 1, and `heapTotal` the most it has had allocated at once: V8's heap has no counterpart, so the numbers are not Node.js's (`heapUsed <= heapTotal` holds). `external` and `arrayBuffers` are 0: buffers count in `heapUsed`. |
| `cpuUsage(previous?)` | `{ user, system }` in microseconds, checking `previous` as Node.js does; to the millisecond on Windows, as libuv counts them. |
| `resourceUsage()` | libuv's fields. On Windows the counters it keeps are read, and `fsRead` and `fsWrite` are 0. |
| `title` | What was last assigned, else `argv0` (Node.js starts with `node`, or on Windows the console window's title). Assigning it also sets the console window's title on Windows and the name of the running thread on Linux (15 bytes). |
| `execPath`, `argv0` | The compiled executable's, not Node.js's. |
| `emitWarning(message, type?, code?)`, `(message, { type, code, detail })`, `(error)` | Writes Node.js's line to standard error from a `process.nextTick` callback: `(node:PID) [code] type: message`, the detail, and once per process the hint to use `--trace-warnings`. `NODE_NO_WARNINGS=1` silences it. No `'warning'` event is emitted (listeners of it fail at conversion), and it is called as a statement. |

The program that reads the heap declares a global allocator ([cap](https://docs.rs/cap)) counting its allocations, so a Rust program that includes such a module cannot declare another; other programs declare none. These members fail at conversion with `--target browser` (and the generated module does not compile for `wasm32`) where they read the operating system.

### Errors nothing else handles

`process.on('uncaughtException', (error, origin) => ...)` and `process.on('unhandledRejection', reason => ...)` (also `once`, `addListener`, `prependListener` and `prependOnceListener`) follow Node.js: the listeners receive the error, and the program goes on. A listener that throws ends the program with status 7. An `unhandledRejection` no listener takes goes to the `uncaughtException` listeners (a reason that is not an `Error` as Node.js's `UnhandledPromiseRejection` error, without its `code`). Removing these listeners fails at conversion. A named function as the listener is wrapped in an arrow function calling it. Errors that the compiled program itself cannot continue from (a runtime refusal, a failed internal check) do not reach the listeners.

### Exit events

`process.on('beforeExit', listener)` and `process.on('exit', listener)` follow Node.js. When the event loop runs out of work, `'beforeExit'` listeners run with `process.exitCode` (or 0), then the microtasks and `process.nextTick` callbacks they queued; if they queued work that keeps the loop running, it goes on, and `'beforeExit'` comes again when it runs out. Otherwise `'exit'` listeners run once, followed by the promise jobs they queued (not `process.nextTick` callbacks or timers); a rejection they leave unhandled ends the program. `process.exit()` emits `'exit'` without `'beforeExit'` and runs nothing queued. An uncaught error (also an unhandled rejection) sets `process.exitCode` to 1 and emits `'exit'` before it is reported, and a listener may change the status. A listener that calls `process.exit` ends the program at once. A listener is a function of the exit code or of nothing, sync or async (an async listener's promise is ignored, so its rejection is unhandled; removing an async listener fails at conversion).

A converted module cannot know which of the calls a Rust program makes is its last. It takes a program's **end** to be the end of the event loop run of one export: every export of a program that listens runs in the event loop, and when a run ends with listeners registered, the events are emitted and a later run panics (`a run after the process's 'exit'`). So call one entry export, and end `main` as for `process.exitCode`:

```rust
fn main() {
    generated::main();
    std::process::exit(generated::__tsr_host_process::exit_status());
}
```

Node.js also warns when more than ten listeners of one event are added (`MaxListenersExceededWarning`, on stderr); compiled code does not.

A program that returns normally ends with `process.exitCode` in Node.js. Compiled code runs inside a Rust program whose `main` decides how it ends, so the generated module offers that status: end `main` with `std::process::exit(generated::__tsr_host_process::exit_status())` to end as Node.js would.

`typeof` of a host global or member (`typeof process`, `typeof process.cwd`) is known when the program is compiled, also outside comparisons.

### Signals

`process.on('SIGINT', listener)`, `once`, `addListener`, `prependListener`, `prependOnceListener`, `off` and `removeListener` of `'SIGINT'`, `'SIGTERM'`, `'SIGHUP'`, `'SIGBREAK'`, `'SIGQUIT'`, `'SIGUSR1'`, `'SIGUSR2'`, `'SIGWINCH'`, `'SIGPIPE'`, `'SIGABRT'`, `'SIGALRM'`, `'SIGCHLD'`, `'SIGCONT'`, `'SIGTSTP'`, `'SIGTTIN'` and `'SIGTTOU'`, named by a literal or by a value whose type is a union of them (`for (const signal of ['SIGINT', 'SIGTERM'] as const)`), as statements. The listener takes the signal's name and Node.js's number for it (`'SIGINT', 2`), the name, or nothing; it is sync or async (an async listener's promise is ignored, so its rejection is unhandled).

As in Node.js, a listener takes the place of the signal's default action (a `SIGUSR1` listener also keeps Node.js's debugger from starting; compiled programs have none, and `SIGUSR1` without a listener ends them), does not keep the program running (a shutdown listener beside a timer or a pending promise runs; a program with only listeners ends), and runs from the event loop, so a signal that arrives while the program is busy waits. When every listener of a signal is removed, or a `once` listener has run, the next one ends the process as it would without any: by the signal on Linux and macOS, with status `0xC000013A` on Windows.

On Linux and macOS these are the operating system's signals ([signal-hook](https://docs.rs/signal-hook)). Windows has none, and as in Node.js (libuv) Ctrl+C is `SIGINT`, Ctrl+Break is `SIGBREAK` and closing the console window is `SIGHUP` (Windows ends the process a few seconds later). A new size of the console window is `SIGWINCH` (looked for every 100 milliseconds). The other signals never arrive there, and `taskkill` or `process.kill` end a process without running listeners, in Node.js too. The console events come through [tokio](https://docs.rs/tokio)'s handlers.

In a module a Rust program calls, listeners are kept while the export's event loop runs; a signal that arrives after it has ended, with listeners still registered, is ignored (Node.js would have exited). Signal listeners fail at conversion with `--target browser`, and the generated module does not compile for `wasm32`.

### Standard input

`process.stdin` is a `Readable` of the same runtime as [`node:stream`](#node-js-streams-nodestream) (`src/node-streams-stdin.ts`), reading descriptor 0 a chunk at a time, up to 65,536 bytes, on its own thread. It takes `for await`, `on`, `once` and `addListener` of `'data'`, `'readable'`, `'end'`, `'pause'`, `'resume'` and `'error'`, `read`, `pause`, `resume`, `isPaused`, `pipe`, `unpipe`, `destroy`, `readable`, `readableEnded`, `readableFlowing`, `readableLength`, `destroyed`, `pipeline`, `events.once(process.stdin, 'end')` and [`readline`](#node-js-readline-nodereadline). As in Node.js, it keeps the program running while it is being read: until the input ends, or the stream is paused or destroyed (a `for await` loop left early destroys it). Listening only for `'end'` reads nothing.

Modules of one program share the stream, and one runtime module (`__tsr_node_streams`) holds it.

Its chunks are `Buffer`s. `process.stdin.setEncoding('utf8')` makes them strings; it decides the type of every chunk in the program, so it is called on `process.stdin` itself, at the module's top level (before any top-level `await`) or before each use in the same block, and by every module that uses `process.stdin` if by any. Other encodings fail at conversion.

As a module of a Rust program, the input is the Rust program's. `process.stdin` fails at conversion with `--target browser`, and the generated module does not compile for `wasm32`.

To read the input whole, `readFileSync(0, 'utf8')` needs no stream (see [`node:fs`](#node-js-file-system-node-fs-and-node-fs-promises)); `process.stdin.fd` is 0. A promise may be resolved by a listener without naming its type (`new Promise(resolve => process.stdin.on('end', resolve))`, and `rl.on('close', resolve)`).

Fails at conversion: `setRawMode`, `'keypress'` events and the other terminal members, the `'close'` event, a module loaded by `import()` that uses the stream, and programs that `@types/node` types in a way the compiler's declarations do not (as for [`node:stream`](#node-js-streams-nodestream)).

## `structuredClone`

`structuredClone(value)` (or `structuredClone(value, options)` with options that transfer nothing: `undefined`, `{}` or `{ transfer: [] }`) of a value whose type is made of numbers, booleans, strings, `bigint`s, `Date`s, `RegExp`s, `Blob`s, typed arrays, arrays, records, dictionaries, `Map`s, `Set`s, primitive unions and optional values: an owned deep copy. Compiled values never share unless the program needs them to (see [the value model](../how-it-works.md#values-and-handles)), and a [shared](sharing.md) array or object is copied once, however often the value holds it, so a copy is exactly what JavaScript's clone is, also of objects that hold each other or themselves (`child.parent`) and of a union of object types; `-0`, `NaN` and property order are kept. [Dynamic values](dynamic-values.md) (`unknown`, `Record<string, unknown>`) are copied too, with the records of the program they hold; one that holds a function, a class instance, a `Date`, a `Map` or a `Set`, or a record with an array of a static type, stops the program. `Date`, `RegExp` and `Blob` clones produce distinct instances (`RegExp` resets `lastIndex` to 0).

A `Date` inside the value is copied once, however often the value holds it. An `unknown` value inside it is copied as the [dynamic value](dynamic-values.md) it is; one that holds a function, an instance or an `Error` panics.

A function of your own that copies plain data with everything in it is recognised by its statements, whatever its name: it returns primitives as they are, and copies arrays and objects by calling itself for each item (`for`, `for...of` or `map`; `Object.keys` or `Object.entries`), with an optional way out through `structuredClone` for objects whose prototype is not `Object.prototype`. A call with data of a plain type (primitives, arrays, objects without methods and, with that way out, dates, `Map`s, `Set`s and `unknown` values) is compiled as a copy of that type. Unlike `structuredClone`, it copies an object held twice twice, as the function does.

`structuredClone(x, { transfer: [x.buffer] })` moves a typed array's elements into the clone and leaves `x` detached, as in JavaScript. `x` must be a `const` typed array local of the function, made by its declaration (`new`, `from`, `of` or `slice`, not a view of an `ArrayBuffer`), so nothing else holds its buffer. Before the call `x` may only be measured, indexed, written and have its methods called (not `subarray`), never passed, stored, captured or used as a value. The call must not be in a loop that `x` is declared outside of, since a second pass would clone a detached array. After the call, Node.js throws a TypeError for most uses of a detached array, so only `x.length`, `x.byteLength`, `x.byteOffset` and `x.buffer.byteLength` (all 0), element reads (`undefined`) and element writes (ignored) may follow.

Fails at conversion: other transfer lists, and values whose clone differs from the original in JavaScript or throws: functions (`DataCloneError`), class instances (the clone is a plain object without the prototype), promises, errors, symbols and host objects. A type that holds itself through shared objects (a tree of nodes that change) and shared `Map`s, `Set`s and dictionaries are refused too.

## Web Crypto

### `crypto.getRandomValues`

`crypto.getRandomValues(array)` fills an `Int8Array`, `Uint8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`, `Int32Array`, `Uint32Array`, `BigInt64Array` or `BigUint64Array` with random values from the operating system (`getrandom`; on `wasm32`, the JavaScript host's `crypto.getRandomValues`). A `Float16Array`, `Float32Array` or `Float64Array` throws `TypeMismatchError: The data argument must be an integer-type TypedArray` (code 17), as Node.js does. The array is given:

- as a statement on a local (or a parameter the function changes, which callers lend mutably, as for `bytes.fill`), or on a `subarray` view of a local that the function keeps using (the view shares the local's elements, see [Bytes](bytes.md#views-that-share-their-typed-array));
- as a value of a fresh array: `crypto.getRandomValues(new Uint32Array(1))[0]`;
- as a statement on a typed array a class field holds (`crypto.getRandomValues(this.words)`), filled in place under the object's lock;
- as a statement on a typed array read from another value (`crypto.getRandomValues(rows[0]!)`, or a `for...of` element): its kind becomes a [shared handle](sharing.md#representation), so the array filled is the one the outer array holds, as in JavaScript.

More than 65,536 bytes throws `QuotaExceededError: The requested length exceeds 65,536 bytes`. Multi-byte elements are assembled in native byte order, as a typed array over random bytes is.

### `crypto.randomUUID`

A random version 4 UUID in lowercase hexadecimal.

### `crypto.subtle`

`crypto.subtle` is a value (`SubtleCrypto`, a zero-sized handle) that can be stored in locals and returned, as `getSubtle()`-style helpers do; `CryptoKey`s are shared handles compared by identity. Every `hash` below (HMAC, PBKDF2, HKDF, ECDSA and the RSA algorithms) is `SHA-1`, `SHA-256`, `SHA-384`, `SHA-512` or one of Node.js's experimental `SHA3-256`, `SHA3-384` and `SHA3-512`, as a literal or a string computed at run time, matched ignoring ASCII case. A SHA3 hash writes Node.js's `ExperimentalWarning` once per process for each name (shared with `digest`). As in Node.js, an HMAC key of a SHA3 hash needs an explicit `length` when it is generated or derived (`NotSupportedError: Explicit algorithm length member is required`), and HMAC and RSA keys of a SHA3 hash have no JWK `alg`: export leaves it out and import does not check it. RSASSA-PKCS1-v1_5 signs with the SHA3 DigestInfo prefixes (`id-sha3-256`, `-384`, `-512`). Supported:

| Call | Notes |
|---|---|
| `digest(algorithm, data)` | `SHA-1`, `SHA-256`, `SHA-384`, `SHA-512`, and Node.js's experimental `SHA3-256`, `SHA3-384` and `SHA3-512`, with its `ExperimentalWarning` on stderr once per process for each (written as other [process warnings](async.md#timers) are). The name is a string (or `{ name }`) computed at run time, matched ignoring ASCII case; `cSHAKE128` and `cSHAKE256` reject with Node.js's `TypeError` (code `ERR_MISSING_OPTION`) for the `length` they need, after the same warning, and another name rejects with `NotSupportedError: Unrecognized algorithm name`. |
| `importKey('raw', key, { name: 'AES-CBC' \| 'AES-CTR' \| 'AES-GCM' \| 'AES-KW' }, extractable, usages)` | 128-, 192- and 256-bit keys. Usages outside `encrypt`, `decrypt`, `wrapKey`, `unwrapKey` (`wrapKey`/`unwrapKey` only for `AES-KW`), a key of another length and empty usages reject with Node.js's `SyntaxError`/`DataError` messages, in Node.js's order. |
| `importKey('raw', key, 'PBKDF2' \| 'HKDF', false, usages)` | KDF base keys (`deriveBits`, `deriveKey`). |
| `importKey('raw', key, { name: 'HMAC', hash }, extractable, usages)` | `hash` is a string or `{ name }` computed at run time. Usages `sign`/`verify`; an empty key rejects with `DataError: Zero-length key is not supported`. |
| `exportKey('raw', key)` | Exports an extractable AES or HMAC key as an `ArrayBuffer`. |
| `generateKey({ name: 'AES-CBC' \| 'AES-CTR' \| 'AES-GCM' \| 'AES-KW', length } \| { name: 'HMAC', hash, length? }, extractable, usages)` | Generates a random symmetric key using `getrandom`. |
| `encrypt({ name: 'AES-CBC', iv }, key, data)` / `decrypt(...)` | PKCS #7 padding, as Web Crypto always uses. A 16-byte IV is required; a decryption whose padding or length is invalid rejects with `OperationError: The operation failed for an operation-specific reason`. |
| `encrypt({ name: 'AES-CTR', counter, length }, key, data)` / `decrypt(...)` | 16-byte counter and counter bit length 1 to 128. |
| `encrypt({ name: 'AES-GCM', iv, additionalData?, tagLength? }, key, data)` / `decrypt(...)` | Authenticated encryption with arbitrary non-empty IV, optional AAD, and `tagLength` in `{32, 64, 96, 104, 112, 120, 128}` (default 128). |
| `wrapKey(format, key, wrappingKey, wrapAlgorithm)` / `unwrapKey(format, wrapped, unwrappingKey, unwrapAlgorithm, targetAlg, extractable, usages)` | Exports (or imports) the key in `'raw'`, `'spki'`, `'pkcs8'` or `'jwk'` and encrypts (or decrypts) it with `AES-KW` (RFC 3394), `AES-GCM`, `AES-CBC`, `AES-CTR` or `RSA-OAEP`, taking the same parameters as `encrypt`. A JWK is wrapped as its JSON text (space-padded to a multiple of 8 bytes for AES-KW, as Node.js does); unwrapped text that is not JSON rejects with `DataError: Invalid wrapped JWK key`. Export, cipher and import errors reject with Node.js's errors at Node.js's job timing. A wrap algorithm Node.js neither wraps nor encrypts with (`'HMAC'`, `{ name: 'ECDSA' }`, `'PBKDF2'`, a misspelt name) rejects with `NotSupportedError: Unrecognized algorithm name` before anything is exported or decrypted, as Node.js does; its parameters must then be literals or names. |
| `deriveBits({ name: 'PBKDF2', salt, iterations, hash } \| { name: 'HKDF', hash, salt, info }, baseKey, length)` | Derives bits with PBKDF2-HMAC or HKDF. |
| `deriveKey(kdfAlgorithm, baseKey, { name: 'AES-CBC' \| 'AES-CTR' \| 'AES-GCM' \| 'AES-KW', length } \| { name: 'HMAC', hash, length? }, extractable, usages)` | Derives an AES or HMAC `CryptoKey`. |
| `sign('HMAC', key, data)` / `verify('HMAC', key, signature, data)` | `verify` compares in constant time; a signature of another length is `false`. |
| `importKey('raw' \| 'spki' \| 'pkcs8', key, { name: 'ECDSA' \| 'ECDH', namedCurve } \| 'Ed25519' \| 'X25519' \| { name: 'RSA-OAEP' \| 'RSA-PSS' \| 'RSASSA-PKCS1-v1_5', hash }, extractable, usages)` | `P-256`, `P-384`, `P-521` (a string computed at run time); `'raw'` imports public keys only (EC points compressed or not, 32-byte Ed25519/X25519 keys), RSA keys only `spki`/`pkcs8`. Malformed keys, curve mismatches and usage errors reject with Node.js's `DataError`/`SyntaxError` messages. |
| `importKey('jwk', jwk, algorithm, extractable, usages)` | A `JsonWebKey` (an object literal, a `JSON.parse` result or an exported key: see [dynamic values](dynamic-values.md)) for any algorithm above but PBKDF2 and HKDF. `kty`, `crv`, `alg`, `use`, `key_ops` and `ext` are checked as Node.js checks them. |
| `exportKey('raw' \| 'spki' \| 'pkcs8' \| 'jwk', key)` | `'raw'`: AES and HMAC keys, and EC/Ed25519/X25519 public keys; `'spki'`/`'pkcs8'`: public/private asymmetric keys (DER, byte for byte as Node.js writes them); `'jwk'`: a `JsonWebKey` dynamic value with Node.js's member order. A key that cannot be exported in a format rejects with Node.js's `NotSupportedError`/`InvalidAccessError`. |
| `generateKey({ name: 'ECDSA' \| 'ECDH', namedCurve } \| 'Ed25519' \| 'X25519' \| { name: RSA algorithm, modulusLength, publicExponent, hash }, extractable, usages)` | A `CryptoKeyPair` (`pair.publicKey`, `pair.privateKey`, or `const { publicKey, privateKey } = ...`). Public keys are extractable, private keys as given; usages are split between the keys in Node.js's order. RSA generation is slow for large moduli, as in Node.js. |
| `sign({ name: 'ECDSA', hash } \| 'Ed25519' \| { name: 'RSA-PSS', saltLength } \| 'RSASSA-PKCS1-v1_5', key, data)` / `verify(...)` | ECDSA signatures are raw `r \|\| s` (64, 96 or 132 bytes) and randomized, as in Node.js; RSA-PSS uses a random salt; Ed25519 and RSASSA-PKCS1-v1_5 signatures are deterministic and byte-identical to Node.js's. |
| `encrypt({ name: 'RSA-OAEP', label? }, key, data)` / `decrypt(...)` | OAEP with MGF1 over the key's hash. |
| `deriveBits({ name: 'ECDH' \| 'X25519', public }, privateKey, length?)` / `deriveKey({ name: 'ECDH' \| 'X25519', public }, privateKey, AES or HMAC algorithm, extractable, usages)` | Key agreement; an omitted or `null` length derives every bit, a length that is not a multiple of 8 masks the last byte. |
| `key.type`, `key.extractable`, `key.usages`, `key.algorithm.name` | Inspects the `CryptoKey`'s metadata. `key.algorithm` is also a value: it can be stored in a local (`const a = key.algorithm as EcKeyAlgorithm`), passed and returned, and its `name`, `length`, `namedCurve`, `modulusLength`, `publicExponent` and `hash.name` read later; other members fail at conversion. |
| `(key.algorithm as EcKeyAlgorithm).namedCurve`, `(... as AesKeyAlgorithm \| HmacKeyAlgorithm).length`, `(... as RsaHashedKeyAlgorithm).modulusLength` / `.publicExponent` / `.hash.name`, `(... as HmacKeyAlgorithm).hash.name` | Reads an algorithm member through the cast the declarations need. A cast that does not hold (`namedCurve` of an AES key) panics, as the compiler's other casts do; `hash.name` of a key without a hash throws Node.js's `TypeError`. |

Algorithm names other than `digest`'s must be string literals (or `{ name: '...' }` literals), and usages an array literal, so the operation is known at compile time. A name or key format may also be computed at run time when it comes from a `const` local or an unchanged parameter whose type is a union of string literals (`format: 'raw' | 'jwk'`, `name: 'AES-GCM' | 'AES-CBC'`): the call is compiled once per member and the run-time value selects one. The members must give results of the same type (`exportKey`'s `'raw'` and `'jwk'` do not). A `string`-typed name or format fails at conversion: for every operation but `digest`, Node.js's names include algorithms compiled code does not have (`Ed448`, `X448`, `AES-OCB`, `ChaCha20-Poly1305`, KMAC, ML-DSA, ML-KEM, Argon2), so a name that could be any string cannot be dispatched exactly. An algorithm can also be a `const` local initialized with such a literal whose members are literals or `const` bindings, when the local is used only as `crypto.subtle` arguments (`const params = { name: 'AES-GCM', iv }; await subtle.encrypt(params, key, data)`). Hashes, curves and other parameters may be computed at run time. The key formats must be string literals (or such unions). The results are `ArrayBuffer`s; see the next section.

The RSA operations use the `rsa` crate's constant-time-blinded private-key primitive (`rsa::hazmat`); the padding schemes (PKCS #1 v1.5, PSS, OAEP) are implemented in the runtime. The `rsa` crate has a published timing side channel advisory (RUSTSEC-2023-0071, "Marvin") with no fixed release; do not use compiled RSA decryption where an attacker can measure timing of many decryptions.

### `ArrayBuffer` results

A Web Crypto `ArrayBuffer` result is represented by its bytes. For sharing a fresh `new ArrayBuffer(n)` across Buffer views see [Wrapping an ArrayBuffer](#wrapping-an-arraybuffer). Use a single byte view for a Web Crypto result, for example `new Uint8Array(await subtle.digest(...))`, or `new Uint8Array(buffer, offset, length)` of a local or parameter that is read once (reads of `byteLength` aside), outside loops and closures of its own scope. Reading the same buffer twice, or in a loop, fails at conversion (two views would share memory in JavaScript). An offset or length outside the buffer panics with V8's `RangeError` message and fails at conversion inside a `try` block with a `catch` clause.

## `fetch`

`fetch(input, init?)` is undici's fetch, as Node.js runs it. Natively the request runs on a host thread with [ureq](https://docs.rs/ureq) and settles as a [host task](#async-operations-and-the-event-loop); on `wasm32` it is the JavaScript host's own `fetch` (Node.js's, or the browser's).

| Form | Notes |
|---|---|
| `input` | A string or a `URL`. An invalid URL rejects with `TypeError: Failed to parse URL from ...`. A `data:` URL is read as Fetch's data URL processor reads it (percent escapes, `;base64`, the MIME type, a `HEAD` request's null body) and, like a refused scheme, settles in the jobs undici takes; other schemes besides `http` and `https` reject with `TypeError: fetch failed`. |
| `init.method` | A method token. `DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST` and `PUT` are upper-cased in any case, others are sent as written; `CONNECT`, `TRACE` and `TRACK` reject. |
| `init.headers` | An object literal of strings, an array literal of `[name, value]` pairs, or a `Headers`. |
| `init.body` | A string (UTF-8, `text/plain;charset=UTF-8`), a `Uint8Array`, `URLSearchParams` (`application/x-www-form-urlencoded;charset=UTF-8`), `FormData` (`multipart/form-data`) or a `Blob` (its `type`, if any). A content type the headers set wins. A body with `GET` or `HEAD` rejects. |
| `init.signal` | An `AbortSignal` (or `undefined`). One that has aborted rejects with its reason; one that aborts later rejects the pending fetch with its reason. For a `data:` URL an abort after the call returns leaves the response and throws an uncaught `TypeError: Cannot read properties of undefined (reading 'error')`, as Node.js 24 does. |
| `init.redirect` | `'follow'` (up to 20 redirects), `'error'` (a redirect rejects with `TypeError: fetch failed`) or `'manual'` (the redirect response itself). |
| `init.credentials`, `referrerPolicy`, `referrer`, `mode`, `cache`, `integrity`, `priority`, `keepalive` | Passed to a JavaScript host's `fetch` on `wasm32`; native requests send no cookies or referrer, as Node.js does. |
| `RequestInit` object literals | Anywhere TypeScript types one as `RequestInit` (an argument of a `typeof fetch` value, a variable), with spread conditionals such as `...(signal ? { signal } : {})`. |
| `fetch` as a value | `fetch`, `globalThis.fetch` and their `.bind(globalThis)`, as a value of type `typeof fetch` (a parameter, an option such as `options.fetch ?? globalThis.fetch`). A `string`, `URL` or `Request` is passed where it takes `RequestInfo \| URL`. |
| `new Request(input, init?)`, `url`, `method`, `headers`, `bodyUsed`, `clone()`, `text()`, `arrayBuffer()`, `bytes()`, `json()`, `blob()` | `fetch(request, init?)` sends it, the init's members replacing the request's. An invalid request throws what `fetch` would reject with. `clone()` copies an unread request and throws a `TypeError` once the body has been read. |
| `new Response(body?, init?)` | A body as `init.body` takes, `init.status` (200 to 599 after integer conversion, else a `RangeError`), `statusText` and `headers`. Invalid status text throws a `TypeError`. |
| `Response.redirect(url, status?)` | Accepts an absolute URL string or a `URL`. The response has a null body and an immutable `Location` header. Status defaults to 302 and must be 301, 302, 303, 307 or 308. |
| `Response.error()` | An error response with status 0, immutable headers and a null body. |
| `Response.json(data, init?)` | Serializes supported [JSON values](dynamic-values.md) to UTF-8. The content type defaults to `application/json`. An explicit header takes precedence. Top-level `undefined`, symbols and bigints throw a catchable `TypeError`. |
| `response.type`, `status`, `ok`, `statusText`, `url`, `redirected`, `headers`, `bodyUsed` | `statusText` is the server's reason phrase. Headers on a fetched response are immutable. `new Headers(response.headers)` makes a mutable copy. |
| `response.clone()` | Copies status, URL and headers. The two responses have independent streams. Cloning a locked or previously read body throws a `TypeError`. |
| `response.text()`, `arrayBuffer()`, `bytes()`, `json()`, `blob()` | A non-null body reads once. A second read rejects with `TypeError: Body is unusable: Body has already been read`. Reading a null body leaves `bodyUsed` false. `text()` and `json()` drop a UTF-8 byte order mark. `json()` gives a [dynamic value](dynamic-values.md), parsed as `JSON.parse` does. `blob()`'s type is the response's MIME type. gzip bodies are decoded. |
| `response.body`, `getReader()`, `reader.read()`, `cancel()`, `releaseLock()`, `locked` | `null` for a body-less status (101, 103, 204, 205, 304) or a `Response` made without one. `read()` gives `{ done, value }`, destructured or read as members; `value` is the chunk once TypeScript has narrowed `done` to false. |
| `new Headers(init?)`, `get`, `has`, `set`, `append`, `delete`, `getSetCookie`, `keys`, `values`, `entries`, `forEach`, `for...of` | Names are case-insensitive; `get` joins repeated values with `, `, except `set-cookie` (see `getSetCookie`). An invalid name or value throws undici's `TypeError`. |

Natively, as undici does, a request sends `accept: */*`, `accept-language: *`, `sec-fetch-mode: cors`, `accept-encoding: gzip` and `user-agent: node` unless the program sets them. A connection or protocol failure rejects with `TypeError: fetch failed` (its `cause` is not provided).

The response arrives whole before `fetch` resolves (natively and on `wasm32`); `response.body` then reads it in chunks of up to 64 KiB. Chunk boundaries differ between runs in Node.js as well, so a program cannot depend on them, but a size limit checked while reading does not stop the download early. Natively, `statusText` is the server's reason phrase and a received header value keeps trailing whitespace, as in undici (the response head is read as received, before ureq parses it). In a browser, cross-origin requests follow CORS, so a page sees only the headers the server exposes.

`text()`, `arrayBuffer()`, `bytes()`, `json()` and `blob()` settle after the microtasks undici takes to read its body stream, of a clone and its original too, so output that orders them against other promise jobs matches. A `Blob` body, and a `FormData` body with `Blob` fields, is read from the Blobs' streams as in Node.js, taking a turn of the event loop after the first part of each Blob and two more for each further part.

Cloning locks the previous `response.body` stream and replaces it with a fresh branch. A cancellation on one branch can wait for the other branch to finish reading or cancel. Releasing a reader's lock allows another reader to continue at the same offset and preserves `bodyUsed`.

`Response.json` and `new Response` accept a literal init object. Its members run in source order. The same conversion limits as `JSON.stringify` apply to class instances and records with mutable fields.

`request.body`, and the body of a request or response the program makes, are streams of the streams runtime: see [Bodies the program makes](#bodies-the-program-makes).

Streams the program constructs are described under [Streams](#streams); in such a program `response.body` is a stream of the streams runtime (see [Fetch bodies beside constructed streams](#fetch-bodies-beside-constructed-streams)). `FormData` supports string and `Blob` fields (`append`, `set`, `get`, `getAll`, `has`, `delete`, `keys`, `values`, `entries`, `forEach`, `for...of`) and multipart encoding as a `fetch`/`Request`/`Response` body.

## Streams

`ReadableStream`, `WritableStream`, `TransformStream`, `CompressionStream` and `DecompressionStream` made by the program compile with a streams runtime written in TypeScript (`src/streams-runtime.ts`), which `src/streams.mjs` adds to the program: to one module that uses streams, from which the other modules that use them import it (the module chosen imports no other module using streams, so the runtime is ready before they run; modules that use streams and import one another in a cycle fail at conversion). The runtime follows Node.js's `lib/internal/webstreams` promise for promise, so callbacks and promises settle in Node.js's job order; `test/streams.test.mjs` compares traces of callbacks and microtasks run beside them with Node.js.

- `new ReadableStream<T>(source, strategy)`: the source's `start`, `pull` and `cancel` (methods, arrow functions or named functions; sync or returning a promise; see below for sources not written in the call), the controller's `enqueue`, `close`, `error` and `desiredSize`, and a strategy with `highWaterMark` and `size` (an object literal, `new CountQueuingStrategy({ highWaterMark })` or `new ByteLengthQueuingStrategy({ highWaterMark })`). `locked`, `cancel`, `getReader()` (the reader's `read`, `releaseLock`, `cancel` and `closed`), `pipeTo` and `pipeThrough` (with `preventClose`, `preventAbort`, `preventCancel` and `signal`: aborting the signal aborts the destination and cancels the source with its reason, as not prevented, and rejects the pipe, as Node.js's `SafePromiseAll` settles), `tee`, `values({ preventCancel })` and `for await`.
- `new WritableStream<W>(sink, strategy)`: `start`, `write`, `close` and `abort`; `locked`, `abort`, `close` and `getWriter()` (the writer's `write`, `close`, `abort`, `releaseLock`, `ready`, `closed` and `desiredSize`); the controller's `error` and `signal` (an `AbortSignal` the stream's abort aborts with its reason before the sink's `abort` runs).
- `ReadableStream.from(iterable)` of an async generator, an array, a string, a `Set`, a `Map`, a sync generator, or an iterator of an array, a `Map` or a `Set` (`values()`, `keys()`, `entries()`), which pulls the iterable as Node.js does. Node.js wraps a sync iterable in an async generator that returns `yield* iterable`; the compiler writes the same wrapper for each call, so each value takes Node.js's jobs. An array is copied when the stream is first pulled (exact while nothing changes the array). Cancelling the stream returns the generator (its `finally` blocks run) with `undefined` rather than the reason, which a generator cannot observe unless the reason is a promise. TypeScript's DOM library does not declare `ReadableStream.from`, so a program uses it with `@types/node` without the DOM library.
- `ReadableStream.from(x)` of an object of a class with a `[Symbol.asyncIterator]` method (or else a `[Symbol.iterator]` method), and of another stream. As Node.js does, the stream gets the iterator when it is made, by calling the method (so its code runs then); each pull then calls the iterator's `next`, and cancelling calls its `return`, if it has one, with the reason (a `return` with a parameter must take `unknown` or `any`). The method may give an async generator, a generator (wrapped as Node.js wraps sync iterators), or an object of a class whose `next` returns a promise. A stream given to `ReadableStream.from` is locked by its iterator (its `values()`), and cancelling the new stream cancels it with the reason. A union of such classes, a class whose `[Symbol.iterator]` gives its own iterator object, a value of an interface type such as `AsyncIterable<T>`, and sync generators that may return a promise fail at conversion.
- Byte streams read by default readers: `new ReadableStream({ type: 'bytes', start, pull, cancel }, { highWaterMark })` (the source and the strategy written in the call), read with `getReader()`, `for await`, `values()`, `pipeTo` and `pipeThrough`. With no BYOB reader, BYOB request, `autoAllocateChunkSize` or byte `tee`, Node.js's `ReadableByteStreamController` runs the same steps as the default controller, so the runtime runs those, with a high water mark of 0 by default, the queue and `desiredSize` measured in bytes, and the byte controller's own errors (`chunk ArrayBuffer is zero-length or detached`, `ReadableStream is already closed`). `enqueue` transfers the chunk's buffer in Node.js: the chunk is empty afterwards and the reader gets a view of the whole buffer. The compiled stream passes the chunk itself, which is exact only when nothing else can see it, so `enqueue` takes a new `Uint8Array` (`new Uint8Array(length | values)`, `Uint8Array.of`/`from`, a `Uint8Array`'s `slice`, `TextEncoder`'s `encode`, `fill` of one of these) or a `const` local holding one that is named nowhere else. The controller is used through its members or kept where its type is `ReadableByteStreamController` (a default controller's type would let `enqueue` skip that check). A program with the BYOB part (next item) runs Node.js's byte controller for every byte stream instead, and there `enqueue` takes any `Uint8Array`: it transfers the chunk's buffer, as Node.js does.
- BYOB readers and requests, `autoAllocateChunkSize` and the byte `tee`: `getReader({ mode: 'byob' })` (the literal) and its reader's `read(view, { min })`, `releaseLock`, `closed` and `cancel`; `controller.byobRequest`, with `view`, `respond(bytesWritten)` and `respondWithNewView(view)`; `autoAllocateChunkSize` in a source written in the call; and `tee()` of a byte stream, `response.body` included. The runtime ports Node.js's byte controller (`lib/internal/webstreams/readablestream.js`) statement for statement: pull-into descriptors, the byte queue, `readableByteStreamTee` and Node.js's errors (`ERR_INVALID_STATE`, `ERR_INVALID_ARG_VALUE` with the view shown as `util.inspect` shows it). These programs use [shared `ArrayBuffer`s](bytes.md#shared-arraybuffers): a read transfers the view's buffer into the stream and gives the reader a view of the transferred buffer, so the view passed to `read` is detached afterwards, as in Node.js. `read` takes a `DataView` or a typed array of any kind (`Uint16Array`, `Float64Array`, `BigInt64Array`, ...): as in Node.js, a read completes with whole elements (the bytes past the last whole one stay queued), `byobRequest.view` is a `Uint8Array` over the bytes still to fill, and closing the stream with part of an element filled errors it (`Partial read`). `respondWithNewView` takes a `Uint8Array`. The runtime's BYOB part is added only to programs that use one of these.
- `new TransformStream<I, O>(transformer, writableStrategy, readableStrategy)`: `start`, `transform`, `flush` and `cancel`, the controller's `enqueue`, `error`, `terminate` and `desiredSize`; without a transformer, chunks pass through.
- An underlying source, sink or transformer not written in the call (a class instance, a variable, a function's result) is taken by its type: each callback it has is a method called on the object, so `this` is the object, as in Node.js (a function-valued property is read once, when the stream is constructed, as Node.js reads it); sync or returning a promise by its return type. Its type must be one class or object type, or a union of classes none of which extends another (the object is tested with `instanceof` against each). An optional callback (a property holding a function, `pull?: (c) => Promise<void>`) is read once when the stream is made, as Node.js reads it: an object that has it gets it, one that lacks it gets Node.js's no-op (a missing `transform` passes chunks through). An optional method (`pull?(c): void`) fails at conversion. `class Source implements UnderlyingDefaultSource<T>` is fine, but a value of the standard library's type itself (`UnderlyingDefaultSource`, `UnderlyingSink`, `Transformer`) fails at conversion: their callbacks may or may not return a promise, which changes Node.js's job order, and compiled code has no value of type `void | PromiseLike<void>` to test at run time. A strategy may also be another object with `highWaterMark` and `size` only.
- A chunk type of `any` (`new ReadableStream({ start(c) { c.enqueue(1); } })`) is taken from the callbacks written in the call: the one type they enqueue (a readable stream's chunks, a transform's output), or the declared type of the chunk parameter of `write` or `transform`. Otherwise give the stream its type (`new ReadableStream<T>(...)`).
- Errors are Node.js's: the state errors are `TypeError`s whose string is `TypeError [ERR_INVALID_STATE]: Invalid state: ...`, an invalid high water mark or chunk size a `RangeError` with code `ERR_INVALID_ARG_VALUE`. The code shows in `String(error)` and is the error's own `code` property (`error.code`, `JSON.stringify(error)` gives `{"code":"ERR_INVALID_STATE"}`).
- `new DecompressionStream('gzip' | 'deflate' | 'deflate-raw' | 'brotli')` (a literal, or a string whose type is a union of these) and `new CompressionStream(...)` of the same formats are built as Node.js builds them (`lib/internal/webstreams/compression.js`): a `node:zlib` stream of the [zlib stream runtime](#node-js-zlib-nodezlib) (`createInflate({ rejectGarbageAfterEnd: true })`, `createInflateRaw()`, `createGunzip({ rejectGarbageAfterEnd: true })`, `createBrotliDecompress()`, `createDeflate()`, `createGzip()`, ...) behind a writable and a readable side made by a port of Node.js's adapters (`newReadableWritablePairFromDuplex` in `lib/internal/webstreams/adapters.js`). `src/streams.mjs` adds that runtime beside the streams runtime. So a write resolves as soon as the zlib stream takes the chunk, or at its `'drain'` when its 16 KiB buffer is full; the zlib stream decodes each chunk in passes into a 16 KiB output buffer, each pass a chunk of the readable side; the last chunk before `close()` gets zlib's finishing flush; and errors reach the writer, the reader and `close()` in Node.js's order, including when bad or truncated data is written in several chunks. gzip decodes further members, a zlib or gzip stream with bytes after its end fails with `TypeError [ERR_TRAILING_JUNK_AFTER_STREAM_END]` (after the chunks before it), a raw stream ignores them, and a damaged or truncated stream errors both sides with Node.js's `TypeError` without a message, whose `cause` is zlib's error (`incorrect header check`, `unexpected end of file`, ...) and whose `code` is that error's (`Z_DATA_ERROR`, `Z_BUF_ERROR`; not shown in its string). A damaged Brotli stream errors both sides with the decoder's own error (`Error: Decompression failed`, `code` `ERR__ERROR_FORMAT_...`), which Node.js's adapter passes on unchanged; one cut short gives the `TypeError` with `Z_BUF_ERROR`; bytes after the end of a Brotli stream are ignored. Cancelling the readable side or aborting the writable side destroys the zlib stream with the reason (an `AbortError` for a falsy reason, as Node.js's `destroy` gives), which then errors the other side. Each pass runs in a later turn of the event loop (an immediate), where Node.js uses its thread pool; the order of those passes against timers is the thread pool's in Node.js and is not reproduced. `test/streams.test.mjs` compares write and read interleaving, backpressure, cancel, abort and bad data in several chunks with Node.js.
- `response.body` in a program that constructs streams: see [Fetch bodies beside constructed streams](#fetch-bodies-beside-constructed-streams).
- `CompressionStream` compresses with the same deflate as `node:zlib`'s compression (see [Compression](#compression)), with Node.js's defaults (level 6, a 15-bit window, memory level 8), and `CompressionStream('brotli')` with the same Brotli encoder as `brotliCompressSync`, with Node.js's defaults (quality 11, a 22-bit window), so its chunks are Node.js's. TypeScript's DOM library leaves `'brotli'` out of `CompressionFormat`, so a program with the DOM library needs `// @ts-ignore` on that line (also for `DecompressionStream('brotli')`). A program that makes `node:zlib` streams and also a `CompressionStream` or `DecompressionStream` must make them in one module.
- A format computed at run time is checked when the stream is made. A value outside the formats, which can only arrive through a cast (`s as CompressionFormat`), throws Node.js's `TypeError: Failed to construct 'DecompressionStream': 1st argument value 'zip' is not a valid enum value of type CompressionFormat.`, whose `code` is `ERR_INVALID_ARG_VALUE` (not shown in its string). `'brotli'` works when the program's formats include it (a literal or a union with `'brotli'`): the Brotli coder is compiled only then. Reached through a cast in a program whose formats leave it out, it throws an `Error` naming it as unsupported.

Fails at conversion: sources, sinks and transformers of the standard library's types, of unions other than unions of classes, or of type parameters, and optional methods; callbacks of an object literal that use `this` (compiled object literals have no `this`, and such a literal can hold only the callbacks; use a class instance). A generator callback does not type-check against the standard library's types (a generator is not `void | PromiseLike<void>`). Also failing: BYOB reads into a `Buffer` or a view whose kind is known only at run time (`ArrayBufferView`), `respondWithNewView` of a view other than a `Uint8Array`, and `getReader` options other than the literal `{ mode: 'byob' }`; byte stream chunks other than a new `Uint8Array`, in a program without the BYOB part; `ReadableStream.from` of iterables other than async generators, arrays, strings, Sets, Maps, sync generators, streams and objects of the classes above; and chunk types of `any` the callbacks do not show.

### Fetch bodies beside constructed streams

In a program that constructs streams, `response.body` is a byte stream of the streams runtime, so it can be read, piped into the program's own streams (`response.body.pipeThrough(new DecompressionStream('gzip'))`, `pipeTo(new WritableStream(...))`) and iterated with `for await`. The runtime makes it as undici in Node.js makes the body (`lib/web/fetch/index.js`): a byte stream with a high water mark of 0, whose `start` keeps the controller, whose `pull` resumes reading the network and enqueues each chunk until the stream needs no more data, and whose `cancel` aborts the fetch. The network here is the host's body stream, which has the whole body. Each response has one stream, so `response.body === response.body`. The runtime keeps each response whose `body` the program read, with its stream, until the program ends; the body's bytes are freed once they are read whole or cancelled.

`bodyUsed`, `clone()`, `text()`, `json()`, `arrayBuffer()`, `bytes()` and `blob()` follow the stream's state, as in undici. `bodyUsed` is true once the stream is disturbed (a read or a cancel). The methods that read the body whole reject with `TypeError: Body is unusable: Body has already been read` while the stream is locked or disturbed, and they lock and disturb it. A reader released before any read leaves the body usable. `clone()` throws `TypeError: Response.clone: Body has already been consumed.` in the same states. Otherwise it locks the stream `response.body` gave until then, and both responses get new streams.

What matches Node.js exactly: the bytes, `bodyUsed`, `locked`, the lock and state errors, cancelling, and the order of the reactions one stream event causes (closing resolves `reader.closed` before the pending reads get `done`, reads settle in the order they were made). What does not: chunk boundaries and how many jobs run between a read and its chunk. In Node.js these follow the network, so they differ between runs there too. The compiled stream gives the host's chunks of up to 64 KiB, each a fixed number of jobs after its pull. Don't race a read against other promises, or depend on how many chunks a body arrives in.

`tee()` of `response.body` and BYOB readers of it work as for any byte stream of the runtime (a program that only tees `response.body`, or reads it with a BYOB reader, gets the runtime too). Each branch of a tee gets its own copy of every chunk, and the body is cancelled once both branches are cancelled. Since `cancel()` of one branch resolves only then, `await branch1.cancel()` before the other branch is cancelled or read to the end waits forever, in Node.js too.

Fails at conversion in such a program: `response?.body` and other optional links to these members (test the response first), the members read by element access (`response['body']`), destructured from a response, or a method read without calling it (`const read = response.text`). The same holds for a request's members.

### Bodies the program makes

A program that reads `request.body`, or reads `response.body` and makes requests or responses, or constructs streams and makes requests or responses, gets the streams runtime, and the bodies of the requests and responses it makes (`new Request(url, { body })`, `new Response(body)`, `Response.json(...)` and their clones) are made as undici 7.24.4 (Node.js 24) makes them in `extractBody`:

- A string, `URLSearchParams` or `Uint8Array` body is a byte stream (high water mark 0) whose `start` keeps the controller. Its bytes, if any, are enqueued when the request or response is made, as one chunk, and a microtask then closes the stream (answering a BYOB read waiting on it). The host still encodes the body and sets its content type, as before.
- A `ReadableStream<Uint8Array<ArrayBuffer>>` body is that stream: `response.body === stream`. A locked or disturbed stream throws `TypeError: Response body object should not be disturbed or locked`. A request with a stream body needs `duplex: 'half'` (the literal, in an object literal init, which a program typed with the DOM library writes as `{ ... } as RequestInit`), else `TypeError: RequestInit: duplex option is required when sending a body.`; a `GET` or `HEAD` request throws first, as in undici. A response checks the stream before its init, so the init of a response with a stream body must not run code (literals and names only).
- `bodyUsed` is whether the stream is disturbed. `text()`, `json()`, `arrayBuffer()`, `bytes()` and `blob()` are undici's `consumeBody`: an unusable body (locked or disturbed) rejects with `TypeError: Body is unusable: Body has already been read`; otherwise a reader reads the stream to its end and the promise settles with the converted bytes, each read one job after the last, as `readAllBytes` awaits it. A null body gives an empty result at once. `json()` gives a dynamic value: give its result a type such as `unknown` (`r.json().then((v: unknown) => ...)`).
- `fetch(request)` runs undici's checks: a request whose body is unusable rejects with `TypeError: Cannot construct a Request with a Request object that has already been used.`, and a usable body is piped through an identity `TransformStream`, which locks and disturbs it at once (unless the init gives another body). The host sends the bytes it keeps.
- `clone()` tees the stream as Node.js tees a byte stream (`readableByteStreamTee`): the original keeps the first branch, the clone gets the second, and the stream `body` gave until then stays locked. An unusable body throws `TypeError: Response.clone: Body has already been consumed.` (a response) or `TypeError: unusable` (a request).

`test/request-bodies.test.mjs` compares reads, `bodyUsed`, the consuming methods, clones, tees, BYOB reads, stream bodies and their errors with Node.js, job for job. The runtime keeps each request and response the program makes, with its body, until the program ends.

Fails at conversion in such a program: a `Blob`, `File` or `FormData` body of a request or response the program makes (undici reads a Blob through its own stream, whose chunks follow `setImmediate`, and FormData through an async generator over its parts; the runtime has neither), also in a `RequestInit` made apart from its request; a body that may be a stream or something else; a stream body of another chunk type; `new Request(request)` (undici pipes the body through a `TransformStream`; pass the URL and an init); `fetch(request)` in a program that makes a request with a stream body (the host would send no bytes), or with an init that is not an object literal, or that runs code and gives no body; `duplex` other than the literal `'half'`; and `keepalive` or `mode` beside a stream body. A read result of `response.body` (as of any runtime stream of `Uint8Array`) cannot be destructured (`const { done, value } = await reader.read()`): read `result.done` and `result.value`.

## Node.js crypto: `node:crypto`

Import the functions by name from `node:crypto` or `crypto` (or read them from `process.getBuiltinModule('node:crypto')`):

```ts
import { createHash, createHmac } from 'node:crypto';

export function etag(body: string): string {
  return createHash('sha256').update(body).digest('base64url');
}

export function sign(key: Uint8Array, message: string): string {
  return createHmac('sha512', key).update(message).digest('hex');
}
```

- `createHash(algorithm)` and `createHmac(algorithm, key)` take a literal algorithm name: `md5`, `sha1`, `sha224`, `sha256`, `sha384`, `sha512`, `sha512-224`, `sha512-256`, `sha3-224`, `sha3-256`, `sha3-384`, `sha3-512` or `ripemd160`, and the other names OpenSSL gives them (`SHA256`, `sha-256`, `RSA-SHA256`, `sha256WithRSAEncryption`, `rmd160`, ...), matched without regard to case. A key is a string (UTF-8) or a `Uint8Array` or `Buffer`.
- A hash is an object with identity: store it in a local and call `update` several times; `update` returns the same object, so calls chain. `update(data)` takes a string (UTF-8, a lone surrogate as U+FFFD), a `Uint8Array` or a `Buffer`; `update(text, encoding)` decodes the string as `Buffer.from` does.
- `digest()` returns a `Buffer`; `digest(encoding)` a string, encoded as `buffer.toString(encoding)` does. After `digest`, `update`, `digest` and `copy` of a hash throw `Error: Digest already called`; an HMAC digests to an empty result again, and its `update` throws.
- `hash.copy()` copies a running hash (an HMAC has no `copy`).
- `hash(algorithm, data, outputEncoding?)` hashes at once: `'hex'` by default, `'buffer'` for a `Buffer`.
- `randomBytes(size)` returns a `Buffer` of random bytes from the operating system (on `wasm32`, the JavaScript host's `crypto.getRandomValues`, as for `randomUUID`). A size outside 0 to 2^31 - 1 (or `NaN`) throws Node.js's `RangeError`; a fraction is truncated.
- `randomInt(max)` and `randomInt(min, max)` return an unbiased cryptographically secure random integer in `[min, max)` (default `min = 0`), validating safe integers and `max - min <= 2^48 - 1` with Node.js's `TypeError` and `RangeError` messages.
- `randomFillSync(buffer, offset?, size?)` fills a `Buffer` slice in place with random bytes and returns the `Buffer`, validating `offset` and `size` with Node.js's `RangeError` messages.
- `randomUUID()` returns a random version 4 UUID.
- `timingSafeEqual(a, b)` compares two `Uint8Array`s or `Buffer`s in time independent of their contents; inputs of different lengths throw `RangeError: Input buffers must have the same byte length`.
- `pbkdf2Sync(password, salt, iterations, keylen, digest)` derives a `Buffer` using RFC 2898 PBKDF2-HMAC with any supported literal digest name, validating `iterations` and `keylen` with Node.js's `RangeError` messages.
- `hkdfSync(digest, ikm, salt, info, keylen)` derives an `ArrayBuffer` using RFC 5869 HKDF-HMAC with any supported literal digest name, validating `keylen` with Node.js's `RangeError` messages.

Encodings (`update`'s input encoding, `digest`'s and `hash`'s output encoding) are literals: `hex`, `base64`, `base64url`, `latin1`, `binary`, `utf8`, `utf-8`, `ascii`, `utf16le`, `utf-16le`, `ucs2` or `ucs-2`. Algorithm names and encodings computed at run time, options (`outputLength`), the callback forms of `randomBytes`, `randomInt`, `pbkdf2` and `hkdf`, namespace and default imports, and the rest of `node:crypto` (ciphers, `scrypt`, signatures, `KeyObject`, `getHashes`, `webcrypto`, streams of hashes) fail at conversion. The digests are byte-exact (they are defined by their input); the error objects have Node.js's `name` and `message` but no `code`.

## Node.js zlib: `node:zlib`

Import the functions by name from `node:zlib` or `zlib`:

- `inflateSync(data)` (zlib format), `inflateRawSync(data)` (raw deflate), `gunzipSync(data)`, `unzipSync(data)` (gzip or zlib, by the first two bytes) and `brotliDecompressSync(data)` return a `Buffer` of the decompressed bytes. `data` is a `Uint8Array`, a `Buffer`, a `DataView` (the bytes it views) or a string (UTF-8). The compressions and `crc32` take the same kinds of data. As in Node.js, `gunzipSync` and `unzipSync` decode every gzip member of the input in turn unless the bytes after a member start with a zero byte, and bytes after the end of a zlib or raw stream are ignored.
- Decompressed bytes are defined by the input, so they are Node.js's. So are the errors: a damaged stream throws an `Error` with zlib's message (`incorrect header check`, `invalid distance too far back`, `incorrect data check`, ...), one that stops early `unexpected end of file`, and one that needs a preset dictionary `Missing dictionary`. Damaged and truncated streams are checked against Node.js in `test/zlib-decompress.test.mjs`.
- Brotli streams decode with brotli-decompressor, a port of Google's decoder, without the large window extension, as Node.js's decoder does without its `BROTLI_DECODER_PARAM_LARGE_WINDOW` option (decoder options fail at conversion). A damaged stream throws `Decompression failed`, one cut short `unexpected end of file`, and bytes after the end of the stream are ignored, as in Node.js.
- The callback forms `inflate(data, callback)`, `inflateRaw`, `gunzip`, `unzip` and `brotliDecompress` decompress as the synchronous ones and call back with `(null, result)` or `(error)`. The callback is an inline function. Node.js passes no result with an error, so a result parameter declared `Buffer` (the declarations' type) may be read only where the error is known to be null: after `if (error) throw error;` (or a `return`), in the branch of an `if`, `?:`, `&&` or `||` that tests `error`, `!error`, `error === null` or `error !== null`. A parameter declared `result?: Buffer` is `undefined` with an error and can be read anywhere.
- Callbacks run when Node.js runs them. Node.js writes the input to a stream that works on its thread pool in passes: each pass fills at most one 16 KiB output chunk, a last pass finishes the stream once the input is used up, an error in the data ends it at the pass that met it, and bytes after the end of the stream end it without the finishing pass. Each pass completes in a [host task](#async-operations-and-the-event-loop), the next one in a later turn of the event loop, after the immediates; the callback then runs in a `process.nextTick` callback, so the ticks and microtasks it queues run before any other callback. Node.js fixes these orders: callbacks run after the synchronous code, ticks and microtasks; an immediate set before a call runs before a callback that takes more than one pass. Among several calls, compiled code always uses the order Node.js shows when the thread pool finishes each pass at once (fewer passes first, then the order of the calls); in Node.js a pass that takes long can arrive later.
- `deflateSync(data, options?)` (zlib format), `deflateRawSync(data, options?)` (raw deflate) and `gzipSync(data, options?)` return a `Buffer` of Node.js's compressed bytes (see [Compression](#compression)). `options` is an object literal with `level` (-1 to 9), `windowBits` (8 to 15; 9 to 15 for gzip), `memLevel` (1 to 9) and `strategy` (0 to 4), each a number literal or a `constants` member (`constants.Z_BEST_COMPRESSION`); a value out of range, one known only at run time and other options (`dictionary`, `chunkSize`, `finishFlush`, ...) fail at conversion. The callback forms `deflate(data, options?, callback)`, `deflateRaw` and `gzip` take the same options and call back as the decompressions do: Node.js writes the data to its stream without flushing and then finishes it, each in passes of at most one 16 KiB chunk, and the callback runs after the last pass.
- `brotliCompressSync(data, options?)` returns a `Buffer` of Node.js's Brotli bytes (see [Compression](#compression)). `options` is an object literal with `params`, an object literal whose keys are the parameters (`[constants.BROTLI_PARAM_QUALITY]`, a number literal or a string literal) and whose values are number or boolean literals or `constants` members (`constants.BROTLI_MODE_TEXT`). Values are taken as Node.js takes them: stored as 32-bit unsigned integers, a value of -1 (0xFFFFFFFF) leaves the parameter unset, and the encoder clamps the quality to 0 to 11, the window to 10 to 24 (to 30 with `BROTLI_PARAM_LARGE_WINDOW`, which qualities 0 to 2 ignore) and the block size to 16 to 24, and drops distance parameters it cannot use. A key Node.js rejects (one past 8, a duplicate), `BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING` other than 0 or 1 (Node.js throws), a value known only at run time and options other than `params` (`chunkSize`, `flush`, ...) fail at conversion. `brotliCompress(data, options?, callback)` takes the same options and calls back as the deflate callbacks do.
- `zstdCompressSync(data, options?)` and `zstdDecompressSync(data, options?)` return a `Buffer` of Node.js's Zstandard bytes (see [Compression](#compression)); `zstdCompress(data, options?, callback)` and `zstdDecompress` call back as the deflate callbacks do. `options` is an object literal with `params`, an object literal whose keys are the parameters (`[constants.ZSTD_c_compressionLevel]`, a number literal or a string literal) and whose values are number or boolean literals or `constants` members (`constants.ZSTD_btultra2`), and `pledgedSrcSize`, a number literal. Values are taken as Node.js takes them: stored as 32-bit unsigned integers, where -1 (0xFFFFFFFF) leaves the parameter unset (so a level of -1 is the default level 3), and then checked by the zstd library at run time: a value it refuses (`ZSTD_c_windowLog` 5, `ZSTD_c_strategy` 10, a key it does not know such as 99) throws Node.js's `Error: Setting parameter failed` with code `ERR_ZLIB_INITIALIZATION_FAILED`, also from the callback forms, which then do not call back. The level is clamped to -131072 to 22, as zstd clamps it. A key Node.js rejects (not an integer from 0 to 402 for compression, 0 to 100 for decompression, or a duplicate), a value that is not a number or boolean, a negative `pledgedSrcSize`, `ZSTD_c_enableLongDistanceMatching` 2 (off; zstd-safe passes only 0 and 1), a value known only at run time and other options (`chunkSize`, `dictionary`, `maxOutputLength`, ...) fail at conversion. `zstdCompressSync` ignores `pledgedSrcSize` as Node.js does (zstd takes the size of the one input instead); `zstdCompress` with a pledged size the data does not have calls back with `Src size is incorrect`.
- Zstandard decompression stops at the end of the first frame, as Node.js's does: bytes after it are ignored unless the output fills a whole 16 KiB chunk exactly, which sends Node.js back for more. A frame cut short gives the bytes decoded so far without an error. A damaged frame throws the zstd error with its message, `errno` and Node.js's `code` (`Unknown frame descriptor`, 10, `ZSTD_error_prefix_unknown`; `Data corruption detected`, 20; `Restored data doesn't match checksum`, 22; `Frame requires too much memory for decoding`, 16, past `ZSTD_d_windowLogMax`).
- `crc32(data, value?)` is the CRC-32 of a string (UTF-8), `Uint8Array` or `DataView`, continuing from `value`, which must be an integer from 0 to 2^32 - 1 (else Node.js's `RangeError`).

The promise forms are `util.promisify(inflate)`, `util.promisify(gzip)` and the like (see [`node:util`](#node-js-util-nodeutil)); a promisified compression takes the same options, and so do `util.promisify(zstdCompress)` and `util.promisify(zstdDecompress)`. Decompression options (`finishFlush`, `maxOutputLength`, `dictionary`, ...) fail at conversion, and so do the Zstandard functions and stream classes with `--target browser`. Errors have Node.js's `name`, `message`, `errno` and `code`: `Z_DATA_ERROR` (-3) for a damaged zlib stream, `Z_BUF_ERROR` (-5) for one cut short, `Z_NEED_DICT` (2) for one that needs a dictionary, and for a damaged Brotli stream the decoder's error (`ERR__ERROR_FORMAT_PADDING_2`, -15). `crc32`'s range errors are `RangeError [ERR_OUT_OF_RANGE]` with that `code`.
- The stream classes `createGzip`, `createGunzip`, `createDeflate`, `createInflate`, `createDeflateRaw`, `createInflateRaw`, `createUnzip`, `createBrotliCompress`, `createBrotliDecompress`, `createZstdCompress` and `createZstdDecompress` compile. The compressions take the options of the synchronous forms; options of the zlib and Brotli decompressions fail at conversion. `createZstdDecompress` takes `params` as `zstdDecompressSync` does. A Zstandard parameter that zstd refuses throws Node.js's `Setting parameter failed` (`ERR_ZLIB_INITIALIZATION_FAILED`) from the call that makes the stream. Each pass of a Zstandard stream is one `ZSTD_compressStream2` (with `ZSTD_e_continue`, or `ZSTD_e_end` for the last chunk and the final flush) or `ZSTD_decompressStream`, as Node.js's `ZstdContext` runs it, so the chunks and errors (`Unknown frame descriptor`, `Src size is incorrect`, ...) are Node.js's. Natively it uses Node.js's zstd, the C library, so the program needs a C compiler to build; on `wasm32` each stream drives the handle of a stream of Node.js's own `node:zlib`, pass for pass. `src/node-streams.mjs` rewrites each use onto `src/node-streams-runtime.ts`, a port of the parts of Node.js's `lib/internal/streams` (Readable, Writable, Transform, destroy, end-of-stream, pipe and pipeline) and of `zlib.js`'s `ZlibBase` that these streams use, so events, callbacks and `process.nextTick` steps come in Node.js's order. Supported:
  - `write(chunk, callback?)` and `end(chunk?, callback?)`, with a string (UTF-8), a `Buffer` or a `Uint8Array`, and their results (`write` returns `false` once 64 KiB wait, or 16 KiB on Windows, as in Node.js). A write after `end` calls back with and emits Node.js's `write after end` error (`code` `ERR_STREAM_WRITE_AFTER_END`).
  - `on`, `once` and `addListener` of `'data'`, `'end'`, `'finish'`, `'close'`, `'error'`, `'drain'`, `'pause'` and `'resume'`. An `'error'` with no listener is thrown as uncaught, as in Node.js; compiled code prints only the error's first line, as for other uncaught errors.
  - `pipe(dest)` to another of these streams (with Node.js's backpressure), `unpipe()`, `pause()`, `resume()`, `isPaused()`, `destroy(error?)`, `close(callback?)`, `bytesWritten` and the state properties (`destroyed`, `closed`, `readable`, `writable`, `readableEnded`, `readableFlowing`, `readableLength`, `writableEnded`, `writableFinished`, `writableLength`, `writableNeedDrain`).
  - `pipeline(...streams, callback)` of `node:stream` (or `stream`) and `pipeline(...streams)` of `node:stream/promises`, of these streams: errors destroy every stream and reach the callback, or reject the promise, as in Node.js.
  - `finished(stream, callback)` of `node:stream` (its result is the cleanup function, after which the callback is not called) and `finished(stream)` of `node:stream/promises`, a port of `end-of-stream.js`.
  - Node.js calls the callbacks of `pipeline`, `finished` and `close` with `undefined`, not `null`, when nothing failed (the callbacks of `write` and `end` get `null`). The declarations say so (`(error: Error | undefined) => void`); a callback whose parameter cannot be `undefined`, such as `(error: Error | null) => ...` (the type `@types/node` gives it), fails at conversion.
  - Output chunks are Node.js's: each pass of the handle fills at most one 16 KiB chunk. Each pass completes in a [host task](#async-operations-and-the-event-loop), as Node.js's thread pool completes it; a pass started from a host task completes in the next turn of the event loop, after the immediates. Errors in the data destroy the stream with zlib's error (`incorrect header check`, `Z_DATA_ERROR`, ...) or the Brotli decoder's, as Node.js does.
  - These streams mix with the streams the program builds (see [`node:stream`](#node-js-streams-nodestream)): `pipe`, `pipeline` and `finished` take both.
  Fails at conversion: other members (`read`, `setEncoding`, `flush`, `params`, `reset`, `removeListener`, `off`, `emit`, `cork`, ...), other events (`'readable'`, `'pipe'`, `'unpipe'`), encodings, options of `pipeline` and `finished`, and a stream method read as a value. In a program with immediates, the order between a pass and an immediate is the one Node.js shows when its thread pool finishes the pass at once; in Node.js a pass that takes long can arrive later.

## Node.js streams: `node:stream`

A program can build its own streams with `Readable`, `Writable`, `Duplex`, `Transform` and `PassThrough`, imported by name from `node:stream` (or `stream`). `src/node-streams.mjs` rewrites them onto `src/node-streams-runtime.ts`, the port of Node.js's `lib/internal/streams` that also runs the [node:zlib streams](#node-js-zlib-nodezlib), so events, callbacks, `process.nextTick` steps and errors come in Node.js's order. `test/node-streams.test.mjs` compares event logs of hand-written programs and of random scenarios against Node.js. A synchronous export of a program with streams runs the event loop before it returns, as an async one does.

The chunk type is the class's type argument: `Readable<T>`, `Writable<T>`, `Duplex<R, W>` (R read, W written), `Transform<In, Out>` and `PassThrough<T>`. It defaults to `Buffer`, which is byte mode: `push`, `unshift`, `write` and `end` take a string (UTF-8, or an encoding given as a string literal), a `Buffer` or a `Uint8Array`, and the stream gives `Buffer`s. Any other type is object mode, which the options must say with `objectMode: true` (or `readableObjectMode` and `writableObjectMode` for one side of a `Duplex` or `Transform`); a type and a mode that disagree fail at conversion. Supported:

- `new Readable<T>(options?)` and the other classes, where the options are an object literal of `read`, `write`, `final`, `destroy`, `construct`, `transform` and `flush` (methods, function expressions or arrow functions; `this` in a method is the stream), `objectMode`, `readableObjectMode`, `writableObjectMode`, `highWaterMark`, `readableHighWaterMark`, `writableHighWaterMark`, `emitClose`, `autoDestroy`, `allowHalfOpen`, `readable`, `writable` and `decodeStrings: true`.
- A class extending one of them, overriding `_read`, `_write`, `_final`, `_destroy`, `_construct`, `_transform` and `_flush`. Its constructor calls `super(options)` with an object literal; a class without a constructor is constructed without arguments.
- The hooks' callbacks: `callback()`, `callback(error)`, `callback(null, chunk)` for `_transform` and `_flush`, and the callback written where a function without parameters is expected (`setImmediate(callback)`). The error is an `Error`, or `Error | null`.
- `push`, `unshift`, `read(size?)`, `write(chunk, encoding?, callback?)`, `end(chunk?, encoding?, callback?)`, `cork`, `uncork`, `pause`, `resume`, `isPaused`, `pipe(dest, { end }?)`, `unpipe(dest?)`, `destroy(error?)` and the state properties (`destroyed`, `closed`, `errored`, `readable`, `readableEnded`, `readableFlowing`, `readableLength`, `readableHighWaterMark`, `readableObjectMode`, `writable`, `writableEnded`, `writableFinished`, `writableLength`, `writableHighWaterMark`, `writableObjectMode`, `writableCorked`, `writableNeedDrain`), with Node.js's backpressure, `'drain'` and errors (`write after end`, `Cannot call write after a stream was destroyed`, `The _write() method is not implemented`, ...).
- `on`, `once` and `addListener` of `'data'`, `'readable'`, `'end'`, `'pause'`, `'resume'`, `'finish'`, `'prefinish'`, `'drain'`, `'close'` and `'error'`, with the event name as a string literal. An `'error'` with no listener is thrown as uncaught, as in Node.js.
- `pipeline(...streams, callback)`, `finished(stream, callback)` and their `node:stream/promises` forms, of these streams and node:zlib's.
- `Readable.from(iterable, options?)` of an array, a `Set`, a `Map`, an iterator of one, a generator or an async generator (one chunk per value, as Node.js's `from` reads them, closing a generator when the stream is destroyed), or of a string or a `Buffer` (one chunk). The options are an object literal of `objectMode` (`false` only for `Buffer` chunks), `highWaterMark`, `emitClose` and `autoDestroy`.
- `await once(stream, name)` of [`node:events`](#node-js-events-nodeevents) for `'finish'`, `'close'`, `'drain'` and `'end'`, rejecting on `'error'`; `end(resolve)` of a `new Promise<void>`.
- [File streams](#file-streams), and `process.stdout` and `process.stderr` as a destination of `pipe` and `pipeline`.
- `for await` over a readable stream (also a `Transform`, `PassThrough`, a zlib stream or a `Duplex`), and its `[Symbol.asyncIterator]()`, as Node.js's iterator: it reads with `read()` on `'readable'`, throws the stream's error, and leaving the loop early destroys the stream (with an `AbortError` when it had not finished).
- Piping an object stream of strings into a byte stream (`Readable.from(lines).pipe(createGzip())`, `pipeline`), which writes each string as UTF-8, and a byte stream into another byte stream. Other differences of chunk types fail at conversion.

These must hold, or the program fails at conversion: the callback of `write` is a function written in the call (Node.js counts the writes that share one callback function together); a hook's callback is called, not kept; an object-mode `_write` or `_transform` leaves its encoding parameter unused (Node.js passes what the program wrote, which compiled streams do not keep); a `Uint8Array` chunk is made where it is written (`new Uint8Array(...)`, `slice`, `TextEncoder.encode`), since Node.js keeps a view of its memory and compiled streams copy it; a class with a construct hook calls nothing else in its constructor or field initializers; and a class extends a stream class directly. Streams used in several modules share one runtime module; a module a program loads with `import()` cannot use them. A hook that throws something other than an `Error` stops the program.

Fails at conversion: `Readable.from` of other iterables (a value typed `Iterable<T>`, a class with an iterator method), of promises or of `null`, `Duplex.from`, `setEncoding` and the `encoding` option, `writev`, `decodeStrings: false`, `signal`, `removeListener`, `off` and `emit`, the `'pipe'` and `'unpipe'` events, `compose`, `Readable.toWeb` and the other web stream adapters, `instanceof` of the classes, using `process.stdout` as a stream other than as a destination (its events, `write` through a `Writable` type), and programs that must be typed by `@types/node`, which gives chunks the type `any`: in a project that has `@types/node`, a program importing node:stream is checked with the compiler's own declarations (which give the chunk type) when they accept it, and with `@types/node` only when it uses something they do not declare.

## Node.js events: `node:events`

`EventEmitter` and `once`, from `node:events` (or `events`). `src/node-events.mjs` compiles an emitter from the events the program names on it: each event has a list of listeners typed by its arguments, and `on`, `once`, `addListener`, `prependListener`, `prependOnceListener`, `off`, `removeListener`, `removeAllListeners`, `emit`, `listenerCount`, `eventNames` and `setMaxListeners` follow `lib/events.js`, including an `'error'` emitted with no listener. Each class extending `EventEmitter`, and the plain `new EventEmitter()`, is its own family of emitters. `await once(emitter, name)` waits for an event.

Fails at conversion: event names that are not literals, the listeners of one event and its `emit` calls disagreeing on argument types, a listener using `this`, a value that may be an emitter of several classes, an emitter printed or serialized, `listeners` and `rawListeners`, the `'newListener'` and `'removeListener'` events, and the options of `once` and of the constructor.

## `EventTarget`, `Event` and `CustomEvent`

The global `EventTarget`, `Event` and `CustomEvent<T>` classes follow WHATWG DOM Events / Node.js semantics (`src/event-target.mjs`), including subclasses (`class Bus extends EventTarget`, `class MyEvent extends Event`):

- `Event`: `type`, `bubbles`, `cancelable`, `composed`, `defaultPrevented`, `eventPhase`, `isTrusted`, `timeStamp`, `target`, `currentTarget`, `srcElement`, `returnValue`, `cancelBubble`, phase constants (`NONE`, `CAPTURING_PHASE`, `AT_TARGET`, `BUBBLING_PHASE`), `preventDefault()`, `stopPropagation()`, `stopImmediatePropagation()` and `composedPath()`.
- `CustomEvent<T>`: extends `Event` with typed `detail` (defaulting to `null` when omitted) and `instanceof CustomEvent` / `instanceof Event`.
- `EventTarget`: `addEventListener(type, listener, options?)` (supporting dynamic event names, function listeners, `{ handleEvent }` listener objects, `null` listeners, duplicate deduplication, `{ once }`, `{ capture }` and `{ signal }`), `removeEventListener(type, listener, options?)` and `dispatchEvent(event)` (with re-entrant dispatch checks and cancelable return value).

## Node.js readline: `node:readline`

`createInterface({ input, output, prompt, crlfDelay, terminal: false })` over [`process.stdin`](#standard-input) or a readable stream of `Buffer`s or strings that the program builds (a [file stream](#file-streams), `Readable.from`, `PassThrough`, ...), with `process.stdout` or `process.stderr` as the `output`: lines split as Node.js's `Interface` splits them, `on`, `once` and `addListener` of `'line'`, `'close'` and `'error'`, `question`, `prompt`, `setPrompt`, `getPrompt`, `pause`, `resume`, `close()`, `events.once(rl, 'close')` and `for await (const line of rl)` with its queueing and backpressure. `node:readline/promises` gives the same interface with a `question` returning a promise (its options, such as `signal`, fail at conversion).

When `input` is `process.stdin`, `output` is given, both are terminals and `terminal` is not `false`, Ctrl+C closes the interface, as in Node.js. The terminal itself edits and echoes the line, so what differs from Node.js is that Node.js's arrow-key history and its own redrawing are absent, that a `process.on('SIGINT')` listener of the program also runs (Node.js's raw mode delivers it no signal), and that input piped in while the output is a terminal is not echoed there. Terminal mode (`terminal: true`), `completer`, `history` options and the `'SIGINT'`, `'pause'` and `'resume'` events of an interface fail at conversion.

## Node.js assert: `node:assert`

`assert`, `ok`, `equal`, `notEqual`, `strictEqual`, `notStrictEqual`, `deepStrictEqual`, `notDeepStrictEqual`, `fail`, `ifError`, `match`, `doesNotMatch`, `throws`, `rejects`, `doesNotThrow` and `doesNotReject` of `node:assert` (and `node:assert/strict`, plus `deepEqual` and `notDeepEqual` in strict mode), written as tests that throw an `Error` named `AssertionError` with Node.js's message and diff (`src/node-assert.mjs`). `throws` and `rejects` take an Error class, a regular expression or an object of `name` and `message`.

Fails at conversion: legacy (non-strict) `deepEqual` and `notDeepEqual`, and legacy `equal` of objects; validation functions; `assert` used as a value; comparisons of unrelated types; a multi-line assertion without a message where the message can be read (Node.js builds it from the source text); and non-`Error` thrown values with a class or object matcher.

## Node.js util: `node:util`

Import from `node:util` or `util`: named imports, a default import or a namespace import (`util.promisify(...)`). `src/node-util.mjs` rewrites each use to plain TypeScript before the program is compiled.

- `promisify(f)` called at once (`promisify(f)(...)`) or bound alone to a `const` that is only called: each call makes the promise Node.js's wrapper makes, `new Promise((resolve, reject) => f(...args, callback))`, whose callback rejects with a truthy error and resolves with the first result. `f` is named directly and is one of: a node:zlib callback function (`inflate`, `inflateRaw`, `gunzip`, `unzip`, `brotliDecompress`, `deflate`, `deflateRaw`, `gzip`, `brotliCompress`, `zstdCompress`, `zstdDecompress`); a function the program declares whose last parameter is a callback `(error, result?)` or `(error)`; `setTimeout` (`promisify(setTimeout)(delay, value)` resolves with the value after the delay, as Node.js's `timers/promises` form does) or `setImmediate` (`promisify(setImmediate)(value)`); or a node:fs callback function (`readFile`, `writeFile`, `appendFile`, `readdir`, `mkdir`, `unlink`, `rm`, `rename`, `copyFile`, `stat`, `lstat`, `realpath`, `mkdtemp`, `rmdir`, `truncate`, `access`), which becomes node:fs/promises's function of the same name (the same results and errors; see [`node:fs`](#node-js-file-system-nodefs-and-nodefspromises)). Methods (`promisify(obj.method)`, whose `this` Node.js drops), promisified functions used as values, options of the timer forms and `promisify.custom` fail at conversion.
- `format(...)` formats as `console.log` does (see [`console`](#console)), objects included, with the same specifiers. `inspect(value, options?)` shows a value as `console.dir` does (strings quoted), unions holding objects included (`string | number[]`, `Point | Cat`, `Date | number`: each value as its own type shows; a union with a function or a promise fails at conversion). The options object is a literal whose values are literals or locals: `depth` (a number, `Infinity` or `null`), `compact` (`true`, `false` or a number), `breakLength`, `sorted` (`true` or `false`), `showHidden`, `maxArrayLength` and `maxStringLength` (numbers or `null`), and `colors`, `getters` and `numericSeparator` only as `false`. `customInspect` and `showProxy` have no effect, since compiled objects have neither. A sort function, the legacy `inspect(value, showHidden, depth, colors)` form and other options fail at conversion.
- `types.isDate`, `isRegExp`, `isMap`, `isSet`, `isWeakMap`, `isWeakSet`, `isPromise`, `isNativeError`, `isArrayBuffer`, `isSharedArrayBuffer`, `isAnyArrayBuffer`, `isDataView`, `isTypedArray`, `isArrayBufferView`, the typed array checks (`isUint8Array`, ...), `isGeneratorObject`, `isMapIterator`, `isSetIterator` and `isCryptoKey` answer from the argument's type where it decides the answer (a `Date` is a date, a class instance extending `Map` a map, a string never an error; the argument is still evaluated), and with `instanceof` where it does not (`Error | undefined`). `isAsyncFunction` and `isGeneratorFunction` take a function the program declares (by its name) or writes in the call. Other checks fail at conversion.
- `isDeepStrictEqual(a, b)` follows Node.js's strict comparison, written as functions generated for the arguments' types: primitives by `Object.is` (`NaN` equals `NaN`, `0` does not equal `-0`), arrays and tuples by length and elements, records and dictionaries by their own keys (an optional key that is missing differs from one holding `undefined`) and values, class instances by their class (an instance of a subclass differs from one of its base class, as their prototypes differ) and own fields, maps by their keys and values, sets by their members, dates by their time and typed arrays of the same type by their elements. Sets of objects and maps with object keys fail at conversion (Node.js pairs their members by deep equality). Objects that can refer to themselves (a class or record whose fields can hold one of its own kind) follow Node.js's comparison with cycles: Node.js compares without cycle detection until a comparison overflows the stack, then, for the rest of the process, with a memo that also changes the answer for objects reached twice (`isDeepStrictEqual({ p: s, q: s }, { p: t, q: u })`, with `s`, `t` and `u` equal and two levels deep, is true before the switch and false after). In a program that compares such objects, every `isDeepStrictEqual` runs that algorithm (`handleCycles` in `lib/internal/util/comparisons.js`): it finds the pair of objects a comparison is already comparing where Node.js would overflow the stack, switches the process, and then keeps the memo as Node.js does (the first pair, the second, then a set, with the objects Node.js leaves in it). The memo compares objects by identity, so the records, arrays, dictionaries, Maps and Sets such a program compares are [shared](bytes.md#shared-arraybuffers) objects; a tuple, or an array of functions, which cannot be shared, fails at conversion. Such a program needs class fields defined in declaration order (`useDefineForClassFields`, the default from ES2022), the order in which Node.js compares them. Also failing: instances of unrelated classes, classes extending a built-in class, generic classes with subclasses, classes with a subclass that is not a top-level class declaration of the same file, records of different shapes and values typed `any` or `unknown`.
- `TextEncoder` and `TextDecoder` are the globals (see [`TextDecoder`](#textdecoder)).

- `deprecate(f, message, code?)` of a function the program declares, by its name (not generic, one signature, plain parameter names), with a string literal message and code: a wrapper with `f`'s parameters that warns, then calls `f`. As in Node.js, each wrapper warns on its first call, a code warns once for the whole program (another wrapper with the same code stays silent), and the warning is written to stderr in a `process.nextTick` callback, as Node.js's default `warning` listener writes it: `(node:<pid>) [DEP0001] DeprecationWarning: message`, the program's own process id in place of Node.js's, and after the first warning of the process (a [timer warning](async.md#timers) included) the hint ``(Use `node --trace-deprecation ...` to show where the warning was created)``. `NODE_NO_WARNINGS=1` and, in `NODE_OPTIONS`, `--no-deprecation`, `--no-warnings` and `--disable-warning=<code or name>` silence it as they silence Node.js. A wrapper made without a code warns once per wrapper, so that call must initialize a top-level `const` (Node.js would make a new wrapper each time the call runs). A wrapped function called outside the event loop (a synchronous export called directly from Rust) writes its warning at once. Inline functions, generic functions, computed messages and codes, the `modifyPrototype` option, `--trace-deprecation`, `--throw-deprecation` and `--redirect-warnings` fail at conversion or are not reproduced; on `wasm32` the warning goes to the host console as `(program) DeprecationWarning: message`.

- `callbackify(f)` of an async function the program declares (by its name, at the top level of the file or imported; not generic, one signature, no rest or `this` parameter), called at once (`callbackify(f)(...)`) or bound alone to a `const` that is only called, as for `promisify`. Each call does what Node.js's wrapper does: it calls `f` with the arguments before the callback; when the promise fulfills, a `process.nextTick` callback calls the callback with `(null, result)`, and when it rejects, with the reason, whatever it is (a thrown string reaches the callback as that string). The callback is a function with one signature and at most an error and a result parameter. The error parameter must accept `null` and be an `Error` or `NodeJS.ErrnoException`, and the result parameter must accept `undefined` (Node.js passes none on a rejection): write `(err: Error | null, result?: number) => ...`. A promise rejected with a falsy value (`undefined`, `null`, `false`, `0`, `-0`, `NaN`, `""`, `0n`) is wrapped in an `Error` with `code: 'ERR_FALSY_VALUE_REJECTION'` and `reason` set to the rejected value, matching Node.js.
- `inherits(B, A)` of two classes declared at the top level of the file, as a top-level statement after both. Node.js sets the prototype of `B.prototype` to `A.prototype`, so B's objects get A's methods and are `instanceof A`; the compiler writes `class B extends A` (with `super()` first in B's constructor), which nothing in the program can tell apart when: B extends nothing; A extends nothing and has no constructor and no instance fields (so `super()` runs no code, as Node.js runs none of A's for B's objects); no code runs between B's declaration and the call (only function, interface, type and class declarations without static initializers, and other `inherits` calls), so no object of B exists before the call; and the program does not read `super_`. Other uses (ES5 constructor functions, calls inside functions, classes that fail these checks) fail at conversion, saying which check failed.
- `stripVTControlCharacters(str)` strips ANSI/VT escape sequences as Node.js does.
- `styleText(format, text, options?)` wraps `text` in ANSI escape codes for a style name or array of style names (with nested close-code replacement and `validateStream` / `process.stdout.isTTY` / `NO_COLOR` / `NODE_DISABLE_COLORS` handling matching Node.js).
- `parseArgs(config?)` parses CLI arguments (`args`, `options` with `type`, `short`, `multiple`, `default`, plus `strict`, `allowPositionals`, `allowNegative`) into `{ values, positionals }` with Node.js's flag parsing and `TypeError` validation.

The rest of `node:util` fails at conversion.

## Node.js OS metadata: `node:os`

Named imports (and `process.getBuiltinModule('node:os')` / `'os'`) provide `platform()`, `arch()`, `machine()`, `EOL`, `devNull`, `endianness()`, `type()`, `tmpdir()`, `homedir()` and `availableParallelism()`.

## Node.js query strings: `node:querystring`

Named, default and namespace imports from `node:querystring` (or `querystring`) provide `parse` / `decode` (with custom `sep`, `eq` and `{ maxKeys }`), `stringify` / `encode` (with custom `sep` and `eq`), `escape` and `unescape` (`src/node-querystring.mjs`).

## Canvas

Canvas 2D needs the browser target: `--target browser` on the command line (see [Configuration](../configuration.md)) gives the program `document`, `window`, `OffscreenCanvas`, `Path2D` and `ImageData`. The default target is Node.js, which has none of them. On that target `typeof document` is `'undefined'`, and a use of a browser global fails at conversion.

A canvas comes from `document.createElement('canvas')` (300 by 150) or `new OffscreenCanvas(width, height)`. The supported surface:

| Interface | Supported |
|---|---|
| `HTMLCanvasElement`, `OffscreenCanvas` | `width`, `height` (setting either clears the bitmap and resets the context), `getContext('2d')`; `toDataURL(type?)` and `toBlob(callback, type?)` on a canvas element; `convertToBlob({ type })` on an `OffscreenCanvas` |
| `CanvasRenderingContext2D` | `save`, `restore`, `reset`, `scale`, `rotate`, `translate`, `transform`, `setTransform(a, b, c, d, e, f)`, `resetTransform`; `beginPath`, `closePath`, `moveTo`, `lineTo`, `quadraticCurveTo`, `bezierCurveTo`, `arc`, `ellipse`, `rect`; `fill(path?, rule?)`, `stroke(path?)`, `clip(path?, rule?)`, `fillRect`, `strokeRect`, `clearRect`; `fillStyle` and `strokeStyle` (a CSS color or a gradient), `lineWidth`, `lineCap`, `lineJoin`, `miterLimit`, `setLineDash`, `getLineDash`, `lineDashOffset`, `globalAlpha`, `globalCompositeOperation`, `imageSmoothingEnabled`, `font`, `textAlign`, `textBaseline`; `createLinearGradient`, `createRadialGradient`; `createImageData(w, h)`, `getImageData`, `putImageData(image, dx, dy)`; `drawImage` of a canvas (3, 5 and 9 arguments); `fillText`, `strokeText`, `measureText(text).width`; `canvas` |
| `CanvasGradient` | `addColorStop` |
| `Path2D` | `new Path2D()`, `new Path2D(path)`, `new Path2D(svgPathData)`; the path methods above; `addPath(path)` |
| `ImageData` | `new ImageData(w, h)`, `width`, `height`, `data.set(bytes, offset?)` of a `Uint8Array` or `Uint8ClampedArray`, `new Uint8Array(image.data)` (a copy of the pixels) |

On `wasm32` each operation calls the page's own canvas, so the program draws exactly what the browser draws, text included. Where the page has no `document` (a worker), `document.createElement('canvas')` makes an `OffscreenCanvas`.

Natively a canvas is a [tiny-skia](https://github.com/linebender/tiny-skia) bitmap, drawn as the HTML specification describes:

- path points are transformed when they are added;
- styles, line widths and dashes apply in the user space of the current transform;
- gradients are placed in that space;
- `getImageData` and `putImageData` convert between the premultiplied bitmap and straight alpha;
- `toDataURL` and `toBlob` encode PNG (the type every canvas supports, whatever type is asked for);
- invalid colors, widths and enumerated values are ignored;
- non-finite arguments do nothing;
- the browsers' `IndexSizeError`, `SyntaxError` and `InvalidStateError` DOMExceptions are thrown where they throw them.

Colors are serialized as browsers serialize them (`#rrggbb`, `rgba(r, g, b, a)`). Anti-aliased edges can differ from Skia's in the last bits of coverage: `test/canvas.test.mjs` checks the native drawings against Skia (@napi-rs/canvas) pixel by pixel within that tolerance.

Text needs fonts, which a native program does not have, so `fillText`, `strokeText` and `measureText` throw a `NotSupportedError` natively. They work on `wasm32`. The rest of the DOM fails at conversion. That includes other elements, `document` members other than `createElement('canvas')`, `window` members, images (`new Image()`, `createImageBitmap`) and patterns. So does other `ImageData.data` use.

## What fails closed

Everything not listed above fails at conversion, among them:

- Web Crypto: algorithm names (other than `digest`'s) and key formats computed at run time other than from a union of string literals, algorithm objects that are not literals (or `const` locals used only as `crypto.subtle` arguments), members of `key.algorithm` other than those above, Node.js's experimental algorithms (`Ed448`, `X448`, `AES-OCB`, `ChaCha20-Poly1305`, KMAC, ML-DSA, ML-KEM, Argon2), a `cSHAKE128`/`cSHAKE256` digest with a `length`, and importing or exporting PBKDF2/HKDF keys as JWK;
- `structuredClone` transfer lists other than `[x.buffer]` of the typed array local `x` it clones under the rules in [`structuredClone`](#structuredclone), and of the values listed above;
- `TextDecoder` for Shift_JIS, EUC-JP, Big5, EUC-KR and ISO-2022-JP with a label of type `string` (literals and unions of literals are supported; see [`TextDecoder`](#textdecoder));
- `AbortSignal` events other than `abort` listeners and `onabort`, the stream forms listed under [Streams](#streams), workers, other `performance` members (besides `now()`, `timeOrigin` and the [user timing](#timers-and-performance-now) functions), the DOM beyond [canvas](#canvas) (and canvas on the Node.js target), and Node.js built-in modules other than the `node:assert`, `node:buffer`, `node:crypto`, `node:events`, `node:fs`, `node:os`, `node:path`, `node:querystring`, `node:readline`, `node:readline/promises`, `node:stream`, `node:timers/promises`, `node:url`, `node:util` and `node:zlib` functions above (`node:worker_threads` among the rest).

### Compression

Node.js compresses with its bundled zlib, Chromium's fork of zlib 1.3.1 (`process.versions.zlib` is `1.3.1-e00f703` in Node.js 24.14.1). Its output differs from stock zlib's: Chromium hashes four bytes with a multiplication (`insert_string.h`) instead of zlib's rolling hash of three, uses at least 15 hash bits, and fills the window to match. Its SIMD code (Adler-32, CRC-32, sliding the hash table) only changes speed, and the hash no longer depends on the processor, so the bytes are the same on every machine. No Rust crate produces them: zlib-rs 0.6.9 (a port of zlib-ng) matched 419 of 660 inputs, stock zlib 1.3.1 406. The runtime (`deflater` in native/src/host/zlib.rs) is therefore a statement-for-statement port of the deflate in Node.js's `deps/zlib` (`deflate.c`, `trees.c` and Chromium's hash), driven as Node.js drives it: the synchronous functions deflate with `Z_FINISH` into 16 KiB chunks; the callback forms and `CompressionStream` deflate each write without flushing and then finish. The gzip header names the system zlib was built for, as Node.js's does (10 on Windows, 19 on macOS, 3 elsewhere). Checked byte for byte against Node.js on 2,500 generated inputs (random bytes, text, small alphabets, empty to 2 MB) over every level, strategy, window size and memory level, plus streamed writes (`test/zlib-compress.test.mjs`). A Linux build of Node.js that links the system's zlib instead (some distributions' packages) can produce other bytes; the runtime matches the official builds.

Node.js compresses Brotli with its bundled Brotli 1.2.0 (`deps/brotli`, `process.versions.brotli`). The `brotli` crate 8.0.4 (a port of an older encoder) produced Node.js's bytes for 110 of 200 inputs over qualities 0 to 11 and for 51 of 60 at the default quality 11, so the runtime (`brotli_encoder` in native/src/host/zlib.rs) ports the C encoder (`c/enc`) statement for statement, with its float and double arithmetic in the C's order; the static dictionary is brotli-decompressor's copy of the same data. Node.js drives it as it drives zlib: `brotliCompressSync` writes the data once with `BROTLI_OPERATION_FINISH`; `brotliCompress` and `CompressionStream('brotli')` write each piece with `BROTLI_OPERATION_PROCESS` and then finish, in passes of at most one 16 KiB chunk. Every quality (0 to 11) is exact, with and without `BROTLI_PARAM_LARGE_WINDOW`: checked against Node.js 24.14.1 on Windows x64 on about 8,500 generated inputs (random bytes, source text, runs, small alphabets, repeats at long distances; empty to 3 MB, over 1.7 GB in all) with random windows, modes, block sizes, size hints, literal context modeling and distance parameters, and on streamed writes, and with large windows on about 1,300 more (windows of 10 to 30 bits, size hints over 1 MiB, inputs to 50 MB with repeats over 16 MiB back), where the encoder adds a rolling hash for long distances to its hasher (H35, H55 and H65) (`scripts/brotli-compare.mjs` runs such a comparison, with `--large` for large windows; `test/zlib-compress.test.mjs` keeps a fixed sample). Its speed is Node.js's: about 2.5 ms per MB at qualities 0 and 1 (Node.js 2.1), 19 at 2 to 9 (Node.js 20), and 0.9 s per MB at 10 and 11 (the same). It adds about 11,000 lines to the generated Rust and about 450 KB to a release binary.

The encoder picks some hashers by platform, as the C does: Node.js for Windows x64 uses its SIMD hashers up to quality 7, its other builds up to quality 6, so quality 7 with a window over 16 bits gives other bytes on Windows than on Linux or macOS. Compiled code follows the platform it is built for (a `wasm32` build takes the non-Windows choice). Only the Windows x64 build was checked against Node.js; on arm64, a C compiler that fuses multiplications and additions could change Node.js's float arithmetic at the higher qualities, which the port does not do.

Node.js 24.14.1 bundles zstd 1.5.7 (`process.versions.zstd`), and Zstandard in compiled code is the same C library: zstd-sys 2.0.16 builds zstd 1.5.7 with Node.js's options (multithreading on, legacy formats and assembly off), and `zstd_codec` in native/src/host/zlib.rs drives it through zstd-safe as Node.js's stream drives it. `zstdCompressSync` makes one `ZSTD_compressStream2` call with `ZSTD_e_end` per pass, `zstdCompress` writes the data with `ZSTD_e_continue` and then ends the frame with an empty `ZSTD_e_end` write, and each pass gets the room left in Node.js's 16 KiB output chunk; the two forms can give different bytes for the same data, as in Node.js. Driven with one output buffer as large as the data instead, zstd gives other bytes for about one input in ten, so the chunking matters. Checked against Node.js 24.14.1 on Windows x64 on 9,400 cases (`scripts/zstd-compare.mjs`; `test/zlib-zstd.test.mjs` keeps a fixed sample): the four functions over random bytes, source text, runs, small alphabets and long-distance repeats (empty to 2 MB, over 1.2 GB in all) with random levels (-7 to 22 and out of range), windows, hash, chain and search sizes, strategies, long distance matching, frame flags, worker counts, job sizes and pledged sizes, and frames whole, cut short, damaged, followed by garbage or by more frames; bytes, errors and refused parameters all matched. It runs at Node.js's speed. Because zstd is C, a program that uses Zstandard needs a C compiler to build (on Windows, MSVC; the `cc` crate finds it). On `wasm32` there is no C build: the functions call Node.js's own `node:zlib` (`process.getBuiltinModule`), so a `wasm32` build runs them only in Node.js, and `--target browser` rejects them. The stream classes (`createZstdCompress`, `createZstdDecompress`) make the same calls, one per pass of the stream, with the flush Node.js's `ZlibBase` chooses for each chunk, so their output is Node.js's whatever the writes; `test/zlib-streams.test.mjs` compares them with Node.js.
