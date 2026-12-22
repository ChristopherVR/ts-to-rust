// node:assert (src/node-assert.mjs), compared with Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('failed assertions throw Node.js\'s messages', t => matchesNode(t, `
  import assert from 'node:assert';
  import strict from 'node:assert/strict';

  interface Item { name: string; price: number; tags: string[] }

  const message = (run: () => void): string => {
    try {
      run();
      return 'passed';
    } catch (error) {
      return error instanceof Error ? error.name + ': ' + error.message : 'other';
    }
  };

  export function primitives(): string {
    const list: number[] = [5];
    const n = list[0]!;
    return [
      message(() => strict.equal(n, 5)),
      message(() => strict.strictEqual(n, 6)),
      message(() => strict.strictEqual('abc', 'abd')),
      message(() => strict.strictEqual('abcdefghij', 'abcdefghik')),
      message(() => strict.strictEqual('hello world', 'hello there', 'greeting')),
      message(() => strict.strictEqual(123456789012, n)),
      message(() => strict.strictEqual(n > 1, false)),
      message(() => strict.strictEqual(Number.NaN, 0)),
      message(() => strict.strictEqual(Number.NaN, Number.NaN)),
      message(() => strict.strictEqual(0, -0)),
      message(() => strict.strictEqual('a\\nb', 'a\\nc')),
      message(() => strict.strictEqual(''.padEnd(100, 'x'), ''.padEnd(100, 'y'))),
      message(() => strict.notStrictEqual(n, 5)),
      message(() => strict.notStrictEqual('a long enough string', 'a long enough string')),
      message(() => assert.equal(n, 6)),
      message(() => assert.equal(n, 6, 'numbers differ')),
      message(() => assert.notEqual(n, 5)),
      message(() => assert.strictEqual(n, 7, new RangeError('given error'))),
    ].join('\\n');
  }

  export function structures(): string {
    const items: Item[] = [{ name: 'pen', price: 2, tags: ['office'] }, { name: 'desk', price: 120, tags: [] }];
    const long: number[] = [];
    for (let i = 0; i < 30; i++) long.push(i);
    const changed = long.map(value => value === 20 ? 99 : value);
    const same = items;
    return [
      message(() => strict.deepStrictEqual(items, items.slice())),
      message(() => strict.deepStrictEqual(items[0], { name: 'pen', price: 3, tags: ['office', 'new'] })),
      message(() => strict.deepStrictEqual(long, changed)),
      message(() => strict.deepStrictEqual(long, changed, 'one value')),
      message(() => strict.deepStrictEqual(new Map([['a', 1]]), new Map([['a', 2]]))),
      message(() => strict.strictEqual(items, same)),
      message(() => strict.strictEqual(items, items.slice())),
      message(() => strict.notDeepStrictEqual(items[0], { name: 'pen', price: 2, tags: ['office'] })),
      message(() => strict.notStrictEqual(items, same)),
    ].join('\\n');
  }

  export function others(): string {
    let calls = 0;
    const next = (): number => ++calls;
    const found: string[] = [];
    found.push(message(() => strict(next() > 0, 'first ' + calls)));
    found.push(message(() => strict.ok(next() > 5, 'second ' + calls)));
    found.push(message(() => strict.ok(calls === 2, new TypeError('type message'))));
    found.push(message(() => strict.ok(false, new TypeError('type message'))));
    found.push(message(() => strict.equal(next(), 3, 'third ' + calls)));
    found.push(message(() => strict.fail('failed here')));
    found.push(message(() => strict.fail()));
    found.push(message(() => strict.ifError(null)));
    found.push(message(() => strict.ifError(new Error('bad thing'))));
    found.push(message(() => strict.match('abc', /b/)));
    found.push(message(() => strict.match('abc', /x+/)));
    found.push(message(() => strict.doesNotMatch('abc', /b/)));
    found.push(message(() => strict.doesNotMatch('abc', /b/, 'found b')));
    return found.join('\\n') + ' ' + calls;
  }

  class LimitError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'LimitError';
    }
  }

  export function throwing(): string {
    const boom = (): void => { throw new LimitError('over the limit'); };
    const calm = (): number => 1;
    let seen = 0;
    return [
      message(() => strict.throws(boom)),
      message(() => strict.throws(boom, LimitError)),
      message(() => strict.throws(boom, Error)),
      message(() => strict.throws(boom, RangeError)),
      message(() => strict.throws(boom, RangeError, 'wrong class')),
      message(() => strict.throws(boom, /over/)),
      message(() => strict.throws(boom, /under/)),
      message(() => strict.throws(boom, { name: 'LimitError', message: /limit/ })),
      message(() => strict.throws(boom, { name: 'LimitError', message: 'other' })),
      message(() => strict.throws(() => { seen++; })),
      message(() => strict.throws(() => { seen++; }, 'nothing thrown')),
      message(() => strict.throws(calm, RangeError)),
      message(() => strict.throws(calm, LimitError, 'no limit')),
      message(() => strict.doesNotThrow(calm)),
      message(() => strict.doesNotThrow(boom)),
      message(() => strict.doesNotThrow(boom, 'should not')),
      message(() => strict.throws(() => { throw new RangeError('direct'); }, RangeError)),
      String(seen),
    ].join('\\n');
  }

  export async function promises(): Promise<string> {
    const fails = async (): Promise<number> => { throw new RangeError('async range'); };
    const succeeds = async (): Promise<number> => 1;
    const found: string[] = [];
    const record = async (run: () => Promise<void>): Promise<void> => {
      try {
        await run();
        found.push('passed');
      } catch (error) {
        found.push((error as Error).message);
      }
    };
    await record(async () => { await strict.rejects(fails, RangeError); });
    await record(async () => { await strict.rejects(fails(), /range/); });
    await record(async () => { await strict.rejects(succeeds); });
    await record(async () => { await strict.rejects(succeeds(), RangeError, 'expected a failure'); });
    await record(async () => { await strict.doesNotReject(succeeds); });
    await record(async () => { await strict.doesNotReject(fails()); });
    return found.join('\\n');
  }
`));

test('every way of importing node:assert', t => matchesNode(t, `
  import * as all from 'node:assert';
  import { ok, strictEqual, strict } from 'assert';
  import { equal as same } from 'node:assert/strict';
  import assert from 'assert/strict';

  const message = (run: () => void): string => {
    try {
      run();
      return 'passed';
    } catch (error) {
      return error instanceof Error ? error.message : 'other';
    }
  };

  export function forms(): string {
    const n = [5].length;
    return [
      message(() => all.strictEqual(n, 2, 'namespace')),
      message(() => ok(n === 1, 'named ok')),
      message(() => strictEqual(n, 3, 'named strictEqual')),
      message(() => strict.equal(n, 4, 'named strict')),
      message(() => same(n, 5, 'renamed')),
      message(() => assert(n === 6, 'strict default')),
    ].join('\\n');
  }
`));

test('assertions Node.js words in other ways are refused', t => rejects(t, [
  ['a validation function', `
    import assert from 'node:assert';
    assert.throws(() => { throw new Error('x'); }, (error: unknown) => error instanceof Error);
    `, /not validation functions/],
  ['legacy deepEqual', `
    import assert from 'node:assert';
    assert.deepEqual([1], [1]);
    `, /legacy assert\.deepEqual/],
  ['an assertion used as a value', `
    import assert from 'node:assert';
    const check = assert.match;
    check('a', /a/);
    `, /called directly/],
  ['values of unrelated types', `
    import assert from 'node:assert';
    const a: string[] = ['a'];
    const b: number[] = [1];
    assert.strictEqual(a, b);
    `, /compare values of one type/],
  ['a multi-line assertion whose message the program could read', `
    import assert from 'node:assert';
    const n = [1, 2].length;
    try {
      assert(n > 1 &&
        n < 2);
    } catch (error) {
      console.log((error as Error).message);
    }
    `, /give this multi-line assertion a message/],
]));
