// Dynamically typed values (`unknown`, `object`, `Record<string, unknown>`, JSON.parse results):
// property order, numbers, sharing through aliases, narrowing, JSON.parse errors and boxing,
// compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('dynamic map preserves holes and observes later elements at visit time', async t => {
  await compareStrings(t, `
function show(item: unknown): string { return typeof item; }
export function sparse(): string {
  const items: unknown[] = [1, , 3, undefined, 5, 6];
  const joined = items.map(item => String(item)).join('/');
  const kinds = items.map(show).join(',');
  const keys = Object.keys(items.map(item => Number(item))).join(',');
  const own = Object.hasOwn(items.map(Boolean), 1);
  const sliced = items.map(String).slice(1, 4);
  const json = JSON.stringify(items.map(item => item !== undefined));
  const visits: number[] = [];
  const mapped = items.map((item, index): unknown => {
    visits.push(index);
    if (index === 0) {
      delete items[2];
      items.push(7);
    }
    if (index === 3) items.length = 4;
    return item;
  });
  return [joined, kinds, keys, String(own), Object.keys(sliced).join(','), json,
    visits.join(','), String(mapped.length), Object.keys(mapped).join(','),
    String(1 in mapped), String(3 in mapped), JSON.stringify(mapped), JSON.stringify(items)].join('|');
}
`, ['sparse']);
});

test('dynamic arrays enumerate named keys after indices and keep them across length changes', async t => {
  await compareStrings(t, `
type Data = Record<string, unknown>;
export function named(): string {
  const list: Data = JSON.parse('[10,20]');
  const alias = list;
  list.label = 'start';
  list['01'] = 'leading';
  list[-1] = 'negative';
  alias['4294967295'] = 'limit';
  alias[1.5] = undefined;
  alias[3] = 30;
  list.label = 'last';
  const out = [String(alias.length), JSON.stringify(Object.entries(list)), JSON.stringify(list),
    String(Object.hasOwn(list, 1.5)), String(Object.hasOwn(alias, -1)), String('01' in alias), String(alias[-1])];
  delete list.label;
  list.length = 1;
  alias.label = 'again';
  const copy: Data = { ...list };
  out.push(Object.keys(alias).join(','), JSON.stringify(Object.values(alias)), JSON.stringify(copy));
  if (Array.isArray(list)) {
    const sliced = list.slice();
    list.reverse();
    out.push(Object.keys(sliced).join(','), String('label' in sliced), String(alias.label));
  }
  return out.join('|');
}
export function inherited(): string {
  const data: Data = JSON.parse('[1,2]');
  data['join'] = false;
  const out = [String(data), data.toString(), typeof data['join']];
  delete data['join'];
  out.push(String(data), typeof data['join'], String(Object.hasOwn(data, 'join')));
  data['toString'] = 7;
  try { out.push(String(data)); } catch (e) { out.push(String(e)); }
  return out.join('|');
}
`, ['named', 'inherited']);
});

test('dynamic arrays keep own symbols distinct from indexed elements across aliases', async t => {
  await compareStrings(t, `
type Data = Record<PropertyKey, unknown>;
export function copies(): string {
  const items: unknown[] = [1, 2, 3];
  const data = items as unknown as Data;
  const k = Symbol('length');
  const value: Data = { label: 'first' };
  data[k] = value;
  const copy = items.slice(1);
  items.push(4);
  delete data[0];
  const nested = data[k] as Data;
  nested.label = 'changed';
  return [String(items.pop()), JSON.stringify(items), JSON.stringify(copy), String(value.label),
    String(data[k] === value), String(Object.hasOwn(items, k)), String(k in copy),
    String(Object.getOwnPropertySymbols(copy).length), Object.keys(data).join(',')].join('|');
}
export function symbols(): string {
  const data: Data = JSON.parse('[10,20]');
  const alias = data;
  const a = Symbol('0');
  const b = Symbol('0');
  const c = Symbol.for('length');
  data[a] = 'one';
  alias[b] = undefined;
  data[c] = data;
  alias[a] = 'changed';
  const keys = Object.getOwnPropertySymbols(alias);
  const out = [String(Array.isArray(data)), String(data.length), String(data[0]), String(data[a]),
    String(keys.length), String(keys[0] === a), String(keys[1] === b), String(keys[2] === c),
    String(b in data), String(Object.hasOwn(data, b)), String(alias.hasOwnProperty(a)),
    String(alias[Symbol.for('length')] === data), String(Symbol('0') in data),
    Object.keys(data).join(','), JSON.stringify(Object.values(data)), JSON.stringify(Object.entries(data)),
    JSON.stringify(data)];
  delete alias[a];
  out.push(String(data[a] === undefined), String(a in data), String(Object.hasOwn(alias, a)));
  data.length = 1;
  data[a] = 'new';
  const after = Object.getOwnPropertySymbols(data);
  out.push(String(after[0] === b), String(after[1] === c), String(after[2] === a),
    String(alias[a]), String(alias.length), JSON.stringify(alias));
  delete data[c];
  return out.join('|');
}
`, ['symbols', 'copies']);
});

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

const CHANGES = `function attempt(run: () => string): string {
  try {
    return run();
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message
      : error instanceof RangeError ? 'RangeError: ' + error.message : 'other';
  }
}

export function holes(): string {
  const data: unknown = JSON.parse('{"list":[1,2,3],"o":{}}');
  const record = data as Record<string, unknown>;
  const list = record['list'] as unknown[];
  const out: string[] = [];
  list[5] = 'six';
  out.push(String(list.length), JSON.stringify(list), Object.keys(list).join(), String(3 in list), String(5 in list));
  delete list[1];
  out.push(JSON.stringify(list), String(1 in list), String(list[1]), list.join('-'), String(list));
  out.push(String(list.indexOf(undefined)), String(list.includes(undefined)), String(list.lastIndexOf(undefined)));
  out.push(JSON.stringify(list.slice(0, 3)), String(list.slice(0, 3).length), String(1 in list.slice(0, 3)));
  out.push(JSON.stringify(Object.entries(list)), JSON.stringify(Object.values(list)));
  const seen: string[] = [];
  list.forEach((item, index) => { seen.push(index + '=' + String(item)); });
  out.push(seen.join(','));
  out.push(String(list.filter(item => item !== 'six').length), String(list.some(item => item === undefined)),
    String(list.every(item => item !== undefined)), String(list.findIndex(item => item === undefined)),
    String(list.find(item => item === undefined)));
  list.length = 2;
  out.push(JSON.stringify(list), String(list.length));
  list.length = 4;
  out.push(JSON.stringify(list), String(2 in list));
  out.push(attempt(() => { list.length = -1; return 'set'; }));
  out.push(attempt(() => { list.length = 1.5; return 'set'; }));
  out.push(attempt(() => { delete (list as unknown as Record<string, unknown>)['length']; return 'deleted'; }));
  for (const item of list) out.push('of:' + String(item));
  const copy = list.concat([7]);
  out.push(JSON.stringify(copy), String(1 in copy), String(list.at(1)));
  return out.join('\\n');
}

export function writes(): string {
  const data: unknown = JSON.parse('{"list":[1,2,3,4],"o":{"k":[10,20]}}');
  const record = data as Record<string, unknown>;
  const list = record['list'] as unknown[];
  const out: string[] = [];
  list.forEach((item, index) => {
    out.push(String(item));
    if (index === 0) list.push(5);
    if (index === 1) list[3] = 'changed';
  });
  out.push(JSON.stringify(list));
  const doubled = list.map(item => typeof item === 'number' ? item * 2 : item);
  out.push(JSON.stringify(doubled));
  const kept = list.filter((item, index) => {
    if (index === 0) list.pop();
    return true;
  });
  out.push(JSON.stringify(kept), JSON.stringify(list));
  const total = list.reduce((sum: number, item) => sum + (typeof item === 'number' ? item : 0), 0);
  out.push(String(total));
  const found = list.find((item, index) => {
    if (index === 0) list.length = 1;
    return item === 'changed';
  });
  out.push(String(found), JSON.stringify(list));
  const nested = (record['o'] as Record<string, unknown>)['k'] as unknown[];
  nested.forEach(item => { (record['o'] as Record<string, unknown>)['seen'] = item; });
  out.push(JSON.stringify(record));
  return out.join('\\n');
}

export function guards(): string {
  const data: unknown = JSON.parse('[1,"a",null,"b",2,{"x":1}]');
  const out: string[] = [];
  if (Array.isArray(data)) {
    const strings = data.filter((item): item is string => typeof item === 'string');
    out.push(strings.join('+'), String(strings.length));
    const numbers = data.filter((item): item is number => typeof item === 'number');
    out.push(String(numbers.reduce((a, b) => a + b, 0)));
    const first = data.find((item): item is string => typeof item === 'string');
    out.push(String(first), String(first?.length));
    const none = data.find((item): item is boolean => typeof item === 'boolean');
    out.push(String(none));
  }
  return out.join('|');
}

export function inheritedValues(): string {
  const data: unknown = JSON.parse('{"a":{"toString":1,"hasOwnProperty":"no","b":{"valueOf":2}},"list":[1]}');
  const record = data as Record<string, unknown>;
  const a = record['a'] as Record<string, unknown>;
  const list = record['list'] as unknown[];
  const out: string[] = [];
  out.push(typeof record.toString, String(record.toString === list.toString), String(record.toString === record.valueOf),
    String(record.hasOwnProperty === a.b), String(record.toString), String((record.constructor as unknown as Record<string, unknown>).name));
  const holder: Record<string, unknown> = { f: record.toString, g: [record.toString], h: 1 };
  out.push(String((list.constructor as unknown as Record<string, unknown>).name), String((record.toString as unknown as Record<string, unknown>).length),
    JSON.stringify(holder), String(JSON.stringify(record.toString)));
  out.push(attempt(() => a.toString()));
  out.push(attempt(() => String(a.hasOwnProperty('b'))));
  out.push(attempt(() => String(a)));
  out.push(attempt(() => String(Number(a))));
  out.push(attempt(() => String(a.b)));
  out.push(attempt(() => String((a.b as Record<string, unknown>).toString())));
  out.push(attempt(() => String([a].join())));
  out.push(attempt(() => record['a' + ''] === a ? (record['a'] as Record<string, unknown>).toString() : 'x'));
  out.push(String(a.constructor === Object), String(record.constructor === Object), String(list.constructor === Array));
  return out.join('\\n');
}

export function circular(): string {
  const out: string[] = [];
  const a: Record<string, unknown> = {};
  a['a'] = a;
  out.push(attempt(() => JSON.stringify(a)));
  const b: Record<string, unknown> = { x: { y: [1, {}] } };
  (((b['x'] as Record<string, unknown>)['y'] as unknown[])[1] as Record<string, unknown>)['z'] = b;
  out.push(attempt(() => JSON.stringify(b)));
  const c: unknown[] = [1];
  c.push(c);
  out.push(attempt(() => JSON.stringify(c)));
  const g: unknown = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"f":{}}}}}}}');
  let level = g as Record<string, unknown>;
  for (const key of ["a", "b", "c", "d", "e", "f"]) level = level[key] as Record<string, unknown>;
  level["g"] = (g as Record<string, unknown>)["a"];
  out.push(attempt(() => JSON.stringify(g)));
  const e: Record<string, unknown> = {};
  e[''] = e;
  out.push(attempt(() => JSON.stringify(e)));
  return out.join('\\n');
}

interface Holder {
  name: string;
  extra: unknown;
}

export function nestedCircular(): string {
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  const holder: Holder = { name: 'h', extra: loop };
  try {
    return JSON.stringify(holder);
  } catch (error) {
    return error instanceof TypeError ? error.message : 'other';
  }
}

export function revivers(): string {
  const out: string[] = [];
  const keys: string[] = [];
  const parsed: unknown = JSON.parse('{"a":[1,2,{"b":3}],"c":"d","e":4}', (key, value) => {
    keys.push(key);
    if (key === 'e') return undefined;
    if (typeof value === 'number') return value * 10;
    return value;
  });
  out.push(JSON.stringify(parsed), keys.join(','));
  const arrays: unknown = JSON.parse('[1,2,3]', (key: string, value: unknown) => key === '1' ? undefined : value);
  out.push(JSON.stringify(arrays), String(Array.isArray(arrays) && 1 in arrays));
  const replaced = JSON.stringify({ a: 1, b: 'x', c: [1, 2] }, (key, value) => {
    if (key === 'b') return undefined;
    if (typeof value === 'number') return value + 1;
    return value;
  });
  out.push(String(replaced));
  const data: unknown = JSON.parse('{"z":1,"a":{"z":2,"q":3},"1":4}');
  out.push(String(JSON.stringify(data, ['a', 'z', 1, 'missing'])));
  out.push(String(JSON.stringify(data, ['a', 'z'], 2)));
  out.push(String(JSON.stringify(data, (key: string, value: unknown) => key === '' ? [value, key] as unknown[] : value, '--')));
  out.push(String(JSON.stringify(data, () => undefined)));
  return out.join('\\n');
}

interface Child {
  id: number;
  label?: string;
}

interface Config {
  name: string;
  size: number;
  tags: string[];
  child: Child;
  note?: string | undefined;
}

interface ViewChild {
  id: number;
  label?: string;
  seen?: boolean;
}

interface ViewConfig {
  name: string;
  size: number;
  tags: string[];
  child: ViewChild;
  note?: string;
}

export function views(): string {
  const data: unknown = JSON.parse('{"name":"cfg","size":3,"tags":["a","b"],"child":{"id":7},"extra":true}');
  const config = data as ViewConfig;
  const out: string[] = [];
  out.push(config.name, String(config.size + 1), String(config.tags.length), config.tags.join('/'), String(config.child.id),
    String(config.child.label), String(config.note));
  config.child.label = 'set';
  out.push(JSON.stringify(data));
  const items = JSON.parse('[{"id":1},{"id":2,"label":"two"}]') as ViewChild[];
  out.push(items.map(item => String(item.id) + ':' + String(item.label)).join(','));
  for (const item of items) out.push(String(item.id));
  const missing = JSON.parse('{}') as ViewConfig;
  out.push(attempt(() => String(missing.child.id)));
  return out.join('|');
}

function describe(value: unknown): string {
  return JSON.stringify(value) + ':' + (typeof value === 'object' && value !== null ? Object.keys(value).join() : '-');
}

export function boxing(): string {
  const out: string[] = [];
  const config: Config = { name: 'n', size: 2, tags: ['x'], child: { id: 1, label: 'one' }, note: undefined };
  const dynamicValue: unknown = config;
  out.push(describe(dynamicValue), String('note' in (dynamicValue as Record<string, unknown>)));
  const record = dynamicValue as Record<string, unknown>;
  record['size'] = 5;
  (record['tags'] as unknown[]).push('y');
  out.push(JSON.stringify(dynamicValue), String(record === dynamicValue));
  out.push(describe({ id: 3 } as Child));
  const children: Child[] = [{ id: 4 }, { id: 5, label: 'five' }];
  out.push(describe(children));
  return out.join('|');
}
`;

test('holes, writes, type guards, inherited values, circular JSON, revivers, replacers, views and boxed records match Node', async t => {
  await compareStrings(t, CHANGES, ['holes', 'writes', 'guards', 'inheritedValues', 'circular', 'nestedCircular', 'revivers', 'views', 'boxing']);
});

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

test('dynamic nullish assignment preserves existing values and skips the right side', async t => {
  await compareStrings(t, `
export function assign(): string {
  const x: Record<string, unknown> = {};
  x['a'] ??= 1;
  x['a'] ??= (x['skipped'] = 2);
  x['b'] = null;
  const value = (x['b'] ??= 3);
  x['c'] = false;
  x['c'] ??= 4;
  return JSON.stringify(x) + ':' + String(value);
}
`, ['assign']);
});

test('dynamic object spreads copy enumerable strings and symbols in source order', async t => {
  await compareStrings(t, `
type Data = Record<PropertyKey, unknown>;
export function merge(): string {
  const a = Symbol('x');
  const b = Symbol('x');
  const child: Data = { n: 1 };
  const source: Data = { z: 1, [a]: child, child, 9: 'nine', ['__proto__']: 7 };
  const patch: Data = { [b]: undefined, z: 3, 2: 'two' };
  const copy: Data = { first: 0, ...source, middle: (source.z = 2), ...patch, [a]: 4 };
  child.n = 5;
  const keys = Object.getOwnPropertySymbols(copy);
  return [JSON.stringify(copy), String(source.z), String(copy.child === child),
    String(copy[a]), String(keys[0] === a), String(keys[1] === b), String(b in copy),
    String(Object.hasOwn(copy, '__proto__'))].join('|');
}
export function snapshot(): string {
  const src: Data = { before: 1 };
  const copy: Data = { ...src, after: (src.before = 2) };
  const absent: Data = JSON.parse('null');
  const text: Data = JSON.parse('"a😀"');
  const arr: Data = JSON.parse('[1,2,3]');
  const key = Symbol('k');
  arr[key] = 'hello';
  delete arr[1];
  const entries: Data = { ...absent, ...text, ...arr };
  return JSON.stringify(copy) + JSON.stringify(entries) + String(entries[key]);
}
`, ['merge', 'snapshot']);
});

test('dynamic array literals preserve holes and densify each spread at its evaluation point', async t => {
  await compareStrings(t, `
export function sparse(): string {
  const child: Record<string, unknown> = { n: 1 };
  const src: unknown[] = [, child, , undefined, ,];
  const result: unknown[] = [, ...src, src.push(9), , ...src, ,];
  child.n = 2;
  return [String(src.length), Object.keys(src).join(','), String(result.length),
    Object.keys(result).join(','), JSON.stringify(result), String(result[2] === child),
    String(0 in result), String(1 in result)].join('|');
}
export function mixed(): string {
  const nums = [1, 2, 3];
  const word = 'a😀b';
  const matrix = [[1], [2]];
  const nested: unknown[] = [...nums, ...word, ...[, 'end'], ...[], , ...matrix];
  return JSON.stringify(nested) + Object.keys(nested).join(',') + nums.join(',');
}
export function iterables(): string {
  const word = JSON.parse('"a😀b"');
  const bad = JSON.parse('null');
  const seen: unknown[] = [...word];
  try {
    const items: unknown[] = [seen.push(1), ...bad, seen.push(2)];
    return JSON.stringify(items);
  } catch (e) {
    return JSON.stringify(seen) + (e instanceof TypeError ? e.message : 'wrong error');
  }
}
`, ['sparse', 'mixed', 'iterables']);
});

test('dynamic push collects spread arguments before appending, including self-spreads', async t => {
  await compareStrings(t, `
export function append(): string {
  const source: unknown[] = [, 'x'];
  const array: unknown[] = [...source, , ...'😀'];
  const object: Record<string, unknown> = { ...source };
  const out: unknown[] = [];
  out.push(...array, ...source);
  out.push(...out);
  out.push();
  const length = source.push(...source, source.push(4), ...source);
  return String(object[1] == 'x') + Object.keys(array).join(',') + Object.keys(object).join(',')
    + JSON.stringify(out) + String(length) + JSON.stringify(source) + Object.keys(source).join(',');
}
`, ['append']);
});

test('dynamic array mutators retain sparse slots, aliasing and argument order', async t => {
  await compareStrings(t, `
function describe(xs: unknown[]): string {
  return JSON.stringify(xs) + '/' + Object.keys(xs).join(',');
}
export function ends(): string {
  const xs: unknown[] = [, undefined, 3];
  const alias = xs;
  const out = [String(xs.shift()), describe(xs), String(xs.unshift()), String(xs.unshift(0, ...alias))];
  alias.reverse();
  out.push(describe(xs), String(xs.reverse() === alias), describe(alias));
  xs.unshift(...xs);
  xs.shift();
  const empty: unknown[] = [];
  out.push(describe(alias), String(empty.shift()), String(empty.unshift(...empty)));
  return out.join('|');
}
export function ranges(): string {
  const xs: unknown[] = [0, , 2, 3, , 5];
  const child: Record<string, unknown> = { v: 1 };
  const out = [String(xs.copyWithin(1, 0, 5) === xs), describe(xs)];
  xs.copyWithin(-5.9, 2.1, undefined);
  out.push(describe(xs), String(xs.fill(child, -4, -1) === xs));
  child.v = 7;
  out.push(describe(xs), String(xs[3] === child));
  xs.fill(6, Infinity, 0);
  xs.copyWithin(NaN, -Infinity, -2);
  out.push(describe(xs));
  xs.fill(undefined, 0, undefined);
  out.push(describe(xs));
  return out.join('|');
}
export function splicing(): string {
  const xs: unknown[] = [0, , 2, undefined, 4, , 6];
  const alias = xs;
  const removed = xs.splice(1.9, 4, 'a', 'b');
  const out = [describe(removed), describe(alias)];
  xs.splice(-2, 0, ...xs);
  out.push(describe(xs), describe(xs.splice(1, NaN)), describe(xs.splice(-3)), describe(alias));
  out.push(describe(xs.splice(0, Infinity)), describe(xs));
  return out.join('|');
}
export function effects(): string {
  const xs: unknown[] = [1, 2, 3];
  const bad = JSON.parse('{"toString":false}');
  try {
    xs.fill(4, bad, xs.push(5));
    return 'no error';
  } catch (e) {
    return (e instanceof TypeError ? e.message : 'wrong error') + describe(xs);
  }
}
export function narrowed(): string {
  const data: unknown = JSON.parse('[1,2,3,4]');
  if (!Array.isArray(data)) return 'other';
  const start = JSON.parse('"-2"');
  const count = JSON.parse('null');
  const args: unknown[] = ['a', 'b'];
  const removed = data.splice(start, count, ...args);
  const out = [describe(data), describe(removed)];
  data.copyWithin(0, 2, 5);
  data.fill('z', start);
  out.push(describe(data), String(data.shift()), String(data.unshift(...args)));
  return out.join('|');
}
`, ['ends', 'ranges', 'splicing', 'effects', 'narrowed']);
});

test('dynamic optional chains skip only the remaining links of a short-circuited chain', async t => {
  await compareStrings(t, `
export function reads(): string {
  const absent = JSON.parse('null');
  const data = JSON.parse('{"a":{"children":[{"id":7}]},"n":null}');
  let i = 0;
  const out = [String(absent?.a.children[i++].id), String(data?.a.children[i++].id),
    String(data?.n?.children[i++].id), String(data.a?.children[0]?.id), String(i)];
  try { out.push(String(data?.missing.id)); }
  catch (e) { out.push(e instanceof TypeError ? e.message : 'wrong error'); }
  try { out.push(String((absent?.a).id)); }
  catch (e) { out.push(e instanceof TypeError ? e.message : 'wrong error'); }
  return out.join('|');
}
export function deletes(): string {
  const empty = JSON.parse('null');
  const data = JSON.parse('{"a":{"x":1,"y":2,"z":3}}');
  let i = 0;
  const out = [String(delete empty?.a[i++]), String(delete data?.a.x), String(i)];
  delete data?.a.y;
  try { out.push(String(delete data?.missing.key)); }
  catch (e) { out.push(e instanceof TypeError ? e.message : 'wrong error'); }
  return out.join('|') + JSON.stringify(data);
}
export function methods(): string {
  const empty = JSON.parse('null');
  const data = JSON.parse('{"a":{"x":1},"b":{}}');
  let i = 0;
  const out = [String(empty?.a.hasOwnProperty(i++)), String(data?.a.hasOwnProperty('x')),
    String(data?.b.toString()), String(i)];
  return out.join('|');
}
export function calls(): string {
  const absent: unknown[] | undefined = JSON.parse('null');
  const items: unknown[] | undefined = JSON.parse('[1,2,3]');
  let start = 0;
  const out = [String(absent?.slice(start++).join('/')), String(items?.slice(start++).join('/')),
    String(items?.slice(1)?.join?.('-')), String(start)];
  absent?.reverse().push(start++);
  items?.reverse().push(start++);
  return out.join('|') + JSON.stringify(items);
}
interface Envelope { data: Record<string, unknown> }
interface Container { wrapped: Envelope }
function read(input: Container | undefined): string {
  return String(input?.wrapped.data.x) + String(input?.wrapped.data?.x);
}
export function mixed(): string {
  const data: Record<string, unknown> = { x: 42 };
  return read({ wrapped: { data } }) + read(undefined);
}
`, ['reads', 'deletes', 'methods', 'calls', 'mixed']);
});

test('dynamic loose equality follows JavaScript coercion and object identity', async t => {
  await compareStrings(t, `
export function comparisons(): string {
  const obj: Record<string, unknown> = {};
  const values: unknown[] = [undefined, null, false, true, 0, 1, -0, NaN, Infinity, '', '  ',
    '0', '01', '0x1', 'true', 'Infinity', [], [1], ['01'], [null], [1, 2], obj, obj, {}, '[object Object]'];
  let out = '';
  for (const a of values) {
    for (const b of values) {
      out += a == b ? '1' : '0';
    }
    out += a != 1 ? 'a' : 'b';
    out += false == a ? 'c' : 'd';
    out += '01' != a ? 'e' : 'f';
  }
  return out;
}
export function coercion(): string {
  const bad: Record<string, unknown> = { toString: 1 };
  const alias: unknown = bad;
  const missing: unknown = JSON.parse('null');
  const other: unknown = {};
  const before = String(bad == alias) + String(bad != other) + String(bad == missing);
  const a: unknown[] = [1];
  const same = a == JSON.parse('"1"');
  try {
    return String(alias == 1);
  } catch (e) {
    return before + String(same) + (e instanceof TypeError ? e.message : 'wrong error');
  }
}
export function caught(): string {
  try {
    throw 9007199254740993n;
  } catch (e) {
    return String(e == '0x20000000000001') + String(e == 9007199254740992)
      + String(e == '9007199254740993.0');
  }
}
export function order(): string {
  const list: unknown[] = [1];
  const record: Record<string, unknown> = { left: list };
  // Coercion sees the mutation performed by the right operand.
  return String(record.left == (list[0] = 2)) + JSON.stringify(list);
}
`, ['comparisons', 'coercion', 'caught', 'order']);
});

test('JSON callbacks receive the actual holder, including arrays and the root wrapper', async t => {
  await compareStrings(t, `
export function revive(): string {
  const trace: string[] = [];
  const result = JSON.parse('{"a":1,"b":2,"xs":[3,4]}', function (key, value) {
    trace.push(key + '=' + String(this[key] === value) + '/' + String(Array.isArray(this)));
    if (key === 'a') { this.b = 20; this.extra = 5; }
    if (key === '0') { this[1] = 40; return undefined; }
    if (key === '') return this;
    return value;
  });
  return trace.join('|') + JSON.stringify(result);
}
export function replace(): string {
  const data: Record<string, unknown> = { a: 1, b: 2, c: 3, xs: [4, 5] };
  const trace: string[] = [];
  const text = JSON.stringify(data, function (key, value) {
    trace.push(key + '=' + String(this[key] === value));
    if (key === '') trace.push(String(this[''] === data));
    if (key === 'a') { this.b = 7; delete this.c; this.late = 8; }
    if (key === '0') this[1] = 9;
    return value;
  });
  return trace.join('|') + text + JSON.stringify(data);
}
export function annotated(): string {
  const result = JSON.parse('{"tag":2}', function (this: Record<string, unknown>, k, v) {
    if (k === 'tag') this.k = k;
    return v;
  });
  return JSON.stringify(result);
}
export function nested(): string {
  const result = JSON.parse('{"x":1}', function (key, value) {
    if (key === 'x') {
      this.label = 'outer';
      this.inner = JSON.parse('{"n":2}', function (k, v) {
        if (k === 'n') this.label = 'inner';
        return v;
      });
      this.copy = JSON.parse('3', () => this.label);
    }
    return value;
  });
  return JSON.stringify(result);
}
`, ['revive', 'replace', 'annotated', 'nested']);
});

test('JSON reviver context preserves original primitive tokens until a value is replaced', async t => {
  await compareStrings(t, String.raw`
export function tokens(): string {
  const trace: string[] = [];
  const text = ' { "n": 9007199254740993, "d":1, "d": 1.00e+2, "s":"\\u0041", "a":[false, true, null, -0, {}] } ';
  const result = JSON.parse(text, (k, v, context?: { source?: string }) => {
    trace.push(k + '=' + (context?.source ?? '-'));
    return k === 'n' ? context?.source : v;
  });
  return trace.join('|') + JSON.stringify(result);
}
export function changed(): string {
  const trace: string[] = [];
  const text = '{"a":1,"b":1,"c":{"x":2},"d":-0,"e":1.0,"list":[2,3]}';
  JSON.parse(text, function (key, value, context?: any) {
    if (key === 'a') { this.b = 2; this.c = { x: 2 }; this.d = 0; this.e = 1; }
    if (key === '0') delete this[1];
    trace.push(key + '=' + JSON.stringify(context));
    return value;
  });
  return trace.join('|');
}
export function root(): string {
  const raw = JSON.parse('  1.23e-7  ', (k, v, context?: any) => context.source);
  return String(raw) + JSON.stringify({}) + JSON.stringify({}, (k, v) => v);
}
`, ['tokens', 'changed', 'root']);
});

test('a record passed on as a dynamic value, or read from one, is that value', t => compareStrings(t, `
interface P { a: number }
interface Q { a: number }
function wrapped(p: P): string { const x: Record<string, unknown> = { p }; return JSON.stringify(x); }
function g(q: Q): number { return q.a; }
export function parameter(): string { return wrapped({ a: 1 }); }
export function view(): string { const x = JSON.parse('{"a":1}') as Q; return String(g(x)); }
`, ['parameter', 'view']));

test('dynamic values outside the exact forms fail at conversion', async t => {
  await rejects(t, [
    ['method call', "export function f(x: unknown): string { return String((x as Record<string, unknown>).valueOf()); }\nexport function g(): string { return f(1); }\n", /unsupported/u],
    ['proto literal', "export function f(): unknown[] { const x: Record<string, unknown> = { __proto__: null }; return [x]; }\n", /__proto__/u],
    ['quoted proto literal', "export function f(): unknown { const x: Record<string, unknown> = { ...{ '__proto__': null } }; return x; }\n", /__proto__/u],
    ['accessor literal', "export function f(): string { const b: Record<string, unknown> = { get x() { return 1; } }; return JSON.stringify(b); }\n", /accessors/u],
    ['extra reviver argument', "export function f(): string { return JSON.parse('1', (k, v, context?: unknown, extra?: unknown) => extra); }\n", /fourth argument/u],
    ['invalid reviver context', "export function f(): string { return JSON.parse('1', (k, v, context?: number) => context); }\n", /reviver context/u],
    ['extra replacer argument', "export function f(): string { return JSON.stringify({}, (k, v, extra?: unknown) => extra); }\n", /third argument/u],
    ['type guard to a record', "interface P { a: number }\nexport function f(): number { const x: unknown = JSON.parse('[1]'); if (Array.isArray(x)) return x.filter((v): v is P => typeof v === 'object').length; return 0; }\n", /type guard/u],
  ]);
});

test('records and Sets become dynamic values and stay in use', async t => {
  await compareStrings(t, 'export function f(): string { const a: unknown[] = [...new Set([1])]; return JSON.stringify(a); }\n', ['f']);
  await compareStrings(t, 'interface P { a: number }\nfunction f(p: P): string { const x: Record<string, unknown> = { p }; return JSON.stringify(x); }\nexport function g(): string { return f({ a: 1 }); }\n', ['g']);
  await compareStrings(t, 'interface P { a: number }\nexport function f(): string { const p: P = { a: 1 }; const x: unknown = p; return String(JSON.stringify(x)) + p.a; }\n', ['f']);
  // (`JSON.stringify` of an unknown value may give undefined, which `+` does not take.)
  await rejects(t, [['the JSON of an unknown value added to', 'interface P { a: number }\nexport function f(): string { const p: P = { a: 1 }; const x: unknown = p; return JSON.stringify(x) + p.a; }\n', /unsupported operand types for \+/u]]);
});

test('flat(), Math.max/min/hypot spreads and typed array spreads of dynamic values match Node.js', async t => {
  await compareStrings(t, `
export function flat(): string {
  const nested: any = JSON.parse('[1, [2, [3, [4]]], 5]');
  const shallow: unknown[] = [1, [2, 3], [4, [5]]];
  const depthUndef: unknown = undefined;
  let bad = '';
  try {
    const x: any = JSON.parse('"abc"');
    bad = String(x.flat());
  } catch (e) {
    bad = e instanceof TypeError ? 'TypeError' : 'other';
  }
  return [
    JSON.stringify(nested.flat()),
    JSON.stringify(nested.flat(0)),
    JSON.stringify(nested.flat(-1)),
    JSON.stringify(nested.flat(NaN)),
    JSON.stringify(nested.flat(2)),
    JSON.stringify(nested.flat(Infinity)),
    JSON.stringify(nested.flat(depthUndef)),
    JSON.stringify(shallow.flat()),
    JSON.stringify(shallow.flat(2)),
    bad,
  ].join('|');
}
export function mathSpread(): string {
  const nums: any = JSON.parse('[3, 1, 9, 2]');
  const empty: any = JSON.parse('[]');
  const mixed: any = JSON.parse('["3", 10, true, false]');
  const legs: any = JSON.parse('[3, 4]');
  let bad = '';
  try {
    const missing: any = JSON.parse('null');
    bad = String(Math.max(...missing));
  } catch (e) {
    bad = e instanceof TypeError && e.message.includes('is not iterable') ? 'TypeError' : 'other';
  }
  return [
    Math.max(...nums),
    Math.min(...nums),
    Math.max(0, ...nums, 12),
    Math.min(...nums, -5),
    Math.max(...empty),
    Math.min(...empty),
    Math.max(...mixed),
    Math.hypot(...legs),
    bad,
  ].join('|');
}
export function typedSpread(): string {
  const nums: any = JSON.parse('[1, 2, 3]');
  const strs: any = JSON.parse('["a", "b"]');
  const typedNums: number[] = [...nums, 9];
  const typedStrs: string[] = ['z', ...strs];
  const bytes = new Uint8Array([...nums, 9]);
  const copy = [...nums, 9];
  return [
    typedNums.join(','),
    typedStrs.join(','),
    Array.from(bytes).join(','),
    JSON.stringify(copy),
  ].join('|');
}
`, ['flat', 'mathSpread', 'typedSpread']);
});

test('any parameters, returns, and any.sort/toSorted match Node.js', async t => {
  await compareStrings(t, `
function echo(x: any): any {
  return x;
}
function addAny(a: any, b: any): any {
  return a + b;
}
class Box {
  wrap(x: any): any {
    return { v: x };
  }
}
export function anyFunctions(): string {
  const b = new Box();
  return [
    String(echo(42)),
    String(echo('hi')),
    JSON.stringify(echo({ k: 1 })),
    String(addAny(10, 32)),
    String(addAny('a', 'b')),
    JSON.stringify(b.wrap([1, 2])),
  ].join('|');
}
export function anySort(): string {
  const a: any = JSON.parse('[10, 2, 1, 20]');
  const defaultSorted = a.toSorted();
  const numSorted = a.toSorted((x: any, y: any) => x - y);
  a.sort((x: any, y: any) => y - x);
  let bad = 'none';
  try {
    const obj: any = JSON.parse('{}');
    obj.sort();
  } catch (e) {
    bad = e instanceof TypeError ? 'TypeError' : 'other';
  }
  return [
    JSON.stringify(defaultSorted),
    JSON.stringify(numSorted),
    JSON.stringify(a),
    bad,
  ].join('|');
}
`, ['anyFunctions', 'anySort']);
});

test('literals given to any are dynamic where the program wrote the any, and typed where a library did', async t => {
  await compareStrings(t, `
class Point { constructor(public x: number) {} }
function take(x: any): string { x.n = 5; return JSON.stringify(x); }
function made(): any { return { a: 1, b: [1, 'x'] }; }
export function written(): string {
  const r = made();
  r.b.push(3);
  return take({ n: 1, inner: { q: [1, 'a'] } }) + take(r.a === 1 ? { n: 1 } : { n: 2, m: 2 }) + JSON.stringify(r);
}
export function library(): string {
  const p = new Point(1);
  const nested = JSON.stringify([p, [p], { p, deep: { list: [p, new Point(2)] } }]);
  return nested + JSON.stringify({ rows: [[1, 2], [3]] }) + JSON.stringify(p.x === 1 ? { p } : [p]);
}
export function inferred(): string {
  const apply = (f: (n: number) => any): unknown => f(2);
  const o = apply(n => ({ n, s: 'v' })) as { n: number; s: string };
  return o.s + o.n;
}
`, ['written', 'library', 'inferred']);
});

// Object types with a string index and declared properties, or template keys, beside it.
test('an object type of declared and open keys is a dynamic value', async t => {
  await compareStrings(t, `
interface Opts {
  name: string;
  count?: number;
  tags: string[];
  [k: string]: unknown;
}
function show(o: Opts): string { return o.name.toUpperCase() + (o.count ?? 0) + o.tags.length + String(o['extra']) + ('count' in o); }
export function f(): string { const o: Opts = { name: 'n', tags: ['a'], extra: true }; const before = show(o); o.count = 3; o.tags.push('b'); o.name += '!'; const { name, ...rest } = o; const copy: Opts = { ...o, name: 'c' }; copy.tags.push('z'); return [before, show(o), name, Object.keys(rest).join('+'), show(copy), o.count > 2, JSON.stringify(o)].join(); }
`, ['f']);
});

test('recursive data with declared keys', async t => {
  await compareStrings(t, `
interface Xo {
  '#text'?: string;
  [key: string]: Xo | Xo[] | string | undefined;
}
export function f(): string { const a: Xo = { kid: { '#text': 'k' }, '#text': 'z' }; const c = a['kid']; const t: string | undefined = a['#text']; return \`\${t?.length}\${t}\${typeof c === 'object' && !Array.isArray(c) ? c['#text'] : ''}\${Object.keys(a).join()}\`; }
`, ['f']);
});

test('recursive data with template keys', async t => {
  await compareStrings(t, `
interface Xo {
  [k: \`@_\${string}\`]: string | undefined;
  [key: string]: Xo | Xo[] | string | undefined;
}
export function f(): string { const a: Xo = { kid: { '@_b': 'k' }, '@_c': 'z' }; const c = a['kid']; const t: string | undefined = a['@_c']; return \`\${t?.length}\${t}\${typeof c === 'object' && !Array.isArray(c) ? c['@_b'] : ''}\${Object.keys(a).join()}\`; }
`, ['f']);
});

test('the objects declared keys hold are shared', async t => {
  await compareStrings(t, `
interface P {
  x: number;
}
class C {
  v = 1;
}
interface Opts {
  pos: P;
  c?: C;
  m?: Map<string, number>;
  [k: string]: unknown;
}
export function f(): string { const p: P = { x: 1 }; const o: Opts = { pos: p }; o.pos.x = 5; const q = o.pos; q.x++; return [p.x, o.pos.x, o.pos === p].join(); }
`, ['f']);
});

test('the class instances declared keys hold are shared', async t => {
  await compareStrings(t, `
class C {
  v = 1;
}
interface Opts {
  c?: C;
  [k: string]: unknown;
}
export function f(): string { const c = new C(); const o: Opts = { c }; o.c!.v = 5; const q = o.c; q!.v++; return [c.v, o.c?.v, o.c === c, o['c'] === c].join(); }
`, ['f']);
});

test('the collections declared keys hold are shared', async t => {
  await compareStrings(t, `
interface Opts {
  m?: Map<string, number>;
  list: number[];
  [k: string]: unknown;
}
export function f(): string { const m = new Map([['a', 1]]); const list = [1]; const o: Opts = { m, list }; o.m!.set('b', 2); o.list.push(3); list.push(4); return [m.size, o.m?.size, o.m === m, list.join('+'), o.list.length].join(); }
`, ['f']);
});

test('the functions declared keys hold are called', async t => {
  await compareStrings(t, `
interface Opts {
  cb?: (n: number) => number;
  [k: string]: unknown;
}
export function f(): string { const o: Opts = { cb: n => n + 1 }; return [o.cb?.(1), typeof o.cb].join(); }
`, ['f']);
});
