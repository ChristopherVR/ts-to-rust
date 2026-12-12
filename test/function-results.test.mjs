import { test } from "node:test";
import { compareStrings } from "./support/compare.mjs";

// A function may return a function value that captures nothing (a module function or a
// non-capturing arrow): it is a Rust `fn` pointer, called directly or through `?.()`.
test("returned function values match JavaScript", async t => {
  await compareStrings(t, "type Op = (data: readonly number[]) => number;\nfunction sum(data: readonly number[]): number { return data.reduce((a, b) => a + b, 0); }\nfunction count(data: readonly number[]): number { return data.length; }\nconst OPS: Readonly<Record<'sum' | 'count', Op>> = { sum: sum, count: count };\nfunction opFor(name: string): Op | undefined {\n  return name === 'sum' || name === 'count' ? OPS[name] : undefined;\n}\nfunction pick(flag: boolean): Op {\n  if (flag) return sum;\n  return (data) => data.length * 10;\n}\nexport function main(): string {\n  const xs = [1, 2, 3];\n  return `${opFor(\"sum\")?.(xs) ?? -1},${opFor(\"count\")?.(xs) ?? -1},${opFor(\"x\")?.(xs) ?? -1},${pick(true)(xs)},${pick(false)(xs)}`;\n}\n", ["main"]);
});

test("returned closures and fields accept callbacks and keep their captures", async t => {
  await compareStrings(t, `
type Op = (f: (x: number) => number) => number;
function caller(n: number): Op { return (f) => f(n); }
class B {
  map: Op | undefined;
  n = 1;
  read(): () => number { return () => ++this.n; }
}
export function receiver(): string {
  const b = new B();
  const read = b.read();
  b.n = 4;
  return String(read()) + b.n;
}
export function main(): string { return String(caller(2)(x => x)); }
export function field(): string {
  const b = new B();
  const before = b.map ? 1 : 0;
  b.map = caller(7);
  const factor = 3;
  return String(before) + '/' + b.map(x => x * factor);
}
`, ["main", "field", "receiver"]);
});
