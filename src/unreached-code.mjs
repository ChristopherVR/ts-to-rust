// Functions and methods no run of the program can reach. A program refused for the body of one is
// converted with those bodies replaced by a `throw`, which never runs.
//
// What runs is found from what the entry exports and what the modules do when they load:
//
//   - a module-level function runs once code that runs names it;
//   - a class has objects once code that runs names it as a value (other than in an `instanceof`
//     test or as a base class), or once a class extending it has;
//   - a method, accessor or static member runs once its class has objects (or is named) and code
//     that runs mentions its name, as an identifier or a string (a computed key);
//   - `if (x instanceof C) { ... }` runs once a class `C` has objects, and an `x` can be one.
//
// A caller holds the classes the entry's exports show it, and may call every member of those. A
// module used as an object, or import(), names what this does not see: nothing is left out then.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { originOf } from './js-lane.mjs';

const K = ts.SyntaxKind;
const NEVER = "{ throw new Error('this code does not run'); }";
const isStatic = node => Boolean(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static);
const isMethod = node => (ts.isMethodDeclaration(node) || ts.isAccessor(node)) && ts.isClassDeclaration(node.parent);
const isFunctionValue = node => Boolean(node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)));
// Methods JavaScript calls itself.
const IMPLICIT = new Set(['toString', 'valueOf', 'toJSON', 'then', 'next', 'return', 'throw', 'constructor']);

// The function a module-level declaration makes: a function declaration, or a constant's arrow or
// function expression.
function moduleFunction(node) {
  if (ts.isFunctionDeclaration(node)) return ts.isSourceFile(node.parent) && node.body ? node : undefined;
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !(node.parent.flags & ts.NodeFlags.Const)
    || !ts.isVariableStatement(node.parent.parent) || !ts.isSourceFile(node.parent.parent.parent)) return undefined;
  return isFunctionValue(node.initializer) ? node.initializer : undefined;
}

// The rewritten program, or undefined when `error` is not raised inside code that never runs.
export function withoutUnreachedCode(error, program, entry, host, errorsOf) {
  // (Of module code, what stops it in `init()` too: see `analyzeSource`.)
  const places = [error, error?.inInit].map(failure => /^(.*?):(\d+):(\d+): /u.exec(failure?.message ?? '')).filter(Boolean);
  if (!places.length) return undefined;
  const checker = program.getTypeChecker();
  const modules = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const unreached = unreachedCode(program, checker, modules, program.getSourceFile(entry.fileName));
  if (!unreached?.length) return undefined;
  // Positions of the source as written: a package's typed source reports its JavaScript.
  const written = (source, position) => originOf(source, position)
    ?? { fileName: source.fileName, ...source.getLineAndCharacterOfPosition(position) };
  if (!unreached.some(node => {
    const source = node.getSourceFile();
    const [from, to] = [written(source, node.getStart(source)), written(source, node.end - 1)];
    return places.some(at => {
      const [line, character] = [Number(at[2]) - 1, Number(at[3]) - 1];
      return from.fileName === at[1] && (from.line < line || from.line === line && from.character <= character)
        && (to.line > line || to.line === line && to.character >= character);
    });
  })) return undefined;
  const edits = new Map();
  for (const node of unreached) {
    const source = node.getSourceFile();
    if (!edits.has(source)) edits.set(source, []);
    const code = node.body ?? node;
    edits.get(source).push({ start: code.getStart(source), end: code.end, text: NEVER });
  }
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const source of edits.keys()) if (!evaluated.has(source.fileName)) evaluated.set(source.fileName, source.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

// The functions, members and branches that never run, none inside another; undefined where the
// program uses modules in ways this does not follow.
function unreachedCode(program, checker, modules, entry) {
  const names = new Set();
  const functions = new Map();
  const reached = new Set();
  const objects = new Set();
  const members = [];
  const branches = new Map();
  const pending = [];
  let followed = true;

  const resolved = node => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const classOf = node => resolved(node)?.declarations?.find(ts.isClassDeclaration);
  const baseOf = node => {
    const base = node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0]?.expression;
    return base && classOf(base);
  };
  const run = node => {
    if (node && !reached.has(node)) {
      reached.add(node);
      pending.push(node);
    }
  };
  const make = node => {
    for (let at = node; at && !objects.has(at); at = baseOf(at)) {
      objects.add(at);
      // What making an object runs.
      for (const member of at.members) if (!isMethod(member) && !isStatic(member)) run(member);
    }
  };
  // Whether objects of `node` are objects of `base`.
  const inherits = (node, base) => {
    for (let at = node; at; at = baseOf(at)) if (at === base) return true;
    return false;
  };

  function scan(node) {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node) || ts.isImportDeclaration(node)
      || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword || ts.isImportEqualsDeclaration(node)) followed = false;
    const made = moduleFunction(node);
    if (made) return;
    if (ts.isIfStatement(node)) {
      const tested = testedClasses(node.expression, checker, classOf);
      if (tested) {
        scan(node.expression);
        branches.set(node.thenStatement, tested);
        if (node.elseStatement) scan(node.elseStatement);
        return;
      }
    }
    if (ts.isClassDeclaration(node)) {
      if (!node.name) make(node);
      for (const clause of node.heritageClauses ?? []) scan(clause);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) scan(member.name);
        if (isMethod(member)) members.push(member);
        else if (isStatic(member) || ts.isClassStaticBlockDeclaration(member)) scan(member);
      }
      return;
    }
    if (ts.isClassExpression(node)) {
      const base = baseOf(node);
      if (base) make(base);
    }
    if (ts.isStringLiteralLike(node) || ts.isPrivateIdentifier(node)) names.add(node.text);
    if (ts.isIdentifier(node)) {
      names.add(node.text);
      const { parent } = node;
      const symbol = resolved(node);
      if (symbol?.flags & ts.SymbolFlags.ValueModule && !(ts.isPropertyAccessExpression(parent) && parent.expression === node)) followed = false;
      for (const declaration of symbol?.declarations ?? []) {
        if (functions.has(declaration)) run(functions.get(declaration));
        if (!ts.isClassDeclaration(declaration)) continue;
        const test = ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.right === node;
        const base = ts.isExpressionWithTypeArguments(parent) && ts.isClassDeclaration(parent.parent.parent);
        if (!test && !base) make(declaration);
      }
    }
    ts.forEachChild(node, scan);
  }

  for (const module of modules) {
    (function visit(node) {
      // Keys a caller may pass (`key: 'a' | 'b'`).
      if (ts.isLiteralTypeNode(node) && ts.isStringLiteralLike(node.literal)) names.add(node.literal.text);
      const made = moduleFunction(node);
      if (made) functions.set(node, made);
      ts.forEachChild(node, visit);
    })(module);
  }
  const shown = exportedClasses(program, checker, entry);
  shown.forEach(make);
  const symbol = checker.getSymbolAtLocation(entry);
  for (const item of symbol ? checker.getExportsOfModule(symbol) : []) {
    const target = item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
    for (const declaration of target.declarations ?? []) {
      run(functions.get(declaration));
      if (ts.isClassDeclaration(declaration)) make(declaration);
      if (ts.isSourceFile(declaration)) followed = false;
    }
  }
  modules.forEach(module => ts.forEachChild(module, scan));
  for (let changed = true; changed && followed;) {
    changed = false;
    while (pending.length) {
      changed = true;
      ts.forEachChild(pending.pop(), scan);
    }
    for (const member of members) {
      if (reached.has(member) || !member.body || !objects.has(member.parent)) continue;
      const name = ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name) || ts.isStringLiteralLike(member.name) ? member.name.text : undefined;
      if (name === undefined || shown.has(member.parent) || IMPLICIT.has(name) || names.has(name)) run(member);
    }
    for (const [branch, tested] of branches) {
      if (!reached.has(branch) && tested.some(({ tested, held }) => [...objects].some(made => inherits(made, tested)
        && held.some(declaration => inherits(made, declaration))))) {
        reached.add(branch);
        changed = true;
        scan(branch);
      }
    }
  }
  if (!followed) return undefined;
  const all = [...functions.values(), ...members.filter(member => member.body), ...branches.keys()].filter(node => !reached.has(node));
  const outer = new Set(all);
  return all.filter(node => !ts.findAncestor(node.parent, above => outer.has(above)));
}

// The classes a condition tests a name for, with those the name's type declares: the condition
// holds only for an object of both. Undefined for other conditions, which may hold for anything.
function testedClasses(node, checker, classOf) {
  if (ts.isParenthesizedExpression(node)) return testedClasses(node.expression, checker, classOf);
  if (!ts.isBinaryExpression(node)) return undefined;
  const kind = node.operatorToken.kind;
  if (kind === K.BarBarToken) {
    const [left, right] = [node.left, node.right].map(part => testedClasses(part, checker, classOf));
    return left && right && [...left, ...right];
  }
  if (kind === K.AmpersandAmpersandToken) return testedClasses(node.left, checker, classOf) ?? testedClasses(node.right, checker, classOf);
  if (kind !== K.InstanceOfKeyword || !ts.isIdentifier(node.left) || !ts.isIdentifier(node.right)) return undefined;
  const tested = classOf(node.right);
  if (!tested || tested.members.some(item => item.name && ts.isComputedPropertyName(item.name))) return undefined;
  const symbol = checker.getSymbolAtLocation(node.left);
  const type = symbol && checker.getTypeOfSymbol(symbol);
  const parts = !type ? [] : (type.isUnion() ? type.types : [type]).filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  const held = parts.map(part => part.symbol?.declarations?.find(ts.isClassDeclaration));
  // (Any other type may hold an object of the class.)
  return [{ tested, held: parts.length && held.every(Boolean) ? held : [tested] }];
}

// The types of one declaration that are looked into as they are (see `exportedClasses`).
const INSTANTIATIONS = 100;

// The classes whose instances (or which themselves) a caller of the entry's exports can hold.
function exportedClasses(program, checker, entry) {
  const found = new Set();
  const seen = new Set();
  // Types still to look into, and how many of each declaration's have been. (A generic type can
  // lead to ever larger ones of itself, `map(): List<List<T>>`: what its later ones hold, the
  // declaration's own type and their type arguments show.)
  const pending = [];
  const made = new Map();
  const visit = type => {
    if (!type || seen.has(type)) return;
    seen.add(type);
    pending.push(type);
  };
  const look = type => {
    if (type.isUnionOrIntersection()) return type.types.forEach(visit);
    if (type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(visit);
    type.aliasTypeArguments?.forEach(visit);
    const declarations = type.symbol?.declarations ?? [];
    for (const declaration of declarations) if (ts.isClassLike(declaration)) found.add(declaration);
    if (declarations.some(declaration => program.isSourceFileDefaultLibrary(declaration.getSourceFile()))) return undefined;
    if (type.symbol) {
      const count = made.get(type.symbol) ?? 0;
      made.set(type.symbol, count + 1);
      if (count >= INSTANTIATIONS) return type.target && visit(type.target);
    }
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      for (const parameter of signature.getParameters()) visit(checker.getTypeOfSymbol(parameter));
      visit(checker.getReturnTypeOfSignature(signature));
    }
    for (const property of checker.getPropertiesOfType(type)) visit(checker.getTypeOfSymbol(property));
    for (const base of type.isClassOrInterface() ? checker.getBaseTypes(type) : []) visit(base);
    for (const info of checker.getIndexInfosOfType(type)) visit(info.type);
    return undefined;
  };
  const symbol = checker.getSymbolAtLocation(entry);
  for (const item of symbol ? checker.getExportsOfModule(symbol) : []) {
    const target = item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
    visit(target.flags & ts.SymbolFlags.Value ? checker.getTypeOfSymbol(target) : undefined);
    if (target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) visit(checker.getDeclaredTypeOfSymbol(target));
  }
  while (pending.length) look(pending.pop());
  return found;
}
