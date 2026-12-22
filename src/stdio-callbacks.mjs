// `process.stdout.write(chunk, callback)` (and stderr): the write takes place at once and
// Node.js calls the callback with `null` from a `process.nextTick` callback, as it does when the
// operating system takes the bytes synchronously (files, and pipes and terminals that are not
// full).
import ts from 'typescript';

export function lowerStdioCallbacks({ checker, file, fail, override, textOf, helper }) {
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'write') return;
    const stream = node.expression.expression;
    if (!ts.isPropertyAccessExpression(stream) || !ts.isIdentifier(stream.expression) || stream.expression.text !== 'process'
        || !['stdout', 'stderr'].includes(stream.name.text) || node.arguments.length < 2) return;
    const callback = node.arguments.at(-1);
    const signatures = checker.getTypeAtLocation(callback).getCallSignatures();
    if (!signatures.length) return;
    const [chunk, encoding] = node.arguments;
    if (node.arguments.length > 3 || node.arguments.some(ts.isSpreadElement)
        || node.arguments.length === 3 && !(ts.isStringLiteralLike(encoding) && /^utf-?8$/u.test(encoding.text))) {
      fail(node, `process.${stream.name.text}.write takes a chunk, an optional utf8 encoding and a callback`);
    }
    const type = checker.getTypeAtLocation(chunk);
    const text = Boolean(type.flags & ts.TypeFlags.StringLike)
      || type.isUnion() && type.types.every(part => part.flags & ts.TypeFlags.StringLike);
    const plain = signatures.every(signature => signature.getParameters().length === 0);
    const Stream = stream.name.text === 'stdout' ? 'Stdout' : 'Stderr';
    const name = `__tsr${Stream}${text ? 'Text' : 'Bytes'}${plain ? '' : 'Error'}`;
    helper(name, `function ${name}(chunk: ${text ? 'string' : 'Uint8Array'}, callback: ${plain ? '() => void' : '(error: Error | null) => void'}): boolean {
  const written = process.${stream.name.text}.write(chunk);
  process.nextTick(() => callback(${plain ? '' : 'null'}));
  return written;
}`);
    override(node, () => `${name}(${textOf(chunk)}, ${textOf(callback)})`);
  })(file);
}
