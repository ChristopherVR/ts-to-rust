// The files of a converted program. The output (`orders.rs`) has what the entry declares; in the directory
// beside it are a file for each other source file (`orders/stock/item.rs` for `stock/item.ts`) and the
// runtime the program uses (`orders/runtime/*.rs`). Only where the code is written differs: the modules of
// the source files take in each other's names, and the output gives out all that it did as one file.
import { existsSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// What marks a file as one a conversion wrote, which the next may replace or remove.
const RUNTIME = '// Part of the ts-to-rust runtime that ';
const SOURCE = '// Converted from TypeScript by ts-to-rust, as part of ';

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
    // (Its documentation goes with it.)
    const docs = /(?:^\/\/\/.*\n)+$/mu.exec(rust.slice(copied, match.index))?.[0] ?? '';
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
    files.set(path, `${RUNTIME}${name}.rs uses; converting the program again replaces it.\n\n${docs ? `${docs.replace(/^\/\/\//gmu, '//!')}\n` : ''}${body.trim()}\n`);
    code += `${rust.slice(copied, match.index - docs.length)}#[path = "${name}/${path}"]\n${declaration};`;
    copied = end + 1;
    head.lastIndex = copied;
  }
  return { code: code + rust.slice(copied), files };
}

// Words that cannot name a module, or would hide a crate every program has.
const TAKEN = new Set(`as async await break const continue crate dyn else enum extern false fn for gen if impl in let loop match mod move
  mut pub ref return self static struct super trait true type unsafe use where while abstract become box do final macro override priv
  typeof unsized virtual yield try std core alloc`.split(/\s+/u));

const snake = text => text.replace(/([a-z0-9])([A-Z])/gu, '$1_$2').replace(/[^A-Za-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '').toLowerCase() || 'module';

// Gives each source path its place below the directory of the program and the name of its module.
function places(rust, paths) {
  const found = new Map();
  const files = new Set();
  const names = new Set([...rust.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)::/gu), ...rust.matchAll(/\b(?:mod|type|struct|enum|trait|union|as) +([A-Za-z_][A-Za-z0-9_]*)/gu)]
    .map(match => match[1]));
  for (const path of paths) {
    const segments = path.split('/').filter(part => part && part !== '.' && part !== '..').map(snake);
    // (The runtime's files are in a directory of their own.)
    if (segments[0] === 'runtime') segments[0] = 'runtime_source';
    const unique = (base, taken) => {
      let name = base;
      for (let count = 2; taken(name); count++) name = `${base}_${count}`;
      return name;
    };
    const file = unique(segments.join('/'), candidate => files.has(candidate));
    let module = file.replaceAll('/', '_');
    if (/^[0-9]/u.test(module)) module = `m${module}`;
    if (TAKEN.has(module) || names.has(module)) module += '_source';
    module = unique(module, candidate => names.has(candidate));
    files.add(file);
    names.add(module);
    found.set(path, { file: `${file}.rs`, module });
  }
  return found;
}

const DECLARES = /^(?:const|static|fn|async fn|unsafe fn|struct|enum|union|type|trait|mod)\b/u;
const MEMBER = /^(?:const|fn|async fn|unsafe fn|type)\b/u;

// `text` (whole items) for a module of its own: what was private to the program stays so, and can be
// used by its other modules. What the program imports or exports under another name is left out, as `uses`.
function opened(text) {
  let code = '';
  let uses = '';
  let depth = 0;
  // What the block at depth 1 is: 'struct', 'impl', 'thread_local' or nothing of these.
  let block = '';
  let attributes = '';
  let using = false;
  for (let at = 0; at < text.length;) {
    // A line ends where a line break outside any text does.
    let end = at;
    let level = depth;
    while (end < text.length && text[end] !== '\n') {
      const next = skipped(text, end);
      if (next > end) { end = next; continue; }
      if ('{(['.includes(text[end])) level++;
      else if ('})]'.includes(text[end])) level--;
      end++;
    }
    const line = text.slice(at, end + 1);
    const indent = /^\s*/u.exec(line)[0];
    const body = line.slice(indent.length);
    at = end + 1;
    if (depth === 0) {
      if (using || /^(?:pub(?:\([^)]*\))? )?use\b/u.test(body)) {
        uses += attributes + line;
        attributes = '';
        using = level > 0 || !body.trimEnd().endsWith(';');
        depth = 0;
        continue;
      }
      if (/^(?:#\[|\/\/)/u.test(body) && level === 0) { attributes += line; continue; }
      code += attributes;
      attributes = '';
      let item = DECLARES.test(body) ? `pub(super) ${body}` : body;
      const tuple = /^(pub(?:\([^)]*\))? struct [A-Za-z0-9_]+(?:<[^(]*>)?\()(.*)(\);\s*)$/su.exec(item);
      if (tuple) item = tuple[1] + fields(tuple[2]) + tuple[3];
      code += indent + item;
      if (level > 0) {
        block = /\bstruct\b/u.test(body) ? 'struct' : /^(?:unsafe )?impl\b/u.test(body) && !/\bfor\b(?!<)/u.test(body) ? 'impl'
          : /thread_local!/u.test(body) ? 'thread_local' : '';
      }
    } else {
      const open = depth === 1 && (block === 'struct' ? /^[a-z_A-Z][A-Za-z0-9_]*(?:#[a-z]+)?: /u.test(body) || /^r#[a-z]+: /u.test(body)
        : block === 'impl' ? MEMBER.test(body) : block === 'thread_local' && /^static\b/u.test(body));
      code += open ? `${indent}pub(super) ${body}` : line;
    }
    depth = Math.max(level, 0);
  }
  return { code: code + attributes, uses };
}

// The fields of a tuple struct, each open to the program.
function fields(text) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    if ('<(['.includes(text[at])) depth++;
    else if (')]'.includes(text[at]) || text[at] === '>' && text[at - 1] !== '-') depth--;
    else if (text[at] === ',' && depth === 0) { parts.push(text.slice(from, at)); from = at + 1; }
  }
  parts.push(text.slice(from));
  return parts.map(part => part.trim()).filter(Boolean).map(part => /^(?:#|pub\b)/u.test(part) ? part : `pub(super) ${part}`).join(', ');
}

// `rust` with what the emitter says is made of another source file (the lines from `//@ path` to
// `//@`) in files of their own: `{ code, files }` as `splitRuntime` gives.
export function splitSources(rust, name) {
  const sources = new Map();
  let code = '';
  let copied = 0;
  const mark = /^\/\/@ (.+)\n/gmu;
  for (let match; (match = mark.exec(rust));) {
    const from = match.index + match[0].length;
    const end = rust.indexOf('\n//@\n', from - 1);
    if (end < 0) throw new Error('The generated Rust has an unfinished source file.');
    const before = rust.slice(copied, match.index).trim();
    if (before) code += `${before}\n\n`;
    sources.set(match[1], (sources.get(match[1]) ?? '') + rust.slice(from, end + 1));
    copied = mark.lastIndex = end + 5;
  }
  const files = new Map();
  if (!sources.size) return { code: rust, files };
  code += rust.slice(copied).trimStart();
  const placed = places(rust, sources.keys());
  let modules = '';
  let uses = '';
  for (const [path, text] of sources) {
    const { file, module } = placed.get(path);
    const own = opened(text);
    uses += own.uses;
    files.set(file, `${SOURCE}${name}.rs: ${path}.\n\n#[allow(unused_imports)]\nuse super::*;\n\n${own.code.trim()}\n`);
    const gives = /^pub (?!\()/mu.test(own.code);
    modules += `#[path = "${name}/${file}"]\nmod ${module};\n#[allow(unused_imports)]\n${gives ? 'pub ' : ''}use self::${module}::*;\n`;
  }
  // (Macros are known only below where they stand, so the modules come last.)
  return { code: `${code.trimEnd()}\n${uses ? `\n${uses.trim()}\n` : ''}\n// The program's other source files.\n${modules}`, files };
}

// The files of the program `name` whose code is `rust`: `{ code, files }`.
export function splitProgram(rust, name) {
  const runtime = splitRuntime(rust, name);
  const sources = splitSources(runtime.code, name);
  return { code: sources.code, files: new Map([...sources.files, ...runtime.files]) };
}

const generated = path => {
  const text = readFileSync(path, 'utf8');
  return text.startsWith(RUNTIME) || text.startsWith(SOURCE);
};

const directoryOf = output => join(dirname(output), basename(output, '.rs'));

// The files an earlier conversion to `output` wrote beside it.
function earlier(output) {
  const directory = directoryOf(output);
  return existsSync(directory) ? readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith('.rs')).map(file => join(file.parentPath, file.name))
    .filter(path => generated(path) && readFileSync(path, 'utf8').split('\n', 1)[0].includes(` ${basename(output)}`)) : [];
}

// Refuses to write over a file no conversion wrote.
export function checkFiles(output, files) {
  for (const path of files.keys()) {
    const target = join(directoryOf(output), path);
    if (existsSync(target) && !generated(target)) {
      throw new Error(`${target} is not a file ts-to-rust wrote, and a part of ${basename(output)} goes there: move it, or use --single-file.`);
    }
  }
}

// Removes what an earlier conversion wrote beside `output` and this one did not.
export function removeEarlier(output, files) {
  const directory = directoryOf(output);
  const kept = new Set([...files.keys()].map(path => join(directory, path)));
  for (const path of earlier(output)) {
    if (kept.has(path)) continue;
    unlinkSync(path);
    for (let parent = dirname(path); parent.length >= directory.length && !readdirSync(parent).length; parent = dirname(parent)) rmdirSync(parent);
  }
}
