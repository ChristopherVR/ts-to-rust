import { test } from "node:test";
import { compareStrings } from "./support/compare.mjs";

// Functions typed `never` (they always throw) return Rust `Result<Infallible, _>`; a call
// diverges (`match f()? {}`), so it can stand for a value of any type and ends a path.
test("never-returning functions match JavaScript", async t => {
  await compareStrings(t, "class ParseError extends Error {\n  constructor(message: string) { super(message); this.name = 'ParseError'; }\n}\nfunction fail(message: string): never { throw new ParseError(message); }\nconst reject = (code: number): never => { throw new RangeError('code ' + code); };\nfunction pick(values: readonly number[], i: number): number {\n  const v = values[i] ?? fail('missing ' + i);\n  if (v < 0) reject(v);\n  return v > 100 ? fail('big') : v * 2;\n}\nfunction last(values: readonly number[]): number {\n  if (values.length > 0) return values[values.length - 1]!;\n  fail('empty');\n}\nfunction attempt(values: readonly number[], i: number): string {\n  try {\n    return String(pick(values, i)) + '/' + String(last(values));\n  } catch (e) {\n    return String(e);\n  }\n}\nfunction spin(): never { let i = 0; for (;;) { i = (i + 1) % 7; } }\nexport function neverCalled(flag: boolean): number { if (flag) spin(); return 1; }\nexport function main(): string {\n  const xs = [1, -2, 300];\n  return [attempt(xs, 0), attempt(xs, 1), attempt(xs, 2), attempt(xs, 5), attempt([], 0)].join(' ');\n}\n", ["main"]);
});
