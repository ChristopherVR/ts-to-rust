// `import ts from 'typescript'` in the bundled front end (scripts/bundle-frontend.mjs). The
// `ts-to-rust` binary carries no TypeScript: this loads the converted project's own copy,
// resolved like any package the project imports (node_modules from the project's directory
// upward), and checks that its version is one the compiler supports.
//
// The search starts at the directory of the first --project, else of --input, else at --from,
// else at the working directory. TS_TO_RUST_TYPESCRIPT names a typescript package directory to
// use instead (a global install, a shared checkout).
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { dependencies } from '../../package.json';

// The compiler is tested with the pinned version; any patch release of the same minor version
// is accepted, because TypeScript changes its API and checker behaviour in minor releases.
const tested = dependencies.typescript;
const [major, minor] = tested.split('.').map(Number);
const accepted = `>=${major}.${minor}.0 <${major}.${minor + 1}.0`;

function fail(message) {
  console.error(`ts-to-rust: ${message}`);
  process.exit(1);
}

function option(args, name) {
  for (let index = 0; index < args.length; index++) {
    if (args[index] === name) return args[index + 1];
    if (args[index].startsWith(name + '=')) return args[index].slice(name.length + 1);
  }
  return undefined;
}

function searchStart(args) {
  const project = option(args, '--project');
  if (project) {
    const path = resolve(project);
    try {
      if (statSync(path).isDirectory()) return path;
    } catch {
      // A missing tsconfig is reported by the front end; search from where it would be.
    }
    return dirname(path);
  }
  const input = option(args, '--input');
  if (input) return dirname(resolve(input));
  const from = option(args, '--from');
  return from ? resolve(from) : process.cwd();
}

function load() {
  const explicit = process.env.TS_TO_RUST_TYPESCRIPT;
  const start = explicit ? resolve(explicit) : searchStart(process.argv.slice(2));
  const install = `install it in the project (npm install --save-dev typescript@${tested}) or set TS_TO_RUST_TYPESCRIPT to a typescript package directory`;
  let path;
  try {
    // Node's own resolution, as for any import in a file of the start directory.
    path = createRequire(join(start, 'ts-to-rust.cjs')).resolve(explicit ? start : 'typescript');
  } catch {
    fail(explicit
      ? `TS_TO_RUST_TYPESCRIPT (${start}) is not a typescript package directory`
      : `TypeScript was not found from ${start} upward; ${install}.`);
  }
  const ts = createRequire(path)(path);
  const version = /^(\d+)\.(\d+)\.\d+/u.exec(ts?.version ?? '');
  if (!version || Number(version[1]) !== major || Number(version[2]) !== minor) {
    fail(`TypeScript ${ts?.version ?? '(unknown version)'} at ${path} is not supported: this release needs ${accepted} (tested with ${tested}); ${install}.`);
  }
  return ts;
}

export default load();
