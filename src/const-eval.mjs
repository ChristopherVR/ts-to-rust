// Compile-time evaluation of TypeScript module data.
//
// Some module constants are built by code the native lane cannot lower exactly, such as a
// table of `Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)` values (the platform `sin` may
// differ from V8's in the last bit). When such a constant is plain data, its value is what
// Node computes when the modules load: this evaluator loads the compiled modules (transpiled to
// CommonJS) in a fresh V8 context and reads the constant's final value, which the compiler then
// emits as a literal.
//
// The context is deterministic: it has only the ECMAScript built-ins of a new realm, without
// `Math.random`, `Date`, `Intl`, `console`, `WebAssembly`, locale-dependent methods
// or garbage-collection observers, and
// no host objects (no `require` of anything but the compiled modules, no I/O, no timers). The
// whole import closure of the entry loads, in Node's order, so effects of later modules on
// earlier data are included. A module that fails to load, or loading that takes longer than a
// fixed time budget, makes every evaluation fail, and the compiler reports its own error.
import vm from 'node:vm';
import ts from 'typescript';
import { moduleLocationValue } from './host.mjs';

const TIME_BUDGET_MS = 5_000;

const HARDEN = `
'use strict';
delete globalThis.console;
delete globalThis.WebAssembly;
{
  const RealDate = globalThis.Date;
  const DeterministicDate = new Proxy(RealDate, {
    apply() { throw new Error('Date() is non-deterministic at compile time'); },
    construct(target, args, newTarget) {
      if (args.length === 0) throw new Error('new Date() without arguments is non-deterministic at compile time');
      return Reflect.construct(target, args, newTarget);
    },
    get(target, prop, receiver) {
      if (prop === 'now') return () => { throw new Error('Date.now() is non-deterministic at compile time'); };
      return Reflect.get(target, prop, receiver);
    },
  });
  globalThis.Date = DeterministicDate;
}
delete globalThis.Intl;
delete globalThis.WeakRef;
delete globalThis.FinalizationRegistry;
delete globalThis.SharedArrayBuffer;
delete globalThis.Atomics;
delete Math.random;
for (const owner of [String.prototype, Number.prototype, Array.prototype, Object.prototype, BigInt.prototype]) {
  for (const key of ['localeCompare', 'toLocaleString', 'toLocaleUpperCase', 'toLocaleLowerCase']) delete owner[key];
}
for (const typed of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
  Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
  delete Object.getPrototypeOf(typed.prototype).toLocaleString;
}
`;

// Timers for top-level await (only a graph with async modules has them): `setTimeout` and
// `setInterval` on a virtual clock, each timer firing once the promise jobs run out, as Node fires
// timers after the jobs of the task that set them. Node orders pending timers by expiry: the time
// on its loop clock when they were set (the same for all the timers one task sets) plus their
// delay. Timers set by different tasks are only ordered when the later one's delay is at least
// the earlier one's: otherwise their order depends on how long the code between them took, and
// the evaluation fails. An interval sets its next timer in the task that fired it.
// `setImmediate` callbacks run in order, each after the promise jobs run out. Which of a timer
// and an immediate runs first usually depends on when the loop's timer phase starts, so an
// immediate and a timer pending at once fail, except where Node's loop fixes the order:
// - In a timer phase (a timer callback, or the promise jobs after it), an immediate set now
//   runs in the check phase that follows: after the timers due in this phase (those with the
//   expiry of the one that fired), before every timer set in this phase. A timer of an earlier
//   task due later may or may not be due in this phase, so it cannot be pending then.
// - In a check phase (an immediate's callback or its jobs), the immediates pending when the
//   phase began run before any timer; an immediate set in the phase runs in the next one, which
//   a timer may or may not precede.
// `queueMicrotask` queues a job among the promise jobs. None may be pending when loading ends
// (Node would run it among the program's calls).
const TIMERS = `
{
  const pending = [];
  const immediates = [];
  let task = 0;
  let tasks = 0;
  let base = 0;
  let order = 0;
  let failure;
  // The timer phase running (the expiry it fires and its tasks) or the check phase running (the
  // immediates it runs and its tasks), if any.
  let timerPhase;
  let checkPhase;
  const RealPromise = Promise;
  const MIXED = 'a timer and a setImmediate callback pending at once: which runs first depends on when Node\\'s loop reaches its timer phase';
  // Whether Node fixes the order of the pending timers and immediates (see above).
  const ordered = () => {
    if (!pending.length || !immediates.length) return true;
    if (timerPhase?.tasks.has(task)) {
      return immediates.every(item => timerPhase.tasks.has(item.task))
        && pending.every(timer => timer.expiry === timerPhase.expiry || timerPhase.tasks.has(timer.task));
    }
    return Boolean(checkPhase?.tasks.has(task)) && immediates.every(item => checkPhase.items.has(item));
  };
  function schedule(callback, delay, args, repeat, handle) {
    if (typeof callback !== 'function') throw new TypeError('a timer needs a function');
    delay = Number(delay);
    if (!(delay >= 1 && delay <= 2147483647)) delay = 1;
    if (pending.some(timer => timer.task !== task && timer.delay > delay)) {
      throw new Error('a timer set while a longer timer of an earlier task is pending: Node orders them by how long the code between them took');
    }
    handle ??= Object.freeze({ __proto__: null });
    pending.push({ handle, callback, args, delay, repeat, task, expiry: base + delay, order: order++ });
    if (!ordered()) throw new Error(MIXED);
    return handle;
  }
  globalThis.setTimeout = function setTimeout(callback, delay, ...args) {
    return schedule(callback, delay, args, false);
  };
  globalThis.setInterval = function setInterval(callback, delay, ...args) {
    return schedule(callback, delay, args, true);
  };
  // clearTimeout and clearInterval cancel either kind, as in Node.
  globalThis.clearTimeout = globalThis.clearInterval = function clearTimeout(handle) {
    const index = pending.findIndex(timer => timer.handle === handle);
    if (index >= 0) pending.splice(index, 1);
    const running = pending.cleared;
    if (running && running.handle === handle) running.stopped = true;
  };
  globalThis.setImmediate = function setImmediate(callback, ...args) {
    if (typeof callback !== 'function') throw new TypeError('setImmediate needs a function');
    const handle = Object.freeze({ __proto__: null });
    immediates.push({ handle, callback, args, task });
    if (!ordered()) throw new Error(MIXED);
    return handle;
  };
  globalThis.clearImmediate = function clearImmediate(handle) {
    const index = immediates.findIndex(item => item.handle === handle);
    if (index >= 0) immediates.splice(index, 1);
  };
  // A throwing microtask is an uncaught exception in Node: loading fails.
  globalThis.queueMicrotask = function queueMicrotask(callback) {
    if (typeof callback !== 'function') throw new TypeError('queueMicrotask needs a function');
    RealPromise.resolve().then(() => {
      try {
        callback();
      } catch (error) {
        failure ??= { error };
      }
    });
  };
  // process.nextTick: the ticks run, all of them and those they queue, once the promise jobs run
  // out (an ES module is evaluated in a promise job), and after each timer or immediate
  // callback before its promise jobs, as Node's processTicksAndRejections runs them. A throwing
  // tick is an uncaught exception: loading fails.
  const ticks = [];
  const runTicks = () => {
    if (!ticks.length) return false;
    while (ticks.length) {
      const tick = ticks.shift();
      try {
        tick.callback(...tick.args);
      } catch (error) {
        failure ??= { error };
      }
    }
    return true;
  };
  // Only nextTick: the rest of process is state of the machine the program runs on.
  const nextTick = function nextTick(callback, ...args) {
    if (typeof callback !== 'function') throw new TypeError('process.nextTick needs a function');
    ticks.push({ callback, args });
  };
  globalThis.process = new Proxy(Object.freeze({ __proto__: null }), { get(target, key) {
    if (key === 'nextTick') return nextTick;
    throw new Error('process.' + String(key) + ' is state of the machine the program runs on, which compile-time evaluation cannot read');
  } });
  const check = () => {
    if (failure) throw failure.error;
  };
  Object.defineProperty(globalThis, '__tsr_timers', { value: {
    fire() {
      check();
      if (runTicks()) return true;
      pending.sort((a, b) => a.expiry - b.expiry || a.order - b.order);
      // The timers due in this timer phase run before its check phase.
      const due = timerPhase && pending[0]?.expiry === timerPhase.expiry;
      if (immediates.length && !due) {
        if (!checkPhase?.items.has(immediates[0])) checkPhase = { items: new Set(immediates), tasks: new Set() };
        timerPhase = undefined;
        const item = immediates.shift();
        task = ++tasks;
        checkPhase.tasks.add(task);
        item.callback(...item.args);
        runTicks();
        return true;
      }
      checkPhase = undefined;
      if (!pending.length) return false;
      const timer = pending.shift();
      task = ++tasks;
      if (timerPhase?.expiry !== timer.expiry) timerPhase = { expiry: timer.expiry, tasks: new Set() };
      timerPhase.tasks.add(task);
      base = timer.expiry;
      if (!timer.repeat) {
        timer.callback(...timer.args);
        runTicks();
        return true;
      }
      pending.cleared = timer;
      try {
        timer.callback(...timer.args);
      } finally {
        pending.cleared = undefined;
      }
      if (!timer.stopped) schedule(timer.callback, timer.delay, timer.args, true, timer.handle);
      runTicks();
      return true;
    },
    get pending() {
      check();
      return pending.length + immediates.length;
    },
    get ticks() {
      check();
      return ticks.length;
    },
  } });
}
`;

const LOADER = `
(function (sources, links, entry) {
  'use strict';
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const factory = (0, eval)('(function (exports, require, module) {' + sources[file]
      + '\\n;module.__tsr_read = function (__tsr_name) { return eval(__tsr_name); };'
      + '\\nmodule.__tsr_has = function (__tsr_name) { try { eval(__tsr_name); return true; } catch (e) { return !(e instanceof ReferenceError); } };\\n})');
    const require = specifier => {
      const target = links[file][specifier];
      if (target === undefined) throw new Error('cannot load ' + specifier + ' at compile time');
      return load(target);
    };
    factory.call(undefined, module.exports, require, module);
    return module.exports;
  }
  load(entry);
  // Modules only import() loads: they run after the static graph, and only declare data.
  for (const file of Object.keys(sources)) load(file);
  return cache;
})
`;

// The text a module is evaluated from instead of its program text: the source as written, for
// a module whose program text the compiler rewrote (decorators, see src/decorators.mjs).
const evaluatedTexts = new WeakMap();
export function setEvaluatedTexts(program, texts) {
  evaluatedTexts.set(program, texts);
}
export function evaluatedTextsOf(program) {
  return evaluatedTexts.get(program);
}

// The JavaScript TypeScript emits for a module, as the compile-time context runs it.
export function transpileForEvaluation(text, fileName, options = {}) {
  return ts.transpileModule(text, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: false,
      importsNotUsedAsValues: undefined, verbatimModuleSyntax: false, isolatedModules: false, sourceMap: false,
      experimentalDecorators: Boolean(options.experimentalDecorators), emitDecoratorMetadata: false },
    reportDiagnostics: false,
    transformers: { before: [evaluationSyntax(fileName)] },
  }).outputText;
}

// Loads CommonJS modules `sources` (file -> text; `links`: file -> specifier -> file) from
// `entry` in a fresh deterministic context, after `prelude` has run there.
export function runModules(sources, links, entry, prelude = '', asyncFiles = []) {
  // With async modules (`asyncFiles`), the context runs its own promise jobs after each evaluation.
  const globals = Object.create(null);
  globals.TextDecoder = globalThis.TextDecoder;
  globals.TextEncoder = globalThis.TextEncoder;
  const context = vm.createContext(globals, { codeGeneration: { strings: true, wasm: false },
    ...asyncFiles.length ? { microtaskMode: 'afterEvaluate' } : {} });
  // Only the async loader drains the realm's job queue under the VM timeout.
  const setup = asyncFiles.length ? HARDEN + TIMERS : HARDEN + 'delete globalThis.Promise;\n';
  vm.runInContext(setup + prelude, context, { timeout: TIME_BUDGET_MS });
  context.__tsr_args = [sources, links, entry, asyncFiles];
  if (asyncFiles.length) {
    const started = Date.now();
    const timeout = () => Math.max(1, TIME_BUDGET_MS - (Date.now() - started));
    const { cache, state } = vm.runInContext(`${ASYNC_LOADER}(...globalThis.__tsr_args)`, context, { timeout: timeout() });
    // Each timer fires after the promise jobs run out (the context runs them after each call).
    while (!Object.hasOwn(state, 'error') && !state.done && vm.runInContext('__tsr_timers.fire()', context, { timeout: timeout() }));
    if (Object.hasOwn(state, 'error')) throw state.error;
    if (!state.done) throw new Error('top-level await waits for something other than promise jobs, timers and immediates (such as I/O, which compile-time evaluation cannot do: the program would see the files as they were when it was compiled)');
    if (vm.runInContext('__tsr_timers.ticks', context)) {
      throw new Error('a process.nextTick callback is still pending when the modules finish loading: Node runs it among the program\'s calls');
    }
    if (vm.runInContext('__tsr_timers.pending', context)) {
      throw new Error('a timer is still pending when the modules finish loading: Node fires it among the program\'s calls');
    }
    return { cache, context };
  }
  const cache = vm.runInContext(`${LOADER}(...globalThis.__tsr_args)`, context, { timeout: TIME_BUDGET_MS });
  return { cache, context };
}

// The import and export specifiers of `module` naming modules of `modules`: specifier -> file.
export function moduleLinks(module, checker, modules) {
  const links = Object.create(null);
  for (const statement of module.statements) {
    const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
      && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier : undefined;
    if (!specifier) continue;
    const target = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
    if (target && ts.isSourceFile(target) && modules.has(target)) links[specifier.text] = target.fileName;
  }
  return links;
}

// The loader for modules with top-level `await`, in the order ECMAScript evaluates a module graph
// with async modules: depth first, each module after the modules it imports; a module waiting
// for an async module it imports runs once that finishes, and the others run at once. The
// context's promise jobs run until loading ends (or fails).
const ASYNC_LOADER = `
(function (sources, links, entry, asyncFiles) {
  'use strict';
  const cache = new Map();
  const pending = new Map();
  const state = { done: false };
  function load(file) {
    if (cache.has(file)) return pending.get(file);
    const module = { exports: {} };
    cache.set(file, module);
    const waits = [];
    for (const specifier of Object.keys(links[file])) {
      const wait = load(links[file][specifier]);
      if (wait) waits.push(wait);
    }
    const factory = (0, eval)('(' + (asyncFiles.includes(file) ? 'async ' : '') + 'function (exports, require, module) {'
      + sources[file]
      + '\\n;module.__tsr_read = function (__tsr_name) { return eval(__tsr_name); };'
      + '\\nmodule.__tsr_has = function (__tsr_name) { try { eval(__tsr_name); return true; } catch (e) { return !(e instanceof ReferenceError); } };\\n})');
    const require = specifier => {
      const target = links[file][specifier];
      if (target === undefined) throw new Error('cannot load ' + specifier + ' at compile time');
      return cache.get(target).exports;
    };
    const run = () => factory.call(undefined, module.exports, require, module);
    const wait = waits.length ? (async () => { for (const each of waits) await each; await run(); })()
      : asyncFiles.includes(file) ? run() : (run(), undefined);
    pending.set(file, wait);
    return wait;
  }
  (async () => {
    await load(entry);
    for (const file of Object.keys(sources)) await load(file);
  })().then(() => { state.done = true; }, error => { state.error = error; });
  return { cache, state };
})
`;

// Whether a module has top-level `await`.
function awaitsAtTopLevel(module) {
  return (function scan(node) {
    if (ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier) return true;
    if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)) return false;
    return Boolean(ts.forEachChild(node, scan));
  })(module);
}

// Evaluates the modules reachable from `source` (all in `modules`) once, on first use.
// The reader of a class's `static #x` the compiler asks for (`C.#x` cannot be named outside the
// class): each class with private static fields gains a static method `__tsr_private`, taking a
// field's name (`'#x'`) and returning its value, used only by this evaluator.
export const PRIVATE_STATIC_READER = '__tsr_private';
// The evaluator runs CommonJS. Materialize the same import.meta fields the host
// layer uses so an ESM source containing them remains valid in the evaluator.
const evaluationSyntax = fileName => context => {
  const f = context.factory;
  const visit = node => {
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      // `main` is false: the entry module rejects it (src/modules.mjs).
      return f.createObjectLiteralExpression([...['url', 'dirname', 'filename'].map(name =>
        f.createPropertyAssignment(name, f.createStringLiteral(moduleLocationValue(fileName, name)))),
      f.createPropertyAssignment('main', f.createFalse())]);
    }
    node = ts.visitEachChild(node, visit, context);
    if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) return node;
    const fields = node.members.filter(member => ts.isPropertyDeclaration(member) && ts.isPrivateIdentifier(member.name)
      && member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword));
    if (!fields.length) return node;
    const name = f.createIdentifier('__tsr_field');
    const cases = fields.map(field => f.createCaseClause(f.createStringLiteral(field.name.text),
      [f.createReturnStatement(f.createPropertyAccessExpression(f.createThis(), f.createPrivateIdentifier(field.name.text)))]));
    const reader = f.createMethodDeclaration([f.createModifier(ts.SyntaxKind.StaticKeyword)], undefined, PRIVATE_STATIC_READER,
      undefined, undefined, [f.createParameterDeclaration(undefined, undefined, name)], undefined,
      f.createBlock([f.createSwitchStatement(name, f.createCaseBlock(cases))], true));
    const members = [...node.members, reader];
    return ts.isClassDeclaration(node)
      ? f.updateClassDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members)
      : f.updateClassExpression(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members);
  };
  return file => ts.visitNode(file, visit);
};

export function createModuleEvaluator(program, checker, source, modules) {
  let loaded;
  function loadAll() {
    if (loaded) return loaded;
    loaded = { error: 'not loaded' };
    const sources = Object.create(null);
    const links = Object.create(null);
    const options = program.getCompilerOptions();
    for (const module of modules) {
      const file = module.fileName;
      sources[file] = transpileForEvaluation(evaluatedTexts.get(program)?.get(file) ?? module.text, file, options);
      links[file] = moduleLinks(module, checker, modules);
    }
    const asyncFiles = [...modules].filter(awaitsAtTopLevel).map(module => module.fileName);
    try {
      loaded = { cache: runModules(sources, links, source.fileName, '', asyncFiles).cache };
    } catch (error) {
      loaded = { error: String(error?.message ?? error) || 'module evaluation failed' };
    }
    return loaded;
  }

  // The final value of module constant `name` declared in `module`, or `{ error }`.
  return function valueOf(module, name, exported) {
    const state = loadAll();
    if (state.error) return { error: state.error };
    const record = state.cache.get(module.fileName);
    if (!record) return { error: 'module not loaded' };
    if (name === undefined) return {};
    try {
      // An exported constant lives on `exports` in the CommonJS output (TypeScript rewrites its
      // uses to `exports.name`), so it is not a local of the module function.
      const value = (exported || !record.__tsr_has(name)) && Object.hasOwn(record.exports, name) ? record.exports[name]
        : record.__tsr_read(name);
      return { value };
    } catch (error) {
      return { error: String(error?.message ?? error) };
    }
  };
}
