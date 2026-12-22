// Local variables that keep a caught value: `let last: unknown; ... catch (e) { last = e; }` and
// `let lastError: Error | undefined; ... catch (e) { lastError = e as Error; }`.
//
// Such a local is compiled as a reason (the compiler's Error, which holds whatever was thrown,
// primitives and class instances included), so every read of it follows the rules of the catch
// binding and `throw last` rethrows the very value that was caught.
//
// - `unknown`: any use a caught value supports (`instanceof`, `typeof`, `String(x)`, ...).
// - `claimed` (declared as an Error, where something other than an Error can reach the catch
//   clause): the declared type may be a lie, so only uses that are right for any value are
//   allowed: throwing it, converting it, testing it, comparing it and reading `message` and
//   `name`, which then give `undefined` where the value has none. Where only Errors can reach
//   the clause the local is an ordinary Error (`heldAsError` in src/transpile.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;
const COMPARISONS = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
  K.ExclamationEqualsToken]);

function unwrapped(node) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
      || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}

export function createReasonLocals({ checker, isError, reasonsReaching }) {
  const memo = new Map();

  const catchBinding = node => {
    const bare = unwrapped(node);
    const declaration = ts.isIdentifier(bare) && checker.getSymbolAtLocation(bare)?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent) ? bare : undefined;
  };

  // The values the program gives the local `symbol`: its initializer and assignments.
  function stored(declaration, symbol, scope) {
    const values = declaration.initializer ? [declaration.initializer] : [];
    (function scan(node) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isIdentifier(unwrapped(node.left))
          && checker.getSymbolAtLocation(unwrapped(node.left)) === symbol) values.push(node.right);
      ts.forEachChild(node, scan);
    })(scope);
    return values;
  }

  // Whether every use of `symbol` is right for a value that is not the Error its type claims.
  function claimable(declaration, symbol, scope) {
    let only = true;
    (function scan(node) {
      if (!only) return;
      if (ts.isIdentifier(node) && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol) {
        let site = node;
        while (ts.isParenthesizedExpression(site.parent) || ts.isNonNullExpression(site.parent)) site = site.parent;
        const parent = site.parent;
        only = ts.isThrowStatement(parent) || ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent)
          || ts.isIfStatement(parent) && parent.expression === site
          || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
          || ts.isBinaryExpression(parent) && (parent.operatorToken.kind === K.EqualsToken && parent.left === site
            || parent.operatorToken.kind === K.InstanceOfKeyword && parent.left === site
            || COMPARISONS.has(parent.operatorToken.kind))
          || ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'String'
          || ts.isPropertyAccessExpression(parent) && parent.expression === site && ['message', 'name'].includes(parent.name.text)
            && !(ts.isBinaryExpression(parent.parent) && parent.parent.left === parent
              && ts.isAssignmentOperator(parent.parent.operatorToken.kind));
      }
      ts.forEachChild(node, scan);
    })(scope);
    return only;
  }

  // `'unknown'`, `'claimed'` or `undefined` for a local declaration that keeps no caught value.
  function kind(declaration) {
    if (memo.has(declaration)) return memo.get(declaration);
    memo.set(declaration, undefined);
    const result = classify(declaration);
    memo.set(declaration, result);
    return result;
  }

  function classify(declaration) {
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.type) return undefined;
    const statement = declaration.parent.parent;
    if (!ts.isVariableDeclarationList(declaration.parent) || !ts.isVariableStatement(statement)) return undefined;
    // Module state is compiled elsewhere.
    const scope = ts.findAncestor(statement, ts.isFunctionLike);
    if (!scope) return undefined;
    const unknown = declaration.type.kind === K.UnknownKeyword;
    if (!unknown && !isError(checker.getTypeFromTypeNode(declaration.type))) return undefined;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const values = stored(declaration, symbol, scope);
    const caught = values.map(catchBinding).filter(Boolean);
    if (!caught.length) return undefined;
    if (unknown) return 'unknown';
    if (!caught.some(binding => reasonsReaching(binding))) return undefined;
    return claimable(declaration, symbol, scope) ? 'claimed' : undefined;
  }

  return { kind };
}
