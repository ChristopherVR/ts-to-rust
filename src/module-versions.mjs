// What decides the types of a module's code: its own text, that of every module it imports, and so on,
// the options, and the files that declare names for all others. Two programs that give a module the same
// version give its code the same types and the same errors, whatever else they hold.
import { createHash } from 'node:crypto';

const digest = parts => {
  const hash = createHash('sha1');
  for (const part of parts) hash.update(part).update('\0');
  return hash.digest('base64');
};
const contents = new WeakMap();
function contentOf(file) {
  if (!contents.has(file)) contents.set(file, digest([file.fileName, String(file.impliedNodeFormat), file.text]));
  return contents.get(file);
}
const versions = new WeakMap();

// `isAmbient(file)`: whether a file can declare something for files that do not import it. Returns the
// version of each file of `program`.
export function versionsOf(program, isAmbient) {
  if (versions.has(program)) return versions.get(program);
  // (Modules that import each other have one version: Tarjan's strongly connected components.)
  const found = new Map();
  const numbers = new Map();
  const low = new Map();
  const open = [];
  const waiting = new Set();
  const importsOf = file => {
    const list = [], missing = [];
    for (const specifier of file.imports ?? []) {
      const name = program.getResolvedModuleFromModuleSpecifier(specifier, file)?.resolvedModule?.resolvedFileName;
      const target = name && program.getSourceFile(name);
      if (target) list.push(target);
      else missing.push(`${file.fileName} ${specifier.text} ${name}`);
    }
    return { list, missing, next: 0 };
  };
  const enter = file => {
    numbers.set(file, numbers.size);
    low.set(file, numbers.get(file));
    open.push(file);
    waiting.add(file);
    return { file, ...importsOf(file) };
  };
  for (const root of program.getSourceFiles()) {
    if (numbers.has(root)) continue;
    const path = [enter(root)];
    while (path.length) {
      const at = path.at(-1);
      if (at.next < at.list.length) {
        const target = at.list[at.next++];
        if (!numbers.has(target)) path.push(enter(target));
        else if (waiting.has(target)) low.set(at.file, Math.min(low.get(at.file), numbers.get(target)));
        continue;
      }
      path.pop();
      if (path.length) low.set(path.at(-1).file, Math.min(low.get(path.at(-1).file), low.get(at.file)));
      at.group = [at];
      for (const inner of at.inner ?? []) at.group.push(inner);
      if (low.get(at.file) !== numbers.get(at.file)) {
        (path.at(-1).inner ??= []).push(...at.group);
        continue;
      }
      const members = new Set(at.group.map(({ file }) => file));
      const beyond = new Set(at.group.flatMap(({ list }) => list).filter(file => !members.has(file)).map(file => found.get(file)));
      const version = digest([...[...members].map(contentOf).sort(), '>', ...[...beyond].sort(), '?', ...at.group.flatMap(({ missing }) => missing).sort()]);
      while (waiting.has(at.file)) {
        const file = open.pop();
        waiting.delete(file);
        found.set(file, version);
      }
    }
  }
  const surroundings = digest([JSON.stringify(program.getCompilerOptions()), ...program.getSourceFiles().filter(isAmbient).map(file => found.get(file)).sort()]);
  // (Modules of one group differ by name.)
  const result = { surroundings, of: file => `${surroundings} ${found.get(file)} ${file.fileName}` };
  versions.set(program, result);
  return result;
}
