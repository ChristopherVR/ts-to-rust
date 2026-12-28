// Uses of Node.js APIs written as plain TypeScript before the program is lowered, as
// src/node-util.mjs does for node:util: node:timers/promises (src/node-timers.mjs), and a
// `process.stdout.write` or `process.stderr.write` with a callback. Each part collects overrides
// (a node and the text replacing it) and the declarations its module needs.
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { emitNode } from './source-edits.mjs';
import { lowerAssert } from './node-assert.mjs';
import { EVENT_TARGET_RE, lowerEventTarget } from './event-target.mjs';
import { lowerNodeEvents } from './node-events.mjs';
import { lowerQuerystring } from './node-querystring.mjs';
import { lowerTimerPromises } from './node-timers.mjs';
import { wrapErrorListeners } from './process-events.mjs';
import { lowerStdioCallbacks } from './stdio-callbacks.mjs';
import { lowerHrtime } from './process-hrtime.mjs';
import { HOST_NAMESPACE_IMPORT, lowerHostNamespaces } from './host-namespaces.mjs';
import { lowerProcessImports, PROCESS_STREAM_IMPORT } from './process-imports.mjs';
import { lowerProcessInfo, PROCESS_INFO } from './process-info.mjs';

const MODULES = /['"](?:node:)?(?:events|timers\/promises|assert(?:\/strict)?|querystring)['"]|process\s*\.\s*std(?:out|err)\s*\.\s*write|process\s*\.\s*hrtime\s*\(|['"](?:uncaughtException|unhandledRejection)['"]/u;

export const hasNodeModules = text => MODULES.test(text) || HOST_NAMESPACE_IMPORT.test(text) || PROCESS_STREAM_IMPORT.test(text)
  || PROCESS_INFO.test(text) || EVENT_TARGET_RE.test(text);

// Parts over the whole program, then parts over one module at a time.
const PROGRAM_PARTS = [lowerNodeEvents, lowerEventTarget];
const FILE_PARTS = [lowerHostNamespaces, lowerProcessImports, lowerTimerPromises, lowerStdioCallbacks, lowerHrtime, wrapErrorListeners, lowerAssert,
  lowerProcessInfo, lowerQuerystring];

export function lowerNodeModules({ program, checker, files, fail, edits }) {
  const users = [...files].filter(file => !file.isDeclarationFile && !program.isSourceFileDefaultLibrary(file)
    && !file.fileName.includes('/node_modules/'));
  if (!users.some(file => hasNodeModules(file.text))) return false;
  const contexts = new Map();
  // The overrides and helper declarations of one module.
  const context = file => {
    let found = contexts.get(file);
    if (found) return found;
    const overrides = new Map();
    // Helper declarations, by name: a part asks for each once.
    const helpers = new Map();
    const textOf = node => emitNode(node, inner => inner !== node && overrides.has(inner) ? overrides.get(inner)() : undefined);
    found = {
      program, checker, files, file, fail, overrides, helpers,
      override: (node, text) => overrides.set(node, text),
      // The text of `node` with the rewrites below it.
      textOf: node => overrides.has(node) ? overrides.get(node)() : textOf(node),
      // (A module an earlier round rewrote may have the helper already.)
      helper: (name, text) => {
        if (!file.identifiers?.has(name)) helpers.set(name, text);
      },
    };
    contexts.set(file, found);
    return found;
  };
  for (const part of PROGRAM_PARTS) part({ program, checker, files: users, fail, context });
  for (const file of users) {
    if (!hasNodeModules(file.text)) continue;
    for (const part of FILE_PARTS) part(context(file));
  }
  let changed = false;
  for (const [file, { overrides, helpers }] of contexts) {
    if (!overrides.size && !helpers.size) continue;
    changed = true;
    const list = edits.get(file);
    (function apply(node) {
      if (overrides.has(node)) {
        list.push({ start: node.getStart(file), end: node.end, text: overrides.get(node)() });
        return;
      }
      ts.forEachChild(node, apply);
    })(file);
    if (helpers.size) {
      const at = afterImports(file);
      list.push({ start: at, end: at, text: [...helpers.values()].join('\n') + '\n', order: -1 });
    }
  }
  return changed;
}

// The imports of the modules in `specifiers`: the declarations and each local binding's symbol →
// the imported name (`default` and `* as` imports give `{ namespace: true }`).
export function moduleImports(file, checker, specifiers, fail) {
  const statements = [];
  const bindings = new Map();
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        && specifiers.has(statement.moduleSpecifier.text)) {
      fail(statement, `re-exporting ${statement.moduleSpecifier.text} is unsupported`);
    }
    if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)
        && ts.isStringLiteral(statement.moduleReference.expression) && specifiers.has(statement.moduleReference.expression.text)) {
      fail(statement, `import ${statement.moduleReference.expression.text} with an import declaration`);
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || !specifiers.has(statement.moduleSpecifier.text)) continue;
    statements.push(statement);
    const clause = statement.importClause;
    if (!clause) continue;
    const module = statement.moduleSpecifier.text;
    if (clause.name) bindings.set(checker.getSymbolAtLocation(clause.name), { namespace: true, module, typeOnly: clause.isTypeOnly });
    const named = clause.namedBindings;
    if (named && ts.isNamespaceImport(named)) {
      bindings.set(checker.getSymbolAtLocation(named.name), { namespace: true, module, typeOnly: clause.isTypeOnly });
    } else if (named) {
      for (const element of named.elements) {
        bindings.set(checker.getSymbolAtLocation(element.name),
          { name: (element.propertyName ?? element.name).text, module, element, typeOnly: clause.isTypeOnly || element.isTypeOnly });
      }
    }
  }
  return { statements, bindings };
}

// What a reference names through `bindings`: `name` imported, or `ns.name`.
export function importedMeaning(node, checker, bindings) {
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && bindings.get(symbol);
  }
  const access = ts.isPropertyAccessExpression(node) && !node.questionDotToken ? [node.expression, node.name.text]
    : ts.isQualifiedName(node) ? [node.left, node.right.text] : undefined;
  if (!access) return undefined;
  const base = importedMeaning(access[0], checker, bindings);
  return base?.namespace ? { name: access[1], module: base.module } : undefined;
}
