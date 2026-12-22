// Source shapes that Clippy reports although the compiled program behaves as the source does:
// generated functions allow those lints (native/src/emitter/lints.rs), so they build with
// -D warnings. compareStrings checks each program with clippy-driver -Dwarnings.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SHAPES = `
function nested(x: number): number { let r = 0; if (x > 0) { if (x > 1) { r = 1; } } return r; }
function either(x: number): boolean { return !(x !== 1) && !!x && (x > 1 || x === 1) && !(x < 0); }
function nothing(x: number, xs: number[]): number { if (xs.length === 0) {} if (x === 1) {} else { x = 2; } return x; }
function returns(x: number): void { if (x) { return; } else { return; } }
export function shapes(): string {
  returns(1);
  return \`\${nested(2)} \${either(1)} \${nothing(1, [])} \${nothing(3, [1])}\`;
}
`;

test('lint-prone source shapes build with Clippy warnings denied', t => compareStrings(t, SHAPES, ['shapes']));
