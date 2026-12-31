import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareStrings } from './support/compare.mjs';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-text-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function run(command, args) {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  return {
    root, run,
    write: (path, contents) => writeFileSync(join(root, path), contents),
    compile: () => {
      const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
      return frontEnd(root, ['--input', 'entry.ts', '--output', 'generated.rs',
        ...(emitter ? ['--emitter', emitter] : [])]);
    },
  };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

test('inline and cached fatal/replacement decoders preserve JS results and errors in native Rust', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', [
    "const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });",
    "const le = new TextDecoder('utf-16le', { fatal: false });",
    "const be = new TextDecoder('utf-16be');",
    'export function utf8_keep(bytes: Uint8Array): string { return utf8.decode(bytes); }',
    'export function utf8_strip(bytes: Uint8Array): string { return new TextDecoder().decode(bytes); }',
    'export function utf16le(bytes: Uint8Array): string { return le.decode(bytes); }',
    'export function utf16be(bytes: Uint8Array): string { return be.decode(bytes); }',
    "export function utf16be_keep(bytes: Uint8Array): string { return new TextDecoder('utf-16be', { ignoreBOM: true }).decode(bytes); }",
    'export function __tsr_decode_text(__tsr_decode_text_: Uint8Array): string { return utf8_keep(__tsr_decode_text_); }',
    "const strict8 = new TextDecoder('utf-8', { fatal: true });",
    "const strictLE = new TextDecoder('utf-16le', { fatal: true });",
    "const strictBE = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true });",
    'export function fatal_utf8(bytes: Uint8Array): string { return strict8.decode(bytes); }',
    'export function fatal_utf16le(bytes: Uint8Array): string { return strictLE.decode(bytes); }',
    'export function fatal_utf16be(bytes: Uint8Array): string { return (strictBE.decode(bytes)); }',
    'export function chained(bytes: Uint8Array): string { return (fatal_utf8(bytes)); }',
    'export function fallible_length(bytes: Uint8Array, skip: boolean): number {',
    '  if (skip) return 17;',
    '  const decoded = chained(bytes);',
    '  return decoded.length;',
    '}',
    'export function through_conditional(bytes: Uint8Array, run: boolean): boolean {',
    '  return run && chained(bytes).length > 0;',
    '}',

  ].join('\n'));
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const named = [
    [], [0], [0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0],
    [0xf0, 0x9d, 0x84, 0x9e], [0xf0, 0x9d, 0x84], [0xf0, 0x9d, 0x41],
    [0xed, 0xa0, 0x80], [0xc0, 0x80, 0xff], [0xff, 0xef, 0xbb, 0xbf],
    [0xff, 0xfe, 0x34, 0xd8, 0x1e, 0xdd], [0x34, 0xd8, 0x41],
    [0xfe, 0xff, 0xd8, 0x34, 0xdd, 0x1e], [0xd8, 0x34, 0x41],
    [0xd8, 0x34, 0x00, 0x41], [0xd8, 0x34, 0xd8, 0x35, 0x41],
    [0x00, 0xd8, 0x00, 0xd8, 0x00, 0xdc],
  ];
  const fixtures = [...named];
  for (let a = 0; a <= 255; a++) {
    fixtures.push([a]);
    for (let b = 0; b <= 255; b++) fixtures.push([a, b]);
  }
  let state = 0x714b735;
  const nextByte = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  };
  for (let index = 0; index < 4096; index++) {
    fixtures.push(Array.from({ length: nextByte() % 32 }, nextByte));
  }
  const binary = Buffer.from(fixtures.flatMap(bytes => [bytes.length, ...bytes]));
  write('input.bin', binary);
  const replacement = ['utf8_keep', 'utf8_strip', 'utf16le', 'utf16be', 'utf16be_keep', '__tsr_decode_text'];
  const fatal = ['fatal_utf8', 'fatal_utf16le', 'fatal_utf16be', 'chained'];
  const functions = [...replacement, ...fatal];
  const expected = functions.map(name => {
    const observed = [];
    for (const bytes of fixtures) {
      let decoded;
      try {
        decoded = js[name](Uint8Array.from(bytes));
      } catch (error) {
        assert.ok(error instanceof TypeError && fatal.includes(name));
        observed.push(255, 255);
        continue;
      }
      observed.push(decoded.length & 255, decoded.length >>> 8);
      for (let index = 0; index < decoded.length; index++) {
        const value = decoded.charCodeAt(index);
        observed.push(value & 255, value >>> 8);
      }
    }
    return Buffer.from(observed);
  });
  success(compile());
  write('main.rs', [
    'mod generated;',
    'type Decoder = fn(&[u8]) -> Option<Vec<u16>>;',
    'fn main() {',
    '    let input = std::fs::read("input.bin").unwrap();',
    '    let methods: &[Decoder] = &[' + [
      ...replacement.map(name => '|bytes| Some(generated::' + name + '(bytes))'),
      ...fatal.map(name => '|bytes| generated::' + name + '(bytes).ok()'),
    ].join(',') + '];',
    '    assert_eq!(generated::fallible_length(&[255], true), Ok(17.0));',
    '    assert_eq!(generated::fallible_length(b"ok", false), Ok(2.0));',
    '    assert!(generated::fallible_length(&[255], false).is_err());',
    '    assert_eq!(generated::through_conditional(&[255], false), Ok(false));',
    '    assert!(generated::through_conditional(&[255], true).is_err());',
    '    for (index, decode) in methods.iter().enumerate() {',
    '        let mut output = Vec::new();',
    '        let mut remaining = &input[..];',
    '        while let Some((&length, bytes)) = remaining.split_first() {',
    '            let (buffer, tail) = bytes.split_at(length as usize);',
    '            remaining = tail;',
    '            let Some(decoded) = decode(buffer) else {',
    '                output.extend_from_slice(&u16::MAX.to_le_bytes());',
    '                continue;',
    '            };',
    '            output.extend_from_slice(&(decoded.len() as u16).to_le_bytes());',
    '            for unit in decoded { output.extend_from_slice(&unit.to_le_bytes()); }',
    '        }',
    '        std::fs::write(format!("output{index}.bin"), output).unwrap();',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-D', 'warnings', 'main.rs', '-o', executable]));
  success(run(executable, []));
  expected.forEach((oracle, index) => {
    const result = readFileSync(join(root, 'output' + index + '.bin'));
    assert.equal(Buffer.compare(result, oracle), 0, functions[index]);
  });
});

test('unsupported decoder behavior fails without replacing valid native source', async t => {
  for (const [label, setup, expression, expected] of [
    ['decode options object', 'const options = { stream: true };', "new TextDecoder('utf-8').decode(bytes, options)", /options must be an object literal/u],
    ['unknown label', '', "new TextDecoder('utf-7').decode(bytes)", /"utf-7" encoding is not supported/u],
    ['options object', 'const options = { fatal: true };', "new TextDecoder('utf-8', options).decode(bytes)", /options must be an object literal/u],
    ['shadow constructor', 'declare class TextDecoder { decode(bytes: Uint8Array): string; }', 'new TextDecoder().decode(bytes)', /unsupported class modifier: declare/u],
    ['exported encoder', 'export const encoder = new TextEncoder();', 'String(encoder.encode("a").length + bytes.length)', /TextEncoder objects must remain private/u],
  ]) await t.test(label, child => {
    const { root, write, compile } = workspace(child);
    const body = 'return ' + expression + ';';
    write('entry.ts', setup + ' export function f(bytes: Uint8Array): string { ' + body + ' }');
    write('generated.rs', 'previous valid output');
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(readFileSync(join(root, 'generated.rs'), 'utf8'), 'previous valid output');
  });
});

test('string primitives and looped append match the executable JavaScript reference by code unit', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', [
    'export function size(value: string): number { return value.length + value.charAt(0).length; }',
    'export function code(value: string, index: number): number { return value.charCodeAt(index); }',
    'export function unit(value: string, index: number): string { return value.charAt(index); }',
    'export function range(value: string, low: number, high: number): string { return value.slice(low, high); }',
    'export function tail(value: string, index: number): string { return value.slice(index); }',
    'export function build(value: number): string { return String.fromCharCode(value, 65537, -1); }',
    'export function lone(): string { return "\ud834" + "\u0000"; }',
    'export function transform(value: string): string {',
    '  let out: string = ""; let i = 0;',
    '  while (i < value.length) {',
    '    const current = value.charAt(i);',
    '    out += current === "a" ? "-" : current;',
    '    i += 1;',
    '  }',
    '  out += out;',
    '  return out + value;',
    '}',
  ].join('\n'));
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const values = ['A\u{1d11e}Z', '\udc00a\ud834a', '', 'Àİßa\0', '\uffff'];
  const indices = [NaN, Infinity, -Infinity, -2, -0.5, -0, 0, 0.5, 1, 2, 3, 100, 65537, -65537, 2 ** 53];
  const show = text => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).join(',');
  const expected = [show(js.lone()), ...values.flatMap(value => [
    String(js.size(value)), show(js.transform(value)), ...indices.map(index => [
      Number.isNaN(js.code(value, index)) ? 'NaN' : js.code(value, index),
      show(js.unit(value, index)), show(js.range(value, index, -index)), show(js.tail(value, index)), show(js.build(index)),
    ].join('|')),
  ])].join('\n');
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn show(text: Vec<u16>) -> String { text.iter().map(u16::to_string).collect::<Vec<_>>().join(",") }',
    'fn main() {',
    '    println!("{}", show(generated::lone()));',
    '    let inputs: &[&[u16]] = &[' + values.map(value => '[' + show(value) + ']').map(value => '&' + value).join(',') + '];',
    '    let indices = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -2.0, -0.5, -0.0, 0.0, 0.5, 1.0, 2.0, 3.0, 100.0, 65537.0, -65537.0, 9007199254740992.0];',
    '    for value in inputs {',
    '        println!("{}", generated::size(value.to_vec()));',
    '        println!("{}", show(generated::transform(value.to_vec())));',
    '        for index in indices {',
    '            println!("{}|{}|{}|{}|{}", generated::code(value.to_vec(), index), show(generated::unit(value.to_vec(), index)),',
    '                show(generated::range(value.to_vec(), index, -index)), show(generated::tail(value.to_vec(), index)), show(generated::build(index)));',
    '        }',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('rustfmt', ['--edition=2024', 'generated.rs']));
  success(run('clippy-driver', ['--edition=2024', '-D', 'warnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])).replaceAll('\r\n', '\n'), expected);
});

// TextDecoder objects as values (src/host.mjs): kept in a Map behind `| null`, made from labels
// known only at run time (every encoding the host layer has, and a catchable RangeError for a
// label that names none), compared by identity, and with the default label.
test('TextDecoder values in maps and results match JavaScript', async t => {
  await compareStrings(t, `const LABELS: Readonly<Record<number, string>> = { 1251: 'windows-1251', 1252: 'windows-1252', 1200: 'utf-16le', 65001: ' UTF-8 ', 9: 'no-such-label' };
const decoders = new Map<number, TextDecoder | null>();
const LATIN = new TextDecoder('iso-8859-2', { ignoreBOM: true });
function decoderFor(codePage: number): TextDecoder | null {
  if (decoders.has(codePage)) return decoders.get(codePage)!;
  let decoder: TextDecoder | null = null;
  const label = LABELS[codePage];
  if (label) {
    try {
      decoder = new TextDecoder(label, { ignoreBOM: true });
    } catch {
      decoder = null;
    }
  }
  decoders.set(codePage, decoder);
  return decoder;
}
function decodeText(bytes: Uint8Array, codePage: number): string {
  const decoder = decoderFor(codePage);
  return decoder ? decoder.decode(bytes) : 'none';
}
function codes(text: string): string {
  return Array.from(text, ch => ch.charCodeAt(0)).join(',');
}
export function main(): string {
  const bytes = Uint8Array.of(0xc0, 0x80, 0x41, 0xe9);
  const parts = [1251, 1252, 1200, 65001, 9, 7].map(page => codes(decodeText(bytes, page)));
  const same = decoderFor(1252) === decoderFor(1252);
  const fresh = new TextDecoder() === new TextDecoder();
  const known = [new TextDecoder().encoding, new TextDecoder('latin1').encoding, new TextDecoder('UTF-16', { ignoreBOM: true }).encoding,
    String(new TextDecoder('utf-16be').ignoreBOM), String(new TextDecoder('utf8', { fatal: true }).fatal), LATIN.encoding].join(',');
  return parts.join(' ') + '|' + String(same) + String(fresh) + '|' + (decoderFor(1251)?.encoding ?? '') + '|' + String(decoders.size) + '|' + known;
}`, ['main']);
});

test('a shorthand field shares a private TextDecoder with subsequent one-shot calls', async t => {
  await compareStrings(t, `
const decoder = new TextDecoder();
const annotated: TextDecoder = new TextDecoder(undefined, { ignoreBOM: true as const } as const);
const little: TextDecoder = new TextDecoder(\`utf-16le\`, undefined);
export function shorthand(): string {
  const obj = { decoder };
  const prefix = obj.decoder.decode(Uint8Array.of(0xe2), { stream: true });
  const suffix = decoder.decode(Uint8Array.of(0x82, 0xac));
  const bytes = Uint8Array.of(0xef, 0xbb, 0xbf, 65);
  return [prefix, suffix, String(annotated.decode(bytes).charCodeAt(0)), little.decode(Uint8Array.of(66, 0)),
    (new TextDecoder('utf-8' as const)).decode(bytes)].join('/');
}`, ['shorthand']);
});

test('TextDecoder streaming preserves aliases, chunk boundaries, BOM handling and fatal recovery', async t => {
  const sequences = [
    ['ef', '', 'bb', 'bf', 'efbbbf41'], ['efbb', 'bf41'], ['41', 'efbbbf42'], ['efbb', ''],
    ['f0', '9f', '98', '80'], ['e2', '82', 'ac'], ['41ff', 'efbbbf41'], ['ff', 'efbbbf41'],
    ['e2', '41', 'efbbbf41'], ['41', 'ff', 'efbbbf41'], ['efbbbfff', 'efbbbf41'],
    ['80c2', 'a2'], ['eda0', '80'], ['f490', '80'], ['f080', '8080'], ['f09f98'],
    ['ff', 'fe41', '00fffe'], ['fe', 'ff0041', 'feff'], ['00d8', '00', 'dc'], ['d8', '00dc', '00'],
    ['00d8', '41', '00'], ['00d800'], ['00d8', '00d8', '00dc'], ['00dcff', 'fe41'],
    ['00', 'd84142', '1234'], ['d800', '4142', '1234'], ['d80041', '42', '1234'],
    ['4100', '00dc', 'fffe4100'], ['00dc', 'fffe41'], ['80', '81', '82'], ['a5', '41', 'ff'],
  ].map(seq => seq.map(hex => [...Buffer.from(hex, 'hex')]));
  await compareStrings(t, `
const CHUNKS: readonly (readonly (readonly number[])[])[] = ${JSON.stringify(sequences)};
const shared = new TextDecoder();
const strict = new TextDecoder('utf-8', { fatal: true });
function codes(text: string): string {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
  return out.join('.');
}
export function chunks(): string {
  const out: string[] = [];
  for (const name of ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-3']) {
    for (const fatal of [false, true]) {
      for (const ignoreBOM of [false, true]) {
        const decoder = new TextDecoder(name, { fatal, ignoreBOM });
        for (const sequence of CHUNKS) {
          for (const input of sequence) {
            try {
              out.push(codes(decoder.decode(new Uint8Array(input), { stream: true })));
            } catch (e) { out.push((e as Error).message); }
          }
          try { out.push(codes(decoder.decode())); }
          catch (e) { out.push((e as Error).message); }
        }
      }
    }
  }
  return out.join('|');
}
export function begin(): string {
  const alias = shared;
  const d = new TextDecoder();
  return [alias.decode(Uint8Array.of(0xe2), { stream: true }), shared.decode(undefined, { stream: true }),
    d.decode(Uint8Array.of(65)), new TextDecoder().decode(), new TextDecoder().decode(Uint8Array.of(0xc2), { stream: true })].join('/');
}
export function finish(): string {
  const local = new TextDecoder('utf-8');
  const out: string[] = [shared.decode(Uint8Array.of(0x82, 0xac)), shared.decode()];
  for (const stream of [true, false]) {
    out.push(local.decode(Uint8Array.of(0xf0, 0x9f), { stream }));
  }
  out.push(local.decode(Uint8Array.of(0xef, 0xbb, 0xbf, 65)), local.decode(undefined));
  strict.decode(Uint8Array.of(65, 0xe2), { stream: true });
  try { strict.decode(); } catch (e) { out.push(String(e instanceof TypeError)); }
  out.push(strict.decode(Uint8Array.of(0xef, 0xbb, 0xbf, 66)));
  return out.join('/');
}
`, ['chunks', 'begin', 'finish']);
});

test('TextDecoder and TextEncoder constants exported between modules match JavaScript', async t => {
  await compareStrings(t, `import { utf8, enc, loose, renamed } from './coders';
import * as all from './coders';
export { utf8 as again } from './coders';
export const own = new TextDecoder('utf-16le');
function g(d: TextDecoder): string { return d.decode(new Uint8Array([65, 0])); }
function bad(): string { try { return utf8.decode(new Uint8Array([0xff])); } catch (e) { return e instanceof TypeError ? 'TE' : 'other'; } }
export function f(): string {
  const parts = loose.decode(new Uint8Array([0xe2, 0x82]), { stream: true }) + loose.decode(new Uint8Array([0xac]), { stream: true }) + loose.decode();
  return [utf8.decode(enc.encode('héé')), bad(), g(utf8).length, g(own), renamed === utf8, renamed.fatal, own.encoding, parts, all.utf8.decode(all.enc.encode('x')), loose.decode(new Uint8Array([0xff, 66])), utf8 ? 't' : 'f'].join('|');
}
`, ['f'], { 'coders.ts': `export const utf8 = new TextDecoder('utf-8', { fatal: true });
export const enc = new TextEncoder();
export { utf8 as renamed };
export const loose = new TextDecoder();
` });
});

test('fatal decoders are returned from functions beside a decoder whose encoding is chosen at run time', async t => {
  await compareStrings(t, `const UTF8 = new TextDecoder('utf-8', { fatal: true });
const UTF16 = new TextDecoder('utf-16le', { fatal: true });
function strict(bytes: Uint8Array): string {
  if (bytes.length === 4) return UTF16.decode(bytes);
  return UTF8.decode(bytes);
}
function lenient(bytes: Uint8Array): string {
  const label: 'utf-8' | 'utf-16be' = bytes[0] === 0 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(label).decode(bytes);
}
export function main(): string {
  return [strict(Uint8Array.of(104, 105)), strict(Uint8Array.of(104, 0, 105, 0)), lenient(Uint8Array.of(0, 104)),
    lenient(Uint8Array.of(255, 104))].join('|');
}`, ['main']);
});
