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
// A proof names an index `i` and an array `a` (a local, a parameter, a property path such as
// `this.items`, or an element of one, `grid[y]`), and shows:
// - that `i` is `a.length` (an append), a literal no greater than the length a local is made
//   with, or an integer that a guard (`for (...; i < a.length; ...)`, `if (i < a.length)`, an
//   early exit `if (i >= a.length) return`, an `indexOf` result tested `>= 0`, the index of an
//   iteration callback or of `a.entries()`) keeps inside the array and that cannot be negative;
// - or that `i` is `a.length - k` (or `a.length - 1 - j`, `j` inside the array) where the array
//   has at least k elements (`push` statements, the length it is made with, `if (a.length > 0)`),
//   or `x % a.length` of a finite integer `x` never negative where the array is not empty;
// - or that a loop appends: `for (let i = 0; ...; i++) { ...; out[i] = v; ... }` on a local
//   `out` made empty just before the loop, which nothing else in the loop changes;
// - and that nothing between the guard and the write can shorten the array: no `pop`, `shift`,
//   `splice`, length change or reassignment of it, no use of it that lets other code change it,
//   and, unless it is a local no other code can reach, no call of the program's own code.
import ts from 'typescript';
import { createRowLengths } from './row-lengths.mjs';

const K = ts.SyntaxKind;
// Array methods that never shorten their array (callbacks are checked as code of the region).
const KEEPS_LENGTH = new Set(['push', 'unshift', 'concat', 'slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at',
  'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'forEach', 'map', 'filter', 'reduce', 'reduceRight',
  'flatMap', 'flat', 'keys', 'values', 'entries', 'toString', 'toLocaleString', 'sort', 'reverse', 'fill', 'copyWithin',
  'toSorted', 'toReversed', 'toSpliced', 'with']);
// The methods that only read (no growth either), for the appending loop.
// Those that give the array itself.
const RETURNS_ITSELF = new Set(['sort', 'reverse', 'fill', 'copyWithin']);
const READS_ONLY = new Set([...KEEPS_LENGTH].filter(name => !['push', 'unshift', 'sort', 'reverse', 'fill', 'copyWithin'].includes(name)));
// Iteration methods whose callback's second parameter is an index of the array (the fourth
// argument of `reduce`'s callback is its third parameter).
const INDEXED = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap']);
const SEARCHES = new Set(['indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex']);
const MATH_INTEGER = new Set(['floor', 'ceil', 'trunc', 'round']);
// The size a value being shown finite is assumed to keep (see numberFacts): a bound below which
// any value is finite.
const ASSUMED_BITS = 512;
const LIBRARY_READS = new Set(['log', 'info', 'warn', 'error', 'debug', 'dir', 'table', 'stringify', 'from', 'isArray', 'String',
  'max', 'min', 'includes', 'indexOf', 'lastIndexOf', 'inspect', 'format', 'isDeepStrictEqual', 'structuredClone', 'is']);

export function createBounds({ checker, isLibrary, sourceFiles }) {
  let rows;
  const rowsOf = declaration => (rows ??= createRowLengths({ checker, sourceFiles, strip, outermost, symbolOf, functionOf,
    constantInteger, isWriteTarget, madeLengthOf: lengthOfNew, sameValue, isLibraryName, libraryReads: LIBRARY_READS }))(declaration);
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
  // (Asked for the same names over and over: each is resolved once.)
  const symbols = new Map();
  const symbolOf = node => {
    if (symbols.has(node)) return symbols.get(node);
    const symbol = checker.getSymbolAtLocation(node);
    const named = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    symbols.set(node, named);
    return named;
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
    // `grid[y]`, with `y` a name or a literal: an element of an array of arrays.
    if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
      const base = pathOf(node.expression);
      const argument = strip(node.argumentExpression);
      const value = literal(argument);
      if (!base) return undefined;
      if (isInteger(value) && value >= 0) return [...base, indexPart(value)];
      const symbol = ts.isIdentifier(argument) && symbolOf(argument);
      return symbol ? [...base, indexPart(symbol)] : undefined;
    }
    return undefined;
  }
  // The part of a path that names an element: one object for each index name or value.
  const indexParts = new Map();
  function indexPart(key) {
    if (!indexParts.has(key)) indexParts.set(key, { index: key });
    return indexParts.get(key);
  }
  const isIndexPart = part => typeof part === 'object' && part !== null && 'index' in part;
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

  // What a variable, parameter or private field always holds: an integer (or NaN or an
  // infinity, which no guard lets through), never negative, and `bits`, a bound on the size of
  // a value that is always a finite integer (|v| < 2^bits), or Infinity.
  //
  // The facts are shown by induction over the writes: each write keeps them, given that the
  // value it reads keeps them. So while a declaration's facts are being worked out, a read of it
  // assumes them (and a size of ASSUMED_BITS); facts worked out on that assumption for other
  // declarations are not kept, as the assumption may turn out false.
  const facts = new Map();
  const computing = [];
  const NO_FACTS = { integer: false, nonNegative: false, bits: Infinity };
  function numberFacts(declaration) {
    if (facts.has(declaration)) return facts.get(declaration);
    const at = computing.findIndex(frame => frame.declaration === declaration);
    if (at >= 0) {
      for (let i = at + 1; i < computing.length; i++) computing[i].assumes = true;
      return { integer: true, nonNegative: true, bits: ASSUMED_BITS };
    }
    const frame = { declaration, assumes: false };
    computing.push(frame);
    let result;
    try {
      result = declarationFacts(declaration);
    } finally {
      computing.pop();
    }
    if (!frame.assumes) facts.set(declaration, result);
    return result;
  }
  function declarationFacts(declaration) {
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
        && isConst(declaration) && declaration.initializer && ts.isNewExpression(declaration.initializer)
        && ts.isIdentifier(declaration.initializer.expression) && declaration.initializer.expression.text === 'Map'
        && isLibraryName(declaration.initializer.expression) && !declaration.initializer.arguments?.length) {
      // A local empty map, never aliased or returned: its values are exactly
      // the arguments of its set calls. They may depend on earlier reads.
      const values = [];
      for (const reference of referencesOf(symbolOf(declaration.name), declaration.name)) {
        const member = outermost(reference).parent;
        const call = member.parent;
        if (!ts.isPropertyAccessExpression(member) || !ts.isCallExpression(call) || call.expression !== member
            || !['get', 'set', 'has', 'delete', 'clear'].includes(member.name.text)) return NO_FACTS;
        if (member.name.text === 'set') {
          if (!ts.isExpressionStatement(call.parent) || call.arguments.length !== 2
              || call.arguments.some(ts.isSpreadElement) || !isNumber(call.arguments[1])) return NO_FACTS;
          values.push(call.arguments[1]);
        }
      }
      if (!values.length) return NO_FACTS;
      return { integer: values.every(value => isIntegral(value)), nonNegative: values.every(value => isNonNegative(value)),
        bits: Infinity };
    }
    if (ts.isFunctionDeclaration(declaration)) {
      // A private helper may return its running index to the next call.
      // Include the return in the same induction as the parameters and locals.
      const body = declaration.body;
      if (!body?.statements.length || !exits(body.statements.at(-1))) return NO_FACTS;
      const results = [];
      (function collect(node) {
        if (isFunction(node)) return;
        if (ts.isReturnStatement(node)) results.push(node.expression);
        else ts.forEachChild(node, collect);
      })(body);
      if (!results.length || results.some(value => !value || !isNumber(value))) return NO_FACTS;
      return { integer: results.every(value => isIntegral(value)), nonNegative: results.every(value => isNonNegative(value)),
        bits: Math.max(...results.map(value => bitsOf(value))) };
    }
    if (ts.isParameter(declaration)) {
      if (writesOf(declaration).length) return NO_FACTS;
      if (callbackIndex(declaration)) return { integer: true, nonNegative: true, bits: 32 };
      return callerFacts(declaration) ?? NO_FACTS;
    }
    if (indexLoop(declaration)) return writesOf(declaration).length ? NO_FACTS : { integer: true, nonNegative: true, bits: 32 };
    if (ts.isPropertyDeclaration(declaration)) return fieldFacts(declaration) ?? NO_FACTS;
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer) return NO_FACTS;
    const symbol = symbolOf(declaration.name);
    return valueFacts(declaration.initializer, isConst(declaration) ? [] : writesOf(declaration),
      node => ts.isIdentifier(strip(node)) && symbolOf(strip(node)) === symbol);
  }
  // The facts of the values a first value and its writes give: `same` tells a read of the
  // value being written (`x = x + 1` steps it).
  function valueFacts(initial, writes, same) {
    let integer = isIntegral(initial);
    let nonNegative = isNonNegative(initial);
    let bits = bitsOf(initial);
    // The largest step a write adds to or takes from the value: repeated, such steps stop
    // changing it long before it could reach an infinity (once it is 2^54 times the step).
    let step = -Infinity;
    // Whether a guarded decrement is relied on, which needs the value to be an integer.
    let guarded = false;
    for (const write of writes) {
      if (ts.isPrefixUnaryExpression(write) || ts.isPostfixUnaryExpression(write)) {
        // A decrement after a test that the value is not 0 keeps a count from 0 there.
        if (write.operator === K.MinusMinusToken) {
          if (guardedDecrement(write)) guarded = true;
          else nonNegative = false;
        }
        step = Math.max(step, 1);
        continue;
      }
      if (!ts.isBinaryExpression(write)) return NO_FACTS;
      const kind = write.operatorToken.kind;
      const right = write.right;
      const stepped = kind === K.EqualsToken ? steppedBy(right, same) : undefined;
      if (stepped) {
        integer &&= isIntegral(stepped.term) && isNumber(stepped.term);
        nonNegative &&= !stepped.down && isNonNegative(stepped.term);
        step = Math.max(step, bitsOf(stepped.term));
      } else if (kind === K.EqualsToken) {
        integer &&= isIntegral(right);
        nonNegative &&= isNonNegative(right);
        bits = Math.max(bits, bitsOf(right));
      } else if (kind === K.PlusEqualsToken || kind === K.MinusEqualsToken) {
        integer &&= isIntegral(right) && isNumber(right);
        nonNegative &&= kind === K.PlusEqualsToken && isNonNegative(right);
        step = Math.max(step, bitsOf(right));
      } else if (kind === K.AsteriskEqualsToken) {
        integer &&= isIntegral(right);
        nonNegative &&= isNonNegative(right);
        bits = Infinity;
      } else if ([K.BarEqualsToken, K.AmpersandEqualsToken, K.CaretEqualsToken, K.LessThanLessThanEqualsToken,
        K.GreaterThanGreaterThanEqualsToken].includes(kind)) {
        nonNegative &&= kind === K.AmpersandEqualsToken && isNonNegative(right);
        bits = Math.max(bits, 32);
      } else if (kind === K.GreaterThanGreaterThanGreaterThanEqualsToken) {
        // Always a non-negative integer below 2^32.
        bits = Math.max(bits, 32);
      } else return NO_FACTS;
    }
    if (step > -Infinity) bits = Math.max(bits, step + 55);
    return { integer, nonNegative: nonNegative && (integer || !guarded), bits: bits <= ASSUMED_BITS ? bits : Infinity };
  }
  // Whether `x--` (or `--this.x`) runs only where `x` was tested not to be 0: after
  // `if (x === 0) return;`, inside `if (x > 0)` or in `while (x > 0)`, with nothing between that
  // could change `x` (a call, or a write of a variable or property of that name).
  function guardedDecrement(write) {
    const operand = strip(write.operand);
    const property = ts.isPropertyAccessExpression(operand);
    if (!ts.isIdentifier(operand) && !(property && strip(operand.expression).kind === K.ThisKeyword)) return false;
    const name = property ? operand.name.text : operand.text;
    const read = node => {
      node = strip(node);
      return property ? ts.isPropertyAccessExpression(node) && node.name.text === name && strip(node.expression).kind === K.ThisKeyword
        : ts.isIdentifier(node) && symbolOf(node) === symbolOf(operand);
    };
    const changes = (node, before = Infinity) => {
      let found = false;
      (function scan(each) {
        if (found || each.pos >= before || isFunction(each)) return;
        const target = ts.isBinaryExpression(each) && ts.isAssignmentOperator(each.operatorToken.kind) ? each.left
          : (ts.isPrefixUnaryExpression(each) || ts.isPostfixUnaryExpression(each))
            && (each.operator === K.PlusPlusToken || each.operator === K.MinusMinusToken) && each !== write ? each.operand : undefined;
        if (target) {
          const at = strip(target);
          if (ts.isPropertyAccessExpression(at) ? at.name.text === name : ts.isIdentifier(at) && at.text === name) found = true;
          // (`this['top'] = 0`; a numeric key is an array element.)
          if (ts.isElementAccessExpression(at) && !(checker.getTypeAtLocation(at.argumentExpression).flags & ts.TypeFlags.NumberLike)) found = true;
          if (ts.isArrayLiteralExpression(at) || ts.isObjectLiteralExpression(at)) found = true;
        }
        if (ts.isCallExpression(each) || ts.isNewExpression(each) || ts.isAwaitExpression(each) || ts.isYieldExpression(each)
            || ts.isPropertyAccessExpression(each) && symbolOf(each.name)?.flags & ts.SymbolFlags.Accessor) found = true;
        ts.forEachChild(each, scan);
      })(node);
      return found;
    };
    // What a true test says: `x` is not 0 (`positive`); what a false one says (`zero`).
    const positive = test => {
      test = strip(test);
      if (read(test)) return true;
      if (!ts.isBinaryExpression(test)) return false;
      const kind = test.operatorToken.kind;
      if (kind === K.AmpersandAmpersandToken) return positive(test.left) || positive(test.right);
      const { left, right } = test;
      return read(left) && (kind === K.GreaterThanToken && literal(right) >= 0 || kind === K.GreaterThanEqualsToken && literal(right) >= 1
          || (kind === K.ExclamationEqualsEqualsToken || kind === K.ExclamationEqualsToken) && literal(right) === 0)
        || read(right) && (kind === K.LessThanToken && literal(left) >= 0 || kind === K.LessThanEqualsToken && literal(left) >= 1);
    };
    const zero = test => {
      test = strip(test);
      if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return read(test.operand);
      if (!ts.isBinaryExpression(test)) return false;
      const kind = test.operatorToken.kind;
      if (kind === K.BarBarToken) return zero(test.left) || zero(test.right);
      const { left, right } = test;
      return read(left) && ((kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken) && literal(right) === 0
        || kind === K.LessThanEqualsToken && literal(right) === 0 || kind === K.LessThanToken && literal(right) === 1);
    };
    let at = write;
    while (at.parent && !ts.isStatement(at)) at = at.parent;
    // (A step in a loop's own header runs again and again after the test.)
    if (ts.isIterationStatement(at, false) || changes(at, write.pos)) return false;
    for (let parent = at.parent; parent; at = parent, parent = at.parent) {
      if (ts.isBlock(parent)) {
        for (let index = parent.statements.indexOf(at) - 1; index >= 0; index--) {
          const earlier = parent.statements[index];
          if (ts.isIfStatement(earlier) && !earlier.elseStatement && exits(earlier.thenStatement) && zero(earlier.expression)
              && !changes(earlier.expression)) return true;
          if (changes(earlier)) return false;
        }
        if (isFunction(parent.parent)) return false;
        continue;
      }
      if (ts.isIfStatement(parent)) {
        if (changes(parent.expression)) return false;
        if (parent.thenStatement === at && positive(parent.expression)
            || parent.elseStatement === at && zero(parent.expression)) return true;
        continue;
      }
      return (ts.isWhileStatement(parent) || ts.isForStatement(parent)) && parent.statement === at
        && Boolean(ts.isForStatement(parent) ? parent.condition && positive(parent.condition) && !changes(parent.condition)
          : positive(parent.expression) && !changes(parent.expression));
    }
    return false;
  }
  // `x + d`, `d + x` or `x - d` of the value `x` being written: the step `d`.
  function steppedBy(node, same) {
    node = strip(node);
    if (!ts.isBinaryExpression(node) || !isNumber(node.left) || !isNumber(node.right)) return undefined;
    const kind = node.operatorToken.kind;
    if (kind === K.PlusToken && same(node.left)) return { term: node.right, down: false };
    if (kind === K.PlusToken && same(node.right)) return { term: node.left, down: false };
    if (kind === K.MinusToken && same(node.left)) return { term: node.right, down: true };
    return undefined;
  }

  // The references of a declared name anywhere in the program (but its declaration).
  let references;
  function referencesOf(symbol, name) {
    if (!references) {
      references = new Map();
      for (const file of sourceFiles()) {
        (function scan(node) {
          if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)
            || ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) {
            const named = symbolOf(node);
            if (named && !references.has(named)) references.set(named, []);
            if (named) references.get(named).push(node);
          }
          ts.forEachChild(node, scan);
        })(file);
      }
    }
    return (references.get(symbol) ?? []).filter(node => node !== name);
  }
  // The expression a reference stands for: the name, or the property access it names.
  const referenceSite = node => outermost(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
    || ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node ? node.parent : node);

  // A parameter of a function that the program only calls directly (a function declaration that
  // is not exported, or a `#private` method): what every call passes it.
  function callerFacts(parameter) {
    const fn = parameter.parent;
    if (parameter.dotDotDotToken || parameter.questionToken || !ts.isIdentifier(parameter.name) || !fn.body) return undefined;
    const exported = fn.modifiers?.some(m => m.kind === K.ExportKeyword || m.kind === K.DefaultKeyword);
    if (!(ts.isFunctionDeclaration(fn) && fn.name && !exported || ts.isMethodDeclaration(fn) && ts.isPrivateIdentifier(fn.name))) return undefined;
    const symbol = symbolOf(fn.name);
    if (!symbol || symbol.declarations?.length !== 1) return undefined;
    const position = fn.parameters.indexOf(parameter);
    let integer = true;
    let nonNegative = true;
    let bits = 0;
    for (const reference of referencesOf(symbol, fn.name)) {
      const site = referenceSite(reference);
      const call = site.parent;
      if (!ts.isCallExpression(call) || call.expression !== site || call.arguments.slice(0, position + 1).some(ts.isSpreadElement)) return undefined;
      let argument = call.arguments[position];
      if (!argument || ts.isIdentifier(strip(argument)) && strip(argument).text === 'undefined') argument = parameter.initializer;
      if (!argument || !isNumber(argument)) return undefined;
      integer &&= isIntegral(argument);
      nonNegative &&= isNonNegative(argument);
      bits = Math.max(bits, bitsOf(argument));
    }
    return { integer, nonNegative, bits };
  }

  // A field only its class can write (`#count`, or a `private` one that nothing reaches
  // otherwise), made with a value: what it holds, from its first value and every write of it in
  // the program (of any instance).
  function fieldFacts(declaration) {
    if (!declaration.initializer || declaration.questionToken || declaration.exclamationToken) return undefined;
    if (declaration.modifiers?.some(m => [K.StaticKeyword, K.DeclareKeyword, K.AbstractKeyword].includes(m.kind))) return undefined;
    if (!ts.isPrivateIdentifier(declaration.name) && !hiddenField(declaration)) return undefined;
    const symbol = symbolOf(declaration.name);
    if (!symbol) return undefined;
    const writes = [];
    for (const reference of referencesOf(symbol, declaration.name)) {
      const site = referenceSite(reference);
      if (!isWriteTarget(site)) continue;
      const parent = site.parent;
      if (ts.isBinaryExpression(parent) && parent.left === site || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) writes.push(parent);
      else return undefined;
    }
    const same = node => {
      node = strip(node);
      return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        && symbolOf(ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression) === symbol;
    };
    return valueFacts(declaration.initializer, writes, same);
  }
  // Whether a `private` field is reached only by its name: its class extends no other (whose
  // constructor could read it before it is made), no field made before it runs the program's
  // code, and nothing in the program writes properties by computed names on its instances or
  // through Object.assign and the like.
  function hiddenField(declaration) {
    const owner = declaration.parent;
    if (!ts.isIdentifier(declaration.name) || !declaration.modifiers?.some(m => m.kind === K.PrivateKeyword)) return false;
    if (!ts.isClassLike(owner) || owner.heritageClauses?.some(clause => clause.token === K.ExtendsKeyword)) return false;
    for (const member of owner.members) {
      if (member === declaration) break;
      if (ts.isPropertyDeclaration(member) && member.initializer && runsOtherCode(member.initializer)) return false;
    }
    const symbol = symbolOf(declaration.name);
    let reached = false;
    for (const file of sourceFiles()) {
      (function scan(node) {
        if (reached) return;
        if (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(strip(node.argumentExpression)) && !ts.isNumericLiteral(strip(node.argumentExpression))) {
          const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
          if (checker.getPropertyOfType(type, declaration.name.text) === symbol) reached = true;
        }
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
          && ['Object', 'Reflect'].includes(node.expression.text) && ['assign', 'defineProperty', 'defineProperties', 'set', 'setPrototypeOf'].includes(node.name.text)) reached = true;
        ts.forEachChild(node, scan);
      })(file);
    }
    return !reached;
  }
  // The field a property access names, when it is a field declared in the program.
  const fieldOf = node => {
    node = strip(node);
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return undefined;
    const declaration = symbolOf(node.name)?.valueDeclaration;
    return declaration && ts.isPropertyDeclaration(declaration) ? declaration : undefined;
  };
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
  // Only use facts about present entries. A bare get may return undefined.
  function storedFacts(node) {
    const access = ts.isBinaryExpression(node) && node.operatorToken.kind === K.QuestionQuestionToken ? strip(node.left) : node;
    if (!ts.isCallExpression(access) || !ts.isPropertyAccessExpression(access.expression)
        || access.expression.name.text !== 'get' || !ts.isIdentifier(access.expression.expression)) return NO_FACTS;
    if (access === node && !ts.isNonNullExpression(access.parent)) return NO_FACTS;
    const declaration = declarationOf(access.expression.expression);
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !ts.isNewExpression(declaration.initializer)) return NO_FACTS;
    const entry = numberFacts(declaration);
    if (access === node || !isNumber(node.right)) return access === node ? entry : NO_FACTS;
    return { integer: entry.integer && isIntegral(node.right), nonNegative: entry.nonNegative && isNonNegative(node.right) };
  }
  function isIntegral(node) {
    node = strip(node);
    if (storedFacts(node).integer) return true;
    const value = literal(node);
    if (value !== undefined) return isInteger(value);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return true;
    if (fieldOf(node)) return numberFacts(fieldOf(node)).integer;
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
    // `i++`, `--this.top`: a value the variable holds before or after.
    if (stepping(node)) return isIntegral(node.operand);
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
      if (returnedLiteral(node) !== undefined || callFacts(node).integer) return true;
    }
    return false;
  }
  // Whether a number is an integer, NaN or an infinity: what `Math.floor` gives for any number.
  function isRounded(node) {
    node = strip(node);
    if (isIntegral(node)) return true;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer && isRounded(declaration.initializer));
    }
    const method = ts.isCallExpression(node) ? mathCall(node) : undefined;
    if (method && MATH_INTEGER.has(method)) return node.arguments.length === 1 && !ts.isSpreadElement(node.arguments[0]);
    return (method === 'min' || method === 'max') && node.arguments.length > 0 && node.arguments.every(arg => !ts.isSpreadElement(arg) && isRounded(arg));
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
  function callFacts(call) {
    if (call.questionDotToken || !ts.isIdentifier(strip(call.expression))) return NO_FACTS;
    const fn = symbolOf(strip(call.expression))?.valueDeclaration;
    return fn && ts.isFunctionDeclaration(fn) && fn.body && !fn.asteriskToken && !fn.typeParameters
      && !fn.modifiers?.some(m => m.kind === K.AsyncKeyword) && !writesOf(fn).length ? numberFacts(fn) : NO_FACTS;
  }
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
  // `++` or `--` of a variable or of a field of `this`, whose facts cover what it yields.
  const stepping = node => (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
    && (ts.isIdentifier(strip(node.operand)) || Boolean(fieldOf(strip(node.operand))));
  function isNonNegative(node) {
    node = strip(node);
    if (storedFacts(node).nonNegative) return true;
    const value = literal(node);
    if (value !== undefined) return value >= 0;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return true;
    if (fieldOf(node)) return numberFacts(fieldOf(node)).nonNegative;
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
      // (The remainder has the sign of the dividend, or is NaN.)
      if (kind === K.PercentToken) return isNumber(node.left) && isNumber(node.right) && isNonNegative(node.left);
      if (kind === K.GreaterThanGreaterThanToken) return isNonNegative(node.left) && isIntegral(node.left) && isUint31(node.left);
      return false;
    }
    if (stepping(node)) return isNonNegative(node.operand);
    if (ts.isConditionalExpression(node)) return isNonNegative(node.whenTrue) && isNonNegative(node.whenFalse);
    if (ts.isCallExpression(node)) {
      if (returnedLiteral(node) !== undefined || callFacts(node).nonNegative) return true;
      const method = mathCall(node);
      const args = node.arguments;
      if (method === 'abs') return true;
      if (method && MATH_INTEGER.has(method)) return args.length === 1 && isNonNegative(args[0]);
      if (method === 'min') return args.length > 0 && args.every(arg => !ts.isSpreadElement(arg) && isNonNegative(arg));
      if (method === 'max') return args.some(arg => !ts.isSpreadElement(arg) && isNonNegative(arg)) && !args.some(ts.isSpreadElement);
    }
    return false;
  }
  // A bound on the size of an expression that is always a finite integer (|v| < 2^bits), or
  // Infinity when it may be a fraction, NaN or an infinity.
  function bitsOf(node) {
    node = strip(node);
    if (stepping(node)) return bitsOf(node.operand);
    const value = literal(node);
    if (value !== undefined) return Number.isInteger(value) ? Math.ceil(Math.log2(Math.abs(value) + 1)) : Infinity;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && hasLength(node.expression)) return 32;
    if (fieldOf(node)) return numberFacts(fieldOf(node)).bits;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return declaration ? numberFacts(declaration).bits : Infinity;
    }
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if ([K.BarToken, K.AmpersandToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken,
        K.GreaterThanGreaterThanGreaterThanToken].includes(kind)) return 32;
      if (!isNumber(node.left) || !isNumber(node.right)) return Infinity;
      const left = bitsOf(node.left);
      if (kind === K.PlusToken || kind === K.MinusToken) return Math.max(left, bitsOf(node.right)) + 1;
      if (kind === K.AsteriskToken) return left + bitsOf(node.right);
      // (A remainder by zero is NaN; by a finite number it is no larger than either.)
      if (kind === K.PercentToken) return left < Infinity && nonZero(node.right) ? Math.min(left, bitsOf(node.right)) : Infinity;
      return Infinity;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === K.TildeToken) return 32;
      if (node.operator === K.MinusToken || node.operator === K.PlusToken) return isNumber(node.operand) ? bitsOf(node.operand) : Infinity;
      return Infinity;
    }
    if (ts.isConditionalExpression(node)) return Math.max(bitsOf(node.whenTrue), bitsOf(node.whenFalse));
    if (ts.isCallExpression(node)) {
      const method = mathCall(node);
      const args = node.arguments;
      if (method && MATH_INTEGER.has(method)) return args.length === 1 ? realBits(args[0]) : Infinity;
      if (method === 'abs') return args.length === 1 ? bitsOf(args[0]) : Infinity;
      if (method === 'min' || method === 'max') return args.length && !args.some(ts.isSpreadElement) ? Math.max(...args.map(bitsOf)) : Infinity;
      if (ts.isPropertyAccessExpression(strip(node.expression)) && SEARCHES.has(strip(node.expression).name.text)
        && hasLength(strip(node.expression).expression)) return 32;
      const returnedValue = returnedLiteral(node);
      if (returnedValue !== undefined) return Math.ceil(Math.log2(returnedValue + 1));
      return callFacts(node).bits;
    }
    return Infinity;
  }
  // A bound on the size of an expression that is always a finite number (the argument of
  // `Math.floor`): `Math.random()`, finite integers, and sums, products and divisions by a
  // literal of at least 1 of these.
  function realBits(node) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return Number.isFinite(value) ? Math.ceil(Math.log2(Math.abs(value) + 1)) : Infinity;
    if (ts.isCallExpression(node) && mathCall(node) === 'random' && !node.arguments.length) return 1;
    if (ts.isBinaryExpression(node) && isNumber(node.left) && isNumber(node.right)) {
      const kind = node.operatorToken.kind;
      if (kind === K.PlusToken || kind === K.MinusToken) return Math.max(realBits(node.left), realBits(node.right)) + 1;
      if (kind === K.AsteriskToken) return realBits(node.left) + realBits(node.right);
      if (kind === K.SlashToken) return Math.abs(literal(node.right) ?? 0) >= 1 ? realBits(node.left) : Infinity;
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && isNumber(node.operand)) return realBits(node.operand);
    return bitsOf(node);
  }
  // Whether an expression has an array's or a string's length.
  function hasLength(node) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return checker.isArrayType(type) || checker.isTupleType(type) || Boolean(type.flags & ts.TypeFlags.StringLike);
  }
  // Whether a divisor is a finite number other than 0 where it is read: a literal, or the length
  // of an array (or a constant holding it) shown to be at least 1 there.
  function nonZero(node) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return value !== 0 && Number.isFinite(value);
    let length = node;
    let site = node;
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer) {
      length = strip(declaration.initializer);
      site = declaration.initializer;
    }
    if (!ts.isPropertyAccessExpression(length) || length.name.text !== 'length' || !hasLength(length.expression)) return false;
    const path = pathOf(length.expression);
    const regions = path && lengthFloor(path, site, 1);
    return Boolean(regions) && steady(regions, path);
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
      if (ts.isCallExpression(call) && call.expression === access && (reads ? READS_ONLY : KEEPS_LENGTH).has(parent.name.text)) {
        // (`a.sort()` gives the array itself: what is done with it counts too.)
        return RETURNS_ITSELF.has(parent.name.text) && !ts.isExpressionStatement(outermost(call).parent) ? useOf(call, reads) : 'keep';
      }
      return 'shrink';
    }
    if (isWriteTarget(site)) return 'escape';
    if (ts.isForOfStatement(parent) && parent.expression === site) return 'keep';
    if (ts.isSpreadElement(parent) && (ts.isArrayLiteralExpression(parent.parent) || ts.isCallExpression(parent.parent))) return 'keep';
    if (ts.isBinaryExpression(parent) && ![K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.CommaToken].includes(parent.operatorToken.kind)) return 'keep';
    if (ts.isTypeOfExpression(parent) || ts.isTemplateSpan(parent) || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return 'keep';
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return 'keep';
    // (An array is truthy: `a && x` never yields it.)
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.AmpersandAmpersandToken && parent.left === site
        || ts.isConditionalExpression(parent) && parent.condition === site) return 'keep';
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
  // A standalone arithmetic helper can run inside a counted write without
  // giving another name access to the destination array.
  const isolatedCalls = new Map();
  function arithmeticCall(call) {
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.arguments.some(ts.isSpreadElement)) return false;
    const fn = symbolOf(call.expression)?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || !ts.isSourceFile(fn.parent)
        || fn.asteriskToken || fn.modifiers?.some(m => m.kind === K.AsyncKeyword) || !isNumber(call)) return false;
    if (isolatedCalls.has(fn)) return isolatedCalls.get(fn);
    let safe = fn.parameters.every(parameter => ts.isIdentifier(parameter.name) && !parameter.initializer && !parameter.questionToken);
    (function visit(node) {
      if (!safe || ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node)) {
        const declaration = declarationOf(node);
        if (!declaration || !contains(fn, declaration)
            || !(isNumber(node) || ts.isParameter(declaration) && declaration.dotDotDotToken
              && ts.isForOfStatement(node.parent) && node.parent.expression === node)) safe = false;
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node) || isFunction(node)
          || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
          || node.kind === K.ThisKeyword || ts.isTaggedTemplateExpression(node)) safe = false;
      ts.forEachChild(node, visit);
    })(fn.body);
    isolatedCalls.set(fn, safe);
    return safe;
  }

  function runsOtherCode(region) {
    let found = false;
    (function scan(node) {
      if (found) return;
      if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isTaggedTemplateExpression(node)) found = true;
      else if (ts.isForOfStatement(node) && node.awaitModifier) found = true;
      else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && !libraryCall(node) && !arithmeticCall(node)) found = true;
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
    const isPrefix = found => Boolean(found) && found.length <= path.length && found.every((part, i) => part === path[i]);
    (function scan(node) {
      if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const found = pathOf(node);
        if (isPrefix(found)) {
          if (found.length === path.length) {
            // (An identifier inside the path's own property access is the same use.)
            if (!(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) exact.push(node);
            return;
          }
          // (A use through which the path goes on is counted there.)
          const access = outermost(node).parent;
          const on = (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) && outermost(access.expression) === outermost(node);
          if (!on || !isPrefix(pathOf(access)) || isWriteTarget(outermost(node))) prefixes.push(node);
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
      // Neither the declaration's own name nor returning the array directly
      // gives another function access to the array while this function runs.
      if (use === declaration.name || ts.isReturnStatement(outermost(use).parent) && functionOf(use) === owner) return true;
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

  // Whether nothing in the regions can shorten the array. (`exempt` is the `a.length` a length
  // change being proved sets, which does not count.)
  let exempt;
  function steady(regions, path) {
    const alone = isolated(path);
    return regions.every(region => {
      const { exact, prefixes } = pathUses(region, path);
      if (prefixes.some(use => isWriteTarget(outermost(use)))) return false;
      if (exact.some(use => useOf(use) !== 'keep' && outermost(use).parent !== exempt)) return false;
      if (path.some(isIndexPart) && !sameElement(region, path, prefixes)) return false;
      return alone || !runsOtherCode(region) && !shortensAlias(region, path);
    });
  }
  // Whether a path through elements (`grid[y]`) names the same array throughout a region: its
  // index names do not change there, and the arrays it is read from are only read (no element
  // replaced, no `sort`, `reverse`, `fill`, `unshift` or other change that moves elements).
  function sameElement(region, path, prefixes) {
    for (const part of path) {
      if (!isIndexPart(part) || typeof part.index === 'number') continue;
      const declaration = part.index.valueDeclaration;
      if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) || ts.isBindingElement(declaration))) return false;
      if (!isConst(declaration) && writesOf(declaration).some(write => contains(region, write))) return false;
    }
    return prefixes.every(use => {
      const found = pathOf(use);
      if (!found || !isIndexPart(path[found.length])) return true;
      const site = outermost(use);
      const access = site.parent;
      if (ts.isElementAccessExpression(access) && access.expression === site) return !isWriteTarget(outermost(access));
      return useOf(use, true) === 'keep';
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
    // (Through elements, also a change that moves or replaces the elements of any array.)
    const indexed = path.some(isIndexPart);
    const changes = indexed ? ['pop', 'shift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'unshift'] : ['pop', 'shift', 'splice'];
    (function scan(node) {
      if (found) return;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression))
        && changes.includes(strip(node.expression).name.text) && !own(strip(node.expression).expression)) found = true;
      else if (ts.isPropertyAccessExpression(node) && isWriteTarget(outermost(node))) {
        const name = node.name.text;
        if (node !== exempt && (name === 'length' ? !own(node.expression) : name === path[path.length - 1])) found = true;
      } else if (indexed && ts.isElementAccessExpression(node) && isWriteTarget(outermost(node))) {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
        const members = type.isUnion() ? type.types : [type];
        if (members.some(member => checker.isArrayType(member) || checker.isTupleType(member)
          || member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive))) found = true;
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
  // A number written as a sum of values that never change (constants, parameters never assigned,
  // `readonly` fields of `this`, the length of such a string) and an integer: what each side of
  // `j <= b.length` and `new Array(b.length + 1)` come to.
  function stableSum(node) {
    node = strip(node);
    const whole = constantInteger(node);
    if (whole !== undefined) return { terms: new Map(), constant: whole };
    const term = key => ({ terms: new Map([[key, 1]]), constant: 0 });
    const unchanged = declaration => Boolean(declaration) && (isConst(declaration) || !writesOf(declaration).length);
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return unchanged(declaration) ? term(declaration) : undefined;
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const base = strip(node.expression);
      if (node.name.text === 'length' && ts.isIdentifier(base) && checker.getTypeAtLocation(base).flags & ts.TypeFlags.StringLike) {
        const declaration = declarationOf(base);
        return unchanged(declaration) ? term(lengthTerm(declaration)) : undefined;
      }
      const field = readonlyField(node);
      return field ? term(field) : undefined;
    }
    if (!ts.isBinaryExpression(node) || ![K.PlusToken, K.MinusToken].includes(node.operatorToken.kind)
        || !isNumber(node.left) || !isNumber(node.right)) return undefined;
    const left = stableSum(node.left);
    const right = stableSum(node.right);
    if (!left || !right) return undefined;
    const sign = node.operatorToken.kind === K.PlusToken ? 1 : -1;
    const terms = new Map(left.terms);
    for (const [key, count] of right.terms) terms.set(key, (terms.get(key) ?? 0) + sign * count);
    return { terms, constant: left.constant + sign * right.constant };
  }
  const lengthTerms = new Map();
  const lengthTerm = declaration => lengthTerms.get(declaration) ?? (lengthTerms.set(declaration, { declaration }), lengthTerms.get(declaration));
  // The `readonly` property of the class that `this.name` reads.
  function readonlyField(node) {
    if (strip(node.expression).kind !== K.ThisKeyword) return undefined;
    const declaration = symbolOf(node.name)?.valueDeclaration;
    return declaration && (ts.isPropertyDeclaration(declaration) || ts.isParameter(declaration))
      && declaration.modifiers?.some(m => m.kind === K.ReadonlyKeyword) && !assignedName(declaration.name.text) ? declaration : undefined;
  }
  // Whether any statement assigns a property of this name (a constructor assigning the field
  // again, or a write through another type).
  let assignedNames;
  function assignedName(name) {
    if (!assignedNames) {
      assignedNames = new Set();
      const target = node => {
        node = strip(node);
        if (ts.isPropertyAccessExpression(node)) assignedNames.add(node.name.text);
      };
      for (const file of sourceFiles()) {
        if (file.isDeclarationFile) continue;
        (function scan(node) {
          if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target(node.left);
          if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target(node.operand);
          ts.forEachChild(node, scan);
        })(file);
      }
    }
    return assignedNames.has(name);
  }
  // `made - bound` where it is the same whatever the values are.
  function difference(made, bound) {
    const left = stableSum(made);
    const right = left && stableSum(bound);
    if (!right) return undefined;
    for (const key of new Set([...left.terms.keys(), ...right.terms.keys()])) {
      if ((left.terms.get(key) ?? 0) !== (right.terms.get(key) ?? 0)) return undefined;
    }
    return left.constant - right.constant;
  }
  // The least value of a length such as `n + 1`, `n` never negative.
  function leastLength(node) {
    const sum = stableSum(node);
    if (!sum) return undefined;
    for (const [key, count] of sum.terms) {
      if (count < 0) return undefined;
      const declaration = key.declaration ? undefined : key;
      if (declaration && !(numberFacts(declaration).integer && numberFacts(declaration).nonNegative)) return undefined;
    }
    return sum.constant;
  }
  // Whether `bound` never exceeds the array's length while it is not shortened: how much longer
  // the array is (`slack`), and from where that holds.
  function boundedBy(bound, path, site) {
    const match = lengthMatches(bound, path, site);
    if (match) return { from: match.from, slack: 0 };
    const made = madeLength(path, site);
    if (!made) return undefined;
    if (made.count !== undefined) {
      const value = constantInteger(bound);
      return value !== undefined && value <= made.count ? { from: made.from, slack: made.count - value } : undefined;
    }
    const slack = made.length && difference(made.length, bound);
    return slack >= 0 ? { from: made.from, slack } : undefined;
  }

  // The length a local array is made with: a literal count, or the length expression.
  // Whether every name an expression reads was declared around the grid and is never assigned.
  function sameForEveryRow(node, grid) {
    let same = true;
    (function scan(each) {
      if (ts.isIdentifier(each) && !(ts.isPropertyAccessExpression(each.parent) && each.parent.name === each)) {
        const declaration = declarationOf(each);
        if (!declaration || isLibrary(declaration.getSourceFile())) return;
        let scope = declaration.parent;
        while (scope && !ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope) && !ts.isForStatement(scope)
            && !ts.isForOfStatement(scope) && !ts.isForInStatement(scope) && !ts.isModuleBlock(scope) && !ts.isCaseClause(scope)) scope = scope.parent;
        const around = scope && (scope.getSourceFile() !== grid.getSourceFile() ? ts.isSourceFile(scope) : contains(scope, grid));
        if (!around || !isConst(declaration) && writesOf(declaration).length) same = false;
      }
      ts.forEachChild(each, scan);
    })(node);
    return same;
  }

  function madeLength(path, site) {
    // A row of an array of arrays (src/row-lengths.mjs).
    if (path.length === 2 && isIndexPart(path[1]) && path[0] !== 'this') {
      const rows = rowsOf(path[0].valueDeclaration);
      if (!rows) return undefined;
      // Rows made one by one have one length only where it is not computed anew for each.
      const length = rows.length && sameForEveryRow(rows.length, path[0].valueDeclaration) ? rows.length : undefined;
      return length || rows.count !== undefined ? { from: undefined, ...rows, length } : undefined;
    }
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
    const length = lengthOfNew(init);
    if (!length) return undefined;
    // A literal or constant count that is an array length; Array.from takes ToLength of it.
    const value = constantInteger(length);
    if (value !== undefined) return value >= 0 ? { from, count: value, length } : undefined;
    return literal(length) === undefined ? { from, length } : undefined;
  }
  // The length expression of `new Array(n).fill(v)` or `Array.from({ length: n }, f)`.
  function lengthOfNew(init) {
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
    return length;
  }
  // The value of a length written as integer literals and constants of them (`n + 1`, `3 * w`).
  function constantInteger(node, seen = new Set()) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return Number.isSafeInteger(value) ? value : undefined;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      if (!declaration || seen.has(declaration) || !isConst(declaration) || !ts.isVariableDeclaration(declaration)
          || !ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
      seen.add(declaration);
      return constantInteger(declaration.initializer, seen);
    }
    if (!ts.isBinaryExpression(node)) return undefined;
    const left = constantInteger(node.left, new Set(seen));
    const right = constantInteger(node.right, new Set(seen));
    if (left === undefined || right === undefined) return undefined;
    const kind = node.operatorToken.kind;
    const result = kind === K.PlusToken ? left + right : kind === K.MinusToken ? left - right : kind === K.AsteriskToken ? left * right : undefined;
    return result !== undefined && Number.isSafeInteger(result) ? result : undefined;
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
  let aliases;
  function group(root) {
    if (groups.has(root)) return groups.get(root);
    const members = new Set([root]);
    groups.set(root, members);
    if (!aliases) {
      aliases = [];
      for (const file of sourceFiles()) {
        (function scan(node) {
          if (ts.isVariableDeclaration(node) && isConst(node) && ts.isIdentifier(node.name) && node.initializer && ts.isIdentifier(strip(node.initializer))) aliases.push(node);
          ts.forEachChild(node, scan);
        })(file);
      }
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
  // With `strict`, only `index < a.length` counts (not `index <= a.length`).
  function upperIn(test, index, path, site, negated = false, strict = false) {
    test = strip(test);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      return upperIn(test.left, index, path, site, negated, strict) ?? upperIn(test.right, index, path, site, negated, strict);
    }
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return upperIn(test.operand, index, path, site, !negated, strict);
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
    // `i + c` under `i < n` or `i <= n` of an array made long enough past `n`.
    const added = offset(index);
    if (added && (kind === K.LessThanToken || kind === K.LessThanEqualsToken) && atLeast(left, added.base)) {
      const match = boundedBy(right, path, site);
      if (match && match.slack >= added.constant - (kind === K.LessThanToken ? 1 : 0) + (strict ? 1 : 0)) return match;
    }
    if (kind === K.LessThanToken) {
      // `i < a.length`, or `j < a.length` with j a literal at least the index.
      if (!atLeast(left, index)) return undefined;
      return boundedBy(right, path, site);
    }
    if (kind === K.LessThanEqualsToken) {
      // `i <= a.length` (inside or at the end), `i <= a.length - c`, or `i + c <= a.length`;
      // `i <= n` of an array made longer than `n`.
      if (atLeast(left, index)) {
        const match = boundedBy(right, path, site);
        if (match && (!strict || match.slack >= 1)) return match;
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
  // `i + c` (c a positive integer literal) as `i` and `c`.
  function offset(index) {
    index = strip(index);
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.PlusToken) return undefined;
    const constant = literal(index.right);
    const base = strip(index.left);
    return constant >= 1 && isInteger(constant) && ts.isIdentifier(base) && isNumber(base) ? { base, constant } : undefined;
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

  // Whether a loop may end other than by its test: a `break` of it (or any labeled `break`).
  function breaksOut(loop) {
    let found = false;
    (function scan(node, nested) {
      if (found || isFunction(node)) return;
      if (ts.isBreakStatement(node) && (node.label || !nested)) found = true;
      const inner = nested || node !== loop.statement && (ts.isIterationStatement(node, false) || ts.isSwitchStatement(node));
      ts.forEachChild(node, child => scan(child, inner));
    })(loop.statement, false);
    return found || ts.isLabeledStatement(loop.parent);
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
          // A loop that ends only when its test is false (`while (a.length <= i) a.push(0);`).
          const test = ts.isWhileStatement(statement) ? statement.expression : ts.isForStatement(statement) ? statement.condition : undefined;
          if (test && !breaksOut(statement)) found.push({ test, negated: true, regions: between(statement, site) });
        }
      }
    }
    return found;
  }

  // The proof that `index < a.length` (and `index >= 0`) holds at the write: the regions that
  // must not shorten the array, or undefined.
  function inside(index, path, site, strict = false) {
    index = counted(index);
    const declaration = ts.isIdentifier(index) ? declarationOf(index) : undefined;
    let upper;
    // An index variable must hold, at the write, what the guard tested (also the `i` of `i + c`).
    const added = offset(index);
    const moving = declaration ?? (added && declarationOf(added.base));
    const unchanged = regions => !moving || isConst(moving) || !assignedIn(regions, moving, site);
    // (`Math.floor(n)` may be infinite, which the tests against the length and zero rule out.)
    let integral = isRounded(index);
    let lower = integral && isNonNegative(index);
    // An integral value may still be NaN, which only a test read as true (or a finite value)
    // rules out: `if (i >= a.length) return;` lets NaN through.
    let number = bitsOf(index) < Infinity;
    if (!integral) {
      // `Number.isInteger(i)` tested.
      if (!declaration) return undefined;
      integral = guards(site).some(guard => unchanged(guard.regions) && integerIn(guard.test, index, guard.negated));
      if (!integral) return undefined;
      number = true;
    }
    // A search result of the same array, or an iteration index of it.
    let searched = false;
    if (declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer && functionOf(declaration) === functionOf(site)) {
      const init = strip(declaration.initializer);
      if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(strip(init.expression)) && SEARCHES.has(strip(init.expression).name.text)
        && isPath(strip(init.expression).expression, path) && checker.isArrayType(checker.getNonNullableType(checker.getTypeAtLocation(strip(init.expression).expression)))) {
        searched = true;
        number = true;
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
        number = true;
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
      // (Or it starts below the length: `let w = cap` of an array made `cap + 1` long.)
      let match = falls && ts.isBinaryExpression(init) && init.operatorToken.kind === K.MinusToken && literal(init.right) >= 1
        ? lengthMatches(init.left, path, loop) : undefined;
      if (falls && !match) {
        const below = boundedBy(init, path, loop);
        if (below && below.slack >= (strict ? 1 : 0)) match = below;
      }
      if (match && !crosses(loop, site)) upper ??= { regions: [loop, ...(match.from ? between(match.from, loop) : [])] };
    }
    for (const guard of guards(site)) {
      // The variable must not change between the test and the write.
      if (!unchanged(guard.regions)) continue;
      if (!upper) {
        const match = upperIn(guard.test, index, path, site, guard.negated, strict);
        if (match) upper = { regions: [...guard.regions, ...(match.from ? between(match.from, site) : [])] };
        if (match && !guard.negated) number = true;
      }
      if (!lower && lowerIn(guard.test, index, searched, guard.negated)) {
        lower = true;
        if (!guard.negated) number = true;
      }
    }
    if (!upper || !lower || !number) return undefined;
    return upper.regions;
  }
  // The proof that the array has at least `count` elements at `site`: the regions that must not
  // shorten it, or undefined. From the length it is made with, the `push` statements before
  // the site, or a test of its length around it (`if (a.length > 0)`, `while (a.length >= 2)`,
  // `for (let i = 0; i < a.length; i++)`, an early exit `if (a.length === 0) return;`).
  function lengthFloor(path, site, count) {
    if (count <= 0) return [];
    const made = madeLength(path, site);
    if (made?.count !== undefined && !made.from && made.count >= count) return [];
    if (lengthBefore(site, path) >= count) return [];
    for (const guard of guards(site)) {
      const found = floorIn(guard.test, path, site, guard.negated);
      if (found && found.count >= count) return [...guard.regions, ...(found.from ? between(found.from, site) : [])];
    }
    return undefined;
  }
  // The least length a test (or each part of a `&&` test) shows the array has, and from where.
  // `negated` reads the test as false.
  function floorIn(test, path, site, negated = false) {
    test = strip(test);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
      const left = floorIn(test.left, path, site, negated);
      const right = floorIn(test.right, path, site, negated);
      return !left || right && right.count > left.count ? right : left;
    }
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return floorIn(test.operand, path, site, !negated);
    // The array's length (not a literal, which only bounds it from above).
    const length = node => literal(node) === undefined ? lengthMatches(node, path, site) : undefined;
    const at = (match, count) => match && { count, from: match.from };
    if (!negated && length(test)) return at(length(test), 1);
    if (!ts.isBinaryExpression(test)) return undefined;
    let kind = test.operatorToken.kind;
    let { left, right } = test;
    if (kind === K.GreaterThanToken || kind === K.GreaterThanEqualsToken) {
      [left, right] = [right, left];
      kind = kind === K.GreaterThanToken ? K.LessThanToken : K.LessThanEqualsToken;
    }
    if (negated) {
      // `x < y` false is `y <= x`, and `x <= y` false is `y < x`; `!==` false is `===`.
      if (kind === K.LessThanToken) [left, right, kind] = [right, left, K.LessThanEqualsToken];
      else if (kind === K.LessThanEqualsToken) [left, right, kind] = [right, left, K.LessThanToken];
      else if (kind === K.ExclamationEqualsEqualsToken || kind === K.ExclamationEqualsToken) kind = K.EqualsEqualsEqualsToken;
      else if (kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken) kind = K.ExclamationEqualsEqualsToken;
      else return undefined;
    }
    // The least value of the other side: a literal, or 0 for a value never negative.
    // (A test read as false lets NaN through: only a value that is never NaN counts then.)
    const least = node => {
      const value = literal(node);
      if (value !== undefined) return value;
      return isNonNegative(node) && (!negated || bitsOf(node) < Infinity) ? 0 : undefined;
    };
    if (kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken) {
      const value = literal(right) ?? literal(left);
      const match = length(literal(right) !== undefined ? left : right);
      return isInteger(value) && value > 0 ? at(match, value) : undefined;
    }
    if (kind === K.ExclamationEqualsEqualsToken || kind === K.ExclamationEqualsToken) {
      if (literal(right) === 0) return at(length(left), 1);
      if (literal(left) === 0) return at(length(right), 1);
      return undefined;
    }
    // `x < a.length` makes the length more than x (an integer above it), `x <= a.length` at least x.
    const value = least(left);
    if (value === undefined || Number.isNaN(value)) return undefined;
    if (kind === K.LessThanToken) return at(length(right), Math.floor(value) + 1);
    if (kind === K.LessThanEqualsToken) return at(length(right), Math.ceil(value));
    return undefined;
  }
  // `a.length - k` (or `n - k`, `n` a constant holding the length) with the array at least k
  // long, or `a.length - 1 - i` with `i` inside the array: the regions of the proof.
  function fromEnd(index, path, site) {
    index = strip(index);
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.MinusToken) return undefined;
    // The terms taken from the length: `L - 1 - i`, `L - i - 1`, `L - (i + 1)`.
    const terms = [];
    let base = index;
    while (ts.isBinaryExpression(base) && base.operatorToken.kind === K.MinusToken) {
      terms.push(base.right);
      base = strip(base.left);
    }
    const flat = [];
    for (const term of terms) {
      const part = strip(term);
      if (ts.isBinaryExpression(part) && part.operatorToken.kind === K.PlusToken) flat.push(part.left, part.right);
      else flat.push(part);
    }
    const count = flat.filter(term => literal(term) !== undefined).reduce((sum, term) => sum + literal(term), 0);
    const names = flat.filter(term => literal(term) === undefined);
    const match = literal(base) === undefined ? lengthMatches(base, path, site) : undefined;
    if (!match || !isInteger(count) || flat.some(term => literal(term) !== undefined && !(literal(term) >= 0))) return undefined;
    const fromMatch = match.from ? between(match.from, site) : [];
    if (!names.length) {
      const regions = count >= 1 ? lengthFloor(path, site, count) : undefined;
      return regions && [...regions, ...fromMatch];
    }
    if (names.length !== 1 || count !== 1 || !ts.isIdentifier(strip(names[0]))) return undefined;
    const regions = inside(strip(names[0]), path, site, true);
    return regions && [...regions, ...fromMatch];
  }
  // `x % a.length` (or `% n`, `n` a constant holding the length, or a literal no greater than
  // the length) with `x` a finite integer never negative and the array not empty: the regions.
  function ring(index, path, site) {
    index = strip(index);
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.PercentToken) return undefined;
    const match = lengthMatches(index.right, path, site);
    if (!match || !(bitsOf(index.left) < Infinity) || !isNonNegative(index.left)) return undefined;
    const fromMatch = match.from ? between(match.from, site) : [];
    const value = literal(index.right);
    if (value !== undefined) return isInteger(value) && value >= 1 ? fromMatch : undefined;
    const regions = lengthFloor(path, site, 1);
    return regions && [...regions, ...fromMatch];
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
    return selfAsserted(access) || Boolean(path) && readFirst(access, path) || indexProven(access);
  }
  function indexProven(access) {
    const path = pathOf(access.expression);
    const index = strip(access.argumentExpression);
    if (path && (isLength(index, path) || lengthPlus(index, path))) return true;
    if (indexValued(index, access)) return true;
    const end = path && (fromEnd(index, path, access) ?? ring(index, path, access));
    return Boolean(end) && steady([...end, access.argumentExpression], path);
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

  // `for (let i = 0; ...; i++) { ...; out[i] = v; ... }` overwrites an element or
  // appends on every pass. The initial length need not be known.
  function appendingLoop(access, path, write) {
    // The counter, or the counter a literal more or less (`sums[i + 1]`, `out[i - 1]`).
    let index = strip(access.argumentExpression);
    let shift = 0;
    if (ts.isBinaryExpression(index) && [K.PlusToken, K.MinusToken].includes(index.operatorToken.kind)
        && isInteger(literal(index.right)) && ts.isIdentifier(strip(index.left)) && isNumber(index.left)) {
      shift = index.operatorToken.kind === K.PlusToken ? literal(index.right) : -literal(index.right);
      index = strip(index.left);
    }
    if (!ts.isIdentifier(index) || path[path.length - 1] === 'this') return false;
    if (!ts.isBinaryExpression(write) || write.operatorToken.kind !== K.EqualsToken || write.left !== outermost(access)) return false;
    const statement = outermost(write).parent;
    if (!ts.isExpressionStatement(statement)) return false;
    const body = statement.parent;
    const loop = ts.isBlock(body) ? body.parent : body;
    if (!ts.isForStatement(loop) || loop.statement !== (ts.isBlock(body) ? body : statement)) return false;
    // The loop's own counter, up by one, changed only by the loop, writing from an index inside
    // the array or at its end.
    const list = loop.initializer;
    if (!list || !ts.isVariableDeclarationList(list) || list.declarations.length !== 1) return false;
    const counter = list.declarations[0];
    const first = ts.isIdentifier(counter.name) && symbolOf(counter.name) === symbolOf(index) && literal(counter.initializer ?? index);
    const least = isInteger(first) ? first + shift : -1;
    if (least < 0) return false;
    const step = loop.incrementor && strip(loop.incrementor);
    const steps = step && ((ts.isPrefixUnaryExpression(step) || ts.isPostfixUnaryExpression(step)) && step.operator === K.PlusPlusToken
      || ts.isBinaryExpression(step) && step.operatorToken.kind === K.PlusEqualsToken && literal(step.right) === 1);
    if (!steps || symbolOf(strip(ts.isBinaryExpression(step) ? step.left : step.operand)) !== symbolOf(index)
        || writesOf(counter).some(other => other !== step && other !== loop.incrementor)) return false;
    // No `continue` may skip the write.
    let skips = false;
    (function scan(node, inner) {
      if (skips || isFunction(node)) return;
      if (ts.isContinueStatement(node) && (node.label || !inner)) skips = true;
      const nested = inner || node !== loop.statement && ts.isIterationStatement(node, false);
      ts.forEachChild(node, child => scan(child, nested));
    })(loop.statement, false);
    if (skips) return false;
    // This also covers parameters if nothing can shorten them through another name.
    if (least === 0 && steady([loop], path)) return true;
    // Otherwise require a fresh array in the block of the loop, only appended to until the loop.
    if (path.length !== 1 || path[0] === 'this') return false;
    const declaration = path[0].valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    const init = strip(declaration.initializer);
    if (!fresh(init)) return false;
    const holder = declaration.parent.parent;
    if (!ts.isVariableStatement(holder) || holder.parent !== loop.parent || !('statements' in loop.parent)) return false;
    const statements = loop.parent.statements;
    const from = statements.indexOf(holder);
    const to = statements.indexOf(loop);
    if (from < 0 || to <= from) return false;
    // The length the array has at least when the loop starts: that of its literal, and what the
    // statements before the loop append.
    let length = ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement) ? init.elements.length : 0;
    for (const other of statements.slice(from + 1, to)) {
      if (!pathUses(other, path).exact.length) continue;
      const grown = appended(other, path, length);
      if (grown === undefined) return false;
      length = grown;
    }
    if (least > length) return false;
    if (holder.declarationList.declarations.some(other => other !== declaration && other.initializer && pathUses(other.initializer, path).exact.length)) return false;
    // In the loop, the array is only read, but for this write.
    const { exact, prefixes } = pathUses(loop, path);
    if (prefixes.length) return false;
    if (!exact.every(use => use === strip(access.expression) || outermost(use) === outermost(access.expression) || useOf(use, true) === 'keep')) return false;
    return isolated(path) || !runsOtherCode(loop);
  }

  // The length an array of at least `length` elements has at least after a statement that sets an
  // element inside it or at its end, or pushes to it; undefined for any other use of it.
  function appended(statement, path, length) {
    if (!ts.isExpressionStatement(statement)) return undefined;
    const expression = strip(statement.expression);
    const own = node => {
      const other = pathOf(node);
      return Boolean(other) && samePath(other, path);
    };
    const unused = node => !pathUses(node, path).exact.length;
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.EqualsToken) {
      const target = strip(expression.left);
      if (!ts.isElementAccessExpression(target) || !own(target.expression) || !unused(expression.right)) return undefined;
      const at = literal(target.argumentExpression);
      return isInteger(at) && at >= 0 && at <= length ? Math.max(length, at + 1) : undefined;
    }
    if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)
        || expression.expression.name.text !== 'push' || !own(expression.expression.expression)
        || expression.arguments.some(argument => ts.isSpreadElement(argument) || !unused(argument))) return undefined;
    return length + expression.arguments.length;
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

  // Reads that a non-null assertion proved present. Compiled code panics at `a[e]!` unless the
  // array has that element (the documented difference for a failed assertion), so after it a
  // write at `e`, or at `e + 1`, lands inside the array or at its end.
  //
  // An index as a sum of variables and a constant (`i`, `j + 1`, `lo + k - 1`), or undefined.
  function linear(node) {
    node = strip(node);
    const value = literal(node);
    if (value !== undefined) return isInteger(value) ? { terms: new Map(), constant: value } : undefined;
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return declaration && { terms: new Map([[declaration, 1]]), constant: 0 };
    }
    if (!ts.isBinaryExpression(node) || ![K.PlusToken, K.MinusToken].includes(node.operatorToken.kind)
        || !numeric(node.left) || !numeric(node.right)) return undefined;
    const left = linear(node.left);
    const right = linear(node.right);
    if (!left || !right) return undefined;
    const sign = node.operatorToken.kind === K.PlusToken ? 1 : -1;
    const terms = new Map(left.terms);
    for (const [declaration, count] of right.terms) terms.set(declaration, (terms.get(declaration) ?? 0) + sign * count);
    return { terms, constant: left.constant + sign * right.constant };
  }
  // Whether a write at `written` follows from a read at `read`: the same index, or one past it.
  const follows = (written, read) => written.terms.size === read.terms.size
    && [...written.terms].every(([declaration, count]) => read.terms.get(declaration) === count)
    && (written.constant === read.constant || written.constant === read.constant + 1);
  // Whether the value an assertion gives is one compiled code must unwrap where it stands: a
  // test or a conversion of `undefined` to text may continue without it.
  function unwrapped(node) {
    let site = node;
    while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
    const parent = site.parent;
    if (ts.isVariableDeclaration(parent)) return parent.initializer === site;
    if (ts.isArrayLiteralExpression(parent) || ts.isPropertyAssignment(parent) || ts.isReturnStatement(parent)) return true;
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === site || numeric(node);
    if (ts.isCallExpression(parent)) return parent.arguments.includes(site) && (numeric(node) || takesObject(parent, parent.arguments.indexOf(site)));
    if (ts.isPrefixUnaryExpression(parent)) return parent.operator === K.MinusToken || parent.operator === K.TildeToken || parent.operator === K.PlusToken;
    if (!ts.isBinaryExpression(parent)) return false;
    const kind = parent.operatorToken.kind;
    if (kind === K.EqualsToken) return parent.right === site;
    if ([K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.CommaToken, K.EqualsEqualsEqualsToken,
      K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(kind)) return false;
    return numeric(parent.left) && numeric(parent.right);
  }
  // Whether the program's own function that is called takes an object at `index`, never `undefined`: an
  // argument that is one is unwrapped before the call.
  function takesObject(call, index) {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    const parameter = declaration?.body && declaration.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.questionToken || parameter.initializer || !parameter.type
      || declaration.parameters.slice(0, index + 1).some(item => item.name.text === 'this')
      || call.arguments.slice(0, index).some(ts.isSpreadElement)) return false;
    const type = checker.getTypeFromTypeNode(parameter.type);
    const object = part => part.flags & ts.TypeFlags.Object && checker.getPropertiesOfType(part).length > 0 || part.isIntersection() && part.types.some(object);
    return (type.isUnion() ? type.types : [type]).every(object);
  }
  const numeric = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.NumberLike);
  };
  const caught = node => {
    for (let at = node; at.parent && !isFunction(at); at = at.parent) {
      if (ts.isTryStatement(at.parent) && at.parent.tryBlock === at && at.parent.catchClause) return true;
    }
    return false;
  };
  // The asserted reads of the array's elements that evaluating `node` certainly makes.
  function certainReads(node, path, found) {
    if (!node || ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isOptionalChain(node)) return found;
    if (ts.isConditionalExpression(node)) return certainReads(node.condition, path, found);
    if (ts.isBinaryExpression(node) && [K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken,
      K.AmpersandAmpersandEqualsToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken].includes(node.operatorToken.kind)) {
      return certainReads(node.left, path, found);
    }
    if (ts.isNonNullExpression(node)) {
      let read = node.expression;
      while (ts.isParenthesizedExpression(read)) read = read.expression;
      if (ts.isElementAccessExpression(read) && !read.questionDotToken && isPath(read.expression, path)
          && !isWriteTarget(outermost(read)) && unwrapped(node) && !caught(node)) found.push(read);
    }
    ts.forEachChild(node, child => { certainReads(child, path, found); });
    return found;
  }
  // What a statement certainly evaluates when it is reached.
  function entered(statement) {
    if (ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return [statement.expression];
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.map(declaration => declaration.initializer);
    if (ts.isIfStatement(statement) || ts.isWhileStatement(statement) || ts.isSwitchStatement(statement)) return [statement.expression];
    if (ts.isForStatement(statement)) return [statement.initializer && !ts.isVariableDeclarationList(statement.initializer) ? statement.initializer : undefined,
      ...(statement.initializer && ts.isVariableDeclarationList(statement.initializer) ? statement.initializer.declarations.map(d => d.initializer) : []),
      statement.condition];
    return [];
  }
  // Whether an asserted read before the write proves it: in the value the write stores, or in a
  // statement or condition the write cannot be reached without.
  function readFirst(access, path) {
    const written = linear(access.argumentExpression);
    if (!written || !path) return false;
    const owner = functionOf(access);
    const proves = (read, regions) => {
      const index = linear(read.argumentExpression);
      return index && follows(written, index)
        && ![...written.terms.keys()].some(declaration => !isConst(declaration)
          && writesOf(declaration).some(write => regions.some(region => contains(region, write))))
        && steady(regions, path);
    };
    const any = (expressions, regions) => expressions.some(expression =>
      certainReads(expression, path, []).some(read => proves(read, regions())));
    const site = outermost(access);
    const above = site.parent;
    let statement = access;
    while (statement.parent && !ts.isStatement(statement)) statement = statement.parent;
    if (ts.isBinaryExpression(above) && above.left === site && ts.isAssignmentOperator(above.operatorToken.kind)) {
      if (any([above.right], () => [statement])) return true;
    } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
        && statement.expression.operatorToken.kind === K.EqualsToken && contains(statement.expression.left, access)) {
      // A destructuring target: every value on the right is read before any is stored.
      if (any([statement.expression.right], () => [statement])) return true;
    }
    for (const guard of guards(access)) {
      if (definedIn(guard.test, path, guard.negated).some(read => functionOf(read) === owner
          && proves(read, [...guard.regions, ...between(read, access)]))) return true;
    }
    for (let child = statement, at = statement.parent; at && child !== owner; child = at, at = at.parent) {
      const test = ts.isIfStatement(at) && (at.thenStatement === child || at.elseStatement === child) ? at.expression
        : ts.isWhileStatement(at) && at.statement === child ? at.expression
          : ts.isForStatement(at) && at.statement === child ? at.condition : undefined;
      if (test && any([test], () => [at])) return true;
      const statements = ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at) ? at.statements : undefined;
      if (!statements) continue;
      for (let index = statements.indexOf(child) - 1; index >= 0; index--) {
        const before = statements[index];
        if (any(entered(before), () => between(before, access))) return true;
      }
      if (isFunction(at.parent ?? at)) break;
    }
    return false;
  }
  // The element reads a test shows are not `undefined` (with `negated`, a test that fails):
  // `a[e] !== undefined`, `a[e]` truthy, `a[e] === 'x'`, or the same of a `const` holding it.
  // A dense array finds a value only at an index inside it.
  function definedIn(test, path, negated = false) {
    test = strip(test);
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) return definedIn(test.operand, path, !negated);
    if (ts.isBinaryExpression(test)) {
      const kind = test.operatorToken.kind;
      if (kind === (negated ? K.BarBarToken : K.AmpersandAmpersandToken)) {
        return [...definedIn(test.left, path, negated), ...definedIn(test.right, path, negated)];
      }
      const equal = kind === K.EqualsEqualsEqualsToken || kind === K.EqualsEqualsToken;
      if (!equal && kind !== K.ExclamationEqualsEqualsToken && kind !== K.ExclamationEqualsToken) return [];
      const sides = [strip(test.left), strip(test.right)];
      const empty = side => side.kind === K.NullKeyword || ts.isIdentifier(side) && side.text === 'undefined';
      const value = side => ts.isLiteralExpression(side) || side.kind === K.TrueKeyword || side.kind === K.FalseKeyword;
      return sides.flatMap((side, at) => {
        const other = sides[1 - at];
        // Not `undefined`, or equal to a value.
        const strict = kind === K.EqualsEqualsEqualsToken || kind === K.ExclamationEqualsEqualsToken;
        const shows = equal === negated ? empty(other) && !(strict && other.kind === K.NullKeyword) : value(other);
        return shows ? elementRead(side, path) : [];
      });
    }
    return negated ? [] : elementRead(test, path);
  }
  // The read of an element of the array that an expression is: `a[e]`, or a `const` made of it.
  function elementRead(node, path) {
    const element = access => {
      access = strip(access);
      return ts.isElementAccessExpression(access) && !access.questionDotToken && isPath(access.expression, path)
        ? [access] : [];
    };
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (!declaration) return element(node);
    return ts.isVariableDeclaration(declaration) && isConst(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer
      ? element(declaration.initializer) : [];
  }
  // `a[i]! += v` and `a[i]!++`: the assertion is of the element the write stores.
  function selfAsserted(access) {
    let at = access;
    let asserted = false;
    while (at.parent && (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent))) {
      asserted ||= ts.isNonNullExpression(at.parent);
      at = at.parent;
    }
    const parent = at.parent;
    return asserted && !caught(access) && (ts.isBinaryExpression(parent) && parent.left === at
        && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.operatorToken.kind !== K.EqualsToken
      || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken));
  }

  // Whether an element write `a[i] = v` (the access `a[i]`) lands inside the array or at its end.
  function within(access) {
    const path = pathOf(access.expression);
    if (path && readFirst(access, path)) return true;
    // (Where the write's own assertion is all there is, an array that can hold holes keeps the
    // exact representation when its index is known to be one.)
    if (path && selfAsserted(access) && !indexProven(access)) return true;
    return provenWithin(access);
  }
  function provenWithin(access) {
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
      // `memo[1]` of an array made `n + 1` long with `n` never negative.
      if (made?.count === undefined && made?.length && !made.from && constant <= leastLength(made.length)) return true;
      if (made?.count === undefined && made?.length && made.from && constant <= leastLength(made.length)
          && steady([...between(made.from, access), ...after], path)) return true;
      if (constant <= lengthBefore(access, path) && steady(after, path)) return true;
    }
    const regions = inside(index, path, access);
    if (regions && steady([...regions, ...after], path)) return true;
    // Counted from the end of an array not empty enough, or a remainder by its length.
    const end = fromEnd(index, path, access) ?? ring(index, path, access);
    if (end && steady([...end, ...after, access.argumentExpression], path)) return true;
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
      // What runs in the statement holding the write before it (a test, an earlier operand), up
      // to the next block.
      for (let at = holder; at && at !== access && (at === holder || !levels.some(level => level.block === at)); ) {
        const next = childToward(at, access);
        if (!next) break;
        ts.forEachChild(at, child => {
          if (child.end <= next.pos && !steady([child], path)) count = 0;
        });
        at = next;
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
    const target = strip(ts.isBinaryExpression(node) ? node.left : node.operand ?? node);
    exempt = target;
    try {
      return lengthChange(node);
    } finally {
      exempt = undefined;
    }
  }
  function lengthChange(node) {
    // `a.length--` and `a.length -= k` of an array at least that long.
    const decrement = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operator === K.MinusMinusToken;
    if (decrement || ts.isBinaryExpression(node) && node.operatorToken.kind === K.MinusEqualsToken) {
      const target = strip(decrement ? node.operand : node.left);
      const count = decrement ? 1 : literal(node.right);
      const path = ts.isPropertyAccessExpression(target) && target.name.text === 'length' && pathOf(target.expression);
      if (!path || !isInteger(count) || count < 0) return false;
      const regions = lengthFloor(path, node, count);
      return Boolean(regions) && steady(decrement ? regions : [...regions, node.right], path);
    }
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== K.EqualsToken) return false;
    if (literal(node.right) === 0) return true;
    const target = strip(node.left);
    const path = ts.isPropertyAccessExpression(target) && pathOf(target.expression);
    if (!path) return false;
    const right = strip(node.right);
    // `a.length = a.length - k` of an array at least k long, or `a.length = i` with i from 0
    // to the length.
    const end = fromEnd(right, path, node);
    if (end && steady([...end, right], path)) return true;
    const kept = inside(right, path, node);
    if (kept && steady([...kept, right], path)) return true;
    const atMost = value => {
      const match = lengthMatches(value, path, node);
      return match && steady(match.from ? between(match.from, node) : [], path);
    };
    if (ts.isCallExpression(right) && mathCall(right) === 'min' && right.arguments.length > 0 && !right.arguments.some(ts.isSpreadElement)) {
      return right.arguments.every(arg => isIntegral(arg) && isNonNegative(arg)) && right.arguments.some(arg => atMost(arg));
    }
    return Boolean(atMost(right));
  }

  // Whether an element read `a[i]` is of an element the array has: the index is shown inside it
  // as for a write (but strictly), and nothing between the guard and the read shortens it.
  function reads(access) {
    const path = pathOf(access.expression);
    if (!path) return false;
    const index = strip(access.argumentExpression);
    const constant = isInteger(literal(index)) ? literal(index) : returnedLiteral(index);
    if (constant !== undefined && constant >= 0) {
      const made = madeLength(path, access);
      if (made?.count !== undefined && !made.from && constant < made.count) return true;
      if (constant < lengthBefore(access, path) && steady([], path)) return true;
    }
    const regions = inside(index, path, access, true);
    if (regions && steady(regions, path)) return true;
    const end = fromEnd(index, path, access) ?? ring(index, path, access);
    return Boolean(end) && steady([...end, access.argumentExpression], path);
  }

  // `this.counts[d]!++` of an array held in a field: with a computed index, only the write's own
  // assertion says the element is there, and a field is better kept dense than confined.
  const assertedElement = access => literal(access.argumentExpression) === undefined && selfAsserted(access);

  return { within, shortens, isIndex, reads, selfAsserted, assertedElement };
}
