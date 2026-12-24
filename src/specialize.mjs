// Generic functions and classes written out for the types the program uses them with. The
// lowering instantiates generics itself, but refuses some types built over a type parameter
// (`Record<K, V>` where `K` stands for a few names, `keyof T & string`, `Partial<T>`, `T[keyof T]`).
// Of a program refused as written, each such declaration is written with the types in place of its
// parameters:
//
//   function sum<K extends string>(t: Record<K, number>, k: K) {...}   sum(t, 'a')
//   function sum(t: Record<"a" | "b", number>, k: "a" | "b") {...}     sum(t, 'a')
//
// A function called with several lists of types is written once per list (`sum_tsrv0`, ...). A
// class must have one list, as its objects print and compare by their class. The lists of code
// inside generic code are known once that code is written out, so the rewrite repeats.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';

const ROUNDS = 12;
const COPIES = 8;

export function specializeGenerics(program, entry, host, errorsOf) {
  let current;
  // Declarations whose rewrite does not check, by name and file.
  const refused = new Set();
  for (let round = 0; round < ROUNDS; round++) {
    const base = current ?? program;
    const plans = plansOf(base, base.getSourceFile(entry.fileName)).filter(plan => !refused.has(plan.id));
    if (!plans.length) break;
    const written = chosen => {
      const edits = new Map();
      for (const plan of chosen) for (const { file, ...edit } of plan.edits) edits.set(file, [...edits.get(file) ?? [], edit]);
      const evaluated = new Map(evaluatedTextsOf(base) ?? []);
      for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
      const next = rebuild(base, host, edits, evaluated);
      return errorsOf(next).length ? undefined : next;
    };
    // Those whose edits stand apart, together.
    const chosen = [];
    for (const plan of plans) if (!chosen.some(other => overlap(plan, other))) chosen.push(plan);
    let next = written(chosen);
    if (!next && chosen.length > 1) next = written(chosen.slice(0, 1));
    if (next) current = next;
    else refused.add(chosen[0].id);
  }
  return current;
}

const overlap = (a, b) => a.edits.some(x => b.edits.some(y => x.file === y.file && x.start < y.end && y.start < x.end
  || x.file === y.file && x.start === y.start));

function plansOf(program, entry) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, entry)];
  const symbolOf = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const walk = (node, visit) => { if (visit(node) !== false) ts.forEachChild(node, child => walk(child, visit)); };

  const found = new Map();
  for (const file of files) {
    walk(file, node => {
      const holder = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !node.type
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node.initializer : node;
      if (!(holder !== node || ts.isFunctionDeclaration(node) && node.body || ts.isClassDeclaration(node))) return;
      if (!holder.typeParameters?.length || !node.name) return;
      const symbol = checker.getSymbolAtLocation(node.name);
      if (!symbol || symbol.declarations?.length !== 1) return;
      const statement = holder === node ? node : node.parent.parent;
      const exported = statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
      // What the entry module exports is the generated crate's interface.
      if (exported && file === entry) return;
      found.set(symbol, { node, holder, statement, file, exported, uses: [], broken: false, name: node.name.text,
        parameters: holder.typeParameters.map(parameter => checker.getTypeAtLocation(parameter)) });
    });
  }
  if (!found.size) return [];
  for (const file of files) {
    walk(file, node => {
      if (!ts.isIdentifier(node)) return;
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return;
      if (ts.isExportSpecifier(parent)) {
        const item = found.get(symbolOf(node));
        if (item) item.broken = true;
        return;
      }
      const item = found.get(symbolOf(node));
      if (!item || item.node.name === node) return;
      const args = argumentsAt(node, item);
      if (args === 'none') return;
      if (!args) item.broken = true;
      else item.uses.push({ node, file, ...args });
    });
  }

  // The type arguments of one use, with the list written there, if any.
  function argumentsAt(node, item) {
    const parent = node.parent;
    if (ts.isClassDeclaration(item.node)) {
      if (ts.isNewExpression(parent) && parent.expression === node) {
        return { types: checker.getTypeArguments(checker.getTypeAtLocation(parent)), written: parent.typeArguments, at: parent };
      }
      if (ts.isTypeReferenceNode(parent)) {
        return { types: checker.getTypeArguments(checker.getTypeFromTypeNode(parent)), written: parent.typeArguments, at: parent };
      }
      if (ts.isExpressionWithTypeArguments(parent)) {
        return parent.typeArguments && { types: parent.typeArguments.map(arg => checker.getTypeFromTypeNode(arg)), written: parent.typeArguments, at: parent };
      }
      return ts.isTypeQueryNode(parent) ? undefined : 'none';
    }
    if (!ts.isCallExpression(parent) || parent.expression !== node) return undefined;
    const signature = checker.getResolvedSignature(parent);
    const types = signature && checker.getTypeArgumentsForResolvedSignature?.(signature);
    return types && { types: [...types], written: parent.typeArguments, at: parent };
  }

  const plans = [];
  for (const item of found.values()) {
    if (item.broken || !item.uses.length) continue;
    const own = types => types.length >= item.parameters.length && item.parameters.every((parameter, index) => types[index] === parameter);
    const lists = new Map();
    let open = false;
    for (const use of item.uses) {
      use.types = use.types.slice(0, item.parameters.length);
      if (own(use.types)) { use.own = true; continue; }
      if (use.types.length !== item.parameters.length || use.types.some(type => holdsParameter(type, checker))) { open = true; break; }
      const texts = use.types.map(type => checker.typeToString(type, item.node,
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType));
      use.key = texts.join('\0');
      lists.set(use.key, texts);
    }
    if (open || !lists.size) continue;
    const id = `${item.file.fileName}\0${item.name}`;
    const symbols = new Map(item.holder.typeParameters.map((parameter, index) => [checker.getSymbolAtLocation(parameter.name), index]));
    const text = item.file.text;
    const angle = list => ({ start: list.pos - 1, end: text.indexOf('>', list.end) + 1, text: '' });
    // The declaration with one list of types written in.
    const inside = (texts, name) => {
      const edits = [angle(item.holder.typeParameters)];
      if (name) edits.push({ start: item.node.name.getStart(), end: item.node.name.end, text: name });
      walk(item.statement, node => {
        if (node === item.holder) {
          ts.forEachChild(node, child => { if (!item.holder.typeParameters.includes(child)) walk(child, visit); });
          return false;
        }
        return undefined;
      });
      function visit(node) {
        const use = item.uses.find(use => use.at === node);
        if (use) {
          if (name) edits.push({ start: use.node.getStart(), end: use.node.end, text: name });
          if (use.written) {
            edits.push({ start: use.written.pos - 1, end: text.indexOf('>', use.written.end) + 1, text: '' });
            ts.forEachChild(node, child => { if (!use.written.includes(child)) walk(child, visit); });
            return false;
          }
        }
        if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && symbols.has(checker.getSymbolAtLocation(node.typeName))) {
          edits.push({ start: node.getStart(), end: node.end, text: `(${texts[symbols.get(checker.getSymbolAtLocation(node.typeName))]})` });
          return false;
        }
        return undefined;
      }
      return edits;
    };
    const within = use => use.file === item.file && use.node.pos >= item.statement.pos && use.node.end <= item.statement.end;
    const outside = item.uses.filter(use => !within(use));
    const unwritten = use => use.written ? [{ file: use.file, start: use.written.pos - 1,
      end: use.file.text.indexOf('>', use.written.end) + 1, text: '' }] : [];
    if (lists.size === 1) {
      const [texts] = lists.values();
      plans.push({ id, edits: [...inside(texts).map(edit => ({ file: item.file, ...edit })), ...outside.flatMap(unwritten)] });
      continue;
    }
    // One copy per list, of a function every caller of which is in its module.
    if (ts.isClassDeclaration(item.node) || lists.size > COPIES || item.exported || item.uses.some(use => use.file !== item.file)
        || item.uses.some(use => within(use) && !use.own) || !ts.isFunctionDeclaration(item.node) && item.node.parent.declarations.length !== 1) continue;
    const start = item.statement.getStart(), end = item.statement.end;
    const names = new Map([...lists.keys()].map((key, index) => [key, `${item.name}_tsrv${index}`]));
    const copies = [...lists].map(([key, texts]) => applyEdits(text.slice(start, end),
      inside(texts, names.get(key)).map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).text);
    plans.push({ id, edits: [{ file: item.file, start, end, text: copies.join('\n') }, ...outside.flatMap(use => [
      { file: use.file, start: use.node.getStart(), end: use.node.end, text: names.get(use.key) }, ...unwritten(use)])] });
  }
  return plans;
}

// Whether a type is built over a type parameter.
function holdsParameter(type, checker, seen = new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  const F = ts.TypeFlags;
  if (type.flags & (F.TypeParameter | F.IndexedAccess | F.Conditional | F.Substitution | F.Index)) return true;
  const any = types => Boolean(types?.some(part => holdsParameter(part, checker, seen)));
  if (type.isUnionOrIntersection()) return any(type.types);
  if (any(type.aliasTypeArguments)) return true;
  if (!(type.flags & F.Object)) return false;
  if (type.objectFlags & ts.ObjectFlags.Reference) return any(checker.getTypeArguments(type));
  if (!(type.objectFlags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped))) return false;
  if (type.symbol?.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Function)) return false;
  return any(checker.getPropertiesOfType(type).map(property => checker.getTypeOfSymbol(property)))
    || any(checker.getIndexInfosOfType(type).map(info => info.type))
    || type.getCallSignatures().some(signature => any([checker.getReturnTypeOfSignature(signature),
      ...signature.parameters.map(parameter => checker.getTypeOfSymbol(parameter))]));
}
