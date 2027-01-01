// Arrays and dictionaries a compiled JavaScript package shares (`zip.files`) reach the program as
// handles: objects of a generated class whose field `items` holds the collection (see "Shared
// collections" in docs/modules/javascript-packages.md). The program is written for the collection
// itself, so each use of one reads through the handle, and a handle never goes where the program
// would see an object instead of its collection.
import ts from 'typescript';
import { SELECTED } from './js-lane.mjs';
import { apart, rememberedModules } from './lib-cache.mjs';

const K = ts.SyntaxKind;

const position = (node, source) => {
  const { line, character } = source.getLineAndCharacterOfPosition(node);
  return `${source.fileName}:${line + 1}:${character + 1}`;
};

// The expression `node` is, without the parentheses and assertions around it.
function outer(node) {
  while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) || ts.isSatisfiesExpression(node.parent)) node = node.parent;
  return node;
}

// Where in the program as written the text before `end` of a rewritten module ends.
function originalEnd(file, end) {
  if (!file) return end;
  const at = end - 1;
  const index = file.map.findLastIndex(part => part.at <= at);
  const part = file.map[index];
  return part.mapped ? part.origin + at - part.at + 1 : part.origin;
}

// `lowered.wrappers`: the handle classes, by module and name. `made`: source file -> the ends of
// the expressions already read through their handle, which this adds to. Returns whether it added
// any; once it adds none, `refused` receives a message for each handle that leaks. Only the `files` whose
// types may be others than when they were last read need to be given: `leaks` keeps, by module, the
// messages for the rest.
export function readPackageCollections(program, { files, sourceOf, consumerOf, lowered, made, leaks, refused }) {
  if (!lowered.wrappers?.size) return false;
  const checker = apart(program).getTypeChecker();
  const isHandle = type => {
    const declaration = type?.symbol?.valueDeclaration;
    return Boolean(declaration && ts.isClassDeclaration(declaration) && lowered.wrappers.get(declaration.getSourceFile().fileName.replaceAll('\\', '/'))?.has(type.symbol.name));
  };
  const empty = type => Boolean(type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  // Whether `node` holds a handle (or nothing), and whether it may also hold something else.
  const handleAt = node => {
    const type = checker.getTypeAtLocation(node);
    const members = (type.isUnion() ? type.types : [type]).filter(member => !empty(member));
    const handles = members.filter(isHandle);
    return handles.length ? { mixed: handles.length < members.length } : undefined;
  };
  const library = declaration => {
    const source = declaration?.getSourceFile();
    return Boolean(source?.isDeclarationFile);
  };
  let changed = false;
  // What a module reads was found in another program that gives its code the same types, and where the same
  // reads were made before.
  const kept = rememberedModules(program)?.('collections');
  const handles = kept && JSON.stringify([...lowered.wrappers].map(([module, names]) => [module, [...names]]));

  function visitFile(file) {
    const original = sourceOf(file);
    const consumer = consumerOf(file);
    if (!original) return;
    const own = made.get(original) ?? new Set();
    const given = kept && JSON.stringify([handles, [...own], consumer?.map]);
    const known = kept?.get(file);
    const same = known?.given === given;
    const problems = kept && same ? known.problems : [];
    leaks.set(original, problems);
    const added = [];
    const readTo = end => {
      if (own.has(end)) return;
      own.add(end);
      added.push(end);
      made.set(original, own);
      changed = true;
    };
    if (kept && same) {
      known.added.forEach(readTo);
      return;
    }
    const read = node => readTo(originalEnd(consumer, node.end));
    const leak = (node, why) => {
      const end = originalEnd(consumer, node.end);
      if (!own.has(end)) problems.push(`${position(Math.max(0, end - (node.end - node.getStart(file))), original)}: an array or dictionary a compiled package shares ${why}; `
        + 'copy it first ([...list] or { ...dictionary })');
    };
    (function visit(node) {
      ts.forEachChild(node, visit);
      if (!ts.isExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return;
      // (An identifier that names something is not a value.)
      if (ts.isIdentifier(node) && !readsValue(node)) return;
      const handle = handleAt(node);
      if (!handle) return;
      const whole = outer(node);
      const parent = whole.parent;
      const take = () => handle.mixed ? leak(whole, 'cannot be read where the value may also be something else') : read(whole);
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === whole) {
        // (The read this pass made: `zip.files.items`.)
        if (!own.has(originalEnd(consumer, whole.end))) take();
        return;
      }
      if (ts.isElementAccessExpression(parent)) return void take();
      if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.expression === whole || ts.isSpreadElement(parent)
          || ts.isSpreadAssignment(parent) || ts.isTemplateSpan(parent) || ts.isYieldExpression(parent) && parent.asteriskToken) return void take();
      if (ts.isVariableDeclaration(parent) && parent.initializer === whole && !ts.isIdentifier(parent.name)) return void take();
      if (ts.isBinaryExpression(parent)) {
        const operator = parent.operatorToken.kind;
        if (operator === K.InKeyword && parent.right === whole || operator === K.InstanceOfKeyword && parent.left === whole
            || operator === K.PlusToken || operator === K.PlusEqualsToken) return void take();
        if (operator >= K.FirstAssignment && operator <= K.LastAssignment && parent.right === whole
            && !handleAt(parent.left)) return void leak(whole, 'cannot be kept as a value of another type');
      }
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(whole)) {
        const declaration = checker.getResolvedSignature(parent)?.declaration;
        // `Object.keys(zip.files)`, `new Set(list)`: a built-in reads the collection. One that only
        // keeps the value (`list.push(zip.files)`, `new Map([[k, files]])`) keeps the handle.
        if (library(declaration)) {
          const index = parent.arguments.indexOf(whole);
          const parameter = declaration.parameters[Math.min(index, declaration.parameters.length - 1)];
          const type = parameter?.type;
          const keeps = type && (ts.isTypeReferenceNode(type) && !type.typeArguments || ts.isArrayTypeNode(type) && parameter.dotDotDotToken)
            && isHandle(checker.getNonNullableType(checker.getContextualType(whole) ?? checker.getAnyType()));
          if (!keeps) take();
          return;
        }
      }
      // (The kind of value the declarations give what a callback gets, tested where it is read.)
      if (ts.isAsExpression(parent) && handle.mixed && file.text.slice(parent.expression.end, parent.type.getStart(file)).includes(SELECTED)) return;
      const expected = checker.getContextualType(whole);
      if (expected && !(expected.isUnion() ? expected.types : [expected]).some(isHandle)) {
        leak(whole, `cannot be used as ${checker.typeToString(expected)}`);
      }
    })(file);
    kept?.set(file, { given, added, problems });
  }

  function readsValue(node) {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
    if (ts.isQualifiedName(parent) || ts.isTypeNode(parent) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) return false;
    if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent)
        || ts.isEnumMember(parent)) return parent.initializer === node;
    if (ts.isBindingElement(parent)) return parent.initializer === node;
    if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === K.EqualsToken) return false;
    return !(parent.name === node && !ts.isShorthandPropertyAssignment(parent));
  }

  for (const file of files) visitFile(file);
  if (!changed) refused.push(...[...leaks.values()].flat());
  return changed;
}

// The edits reading each collection through its handle.
export const collectionEdits = ends => [...ends].map(end => ({ start: end, end, text: '.items', order: 1 }));
