// Interfaces with data members implemented by classes (the values are the instances themselves),
// classes given for constructor types of interfaces, and class expressions held in constants,
// arrays and object literals, compared with Node.js.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const IMPLEMENTED = `
interface Named { name: string; readonly tag: string; write(values: number[]): string; }
interface Counted { count: number; }
class Csv implements Named, Counted {
  name = "csv";
  readonly tag = "c";
  count = 0;
  write(values: number[]): string { this.count++; return values.join(","); }
}
class Pipe implements Named {
  name = "pipe";
  readonly tag = "p";
  write(values: number[]): string { return values.join("|"); }
}
class Quoted extends Csv {
  override write(values: number[]): string { return "'" + super.write(values) + "'"; }
}
function rename(item: Named, name: string): void { item.name = name; }
function describe(item: Named): string {
  if (item instanceof Quoted) return "quoted " + item.count;
  return item.tag + " " + item.name;
}
export function aliasing(): string {
  const csv = new Csv();
  const all: Named[] = [csv, new Pipe(), new Quoted()];
  const first: Named = all[0]!;
  rename(first, "renamed");
  const out = all.map(item => item.name + ":" + item.write([1, 2])).join(" ");
  return [out, csv.name, csv.count, first === csv, all.findIndex(item => item === csv), all.map(describe).join(";")].join(" / ");
}
export function counted(): string {
  const csv = new Csv();
  const counter: Counted = csv;
  counter.count += 5;
  csv.write([]);
  return String(csv.count) + " " + counter.count;
}
`;

const REGISTRY = `
const log: string[] = [];
function note(text: string): string { log.push(text); return text; }
interface Greeter { greet(): string; }
interface Serializer { name: string; write(values: number[]): string; }
class Circle implements Greeter { greet(): string { return "circle"; } }
class Square implements Greeter { greet(): string { return "square"; } }
const greeters: Record<string, new () => Greeter> = { circle: Circle, square: Square };
const serializers: Record<string, new () => Serializer> = {
  csv: class implements Serializer { name = "csv"; write(values: number[]): string { return values.join(","); } },
  pipe: class implements Serializer { name = "pipe"; write(values: number[]): string { return values.join("|"); } },
};
export function registry(): string {
  const greeted = ["circle", "square"].map(key => new greeters[key]!().greet());
  const written = Object.keys(serializers).map(key => {
    const made = new serializers[key]!();
    return made.name + ":" + made.write([1, 2, 3]);
  });
  return greeted.join() + " " + written.join(" ") + " " + serializers.csv!.name;
}
const made = [
  class { static id = note("first"); greet(): string { return "a"; } },
  class { static { note("block"); } greet(): string { return "b"; } },
];
export function inPlace(): string {
  const table: Record<string, new () => Greeter> = { x: class implements Greeter { static n = note("table"); greet(): string { return "x"; } } };
  const direct = new (class { static n = note("direct"); value = 5; })().value;
  return [made.map(C => new C().greet()).join(), new table.x!().greet(), table.x!.name, direct, log.join()].join(" ");
}
export function lookalikes(): string {
  class Base { kind(): string { return "base"; } }
  const up = class extends Base { override kind(): string { return "up"; } };
  return new up().kind() + new Base().kind();
}
`;

const UNIONS = `
class Circle { constructor(readonly r = 1) {} area(): number { return this.r; } get twice(): number { return this.r * 2; } }
class Square { constructor(readonly r = 2) {} area(): number { return this.r * this.r; } get twice(): number { return this.r; } }
const log: string[] = [];
function pick(n: number): Circle | Square { log.push("pick" + n); return n > 0 ? new Circle(n) : new Square(-n); }
export function computed(): string {
  return [pick(2).area(), pick(-3).twice, pick(4).area() + pick(-1).area(), log.join()].join(" ");
}
export function chosen(): string {
  const classes: (typeof Circle | typeof Square)[] = [Circle, Square];
  const inferred = [Circle, Square];
  const either = (n: number) => { const C = n > 0 ? Circle : Square; return new C(n).area(); };
  return [classes.map(C => new C(3).area()).join(), inferred.map(C => new C(5).area()).join(), either(3), either(-3),
    inferred[1] === Square, inferred.map(C => C.name).join()].join(" ");
}
`;

test('interfaces with data members implemented by classes hold the instances', async t => {
  await compareStrings(t, IMPLEMENTED, ['aliasing', 'counted']);
});

test('classes and class expressions for constructor types of interfaces', async t => {
  await compareStrings(t, REGISTRY, ['registry', 'inPlace', 'lookalikes']);
});

test('members of computed unions of classes, and classes that look alike', async t => {
  await compareStrings(t, UNIONS, ['computed', 'chosen']);
});

const VISITOR = `
interface Visitor<R> { visitNum(n: Num): R; visitAdd(n: Add): R; visitMul(n: Mul): R; }
interface Expr { accept<R>(v: Visitor<R>): R; }
class Num implements Expr { constructor(readonly value: number) {} accept<R>(v: Visitor<R>): R { return v.visitNum(this); } }
class Add implements Expr { constructor(readonly l: Expr, readonly r: Expr) {} accept<R>(v: Visitor<R>): R { return v.visitAdd(this); } }
class Mul implements Expr { constructor(readonly l: Expr, readonly r: Expr) {} accept<R>(v: Visitor<R>): R { return v.visitMul(this); } }
class Evaluate implements Visitor<number> {
  visitNum(n: Num) { return n.value; }
  visitAdd(n: Add): number { return n.l.accept(this) + n.r.accept(this); }
  visitMul(n: Mul): number { return n.l.accept(this) * n.r.accept(this); }
}
class Print implements Visitor<string> {
  visitNum(n: Num) { return String(n.value); }
  visitAdd(n: Add): string { return \`(\${n.l.accept(this)} + \${n.r.accept(this)})\`; }
  visitMul(n: Mul): string { return \`\${n.l.accept(this)} * \${n.r.accept(this)}\`; }
}
export function visit(): string {
  const e: Expr = new Mul(new Add(new Num(1), new Num(2)), new Num(4));
  return e.accept(new Print()) + " = " + e.accept(new Evaluate());
}
`;

test('generic methods declared in an interface (the visitor pattern)', async t => {
  await compareStrings(t, VISITOR, ['visit']);
});

const COMMANDS = `
interface Command { execute(): void; undo(): void; readonly label: string; }
class Document { text = ""; }
class Insert implements Command {
  readonly label: string;
  constructor(private doc: Document, private s: string) { this.label = \`insert \${s}\`; }
  execute() { this.doc.text += this.s; }
  undo() { this.doc.text = this.doc.text.slice(0, -this.s.length); }
}
class Upper implements Command {
  readonly label = "upper";
  private before = "";
  constructor(private doc: Document) {}
  execute() { this.before = this.doc.text; this.doc.text = this.doc.text.toUpperCase(); }
  undo() { this.doc.text = this.before; }
}
class History {
  private done: Command[] = [];
  run(c: Command): void { c.execute(); this.done.push(c); }
  undo(): string | undefined {
    const c = this.done.pop();
    c?.undo();
    return c?.label;
  }
  get size(): number { return this.done.length; }
  last<C extends Command>(kind: new (...args: never[]) => C): C | undefined {
    return [...this.done].reverse().find((c): c is C => c instanceof kind);
  }
}
export function history(): string {
  const doc = new Document();
  const h = new History();
  h.run(new Insert(doc, "hello "));
  h.run(new Insert(doc, "world"));
  h.run(new Upper(doc));
  const out = [doc.text];
  out.push(String(h.last(Insert)?.label));
  out.push(String(h.undo()), doc.text, String(h.undo()), doc.text, String(h.size));
  return out.join("|");
}
`;

const STATEMENTS = `
class A { log: string[] = []; go(s: string): void { this.log.push("a" + s); } label = "A"; }
class B { log: string[] = []; go(s: string): void { this.log.push("b" + s); } label = "B"; }
export function statements(): string {
  const a: A | B = new A();
  const list: (A | B)[] = [a, new B()];
  for (const item of list) item.go("1");
  const c = list.pop();
  c?.go("2");
  const d = list.find(x => x.label === "Z");
  d?.go("3");
  return [c?.label, d?.label, c?.log.join(), a.log.join()].join();
}
`;

test('commands held by their interface, and calls through unions made for their effect', async t => {
  await compareStrings(t, COMMANDS, ['history']);
  await compareStrings(t, STATEMENTS, ['statements']);
});

const WRITTEN = `
class A { n = 1; t = "a"; }
class B { n = 10; t = "b"; }
const all = [new A(), new B()] as (A | B)[];
export function written(): string {
  const u = all[1]!;
  const a = (u.n += 2);
  const b = u.n++;
  const c = --u.n;
  u.n = 7;
  const d = u.n;
  const e = (u.t += "!");
  const v = all[0]!;
  return [a, b, c, d, e, u.n, v.n++, ++v.n, v.n, (v.n **= 2)].join(" ");
}
`;

test('writes used as values through a union of classes reach the field of its class', async t => {
  await compareStrings(t, WRITTEN, ['written']);
});

const SERIALIZED = `
interface Item { id: number; title: string; summary(): string; }
class Book implements Item { pages = 10; constructor(public id: number, public title: string) {} summary(): string { return this.title + " (" + this.pages + "p)"; } }
class Film implements Item { id: number; title: string; minutes = 90; constructor(title: string) { this.title = title; this.id = 2; } summary(): string { return this.title; } }
export function serialized(): string {
  const items: Item[] = [new Book(1, "B"), new Film("F")];
  const byId = new Map<number, Item>();
  for (const item of items) byId.set(item.id, item);
  const found = byId.get(2);
  const titles = items.map(i => i.title);
  const sorted = [...items].sort((a, b) => b.title.localeCompare(a.title)).map(i => i.summary());
  return [JSON.stringify(items), found?.summary(), titles.join(), sorted.join(), Object.keys(items[0]!).join()].join(" ");
}
`;

test('values of an interface union serialize and list as the classes they are', async t => {
  await compareStrings(t, SERIALIZED, ['serialized']);
});
