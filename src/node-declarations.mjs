// Which declarations of Node.js a program is checked with. A project with `@types/node` is
// checked with it; but `@types/node` types the chunks of node:stream's streams as `any`, and the
// streams the program builds are compiled from their chunk types. So a program that imports
// node:stream is checked with the compiler's own declarations (src/host-node.d.ts) instead,
// when they accept it: `@types/node` stays for one that needs more than they declare.
import ts from 'typescript';
import { hostRoots } from './host.mjs';
import { USES_STDIN } from './node-streams-stdin.mjs';
import { voidListenerPromises } from './listener-promises.mjs';

const STREAM_MODULES = new Set(['node:stream', 'stream', 'node:stream/promises', 'stream/promises',
  'node:readline', 'readline', 'node:readline/promises', 'readline/promises']);
const typesNode = file => /[\\/]@types[\\/]node[\\/]/u.test(file.fileName);

export function preferOwnNodeDeclarations(program, input, options, host, errorsOf) {
  const files = program.getSourceFiles();
  if (!files.some(typesNode)) return program;
  const streams = files.some(file => !file.isDeclarationFile && !file.fileName.includes('/node_modules/')
    && (/\bcreate(?:Read|Write)Stream\b/u.test(file.text) || USES_STDIN.test(file.text) || file.statements.some(statement => ts.isImportDeclaration(statement)
      && ts.isStringLiteral(statement.moduleSpecifier) && STREAM_MODULES.has(statement.moduleSpecifier.text)
      && !statement.importClause?.isTypeOnly)));
  if (!streams) return program;
  const own = ts.createProgram({ rootNames: hostRoots(input, options, true), options, host });
  // A reference to `@types/node` would bring both declarations in.
  if (own.getSourceFiles().some(typesNode)) return program;
  if (!errorsOf(own).length) return own;
  return voidListenerPromises(own, host, errorsOf) ?? program;
}
