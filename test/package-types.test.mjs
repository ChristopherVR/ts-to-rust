// Classes of packages, and interfaces of modules without code, that a program only names as types.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

// A package whose classes grow without end (`map(): List<List<T>>`) and name each other.
const shared = { 'shared-doc': {
  'package.json': JSON.stringify({ name: 'shared-doc', version: '1.0.0', type: 'module', main: 'index.js', types: 'index.d.ts' }),
  'index.js': 'export class Doc {} export class MapOf {} export class ListOf {}',
  'index.d.ts': `
export declare class Transaction { origin: any; doc: Doc; changed: Map<ListOf<any>, Set<string | null>>; }
export declare class MapEvent<T> { target: MapOf<T>; keysChanged: Set<any>; transaction: Transaction; }
export declare class ListOf<T> { constructor(items?: T[]); map<M>(f: (item: T) => M): M[]; pairs(): ListOf<ListOf<T>>; doc: Doc | null; }
export declare class MapOf<T> {
  get size(): number;
  get(key: string): T | undefined;
  set<VALUE extends T>(key: string, value: VALUE): VALUE;
  observe(f: (event: MapEvent<T>, transaction: Transaction) => void): void;
  unobserve(f: (event: MapEvent<T>, transaction: Transaction) => void): void;
  nested(): MapOf<MapOf<T>>;
}
export declare class Doc {
  constructor(options?: { gc?: boolean });
  clientID: number;
  gcFilter: (item: ListOf<unknown>) => boolean;
  getMap<T>(name?: string, make?: new () => T): MapOf<T>;
  getList<T>(name?: string): ListOf<T>;
  transact<T>(f: (transaction: Transaction) => T, origin?: any, local?: boolean): T;
}
` } };

const adapter = `
import type * as S from 'shared-doc';
export interface Adapter<T> {
  isEmpty: (doc: S.Doc) => boolean;
  read: (doc: S.Doc) => T;
  write: (doc: S.Doc, model: T, origin: unknown) => void;
  observe: (doc: S.Doc, changed: (origin: unknown) => void) => () => void;
}
export interface Model { bytes: Uint8Array; revision: number }
export function adapterOf(name = 'package'): Adapter<Model> {
  const map = (doc: S.Doc) => doc.getMap<unknown>(name);
  const check = (bytes: unknown): Uint8Array => {
    if (!(bytes instanceof Uint8Array)) throw new Error('not bytes');
    return bytes;
  };
  return {
    isEmpty: doc => !(map(doc).get('bytes') instanceof Uint8Array),
    read: doc => {
      const shared = map(doc);
      const revision = shared.get('revision');
      return { bytes: check(shared.get('bytes')).slice(), revision: typeof revision === 'number' ? revision : 0 };
    },
    write: (doc, model, origin) => {
      const bytes = check(model.bytes);
      doc.transact(() => {
        const shared = map(doc);
        const current = shared.get('revision');
        shared.set('bytes', bytes.slice());
        shared.set('revision', Math.max(model.revision, typeof current === 'number' ? current : 0) + 1);
      }, origin);
    },
    observe: (doc, changed) => {
      const shared = map(doc);
      const handler = (event: S.MapEvent<unknown>): void => { if (event.keysChanged.has('bytes')) changed(event.transaction.origin); };
      shared.observe(handler);
      return () => shared.unobserve(handler);
    },
  };
}
`;

test('an adapter over the classes of a package, given an object with the members it uses', t => matchesNode(t, [shared], `
import type { Doc } from 'shared-doc';
import { adapterOf } from './adapter';
const LOCAL: unique symbol = Symbol('local');
type Handler = (event: { keysChanged: Set<string>; transaction: { origin: unknown } }, transaction: { origin: unknown }) => void;
function fake(log: string[]): Doc {
  const values = new Map<string, unknown>();
  let handlers: Handler[] = [];
  let changed = new Set<string>();
  const shared = {
    get: (key: string): unknown => values.get(key),
    set: (key: string, value: Uint8Array | number): void => { values.set(key, value); changed.add(key); },
    observe: (f: Handler): void => { handlers.push(f); },
    unobserve: (f: Handler): void => { handlers = handlers.filter(one => one !== f); },
  };
  return {
    getMap: (name: string) => { log.push('map ' + name); return shared; },
    transact: (f: (transaction: { origin: unknown }) => void, origin: unknown): void => {
      changed = new Set();
      f({ origin });
      for (const handler of handlers) handler({ keysChanged: changed, transaction: { origin } }, { origin });
    },
  } as unknown as Doc;
}
export function main(): string {
  const log: string[] = [];
  const doc = fake(log);
  const a = adapterOf('p');
  log.push(String(a.isEmpty(doc)));
  const stop = a.observe(doc, origin => { log.push('changed ' + String(origin === LOCAL) + String(origin)); });
  const bytes = new Uint8Array([1, 2]);
  a.write(doc, { bytes, revision: 4 }, LOCAL);
  bytes[0] = 9;
  a.write(doc, { bytes, revision: 1 }, 'remote');
  stop();
  a.write(doc, { bytes: new Uint8Array([5]), revision: 0 }, 'late');
  const read = a.read(doc);
  try { a.read(fake([])); } catch (e) { log.push((e as Error).message); }
  return [...log, read.bytes.join('-'), read.revision, a.isEmpty(doc)].join();
}
`, [], { 'adapter.ts': adapter }));

const converts = (t, packages, files) => {
  const { write, compile, root } = workspace(t, packages);
  for (const [path, text] of Object.entries(files)) write(path, text);
  return { ...compile(), root };
};

test('types that nothing reads, and an interface of a module whose code needs the package', async t => {
  const session = `
import * as S from 'shared-doc';
export interface Events { status: string; count: number }
export interface Session<P extends object = object> {
  readonly doc: S.Doc; readonly name: string; peers: () => (P & { id: number })[];
  on: <K extends keyof Events>(event: K, listener: (payload: Events[K]) => void) => () => void;
}
export function start(name: string): Session { const doc = new S.Doc(); throw new Error(name + doc.clientID); }
`;
  const result = converts(t, [shared], { 'session.ts': session, 'entry.ts': `
import type { Session } from './session';
import type { Doc } from 'shared-doc';
export interface Context { doc: Doc; room: string }
export type Factory = (context: Context) => { connect: () => void };
export const room = (context: Context): string => context.room;
export function watch(session: Session, listener: () => void): () => void {
  const stops = [session.on('status', listener), session.on('count', listener)];
  return () => { for (const stop of stops) stop(); };
}
export function describe(session: Session): string { return session.name + session.peers().map(peer => peer.id).join(); }
` });
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, source, message] of [
  ['printed', 'export function f(doc: Doc): void { console.log(doc); }', /only named from a package/],
  ['spread', 'export function f(doc: Doc): object { return { ...doc }; }', /only named from a package/],
  ['kept as unknown', 'export function f(doc: Doc, out: unknown[]): void { out.push(doc); }', /only named from a package/],
  ['written as JSON', 'export function f(doc: Doc): string { return JSON.stringify(doc); }', /only named from a package/],
]) test(`a value of a package's type that is ${name} fails`, t => {
  const result = converts(t, [shared], { 'entry.ts': `import type { Doc } from 'shared-doc';\n${source}\n` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
});

test('a generic type that leads to ever larger ones of itself', t => {
  const result = converts(t, [], { 'entry.ts': `
class List<T> { constructor(readonly items: T[]) {} pairs(): List<List<T>> { return new List([this]); } run(): void { helper(); } }
function helper(): void { new Function('return 1')(); }
export interface Box { list: List<string> }
export function main(b: Box): number { return b.list.items.length; }
` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /new Function/);
});
