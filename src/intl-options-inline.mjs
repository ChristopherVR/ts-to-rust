// Options of an Intl formatter held in a variable (`const opts: Intl.DateTimeFormatOptions =
// { month: 'long' }`), which has no value in the compiled program: formats are resolved at
// conversion from the options a call writes. A variable of literal values that the program only
// passes as options, or spreads into an object passed as options, is written at each use, and its
// declaration removed: nothing can tell the two apart. Any other use leaves the variable as it
// is, and the lowering reports it.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;
export const OPTION_TYPES = new Set(['DateTimeFormatOptions', 'NumberFormatOptions', 'PluralRulesOptions', 'RelativeTimeFormatOptions',
  'ListFormatOptions', 'CollatorOptions', 'SegmenterOptions', 'DisplayNamesOptions']);
// The position of the options argument of a method or constructor.
const METHODS = new Map([['toLocaleString', 1], ['toLocaleDateString', 1], ['toLocaleTimeString', 1], ['localeCompare', 2]]);

export const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};
export const wrapped = node => {
  while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent)
      || ts.isSatisfiesExpression(node.parent) || ts.isNonNullExpression(node.parent))) node = node.parent;
  return node;
};

export function literalValue(node) {
  node = strip(node);
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword
    || ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(node.operand)
    || ts.isIdentifier(node) && node.text === 'undefined';
}

// Whether an expression is the options argument of a formatting call.
export function optionsPosition(node, checker) {
  const at = wrapped(node);
  const call = at.parent;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  const index = call.arguments?.indexOf(at) ?? -1;
  if (index < 0) return false;
  const callee = strip(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const owner = strip(callee.expression);
  if (ts.isIdentifier(owner) && owner.text === 'Intl') return index === 1;
  // (A method of the program could keep or change the object it is given.)
  return METHODS.get(callee.name.text) === index
    && Boolean(checker.getResolvedSignature(call)?.declaration?.getSourceFile().isDeclarationFile);
}

// Nothing can read the variable before its declaration runs (which JavaScript refuses):
// every use follows it outside hoisted functions, or no earlier module statement calls.
export function initializedFirst(declaration, uses, checker) {
  const file = declaration.getSourceFile();
  const statement = declaration.parent.parent;
  if (!ts.isVariableStatement(statement) || declaration.parent.declarations.length !== 1
      || statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) return false;
  const scope = statement.parent;
  const follows = uses.every(use => {
    if (use.pos < statement.end) return false;
    for (let at = use.parent; at && at !== scope; at = at.parent) if (ts.isFunctionDeclaration(at)) return false;
    return true;
  });
  if (follows || !ts.isSourceFile(scope)) return follows && (ts.isSourceFile(scope) || ts.isBlock(scope));
  {
    const before = scope.statements.slice(0, scope.statements.indexOf(statement));
    // (`new Map([...])` of the library calls nothing of the program with plain entries.)
    const collection = node => ts.isIdentifier(node) && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(node.text)
      && Boolean(checker.getSymbolAtLocation(node)?.declarations?.every(item => item.getSourceFile().isDeclarationFile));
    const runs = node => ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)
      || ts.isNewExpression(node) && !/^Intl\./u.test(node.expression.getText(file))
        && !(collection(node.expression) && (!node.arguments?.length || ts.isArrayLiteralExpression(strip(node.arguments[0]))))
      || !ts.isFunctionLike(node) && Boolean(ts.forEachChild(node, runs));
    // (A use in a function runs only after the variable is initialized when nothing before it
    // can call one.)
    return before.every(item => ts.isFunctionDeclaration(item) || ts.isInterfaceDeclaration(item) || ts.isTypeAliasDeclaration(item)
      || ts.isImportDeclaration(item) || ts.isVariableStatement(item) && !runs(item));
  }
}

export function rewriteIntlOptions(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  for (const file of files) {
    const list = editsOf(file, checker);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function editsOf(file, checker) {
  // Declarations of option variables, in source order (one may spread an earlier one).
  const found = [];
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && node.type && ts.isTypeReferenceNode(node.type) && ts.isQualifiedName(node.type.typeName)
        && node.type.typeName.left.getText(file) === 'Intl' && OPTION_TYPES.has(node.type.typeName.right.text)) found.push(node);
    ts.forEachChild(node, visit);
  })(file);
  if (!found.length) return [];
  const references = new Map(found.filter(d => ts.isIdentifier(d.name)).map(d => [checker.getSymbolAtLocation(d.name), []]));
  (function visit(node) {
    if (ts.isIdentifier(node) && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
      const shorthand = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node;
      const symbol = shorthand ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : ts.isExportSpecifier(node.parent) ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
      references.get(symbol)?.push(node);
    }
    ts.forEachChild(node, visit);
  })(file);

  // The properties of each variable that is written at its uses: name to source text.
  const inlined = new Map();
  // An object literal's properties after its spreads of such variables, or undefined.
  function merged(literal) {
    const properties = new Map();
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        const source = strip(property.expression);
        const values = ts.isIdentifier(source) && inlined.get(checker.getSymbolAtLocation(source));
        if (!values) return undefined;
        for (const [key, value] of values) properties.set(key, value);
      } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
          && literalValue(property.initializer)) {
        properties.set(property.name.text, property.initializer.getText(file));
      } else return undefined;
    }
    return properties;
  }
  const written = properties => `{ ${[...properties].map(([key, value]) => `${key}: ${value}`).join(', ')} }`;

  for (const declaration of found) {
    const symbol = ts.isIdentifier(declaration.name) && checker.getSymbolAtLocation(declaration.name);
    const initializer = symbol && declaration.initializer && strip(declaration.initializer);
    if (!initializer || !ts.isObjectLiteralExpression(initializer)) continue;
    const properties = merged(initializer);
    const uses = references.get(symbol);
    if (!properties || !initializedFirst(declaration, uses, checker)) continue;
    const passed = uses.every(use => {
      if (optionsPosition(use, checker)) return true;
      const spread = wrapped(use).parent;
      if (!spread || !ts.isSpreadAssignment(spread)) return false;
      const literal = spread.parent;
      // (Spread into another such variable, or into an object passed as options whose other
      // properties are literals.)
      if (optionsPosition(literal, checker)) return true;
      const holder = wrapped(literal).parent;
      return ts.isVariableDeclaration(holder) && found.includes(holder);
    });
    if (passed) inlined.set(symbol, properties);
  }
  // A variable spread into one that stays must stay.
  for (let changed = true; changed;) {
    changed = false;
    for (const symbol of inlined.keys()) {
      const kept = references.get(symbol).some(use => {
        const spread = wrapped(use).parent;
        if (!spread || !ts.isSpreadAssignment(spread)) return false;
        const literal = spread.parent;
        if (optionsPosition(literal, checker)) return !merged(literal);
        return !inlined.has(checker.getSymbolAtLocation(wrapped(literal).parent.name));
      });
      if (kept) {
        inlined.delete(symbol);
        changed = true;
      }
    }
  }
  if (!inlined.size) return [];

  const edits = [];
  const replaced = new Set();
  const replace = (node, text) => {
    if (replaced.has(node)) return;
    replaced.add(node);
    edits.push({ start: node.getStart(file), end: node.end, text });
  };
  for (const [symbol, properties] of inlined) {
    const declaration = symbol.valueDeclaration;
    replace(declaration.parent.parent, ';');
    for (const use of references.get(symbol)) {
      if (optionsPosition(use, checker)) replace(use, written(properties));
      else {
        const literal = wrapped(use).parent.parent;
        // (In another variable's initializer: that declaration is removed.)
        if (optionsPosition(literal, checker)) replace(literal, written(merged(literal)));
      }
    }
  }
  return edits;
}
