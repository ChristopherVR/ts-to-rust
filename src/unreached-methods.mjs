// Methods and accessors nothing can call: no module of the program mentions their name outside the
// members left out with them, and no value of their class leaves the program through what the entry
// exports. A program refused for the body of one is converted without them.
//
// A mention in a branch no value can enter does not count: `if (x instanceof C)` of an `x` whose
// class neither extends `C` nor is extended by it. (The compiler takes no cast that would give such
// an `x` an object of `C`.) Those branches are emptied with the members they mention.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { originOf } from './js-lane.mjs';

const member = node => (ts.isMethodDeclaration(node) || ts.isAccessor(node)) && ts.isClassLike(node.parent)
  && ts.isIdentifier(node.name);

// The rewritten program, or undefined when `error` is not raised inside such a member.
export function withoutUnreachedMethods(error, program, entry, host, errorsOf) {
  const at = /^(.*?):(\d+):(\d+): /u.exec(error?.message ?? '');
  if (!at) return undefined;
  const checker = program.getTypeChecker();
  const modules = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  // Whether the refusal is inside a member, both as positions of the source as written.
  const written = (source, position) => {
    const origin = originOf(source, position);
    return origin ?? { fileName: source.fileName, ...source.getLineAndCharacterOfPosition(position) };
  };
  const [line, character] = [Number(at[2]) - 1, Number(at[3]) - 1];
  const refusedIn = node => {
    const source = node.getSourceFile();
    const [from, to] = [written(source, node.getStart(source)), written(source, node.end - 1)];
    return from.fileName === at[1] && (from.line < line || from.line === line && from.character <= character)
      && (to.line > line || to.line === line && to.character >= character);
  };
  // Every name the modules mention (a string may be a computed key), with the members around it.
  const mentions = new Map();
  const members = [];
  const branches = [];
  for (const module of modules) {
    (function visit(node, around) {
      if (member(node)) {
        members.push(node);
        around = [...around, node];
      }
      if (node.parent && ts.isIfStatement(node.parent) && node.parent.thenStatement === node && neverHolds(node.parent.expression, checker)) {
        branches.push(node);
        return;
      }
      if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node))
          && !(member(node.parent) && node.parent.name === node)) {
        if (!mentions.has(node.text)) mentions.set(node.text, []);
        mentions.get(node.text).push(around);
      }
      ts.forEachChild(node, child => visit(child, around));
    })(module, []);
  }
  const refused = members.filter(refusedIn);
  if (!refused.length) return undefined;
  const visible = exportedClasses(program, checker, program.getSourceFile(entry.fileName));
  const dropped = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const item of members) {
      if (dropped.has(item) || visible.has(item.parent)) continue;
      if ((mentions.get(item.name.text) ?? []).some(around => !around.some(outer => outer === item || dropped.has(outer)))) continue;
      dropped.add(item);
      changed = true;
    }
  }
  if (!refused.some(item => dropped.has(item))) return undefined;
  const edits = new Map();
  for (const item of [...dropped, ...branches]) {
    if (ts.findAncestor(item.parent, outer => dropped.has(outer))) continue;
    const source = item.getSourceFile();
    if (!edits.has(source)) edits.set(source, []);
    edits.get(source).push({ start: item.getStart(source), end: item.end, text: dropped.has(item) ? '' : '{}' });
  }
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const source of edits.keys()) if (!evaluated.has(source.fileName)) evaluated.set(source.fileName, source.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

// Whether a condition is false for every value: `x instanceof C` of unrelated classes.
function neverHolds(node, checker) {
  if (ts.isParenthesizedExpression(node)) return neverHolds(node.expression, checker);
  if (!ts.isBinaryExpression(node)) return false;
  const kind = node.operatorToken.kind;
  if (kind === ts.SyntaxKind.BarBarToken) return neverHolds(node.left, checker) && neverHolds(node.right, checker);
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return neverHolds(node.left, checker) || neverHolds(node.right, checker);
  if (kind !== ts.SyntaxKind.InstanceOfKeyword || !ts.isIdentifier(node.left) || !ts.isIdentifier(node.right)) return false;
  const declared = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const tested = declared(node.right);
  if (!tested?.valueDeclaration || !ts.isClassDeclaration(tested.valueDeclaration)
      || tested.valueDeclaration.members.some(item => item.name && ts.isComputedPropertyName(item.name))) return false;
  const variable = declared(node.left);
  const type = variable && checker.getTypeOfSymbol(variable);
  const parts = !type ? [] : (type.isUnion() ? type.types : [type]).filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  const bases = symbol => {
    const list = [];
    for (let at = symbol; at?.valueDeclaration && ts.isClassDeclaration(at.valueDeclaration); ) {
      list.push(at);
      at = checker.getBaseTypes(checker.getDeclaredTypeOfSymbol(at))[0]?.symbol;
    }
    return list;
  };
  return parts.length > 0 && parts.every(part => {
    const held = bases(part.symbol);
    return held.length && !held.includes(tested) && !bases(tested).includes(part.symbol);
  });
}

// The classes whose instances (or which themselves) a caller of the entry's exports can hold.
function exportedClasses(program, checker, entry) {
  const found = new Set();
  const seen = new Set();
  const visit = type => {
    if (!type || seen.has(type)) return;
    seen.add(type);
    if (type.isUnionOrIntersection()) return type.types.forEach(visit);
    if (type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(visit);
    type.aliasTypeArguments?.forEach(visit);
    const declarations = type.symbol?.declarations ?? [];
    for (const declaration of declarations) if (ts.isClassLike(declaration)) found.add(declaration);
    if (declarations.some(declaration => program.isSourceFileDefaultLibrary(declaration.getSourceFile()))) return undefined;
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
  return found;
}
