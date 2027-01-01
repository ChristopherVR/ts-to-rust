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
import { scriptEntry } from './load-init.mjs';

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

// Uses of a binding before its declaration has run, as ES modules treat them. CommonJS reads
// such an export of another module (or of its own) as `undefined`; here it throws the
// ReferenceError Node.js throws. The transpiled modules call these helpers (see
// `evaluationSyntax` and `lexicalExports`):
//   - `exports(target, names)` declares the lexical exports of a module, which throw until
//     `open` allows the declaration to assign them, or until `release` if `hold` kept them;
//   - `view(target, names)` is what a module of an import cycle sees of another one: an error
//     names the binding as the importing module does;
//   - `caught(error)` runs first in every `catch`, and `fields(constructor, names)` watches the
//     static fields read or written before their initializers have run.
// `early` counts the early uses the program could go on after.
const EARLY_USES = `
{
  const early = new WeakSet();
  const open = new WeakMap();
  const state = { early: 0, failure: undefined };
  const error = name => {
    const thrown = new ReferenceError("Cannot access '" + name + "' before initialization");
    early.add(thrown);
    return thrown;
  };
  Object.defineProperty(globalThis, '__tsr_early', { value: Object.freeze({
    state,
    exports(target, names) {
      open.set(target, new Map());
      for (const name of names) {
        let done = false;
        let held;
        Object.defineProperty(target, name, { enumerable: true, configurable: true,
          get() {
            if (!done) throw error(name);
            return target[name];
          },
          set(value) {
            const opened = open.get(target).get(name);
            if (!opened) throw error(name);
            if (opened === 'held') {
              held = { value };
              open.get(target).set(name, { held });
              return;
            }
            if (opened === 'released') value = held.value;
            done = true;
            Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true });
          } });
      }
    },
    open(target, names) {
      for (const name of names) open.get(target)?.set(name, 'open');
    },
    hold(target, names) {
      for (const name of names) open.get(target)?.set(name, 'held');
    },
    // What the module itself reads of an export kept by 'hold'.
    held(target, name) {
      const state = open.get(target)?.get(name);
      return state?.held ? state.held.value : target[name];
    },
    release(target, names) {
      for (const name of names) {
        open.get(target)?.set(name, 'released');
        target[name] = undefined;
      }
    },
    view(target, names) {
      return new Proxy(target, { get(object, key) {
        try {
          return object[key];
        } catch (thrown) {
          if (!early.has(thrown) || typeof key !== 'string') throw thrown;
          const name = Object.hasOwn(names, key) ? names[key] : key;
          if (name === null) {
            state.failure ??= "an export used before its declaration has run that the module imports under several names";
          }
          throw error(name);
        }
      } });
    },
    caught(thrown) {
      if (thrown instanceof ReferenceError && /^Cannot access '.*' before initialization$/u.test(thrown.message)) state.early++;
    },
    fields(constructor, names) {
      for (const name of names) {
        Object.defineProperty(constructor, name, { enumerable: false, configurable: true,
          get() {
            state.early++;
            return Reflect.get(Object.getPrototypeOf(constructor), name, this);
          },
          set(value) {
            state.early++;
            Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true });
          } });
      }
    },
    // What stands for a module the compile-time load does not have, such as node:fs: using it
    // fails the load, importing it does not.
    missing(specifier) {
      const fail = () => {
        state.failure ??= 'cannot load ' + specifier + ' at compile time';
        throw new Error(state.failure);
      };
      return new Proxy({}, { get: fail, has: fail, ownKeys: fail });
    },
  }) });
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

// (`failed`: takes the error that ended the load and the module whose own code threw it.)
const LOADER = `
(function (sources, links, entry, asyncFiles, views, lenient, failed) {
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
      if (target === undefined) {
        if (lenient) return __tsr_early.missing(specifier);
        throw new Error('cannot load ' + specifier + ' at compile time');
      }
      const exported = load(target);
      return views[file]?.[specifier] ? __tsr_early.view(exported, views[file][specifier]) : exported;
    };
    try {
      factory.call(undefined, module.exports, require, module);
    } catch (error) {
      if (failed.error !== error) Object.assign(failed, { error, file });
      throw error;
    }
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
// (A program is lowered several times, each time from the same texts.)
const transpiled = new Map();
export function transpileForEvaluation(text, fileName, options = {}) {
  const key = [fileName, Boolean(options.experimentalDecorators), JSON.stringify(options.mainModule), text].join('\0');
  if (!transpiled.has(key)) {
    if (transpiled.size >= 2048) transpiled.clear();
    transpiled.set(key, transpileText(text, fileName, options));
  }
  return transpiled.get(key);
}

function transpileText(text, fileName, options) {
  const output = ts.transpileModule(text, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: false,
      importsNotUsedAsValues: undefined, verbatimModuleSyntax: false, isolatedModules: false, sourceMap: false,
      experimentalDecorators: Boolean(options.experimentalDecorators), emitDecoratorMetadata: false },
    reportDiagnostics: false,
    transformers: { before: [evaluationSyntax(fileName, options.mainModule)] },
  }).outputText;
  return declareLexicalExports(output, lexicalExports(ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, false)).names);
}

// The exports of a module that `let`, `const`, `class` and `export default` declarations
// initialize when they run, and the names each top-level statement initializes.
function lexicalExports(file) {
  const names = new Set();
  const byStatement = new Map();
  const locals = new Map();
  const has = (node, kind) => Boolean(node.modifiers?.some(modifier => modifier.kind === kind));
  const add = (statement, name) => {
    names.add(name);
    if (!byStatement.has(statement)) byStatement.set(statement, []);
    byStatement.get(statement).push(name);
  };
  for (const statement of file.statements) {
    if (has(statement, ts.SyntaxKind.DeclareKeyword)) continue;
    const declared = [];
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) {
      for (const declaration of statement.declarationList.declarations) {
        (function collect(name) {
          if (ts.isIdentifier(name)) declared.push(name.text);
          else for (const element of name.elements) if (ts.isBindingElement(element)) collect(element.name);
        })(declaration.name);
      }
    } else if (ts.isClassDeclaration(statement) && statement.name) declared.push(statement.name.text);
    else if (ts.isExportAssignment(statement) && !statement.isExportEquals) add(statement, 'default');
    for (const name of declared) locals.set(name, statement);
    if (!has(statement, ts.SyntaxKind.ExportKeyword)) continue;
    if (has(statement, ts.SyntaxKind.DefaultKeyword)) {
      if (ts.isClassDeclaration(statement)) add(statement, 'default');
    } else for (const name of declared) add(statement, name);
  }
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || statement.isTypeOnly
        || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) {
      const declaration = !element.isTypeOnly && locals.get((element.propertyName ?? element.name).text);
      if (declaration) add(declaration, element.name.text);
    }
  }
  return { names, byStatement };
}

// TypeScript starts a module with `exports.a = exports.b = void 0;`: the names of `lexical`
// throw until their declarations run instead.
function declareLexicalExports(output, lexical) {
  if (!lexical.size) return output;
  const marker = 'Object.defineProperty(exports, "__esModule", { value: true });';
  const start = output.indexOf(marker);
  if (start < 0) return output;
  let at = start + marker.length;
  const seen = new Set();
  const others = [];
  for (;;) {
    const line = /^\r?\n((?:exports\.[\p{ID_Continue}$]+ = )+)void 0;/u.exec(output.slice(at));
    const names = line?.[1].match(/(?<=exports\.)[\p{ID_Continue}$]+/gu);
    if (!names || names.some(name => seen.has(name))) break;
    for (const name of names) {
      seen.add(name);
      if (!lexical.has(name)) others.push(`exports.${name} = void 0;`);
    }
    at += line[0].length;
  }
  return `${output.slice(0, start + marker.length)} __tsr_early.exports(exports, ${JSON.stringify([...lexical])}); ${others.join(' ')}${output.slice(at)}`;
}

// Loads CommonJS modules `sources` (file -> text; `links`: file -> specifier -> file) from
// `entry` in a fresh deterministic context, after `prelude` has run there. `views`: file ->
// specifier -> the names the file imports (see `importViews`). `lenient`: importing a module
// that is not there is no error until the program uses it.
export function runModules(sources, links, entry, prelude = '', asyncFiles = [], views = {}, lenient = false, failed = {}) {
  // With async modules (`asyncFiles`), the context runs its own promise jobs after each evaluation.
  const globals = Object.create(null);
  globals.TextDecoder = globalThis.TextDecoder;
  globals.TextEncoder = globalThis.TextEncoder;
  const context = vm.createContext(globals, { codeGeneration: { strings: true, wasm: false },
    ...asyncFiles.length ? { microtaskMode: 'afterEvaluate' } : {} });
  // Only the async loader drains the realm's job queue under the VM timeout.
  const setup = asyncFiles.length ? HARDEN + EARLY_USES + TIMERS : HARDEN + EARLY_USES + 'delete globalThis.Promise;\n';
  vm.runInContext(setup + prelude, context, { timeout: TIME_BUDGET_MS });
  context.__tsr_args = [sources, links, entry, asyncFiles, views, lenient, failed];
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
    return finished(cache, context);
  }
  return finished(vm.runInContext(`${LOADER}(...globalThis.__tsr_args)`, context, { timeout: TIME_BUDGET_MS }), context);
}

// A load that met something it cannot reproduce fails, even if the program caught the error.
function finished(cache, context) {
  const { early, failure } = vm.runInContext('__tsr_early.state', context);
  if (failure) throw new Error(failure);
  return { cache, context, early };
}

// How `module` names the class `named` of module `target`: as its imports do, when they all use
// the class's own name, or else null.
function classNameIn(module, links, target, named) {
  let found = false;
  for (const statement of module.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly || links[statement.moduleSpecifier.text] !== target) continue;
    const clause = statement.importClause;
    if (clause?.name) return null;
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) found = true;
    else for (const element of clause?.namedBindings?.elements ?? []) {
      const exported = (element.propertyName ?? element.name).text;
      if (exported === named && element.name.text === named) found = true;
      else if (exported === named || exported === 'default') return null;
    }
  }
  return found ? named : null;
}

// For each module of `modules` that is part of an import cycle, the names it imports from other
// modules: specifier -> exported name -> its own name for it (null: several). An error for using
// one too early names it so, as Node.js does.
export function importViews(modules, links) {
  const cyclic = (from, target) => {
    const seen = new Set();
    const pending = [target];
    while (pending.length) {
      const file = pending.pop();
      if (file === from) return true;
      if (seen.has(file)) continue;
      seen.add(file);
      pending.push(...Object.values(links[file] ?? {}));
    }
    return false;
  };
  const views = Object.create(null);
  for (const module of modules) {
    const own = links[module.fileName];
    for (const specifier of Object.keys(own)) {
      if (!cyclic(module.fileName, own[specifier])) continue;
      const names = Object.create(null);
      const add = (exported, local) => { names[exported] = exported in names && names[exported] !== local ? null : local; };
      const imports = module.statements.filter(statement => ts.isImportDeclaration(statement)
        && statement.moduleSpecifier.text === specifier && !statement.importClause?.isTypeOnly);
      for (const { importClause: clause } of imports) {
        if (clause?.name) add('default', clause.name.text);
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            if (!element.isTypeOnly) add((element.propertyName ?? element.name).text, element.name.text);
          }
        }
      }
      // Through a namespace, an export goes by its exported name.
      if (imports.some(({ importClause: clause }) => clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings))) {
        for (const exported of Object.keys(names)) add(exported, exported);
      }
      // An object standing for a class is used where the module names the class.
      for (const exported of Object.keys(names)) {
        const named = /^__tsr_(.+)_\d+$/u.exec(exported)?.[1];
        if (named) names[exported] = classNameIn(module, own, own[specifier], named);
      }
      (views[module.fileName] ??= Object.create(null))[specifier] = names;
    }
  }
  return views;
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
(function (sources, links, entry, asyncFiles, views, lenient) {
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
      if (target === undefined) {
        if (lenient) return __tsr_early.missing(specifier);
        throw new Error('cannot load ' + specifier + ' at compile time');
      }
      const exported = cache.get(target).exports;
      return views[file]?.[specifier] ? __tsr_early.view(exported, views[file][specifier]) : exported;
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
const evaluationSyntax = (fileName, main) => context => {
  const f = context.factory;
  const helper = (name, args) => f.createExpressionStatement(f.createCallExpression(
    f.createPropertyAccessExpression(f.createIdentifier('__tsr_early'), name), undefined, args));
  const strings = names => f.createArrayLiteralExpression(names.map(name => f.createStringLiteral(name)));
  const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword));
  // The objects standing for classes used as values (src/constructor-values.mjs): their names,
  // and the class each stands for with its statement.
  let classObjects;
  // `catch` clauses tell the early uses they catch (see EARLY_USES).
  const caught = (clause, rethrow = false) => {
    const pattern = clause?.variableDeclaration && !ts.isIdentifier(clause.variableDeclaration.name) ? clause.variableDeclaration.name : undefined;
    const name = clause?.variableDeclaration && !pattern ? clause.variableDeclaration.name : f.createUniqueName('__tsr_error');
    const value = () => ts.isIdentifier(name) && name.parent ? f.createIdentifier(name.text) : name;
    return f.createCatchClause(f.createVariableDeclaration(name), f.createBlock([
      helper('caught', [value()]),
      ...pattern ? [f.createVariableStatement(undefined, f.createVariableDeclarationList(
        [f.createVariableDeclaration(pattern, undefined, undefined, value())], ts.NodeFlags.Let))] : [],
      ...rethrow ? [f.createThrowStatement(value())] : clause.block.statements,
    ], true));
  };
  // The classes of objects made before the class they stand for (its own static code uses them):
  // they reach that class as it is being defined, under a name of the module's own.
  let standIns;
  const visit = node => {
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      return f.createObjectLiteralExpression([...['url', 'dirname', 'filename'].map(name =>
        f.createPropertyAssignment(name, f.createStringLiteral(moduleLocationValue(fileName, name)))),
      f.createPropertyAssignment('main', main ? f.createTrue() : f.createFalse())]);
    }
    const original = node;
    if (ts.isIdentifier(node) && classObjects.has(node.text)) {
      // The object standing for a class is used where the program names the class: that throws
      // until the class is declared (inside its own declaration the class has its name already).
      const { name, holder, declaration, exported } = classObjects.get(node.text);
      const parent = node.parent;
      if (!parent || !ts.isExpression(node) || parent === declaration || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)
          || parent.name === node || ts.isShorthandPropertyAssignment(parent)) return node;
      const value = exported && holder.pos > declaration.pos ? f.createCallExpression(f.createPropertyAccessExpression(
        f.createIdentifier('__tsr_early'), 'held'), undefined, [f.createIdentifier('exports'), f.createStringLiteral(node.text)]) : node;
      return ts.findAncestor(node, ancestor => ancestor === holder) ? value : f.createParenthesizedExpression(f.createComma(name, value));
    }
    if (ts.isIdentifier(node) && standIns.size && ts.isExpression(node) && !(node.parent?.name === node)) {
      const standIn = ts.findAncestor(node, ancestor => standIns.has(ancestor));
      if (standIn && standIns.get(standIn) === node.text) return f.createIdentifier('__tsr_defined_' + node.text);
    }
    node = ts.visitEachChild(node, visit, context);
    if (ts.isTryStatement(node)) {
      if (!node.finallyBlock) return f.updateTryStatement(node, node.tryBlock, caught(node.catchClause), undefined);
      // An error a `finally` block drops counts as caught.
      const block = node.catchClause ? f.createBlock([f.createTryStatement(node.tryBlock, caught(node.catchClause), undefined)], true) : node.tryBlock;
      return f.updateTryStatement(node, block, caught(undefined, true), node.finallyBlock);
    }
    if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) return node;
    let members = node.members;
    const fields = members.filter(member => ts.isPropertyDeclaration(member) && ts.isPrivateIdentifier(member.name) && isStatic(member));
    if (fields.length) {
      const name = f.createIdentifier('__tsr_field');
      const cases = fields.map(field => f.createCaseClause(f.createStringLiteral(field.name.text),
        [f.createReturnStatement(f.createPropertyAccessExpression(f.createThis(), f.createPrivateIdentifier(field.name.text)))]));
      const reader = f.createMethodDeclaration([f.createModifier(ts.SyntaxKind.StaticKeyword)], undefined, PRIVATE_STATIC_READER,
        undefined, undefined, [f.createParameterDeclaration(undefined, undefined, name)], undefined,
        f.createBlock([f.createSwitchStatement(name, f.createCaseBlock(cases))], true));
      members = [...members, reader];
    }
    // Static fields whose initializers run after other code of the class.
    const watched = [];
    let ran = false;
    for (const member of original.members) {
      if (ts.isClassStaticBlockDeclaration(member)) ran = true;
      if (!ts.isPropertyDeclaration(member) || !isStatic(member) || ts.isPrivateIdentifier(member.name)) continue;
      if (ran && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) && !['name', 'length', 'prototype'].includes(member.name.text)) {
        watched.push(member.name.text);
      }
      if (member.initializer && !ts.isLiteralExpression(member.initializer)) ran = true;
    }
    const decorated = [original, ...original.members].some(item => ts.canHaveDecorators(item) && ts.getDecorators(item)?.length);
    if (watched.length && !decorated) {
      members = [f.createClassStaticBlockDeclaration(f.createBlock([helper('fields', [f.createThis(), strings(watched)])])), ...members];
    }
    const defined = [...classObjects.values()].find(item => standIns.has(item.standIn) && item.node === original);
    if (defined) {
      members = [f.createClassStaticBlockDeclaration(f.createBlock([f.createExpressionStatement(
        f.createAssignment(f.createIdentifier('__tsr_defined_' + standIns.get(defined.standIn)), f.createThis()))])), ...members];
    }
    if (members === node.members) return node;
    return ts.isClassDeclaration(node)
      ? f.updateClassDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members)
      : f.updateClassExpression(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members);
  };
  return file => {
    classObjects = classObjectsOf(file, f);
    standIns = new Map([...classObjects.values()].filter(item => item.standIn && item.holder.pos > item.declaration.pos).map(item => [item.standIn, item.named]));
    const { byStatement } = lexicalExports(file);
    const statements = [];
    for (const named of new Set(standIns.values())) {
      statements.push(f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration('__tsr_defined_' + named)], ts.NodeFlags.Let)));
    }
    const onExports = (name, names) => statements.push(helper(name, [f.createIdentifier('exports'), strings(names)]));
    // Objects standing for classes made before their class (its own static code uses them).
    const held = new Map();
    for (const statement of file.statements) {
      const names = byStatement.get(statement);
      if (names) {
        const early = [...classObjects.values()].find(item => item.declaration.parent.parent === statement && item.holder.pos > statement.pos);
        if (early) held.set(early.holder, [...held.get(early.holder) ?? [], ...names]);
        onExports(early ? 'hold' : 'open', names);
      }
      let visited = ts.visitNode(statement, visit);
      // TypeScript drops an exported `let` without an initializer, which initializes it.
      if (names && ts.isVariableStatement(visited) && visited.declarationList.flags & ts.NodeFlags.Let) {
        visited = f.updateVariableStatement(visited, visited.modifiers, f.updateVariableDeclarationList(visited.declarationList,
          visited.declarationList.declarations.map(declaration => declaration.initializer ? declaration
            : f.updateVariableDeclaration(declaration, declaration.name, undefined, declaration.type, f.createVoidZero()))));
      }
      statements.push(visited);
      if (held.has(statement)) onExports('release', held.get(statement));
    }
    return f.updateSourceFile(file, statements);
  };
};

// The constants of `file` holding the objects that stand for its classes: name -> the class's
// name, how the module reaches it, the class and the statement declaring it, the constant's own
// declaration and the class of the object.
function classObjectsOf(file, f) {
  const objects = new Map();
  const exported = statement => statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
  for (const statement of file.statements) {
    const declaration = ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
      ? statement.declarationList.declarations[0] : undefined;
    const named = declaration && ts.isIdentifier(declaration.name) && declaration.initializer && ts.isNewExpression(declaration.initializer)
      && /^__tsr_(.+)_\d+$/u.exec(declaration.name.text)?.[1];
    if (!named) continue;
    const made = declaration.initializer.expression;
    const standIn = file.statements.find(item => ts.isClassDeclaration(item) && ts.isIdentifier(made) && item.name?.text === made.text);
    for (const holder of file.statements) {
      if (ts.isClassDeclaration(holder) && holder.name?.text === named) {
        objects.set(declaration.name.text, { named, name: f.createIdentifier(named), node: holder, holder, declaration, standIn,
          exported: exported(statement) });
      } else if (ts.isVariableStatement(holder)) {
        const item = holder.declarationList.declarations.find(variable => ts.isIdentifier(variable.name) && variable.name.text === named);
        if (item) {
          objects.set(declaration.name.text, { named, name: exported(holder) ? f.createPropertyAccessExpression(f.createIdentifier('exports'), named)
            : f.createIdentifier(named), node: item.initializer && ts.skipOuterExpressions(item.initializer), holder, declaration, standIn,
            exported: exported(statement) });
        }
      }
    }
  }
  return objects;
}

// (`unloaded`: modules of the program that the JavaScript TypeScript emits does not load, such as the one
// of types alone in `export * from './model'`. A file compiled on its own still names them: they are empty.)
export function createModuleEvaluator(program, checker, source, modules, unloaded = []) {
  let loaded;
  function loadAll(lenient = false) {
    if (loaded && !lenient) return loaded;
    if (!lenient) loaded = { error: 'not loaded' };
    const sources = Object.create(null);
    const links = Object.create(null);
    const options = program.getCompilerOptions();
    const known = unloaded.length ? new Set([...modules, ...unloaded]) : modules;
    for (const module of modules) {
      const file = module.fileName;
      sources[file] = transpileForEvaluation(evaluatedTexts.get(program)?.get(file) ?? module.text, file,
        module === source && scriptEntry(source, checker) ? { ...options, mainModule: true } : options);
      links[file] = moduleLinks(module, checker, known);
    }
    for (const { fileName } of unloaded) {
      sources[fileName] = '';
      links[fileName] = Object.create(null);
    }
    const asyncFiles = [...modules].filter(awaitsAtTopLevel).map(module => module.fileName);
    let result;
    const failed = {};
    try {
      result = runModules(sources, links, source.fileName, '', asyncFiles, importViews(modules, links), lenient, failed);
      // Promises may keep an error no `catch` sees.
      if (asyncFiles.length) result.early = undefined;
    } catch (error) {
      result = { error: String(error?.message ?? error) || 'module evaluation failed', ...failed.file && failed.error === error ? { file: failed.file } : {} };
    }
    if (!lenient) loaded = result;
    return result;
  }

  // The final value of module constant `name` declared in `module`, or `{ error }`.
  function valueOf(module, name, exported, state = loadAll()) {
    if (state.error) return state.file ? { error: state.error, file: state.file } : { error: state.error };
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
  }
  // How loading the modules uses bindings and static fields before their declarations have run:
  // `{ early }`, the number of such uses the program goes on after (undefined: not known), or
  // `{ error }`. Modules the load does not have (node:fs) may be imported.
  let uses;
  valueOf.earlyUses = () => {
    if (!uses) {
      uses = loadAll();
      if (uses.error) uses = loadAll(true);
    }
    return uses;
  };
  // `valueOf` as that load leaves it.
  valueOf.left = (module, name, exported) => valueOf(module, name, exported, valueOf.earlyUses());
  return valueOf;
}
