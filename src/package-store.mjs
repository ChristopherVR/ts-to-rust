// The typings of packages (src/package-memo.mjs) kept on disk for the next run: typing one takes
// seconds, and a program converted on its own types every package it uses.
//
// The binary names the folder (TS_TO_RUST_PACKAGE_DIR), inside that of the front end it runs, so
// another build of the compiler reads none of these. An entry is for a package with the same files,
// and is used only where every file TypeScript read to type it (declarations of the language and of
// Node.js included) still holds the same text. What cannot be read or written is done without.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

// The entries kept: the oldest go first.
const ENTRIES = 64;

const digest = text => createHash('sha256').update(text).digest('hex');
const attempt = action => {
  try {
    return action();
  } catch {
    return undefined;
  }
};

const fileText = file => ({ path: file.path, origin: file.origin, text: file.text, map: file.map, start: file.start, omitted: file.omitted,
  source: { name: file.source.fileName, text: file.source.text } });
const textFile = ({ source, ...file }) => {
  let parsed;
  return { ...file, get source() { return parsed ??= ts.createSourceFile(source.name, source.text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS); } };
};

// The entry for `pkg` typed as `identity` says, or undefined where no folder is named.
export function packageStore(pkg, identity) {
  const folder = process.env.TS_TO_RUST_PACKAGE_DIR;
  if (!folder) return undefined;
  const files = [...pkg.modules.keys(), ...(pkg.types ? [pkg.types] : []), ...[...pkg.packages.keys()].map(home => join(home, 'package.json'))].sort();
  const texts = attempt(() => files.map(file => [file, digest(readFileSync(file))]));
  if (!texts) return undefined;
  const path = join(folder, digest(JSON.stringify([ts.version, process.version, identity, texts])) + '.json');
  const hashes = new Map();
  const hashOf = file => {
    if (!hashes.has(file)) hashes.set(file, attempt(() => digest(readFileSync(file))));
    return hashes.get(file);
  };
  return {
    read: () => attempt(() => {
      const { read, kept } = JSON.parse(readFileSync(path, 'utf8'));
      if (!read.every(([file, hash]) => hashOf(file) === hash)) return undefined;
      return kept.map(({ result, ...typing }) => ({ ...typing, result: { ...result, read: read.map(([file]) => file),
        files: new Map(result.files.map(([name, file]) => [name, textFile(file)])) } }));
    }) ?? [],
    write(kept) {
      attempt(() => {
        const read = [...new Set(kept.flatMap(({ result }) => result.read))].map(file => [file, hashOf(file)]);
        if (read.some(([, hash]) => !hash)) return;
        const text = JSON.stringify({ read, kept: kept.map(({ result, ...typing }) => ({ ...typing, result: { environment: result.environment,
          files: [...result.files].map(([name, file]) => [name, fileText(file)]),
          wrappers: result.wrappers.map(({ name, module }) => ({ name, module: { file: module.file } })) } })) });
        keep(folder, path, text);
      });
    },
  };
}

// Writes an entry, whole or not at all.
function keep(folder, path, text) {
  mkdirSync(folder, { recursive: true });
  const made = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(made, text);
  try {
    renameSync(made, path);
  } catch {
    unlinkSync(made);
  }
  const entries = readdirSync(folder).map(name => join(folder, name));
  if (entries.length > ENTRIES) {
    const aged = entries.map(entry => [attempt(() => statSync(entry).mtimeMs) ?? 0, entry]).sort(([a], [b]) => a - b);
    for (const [, entry] of aged.slice(0, entries.length - ENTRIES)) attempt(() => unlinkSync(entry));
  }
}

// What was worked out from this Node.js's own locale data, `name` says which, kept the same way.
export function dataStore(name) {
  const folder = process.env.TS_TO_RUST_PACKAGE_DIR;
  if (!folder) return undefined;
  const { icu, cldr, unicode } = process.versions;
  const path = join(folder, digest(JSON.stringify([process.version, icu, cldr, unicode, name])) + '.json');
  return {
    read: () => attempt(() => JSON.parse(readFileSync(path, 'utf8'))),
    write: value => attempt(() => keep(folder, path, JSON.stringify(value))),
  };
}
