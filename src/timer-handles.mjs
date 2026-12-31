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

/**
 * Refuses the places that would print a timer handle, or a value holding one, and those that
 * give one to code that cannot know it is one (an `unknown` or generic parameter), where
 * `typeof` and printing would show the number.
 */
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
  const F = ts.TypeFlags;
  const parts = type => type.isUnionOrIntersection() ? type.types : [type];
  const opaque = type => parts(type).some(part => part.flags & (F.Any | F.Unknown | F.NonPrimitive));
  // A type parameter of the program itself: its body may show the value.
  const ownParameter = type => parts(type).some(part => part.flags & F.TypeParameter && !part.isThisType
    && part.symbol?.declarations?.some(declaration => !declaration.getSourceFile().isDeclarationFile));
  const isTimer = node => timerHandle(node) || isTimerType(checker.getNonNullableType(checker.getTypeAtLocation(node)));
  // The type of the place `node` is written to, as declared (`T` of `show<T>(value: T)`).
  const placeOf = node => {
    const { parent } = node;
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)) {
      const declaration = checker.getResolvedSignature(parent)?.declaration;
      const parameters = declaration?.parameters ?? [];
      const parameter = parameters[Math.min(parent.arguments.indexOf(node), parameters.length - 1)];
      if (declaration && !declaration.getSourceFile().isDeclarationFile && parameter?.type) return checker.getTypeFromTypeNode(parameter.type);
    }
    return checker.getContextualType(node);
  };
  const cleared = node => {
    let { parent } = node;
    while (ts.isAsExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) parent = parent.parent;
    return ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
      && ['clearTimeout', 'clearInterval', 'clearImmediate'].includes(parent.expression.text);
  };
  const checkPlace = node => {
    if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)
        || ts.isNonNullExpression(node)) || ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
        || ts.isExpressionStatement(node.parent)) return;
    if (!isTimer(node)) return;
    const place = placeOf(node);
    if (place && (opaque(place) || ownParameter(place)) && !cleared(node)) {
      fail(node, 'a timer handle given to code that does not know its type is unsupported: Node.js has a Timeout object there, '
        + 'which compiled code holds as a number');
    }
  };
  // Variables and fields of no known type given a timer object where it is made (src/timer-objects.mjs).
  // (Any other value holding one stops the program where it is printed.)
  const given = new Set();
  const note = (target, value) => {
    while (value && (ts.isParenthesizedExpression(value) || ts.isAsExpression(value))) value = value.expression;
    if (value && ts.isNewExpression(value) && ts.isIdentifier(value.expression) && /^__Tsr(?:Timeout|Immediate)$/u.test(value.expression.text)) {
      given.add(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(target) ? target.name : target));
    }
  };
  const collect = node => {
    if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) note(node.name, node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken) note(node.left, node.right);
    ts.forEachChild(node, collect);
  };
  modules = [...modules].filter(module => !module.isDeclarationFile);
  if (modules.some(module => /[\\/]__tsr_timers\.ts$/u.test(module.fileName))) modules.forEach(collect);
  const named = node => (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))
    && given.has(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node));
  const check = node => {
    const value = ts.isSpreadElement(node) ? node.expression : node;
    if (timerHandle(value) || named(value) || holdsTimer(checker.getTypeAtLocation(value))) {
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
    checkPlace(node);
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
  modules.forEach(visit);
}
