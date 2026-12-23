// Values of Node.js's host that compiled code holds another way: a file's bytes, a Buffer in
// Node.js, and `process.argv`, one array there (src/host-copies.mjs).
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('bytes read from a file convert to text as a Buffer does', t => matchesNode(t, `
  import { readFileSync, writeFileSync } from 'node:fs';
  import { readFile } from 'node:fs/promises';

  function sum(bytes: Uint8Array): number {
    let total = 0;
    for (const byte of bytes) total += byte;
    return total;
  }

  function first(names: string[]): string {
    const name = names.shift();
    return typeof name;
  }

  export async function run(): Promise<string> {
    writeFileSync('text.txt', 'h\\u00e9llo\\nworld');
    writeFileSync('odd.bin', new Uint8Array([0xef, 0xbb, 0xbf, 65, 0xff, 66]));
    const data = readFileSync('text.txt');
    const odd = readFileSync('odd.bin');
    const later = await readFile('text.txt');
    const lines = data.toString().split('\\n');
    const copy = new Uint8Array(data);
    return [
      lines.length, lines[0], data.length, data[1], String(data), \`\${data}|\`, '' + later,
      later.toString(), (await readFile('text.txt')).toString(), odd.toString().length, String(odd).charCodeAt(0),
      data.subarray(0, 5).toString(), data.slice(1, 3).toString(), Buffer.isBuffer(data), Buffer.isBuffer(copy),
      copy.join(), sum(data), new TextDecoder().decode(data), first(process.argv),
    ].join('\\n');
  }
`));

const READ = "import { readFileSync } from 'node:fs';\n";
const SHOWN = /may be the bytes readFileSync or readFile gives without an encoding/u;
test('bytes that may be a file\'s are not shown as a Uint8Array', t => rejects(t, [
  ['a parameter', READ + "function text(b: Uint8Array): string { return b.toString(); }\nexport function f(): string { return text(readFileSync('a')); }", SHOWN],
  ['a parameter that is printed', READ + "function show(b: Uint8Array): void { console.log(b); }\nexport function f(): void { show(readFileSync('a')); }", SHOWN],
  ['a field', READ + "interface F { data: Uint8Array }\nexport function f(): string { const file: F = { data: readFileSync('a') }; return JSON.stringify(file); }", SHOWN],
  ['an array', READ + "export function f(): string { const all = [readFileSync('a')]; return all.join(); }", SHOWN],
  ['an unknown parameter', READ + "function show(value: unknown): void { console.log(value); }\nexport function f(): void { show(readFileSync('a')); }", SHOWN],
  ['a written slice', READ + "export function f(): number { const data = readFileSync('a'); const head = data.slice(0, 2); head[0] = 1; return data[0] ?? 0; }", SHOWN],
]));

const CHANGED = /process\.argv is one array in Node\.js/u;
test('changes of process.argv that another read would miss are refused', t => rejects(t, [
  ['through a parameter', 'function drop(a: string[]): void { a.length = 0; }\nexport function f(): number { drop(process.argv); return process.argv.length; }', CHANGED],
  ['through functions', 'function inner(a: string[]): void { a.shift(); }\nfunction outer(a: string[]): void { inner(a); }\nexport function f(): number { outer(process.argv); return process.argv.length; }', CHANGED],
  ['in a function called twice', 'function next(): string | undefined { return take(process.argv); }\nfunction take(a: string[]): string | undefined { return a.shift(); }\nexport function f(): string { return `${next()}${next()}`; }', CHANGED],
  ['through another name', "export function f(): boolean { const args = process.argv; args.push('x'); return process.argv.includes('x'); }", CHANGED],
]));
