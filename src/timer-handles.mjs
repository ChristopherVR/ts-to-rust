// Node.js's `setTimeout`, `setInterval` and `setImmediate` return objects (`Timeout`,
// `Immediate`); compiled code holds the number the object converts to. Declarations typed with
// those classes are that number, and printing one, which Node.js does as the object (or as an
// id of its own), is refused.
import ts from 'typescript';

const K = ts.SyntaxKind;
const HANDLES = new Set(['Timeout', 'Immediate', 'NodeTimeoutHandle', 'NodeImmediateHandle']);
const fromNode = declaration => {
  const file = declaration.getSourceFile();
  return file.isDeclarationFile && /[\\/](@types[\\/]node[\\/].*|host-node\.d\.ts)$/u.test(file.fileName);
};

/** Whether a checked type is one of Node.js's timer handles. */
export function isTimerType(type) {
  const symbol = type.aliasSymbol ?? type.symbol;
  return Boolean(symbol && HANDLES.has(symbol.name) && symbol.declarations?.every(fromNode));
}

/** Refuses the places that would print a timer handle, or a value holding one. */
export function refusePrintedTimers({ modules, checker, timerHandle, fail }) {
  const holds = new Map();
  const holdsTimer = type => {
    if (isTimerType(type)) return true;
    const known = holds.get(type);
    if (known !== undefined) return known;
    holds.set(type, false);
    let found = false;
    if (type.isUnionOrIntersection()) found = type.types.some(holdsTimer);
    else if (type.flags & ts.TypeFlags.Object) {
      found = checker.getTypeArguments(type).some(holdsTimer)
        // Library objects print none of their declared members.
        || !type.symbol?.declarations?.some(declaration => declaration.getSourceFile().isDeclarationFile)
        && checker.getPropertiesOfType(type).some(property => !(property.flags & ts.SymbolFlags.Method)
          && holdsTimer(checker.getTypeOfSymbol(property)));
    }
    holds.set(type, found);
    return found;
  };
  const check = node => {
    const value = ts.isSpreadElement(node) ? node.expression : node;
    if (timerHandle(value) || holdsTimer(checker.getTypeAtLocation(value))) {
      fail(value, 'printing or converting a timer handle is unsupported: Node.js shows the Timeout object (or its own id), '
        + 'which compiled code holds as a number');
    }
  };
  const prints = callee => {
    if (ts.isIdentifier(callee)) return ['String', '__tsrUtilFormat', '__tsrUtilInspect'].includes(callee.text);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    return callee.expression.text === 'console' && !['count', 'countReset', 'time', 'timeEnd'].includes(callee.name.text)
      || callee.expression.text === 'JSON' && callee.name.text === 'stringify';
  };
  const visit = node => {
    if (ts.isTypeNode(node)) return;
    if (ts.isCallExpression(node) && prints(node.expression)) node.arguments.forEach(check);
    else if (ts.isTemplateExpression(node) && !ts.isTaggedTemplateExpression(node.parent)) {
      for (const span of node.templateSpans) check(span.expression);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
      const text = side => checker.getTypeAtLocation(side).flags & ts.TypeFlags.StringLike;
      if (text(node.left)) check(node.right);
      if (text(node.right)) check(node.left);
    }
    ts.forEachChild(node, visit);
  };
  for (const module of modules) if (!module.isDeclarationFile) visit(module);
}
