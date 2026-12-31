import ts from 'typescript';

const K = ts.SyntaxKind;
const METHODS = new Set(['map', 'filter', 'forEach', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'reduce', 'reduceRight', 'flatMap', 'sort', 'toSorted']);

// A callback that is a function value an expression computes (`xs.map(options.format)`,
// `xs.filter(matching(2))`, `[...xs].sort(orders[key])`). JavaScript evaluates the receiver,
// then the argument, once, and calls that function for each element: the value is bound
// before the method's loop, and the callback calls it.
export function createHeldCallbacks({ checker, expression, funcOf, chainValues, stripParens, nextName }) {
  // The argument nodes holding a bound function value, and the calls being lowered.
  const held = new Map();
  const active = new Set();

  const bare = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
        || ts.isSatisfiesExpression?.(node)) node = node.expression;
    return node;
  };

  // Whether evaluating the expression could run code.
  function effects(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node)
        || ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node)) return true;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) return true;
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && [K.PlusPlusToken, K.MinusMinusToken].includes(node.operator)) return true;
    if (ts.isFunctionLike(node)) return false;
    if (ts.isPropertyAccessExpression(node)
        && checker.getSymbolAtLocation(node.name)?.declarations?.some(ts.isGetAccessorDeclaration)) return true;
    return Boolean(ts.forEachChild(node, child => effects(child) || undefined));
  }

  // An expression that reads a function value the program holds or makes: not a method (which
  // would lose its object) and not a built-in function.
  function valueExpression(node) {
    node = bare(node);
    if (ts.isConditionalExpression(node)) {
      return [node.whenTrue, node.whenFalse].every(branch => ts.isIdentifier(bare(branch)) || valueExpression(branch));
    }
    if (ts.isCallExpression(node)) {
      return !(ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind');
    }
    if (ts.isElementAccessExpression(node)) return true;
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
    const declarations = checker.getSymbolAtLocation(node.name)?.declarations;
    // (An entry of a dictionary: `orders.up` of a `Record<string, F>`.)
    if (!declarations) return checker.getIndexInfosOfType(checker.getNonNullableType(checker.getTypeAtLocation(node.expression))).length > 0;
    return declarations.length > 0 && declarations.every(declaration => !declaration.getSourceFile().isDeclarationFile
      && (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)
        || ts.isPropertyAssignment(declaration) || ts.isShorthandPropertyAssignment(declaration)
        || ts.isParameterPropertyDeclaration(declaration, declaration.parent)));
  }

  // Whether the receiver is still the same array after evaluating an argument that runs code:
  // a `const`, or a new array (which is bound first).
  const stable = node => ts.isIdentifier(node)
    ? Boolean(checker.getSymbolAtLocation(node)?.valueDeclaration?.parent?.flags & ts.NodeFlags.Const)
    : ts.isCallExpression(node) || ts.isArrayLiteralExpression(node);

  // Binds the function value of a callback call, then runs `lower` with it: its result and the
  // bindings it needs. Undefined when the call's callback is not such a value.
  function binding(node, locals, lower) {
    const target = node.expression;
    if (active.has(node) || !ts.isPropertyAccessExpression(target) || target.questionDotToken || node.questionDotToken
        || !METHODS.has(target.name.text) || !node.arguments.length) return undefined;
    const argument = node.arguments[0];
    if (!valueExpression(argument)) return undefined;
    const receiverType = checker.getNonNullableType(checker.getTypeAtLocation(target.expression));
    if (!checker.isArrayType(receiverType) && !checker.isTupleType(receiverType)) return undefined;
    const signature = checker.getTypeAtLocation(argument).getCallSignatures()[0];
    if (!signature || signature.parameters.some(parameter => parameter.valueDeclaration?.dotDotDotToken)) return undefined;
    const receiver = stripParens(target.expression);
    if (effects(argument) && !stable(receiver)) return undefined;
    // A receiver that runs code is evaluated before the argument.
    const first = effects(receiver);
    const bindings = [];
    active.add(node);
    try {
      if (first) {
        const value = expression(target.expression, locals);
        const name = '__tsr_receiver' + nextName();
        bindings.push({ name, type: value.type, value: value.ir });
        chainValues.set(target.expression, { type: value.type, ir: { kind: 'variable', name } });
      }
      const value = expression(argument, locals);
      if (!funcOf(value.type)) return undefined;
      const name = '__tsr_held' + nextName();
      bindings.push({ name, type: value.type, value: value.ir });
      held.set(argument, { type: value.type, name });
      return { result: lower(), bindings };
    } finally {
      active.delete(node);
      held.delete(argument);
      chainValues.delete(target.expression);
    }
  }

  function call(node, locals) {
    const made = binding(node, locals, () => expression(node, locals));
    // (A `forEach` here is not a statement: left to fail.)
    return made && made.result.ir.kind !== 'foreach' ? { type: made.result.type, ir: made.bindings.reduceRight(
      (then, { name, value }) => ({ kind: 'bind', name, value, then }), made.result.ir) } : undefined;
  }

  // The call as a statement (`rows.forEach(options.print);`, `items.sort(orders[key]);`),
  // lowered by `lower`.
  function statement(node, locals, lower) {
    const made = binding(node, locals, lower);
    if (!made?.result) return undefined;
    const { statements, ir } = made.result;
    return [...made.bindings.map(({ name, type, value }) => ({ kind: 'let', name, type, mutable: false, value })),
      ...statements ?? [ir.kind === 'foreach' ? ir : { kind: 'expr', value: ir }]];
  }

  return { call, statement, local: node => held.get(node) };
}
