// `.then((value: any) => ...)` of a promise holding a record or an array.
//
// The callback reads the value as a dynamic one (src/dynamic.mjs), which is a copy: the
// compiled record stays where the promise keeps it. JavaScript shares the object, so the copy is
// exact in two cases only:
//   1. nothing else can refer to the object: the promise is the direct result of code that makes
//      a new object each time (`fresh`): a literal, a local that only the function making it
//      uses (`confined`), or a new array. The callback may then do anything with it.
//   2. the callback only reads primitives out of it, also through locals, loops and the array
//      methods that change nothing, before anything could have changed the object (`readProblem`).
// Everything else fails at conversion. A property the type does not declare is `undefined` only
// for a fresh object: elsewhere a wider object may have been given for the declared type.
import ts from 'typescript';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const PRIMITIVE = F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Undefined | F.Null | F.Void | F.Never;
const ITERATIONS = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'some']);
// Methods of an array that only read it. With elements that are objects only those giving the
// callback an element, and none returning one.
const ARRAY_READS = new Set(['at', 'includes', 'indexOf', 'join', 'lastIndexOf', 'slice']);
const ARRAY_CALLBACKS = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'forEach', 'map', 'some']);
const RETURNS_ELEMENTS = new Set(['filter', 'find', 'findLast']);
const CONVERSIONS = new Set(['String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite']);

export function createAnyCallbacks({ checker, builtin, isPromiseType, classMembers }) {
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
  const inlineFunction = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
  const isArrayTest = node => ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 'isArray' && ts.isIdentifier(node.expression.expression)
    && node.expression.expression.text === 'Array' && builtin(node.expression.expression);
  const isUndefined = node => ts.isIdentifier(node) && node.text === 'undefined';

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
      return Boolean(element) && node.elements.every(item => {
        if (!ts.isSpreadElement(item)) return !ts.isOmittedExpression(item) && fresh(item, element, seen);
        const copied = elementOf(checker.getTypeAtLocation(item.expression));
        return Boolean(copied) && primitive(copied);
      });
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(property => {
        // A copy of an object of exactly the declared properties adds no other.
        if (ts.isSpreadAssignment(property)) return fresh(property.expression, type, seen);
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)
            || !ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) return false;
        const declared = checker.getPropertyOfType(target, property.name.text);
        if (!declared) return false;
        const wanted = checker.getTypeOfSymbol(declared);
        return ts.isPropertyAssignment(property) ? fresh(property.initializer, wanted, seen)
          : primitive(checker.getTypeAtLocation(property.name));
      });
    }
    if (ts.isIdentifier(node)) return confined(node, type, seen);
    if (ts.isNewExpression(node)) return settlesFresh(node, type, seen);
    if (!ts.isCallExpression(node) || node.questionDotToken) return false;
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      if (callee.questionDotToken) return false;
      if (callee.name.text === 'resolve' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Promise'
          && builtin(callee.expression)) return node.arguments.length === 1 && fresh(node.arguments[0], type, seen);
      const method = callee.name.text;
      const receiver = checker.getTypeAtLocation(callee.expression);
      if (isPromiseType(receiver)) {
        // A value the handlers do not replace is passed on.
        const handler = index => node.arguments[index] && !isUndefined(node.arguments[index])
          && node.arguments[index].kind !== K.NullKeyword ? bare(node.arguments[index]) : undefined;
        const passed = () => fresh(callee.expression, type, seen);
        if (method === 'finally') return passed();
        if (method !== 'then' && method !== 'catch') return false;
        const [fulfilled, rejected] = method === 'then' ? [handler(0), handler(1)] : [undefined, handler(0)];
        return (fulfilled ? returnsFresh(fulfilled, type, seen) : passed()) && (!rejected || returnsFresh(rejected, type, seen));
      }
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (checker.isArrayType(receiver)) {
        // `rows.map(row => ({ ... }))`, and the copies `slice` and `filter` make of primitives.
        const element = elementOf(target);
        if (!element || !declaration?.getSourceFile().isDeclarationFile) return false;
        if (method === 'map') return node.arguments.length === 1 && returnsFresh(bare(node.arguments[0]), element, seen);
        return (method === 'slice' || method === 'filter') && primitive(elementOf(receiver));
      }
      // A method of a class of the program, whatever subclass the instance is of.
      if (!declaration || !ts.isMethodDeclaration(declaration) || !ts.isClassLike(declaration.parent)) return false;
      const members = classMembers(method);
      return members.length > 0 && members.every(member => ts.isMethodDeclaration(member) && returnsFresh(member, type, seen));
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

  // Whether the new promise `node` is only ever resolved with a new object: its executor uses
  // `resolve` in calls only (`resolve({ a: 1 })`, also from a timer).
  function settlesFresh(node, type, seen) {
    const executor = node.arguments?.length === 1 && ts.isIdentifier(node.expression) && node.expression.text === 'Promise'
      && builtin(node.expression) && bare(node.arguments[0]);
    if (!executor || !inlineFunction(executor) || !executor.parameters.length || !ts.isIdentifier(executor.parameters[0].name)) return false;
    const resolve = checker.getSymbolAtLocation(executor.parameters[0].name);
    let all = true;
    (function scan(part) {
      if (ts.isIdentifier(part) && (part.text === 'arguments' || named(part) === resolve)) {
        const call = part.parent;
        if (!ts.isCallExpression(call) || call.expression !== part
            || !call.arguments.every(arg => !ts.isSpreadElement(arg) && fresh(arg, type, seen))) all = false;
      }
      if (all) ts.forEachChild(part, scan);
    })(executor.body);
    return all;
  }

  // The variable an identifier names, also in `{ name }`.
  function named(node) {
    return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
  }

  // Whether the returned `node` names a local `const` holding a new object that nothing else
  // gets: `const rows: Row[] = []; rows.push({ id: 1 }); return rows;`. Its function may read
  // primitives out of it and push primitives and new objects; other functions may not use it,
  // and one `return` may name it once. (A record whose properties are set is a shared one,
  // which cannot become a dynamic value.)
  function confined(node, type, seen) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer || !ts.isIdentifier(declaration.name)
        || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent)) return false;
    const functionOf = part => ts.findAncestor(part, ts.isFunctionLike);
    const owner = functionOf(declaration);
    if (!owner?.body) return false;
    // The `return` statement whose value `use` is, or is an arm, a property or an element of.
    const returnOf = use => {
      let at = use;
      while (wraps(at.parent) || ts.isConditionalExpression(at.parent) && at.parent.condition !== at || ts.isAwaitExpression(at.parent)
          || ts.isPropertyAssignment(at.parent) || ts.isObjectLiteralExpression(at.parent) || ts.isArrayLiteralExpression(at.parent)) at = at.parent;
      return ts.isReturnStatement(at.parent) ? at.parent : undefined;
    };
    if (!returnOf(node) || functionOf(node) !== owner || !fresh(declaration.initializer, type, seen)) return false;
    const declared = checker.getTypeAtLocation(declaration.name);
    const exact = declared === checker.getNonNullableType(type);
    const returned = new Set();
    const allowed = use => {
      if (functionOf(use) !== owner) return false;
      const leaving = returnOf(use);
      if (leaving) {
        if (returned.has(leaving)) return false;
        returned.add(leaving);
        return true;
      }
      const path = chain(use, declared);
      if (path.problem || path.node === use && !path.read) return false;
      if (path.read) {
        const method = path.read.expression.name.text;
        const element = elementOf(path.type);
        return method === 'push' ? exact && path.read.arguments.every(arg => !ts.isSpreadElement(arg) && fresh(arg, element, seen))
          : ARRAY_READS.has(method) && primitive(element);
      }
      return primitive(path.type) && !ts.isDeleteExpression(path.node.parent) && !ts.isAssignmentTarget(path.node);
    };
    let all = true;
    (function scan(part) {
      if (!all) return;
      if (ts.isIdentifier(part) && part !== declaration.name && named(part) === symbol
          && (ts.isShorthandPropertyAssignment(part.parent) || !allowed(part))) all = false;
      ts.forEachChild(part, scan);
    })(owner.body);
    return all;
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
        const call = ts.isPropertyAccessExpression(parent) && !parent.questionDotToken && parent.parent;
        if (call && ts.isCallExpression(call) && call.expression === parent && !call.questionDotToken
            && (key === 'push' || ARRAY_READS.has(key) || ARRAY_CALLBACKS.has(key))) return { node, type: holder, read: call };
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
    const chains = [];
    const interfering = [];
    const roots = new Set();
    // Locals of the callback that hold a primitive read from the value.
    const primitives = new Set();
    // Calls and loops that read an array of the value and nothing else. They read while they
    // run: code in them must not change the array.
    const reading = new Set();
    let problem;
    const STORES = 'passes on, stores, compares or returns an object of it';

    // `name` holds (a part of) the value: its uses are the value's if that is an object.
    const follow = (name, held) => {
      if (primitive(held)) primitives.add(checker.getSymbolAtLocation(name));
      else references(name, held);
    };
    const plainName = node => ts.isIdentifier(node.name) && !node.initializer && !node.dotDotDotToken;
    // Why `call`, a method of an array of the value, does more than read it, or undefined.
    function arrayProblem(call, array) {
      const method = call.expression.name.text;
      const element = elementOf(array);
      if (method === 'push') return 'changes it';
      if (!primitive(element) && (ARRAY_READS.has(method) || RETURNS_ELEMENTS.has(method))) return STORES;
      reading.add(call);
      if (ARRAY_READS.has(method)) return undefined;
      const callback = call.arguments.length === 1 && bare(call.arguments[0]);
      if (!callback || !ts.isArrowFunction(callback) || callback.parameters.length > 2 || !callback.parameters.every(plainName)) {
        return 'gives an array of it to a function other than an inline arrow of an element and its index';
      }
      const [item, index] = callback.parameters;
      if (item) follow(item.name, element);
      if (index) primitives.add(checker.getSymbolAtLocation(index.name));
      return undefined;
    }
    // Why the use `path` of an object or primitive of the value does more than read it.
    function useProblem(path) {
      const { parent } = path.node;
      if (ts.isAssignmentTarget(path.node) || ts.isDeleteExpression(parent)) return 'changes it';
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const) {
        follow(parent.name, path.type);
        return undefined;
      }
      if (primitive(path.type) || isArrayTest(parent)) return undefined;
      const empty = node => isUndefined(bare(node)) || bare(node).kind === K.NullKeyword;
      const operator = ts.isBinaryExpression(parent) ? parent.operatorToken.kind : undefined;
      if (ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
          || ts.isConditionalExpression(parent) && parent.condition === path.node || ts.isIfStatement(parent)
          // (The value of `a && b` is `a` only where `a` is null or undefined.)
          || operator === K.AmpersandAmpersandToken && parent.left === path.node
          || [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(operator)
            && empty(parent.left === path.node ? parent.right : parent.left)) return undefined;
      const element = elementOf(checker.getNonNullableType(path.type));
      if (element && ts.isForOfStatement(parent) && parent.expression === path.node && !parent.awaitModifier
          && ts.isVariableDeclarationList(parent.initializer) && parent.initializer.flags & ts.NodeFlags.Const
          && ts.isIdentifier(parent.initializer.declarations[0].name)) {
        reading.add(parent);
        follow(parent.initializer.declarations[0].name, element);
        return undefined;
      }
      return STORES;
    }
    // Every use of the variable declared at `name`, which holds a value of type `held`.
    function references(name, held) {
      const symbol = checker.getSymbolAtLocation(name);
      (function scan(node) {
        if (problem) return;
        if (ts.isIdentifier(node) && node !== name && named(node) === symbol) {
          roots.add(node);
          const path = chain(node, held);
          chains.push(path.node);
          const found = path.problem ?? (path.read ? arrayProblem(path.read, path.type) : useProblem(path));
          problem ??= found;
        }
        ts.forEachChild(node, scan);
      })(fn.body);
    }
    references(param.name, type);
    if (problem) return problem;

    // Whether the result of `call`, an array method of the value, holds primitives only.
    function plainResult(call) {
      const method = call.expression.name.text;
      if (method !== 'map') return method !== 'forEach';
      const signature = checker.getSignatureFromDeclaration(bare(call.arguments[0]));
      return Boolean(signature) && primitive(checker.getReturnTypeOfSignature(signature));
    }
    // An operand whose conversion to a primitive runs no code of the program.
    function harmless(node) {
      node = bare(node);
      if (primitive(checker.getTypeAtLocation(node))) return true;
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && reading.has(bare(node.expression))) return true;
      if (ts.isCallExpression(node) && reading.has(node)) return plainResult(node);
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && reading.has(bare(node.expression.expression))) return harmlessCall(node);
      if (ts.isConditionalExpression(node)) return harmless(node.whenTrue) && harmless(node.whenFalse);
      if (ts.isBinaryExpression(node) && !ts.isAssignmentOperator(node.operatorToken.kind)) return harmless(node.left) && harmless(node.right);
      if (ts.isIdentifier(node) && primitives.has(checker.getSymbolAtLocation(node))) return true;
      while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = bare(node.expression);
      return roots.has(node);
    }
    const listType = node => {
      const at = checker.getTypeAtLocation(node);
      return checker.isArrayType(at) || checker.isTupleType(at) || primitive(at);
    };
    const iterates = node => reading.has(node) || ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ITERATIONS.has(node.expression.name.text) && checker.isArrayType(checker.getTypeAtLocation(node.expression.expression))
      && inlineFunction(bare(node.arguments[0] ?? node));
    function harmlessCall(node) {
      const callee = node.expression;
      if (iterates(node)) return true;
      if (!node.arguments.every(harmless)) return false;
      if (isArrayTest(node)) return true;
      if (ts.isIdentifier(callee)) return CONVERSIONS.has(callee.text) && builtin(callee);
      if (!ts.isPropertyAccessExpression(callee)) return false;
      const object = bare(callee.expression);
      if (ts.isCallExpression(object) && reading.has(object)) return plainResult(object) && (ARRAY_READS.has(callee.name.text) || callee.name.text === 'toString');
      return ts.isIdentifier(object) && ['Math', 'console', 'JSON', 'Number'].includes(object.text) && builtin(object) || harmless(object);
    }
    // Operations that could run code of the program, or change an object it shares.
    function interferes(node) {
      if (reading.has(node)) return false;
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

    for (const node of reading) {
      if (interfering.some(op => node.pos <= op.pos && op.end <= node.end)) return 'runs code that could change it while it reads an array of it';
    }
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
        if (!inlineFunction(at) || !iterates(call) || call.arguments[0] !== at) return 'reads it in a function that could run later';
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
