// Interop mode (--interop-package): packages stay JavaScript and run in an embedded QuickJS
// engine; the program around them compiles to Rust. Each program's output is compared with Node.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { matchesNode, runRust, success, workspace } from './support/interop.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));

test('CommonJS package: functions, constants, arrays and records', async t => {
  await matchesNode(t, ['counter-kit'], ['counter-kit'], `
import { add, greet, sum, range, midpoint, labels, find, maybe, VERSION } from 'counter-kit';

export function basics(): string {
  return String(add(1, 2)) + ' ' + greet('Ann') + ' ' + greet('Bo', true) + ' ' + VERSION;
}

export function arrays(): string {
  const squares = range(5);
  return squares.join(',') + ' ' + String(sum(squares)) + ' ' + String(sum([0.5, 0.25]));
}

export function records(): string {
  const m = midpoint({ x: 0, y: 0, label: 'a' }, { x: 3, y: 4, label: 'b' });
  const n = midpoint({ x: 1, y: 1 }, { x: 2, y: 2 });
  return String(m.x) + ',' + String(m.y) + ' ' + (m.label ?? 'none') + ' ' + (n.label ?? 'none') + ' '
    + labels([m, n, { x: 0, y: 0, label: 'c' }]).join('|');
}

export function empties(): string {
  const found = find(['a', 'b'], 'b');
  const missing = find(['a'], 'z');
  const some = maybe(true);
  const none = maybe(false);
  return (found ?? 'null') + ' ' + (missing === null ? 'null' : missing) + ' ' + String(some ?? -1) + ' '
    + String(none === undefined);
}
`, `arrays: 0,1,4,9,16 30 0.75
basics: 3 Hello, Ann. Hello, Bo! 1.0.0
empties: B null 42 true
records: 1.5,2 a-b none a-b|(none)|c
`);
});

// As upstream's TIFF decoder loads utif: a CommonJS package imported with import() and its
// module chosen as Node.js gives it (`default` is `module.exports`).
test('import() of a package kept as JavaScript', async t => {
  await matchesNode(t, ['counter-kit'], ['counter-kit'], `
export async function dynamic(): Promise<string> {
  const imported = await import('counter-kit');
  const kit = ('default' in imported ? imported.default : imported) as typeof import('counter-kit');
  return String(kit.add(2, 3)) + ' ' + kit.greet('Cy') + ' ' + kit.range(3).join(',') + ' ' + kit.VERSION;
}
`, `dynamic: 5 Hello, Cy. 0,1,4 1.0.0
`);
});

// The jobs each import() takes, as Node.js running the program as an ES module (a bundle turns
// import() into a require two jobs later): 11 for the first import of a CommonJS module, 8 after.
test('import() of a package kept as JavaScript takes the jobs Node takes', async t => {
  const space = workspace(t, ['counter-kit']);
  const body = `
  const ticks: number[] = [];
  let chain: Promise<void> = Promise.resolve();
  for (let i = 0; i < 40; i++) chain = chain.then(() => { ticks.push(i); });
  const first = await import('counter-kit');
  const atFirst = ticks.length;
  const second = await import('counter-kit');
  const atSecond = ticks.length;
  await chain;
  const kit = ('default' in second ? second.default : second) as typeof import('counter-kit');
  const same = ('default' in first ? first.default : first) as typeof import('counter-kit');
  return String(atFirst) + ' ' + String(atSecond - atFirst) + ' ' + String(kit.add(1, same.add(1, 1)));`;
  space.write('entry.ts', `export async function jobs(): Promise<string> {${body}\n}\n`);
  space.write('node.mjs', `async function jobs() {${body.replace(/ as typeof import\('counter-kit'\)/gu, '')
    .replace(/: (number\[\]|Promise<void>)/gu, '')}\n}\nconsole.log('jobs: ' + await jobs());\n`);
  const node = success(spawnSync(process.execPath, ['node.mjs'], { cwd: space.root, encoding: 'utf8' }));
  assert.equal(node.replace(/\r\n/gu, '\n'), 'jobs: 11 8 3\n');
  success(space.compile(['counter-kit']));
  assert.equal(success(runRust(space.read('generated.rs'), ['jobs'])).replace(/\r\n/gu, '\n'), node.replace(/\r\n/gu, '\n'));
});

test('classes with state, static members and handle identity', async t => {
  await matchesNode(t, ['counter-kit'], ['counter-kit'], `
import { Counter, keep, fresh } from 'counter-kit';

export function state(): string {
  const counter = new Counter(5);
  counter.increment();
  counter.step = 10;
  const value = counter.increment();
  return String(value) + ' ' + String(counter.count) + ' ' + String(counter.step);
}

export function statics(): string {
  const zero = Counter.zero();
  zero.increment();
  return Counter.kind + ' ' + String(zero.count);
}

export function identity(): string {
  const a = new Counter(1);
  const b = new Counter(1);
  const same = keep(a);
  return String(same === a) + ' ' + String(a === b) + ' ' + String(a.same(same)) + ' ' + String(a.same(b))
    + ' ' + String(fresh() === fresh());
}

export function shared(): string {
  const a = new Counter(0);
  const alias = keep(a);
  alias.increment();
  alias.increment();
  return String(a.count);
}
`, `identity: true false true false false
shared: 2
state: 16 16 10
statics: counter 1
`);
});

test('handles in the records, classes, optionals and functions of the program', async t => {
  await matchesNode(t, ['counter-kit', 'esm-kit'], ['counter-kit', 'esm-kit'], `
import { Counter, keep, fresh } from 'counter-kit';
import { Stack } from 'esm-kit';

interface Holder { counter: Counter; name: string }

class Box {
  constructor(public readonly item: Counter) {}
  bump(): number { return this.item.increment(); }
}

function grow(c: Counter, times: number): number {
  let last = 0;
  for (let i = 0; i < times; i++) last = c.increment();
  return last;
}

function pick(flag: boolean): Counter | undefined {
  return flag ? fresh() : undefined;
}

export function stored(): string {
  const holder: Holder = { counter: new Counter(3), name: 'h' };
  const box = new Box(keep(holder.counter));
  box.bump();
  const maybe = pick(true);
  const none = pick(false);
  const items = new Stack('q');
  items.push('z');
  return String(grow(holder.counter, 2)) + ' ' + String(box.item === holder.counter) + ' ' + String(maybe?.count ?? -1)
    + ' ' + String(none?.count ?? -1) + ' ' + (items.pop() ?? '');
}
`, `stored: 6 true 100 -1 z
`);
});

test('callbacks into Rust, re-entrancy and thrown errors', async t => {
  await matchesNode(t, ['counter-kit'], ['counter-kit'], `
import { add, twice, mapNames, each, parse, Counter } from 'counter-kit';

export function callbacks(): string {
  const tripled = twice((x: number) => x * 3, 2);
  // The callback calls back into JavaScript while JavaScript waits for it.
  const nested = twice((x: number) => add(x, twice((y: number) => y + 1, 0)), 1);
  let calls = 0;
  const names = mapNames(['ann', 'bo'], (name: string) => {
    calls += 1;
    return name.toUpperCase() + String(calls);
  });
  return String(tripled) + ' ' + String(nested) + ' ' + names.join(',') + ' ' + String(calls);
}

export function objects(): string {
  const seen: string[] = [];
  each([{ x: 1, y: 2 }, { x: 3, y: 4, label: 'p' }], (point, counter) => {
    seen.push(String(point.x + point.y) + (point.label ?? '') + '@' + String(counter.increment()));
  });
  return seen.join(' ');
}

export function errors(): string {
  let text = '';
  try {
    text = String(parse('12.5'));
    text += ' ' + String(parse('twelve'));
  } catch (error) {
    if (error instanceof Error) text += ' caught ' + error.name + ': ' + error.message;
  }
  return text;
}

export function thrownThroughCallback(): string {
  try {
    twice((x: number) => {
      if (x > 1) throw new TypeError('too big: ' + String(x));
      return x + 1;
    }, 1);
    return 'no error';
  } catch (error) {
    return error instanceof Error ? error.name + ': ' + error.message : 'other';
  }
}

export function propagates(): number {
  return parse('nope') + new Counter(1).count;
}
`, `callbacks: 18 5 ANN1,BO2 2
errors: 12.5 caught RangeError: not a number: "twelve"
objects: 3@3 7p@4
propagates: <RangeError: not a number: "nope">
thrownThroughCallback: TypeError: too big: 2
`);
});

test('ES module package: default export, classes, getters and constants', async t => {
  await matchesNode(t, ['esm-kit'], ['esm-kit'], `
import shout, { Stack, join, SEPARATOR } from 'esm-kit';
import * as kit from 'esm-kit';

export function defaults(): string {
  return shout('hey') + ' ' + kit.default('you');
}

export function stack(): string {
  const items = new Stack('s');
  items.push('a');
  items.push('b');
  items.push('c');
  const top = items.pop();
  return items.name + ' ' + (top ?? '') + ' ' + String(items.size) + ' ' + join(items.peekAll(), SEPARATOR)
    + ' ' + kit.join(['x', 'y'], kit.SEPARATOR);
}

export function empty(): string {
  const items = new kit.Stack('e');
  const nothing = items.pop();
  return String(nothing === undefined) + ' ' + String(items.size);
}
`, `defaults: HEY! YOU!
empty: true 0
stack: s c 2 a / b x / y
`);
});

test('a real package through interop: @xmldom/xmldom parses and serializes', async t => {
  await matchesNode(t, [['@xmldom/xmldom', join(repository, 'node_modules', '@xmldom', 'xmldom')]], ['@xmldom/xmldom'], `
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const XML = '<?xml version="1.0"?><catalog xmlns:x="urn:x"><book id="b1" x:lang="en"><title>Rust &amp; JS</title></book><!-- note --><book id="b2"/></catalog>';

export function roundTrip(): string {
  const doc = new DOMParser().parseFromString(XML, 'text/xml');
  return new XMLSerializer().serializeToString(doc);
}

export function navigate(): string {
  const doc = new DOMParser().parseFromString(XML, 'text/xml');
  const root = doc.documentElement;
  if (!root) return 'no root';
  const books = root.getElementsByTagName('book');
  const first = books.item(0);
  const parts: string[] = [root.nodeName, String(books.length)];
  if (first) {
    parts.push(first.getAttribute('id') ?? 'none');
    parts.push(first.textContent ?? '');
    parts.push(String(first.getAttribute('missing') === null));
  }
  return parts.join(' ');
}

export function edit(): string {
  const doc = new DOMParser().parseFromString('<list/>', 'text/xml');
  const root = doc.documentElement;
  if (!root) return 'no root';
  for (const name of ['a', 'b']) {
    const item = doc.createElement('item');
    item.setAttribute('name', name);
    item.appendChild(doc.createTextNode(name.toUpperCase() + ' < 1'));
    root.appendChild(item);
  }
  return new XMLSerializer().serializeToString(doc);
}
`, `edit: <list><item name="a">A &lt; 1</item><item name="b">B &lt; 1</item></list>
navigate: catalog 2 b1 Rust & JS true
roundTrip: <?xml version="1.0"?><catalog xmlns:x="urn:x"><book id="b1" x:lang="en"><title>Rust &amp; JS</title></book><!-- note --><book id="b2"/></catalog>
`);
});

test('fails closed: Node built-ins and boundary mismatches at run time; kept callbacks run later', async t => {
  const space = workspace(t, ['counter-kit']);
  space.write('entry.ts', `
import { readConfig, lie, hold, callHeld } from 'counter-kit';

export function builtin(): string {
  return readConfig();
}

export function mismatch(): number {
  return lie() + 1;
}

// A callback that reassigns a captured record: the record is shared, so the callback is owned
// and the package may call it after hold returns, as in Node.
interface Calls { count: number }
export function late(): number {
  let calls: Calls = { count: 0 };
  hold(() => {
    calls = { count: calls.count + 1 };
    return calls.count;
  });
  return callHeld();
}

// Any other is an owned function the package may keep and call later.
export function kept(): number {
  const base = 6;
  hold(() => base + 1);
  return callHeld();
}
`);
  success(space.compile(['counter-kit']));
  const output = success(runRust(space.read('generated.rs'), ['builtin', 'mismatch', 'late', 'kept'])).replace(/\r\n/gu, '\n');
  assert.equal(output, [
    "builtin: <Error: Node.js built-in module 'fs' is not available in interop mode (fs.readFileSync)>",
    'mismatch: <TypeError: interop boundary: the result of counter-kit.lie must be a number, got a string>',
    'late: 1',
    'kept: 7',
    '',
  ].join('\n'));
});

test('fails closed at compile time: boundary types, functions as values, unselected packages', async t => {
  const cases = [
    ['RegExp result', `import { digits } from 'types-kit';\nexport function f(): boolean { return digits() !== undefined; }\n`,
      /the result of types-kit\.digits is a RegExp, which the program cannot hold/u],
    ['Error result', `import { makeError } from 'types-kit';\nexport function f(): number { makeError('x'); return 1; }\n`,
      /the result of types-kit\.makeError is typed Error, a built-in object the program cannot hold/u],
    ['rest tuple', `import { row } from 'types-kit';\nexport function f(): number { return row(2).length; }\n`,
      /the result of types-kit\.row is a tuple \(\[string, \.\.\.number\[\]\]\) the program cannot hold/u],
    ['records without a discriminant', `import { namedOrCounted } from 'types-kit';\nexport function f(): number { namedOrCounted(1); return 1; }\n`,
      /typed Named \| Counted: a union the interop boundary cannot tell apart at run time/u],
    ['spread before the rest parameter', `import { optional } from 'types-kit';\nexport function f(): string { const xs: [number, number] = [1, 2]; return optional(...xs); }\n`,
      /a spread argument can only be passed for the rest parameter of an interop function/u],
    ['function value', `import { add } from 'counter-kit';\nexport function f(): number { const g = add; return g(1, 2); }\n`,
      /counter-kit\.add can only be called or constructed/u],
    ['class value', `import { Counter } from 'counter-kit';\nexport function f(): boolean { const C = Counter; return C === Counter; }\n`,
      /counter-kit\.Counter can only be called or constructed/u],
    ['computed member', `import { Counter } from 'counter-kit';\nexport function f(): number { const c = new Counter(1); return c['count']; }\n`,
      /computed member access on interop objects is unsupported/u],
    ['not selected', `import { add } from 'counter-kit';\nexport function f(): number { return add(1, 2); }\n`,
      /bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package/u, []],
  ];
  await Promise.all(cases.map(([label, source, expected, names = ['counter-kit', 'types-kit']]) => t.test(label, child => {
    const space = workspace(child, ['counter-kit', 'types-kit']);
    space.write('entry.ts', source);
    space.write('generated.rs', 'previous output');
    const result = space.compile(names);
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
    assert.equal(space.read('generated.rs'), 'previous output');
  })));
});
