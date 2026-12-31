// Methods that take a name and use it only as a key of one of the object's own tables
// (`emit(name, arg) { ... this.listeners[name] ... }`), written out for each key the module gives
// that table: `if (name === "data") { ... this.listeners.data ... } else { ... }`.
//
// Every branch does what the method did for that name, and the last one is the method as written,
// so nothing changes for any other name. Inference can then follow each key's entry on its own
// where the callers' names are known (src/infer.mjs, tagged methods).
import ts from 'typescript';

const K = ts.SyntaxKind;
const MAX_KEYS = 8;
const MAX_NODES = 250;
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

// Entries that are arrays or objects may each hold values of their own type; numbers and strings
// are one type whatever the key.
const holdsObjects = node => ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isFunctionExpression(node);

export function keyedMethodEdits(source) {
  // The object literals and empty arrays each property is assigned in the module, or undefined
  // where it is given anything else.
  const tables = new Map();
  const candidates = [];
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(node.left)
        && ts.isIdentifier(node.left.name)) {
      const name = node.left.name.text;
      let value = node.right;
      while (ts.isParenthesizedExpression(value)) value = value.expression;
      const keys = ts.isArrayLiteralExpression(value) && !value.elements.length ? []
        : ts.isObjectLiteralExpression(value) ? value.properties.map(property => ts.isPropertyAssignment(property)
          && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && /^[A-Za-z_$][\w$]*$/u.test(property.name.text)
          && property.name.text !== '__proto__' && holdsObjects(property.initializer) ? property.name.text : undefined) : [undefined];
      const known = tables.has(name) ? tables.get(name) : new Set();
      if (known) for (const key of keys) known.add(key);
      tables.set(name, known);
    }
    // A table used as a value (`Array.isArray(this.listeners)`, `f(this.listeners)`) keeps the
    // entries that any key may name.
    if (ts.isPropertyAccessExpression(node) && !((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent))
        && node.parent.expression === node || ts.isBinaryExpression(node.parent) && node.parent.left === node
        && node.parent.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(node.parent.parent)
        || ts.isCallExpression(node.parent) && node.parent.expression === node)) tables.set(node.name.text, undefined);
    if (ts.isFunctionExpression(node) && !node.asteriskToken && !node.modifiers?.length && node.parameters.length
        && node.parameters.every(p => ts.isIdentifier(p.name) && !p.dotDotDotToken && !p.initializer)
        && (ts.isBinaryExpression(node.parent) && node.parent.right === node && ts.isPropertyAccessExpression(node.parent.left)
          || ts.isPropertyAssignment(node.parent))) candidates.push(node);
    ts.forEachChild(node, visit);
  })(source);
  const edits = [];
  for (const fn of candidates) {
    const key = fn.parameters[0].name.text;
    let field;
    let size = 0;
    const reads = [];
    // (The name may be read in a closure too: nothing assigns it.)
    const fits = !(function other(node) {
      if (++size > MAX_NODES) return true;
      if (ts.isStringLiteralLike(node) && node.text.includes('\n') || ts.isTemplateExpression(node) && node.getText(source).includes('\n')) return true;
      if (ts.isFunctionLike(node) && node !== fn || ts.isLabeledStatement(node) || ts.isClassLike(node)) return true;
      if (ts.isIdentifier(node) && node.text === 'arguments') return true;
      if (ts.isIdentifier(node) && node.text === key && node !== fn.parameters[0].name
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        const access = node.parent;
        const table = ts.isElementAccessExpression(access) && access.argumentExpression === node && !access.questionDotToken && access.expression;
        if (!table || !ts.isPropertyAccessExpression(table) || table.expression.kind !== K.ThisKeyword || !ts.isIdentifier(table.name)
            || field !== undefined && field !== table.name.text) return true;
        field = table.name.text;
        reads.push(access);
        return false;
      }
      return Boolean(ts.forEachChild(node, other));
    })(fn);
    const keys = fits && field !== undefined && tables.get(field);
    if (!keys || keys.size < 2 || keys.size > MAX_KEYS || keys.has(undefined)) continue;
    // `var` and function names declared once per branch would be declared several times.
    const body = source.text.slice(fn.body.getStart(source) + 1, fn.body.end - 1);
    const declares = /\b(?:function|class)\b/u.test(body);
    if (declares) continue;
    const flat = keyText => {
      const result = ts.transform(fn.body, [context => root => {
        const visit = node => reads.includes(node)
          ? context.factory.createPropertyAccessExpression(node.expression, keyText)
          : ts.visitEachChild(node, visit, context);
        return ts.visitNode(root, visit);
      }]);
      const text = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], source);
      result.dispose();
      return text.replace(/\s*\n\s*/gu, ' ');
    };
    const choices = [...keys].map(text => `if (${key} === ${JSON.stringify(text)}) ${flat(text)} else { `).join('');
    edits.push({ pos: fn.body.getStart(source), end: fn.body.getStart(source) + 1, text: `{ ${choices}` });
    edits.push({ pos: fn.body.end - 1, end: fn.body.end, text: '}'.repeat(keys.size + 1) });
  }
  return edits;
}
