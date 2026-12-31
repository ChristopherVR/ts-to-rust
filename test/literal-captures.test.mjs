// Classes in functions, and object literals with accessors compiled as such classes, that use
// functions, objects and collections of the function around them, also ones it assigns again.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('a returned literal with a getter uses a changing object and a function of its function', t => compareStrings(t, `
interface Ep { id: number; name: string }
interface Tr { readonly connected: boolean; connect(name: string): void; peersCount(): number; disconnect(): void }
interface Hub { size: (r: string) => number; make: (r: string) => Tr }
function hub(): Hub {
  const rooms = new Map<string, Set<Ep>>();
  let nextId = 0;
  return {
    size: (r) => rooms.get(r)?.size ?? 0,
    make(r) {
      const id = nextId++;
      let endpoint: Ep | null = null;
      const peers = (): Set<Ep> => {
        let room = rooms.get(r);
        if (!room) rooms.set(r, (room = new Set()));
        return room;
      };
      return {
        get connected() { return endpoint !== null; },
        connect(name) {
          if (endpoint) peers().delete(endpoint);
          const self: Ep = { id, name };
          peers().add(self);
          endpoint = self;
        },
        peersCount() { return peers().size; },
        disconnect() {
          const self = endpoint;
          if (!self) return;
          endpoint = null;
          peers().delete(self);
        },
      };
    },
  };
}
export function main(): string {
  const h = hub();
  const a = h.make('x'); const b = h.make('x'); const c = h.make('y');
  const out: string[] = [];
  const show = () => out.push([a.connected, b.connected, c.connected, h.size('x'), h.size('y'), a.peersCount()].join());
  show(); a.connect('a'); show(); b.connect('b'); show(); c.connect('c'); show(); a.connect('a2'); show(); a.disconnect(); show(); a.disconnect(); show(); b.disconnect(); show();
  return out.join('|');
}
`, ['main']));

test('a returned literal shares changing objects, arrays and functions with function declarations', t => compareStrings(t, `
interface State { status: string; n?: number }
interface Machine { readonly state: State; readonly dirty: boolean; go(by: number): number; cancel(): void; swap(): boolean; list(): string }
interface Opts { hook?: (s: State) => void; name: string }
function machine(options: Opts): Machine {
  let state: State = { status: 'idle' };
  let dirty = false;
  let items: string[] = [];
  let last: (() => string) | null = null;
  const seen: State[] = [];
  const patch = (status: string, n?: number): void => {
    const next: State = { status };
    if (n !== undefined) next.n = n;
    state = next;
    seen.push(next);
    options.hook?.(state);
  };
  function cancel(): void {
    if (state.status !== 'idle') patch('idle');
    dirty = false;
    items = [];
    last?.();
  }
  function total(extra: number): number {
    return items.length + (state.n ?? 0) + extra;
  }
  return {
    go(by) {
      dirty = true;
      const before = state;
      patch('run', by);
      items.push(options.name + by);
      items = [...items, 'x'];
      last = () => { items.push('last' + by); return 'q'; };
      return before === state ? -1 : total(by);
    },
    cancel,
    swap() { return seen.length > 0 && seen[seen.length - 1] === state; },
    list() { return items.join('.') + ':' + (last ? last() : '-') + ':' + items.length; },
    get state() { return state; },
    get dirty() { return dirty; },
  };
}
export function main(): string {
  const out: string[] = [];
  const m = machine({ name: 'k', hook: s => { out.push('h' + s.status + (s.n ?? '')); } });
  const n = machine({ name: 'j' });
  out.push(String(m.dirty), m.state.status, m.list());
  out.push(String(m.go(2)), String(m.dirty), String(m.swap()), m.list());
  const s = m.state;
  s.status = 'poked';
  out.push(m.state.status, String(m.state === s), String(m.swap()));
  m.go(3);
  out.push(s.status, String(m.state === s), String(m.go(4)));
  const c = m.cancel; c();
  out.push(m.list(), String(m.dirty), m.state.status, n.list(), String(n.swap()), n.state.status, String(n.go(1)));
  return out.join('|');
}
`, ['main']));

test('a getter that fills a variable of its function shares the binding with it, one for each call', t => compareStrings(t, `
interface Cell { col: number; span: number }
interface Grid { columns: number; readonly cover: (Cell | undefined)[][] }
let filled = 0;
function make(rows: Cell[][], columns: number): { grid: Grid; reset: () => void; peek: () => number; put: (line: Cell[]) => void; held: () => (Cell | undefined)[][] | undefined } {
  let cover: (Cell | undefined)[][] | undefined;
  const grid: Grid = { columns, get cover() {
    cover ??= rows.map(cells => { filled++; const line: (Cell | undefined)[] = []; for (const c of cells) line.push(c, undefined); return line; });
    return cover;
  } };
  return { grid, reset: () => { cover = undefined; }, peek: () => cover?.length ?? -1, put: line => { cover = [line]; }, held: () => cover };
}
export function main(): string {
  const rows: Cell[][] = [[{ col: 0, span: 2 }], []];
  const a = make(rows, 4), b = make([[]], 1);
  const out: string[] = [String(a.peek()), a.grid.cover.map(l => l.length).join(), String(a.grid.cover === a.grid.cover), String(a.held() === a.grid.cover), String(b.peek()), String(filled)];
  const first = a.grid.cover;
  first.push([]);
  out.push(String(a.peek()), String(first[0]![0] === rows[0]![0]));
  a.reset();
  out.push(String(a.peek()), String(a.grid.cover === first), String(a.grid.cover.length), String(first.length), String(filled));
  b.put([{ col: 7, span: 1 }]);
  out.push(String(b.grid.cover[0]![0]!.col), String(b.grid.cover === b.held()), String(b.grid.cover === a.grid.cover), String(a.grid.columns + b.grid.columns), String(filled));
  return out.join('|');
}
`, ['main']));

test('classes in functions use functions, objects and changing collections of the function', t => compareStrings(t, `
interface Item { id: number; tags: string[] }
function make(items: Item[], pick: (item: Item) => boolean, seed: Item) {
  let list = items;
  let best = seed;
  const log: string[] = [];
  function note(text: string): string { log.push(text); return text + log.length; }
  class View {
    constructor(readonly name: string) { note('new ' + name); }
    first(): Item | undefined { return list.find(pick); }
    keep(item: Item): boolean { const same = item === best; best = item; list = [...list, item]; return same; }
    count(): number { return list.length; }
    say(): string { return note(this.name); }
  }
  return { view: new View('v'), other: new View('w'), best: () => best, reset: () => { list = []; }, log: () => log.join() };
}
export function main(): string {
  const items: Item[] = [{ id: 1, tags: [] }, { id: 2, tags: ['b'] }];
  const m = make(items, item => item.id > 1, items[0]!);
  const out: string[] = [];
  const first = m.view.first();
  out.push(String(first === items[1]), String(m.view.keep(items[0]!)), String(m.other.keep(first!)), String(m.best() === items[1]));
  first!.tags.push('c');
  out.push(items[1]!.tags.join(), String(m.other.count()), String(items.length), m.view.say(), m.other.say());
  m.reset();
  out.push(String(m.view.count()), String(m.view.first() === undefined), m.log());
  return out.join('|');
}
`, ['main']));

test('literals of a hub deliver through microtasks to the endpoints of other literals', t => compareAwaited(t, `
interface Handlers { open: () => void; close: (reason?: string) => void; message: (data: Uint8Array) => void; peer?: () => void }
interface Transport { readonly connected: boolean; connect(handlers: Handlers): void; send(data: Uint8Array): void; disconnect(): void }
interface Endpoint { id: number; handlers: Handlers }
interface Options { async?: boolean; filter?: (data: Uint8Array, from: number) => boolean }
function hub(options: Options = {}): (room: string) => Transport {
  const rooms = new Map<string, Set<Endpoint>>();
  let next = 0;
  const deliver = (task: () => void): void => { if (options.async) queueMicrotask(task); else task(); };
  return room => {
    const id = next++;
    let endpoint: Endpoint | null = null;
    const peers = (): Set<Endpoint> => { let found = rooms.get(room); if (!found) rooms.set(room, (found = new Set())); return found; };
    return {
      get connected() { return endpoint !== null; },
      connect(handlers) {
        if (endpoint) peers().delete(endpoint);
        const self: Endpoint = { id, handlers };
        const others = [...peers()];
        peers().add(self);
        endpoint = self;
        deliver(() => { if (endpoint !== self) return; handlers.open(); for (const other of others) other.handlers.peer?.(); });
      },
      send(data) {
        const self = endpoint;
        if (!self || (options.filter && !options.filter(data, id))) return;
        for (const other of [...peers()]) if (other !== self) deliver(() => other.handlers.message(data.slice()));
      },
      disconnect() { const self = endpoint; if (!self) return; endpoint = null; peers().delete(self); self.handlers.close('gone'); },
    };
  };
}
async function run(options?: Options): Promise<string> {
  const log: string[] = [];
  const make = hub(options);
  const [a, b, c] = [make('r'), make('r'), make('r')];
  const on = (name: string, self: Transport): Handlers => ({
    open: () => { log.push(name + '+'); }, close: r => { log.push(name + '-' + r); }, peer: () => { log.push(name + 'p'); self.send(new Uint8Array([1])); },
    message: d => { log.push(name + [...d].join('.')); d[0] = 9; if (d[1] === 7) self.disconnect(); },
  });
  a.connect(on('a', a)); b.connect(on('b', b)); c.connect(on('c', c));
  a.send(new Uint8Array([2, 7]));
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  log.push([a.connected, b.connected, c.connected].join());
  b.connect(on('B', b)); b.connect(on('C', b)); b.disconnect(); b.disconnect();
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  return log.join('|');
}
export async function sync(): Promise<string> { return run(); }
export async function later(): Promise<string> { return run({ async: true }); }
export async function filtered(): Promise<string> { return run({ async: true, filter: (data, from) => from !== 1 || data.length > 1 }); }
`, ['sync', 'later', 'filtered']));

test('captures whose types only the function knows are refused', t => rejects(t, [
  ['a type parameter', 'export function main(): string { return f(1); } function f<T>(x: T): string { let y = x; class A { read(): string { return typeof y; } } const a = new A(); y = x; return a.read(); }',
    /class declarations in functions are unsupported here/u],
  ['a generic function', 'export function main(): number { function same<T>(x: T): T { return x; } class A { n(): number { return same(2); } } return new A().n(); }',
    /unsupported function type: <T>/u],
]));
