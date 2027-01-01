import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
function halve(value: number): number { return value / 2; }

function channels(r: number, g: number, round: (value: number) => number = Math.round): string {
  return round(r * 1.5) + ',' + round(g * 1.5);
}

function scaled(value: number, scale: (value: number) => number = halve, offset = 1): number {
  return scale(value) + offset;
}

function labelled(value: number, label: (value: number) => string = (n) => '#' + n): string {
  return label(value) + label(value + 1);
}

function unused(value: number, ignore: (value: number) => number = Math.floor): number {
  return value;
}

export function defaults(): string {
  const parts: string[] = [];
  parts.push(channels(1, 2.5));
  parts.push(channels(-1.5, 0.3, Math.floor === Math.floor ? (n) => Math.trunc(n) : Math.ceil));
  parts.push(channels(3.3, 1, (n) => n * 10));
  parts.push(String(scaled(9)));
  parts.push(String(scaled(9, (n) => n * 3)));
  parts.push(String(scaled(9, (n) => n, 0)));
  let calls = 0;
  parts.push(String(scaled(4, (n) => { calls++; return n + calls; })));
  parts.push(labelled(7));
  parts.push(labelled(7, (n) => '<' + n + '>'));
  parts.push(String(unused(5)));
  return parts.join(' ');
}
`;

test('function-typed parameters default to module functions, Math functions and arrow functions', async t => {
  await compareStrings(t, SOURCE.replace("Math.floor === Math.floor ? (n) => Math.trunc(n) : Math.ceil", '(n) => Math.trunc(n)'), ['defaults']);
});

test('function-typed defaults that capture or do not match fail closed', async t => {
  await rejects(t, [
    ['captures an earlier parameter', 'function f(a: number, g: (n: number) => number = (n) => n + a): number { return g(1); }\nexport function h(): number { return f(1); }',
      /cannot use parameters or locals/u],
    ['mismatched Math function', 'function f(g: (n: number, m: number) => number = Math.round): number { return g(1, 2); }\nexport function h(): number { return f(); }',
      /does not match|TS2322/u],
  ]);
});

// An optional parameter of a function type or interface method (`name?: string`) is
// `string | undefined`; a call through the function value that leaves it out passes undefined.
test('optional parameters of function values match JavaScript', async t => {
  await compareStrings(t, `interface Access { move(destination: readonly string[], name?: string): string }
class Store { constructor(private access: Access) {} move(d: readonly string[], name?: string): string { return this.access.move(d, name) + '|' + this.access.move(d); } }
export function main(): string {
  const access: Access = { move: (destination, name) => destination.join('/') + ':' + (name ?? '-') };
  const s = new Store(access);
  const f = (a: number, b?: number): number => a + (b ?? 100);
  const g: (a: string, b?: string) => string = (a, b) => a + (b === undefined ? '?' : b);
  return s.move(['a', 'b'], 'n') + ';' + s.move([]) + ';' + f(1) + ';' + f(1, 2) + ';' + g('x') + g('x', 'y');
}`, ['main']);
});

// A parameter that may be null takes its default only when it is missing or undefined.
const NULLABLE = `
class Node { constructor(public value: number, public next: Node | null = null) {} }
class Label { constructor(readonly text: string | null = 'none') {} show(): string { return String(this.text); } }
function greet(name: string | null = 'you'): string { return 'hi ' + name; }
function add(a: number, b: number | undefined = 10): number { return a + b; }
export function lists(): string {
  const list = new Node(1, new Node(2, new Node(3)));
  let out = '';
  for (let n: Node | null = list; n; n = n.next) out += n.value;
  return out;
}
export function labels(): string {
  return new Label().show() + new Label(null).show() + new Label('x').show() + new Label(undefined).show()
    + greet() + greet(null) + greet('bo') + greet(undefined) + add(1) + add(1, undefined) + add(1, 2);
}
`;

test('defaults of parameters that may be null', async t => {
  await compareStrings(t, NULLABLE, ['lists', 'labels']);
});

// A function that may throw, given for a parameter with a default or its default.
test('parameters that default to a function take functions that throw', t => compareStrings(t, `
type Each = (text: string) => number;
const plain = (text: string): number => text.length;
function failing(text: string): number { if (text === 'bad') throw new RangeError('no ' + text); return 1; }
function a(text: string, each: Each = item => item.length * 2): number { return each(text) + each('ab'); }
function b(text: string, each: Each = plain): number { return each(text); }
function c(text: string, each: Each = failing): number { return each(text); }
function d(text: string, each: Each = item => { if (item === 'bad') throw new Error('d'); return 5; }): number { return each(text); }
const attempt = (run: () => number): string => { try { return String(run()); } catch (error) { return String(error); } };
const thrower: Each = text => { throw new TypeError(text); };
interface Layout { adapt: (size: number, note?: (text: string) => void) => number }
function adapt(size: number, note: (text: string) => void = () => {}): number { note('n' + size); return size * 10; }
export function held(): string {
  const noted: string[] = [];
  const all: Layout[] = [{ adapt }, { adapt: size => size }];
  return all.map(layout => layout.adapt(2, text => { noted.push(text); })).join() + noted.join();
}
export function run(): string {
  return attempt(() => a('xyz')) + '|' + attempt(() => a('xyz', thrower)) + '|' + attempt(() => a('q', failing)) + '|' + attempt(() => b('four'))
    + '|' + attempt(() => b('bad', failing)) + '|' + attempt(() => b('x', undefined)) + '|' + attempt(() => c('ok')) + '|' + attempt(() => c('bad'))
    + '|' + attempt(() => c('bad', plain)) + '|' + attempt(() => d('bad')) + '|' + attempt(() => d('fine')) + '|' + attempt(() => d('t', thrower));
}
`, ['run', 'held']));

// An object made of an instance where an interface is expected has the interface's members alone.
const MADE = `class Key { label = 'l'; constructor(readonly title: string) {} say(): string { return this.label + this.title; } }
interface Says { say: () => string; more?: string }
class Held { constructor(readonly m: Says) {} }
`;
test('tests of the members of an instance given as an interface', async t => {
  await compareStrings(t, MADE + "export function run(): string { const { m } = new Held(new Key('t')); return m.say() + ('say' in m) + ('more' in m); }\n", ['run']);
  await rejects(t, [
    ['a member the interface lacks', MADE + "export function run(): string { const { m } = new Held(new Key('t')); return String('title' in m); }", /may be an instance of Key given where a Says is expected/u],
    ['an own member', MADE + "export function run(): string { const { m } = new Held(new Key('t')); return String(Object.hasOwn(m, 'say')); }", /may be an instance of Key given where a Says is expected/u],
  ]);
});
