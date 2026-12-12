interface Entry {
  readonly name: string;
  created?: Date;
  modified: Date | undefined;
}

function fileTimeDate(ticks: bigint): Date | undefined {
  const ms = ticks / 10000n - 11644473600000n;
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function describe(entry: Entry): string {
  const copy = entry.created && new Date(entry.created);
  return entry.name + ' ' + (copy === undefined ? 'none' : copy.toISOString()) + ' '
    + (copy === entry.created) + ' ' + (entry.modified?.getTime() ?? -1);
}

export function records(): string {
  const created = fileTimeDate(132223104000000000n);
  const a: Entry = created ? { name: 'a', created, modified: created } : { name: 'a', modified: created };
  const b: Entry = { name: 'b', modified: undefined };
  return describe(a) + ' | ' + describe(b) + ' | ' + String(fileTimeDate(0n)?.getTime());
}

export function identity(): string {
  const a = new Date(1000);
  const b = a;
  const c = new Date(a);
  b.setTime(5000);
  return `${a === b},${a === c},${a.getTime()},${c.getTime()},${a.valueOf()},${a < c},${c <= a},${a > c},${a !== c}`;
}

export function fields(): string {
  const out: string[] = [];
  for (const t of [0, -1, 951782400000, 1583020800000, -62198755200000, 8.64e15, -8.64e15, 253402300799999, 1e12 + 0.7, -0.5]) {
    const d = new Date(t);
    out.push([d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours(),
      d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].join(' ') + ' ' + d.toISOString());
  }
  const bad = new Date(NaN);
  out.push([bad.getUTCFullYear(), bad.getUTCDay(), bad.getTime(), new Date(8.64e15 + 1).getTime()].join(' '));
  return out.join(';');
}

export function utc(): string {
  return [Date.UTC(2020), Date.UTC(2020, 1, 29, 12, 30, 15, 250), Date.UTC(99, 11), Date.UTC(-1, 0), Date.UTC(1e6, 0),
    Date.UTC(275760, 8, 13), Date.UTC(275760, 8, 13, 0, 0, 0, 1), Date.UTC(2020, 13, -5, 25, 61, -1, 1.9),
    Date.UTC(2020, NaN), Date.UTC(2020.9, -0.5), Date.UTC(1970, 0, 1, 0, 0, 0, -0.5),
    Date.UTC(2000, -13), Date.UTC(2000, 1e7), Date.UTC(-1e6 - 1, 0), Date.UTC(Infinity), Date.UTC(1970, 0, Infinity)].join(',');
}

export function setters(): string {
  const d = new Date(Date.UTC(2020, 0, 31, 10, 20, 30, 400));
  const out: number[] = [d.getTime()];
  out.push(d.setUTCMonth(1));
  out.push(d.setUTCDate(0));
  out.push(d.setUTCFullYear(2021, 5));
  out.push(d.setUTCFullYear(2022, 1, 29));
  out.push(d.setUTCHours(25));
  out.push(d.setUTCHours(1, 2, 3, 4));
  out.push(d.setUTCMinutes(70, 5));
  out.push(d.setUTCSeconds(-1, 999));
  out.push(d.setUTCMilliseconds(1500.7));
  out.push(d.setUTCMonth(3, 31));
  out.push(d.setTime(-0.9));
  out.push(d.setUTCHours(NaN));
  out.push(d.setUTCMonth(1));
  out.push(d.setUTCDate(3));
  out.push(d.setUTCFullYear(2000));
  out.push(d.getTime());
  out.push(d.setTime(8.64e15 + 10));
  out.push(d.setUTCFullYear(1999, 11, 31));
  out.push(d.setUTCMilliseconds(Infinity));
  return out.join(',');
}

export function parse(): string {
  const texts = ['2024-03-10T02:30', '2024-11-03T01:30', '2024-10-06T02:15', '2024-04-07T01:45',
    '0001-01-01T00:00', '2020-02-29T24:00', '2020-01-02T03:04:05.6789', '+275760-09-13T00:00',
    '-271821-04-20T00:00', '2020', '2020-02', '2020-02-30', '2020-02-31', '2020-01-01T24:00Z',
    '2020-01-01T24:00:00.001Z', '2020-01-01T10:00Z', '2020-01-01T10:00:00.1Z', '2020-01-01T10:00:00.12345Z',
    '2020-01-01t10:00z', '2020-01-01T10:00:00+05:30', '+002020-01-01', '-000001-01-01T00:00Z',
    '2020-01-01T10:00:60Z', '2020-01-01T10:00:00.Z', '2020-01-01T10:00:00,5Z', '2020-01-01T10Z',
    '2020-01-01T10:00:00+0530', '2020-02-29T00:00:00z', '2019-02-29', '2020-01-01T10:00:00.5+01:00',
    '2020-01-01T10:00:00.0123456789012Z', '2020-01-01T10:00:00.007Z', '2020-01-01T10:00:00.05Z',
    '+275760-09-13T00:00:00.000Z', '+275760-09-13T00:00:00.001Z', '-271821-04-20T00:00Z',
    '-271821-04-19T23:59:59.999Z', '2020-01-01T10:00+24:00', '2020-01-01T10:00+23:59', '2020-01-01T23:60Z',
    '2020-01-01T10:00:00.000+00:60', '0000-01-01', '9999-12-31T23:59:59.999Z', '2020-01-01T'];
  const out: string[] = [];
  for (const text of texts) out.push(text + '=' + Date.parse(text) + '/' + new Date(text).getTime());
  return out.join(';');
}

export function iso(): string {
  return [new Date(Date.UTC(10000, 0)).toISOString(), new Date(Date.UTC(-1, 0)).toISOString(),
    new Date(Date.UTC(0, 0)).toISOString(), new Date('2020-05-06T07:08:09.010Z').toISOString(),
    new Date(-1).toISOString(), String(Date.now() > 1.7e12), String(new Date().getTime() > 1.7e12)].join(' ');
}

class Stamp {
  at = new Date(5);
  bump(): number {
    this.at.setTime(this.at.getTime() + 1);
    return this.at.getTime();
  }
}

export function objects(): string {
  const stamp = new Stamp();
  const held = stamp.at;
  stamp.bump();
  const list = [held, new Date(held)];
  list[1]!.setUTCFullYear(2001);
  return `${stamp.bump()},${held.getTime()},${held === stamp.at},${list[0] === held},${list[1]!.getTime()}`;
}

export function legacy(): string {
  const out: number[] = [];
  const d = new Date(NaN);
  for (const y of [99.5, 0, -0.5, 100, NaN, 2024, -1]) {
    out.push(d.setYear(y), d.getYear(), d.getTime());
  }
  return out.join(',');
}

export function localized(): string {
  const out: string[] = [];
  for (const time of [NaN, -8.64e15, 8.64e15, -1, 0, 43200000, Date.parse('0000-01-01'), Date.parse('0099-01-01'),
    Date.UTC(2024, 2, 10, 6, 59, 59), Date.UTC(2024, 2, 10, 7), Date.UTC(2024, 10, 3, 6)]) {
    const d = new Date(time);
    out.push(d.toLocaleString('en-US'), d.toLocaleDateString('en-US'), d.toLocaleTimeString('en-US'),
      d.toLocaleString('en-GB'), d.toLocaleDateString('en-GB'), d.toLocaleTimeString('en-GB'));
  }
  return out.join('|');
}
