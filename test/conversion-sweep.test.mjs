import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Small conversion failures cleared one at a time: each case compiles and matches Node.js, and
// its neighbours that still cannot be exact fail at conversion.

test('this in a static method of a class nothing extends names the class', async t => {
  await compareStrings(t, 'class Reg { static count = 0; static bump(): number { return ++this.count; } static twice(): number { this.bump(); return this.bump(); } }\nexport function main(): string { return String(Reg.twice()); }\n', ['main']);
});

test('static methods read, update and call statics through this', async t => {
  await compareStrings(t, 'class Reg { static count = 0; static bump(): void { this.count += 1; } static get(): number { return Reg.count; } }\nexport function main(): string { Reg.bump(); return String(Reg.get()); }\n', ['main']);
});

test('a static field updated as a value', async t => {
  await compareStrings(t, 'class Reg { static count = 0; static next(): number { return ++Reg.count; } }\nexport function main(): string { Reg.next(); return String(Reg.next()); }\n', ['main']);
});

test('a static method passed without its class throws as in Node.js', async t => {
  await compareStrings(t, 'class A { static x = 1; static make(): number { return this.x; } }\nexport function f(): string { try { return String([1].map(A.make)); } catch (e) { return String(e); } }\n', ['f']);
});

test('function overloads returning the implementation\'s type', async t => {
  await compareStrings(t, 'function pad(s: string): string;\nfunction pad(s: string, n: number): string;\nfunction pad(s: string, n?: number): string { return s.padStart(n ?? 4, \'.\'); }\nfunction fmt(x: number): string;\nfunction fmt(x: string): string;\nfunction fmt(x: number | string): string { return typeof x === \'number\' ? x.toFixed(1) : x.toUpperCase(); }\nexport function main(): string { return pad(\'a\') + pad(\'b\', 2) + fmt(1) + fmt(\'x\'); }\n', ['main']);
});

test('method and static method overloads', async t => {
  await compareStrings(t, 'class Fmt {\n  prefix = \'>\';\n  show(x: number): string;\n  show(x: string, upper: boolean): string;\n  show(x: number | string, upper?: boolean): string { return this.prefix + (typeof x === \'number\' ? x.toFixed(2) : upper ? x.toUpperCase() : x); }\n  static of(n: number): Fmt;\n  static of(s: string): Fmt;\n  static of(v: number | string): Fmt { const f = new Fmt(); f.prefix = String(v); return f; }\n}\nexport function main(): string { const f = Fmt.of(\'#\'); return f.show(1.5) + f.show(\'ab\', true) + Fmt.of(3).show(\'z\', false); }\n', ['main']);
});

test('an exported overloaded function', async t => {
  await compareStrings(t, 'export function area(w: number): number;\nexport function area(w: number, h: number): number;\nexport function area(w: number, h?: number): number { return w * (h ?? w); }\nexport function main(): string { return String(area(3)) + \',\' + area(2, 5); }\n', ['main']);
});

test('overloads returning members of the union their implementation returns', async t => {
  await compareStrings(t, 'function f(x: number): number;\nfunction f(x: string): string;\nfunction f(x: number | string): number | string { return typeof x === \'number\' ? x + 1 : x + \'!\'; }\nconst table = new Map<string, number>([[\'a\', 1]]);\nfunction find(k: \'a\'): number;\nfunction find(k: string): number | undefined;\nfunction find(k: string): number | undefined { return table.get(k); }\nfunction fmt(x: number): string;\nfunction fmt(x: string): string | boolean;\nfunction fmt(x: number | string): string | boolean | number { return typeof x === \'number\' ? \'n\' + x : x === \'\' ? false : x; }\nclass Item { constructor(public n: number) {} }\nfunction mk(x: number): Item;\nfunction mk(x: string): string;\nfunction mk(x: number | string): Item | string { return typeof x === \'number\' ? new Item(x) : x; }\nexport function main(): string { return [f(1) * 2, f(\'a\').toUpperCase(), find(\'a\') + 1, find(\'zz\'), fmt(3).length, fmt(\'\'), mk(4).n, mk(\'s\').length].join(\',\'); }\n', ['main']);
  await compareStrings(t, 'class C {\n  get(x: number): number;\n  get(x: string): string;\n  get(x: number | string): number | string { return x; }\n  static make(k: true): boolean;\n  static make(k: false): string;\n  static make(k: boolean): string | boolean { return k ? true : \'no\'; }\n}\nexport function main(): string { const c = new C(); return String(c.get(1) + 1) + c.get(\'a\').length + String(C.make(true)) + C.make(false).length; }\n', ['main']);
  await compareStrings(t, 'import { pick } from \'./lib\';\nexport function main(): string { return String(pick(1) * 3) + pick(\'q\').repeat(2); }\n', ['main'], { 'lib.ts': 'export function pick(x: number): number;\nexport function pick(x: string): string;\nexport function pick(x: number | string): number | string { return x; }\n' });
});

test('fields overridden with a new initializer', async t => {
  await compareStrings(t, 'class Shape { kind: string = \'shape\'; sides = 0; describe(): string { return this.kind + \':\' + this.sides; } }\nclass Tri extends Shape { override kind = \'triangle\'; label = this.kind + \'!\'; override sides = 3; }\nclass Sq extends Tri { override kind: string = \'square\'; override sides = 4; }\nexport function main(): string { const t = new Tri(); const s: Shape = new Sq(); return [t.describe(), t.label, s.describe(), (s as Sq).label].join(\' \'); }\nclass Err extends Error { code = 1; } class Err2 extends Err { override code = 2; override name = \'Err2\'; }\nexport function errs(): string { const e = new Err2(\'m\'); let out = e.code + e.name + e.message; try { throw e; } catch (c: any) { out += JSON.stringify(c) + Object.keys(c).join(\'/\'); } return out; }\nclass P { constructor(public a: number) {} b = 1; } class Q extends P { override b = 2; c = 3; }\nexport function thrown(): string { try { throw new Q(5); } catch (c: any) { return JSON.stringify(c) + Object.keys(c).join(\'/\'); } }\n', ['main','errs','thrown']);
});

test('an overridden field seen from the base constructor', async t => {
  await compareStrings(t, 'const log: string[] = [];\nclass Base { name = \'base\'; constructor() { log.push(\'base sees \' + this.name); } }\nclass Derived extends Base { override name = \'derived\'; constructor(public extra: number) { super(); log.push(\'derived sees \' + this.name + this.extra); } }\nexport function main(): string { const d = new Derived(2); return d.name + d.extra + log.join(\';\'); }\n', ['main']);
});

test('a caught Error narrowed by instanceof is passed, stored and returned', async t => {
  await compareStrings(t, 'class AppError extends Error { code = 7; }\nfunction f(n: number): number { if (n > 2) throw new AppError(\'app\'); if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; return n; }\nfunction describe(e: Error): string { return e.name + \': \' + e.message; }\nexport function main(): string {\n  const out: string[] = []; const errs: Error[] = []; let last: Error | undefined;\n  for (const n of [1, 2, 3, -1]) {\n    try { out.push(String(f(n))); } catch (e) { if (e instanceof Error) { out.push(describe(e)); errs.push(e); last = e; } else out.push(\'other \' + String(e)); }\n  }\n  return out.join(\',\') + \'|\' + errs.map(e => e.message).join(\'/\') + \'|\' + (last ? last.name : \'none\');\n}\n', ['main']);
});

test('a caught Error stored as a value keeps its class', async t => {
  await compareStrings(t, 'class AppError extends Error { override name = \'AppError\'; code = 7; }\nfunction f(n: number): number { if (n > 2) throw new AppError(\'app\'); if (n > 1) throw new TypeError(\'big\'); return n; }\nexport function main(): string {\n  const errs: Error[] = [];\n  for (const n of [1, 2, 3]) { try { f(n); } catch (e) { if (e instanceof Error) errs.push(e); } }\n  return errs.map(e => e instanceof AppError ? \'app\' + e.code : e.name + String(e)).join(\',\');\n}\n', ['main']);
});

test('a const holding a caught value asserted to Error', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new Error(\'big\'); if (n < 0) throw \'neg\'; return n; }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1]) { try { f(n); } catch (e) { const err = e as Error; out.push(String(err.message) + `${err.name}` + (err.message === \'big\')); } } return out.join(\',\'); }\nexport function onlyErrors(): string { try { throw new RangeError(\'r\'); } catch (e) { const err = e as Error; const m: string = err.message; return m.toUpperCase() + err.name; } }\n', ['main','onlyErrors']);
});

test('a const holding a caught value asserted to NodeJS.ErrnoException reads undefined for a primitive', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new Error(\'big\'); if (n < 0) throw \'neg\'; return n; }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1]) { try { f(n); } catch (e) { const err = e as NodeJS.ErrnoException; out.push(String(err.message) + `${err.name}`); } } return out.join(\',\'); }\n', ['main']);
});

test('destructured catch bindings', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); return n; }\nexport function main(): string { try { return String(f(2)); } catch ({ message, name: kind }: any) { return kind + \':\' + message; } }\nexport function asserted(): string { try { return String(f(2)); } catch (e) { const { message, name } = e as Error; return name + \'=\' + message; } }\n', ['main','asserted']);
});

test('callbacks given a thisArg', async t => {
  await compareStrings(t, 'class Scaler {\n  factor = 3;\n  scale(x: number): number { return x * this.factor; }\n  all(xs: number[]): number[] { return xs.map(function (this: Scaler, x: number) { return this.scale(x); }, this); }\n  viaMethod(xs: number[]): number[] { return xs.map(this.scale, this); }\n}\nfunction plain(x: number): number { return x + 1; }\nexport function main(): string {\n  const s = new Scaler(); const out: number[] = [];\n  [1, 2].forEach(x => { out.push(x); }, null);\n  [3].forEach(function (x) { out.push(x * 10); }, undefined);\n  return [out.join(), [1, 2].map(s.scale, s).join(), s.all([4]).join(), s.viaMethod([5]).join(), [1].map(plain, s).join(), [1, 2, 3].filter(x => x > 1, s).length].join(\'|\');\n}\n', ['main']);
});

test('thisArg of Map, Set and other array methods', async t => {
  await compareStrings(t, 'export function main(): string {\n  const out: string[] = [];\n  new Map([[\'a\', 1]]).forEach((v, k) => { out.push(k + v); }, null);\n  new Set([7]).forEach(v => { out.push(String(v)); }, 0);\n  const xs = [1, 2, 3];\n  out.push(String(xs.some(x => x > 2, null)), String(xs.every(x => x > 0, null)), String(xs.find(x => x > 1, null)), String(xs.findIndex(x => x > 1, null)));\n  out.push(Array.from([1, 2], x => x * 2, null).join());\n  out.push(xs.flatMap(x => [x, x], null).join());\n  return out.join(\'|\');\n}\n', ['main']);
});

test('return in a constructor', async t => {
  await compareStrings(t, 'class C { x = 0; y: number; constructor(n: number) { this.y = 1; if (n < 0) return; this.x = n; for (const k of [1, 2, 3]) { if (k > n) return; this.y += k; } } }\nclass D extends C { z = 5; constructor(n: number) { super(n); if (n > 2) return; this.z = n; } }\nclass E { v = \'a\'; constructor(s: string) { try { if (!s) return; this.v = s; } finally { this.v += \'!\'; } } }\nexport function main(): string { const a = new C(-1), b = new C(3), c = new C(1), d = new D(3), e = new D(1); return [a.x, a.y, b.x, b.y, c.y, d.z, e.z, d.x, new E(\'\').v, new E(\'q\').v].join(); }\n', ['main']);
});

test('an early return in a constructor without fields left', async t => {
  await compareStrings(t, 'class C { x = 0; constructor(n: number) { if (n < 0) return; this.x = n; } }\nexport function main(): string { return String(new C(-1).x) + new C(3).x; }\n', ['main']);
});

test('new this() in a static method', async t => {
  await compareStrings(t, 'class P { constructor(public x: number) {} static of(x: number): P { return new this(x); } static pair(): P[] { return [1, 2].map(n => new this(n * 10)); } }\nexport function main(): string { return String(P.of(3).x) + P.pair().map(p => p.x).join(); }\n', ['main']);
});

test('mixins applied in a function to locals and parameters', async t => {
  await compareStrings(t, 'type Ctor<T = {}> = new (...args: any[]) => T;\nfunction Tagged<B extends Ctor>(Base: B, tag: string) { return class extends Base { tag = tag; }; }\nclass Base { x = 1; }\nfunction make(prefix: string, n: number): string {\n  const label = prefix + n;\n  const T = Tagged(Base, label);\n  const a = new T(), b = new T();\n  return a.tag + b.tag + new (Tagged(Base, prefix))().tag + a.x;\n}\nexport function main(): string { return make(\'p\', 1) + \'|\' + make(\'q\', 2); }\n', ['main']);
});

test('a mixin applied to a computed argument and returned', async t => {
  await compareStrings(t, 'type Ctor<T = {}> = new (...args: any[]) => T;\nfunction Scaled<B extends Ctor>(Base: B, factor: number) { return class extends Base { scale(v: number): number { return v * factor; } }; }\nclass Base { x = 1; }\nfunction build(factor: number) { const S = Scaled(Base, factor * 2); return S; }\nexport function main(): string { const A = build(2), B = build(3); const a = new A(), b = new B(); return [a.scale(1), b.scale(1), a instanceof A, a instanceof B].join(); }\n', ['main']);
});

test('a mixin argument read before the local changes', async t => {
  await compareStrings(t, 'type Ctor<T = {}> = new (...args: any[]) => T;\nfunction Tagged<B extends Ctor>(Base: B, tag: string) { return class extends Base { tag = tag; }; }\nclass Base { x = 1; }\nexport function f(): string { return h("x"); }\nfunction h(t: string): string { const T = Tagged(Base, t); t = \'later\'; return new T().tag + t; }\n', ['f']);
});

test('each run of a mixin application with an argument is a class of its own', async t => {
  await compareStrings(t, 'type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T, n: number) { return class extends Base { k = n; }; }\nclass B {}\nfunction check(n: number): boolean { const Local = M(B, n); const Other = M(B, n); const a = new Local(); const b = new Other(); return a instanceof Local && !(b instanceof Local) && a.k === n; }\nexport function main(): string { return String(check(4)); }\n', ['main']);
});

test('a mixin given a computed tag', async t => {
  await compareStrings(t, 'type Ctor<T = {}> = new (...args: any[]) => T;\nfunction Tagged<B extends Ctor>(Base: B, tag: string) { return class extends Base { tag = tag; }; }\nclass Base { x = 1; }\nexport function main(): string { const t = \'hi\' + 1; const T = Tagged(Base, t); return new T().tag; }\n', ['main']);
});

test('a declare field restating an inherited field\'s type', async t => {
  await compareStrings(t, 'type Kind = \'a\' | \'b\' | \'c\';\nclass Node2 { kind: Kind = \'a\'; label = \'n\'; constructor(k: Kind) { this.kind = k; } }\nclass Leaf extends Node2 { declare kind: \'b\' | \'c\'; size = 1; constructor() { super(\'b\'); } describe(): string { return this.kind + this.size; } }\nexport function main(): string { const l = new Leaf(); l.kind = \'c\'; const n: Node2 = l; return l.describe() + n.kind + n.label; }\n', ['main']);
});

test('a caught value passed to an unknown parameter is tested as in its catch clause', async t => {
  await compareStrings(t, 'class AppError extends Error { code = 3; }\nfunction f(n: number): number { if (n > 2) throw new AppError(\'app\'); if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; if (n === 0) throw 42; return n; }\nfunction report(err: unknown): string { if (err instanceof AppError) return \'app \' + err.code; return err instanceof Error ? err.name + \': \' + err.message : \'non-error \' + String(err) + typeof err; }\nexport function main(): string { const out: string[] = []; for (const n of [1, 2, 3, -1, 0]) { try { out.push(String(f(n))); } catch (e) { out.push(report(e)); } } return out.join(\',\'); }\n', ['main']);
});

test('a caught value passed on through unknown parameters', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); return n; }\nfunction inner(err: unknown): string { return err instanceof Error ? err.message : \'x\'; }\nfunction outer(err: unknown): string { return \'outer \' + inner(err); }\nexport function main(): string { try { f(2); return \'\'; } catch (e) { return outer(e); } }\n', ['main']);
});

test('conversions and comparisons of a caught value given to an unknown parameter', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; if (n === 0) throw { code: 7, message: \'data\' }; return n; }\nfunction text(err: unknown): string { return JSON.stringify(err); }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1, 0]) { try { f(n); } catch (e) { out.push(text(e)); } } return out.join(\',\'); }\n', ['main']);
});

test('rethrowing a caught value given to an unknown parameter', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; return n; }\nfunction rethrow(err: unknown): never { throw err; }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1]) { try { f(n); } catch (e) { try { rethrow(e); } catch (again) { out.push(again === e ? \'same\' : \'other\'); out.push(String(again)); } } } return out.join(\',\'); }\n', ['main']);
});

test('an unknown parameter holding a caught value, asserted to Error', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; if (n === 0) throw { code: 7, message: \'data\' }; return n; }\nfunction text(err: unknown): string { return String((err as Error).message); }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1, 0]) { try { f(n); } catch (e) { out.push(text(e)); } } return out.join(\',\'); }\n', ['main']);
});

test('typeof narrowing of a caught value given to an unknown parameter', async t => {
  await compareStrings(t, 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; if (n === 0) throw { code: 7, message: \'data\' }; return n; }\nfunction text(err: unknown): string { return typeof err === \'string\' ? err.toUpperCase() : \'n\'; }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1, 0]) { try { f(n); } catch (e) { out.push(text(e)); } } return out.join(\',\'); }\n', ['main']);
});

test('an arrow given a null thisArg', async t => {
  await compareStrings(t, 'function f(xs: number[]): number { return xs.map(x => x, null).length; }\nexport function main(): string { return String(f([1, 2])); }\n', ['main']);
});

test('URLSearchParams forEach given a thisArg', async t => {
  await compareStrings(t, 'function f(): number { const p = new URLSearchParams("a=1&b=2"); let n = 0; p.forEach(() => { n++; }, p); return n; }\nexport function main(): string { return String(f()); }\n', ['main']);
});

test('Array.from given a thisArg', async t => {
  await compareStrings(t, 'function f(xs: number[]): number { return Array.from(xs, x => x, undefined).length; }\nexport function main(): string { return String(f([1, 2, 3])); }\n', ['main']);
});

test('a typed array\'s from given a thisArg', async t => {
  await compareStrings(t, 'function f(): number { return Uint8Array.from([1], (v) => v, undefined).length; }\nexport function main(): string { return String(f()); }\n', ['main']);
});

test('neighbouring cases still fail at conversion', async t => {
  await rejects(t, [
    ['this in a static method of a class that is extended', 'class A { static x = 1; static make(): number { return this.x; } }\nclass B extends A {}\nexport function f(): number { return B.make(); }\n', /`this` in static methods is unsupported/u],
    ['an overload of an implementation returning any', 'function f(x: number): number; function f(x: string): string; function f(x: any): any { return x; }\nexport function main(): string { return String(f(1)) + f(\'a\'); }\n', /an overload must return the type its implementation returns, or a member of the union it returns/u],
    ['an overload removing undefined, called in a try block', 'const m = new Map<string, number>();\nfunction find(k: \'a\'): number; function find(k: string): number | undefined; function find(k: string): number | undefined { return m.get(k); }\nexport function main(): string { try { return String(find(\'a\') + 1); } catch { return \'c\'; } }\n', /a call of an overload removing undefined from its implementation's result inside a try block/u],
    ['a caught error printed', 'function f(): void { throw new Error(\'boom\'); }\nexport function main(): string { try { f(); } catch (e) { console.log(e); } return \'\'; }\n', /a caught error cannot be printed: Node.js prints an Error with its stack trace/u],
    ['an Error printed', 'export function main(): string { const e = new RangeError(\'r\'); console.error(\'x\', e); return \'\'; }\n', /an Error cannot be printed: Node.js prints an Error with its stack trace/u],
    ['a field redeclared with another type', 'class A { x: number | string = 1; }\nclass B extends A { override x: number = 2; }\nexport function f(): number { return new B().x; }', /redeclaring or overriding an inherited field/u],
    ['a caught value narrowed by a type guard', 'function isErr(x: unknown): x is Error { return typeof x === \'object\'; }\nfunction describe(e: Error): string { return String(e.message); }\nexport function main(): string { try { throw { message: \'data\' }; } catch (e) { if (isErr(e)) return describe(e); return \'no\'; } }\n', /a caught error can only be used through/u],
    ['a caught value asserted to Error and passed on', 'function f(n: number): number { if (n > 1) throw new Error(\'big\'); if (n < 0) throw \'neg\'; return n; }\nfunction describe(e: Error): string { return String(e.message); }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1]) { try { f(n); } catch (e) { const err = e as Error; out.push(describe(err)); } } return out.join(\',\'); }\n', /a caught error can only be used through/u],
    ['a destructured catch binding a primitive may reach', 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; return n; }\nexport function main(): string { try { return String(f(2)); } catch ({ message }: any) { return String(message); } }\n', /destructuring a caught value that may be a primitive/u],
    ['a destructured assertion a primitive may reach, stored as a string', 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; return n; }\nexport function main(): string { const out: string[] = []; for (const n of [2, -1]) { try { f(n); } catch (e) { const { message } = e as Error; out.push(String(message)); } } return out.join(); }\n', /message of a caught value or rejection reason typed Error is undefined/u],
    ['a mixin argument a function changes, inside a larger expression', 'type Ctor<T = {}> = new (...args: any[]) => T;\nfunction Tagged<B extends Ctor>(Base: B, tag: string) { return class extends Base { tag = tag; }; }\nclass Base { x = 1; }\nexport function g(t: string): string { t = t + \'!\'; return new (Tagged(Base, t))().tag; }\n', /arguments of a mixin applied in a function, other than its base, must be literals/u],
    ['a constructor returning a value', 'class A { x = 1; constructor(n: number) { if (n) return { x: 2 } as A; } }\nexport function f(): number { return new A(1).x; }', /return in a constructor is unsupported/u],
    ['a declare field of its own', 'class A { declare x: number; constructor() { this.x = 2; } }\nexport function main(): string { return String(new A().x); }\n', /`declare` fields are unsupported/u],
    ['message of an unknown parameter holding a caught value, stored as a string', 'function f(n: number): number { if (n > 1) throw new TypeError(\'big\'); if (n < 0) throw \'neg\'; return n; }\nfunction text(err: unknown): string { const m: string = (err as Error).message; return m; }\nexport function main(): string { try { f(2); return \'\'; } catch (e) { return text(e); } }\n', /message of a caught value or rejection reason typed Error is undefined/u],
    ['a function expression given a thisArg other than its this', 'function viaFunction(xs: number[]): number[] { return xs.map(function (this: { k: number }, x: number) { return x + this.k; }, { k: 1 }); }\nexport function main(): string { return viaFunction([1]).join(); }\n', /no thisArg/u],
    ['a thisArg with effects', 'let n = 0;\nfunction next(): number { return n++; }\nexport function f(): number { return [1].map(x => x, next()).length; }', /no thisArg/u],
  ]);
});

test('a function expression given a const as its thisArg', t => compareStrings(t, `
class Scaler { k = 3; }
export function main(): string {
  const counter = { n: 0 };
  [1, 2, 3].forEach(function (this: { n: number }, x: number) { this.n += x; const add = () => this.n += 100; add(); }, counter);
  const s = new Scaler();
  const out = [1, 2].map(function (this: Scaler, x: number) { return x * this.k; }, s);
  s.k = 5;
  const found = [1, 2].filter(function (this: Scaler, x: number) { return this.k > 4 && x > 1; }, s);
  return [counter.n, out.join('+'), found.join('+')].join();
}
`, ['main']));
