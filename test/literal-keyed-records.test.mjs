import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// `Record<K, V>` keyed by a union of string literals is a dictionary in which every key of the
// union is present, so a read by such a key is the value itself. It can hold function values
// (as `fn` pointers in module data) and keys that are not identifiers.
const SOURCE = `
type Algo = 'SHA-1' | 'MD5' | 'plain';
type Transform = (text: string) => string;

function upper(text: string): string {
  return text.toUpperCase();
}

function twice(text: string): string {
  return text + text;
}

const TABLE: Readonly<Record<Algo, Transform>> = { 'SHA-1': upper, MD5: twice, plain: (text: string) => text };

interface Geometry { cursor: string; fx: number }
type Handle = 'nw' | 'se';
const GEOMETRY: Readonly<Record<Handle, Geometry>> = { nw: { cursor: 'nwse', fx: 0 }, se: { cursor: 'senw', fx: 1 } };
const LABELS: Record<Handle, string> = { nw: 'north-west', se: 'south-east' };

const CORE: Record<string, string | undefined> = { a: '1', b: undefined };
const MORE: Record<string, string | undefined> = { c: '3' };
const ALL: Record<string, string | undefined> = { ...CORE, ...MORE, a: 'x' };

function apply(name: Algo, text: string): string {
  return TABLE[name](text);
}

export function functions(): string {
  return apply('SHA-1', 'ab') + apply('MD5', 'cd') + apply('plain', 'ef');
}

export function records(): string {
  const handle: Handle = 'se';
  return GEOMETRY[handle].cursor + GEOMETRY.nw.fx + GEOMETRY[handle].fx + LABELS[handle] + LABELS.nw;
}

export function spread(): string {
  return Object.keys(ALL).join(',') + (ALL.b ?? '-') + (ALL.c ?? '?') + (ALL.a ?? '');
}
`;

test('records keyed by string-literal unions match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['functions', 'records', 'spread']);
});
