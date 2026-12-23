// `process.on('beforeExit' | 'exit', listener)` and the other ways to add and remove those two
// listeners (see docs/language/host-apis.md#process). The listeners are kept by the host layer
// (native/src/host/process.rs), which the event loop calls when it runs out of work. Those of
// signals (`'SIGINT'`, `'SIGTERM'`, ...) are kept by native/src/host/signals.rs.
import ts from 'typescript';

const K = ts.SyntaxKind;
const ADD = new Map([['on', { once: false, prepend: false }], ['addListener', { once: false, prepend: false }],
  ['once', { once: true, prepend: false }], ['prependListener', { once: false, prepend: true }],
  ['prependOnceListener', { once: true, prepend: true }]]);
const REMOVE = new Set(['off', 'removeListener']);
const EVENTS = new Set(['exit', 'beforeExit']);
const SIGNALS = new Set(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2', 'SIGWINCH', 'SIGPIPE',
  'SIGABRT', 'SIGALRM', 'SIGCHLD', 'SIGCONT', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']);
// The events of errors nothing else handles, with their listener's parameters.
const ERROR_EVENTS = new Map([['uncaughtException', ['error', 'text']], ['unhandledRejection', ['error']]]);

export const isProcessListenerMethod = name => ADD.has(name) || REMOVE.has(name);

const bool = value => ({ kind: 'literal', type: 'bool', value: String(value) });

// A named function listening for errors nothing else handles is written as the arrow function
// calling it, which the program's lowering takes (src/node-modules-rewrite.mjs).
export function wrapErrorListeners({ checker, file, fail, override }) {
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !ADD.has(node.expression.name.text)
        || !ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== 'process'
        || node.arguments.length !== 2) return;
    const [event, listener] = node.arguments;
    if (!ts.isStringLiteralLike(event) || !ERROR_EVENTS.has(event.text)) return;
    if (!ts.isIdentifier(listener) && !ts.isPropertyAccessExpression(listener)) return;
    const signatures = checker.getTypeAtLocation(listener).getCallSignatures();
    const types = event.text === 'uncaughtException' ? ['Error', 'string'] : ['unknown'];
    const count = signatures[0]?.getParameters().length;
    if (signatures.length !== 1 || count > types.length) fail(listener, `a listener of '${event.text}' takes ${types.length === 1 ? 'the reason' : 'the error and its origin'}`);
    const names = types.slice(0, count).map((type, index) => `__tsrFailure${index}`);
    const params = names.map((name, index) => `${name}: ${types[index]}`).join(', ');
    override(listener, () => `(${params}) => { ${listener.getText(file)}(${names.join(', ')}); }`);
  })(file);
}

// The signals an event name may be: a literal, or a value whose type is a union of them (as a
// loop over `['SIGINT', 'SIGTERM'] as const` gives).
function signalEvent(node, checker) {
  if (ts.isStringLiteralLike(node)) return SIGNALS.has(node.text);
  const type = checker.getTypeAtLocation(node);
  const parts = type.isUnion() ? type.types : [type];
  return parts.every(part => part.isStringLiteral() && SIGNALS.has(part.value));
}

// `process.on(signal, listener)`, `once`, `off` and the rest. The listener takes the signal's
// name and number, its name, or nothing.
function lowerSignalListener(node, method, locals, { ctx, fail, host, strip, lower }) {
  if (ctx.browser) fail(node, 'process signal listeners are not available with --target browser, which has no signals');
  const [eventNode, listenerNode] = node.arguments;
  const bare = strip(listenerNode);
  let value;
  if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) {
    const result = bare.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) ? 'promise<void>' : 'void';
    const count = bare.parameters.length;
    value = ctx.closure(bare, locals, `fn<${result}${count ? ';text' : ''}${count > 1 ? ';f64' : ''}>`);
  } else {
    value = ctx.expression(bare, locals);
  }
  const shape = /^(?:fn|func)<(void|promise<void>)(;text)?(;f64)?>$/u.exec(value.type);
  if (!shape || shape[3] && !shape[2]) fail(listenerNode, 'a signal listener takes the signal\'s name and number, its name, or nothing, and returns nothing');
  const type = `func<${shape[1]}${shape[2] ?? ''}${shape[3] ?? ''}>`;
  const listener = value.type === type ? value.ir : ctx.ownedFunction(value, type, listenerNode);
  const suffix = `${shape[2] ? 'Name' : ''}${shape[3] ? 'Number' : ''}${shape[1] === 'void' ? '' : 'Async'}`;
  const name = lower(eventNode, locals, 'text', 'the signal');
  if (REMOVE.has(method)) return host(`process.unsignal${suffix}`, [name, listener], 'void');
  const { once, prepend } = ADD.get(method);
  return host(`process.signal${suffix}`, [name, listener, bool(once), bool(prepend)], 'void');
}

export function lowerProcessListener(node, method, locals, { ctx, fail, host, strip, lower, checker }) {
  if (node.arguments.length !== 2 || node.arguments.some(ts.isSpreadElement)) {
    fail(node, `process.${method} takes an event name and a listener`);
  }
  const [eventNode, listenerNode] = node.arguments;
  const event = strip(eventNode);
  if (signalEvent(event, checker)) {
    if (!ts.isExpressionStatement(node.parent)) fail(node, `the process object process.${method} returns is not supported`);
    return lowerSignalListener(node, method, locals, { ctx, fail, host, strip, lower });
  }
  if (!ts.isStringLiteralLike(event) || !EVENTS.has(event.text) && !ERROR_EVENTS.has(event.text)) {
    fail(eventNode, "process listeners are supported for the 'exit', 'beforeExit', 'uncaughtException', 'unhandledRejection' and signal (SIGINT, SIGTERM, SIGHUP, SIGUSR1, SIGWINCH and the like) events, named by a literal or a union of them");
  }
  if (!ts.isExpressionStatement(node.parent)) fail(node, `the process object process.${method} returns is not supported`);
  const bare = strip(listenerNode);
  const errorParams = ERROR_EVENTS.get(event.text);
  if (errorParams) {
    if (REMOVE.has(method)) fail(node, `removing a listener of '${event.text}' is unsupported`);
    const listener = ctx.detached(listenerNode, locals, errorParams, `a listener of '${event.text}'`);
    const { once, prepend } = ADD.get(method);
    const op = event.text === 'uncaughtException' ? 'process.onUncaught' : 'process.onRejection';
    return host(op, [listener, bool(once), bool(prepend)], 'void');
  }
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
