// The host platform layer, front end (see docs/language/host-apis.md).
//
// Host APIs that are not ECMAScript (`atob`, `structuredClone`, Web Crypto) lower to `host` IR
// operations, implemented by runtime modules under native/src/host/ on vetted crates (see
// native/src/emitter/host.rs for the operations and the crates). Only the forms listed here
// are recognized, by the standard library declarations the checker resolves them to; anything
// else about a host object fails at conversion.
//
// The target is a host with these APIs (as Node.js is): feature detection of them
// (`typeof globalThis.crypto`, `crypto?.getRandomValues`) folds to present, while other
// non-ECMAScript globals stay absent (see `hostTypeof` in transpile.mjs).
import { dirname, resolve } from 'node:path';
import { TREE } from './tree-copies.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { ENCODINGS, FIRST_SINGLE_BYTE, encodingOfLabel } from './host-encoding.mjs';
import { TABLE_ENCODINGS, decodingTable } from './legacy-text.mjs';

const K = ts.SyntaxKind;
import { BROWSER_GLOBALS, CANVAS_TYPES, createCanvas } from './canvas.mjs';
import { isProcessListenerMethod, lowerProcessListener } from './process-events.mjs';
import { stepOf } from './generators.mjs';
import { lowerStdio } from './stdio.mjs';
import { STDIN_OPS } from './node-streams-stdin.mjs';
import { PROCESS_INFO_OPS, PROCESS_LOOP_OPS } from './process-info.mjs';

// Host objects by their standard library interface, and their members (`typeof` results).
const HOST_TYPES = new Map([
  ['Blob', { type: 'host<blob>', members: { size: 'number', type: 'string', slice: 'function',
    text: 'function', bytes: 'function', arrayBuffer: 'function' } }],
  ['Buffer', { type: 'host<buffer>', members: { length: 'number', byteLength: 'number',
    slice: 'function', subarray: 'function', toString: 'function' } }],
  ['Crypto', { type: 'host<crypto>', members: { subtle: 'object', getRandomValues: 'function', randomUUID: 'function' } }],
  ['SubtleCrypto', { type: 'host<subtle>', members: { digest: 'function', importKey: 'function', exportKey: 'function',
    generateKey: 'function', deriveBits: 'function', deriveKey: 'function', encrypt: 'function',
    decrypt: 'function', sign: 'function', verify: 'function' } }],
  ['CryptoKey', { type: 'host<cryptokey>', members: { type: 'string', extractable: 'boolean', usages: 'object', algorithm: 'object' } }],
  ['CryptoKeyPair', { type: 'host<cryptokeypair>', members: { publicKey: 'object', privateKey: 'object' } }],
  ['AbortController', { type: 'host<abortcontroller>', members: { signal: 'object', abort: 'function' } }],
  ['AbortSignal', { type: 'host<abortsignal>', members: { aborted: 'boolean', throwIfAborted: 'function',
    addEventListener: 'function', removeEventListener: 'function' } }],
  // `performance.now()` and the user timing functions (see `performanceExpression`); the object
  // is not a value.
  ['Performance', { members: { now: 'function', timeOrigin: 'number', mark: 'function', measure: 'function',
    getEntries: 'function', getEntriesByName: 'function', getEntriesByType: 'function', clearMarks: 'function',
    clearMeasures: 'function' } }],
  ...['PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure'].map(name => [name, { type: 'host<perfentry>',
    members: { name: 'string', entryType: 'string', startTime: 'number', duration: 'number' } }]),
  // Node.js's `process`: its members are read where they are used (see `processExpression`).
  ['Process', { members: { argv: 'object', env: 'object', cwd: 'function', platform: 'string', arch: 'string', pid: 'number', version: 'string',
    versions: 'object', exit: 'function', getBuiltinModule: 'function', memoryUsage: 'function', cpuUsage: 'function',
    resourceUsage: 'function', emitWarning: 'function', uptime: 'function', ppid: 'number', title: 'string', execPath: 'string',
    argv0: 'string' } }],
  // Intl formatters held as values (src/transpile.mjs, `formatterValue`).
  ['NumberFormat', { type: 'host<numberformat>', members: { format: 'function', formatToParts: 'function',
    formatRange: 'function', formatRangeToParts: 'function', resolvedOptions: 'function' } }],
  ['PluralRules', { type: 'host<pluralrules>', members: { select: 'function', selectRange: 'function', resolvedOptions: 'function' } }],
  ['ListFormat', { type: 'host<listformat>', members: { format: 'function', formatToParts: 'function', resolvedOptions: 'function' } }],
  ['DisplayNames', { type: 'host<displaynames>', members: { of: 'function', resolvedOptions: 'function' } }],
  ['Collator', { type: 'host<collator>', members: { compare: 'function', resolvedOptions: 'function' } }],
  ['Segmenter', { type: 'host<segmenter>', members: { segment: 'function', resolvedOptions: 'function' } }],
  ['RelativeTimeFormat', { type: 'host<relativetimeformat>', members: { format: 'function', formatToParts: 'function', resolvedOptions: 'function' } }],
  ['DateTimeFormat', { type: 'host<datetimeformat>', members: { format: 'function', formatToParts: 'function',
    formatRange: 'function', formatRangeToParts: 'function', resolvedOptions: 'function' } }],
  ['TextDecoder', { type: 'host<textdecoder>', members: { decode: 'function', encoding: 'string', fatal: 'boolean', ignoreBOM: 'boolean' } }],
  ['URL', { type: 'host<url>', members: { href: 'string', origin: 'string', protocol: 'string', username: 'string',
    password: 'string', host: 'string', hostname: 'string', port: 'string', pathname: 'string', search: 'string',
    hash: 'string', searchParams: 'object', toString: 'function', toJSON: 'function' } }],
  ['URLSearchParams', { type: 'host<urlsearchparams>', members: { append: 'function', delete: 'function', get: 'function',
    getAll: 'function', has: 'function', set: 'function', sort: 'function', toString: 'function', size: 'number',
    forEach: 'function', keys: 'function', values: 'function', entries: 'function' } }],
  ['Response', { type: 'host<response>', members: { status: 'number', ok: 'boolean', statusText: 'string', url: 'string',
    redirected: 'boolean', headers: 'object', bodyUsed: 'boolean', body: 'object', text: 'function', arrayBuffer: 'function',
    bytes: 'function', json: 'function', blob: 'function', clone: 'function', type: 'string' } }],
  ['Request', { type: 'host<request>', members: { url: 'string', method: 'string', headers: 'object',
    bodyUsed: 'boolean', clone: 'function', text: 'function', arrayBuffer: 'function', bytes: 'function',
    json: 'function', blob: 'function' } }],
  ['RequestInit', { type: 'host<requestinit>', members: {} }],
  ['ReadableStream', { type: 'host<bodystream>', members: { locked: 'boolean', getReader: 'function', cancel: 'function' } }],
  ['ReadableStreamDefaultReader', { type: 'host<bodyreader>', members: { read: 'function', cancel: 'function',
    releaseLock: 'function' } }],
  ['Headers', { type: 'host<headers>', members: { append: 'function', delete: 'function', get: 'function',
    getSetCookie: 'function', has: 'function', set: 'function', keys: 'function', values: 'function',
    entries: 'function', forEach: 'function' } }],
  ['FormData', { type: 'host<formdata>', members: { append: 'function', delete: 'function', get: 'function',
    getAll: 'function', has: 'function', set: 'function', keys: 'function', values: 'function',
    entries: 'function', forEach: 'function' } }],
  // node:crypto's hash objects (src/host-node.d.ts or `@types/node`).
  ['Hash', { type: 'host<hash>', members: { update: 'function', digest: 'function', copy: 'function' } }],
  ['Hmac', { type: 'host<hash>', members: { update: 'function', digest: 'function' } }],
  ['Stats', { type: 'host<stats>', members: { isFile: 'function', isDirectory: 'function',
    isSymbolicLink: 'function', size: 'number', mtimeMs: 'number', atimeMs: 'number',
    ctimeMs: 'number', birthtimeMs: 'number', mtime: 'object', atime: 'object',
    ctime: 'object', birthtime: 'object' } }],
  ['Dirent', { type: 'host<dirent>', members: { name: 'string', parentPath: 'string', path: 'string',
    isFile: 'function', isDirectory: 'function', isSymbolicLink: 'function' } }],
  ['SpawnSyncReturns', { type: 'host<spawnsyncresult>', members: { pid: 'number', stdout: 'object',
    stderr: 'object', status: 'number', error: 'object' } }],
  ...CANVAS_TYPES,
]);
// The globals only the browser target has (`--target browser`, see src/canvas.mjs).
const BROWSER_NAMES = new Set(BROWSER_GLOBALS.map(([name]) => name));
// Host globals and their `typeof`; objects name their interface in HOST_TYPES.
const HOST_GLOBALS = new Map([
  ['Blob', { typeof: 'function' }],
  ['Buffer', { typeof: 'function' }],
  ['crypto', { typeof: 'object', interface: 'Crypto' }],
  ['atob', { typeof: 'function' }],
  ['btoa', { typeof: 'function' }],
  ['structuredClone', { typeof: 'function' }],
  ['encodeURIComponent', { typeof: 'function' }],
  ['encodeURI', { typeof: 'function' }],
  ['decodeURIComponent', { typeof: 'function' }],
  ['decodeURI', { typeof: 'function' }],
  ['performance', { typeof: 'object', interface: 'Performance' }],
  ['AbortController', { typeof: 'function' }],
  ['AbortSignal', { typeof: 'function' }],
  ['DOMException', { typeof: 'function' }],
  ['process', { typeof: 'object', interface: 'Process' }],
  ['URL', { typeof: 'function' }],
  ['URLSearchParams', { typeof: 'function' }],
  ['fetch', { typeof: 'function' }],
  ['Response', { typeof: 'function' }],
  ['Headers', { typeof: 'function' }],
  ['FormData', { typeof: 'function' }],
  ['Request', { typeof: 'function' }],
]);
// The interfaces of fetch the host layer provides (see `fetchExpression`).
const FETCH_INTERFACES = new Set(['Response', 'Request', 'Headers', 'FormData', 'ReadableStream', 'ReadableStreamDefaultReader']);
// Interfaces Node.js's declarations (`@types/node`, undici's types) declare beside the DOM's.
const NODE_DECLARED = new Set(['Blob', 'Response', 'Headers', 'FormData', 'Request', 'RequestInit', 'ReadableStream',
  'ReadableStreamDefaultReader', 'Stats', 'Dirent', 'SpawnSyncReturns', 'Hash', 'Hmac', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure']);
// `process.versions` of the Node.js release the host layer is verified against.
const NODE_VERSIONS = Object.freeze({ node: '24.14.1', acorn: '8.15.0', ada: '3.4.2', amaro: '1.1.7', ares: '1.34.6',
  brotli: '1.2.0', cldr: '48.0', icu: '78.2', llhttp: '9.3.0', merve: '1.0.0', modules: '137', napi: '10', nbytes: '0.1.1',
  ncrypto: '0.0.1', nghttp2: '1.68.0', openssl: '3.5.5', simdjson: '4.2.4', simdutf: '6.4.0', sqlite: '3.51.2', tz: '2025c',
  undici: '7.24.4', unicode: '17.0', uv: '1.51.0', uvwasi: '0.0.23', v8: '13.6.233.17-node.44', zlib: '1.3.1-e00f703',
  zstd: '1.5.7' });
const versionsDict = (optional = false) => ({
  kind: 'dictliteral',
  type: optional ? 'dict<optionaltext>' : 'dict<text>',
  entries: Object.entries(NODE_VERSIONS).map(([key, value]) => {
    const lit = { kind: 'textliteral', units: Array.from(value, ch => ch.charCodeAt(0)) };
    return {
      key: Array.from(key, ch => ch.charCodeAt(0)),
      value: optional ? { kind: 'some', value: lit } : lit,
    };
  }),
});
// A URL's components, by the number the runtime names them with (`origin` cannot be set).
const URL_COMPONENTS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname',
  'search', 'hash'];
// The Node.js version the compiled program's host is (`process.version`): the one the host layer
// is verified against.
const NODE_VERSION = 'v24.14.1';
// Methods that change an array in place (`process.argv` is a new array each time it is read).
const ARRAY_MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
// Global functions from one string to a string (that can throw).
const TEXT_FUNCTIONS = new Set(['atob', 'btoa', 'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI']);
// Key usages by the code the runtime knows them by.
const USAGES = { encrypt: 1, decrypt: 2, sign: 3, verify: 4, deriveKey: 5, deriveBits: 6, wrapKey: 7, unwrapKey: 8 };
const TYPED = new Map([
  ['Int8Array', 'typed<i8>'],
  ['Uint8Array', 'typed<u8>'],
  ['Uint8ClampedArray', 'typed<u8c>'],
  ['Int16Array', 'typed<i16>'],
  ['Uint16Array', 'typed<u16>'],
  ['Int32Array', 'typed<i32>'],
  ['Uint32Array', 'typed<u32>'],
  ['BigInt64Array', 'typed<i64>'],
  ['BigUint64Array', 'typed<u64>'],
]);
// The float arrays `getRandomValues` takes, to throw Node.js's TypeMismatchError.
const FLOAT_TYPED = new Map([['Float16Array', 'typed<f16>'], ['Float32Array', 'typed<f32>'], ['Float64Array', 'typed<f64>']]);

// The Node.js built-in modules the layer provides, and the declarations of them it adds to a
// program without `@types/node` (they declare only the supported functions).
const PATH_MODULES = new Set(['node:path', 'path', 'node:path/posix', 'path/posix', 'node:path/win32', 'path/win32']);
// `import process from 'node:process'` names the global `process`.
const PROCESS_MODULES = new Set(['node:process', 'process']);
const HOST_MODULES = new Set(['node:fs', 'fs', 'node:fs/promises', 'fs/promises', 'node:url', 'url',
  'node:os', 'os', 'buffer', 'node:buffer', 'node:crypto', 'crypto', 'node:zlib', 'zlib',
  'node:child_process', 'child_process', ...PATH_MODULES, ...PROCESS_MODULES]);
// Node.js's milestones (`performance.nodeTiming`), which `performance.measure` reads by name.
const MILESTONES = ['nodeStart', 'v8Start', 'environment', 'loopStart', 'loopExit', 'bootstrapComplete'];
// The decompressions of node:zlib, by the mode the runtime (native/src/host/zlib.rs) takes.
const ZLIB_DECOMPRESSIONS = new Map([['inflateSync', 0], ['inflateRawSync', 1], ['gunzipSync', 2], ['unzipSync', 3]]);
// Their callback forms (`brotliDecompress` has a runtime of its own).
const ZLIB_CALLBACKS = new Map([['inflate', 0], ['inflateRaw', 1], ['gunzip', 2], ['unzip', 3], ['brotliDecompress', undefined]]);
// The compressions of node:zlib and their callback forms, by the mode the runtime takes.
const ZLIB_COMPRESSIONS = new Map([['deflateSync', 0], ['deflateRawSync', 1], ['gzipSync', 2]]);
const ZLIB_COMPRESSION_CALLBACKS = new Map([['deflate', 0], ['deflateRaw', 1], ['gzip', 2]]);
// The options of a compression: Node.js's range and default for each.
const ZLIB_OPTIONS = { level: [-1, 9, -1], windowBits: [8, 15, 15], memLevel: [1, 9, 8], strategy: [0, 4, 0] };
// node:zlib's `constants` an option may name.
const ZLIB_CONSTANTS = { Z_NO_COMPRESSION: 0, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1,
  Z_FILTERED: 1, Z_HUFFMAN_ONLY: 2, Z_RLE: 3, Z_FIXED: 4, Z_DEFAULT_STRATEGY: 0, Z_MIN_WINDOWBITS: 8,
  Z_MAX_WINDOWBITS: 15, Z_DEFAULT_WINDOWBITS: 15, Z_MIN_MEMLEVEL: 1, Z_MAX_MEMLEVEL: 9, Z_DEFAULT_MEMLEVEL: 8,
  Z_MIN_LEVEL: -1, Z_MAX_LEVEL: 9, Z_DEFAULT_LEVEL: -1 };
// node:zlib's Brotli encoder `constants` a parameter's key or value may name.
const BROTLI_CONSTANTS = { BROTLI_OPERATION_PROCESS: 0, BROTLI_OPERATION_FLUSH: 1, BROTLI_OPERATION_FINISH: 2,
  BROTLI_OPERATION_EMIT_METADATA: 3, BROTLI_PARAM_MODE: 0, BROTLI_MODE_GENERIC: 0, BROTLI_MODE_TEXT: 1, BROTLI_MODE_FONT: 2,
  BROTLI_DEFAULT_MODE: 0, BROTLI_PARAM_QUALITY: 1, BROTLI_MIN_QUALITY: 0, BROTLI_MAX_QUALITY: 11, BROTLI_DEFAULT_QUALITY: 11,
  BROTLI_PARAM_LGWIN: 2, BROTLI_MIN_WINDOW_BITS: 10, BROTLI_MAX_WINDOW_BITS: 24, BROTLI_LARGE_MAX_WINDOW_BITS: 30,
  BROTLI_DEFAULT_WINDOW: 22, BROTLI_PARAM_LGBLOCK: 3, BROTLI_MIN_INPUT_BLOCK_BITS: 16, BROTLI_MAX_INPUT_BLOCK_BITS: 24,
  BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: 4, BROTLI_PARAM_SIZE_HINT: 5, BROTLI_PARAM_LARGE_WINDOW: 6,
  BROTLI_PARAM_NPOSTFIX: 7, BROTLI_PARAM_NDIRECT: 8 };
// node:zlib's Zstandard `constants` a parameter's key or value may name.
const ZSTD_CONSTANTS = { ZSTD_e_continue: 0, ZSTD_e_flush: 1, ZSTD_e_end: 2, ZSTD_fast: 1, ZSTD_dfast: 2,
  ZSTD_greedy: 3, ZSTD_lazy: 4, ZSTD_lazy2: 5, ZSTD_btlazy2: 6, ZSTD_btopt: 7, ZSTD_btultra: 8, ZSTD_btultra2: 9,
  ZSTD_c_compressionLevel: 100, ZSTD_c_windowLog: 101, ZSTD_c_hashLog: 102, ZSTD_c_chainLog: 103, ZSTD_c_searchLog: 104,
  ZSTD_c_minMatch: 105, ZSTD_c_targetLength: 106, ZSTD_c_strategy: 107, ZSTD_c_enableLongDistanceMatching: 160,
  ZSTD_c_ldmHashLog: 161, ZSTD_c_ldmMinMatch: 162, ZSTD_c_ldmBucketSizeLog: 163, ZSTD_c_ldmHashRateLog: 164,
  ZSTD_c_contentSizeFlag: 200, ZSTD_c_checksumFlag: 201, ZSTD_c_dictIDFlag: 202, ZSTD_c_nbWorkers: 400,
  ZSTD_c_jobSize: 401, ZSTD_c_overlapLog: 402, ZSTD_d_windowLogMax: 100, ZSTD_CLEVEL_DEFAULT: 3 };
// The Zstandard functions of node:zlib: whether each compresses, and whether it takes a callback.
const ZSTD_FUNCTIONS = new Map([['zstdCompressSync', [true, false]], ['zstdCompress', [true, true]],
  ['zstdDecompressSync', [false, false]], ['zstdDecompress', [false, true]]]);
// The digests of node:crypto, by the index the runtime (native/src/host/node_crypto.rs) takes,
// and the names OpenSSL (so Node.js) knows each by, matched without regard to case.
const NODE_DIGESTS = [
  ['md5', 'rsa-md5', 'md5withrsaencryption', 'ssl3-md5'],
  ['sha1', 'sha-1', 'rsa-sha1', 'sha1withrsaencryption', 'ssl3-sha1', 'rsa-sha1-2'],
  ['sha224', 'sha-224', 'rsa-sha224', 'sha224withrsaencryption'],
  ['sha256', 'sha-256', 'rsa-sha256', 'sha256withrsaencryption'],
  ['sha384', 'sha-384', 'rsa-sha384', 'sha384withrsaencryption'],
  ['sha512', 'sha-512', 'rsa-sha512', 'sha512withrsaencryption'],
  ['sha512-224', 'sha-512/224', 'rsa-sha512/224', 'sha512-224withrsaencryption'],
  ['sha512-256', 'sha-512/256', 'rsa-sha512/256', 'sha512-256withrsaencryption'],
  ['sha3-224', 'rsa-sha3-224', 'id-rsassa-pkcs1-v1_5-with-sha3-224'],
  ['sha3-256', 'rsa-sha3-256', 'id-rsassa-pkcs1-v1_5-with-sha3-256'],
  ['sha3-384', 'rsa-sha3-384', 'id-rsassa-pkcs1-v1_5-with-sha3-384'],
  ['sha3-512', 'rsa-sha3-512', 'id-rsassa-pkcs1-v1_5-with-sha3-512'],
  ['ripemd160', 'ripemd', 'rmd160', 'rsa-ripemd160', 'ripemd160withrsa'],
];
// The Buffer encodings node:crypto's strings may be in (`update(text, encoding)`, `digest(encoding)`).
const CRYPTO_ENCODINGS = new Set(['hex', 'base64', 'base64url', 'latin1', 'binary', 'utf8', 'utf-8', 'ascii',
  'utf16le', 'utf-16le', 'ucs2', 'ucs-2']);
// The functions and constants of `node:path` the layer provides.
const PATH_FUNCTIONS = new Set(['join', 'resolve', 'normalize', 'isAbsolute', 'relative', 'dirname', 'basename', 'extname',
  'parse', 'format', 'toNamespacedPath']);
const PATH_CONSTANTS = new Set(['sep', 'delimiter']);
const PATH_PARTS = ['root', 'dir', 'base', 'ext', 'name'];
// A path module's variant: 0 for POSIX, 1 for Windows, 2 for the platform's.
const pathModuleVariant = specifier => specifier.endsWith('/posix') ? 0 : specifier.endsWith('/win32') ? 1 : 2;
const NODE_DECLARATIONS = fileURLToPath(new URL('./host-node.d.ts', import.meta.url));
const URL_DECLARATIONS = fileURLToPath(new URL('./host-url.d.ts', import.meta.url));
const DATE_DECLARATIONS = fileURLToPath(new URL('./host-date.d.ts', import.meta.url));
export function importMetaField(node) {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const target = ts.skipParentheses(node.expression);
  if (!ts.isMetaProperty(target) || target.keywordToken !== K.ImportKeyword) return undefined;
  const key = ts.isPropertyAccessExpression(node) ? node.name : ts.skipParentheses(node.argumentExpression);
  if (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(key)) return undefined;
  return ['url', 'dirname', 'filename', 'resolve', 'main'].includes(key.text) ? key.text : undefined;
}

export function moduleLocationValue(fileName, name) {
  const file = resolve(fileName);
  return name === 'url' ? pathToFileURL(file).href : name === 'dirname' ? dirname(file) : file;
}
export const isDateDeclarationFile = file => normalized(file.fileName) === normalized(DATE_DECLARATIONS);

export const isHostModule = specifier => HOST_MODULES.has(specifier);
// Whether a host module is imported only as a whole (`import process from 'node:process'`): the
// others also have named imports of their functions.
export const wholeImportsOnly = specifier => PROCESS_MODULES.has(specifier);

// A program's root files: the input, Date, and the layer's Node.js declarations unless the program
// has `@types/node`.
// (`own`: the layer's declarations even with `@types/node`; see src/node-declarations.mjs.)
export function hostRoots(input, options, own = false) {
  const types = !own && ts.resolveTypeReferenceDirective('node', input, options, ts.sys).resolvedTypeReferenceDirective;
  const roots = [input, DATE_DECLARATIONS];
  // unitOptions disables automatic ambient type inclusion. Keep the resolved
  // declarations even when lowering a package removes its reference to Node.
  if (types?.resolvedFileName) return [...roots, types.resolvedFileName];
  // The default libraries include the DOM's, which declares the URL classes.
  const dom = !options.noLib && (!options.lib || options.lib.some(lib => /(^|[\\/])lib\.dom\.d\.ts$/iu.test(lib)));
  return dom ? [...roots, NODE_DECLARATIONS] : [...roots, NODE_DECLARATIONS, URL_DECLARATIONS];
}

// (Asked of the file of every declaration looked at.)
const normalizedPaths = new Map();
const normalized = path => {
  if (!normalizedPaths.has(path)) normalizedPaths.set(path, path.replace(/\\/gu, '/'));
  return normalizedPaths.get(path);
};
const bundledDeclarations = new Set([DATE_DECLARATIONS, NODE_DECLARATIONS, URL_DECLARATIONS].map(normalized));
export const isBundledDeclaration = file => bundledDeclarations.has(normalized(file.fileName));
// A declaration of a Node.js built-in module: the layer's own, or `@types/node`'s.
export const isNodeDeclarationFile = file => normalized(file.fileName) === normalized(NODE_DECLARATIONS)
  || normalized(file.fileName) === normalized(URL_DECLARATIONS)
  || normalized(file.fileName).includes('/node_modules/@types/node/');
const isOwnDeclarationFile = file => normalized(file.fileName) === normalized(URL_DECLARATIONS);
// undici's declarations, which `@types/node` declares fetch's classes with.
const isUndiciDeclarationFile = file => normalized(file.fileName).includes('/node_modules/undici-types/');
// The multi-byte encodings whose decoding matches Node.js's (the others are ICU's own).
const LEGACY_ENCODINGS = new Set(['gbk', 'gb18030']);
// The multi-byte encodings Node.js decodes with ICU's own tables, which the compiler derives
// from its Node.js (src/legacy-text.mjs).
const TEXT_ENCODINGS = new Map([['utf8', false], ['utf-8', false], ['latin1', true]]);

export function createHost(ctx) {
  const { checker, fail, isDefaultLibrary } = ctx;
  // Whether the program listens for `process`'s 'exit' or 'beforeExit'.
  let processEvents = false;
  const strip = node => ctx.stripAssertions(node);
  // The host's globals: with `--target browser` also `document`, `window` and the canvas classes.
  const globals = ctx.browser ? new Map([...HOST_GLOBALS, ...BROWSER_GLOBALS]) : HOST_GLOBALS;
  // The browser's document and window, which the Node.js target does not have.
  const browserOnly = name => !ctx.browser && (name === 'Document' || name === 'Window');

  // Declared by the standard library, or by the layer's own declarations (src/host-url.d.ts
  // for a program without the DOM library). A project with both the DOM library and the
  // Node.js declarations sees each web global (`AbortSignal`, `DOMException`, ...) declared by
  // both: it is the same API.
  const libraryDeclared = symbol => Boolean(symbol?.declarations?.length)
    && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()) || isOwnDeclarationFile(decl.getSourceFile()))
    || Boolean(symbol?.declarations?.some(decl => isDefaultLibrary(decl.getSourceFile())))
      && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()) || isNodeDeclarationFile(decl.getSourceFile()));
  // The host interface a checked type is (by its standard library declaration), if any.
  function hostInterface(type) {
    // `@types/node` names `Buffer<ArrayBuffer>` by an alias (`NonSharedBuffer`).
    const alias = type?.aliasSymbol?.name === 'NonSharedBuffer' ? undefined : type?.aliasSymbol;
    const symbol = alias ?? type?.getSymbol?.() ?? type?.symbol;
    if (NODE_DECLARED.has(symbol?.name) && symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile())
        || isNodeDeclarationFile(decl.getSourceFile()) || isUndiciDeclarationFile(decl.getSourceFile()))) return symbol.name;
    if (symbol?.name === 'Buffer' && symbol.declarations?.every(decl => isNodeDeclarationFile(decl.getSourceFile()))) return 'Buffer';
    return symbol && HOST_TYPES.has(symbol.name) && libraryDeclared(symbol) ? symbol.name : undefined;
  }
  const isArrayBuffer = type => {
    const symbol = type?.getSymbol?.() ?? type?.symbol;
    return symbol?.name === 'ArrayBuffer' && libraryDeclared(symbol) && !type.isUnion?.();
  };
  // A global value (`URL`, possibly imported from `node:url`) declared by the standard library or
  // the Node.js declarations.
  function hostValue(node) {
    node = strip(node);
    if (!ts.isIdentifier(node)) return undefined;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations;
    if (!declarations?.length || !declarations.every(decl => isDefaultLibrary(decl.getSourceFile())
      || isNodeDeclarationFile(decl.getSourceFile()))) return undefined;
    return symbol.name.replace(/_$/u, '');
  }
  const interfaceAt = node => hostInterface(checker.getNonNullableType(checker.getTypeAtLocation(node)));
  // The host interface of a value that cannot be null or undefined.
  const definedInterfaceAt = node => hostInterface(checker.getTypeAtLocation(node));
  // `globalThis` itself (a local of that name would have a declaration).
  const isGlobalThis = node => ts.isIdentifier(node) && node.text === 'globalThis'
    && !checker.getSymbolAtLocation(node)?.declarations?.length;

  // The host global a node reads (`crypto`, `globalThis.crypto`), if any.
  function globalName(node) {
    node = strip(node);
    while (ts.isNonNullExpression(node)) node = strip(node.expression);
    if (ts.isIdentifier(node)) {
      const hostName = hostValue(node);
      if (hostName === 'Buffer' || hostName === 'Blob') return hostName;
      if (['fetch', 'Response', 'Headers', 'FormData', 'Request'].includes(node.text) && fetchDeclared(node)) return node.text;
      return globals.has(node.text) && libraryDeclared(checker.getSymbolAtLocation(node)) ? node.text : undefined;
    }
    if (ts.isPropertyAccessExpression(node) && isGlobalThis(strip(node.expression)) && globals.has(node.name.text)) {
      return node.name.text;
    }
    return undefined;
  }

  // A fetch global (`fetch`, `Response`, `Headers`) by its declarations: the DOM library's,
  // `@types/node`'s or undici's.
  function fetchDeclared(node) {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    return Boolean(declarations?.length) && declarations.every(decl => isDefaultLibrary(decl.getSourceFile())
      || isNodeDeclarationFile(decl.getSourceFile()) || isUndiciDeclarationFile(decl.getSourceFile()));
  }

  // `typeof` of a chain of names from the global object (`['crypto', 'subtle']`): 'object' or
  // 'function' for host APIs, undefined when the layer does not know the path.
  function typeofPath(names) {
    if (names[0] === 'AbortSignal' && names.length === 2
        && ['abort', 'any', 'timeout'].includes(names[1])) return 'function';
    if (names[0] === 'Buffer' && names.length === 2
        && ['alloc', 'from', 'isBuffer', 'isEncoding', 'concat', 'byteLength'].includes(names[1])) return 'function';
    const global = globals.get(names[0]);
    if (!global) return undefined;
    let result = global.typeof;
    let current = global.interface;
    for (const name of names.slice(1)) {
      const member = current && HOST_TYPES.get(current).members[name];
      if (!member) return undefined;
      result = member;
      current = name === 'subtle' ? 'SubtleCrypto' : undefined;
      if (names[0] === 'process' && names.length > 2) return undefined;
    }
    return result;
  }

  // Whether a pure read is a host object or a method of one (always truthy), for conditions
  // such as `crypto?.getRandomValues` or `globalThis.crypto && ...`.
  function truthy(node) {
    node = strip(node);
    if (!ctx.isPure(node)) return undefined;
    // A comparison or arithmetic is never a host object, and a condition tests each side of
    // `&&` and `||` on its own: asking TypeScript for the type of each link in a long chain
    // would check the whole chain again each time.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return undefined;
    if (globalName(node)) return true;
    if (definedInterfaceAt(node) && !browserOnly(definedInterfaceAt(node))) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const owner = definedInterfaceAt(node.expression);
      if (browserOnly(owner)) return undefined;
      if (owner === 'Blob' && ['type', 'size'].includes(node.name.text)) return undefined;
      // Functions and objects are truthy; a value member (`signal.aborted`) depends on its value.
      if (owner && ['function', 'object'].includes(HOST_TYPES.get(owner).members[node.name.text])) return true;
    }
    return undefined;
  }

  // `typeof` of a member of a host object read through a pure expression
  // (`typeof crypto.subtle`, `typeof crypto?.getRandomValues`).
  function memberTypeof(node) {
    node = strip(node);
    if (!ts.isPropertyAccessExpression(node) || !ctx.isPure(node)) return undefined;
    const owner = definedInterfaceAt(node.expression);
    return owner && !browserOnly(owner) ? HOST_TYPES.get(owner).members[node.name.text] : undefined;
  }

  // The compiler type of a checked type the host layer represents.
  function valueType(type) {
    const name = hostInterface(type);
    if (name) return HOST_TYPES.get(name).type;
    if (keyAlgorithmType(type)) return 'host<cryptokey>';
    if (readResult(type)) return 'host<readresult>';
    // A JSON Web Key is a plain object: a dynamic value (see docs/language/dynamic-values.md).
    const symbol = type?.aliasSymbol ?? type?.getSymbol?.() ?? type?.symbol;
    if (symbol?.name === 'JsonWebKey' && libraryDeclared(symbol)) return 'dyn';
    // `RequestInfo | URL` (`string | URL | Request`): a fetch input.
    if (type.isUnion?.() && type.types.length === 3 && type.types.some(part => part.flags & ts.TypeFlags.String)
        && ['URL', 'Request'].every(want => type.types.some(part => hostInterface(part) === want))) return 'host<fetchinput>';
    // The ordinary ArrayBuffer representation is its bytes. A fresh local used
    // only for Buffer views gets shared storage instead (see bufferBacking).
    if (isArrayBuffer(type)) return 'typed<u8>';
    return undefined;
  }

  const host = (op, args, type) => ({ type, ir: { kind: 'host', op, args } });
  // Snapshot the visible range only at APIs which copy or consume their input.
  const copyBuffer = value => value.type === 'host<buffer>' ? host('buffer.bytes', [value.ir], 'typed<u8>') : value;

  function lower(node, locals, expected, what) {
    // A shorthand property (`{ name: 'AES-CBC', iv }`) names a local.
    let value = ts.isShorthandPropertyAssignment(node) ? ctx.shorthandValue(node, locals) : ctx.expression(strip(node), locals);
    if (expected === 'bytes') {
      value = copyBuffer(ctx.readShared(value, ts.isShorthandPropertyAssignment(node) ? node.name : strip(node)));
      if (value.type === 'typed<u8>') return ctx.coerce(value, 'bytes', node);
      if (value.type === 'bytes') return value.ir;
      fail(node, `${what} must be a Uint8Array`);
    }
    if (value.type !== expected) fail(node, `${what} must be ${expected === 'text' ? 'a string' : expected}, got ${value.type}`);
    return value.ir;
  }

  // An object literal's properties by name (no spreads, methods or computed names).
  function literalProperties(node, what, allowed) {
    node = strip(node);
    if (!ts.isObjectLiteralExpression(node)) return undefined;
    const properties = new Map();
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
        fail(property, `${what}: only plain named properties are supported`);
      }
      if (!allowed.includes(property.name.text)) fail(property, `${what}: the ${property.name.text} parameter is unsupported`);
      properties.set(property.name.text, ts.isPropertyAssignment(property) ? property.initializer : property);
    }
    return properties;
  }

  // The key `node` reads a member of the algorithm of: `key.algorithm.name`, a member of
  // `(key.algorithm as EcKeyAlgorithm)` (the cast the declarations need for members other
  // than `name`), or `.hash.name` of either (which throws for a key without a hash).
  function keyAlgorithmOf(node) {
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return undefined;
    let owner = strip(node.expression);
    if (node.name.text === 'name' && ts.isPropertyAccessExpression(owner) && !owner.questionDotToken && owner.name.text === 'hash') {
      owner = strip(owner.expression);
    } else if (!['name', 'length', 'namedCurve', 'modulusLength', 'publicExponent'].includes(node.name.text)) {
      return undefined;
    }
    if (ts.isPropertyAccessExpression(owner) && !owner.questionDotToken && owner.name.text === 'algorithm'
        && interfaceAt(owner.expression) === 'CryptoKey') return owner.expression;
    // A key's algorithm held as a value (`const a = key.algorithm as EcKeyAlgorithm`) is its key.
    return keyAlgorithmType(checker.getTypeAtLocation(owner)) ? owner : undefined;
  }

  // A key's algorithm (`key.algorithm`, of a `KeyAlgorithm` interface or a union of them) as a
  // value: the key itself, whose algorithm never changes, so reads of its members and identity
  // (one object per key, as Node.js caches it) are the key's.
  const KEY_ALGORITHMS = new Set(['KeyAlgorithm', 'EcKeyAlgorithm', 'AesKeyAlgorithm', 'HmacKeyAlgorithm', 'RsaKeyAlgorithm',
    'RsaHashedKeyAlgorithm']);
  function keyAlgorithmType(type) {
    const parts = type?.isUnion?.() ? type.types : [type];
    return parts.every(part => {
      const symbol = part?.aliasSymbol ?? part?.getSymbol?.() ?? part?.symbol;
      return KEY_ALGORITHMS.has(symbol?.name) && libraryDeclared(symbol);
    });
  }

  // A Web Crypto algorithm (or hash) argument: a literal, or a const local initialized with one
  // (`const params = { name: 'AES-GCM', iv }`) whose members are literals, const bindings or
  // such objects, and that is only ever passed to `crypto.subtle` calls, so nothing changes its
  // members between the declaration and the call (the members are read at the call).
  function algorithmNode(node) {
    const stripped = strip(node);
    if (!ts.isIdentifier(stripped)) return node;
    const symbol = checker.getSymbolAtLocation(stripped);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer || !ts.isIdentifier(declaration.name)
        || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return node;
    const initializer = strip(declaration.initializer);
    if (!ts.isObjectLiteralExpression(initializer) && !ts.isStringLiteralLike(initializer) || !stableMember(initializer)) return node;
    let passedOnly = true;
    (function scan(child) {
      if (ts.isIdentifier(child) && child !== declaration.name && checker.getSymbolAtLocation(child) === symbol) {
        let use = child;
        while (ts.isParenthesizedExpression(use.parent) || ts.isAsExpression(use.parent) || ts.isSatisfiesExpression(use.parent)) use = use.parent;
        const call = use.parent;
        if (!ts.isCallExpression(call) || !call.arguments.includes(use) || !ts.isPropertyAccessExpression(call.expression)
            || interfaceAt(call.expression.expression) !== 'SubtleCrypto') passedOnly = false;
      }
      if (passedOnly) ts.forEachChild(child, scan);
    })(stripped.getSourceFile());
    return passedOnly ? initializer : node;
  }

  function stableMember(node) {
    node = strip(node);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return true;
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration;
      // A parameter nothing assigns is as stable as a const binding.
      if (declaration && ts.isParameter(declaration) && ts.isIdentifier(declaration.name)) return !ctx.assignedIn(symbol, declaration.parent);
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(property => ts.isShorthandPropertyAssignment(property) ? stableMember(property.name)
        : ts.isPropertyAssignment(property) && stableMember(property.initializer));
    }
    return false;
  }

  // An algorithm name given as a string literal or `{ name: '...' }` (normalized as Web
  // Crypto's case-insensitive matching does), with the object's other properties.
  function literalAlgorithm(node, what, allowed) {
    const literal = strip(algorithmNode(node));
    let properties = new Map();
    if (ts.isObjectLiteralExpression(literal)) properties = literalProperties(literal, what, ['name', ...allowed]);
    const nameNode = algorithmNameNode(node);
    if (nameNode && choiceOverrides.has(nameNode)) return { name: choiceOverrides.get(nameNode).toUpperCase(), properties };
    if (!nameNode || !ts.isStringLiteralLike(nameNode)) {
      // Unlike digest's, these operations' names include algorithms Node.js has and compiled
      // code does not, so a name of any string cannot be dispatched exactly at run time.
      const open = nameNode && checker.getTypeAtLocation(ts.isShorthandPropertyAssignment(nameNode) ? nameNode.name : nameNode)
        .flags & ts.TypeFlags.String;
      fail(node, `${what}: the algorithm name must be a string literal, or a const local or unchanged parameter of string literal types`
        + (open ? ` (a string could name an algorithm Node.js supports and compiled code does not, such as Ed448, X448, AES-OCB, ChaCha20-Poly1305, KMAC, ML-DSA, ML-KEM or Argon2)` : ''));
    }
    return { name: nameNode.text.toUpperCase(), properties };
  }

  // The node naming an algorithm argument's algorithm: the string itself, or the `name`
  // member of an object literal (the shorthand property of `{ name }`).
  function algorithmNameNode(node) {
    const literal = strip(algorithmNode(node));
    if (!ts.isObjectLiteralExpression(literal)) return literal;
    const property = literal.properties.find(item => item.name && ts.isIdentifier(item.name) && item.name.text === 'name');
    if (!property) return undefined;
    if (ts.isShorthandPropertyAssignment(property)) return property;
    return ts.isPropertyAssignment(property) ? strip(property.initializer) : undefined;
  }

  // Algorithm names and key formats chosen at run time: a name (a const local, or a parameter
  // nothing assigns) whose type is a union of string literals. The call lowers once for each
  // literal (`choiceOverrides` gives the name while it does) and a test of the name picks the
  // call, as Web Crypto's own name matching would; TypeScript's type limits the value to these.
  const choiceOverrides = new Map();
  let choiceCount = 0;
  function runtimeChoices(node) {
    if (!node || choiceOverrides.has(node) || ts.isStringLiteralLike(node)) return undefined;
    const shorthand = ts.isShorthandPropertyAssignment(node);
    if (!shorthand && !ts.isIdentifier(node)) return undefined;
    const symbol = shorthand ? checker.getShorthandAssignmentValueSymbol(node) : checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return undefined;
    const constant = ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
      && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const;
    const parameter = ts.isParameter(declaration) && ts.isIdentifier(declaration.name) && !ctx.assignedIn(symbol, declaration.parent);
    if (!constant && !parameter) return undefined;
    const type = checker.getTypeOfSymbolAtLocation(symbol, node);
    const parts = type.isUnion() ? type.types : [type];
    if (!parts.every(part => part.isStringLiteral())) return undefined;
    return parts.map(part => part.value);
  }

  // The argument positions of a method's key formats and algorithms.
  const CHOICE_POSITIONS = {
    importKey: { formats: [0], algorithms: [2] }, exportKey: { formats: [0], algorithms: [] },
    generateKey: { formats: [], algorithms: [0] }, deriveBits: { formats: [], algorithms: [0] },
    deriveKey: { formats: [], algorithms: [0, 2] }, wrapKey: { formats: [0], algorithms: [3] },
    unwrapKey: { formats: [0], algorithms: [3, 4] }, encrypt: { formats: [], algorithms: [0] },
    decrypt: { formats: [], algorithms: [0] }, sign: { formats: [], algorithms: [0] }, verify: { formats: [], algorithms: [0] },
  };

  function subtleCall(node, method, receiver, locals) {
    const positions = CHOICE_POSITIONS[method];
    const args = node.arguments;
    const candidates = positions ? [...positions.formats.map(index => args[index] && strip(args[index])),
      ...positions.algorithms.map(index => args[index] && algorithmNameNode(args[index]))] : [];
    for (const candidate of candidates) {
      const values = runtimeChoices(candidate);
      if (!values) continue;
      const name = '__tsr_choice' + choiceCount++;
      const branches = values.map(value => {
        choiceOverrides.set(candidate, value);
        try {
          return subtleCall(node, method, receiver, locals);
        } finally {
          choiceOverrides.delete(candidate);
        }
      });
      if (branches.some(branch => branch.type !== branches[0].type)) {
        fail(candidate, `crypto.subtle.${method}: the ${values.map(value => `'${value}'`).join(', ')} choices give results of different types; choose the result with a literal`);
      }
      const read = ts.isShorthandPropertyAssignment(candidate) ? ctx.shorthandValue(candidate, locals) : ctx.expression(candidate, locals);
      if (read.type !== 'text') fail(candidate, `crypto.subtle.${method}: a chosen name must be a string`);
      const text = value => ({ kind: 'textliteral', units: Array.from({ length: value.length }, (_, i) => value.charCodeAt(i)) });
      const chosen = branches.slice(0, -1).reduceRight((no, branch, index) => ({ kind: 'conditional',
        test: { kind: 'binary', op: '===', left: { kind: 'variable', name }, right: text(values[index]) }, yes: branch.ir, no }),
      branches.at(-1).ir);
      return { type: branches[0].type, ir: { kind: 'bind', name, value: read.ir, then: chosen } };
    }
    return literalSubtleCall(node, method, receiver, locals);
  }

  // A hash (or curve) parameter: a string computed at run time, or `{ name }` of one.
  function hashName(node, locals, what) {
    const literal = algorithmNode(node);
    const properties = literalProperties(literal, what, ['name']);
    const name = properties ? properties.get('name') : literal;
    if (!name) fail(node, `${what}: the hash needs a name`);
    return lower(name, locals, 'text', what);
  }

  // Key usages: an array literal of their names, passed as their codes (1 to 8) in order, with
  // repeats, as `key.usages` keeps them; `0` for none.
  function usageBits(node) {
    const list = strip(node);
    if (!ts.isArrayLiteralExpression(list)) fail(node, 'importKey: key usages must be an array literal of strings');
    let codes = '';
    for (const element of list.elements) {
      const usage = strip(element);
      if (!ts.isStringLiteralLike(usage) || !(usage.text in USAGES)) fail(element, 'importKey: unknown key usage');
      codes += USAGES[usage.text];
    }
    return { kind: 'literal', type: 'f64', value: codes || '0' };
  }

  const AES_NAMES = ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW'];
  // Asymmetric algorithms and the numbers the runtime knows them by (see native/src/host/crypto.rs).
  const ASYMMETRIC = { ECDSA: 0, ECDH: 1, ED25519: 2, X25519: 3, 'RSA-OAEP': 4, 'RSA-PSS': 5, 'RSASSA-PKCS1-V1_5': 6 };
  // The algorithms a JSON Web Key imports as: the asymmetric ones, then these.
  const JWK_KINDS = { ...ASYMMETRIC, 'AES-CBC': 7, 'AES-CTR': 8, 'AES-GCM': 9, 'AES-KW': 10, HMAC: 11, PBKDF2: 12, HKDF: 13 };
  const RSA_NAMES = ['RSA-OAEP', 'RSA-PSS', 'RSASSA-PKCS1-V1_5'];
  const number = value => ({ kind: 'literal', type: 'f64', value: String(value) });
  const noText = { kind: 'textliteral', units: [] };
  const literalFormat = (node, method, formats) => {
    const format = strip(node);
    const text = choiceOverrides.get(format) ?? (ts.isStringLiteralLike(format) ? format.text : undefined);
    if (!formats.includes(text)) {
      fail(node, `${method}: the format must be ${formats.map(name => `'${name}'`).join(', ')}`);
    }
    return text;
  };
  const emptyBytes = node => ctx.coerce({ type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>', length: number(0) } }, 'bytes', node);

  // The named curve (ECDSA, ECDH) or hash (RSA, HMAC) parameter of an algorithm, as text.
  function algorithmParam(name, properties, node, locals, what) {
    if (name === 'ECDSA' || name === 'ECDH') {
      if (!properties.has('namedCurve')) fail(node, `${what}: ${name} needs a namedCurve`);
      return lower(properties.get('namedCurve'), locals, 'text', 'the named curve');
    }
    if (RSA_NAMES.includes(name) || name === 'HMAC') {
      if (!properties.has('hash')) fail(node, `${what}: ${name} needs a hash`);
      return hashName(properties.get('hash'), locals, `${what} hash`);
    }
    return noText;
  }

  // The public key of an ECDH or X25519 algorithm (`{ name, public }`).
  function agreementKey(name, properties, node, locals, what) {
    if (!properties.has('public')) fail(node, `${what}: ${name} needs a public key`);
    return lower(properties.get('public'), locals, 'host<cryptokey>', 'the public key');
  }

  // `crypto.subtle.method(...)` on a lowered `subtle` receiver, its algorithm names and formats
  // known.
  function literalSubtleCall(node, method, receiver, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const promise = inner => `promise<${inner}>`;
    if (method === 'digest') {
      if (args.length !== 2) fail(node, 'digest takes an algorithm and data');
      return host('digest', [receiver, hashName(args[0], locals, 'the digest algorithm'),
        lower(args[1], locals, 'bytes', 'digest data')], promise('typed<u8>'));
    }
    if (method === 'importKey') {
      if (args.length !== 5) fail(node, 'importKey takes a format, key data, an algorithm, extractable and usages');
      const format = literalFormat(args[0], 'importKey', ['raw', 'spki', 'pkcs8', 'jwk']);
      const { name, properties } = literalAlgorithm(args[2], 'importKey', ['hash', 'namedCurve', 'length']);
      if (properties.has('length')) fail(args[2], 'importKey: the length parameter is unsupported');
      const extractable = () => lower(args[3], locals, 'bool', 'extractable');
      if (format === 'jwk') {
        if (!(name in JWK_KINDS)) fail(args[2], `importKey: the ${name} algorithm is not supported by the host layer`);
        const value = ctx.expression(strip(args[1]), locals);
        const jwk = value.type === 'dyn' ? value.ir : ctx.coerce(value, 'dyn', args[1]);
        return host('importKeyJwk', [receiver, jwk, number(JWK_KINDS[name]), algorithmParam(name, properties, args[2], locals, 'importKey'),
          extractable(), usageBits(args[4])], promise('host<cryptokey>'));
      }
      if (name in ASYMMETRIC) {
        if (format === 'raw' && RSA_NAMES.includes(name)) fail(args[0], `importKey: ${name} keys have no 'raw' format`);
        const keyData = lower(args[1], locals, 'bytes', 'importKey key data');
        return host('importAsymmetric', [receiver, number(['raw', 'spki', 'pkcs8'].indexOf(format)), keyData, number(ASYMMETRIC[name]),
          algorithmParam(name, properties, args[2], locals, 'importKey'), extractable(), usageBits(args[4])], promise('host<cryptokey>'));
      }
      if (format !== 'raw') fail(args[0], `importKey: ${name} keys have no '${format}' format`);
      const keyData = lower(args[1], locals, 'bytes', 'importKey key data');
      if (AES_NAMES.includes(name)) {
        if (properties.has('hash')) fail(args[2], `importKey: ${name} takes no hash`);
        const op = name === 'AES-CTR' ? 'importAesCtr' : name === 'AES-GCM' ? 'importAesGcm' : name === 'AES-KW' ? 'importAesKw' : 'importAesCbc';
        return host(op, [receiver, keyData, extractable(), usageBits(args[4])], promise('host<cryptokey>'));
      }
      if (name === 'PBKDF2' || name === 'HKDF') {
        if (properties.has('hash')) fail(args[2], `importKey: ${name} takes no hash`);
        return host(name === 'PBKDF2' ? 'importPbkdf2' : 'importHkdf', [receiver, keyData, extractable(), usageBits(args[4])],
          promise('host<cryptokey>'));
      }
      if (name === 'HMAC') {
        return host('importHmac', [receiver, keyData, algorithmParam(name, properties, args[2], locals, 'importKey'),
          extractable(), usageBits(args[4])], promise('host<cryptokey>'));
      }
      fail(args[2], `importKey: the ${name} algorithm is not supported by the host layer`);
    }
    if (method === 'exportKey') {
      if (args.length !== 2) fail(node, 'exportKey takes a format and a key');
      const format = literalFormat(args[0], 'exportKey', ['raw', 'spki', 'pkcs8', 'jwk']);
      const key = lower(args[1], locals, 'host<cryptokey>', 'the key');
      if (format === 'jwk') return host('exportKeyJwk', [receiver, key], promise('dyn'));
      const op = { raw: 'exportKeyRaw', spki: 'exportKeySpki', pkcs8: 'exportKeyPkcs8' }[format];
      return host(op, [receiver, key], promise('typed<u8>'));
    }
    const aesKindIr = algName => number(algName === 'AES-CTR' ? 1 : algName === 'AES-GCM' ? 2 : algName === 'AES-KW' ? 3 : 0);
    if (method === 'generateKey') {
      if (args.length !== 3) fail(node, 'generateKey takes an algorithm, extractable and usages');
      const { name, properties } = literalAlgorithm(args[0], 'generateKey',
        ['length', 'hash', 'namedCurve', 'modulusLength', 'publicExponent']);
      const extractable = lower(args[1], locals, 'bool', 'extractable');
      const usages = usageBits(args[2]);
      if (AES_NAMES.includes(name)) {
        const length = properties.get('length');
        if (!length) fail(args[0], `generateKey: ${name} needs a length`);
        return host('generateAesKey', [receiver, aesKindIr(name), lower(length, locals, 'f64', 'key length'), extractable, usages],
          promise('host<cryptokey>'));
      }
      if (name === 'HMAC') {
        const hash = algorithmParam(name, properties, args[0], locals, 'generateKey');
        const length = properties.get('length') ? lower(properties.get('length'), locals, 'f64', 'HMAC key length') : number(0);
        return host('generateHmacKey', [receiver, hash, length, extractable, usages], promise('host<cryptokey>'));
      }
      if (RSA_NAMES.includes(name)) {
        if (!properties.has('modulusLength') || !properties.has('publicExponent')) {
          fail(args[0], `generateKey: ${name} needs a modulusLength and a publicExponent`);
        }
        return host('generateRsaKeyPair', [receiver, number(ASYMMETRIC[name]), lower(properties.get('modulusLength'), locals, 'f64', 'modulusLength'),
          lower(properties.get('publicExponent'), locals, 'bytes', 'publicExponent'), algorithmParam(name, properties, args[0], locals, 'generateKey'),
          extractable, usages], promise('host<cryptokeypair>'));
      }
      if (name in ASYMMETRIC) {
        return host('generateKeyPair', [receiver, number(ASYMMETRIC[name]), algorithmParam(name, properties, args[0], locals, 'generateKey'),
          extractable, usages], promise('host<cryptokeypair>'));
      }
      fail(args[0], `generateKey: the ${name} algorithm is not supported by the host layer`);
    }
    if (method === 'deriveBits') {
      if (args.length !== 2 && args.length !== 3) fail(node, 'deriveBits takes an algorithm, a base key and a length');
      const { name, properties } = literalAlgorithm(args[0], 'deriveBits', ['salt', 'iterations', 'hash', 'info', 'public']);
      const baseKey = lower(args[1], locals, 'host<cryptokey>', 'the base key');
      if (name === 'ECDH' || name === 'X25519') {
        const lengthNode = args[2] && strip(args[2]);
        // An omitted or `null` length derives every bit; the runtime takes a negative length.
        const length = !lengthNode || lengthNode.kind === K.NullKeyword ? number(-1) : lower(args[2], locals, 'f64', 'deriveBits length');
        return host('deriveBitsAgreement', [receiver, number(ASYMMETRIC[name]), agreementKey(name, properties, args[0], locals, 'deriveBits'),
          baseKey, length], promise('typed<u8>'));
      }
      if (args.length !== 3) fail(node, 'deriveBits takes an algorithm, a base key and a length');
      const length = lower(args[2], locals, 'f64', 'deriveBits length');
      if (name === 'PBKDF2') {
        const saltNode = properties.get('salt');
        const iterNode = properties.get('iterations');
        const hashNode = properties.get('hash');
        if (!saltNode || !iterNode || !hashNode) fail(args[0], 'deriveBits: PBKDF2 needs salt, iterations and hash');
        return host('deriveBitsPbkdf2', [receiver, lower(saltNode, locals, 'bytes', 'salt'),
          lower(iterNode, locals, 'f64', 'iterations'), hashName(hashNode, locals, 'PBKDF2 hash'), baseKey, length],
          promise('typed<u8>'));
      }
      if (name === 'HKDF') {
        const hashNode = properties.get('hash');
        const saltNode = properties.get('salt');
        const infoNode = properties.get('info');
        if (!hashNode || !saltNode || !infoNode) fail(args[0], 'deriveBits: HKDF needs hash, salt and info');
        return host('deriveBitsHkdf', [receiver, hashName(hashNode, locals, 'HKDF hash'),
          lower(saltNode, locals, 'bytes', 'salt'), lower(infoNode, locals, 'bytes', 'info'), baseKey, length],
          promise('typed<u8>'));
      }
      fail(args[0], `deriveBits: the ${name} algorithm is not supported by the host layer`);
    }
    if (method === 'deriveKey') {
      if (args.length !== 5) fail(node, 'deriveKey takes an algorithm, base key, derived key algorithm, extractable and usages');
      const { name, properties } = literalAlgorithm(args[0], 'deriveKey', ['salt', 'iterations', 'hash', 'info', 'public']);
      const baseKey = lower(args[1], locals, 'host<cryptokey>', 'the base key');
      const derived = literalAlgorithm(args[2], 'deriveKey derivedKeyType', ['length', 'hash']);
      const extractable = lower(args[3], locals, 'bool', 'extractable');
      const usages = usageBits(args[4]);
      const agreement = name === 'ECDH' || name === 'X25519';
      const publicKey = agreement && agreementKey(name, properties, args[0], locals, 'deriveKey');
      const kdf = () => {
        if (name === 'PBKDF2') {
          const saltNode = properties.get('salt');
          const iterNode = properties.get('iterations');
          const hashNode = properties.get('hash');
          if (!saltNode || !iterNode || !hashNode) fail(args[0], 'deriveKey: PBKDF2 needs salt, iterations and hash');
          return ['Pbkdf2', [lower(saltNode, locals, 'bytes', 'salt'), lower(iterNode, locals, 'f64', 'iterations'),
            hashName(hashNode, locals, 'PBKDF2 hash')]];
        }
        if (name === 'HKDF') {
          const hashNode = properties.get('hash');
          const saltNode = properties.get('salt');
          const infoNode = properties.get('info');
          if (!hashNode || !saltNode || !infoNode) fail(args[0], 'deriveKey: HKDF needs hash, salt and info');
          return ['Hkdf', [hashName(hashNode, locals, 'HKDF hash'), lower(saltNode, locals, 'bytes', 'salt'),
            lower(infoNode, locals, 'bytes', 'info')]];
        }
        fail(args[0], `deriveKey: the ${name} algorithm is not supported by the host layer`);
      };
      if (derived.name === 'HMAC') {
        const hmacHash = algorithmParam('HMAC', derived.properties, args[2], locals, 'deriveKey');
        const lenIr = derived.properties.get('length') ? lower(derived.properties.get('length'), locals, 'f64', 'HMAC key length') : number(0);
        if (agreement) {
          return host('deriveKeyAgreementHmac', [receiver, number(ASYMMETRIC[name]), publicKey, baseKey, hmacHash, lenIr, extractable, usages],
            promise('host<cryptokey>'));
        }
        const [kind, params] = kdf();
        return host(`deriveKey${kind}Hmac`, [receiver, ...params, baseKey, hmacHash, lenIr, extractable, usages], promise('host<cryptokey>'));
      }
      if (!AES_NAMES.includes(derived.name)) {
        fail(args[2], `deriveKey: derived algorithm ${derived.name} is not supported by the host layer`);
      }
      const derivedLen = derived.properties.get('length');
      if (!derivedLen) fail(args[2], `deriveKey: ${derived.name} needs a length`);
      const lenIr = lower(derivedLen, locals, 'f64', 'derived key length');
      if (agreement) {
        return host('deriveKeyAgreementAes', [receiver, number(ASYMMETRIC[name]), publicKey, baseKey, aesKindIr(derived.name), lenIr,
          extractable, usages], promise('host<cryptokey>'));
      }
      const [kind, params] = kdf();
      return host(`deriveKey${kind}Aes`, [receiver, ...params, baseKey, aesKindIr(derived.name), lenIr, extractable, usages],
        promise('host<cryptokey>'));
    }
    // The cipher of wrapKey and unwrapKey: AES-CBC (0), AES-CTR (1), AES-GCM (2), AES-KW (3) or
    // RSA-OAEP (4), with its IV or counter, its counter or tag length and its additional data
    // or label.
    const wrapAlgorithm = (algNode, what) => {
      const { name, properties } = literalAlgorithm(algNode, what, ['iv', 'counter', 'length', 'additionalData', 'tagLength', 'label']);
      const kind = { 'AES-CBC': 0, 'AES-CTR': 1, 'AES-GCM': 2, 'AES-KW': 3, 'RSA-OAEP': 4 }[name];
      if (kind === undefined) fail(algNode, `${what}: the ${name} algorithm is not supported by the host layer`);
      const allowed = [['iv'], ['counter', 'length'], ['iv', 'additionalData', 'tagLength'], [], ['label']][kind];
      for (const key of properties.keys()) if (key !== 'name' && !allowed.includes(key)) fail(algNode, `${what}: ${name} takes no ${key}`);
      if (kind === 0 && !properties.has('iv')) fail(algNode, `${what}: AES-CBC needs an iv`);
      if (kind === 1 && (!properties.has('counter') || !properties.has('length'))) fail(algNode, `${what}: AES-CTR needs counter and length`);
      if (kind === 2 && !properties.has('iv')) fail(algNode, `${what}: AES-GCM needs an iv`);
      const ivNode = properties.get('iv') ?? properties.get('counter');
      const iv = ivNode ? lower(ivNode, locals, 'bytes', kind === 1 ? 'the counter' : 'the iv') : emptyBytes(algNode);
      const numberNode = properties.get('length') ?? properties.get('tagLength');
      const size = numberNode ? lower(numberNode, locals, 'f64', kind === 1 ? 'counter length' : 'tagLength') : number(kind === 2 ? 128 : 0);
      const extraNode = properties.get('additionalData') ?? properties.get('label');
      const extra = extraNode ? lower(extraNode, locals, 'bytes', kind === 4 ? 'the label' : 'additionalData') : emptyBytes(algNode);
      return { kind, args: [number(kind), iv, size, extra] };
    };
    // A wrap algorithm Node.js does not wrap or encrypt with (HMAC, ECDSA, PBKDF2, a misspelt
    // name...): Node.js rejects the call with NotSupportedError before it reads anything else.
    // Its members are evaluated and never read, so they must not do anything.
    const WRAP_NAMES = ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'RSA-OAEP', 'AES-OCB', 'CHACHA20-POLY1305'];
    const inert = member => {
      member = strip(member);
      return ts.isStringLiteralLike(member) || ts.isNumericLiteral(member) || ts.isIdentifier(member)
        || member.kind === K.TrueKeyword || member.kind === K.FalseKeyword
        || ts.isObjectLiteralExpression(member) && member.properties.every(property => ts.isShorthandPropertyAssignment(property)
          || ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && inert(property.initializer));
    };
    const unrecognizedWrap = (algNode, what) => {
      const nameNode = algorithmNameNode(algNode);
      const text = nameNode && choiceOverrides.has(nameNode) ? choiceOverrides.get(nameNode)
        : nameNode && ts.isStringLiteralLike(nameNode) ? nameNode.text : undefined;
      if (text === undefined || WRAP_NAMES.includes(text.toUpperCase())) return false;
      if (!inert(algorithmNode(algNode))) fail(algNode, `${what}: Node.js cannot wrap keys with ${text} and rejects the call; its parameters must be literals or names`);
      return true;
    };
    const FORMATS = ['raw', 'spki', 'pkcs8', 'jwk'];
    if (method === 'wrapKey') {
      if (args.length !== 4) fail(node, 'wrapKey takes a format, a key, a wrapping key and a wrap algorithm');
      const format = literalFormat(args[0], 'wrapKey', FORMATS);
      const key = lower(args[1], locals, 'host<cryptokey>', 'the key');
      const wrappingKey = lower(args[2], locals, 'host<cryptokey>', 'the wrapping key');
      if (unrecognizedWrap(args[3], 'wrapKey')) return host('wrapKeyUnrecognized', [receiver, key, wrappingKey], promise('typed<u8>'));
      const wrap = wrapAlgorithm(args[3], 'wrapKey');
      // Raw keys wrapped with AES need only the symmetric runtime.
      if (format === 'raw' && wrap.kind !== 4) return host('wrapKeyRaw', [receiver, key, wrappingKey, ...wrap.args], promise('typed<u8>'));
      return host('wrapKey', [receiver, number(FORMATS.indexOf(format)), key, wrappingKey, ...wrap.args], promise('typed<u8>'));
    }
    if (method === 'unwrapKey') {
      if (args.length !== 7) fail(node, 'unwrapKey takes a format, wrapped key, unwrapping key, unwrap algorithm, unwrapped key algorithm, extractable and usages');
      const format = literalFormat(args[0], 'unwrapKey', FORMATS);
      const wrapped = lower(args[1], locals, 'bytes', 'the wrapped key');
      const unwrappingKey = lower(args[2], locals, 'host<cryptokey>', 'the unwrapping key');
      if (unrecognizedWrap(args[3], 'unwrapKey')) {
        if (!inert(algorithmNode(args[4]))) fail(args[4], 'unwrapKey: Node.js rejects the unwrap algorithm first; the unwrapped key algorithm must be literals or names');
        const extractable = lower(args[5], locals, 'bool', 'extractable');
        usageBits(args[6]);
        return host('unwrapKeyUnrecognized', [receiver, wrapped, unwrappingKey, extractable], promise('host<cryptokey>'));
      }
      const wrap = wrapAlgorithm(args[3], 'unwrapKey');
      const target = literalAlgorithm(args[4], 'unwrapKey unwrappedKeyAlgorithm', ['hash', 'namedCurve', 'length']);
      if (target.properties.has('length')) fail(args[4], 'unwrapKey: the length parameter is unsupported');
      if (!(target.name in JWK_KINDS)) fail(args[4], `unwrapKey: target algorithm ${target.name} is not supported by the host layer`);
      const asymmetric = target.name in ASYMMETRIC;
      if (format === 'raw' && RSA_NAMES.includes(target.name)) fail(args[0], `unwrapKey: ${target.name} keys have no 'raw' format`);
      if (!asymmetric && (format === 'spki' || format === 'pkcs8')) fail(args[0], `unwrapKey: ${target.name} keys have no '${format}' format`);
      if (format === 'jwk' && (target.name === 'PBKDF2' || target.name === 'HKDF')) fail(args[0], `unwrapKey: ${target.name} keys have no 'jwk' format`);
      if (['PBKDF2', 'HKDF', ...AES_NAMES].includes(target.name) && target.properties.has('hash')) fail(args[4], `unwrapKey: ${target.name} takes no hash`);
      const param = algorithmParam(target.name, target.properties, args[4], locals, 'unwrapKey');
      const rest = [number(JWK_KINDS[target.name]), param, lower(args[5], locals, 'bool', 'extractable'), usageBits(args[6])];
      if (format === 'raw' && wrap.kind !== 4 && !asymmetric) {
        return host('unwrapKeyRaw', [receiver, wrapped, unwrappingKey, ...wrap.args, ...rest], promise('host<cryptokey>'));
      }
      return host('unwrapKey', [receiver, number(FORMATS.indexOf(format)), wrapped, unwrappingKey, ...wrap.args, ...rest], promise('host<cryptokey>'));
    }
    if (method === 'encrypt' || method === 'decrypt') {
      if (args.length !== 3) fail(node, `${method} takes an algorithm, a key and data`);
      const { name, properties } = literalAlgorithm(args[0], method, ['iv', 'counter', 'length', 'additionalData', 'tagLength', 'label']);
      const operands = () => [lower(args[1], locals, 'host<cryptokey>', 'the key'), lower(args[2], locals, 'bytes', `${method} data`)];
      if (name === 'AES-CBC') {
        if (!properties.has('iv')) fail(args[0], `${method}: AES-CBC needs an iv`);
        const iv = lower(properties.get('iv'), locals, 'bytes', 'the iv');
        return host(method === 'encrypt' ? 'encryptAesCbc' : 'decryptAesCbc', [receiver, iv, ...operands()], promise('typed<u8>'));
      }
      if (name === 'AES-CTR') {
        if (!properties.has('counter') || !properties.has('length')) fail(args[0], `${method}: AES-CTR needs counter and length`);
        const counter = lower(properties.get('counter'), locals, 'bytes', 'the counter');
        const length = lower(properties.get('length'), locals, 'f64', 'counter length');
        return host(method === 'encrypt' ? 'encryptAesCtr' : 'decryptAesCtr', [receiver, counter, length, ...operands()], promise('typed<u8>'));
      }
      if (name === 'AES-GCM') {
        if (!properties.has('iv')) fail(args[0], `${method}: AES-GCM needs an iv`);
        const iv = lower(properties.get('iv'), locals, 'bytes', 'the iv');
        const aad = properties.has('additionalData') ? lower(properties.get('additionalData'), locals, 'bytes', 'additionalData') : emptyBytes(args[0]);
        const tagLength = properties.has('tagLength') ? lower(properties.get('tagLength'), locals, 'f64', 'tagLength') : number(128);
        return host(method === 'encrypt' ? 'encryptAesGcm' : 'decryptAesGcm', [receiver, iv, aad, tagLength, ...operands()], promise('typed<u8>'));
      }
      if (name === 'RSA-OAEP') {
        const label = properties.has('label') ? lower(properties.get('label'), locals, 'bytes', 'the label') : emptyBytes(args[0]);
        return host(method === 'encrypt' ? 'encryptRsaOaep' : 'decryptRsaOaep', [receiver, label, ...operands()], promise('typed<u8>'));
      }
      fail(args[0], `${method}: the ${name} algorithm is not supported by the host layer`);
    }
    if (method === 'sign' || method === 'verify') {
      if (args.length !== (method === 'sign' ? 3 : 4)) fail(node, `${method} takes an algorithm, a key${method === 'verify' ? ', a signature' : ''} and data`);
      const { name, properties } = literalAlgorithm(args[0], method, ['hash', 'saltLength']);
      const key = lower(args[1], locals, 'host<cryptokey>', 'the key');
      const rest = method === 'sign' ? [lower(args[2], locals, 'bytes', 'sign data')]
        : [lower(args[2], locals, 'bytes', 'the signature'), lower(args[3], locals, 'bytes', 'verify data')];
      if (name === 'HMAC') {
        return host(method === 'sign' ? 'signHmac' : 'verifyHmac', [receiver, key, ...rest], promise(method === 'sign' ? 'typed<u8>' : 'bool'));
      }
      if (['ECDSA', 'ED25519', 'RSA-PSS', 'RSASSA-PKCS1-V1_5'].includes(name)) {
        if (name === 'ECDSA' && !properties.has('hash')) fail(args[0], `${method}: ECDSA needs a hash`);
        if (name === 'RSA-PSS' && !properties.has('saltLength')) fail(args[0], `${method}: RSA-PSS needs a saltLength`);
        const hash = name === 'ECDSA' ? hashName(properties.get('hash'), locals, `${method} hash`) : noText;
        const salt = name === 'RSA-PSS' ? lower(properties.get('saltLength'), locals, 'f64', 'saltLength') : number(0);
        return host(method === 'sign' ? 'signAsymmetric' : 'verifyAsymmetric', [receiver, number(ASYMMETRIC[name]), hash, salt, key, ...rest],
          promise(method === 'sign' ? 'typed<u8>' : 'bool'));
      }
      fail(args[0], `${method}: the ${name} algorithm is not supported by the host layer`);
    }
    fail(node, `crypto.subtle.${method} is not supported by the host layer`);
  }

  // `new Uint8Array(buffer, offset?, length?)` of an ArrayBuffer: the buffer's bytes (a copy is
  // exact because the buffer has no other reference that could make a second view).
  function bufferView(node, locals) {
    const args = node.arguments ?? [];
    const source = strip(args[0]);
    if (ts.isIdentifier(source)) {
      const symbol = checker.getSymbolAtLocation(source);
      const declaration = symbol?.valueDeclaration;
      const scope = declaration && ts.findAncestor(declaration, ancestor => ts.isFunctionLike(ancestor) && ancestor !== declaration
        || ts.isSourceFile(ancestor));
      let uses = 0;
      (function scan(child) {
        if (ts.isIdentifier(child) && child !== declaration?.name && checker.getSymbolAtLocation(child) === symbol) {
          const parent = child.parent;
          if (!(ts.isPropertyAccessExpression(parent) && parent.expression === child && parent.name.text === 'byteLength')) uses++;
        }
        ts.forEachChild(child, scan);
      })(scope ?? source.getSourceFile());
      if (uses !== 1) ctx.viewsOnly(source, 'a view of an ArrayBuffer read more than once would share its memory; view it once');
      // Each binding of the buffer is viewed once: no loop or closure between the view and the
      // declaration (a declaration inside the loop is a fresh binding each time).
      const contains = at => at.pos <= declaration.pos && declaration.end <= at.end;
      for (let at = node.parent; at && !contains(at); at = at.parent) {
        if (ts.isIterationStatement(at, false) || ts.isFunctionLike(at)) {
          ctx.viewsOnly(source, 'a view of an ArrayBuffer made in a loop or closure would share its memory; view it once');
        }
      }
    } else if (!ts.isCallExpression(source) && !ts.isAwaitExpression(source)) {
      ctx.viewsOnly(source, 'a view of an ArrayBuffer needs a fresh buffer or a local read once');
    }
    const bytes = lower(source, locals, 'typed<u8>', 'the buffer');
    if (ctx.insideCaughtBlock(node)) fail(node, 'a view of an ArrayBuffer with an offset (a RangeError out of bounds) inside a try block with a catch clause is unsupported');
    const offset = lower(args[1], locals, 'f64', 'the offset');
    if (args.length === 2) return host('bufferFrom', [bytes, offset], 'typed<u8>');
    return host('bufferRange', [bytes, offset, lower(args[2], locals, 'f64', 'the length')], 'typed<u8>');
  }

  // `structuredClone` options that transfer nothing: `undefined`, `{}` or `{ transfer: [] }` (moving a
  // buffer would detach it, which the compiler's ArrayBuffer model does not have).
  function noTransfer(node) {
    node = strip(node);
    if (ctx.isUndefined(node)) return true;
    if (!ts.isObjectLiteralExpression(node)) return false;
    return node.properties.every(property => ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)
      && property.name.text === 'transfer' && ts.isArrayLiteralExpression(strip(property.initializer))
      && !strip(property.initializer).elements.length);
  }

  // The typed array `crypto.getRandomValues(x)` changes in place, if a node is that call.
  function randomFillTarget(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'getRandomValues' || node.arguments.length !== 1) return undefined;
    return interfaceAt(node.expression.expression) === 'Crypto' ? strip(node.arguments[0]) : undefined;
  }

  // Buffer views carry shared storage. A plain Uint8Array destination
  // instead needs a mutable local or parameter in the caller.
  function bufferCopyTarget(node, windows) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'copy' || !node.arguments.length
        || interfaceAt(node.expression.expression) !== 'Buffer') return undefined;
    let target = strip(node.arguments[0]);
    if (interfaceAt(target) === 'Buffer') return undefined;
    while (ts.isCallExpression(target) && !target.questionDotToken && ts.isPropertyAccessExpression(target.expression)
        && !target.expression.questionDotToken && target.expression.name.text === 'subarray'
        && libraryDeclared(checker.getSymbolAtLocation(target.expression.name))) {
      windows?.unshift(target);
      target = strip(target.expression.expression);
    }
    return target;
  }

  // A literal label's encoding for a decoder the front end configures at compile time: one of
  // the UTF encodings, or { single } (its index among ENCODINGS). Fails for a label Node.js
  // rejects or decodes with ICU.
  function literalEncoding(node, label) {
    const encoding = encodingOfLabel(label);
    if (!encoding || encoding === 'replacement') fail(node, `TextDecoder: the "${label}" encoding is not supported (a RangeError)`);
    const index = ENCODINGS.indexOf(encoding);
    if (index >= FIRST_SINGLE_BYTE) return { single: index, name: encoding };
    // GBK and gb18030 decode as WHATWG specifies (encoding_rs), which Node.js's ICU matches; a
    // decoder for one is a run-time value (see `newDecoder`).
    if (LEGACY_ENCODINGS.has(encoding)) return { legacy: encoding };
    if (TABLE_ENCODINGS.has(encoding)) return { table: encoding };
    if (!encoding.startsWith('utf-')) fail(node, `TextDecoder: the ${encoding} encoding is not supported by the host layer`);
    return { utf: encoding };
  }

  // `decodeSingleByte`: decoding with a single-byte encoding the front end resolved.
  function decodeSingleByte(index, fatal, input) {
    return host('decodeSingleByte', [{ kind: 'literal', type: 'f64', value: String(index) },
      { kind: 'literal', type: 'bool', value: String(fatal) }, input], 'text');
  }

  // `new TextDecoder(label?, { fatal?, ignoreBOM? }?)` as a value: a decoder whose label is
  // resolved at run time.
  function newDecoder(node, locals) {
    const args = node.arguments ?? [];
    if (args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'TextDecoder takes a label and options');
    const given = args[0] && !(ts.isIdentifier(strip(args[0])) && strip(args[0]).text === 'undefined') ? strip(args[0]) : undefined;
    // A literal label Node.js rejects, or that names an encoding the layer lacks, fails here.
    const literal = given && ts.isStringLiteralLike(given) && literalEncoding(given, given.text);
    const legacy = literal ? literal.legacy : given && legacyLabelType(given);
    const tables = !literal && given ? tableLabelEncodings(given) : [];
    const label = given ? lower(given, locals, 'text', 'the TextDecoder label') : { kind: 'textliteral', units: Array.from('utf-8', char => char.charCodeAt(0)) };
    const flags = { fatal: { kind: 'literal', type: 'bool', value: 'false' }, ignoreBOM: { kind: 'literal', type: 'bool', value: 'false' } };
    if (args[1]) {
      const properties = literalProperties(args[1], 'TextDecoder options', ['fatal', 'ignoreBOM']);
      if (!properties) fail(args[1], 'TextDecoder options must be an object literal');
      for (const [key, value] of properties) flags[key] = lower(value, locals, 'bool', `the ${key} option`);
    }
    if (literal?.table) {
      let table;
      try {
        table = decodingTable(literal.table);
      } catch (error) {
        fail(given, error.message);
      }
      return host('textDecoderTable', [label, flags.fatal, flags.ignoreBOM, { kind: 'textliteral', units: table }], 'host<textdecoder>');
    }
    if (tables.length) {
      const packed = ['M'.charCodeAt(0), tables.length];
      for (const encoding of tables) {
        let table;
        try {
          table = decodingTable(encoding);
        } catch (error) {
          fail(given, error.message);
        }
        packed.push(ENCODINGS.indexOf(encoding), (table.length >>> 16) & 0xffff, table.length & 0xffff, ...table);
      }
      return host(legacy ? 'textDecoderLegacyTable' : 'textDecoderTable',
        [label, flags.fatal, flags.ignoreBOM, { kind: 'textliteral', units: packed }], 'host<textdecoder>');
    }
    return host(legacy ? 'textDecoderLegacy' : 'textDecoder', [label, flags.fatal, flags.ignoreBOM], 'host<textdecoder>');
  }

  // Whether a label computed at run time can name GBK or gb18030 by its checked type (a union
  // of literals): such a decoder embeds their decoder, which a label of type `string` does not.
  function legacyLabelType(node) {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion?.() ? type.types : [type])
      .some(part => part.isStringLiteral?.() && LEGACY_ENCODINGS.has(encodingOfLabel(part.value)));
  }

  // The canonical table encodings a label computed at run time can name by its checked type.
  function tableLabelEncodings(node) {
    const type = checker.getTypeAtLocation(node);
    const found = new Set();
    for (const part of type.isUnion?.() ? type.types : [type]) {
      if (!part.isStringLiteral?.()) continue;
      const encoding = encodingOfLabel(part.value);
      if (TABLE_ENCODINGS.has(encoding)) found.add(encoding);
    }
    return [...found];
  }

  function omittedDecoderArgument(arg) {
    if (!arg) return true;
    const value = strip(arg);
    return ts.isIdentifier(value) && value.text === 'undefined' && !checker.getSymbolAtLocation(value)?.declarations?.length;
  }

  function decoderCall(node, method, receiver, locals) {
    const args = node.arguments;
    if (method === 'decode') {
      if (args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'TextDecoder.decode takes input and options');
      const input = omittedDecoderArgument(args[0]) ? undefined : lower(args[0], locals, 'bytes', 'TextDecoder input');
      let stream = { kind: 'literal', type: 'bool', value: 'false' };
      if (!omittedDecoderArgument(args[1])) {
        const options = literalProperties(args[1], 'TextDecoder.decode options', ['stream']);
        if (!options) fail(args[1], 'TextDecoder.decode options must be an object literal');
        if (options.has('stream')) stream = lower(options.get('stream'), locals, 'bool', 'the stream option');
      }
      if (!input) return host('textDecodeEmpty', [receiver, stream], 'text');
      return args.length === 1 ? host('textDecode', [receiver, input], 'text')
        : host('textDecodeChunk', [receiver, input, stream], 'text');
    }
    fail(node, `TextDecoder.${method} is not supported`);
  }

  // The Node.js module function a call's callee names (`readFileSync` imported from 'node:fs'):
  // its module without the `node:` prefix, and its name.
  function nodeFunction(callee) {
    callee = strip(callee);
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
      const builtin = builtinModule(callee.expression);
      if (builtin === undefined || PATH_MODULES.has(builtin)) return promisesFunction(callee);
      return { module: builtin.replace(/^node:/u, ''), name: callee.name.text };
    }
    if (!ts.isIdentifier(callee)) return undefined;
    let symbol = checker.getSymbolAtLocation(callee);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.[0];
    if (!declaration || !isNodeDeclarationFile(declaration.getSourceFile())) return undefined;
    let module = declaration.parent;
    while (module && !ts.isModuleDeclaration(module)) module = module.parent;
    if (!module || !ts.isStringLiteral(module.name)) return undefined;
    return { module: module.name.text.replace(/^node:/u, ''), name: symbol.name };
  }

  // `promises.readFile(...)` of node:fs's `promises` (node:fs/promises).
  function promisesFunction(callee) {
    const object = strip(callee.expression);
    if (!ts.isIdentifier(object) && !(ts.isPropertyAccessExpression(object) && object.name.text === 'promises')) return undefined;
    const declaration = checker.getSymbolAtLocation(callee.name)?.declarations?.[0];
    if (!declaration || !isNodeDeclarationFile(declaration.getSourceFile())) return undefined;
    let module = declaration.parent;
    while (module && !ts.isModuleDeclaration(module)) module = module.parent;
    if (!module || !ts.isStringLiteral(module.name) || !/^(?:node:)?fs\/promises$/u.test(module.name.text)) return undefined;
    return { module: 'fs/promises', name: callee.name.text };
  }

  // A literal text encoding of `readFileSync(path, encoding)`: whether it is Latin-1.
  function textEncoding(node) {
    let literal = strip(node);
    const properties = literalProperties(literal, 'readFile options', ['encoding']);
    if (properties) literal = properties.get('encoding') && strip(properties.get('encoding'));
    if (!literal || !ts.isStringLiteralLike(literal) || !TEXT_ENCODINGS.has(literal.text)) {
      fail(node, "readFile: the encoding must be the literal 'utf8', 'utf-8' or 'latin1'");
    }
    return { kind: 'literal', type: 'bool', value: String(TEXT_ENCODINGS.get(literal.text)) };
  }

  function recursiveOption(node, locals) {
    if (!node) return { kind: 'literal', type: 'bool', value: 'false' };
    const properties = literalProperties(node, 'mkdir options', ['recursive']);
    if (!properties) fail(node, 'mkdir options must be an object literal');
    const recursive = properties.get('recursive');
    return recursive ? lower(recursive, locals, 'bool', 'the recursive option') : { kind: 'literal', type: 'bool', value: 'false' };
  }

  // A text, or a URL as its `href` (as JavaScript converts one to a string).
  function urlText(node, locals, what) {
    const value = ctx.expression(strip(node), locals);
    if (value.type === 'text') return value.ir;
    if (value.type === 'host<url>') return host('url.get', [bits(0), value.ir], 'text').ir;
    fail(node, `${what} must be a string or a URL, got ${value.type}`);
  }

  // An optional base URL: a string, a URL, or undefined.
  function urlBase(node, locals) {
    if (!node) return { kind: 'undefined', type: 'optionaltext' };
    const value = ctx.expression(strip(node), locals);
    if (value.type === 'host<url>') return ctx.coerce(host('url.get', [bits(0), value.ir], 'text'), 'optionaltext', node);
    if (value.type !== 'text' && value.type !== 'optionaltext') fail(node, `the base URL must be a string or a URL, got ${value.type}`);
    return ctx.coerce(value, 'optionaltext', node);
  }

  // The `windows` option of `fileURLToPath` and `pathToFileURL`: the path variant (0 POSIX, 1
  // Windows, 2 the platform's).
  function windowsOption(node) {
    if (!node) return bits(2);
    const properties = literalProperties(node, 'the options', ['windows']);
    if (!properties) fail(node, 'the options must be an object literal');
    const windows = properties.get('windows');
    if (!windows) return bits(2);
    const value = strip(windows);
    if (value.kind === K.TrueKeyword) return bits(1);
    if (value.kind === K.FalseKeyword) return bits(0);
    if (ts.isIdentifier(value) && value.text === 'undefined') return bits(2);
    fail(windows, 'the windows option must be true, false or undefined');
  }

  // A path argument of `node:fs`: a string, or a file URL (converted as Node.js converts it).
  function fsPath(node, locals) {
    const value = ctx.expression(strip(node), locals);
    if (value.type === 'text') return value.ir;
    if (value.type === 'host<url>') return host('url.fileURLToPathOfUrl', [bits(2), value.ir], 'text').ir;
    fail(node, `the path must be a string or a URL, got ${value.type}`);
  }

  // `fileURLToPath` and `pathToFileURL` of `node:url`.
  function urlModuleCall(node, name, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    if (name === 'fileURLToPath' && (args.length === 1 || args.length === 2)) {
      const value = ctx.expression(strip(args[0]), locals);
      const variant = windowsOption(args[1]);
      if (value.type === 'text') return host('url.fileURLToPath', [variant, value.ir], 'text');
      if (value.type === 'host<url>') return host('url.fileURLToPathOfUrl', [variant, value.ir], 'text');
      fail(args[0], `fileURLToPath takes a string or a URL, got ${value.type}`);
    }
    if (name === 'pathToFileURL' && (args.length === 1 || args.length === 2)) {
      const variant = windowsOption(args[1]);
      return host('url.pathToFileURL', [variant, lower(args[0], locals, 'text', 'the path')], 'host<url>');
    }
    fail(node, `${name} of node:url is not supported by the host layer`);
  }

  // `new URL(input, base?)`, `URL.parse` and `URL.canParse`.
  function urlConstruct(node, op, type, locals) {
    const args = node.arguments ?? [];
    if (args.length < 1 || args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'URL takes an input and an optional base');
    return host(op, [urlText(args[0], locals, 'the URL'), urlBase(args[1], locals)], type);
  }

  let paramCount = 0;
  function newSearchParams(node, locals) {
    const args = node.arguments ?? [];
    if (args.length > 1 || args.some(ts.isSpreadElement)) fail(node, 'URLSearchParams takes one initializer');
    if (!args.length || ctx.isUndefined(strip(args[0]))) {
      return host('params.new', [{ kind: 'undefined', type: 'optionaltext' }], 'host<urlsearchparams>');
    }
    const init = strip(args[0]);
    // Evaluate key/value pairs in source order before separating names from
    // values or enumerating a record's integer keys ahead of its other keys.
    const bindings = [];
    const hold = (part, what) => {
      const value = lower(part, locals, 'text', what);
      if (value.kind === 'textliteral') return value;
      const name = '__tsr_param' + paramCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const pairs = [];
    if (ts.isObjectLiteralExpression(init)) {
      const properties = Object.create(null);
      for (const property of init.properties) {
        const shorthand = ts.isShorthandPropertyAssignment(property);
        if (!ts.isPropertyAssignment(property) && !shorthand) fail(property, 'URLSearchParams needs plain string properties');
        const computed = ts.isComputedPropertyName(property.name);
        const key = computed ? strip(property.name.expression) : property.name;
        if (!(ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) || !computed && ts.isIdentifier(key))) {
          fail(key, 'URLSearchParams needs literal property names');
        }
        const value = hold(shorthand ? property : property.initializer, 'a parameter value');
        if (computed || shorthand || key.text !== '__proto__') properties[key.text] = value;
      }
      // Node replaces a previous value if two keys become equal on conversion
      // to Unicode scalar strings. The first key keeps its position.
      const entries = new Map(Object.entries(properties).map(([key, value]) => [key.toWellFormed(), value]));
      for (const [key, value] of entries) pairs.push([textLiteral(key), value]);
    } else if (ts.isArrayLiteralExpression(init) && init.elements.every(pair => {
      const literal = strip(pair);
      return ts.isArrayLiteralExpression(literal) && literal.elements.length === 2 && !literal.elements.some(ts.isSpreadElement);
    })) {
      for (const pair of init.elements) {
        const [name, value] = strip(pair).elements;
        pairs.push([hold(name, 'a parameter name'), hold(value, 'a parameter value')]);
      }
    } else {
      const value = ctx.readShared(ctx.expression(init, locals), init);
      if (value.type === 'host<urlsearchparams>') return host('params.copy', [value.ir], value.type);
      if (value.type === 'array<array<text>>') return host('params.rows', [value.ir], 'host<urlsearchparams>');
      if (value.type !== 'text' && value.type !== 'optionaltext') fail(init, `unsupported URLSearchParams initializer: ${value.type}`);
      return host('params.new', [ctx.coerce(value, 'optionaltext', init)], 'host<urlsearchparams>');
    }
    const list = index => ({ kind: 'arrayliteral', type: 'array<text>', items: pairs.map(pair => pair[index]) });
    const result = host('params.of', [list(0), list(1)], 'host<urlsearchparams>');
    return { type: result.type, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), result.ir) };
  }

  // A method call on a URL or its search parameters.
  function urlCall(node, owner, method, receiver, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const expect = count => {
      if (!count.includes(args.length)) fail(node, `${owner}.${method} takes ${count.join(' or ')} arguments`);
    };
    if (owner === 'URL') {
      if (method === 'toString' || method === 'toJSON') {
        expect([0]);
        return host('url.get', [bits(0), receiver], 'text');
      }
      fail(node, `URL.prototype.${method} is not supported by the host layer`);
    }
    const text = (arg, what) => lower(arg, locals, 'text', what);
    const optionalValue = arg => {
      if (!arg) return { kind: 'undefined', type: 'optionaltext' };
      const value = ctx.expression(strip(arg), locals);
      if (value.type !== 'text' && value.type !== 'optionaltext') fail(arg, 'the parameter value must be a string');
      return ctx.coerce(value, 'optionaltext', arg);
    };
    switch (method) {
      case 'get': expect([1]); return host('params.get', [receiver, text(args[0], 'the name')], 'optionaltext');
      case 'getAll': expect([1]); return host('params.getAll', [receiver, text(args[0], 'the name')], 'array<text>');
      case 'has': expect([1, 2]); return host('params.has', [receiver, text(args[0], 'the name'), optionalValue(args[1])], 'bool');
      case 'append':
      case 'set': expect([2]); return host(`params.${method}`, [receiver, text(args[0], 'the name'), text(args[1], 'the value')], 'void');
      case 'delete': expect([1, 2]); return host('params.delete', [receiver, text(args[0], 'the name'), optionalValue(args[1])], 'void');
      case 'sort': expect([0]); return host('params.sort', [receiver], 'void');
      case 'toString': expect([0]); return host('params.toString', [receiver], 'text');
      default: fail(node, `URLSearchParams.prototype.${method} is not supported by the host layer`);
    }
  }

  // `url.href = value` and the other setters, as a statement.
  let urlAssignment = 0;
  function assignment(node, locals) {
    if (!ts.isBinaryExpression(node) || node.left.questionDotToken) return undefined;
    const dot = ts.isPropertyAccessExpression(node.left);
    if (!dot && !ts.isElementAccessExpression(node.left)) return undefined;
    if (dot && isProcess(node.left.expression) && node.left.name.text === 'exitCode') {
      if (node.operatorToken.kind !== K.EqualsToken) fail(node, 'only = assigns process.exitCode');
      const right = strip(node.right);
      if (ts.isIdentifier(right) && right.text === 'undefined') {
        return [{ kind: 'expr', value: host('process.setExitCode', [{ kind: 'undefined', type: 'optionalnumber' }], 'void').ir }];
      }
      const value = ctx.expression(right, locals);
      if (value.type !== 'f64' && value.type !== 'optionalnumber') fail(node.right, 'process.exitCode is set to a number or undefined');
      return [{ kind: 'expr', value: host('process.setExitCode', [ctx.coerce(value, 'optionalnumber', node.right)], 'void').ir }];
    }
    if (dot && ctx.browser) {
      const set = canvas.assignment(node, locals);
      if (set) return set;
    }
    const owner = interfaceAt(node.left.expression);
    if (dot && owner === 'AbortSignal' && node.left.name.text === 'onabort') {
      // Node.js registers the handler as a listener when it is first set, and keeps that place.
      if (node.operatorToken.kind !== K.EqualsToken) fail(node, 'only = assigns signal.onabort');
      const signal = lower(node.left.expression, locals, 'host<abortsignal>', 'the signal');
      const right = strip(node.right);
      const handler = right.kind === K.NullKeyword ? { kind: 'undefined', type: 'optional<func<void>>' } : { kind: 'some', value: abortListener(right, locals) };
      return [{ kind: 'expr', value: host('abort.setHandler', [signal, handler], 'void').ir }];
    }
    if (owner !== 'URL' && owner !== 'URLSearchParams') return undefined;
    const key = dot ? node.left.name : strip(node.left.argumentExpression);
    if (!dot && !ts.isStringLiteralLike(key)) fail(key, 'URL assignment needs a literal component');
    const name = key.text;
    const index = URL_COMPONENTS.indexOf(name);
    if (owner !== 'URL' || index < 0 || name === 'origin') fail(node.left, `${owner}.${name} cannot be set in compiled code`);
    const receiver = lower(node.left.expression, locals, 'host<url>', 'the URL');
    const read = target => host('url.get', [bits(index), target], 'text').ir;
    const write = (target, value) => ({ kind: 'expr',
      value: host(index === 0 ? 'url.setHref' : 'url.set', [bits(index), target, value], 'void').ir });
    const right = () => lower(node.right, locals, 'text', `the ${name}`);
    const op = node.operatorToken.kind;
    if (op === K.EqualsToken) return [write(receiver, right())];
    // Components always read as strings, including when empty.
    if (op === K.QuestionQuestionEqualsToken) return [{ kind: 'expr', value: read(receiver) }];
    const target = { kind: 'variable', name: '__tsr_url' + urlAssignment++ };
    const hold = { kind: 'let', name: target.name, type: 'host<url>', mutable: false, value: receiver };
    if (op === K.PlusEqualsToken) {
      const suffix = ctx.toText(ctx.expression(node.right, locals), node.right);
      return [hold, write(target, { kind: 'textconcat', left: read(target), right: suffix })];
    }
    if (op === K.AmpersandAmpersandEqualsToken || op === K.BarBarEqualsToken) {
      const present = { kind: 'truthy', value: read(target) };
      const test = op === K.BarBarEqualsToken ? { kind: 'unary', op: '!', value: present } : present;
      return [hold, { kind: 'if', test, yes: [write(target, right())] }];
    }
    fail(node, `unsupported assignment to URL.${name}`);
  }

  // The index of a literal digest name (NODE_DIGESTS).
  function digestAlgorithm(node, what) {
    const name = node && strip(node);
    if (!name || !ts.isStringLiteralLike(name)) fail(node ?? what, `${what} takes a literal algorithm name`);
    const index = NODE_DIGESTS.findIndex(names => names.includes(name.text.toLowerCase()));
    if (index < 0) fail(name, `${what}: the ${name.text} digest is not supported by the host layer`);
    return bits(index);
  }

  // A literal Buffer encoding of node:crypto.
  function cryptoEncoding(node, what) {
    const name = strip(node);
    if (!ts.isStringLiteralLike(name) || !CRYPTO_ENCODINGS.has(name.text)) {
      fail(node, `${what} must be a literal encoding (${[...CRYPTO_ENCODINGS].join(', ')})`);
    }
    return textLiteral(name.text);
  }

  // Data to hash: bytes, or a string as UTF-8.
  function hashData(node, locals, what) {
    const value = ctx.expression(strip(node), locals);
    if (value.type === 'text') return ctx.coerce(host('nodeCrypto.utf8', [value.ir], 'typed<u8>'), 'bytes', node);
    return lower(node, locals, 'bytes', what);
  }

  // The streams runtime's incremental inflater (`DecompressionStream`, src/streams-runtime.ts):
  // its ambient functions `__tsrInflater*`, each one host operation.
  const INFLATER_OPS = new Map([
    ['__tsrInflaterOpen', ['zlib.inflaterOpen', ['f64'], 'f64']],
    ['__tsrInflaterWrite', ['zlib.inflaterWrite', ['f64', 'bytes'], 'f64']],
    ['__tsrInflaterFinish', ['zlib.inflaterFinish', ['f64'], 'f64']],
    ['__tsrInflaterChunk', ['zlib.inflaterChunk', ['f64'], 'typed<u8>']],
    ['__tsrInflaterClose', ['zlib.inflaterClose', ['f64'], 'void']],
    ['__tsrDeflaterOpen', ['zlib.deflaterOpen', ['f64'], 'f64']],
    ['__tsrDeflaterWrite', ['zlib.deflaterWrite', ['f64', 'bytes'], 'f64']],
    ['__tsrDeflaterFinish', ['zlib.deflaterFinish', ['f64'], 'f64']],
    ['__tsrDeflaterChunk', ['zlib.deflaterChunk', ['f64'], 'typed<u8>']],
    ['__tsrDeflaterClose', ['zlib.deflaterClose', ['f64'], 'void']],
    // The fetch part's key for a response (its `response.body` stream).
    ['__tsrResponseId', ['response.id', ['host<response>'], 'f64']],
    // The streams runtime's bodies the program made (`new Request(url, { body })`, ...).
    ['__tsrResponseHasBody', ['response.hasBody', ['host<response>'], 'bool']],
    ['__tsrResponseBodyBytes', ['response.bodyBytes', ['host<response>'], 'typed<u8>']],
    ['__tsrResponseMimeType', ['response.mimeType', ['host<response>'], 'text']],
    ['__tsrRequestId', ['request.id', ['host<request>'], 'f64']],
    ['__tsrEmptyBody', ['fetch.empty', [], 'typed<u8>']],
    ['__tsrBodyArrayBufferOf', ['fetch.bytesBuffer', ['bytes'], 'typed<u8>']],
    ['__tsrBodyBlobOf', ['fetch.blobOf', ['bytes', 'text'], 'host<blob>']],
    // Blob.stream's reader (src/streams.mjs).
    ['__tsrBlobEntries', ['blob.streamEntries', ['host<blob>'], 'f64']],
    ['__tsrBlobGap', ['blob.streamGap', ['host<blob>', 'f64'], 'bool']],
    ['__tsrBlobPart', ['blob.streamPart', ['host<blob>', 'f64'], 'typed<u8>']],
    ['__tsrRequestHasBody', ['request.hasBody', ['host<request>'], 'bool']],
    ['__tsrRequestBodyBytes', ['request.bodyBytes', ['host<request>'], 'typed<u8>']],
    ['__tsrRequestMimeType', ['request.mimeType', ['host<request>'], 'text']],
    ['__tsrBrotliDecoderOpen', ['zlib.brotliDecoderOpen', ['f64'], 'f64']],
    ['__tsrBrotliDecoderWrite', ['zlib.brotliDecoderWrite', ['f64', 'bytes'], 'f64']],
    ['__tsrBrotliDecoderFinish', ['zlib.brotliDecoderFinish', ['f64'], 'f64']],
    ['__tsrBrotliDecoderChunk', ['zlib.brotliDecoderChunk', ['f64'], 'typed<u8>']],
    ['__tsrBrotliDecoderClose', ['zlib.brotliDecoderClose', ['f64'], 'void']],
    ['__tsrBrotliEncoderOpen', ['zlib.brotliEncoderOpen', [], 'f64']],
    ['__tsrBrotliEncoderWrite', ['zlib.brotliEncoderWrite', ['f64', 'bytes'], 'f64']],
    ['__tsrBrotliEncoderFinish', ['zlib.brotliEncoderFinish', ['f64'], 'f64']],
    ['__tsrBrotliEncoderChunk', ['zlib.brotliEncoderChunk', ['f64'], 'typed<u8>']],
    ['__tsrBrotliEncoderClose', ['zlib.brotliEncoderClose', ['f64'], 'void']],
    // The handles of node:zlib's stream classes (src/node-streams-runtime.ts).
    ...STDIN_OPS,
    ...PROCESS_INFO_OPS,
    ['__tsrFsOpenStream', ['fs.openStream', ['text', 'text'], 'f64']],
    ['__tsrFsReadStream', ['fs.readStream', ['f64', 'f64', 'f64'], 'typed<u8>']],
    ['__tsrFsWriteStream', ['fs.writeStream', ['f64', 'bytes'], 'bool']],
    ['__tsrFsStreamFailed', ['fs.streamFailed', [], 'bool']],
    ['__tsrFsStreamError', ['fs.streamError', [], 'error']],
    ['__tsrFsCloseStream', ['fs.closeStream', ['f64'], 'void']],
    ['__tsrZlibHandleWrite', ['zlib.zlibHandleWrite', ['f64', 'f64', 'bytes', 'f64'], 'f64']],
    ['__tsrZlibHandleOutput', ['zlib.zlibHandleOutput', ['f64'], 'typed<u8>']],
    ['__tsrZlibHandleError', ['zlib.zlibHandleError', ['f64'], 'error']],
    ['__tsrZlibHandleClose', ['zlib.zlibHandleClose', ['f64'], 'void']],
    ['__tsrBrotliHandleWrite', ['zlib.brotliHandleWrite', ['f64', 'f64', 'bytes', 'f64'], 'f64']],
    ['__tsrBrotliHandleOutput', ['zlib.brotliHandleOutput', ['f64'], 'typed<u8>']],
    ['__tsrBrotliHandleError', ['zlib.brotliHandleError', ['f64'], 'error']],
    ['__tsrBrotliHandleClose', ['zlib.brotliHandleClose', ['f64'], 'void']],
    ['__tsrZstdHandleWrite', ['zlib.zstdHandleWrite', ['f64', 'f64', 'bytes', 'f64'], 'f64']],
    ['__tsrZstdHandleOutput', ['zlib.zstdHandleOutput', ['f64'], 'typed<u8>']],
    ['__tsrZstdHandleError', ['zlib.zstdHandleError', ['f64'], 'error']],
    ['__tsrZstdHandleClose', ['zlib.zstdHandleClose', ['f64'], 'void']],
    // Node.js's webstreams adapters over a zlib stream (src/streams-runtime.ts).
    ['__tsrZlibWebAdapted', ['zlib.webAdapted', ['error'], 'error']],
    ['__tsrZlibAbortError', ['zlib.abortError', [], 'error']],
    ['__tsrZlibReasonTruthy', ['zlib.reasonTruthy', ['error'], 'bool']],
    ['__tsrZlibReasonError', ['zlib.reasonError', ['error'], 'error']],
  ]);
  // `__tsrZlibStreamOpen(mode, options)`, which src/node-streams.mjs writes for
  // `createGzip(options)` and the other stream classes: the handle of Node.js's mode (1 DEFLATE
  // to 9 BROTLI_ENCODE, 10 ZSTD_COMPRESS, 11 ZSTD_DECOMPRESS), with the options packed as the
  // synchronous forms pack them.
  function zlibStreamOpen(node) {
    if (!ts.isIdentifier(node.expression) || node.expression.text !== '__tsrZlibStreamOpen') return undefined;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.body) return undefined;
    const [modeArg, optionsArg, nameArg] = node.arguments;
    const mode = Number(strip(modeArg).text);
    const name = strip(nameArg).text;
    const options = optionsArg && !ctx.isUndefined(strip(optionsArg)) ? optionsArg : undefined;
    if (mode >= 10) {
      // On wasm32 it is a stream of Node.js's own node:zlib, which a page does not have.
      if (ctx.browser) fail(node, `${name} of node:zlib is not available with --target browser: on wasm32 Zstandard runs on Node.js's own node:zlib`);
      const [pairs, pledged] = zstdOptions(options, name, mode === 10);
      const params = { kind: 'literal', type: 'f64', value: pairs.map(([key, value]) => `${key}:${value}`).join(';') || '-' };
      return host('zlib.zstdHandleOpen', [bits(mode), params, bits(mode === 10 ? pledged : -1)], 'f64');
    }
    if (mode >= 8) {
      if (mode === 8 && options) fail(options, `the options of ${name} are unsupported`);
      const [packed, sizeHint] = mode === 9 ? brotliOptions(options, name) : [0, 0];
      return host('zlib.brotliHandleOpen', [bits(mode), bits(packed), bits(sizeHint)], 'f64');
    }
    const compressing = mode === 1 || mode === 3 || mode === 5;
    if (!compressing && options) fail(options, `the options of ${name} are unsupported`);
    const packed = compressing ? zlibOptions(options, { 1: 0, 3: 2, 5: 1 }[mode], name) : 0;
    return host('zlib.zlibHandleOpen', [bits(mode), bits(packed), bits(0)], 'f64');
  }

  function inflaterCall(node, locals) {
    const opened = zlibStreamOpen(node);
    if (opened) return opened;
    if (ts.isIdentifier(node.expression) && node.expression.text === '__tsrStdinRead' && node.arguments.length === 1) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (declaration && ts.isFunctionDeclaration(declaration) && !declaration.body) {
        if (ctx.browser) fail(node, 'process.stdin is not available with --target browser, which has no standard input');
        // A sync export that reads runs the event loop, as one with a listener does.
        processEvents = true;
        return host('process.stdinRead', [abortListener(node.arguments[0], locals)], 'void');
      }
    }
    if (ts.isIdentifier(node.expression) && node.expression.text === '__tsrZlibHandleTurn' && node.arguments.length === 1) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (declaration && ts.isFunctionDeclaration(declaration) && !declaration.body) {
        return host('zlib.handleTurn', [abortListener(node.arguments[0], locals)], 'void');
      }
    }
    if (!ts.isIdentifier(node.expression) || !INFLATER_OPS.has(node.expression.text)) return undefined;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.body
        || !declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) return undefined;
    const [op, params, result] = INFLATER_OPS.get(node.expression.text);
    // A sync export that warns runs the event loop, which writes the warning.
    if (PROCESS_LOOP_OPS.has(node.expression.text)) processEvents = true;
    if (node.arguments.length !== params.length) fail(node, `${node.expression.text} takes ${params.length} arguments`);
    const args = node.arguments.map((arg, index) => params[index] === 'error' ? ctx.errorValue(arg, locals)
      : lower(arg, locals, params[index], 'the inflater argument'));
    return host(op, args, result);
  }

  // `inflateSync(data)`, the other decompressions and `crc32` of node:zlib.
  function zlibCall(node, name, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const data = arg => {
      const value = ctx.expression(strip(arg), locals);
      if (value.type === 'text') return ctx.coerce(host('zlib.utf8', [value.ir], 'typed<u8>'), 'bytes', arg);
      // A DataView: Node.js compresses the bytes it views.
      if (value.type === 'dataview') return value.ir;
      return lower(arg, locals, 'bytes', 'the data');
    };
    if (ZLIB_DECOMPRESSIONS.has(name)) {
      if (args.length !== 1) fail(node, `${name} takes the data (options are unsupported)`);
      return host('zlib.decompress', [bits(ZLIB_DECOMPRESSIONS.get(name)), data(args[0])], 'host<buffer>');
    }
    if (name === 'brotliDecompressSync') {
      if (args.length !== 1) fail(node, 'brotliDecompressSync takes the data (options are unsupported)');
      return host('zlib.brotliDecompress', [data(args[0])], 'host<buffer>');
    }
    if (ZLIB_CALLBACKS.has(name)) {
      if (args.length !== 2) fail(node, `${name} takes the data and a callback (options are unsupported)`);
      const input = data(args[0]);
      const callback = zlibCallback(args[1], locals, name);
      const op = (name === 'brotliDecompress' ? 'zlib.brotliCallback' : 'zlib.inflateCallback') + (callback.optional ? 'Optional' : '');
      const mode = ZLIB_CALLBACKS.get(name);
      return host(op, mode === undefined ? [input, callback.ir] : [bits(mode), input, callback.ir], 'void');
    }
    if (name === 'crc32') {
      if (args.length !== 1 && args.length !== 2) fail(node, 'crc32 takes data and an optional starting value');
      const value = args[1] ? lower(args[1], locals, 'f64', 'the starting value') : bits(0);
      return host('zlib.crc32', [data(args[0]), value], 'f64');
    }
    if (ZLIB_COMPRESSIONS.has(name)) {
      if (args.length !== 1 && args.length !== 2) fail(node, `${name} takes the data and optional options`);
      const mode = ZLIB_COMPRESSIONS.get(name);
      return host('zlib.compress', [bits(zlibOptions(args[1], mode, name)), data(args[0])], 'host<buffer>');
    }
    if (ZLIB_COMPRESSION_CALLBACKS.has(name)) {
      if (args.length !== 2 && args.length !== 3) fail(node, `${name} takes the data, optional options and a callback`);
      const mode = ZLIB_COMPRESSION_CALLBACKS.get(name);
      const options = bits(zlibOptions(args.length === 3 ? args[1] : undefined, mode, name));
      const input = data(args[0]);
      const callback = zlibCallback(args.at(-1), locals, name);
      return host('zlib.compressCallback' + (callback.optional ? 'Optional' : ''), [options, input, callback.ir], 'void');
    }
    if (name === 'brotliCompressSync') {
      if (args.length !== 1 && args.length !== 2) fail(node, 'brotliCompressSync takes the data and optional options');
      const [options, sizeHint] = brotliOptions(args[1], name);
      return host('zlib.brotliCompress', [bits(options), bits(sizeHint), data(args[0])], 'host<buffer>');
    }
    if (name === 'brotliCompress') {
      if (args.length !== 2 && args.length !== 3) fail(node, 'brotliCompress takes the data, optional options and a callback');
      const [options, sizeHint] = brotliOptions(args.length === 3 ? args[1] : undefined, name);
      const input = data(args[0]);
      const callback = zlibCallback(args.at(-1), locals, name);
      return host('zlib.brotliCompressCallback' + (callback.optional ? 'Optional' : ''), [bits(options), bits(sizeHint), input, callback.ir], 'void');
    }
    if (ZSTD_FUNCTIONS.has(name)) return zstdCall(node, name, locals, data);
    fail(node, `${name} of node:zlib is not supported by the host layer`);
  }

  // `zstdCompressSync(data, options)`, `zstdDecompressSync` and their callback forms: Node.js's
  // zstd, the C library (native/src/host/zlib.rs). The options are written out (see zstdOptions).
  function zstdCall(node, name, locals, data) {
    const args = node.arguments;
    const [compress, callback] = ZSTD_FUNCTIONS.get(name);
    // On wasm32 it is Node.js's own node:zlib, which a page does not have.
    if (ctx.browser) fail(node, `${name} of node:zlib is not available with --target browser: on wasm32 Zstandard runs on Node.js's own node:zlib`);
    if (callback ? args.length !== 2 && args.length !== 3 : args.length !== 1 && args.length !== 2) {
      fail(node, `${name} takes the data${callback ? ', optional options and a callback' : ' and optional options'}`);
    }
    const options = callback ? (args.length === 3 ? args[1] : undefined) : args[1];
    const [pairs, pledged] = zstdOptions(options, name, compress);
    const params = { kind: 'literal', type: 'f64', value: pairs.map(([key, value]) => `${key}:${value}`).join(';') || '-' };
    const head = compress ? [params, bits(pledged)] : [params];
    const op = compress ? 'zlib.zstdCompress' : 'zlib.zstdDecompress';
    const input = data(args[0]);
    if (!callback) return host(op, [...head, input], 'host<buffer>');
    const fn = zlibCallback(args.at(-1), locals, name);
    return host(op + 'Callback' + (fn.optional ? 'Optional' : ''), [...head, input, fn.ir], 'void');
  }

  // The options of a Zstandard function (`{ params: { [constants.ZSTD_c_compressionLevel]: 19 } }`):
  // an object literal of `params`, whose keys are parameter numbers (number or string literals,
  // or node:zlib's `constants`) and whose values are number or boolean literals or constants, and
  // `pledgedSrcSize`, a non-negative number literal. Node.js stores each value as a uint32 and
  // skips 0xFFFFFFFF (so a level of -1 is the default level 3); the library then checks it, at run
  // time. Keys Node.js rejects fail here. Returns the (key, value) pairs in the order of their keys,
  // each value as the C `int` Node.js passes, and the pledged size (-1 for none).
  function zstdOptions(arg, name, compress) {
    const raw = new Map();
    let pledged = -1;
    const maxParam = compress ? 402 : 100;
    if (arg) {
      const bare = strip(arg);
      if (!ts.isObjectLiteralExpression(bare)) fail(arg, `the options of ${name} must be an object literal of params and pledgedSrcSize`);
      const constants = { ...ZLIB_CONSTANTS, ...ZSTD_CONSTANTS };
      for (const prop of bare.properties) {
        const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
        if (!ts.isPropertyAssignment(prop) || (key !== 'params' && key !== 'pledgedSrcSize')) {
          fail(prop, `${name} supports the options params and pledgedSrcSize (chunkSize, flush, dictionary and the other options change how Node.js runs the stream)`);
        }
        if (key === 'pledgedSrcSize') {
          const value = zlibOptionValue(prop.initializer, {});
          if (value === undefined) fail(prop.initializer, `the pledgedSrcSize of ${name} must be a number literal`);
          if (value < 0) fail(prop.initializer, `the pledgedSrcSize of ${name} may not be negative (Node.js throws ERR_INVALID_ARG_VALUE)`);
          if (!(value <= Number.MAX_SAFE_INTEGER)) fail(prop.initializer, `the pledgedSrcSize of ${name} must be at most 2^53 - 1`);
          // V8's IntegerValue truncates a fraction.
          pledged = Math.trunc(value);
          continue;
        }
        const params = strip(prop.initializer);
        if (!ts.isObjectLiteralExpression(params)) fail(prop.initializer, `the params of ${name} must be an object literal`);
        const texts = new Map();
        for (const param of params.properties) {
          if (!ts.isPropertyAssignment(param)) fail(param, `the params of ${name} must be properties whose values are written out`);
          const text = zstdParamKey(param.name, constants);
          if (text === undefined) {
            fail(param.name, `a zstd parameter's key must be a number literal, a string literal or a node:zlib constant (constants.ZSTD_c_compressionLevel)`);
          }
          const init = strip(param.initializer);
          const value = init.kind === ts.SyntaxKind.TrueKeyword ? 1 : init.kind === ts.SyntaxKind.FalseKeyword ? 0
            : zlibOptionValue(init, constants);
          if (value === undefined) {
            fail(param.initializer, `a zstd parameter's value must be a number or boolean literal or a node:zlib constant (Node.js throws ERR_INVALID_ARG_TYPE for other types)`);
          }
          // A later property with the same key replaces the earlier one, as in the object.
          texts.set(text, [param.name, value]);
        }
        for (const [text, [at, value]] of texts) {
          const key = +text;
          if (!Number.isInteger(key) || key < 0 || key > maxParam || raw.has(key)) {
            fail(at, `${text} is not a valid zstd parameter (Node.js throws ERR_ZSTD_INVALID_PARAM)`);
          }
          raw.set(key, value >>> 0);
        }
      }
    }
    const pairs = [...raw].filter(([, value]) => value !== 0xFFFFFFFF).sort(([a], [b]) => a - b).map(([key, value]) => [key, value | 0]);
    if (compress && pairs.some(([key, value]) => key === 160 && value === 2)) {
      fail(arg, 'ZSTD_c_enableLongDistanceMatching 2 (off) is unsupported: the zstd-safe crate passes it only as 0 or 1');
    }
    return [pairs, pledged];
  }
  // The text of a zstd parameter's key, as Node.js's `Object.keys` gives it.
  function zstdParamKey(name, constants) {
    if (ts.isNumericLiteral(name)) return String(Number(name.text));
    if (ts.isStringLiteral(name)) return name.text;
    if (ts.isComputedPropertyName(name)) {
      const value = zlibOptionValue(name.expression, constants);
      if (value !== undefined) return String(value);
      const bare = strip(name.expression);
      if (ts.isStringLiteralLike(bare)) return bare.text;
    }
    return undefined;
  }

  // The options of a compression (`{ level: 9 }`): an object literal whose properties are
  // `level`, `windowBits`, `memLevel` and `strategy`, each a number literal or one of
  // node:zlib's `constants`, in Node.js's range; packed for the runtime (native/src/host/zlib.rs).
  function zlibOptions(arg, mode, name) {
    const values = Object.fromEntries(Object.entries(ZLIB_OPTIONS).map(([key, [, , fallback]]) => [key, fallback]));
    if (arg) {
      const bare = strip(arg);
      if (!ts.isObjectLiteralExpression(bare)) {
        fail(arg, `the options of ${name} must be an object literal of level, windowBits, memLevel and strategy`);
      }
      for (const prop of bare.properties) {
        const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
        if (!ts.isPropertyAssignment(prop) || !key || !Object.hasOwn(ZLIB_OPTIONS, key)) {
          fail(prop, `${name} supports the options level, windowBits, memLevel and strategy`);
        }
        const value = zlibOptionValue(prop.initializer);
        if (value === undefined) {
          fail(prop.initializer, `the ${key} option of ${name} must be a number literal or a node:zlib constant`);
        }
        const [min, max] = ZLIB_OPTIONS[key];
        const low = key === 'windowBits' && mode === 2 ? 9 : min;
        if (!Number.isInteger(value) || value < low || value > max) {
          fail(prop.initializer, `the ${key} option of ${name} must be an integer from ${low} to ${max} (Node.js throws a RangeError)`);
        }
        values[key] = value;
      }
    }
    // zlib's default level is 6; Node.js's raw deflate widens an 8-bit window to 9 bits.
    const level = values.level === -1 ? 6 : values.level;
    const windowBits = mode === 1 && values.windowBits === 8 ? 9 : values.windowBits;
    return mode | level << 2 | windowBits << 6 | values.memLevel << 10 | values.strategy << 14;
  }
  function zlibOptionValue(expr, constants = ZLIB_CONSTANTS) {
    const bare = strip(expr);
    if (ts.isNumericLiteral(bare)) return Number(bare.text);
    if (ts.isPrefixUnaryExpression(bare) && bare.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(bare.operand)) {
      return -Number(bare.operand.text);
    }
    if (ts.isPropertyAccessExpression(bare) && Object.hasOwn(constants, bare.name.text)) {
      const owner = bare.expression;
      const isConstants = ts.isPropertyAccessExpression(owner) ? owner.name.text === 'constants'
        : ts.isIdentifier(owner) && owner.text === 'constants';
      const declaration = checker.getSymbolAtLocation(bare)?.declarations?.[0];
      if (isConstants && declaration && /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u.test(declaration.getSourceFile().fileName)) {
        return constants[bare.name.text];
      }
    }
    return undefined;
  }

  // The options of a Brotli compression (`{ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }`):
  // an object literal of `params`, an object literal whose keys are parameter numbers (number or
  // string literals, or node:zlib's `constants`) and whose values are number or boolean literals
  // or constants. Node.js stores each value as a uint32 (skipping 0xFFFFFFFF) and the encoder
  // clamps the quality, window and block size and ignores distance parameters it cannot use; the
  // values it ends up with are packed for the runtime (native/src/host/zlib.rs), with the size
  // hint apart.
  function brotliOptions(arg, name) {
    const raw = new Map();
    if (arg) {
      const bare = strip(arg);
      if (!ts.isObjectLiteralExpression(bare)) fail(arg, `the options of ${name} must be an object literal of params`);
      for (const prop of bare.properties) {
        const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
        if (!ts.isPropertyAssignment(prop) || key !== 'params') {
          fail(prop, `${name} supports the params option (chunkSize, flush and the other options change how Node.js runs the stream)`);
        }
        const params = strip(prop.initializer);
        if (!ts.isObjectLiteralExpression(params)) fail(prop.initializer, `the params of ${name} must be an object literal`);
        for (const param of params.properties) {
          if (!ts.isPropertyAssignment(param)) fail(param, `the params of ${name} must be properties whose values are written out`);
          const text = brotliParamKey(param.name);
          if (text === undefined) {
            fail(param.name, `a Brotli parameter's key must be a number literal, a string literal or a node:zlib constant (constants.BROTLI_PARAM_QUALITY)`);
          }
          const key = +text;
          if (!Number.isInteger(key) || key < 0 || key > 8) fail(param.name, `${text} is not a valid Brotli parameter (Node.js throws ERR_BROTLI_INVALID_PARAM)`);
          if (raw.has(key)) fail(param.name, `Brotli parameter ${key} is given twice (Node.js throws ERR_BROTLI_INVALID_PARAM)`);
          const init = strip(param.initializer);
          const value = init.kind === ts.SyntaxKind.TrueKeyword ? 1 : init.kind === ts.SyntaxKind.FalseKeyword ? 0
            : zlibOptionValue(init, { ...ZLIB_CONSTANTS, ...BROTLI_CONSTANTS });
          if (value === undefined) {
            fail(param.initializer, `a Brotli parameter's value must be a number or boolean literal or a node:zlib constant`);
          }
          raw.set(key, value >>> 0);
        }
      }
    }
    // Node.js skips a parameter of 0xFFFFFFFF (its mark for one not given).
    const given = key => raw.has(key) && raw.get(key) !== 0xFFFFFFFF;
    const value = (key, fallback) => given(key) ? raw.get(key) : fallback;
    const clamp = (number, min, max) => Math.min(max, Math.max(min, number));
    if (given(4) && raw.get(4) > 1) {
      fail(arg, `the Brotli parameter BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING must be 0 or 1 (Node.js throws ERR_ZLIB_INITIALIZATION_FAILED)`);
    }
    // A large window (any value but 0) lets the window grow to 30 bits.
    const large = value(6, 0) !== 0 ? 1 : 0;
    // The encoder reads the quality, window and block size as ints.
    const quality = clamp(value(1, 11) | 0, 0, 11);
    const lgwin = clamp(value(2, 22) | 0, 10, large ? 30 : 24);
    const lgblockValue = value(3, 0) | 0;
    const lgblock = lgblockValue === 0 ? 0 : clamp(lgblockValue, 16, 24);
    // Only the font mode is told apart from the others.
    const modeValue = value(0, 0);
    const mode = modeValue <= 2 ? modeValue : 0;
    // Distance parameters the encoder would not use are dropped, as it drops them.
    let npostfix = value(7, 0);
    let ndirect = value(8, 0);
    if (npostfix > 3 || ndirect > 120 || (((ndirect >>> npostfix) & 15) << npostfix) !== ndirect) {
      npostfix = 0;
      ndirect = 0;
    }
    const options = quality | lgwin << 4 | lgblock << 9 | mode << 14 | value(4, 0) << 16 | npostfix << 17 | ndirect << 19 | large << 26;
    return [options, value(5, 0)];
  }
  // The text of a Brotli parameter's key, as Node.js's `Object.keys` gives it.
  function brotliParamKey(name) {
    if (ts.isNumericLiteral(name)) return String(Number(name.text));
    if (ts.isStringLiteral(name)) return name.text;
    if (ts.isComputedPropertyName(name)) {
      const value = zlibOptionValue(name.expression, { ...ZLIB_CONSTANTS, ...BROTLI_CONSTANTS });
      if (value !== undefined) return String(value);
      const bare = strip(name.expression);
      if (ts.isStringLiteralLike(bare)) return bare.text;
    }
    return undefined;
  }

  // `performance.mark(...)`, `measure`, `getEntries`, `getEntriesByName`, `getEntriesByType`,
  // `clearMarks` and `clearMeasures`, and the properties of the entries they return
  // (native/src/host/time.rs).
  function performanceExpression(node, locals) {
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken
        && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      const owner = interfaceAt(node.expression);
      if (!owner?.startsWith('Performance') || owner === 'Performance') return undefined;
      const type = { name: 'text', entryType: 'text', startTime: 'f64', duration: 'f64', detail: 'dyn' }[node.name.text];
      if (!type || node.name.text === 'detail' && owner === 'PerformanceEntry') {
        fail(node, `${owner}.prototype.${node.name.text} is not supported by the host layer`);
      }
      return host(`performanceEntry.${node.name.text}`, [lower(node.expression, locals, 'host<perfentry>', 'the performance entry')], type);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken
        || globalName(node.expression.expression) !== 'performance') return undefined;
    const method = node.expression.name.text;
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const expect = (counts, usage) => {
      if (!counts.includes(args.length)) fail(node, `performance.${method} takes ${usage}`);
    };
    const absent = arg => !arg || ctx.isUndefined(strip(arg));
    const optionalText = (arg, what) => absent(arg) ? none('optionaltext')
      : ctx.coerce(ctx.expression(strip(arg), locals), 'optionaltext', arg);
    const text = (arg, what) => lower(arg, locals, 'text', what);
    // `resource` entries come from `fetch`, which compiled code does not record.
    const noResources = what => {
      if (ctx.usesFetch()) fail(node, `${what} in a program that calls fetch is unsupported: Node.js records a resource entry for each fetch, which compiled code does not`);
    };
    const resourceType = arg => {
      const type = strip(arg);
      if (!ts.isStringLiteralLike(type) || type.text === 'resource') noResources(`performance.${method} of ${ts.isStringLiteralLike(type) ? "'resource'" : 'a type computed at run time'}`);
    };
    switch (method) {
      case 'mark': {
        expect([1, 2], 'a name and optional options ({ startTime, detail })');
        const name = text(args[0], 'the mark name');
        const options = performanceOptions(args[1], ['startTime', 'detail'], locals);
        return host('performance.mark', [name, options.number('startTime', 'the startTime'), options.detail()], 'host<perfentry>');
      }
      case 'measure': {
        expect([1, 2, 3], 'a name, an optional start mark or options ({ start, end, duration, detail }) and an optional end mark');
        const name = text(args[0], 'the measure name');
        const second = args[1] && strip(args[1]);
        const milestoneCheck = arg => {
          const bare = arg && strip(arg);
          if (bare && ts.isStringLiteralLike(bare) && MILESTONES.includes(bare.text)) {
            fail(arg, `measuring from Node.js's ${bare.text} milestone is unsupported: its time depends on how Node.js started`);
          }
        };
        milestoneCheck(second);
        milestoneCheck(args[2]);
        let kind = 0;
        let points = [none('optionaltext'), none('optionalnumber'), none('optionaltext'), none('optionalnumber'), none('optionalnumber')];
        let detail = performanceOptions(undefined, [], locals).detail();
        if (!absent(second) && ts.isObjectLiteralExpression(second)) {
          kind = 2;
          const options = performanceOptions(second, ['start', 'end', 'duration', 'detail'], locals, milestoneCheck);
          points = [...options.point('start'), ...options.point('end'), options.number('duration', 'the duration')];
          detail = options.detail();
        } else if (!absent(second)) {
          const start = ctx.expression(second, locals);
          if (start.type !== 'text' && start.type !== 'optionaltext') {
            fail(second, 'the start of performance.measure must be a mark name or an object literal of options');
          }
          kind = 1;
          points[0] = ctx.coerce(start, 'optionaltext', second);
        }
        const end = optionalText(args[2], 'the end mark');
        if (args[2] && !absent(args[2]) && kind === 2 && !ctx.isPure(strip(args[2]))) {
          fail(args[2], 'an end mark after measure options must be free of side effects (the host layer reads the options first)');
        }
        return host('performance.measure', [name, bits(kind), ...points, end, detail], 'host<perfentry>');
      }
      case 'getEntries':
        expect([0], 'no arguments');
        noResources('performance.getEntries()');
        return host('performance.getEntries', [], 'array<host<perfentry>>');
      case 'getEntriesByName':
        expect([1, 2], 'a name and an optional entry type');
        if (absent(args[1])) noResources('performance.getEntriesByName without an entry type');
        else resourceType(args[1]);
        return host('performance.getEntriesByName', [text(args[0], 'the entry name'), optionalText(args[1], 'the entry type')],
          'array<host<perfentry>>');
      case 'getEntriesByType':
        expect([1], 'an entry type');
        resourceType(args[0]);
        return host('performance.getEntriesByType', [text(args[0], 'the entry type')], 'array<host<perfentry>>');
      case 'clearMarks':
      case 'clearMeasures':
        expect([0, 1], 'an optional name');
        return host(`performance.${method}`, [optionalText(args[0], 'the name')], 'void');
      default:
        return undefined;
    }
  }

  // The options object literal of `performance.mark` or `performance.measure` (or none). Its
  // values are evaluated in the order the runtime takes them, so values with side effects must
  // come in that order (`order`).
  function performanceOptions(arg, allowed, locals, check = () => {}) {
    const bare = arg && strip(arg);
    let properties = new Map();
    if (bare && !ctx.isUndefined(bare)) {
      properties = literalProperties(bare, 'performance options', allowed);
      if (!properties) fail(arg, 'performance options must be an object literal');
      const impure = [...properties].filter(([, value]) => !ctx.isPure(ts.isShorthandPropertyAssignment(value) ? value.name : strip(value)));
      const order = impure.map(([key]) => allowed.indexOf(key));
      if (order.some((index, at) => at > 0 && index < order[at - 1])) {
        fail(arg, `performance options with side effects must list them in the order ${allowed.join(', ')}`);
      }
    }
    const value = key => {
      const node = properties.get(key);
      if (!node || !ts.isShorthandPropertyAssignment(node) && ctx.isUndefined(strip(node))) return undefined;
      check(node);
      return { node, value: ts.isShorthandPropertyAssignment(node) ? ctx.shorthandValue(node, locals) : ctx.expression(strip(node), locals) };
    };
    return {
      number(key, what) {
        const got = value(key);
        if (!got) return none('optionalnumber');
        if (got.value.type !== 'f64' && got.value.type !== 'optionalnumber') fail(got.node, `${what} must be a number`);
        return ctx.coerce(got.value, 'optionalnumber', got.node);
      },
      // A start or end: a mark name or a time.
      point(key) {
        const got = value(key);
        if (!got) return [none('optionaltext'), none('optionalnumber')];
        if (got.value.type === 'text' || got.value.type === 'optionaltext') return [ctx.coerce(got.value, 'optionaltext', got.node), none('optionalnumber')];
        if (got.value.type === 'f64' || got.value.type === 'optionalnumber') return [none('optionaltext'), ctx.coerce(got.value, 'optionalnumber', got.node)];
        fail(got.node, `the ${key} of performance.measure must be a mark name or a time, got ${got.value.type}`);
      },
      // `detail`, cloned as a dynamic value (null when absent, null or undefined).
      detail() {
        const got = value('detail');
        if (!got || got.node.kind === ts.SyntaxKind.NullKeyword) return ctx.coerce({ type: 'undefined', ir: null, null: true }, 'dyn', arg ?? undefined);
        // (Node.js keeps a structured clone, which an object with identity is not here.)
        // (Node.js throws a DataCloneError for a function.)
        if (/^(?:fn<|func<)/u.test(got.value.type)) fail(got.node, 'a function as the detail of a performance entry is unsupported');
        if (/^(?:class<|date$|map<|set<)/u.test(got.value.type)) fail(got.node, 'a class instance, Date, Map or Set as the detail of a performance entry is unsupported');
        return ctx.coerce(got.value, 'dyn', ts.isShorthandPropertyAssignment(got.node) ? got.node.name : strip(got.node));
      },
    };
  }

  // The callback of `inflate(data, callback)` and the other asynchronous decompressions:
  // `(error: Error | null, result: Buffer) => void`, an inline function. Node.js passes no
  // result (`undefined`) with an error, so a result parameter declared `Buffer` may only be
  // read where the error is known to be null; one declared `result?: Buffer` gets `undefined`.
  function zlibCallback(arg, locals, name) {
    const bare = strip(arg);
    const plain = 'fn<void;optional<error>;host<buffer>>';
    const optional = 'fn<void;optional<error>;optional<host<buffer>>>';
    const owned = (value, type) => ctx.ownedFunction(value, 'func<' + type.slice(3), arg);
    if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) {
      const [error, result, ...more] = bare.parameters;
      if (more.length || bare.parameters.some(param => param.dotDotDotToken)) {
        fail(arg, `the ${name} callback takes the error and the result`);
      }
      const isOptional = Boolean(result) && ctx.valueType(checker.getTypeAtLocation(result.name)) === 'optional<host<buffer>>';
      if (result && !isOptional) zlibResultReads(bare, error, result, name);
      const type = isOptional ? optional : plain;
      const value = ctx.closure(bare, locals, type);
      if (value.type !== type) fail(arg, `the ${name} callback must take an Error | null and a Buffer and return nothing, got ${value.type}`);
      return { optional: isOptional, ir: owned(value, type) };
    }
    fail(arg, `the ${name} callback must be an inline function (an arrow function or a function expression)`);
  }

  // Checks that every read of a zlib callback's `result` (declared `Buffer`) is where the error
  // parameter is known to be null: in the branch of an `if`, `?:`, `&&` or `||` whose test says
  // so, or after an `if` that leaves the function (returns or throws) when the error is set.
  function zlibResultReads(fn, errorParam, resultParam, name) {
    const resultSymbol = checker.getSymbolAtLocation(resultParam.name);
    const errorSymbol = errorParam && ts.isIdentifier(errorParam.name) && checker.getSymbolAtLocation(errorParam.name);
    const isError = node => errorSymbol && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === errorSymbol;
    // Whether `test` being `outcome` (true or false) means the error is null.
    const nullWhen = (test, outcome) => {
      const bare = strip(test);
      if (ts.isParenthesizedExpression(bare)) return nullWhen(bare.expression, outcome);
      if (isError(bare)) return !outcome;
      if (ts.isPrefixUnaryExpression(bare) && bare.operator === ts.SyntaxKind.ExclamationToken) return nullWhen(bare.operand, !outcome);
      if (ts.isBinaryExpression(bare)) {
        const op = bare.operatorToken.kind;
        const K = ts.SyntaxKind;
        if (op === K.AmpersandAmpersandToken) return outcome && (nullWhen(bare.left, true) || nullWhen(bare.right, true));
        if (op === K.BarBarToken) return !outcome && (nullWhen(bare.left, false) || nullWhen(bare.right, false));
        if (op === K.InstanceOfKeyword && isError(strip(bare.left))) return !outcome;
        const isNull = side => strip(side).kind === K.NullKeyword;
        const compared = (isError(strip(bare.left)) && isNull(bare.right)) || (isError(strip(bare.right)) && isNull(bare.left));
        if (compared && (op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken)) return outcome;
        if (compared && (op === K.ExclamationEqualsEqualsToken || op === K.ExclamationEqualsToken)) return !outcome;
      }
      return false;
    };
    const exits = statement => ts.isReturnStatement(statement) || ts.isThrowStatement(statement)
      || (ts.isBlock(statement) && statement.statements.length > 0 && exits(statement.statements.at(-1)));
    const guarded = reference => {
      for (let child = reference, parent = reference.parent; child !== fn && parent; child = parent, parent = parent.parent) {
        if (ts.isIfStatement(parent) && child !== parent.expression
            && nullWhen(parent.expression, child === parent.thenStatement)) return true;
        if (ts.isConditionalExpression(parent) && child !== parent.condition
            && nullWhen(parent.condition, child === parent.whenTrue)) return true;
        if (ts.isBinaryExpression(parent) && child === parent.right) {
          const op = parent.operatorToken.kind;
          if (op === ts.SyntaxKind.AmpersandAmpersandToken && nullWhen(parent.left, true)) return true;
          if (op === ts.SyntaxKind.BarBarToken && nullWhen(parent.left, false)) return true;
        }
        if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
          const index = parent.statements.indexOf(child);
          if (parent.statements.slice(0, index).some(before => ts.isIfStatement(before) && !before.elseStatement
              && nullWhen(before.expression, false) && exits(before.thenStatement))) return true;
        }
      }
      return false;
    };
    let assigned = false;
    const references = [];
    const visit = node => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol === resultSymbol && node !== resultParam.name) references.push(node);
        if (errorSymbol && symbol === errorSymbol && node !== errorParam.name && ts.isBinaryExpression(node.parent)
            && node.parent.left === node && node.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
            && node.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) assigned = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(fn.body);
    const unguarded = references.find(reference => assigned || !guarded(reference));
    if (unguarded) {
      fail(unguarded, `the result of a ${name} callback is undefined in Node.js when the error is set: read it only where the error is known to be null (after \`if (error) throw error;\`, in the \`else\` branch of \`if (error)\`, ...), or declare it \`result?: Buffer\``);
    }
  }

  // `createHash(...)` and the other functions of node:crypto.
  function cryptoModuleCall(node, name, locals) {
    const args = node.arguments;
    const expect = (count, usage) => {
      if (!count.includes(args.length)) fail(node, `${name} takes ${usage}`);
    };
    switch (name) {
      case 'createHash':
        expect([1], 'a literal algorithm name (options are unsupported)');
        return host('nodeCrypto.createHash', [digestAlgorithm(args[0], 'createHash')], 'host<hash>');
      case 'createHmac': {
        expect([2], 'a literal algorithm name and a key (options are unsupported)');
        const algorithm = digestAlgorithm(args[0], 'createHmac');
        const key = ctx.expression(strip(args[1]), locals);
        if (key.type === 'text') return host('nodeCrypto.createHmacText', [algorithm, key.ir], 'host<hash>');
        return host('nodeCrypto.createHmac', [algorithm, lower(args[1], locals, 'bytes', 'the HMAC key')], 'host<hash>');
      }
      case 'hash': {
        expect([2, 3], 'a literal algorithm name, data and an optional literal output encoding');
        const algorithm = digestAlgorithm(args[0], 'hash');
        const data = hashData(args[1], locals, 'the data');
        const output = args[2] && strip(args[2]);
        if (output && ts.isStringLiteralLike(output) && output.text === 'buffer') {
          return host('nodeCrypto.hashBytes', [algorithm, data], 'host<buffer>');
        }
        const encoding = output ? cryptoEncoding(output, 'the output encoding') : textLiteral('hex');
        return host('nodeCrypto.hashText', [algorithm, data, encoding], 'text');
      }
      case 'randomBytes':
        expect([1], 'a size (the callback form is unsupported)');
        return host('nodeCrypto.randomBytes', [lower(args[0], locals, 'f64', 'the size')], 'host<buffer>');
      case 'randomInt': {
        expect([1, 2], 'max or min and max (the callback form is unsupported)');
        const min = args.length === 2 ? lower(args[0], locals, 'f64', 'min') : { kind: 'literal', type: 'f64', value: '0' };
        const max = lower(args[args.length - 1], locals, 'f64', 'max');
        return host('nodeCrypto.randomInt', [min, max], 'f64');
      }
      case 'randomFillSync': {
        expect([1, 2, 3], 'a Buffer and optional offset and size');
        const buf = lower(args[0], locals, 'host<buffer>', 'the Buffer');
        const offset = args[1] && !ctx.isUndefined(args[1]) ? lower(args[1], locals, 'f64', 'the offset')
          : { kind: 'literal', type: 'f64', value: '0' };
        const size = args[2] && !ctx.isUndefined(args[2])
          ? ctx.coerce(ctx.expression(strip(args[2]), locals), 'optionalnumber', args[2])
          : { kind: 'undefined', type: 'optionalnumber' };
        return host('nodeCrypto.randomFillSync', [buf, offset, size], 'host<buffer>');
      }
      case 'randomUUID':
        expect([0], 'no arguments (options are unsupported)');
        return host('nodeCrypto.randomUUID', [], 'text');
      case 'timingSafeEqual':
        expect([2], 'two Uint8Arrays');
        return host('nodeCrypto.timingSafeEqual', [lower(args[0], locals, 'bytes', 'the first input'),
          lower(args[1], locals, 'bytes', 'the second input')], 'bool');
      case 'pbkdf2Sync': {
        expect([5], 'password, salt, iterations, keylen and a literal digest name');
        const password = hashData(args[0], locals, 'the password');
        const salt = hashData(args[1], locals, 'the salt');
        const iterations = lower(args[2], locals, 'f64', 'iterations');
        const keylen = lower(args[3], locals, 'f64', 'keylen');
        const algorithm = digestAlgorithm(args[4], 'pbkdf2Sync');
        return host('nodeCrypto.pbkdf2Sync', [password, salt, iterations, keylen, algorithm], 'host<buffer>');
      }
      case 'hkdfSync': {
        expect([5], 'a literal digest name, ikm, salt, info and keylen');
        const algorithm = digestAlgorithm(args[0], 'hkdfSync');
        const ikm = hashData(args[1], locals, 'ikm');
        const salt = hashData(args[2], locals, 'salt');
        const info = hashData(args[3], locals, 'info');
        const keylen = lower(args[4], locals, 'f64', 'keylen');
        return host('nodeCrypto.hkdfSync', [algorithm, ikm, salt, info, keylen], 'typed<u8>');
      }
      default:
        fail(node, `${name} of node:crypto is not supported by the host layer`);
    }
  }

  // `hash.update(data)`, `hash.digest(encoding?)` and `hash.copy()`.
  function hashCall(node, owner, method, receiver, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    if (method === 'update') {
      if (args.length !== 1 && args.length !== 2) fail(node, `${owner}.update takes data and an optional encoding`);
      const data = ctx.expression(strip(args[0]), locals);
      if (data.type === 'text') {
        const encoding = args[1] ? cryptoEncoding(args[1], 'the input encoding') : textLiteral('utf8');
        return host('nodeCrypto.updateText', [receiver, data.ir, encoding], 'host<hash>');
      }
      if (args.length === 2) fail(args[1], 'an input encoding applies only to string data');
      return host('nodeCrypto.update', [receiver, lower(args[0], locals, 'bytes', 'the data')], 'host<hash>');
    }
    if (method === 'digest') {
      if (args.length > 1) fail(node, `${owner}.digest takes an optional encoding`);
      if (!args.length) return host('nodeCrypto.digest', [receiver], 'host<buffer>');
      return host('nodeCrypto.digestText', [receiver, cryptoEncoding(args[0], 'the digest encoding')], 'text');
    }
    if (method === 'copy' && owner === 'Hash') {
      if (args.length) fail(node, 'Hash.copy takes no arguments (options are unsupported)');
      return host('nodeCrypto.copy', [receiver], 'host<hash>');
    }
    fail(node, `${owner}.${method} is not supported by the host layer`);
  }

  // Whether a path argument is descriptor 0: the number `0`, `process.stdin.fd`, or a constant
  // whose type is 0. (No other descriptor can be opened.)
  function standardInputArgument(node) {
    const type = checker.getTypeAtLocation(node);
    if (!(type.flags & (ts.TypeFlags.NumberLike))) return false;
    if (!(type.flags & ts.TypeFlags.NumberLiteral) || type.value !== 0 || !ctx.isPure(node)) {
      fail(node, 'the only file descriptor compiled code reads is 0, standard input');
    }
    return true;
  }

  // `readFileSync(path).toString()` (and `.toString('utf8')`): the Buffer Node.js reads,
  // decoded at once, as `readFileSync(path, 'utf8')` decodes it.
  function fileToString(node, locals) {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'toString' || callee.questionDotToken
        || node.questionDotToken || node.arguments.length > 1) return undefined;
    const read = strip(callee.expression);
    if (!ts.isCallExpression(read) || read.arguments.length !== 1 || read.questionDotToken) return undefined;
    const imported = nodeFunction(read.expression);
    if (imported?.module !== 'fs' || imported.name !== 'readFileSync') return undefined;
    const latin1 = node.arguments.length ? textEncoding(node.arguments[0]) : { kind: 'literal', type: 'bool', value: 'false' };
    // Standard input is read as a Buffer, whose `toString` is its own.
    const whole = nodeCall(read, imported, locals);
    if (whole.ir.op !== 'fs.readFileSync') return undefined;
    return host('fs.readFileTextSync', [whole.ir.args[0], latin1], 'text');
  }

  // `execFileSync` and `spawnSync` of `node:child_process`.
  function childProcessCall(node, name, locals) {
    if (ctx.browser) fail(node, 'node:child_process is not available with --target browser');
    if (name !== 'spawnSync' && name !== 'execFileSync') {
      fail(node, `${name} of node:child_process is not supported by the host layer`);
    }
    const args = node.arguments;
    if (args.length < 1 || args.length > 3) {
      fail(node, `${name} takes a command, optional arguments array, and optional options`);
    }
    const file = lower(args[0], locals, 'text', `${name} command`);
    let argvNode;
    let optsNode;
    if (args.length === 2) {
      if (ts.isObjectLiteralExpression(strip(args[1]))) optsNode = args[1];
      else argvNode = args[1];
    } else if (args.length === 3) {
      argvNode = args[1];
      optsNode = args[2];
    }
    let argv = { kind: 'arrayliteral', type: 'array<text>', items: [] };
    if (argvNode) {
      const bare = strip(argvNode);
      if (!(ts.isArrayLiteralExpression(bare) && !bare.elements.length)) {
        argv = lower(argvNode, locals, 'array<text>', `${name} arguments`);
      }
    }
    let cwd = { kind: 'undefined', type: 'optionaltext' };
    let input = { kind: 'undefined', type: 'optional<typed<u8>>' };
    let encoding = '';
    if (optsNode) {
      const properties = literalProperties(optsNode, `${name} options`, ['cwd', 'input', 'encoding']);
      if (!properties) fail(optsNode, `${name} options must be an object literal`);
      const cwdNode = properties.get('cwd');
      if (cwdNode) {
        const val = ctx.expression(strip(cwdNode), locals);
        if (!['text', 'optionaltext', 'undefined'].includes(val.type)) {
          fail(cwdNode, `${name} cwd must be a string`);
        }
        cwd = ctx.coerce(val, 'optionaltext', cwdNode);
      }
      const inputNode = properties.get('input');
      if (inputNode) {
        const val = copyBuffer(ctx.expression(strip(inputNode), locals));
        if (val.type === 'text') {
          const bytes = host('buffer.bytes', [host('buffer.fromText', [val.ir, textLiteral('utf8')], 'host<buffer>').ir], 'typed<u8>').ir;
          input = { kind: 'some', value: bytes };
        } else if (val.type === 'typed<u8>') {
          input = { kind: 'some', value: val.ir };
        } else if (val.type !== 'undefined') {
          fail(inputNode, `${name} input must be a string, Buffer, or Uint8Array`);
        }
      }
      const encNode = properties.get('encoding');
      if (encNode) {
        const bare = strip(encNode);
        if (!ts.isStringLiteralLike(bare)) fail(encNode, `${name} encoding must be a string literal`);
        encoding = bare.text === 'buffer' ? '' : bare.text;
      }
    }
    if (name === 'spawnSync') {
      return host('cp.spawnSync', [file, argv, cwd, input, textLiteral(encoding)], 'host<spawnsyncresult>');
    }
    if (encoding) {
      return host('cp.execFileSyncText', [file, argv, cwd, input, textLiteral(encoding)], 'text');
    }
    return host('cp.execFileSync', [file, argv, cwd, input], 'host<buffer>');
  }

  // `readFileSync(...)` and the other functions of `node:fs` and `node:fs/promises`.
  function nodeCall(node, { module, name }, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    if (module === 'url') return urlModuleCall(node, name, locals);
    if (module === 'crypto') return cryptoModuleCall(node, name, locals);
    if (module === 'zlib') return zlibCall(node, name, locals);
    if (module === 'child_process') return childProcessCall(node, name, locals);
    const promised = module === 'fs/promises';
    if (module === 'os') {
      if (args.length) fail(node, `os.${name} takes no arguments`);
      const ops = {
        platform: ['os.platform', 'text'],
        arch: ['os.arch', 'text'],
        endianness: ['os.endianness', 'text'],
        type: ['os.type', 'text'],
        tmpdir: ['os.tmpdir', 'text'],
        homedir: ['os.homedir', 'text'],
        availableParallelism: ['os.availableParallelism', 'f64'],
        machine: ['os.machine', 'text'],
      };
      const entry = Object.hasOwn(ops, name) ? ops[name] : undefined;
      if (!entry) fail(node, `${name} of node:os is not supported by the host layer`);
      return host(entry[0], [], entry[1]);
    }
    if (module !== 'fs' && !promised) fail(node, `${module}.${name} is not supported by the host layer`);
    // A page has no file system; on wasm32 the Node.js target reads Node.js's own node:fs.
    if (ctx.browser) fail(node, `node:${module} is not available with --target browser, which has no file system`);
    const base = promised
      ? { readFile: 'readFile', writeFile: 'writeFile', appendFile: 'appendFile', readdir: 'readdir', mkdir: 'mkdir',
        unlink: 'unlink', rm: 'rm', rename: 'rename', copyFile: 'copyFile', cp: 'cp', stat: 'stat', lstat: 'lstat',
        realpath: 'realpath', link: 'link', symlink: 'symlink', readlink: 'readlink', chmod: 'chmod', utimes: 'utimes', mkdtemp: 'mkdtemp', rmdir: 'rmdir', truncate: 'truncate', access: 'access' }[name]
      : { readFileSync: 'readFile', writeFileSync: 'writeFile', appendFileSync: 'appendFile', existsSync: 'exists',
        readdirSync: 'readdir', mkdirSync: 'mkdir', unlinkSync: 'unlink', rmSync: 'rm', renameSync: 'rename',
        copyFileSync: 'copyFile', cpSync: 'cp', statSync: 'stat', lstatSync: 'lstat', realpathSync: 'realpath',
        linkSync: 'link', symlinkSync: 'symlink', readlinkSync: 'readlink', chmodSync: 'chmod', utimesSync: 'utimes',
        mkdtempSync: 'mkdtemp', rmdirSync: 'rmdir', truncateSync: 'truncate', accessSync: 'access' }[name];
    if (!base) fail(node, `${name} of ${module} is not supported by the host layer`);
    const op = suffix => `fs.${suffix}${promised ? '' : 'Sync'}`;
    const path = (index = 0) => fsPath(args[index], locals);
    const promise = inner => promised ? `promise<${inner}>` : inner;
    const expect = (count, usage) => {
      if (!count.includes(args.length)) fail(node, `${name} takes ${usage}`);
    };
    if (base === 'readFile') {
      expect([1, 2], 'a path and an optional encoding');
      // `readFileSync(0)`, all of standard input.
      if (!promised && standardInputArgument(args[0])) {
        // The Buffer Node.js returns, so that it prints and decodes as one.
        if (args.length === 1) {
          const bytes = host('fs.readStdin', [], 'typed<u8>').ir;
          return host('buffer.fromBytes', [{ kind: 'typednew', type: 'typed<u8>', source: bytes }], 'host<buffer>');
        }
        return host('fs.readStdinText', [textEncoding(args[1])], 'text');
      }
      if (args.length === 1) return host(op('readFile'), [path()], promise('typed<u8>'));
      return host(op('readFileText'), [path(), textEncoding(args[1])], promise('text'));
    }
    if (base === 'writeFile' || base === 'appendFile') {
      expect([2], 'a path and a string or Uint8Array');
      const data = copyBuffer(ctx.expression(strip(args[1]), locals));
      const prefix = base === 'appendFile' ? 'appendFile' : 'writeFile';
      if (data.type === 'text') return host(op(prefix + 'Text'), [path(), data.ir], promise('void'));
      if (data.type !== 'typed<u8>' && data.type !== 'bytes') fail(args[1], `${name}: the data must be a string or a Uint8Array`);
      const bytes = data.type === 'bytes' ? data.ir : ctx.coerce(data, 'bytes', args[1]);
      return host(op(prefix + 'Bytes'), [path(), bytes], promise('void'));
    }
    if (base === 'exists') {
      expect([1], 'a path');
      // Node.js's `existsSync` answers false for a URL it cannot convert, rather than throwing.
      if (ctx.expression(strip(args[0]), locals).type !== 'text') fail(args[0], 'existsSync takes a string path');
      return host('fs.existsSync', [path()], 'bool');
    }
    if (base === 'readdir') {
      expect([1, 2], 'a path and optional { recursive, withFileTypes }');
      if (args.length === 1) return host(op('readdir'), [path()], promise('array<text>'));
      const properties = literalProperties(args[1], `${name} options`, ['recursive', 'withFileTypes']);
      if (!properties) fail(args[1], `${name} options must be an object literal`);
      const withTypes = properties.get('withFileTypes');
      const wantDirents = withTypes ? strip(withTypes).kind === K.TrueKeyword : false;
      if (withTypes && strip(withTypes).kind !== K.TrueKeyword && strip(withTypes).kind !== K.FalseKeyword) {
        fail(withTypes, `${name}: withFileTypes must be a boolean literal`);
      }
      const recNode = properties.get('recursive');
      const recursive = recNode ? lower(recNode, locals, 'bool', `${name} recursive`)
        : { kind: 'literal', type: 'bool', value: 'false' };
      if (wantDirents) {
        return host(op('readdirDirents'), [path(), recursive], promise('array<host<dirent>>'));
      }
      if (!recNode || strip(recNode).kind === K.FalseKeyword) {
        return host(op('readdir'), [path()], promise('array<text>'));
      }
      if (strip(recNode).kind === K.TrueKeyword) {
        return host(op('readdirRecursive'), [path()], promise('array<text>'));
      }
      return {
        type: promise('array<text>'),
        ir: {
          kind: 'conditional',
          test: recursive,
          yes: host(op('readdirRecursive'), [path()], promise('array<text>')).ir,
          no: host(op('readdir'), [path()], promise('array<text>')).ir,
        },
      };
    }
    if (base === 'unlink') {
      expect([1], 'a path');
      return host(op('unlink'), [path()], promise('void'));
    }
    if (base === 'rename' || base === 'copyFile' || base === 'link') {
      expect([2], 'a source path and a destination path');
      return host(op(base), [path(0), path(1)], promise('void'));
    }
    if (base === 'symlink') {
      expect([2, 3], 'a target, path and optional type');
      const kind = args[2] && !ctx.isUndefined(args[2]) ? lower(args[2], locals, 'text', 'symlink type')
        : textLiteral('');
      return host(op('symlink'), [path(0), path(1), kind], promise('void'));
    }
    if (base === 'cp') {
      expect([2, 3], 'a source path, destination path and optional { recursive, force, errorOnExist }');
      let recursive = { kind: 'literal', type: 'bool', value: 'false' };
      let force = { kind: 'literal', type: 'bool', value: 'true' };
      let errorOnExist = { kind: 'literal', type: 'bool', value: 'false' };
      if (args[2]) {
        const properties = literalProperties(args[2], 'cp options', ['recursive', 'force', 'errorOnExist']);
        if (!properties) fail(args[2], 'cp options must be an object literal');
        if (properties.has('recursive')) recursive = lower(properties.get('recursive'), locals, 'bool', 'cp recursive');
        if (properties.has('force')) force = lower(properties.get('force'), locals, 'bool', 'cp force');
        if (properties.has('errorOnExist')) errorOnExist = lower(properties.get('errorOnExist'), locals, 'bool', 'cp errorOnExist');
      }
      return host(op('cp'), [path(0), path(1), recursive, force, errorOnExist], promise('void'));
    }
    if (base === 'stat' || base === 'lstat') {
      if (promised || args.length === 1) {
        expect([1], 'a path');
        return host(op(base), [path()], promise('host<stats>'));
      }
      expect([1, 2], 'a path and optional { throwIfNoEntry }');
      const properties = literalProperties(args[1], `${name} options`, ['throwIfNoEntry']);
      if (!properties) fail(args[1], `${name} options must be an object literal`);
      const flag = properties.get('throwIfNoEntry');
      if (!flag || strip(flag).kind === K.TrueKeyword) return host(op(base), [path()], 'host<stats>');
      if (strip(flag).kind === K.FalseKeyword) return host(`fs.${base}OptionalSync`, [path()], 'optional<host<stats>>');
      fail(flag, `${name}: throwIfNoEntry must be a boolean literal`);
    }
    if (base === 'realpath' || base === 'mkdtemp' || base === 'readlink') {
      expect([1], 'a path');
      return host(op(base), [path()], promise('text'));
    }
    if (base === 'rmdir' || base === 'access') {
      expect([1], 'a path');
      return host(op(base), [path()], promise('void'));
    }
    if (base === 'truncate') {
      expect([1, 2], 'a path and an optional length');
      const len = args.length === 2 ? lower(args[1], locals, 'f64', 'truncate length')
        : { kind: 'literal', type: 'f64', value: '0' };
      return host(op('truncate'), [path(), len], promise('void'));
    }
    if (base === 'chmod') {
      expect([2], 'a path and a numeric mode');
      return host(op('chmod'), [path(), lower(args[1], locals, 'f64', 'chmod mode')], promise('void'));
    }
    if (base === 'utimes') {
      expect([3], 'a path, atime and mtime');
      const toSecs = (arg, label) => {
        const val = ctx.expression(strip(arg), locals);
        if (val.type === 'f64') return val.ir;
        if (val.type === 'date') {
          return {
            kind: 'binary',
            op: '/',
            left: { kind: 'datecall', op: 'gettime', args: [val.ir] },
            right: { kind: 'literal', type: 'f64', value: '1000' },
          };
        }
        fail(arg, `${name}: ${label} must be a number or Date`);
      };
      return host(op('utimes'), [path(), toSecs(args[1], 'atime'), toSecs(args[2], 'mtime')], promise('void'));
    }
    if (base === 'rm') {
      expect([1, 2], 'a path and optional { recursive, force }');
      let recursive = { kind: 'literal', type: 'bool', value: 'false' };
      let force = { kind: 'literal', type: 'bool', value: 'false' };
      if (args[1]) {
        const properties = literalProperties(args[1], 'rm options', ['recursive', 'force']);
        if (!properties) fail(args[1], 'rm options must be an object literal');
        if (properties.has('recursive')) recursive = lower(properties.get('recursive'), locals, 'bool', 'rm recursive');
        if (properties.has('force')) force = lower(properties.get('force'), locals, 'bool', 'rm force');
      }
      return host(op('rm'), [path(), recursive, force], promise('void'));
    }
    expect([1, 2], 'a path and optional { recursive }');
    return host(op('mkdir'), [path(), recursiveOption(args[1], locals)], promise('void'));
  }

  // The import an identifier names, if it is an import from a `node:path` module: the module's
  // variant and the imported name ('default' or '*' for the module itself).
  function pathImport(identifier) {
    const symbol = checker.getSymbolAtLocation(identifier);
    if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return undefined;
    const declaration = symbol.declarations?.[0];
    let specifier;
    let imported;
    if (declaration && ts.isImportSpecifier(declaration)) {
      specifier = declaration.parent.parent.parent.moduleSpecifier;
      imported = (declaration.propertyName ?? declaration.name).text;
    } else if (declaration && ts.isImportClause(declaration)) {
      specifier = declaration.parent.moduleSpecifier;
      imported = 'default';
    } else if (declaration && ts.isNamespaceImport(declaration)) {
      specifier = declaration.parent.parent.moduleSpecifier;
      imported = '*';
    } else if (declaration && ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference)) {
      specifier = declaration.moduleReference.expression;
      imported = '*';
    }
    if (!specifier || !ts.isStringLiteral(specifier) || !PATH_MODULES.has(specifier.text)) return undefined;
    return { variant: pathModuleVariant(specifier.text), imported };
  }

  const pathAliases = new Map();
  function pathKey(node) {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) {
      const key = strip(node.argumentExpression);
      if (ts.isStringLiteralLike(key)) return key.text;
    }
    return undefined;
  }
  const pathVariant = key => key === 'posix' ? 0 : key === 'win32' ? 1 : undefined;

  // The variant of a path module object (`path`, `path.posix`, `win32`), if a node is one.
  function pathObject(node) {
    node = strip(node);
    const builtin = builtinModule(node);
    if (builtin !== undefined) return PATH_MODULES.has(builtin) ? pathModuleVariant(builtin) : undefined;
    if (ts.isIdentifier(node)) {
      const alias = pathAliases.get(checker.getSymbolAtLocation(node));
      if (alias) return alias.name ? undefined : alias.variant;
      const imported = pathImport(node);
      if (!imported) return undefined;
      if (imported.imported === 'default' || imported.imported === '*') return imported.variant;
      return pathVariant(imported.imported);
    }
    const variant = pathVariant(pathKey(node));
    if (variant !== undefined && pathObject(node.expression) !== undefined) return variant;
    return undefined;
  }

  // A function or constant of a path module a node names (`join` imported, `path.win32.sep`).
  function pathMember(node) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const alias = pathAliases.get(checker.getSymbolAtLocation(node));
      if (alias) return alias.name ? alias : undefined;
      const imported = pathImport(node);
      if (imported && (PATH_FUNCTIONS.has(imported.imported) || PATH_CONSTANTS.has(imported.imported))) {
        return { variant: imported.variant, name: imported.imported };
      }
      return undefined;
    }
    const name = pathKey(node);
    if (name === undefined) return undefined;
    const variant = pathObject(node.expression);
    if (variant === undefined) return undefined;
    if (PATH_FUNCTIONS.has(name) || PATH_CONSTANTS.has(name)) return { variant, name };
    if (name !== 'posix' && name !== 'win32') fail(node, `path.${name} is not supported by the host layer`);
    return undefined;
  }

  // Like imports, immutable path aliases carry only a variant and possibly a
  // member name. Resolve by symbol so a nested declaration can shadow them.
  function pathBinding(statement) {
    const list = statement.declarationList;
    if (!(list.flags & ts.NodeFlags.Const) || statement.modifiers?.some(m => m.kind === K.ExportKeyword)) return false;
    const bindings = [];
    for (const { name, initializer } of list.declarations) {
      if (!initializer) return false;
      const variant = pathObject(initializer);
      if (ts.isIdentifier(name)) {
        const ref = variant === undefined ? pathMember(initializer) : { variant };
        if (!ref || PATH_CONSTANTS.has(ref.name)) return false;
        bindings.push([name, ref]);
      } else if (ts.isObjectBindingPattern(name) && variant !== undefined) {
        for (const item of name.elements) {
          const key = item.propertyName ?? item.name;
          if (!ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer
              || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))) return false;
          const selected = pathVariant(key.text);
          if (selected !== undefined) bindings.push([item.name, { variant: selected }]);
          else if (PATH_FUNCTIONS.has(key.text) || PATH_CONSTANTS.has(key.text)) {
            bindings.push([item.name, { variant, name: key.text }]);
          } else fail(key, `path.${key.text} is not supported by the host layer`);
        }
      } else return false;
    }
    for (const [id, ref] of bindings) pathAliases.set(checker.getSymbolAtLocation(id), ref);
    return true;
  }

  const bits = value => ({ kind: 'literal', type: 'f64', value: String(value) });

  let pathCount = 0;
  function pathFormat(node, variant, locals) {
    // A literal evaluates its initializers in source order, even when base or
    // dir takes precedence over another part. A stored record is read once.
    const bindings = [];
    const hold = value => {
      const name = '__tsr_path' + pathCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const parts = new Map();
    const partValue = (key, value, source) => {
      if (!['text', 'optionaltext', 'undefined'].includes(value.type) || value.null) {
        fail(source, `the ${key} of path.format must be a string`);
      }
      return ctx.coerce(value, 'optionaltext', source);
    };
    const input = strip(node);
    if (ts.isObjectLiteralExpression(input) && input.properties.every(property =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && ts.isIdentifier(property.name))) {
      for (const [key, property] of literalProperties(input, 'path.format', PATH_PARTS)) {
        const value = ts.isShorthandPropertyAssignment(property)
          ? ctx.shorthandValue(property, locals) : ctx.expression(strip(property), locals);
        parts.set(key, hold(partValue(key, value, property)));
      }
    } else {
      const value = ctx.expression(input, locals);
      const fields = ctx.recordFields(value.type);
      if (!fields) fail(node, 'path.format needs a record of path components');
      const record = hold(value.ir);
      for (const field of fields) {
        if (!PATH_PARTS.includes(field.name)) continue;
        const ir = { kind: 'field', input: record, name: field.name };
        parts.set(field.name, partValue(field.name, { type: field.type, ir }, node));
      }
    }
    const args = PATH_PARTS.map(key => parts.get(key) ?? { kind: 'undefined', type: 'optionaltext' });
    const result = host('path.format', [variant, ...args], 'text');
    return { type: result.type, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), result.ir) };
  }

  // `path.join(...)` and the other path functions.
  function pathCall(node, { variant, name }, locals) {
    const args = node.arguments;
    const v = bits(variant);
    if (name === 'join' || name === 'resolve') {
      return host(`path.${name}`, [v, ctx.arrayElements(args, 'array<text>', locals)], 'text');
    }
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const path = arg => lower(arg, locals, 'text', 'the path');
    const expect = count => {
      if (args.length !== count) fail(node, `path.${name} takes ${count} argument${count === 1 ? '' : 's'}`);
    };
    if (name === 'relative') {
      expect(2);
      return host('path.relative', [v, path(args[0]), path(args[1])], 'text');
    }
    if (name === 'basename' && args.length === 2) {
      const suffix = ctx.expression(strip(args[1]), locals);
      if (suffix.type !== 'text' && suffix.type !== 'optionaltext') fail(args[1], 'the basename suffix must be a string');
      return host('path.basenameSuffix', [v, path(args[0]), ctx.coerce(suffix, 'optionaltext', args[1])], 'text');
    }
    if (name === 'parse') {
      expect(1);
      const type = ctx.valueType(checker.getTypeAtLocation(node));
      const fields = type && ctx.recordFields(type);
      if (!fields || fields.length !== 5 || fields.some(field => !PATH_PARTS.includes(field.name) || field.type !== 'text')) {
        fail(node, 'path.parse needs its result typed as { root, dir, base, ext, name } of strings');
      }
      const name = '__tsr_path' + pathCount++;
      const input = { kind: 'variable', name };
      const then = { kind: 'recordliteral', type, fields: fields.map(field =>
        host('path.parsePart', [v, bits(PATH_PARTS.indexOf(field.name)), input], 'text').ir) };
      return { type, ir: { kind: 'bind', name, value: path(args[0]), then } };
    }
    if (name === 'format') {
      expect(1);
      return pathFormat(args[0], v, locals);
    }
    expect(1);
    return host(`path.${name}`, [v, path(args[0])], name === 'isAbsolute' ? 'bool' : 'text');
  }

  // A path function or constant read (not called).
  function pathRead(node) {
    const member = pathMember(node);
    if (!member) return undefined;
    if (PATH_CONSTANTS.has(member.name)) return host(`path.${member.name}`, [bits(member.variant)], 'text');
    fail(node, `path.${member.name} can only be called`);
  }

  // Static path imports and aliases are always present. An optional chain
  // through one must not try to materialize the module or function as a value.
  function pathReference(node) {
    return pathObject(node) !== undefined || PATH_FUNCTIONS.has(pathMember(node)?.name);
  }

  // `process` (Node.js's global, from its declarations).
  function isProcess(node) {
    node = strip(node);
    if (!ts.isIdentifier(node)) return false;
    if (PROCESS_MODULES.has(importedModule(node))) return true;
    if (node.text !== 'process') return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    return Boolean(declarations?.length) && declarations.every(declaration => isNodeDeclarationFile(declaration.getSourceFile()));
  }
  const textLiteral = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) });

  // The module `process.getBuiltinModule(name)` returns (its literal name), for that call or a
  // `const` bound to it; undefined for anything else.
  function builtinCall(node) {
    node = strip(node);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'getBuiltinModule' || !isProcess(node.expression.expression)) return undefined;
    if (node.questionDotToken || node.expression.questionDotToken) fail(node, 'optional calls of process methods are unsupported');
    const [name] = node.arguments;
    if (node.arguments.length !== 1 || !ts.isStringLiteralLike(name)) fail(node, 'process.getBuiltinModule takes a module name literal');
    if (!HOST_MODULES.has(name.text)) fail(name, `process.getBuiltinModule('${name.text}'): the host layer does not provide that module`);
    return name.text;
  }
  // The module a name imported whole stands for (`import * as fs from 'node:fs'`,
  // `import os from 'os'`, `import { promises } from 'node:fs'`).
  function importedModule(node) {
    node = strip(node);
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
    if (!declaration) return undefined;
    let specifier;
    let member;
    if (ts.isNamespaceImport(declaration)) specifier = declaration.parent.parent.moduleSpecifier;
    else if (ts.isImportClause(declaration)) specifier = declaration.parent.moduleSpecifier;
    else if (ts.isImportSpecifier(declaration)) {
      specifier = declaration.parent.parent.parent.moduleSpecifier;
      member = (declaration.propertyName ?? declaration.name).text;
    } else if (ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference)) {
      specifier = declaration.moduleReference.expression;
    }
    if (!specifier || !ts.isStringLiteral(specifier) || !HOST_MODULES.has(specifier.text)) return undefined;
    if (member === undefined) return specifier.text;
    if (member === 'default') return specifier.text;
    return member === 'promises' && /^(node:)?fs$/u.test(specifier.text) ? 'node:fs/promises' : undefined;
  }
  function builtinModule(node) {
    node = strip(node);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'promises'
        && /^(node:)?fs$/u.test(builtinModule(node.expression) ?? '')) return 'node:fs/promises';
    if (!ts.isIdentifier(node)) return builtinCall(node);
    const imported = importedModule(node);
    if (imported !== undefined) return imported;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !(declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
    return builtinCall(declaration.initializer);
  }
  // Whether a variable statement binds modules from `process.getBuiltinModule` (it has no run-time
  // value: uses of its names are resolved as imports are).
  function moduleBinding(statement) {
    if (pathBinding(statement)) return true;
    const bound = statement.declarationList.declarations.map(declaration => declaration.initializer
      && builtinCall(declaration.initializer) !== undefined);
    if (!bound.some(Boolean)) return false;
    const declarations = statement.declarationList.declarations;
    if (!bound.every(Boolean) || !(statement.declarationList.flags & ts.NodeFlags.Const)
        || declarations.some(declaration => !ts.isIdentifier(declaration.name))) {
      fail(statement, 'a module from process.getBuiltinModule must be bound alone, by a const of a plain name');
    }
    if (statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
      fail(statement, 'a module from process.getBuiltinModule cannot be exported');
    }
    return true;
  }

  // `process.argv`, `process.env.NAME`, `process.cwd()` and the other members of `process`.
  function processExpression(node, locals) {
    const stdio = lowerStdio(node, locals, { isProcess, host, ctx, fail, checker });
    if (stdio) return stdio;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InKeyword) {
      const right = strip(node.right);
      if (ts.isPropertyAccessExpression(right) && !right.questionDotToken && right.name.text === 'env' && isProcess(right.expression)) {
        return host('process.envHas', [lower(node.left, locals, 'text', 'the environment variable name')], 'bool');
      }
      if (ts.isPropertyAccessExpression(right) && !right.questionDotToken && right.name.text === 'versions' && isProcess(right.expression)) {
        return { type: 'bool', ir: { kind: 'dicthas', input: versionsDict(), key: lower(node.left, locals, 'text', 'the version name'), inherited: true } };
      }
    }
    if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 2
        && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
        && node.expression.name.text === 'hasOwn' && ts.isIdentifier(node.expression.expression)
        && node.expression.expression.text === 'Object' && libraryDeclared(checker.getSymbolAtLocation(node.expression.expression))) {
      const target = strip(node.arguments[0]);
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken && target.name.text === 'env' && isProcess(target.expression)) {
        return host('process.envHas', [lower(node.arguments[1], locals, 'text', 'the environment variable name')], 'bool');
      }
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken && target.name.text === 'versions' && isProcess(target.expression)) {
        return { type: 'bool', ir: { kind: 'dicthas', input: versionsDict(), key: lower(node.arguments[1], locals, 'text', 'the version name'), inherited: false } };
      }
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !node.questionDotToken
        && ts.isPropertyAccessExpression(strip(node.expression)) && strip(node.expression).name.text === 'env'
        && isProcess(strip(node.expression).expression)) {
      const name = ts.isPropertyAccessExpression(node) ? textLiteral(node.name.text)
        : lower(node.argumentExpression, locals, 'text', 'the environment variable name');
      return host('process.env', [name], 'optionaltext');
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && isProcess(node.expression.expression)) {
      const method = node.expression.name.text;
      const args = node.arguments;
      if (node.questionDotToken || node.expression.questionDotToken) fail(node, 'optional calls of process methods are unsupported');
      if (method === 'cwd' && !args.length) return host('process.cwd', [], 'text');
      if (method === 'uptime' && !args.length) return host('process.uptime', [], 'f64');
      if (method === 'chdir' && args.length === 1 && !ts.isSpreadElement(args[0])) {
        return host('process.chdir', [lower(args[0], locals, 'text', 'the directory')], 'void');
      }
      if (method === 'exit' && args.length <= 1 && !args.some(ts.isSpreadElement)) {
        const code = args.length && !ctx.isUndefined(strip(args[0])) ? ctx.expression(strip(args[0]), locals)
          : { type: 'optionalnumber', ir: { kind: 'undefined', type: 'optionalnumber' } };
        if (code.type !== 'f64' && code.type !== 'optionalnumber') fail(args[0], 'process.exit takes a number');
        // `process.exit(undefined)` clears `process.exitCode`; `process.exit()` keeps it.
        return host(args.length ? 'process.exitWith' : 'process.exit', [ctx.coerce(code, 'optionalnumber', args[0] ?? node)], 'never');
      }
      if (isProcessListenerMethod(method)) {
        processEvents = true;
        return lowerProcessListener(node, method, locals, { ctx, fail, host, strip, lower, checker });
      }
      fail(node, `process.${method} is not supported by the host layer`);
    }
    if (ts.isElementAccessExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(strip(node.expression))
        && strip(node.expression).name.text === 'versions' && isProcess(strip(node.expression).expression)) {
      const key = lower(node.argumentExpression, locals, 'text', 'the version name');
      const read = { kind: 'dictget', input: versionsDict(), key };
      const readType = checker.getTypeAtLocation(node);
      const optional = readType.isUnion?.() ? readType.types.some(t => (t.flags & ts.TypeFlags.Undefined) !== 0)
        : (readType.flags & ts.TypeFlags.Undefined) !== 0;
      return optional ? { type: 'optionaltext', ir: read } : { type: 'text', ir: { kind: 'unwrap', value: read } };
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(strip(node.expression))
        && strip(node.expression).name.text === 'versions' && isProcess(strip(node.expression).expression)) {
      const version = Object.hasOwn(NODE_VERSIONS, node.name.text) ? NODE_VERSIONS[node.name.text] : undefined;
      if (version === undefined) fail(node, `process.versions.${node.name.text} is not a version Node.js ${NODE_VERSION} reports`);
      return { type: 'text', ir: textLiteral(version) };
    }
    const builtin = builtinCall(node);
    if (builtin !== undefined) fail(node, 'a module from process.getBuiltinModule is not a value in compiled code; call its functions');
    if (ts.isIdentifier(node) && builtinModule(node) !== undefined && !isProcess(node)) {
      fail(node, importedModule(node) === undefined
        ? 'a module from process.getBuiltinModule is not a value in compiled code; call its functions'
        : `the module ${importedModule(node)} is not a value in compiled code; call its functions`);
    }
    if (!ts.isPropertyAccessExpression(node) || !isProcess(node.expression)) return undefined;
    if (ts.isCallExpression(node.parent) && node.parent.expression === node) return undefined;
    const name = node.name.text;
    if (name === 'argv') {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && ARRAY_MUTATORS.has(parent.name.text)
          || ts.isBinaryExpression(parent) && parent.left === node
          || (ts.isElementAccessExpression(parent) && ts.isBinaryExpression(parent.parent) && parent.parent.left === parent
            && parent.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
            && parent.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment)) {
        fail(node, 'process.argv is a new array each time compiled code reads it; copy it before changing it');
      }
      return host('process.argv', [], 'array<text>');
    }
    if (name === 'platform') return host('process.platform', [], 'text');
    if (name === 'arch') return host('process.arch', [], 'text');
    if (name === 'pid') return host('process.pid', [], 'f64');
    if (name === 'exitCode') return host('process.exitCode', [], 'optionalnumber');
    if (name === 'versions') {
      let use = node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      const enumerated = ts.isSpreadAssignment(parent)
        || ts.isCallExpression(parent) && !parent.questionDotToken && parent.arguments.length === 1 && parent.arguments[0] === use
          && ts.isPropertyAccessExpression(parent.expression) && !parent.expression.questionDotToken
          && ['keys', 'values', 'entries'].includes(parent.expression.name.text)
          && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Object'
          && libraryDeclared(checker.getSymbolAtLocation(parent.expression.expression));
      if (enumerated) return { type: 'dict<optionaltext>', ir: versionsDict(true) };
      fail(node, 'process.versions is read by name (process.versions.node)');
    }
    if (name === 'version') return { type: 'text', ir: textLiteral(NODE_VERSION) };
    if (name === 'env') {
      let use = node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      const enumerated = ts.isSpreadAssignment(parent)
        || ts.isCallExpression(parent) && !parent.questionDotToken && parent.arguments.length === 1 && parent.arguments[0] === use
          && ts.isPropertyAccessExpression(parent.expression) && !parent.expression.questionDotToken
          && ['keys', 'values', 'entries'].includes(parent.expression.name.text)
          && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Object'
          && libraryDeclared(checker.getSymbolAtLocation(parent.expression.expression));
      if (enumerated) return host('process.envDict', [], 'dict<optionaltext>');
      fail(node, 'process.env is read by name (process.env.NAME or process.env[name])');
    }
    fail(node, `process.${name} is not supported by the host layer`);
  }

  // A signal that may be undefined (`signal?.aborted`).
  function maybeSignal(node, locals) {
    const value = ctx.expression(strip(node), locals);
    if (value.type === 'host<abortsignal>') return { optional: false, ir: value.ir };
    if (value.type === 'optional<host<abortsignal>>') return { optional: true, ir: value.ir };
    fail(node, `expected an AbortSignal, got ${value.type}`);
  }

  // Like a rejection reason, signal.reason is declared as any but retains the
  // original thrown value for comparisons, narrowing and forwarding.
  const isSignalReason = node => ts.isPropertyAccessExpression(node) && node.name.text === 'reason'
    && interfaceAt(node.expression) === 'AbortSignal';

  function signalReason(node, locals) {
    const signal = maybeSignal(node.expression, locals);
    if (signal.optional && !node.questionDotToken) fail(node, 'an optional signal needs ?.reason');
    return host(signal.optional ? 'signalReasonOptional' : 'signalReason', [signal.ir], 'error').ir;
  }

  // An `abort` event listener: a function value of no arguments (its identity is what
  // `removeEventListener` matches).
  function abortListener(node, locals) {
    const bare = strip(node);
    const value = ts.isArrowFunction(bare) || ts.isFunctionExpression(bare) ? ctx.closure(bare, locals, 'fn<void>')
      : ctx.expression(bare, locals);
    if (value.type === 'func<void>') return value.ir;
    if (value.type !== 'fn<void>') fail(node, `an abort listener takes no arguments and returns nothing, got ${value.type}`);
    return ctx.ownedFunction(value, 'func<void>', node);
  }

  // `signal.addEventListener('abort', listener, { once })` and `removeEventListener`, also of
  // a signal that may be undefined (`signal?.addEventListener(...)`).
  function listenerCall(node, target, locals) {
    const method = target.name.text;
    const args = node.arguments;
    if (args.some(ts.isSpreadElement) || args.length < 2 || args.length > 3) {
      fail(node, `${method} takes an event type, a listener and options`);
    }
    const kind = strip(args[0]);
    if (!ts.isStringLiteralLike(kind) || kind.text !== 'abort') fail(args[0], "an AbortSignal's event listeners are for 'abort'");
    const signal = maybeSignal(target.expression, locals);
    if (signal.optional && !target.questionDotToken) fail(target, 'an optional signal needs ?.');
    const receiver = signal.optional ? signal.ir : { kind: 'some', value: signal.ir };
    const listener = abortListener(args[1], locals);
    let once = { kind: 'literal', type: 'bool', value: 'false' };
    if (args[2]) {
      const options = strip(args[2]);
      if (options.kind === K.FalseKeyword) {
        // `capture: false`, the default.
      } else {
        const properties = literalProperties(options, `${method} options`, method === 'addEventListener' ? ['once', 'capture'] : ['capture']);
        if (!properties) fail(args[2], `${method} options must be an object literal or false`);
        const capture = properties.get('capture');
        if (capture && strip(capture).kind !== K.FalseKeyword) fail(capture, 'capture listeners are unsupported (a signal has no event path)');
        if (properties.has('once')) once = lower(properties.get('once'), locals, 'bool', 'once');
      }
    }
    if (method === 'addEventListener') return host('abort.addListener', [receiver, listener, once], 'void');
    return host('abort.removeListener', [receiver, listener], 'void');
  }

  // A call that keeps a function it is passed (an AbortSignal's event listener), which is
  // therefore an owned function value.
  const storesCallback = call => ts.isPropertyAccessExpression(call.expression)
    && (['addEventListener', 'removeEventListener'].includes(call.expression.name.text)
      && interfaceAt(call.expression.expression) === 'AbortSignal'
      || isProcessListenerMethod(call.expression.name.text) && isProcess(call.expression.expression));

  // `signal?.throwIfAborted()`: a host call for its effect on a receiver that may be undefined.
  function optionalCall(node, locals) {
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)) return undefined;
    const target = node.expression;
    if (target.questionDotToken && ['addEventListener', 'removeEventListener'].includes(target.name.text)
        && interfaceAt(target.expression) === 'AbortSignal') return listenerCall(node, target, locals);
    if (!target.questionDotToken || target.name.text !== 'throwIfAborted' || node.arguments.length
        || interfaceAt(target.expression) !== 'AbortSignal') return undefined;
    const signal = maybeSignal(target.expression, locals);
    return host(signal.optional ? 'throwIfAbortedOptional' : 'throwIfAborted', [signal.ir], 'void');
  }

  // `import.meta.url`, `import.meta.dirname` and `import.meta.filename`, and CommonJS's
  // `__dirname` and `__filename`: the source file's location where it was compiled (as Node.js
  // reports the location of the module it runs).
  function moduleLocation(node) {
    let name = importMetaField(node);
    if (ts.isIdentifier(node) && (node.text === '__dirname' || node.text === '__filename')) {
      const declarations = checker.getSymbolAtLocation(node)?.declarations;
      if (!declarations?.length || !declarations.every(decl => isNodeDeclarationFile(decl.getSourceFile()))) return undefined;
      if (!node.getSourceFile().fileName.endsWith('.cts')) {
        fail(node, `${node.text} is not defined in an ES module (a ReferenceError in Node.js); use import.meta.${node.text.slice(2)}`);
      }
      name = node.text.slice(2);
    } else if (!name) return undefined;
    // Only the module Node.js starts with is `main`: never a module the entry module imports,
    // and the entry module itself when it is a script (see `scriptEntry` in src/load-init.mjs).
    if (name === 'main') {
      return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: String(ctx.isMainModule(node.getSourceFile())) } };
    }
    const value = moduleLocationValue(node.getSourceFile().fileName, name);
    return { type: 'text', ir: textLiteral(value) };
  }

  const bufferText = value => host('buffer.string', [value.ir, textLiteral('utf8'), bits(0),
    { kind: 'nonfinite', value: 'infinity' }], 'text').ir;

  let searchCount = 0;
  function bufferSearch(buffer, method, args, locals, optional) {
    const arg = strip(args[0]);
    const needle = ctx.readShared(ctx.expression(arg, locals), arg);
    const members = ctx.unionOf(needle.type);
    const reverse = method === 'lastIndexOf';
    const defaultOffset = reverse ? { kind: 'nonfinite', value: 'infinity' } : bits(0);
    const defaultEncoding = textLiteral('utf8');
    const second = args[1] && ctx.valueType(checker.getTypeAtLocation(args[1]));
    const unionOffset = second === 'union<f64;text>' || second === 'optional<union<f64;text>>';
    const short = second === 'text' || second === 'optionaltext';
    // Dispatch on the held member only after evaluating the receiver and
    // earlier arguments. In particular a Buffer needle can alias the receiver.
    const bindings = [];
    const bind = value => {
      const name = '__tsr_search' + searchCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const dispatch = members || unionOffset || (short && args[2]);
    const receiver = dispatch ? bind(buffer) : buffer;
    const input = dispatch ? bind(needle.ir) : needle.ir;
    let offset, encoding;
    if (unionOffset) {
      const value = ctx.expression(strip(args[1]), locals);
      const held = bind(value.type === 'union<f64;text>' ? value.ir : { kind: 'bytefallback', left: value.ir,
        right: { kind: 'union', op: 'wrap', type: 'union<f64;text>', value: defaultOffset } });
      const test = { kind: 'union', op: 'is', value: held, type: 'text' };
      offset = { kind: 'conditional', test, yes: defaultOffset, no: { kind: 'union', op: 'get', value: held, type: 'f64' } };
      encoding = { kind: 'conditional', test, yes: { kind: 'union', op: 'get', value: held, type: 'text' },
        no: args[2] ? bind(optional(args[2], 'text', defaultEncoding)) : defaultEncoding };
    } else if (short) {
      offset = defaultOffset;
      if (!args[2]) encoding = optional(args[1], 'text', defaultEncoding);
      else {
        // The third argument still runs when the second supplies an encoding.
        const name = bind(ctx.expression(strip(args[1]), locals).ir);
        const fallback = bind(optional(args[2], 'text', defaultEncoding));
        encoding = second === 'optionaltext' ? { kind: 'bytefallback', left: name, right: fallback } : name;
      }
    } else {
      offset = optional(args[1], 'f64', defaultOffset);
      encoding = optional(args[2], 'text', defaultEncoding);
    }
    const search = type => {
      let value = members ? { kind: 'union', op: 'get', value: input, type } : input;
      let op;
      if (type === 'text') op = 'buffer.searchText';
      else if (type === 'f64') op = 'buffer.searchByte';
      else if (type === 'host<buffer>') op = 'buffer.searchBuffer';
      else if (['typed<u8>', 'bytes'].includes(type) && !isArrayBuffer(checker.getTypeAtLocation(arg))) {
        op = 'buffer.searchBuffer';
        value = host('buffer.fromBytes', [{ kind: 'typednew', type: 'typed<u8>', source: value }], 'host<buffer>').ir;
      } else fail(arg, 'Buffer search needs a string, number, Buffer or Uint8Array');
      return host(op, [receiver, value, offset, encoding,
        { kind: 'literal', type: 'bool', value: String(reverse) }], 'f64').ir;
    };
    const result = members ? members.slice(0, -1).reduceRight((no, type) => ({ kind: 'conditional',
      test: { kind: 'union', op: 'is', value: input, type }, yes: search(type), no }), search(members.at(-1)))
      : search(needle.type);
    const ir = bindings.reduceRight((then, binding) => ({ ...binding, then }), result);
    return method === 'includes' ? { type: 'bool', ir: { kind: 'binary', op: '>=', left: ir, right: bits(0) } }
      : { type: 'f64', ir };
  }

  let concatCount = 0;
  // Snapshot the receiver and bounds of a numeric subarray at creation. The
  // slice is consumed later by the Blob or Buffer operation.
  function numericWindow(node, locals, hold) {
    node = strip(node);
    if (ts.isIdentifier(node)) return locals.get(checker.getSymbolAtLocation(node))?.numericWindow;
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.questionDotToken || node.expression.name.text !== 'subarray') return undefined;
    const source = strip(node.expression.expression);
    const symbol = checker.getTypeAtLocation(source).getSymbol();
    if (!symbol || !libraryDeclared(symbol) || !/^(?:Int(?:8|16|32)|Uint(?:8Clamped|16|32)|Float(?:16|32|64))Array$/u.test(symbol.name)) {
      return undefined;
    }
    if (node.arguments.length > 2 || node.arguments.some(ts.isSpreadElement)) fail(node, 'subarray takes up to two bounds');
    let input = numericWindow(source, locals, hold);
    if (!input) {
      if (ts.isIdentifier(source) && locals.get(checker.getSymbolAtLocation(source))?.reassignable) {
        fail(source, 'a numeric subarray needs a stable typed array binding');
      }
      const value = ctx.expression(source, locals);
      input = ctx.consumeShared({ type: value.type, ir: value.ir.kind === 'variable' ? value.ir : hold(value) });
    }
    const bounds = node.arguments.map(arg => {
      if (ctx.isUndefined(strip(arg))) return undefined;
      const value = ctx.expression(strip(arg), locals);
      if (value.type !== 'f64') fail(arg, 'a numeric subarray bound must be a number');
      return hold(value);
    });
    const ir = { kind: 'arrayslice', input: input.ir, start: bounds[0] ?? bits(0) };
    if (bounds[1]) ir.end = bounds[1];
    return { type: input.type, ir };
  }

  // Keep the owner of a temporary subarray alive. Evaluate each bound now,
  // but borrow the bytes only at the point where the operation consumes them.
  function captureView(ir, bind) {
    if (ir.kind === 'variable') return ir;
    if (ir.kind === 'bytesubarray') return { ...ir, input: captureView(ir.input, bind), args: ir.args.map(bind) };
    if (ir.kind === 'dataview') return { ...ir, input: captureView(ir.input, bind) };
    if (ir.kind === 'bytewindow') {
      // The DataView constructor checks bounds now. Retain the validated
      // window dimensions, so later arguments can still write the backing bytes.
      const window = { ...ir, input: captureView(ir.input, bind), offset: bind(ir.offset) };
      if (ir.length) window.length = bind(ir.length);
      return { ...window, length: bind({ kind: 'bytelength', input: window }) };
    }
    if (ir.kind === 'byteview') return { ...ir, input: captureView(ir.input, bind) };
    return bind(ir);
  }

  function asBuffer(item, node, operation) {
    const buffer = 'host<buffer>';
    const message = operation + ' needs Buffers or Uint8Arrays';
    const bytes = source => host('buffer.fromBytes', [{ kind: 'typednew', type: 'typed<u8>', source }], buffer).ir;
    if (item.type === buffer) return item.ir;
    if (item.type === 'typed<u8>' || item.type === 'bytes') return bytes(item.ir);
    const viewed = value => value.type === 'host<view_u8>' ? host('buffer.fromBytes', [ctx.viewBytes(value).ir], buffer).ir : undefined;
    if (viewed(item)) return viewed(item);
    const members = ctx.unionOf(item.type);
    if (!members?.includes(buffer) || members.length !== 2) fail(node, message);
    const other = members.find(type => type !== buffer);
    const get = type => ({ kind: 'union', op: 'get', type, value: item.ir });
    const data = ctx.consumeShared({ type: other, ir: get(other) });
    if (data.type !== 'typed<u8>' && !viewed(data)) fail(node, message);
    return { kind: 'conditional', test: { kind: 'union', op: 'is', type: buffer, value: item.ir },
      yes: get(buffer), no: viewed(data) ?? bytes(data.ir) };
  }

  // Buffer.concat and new Blob both take the snapshot after all arguments run.
  function binaryParts(args, locals, options) {
    const buffer = options ? 'host<blob>' : 'host<buffer>';
    const buffers = 'array<' + buffer + '>';
    const list = args[0] && !ctx.isUndefined(strip(args[0])) ? strip(args[0]) : undefined;
    const native = options?.has('endings') ? { kind: 'variable', name: '__tsr_endings' + concatCount++ }
      : { kind: 'literal', type: 'bool', value: 'false' };
    const bindings = [];
    const bind = value => {
      const name = '__tsr_concat' + concatCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const bytes = source => host('blob.fromBytes',
      [{ kind: 'typednew', type: 'typed<u8>', source }], buffer).ir;
    const part = (value, node) => {
      const item = ctx.consumeShared(options ? ctx.rawBytes(value) : value);
      if (!options) return asBuffer(item, node, 'Buffer.concat');
      if (item.type === buffer) return item.ir;
      if (item.type === 'typed<u8>' || item.type === 'bytes') return bytes(item.ir);
      const viewed = ctx.viewBytes(item);
      if (viewed) return host('blob.fromBytes', [viewed.ir], buffer).ir;
      const members = ctx.unionOf(item.type);
      if (item.type === 'text') return host('blob.fromText', [item.ir, native], buffer).ir;
      if (ctx.numericTyped(item.type) || ctx.bigTyped(item.type)) return host('blob.fromTyped', [item.ir], buffer).ir;
      if (item.type === 'dataview' || item.type === 'typed<view>') {
        return host('blob.fromView', [ctx.coerce(item, 'dataview', node)], buffer).ir;
      }
      if (item.type === 'host<buffer>') return host('blob.fromBytes', [copyBuffer(item).ir], buffer).ir;
      if (!members) fail(node, 'Blob parts must be strings, numeric typed arrays, DataViews, ArrayBuffers, Buffers or Blobs');
      const variants = members.map(type => part({ type, ir: { kind: 'union', op: 'get', type, value: item.ir } }, node));
      return variants.reduceRight((no, yes, index) => ({ kind: 'conditional', yes, no,
        test: { kind: 'union', op: 'is', type: members[index], value: item.ir } }));
    };
    // Keep handles until all arguments have run. A later item or totalLength
    // may write through a view of an earlier item.
    const array = (node, spread) => {
      const value = ctx.expression(node, locals);
      const input = ctx.consumeShared(!spread && value.ir.kind !== 'variable' && args[1]
        ? { type: value.type, ir: bind(value.ir) } : value);
      const type = /^array<(.*)>$/u.exec(input.type)?.[1];
      if (!type) fail(node, options ? 'Blob needs an array of parts' : 'Buffer.concat needs an array of Buffers or Uint8Arrays');
      // Spread fixes the sequence now, but the referenced bytes are read later.
      const source = spread ? bind({ kind: 'arrayconcat', type: input.type, parts: [input.ir] }) : input.ir;
      if (type === buffer) return source;
      const element = '__tsr_chunk' + concatCount++;
      const result = part({ type, ir: { kind: 'variable', name: element } }, node);
      return { kind: 'arraycallback', op: 'map', input: source,
        callback: { type: buffer, element, body: [{ kind: 'return', value: result }] } };
    };
    let values;
    if (!list && options) values = { kind: 'arrayliteral', type: buffers, items: [] };
    else if (ts.isArrayLiteralExpression(list)) {
      const parts = [];
      let items;
      for (const item of list.elements) {
        if (ts.isOmittedExpression(item)) fail(item, options ? 'Blob parts cannot contain holes' : 'Buffer.concat does not support array holes');
        if (ts.isSpreadElement(item)) {
          const source = strip(item.expression);
          if (ts.isArrayLiteralExpression(source) && !source.elements.length) continue;
          parts.push(array(source, true));
          items = undefined;
          continue;
        }
        if (!items) {
          items = [];
          parts.push({ kind: 'arrayliteral', type: buffers, items });
        }
        const window = options && numericWindow(item, locals, value => bind(value.ir));
        if (window) items.push(part(window, item));
        else {
          const value = ctx.expression(strip(item), locals);
          items.push(part({ type: value.type, ir: captureView(value.ir, bind) }, item));
        }
      }
      values = parts.length === 1 ? parts[0] : parts.length ? { kind: 'arrayconcat', type: buffers, parts }
        : { kind: 'arrayliteral', type: buffers, items: [] };
    } else values = array(list, false);
    if (options) {
      let mediaType = textLiteral('');
      let endings;
      for (const [key, arg] of options) {
        const value = ts.isShorthandPropertyAssignment(arg) ? ctx.shorthandValue(arg, locals) : ctx.expression(strip(arg), locals);
        const fallback = textLiteral(key === 'type' ? '' : 'transparent');
        let input;
        if (value.type === 'text') input = bind(value.ir);
        else if (value.type === 'optionaltext') input = bind({ kind: 'bytefallback', left: value.ir, right: fallback });
        else if (value.type === 'undefined' && ctx.isPure(arg)) input = fallback;
        else fail(arg, 'Blob options require string values');
        if (key === 'type') mediaType = input;
        else endings = input;
      }
      if (endings) bindings.push({ kind: 'bind', name: native.name, value: host('blob.nativeEndings', [endings], 'bool').ir });
      const result = host('blob.build', [values, mediaType], buffer).ir;
      return { type: buffer, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), result) };
    }
    let ir = host('buffer.concat', [values], buffer).ir;
    if (args[1] && !ctx.isUndefined(strip(args[1]))) {
      const length = ctx.expression(strip(args[1]), locals);
      const total = bind(length.ir);
      const explicit = size => host('buffer.concatLength', [values, size], buffer).ir;
      if (length.type === 'f64') ir = explicit(total);
      else if (length.type === 'optionalnumber') ir = { kind: 'conditional',
        test: { kind: 'isundefined', value: total, negate: false }, yes: ir, no: explicit({ kind: 'unwrap', value: total }) };
      else fail(args[1], 'Buffer.concat totalLength must be a number or undefined');
    }
    return { type: buffer, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), ir) };
  }

  function blobExpression(node, locals) {
    if (ts.isNewExpression(node) && globalName(node.expression) === 'Blob') {
      const args = node.arguments ?? [];
      if (args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'Blob takes parts and options');
      const options = args[1] && !ctx.isUndefined(strip(args[1]))
        ? literalProperties(args[1], 'Blob options', ['type', 'endings']) : new Map();
      if (!options) fail(args[1], 'Blob options must be an object literal');
      return binaryParts(args, locals, options);
    }
    const call = ts.isCallExpression(node);
    const target = call ? node.expression : node;
    if (!ts.isPropertyAccessExpression(target) || !['size', 'type', 'slice', 'arrayBuffer', 'text', 'bytes'].includes(target.name.text)
        || interfaceAt(target.expression) !== 'Blob') return undefined;
    if (target.questionDotToken || node.questionDotToken) fail(node, 'optional Blob access is unsupported');
    const method = target.name.text;
    const blob = lower(target.expression, locals, 'host<blob>', 'the Blob');
    if (!call && ['size', 'type'].includes(method)) return host('blob.' + method, [blob], method === 'size' ? 'f64' : 'text');
    if (!call) fail(node, 'Blob methods must be called directly');
    if (method === 'slice' && node.arguments.length <= 3) {
      const optional = (index, type, fallback) => {
        const arg = node.arguments[index];
        if (!arg || ctx.isUndefined(strip(arg))) return fallback;
        const value = ctx.expression(strip(arg), locals);
        if (value.type === type) return value.ir;
        if (value.type === (type === 'text' ? 'optionaltext' : 'optionalnumber')) {
          return { kind: 'bytefallback', left: value.ir, right: fallback };
        }
        fail(arg, 'unsupported Blob slice argument');
      };
      return host('blob.slice', [blob, optional(0, 'f64', bits(0)), optional(1, 'f64', bits(Number.MAX_SAFE_INTEGER)),
        optional(2, 'text', textLiteral(''))], 'host<blob>');
    }
    if (!node.arguments.length && ['text', 'arrayBuffer', 'bytes'].includes(method)) {
      return host('blob.' + method, [blob], method === 'text' ? 'promise<text>' : 'promise<typed<u8>>');
    }
    fail(node, 'unsupported Blob arguments');
  }

  function bufferFactory(node) {
    if ((!ts.isCallExpression(node) && !ts.isNewExpression(node)) || node.questionDotToken) return false;
    const target = node.expression;
    return globalName(target) === 'Buffer' || ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(target) && !target.questionDotToken
      && target.name.text === 'from' && globalName(target.expression) === 'Buffer';
  }

  // Keep the storage behind a fresh local ArrayBuffer in the same shared handle
  // as its Buffer views. No other consumer may observe a detached byte copy.
  function bufferBacking(name, initializer) {
    if (!ts.isNewExpression(initializer) || hostValue(initializer.expression) !== 'ArrayBuffer') return false;
    const symbol = checker.getSymbolAtLocation(name);
    let wraps = false;
    let other = false;
    const visit = child => {
      if (ts.isIdentifier(child) && child !== name && checker.getSymbolAtLocation(child) === symbol) {
        const parent = child.parent;
        if (bufferFactory(parent) && parent.arguments?.[0] === child) wraps = true;
        else if (ts.isCallExpression(parent) && parent.arguments[0] === child && ts.isPropertyAccessExpression(parent.expression)
            && parent.expression.name.text === 'byteLength' && globalName(parent.expression.expression) === 'Buffer') return;
        else if (!(ts.isPropertyAccessExpression(parent) && parent.expression === child && parent.name.text === 'byteLength')) other = true;
      }
      ts.forEachChild(child, visit);
    };
    visit(ts.findAncestor(name, node => ts.isFunctionLike(node) || ts.isSourceFile(node)));
    if (wraps && other) fail(name, 'an ArrayBuffer wrapped by Buffer cannot be shared with other kinds of views or consumers');
    return wraps;
  }

  // Hold the view and key across the read and write. The RHS can change the
  // same storage through an alias. buffer.set returns the unconverted number.
  let byteCount = 0;
  function bufferUpdate(node, locals) {
    const binary = ts.isBinaryExpression(node);
    const increment = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
    if (!increment && !(binary && ts.isAssignmentOperator(node.operatorToken.kind))) return undefined;
    let left = strip(binary ? node.left : node.operand);
    while (ts.isNonNullExpression(left)) left = strip(left.expression);
    if (!ts.isElementAccessExpression(left) || left.questionDotToken || interfaceAt(left.expression) !== 'Buffer') return undefined;
    const op = binary ? ts.tokenToString(node.operatorToken.kind) : node.operator === K.PlusPlusToken ? '+=' : '-=';
    const buffer = lower(left.expression, locals, 'host<buffer>', 'the Buffer');
    const index = lower(left.argumentExpression, locals, 'f64', 'the byte index');
    const right = binary ? lower(node.right, locals, 'f64', 'the byte') : bits(1);
    if (op === '=') return host('buffer.set', [buffer, index, right], 'f64');
    const bindings = [];
    const bind = value => {
      const name = '__tsr_byte' + byteCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const view = bind(buffer);
    const key = bind(index);
    const read = host('buffer.optionalGet', [view, key], 'optionalnumber').ir;
    const write = value => host('buffer.set', [view, key, value], 'f64').ir;
    const result = (ir, type = 'f64') => ({ type, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), ir) });
    if (op === '??=') return result({ kind: 'bytefallback', left: read, right: write(right) });
    if (op === '||=' || op === '&&=') {
      const previous = bind(read);
      const value = { kind: 'bytefallback', left: previous, right: bits(0) };
      const test = { kind: 'binary', op: '===', left: value, right: bits(0) };
      if (op === '||=') return result({ kind: 'conditional', test, yes: write(right), no: value });
      return result({ kind: 'conditional', test, yes: previous, no: { kind: 'some', value: write(right) } }, 'optionalnumber');
    }
    const old = bind({ kind: 'bytefallback', left: read, right: { kind: 'nonfinite', value: 'nan' } });
    const value = op === '**=' ? { kind: 'pow', left: old, right }
      : { kind: 'binary', op: op.slice(0, -1), left: old, right };
    if (!ts.isPostfixUnaryExpression(node)) return result(write(value));
    bindings.at(-1).effects = [write(value)];
    return result(old);
  }

  // Read Uint8Array contents after argument evaluation, including range
  // expressions that may mutate a previously supplied view.
  function bufferArguments(locals) {
    const bindings = [];
    const bind = value => {
      const name = '__tsr_buffer_arg' + concatCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const capture = arg => {
      const value = ctx.expression(strip(arg), locals);
      if (value.type === 'undefined' && ctx.isPure(arg)) return value;
      const ir = ctx.numericTyped(value.type) || value.type === 'bytes' || value.type === 'array<f64>'
        ? captureView(value.ir, bind) : bind(value.ir);
      return ctx.consumeShared({ type: value.type, ir });
    };
    const bound = arg => arg ? bind(ctx.coerce(ctx.expression(strip(arg), locals), 'optionalnumber', arg))
      : none('optionalnumber');
    const result = (type, ir) => ({ type, selectedCall: true,
      ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), ir) });
    return { bind, capture, bound, result };
  }

  function bufferByteLength(args, locals, encoding) {
    const { bind, result } = bufferArguments(locals);
    const input = numericWindow(args[0], locals, value => bind(value.ir)) ?? ctx.expression(strip(args[0]), locals);
    if (input.type === 'text') return host('buffer.byteLength', [input.ir, encoding(args[1])], 'f64');
    const binary = value => {
      if (value.type === 'host<buffer>') return host('buffer.length', [value.ir], 'f64').ir;
      const length = ctx.byteLengthIr(ctx.consumeShared(ctx.rawBytes(value)));
      if (!length) fail(args[0], 'Buffer.byteLength needs a string, Buffer, ArrayBuffer or byte view');
      return length;
    };
    const members = ctx.unionOf(input.type);
    if (!members) {
      // A view's length is fixed. Evaluate it before the ignored encoding
      // so constructor errors and side effects keep their original order.
      const length = binary(input);
      if (!args[1]) return result('f64', length);
      const held = bind(length);
      bind(encoding(args[1]));
      return result('f64', held);
    }
    const value = bind(input.ir);
    const name = bind(encoding(args[1]));
    const length = type => {
      const ir = { kind: 'union', op: 'get', type, value };
      return type === 'text' ? host('buffer.byteLength', [ir, name], 'f64').ir : binary({ type, ir });
    };
    return result('f64', members.slice(0, -1).reduceRight((no, type) => ({
      kind: 'conditional', test: { kind: 'union', op: 'is', type, value }, yes: length(type), no,
    }), length(members.at(-1))));
  }

  // Both write and fill allow an encoding in place of either numeric
  // argument. An encoding in the offset position implies an offset of 0.
  function bufferRange(args, text, bound) {
    const isName = arg => arg && ['text', 'optionaltext'].includes(ctx.valueType(checker.getTypeAtLocation(arg)));
    const short = text && args.length === 2 && isName(args[1]);
    const middle = text && args.length === 3 && isName(args[2]);
    const ranges = [short ? { kind: 'some', value: bits(0) } : bound(args[1]),
      middle ? none('optionalnumber') : bound(args[2])];
    return { ranges, name: short ? args[1] : middle ? args[2] : args[3] };
  }

  function bufferFill(receiver, args, locals, encoding, allocate = false) {
    const { bind, capture, bound, result } = bufferArguments(locals);
    const target = bind(receiver);
    const pattern = capture(args[0]);
    const defined = allocate && ctx.definedOf(pattern.type);
    const value = defined ? { type: defined, ir: { kind: 'unwrap', value: pattern.ir } } : pattern;
    const members = ctx.unionOf(value.type);
    const op = allocate ? 'buffer.alloc' : 'buffer.fill';
    const { ranges, name } = allocate ? { ranges: [], name: args[1] } : bufferRange(args, value.type === 'text', bound);
    const format = name ? bind(encoding(name)) : textLiteral('utf8');
    const fill = type => {
      if (allocate && type === 'undefined') return host('buffer.alloc', [target], 'host<buffer>').ir;
      const ir = members ? { kind: 'union', op: 'get', type, value: value.ir } : value.ir;
      const data = ctx.consumeShared({ type, ir });
      if (data.type === 'f64') return host(op + 'Number', [target, ir, ...ranges], 'host<buffer>').ir;
      if (data.type === 'text') return host(op + 'Text', [target, ir, ...ranges, format], 'host<buffer>').ir;
      const typed = { kind: 'literal', type: 'bool', value: String(data.type !== 'host<buffer>') };
      const bytes = asBuffer(data, args[0], allocate ? 'Buffer.alloc' : 'Buffer.fill');
      return host(op + 'Buffer', [target, bytes, ...ranges, typed], 'host<buffer>').ir;
    };
    const filled = members ? members.slice(0, -1).reduceRight((no, type) => ({
      kind: 'conditional', test: { kind: 'union', op: 'is', type, value: value.ir }, yes: fill(type), no,
    }), fill(members.at(-1))) : fill(value.type);
    return result('host<buffer>', defined ? { kind: 'conditional',
      test: { kind: 'isundefined', value: pattern.ir, negate: false }, yes: fill('undefined'), no: filled } : filled);
  }

  function bufferExpression(node, locals) {
    const type = 'host<buffer>';
    if (ts.isElementAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'Buffer') {
      const args = [lower(node.expression, locals, type, 'the Buffer'), lower(node.argumentExpression, locals, 'f64', 'the byte index')];
      return host('buffer.optionalGet', args, 'optionalnumber');
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ['length', 'byteLength'].includes(node.name.text)
        && interfaceAt(node.expression) === 'Buffer') {
      return host('buffer.length', [lower(node.expression, locals, type, 'the Buffer')], 'f64');
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'byteLength' && ts.isIdentifier(node.expression)
        && locals.get(checker.getSymbolAtLocation(node.expression))?.bufferBacking) {
      return host('buffer.length', [lower(node.expression, locals, type, 'the ArrayBuffer')], 'f64');
    }
    const legacy = (ts.isNewExpression(node) || ts.isCallExpression(node)) && !node.questionDotToken
      && globalName(node.expression) === 'Buffer';
    if (!legacy && (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.questionDotToken)) return undefined;
    const receiver = legacy ? node.expression : node.expression.expression;
    const method = legacy ? 'from' : node.expression.name.text;
    const args = node.arguments ?? [];
    const constructor = legacy || globalName(receiver) === 'Buffer';
    if (!constructor && interfaceAt(receiver) !== 'Buffer') return undefined;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments in Buffer calls are unsupported');
    const optional = (arg, expected, fallback) => {
      if (!arg) return fallback;
      const value = ctx.expression(strip(arg), locals);
      if (value.type === 'undefined' && ctx.isPure(arg)) return fallback;
      if (value.type === expected) return value.ir;
      if (value.type === (expected === 'text' ? 'optionaltext' : 'optionalnumber')) {
        return { kind: 'bytefallback', left: value.ir, right: fallback };
      }
      fail(arg, 'unsupported Buffer argument of type ' + value.type);
    };
    const encoding = arg => optional(arg, 'text', textLiteral('utf8'));
    if (method === 'compare' && (constructor ? args.length === 2 : args.length >= 1 && args.length <= 5)
        || !constructor && method === 'equals' && args.length === 1) {
      const { bind, capture, bound, result } = bufferArguments(locals);
      const operand = arg => asBuffer(capture(arg), arg, 'Buffer.' + method);
      const inputs = constructor ? [operand(args[0]), operand(args[1])] : [operand(receiver), operand(args[0])];
      const ranged = !constructor && args.length > 1;
      if (ranged) {
        inputs.push(bind(optional(args[1], 'f64', bits(0))), bound(args[2]),
          bind(optional(args[3], 'f64', bits(0))), bound(args[4]));
      }
      const compared = host(ranged ? 'buffer.compareRange' : 'buffer.compare', inputs, 'f64').ir;
      return method === 'equals' ? result('bool', { kind: 'binary', op: '===', left: compared, right: bits(0) })
        : result('f64', compared);
    }
    if (constructor) {
      if (method === 'alloc' && args.length >= 1 && args.length <= 3) {
        const size = lower(args[0], locals, 'f64', 'size');
        if (args.length === 1) return host('buffer.alloc', [size], type);
        return bufferFill(size, args.slice(1), locals, encoding, true);
      }
      if (method === 'byteLength' && args.length >= 1 && args.length <= 2) {
        return bufferByteLength(args, locals, encoding);
      }
      if (method === 'copyBytesFrom' && args.length >= 1 && args.length <= 3) {
        const { bind, capture, bound, result } = bufferArguments(locals);
        const view = numericWindow(args[0], locals, value => bind(value.ir)) ?? capture(args[0]);
        const offset = bind(optional(args[1], 'f64', bits(0)));
        const length = bound(args[2]);
        const members = ctx.unionOf(view.type);
        const copy = member => {
          const ir = members ? { kind: 'union', op: 'get', type: member, value: view.ir } : view.ir;
          const input = copyBuffer(ctx.consumeShared({ type: member, ir }));
          if (input.type !== 'bytes' && !ctx.numericTyped(input.type)) {
            fail(args[0], 'Buffer.copyBytesFrom needs a numeric typed array or Buffer');
          }
          return host('buffer.copyBytesFrom', [input.ir, offset, length], type).ir;
        };
        return result(type, members ? members.slice(0, -1).reduceRight((no, member) => ({
          kind: 'conditional', test: { kind: 'union', type: member, op: 'is', value: view.ir }, yes: copy(member), no,
        }), copy(members.at(-1))) : copy(view.type));
      }
      if (method === 'concat' && args.length >= 1 && args.length <= 2) {
        return binaryParts(args, locals);
      }
      if (method === 'isEncoding' && args.length === 1) {
        return host('buffer.validEncoding', [lower(args[0], locals, 'text', 'encoding')], 'bool');
      }
      if (method === 'isBuffer' && args.length === 1) {
        const arg = strip(args[0]);
        const input = ctx.readShared(ctx.expression(arg, locals), arg);
        const nullable = ctx.nullishOf(input.type);
        const present = nullable ?? ctx.definedOf(input.type);
        if (present === type || ctx.unionOf(present)?.includes(type)) {
          const name = '__tsr_buffer_test' + byteCount++;
          const value = { kind: 'variable', name };
          const test = present === type ? host('buffer.isBuffer', [value], 'bool').ir
            : { kind: 'union', op: 'is', value, type };
          const source = nullable ? { kind: 'nullish', op: 'flatten', value: input.ir } : input.ir;
          return { type: 'bool', ir: { kind: 'bytefallback',
            left: { kind: 'optionalchain', input: source, name, then: test },
            right: { kind: 'literal', type: 'bool', value: 'false' } } };
        }
        if (input.type === type) return host('buffer.isBuffer', [input.ir], 'bool');
        if (ctx.unionOf(input.type)?.includes(type)) {
          return { type: 'bool', ir: { kind: 'union', op: 'is', value: input.ir, type } };
        }
        // A view of a shared ArrayBuffer is not a Buffer, nor is an ArrayBuffer or a promise.
        if (ctx.isPure(arg) && [present ?? input.type].flatMap(held => ctx.unionOf(held) ?? [held])
          .every(held => /^host<(?:view_\w+|arraybuffer)>$/u.test(held) || ['text', 'bool', 'f64'].includes(held) || /^(?:class|promise)</u.test(held))) {
          return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: 'false' } };
        }
        if (input.type === 'typed<u8>' || input.type === 'bytes') {
          return host('buffer.isBytes', [{ kind: 'typednew', type: 'typed<u8>', source: input.ir }], 'bool');
        }
        if (ctx.isPure(arg) && ['text', 'bool', 'f64', 'undefined', 'null', 'array<f64>'].includes(input.type)) {
          return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: 'false' } };
        }
      }
      if (method === 'from' && args.length >= 1 && args.length <= 3
          && isArrayBuffer(checker.getTypeAtLocation(args[0]))) {
        const source = strip(args[0]);
        // A pooled Buffer's underlying ArrayBuffer can include unrelated bytes.
        // Only the exact visible window can be exposed without modelling the pool.
        if (ts.isPropertyAccessExpression(source) && !source.questionDotToken && source.name.text === 'buffer'
            && ts.isIdentifier(source.expression) && interfaceAt(source.expression) === 'Buffer') {
          const symbol = checker.getSymbolAtLocation(source.expression);
          const same = (arg, names) => arg && ts.isPropertyAccessExpression(arg) && !arg.questionDotToken
            && names.includes(arg.name.text) && ts.isIdentifier(arg.expression)
            && checker.getSymbolAtLocation(arg.expression) === symbol;
          if (!same(args[1], ['byteOffset']) || !same(args[2], ['byteLength', 'length'])) {
            fail(source, 'wrapping a Buffer backing store requires the same Buffer’s byteOffset and byteLength');
          }
          return host('buffer.slice', [lower(source.expression, locals, type, 'the Buffer'), bits(0),
            { kind: 'nonfinite', value: 'infinity' }], type);
        }
        let backing;
        if (ts.isIdentifier(source) && locals.get(checker.getSymbolAtLocation(source))?.bufferBacking) {
          backing = lower(source, locals, type, 'the ArrayBuffer');
        } else if (ts.isNewExpression(source) && hostValue(source.expression) === 'ArrayBuffer'
            || ts.isCallExpression(source) && isArrayBuffer(checker.getTypeAtLocation(source))) {
          backing = host('buffer.fromBytes', [lower(source, locals, 'typed<u8>', 'the ArrayBuffer')], type).ir;
        } else fail(source, 'Buffer wrapping requires a fresh ArrayBuffer or a const ArrayBuffer local used only for Buffer views');
        const offset = optional(args[1], 'f64', bits(0));
        const length = args[2] ? ctx.expression(strip(args[2]), locals) : undefined;
        const count = length ? ctx.coerce(length, 'optionalnumber', args[2]) : { kind: 'undefined', type: 'optionalnumber' };
        return host('buffer.wrap', [backing, offset, count], type);
      }
      if (method === 'from' && args.length >= 1 && args.length <= 2) {
        const arg = strip(args[0]);
        const { bind, capture, result } = bufferArguments(locals);
        const input = numericWindow(arg, locals, value => bind(value.ir))
          ?? (args[1] ? capture(arg) : ctx.readShared(ctx.expression(arg, locals), arg));
        if (legacy && input.type === 'f64' && args.length === 1) return host('buffer.alloc', [input.ir], type);
        if (input.type === 'text') return result(type, host('buffer.fromText', [input.ir, encoding(args[1])], type).ir);
        // A non-string input ignores the encoding, but evaluating that
        // expression can still change the bytes that Buffer.from will copy.
        if (args[1]) bind(encoding(args[1]));
        let bytes;
        if (input.type === type) bytes = host('buffer.bytes', [input.ir], 'typed<u8>').ir;
        else if ((input.type === 'array<f64>' || input.type === 'bytes' || ctx.numericTyped(input.type))
            && !isArrayBuffer(checker.getTypeAtLocation(arg))) {
          bytes = { kind: 'typednew', type: 'typed<u8>', source: input.ir };
        }
        if (bytes) return result(type, host('buffer.fromBytes', [bytes], type).ir);
      }
      fail(node, 'unsupported arguments to Buffer.' + method);
    }
    const buffer = lower(receiver, locals, type, 'the Buffer');
    const start = arg => optional(arg, 'f64', bits(0));
    const end = arg => optional(arg, 'f64', { kind: 'nonfinite', value: 'infinity' });
    if (method === 'fill' && args.length >= 1 && args.length <= 4) return bufferFill(buffer, args, locals, encoding);
    if (method === 'write' && args.length >= 1 && args.length <= 4) {
      const { bind, bound, result } = bufferArguments(locals);
      const target = bind(buffer);
      const text = bind(lower(args[0], locals, 'text', 'the string to write'));
      const { ranges, name } = bufferRange(args, true, bound);
      return result('f64', host('buffer.write', [target, text, ...ranges, encoding(name)], 'f64').ir);
    }
    if (method === 'at' && args.length === 1) return host('buffer.at', [buffer, start(args[0])], 'optionalnumber');
    if (method === 'join' && args.length <= 1) {
      return host('buffer.join', [buffer, optional(args[0], 'text', textLiteral(','))], 'text');
    }
    if (method === 'copy' && args.length >= 1 && args.length <= 4) {
      const { bind, bound, result } = bufferArguments(locals);
      const source = bind(buffer);
      const windows = [];
      const bytes = bufferCopyTarget(node, windows);
      let target;
      if (bytes) {
        const local = ctx.changeableLocal(bytes, 'Buffer.copy', locals)?.local;
        if (local?.type !== 'typed<u8>' || local.reassignable || local.cell) {
          fail(bytes, 'Buffer.copy needs a Buffer or a stable writable Uint8Array local or parameter');
        }
        target = { kind: 'variable', name: local.name };
        for (const window of windows) {
          const bounds = window.arguments;
          if (bounds.length > 2 || bounds.some(ts.isSpreadElement)) fail(window, 'subarray takes up to two bounds');
          target = { kind: 'bytesubarray', input: target, args: [bind(start(bounds[0])), bind(end(bounds[1]))] };
        }
      } else target = bind(lower(args[0], locals, type, 'the destination Buffer'));
      // Offsets may read or mutate the destination. Take the mutable
      // borrow only once every argument has run.
      const inputs = [source, target, bind(start(args[1])), bind(start(args[2])), bound(args[3])];
      return result('f64', host(bytes ? 'buffer.copyToBytes' : 'buffer.copy', inputs, 'f64').ir);
    }
    if (method === 'copyWithin' && args.length >= 2 && args.length <= 3) {
      return host('buffer.copyWithin', [buffer, start(args[0]), start(args[1]), end(args[2])], type);
    }
    if (method === 'reverse' && !args.length) return host('buffer.reverse', [buffer], type);
    if (method === 'sort' && (!args.length || args.length === 1 && ctx.isUndefined(strip(args[0])))) {
      return host('buffer.sort', [buffer], type);
    }
    if (['swap16', 'swap32', 'swap64'].includes(method) && !args.length) {
      return host('buffer.swap', [buffer, bits(Number(method.slice(4)) / 8)], type);
    }
    const numeric = /^(read|write)(BigInt|BigUInt|BigUint|Int|UInt|Uint|Float|Double)(8|16|32|64)?(LE|BE)?$/u.exec(method);
    if (numeric) {
      const [, action, format, width, endian] = numeric;
      const big = format.startsWith('Big');
      const float = format === 'Float' || format === 'Double';
      const signed = format === 'Int' || format === 'BigInt';
      const variable = !width && !float;
      const write = action === 'write';
      const offset = write ? 1 : 0;
      if ((width === '8') === Boolean(endian) || big !== (width === '64') || (float && width)
          || (variable ? args.length !== offset + 2 : args.length < offset || args.length > offset + 1)) {
        fail(node, 'unsupported Buffer operation or arguments: ' + method);
      }
      const params = [buffer];
      if (write) params.push(lower(args[0], locals, big ? 'bigint' : 'f64', 'value'));
      params.push(start(args[offset]));
      if (!big) params.push(variable ? lower(args[offset + 1], locals, 'f64', 'byteLength')
        : bits(float ? (format === 'Float' ? 4 : 8) : Number(width) / 8));
      const flag = value => ({ kind: 'literal', type: 'bool', value: String(value) });
      params.push(flag(endian === 'LE'), flag(signed));
      if (!big) params.push(flag(float));
      return host('buffer.' + action + (big ? 'BigInt' : 'Number'), params, big && !write ? 'bigint' : 'f64');
    }
    if (['indexOf', 'lastIndexOf', 'includes'].includes(method) && args.length >= 1 && args.length <= 3) {
      return bufferSearch(buffer, method, args, locals, optional);
    }
    if (method === 'toString' && args.length <= 3) {
      return host('buffer.string', [buffer, encoding(args[0]), start(args[1]), end(args[2])], 'text');
    }
    if (['slice', 'subarray'].includes(method) && args.length <= 2) {
      return host('buffer.slice', [buffer, start(args[0]), end(args[1])], type);
    }
    fail(node, 'unsupported Buffer instance call to ' + method);
  }

  // A use of a browser global (`document.createElement(...)`, `new Path2D()`) on the Node.js target.
  function nodeTarget(node) {
    let base = ts.isNewExpression(node) || ts.isCallExpression(node) ? strip(node.expression) : node;
    while (ts.isPropertyAccessExpression(base)) base = strip(base.expression);
    if (ts.isIdentifier(base) && BROWSER_NAMES.has(base.text) && libraryDeclared(checker.getSymbolAtLocation(base))) {
      fail(node, `${base.text} is not provided on the Node.js target; convert with --target browser`);
    }
  }

  function expression(node, locals) {
    if (!ctx.browser) nodeTarget(node);
    else {
      const drawn = canvas.expression(node, locals);
      if (drawn) return drawn;
    }
    const buffer = bufferUpdate(node, locals) ?? bufferExpression(node, locals) ?? blobExpression(node, locals);
    if (buffer) return buffer;
    const located = moduleLocation(node);
    if (located) return located;
    const processed = processExpression(node, locals);
    if (processed) return processed;
    if (ts.isCallExpression(node)) {
      const member = pathMember(node.expression);
      if (member && PATH_FUNCTIONS.has(member.name)) return pathCall(node, member, locals);
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const read = pathRead(node);
      if (read) return read;
      if (pathObject(node) !== undefined) fail(node, 'a path module is not a value in compiled code; call its functions');
    }
    if (ts.isCallExpression(node)) {
      const inflater = inflaterCall(node, locals);
      if (inflater) return inflater;
      const formatted = utilFormatCall(node, locals);
      if (formatted) return formatted;
      const deprecation = deprecationCall(node, locals);
      if (deprecation) return deprecation;
      const imported = nodeFunction(node.expression);
      if (imported) return nodeCall(node, imported, locals);
      const decoded = fileToString(node, locals);
      if (decoded) return decoded;
    }
    const fetched = fetchExpression(node, locals);
    if (fetched) return fetched;
    if (ts.isNewExpression(node) && hostValue(node.expression) === 'URL') return urlConstruct(node, 'url.new', 'host<url>', locals);
    if (ts.isNewExpression(node) && hostValue(node.expression) === 'URLSearchParams') return newSearchParams(node, locals);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !node.questionDotToken
        && hostValue(node.expression.expression) === 'URL') {
      const method = node.expression.name.text;
      if (method === 'parse') return urlConstruct(node, 'url.parse', 'optional<host<url>>', locals);
      if (method === 'canParse') return urlConstruct(node, 'url.canParse', 'bool', locals);
      fail(node, `URL.${method} is not supported by the host layer`);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      const owner = interfaceAt(node.expression);
      const name = node.name.text;
      if (owner === 'URL') {
        const receiver = lower(node.expression, locals, 'host<url>', 'the URL');
        if (name === 'searchParams') return host('url.searchParams', [receiver], 'host<urlsearchparams>');
        if (URL_COMPONENTS.includes(name)) return host('url.get', [bits(URL_COMPONENTS.indexOf(name)), receiver], 'text');
        fail(node, `URL.prototype.${name} is not supported by the host layer`);
      }
      if (owner === 'URLSearchParams') {
        if (name === 'size') return host('params.size', [lower(node.expression, locals, 'host<urlsearchparams>', 'the parameters')], 'f64');
        fail(node, `URLSearchParams.prototype.${name} is not supported as a value by the host layer`);
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'TextDecoder'
        && libraryDeclared(checker.getSymbolAtLocation(node.expression))) {
      return newDecoder(node, locals);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'AbortController'
        && libraryDeclared(checker.getSymbolAtLocation(node.expression))) {
      if (node.arguments?.length) fail(node, 'AbortController takes no arguments');
      return host('abortController', [], 'host<abortcontroller>');
    }
    if (ts.isPropertyAccessExpression(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      const owner = interfaceAt(node.expression);
      if (owner === 'AbortController' && node.name.text === 'signal') {
        return host('abortSignal', [lower(node.expression, locals, 'host<abortcontroller>', 'the controller')], 'host<abortsignal>');
      }
      if (owner === 'AbortSignal' && node.name.text === 'aborted') {
        return host('aborted', [lower(node.expression, locals, 'host<abortsignal>', 'the signal')], 'bool');
      }
      if (owner === 'AbortSignal' || owner === 'AbortController') fail(node, `${owner}.${node.name.text} is not supported by the host layer`);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)
        && node.expression.expression.text === 'AbortSignal' && libraryDeclared(checker.getSymbolAtLocation(node.expression.expression))) {
      const method = node.expression.name.text;
      if (method === 'abort' && !node.arguments.length) return host('abortedSignal', [], 'host<abortsignal>');
      if (method === 'abort' && node.arguments.length === 1 && !ts.isSpreadElement(node.arguments[0])) {
        return host('abortedSignalReason', [ctx.errorValue(node.arguments[0], locals)], 'host<abortsignal>');
      }
      if (method === 'any' && node.arguments.length === 1) {
        const list = strip(node.arguments[0]);
        const type = 'array<host<abortsignal>>';
        const signals = ts.isArrayLiteralExpression(list) && !list.elements.length
          ? { kind: 'arrayliteral', type, items: [] }
          : lower(list, locals, type, 'AbortSignal.any input');
        return host('abortAny', [signals], 'host<abortsignal>');
      }
      if (method === 'timeout' && node.arguments.length === 1) {
        const delay = strip(node.arguments[0]);
        if (ts.isNumericLiteral(delay) && !(Number.isInteger(Number(delay.text)) && Number(delay.text) <= 0xFFFFFFFF)) {
          fail(delay, 'AbortSignal.timeout takes an integer delay from 0 to 2^32 - 1');
        }
        return host('abortTimeout', [lower(delay, locals, 'f64', 'the delay')], 'host<abortsignal>');
      }
      fail(node, `AbortSignal.${method} is not supported by the host layer`);
    }
    if (ts.isPropertyAccessExpression(node) && interfaceAt(node.expression) === 'TextDecoder'
        && ['encoding', 'fatal', 'ignoreBOM'].includes(node.name.text) && ctx.staticDecoderFacts(node.expression)) {
      // A decoder configured at compile time (a literal label and options): its properties are
      // known; making the decoder has no other effect.
      const value = ctx.staticDecoderFacts(node.expression)[node.name.text];
      if (node.name.text === 'encoding') return { type: 'text', ir: { kind: 'textliteral', units: Array.from(value, char => char.charCodeAt(0)) } };
      return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: String(value) } };
    }
    if (ts.isPropertyAccessExpression(node) && interfaceAt(node.expression) === 'TextDecoder'
        && ['encoding', 'fatal', 'ignoreBOM'].includes(node.name.text) && !ctx.staticDecoder(node.expression)) {
      const op = { encoding: 'textDecoderEncoding', fatal: 'textDecoderFatal', ignoreBOM: 'textDecoderIgnoreBom' }[node.name.text];
      return host(op, [lower(node.expression, locals, 'host<textdecoder>', 'the decoder')], node.name.text === 'encoding' ? 'text' : 'bool');
    }
    const timed = performanceExpression(node, locals);
    if (timed) return timed;
    const name = globalName(node);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'now'
        && globalName(node.expression.expression) === 'performance' && !node.arguments.length) {
      return host('performanceNow', [], 'f64');
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'timeOrigin'
        && globalName(node.expression) === 'performance') {
      return host('performanceTimeOrigin', [], 'f64');
    }
    if (name === 'crypto') return host('crypto', [], 'host<crypto>');
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'subtle' && interfaceAt(node.expression) === 'Crypto') {
      return host('subtle', [lower(node.expression, locals, 'host<crypto>', 'the crypto object')], 'host<subtle>');
    }
    const algorithmKey = keyAlgorithmOf(node);
    if (algorithmKey) {
      const key = () => lower(algorithmKey, locals, 'host<cryptokey>', 'the key');
      if (node.name.text === 'name') {
        // `key.algorithm.hash.name` (HMAC and RSA keys), or `key.algorithm.name`.
        const viaHash = ts.isPropertyAccessExpression(strip(node.expression)) && strip(node.expression).name.text === 'hash';
        return viaHash ? host('key.algorithmHash', [key()], 'text') : host('key.algorithmName', [key()], 'text');
      }
      // A member a cast says the algorithm has (a cast that does not hold panics).
      const op = { length: ['key.algorithmLength', 'f64'], namedCurve: ['key.algorithmCurve', 'text'],
        modulusLength: ['key.algorithmModulusLength', 'f64'], publicExponent: ['key.algorithmPublicExponent', 'typed<u8>'] }[node.name.text];
      if (op) return host(op[0], [key()], op[1]);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'CryptoKeyPair'
        && (node.name.text === 'publicKey' || node.name.text === 'privateKey')) {
      return host(`keyPair.${node.name.text}`, [lower(node.expression, locals, 'host<cryptokeypair>', 'the key pair')], 'host<cryptokey>');
    }
    if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression)
        && !node.expression.questionDotToken && node.expression.name.text === 'bigint'
        && ts.isPropertyAccessExpression(node.expression.expression) && !node.expression.expression.questionDotToken
        && node.expression.expression.name.text === 'hrtime' && isProcess(node.expression.expression.expression)) {
      if (node.arguments.length) fail(node, 'process.hrtime.bigint takes no arguments');
      return host('process.hrtimeBigint', [], 'bigint');
    }
    if (ts.isIdentifier(node)) {
      const osBinding = nodeFunction(node);
      if (osBinding?.module === 'os' && osBinding.name === 'EOL') return host('os.eol', [], 'text');
      if (osBinding?.module === 'os' && osBinding.name === 'devNull') return host('os.devNull', [], 'text');
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && (node.name.text === 'EOL' || node.name.text === 'devNull')
        && builtinModule(node.expression)?.replace(/^node:/u, '') === 'os') {
      return host(node.name.text === 'EOL' ? 'os.eol' : 'os.devNull', [], 'text');
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'SpawnSyncReturns') {
      const prop = node.name.text;
      const recv = lower(node.expression, locals, 'host<spawnsyncresult>', 'the SpawnSyncReturns object');
      if (prop === 'pid') return host('cp.resultPid', [recv], 'f64');
      if (prop === 'status') return host('cp.resultStatus', [recv], 'optionalnumber');
      if (prop === 'error') return host('cp.resultError', [recv], 'optional<error>');
      if (prop === 'stdout' || prop === 'stderr') {
        const isText = Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike);
        if (isText) return host(prop === 'stdout' ? 'cp.resultStdoutText' : 'cp.resultStderrText', [recv], 'text');
        return host(prop === 'stdout' ? 'cp.resultStdoutBuf' : 'cp.resultStderrBuf', [recv], 'host<buffer>');
      }
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'Dirent') {
      const prop = node.name.text;
      if (prop === 'name') return host('dirent.name', [lower(node.expression, locals, 'host<dirent>', 'the Dirent object')], 'text');
      if (prop === 'parentPath' || prop === 'path') {
        return host('dirent.parentPath', [lower(node.expression, locals, 'host<dirent>', 'the Dirent object')], 'text');
      }
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'Stats') {
      const prop = node.name.text;
      if (['size', 'mtimeMs', 'atimeMs', 'ctimeMs', 'birthtimeMs'].includes(prop)) {
        return host(`stats.${prop}`, [lower(node.expression, locals, 'host<stats>', 'the Stats object')], 'f64');
      }
      if (['mtime', 'atime', 'ctime', 'birthtime'].includes(prop)) {
        const ms = host(`stats.${prop}Ms`, [lower(node.expression, locals, 'host<stats>', 'the Stats object')], 'f64').ir;
        return { type: 'date', ir: { kind: 'datecall', op: 'newtime', args: [ms] } };
      }
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && interfaceAt(node.expression) === 'CryptoKey') {
      const prop = node.name.text;
      if (prop === 'type') return host('key.type', [lower(node.expression, locals, 'host<cryptokey>', 'the key')], 'text');
      if (prop === 'extractable') return host('key.extractable', [lower(node.expression, locals, 'host<cryptokey>', 'the key')], 'bool');
      if (prop === 'usages') return host('key.usages', [lower(node.expression, locals, 'host<cryptokey>', 'the key')], 'array<text>');
      if (prop === 'algorithm') return { type: 'host<cryptokey>', ir: lower(node.expression, locals, 'host<cryptokey>', 'the key') };
    }
    if (ts.isPropertyAccessExpression(node) && keyAlgorithmType(checker.getTypeAtLocation(node.expression))) {
      // `algorithm.hash` is read only as `algorithm.hash.name` (above): as a value it would be
      // another object.
      fail(node, `a key's algorithm supports name, length, namedCurve, modulusLength, publicExponent and hash.name, not ${node.name.text}`);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Uint8Array'
        && libraryDeclared(checker.getSymbolAtLocation(node.expression)) && node.arguments?.length > 1
        && isArrayBuffer(checker.getTypeAtLocation(node.arguments[0]))) {
      // A view of a whole buffer shares its bytes (see the compiler's ArrayBuffer model); a
      // view of part of one is made once, from a buffer nothing else reads.
      return bufferView(node, locals);
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = globalName(node.expression);
    if (TEXT_FUNCTIONS.has(callee)) {
      if (node.arguments.length !== 1) fail(node, `${callee} takes one string`);
      return host(callee, [ctx.toText(ctx.expression(node.arguments[0], locals), node.arguments[0])], 'text');
    }
    if (callee === 'structuredClone') {
      if (node.arguments.length === 2 && !noTransfer(node.arguments[1])) return ctx.transferClone(node, locals);
      if (node.arguments.length !== 1 && node.arguments.length !== 2) fail(node, 'structuredClone takes a value and optional options');
      const value = ctx.expression(strip(node.arguments[0]), locals);
      const tree = node.getSourceFile().text.slice(node.expression.end, node.arguments.pos).includes(TREE);
      return { type: value.type, ir: ctx.cloneCall(value, tree && node) ?? { kind: 'host', op: 'structuredClone', args: [value.ir] } };
    }
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target)) return undefined;
    const owner = interfaceAt(target.expression);
    if (!owner) return undefined;
    const method = target.name.text;
    if (node.questionDotToken || target.questionDotToken) fail(node, 'optional calls of host methods are unsupported');
    if (owner === 'Crypto') {
      const crypto = lower(target.expression, locals, 'host<crypto>', 'the crypto object');
      if (method === 'randomUUID' && !node.arguments.length) return host('randomUUID', [crypto], 'text');
      if (method === 'getRandomValues' && node.arguments.length === 1) {
        // As a value: of a fresh typed array (a local changes in place as a statement).
        const array = strip(node.arguments[0]);
        if (!ts.isNewExpression(array) || !ts.isIdentifier(array.expression) || !TYPED.has(array.expression.text)
            && !FLOAT_TYPED.has(array.expression.text)) {
          ctx.viewsOnly(node, 'crypto.getRandomValues as a value needs a fresh typed array (new Uint8Array(n)); fill a local as a statement', array);
        }
        const value = ctx.expression(array, locals);
        return host('getRandomValues', [crypto, value.ir], value.type);
      }
      fail(node, `crypto.${method} is not supported by the host layer`);
    }
    if (owner === 'AbortController' && method === 'abort') {
      const controller = lower(target.expression, locals, 'host<abortcontroller>', 'the controller');
      if (!node.arguments.length) return host('abort', [controller], 'void');
      if (node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0])) fail(node, 'abort takes one optional reason');
      return host('abortReason', [controller, ctx.errorValue(node.arguments[0], locals)], 'void');
    }
    if (owner === 'AbortSignal' && (method === 'addEventListener' || method === 'removeEventListener')) {
      return listenerCall(node, target, locals);
    }
    if (owner === 'AbortSignal' && method === 'throwIfAborted' && !node.arguments.length) {
      return host('throwIfAborted', [lower(target.expression, locals, 'host<abortsignal>', 'the signal')], 'void');
    }
    if (owner === 'URL' || owner === 'URLSearchParams') {
      const receiver = lower(target.expression, locals, owner === 'URL' ? 'host<url>' : 'host<urlsearchparams>', `the ${owner}`);
      return urlCall(node, owner, method, receiver, locals);
    }
    if (owner === 'Hash' || owner === 'Hmac') {
      return hashCall(node, owner, method, lower(target.expression, locals, 'host<hash>', `the ${owner}`), locals);
    }
    if (owner === 'TextDecoder') {
      // A decoder the front end configures at compile time decodes there (see transpile.mjs).
      if (ctx.staticDecoder(target.expression) && node.arguments.length === 1
          && !omittedDecoderArgument(node.arguments[0])) return undefined;
      return decoderCall(node, method, lower(target.expression, locals, 'host<textdecoder>', 'the decoder'), locals);
    }
    if (owner === 'SubtleCrypto') {
      return subtleCall(node, method, lower(target.expression, locals, 'host<subtle>', 'crypto.subtle'), locals);
    }
    if (owner === 'Dirent') {
      if (['isFile', 'isDirectory', 'isSymbolicLink'].includes(method)) {
        if (node.arguments.length) fail(node, `Dirent.${method} takes no arguments`);
        return host(`dirent.${method}`, [lower(target.expression, locals, 'host<dirent>', 'the Dirent object')], 'bool');
      }
      fail(node, `Dirent.${method} is not supported by the host layer`);
    }
    if (owner === 'Stats') {
      if (['isFile', 'isDirectory', 'isSymbolicLink'].includes(method)) {
        if (node.arguments.length) fail(node, `Stats.${method} takes no arguments`);
        return host(`stats.${method}`, [lower(target.expression, locals, 'host<stats>', 'the Stats object')], 'bool');
      }
      fail(node, `Stats.${method} is not supported by the host layer`);
    }
    fail(node, `${owner}.${method} is not supported by the host layer`);
  }

  // A fetch input (`RequestInfo | URL`) of a value: a string, a URL or a Request.
  function fetchInput(value, node) {
    if (value.type === 'host<fetchinput>') return value.ir;
    if (value.type === 'text') return host('fetch.inputText', [value.ir], 'host<fetchinput>').ir;
    if (value.type === 'host<url>') return host('fetch.inputUrl', [value.ir], 'host<fetchinput>').ir;
    if (value.type === 'host<request>') return host('fetch.inputRequest', [value.ir], 'host<fetchinput>').ir;
    fail(node, `a fetch input must be a string, a URL or a Request, got ${value.type}`);
  }

  // Conversions into the fetch host types, for `coerce`: a string, URL or Request where a
  // fetch input is expected.
  function coerceFetch(value, target, node) {
    const defined = /^optional<(.*)>$/u.exec(target)?.[1];
    if (target === 'host<fetchinput>' && ['text', 'host<url>', 'host<request>'].includes(value.type)) return fetchInput(value, node);
    if (defined === 'host<fetchinput>' && ['text', 'host<url>', 'host<request>'].includes(value.type)) {
      return { kind: 'some', value: fetchInput(value, node) };
    }
    return undefined;
  }

  // A header list given as an object literal of strings, an array literal of pairs or a Headers
  // object: a Headers value.
  function headerList(node, locals, what) {
    const literal = strip(node);
    const strings = items => ({ kind: 'arrayliteral', type: 'array<text>', items });
    if (ts.isObjectLiteralExpression(literal)) {
      const names = [];
      const values = [];
      for (const property of literal.properties) {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) {
          fail(property, `${what}: only plain properties are supported`);
        }
        const key = property.name;
        if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) fail(key, `${what}: header names must be literal`);
        names.push(textLiteral(key.text));
        const value = ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer;
        values.push(lower(value, locals, 'text', `the ${key.text} header`));
      }
      return host('headers.of', [strings(names), strings(values)], 'host<headers>').ir;
    }
    if (ts.isArrayLiteralExpression(literal)) {
      const names = [];
      const values = [];
      for (const pair of literal.elements) {
        const entry = strip(pair);
        if (!ts.isArrayLiteralExpression(entry) || entry.elements.length !== 2) fail(pair, `${what}: each entry is a [name, value] pair`);
        names.push(lower(entry.elements[0], locals, 'text', 'a header name'));
        values.push(lower(entry.elements[1], locals, 'text', 'a header value'));
      }
      return host('headers.of', [strings(names), strings(values)], 'host<headers>').ir;
    }
    return lower(node, locals, 'host<headers>', what);
  }

  const none = type => ({ kind: 'undefined', type });
  const someText = (ir, node) => ctx.coerce({ type: 'text', ir }, 'optionaltext', node);
  const boolLiteral = value => ({ kind: 'literal', type: 'bool', value: String(value) });
  const emptyBody = () => host('fetch.empty', [], 'typed<u8>').ir;

  // A body and the content type undici gives it: a string (UTF-8, text/plain), bytes,
  // URLSearchParams (form encoded) or a Blob (its own type, when it has one). A Blob's (or
  // FormData's) body is read from the Blobs' streams, so a third value gives the turns of the
  // event loop that takes (when a program reads it).
  function requestBody(node, locals, hold = ir => ir) {
    const value = ts.isShorthandPropertyAssignment(node) ? ctx.shorthandValue(node, locals) : ctx.expression(strip(node), locals);
    if (value.type === 'text') {
      return [host('fetch.utf8', [value.ir], 'typed<u8>').ir, someText(textLiteral('text/plain;charset=UTF-8'), node)];
    }
    if (value.type === 'host<urlsearchparams>') {
      return [host('fetch.utf8', [host('params.toString', [value.ir], 'text').ir], 'typed<u8>').ir,
        someText(textLiteral('application/x-www-form-urlencoded;charset=UTF-8'), node)];
    }
    if (value.type === 'host<blob>') {
      const blob = hold(value.ir);
      return [host('fetch.blobBytes', [blob], 'typed<u8>').ir, host('fetch.blobType', [blob], 'optionaltext').ir,
        host('fetch.blobTurns', [blob], 'f64').ir];
    }
    if (value.type === 'host<formdata>') {
      const form = hold(value.ir);
      return [host('formdata.body', [form], 'typed<u8>').ir, host('formdata.contentType', [form], 'optionaltext').ir,
        host('formdata.turns', [form], 'f64').ir];
    }
    const bytes = copyBuffer(ctx.readShared(value, strip(node)));
    if (bytes.type === 'typed<u8>') return [bytes.ir, none('optionaltext')];
    // A Uint8Array or ArrayBuffer of a program whose buffers are shared between views: a copy.
    if (bytes.type === 'host<view_u8>' || bytes.type === 'host<arraybuffer>') {
      return [ctx.coerce(bytes, 'typed<u8>', ts.isShorthandPropertyAssignment(node) ? node.name : strip(node)), none('optionaltext')];
    }
    fail(node, 'a fetch body must be a string, a Uint8Array, URLSearchParams, FormData or a Blob');
  }

  // String-valued `RequestInit` members a request passes on (native requests use `redirect`).
  const INIT_OPTIONS = new Set(['redirect', 'credentials', 'referrerPolicy', 'referrer', 'mode', 'cache', 'integrity',
    'priority', 'duplex']);

  // The members of a `RequestInit` object literal, with those of spread conditionals
  // (`...(signal ? { signal } : {})`): name -> { node, test? }, the test a member of a spread
  // conditional depends on.
  function initMembers(literal, locals) {
    const members = new Map();
    const add = (property, test) => {
      if (ts.isSpreadAssignment(property)) {
        const spread = strip(property.expression);
        if (test || !ts.isConditionalExpression(spread)) fail(property, 'a RequestInit spread must be `cond ? { ... } : {}`');
        const condition = ctx.condition(spread.condition, locals).ir;
        const yes = strip(spread.whenTrue);
        const no = strip(spread.whenFalse);
        const arms = [[yes, condition], [no, { kind: 'unary', op: '!', value: condition }]];
        for (const [arm, armTest] of arms) {
          if (ctx.isUndefined(arm)) continue;
          if (!ts.isObjectLiteralExpression(arm)) fail(arm, 'a RequestInit spread arm must be an object literal');
          for (const inner of arm.properties) add(inner, armTest);
        }
        return;
      }
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) {
        fail(property, 'a RequestInit takes plain properties');
      }
      const name = property.name;
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) fail(name, 'RequestInit members must be named literally');
      if (members.has(name.text)) fail(property, `RequestInit.${name.text} is set twice`);
      members.set(name.text, { node: property, test });
    };
    for (const property of literal.properties) add(property, undefined);
    return members;
  }

  // A member's value, `undefined` when its spread conditional's test fails.
  function initValue(member, lowered, type) {
    if (!member.test) return lowered;
    return { kind: 'conditional', test: member.test, yes: lowered, no: none(type) };
  }

  // A `RequestInit` object literal: a host<requestinit> value.
  function requestInit(literal, locals) {
    const members = initMembers(literal, locals);
    // A shorthand property (`{ signal }`) is lowered as itself (`lower` reads the local it names).
    const valueNode = ({ node }) => ts.isShorthandPropertyAssignment(node) ? node : node.initializer;
    const valueOf = node => ts.isShorthandPropertyAssignment(node) ? ctx.shorthandValue(node, locals)
      : ctx.expression(strip(node), locals);
    let method = none('optionaltext');
    let headers = none('optional<host<headers>>');
    let hasBody = boolLiteral(false);
    let body = emptyBody();
    let bodyType = none('optionaltext');
    let signal = none('optional<host<abortsignal>>');
    let turns;
    const names = [];
    const values = [];
    for (const [name, member] of members) {
      const node = valueNode(member);
      if (name === 'method') {
        method = initValue(member, ctx.coerce(valueOf(node), 'optionaltext', node), 'optionaltext');
      } else if (name === 'headers') {
        if (ctx.isUndefined(strip(node))) continue;
        headers = initValue(member, { kind: 'some', value: headerList(node, locals, 'RequestInit.headers') }, 'optional<host<headers>>');
      } else if (name === 'body') {
        if (member.test) fail(member.node, 'a RequestInit body in a spread conditional is unsupported');
        if (ctx.isUndefined(strip(node)) || strip(node).kind === ts.SyntaxKind.NullKeyword) continue;
        [body, bodyType, turns] = requestBody(node, locals);
        hasBody = boolLiteral(true);
      } else if (name === 'signal') {
        if (ctx.isUndefined(strip(node)) || strip(node).kind === ts.SyntaxKind.NullKeyword) continue;
        signal = initValue(member, ctx.coerce(valueOf(node), 'optional<host<abortsignal>>', node),
          'optional<host<abortsignal>>');
      } else if (INIT_OPTIONS.has(name) || name === 'keepalive') {
        if (member.test) fail(member.node, `RequestInit.${name} in a spread conditional is unsupported`);
        const value = strip(node);
        if (ctx.isUndefined(value)) continue;
        names.push(textLiteral(name));
        if (name === 'keepalive') {
          if (value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.FalseKeyword) {
            fail(node, 'RequestInit.keepalive must be true or false');
          }
          values.push(textLiteral(String(value.kind === ts.SyntaxKind.TrueKeyword)));
        } else {
          values.push(lower(node, locals, 'text', `RequestInit.${name}`));
        }
      } else if (name === 'window' && strip(node).kind === ts.SyntaxKind.NullKeyword) {
        continue;
      } else {
        fail(member.node, `RequestInit.${name} is not supported by the host layer`);
      }
    }
    const strings = items => ({ kind: 'arrayliteral', type: 'array<text>', items });
    const init = host('fetch.init', [method, headers, hasBody, body, bodyType, signal, strings(names), strings(values)],
      'host<requestinit>');
    return turns ? host('requestinit.turns', [init.ir, turns], 'host<requestinit>') : init;
  }

  // An optional `RequestInit` argument: an object literal, `undefined` or a RequestInit value.
  function initArgument(node, locals) {
    if (!node || ctx.isUndefined(strip(node))) return none('optional<host<requestinit>>');
    return ctx.coerce(ctx.expression(strip(node), locals), 'optional<host<requestinit>>', node);
  }

  // The host's fetch as a function value (`fetch`, `globalThis.fetch`, either bound to
  // `globalThis`): a closure calling it, of the type TypeScript gives the value.
  function fetchValue(node) {
    const type = ctx.valueType(checker.getTypeAtLocation(node));
    const signature = type && /^fn<(.*)>$/u.exec(type)?.[1].split(';');
    if (!signature || signature.length !== 3 || signature[1] !== 'host<fetchinput>') {
      fail(node, `fetch as a value of type ${type ?? 'unknown'} is unsupported`);
    }
    const names = ['__tsr_fetch_input', '__tsr_fetch_init'];
    const args = names.map(name => ({ kind: 'variable', name }));
    const init = signature[2] === 'optional<host<requestinit>>' ? args[1]
      : signature[2] === 'host<requestinit>' ? { kind: 'some', value: args[1] } : fail(node, 'fetch as a value takes a RequestInit');
    return { type, ir: { kind: 'closure', type, params: names.map(name => ({ name })),
      body: [{ kind: 'return', value: host('fetch', [args[0], init], 'promise<host<response>>').ir }] } };
  }

  // Whether `node` reads the global fetch as a value: `fetch`, `globalThis.fetch`, or either
  // `.bind(globalThis)`.
  function fetchReference(node) {
    node = strip(node);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind'
        && node.arguments.length === 1 && isGlobalThis(strip(node.arguments[0]))) {
      return fetchReference(node.expression.expression);
    }
    return globalName(node) === 'fetch' && fetchDeclared(ts.isIdentifier(node) ? node : node.name);
  }

  // The constructor and Response.json share ResponseInit. Capture its members
  // in source order before passing them to the runtime in signature order.
  let responseCount = 0;
  function makeResponse(node, locals, json) {
    const args = node.arguments ?? [];
    if (args.length > 2 || json && !args.length) fail(node, 'Response takes a body and an optional init');
    const bindings = [];
    const hold = value => {
      const name = '__tsr_response' + responseCount++;
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    const initNode = args[1] && !ctx.isUndefined(strip(args[1])) && args[1];
    const hasBody = json || Boolean(args[0] && !ctx.isUndefined(strip(args[0])) && strip(args[0]).kind !== ts.SyntaxKind.NullKeyword);
    let body = emptyBody();
    let bodyType = none('optionaltext');
    let turns;
    if (json) {
      const payload = ctx.jsonPayload(args[0], locals, initNode ? hold : value => value);
      body = host('response.jsonBody', [payload.text, boolLiteral(!!payload.bigint)], 'typed<u8>').ir;
      bodyType = someText(textLiteral('application/json'), node);
    } else if (hasBody) {
      [body, bodyType, turns] = requestBody(args[0], locals, hold);
      if (initNode) {
        body = hold(body);
        if (turns) turns = hold(turns);
      }
    }
    let status = none('optionalnumber');
    let statusText = none('optionaltext');
    let headers = none('optional<host<headers>>');
    if (initNode) {
      const init = literalProperties(initNode, 'ResponseInit', ['status', 'statusText', 'headers']);
      if (!init) fail(initNode, 'a ResponseInit must be an object literal');
      for (const [name, part] of init) {
        if (ctx.isUndefined(strip(part))) continue;
        if (name === 'headers') {
          headers = { kind: 'some', value: hold(headerList(part, locals, 'ResponseInit.headers')) };
        } else {
          const value = ts.isShorthandPropertyAssignment(part) ? ctx.shorthandValue(part, locals) : ctx.expression(strip(part), locals);
          if (name === 'status') status = hold(ctx.coerce(value, 'optionalnumber', part));
          else statusText = hold(ctx.coerce(value, 'optionaltext', part));
        }
      }
    }
    let result = host('response.new', [boolLiteral(hasBody), body, bodyType, status, statusText, headers], 'host<response>');
    if (turns) result = host('response.turns', [result.ir, turns], 'host<response>');
    return { type: result.type, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), result.ir) };
  }

  // `fetch(input, init?)`, `new Request(...)`, `new Response(...)`, `new Headers(init?)`,
  // RequestInit literals, the fetch value, and the members of the fetch types.
  function fetchExpression(node, locals) {
    if (ts.isObjectLiteralExpression(node)) {
      const contextual = checker.getContextualType(node);
      const name = contextual && hostInterface(checker.getNonNullableType(contextual));
      return name === 'RequestInit' ? requestInit(node, locals) : undefined;
    }
    const callee = ts.isCallExpression(node) ? strip(node.expression) : undefined;
    if (callee && globalName(callee) === 'fetch' && fetchReference(callee)) {
      const args = node.arguments;
      if (!args.length || args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'fetch takes a URL and an init object');
      const input = fetchInput(ctx.expression(strip(args[0]), locals), args[0]);
      return host('fetch', [input, initArgument(args[1], locals)], 'promise<host<response>>');
    }
    // `fetch` read as a value (not called).
    const called = ts.isCallExpression(node.parent) && strip(node.parent.expression) === node;
    if (!called && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))
        && fetchReference(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'bind')) {
      return fetchValue(node);
    }
    if (ts.isNewExpression(node) && ['Headers', 'FormData', 'Request', 'Response'].includes(globalName(node.expression))) {
      const args = node.arguments ?? [];
      if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
      const kind = globalName(node.expression);
      if (kind === 'FormData') {
        if (args.length) fail(node, 'new FormData() takes no arguments');
        return host('formdata.new', [], 'host<formdata>');
      }
      if (kind === 'Headers') {
        if (args.length > 1) fail(node, 'Headers takes one init');
        if (!args.length || ctx.isUndefined(strip(args[0]))) return host('headers.new', [], 'host<headers>');
        const init = headerList(args[0], locals, 'Headers init');
        return fetchOwner(args[0]) === 'Headers' ? host('headers.copy', [init], 'host<headers>') : { type: 'host<headers>', ir: init };
      }
      if (kind === 'Request') {
        if (!args.length || args.length > 2) fail(node, 'Request takes an input and an init');
        const input = fetchInput(ctx.expression(strip(args[0]), locals), args[0]);
        return host('request.new', [input, initArgument(args[1], locals)], 'host<request>');
      }
      return makeResponse(node, locals, false);
    }
    if (callee && ts.isPropertyAccessExpression(callee) && globalName(callee.expression) === 'Response') {
      const args = node.arguments;
      if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
      if (callee.name.text === 'error' && !args.length) return host('response.error', [], 'host<response>');
      if (callee.name.text === 'json') return makeResponse(node, locals, true);
      if (callee.name.text === 'redirect') {
        if (!args.length || args.length > 2) fail(node, 'Response.redirect takes a URL and an optional status');
        const input = ctx.expression(strip(args[0]), locals);
        if (!['host<url>', 'text'].includes(input.type)) fail(args[0], 'Response.redirect needs a URL or string');
        const status = args[1] ? ctx.coerce(ctx.expression(strip(args[1]), locals), 'optionalnumber', args[1]) : none('optionalnumber');
        return host('response.redirect', [ctx.toText(input, args[0]), status], 'host<response>');
      }
      fail(node, `Response.${callee.name.text} is not supported by the host layer`);
    }
    const FIELDS = {
      Response: { type: 'text', status: 'f64', ok: 'bool', statusText: 'text', url: 'text', redirected: 'bool', headers: 'host<headers>',
        bodyUsed: 'bool', body: 'optional<host<bodystream>>' },
      Request: { url: 'text', method: 'text', headers: 'host<headers>', bodyUsed: 'bool' },
      ReadableStream: { locked: 'bool' },
      ReadableStreamReadResult: { done: 'bool' },
    };
    const OWNERS = { Response: 'response', Request: 'request', ReadableStream: 'stream', ReadableStreamReadResult: 'result' };
    const TYPES = { Response: 'host<response>', Request: 'host<request>', ReadableStream: 'host<bodystream>',
      ReadableStreamDefaultReader: 'host<bodyreader>', ReadableStreamReadResult: 'host<readresult>', Headers: 'host<headers>',
      FormData: 'host<formdata>' };
    if (ts.isPropertyAccessExpression(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      const owner = fetchOwner(node.expression);
      if (!owner) return undefined;
      if (ctx.optionalLink(node)) return undefined;
      const name = node.name.text;
      const receiver = lower(node.expression, locals, TYPES[owner], `the ${owner}`);
      if (owner === 'ReadableStreamReadResult' && name === 'value') {
        // `value` once TypeScript has narrowed `done` to false is the chunk; otherwise it may be undefined.
        const narrowed = !(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Undefined)
          && !checker.getTypeAtLocation(node).isUnion?.();
        return narrowed ? host('result.value', [receiver], 'typed<u8>') : host('result.valueOptional', [receiver], 'optional<typed<u8>>');
      }
      const fields = FIELDS[owner];
      if (!fields || !Object.hasOwn(fields, name)) fail(node, `${owner}.prototype.${name} is not supported as a value by the host layer`);
      return host(`${OWNERS[owner]}.${name}`, [receiver], fields[name]);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
    const target = node.expression;
    const owner = fetchOwner(target.expression);
    if (!owner) return undefined;
    if (ctx.optionalLink(node) || ctx.optionalLink(target)) return undefined;
    const method = target.name.text;
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const receiver = lower(target.expression, locals, TYPES[owner], `the ${owner}`);
    const noArguments = () => { if (args.length) fail(node, `${owner}.${method} takes no arguments`); };
    if (owner === 'Response') {
      noArguments();
      if (method === 'clone') return host('response.clone', [receiver], 'host<response>');
      if (method === 'text') return host('response.text', [receiver], 'promise<text>');
      if (method === 'arrayBuffer' || method === 'bytes') return host('response.bytes', [receiver], 'promise<typed<u8>>');
      if (method === 'json') return host('response.json', [receiver], 'promise<dyn>');
      if (method === 'blob') return host('response.blob', [receiver], 'promise<host<blob>>');
      fail(node, `Response.${method} is not supported by the host layer`);
    }
    if (owner === 'Request') {
      noArguments();
      if (method === 'clone') return host('request.clone', [receiver], 'host<request>');
      if (method === 'text') return host('request.text', [receiver], 'promise<text>');
      if (method === 'arrayBuffer' || method === 'bytes') return host('request.bytes', [receiver], 'promise<typed<u8>>');
      if (method === 'json') return host('request.json', [receiver], 'promise<dyn>');
      if (method === 'blob') return host('request.blob', [receiver], 'promise<host<blob>>');
      fail(node, `Request.${method} is not supported by the host layer`);
    }
    if (owner === 'ReadableStream') {
      if (method === 'getReader') {
        if (args.length) fail(node, 'only the default reader of a body stream is supported');
        return host('stream.getReader', [receiver], 'host<bodyreader>');
      }
      if (method === 'cancel') return host('stream.cancel', [receiver], 'promise<void>');
      fail(node, `ReadableStream.${method} is not supported by the host layer`);
    }
    if (owner === 'ReadableStreamDefaultReader') {
      if (method === 'read') { noArguments(); return host('reader.read', [receiver], 'promise<host<readresult>>'); }
      if (method === 'cancel') return host('reader.cancel', [receiver], 'promise<void>');
      if (method === 'releaseLock') { noArguments(); return host('reader.releaseLock', [receiver], 'void'); }
      fail(node, `ReadableStreamDefaultReader.${method} is not supported by the host layer`);
    }
    if (owner === 'FormData') {
      const text = (index, what) => lower(args[index], locals, 'text', what);
      const arity = count => { if (args.length !== count) fail(node, `FormData.${method} takes ${count} argument${count === 1 ? '' : 's'}`); };
      switch (method) {
        case 'get': arity(1); return host('formdata.get', [receiver, text(0, 'the field name')], 'optionaltext');
        case 'getAll': arity(1); return host('formdata.getAll', [receiver, text(0, 'the field name')], 'array<text>');
        case 'has': arity(1); return host('formdata.has', [receiver, text(0, 'the field name')], 'bool');
        case 'set':
        case 'append': {
          if (args.length < 2 || args.length > 3) fail(node, `FormData.${method} takes 2 or 3 arguments`);
          const nameIr = text(0, 'the field name');
          const val = ctx.expression(strip(args[1]), locals);
          if (val.type === 'host<blob>') {
            const filename = args.length === 3 && !ctx.isUndefined(strip(args[2]))
              ? text(2, 'the filename') : { kind: 'textliteral', units: [] };
            return host(method === 'set' ? 'formdata.setBlob' : 'formdata.appendBlob',
              [receiver, nameIr, val.ir, filename], 'void');
          }
          if (args.length !== 2) fail(node, `FormData.${method} with a string value takes 2 arguments`);
          if (val.type !== 'text') fail(args[1], `the field value must be a string or Blob, got ${val.type}`);
          return host(method === 'set' ? 'formdata.set' : 'formdata.append', [receiver, nameIr, val.ir], 'void');
        }
        case 'delete': arity(1); return host('formdata.delete', [receiver, text(0, 'the field name')], 'void');
        default: fail(node, `FormData.${method} is not supported by the host layer`);
      }
    }
    if (owner !== 'Headers') fail(node, `${owner}.${method} is not supported by the host layer`);
    const text = (index, what) => lower(args[index], locals, 'text', what);
    const arity = count => { if (args.length !== count) fail(node, `Headers.${method} takes ${count} argument${count === 1 ? '' : 's'}`); };
    switch (method) {
      case 'get': arity(1); return host('headers.get', [receiver, text(0, 'the header name')], 'optionaltext');
      case 'has': arity(1); return host('headers.has', [receiver, text(0, 'the header name')], 'bool');
      case 'delete': arity(1); return host('headers.delete', [receiver, text(0, 'the header name')], 'void');
      case 'append': arity(2); return host('headers.append', [receiver, text(0, 'the header name'), text(1, 'the header value')], 'void');
      case 'set': arity(2); return host('headers.set', [receiver, text(0, 'the header name'), text(1, 'the header value')], 'void');
      case 'getSetCookie': arity(0); return host('headers.getSetCookie', [receiver], 'array<text>');
      case 'keys': arity(0); return host('headers.keys', [receiver], 'array<text>');
      case 'values': arity(0); return host('headers.values', [receiver], 'array<text>');
      default: fail(node, `Headers.${method} is not supported by the host layer`);
    }
  }

  // The fetch interface of a value (`Response`, `Headers`, the body stream and its reader...).
  function fetchOwner(node) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    if (readResult(type)) return 'ReadableStreamReadResult';
    const name = hostInterface(type);
    return FETCH_INTERFACES.has(name) ? name : undefined;
  }

  // `ReadableStreamReadResult<Uint8Array>` (or one of its two halves, once narrowed).
  function readResult(type) {
    const parts = type.isUnion?.() ? type.types : [type];
    return parts.every(part => {
      const symbol = part.aliasSymbol ?? part.getSymbol?.();
      return ['ReadableStreamReadValueResult', 'ReadableStreamReadDoneResult', 'ReadableStreamReadResult'].includes(symbol?.name)
        && libraryDeclared(symbol);
    }) && parts.length > 0;
  }

  // `crypto.getRandomValues(local)` as a statement: fills the local typed array in place.
  function update(node, locals, changeableLocal) {
    // `imageData.data.set(...)` changes the ImageData's own pixels.
    if (ctx.browser && canvas.isPixelWrite(node)) return [{ kind: 'expr', value: canvas.expression(node, locals).ir }];
    const array = randomFillTarget(node);
    if (!array) return undefined;
    const target = changeableLocal(array, 'getRandomValues', locals);
    if (!target || ![...TYPED.values(), ...FLOAT_TYPED.values()].includes(target.local.type)) {
      ctx.viewsOnly(array, 'getRandomValues fills a local typed array (or a parameter the function changes)');
    }
    const crypto = lower(node.expression.expression, locals, 'host<crypto>', 'the crypto object');
    return [{ kind: 'hostupdate', op: 'getRandomValues', name: target.local.name, args: [crypto] }];
  }

  // Keep the primitive argument types until util.format interprets the first
  // argument. An array in this IR represents a spread; an inspected object is an `inspect` node.
  const CONSOLE = {
    log: 'log', info: 'log', debug: 'log', dirxml: 'log', error: 'error', warn: 'error', assert: 'assert',
    dir: 'dir', group: 'group', groupCollapsed: 'group', groupEnd: 'group_end',
  };
  const consolePrimitive = type => (ctx.unionOf(type) ?? [type])
    .every(member => ['text', 'f64', 'bool', 'symbol'].includes(member));
  const primitiveStep = type => {
    const parts = stepOf(type);
    return Boolean(parts) && [parts.yields, parts.returns].every(part => part === 'void' || consolePrimitive(ctx.definedOf(part) ?? part));
  };
  // `console.table(data, properties)`: without data it logs `undefined`.
  function tableStatement(node, locals) {
    const inputs = [...node.arguments];
    if (inputs.length > 2 || inputs.some(ts.isSpreadElement)) fail(node, 'console.table takes data and an array of property names');
    if (!inputs.length) return { kind: 'expr', value: { kind: 'host', op: 'console.log', args: [{ kind: 'textliteral', units: Array.from('undefined', c => c.charCodeAt(0)) }] } };
    const args = consoleArguments(inputs.slice(0, 1), locals, 'console.table', new Set());
    // (The table reads each value, where a getter is shown unread.)
    if (args[0]?.kind === 'inspect' && ctx.inspectHazards(args[0].shape).json === 'an object with getters') {
      fail(node, 'console.table of an object with getters is unsupported');
    }
    if (inputs[1] && !ctx.isUndefined(strip(inputs[1]))) {
      const names = ctx.expression(strip(inputs[1]), locals);
      if (names.type !== 'array<text>') fail(inputs[1], 'console.table takes the columns as an array of strings');
      args.push(names.ir);
    }
    return { kind: 'expr', value: { kind: 'host', op: 'console.table', args } };
  }

  function statement(node, locals) {
    node = strip(node);
    if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)) return undefined;
    const target = node.expression;
    const owner = strip(target.expression);
    if (target.questionDotToken || !ts.isIdentifier(owner) || owner.text !== 'console'
        || !libraryDeclared(checker.getSymbolAtLocation(owner))) return undefined;
    if (['count', 'countReset', 'time', 'timeEnd'].includes(target.name.text)) {
      if (node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement)) {
        fail(node, `console.${target.name.text} takes at most one label`);
      }
      const label = node.arguments.length === 1 && !ctx.isUndefined(strip(node.arguments[0]))
        ? lower(node.arguments[0], locals, 'text', 'the label')
        : { kind: 'textliteral', units: Array.from('default', c => c.charCodeAt(0)) };
      const fnName = { count: 'count', countReset: 'count_reset', time: 'time', timeEnd: 'time_end' }[target.name.text];
      return [{ kind: 'expr', value: { kind: 'host', op: 'console.' + fnName, args: [label] } }];
    }
    if (target.name.text === 'table') return [tableStatement(node, locals)];
    const function_ = Object.hasOwn(CONSOLE, target.name.text) && CONSOLE[target.name.text];
    if (!function_) fail(target, `console.${target.name.text} is unsupported; use console.log or console.error`);
    const args = [];
    const inputs = [...node.arguments];
    if (function_ === 'dir') {
      if (inputs.length > 2 || inputs.some(ts.isSpreadElement)) fail(node, 'console.dir takes a value and options');
      const value = consoleArguments(inputs.slice(0, 1), locals, 'console.dir');
      const options = inputs[1] && !ctx.isUndefined(strip(inputs[1])) && inspectOptions(inputs[1], locals);
      hiddenHazard(value[0], options, inputs[1], 'console.dir');
      return [{ kind: 'expr', value: { kind: 'host', op: options ? 'console.dir_with' : 'console.dir', args: [...value, ...options || []] } }];
    }
    if (function_ === 'group_end' && inputs.length) fail(node, 'console.groupEnd takes no arguments');
    const leadingSpread = function_ === 'assert' && inputs.length && ts.isSpreadElement(inputs[0]);
    if (function_ === 'assert' && !leadingSpread) {
      const test = inputs.shift();
      args.push(test ? ctx.condition(test, locals).ir : { kind: 'literal', type: 'bool', value: 'false' });
    }
    args.push(...consoleArguments(inputs, locals, 'console', leadingSpread ? 'all' : undefined));
    return [{ kind: 'expr', value: { kind: 'host', op: leadingSpread ? 'console.assert_spread' : 'console.' + function_, args } }];
  }

  // The format specifiers the first of `inputs` may hold: none when it is not a string, the
  // letters after its `%` signs when it is a literal, and all of them ('all') otherwise.
  // The specifier each argument after a literal format string is converted with.
  function argumentSpecifiers(inputs) {
    const bare = inputs[0] && !ts.isSpreadElement(inputs[0]) && strip(inputs[0]);
    if (!bare || !ts.isStringLiteralLike(bare)) return [];
    return [undefined, ...[...bare.text.matchAll(/%(.)/gsu)].map(match => match[1]).filter(letter => 'sdifjoOc'.includes(letter))];
  }

  function formatSpecifiers(inputs) {
    const first = inputs[0];
    if (!first || ts.isSpreadElement(first)) return inputs.length ? 'all' : new Set();
    const type = checker.getTypeAtLocation(first);
    const parts = type.isUnion() ? type.types : [type];
    if (!parts.some(part => part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown))) return new Set();
    const bare = strip(first);
    if (!ts.isStringLiteralLike(bare)) return 'all';
    return new Set([...bare.text.matchAll(/%(.)/gsu)].map(match => match[1]));
  }

  // The console's arguments: primitives, possibly optional, spreads of their arrays, and other
  // values, shown as util.inspect shows them (`inspect` nodes; see `inspectShape`). Values a
  // format specifier the first argument may hold (`specifiers`, else found from `inputs`) would
  // convert as compiled code cannot fail here.
  function consoleArguments(inputs, locals, what = 'console', specifiers = formatSpecifiers(inputs)) {
    const typedArray = (arg, value) => (value.type === 'bytes' || ctx.numericTyped(value.type) || ctx.bigTyped(value.type))
      && [...TYPED.keys(), ...FLOAT_TYPED.keys()].includes(checker.getTypeAtLocation(arg).symbol?.name);
    const may = letters => specifiers === 'all' || [...letters].some(letter => specifiers.has(letter));
    const args = [];
    const converted = argumentSpecifiers(inputs);
    for (const [index, arg] of inputs.entries()) {
      if (ts.isSpreadElement(arg)) {
        const source = copyBuffer(ctx.readShared(ctx.expression(arg.expression, locals), arg.expression));
        const value = ctx.numericUnionElements(source) ?? source;
        if (value.type === 'text') args.push({ kind: 'textop', op: 'codepoints', input: value.ir });
        else if (value.type === 'bytes' || ctx.numericTyped(value.type)) args.push({ kind: 'typedtoarray', input: value.ir });
        else if (consolePrimitive(ctx.elementOf(value.type))) args.push(value.ir);
        else fail(arg, `${what} spread requires a string, a numeric typed array, a Buffer or an array of strings, numbers, booleans or symbols`);
        continue;
      }
      const value = ctx.expression(strip(arg), locals);
      const optional = ['undefined', 'nullunit'].includes(value.type) ? 'text' : ctx.definedOf(value.type);
      if (optional && consolePrimitive(optional)) {
        args.push(ctx.coerce(value, `nullish<${optional}>`, arg));
      } else if (consolePrimitive(ctx.nullishOf(value.type) ?? value.type)) {
        args.push(value.ir);
      } else {
        // The console shows an object after evaluating every argument: a later one must not
        // be able to change one an earlier argument names (a new object nothing else holds
        // cannot change).
        const fresh = [ts.isArrayLiteralExpression, ts.isObjectLiteralExpression, ts.isNewExpression].some(is => is(strip(arg)))
          // An iterator result holding primitives: nothing changes it.
          || primitiveStep(value.type);
        const later = !fresh && inputs.slice(index + 1).find(next => ts.isSpreadElement(next) ? !ctx.isPure(strip(next.expression)) : !settled(next));
        if (later) {
          try {
            fail(later, `${what} output of an object followed by an argument that may change it is unsupported (the object is shown after every argument runs)`);
          } catch (error) {
            // (Written with its arguments in locals, the call may be taken: see `shownArguments`.)
            throw Object.assign(error, { shownArguments: true });
          }
        }
        // `%s` of an Error whose class converts itself prints what `String` gives.
        const text = converted[index] === 's' && ctx.errorString(strip(arg), value);
        if (text) {
          args.push(text);
          continue;
        }
        const argument = checker.getTypeAtLocation(arg);
        // (An array that may have gaps is shown with what it holds beside its elements.)
        const read = checker.isArrayType(argument) && !ctx.gapped(argument) ? ctx.readShared(value, arg) : value;
        let shape = typedArray(arg, read) ? undefined : ctx.inspectShape(checker.getTypeAtLocation(arg), read.type, arg);
        // A local array with holes: its missing elements are holes, not `undefined`.
        if (shape?.t === 'array' && ctx.holeyArray(strip(arg), locals)) {
          if (shape.v.t !== 'opt') fail(arg, `${what} output of this array with holes is unsupported`);
          shape = { t: 'array', v: { t: 'hole', v: shape.v.v } };
        }
        const hazards = shape ? ctx.inspectHazards(shape)
          : { json: ctx.bigTyped(read.type) ? 'a BigInt64Array or BigUint64Array' : undefined };
        // The first argument is the format string or a value shown as it is, never converted.
        if (index > 0) {
          for (const [letters, hazard] of [['j', hazards.json], ['s', hazards.string], ['dif', hazards.number], ['o', hazards.hidden]]) {
            // A format string only known when the program runs refuses `%j` and `%o` of an
            // Error, and `%j` of a bigint, then (native/src/host/console.rs).
            if (hazard && may(letters) && !(['an Error', 'a bigint'].includes(hazard) && specifiers === 'all')) {
              fail(arg, `${what} output of ${hazard} after a format string that may convert it with %${[...letters].join(', %')} is unsupported`);
            }
          }
        }
        args.push(shape ? { kind: 'inspect', value: read.ir, shape } : read.ir);
      }
    }
    return args;
  }

  // Whether evaluating `node` runs no code of the program and changes nothing it can see:
  // names, literals and operators (`isPure`), array and object literals, functions, and
  // built-in constructors and conversions and `util.format`/`util.inspect` of such values.
  const ELEMENT_CALLS = new Set(['map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex',
    'flatMap', 'forEach', 'reduce', 'reduceRight']);
  const SETTLED_CALLS = new Set(['Map', 'Set', 'Date', 'Symbol', 'BigInt', 'String', 'Number', 'Boolean',
    ...TYPED.keys(), ...FLOAT_TYPED.keys()]);
  // A primitive (also optional): converting it to text runs no code of the program.
  function scalar(node) {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).every(part => !(part.flags
      & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)));
  }

  let toJson;
  function declaresToJson() {
    const scan = node => (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === 'toJSON'
      || Boolean(ts.forEachChild(node, child => scan(child) || undefined));
    return toJson ??= ctx.sourceFiles().some(scan);
  }

  // Converting any value of the program to text runs none of its code.
  const convertsPlainly = () => !ctx.declaresMember('toString', 'valueOf', 'Symbol.toPrimitive', 'join');
  const anyTyped = node => Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any);
  // `row.name.toUpperCase()` of an `any` value: a method by this name is the one of strings, numbers
  // or arrays, where the program has none of its own.
  const ANY_READS = new Set(['at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'join',
    'lastIndexOf', 'padEnd', 'padStart', 'repeat', 'slice', 'split', 'startsWith', 'substring', 'toFixed', 'toLowerCase',
    'toString', 'toUpperCase', 'trim', 'trimEnd', 'trimStart']);

  // A call of a built-in method that only reads: of a string or number, `Object.keys` and its
  // kin, `Math`, and the searches and copies of arrays, Maps and Sets. A function is an argument only
  // of the array methods that call it with each element, and changes nothing itself.
  function readingCall(node) {
    const callee = strip(node.expression);
    if (ts.isPropertyAccessExpression(callee) && anyTyped(callee.expression)) {
      return ANY_READS.has(callee.name.text) && settled(callee.expression) && node.arguments.every(argument => settled(argument) && scalar(argument))
        && !ctx.declaresMember(callee.name.text) && convertsPlainly();
    }
    if (!ts.isPropertyAccessExpression(callee) || !libraryDeclared(checker.getSymbolAtLocation(callee.name))) return false;
    const name = callee.name.text, receiver = strip(callee.expression);
    const called = ELEMENT_CALLS.has(name) && node.arguments.length > 0 && ctx.changesNothing(node.arguments[0]);
    if (!node.arguments.every((argument, index) => !ts.isSpreadElement(argument) && settled(argument)
        && (called && index === 0 || !checker.getTypeAtLocation(argument).getCallSignatures().length))) return false;
    if (ts.isIdentifier(receiver) && libraryDeclared(checker.getSymbolAtLocation(receiver))) {
      if (receiver.text === 'Math') return node.arguments.every(scalar);
      if (receiver.text === 'Object') return ['keys', 'values', 'entries', 'hasOwn'].includes(name);
      if (receiver.text === 'Array') return name === 'isArray';
      if (receiver.text === 'Number') return node.arguments.every(scalar);
      // (Serializing runs `toJSON` methods, which the program then declares.)
      if (receiver.text === 'JSON') return name === 'stringify' && !declaresToJson();
    }
    if (!settled(receiver)) return false;
    if (scalar(receiver)) return node.arguments.every(scalar);
    if (builtinError(receiver)) return name === 'toString' && !node.arguments.length;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
    const element = (checker.isArrayType(type) || checker.isTupleType(type))
      && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    if (element) {
      // (`join` converts the elements, which runs an object's own `toString`.)
      const primitive = (element.isUnion() ? element.types : [element]).every(part => part.flags
        & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null));
      return called || ['includes', 'indexOf', 'lastIndexOf', 'slice', 'at', 'concat'].includes(name) || primitive && name === 'join';
    }
    return ['Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'WeakMap', 'WeakSet'].includes(type.symbol?.name) && ['get', 'has'].includes(name);
  }

  // A value of a built-in Error type: converting it reads its name and message, and a subclass
  // overriding toString may only read too (src/error-subclasses.mjs).
  function builtinError(node) {
    const type = checker.getTypeAtLocation(node);
    return /^(?:Type|Range|Syntax|Reference|Eval|URI)?Error$/u.test(type.symbol?.name ?? '')
      && Boolean(type.symbol.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile));
  }

  function ofNodeTypes(callee) {
    const named = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression);
    let symbol = named && checker.getSymbolAtLocation(callee);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return Boolean(symbol?.declarations?.length) && symbol.declarations.every(declaration =>
      /\/@types\/node\/(?:fs|path|os|crypto|url)\.d\.ts$/u.test(declaration.getSourceFile().fileName.replaceAll('\\', '/')));
  }

  function settled(node) {
    node = strip(node);
    if (ctx.isPure(node) || ts.isOmittedExpression(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(element => !ts.isSpreadElement(element) && settled(element));
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(property => ts.isShorthandPropertyAssignment(property)
        || ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && settled(property.initializer));
    }
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.every(span => (scalar(span.expression) || builtinError(span.expression)
        || anyTyped(span.expression) && convertsPlainly()) && settled(span.expression));
    }
    if (ts.isConditionalExpression(node)) return [node.condition, node.whenTrue, node.whenFalse].every(settled);
    if (ts.isBinaryExpression(node)) return !ts.isAssignmentOperator(node.operatorToken.kind) && settled(node.left) && settled(node.right);
    if (ts.isPrefixUnaryExpression(node)) {
      return node.operator !== ts.SyntaxKind.PlusPlusToken && node.operator !== ts.SyntaxKind.MinusMinusToken && settled(node.operand);
    }
    if (ts.isTypeOfExpression(node) || ts.isPropertyAccessExpression(node) || ts.isNonNullExpression(node)
        || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return settled(node.expression);
    if (ts.isElementAccessExpression(node)) return settled(node.expression) && settled(node.argumentExpression);
    if (ts.isCallExpression(node) && readingCall(node)) return true;
    // (Node.js's own functions, given text and numbers, know none of the program's objects.)
    if (ts.isCallExpression(node) && ofNodeTypes(strip(node.expression))) {
      return node.arguments.every(argument => !ts.isSpreadElement(argument) && scalar(argument) && settled(argument));
    }
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      if (!ts.isIdentifier(callee)) return false;
      // An Error converts its message only; its options name values.
      if (/^(?:Type|Range|Syntax|Reference|Eval|URI)?Error$/u.test(callee.text) && libraryDeclared(checker.getSymbolAtLocation(callee))) {
        return (node.arguments ?? []).every((argument, index) => settled(argument) && (index > 0 || scalar(argument)));
      }
      const known = SETTLED_CALLS.has(callee.text) ? libraryDeclared(checker.getSymbolAtLocation(callee))
        : ['__tsrUtilFormat', '__tsrUtilInspect'].includes(callee.text);
      // A conversion of an object may call its own `toString` or `valueOf`.
      const primitive = argument => !(checker.getTypeAtLocation(argument).flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
      const converts = ['String', 'Number', 'Boolean', 'BigInt', 'Symbol', 'Date'].includes(callee.text);
      return known && (node.arguments ?? []).every(argument => !ts.isSpreadElement(argument) && settled(argument)
        && (!converts || primitive(argument) || callee.text === 'String' && builtinError(argument)));
    }
    return false;
  }

  // `util.inspect`'s and `console.dir`'s options object: the IR values of the console runtime's
  // `Options` (depth, compact, compact: true, breakLength, sorted, showHidden, maxArrayLength,
  // maxStringLength), Node.js's defaults where a property is missing.
  function inspectOptions(node, locals) {
    const object = strip(node);
    if (!ts.isObjectLiteralExpression(object)) fail(node, 'inspection options must be an object literal');
    const number = text => ({ kind: 'literal', type: 'f64', value: text });
    const bool = value => ({ kind: 'literal', type: 'bool', value: String(value) });
    const options = { depth: number('2'), compact: number('3'), compactAll: bool(false), breakLength: number('80'),
      sorted: bool(false), showHidden: bool(false), maxArrayLength: number('100'), maxStringLength: number('10000') };
    const infinite = { kind: 'nonfinite', value: 'infinity' };
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) {
        fail(property, 'inspection options are properties with plain names');
      }
      const key = property.name.text;
      const value = strip(property.initializer);
      if (!ctx.isPure(value)) fail(value, 'an inspection option must be a literal or a local (its evaluation order is not kept)');
      if (ctx.isUndefined(value)) continue;
      const isNull = value.kind === ts.SyntaxKind.NullKeyword;
      const literal = value.kind === ts.SyntaxKind.TrueKeyword ? true : value.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
      const lowerAs = expected => lower(value, locals, expected, `the ${key} option`);
      switch (key) {
        case 'depth': case 'maxArrayLength': case 'maxStringLength':
          options[key] = isNull ? infinite : lowerAs('f64');
          break;
        case 'breakLength':
          options[key] = lowerAs('f64');
          break;
        case 'compact':
          if (literal === true) options.compactAll = bool(true);
          else if (literal === false) options.compact = number('0');
          else if (checker.getTypeAtLocation(value).flags & ts.TypeFlags.NumberLike) options.compact = lowerAs('f64');
          else fail(value, 'the compact option must be true, false or a number');
          break;
        case 'sorted': case 'showHidden':
          if (!(checker.getTypeAtLocation(value).flags & ts.TypeFlags.BooleanLike)) fail(value, `the ${key} option must be a boolean (a sort function is unsupported)`);
          options[key] = lowerAs('bool');
          break;
        case 'colors': case 'getters': case 'numericSeparator':
          if (literal !== false) fail(value, `the ${key} option is unsupported unless false`);
          break;
        case 'customInspect': case 'showProxy':
          // Compiled objects have no custom inspection or proxies: no effect.
          if (literal === undefined) fail(value, `the ${key} option must be true or false`);
          break;
        default:
          fail(property, `the inspection option ${key} is unsupported`);
      }
    }
    return [options.depth, options.compact, options.compactAll, options.breakLength, options.sorted, options.showHidden,
      options.maxArrayLength, options.maxStringLength];
  }

  // `util.format(...)` and `util.inspect(value, options?)`, which src/node-util.mjs rewrites to
  // calls of the ambient `__tsrUtilFormat` and `__tsrUtilInspect`: the console's formatting, as
  // text.
  function utilFormatCall(node, locals) {
    if (!ts.isIdentifier(node.expression) || !['__tsrUtilFormat', '__tsrUtilInspect'].includes(node.expression.text)) return undefined;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.body
        || !declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) return undefined;
    if (node.expression.text === '__tsrUtilFormat') {
      return host('console.format', consoleArguments([...node.arguments], locals, 'util.format'), 'text');
    }
    const [valueNode, optionsNode] = node.arguments;
    const value = consoleArguments([valueNode], locals, 'util.inspect');
    const options = optionsNode && !ctx.isUndefined(strip(optionsNode)) && inspectOptions(optionsNode, locals);
    hiddenHazard(value[0], options, optionsNode, 'util.inspect');
    return host(options ? 'console.inspect_with' : 'console.inspect', [...value, ...options || []], 'text');
  }

  // `showHidden` lists what compiled code does not have: a class's `length`, `name` and
  // `prototype`.
  function hiddenHazard(arg, options, node, what) {
    if (!options || arg?.kind !== 'inspect') return;
    const hazard = ctx.inspectHazards(arg.shape).hidden;
    const showHidden = options[5];
    if (hazard && !(showHidden.kind === 'literal' && showHidden.value === 'false')) {
      fail(node, `${what} of ${hazard} with the showHidden option is unsupported`);
    }
  }

  // A call of a wrapper `util.deprecate` made, which src/node-util.mjs rewrites to a call of the
  // ambient `__tsrDeprecationWarning(id, hasCode, message, code)` with literals.
  // Also `__tsrUnsupported(message)`, which node-util writes where Node.js would do what
  // compiled code cannot reproduce: a panic with the message.
  function deprecationCall(node, locals) {
    if (!ts.isIdentifier(node.expression) || !['__tsrDeprecationWarning', '__tsrUnsupported', '__tsrCallbackifyReason', '__tsrAbortError', '__tsrDeepCycles', '__tsrSameObject'].includes(node.expression.text)) return undefined;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.body
        || !declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) return undefined;
    if (node.expression.text === '__tsrAbortError') {
      return host('abort.abortError', [lower(node.arguments[0], locals, 'host<abortsignal>', 'the AbortSignal')], 'error');
    }
    if (node.expression.text === '__tsrCallbackifyReason') {
      const arg = strip(node.arguments[0]);
      const local = ts.isIdentifier(arg) && locals.get(checker.getSymbolAtLocation(arg));
      const reason = local?.caught
        ? { kind: 'caughterror', name: local.name }
        : lower(arg, locals, 'error', 'the rejection reason');
      return host('util.callbackifyReason', [reason], 'error');
    }
    // `__tsrSameObject(a, b)` (src/node-util.mjs): `a === b` of two objects. Class instances
    // (and records compiled code shares) have identity; other objects are values in compiled
    // code, never the same object as one reached another way.
    if (node.expression.text === '__tsrSameObject') {
      const [left, right] = node.arguments.map(arg => ctx.expression(arg, locals));
      const shared = type => /^class</u.test(type) || ctx.sharedRecord(type);
      for (const side of [left, right]) {
        if (shared(side.type)) continue;
        // An array, dictionary, Map or Set is a value until the program shares its kind.
        ctx.failShared(node, ctx.shareableKind(side.type),
          'util.isDeepStrictEqual compares these objects by identity (as Node.js does once a comparison has met a cycle); objects of this type have no identity in compiled code');
      }
      return { type: 'bool', ir: { kind: 'binary', op: '===', left: left.ir, right: right.ir } };
    }
    if (node.expression.text === '__tsrDeepCycles') {
      return host('util.deepCycles', [lower(node.arguments[0], locals, 'bool', 'the flag')], 'bool');
    }
    if (node.expression.text === '__tsrUnsupported') {
      return host('util.unsupported', [lower(node.arguments[0], locals, 'text', 'the message')], 'void');
    }
    const [id, hasCode, message, code] = node.arguments;
    return host('util.deprecationWarning', [bits(Number(id.text)), bits(hasCode.kind === ts.SyntaxKind.TrueKeyword ? 1 : 0),
      lower(message, locals, 'text', 'the deprecation message'), lower(code, locals, 'text', 'the deprecation code')], 'void');
  }

  // `new DOMException(message?, name?)`: the error's name and message, or undefined for another
  // expression.
  function domException(node, locals) {
    node = strip(node);
    if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'DOMException'
        || !libraryDeclared(checker.getSymbolAtLocation(node.expression))) return undefined;
    const args = node.arguments ?? [];
    if (args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'DOMException takes a message and a name');
    const nameNode = args[1] && !ctx.isUndefined(strip(args[1])) && strip(args[1]);
    const message = args[0] && !ctx.isUndefined(strip(args[0]))
      ? lower(args[0], locals, 'text', 'the DOMException message') : { kind: 'textliteral', units: [] };
    if (!nameNode) return { name: 'DOMException:Error', message };
    if (ts.isStringLiteralLike(nameNode)) return { name: 'DOMException:' + nameNode.text, message };
    const nameVal = ctx.expression(nameNode, locals);
    if (nameVal.type !== 'text' && nameVal.type !== 'optionaltext') {
      fail(nameNode, 'the DOMException name must be a string');
    }
    const domName = nameVal.type === 'optionaltext'
      ? { kind: 'bytefallback', left: nameVal.ir, right: { kind: 'textliteral', units: [69, 114, 114, 111, 114] } }
      : nameVal.ir;
    return { name: 'DOMException:Error', dom_name: domName, message };
  }

  // Whether an identifier names a host global (`process`, `crypto`) by its declarations.
  const isGlobal = node => ts.isIdentifier(node) && globals.has(node.text) && Boolean(hostValue(node));
  // A browser global (`document`) named on the Node.js target, where it is absent.
  const isAbsentGlobal = node => !ctx.browser && ts.isIdentifier(node) && BROWSER_NAMES.has(node.text)
    && Boolean(hostValue(node));
  const canvas = createCanvas({ checker, fail, strip, lower, host, hostInterface, globalName, literalProperties, ctx });

  // Timer overloads can come from both the default library and Node.js declarations.
  const isGlobalFunction = node => {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    return Boolean(declarations?.length) && declarations.every(decl => isNodeDeclarationFile(decl.getSourceFile())
      || isDefaultLibrary(decl.getSourceFile()));
  };

  return { isAbsentGlobal, processEvents: () => processEvents, storesCallback, coerce: coerceFetch, assignment, bufferUpdate, bufferCopyTarget, numericWindow, bufferBacking, isBlobConstructor: node => globalName(node) === 'Blob', moduleBinding, pathReference, isGlobal, isGlobalFunction, domException, isSignalReason, signalReason, optionalCall, typeofPath, memberTypeof, truthy, valueType, expression, update, statement, randomFillTarget, noTransfer, literalEncoding, decodeSingleByte, copyBuffer, bufferText };
}
