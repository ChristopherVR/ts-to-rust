// The files of a converted program: the program's own code in the output, and the runtime it uses in
// files of their own in a directory beside it (`orders.rs` and `orders/runtime/*.rs`). Only where the
// code is written differs: each module keeps its name and its place in the program.
import { existsSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// What marks a file as one a conversion wrote, which the next may replace or remove.
const MARK = '// Part of the ts-to-rust runtime that ';

// Where the text, character or comment starting at `at` ends, or `at` when none does.
function skipped(code, at) {
  const char = code[at];
  if (char === '/' && code[at + 1] === '/') {
    const end = code.indexOf('\n', at);
    return end < 0 ? code.length : end;
  }
  if (char === '/' && code[at + 1] === '*') {
    let depth = 1;
    let index = at + 2;
    while (depth && index < code.length) {
      if (code.startsWith('/*', index)) { depth++; index += 2; } else if (code.startsWith('*/', index)) { depth--; index += 2; } else index++;
    }
    return index;
  }
  if (char === '"') {
    let index = at + 1;
    while (index < code.length && code[index] !== '"') index += code[index] === '\\' ? 2 : 1;
    return index + 1;
  }
  if (char === "'") {
    const literal = /^'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|[^ux])|[^\\'])'/u.exec(code.slice(at, at + 16));
    return literal ? at + literal[0].length : at;
  }
  if (char === 'r' && !/[A-Za-z0-9_]/u.test(code[at - 1]?.replace('b', '') ?? '')) {
    const open = /^r(#*)"/u.exec(code.slice(at, at + 16));
    if (!open) return at;
    const close = code.indexOf('"' + open[1], at + open[0].length);
    return close < 0 ? code.length : close + 1 + open[1].length;
  }
  return at;
}

// The end of the block whose `{` is at `open`, and the starts of its lines that lie in text.
function blockEnd(code, open) {
  const inText = new Set();
  let depth = 0;
  for (let at = open; at < code.length;) {
    const end = skipped(code, at);
    if (end > at) {
      for (let line = code.indexOf('\n', at); line >= 0 && line < end; line = code.indexOf('\n', line + 1)) inText.add(line + 1);
      at = end;
      continue;
    }
    if (code[at] === '{') depth++;
    else if (code[at] === '}' && --depth === 0) return { end: at, inText };
    at++;
  }
  throw new Error('The generated Rust has an unfinished module.');
}

// `rust` (the module named `name`) as its own code and its runtime's files: `{ code, files }`, a map
// from each file's path below the directory of `name` to its text.
export function splitRuntime(rust, name) {
  const files = new Map();
  const head = /^((?:pub(?:\([a-z]+\))? )?mod __tsr_(\w+)) \{\n/gmu;
  let code = '';
  let copied = 0;
  for (let match; (match = head.exec(rust));) {
    const [line, declaration, module] = match;
    const open = match.index + line.length - 2;
    const { end, inText } = blockEnd(rust, open);
    let body = '';
    for (let at = open + 2; at < end;) {
      const next = Math.min(rust.indexOf('\n', at) + 1 || end, end);
      const text = rust.slice(at, next);
      body += !inText.has(at) && text.startsWith('    ') ? text.slice(4) : text;
      at = next;
    }
    const path = `runtime/${module}.rs`;
    files.set(path, `${MARK}${name}.rs uses; converting the program again replaces it.\n\n${body.trim()}\n`);
    code += `${rust.slice(copied, match.index)}#[path = "${name}/${path}"]\n${declaration};`;
    copied = end + 1;
    head.lastIndex = copied;
  }
  return { code: code + rust.slice(copied), files };
}

const generated = path => readFileSync(path, 'utf8').startsWith(MARK);

// The files an earlier conversion to `output` wrote beside it.
function earlier(output) {
  const directory = join(dirname(output), basename(output, '.rs'), 'runtime');
  return existsSync(directory) ? readdirSync(directory).filter(file => file.endsWith('.rs')).map(file => join(directory, file)).filter(generated) : [];
}

// Refuses to write over a file no conversion wrote.
export function checkFiles(output, files) {
  for (const path of files.keys()) {
    const target = join(dirname(output), basename(output, '.rs'), path);
    if (existsSync(target) && !generated(target)) {
      throw new Error(`${target} is not a file ts-to-rust wrote, and the runtime of ${basename(output)} goes there: move it, or use --single-file.`);
    }
  }
}

// Removes what an earlier conversion wrote beside `output` and this one did not.
export function removeEarlier(output, files) {
  const kept = new Set([...files.keys()].map(path => join(dirname(output), basename(output, '.rs'), path)));
  const old = earlier(output).filter(path => !kept.has(path));
  for (const path of old) unlinkSync(path);
  if (old.length && !kept.size) {
    for (const directory of [dirname(old[0]), dirname(dirname(old[0]))]) if (!readdirSync(directory).length) rmdirSync(directory);
  }
}
