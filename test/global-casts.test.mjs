// The global object read through types a program gives it, against what Node.js has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INHERITED, NODE_GLOBALS } from '../src/node-globals.mjs';
import { compareStrings, rejects } from './support/compare.mjs';

test('the table of globals is what this Node.js has', () => {
  for (const [name, kind] of NODE_GLOBALS) assert.equal(typeof globalThis[name], kind, name);
  for (const name of INHERITED) assert.ok(name in globalThis, name);
  for (const name of ['addEventListener', 'document', 'window', 'self', 'location', 'Worker', 'postMessage', 'EventSource']) {
    assert.ok(!NODE_GLOBALS.has(name) && !(name in globalThis), name);
  }
});

test('properties of a cast global object are what Node.js has', t => compareStrings(t, `
interface Target { on(name: string): void }
interface Doc { readonly state?: string; on(l: () => void): void }
export function missing(): string {
  const g = globalThis as unknown as { addEventListener?: unknown; document?: Doc; window?: { n: number } };
  const win = typeof g.addEventListener === 'function' ? (globalThis as unknown as Target) : null;
  const doc = g.document ?? null;
  const n = g.window?.n ?? 4;
  const seen: string[] = [];
  win?.on('x');
  doc?.on(() => { seen.push('called'); });
  if (g.window) seen.push('q' + g.window.n);
  if (!g.document) seen.push('none');
  return [win === null, doc === null, n, g.document === undefined, g.document == null, typeof g.document, 'end'].join() + seen.join();
}
export function present(): string {
  const g = globalThis as unknown as { WebSocket?: { a?: number }; MessageChannel?: unknown; navigator?: { x: number }; toString?: () => string };
  return [typeof g.WebSocket, g.WebSocket === undefined, g.WebSocket != null, g.WebSocket ? 1 : 2, typeof g.MessageChannel,
    typeof g.navigator, g.navigator !== null, typeof g.toString, !g.WebSocket,
    typeof globalThis.Math, typeof globalThis.Promise].join();
}
export function hosted(): string {
  const api = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array; randomUUID?: () => string } }).crypto;
  const id = api?.randomUUID ? api.randomUUID() : 'none';
  const values = api?.getRandomValues ? api.getRandomValues(new Uint32Array(2)).length : 0;
  const { btoa } = globalThis as unknown as { btoa: (text: string) => string };
  return [id.length, values, globalThis.atob('YQ=='), btoa('b')].join();
}
export function shadowed(globalThis: { document?: string }): string { return globalThis.document ?? 'own'; }
export function main(): string { return [missing(), present(), hosted(), shadowed({ document: 'd' }), shadowed({})].join('|'); }
`, ['main']));

test('a constructor in the type of the global object, in a program with classes', t => compareStrings(t, `
class Zed {}
interface Chan { postMessage(m: unknown): void; close(): void }
export function main(): string { return String((globalThis as { BroadcastChannel?: new (name: string) => Chan }).BroadcastChannel === undefined) + typeof (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel; }
`, ['main']));

test('a global that compiled programs lack is refused where it is used', t => rejects(t, [
  ['a BroadcastChannel, in a program with classes', `class Zed {}
interface Chan { onmessage: ((e: { data: unknown }) => void) | null; postMessage(m: unknown): void; close(): void }
export function main(): string {
  const scope = globalThis as { BroadcastChannel?: new (name: string) => Chan };
  const c = scope.BroadcastChannel ? new scope.BroadcastChannel('x') : null;
  c?.close();
  return String(c === null);
}
`,
    /Node\.js has globalThis\.BroadcastChannel, which compiled programs do not provide/u],
  ['a WebSocket', 'export function f(): boolean { const g = globalThis as unknown as { WebSocket?: new (u: string) => { close(): void } }; const s = g.WebSocket ? new g.WebSocket("ws://x") : null; return s === null; }',
    /Node\.js has globalThis\.WebSocket, which compiled programs do not provide/],
]));

test('a module looked for through process.getBuiltinModule leaves its fallback to run', t => compareStrings(t, `
interface Zlib { crc32?: (data: Uint8Array, value?: number) => number }
let zlib: Zlib | undefined | null = null;
function nodeZlib(): Zlib | undefined {
  if (zlib === null) {
    try {
      zlib = (globalThis as { process?: { getBuiltinModule?: (id: string) => Zlib | undefined } }).process?.getBuiltinModule?.('node:zlib');
    } catch { zlib = undefined; }
  }
  return zlib ?? undefined;
}
function crc32(data: Uint8Array): number {
  const native = nodeZlib()?.crc32;
  if (native) return native(data);
  let crc = ~0;
  for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  return ~crc >>> 0;
}
export function run(): string { return [crc32(new Uint8Array([1, 2, 3])), crc32(new Uint8Array())].join(); }
`, ['run']));
