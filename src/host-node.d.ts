// Declarations of the Node.js built-in modules the host platform layer provides (see
// docs/language/host-apis.md), added to a program that has no `@types/node`. They declare only
// what compiled code supports, so anything else is a type error.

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
