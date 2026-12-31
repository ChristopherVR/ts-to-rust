// Two values Node.js's host gives a program that compiled code holds another way, and the uses
// that would show it.
//
// `readFileSync(path)` and `readFile(path)` without an encoding give a Buffer; compiled code holds
// a Uint8Array. Where such bytes are printed, converted to a string or JSON, or tested, a value
// traced to the read is written `Buffer.from(bytes)`, which does what Node.js's Buffer does there.
// One that may be a file's bytes but cannot be traced (a parameter, a field) fails.
//
// `process.argv` is one array in Node.js; compiled code makes a new one each read. A change made
// through another name for it fails unless nothing else reads `process.argv`.
import ts from 'typescript';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { isNodeProcess } from './process-imports.mjs';

const HOST = /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u;
const MENTIONS = /\breadFile(?:Sync)?\b|\bargv\b/u;
// Functions of the host and the language whose result or output shows what kind of array it is.
const SHOWING = new Set(['log', 'error', 'warn', 'info', 'debug', 'trace', 'dir', 'table', 'String', 'stringify', 'inspect',
  'format', 'formatWithOptions', 'isBuffer', 'isDeepStrictEqual', 'deepStrictEqual', 'notDeepStrictEqual', 'deepEqual',
  'notDeepEqual']);
const SHOWING_MEMBERS = new Set(['toString', 'toLocaleString', 'toJSON', 'constructor']);
const WRITERS = new Set(['set', 'fill', 'copyWithin', 'reverse', 'sort']);
const ARRAY_MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

const inner = node => {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const outer = node => {
  while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) || ts.isAsExpression(node.parent)
    || ts.isSatisfiesExpression(node.parent)) node = node.parent;
  return node;
};
const assigned = node => {
  const { parent } = node;
  return ts.isBinaryExpression(parent) && parent.left === node
    && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
    || ts.isDeleteExpression(parent);
};
const isConst = declaration => ts.isVariableDeclaration(declaration)
  && Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);

// The program with file bytes written as Buffers where Node.js shows one, or undefined when
// nothing changes.
export function rewriteHostCopies(program, entry, host, errorsOf, fail) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  if (!files.some(file => MENTIONS.test(file.text))) return undefined;
  const each = visit => files.forEach(file => (function walk(node) {
    visit(node, file);
    ts.forEachChild(node, walk);
  })(file));
  checkArguments(checker, each, fail);
  const edits = fileByteEdits(checker, each, fail);
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  if (errorsOf(next).length) {
    const [[file, [first]]] = edits;
    fail(ts.getTokenAtPosition(file, first.start), SHOWN);
  }
  return next;
}

const SHOWN = 'these may be the bytes readFileSync or readFile gives without an encoding, a Buffer in Node.js, which this use would '
  + "show, where compiled code has a Uint8Array; read text with an encoding ('utf8'), or copy the bytes with new Uint8Array(bytes)";

// Whether the value of an expression may be, or hold, the bytes of a file the program reads.
export function fileBytesTest(program, entry) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  if (!files.some(file => /\breadFile(?:Sync)?\b/u.test(file.text))) return () => false;
  const each = visit => files.forEach(file => (function walk(node) {
    visit(node, file);
    ts.forEachChild(node, walk);
  })(file));
  const origins = byteOrigins(checker, each);
  return node => origins.found && !(ts.isExpression(node) && origins.isBytes(checker.getTypeAtLocation(node)) && origins.originOf(node) === 'other');
}

// Which expressions give the bytes of a file.
function byteOrigins(checker, each) {
  const declaredBy = call => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    return declaration?.getSourceFile().isDeclarationFile ? declaration : undefined;
  };
  const calleeName = call => {
    const callee = inner(call.expression);
    return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
  };
  const symbolName = type => type.getSymbol()?.name;
  // Whether `call` reads a whole file as bytes.
  const reads = call => {
    if (!ts.isCallExpression(call) || !call.arguments.length) return false;
    const declaration = declaredBy(call);
    if (!declaration || !['readFile', 'readFileSync'].includes(declaration.name?.text)
        || !HOST.test(declaration.getSourceFile().fileName)) return false;
    // Standard input is read as a Buffer.
    if (checker.getTypeAtLocation(call.arguments[0]).flags & ts.TypeFlags.NumberLike) return false;
    const callback = call.arguments.at(-1);
    if (checker.getTypeAtLocation(callback).getCallSignatures().length) return call.arguments.length === 2;
    const type = checker.getTypeAtLocation(call);
    const result = symbolName(type) === 'Promise' ? checker.getTypeArguments(type)[0] : type;
    return Boolean(result) && ['Uint8Array', 'Buffer'].includes(symbolName(result));
  };
  let found = false;
  // With the compiler's own declarations a file's bytes are never typed Buffer, so one that is
  // was made as a Buffer; `@types/node` types both so.
  let typesNode = false;
  let written = false;
  each(node => {
    if (reads(node)) {
      found = true;
      typesNode ||= !/host-node\.d\.ts$/u.test(declaredBy(node).getSourceFile().fileName);
    }
  });
  const isBytes = type => type.isUnion() ? type.types.some(isBytes)
    : symbolName(type) === 'Uint8Array' || typesNode && symbolName(type) === 'Buffer';
  // Whether a value of `type` holds bytes of the program's in an array, a collection or a field.
  const holds = (type, depth = 0) => {
    if (depth > 4 || type.flags & (ts.TypeFlags.Primitive | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
    if (isBytes(type)) return true;
    if (type.isUnionOrIntersection()) return type.types.some(part => holds(part, depth));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    if (type.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(type).some(part => holds(part, depth + 1))) return true;
    return checker.getPropertiesOfType(type).some(property => {
      const declaration = property.valueDeclaration;
      return declaration && !declaration.getSourceFile().isDeclarationFile
        && !ts.isMethodDeclaration(declaration) && !ts.isMethodSignature(declaration)
        && holds(checker.getTypeOfSymbolAtLocation(property, declaration), depth + 1);
    });
  };
  if (found) each(node => {
    if (ts.isElementAccessExpression(node) && assigned(outer(node)) && isBytes(checker.getTypeAtLocation(node.expression))
        || ts.isPropertyAccessExpression(node) && (WRITERS.has(node.name.text) || node.name.text === 'buffer')
          && isBytes(checker.getTypeAtLocation(node.expression))) written = true;
  });
  // Where the bytes `node` gives come from: 'file', 'other', or undefined when it is not known.
  const originOf = (node, seen = new Set()) => {
    node = inner(node);
    if (ts.isNewExpression(node)) return 'other';
    if (ts.isAwaitExpression(node)) return originOf(node.expression, seen);
    if (ts.isCallExpression(node)) {
      if (reads(node)) return 'file';
      const declaration = declaredBy(node);
      if (!declaration) return undefined;
      // A method of bytes that gives bytes keeps their kind (`subarray`, `slice`, `map`).
      const callee = inner(node.expression);
      return ts.isPropertyAccessExpression(callee) && isBytes(checker.getTypeAtLocation(callee.expression))
        ? originOf(callee.expression, seen) : 'other';
    }
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || seen.has(symbol) || !isConst(declaration) || !declaration.initializer
        || !ts.isIdentifier(declaration.name)) return undefined;
    return originOf(declaration.initializer, seen.add(symbol));
  };
  return { found, typesNode, written, isBytes, holds, originOf, declaredBy, calleeName, symbolName, reads };
}

function fileByteEdits(checker, each, fail) {
  const edits = new Map();
  const { found, typesNode, written, isBytes, holds, originOf, declaredBy, calleeName, symbolName, reads } = byteOrigins(checker, each);
  if (!found) return edits;
  const show = node => {
    const type = checker.getTypeAtLocation(node);
    if (!isBytes(type)) {
      if (holds(type)) fail(node, SHOWN);
      return;
    }
    const origin = originOf(node);
    if (origin === 'other') return;
    const scope = checker.resolveName('Buffer', node, ts.SymbolFlags.Value, false);
    if (origin !== 'file' || type.isUnion() || !scope?.declarations?.every(declaration => HOST.test(declaration.getSourceFile().fileName)
        || declaration.getSourceFile().isDeclarationFile)) fail(node, SHOWN);
    const file = node.getSourceFile();
    const list = edits.get(file) ?? edits.set(file, []).get(file);
    const start = node.getStart(file);
    if (list.some(edit => edit.start === start)) return;
    list.push({ start, end: start, text: 'Buffer.from(' }, { start: node.end, end: node.end, text: ')' });
  };
  each(node => {
    if (ts.isCallExpression(node)) {
      if (declaredBy(node)) {
        if (SHOWING.has(calleeName(node))) node.arguments.forEach(argument => show(ts.isSpreadElement(argument) ? argument.expression : argument));
        return;
      }
      // Handed to a parameter of no type, the bytes could be shown there.
      const signature = checker.getResolvedSignature(node);
      node.arguments.forEach((argument, index) => {
        const parameter = signature?.parameters[index];
        if (!parameter || ts.isSpreadElement(argument)) return;
        const type = checker.getTypeOfSymbolAtLocation(parameter, node);
        if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) && holds(checker.getTypeAtLocation(argument))
            && originOf(argument) !== 'other') fail(argument, SHOWN);
      });
    } else if (ts.isTemplateSpan(node) && !ts.isTaggedTemplateExpression(node.parent.parent)) {
      show(node.expression);
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        for (const side of [node.left, node.right]) if (isBytes(checker.getTypeAtLocation(side))) show(side);
      } else if (node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && ts.isIdentifier(inner(node.right))
          && inner(node.right).text === 'Buffer') {
        show(node.left);
      }
    } else if (ts.isPropertyAccessExpression(node)) {
      const type = checker.getTypeAtLocation(node.expression);
      const name = node.name.text;
      if (isBytes(type)) {
        // `readFileSync(path).toString()` is lowered as the read of a string.
        if (SHOWING_MEMBERS.has(name) && !(name === 'toString' && ts.isCallExpression(inner(node.expression))
            && calleeName(inner(node.expression)) === 'readFileSync' && reads(inner(node.expression)))) show(node.expression);
        // A Buffer's `slice` is a view of its memory, a Uint8Array's a copy.
        else if (name === 'slice' && written && originOf(node.expression) !== 'other') fail(node.expression, SHOWN);
      } else if (['join', 'toString'].includes(name) && checker.isArrayLikeType(type) && holds(type)) {
        fail(node.expression, SHOWN);
      }
    }
  });
  return edits;
}

const CHANGED = 'process.argv is one array in Node.js, and compiled code makes a new one each time it is read, so a change made here '
  + 'could be missed; copy it first, as in process.argv.slice(2)';

function checkArguments(checker, each, fail) {
  const reads = [];
  each(node => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'argv' && isNodeProcess(node.expression, checker)) reads.push(node);
  });
  if (!reads.length) return;
  const references = symbol => {
    const found = [];
    each(node => {
      if (!ts.isIdentifier(node) || node.parent.name === node && ts.isDeclarationStatement(node.parent)) return;
      let target = checker.getSymbolAtLocation(node);
      if (ts.isShorthandPropertyAssignment(node.parent)) target = checker.getShorthandAssignmentValueSymbol(node.parent);
      if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
      if (target === symbol && symbol.valueDeclaration?.name !== node) found.push(node);
    });
    return found.filter(node => !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent) && !ts.isImportClause(node.parent));
  };
  // Whether what `node` gives is only read, as far as the program shows.
  const readOnly = (node, seen = new Set()) => {
    node = outer(node);
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent)) {
      return parent.expression === node && !ARRAY_MUTATORS.has(parent.name.text) && !assigned(outer(parent));
    }
    if (ts.isElementAccessExpression(parent)) return parent.expression !== node || !assigned(outer(parent));
    if (ts.isSpreadElement(parent) || ts.isTemplateSpan(parent) || ts.isExpressionStatement(parent) || ts.isTypeOfExpression(parent)) return true;
    if (ts.isForOfStatement(parent)) return parent.expression === node;
    if (ts.isBinaryExpression(parent)) {
      return parent.operatorToken.kind === ts.SyntaxKind.InKeyword || parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
      if (!ts.isIdentifier(parent.name)) return true;
      if (seen.has(parent)) return true;
      const symbol = checker.getSymbolAtLocation(parent.name);
      return isConst(parent) && references(symbol).every(use => readOnly(use, seen.add(parent)));
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
      const signature = checker.getResolvedSignature(parent);
      const declaration = signature?.declaration;
      if (!declaration || declaration.getSourceFile().isDeclarationFile) return Boolean(declaration);
      const parameter = declaration.parameters[parent.arguments.indexOf(node)];
      if (!parameter || parameter.dotDotDotToken) return false;
      const type = checker.getTypeAtLocation(parameter);
      if (checker.isArrayType(type) && type.getSymbol()?.name === 'ReadonlyArray') return true;
      if (!declaration.body || !ts.isIdentifier(parameter.name)) return !ts.isIdentifier(parameter.name);
      if (seen.has(parameter)) return true;
      return references(checker.getSymbolAtLocation(parameter.name)).every(use => readOnly(use, seen.add(parameter)));
    }
    return false;
  };
  // Whether the code at `node` runs once: outside loops, in functions called from one place.
  const once = (node, seen = new Set()) => {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isIterationStatement(at, false)) return false;
      if (!ts.isFunctionLike(at)) continue;
      if (seen.has(at)) return false;
      const name = ts.isFunctionDeclaration(at) ? at.name : ts.isVariableDeclaration(at.parent) && isConst(at.parent) ? at.parent.name : undefined;
      if (!name || !ts.isIdentifier(name)) return false;
      const uses = references(checker.getSymbolAtLocation(name));
      return !uses.length || uses.length === 1 && ts.isCallExpression(uses[0].parent) && uses[0].parent.expression === uses[0]
        && once(uses[0], seen.add(at));
    }
    return true;
  };
  for (const read of reads) if (!readOnly(read) && !(reads.length === 1 && once(read))) fail(read, CHANGED);
}
