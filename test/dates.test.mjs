import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

// Date objects are shared handles to a mutable time value: identity, copies, records holding
// them, UTC fields and setters, Date.UTC, Date.parse of the ISO format and toISOString, as V8
// computes them.
test('Date values in UTC match Node', async t => {
  const source = readFileSync(new URL('./fixtures/dates/dates.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['records', 'identity', 'fields', 'utc', 'setters', 'parse', 'iso', 'objects']);
});

test('Date operations that need the host time zone or locale fail at conversion', async t => {
  await rejects(t, [
    ['local-time constructor', 'export function f(): number { return new Date(2020, 1, 2).getTime(); }',
      /reads the host time zone/u],
    ['local-time getter', 'export function f(d: Date): number { return d.getHours(); }', /depends on the host time zone/u],
    ['local-time setter', 'export function f(d: Date): number { return d.setFullYear(2020); }', /depends on the host time zone/u],
    ['toString', 'export function f(d: Date): string { return d.toString(); }', /depends on the host time zone/u],
    ['locale formatting', 'export function f(d: Date): string { return d.toLocaleDateString(); }', /depends on the host time zone/u],
    ['Date()', 'export function f(): string { return Date(); }', /returns the local time as a string/u],
    ['a comparison that may change its left side', 'function g(d: Date): Date { d.setTime(0); return d; }\n'
      + 'export function f(d: Date): boolean { return d < g(d); }', /right operand without side effects/u],
  ]);
});

// A date-time string without an offset is local time, and other formats go to V8's legacy
// parser: the compiled code stops rather than guess.
test('Date.parse panics on strings outside the supported ISO format', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-dates-');
  write('entry.ts', 'export function parse(text: string): number { return Date.parse(text); }\n');
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn units(text: &str) -> Vec<u16> { text.encode_utf16().collect() }',
    'fn main() {',
    '    let text = std::env::args().nth(1).unwrap();',
    '    println!("{}", generated::parse(units(&text)));',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, ['2020-01-02T03:04:05.678Z'])), String(Date.parse('2020-01-02T03:04:05.678Z')));
  assert.equal(success(run(executable, ['2020-01-01T25:00Z'])), 'NaN');
  for (const [text, message] of [['2020-01-02T03:04', /local time/u], ['Jan 2 2020', /only the ISO date-time format/u],
    ['2020-13-01', /only the ISO date-time format/u]]) {
    const result = run(executable, [text]);
    assert.notEqual(result.status, 0, text);
    assert.match(result.stderr, message);
  }
});
