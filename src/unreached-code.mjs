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
//   - any member of a class with objects may run where its objects are used in ways that do not name
//     it: by a key made when the program runs, through `Reflect`, `Object.assign` and the like, or by
//     code outside the program (a class of a library it extends, a function of a library or of a
//     compiled package given one);
//   - a class with a decorator runs whole;
//   - `if (x instanceof C) { ... }` runs once a class `C` has objects, and an `x` can be one;
//   - code that runs `import('./module.js')`, or uses a module as an object, may use everything that
//     module exports.
//
// A caller holds the classes the entry's exports show it, and may call every member of those.
// An import() of a path computed when the program runs names what this does not see: nothing is left
// out then.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { isCompiledPackageFile } from './js-lane.mjs';

const K = ts.SyntaxKind;
const NEVER = "{ throw new Error('this code does not run'); }";
const isStatic = node => Boolean(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static);
const isMethod = node => (ts.isMethodDeclaration(node) || ts.isAccessor(node)) && ts.isClassDeclaration(node.parent);
const isFunctionValue = node => Boolean(node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)));
// Members JavaScript uses itself.
const IMPLICIT = new Set(['toString', 'valueOf', 'toJSON', 'then', 'next', 'return', 'throw', 'constructor', 'name', 'message', 'stack', 'cause', 'length']);
// Names that lead to members no code names.
const INDIRECT = new Set(['Reflect', 'Proxy', 'assign', 'defineProperty', 'defineProperties', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors',
  'getPrototypeOf', 'setPrototypeOf', '__proto__', '__lookupGetter__', '__lookupSetter__', 'eval', 'Function']);

// The function a module-level declaration makes: a function declaration, or a constant's arrow or
// function expression.
function moduleFunction(node) {
  if (ts.isFunctionDeclaration(node)) return ts.isSourceFile(node.parent) && node.body ? node : undefined;
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !(node.parent.flags & ts.NodeFlags.Const)
    || !ts.isVariableStatement(node.parent.parent) || !ts.isSourceFile(node.parent.parent.parent)) return undefined;
  return isFunctionValue(node.initializer) ? node.initializer : undefined;
}

// The program without the code that never runs, or undefined where all of it may.
export function withoutUnreachedCode(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const loaded = projectModules(program, checker, program.getSourceFile(entry.fileName));
  // (Files the program has for their types alone never run, and have to fit what is left.)
  const files = [...new Set([...loaded, ...program.getSourceFiles().filter(file => !file.isDeclarationFile
    && !isCompiledPackageFile(file) && !program.isSourceFileDefaultLibrary(file) && !program.isSourceFileFromExternalLibrary(file))])];
  const found = unreachedCode(program, checker, [...loaded], files, program.getSourceFile(entry.fileName));
  if (!found?.unreached.length) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const certain of [false, true]) {
    const edits = new Map();
    for (const edit of editsOf(found, files, checker, certain)) {
      if (!edits.has(edit.source)) edits.set(edit.source, []);
      edits.get(edit.source).push(edit);
      if (!evaluated.has(edit.source.fileName)) evaluated.set(edit.source.fileName, edit.source.text);
    }
    const next = edits.size ? rebuild(program, host, edits, evaluated) : undefined;
    if (next && !errorsOf(next).length) return next;
  }
  return undefined;
}

// What is written in place of each function, member and branch that never runs. Nothing that runs
// needs the parameter types of a function nothing calls, so those go with its body, unless code that
// stays names it: types do (`ReturnType<typeof f>`), and module code of a file that never loads. Its
// body stays too where its type comes from that. `certain` keeps every type as it is.
function editsOf({ unreached, functions }, files, checker, certain) {
  const EMPTY = 0, TYPED = 1, WHOLE = 2;
  const kept = new Map(unreached.map(node => [node, EMPTY]));
  const pending = [...files];
  const typed = node => Boolean(node.type || ts.isVariableDeclaration(node.parent) && node.parent.type);
  const keep = code => {
    if (!kept.has(code) || kept.get(code) !== EMPTY) return;
    const whole = !typed(code);
    kept.set(code, whole ? WHOLE : TYPED);
    pending.push(...whole ? [code.body] : [], ...code.parameters, ...[code.type].filter(Boolean));
  };
  const keepAll = module => {
    for (const item of checker.getExportsOfModule(module)) keepSymbol(item);
  };
  const keepSymbol = symbol => {
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    for (const declaration of target?.declarations ?? []) keep(functions.get(declaration));
    return target;
  };
  for (const node of unreached) if (certain || !nameOf(node) || overloaded(nameOf(node), checker)) {
    if (nameOf(node)) keep(node);
    else kept.set(node, certain && ts.isFunctionLike(node) && !node.type && !ts.isSetAccessor(node) ? WHOLE : TYPED);
  }
  const visit = node => {
    const plan = kept.get(node);
    if (plan === EMPTY) return;
    if (plan === TYPED) {
      // (The names in the signature of a function are visited when it is kept.)
      if (!nameOf(node) && ts.isFunctionLike(node)) ts.forEachChild(node, child => child === node.body ? undefined : visit(child));
      return;
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isVariableDeclaration(node) && kept.get(node.initializer) === EMPTY) return;
    if (ts.isIdentifier(node) && !(node === node.parent.name && (ts.isFunctionDeclaration(node.parent) || ts.isVariableDeclaration(node.parent)))) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      const target = keepSymbol(symbol);
      if (target && target.flags & ts.SymbolFlags.ValueModule && target.declarations?.length
        && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) keepAll(target);
    } else if (ts.isShorthandPropertyAssignment(node)) keepSymbol(checker.getShorthandAssignmentValueSymbol(node));
    const path = ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword ? node.arguments[0]
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
    const module = path && checker.getSymbolAtLocation(path);
    if (module && module.flags & ts.SymbolFlags.ValueModule) keepAll(module);
    ts.forEachChild(node, visit);
  };
  while (pending.length) visit(pending.pop());
  return [...kept].filter(([, plan]) => plan !== WHOLE).map(([node, plan]) => ({ source: node.getSourceFile(),
    ...plan === EMPTY && emptied(node) || withoutBody(node) }));
}

// The declaration that names a function, or undefined for a member or a branch.
const nameOf = node => ts.isFunctionDeclaration(node) ? node
  : isFunctionValue(node) && ts.isVariableDeclaration(node.parent) ? node.parent : undefined;
const overloaded = (named, checker) => named.name && checker.getSymbolAtLocation(named.name)?.declarations?.length !== 1;

const withoutBody = node => {
  const code = node.body ?? node;
  return { start: code.getStart(node.getSourceFile()), end: code.end, text: NEVER };
};

// Whether a module's statement does or exports something when it runs, other than as a function no
// `export` is written on.
function hasRunningCode(statement) {
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement)
      || ts.isExportDeclaration(statement) || ts.isEmptyStatement(statement)) return false;
  if (statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) return true;
  return !(ts.isFunctionDeclaration(statement)
    || ts.isVariableStatement(statement) && statement.declarationList.declarations.every(item => moduleFunction(item)));
}

// A function of no parameters in place of `node`; undefined for a generator or a function without a name.
function emptied(node) {
  const named = nameOf(node);
  if (!named?.name || node.asteriskToken) return undefined;
  const source = node.getSourceFile(), statement = named === node ? node : named.parent.parent;
  // (One that no export names is left out. Where nothing but types would be left it stays, for the
  // module to be refused as one that exports nothing: its `export` may have been forgotten.)
  if (ts.isSourceFile(statement.parent) && source.statements.some(hasRunningCode) && !statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)
      && (named === node || named.parent.declarations.length === 1)
      && !source.statements.some(other => ts.isExportDeclaration(other) && !other.moduleSpecifier && other.exportClause && ts.isNamedExports(other.exportClause)
        && other.exportClause.elements.some(item => (item.propertyName ?? item.name).text === named.name.text))) {
    return { start: statement.getStart(source, true), end: statement.end, text: '' };
  }
  const async = Boolean(node.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword));
  const signature = `(): ${async ? 'Promise<void>' : 'void'} `;
  if (named === node) return { start: node.name.end, end: node.end, text: signature + NEVER };
  return { start: named.name.end, end: node.end, text: ` = ${async ? 'async ' : ''}${signature}=> ${NEVER}` };
}

// The functions, members and branches that never run, none inside another; undefined where the
// program uses modules in ways this does not follow.
function unreachedCode(program, checker, modules, files, entry) {
  const names = new Set();
  const functions = new Map();
  const reached = new Set();
  const objects = new Set();
  const members = [];
  const branches = new Map();
  const pending = [];
  const project = new Set(files);
  let followed = true;
  // Whether running code uses members by keys this does not know.
  let indirect = false;
  const open = new Set();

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
  // What a module exports, to code this does not follow. (Nothing of the program is behind
  // `globalThis`, or a module of a package the program only uses.)
  const seen = new Set();
  const show = module => {
    if (!module || seen.has(module)) return;
    seen.add(module);
    if (!module.declarations?.some(declaration => project.has(declaration.getSourceFile()))) return;
    const whole = module.exports?.get(ts.InternalSymbolName.ExportEquals);
    for (const item of [...checker.getExportsOfModule(module), ...whole ? [whole] : []]) {
      const target = item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
      for (const declaration of target.declarations ?? []) {
        run(functions.get(declaration));
        if (ts.isClassDeclaration(declaration)) make(declaration);
      }
      if (target.flags & ts.SymbolFlags.ValueModule) show(target);
    }
  };
  // Whether objects of `node` are objects of `base`.
  const inherits = (node, base) => {
    for (let at = node; at; at = baseOf(at)) if (at === base) return true;
    return false;
  };

  // The classes of what code outside the program is given, whose members it may use.
  const give = (node, depth = 0) => {
    if (ts.isObjectLiteralExpression(node) && depth < 3) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) give(property.initializer, depth + 1);
        else if (ts.isShorthandPropertyAssignment(property)) give(property.name, depth + 1);
      }
    }
    const look = (type, depth) => {
      for (const part of type.isUnionOrIntersection() ? type.types : [type]) {
        const declaration = part.symbol?.declarations?.find(ts.isClassLike);
        if (declaration) open.add(declaration);
        else if (depth && part.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(part).forEach(item => look(item, depth - 1));
      }
    };
    look(ts.isShorthandPropertyAssignment(node.parent) ? checker.getTypeOfSymbol(checker.getShorthandAssignmentValueSymbol(node.parent)) : checker.getTypeAtLocation(node), 2);
  };
  // Whether a class, or one it extends, is used by code outside the program.
  const used = node => {
    for (let at = node; at; at = baseOf(at)) {
      if (open.has(at) || shown.has(at)) return true;
      const heritage = (at.heritageClauses ?? []).flatMap(clause => clause.types.map(type => [clause.token, type.expression]));
      if (heritage.some(([token, expression]) => token === K.ExtendsKeyword ? !baseOf(at)
        : checker.getSymbolAtLocation(expression) && !resolved(expression)?.declarations?.some(declaration => project.has(declaration.getSourceFile())))) return true;
    }
    return false;
  };
  // A key that is no number, nor one of the names its type lists (those are strings of the code).
  const unknownKey = node => {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).some(part => !(part.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLiteral | ts.TypeFlags.Never)));
  };

  function scan(node) {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node) || ts.isImportDeclaration(node)
      || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      const [path] = node.arguments;
      const module = path && ts.isStringLiteralLike(path) ? checker.getSymbolAtLocation(path) : undefined;
      if (module) show(module);
      else followed = false;
    } else if (ts.isImportEqualsDeclaration(node)) followed = false;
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
      const decorators = [node, ...node.members].flatMap(item => ts.canHaveDecorators(item) ? ts.getDecorators(item) ?? [] : []);
      if (decorators.length || node.members.some(item => item.parameters?.some(parameter => ts.getDecorators(parameter)?.length))) {
        decorators.forEach(scan);
        make(node);
        open.add(node);
      }
      if (!node.name) make(node);
      for (const clause of node.heritageClauses ?? []) scan(clause);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) scan(member.name);
        if (isMethod(member)) continue;
        if (isStatic(member) || ts.isClassStaticBlockDeclaration(member)) scan(member);
      }
      return;
    }
    if (ts.isClassExpression(node)) {
      const base = baseOf(node);
      if (base) make(base);
    }
    if (ts.isStringLiteralLike(node) || ts.isPrivateIdentifier(node)) names.add(node.text);
    if (ts.isElementAccessExpression(node) && unknownKey(node.argumentExpression)
      || ts.isComputedPropertyName(node) && ts.isBindingElement(node.parent)) indirect = true;
    const given = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.arguments ?? []
      : ts.isTaggedTemplateExpression(node) && ts.isTemplateExpression(node.template) ? node.template.templateSpans.map(span => span.expression) : [];
    if (given.length) {
      const callee = checker.getResolvedSignature(node)?.declaration;
      if (!callee || !project.has(callee.getSourceFile())) given.forEach(argument => give(ts.isSpreadElement(argument) ? argument.expression : argument));
    }
    // (`target.handler = new Handler()`, where `target` is an object of a library.)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(node.left)
      && !checker.getSymbolAtLocation(node.left.name)?.declarations?.some(declaration => project.has(declaration.getSourceFile()))) give(node.right);
    if (ts.isIdentifier(node)) {
      names.add(node.text);
      if (INDIRECT.has(node.text)) indirect = true;
      const { parent } = node;
      const symbol = resolved(node);
      if (symbol?.flags & ts.SymbolFlags.ValueModule && !(ts.isPropertyAccessExpression(parent) && parent.expression === node)) show(symbol);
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

  for (const module of files) {
    (function visit(node) {
      if (isMethod(node)) members.push(node);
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
  if (symbol) show(symbol);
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
      if (name === undefined || indirect || IMPLICIT.has(name) || names.has(name) || used(member.parent)) run(member);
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
  return { functions, unreached: all.filter(node => !ts.findAncestor(node.parent, above => outer.has(above))) };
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
