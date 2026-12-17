// Element writes that stay inside an array or at its end (see docs/language/arrays.md#holes).
//
// A dense array (`Vec<T>`) cannot hold a hole. In JavaScript a write at an index past the end
// (`a[i] = v` with `i > a.length`) leaves holes before it, and a write of an index that is not
// an array index (`a[-1] = v`) sets a plain property. `within` proves from the program text
// that an element write lands inside the array or just at its end, where the dense array
// replaces or appends the element exactly as JavaScript does. A write it cannot prove either
// makes its local an array with holes (src/holes.mjs) or fails at conversion: it never reaches
// the run-time panic of the dense write.
//
// A proof names an index `i` and an array `a` (a local, a parameter, or a property path such
// as `this.items`), and shows:
// - that `i` is `a.length` (an append), a literal no greater than the length a local is made
//   with, or an integer that a guard (`for (...; i < a.length; ...)`, `if (i < a.length)`, an
//   early exit `if (i >= a.length) return`, an `indexOf` result tested `>= 0`, the index of an
//   iteration callback or of `a.entries()`) keeps inside the array and that cannot be negative;
// - or that a loop appends: `for (let i = 0; ...; i++) { ...; out[i] = v; ... }` on a local
//   `out` made empty just before the loop, which nothing else in the loop changes;
// - and that nothing between the guard and the write can shorten the array: no `pop`, `shift`,
//   `splice`, length change or reassignment of it, no use of it that lets other code change it,
//   and, unless it is a local no other code can reach, no call of the program's own code.
import ts from 'typescript';

const K = ts.SyntaxKind;
// Array methods that never shorten their array (callbacks are checked as code of the region).
const KEEPS_LENGTH = new Set(['push', 'unshift', 'concat', 'slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at',
  'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'forEach', 'map', 'filter', 'reduce', 'reduceRight',
  'flatMap', 'flat', 'keys', 'values', 'entries', 'toString', 'toLocaleString', 'sort', 'reverse', 'fill', 'copyWithin',
  'toSorted', 'toReversed', 'toSpliced', 'with']);
// The methods that only read (no growth either), for the appending loop.
const READS_ONLY = new Set([...KEEPS_LENGTH].filter(name => !['push', 'unshift', 'sort', 'reverse', 'fill', 'copyWithin'].includes(name)));
// Iteration methods whose callback's second parameter is an index of the array (the fourth
// argument of `reduce`'s callback is its third parameter).
const INDEXED = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap']);
const SEARCHES = new Set(['indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex']);
const MATH_INTEGER = new Set(['floor', 'ceil', 'trunc', 'round']);
const LIBRARY_READS = new Set(['log', 'info', 'warn', 'error', 'debug', 'dir', 'table', 'stringify', 'from', 'isArray', 'String',
  'max', 'min', 'includes', 'indexOf', 'lastIndexOf', 'inspect', 'format', 'isDeepStrictEqual', 'structuredClone', 'is']);

export function createBounds({ checker, isLibrary, sourceFiles }) {
  const strip = node => {
    for (;;) {
      if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
        || ts.isSatisfiesExpression?.(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
      else return node;
    }
  };
  // The node a use stands as (past parentheses, `!` and type assertions).
  const outermost = node => {
    while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)
      || ts.isAsExpression(node.parent) || ts.isSatisfiesExpression?.(node.parent) || ts.isTypeAssertionExpression(node.parent))) node = node.parent;
    return node;
  };
  const symbolOf = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const isFunction = node => ts.isFunctionLike(node) && !ts.isFunctionTypeNode(node) && Boolean(node.body);
  const functionOf = node => {
    let at = node.parent;
    while (at && !isFunction(at) && !ts.isSourceFile(at) && !ts.isClassStaticBlockDeclaration(at)) at = at.parent;
    return at;
  };
  const contains = (outer, inner) => inner.pos >= outer.pos && inner.end <= outer.end && outer.getSourceFile?.() === inner.getSourceFile?.();

  // The reference a node names: a symbol, `this`, and property names after it.
  function pathOf(node) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      return symbol ? [symbol] : undefined;
    }
    if (node.kind === K.ThisKeyword) return ['this'];
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))) {
      const base = pathOf(node.expression);
      return base && [...base, node.name.text];
    }
    return undefined;
  }
  const samePath = (left, right) => Boolean(left && right) && left.length === right.length && left.every((part, i) => part === right[i]);
  const isPath = (node, path) => samePath(pathOf(node), path);
  const isLength = (node, path) => {
    node = strip(node);
    return ts.isPropertyAccessExpression(node) && node.name.text === 'length' && isPath(node.expression, path);
  };
  const literal = node => {
    node = strip(node);
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(strip(node.operand))) return -Number(strip(node.operand).text);
    return undefined;
  };
  const isInteger = value => value !== undefined && Number.isInteger(value);

  // The declaration of an identifier, when it is a variable or parameter of the program.
  const declarationOf = node => {
    node = strip(node);
    const symbol = ts.isIdentifier(node) && symbolOf(node);
    const declaration = symbol?.valueDeclaration;
    return declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) || ts.isBindingElement(declaration)) ? declaration : undefined;
  };
  // The `for...of` loop that declares a name as the index of `a.keys()` or `a.entries()`.
  const indexLoop = declaration => {
    let at = declaration;
    while (at && ts.isBindingElement(at)) at = at.parent.parent;
    const head = at && ts.isVariableDeclaration(at) && at.parent.parent;
    const found = head && ts.isForOfStatement(head) && !head.awaitModifier && iteratedIndex(head);
    return found && found.name === declaration.name ? { loop: head, array: found.array } : undefined;
  };
  const isConst = declaration => {
    let at = declaration;
    while (at && ts.isBindingElement(at)) at = at.parent.parent;
    return Boolean(at) && ts.isVariableDeclaration(at) && ts.isVariableDeclarationList(at.parent) && Boolean(at.parent.flags & ts.NodeFlags.Const);
  };
  // The writes of a variable anywhere in its scope: the nodes assigned or updated.
  const writes = new Map();
  function writesOf(declaration) {
    if (writes.has(declaration)) return writes.get(declaration);
    const symbol = symbolOf(declaration.name);
    const found = [];
    let scope = declaration.parent;
    while (scope && !isFunction(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== declaration.name && symbolOf(node) === symbol) {
        const site = outermost(node);
        const parent = site.parent;
        if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) found.push(parent);
        else if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
          && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) found.push(parent);
        else if (assignedByPattern(site)) found.push(site);
      }
      ts.forEachChild(node, scan);
    })(scope ?? declaration.getSourceFile());
    writes.set(declaration, found);
    return found;
  }
  // Whether a node is a target inside a destructuring assignment or a `for...of`/`for...in` head.
  function assignedByPattern(node) {
    let at = node;
    for (;;) {
      const parent = at.parent;
      if (!parent) return false;
      if (ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isShorthandPropertyAssignment(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === at || ts.isObjectLiteralExpression(parent)
        || ts.isParenthesizedExpression(parent)) {
        at = parent;
        continue;
      }
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === at) return at !== node || ts.isShorthandPropertyAssignment(node.parent);
      if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === at) return true;
      return false;
    }
  }

  // Whether a variable only ever holds an integer (or NaN or an infinity, which no guard lets
  // through), and whether it is never negative. `seen` stops cycles.
  const facts = new Map();
  function numberFacts(declaration) {
    if (facts.has(declaration)) return facts.get(declaration);
    facts.set(declaration, { integer: false, nonNegative: false });
    let result = { integer: false, nonNegative: false };
    if (ts.isParameter(declaration)) {
      result = callbackIndex(declaration) && !writesOf(declaration).length ? { integer: true, nonNegative: true } : result;
    } else if (indexLoop(declaration)) {
      result = writesOf(declaration).length ? result : { integer: true, nonNegative: true };
    } else if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
      if (declaration.initializer) {
        let integer = isIntegral(declaration.initializer);
        let nonNegative = isNonNegative(declaration.initializer);
        for (const write of isConst(declaration) ? [] : writesOf(declaration)) {
          if (ts.isPrefixUnaryExpression(write) || ts.isPostfixUnaryExpression(write)) {
            if (write.operator === K.MinusMinusToken) nonNegative = false;
          } else if (ts.isBinaryExpression(write)) {
            const kind = write.operatorToken.kind;
            if (kind === K.EqualsToken || kind === K.PlusEqualsToken || kind === K.AsteriskEqualsToken) {
              integer &&= isIntegral(write.right);
              nonNegative &&= isNonNegative(write.right);
            } else if (kind === K.MinusEqualsToken) {
              integer &&= isIntegral(write.right);
              nonNegative = false;
            } else if ([K.BarEqualsToken, K.AmpersandEqualsToken, K.CaretEqualsToken, K.LessThanLessThanEqualsToken,
              K.GreaterThanGreaterThanEqualsToken].includes(kind)) {
              nonNegative &&= kind === K.AmpersandEqualsToken && isNonNegative(write.right);
            } else if (kind === K.GreaterThanGreaterThanGreaterThanEqualsToken) {
              // Always a non-negative integer.
            } else {
              integer = false;
              nonNegative = false;
            }
          } else {
            integer = false;
            nonNegative = false;
          }
        }
        result = { integer, nonNegative };
      }
    }
    facts.set(declaration, result);
    return result;
  }
  // `(item, index) => ...` passed to an iteration method of an array: the index.
  function callbackIndex(parameter) {
    const fn = parameter.parent;
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
    const position = fn.parameters.indexOf(parameter);
    const call = outermost(fn).parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== outermost(fn) || !ts.isPropertyAccessExpression(strip(call.expression))) return false;
    const method = strip(call.expression).name.text;
    const receiver = checker.getNonNullableType(checker.getTypeAtLocation(strip(call.expression).expression));
    if (!checker.isArrayType(receiver) && !checker.isTupleType(receiver)) return false;
    return INDEXED.has(method) && position === 1 || (method === 'reduce' || method === 'reduceRight') && position === 2;
  }
  // `for (const [i, x] of a.entries())` or `for (const i of a.keys())`: the index.
  function iteratedIndex(loop) {
    const declaration = loop.initializer.declarations?.[0];
    const source = strip(loop.expression);
    if (!declaration || !ts.isCallExpression(source) || source.arguments.length || !ts.isPropertyAccessExpression(strip(source.expression))) return undefined;
    const method = strip(source.expression).name.text;
    const receiver = checker.getNonNullableType(checker.getTypeAtLocation(strip(source.expression).expression));
    if (!checker.isArrayType(receiver)) return undefined;
    if (method === 'keys' && ts.isIdentifier(declaration.name)) return { name: declaration.name, array: strip(source.expression).expression };
    if (method === 'entries' && ts.isArrayBindingPattern(declaration.name)) {
      const first = declaration.name.elements[0];
      if (first && ts.isBindingElement(first) && !first.dotDotDotToken && ts.isIdentifier(first.name)) return { name: first.name, array: strip(source.expression).expression };
    }
    return undefined;
  }

  // Whether an expression is an integer (or NaN or an infinity).
  function isIntegral(node) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return isInteger(value);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return true;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return Boolean(declaration && numberFacts(declaration).integer);
    }
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if ([K.BarToken, K.AmpersandToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken,
        K.GreaterThanGreaterThanGreaterThanToken].includes(kind)) return true;
      if ([K.PlusToken, K.MinusToken, K.AsteriskToken].includes(kind)) {
        return isNumber(node.left) && isNumber(node.right) && isIntegral(node.left) && isIntegral(node.right);
      }
      // (A remainder by zero is NaN.)
      if (kind === K.PercentToken) return isIntegral(node.left) && isNumber(node.left) && isInteger(literal(node.right)) && literal(node.right) !== 0;
      return false;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === K.TildeToken) return true;
      if (node.operator === K.MinusToken || node.operator === K.PlusToken) return isIntegral(node.operand) && isNumber(node.operand);
      return false;
    }
    if (ts.isConditionalExpression(node)) return isIntegral(node.whenTrue) && isIntegral(node.whenFalse);
    if (ts.isCallExpression(node)) {
      const method = mathCall(node);
      if (method && MATH_INTEGER.has(method)) return node.arguments.length === 1 && finite(node.arguments[0]);
      if (method === 'min' || method === 'max' || method === 'abs') return node.arguments.length > 0 && node.arguments.every(arg => !ts.isSpreadElement(arg) && isIntegral(arg));
      if (ts.isPropertyAccessExpression(strip(node.expression)) && SEARCHES.has(strip(node.expression).name.text)) {
        const receiver = checker.getNonNullableType(checker.getTypeAtLocation(strip(node.expression).expression));
        return checker.isArrayType(receiver) || Boolean(receiver.flags & ts.TypeFlags.StringLike);
      }
      if (returnedLiteral(node) !== undefined) return true;
    }
    return false;
  }
  // Whether a number is finite (Math.floor of it is then an integer): integers, `Math.random()`
  // and literals combined by `+`, `-`, `*` and division by a literal other than zero.
  function finite(node) {
    node = strip(node);
    if (literal(node) !== undefined || isIntegral(node)) return true;
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === K.PlusToken || kind === K.MinusToken || kind === K.AsteriskToken) return isNumber(node.left) && isNumber(node.right) && finite(node.left) && finite(node.right);
      if (kind === K.SlashToken) return finite(node.left) && literal(node.right) !== undefined && literal(node.right) !== 0;
      return false;
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken) return finite(node.operand);
    if (ts.isCallExpression(node) && mathCall(node) === 'random' && !node.arguments.length) return true;
    return false;
  }
  // A call of a function of the program that always returns a non-negative integer literal:
  // the greatest it returns.
  const returned = new Map();
  function returnedLiteral(call) {
    if (!ts.isCallExpression(call) || !ts.isIdentifier(strip(call.expression))) return undefined;
    const fn = symbolOf(strip(call.expression))?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.asteriskToken || fn.modifiers?.some(m => m.kind === K.AsyncKeyword)) return undefined;
    if (returned.has(fn)) return returned.get(fn);
    returned.set(fn, undefined);
    const values = [];
    let other = false;
    (function scan(node) {
      if (node !== fn && isFunction(node)) return;
      if (ts.isReturnStatement(node)) {
        const value = node.expression && literal(node.expression);
        if (isInteger(value) && value >= 0) values.push(value);
        else other = true;
      }
      ts.forEachChild(node, scan);
    })(fn.body);
    const statements = fn.body.statements;
    const result = !other && values.length && statements.length && exits(statements[statements.length - 1]) ? Math.max(...values) : undefined;
    returned.set(fn, result);
    return result;
  }
  // Whether an expression is never negative (it may be NaN where it is also integral).
  function isNonNegative(node) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return value >= 0;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return true;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return Boolean(declaration && numberFacts(declaration).nonNegative);
    }
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === K.GreaterThanGreaterThanGreaterThanToken) return true;
      if (kind === K.AmpersandToken) {
        const nonNegativeLiteral = side => isInteger(literal(side)) && literal(side) >= 0 && literal(side) < 2 ** 31;
        return nonNegativeLiteral(node.left) || nonNegativeLiteral(node.right);
      }
      if (kind === K.PlusToken || kind === K.AsteriskToken || kind === K.SlashToken) {
        return isNumber(node.left) && isNumber(node.right) && isNonNegative(node.left) && isNonNegative(node.right);
      }
      if (kind === K.PercentToken) return isNumber(node.left) && isNonNegative(node.left) && isInteger(literal(node.right)) && literal(node.right) !== 0;
      if (kind === K.GreaterThanGreaterThanToken) return isNonNegative(node.left) && isIntegral(node.left) && isUint31(node.left);
      return false;
    }
    if (ts.isConditionalExpression(node)) return isNonNegative(node.whenTrue) && isNonNegative(node.whenFalse);
    if (ts.isCallExpression(node)) {
      if (returnedLiteral(node) !== undefined) return true;
      const method = mathCall(node);
      const args = node.arguments;
      if (method === 'abs') return true;
      if (method && MATH_INTEGER.has(method)) return args.length === 1 && isNonNegative(args[0]);
      if (method === 'min') return args.length > 0 && args.every(arg => !ts.isSpreadElement(arg) && isNonNegative(arg));
      if (method === 'max') return args.some(arg => !ts.isSpreadElement(arg) && isNonNegative(arg)) && !args.some(ts.isSpreadElement);
    }
    return false;
  }
  // `x >> k` keeps a non-negative `x` non-negative only below 2^31: `.length` values are.
  const isUint31 = node => {
    node = strip(node);
    return ts.isPropertyAccessExpression(node) && node.name.text === 'length' || isInteger(literal(node)) && literal(node) < 2 ** 31;
  };
  const isNumber = node => Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.NumberLike);
  // `Math.name(...)` of the builtin Math: the name.
  function mathCall(call) {
    const callee = strip(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== 'Math') return undefined;
    const declaration = symbolOf(callee.expression)?.declarations?.[0];
    return declaration && isLibrary(declaration.getSourceFile()) ? callee.name.text : undefined;
  }

  // How a use of the array changes its length: 'keep' (it cannot shorten it), 'shrink' (it may),
  // or 'escape' (it hands the array to other code, which may change it later). `reads` asks
  // for uses that neither grow nor shorten it.
  function useOf(node, reads = false) {
    const site = outermost(node);
    const parent = site.parent;
    if (ts.isElementAccessExpression(parent) && parent.expression === site) {
      if (!reads) return 'keep';
      const access = outermost(parent);
      return isWriteTarget(access) ? 'shrink' : 'keep';
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) {
      const access = outermost(parent);
      if (parent.name.text === 'length') return isWriteTarget(access) ? 'shrink' : 'keep';
      const call = access.parent;
      if (ts.isCallExpression(call) && call.expression === access && (reads ? READS_ONLY : KEEPS_LENGTH).has(parent.name.text)) return 'keep';
      return 'shrink';
    }
    if (isWriteTarget(site)) return 'escape';
    if (ts.isForOfStatement(parent) && parent.expression === site) return 'keep';
    if (ts.isSpreadElement(parent) && (ts.isArrayLiteralExpression(parent.parent) || ts.isCallExpression(parent.parent))) return 'keep';
    if (ts.isBinaryExpression(parent) && ![K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.CommaToken].includes(parent.operatorToken.kind)) return 'keep';
    if (ts.isTypeOfExpression(parent) || ts.isTemplateSpan(parent) || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return 'keep';
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return 'keep';
    if (ts.isCallExpression(parent) && parent.arguments.includes(site) && libraryCall(parent)) {
      const callee = strip(parent.expression);
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
      // (Library functions that only read their argument; others may keep it.)
      return LIBRARY_READS.has(name) ? 'keep' : 'escape';
    }
    // Passed to a parameter that a function of the program only reads, or to one typed
    // `readonly T[]`.
    if (ts.isCallExpression(parent) && parent.arguments.includes(site)
      && (readOnlyParameter(parent, parent.arguments.indexOf(site)) || readonlyTyped(parent, parent.arguments.indexOf(site)))) return 'keep';
    return 'escape';
  }
  function readonlyTyped(call, index) {
    if (call.arguments.slice(0, index).some(ts.isSpreadElement)) return false;
    const signature = checker.getResolvedSignature(call);
    const parameter = signature?.parameters[index];
    if (!parameter || !signature.declaration || signature.parameters.length <= index) return false;
    const type = checker.getTypeOfSymbol(parameter);
    return type.symbol?.name === 'ReadonlyArray' || checker.isTupleType(type) && Boolean(type.target?.readonly);
  }
  const readOnly = new Map();
  function readOnlyParameter(call, index) {
    if (call.arguments.slice(0, index).some(ts.isSpreadElement) || !ts.isIdentifier(strip(call.expression))) return false;
    const fn = symbolOf(strip(call.expression))?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body) return false;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || !ts.isIdentifier(parameter.name)) return false;
    if (readOnly.has(parameter)) return readOnly.get(parameter);
    readOnly.set(parameter, false);
    const { exact } = pathUses(fn.body, [symbolOf(parameter.name)]);
    const result = exact.every(use => useOf(use, true) === 'keep');
    readOnly.set(parameter, result);
    return result;
  }
  // Whether a node is the target of an assignment or an update.
  function isWriteTarget(node) {
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)) return true;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return true;
    if (ts.isDeleteExpression(parent)) return true;
    return assignedByPattern(node);
  }
  // Whether a call runs only library code (and the inline callbacks it is given).
  function libraryCall(call) {
    const signature = checker.getResolvedSignature(call);
    const declaration = signature?.declaration;
    if (!declaration || !isLibrary(declaration.getSourceFile())) return false;
    return call.arguments.every(arg => {
      const value = strip(arg);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return true;
      return !checker.getTypeAtLocation(value).getCallSignatures().length;
    });
  }
  // Whether code may run the program's own code that a region does not show: a call or `new`
  // of it, a getter or setter of it, an `await` or a `yield`.
  function runsOtherCode(region) {
    let found = false;
    (function scan(node) {
      if (found) return;
      if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isTaggedTemplateExpression(node)) found = true;
      else if (ts.isForOfStatement(node) && node.awaitModifier) found = true;
      else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && !libraryCall(node)) found = true;
      else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
        if (symbol && symbol.flags & ts.SymbolFlags.Accessor && !symbol.declarations?.every(d => isLibrary(d.getSourceFile()))) found = true;
      }
      ts.forEachChild(node, scan);
    })(region);
    return found;
  }

  // The uses of an array's path in a node, and of a shorter path it is reached through.
  function pathUses(region, path) {
    const exact = [];
    const prefixes = [];
    (function scan(node) {
      if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isPropertyAccessExpression(node)) {
        const found = pathOf(node);
        if (found && found.length <= path.length && found.every((part, i) => part === path[i])) {
          if (found.length === path.length) {
            // (An identifier inside the path's own property access is the same use.)
            if (!(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) exact.push(node);
            return;
          }
          if (!(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) prefixes.push(node);
          else if (isWriteTarget(outermost(node))) prefixes.push(node);
        }
      }
      ts.forEachChild(node, scan);
    })(region);
    return { exact, prefixes };
  }

  // Whether an array is a local or parameter that only its function names, so that only code a
  // region shows can change it: no use hands it to other code, and no nested function shortens it.
  function isolated(path) {
    if (path.length !== 1 || path[0] === 'this') return false;
    const declaration = path[0].valueDeclaration;
    if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))) return false;
    // A parameter's array is the caller's, which other code may reach too; a local must hold
    // a new array of its own.
    if (!ts.isVariableDeclaration(declaration) || !declaration.initializer || !fresh(declaration.initializer)) return false;
    const owner = functionOf(declaration);
    if (!owner || ts.isSourceFile(owner) || !owner.body) return false;
    const { exact } = pathUses(owner.body, path);
    return exact.every(use => {
      const kind = useOf(use);
      if (kind === 'escape') {
        // `a = [...]` gives the local a new array of its own.
        const site = outermost(use);
        const assignment = site.parent;
        return ts.isBinaryExpression(assignment) && assignment.left === site && assignment.operatorToken.kind === K.EqualsToken
          && fresh(assignment.right) && functionOf(use) === owner;
      }
      return kind === 'keep' || functionOf(use) === owner;
    });
  }

  // Whether an expression makes a new array.
  function fresh(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node)) return true;
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
    const callee = strip(node.expression);
    if (ts.isIdentifier(callee)) return callee.text === 'Array' && isLibraryName(callee);
    if (!ts.isPropertyAccessExpression(callee)) return false;
    const name = callee.name.text;
    if (ts.isIdentifier(callee.expression) && ['Array', 'Object'].includes(callee.expression.text) && isLibraryName(callee.expression)) {
      return ['from', 'of', 'keys', 'values', 'entries'].includes(name);
    }
    return ['map', 'filter', 'slice', 'concat', 'flat', 'flatMap', 'toSorted', 'toReversed', 'toSpliced', 'with', 'split'].includes(name)
      && libraryCall(node);
  }
  const isLibraryName = identifier => {
    const declaration = symbolOf(identifier)?.declarations?.[0];
    return Boolean(declaration && isLibrary(declaration.getSourceFile()));
  };

  // Whether nothing in the regions can shorten the array.
  function steady(regions, path) {
    const alone = isolated(path);
    return regions.every(region => {
      const { exact, prefixes } = pathUses(region, path);
      if (prefixes.some(use => isWriteTarget(outermost(use)))) return false;
      if (exact.some(use => useOf(use) !== 'keep')) return false;
      return alone || !runsOtherCode(region) && !shortensAlias(region, path);
    });
  }
  // Whether a region may shorten another reference to the array: `pop`, `shift`, `splice`, a
  // length change or `delete` of any array but a local only its function names, or an assignment
  // of a property named as the array's last one.
  function shortensAlias(region, path) {
    let found = false;
    const own = node => {
      const other = pathOf(node);
      return Boolean(other) && !samePath(other, path) && isolated(other);
    };
    (function scan(node) {
      if (found) return;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression))
        && ['pop', 'shift', 'splice'].includes(strip(node.expression).name.text) && !own(strip(node.expression).expression)) found = true;
      else if (ts.isPropertyAccessExpression(node) && isWriteTarget(outermost(node))) {
        const name = node.name.text;
        if (name === 'length' ? !own(node.expression) : name === path[path.length - 1]) found = true;
      } else if (ts.isDeleteExpression(node)) found = true;
      ts.forEachChild(node, scan);
    })(region);
    return found;
  }

  // The statements from the one holding `from` to the one holding `to` in their closest common
  // block (or that common node itself): what runs between the two.
  function between(from, to) {
    let common = from;
    while (common && !contains(common, to)) common = common.parent;
    if (!common) return [to];
    const statements = ts.isBlock(common) || ts.isSourceFile(common) || ts.isModuleBlock(common) || ts.isCaseClause(common) || ts.isDefaultClause(common)
      ? common.statements : undefined;
    if (!statements) return [common];
    const first = statements.findIndex(statement => contains(statement, from));
    const last = statements.findIndex(statement => contains(statement, to));
    return first < 0 || last < 0 ? [common] : statements.slice(first, last + 1);
  }

  // The expressions that equal the array's length (or stay at most its length) while it is not
  // shortened, with the node from which that holds: `a.length`, `const n = a.length`, and the
  // length a local is made with (`[x, y]`, `new Array(n).fill(v)`, `Array.from({ length: n }, f)`).
  function lengthMatches(node, path, site) {
    node = strip(node);
    if (isLength(node, path)) return { from: undefined };
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (declaration && isConst(declaration) && declaration.initializer && isLength(declaration.initializer, path)
      && functionOf(declaration) === functionOf(site)) return { from: declaration };
    const made = madeLength(path, site);
    if (!made) return undefined;
    if (made.count !== undefined && literal(node) !== undefined) return literal(node) <= made.count ? { from: made.from } : undefined;
    if (made.length && sameValue(made.length, node)) return { from: made.from };
    return undefined;
  }
  // Whether two expressions always read the same number: a literal, or a constant name.
  function sameValue(left, right) {
    left = strip(left);
    right = strip(right);
    if (literal(left) !== undefined) return literal(left) === literal(right);
    if (ts.isIdentifier(left) && ts.isIdentifier(right)) {
      const declaration = declarationOf(left);
      return Boolean(declaration) && declaration === declarationOf(right) && (isConst(declaration) || !writesOf(declaration).length);
    }
    return false;
  }
  // The length a local array is made with: a literal count, or the length expression.
  function madeLength(path, site) {
    if (path.length !== 1 || path[0] === 'this') return undefined;
    const declaration = rootOf(path[0].valueDeclaration);
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    // From the declaration on, in its function; or always, when nothing anywhere can shorten it.
    const local = functionOf(declaration) === functionOf(site) && !crosses(functionOf(declaration), site);
    if (!local && !permanent(declaration)) return undefined;
    const from = local && !permanent(declaration) ? declaration : undefined;
    const init = strip(declaration.initializer);
    if (ts.isArrayLiteralExpression(init)) {
      return init.elements.some(ts.isSpreadElement) ? undefined : { from, count: init.elements.length };
    }
    let length;
    // `new Array(n).fill(v)` or `Array(n).fill(v)`.
    if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(strip(init.expression)) && strip(init.expression).name.text === 'fill') {
      const made = strip(strip(init.expression).expression);
      if ((ts.isNewExpression(made) || ts.isCallExpression(made)) && ts.isIdentifier(made.expression) && made.expression.text === 'Array'
        && made.arguments?.length === 1 && isNumber(made.arguments[0]) && init.arguments.length <= 1) length = made.arguments[0];
    }
    // `Array.from({ length: n }, f)`.
    if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(strip(init.expression)) && strip(init.expression).name.text === 'from'
      && ts.isIdentifier(strip(init.expression).expression) && strip(init.expression).expression.text === 'Array') {
      const source = init.arguments[0] && strip(init.arguments[0]);
      if (source && ts.isObjectLiteralExpression(source) && source.properties.length === 1) {
        const property = source.properties[0];
        if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'length') length = property.initializer;
        if (ts.isShorthandPropertyAssignment(property) && property.name.text === 'length') length = property.name;
      }
    }
    if (!length) return undefined;
    // A literal or constant count that is an array length; Array.from takes ToLength of it.
    const value = literal(length);
    if (value !== undefined) return isInteger(value) && value >= 0 ? { from, count: value, length } : undefined;
    return { from, length };
  }
  // Whether a constant array keeps at least the length it is made with: no use anywhere in the
  // program can shorten it or hand it to other code.
  const kept = new Map();
  function permanent(declaration) {
    if (kept.has(declaration)) return kept.get(declaration);
    kept.set(declaration, false);
    const members = group(declaration);
    let result = [...members].every(member => isConst(member) && ts.isIdentifier(member.name));
    const symbols = new Set([...members].map(member => symbolOf(member.name)));
    for (const file of result ? sourceFiles() : []) {
      (function scan(node) {
        if (!result) return;
        if (ts.isIdentifier(node) && symbols.has(symbolOf(node)) && ![...members].some(member => member.name === node)) {
          const parent = node.parent;
          const site = outermost(node);
          // (A constant alias of the array is one of the group.)
          const alias = ts.isVariableDeclaration(site.parent) && site.parent.initializer === site && members.has(site.parent);
          if (!alias && !(ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) && useOf(node) !== 'keep') result = false;
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    kept.set(declaration, result);
    return result;
  }
  // The declaration a constant alias (`const b = a`) names, followed to the array's own.
  function rootOf(declaration) {
    const seen = new Set();
    while (declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer
      && ts.isIdentifier(strip(declaration.initializer)) && !seen.has(declaration)) {
      seen.add(declaration);
      const next = symbolOf(strip(declaration.initializer))?.valueDeclaration;
      if (!next || !ts.isVariableDeclaration(next)) break;
      declaration = next;
    }
    return declaration;
  }
  // A declaration and the constant aliases of it (`const b = a`), anywhere in the program.
  const groups = new Map();
  function group(root) {
    if (groups.has(root)) return groups.get(root);
    const members = new Set([root]);
    groups.set(root, members);
    const aliases = [];
    for (const file of sourceFiles()) {
      (function scan(node) {
        if (ts.isVariableDeclaration(node) && isConst(node) && ts.isIdentifier(node.name) && node.initializer && ts.isIdentifier(strip(node.initializer))) aliases.push(node);
        ts.forEachChild(node, scan);
      })(file);
    }
    for (let size = 0; size !== members.size;) {
      size = members.size;
      for (const alias of aliases) {
        const named = symbolOf(strip(alias.initializer))?.valueDeclaration;
        if (named && members.has(named)) members.add(alias);
      }
    }
    return members;
  }
  // Whether an expression names the array or a constant alias of it.
  function inGroup(node, path) {
    const other = pathOf(node);
    if (samePath(other, path)) return true;
    if (!other || other.length !== 1 || path.length !== 1 || other[0] === 'this' || path[0] === 'this') return false;
    const root = rootOf(path[0].valueDeclaration);
    return Boolean(root) && rootOf(other[0].valueDeclaration) === root;
  }

  // Whether a test (or each part of a `&&` test) makes `index < a.length`: which part, and from
  // where that holds. `negated` reads the test as false (an early exit, or an `else`).
  function upperIn(test, index, path, site, negated = false) {
    test = strip(test);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      return upperIn(test.left, index, path, site, negated) ?? upperIn(test.right, index, path, site, negated);
    }
    if (negated && ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return upperIn(test.operand, index, path, site, false);
    if (!negated && ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return upperIn(test.operand, index, path, site, true);
    // `a.length` (or `a.length !== 0`, `a.length > 0`) tested true keeps index 0 inside.
    if (!negated && literal(index) === 0) {
      const match = lengthMatches(test, path, site);
      if (match) return match;
    }
    if (!ts.isBinaryExpression(test)) return undefined;
    let kind = test.operatorToken.kind;
    let { left, right } = test;
    // Read `x > y` as `y < x`, and `x >= y` as `y <= x`.
    if (kind === K.GreaterThanToken || kind === K.GreaterThanEqualsToken) {
      [left, right] = [right, left];
      kind = kind === K.GreaterThanToken ? K.LessThanToken : K.LessThanEqualsToken;
    }
    // Negated, `x < y` false is `y <= x`, and `x <= y` false is `y < x`.
    if (negated) {
      if (kind === K.LessThanToken) {
        [left, right] = [right, left];
        kind = K.LessThanEqualsToken;
      } else if (kind === K.LessThanEqualsToken) {
        [left, right] = [right, left];
        kind = K.LessThanToken;
      } else if (kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken) {
        // `a.length === 0` false keeps index 0 inside.
        if (literal(index) === 0 && (literal(right) === 0 && lengthMatches(left, path, site) || literal(left) === 0 && lengthMatches(right, path, site))) {
          return lengthMatches(literal(right) === 0 ? left : right, path, site);
        }
        return undefined;
      } else return undefined;
    } else if ((kind === K.ExclamationEqualsEqualsToken || kind === K.ExclamationEqualsToken) && literal(index) === 0) {
      if (literal(right) === 0) return lengthMatches(left, path, site);
      if (literal(left) === 0) return lengthMatches(right, path, site);
      return undefined;
    }
    if (kind === K.LessThanToken) {
      // `i < a.length`, or `j < a.length` with j a literal at least the index.
      if (!atLeast(left, index)) return undefined;
      return lengthMatches(right, path, site);
    }
    if (kind === K.LessThanEqualsToken) {
      // `i <= a.length` (inside or at the end), `i <= a.length - c`, or `i + c <= a.length`.
      if (atLeast(left, index)) {
        const match = lengthMatches(right, path, site);
        if (match) return match;
      }
      right = strip(right);
      if (ts.isBinaryExpression(right) && right.operatorToken.kind === K.MinusToken && literal(right.right) >= 1 && atLeast(left, index)) {
        return lengthMatches(right.left, path, site);
      }
      left = strip(left);
      if (ts.isBinaryExpression(left) && left.operatorToken.kind === K.PlusToken && literal(left.right) >= 1 && atLeast(left.left, index)) {
        return lengthMatches(right, path, site);
      }
      return undefined;
    }
    return undefined;
  }
  // Whether `bound` is at least `index` (the same variable, or literals).
  function atLeast(bound, index) {
    bound = strip(bound);
    index = strip(index);
    if (literal(index) !== undefined) return literal(bound) !== undefined && literal(bound) >= literal(index);
    return ts.isIdentifier(bound) && ts.isIdentifier(index) && Boolean(symbolOf(bound)) && symbolOf(bound) === symbolOf(index);
  }
  // Whether a test (or a part of a `&&` test) makes `index >= 0`; with `searched`, an index that
  // is at least -1 also passes with `index !== -1`.
  function lowerIn(test, index, searched, negated = false) {
    test = strip(test);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      return lowerIn(test.left, index, searched, negated) || lowerIn(test.right, index, searched, negated);
    }
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return lowerIn(test.operand, index, searched, !negated);
    if (!ts.isBinaryExpression(test)) return false;
    let kind = test.operatorToken.kind;
    let { left, right } = test;
    if (kind === K.LessThanToken || kind === K.LessThanEqualsToken) {
      [left, right] = [right, left];
      kind = kind === K.LessThanToken ? K.GreaterThanToken : K.GreaterThanEqualsToken;
    }
    const isIndex = node => atLeast(node, index) && atLeast(index, node);
    if (!negated) {
      if (kind === K.GreaterThanEqualsToken && isIndex(left) && literal(right) >= 0) return true;
      if (kind === K.GreaterThanToken && isIndex(left) && literal(right) >= -1) return true;
      if (searched && (kind === K.ExclamationEqualsEqualsToken || kind === K.ExclamationEqualsToken)
        && (isIndex(left) && literal(right) === -1 || isIndex(right) && literal(left) === -1)) return true;
      return false;
    }
    // Negated: `i < 0` false (written `0 > i`, read here as `i ... 0`), or `i === -1` false.
    if (kind === K.GreaterThanToken && isIndex(right) && literal(left) <= 0) return true;
    if (kind === K.GreaterThanEqualsToken && isIndex(right) && literal(left) <= -1) return true;
    if (searched && (kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken)
      && (isIndex(left) && literal(right) === -1 || isIndex(right) && literal(left) === -1)) return true;
    return false;
  }

  // Whether a statement always leaves the code after it (`return`, `throw`, `break`, `continue`).
  function exits(statement) {
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement) || ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) return true;
    if (ts.isBlock(statement)) return statement.statements.length > 0 && exits(statement.statements[statement.statements.length - 1]);
    if (ts.isIfStatement(statement)) return Boolean(statement.elseStatement) && exits(statement.thenStatement) && exits(statement.elseStatement);
    return false;
  }
  // Whether a variable may change in a region before the write `site` runs: a write ahead of
  // it, or one after it inside a loop of the region that also holds it.
  function assignedIn(regions, declaration, site) {
    return writesOf(declaration).some(write => regions.some(region => contains(region, write) && (write.pos < site.pos
      || loopsOf(site, region).some(loop => contains(loop, write)))));
  }
  const loopsOf = (site, region) => {
    const loops = [];
    for (let at = site.parent; at && at !== region && contains(region, at); at = at.parent) {
      if (ts.isIterationStatement(at, false)) loops.push(at);
    }
    return loops;
  };

  // The guards around a write: for each, the test that holds there and the node the guard
  // starts from (for the regions).
  function guards(site) {
    const found = [];
    const owner = functionOf(site);
    let child = site;
    for (let at = site.parent; at && at !== owner; child = at, at = at.parent) {
      // (A loop's test runs again before each pass: what its body does up to the write counts.)
      if (ts.isForStatement(at) && at.statement === child && at.condition) found.push({ test: at.condition, regions: [at.condition, at.statement], loop: at });
      else if (ts.isWhileStatement(at) && at.statement === child) found.push({ test: at.expression, regions: [at.expression, at.statement], loop: at });
      else if (ts.isIfStatement(at) && at.thenStatement === child) found.push({ test: at.expression, regions: [at] });
      else if (ts.isIfStatement(at) && at.elseStatement === child) found.push({ test: at.expression, negated: true, regions: [at] });
      else if (ts.isConditionalExpression(at) && at.whenTrue === child) found.push({ test: at.condition, regions: [at] });
      else if (ts.isConditionalExpression(at) && at.whenFalse === child) found.push({ test: at.condition, negated: true, regions: [at] });
      else if (ts.isBinaryExpression(at) && at.right === child && at.operatorToken.kind === K.AmpersandAmpersandToken) found.push({ test: at.left, regions: [at] });
      else if (ts.isBinaryExpression(at) && at.right === child && at.operatorToken.kind === K.BarBarToken) found.push({ test: at.left, negated: true, regions: [at] });
      if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at)) {
        // Early exits before the statement holding the write.
        for (const statement of at.statements) {
          if (statement === child) break;
          if (ts.isIfStatement(statement) && !statement.elseStatement && exits(statement.thenStatement)) {
            found.push({ test: statement.expression, negated: true, regions: between(statement, site) });
          }
        }
      }
    }
    return found;
  }

  // The proof that `index < a.length` (and `index >= 0`) holds at the write: the regions that
  // must not shorten the array, or undefined.
  function inside(index, path, site) {
    index = counted(index);
    const declaration = ts.isIdentifier(index) ? declarationOf(index) : undefined;
    let upper;
    // An index variable must hold, at the write, what the guard tested.
    const unchanged = regions => !declaration || isConst(declaration) || !assignedIn(regions, declaration, site);
    let integral = isIntegral(index);
    let lower = integral && isNonNegative(index);
    if (!integral) {
      // `Number.isInteger(i)` tested.
      if (!declaration) return undefined;
      integral = guards(site).some(guard => unchanged(guard.regions) && integerIn(guard.test, index, guard.negated));
      if (!integral) return undefined;
    }
    // A search result of the same array, or an iteration index of it.
    let searched = false;
    if (declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer && functionOf(declaration) === functionOf(site)) {
      const init = strip(declaration.initializer);
      if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(strip(init.expression)) && SEARCHES.has(strip(init.expression).name.text)
        && isPath(strip(init.expression).expression, path) && checker.isArrayType(checker.getNonNullableType(checker.getTypeAtLocation(strip(init.expression).expression)))) {
        searched = true;
        upper = { regions: between(declaration, site) };
      }
    }
    if (declaration && ts.isParameter(declaration) && callbackIndex(declaration) && functionOf(site) === declaration.parent && !writesOf(declaration).length) {
      const call = outermost(declaration.parent).parent;
      // The array the method iterates, or the callback's own parameter for it (`(x, i, all)`).
      const method = strip(call.expression).name.text;
      const own = declaration.parent.parameters[method === 'reduce' || method === 'reduceRight' ? 3 : 2];
      const ownPath = own && ts.isIdentifier(own.name) && !writesOf(own).length ? pathOf(own.name) : undefined;
      const receiver = pathOf(strip(call.expression).expression);
      if (samePath(receiver, path) || samePath(ownPath, path) && receiver && steady([declaration.parent.body], receiver)) {
        upper = { regions: [declaration.parent.body] };
      }
    }
    const iterated = declaration && indexLoop(declaration);
    if (iterated && isPath(iterated.array, path) && contains(iterated.loop.statement, site) && !crosses(iterated.loop, site)
      && !writesOf(declaration).length) upper = { regions: [iterated.loop.statement] };
    // A descending loop: `for (let i = a.length - c; ...; i--)` (c at least 1) never rises above
    // where it starts.
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isForStatement(declaration.parent.parent)
      && declaration.parent.parent.initializer === declaration.parent && contains(declaration.parent.parent.statement, site)) {
      const loop = declaration.parent.parent;
      const init = strip(declaration.initializer);
      const falls = writesOf(declaration).every(write => (ts.isPrefixUnaryExpression(write) || ts.isPostfixUnaryExpression(write)) && write.operator === K.MinusMinusToken
        || ts.isBinaryExpression(write) && write.operatorToken.kind === K.MinusEqualsToken && isNonNegative(write.right));
      if (falls && ts.isBinaryExpression(init) && init.operatorToken.kind === K.MinusToken && literal(init.right) >= 1) {
        const match = lengthMatches(init.left, path, loop);
        if (match && !crosses(loop, site)) upper ??= { regions: [loop, ...(match.from ? between(match.from, loop) : [])] };
      }
    }
    for (const guard of guards(site)) {
      // The variable must not change between the test and the write.
      if (!unchanged(guard.regions)) continue;
      if (!upper) {
        const match = upperIn(guard.test, index, path, site, guard.negated);
        if (match) upper = { regions: [...guard.regions, ...(match.from ? between(match.from, site) : [])] };
      }
      if (!lower && lowerIn(guard.test, index, searched, guard.negated)) lower = true;
    }
    if (!upper || !lower) return undefined;
    return upper.regions;
  }
  // Whether a test (or a part of a `&&` test) makes `index` an integer: `Number.isInteger(i)`
  // or `Number.isSafeInteger(i)`.
  function integerIn(test, index, negated = false) {
    test = strip(test);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      return integerIn(test.left, index, negated) || integerIn(test.right, index, negated);
    }
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return integerIn(test.operand, index, !negated);
    if (negated || !ts.isCallExpression(test) || test.arguments.length !== 1) return false;
    const callee = strip(test.expression);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== 'Number'
      || !['isInteger', 'isSafeInteger'].includes(callee.name.text)) return false;
    const declaration = symbolOf(callee.expression)?.declarations?.[0];
    return Boolean(declaration && isLibrary(declaration.getSourceFile())) && atLeast(test.arguments[0], index) && atLeast(index, test.arguments[0]);
  }
  // Whether the index of an element write is an array index (an integer from 0): what a write
  // to an array with holes needs, wherever it lands.
  function isIndex(access) {
    const path = pathOf(access.expression);
    const index = strip(access.argumentExpression);
    if (path && (isLength(index, path) || lengthPlus(index, path))) return true;
    return indexValued(index, access);
  }
  // `i++` or `i--` reads `i`.
  const counted = node => {
    node = strip(node);
    return ts.isPostfixUnaryExpression(node) && ts.isIdentifier(strip(node.operand)) ? strip(node.operand) : node;
  };
  // Whether an expression is an integer from 0 where the write `access` reads it: by what it is
  // computed from, or by the tests around the write (`Number.isInteger(i) && i >= 0`).
  function indexValued(node, access) {
    const index = counted(node);
    if (ts.isBinaryExpression(index) && index.operatorToken.kind === K.PlusToken && isNumber(index.left) && isNumber(index.right)) {
      return indexValued(index.left, access) && indexValued(index.right, access);
    }
    const declaration = ts.isIdentifier(index) ? declarationOf(index) : undefined;
    const unchanged = regions => !declaration || isConst(declaration) || !assignedIn(regions, declaration, access);
    const tested = guards(access).filter(guard => unchanged(guard.regions));
    const init = declaration && isConst(declaration) && declaration.initializer && strip(declaration.initializer);
    const searched = Boolean(init) && ts.isCallExpression(init) && isIntegral(init) && ts.isPropertyAccessExpression(strip(init.expression))
      && SEARCHES.has(strip(init.expression).name.text);
    const integral = isIntegral(index) || Boolean(declaration) && tested.some(guard => integerIn(guard.test, index, guard.negated));
    if (!integral) return false;
    return isNonNegative(index) || Boolean(declaration) && tested.some(guard => lowerIn(guard.test, index, searched, guard.negated));
  }
  // `a.length + k` with k a non-negative integer literal.
  function lengthPlus(index, path) {
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.PlusToken) return false;
    const count = side => isInteger(literal(side)) && literal(side) >= 0;
    return isLength(index.left, path) && count(index.right) || isLength(index.right, path) && count(index.left);
  }
  // Whether a function boundary lies between an outer node and a node inside it.
  function crosses(outer, inner) {
    for (let at = inner.parent; at && at !== outer; at = at.parent) if (isFunction(at)) return true;
    return false;
  }

  // `for (let i = 0; ...; i++) { ...; out[i] = v; ... }` where `out` is a local made empty just
  // before the loop: each pass appends.
  function appendingLoop(access, path, write) {
    const index = strip(access.argumentExpression);
    if (!ts.isIdentifier(index) || path.length !== 1 || path[0] === 'this') return false;
    if (!ts.isBinaryExpression(write) || write.operatorToken.kind !== K.EqualsToken || write.left !== outermost(access)) return false;
    const statement = outermost(write).parent;
    if (!ts.isExpressionStatement(statement)) return false;
    const body = statement.parent;
    const loop = ts.isBlock(body) ? body.parent : body;
    if (!ts.isForStatement(loop) || loop.statement !== (ts.isBlock(body) ? body : statement)) return false;
    // The loop's own counter, from 0 up by one, changed only by the loop.
    const list = loop.initializer;
    if (!list || !ts.isVariableDeclarationList(list) || list.declarations.length !== 1) return false;
    const counter = list.declarations[0];
    if (!ts.isIdentifier(counter.name) || symbolOf(counter.name) !== symbolOf(index) || literal(counter.initializer ?? index) !== 0) return false;
    const step = loop.incrementor && strip(loop.incrementor);
    const steps = step && ((ts.isPrefixUnaryExpression(step) || ts.isPostfixUnaryExpression(step)) && step.operator === K.PlusPlusToken
      || ts.isBinaryExpression(step) && step.operatorToken.kind === K.PlusEqualsToken && literal(step.right) === 1);
    if (!steps || writesOf(counter).some(other => other !== step && other !== loop.incrementor)) return false;
    // No `continue` may skip the write.
    let skips = false;
    (function scan(node, inner) {
      if (skips || isFunction(node)) return;
      if (ts.isContinueStatement(node) && (node.label || !inner)) skips = true;
      const nested = inner || node !== loop.statement && ts.isIterationStatement(node, false);
      ts.forEachChild(node, child => scan(child, nested));
    })(loop.statement, false);
    if (skips) return false;
    // The array: a local made `[]` in the block of the loop, unused from there to the loop.
    const declaration = path[0].valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    const init = strip(declaration.initializer);
    if (!ts.isArrayLiteralExpression(init) || init.elements.length) return false;
    const holder = declaration.parent.parent;
    if (!ts.isVariableStatement(holder) || holder.parent !== loop.parent || !('statements' in loop.parent)) return false;
    const statements = loop.parent.statements;
    const from = statements.indexOf(holder);
    const to = statements.indexOf(loop);
    if (from < 0 || to <= from) return false;
    if (statements.slice(from + 1, to).some(other => pathUses(other, path).exact.length)) return false;
    if (holder.declarationList.declarations.some(other => other !== declaration && other.initializer && pathUses(other.initializer, path).exact.length)) return false;
    // In the loop, the array is only read, but for this write.
    const { exact, prefixes } = pathUses(loop, path);
    if (prefixes.length) return false;
    if (!exact.every(use => use === strip(access.expression) || outermost(use) === outermost(access.expression) || useOf(use, true) === 'keep')) return false;
    return isolated(path) || !runsOtherCode(loop);
  }

  // The write an element access is the target of: the assignment, update or pattern, and what
  // runs after its index is read (the assigned value).
  function writeOf(access) {
    const site = outermost(access);
    const parent = site.parent;
    if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) return { write: parent, after: [parent.right] };
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return { write: parent, after: [] };
    // A destructuring target: everything else the statement does.
    let at = site;
    while (at.parent && !ts.isStatement(at.parent)) at = at.parent;
    return { write: at, after: [at.parent ?? at] };
  }

  // Whether an element write `a[i] = v` (the access `a[i]`) lands inside the array or at its end.
  function within(access) {
    const path = pathOf(access.expression);
    if (!path) return false;
    const index = strip(access.argumentExpression);
    const { write, after } = writeOf(access);
    // `a[a.length] = v` and `a[a.length++] = v` append.
    if (isLength(index, path) || appendIndex(access, path)) return steady(after, path);
    // A literal index no greater than the length the array is made with, or than the number of
    // elements pushed before the write.
    const constant = isInteger(literal(index)) ? literal(index) : returnedLiteral(index);
    // Index 0 is never past the end.
    if (constant === 0) return true;
    if (constant !== undefined && constant > 0) {
      const made = madeLength(path, access);
      // (A permanent array is never shortened, so nothing needs checking.)
      if (made?.count !== undefined && !made.from && constant <= made.count) return true;
      if (constant <= lengthBefore(access, path) && steady(after, path)) return true;
    }
    const regions = inside(index, path, access);
    if (regions && steady([...regions, ...after], path)) return true;
    return appendingLoop(access, path, write);
  }

  // Whether an index is `a.length++` of the array it writes (an append).
  function appendIndex(access, path) {
    const index = strip(access.argumentExpression);
    return ts.isPostfixUnaryExpression(index) && index.operator === K.PlusPlusToken && isLength(index.operand, path)
      && ts.isBinaryExpression(outermost(access).parent) && outermost(access).parent.operatorToken.kind === K.EqualsToken
      && outermost(access).parent.left === outermost(access);
  }
  // Whether a length change is the `a.length++` index of an append `a[a.length++] = v`.
  function appendingLength(node) {
    const access = outermost(node).parent;
    return ts.isElementAccessExpression(access) && outermost(access.argumentExpression) === outermost(node)
      && Boolean(pathOf(access.expression)) && appendIndex(access, pathOf(access.expression));
  }

  // The length the array has at least when a write runs, from the statements before it in the
  // blocks around it (in its function): the length it is made with, `a.push(x, y)` statements,
  // and element writes at a constant index no greater than the length so far. A statement that
  // may shorten it starts the count again from 0, as does a loop around the write that may.
  function lengthBefore(access, path) {
    const owner = functionOf(access);
    const levels = [];
    let child = access;
    for (let at = access.parent; at && at !== owner; child = at, at = at.parent) {
      if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at) || ts.isModuleBlock(at)) levels.unshift({ block: at, child });
    }
    const made = madeLength(path, access);
    let count = made?.count !== undefined && !made.from ? made.count : 0;
    const root = path.length === 1 && path[0] !== 'this' ? rootOf(path[0].valueDeclaration) : undefined;
    for (const { child: holder, block } of levels) {
      for (const statement of block.statements) {
        if (statement === holder) break;
        if (root && ts.isVariableStatement(statement) && statement.declarationList.declarations.includes(root)) {
          count = made?.count ?? 0;
          continue;
        }
        // (A constant alias of the array names the same one.)
        if (root && ts.isVariableStatement(statement) && statement.declarationList.declarations.every(declaration => rootOf(declaration) === root)) continue;
        const expression = ts.isExpressionStatement(statement) && strip(statement.expression);
        if (expression && ts.isCallExpression(expression) && ts.isPropertyAccessExpression(strip(expression.expression))
          && strip(expression.expression).name.text === 'push' && inGroup(strip(expression.expression).expression, path)
          && !expression.arguments.some(ts.isSpreadElement) && steady(expression.arguments, path)) {
          count += expression.arguments.length;
          continue;
        }
        const target = expression && ts.isBinaryExpression(expression) && ts.isAssignmentOperator(expression.operatorToken.kind) && strip(expression.left);
        if (target && ts.isElementAccessExpression(target) && inGroup(target.expression, path) && isInteger(literal(target.argumentExpression))
          && literal(target.argumentExpression) >= 0 && literal(target.argumentExpression) <= count && steady([expression.right], path)) {
          count = Math.max(count, literal(target.argumentExpression) + 1);
          continue;
        }
        if (!steady([statement], path)) count = 0;
      }
      // A loop around the write, inside this block, runs its whole body before the next pass.
      for (let at = holder; at && at !== access && contains(holder, at); at = childToward(at, access)) {
        if (ts.isIterationStatement(at, false) && !steady([at], path)) count = 0;
      }
    }
    return count;
  }
  // The child of a node on the way to a node inside it.
  function childToward(node, inner) {
    let found;
    ts.forEachChild(node, child => {
      if (!found && contains(child, inner)) found = child;
    });
    return found;
  }

  // Whether a length change `a.length = n` never grows the array and sets a valid length:
  // `a.length = 0`, a length it had before (`const mark = a.length; ...; a.length = mark`, with
  // nothing shortening it between), or `Math.min(a.length, n)` of a non-negative integer `n`.
  function shortens(node) {
    if (appendingLength(node)) return true;
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== K.EqualsToken) return false;
    if (literal(node.right) === 0) return true;
    const target = strip(node.left);
    const path = ts.isPropertyAccessExpression(target) && pathOf(target.expression);
    if (!path) return false;
    const right = strip(node.right);
    const atMost = value => {
      const match = lengthMatches(value, path, node);
      return match && steady(match.from ? between(match.from, node) : [], path);
    };
    if (ts.isCallExpression(right) && mathCall(right) === 'min' && right.arguments.length > 0 && !right.arguments.some(ts.isSpreadElement)) {
      return right.arguments.every(arg => isIntegral(arg) && isNonNegative(arg)) && right.arguments.some(arg => atMost(arg));
    }
    return Boolean(atMost(right));
  }

  return { within, shortens, isIndex };
}
