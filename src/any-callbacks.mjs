// `.then((value: any) => ...)` of a promise holding a record or an array.
//
// The callback reads the value as a dynamic one (src/dynamic.mjs), which is a copy: the
// compiled record stays where the promise keeps it. JavaScript shares the object, so the copy is
// exact in two cases only:
//   1. nothing else can refer to the object: the promise is the direct result of code that makes
//      a new object literal each time (`fresh`). The callback may then do anything with it.
//   2. the callback only reads primitives out of it, before anything could have changed the
//      object (`readProblem`).
// Everything else fails at conversion. A property the type does not declare is `undefined` only
// for a fresh object: elsewhere a wider object may have been given for the declared type.
import ts from 'typescript';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const PRIMITIVE = F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Undefined | F.Null | F.Void | F.Never;
const ITERATIONS = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'some']);
const CONVERSIONS = new Set(['String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite']);

export function createAnyCallbacks({ checker, builtin, isPromiseType }) {
  function bare(node) {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
        || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    return node;
  }
  const wraps = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node);
  const primitive = type => (type.isUnion() ? type.types : [type]).every(part => part.flags & PRIMITIVE);
  const elementOf = type => checker.isArrayType(type) || checker.isTupleType(type) ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : undefined;
  const awaited = type => checker.getAwaitedType(type) ?? type;

  // Whether `node` makes a new object of exactly the properties `type` declares (or a primitive,
  // or a promise of either) on every evaluation.
  function fresh(node, type, seen = new Set()) {
    node = bare(node);
    const own = checker.getTypeAtLocation(node);
    if (primitive(own)) return true;
    if (ts.isConditionalExpression(node)) return fresh(node.whenTrue, type, seen) && fresh(node.whenFalse, type, seen);
    if (ts.isAwaitExpression(node)) return fresh(node.expression, type, seen);
    const target = checker.getNonNullableType(type);
    if (ts.isArrayLiteralExpression(node)) {
      const element = elementOf(target);
      return Boolean(element) && node.elements.every(item => !ts.isSpreadElement(item) && !ts.isOmittedExpression(item) && fresh(item, element, seen));
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(property => {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)
            || !ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) return false;
        const declared = checker.getPropertyOfType(target, property.name.text);
        if (!declared) return false;
        const wanted = checker.getTypeOfSymbol(declared);
        return ts.isPropertyAssignment(property) ? fresh(property.initializer, wanted, seen)
          : primitive(checker.getTypeAtLocation(property.name));
      });
    }
    if (!ts.isCallExpression(node) || node.questionDotToken) return false;
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      if (callee.name.text === 'resolve' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Promise'
          && builtin(callee.expression)) return node.arguments.length === 1 && fresh(node.arguments[0], type, seen);
      return callee.name.text === 'then' && node.arguments.length === 1 && isPromiseType(checker.getTypeAtLocation(callee.expression))
        && returnsFresh(bare(node.arguments[0]), type, seen);
    }
    if (!ts.isIdentifier(callee)) return false;
    let symbol = checker.getSymbolAtLocation(callee);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || declaration.getSourceFile().isDeclarationFile) return false;
    if (ts.isVariableDeclaration(declaration)) {
      return Boolean(declaration.initializer && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
        && returnsFresh(bare(declaration.initializer), type, seen);
    }
    const body = symbol.declarations.filter(part => ts.isFunctionDeclaration(part) && part.body);
    return body.length === 1 && returnsFresh(body[0], type, seen);
  }

  function returnsFresh(fn, type, seen) {
    if (!ts.isFunctionLike(fn) || !fn.body || fn.asteriskToken || seen.has(fn)) return false;
    seen = new Set(seen).add(fn);
    if (!ts.isBlock(fn.body)) return fresh(fn.body, type, seen);
    let all = true;
    (function scan(node) {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression && !fresh(node.expression, type, seen)) all = false;
      ts.forEachChild(node, scan);
    })(fn.body);
    return all;
  }

  // The longest property path that starts at the reference `ref` to a value of type `type`, as
  // `{ node, type }`, or the reason its reads are not known to be reads of declared data.
  function chain(ref, type) {
    let node = ref;
    for (;;) {
      const parent = node.parent;
      if (wraps(parent)) {
        node = parent;
        continue;
      }
      const access = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
      if (!access) return { node, type };
      const key = ts.isPropertyAccessExpression(parent) ? parent.name.text
        : ts.isStringLiteralLike(bare(parent.argumentExpression)) ? bare(parent.argumentExpression).text : undefined;
      const holder = checker.getNonNullableType(type);
      if (primitive(holder)) {
        // A member of a string or number is no part of the object.
        return { node, type };
      }
      const element = elementOf(holder);
      if (element) {
        if (key === 'length') type = checker.getNumberType();
        else if (key === undefined && checker.getTypeAtLocation(parent.argumentExpression).flags & F.NumberLike) type = element;
        else return { node, problem: 'uses an array of the value in a way other than reading its elements and length' };
      } else {
        const property = key === undefined ? undefined : checker.getPropertyOfType(holder, key);
        if (!property) return { node, problem: key === undefined ? 'reads a computed property' : `reads ${key}, which the value's type does not declare` };
        type = checker.getTypeOfSymbol(property);
      }
      node = parent;
    }
  }

  // Why a copy made when the callback starts could differ from the shared object, or undefined.
  function readProblem(fn, param, type) {
    const symbol = checker.getSymbolAtLocation(param.name);
    const chains = [];
    const interfering = [];
    const roots = new Set();
    let problem;
    (function references(node) {
      if (problem) return;
      if (ts.isIdentifier(node) && node !== param.name) {
        const named = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (named === symbol) {
          const path = chain(node, type);
          const parent = path.node.parent;
          const test = ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
            || ts.isConditionalExpression(parent) && parent.condition === path.node || ts.isIfStatement(parent);
          if (path.problem) problem = path.problem;
          else if (ts.isAssignmentTarget(path.node) || ts.isDeleteExpression(parent)) problem = 'changes it';
          else if (!primitive(path.type) && !test) problem = 'passes on, stores, compares or returns an object of it';
          chains.push(path.node);
          roots.add(node);
        }
      }
      ts.forEachChild(node, references);
    })(fn.body);
    if (problem) return problem;

    // An operand whose conversion to a primitive runs no code of the program.
    function harmless(node) {
      node = bare(node);
      if (primitive(checker.getTypeAtLocation(node))) return true;
      if (ts.isConditionalExpression(node)) return harmless(node.whenTrue) && harmless(node.whenFalse);
      if (ts.isBinaryExpression(node) && !ts.isAssignmentOperator(node.operatorToken.kind)) return harmless(node.left) && harmless(node.right);
      while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = bare(node.expression);
      return roots.has(node);
    }
    const listType = node => {
      const at = checker.getTypeAtLocation(node);
      return checker.isArrayType(at) || checker.isTupleType(at) || primitive(at);
    };
    const inline = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    const iterates = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ITERATIONS.has(node.expression.name.text) && checker.isArrayType(checker.getTypeAtLocation(node.expression.expression))
      && inline(bare(node.arguments[0] ?? node));
    function harmlessCall(node) {
      const callee = node.expression;
      if (iterates(node)) return true;
      if (!node.arguments.every(harmless)) return false;
      if (ts.isIdentifier(callee)) return CONVERSIONS.has(callee.text) && builtin(callee);
      if (!ts.isPropertyAccessExpression(callee)) return false;
      const object = bare(callee.expression);
      return ts.isIdentifier(object) && ['Math', 'console', 'JSON', 'Number'].includes(object.text) && builtin(object) || harmless(object);
    }
    // Operations that could run code of the program, or change an object it shares.
    function interferes(node) {
      if (ts.isCallExpression(node)) return !harmlessCall(node);
      if (ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isAwaitExpression(node) || ts.isClassLike(node)
          || ts.isDeleteExpression(node) || ts.isObjectBindingPattern(node) || ts.isSpreadAssignment(node)) return true;
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        if (ts.isAssignmentTarget(node)) return true;
        if (ts.isElementAccessExpression(node) && !harmless(node.argumentExpression)) return true;
        return Boolean(checker.getSymbolAtLocation(node)?.flags & ts.SymbolFlags.Accessor);
      }
      if (ts.isArrayBindingPattern(node)) return !listType(node);
      if (ts.isSpreadElement(node) || ts.isForOfStatement(node)) return Boolean(node.awaitModifier) || !listType(node.expression);
      if (ts.isTemplateSpan(node)) return !harmless(node.expression);
      if (ts.isPrefixUnaryExpression(node)) return node.operator !== K.ExclamationToken && !harmless(node.operand);
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === K.EqualsToken) return !ts.isIdentifier(bare(node.left));
        const compares = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.AmpersandAmpersandToken, K.BarBarToken,
          K.QuestionQuestionToken, K.CommaToken];
        return !compares.includes(operator) && !(harmless(node.left) && harmless(node.right));
      }
      return false;
    }
    (function operations(node) {
      if (interferes(node)) {
        // A write happens where the whole assignment ends.
        let op = node;
        if (ts.isAssignmentTarget(node)) while (!ts.isStatement(op.parent) && op.parent !== fn) op = op.parent;
        interfering.push(op);
      }
      // `using` runs code where its block ends, after everything in the block.
      if (ts.isVariableDeclarationList(node) && node.flags & ts.NodeFlags.Using) interfering.push(node.parent.parent);
      ts.forEachChild(node, operations);
    })(fn.body);

    // Loops and callbacks run again: an operation after the read in the text can run before it.
    const repeated = node => {
      const found = new Set();
      for (let at = node; at !== fn; at = at.parent) if (ts.isIterationStatement(at, false) || ts.isFunctionLike(at)) found.add(at);
      return found;
    };
    for (const path of chains) {
      const around = repeated(path);
      for (const at of around) {
        if (!ts.isFunctionLike(at)) continue;
        const call = at.parent;
        if (!inline(at) || !iterates(call) || call.arguments[0] !== at) return 'reads it in a function that could run later';
      }
      for (const op of interfering) {
        const contains = op.pos <= path.pos && path.end <= op.end;
        if (!contains && op.end <= path.end || [...repeated(op)].some(at => around.has(at))) {
          return 'reads it after running code that could have changed it';
        }
      }
    }
    return undefined;
  }

  // The type of the value the callback `fn` of `promise.then(fn)` gets, or undefined elsewhere.
  function receivedType(fn) {
    let node = fn;
    while (wraps(node.parent)) node = node.parent;
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== node || !ts.isPropertyAccessExpression(call.expression)
        || call.expression.name.text !== 'then') return undefined;
    const receiver = call.expression.expression;
    return { receiver, type: awaited(checker.getTypeAtLocation(receiver)) };
  }

  // Why the parameter `param: any` of `fn` cannot hold a copy of the object, or undefined.
  function copyProblem(fn, param, { receiver, type }) {
    let hidden = false;
    if (!ts.isArrowFunction(fn)) {
      (function scan(node) {
        if (ts.isIdentifier(node) && node.text === 'arguments') hidden = true;
        ts.forEachChild(node, scan);
      })(fn.body);
    }
    if (hidden) return 'uses arguments';
    return fresh(receiver, type) ? undefined : readProblem(fn, param, type);
  }

  return { receivedType, copyProblem };
}
