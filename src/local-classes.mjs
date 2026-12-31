// Classes declared in functions (`function f(k: number) { class C { get k() { return k; } } ... }`).
//
// JavaScript makes a new class each time the declaration runs, closing over the function's
// variables. A class compiles as one class at module level; what differs between the classes
// one declaration makes is held in an environment object, made each time the declaration runs:
// initialized static fields, the values of the variables the class uses, and the environments of the other local classes
// it constructs or tests. Each object of the class keeps its environment in a private field, so
//   - a method reading `k` reads `this.#env.k`;
//   - `new C(a)` becomes `new C(env, a)`;
//   - `x instanceof C` becomes `x instanceof C && C.envOf(x) === env`: true only for objects
//     made by the same run of the declaration (or a subclass of that class), as in JavaScript.
// The variables a class uses hold primitives or objects of classes, which the environment
// shares. One written only before the declaration runs is copied into the environment; one that
// changes later is held in a cell that the function, its closures and the classes share. Without static fields, captures or `instanceof`, a class only moves.
import ts from 'typescript';
import { blank, emitNode } from './source-edits.mjs';
import { written } from './decorators.mjs';

const K = ts.SyntaxKind;

export function lowerLocalClasses({ checker, files, fail, edits, fresh, mixinClasses, instanceHooks = new Map(), nativeFields = true, classNames }) {
  const valueSites = classValueSites(checker, files);
  for (const file of files) {
    const found = [];
    (function visit(node, inFunction) {
      if (inFunction && (ts.isClassDeclaration(node) || ts.isClassExpression(node)) && !mixinClasses.has(node)) found.push(node);
      ts.forEachChild(node, child => visit(child, inFunction || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)));
    })(file, false);
    const hoisted = new Map();
    for (const node of found) {
      let binding;
      let statement;
      let returned;
      let outer = node;
      while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
      if (ts.isClassExpression(node) && ts.isReturnStatement(outer.parent)) {
        // `return class { ... }`: the class as the function's result.
        binding = node.name ?? { text: 'Class' };
        statement = returned = outer.parent;
      } else if (ts.isClassExpression(node) && ts.isArrowFunction(outer.parent) && outer.parent.body === outer) {
        // `(...) => class { ... }`: the body becomes a block returning it.
        binding = node.name ?? { text: 'Class' };
        statement = returned = outer;
      } else if (ts.isClassDeclaration(node)) {
        if (!node.name) continue;
        binding = node.name;
        statement = node;
      } else {
        const declaration = node.parent;
        if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== node || !ts.isIdentifier(declaration.name)
            || !ts.isVariableStatement(declaration.parent.parent) || declaration.parent.declarations.length !== 1
            || !(declaration.parent.flags & ts.NodeFlags.Const)) continue;
        binding = declaration.name;
        statement = declaration.parent.parent;
      }
      // Only classes directly in a function's body or a block (not, say, in a loop's head).
      if (statement !== returned && !ts.isBlock(statement.parent) && !ts.isCaseClause(statement.parent) && !ts.isDefaultClause(statement.parent)) continue;
      const classSymbol = ts.isClassExpression(node) ? node.name ? checker.getSymbolAtLocation(node.name) : node.symbol : undefined;
      const symbol = returned ? classSymbol : checker.getSymbolAtLocation(binding);
      hoisted.set(node, { node, binding, statement, symbol, classSymbol, captures: [], uses: new Set(), instanceofs: [], returned,
        values: new Set(returned ? [node] : []), valueNews: new Set(), valueTests: new Set(), nameReads: new Set(), typeofs: new Set(), evaluated: new Set(),
        // The class's `name`: fixed by its declaration, the same for every run of it.
        // A class src/mixins.mjs wrote for a mixin application has the class expression's name.
        className: classNames?.get(`\0local\0${binding.text}`) ?? node.name?.text ?? (returned ? '' : binding.text) });
    }
    if (!hoisted.size) continue;
    // Variables the classes use that change after they are declared: each is held in a cell (an
    // object of a generated class) that the function, its closures and the classes share.
    const cells = new Map();
    const itemOf = symbol => symbol && [...hoisted.values()].find(item => item.symbol === symbol || item.classSymbol === symbol);
    const baseOf = item => {
      const heritage = item.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      return heritage && ts.isIdentifier(heritage.expression) ? itemOf(checker.getSymbolAtLocation(heritage.expression)) : undefined;
    };
    // Local class objects are distinct on each execution. A subclass follows
    // its local base's static values until it assigns the property itself.
    for (const item of hoisted.values()) {
      const own = item.node.members.filter(isStaticMember);
      item.hooks = new Set(item.node.members.filter(m => ts.isMethodDeclaration(m) && instanceHooks.has(m.name.text)));
      item.statics = own.filter(ts.isPropertyDeclaration);
      const names = new Set(own.map(member => member.name?.text));
      item.inherited = new Map();
      // Specialize a method for each receiver class. Keep overridden bodies
      // under fresh names so super calls can select their lexical implementation
      // while this continues to dispatch on the receiver.
      item.methods = new Map(own.filter(ts.isMethodDeclaration).map(member => [member.name.text, member]));
      item.implementations = new Map([...item.methods].map(([name, member]) => [member, name]));
      // The getter and setter form one descriptor. Overriding one half
      // hides both halves of the inherited descriptor.
      item.accessors = new Map();
      for (const member of own.filter(ts.isAccessor)) {
        item.accessors.set(member.name.text, member);
        item.implementations.set(member, member.name.text);
      }
      const seen = new Set([item]);
      for (let base = baseOf(item); base && !seen.has(base); base = baseOf(base)) {
        seen.add(base);
        const accessorNames = new Map();
        for (const member of base.node.members.filter(isStaticMember)) {
          const key = member.name?.text;
          if (!key) continue;
          if (ts.isMethodDeclaration(member)) {
            item.implementations.set(member, names.has(key) ? fresh('__tsr_super_' + key) : key);
            if (!names.has(key)) item.methods.set(key, member);
          }
          if (ts.isAccessor(member)) {
            if (!accessorNames.has(key)) accessorNames.set(key, names.has(key) ? fresh('__tsr_super_' + key) : key);
            item.implementations.set(member, accessorNames.get(key));
            if (!names.has(key)) item.accessors.set(key, member);
          }
          if (names.has(key)) continue;
          names.add(key);
          if (ts.isPropertyDeclaration(member)) item.inherited.set(key, member);
        }
      }
      item.staticState = item.statics.length > 0 || item.inherited.size > 0 || item.implementations.size > 0;
      item.increments = new Map();
      const numericTargets = new Map(item.inherited);
      for (const [member, name] of item.implementations) {
        if (ts.isSetAccessorDeclaration(member)) numericTargets.set(name, member);
      }
      if (baseOf(item)) for (const member of item.statics) numericTargets.set(member.name.text, member);
      for (const [key, member] of numericTargets) {
        if (checker.getTypeAtLocation(member.name).flags & ts.TypeFlags.Number) {
          item.increments.set(key, fresh('__tsr_step'));
        }
      }
    }
    const reasons = new Map();
    for (const item of hoisted.values()) reasons.set(item, whyNot(item));
    // A class extending, constructing or testing another local class moves only with it; it then
    // needs an environment when the other does.
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of hoisted.values()) {
        if (reasons.get(item)) continue;
        const base = baseOf(item);
        const stuck = [...item.uses].find(other => other !== item && reasons.get(other));
        if (base && reasons.get(base) || stuck) {
          reasons.set(item, base && reasons.get(base) ? 'it extends a class that stays in the function' : 'it uses a class that stays in the function');
          changed = true;
          continue;
        }
        const needs = item.captures.length > 0 || item.instanceofs.length > 0 || item.staticState || item.hooks.size > 0
          || item.values.size > 0 || item.valueNews.size > 0 || item.valueTests.size > 0
          || [...item.uses].some(other => other.needsEnv) || Boolean(base?.needsEnv);
        if (needs && !item.needsEnv) {
          item.needsEnv = true;
          changed = true;
        }
      }
    }
    // Code of the function using a class that stays fails to compile there (as a class
    // expression in a function); code that runs only at compile time, such as a decorator, may
    // hold any class.
    for (const item of hoisted.values()) {
      if (reasons.get(item)) continue;
      item.name = fresh(item.binding.text);
      // How console output shows an object standing for a class (src/constructor-values.mjs).
      const printed = classNames?.get(`\0print\0${item.binding.text}`);
      if (printed) classNames.set(`\0print\0${item.name}`, printed);
      if (!item.needsEnv) continue;
      item.envClass = fresh(`${item.binding.text}_env`);
      item.envVar = fresh(`__tsr_local_${item.binding.text.replace(/^_+/u, '')}_env`);
      item.envOf = fresh('__tsr_env_of');
      // The environment's fields: captured variables, then the environments of local classes used.
      const names = new Set(item.node.members.filter(isStaticMember).map(member => member.name.text));
      for (const key of item.inherited.keys()) names.add(key);
      for (const key of item.methods.keys()) names.add(key);
      for (const key of item.accessors.keys()) names.add(key);
      item.fields = item.captures.map(capture => {
        let field = capture.name;
        while (names.has(field)) field += '_';
        names.add(field);
        return { ...capture, field };
      });
      for (const other of [...item.uses, baseOf(item)]) {
        if (!other?.needsEnv || other === item || item.fields.some(field => field.item === other)) continue;
        item.fields.push({ item: other, field: `__tsr_${other.binding.text}_env_${item.fields.length}` });
      }
      for (const member of item.statics) {
        const type = checker.getTypeAtLocation(member.name);
        item.fields.push({ field: member.name.text, member,
          type: checker.typeToString(type, item.statement, ts.TypeFormatFlags.NoTruncation) });
      }
    }
    const lowered = [...hoisted.values()].filter(item => !reasons.get(item));
    if (!lowered.length) continue;
    const moved = new Set(lowered.map(item => item.statement));
    for (const [symbol, cell] of [...cells]) {
      if (!lowered.some(item => item.captures.some(capture => capture.symbol === symbol))) {
        cells.delete(symbol);
        continue;
      }
      const { declaration } = cell;
      let topLevel = declaration;
      while (!ts.isSourceFile(topLevel.parent)) topLevel = topLevel.parent;
      const at = topLevel.getStart(file);
      edits.get(file).push({ start: at, end: at, order: -1,
        text: `class ${cell.className} { value: ${cell.type}; constructor(value: ${cell.type}) { this.value = value; }`
          + ` set(value: ${cell.type}): ${cell.type} { this.value = value; return value; }`
          + ` swap(value: ${cell.type}): ${cell.type} { const old = this.value; this.value = value; return old; } }\n` });
      if (ts.isParameter(declaration)) {
        // Only the body reads the cell: parameter defaults run before it exists.
        cell.scope = declaration.parent.body;
        const start = cell.scope.getStart(file) + 1;
        edits.get(file).push({ start, end: start, text: ` const ${cell.name} = new ${cell.className}(${declaration.name.text});` });
      } else {
        cell.scope = scopeOf(declaration);
        cell.statement = declaration.parent.parent;
      }
    }
    // An assignment or update of a variable held in a cell, as calls of the cell's methods (the
    // cell may be read through the class's environment, which compound assignments cannot write).
    const cellUpdate = (node, emit, targetOf) => {
      const operand = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand : undefined;
      let target = operand;
      while (target && ts.isParenthesizedExpression(target)) target = target.expression;
      const cell = target && targetOf(target);
      if (!cell) return undefined;
      const value = `${cell}.value`;
      if (ts.isBinaryExpression(node)) {
        const right = emit(node.right);
        // (Assigned as a statement, the property has the value's type after it, as the variable
        // does: `if (v === undefined) v = f(); return v;`.)
        if (ts.isExpressionStatement(node.parent)) {
          if (node.operatorToken.kind === K.EqualsToken) return `${value} = ${right}`;
          if (node.operatorToken.kind === K.QuestionQuestionEqualsToken) return `${value} = ${value} ?? (${right})`;
        }
        switch (node.operatorToken.kind) {
          case K.EqualsToken: return `${cell}.set(${right})`;
          case K.QuestionQuestionEqualsToken: return `(${value} ?? ${cell}.set(${right}))`;
          case K.BarBarEqualsToken: return `(${value} || ${cell}.set(${right}))`;
          case K.AmpersandAmpersandEqualsToken: return `(${value} && ${cell}.set(${right}))`;
          default: return `${cell}.set(${value} ${node.operatorToken.getText(file).slice(0, -1)} (${right}))`;
        }
      }
      const type = checker.getTypeAtLocation(target);
      const one = type.flags & ts.TypeFlags.BigIntLike ? '1n' : '1';
      const op = node.operator === K.PlusPlusToken ? '+' : '-';
      return `${cell}.${ts.isPostfixUnaryExpression(node) ? 'swap' : 'set'}(${value} ${op} ${one})`;
    };
    const cellOf = node => {
      if (!cells.size || !ts.isIdentifier(node)) return undefined;
      const parent = node.parent;
      if ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isPropertySignature(parent) || ts.isMethodSignature(parent)
          || ts.isPropertyAccessExpression(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent)) && parent.name === node) return undefined;
      const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
      const cell = symbol && cells.get(symbol);
      return cell && node.pos >= cell.scope.pos && node.end <= cell.scope.end ? cell : undefined;
    };
    // Uses of the classes in the functions, outside the classes that move.
    const outside = (node, visit = outside) => {
      const declared = cells.size && ts.isVariableStatement(node) && [...cells.values()].find(cell => cell.statement === node);
      if (declared) {
        const initial = declared.declaration.initializer ? emitNode(declared.declaration.initializer, visit) : 'undefined';
        return `const ${declared.name} = new ${declared.className}(${initial});`;
      }
      const cellUpdated = cellUpdate(node, child => emitNode(child, visit), target => cellOf(target)?.name);
      if (cellUpdated) return cellUpdated;
      const cell = cellOf(node);
      if (cell) {
        if (written(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) || assignedByPattern(node)) {
          fail(node, `${node.text}, which a class in the function uses, can only be assigned with = or an operator assignment`);
        }
        return ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: ${cell.name}.value` : `${cell.name}.value`;
      }
      const described = lowered.find(item => item.nameReads.has(node) || item.typeofs.has(node));
      if (described) {
        const text = described.typeofs.has(node) ? "'function'" : JSON.stringify(described.className);
        // A call or `new` making the class value still runs, before the read.
        return described.evaluated.has(node) ? `(${emitNode(node.expression, visit)}, ${text})` : text;
      }
      const updated = visit === outside && inheritedUpdate(node, visit);
      if (updated) return updated;
      const owner = staticOwner(node);
      if (owner?.name) return `${owner.envVar}.${node.name.text}`;
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) return undefined;
        const other = itemOf(valueSymbol(node));
        if (other?.values.has(node)) return ts.isShorthandPropertyAssignment(parent) ? `${node.text}: ${other.envVar}` : other.envVar;
        return other?.name;
      }
      const made = ts.isNewExpression(node) && lowered.find(item => item.valueNews.has(node));
      if (made) {
        const args = [emitNode(node.expression, visit), ...(node.arguments ?? []).map(argument => emitNode(argument, visit))];
        return `new ${made.name}(${args.join(', ')})`;
      }
      const tested = ts.isBinaryExpression(node) && lowered.find(item => item.valueTests.has(node));
      if (tested) {
        const left = emitNode(node.left, visit);
        return `(${left} instanceof ${tested.name} && ${tested.name}.${tested.envOf}(${left}) === ${emitNode(node.right, visit)})`;
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const other = itemOf(checker.getSymbolAtLocation(node.expression));
        if (other?.name) {
          const args = (node.arguments ?? []).map(argument => emitNode(argument, visit));
          if (other.needsEnv) args.unshift(other.envVar);
          const typeArguments = node.typeArguments ? `<${node.typeArguments.map(type => type.getText(file)).join(', ')}>` : '';
          return `new ${other.name}${typeArguments}(${args.join(', ')})`;
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && ts.isIdentifier(node.right)) {
        const other = itemOf(checker.getSymbolAtLocation(node.right));
        if (other?.needsEnv) {
          if (!stable(node.left)) fail(node.left, 'test a variable, `this` or a property of them with instanceof of a class in a function');
          const left = emitNode(node.left, visit);
          return `(${left} instanceof ${other.name} && ${other.name}.${other.envOf}(${left}) === ${other.envVar})`;
        }
      }
      return undefined;
    };
    for (const item of lowered) lower(item);
    (function visit(node) {
      if (moved.has(node)) return;
      const replaced = outside(node);
      if (replaced !== undefined) {
        if (replaced !== node.getText(file)) edits.get(file).push({ start: node.getStart(file), end: node.end, text: replaced });
        return;
      }
      ts.forEachChild(node, visit);
    })(file);

    // The symbol of the value `node` names (in `{ Item }`, the variable's, not the property's).
    function valueSymbol(node) {
      return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    }

    function isStaticMember(member) {
      return member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
    }

    // With per-declaration state, move static methods to the environment too.
    // A call through the class name then uses the same state as its instances.
    function staticOwner(node) {
      if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
      const owner = itemOf(checker.getSymbolAtLocation(node.expression));
      return owner?.staticState && (owner.inherited.has(node.name.text) || owner.methods.has(node.name.text) || owner.accessors.has(node.name.text)
        || owner.node.members.some(member => isStaticMember(member) && member.name?.text === node.name.text))
        ? owner : undefined;
    }

    // The compiler's ordinary accessors accept simple writes. Expand a
    // compound operation only for these stable environment references, and
    // read the old value before any effects of the right operand.
    function inheritedUpdate(node, visit, throughSuper, staticReceiver) {
      const statement = ts.isExpressionStatement(node);
      if (statement) node = node.expression;
      const binary = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind);
      const logical = binary && [K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind);
      if (statement !== logical) return undefined;
      const step = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
      const access = binary ? node.left : step ? node.operand : undefined;
      if (!access || !ts.isPropertyAccessExpression(access)) return undefined;
      const receiver = access.expression;
      const key = access.name.text;
      let owner;
      let target;
      let read;
      if (receiver.kind === K.SuperKeyword) {
        const pair = throughSuper?.(access);
        if (!pair) return undefined;
        ({ owner, target, read } = pair);
      } else {
        if (binary && node.operatorToken.kind === K.EqualsToken) return undefined;
        owner = receiver.kind === K.ThisKeyword ? staticReceiver ?? itemOf(checker.getTypeAtLocation(receiver).symbol) : staticOwner(access);
        if (!owner?.name || !owner.inherited.has(key) && !owner.accessors.has(key)) return undefined;
        if (!(staticReceiver && receiver.kind === K.ThisKeyword)) {
          const decl = checker.getSymbolAtLocation(access.name)?.valueDeclaration;
          if (owner.inherited.has(key) ? owner.inherited.get(key) !== decl : !owner.implementations.has(decl)) return undefined;
        }
        target = read = emitNode(access, visit);
      }
      if (binary) {
        const op = node.operatorToken.getText(file).slice(0, -1);
        const right = emitNode(node.right, visit);
        if (logical) {
          // Skipping the right operand must also skip creation of an own field.
          const old = fresh('__tsr_previous');
          const test = op === '??' ? `${old} == null` : op === '||' ? `!${old}` : old;
          return `${fresh('__tsr_update')}: { const ${old} = ${read}; if (${test}) { ${target} = ${right}; } }`;
        }
        return op ? `${target} = ${read} ${op} (${right})` : `${target} = ${right}`;
      }
      const dot = target.lastIndexOf('.');
      const helper = owner.increments.get(target.slice(dot + 1));
      if (helper) return `${target.slice(0, dot + 1)}${helper}(${read}, ${node.operator === K.PlusPlusToken ? 1 : -1}, ${ts.isPostfixUnaryExpression(node)})`;
      return undefined;
    }

    function lower(item) {
      // The method's declaring class determines captures and super lookup.
      // Its receiver is always item, including when emitting a base method.
      let home = item;
      const envText = (other, place) => {
        // The environment of local class `other`, from code at `place` (`function`: the
        // function's own code; else a member of `item`, `ctor` its constructor).
        if (place === 'function') return other.envVar;
        let own = place === 'ctor' ? '__tsr_env' : place === 'static' ? 'this' : `this.#__tsr_env_${item.name}`;
        for (let current = item; current !== home; current = baseOf(current)) {
          own += '.' + current.fields.find(field => field.item === baseOf(current)).field;
        }
        if (other === home) return own;
        const field = home.fields.find(entry => entry.item === other);
        return `${own}.${field.field}`;
      };
      const heritageType = item.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      const base = baseOf(item);
      const ctor = item.node.members.find(member => ts.isConstructorDeclaration(member) && member.body);
      const memberPlace = new Map();
      for (const method of item.implementations.keys()) memberPlace.set(method, 'static');
      for (const member of item.node.members) {
        const statik = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
        memberPlace.set(member, ts.isConstructorDeclaration(member) ? 'ctor'
          : statik ? 'static' : ts.isPropertyDeclaration(member) ? 'field' : 'member');
      }
      const placeOf = node => {
        let current = node;
        let crossed = false;
        while (current && !memberPlace.has(current)) {
          if (current !== node && ts.isFunctionLike(current) && !ts.isArrowFunction(current)) crossed = true;
          current = current.parent;
        }
        const place = current ? memberPlace.get(current) : 'function';
        if (crossed && (place === 'member' || place === 'static')) return 'nested';
        return place;
      };
      const superField = (node, place, update = false) => {
        if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== K.SuperKeyword) return undefined;
        const parent = baseOf(home);
        if (!parent?.staticState) return undefined;
        const key = node.name.text;
        const receiver = place === 'function' ? item.envVar : 'this';
        const method = parent.methods.get(key);
        if (method) {
          if (update || !ts.isCallExpression(node.parent) || node.parent.expression !== node) {
            fail(node, 'a local static super method must be called directly');
          }
          return `${receiver}.${item.implementations.get(method)}`;
        }
        const accessor = parent.accessors.get(key);
        if (accessor) {
          const target = `${receiver}.${item.implementations.get(accessor)}`;
          return update ? { owner: item, read: target, target } : target;
        }
        if (!parent.inherited.has(key) && !parent.statics.some(member => member.name.text === key)) return undefined;
        const read = `${envText(parent, place)}.${key}`;
        // Even after shadowing, a compound super assignment still reads
        // from the base. Only the write goes to the current class.
        if (update) return { owner: item, read, target: `${receiver}.${key}` };
        if (written(node)) fail(node, 'unsupported write through a local static super field');
        return read;
      };
      // The cell of a changing variable the class uses, read through its environment.
      const cellCapture = (target, inClass) => {
        if (!inClass || !ts.isIdentifier(target)) return undefined;
        const symbol = checker.getSymbolAtLocation(target);
        const capture = cells.has(symbol) && home.fields?.find(field => field.symbol === symbol);
        if (!capture) return undefined;
        const place = placeOf(target);
        if (place !== 'member' && place !== 'ctor' && !(place === 'static' && item.staticState)) {
          fail(target, `a class in a function can use ${target.text} from the function only in its constructor and instance methods and accessors`);
        }
        return `${envText(home, place)}.${capture.field}`;
      };
      const rewrite = (node, inClass) => {
        if (ts.isPropertyAccessExpression(node) && node.expression.kind === K.SuperKeyword && placeOf(node) === 'static') {
          return superField(node, 'static');
        }
        const cellUpdated = cellUpdate(node, child => emitNode(child, grand => rewrite(grand, inClass)), target => cellCapture(target, inClass));
        if (cellUpdated) return cellUpdated;
        const updated = inheritedUpdate(node, child => rewrite(child, inClass),
          access => placeOf(access) === 'static' && superField(access, 'static', true),
          placeOf(node) === 'static' ? item : undefined);
        if (updated) return updated;
        const owner = staticOwner(node);
        if (owner?.name) return `${envAt(owner, node, inClass)}.${node.name.text}`;
        if (ts.isIdentifier(node)) {
          const parent = node.parent;
          if (ts.isPropertyAccessExpression(parent) && parent.name === node) return undefined;
          if ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isPropertySignature(parent)
            || ts.isMethodSignature(parent)) && parent.name === node) return undefined;
          const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
          const capture = inClass && home.fields?.find(field => field.symbol && field.symbol === symbol);
          if (capture) {
            const place = placeOf(node);
            if (place !== 'member' && place !== 'ctor' && !(place === 'static' && item.staticState)) {
              fail(node, `a class in a function can use ${node.text} from the function only in its constructor and instance methods and accessors`
                + (place === 'nested' ? ' (not in a function expression inside them, whose `this` differs: use an arrow function)' : ''));
            }
            const text = `${envText(home, place)}.${capture.field}${cells.has(symbol) ? '.value' : ''}`;
            return ts.isShorthandPropertyAssignment(parent) ? `${node.text}: ${text}` : text;
          }
          const other = itemOf(symbol);
          if (other?.name && !(ts.isNewExpression(parent) && parent.expression === node)) return other.name;
          return undefined;
        }
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
          const other = itemOf(checker.getSymbolAtLocation(node.expression));
          if (other?.name) {
            const args = (node.arguments ?? []).map(argument => emitNode(argument, child => rewrite(child, inClass)));
            if (other.needsEnv) args.unshift(envAt(other, node, inClass));
            const typeArguments = node.typeArguments ? `<${node.typeArguments.map(type => type.getText(file)).join(', ')}>` : '';
            return `new ${other.name}${typeArguments}(${args.join(', ')})`;
          }
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && ts.isIdentifier(node.right)) {
          const other = itemOf(checker.getSymbolAtLocation(node.right));
          if (other?.needsEnv) {
            const left = node.left;
            if (!stable(left)) fail(left, 'test a variable, `this` or a property of them with instanceof of a class in a function');
            const leftText = emitNode(left, child => rewrite(child, inClass));
            return `(${leftText} instanceof ${other.name} && ${other.name}.${other.envOf}(${leftText}) === ${envAt(other, node, inClass)})`;
          }
        }
        if (inClass && item.needsEnv && ts.isCallExpression(node) && node.expression.kind === K.SuperKeyword && base?.needsEnv) {
          const args = node.arguments.map(argument => emitNode(argument, child => rewrite(child, inClass)));
          args.unshift(envText(base, 'ctor'));
          return `super(${args.join(', ')})`;
        }
        if (inClass && item.needsEnv && node === ctor) return constructorText();
        return undefined;
      };
      const envAt = (other, node, inClass) => {
        if (!inClass) return other.envVar;
        const place = placeOf(node);
        if (place !== 'member' && place !== 'ctor' && !(place === 'static' && item.staticState)) {
          fail(node, 'a class in a function can construct or test classes of the function only in its constructor and instance methods and accessors');
        }
        return envText(other, place);
      };

      // A field that reads a capture needs the constructor's environment
      // argument. Move it and subsequent initializers together so their side
      // effects still run in order, immediately after super and before user code.
      const deferred = new Map();
      const assignments = [];
      // Hooks can observe undefined and each other's writes before tsc
      // assigns the arguments to their corresponding parameter properties.
      const properties = new Map();
      const propertyFields = [];
      const pending = [];
      const copies = [];
      if (item.hooks.size && ctor) for (const param of ctor.parameters) {
        if (!ts.isParameterPropertyDeclaration(param, ctor)) continue;
        if (!ts.isIdentifier(param.name)) fail(param, 'a parameter property needs an identifier');
        const name = param.name.text;
        const type = param.type ? emitNode(param.type, child => rewrite(child, true))
          : checker.typeToString(checker.getTypeAtLocation(param.name), param, ts.TypeFormatFlags.NoTruncation);
        const modifiers = ts.getModifiers(param).map(m => m.getText()).join(' ');
        properties.set(name, { type });
        propertyFields.push(`${modifiers} ${name}: ${type}${param.questionToken ? ' | undefined' : ''};`);
        copies.push(`this.${name} = ${name};`);
      }
      const lastField = item.node.members.filter(m => memberPlace.get(m) === 'field').at(-1);
      function checkConstructorScope(node) {
        if (!ctor) return;
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
          const local = checker.resolveName(node.text, ctor.body, ts.SymbolFlags.Value, false)?.valueDeclaration;
          if (local && local.getSourceFile() === file && local.pos >= ctor.pos && local.end <= ctor.end) {
            fail(node, 'a constructor local would shadow a name in a captured field initializer');
          }
        }
        ts.forEachChild(node, checkConstructorScope);
      }
      let fieldsStarted = false;
      const initializer = child => {
        if (ts.isPropertyAccessExpression(child) && child.expression.kind === K.ThisKeyword
            && (!fieldsStarted || nativeFields)) {
          const property = properties.get(child.name.text);
          if (property) {
            if (!property.slot) {
              property.slot = fresh('__tsr_pending_' + child.name.text);
              pending.push(`let ${property.slot}: ${property.type} | undefined = undefined;`);
            }
            if (!fieldsStarted && written(child)) property.reset = true;
            return property.slot;
          }
        }
        return rewrite(child, true);
      };
      if (item.captures.length || item.hooks.size) for (const member of item.node.members) {
        // The decorator pass positioned each initializer at its execution
        // point. Until the last field, only direct field operations are safe.
        if (item.hooks.has(member)) {
          if (properties.size || lastField && member.pos < lastField.pos) {
            checkConstructorScope(member.body);
            memberPlace.set(member, 'ctor');
            deferred.set(member, '');
            assignments.push(emitNode(member.body, initializer));
          } else assignments.push(`this.${member.name.text}();`);
          continue;
        }
        if (memberPlace.get(member) !== 'field') continue;
        // Downlevel emit also writes the arguments after method decorators
        // and before field initializers. Native fields only reserve the keys.
        if (!fieldsStarted) {
          if (!nativeFields) assignments.push(...copies);
          else for (const property of properties.values()) {
            if (property.reset) assignments.push(`${property.slot} = undefined;`);
          }
        }
        fieldsStarted = true;
        if (!member.initializer) continue;
        const readsCapture = node => ts.isIdentifier(node) && item.captures.some(c => c.symbol === (
          ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node))) || ts.forEachChild(node, readsCapture);
        if (!properties.size && !assignments.length && !readsCapture(member.initializer)) continue;
        if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
          fail(member, 'a field initialized from a capture needs an identifier name');
        }
        checkConstructorScope(member.initializer);
        memberPlace.set(member, 'ctor');
        const type = member.type ? emitNode(member.type, child => rewrite(child, true))
          : checker.typeToString(checker.getTypeAtLocation(member.name), member, ts.TypeFormatFlags.NoTruncation);
        const modifiers = (member.modifiers ?? []).map(m => m.getText() + ' ').join('');
        deferred.set(member, `${modifiers}${member.name.getText()}: ${type};`);
        assignments.push(`this.${member.name.getText()} = ${emitNode(member.initializer, initializer)};`);
      }
      // The constructor takes the environment first and keeps it once the object exists.
      // A decorated last field leaves an initializer queue in the constructor.
      // In that case tsc repeats even downlevel parameter copies after it.
      if (nativeFields || !fieldsStarted || [...item.hooks].some(m => instanceHooks.get(m.name.text).finalFieldDecorated)) {
        assignments.push(...copies);
      }
      const keep = [`this.#__tsr_env_${item.name} = __tsr_env;`, ...pending, ...assignments].join(' ');
      function constructorText() {
        const parameters = ctor.parameters.map(parameter => emitNode(parameter, child =>
          properties.size && parameter.modifiers?.includes(child) ? '' : rewrite(child, true)));
        parameters.unshift(`__tsr_env: ${item.envClass}`);
        const statements = ctor.body.statements;
        const superCall = heritageType && statements.find(statement => ts.isExpressionStatement(statement)
          && ts.isCallExpression(statement.expression) && statement.expression.expression.kind === K.SuperKeyword);
        if (heritageType && !superCall) fail(ctor, 'a constructor of a class in a function must call super(...) as a statement');
        const body = statements.map(statement => {
          const text = emitNode(statement, child => rewrite(child, true));
          return statement === superCall ? `${text} ${keep}` : text;
        });
        if (!heritageType) body.unshift(keep);
        const modifiers = (ctor.modifiers ?? []).map(modifier => modifier.getText(file) + ' ').join('');
        return `${modifiers}constructor(${parameters.join(', ')}) {\n    ${body.join('\n    ')}\n  }`;
      }

      const heritage = (item.node.heritageClauses ?? []).map(clause => emitNode(clause, child => rewrite(child, true))).join(' ');
      const members = item.node.members.filter(member => !ts.isClassStaticBlockDeclaration(member)
        && (!item.staticState || !isStaticMember(member)))
        .map(member => deferred.get(member) ?? emitNode(member, child => rewrite(child, true)));
      if (item.needsEnv) {
        if (!ctor) members.unshift(implicitConstructor());
        members.unshift(`#__tsr_env_${item.name}!: ${item.envClass};`, ...propertyFields);
        members.push(`static ${item.envOf}(value: ${item.name}): ${item.envClass} { return value.#__tsr_env_${item.name}; }`);
      }
      let topLevel = item.node;
      while (!ts.isSourceFile(topLevel.parent)) topLevel = topLevel.parent;
      const at = topLevel.getStart(file);
      let text = `class ${item.name} ${heritage} {\n  ${members.join('\n  ')}\n}\n`;
      if (item.needsEnv) {
        const fields = item.fields.map(field => `${field.field}: ${field.item ? field.item.envClass : field.type};`).join(' ');
        const parameters = item.fields.map(field => `${field.field}: ${field.item ? field.item.envClass : field.type}`).join(', ');
        const assigned = item.fields.map(field => `this.${field.field} = ${field.field};`).join(' ');
        const methods = [];
        for (const [member, name] of item.implementations) {
          home = hoisted.get(member.parent);
          methods.push(emitNode(member, child => {
            if (child.kind === K.StaticKeyword || child.kind === K.OverrideKeyword) return '';
            if (child === member.name) return name;
            return rewrite(child, true);
          }));
        }
        home = item;
        const inherited = [];
        for (const [key, member] of item.inherited) {
          const type = checker.typeToString(checker.getTypeAtLocation(member.name), item.statement, ts.TypeFormatFlags.NoTruncation);
          const parent = item.fields.find(field => field.item === base).field;
          const slot = fresh('__tsr_own_' + key);
          // Keep presence separate from the value: explicitly assigning
          // undefined also hides later updates to the base's property.
          inherited.push(`#${slot} = false; #${slot}_value?: ${type};
            get ${key}(): ${type} { return this.#${slot} ? this.#${slot}_value as ${type} : this.${parent}.${key}; }
            set ${key}(value: ${type}) { this.#${slot}_value = value; this.#${slot} = true; }`);
        }
        for (const [key, helper] of item.increments) {
          inherited.push(`${helper}(old: number, delta: number, post: boolean): number {
            const next = old + delta; this.${key} = next; return post ? old : next;
          }`);
        }
        text = `class ${item.envClass} { ${fields} constructor(${parameters}) { ${assigned} } ${inherited.join('\n')} ${methods.join('\n')} }\n` + text;
      }
      edits.get(file).push({ start: at, end: at, text, order: 0 });
      // Run static fields and blocks where the declaration ran. Earlier fields
      // are locals until the last field completes, then the environment owns
      // them and later blocks can call methods on the initialized class.
      const initialization = [];
      const ready = new Map();
      const materialize = () => {
        if (!item.needsEnv) return;
        const values = item.fields.map(field => field.member ? ready.get(field.field) : cells.has(field.symbol) ? cells.get(field.symbol).name
          : field.item ? field.item.envVar : field.name);
        initialization.push(`const ${item.envVar} = new ${item.envClass}(${values.join(', ')});`);
      };
      // In `const C = class Inner { ... }`, Inner and this are available
      // during static initialization, but C remains in its temporal dead zone.
      // TypeScript catches direct reads, not reads hidden behind method calls.
      function checkClassBinding(source, entry) {
        if (!ts.isClassExpression(item.node) || item.returned) return;
        const seen = new Set();
        function inspect(member) {
          if (seen.has(member)) return;
          seen.add(member);
          function scan(child) {
            if (ts.isIdentifier(child) && !isTypePosition(child) && checker.getSymbolAtLocation(child) === item.symbol) {
              fail(source, `a local class expression cannot access ${item.binding.text} before its binding is initialized; use the inner class name`);
            }
            if (ts.isPropertyAccessExpression(child)) {
              const decl = checker.getSymbolAtLocation(child.name)?.valueDeclaration;
              if (isStaticMember(member) && child.expression.kind === K.ThisKeyword && item.methods.has(child.name.text)) {
                inspect(item.methods.get(child.name.text));
              } else if (decl?.parent === item.node || item.implementations.has(decl)) inspect(decl);
            }
            if (ts.isNewExpression(child) && ts.isIdentifier(child.expression)
                && itemOf(checker.getSymbolAtLocation(child.expression)) === item) inspectConstruction();
            ts.forEachChild(child, scan);
          }
          ts.forEachChild(member, scan);
        }
        function inspectConstruction() {
          for (const member of item.node.members) {
            if (ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member) && !isStaticMember(member)) inspect(member);
          }
        }
        if (entry) inspect(entry);
        else inspectConstruction();
      }
      const initial = node => {
        const full = ready.size === item.statics.length;
        const updated = inheritedUpdate(node, initial, access => {
          if (!full) fail(access, 'a local static block can write through super only after all fields are initialized');
          return superField(access, 'function', true);
        }, item);
        if (updated) return updated;
        if (ts.isPropertyAccessExpression(node) && node.expression.kind === K.SuperKeyword && base?.accessors.has(node.name.text)) {
          if (!full) fail(node, 'a local static block can use a super accessor only after all fields are initialized');
          checkClassBinding(node, base.accessors.get(node.name.text));
        }
        if (ts.isPropertyAccessExpression(node) && node.expression.kind === K.SuperKeyword && base?.methods.has(node.name.text)) {
          if (!full) fail(node, 'a local static block can call a super method only after all fields are initialized');
          checkClassBinding(node, base.methods.get(node.name.text));
        }
        const inherited = superField(node, 'function');
        if (inherited) return inherited;
        const construct = ts.isNewExpression(node) && node.expression;
        const test = ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && node.right;
        const target = construct || test;
        if (target && ts.isIdentifier(target) && itemOf(checker.getSymbolAtLocation(target)) === item) {
          if (!full) fail(node, 'a local class cannot be constructed or tested before all static fields are initialized');
          if (construct) checkClassBinding(node);
        }
        if (full && ts.isClassExpression(item.node) && ts.isPropertyAccessExpression(node)) {
          const decl = checker.getSymbolAtLocation(node.name)?.valueDeclaration;
          if (item.implementations.has(decl) || decl?.parent === item.node && ts.isMethodDeclaration(decl)) checkClassBinding(node, decl);
        }
        if (ts.isPropertyAccessExpression(node) && (node.expression.kind === K.ThisKeyword
            || ts.isIdentifier(node.expression) && itemOf(checker.getSymbolAtLocation(node.expression)) === item)) {
          const key = node.name.text;
          for (let parent = node.parent; parent !== item.node; parent = parent.parent) {
            if (!ts.isFunctionLike(parent)) continue;
            if (!full) fail(node, 'a closure cannot capture local static state before all fields are initialized');
            if (node.expression.kind === K.ThisKeyword && !ts.isArrowFunction(parent)) {
              fail(node, 'use an arrow function to capture this in a local static block');
            }
          }
          const member = item.node.members.find(member => isStaticMember(member) && member.name.text === key);
          if (full && (member || item.inherited.has(key) || item.methods.has(key) || item.accessors.has(key))) {
            return `${item.staticState ? item.envVar : item.name}.${key}`;
          }
          if (item.inherited.has(key) && !written(node)) return `${base.envVar}.${key}`;
          if (ready.has(key)) return ready.get(key);
          fail(node, 'a local static initializer can access only earlier static fields until all fields are initialized');
        }
        if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword || ts.isIdentifier(node)
            && itemOf(checker.getSymbolAtLocation(node)) === item && !isTypePosition(node)) {
          fail(node, 'a local static initializer cannot use the class as a value');
        }
        return outside(node, initial);
      };
      if (!item.statics.length) materialize();
      for (const member of item.node.members) {
        if (ts.isClassStaticBlockDeclaration(member)) {
          // Keep block-local declarations scoped independently, including
          // repeated names in different initializers of the same class.
          initialization.push(`${fresh('__tsr_static_block')}: ${emitNode(member.body, initial)}`);
        } else if (item.statics.includes(member)) {
          const field = item.fields.find(entry => entry.member === member);
          const local = fresh(`__tsr_${item.binding.text}_${field.field}`);
          initialization.push(`let ${local}: ${field.type} = ${emitNode(member.initializer, initial)};`);
          ready.set(field.field, local);
          if (ready.size === item.statics.length) materialize();
        }
      }
      if (item.returned) initialization.push(`return ${item.envVar};`);
      if (item.returned && !ts.isReturnStatement(item.returned)) initialization.unshift('{'), initialization.push('}');
      edits.get(file).push(initialization.length
        ? { start: item.statement.getStart(file), end: item.statement.end, text: initialization.join('\n') }
        : blank(file.text, item.statement.getStart(file), item.statement.end));

      // Without a constructor: one taking the environment and the base class's arguments.
      function implicitConstructor() {
        if (!heritageType) return `constructor(__tsr_env: ${item.envClass}) { ${keep} }`;
        const baseType = checker.getTypeAtLocation(heritageType.expression);
        const signatures = baseType.getConstructSignatures();
        if (signatures.length !== 1) fail(heritageType, 'the base of a class in a function using the function\'s variables must have exactly one constructor signature');
        const signature = signatures[0];
        const declared = signature.getDeclaration();
        if (signature.hasRestParameter?.() || declared && declared.parameters.some(parameter => parameter.dotDotDotToken)) {
          fail(heritageType, 'the base of a class in a function using the function\'s variables cannot take rest parameters');
        }
        const baseName = base ? base.name : heritageType.expression.getText(file);
        const offset = base?.needsEnv ? 1 : 0;
        const count = signature.getParameters().length;
        const parameters = Array.from({ length: count }, (_, index) =>
          `__tsr_c${index}${index >= signature.minArgumentCount ? '?' : ''}: ConstructorParameters<typeof ${baseName}>[${index + offset}]`);
        const args = parameters.map((_, index) => `__tsr_c${index}`);
        if (base?.needsEnv) args.unshift(envText(base, 'ctor'));
        return `constructor(__tsr_env: ${item.envClass}${parameters.map(parameter => ', ' + parameter).join('')}) { super(${args.join(', ')}); ${keep} }`;
      }
    }

    function whyNot(item) {
      const { node } = item;
      if (node.typeParameters?.length) return 'it is generic';
      if (found.some(other => other !== node && other.pos >= node.pos && other.end <= node.end)) return 'it declares a class in itself';
      if (ts.canHaveDecorators(node) && ts.getDecorators(node)?.length) return 'it is decorated';
      for (const member of node.members) {
        if (isStaticMember(member)) {
          if (!member.name || !ts.isIdentifier(member.name)) return 'it has a non-identifier static member';
          if (!ts.isMethodDeclaration(member) && !ts.isAccessor(member) && !(ts.isPropertyDeclaration(member) && member.initializer)) {
            return 'it has an unsupported static member';
          }
        }
        if (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length) return 'it is decorated';
        if (member.name && ts.isComputedPropertyName(member.name)) return 'it has computed member names';
      }
      // Captures: names declared in the enclosing functions; and the local classes it uses.
      let problem;
      (function visit(node) {
        if (problem) return;
        // Static initializers stay at the declaration site. They need no captures.
        if (item.statics.includes(node) || ts.isClassStaticBlockDeclaration(node)) return;
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
            && !(ts.isQualifiedName(node.parent) && node.parent.right === node)
            && !((ts.isPropertyAssignment(node.parent) || ts.isClassElement(node.parent) || ts.isMethodSignature(node.parent)
              || ts.isPropertySignature(node.parent)) && node.parent.name === node)) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
          const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
          const other = itemOf(symbol);
          if (other) {
            if (other !== item && !isTypePosition(node)) item.uses.add(other);
          } else if (declaration && declaration.getSourceFile() === file && !(declaration.pos >= item.node.pos && declaration.end <= item.node.end)
              && !ts.isSourceFile(scopeOf(declaration)) && !isTypePosition(node)) {
            if (!item.captures.some(capture => capture.symbol === symbol)) {
              const reason = captureProblem(symbol, declaration, item);
              if (reason) problem = reason;
              else {
                const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
                item.captures.push({ symbol, name: node.text, type: cells.get(symbol)?.className
                  ?? checker.typeToString(type, item.statement, ts.TypeFormatFlags.NoTruncation) });
              }
            }
          } else if (declaration && !ts.isSourceFile(scopeOf(declaration)) && declaration.getSourceFile() === file
              && ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration ?? node) && !ts.isSourceFile(declaration.parent)) {
            problem = `it uses the type ${node.text} declared in the function`;
          }
        }
        ts.forEachChild(node, visit);
      })(node);
      if (problem) return problem;
      // Uses of the class: constructed, extended by another local class, tested by instanceof,
      // static methods called, or named as a type.
      let misuse;
      (function visit(node) {
        if (misuse || node === item.statement) return;
        if (ts.isIdentifier(node) && itemOf(valueSymbol(node)) === item) {
          const parent = node.parent;
          const constructed = ts.isNewExpression(parent) && parent.expression === node;
          const extended = ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent);
          const staticCall = ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent)
            && parent.parent.expression === parent;
          const tested = ts.isBinaryExpression(parent) && parent.right === node && parent.operatorToken.kind === K.InstanceOfKeyword;
          if (tested) item.instanceofs.push(parent);
          const described = describes(item, node);
          if (!isTypePosition(node) && !constructed && !extended && !staticCall && !tested && !staticOwner(parent) && !described) {
            // The class as a value: its environment, which stands for the class each run makes.
            if (passedOn(node) && !ts.findAncestor(node.parent, ancestor => ancestor === item.node)) item.values.add(node);
            else misuse = node;
          }
        }
        ts.forEachChild(node, visit);
      })(scopeOf(item.statement));
      // Inside the class itself too.
      (function visit(node) {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && ts.isIdentifier(node.right)
            && itemOf(checker.getSymbolAtLocation(node.right)) === item) item.instanceofs.push(node);
        ts.forEachChild(node, visit);
      })(item.node);
      if (misuse) return 'it is used as a value (each run of its declaration makes a new class)';
      // Values of the class elsewhere (`const Made = make(); new Made()`).
      const misused = `a class in a function used as a value can only be constructed, tested with instanceof, read for its static members, kept in a variable, returned, put in an object literal or compared`;
      for (const site of valueSites.get(node) ?? []) {
        if (itemOf(checker.getSymbolAtLocation(site)) === item) continue;
        if (site.getSourceFile() !== file) fail(site, 'a class in a function cannot be used as a value in another module');
        if ([...hoisted.keys()].some(other => site.pos >= other.pos && site.end <= other.end)) fail(site, 'a class in a function cannot be used as a value inside a class in a function');
        let outer = site;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const parent = outer.parent;
        if (ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent)) {
          fail(site, 'extends must name a class declared in the compiled modules (a class in a function used as a value is unsupported)');
        }
        if (describes(item, outer)) continue;
        if (ts.isNewExpression(parent) && parent.expression === outer) item.valueNews.add(parent);
        else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.right === outer) {
          if (!stable(parent.left) || !stable(site)) fail(parent, 'instanceof of a class in a function used as a value needs a variable, `this` or a property of them on both sides');
          item.valueTests.add(parent);
          item.instanceofs.push(parent);
        } else if (ts.isPropertyAccessExpression(parent) && parent.expression === outer) {
          const key = parent.name.text;
          if (!item.staticState || !(item.inherited.has(key) || item.methods.has(key) || item.accessors.has(key)
              || item.statics.some(member => member.name.text === key))) fail(parent.name, misused);
        } else if (!passedOn(outer)) fail(site, misused);
      }
      return undefined;
    }

    // `C.name` and `typeof C` of a class value held by a variable, `this` or a property of them,
    // or made by a call (`kennel('!').name`), which runs first: the declaration's name and
    // 'function', for every class the declaration makes.
    function describes(item, node) {
      const parent = node.parent;
      let evaluated = false;
      if (!stable(node)) {
        // An expression with effects (a call making the class) runs, and then gives the same.
        let inner = node;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (!ts.isCallExpression(inner) && !ts.isNewExpression(inner)) return false;
        evaluated = true;
      }
      if (evaluated && (ts.isTypeOfExpression(parent) || ts.isPropertyAccessExpression(parent) && parent.expression === node)) item.evaluated.add(parent);
      if (ts.isTypeOfExpression(parent)) {
        item.typeofs.add(parent);
        return true;
      }
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'name'
          && !written(parent) && !item.node.members.some(member => isStaticMember(member) && member.name?.text === 'name')) {
        item.nameReads.add(parent);
        return true;
      }
      return false;
    }

    // Why a value of `type` cannot be a field of a class outside the function.
    function localTypeProblem(type, name) {
      const scoped = scopedType(checker, type);
      return scoped && `it uses ${name}, whose type names ${scoped}, known only in the function`;
    }

    // Why the class cannot hold `symbol` (declared in an enclosing function) in its environment.
    function captureProblem(symbol, declaration, item) {
      const name = symbol.name;
      if (ts.isFunctionDeclaration(declaration)) {
        // A function declared in the function exists before the class does, and is the same function
        // for the whole run.
        if (declaration.typeParameters || declaration.asteriskToken) return `it uses the generic or generator function ${name}`;
        if (symbol.declarations.length > 1) return `it uses the overloaded function ${name}`;
        if (isAssigned(checker, symbol, scopeOf(declaration))) return `it uses ${name}, a function the program assigns`;
        return localTypeProblem(checker.getTypeOfSymbolAtLocation(symbol, declaration), name);
      }
      if (!(ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) && !(ts.isParameter(declaration) && ts.isIdentifier(declaration.name))) {
        return `it uses ${name} from the function, which is not a variable or parameter`;
      }
      if (declaration.getStart(file) > item.statement.getStart(file) && ts.isVariableDeclaration(declaration)) {
        return `it uses ${name}, declared after the class`;
      }
      const scope = scopeOf(declaration);
      const list = declaration.parent;
      // Where the variable lives: a binding of a `for (let ...)` head or a `for...of` and
      // `for...in` with let or const is made again for each iteration.
      const lexical = ts.isVariableDeclarationList(list) && list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const);
      const binding = ts.isParameter(declaration) ? declaration.parent
        : lexical && ts.isVariableStatement(list.parent) ? list.parent.parent
          : lexical && (ts.isForStatement(list.parent) || ts.isForOfStatement(list.parent) || ts.isForInStatement(list.parent)) ? list.parent
            : scope;
      const iteration = node => ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)
        || ts.isWhileStatement(node) || ts.isDoStatement(node);
      const classStart = item.statement.getStart(file);
      const inClassRun = node => node.getStart(file) <= classStart && node.end >= item.statement.end;
      // A write that runs only before the declaration does: before it in the function's own
      // code (not in a closure, which may run later), and not in a loop that also runs the
      // declaration again within the variable's binding. For a loop's own binding, the update
      // in its head changes the next iteration's copy, not the one the class keeps.
      const before = node => node.end <= classStart && scopeOf(item.statement) === scope
        && ts.findAncestor(node.parent, ancestor => ancestor !== node && ts.isFunctionLike(ancestor)) === scope
        && !ts.findAncestor(node.parent, ancestor => ancestor === binding ? 'quit' : iteration(ancestor) && inClassRun(ancestor));
      // `changed`: the variable or its contents (`xs.push(1)`, `xs[0] = 1`) are written after the
      // declaration runs; `rebound`: the variable itself is.
      let changed = false;
      let rebound = false;
      (function visit(node) {
        if (rebound) return;
        if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol && (written(node) || assignedByPattern(node)) && !before(node)) {
          changed = true;
          let target = node;
          while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
          const parent = target.parent;
          if (assignedByPattern(node) || ts.isBinaryExpression(parent) && parent.left === target
              || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) rebound = true;
        }
        ts.forEachChild(node, visit);
      })(scope);
      const owner = ts.isParameter(declaration) ? declaration.parent : undefined;
      // A `let` without an initializer starts as undefined, which its type must hold.
      const startsUndefined = !declaration.initializer && ts.isVariableDeclaration(declaration)
        && (checker.getTypeOfSymbolAtLocation(symbol, declaration).isUnion() ? checker.getTypeOfSymbolAtLocation(symbol, declaration).types : [checker.getTypeOfSymbolAtLocation(symbol, declaration)])
          .some(t => t.flags & ts.TypeFlags.Undefined);
      const cellable = ts.isVariableDeclaration(declaration) ? (Boolean(declaration.initializer) || startsUndefined) && ts.isVariableDeclarationList(list)
          && list.flags & ts.NodeFlags.Let && list.declarations.length === 1 && ts.isVariableStatement(list.parent)
          && (ts.isBlock(list.parent.parent) || ts.isCaseClause(list.parent.parent) || ts.isDefaultClause(list.parent.parent))
        : !declaration.dotDotDotToken && owner?.body && ts.isBlock(owner.body);
      const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      const plain = t => t.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.Undefined | ts.TypeFlags.Null)
        || Boolean(t.getSymbol()?.declarations?.some(other => ts.isClassDeclaration(other) && ts.isSourceFile(other.parent)));
      const parts = type.isUnion() ? type.types : [type];
      // A variable holding an array or object that is never assigned again (also a local
      // decorator factory's argument, src/decorators.mjs): the class holds the same array or
      // object, as a closure does, and sees the changes made to it.
      const shared = t => checker.isArrayType(t) || checker.isTupleType(t)
        || Boolean(t.flags & ts.TypeFlags.Object && t.getSymbol()?.flags & (ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral))
        || ['Map', 'Set'].includes(t.getSymbol()?.name) && Boolean(t.getSymbol().declarations?.every(other => other.getSourceFile().isDeclarationFile));
      if (!rebound && parts.some(shared) && parts.every(t => plain(t) || shared(t))) return undefined;
      if (changed && !cellable) return `it uses ${name} from the function, which changes`;
      // Any other value (an object, a collection, a function): the environment or the cell holds
      // the same one, as the variable does, when its type can be written outside the function.
      if (!parts.every(plain)) {
        const problem = localTypeProblem(type, name);
        if (problem) return problem;
      }
      if (changed && !cells.has(symbol)) {
        const text = checker.typeToString(checker.getBaseTypeOfLiteralType(type), declaration, ts.TypeFormatFlags.NoTruncation);
        // (`__tsr_m...` names are the emitter's.)
        cells.set(symbol, { declaration, type: text, name: fresh(`__tsr_local_${name.replace(/^_+/u, '')}_cell`), className: fresh(`${name}_cell`) });
      }
      return undefined;
    }
  }
}

// Whether an expression in `scope` assigns the variable `symbol`.
function isAssigned(checker, symbol, scope) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol && (written(node) || assignedByPattern(node))) found = true;
    else ts.forEachChild(node, visit);
  })(scope);
  return found;
}

// The first type parameter, or type declared in a function, that the written form of `type` names.
function scopedType(checker, type) {
  const seen = new Set();
  const scoped = declaration => declaration && !ts.isSourceFile(scopeOf(declaration));
  const visit = type => {
    if (!type || seen.has(type)) return undefined;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) return type.symbol?.name ?? 'T';
    if (type.aliasSymbol) {
      if (type.aliasSymbol.declarations?.some(scoped)) return type.aliasSymbol.name;
      return visitAll(type.aliasTypeArguments);
    }
    if (type.isUnionOrIntersection()) return visitAll(type.types);
    if (!(type.flags & ts.TypeFlags.Object)) return undefined;
    const named = type.symbol?.declarations?.some(declaration => ts.isInterfaceDeclaration(declaration)
      || ts.isClassLike(declaration) || ts.isEnumDeclaration(declaration));
    if (named || checker.isArrayType(type) || checker.isTupleType(type)) {
      if (named && type.symbol.declarations.some(scoped)) return type.symbol.name;
      return type.target ? visitAll(checker.getTypeArguments(type)) : undefined;
    }
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      if (signature.typeParameters) continue;
      const found = visitAll(signature.getParameters().map(parameter => checker.getTypeOfSymbol(parameter)))
        ?? visit(signature.getReturnType());
      if (found) return found;
    }
    return visitAll(type.getProperties().map(property => checker.getTypeOfSymbol(property)));
  };
  const visitAll = types => {
    for (const part of types ?? []) {
      const found = visit(part);
      if (found) return found;
    }
    return undefined;
  };
  return visit(type);
}

// Whether an identifier is assigned as part of a destructuring pattern or by for...in/of.
function assignedByPattern(node) {
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)
        || ts.isShorthandPropertyAssignment(parent) || ts.isParenthesizedExpression(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === current
        || ts.isObjectLiteralExpression(parent)) {
      current = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === current) return current !== node;
    return (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === current;
  }
}

// Where a class value is only passed on: kept in a variable, returned, put in an object literal
// or compared.
function passedOn(node) {
  const parent = node.parent;
  return ts.isReturnStatement(parent)
    || ts.isVariableDeclaration(parent) && parent.initializer === node && !parent.type && ts.isIdentifier(parent.name)
    || ts.isPropertyAssignment(parent) && parent.initializer === node && ts.isObjectLiteralExpression(parent.parent)
    || ts.isShorthandPropertyAssignment(parent)
    || ts.isArrowFunction(parent) && parent.body === node
    || ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind);
}

// The expressions whose value is a class declared in a function (`typeof Item`), by class.
function classValueSites(checker, files) {
  const sites = new Map();
  // Only programs declaring classes in functions have such values.
  const local = [...files].some(file => /\bclass\b/u.test(file.text) && (function visit(node, inFunction) {
    if (inFunction && ts.isClassLike(node)) return true;
    return ts.forEachChild(node, child => visit(child, inFunction || ts.isFunctionLike(node))) ?? false;
  })(file, false));
  if (!local) return sites;
  for (const file of files) {
    if (!/\bclass\b/u.test(file.text)) continue;
    (function visit(node) {
      if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isCallExpression(node) || ts.isElementAccessExpression(node))
          && !isTypePosition(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(node.parent && ts.isDeclaration(node.parent) && node.parent.name === node)
          && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
        const type = checker.getTypeAtLocation(node);
        const declaration = type.getConstructSignatures().length ? type.symbol?.valueDeclaration : undefined;
        if (declaration && ts.isClassLike(declaration) && ts.findAncestor(declaration.parent, ancestor => ts.isFunctionLike(ancestor))) {
          if (!sites.has(declaration)) sites.set(declaration, []);
          sites.get(declaration).push(node);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return sites;
}

function isTypePosition(node) {
  const parent = node.parent;
  return ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)
    || ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent) && parent.parent.token === K.ImplementsKeyword;
}

function stable(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
  return ts.isPropertyAccessExpression(node) && stable(node.expression);
}

function scopeOf(node) {
  let current = node.parent;
  while (current && !ts.isFunctionLike(current) && !ts.isSourceFile(current) && !ts.isClassStaticBlockDeclaration(current)) {
    current = current.parent;
  }
  return current;
}
