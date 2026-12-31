// Tables of functions chosen by two keys (`convert[from][to](value)`), as a choice between the
// functions. Each function then has its own parameter and result types, a key whose possible
// strings are known leaves the other functions out, and a test of a key narrows the argument.
//
// The table must be a module-level `var table = {}` whose rows are assigned by statements of
// their own, or given in its literal, and every other use of it a call inside a function whose
// keys and arguments are names or literals: reading those twice, or not at all, changes nothing.
// Any other table is left as it is, for the model to lower as data (src/js-model.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;
// Keys that something other than a string converts to.
const CONVERTED = /^(?:-?\d.*|-?Infinity|NaN|true|false|null|undefined|__proto__)$/u;

export function tableEdits(source, { readsCall }) {
  const edits = [];
  const names = new Set(source.identifiers.keys());
  const fresh = name => {
    let free = name.replace(/[^\w$]/gu, '_');
    while (names.has(free)) free += '_';
    names.add(free);
    return free;
  };
  // Where each name is written, and the module-level functions declared once under a name.
  const uses = new Map();
  (function visit(node) {
    if (ts.isIdentifier(node)) uses.set(node.text, [...uses.get(node.text) ?? [], node]);
    ts.forEachChild(node, visit);
  })(source);
  const isKey = node => ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
    || (ts.isPropertyAssignment(node.parent) || ts.isMethodDeclaration(node.parent)) && node.parent.name === node;
  const declares = node => (ts.isVariableDeclaration(node.parent) || ts.isParameter(node.parent) || ts.isFunctionLike(node.parent)
    || ts.isClassLike(node.parent) || ts.isBindingElement(node.parent)) && node.parent.name === node;
  const target = node => {
    const { parent } = node;
    return ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)
      || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
      || (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === node
      || ts.isArrayLiteralExpression(parent) || ts.isShorthandPropertyAssignment(parent);
  };
  const fixedFunction = name => {
    const all = (uses.get(name) ?? []).filter(node => !isKey(node));
    const declared = all.filter(declares);
    return declared.length === 1 && ts.isFunctionDeclaration(declared[0].parent) && ts.isSourceFile(declared[0].parent.parent)
      && !declared[0].parent.asteriskToken && !declared[0].parent.modifiers?.length && !readsCall(declared[0].parent)
      && !all.some(target);
  };
  const keyOf = name => ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
  // The key an access reads: a constant, or the text of a name.
  const accessKey = node => {
    if (node.questionDotToken) return undefined;
    if (ts.isPropertyAccessExpression(node)) return ts.isIdentifier(node.name) ? { text: node.name.text } : undefined;
    if (!ts.isElementAccessExpression(node)) return undefined;
    const key = node.argumentExpression;
    return ts.isStringLiteralLike(key) ? { text: key.text } : ts.isIdentifier(key) && key.text !== 'undefined' ? { name: key.text } : undefined;
  };
  // The functions of a row, by key, or undefined.
  function rowOf(node) {
    if (!ts.isObjectLiteralExpression(node) || !node.properties.length) return undefined;
    const row = new Map();
    for (const property of node.properties) {
      const key = ts.isPropertyAssignment(property) ? keyOf(property.name) : undefined;
      if (key === undefined || CONVERTED.test(key) || row.has(key)) return undefined;
      const value = property.initializer;
      if (ts.isIdentifier(value)) {
        if (!fixedFunction(value.text)) return undefined;
      } else if (!ts.isFunctionExpression(value) || value.name || value.modifiers?.length || value.asteriskToken || readsCall(value)) return undefined;
      row.set(key, value);
    }
    return row;
  }
  function tableOf(statement) {
    const list = ts.isVariableStatement(statement) && !statement.modifiers?.length ? statement.declarationList.declarations : [];
    const [declaration] = list;
    if (list.length !== 1 || !ts.isIdentifier(declaration.name) || !declaration.initializer
        || !ts.isObjectLiteralExpression(declaration.initializer)) return undefined;
    const name = declaration.name.text;
    const rows = new Map();
    const parts = [statement];
    for (const property of declaration.initializer.properties) {
      const key = ts.isPropertyAssignment(property) ? keyOf(property.name) : undefined;
      const row = key === undefined || CONVERTED.test(key) || rows.has(key) ? undefined : rowOf(property.initializer);
      if (!row) return undefined;
      rows.set(key, row);
    }
    const calls = [];
    for (const node of uses.get(name)) {
      if (node === declaration.name || isKey(node)) continue;
      const outer = node.parent;
      const first = (ts.isPropertyAccessExpression(outer) || ts.isElementAccessExpression(outer)) && outer.expression === node && accessKey(outer);
      if (!first) return undefined;
      // `table[key] = { ... };`
      const assignment = outer.parent;
      if (ts.isBinaryExpression(assignment) && assignment.left === outer) {
        const row = assignment.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(assignment.parent)
          && ts.isSourceFile(assignment.parent.parent) && first.text !== undefined && !CONVERTED.test(first.text) && !rows.has(first.text)
          ? rowOf(assignment.right) : undefined;
        if (!row) return undefined;
        rows.set(first.text, row);
        parts.push(assignment.parent);
        continue;
      }
      const inner = (ts.isPropertyAccessExpression(assignment) || ts.isElementAccessExpression(assignment))
        && assignment.expression === outer && accessKey(assignment);
      const call = inner && assignment.parent;
      if (!call || !ts.isCallExpression(call) || call.expression !== assignment || call.questionDotToken
          || !ts.findAncestor(call, ts.isFunctionLike)
          || !call.arguments.every(arg => ts.isIdentifier(arg) || ts.isLiteralExpression(arg) && !ts.isRegularExpressionLiteral(arg))) return undefined;
      calls.push({ call, first, inner });
    }
    if (!rows.size || !calls.length) return undefined;
    for (const { first, inner } of calls) {
      if (first.text !== undefined && !rows.has(first.text)) return undefined;
      if (inner.text !== undefined && ![...rows].some(([key, row]) => (first.text ?? key) === key && row.has(inner.text))) return undefined;
    }
    // A call while the module loads could find the table without its later rows.
    const last = parts.at(-1);
    const early = source.statements.filter(before => before.pos < last.pos && loads(before));
    if (early.length) {
      const reaching = reachingCode(calls.map(({ call }) => call), rows);
      if (early.some(before => reaching.some(node => node.pos >= before.pos && node.end <= before.end))) return undefined;
    }
    return { name, rows, parts, calls };
  }
  // The code that may run one of `calls`: the uses of the names of the functions around them,
  // those of the functions around these, and so on. (A function without a name is reached
  // where it is written, and the functions of the rows through `calls` only.)
  function reachingCode(calls, rows) {
    const values = new Set([...rows.values()].flatMap(row => [...row.values()]));
    const reaching = new Set();
    const work = [...calls];
    while (work.length) {
      const node = work.pop();
      if (reaching.has(node)) continue;
      const fn = ts.findAncestor(node.parent, ts.isFunctionLike);
      if (values.has(fn)) continue;
      reaching.add(node);
      if (!fn) continue;
      let holder = fn;
      while (ts.isParenthesizedExpression(holder.parent)) holder = holder.parent;
      const { parent } = holder;
      const left = ts.isBinaryExpression(parent) && parent.right === holder && parent.operatorToken.kind === K.EqualsToken ? parent.left
        : ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) ? parent.name : undefined;
      const named = fn.name ?? (left && ts.isPropertyAccessExpression(left) ? left.name : left);
      if (named && ts.isIdentifier(named)) work.push(...uses.get(named.text).filter(use => use !== named));
      else work.push(fn);
    }
    return [...reaching];
  }
  // Whether running a statement calls something other than `require('...')`.
  function loads(statement) {
    let found = false;
    (function visit(node) {
      if (found || ts.isFunctionLike(node)) return;
      if ((ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node))
          && !(ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require'
            && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]))) found = true;
      else ts.forEachChild(node, visit);
    })(statement);
    return found;
  }
  for (const statement of source.statements) {
    const table = tableOf(statement);
    if (!table) continue;
    const { name, rows, parts, calls } = table;
    const callee = new Map();
    const kept = [];
    for (const [key, row] of rows) {
      for (const [column, value] of row) {
        if (ts.isIdentifier(value)) {
          callee.set(value, value.text);
          continue;
        }
        const declared = fresh(`${name}_${key}_${column}`);
        callee.set(value, declared);
        kept.push({ value, declared });
      }
    }
    // The rows' functions become declarations where they are, and the rest of each statement
    // nothing.
    for (const part of parts) {
      let cursor = part.getStart(source);
      for (const { value, declared } of kept.filter(item => item.value.pos >= part.pos && item.value.end <= part.end)
        .sort((a, b) => a.value.pos - b.value.pos)) {
        const open = value.getChildren(source).find(child => child.kind === K.OpenParenToken);
        edits.push({ pos: cursor, end: open.getStart(source), text: '', then: `function ${declared}` });
        cursor = value.end;
      }
      edits.push({ pos: cursor, end: part.end, text: '' });
    }
    const helpers = [];
    let noRow;
    for (const { call, first, inner } of calls) {
      const written = source.text.slice(call.expression.getStart(source), call.expression.end);
      const args = source.text.slice(call.arguments.pos, call.arguments.end);
      let noHandler;
      const choose = row => {
        if (inner.text !== undefined && row.has(inner.text)) return `${callee.get(row.get(inner.text))}(${args})`;
        if (!noHandler) {
          noHandler = fresh(name + '_missing');
          helpers.push(`function ${noHandler}() { throw new TypeError(${JSON.stringify(written + ' is not a function')}); }`);
        }
        const choices = inner.text !== undefined ? '' : [...row].map(([column, value]) =>
          `${inner.name} === ${JSON.stringify(column)} ? ${callee.get(value)}(${args}) : `).join('');
        return `(${choices}${noHandler}())`;
      };
      let text;
      if (first.text !== undefined) text = choose(rows.get(first.text));
      else {
        if (!noRow) {
          noRow = fresh(name + '_absent');
          helpers.push(`function ${noRow}(key) { throw new TypeError("Cannot read properties of undefined (reading '" + key + "')"); }`);
        }
        const key = inner.name ?? JSON.stringify(inner.text);
        text = `(${[...rows].map(([key, row]) => `${first.name} === ${JSON.stringify(key)} ? ${choose(row)} : `).join('')}${noRow}(${key}))`;
      }
      edits.push({ pos: call.getStart(source), end: call.end, text });
    }
    if (helpers.length) edits.push({ pos: source.end, end: source.end, text: '\n' + helpers.join('\n') });
  }
  return edits;
}
