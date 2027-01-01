import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// Classes extending Date (src/date-subclasses.mjs): every constructor form, Date's members on
// instances, instances given where a Date is expected, overrides, and console output.
test('classes extending Date construct, convert and share their Date as in Node.js', async t => {
  await compareStrings(t, `class Day extends Date {
  label(): string { return this.toISOString().slice(0, 10); }
  plus(days: number): Day {
    const next = new Day(this);
    next.setUTCDate(next.getUTCDate() + days);
    return next;
  }
  isWeekend(): boolean { const day = this.getUTCDay(); return day === 0 || day === 6; }
}
class Holiday extends Day {
  constructor(public readonly title: string, when: string | number = 0) { super(when); }
  get year(): number { return this.getUTCFullYear(); }
}
const EPOCH = new Day(0);
const iso = (date: Date): string => date.toISOString();
function postpone(date: Date): void { date.setTime(date.getTime() + 3600000); }

export function construct(): string {
  const all = [new Day(2024, 0, 15, 12), new Day(0), new Day('2024-03-01T00:00:00Z'), new Day(new Date(5)),
    new Day(EPOCH), new Day(2024, 1, 29, 23, 59, 59, 999), new Holiday('new year', '2025-01-01T00:00:00Z'), new Holiday('epoch')];
  return all.map(d => d.label()).join() + ' ' + new Day(NaN).getTime() + ' ' + (Day.now() > 0) + ' ' + Day.UTC(2000, 0)
    + ' ' + Day.parse('1970-01-01T00:00:00.000Z');
}

export function convert(): string {
  const a = new Day(2024, 0, 1);
  const b = new Day('2024-02-03T04:05:06Z');
  return [\`\${b}\`, String(b), b + '', b.toDateString(), b.toLocaleDateString('en-US', { timeZone: 'UTC' }),
    new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC' }).format(b), Number(b), +b, -b, b.valueOf(), b > a, a >= b,
    b.getTime() - a.getTime(), b instanceof Date, b instanceof Day, b instanceof Holiday, [b].join(), \`\${[a, b]}\`,
    [b].map(String).join(), [a, b].map(Number).join(), Array.from([a], d => d.getUTCFullYear()).join()].join('|');
}

export function share(): string {
  const day = new Day(Date.UTC(2024, 4, 1, 9));
  const dates: Date[] = [];
  dates.push(day);
  postpone(day);
  dates[0]!.setUTCFullYear(2000);
  const date: Date = day;
  const byDate = new Map<Date, string>([[day, 'mapped']]);
  const maybe: Day | undefined = [day].find(d => d.getUTCFullYear() === 2000);
  return [iso(day), iso(date), date === day, day !== date, byDate.get(day), new Date(day).getTime() === day.getTime(),
    maybe instanceof Date, maybe?.getTime(), JSON.stringify([day]), JSON.stringify({ when: day })].join(' ');
}

export function collections(): string {
  const start = new Day(Date.UTC(2024, 0, 10));
  const days = Array.from({ length: 6 }, (_, i) => start.plus(i));
  const seen = new Map<number, Day>();
  days.forEach(d => seen.set(d.getTime(), d));
  const unique = new Set<Day>([start, start, start.plus(0)]);
  const latest = days.reduce((best, d) => (d > best ? d : best), start);
  days.sort((x, y) => +y - +x);
  const record: Record<string, Holiday> = {};
  for (const title of ['b', 'a']) record[title] = new Holiday(title, title.charCodeAt(0));
  return [days.filter(d => d.isWeekend()).length, days[0]!.label(), latest.label(), seen.size, unique.size,
    Object.keys(record).join(), record['a']!.year, Object.keys(record['a']!).join(), JSON.stringify(record),
    days.length].join(' ');
}
`, ['construct', 'convert', 'share', 'collections']);
});

test('a Date subclass of another module, with this given as a Date', async t => {
  await compareStrings(t, `import { Day, between } from './day';
class Trip {
  start = new Day(Date.UTC(2024, 0, 1));
  constructor(readonly end: Day) {}
  nights(): number { return between(this.start, this.end); }
}
export function run(): string {
  const trip = new Trip(new Day(Date.UTC(2024, 0, 8)));
  trip.start.setUTCDate(3);
  return [trip.nights(), trip.end.until(new Date(Date.UTC(2024, 1, 1))), Day.first.label(), trip.end instanceof Date].join();
}
`, ['run'], { 'day.ts': `export function between(a: Date, b: Date): number { return Math.round((b.getTime() - a.getTime()) / 86400000); }
export class Day extends Date {
  static first = new Day(0);
  label(): string { return this.toISOString().slice(0, 10); }
  until(other: Date): number { return between(this, other); }
}
` });
});

test('overrides of Date members dispatch as in Node.js', async t => {
  await compareStrings(t, `class Day extends Date {
  override toString(): string { return this.toISOString().slice(0, 10); }
}
class Stamp extends Day {
  override toString(): string { return 'stamp ' + super.toString(); }
}
class Yearly extends Date {
  override toISOString(): string { return 'year ' + this.getUTCFullYear(); }
}
class Fixed extends Date {
  override getTime(): number { return 42; }
  override valueOf(): number { return 7; }
  override toJSON(): string { return 'fixed'; }
}
class Hidden extends Date {
  override valueOf(): number { return NaN; }
}
export function strings(): string {
  const a = new Day(0);
  const b: Day = new Stamp(86400000);
  const all = [a, b];
  return [\`\${a}\`, String(b), a + '', 'at ' + b, a.toString(), all.join(';'), b.getTime() - a.getTime(), b instanceof Stamp,
    a instanceof Stamp, a.toISOString()].join();
}
export function numbers(): string {
  const y = new Yearly(0);
  const bad = new Yearly(NaN);
  const f = new Fixed(1000);
  const others = [f, new Fixed(5)];
  return [JSON.stringify([new Hidden(0)]), y.toISOString(), JSON.stringify(y), JSON.stringify([y, bad]), f.getTime(), f.valueOf(), +f, f.getUTCSeconds(),
    f < others[1]!, JSON.stringify(others), new Date(f).getTime()].join(' ');
}
`, ['strings', 'numbers']);
});

test('console output of Date subclass instances matches Node.js', async t => {
  await matchesNode(t, `class Day extends Date {}
class Meeting extends Date {
  attendees: string[] = [];
  constructor(public title: string, when: number) { super(when); }
  get hour(): number { return this.getUTCHours(); }
  add(name: string): this { this.attendees.push(name); return this; }
}
interface Task { title: string; due: Day }
export function print(): string {
  const standup = new Meeting('standup', Date.UTC(2024, 4, 1, 9)).add('ann').add('bo');
  console.log(standup);
  const retro = new Meeting('retro', 0);
  console.log(standup, retro);
  console.log(new Day(0), new Day(NaN), [new Day(1)]);
  console.log('%s and %d', new Day(2), new Day(3));
  const tasks: Task[] = [{ title: 'a', due: new Day(Date.UTC(2024, 0, 31)) }];
  console.log(tasks, { deep: { list: [new Map([['m', standup]])] } });
  console.log(Array.from({ length: 4 }, (_, i) => new Day(i * 86400000)));
  return String(standup.hour);
}
export async function later(): Promise<string> {
  const make = async (value: number): Promise<Day> => { await null; return new Day(value); };
  const days = await Promise.all([make(1), make(2000)]);
  const first = days[0];
  if (first) first.setTime(first.getTime() + 500);
  const read = () => days[0]!.getTime();
  console.log(days);
  return String(read());
}
`);
});

test('toJSON called directly calls the members the class overrides', async t => {
  await compareStrings(t, `
class Stamp extends Date { override toISOString(): string { return 'at ' + super.toISOString(); } }
class Never extends Date { override valueOf(): number { return NaN; } }
class Both extends Stamp { override toJSON(): string { return '<' + super.toJSON() + '>'; } }
export function run(): string {
  const stamp = new Stamp(7);
  return [stamp.toJSON(), JSON.stringify(stamp), String(new Never(7).toJSON()), new Both(7).toJSON(), JSON.stringify([new Both(8)]), String(new Stamp(NaN).toJSON())].join();
}
`, ['run']);
});

// (TypeScript gives the list the type Date[].)
test('a list of Dates with an instance among them holds its Date', t => compareStrings(t, `class Day extends Date {}
export function run(): string {
  const day = new Day(1);
  const all = [new Date(0), day];
  all[1]!.setTime(5);
  return all.length + all.map(d => d.toISOString()).join() + day.getTime() + String(all[1] === day);
}
`, ['run']));

test('uses of Date subclasses that would differ are rejected', async t => {
  await rejects(t, [
    ['printing a Date that is an instance', `function show(d: Date): void { console.log(d); }
export function run(): void { show(new Day(0)); }`, /prints Date values/u],
    ['printing through console.log as a value', `export function run(): void { const all: Date[] = [new Day(0)]; all.forEach(console.log); }`, /prints Date values/u],
    ['an override a Date reference would not call', `class Named extends Date { override toString(): string { return 'n'; } }
function f(d: Date): string { return \`\${d}\`; }
export function run(): string { return f(new Named(0)); }`, /would not call the toString/u],
    ['valueOf of a Date reference', `class Negated extends Date { override valueOf(): number { return -super.valueOf(); } }
function f(a: Date, b: Date): boolean { return a < b; }
export function run(): string { return String(f(new Negated(0), new Negated(1))); }`, /would not call the valueOf/u],
    ['instanceof of the class on a Date', `export function run(): string { const d: Date = new Day(0); return String(d instanceof Day); }`, /tests or compares Date values/u],
    ['unknown', `export function run(): string { const u: unknown = new Day(0); return String(u instanceof Date); }`, /storing an instance/u],
    ['a mixed literal', `export function run(): string { return String([new Day(0), new Date(1)].length); }`, /need a declared type/u],
    ['instanceof on a mixed literal', `export function run(): string { return [new Date(0), new Day(1)].map(d => String(d instanceof Day)).join(); }`, /tests or compares Date values|need a declared type/u],
    ['an array given as Date[]', `function f(all: Date[]): number { return all.length; }
export function run(): string { const days = [new Day(0)]; return String(f(days)); }`, /cannot be used as Dates/u],
    ['structuredClone', `export function run(): string { return String(structuredClone(new Day(0)).getTime()); }`, /structuredClone/u],
    ['thrown', `export function run(): string { throw new Day(0); }`, /throwing an instance/u],
    ['toPrimitive', `class P extends Date { [Symbol.toPrimitive](): string { return 'p'; } }
export function run(): string { return \`\${new P(0)}\`; }`, /toPrimitive/u],
  ], 'class Day extends Date {}\n');
});
