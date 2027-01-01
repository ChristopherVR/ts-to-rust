// The wasm32 harness: compile a TypeScript module with ts-to-rust, build it for
// `wasm32-unknown-unknown` behind a wasm-bindgen export, and run it in Node.js and in headless
// Chromium. Each run's console lines and result must be Node's own (the esbuild bundle run by
// Node is the oracle), and the generated Rust must build warning-free under strict Clippy for
// the wasm32 target.
//
// Set TS_TO_RUST_HEADED=1 to watch the browser runs in a visible Chromium window.
//
// Needs the wasm32-unknown-unknown target, `wasm-bindgen` (wasm-bindgen-cli, the version
// below) and Playwright's Chromium (`npx playwright install chromium`). Without them the tests
// are skipped locally, and fail in CI.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { success, workspace } from './compare.mjs';

export const WASM_BINDGEN = '0.2.130';
const FUTURES = '0.4.80';
const repository = fileURLToPath(new URL('../../', import.meta.url));
// One target directory for every wasm test, so the crates build once. Each test process has its own
// crate name there: test files may run at once.
const TARGET = join(repository, 'target', 'wasm-tests');
const CRATE = `wasm_case_${process.pid}`;

// Why the wasm tests cannot run here, or undefined when they can.
export function wasmUnavailable() {
  const targets = spawnSync('rustup', ['target', 'list', '--installed'], { cwd: repository, encoding: 'utf8' });
  if (targets.status !== 0 || !targets.stdout.split(/\r?\n/u).includes('wasm32-unknown-unknown')) {
    return 'the wasm32-unknown-unknown target is not installed (rustup target add wasm32-unknown-unknown)';
  }
  const bindgen = spawnSync('wasm-bindgen', ['--version'], { encoding: 'utf8' });
  if (bindgen.status !== 0 || bindgen.stdout.trim() !== `wasm-bindgen ${WASM_BINDGEN}`) {
    return `wasm-bindgen ${WASM_BINDGEN} is not installed (cargo install wasm-bindgen-cli --version =${WASM_BINDGEN} --locked)`;
  }
  return undefined;
}

// Skips the test with the reason locally; in CI a missing tool fails it.
export function requireWasm(t) {
  const reason = wasmUnavailable();
  if (reason === undefined) return true;
  if (process.env.CI) assert.fail(reason);
  t.skip(reason);
  return false;
}

// Mark the stderr stream after Node formats the message and applies group indentation.
const CONSOLE = `const { Writable } = require('node:stream');
const stderr = new Writable({
  write(chunk, encoding, done) { process.stdout.write('[stderr] ' + chunk); done(); }
});
globalThis.console = new (require('node:console').Console)(process.stdout, stderr);
const report = promise => promise.then(value => console.log('result ' + JSON.stringify(value)),
  error => console.log('error ' + (error instanceof Error ? error.name + ': ' + error.message : String(error))));`;

// The crate dependencies the generated module lists (all of them, since this crate only
// builds for wasm32), with the harness's own.
function dependencies(read, root) {
  const lines = new Map([['wasm-bindgen', `wasm-bindgen = "=${WASM_BINDGEN}"`],
    ['wasm-bindgen-futures', `wasm-bindgen-futures = "=${FUTURES}"`]]);
  if (existsSync(join(root, 'generated.deps.toml'))) {
    const sections = ['[dependencies]', `[target.'cfg(target_arch = "wasm32")'.dependencies]`];
    let taken = false;
    for (const line of read('generated.deps.toml').split(/\r?\n/u)) {
      if (line.startsWith('[')) taken = sections.includes(line);
      const name = taken && /^([A-Za-z0-9_-]+)\s*=/u.exec(line)?.[1];
      if (name) lines.set(name, line);
    }
  }
  return [...lines.values()].join('\n');
}

// Runs `name`, an exported async function resolving to a string, in Node.js (the expected
// output), then compiled to wasm32 in Node.js and in Chromium. A program for the browser
// (`target: 'browser'`, which `document` and the canvas need) runs only in Chromium, against
// `expected`. `browser: false` runs it only in Node.js (file I/O needs Node.js's `node:fs`).
// `sync: true` is for a synchronous export (its result comes first, as it does in Node.js).
export async function compareWasm(t, source, name, { target = 'node', expected: given, browser = true, sync = false } = {}) {
  if (!requireWasm(t)) return;
  const { root, run, write, read, compile } = workspace(t, 'ts-rust-wasm-');
  write('entry.ts', source);
  const browserOnly = target === 'browser';
  let expected = given;
  if (!browserOnly) {
    await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
      bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
    write('node.cjs', `${CONSOLE}\nreport(${sync ? 'Promise.resolve(' : '('}require('./bundle.cjs').${name}()));\n`);
    expected = success(run(process.execPath, ['node.cjs']));
  }

  success(compile(['--target', target]));
  mkdirSync(join(root, 'src'));
  write('src/generated.rs', read('generated.rs'));
  write('rust-toolchain.toml', readFileSync(join(repository, 'rust-toolchain.toml'), 'utf8'));
  write('Cargo.toml', `[package]\nname = "${CRATE}"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n`
    + `[lib]\ncrate-type = ["cdylib"]\n\n[dependencies]\n${dependencies(read, root)}\n\n[workspace]\n`);
  write('src/lib.rs', [
    '#[allow(dead_code)]',
    'mod generated;',
    'use wasm_bindgen::prelude::*;',
    '',
    '/// The compiled export: its string result, or its error as `name: message`.',
    '#[wasm_bindgen]',
    'pub async fn run() -> Result<String, JsValue> {',
    `    match generated::${name}()${sync ? '' : '.await'} {`,
    '        Ok(text) => Ok(String::from_utf16_lossy(&text)),',
    '        Err(error) => Err(JsValue::from_str(&error.to_string())),',
    '    }',
    '}',
  ].join('\n'));
  const cargo = (command, ...rest) => run('cargo', [command, '--quiet', '--target', 'wasm32-unknown-unknown',
    '--target-dir', TARGET, ...rest]);
  success(cargo('clippy', '--', '-D', 'warnings'));
  success(cargo('build', '--release'));
  const wasm = join(TARGET, 'wasm32-unknown-unknown', 'release', `${CRATE}.wasm`);
  success(run('wasm-bindgen', ['--target', 'nodejs', '--out-name', 'wasm_case', '--out-dir', 'pkg-node', wasm]));
  success(run('wasm-bindgen', ['--target', 'web', '--out-name', 'wasm_case', '--out-dir', 'pkg-web', wasm]));

  // The Rust error is `name: message`, which the harness prints as Node's error.
  write('wasm.cjs', `${CONSOLE}\nreport(require('./pkg-node/wasm_case.js').run().catch(text => {\n`
    + `  const [errorName, ...rest] = String(text).split(': ');\n  const error = new Error(rest.join(': '));\n`
    + `  error.name = errorName;\n  throw error;\n}));\n`);
  if (!browserOnly) assert.equal(success(run(process.execPath, ['wasm.cjs'])), expected, 'wasm32 in Node.js');
  if (browser) assert.equal(await inBrowser(root, expected), expected, 'wasm32 in Chromium');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };

// Loads the web build in headless Chromium and returns its console lines, as `node.cjs` prints
// them.
async function inBrowser(root, expected) {
  // The page also lists the console lines, for a headed run (TS_TO_RUST_HEADED=1).
  writeFileSync(join(root, 'index.html'), `<!DOCTYPE html><html><head><title>ts-to-rust wasm32</title><link rel="icon" href="data:,"></head>
<body style="font: 14px monospace; margin: 2em"><h3>${root.replace(/\\/gu, '/')}</h3><pre id="lines"></pre>
<script type="module">
const list = document.getElementById('lines');
// Each canvas the program makes is also shown on the page (enlarged), to watch a headed run.
const create = document.createElement.bind(document);
document.createElement = (tag, options) => {
  const element = create(tag, options);
  if (String(tag).toLowerCase() === 'canvas') {
    element.style.cssText = 'width: 240px; image-rendering: pixelated; border: 1px solid #ccc; margin: 4px';
    document.body.append(element);
  }
  return element;
};
for (const level of ['log', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { list.textContent += (level === 'error' ? '[stderr] ' : '') + args.join(' ') + '\\n'; original(...args); };
}
import init, { run } from './pkg-web/wasm_case.js';
await init();
const done = line => { console.log(line); window.__done = true; };
run().then(value => done('result ' + JSON.stringify(value)), text => done('error ' + text));
</script></body></html>`);
  const server = createServer((request, response) => {
    const path = join(root, decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    if (!path.startsWith(root) || !existsSync(path)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path));
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const { chromium } = await import('playwright');
  // TS_TO_RUST_HEADED=1 opens a visible window (kept open briefly after the run) to watch.
  const headed = process.env.TS_TO_RUST_HEADED === '1';
  const browser = await chromium.launch({ headless: !headed });
  try {
    const page = await browser.newPage();
    const lines = [];
    // Chromium logs failed requests (a 404, a refused port) as console errors the program did not write.
    page.on('console', message => {
      if (message.type() === 'error' && message.text().startsWith('Failed to load resource:')) return;
      lines.push((message.type() === 'error' ? '[stderr] ' : '') + message.text());
    });
    page.on('pageerror', error => lines.push(`pageerror ${error.message}`));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => window.__done === true, null, { timeout: 60_000 });
    // A settled export can still have pending timers. Node waits for them before
    // exiting, while closing the page here would discard their console output.
    if (lines.join('\n').length < expected.length) {
      await page.waitForFunction(size => document.getElementById('lines').textContent.length >= size,
        expected.length + 1, { timeout: 5_000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
        // Return the incomplete trace for the normal equality assertion.
      });
    }
    if (headed) await page.waitForTimeout(2_000);
    return lines.join('\n');
  } finally {
    await browser.close();
    server.close();
  }
}
