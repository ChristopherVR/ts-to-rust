import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Compound assignments, increments and logical assignments through a getter and setter pair:
// JavaScript evaluates the object once, calls the getter, then the value and the setter.
const SOURCE = `
let log: string[] = [];
class Order {
  private _t = 0; private _s = 'a'; private _o: number | undefined;
  get total(): number { log.push('get'); return this._t; }
  set total(v: number) { log.push('set ' + v); this._t = v; }
  get name(): string { return this._s; }
  set name(v: string) { this._s = v; }
  get opt(): number | undefined { log.push('read opt'); return this._o; }
  set opt(v: number | undefined) { log.push('write opt'); this._o = v; }
  static _c = 1;
  static get count(): number { return Order._c; }
  static set count(v: number) { Order._c = v; }
}
const orders = [new Order()];
function pick(): Order { log.push('pick'); return orders[0]!; }
function five(): number { log.push('five'); return 5; }
export function statements(): string {
  log = [];
  const o = new Order();
  o.total += five(); o.total++; o.total *= 2; o.total -= 1; o.total **= 2; o.total--; o.total %= 7;
  o.name += 'bc';
  pick().total += five();
  o.opt ??= 3; o.opt ??= 9; o.opt ||= 11; o.opt &&= 12;
  Order.count += 2; Order.count++;
  return \`\${o.total} \${o.name} \${o.opt} \${orders[0]!.total} \${Order.count} \${log.join(';')}\`;
}
export function values(): string {
  log = [];
  const o = new Order();
  const a = (o.total += 3);
  const b = o.total++;
  const c = ++o.total;
  const d = (o.opt ??= 4);
  const e = (o.opt ??= 8);
  const f = (o.name += 'y');
  const g = (Order.count = 7);
  const h = Order.count++;
  const i = pick().total--;
  return [a, b, c, d, e, f, g, h, i, Order.count, log.join(';')].join();
}
class Base { protected _n = 0; get n(): number { return this._n; } set n(v: number) { this._n = v; } bump(): void { this.n += 1; this.n++; } }
class Sub extends Base { override get n(): number { return this._n * 1; } override set n(v: number) { this._n = v + 100; } }
export function overridden(): string {
  const list: Base[] = [new Base(), new Sub()];
  for (const item of list) { item.bump(); item.n += 2; }
  const s = new Sub();
  const v = (s.n += 3);
  const t = s.n++;
  return \`\${list.map(item => item.n).join()} \${v} \${t} \${s.n} \${++s.n} \${s.n}\`;
}
`;

test('compound assignments through accessors match Node.js', t => compareStrings(t, SOURCE, ['statements', 'values', 'overridden']));
