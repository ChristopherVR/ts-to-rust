// Dynamically typed values (`unknown`, `object`, `Record<string, unknown>`, JSON.parse results):
// property order, numbers, sharing through aliases, narrowing, JSON.parse errors and boxing,
// compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const PARSED = `function describe(value: unknown): string {
  if (typeof value === 'string') return 's:' + value;
  if (typeof value === 'number') return 'n:' + String(value);
  if (typeof value === 'boolean') return value ? 'b:yes' : 'b:no';
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array:' + String(value.length);
  return 'object';
}

export function parsed(): string {
  const data: unknown = JSON.parse('{"b":1,"2":[1,"x",null,true],"a":{"c":-0},"1":"one"}');
  const out: string[] = [];
  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    for (const key of Object.keys(record)) out.push(key + '=' + describe(record[key]));
    out.push(JSON.stringify(record));
    record['z'] = 5;
    record.b = 'changed';
    const alias = record;
    alias['new'] = [1, 2];
    delete record['a'];
    out.push(JSON.stringify(data));
    out.push(String('b' in record) + String('q' in record));
  }
  return out.join('|');
}
`;

const VALUES = `function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function show(value: unknown): string {
  const text = JSON.stringify(value);
  return text === undefined ? 'undefined' : text;
}

export function ordering(): string {
  const object: Record<string, unknown> = {};
  object['b'] = 1;
  object['10'] = 2;
  object['a'] = 3;
  object['2'] = 4;
  object['4294967295'] = 5;
  object['4294967294'] = 6;
  object['-1'] = 7;
  object['01'] = 8;
  object['b'] = 9;
  const parsed: unknown = JSON.parse('{"z":1,"3":2,"y":3,"0":4}');
  return Object.keys(object).join(',') + '|' + JSON.stringify(object) + '|' + show(parsed);
}

export function numbers(): string {
  const values: unknown = JSON.parse('[-0, 0, 1e21, 1e-7, 123.456, 5e-324, 1.7976931348623157e308, 1E400, -1e-400, 0.1]');
  const out: string[] = [show(values)];
  if (Array.isArray(values)) {
    for (const item of values) {
      if (typeof item === 'number') out.push(String(item) + ':' + String(item === 0) + ':' + String(Object.is(item, -0)));
    }
  }
  const nan: unknown = NaN;
  const minus: unknown = -0;
  out.push(String(nan === nan), show(nan), show(minus), String(minus), String(Number.isNaN(nan)), String(Number.isFinite(minus)));
  return out.join('|');
}

export function sharing(): string {
  const root: Record<string, unknown> = { list: [1, 2], inner: { n: 1 } };
  const list = root['list'];
  const inner = root.inner;
  const out: string[] = [];
  if (Array.isArray(list)) {
    list.push(3);
    const again: unknown = root['list'];
    out.push(String(again === list), show(root));
  }
  if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
    const view = inner as Record<string, unknown>;
    view['m'] = 'x';
    out.push(show(root['inner']), String(root['inner'] === inner));
  }
  const copy: unknown = JSON.parse(JSON.stringify(root));
  out.push(String(copy === root), show(copy));
  const twin: Record<string, unknown> = { a: root, b: root };
  out.push(String(twin['a'] === twin['b']), show(twin));
  return out.join('|');
}

export function narrowing(): string {
  const items: unknown = JSON.parse('["a", 1, true, null, {"k": "v"}, [2], -0]');
  const out: string[] = [];
  if (Array.isArray(items)) {
    for (const item of items) {
      if (isText(item)) out.push('text ' + item.toUpperCase());
      else if (typeof item === 'number') out.push('number ' + (item + 1).toFixed(1));
      else if (typeof item === 'boolean') out.push('bool ' + String(!item));
      else if (item === null) out.push('null');
      else if (Array.isArray(item)) out.push('array ' + String(item.length));
      else if (typeof item === 'object' && 'k' in item) out.push('object ' + typeof item + ' ' + String((item as Record<string, unknown>)['k']));
      out.push(typeof item);
    }
  }
  return out.join('|');
}

export function conversions(): string {
  const values: unknown = JSON.parse('[[1, [2, [3, null]], null, {}], {}, "  12 ", true, null, [5], [], [1,2]]');
  const out: string[] = [];
  if (Array.isArray(values)) {
    for (const value of values) out.push(String(value) + '=' + String(Number(value)) + '=' + String(Boolean(value)) + \`=\${value}\`);
  }
  return out.join('|');
}

export function chains(): string {
  const data: unknown = JSON.parse('{"a":{"b":{"c":1}},"n":null}');
  const record = data as Record<string, unknown> | undefined;
  const a = record?.['a'] as Record<string, unknown> | undefined;
  const missing = record?.['zz'] as Record<string, unknown> | undefined;
  const n = record?.['n'] as Record<string, unknown> | null | undefined;
  return [show(a?.['b']), show(missing?.['b']), show(n?.['b']), show(record?.['n'] ?? 'fallback'),
    show(record?.['zz'] ?? 'fallback'), show(record?.['a'] || 0), show(record?.['n'] || 0), show(record?.['n'] && 1)].join('|');
}

export function boxing(): string {
  const maybe: string | undefined = undefined;
  const nothing: number | null = null;
  const either: string | number = 4;
  const object: Record<string, unknown> = { text: 'a', num: 1.5, flag: false, maybe, nothing, either, list: [1, 'two', [3]],
    nested: { deep: [true] }, 7: 'seven', 'quoted key': 'q' };
  const list: unknown[] = [maybe, nothing, either, -0];
  object['list2'] = list;
  return show(object) + '|' + show(list) + '|' + JSON.stringify(object, undefined, 2) + '|' + JSON.stringify(list, null, '--');
}

export function entries(): string {
  const data: unknown = JSON.parse('{"x":1,"y":[2],"1":"one"}');
  const out: string[] = [];
  if (typeof data === 'object' && data !== null) {
    for (const [key, value] of Object.entries(data)) out.push(key + ':' + show(value));
    for (const value of Object.values(data)) out.push(show(value));
    out.push(String(Object.hasOwn(data, 'x')), String(Object.hasOwn(data, 'q')), String('y' in data));
  }
  const array: unknown = JSON.parse('[10, 20]');
  if (typeof array === 'object' && array !== null) out.push(Object.keys(array).join(','), show(Object.values(array)));
  return out.join('|');
}

export function growing(): string {
  const items: unknown[] = [1];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item === 'number' && item < 4) items.push(item + 1);
    out.push(show(item));
  }
  return out.join(',') + '|' + show(items);
}
`;

const JSON_DATA = `interface Message { id: number; payload: unknown; meta?: Record<string, unknown> }

function parseOrError(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    return 'ok ' + String(JSON.stringify(value));
  } catch (error) {
    if (error instanceof SyntaxError) return 'SyntaxError: ' + error.message;
    return 'other';
  }
}

export function errors(): string {
  const cases = ['', ' ', '{', '[', '{"a"', '{"a":', '{"a":1', '{"a":1,', '{a:1}', '[1,]', '[1 2]', 'tru', 'truex', 'nul',
    '"abc', '"a\\\\x"', '"\\\\u12"', '1.', '01', '-', '1e', '{"a":1}x', '  1  2', '"a\\nb"', 'NaN', '[,1]', '{"a" 1}', '{,}',
    'é', '123456789012345678901234567890x', '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,x]',
    '{"a":1}\\n\\n  x', '[\\n1,\\n2\\nx]', 'trux', 'tx', 't', '"\\\\u12', '"\\\\', '"\\\\u', '-01', '1.e5', '1e+', '1e+x', '-x',
    '1.5.3', '[1,2', '{"a":1 "b"', '\\r\\n\\r\\nx', '{"a":1}\\r\\n  x', '{"a":1}\\r\\r x', 'Infinity', 'undefined', '[object Object]',
    ' NaN', '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,x,20,21,22,23,24,25]', '[1,2,3,4,x,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25]',
    '12345678901234567890x', 'x1234567890123456789', 'x12345678901234567890', 'x123456789012345678901', '"\\ud800"', '{"__proto__":1}',
    '1E400', '-0', '{"a":tru}', '{"\\\\x":1}', '[01]', '[1.]', '{"a":-}', '"\\\\ud83d\\\\ude00\\\\u0041\\\\/\\\\b\\\\f\\\\n\\\\r\\\\t"',
    '{"a":1,"a":2,"b":{"a":[]}}', '  [ 1 , { "x" : [ ] } ]  ', '"\\u0001"', '0.0000001', '-1.5e-3', '2e308'];
  return cases.map(parseOrError).join('\\n');
}

function pick(message: Message): string {
  const meta = message.meta;
  const tag = meta?.['tag'];
  return String(message.id) + ':' + (typeof tag === 'string' ? tag : 'none') + ':' + JSON.stringify(message);
}

export function records(): string {
  const payload: unknown = JSON.parse('{"x":[1,{"y":null}],"u":"\\\\u0007"}');
  const a: Message = { id: 1, payload };
  const b: Message = { id: 2, payload: [undefined, 1], meta: { tag: 'two', skip: undefined, n: -0 } };
  const c: Message = { id: 3, payload: undefined };
  const list: Message[] = [a, b, c];
  return list.map(pick).join('|') + '|' + JSON.stringify(list, undefined, 1);
}

function count(values: readonly Record<string, unknown>[]): number {
  let total = 0;
  for (const value of values) {
    const n = value['n'];
    if (typeof n === 'number') total += n;
  }
  return total + values.length;
}

export function parameters(): string {
  const parsed: unknown = JSON.parse('[{"n":1},{"n":"2"},{"n":3}]');
  let state: unknown = 'start';
  const first = typeof state;
  const out: string[] = [first];
  if (Array.isArray(parsed)) out.push(String(count(parsed)));
  state = parsed;
  out.push(String(Array.isArray(state)));
  state = 5;
  out.push(typeof state);
  const map = new Map<string, unknown>();
  map.set('a', parsed);
  map.set('b', 'text');
  const got = map.get('a');
  out.push(String(got === parsed), String(map.get('c') === undefined), JSON.stringify(map.get('b')) ?? '?');
  return out.join('|');
}

class Holder {
  value: unknown = null;
  set(next: unknown): void {
    this.value = next;
  }
}

export function fields(): string {
  const holder = new Holder();
  const shared: Record<string, unknown> = { count: 0 };
  holder.set(shared);
  shared['count'] = 1;
  const held = holder.value;
  const out = [JSON.stringify(held), String(held === shared)];
  if (typeof held === 'object' && held !== null) (held as Record<string, unknown>)['count'] = 2;
  out.push(JSON.stringify(shared));
  return out.join('|');
}
`;

const METHODS = `function attempt(run: () => string): string {
  try {
    return run();
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message : 'other';
  }
}

export function errors(): string {
  const data: unknown = JSON.parse('{"a":null,"s":"abc","n":5,"list":[1,2]}');
  const record = data as Record<string, unknown>;
  const out: string[] = [];
  out.push(attempt(() => String((record['a'] as Record<string, unknown>)['x'])));
  out.push(attempt(() => String((record['missing'] as Record<string, unknown>).y)));
  out.push(attempt(() => String((record['a'] as unknown[])[0])));
  out.push(attempt(() => { (record['a'] as Record<string, unknown>)['x'] = 1; return 'set'; }));
  out.push(attempt(() => { (record['nope'] as Record<string, unknown>)[3] = 1; return 'set'; }));
  out.push(attempt(() => { (record['s'] as unknown as Record<string, unknown>)['x'] = 1; return 'set'; }));
  out.push(attempt(() => { (record['s'] as unknown as Record<string, unknown>)['0'] = 1; return 'set'; }));
  out.push(attempt(() => { (record['n'] as unknown as Record<string, unknown>)['x'] = 1; return 'set'; }));
  out.push(attempt(() => { delete (record['a'] as Record<string, unknown>)['x']; return 'deleted'; }));
  out.push(attempt(() => { delete (record['s'] as unknown as Record<string, unknown>)['length']; return 'deleted'; }));
  out.push(attempt(() => { delete (record['s'] as unknown as Record<string, unknown>)['zz']; return 'deleted'; }));
  out.push(attempt(() => String('k' in (record['s'] as unknown as Record<string, unknown>))));
  out.push(attempt(() => String('k' in (record['n'] as unknown as Record<string, unknown>))));
  out.push(attempt(() => String('k' in (record['a'] as unknown as Record<string, unknown>))));
  out.push(attempt(() => Object.keys(record['a'] as Record<string, unknown>).join()));
  out.push(attempt(() => String(Object.hasOwn(record['missing'] as Record<string, unknown>, 'k'))));
  out.push(attempt(() => String(Object.entries(record['a'] as Record<string, unknown>).length)));
  out.push(attempt(() => (record['a'] as object).toString()));
  return out.join('\\n');
}

export function inherited(): string {
  const data: unknown = JSON.parse('{"a":{"b":1},"list":[1,"x",null,[2,3]],"s":"str","n":-0,"t":true}');
  const record = data as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ['a', 'list', 's', 'n', 't']) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    out.push(key + ':' + value.toString() + ':' + String(value.constructor === Object) + String(value.constructor === Array)
      + String(value.constructor === String) + String(value.constructor === Number) + String(value.constructor === Boolean));
  }
  out.push(String(record.hasOwnProperty('a')), String(record.hasOwnProperty('toString')), String('toString' in record),
    String('hasOwnProperty' in record), String('map' in record), String('zzz' in record), String(record.constructor !== Object));
  const list = record['list'];
  if (Array.isArray(list)) out.push(String('map' in list), String('length' in list), String(list.hasOwnProperty(0)), String(list.hasOwnProperty('3')),
    String(list.hasOwnProperty(4)), list.toString());
  return out.join('|');
}

export function arrays(): string {
  const data: unknown = JSON.parse('[3,"x",null,[2,3],{"k":1},true,-0,NaN]'.replace('NaN', '"nan"'));
  const out: string[] = [];
  if (Array.isArray(data)) {
    out.push(data.join('-'), data.join(), String(data.indexOf('x')), String(data.includes(null)), String(data.indexOf(0)),
      String(data.lastIndexOf(3)), String(data.includes('nope')), JSON.stringify(data.slice(1, 3)), JSON.stringify(data.at(-1)),
      JSON.stringify(data.concat([1, 2])));
    out.push(data.map(item => typeof item).join(','));
    out.push(JSON.stringify(data.filter(item => typeof item === 'number' || item === null)));
    out.push(String(data.some(item => item === null)), String(data.every(item => item !== undefined)));
    out.push(JSON.stringify(data.find(item => Array.isArray(item) || item === 0)), String(data.findIndex(item => typeof item === 'boolean')));
    let count = 0;
    data.forEach(item => { if (typeof item === 'string') count += 1; });
    out.push(String(count), String(data.reduce((total: number, item) => total + (typeof item === 'number' ? item : 0), 0)));
    const nested = data[3];
    if (Array.isArray(nested)) out.push(String(nested.map(item => Number(item) * 2).join('+')));
  }
  return out.join('|');
}
`;

test('TypeErrors, inherited properties and array methods of dynamic values match JavaScript', async t => {
  await compareStrings(t, METHODS, ['errors', 'inherited', 'arrays']);
});

test('JSON.parse into a dynamic value matches JavaScript', async t => {
  await compareStrings(t, PARSED, ['parsed']);
});

test('dynamic values match JavaScript', async t => {
  await compareStrings(t, VALUES, ['ordering', 'numbers', 'sharing', 'narrowing', 'conversions', 'chains', 'boxing', 'entries', 'growing']);
});

test('JSON.parse errors and dynamic fields match JavaScript', async t => {
  await compareStrings(t, JSON_DATA, ['errors', 'records', 'parameters', 'fields']);
});

test('dynamic values outside the exact forms fail at conversion', async t => {
  await rejects(t, [
    ['method call', "export function f(x: unknown): string { return String((x as Record<string, unknown>).valueOf()); }\nexport function g(): string { return f(1); }\n", /unsupported/u],
    ['loose equality', "export function f(): boolean { const x: unknown = JSON.parse('1'); return x == 1; }\n", /loose equality/u],
    ['compound assignment', "export function f(): void { const x: Record<string, unknown> = {}; x['a'] ??= 1; }\n", /unsupported|assignment/u],
    ['proto literal', "export function f(): unknown[] { const x: Record<string, unknown> = { __proto__: null }; return [x]; }\n", /__proto__/u],
    ['spread literal', "export function f(): string { const a: Record<string, unknown> = {}; const b: Record<string, unknown> = { ...a }; return JSON.stringify(b); }\n", /plain properties/u],
    ['reviver', "export function f(): string { const x: unknown = JSON.parse('1', (k, v) => v); return String(x); }\n", /reviver|unsupported/u],
    ['type guard filter', "export function f(): number { const x: unknown = JSON.parse('[1]'); if (Array.isArray(x)) return x.filter((v): v is number => typeof v === 'number').length; return 0; }\n", /type guard/u],
    ['callback changing the array', "export function f(): number { const x: unknown = JSON.parse('[1]'); if (Array.isArray(x)) return x.map(v => { x[0] = 2; return 1; }).length; return 0; }\n", /cannot change/u],
    ['record to dynamic', "interface P { a: number }\nexport function f(p: P): string { const x: Record<string, unknown> = { p }; return JSON.stringify(x); }\n", /unsupported|cannot/u],
  ]);
});
