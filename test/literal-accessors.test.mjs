import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// Object literals with getters and setters (src/literal-classes.mjs): module objects, factories
// and interfaces, with the identity and live properties of the JavaScript object.
const OBJECTS = `
const cart = {
  items: [1, 2] as number[],
  get total(): number { return this.items.reduce((a, b) => a + b, 0); },
  set first(v: number) { this.items[0] = v; },
  add(n: number) { this.items.push(n); },
};
interface Account {
  owner: string;
  balance: number;
  readonly summary: string;
  deposit(amount: number): void;
  withdraw(amount: number): boolean;
}
function open(owner: string): Account {
  return {
    owner,
    balance: 0,
    get summary() { return \`\${this.owner}: \${this.balance}\`; },
    deposit(amount) { this.balance += amount; },
    withdraw(amount) {
      if (amount > this.balance) return false;
      this.balance -= amount;
      return true;
    },
  };
}
function apply(account: Account, n: number): void { account.deposit(n); }
function createCounter() {
  return {
    count: 0,
    increment() { this.count++; return this; },
    get doubled() { return this.count * 2; },
  };
}
export function moduleObject(): string {
  const alias = cart;
  cart.add(5);
  alias.first = 10;
  return [cart.total, cart.items.join('+'), alias === cart].join();
}
export function factory(): string {
  const a = createCounter();
  const b = createCounter();
  const same = a;
  a.increment().increment();
  b.increment();
  same.count += 10;
  return [a.count, a.doubled, b.count, b.doubled, a === same, a === b].join();
}
export function typed(): string {
  const accounts: Account[] = [open('ann'), open('bob')];
  for (const account of accounts) apply(account, 100);
  const first = accounts[0]!;
  const found = new Map<string, Account>(accounts.map(account => [account.owner, account]));
  const ok = first.withdraw(30);
  const no = first.withdraw(1000);
  found.get('bob')?.deposit(1);
  return [ok, no].join() + accounts.map(account => account.summary).join() + new Set([first, first]).size;
}
class Panel {
  readonly size = { w: 2, h: 3, get area(): number { return this.w * this.h; } };
}
export function inField(): string {
  const p = new Panel();
  const q = new Panel();
  p.size.w++;
  return [p.size.area, q.size.area].join();
}
function money(cents: number) { return { cents, toString() { return \`\$\${(this.cents / 100).toFixed(2)}\`; } }; }
export function conversions(): string {
  const id = { raw: 5, toJSON() { return \`id-\${this.raw}\`; } };
  id.raw++;
  return \`\${money(5)}\` + money(250).toString() + JSON.stringify([id]) + Object.keys(id).join();
}
export function accessorPair(): string {
  let _value = 0;
  let writes = 0;
  const temp = {
    get celsius(): number { return _value; },
    set celsius(v: number) {
      if (v < -273.15) throw new RangeError(\`too cold: \${v}\`);
      writes++;
      _value = v;
    },
    get fahrenheit(): number { return this.celsius * 9 / 5 + 32; },
    set fahrenheit(v: number) { this.celsius = (v - 32) * 5 / 9; },
  };
  const out: string[] = [];
  temp.celsius = 100;
  out.push(String(temp.fahrenheit));
  temp.fahrenheit = 32;
  temp.celsius += 5;
  temp.celsius++;
  try { temp.fahrenheit = -1000; } catch (e) { out.push((e as Error).name, (e as Error).message.slice(0, 9)); }
  return out.join() + [temp.celsius, writes, _value].join();
}
export function nestedArrows(): string {
  const list = {
    items: ['a', 'b'],
    prefix: '#',
    tagged(): string[] { return this.items.map(i => this.prefix + i); },
    get joined(): string { return this.items.map(i => \`\${this.prefix}\${i}\`).join(';'); },
  };
  const before = list.tagged().join();
  list.prefix = '@';
  return before + list.joined;
}
`;

test('objects with getters and setters match Node.js', t => compareStrings(t, OBJECTS,
  ['moduleObject', 'factory', 'typed', 'inField', 'conversions', 'accessorPair', 'nestedArrows']));

// The literal is a plain object: each property is its own, in order.
const PLAIN = `
interface Row { id: number; readonly label: string }
type Range = { from: number; to: number; readonly length: number; has(n: number): boolean };
const range = (from: number, to: number): Range => ({
  from,
  to,
  get length() { return this.to - this.from; },
  has(n) { return n >= this.from && n <= this.to; },
});
interface Shape { name: string; readonly area: number }
function describe(s: Shape): string { return \`\${s.name}:\${s.area}\`; }
export function order(): string {
  const log: string[] = [];
  const note = (s: string) => { log.push(s); return s; };
  const obj = {
    a: note('a'),
    get b() { log.push('get-b'); return this.a + 'b'; },
    c: note('c'),
    d() { return this.c; },
  };
  note('built');
  const x = obj.b + obj.d() + obj.b;
  return log.join() + x + Object.keys(obj).join();
}
export function copies(): string {
  const user = {
    first: 'Ada',
    last: 'L',
    get full(): string { return \`\${this.first} \${this.last}\`; },
  };
  const json = JSON.stringify(user);
  user.first = 'Grace';
  const copy = { ...user };
  const { full, ...rest } = user;
  user.first = 'Alan';
  return [json, copy.full, copy.first, user.full, full, JSON.stringify(copy), JSON.stringify(rest)].join(' ');
}
export function listed(): string {
  const stats = {
    wins: 3,
    losses: 1,
    get total(): number { return this.wins + this.losses; },
    get ratio(): number { return this.wins / this.total; },
  };
  const parts: string[] = [];
  for (const [key, value] of Object.entries(stats)) parts.push(\`\${key}=\${value}\`);
  stats.wins += 4;
  parts.push(Object.values(stats).join('|'));
  parts.push(String('total' in stats), String(Object.hasOwn(stats, 'ratio')), String(Object.hasOwn(stats, 'nope')));
  const { total, wins } = stats;
  return parts.join() + [total, wins].join();
}
export function aliased(): string {
  const ranges = [range(0, 5), range(3, 9)];
  ranges[0]!.to = 7;
  return ranges.map(r => \`\${r.length}:\${r.has(6)}\`).join() + JSON.stringify(ranges);
}
export function flows(): string {
  const square = { name: 's', get area() { return 4; } };
  const circle = (r: number) => ({ name: 'c', get area() { return 3 * r * r; } });
  const all: Shape[] = [square, circle(1)];
  return describe(square) + describe(circle(2)) + all.map(describe).join();
}
export function rows(): string {
  const made: Row[] = [1, 2].map((id): Row => ({ id, get label() { return \`row \${this.id}\`; } }));
  return made.map(r => r.label).join() + JSON.stringify(made);
}
export function withFunctions(): string {
  const view = {
    title: 'x',
    get heading(): string { return this.title.toUpperCase(); },
    onClick: (n: number) => n * 2,
    render: function (): string { return this.heading + this.onClick(2); },
  };
  view.title = 'y';
  return view.render() + view.onClick(5) + JSON.stringify(view) + JSON.stringify([view], null, 1);
}
`;

test('objects with accessors keep plain-object keys, copies and JSON', t => compareStrings(t, PLAIN,
  ['order', 'copies', 'listed', 'aliased', 'flows', 'rows', 'withFunctions']));

test('console output of objects with accessors matches Node.js', t => matchesNode(t, `
function createPlayer(name: string) {
  return {
    name,
    score: 0,
    tags: ['a'],
    get title(): string { return this.name.toUpperCase(); },
    set bonus(v: number) { this.score += v; },
    get level(): number { return this.score; },
    set level(v: number) { this.score = v; },
    add(points: number) { this.score += points; return this; },
    async save(): Promise<void> {},
  };
}
// Objects with methods (no accessors) that are printed or serialized.
const calc = { total: 0, add(n: number) { this.total += n; return this.total; } };
interface Todo { id: number; done: boolean; toggle(): void }
const todos: Todo[] = [{ id: 1, done: false, toggle() { this.done = !this.done; } }];
export function methods(): string {
  calc.add(2);
  todos[0]!.toggle();
  console.log(calc, todos);
  return JSON.stringify(calc) + JSON.stringify(todos);
}
export function run(): string {
  const p = createPlayer('ada').add(3);
  console.log(p);
  console.log([p, createPlayer('bo')]);
  console.log({ player: p });
  console.log('%s', p);
  console.log(p.constructor.name);
  return \`\${p}\` + JSON.stringify(p, null, 2);
}
`));

const ASYNC = `
interface Service { count: number; readonly busy: boolean; fetch(id: number): Promise<string> }
export async function service(): Promise<string> {
  let active = 0;
  const service: Service = {
    count: 0,
    get busy() { return active > 0; },
    async fetch(id) {
      active++;
      await Promise.resolve();
      active--;
      this.count++;
      return \`item \${id} \${this.busy}\`;
    },
  };
  const first = service.fetch(1);
  const second = service.fetch(2);
  const busy = service.busy;
  const a = await first;
  const b = await second;
  return String(busy) + service.busy + service.count + a + b;
}
function createQueue() {
  const done: string[] = [];
  return {
    pending: [] as string[],
    async process(): Promise<number> {
      while (this.pending.length > 0) {
        const next = this.pending.shift()!;
        await Promise.resolve();
        done.push(next);
      }
      return done.length;
    },
    push(item: string) { this.pending.push(item); return this; },
    get size() { return this.pending.length; },
    get done() { return done.join('+'); },
  };
}
export async function queue(): Promise<string> {
  const q = createQueue();
  q.push('a').push('b');
  const before = q.size;
  const n = await q.process();
  return [before, n, q.size, q.done].join();
}
`;

test('objects with accessors in async code match Node.js', t => compareAwaited(t, ASYNC, ['service', 'queue']));

test('exported objects with accessors match Node.js', t => compareStrings(t, `
import settings, { counter } from './other.js';
export function run(): string {
  counter.inc().inc();
  settings.level = 3;
  return [counter.count, counter.label, settings.level, settings.name, JSON.stringify(settings)].join();
}
`, ['run'], {
  'other.ts': `export default { name: 'n', raw: 1, get level() { return this.raw; }, set level(v: number) { this.raw = v; } };
    export const counter = { count: 0, get label() { return 'count ' + this.count; }, inc() { this.count++; return this; } };`,
}));

test('uses of accessor objects that would read them differently fail closed', async t => {
  const prefix = 'const a = { n: 1, get double() { return this.n * 2; } };\n';
  await rejects(t, [
    ['deep equality', "import { isDeepStrictEqual } from 'node:util';\nexport function f(): string { return String(isDeepStrictEqual(a, a)); }",
      /accessors or methods/u],
    ['%j', "export function f(): string { console.log('%j', a); return ''; }", /object with getters/u],
    ['console.table', "export function f(): string { console.table([a]); return ''; }", /object with getters/u],
    ['structuredClone', 'export function f(): number { return structuredClone(a).double; }', /structuredClone/u],
    ['a getter that throws in JSON', `const b = { n: 1, get checked(): number { if (this.n < 0) throw new Error('n'); return this.n; } };
export function f(): string { return JSON.stringify(b); }`, /getter can throw/u],
    ['a method spread', 'const c = { n: 1, get d() { return 1; }, m() { return this.n; } };\nexport function f(): number { const e = { ...c }; return e.n; }',
      /method|spread/u],
  ], prefix);
});

test('a module passed where another is expected, in a program with accessor objects', t => compareStrings(t, `
import * as a from './a.js';
import * as b from './b.js';
function use(module: typeof import('./a.js')): number { return module.one(); }
export function main(): string {
  let reads = 0;
  const counted = { get size(): number { reads++; return a.one(); } };
  return String(counted.size + use(b)) + reads;
}`, ['main'], { 'a.ts': 'export function one(): number { return 1; }', 'b.ts': 'export function one(): number { return 2; }' }));
