// An interface with data members that the program's classes implement, where instances of
// those classes are passed as it: an object type would copy the fields, so it is declared as
// the union of the implementing classes (`type Shape = Circle | Square`), whose values are
// the objects themselves. Only for a program that makes no object literal (or assertion) of the
// interface, and passes it at least one such instance, which the object type cannot take.
import ts from 'typescript';
import { dirname, relative, resolve } from 'node:path';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';

const K = ts.SyntaxKind;
const has = (node, kind) => Boolean(node.modifiers?.some(modifier => modifier.kind === kind));

export function rewriteInterfaceClasses(program, entry, host, errorsOf) {
  if (!program.getSourceFiles().some(file => !file.isDeclarationFile && /\bimplements\b/u.test(file.text))) return undefined;
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const symbolOf = node => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  };
  // Interfaces with data members, each with the classes declaring that they implement it.
  const interfaces = new Map();
  // The type naming a module-level class: `Circle`, or for `const C = class {}`, its instances.
  function nameOf(node) {
    if (ts.isClassDeclaration(node)) {
      return node.name && ts.isSourceFile(node.parent) && !has(node, K.DefaultKeyword) ? { name: node.name.text } : undefined;
    }
    const declaration = node.parent;
    return ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.parent.flags & ts.NodeFlags.Const
      && ts.isSourceFile(declaration.parent.parent.parent) ? { name: declaration.name.text, value: true } : undefined;
  }
  for (const file of files) {
    for (const statement of file.statements) {
      if (!ts.isInterfaceDeclaration(statement) || statement.typeParameters
          || has(statement, K.DefaultKeyword) || has(statement, K.DeclareKeyword)) continue;
      const symbol = checker.getSymbolAtLocation(statement.name);
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      // (A generic method cannot be a function value in an object type either.)
      const data = checker.getPropertiesOfType(type).some(member => member.declarations?.every(ts.isPropertySignature)
        && !checker.getTypeOfSymbol(member).getCallSignatures().length
        || member.declarations?.some(declaration => ts.isMethodSignature(declaration) && declaration.typeParameters));
      if (symbol.declarations.length === 1 && data && !type.getCallSignatures().length && !type.getConstructSignatures().length
          && !checker.getIndexInfosOfType(type).length) interfaces.set(symbol, { declaration: statement, classes: [] });
    }
  }
  if (!interfaces.size) return undefined;
  const clauses = [];
  const dropped = new Set();
  // The interfaces extending each interface.
  const extenders = [];
  const visitAll = visit => {
    for (const file of files) (function walk(node) { visit(node, file); ts.forEachChild(node, walk); })(file);
  };
  visitAll((node, file) => {
    if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent) && ts.isIdentifier(node.expression)) {
      const symbol = symbolOf(node.expression);
      const found = interfaces.get(symbol);
      if (!found) return;
      const owner = node.parent.parent;
      // Only module-level classes can be named where the interface is declared.
      if (node.parent.token === K.ImplementsKeyword && !owner.typeParameters && nameOf(owner)) {
        found.classes.push(owner);
        clauses.push({ clause: node.parent, type: node, symbol, file });
      } else if (ts.isInterfaceDeclaration(owner)) extenders.push({ base: symbol, extender: checker.getSymbolAtLocation(owner.name) });
      else dropped.add(symbol);
    }
  });
  // Where each interface is expected: instances of its classes, and nothing that makes one.
  const flows = new Set();
  const expected = type => (type?.isUnion() ? type.types : type ? [type] : []).map(part => part.symbol)
    .filter(symbol => interfaces.has(symbol));
  visitAll(node => {
    if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && !ts.isConstTypeReference(node.type)
        // (An assertion of an object written as a class gives that object.)
        && !(ts.isNewExpression(node.expression) && ts.isIdentifier(node.expression.expression)
          && node.expression.expression.text.startsWith(LITERAL_CLASS))) {
      for (const symbol of expected(checker.getTypeFromTypeNode(node.type))) dropped.add(symbol);
    }
    if (!ts.isExpression(node) || ts.isParenthesizedExpression(node)) return;
    const wanted = expected(checker.getContextualType(node));
    if (!wanted.length) return;
    if (ts.isObjectLiteralExpression(node)) {
      for (const symbol of wanted) dropped.add(symbol);
      return;
    }
    const actual = checker.getTypeAtLocation(node);
    const declaration = actual.symbol?.valueDeclaration;
    if (!declaration || !ts.isClassLike(declaration)) return;
    for (const symbol of wanted) if (interfaces.get(symbol).classes.includes(declaration)) flows.add(symbol);
  });
  // The classes written for literals implement what their objects are given to, through other
  // interfaces too, so those need no instance passed directly. An interface that extends others
  // is a union only of such classes.
  const literal = item => item.classes.every(node => node.name?.text.startsWith(LITERAL_CLASS));
  // An extended interface is a union only where the ones extending it are such unions too,
  // which then no longer extend it.
  const union = symbol => {
    const item = interfaces.get(symbol);
    return item && item.classes.length && !dropped.has(symbol) && literal(item);
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const { base, extender } of extenders) {
      if (!dropped.has(base) && !union(extender)) changed = Boolean(dropped.add(base));
    }
  }
  const chosen = new Map([...interfaces].filter(([symbol, item]) => !dropped.has(symbol) && item.classes.length
    && (literal(item) || flows.has(symbol) && !item.declaration.heritageClauses)));
  if (!chosen.size) return undefined;

  const edits = new Map();
  const edit = (file, start, end, text) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push({ start, end, text });
  };
  for (const { declaration, classes } of chosen.values()) {
    const file = declaration.getSourceFile();
    const names = classes.map(item => {
      const other = item.getSourceFile();
      const { name, value } = nameOf(item);
      let from = '';
      if (other !== file) {
        const path = relative(dirname(resolve(file.fileName)), resolve(other.fileName)).replace(/\\/gu, '/')
          .replace(/\.(?:d\.)?[cm]?tsx?$/u, '.js');
        from = `import('${path.startsWith('.') ? path : './' + path}').`;
      }
      return value ? `InstanceType<typeof ${from}${name}>` : from + name;
    });
    const exported = has(declaration, K.ExportKeyword) ? 'export ' : '';
    edit(file, declaration.getStart(file), declaration.end, `${exported}type ${declaration.name.text} = ${names.join(' | ')};`);
  }
  // `implements` no longer names an interface.
  const byClause = new Map();
  for (const item of clauses) {
    if (!byClause.has(item.clause)) byClause.set(item.clause, []);
    byClause.get(item.clause).push(item);
  }
  for (const [clause, items] of byClause) {
    const gone = new Set(items.filter(item => chosen.has(item.symbol)).map(item => item.type));
    if (!gone.size) continue;
    const { file } = items[0];
    const kept = clause.types.filter(type => !gone.has(type)).map(type => type.getText(file));
    edit(file, clause.getStart(file), clause.end, kept.length ? `implements ${kept.join(', ')}` : '');
  }
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}
