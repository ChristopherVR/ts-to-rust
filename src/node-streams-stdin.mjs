// process.stdin in src/node-streams.mjs's rewrite: a stream of its runtime
// (src/node-streams-stdin.ts). Its chunks are Buffers, or strings once the program calls
// `process.stdin.setEncoding('utf8')`, which the compiler must know before any use of them.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const RUNTIME = readFileSync(new URL('./node-streams-stdin.ts', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n').replace(/^(?:\/\/[^\n]*\n)+/u, '').split(/^\/\/ @part (\w+)\n/mu);

export const stdinRuntime = mode => RUNTIME[0] + RUNTIME[RUNTIME.indexOf(mode) + 1];

// The host operations of the runtime's ambient functions (besides `__tsrStdinRead`).
export const STDIN_OPS = [
  ['__tsrStdinKind', ['process.stdinKind', [], 'f64']],
  ['__tsrStdinStop', ['process.stdinStop', [], 'void']],
  ['__tsrStdinTake', ['process.stdinTake', [], 'typed<u8>']],
  ['__tsrStdinFailed', ['process.stdinFailed', [], 'bool']],
  ['__tsrStdinError', ['process.stdinError', [], 'error']],
];

// A use of `process.stdin` other than a test of `isTTY`, or an import of it.
export const USES_STDIN = /\bprocess\s*\.\s*stdin\b(?!\s*\.\s*(?:isTTY|fd)\b)|\bimport\s*\{[^}]*\bstdin\b[^}]*\}\s*from\s*['"](?:node:)?process['"]|\{[^{}]*\bstdin\b[^{}]*\}\s*=\s*process\b/u;

// The stream's members compiled code provides, besides `on` and the other ways to listen.
export const STDIN_MEMBERS = new Set(['read', 'pipe', 'unpipe', 'pause', 'resume', 'isPaused', 'destroy',
  'readable', 'readableEnded', 'readableFlowing', 'readableLength', 'destroyed']);

// Whether `node` is `process.stdin`, of Node.js's `process`.
export function isStdin(node, checker) {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'stdin' || !ts.isIdentifier(node.expression)
      || node.expression.text !== 'process') return false;
  const declarations = checker.getSymbolAtLocation(node.expression)?.declarations;
  return Boolean(declarations?.length) && declarations.every(declaration => declaration.getSourceFile().isDeclarationFile
    || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration));
}

// Whether the program reads strings. Every use of the stream must come after a
// `setEncoding('utf8')` call that has run: one at the module's top level, or one earlier in a
// block the use is in.
export function checkSetEncoding({ file, checker, fail }) {
  const settings = [];
  const uses = [];
  (function visit(node) {
    if (ts.isPropertyAccessExpression(node) && isStdin(node, checker)) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        if (parent.name.text === 'isTTY' || parent.name.text === 'fd') return;
        if (parent.name.text === 'setEncoding') {
          settings.push(parent);
          return;
        }
      }
      uses.push(node);
      return;
    }
    ts.forEachChild(node, visit);
  })(file);
  if (!settings.length) return false;
  const statements = settings.map(access => {
    const call = access.parent;
    if (!ts.isCallExpression(call) || call.expression !== access) fail(access, 'process.stdin.setEncoding must be called');
    const [encoding] = call.arguments;
    if (call.arguments.length !== 1 || !ts.isStringLiteralLike(encoding) || !/^utf-?8$/iu.test(encoding.text)) {
      fail(call, "process.stdin.setEncoding takes 'utf8'");
    }
    // The statement the call starts (`process.stdin.setEncoding('utf8').on(...)` too).
    let at = call;
    while (ts.isPropertyAccessExpression(at.parent) && at.parent.expression === at
        || ts.isCallExpression(at.parent) && at.parent.expression === at) at = at.parent;
    if (!ts.isExpressionStatement(at.parent)) fail(call, 'process.stdin.setEncoding must be a statement of its own');
    return at.parent;
  });
  const within = (node, ancestor) => node.pos >= ancestor.pos && node.end <= ancestor.end;
  // Module code that waits before it sets the encoding lets data arrive as Buffers.
  const waits = node => ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier !== undefined
    || !ts.isFunctionLike(node) && Boolean(ts.forEachChild(node, waits));
  const settled = use => statements.some(statement => {
    if (ts.isSourceFile(statement.parent)) {
      return !file.statements.some(earlier => earlier.pos < statement.pos && waits(earlier));
    }
    return within(use, statement.parent) && use.pos >= statement.pos;
  });
  const early = uses.find(use => !settled(use));
  if (early) fail(early, "call process.stdin.setEncoding('utf8') at the module's top level, or before this use in the same block: the compiled chunks are strings everywhere");
  return true;
}
