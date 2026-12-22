// `object.method.bind(object, ...)` and `fn.bind(null, ...)`, and a method that does not use
// `this` kept in a `const` that is only called: written as an arrow function calling the method
// on its object (`(a) => object.method(a)`), which src/method-values.mjs applies with its own
// rewrites. Each `bind` makes a new function, as each arrow does, so the two cannot be told
// apart but by the bound function's `name`, which stays unsupported.
import ts from 'typescript';

const K = ts.SyntaxKind;

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

const climb = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};

// A value every read of gives the same: a literal, or a stable binding (`context.stable`), or a
// `readonly` property of one.
function steady(context, node) {
  node = strip(node);
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === K.TrueKeyword
      || node.kind === K.FalseKeyword || node.kind === K.NullKeyword
      || ts.isIdentifier(node) && node.text === 'undefined') return true;
  if (context.stable(node)) return true;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  const declarations = context.checker.getSymbolAtLocation(node.name)?.declarations ?? [];
  return declarations.length > 0 && declarations.every(declaration =>
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly) && steady(context, node.expression);
}

// The method or function `target` names, with what `this` is in it, when the program declares it
// and nothing assigns it: `{ receiver, fn }`, `receiver` undefined for a plain function.
function declared(context, target) {
  const { checker } = context;
  const resolve = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const property = ts.isPropertyAccessExpression(target);
  if (!property && !ts.isIdentifier(target) || property && target.questionDotToken) return undefined;
  const symbol = resolve(checker.getSymbolAtLocation(property ? target.name : target));
  const declarations = symbol?.declarations ?? [];
  if (!declarations.length || context.assigned.has(symbol)
      || declarations.some(item => item.getSourceFile().isDeclarationFile)) return undefined;
  const arrow = declaration => {
    const value = declaration.initializer && strip(declaration.initializer);
    return value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? value : undefined;
  };
  if (!property) {
    if (declarations.every(ts.isFunctionDeclaration)) return { fn: declarations.find(item => item.body) };
    const [declaration] = declarations;
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)
        || declaration.getSourceFile() === target.getSourceFile() && target.pos < declaration.end) return undefined;
    const fn = arrow(declaration);
    return fn && { fn };
  }
  const receiver = strip(target.expression);
  if (receiver.kind === K.SuperKeyword) return undefined;
  if (declarations.every(item => ts.isMethodDeclaration(item))) {
    return { receiver, fn: declarations.find(item => item.body) };
  }
  const [declaration] = declarations;
  if (declarations.length !== 1 || !(ts.isPropertyDeclaration(declaration) || ts.isPropertyAssignment(declaration))) return undefined;
  const fn = arrow(declaration);
  return fn && { receiver, fn };
}

// The arrow function calling `target` with `bound` arguments before its own, or undefined.
function arrowCalling(context, node, target, fn, bound) {
  const { checker, file } = context;
  if (!fn?.body || fn.typeParameters?.length || fn.parameters.some(item => item.dotDotDotToken)) return undefined;
  const signatures = checker.getTypeAtLocation(target).getCallSignatures();
  if (signatures.length !== 1 || signatures[0].typeParameters?.length) return undefined;
  const parameters = signatures[0].parameters.filter(item => item.name !== 'this').slice(bound.length);
  const typed = [];
  const names = [];
  for (const parameter of parameters) {
    const declaration = parameter.valueDeclaration;
    if (!declaration) return undefined;
    const optional = Boolean(declaration.questionToken || declaration.initializer);
    let type = checker.getTypeOfSymbolAtLocation(parameter, node);
    if (optional) type = checker.getNonNullableType(type);
    const text = checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
    if (/\bimport\(|\bany\b/u.test(text)) return undefined;
    const name = context.fresh();
    names.push(name);
    typed.push(`${name}${optional ? '?' : ''}: ${text}`);
  }
  const args = [...bound.map(item => item.getText(file)), ...names];
  return `((${typed.join(', ')}) => ${target.getText(file)}(${args.join(', ')}))`;
}

// `target.bind(thisArg, ...bound)`.
function bindCall(context, node) {
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  const callee = strip(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'bind' || callee.questionDotToken) return false;
  const bind = context.checker.getSymbolAtLocation(callee.name);
  if (!bind?.declarations?.every(item => item.getSourceFile().isDeclarationFile)) return false;
  const target = strip(callee.expression);
  const found = declared(context, target);
  if (!found) return false;
  const [thisArg, ...bound] = node.arguments;
  if (!thisArg || bound.some(item => ts.isSpreadElement(item) || !steady(context, item))) return false;
  const { receiver, fn } = found;
  if (receiver) {
    // The method must be bound to the object it is read from (an arrow ignores `bind`).
    const same = strip(thisArg).getText(context.file) === receiver.getText(context.file);
    if (!steady(context, receiver) || !same && !(ts.isArrowFunction(fn) && steady(context, thisArg))) return false;
  } else {
    const empty = strip(thisArg).kind === K.NullKeyword || strip(thisArg).getText(context.file) === 'undefined';
    if (!(empty || steady(context, thisArg)) || !ts.isArrowFunction(fn) && context.usesThis(fn)) return false;
  }
  // Called where it is bound (`f.bind(x)()`): the call of `f` itself, on the same object.
  const use = climb(node);
  const called = !bound.length && ts.isCallExpression(use.parent) && use.parent.expression === use;
  const text = called ? target.getText(context.file) : arrowCalling(context, node, target, fn, bound);
  if (!text) return false;
  context.list.push({ start: node.getStart(context.file), end: node.end, text });
  return true;
}

// `const f = object.method;` of a method that does not use `this`, where `f` is only called.
function calledAlias(context, node) {
  if (!ts.isPropertyAccessExpression(node)) return false;
  const use = climb(node);
  const declaration = use.parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== use || declaration.type
      || !ts.isIdentifier(declaration.name) || !(declaration.parent.flags & ts.NodeFlags.Const)
      || ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) return false;
  const found = declared(context, node);
  if (!found?.receiver || !steady(context, found.receiver) || !found.fn) return false;
  if (!ts.isArrowFunction(found.fn) && (context.usesThis(found.fn) || context.overridden(found.fn))) return false;
  const symbol = context.checker.getSymbolAtLocation(declaration.name);
  let calls = 0;
  let other = false;
  (function visit(child) {
    if (ts.isIdentifier(child) && child !== declaration.name && child.text === declaration.name.text) {
      const value = ts.isShorthandPropertyAssignment(child.parent)
        ? context.checker.getShorthandAssignmentValueSymbol(child.parent) : context.checker.getSymbolAtLocation(child);
      if (value === symbol) {
        if (ts.isCallExpression(child.parent) && child.parent.expression === child) calls++;
        else other = true;
      }
    }
    ts.forEachChild(child, visit);
  })(context.file);
  if (other || !calls) return false;
  const text = arrowCalling(context, node, node, found.fn, []);
  if (!text) return false;
  context.list.push({ start: node.getStart(context.file), end: node.end, text });
  return true;
}

export const boundMethod = (context, node) => bindCall(context, node) || calledAlias(context, node);
