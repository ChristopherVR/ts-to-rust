// TypeScript `namespace` blocks with values: a program that reads their members behaves as one
// declaring them where the block stands.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('namespace members: values, functions, state, classes, enums, types and nesting', async t => {
  await compareStrings(t, `
namespace Shapes {
  export interface Point { x: number; y: number }
  export const origin: Point = { x: 0, y: 0 };
  let counter = 0;
  export let last = '';
  export function next(): number { counter++; last = 'n' + counter; return counter; }
  export class Circle { constructor(public r: number) {} area(): number { return 3 * this.r * this.r; } }
  export enum Kind { A, B }
  export namespace Inner { export const depth = 2; export function twice(): number { return depth * next(); } }
}
namespace Units.Length { export const cm = 0.01; }
namespace Types { export interface P { x: number } export type Q = P; }
declare namespace Ambient { interface T { n: number } }
const log: string[] = [];
log.push('before');
namespace Setup { log.push('in'); export const table: number[] = []; for (let i = 0; i < 3; i++) table.push(i * i); }
log.push('after');
export function members(): string {
  const p: Shapes.Point = { x: 1, y: Shapes.origin.y };
  const c: Shapes.Circle = new Shapes.Circle(2);
  Shapes.next(); Shapes.next();
  const k: Shapes.Kind = Shapes.Kind.B;
  return \`\${p.x}\${p.y} \${c.area()} \${Shapes.last} \${k} \${Shapes.Kind[k]} \${Shapes.Inner.twice()} \${Shapes.Inner.depth} \${Units.Length.cm * 5}\`;
}
export function types(): string { const p: Types.Q = { x: 1 }; const t: Ambient.T = { n: 2 }; return String(p.x + t.n); }
export function order(): string { return log.join() + Setup.table.join(); }
`, ['members', 'types', 'order']);
});

test('a namespace merged with an enum, a function or a class adds members to it', async t => {
  await compareStrings(t, `
enum Color { Red, Green }
namespace Color { export function parse(s: string): Color { return s === 'r' ? Color.Red : Color.Green; } }
function greet(name: string): string { return 'hi ' + name + greet.suffix; }
namespace greet { export const suffix = '!'; }
class Box { constructor(public w: number) {} }
namespace Box { export const unit = new Box(1); export function of(w: number): Box { return new Box(w); } }
export function run(): string { return \`\${Color.parse('r')} \${Color.parse('g')} \${greet('a')} \${Box.unit.w + Box.of(3).w}\`; }
`, ['run']);
});

test('namespaces are exported and imported across modules', async t => {
  await compareStrings(t, `
import { Geo, Fmt } from './geo';
import * as lib from './geo';
import { Geo as G2 } from './barrel';
export { Fmt };
export namespace Api {
  export function run(): string { return Fmt.money(Geo.twice(Geo.unit)) + lib.Geo.Deep.d + lib.Fmt.money(1) + G2.unit.x; }
  export const version = 3;
}
export function run(): string { const p: Geo.P = { x: 5 }; const q: lib.Geo.P = p; return Api.run() + Api.version + Geo.twice(q); }
`, ['run'], { 'geo.ts': `
export namespace Geo {
  export interface P { x: number }
  export const unit: P = { x: 1 };
  export function twice(p: P): number { return p.x * 2; }
  export namespace Deep { export const d = 4; }
}
export namespace Fmt { export function money(n: number): string { return '$' + n.toFixed(2); } }
`, 'barrel.ts': "export * from './geo';\n" });
});

test('members keep their JavaScript names in console output, name and constructor.name', async t => {
  await compareStrings(t, `
import { inspect } from 'node:util';
namespace Geo {
  export class Shape { w = 1; }
  export class Failure extends Error { constructor(m: string) { super(m); this.name = new.target.name; } }
  export class Plain extends Error {}
  export function area(): number { return 2; }
  export const assigned = () => 1;
  const inner = () => 1;
  export function names(): string { return inner.name + inner(); }
}
export function run(): string {
  const s = new Geo.Shape();
  let caught = '';
  try { throw new Geo.Plain('p'); } catch (e) { caught = (e as Error).constructor.name; }
  return [inspect(s), s.constructor.name, Geo.Shape.name, String(new Geo.Failure('y')), caught, Geo.area.name,
    JSON.stringify(Geo.assigned.name), Geo.assigned() + Geo.area(), Geo.names(), inspect(new Geo.Plain('z')).split('\\n')[0]!].join('|');
}
`, ['run']);
});

test('uses of a namespace that would see its object, or see it too early, are refused', async t => {
  await rejects(t, [
    ['the object as a value', 'namespace N { export const a = 1; }\nexport function f(): string { return Object.values(N).join(); }', /using the namespace N as a value is unsupported/u],
    ['the keys of a namespace whose block is running', 'function names(): string { return Object.keys(N).join(); }\nnamespace N { export const a = 1; export const b = names(); }\nexport function f(): string { return N.b; }', /is being filled lists its names/u],
    ['a merged function as a value', 'function g(): void {}\nnamespace g { export const a = 1; }\nexport function f(): string { const h = g; return String(h.a); }', /g is declared with a namespace too/u],
    ['a load-time use before the block', 'const early = use();\nfunction use(): number { return N.a(); }\nnamespace N { export function a(): number { return 1; } }\nexport function f(): string { return String(early); }', /reaches namespace N before its block has run/u],
  ]);
});

const ALIASED = `
namespace Geometry {
  export namespace Shapes {
    export class Point { constructor(public x = 0, public y = 0) {} }
    export function distance(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }
  }
  export enum Unit { Meter = 1, Foot = 0.5 }
  export function toMeters(v: number, u: Unit): number { return v * u; }
  export const scale = 2;
  export let calls = 0;
  export function count(): void { calls++; }
}
import Shapes = Geometry.Shapes;
const G = Geometry;

export function listed(): string {
  const keys = Object.keys(Geometry);
  keys.push('x');
  return [keys.join(), Object.keys(Geometry).join(), Object.keys(Geometry.Shapes).join()].join(' ');
}
export function destructured(): string {
  const { toMeters, Unit, scale: s } = Geometry;
  return [toMeters(10, Unit.Foot), s, Shapes.distance(new Shapes.Point(), new Shapes.Point(3, 4))].join(' ');
}
export function aliased(): string {
  const g = Geometry;
  const ns: typeof Geometry.Shapes = Geometry.Shapes;
  const p = new ns.Point(1, 1);
  g.count();
  G.count();
  return [g.toMeters(1, g.Unit.Meter), g.scale, G.calls, ns.distance(p, new ns.Point()) > 1, p.x].join(' ');
}
`;

test('constants naming a namespace or its members', async t => {
  await compareStrings(t, ALIASED, ['listed', 'destructured', 'aliased']);
});

test('types-only namespaces nested inside a namespace with values', async t => {
  await compareStrings(t, `
import { Geo } from './geo';
namespace Local {
  export namespace Kinds {
    export type Pair = { a: number; b: number };
  }
  export const base: Kinds.Pair = { a: 2, b: 5 };
  export function sum(p: Kinds.Pair): number { return p.a + p.b; }
}
export function run(): string {
  const p: Geo.Types.Point = { x: 3, y: 4 };
  const s: Geo.Types.Nested.Scale = 2;
  const q: Local.Kinds.Pair = { a: Local.base.a + 1, b: Local.base.b };
  return [Geo.scaled(p, s), Local.sum(q), Object.keys(Geo).join(','), Object.keys(Local).join(',')].join('|');
}
`, ['run'], {
    'geo.ts': `
export namespace Geo {
  export namespace Types {
    export interface Point { x: number; y: number }
    export namespace Nested {
      export type Scale = number;
    }
  }
  export const origin: Types.Point = { x: 0, y: 0 };
  export function scaled(p: Types.Point, s: Types.Nested.Scale): number { return (p.x + p.y) * s; }
}
`,
  });
});

test('default and renamed imports and exports of namespaces match Node.js', async t => {
  await compareStrings(t, `
import { Geo as G } from './geo';
import { Renamed } from './reexport';
import DefGeo, { tag } from './def';
import * as ns from './renamed';
export function run(): string {
  return [
    G.area(3),
    Renamed.area(4),
    DefGeo.double(5),
    tag,
    ns.Box.volume(2, 3),
  ].join('|');
}
`, ['run'], {
    'geo.ts': `
export namespace Geo {
  export function area(r: number): number { return r * r; }
}
`,
    'reexport.ts': `
export { Geo as Renamed } from './geo';
`,
    'def.ts': `
namespace Calc {
  export function double(n: number): number { return n * 2; }
}
export const tag = 'ok';
export default Calc;
`,
    'renamed.ts': `
namespace Cube {
  export function volume(a: number, b: number): number { return a * b * b; }
}
export { Cube as Box };
`,
  });
});

test('destructuring declarations and import aliases inside namespaces match Node.js', async t => {
  await compareStrings(t, `
namespace Outer {
  export namespace Inner {
    export const factor = 3;
    export function scale(n: number): number { return n * factor; }
  }
  import I = Inner;
  const pair: [number, number] = [4, 5];
  const cfg = { host: 'local', port: 8080 };
  export const [first, second] = pair;
  export const { host, port: listenPort } = cfg;
  export function total(): number { return I.scale(first + second); }
}
export function run(): string {
  return [Outer.first, Outer.second, Outer.host, Outer.listenPort, Outer.total(), Object.keys(Outer).join(',')].join('|');
}
`, ['run']);
});
