// Declarations of the Node.js built-in modules the host platform layer provides (see
// docs/language/host-apis.md), added to a program that has no `@types/node`. They declare only
// what compiled code supports, so anything else is a type error.

/** Node.js's `process`: the members compiled code provides. */
interface NodeProcess {
  readonly argv: string[];
  readonly env: { readonly [name: string]: string | undefined };
  cwd(): string;
  readonly platform: 'aix' | 'android' | 'darwin' | 'freebsd' | 'linux' | 'openbsd' | 'sunos' | 'win32';
  readonly version: string;
  exit(code?: number): never;
}
declare var process: NodeProcess;

declare module 'node:fs' {
  /** The file's bytes. */
  export function readFileSync(path: string): Uint8Array<ArrayBuffer>;
  /** The file's text, decoded as UTF-8 (with U+FFFD for malformed bytes) or Latin-1. */
  export function readFileSync(path: string, encoding: 'utf8' | 'utf-8' | 'latin1'): string;
  export function readFileSync(path: string, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): string;
  /** Replaces the file's contents: a string is written as UTF-8. */
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function existsSync(path: string): boolean;
  /** The names of a directory's entries. */
  export function readdirSync(path: string): string[];
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

declare module 'fs' {
  export * from 'node:fs';
}

declare module 'node:fs/promises' {
  export function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  export function readFile(path: string, encoding: 'utf8' | 'utf-8' | 'latin1'): Promise<string>;
  export function readFile(path: string, options: { encoding: 'utf8' | 'utf-8' | 'latin1' }): Promise<string>;
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>;
  export function readdir(path: string): Promise<string[]>;
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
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
