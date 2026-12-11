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
    'firstTag', 'ranges', 'trees', 'liveMembers', 'entries', 'keysValues', 'records']);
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
    ['async generator', 'export async function* f(): AsyncGenerator<number> { yield 1; }', /async generators are unsupported/u],
    ['yield as a value', 'function* g(): Generator<number, void, undefined> { const x = yield 1; }\n'
      + 'export function f(): number { return [...g()].length; }', /yield is only supported as a statement/u],
    ['returning a value', 'function* g(): Generator<number, void> { yield 1; return; }\n'
      + 'function* h(): Generator<number, number> { yield 1; return 5; }\n'
      + 'export function f(): number { return [...h()].length; }', /unsupported result type: Generator<number, number/u],
    ['throw()', gen + 'export function f(): number { g().throw(new Error("x")); return 1; }', /iterator.throw\(\) is unsupported/u],
    ['explicit return()', gen + 'export function f(): number { g().return(undefined); return 1; }',
      /iterator.return\(\) is only supported where for...of calls it/u],
    ['next(value)', gen + 'export function f(): boolean { return g().next(1).done === true; }', /next\(\) with an argument/u],
    ['an argument changed later', 'function* g(xs: number[]): Generator<number> { yield* xs; }\n'
      + 'export function f(): number { const xs = [1]; const it = g(xs); xs.push(2); return [...it].length; }',
    /a generator keeps a copy of xs, which changes later/u],
    ['a parameter the generator outlives', 'function* g(xs: number[]): Generator<number> { yield* xs; }\n'
      + 'export function f(xs: number[]): Generator<number> { return g(xs); }', /which its caller may still change/u],
    ['an array as an escaping iterable', 'export function f(xs: number[]): Iterable<number> { return xs; }',
      /an iterator over an array keeps a copy of the parameter xs/u],
    ['a field holding an iterator', gen + 'export class C { it: Generator<number> = g(); }', /fields holding iterators/u],
    ['a field iterated across a yield', 'export class C { xs: number[] = []; *g(): Generator<number> { for (const x of this.xs) yield x; } }',
      /iterating a field or module state across a yield/u],
    ['next() of optional values', 'function* g(): Generator<number | undefined> { yield 1; }\n'
      + 'export function f(): boolean { return g().next().done === true; }', /next\(\) of an iterator of optional values/u],
    ['a local generator function', 'export function f(): number { function* inner(): Generator<number> { yield 1; } return [...inner()].length; }',
      /generator function values are unsupported/u],
  ]);
});
