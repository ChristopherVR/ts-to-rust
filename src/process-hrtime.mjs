// `process.hrtime()` and `process.hrtime(previous)`: the seconds and nanoseconds of
// process.hrtime.bigint(), or their difference from an earlier reading.
import ts from 'typescript';

const HELPER = `function __tsrHrtime(previous?: [number, number]): [number, number] {
  const now = process.hrtime.bigint();
  const seconds = Number(now / 1000000000n);
  const nanos = Number(now % 1000000000n);
  if (previous === undefined) return [seconds, nanos];
  const difference = seconds - previous[0];
  const rest = nanos - previous[1];
  return rest < 0 ? [difference - 1, rest + 1000000000] : [difference, rest];
}`;

export function lowerHrtime({ checker, file, fail, override, textOf, helper }) {
  const isProcess = node => {
    if (!ts.isIdentifier(node) || node.text !== 'process') return false;
    const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
    return Boolean(declaration && /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u.test(declaration.getSourceFile().fileName));
  };
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'hrtime' || !isProcess(node.expression.expression)) return;
    if (node.questionDotToken || node.expression.questionDotToken || node.arguments.length > 1
        || node.arguments.some(ts.isSpreadElement)) {
      fail(node, 'process.hrtime takes an optional earlier reading');
    }
    helper('__tsrHrtime', HELPER);
    override(node, () => `__tsrHrtime(${node.arguments.map(textOf).join('')})`);
  })(file);
}
