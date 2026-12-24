type E = { t: 'a'; n: number } | { t: 'b'; s: string };
type U = 'x' | 'y';
type M = string | number;
function f(e: E): string { switch (e.t) { case 'a': return 'a' + e.n; case 'b': return e.s; default: { const never: never = e; throw new Error(String(never)); } } }
function g(e: E): string { switch (e.t) { case 'a': return 'a' + e.n; case 'b': return e.s; default: { const never: never = e; return `bad ${never}`; } } }
function h(e: E): string { switch (e.t) { case 'a': return 'a' + e.n; case 'b': return e.s; default: { const x: never = e; throw new Error(`Unhandled: ${JSON.stringify(x)}`); } } }
function assertNever(x: never): never { throw new Error('Unexpected: ' + JSON.stringify(x)); }
function assertNever2(x: never, msg = 'nope'): never { throw new Error(`${msg}: ${String(x)}`); }
function i(e: E): string { switch (e.t) { case 'a': return 'a' + e.n; case 'b': return e.s; default: return assertNever(e); } }
function j(u: U): number { if (u === 'x') return 1; if (u === 'y') return 2; return assertNever2(u); }
function k(u: M): number { if (typeof u === 'string') return 1; if (typeof u === 'number') return 2; const z: never = u; throw new TypeError('bad ' + z); }
export function main(): string { const out: string[] = []; const bad = JSON.parse('{"t":"c","n":1}') as E;
  for (const fn of [f, g, h, i]) { out.push(fn({ t: 'a', n: 1 }), fn({ t: 'b', s: 'q' })); }
  out.push(String(j('x') + j('y') + k(1) + k('s'))); return out.join('|') + (bad.t === 'a'); }
