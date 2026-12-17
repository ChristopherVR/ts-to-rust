// The playground's compiler: the ts-to-rust front end (src/), bundled for the browser over an
// in-memory file system, and the native emitter built for WebAssembly. `convertProject` runs one
// conversion as the command line does (`ts-to-rust --input <entry> [--project tsconfig.json]`)
// and reports each stage: what TypeScript checked, the IR, the Rust, and where it stopped.
//
// scripts/build-playground.mjs bundles this module (with shims for the Node.js modules the front
// end imports) for the documentation site's Worker; test/playground.test.mjs runs that bundle
// in Node.js against the command line's output.
import './system.mjs';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { cargoDependencies } from '../../src/convert.mjs';
import { isHostModule } from '../../src/host.mjs';
import { analyzeFile } from '../../src/transpile.mjs';
import { createEmitter, EmitterError } from './emitter.mjs';
import * as volume from './volume.mjs';

/** What a conversion may be given: the page checks the same limits before sending. */
export const LIMITS = { files: 200, bytes: 2 * 1024 * 1024 };

/** The TypeScript version the front end checks with. */
export const TYPESCRIPT_VERSION = ts.version;

let emit;

/**
 * Loads the compiler's files: `wasm`, the emitter (a `WebAssembly.Module` or its bytes), and
 * `files`, the TypeScript library and the front end's own declarations (path -> text).
 */
export function init({ wasm, files }) {
  for (const [path, text] of Object.entries(files)) volume.writeFile(path, text);
  emit = createEmitter(wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm));
}

const SOURCE = /\.(?:[cm]?ts|tsx)$/u;
const ENTRY = /\.[cm]?ts$/u;
const display = path => path.startsWith(`${volume.PROJECT}/`) ? path.slice(volume.PROJECT.length + 1) : path;

// The diagnostics in an error the front end threw: `file:line:column: message` lines (a message
// may continue on the lines after), or one message without a position.
function diagnosticsOf(message, stage) {
  const list = [];
  for (const line of message.split('\n')) {
    const match = /^(\/[^\n:]*):(\d+):(\d+): (?:(TS\d+): )?(.*)$/u.exec(line);
    if (match) {
      list.push({ stage, file: display(match[1]), line: Number(match[2]), column: Number(match[3]),
        code: match[4] ?? null, message: match[5] });
    } else if (list.length) {
      list.at(-1).message += `\n${line}`;
    } else {
      list.push({ stage, file: null, line: 0, column: 0, code: null, message: line });
    }
  }
  return list.map(withNote);
}

// A bare import TypeScript cannot resolve: the playground has no node_modules.
function withNote(diagnostic) {
  const unresolved = /^Cannot find module '([^']+)'/u.exec(diagnostic.message);
  if (!unresolved || /^[./]/u.test(unresolved[1]) || isHostModule(unresolved[1]) || isBuiltin(unresolved[1])) return diagnostic;
  return { ...diagnostic, note: `'${unresolved[1]}' is an npm package. The playground has no node_modules, so it converts `
    + 'programs whose imports are relative files and the Node.js modules the host layer provides; '
    + 'the ts-to-rust command line resolves packages (see Modules & packages).' };
}

// The embedded runtime submodules of generated Rust (`mod __tsr_name {` ... `}` at the left
// margin), with their 1-based line spans.
export function runtimesOf(rust) {
  const lines = rust.split('\n');
  const runtimes = [];
  for (let index = 0; index < lines.length; index++) {
    const open = /^(?:pub(?:\(crate\))? )?mod (__tsr_\w+) \{$/u.exec(lines[index]);
    if (!open) continue;
    let end = index + 1;
    while (end < lines.length && lines[end] !== '}') end++;
    runtimes.push({ name: open[1], start: index + 1, end: end + 1 });
    index = end;
  }
  return runtimes;
}

/**
 * Converts `files` (path relative to the project -> text) from `entry`, as the command line
 * would with `--target <target>` and, when the files include a top-level tsconfig.json, with
 * `--project tsconfig.json`. Never throws: a rejected program is a result with diagnostics.
 */
export function convertProject({ files, entry, target = 'node' }) {
  if (!emit) throw new Error('the playground compiler is not loaded (init)');
  const names = Object.keys(files);
  const bytes = names.reduce((sum, name) => sum + name.length + files[name].length, 0);
  const result = {
    ok: false, entry, target, project: Object.hasOwn(files, 'tsconfig.json') ? 'tsconfig.json' : null,
    stages: { check: null, lower: null, emit: null },
    program: null, diagnostics: [], ir: null, irBytes: 0, rust: null, runtimes: [], dependencies: null,
  };
  const reject = (stage, message) => {
    result.diagnostics.push({ stage, file: null, line: 0, column: 0, code: null, message });
    return result;
  };
  if (names.length > LIMITS.files) return reject('input', `The playground converts at most ${LIMITS.files} files at once.`);
  if (bytes > LIMITS.bytes) return reject('input', `The playground converts at most ${LIMITS.bytes / 1024 / 1024} MiB of source at once.`);
  if (!Object.hasOwn(files, entry)) return reject('input', `There is no file ${entry} to convert.`);
  if (!ENTRY.test(entry)) return reject('input', `The entry must be a .ts, .mts or .cts file: ${entry}`);
  volume.setProject(files);

  const started = performance.now();
  let checked;
  let ir;
  try {
    ir = analyzeFile(`${volume.PROJECT}/${entry}`, result.project && `${volume.PROJECT}/tsconfig.json`, {
      target,
      onChecked(program, errors) {
        checked = { at: performance.now(), clean: errors === 0 };
        const sources = program.getSourceFiles();
        const own = sources.filter(file => file.fileName.startsWith(`${volume.PROJECT}/`));
        result.program = {
          files: own.map(file => ({ name: display(file.fileName), lines: file.getLineStarts().length, declaration: file.isDeclarationFile })),
          libraries: sources.filter(file => program.isSourceFileDefaultLibrary(file)).length,
          declarations: sources.filter(file => file.fileName.startsWith('/tsr/')).map(file => file.fileName.slice(file.fileName.lastIndexOf('/') + 1)),
          total: sources.length,
        };
      },
    });
  } catch (error) {
    const now = performance.now();
    const stage = checked?.clean ? 'lower' : 'check';
    result.stages.check = { ms: (checked?.at ?? now) - started, ok: Boolean(checked?.clean) };
    if (stage === 'lower') result.stages.lower = { ms: now - checked.at, ok: false };
    result.diagnostics.push(...diagnosticsOf(String(error?.message ?? error), stage));
    return result;
  }
  const lowered = performance.now();
  result.stages.check = { ms: checked.at - started, ok: true };
  result.stages.lower = { ms: lowered - checked.at, ok: true };
  // The IR as the emitter reads it (text: the page parses it when it shows it).
  const irText = JSON.stringify(ir);
  result.ir = irText;
  result.irBytes = new TextEncoder().encode(irText).length;
  try {
    result.rust = emit(irText);
  } catch (error) {
    result.stages.emit = { ms: performance.now() - lowered, ok: false };
    if (!(error instanceof EmitterError)) throw error;
    return reject('emit', error.message);
  }
  result.stages.emit = { ms: performance.now() - lowered, ok: true };
  result.runtimes = runtimesOf(result.rust);
  const output = entry.replace(/^.*\//u, '').replace(/\.[cm]?ts$/u, '').replace(/[^A-Za-z0-9_]/gu, '_');
  result.dependencies = cargoDependencies(result.rust, `${output}.rs`) ?? null;
  result.ok = true;
  return result;
}

export const isSourceFile = name => SOURCE.test(name);
