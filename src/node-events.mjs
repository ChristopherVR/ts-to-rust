// node:events' `EventEmitter` and `once` (see docs/language/host-apis.md#node-js-events-nodeevents),
// written as plain TypeScript before the program is lowered.
//
// An emitter is compiled from the events the program names on it: for each event, a list of
// listeners typed by the event's arguments, and methods that add, remove and call them as
// Node.js's lib/events.js does. Emitters form families that share those lists: each class
// extending EventEmitter directly (with its subclasses), and one family for `new EventEmitter()`
// and values typed EventEmitter. Event names must be literals.
import ts from 'typescript';
import { importedMeaning, moduleImports } from './node-modules-rewrite.mjs';

const K = ts.SyntaxKind;
const MODULES = new Set(['node:events', 'events']);
const ADD = new Map([['on', { once: false, prepend: false }], ['addListener', { once: false, prepend: false }],
  ['once', { once: true, prepend: false }], ['prependListener', { once: false, prepend: true }],
  ['prependOnceListener', { once: true, prepend: true }]]);
const REMOVE = new Set(['off', 'removeListener']);
const OTHER = new Set(['emit', 'removeAllListeners', 'listenerCount', 'eventNames', 'setMaxListeners', 'getMaxListeners', 'listeners', 'rawListeners']);
const RESERVED_MEMBERS = new Set(['_events', '_eventsCount', '_maxListeners', 'emit', 'eventNames', 'getMaxListeners',
  'setMaxListeners', 'listeners', 'rawListeners', 'listenerCount', 'removeAllListeners', ...ADD.keys(), ...REMOVE]);

const nodeFile = declaration => /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u.test(declaration.getSourceFile().fileName);

// Whether `symbol` is node:events' EventEmitter class.
function isEmitterSymbol(symbol) {
  return Boolean(symbol && symbol.name === 'EventEmitter' && symbol.declarations?.some(nodeFile));
}

export function lowerNodeEvents({ program, checker, files, fail, context }) {
  const users = [];
  for (const file of files) {
    const imports = moduleImports(file, checker, MODULES, fail);
    if (imports.statements.length) users.push([file, imports]);
  }
  if (!users.length) return;
  const bindingsOf = new Map(users.map(([file, imports]) => [file, imports.bindings]));
  const allBindings = new Map(users.flatMap(([, imports]) => [...imports.bindings]));
  for (const binding of allBindings.values()) {
    if (binding.name && !['EventEmitter', 'once', 'default'].includes(binding.name) && !binding.typeOnly) {
      fail(binding.element, `node:events's ${binding.name} is not supported (EventEmitter and once are)`);
    }
  }
  // What a reference names: 'emitter' or 'once'.
  const meaning = node => {
    const found = importedMeaning(node, checker, allBindings);
    if (!found) return undefined;
    if (found.namespace || found.name === 'default' || found.name === 'EventEmitter') return 'emitter';
    return found.name;
  };

  // ---- families ----

  // The declaration of a class extending EventEmitter, directly or not: the family's root.
  const rootOf = (declaration, seen = new Set()) => {
    if (seen.has(declaration)) return undefined;
    seen.add(declaration);
    const heritage = declaration.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
    if (!heritage) return undefined;
    if (meaning(heritage.expression) === 'emitter') return declaration;
    let symbol = checker.getSymbolAtLocation(heritage.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const base = symbol?.valueDeclaration;
    return base && (ts.isClassDeclaration(base) || ts.isClassExpression(base)) ? rootOf(base, seen) : undefined;
  };

  const PLAIN = 'plain';
  const families = new Map(); // key (root declaration or PLAIN) -> family
  let plainHome;
  const familyOf = key => {
    let family = families.get(key);
    if (!family) {
      const name = key === PLAIN ? '__TsrEmitter' : `__TsrEmitter_${key.name.text}`;
      const label = key === PLAIN ? 'EventEmitter' : undefined;
      family = { key, name, label, events: new Map(), clearAll: false };
      families.set(key, family);
    }
    return family;
  };
  const eventOf = (family, name, at) => {
    if (name === 'newListener' || name === 'removeListener') fail(at, `the '${name}' event is not supported`);
    if (/^\d+$/u.test(name) || name === '__proto__') fail(at, `the event name '${name}' is not supported`);
    let event = family.events.get(name);
    if (!event) {
      event = { index: family.events.size, name, emits: [], listeners: [], once: [], at };
      family.events.set(name, event);
    }
    return event;
  };

  // The family of an emitter value's type, or undefined for another type.
  const familyOfType = (type, seen = new Set()) => {
    if (!type || seen.has(type)) return undefined;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) return familyOfType(checker.getBaseConstraintOfType(type), seen);
    if (type.isUnion?.()) {
      const found = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)))
        .map(part => familyOfType(part, new Set(seen)));
      if (!found.some(Boolean)) return undefined;
      return found.every(family => family === found[0]) ? found[0] : null;
    }
    const symbol = type.symbol;
    if (!symbol) return undefined;
    if (isEmitterSymbol(symbol)) return familyOf(PLAIN);
    const declaration = symbol.declarations?.find(item => ts.isClassDeclaration(item) || ts.isClassExpression(item));
    if (declaration && !declaration.getSourceFile().isDeclarationFile) {
      const root = rootOf(declaration);
      if (root) {
        if (!root.name) fail(root, 'a class extending EventEmitter must have a name');
        return familyOf(root);
      }
    }
    return undefined;
  };
  const familyAt = node => {
    const family = familyOfType(checker.getTypeAtLocation(node));
    if (family === null) fail(node, 'a value that may be an emitter of more than one class is unsupported');
    return family;
  };

  // ---- collect ----

  const literalName = node => {
    const bare = ts.skipParentheses(node);
    return ts.isStringLiteralLike(bare) ? bare.text : undefined;
  };
  // The uses to rewrite: { file, node, ... }.
  const calls = [];
  const onces = [];
  const heritages = [];
  const constructions = [];
  const typeRefs = [];
  // Whether a node is the receiver of a call the rewrite knows.
  const handled = new Set();

  // Values of emitters that the program would see the insides of.
  const containsEmitter = (type, depth = 0, seen = new Set()) => {
    if (!type || depth > 4 || seen.has(type)) return false;
    seen.add(type);
    if (familyOfType(type)) return true;
    if (type.isUnion?.() || type.isIntersection?.()) return type.types.some(part => containsEmitter(part, depth, seen));
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      return checker.getTypeArguments(type).some(part => containsEmitter(part, depth + 1, seen));
    }
    if (type.flags & ts.TypeFlags.Object && !type.getCallSignatures().length) {
      return type.getProperties().some(property => {
        const declaration = property.valueDeclaration;
        if (!declaration || declaration.getSourceFile().isDeclarationFile || !ts.isPropertySignature(declaration)
            && !ts.isPropertyDeclaration(declaration) && !ts.isPropertyAssignment(declaration)) return false;
        return containsEmitter(checker.getTypeOfSymbol(property), depth + 1, seen);
      });
    }
    return false;
  };
  const showsValues = callee => {
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    const owner = callee.expression.text;
    return owner === 'console' || owner === 'JSON' && callee.name.text === 'stringify'
      || owner === 'Object' && ['keys', 'values', 'entries', 'assign'].includes(callee.name.text);
  };

  for (const file of files) {
    if (file.isDeclarationFile || program.isSourceFileDefaultLibrary(file)) continue;
    const imports = bindingsOf.get(file);
    (function visit(node) {
      if (ts.isImportDeclaration(node)) return;
      if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent) && meaning(node.expression) === 'emitter') {
        const cls = node.parent.parent;
        if (node.parent.token !== K.ExtendsKeyword) fail(node, 'implementing EventEmitter is unsupported');
        if (!ts.isClassDeclaration(cls) || !cls.name) fail(node, 'a class extending EventEmitter must be a class declaration');
        for (const member of cls.members) checkMember(member);
        heritages.push({ file, node, family: familyOf(cls) });
        familyOf(cls).file = file;
        return;
      }
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        const root = rootOf(node);
        if (root && root !== node) for (const member of node.members) checkMember(member);
        if (root && node.typeParameters) fail(node, 'a generic class extending EventEmitter is unsupported');
      }
      if (ts.isNewExpression(node) && meaning(node.expression) === 'emitter') {
        if (node.arguments?.length) fail(node, 'new EventEmitter takes no options');
        constructions.push({ file, node });
        plainHome ??= file;
        familyOf(PLAIN);
        return;
      }
      if (ts.isTypeReferenceNode(node) && meaning(node.typeName) === 'emitter') {
        typeRefs.push({ file, node });
        plainHome ??= file;
        familyOf(PLAIN);
        return;
      }
      if (ts.isCallExpression(node) && meaning(node.expression) === 'once') {
        onceCall(file, node);
      } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const family = familyAt(node.expression.expression);
        const method = node.expression.name.text;
        const symbol = checker.getSymbolAtLocation(node.expression.name);
        if (family && (ADD.has(method) || REMOVE.has(method) || OTHER.has(method))
            && symbol?.declarations?.some(nodeFile)) {
          emitterCall(file, node, family, method);
          handled.add(node.expression);
        }
        if (showsValues(node.expression)) {
          for (const arg of node.arguments) {
            if (containsEmitter(checker.getTypeAtLocation(arg))) fail(arg, 'printing, serializing or enumerating an emitter is unsupported (Node.js shows its internal fields)');
          }
        }
      } else if (ts.isPropertyAccessExpression(node) && !handled.has(node)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        if (symbol?.declarations?.some(nodeFile) && familyAt(node.expression)) {
          fail(node, `${node.name.text} of an emitter is supported only as a call of on, once, emit and the other listener methods`);
        }
      }
      if (ts.isElementAccessExpression(node) && familyAt(node.expression)) fail(node, 'an emitter\'s members must be read by name');
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && meaning(node.right) === 'emitter') {
        fail(node, 'instanceof EventEmitter is unsupported');
      }
      if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && imports && meaning(node)
          && !ts.isExpressionWithTypeArguments(node.parent) && !ts.isNewExpression(node.parent) && !ts.isTypeReferenceNode(node.parent)
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)
          && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        fail(node, 'EventEmitter is supported as a class to construct or extend, and once as a function to call');
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  function checkMember(member) {
    const name = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)) ? member.name.text : undefined;
    if (name && RESERVED_MEMBERS.has(name)) fail(member, `a class extending EventEmitter may not declare ${name}`);
  }

  function emitterCall(file, node, family, method) {
    if (node.questionDotToken || node.expression.questionDotToken) fail(node, 'optional calls of emitter methods are unsupported');
    if (node.arguments.some(ts.isSpreadElement)) fail(node, 'spread arguments of emitter methods are unsupported');
    const receiver = node.expression.expression;
    if (receiver.kind === K.SuperKeyword) fail(node, `super.${method} of an emitter is unsupported`);
    const call = { file, node, family, method, receiver };
    calls.push(call);
    if (method === 'eventNames' || method === 'getMaxListeners') {
      if (node.arguments.length) fail(node, `${method} takes no arguments`);
      return;
    }
    if (method === 'setMaxListeners') {
      if (node.arguments.length !== 1) fail(node, 'setMaxListeners takes a number');
      return;
    }
    if (method === 'removeAllListeners' && !node.arguments.length) {
      family.clearAll = true;
      return;
    }
    const [first, second] = node.arguments;
    const name = first && literalName(first);
    if (name === undefined) fail(first ?? node, `the event name of ${method} must be a string literal`);
    const event = eventOf(family, name, first);
    call.event = event;
    if (method === 'emit') {
      event.emits.push({ node, args: node.arguments.slice(1) });
      return;
    }
    if (method === 'removeAllListeners' || method === 'listenerCount') {
      if (node.arguments.length !== 1) fail(node, `${method} takes an event name`);
      return;
    }
    if (method === 'listeners' || method === 'rawListeners') fail(node, `${method} is unsupported`);
    if (node.arguments.length !== 2) fail(node, `${method} takes an event name and a listener`);
    event.listeners.push({ node, listener: second, method });
  }

  function onceCall(file, node) {
    const [emitter, nameNode] = node.arguments;
    if (node.arguments.length !== 2) fail(node, 'once takes an emitter and an event name (options are unsupported)');
    const family = familyAt(emitter);
    if (!family && isNodeStream(checker.getTypeAtLocation(emitter))) {
      streamOnce(file, node);
      return;
    }
    if (!family && isLineReader(checker.getTypeAtLocation(emitter))) {
      lineReaderOnce(file, node);
      return;
    }
    if (!family) fail(emitter, 'once takes an EventEmitter');
    const name = literalName(nameNode);
    if (name === undefined) fail(nameNode, 'the event name of once must be a string literal');
    const event = eventOf(family, name, nameNode);
    if (name !== 'error') eventOf(family, 'error', nameNode);
    let use = node;
    while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
    const discarded = ts.isAwaitExpression(use.parent) && ts.isExpressionStatement(use.parent.parent);
    event.once.push(node);
    onces.push({ file, node, family, event, discarded });
  }

  function isNodeStream(type) {
    const symbol = type?.symbol;
    return Boolean(symbol && ['Readable', 'Writable', 'Duplex', 'Transform', 'PassThrough', 'NodeStdinStream'].includes(symbol.name)
      && symbol.declarations?.some(declaration => ts.isModuleBlock(declaration.parent)
        && /^(?:node:)?stream$/u.test(declaration.parent.parent.name.text)));
  }

  function isLineReader(type) {
    const symbol = type?.symbol;
    return Boolean(symbol?.name === 'Interface' && symbol.declarations?.some(declaration =>
      ts.isModuleBlock(declaration.parent) && /^(?:node:)?readline(?:\/promises)?$/u.test(declaration.parent.parent.name.text)));
  }

  // `once(rl, 'close')` of a readline Interface, as node:readline's examples wait for one.
  function lineReaderOnce(file, node) {
    const [emitter, nameNode] = node.arguments;
    if (literalName(nameNode) !== 'close') fail(nameNode, 'once of a readline Interface takes the close event');
    const ctx = context(file);
    ctx.helper('__tsrNodeReadlineOnce', 'declare function __tsrNodeReadlineOnce(lines: object): Promise<void[]>;');
    ctx.override(node, () => `__tsrNodeReadlineOnce(${ctx.textOf(emitter)})`);
  }

  // `once(stream, event)` of a node:stream stream: the streams rewrite (src/node-streams.mjs)
  // declares the listeners in its runtime.
  function streamOnce(file, node) {
    const [emitter, nameNode] = node.arguments;
    const name = literalName(nameNode);
    if (!['finish', 'close', 'drain', 'end'].includes(name)) {
      fail(nameNode, 'once of a stream takes the finish, close, drain or end event');
    }
    if (checker.getTypeAtLocation(emitter).symbol.name === 'NodeStdinStream' && name !== 'end') {
      fail(nameNode, 'once of process.stdin takes the end event');
    }
    const ctx = context(file);
    ctx.helper('__tsrNodeStreamOnce', 'declare function __tsrNodeStreamOnce(stream: object, event: string): Promise<void[]>;');
    ctx.override(node, () => `__tsrNodeStreamOnce(${ctx.textOf(emitter)}, ${ctx.textOf(nameNode)})`);
  }

  // ---- signatures ----

  const FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
  const typeText = (type, at) => checker.typeToString(type, at, FLAGS);
  // The declaration a listener expression names (a function or a const holding one).
  const listenerFunction = listener => {
    const bare = ts.skipParentheses(listener);
    if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) return { fn: bare, inline: true };
    if (ts.isIdentifier(bare)) {
      let symbol = checker.getSymbolAtLocation(bare);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isFunctionDeclaration(declaration)) return { fn: declaration, symbol };
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
          && declaration.parent.flags & ts.NodeFlags.Const) {
        const value = ts.skipParentheses(declaration.initializer);
        if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return { fn: value, symbol };
      }
      return { symbol };
    }
    return {};
  };
  const isAsync = fn => Boolean(fn?.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword));

  for (const family of families.values()) {
    const at = family.key === PLAIN ? undefined : family.key;
    for (const event of family.events.values()) {
      const annotated = [];
      let arity = 0;
      let listened = 0;
      for (const { listener } of event.listeners) {
        const { fn } = listenerFunction(listener);
        if (fn) {
          if (fn.asteriskToken) fail(listener, 'a generator cannot be a listener');
          fn.parameters.forEach((parameter, index) => {
            if (parameter.dotDotDotToken) fail(parameter, 'a listener with rest parameters is unsupported');
            if (ts.isIdentifier(parameter.name) && parameter.name.text === 'this') fail(parameter, 'a listener may not use this');
            if (parameter.type) (annotated[index] ??= []).push(checker.getTypeFromTypeNode(parameter.type));
          });
          listened = Math.max(listened, fn.parameters.length);
          if (!ts.isArrowFunction(fn)) {
            (function look(node) {
              if (node.kind === K.ThisKeyword) fail(node, 'a function listener may not use this (it is the emitter in Node.js); use an arrow function');
              if (ts.isFunctionLike(node) && !ts.isArrowFunction(node) && node !== fn) return;
              ts.forEachChild(node, look);
            })(fn.body ?? fn);
          }
        } else {
          const [signature] = checker.getTypeAtLocation(listener).getCallSignatures();
          if (!signature) fail(listener, 'a listener must be a function');
          signature.getParameters().forEach((parameter, index) => {
            (annotated[index] ??= []).push(checker.getTypeOfSymbolAtLocation(parameter, listener));
          });
          listened = Math.max(listened, signature.getParameters().length);
        }
      }
      for (const { args } of event.emits) arity = Math.max(arity, args.length);
      // Listeners get what emit passes; a parameter no emit passes is undefined.
      const count = event.emits.length ? Math.max(arity, listened) : listened;
      const params = [];
      for (let index = 0; index < count; index++) {
        const emitted = [];
        let missing = false;
        for (const { args } of event.emits) {
          if (index < args.length) {
            let type = checker.getTypeAtLocation(args[index]);
            if (type.flags & (ts.TypeFlags.Literal | ts.TypeFlags.EnumLiteral) && !(type.flags & ts.TypeFlags.Union)) {
              type = checker.getBaseTypeOfLiteralType(type);
            }
            emitted.push({ type, node: args[index] });
          } else missing = true;
        }
        const declared = annotated[index];
        let text;
        if (declared) {
          // The widest annotation every other one and every emitted value fits.
          const all = [...declared, ...emitted.map(item => item.type)];
          const widest = declared.find(type => all.every(other => checker.isTypeAssignableTo(other, type)));
          if (!widest) fail(event.at, `the listeners and emits of '${event.name}' do not agree on its argument ${index + 1}`);
          text = typeText(widest, at);
          if (missing && !checker.isTypeAssignableTo(checker.getUndefinedType(), widest)) {
            fail(event.at, `an emit of '${event.name}' leaves out argument ${index + 1}, which a listener declares as ${text}`);
          }
        } else {
          const texts = [...new Set(emitted.map(item => typeText(item.type, at)))];
          if (!texts.length) fail(event.at, `give argument ${index + 1} of the '${event.name}' listeners a type: no emit passes it`);
          if (missing) texts.push('undefined');
          text = texts.length === 1 ? texts[0] : texts.map(item => item.includes('=>') ? `(${item})` : item).join(' | ');
        }
        if (/\bany\b|\bunknown\b/u.test(text) && !declared) fail(event.at, `give the '${event.name}' listeners' argument ${index + 1} a type`);
        params.push(text);
      }
      if (event.name === 'error') {
        if (params.length === 0) params.push('Error');
        for (const { args } of event.emits) {
          if (args.length !== 1 || !isError(checker.getTypeAtLocation(args[0]))) fail(args[0] ?? event.at, "emit of 'error' takes one Error");
        }
        if (params.length !== 1) fail(event.at, "a listener of 'error' takes the error");
      }
      event.params = params;
    }
  }

  function isError(type) {
    const symbol = type?.symbol;
    if (!symbol) return false;
    if (symbol.name === 'Error' || symbol.name.endsWith('Error')) return true;
    return (checker.getBaseTypes?.(type.target ?? type) ?? []).some(isError);
  }

  // ---- rewrite ----

  const paramList = event => event.params.map((type, index) => `__a${index}: ${type}`).join(', ');
  const argList = event => event.params.map((_, index) => `__a${index}`).join(', ');
  const fnType = event => `(${paramList(event)}) => void`;

  function classText(family) {
    const events = [...family.events.values()];
    const label = family.key === PLAIN ? 'EventEmitter' : family.key.name.text;
    const fields = events.map(event => `  __tsrList${event.index}: __TsrSlot<${fnType(event)}>[] = [];
  __tsrWarned${event.index} = false;`).join('\n');
    const methods = events.map(event => {
      const list = `this.__tsrList${event.index}`;
      const name = JSON.stringify(event.name);
      const fail = event.name === 'error' ? 'throw __a0;' : 'return false;';
      return `  __tsrOn${event.index}(fn: ${fnType(event)}, once: boolean, prepend: boolean): void {
    const entry = { fn, once, fired: false, id: this.__tsrNext++ };
    if (prepend) ${list}.unshift(entry); else ${list}.push(entry);
    if (${list}.length === 1) this.__tsrNames.push(${name});
    else if (this.__tsrMax > 0 && ${list}.length > this.__tsrMax && !this.__tsrWarned${event.index}) {
      this.__tsrWarned${event.index} = true;
      __tsrEmitterWarning(${list}.length, ${name}, this.__tsrLabel, this.__tsrMax);
    }
  }
  __tsrDrop${event.index}(at: number): void {
    ${list}.splice(at, 1);
    if (${list}.length === 0) {
      this.__tsrWarned${event.index} = false;
      const named = this.__tsrNames.indexOf(${name});
      if (named >= 0) this.__tsrNames.splice(named, 1);
    }
  }
  __tsrOff${event.index}(fn: ${fnType(event)}): void {
    for (let i = ${list}.length - 1; i >= 0; i--) {
      if (${list}[i]!.fn === fn) { this.__tsrDrop${event.index}(i); return; }
    }
  }
  __tsrOffId${event.index}(id: number): void {
    for (let i = ${list}.length - 1; i >= 0; i--) {
      if (${list}[i]!.id === id) { this.__tsrDrop${event.index}(i); return; }
    }
  }
  __tsrEmit${event.index}(${paramList(event)}): boolean {
    if (${list}.length === 0) { ${fail} }
    const listeners = ${list}.slice();
    for (const listener of listeners) {
      if (listener.once) {
        if (listener.fired) continue;
        for (let i = ${list}.length - 1; i >= 0; i--) {
          if (${list}[i]!.id === listener.id) { this.__tsrDrop${event.index}(i); break; }
        }
        listener.fired = true;
      }
      listener.fn(${argList(event)});
    }
    return true;
  }
  __tsrCount${event.index}(): number {
    return ${list}.length;
  }
  __tsrClear${event.index}(): void {
    while (${list}.length > 0) this.__tsrDrop${event.index}(${list}.length - 1);
  }${event.once.length ? onceText(family, event) : ''}`;
    }).join('\n');
    return `class ${family.name} {
  private __tsrFamily = true;
  __tsrNames: string[] = [];
  __tsrNext = 0;
  __tsrMax = 10;
  __tsrLabel = ${JSON.stringify(label)};
${fields}
  eventNames(): string[] {
    return this.__tsrNames.slice();
  }
  __tsrSetMax(n: number): void {
    if (!(n >= 0)) throw new RangeError('The value of "n" is out of range. It must be a non-negative number. Received ' + n);
    this.__tsrMax = n;
  }
  getMaxListeners(): number {
    return this.__tsrMax;
  }
${methods}${family.clearAll ? `
  __tsrClearAll(): void {
${events.map(event => `    this.__tsrList${event.index}.splice(0);\n    this.__tsrWarned${event.index} = false;`).join('\n')}
    this.__tsrNames.splice(0);
  }` : ''}
}`;
  }

  function onceText(family, event) {
    const error = event.name !== 'error' && family.events.get('error');
    const tuple = `[${event.params.join(', ')}]`;
    const result = event.params.length ? tuple : 'void';
    const resolve = event.params.length ? `resolve([${argList(event)}])` : 'resolve()';
    return `
  __tsrPromise${event.index}(): Promise<${result}> {
    return new Promise<${result}>((resolve, reject) => {
      const id = this.__tsrNext;${error ? `
      this.__tsrOn${event.index}((${paramList(event)}): void => {
        this.__tsrOffId${error.index}(id + 1);
        ${resolve};
      }, true, false);
      this.__tsrOn${error.index}((error: ${error.params[0]}): void => {
        this.__tsrOffId${event.index}(id);
        reject(error);
      }, true, false);` : `
      void id;
      this.__tsrOn${event.index}((${paramList(event)}): void => { ${resolve}; }, true, false);${event.name === 'error' ? '\n      void reject;' : ''}`}
    });
  }`;
  }

  const SLOT = 'interface __TsrSlot<F> { fn: F; once: boolean; fired: boolean; id: number }';
  const WARNING = `let __tsrEmitterWarned = false;
function __tsrEmitterWarning(count: number, event: string, label: string, max: number): void {
  const hint = __tsrEmitterWarned ? '' : '(Use \`node --trace-warnings ...\` to show where the warning was created)\\n';
  __tsrEmitterWarned = true;
  process.nextTick(() => {
    process.stderr.write('(node:' + process.pid + ') MaxListenersExceededWarning: Possible EventEmitter memory leak detected. ' + count + ' ' + event + ' listeners added to [' + label + ']. MaxListeners is ' + max + '. Use emitter.setMaxListeners() to increase limit\\n' + hint);
  });
}`;

  // The text of a listener given to `method`: its parameters padded to the event's, an async
  // function started without waiting for it.
  function listenerText(context, event, listener) {
    const bare = ts.skipParentheses(listener);
    const found = listenerFunction(listener);
    if (found.inline) {
      const own = found.fn.parameters.map(parameter => {
        const name = context.textOf(parameter.name);
        const index = found.fn.parameters.indexOf(parameter);
        return `${name}: ${event.params[index]}`;
      });
      for (let index = own.length; index < event.params.length; index++) own.push(`__a${index}: ${event.params[index]}`);
      const body = context.textOf(found.fn.body);
      if (isAsync(found.fn)) {
        return `(${own.join(', ')}): void => { void (async (): Promise<void> => ${ts.isBlock(found.fn.body) ? body : `{ await ${body}; }`})(); }`;
      }
      return `(${own.join(', ')}): void => ${ts.isBlock(found.fn.body) ? body : `{ ${body}; }`}`;
    }
    const [signature] = checker.getTypeAtLocation(listener).getCallSignatures();
    const given = found.fn ? found.fn.parameters.length : signature.getParameters().length;
    const result = checker.getReturnTypeOfSignature(signature);
    const plain = Boolean(result.flags & ts.TypeFlags.Void);
    if (given === event.params.length && plain && !isAsync(found.fn)) return context.textOf(listener);
    // A wrapper is another function: removing the listener could not find it.
    const removed = event.listeners.some(other => REMOVE.has(other.method)
      && listenerFunction(other.listener).symbol === found.symbol);
    if (removed || !found.fn || !found.symbol) {
      fail(listener, `give this listener the parameters (${event.params.join(', ')}) and the return type void: the compiled listener must be this very function`);
    }
    const passed = event.params.slice(0, given).map((_, index) => `__a${index}`).join(', ');
    return `(${paramList(event)}): void => { void ${bare.getText()}(${passed}); }`;
  }

  // The rewrites.
  const chains = new Set();
  for (const call of calls) {
    const { file, node, family, method, event, receiver } = call;
    const ctx = context(file);
    if (ADD.has(method) || REMOVE.has(method)) {
      // `a.on(..).on(..)`: the calls of a chain stand as statements.
      let outer = node;
      while (ts.isPropertyAccessExpression(outer.parent) && ts.isCallExpression(outer.parent.parent)
          && outer.parent.expression === outer) outer = outer.parent.parent;
      if (!ts.isExpressionStatement(outer.parent)) fail(node, `the emitter ${method} returns is not supported; call it as a statement`);
      const chained = ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression)
        && calls.some(other => other.node === receiver && (ADD.has(other.method) || REMOVE.has(other.method)));
      if (outer !== node) {
        chains.add(outer);
        continue;
      }
      if (chained) {
        chains.add(node);
        continue;
      }
    }
    const recv = () => ctx.textOf(receiver);
    switch (method) {
      case 'emit':
        ctx.override(node, () => {
          const args = node.arguments.slice(1).map(ctx.textOf);
          while (args.length < event.params.length) args.push('undefined');
          return `${recv()}.__tsrEmit${event.index}(${args.join(', ')})`;
        });
        break;
      case 'listenerCount':
        ctx.override(node, () => `${recv()}.__tsrCount${event.index}()`);
        break;
      case 'removeAllListeners':
        if (!ts.isExpressionStatement(node.parent)) fail(node, 'the emitter removeAllListeners returns is not supported');
        ctx.override(node, () => event ? `${recv()}.__tsrClear${event.index}()` : `${recv()}.__tsrClearAll()`);
        break;
      case 'setMaxListeners':
        if (!ts.isExpressionStatement(node.parent)) fail(node, 'the emitter setMaxListeners returns is not supported');
        ctx.override(node, () => `${recv()}.__tsrSetMax(${ctx.textOf(node.arguments[0])})`);
        break;
      case 'eventNames':
      case 'getMaxListeners':
        break;
      default:
        ctx.override(node, () => callText(ctx, call, recv()));
    }
  }
  function callText(ctx, { method, event, node }, recv) {
    const listener = listenerText(ctx, event, node.arguments[1]);
    if (REMOVE.has(method)) return `${recv}.__tsrOff${event.index}(${listener})`;
    const { once, prepend } = ADD.get(method);
    return `${recv}.__tsrOn${event.index}(${listener}, ${once}, ${prepend})`;
  }
  for (const outer of chains) {
    const parts = [];
    let at = outer;
    while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) {
      const found = calls.find(call => call.node === at);
      if (!found || !(ADD.has(found.method) || REMOVE.has(found.method))) break;
      parts.unshift(found);
      at = at.expression.expression;
    }
    const base = at;
    if (!(ts.isIdentifier(base) || base.kind === K.ThisKeyword || ts.isPropertyAccessExpression(base) && base.expression.kind === K.ThisKeyword)) {
      fail(outer, 'chain emitter calls on a variable, this or a field of this');
    }
    const ctx = context(parts[0].file);
    ctx.override(outer, () => parts.map(part => callText(ctx, part, ctx.textOf(base))).join('; '));
  }

  for (const { file, node, event, discarded } of onces) {
    const ctx = context(file);
    if (!event.params.length && !discarded) fail(node, `once of '${event.name}', which carries no arguments, must be awaited as a statement`);
    ctx.override(node, () => `${ctx.textOf(node.arguments[0])}.__tsrPromise${event.index}()`);
  }
  const plain = families.get(PLAIN);
  if (plain) plainHome ??= [...families.values()].find(family => family.file)?.file ?? users[0][0];
  for (const family of families.values()) {
    const file = family.key === PLAIN ? plainHome : family.file;
    if (!file) fail(family.key, 'a class extending EventEmitter must be declared in a compiled module');
    const ctx = context(file);
    ctx.helper('__TsrSlot', SLOT);
    ctx.helper('__tsrEmitterWarning', WARNING);
    ctx.helper(family.name, (family.key === PLAIN ? 'export ' : '') + classText(family));
  }
  for (const { file, node, family } of heritages) context(file).override(node, () => family.name);
  const imported = new Set();
  const plainName = file => {
    if (file !== plainHome && !imported.has(file)) {
      imported.add(file);
      let specifier = relativeSpecifier(file.fileName, plainHome.fileName);
      context(file).helper('__TsrEmitterImport', `import { __TsrEmitter } from ${JSON.stringify(specifier)};`);
    }
    return '__TsrEmitter';
  };
  for (const { file, node } of constructions) {
    const name = plainName(file);
    context(file).override(node, () => `new ${name}()`);
  }
  for (const { file, node } of typeRefs) {
    const name = plainName(file);
    context(file).override(node, () => name);
  }
  // Class members whose types name EventEmitter were rewritten above; the imports go.
  for (const [file, { statements }] of users) {
    for (const statement of statements) context(file).override(statement, () => '');
  }
}

function relativeSpecifier(from, to) {
  const parts = from.split('/').slice(0, -1);
  const target = to.split('/');
  let shared = 0;
  while (shared < parts.length && shared < target.length - 1 && parts[shared] === target[shared]) shared++;
  const up = parts.length - shared;
  const path = (up ? '../'.repeat(up) : './') + target.slice(shared).join('/');
  return path.replace(/\.(m|c)?tsx?$/u, '');
}
