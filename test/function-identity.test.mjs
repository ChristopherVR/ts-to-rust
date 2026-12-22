import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Function values compare by identity, as in JavaScript: each evaluation of an arrow makes a
// new function, and every value of a module function is the same function.
const SOURCE = `
function one(): number { return 1; }
function two(): number { return 1; }
function inc(x: number): number { return x + 1; }
class Holder { f: () => number = one; g: () => number = one; h: (x: number) => number = inc; }
export function fields(): string {
  const h = new Holder();
  const k = h.f;
  return [h.f === h.g, h.f === k, h.f !== one, h.f === two, h.h === inc].join();
}
export function arrays(): string {
  let n = 0;
  const x = () => { n++; return n; };
  const y = () => 0;
  const fs: Array<() => number> = [x, y, x];
  return [fs[0] === fs[2], fs[0] === fs[1], fs[0] === x, fs.indexOf(y), fs.includes(x), fs.lastIndexOf(x), fs.includes(() => 0)].join();
}
export function declared(): string {
  function inner() { return 2; }
  const fs = [inner, inner];
  return String(fs[0] === fs[1]) + String(fs.indexOf(inner));
}
export function sets(): string {
  const s = new Set<() => number>();
  const f = () => 1;
  const g = () => 1;
  s.add(f); s.add(f); s.add(g);
  const size = s.size;
  s.delete(f);
  let total = '';
  for (const fn of s) total += fn();
  return [size, s.size, s.has(f), s.has(g), total].join();
}
function show(): void {}
export function maps(): string {
  const m = new Map<() => void, number>();
  m.set(show, 1); m.set(show, 2);
  const f = () => {};
  m.set(f, 3);
  return [m.size, m.get(show), m.get(f), m.has(() => {})].join();
}
type Listener = (value: number) => void;
function remove(list: Listener[], listener: Listener): void {
  const index = list.indexOf(listener);
  if (index >= 0) list.splice(index, 1);
}
class Bus {
  private listeners: Listener[] = [];
  on(listener: Listener): this { this.listeners.push(listener); return this; }
  off(listener: Listener): void { remove(this.listeners, listener); }
  emit(value: number): void { this.listeners.forEach(listener => listener(value)); }
}
export function listeners(): string {
  const bus = new Bus();
  const seen: number[] = [];
  const a = (v: number) => { seen.push(v); };
  const b = (v: number) => { seen.push(v * 10); };
  bus.on(a).on(b);
  bus.emit(1);
  bus.off(a);
  bus.emit(2);
  bus.off(a);
  bus.emit(3);
  return seen.join();
}
`;

test('function values compare by identity as in Node.js', t => compareStrings(t, SOURCE,
  ['fields', 'arrays', 'declared', 'sets', 'maps', 'listeners']));

test('comparing function values in a program that remakes some of them fails', t => rejects(t, [
  ['a method passed to a function of the program', `class A { m(): number { return 1; } }
function keep(f: () => number): Array<() => number> { return [f]; }
export function f(): string { const a = new A(); const x = keep(a.m); const y = keep(a.m); return String(x[0] === y[0]); }`,
    /compiled value is a new function|comparing function values is unsupported/u],
  ['a function with a default used as a value', `function d(x = 1): number { return x; }
export function f(): string { const a: Array<(x?: number) => number> = [d, d]; return String(a[0] === a[1]); }`,
    /comparing function values is unsupported/u],
]));
