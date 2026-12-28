// node:timers/promises: `setTimeout(delay, value?)` and `setImmediate(value?)`, as the promises
// Node.js resolves from the timer's and the immediate's callback (see
// docs/language/host-apis.md#node-js-timers-nodetimerspromises).
import ts from 'typescript';
import { importedMeaning, moduleImports } from './node-modules-rewrite.mjs';

const MODULES = new Set(['node:timers/promises', 'timers/promises']);

const HELPERS = {
  __tsrAbortErrorDecl: 'declare function __tsrAbortError(signal: AbortSignal): Error;',
  __tsrSleep: `function __tsrSleep(delay?: number): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(() => resolve(), delay ?? 1); });
}`,
  __tsrSleepValue: `function __tsrSleepValue<T>(delay: number | undefined, value: T): Promise<T> {
  return new Promise<T>(resolve => { setTimeout(() => resolve(value), delay ?? 1); });
}`,
  __tsrSleepSignal: `function __tsrSleepSignal<T>(delay: number | undefined, value: T, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) { reject(__tsrAbortError(signal)); return; }
    let done = false;
    let id = 0;
    const onAbort = (): void => {
      if (done) return;
      done = true;
      clearTimeout(id);
      reject(__tsrAbortError(signal!));
    };
    id = setTimeout(() => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, delay ?? 1);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}`,
  __tsrSleepVoidSignal: `function __tsrSleepVoidSignal(delay: number | undefined, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(__tsrAbortError(signal)); return; }
    let done = false;
    let id = 0;
    const onAbort = (): void => {
      if (done) return;
      done = true;
      clearTimeout(id);
      reject(__tsrAbortError(signal!));
    };
    id = setTimeout(() => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, delay ?? 1);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}`,
  __tsrImmediate: `function __tsrImmediate(): Promise<void> {
  return new Promise<void>(resolve => { setImmediate(() => resolve()); });
}`,
  __tsrImmediateValue: `function __tsrImmediateValue<T>(value: T): Promise<T> {
  return new Promise<T>(resolve => { setImmediate(() => resolve(value)); });
}`,
  __tsrImmediateSignal: `function __tsrImmediateSignal<T>(value: T, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) { reject(__tsrAbortError(signal)); return; }
    let done = false;
    let id = 0;
    const onAbort = (): void => {
      if (done) return;
      done = true;
      clearImmediate(id);
      reject(__tsrAbortError(signal!));
    };
    id = setImmediate(() => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(value);
    });
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}`,
};

function signalOption(arg, fail, textOf) {
  let node = arg;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isIdentifier(node) && node.text === 'undefined') return 'undefined';
  if (!ts.isObjectLiteralExpression(node)) fail(arg, 'node:timers/promises options must be an object literal with `signal`');
  let signal;
  for (const property of node.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === 'signal') {
      signal = textOf(property.initializer);
    } else if (ts.isShorthandPropertyAssignment(property) && property.name.text === 'signal') {
      signal = 'signal';
    } else {
      fail(property, 'only the `signal` option of node:timers/promises is supported');
    }
  }
  return signal ?? 'undefined';
}

export function lowerTimerPromises({ checker, file, fail, override, textOf, helper }) {
  const { statements, bindings } = moduleImports(file, checker, MODULES, fail);
  if (!statements.length) return;
  for (const binding of bindings.values()) {
    if (binding.name && !['setTimeout', 'setImmediate', 'scheduler'].includes(binding.name)) {
      fail(binding.element, `node:timers/promises's ${binding.name} is not supported (setTimeout, setImmediate and scheduler.wait are)`);
    }
  }
  const use = (name, call, args) => {
    helper(name, HELPERS[name]);
    override(call, () => `${name}(${args.map(textOf).join(', ')})`);
  };
  const useSignal = (name, call, argsText) => {
    helper('__tsrAbortErrorDecl', HELPERS.__tsrAbortErrorDecl);
    helper(name, HELPERS[name]);
    override(call, () => `${name}(${argsText.join(', ')})`);
  };
  const meaning = node => importedMeaning(node, checker, bindings);
  (function visit(node) {
    if (ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))) return;
    let target = meaning(node);
    let callee = node;
    // `scheduler.wait(delay, options?)`.
    if (ts.isPropertyAccessExpression(node) && meaning(node.expression)?.name === 'scheduler') {
      if (node.name.text !== 'wait') fail(node, `scheduler.${node.name.text} is not supported`);
      target = { name: 'wait' };
    }
    if (!target?.name || target.name === 'scheduler') {
      if (target?.name === 'scheduler' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
        fail(node, 'scheduler is supported for scheduler.wait');
      }
      if (target?.namespace && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
        fail(node, 'node:timers/promises is not a value in compiled code; call its functions');
      }
      return;
    }
    const call = callee.parent;
    if (!ts.isCallExpression(call) || call.expression !== callee || call.questionDotToken || call.arguments.some(ts.isSpreadElement)) {
      fail(node, `node:timers/promises's ${target.name} must be called directly`);
    }
    const args = [...call.arguments];
    if (target.name === 'setTimeout') {
      if (args.length > 3) fail(call, 'setTimeout of node:timers/promises takes at most delay, value and options');
      if (args.length === 3) {
        const sig = signalOption(args[2], fail, textOf);
        useSignal('__tsrSleepSignal', call, [textOf(args[0]), textOf(args[1]), sig]);
      } else if (args.length === 2) use('__tsrSleepValue', call, args);
      else use('__tsrSleep', call, args);
    } else if (target.name === 'wait') {
      if (args.length > 2) fail(call, 'scheduler.wait takes at most delay and options');
      if (args.length === 2) {
        const sig = signalOption(args[1], fail, textOf);
        useSignal('__tsrSleepVoidSignal', call, [textOf(args[0]), sig]);
      } else use('__tsrSleep', call, args);
    } else {
      if (args.length > 2) fail(call, 'setImmediate of node:timers/promises takes at most value and options');
      if (args.length === 2) {
        const sig = signalOption(args[1], fail, textOf);
        useSignal('__tsrImmediateSignal', call, [textOf(args[0]), sig]);
      } else if (args.length) use('__tsrImmediateValue', call, args);
      else use('__tsrImmediate', call, args);
    }
  })(file);
  for (const statement of statements) override(statement, () => '');
}
