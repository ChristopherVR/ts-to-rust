import { test } from "node:test";
import { compareStrings, rejects } from "./support/compare.mjs";

// A function may return a function value that captures nothing (a module function or a
// non-capturing arrow): it is a Rust `fn` pointer, called directly or through `?.()`.
test("returned function values match JavaScript", async t => {
  await compareStrings(t, "type Op = (data: readonly number[]) => number;\nfunction sum(data: readonly number[]): number { return data.reduce((a, b) => a + b, 0); }\nfunction count(data: readonly number[]): number { return data.length; }\nconst OPS: Readonly<Record<'sum' | 'count', Op>> = { sum: sum, count: count };\nfunction opFor(name: string): Op | undefined {\n  return name === 'sum' || name === 'count' ? OPS[name] : undefined;\n}\nfunction pick(flag: boolean): Op {\n  if (flag) return sum;\n  return (data) => data.length * 10;\n}\nexport function main(): string {\n  const xs = [1, 2, 3];\n  return `${opFor(\"sum\")?.(xs) ?? -1},${opFor(\"count\")?.(xs) ?? -1},${opFor(\"x\")?.(xs) ?? -1},${pick(true)(xs)},${pick(false)(xs)}`;\n}\n", ["main"]);
});

// A returned closure that captures state, or a returned function parameter, is an owned function
// value (see owned-function-values.test.mjs); one taking functions fails closed.
test("returned closures taking function values fail closed", async t => {
  await rejects(t, [
    ["a returned closure taking a function", "type Op = (f: (x: number) => number) => number;\nfunction caller(n: number): Op { return (f) => f(n); }\nexport function main(): string { return String(caller(2)(x => x)); }\n", /unsupported result type/u],
  ]);
});
