import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { dependencies, matchesNodeIn, runRust, success, workspace } from './support/host.mjs';

// Date objects are shared handles to a mutable time value: identity, copies, records holding
// them, UTC fields and setters, Date.UTC, Date.parse of the ISO format and toISOString, as V8
// computes them.
test('Date values and ISO parsing match Node across time zones', async t => {
  const source = readFileSync(new URL('./fixtures/dates/dates.ts', import.meta.url), 'utf8');
  await matchesNodeIn(t, source, ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kolkata'].map(TZ => ({ TZ })));
});

test('UTC formatting and Date truthiness need no host dependencies', async t => {
  await compareStrings(t, `
export function formatted(): string {
  const out: string[] = [];
  for (const time of [NaN, 0, -1, 8.64e15, -8.64e15, Date.UTC(-1, 0), Date.UTC(10000, 0)]) {
    const d = new Date(time);
    // @ts-expect-error TypeScript omits the legacy alias.
    const gmt: string = d.toGMTString();
    out.push(d ? d.toUTCString() + '/' + gmt : 'false');
  }
  const d = new Date(0);
  if (new Date(d.setTime(123))) out.push(String(d.getTime()));
  return out.join('|');
}`, ['formatted']);
});

test('Date operations that name the time zone or depend on the locale fail at conversion', async t => {
  await rejects(t, [
    ['toString', 'export function f(d: Date): string { return d.toString(); }', /the time zone.s name, the locale/u],
    ['locale formatting', 'export function f(d: Date): string { return d.toLocaleDateString(); }', /the time zone.s name, the locale/u],
    ['Date()', 'export function f(): string { return Date(); }', /returns the local time as a string/u],
    ['a comparison that may change its left side', 'function g(d: Date): Date { d.setTime(0); return d; }\n'
      + 'export function f(d: Date): boolean { return d < g(d); }', /right operand without side effects/u],
  ]);
});

test('Date.parse panics on strings outside the supported ISO format', t => {
  const space = workspace(t);
  space.write('entry.ts', "export function parse(): number { return Date.parse(process.env['DATE_TEXT'] ?? ''); }");
  success(space.compile());
  const envs = [{ DATE_TEXT: 'Jan 2 2020' }, { DATE_TEXT: '2020-13-01' }];
  for (const result of runRust(space.read('generated.rs'), dependencies(space), ['parse'], space.root, envs)) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /only the ISO date-time format/u);
  }
});
