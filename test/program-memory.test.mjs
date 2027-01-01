// A rewritten program must not keep the program it was made from: each has the types its checker
// made, and a large program is rewritten dozens of times.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { rebuild } from '../src/binding-rewrite.mjs';

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc');

const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true, types: [] };
const files = { 'main.ts': 'import { two } from "./part.js";\nexport const four = two + 2;\n', 'part.ts': 'export const two = 2;\n' };

function hostOf() {
  const host = ts.createCompilerHost(options, true);
  const nameOf = path => Object.keys(files).find(name => path.replaceAll('\\', '/').endsWith('/virtual/' + name));
  const { getSourceFile, fileExists, readFile } = host;
  host.directoryExists = undefined;
  host.fileExists = path => Boolean(nameOf(path)) || fileExists(path);
  host.readFile = path => files[nameOf(path)] ?? readFile(path);
  host.getSourceFile = (path, version, ...rest) => nameOf(path)
    ? ts.createSourceFile(path, files[nameOf(path)], version, true) : getSourceFile(path, version, ...rest);
  return host;
}

// Rewrites `main.ts` some times over, checking each program, and gives the last with the others weakly.
function rewriteTimes(count) {
  const host = hostOf();
  const entry = process.cwd().replaceAll('\\', '/') + '/virtual/main.ts';
  const earlier = [];
  let program = ts.createProgram({ rootNames: [entry], options, host });
  for (let round = 0; round < count; round++) {
    assert.deepEqual(ts.getPreEmitDiagnostics(program).map(item => ts.flattenDiagnosticMessageText(item.messageText, ' ')), []);
    earlier.push(new WeakRef(program));
    const file = program.getSourceFile(entry);
    const text = `export const added${round} = ${round};\n`;
    program = rebuild(program, host, new Map([[file, [{ start: file.end, end: file.end, text }]]]), new Map());
  }
  return { program, earlier, entry };
}

test('a rewritten program keeps its files and not the programs before it', async () => {
  const { program, earlier, entry } = rewriteTimes(5);
  // (What a WeakRef gave stays for the rest of the job, and one collection may leave an object to
  // the next: a program something still holds is there after all of them.)
  let held;
  for (let round = 0; round < 20; round++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    collect();
    held = earlier.map(ref => ref.deref() !== undefined);
    if (!held.includes(true)) break;
  }
  assert.deepEqual(held, [false, false, false, false, false]);
  assert.match(program.getSourceFile(entry).text, /four = two \+ 2;\n(?:export const added\d = \d;\n){5}$/u);
  assert.deepEqual(ts.getPreEmitDiagnostics(program).length, 0);
});
