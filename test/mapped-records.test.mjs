import { test } from "node:test";
import { compareStrings } from "./support/compare.mjs";

// Partial, Required, Readonly, Pick and Omit of a program type are records of the mapped fields.
test("library mapped record types match JavaScript", async t => {
  await compareStrings(t, "interface Limits { maxRecords: number; maxBytes: number; label: string }\nconst DEFAULTS: Limits = { maxRecords: 10, maxBytes: 100, label: 'x' };\nfunction resolve(limits: Partial<Limits> = {}): Limits {\n  return { maxRecords: limits.maxRecords ?? DEFAULTS.maxRecords, maxBytes: limits.maxBytes ?? DEFAULTS.maxBytes,\n    label: limits.label ?? DEFAULTS.label };\n}\nfunction pick(p: Pick<Limits, 'label'>, o: Omit<Limits, 'label'>): string { return p.label + o.maxBytes; }\nexport function main(): string {\n  const a = resolve();\n  const b = resolve({ maxBytes: 5 });\n  return `${a.maxRecords},${a.maxBytes},${a.label},${b.maxRecords},${b.maxBytes},${b.label}` + pick({ label: 'q' }, { maxRecords: 1, maxBytes: 2 });\n}\n", ["main"]);
});
