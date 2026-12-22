// node:timers/promises: `setTimeout(delay, value?)` and `setImmediate(value?)`, as the promises
// Node.js resolves from the timer's and the immediate's callback (see
// docs/language/host-apis.md#node-js-timers-nodetimerspromises).
import ts from 'typescript';
import { importedMeaning, moduleImports } from './node-modules-rewrite.mjs';

const MODULES = new Set(['node:timers/promises', 'timers/promises']);

const HELPERS = {
  __tsrSleep: `function __tsrSleep(delay?: number): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(() => resolve(), delay ?? 1); });
}`,
  __tsrSleepValue: `function __tsrSleepValue<T>(delay: number | undefined, value: T): Promise<T> {
  return new Promise<T>(resolve => { setTimeout(() => resolve(value), delay ?? 1); });
}`,
  __tsrImmediate: `function __tsrImmediate(): Promise<void> {
  return new Promise<void>(resolve => { setImmediate(() => resolve()); });
}`,
  __tsrImmediateValue: `function __tsrImmediateValue<T>(value: T): Promise<T> {
  return new Promise<T>(resolve => { setImmediate(() => resolve(value)); });
}`,
};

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
  const meaning = node => importedMeaning(node, checker, bindings);
  (function visit(node) {
    if (ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))) return;
    let target = meaning(node);
    let callee = node;
    // `scheduler.wait(delay)`.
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
      if (args.length > 2) fail(call, 'setTimeout of node:timers/promises with options is not supported');
      if (args.length === 2) use('__tsrSleepValue', call, args);
      else use('__tsrSleep', call, args);
    } else if (target.name === 'wait') {
      if (args.length !== 1) fail(call, 'scheduler.wait with options is not supported');
      use('__tsrSleep', call, args);
    } else {
      if (args.length > 1) fail(call, 'setImmediate of node:timers/promises with options is not supported');
      if (args.length) use('__tsrImmediateValue', call, args);
      else use('__tsrImmediate', call, args);
    }
  })(file);
  for (const statement of statements) override(statement, () => '');
}
