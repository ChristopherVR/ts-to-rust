// Declarations of the Node.js built-in modules the host platform layer provides (see
// docs/language/host-apis.md), added to a program that has no `@types/node`. They declare only
// what compiled code supports, so anything else is a type error.

interface Buffer extends Uint8Array<ArrayBuffer> {
  copy(target: Uint8Array, targetStart?: number, sourceStart?: number, sourceEnd?: number): number;
  write(text: string, offset?: number, length?: number, encoding?: string): number;
  write(text: string, encoding?: string): number;
  write(text: string, offset: number, encoding?: string): number;
  fill(value: number | string | Uint8Array, offset?: number, end?: number, encoding?: string): this;
  fill(value: string, encoding?: string): this;
  fill(value: string, offset: number, encoding?: string): this;
  equals(otherBuffer: Uint8Array): boolean;
  compare(target: Uint8Array, targetStart?: number, targetEnd?: number, sourceStart?: number, sourceEnd?: number): number;
  swap16(): this;
  swap32(): this;
  swap64(): this;
  reverse(): this;
  readUInt8(offset?: number): number;
  writeUInt8(value: number, offset?: number): number;
  readUInt16LE(offset?: number): number;
  writeUInt16LE(value: number, offset?: number): number;
  readUInt16BE(offset?: number): number;
  writeUInt16BE(value: number, offset?: number): number;
  readUInt32LE(offset?: number): number;
  writeUInt32LE(value: number, offset?: number): number;
  readUInt32BE(offset?: number): number;
  writeUInt32BE(value: number, offset?: number): number;
  readUIntLE(offset: number, byteLength: number): number;
  writeUIntLE(value: number, offset: number, byteLength: number): number;
  readUIntBE(offset: number, byteLength: number): number;
  writeUIntBE(value: number, offset: number, byteLength: number): number;
  readUint8(offset?: number): number;
  writeUint8(value: number, offset?: number): number;
  readUint16LE(offset?: number): number;
  writeUint16LE(value: number, offset?: number): number;
  readUint16BE(offset?: number): number;
  writeUint16BE(value: number, offset?: number): number;
  readUint32LE(offset?: number): number;
  writeUint32LE(value: number, offset?: number): number;
  readUint32BE(offset?: number): number;
  writeUint32BE(value: number, offset?: number): number;
  readUintLE(offset: number, byteLength: number): number;
  writeUintLE(value: number, offset: number, byteLength: number): number;
  readUintBE(offset: number, byteLength: number): number;
  writeUintBE(value: number, offset: number, byteLength: number): number;
  readInt8(offset?: number): number;
  writeInt8(value: number, offset?: number): number;
  readInt16LE(offset?: number): number;
  writeInt16LE(value: number, offset?: number): number;
  readInt16BE(offset?: number): number;
  writeInt16BE(value: number, offset?: number): number;
  readInt32LE(offset?: number): number;
  writeInt32LE(value: number, offset?: number): number;
  readInt32BE(offset?: number): number;
  writeInt32BE(value: number, offset?: number): number;
  readIntLE(offset: number, byteLength: number): number;
  writeIntLE(value: number, offset: number, byteLength: number): number;
  readIntBE(offset: number, byteLength: number): number;
  writeIntBE(value: number, offset: number, byteLength: number): number;
  readBigUInt64LE(offset?: number): bigint;
  writeBigUInt64LE(value: bigint, offset?: number): number;
  readBigUInt64BE(offset?: number): bigint;
  writeBigUInt64BE(value: bigint, offset?: number): number;
  readBigUint64LE(offset?: number): bigint;
  writeBigUint64LE(value: bigint, offset?: number): number;
  readBigUint64BE(offset?: number): bigint;
  writeBigUint64BE(value: bigint, offset?: number): number;
  readBigInt64LE(offset?: number): bigint;
  writeBigInt64LE(value: bigint, offset?: number): number;
  readBigInt64BE(offset?: number): bigint;
  writeBigInt64BE(value: bigint, offset?: number): number;
  readFloatLE(offset?: number): number;
  writeFloatLE(value: number, offset?: number): number;
  readFloatBE(offset?: number): number;
  writeFloatBE(value: number, offset?: number): number;
  readDoubleLE(offset?: number): number;
  writeDoubleLE(value: number, offset?: number): number;
  readDoubleBE(offset?: number): number;
  writeDoubleBE(value: number, offset?: number): number;
  indexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number;
  lastIndexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number;
  includes(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): boolean;
  toString(encoding?: string, start?: number, end?: number): string;
  slice(start?: number, end?: number): Buffer;
  subarray(start?: number, end?: number): Buffer;
}
interface BufferConstructor {
  copyBytesFrom(view: ArrayBufferView & ArrayLike<number>, offset?: number, length?: number): Buffer;
  compare(buf1: Uint8Array, buf2: Uint8Array): number;
  new (size: number): Buffer;
  new (input: string | ArrayLike<number>, encoding?: string): Buffer;
  new (input: ArrayBuffer, byteOffset?: number, length?: number): Buffer;
  (size: number): Buffer;
  (input: string | ArrayLike<number>, encoding?: string): Buffer;
  (input: ArrayBuffer, byteOffset?: number, length?: number): Buffer;
  from(input: ArrayBuffer, byteOffset?: number, length?: number): Buffer;
  alloc(size: number, fill?: number | string | Uint8Array, encoding?: string): Buffer;
  concat(list: readonly (Buffer | Uint8Array)[], totalLength?: number): Buffer;
  byteLength(input: string | ArrayBuffer | ArrayBufferView, encoding?: string): number;
  from(input: string | ArrayLike<number>, encoding?: string): Buffer;
  isBuffer(value: unknown): value is Buffer;
  isEncoding(encoding: string): boolean;
}
declare var Buffer: BufferConstructor;
declare module 'buffer' {
  export type Blob = globalThis.Blob;
  export const Blob: typeof globalThis.Blob;
  export type Buffer = globalThis.Buffer;
  export const Buffer: BufferConstructor;
}
declare module 'node:buffer' {
  export { Blob, Buffer } from 'buffer';
}

/** Node.js's `process`: the members compiled code provides. */
interface NodeProcess {
  readonly argv: string[];
  readonly env: { readonly [name: string]: string | undefined };
  cwd(): string;
  readonly platform: 'aix' | 'android' | 'darwin' | 'freebsd' | 'linux' | 'openbsd' | 'sunos' | 'win32';
  readonly arch: string;
  readonly pid: number;
  uptime(): number;
  chdir(directory: string): void;
  readonly hrtime: { bigint(): bigint };
  readonly version: string;
  /** Node.js's `process.versions`, read by name. */
  readonly versions: { readonly [name in 'node' | 'acorn' | 'ada' | 'amaro' | 'ares' | 'brotli' | 'cldr' | 'icu' | 'llhttp'
    | 'merve' | 'modules' | 'napi' | 'nbytes' | 'ncrypto' | 'nghttp2' | 'openssl' | 'simdjson' | 'simdutf' | 'sqlite' | 'tz'
    | 'undici' | 'unicode' | 'uv' | 'uvwasi' | 'v8' | 'zlib' | 'zstd']: string };
  /** The code the process ends with when nothing gives one (`process.exit()`). */
  exitCode: number | undefined;
  exit(code?: number): never;
  getBuiltinModule(id: 'node:fs' | 'fs'): typeof import('node:fs');
  getBuiltinModule(id: 'node:fs/promises' | 'fs/promises'): typeof import('node:fs/promises');
  getBuiltinModule(id: 'node:path' | 'path'): typeof import('node:path');
  getBuiltinModule(id: 'node:path/posix' | 'path/posix'): typeof import('node:path').posix;
  getBuiltinModule(id: 'node:path/win32' | 'path/win32'): typeof import('node:path').win32;
  getBuiltinModule(id: 'node:url' | 'url'): typeof import('node:url');
  getBuiltinModule(id: 'node:os' | 'os'): typeof import('node:os');
  getBuiltinModule(id: 'node:crypto' | 'crypto'): typeof import('node:crypto');
  getBuiltinModule(id: 'node:zlib' | 'zlib'): typeof import('node:zlib');
  getBuiltinModule(id: string): unknown;
  /** Runs the callback when the current job ends, before promise jobs (see docs/language/async.md). */
  nextTick<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, ...args: Args): void;
}
declare var process: NodeProcess;

/** Handles also fit numeric timer slots used by DOM-typed code. */
type NodeImmediateHandle = number & {
  ref: () => NodeImmediateHandle;
  unref: () => NodeImmediateHandle;
  hasRef: () => boolean;
};
type NodeTimeoutHandle = number & {
  ref: () => NodeTimeoutHandle;
  unref: () => NodeTimeoutHandle;
  hasRef: () => boolean;
  refresh: () => NodeTimeoutHandle;
};
/** Runs the callback in the event loop's check phase (see docs/language/async.md). */
declare function setImmediate<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, ...args: Args): NodeImmediateHandle;
declare function clearImmediate(id: number | undefined): void;
/** Give timer callbacks the types of their extra arguments, which the DOM declares as any. */
declare function setTimeout<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, delay?: number, ...args: Args): NodeTimeoutHandle;
declare function setInterval<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, delay?: number, ...args: Args): NodeTimeoutHandle;

declare namespace NodeJS {
  /** Node.js's error of a failed system call (`node:fs`): see docs/language/host-apis.md. */
  interface ErrnoException extends Error {
    errno?: number | undefined;
    code?: string | undefined;
    path?: string | undefined;
    syscall?: string | undefined;
  }
}

declare module 'node:fs' {
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    readonly size: number;
    readonly mtimeMs: number;
    readonly atimeMs: number;
    readonly ctimeMs: number;
    readonly birthtimeMs: number;
  }
  /** The file's bytes. */
  export function readFileSync(path: string | URL): Uint8Array<ArrayBuffer>;
  /** The file's text, decoded as UTF-8 (with U+FFFD for malformed bytes) or Latin-1. */
  export function readFileSync(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1'): string;
  export function readFileSync(path: string | URL, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): string;
  /** Replaces the file's contents: a string is written as UTF-8. */
  export function writeFileSync(path: string | URL, data: string | Uint8Array): void;
  export function appendFileSync(path: string | URL, data: string | Uint8Array): void;
  export function existsSync(path: string | URL): boolean;
  /** The names of a directory's entries. */
  export function readdirSync(path: string | URL): string[];
  export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void;
  export function unlinkSync(path: string | URL): void;
  export function rmSync(path: string | URL, options?: { recursive?: boolean; force?: boolean }): void;
  export function renameSync(oldPath: string | URL, newPath: string | URL): void;
  export function copyFileSync(src: string | URL, dest: string | URL): void;
  export function statSync(path: string | URL): Stats;
  export function lstatSync(path: string | URL): Stats;
  export function realpathSync(path: string | URL): string;
  export function mkdtempSync(prefix: string): string;
  export function rmdirSync(path: string | URL): void;
  export function truncateSync(path: string | URL, len?: number): void;
  export function accessSync(path: string | URL): void;
}

declare module 'fs' {
  export * from 'node:fs';
}

declare module 'node:fs/promises' {
  export function readFile(path: string | URL): Promise<Uint8Array<ArrayBuffer>>;
  export function readFile(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1'): Promise<string>;
  export function readFile(path: string | URL, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): Promise<string>;
  export function writeFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function appendFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function readdir(path: string | URL): Promise<string[]>;
  export function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<void>;
  export function unlink(path: string | URL): Promise<void>;
  export function rm(path: string | URL, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function rename(oldPath: string | URL, newPath: string | URL): Promise<void>;
  export function copyFile(src: string | URL, dest: string | URL): Promise<void>;
  export function stat(path: string | URL): Promise<import('node:fs').Stats>;
  export function lstat(path: string | URL): Promise<import('node:fs').Stats>;
  export function realpath(path: string | URL): Promise<string>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function rmdir(path: string | URL): Promise<void>;
  export function truncate(path: string | URL, len?: number): Promise<void>;
  export function access(path: string | URL): Promise<void>;
}

declare module 'fs/promises' {
  export * from 'node:fs/promises';
}

/** `node:path`: one namespace for the module, its variants and its other names. */
declare namespace TsrNodePath {
  interface ParsedPath {
    root: string;
    dir: string;
    base: string;
    ext: string;
    name: string;
  }
  interface FormatInputPathObject {
    root?: string | undefined;
    dir?: string | undefined;
    base?: string | undefined;
    ext?: string | undefined;
    name?: string | undefined;
  }
  function normalize(path: string): string;
  function join(...paths: string[]): string;
  function resolve(...paths: string[]): string;
  function isAbsolute(path: string): boolean;
  function relative(from: string, to: string): string;
  function dirname(path: string): string;
  function basename(path: string, suffix?: string): string;
  function extname(path: string): string;
  const sep: '\\' | '/';
  const delimiter: ';' | ':';
  function parse(path: string): ParsedPath;
  function format(pathObject: FormatInputPathObject): string;
  function toNamespacedPath(path: string): string;
  export import posix = TsrNodePath;
  export import win32 = TsrNodePath;
}

declare module 'node:path' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'path' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'node:path/posix' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'path/posix' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'node:path/win32' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'path/win32' {
  export import ParsedPath = TsrNodePath.ParsedPath;
  export import FormatInputPathObject = TsrNodePath.FormatInputPathObject;
  export import normalize = TsrNodePath.normalize;
  export import join = TsrNodePath.join;
  export import resolve = TsrNodePath.resolve;
  export import isAbsolute = TsrNodePath.isAbsolute;
  export import relative = TsrNodePath.relative;
  export import dirname = TsrNodePath.dirname;
  export import basename = TsrNodePath.basename;
  export import extname = TsrNodePath.extname;
  export import sep = TsrNodePath.sep;
  export import delimiter = TsrNodePath.delimiter;
  export import parse = TsrNodePath.parse;
  export import format = TsrNodePath.format;
  export import toNamespacedPath = TsrNodePath.toNamespacedPath;
  export import posix = TsrNodePath.posix;
  export import win32 = TsrNodePath.win32;
  export default TsrNodePath;
}

declare module 'node:url' {
  const URL_: typeof globalThis.URL;
  type URL_ = globalThis.URL;
  const URLSearchParams_: typeof globalThis.URLSearchParams;
  type URLSearchParams_ = globalThis.URLSearchParams;
  export { URL_ as URL, URLSearchParams_ as URLSearchParams };
  /** The path of a `file:` URL (POSIX or Windows as the platform is, or as `windows` says). */
  export function fileURLToPath(url: string | URL, options?: { windows?: boolean | undefined }): string;
  /** The `file:` URL of a path (resolved against the working directory). */
  export function pathToFileURL(path: string, options?: { windows?: boolean | undefined }): URL;
}

declare module 'url' {
  export * from 'node:url';
}

declare module 'node:os' {
  export function platform(): 'aix' | 'android' | 'darwin' | 'freebsd' | 'linux' | 'openbsd' | 'sunos' | 'win32';
  export function arch(): string;
  export const EOL: '\r\n' | '\n';
  export function endianness(): 'BE' | 'LE';
  export function type(): string;
  export function tmpdir(): string;
  export function homedir(): string;
  export function availableParallelism(): number;
}

declare module 'os' {
  export * from 'node:os';
}

declare module 'node:crypto' {
  type BinaryLike = string | Uint8Array | DataView;
  type BinaryToTextEncoding = 'base64' | 'base64url' | 'hex' | 'binary';
  type Encoding = BinaryToTextEncoding | 'utf8' | 'utf-8' | 'utf16le' | 'utf-16le' | 'latin1' | 'ascii' | 'ucs2' | 'ucs-2';
  export interface Hash {
    update(data: BinaryLike): Hash;
    update(data: string, inputEncoding: Encoding): Hash;
    digest(): Buffer;
    digest(encoding: Encoding): string;
    copy(): Hash;
  }
  export interface Hmac {
    update(data: BinaryLike): Hmac;
    update(data: string, inputEncoding: Encoding): Hmac;
    digest(): Buffer;
    digest(encoding: Encoding): string;
  }
  export function createHash(algorithm: string): Hash;
  export function createHmac(algorithm: string, key: BinaryLike): Hmac;
  export function hash(algorithm: string, data: BinaryLike, outputEncoding?: BinaryToTextEncoding): string;
  export function hash(algorithm: string, data: BinaryLike, outputEncoding: 'buffer'): Buffer;
  export function randomBytes(size: number): Buffer;
  export function randomBytes(size: number, callback: (error: Error | null, buffer: Buffer) => void): void;
  export function randomUUID(): `${string}-${string}-${string}-${string}-${string}`;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare module 'crypto' {
  export * from 'node:crypto';
}

declare module 'node:zlib' {
  type InputType = string | Uint8Array | DataView;
  export function inflateSync(buffer: InputType): Buffer;
  export function inflateRawSync(buffer: InputType): Buffer;
  export function gunzipSync(buffer: InputType): Buffer;
  export function unzipSync(buffer: InputType): Buffer;
  export function brotliDecompressSync(buffer: InputType): Buffer;
  type CompressCallback = (error: Error | null, result: Buffer) => void;
  export function inflate(buffer: InputType, callback: CompressCallback): void;
  export function inflateRaw(buffer: InputType, callback: CompressCallback): void;
  export function gunzip(buffer: InputType, callback: CompressCallback): void;
  export function unzip(buffer: InputType, callback: CompressCallback): void;
  export function brotliDecompress(buffer: InputType, callback: CompressCallback): void;
  export function crc32(data: string | Uint8Array, value?: number): number;
}

declare module 'zlib' {
  export * from 'node:zlib';
}

interface ImportMeta {
  /** The directory of the module's source file. */
  readonly dirname: string;
  /** The path of the module's source file. */
  readonly filename: string;
  /** Whether Node.js started the program with this module (false in every module but the entry). */
  readonly main: boolean;
}

/** CommonJS (`.cts`): the directory and the path of the module's source file. */
declare var __dirname: string;
declare var __filename: string;

interface RegExpConstructor {
  escape(str: string): string;
}

interface ErrorConstructor {
  isError(arg: unknown): arg is Error;
}
