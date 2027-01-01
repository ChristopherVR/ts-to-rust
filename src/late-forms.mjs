// Forms of everyday-forms' kind (src/everyday-forms.mjs) for values a closure or a call has before
// the program gives them their own:
//
//   const stop = () => sub.n;           let late: Sub | undefined;
//   const sub: Sub = { n: 1 };          const stop = () => late!.n;
//                                       late = { n: 1 }; const sub: Sub = late;
//
//   const off = on(() => off());        const late: { value?: () => void } = {};
//                                       const off = on(() => late.value!()); late.value = off;
//
//   signal<T>(undefined as T)           signal<T>(undefined), where the function takes
//   function signal<T>(initial: T)      (initial: T | undefined) and reads it as `initial!`
//
//   function ro<T>(s: Signal<T>): { readonly value: T } { return s; }
//                                       function ro<T>(s: Signal<T>): Signal<T> { return s; }
//
//   const NONE = {};                    const NONE: Record<string, Style> = {};
//   cache.get(sheet ? sheet.styles : NONE)
//
//   const out = []; out.push(name);     const out: string[] = []; out.push(name);
//   let best; best = name;              let best: string | undefined; best = name;
//
// JavaScript throws a ReferenceError where a `const` is read that has no value yet, which stops
// the compiled program (`!`); in one that catches errors the read is `late ?? early('sub')`, a
// function that throws the same. JavaScript goes on with the `undefined` of the second form,
// where the compiled program stops.
import ts from 'typescript';
import { rewriteEverydayForms, importedFrom } from './everyday-forms.mjs';
import { nodesNamed } from './node-index.mjs';
import { calledDefaults, emptyArms, emptyIterables, mappedObjects, pickedClasses } from './written-types.mjs';

const K = ts.SyntaxKind;
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const outermost = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};
const isFunctionValue = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

// Before object literals are written as classes (src/literal-classes.mjs), which follow the types.
export const rewriteAssertedForms = (program, entry, host, errorsOf) =>
  rewriteEverydayForms(program, entry, host, errorsOf, [evolvedTypes, assertedUndefined, returnedInterfaces, emptyPlaceholders,
    pickedClasses, mappedObjects, emptyArms, emptyIterables, calledDefaults]);
// Of a program refused as written.
export const rewriteLateLocals = (program, entry, host, errorsOf) => rewriteEverydayForms(program, entry, host, errorsOf, [lateLocals]);
// An object whose own closures mention it (`const drawing = { parse: node => parseWith(node, drawing) }`)
// is refused as written wherever it is, so a program is not lowered once to find that out.
export const rewriteSelfReferences = (program, entry, host, errorsOf) => rewriteEverydayForms(program, entry, host, errorsOf, [selfReferences]);
const selfReferences = (node, list, context) => lateLocals(node, list, context, true);

const fresh = (file, name) => {
  while (file.identifiers?.has(name)) name += '_';
  return name;
};
// A local or module variable written without a type, whose type TypeScript takes from what the
// program gives it later (`const out = []`, `let best`, `let match = null`): the type is written.
function evolvedTypes(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || node.type || node.exclamationToken || !ts.isIdentifier(node.name)
      || !ts.isVariableDeclarationList(node.parent) || ts.isForInStatement(node.parent.parent) || ts.isForOfStatement(node.parent.parent)) return;
  const init = node.initializer && strip(node.initializer);
  const isEmpty = value => ts.isArrayLiteralExpression(value) && !value.elements.length;
  const isList = Boolean(init && isEmpty(init));
  if (init && !isList && init.kind !== K.NullKeyword && !(ts.isIdentifier(init) && init.text === 'undefined')) return;
  const file = node.getSourceFile();
  if (ts.isSourceFileJS(file)) return;
  const symbol = checker.getSymbolAtLocation(node.name);
  const itemOf = type => checker.isArrayType(type) ? checker.getTypeArguments(type)[0] : undefined;
  const isAny = type => Boolean(type && type.flags & ts.TypeFlags.Any);
  const own = checker.getTypeAtLocation(node.name);
  if (!symbol || !isAny(isList ? itemOf(own) : own)) return;
  // What is read of it, as TypeScript sees it there, and what it is given.
  const read = [], given = [];
  const give = value => given.push(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(value)));
  for (const use of nodesNamed(file, [node.name.text])) {
    if (use === node.name || !ts.isIdentifier(use) || checker.getSymbolAtLocation(use) !== symbol) continue;
    const at = outermost(use), parent = at.parent;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === at) {
      if (!isList) give(parent.right);
      else if (!isEmpty(strip(parent.right))) return;
      continue;
    }
    if (isList) {
      const access = parent.parent;
      if (ts.isPropertyAccessExpression(parent) && ['push', 'unshift'].includes(parent.name.text) && ts.isCallExpression(access) && access.expression === parent) {
        for (const value of access.arguments) {
          if (!ts.isSpreadElement(value)) give(value);
          else if (itemOf(checker.getTypeAtLocation(value.expression))) given.push(itemOf(checker.getTypeAtLocation(value.expression)));
          else return;
        }
        continue;
      }
      if (ts.isElementAccessExpression(parent) && parent.expression === at && ts.isBinaryExpression(access)
          && access.operatorToken.kind === K.EqualsToken && access.left === parent) {
        give(access.right);
        continue;
      }
    }
    const type = checker.getTypeAtLocation(use);
    const held = isList ? itemOf(type) : type;
    // (`out.length = 0` and the like say nothing of the elements.)
    if (isList && (!held || isAny(held))) {
      if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length') continue;
      if (!held) return;
    }
    read.push(held);
  }
  const types = read.filter(type => !(type.flags & ts.TypeFlags.Never));
  for (const type of given) if (!types.some(known => checker.isTypeAssignableTo(type, known))) types.push(type);
  if (!types.length || !isList && types.some(isAny)) return;
  if (init && !isList) types.push(checker.getTypeAtLocation(init));
  const names = new Set();
  for (const type of types) {
    for (const part of type.isUnion() && !(type.flags & ts.TypeFlags.EnumLiteral) && !type.aliasSymbol
      && type.types.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))
      ? [checker.getNonNullableType(type), ...type.types.filter(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))] : [type]) {
      names.add(checker.typeToString(part, node, FORMAT | ts.TypeFormatFlags.InTypeAlias));
    }
  }
  names.delete('never');
  // (Of `undefined` and `null`, those TypeScript widens to `any`.)
  const text = importedFrom(file, [...names].map(name => names.size > 1 && /=>/u.test(name) ? `(${name})` : name).join(' | '));
  if (!text || ['undefined', 'null'].includes(text)) return;
  list.push({ start: node.name.end, end: node.name.end, text: `: ${isList ? `(${text})[]` : text}` });
}

// A module constant that stands for a missing dictionary, an empty object of no type of its own:
// it is one of those it is chosen beside (the choice would have the type `{}`).
function emptyPlaceholders(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || node.type || !ts.isIdentifier(node.name) || !node.initializer || !ts.isVariableStatement(node.parent.parent)
      || !ts.isSourceFile(node.parent.parent.parent) || !(node.parent.flags & ts.NodeFlags.Const) || node.parent.parent.modifiers?.length) return;
  const init = strip(node.initializer);
  if (!ts.isObjectLiteralExpression(init) || init.properties.length) return;
  const symbol = checker.getSymbolAtLocation(node.name);
  const types = new Map();
  const beside = use => {
    const at = outermost(use);
    const { parent } = at;
    if (ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind)) return true;
    const other = ts.isConditionalExpression(parent) && parent.condition !== at ? (parent.whenTrue === at ? parent.whenFalse : parent.whenTrue)
      : ts.isBinaryExpression(parent) && parent.right === at && parent.operatorToken.kind === K.QuestionQuestionToken ? parent.left : undefined;
    const type = other && checker.getNonNullableType(checker.getTypeAtLocation(other));
    if (!type || type.isUnion() || !type.getStringIndexType() || type.getProperties().length) return false;
    types.set(checker.typeToString(type, node, FORMAT), type);
    return true;
  };
  let all = true;
  (function visit(child) {
    if (ts.isIdentifier(child) && child !== node.name && child.text === node.name.text && read(checker, child) === symbol) all &&= beside(child);
    if (all) ts.forEachChild(child, visit);
  })(node.getSourceFile());
  if (all && types.size === 1) list.push({ start: node.name.end, end: node.name.end, text: ': ' + [...types.keys()][0] });
}

// The symbol an identifier reads, the one of the local for `{ name }`.
const read = (checker, node) => ts.isShorthandPropertyAssignment(node.parent)
  ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);

// A `const` of a function that closures made before it has its value mention (including mutually
// recursive `const` arrow functions).
function lateLocals(node, list, { checker, catches }, itself = false) {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
  const init = strip(node.initializer);
  const fnInit = isFunctionValue(init);
  if (itself && !ts.isObjectLiteralExpression(init)) return;
  if (fnInit && init.typeParameters?.length) return;
  const statement = node.parent.parent;
  if (!ts.isVariableStatement(statement) || !(node.parent.flags & ts.NodeFlags.Const) || node.parent.declarations.length !== 1
      || !ts.isBlock(statement.parent)) return;
  const block = statement.parent, file = node.getSourceFile();
  const symbol = checker.getSymbolAtLocation(node.name);
  const early = [];
  let broken = false;
  const limit = fnInit ? node.pos : node.end;
  (function visit(at, inside) {
    if (at.pos >= limit) return;
    if (ts.isIdentifier(at) && at !== node.name && at.text === node.name.text && read(checker, at) === symbol) {
      // (Read by the code that runs before the declaration, or only named for its type.)
      if (!inside || ts.isTypeQueryNode(at.parent) || ts.isExportSpecifier(at.parent)) broken = true;
      early.push(at);
    }
    ts.forEachChild(at, child => visit(child, inside || ts.isFunctionLike(at) || ts.isPropertyDeclaration(at)));
  })(block, false);
  if (broken || !early.length || itself && !early.some(use => use.pos >= init.pos)) return;
  const held = checker.getTypeAtLocation(node.name);
  // (A constant that may hold `undefined` is kept in an object, whose absence says it has no value yet.)
  const empty = Boolean(held.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) || (held.isUnion() ? held.types : [held])
    .some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void));
  const type = node.type ? node.type.getText(file)
    : checker.typeToString(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(node.name)), node, FORMAT);
  const name = fresh(file, `__tsr_late_${node.name.text}`);
  const start = block.getStart(file) + 1;
  // (A function is held in an object, whose field may lack it: a local cannot.)
  const callable = (held.isUnion() ? held.types : [held]).some(part => part.getCallSignatures().length);
  const end = file.text[statement.end - 1] === ';' ? '' : ';';
  if (empty) {
    list.push({ start, end: start, text: ` let ${name}: { readonly value: ${type} } | undefined;` },
      { start: statement.end, end: statement.end, text: `${end} ${name} = { value: ${node.name.text} };` });
  } else if (callable) {
    list.push({ start, end: start, text: ` const ${name}: { value?: ${type} } = {};` },
      { start: statement.end, end: statement.end, text: `${end} ${name}.value = ${node.name.text};` });
  } else {
    list.push({ start, end: start, text: ` let ${name}: (${type}) | undefined;` },
      { start: statement.getStart(file), end: node.initializer.getStart(file), text: `${name} = ` },
      { start: statement.end, end: statement.end, text: `${end} const ${node.name.text}: ${type} = ${name};` });
  }
  // (One function for each constant: a declaration no other rewrite has to know.)
  const thrown = catches() && fresh(file, `__tsr_early_${node.name.text}${node.getStart(file)}`);
  if (thrown) {
    list.push({ start: file.end, end: file.end, text: `\nfunction ${thrown}(): never { throw new ReferenceError(`
      + `"Cannot access '${node.name.text}' before initialization"); }` });
  }
  for (const use of early) {
    const early = callable && !empty ? `${name}.value` : name;
    const value = (thrown ? `(${early} ?? ${thrown}())` : `${early}!`) + (empty ? '.value' : '');
    const text = ts.isShorthandPropertyAssignment(use.parent) ? `${use.text}: ${value}` : value;
    list.push({ start: use.getStart(file), end: use.end, text });
  }
}

// `undefined as T` given to a parameter typed `T` of a function of the program: the parameter
// may be `undefined`, and so may the locals that start with it.
function assertedUndefined(file, list, { checker }) {
  if (!ts.isSourceFile(file) || !/\bundefined\s+as\b/u.test(file.text)) return;
  const symbol = checker.getSymbolAtLocation(file);
  // (What a module exports keeps its type.)
  const exported = new Set((symbol ? checker.getExportsOfModule(symbol) : []).flatMap(item => (item.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(item) : item).declarations ?? []));
  const taken = new Map();
  (function visit(node) {
    if (ts.isCallExpression(node)) for (const [index, argument] of node.arguments.entries()) {
      let value = strip(argument);
      if (!ts.isAsExpression(value)) continue;
      const type = checker.getTypeAtLocation(value);
      while (ts.isAsExpression(value)) value = strip(value.expression);
      if (!ts.isIdentifier(value) || value.text !== 'undefined' || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Undefined)
          || type.isUnion() && type.types.some(part => part.flags & ts.TypeFlags.Undefined)) continue;
      const fn = checker.getResolvedSignature(node)?.declaration;
      const parameter = fn?.parameters[index];
      if (!fn?.body || fn.getSourceFile() !== file || exported.has(fn) || exported.has(fn.parent) || node.arguments.some(ts.isSpreadElement)
          || !parameter?.type || !ts.isIdentifier(parameter.name) || parameter.initializer || parameter.questionToken || parameter.dotDotDotToken) continue;
      if (!taken.has(parameter)) taken.set(parameter, maybeUndefined(checker, fn, parameter, file));
      if (taken.get(parameter)) list.push({ start: argument.getStart(file), end: argument.end, text: 'undefined' });
    }
    ts.forEachChild(node, visit);
  })(file);
  for (const edits of taken.values()) list.push(...edits ?? []);
}

function maybeUndefined(checker, fn, parameter, file) {
  const holders = new Set([checker.getSymbolAtLocation(parameter.name)]);
  const edits = [{ start: parameter.type.getStart(file), end: parameter.type.end, text: `(${parameter.type.getText(file)}) | undefined` }];
  const reads = [];
  // Locals without a type of their own that start with the value take its type.
  let broken = false;
  (function visit(node) {
    if (ts.isIdentifier(node) && node !== parameter.name && holders.has(read(checker, node)) && !(ts.isVariableDeclaration(node.parent)
        && node.parent.name === node)) {
      const at = outermost(node), parent = at.parent;
      if (ts.isVariableDeclaration(parent) && parent.initializer === at && ts.isIdentifier(parent.name) && !parent.type) {
        holders.add(checker.getSymbolAtLocation(parent.name));
        return;
      }
      if (ts.isShorthandPropertyAssignment(parent)) broken = true;
      const operator = ts.isBinaryExpression(parent) && parent.operatorToken.kind;
      const tested = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(operator)
        || parent.left === at && [K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken].includes(operator)
        || ts.isTypeOfExpression(parent) || ts.isCallExpression(parent) && parent.expression.getText(file) === 'Object.is';
      if (!tested) reads.push(node);
      return;
    }
    ts.forEachChild(node, visit);
  })(fn.body);
  if (broken) return undefined;
  return [...edits, ...reads.map(node => ({ start: node.end, end: node.end, text: '!' }))];
}

// A generic function whose result is typed as less than the object it returns, one with accessors
// maybe: typed as that object is.
function returnedInterfaces(node, list, { checker }) {
  if (!(ts.isFunctionDeclaration(node) || isFunctionValue(node)) || !node.typeParameters?.length || !node.type || !node.body
      || node.asteriskToken || node.modifiers?.some(modifier => [K.AsyncKeyword, K.ExportKeyword].includes(modifier.kind))
      || !(ts.isTypeLiteralNode(node.type) || ts.isTypeReferenceNode(node.type))) return;
  const file = node.getSourceFile();
  if (!/\b[gs]et\s+[\w$'"[]/u.test(file.text)) return;
  const returned = [];
  if (!ts.isBlock(node.body)) returned.push(node.body);
  else (function visit(at) {
    if (ts.isReturnStatement(at)) returned.push(at.expression);
    else if (!ts.isFunctionLike(at)) ts.forEachChild(at, visit);
  })(node.body);
  if (!returned.length || !returned.every(Boolean) || returned.some(value => ts.isObjectLiteralExpression(strip(value)))) return;
  const [type, ...others] = returned.map(value => checker.getTypeAtLocation(value));
  const declared = checker.getTypeFromTypeNode(node.type);
  if (others.some(other => other !== type) || type === declared || declared.isUnion()) return;
  // (An interface of the program, naming its type arguments.)
  const [declaration] = type.symbol?.declarations ?? [];
  if (!declaration || !ts.isInterfaceDeclaration(declaration) || !declaration.typeParameters
      || declaration.getSourceFile().isDeclarationFile) return;
  list.push({ start: node.type.getStart(file), end: node.type.end, text: checker.typeToString(type, node, FORMAT) });
}
