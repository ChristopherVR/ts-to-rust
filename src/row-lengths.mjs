// The length every row of an array of arrays is made with, where nothing can shorten or replace
// a row: `const grid = Array.from({ length: rows }, () => new Array(cols).fill(0))`, or `[]`
// filled by `grid.push(new Array(cols).fill(0))`. A write `grid[r]![c] = v` with `c < cols`
// then stays inside its row (src/array-bounds.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;
// Methods of a row that do not shorten it, and of the grid that leave its rows in place and
// hand each of them only to the callback's first parameter (the second of `reduce`'s).
const ROW_METHODS = new Set(['push', 'unshift', 'concat', 'slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at',
  'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'forEach', 'map', 'filter', 'reduce', 'reduceRight',
  'keys', 'values', 'entries', 'sort', 'reverse', 'fill', 'copyWithin', 'toSorted', 'toReversed', 'toSpliced', 'with']);
// Those that give the row itself, which is then another name for it.
const ROW_RESULTS = new Set(['sort', 'reverse', 'fill', 'copyWithin']);
const GRID_CALLBACKS = new Set(['forEach', 'map', 'some', 'every', 'flatMap', 'findIndex', 'reduce']);

export function createRowLengths({ checker, sourceFiles, strip, outermost, symbolOf, functionOf, constantInteger,
  isWriteTarget, madeLengthOf, sameValue, isLibraryName, libraryReads }) {
  const known = new Map();

  // `{ count }` (a constant), `{ length }` (the expression) or undefined.
  return function rowsOf(declaration) {
    if (known.has(declaration)) return known.get(declaration);
    known.set(declaration, undefined);
    const shape = analyze(declaration);
    known.set(declaration, shape);
    return shape;
  };

  function analyze(declaration) {
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
        || !(declaration.parent.flags & ts.NodeFlags.Const) || !declaration.initializer) return undefined;
    const rows = initialRows(strip(declaration.initializer));
    if (!rows) return undefined;
    const pushed = [];
    if (!gridUses(declaration, functionOf(declaration), pushed, new Set())) return undefined;
    const all = [...rows, ...pushed];
    return all.length ? all.reduce(shared) : undefined;
  }

  // The shape two rows have in common: the lesser count, or one length expression.
  function shared(left, right) {
    if (!left || !right) return undefined;
    const length = left.length && right.length && sameValue(left.length, right.length) ? left.length : undefined;
    if (left.count !== undefined && right.count !== undefined) return { count: Math.min(left.count, right.count), length };
    return length ? { length } : undefined;
  }

  // The rows of the array an initializer makes: a list of shapes, empty for `[]`.
  function initialRows(init) {
    if (ts.isArrayLiteralExpression(init)) {
      const rows = init.elements.map(element => freshRow(element));
      return rows.every(Boolean) ? rows : undefined;
    }
    if (!ts.isCallExpression(init) || !ts.isPropertyAccessExpression(strip(init.expression))) return undefined;
    const callee = strip(init.expression);
    const fromArray = callee.name.text === 'from' && ts.isIdentifier(callee.expression)
      && callee.expression.text === 'Array' && isLibraryName(callee.expression);
    const mapped = callee.name.text === 'map' && checker.isArrayType(checker.getTypeAtLocation(callee.expression));
    const callback = fromArray ? init.arguments[1] : mapped ? init.arguments[0] : undefined;
    const body = callback && returned(strip(callback));
    const row = body && freshRow(body);
    return row ? [row] : undefined;
  }

  // What an arrow or function expression with one `return` gives.
  function returned(callback) {
    if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return undefined;
    if (!ts.isBlock(callback.body)) return callback.body;
    const [statement, ...rest] = callback.body.statements;
    return !rest.length && statement && ts.isReturnStatement(statement) ? statement.expression : undefined;
  }

  // The shape of an expression that makes a new array of known length.
  function freshRow(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.some(element => ts.isSpreadElement(element) || ts.isOmittedExpression(element))
        ? undefined : { count: node.elements.length };
    }
    const made = madeLengthOf(node);
    if (!made) return undefined;
    const value = constantInteger(made);
    if (value !== undefined) return value >= 0 ? { count: value, length: made } : undefined;
    return { length: made };
  }

  // Every use of the grid `declaration` names leaves its rows at least as long as they were
  // made. Rows pushed to it are collected.
  function gridUses(declaration, owner, pushed, visited) {
    if (visited.has(declaration)) return true;
    visited.add(declaration);
    return references(declaration).every(use => gridUse(use, declaration, owner, pushed, visited));
  }

  function gridUse(use, declaration, owner, pushed, visited) {
    const site = outermost(use);
    const parent = site.parent;
    if (ts.isElementAccessExpression(parent) && parent.expression === site) {
      const row = outermost(parent);
      return !isWriteTarget(row) && rowUse(row, visited);
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) {
      const access = outermost(parent);
      const name = parent.name.text;
      if (name === 'length') return !isWriteTarget(access);
      const call = access.parent;
      if (!ts.isCallExpression(call) || call.expression !== access) return false;
      if (name === 'push') {
        const rows = call.arguments.map(argument => freshRow(argument));
        pushed.push(...rows);
        return rows.every(Boolean);
      }
      if (name === 'join') return true;
      if (!GRID_CALLBACKS.has(name)) return false;
      const callback = call.arguments[0] && strip(call.arguments[0]);
      if (!callback || !ts.isArrowFunction(callback)) return false;
      const at = name === 'reduce' ? 1 : 0;
      // (The array itself, the next parameter but one, would be another name for the grid.)
      if (callback.parameters.length > at + 2 || callback.parameters.some(each => each.dotDotDotToken)) return false;
      const row = callback.parameters[at];
      return !row || ts.isIdentifier(row.name) && references(row).every(each => rowUse(outermost(each), visited));
    }
    if (ts.isForOfStatement(parent) && parent.expression === site) {
      const list = parent.initializer;
      return ts.isVariableDeclarationList(list) && ts.isIdentifier(list.declarations[0].name)
        && references(list.declarations[0]).every(each => rowUse(outermost(each), visited));
    }
    // Returned from the function that makes it: no write of this call follows. (A closure that
    // captured the grid could still write it after the caller shortens a row.)
    if (ts.isReturnStatement(parent)) return Boolean(owner) && !ts.isSourceFile(owner) && functionOf(parent) === owner
      && ts.isVariableDeclaration(declaration) && references(declaration).every(each => functionOf(each) === owner);
    if (ts.isCallExpression(parent) && parent.arguments.includes(site)) {
      if (libraryCall(parent)) return true;
      // A function of the program that takes the grid uses its parameter the same way.
      const parameter = parameterFor(parent, site);
      return Boolean(parameter) && gridUses(parameter, parameter.parent, pushed, visited);
    }
    return ts.isTypeOfExpression(parent);
  }

  // `JSON.stringify(x)`, `console.log(x)`: a library function that only reads its argument.
  function libraryCall(call) {
    const callee = strip(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    return ['JSON', 'console'].includes(callee.expression.text) && isLibraryName(callee.expression)
      && libraryReads.has(callee.name.text);
  }

  // A use of a row that cannot shorten it or give it away.
  function rowUse(node, visited) {
    const site = outermost(node);
    const parent = site.parent;
    if (ts.isElementAccessExpression(parent) && parent.expression === site) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) {
      const access = outermost(parent);
      if (parent.name.text === 'length') return !isWriteTarget(access);
      const call = access.parent;
      return ts.isCallExpression(call) && call.expression === access && ROW_METHODS.has(parent.name.text)
        && keepsRow(call, parent.name.text)
        && (!ROW_RESULTS.has(parent.name.text) || ts.isExpressionStatement(outermost(call).parent) || rowUse(call, visited));
    }
    if (ts.isForOfStatement(parent) && parent.expression === site) return true;
    if (ts.isSpreadElement(parent) || ts.isTypeOfExpression(parent) || ts.isTemplateSpan(parent)
        || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
        || ts.isIfStatement(parent) && parent.expression === site) return true;
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      if (kind === K.AmpersandAmpersandToken) return parent.left === site;
      return ![K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken, K.CommaToken].includes(kind)
        && !(kind >= K.FirstAssignment && kind <= K.LastAssignment);
    }
    // `const row = grid[r]!`: the row under a name.
    if (ts.isVariableDeclaration(parent) && parent.initializer === site && ts.isIdentifier(parent.name)) {
      if (visited.has(parent)) return true;
      visited.add(parent);
      return references(parent).every(use => rowUse(outermost(use), visited));
    }
    if (!ts.isCallExpression(parent) || !parent.arguments.includes(site)) return false;
    if (libraryCall(parent)) return true;
    const parameter = parameterFor(parent, site);
    if (!parameter) return false;
    if (visited.has(parameter)) return true;
    visited.add(parameter);
    return references(parameter).every(use => rowUse(outermost(use), visited));
  }

  // A row method's callback is also given the row (its third argument, `reduce`'s fourth): an
  // arrow that does not name it, or a conversion such as `filter(Boolean)`.
  function keepsRow(call, name) {
    const most = name === 'reduce' || name === 'reduceRight' ? 3 : 2;
    return call.arguments.every(argument => {
      const value = strip(argument);
      if (ts.isArrowFunction(value)) return value.parameters.length <= most && !value.parameters.some(each => each.dotDotDotToken);
      if (ts.isIdentifier(value) && ['Boolean', 'Number', 'String'].includes(value.text) && isLibraryName(value)) return true;
      return !checker.getTypeAtLocation(value).getCallSignatures().length;
    });
  }

  // The named parameter of a function declaration of the program an argument is passed to.
  function parameterFor(call, argument) {
    const callee = strip(call.expression);
    const fn = ts.isIdentifier(callee) && symbolOf(callee)?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || call.arguments.some(ts.isSpreadElement)) return undefined;
    const parameter = fn.parameters[call.arguments.indexOf(argument)];
    return parameter && ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken ? parameter : undefined;
  }

  // Every identifier of the program that names what `declaration` declares.
  function references(declaration) {
    const symbol = symbolOf(declaration.name);
    const found = [];
    for (const file of sourceFiles()) {
      if (file.isDeclarationFile) continue;
      (function scan(node) {
        if (ts.isIdentifier(node) && node !== declaration.name && node.text === declaration.name.text) {
          const named = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : ts.isExportSpecifier(node.parent) ? checker.getExportSpecifierLocalTargetSymbol(node.parent) : symbolOf(node);
          if (named === symbol) found.push(node);
        }
        // (An import under another name.)
        if (ts.isImportSpecifier(node) && node.propertyName?.text === declaration.name.text && symbolOf(node.name) === symbol) {
          found.push(node.name);
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    return found;
  }
}
