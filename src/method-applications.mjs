// A method applied to the object it is read from, written as the call it is: `this.m.call(this,
// a)`, `obj.m.apply(obj, [a, b])` and, in a method, `super.m.call(this, a)` are `this.m(a)`,
// `obj.m(a, b)` and `super.m(a)` (the method is read before the receiver and the arguments are
// evaluated, as in the call).
import ts from 'typescript';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';

const K = ts.SyntaxKind;

export function rewriteMethodApplications(program, entry, host, errorsOf) {
  const files = [...projectModules(program, program.getTypeChecker(), program.getSourceFile(entry.fileName))]
    .filter(file => /\.(?:call|apply)\(/u.test(file.text));
  if (!files.length) return undefined;
  const checker = program.getTypeChecker();

  const builtinMember = node => checker.getSymbolAtLocation(node)?.declarations?.every(declaration =>
    declaration.getSourceFile().isDeclarationFile);
  const method = access => {
    const declarations = checker.getSymbolAtLocation(access.name)?.declarations;
    return Boolean(declarations?.length) && declarations.every(declaration => ts.isMethodDeclaration(declaration)
      && !declaration.getSourceFile().isDeclarationFile);
  };
  // The same object read without effects: a name or `this`, or `super` with `this`.
  const sameObject = (object, receiver) => {
    receiver = ts.skipParentheses(receiver);
    if (object.kind === K.SuperKeyword || object.kind === K.ThisKeyword) return receiver.kind === K.ThisKeyword;
    return ts.isIdentifier(object) && ts.isIdentifier(receiver)
      && checker.getSymbolAtLocation(object) === checker.getSymbolAtLocation(receiver);
  };

  const edits = new Map();
  for (const file of files) {
    const list = [];
    (function visit(node) {
      const callee = ts.isCallExpression(node) && node.expression;
      if (callee && ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && !node.questionDotToken
          && ['call', 'apply'].includes(callee.name.text) && ts.isPropertyAccessExpression(callee.expression)
          && !callee.expression.questionDotToken && builtinMember(callee.name) && method(callee.expression)
          && node.arguments.length && sameObject(callee.expression.expression, node.arguments[0])) {
        const [receiver, ...rest] = node.arguments;
        const spread = callee.name.text === 'apply' && rest.length === 1 && ts.isArrayLiteralExpression(rest[0]) ? rest[0] : undefined;
        const plain = callee.name.text === 'call' ? !rest.some(ts.isSpreadElement)
          : !rest.length || spread && !spread.elements.some(element => ts.isSpreadElement(element) || ts.isOmittedExpression(element));
        if (plain) {
          // `.call(receiver, ` (or `.apply(receiver, [`) goes; the arguments stay where they are.
          const open = node.arguments.pos;
          const first = spread ? spread.getStart(file) + 1 : rest[0]?.getStart(file) ?? receiver.end;
          list.push({ start: callee.expression.end, end: open, text: '(' });
          list.push({ start: open, end: first, text: '' });
          if (spread) list.push({ start: spread.end - 1, end: spread.end, text: '' });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const rewritten = rebuild(program, host, edits, new Map(evaluatedTextsOf(program) ?? []));
  return errorsOf(rewritten).length ? undefined : rewritten;
}
