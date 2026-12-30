// `const { stdin, stdout } = process`, `const input = process.stdin`,
// `const { PORT = '3000' } = process.env` and `const { columns = 80 } = process.stdout`: names
// taken off `process` and its constant objects, and `const { raw } = String` or
// `const { floor, PI } = Math`: names taken off a built-in object. An alias of a constant member is written as the
// member at each later use; a value read when the statement runs stays a `const`.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { isNodeProcess, PROCESS_MEMBERS } from './process-imports.mjs';

// The members whose value is read once, where they are taken: those that change, and `argv`,
// which is one array in Node.js while `process.argv` builds a new one each read.
const READ_ONCE = new Set(['exitCode', 'title', 'argv']);
const STREAMS = new Set(['stdin', 'stdout', 'stderr']);
const ALIASED = new Set([...STREAMS, 'env']);
// The built-in objects whose members never use `this`.
const BUILTINS = new Set(['JSON', 'Math', 'Number', 'Object', 'String']);
const MENTIONS = /=\s*(?:process|JSON|Math|Number|Object|String)\b/u;

// The rewritten program, or undefined when nothing changes (or the result would not type-check).
export function rewriteProcessAliases(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    if (!MENTIONS.test(file.text)) continue;
    const list = aliasEdits(file, checker, program);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function aliasEdits(file, checker, program) {
  const list = [];
  // What an initializer is: 'process', a stream of it, 'env', a built-in object, or undefined.
  const sourceOf = node => {
    if (isNodeProcess(node, checker)) return 'process';
    if (ts.isIdentifier(node) && BUILTINS.has(node.text)
        && checker.getSymbolAtLocation(node)?.declarations?.every(item => program.isSourceFileDefaultLibrary(item.getSourceFile()))) return node.text;
    return ts.isPropertyAccessExpression(node) && !node.questionDotToken && isNodeProcess(node.expression, checker)
      && ALIASED.has(node.name.text) ? node.name.text : undefined;
  };
  // The parts of a declaration: an alias of `text` to write at each use of `name`, or a
  // declaration to keep. Undefined when the declaration is not one of these.
  const partsOf = declaration => {
    const { initializer, name: pattern } = declaration;
    if (!initializer) return undefined;
    const source = sourceOf(initializer);
    if (source === undefined) return undefined;
    if (ts.isIdentifier(pattern)) {
      return source === 'process' || BUILTINS.has(source) ? undefined : [{ name: pattern, text: `process.${source}` }];
    }
    if (!ts.isObjectBindingPattern(pattern) || declaration.type) return undefined;
    const parts = pattern.elements.map(element => {
      const property = element.propertyName ?? element.name;
      if (element.dotDotDotToken || !ts.isIdentifier(element.name) || !ts.isIdentifier(property)) return undefined;
      if (BUILTINS.has(source)) return element.initializer ? undefined : { name: element.name, text: `${source}.${property.text}`, object: source };
      const read = `${source === 'process' ? 'process' : `process.${source}`}.${property.text}`;
      if (source === 'process') {
        if (element.initializer) return undefined;
        if (READ_ONCE.has(property.text)) return { declaration: `${element.name.text} = ${read}` };
        return PROCESS_MEMBERS.has(property.text) ? { name: element.name, text: read } : undefined;
      }
      // A default applies when the variable or the size is undefined.
      const otherwise = element.initializer ? ` ?? (${element.initializer.getText(file)})` : '';
      if (source === 'env' || STREAMS.has(source) && ['isTTY', 'columns', 'rows'].includes(property.text)) {
        return { declaration: `${element.name.text} = ${read}${otherwise}` };
      }
      return undefined;
    });
    return parts.every(Boolean) ? parts : undefined;
  };
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const) || node.modifiers?.length) return;
    const groups = node.declarationList.declarations.map(partsOf);
    if (!groups.every(Boolean)) return;
    const edits = [];
    const kept = [];
    for (const part of groups.flat()) {
      if (part.declaration) {
        kept.push(part.declaration);
        continue;
      }
      const symbol = checker.getSymbolAtLocation(part.name);
      // (Another `String` where the name is used would be read instead.)
      const hidden = use => part.object && ts.findAncestor(use, scope => scope.locals?.has(part.object));
      let usable = Boolean(symbol);
      (function references(use) {
        if (!usable) return;
        if (ts.isShorthandPropertyAssignment(use) && checker.getShorthandAssignmentValueSymbol(use) === symbol) {
          if (use.pos < node.end || hidden(use)) usable = false;
          else edits.push({ start: use.getStart(file), end: use.end, text: `${use.name.text}: ${part.text}` });
          return;
        }
        if (ts.isExportSpecifier(use)) {
          if (checker.getExportSpecifierLocalTargetSymbol(use) === symbol) usable = false;
          return;
        }
        if (ts.isIdentifier(use) && use !== part.name && checker.getSymbolAtLocation(use) === symbol) {
          // (A use before the declaration would throw.)
          if (use.pos < node.end || ts.isTypeQueryNode(use.parent) || hidden(use)) usable = false;
          else edits.push({ start: use.getStart(file), end: use.end, text: part.text });
          return;
        }
        ts.forEachChild(use, references);
      })(file);
      if (!usable) return;
    }
    list.push({ start: node.getStart(file), end: node.end, text: kept.length ? `const ${kept.join(', ')};` : ';' }, ...edits);
  })(file);
  return list;
}
