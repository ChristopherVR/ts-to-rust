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

test('a field redeclared with a narrower type or restated with declare matches JavaScript', async t => {
  await compareStrings(t, `
class Event1 { payload: number | string | boolean = false; at: string | null = null; }
class NumberEvent extends Event1 {
  declare payload: number;
  override at: string = 'now';
  constructor() { super(); this.payload = 4; }
  double(): number { return this.payload * 2; }
  length(): number { return this.at.length; }
}
class A { x: number | string = 1; read(): string { return typeof this.x + this.x; } }
class B extends A { override x: number = 2; }
class Shape { name = 's'; }
class Circle extends Shape { r = 2; }
class Holder { shape: Shape = new Shape(); value: number | string = 'x'; tag: string | null = null; }
class CircleHolder extends Holder { override shape: Circle = new Circle(); override value: number = 1; override tag: string = 't'; }
export function main(): string {
  const event = new NumberEvent();
  const all: Event1[] = [event, new Event1()];
  const holder: Holder = new CircleHolder();
  const narrow = new CircleHolder();
  return [event.double(), event.length(), event.payload + 1, all.map(x => String(x.payload) + x.at).join(),
    new B().x + 1, new B().read(), new A().read(), holder.shape.name, narrow.shape.r, holder.value, narrow.value + 1, narrow.tag.length, holder.tag].join(' ');
}
`, ['main']);
});

test('a getter narrows the union of the property it overrides', async t => {
  await compareStrings(t, `
abstract class Base { abstract readonly size: number | string; show(): string { return 'size ' + this.size; } }
class Fixed extends Base { get size(): number { return 3; } }
class Named extends Base { get size(): string { return 'big'; } }
export function main(): string { const all: Base[] = [new Fixed(), new Named()]; return all.map(x => x.show()).join() + (new Fixed().size + 1); }
`, ['main']);
});
