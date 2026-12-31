import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Function types with optional parameters (`(name: string, value?: string) => string`): a call
// that leaves one out passes undefined. Closures may default such parameters, and module
// functions with optional or defaulted parameters can be used as values of these types.
const SOURCE = `
type Fmt = (name: string, value?: string) => string;
function apply(f: Fmt, n: string): string { return f(n) + f(n, 'v'); }
interface Holder { readonly fmt: Fmt }
function make(prefix: string): Holder { return { fmt: (name, value = prefix) => name + '=' + value }; }
export function optional(): string {
  const text = (name: string, value = '') => '<' + name + '>' + value + '</' + name + '>';
  const opt = (name: string, value?: number): string => name + (value === undefined ? '?' : String(value));
  const h = make('P');
  return [text('a'), text('b', 'x'), opt('c'), opt('d', 4), apply(text, 'q'), h.fmt('k'), h.fmt('k', 'w'), apply(h.fmt, 'z')].join(' ');
}
function modFmt(name: string, value?: string): string { return name + (value ?? '-'); }
function defFmt(name: string, value = 'd'): string { return name + value; }
export function moduleValues(): string {
  const stored: Holder = { fmt: defFmt };
  return [apply(modFmt, 'm'), apply(defFmt, 'n'), stored.fmt('s')].join(' ');
}

// Optional collection locals without an initializer start as undefined.
export function tup(n: number): string {
  let last: [number, number] | undefined;
  let other: [number, number] | undefined, more: [string, number] | undefined;
  for (let i = 0; i < n; i++) {
    if (last) other = [last[0] + i, last[1] * 2];
    last = [i, i + 1];
    more = ['m', i];
  }
  return String(last?.[0]) + ':' + (other ? other[0] + other[1] : 'none') + (more ? more[0] : '');
}
export function tuples(): string { return tup(0) + ' ' + tup(3); }
function optionalList(enabled: boolean): string {
  let values: number[] | undefined;
  if (enabled) {
    values = [1, 2];
  }
  return String(values?.[0]);
}
export function collections(): string {
  let untouched: [string, number] | undefined;
  return optionalList(false) + ':' + optionalList(true) + ':' + String(untouched === undefined);
}

// Module data that only stores functions does not run them while it is built, so they may
// use module state.
let calls = 0;
function counted(n: number): number { calls++; return n * 2; }
function plain(n: number): number { return n + 1; }
const TABLE: Readonly<Record<string, (n: number) => number>> = { counted: counted, plain: plain };
export function table(): string {
  const a = TABLE['counted']!(3);
  const b = TABLE['plain']!(3);
  return a + ',' + b + ',' + calls;
}
`;

test('optional function parameters, optional tuple locals and stored functions in module data', async t => {
  await compareStrings(t, SOURCE, ['optional', 'moduleValues', 'tuples', 'collections', 'table']);
});

test('optional stored callbacks preserve absence and propagate exceptions through borrowed calls', async t => {
  await compareStrings(t, `
    type Callback = (input: string) => string;
    type Hooks = { read: Callback | undefined };
    function run(fn: Callback | undefined, input: string): string {
      if (fn === undefined) return "none";
      return fn(input);
    }
    function read(input: string): string {
      if (input === "") throw new Error("empty");
      return input + "!";
    }
    function use(enabled: boolean, input: string): string {
      const hooks: Hooks = { read: enabled ? read : undefined };
      try { return run(hooks.read, input); }
      catch (error) { return error instanceof Error ? error.message : "unexpected"; }
    }
    export function check(): string {
      return use(true, "ok") + use(false, "") + use(true, "");
    }
  `, ['check']);
});

test('function values called without their required parameters fail closed', async t => {
  await rejects(t, [
    ['missing required', 'type F = (a: number, b?: number) => number;\nfunction call(f: F): number { return (f as unknown as (a?: number) => number)(); }\nexport function g(): number { return call((a, b = 1) => a + b); }',
      /required parameters|exactly its declared parameters|unsupported/u],
  ]);
});

test('an initializer may run a function that changes module state while loading', async t => {
  await compareStrings(t, `
    let n = 0;
    function next(): number { return ++n; }
    const A = [1, 5].map(next);
    export function run(): string { return A.join() + '/' + n + '/' + next() + '/' + n; }
  `, ['run']);
});
