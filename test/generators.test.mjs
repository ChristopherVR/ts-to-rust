import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

// Generator bodies run lazily, one `yield` per `next()`; for...of calls `return()` when its body
// leaves early and runs the generator's `finally` blocks in JavaScript's order (each case
// returns a trace of the events).
test('generators and iteration match Node', async t => {
  const source = readFileSync(new URL('./fixtures/generators.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['complete', 'breakEarly', 'returnEarly', 'throwInBody', 'continueInBody',
    'throwInGenerator', 'returnThrows', 'bodyThrowWins', 'yieldInFinally', 'delegation', 'delegationBreak', 'manualNext',
    'lazy', 'spread', 'iterables', 'sets', 'earlyReturn', 'probe', 'fields', 'fieldsTooDeep', 'signs', 'evict', 'tags',
    'firstTag', 'ranges', 'trees', 'liveMembers', 'entries', 'keysValues', 'records', 'stringDelegation']);
});

// next(value), return values, throw() and return(): each case returns a trace of the events,
// including the finally blocks run by return() and throw() and yields from them.
test('the generator protocol matches Node', async t => {
  const source = readFileSync(new URL('./fixtures/generator-protocol.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['sentValues', 'returnValues', 'throwIn', 'throwBeforeStart', 'explicitReturn',
    'returnIntoFinally', 'finallyOverrides', 'delegation', 'arrayDelegation', 'valueOfEither', 'spreadIgnoresReturn',
    'optionalValues', 'localGenerator', 'generatorExpression', 'immediatelyCalled', 'sharedCounter']);
});

// Iterator objects written by hand, and collection iterators used outside for...of.
test('hand-written iterators match Node', async t => {
  const source = readFileSync(new URL('./fixtures/iterators.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['forOfHandWritten', 'spreadHandWritten', 'iterableObjects', 'manualNext', 'collectionIterators', 'arrayEntries',
    'mapEntries', 'homogeneousEntries', 'objectIterators', 'delegatedObject', 'parameterised',
    'fieldIterators']);
});

// A generator object is a Send + Sync handle: it can move to another thread and resume there.
test('generator objects are Send and Sync', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-generators-');
  write('entry.ts', [
    'export function* numbers(limit: number): Generator<number> {',
    '  for (let i = 0; i < limit; i++) yield i * i;',
    '}',
  ].join('\n'));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code)]',
    'mod generated;',
    'fn shared<T: Send + Sync + Clone + \'static>(value: &T) -> T { value.clone() }',
    'fn main() {',
    '    let numbers = generated::numbers(4.0);',
    '    let first = numbers.next().ok().flatten();',
    '    let other = shared(&numbers);',
    '    let rest = std::thread::spawn(move || other.drain().ok()).join().unwrap();',
    '    println!("{first:?} {rest:?} {:?}", numbers.next().ok().flatten());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const output = success(run(executable, []));
  if (output !== 'Some(0.0) Some([1.0, 4.0, 9.0]) None') throw new Error('unexpected output: ' + output);
});

test('generator features outside the supported subset fail at conversion', async t => {
  const gen = 'function* g(): Generator<number> { yield 1; }\n';
  await rejects(t, [
    ['yield* of a generator returning nothing in an async generator returning a value', `function* g(): Generator<number> { yield 1; }
async function* h(): AsyncGenerator<number, string> { yield* g(); return 'h'; }
export async function f(): Promise<number> { let n = 0; for await (const x of h()) n += x; return n; }`, /yield\* of an iterator returning void in a generator returning/u],
    ['yield as a value where nothing is sent', 'function* g(): Generator<number, void, undefined> { const x = yield 1; }\n'
      + 'export function f(): number { return [...g()].length; }', /the value of yield is unsupported where the generator type sends nothing/u],
    ['next(value) where nothing is sent', gen + 'export function f(): boolean { return g().next(1).done === true; }',
      /next\(value\) of an iterator whose type sends nothing/u],
    ['value of a yielded or returned result', 'function* g(): Generator<number, string> { yield 1; return "x"; }\n'
      + 'export function f(): string { return String(g().next().value); }', /may be either a yielded or a returned value/u],
    ['yield* returning another type', 'function* g(): Generator<number, string> { yield 1; return "x"; }\n'
      + 'function* h(): Generator<number, number> { yield* g(); return 1; }\n'
      + 'export function f(): number { return [...h()].length; }', /yield\* of an iterator returning optionaltext in a generator returning optionalnumber/u],
    ['an argument changed later', 'function* g(xs: number[]): Generator<number> { yield* xs; }\n'
      + 'export function f(): number { const xs = [1]; const it = g(xs); xs.push(2); return [...it].length; }',
    /a generator keeps a copy of xs, which changes later/u],
    ['a parameter the generator outlives', 'function* g(xs: number[]): Generator<number> { yield* xs; }\n'
      + 'export function f(xs: number[]): Generator<number> { return g(xs); }', /which its caller may still change/u],
    ['an array as an escaping iterable', 'export function f(xs: number[]): Iterable<number> { return xs; }',
      /an iterator over an array keeps a copy of the parameter xs/u],
    ['an iterator copying a parameter, stored in a field', 'function* over(xs: number[]): Generator<number> { yield* xs; }\n'
      + 'class C { its: Generator<number>[] = []; add(it: Generator<number>): void { this.its.push(it); } }\n'
      + 'export function f(xs: number[], c: C): void { c.add(over(xs)); }',
      /a generator keeps a copy of the parameter xs, which its caller may still change/u],
    ['a field iterated across a yield', 'export class C { xs: number[] = []; *g(): Generator<number> { for (const x of this.xs) yield x; } }',
      /iterating a field or module state across a yield/u],
    ['a local generator capturing a changed array', 'export function f(): number { const xs = [1];\n'
      + 'function* g(): Generator<number> { yield* xs; }\nconst it = g(); xs.push(2); return [...it].length; }',
    /a generator cannot capture xs, which changes/u],
    ['a local generator capturing a parameter it outlives', 'export function f(xs: number[]): Generator<number> {\n'
      + 'function* g(): Generator<number> { yield* xs; }\nreturn g(); }', /a generator cannot capture the parameter xs/u],
    ['an iterator return() taking a required parameter', 'class It { next(): IteratorResult<number> { return { value: 1, done: false }; }\n'
      + 'return(v: number): IteratorResult<number> { return { value: v, done: true }; }\n'
      + '[Symbol.iterator](): It { return this; } }\nexport function f(): number { for (const x of new It()) return x; return 0; }',
    /an iterator's return\(\) is called without arguments: its parameters must be optional/u],
    ['an object literal iterator with a throw() method', 'export function f(): IterableIterator<number> {\n'
      + 'return { next(): IteratorResult<number> { return { value: 1, done: true }; },\n'
      + 'throw(): IteratorResult<number> { return { value: undefined, done: true }; }, [Symbol.iterator]() { return this; } }; }',
    /an iterator object literal has only next\(\), return\(\) and \[Symbol.iterator\]\(\) methods/u],
    ['an object literal iterator using this', 'export function f(): Iterator<number> {\n'
      + 'return { next(): IteratorResult<number> { return this.next(); } }; }', /`this`/u],
    ['an iterator result whose value has effects', 'let n = 0;\nclass It { next(): IteratorResult<number> { return { value: n++, done: n > 3 }; }\n'
      + '[Symbol.iterator](): It { return this; } }\nexport function f(): number { return [...new It()].length; }',
    /an iterator result value must be a name or a literal/u],
    ['an iterator over an array changed later', 'export function f(): number { const xs = [1]; const it = xs.values(); xs.push(2); return [...it].length; }',
      /a values\(\) iterator keeps a copy of xs, which changes later/u],
    ['entries() of an array changed later', 'export function f(): number { const xs = [1]; const it = xs.entries(); xs.push(2); return [...it].length; }',
      /an entries\(\) iterator keeps a copy of xs, which changes later/u],
    ['an immediately called generator with arguments', 'export function f(): number { return [...(function* (n: number) { yield n; })(1)].length; }',
      /must be anonymous and take no arguments/u],
  ]);
});
