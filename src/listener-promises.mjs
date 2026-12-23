// `new Promise(resolve => rl.on('close', resolve))` and
// `new Promise(resolve => process.stdin.on('end', resolve))`, written without a type argument.
// The events give their listeners nothing, so the promise is one of nothing: TypeScript infers
// `unknown`, which the compiler's declarations of `on` refuse and the compiled listeners cannot
// take. Writing `new Promise<void>` changes no run-time behaviour. It is done only for a program
// that does not type-check as written.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';

// The events whose listeners are called without arguments.
const EVENTS = new Set(['close', 'end', 'finish', 'drain']);
const LISTENS = new Set(['on', 'once', 'addListener']);
const MENTIONS = /\bnew\s+Promise\s*\(/u;

// Whether the executor's `resolve` is only called with nothing or given to such an event, and is
// given to one at least once.
function resolvesNothing(executor, checker) {
  const [parameter] = executor.parameters;
  if (!parameter || !ts.isIdentifier(parameter.name) || parameter.type) return false;
  const symbol = checker.getSymbolAtLocation(parameter.name);
  let listens = false;
  let only = true;
  (function visit(node) {
    if (!only) return;
    if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol) only = false;
    if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) {
      const call = node.parent;
      if (ts.isCallExpression(call) && call.expression === node && !call.arguments.length) return;
      if (ts.isCallExpression(call) && call.arguments[1] === node && call.arguments.length === 2
          && ts.isPropertyAccessExpression(call.expression) && LISTENS.has(call.expression.name.text)
          && ts.isStringLiteralLike(call.arguments[0]) && EVENTS.has(call.arguments[0].text)) {
        listens = true;
        return;
      }
      only = false;
      return;
    }
    ts.forEachChild(node, visit);
  })(executor.body);
  return only && listens;
}

// The rewritten program when the change makes it type-check, or undefined.
export function voidListenerPromises(program, host, errorsOf) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || file.fileName.includes('/node_modules/') || !MENTIONS.test(file.text)) continue;
    const list = [];
    (function visit(node) {
      ts.forEachChild(node, visit);
      if (!ts.isNewExpression(node) || node.typeArguments || !ts.isIdentifier(node.expression)
          || node.expression.text !== 'Promise' || node.arguments?.length !== 1) return;
      const executor = ts.skipParentheses(node.arguments[0]);
      if (!(ts.isArrowFunction(executor) || ts.isFunctionExpression(executor)) || !resolvesNothing(executor, checker)) return;
      list.push({ start: node.expression.end, end: node.expression.end, text: '<void>' });
    })(file);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}
