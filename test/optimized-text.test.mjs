import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

const workloads = readFileSync(new URL('../scripts/bench/workloads.ts', import.meta.url), 'utf8');
const parts = readFileSync(new URL('../scripts/bench/parts.ts', import.meta.url), 'utf8');

test('XML and package loops return the full string and the last complete marker', async t => {
  await compareStrings(t, parts + `
export function packageParts(): string {
  const ascii = new Uint8Array([65, 90, 49, 35]);
  const mixed = new Uint8Array([239,187,191,65,240,159,152,128,226,130,172,255]);
  const wide = new Uint8Array([255,254,65,0,61,216,0,222,0,216,66,0,0,220,1,216,2]);
  const records = new Uint8Array([80,75,5,6,15,80,75,5,6,80,75,5]);
  const decoded = mixedXml(mixed);
  return [asciiXml(ascii), String(decoded.charCodeAt(0)), decoded.slice(1), wideXml(wide), entryName(ascii),
    String(findRecord(records)), String(findRecord(ascii)), foldAscii('ΑZ19文Hello😀')].join('|');
}
`, ['packageParts']);
});

test('exact-size text loops preserve empty, offset, variable-length and dependent appends', async t => {
  const src = parts + `
function shifted(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += text.charAt(i + 1);
  return out;
}
function expanded(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i) === 65 ? 'ab' : text.charAt(i);
  return out;
}
function dependent(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += out.length === 1 ? 'x' : text.charAt(i);
  return out;
}
export function textCases(): string {
  const text = 'ZAβ明😀zA';
  return [foldAscii(''), foldAscii(text), shifted(text), expanded(text), dependent(text)].join('|');
}
`;
  await compareStrings(t, src, ['textCases']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', src);
  success(compile());
  assert.equal(read('generated.rs').match(/\.extend\(\(0\.\.text\.len\(\)\)\.map/gu)?.length, 1);
});

test('single-unit appends preserve charAt bounds, truncation, surrogates and lazy branches', async t => {
  const src = `
function lower(text: string): string {
  let result = '';
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    result += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : text.charAt(i);
    i++;
  }
  return result;
}
function unit(text: string, i: number): string {
  let out = '';
  out += text.charAt(i);
  out += i < 0 ? text.charAt(i) : String.fromCharCode(65794);
  out += i < 0 ? '' : 'X';
  return out;
}
export function kept(): string {
  const text = 'Ab9😀文Z';
  return [lower(text), unit(text, -1), unit(text, -0.75), unit(text, NaN),
    unit(text, 0.5), unit(text, 9007199254740992), unit(text, 6)].join('|');
}
`;
  await compareStrings(t, src, ['kept']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', src);
  success(compile());
  assert.doesNotMatch(read('generated.rs'), /::char_at\(|::from_codes\(/u);
});

test('while loops can resume at a break and only trust the index before any writes', async t => {
  const src = `
function upper(code: number): boolean { return code >= 65 && code <= 90; }
function fold(text: string): string {
  let i = 0;
  while (i < text.length) {
    if (upper(text.charCodeAt(i))) break;
    i++;
  }
  let out = text.slice(0, i);
  while (i < text.length) {
    const code = text.charCodeAt(i);
    out += upper(code) ? String.fromCharCode(code + 32) : text.charAt(i);
    i += 1;
  }
  return out;
}
function other(text: string): string {
  let i = -1;
  let s = '';
  while (i < text.length) {
    const code = text.charCodeAt(i);
    s += String(code);
    i++;
  }
  let j = 0;
  while (j < text.length) {
    j++;
    s += String(text.charCodeAt(j));
  }
  let k = 0;
  if (text.length > 1) k = 0.5;
  while (k < text.length) {
    const c = text.charCodeAt(k);
    s += String(c);
    k++;
  }
  let p = 0;
  let copy = text;
  while (p < copy.length) {
    copy = '';
    s += String(copy.charCodeAt(p));
    p++;
  }
  return s;
}
export function resume(): string {
  return [fold(''), fold('no capitals'), fold('œΑ😀AZ!'), other('abc'), other('')].join('|');
}
`;
  await compareStrings(t, src, ['resume']);
  const { write, read, compile } = workspace(t);
  write('entry.ts', src);
  success(compile());
  const rust = read('generated.rs');
  assert.equal(rust.match(/text\.as_slice\(\)\[i as usize\]/gu)?.length, 2);
});

test('optional byte reads preserve negative, fractional, missing and very large indexes', async t => {
  await compareStrings(t, `
function inspect(bytes: Uint8Array, n: number): string {
  let out = '';
  for (let i = bytes.length - 1; i >= -1; i--) {
    out += String(bytes[i] === 80) + String(75 !== bytes[i + 1]) + String(bytes[i] === bytes[i + 2]);
    out += String(bytes[i + 4294967296] ?? -1);
  }
  return out + ':' + String(bytes[n] ?? 77) + ':' + String(bytes[bytes.length - 1] ?? 88);
}
export function reads(): string {
  const data = new Uint8Array([80, 75, 255, 75, 0]);
  return inspect(data, .25) + inspect(data, -1) + inspect(new Uint8Array(0), 1);
}`, ['reads']);
});

test('binary, text, search and array workloads match Node over mixed and empty inputs', async t => {
  await compareStrings(t, workloads + `
function values(data: Uint8Array, text: string): string {
  const chars = latin1(data);
  return [byteIteration(data), pixels(data), partialWords(data), pipeline(data),
    chars.length, chars.charCodeAt(0), chars.charCodeAt(chars.length - 1),
    trimmedLines(text), words(text), tags(text), frequencies(text)].join('/') + ':' + escaped(text);
}
export function workloads(): string {
  return values(new Uint8Array(0), '') + '|' + values(new Uint8Array([0, 255, 1, 2, 3]), '<w:p>😀 & <w:r>') +
    '|' + values(new Uint8Array([255, 128, 4, 42, 47, 8, 9, 22, 23]), '  A\\r\\nB\\nB\\n\\n<C>&\\r');
}
`, ['workloads']);
});

test('split iterators preserve empty fields, optional prefixes and snapshots', async t => {
  await compareStrings(t, `
function lines(text: string): string {
  let result = '';
  for (const part of text.split(/\\r?\\n/)) result += '[' + part + ']';
  for (const part of text.split(/x?y/g)) result += ':' + String(part.length);
  for (const part of text.split(/x?x/)) result += '/' + String(part.length);
  for (const part of text.split(/(y)/)) result += '=' + part;
  for (const part of text.split(/y/, 2)) result += '#' + part;
  return result;
}
export function test_splits(): string {
  let input = 'a\\nb\\nc';
  let result = '';
  for (const part of input.split(/\\r?\\n/)) {
    input = 'lost';
    result += part;
  }
  return result + input + lines('') + lines('\\nA\\r\\nB\\r\\r\\n\\n') + lines('xyyyxxxy\\r') + lines('xxyx');
}
`, ['test_splits']);
});

test('string and regexp replacements preserve empty matches, captures, dollar patterns and sticky searches', async t => {
  await compareStrings(t, `
function substituted(s: string): string {
  let result = s.replaceAll('ab', '->') + s.replaceAll('ab', '[$&]$$') + s.replaceAll('', '.');
  result += '|' + s.replace(/ab/g, 'cd') + s.replace(/a(b)?/g, '($1)') + s.replace(/a*/g, '$&.');
  result += '|' + s.replace(/a/gy, 'Y') + s.replace(/[a-z]+/g, 'X') + s.replace(/😀/gu, '!');
  for (const match of s.matchAll(/[a-z]+/g)) result += ':' + match.index + ':' + match.length + match[0];
  for (const match of s.matchAll(/([ab])([cd])?/g)) {
    result += ':' + match.index + ':' + match.length + match[0] + match[1] + (match[2] ?? '-');
  }
  return result;
}
export function changed(): string {
  return substituted('') + '|' + substituted('aababcd ab123abc') + '|' + '😀a😀'.replace(/😀/gu, '!');
}
`, ['changed']);
});

test('single-lookup map updates read one matching key and preserve other reads', async t => {
  await compareStrings(t, `
export function maps(): string {
  const keys = 'foo\\nbar\\nfoo\\nbar\\nfoo';
  const counts = new Map<string, number>();
  const other = new Map<string, number>();
  const k = 'foo';
  const second = 'bar';
  other.set(k, 10);
  for (const key of keys.split('\\n')) counts.set(key, (counts.get(key) ?? 0) + 1);
  counts.set(second, (counts.get(second) ?? 0) + (counts.get(k) ?? 0));
  counts.set(k, (counts.get(k) ?? 0) + (counts.get(k) ?? 0));
  counts.set(second, (other.get(k) ?? 0) + (counts.get(k) ?? 0));
  return String(counts.get(k)) + ',' + String(counts.get(second));
}
`, ['maps']);
});

test('append converts each code unit once, preserving wrapping, nonfinite values and side effects', async t => {
  await compareStrings(t, `
export function units(): string {
  let text = '';
  for (const n of [-1, 65536, 65537, NaN, Infinity, -Infinity, -258.231, 1e30]) {
    text += String.fromCharCode(n, n + 1);
  }
  let x = 10;
  text += String.fromCharCode(x++, x++);
  const result: number[] = [];
  for (let i = 0; i < text.length; i++) result.push(text.charCodeAt(i));
  return result.join(',') + ':' + x;
}
`, ['units']);
});

test('generated text loops avoid match arrays, entry reprobes and temporary character vectors', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', workloads);
  success(compile());
  const rust = read('generated.rs');
  assert.match(rust, /split_prefixed\(text\.as_slice\(\), 13, 10\)/u);
  assert.match(rust, /counts\.update_ref\(line,/u);
  assert.match(rust, /::rejoin\(/u);
  assert.doesNotMatch(rust, /::from_codes\(|::split\(&__TSR_REGEX/u);
});
