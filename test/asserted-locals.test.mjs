// `const x = (a ?? b)!` in a `try` block with a `catch` clause (src/asserted-locals.mjs).
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a constant asserted in a try block throws where its properties are used, as in Node.js', t => compareStrings(t, `
class Node { constructor(public name: string, public next?: Node, public n = 0) {} label(s: string): string { return s + this.name; } }
interface Rec { id: string; kind: 'a' | 'b'; b?: number }
function read(left: Node | undefined, right: Node | null): string {
  const log: string[] = [];
  try {
    const source = (right ?? left)!;
    log.push('made');
    if (log.length > 5) return source.label('never');
    log.push(source.name, source.label('#'));
    source.n += 2;
    return log.join() + source.n;
  } catch (error) { return log.join() + (error instanceof Error ? error.name + ': ' + error.message : 'other'); }
}
function write(x: Node | undefined): string {
  try { const node = (x)!; node.n = 5; return 'set' + node.n; } catch (error) { return String(error); }
}
function rec(r: Rec | null): string {
  try { const own = (r)!; if (own.kind === 'a') return own.id; return own.kind + own.b; } catch (error) { return String(error); }
}
function unused(x: Node | undefined): string { try { const own = x!; return [1].map(() => own.name).join(); } catch { return 'caught'; } }
export function main(): string {
  const a = new Node('a');
  return [read(undefined, null), read(a, null), read(undefined, new Node('b')), a.n, write(undefined), write(a), rec(null), rec({ id: 'i', kind: 'a' }), rec({ id: 'i', kind: 'b', b: 3 }), unused(undefined), unused(a)].join('|');
}
`, ['main']));

test('a constant asserted in a try block and used as a whole fails at conversion', async t => {
  await rejects(t, [
    ['returned', 'interface P { text: string }\nexport function f(a: P | undefined): string { const g = (): P => { try { const p = (a)!; return p; } catch { return { text: "" }; } }; return g().text; }\n', /a non-null assertion inside a try block with a catch clause is unsupported/u],
  ]);
});
