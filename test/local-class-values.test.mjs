import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Classes declared in functions used as values (src/local-classes.mjs): the class's environment
// stands for the class each run of its declaration makes, so construction, instanceof, static
// members and identity follow the run that made the value.
test('classes in functions used as values match JavaScript', async t => {
  await compareStrings(t, `class Animal { constructor(public name: string) {} speak(): string { return this.name; } }
function kennel(suffix: string) {
  class Dog extends Animal {
    speak(): string { return \`\${this.name}\${suffix} barks\`; }
  }
  return Dog;
}
function counterClass(start: number) {
  class Counter {
    static made = 0;
    n = start;
    constructor() { Counter.made++; }
    inc(): number { return ++this.n; }
    static describe(): string { return \`made \${Counter.made}\`; }
  }
  const C = Counter;
  return { C, Plain: Counter };
}
export function values(): string {
  const Loud = kennel('!');
  const Quiet = kennel('?');
  const a = new Loud('rex');
  const b = new Quiet('fido');
  const out = [a.speak(), b.speak(), String(a instanceof Loud), String(a instanceof Quiet), String(b instanceof Quiet),
    String(a instanceof Animal), String(Loud === Quiet), String(Loud === Loud)];
  const kit = counterClass(5);
  const c1 = new kit.C();
  const c2 = new kit.Plain();
  out.push(String(c1.inc()), String(c2.inc()), kit.C.describe(), String(kit.C.made), String(c1 instanceof kit.Plain));
  const other = counterClass(0);
  out.push(other.C.describe(), String(c1 instanceof other.C));
  return out.join(' ');
}
`, ['values']);
});

// Classes returned from functions: `return Item`, `return class { ... }`, `() => class { ... }`,
// constructed through a call's result.
test('classes returned from functions match JavaScript', async t => {
  await compareStrings(t, `function pointClass(scale: number) {
  const Point = class {
    constructor(public x: number) {}
    scaled(): number { return this.x * scale; }
  };
  const factory = () => Point;
  return factory;
}
function tagged(tag: string) {
  class Tag { label(): string { return tag; } }
  return Tag;
}
export function more(): string {
  const f = pointClass(3);
  const p = new (f())(2);
  const q = new (pointClass(10)())(1);
  const T = tagged('a');
  const t = new T();
  const isT = t instanceof T;
  const U = tagged('b');
  return \`\${p.scaled()} \${q.scaled()} \${t.label()} \${isT} \${t instanceof U} \${new U().label()}\`;
}

class Base2 { constructor(public id: number) {} describe(): string { return \`#\${this.id}\`; } }
function withPrefix(prefix: string) {
  return class extends Base2 {
    describe(): string { return prefix + super.describe(); }
  };
}
const makeNamed = (n: number) => class Named {
  static count = n;
  static bump(): number { return ++Named.count; }
  get value(): number { return Named.count * 10; }
};
export function returned(): string {
  const A = withPrefix('a');
  const B = withPrefix('b');
  const x = new A(1);
  const N = makeNamed(4);
  N.bump();
  const M = makeNamed(0);
  return \`\${x.describe()} \${new B(2).describe()} \${x instanceof A} \${x instanceof B} \${x instanceof Base2} \${N.count} \${new N().value} \${M.count} \${N === M}\`;
}
`, ['more', 'returned']);
});

// Variables a class in a function uses that change after it is declared: the function, its
// closures and the class share them.
test('classes in functions using variables that change match JavaScript', async t => {
  await compareStrings(t, `class Point { constructor(public x: number) {} }
export function changing(): string {
  let count = 0;
  let label = 'a';
  let last = undefined as Point | undefined;
  class Tracker {
    track(p: Point): number { last = p; count++; return count; }
    get label(): string { return \`\${label}\${count}\`; }
  }
  const t = new Tracker();
  t.track(new Point(1));
  count += 10;
  label = 'b';
  const bump = () => { count *= 2; };
  bump();
  t.track(new Point(7));
  return \`\${t.label} \${count} \${last ? last.x : -1} \${new Tracker().label}\`;
}
function sequence(start: number) {
  class Step { next(): number { return start++; } }
  start += 100;
  return Step;
}
export function params(): string {
  const S = sequence(1);
  const a = new S();
  const b = new S();
  const T = sequence(50);
  return \`\${a.next()} \${b.next()} \${a.next()} \${new T().next()}\`;
}
`, ['changing', 'params']);
});

test('classes in functions used as values fail closed where they would differ', async t => {
  const kennel = 'function kennel(s: string) { class Dog { bark(): string { return s; } } return Dog; }\n';
  await rejects(t, [
    ['constructor parameter', kennel + 'function build(C: new () => { bark(): string }): string { return new C().bark(); }\nexport function f(): string { return build(kennel("!")); }',
      /a class in a function used as a value can only be constructed/u],
    ['other properties', kennel + 'export function f(): string { return kennel("!").name; }', /a class in a function used as a value can only be constructed/u],
    ['unstable instanceof', kennel + 'export function f(): boolean { const D = kennel("!"); return new D() instanceof D; }',
      /instanceof of a class in a function used as a value needs a variable/u],
    ['loop variable', 'export function f(k: number): number { let t = 0; for (let j = 0; j < k; j++) { class P { n(): number { return j; } } t += new P().n(); } return t; }',
      /class declarations in functions are unsupported here/u],
    ['destructuring write', 'export function f(): number { let j = 1; class P { n(): number { return j; } } [j] = [2]; return new P().n(); }',
      /can only be assigned with = or an operator assignment/u],
    ['declared after', 'export function f(): number { class P { n(): number { return j; } } let j = 1; j++; return new P().n(); }',
      /class declarations in functions are unsupported here/u],
  ]);
});
