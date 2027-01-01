// Which files of a rewritten program TypeScript has to check again.
//
// A program is rewritten dozens of times, and each program a rewrite makes has to check. Checking
// one whole takes as long as `tsc`, though a rewrite changes few files: only those, and the modules
// importing them, are checked then. The program that is compiled is checked whole first (`whole`).
import { resolve } from 'node:path';
import ts from 'typescript';

// The files changed since a program of the chain was last checked, by name.
const pending = new WeakMap();
// Programs of which only changed files were checked, or which came from one.
const partly = new WeakSet();

// `next` is `program` with the files named `changed` written another way.
export function noteRewrite(program, next, changed) {
  pending.set(next, new Set([...pending.get(program) ?? [], ...changed]));
  if (partly.has(program)) partly.add(next);
}

// Marks a program checked: whole, or only where it was changed.
export function noteChecked(program, whole) {
  pending.set(program, new Set());
  if (whole) partly.delete(program);
  else partly.add(program);
}
export const checkedWhole = program => !partly.has(program) && !pending.get(program)?.size;

// The files to check of a program made by rewrites from one that checked: the changed ones and those
// importing them, also through modules that only pass on what they export. Undefined: all of them.
export function filesToCheck(program) {
  const changed = pending.get(program);
  if (!changed) return undefined;
  const names = new Set([...changed].map(name => resolve(name)));
  const files = program.getSourceFiles().filter(file => !file.isDeclarationFile);
  const first = files.filter(file => names.has(resolve(file.fileName)));
  // (A file without imports or exports declares its names for every other.)
  if (first.some(file => !file.externalModuleIndicator && !file.commonJsModuleIndicator)) return undefined;
  const importers = new Map();
  for (const file of files) {
    for (const specifier of file.imports ?? []) {
      const target = program.getResolvedModuleFromModuleSpecifier(specifier, file)?.resolvedModule?.resolvedFileName;
      const source = target && program.getSourceFile(target);
      if (!source) continue;
      if (!importers.has(source)) importers.set(source, new Map());
      importers.get(source).set(file, importers.get(source).get(file) || ts.isExportDeclaration(specifier.parent));
    }
  }
  const found = new Set(first);
  const queue = [...first];
  while (queue.length) {
    for (const [file, passes] of importers.get(queue.pop()) ?? []) {
      if (found.has(file)) continue;
      found.add(file);
      if (passes) queue.push(file);
    }
  }
  return [...found];
}
