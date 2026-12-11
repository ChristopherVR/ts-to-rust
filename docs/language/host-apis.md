---
title: Host APIs
---

# Host APIs


Host APIs are the parts of a JavaScript runtime that ECMAScript does not define: `atob`, `structuredClone`, Web Crypto and the like. The compiler implements them in a **host platform layer**: each API is a runtime module under `native/src/host/`, built on a widely used, vetted Rust crate where one is needed, embedded in the generated module only when the program uses it, and tested against Node.js byte for byte (known test vectors plus randomized cross-checks; see `test/host-apis.test.mjs`).

Packages are not part of this layer: they are compiled from source (see [Modules and packages](../modules/index.md)).

## How it works

`src/host.mjs` recognizes each supported form by the standard library declaration the type checker resolves it to (not by name alone), and lowers it to a `host` operation of the IR. The emitter (`native/src/emitter/host.rs`) calls the operation's runtime function and embeds the runtime fragment it needs. Each fragment names the crates it needs, at exact versions; the generated module lists them in its header and the command line writes them to `<output>.deps.toml` (see [Generated code](../generated-code.md#cargo-dependencies)). A program that uses no host API, or only std-only ones, needs no crate.

| Runtime | Provides | Crates |
|---|---|---|
| `__tsr_host_base64` | `atob`, `btoa` | none (std) |
| `__tsr_host_buffer` | `new Uint8Array(buffer, offset, length)` of an `ArrayBuffer` result | none (std) |
| `__tsr_host_crypto`, random part | `crypto.getRandomValues`, `crypto.randomUUID` | `getrandom = "=0.3.4"` |
| `__tsr_host_crypto`, subtle part | `crypto.subtle` | `sha1 = "=0.10.7"`, `sha2 = "=0.10.9"`, `hmac = "=0.12.1"`, `aes = "=0.8.4"`, `cbc = "=0.1.2"` (feature `alloc`) |
| (inline) | `structuredClone` | none |

### Feature detection

The compiled program's host has these APIs, as Node.js does: `typeof globalThis.crypto` is `'object'`, `typeof crypto.getRandomValues` is `'function'`, and `globalThis.crypto?.subtle` and `crypto?.getRandomValues` test true. These fold at compile time, so a detection branch for a missing API is not compiled. Other non-ECMAScript globals (`document`, `window`, `process`, ...) are absent: `typeof globalThis.document` is `'undefined'` (see [host detection](control-flow.md)).

### Async operations and the event loop

Async host operations return the compiler's `Promise` and settle on the embedded event loop (see [Async functions and promises](async.md)) when Node.js's do:

- an argument error that Node.js reports before its first `await` (an unknown digest name, an invalid key length, an IV of the wrong length) rejects the returned promise at once;
- the errors Node.js reports one job later (a key without the needed usage or of another algorithm) reject one job later;
- a finished operation (a digest, a ciphertext, a failed decryption) settles in a **host task**, a macrotask as a completion from Node.js's thread pool is.

Host tasks run in the order their operations started, before the virtual clock moves to the next timer: a host operation takes no virtual time. (In Node.js a completion races a timer that is already due; compiled code always runs timers already due first, then host tasks.) Work that runs on another thread (file and network I/O, see [What fails closed](#what-fails-closed)) queues its completion the same way, so it never runs in the middle of a job. CPU-bound work (digests, ciphers) runs when the operation starts and only its completion is queued, which nothing can observe.

## Base64: `atob` and `btoa`

`atob(text)` is HTML's forgiving-base64 decode: ASCII whitespace (tab, line feed, form feed, carriage return, space) is ignored, `=` padding is optional but must complete the last group when present, and leftover bits are dropped. `btoa(text)` encodes a string of code units up to U+00FF. Both throw Node.js's errors:

- `InvalidCharacterError: Invalid character` for a character outside the alphabet (or above U+00FF for `btoa`), misplaced or excess padding;
- `InvalidCharacterError: The string to be decoded is not correctly encoded.` when one character is left over.

The decision order matches Node.js (simdutf) on 200,000 random inputs. A `catch` sees the error's `name` and `message`; `instanceof DOMException` is not supported.

## `structuredClone`

`structuredClone(value)` of a value whose type is made of numbers, booleans, strings, `bigint`s, typed arrays, arrays, records, dictionaries, `Map`s, `Set`s, primitive unions and optional values: an owned deep copy. Compiled values never share (see [the value model](../how-it-works.md#values-and-handles)), so a copy is exactly what JavaScript's clone is; `-0`, `NaN` and property order are kept.

Fails at conversion: the `options` argument (transfer lists), and values whose clone differs from the original in JavaScript or throws: functions (`DataCloneError`), class instances (the clone is a plain object without the prototype), `Date`s, promises, errors, symbols and host objects.

## Web Crypto

### `crypto.getRandomValues`

`crypto.getRandomValues(array)` fills a `Uint8Array`, `Uint32Array` or `Int32Array` with random values from the operating system (`getrandom`):

- as a statement on a local (or a parameter the function changes, which callers lend mutably, as for `bytes.fill`);
- as a value of a fresh array: `crypto.getRandomValues(new Uint32Array(1))[0]`.

More than 65,536 bytes throws `QuotaExceededError: The requested length exceeds 65,536 bytes`. Multi-byte elements are assembled in native byte order, as a typed array over random bytes is.

### `crypto.randomUUID`

A random version 4 UUID in lowercase hexadecimal.

### `crypto.subtle`

`crypto.subtle` is a value (`SubtleCrypto`, a zero-sized handle) that can be stored in locals and returned, as `getSubtle()`-style helpers do; `CryptoKey`s are shared handles compared by identity. Supported:

| Call | Notes |
|---|---|
| `digest(algorithm, data)` | `SHA-1`, `SHA-256`, `SHA-384`, `SHA-512`. The name is a string (or `{ name }`) computed at run time, matched ignoring ASCII case; another name rejects with `NotSupportedError: Unrecognized algorithm name`. |
| `importKey('raw', key, { name: 'AES-CBC' }, extractable, usages)` | 128-, 192- and 256-bit keys. Usages outside `encrypt`, `decrypt`, `wrapKey`, `unwrapKey`, a key of another length and empty usages reject with Node.js's `SyntaxError`/`DataError` messages, in Node.js's order. |
| `importKey('raw', key, { name: 'HMAC', hash }, extractable, usages)` | `hash` is a string or `{ name }` computed at run time. Usages `sign`/`verify`; an empty key rejects with `DataError: Zero-length key is not supported`. |
| `encrypt({ name: 'AES-CBC', iv }, key, data)` / `decrypt(...)` | PKCS #7 padding, as Web Crypto always uses. A 16-byte IV is required; a decryption whose padding or length is invalid rejects with `OperationError: The operation failed for an operation-specific reason`. |
| `sign('HMAC', key, data)` / `verify('HMAC', key, signature, data)` | `verify` compares in constant time; a signature of another length is `false`. |

Algorithm names other than `digest`'s must be string literals (or `{ name: '...' }` literals), and usages an array literal, so the operation is known at compile time. The results are `ArrayBuffer`s; see the next section.

### `ArrayBuffer` results

An `ArrayBuffer` in compiled code is only ever the result of a host operation, represented by its bytes (`new ArrayBuffer(n)` is not supported). Views of it are exact as long as there is only one: `new Uint8Array(await subtle.digest(...))`, or `new Uint8Array(buffer, offset, length)` of a local or parameter that is read once (reads of `byteLength` aside), outside loops and closures of its own scope. Reading the same buffer twice, or in a loop, fails at conversion (two views would share memory in JavaScript). An offset or length outside the buffer panics with V8's `RangeError` message and fails at conversion inside a `try` block with a `catch` clause.

## What fails closed

Everything not listed above fails at conversion, among them:

- Web Crypto: AES-GCM, AES-CTR, AES-KW, PBKDF2, HKDF, RSA, ECDSA, Ed25519, `generateKey`, `deriveBits`, `deriveKey`, `exportKey`, `wrapKey`, formats other than `'raw'`, `CryptoKey` properties (`algorithm`, `usages`, ...), and algorithm parameters computed at run time;
- `getRandomValues` of float arrays, `BigInt64Array`s or arrays that are neither fresh nor a changeable local;
- `structuredClone` with options, and of the values listed above;
- `fetch`, `Request`/`Response`, `Blob`, streams (`ReadableStream`, `DecompressionStream`, `CompressionStream`), workers, `OffscreenCanvas`, `setInterval`/`clearTimeout`, `performance.now`, Node.js built-in modules (`node:fs`, `node:zlib`, `node:crypto`, ...) and the DOM.
