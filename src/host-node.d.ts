// Declarations of the Node.js built-in modules the host platform layer provides (see
// docs/language/host-apis.md), added to a program that has no `@types/node`. They declare only
// what compiled code supports, so anything else is a type error.

interface Buffer extends Uint8Array<ArrayBuffer> {
  indexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number;
  lastIndexOf(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): number;
  includes(value: string | number | Uint8Array, byteOffset?: number | string, encoding?: string): boolean;
  toString(encoding?: string, start?: number, end?: number): string;
  slice(start?: number, end?: number): Buffer;
  subarray(start?: number, end?: number): Buffer;
}
interface BufferConstructor {
  alloc(size: number, fill?: number | string | Buffer, encoding?: string): Buffer;
  concat(list: readonly (Buffer | Uint8Array)[], totalLength?: number): Buffer;
  byteLength(input: string | Buffer, encoding?: string): number;
  from(input: string | ArrayLike<number>, encoding?: string): Buffer;
  isBuffer(value: unknown): value is Buffer;
  isEncoding(encoding: string): boolean;
}
declare var Buffer: BufferConstructor;
declare module 'buffer' {
  export type Buffer = globalThis.Buffer;
  export const Buffer: BufferConstructor;
}
declare module 'node:buffer' {
  export { Buffer } from 'buffer';
}

/** Node.js's `process`: the members compiled code provides. */
interface NodeProcess {
  readonly argv: string[];
  readonly env: { readonly [name: string]: string | undefined };
  cwd(): string;
  readonly platform: 'aix' | 'android' | 'darwin' | 'freebsd' | 'linux' | 'openbsd' | 'sunos' | 'win32';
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
  getBuiltinModule(id: string): unknown;
  /** Runs the callback when the current job ends, before promise jobs (see docs/language/async.md). */
  nextTick<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, ...args: Args): void;
}
declare var process: NodeProcess;

/** Runs the callback in the event loop's check phase (see docs/language/async.md); returns its id. */
declare function setImmediate<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, ...args: Args): number;
declare function clearImmediate(id: number | undefined): void;
/** Give timer callbacks the types of their extra arguments, which the DOM declares as any. */
declare function setTimeout<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, delay?: number, ...args: Args): number;
declare function setInterval<Args extends unknown[]>(callback: (...args: NoInfer<Args>) => void, delay?: number, ...args: Args): number;

declare module 'node:fs' {
  /** The file's bytes. */
  export function readFileSync(path: string | URL): Uint8Array<ArrayBuffer>;
  /** The file's text, decoded as UTF-8 (with U+FFFD for malformed bytes) or Latin-1. */
  export function readFileSync(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1'): string;
  export function readFileSync(path: string | URL, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): string;
  /** Replaces the file's contents: a string is written as UTF-8. */
  export function writeFileSync(path: string | URL, data: string | Uint8Array): void;
  export function existsSync(path: string | URL): boolean;
  /** The names of a directory's entries. */
  export function readdirSync(path: string | URL): string[];
  export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void;
}

declare module 'fs' {
  export * from 'node:fs';
}

declare module 'node:fs/promises' {
  export function readFile(path: string | URL): Promise<Uint8Array<ArrayBuffer>>;
  export function readFile(path: string | URL, encoding: 'utf8' | 'utf-8' | 'latin1'): Promise<string>;
  export function readFile(path: string | URL, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): Promise<string>;
  export function writeFile(path: string | URL, data: string | Uint8Array): Promise<void>;
  export function readdir(path: string | URL): Promise<string[]>;
  export function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<void>;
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

interface ImportMeta {
  /** The directory of the module's source file. */
  readonly dirname: string;
  /** The path of the module's source file. */
  readonly filename: string;
}

/** CommonJS (`.cts`): the directory and the path of the module's source file. */
declare var __dirname: string;
declare var __filename: string;
