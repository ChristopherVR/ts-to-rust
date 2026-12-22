import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('instanceof of an unknown parameter given Errors, objects and primitives', t => matchesNode(t, `
class Custom extends Error { code = 3; }
function describe(error: unknown): string {
  if (error instanceof Custom) return \`custom \${error.code}\`;
  if (error instanceof RangeError) return 'range';
  if (error instanceof Error) return \`\${error.name}: \${error.message}\`;
  return \`non-error: \${JSON.stringify(error)}\`;
}
let count = 0;
function next(): string { count += 1; return 'x'; }
export function run(): string {
  const out = [describe(new Error('a')), describe('text'), describe(42), describe(new RangeError('r')),
    describe(new Custom('c')), describe(next()), describe(true)];
  return out.join() + count;
}
`));

test('instanceof Error of an unknown parameter without Error classes', t => matchesNode(t, `
function describe(error: unknown): string {
  if (error instanceof Error) return \`\${error.name}: \${error.message}\`;
  return \`non-error: \${JSON.stringify(error)}\`;
}
export function run(): string {
  return [describe(new TypeError('a')), describe('text'), describe(1)].join();
}
`));

test('instanceof of dynamic values holding plain objects', t => matchesNode(t, `
class Custom extends Error { code = 3; }
function describe(error: unknown): string {
  if (error instanceof TypeError) return 'type';
  if (error instanceof Custom) return \`custom \${error.code}\`;
  if (error instanceof Error) return error.message;
  return \`non-error: \${JSON.stringify(error)}\`;
}
export function run(): string {
  const values: unknown[] = [{ code: 7 }, { name: 'TypeError', message: 'm' }, 'text', 4, null, [1]];
  for (const thrown of [new Error('e'), new TypeError('t'), new Custom('c')]) {
    try { throw thrown; } catch (e) { values.push(e); }
  }
  return values.map(describe).join();
}
`));
