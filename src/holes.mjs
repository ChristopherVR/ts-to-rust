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
// `for...of`, spreads, `Array.from` and console output, can hold holes. Any other use (passing
// it to a function, storing or returning it, assigning it again) fails at conversion.
import ts from 'typescript';

const K = ts.SyntaxKind;
const LIVE_MAP = 'the map result of a shared array its callback may change';

// The methods a hole-holding local may call. The second set changes it.
const READS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap', 'find',
  'findIndex', 'findLast', 'findLastIndex', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at', 'keys', 'entries',
  'values', 'slice']);
const CHANGES = new Set(['push', 'pop', 'sort']);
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
  const { checker, fail, stripParens, elementOf, definedOf, nullishOf, optionalOf, arrayOf } = ctx;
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

  // What a declaration of an array with holes holds, or undefined for any other declaration.
  function declared(decl) {
    if (decided.has(decl)) return decided.get(decl);
    decided.set(decl, undefined);
    const info = analyze(decl);
    decided.set(decl, info);
    return info;
  }

  function analyze(decl) {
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
      || ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'map';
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
      else if (ctx.mapReadsLive(init)) reason = LIVE_MAP;
    }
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
        else if (ts.isBinaryExpression(above) && above.left === access && above.operatorToken.kind === K.EqualsToken) {
          const index = stripParens(parent.argumentExpression);
          if (plusLength(index, symbol)) reason ??= 'a write past the end';
          else if (literalLength !== undefined && ts.isNumericLiteral(index) && Number(index.text) > literalLength) reason ??= 'a write past the end';
        }
      } else if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') {
        const access = outermost(parent);
        if (ts.isBinaryExpression(access.parent) && access.parent.left === access
            && [K.EqualsToken, ...COMPOUND.keys()].includes(access.parent.operatorToken.kind)) {
          reason ??= 'a length assignment';
        } else if (isIncrement(access.parent)) reason ??= 'a length assignment';
      }
    }
    if (!reason) return undefined;
    const element = elementOf(ctx.unshared(ctx.valueType(declaredType)));
    // `None` is a hole: the elements must not be stored `undefined`. TypeScript gives a
    // literal with holes the type `(T | undefined)[]`; that is exact while the program never
    // stores `undefined` itself.
    const base = definedOf(element) ?? element;
    // Dynamically typed arrays (`unknown[]`) keep their own holes (src/dynamic.mjs).
    if (!element || base === 'dyn') return undefined;
    if (!base || nullishOf(base) || definedOf(base) || base === 'undefined' || base === 'unit') {
      fail(decl, `${reason} needs an array of defined elements (holes read as undefined)`);
    }
    const mayBeUndefined = node => {
      const type = checker.getTypeAtLocation(node);
      return Boolean(type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)
        || type.isUnion() && type.types.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
    };
    const storesUndefined = value => value && !ts.isOmittedExpression(value) && !ts.isSpreadElement(value) && mayBeUndefined(value);
    if (ts.isArrayLiteralExpression(init) && init.elements.some(storesUndefined)) {
      fail(init, `${reason}: storing undefined in an array that may have holes is unsupported (a hole and undefined would be told apart)`);
    }
    const type = arrayOf(optionalOf(base));
    if (ctx.isShared(type)) fail(decl, `${reason}: an array with holes cannot share its kind with arrays of optional elements another reference holds`);
    let mutated = false;
    for (const use of uses) {
      const parent = parentOf(use);
      const site = outermost(use);
      const unsupported = what => fail(use, `an array that may have holes (${reason}) ${what}`);
      if (ts.isElementAccessExpression(parent) && outermost(parent.expression) === site) {
        const access = outermost(parent);
        const above = access.parent;
        if (ts.isDeleteExpression(above)) {
          if (!ts.isExpressionStatement(above.parent)) unsupported('supports delete only as a statement');
          mutated = true;
        } else if (ts.isBinaryExpression(above) && above.left === access && ts.isAssignmentOperator(above.operatorToken.kind)) {
          const compound = above.operatorToken.kind !== K.EqualsToken;
          if (compound && (base !== 'f64' || !COMPOUND.has(above.operatorToken.kind) || above.operatorToken.kind === K.AsteriskAsteriskEqualsToken)) {
            unsupported('supports compound element assignments only of numbers, with arithmetic operators other than **= or bitwise operators');
          }
          if (!isStatement(above)) unsupported('supports element writes only as statements');
          if (!compound && storesUndefined(above.right)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
          mutated = true;
        } else if (isIncrement(above)) {
          if (base !== 'f64') unsupported('can increment or decrement only number elements');
          if (!isStatement(above)) unsupported('supports element increments only as statements');
          mutated = true;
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
            mutated = true;
          } else if (isIncrement(access.parent)) {
            if (!isStatement(access.parent)) unsupported('supports length changes only as statements');
            mutated = true;
          }
          continue;
        }
        if (ts.isCallExpression(access.parent) && access.parent.expression === access && (READS.has(name) || CHANGES.has(name))) {
          if (CHANGES.has(name)) mutated = true;
          if (name === 'push' && access.parent.arguments.some(storesUndefined)) unsupported('cannot store undefined (a hole and undefined would be told apart)');
          if (name === 'push' && access.parent.arguments.some(ts.isSpreadElement)) unsupported('cannot push spread values');
          if (name === 'sort' && !ts.isExpressionStatement(access.parent.parent)) unsupported('can be sorted only as a statement');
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
      unsupported('can only be indexed, measured, iterated, spread or used with its array methods where it is declared; '
        + 'it cannot be passed, stored, returned or captured by value');
    }
    // `element` is what the program reads: `T`, or `T | undefined` as TypeScript declared it.
    return { type, element, base, mutated, reason, symbol };
  }

  function canonicalDeclaration(identifier) {
    const symbol = symbolOf(identifier);
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
  }

  // The undefined value of an optional element: a hole.
  const hole = (element, node) => ctx.coerce({ type: 'undefined', ir: null }, optionalOf(element), node);
  // Whether a number is an array index (an integer in 0 .. 2^32 - 2; -0 counts as 0).
  const isIndex = index => binary('&&', binary('===', binary('>>>', index, num(0)), index), binary('!==', index, num(4294967295)));

  // `const a = <init>` of a holey local.
  function declaration(decl, locals, mutableLet) {
    const info = declared(decl);
    const { type, base: element } = info;
    const init = stripParens(ctx.stripAssertions(decl.initializer));
    let value;
    if (ts.isArrayLiteralExpression(init)) {
      const items = init.elements.map(item => {
        if (ts.isOmittedExpression(item)) return hole(element, item);
        if (ts.isSpreadElement(item)) fail(item, 'an array literal with holes cannot also spread values');
        return ctx.coerce(ctx.owned(ctx.expression(item, locals), item), optionalOf(element), item);
      });
      value = { kind: 'arrayliteral', type, items };
    } else if (isArrayConstructor(init)) {
      const length = ctx.coerce(ctx.expression(init.arguments[0], locals), 'f64', init.arguments[0]);
      value = { kind: 'arrayfill', type, length, value: hole(element, init) };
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
      if (element !== 'f64') fail(left, 'compound assignment of an element of an array that may have holes needs numbers');
      const old = fresh('old');
      before.push({ kind: 'let', name: old, type: 'optionalnumber', mutable: false,
        value: { kind: 'arrayat', input: variable(local.name), index: variable(i) } });
      const amount = right ? ctx.coerce(ctx.expression(right, locals), 'f64', right) : num(1);
      const read = { kind: 'conditional', test: { kind: 'isundefined', value: variable(old), negate: false },
        yes: { kind: 'nonfinite', value: 'nan' }, no: { kind: 'unwrap', value: variable(old) } };
      value = ctx.coerce({ type: 'f64', ir: combine(op, read, amount) }, 'optionalnumber', left);
    }
    return [
      ...before,
      { kind: 'let', name: v, type: optionalOf(element), mutable: false, value },
      { kind: 'if', test: isIndex(variable(i)), yes: [
        { kind: 'while', test: binary('<', { kind: 'arraylength', input: variable(local.name) }, variable(i)),
          body: [{ kind: 'push', name: local.name, value: hole(element, left) }] }] },
      // An index that is not an array index would set a property: the write panics.
      { kind: 'arrayset', name: local.name, index: variable(i), op: '=', value: variable(v) },
    ];
  }

  // `delete a[i]` and `a.length = n` as statements, or undefined for another update.
  function update(node, locals) {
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
    const receiver = stripParens(access.expression);
    const local = ts.isIdentifier(receiver) && locals.get(checker.getSymbolAtLocation(receiver));
    if (!local?.holes) return undefined;
    const element = definedOf(elementOf(local.type));
    const length = { kind: 'arraylength', input: variable(local.name) };
    if (isDelete) {
      const index = ctx.expression(access.argumentExpression, locals);
      if (index.type !== 'f64') fail(access.argumentExpression, 'delete of an array element needs a numeric index');
      const i = fresh('index');
      return [
        { kind: 'let', name: i, type: 'f64', mutable: false, value: index.ir },
        { kind: 'if', test: binary('&&', isIndex(variable(i)), binary('<', variable(i), length)),
          yes: [{ kind: 'arrayset', name: local.name, index: variable(i), op: '=', value: hole(element, node) }] },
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
      { kind: 'while', test: binary('<', length, variable(n)), body: [{ kind: 'push', name: local.name, value: hole(element, node) }] },
    ];
  }

  // `i in a` and `Object.hasOwn(a, i)` of a holey local: an element that is not a hole.
  function has(arrayNode, keyNode, locals) {
    const receiver = stripParens(arrayNode);
    const local = ts.isIdentifier(receiver) && locals.get(checker.getSymbolAtLocation(receiver));
    if (!local?.holes) return undefined;
    const key = ctx.expression(keyNode, locals);
    if (key.type !== 'f64') fail(keyNode, 'membership in an array with holes needs a numeric index');
    return { type: 'bool', ir: { kind: 'isundefined', negate: true,
      value: { kind: 'arrayat', input: variable(local.name), index: key.ir } } };
  }

  // The holey local an array expression names, if it is one. Its `holes` is the element type
  // the program reads (`T`, or `T | undefined` as declared).
  const holeyInput = (node, locals) => {
    const receiver = stripParens(node);
    const local = ts.isIdentifier(receiver) && locals.get(checker.getSymbolAtLocation(receiver));
    return local?.holes ? local : undefined;
  };

  // The callback of a method that skips holes, over the optional elements: a hole returns
  // `skip` at once, an element binds the callback's element name to its value.
  function skipping(callback, element, skip) {
    const slot = fresh('slot');
    const body = [{ kind: 'if', test: { kind: 'isundefined', value: variable(slot), negate: false }, yes: [{ kind: 'return', value: skip }] }];
    const read = definedOf(element) ? variable(slot) : { kind: 'unwrap', value: variable(slot) };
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
      if (!mapped || definedOf(mapped) || nullishOf(mapped)) fail(node, 'map of an array with holes needs a result whose elements cannot be undefined or null');
      const result = optionalOf(mapped);
      const callback = skipping(lower(element, result), element, hole(mapped, node));
      return { type: arrayOf(result), ir: { kind: 'arraycallback', op: 'map', input: input.ir, callback } };
    }
    if (op === 'foreach') {
      const callback = skipping(lower(element, 'optionalnumber'), element, { kind: 'undefined', type: 'optionalnumber' });
      return { type: 'void', ir: { kind: 'foreach', input: input.ir, callback } };
    }
    const callback = lower(element, resultType);
    if (op === 'filter') {
      const kept = { kind: 'arraycallback', op: 'filter', input: input.ir, callback: skipping(callback, element, { kind: 'literal', type: 'bool', value: 'false' }) };
      if (definedOf(element)) return { type: input.type, ir: kept };
      const item = fresh('kept');
      return { type: arrayOf(element), ir: { kind: 'arraycallback', op: 'map', input: kept,
        callback: { element: item, type: element, body: [{ kind: 'return', value: { kind: 'unwrap', value: variable(item) } }] } } };
    }
    if (op === 'some' || op === 'every') {
      const skip = { kind: 'literal', type: 'bool', value: op === 'every' ? 'true' : 'false' };
      return { type: 'bool', ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip) } };
    }
    if (op === 'flatmap') {
      const skip = { kind: 'arrayliteral', type: resultType, items: [] };
      return { type: resultType, ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip) } };
    }
    // reduce and reduceRight: a hole leaves the accumulator as it is.
    const skip = variable(callback.accumulator);
    return { type: resultType, ir: { kind: 'arraycallback', op, input: input.ir, callback: skipping(callback, element, skip), initial: initial() } };
  }

  // `a.indexOf(x, from?)`, `a.lastIndexOf(x, from?)` and `a.includes(x, from?)` of a holey
  // local: holes are skipped (`includes` reads them as undefined, which a defined argument never
  // equals). `start` is the IR of `from` as a number (an explicit `undefined` already 0).
  function search(name, input, needle, start) {
    const element = definedOf(elementOf(input.type));
    if (!['f64', 'text', 'bool'].includes(element)) return 'unsupported';
    const slot = fresh('slot');
    const wanted = fresh('needle');
    const item = { kind: 'unwrap', value: variable(slot) };
    let same = binary('===', item, variable(wanted));
    if (name === 'includes' && element === 'f64') {
      same = binary('||', same, binary('&&', binary('!==', item, item), binary('!==', variable(wanted), variable(wanted))));
    }
    let test = binary('&&', { kind: 'isundefined', value: variable(slot), negate: true }, same);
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
    return { type: name === 'includes' ? 'bool' : 'f64', ir: { kind: 'bind', name: wanted, value: needle.ir, then: found } };
  }

  // `a.sort(compare?)` of a holey local, as a statement: the elements are sorted and written
  // back first, the holes after them (a comparator is never called with a hole). `lower(type)`
  // lowers the comparator for elements of a type.
  function sort(local, lower, node) {
    const base = definedOf(elementOf(local.type));
    // A comparator reads the elements as declared: `T | undefined` sorts the defined optional
    // elements themselves, `T` their values.
    const declaredOptional = Boolean(lower && definedOf(local.holes));
    const values = fresh('values');
    const count = fresh('count');
    const kept = fresh('kept');
    let dense = { kind: 'arraycallback', op: 'filter', input: variable(local.name),
      callback: { element: kept, type: 'bool', body: [{ kind: 'return', value: { kind: 'isundefined', value: variable(kept), negate: true } }] } };
    if (!declaredOptional) {
      const item = fresh('item');
      dense = { kind: 'arraycallback', op: 'map', input: dense,
        callback: { element: item, type: base, body: [{ kind: 'return', value: { kind: 'unwrap', value: variable(item) } }] } };
    }
    let sorted = { kind: 'arraysort', input: { kind: 'move', name: values } };
    if (lower) sorted.callback = lower(local.holes);
    if (declaredOptional) sorted.defined = true;
    else {
      const back = fresh('back');
      sorted = { kind: 'arraycallback', op: 'map', input: sorted,
        callback: { element: back, type: optionalOf(base), body: [{ kind: 'return', value: ctx.coerce({ type: base, ir: variable(back) }, optionalOf(base), node) }] } };
    }
    return [
      { kind: 'let', name: count, type: 'f64', mutable: false, value: { kind: 'arraylength', input: variable(local.name) } },
      { kind: 'let', name: values, type: declaredOptional ? local.type : arrayOf(base), mutable: false, value: dense },
      { kind: 'assign', name: local.name, op: '=', value: sorted },
      { kind: 'while', test: binary('<', { kind: 'arraylength', input: variable(local.name) }, variable(count)),
        body: [{ kind: 'push', name: local.name, value: hole(base, node) }] },
    ];
  }

  // Whether `items.map(callback)` initializes a local that holds the holes a live map leaves.
  function liveMap(call) {
    let decl = call.parent;
    while (decl && (ts.isParenthesizedExpression(decl) || ts.isAsExpression(decl) || ts.isNonNullExpression(decl))) decl = decl.parent;
    return Boolean(decl && ts.isVariableDeclaration(decl) && decided.get(decl)?.reason === LIVE_MAP);
  }

  return { liveMap, declared, declaration, write, update, has, callbackMethod, search, sort, holeyInput };
}
