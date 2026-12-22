// `process.on('beforeExit' | 'exit', listener)` and the other ways to add and remove those two
// listeners (see docs/language/host-apis.md#process). The listeners are kept by the host layer
// (native/src/host/process.rs), which the event loop calls when it runs out of work.
import ts from 'typescript';

const K = ts.SyntaxKind;
const ADD = new Map([['on', { once: false, prepend: false }], ['addListener', { once: false, prepend: false }],
  ['once', { once: true, prepend: false }], ['prependListener', { once: false, prepend: true }],
  ['prependOnceListener', { once: true, prepend: true }]]);
const REMOVE = new Set(['off', 'removeListener']);
const EVENTS = new Set(['exit', 'beforeExit']);

export const isProcessListenerMethod = name => ADD.has(name) || REMOVE.has(name);

const bool = value => ({ kind: 'literal', type: 'bool', value: String(value) });

export function lowerProcessListener(node, method, locals, { ctx, fail, host, strip }) {
  if (node.arguments.length !== 2 || node.arguments.some(ts.isSpreadElement)) {
    fail(node, `process.${method} takes an event name and a listener`);
  }
  const [eventNode, listenerNode] = node.arguments;
  const event = strip(eventNode);
  if (!ts.isStringLiteralLike(event) || !EVENTS.has(event.text)) {
    fail(eventNode, "process listeners are supported for the 'exit' and 'beforeExit' events, named by a literal");
  }
  if (!ts.isExpressionStatement(node.parent)) fail(node, `the process object process.${method} returns is not supported`);
  const bare = strip(listenerNode);
  let value;
  if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) {
    const isAsync = bare.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword);
    const result = isAsync ? 'promise<void>' : 'void';
    value = ctx.closure(bare, locals, bare.parameters.length ? `fn<${result};f64>` : `fn<${result}>`);
  } else {
    value = ctx.expression(bare, locals);
  }
  const shape = /^(?:fn|func)<(void|promise<void>)(;f64)?>$/u.exec(value.type);
  if (!shape) fail(listenerNode, 'a process listener takes the exit code or nothing and returns nothing');
  const type = `func<${shape[1]}${shape[2] ?? ''}>`;
  const listener = value.type === type ? value.ir : ctx.ownedFunction(value, type, listenerNode);
  const isAsync = shape[1] !== 'void';
  const suffix = `${isAsync ? 'Async' : ''}${shape[2] ? 'Code' : ''}`;
  const beforeExit = bool(event.text === 'beforeExit');
  if (REMOVE.has(method)) {
    if (isAsync) fail(node, 'removing an async process listener is unsupported');
    return host(`process.unlisten${suffix}`, [beforeExit, listener], 'void');
  }
  const { once, prepend } = ADD.get(method);
  return host(`process.listen${suffix}`, [beforeExit, listener, bool(once), bool(prepend)], 'void');
}
