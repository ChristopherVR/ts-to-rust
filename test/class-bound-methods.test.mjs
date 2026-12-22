// `bind` of methods and functions, methods kept in a `const`, and arrow functions using `this`
// in fields (initializers and constructor assignments), compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const log: string[] = [];
class Counter {
  n = 0;
  inc(by: number = 1): number { this.n += by; return this.n; }
  label(): string { return 'c' + this.n; }
  double(x: number): number { return x * 2; }
}
class Button {
  clicks = 0;
  first = 'first';
  handler: (e: string) => string;
  constructor(readonly name: string) {
    this.handler = this.onClick.bind(this);
  }
  onClick(e: string): string { this.clicks++; return this.name + e + this.clicks; }
}
class Loud extends Button {
  override onClick(e: string): string { return 'LOUD ' + super.onClick(e); }
}
class Logger {
  lines: string[] = [];
  log(line: string): void { this.lines.push(line); }
}
class Service {
  handler = this.run.bind(this);
  later = (x: string): string => x + this.suffix + this.count;
  count = 1;
  suffix = '?';
  constructor(private readonly logger: Logger) {}
  run(x: string): void { this.logger.log('run ' + x + this.suffix); }
  go(): void {
    const write = this.logger.log.bind(this.logger);
    write('a');
    ['b', 'c'].forEach(this.run.bind(this));
  }
}
class Early {
  value: number;
  read: () => number;
  seen: number;
  maybe?: () => string;
  constructor(start: number) {
    this.read = () => this.value + start;
    this.maybe = () => 'm' + this.value;
    this.value = 1;
    this.value = 2;
    this.seen = this.read();
    this.value = 3;
  }
}
function add(a: number, b: number): number { return a + b; }
function fail(message: string): string { throw new Error(message); }

export function bound(): string {
  const c = new Counter();
  const inc = c.inc.bind(c);
  inc();
  inc(5);
  const five = c.inc.bind(c, 5);
  five();
  return String(c.n) + c.label.bind(c)() + five();
}
export function aliased(): string {
  const c = new Counter();
  const double = c.double;
  return String(double(4)) + double(5);
}
export function partial(): string {
  const inc = add.bind(null, 1);
  const tens = [add.bind(undefined, 10)].map(f => f(1)).join();
  const thrower = fail.bind(null, 'boom');
  let caught = '';
  try { thrower(); } catch (error) { caught = (error as Error).message; }
  return [1, 2, 3].map(x => inc(x)).join() + tens + caught;
}
export function handlers(): string {
  const a = new Button('ok');
  const b = new Loud('loud');
  const all = [a, b].map(button => button.handler('!') + button.handler('?'));
  return all.join() + a.clicks + b.clicks;
}
export function services(): string {
  const logger = new Logger();
  const service = new Service(logger);
  service.go();
  service.handler('h');
  service.suffix = '!';
  service.count = 7;
  return logger.lines.join() + service.later('z');
}
export function early(): string {
  const item = new Early(10);
  const before = item.read();
  item.value = 7;
  return [item.seen, before, item.read(), item.maybe ? item.maybe() : 'none'].join();
}
export function repeated(): string {
  let total = 0;
  for (let i = 0; i < 200; i++) total += new Service(new Logger()).later('').length;
  return String(total);
}
`;

test('bound methods and functions, and arrow function fields using this', async t => {
  await compareStrings(t, SOURCE, ['bound', 'aliased', 'partial', 'handlers', 'services', 'early', 'repeated']);
});

test('bound methods the compiler cannot reproduce still fail', async t => {
  const counter = 'class C { n = 0; get1(): number { return this.n; } }\n';
  await rejects(t, [
    ['a method using this kept without its object', counter + 'export function f(): number { const a = new C(); const g = a.get1; return g(); }', /a method cannot be used as a value/u],
    ['a field initializer calling a method', 'class C { a = this.make(); make(): number { return 1; } }\nexport function f(): number { return new C().a; }', /the object does not exist yet/u],
  ]);
});
