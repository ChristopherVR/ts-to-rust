import { test } from "node:test";
import { compareStrings, rejects } from "./support/compare.mjs";

// `abstract readonly x: T` is an abstract getter that concrete subclasses implement with getters.
test("abstract properties implemented by getters match JavaScript", async t => {
  await compareStrings(t, "type Kind = 'cfb' | 'doc';\ninterface Caps { edit: boolean; name: string }\nabstract class Base {\n  abstract readonly kind: Kind;\n  abstract readonly caps: Caps;\n  describe(): string { return this.kind + ':' + this.caps.name + ':' + this.caps.edit; }\n}\nclass Cfb extends Base {\n  get kind(): 'cfb' { return 'cfb'; }\n  get caps(): Caps { return { edit: true, name: 'compound' }; }\n}\nclass Doc extends Base {\n  get kind(): 'doc' { return 'doc'; }\n  get caps(): Caps { return { edit: false, name: 'word' }; }\n}\nexport function main(): string {\n  const all: Base[] = [new Cfb(), new Doc()];\n  return all.map(d => d.describe() + '/' + d.kind).join(',');\n}\n", ["main"]);
});

test("other abstract properties fail closed", async t => {
  await rejects(t, [
    ["implemented by a field", "abstract class B { abstract readonly k: string; } class C extends B { readonly k = 'c'; }\nexport function f(): string { const b: B = new C(); return b.k; }", /redeclaring or overriding an inherited field/u],
    ["a writable abstract property", "abstract class B { abstract k: string; } class C extends B { get k(): string { return 'c'; } set k(v: string) {} }\nexport function f(): string { const b: B = new C(); return b.k; }", /abstract properties must be readonly/u],
  ]);
});
