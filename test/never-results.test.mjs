import { test } from "node:test";
import { compareStrings } from "./support/compare.mjs";

// Functions typed `never` (they always throw) return Rust `Result<Infallible, _>`; a call
// diverges (`match f()? {}`), so it can stand for a value of any type and ends a path.
test("never-returning functions match JavaScript", async t => {
  await compareStrings(t, "class ParseError extends Error {\n  constructor(message: string) { super(message); this.name = 'ParseError'; }\n}\nfunction fail(message: string): never { throw new ParseError(message); }\nconst reject = (code: number): never => { throw new RangeError('code ' + code); };\nfunction pick(values: readonly number[], i: number): number {\n  const v = values[i] ?? fail('missing ' + i);\n  if (v < 0) reject(v);\n  return v > 100 ? fail('big') : v * 2;\n}\nfunction last(values: readonly number[]): number {\n  if (values.length > 0) return values[values.length - 1]!;\n  fail('empty');\n}\nfunction attempt(values: readonly number[], i: number): string {\n  try {\n    return String(pick(values, i)) + '/' + String(last(values));\n  } catch (e) {\n    return String(e);\n  }\n}\nfunction spin(): never { let i = 0; for (;;) { i = (i + 1) % 7; } }\nexport function neverCalled(flag: boolean): number { if (flag) spin(); return 1; }\nexport function main(): string {\n  const xs = [1, -2, 300];\n  return [attempt(xs, 0), attempt(xs, 1), attempt(xs, 2), attempt(xs, 5), attempt([], 0)].join(' ');\n}\n", ["main"]);
});

// The statements after a `never` value cannot run: the generated function allows that lint.
test("values of calls that never return, used by the statements after them", async t => {
  await compareStrings(t, `
function fail(): never { throw new Error('direct'); }
export function declared(): string {
  let out = 'a';
  try { const v: string = fail(); out += v; } catch (e) { out += (e as Error).message; }
  return out;
}
export function immediate(): string {
  let out = 'a';
  try { const v: string = (() => { throw new Error('now'); })(); out += v; } catch (e) { out += (e as Error).message; }
  return out;
}
export function forwarded(): string {
  const stop = (): never => { throw new Error('later'); };
  try { (() => stop())(); } catch (e) { return (e as Error).message; }
  return 'unreached';
}
class Loader {
  load(): string {
    const stop = (): never => { throw new Error('method'); };
    try { const v: number = stop(); return 'n' + v; } catch (e) { return (e as Error).message; }
  }
}
export function method(): string { return new Loader().load(); }
`, ["declared", "immediate", "forwarded", "method"]);
});

// `!` stands for the value of any type, but not for a reference to one.
test("a call that never returns is passed for a parameter taken by reference", async t => {
  await compareStrings(t, `
class Box { constructor(public n: number) {} }
interface Rec { a: number; b: string }
function fail(what: string): never { throw new RangeError(what); }
function box(b: Box): number { return b.n; }
function rec(r: Rec): string { return r.b + r.a; }
function text(t: string): number { return t.length; }
function list(l: number[]): number { return l.length; }
function push(l: number[]): number { l.push(1); return l.length; }
function bytes(l: Uint8Array): number { return l.length; }
function union(l: Uint8Array | string): number { return l.length; }
function opt(l?: Box): number { return l ? l.n : 0; }
function dict(l: Record<string, number>): number { return Object.keys(l).length; }
function many(b: Box, t: string, l: number[]): number { return b.n + t.length + l.length; }
function one(which: number): number {
  switch (which) {
    case 0: return box(fail('box'));
    case 1: return text(rec(fail('rec')));
    case 2: return text(fail('text'));
    case 3: return list(fail('list'));
    case 4: return push(fail('push'));
    case 5: return bytes(fail('bytes'));
    case 6: return union(fail('union'));
    case 7: return opt(fail('opt'));
    case 8: return dict(fail('dict'));
    case 9: return many(new Box(1), 'ab', fail('third'));
    case 10: return many(new Box(1), fail('second'), [1]);
    default: return many(new Box(1), 'ab', [1]) + box(new Box(3)) + text(rec({ a: 1, b: 'x' })) + list([1]) + push([]) + bytes(new Uint8Array(2)) + union('abc') + opt() + dict({ a: 1 });
  }
}
export function main(): string {
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    try { out.push(String(one(i))); } catch (e) { out.push(e instanceof RangeError ? e.message : 'other'); }
  }
  return out.join(',');
}
`, ["main"]);
});
