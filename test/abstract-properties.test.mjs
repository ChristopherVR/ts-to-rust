import { test } from "node:test";
import { compareStrings, rejects } from "./support/compare.mjs";

// `abstract readonly x: T` is an abstract getter that concrete subclasses implement with getters.
test("abstract properties implemented by getters match JavaScript", async t => {
  await compareStrings(t, "type Kind = 'cfb' | 'doc';\ninterface Caps { edit: boolean; name: string }\nabstract class Base {\n  abstract readonly kind: Kind;\n  abstract readonly caps: Caps;\n  describe(): string { return this.kind + ':' + this.caps.name + ':' + this.caps.edit; }\n}\nclass Cfb extends Base {\n  get kind(): 'cfb' { return 'cfb'; }\n  get caps(): Caps { return { edit: true, name: 'compound' }; }\n}\nclass Doc extends Base {\n  get kind(): 'doc' { return 'doc'; }\n  get caps(): Caps { return { edit: false, name: 'word' }; }\n}\nexport function main(): string {\n  const all: Base[] = [new Cfb(), new Doc()];\n  return all.map(d => d.describe() + '/' + d.kind).join(',');\n}\n", ["main"]);
});

// A field or parameter property implements one too; reads and writes through the abstract class
// reach each class's own storage.
test("abstract properties implemented by fields and parameter properties match JavaScript", async t => {
  await compareStrings(t, `
abstract class Shape {
  abstract readonly kind: string;
  abstract name: string;
  abstract readonly sides: number | string;
  abstract list: string[];
  tags: string[] = [];
  describe(): string { return this.kind + ':' + this.name + this.sides + this.list.join('-'); }
  rename(n: string) { this.name = n; this.name += '!'; this.list.push(n); }
}
class Circle extends Shape { readonly kind = 'circle'; name = 'c'; readonly sides = 'none'; list: string[] = []; }
class Square extends Shape { constructor(public readonly kind: string, public name: string) { super(); } sides = 4; list = ['q']; }
class Tri extends Shape { get kind(): string { return 'tri'; } name = 't'; get sides(): number { return 3; } list: string[] = ['x']; }
export function main(): string {
  const c = new Circle();
  const q = new Square('sq', 'S');
  const all: Shape[] = [c, q, new Tri()];
  all.forEach((shape, i) => shape.rename('n' + i));
  c.list.push('direct');
  all[1]!.name = 'again';
  return all.map(shape => shape.describe()).join() + c.name + q.sides + q.list.length + c.kind + q.name;
}
`, ["main"]);
});

test("other abstract properties fail closed", async t => {
  await rejects(t, [
    ["a writable one implemented by a field of a narrower type", "abstract class B { abstract k: string | number; } class C extends B { k = 1; }\nexport function f(): string { const b: B = new C(); b.k = 'x'; return String(b.k); }", /a field implementing a writable abstract property must have its type/u],
    ["read by the base constructor through a method", "abstract class B { abstract k: string; n = 0; constructor() { this.init(); } init() { this.n = this.k.length; } } class C extends B { k = 'c'; }\nexport function f(): string { return String(new C().n); }", /could see fields its subclasses have not set yet/u],
    ["an optional one", "abstract class B { abstract k?: string; } class C extends B { k = 'c'; }\nexport function f(): string { const b: B = new C(); return b.k ?? ''; }", /abstract properties must be required/u],
  ]);
});
