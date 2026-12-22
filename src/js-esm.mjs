// An ES module of a compiled package, rewritten as the CommonJS module the JavaScript lane reads
// (src/js-model.mjs): each import becomes a `require` at the top of the module, in the order
// Node.js loads the requested modules, and each export a property of `exports`.
//
// The two forms mean the same only where an ES module's live bindings and its loading order cannot
// be told apart from the copies a `require` takes, so the rewrite refuses the rest: a binding a
// function reassigns, an import cycle (checked by the loader), `this` and `import.meta`, top-level
// await, a namespace used other than to read its members, and names taken from a CommonJS module
// (whose export names Node.js guesses from its source). Lines do not move, except that the
// header is written before the first one.
import ts from 'typescript';

const K = ts.SyntaxKind;

const modifier = (node, kind) => node.modifiers?.find(item => item.kind === kind);
const exported = node => Boolean(modifier(node, K.ExportKeyword));

function boundNames(name, into = []) {
  if (ts.isIdentifier(name)) into.push(name.text);
  else for (const element of name.elements) if (ts.isBindingElement(element)) boundNames(element.name, into);
  return into;
}

// The names an ES module exports, following `export * from` (which leaves out `default` and
// names two stars give from different modules).
export function exportedNames(source, target, fail, seen = new Set()) {
  const own = new Set();
  const stars = [];
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) own.add('default');
    else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause) stars.push(statement.moduleSpecifier.text);
      else if (ts.isNamespaceExport(clause)) own.add(clause.name.text);
      else for (const element of clause.elements) own.add(element.name.text);
    } else if (exported(statement)) {
      if (modifier(statement, K.DefaultKeyword)) own.add('default');
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) for (const name of boundNames(declaration.name)) own.add(name);
      } else if (statement.name) own.add(statement.name.text);
    }
  }
  const starred = new Map();
  for (const specifier of stars) {
    const found = target(specifier);
    if (!found.esm) fail(`export * from '${specifier}', a CommonJS module, is unsupported`);
    if (seen.has(found.file)) continue;
    seen.add(found.file);
    for (const name of exportedNames(found.source(), found.target, fail, seen)) {
      if (name === 'default' || own.has(name)) continue;
      const from = starred.get(name);
      if (from !== undefined && from !== specifier) fail(`export * gives the name ${name} from two modules`);
      starred.set(name, specifier);
    }
  }
  return new Set([...own, ...starred.keys()]);
}

// `text` of the ES module at `file` as CommonJS. `target(specifier)` describes the module a
// specifier loads: `{ file, esm, source(), target }`.
export function esmToCommonJs(file, source, target) {
  const text = source.text;
  const failAt = (node, message) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart?.(source) ?? 0);
    throw new Error(`${file}:${line + 1}:${character + 1}: ${message}`);
  };
  const edits = [];
  const hoisted = [];
  const functions = [];
  const last = [];
  // Local names bound by imports, and the local names exports read.
  const imports = new Map();
  const exportedLocals = new Set();
  const blank = (from, to) => edits.push({ start: from, end: to, text: text.slice(from, to).replace(/[^\r\n]/gu, ' ') });
  const drop = statement => blank(statement.getStart(source), statement.end);
  const property = name => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name) ? '.' + name : `[${JSON.stringify(name)}]`;
  const nameText = node => node.text;
  let temporaries = 0;
  const load = (specifier, node) => {
    const found = target(specifier);
    if (!found) failAt(node, `cannot load '${specifier}'`);
    return found;
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.attributes) failAt(statement, 'import attributes are unsupported');
      const specifier = statement.moduleSpecifier.text;
      const found = load(specifier, statement);
      const call = `require(${JSON.stringify(specifier)})`;
      const clause = statement.importClause;
      let used = false;
      const bind = (local, value) => {
        used = true;
        imports.set(local, found);
        hoisted.push(`var ${local} = ${value};`);
      };
      if (clause?.name) bind(clause.name.text, found.esm ? call + '.default' : call);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        if (!found.esm) failAt(bindings, 'a namespace import of a CommonJS module is unsupported (Node.js guesses its names)');
        bind(bindings.name.text, call);
        imports.set(bindings.name.text, { ...found, namespace: true });
      } else if (bindings) {
        for (const element of bindings.elements) {
          const imported = nameText(element.propertyName ?? element.name);
          if (!found.esm && imported !== 'default') {
            failAt(element, `a named import of the CommonJS module '${specifier}' is unsupported (Node.js guesses its export names)`);
          }
          bind(element.name.text, !found.esm ? call : call + property(imported));
        }
      }
      if (!used) hoisted.push(`${call};`);
      drop(statement);
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.attributes) failAt(statement, 'import attributes are unsupported');
      const clause = statement.exportClause;
      const specifier = statement.moduleSpecifier?.text;
      if (specifier !== undefined) {
        const found = load(specifier, statement);
        const call = `require(${JSON.stringify(specifier)})`;
        if (!clause) {
          if (!found.esm) failAt(statement, `export * from a CommonJS module is unsupported`);
          const names = exportedNames(found.source(), found.target, message => failAt(statement, message));
          if (!names.size) hoisted.push(`${call};`);
          for (const name of names) if (name !== 'default') hoisted.push(`exports${property(name)} = ${call}${property(name)};`);
        } else if (ts.isNamespaceExport(clause)) {
          if (!found.esm) failAt(statement, 'a namespace re-export of a CommonJS module is unsupported');
          hoisted.push(`exports${property(clause.name.text)} = ${call};`);
        } else {
          for (const element of clause.elements) {
            const from = nameText(element.propertyName ?? element.name);
            if (!found.esm && from !== 'default') failAt(element, 'a named re-export of a CommonJS module is unsupported');
            hoisted.push(`exports${property(nameText(element.name))} = ${call}${found.esm ? property(from) : ''};`);
          }
          if (!clause.elements.length) hoisted.push(`${call};`);
        }
      } else {
        for (const element of clause.elements) {
          const local = nameText(element.propertyName ?? element.name);
          exportedLocals.add(local);
          last.push(`exports${property(nameText(element.name))} = ${local};`);
        }
      }
      drop(statement);
    } else if (ts.isExportAssignment(statement)) {
      if (statement.isExportEquals) failAt(statement, 'export = is not an ES module form');
      const start = statement.getStart(source);
      edits.push({ start, end: statement.expression.getStart(source), text: 'exports.default = ' });
      if (ts.isIdentifier(statement.expression)) exportedLocals.add(statement.expression.text);
    } else if (exported(statement)) {
      const isDefault = modifier(statement, K.DefaultKeyword);
      const keyword = modifier(statement, K.ExportKeyword);
      if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        if (!statement.name) {
          if (ts.isClassDeclaration(statement)) failAt(statement, 'an anonymous default class is unsupported');
          edits.push({ start: statement.getStart(source), end: isDefault.end, text: 'exports.default =' });
          continue;
        }
        blank(keyword.getStart(source), (isDefault ?? keyword).end);
        const name = statement.name.text;
        exportedLocals.add(name);
        (ts.isFunctionDeclaration(statement) ? functions : last).push(`exports${property(isDefault ? 'default' : name)} = ${name};`);
      } else if (ts.isVariableStatement(statement)) {
        blank(keyword.getStart(source), keyword.end);
        for (const declaration of statement.declarationList.declarations) {
          for (const name of boundNames(declaration.name)) {
            exportedLocals.add(name);
            last.push(`exports${property(name)} = ${name};`);
          }
        }
      } else failAt(statement, 'unsupported export');
    }
  }
  checkBindings(source, imports, exportedLocals, failAt);
  // Trailing exports are written after the module's code, so that they hold the final values.
  const header = `'use strict';${functions.join('')}${hoisted.join('')}`;
  edits.sort((a, b) => a.start - b.start);
  let result = header;
  let cursor = 0;
  for (const edit of edits) {
    result += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + text.slice(cursor) + (last.length ? '\n;' + last.join('') + '\n' : '');
}

// Refuses what the copies taken by `require` could show: a reassigned import or export binding,
// `this` and `import.meta` at module level, top-level await, dynamic import and a namespace object
// used as a value.
function checkBindings(source, imports, exportedLocals, failAt) {
  (function visit(node, inFunction, ownThis) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isMetaProperty(node)) failAt(node, 'import.meta is unsupported in a compiled package');
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) failAt(node, 'import() is unsupported in a compiled package');
    if (!inFunction && (ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier)) {
      failAt(node, 'top-level await is unsupported in a compiled package');
    }
    if (node.kind === K.ThisKeyword && !ownThis) failAt(node, '`this` is undefined at the top level of an ES module, unlike a CommonJS one');
    if (ts.isIdentifier(node) && isReference(node)) {
      const name = node.text;
      if (['require', 'module', 'exports', '__filename', '__dirname'].includes(name)) failAt(node, `${name} is not defined in an ES module`);
      const found = imports.get(name);
      const write = assigned(node);
      if (write && found) failAt(node, `assignment to the import ${name}`);
      if (write && inFunction && exportedLocals.has(name)) {
        failAt(node, `the exported binding ${name} is reassigned by a function: importers would see the live binding, which is unsupported`);
      }
      if (found?.namespace && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
        failAt(node, `the namespace ${name} is only supported as the object of a member read (\`${name}.member\`)`);
      }
    }
    const functionLike = ts.isFunctionLike(node);
    const binds = functionLike && !ts.isArrowFunction(node) || ts.isClassLike(node);
    ts.forEachChild(node, child => visit(child, inFunction || functionLike, ownThis || binds));
  })(source, false, false);
}

// Whether the identifier names a binding (not a property or a declaration's own name).
function isReference(node) {
  const parent = node.parent;
  return !(ts.isPropertyAccessExpression(parent) && parent.name === node
    || (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node
    || ts.isVariableDeclaration(parent) && parent.name === node || ts.isFunctionLike(parent) && parent.name === node);
}

function assigned(node) {
  let target = node;
  for (;;) {
    const parent = target.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)
        || ts.isObjectLiteralExpression(parent) || ts.isShorthandPropertyAssignment(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === target) {
      target = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind)) return parent.left === target;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return true;
    return (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === target;
  }
}
