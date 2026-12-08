import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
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
      return run(process.execPath, [cli, '--input', 'entry.ts', '--output', 'generated.rs',
        ...(emitter ? ['--emitter', emitter] : [])]);
    },
  };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

test('inline and cached decoders preserve JS UTF-16 units, replacement and BOM behavior in native Rust', async t => {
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
  const functions = ['utf8_keep', 'utf8_strip', 'utf16le', 'utf16be', 'utf16be_keep', '__tsr_decode_text'];
  const expected = functions.map(name => {
    const observed = [];
    for (const bytes of fixtures) {
      const decoded = js[name](Uint8Array.from(bytes));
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
    'type Decoder = fn(&[u8]) -> Vec<u16>;',
    'fn main() {',
    '    let input = std::fs::read("input.bin").unwrap();',
    '    let methods: &[Decoder] = &[' + functions.map(name => 'generated::' + name).join(',') + '];',
    '    for (index, decode) in methods.iter().enumerate() {',
    '        let mut output = Vec::new();',
    '        let mut remaining = &input[..];',
    '        while let Some((&length, bytes)) = remaining.split_first() {',
    '            let (buffer, tail) = bytes.split_at(length as usize);',
    '            remaining = tail;',
    '            let decoded = decode(buffer);',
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
    ['streaming', '', "new TextDecoder('utf-8').decode(bytes, {stream: true})", /one-shot/u],
    ['fatal', '', "new TextDecoder('utf-8', {fatal: true}).decode(bytes)", /fatal TextDecoder/u],
    ['other label', '', "new TextDecoder('windows-1252').decode(bytes)", /literal encoding/u],
    ['dynamic options', 'const keep = true;', "new TextDecoder('utf-8', { ignoreBOM: keep }).decode(bytes)", /options must be literal boolean/u],
    ['shadow constructor', 'declare class TextDecoder { decode(bytes: Uint8Array): string; }', 'new TextDecoder().decode(bytes)', /ClassDeclaration/u],
    ['exported decoder', 'export const decoder = new TextDecoder();', 'decoder.decode(bytes)', /must remain private/u],
  ]) await t.test(label, child => {
    const { root, write, compile } = workspace(child);
    write('entry.ts', setup + ' export function f(bytes: Uint8Array): string { return ' + expression + '; }');
    write('generated.rs', 'previous valid output');
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(readFileSync(join(root, 'generated.rs'), 'utf8'), 'previous valid output');
  });
});
