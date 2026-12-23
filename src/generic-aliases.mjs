// Constants naming a generic function (`const u = uniq`, `const toNumber = identity<number>`).
// A generic function has no single compiled value, so each reference to such a constant is
// written as the function it names (with the type arguments given), which the lowering
// instantiates where it is called or passed.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

// What both this rewrite and src/generic-holders.mjs ask about generic functions.
export function genericFunctions(checker) {
  const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)); };
  const resolve = node => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const generic = symbol => {
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isFunctionDeclaration(declaration)) return Boolean(declaration.typeParameters?.length);
    const value = ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const
      ? declaration.initializer : undefined;
    return Boolean(value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) && value.typeParameters?.length);
  };

  // Whether code before the constant may run a function declaration that reads it: the
  // declaration is hoisted, so that call would throw a ReferenceError.
  function reachedEarly(statement, references) {
    const readers = new Set();
    for (const node of references) {
      for (let current = node.parent; current && current !== statement.parent; current = current.parent) {
        if (ts.isFunctionDeclaration(current)) readers.add(current);
      }
    }
    if (!readers.size) return false;
    const statements = statement.parent.statements;
    const pending = statements.slice(0, statements.indexOf(statement)).filter(other => !ts.isFunctionDeclaration(other));
    const seen = new Set(pending);
    let early = false;
    while (pending.length && !early) {
      walk(pending.pop(), node => {
        if (!ts.isIdentifier(node)) return;
        for (const declaration of resolve(node)?.declarations ?? []) {
          if (declaration.getSourceFile() !== statement.getSourceFile() || seen.has(declaration)) continue;
          seen.add(declaration);
          early ||= readers.has(declaration);
          pending.push(declaration);
        }
      });
    }
    return early;
  }

  return { walk, resolve, generic, reachedEarly };
}

export function rewriteGenericAliases(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const { walk, resolve, generic, reachedEarly } = genericFunctions(checker);
  const edits = new Map();
  const push = (file, edit) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push(edit);
  };
  for (const file of files) {
    walk(file, statement => {
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)
          || statement.declarationList.declarations.length !== 1 || statement.modifiers?.length
          || !(ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent))) return;
      const [declaration] = statement.declarationList.declarations;
      const value = declaration.initializer;
      if (!value || !ts.isIdentifier(declaration.name)) return;
      const named = ts.isExpressionWithTypeArguments(value) ? value.expression : value;
      if (!ts.isIdentifier(named)) return;
      const target = resolve(named);
      if (!generic(target)) return;
      const symbol = checker.getSymbolAtLocation(declaration.name);
      const references = [];
      let usable = true;
      for (const other of files) {
        walk(other, node => {
          if (!ts.isIdentifier(node) || node === declaration.name || node.text !== declaration.name.text && other === file) return;
          if (resolve(node) !== symbol) return;
          // (A reference before the declaration would throw; an export or import keeps the name.)
          if (other !== file || node.pos < statement.end || ts.isExportSpecifier(node.parent)
              || checker.resolveName(named.text, node, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false)
                !== checker.getSymbolAtLocation(named)) usable = false;
          else references.push(node);
        });
      }
      if (!usable || reachedEarly(statement, references)) return;
      for (const node of references) {
        // Type arguments matter where the constant is called; a value takes them from its use.
        const called = ts.isCallExpression(node.parent) && node.parent.expression === node && !node.parent.typeArguments;
        const text = (called ? value : named).getText(file);
        const shorthand = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node;
        push(file, { start: node.getStart(file), end: node.end, text: shorthand ? `${node.text}: ${text}` : text });
      }
      push(file, { start: statement.getStart(file), end: statement.end, text: '' });
    });
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}
