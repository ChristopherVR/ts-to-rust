// A function with one overload signature, written so its implementation can be less typed:
//
//   function defined<T extends object>(source: T): Partial<T>;
//   function defined(source: object): object { ... return result; }
//
// Callers see the overload alone, and the implementation's `object` says nothing of what it is
// passed. Of a program refused as written, the implementation takes the overload's signature, its
// results asserted to be what the overload says:
//
//   function defined<T extends object>(source: T): Partial<T> { ... return (result) as unknown as Partial<T>; }
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { blank } from './source-edits.mjs';

export function rewriteSingleOverloads(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  let edits = new Map();
  for (const file of projectModules(program, checker, program.getSourceFile(entry.fileName))) {
    const list = file.statements.flatMap(statement => editsOf(statement, file, checker));
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const write = chosen => {
    const evaluated = new Map(evaluatedTextsOf(program) ?? []);
    for (const file of chosen.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    const next = rebuild(program, host, new Map([...chosen].map(([file, lists]) => [file, lists.flat()])), evaluated);
    return errorsOf(next).length ? undefined : next;
  };
  const all = write(edits);
  if (all) return all;
  // Those that check on their own.
  const kept = new Map();
  for (const [file, lists] of edits) {
    const fine = lists.filter(list => write(new Map([[file, [list]]])));
    if (fine.length) kept.set(file, fine);
  }
  return kept.size ? write(kept) : undefined;
}

// The edits (one list) for the implementation `node` of a function with one overload.
function editsOf(node, file, checker) {
  if (!ts.isFunctionDeclaration(node) || !node.body || !node.name || node.asteriskToken
      || node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return [];
  const declarations = checker.getSymbolAtLocation(node.name)?.declarations ?? [];
  if (declarations.length !== 2 || !declarations.every(ts.isFunctionDeclaration)) return [];
  const overload = declarations.find(other => other !== node);
  if (overload.body || overload.getSourceFile() !== file || !overload.type || !node.type || ts.isTypePredicateNode(overload.type)
      || node.typeParameters || overload.parameters.length !== node.parameters.length) return [];
  const names = list => list.map(parameter => ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken && !parameter.initializer && parameter.name.text);
  const own = names(node.parameters), given = names(overload.parameters);
  if (own.some(name => !name) || given.some(name => !name) || overload.parameters.some(parameter => !parameter.type)) return [];
  const text = part => part.getText(file);
  const result = text(overload.type);
  const list = [blank(file.text, overload.getStart(file), overload.end)];
  if (overload.typeParameters) {
    list.push({ start: node.name.end, end: node.name.end, text: `<${overload.typeParameters.map(text).join(', ')}>` });
  }
  node.parameters.forEach((parameter, index) => {
    const other = overload.parameters[index];
    list.push({ start: parameter.getStart(file), end: parameter.end, text: `${own[index]}${other.questionToken ? '?' : ''}: ${text(other.type)}` });
  });
  list.push({ start: node.type.getStart(file), end: node.type.end, text: result });
  if (overload.type.kind !== ts.SyntaxKind.VoidKeyword) {
    (function visit(inner) {
      if (ts.isFunctionLike(inner) || ts.isClassLike(inner)) return;
      if (ts.isReturnStatement(inner) && inner.expression) {
        list.push({ start: inner.expression.getStart(file), end: inner.expression.getStart(file), text: '(' },
          { start: inner.expression.end, end: inner.expression.end, text: `) as unknown as ${result}` });
      }
      ts.forEachChild(inner, visit);
    })(node.body);
  }
  return [list];
}
