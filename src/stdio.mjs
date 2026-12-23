// `process.stdout` and `process.stderr` (see docs/language/host-apis.md#process): `write` of a
// string or bytes, `isTTY`, `columns` and `rows`, lowered to the host layer
// (native/src/host/stdio.rs). A `write` with a callback is written first another way
// (src/node-modules-rewrite.mjs), and a use of the stream itself (`pipe`, `pipeline`) by
// src/node-streams.mjs.
import ts from 'typescript';

const DESCRIPTORS = new Map([['stdout', 1], ['stderr', 2]]);
const UTF8 = new Set(['utf8', 'utf-8']);

// The descriptor `node` names (`process.stdout`), or undefined.
export function stdioDescriptor(node, isProcess) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  if (!ts.isPropertyAccessExpression(node) || !isProcess(node.expression)) return undefined;
  return DESCRIPTORS.get(node.name.text);
}

// Whether the value of `node` is only tested for truth.
function tested(node) {
  let at = node;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const parent = at.parent;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent)) return parent.expression === at;
  if (ts.isConditionalExpression(parent)) return parent.condition === at;
  if (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]
    .includes(parent.operatorToken.kind)) return [parent.left, parent.right].some(side => side.kind === ts.SyntaxKind.TrueKeyword);
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return tested(parent);
  return false;
}

export function lowerStdio(node, locals, { isProcess, host, ctx, fail, checker }) {
  const number = value => ({ kind: 'literal', type: 'f64', value: String(value) });
  // `process.stdin.fd` is descriptor 0.
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'fd' && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'stdin' && isProcess(node.expression.expression)) return { type: 'f64', ir: number(0) };
  // `process.stdin.isTTY`; the other uses of process.stdin are its stream (src/node-streams.mjs).
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'isTTY' && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'stdin' && isProcess(node.expression.expression)) {
    return tested(node) ? host('process.stdinIsTerminal', [], 'bool') : host('process.stdinIsTTY', [], 'optional<bool>');
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const descriptor = stdioDescriptor(node.expression.expression, isProcess);
    if (descriptor === undefined) return undefined;
    const method = node.expression.name.text;
    const name = descriptor === 1 ? 'process.stdout' : 'process.stderr';
    if (method !== 'write') fail(node, `${name}.${method} is not supported; write strings and bytes with ${name}.write`);
    if (node.questionDotToken || node.expression.questionDotToken) fail(node, `optional calls of ${name}.write are unsupported`);
    const [chunk, encoding] = node.arguments;
    if (!chunk || node.arguments.length > 2 || node.arguments.some(ts.isSpreadElement)) {
      fail(node, `${name}.write takes a chunk, an optional encoding and an optional callback`);
    }
    const value = ctx.expression(chunk, locals);
    if (encoding && !(ts.isStringLiteralLike(encoding) && UTF8.has(encoding.text) && value.type === 'text')) {
      fail(encoding, `${name}.write takes the utf8 encoding of a string, or none (convert with Buffer.from)`);
    }
    if (value.type === 'text') return host('process.write', [number(descriptor), value.ir], 'bool');
    if (value.type === 'host<buffer>') {
      return host('process.writeBytes', [number(descriptor), ctx.coerce(host('buffer.bytes', [value.ir], 'typed<u8>'), 'bytes', chunk)], 'bool');
    }
    if (value.type === 'typed<u8>') return host('process.writeBytes', [number(descriptor), ctx.coerce(value, 'bytes', chunk)], 'bool');
    if (value.type === 'bytes' || value.type === 'nodebuffer') return host('process.writeBytes', [number(descriptor), value.ir], 'bool');
    fail(chunk, `${name}.write takes a string, a Uint8Array or a Buffer, not ${checker.typeToString(checker.getTypeAtLocation(chunk))}`);
  }
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const descriptor = stdioDescriptor(node.expression, isProcess);
  if (descriptor === undefined) {
    if (stdioDescriptor(node, isProcess) !== undefined && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
      fail(node, `process.${node.name.text} is not a value in compiled code: write to it, read isTTY, columns or rows, or pipe a node:stream into it`);
    }
    return undefined;
  }
  if (ts.isCallExpression(node.parent) && node.parent.expression === node) return undefined;
  const name = node.name.text;
  if (name === 'isTTY') {
    // `isTTY` is `true` or `undefined`: a test reads it as a boolean.
    if (tested(node)) return host('process.isTerminal', [number(descriptor)], 'bool');
    return host('process.isTTY', [number(descriptor)], 'optional<bool>');
  }
  if (name === 'columns' || name === 'rows') {
    // Declared as a number by @types/node, and `undefined` without a terminal: only where the
    // program says what to use then.
    const parent = node.parent;
    const guarded = ts.isBinaryExpression(parent) && parent.left === node
      && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(parent.operatorToken.kind);
    const declared = checker.getTypeAtLocation(node);
    const optional = declared.isUnion() && declared.types.some(part => part.flags & ts.TypeFlags.Undefined);
    if (!guarded && !optional) {
      fail(node, `${node.getText()} is undefined when the output is not a terminal; write ${node.getText()} ?? 80`);
    }
    return host(`process.${name}`, [number(descriptor)], 'optionalnumber');
  }
  fail(node, `${node.getText()} is not supported by the host layer`);
}
