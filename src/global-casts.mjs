// Reads of the global object through a type the program gives it, written the way the lowering
// takes them:
//
//   const g = globalThis as unknown as { document?: Doc };   const g_document = (globalThis as unknown as { document?: Doc }).document;
//   g.document?.title                                        g_document?.title
//   typeof g.addEventListener                                typeof (globalThis as any).addEventListener
//   const { document } = globalThis as { ... }               const document = (globalThis as { ... }).document
//   globalThis.setTimeout(f, 1)                              setTimeout(f, 1)
//   (globalThis as { crypto?: Rng }).crypto?.randomUUID?.()  crypto?.randomUUID?.()
//
// The properties of the global object do not change while the program runs (assigning one fails at
// conversion), so reading one where the object was named gives what each later read would. What
// each read gives is decided where it is lowered: `undefined` for a name Node.js does not have
// (src/node-globals.mjs).
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';

const K = ts.SyntaxKind;
// Functions the lowering takes by their own names.
const CALLED = new Set(['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask',
  'structuredClone', 'atob', 'btoa']);

export function unwrapCasts(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
      || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
}

/** Whether `node`, without its casts, is the global object (a local named so has a declaration). */
export function isGlobalObject(checker, node) {
  node = unwrapCasts(node);
  return ts.isIdentifier(node) && node.text === 'globalThis' && !checker.getSymbolAtLocation(node)?.declarations?.length;
}

// The rewritten program, or undefined when nothing changes (or the result would not type-check).
export function rewriteGlobalCasts(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    if (!/\bglobalThis\b/u.test(file.text)) continue;
    const list = globalEdits(file, checker);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function globalEdits(file, checker) {
  const list = [];
  const replace = (node, text) => list.push({ start: node.getStart(file), end: node.end, text });
  const taken = new Set();
  const fresh = base => {
    let name = `__tsr_${base}`;
    for (let index = 0; file.identifiers?.has(name) || taken.has(name); index++) name = `__tsr_${base}${index}`;
    taken.add(name);
    return name;
  };
  // The global object as the declaration names it: its initializer, cast to its annotation.
  const objectText = ({ initializer, type }) => type ? `(${initializer.getText(file)} as unknown as ${type.getText(file)})`
    : `(${initializer.getText(file)})`;
  // Whether `name` at `node` is the global itself.
  const plain = (name, node) => {
    const symbol = checker.resolveName(name, node, ts.SymbolFlags.Value, false);
    return Boolean(symbol?.declarations?.length) && symbol.declarations.every(declaration => declaration.getSourceFile().isDeclarationFile);
  };
  const usesOf = symbol => {
    const uses = [];
    (function visit(node) {
      if (ts.isIdentifier(node) && node !== symbol.valueDeclaration.name && (checker.getSymbolAtLocation(node) === symbol
          || ts.isShorthandPropertyAssignment(node.parent) && checker.getShorthandAssignmentValueSymbol(node.parent) === symbol)) uses.push(node);
      ts.forEachChild(node, visit);
    })(file);
    return uses;
  };
  const declared = node => {
    const { name, initializer } = node;
    if (!initializer || !isGlobalObject(checker, initializer) || !(node.parent.flags & ts.NodeFlags.Const)
        || !ts.isVariableStatement(node.parent.parent) || node.parent.declarations.length !== 1
        || node.parent.parent.modifiers?.length) return false;
    if (ts.isObjectBindingPattern(name)) {
      const parts = name.elements.map(element => {
        const key = element.propertyName ?? element.name;
        if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name) || !ts.isIdentifier(key)) return undefined;
        // (A local named as the global it holds: the global itself.)
        if (PROVIDED.has(key.text) && plain(key.text, node.parent.parent.parent.parent?.parent)) return key.text === element.name.text ? '' : `${element.name.text} = ${key.text}`;
        return `${element.name.text} = ${objectText(node)}.${key.text}`;
      });
      if (!parts.length || parts.includes(undefined)) return false;
      const kept = parts.filter(Boolean);
      replace(node.parent.parent, kept.length ? `const ${kept.join(', ')};` : ';');
      return true;
    }
    if (!ts.isIdentifier(name)) return false;
    const uses = usesOf(checker.getSymbolAtLocation(name));
    const read = use => ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use && !use.parent.questionDotToken
      && ts.isIdentifier(use.parent.name) && !assigned(use.parent);
    if (!uses.length || !uses.every(read)) return false;
    const locals = new Map();
    for (const { parent } of uses) {
      const key = parent.name.text;
      if (ts.isTypeOfExpression(parent.parent)) replace(parent, `(globalThis as any).${key}`);
      else {
        if (!locals.has(key)) locals.set(key, fresh(`${name.text}_${key}`));
        replace(parent, ts.isShorthandPropertyAssignment(parent.parent) ? `${key}: ${locals.get(key)}` : locals.get(key));
      }
    }
    replace(node.parent.parent, [...locals].map(([key, local]) => `const ${local} = ${objectText(node)}.${key};`).join(' '));
    return true;
  };
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && declared(node)) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
        && !node.questionDotToken && CALLED.has(node.expression.name.text)) {
      const { expression: callee } = node;
      if (isGlobalObject(checker, callee.expression) && plain(callee.name.text, node)) {
        replace(callee, callee.name.text);
        node.arguments.forEach(visit);
        return;
      }
    }
    // A host object or function the program types itself: `(globalThis as { crypto?: Randomness }).crypto`.
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && PROVIDED.has(node.name.text) && !assigned(node)
        && !ts.isIdentifier(node.expression) && isGlobalObject(checker, node.expression)
        && !ts.isTypeOfExpression(node.parent) && !probesModule(node) && plain(node.name.text, node)) {
      replace(node, node.name.text);
      return;
    }
    ts.forEachChild(node, visit);
  })(file);
  return list;
}

// Whether `node` is the `process` of `(globalThis as { ... }).process?.getBuiltinModule?.('node:zlib')`, a
// test for a module that is absent here: lowered as a whole (`absentGlobalChain` of src/transpile.mjs).
function probesModule(node) {
  const { parent } = node;
  return node.name.text === 'process' && ts.isPropertyAccessExpression(parent) && parent.expression === node
    && parent.name.text === 'getBuiltinModule' && ts.isCallExpression(parent.parent) && Boolean(parent.parent.questionDotToken);
}

// Whether a property read is a place something writes.
function assigned(node) {
  const { parent } = node;
  return ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)
    || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
    || ts.isDeleteExpression(parent);
}

// The globals of Node.js the host layer provides (src/host.mjs).
const PROVIDED = new Set(['Blob', 'Buffer', 'crypto', 'atob', 'btoa', 'structuredClone', 'performance', 'AbortController', 'AbortSignal',
  'DOMException', 'process', 'URL', 'URLSearchParams', 'fetch', 'Response', 'Headers', 'FormData', 'Request']);
