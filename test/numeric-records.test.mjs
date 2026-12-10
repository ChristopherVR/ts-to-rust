import { test } from "node:test";
import { compareStrings } from "./support/compare.mjs";

// Numeric-keyed records are JavaScript objects whose keys are the numbers converted to property
// names (ToString), in JavaScript property order.
test("Record<number, T> dictionaries match JavaScript", async t => {
  await compareStrings(t, "const NAMES: Readonly<Record<number, string>> = { 0: 'none', 1: 'single', 0x10: 'hex', 1.5: 'half', 1e3: 'k', 2: 'two' };\nfunction name(n: number): string {\n  return NAMES[n] ?? `type${n}`;\n}\nexport function main(): string {\n  const seen: Record<number, number> = {};\n  seen[3] = 1;\n  seen[-0] = 2;\n  seen[0.1 + 0.2] = 3;\n  seen[1] = 4;\n  return [0, 1, 16, 1.5, 1000, 2, 7, -0, NaN].map(name).join(',') + ' ' + Object.keys(NAMES).join('|')\n    + ' ' + Object.keys(seen).join('|') + ' ' + (seen[0] ?? -1) + (seen[0.30000000000000004] ?? -1);\n}\n", ["main"]);
});
