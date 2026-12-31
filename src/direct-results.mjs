// What a function returning a value or a promise of it returned, tested before it is used:
//
//   let bytes = serialize();                       const held = serialize();
//   if (isThenable(bytes)) bytes = await bytes;    let bytes: Bytes = __tsr_isDirect(held) ? __tsr_directValue(held) : await held;
//
//   const done = write(bytes);                     const held = write(bytes);
//   if (done instanceof Promise) await done;       if (!__tsr_isDirect(held)) await held;
//
// Such a result is held as a promise, which knows whether the function returned the value itself
// (`Promise::direct` in native/src/async_runtime.rs). The test may be `instanceof Promise` or a
// predicate of the program that only looks at `typeof`, `null` and `then`: every promise passes it
// and no other value does.
import ts from 'typescript';
import { rewriteEverydayForms } from './everyday-forms.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;
export const IS_DIRECT = '__tsr_isDirect';
export const DIRECT_VALUE = '__tsr_directValue';
// The start of the names of the constants holding such a result.
export const HELD_RESULT = '__tsr_returned_';

export const rewriteDirectResults = (program, entry, host, errorsOf) => rewriteEverydayForms(program, entry, host, errorsOf, [directResults]);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)
      || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const partsOf = type => type.isUnion() ? type.types : [type];

function directResults(node, list, { checker, isLibrary }) {
  if (ts.isSourceFile(node)) {
    declareTests(node, list, checker, isLibrary);
    return;
  }
  if (!ts.isVariableStatement(node) || node.declarationList.declarations.length !== 1
      || !(node.declarationList.flags & ts.NodeFlags.BlockScoped) || !ts.isBlock(node.parent)) return;
  const result = heldResult(node, checker, isLibrary);
  if (result) list.push(...result);
}

// The functions the rewritten code asks, declared once in each module that has such a result.
function declareTests(file, list, checker, isLibrary) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 && ts.isBlock(node.parent)
        && heldResult(node, checker, isLibrary)) found = true;
    ts.forEachChild(node, visit);
  })(file);
  if (!found || file.identifiers?.has(IS_DIRECT)) return;
  list.push({ start: file.end, end: file.end, text: `\ndeclare function ${IS_DIRECT}<T>(value: T | Promise<T>): boolean;`
    + `\ndeclare function ${DIRECT_VALUE}<T>(value: T | Promise<T>): T;\n` });
}

function heldResult(statement, checker, isLibrary) {
  const [declaration] = statement.declarationList.declarations;
  const { name, initializer } = declaration;
  if (!ts.isIdentifier(name) || !initializer || !ts.isCallExpression(strip(initializer))) return undefined;
  const isPromise = type => type.symbol?.name === 'Promise' && Boolean(type.symbol.declarations?.some(item => isLibrary(item.getSourceFile())));
  const type = checker.getTypeAtLocation(initializer);
  const parts = partsOf(type);
  const pending = parts.filter(isPromise);
  const values = parts.filter(part => !isPromise(part));
  if (pending.length !== 1 || !values.length || values.some(part => part.flags & (F.Any | F.Unknown | F.NonPrimitive | F.TypeParameter)
      || checker.getPropertyOfType(part, 'then'))) return undefined;
  const [settled] = checker.getTypeArguments(pending[0]);
  // (A class instance or a promise is a union the compiler holds as it is.)
  if (values.every(part => part.symbol && part.symbol.flags & ts.SymbolFlags.Class && !part.symbol.declarations.some(item => isLibrary(item.getSourceFile())))) return undefined;
  const file = statement.getSourceFile();
  const symbol = checker.getSymbolAtLocation(name);
  const uses = [];
  (function visit(at) {
    if (ts.isIdentifier(at) && at !== name && at.text === name.text
        && (checker.getSymbolAtLocation(at) === symbol || ts.isShorthandPropertyAssignment(at.parent))) uses.push(at);
    ts.forEachChild(at, visit);
  })(statement.parent);
  const held = HELD_RESULT + name.text;
  if (file.identifiers?.has(held)) return undefined;
  const hold = `const ${held} = ${initializer.getText(file)};`;
  // `if (isThenable(x)) x = await x;` right after it: `x` is the value from there on.
  const siblings = statement.parent.statements;
  const next = siblings[siblings.indexOf(statement) + 1];
  if (next && ts.isIfStatement(next) && !next.elseStatement && tests(next.expression)) {
    const inner = ts.isBlock(next.thenStatement) && next.thenStatement.statements.length === 1 ? next.thenStatement.statements[0] : next.thenStatement;
    const write = ts.isExpressionStatement(inner) && inner.expression;
    if (write && ts.isBinaryExpression(write) && write.operatorToken.kind === K.EqualsToken && isUse(write.left)
        && ts.isAwaitExpression(strip(write.right)) && isUse(strip(strip(write.right).expression))) {
      const kept = uses.filter(use => use.pos > next.end).some(use => partsOf(checker.getTypeAtLocation(use)).some(isPromise));
      if (kept) return undefined;
      const text = checker.typeToString(settled, statement, FORMAT);
      return [{ start: statement.getStart(file), end: next.end, text: `${hold} let ${name.text}: ${text} = ${IS_DIRECT}(${held}) ? ${DIRECT_VALUE}(${held}) : await ${held};` }];
    }
  }
  // Else each use is a test, a read of the promise where a test passed, or the one read of the value.
  const list = [{ start: statement.getStart(file), end: statement.end, text: hold }];
  let reads = 0;
  for (const use of uses) {
    const test = testOf(use);
    if (test) {
      if (list.some(edit => edit.start === test.getStart(file))) continue;
      list.push({ start: test.getStart(file), end: test.end, text: `!${IS_DIRECT}(${held})` });
      continue;
    }
    if (ts.isShorthandPropertyAssignment(use.parent)
        || ts.isBinaryExpression(use.parent) && use.parent.left === use && ts.isAssignmentOperator(use.parent.operatorToken.kind)) return undefined;
    const seen = partsOf(checker.getTypeAtLocation(use));
    if (seen.every(isPromise)) {
      const text = ts.isAwaitExpression(use.parent) ? held : `(${held} as ${checker.typeToString(pending[0], statement, FORMAT)})`;
      list.push({ start: use.getStart(file), end: use.end, text });
    }
    else if (!seen.some(isPromise)) {
      // (Read once, so that it is the same object as in JavaScript; a primitive any number of times.)
      const plain = values.every(part => part.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.Null | F.Undefined));
      const repeated = ts.findAncestor(use, at => at === statement.parent ? 'quit' : ts.isIterationStatement(at, false) || ts.isFunctionLike(at));
      if (!plain && (reads++ || repeated) || settled.flags & F.Void) return undefined;
      list.push({ start: use.getStart(file), end: use.end, text: `${DIRECT_VALUE}(${held})` });
    } else if (ts.isAwaitExpression(use.parent)) list.push({ start: use.getStart(file), end: use.end, text: held });
    else return undefined;
  }
  return list.length > 1 && list.some(edit => edit.text.startsWith('!')) ? list : undefined;

  function isUse(node) { return uses.includes(node); }
  // Whether an expression tests the result, and only that.
  function tests(node) {
    node = strip(node);
    return uses.some(use => testOf(use) === node);
  }
  // The test an identifier is the operand of.
  function testOf(use) {
    let at = use;
    while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
    const { parent } = at;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.left === at
        && ts.isIdentifier(parent.right) && parent.right.text === 'Promise'
        && checker.getSymbolAtLocation(parent.right)?.declarations?.every(item => isLibrary(item.getSourceFile()))) return parent;
    if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === at && ts.isIdentifier(parent.expression)
        && isPredicate(checker, parent.expression, isLibrary)) return parent;
    return undefined;
  }
}

// Whether a function of the program tells a promise from every value without a `then`.
function isPredicate(checker, callee, isLibrary) {
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  const fn = declaration && (ts.isFunctionDeclaration(declaration) ? declaration
    : ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && declaration.initializer && strip(declaration.initializer));
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body || fn.asteriskToken
      || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) || fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name)
      || symbol.declarations.length !== 1) return false;
  const body = ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]) && fn.body.statements[0].expression
    : fn.body;
  if (!body) return false;
  const parameter = checker.getSymbolAtLocation(fn.parameters[0].name);
  const operand = node => ts.isIdentifier(strip(node)) && checker.getSymbolAtLocation(strip(node)) === parameter;
  const then = node => ts.isPropertyAccessExpression(strip(node)) && strip(node).name.text === 'then' && operand(strip(node).expression);
  // What an expression gives: `true`, `false` or `undefined` where values differ. `promise` says which
  // value it is of.
  const outcome = (node, promise) => {
    node = strip(node);
    if (node.kind === K.TrueKeyword) return true;
    if (node.kind === K.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      const value = outcome(node.operand, promise);
      return value === undefined ? undefined : !value;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Boolean' && node.arguments.length === 1) {
      return outcome(node.arguments[0], promise);
    }
    if (operand(node)) return promise ? true : undefined;
    if (then(node)) return promise;
    if (!ts.isBinaryExpression(node)) return undefined;
    const operator = node.operatorToken.kind;
    if (operator === K.AmpersandAmpersandToken || operator === K.BarBarToken) {
      const left = outcome(node.left, promise), right = outcome(node.right, promise);
      const short = operator === K.BarBarToken;
      if (left === short || right === short) return short;
      return left === undefined || right === undefined ? undefined : !short;
    }
    if (operator === K.InstanceOfKeyword && operand(node.left) && ts.isIdentifier(node.right) && node.right.text === 'Promise'
        && checker.getSymbolAtLocation(node.right)?.declarations?.every(item => isLibrary(item.getSourceFile()))) return promise;
    if (operator === K.InKeyword && ts.isStringLiteral(strip(node.left)) && strip(node.left).text === 'then' && operand(node.right)) return promise;
    const equal = [K.EqualsEqualsToken, K.EqualsEqualsEqualsToken].includes(operator);
    if (!equal && ![K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken].includes(operator)) return undefined;
    const left = strip(node.left), right = strip(node.right);
    const same = value => value === undefined ? undefined : value === equal;
    if (ts.isTypeOfExpression(left) && ts.isStringLiteral(right)) {
      if (then(left.expression)) return same(promise ? right.text === 'function' : right.text === 'function' ? false : undefined);
      return operand(left.expression) && promise ? same(right.text === 'object') : undefined;
    }
    const empty = right.kind === K.NullKeyword || ts.isIdentifier(right) && right.text === 'undefined';
    if (empty && operand(left)) return promise ? same(false) : undefined;
    if (empty && then(left)) return same(promise ? false : undefined);
    return undefined;
  };
  // (The `then` of a value without one is only read where the value is not `null` or `undefined`,
  // which TypeScript checks of the predicate itself.)
  return outcome(body, true) === true && outcome(body, false) === false;
}
