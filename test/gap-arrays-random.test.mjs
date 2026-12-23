// Random programs over arrays held in records, written at any index (src/gap-arrays.mjs). Each
// program performs a fixed random choice of operations on two boxes that may share their array, in
// an order drawn at run time by a generator Node and Rust compute alike, and prints both after
// every step.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Elements of each kind: a random value, comparators, a number made of one and a test of one.
const KINDS = {
  number: { type: 'number', value: 'num()', up: '(x, y) => x - y', down: '(x, y) => y - x', key: 'x * 2', test: 'x > 4', show: "x + '!'" },
  string: { type: 'string', value: 'str()', up: '(x, y) => x < y ? -1 : x > y ? 1 : 0', down: '(x, y) => x > y ? -1 : x < y ? 1 : 0', key: 'x.length', test: 'x.length > 1', show: "x + '!'" },
  record: { type: 'P', value: '{ a: num(), s: str() }', up: '(x, y) => x.a - y.a', down: '(x, y) => y.a - x.a', key: 'x.a * 2', test: 'x.a > 4', show: 'x.a + x.s' },
  nullable: { type: 'number | null', value: '(num() > 7 ? null : num())', key: '(x ?? -1) * 2', test: 'x !== null && x > 4', show: "x + '!'" },
};
// `b` and `b2` are the boxes, `i` an index that may be negative or no integer, `k` one from 0 to 6,
// `w` a value.
const operations = ({ up, down, key, test: passes }, kind) => [
  'b.v[i] = w;', 'b.v[i] = w;', 'b.v.push(w);', 'b.v.splice(k, 1);', 'b.v.splice(k, 0, w);', 'const c = b.v.splice(k, 2, w); out.push(JSON.stringify(c));',
  'out.push(show(b.v.pop()));', 'out.push(show(b.v.shift()));', 'out.push(String(b.v.unshift(w)));', 'out.push(show(b.v[i]));', 'out.push(show(b.v.at(i)));',
  'b = { v: [...b.v] };', 'b = { ...b, v: b.v.slice() };', 'b = { v: b.v.slice(k, k + 5) };', 'b = { v: b.v.slice(-k) };', 'b = { v: [w, ...b.v, w] };',
  'const c = b.v.slice(); c[i] = w; b = { v: c };', 'const c = [...b.v]; c[k] = w; b = { ...b, v: c };', 'const t = b; b = b2; b2 = t;', 'b2 = { ...b };',
  'b = { v: [...b.v, ...b2.v].slice(0, 9) };', 'b2.v.push(...b.v.slice(0, 2));', 'b.v.length = k;', 'if (b.v.length > 2) b.v.length -= 2;', 'delete b.v[k];',
  `out.push(b.v.map(x => ${key}).join());`, `const c = b.v.map(x => ${key}); let n = 0; c.forEach(() => { n++; }); out.push(n + '/' + c.length);`,
  `out.push(String(b.v.filter(x => ${passes}).length));`, `b = { v: b.v.filter(x => !(${passes})) };`, `out.push([b.v.some(x => ${passes}), b.v.every(x => ${passes})].join());`,
  `let n = 0; b.v.forEach((x, j) => { n += j; if (${passes}) n++; }); out.push(String(n));`, `out.push(String(b.v.reduce((a: number, x) => a + (${key}), 0)));`,
  `out.push(String(b.v.reduceRight((a: number, x) => a + (${key}), 0)));`, `out.push(b.v.flatMap(x => [${key}, 1]).join());`,
  'out.push(String(b.v.findIndex(x => x === undefined)));', "let n = ''; for (const x of b.v) n += x === undefined ? 'u' : 'd'; out.push(n);",
  'let n = 0; for (const [j, x] of b.v.entries()) if (x !== undefined) n += j; out.push(String(n));',
  `b.v.forEach((x, j) => { if (${passes}) b2.v[j] = x; });`, 'for (let j = 0; j < Math.min(b.v.length, 20); j++) { const x = b.v[j]; if (x === undefined) continue; b2.v[j + 1] = x; }',
  `out.push([...b.v].map(x => ${key}).join());`, `out.push(String([...b.v, w].reduce((a: number, x) => a + (${key}), 0)));`,
  `const c = [...b.v].filter(x => !(${passes})); let n = 0; c.forEach(() => { n++; }); out.push(n + '/' + c.length);`,
  ...(up ? [`b.v.sort(${up});`, `b.v.sort(${down});`, `const c = b.v.sort(${up}); c[k] = w; out.push(JSON.stringify(b.v));`, `b2 = { v: b.v.slice().sort(${up}) };`,
    `const c = [...b.v].sort(${down}); out.push(JSON.stringify(c)); b = { v: c };`, `out.push([...b.v].sort(${down}).slice(0, 3).map(x => ${key}).join('/'));`] : []),
  ...(kind === 'record' ? [] : ["out.push(b.v.join('|'));", 'out.push([b.v.indexOf(w), b.v.lastIndexOf(w), b.v.includes(w)].join());']),
  ...(kind === 'number' ? ['b.v[i]! += 3;', 'b.v[i] = (b.v[i] ?? 0) + 1;', 'b.v[k]!++;', 'b.v[k] ??= w;', 'b.v.sort();', 'out.push(Math.max(...b.v) + "/" + Math.min(...b.v, 5));',
    'let n = 0; for (const x of b.v) n += x; out.push(String(n));', 'let n = 0; for (let j = 0; j < b.v.length; j++) if (b.v[j]! > 3) n++; out.push(String(n));'] : []),
  ...(kind === 'string' ? ["b.v[i]! += 'z';", 'let n = ""; for (const x of b.v) n += x; out.push(n);', 'b.v.sort();'] : []),
];

function program(kind, seed) {
  let state = seed;
  const random = () => { state = state * 48271 % 2147483647; return state / 2147483647; };
  const element = KINDS[kind];
  const chosen = ['b.v[i] = w;', ...operations(element, kind).filter(() => random() < [0.15, 0.35, 0.6][seed % 3])];
  // Programs with even seeds also write and read plain properties.
  const other = seed % 2 === 0 ? '[-1, 0.5, NaN, -3, 1e10 + 0.5][Math.floor(rand() * 5)]!' : 'Math.floor(rand() * 9)';
  return `interface P { a: number; s: string }
interface B { v: (${element.type})[]; }
let state = ${seed};
const rand = (): number => { state = (state * 48271) % 2147483647; return state / 2147483647; };
const num = (): number => Math.floor(rand() * 9) + 1;
const str = (): string => 'abcdefgh'.slice(num() % 5, 5 + num() % 3);
const show = (x: ${element.type} | undefined): string => x === undefined ? 'undefined' : ${element.show};
const seen = (b: B): string => { let s = ''; b.v.forEach((_x, j) => { s += j + ','; }); return s + '#' + b.v.length; };
function step(op: number, b: B, b2: B, out: string[]): [B, B] {
  const k = Math.floor(rand() * 7);
  const i: number = rand() < 0.3 ? ${other} : Math.floor(rand() * 9);
  const w: ${element.type} = ${element.value};
  if (b.v.length > 40) b = { v: b.v.slice(0, 5) };
  if (b2.v.length > 40) b2 = { v: b2.v.slice(0, 5) };
  switch (op) {
${chosen.map((text, n) => `    case ${n}: { ${text} break; }`).join('\n')}
  }
  void i; void w; void k;
  return [b, b2];
}
export function run(): string {
  const all: string[] = [];
  for (let round = 0; round < 60; round++) {
    let b: B = { v: [${element.value}, ${element.value}] };
    let b2: B = { v: [${element.value}] };
    const out: string[] = [];
    for (let n = 0; n < 14; n++) {
      const op = Math.floor(rand() * ${chosen.length});
      try { const [x, y] = step(op, b, b2, out); b = x; b2 = y; } catch (e) { out.push((e as Error).name + (e as Error).message); }
      out.push(op + ':' + seen(b) + JSON.stringify(b.v) + seen(b2));
    }
    all.push(out.join(' '));
  }
  return all.join('\\n');
}
`;
}

const COUNT = Number(process.env.TS_TO_RUST_RANDOM_PROGRAMS ?? 2);
for (const kind of Object.keys(KINDS)) {
  for (let n = 0; n < COUNT; n++) {
    const seed = n * 5 + 4 + kind.length;
    test(`random changes of ${kind} arrays written at any index match Node (seed ${seed})`, t => compareStrings(t, program(kind, seed), ['run']));
  }
}
