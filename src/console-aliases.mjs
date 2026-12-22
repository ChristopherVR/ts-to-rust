// `const log = console.log`, `const { log, error } = console` and `console.log.bind(console)`:
// each later use of the name is written as the `console` method itself. Node.js's console
// methods are bound to the console, so the two are interchangeable.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';

const METHODS = new Set(['log', 'info', 'debug', 'warn', 'error', 'dirxml', 'dir', 'table', 'group', 'groupCollapsed',
  'groupEnd', 'assert', 'count', 'countReset', 'time', 'timeEnd']);

// The rewritten program, or undefined when nothing changes (or the result would not type-check).
export function rewriteConsoleAliases(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    if (!file.text.includes('console')) continue;
    const list = aliasEdits(file, checker);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function aliasEdits(file, checker) {
  const list = [];
  const isConsole = node => {
    if (!ts.isIdentifier(node) || node.text !== 'console') return false;
    const symbol = checker.getSymbolAtLocation(node);
    return Boolean(symbol?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile));
  };
  // The method `node` reads: `console.m` or `console.m.bind(console)`.
  const methodOf = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind'
        && node.arguments.length === 1 && isConsole(node.arguments[0])) node = node.expression.expression;
    return ts.isPropertyAccessExpression(node) && !node.questionDotToken && isConsole(node.expression)
      && METHODS.has(node.name.text) ? node.name.text : undefined;
  };
  // The names a declaration gives console methods, or undefined when it declares anything else.
  const namesOf = declaration => {
    const initializer = declaration.initializer;
    if (!initializer || declaration.type) return undefined;
    if (ts.isIdentifier(declaration.name)) {
      const method = methodOf(initializer);
      return method && [[declaration.name, method]];
    }
    if (!ts.isObjectBindingPattern(declaration.name) || !isConsole(initializer)) return undefined;
    const names = declaration.name.elements.map(element => {
      const method = element.propertyName ?? element.name;
      return !element.dotDotDotToken && !element.initializer && ts.isIdentifier(element.name) && ts.isIdentifier(method)
        && METHODS.has(method.text) ? [element.name, method.text] : undefined;
    });
    return names.every(Boolean) ? names : undefined;
  };
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const)
        || node.modifiers?.length) return;
    const groups = node.declarationList.declarations.map(namesOf);
    if (!groups.every(Boolean)) return;
    const edits = [];
    for (const [name, method] of groups.flat()) {
      const symbol = checker.getSymbolAtLocation(name);
      let usable = Boolean(symbol);
      (function references(use) {
        if (!usable) return;
        if (ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === symbol) {
          edits.push({ start: use.getStart(file), end: use.end, text: `${use.name.text}: console.${method}` });
          return;
        }
        if (ts.isExportSpecifier(use)) {
          if (checker.getExportSpecifierLocalTargetSymbol(use) === symbol) usable = false;
          return;
        }
        if (ts.isIdentifier(use) && use !== name && checker.getSymbolAtLocation(use) === symbol) {
          // (A use before the declaration would throw; `log.name` is rewritten elsewhere.)
          if (use.pos < node.end || ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use
              || ts.isTypeQueryNode(use.parent)) usable = false;
          else edits.push({ start: use.getStart(file), end: use.end, text: `console.${method}` });
          return;
        }
        ts.forEachChild(use, references);
      })(file);
      if (!usable) return;
    }
    list.push({ start: node.getStart(file), end: node.end, text: ';' }, ...edits);
  })(file);
  return list;
}
