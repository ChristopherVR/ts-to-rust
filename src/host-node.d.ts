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

/** `process.stdout` and `process.stderr`: the members compiled code provides. */
interface NodeStdioStream {
  write(chunk: string | Uint8Array, callback?: (error: Error | null) => void): boolean;
  write(chunk: string, encoding?: 'utf8' | 'utf-8', callback?: (error: Error | null) => void): boolean;
  readonly isTTY: boolean | undefined;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
}

/** Node.js's `process`: the members compiled code provides. */
interface NodeProcess {
  readonly stdout: NodeStdioStream;
  readonly stderr: NodeStdioStream;
  readonly stdin: import('node:stream').NodeStdinStream;
  readonly argv: string[];
  readonly env: { readonly [name: string]: string | undefined };
  cwd(): string;
  readonly platform: 'aix' | 'android' | 'darwin' | 'freebsd' | 'linux' | 'openbsd' | 'sunos' | 'win32';
  readonly arch: string;
  readonly pid: number;
  readonly ppid: number;
  /** See docs/language/host-apis.md#process-information. */
  title: string;
  readonly execPath: string;
  readonly argv0: string;
  memoryUsage: { (): NodeJS.MemoryUsage; rss(): number };
  cpuUsage(previousValue?: NodeJS.CpuUsage): NodeJS.CpuUsage;
  resourceUsage(): NodeJS.ResourceUsage;
  emitWarning(warning: string | Error, options?: { type?: string; code?: string; detail?: string }): void;
  emitWarning(warning: string, type?: string, code?: string): void;
  uptime(): number;
  chdir(directory: string): void;
  readonly hrtime: { (time?: [number, number]): [number, number]; bigint(): bigint };
  readonly version: string;
  /** Node.js's `process.versions`, read by name or enumerated. */
  readonly versions: { readonly [name in 'node' | 'acorn' | 'ada' | 'amaro' | 'ares' | 'brotli' | 'cldr' | 'icu' | 'llhttp'
    | 'merve' | 'modules' | 'napi' | 'nbytes' | 'ncrypto' | 'nghttp2' | 'openssl' | 'simdjson' | 'simdutf' | 'sqlite' | 'tz'
    | 'undici' | 'unicode' | 'uv' | 'uvwasi' | 'v8' | 'zlib' | 'zstd']: string } & { readonly [key: string]: string | undefined };
  /** The code the process ends with when nothing gives one (`process.exit()`). */
  exitCode: number | undefined;
  exit(code?: number): never;
  on(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  once(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  addListener(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  prependListener(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  prependOnceListener(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  off(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  removeListener(event: 'exit' | 'beforeExit', listener: (code: number) => void): this;
  on(event: 'uncaughtException', listener: (error: Error, origin: 'uncaughtException' | 'unhandledRejection') => void): this;
  once(event: 'uncaughtException', listener: (error: Error, origin: 'uncaughtException' | 'unhandledRejection') => void): this;
  addListener(event: 'uncaughtException', listener: (error: Error, origin: 'uncaughtException' | 'unhandledRejection') => void): this;
  prependListener(event: 'uncaughtException', listener: (error: Error, origin: 'uncaughtException' | 'unhandledRejection') => void): this;
  prependOnceListener(event: 'uncaughtException', listener: (error: Error, origin: 'uncaughtException' | 'unhandledRejection') => void): this;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): this;
  once(event: 'unhandledRejection', listener: (reason: unknown) => void): this;
  addListener(event: 'unhandledRejection', listener: (reason: unknown) => void): this;
  prependListener(event: 'unhandledRejection', listener: (reason: unknown) => void): this;
  prependOnceListener(event: 'unhandledRejection', listener: (reason: unknown) => void): this;
  on(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  once(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  addListener(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  prependListener(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  prependOnceListener(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  off(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
  removeListener(event: NodeListenedSignal, listener: (signal: NodeJS.Signals, number: number) => void): this;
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

/** The signals compiled code listens for. */
type NodeListenedSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGBREAK' | 'SIGQUIT' | 'SIGUSR1' | 'SIGUSR2' | 'SIGWINCH'
  | 'SIGPIPE' | 'SIGABRT' | 'SIGALRM' | 'SIGCHLD' | 'SIGCONT' | 'SIGTSTP' | 'SIGTTIN' | 'SIGTTOU';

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
/** `util.promisify(setTimeout)` and `util.promisify(setImmediate)`: the value after the delay. */
declare namespace setTimeout {
  const __promisify__: <T = void>(delay?: number, value?: T) => Promise<T>;
}
declare namespace setImmediate {
  const __promisify__: <T = void>(value?: T) => Promise<T>;
}

/** The encodings `Buffer` and streams name. */
type BufferEncoding =
  | 'ascii' | 'utf8' | 'utf-8' | 'utf16le' | 'utf-16le' | 'ucs2' | 'ucs-2'
  | 'base64' | 'base64url' | 'latin1' | 'binary' | 'hex';

declare namespace NodeJS {
  type Signals = 'SIGABRT' | 'SIGALRM' | 'SIGBUS' | 'SIGCHLD' | 'SIGCONT' | 'SIGFPE' | 'SIGHUP' | 'SIGILL' | 'SIGINT'
    | 'SIGIO' | 'SIGIOT' | 'SIGKILL' | 'SIGPIPE' | 'SIGPOLL' | 'SIGPROF' | 'SIGPWR' | 'SIGQUIT' | 'SIGSEGV' | 'SIGSTKFLT'
    | 'SIGSTOP' | 'SIGSYS' | 'SIGTERM' | 'SIGTRAP' | 'SIGTSTP' | 'SIGTTIN' | 'SIGTTOU' | 'SIGUNUSED' | 'SIGURG' | 'SIGUSR1'
    | 'SIGUSR2' | 'SIGVTALRM' | 'SIGWINCH' | 'SIGXCPU' | 'SIGXFSZ' | 'SIGBREAK' | 'SIGLOST' | 'SIGINFO';
  /** `setTimeout` and `setInterval`'s handle, and `setImmediate`'s. */
  type Timeout = NodeTimeoutHandle;
  interface MemoryUsage {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  }
  interface CpuUsage {
    user: number;
    system: number;
  }
  interface ResourceUsage {
    userCPUTime: number;
    systemCPUTime: number;
    maxRSS: number;
    sharedMemorySize: number;
    unsharedDataSize: number;
    unsharedStackSize: number;
    minorPageFault: number;
    majorPageFault: number;
    swappedOut: number;
    fsRead: number;
    fsWrite: number;
    ipcSent: number;
    ipcReceived: number;
    signalsCount: number;
    voluntaryContextSwitches: number;
    involuntaryContextSwitches: number;
  }
  type Immediate = NodeImmediateHandle;
  /** Node.js's error of a failed system call (`node:fs`): see docs/language/host-apis.md. */
  interface ErrnoException extends Error {
    errno?: number | undefined;
    code?: string | undefined;
    path?: string | undefined;
    syscall?: string | undefined;
  }
}

declare module 'node:readline' {
  export interface Interface {
    on(event: 'line', listener: (line: string) => void): this;
    on(event: 'close', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    once(event: 'line', listener: (line: string) => void): this;
    once(event: 'close', listener: () => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'line', listener: (line: string) => void): this;
    addListener(event: 'close', listener: () => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    question(query: string, callback: (answer: string) => void): void;
    prompt(preserveCursor?: boolean): void;
    setPrompt(prompt: string): void;
    getPrompt(): string;
    pause(): this;
    resume(): this;
    close(): void;
    [Symbol.asyncIterator](): AsyncIterableIterator<string>;
  }
  export function createInterface(options: ReadLineOptions<Buffer>): Interface;
  export function createInterface(options: ReadLineOptions<string>): Interface;
  export interface ReadLineOptions<T = any> {
    input: import('node:stream').Readable<T>;
    output?: NodeStdioStream;
    prompt?: string;
    crlfDelay?: number;
    terminal?: boolean;
  }
}
declare module 'node:readline/promises' {
  export interface Interface {
    on(event: 'line', listener: (line: string) => void): this;
    on(event: 'close', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    once(event: 'line', listener: (line: string) => void): this;
    once(event: 'close', listener: () => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'line', listener: (line: string) => void): this;
    addListener(event: 'close', listener: () => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    question(query: string): Promise<string>;
    prompt(preserveCursor?: boolean): void;
    setPrompt(prompt: string): void;
    getPrompt(): string;
    pause(): this;
    resume(): this;
    close(): void;
    [Symbol.asyncIterator](): AsyncIterableIterator<string>;
  }
  export function createInterface(options: import('node:readline').ReadLineOptions<Buffer>): Interface;
  export function createInterface(options: import('node:readline').ReadLineOptions<string>): Interface;
}
declare module 'readline/promises' {
  export * from 'node:readline/promises';
}
declare module 'readline' {
  export * from 'node:readline';
}

declare module 'node:fs' {
  interface ReadStreamOptions {
    flags?: string;
    start?: number;
    end?: number;
    highWaterMark?: number;
  }
  export function createReadStream(path: string, encoding: 'utf8' | 'utf-8'): import('node:stream').Readable<string>;
  export function createReadStream(path: string, options: ReadStreamOptions & { encoding: 'utf8' | 'utf-8' }): import('node:stream').Readable<string>;
  export function createReadStream(path: string, options?: ReadStreamOptions): import('node:stream').Readable<Buffer>;
  export function createWriteStream(path: string, options?: 'utf8' | 'utf-8' | { flags?: string; encoding?: 'utf8' | 'utf-8'; start?: number; highWaterMark?: number }): import('node:stream').Writable<Buffer>;
  export type ReadStream = import('node:stream').Readable<Buffer>;
  export type WriteStream = import('node:stream').Writable<Buffer>;
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    readonly size: number;
    readonly mtimeMs: number;
    readonly atimeMs: number;
    readonly ctimeMs: number;
    readonly birthtimeMs: number;
    readonly mtime: Date;
    readonly atime: Date;
    readonly ctime: Date;
    readonly birthtime: Date;
  }
  export interface Dirent {
    readonly name: string;
    readonly parentPath: string;
    readonly path: string;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }
  /** All of standard input, the descriptor 0. */
  export function readFileSync(path: 0): Buffer;
  /** The file's bytes. */
  export function readFileSync(path: string | URL): Uint8Array<ArrayBuffer>;
  /** The file's text, decoded as UTF-8 (with U+FFFD for malformed bytes) or Latin-1. */
  export function readFileSync(path: string | URL | 0, encoding: 'utf8' | 'utf-8' | 'latin1'): string;
  export function readFileSync(path: string | URL | 0, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): string;
  /** Replaces the file's contents: a string is written as UTF-8. */
  export function writeFileSync(path: string | URL, data: string | Uint8Array): void;
  export function appendFileSync(path: string | URL, data: string | Uint8Array): void;
  export function existsSync(path: string | URL): boolean;
  /** The names of a directory's entries, or `Dirent` objects when `withFileTypes: true`. */
  export function readdirSync(path: string | URL, options?: { withFileTypes?: false; recursive?: boolean }): string[];
  export function readdirSync(path: string | URL, options: { withFileTypes: true; recursive?: boolean }): Dirent[];
  export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void;
  export function unlinkSync(path: string | URL): void;
  export function rmSync(path: string | URL, options?: { recursive?: boolean; force?: boolean }): void;
  export function renameSync(oldPath: string | URL, newPath: string | URL): void;
  export function copyFileSync(src: string | URL, dest: string | URL): void;
  export function cpSync(src: string | URL, dest: string | URL, options?: { recursive?: boolean; force?: boolean; errorOnExist?: boolean }): void;
  export function statSync(path: string | URL, options?: { throwIfNoEntry?: true }): Stats;
  export function statSync(path: string | URL, options: { throwIfNoEntry: false }): Stats | undefined;
  export function lstatSync(path: string | URL, options?: { throwIfNoEntry?: true }): Stats;
  export function lstatSync(path: string | URL, options: { throwIfNoEntry: false }): Stats | undefined;
  export function realpathSync(path: string | URL): string;
  export function linkSync(existingPath: string | URL, newPath: string | URL): void;
  export function symlinkSync(target: string | URL, path: string | URL, type?: 'dir' | 'file' | 'junction'): void;
  export function readlinkSync(path: string | URL): string;
  export function chmodSync(path: string | URL, mode: number): void;
  export function utimesSync(path: string | URL, atime: number | Date, mtime: number | Date): void;
  export function mkdtempSync(prefix: string): string;
  export function rmdirSync(path: string | URL): void;
  export function truncateSync(path: string | URL, len?: number): void;
  export function accessSync(path: string | URL): void;
  // The callback forms, for `util.promisify` (which gives node:fs/promises's function); called
  // directly, they fail at conversion.
  type Callback<T> = (error: Error | null, result: T) => void;
  type VoidCallback = (error: Error | null) => void;
  type Promises = typeof import('node:fs/promises');
  export const promises: Promises;
  export function readFile(path: string | URL, callback: Callback<Uint8Array<ArrayBuffer>>): void;
  export function readFile(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1', callback: Callback<string>): void;
  export namespace readFile { const __promisify__: Promises['readFile']; }
  export function writeFile(path: string | URL, data: string | Uint8Array, callback: VoidCallback): void;
  export namespace writeFile { const __promisify__: Promises['writeFile']; }
  export function appendFile(path: string | URL, data: string | Uint8Array, callback: VoidCallback): void;
  export namespace appendFile { const __promisify__: Promises['appendFile']; }
  export function readdir(path: string | URL, callback: Callback<string[]>): void;
  export namespace readdir { const __promisify__: Promises['readdir']; }
  export function mkdir(path: string | URL, options: { recursive?: boolean }, callback: VoidCallback): void;
  export namespace mkdir { const __promisify__: Promises['mkdir']; }
  export function unlink(path: string | URL, callback: VoidCallback): void;
  export namespace unlink { const __promisify__: Promises['unlink']; }
  export function rm(path: string | URL, options: { recursive?: boolean; force?: boolean }, callback: VoidCallback): void;
  export namespace rm { const __promisify__: Promises['rm']; }
  export function rename(oldPath: string | URL, newPath: string | URL, callback: VoidCallback): void;
  export namespace rename { const __promisify__: Promises['rename']; }
  export function copyFile(src: string | URL, dest: string | URL, callback: VoidCallback): void;
  export namespace copyFile { const __promisify__: Promises['copyFile']; }
  export function stat(path: string | URL, callback: Callback<Stats>): void;
  export namespace stat { const __promisify__: Promises['stat']; }
  export function lstat(path: string | URL, callback: Callback<Stats>): void;
  export namespace lstat { const __promisify__: Promises['lstat']; }
  export function realpath(path: string | URL, callback: Callback<string>): void;
  export namespace realpath { const __promisify__: Promises['realpath']; }
  export function mkdtemp(prefix: string, callback: Callback<string>): void;
  export namespace mkdtemp { const __promisify__: Promises['mkdtemp']; }
  export function rmdir(path: string | URL, callback: VoidCallback): void;
  export namespace rmdir { const __promisify__: Promises['rmdir']; }
  export function truncate(path: string | URL, len: number, callback: VoidCallback): void;
  export namespace truncate { const __promisify__: Promises['truncate']; }
  export function access(path: string | URL, callback: VoidCallback): void;
  export namespace access { const __promisify__: Promises['access']; }
}

declare module 'fs' {
  export * from 'node:fs';
}

declare module 'node:process' {
  export default process;
  // `stdin`, `stdout` and `stderr` are compiled from named imports too; the compiler asks for
  // the default import instead of the others.
  export const stdin: typeof process.stdin;
  export const stdout: typeof process.stdout;
  export const stderr: typeof process.stderr;
  export const argv: typeof process.argv;
  export const env: typeof process.env;
  export const cwd: typeof process.cwd;
  export const exit: typeof process.exit;
  export const platform: typeof process.platform;
  export const arch: typeof process.arch;
  export const pid: typeof process.pid;
  export const ppid: typeof process.ppid;
  export const version: typeof process.version;
  export const versions: typeof process.versions;
  export const execPath: typeof process.execPath;
  export const argv0: typeof process.argv0;
  export const chdir: typeof process.chdir;
  export const uptime: typeof process.uptime;
  export const hrtime: typeof process.hrtime;
  export const memoryUsage: typeof process.memoryUsage;
  export const cpuUsage: typeof process.cpuUsage;
  export const resourceUsage: typeof process.resourceUsage;
  export const emitWarning: typeof process.emitWarning;
  export const nextTick: typeof process.nextTick;
}

declare module 'process' {
  export default process;
  // `stdin`, `stdout` and `stderr` are compiled from named imports too; the compiler asks for
  // the default import instead of the others.
  export const stdin: typeof process.stdin;
  export const stdout: typeof process.stdout;
  export const stderr: typeof process.stderr;
  export const argv: typeof process.argv;
  export const env: typeof process.env;
  export const cwd: typeof process.cwd;
  export const exit: typeof process.exit;
  export const platform: typeof process.platform;
  export const arch: typeof process.arch;
  export const pid: typeof process.pid;
  export const ppid: typeof process.ppid;
  export const version: typeof process.version;
  export const versions: typeof process.versions;
  export const execPath: typeof process.execPath;
  export const argv0: typeof process.argv0;
  export const chdir: typeof process.chdir;
  export const uptime: typeof process.uptime;
  export const hrtime: typeof process.hrtime;
  export const memoryUsage: typeof process.memoryUsage;
  export const cpuUsage: typeof process.cpuUsage;
  export const resourceUsage: typeof process.resourceUsage;
  export const emitWarning: typeof process.emitWarning;
  export const nextTick: typeof process.nextTick;
}

declare module 'node:fs/promises' {
  export function readFile(path: string | URL): Promise<Uint8Array<ArrayBuffer>>;
  export function readFile(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1'): Promise<string>;
  export function readFile(path: string | URL, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): Promise<string>;
  export function writeFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function appendFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function readdir(path: string | URL, options?: { withFileTypes?: false; recursive?: boolean }): Promise<string[]>;
  export function readdir(path: string | URL, options: { withFileTypes: true; recursive?: boolean }): Promise<import('node:fs').Dirent[]>;
  export function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<void>;
  export function unlink(path: string | URL): Promise<void>;
  export function rm(path: string | URL, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function rename(oldPath: string | URL, newPath: string | URL): Promise<void>;
  export function copyFile(src: string | URL, dest: string | URL): Promise<void>;
  export function cp(src: string | URL, dest: string | URL, options?: { recursive?: boolean; force?: boolean; errorOnExist?: boolean }): Promise<void>;
  export function stat(path: string | URL): Promise<import('node:fs').Stats>;
  export function lstat(path: string | URL): Promise<import('node:fs').Stats>;
  export function realpath(path: string | URL): Promise<string>;
  export function link(existingPath: string | URL, newPath: string | URL): Promise<void>;
  export function symlink(target: string | URL, path: string | URL, type?: 'dir' | 'file' | 'junction'): Promise<void>;
  export function readlink(path: string | URL): Promise<string>;
  export function chmod(path: string | URL, mode: number): Promise<void>;
  export function utimes(path: string | URL, atime: number | Date, mtime: number | Date): Promise<void>;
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
  export const devNull: '\\\\.\\nul' | '/dev/null';
  export function endianness(): 'BE' | 'LE';
  export function type(): string;
  export function tmpdir(): string;
  export function homedir(): string;
  export function availableParallelism(): number;
  export function machine(): string;
}

declare module 'os' {
  export * from 'node:os';
}

declare module 'node:child_process' {
  export interface SpawnSyncOptions {
    cwd?: string;
    input?: string | Uint8Array;
    encoding?: 'utf8' | 'utf-8' | 'latin1' | 'ascii' | 'buffer';
  }
  export interface SpawnSyncReturns<T> {
    readonly pid: number;
    readonly stdout: T;
    readonly stderr: T;
    readonly status: number | null;
    readonly error?: Error;
  }
  export function spawnSync(command: string, args?: readonly string[]): SpawnSyncReturns<Buffer>;
  export function spawnSync(command: string, args: readonly string[] | undefined, options: SpawnSyncOptions & { encoding: 'utf8' | 'utf-8' | 'latin1' | 'ascii' }): SpawnSyncReturns<string>;
  export function spawnSync(command: string, args?: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<Buffer>;
  export function execFileSync(file: string, args?: readonly string[]): Buffer;
  export function execFileSync(file: string, args: readonly string[] | undefined, options: SpawnSyncOptions & { encoding: 'utf8' | 'utf-8' | 'latin1' | 'ascii' }): string;
  export function execFileSync(file: string, args?: readonly string[], options?: SpawnSyncOptions): Buffer;
}

declare module 'child_process' {
  export * from 'node:child_process';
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
  export function randomInt(max: number): number;
  export function randomInt(min: number, max: number): number;
  export function randomFillSync(buffer: Buffer, offset?: number, size?: number): Buffer;
  export function randomUUID(): `${string}-${string}-${string}-${string}-${string}`;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  export function pbkdf2Sync(password: BinaryLike, salt: BinaryLike, iterations: number, keylen: number, digest: string): Buffer;
  export function hkdfSync(digest: string, ikm: BinaryLike, salt: BinaryLike, info: BinaryLike, keylen: number): ArrayBuffer;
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
  export function crc32(data: InputType, value?: number): number;
  /** The options of a compression (literals or `constants`, see docs/language/host-apis.md). */
  interface ZlibOptions {
    level?: number;
    windowBits?: number;
    memLevel?: number;
    strategy?: number;
  }
  export function deflateSync(buffer: InputType, options?: ZlibOptions): Buffer;
  export function deflateRawSync(buffer: InputType, options?: ZlibOptions): Buffer;
  export function gzipSync(buffer: InputType, options?: ZlibOptions): Buffer;
  export function deflate(buffer: InputType, callback: CompressCallback): void;
  export function deflate(buffer: InputType, options: ZlibOptions, callback: CompressCallback): void;
  export namespace deflate { function __promisify__(buffer: InputType, options?: ZlibOptions): Promise<Buffer>; }
  export function deflateRaw(buffer: InputType, callback: CompressCallback): void;
  export function deflateRaw(buffer: InputType, options: ZlibOptions, callback: CompressCallback): void;
  export namespace deflateRaw { function __promisify__(buffer: InputType, options?: ZlibOptions): Promise<Buffer>; }
  export function gzip(buffer: InputType, callback: CompressCallback): void;
  export function gzip(buffer: InputType, options: ZlibOptions, callback: CompressCallback): void;
  export namespace gzip { function __promisify__(buffer: InputType, options?: ZlibOptions): Promise<Buffer>; }
  /** The options of a Brotli compression: its parameters, keyed by `constants.BROTLI_PARAM_*`. */
  interface BrotliOptions {
    params?: { [key: number]: boolean | number };
  }
  export function brotliCompressSync(buffer: InputType, options?: BrotliOptions): Buffer;
  export function brotliCompress(buffer: InputType, callback: CompressCallback): void;
  export function brotliCompress(buffer: InputType, options: BrotliOptions, callback: CompressCallback): void;
  /** The options of Zstandard: its parameters, keyed by `constants.ZSTD_c_*` or `constants.ZSTD_d_*`. */
  interface ZstdOptions {
    params?: { [key: number]: boolean | number };
    pledgedSrcSize?: number;
  }
  export function zstdCompressSync(buffer: InputType, options?: ZstdOptions): Buffer;
  export function zstdCompress(buffer: InputType, callback: CompressCallback): void;
  export function zstdCompress(buffer: InputType, options: ZstdOptions, callback: CompressCallback): void;
  export function zstdDecompressSync(buffer: InputType, options?: ZstdOptions): Buffer;
  export function zstdDecompress(buffer: InputType, callback: CompressCallback): void;
  export function zstdDecompress(buffer: InputType, options: ZstdOptions, callback: CompressCallback): void;
  export namespace brotliCompress { function __promisify__(buffer: InputType, options?: BrotliOptions): Promise<Buffer>; }
  export namespace zstdCompress { function __promisify__(buffer: InputType, options?: ZstdOptions): Promise<Buffer>; }
  export namespace zstdDecompress { function __promisify__(buffer: InputType, options?: ZstdOptions): Promise<Buffer>; }
  /** A stream of the classes below (see docs/language/host-apis.md#nodezlib). */
  export interface ZlibStream {
    write(chunk: string | Uint8Array, callback?: (error: Error | null) => void): boolean;
    end(callback?: (error: Error | null) => void): this;
    // `end(resolve)`, as @types/node declares it.
    end(callback: () => void): this;
    end(chunk: string | Uint8Array | null, callback?: (error: Error | null) => void): this;
    end(chunk: string | Uint8Array | null, callback: () => void): this;
    on(event: 'data', listener: (chunk: Buffer) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'end' | 'finish' | 'close' | 'drain' | 'pause' | 'resume', listener: () => void): this;
    once(event: 'data', listener: (chunk: Buffer) => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'end' | 'finish' | 'close' | 'drain' | 'pause' | 'resume', listener: () => void): this;
    addListener(event: 'data', listener: (chunk: Buffer) => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'end' | 'finish' | 'close' | 'drain' | 'pause' | 'resume', listener: () => void): this;
    pipe<T extends import('node:stream').WritableSide<Buffer>>(destination: T, options?: { end?: boolean }): T;
    unpipe(): this;
    pause(): this;
    resume(): this;
    isPaused(): boolean;
    destroy(error?: Error): this;
    close(callback?: (error: Error | undefined) => void): void;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly readable: boolean;
    readonly writable: boolean;
    readonly readableEnded: boolean;
    readonly readableFlowing: boolean | null;
    readonly readableLength: number;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    readonly writableLength: number;
    readonly writableNeedDrain: boolean;
    readonly bytesWritten: number;
  }
  export interface Gzip extends ZlibStream {}
  export interface Gunzip extends ZlibStream {}
  export interface Deflate extends ZlibStream {}
  export interface Inflate extends ZlibStream {}
  export interface DeflateRaw extends ZlibStream {}
  export interface InflateRaw extends ZlibStream {}
  export interface Unzip extends ZlibStream {}
  export interface BrotliCompress extends ZlibStream {}
  export interface BrotliDecompress extends ZlibStream {}
  export interface ZstdCompress extends ZlibStream {}
  export interface ZstdDecompress extends ZlibStream {}
  export function createGzip(options?: ZlibOptions): Gzip;
  export function createGunzip(): Gunzip;
  export function createDeflate(options?: ZlibOptions): Deflate;
  export function createInflate(): Inflate;
  export function createDeflateRaw(options?: ZlibOptions): DeflateRaw;
  export function createInflateRaw(): InflateRaw;
  export function createUnzip(): Unzip;
  export function createBrotliCompress(options?: BrotliOptions): BrotliCompress;
  export function createBrotliDecompress(): BrotliDecompress;
  export function createZstdCompress(options?: ZstdOptions): ZstdCompress;
  export function createZstdDecompress(options?: ZstdOptions): ZstdDecompress;
  export namespace constants {
    const Z_NO_COMPRESSION: number;
    const Z_BEST_SPEED: number;
    const Z_BEST_COMPRESSION: number;
    const Z_DEFAULT_COMPRESSION: number;
    const Z_FILTERED: number;
    const Z_HUFFMAN_ONLY: number;
    const Z_RLE: number;
    const Z_FIXED: number;
    const Z_DEFAULT_STRATEGY: number;
    const Z_MIN_WINDOWBITS: number;
    const Z_MAX_WINDOWBITS: number;
    const Z_DEFAULT_WINDOWBITS: number;
    const Z_MIN_MEMLEVEL: number;
    const Z_MAX_MEMLEVEL: number;
    const Z_DEFAULT_MEMLEVEL: number;
    const Z_MIN_LEVEL: number;
    const Z_MAX_LEVEL: number;
    const Z_DEFAULT_LEVEL: number;
    const BROTLI_OPERATION_PROCESS: number;
    const BROTLI_OPERATION_FLUSH: number;
    const BROTLI_OPERATION_FINISH: number;
    const BROTLI_OPERATION_EMIT_METADATA: number;
    const BROTLI_PARAM_MODE: number;
    const BROTLI_MODE_GENERIC: number;
    const BROTLI_MODE_TEXT: number;
    const BROTLI_MODE_FONT: number;
    const BROTLI_DEFAULT_MODE: number;
    const BROTLI_PARAM_QUALITY: number;
    const BROTLI_MIN_QUALITY: number;
    const BROTLI_MAX_QUALITY: number;
    const BROTLI_DEFAULT_QUALITY: number;
    const BROTLI_PARAM_LGWIN: number;
    const BROTLI_MIN_WINDOW_BITS: number;
    const BROTLI_MAX_WINDOW_BITS: number;
    const BROTLI_LARGE_MAX_WINDOW_BITS: number;
    const BROTLI_DEFAULT_WINDOW: number;
    const BROTLI_PARAM_LGBLOCK: number;
    const BROTLI_MIN_INPUT_BLOCK_BITS: number;
    const BROTLI_MAX_INPUT_BLOCK_BITS: number;
    const BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: number;
    const BROTLI_PARAM_SIZE_HINT: number;
    const BROTLI_PARAM_LARGE_WINDOW: number;
    const BROTLI_PARAM_NPOSTFIX: number;
    const BROTLI_PARAM_NDIRECT: number;
    const ZSTD_e_continue: number;
    const ZSTD_e_flush: number;
    const ZSTD_e_end: number;
    const ZSTD_fast: number;
    const ZSTD_dfast: number;
    const ZSTD_greedy: number;
    const ZSTD_lazy: number;
    const ZSTD_lazy2: number;
    const ZSTD_btlazy2: number;
    const ZSTD_btopt: number;
    const ZSTD_btultra: number;
    const ZSTD_btultra2: number;
    const ZSTD_c_compressionLevel: number;
    const ZSTD_c_windowLog: number;
    const ZSTD_c_hashLog: number;
    const ZSTD_c_chainLog: number;
    const ZSTD_c_searchLog: number;
    const ZSTD_c_minMatch: number;
    const ZSTD_c_targetLength: number;
    const ZSTD_c_strategy: number;
    const ZSTD_c_enableLongDistanceMatching: number;
    const ZSTD_c_ldmHashLog: number;
    const ZSTD_c_ldmMinMatch: number;
    const ZSTD_c_ldmBucketSizeLog: number;
    const ZSTD_c_ldmHashRateLog: number;
    const ZSTD_c_contentSizeFlag: number;
    const ZSTD_c_checksumFlag: number;
    const ZSTD_c_dictIDFlag: number;
    const ZSTD_c_nbWorkers: number;
    const ZSTD_c_jobSize: number;
    const ZSTD_c_overlapLog: number;
    const ZSTD_d_windowLogMax: number;
    const ZSTD_CLEVEL_DEFAULT: number;
  }
}

declare module 'zlib' {
  export * from 'node:zlib';
}

declare module 'node:stream' {
  import type { ZlibStream } from 'node:zlib';
  // The streams the program builds (see docs/language/host-apis.md#node-js-streams-nodestream).
  // Their chunk type is the class's type argument: Buffer (the default) is byte mode, where
  // strings and Uint8Arrays written or pushed become Buffers; any other type needs
  // `objectMode: true` (or `readableObjectMode`, `writableObjectMode`).
  /** A chunk given to a side whose chunks are `T`: in byte mode, a string or bytes too. */
  export type StreamChunk<T> = 0 extends (1 & T) ? any : [T] extends [Buffer] ? string | Uint8Array : T;
  /** The callback of `_write`, `_final`, `_destroy` and `_construct`. */
  export type StreamCallback = (error?: Error | null) => void;
  /**
   * The callback of `_transform` and `_flush`: an error, or a chunk to push. (Named without a
   * type argument, as with `@types/node`, it takes the stream's chunks.)
   */
  export type TransformCallback<T = any> = (error?: Error | null, data?: StreamChunk<T> | null) => void;
  /** What can be piped to with chunks of type `T`. */
  export interface WritableSide<T> {
    write(chunk: StreamChunk<T>, callback?: (error: Error | null) => void): boolean;
  }
  type AnyStream = Readable<any> | Writable<any> | ZlibStream | NodeStdioStream;
  interface StreamOptions {
    highWaterMark?: number;
    objectMode?: boolean;
    emitClose?: boolean;
    autoDestroy?: boolean;
  }
  export interface ReadableOptions<T = Buffer> extends StreamOptions {
    read?(this: Readable<T>, size: number): void;
    destroy?(this: Readable<T>, error: Error | null, callback: StreamCallback): void;
    construct?(this: Readable<T>, callback: StreamCallback): void;
  }
  export interface WritableOptions<T = Buffer> extends StreamOptions {
    decodeStrings?: boolean;
    write?(this: Writable<T>, chunk: T, encoding: string, callback: StreamCallback): void;
    final?(this: Writable<T>, callback: StreamCallback): void;
    destroy?(this: Writable<T>, error: Error | null, callback: StreamCallback): void;
    construct?(this: Writable<T>, callback: StreamCallback): void;
  }
  interface DuplexSideOptions extends StreamOptions {
    readableObjectMode?: boolean;
    writableObjectMode?: boolean;
    readableHighWaterMark?: number;
    writableHighWaterMark?: number;
    allowHalfOpen?: boolean;
    readable?: boolean;
    writable?: boolean;
    decodeStrings?: boolean;
  }
  export interface DuplexOptions<R = Buffer, W = R> extends DuplexSideOptions {
    read?(this: Duplex<R, W>, size: number): void;
    write?(this: Duplex<R, W>, chunk: W, encoding: string, callback: StreamCallback): void;
    final?(this: Duplex<R, W>, callback: StreamCallback): void;
    destroy?(this: Duplex<R, W>, error: Error | null, callback: StreamCallback): void;
    construct?(this: Duplex<R, W>, callback: StreamCallback): void;
  }
  export interface TransformOptions<I = Buffer, O = I> extends DuplexSideOptions {
    transform?(this: Transform<I, O>, chunk: I, encoding: string, callback: TransformCallback<NoInfer<O>>): void;
    flush?(this: Transform<I, O>, callback: TransformCallback<NoInfer<O>>): void;
    final?(this: Transform<I, O>, callback: StreamCallback): void;
    destroy?(this: Transform<I, O>, error: Error | null, callback: StreamCallback): void;
    construct?(this: Transform<I, O>, callback: StreamCallback): void;
  }
  /** A stream giving chunks of type `T`. */
  export class Readable<T = Buffer> {
    constructor(options?: ReadableOptions<T>);
    /** A stream of an iterable's values (see docs/language/host-apis.md#node-js-streams-nodestream). */
    static from(iterable: string, options?: ReadableOptions<string>): Readable<string>;
    static from(iterable: Buffer, options?: ReadableOptions<Buffer>): Readable<Buffer>;
    static from<T>(iterable: Iterable<T> | AsyncIterable<T>, options?: ReadableOptions<T>): Readable<T>;
    [Symbol.asyncIterator](): AsyncIterableIterator<T>;
    readonly readable: boolean;
    readonly readableEnded: boolean;
    readonly readableFlowing: boolean | null;
    readonly readableLength: number;
    readonly readableHighWaterMark: number;
    readonly readableObjectMode: boolean;
    readonly readableDidRead: boolean;
    readonly readableAborted: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: Error | null;
    _read(size: number): void;
    _destroy(error: Error | null, callback: StreamCallback): void;
    _construct?(callback: StreamCallback): void;
    push(chunk: StreamChunk<T> | null, encoding?: string): boolean;
    unshift(chunk: StreamChunk<T> | null, encoding?: string): boolean;
    read(size?: number): T | null;
    pause(): this;
    resume(): this;
    isPaused(): boolean;
    pipe<D extends WritableSide<T>>(destination: D, options?: { end?: boolean }): D;
    unpipe(destination?: WritableSide<T>): this;
    destroy(error?: Error): this;
    on(event: 'data', listener: (chunk: T) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'end' | 'close' | 'pause' | 'resume' | 'readable', listener: () => void): this;
    once(event: 'data', listener: (chunk: T) => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'end' | 'close' | 'pause' | 'resume' | 'readable', listener: () => void): this;
    addListener(event: 'data', listener: (chunk: T) => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'end' | 'close' | 'pause' | 'resume' | 'readable', listener: () => void): this;
  }
  /** `process.stdin` (see docs/language/host-apis.md#standard-input). */
  export interface NodeStdinStream extends Readable<any> {
    readonly isTTY: boolean | undefined;
    /** Descriptor 0, for `readFileSync(process.stdin.fd)`. */
    readonly fd: 0;
    setEncoding(encoding: 'utf8' | 'utf-8'): this;
  }
  /** A stream taking chunks of type `T`. */
  export class Writable<T = Buffer> {
    constructor(options?: WritableOptions<T>);
    readonly writable: boolean;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    readonly writableLength: number;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    readonly writableCorked: number;
    readonly writableNeedDrain: boolean;
    readonly destroyed: boolean;
    readonly closed: boolean;
    readonly errored: Error | null;
    _write(chunk: T, encoding: string, callback: StreamCallback): void;
    _final?(callback: StreamCallback): void;
    _destroy(error: Error | null, callback: StreamCallback): void;
    _construct?(callback: StreamCallback): void;
    write(chunk: StreamChunk<T>, callback?: (error: Error | null) => void): boolean;
    write(chunk: StreamChunk<T>, encoding: string, callback?: (error: Error | null) => void): boolean;
    end(callback?: (error: Error | null) => void): this;
    end(callback: () => void): this;
    end(chunk: StreamChunk<T> | null, callback?: (error: Error | null) => void): this;
    end(chunk: StreamChunk<T> | null, callback: () => void): this;
    end(chunk: StreamChunk<T>, encoding: string, callback?: (error: Error | null) => void): this;
    cork(): void;
    uncork(): void;
    destroy(error?: Error): this;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'close' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'close' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'close' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
  }
  /** A stream giving chunks of type `R` and taking chunks of type `W`. */
  export class Duplex<R = Buffer, W = R> extends Readable<R> {
    constructor(options?: DuplexOptions<R, W>);
    allowHalfOpen: boolean;
    readonly writable: boolean;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    readonly writableLength: number;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    readonly writableCorked: number;
    readonly writableNeedDrain: boolean;
    _write(chunk: W, encoding: string, callback: StreamCallback): void;
    _final?(callback: StreamCallback): void;
    write(chunk: StreamChunk<W>, callback?: (error: Error | null) => void): boolean;
    write(chunk: StreamChunk<W>, encoding: string, callback?: (error: Error | null) => void): boolean;
    end(callback?: (error: Error | null) => void): this;
    end(callback: () => void): this;
    end(chunk: StreamChunk<W> | null, callback?: (error: Error | null) => void): this;
    end(chunk: StreamChunk<W> | null, callback: () => void): this;
    end(chunk: StreamChunk<W>, encoding: string, callback?: (error: Error | null) => void): this;
    cork(): void;
    uncork(): void;
    on(event: 'data', listener: (chunk: R) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'end' | 'close' | 'pause' | 'resume' | 'readable' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
    once(event: 'data', listener: (chunk: R) => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'end' | 'close' | 'pause' | 'resume' | 'readable' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
    addListener(event: 'data', listener: (chunk: R) => void): this;
    addListener(event: 'error', listener: (error: Error) => void): this;
    addListener(event: 'end' | 'close' | 'pause' | 'resume' | 'readable' | 'drain' | 'finish' | 'prefinish', listener: () => void): this;
  }
  /** A stream taking chunks of type `I` and giving chunks of type `O`. */
  export class Transform<I = Buffer, O = I> extends Duplex<O, I> {
    constructor(options?: TransformOptions<I, O>);
    _transform(chunk: I, encoding: string, callback: TransformCallback<O>): void;
    _flush?(callback: TransformCallback<O>): void;
  }
  /** A Transform passing its chunks on unchanged. */
  export class PassThrough<T = Buffer> extends Transform<T, T> {
    constructor(options?: TransformOptions<T, T>);
  }
  /**
   * `pipeline` and `finished` of node:stream and node:zlib streams. Node.js calls back with no
   * error (undefined) once the streams finish.
   */
  export function pipeline(...streams: [AnyStream, AnyStream, ...AnyStream[], (error: Error | undefined) => void]): AnyStream;
  export function finished(stream: AnyStream, callback: (error: Error | undefined) => void): () => void;
}

declare module 'stream' {
  export * from 'node:stream';
}

declare module 'node:stream/promises' {
  import type { ZlibStream } from 'node:zlib';
  import type { Readable, Writable } from 'node:stream';
  type AnyStream = Readable<any> | Writable<any> | ZlibStream | NodeStdioStream;
  export function pipeline(...streams: [AnyStream, AnyStream, ...AnyStream[]]): Promise<void>;
  export function finished(stream: AnyStream): Promise<void>;
}

declare module 'stream/promises' {
  export * from 'node:stream/promises';
}

/**
 * `node:assert`: the function and its methods. `export =` is not allowed in a declaration file
 * of an ES module package, so the module has a default export and named ones (as `node:path`).
 */
declare function TsrNodeAssert(value: unknown, message?: string | Error): asserts value;
declare namespace TsrNodeAssert {
  function ok(value: unknown, message?: string | Error): asserts value;
  function equal(actual: unknown, expected: unknown, message?: string | Error): void;
  function notEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function strictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function notStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function deepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function notDeepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function deepStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function notDeepStrictEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  function fail(message?: string | Error): never;
  function ifError(value: unknown): void;
  function match(value: string, regExp: RegExp, message?: string | Error): void;
  function doesNotMatch(value: string, regExp: RegExp, message?: string | Error): void;
  function throws(block: () => unknown, message?: string): void;
  function throws(block: () => unknown, error: object, message?: string): void;
  function doesNotThrow(block: () => unknown, message?: string): void;
  function rejects(block: (() => Promise<unknown>) | Promise<unknown>, message?: string): Promise<void>;
  function rejects(block: (() => Promise<unknown>) | Promise<unknown>, error: object, message?: string): Promise<void>;
  function doesNotReject(block: (() => Promise<unknown>) | Promise<unknown>, message?: string): Promise<void>;
  const strict: typeof TsrNodeAssert;
}

declare module 'node:assert' {
  export import ok = TsrNodeAssert.ok;
  export import equal = TsrNodeAssert.equal;
  export import notEqual = TsrNodeAssert.notEqual;
  export import strictEqual = TsrNodeAssert.strictEqual;
  export import notStrictEqual = TsrNodeAssert.notStrictEqual;
  export import deepEqual = TsrNodeAssert.deepEqual;
  export import notDeepEqual = TsrNodeAssert.notDeepEqual;
  export import deepStrictEqual = TsrNodeAssert.deepStrictEqual;
  export import notDeepStrictEqual = TsrNodeAssert.notDeepStrictEqual;
  export import fail = TsrNodeAssert.fail;
  export import ifError = TsrNodeAssert.ifError;
  export import match = TsrNodeAssert.match;
  export import doesNotMatch = TsrNodeAssert.doesNotMatch;
  export import throws = TsrNodeAssert.throws;
  export import doesNotThrow = TsrNodeAssert.doesNotThrow;
  export import rejects = TsrNodeAssert.rejects;
  export import doesNotReject = TsrNodeAssert.doesNotReject;
  export import strict = TsrNodeAssert.strict;
  export default TsrNodeAssert;
}

declare module 'assert' {
  export { default } from 'node:assert';
  export * from 'node:assert';
}

declare module 'node:assert/strict' {
  export { default } from 'node:assert';
  export * from 'node:assert';
}

declare module 'assert/strict' {
  export { default } from 'node:assert';
  export * from 'node:assert';
}

declare module 'node:events' {
  // The type arguments of EventEmitter (an event map, as @types/node declares it) are not used:
  // each event's arguments come from the listeners and emits of the program.
  export class EventEmitter<T = any> {
    constructor();
    on(event: string, listener: (...args: any[]) => void): this;
    addListener(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    prependListener(event: string, listener: (...args: any[]) => void): this;
    prependOnceListener(event: string, listener: (...args: any[]) => void): this;
    off(event: string, listener: (...args: any[]) => void): this;
    removeListener(event: string, listener: (...args: any[]) => void): this;
    removeAllListeners(event?: string): this;
    emit(event: string, ...args: any[]): boolean;
    listenerCount(event: string): number;
    eventNames(): string[];
    setMaxListeners(n: number): this;
    getMaxListeners(): number;
  }
  export function once(emitter: EventEmitter, event: string): Promise<any[]>;
  export function once(emitter: import('node:readline').Interface | import('node:readline/promises').Interface,
    event: 'close'): Promise<void[]>;
  export function once(emitter: import('node:stream').Readable<any> | import('node:stream').Writable<any>,
    event: 'finish' | 'close' | 'drain' | 'end'): Promise<void[]>;
  export default EventEmitter;
}

declare module 'events' {
  export * from 'node:events';
  import EventEmitter from 'node:events';
  export default EventEmitter;
}

declare module 'node:timers/promises' {
  export interface TimerOptions {
    ref?: boolean;
    signal?: typeof globalThis extends { AbortSignal: { prototype: infer S } } ? S : never;
  }
  export function setTimeout(delay?: number): Promise<void>;
  export function setTimeout<T>(delay: number | undefined, value: T, options?: TimerOptions): Promise<T>;
  export function setImmediate(): Promise<void>;
  export function setImmediate<T>(value: T, options?: TimerOptions): Promise<T>;
  export const scheduler: { wait(delay?: number, options?: TimerOptions): Promise<void> };
}

declare module 'timers/promises' {
  export * from 'node:timers/promises';
}

declare namespace TsrNodeUtil {
  interface CustomPromisifyLegacy<TCustom extends Function> extends Function {
    __promisify__: TCustom;
  }
  /** The promise form of a callback function (see docs/language/host-apis.md for the supported ones). */
  function promisify<TCustom extends Function>(fn: CustomPromisifyLegacy<TCustom>): TCustom;
  function promisify<TResult>(fn: (callback: (err: any, result: TResult) => void) => void): () => Promise<TResult>;
  function promisify(fn: (callback: (err?: any) => void) => void): () => Promise<void>;
  function promisify<T1, TResult>(fn: (arg1: T1, callback: (err: any, result: TResult) => void) => void): (arg1: T1) => Promise<TResult>;
  function promisify<T1>(fn: (arg1: T1, callback: (err?: any) => void) => void): (arg1: T1) => Promise<void>;
  function promisify<T1, T2, TResult>(fn: (arg1: T1, arg2: T2, callback: (err: any, result: TResult) => void) => void): (arg1: T1, arg2: T2) => Promise<TResult>;
  function promisify<T1, T2>(fn: (arg1: T1, arg2: T2, callback: (err?: any) => void) => void): (arg1: T1, arg2: T2) => Promise<void>;
  function promisify<T1, T2, T3, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3, callback: (err: any, result: TResult) => void) => void): (arg1: T1, arg2: T2, arg3: T3) => Promise<TResult>;
  function promisify<T1, T2, T3>(fn: (arg1: T1, arg2: T2, arg3: T3, callback: (err?: any) => void) => void): (arg1: T1, arg2: T2, arg3: T3) => Promise<void>;
  function promisify<T1, T2, T3, T4, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, callback: (err: any, result: TResult) => void) => void): (arg1: T1, arg2: T2, arg3: T3, arg4: T4) => Promise<TResult>;
  function promisify<T1, T2, T3, T4>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, callback: (err?: any) => void) => void): (arg1: T1, arg2: T2, arg3: T3, arg4: T4) => Promise<void>;
  /** Node.js's printf-like formatting of strings, numbers, booleans, symbols, null and undefined. */
  function format(format?: unknown, ...param: unknown[]): string;
  /** A primitive as Node.js shows it (strings quoted). */
  function inspect(object: unknown, options?: object): string;
  function isDeepStrictEqual(val1: unknown, val2: unknown): boolean;
  function deprecate<T extends Function>(fn: T, msg: string, code?: string): T;
  function inherits(constructor: unknown, superConstructor: unknown): void;
  function stripVTControlCharacters(str: string): string;
  interface StyleTextOptions {
    validateStream?: boolean;
  }
  function styleText(format: string | readonly string[], text: string, options?: StyleTextOptions): string;
  interface ParseArgsOptionConfig {
    type: 'string' | 'boolean';
    multiple?: boolean;
    short?: string;
    default?: string | boolean | readonly string[] | readonly boolean[];
  }
  type ParseArgsOptionsConfig = Record<string, ParseArgsOptionConfig>;
  type ParseArgsOptionValue<O extends ParseArgsOptionConfig> =
    O['multiple'] extends true
      ? (O['type'] extends 'string' ? string[] : boolean[])
      : (O['type'] extends 'string' ? string : boolean);
  function parseArgs<const T extends ParseArgsOptionsConfig = Record<string, never>>(config?: {
    args?: readonly string[];
    options?: T;
    strict?: boolean;
    allowPositionals?: boolean;
    allowNegative?: boolean;
  }): { values: { [K in keyof T]?: ParseArgsOptionValue<T[K]> | undefined }; positionals: string[] };
  /** @types/node's overloads. */
  function callbackify(fn: () => Promise<void>): (callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<TResult>(fn: () => Promise<TResult>): (callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1>(fn: (arg1: T1) => Promise<void>): (arg1: T1, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, TResult>(fn: (arg1: T1) => Promise<TResult>): (arg1: T1, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1, T2>(fn: (arg1: T1, arg2: T2) => Promise<void>): (arg1: T1, arg2: T2, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, T2, TResult>(fn: (arg1: T1, arg2: T2) => Promise<TResult>): (arg1: T1, arg2: T2, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1, T2, T3>(fn: (arg1: T1, arg2: T2, arg3: T3) => Promise<void>): (arg1: T1, arg2: T2, arg3: T3, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, T2, T3, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3) => Promise<TResult>): (arg1: T1, arg2: T2, arg3: T3, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1, T2, T3, T4>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4) => Promise<void>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, T2, T3, T4, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4) => Promise<TResult>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1, T2, T3, T4, T5>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5) => Promise<void>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, T2, T3, T4, T5, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5) => Promise<TResult>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  function callbackify<T1, T2, T3, T4, T5, T6>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, arg6: T6) => Promise<void>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, arg6: T6, callback: (err: NodeJS.ErrnoException) => void) => void;
  function callbackify<T1, T2, T3, T4, T5, T6, TResult>(fn: (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, arg6: T6) => Promise<TResult>): (arg1: T1, arg2: T2, arg3: T3, arg4: T4, arg5: T5, arg6: T6, callback: (err: NodeJS.ErrnoException | null, result: TResult) => void) => void;
  // The globals, when the program's libraries declare them (programs without the DOM library
  // may not).
  const TextEncoder: typeof globalThis extends { TextEncoder: infer C } ? C : never;
  type TextEncoder = typeof globalThis extends { TextEncoder: { prototype: infer I } } ? I : never;
  const TextDecoder: typeof globalThis extends { TextDecoder: infer C } ? C : never;
  type TextDecoder = typeof globalThis extends { TextDecoder: { prototype: infer I } } ? I : never;
  namespace types {
    function isDate(object: unknown): object is Date;
    function isRegExp(object: unknown): object is RegExp;
    function isMap<T>(object: T | {}): object is T extends ReadonlyMap<any, any> ? (unknown extends T ? never : ReadonlyMap<any, any>) : Map<unknown, unknown>;
    function isSet<T>(object: T | {}): object is T extends ReadonlySet<any> ? (unknown extends T ? never : ReadonlySet<any>) : Set<unknown>;
    function isWeakMap(object: unknown): object is WeakMap<object, unknown>;
    function isWeakSet(object: unknown): object is WeakSet<object>;
    function isPromise(object: unknown): object is Promise<unknown>;
    function isNativeError(object: unknown): object is Error;
    function isArrayBuffer(object: unknown): object is ArrayBuffer;
    function isSharedArrayBuffer(object: unknown): object is SharedArrayBuffer;
    function isAnyArrayBuffer(object: unknown): object is ArrayBufferLike;
    function isDataView(object: unknown): object is DataView;
    function isTypedArray(object: unknown): object is Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array | BigInt64Array | BigUint64Array;
    function isArrayBufferView(object: unknown): object is ArrayBufferView;
    function isInt8Array(object: unknown): object is Int8Array;
    function isUint8Array(object: unknown): object is Uint8Array;
    function isUint8ClampedArray(object: unknown): object is Uint8ClampedArray;
    function isInt16Array(object: unknown): object is Int16Array;
    function isUint16Array(object: unknown): object is Uint16Array;
    function isInt32Array(object: unknown): object is Int32Array;
    function isUint32Array(object: unknown): object is Uint32Array;
    function isFloat16Array(object: unknown): boolean;
    function isFloat32Array(object: unknown): object is Float32Array;
    function isFloat64Array(object: unknown): object is Float64Array;
    function isBigInt64Array(object: unknown): object is BigInt64Array;
    function isBigUint64Array(object: unknown): object is BigUint64Array;
    function isGeneratorObject(object: unknown): object is Generator;
    function isMapIterator(object: unknown): boolean;
    function isSetIterator(object: unknown): boolean;
    function isCryptoKey(object: unknown): object is (typeof globalThis extends { CryptoKey: { prototype: infer K } } ? K : never);
    function isAsyncFunction(object: unknown): boolean;
    function isGeneratorFunction(object: unknown): object is GeneratorFunction;
  }
}

declare module 'node:util' {
  export import promisify = TsrNodeUtil.promisify;
  export import format = TsrNodeUtil.format;
  export import inspect = TsrNodeUtil.inspect;
  export import isDeepStrictEqual = TsrNodeUtil.isDeepStrictEqual;
  export import deprecate = TsrNodeUtil.deprecate;
  export import inherits = TsrNodeUtil.inherits;
  export import stripVTControlCharacters = TsrNodeUtil.stripVTControlCharacters;
  export import styleText = TsrNodeUtil.styleText;
  export import parseArgs = TsrNodeUtil.parseArgs;
  export import callbackify = TsrNodeUtil.callbackify;
  export import TextEncoder = TsrNodeUtil.TextEncoder;
  export import TextDecoder = TsrNodeUtil.TextDecoder;
  export import types = TsrNodeUtil.types;
  export default TsrNodeUtil;
}

declare module 'util' {
  export import promisify = TsrNodeUtil.promisify;
  export import format = TsrNodeUtil.format;
  export import inspect = TsrNodeUtil.inspect;
  export import isDeepStrictEqual = TsrNodeUtil.isDeepStrictEqual;
  export import deprecate = TsrNodeUtil.deprecate;
  export import inherits = TsrNodeUtil.inherits;
  export import stripVTControlCharacters = TsrNodeUtil.stripVTControlCharacters;
  export import styleText = TsrNodeUtil.styleText;
  export import parseArgs = TsrNodeUtil.parseArgs;
  export import callbackify = TsrNodeUtil.callbackify;
  export import TextEncoder = TsrNodeUtil.TextEncoder;
  export import TextDecoder = TsrNodeUtil.TextDecoder;
  export import types = TsrNodeUtil.types;
  export default TsrNodeUtil;
}

declare namespace TsrNodeQuerystring {
  type ParsedUrlQuery = Record<string, string | string[] | undefined>;
  type ParsedUrlQueryInput = Record<string, string | number | boolean | readonly string[] | readonly number[] | readonly boolean[] | null | undefined>;
  interface ParseOptions {
    maxKeys?: number;
  }
  function parse(str: string, sep?: string, eq?: string, options?: ParseOptions): ParsedUrlQuery;
  const decode: typeof parse;
  function stringify(obj?: ParsedUrlQueryInput, sep?: string, eq?: string): string;
  const encode: typeof stringify;
  function escape(str: string): string;
  function unescape(str: string): string;
}

declare module 'node:querystring' {
  export import ParsedUrlQuery = TsrNodeQuerystring.ParsedUrlQuery;
  export import ParsedUrlQueryInput = TsrNodeQuerystring.ParsedUrlQueryInput;
  export import ParseOptions = TsrNodeQuerystring.ParseOptions;
  export import parse = TsrNodeQuerystring.parse;
  export import decode = TsrNodeQuerystring.decode;
  export import stringify = TsrNodeQuerystring.stringify;
  export import encode = TsrNodeQuerystring.encode;
  export import escape = TsrNodeQuerystring.escape;
  export import unescape = TsrNodeQuerystring.unescape;
  export default TsrNodeQuerystring;
}

declare module 'querystring' {
  export import ParsedUrlQuery = TsrNodeQuerystring.ParsedUrlQuery;
  export import ParsedUrlQueryInput = TsrNodeQuerystring.ParsedUrlQueryInput;
  export import ParseOptions = TsrNodeQuerystring.ParseOptions;
  export import parse = TsrNodeQuerystring.parse;
  export import decode = TsrNodeQuerystring.decode;
  export import stringify = TsrNodeQuerystring.stringify;
  export import encode = TsrNodeQuerystring.encode;
  export import escape = TsrNodeQuerystring.escape;
  export import unescape = TsrNodeQuerystring.unescape;
  export default TsrNodeQuerystring;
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
