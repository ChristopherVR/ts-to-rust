// Functions declared after the code that uses them, functions that use each other, and function
// variables that change.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const same = (name, source) => test(name, t => compareStrings(t, source, ['main']));

same('a declaration below the statements that call it', `
export function main(): string {
  let k = 3;
  const first = twice(2);
  const later = (): string => twice(5);
  k++;
  return first + ',' + later() + ',' + list(3).join('');
  function twice(x: number): string { return String(x * k); }
  function list(n: number): number[] { return n === 0 ? [] : [...list(n - 1), n * k]; }
}
`);
same('functions that call each other', `
export function main(): string {
  let steps = 0;
  function even(x: number): boolean { steps++; return x === 0 ? true : odd(x - 1); }
  function odd(x: number): boolean { steps++; return x === 0 ? false : even(x - 1); }
  const ping = (n: number): string => { steps += 10; return n > 0 ? pong(n - 1) : 'ping'; };
  const pong = (n: number): string => { steps += 100; return n > 0 ? ping(n - 1) : 'pong'; };
  return [even(7), odd(7), ping(3), pong(3), steps].join();
}
`);
same('a function of a loop body holds the variables of its turn', `
export function main(): string {
  const all: (() => string)[] = [];
  for (let i = 0; i < 3; i++) {
    const base = i * 10;
    const show = (): string => part(1);
    all.push(show);
    function part(n: number): string { return n > 2 ? String(base + i) : part(n + 1) + n; }
  }
  return all.map(f => f()).join();
}
`);
same('a callback given before the constant it reads has a value', `
interface Timers { set(f: () => void): unknown; clear(h: unknown): void }
export function main(): string {
  const log: string[] = [];
  let wake: (() => void) | null = null;
  const timers: Timers = {
    set: f => { log.push('set'); if (log.length > 5) f(); return log.length > 2 ? undefined : 'h' + log.length; },
    clear: h => { log.push('clear' + String(h)); },
  };
  const sleep = (): void => {
    const handle = timers.set(done);
    function done(): void { timers.clear(handle); wake = null; }
    wake = done;
  };
  sleep(); wake!(); sleep(); wake!(); sleep();
  try { sleep(); } catch (e) { log.push(String(e)); }
  return log.join();
}
`);
same('variables holding a function that is replaced', `
export function main(): string {
  const log: string[] = [];
  let f = (x: number): number => x + 1;
  const g = f;
  const swap = (): void => { const old = f; f = x => old(x) * 2; };
  swap(); swap();
  log.push(String(f(1)), String(f === g), String(g(1)));
  let h: (s: string) => string;
  if (log.length > 2) h = s => s + '!'; else h = s => s;
  const o = { f, h };
  f = x => x;
  log.push(String(o.f(3)), o.h('b'), String(f(3)));
  let once: ((n: number) => void) | undefined;
  once = n => { log.push('once' + n); once = undefined; };
  once?.(1); once?.(2);
  let wake: (() => void) | null = () => { log.push('w'); };
  const w = wake as (() => void) | null; wake = null; w?.();
  log.push(String(wake === null));
  return log.join();
}
`);
