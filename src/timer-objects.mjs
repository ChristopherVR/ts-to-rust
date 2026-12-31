// Timer handles a program keeps as values of no known type:
//
//   interface Timers { set(f: () => void): unknown; clear(handle: unknown): void }
//   { set: f => setTimeout(f, 5),                  { set: f => new __TsrTimeout(setTimeout(f, 5)),
//     clear: h => clearTimeout(h as Timeout) }       clear: h => __tsr_clearTimeout(h) }
//
// A handle is a number in compiled code (src/timer-handles.mjs) and an object in Node.js, which
// `typeof`, `===` and truth tests of an `unknown` value show. So one made where its type is not
// known is an object of a class of a module this adds. Everything else such an object shows
// (its properties, its text, its JSON) stops the program: see `opaque_object` in
// native/src/emitter/dynamic_host.rs.
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { addedModule } from './node-streams-shared.mjs';
import { afterImports } from './rewrite-imports.mjs';
import { isTimerType } from './timer-handles.mjs';

const MODULE = '__tsr_timers';
const MADE = { setTimeout: '__TsrTimeout', setInterval: '__TsrTimeout', setImmediate: '__TsrImmediate' };
const CLEARED = { clearTimeout: '__tsr_clearTimeout', clearInterval: '__tsr_clearTimeout', clearImmediate: '__tsr_clearImmediate' };
// (`clearTimeout` of anything but a timer does nothing; `clearImmediate` of another object would
// break Node.js's own count of immediates, so it stops the program.)
const PARTS = {
  Timeout: `export class __TsrTimeout {
  readonly id: ReturnType<typeof setTimeout>;
  constructor(id: ReturnType<typeof setTimeout>) { this.id = id; }
}
export function __tsr_idOfTimeout(handle: unknown): ReturnType<typeof setTimeout> {
  return handle instanceof __TsrTimeout ? handle.id : (handle as __TsrTimeout).id;
}
export function __tsr_clearTimeout(handle: unknown): void { if (handle instanceof __TsrTimeout) clearTimeout(handle.id); }
`,
  Immediate: `export class __TsrImmediate {
  readonly id: ReturnType<typeof setImmediate>;
  constructor(id: ReturnType<typeof setImmediate>) { this.id = id; }
}
export function __tsr_idOfImmediate(handle: unknown): ReturnType<typeof setImmediate> {
  return handle instanceof __TsrImmediate ? handle.id : (handle as __TsrImmediate).id;
}
export function __tsr_clearImmediate(handle: unknown): void {
  if (handle instanceof __TsrImmediate) clearImmediate(handle.id);
  else if (handle) clearImmediate(__tsr_idOfImmediate(handle));
}
`,
};

export function rewriteTimerObjects(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  const used = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    if (!/\b(?:set|clear)(?:Timeout|Interval|Immediate)\b/u.test(file.text)) continue;
    const names = new Set();
    const list = timerEdits(file, checker, names);
    if (!list.length) continue;
    edits.set(file, list);
    used.set(file, names);
  }
  // (Clearing alone, in a program that makes no such object, is of values the program made up.)
  const all = [...used.values()].flatMap(names => [...names]);
  if (!all.some(name => name.startsWith('__Tsr'))) return undefined;
  const parts = Object.entries(PARTS).filter(([kind]) => all.some(name => name.endsWith(kind))).map(([, text]) => text);
  const directory = dirname(entry.fileName);
  edits.set(addedModule(join(directory, `${MODULE}.ts`)), [{ start: 0, end: 0, text: parts.join('') }]);
  for (const [file, names] of used) {
    let specifier = relative(dirname(file.fileName), join(directory, MODULE)).replaceAll('\\', '/');
    if (!specifier.startsWith('.')) specifier = `./${specifier}`;
    const at = afterImports(file);
    edits.get(file).push({ start: at, end: at, text: `import { ${[...names].sort().join(', ')} } from '${specifier}';\n`, order: -1 });
  }
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of used.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function timerEdits(file, checker, names) {
  const list = [];
  const F = ts.TypeFlags;
  const unknownType = type => Boolean(type) && (type.isUnion() ? type.types : [type]).some(part => part.flags & (F.Any | F.Unknown | F.NonPrimitive)
    || part.flags & F.Object && checker.getPropertiesOfType(part).length === 0 && !part.getCallSignatures().length && !part.symbol?.name.match(/^[A-Z]/u));
  const called = (node, table) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !Object.hasOwn(table, node.expression.text)) return undefined;
    const declarations = checker.getSymbolAtLocation(node.expression)?.declarations;
    return declarations?.length && declarations.every(declaration => declaration.getSourceFile().isDeclarationFile) ? table[node.expression.text] : undefined;
  };
  const uncast = node => {
    while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    return node;
  };
  const isUnknown = node => (checker.getTypeAtLocation(node).flags & (F.Unknown | F.Any | F.NonPrimitive)) !== 0;
  (function visit(node) {
    if (ts.isTypeNode(node)) return;
    const made = called(node, MADE);
    if (made && !ts.isExpressionStatement(node.parent)) {
      let at = node;
      while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
      const cleared = ts.isCallExpression(at.parent) && called(at.parent, CLEARED);
      if (!cleared && unknownType(checker.getContextualType(at))) {
        names.add(made);
        list.push({ start: node.getStart(file), end: node.getStart(file), text: `new ${made}(` }, { start: node.end, end: node.end, text: ')' });
      }
    }
    const clear = called(node, CLEARED);
    if (clear && node.arguments.length === 1 && isUnknown(uncast(node.arguments[0]))) {
      const [argument] = node.arguments;
      names.add(clear);
      list.push({ start: node.expression.getStart(file), end: node.expression.end, text: clear },
        { start: argument.getStart(file), end: argument.end, text: uncast(argument).getText(file) });
      return;
    }
    // `(handle as NodeJS.Timeout).unref()` of such a value.
    if (ts.isAsExpression(node) && isTimerType(checker.getTypeAtLocation(node)) && isUnknown(uncast(node))) {
      const kind = /Immediate/u.test((checker.getTypeAtLocation(node).aliasSymbol ?? checker.getTypeAtLocation(node).symbol).name) ? '__tsr_idOfImmediate' : '__tsr_idOfTimeout';
      names.add(kind);
      list.push({ start: node.getStart(file), end: node.end, text: `${kind}(${uncast(node).getText(file)})` });
      return;
    }
    ts.forEachChild(node, visit);
  })(file);
  return list;
}
