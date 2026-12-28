// TypeScript `namespace` blocks that hold values, written as module-level declarations.
//
// TypeScript emits `namespace Geo { export const tau = 6; export function area() { .. } }` as an
// object that the block's code fills, in place, as the module runs, and reads its exports through
// that object. A program that only reads members of the object (`Geo.tau`, `Geo.area()`) behaves
// the same as one declaring `Geo_tau` and `Geo_area` where the block stands, so that is how the
// blocks are rewritten: the statements keep their order, references become the new names, and
// importers import those. Uses that would see the object itself fail, as do load-time uses
// before the block has run (a TypeError in Node.js).
import ts from 'typescript';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';

const K = ts.SyntaxKind;

const has = (node, kind) => Boolean(node.modifiers?.some(modifier => modifier.kind === kind));
const namespaceDeclaration = node => ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)
  && !(node.flags & ts.NodeFlags.GlobalAugmentation);

// Whether a namespace has code of its own: anything but types (and namespaces of types).
export function instantiated(declaration) {
  const body = declaration.body;
  if (!body) return false;
  if (ts.isModuleDeclaration(body)) return instantiated(body);
  return body.statements.some(statement => !(ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
    || namespaceDeclaration(statement) && !instantiated(statement)
    || ts.isImportDeclaration(statement) || ts.isEmptyStatement(statement)));
}

export function rewriteNamespaces(program, entry, host, errorsOf, fail, names = new Map()) {
  if (!program.getSourceFiles().some(file => !file.isDeclarationFile && /\bnamespace\b|\bmodule\s+[\p{ID_Start}_$]/u.test(file.text))) {
    return undefined;
  }
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const blocks = [];
  for (const file of files) {
    for (const statement of file.statements) {
      if (namespaceDeclaration(statement) && !has(statement, K.DeclareKeyword) && instantiated(statement)) blocks.push(statement);
    }
  }
  if (!blocks.length) return undefined;

  const taken = new Set();
  for (const file of files) {
    (function scan(node) {
      if (ts.isIdentifier(node)) taken.add(node.text);
      ts.forEachChild(node, scan);
    })(file);
  }
  const unused = base => {
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    return name;
  };

  const edits = new Map(files.map(file => [file, []]));
  const replace = (file, start, end, text) => edits.get(file).push({ start, end, text });
  // Each declaration a namespace holds, by its new name.
  const renamed = new Map();
  // Member names already exported on their own declaration (`file\0name`).
  const exportedByDecl = new Set();
  // The declarations of each namespace symbol, and the new names of what it exports.
  const namespaces = new Map();
  const nameNode = node => node.name && ts.isIdentifier(node.name) ? node.name : undefined;

  function declare(declaration, path, exported) {
    const file = declaration.getSourceFile();
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const own = [...path, declaration.name.text];
    let members = namespaces.get(symbol);
    if (!members) namespaces.set(symbol, members = []);
    let body = declaration.body;
    if (ts.isModuleDeclaration(body)) {
      // `namespace A.B { }`: B is A's export.
      replace(file, declaration.getStart(file), body.name.getStart(file), '');
      declare(body, own, exported);
      return;
    }
    // The braces and what precedes them go; the statements stay where they are.
    replace(file, declaration.getStart(file), body.getStart(file) + 1, ';');
    replace(file, body.end - 1, body.end, ';');
    for (const statement of body.statements) {
      const visible = has(statement, K.ExportKeyword);
      const modifier = statement.modifiers?.find(item => item.kind === K.ExportKeyword);
      if (has(statement, K.DeclareKeyword)) fail(statement, 'a declare inside a namespace with values is unsupported');
      if (has(statement, K.DefaultKeyword)) fail(statement, 'export default inside a namespace is unsupported');
      // Exported from the module only when the whole chain is.
      // (A nested value namespace's modifiers go with its opening brace.)
      if (modifier && !exported && (!namespaceDeclaration(statement) || !instantiated(statement))) {
        replace(file, modifier.getStart(file), modifier.end, '');
      }
      if (namespaceDeclaration(statement)) {
        if (instantiated(statement)) {
          declare(statement, own, exported && visible);
          continue;
        }
        // Types-only nested namespace: keep its block as a renamed top-level namespace.
        const name = nameNode(statement);
        if (!name) fail(statement, 'a declaration without a name in a namespace is unsupported');
        const held = checker.getSymbolAtLocation(name);
        let next = held?.declarations?.map(other => renamed.get(other)).find(Boolean);
        next ??= unused([...own, name.text].join('_'));
        renamed.set(statement, next);
        if (visible) members.push({ name: name.text, declaration: statement });
        if (exported && visible) exportedByDecl.add(`${file.fileName}\0${next}`);
        continue;
      }
      let declared = [];
      if (ts.isVariableStatement(statement)) {
        const collect = pattern => {
          if (ts.isIdentifier(pattern)) { declared.push(pattern.parent); return; }
          if (ts.isObjectBindingPattern(pattern) || ts.isArrayBindingPattern(pattern)) {
            for (const element of pattern.elements) {
              if (ts.isOmittedExpression(element)) continue;
              collect(element.name);
            }
          }
        };
        for (const item of statement.declarationList.declarations) collect(item.name);
      } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)
          || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        declared = [statement];
      } else if (ts.isImportEqualsDeclaration(statement) && !visible && !ts.isExternalModuleReference(statement.moduleReference)) {
        continue;
      } else if (ts.isImportEqualsDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) {
        fail(statement, 'import and export declarations in a namespace with values are unsupported');
      }
      for (const item of declared) {
        const name = nameNode(item);
        if (!name) fail(item, 'a declaration without a name in a namespace is unsupported');
        const held = checker.getSymbolAtLocation(name);
        // Merged declarations of a name (overloads, parts of an enum) keep one new name.
        let next = held?.declarations?.map(other => renamed.get(other)).find(Boolean);
        next ??= unused([...own, name.text].join('_'));
        renamed.set(item, next);
        // (An exported variable is assigned as a property, which names no anonymous function.)
        const assigned = ts.isVariableDeclaration(item) && has(item.parent.parent, K.ExportKeyword);
        names.set(`${item.getSourceFile().fileName}\0${next}`, assigned ? '' : name.text);
        if (visible) members.push({ name: name.text, declaration: item });
        if (exported && visible) exportedByDecl.add(`${file.fileName}\0${next}`);
      }
    }
  }
  for (const block of blocks) declare(block, [], has(block, K.ExportKeyword));

  const resolved = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const symbolOf = node => resolved(ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node));
  // The new name of the namespace member a symbol is.
  const memberName = symbol => {
    for (const declaration of symbol?.declarations ?? []) {
      const next = renamed.get(declaration);
      if (next) return next;
    }
    // A nested namespace declaration is no member with a name of its own.
    return undefined;
  };
  // A namespace with values (rewritten away): `Geo`, or `lib.Geo`.
  const namespaceAt = symbol => symbol && namespaces.has(symbol) ? symbol : undefined;

  const typePosition = node => {
    for (let at = node; at; at = at.parent) {
      if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at)) return true;
      if (ts.isStatement(at) || ts.isExpression(at) && !ts.isIdentifier(at) && !ts.isPropertyAccessExpression(at)) return false;
    }
    return false;
  };

  // A declaration merged with a namespace (a function, class or enum with extra members) may
  // only be called, constructed, or read by member: as a value it would show those members.
  function checkMerged(node, symbol) {
    if (!symbol || !namespaces.has(symbol) || symbol.declarations.every(ts.isModuleDeclaration)) return;
    let at = node;
    if (ts.isPropertyAccessExpression(at.parent) && at.parent.name === at) at = at.parent;
    const parent = at.parent;
    if (typePosition(at) || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === at
        || (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === at
        || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.right === at
        || ts.isExpressionWithTypeArguments(parent)
        || symbol.declarations.includes(parent) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return;
    fail(node, `${symbol.name} is declared with a namespace too; using it as a value (which would show the namespace's members) is unsupported`);
  }

  // The members of namespaces each file reads through an imported name.
  const readThrough = new Map();
  const { aliases, bindings, removed } = namespaceAliases(checker, files, namespaces, resolved);
  const keyReads = new Set();
  const keysOf = node => {
    if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'keys' || !ts.isIdentifier(node.expression.expression)
        || node.expression.expression.text !== 'Object' || !checker.getSymbolAtLocation(node.expression.expression)
          ?.declarations?.every(item => item.getSourceFile().isDeclarationFile)) return undefined;
    const at = node.arguments[0];
    const symbol = (ts.isIdentifier(at) || ts.isPropertyAccessExpression(at))
      && resolved(checker.getSymbolAtLocation(ts.isIdentifier(at) ? at : at.name));
    if (!symbol || !namespaceAt(symbol) || !symbol.declarations.every(ts.isModuleDeclaration)) return undefined;
    const names = exportedNames(symbol.declarations);
    return names && { at: ts.isIdentifier(at) ? at : at.name, names };
  };

  function rewrite(file) {
    (function visit(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      // `const u = Util;` and `const { a } = Util;` read the members (see namespaceAliases).
      if (removed.has(node)) {
        replace(file, node.getStart(file), node.end, node.getText(file).replace(/[^\r\n]/gu, ' ').replace(/^ /u, ';'));
        return;
      }
      // `Object.keys(Util)` lists the names the blocks export, in the order they assign them.
      const listed = keysOf(node);
      if (listed) {
        keyReads.add(listed.at);
        replace(file, node.getStart(file), node.end, `([${listed.names.map(name => JSON.stringify(name)).join(', ')}] as string[])`);
        return;
      }
      if (ts.isPropertyAccessExpression(node) || ts.isQualifiedName(node)) {
        const object = ts.isPropertyAccessExpression(node) ? node.expression : node.left;
        const owner = ts.isIdentifier(object) && aliases.get(checker.getSymbolAtLocation(object));
        if (owner) {
          const member = namespaces.get(owner).find(item => item.name === (node.name ?? node.right).text);
          replace(file, node.getStart(file), node.end, renamed.get(member.declaration));
          return;
        }
      }
      if (ts.isIdentifier(node) && bindings.size) {
        const parent = node.parent;
        const shorthand = ts.isShorthandPropertyAssignment(parent) && parent.name === node;
        const held = bindings.get(shorthand ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node));
        if (held && (shorthand || parent.name !== node)) {
          replace(file, node.getStart(file), node.end, (shorthand ? node.text + ': ' : '') + renamed.get(held));
          return;
        }
      }
      if (ts.isExportAssignment(node) && namespaceAt(resolved(checker.getSymbolAtLocation(node.expression)))) {
        return;
      }
      // `Geo.tau`, `lib.Geo.tau`, and the type `Geo.Point`.
      const access = ts.isPropertyAccessExpression(node) ? { object: node.expression, name: node.name }
        : ts.isQualifiedName(node) ? { object: node.left, name: node.right } : undefined;
      if (access) {
        const owner = namespaceAt(resolved(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(access.object)
          || ts.isQualifiedName(access.object) ? access.object.name ?? access.object.right : access.object)));
        if (owner) {
          const symbol = resolved(checker.getSymbolAtLocation(access.name));
          const next = memberName(symbol);
          if (next) {
            if (node.questionDotToken) fail(node, 'optional chaining on a namespace is unsupported');
            // `lib.Geo.tau` reads the new name from `lib`; `Geo.tau` reads it alone.
            let base = access.object;
            while (ts.isPropertyAccessExpression(base) || ts.isQualifiedName(base)) {
              const inner = ts.isPropertyAccessExpression(base) ? base.expression : base.left;
              const named = ts.isPropertyAccessExpression(base) ? base.name : base.right;
              if (!namespaceAt(resolved(checker.getSymbolAtLocation(named)))) break;
              base = inner;
            }
            const through = ts.isIdentifier(base) && checker.getSymbolAtLocation(base);
            const isModule = through && resolved(through)?.declarations?.some(ts.isSourceFile);
            const prefix = isModule ? base.getText(file) + '.' : '';
            const shorthand = ts.isShorthandPropertyAssignment(node.parent);
            replace(file, node.getStart(file), node.end, (shorthand ? access.name.text + ': ' : '') + prefix + next);
            if (through && !isModule && through.flags & ts.SymbolFlags.Alias) {
              if (!readThrough.has(through)) readThrough.set(through, new Set());
              readThrough.get(through).add(next);
            }
            return;
          }
          // A nested namespace is handled with the member read of it, and a member of the
          // function, class or enum a namespace merges with reads as usual.
          if (!namespaceAt(symbol) && owner.declarations.every(ts.isModuleDeclaration)) {
            fail(node, `${access.name.text} of namespace ${owner.name} is unsupported here`);
          }
        }
      }
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        const declarationName = parent.name === node && (renamed.has(parent) || ts.isModuleDeclaration(parent));
        if (declarationName) {
          if (renamed.has(parent)) {
            const next = renamed.get(parent);
            const shorthandBinding = ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)
              && !parent.propertyName && !parent.dotDotDotToken;
            replace(file, node.getStart(file), node.end, shorthandBinding ? `${node.text}: ${next}` : next);
          }
          return;
        }
        if ((ts.isPropertyAccessExpression(parent) && parent.name === node)
            || ts.isQualifiedName(parent) && parent.right === node
            || parent.name === node && !ts.isShorthandPropertyAssignment(parent)) return;
        const symbol = symbolOf(node);
        const next = memberName(symbol);
        if (next) {
          checkMerged(node, symbol);
          const shorthand = ts.isShorthandPropertyAssignment(parent) && parent.name === node;
          replace(file, node.getStart(file), node.end, (shorthand ? node.text + ': ' : '') + next);
          return;
        }
        if (namespaceAt(symbol)) {
          checkMerged(node, symbol);
          if (symbol.declarations.every(ts.isModuleDeclaration)) {
            let at = node;
            while ((ts.isPropertyAccessExpression(at.parent) || ts.isQualifiedName(at.parent))
                && namespaceAt(resolved(checker.getSymbolAtLocation(at.parent.name ?? at.parent.right)))) at = at.parent;
            const use = at.parent;
            const member = (ts.isPropertyAccessExpression(use) && use.expression === at)
              || ts.isQualifiedName(use) && use.left === at;
            if (!member) fail(node, `using the namespace ${symbol.name} as a value is unsupported; read its members (${symbol.name}.name)`);
          }
        }
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  for (const file of files) rewrite(file);

  // Imports and re-exports of a namespace name its members instead.
  const all = (owner, out = []) => {
    for (const item of namespaces.get(owner)) out.push(renamed.get(item.declaration));
    for (const [other] of namespaces) if (other.parent === owner) all(other, out);
    return out;
  };
  for (const file of files) {
    // Names the file already imports (two imports may reach one namespace).
    const imported = new Set();
    // Imported namespaces the file exports again: their importers may read any member.
    const passedOn = new Set(file.statements.flatMap(statement => {
      if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier
          && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        return statement.exportClause.elements.map(element => checker.getExportSpecifierLocalTargetSymbol(element));
      }
      if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression)) {
        return [checker.getSymbolAtLocation(statement.expression)];
      }
      return [];
    }));
    const exportedHere = new Set();
    for (const statement of file.statements) {
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        const symbol = namespaceAt(resolved(checker.getSymbolAtLocation(statement.expression)));
        if (!symbol) continue;
        const needed = all(symbol).filter(name => !exportedByDecl.has(`${file.fileName}\0${name}`) && !exportedHere.has(name));
        for (const name of needed) exportedHere.add(name);
        const listText = needed.length ? `export { ${needed.join(', ')} };` : ';';
        if (symbol.declarations.every(ts.isModuleDeclaration)) {
          replace(file, statement.getStart(file), statement.end, listText);
        } else if (needed.length) {
          replace(file, statement.end, statement.end, ` ${listText}`);
        }
        continue;
      }
      if (ts.isImportDeclaration(statement) && statement.importClause?.name) {
        const defaultName = statement.importClause.name;
        const defaultSymbol = namespaceAt(resolved(checker.getSymbolAtLocation(defaultName)));
        if (defaultSymbol) {
          const local = checker.getSymbolAtLocation(defaultName);
          const names = passedOn.has(local) ? all(defaultSymbol) : [...readThrough.get(local) ?? []];
          const elements = [];
          const existing = statement.importClause.namedBindings;
          if (existing && ts.isNamedImports(existing)) {
            for (const element of existing.elements) {
              const symbol = resolved(checker.getSymbolAtLocation(element.name));
              const next = memberName(symbol);
              if (next && !namespaceAt(symbol)) fail(element, 'importing a namespace member by another name is unsupported');
              if (!namespaceAt(symbol)) {
                elements.push(element.getText(file));
                continue;
              }
              if (!symbol.declarations.every(ts.isModuleDeclaration)) elements.push(element.getText(file));
              const localNamed = checker.getSymbolAtLocation(element.name);
              const namedList = passedOn.has(localNamed) ? all(symbol) : [...readThrough.get(localNamed) ?? []];
              for (const name of namedList) {
                if (imported.has(name)) continue;
                imported.add(name);
                elements.push(name);
              }
            }
          }
          for (const name of names) {
            if (imported.has(name)) continue;
            imported.add(name);
            elements.push(name);
          }
          const pure = defaultSymbol.declarations.every(ts.isModuleDeclaration);
          const namedText = elements.length ? `{ ${[...new Set(elements)].join(', ')} }` : '';
          if (pure) {
            if (namedText) replace(file, statement.importClause.getStart(file), statement.importClause.end, namedText);
            else replace(file, statement.getStart(file), statement.end, ';');
          } else if (namedText) {
            replace(file, statement.importClause.getStart(file), statement.importClause.end, `${defaultName.text}, ${namedText}`);
          }
          continue;
        }
      }
      const clause = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings
        : ts.isExportDeclaration(statement) ? statement.exportClause : undefined;
      if (!clause || !(ts.isNamedImports(clause) || ts.isNamedExports(clause))) continue;
      const elements = [];
      let changed = false;
      for (const element of clause.elements) {
        const symbol = ts.isExportSpecifier(element)
          ? resolved(statement.moduleSpecifier ? checker.getSymbolAtLocation(element.propertyName ?? element.name)
            : checker.getExportSpecifierLocalTargetSymbol(element))
          : resolved(checker.getSymbolAtLocation(element.name));
        const next = memberName(symbol);
        if (next && !namespaceAt(symbol)) fail(element, 'importing a namespace member by another name is unsupported');
        if (!namespaceAt(symbol)) {
          elements.push(element.getText(file));
          continue;
        }
        changed = true;
        // A function, class or enum of the same name stays; the members come beside it.
        if (!symbol.declarations.every(ts.isModuleDeclaration)) elements.push(element.getText(file));
        const local = ts.isImportSpecifier(element) && checker.getSymbolAtLocation(element.name);
        const names = local && !passedOn.has(local) ? [...readThrough.get(local) ?? []] : all(symbol);
        for (const name of names) {
          if (ts.isImportSpecifier(element)) {
            if (imported.has(name)) continue;
            imported.add(name);
          } else if (ts.isExportSpecifier(element) && !statement.moduleSpecifier) {
            if (exportedByDecl.has(`${file.fileName}\0${name}`) || exportedHere.has(name)) continue;
            exportedHere.add(name);
          }
          elements.push(name);
        }
      }
      if (changed) {
        if (elements.length) replace(file, clause.getStart(file), clause.end, `{ ${[...new Set(elements)].join(', ')} }`);
        else replace(file, statement.getStart(file), statement.end, ';');
      }
    }
  }

  checkOrder(checker, files, namespaces, renamed, fail, keyReads);

  const changed = new Map([...edits].filter(([, list]) => list.length));
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  // The blocks run at compile time as they are rewritten, so their values have the new names.
  for (const [file, list] of changed) evaluated.set(file.fileName, applyEdits(file.text, list).text);
  for (const file of files) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, changed, evaluated);
  const errors = errorsOf(next);
  if (errors.length) {
    const [error] = errors;
    fail(blocks[0], 'this use of a namespace is unsupported: ' + ts.flattenDiagnosticMessageText(error.messageText, ' '));
  }
  return next;
}

// The keys of the object the blocks of a namespace fill, or undefined when they depend on what
// runs (an exported `let` without a value) or the compiler does not know the form.
function exportedNames(declarations) {
  const names = new Set();
  for (const declaration of declarations) {
    let body = declaration.body;
    if (!body) return undefined;
    if (ts.isModuleDeclaration(body)) {
      if (instantiated(body)) names.add(body.name.text);
      continue;
    }
    for (const statement of body.statements) {
      if (!has(statement, K.ExportKeyword) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
      if (ts.isVariableStatement(statement)) {
        const addNames = pattern => {
          if (ts.isIdentifier(pattern)) { names.add(pattern.text); return true; }
          if (ts.isObjectBindingPattern(pattern) || ts.isArrayBindingPattern(pattern)) {
            for (const element of pattern.elements) {
              if (ts.isOmittedExpression(element)) continue;
              if (!addNames(element.name)) return false;
            }
            return true;
          }
          return false;
        };
        for (const item of statement.declarationList.declarations) {
          if (!item.initializer || !addNames(item.name)) return undefined;
        }
      } else if (namespaceDeclaration(statement)) {
        if (instantiated(statement)) names.add(statement.name.text);
      } else if (ts.isFunctionDeclaration(statement) && statement.name) {
        if (statement.body) names.add(statement.name.text);
      } else if (ts.isClassDeclaration(statement) && statement.name
          || ts.isEnumDeclaration(statement) && !has(statement, K.ConstKeyword)) {
        names.add(statement.name.text);
      } else return undefined;
    }
  }
  return [...names];
}

// Constants naming a namespace (`const u = Util;`), used only for its members (`u.clamp`), and
// ones destructuring its members (`const { clamp } = Util;`): the declarations go and the uses
// name the members. `aliases` maps each such constant to its namespace, `bindings` each
// destructured name to the member's declaration, and `removed` holds the statements to drop.
function namespaceAliases(checker, files, namespaces, resolved) {
  const aliases = new Map();
  const bindings = new Map();
  const removed = new Set();
  const namespaceOf = node => {
    while (node && ts.isParenthesizedExpression(node)) node = node.expression;
    if (!node || !(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) && !node.questionDotToken)) return undefined;
    const symbol = resolved(checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name));
    return symbol && namespaces.has(symbol) && symbol.declarations.every(ts.isModuleDeclaration) ? symbol : undefined;
  };
  // A member that keeps its value: not a variable a later statement may assign.
  const fixed = item => !ts.isVariableDeclaration(item.declaration) || Boolean(item.declaration.parent.flags & ts.NodeFlags.Const);
  const uses = (file, name, symbol, allowed) => {
    let all = true;
    (function visit(node) {
      if (all && ts.isIdentifier(node) && node !== name && node.text === name.text) {
        const parent = node.parent;
        const held = ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
        if (held === symbol) all = allowed(node);
      }
      ts.forEachChild(node, visit);
    })(file);
    return all;
  };
  // Whether `use` reads one of `members`.
  const member = (use, members) => {
    const parent = use.parent;
    const name = ts.isPropertyAccessExpression(parent) && parent.expression === use && !parent.questionDotToken ? parent.name
      : ts.isQualifiedName(parent) && parent.left === use ? parent.right : undefined;
    return Boolean(name) && members.some(item => item.name === name.text);
  };
  for (const file of files) {
    (function visit(node) {
      ts.forEachChild(node, visit);
      // `import Shapes = Geometry.Shapes;` or `import I = Inner;` is such a constant too.
      if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && !has(node, K.ExportKeyword)
          && (ts.isQualifiedName(node.moduleReference) || ts.isIdentifier(node.moduleReference))) {
        const ref = ts.isQualifiedName(node.moduleReference) ? node.moduleReference.right : node.moduleReference;
        const symbol = resolved(checker.getSymbolAtLocation(ref));
        const alias = checker.getSymbolAtLocation(node.name);
        if (symbol && namespaces.has(symbol) && symbol.declarations.every(ts.isModuleDeclaration)
            && uses(file, node.name, alias, use => member(use, namespaces.get(symbol)))) {
          aliases.set(alias, symbol);
          removed.add(node);
        }
        return;
      }
      if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const)
          || node.declarationList.declarations.length !== 1 || has(node, K.ExportKeyword)) return;
      const [declaration] = node.declarationList.declarations;
      const owner = namespaceOf(declaration.initializer);
      if (!owner) return;
      const members = namespaces.get(owner);
      if (ts.isIdentifier(declaration.name)) {
        const symbol = checker.getSymbolAtLocation(declaration.name);
        if (!uses(file, declaration.name, symbol, use => member(use, members))) return;
        aliases.set(symbol, owner);
        removed.add(node);
      } else if (ts.isObjectBindingPattern(declaration.name)) {
        const found = declaration.name.elements.map(element => {
          if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)
              || element.propertyName && !ts.isIdentifier(element.propertyName)) return undefined;
          const item = members.find(member => member.name === (element.propertyName ?? element.name).text);
          return item && fixed(item) ? [checker.getSymbolAtLocation(element.name), item.declaration] : undefined;
        });
        if (found.some(item => !item)) return;
        for (const [symbol, target] of found) bindings.set(symbol, target);
        removed.add(node);
      }
    })(file);
  }
  return { aliases, bindings, removed };
}

// Code that runs as a module loads must not reach a namespace that has not run yet: Node.js
// throws a TypeError there, and the rewritten declarations (functions above all) would not.
function checkOrder(checker, files, namespaces, renamed, fail, keyReads) {
  const declarationsOf = node => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations ?? [];
  };
  const blockOf = declaration => {
    let found;
    for (let at = declaration; at; at = at.parent) if (ts.isModuleDeclaration(at)) found = at;
    return found;
  };
  for (const file of files) {
    const statements = file.statements;
    const position = new Map(statements.map((statement, index) => [statement, index]));
    for (const [index, statement] of statements.entries()) {
      if (ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
          || ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
      const seen = new Set();
      (function visit(node) {
        if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
        // The bodies of functions written here run when something calls them; a call of a
        // named function is followed below.
        // (A declaration's own name reaches nothing.)
        if (ts.isIdentifier(node) && (node.parent.name !== node || ts.isShorthandPropertyAssignment(node.parent)
            || ts.isPropertyAccessExpression(node.parent))) {
          for (const declaration of declarationsOf(node)) {
            const block = renamed.has(declaration) || ts.isModuleDeclaration(declaration) ? blockOf(declaration) : undefined;
            if (block && block.getSourceFile() === file && position.get(block) > index) {
              fail(node, `code that runs while the module loads reaches namespace ${block.name.getText()} before its block has run (Node.js throws a TypeError); declare the namespace first`);
            }
            // While the block runs, the object holds only the names assigned so far.
            if (block && keyReads.has(node) && position.get(block) === index) {
              fail(node, `code that runs while namespace ${block.name.getText()} is being filled lists its names; call it after the block`);
            }
            const body = ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration) ? declaration
              : ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(declaration.initializer)
                ? declaration.initializer : undefined;
            if (body && declaration.name !== node && !seen.has(body) && files.includes(body.getSourceFile())) {
              seen.add(body);
              visit(body);
            }
          }
        }
        ts.forEachChild(node, visit);
      })(statement);
    }
  }
}
