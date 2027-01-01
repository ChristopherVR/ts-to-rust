// Arrays with holes, front end (see docs/language/arrays.md#holes).
//
// A local array that the program may leave with holes (an array literal with elisions, `new
// Array(n)` without a fill, `delete a[i]`, `a.length = n`, a write past its end, or the `map`
// result of such an array) is held as `array<optional<T>>`: a `Vec<Option<T>>` whose `None`
// elements are the holes. The program never stores `undefined` in it (its declared element
// type is `T`, or `T | undefined` for a literal with holes, as TypeScript infers it), so `None`
// is never a stored `undefined`. Reads where a hole and `undefined` agree (element reads, `at`,
// `pop`, `join`, `find`, `for...of`, spreads, `JSON.stringify`) use the optional array as
// they are; the methods that skip holes (`forEach`, `map`, `filter`, `some`, `every`,
// `reduce`, `reduceRight`, `flatMap`, `indexOf`, `lastIndexOf`) and `sort` (holes last) are
// lowered here, as are the changes that make holes and the membership tests (`i in a`,
// `Object.hasOwn(a, i)`).
//
// Compound writes of number elements read a hole as NaN; compound length updates set the
// length as `a.length = n` does. A callback's array argument is the array itself, read-only.
//
// The analysis keeps every other array on its dense fast path: only a `const` or `let` local
// of a function, used where it is declared by indexing, its length, the methods above,
// `for...of`, spreads, `Array.from` and console output, can hold holes, and so can the
// parameters it is passed to and the results it is returned as, of functions the program
// declares at module level (`prepare` finds them all before signatures are compiled). A
// parameter only reads the caller's array; other calls pass a dense array as a copy. Any other
// use (storing it, aliasing it, assigning it again) fails at conversion.
//
// A class field or module data (a module-level array literal) that the program may leave with
// holes is held the same way, decided from every use of it in the program; it is changed in
// place through its field (`mutate` with the `hole*` changes of native/src/emitter/classes.rs)
// and read where it is, and any use that would hand it on fails at conversion.
import ts from 'typescript';
import { createBounds } from './array-bounds.mjs';
import { elementName } from './gap-types.mjs';
import { namesOf, nodesNamed } from './node-index.mjs';

const K = ts.SyntaxKind;
const LIVE_MAP = 'the map result of a shared array its callback may change';
// A write of an index that is not an array index (`a[-1]`, `a[1.5]`) sets a plain property.
const INDEX_NEEDED = 'needs an element write whose index is an integer from 0: an integer literal, a length, a counter that only counts up from 0,'
  + ' or a variable tested with `i >= 0` (and, unless it is computed from integers, `Number.isInteger(i)`); JavaScript would set a plain property for another index';

// The methods a hole-holding local may call. The second set changes it.
const READS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap', 'find',
  'findIndex', 'findLast', 'findLastIndex', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at', 'keys', 'entries',
  'values', 'slice']);
const CHANGES = new Set(['push', 'pop', 'shift', 'sort', 'reverse']);
// What may read `a.sort()` or `a.reverse()` used as a value (the array itself): at once, with
// no callback that could change the array meanwhile.
const SORTED_READS = new Set(['join', 'indexOf', 'lastIndexOf', 'includes', 'at', 'length']);
// Callback methods that skip holes.
const SKIPPING = new Set(['map', 'filter', 'some', 'every', 'reduce', 'reduceright', 'flatmap', 'foreach']);
// Compound assignments of a number (`a[i] += 1`, `a.length -= 2`) and the binary operator each applies.
const COMPOUND = new Map([[K.PlusEqualsToken, '+='], [K.MinusEqualsToken, '-='], [K.AsteriskEqualsToken, '*='],
  [K.SlashEqualsToken, '/='], [K.PercentEqualsToken, '%='], [K.AsteriskAsteriskEqualsToken, '**='],
  [K.AmpersandEqualsToken, '&='], [K.BarEqualsToken, '|='], [K.CaretEqualsToken, '^='],
  [K.LessThanLessThanEqualsToken, '<<='], [K.GreaterThanGreaterThanEqualsToken, '>>='],
  [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>=']]);

const num = value => ({ kind: 'literal', type: 'f64', value: String(value) });
const variable = name => ({ kind: 'variable', name });
const binary = (op, left, right) => ({ kind: 'binary', op, left, right });
const text = value => ({ kind: 'textliteral', units: Array.from(value, c => c.charCodeAt(0)) });
// `left op= right` of numbers.
const combine = (op, left, right) => op === '**=' ? { kind: 'pow', left, right } : binary(op.slice(0, -1), left, right);
const isStatement = node => ts.isExpressionStatement(node.parent);
const isIncrement = node => (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
  && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
// Whether IR mentions a name (a variable read, or any other use of the name).
const mentions = (ir, name) => ir === name || Boolean(ir) && typeof ir === 'object' && Object.values(ir).some(part => mentions(part, name));

export function createHoles(ctx) {
  const { checker, stripParens, elementOf, definedOf, nullishOf, optionalOf, arrayOf } = ctx;
  // (The error names the elements of the array: see `holeElement` in src/transpile.mjs.)
  const fail = (node, message) => {
    try {
      return ctx.fail(node, message);
    } catch (error) {
      for (let at = node, i = 0; at && i < 4 && error.holeElement === undefined; at = at.parent, i++) {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(ts.isVariableDeclaration(at) ? at.name : at));
        if (checker.isArrayType(type)) error.holeElement = elementName(checker, checker.getTypeArguments(type)[0]);
      }
      throw error;
    }
  };
  // Which element writes stay inside their array or at its end.
  const bounds = createBounds({ checker, isLibrary: ctx.isLibrary, sourceFiles: ctx.sourceFiles });
  // Whether an element write is shown to land inside the array or at its end; or, in a program that
  // no form of arrays with holes can hold (`ctx.testedWrites`), is left to the test the compiled
  // write makes, which stops the program where it does not.
  const within = access => {
    if (bounds.within(access)) return true;
    ctx.unproven();
    return ctx.testedWrites;
  };
  // Whether the index of a write is shown to be an array index; or is left to the same test, which
  // the write of an array with holes makes too.
  const indexed = access => bounds.isIndex(access) || ctx.testedWrites;
  // Per declaration: `undefined` (not holey) or { type, element, base, mutated, reason }.
  const decided = new Map();
  let tempId = 0;
  const fresh = prefix => `__tsr_hole_${prefix}_${++tempId}`;

  const symbolOf = node => ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
  const parentOf = node => {
    let parent = node.parent;
    while (parent && (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent))) parent = parent.parent;
    return parent;
  };
  const outermost = node => {
    while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent))) node = node.parent;
    return node;
  };
  const isArrayConstructor = node => (ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression)
    && node.expression.text === 'Array' && ctx.builtin(node.expression) && node.arguments?.length === 1
    && !ts.isSpreadElement(node.arguments[0])
    && Boolean(checker.getTypeAtLocation(node.arguments[0]).flags & ts.TypeFlags.NumberLike);
  const builtinCall = (node, owner, name) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === owner
    && ctx.builtin(node.expression.expression) && node.expression.name.text === name;
  // `console.log(...)` (and the other console methods that show their arguments) or
  // `util.inspect(value)` (which src/node-util.mjs rewrites to `__tsrUtilInspect`).
  const isConsoleOutput = call => ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression)
      && call.expression.expression.text === 'console' && ctx.builtin(call.expression.expression)
      && ['log', 'info', 'debug', 'error', 'warn', 'dir', 'dirxml', 'group', 'groupCollapsed', 'assert'].includes(call.expression.name.text)
    || ts.isIdentifier(call.expression) && call.expression.text === '__tsrUtilInspect';
  const plusLength = (index, symbol) => {
    index = stripParens(index);
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.PlusToken) return false;
    const isLength = side => {
      side = stripParens(side);
      return ts.isPropertyAccessExpression(side) && side.name.text === 'length' && symbolOf(stripParens(side.expression)) === symbol;
    };
    const positive = side => ts.isNumericLiteral(stripParens(side)) && Number(stripParens(side).text) >= 1;
    return isLength(index.left) && positive(index.right) || isLength(index.right) && positive(index.left);
  };

  // Whether the elements of an array type admit `null` (stored as the `None` a hole would be).
  const holdsNull = type => {
    const element = type && checker.isArrayType(type) && checker.getTypeArguments(type)[0];
    return Boolean(element && (element.flags & ts.TypeFlags.Null || element.isUnion() && element.types.some(part => part.flags & ts.TypeFlags.Null)));
  };

  // Whether a value stored in an array may be `undefined`.
  const mayBeUndefined = node => {
    const type = checker.getTypeAtLocation(node);
    return Boolean(type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)
      || type.isUnion() && type.types.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
  };
  const mayStoreUndefined = value => value && !ts.isOmittedExpression(value) && !ts.isSpreadElement(value) && mayBeUndefined(value);

  // What a declaration of an array with holes holds, or undefined for any other declaration.
  function declared(decl) {
    if (decided.has(decl)) return decided.get(decl);
    decided.set(decl, undefined);
    const info = analyze(decl);
    decided.set(decl, info);
    return info;
  }

  // (The result of a live `map` that is used where holes cannot be held stays an array without
  // them: `map` then stops the program where it would leave one, see mapdense.)
  function analyze(decl) {
    const found = {};
    try {
      return analyzed(decl, found);
    } catch (error) {
      if (found.reason !== LIVE_MAP) throw error;
      return undefined;
    }
  }

  function analyzed(decl, found) {
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined;
    const list = decl.parent;
    if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.BlockScoped) || list.flags & ts.NodeFlags.Using) return undefined;
    if (!ts.isVariableStatement(list.parent)) return undefined;
    let owner = list.parent.parent;
    while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
    if (!owner || ts.isSourceFile(owner) || !owner.body) return undefined;
    const symbol = symbolOf(decl.name);
    if (!symbol) return undefined;
    const init = stripParens(ctx.stripAssertions(decl.initializer));
    // Only a new array (a literal, `new Array(n)`, a `map` result) can be one with holes here;
    // other arrays keep their representation (and their writes past the end panic).
    const isNew = ts.isArrayLiteralExpression(init) || isArrayConstructor(init)
      || ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map'
      || ts.isCallExpression(init) && Boolean(holeyCall(init)) || Boolean(sortedSource(init));
    if (!isNew) return undefined;
    const declaredType = checker.getTypeAtLocation(decl.name);
    if (!checker.isArrayType(declaredType)) return undefined;
    // What makes holes.
    let reason;
    if (ts.isArrayLiteralExpression(init) && init.elements.some(ts.isOmittedExpression)) reason = 'an array literal with holes';
    else if (isArrayConstructor(init) && !ctx.filledArray(init)) reason = 'new Array(n) without a fill';
    else if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map') {
      const receiver = stripParens(init.expression.expression);
      const source = ts.isIdentifier(receiver) && canonicalDeclaration(receiver);
      if (source && source !== decl && declared(source)) reason = 'the map result of an array with holes';
      // (Left to `map` itself in a program that cannot hold the array where a function returns it.)
      else if (ctx.testedWrites !== 'maps' && ctx.mapReadsLive(init)) reason = LIVE_MAP;
    }
    if (!reason && ts.isCallExpression(init) && holeyCall(init)) reason = 'the result of a function that returns an array with holes';
    if (!reason && sortedSource(init)) reason = `the ${init.expression.name.text === 'sort' ? 'sorted' : 'reversed'} array with holes of a local used no more`;
    const literalLength = ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement) ? init.elements.length : undefined;
    const uses = [];
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== decl.name && checker.getSymbolAtLocation(node) === symbol) uses.push(node);
      ts.forEachChild(node, scan);
    })(owner.body);
    for (const use of uses) {
      const parent = parentOf(use);
      const site = outermost(use);
      if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
        const access = outermost(parent);
        const above = access.parent;
        if (ts.isDeleteExpression(above)) reason ??= 'delete of an element';
        else if (ts.isBinaryExpression(above) && above.left === access && ts.isAssignmentOperator(above.operatorToken.kind) || isIncrement(above)) {
          const index = stripParens(parent.argumentExpression);
          if (plusLength(index, symbol)) reason ??= 'a write past the end';
          else if (literalLength !== undefined && ts.isNumericLiteral(index) && Number(index.text) > literalLength) reason ??= 'a write past the end';
          // A write that may land past the end (src/array-bounds.mjs). (Packages compiled from
          // JavaScript keep their own forms.)
          else if (!fromPackage(decl) && !within(parent)) reason ??= 'a write at an index that may be past the end';
        }
      } else if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') {
        const access = outermost(parent);
        if (ts.isBinaryExpression(access.parent) && access.parent.left === access
            && [K.EqualsToken, ...COMPOUND.keys()].includes(access.parent.operatorToken.kind)) {
          // Resetting the length cannot create holes. Keep a dense array
          // dense so a closure can clear the same array its caller reads.
          const change = access.parent;
          if (!(change.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(change.parent)
              && bounds.shortens(change))) reason ??= 'a length assignment';
        } else if (isIncrement(access.parent)) reason ??= 'a length assignment';
      } else if (ts.isCallExpression(parent) && parent.arguments.some(arg => outermost(arg) === site)) {
        const { fn } = programFunction(parent);
        const parameter = fn?.parameters[parent.arguments.findIndex(arg => outermost(arg) === site)];
        if (parameter && lent.has(parameter)) reason ??= 'passed to a function that may leave holes in it';
      }
    }
    if (!reason) return undefined;
    found.reason = reason;
    if (reason === LIVE_MAP && (function stored(node) {
      return ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol || ts.forEachChild(node, stored);
    })(owner.body)) return undefined;
    const element = elementOf(ctx.unshared(ctx.valueType(declaredType)));
    // `None` is a hole: the elements must not be stored `undefined`. TypeScript gives a
    // literal with holes the type `(T | undefined)[]`; that is exact while the program never
    // stores `undefined` itself.
    const base = definedOf(element) ?? element;
    // Dynamically typed arrays (`unknown[]`) keep their own holes (src/dynamic.mjs).
    if (!element || base === 'dyn') return undefined;
    if (!base || nullishOf(base) || definedOf(base) || base === 'undefined' || base === 'unit' || holdsNull(declaredType)) {
      fail(decl, `${reason} needs an array of defined elements (holes read as undefined)`);
    }
    const storesUndefined = mayStoreUndefined;
    // An array that also stores `undefined` (its declared elements admit it) tells the two apart:
    // `Some(None)` is a stored `undefined`, `None` a hole.
    const undefinedToo = Boolean(definedOf(element)) && (ts.isArrayLiteralExpression(init) && init.elements.some(storesUndefined)
      || storedUndefined(init) || uses.some(use => storesUndefinedAt(use, storesUndefined)));
    const type = arrayOf(optionalOf(undefinedToo ? element : base));
    const mutated = checkUses(uses, { reason, base, storesUndefined: undefinedToo ? () => false : storesUndefined, owner, both: undefinedToo });
    // `element` is what the program reads: `T`, or `T | undefined` as TypeScript declared it.
    return { type, element, base, mutated, reason, symbol, undefinedToo };
  }

  // Whether the use of an array writes `undefined` into it: `a[i] = v` or `a.push(v)`.
  function storesUndefinedAt(use, storesUndefined) {
    const parent = parentOf(use);
    const site = outermost(use);
    if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
      const above = outermost(parent).parent;
      return ts.isBinaryExpression(above) && above.left === outermost(parent) && above.operatorToken.kind === K.EqualsToken && storesUndefined(above.right);
    }
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'push' && ts.isCallExpression(outermost(parent).parent)) {
      return outermost(parent).parent.arguments.some(storesUndefined);
    }
    return false;
  }

  // Whether an initializer is an array that stores `undefined` alongside holes: a `map`
  // whose callback may return `undefined`, or a call returning such an array.
  function storedUndefined(init) {
    if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map') {
      const result = checker.getTypeAtLocation(init);
      const mapped = checker.isArrayType(result) && checker.getTypeArguments(result)[0];
      return Boolean(mapped && (mapped.flags & ts.TypeFlags.Undefined || mapped.isUnion() && mapped.types.some(part => part.flags & ts.TypeFlags.Undefined)));
    }
    if (sortedSource(init)) return Boolean(sortedSource(init).undefinedToo);
    if (ts.isCallExpression(init)) return Boolean(holeyCall(init)?.undefinedToo);
    return false;
  }

  // `a.sort(compare?)` or `a.reverse()` of a local with holes: what the local holds.
  function sortedSource(init) {
    if (!ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression) || !['sort', 'reverse'].includes(init.expression.name.text)) return undefined;
    const receiver = stripParens(init.expression.expression);
    const source = ts.isIdentifier(receiver) && canonicalDeclaration(receiver);
    return source ? declared(source) : undefined;
  }

  // Whether a use is inside a function nested in `owner`.
  const nested = (use, owner) => {
    for (let at = use.parent; at && at !== owner; at = at.parent) if (ts.isFunctionLike(at)) return true;
    return false;
  };
  // Whether `a.sort()` (or `reverse`) used as a value is kept where nothing can tell it from a
  // copy: it initializes a local and `a` is used no more (the local takes the sorted array), or
  // `for...of` iterates it and nothing in the loop (or a function nested anywhere) uses `a`.
  //
  // Either may also be kept while the array is still used when nothing changes either of them
  // after the call: the loop only reads `a`, or neither `a` (after the call) nor the local
  // changes, and the statement is not in a loop. The value is then a copy nothing can tell from
  // the array itself.
  function keptSorted(call, symbol, owner) {
    const site = outermost(call);
    const parent = site.parent;
    const uses = usesOf(symbol, owner.body);
    if (uses.some(use => nested(use, owner))) return false;
    if (ts.isForOfStatement(parent) && parent.expression === site && !parent.awaitModifier) {
      return !uses.some(use => use.pos >= parent.statement.pos && use.end <= parent.statement.end && changingUse(use));
    }
    if (!ts.isVariableDeclaration(parent) || parent.initializer !== site || !ts.isIdentifier(parent.name)) return false;
    if (usedNoMore(call, symbol, owner)) return true;
    for (let at = call.parent; at && at !== owner; at = at.parent) if (ts.isIterationStatement(at, false)) return false;
    const kept = usesOf(symbolOf(parent.name), owner.body, parent.name);
    return !uses.some(use => use.pos >= call.end && changingUse(use)) && !kept.some(use => nested(use, owner) || changingUse(use));
  }
  // Whether a use of an array local may change it: an element write, `delete`, a length change,
  // a changing method, or a call that lends it to a function.
  function changingUse(use) {
    const parent = parentOf(use);
    const site = outermost(use);
    if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
      const above = outermost(parent).parent;
      return ts.isDeleteExpression(above) || isIncrement(above)
        || ts.isBinaryExpression(above) && above.left === outermost(parent) && ts.isAssignmentOperator(above.operatorToken.kind);
    }
    if (ts.isPropertyAccessExpression(parent) && outermost(parent.expression) === site) {
      const access = outermost(parent);
      if (parent.name.text === 'length') {
        return isIncrement(access.parent) || ts.isBinaryExpression(access.parent) && access.parent.left === access
          && ts.isAssignmentOperator(access.parent.operatorToken.kind);
      }
      return CHANGES.has(parent.name.text) || !READS.has(parent.name.text);
    }
    if (ts.isCallExpression(parent) && parent.arguments.some(arg => outermost(arg) === site)) {
      if (isConsoleOutput(parent) || builtinCall(parent, 'JSON', 'stringify') || builtinCall(parent, 'Array', 'from')
          || builtinCall(parent, 'Object', 'hasOwn')) return false;
      const { fn } = programFunction(parent);
      const parameter = fn?.parameters[parent.arguments.findIndex(arg => outermost(arg) === site)];
      return !parameter || lent.has(parameter);
    }
    if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) return true;
    return false;
  }
  // Whether a local of `owner` is used no more after `call`: no later use, the call not in a
  // loop, and no use in a nested function.
  function usedNoMore(call, symbol, owner) {
    const uses = usesOf(symbol, owner.body);
    if (uses.some(use => nested(use, owner))) return false;
    for (let at = call.parent; at && at !== owner; at = at.parent) if (ts.isIterationStatement(at, false)) return false;
    return uses.every(use => use.end <= call.end);
  }

  // Checks the uses of a local or parameter that may hold holes; whether any changes it. A
  // parameter (`param`) only reads the array its caller lends.
  function checkUses(uses, { reason, base, storesUndefined, owner, param = false, both = false }) {
    let mutated = false;
    for (const use of uses) {
      const parent = parentOf(use);
      const site = outermost(use);
      const unsupported = what => fail(use, `an array that may have holes (${reason}) ${what}`);
      // The caller lends a parameter's array: changing it would change the caller's.
      // A parameter that is not yet lent becomes lent (see `prepare`); a later one is too late.
      const change = () => {
        if (param && !lent.has(param)) {
          if (!preparing) unsupported('cannot be changed by a function it is passed to');
          changedGiven.add(param);
        }
        mutated = true;
      };
      if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
        const access = outermost(parent);
        const above = access.parent;
        if (ts.isDeleteExpression(above)) {
          if (!ts.isExpressionStatement(above.parent)) unsupported('supports delete only as a statement');
          change();
        } else if (ts.isBinaryExpression(above) && above.left === access && ts.isAssignmentOperator(above.operatorToken.kind)) {
          if (above.operatorToken.kind === K.QuestionQuestionEqualsToken && !both && !param && !storesUndefined(above.right)) {
            if (!indexed(parent)) unsupported(INDEX_NEEDED);
            change();
            continue;
          }
          const compound = above.operatorToken.kind !== K.EqualsToken;
          if (compound && (base !== 'f64' || !COMPOUND.has(above.operatorToken.kind) || above.operatorToken.kind === K.AsteriskAsteriskEqualsToken)) {
            unsupported('supports compound element assignments only of numbers, with arithmetic operators other than **= or bitwise operators');
          }
          if (!isStatement(above)) unsupported('supports element writes only as statements');
          if (!compound && storesUndefined(above.right)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
          if (!fromPackage(use) && !indexed(parent)) unsupported(INDEX_NEEDED);
          change();
        } else if (isIncrement(above)) {
          if (base !== 'f64') unsupported('can increment or decrement only number elements');
          if (!isStatement(above)) unsupported('supports element increments only as statements');
          if (!fromPackage(use) && !indexed(parent)) unsupported(INDEX_NEEDED);
          change();
        }
        continue;
      }
      if (ts.isPropertyAccessExpression(parent) && parent.expression && outermost(parent.expression) === site) {
        const name = parent.name.text;
        const access = outermost(parent);
        if (name === 'length') {
          if (ts.isBinaryExpression(access.parent) && access.parent.left === access && ts.isAssignmentOperator(access.parent.operatorToken.kind)) {
            const kind = access.parent.operatorToken.kind;
            if (kind !== K.EqualsToken && !COMPOUND.has(kind)) unsupported('supports `length = n` and arithmetic or bitwise compound length changes');
            if (!isStatement(access.parent)) unsupported('supports length changes only as statements');
            change();
          } else if (isIncrement(access.parent)) {
            if (!isStatement(access.parent)) unsupported('supports length changes only as statements');
            change();
          }
          continue;
        }
        if (ts.isCallExpression(access.parent) && access.parent.expression === access && (READS.has(name) || CHANGES.has(name))) {
          if (CHANGES.has(name)) change();
          if (name === 'push' && access.parent.arguments.some(storesUndefined)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
          if (name === 'push' && access.parent.arguments.some(ts.isSpreadElement)) unsupported('cannot push spread values');
          if ((name === 'sort' || name === 'reverse') && param && !ts.isExpressionStatement(access.parent.parent)) {
            unsupported(`can be ${name === 'sort' ? 'sorted' : 'reversed'} only as a statement in a function it is passed to`);
          }
          if ((name === 'sort' || name === 'reverse') && !ts.isExpressionStatement(access.parent.parent) && !sortedRead(access.parent)
              && !keptSorted(access.parent, symbolOf(use), owner)) {
            unsupported(`can be ${name === 'sort' ? 'sorted' : 'reversed'} as a value only to read the result at once`
              + ` (${[...SORTED_READS].join(', ')}, JSON.stringify, a spread or Array.from), to iterate it with for...of when the loop does not change the array,`
              + ` or to initialize a local when the array is used no more, or when neither changes afterwards and the statement is not in a loop`
              + ` (the result is the array itself, which the two would share); otherwise ${name} it as a statement first`);
          }
          continue;
        }
        unsupported(`cannot use ${name} (supported: indexing, length, ${[...READS, ...CHANGES].join(', ')})`);
      }
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword && outermost(parent.right) === site) continue;
      if (ts.isCallExpression(parent) && builtinCall(parent, 'Object', 'hasOwn') && outermost(parent.arguments[0] ?? parent) === site) continue;
      if (ts.isForOfStatement(parent) && outermost(parent.expression) === site && !parent.awaitModifier) continue;
      if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) continue;
      if (ts.isCallExpression(parent) && (builtinCall(parent, 'Array', 'from') || builtinCall(parent, 'JSON', 'stringify'))
          && parent.arguments.length === 1 && outermost(parent.arguments[0]) === site) continue;
      // Console output and `util.inspect` show the holes (src/host.mjs).
      if (ts.isCallExpression(parent) && parent.arguments.some(arg => outermost(arg) === site) && isConsoleOutput(parent)) continue;
      if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) {
        unsupported('cannot be assigned again');
      }
      // Passed to a function of the program that only reads it: its parameter holds the holes.
      if (ts.isCallExpression(parent) && parent.arguments.some(arg => outermost(arg) === site)) {
        const index = parent.arguments.findIndex(arg => outermost(arg) === site);
        const problem = parameterProblem(parent, index, both);
        if (!problem) {
          // Lent to a parameter its function changes.
          if (lent.has(programFunction(parent).fn.parameters[index])) change();
          continue;
        }
        unsupported(`cannot be passed here: ${problem}`);
      }
      // Returned by a function of the program: its result holds the holes.
      const returned = returnOf(site);
      if (ts.isReturnStatement(returned) && !param) {
        const problem = resultProblem(returned, owner);
        if (!problem) continue;
        unsupported(`cannot be returned here: ${problem}`);
      }
      if (param && ts.isReturnStatement(returned)) {
        // A parameter returns a copy of its array (changed or not): its callers pass a fresh
        // array or a local used no more (see `checkReturnedArguments`), so nothing tells the
        // copy from the array itself.
        if (both) unsupported('cannot be returned when it stores undefined alongside holes');
        const problem = resultProblem(returned, owner);
        if (problem) unsupported(`cannot be returned here: ${problem}`);
        returnedParams.add(param);
        continue;
      }
      unsupported('can only be indexed, measured, iterated, spread, used with its array methods, passed to a function '
        + 'of the program or returned where it is declared; it cannot be stored or captured by value');
    }
    return mutated;
  }

  // Whether `a.sort()` (or `reverse`) is read at once: `.join()` and the other SORTED_READS, or
  // `JSON.stringify(a.sort())`.
  function sortedRead(call) {
    const site = outermost(call);
    const parent = site.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site && SORTED_READS.has(parent.name.text)) {
      return parent.name.text === 'length' || ts.isCallExpression(outermost(parent).parent) && outermost(parent).parent.expression === outermost(parent);
    }
    if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) return true;
    return ts.isCallExpression(parent) && (builtinCall(parent, 'JSON', 'stringify') || builtinCall(parent, 'Array', 'from'))
      && parent.arguments.length === 1 && parent.arguments[0] === site;
  }

  // The function a call names, when it is a function declaration of the program that can take
  // or return an array with holes: one synchronous, non-generic implementation at module level,
  // not an entry point (Rust callers pass and receive dense arrays).
  function programFunction(call) {
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(stripParens(call.expression))) {
      return { problem: 'only a direct call of a function the program declares can take or return an array with holes' };
    }
    return functionOf(checker.getSymbolAtLocation(stripParens(call.expression)));
  }
  function functionOf(symbol) {
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations ?? [];
    const fn = declarations[0];
    if (!fn || declarations.length !== 1 || !ts.isFunctionDeclaration(fn) || !fn.body || !ts.isSourceFile(fn.parent)) {
      return { problem: 'only a function the program declares at module level can take or return an array with holes' };
    }
    if (fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) || fn.typeParameters?.length) {
      return { problem: 'a generic, async or generator function cannot take or return an array with holes' };
    }
    if (fn.getSourceFile() === ctx.entrySource() && fn.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
      return { problem: 'an entry-point function cannot take or return an array with holes (Rust callers pass dense arrays)' };
    }
    return { fn, symbol };
  }

  // Why the argument at `index` of `call` cannot hold holes, or undefined when its parameter can.
  function parameterProblem(call, index, both = false) {
    const { fn, problem } = programFunction(call);
    if (problem) return problem;
    if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return 'a spread argument cannot hold holes';
    const parameter = fn.parameters[index];
    if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer || parameter.questionToken
        || !checker.isArrayType(checker.getTypeAtLocation(parameter))) {
      return 'its parameter must be a plain required array parameter';
    }
    // Parameter types are fixed before bodies are lowered.
    if (prepared && !preparing && !given.has(parameter)) return 'an array whose holes are found only as its function is compiled (a map result over a shared array) cannot be passed to a function';
    if (prepared && !preparing && both && !givenBoth.has(parameter)) return 'an array that stores both holes and undefined cannot be passed here';
    given.add(parameter);
    // A parameter given an array that stores both holes and `undefined` holds both.
    if (both && !givenBoth.has(parameter)) {
      givenBoth.add(parameter);
      parameters.delete(parameter);
    }
    return undefined;
  }

  // Why a function cannot return the holes of `ret`'s expression, or undefined.
  function resultProblem(ret, owner) {
    let fn = ret.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (fn !== owner || !ts.isFunctionDeclaration(fn) || !fn.name) return 'only a function declaration can return it';
    const { problem } = functionOf(checker.getSymbolAtLocation(fn.name));
    if (problem) return problem;
    const signature = checker.getSignatureFromDeclaration(fn);
    if (!signature || !checker.isArrayType(checker.getReturnTypeOfSignature(signature))) return 'the function must return an array type';
    return undefined;
  }

  // Arrays held in class fields (instance or static) and in module data (a module-level `const`
  // or `let` made by an array literal): one that the program may leave with holes is held as
  // `Vec<Option<T>>` like a local, and every use of it, wherever it is, is checked as a local's
  // are. One the program never leaves with holes keeps the dense representation.
  const places = new Map();
  // The array literals and `new Array(n)` calls that initialize or replace a field with holes.
  const placeValues = new Map();
  // The class field (`this.items`, `box.items`, `Box.items`) or module data (`ITEMS`) an
  // expression reads, if it is one.
  function placeDeclaration(node) {
    node = stripParens(node);
    if (ts.isIdentifier(node)) {
      let symbol = checker.getSymbolAtLocation(node);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const decl = symbol?.valueDeclaration;
      return decl && moduleArray(decl) ? decl : undefined;
    }
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return undefined;
    const symbol = checker.getSymbolAtLocation(node.name);
    const declarations = symbol?.declarations ?? [];
    const decl = declarations[0];
    return declarations.length === 1 && ts.isPropertyDeclaration(decl) && ts.isClassLike(decl.parent) ? decl : undefined;
  }
  // A module-level `const` or `let` made by an array literal.
  const moduleArray = decl => ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && Boolean(decl.initializer)
    && ts.isVariableDeclarationList(decl.parent) && Boolean(decl.parent.flags & ts.NodeFlags.BlockScoped)
    && !(decl.parent.flags & ts.NodeFlags.Using) && ts.isVariableStatement(decl.parent.parent) && ts.isSourceFile(decl.parent.parent.parent)
    && ts.isArrayLiteralExpression(stripParens(ctx.stripAssertions(decl.initializer)));
  // What a field of an array with holes holds, or undefined.
  function placeDeclared(decl) {
    if (places.has(decl)) return places.get(decl);
    places.set(decl, undefined);
    const info = analyzePlace(decl);
    places.set(decl, info);
    return info;
  }
  function analyzePlace(decl) {
    if (fromPackage(decl) || decl.getSourceFile().isDeclarationFile || !ts.isPropertyDeclaration(decl) && !moduleArray(decl)) return undefined;
    if (!ts.isIdentifier(decl.name) && !ts.isPrivateIdentifier(decl.name)) return undefined;
    // (Generic classes are analyzed for each instance.)
    if (decl.parent.typeParameters?.length) return undefined;
    const data = ts.isVariableDeclaration(decl);
    const symbol = checker.getSymbolAtLocation(decl.name);
    const declaredType = symbol && checker.getTypeOfSymbol(symbol);
    if (!declaredType || !checker.isArrayType(declaredType) || decl.questionToken) return undefined;
    const sites = [];
    const others = [];
    const files = ctx.sourceFiles();
    const names = data ? namesOf(symbol, decl.name.text, checker, files) : [decl.name.text];
    for (const file of files) {
      if (file.isDeclarationFile || /[\\/]node_modules[\\/]/u.test(file.fileName)) continue;
      for (const node of nodesNamed(file, names)) {
        const element = node.parent;
        if (ts.isBindingElement(element) && (element.propertyName ?? element.name) === node && ts.isObjectBindingPattern(element.parent) && !element.dotDotDotToken
            && checker.getTypeAtLocation(element.parent).getProperty(node.text) === symbol) {
          // `const { items } = box` copies the array out.
          others.push(element);
        }
        let target = (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node !== decl.name && checker.getSymbolAtLocation(node);
        if (target && target.flags & ts.SymbolFlags.Alias && data) target = checker.getAliasedSymbol(target);
        if (target && target === symbol) {
          if (data) {
            // (Imports and exports name it; a shorthand property copies it.)
            if (ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent) || ts.isImportClause(node.parent)) {
              // nothing
            } else if (ts.isShorthandPropertyAssignment(node.parent)) others.push(node);
            else sites.push(node);
          } else if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && !node.parent.questionDotToken) sites.push(node.parent);
          else others.push(node);
        } else if (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node
            && checker.getTypeAtLocation(node.parent.expression).getProperty(node.text) === symbol) {
          others.push(node);
        }
      }
    }
    const init = decl.initializer && stripParens(ctx.stripAssertions(decl.initializer));
    let reason;
    if (init && ts.isArrayLiteralExpression(init) && init.elements.some(ts.isOmittedExpression)) reason = 'an array literal with holes';
    else if (init && isArrayConstructor(init) && !ctx.filledArray(init)) reason = 'new Array(n) without a fill';
    for (const site of sites) {
      const parent = parentOf(site);
      const above = outermost(site).parent;
      if (ts.isBinaryExpression(above) && above.left === outermost(site) && above.operatorToken.kind === K.EqualsToken) {
        const value = stripParens(ctx.stripAssertions(above.right));
        if (ts.isArrayLiteralExpression(value) && value.elements.some(ts.isOmittedExpression)) reason ??= 'an array literal with holes';
        else if (isArrayConstructor(value) && !ctx.filledArray(value)) reason ??= 'new Array(n) without a fill';
      }
      if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === outermost(site)) {
        const access = outermost(parent);
        const write = access.parent;
        if (ts.isDeleteExpression(write)) reason ??= 'delete of an element';
        else if ((ts.isBinaryExpression(write) && write.left === access && ts.isAssignmentOperator(write.operatorToken.kind) || isIncrement(write))
            && (lengthPlus(parent.argumentExpression, site) || !within(parent) && !bounds.assertedElement(parent))) reason ??= 'a write at an index that may be past the end';
      } else if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') {
        const access = outermost(parent);
        const change = access.parent;
        if (isIncrement(change) || ts.isBinaryExpression(change) && change.left === access && ts.isAssignmentOperator(change.operatorToken.kind)
            && !bounds.shortens(change)) reason ??= 'a length change that may grow it';
      }
    }
    if (!reason) return undefined;
    const what = `${data ? 'module data' : 'a field'} that may have holes (${reason})`;
    const element = elementOf(ctx.unshared(ctx.valueType(declaredType)));
    const base = definedOf(element) ?? element;
    if (!element || base === 'dyn') fail(decl, `${what} needs an array of typed elements`);
    if (!base || nullishOf(base) || definedOf(base) || base === 'undefined' || base === 'unit' || holdsNull(declaredType)) {
      fail(decl, `${what} needs an array of defined elements (holes read as undefined)`);
    }
    const type = arrayOf(optionalOf(base));
    if (ctx.isShared(type)) fail(decl, `${what}: an array with holes cannot share its kind with arrays of optional elements another reference holds`);
    for (const other of others) fail(other, `${what} can only be read and changed through ${data ? 'its name' : 'its property (`this.items`, `box.items`)'}`);
    if (init) placeValue(init, decl, what);
    for (const site of sites) checkPlace(site, decl, what, base);
    return { type, element, base, reason, decl, symbol };
  }
  // Registers an array literal or `new Array(n)` a field with holes takes.
  function placeValue(value, decl, what) {
    if (ts.isArrayLiteralExpression(value) && !value.elements.some(ts.isSpreadElement) || isArrayConstructor(value)) {
      if (ts.isArrayLiteralExpression(value) && value.elements.some(mayStoreUndefined)) fail(value, `${what} cannot store undefined (a hole and undefined would be told apart)`);
      placeValues.set(value, decl);
      return;
    }
    fail(value, `${what} can only be given an array literal (without spreads) or new Array(n)`);
  }
  // Checks one use of a field with holes (`site` is the property access).
  function checkPlace(site, decl, what, base) {
    const parent = parentOf(site);
    const at = outermost(site);
    const unsupported = message => fail(site, `${what} ${message}`);
    const isWrite = node => ts.isBinaryExpression(node.parent) && node.parent.left === node && ts.isAssignmentOperator(node.parent.operatorToken.kind);
    if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === at) {
      const access = outermost(parent);
      const above = access.parent;
      if (ts.isDeleteExpression(above)) {
        if (!ts.isExpressionStatement(above.parent)) unsupported('supports delete only as a statement');
      } else if (isWrite(access)) {
        const compound = above.operatorToken.kind !== K.EqualsToken;
        if (compound && (base !== 'f64' || !COMPOUND.has(above.operatorToken.kind) || above.operatorToken.kind === K.AsteriskAsteriskEqualsToken)) {
          unsupported('supports compound element assignments only of numbers, with arithmetic operators other than **= or bitwise operators');
        }
        if (!isStatement(above)) unsupported('supports element writes only as statements');
        if (!compound && mayStoreUndefined(above.right)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
        if (!indexed(parent)) unsupported(INDEX_NEEDED);
      } else if (isIncrement(above)) {
        if (base !== 'f64') unsupported('can increment or decrement only number elements');
        if (!isStatement(above)) unsupported('supports element increments only as statements');
        if (!indexed(parent)) unsupported(INDEX_NEEDED);
      }
      return;
    }
    if (ts.isPropertyAccessExpression(parent) && outermost(parent.expression) === at) {
      const name = parent.name.text;
      const access = outermost(parent);
      if (name === 'length') {
        if (isWrite(access)) {
          const kind = access.parent.operatorToken.kind;
          if (kind !== K.EqualsToken && !COMPOUND.has(kind)) unsupported('supports `length = n` and arithmetic or bitwise compound length changes');
          if (!isStatement(access.parent)) unsupported('supports length changes only as statements');
        } else if (isIncrement(access.parent) && !isStatement(access.parent)) unsupported('supports length changes only as statements');
        return;
      }
      if (ts.isCallExpression(access.parent) && access.parent.expression === access && (READS.has(name) || CHANGES.has(name))) {
        const call = access.parent;
        if (name === 'push' && call.arguments.some(mayStoreUndefined)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
        if (name === 'push' && call.arguments.some(ts.isSpreadElement)) unsupported('cannot push spread values');
        if ((name === 'sort' || name === 'reverse') && !ts.isExpressionStatement(call.parent)) {
          unsupported(`can be ${name === 'sort' ? 'sorted' : 'reversed'} only as a statement (the result is the array itself)`);
        }
        if (['find', 'findIndex', 'findLast', 'findLastIndex'].includes(name)) {
          const callback = call.arguments[0] && stripParens(call.arguments[0]);
          if (callback && ts.isFunctionLike(callback) && callback.parameters.length > 2) unsupported(`cannot take the array as an argument of the ${name} callback`);
        }
        return;
      }
      unsupported(`cannot use ${name} (supported: indexing, length, ${[...READS, ...CHANGES].join(', ')})`);
    }
    if (isWrite(at) && at.parent.operatorToken.kind === K.EqualsToken) {
      if (!isStatement(at.parent)) unsupported('can be assigned only as a statement');
      placeValue(stripParens(ctx.stripAssertions(at.parent.right)), decl, what);
      return;
    }
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword && outermost(parent.right) === at) return;
    if (ts.isCallExpression(parent) && builtinCall(parent, 'Object', 'hasOwn') && outermost(parent.arguments[0] ?? parent) === at) return;
    if (ts.isForOfStatement(parent) && outermost(parent.expression) === at && !parent.awaitModifier) return;
    if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) return;
    if (ts.isCallExpression(parent) && (builtinCall(parent, 'Array', 'from') || builtinCall(parent, 'JSON', 'stringify'))
        && parent.arguments.length === 1 && outermost(parent.arguments[0]) === at) return;
    if (ts.isCallExpression(parent) && parent.arguments.some(arg => outermost(arg) === at) && isConsoleOutput(parent)) return;
    unsupported('can only be indexed, measured, iterated, spread, given to Array.from, JSON.stringify or console output, '
      + 'used with its array methods or given a new array literal; it cannot be stored, passed or returned');
  }
  // An array literal or `new Array(n)` a field with holes takes, lowered as one with holes.
  function lowerPlaceValue(node, locals) {
    const decl = placeValues.get(node);
    if (!decl) return undefined;
    const { type } = placeDeclared(decl);
    const element = definedOf(elementOf(type));
    if (ts.isArrayLiteralExpression(node)) {
      const items = node.elements.map(item => ts.isOmittedExpression(item) ? hole(element)
        : ctx.coerce(ctx.owned(ctx.expression(item, locals), item), optionalOf(element), item));
      return { type, ir: { kind: 'arrayliteral', type, items } };
    }
    const length = ctx.coerce(ctx.expression(node.arguments[0], locals), 'f64', node.arguments[0]);
    return { type, ir: { kind: 'arrayfill', type, length, value: hole(element) } };
  }
  // The compiled type of a class field that may hold holes, or undefined.
  const fieldType = decl => placeDeclared(decl)?.type;
  // A field with holes an expression reads: what `holeyInput` gives for it (the element type the
  // program reads as `holes`, and the place).
  function placeInput(node, locals) {
    const decl = placeDeclaration(node);
    const info = decl && placeDeclared(decl);
    if (!info) return undefined;
    // Inside a constructor, before the object exists, the field is a local.
    const local = ctx.constructorLocal(stripParens(node));
    if (local) return { name: local, type: info.type, holes: info.element, mutable: true };
    return { type: info.type, holes: info.element, place: info, node: stripParens(node) };
  }

  // A parameter that a call gives an array with holes: it holds them too (read only).
  const parameters = new Map();
  // The parameters some call gives an array with holes, and those given one that also stores
  // `undefined`.
  const given = new Set();
  const givenBoth = new Set();
  // Finds, once, every array of the program that may have holes: the locals, and the
  // parameters and results they reach (a parameter passed on reaches another).
  let prepared = false;
  function prepare() {
    if (prepared) return;
    prepared = true;
    seedLent();
    for (;;) {
      prepareOnce();
      // A parameter given holes that its function changes is lent by its callers: a new pass
      // makes the arrays they pass hold holes too.
      const more = [...changedGiven].filter(parameter => !lent.has(parameter));
      // A function returning a parameter given holes returns them too.
      const returns = [...returnedParams].map(parameter => parameter.parent).filter(fn => !returning.has(fn));
      if (!more.length && !returns.length) break;
      more.forEach(parameter => lent.add(parameter));
      returns.forEach(fn => returning.add(fn));
      spreadLent();
      for (const cache of [decided, parameters, given, givenBoth, results, changedGiven, returnedParams]) cache.clear();
    }
    checkLentArguments();
    checkReturnedArguments();
    for (const file of ctx.sourceFiles()) {
      // (Packages compiled from JavaScript keep their own forms.)
      if (file.isDeclarationFile || /[\\/]node_modules[\\/]/u.test(file.fileName)) continue;
      (function scan(node) {
        const target = pastEnd(node);
        if (target) checkPastEnd(target, node);
        else checkBounds(node);
        ts.forEachChild(node, scan);
      })(file);
    }
  }

  // Parameters whose function may leave holes in the array the caller lends (it deletes an
  // element, sets the length or writes past the end), or changes an array with holes it is
  // given, and the parameters passed on to them: the caller's array is changed in place, so it
  // must be one that can hold holes.
  const lent = new Set();
  // Parameters given holes that their function changes (found by a pass of `prepareOnce`).
  const changedGiven = new Set();
  // Parameters given holes that their function returns, and the functions that return one.
  const returnedParams = new Set();
  const returning = new Set();
  function seedLent() {
    for (const file of ctx.sourceFiles()) {
      (function scan(node) {
        if (ts.isFunctionDeclaration(node) && node.name && node.body && !functionOf(checker.getSymbolAtLocation(node.name)).problem) {
          for (const parameter of node.parameters) {
            if (!plainArrayParameter(parameter)) continue;
            const symbol = checker.getSymbolAtLocation(parameter.name);
            if (usesOf(symbol, node.body, parameter.name).some(use => makesHoles(use, symbol))) lent.add(parameter);
          }
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    spreadLent();
  }
  // A parameter passed on to a lent parameter is lent too.
  function spreadLent() {
    for (let size = -1; size !== lent.size;) {
      size = lent.size;
      for (const parameter of [...lent]) {
        for (const call of callsOf(parameter.parent)) {
          const argument = call.arguments[parameter.parent.parameters.indexOf(parameter)];
          const target = argument && stripParens(argument);
          const declaration = target && ts.isIdentifier(target) && checker.getSymbolAtLocation(target)?.valueDeclaration;
          if (declaration && ts.isParameter(declaration) && plainArrayParameter(declaration) && ts.isFunctionDeclaration(declaration.parent)
              && !functionOf(checker.getSymbolAtLocation(declaration.parent.name)).problem) lent.add(declaration);
        }
      }
    }
  }
  // Every argument of a lent parameter is an array that can hold holes: a local that does, or a
  // lent parameter passing it on.
  function checkLentArguments() {
    for (const parameter of lent) {
      const index = parameter.parent.parameters.indexOf(parameter);
      for (const call of callsOf(parameter.parent)) {
        const argument = call.arguments[index];
        if (!argument || !holeyValue(argument)) {
          fail(argument ?? call, `${parameter.parent.name.text} may leave holes in the array it changes (its parameter ${parameter.name.text}), so it needs a const or let local `
            + 'that can hold them (made by an array literal, new Array(n) or map) or a parameter of a function that may also leave them');
        }
      }
    }
  }
  // A function returns a copy of a parameter it is given: each call passes a new array or a
  // local used no more, so nothing can tell the copy from the array itself.
  function checkReturnedArguments() {
    for (const parameter of returnedParams) {
      const index = parameter.parent.parameters.indexOf(parameter);
      for (const call of callsOf(parameter.parent)) {
        const argument = call.arguments[index] && stripParens(ctx.stripAssertions(call.arguments[index]));
        if (!argument || ts.isArrayLiteralExpression(argument) || ts.isNewExpression(argument) || ts.isCallExpression(argument)) continue;
        const declaration = ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument)?.valueDeclaration;
        let owner = call.parent;
        while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
        if (declaration && ts.isVariableDeclaration(declaration) && owner && !ts.isSourceFile(owner) && owner.body
            && usedNoMore(call, symbolOf(argument), owner)) continue;
        fail(argument, `${parameter.parent.name.text} returns its parameter ${parameter.name.text}, which may hold holes, as a copy: `
          + 'pass a new array or a local of the calling function used no more after the call (outside loops and nested functions)');
      }
    }
  }
  const plainArrayParameter = parameter => ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken && !parameter.initializer
    && !parameter.questionToken && checker.isArrayType(checker.getTypeAtLocation(parameter));
  const fromPackage = node => /[\\/]node_modules[\\/]/u.test(node.getSourceFile().fileName);
  // Whether a use of an array leaves holes: `delete a[i]`, a length change, or a write past the end.
  function makesHoles(use, symbol) {
    const parent = parentOf(use);
    const site = outermost(use);
    if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
      const above = outermost(parent).parent;
      if (ts.isDeleteExpression(above)) return true;
      return (ts.isBinaryExpression(above) && above.left === outermost(parent) && ts.isAssignmentOperator(above.operatorToken.kind) || isIncrement(above))
        && (plusLength(parent.argumentExpression, symbol) || !fromPackage(use) && !within(parent));
    }
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') {
      const access = outermost(parent);
      // (A change that only shortens it, src/array-bounds.mjs, leaves none.)
      return (ts.isBinaryExpression(access.parent) && access.parent.left === access && ts.isAssignmentOperator(access.parent.operatorToken.kind)
        || isIncrement(access.parent)) && (fromPackage(use) || !bounds.shortens(access.parent));
    }
    return false;
  }

  function prepareOnce() {
    preparing = true;
    for (const parameter of lent) given.add(parameter);
    for (const file of ctx.sourceFiles()) {
      (function scan(node) {
        // Generic code is analyzed for each instance, as its types become known.
        if (node.typeParameters?.length) return;
        if (ts.isVariableDeclaration(node) && node.initializer) {
          // (Whether a map over a shared array leaves holes is known only as bodies are lowered.)
          const init = stripParens(ctx.stripAssertions(node.initializer));
          const mapped = ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map';
          const source = mapped && ts.isIdentifier(stripParens(init.expression.expression)) && canonicalDeclaration(stripParens(init.expression.expression));
          if (!mapped || source && source !== node && declared(source)) declared(node);
        }
        if (ts.isFunctionDeclaration(node) && node.name && node.body && !functionOf(checker.getSymbolAtLocation(node.name)).problem) resultInfo(node);
        ts.forEachChild(node, scan);
      })(file);
    }
    for (let size = -1; size !== given.size + givenBoth.size;) {
      size = given.size + givenBoth.size;
      for (const parameter of [...given]) parameterInfo(parameter);
    }
    preparing = false;
  }

  // Whether two expressions name the same array: the same local, or the same property of it.
  const sameReference = (left, right) => {
    left = stripParens(left);
    right = stripParens(right);
    if (ts.isIdentifier(left) && ts.isIdentifier(right)) return Boolean(symbolOf(left)) && symbolOf(left) === symbolOf(right);
    if (left.kind === K.ThisKeyword && right.kind === K.ThisKeyword) return true;
    if (ts.isPropertyAccessExpression(left) && ts.isPropertyAccessExpression(right)) {
      return left.name.text === right.name.text && sameReference(left.expression, right.expression);
    }
    return false;
  };
  const positiveLiteral = node => ts.isNumericLiteral(stripParens(node)) && Number(stripParens(node).text) >= 1;
  // `x.length + k` (k a literal of at least 1) of the array `array`.
  const lengthPlus = (index, array) => {
    index = stripParens(index);
    if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== K.PlusToken) return false;
    const isLength = side => {
      side = stripParens(side);
      return ts.isPropertyAccessExpression(side) && side.name.text === 'length' && sameReference(side.expression, array);
    };
    return isLength(index.left) && positiveLiteral(index.right) || isLength(index.right) && positiveLiteral(index.left);
  };
  // The array a change always writes past the end of, or undefined: an element write of
  // `a[a.length + k]`, or a length growth (`a.length++`, `a.length += k`, `a.length = a.length + k`).
  function pastEnd(node) {
    const assigned = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? stripParens(node.left)
      : isIncrement(node) ? stripParens(node.operand) : undefined;
    if (!assigned) return undefined;
    if (ts.isElementAccessExpression(assigned) && lengthPlus(assigned.argumentExpression, assigned.expression)) return assigned.expression;
    if (!ts.isPropertyAccessExpression(assigned) || assigned.name.text !== 'length') return undefined;
    const array = assigned.expression;
    if (isIncrement(node)) {
      // `a[a.length++] = v` appends.
      const access = outermost(node).parent;
      const appends = ts.isPostfixUnaryExpression(node) && ts.isElementAccessExpression(access) && outermost(access.argumentExpression) === outermost(node)
        && sameReference(access.expression, array) && ts.isBinaryExpression(outermost(access).parent)
        && outermost(access).parent.left === outermost(access) && outermost(access).parent.operatorToken.kind === K.EqualsToken;
      return node.operator === K.PlusPlusToken && !appends ? array : undefined;
    }
    const kind = node.operatorToken.kind;
    if (kind === K.PlusEqualsToken && positiveLiteral(node.right)) return array;
    if (kind === K.EqualsToken && lengthPlus(node.right, array)) return array;
    return undefined;
  }
  // A write past the end of an ordinary array that cannot have holes would panic: it fails here.
  function checkPastEnd(array, node) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(array));
    if (!checker.isArrayType(type)) return;
    // Dynamically typed arrays keep their own holes (src/dynamic.mjs).
    const element = checker.getTypeArguments(type)[0];
    if (!element || element.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
    // (Generic code is analyzed for each instance.)
    for (let at = node; at; at = at.parent) if (at.typeParameters?.length) return;
    const receiver = stripParens(ctx.stripAssertions(array));
    const declaration = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declared(declaration)) return;
    if (declaration && ts.isParameter(declaration) && lent.has(declaration)) return;
    if (placeDeclaration(receiver) && placeDeclared(placeDeclaration(receiver))) return;
    fail(node, 'a write past the end of an array would leave holes, and this array cannot hold them'
      + ' (only a const or let local of a function made by an array literal, new Array(n) or map, or a parameter of a module function'
      + ' that the program calls directly with such locals, can; see docs/language/arrays.md#holes)');
  }
  // A write that may land past the end of an array that cannot have holes (`a[i] = x` with `i`
  // known only at run time, `a.length = n`) fails here: the dense array cannot hold the holes
  // JavaScript would leave.
  function checkBounds(node) {
    const assigned = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? stripParens(node.left)
      : isIncrement(node) ? stripParens(node.operand) : undefined;
    const target = assigned && ts.isNonNullExpression(assigned) ? stripParens(assigned.expression) : assigned;
    let array;
    let what;
    if (target && ts.isElementAccessExpression(target)) {
      // (`a[i]! += v` of an array that cannot hold holes: a missing element is a failed assertion.)
      if (within(target) || bounds.selfAsserted(target)) return;
      array = target.expression;
      what = 'an element write whose index may be past the end of the array';
    } else if (target && ts.isPropertyAccessExpression(target) && target.name.text === 'length') {
      if (bounds.shortens(node)) return;
      array = target.expression;
      what = 'a length change that may grow the array or set an invalid length';
    } else {
      // Destructuring targets (`[a[i], a[j]] = [a[j], a[i]]`).
      if (!(ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && (ts.isArrayLiteralExpression(stripParens(node.left)) || ts.isObjectLiteralExpression(stripParens(node.left))))) return;
      (function scan(part) {
        part = stripParens(part);
        if (ts.isNonNullExpression(part)) part = stripParens(part.expression);
        if (ts.isElementAccessExpression(part)) {
          if (!within(part) && denseArray(part.expression, node)) failBounds(part, part.expression, 'an element write whose index may be past the end of the array');
        } else if (ts.isArrayLiteralExpression(part)) part.elements.forEach(scan);
        else if (ts.isSpreadElement(part)) scan(part.expression);
        else if (ts.isObjectLiteralExpression(part)) part.properties.forEach(property => ts.isPropertyAssignment(property) && scan(property.initializer));
        else if (ts.isBinaryExpression(part) && part.operatorToken.kind === K.EqualsToken) scan(part.left);
      })(node.left);
      return;
    }
    if (denseArray(array, node)) failBounds(node, array, what);
  }
  // Whether an array expression is one without holes (the holey ones handle every write).
  function denseArray(array, node) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(array));
    if (!checker.isArrayType(type)) return false;
    // Dynamically typed arrays keep their own holes (src/dynamic.mjs).
    const element = checker.getTypeArguments(type)[0];
    if (!element || element.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
    const receiver = stripParens(ctx.stripAssertions(array));
    const declaration = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declared(declaration)) return false;
    if (declaration && ts.isParameter(declaration) && (lent.has(declaration) || parameters.get(declaration))) return false;
    if (placeDeclaration(receiver) && placeDeclared(placeDeclaration(receiver))) return false;
    return true;
  }
  function failBounds(node, array, what) {
    fail(node, `${what} is unsupported: JavaScript would leave holes in it (or set a plain property), and this array cannot hold them`
      + ' (write inside the array or at its end, `a[a.length] = x` or push; only a const or let local of a function made by an array literal,'
      + ' new Array(n) or map, or a parameter of a module function the program calls directly with such locals, can hold holes;'
      + ' see docs/language/arrays.md#holes)');
  }
  let preparing = false;
  function parameterInfo(parameter) {
    if (parameters.has(parameter)) return parameters.get(parameter);
    // (Until a call is known to give it holes, it may still be given them.)
    if (!given.has(parameter)) return undefined;
    parameters.set(parameter, undefined);
    const fn = parameter.parent;
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body || !ts.isIdentifier(parameter.name)) return undefined;
    const reason = lent.has(parameter) ? 'a parameter that may hold holes' : 'a parameter given an array with holes';
    const info = holderInfo(parameter, checker.getTypeAtLocation(parameter), reason, givenBoth.has(parameter));
    const symbol = checker.getSymbolAtLocation(parameter.name);
    info.symbol = symbol;
    parameters.set(parameter, info);
    info.mutated = checkUses(usesOf(symbol, fn.body, parameter.name), { reason, base: info.base, storesUndefined: info.undefinedToo ? () => false : mayStoreUndefined,
      owner: fn, param: parameter, both: info.undefinedToo });
    return info;
  }

  // A function that returns an array with holes: its result holds them.
  const results = new Map();
  function resultInfo(fn) {
    if (results.has(fn)) return results.get(fn);
    results.set(fn, undefined);
    const returns = [];
    (function scan(node) {
      if (node !== fn && ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) returns.push(node.expression);
      ts.forEachChild(node, scan);
    })(fn.body ?? fn);
    if (!returns.some(value => holeyValue(value)) && !returning.has(fn)) return undefined;
    const signature = checker.getSignatureFromDeclaration(fn);
    const info = holderInfo(fn.name ?? fn, signature && checker.getReturnTypeOfSignature(signature), 'a function result',
      returns.some(value => holeyValue(value, true)));
    results.set(fn, info);
    callsOf(fn).forEach(call => {
      let use = call;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)
        || ts.isConditionalExpression(use.parent) && use.parent.condition !== use && ts.isReturnStatement(returnOf(use.parent))) use = use.parent;
      const parent = use.parent;
      if (ts.isVariableDeclaration(parent) && parent.initializer === use && declared(parent)) return;
      if (ts.isReturnStatement(parent)) {
        let owner = parent.parent;
        while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
        const problem = resultProblem(parent, owner);
        if (!problem) return;
        fail(call, `the result of ${fn.name.text} may have holes and cannot be returned here: ${problem}`);
      }
      if (ts.isCallExpression(parent) && parent.arguments.includes(use)) {
        const problem = parameterProblem(parent, parent.arguments.indexOf(use), info.undefinedToo);
        if (!problem) return;
        fail(call, `the result of ${fn.name.text} may have holes and cannot be passed here: ${problem}`);
      }
      fail(call, `the result of ${fn.name.text} may have holes: it can only initialize a const or let local of a function, `
        + 'be returned or be passed to a function of the program');
    });
    return info;
  }

  // The representation of an array with holes of TypeScript type `type`.
  function holderInfo(node, type, reason, both = false) {
    const element = type && checker.isArrayType(type) && elementOf(ctx.unshared(ctx.valueType(type)));
    const base = definedOf(element) ?? element;
    if (!base || base === 'dyn' || nullishOf(base) || definedOf(base) || base === 'undefined' || base === 'unit' || holdsNull(type)) {
      fail(node, `${reason} may hold holes, which needs an array of defined elements (holes read as undefined)`);
    }
    const undefinedToo = both && Boolean(definedOf(element));
    const holder = arrayOf(optionalOf(undefinedToo ? element : base));
    return { type: holder, element, base, mutated: false, reason, undefinedToo };
  }

  // The statement a returned value (`return c ? x : y`) belongs to.
  function returnOf(node) {
    while (ts.isParenthesizedExpression(node.parent) || ts.isConditionalExpression(node.parent) && node.parent.condition !== node) node = node.parent;
    return node.parent;
  }

  // Whether an expression is an array that may have holes: a local or parameter that holds
  // them, or a call of a function that returns them (either arm of a conditional).
  // (With `both`, whether it is one that also stores `undefined`.)
  function holeyValue(node, both = false) {
    node = stripParens(ctx.stripAssertions(node));
    if (ts.isConditionalExpression(node)) return holeyValue(node.whenTrue, both) || holeyValue(node.whenFalse, both);
    const holds = info => Boolean(info && (!both || info.undefinedToo));
    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration)) return holds(declared(declaration));
      if (declaration && ts.isParameter(declaration)) return holds(parameterInfo(declaration));
      return false;
    }
    return ts.isCallExpression(node) && holds(holeyCall(node));
  }

  // What a call of a function returning an array with holes returns, or undefined.
  function holeyCall(call) {
    const { fn } = programFunction(call);
    return fn && resultInfo(fn);
  }

  // The uses of a local or parameter `symbol` in `body`, but its declaration `name`.
  function usesOf(symbol, body, name) {
    const uses = [];
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== name && checker.getSymbolAtLocation(node) === symbol) uses.push(node);
      ts.forEachChild(node, scan);
    })(body);
    return uses;
  }

  // Every direct call of a function declaration in the program, and a use of it as a value
  // (`escapes`): a function whose parameters or result hold holes must be called directly.
  const calls = new Map();
  const escapes = new Map();
  function callsOf(fn) {
    if (calls.has(fn)) return calls.get(fn);
    const symbol = checker.getSymbolAtLocation(fn.name);
    const direct = [];
    const files = ctx.sourceFiles();
    const names = namesOf(symbol, fn.name.text, checker, files);
    for (const file of files) {
      for (const node of nodesNamed(file, names)) {
        if (ts.isIdentifier(node) && node !== fn.name) {
          let target = checker.getSymbolAtLocation(node);
          if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
          if (target === symbol) {
            let use = node;
            while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
            if (ts.isCallExpression(use.parent) && use.parent.expression === use) direct.push(use.parent);
            else if (!ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent) && !ts.isImportClause(node.parent)) {
              if (!escapes.has(fn)) escapes.set(fn, node);
            }
          }
        }
      }
    }
    calls.set(fn, direct);
    return direct;
  }
  function directOnly(fn) {
    callsOf(fn);
    if (escapes.has(fn)) {
      fail(escapes.get(fn), `${fn.name.text} takes or returns an array that may have holes, so it must be called directly, not used as a value`);
    }
  }

  // The compiled type of a parameter or a function's result that holds an array with holes.
  function parameterType(parameter) {
    prepare();
    const info = parameterInfo(parameter);
    if (info) directOnly(parameter.parent);
    return info?.type;
  }
  function resultType(fn) {
    prepare();
    const info = ts.isFunctionDeclaration(fn) && fn.name && !functionOf(checker.getSymbolAtLocation(fn.name)).problem ? resultInfo(fn) : undefined;
    if (info) directOnly(fn);
    return info?.type;
  }
  // The element type a parameter holding holes reads (`T`, or `T | undefined` as declared).
  const parameterHoles = parameter => (prepare(), parameterInfo(parameter)?.element);

  function canonicalDeclaration(identifier) {
    const symbol = symbolOf(identifier);
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
  }

  // Whether an array with holes also stores `undefined` (`Vec<Option<Option<T>>>`), and the
  // defined element type of one.
  const undefinedToo = type => Boolean(definedOf(definedOf(elementOf(type))));
  const baseOf = type => undefinedToo(type) ? definedOf(definedOf(elementOf(type))) : definedOf(elementOf(type));

  // The undefined value of an optional element: a hole (`element` is what a slot holds).
  const hole = element => ({ kind: 'undefined', type: optionalOf(element) });
  // Whether a number is an array index (an integer in 0 .. 2^32 - 2; -0 counts as 0).
  const isIndex = index => binary('&&', binary('===', binary('>>>', index, num(0)), index), binary('!==', index, num(4294967295)));

  // `const a = <init>` of a holey local.
  function declaration(decl, locals, mutableLet) {
    const info = declared(decl);
    const { type } = info;
    // What a slot that is not a hole holds: `T`, or `T | undefined` when the array stores both.
    const element = definedOf(elementOf(type));
    const init = stripParens(ctx.stripAssertions(decl.initializer));
    let value;
    // A literal containing spreads but no elisions starts dense. Lower the
    // spreads normally, then give each element a present slot.
    if (ts.isArrayLiteralExpression(init) && (!init.elements.some(ts.isSpreadElement) || init.elements.some(ts.isOmittedExpression))) {
      const items = init.elements.map(item => {
        if (ts.isOmittedExpression(item)) return hole(element);
        if (ts.isSpreadElement(item)) fail(item, 'an array literal with holes cannot also spread values');
        return ctx.coerce(ctx.owned(ctx.expression(item, locals), item), optionalOf(element), item);
      });
      value = { kind: 'arrayliteral', type, items };
    } else if (isArrayConstructor(init)) {
      const length = ctx.coerce(ctx.expression(init.arguments[0], locals), 'f64', init.arguments[0]);
      value = { kind: 'arrayfill', type, length, value: hole(element) };
    } else {
      const made = ctx.expression(decl.initializer, locals);
      value = made.type === type ? made.ir : ctx.coerce(ctx.owned(made, decl.initializer), type, decl.initializer);
    }
    if (mutableLet && ctx.reassigned(decl.name)) fail(decl.name, 'an array that may have holes cannot be assigned again');
    const local = ctx.bindLocal(decl.name, { type, mutable: info.mutated, holes: info.element }, locals);
    return [{ kind: 'let', name: local.name, type, mutable: info.mutated, value }];
  }

  // `a[i] = v` (a statement) of a holey local: a write past the end leaves holes before it.
  // `a[i] op= v` (and `a[i]++` without `right`) of numbers reads the element first, a hole as
  // NaN (undefined converted to a number), then evaluates `v`.
  function write(left, right, local, locals, op = '=') {
    const element = definedOf(elementOf(local.type));
    const index = ctx.expression(left.argumentExpression, locals);
    if (index.type !== 'f64') fail(left.argumentExpression, 'element writes need a numeric index');
    const i = fresh('index');
    const v = fresh('value');
    const before = [{ kind: 'let', name: i, type: 'f64', mutable: false, value: index.ir }];
    let value;
    if (op === '=') value = ctx.coerce(ctx.owned(ctx.expression(right, locals), right), optionalOf(element), right);
    else {
      if (element !== 'f64' && element !== 'optionalnumber') fail(left, 'compound assignment of an element of an array that may have holes needs numbers');
      const old = fresh('old');
      const at = { kind: 'arrayat', input: variable(local.name), index: variable(i) };
      before.push({ kind: 'let', name: old, type: 'optionalnumber', mutable: false,
        value: element === 'f64' ? at : { kind: 'nullish', op: 'flatten', value: at } });
      const amount = right ? ctx.coerce(ctx.expression(right, locals), 'f64', right) : num(1);
      const read = { kind: 'conditional', test: { kind: 'isundefined', value: variable(old), negate: false },
        yes: { kind: 'nonfinite', value: 'nan' }, no: { kind: 'unwrap', value: variable(old) } };
      value = ctx.coerce({ type: 'f64', ir: combine(op, read, amount) }, optionalOf(element), left);
    }
    return [
      ...before,
      { kind: 'let', name: v, type: optionalOf(element), mutable: false, value },
      { kind: 'if', test: isIndex(variable(i)), yes: [
        { kind: 'while', test: binary('<', { kind: 'arraylength', input: variable(local.name) }, variable(i)),
          body: [{ kind: 'push', name: local.name, value: hole(element) }] }] },
      // An index that is not an array index would set a property: the write panics.
      { kind: 'arrayset', name: local.name, index: variable(i), op: '=', value: variable(v) },
    ];
  }

  // `delete a[i]` and `a.length = n` as statements, or undefined for another update.
  function update(node, locals) {
    const placed = placeUpdate(node, locals);
    if (placed) return placed;
    const op = ts.isBinaryExpression(node) ? (node.operatorToken.kind === K.EqualsToken ? '=' : COMPOUND.get(node.operatorToken.kind))
      : isIncrement(node) ? (node.operator === K.PlusPlusToken ? '+=' : '-=') : undefined;
    const target = ts.isDeleteExpression(node) ? stripParens(node.expression)
      : ts.isBinaryExpression(node) && op ? stripParens(node.left)
        : op ? stripParens(node.operand) : undefined;
    if (!target) return undefined;
    const isDelete = ts.isDeleteExpression(node);
    const access = isDelete ? ts.isElementAccessExpression(target) && target
      : ts.isPropertyAccessExpression(target) && target.name.text === 'length' && target;
    if (!access) return undefined;
    // (A local, or a field local of a constructor.)
    const local = holeyInput(access.expression, locals);
    if (!local?.name) return undefined;
    const element = definedOf(elementOf(local.type));
    const length = { kind: 'arraylength', input: variable(local.name) };
    if (isDelete) {
      const index = ctx.expression(access.argumentExpression, locals);
      if (index.type !== 'f64') fail(access.argumentExpression, 'delete of an array element needs a numeric index');
      const i = fresh('index');
      return [
        { kind: 'let', name: i, type: 'f64', mutable: false, value: index.ir },
        { kind: 'if', test: binary('&&', isIndex(variable(i)), binary('<', variable(i), length)),
          yes: [{ kind: 'arrayset', name: local.name, index: variable(i), op: '=', value: hole(element) }] },
      ];
    }
    // `a.length op= v` reads the length before evaluating `v`.
    const current = fresh('current');
    const before = op === '=' ? [] : [{ kind: 'let', name: current, type: 'f64', mutable: false, value: length }];
    const amount = node.right ? ctx.coerce(ctx.expression(node.right, locals), 'f64', node.right) : num(1);
    const value = op === '=' ? amount : combine(op, variable(current), amount);
    const n = fresh('length');
    return [
      ...before,
      { kind: 'let', name: n, type: 'f64', mutable: false, value },
      { kind: 'if', test: binary('!==', binary('>>>', variable(n), num(0)), variable(n)),
        yes: [{ kind: 'throw', value: { kind: 'newerror', name: 'RangeError', message: text('Invalid array length') } }] },
      { kind: 'while', test: binary('>', length, variable(n)), body: [{ kind: 'expr', value: { kind: 'arraypop', name: local.name } }] },
      { kind: 'while', test: binary('<', length, variable(n)), body: [{ kind: 'push', name: local.name, value: hole(element) }] },
    ];
  }

  // The changes of a field with holes, as statements (see `checkPlace`): element writes,
  // compound writes and increments, `delete`, length changes, `sort` and `reverse`. Each is one
  // change of the field (its operands evaluated first); `push`, `pop` and `shift` are those of
  // any array field. In a constructor before the object exists the field is a local, changed
  // as one.
  function placeUpdate(node, locals) {
    const op = ts.isBinaryExpression(node) ? (node.operatorToken.kind === K.EqualsToken ? '=' : COMPOUND.get(node.operatorToken.kind))
      : isIncrement(node) ? (node.operator === K.PlusPlusToken ? '+=' : '-=') : undefined;
    const strip = part => {
      part = stripParens(part);
      return ts.isNonNullExpression(part) ? strip(part.expression) : part;
    };
    const target = ts.isDeleteExpression(node) ? strip(node.expression)
      : ts.isBinaryExpression(node) && op ? strip(node.left)
        : op ? strip(node.operand) : undefined;
    let access;
    let kind;
    if (target && ts.isElementAccessExpression(target)) {
      access = target;
      kind = ts.isDeleteExpression(node) ? 'delete' : 'write';
    } else if (target && !ts.isDeleteExpression(node) && ts.isPropertyAccessExpression(target) && target.name.text === 'length') {
      access = target;
      kind = 'length';
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['sort', 'reverse', 'pop', 'shift'].includes(node.expression.name.text)) {
      access = node.expression;
      kind = node.expression.name.text;
    }
    if (!access) return undefined;
    if (kind === 'pop' || kind === 'shift') {
      // (Of a local as a statement: its value is dropped.)
      const local = holeyInput(access.expression, locals);
      if (local?.name) {
        const removed = ctx.expression(node, locals);
        return [{ kind: 'let', name: fresh('dropped'), type: removed.type, mutable: false, value: removed.ir }];
      }
    }
    const place = placeInput(access.expression, locals);
    if (!place) return undefined;
    if (place.name) {
      // A constructor's field local: changed as a local array with holes (`update` below).
      if (kind === 'write') return write(access, ts.isBinaryExpression(node) ? node.right : undefined, place, locals, op);
      if (kind !== 'delete' && kind !== 'length') fail(node, `${kind} of a field with holes in a constructor, before the object exists, is unsupported`);
      return undefined;
    }
    ctx.checkFieldWrite(access, [ts.isElementAccessExpression(access) && access.argumentExpression, node.right, ...(node.arguments ?? [])].filter(Boolean));
    const element = definedOf(elementOf(place.type));
    const length = () => ({ kind: 'arraylength', input: ctx.expression(access.expression, locals).ir });
    const change = (op, args) => ({ kind: 'expr', value: { kind: 'mutate', target: ctx.placeTarget(access.expression, locals), op, args } });
    if (kind === 'pop' || kind === 'shift') {
      if (node.arguments.length) fail(node, `${kind} takes no arguments`);
      return [change(kind, [])];
    }
    if (kind === 'sort' || kind === 'reverse') {
      const input = ctx.expression(access.expression, locals);
      const array = fresh('array');
      const local = { name: array, type: place.type, holes: place.holes };
      if (kind === 'reverse') {
        if (node.arguments.length) fail(node, 'reverse takes no arguments');
        return [{ kind: 'let', name: array, type: place.type, mutable: false, value: { kind: 'arraysort', input: input.ir, reverse: true } },
          change('writeback', [{ kind: 'move', name: array }])];
      }
      if (node.arguments.length > 1) fail(node, 'sort takes at most a comparator');
      if (!node.arguments.length && !['text', 'f64', 'bool'].includes(place.place.base)) {
        fail(node, 'sort without a comparator compares strings; supported for string, number and boolean arrays');
      }
      const symbol = place.place.symbol;
      if (node.arguments.length) {
        (function scan(child) {
          if ((ts.isIdentifier(child) || ts.isPrivateIdentifier(child)) && checker.getSymbolAtLocation(child) === symbol) fail(child, 'a sort comparator cannot use the array it sorts');
          ts.forEachChild(child, scan);
        })(node.arguments[0]);
      }
      const compare = node.arguments.length ? ctx.comparator(node, locals) : undefined;
      return [{ kind: 'let', name: array, type: place.type, mutable: true, value: input.ir },
        ...sort(local, compare, node),
        change('writeback', [{ kind: 'move', name: array }])];
    }
    if (kind === 'delete') {
      const index = ctx.expression(access.argumentExpression, locals);
      if (index.type !== 'f64') fail(access.argumentExpression, 'delete of an array element needs a numeric index');
      return [change('holedelete', [index.ir])];
    }
    if (kind === 'length') {
      // `a.length op= v` reads the length before evaluating `v`.
      const current = fresh('current');
      const before = op === '=' ? [] : [{ kind: 'let', name: current, type: 'f64', mutable: false, value: length() }];
      const amount = node.right ? ctx.coerce(ctx.expression(node.right, locals), 'f64', node.right) : num(1);
      const value = op === '=' ? amount : combine(op, variable(current), amount);
      const n = fresh('length');
      return [
        ...before,
        { kind: 'let', name: n, type: 'f64', mutable: false, value },
        { kind: 'if', test: binary('!==', binary('>>>', variable(n), num(0)), variable(n)),
          yes: [{ kind: 'throw', value: { kind: 'newerror', name: 'RangeError', message: text('Invalid array length') } }] },
        change('holelength', [variable(n)]),
      ];
    }
    // An element write: the index, then (for a compound write) the old element, then the value.
    const index = ctx.expression(access.argumentExpression, locals);
    if (index.type !== 'f64') fail(access.argumentExpression, 'element writes need a numeric index');
    const i = fresh('index');
    const v = fresh('value');
    const before = [{ kind: 'let', name: i, type: 'f64', mutable: false, value: index.ir }];
    let value;
    if (op === '=') value = ctx.coerce(ctx.owned(ctx.expression(node.right, locals), node.right), optionalOf(element), node.right);
    else {
      if (element !== 'f64') fail(access, 'compound assignment of an element of an array that may have holes needs numbers');
      const old = fresh('old');
      before.push({ kind: 'let', name: old, type: 'optionalnumber', mutable: false,
        value: { kind: 'arrayat', input: ctx.expression(access.expression, locals).ir, index: variable(i) } });
      const amount = node.right ? ctx.coerce(ctx.expression(node.right, locals), 'f64', node.right) : num(1);
      const read = { kind: 'conditional', test: { kind: 'isundefined', value: variable(old), negate: false },
        yes: { kind: 'nonfinite', value: 'nan' }, no: { kind: 'unwrap', value: variable(old) } };
      value = ctx.coerce({ type: 'f64', ir: combine(op, read, amount) }, optionalOf(element), access);
    }
    return [...before, { kind: 'let', name: v, type: optionalOf(element), mutable: false, value }, change('holeset', [variable(i), variable(v)])];
  }

  // `i in a` and `Object.hasOwn(a, i)` of a holey local: an element that is not a hole.
  function has(arrayNode, keyNode, locals) {
    const local = holeyInput(arrayNode, locals);
    if (!local) return undefined;
    // (`i in a` evaluates `i` first; `Object.hasOwn(a, i)` evaluates `a` first.)
    const keyFirst = ts.isBinaryExpression(keyNode.parent) && keyNode.parent.left === keyNode;
    let input;
    if (!local.name && !keyFirst) input = ctx.expression(arrayNode, locals);
    const key = ctx.expression(keyNode, locals);
    if (key.type !== 'f64') fail(keyNode, 'membership in an array with holes needs a numeric index');
    if (!local.name) input ??= ctx.expression(arrayNode, locals);
    return { type: 'bool', ir: { kind: 'isundefined', negate: true,
      value: { kind: 'arrayat', input: local.name ? variable(local.name) : input.ir, index: key.ir } } };
  }

  // The holey local an array expression names, if it is one. Its `holes` is the element type
  // the program reads (`T`, or `T | undefined` as declared).
  const holeyInput = (node, locals) => {
    const receiver = stripParens(node);
    const local = ts.isIdentifier(receiver) && locals.get(checker.getSymbolAtLocation(receiver));
    return local?.holes ? local : placeInput(receiver, locals);
  };

  // The callback of a method that skips holes, over the optional elements: a hole returns
  // `skip` at once, an element binds the callback's element name to its value.
  function skipping(callback, element, skip, type) {
    const slot = fresh('slot');
    const body = [{ kind: 'if', test: { kind: 'isundefined', value: variable(slot), negate: false }, yes: [{ kind: 'return', value: skip }] }];
    // A slot of an array of `T | undefined` elements without stored `undefined` is the element.
    const read = elementOf(type) === element ? variable(slot) : { kind: 'unwrap', value: variable(slot) };
    if (callback.element && mentions(callback.body, callback.element)) {
      body.push({ kind: 'let', name: callback.element, type: element, mutable: false, value: read });
    }
    return { ...callback, element: slot, body: [...body, ...callback.body] };
  }

  // A callback method of a holey local (`op` as in transpile's CALLBACK_OPS), or undefined for
  // the methods that visit holes as `undefined` (the find family).
  function callbackMethod(op, local, input, lower, { callType, resultType, initial, node }) {
    if (!SKIPPING.has(op)) return undefined;
    // The element as the callback reads it (`T`, or `T | undefined` as declared).
    const element = local.holes;
    if (op === 'map') {
      const mapped = elementOf(callType);
      if (!mapped || nullishOf(mapped) || definedOf(definedOf(mapped))) fail(node, 'map of an array with holes needs a result whose elements cannot be null');
      const result = optionalOf(mapped);
      const callback = skipping(lower(element, result), element, hole(mapped), local.type);
      return { type: arrayOf(result), ir: { kind: 'arraycallback', op: 'map', input: input.ir, callback } };
    }
    if (op === 'foreach') {
      const callback = skipping(lower(element, 'optionalnumber'), element, { kind: 'undefined', type: 'optionalnumber' }, local.type);
      return { type: 'void', ir: { kind: 'foreach', input: input.ir, callback } };
    }
    const callback = lower(element, resultType);
    if (op === 'filter') {
      const kept = { kind: 'arraycallback', op: 'filter', input: input.ir, callback: skipping(callback, element, { kind: 'literal', type: 'bool', value: 'false' }, local.type) };
      if (elementOf(local.type) === element) return { type: input.type, ir: kept };
      const item = fresh('kept');
      return { type: arrayOf(element), ir: { kind: 'arraycallback', op: 'map', input: kept,
        callback: { element: item, type: element, body: [{ kind: 'return', value: { kind: 'unwrap', value: variable(item) } }] } } };
    }
    if (op === 'some' || op === 'every') {
      const skip = { kind: 'literal', type: 'bool', value: op === 'every' ? 'true' : 'false' };
      return { type: 'bool', ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip, local.type) } };
    }
    if (op === 'flatmap') {
      const skip = { kind: 'arrayliteral', type: resultType, items: [] };
      return { type: resultType, ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip, local.type) } };
    }
    // reduce and reduceRight: a hole leaves the accumulator as it is.
    const skip = variable(callback.accumulator);
    return { type: resultType, ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip, local.type), initial: initial() } };
  }

  // `a.indexOf(x, from?)`, `a.lastIndexOf(x, from?)` and `a.includes(x, from?)` of a holey
  // local: holes are skipped (`includes` reads them as undefined, which a defined argument never
  // equals). `start` is the IR of `from` as a number (an explicit `undefined` already 0).
  function search(name, input, needle, start) {
    const element = baseOf(input.type);
    if (!['f64', 'text', 'bool'].includes(element)) return 'unsupported';
    const both = undefinedToo(input.type);
    const slot = fresh('slot');
    const wanted = fresh('needle');
    const value = { kind: 'unwrap', value: variable(slot) };
    const item = both ? { kind: 'unwrap', value } : value;
    const isHole = { kind: 'isundefined', value: variable(slot), negate: false };
    // A stored `undefined` (only an array that stores both has one).
    const isUndefined = both && binary('&&', { ...isHole, negate: true }, { kind: 'isundefined', value, negate: false });
    let test;
    if (needle.type === 'undefined') {
      // `includes` reads a hole as undefined; `indexOf` and `lastIndexOf` skip holes.
      test = name === 'includes' ? (both ? binary('||', isHole, isUndefined) : isHole) : both ? isUndefined : { kind: 'literal', type: 'bool', value: 'false' };
    } else {
      let same = binary('===', item, variable(wanted));
      if (name === 'includes' && element === 'f64') {
        same = binary('||', same, binary('&&', binary('!==', item, item), binary('!==', variable(wanted), variable(wanted))));
      }
      test = binary('&&', { ...isHole, negate: true }, both ? binary('&&', { kind: 'isundefined', value, negate: true }, same) : same);
    }
    const op = name === 'includes' ? 'some' : name === 'indexOf' ? 'findindex' : 'findlastindex';
    const callback = { element: slot, type: 'bool', body: [] };
    let found = { kind: 'arraycallback', op, input: input.ir, callback };
    if (start) {
      // ToIntegerOrInfinity of the start, counted from the end when negative (the length is read
      // after the arguments, as in JavaScript): a forward search visits the indices from it, a
      // backward one those up to it.
      const raw = fresh('start');
      const from = fresh('from');
      const bound = fresh('bound');
      const index = fresh('at');
      const truncated = { kind: 'math', name: 'trunc', value: variable(raw) };
      const integer = { kind: 'conditional', test: binary('!==', variable(raw), variable(raw)), yes: num(0), no: truncated };
      const length = { kind: 'arraylength', input: input.ir };
      const last = name === 'lastIndexOf';
      const relative = { kind: 'conditional', test: binary(last ? '>=' : '<', variable(from), num(0)),
        yes: last ? variable(from) : binary('+', length, variable(from)), no: last ? binary('+', length, variable(from)) : variable(from) };
      callback.index = index;
      test = binary('&&', binary(last ? '<=' : '>=', variable(index), variable(bound)), test);
      found = { kind: 'bind', name: from, value: integer, then: { kind: 'bind', name: bound, value: relative, then: found } };
      found = { kind: 'bind', name: raw, value: start, then: found };
    }
    callback.body.push({ kind: 'return', value: test });
    if (needle.type === 'undefined') return { type: name === 'includes' ? 'bool' : 'f64', ir: found };
    return { type: name === 'includes' ? 'bool' : 'f64', ir: { kind: 'bind', name: wanted, value: needle.ir, then: found } };
  }

  // The parts of `a.sort(compare?)` of a holey local: the defined elements (`values`), sorted
  // (`sorted`, read from `values`), then the stored `undefined` elements (`undefs`, counted from
  // the array before the sort, only when the array stores both) and then the holes. A
  // comparator is never called with either. `lower(type)` lowers the comparator for elements of
  // a type.
  function sortParts(local, lower, node) {
    const base = baseOf(local.type);
    const both = undefinedToo(local.type);
    // A comparator reads the elements as declared: `T | undefined` sorts the defined optional
    // elements themselves, `T` their values.
    const declaredOptional = Boolean(lower && definedOf(local.holes));
    const optionalBase = optionalOf(base);
    const kept = fresh('kept');
    const present = value => ({ kind: 'isundefined', value, negate: true });
    const unwrap = value => ({ kind: 'unwrap', value });
    let dense = { kind: 'arraycallback', op: 'filter', input: variable(local.name),
      callback: { element: kept, type: 'bool', body: [{ kind: 'return',
        value: both ? binary('&&', present(variable(kept)), present(unwrap(variable(kept)))) : present(variable(kept)) }] } };
    if (both || !declaredOptional) {
      const item = fresh('item');
      const read = both && !declaredOptional ? unwrap(unwrap(variable(item))) : unwrap(variable(item));
      dense = { kind: 'arraycallback', op: 'map', input: dense,
        callback: { element: item, type: declaredOptional ? optionalBase : base, body: [{ kind: 'return', value: read }] } };
    }
    const values = fresh('values');
    let sorted = { kind: 'arraysort', input: { kind: 'move', name: values } };
    if (lower) sorted.callback = lower(local.holes);
    const sortedType = declaredOptional ? optionalBase : base;
    if (declaredOptional) sorted.defined = true;
    if (sortedType !== elementOf(local.type)) {
      const back = fresh('back');
      sorted = { kind: 'arraycallback', op: 'map', input: sorted,
        callback: { element: back, type: elementOf(local.type), body: [{ kind: 'return', value: ctx.coerce({ type: sortedType, ir: variable(back) }, elementOf(local.type), node) }] } };
    }
    const slot = fresh('slot');
    const undefs = both && { kind: 'arraylength', input: { kind: 'arraycallback', op: 'filter', input: variable(local.name),
      callback: { element: slot, type: 'bool', body: [{ kind: 'return',
        value: binary('&&', present(variable(slot)), { kind: 'isundefined', value: unwrap(variable(slot)), negate: false }) }] } } };
    const stored = { kind: 'some', value: { kind: 'undefined', type: optionalBase } };
    return { values, valuesType: arrayOf(sortedType), dense, sorted, undefs, stored, slot: definedOf(elementOf(local.type)) };
  }

  // `a.sort(compare?)` of a holey local, as a statement: the elements are sorted and written
  // back first, the stored `undefined` elements and the holes after them.
  function sort(local, lower, node) {
    const { values, valuesType, dense, sorted, undefs, stored, slot } = sortParts(local, lower, node);
    const count = fresh('count');
    const length = { kind: 'arraylength', input: variable(local.name) };
    const statements = [
      { kind: 'let', name: count, type: 'f64', mutable: false, value: length },
    ];
    const missing = fresh('undefs');
    if (undefs) statements.push({ kind: 'let', name: missing, type: 'f64', mutable: false, value: undefs });
    statements.push({ kind: 'let', name: values, type: valuesType, mutable: false, value: dense },
      { kind: 'assign', name: local.name, op: '=', value: sorted });
    if (undefs) {
      const upto = fresh('upto');
      statements.push({ kind: 'let', name: upto, type: 'f64', mutable: false, value: binary('+', length, variable(missing)) },
        { kind: 'while', test: binary('<', length, variable(upto)), body: [{ kind: 'push', name: local.name, value: stored }] });
    }
    statements.push({ kind: 'while', test: binary('<', length, variable(count)), body: [{ kind: 'push', name: local.name, value: hole(slot) }] });
    return statements;
  }

  // `a.sort(compare?)` of a holey local used as a value: the sorted elements, then the stored
  // `undefined` elements and the holes, assigned to the local; the value is a copy of the array,
  // which its reader only reads.
  function sortValue(local, lower, node) {
    const { values, dense, sorted, undefs, stored, slot } = sortParts(local, lower, node);
    const count = fresh('count');
    const missing = fresh('undefs');
    const parts = [sorted];
    if (undefs) parts.push({ kind: 'arrayfill', type: local.type, length: variable(missing), value: stored });
    parts.push({ kind: 'arrayfill', type: local.type, length: variable(count), value: hole(slot) });
    let holesLeft = binary('-', variable(count), { kind: 'arraylength', input: variable(values) });
    if (undefs) holesLeft = binary('-', holesLeft, variable(missing));
    let made = { kind: 'bind', name: values, value: dense,
      then: { kind: 'bind', name: count, value: holesLeft,
        then: { kind: 'assignvalue', name: local.name, value: { kind: 'arrayconcat', type: local.type, parts } } } };
    if (undefs) made = { kind: 'bind', name: missing, value: undefs, then: made };
    return { kind: 'bind', name: count, value: { kind: 'arraylength', input: variable(local.name) }, then: made };
  }

  // `a.reverse()` of a holey local: the holes reverse with the elements.
  function reverse(local, statement) {
    // (A parameter, which its callers lend, is read as a copy.)
    const reversed = { kind: 'arraysort', input: { kind: local.parameter ? 'copy' : 'move', name: local.name }, reverse: true };
    return statement ? [{ kind: 'assign', name: local.name, op: '=', value: reversed }]
      : { kind: 'assignvalue', name: local.name, value: reversed };
  }

  // A read of an array that stores holes and `undefined` where the two read the same (the
  // methods below, `for...of`, spreads, `Array.from`, `JSON.stringify`): an array of `T |
  // undefined` (a copy). Other uses keep the array (`value`) as it is.
  const FLAT_READS = new Set(['join', 'slice', 'keys', 'entries', 'values', 'find', 'findIndex', 'findLast', 'findLastIndex']);
  function flatRead(node, value) {
    if (!undefinedToo(value.type)) return value;
    const parent = parentOf(node);
    const site = outermost(node);
    let flat = false;
    if (ts.isPropertyAccessExpression(parent) && outermost(parent.expression) === site && FLAT_READS.has(parent.name.text)) {
      const call = outermost(parent).parent;
      const callback = ts.isCallExpression(call) && call.arguments[0] && stripParens(call.arguments[0]);
      if (parent.name.text.startsWith('find') && callback && ts.isFunctionLike(callback) && callback.parameters.length > 2) {
        fail(callback.parameters[2], `${parent.name.text} of an array that stores both holes and undefined cannot take the array as an argument`);
      }
      flat = true;
    } else if (ts.isForOfStatement(parent) && outermost(parent.expression) === site || ts.isSpreadElement(parent)) flat = true;
    else if (ts.isCallExpression(parent) && (builtinCall(parent, 'Array', 'from') || builtinCall(parent, 'JSON', 'stringify'))
      && parent.arguments[0] && outermost(parent.arguments[0]) === site) flat = true;
    if (!flat) return value;
    const item = fresh('item');
    const slot = definedOf(elementOf(value.type));
    return { type: arrayOf(slot), ir: { kind: 'arraycallback', op: 'map', input: value.ir,
      callback: { element: item, type: slot, body: [{ kind: 'return', value: { kind: 'nullish', op: 'flatten', value: variable(item) } }] } } };
  }

  // Whether `items.map(callback)` initializes a local that holds the holes a live map leaves.
  function liveMap(call) {
    let decl = call.parent;
    while (decl && (ts.isParenthesizedExpression(decl) || ts.isAsExpression(decl) || ts.isNonNullExpression(decl))) decl = decl.parent;
    return Boolean(decl && ts.isVariableDeclaration(decl) && decided.get(decl)?.reason === LIVE_MAP);
  }

  // Whether an identifier is a parameter holding holes that its function returns (as a copy).
  function returnedParameter(node) {
    const declaration = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
    return Boolean(declaration && ts.isParameter(declaration) && parameters.get(declaration) && ts.isReturnStatement(returnOf(outermost(node))));
  }

  // Whether a parameter's function may change (and leave holes in) the array its caller lends.
  const lentParameter = parameter => (prepare(), lent.has(parameter));

  return { returnedParameter, lentParameter, liveMap, declared, declaration, write, update, has, callbackMethod, search, sort, holeyInput, parameterType, parameterHoles, resultType, holeyValue, sortValue, reverse, undefinedToo, baseOf, prepare, flatRead, fieldType, valueOf: lowerPlaceValue, isValue: node => placeValues.has(node) };
}
