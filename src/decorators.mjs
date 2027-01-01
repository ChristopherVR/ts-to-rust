// Decorators: TC39 standard decorators (TypeScript 5's default) and `experimentalDecorators`,
// chosen by the project's tsconfig as tsc chooses.
//
// A decorated class is defined while its module loads, and modules load at compile time (see
// src/const-eval.mjs): the compiler runs the modules as tsc emits them, decorators included,
// in the deterministic context, so every decorator expression, decorator call, initializer
// added with `addInitializer` that runs as the class is defined, and change it makes to module
// data or static fields happens in exactly the order tsc's output runs it. The instrumented
// run records what each decorator returned.
//
// What remains for run time is what the decorators left on the class: methods, getters and
// setters they replaced, initializer functions for instance fields and accessors, and
// initializers for each new instance. Each such function is one written in the compiled
// modules (a function expression, arrow, function declaration or object literal method),
// identified in the run, together with the values its closure captured. The compiler writes
// the class again with those functions specialized into members (the decorator's `target`
// becomes the original member under another name, a captured `context.name` or other primitive
// becomes a literal, a captured variable the functions change becomes module state), and the
// rewritten program is checked and compiled as usual. Anything else fails closed.
import ts from 'typescript';
import { perConversion } from './conversion-state.mjs';
import { moduleLinks, runModules, transpileForEvaluation } from './const-eval.mjs';
import { applyEdits, blank, emitNode } from './source-edits.mjs';
import { afterImports } from './rewrite-imports.mjs';

const K = ts.SyntaxKind;

// Unlike module decorators, local decorators cannot be evaluated once and
// snapshotted. Specialize simple standard decorators on their fixed metadata,
// leaving the actual calls in static blocks and field initializers.
export function lowerLocalDecorators({ checker, files, edits, runtimeNodes, decoratorNodes, importer, fresh, fail, instanceHooks = new Map(), scriptTarget }) {
  let changed = false;
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassDeclaration(node) && node.name && ts.isBlock(node.parent)
          && ts.findAncestor(node, ts.isFunctionLike)) lower(node, node.name.text);
      if (ts.isClassExpression(node) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
          && ts.isVariableStatement(node.parent.parent.parent) && ts.isBlock(node.parent.parent.parent.parent)
          && ts.findAncestor(node, ts.isFunctionLike)) lower(node, node.name?.text ?? node.parent.name.text);
      ts.forEachChild(node, visit);
    })(file);

    function lower(node, name) {
      const calls = [];
      let storageOwner = node.name?.text;
      const lastField = node.members.findLast(m => ts.isPropertyDeclaration(m)
        && !m.modifiers?.some(mod => mod.kind === K.StaticKeyword));
      const finalFieldDecorated = !!(lastField && ts.getDecorators(lastField)?.length);
      const after = [];
      const factories = [];
      // tsc applies static methods, instance methods, static fields, instance
      // fields, then the class. Each decorator list runs bottom to top.
      for (const field of [false, true]) for (const stat of [true, false]) {
        for (const member of node.members) {
          const accessor = member.modifiers?.some(m => m.kind === K.AccessorKeyword);
          if ((ts.isPropertyDeclaration(member) && !accessor) !== field || !!member.modifiers?.some(m => m.kind === K.StaticKeyword) !== stat) continue;
          const decorators = ts.canHaveDecorators(member) && ts.getDecorators(member);
          if (!decorators?.length && !accessor) continue;
          const kind = accessor ? 'accessor' : field ? 'field' : ts.isMethodDeclaration(member) ? 'method'
            : ts.isGetAccessorDeclaration(member) ? 'getter' : ts.isSetAccessorDeclaration(member) ? 'setter' : undefined;
          if (!kind || !ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
            fail(member, 'a decorated local member needs an identifier or #private name');
          }
          apply(member, decorators ?? [], { kind, name: member.name.text, static: stat, private: ts.isPrivateIdentifier(member.name) });
        }
      }
      apply(node, ts.getDecorators(node) ?? [], { kind: 'class', name });
      if (factories.length) {
        // Decorator expressions run in source order, before any application.
        const statement = ts.isClassDeclaration(node) ? node : node.parent.parent.parent;
        if (ts.isVariableStatement(statement) && (statement.declarationList.declarations.length !== 1
            || !(statement.declarationList.flags & ts.NodeFlags.Const))) {
          fail(node, 'a decorated local class expression needs its own const declaration');
        }
        const at = statement.getStart(file);
        const text = factories.sort((a, b) => a.pos - b.pos).map(f => f.text).join('\n');
        edits.get(file).push({ start: at, end: at, text: text + '\n' });
      }
      if (calls.length) edits.get(file).push({ start: node.members.pos, end: node.members.pos, text: ` static { ${calls.join(' ')} } `, order: -2 });
      if (after.length) edits.get(file).push({ start: node.members.end, end: node.members.end, text: ` static { ${after.join(' ')} } `, order: 2 });

      function apply(target, decorators, metadata) {
        const initializers = [];
        const wrappers = [];
        const accessor = metadata.kind === 'accessor';
        const type = accessor && (target.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(target.name)));
        const statik = metadata.static ? 'static ' : '';
        const storage = accessor && (metadata.static ? '' : '#') + fresh('tsr_storage_' + metadata.name.replace('#', ''));
        const methods = [];
        const current = {};
        if (accessor) {
          if (!target.initializer) fail(target, 'a local accessor field needs an initial value');
          current.get = fresh('__tsr_get');
          current.set = fresh('__tsr_set');
          // TypeScript binds static auto-accessor storage to the declaring
          // class. An inherited decorator wrapper still gets the receiver.
          if (metadata.static && !storageOwner) {
            // With native private fields tsc can emit an unbound temporary
            // for anonymous class expressions instead of a storage owner.
            if (scriptTarget >= ts.ScriptTarget.ES2022) {
              fail(target, 'give a local class expression with a static auto-accessor an inner class name');
            }
            storageOwner = fresh('__tsr_storage_owner');
            const at = node.getChildren(file).find(token => token.kind === K.ClassKeyword).end;
            edits.get(file).push({ start: at, end: at, text: ' ' + storageOwner });
          }
          const receiver = metadata.static ? storageOwner : 'this';
          const value = fresh('__tsr_value');
          methods.push(`${statik}${current.get}(): ${type} { return ${receiver}.${storage}; }`,
            `${statik}${current.set}(${value}: ${type}): void { ${receiver}.${storage} = ${value}; }`);
        }
        for (const decorator of [...decorators].reverse()) {
          const factory = ts.isCallExpression(decorator.expression) && decorator.expression;
          const ref = factory ? factory.expression : decorator.expression;
          const symbol = ts.isIdentifier(ref) && checker.getSymbolAtLocation(ref);
          const original = symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
          const fn = original?.valueDeclaration;
          if (!fn || !ts.isFunctionDeclaration(fn) || !ts.isSourceFile(fn.parent) || !files.has(fn.parent)
              || !fn.body || fn.asteriskToken || fn.modifiers?.some(m => m.kind === K.AsyncKeyword)
              || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.name.text === 'this')) {
            fail(ref, 'a local decorator must name a module-level function with plain parameters');
          }
          const captures = new Map();
          const evaluation = [];
          let action = fn;
          if (factory) {
            const last = fn.body.statements.at(-1);
            action = last && ts.isReturnStatement(last) && last.expression;
            if (!action || !(ts.isArrowFunction(action) || ts.isFunctionExpression(action)) || action.name
                || action.asteriskToken || action.modifiers?.length || factory.arguments.length !== fn.parameters.length
                || factory.arguments.some(ts.isSpreadElement)) {
              fail(ref, 'a local decorator factory needs explicit arguments and must return an anonymous function or arrow');
            }
            for (const [index, param] of fn.parameters.entries()) {
              if (!param.type || !plainType(param.type) || param.questionToken) {
                fail(param, 'a local decorator factory needs parameters of explicit primitive types, or arrays and object types of them');
              }
              const arg = factory.arguments[index];
              runtimeNodes.push(arg);
              const variable = fresh('__tsr_factory_arg');
              const parameter = fresh('__tsr_capture');
              evaluation.push(`const ${variable}: ${param.type.getText()} = ${arg.getText()};`);
              captures.set(checker.getSymbolAtLocation(param.name), { variable, parameter, type: param.type.getText() });
            }
          }
          if (action.parameters.length > 2 || action.parameters.some(p => !ts.isIdentifier(p.name)
              || p.initializer || p.dotDotDotToken || p.name.text === 'this')) {
            fail(action, 'a local decorator needs at most two plain parameters');
          }
          const [value, context] = action.parameters.map(p => checker.getSymbolAtLocation(p.name));
          const render = (part, method, receiverFields = false) => {
            runtimeNodes.push(part);
            return emitNode(part, child => {
              if (method) {
                const replacement = method(child);
                if (replacement !== undefined) return replacement;
              }
              const isContext = n => context && ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === context;
              // `context.access.get(object)`, `.set(object, value)` and `.has(object)` read, write and
              // test the member itself.
              if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
                  && ts.isPropertyAccessExpression(child.expression.expression) && child.expression.expression.name.text === 'access'
                  && isContext(child.expression.expression.expression)) {
                const operation = child.expression.name.text;
                const args = child.arguments;
                if (metadata.kind === 'class' || metadata.private || args.some(ts.isSpreadElement)
                    || args.length !== (operation === 'set' ? 2 : 1) || !['get', 'set', 'has'].includes(operation)
                    || operation === 'set' && !ts.isExpressionStatement(child.parent)) {
                  fail(child, 'a local decorator can use context.access.get(object), context.access.has(this) and, as a statement, context.access.set(object, value) on public members');
                }
                // A member of the prototype: every instance has it.
                if (operation === 'has') {
                  if (args[0].kind !== K.ThisKeyword || metadata.static || metadata.kind === 'field') {
                    fail(child, 'a local decorator can use context.access.has only with this, on an instance method, getter, setter or accessor');
                  }
                  return 'true';
                }
                const object = render(args[0], method, receiverFields);
                if (operation === 'get') {
                  if (metadata.kind === 'method') fail(child, 'context.access.get of a local method is the method as a value, which is unsupported');
                  return `(${object}).${metadata.name}`;
                }
                return `(${object}).${metadata.name} = (${render(args[1], method, receiverFields)})`;
              }
              // Node defines no Symbol.metadata: tsc's output gives every decorator undefined.
              if (ts.isPropertyAccessExpression(child) && isContext(child.expression) && child.name.text === 'metadata' && !written(child)) {
                let use = child;
                while (ts.isParenthesizedExpression(use.parent) || ts.isAsExpression(use.parent) || ts.isNonNullExpression(use.parent)
                    || ts.isTypeAssertionExpression(use.parent) || ts.isSatisfiesExpression(use.parent)) use = use.parent;
                const parent = use.parent;
                if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent))
                    && parent.expression === use) {
                  fail(child, 'context.metadata is undefined (Node defines no Symbol.metadata), and this use of it would throw');
                }
                return 'undefined';
              }
              if (ts.isPropertyAccessExpression(child) && context && ts.isIdentifier(child.expression)
                  && checker.getSymbolAtLocation(child.expression) === context && Object.hasOwn(metadata, child.name.text)
                  && !written(child)) return JSON.stringify(metadata[child.name.text]);
              if (ts.isIdentifier(child)) {
                const id = ts.isShorthandPropertyAssignment(child.parent) ? checker.getShorthandAssignmentValueSymbol(child.parent)
                  : checker.getSymbolAtLocation(child);
                if (captures.has(id)) {
                  if (written(child) || ts.isAssignmentTarget(child)) fail(child, 'a local decorator factory cannot change its captured parameters');
                  const { parameter, variable } = captures.get(id);
                  const name = method && !receiverFields ? variable : parameter;
                  return ts.isShorthandPropertyAssignment(child.parent) ? `${child.text}: ${name}` : name;
                }
                if (id && (id === value || id === context || id === original) || child.text === 'arguments') {
                  fail(child, 'local decorators can read only fixed context metadata and cannot use the target');
                }
              }
              if (child.kind === K.ThisKeyword && !method || ts.isClassLike(child) || ts.isDecorator(child)) {
                fail(child, 'a local decorator cannot use this or declare another class');
              }
            });
          };
          const helper = (params, type, body) => {
            const name = fresh('__tsr_local_decorator');
            const remote = fn.parent !== file;
            if (remote) {
              const imported = symbol.declarations?.find(ts.isImportSpecifier);
              if (!imported) fail(ref, 'a local decorator from another module needs a named import');
              const at = afterImports(file);
              edits.get(file).push({ start: at, end: at, text: `\nimport { ${name} } from ${imported.parent.parent.parent.moduleSpecifier.getText()};\n` });
            }
            const signature = [...captures.values()].map(c => `${c.parameter}: ${c.type}`);
            if (params) signature.push(params);
            edits.get(fn.parent).push({ start: fn.parent.end, end: fn.parent.end,
              text: `\n${remote ? 'export ' : ''}function ${name}(${signature.join(', ')}): ${type} { ${body} }\n` });
            const args = [...captures.values()].map(c => c.variable);
            if (!params) return `${name}(${args.join(', ')});`;
            return name + '(' + (args.length ? args.join(', ') + ', ' : '');
          };
          // At field initialization the object is still under construction.
          // Supply earlier data fields after evaluating the initial value so
          // the helper sees the receiver state at this point in the sequence.
          function addInitializer(init, at) {
            const params = init.parameters.filter(p => !(ts.isIdentifier(p.name) && p.name.text === 'this'));
            const param = params[0];
            if (!target.initializer || params.length !== 1 || !ts.isIdentifier(param.name) || param.initializer
                || param.dotDotDotToken || param.questionToken || init.modifiers?.length || init.asteriskToken
                || !accessor && !param.type || ts.isArrowFunction(init) && usesThis(init)) {
              fail(at, 'a local field initializer needs one parameter and an ordinary function to use this');
            }
            const fields = new Map();
            const body = render(init.body, child => {
              if (child.kind === K.ThisKeyword || ts.isFunctionLike(child) && usesThis(child)) {
                fail(child, 'a local initializer can read only earlier data fields through this');
              }
              if (!ts.isPropertyAccessExpression(child) || child.expression.kind !== K.ThisKeyword) return undefined;
              const field = node.members.find(m => m.pos < target.pos && ts.isPropertyDeclaration(m) && m.initializer
                && m.name.text === child.name.text && !m.modifiers?.some(mod => mod.kind === K.AccessorKeyword)
                && !!m.modifiers?.some(mod => mod.kind === K.StaticKeyword) === metadata.static);
              if (!field || ts.isAssignmentTarget(child) || written(child)) {
                fail(child, 'a local initializer can read only earlier data fields through this');
              }
              if (!fields.has(field)) fields.set(field, fresh('__tsr_prior'));
              return fields.get(field);
            }, true);
            const signature = [`${param.name.text}: ${type || param.type.getText()}`];
            let suffix = '';
            for (const [field, name] of fields) {
              signature.push(`${name}: ${checker.typeToString(checker.getTypeAtLocation(field.name))}`);
              suffix += ', this.' + field.name.text;
            }
            const prefix = helper(signature.join(', '), type || (init.type ?? param.type).getText(),
              ts.isBlock(init.body) ? body.slice(1, -1) : `return ${body};`);
            initializers.push({ prefix, suffix: suffix + ')' });
          }
          if (factory) {
            const prefix = fn.body.statements.slice(0, -1).map(statement => {
              if (!ts.isExpressionStatement(statement)) {
                fail(statement, 'a local decorator factory can run only expression statements before returning (it cannot declare variables its decorator keeps)');
              }
              return render(statement);
            });
            if (prefix.length) evaluation.push(helper('', 'void', prefix.join('\n')));
            factories.push({ pos: decorator.pos, text: evaluation.join('\n') });
          }
          const effects = [];
          const statements = ts.isBlock(action.body) ? action.body.statements : [action.body];
          for (const statement of statements) {
            const expr = ts.isExpressionStatement(statement) ? statement.expression : statement === action.body && statement;
            if (expr && context && ts.isCallExpression(expr)
                && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'addInitializer'
                && checker.getSymbolAtLocation(expr.expression.expression) === context && expr.arguments.length === 1) {
              const init = expr.arguments[0];
              if (!(ts.isArrowFunction(init) || ts.isFunctionExpression(init))
                  || init.parameters.some(p => !ts.isIdentifier(p.name) || p.name.text !== 'this')
                  || init.modifiers?.length || init.name || init.asteriskToken) {
                fail(init, 'a local decorator initializer needs a synchronous parameterless function');
              }
              if (metadata.kind !== 'class') {
                // Method hooks precede all fields. Fields and auto-accessors
                // have independent queues, each executed after its own value.
                const at = ts.isPropertyDeclaration(target) ? target.end : node.members.pos;
                const name = fresh('__tsr_member_init');
                const early = node.members.some(m => ts.isPropertyDeclaration(m) && m.getStart(file) >= at
                  && !!m.modifiers?.some(mod => mod.kind === K.StaticKeyword) === metadata.static
                  || !metadata.static && ts.isConstructorDeclaration(m)
                    && m.parameters.some(p => ts.isParameterPropertyDeclaration(p, m)));
                let body;
                if (usesThis(init)) {
                  const hook = localMethodReplacement({ target, replacement: init, context, captures, render,
                    checker, importer, files, fresh, fail, auto: { slot: 'hook' } });
                  body = hook();
                  if (early) {
                    (function check(n) {
                      if (ts.isReturnStatement(n)) fail(n, 'a local initializer before another field cannot return early');
                      if (!ts.isFunctionLike(n)) ts.forEachChild(n, check);
                    })(init.body);
                  }
                } else {
                  const text = render(init.body);
                  body = helper('', 'void', ts.isBlock(init.body) ? text.slice(1, -1) : text + ';');
                }
                let text;
                if (metadata.static) {
                  text = early || !usesThis(init) ? `static { ${body} }` : `static ${name}(): void { ${body} } static { this.${name}(); }`;
                } else {
                  instanceHooks.set(name, { finalFieldDecorated });
                  text = `${name}(): void { ${body} }`;
                }
                edits.get(file).push({ start: at, end: at, text: '\n' + text + '\n', order: 1 });
                continue;
              }
              if (usesThis(init)) {
                const name = fresh('__tsr_after_class');
                const method = localMethodReplacement({ target, replacement: init, context, captures, render,
                  checker, importer, files, fresh, fail, auto: { slot: 'after' } });
                edits.get(file).push({ start: target.members.end, end: target.members.end, text: '\nstatic ' + method(name) + '\n' });
                after.push(`this.${name}();`);
                continue;
              }
              const body = render(init.body);
              after.push(helper('', 'void', ts.isBlock(init.body) ? body.slice(1, -1) : body + ';'));
            } else if (ts.isExpressionStatement(statement)) effects.push(render(statement));
            else if ((ts.isReturnStatement(statement) || statement === action.body)
                && statement === statements.at(-1) && accessor) {
              let result = statement === action.body ? statement : statement.expression;
              while (result && ts.isParenthesizedExpression(result)) result = result.expression;
              if (!result || !ts.isObjectLiteralExpression(result)) fail(statement, 'a local accessor decorator must return a literal object');
              // get and set both close over the pair in effect before this decorator ran.
              const previous = { ...current };
              const seen = new Set();
              for (const prop of result.properties) {
                const slot = prop.name && ts.isIdentifier(prop.name) && prop.name.text;
                const replacement = ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) && prop.initializer;
                if (!['get', 'set', 'init'].includes(slot) || seen.has(slot) || !replacement
                    || !(ts.isMethodDeclaration(replacement) || ts.isFunctionExpression(replacement) || ts.isArrowFunction(replacement))) {
                  fail(prop, 'a local accessor replacement needs get, set or init functions');
                }
                seen.add(slot);
                if (slot === 'init') {
                  addInitializer(replacement, prop);
                } else {
                  const text = localMethodReplacement({ target, replacement, previous, value, context, captures, render,
                    checker, importer, files, fresh, fail, auto: { slot, type } });
                  current[slot] = fresh('__tsr_' + slot);
                  methods.push(statik + text(current[slot]));
                }
              }
            }
            else if ((ts.isReturnStatement(statement) || statement === action.body)
                && statement === statements.at(-1) && ['method', 'getter', 'setter'].includes(metadata.kind)) {
              const replacement = statement === action.body ? statement : statement.expression;
              const previous = fresh('__tsr_original_' + metadata.name.replace('#', ''));
              const text = localMethodReplacement({ target, replacement, previous, value, context, captures, render,
                checker, importer, files, fresh, fail });
              wrappers.push({ previous, text });
            }
            else if ((ts.isReturnStatement(statement) || statement === action.body)
                && statement === statements.at(-1) && metadata.kind === 'field') {
              const init = statement === action.body ? statement : statement.expression;
              if (!init || !(ts.isArrowFunction(init) || ts.isFunctionExpression(init)) || init.name) {
                fail(statement, 'a local field decorator needs an initialized field and a function of one typed parameter');
              }
              addInitializer(init, statement);
            } else if (metadata.kind === 'class' && (ts.isReturnStatement(statement) && statement.expression || statement === action.body)) {
              fail(statement, 'a decorator on a class in a function cannot replace the class (decorators replacing classes need a module-level class)');
            } else fail(statement, 'local decorators support expression statements, field initializers and method replacements');
          }
          if (effects.length) calls.push(helper('', 'void', effects.join('\n')));
          decoratorNodes.push(decorator);
          edits.get(file).push(blank(file.text, decorator.getStart(file), decorator.end));
          changed = true;
        }
        if (accessor) {
          const modifiers = target.modifiers.filter(m => !ts.isDecorator(m));
          const prefix = modifiers.filter(m => m.kind !== K.AccessorKeyword).map(m => m.getText() + ' ').join('');
          edits.get(file).push({ start: modifiers[0].getStart(file), end: target.name.end, text: statik + storage });
          methods.push(`${prefix}get ${metadata.name}(): ${type} { return this.${current.get}(); }`,
            `${prefix}set ${metadata.name}(v: ${type}) { this.${current.set}(v); }`);
          edits.get(file).push({ start: target.end, end: target.end, text: '\n' + methods.join('\n') + '\n' });
          changed = true;
        }
        if (wrappers.length) {
          const override = target.modifiers?.find(m => m.kind === K.OverrideKeyword);
          if (override) edits.get(file).push(blank(file.text, override.getStart(file), override.end));
          const keyword = metadata.kind === 'method' ? target.name
            : target.getChildren(file).find(token => token.kind === (metadata.kind === 'getter' ? K.GetKeyword : K.SetKeyword));
          edits.get(file).push({ start: keyword.getStart(file), end: target.name.end, text: wrappers[0].previous });
          if (metadata.kind === 'setter') {
            const at = target.body.getStart(file);
            edits.get(file).push({ start: at, end: at, text: ': void ' });
          }
          const text = wrappers.map(({ text }, i) => text(wrappers[i + 1]?.previous)).join('\n');
          edits.get(file).push({ start: target.end, end: target.end, text: '\n' + text + '\n' });
        }
        // tsc prepends field initializers as it applies the decorators.
        if (initializers.length) {
          const start = target.initializer.getStart(file);
          const end = target.initializer.end;
          edits.get(file).push({ start, end: start, text: initializers.map(i => i.prefix).join('') });
          edits.get(file).push({ start: end, end, text: initializers.reverse().map(i => i.suffix).join(''), order: -1 });
        }
      }
    }
  }
  return changed;
}

// A type written with primitive keywords, arrays, tuples and object type literals only: it means
// the same in every module.
function plainType(type) {
  if ([K.NumberKeyword, K.StringKeyword, K.BooleanKeyword, K.BigIntKeyword].includes(type.kind)) return true;
  if (ts.isArrayTypeNode(type)) return plainType(type.elementType);
  if (ts.isTupleTypeNode(type)) return type.elements.every(element => !ts.isNamedTupleMember(element) && plainType(element));
  if (ts.isParenthesizedTypeNode(type)) return plainType(type.type);
  if (ts.isTypeOperatorNode(type) && type.operator === K.ReadonlyKeyword) return plainType(type.type);
  if (ts.isTypeLiteralNode(type)) {
    return type.members.every(member => ts.isPropertySignature(member) && member.type && !member.questionToken
      && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) && plainType(member.type));
  }
  return false;
}

// Each replacement is another method of the same class. Keep the original
// receiver and let the ordinary class lowering handle captures and dispatch.
function localMethodReplacement({ target, replacement, previous, value, context, captures, render,
  checker, importer, files, fresh, fail, auto }) {
  if (!replacement || !(ts.isFunctionExpression(replacement) || ts.isArrowFunction(replacement) || ts.isMethodDeclaration(replacement))
      || replacement.name && !ts.isMethodDeclaration(replacement) || replacement.asteriskToken || replacement.modifiers?.length || replacement.typeParameters
      || ts.isArrowFunction(replacement) && usesThis(replacement)) {
    fail(target, 'a local method decorator must return an anonymous function or an arrow without this');
  }
  if (!auto && (!target.body || target.asteriskToken || target.typeParameters || target.modifiers?.some(m => m.kind === K.AsyncKeyword)
      || target.parameters.some(p => !ts.isIdentifier(p.name) || p.name.text === 'this' || p.initializer || p.questionToken || p.dotDotDotToken))) {
    fail(target, 'a replaced local method needs fixed, required parameters and a synchronous body');
  }
  const file = target.getSourceFile();
  const own = replacement.parameters.filter(p => !(ts.isIdentifier(p.name) && p.name.text === 'this'));
  const rest = own.length === 1 && own[0].dotDotDotToken && checker.getSymbolAtLocation(own[0].name);
  const types = auto ? auto.slot === 'set' ? [auto.type] : []
    : target.parameters.map(p => p.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(p)));
  if ((!rest && own.length > types.length) || own.some(p => !ts.isIdentifier(p.name)
      || p.initializer || p.questionToken || p.dotDotDotToken && !rest)) {
    fail(replacement, 'a local method replacement needs plain parameters or a single rest parameter');
  }
  const slots = types.map(() => fresh('__tsr_arg'));
  const signature = types.map((type, i) => `${slots[i]}: ${type}`);
  const prefix = rest ? '' : own.map((p, i) => `let ${p.name.text} = ${slots[i]};`).join('\n');
  const isRest = n => rest && ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === rest;
  function transform(child) {
    const callee = ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
      && ['call', 'apply'].includes(child.expression.name.text) && child.expression.expression;
    const ref = callee && (auto ? ts.isPropertyAccessExpression(callee) && ['get', 'set'].includes(callee.name.text) && callee.expression : callee);
    if (ref && value && ts.isIdentifier(ref) && checker.getSymbolAtLocation(ref) === value) {
      const [receiver, ...args] = child.arguments;
      if (receiver?.kind !== K.ThisKeyword) fail(child, 'call a decorated local method with this as receiver');
      let forwarded;
      if (child.expression.name.text === 'apply') {
        if (args.length !== 1 || !isRest(args[0])) fail(child, 'apply a decorated local method to the replacement rest parameter');
        forwarded = slots;
      } else {
        forwarded = args.flatMap(arg => ts.isSpreadElement(arg) && isRest(arg.expression) ? slots : [render(arg, transform)]);
      }
      return `this.${auto ? previous[callee.name.text] : previous}(${forwarded.join(', ')})`;
    }
    if (rest && (ts.isPropertyAccessExpression(child) || ts.isElementAccessExpression(child)) && isRest(child.expression)
        && !ts.isAssignmentTarget(child)) {
      if (ts.isPropertyAccessExpression(child) && child.name.text === 'length') return String(slots.length);
      if (ts.isElementAccessExpression(child) && ts.isNumericLiteral(child.argumentExpression)
          && slots[Number(child.argumentExpression.text)]) return slots[Number(child.argumentExpression.text)];
    }
    if (!ts.isIdentifier(child) || !valueIdentifier(child)) return undefined;
    const symbol = symbolOf(checker, child);
    if (!symbol || symbol === value || symbol === context || captures.has(symbol)) return undefined;
    if (symbol === rest) fail(child, 'a local method replacement can only forward its rest arguments or read a fixed slot or length');
    const declaration = declarationOf(symbol);
    if (!declaration || inside(declaration, replacement)) return undefined;
    const visible = checker.resolveName(child.text, target, ts.SymbolFlags.Value, false);
    if (visible === symbol) return undefined;
    if (replacement.getSourceFile() !== file && files.has(declaration.getSourceFile())) {
      const name = importer.nameIn(file, symbol, child, 'a local method replacement');
      const alias = checker.resolveName(name, target, ts.SymbolFlags.Value, false);
      if (!alias || alias.flags & ts.SymbolFlags.Alias && checker.getAliasedSymbol(alias) === symbol) {
        return ts.isShorthandPropertyAssignment(child.parent) ? `${child.text}: ${name}` : name;
      }
    }
    fail(child, `${child.text} is not visible in the decorated local class`);
  }
  const body = render(replacement.body, transform);
  const code = ts.isBlock(replacement.body) ? body.slice(1, -1) : `return ${body};`;
  return next => {
    if (auto?.slot === 'hook') return code;
    if (auto) return `${next}(${signature.join(', ')}): ${auto.slot === 'get' ? auto.type : 'void'} { ${prefix}\n${code}\n}`;
    const modifiers = (target.modifiers ?? []).filter(m => !ts.isDecorator(m) && !(next && m.kind === K.OverrideKeyword))
      .map(m => m.getText() + ' ').join('');
    const setter = ts.isSetAccessorDeclaration(target);
    const keyword = next ? '' : setter ? 'set ' : ts.isGetAccessorDeclaration(target) ? 'get ' : '';
    const type = setter ? next ? ': void' : '' : target.type ? ': ' + target.type.getText() : '';
    return `${modifiers}${keyword}${next ?? target.name.text}(${signature.join(', ')})${type} { ${prefix}\n${code}\n}`;
  };
}

const PRELUDE = `
const __tsr_rec = { apps: [], fns: new Map(), classes: new Map() };
globalThis.__tsr_rec = __tsr_rec;
globalThis.__tsr_cls = function (id, c) {
  if (typeof c === 'function' && !__tsr_rec.classes.has(c)) __tsr_rec.classes.set(c, id);
};
globalThis.__tsr_fn = function (id, f, caps) {
  if (typeof f === 'function' && !__tsr_rec.fns.has(f)) __tsr_rec.fns.set(f, { id, caps });
  return f;
};
globalThis.__tsr_obj = function (o, list) {
  for (const [key, kind, id, caps] of list) {
    const d = Object.getOwnPropertyDescriptor(o, key);
    const f = d && (kind === 'get' ? d.get : kind === 'set' ? d.set : d.value);
    if (typeof f === 'function' && !__tsr_rec.fns.has(f)) __tsr_rec.fns.set(f, { id, caps });
  }
  return o;
};
globalThis.__tsr_dec = function (id, d) {
  if (typeof d !== 'function') return d;
  return function (...args) {
    const app = { id, args, inits: [] };
    const desc = args[2];
    if (desc && typeof desc === 'object') app.before = { value: desc.value, get: desc.get, set: desc.set };
    const context = args[1];
    if (context && typeof context === 'object' && typeof context.addInitializer === 'function') {
      const add = context.addInitializer;
      context.addInitializer = function (f) { app.inits.push(f); return add.call(this, f); };
    }
    __tsr_rec.apps.push(app);
    app.result = d.apply(this, args);
    return app.result;
  };
};
`;

function isFunctionValue(node) {
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node);
}

// The innermost function-like node or source file declaring `node`'s scope.
function scopeOf(node) {
  let current = node.parent;
  while (current && !ts.isFunctionLike(current) && !ts.isSourceFile(current) && !ts.isClassStaticBlockDeclaration(current)) {
    current = current.parent;
  }
  return current;
}

function inside(node, container) {
  return node.pos >= container.pos && node.end <= container.end && node.getSourceFile() === container.getSourceFile();
}

// Whether `node` is an identifier used as a value (not a property name, declaration name or type).
function valueIdentifier(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)
    || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isPropertySignature(parent)
    || ts.isMethodSignature(parent) || ts.isEnumMember(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if ((ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) && parent.label === node) return false;
  for (let current = parent; current; current = current.parent) {
    if (ts.isTypeNode(current) && !ts.isExpressionWithTypeArguments(current) && !ts.isTypeQueryNode(current)) return false;
    if (ts.isTypeQueryNode(current)) return false;
    if (ts.isStatement(current) || ts.isFunctionLike(current)) break;
  }
  return true;
}

function symbolOf(checker, node) {
  if (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
    return checker.getShorthandAssignmentValueSymbol(node.parent);
  }
  return checker.getSymbolAtLocation(node);
}

function declarationOf(symbol) {
  return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
}

// The variables a function's closure captures: identifiers it reads whose declaration is in an
// enclosing function (not module level, not inside the function itself), by symbol.
function capturesOf(checker, fn) {
  const found = new Map();
  (function visit(node) {
    if (ts.isIdentifier(node) && valueIdentifier(node)) {
      const symbol = symbolOf(checker, node);
      const declaration = declarationOf(symbol);
      if (declaration && declaration.getSourceFile() === fn.getSourceFile() && !inside(declaration, fn)) {
        const scope = scopeOf(declaration);
        if (scope && !ts.isSourceFile(scope) && !found.has(symbol)) found.set(symbol, { symbol, name: node.text, declaration });
      }
    }
    ts.forEachChild(node, visit);
  })(fn);
  return [...found.values()];
}

// Whether `fn`'s own `this` (outside nested non-arrow functions) is used.
function usesThis(fn) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if (node.kind === K.ThisKeyword) found = true;
    if (node !== fn && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node)
      || ts.isMethodDeclaration(node) || ts.isAccessor(node))) return;
    ts.forEachChild(node, visit);
  })(fn.body ?? fn);
  return found;
}

// Whether module `file` declares or imports `name` at its top level.
// The block whose runs give captured variable `declaration` a fresh binding each (undefined
// when that cannot be marked: a loop head, a catch clause, an expression-bodied arrow).
function tokenBlock(declaration) {
  let node = declaration;
  while (ts.isBindingElement(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) node = node.parent;
  if (ts.isParameter(node)) return node.parent.body && ts.isBlock(node.parent.body) ? node.parent.body : undefined;
  if (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && ts.isVariableStatement(node.parent.parent)) {
    const list = node.parent;
    if (!(list.flags & ts.NodeFlags.BlockScoped)) {
      const fn = scopeOf(node);
      return fn && !ts.isSourceFile(fn) && fn.body && ts.isBlock(fn.body) ? fn.body : undefined;
    }
    const container = list.parent.parent;
    return ts.isBlock(container) ? container : undefined;
  }
  return undefined;
}

// Whether a variable is assigned or changed in place inside a function nested in its scope.
const writtenCache = perConversion(WeakMap);
function writtenInClosures(symbol, declaration) {
  if (writtenCache.has(symbol)) return writtenCache.get(symbol);
  const scope = scopeOf(declaration);
  let found = false;
  (function visit(node, nested) {
    if (found) return;
    if (nested && ts.isIdentifier(node) && node.text === symbol.name && written(node)) found = true;
    ts.forEachChild(node, child => visit(child, nested || ts.isFunctionLike(node) && node !== scope));
  })(scope, false);
  writtenCache.set(symbol, found);
  return found;
}

function moduleLevelName(file, name) {
  return file.locals?.has(ts.escapeLeadingUnderscores(name));
}

function literalOf(value) {
  switch (typeof value) {
    case 'string': return JSON.stringify(value);
    case 'boolean': return String(value);
    case 'undefined': return 'undefined';
    case 'bigint': return value < 0n ? `(${value}n)` : `${value}n`;
    case 'number':
      if (Number.isNaN(value)) return 'NaN';
      if (Object.is(value, -0)) return '(-0)';
      if (value === Infinity) return 'Infinity';
      if (value === -Infinity) return '(-Infinity)';
      return value < 0 ? `(${value})` : String(value);
    default:
      if (value === null) return 'null';
      return undefined;
  }
}

function plainLiteral(value) {
  const scalar = literalOf(value);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value) && Object.getPrototypeOf(Object.getPrototypeOf(value)) !== null) {
    const items = value.map(literalOf);
    if (items.every(item => item !== undefined) && Object.keys(value).length === value.length) return `[${items.join(', ')}]`;
  }
  return undefined;
}

function staticLiteral(value, seen = new Set()) {
  const scalar = literalOf(value);
  if (scalar !== undefined) return scalar;
  if (typeof value !== 'object' || value === null || seen.has(value)) return undefined;
  seen.add(value);
  const tag = Object.prototype.toString.call(value);
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return undefined;
    const items = value.map(item => staticLiteral(item, seen));
    seen.delete(value);
    return items.every(item => item !== undefined) ? `[${items.join(', ')}]` : undefined;
  }
  if (tag === '[object Map]') {
    const entries = [];
    for (const [k, v] of value) {
      const ks = staticLiteral(k, seen);
      const vs = staticLiteral(v, seen);
      if (ks === undefined || vs === undefined) return undefined;
      entries.push(`[${ks}, ${vs}]`);
    }
    seen.delete(value);
    return `new Map([${entries.join(', ')}])`;
  }
  if (tag === '[object Set]') {
    const items = [];
    for (const v of value) {
      const vs = staticLiteral(v, seen);
      if (vs === undefined) return undefined;
      items.push(vs);
    }
    seen.delete(value);
    return `new Set([${items.join(', ')}])`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === null || Object.getPrototypeOf(proto) === null) {
    const props = [];
    for (const key of Object.keys(value)) {
      const vs = staticLiteral(value[key], seen);
      if (vs === undefined) return undefined;
      props.push(`${JSON.stringify(key)}: ${vs}`);
    }
    seen.delete(value);
    return `({${props.join(', ')}})`;
  }
  return undefined;
}

const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

// Whether `node` (an identifier) is written: assigned, incremented, or changed in place.
export function written(node) {
  let target = node;
  while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
  const parent = target.parent;
  if (ts.isBinaryExpression(parent) && parent.left === target && ts.isAssignmentOperator(parent.operatorToken.kind)) return true;
  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === target && MUTATORS.has(parent.name.text)) return true;
  if (ts.isElementAccessExpression(parent) && parent.expression === target) {
    const outer = parent.parent;
    if (ts.isBinaryExpression(outer) && outer.left === parent && ts.isAssignmentOperator(outer.operatorToken.kind)) return true;
  }
  return false;
}

export function lowerDecorators({ program, checker, entry, files, fail, edits, runtimeNodes, decoratorNodes, generatedNames,
  evaluationExtras, importer, fresh: freshName, replacements }) {
  const options = program.getCompilerOptions();
  const legacy = Boolean(options.experimentalDecorators);
  const decorated = [];
  const decoratorInfo = [];
  const fnNodes = [];
  const classNodes = [];
  const fnCaptures = [];
  const accessorClasses = new Set();
  const instrument = new Map([...files].map(file => [file, []]));
  const scopeTokens = new Map();
  // Captured variables the specialized functions change, by symbol (one cell each).
  const sharedCells = new Map();
  const accessorsDone = new Set();
  // Calls of initializers decorators add for each instance, written before the initializer of
  // an accessor field (whose declaration is rewritten whole).
  const accessorPrefix = new Map();
  const withPrefix = (member, initializer) => accessorPrefix.has(member) ? `${accessorPrefix.get(member)}${initializer})` : initializer;

  // A class's name: its own, or the module-level const a class expression initializes.
  function nameOfClass(node) {
    if (node.name) return ts.isClassDeclaration(node) || isConstClass(node) ? node.name.text : undefined;
    if (replacements?.names.has(node)) return replacements.names.get(node);
    return isConstClass(node) ? node.parent.name.text : undefined;
  }
  function isConstClass(node) {
    const declaration = node.parent;
    return ts.isClassExpression(node) && ts.isVariableDeclaration(declaration) && declaration.initializer === node
      && ts.isIdentifier(declaration.name) && (!node.name || node.name.text === declaration.name.text)
      && declaration.parent.declarations.length === 1 && Boolean(declaration.parent.flags & ts.NodeFlags.Const);
  }
  function statementOfClass(node) {
    return ts.isClassExpression(node) ? node.parent.parent.parent : node;
  }

  // ---- Static collection: decorators, classes, and every function a decorator may return.
  for (const file of files) {
    (function visit(node, depth) {
      if (ts.isClassLike(node)) {
        const own = [];
        const classDecorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
        for (const decorator of classDecorators) own.push({ decorator, member: undefined });
        for (const member of node.members) {
          if (ts.canHaveDecorators(member)) for (const decorator of ts.getDecorators(member) ?? []) own.push({ decorator, member });
          if (ts.isFunctionLike(member)) {
            for (const parameter of member.parameters) {
              for (const decorator of ts.getDecorators(parameter) ?? []) own.push({ decorator, member, parameter });
            }
          }
          if (member.modifiers?.some(modifier => modifier.kind === K.AccessorKeyword)) accessorClasses.add(node);
        }
        if (own.length) {
          if (!nameOfClass(node)) fail(own[0].decorator, 'decorated class expressions must be the value of a module-level const (`const C = @dec class { ... }`)');
          if (!ts.isSourceFile(statementOfClass(node).parent)) fail(own[0].decorator, 'decorated classes must be declared at module level');
          if (options.emitDecoratorMetadata) fail(own[0].decorator, 'emitDecoratorMetadata is unsupported (it needs the reflect-metadata polyfill)');
          const info = { node, decorators: own };
          decorated.push(info);
          for (const item of own) {
            const id = decoratorInfo.length;
            decoratorInfo.push({ ...item, class: info });
            decoratorNodes.push(item.decorator);
            const expression = item.decorator.expression;
            instrument.get(file).push({ start: expression.getStart(file), end: expression.getStart(file),
              text: `(__tsr_dec(${id}, (`, order: depth });
            instrument.get(file).push({ start: expression.end, end: expression.end, text: ')))', order: -depth });
          }
        }
      }
      // Module-level classes without class decorators, by the value their name holds once
      // defined: a class decorator may return one of them.
      if (ts.isClassDeclaration(node) && node.name && ts.isSourceFile(node.parent) && !ts.getDecorators(node)?.length) {
        instrument.get(file).push({ start: node.end, end: node.end,
          text: `\n__tsr_cls(${classNodes.length}, ${node.name.text});\n`, order: depth });
        classNodes.push(node);
      }
      if (isFunctionValue(node) || ts.isFunctionDeclaration(node) && node.body) {
        const id = fnNodes.length;
        fnNodes.push(node);
        const captures = capturesOf(checker, node);
        fnCaptures.push(captures);
        const thunk = thunkOf(captures);
        if (ts.isFunctionDeclaration(node)) {
          if (node.name) {
            const container = node.parent;
            const statements = container.statements ?? [];
            let at = statements[0]?.getStart(file) ?? node.getStart(file);
            // After a directive prologue ('use strict').
            for (const statement of statements) {
              if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) at = statement.end;
              else break;
            }
            if (ts.isSourceFile(container) || ts.isBlock(container) || ts.isModuleBlock(container) || ts.isCaseClause(container)
                || ts.isDefaultClause(container)) {
              instrument.get(file).push({ start: at, end: at, text: `\n__tsr_fn(${id}, ${node.name.text}, ${thunk});\n`, order: depth });
            }
          }
        } else {
          instrument.get(file).push({ start: node.getStart(file), end: node.getStart(file), text: `__tsr_fn(${id}, (`, order: depth });
          instrument.get(file).push({ start: node.end, end: node.end, text: `), ${thunk})`, order: -depth });
        }
      }
      if (ts.isObjectLiteralExpression(node)) {
        const list = [];
        for (const property of node.properties) {
          if (!(ts.isMethodDeclaration(property) || ts.isAccessor(property)) || !property.body) continue;
          if (!(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) continue;
          const id = fnNodes.length;
          fnNodes.push(property);
          const captures = capturesOf(checker, property);
          fnCaptures.push(captures);
          const kind = ts.isGetAccessorDeclaration(property) ? 'get' : ts.isSetAccessorDeclaration(property) ? 'set' : 'value';
          list.push(`[${JSON.stringify(property.name.text)}, '${kind}', ${id}, ${thunkOf(captures)}]`);
        }
        if (list.length) {
          instrument.get(file).push({ start: node.getStart(file), end: node.getStart(file), text: '__tsr_obj((', order: depth });
          instrument.get(file).push({ start: node.end, end: node.end, text: `), [${list.join(', ')}])`, order: -depth });
        }
      }
      ts.forEachChild(node, child => visit(child, depth + 1));
    })(file, 0);
  }
  // A token object per run of a block whose variables closures capture: two closures share a
  // variable exactly when they captured it with the same token.
  for (const [block, id] of scopeTokens) {
    const file = block.getSourceFile();
    const at = block.getStart(file) + 1;
    instrument.get(file).push({ start: at, end: at, text: ` const __tsr_s${id} = {};`, order: -1000 });
  }
  function thunkOf(captures) {
    return `() => [${captures.map(capture => {
      const token = tokenBlock(capture.declaration);
      let id;
      if (token) {
        if (!scopeTokens.has(token)) scopeTokens.set(token, scopeTokens.size);
        id = scopeTokens.get(token);
      }
      return `[() => ${capture.name}, () => ${id === undefined ? 'undefined' : '__tsr_s' + id}]`;
    }).join(', ')}]`;
  }
  const decoratedNodes = new Set(decorated.map(info => info.node));
  if (!decorated.length) {
    lowerAccessors();
    return;
  }

  // ---- Definition time: load the modules as tsc emits them, decorators instrumented.
  const sources = Object.create(null);
  const links = Object.create(null);
  for (const file of files) {
    const extras = (evaluationExtras.get(file) ?? []).join('\n');
    const instrumented = applyEdits(file.text, instrument.get(file)).text + (extras ? '\n' + extras : '');
    sources[file.fileName] = transpileForEvaluation(instrumented, file.fileName, options);
    links[file.fileName] = moduleLinks(file, checker, files);
  }
  let records;
  let evalCache;
  try {
    const run = runModules(sources, links, entry.fileName, PRELUDE);
    records = run.context.__tsr_rec;
    evalCache = run.cache;
  } catch (error) {
    fail(decorated[0].decorators[0].decorator, 'decorated classes are defined while the modules load, at compile time, '
      + 'and the modules cannot load there: ' + String(error?.message ?? error));
  }
  const tags = records.fns;
  const captured = new Map();
  function capturesNow(tag) {
    if (!captured.has(tag)) {
      captured.set(tag, tag.caps().map(([read, token]) => {
        try {
          return { value: read(), token: token() };
        } catch {
          return { uninitialized: true };
        }
      }));
    }
    return captured.get(tag);
  }

  // ---- Group the recorded applications by class and member.
  const contexts = new Map();
  for (const info of decorated) info.members = new Map();
  for (const app of records.apps) {
    const item = decoratorInfo[app.id];
    const key = item.parameter ?? item.member ?? item.class.node;
    if (!item.class.members.has(key)) item.class.members.set(key, { node: key, item, apps: [] });
    item.class.members.get(key).apps.push(app);
    if (!legacy && app.args[1] && typeof app.args[1] === 'object') contexts.set(app.args[1], app.args[1]);
  }

  for (const info of decorated) replaceByClass(info);
  for (const info of decorated) lowerClass(info);
  lowerAccessors();

  // ---- A class decorator returning another module-level class (`return Fallback;`): the class's
  // name holds that class from then on, inside its body too, as in JavaScript. The class as
  // written takes a generated name and every reference to it names the other class.
  function replaceByClass(info) {
    const node = info.node;
    const entry = info.members.get(node);
    if (!entry || replacements.names.has(node)) return;
    const replacing = entry.apps.filter(app => app.result !== undefined && app.result !== app.args[0]);
    if (!replacing.length) return;
    const decorator = decoratorInfo[replacing.at(-1).id].decorator;
    const index = records.classes.get(replacing.at(-1).result);
    const other = index === undefined ? undefined : classNodes[index];
    if (!other) return;
    if (!ts.isClassDeclaration(node) || !node.name) {
      fail(decorator, 'a class a decorator replaces with another module-level class must be a named class declaration');
    }
    if (node.typeParameters?.length || other.typeParameters?.length) {
      fail(decorator, 'a class decorator replacing a generic class, or replacing a class with a generic one, is unsupported');
    }
    const statics = node.members.find(member => (ts.isPropertyDeclaration(member) || ts.isClassStaticBlockDeclaration(member))
      && (ts.isClassStaticBlockDeclaration(member) || member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)));
    if (statics) fail(statics, 'a class a decorator replaces with another class cannot have static fields or blocks');
    const file = node.getSourceFile();
    const fileEdits = edits.get(file);
    const symbol = checker.getSymbolAtLocation(node.name);
    const otherSymbol = checker.getSymbolAtLocation(other.name);
    const name = node.name.text;
    const target = importer.nameIn(file, otherSymbol, other.name, 'a class decorator replacing ' + name);
    const generated = freshName(`${name}_replaced`);
    fileEdits.push({ start: node.name.getStart(file), end: node.name.end, text: generated });
    const aliased = item => item && item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
    (function visit(child) {
      if (ts.isIdentifier(child) && child !== node.name && checker.getSymbolAtLocation(child) === symbol) {
        let text = target;
        if (ts.isExportSpecifier(child.parent)) {
          if (!child.parent.propertyName) text = `${target} as ${name}`;
        } else if (ts.isShorthandPropertyAssignment(child.parent)) {
          text = `${name}: ${target}`;
        }
        // Imported under a fresh alias the generated import declares, or visible as is.
        const visible = target.startsWith('__tsr_') && target !== other.name.text
          || aliased(checker.resolveName(target, child, ts.SymbolFlags.Value, false)) === otherSymbol;
        if (!visible) fail(child, `${target} names something else here, where ${name} must name it`);
        fileEdits.push({ start: child.getStart(file), end: child.end, text });
      }
      ts.forEachChild(child, visit);
    })(file);
    const modifiers = node.modifiers ?? [];
    const exported = modifiers.find(modifier => modifier.kind === K.ExportKeyword);
    const defaulted = modifiers.find(modifier => modifier.kind === K.DefaultKeyword);
    if (exported) fileEdits.push(blank(file.text, exported.getStart(file), exported.end));
    if (defaulted) fileEdits.push(blank(file.text, defaulted.getStart(file), defaulted.end));
    if (exported) fileEdits.push({ start: node.end, end: node.end, text: `\nexport { ${target} as ${defaulted ? 'default' : name} };\n` });
    // The modules as written load with the class's name holding the other class (the last
    // decorator's result: the classes earlier ones returned are seen only as decorators run).
    for (const app of entry.apps) replacements.decorators.add(decoratorInfo[app.id].decorator);
    replacements.names.set(node, generated);
  }

  // ---- Rewriting one decorated class.
  function lowerClass(info) {
    const node = info.node;
    const file = node.getSourceFile();
    const className = replacements?.names.get(node) ?? nameOfClass(node);
    const fileEdits = edits.get(file);
    const appended = [];
    const moduleCells = [];
    const originals = new Map();
    const specialized = new Map();
    const instanceInits = [];
    // Initializers decorators of an instance field or accessor add, by member: they run once the
    // field has its value, before the next field's initializer.
    const fieldInits = new Map();
    const deferred = [];
    const fresh = freshName;
    for (const { decorator } of info.decorators) fileEdits.push(blank(file.text, decorator.getStart(file), decorator.end));
    const memberName = member => member.name.text;
    const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
    const renamedFor = (member, kind) => {
      const name = memberName(member);
      const base = `__tsr_d_${className}_${kind === 'method' ? '' : kind + '_'}${name.replace(/^#/u, '')}`;
      return (name.startsWith('#') ? '#' : '') + fresh(base);
    };
    // The modifiers of `member` as text, without decorators, `override` (unless kept) and `async`.
    const modifiersOf = (member, keepOverride) => (member.modifiers ?? [])
      .filter(modifier => !ts.isDecorator(modifier) && modifier.kind !== K.AsyncKeyword && modifier.kind !== K.AccessorKeyword
        && (keepOverride || modifier.kind !== K.OverrideKeyword))
      .map(modifier => modifier.getText(file) + ' ').join('');
    const typeText = (declaration, owner) => {
      if (declaration.type) return declaration.type.getText(file);
      const type = checker.getTypeAtLocation(declaration);
      const text = checker.typeToString(checker.getBaseTypeOfLiteralType(type), declaration, ts.TypeFormatFlags.NoTruncation);
      if (/\bany\b|=>|\{|\bimport\(/u.test(text)) fail(owner ?? declaration, 'annotate the type of a decorated member');
      return text;
    };
    // Parameters of a generated member standing for `member`'s own (by position).
    const parametersOf = member => member.parameters.filter(parameter => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'))
      .map((parameter, index) => ({
        name: `__tsr_p${index}`,
        rest: Boolean(parameter.dotDotDotToken),
        optional: Boolean(parameter.questionToken || parameter.initializer),
        text: `${parameter.dotDotDotToken ? '...' : ''}__tsr_p${index}${!parameter.dotDotDotToken && (parameter.questionToken || parameter.initializer) ? '?' : ''}: ${typeText(parameter, member)}`,
      }));

    // The member a function value found in the run stands for: an original member, or a
    // function written in the compiled modules specialized into a member for `role`.
    // One function may stand for several members (a module function two decorators return):
    // it is specialized once per member it replaces.
    function memberFor(fn, role) {
      if (originals.has(fn)) return originals.get(fn);
      const owner = role.kind === 'helper' ? node : role.member ?? node;
      if (!specialized.has(owner)) specialized.set(owner, new Map());
      if (specialized.get(owner).has(fn)) return specialized.get(owner).get(fn);
      const tag = tags.get(fn);
      if (!tag) fail(role.member ?? node, 'a decorator must return a function written in the compiled modules (not a bound or built-in function)');
      const name = role.name ?? fresh(`__tsr_d_${className}_fn`);
      const result = { name, static: role.static, kind: role.kind };
      specialized.get(owner).set(fn, result);
      const text = specialize(fn, tag, { ...role, name });
      if (role.into) role.into.push(text);
      else appended.push(text);
      return result;
    }

    function specialize(fn, tag, role) {
      const fnNode = fnNodes[tag.id];
      runtimeNodes.push(fnNode);
      const values = capturesNow(tag);
      const captures = new Map(fnCaptures[tag.id].map((capture, index) => [capture.symbol, { ...capture, ...values[index] }]));
      const fnFile = fnNode.getSourceFile();
      const own = fnNode.parameters.filter(parameter => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));
      if (ts.isArrowFunction(fnNode) && usesThis(fnNode)) {
        fail(fnNode, 'an arrow function a decorator returns cannot use `this` (it is the decorator\'s own)');
      }
      if (role.kind === 'fieldInit' && usesThis(fnNode)) {
        fail(fnNode, 'a field initializer a decorator returns cannot use `this` here: it runs before the object has its fields');
      }
      const thisText = role.static ? className : 'this';
      let restName;
      const prologue = [];
      const generated = role.parameters ?? [];
      own.forEach((parameter, index) => {
        if (!ts.isIdentifier(parameter.name) || parameter.initializer) {
          fail(parameter, 'parameters of a function a decorator returns must be plain names');
        }
        if (parameter.dotDotDotToken) {
          if (role.kind !== 'helper' && own.length !== 1) fail(parameter, 'a rest parameter of a function a decorator returns must be its only parameter');
          restName = parameter.name.text;
          return;
        }
        if (role.kind === 'helper') return;
        const slot = generated[index];
        if (!slot || slot.rest) fail(parameter, 'the function a decorator returns takes more parameters than the member it replaces');
        prologue.push(`let ${parameter.name.text} = ${slot.name};`);
      });
      const spreadRest = () => generated.map(slot => (slot.rest ? '...' : '') + slot.name).join(', ');
      const restSymbol = restName && checker.getSymbolAtLocation(own[own.length - 1].name);

      const importName = (symbol, reference) => importer.nameIn(file, symbol, reference, 'the function a decorator returns');

      function captureText(capture, reference) {
        if (capture.uninitialized) fail(reference, `${reference.text} is not initialized when the decorated class is defined`);
        const value = capture.value;
        if (typeof value === 'function') {
          fail(reference, `${reference.text} holds a function: call it with .call(this, ...) or .apply(this, args)`);
        }
        if (contexts.has(value)) fail(reference, 'a decorator context object can only be read at run time for name, kind, static and private');
        if (writtenInClosures(capture.symbol, capture.declaration)) {
          // One module-level cell per captured variable (per run of its block).
          if (!sharedCells.has(capture.symbol)) sharedCells.set(capture.symbol, new Map());
          const cells = sharedCells.get(capture.symbol);
          const key = capture.token ?? 'unknown';
          if (cells.has(key)) {
            const known = cells.get(key);
            if (capture.token === undefined) fail(reference, `${reference.text} is changed by functions decorators return, and it is unknown which of them share it`);
            if (known.file !== file) fail(reference, `${reference.text} is shared by functions decorators return in two modules, which is unsupported`);
            return known.name;
          }
          const literal = plainLiteral(value);
          if (literal === undefined) fail(reference, `${reference.text} must hold a primitive or an array of primitives`);
          const name = fresh(`__tsr_d_${className}_${capture.name}`);
          const type = checker.typeToString(checker.getTypeAtLocation(capture.declaration), capture.declaration, ts.TypeFormatFlags.NoTruncation);
          moduleCells.push(Array.isArray(value) ? `const ${name}: ${type} = ${literal};` : `let ${name}: ${type} = ${literal};`);
          cells.set(key, { name, file });
          return name;
        }
        const literal = plainLiteral(value);
        if (literal === undefined) fail(reference, `${reference.text} must hold a primitive or an array of primitives when the class is defined`);
        return literal;
      }

      // A call of a captured function: the original member, another link of a chain, or a
      // helper written in the compiled modules.
      function callText(call, capture) {
        const callee = call.expression;
        const value = capture.value;
        if (typeof value !== 'function') return undefined;
        if (ts.isPropertyAccessExpression(callee) && ['call', 'apply'].includes(callee.name.text)) {
          const target = memberFor(value, { kind: 'chain', member: role.member, static: role.static, parameters: role.parameters,
            memberNode: role.memberNode, name: undefined, chainOf: role });
          const [receiver, ...rest] = call.arguments;
          if (!receiver) fail(call, 'call the original member with a receiver');
          const receiverText = receiver.kind === K.ThisKeyword ? thisText : `(${emit(receiver)})`;
          let args;
          if (callee.name.text === 'apply') {
            if (rest.length !== 1 || !ts.isIdentifier(rest[0]) || checker.getSymbolAtLocation(rest[0]) !== restSymbol) {
              fail(call, 'apply the original member to the rest parameter of the function that replaces it');
            }
            args = spreadRest();
          } else {
            args = rest.map(argument => emit(argument)).join(', ');
          }
          const access = target.kind === 'getter' ? `${receiverText}.${target.name}()`
            : target.kind === 'setter' ? `${receiverText}.${target.name}(${args})`
              : `${receiverText}.${target.name}(${args})`;
          return access;
        }
        if (callee === capture.reference) {
          if (originals.has(value)) fail(call, 'call the original member with .call(this, ...) so it has its receiver');
          const target = memberFor(value, { kind: 'helper', static: true, member: role.member });
          return `${className}.${target.name}(${call.arguments.map(argument => emit(argument)).join(', ')})`;
        }
        return undefined;
      }

      const override = child => {
        if (child.kind === K.ThisKeyword && role.static) return thisText;
        if (ts.isSpreadElement(child) && restName && ts.isIdentifier(child.expression)
            && checker.getSymbolAtLocation(child.expression) === restSymbol) {
          if (role.kind === 'helper') return undefined;
          return spreadRest();
        }
        // `context.addInitializer(f)` once the class is defined throws, as tsc's helper does.
        if (ts.isExpressionStatement(child) && ts.isCallExpression(child.expression)
            && ts.isPropertyAccessExpression(child.expression.expression) && child.expression.expression.name.text === 'addInitializer'
            && ts.isIdentifier(child.expression.expression.expression)) {
          const capture = captures.get(symbolOf(checker, child.expression.expression.expression));
          if (capture && !capture.uninitialized && contexts.has(capture.value)) {
            const argument = child.expression.arguments[0];
            const inert = !argument || ts.isFunctionExpression(argument) || ts.isArrowFunction(argument) || ts.isIdentifier(argument);
            if (!inert) fail(argument, 'pass context.addInitializer a function or a variable');
            return 'throw new TypeError("Cannot add initializers after decoration has completed");';
          }
        }
        // `context.access.get(o)`, `.set(o, v)` and `.has(o)`: the member itself.
        if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
            && ts.isPropertyAccessExpression(child.expression.expression) && child.expression.expression.name.text === 'access'
            && ts.isIdentifier(child.expression.expression.expression)) {
          const capture = captures.get(symbolOf(checker, child.expression.expression.expression));
          if (capture && !capture.uninitialized && contexts.has(capture.value)) {
            const context = capture.value;
            const how = child.expression.name.text;
            if (typeof context.name !== 'string') fail(child, 'context.access of a member named by a symbol is unsupported');
            const [object, value] = child.arguments.map(argument => `(${emit(argument)})`);
            if (!object || how === 'set' && !value) fail(child, `pass context.access.${how} its arguments`);
            const name = context.private ? context.name : /^[A-Za-z_$][\w$]*$/u.test(context.name) ? context.name : undefined;
            if (name === undefined) fail(child, 'context.access of a member with a quoted name is unsupported');
            if (how === 'get') return `${object}.${name}`;
            if (how === 'set') return ts.isExpressionStatement(child.parent) ? `${object}.${name} = ${value}` : `(${object}.${name} = ${value}, undefined)`;
            // Every object of the class has its methods and accessors (TypeScript types the
            // argument as the class): `has` is true. For a field, `this` is already initialized
            // when the initializer runs, and another variable is tested with `instanceof`.
            if (how === 'has') {
              const argument = child.arguments[0];
              if (argument.kind !== K.ThisKeyword && !ts.isIdentifier(argument)) fail(child, 'pass context.access.has `this` or a variable');
              if (context.kind === 'field' && !context.static && argument.kind !== K.ThisKeyword) {
                return `(${object} instanceof ${className})`;
              }
              return 'true';
            }
            fail(child, `context.access.${how} is unsupported`);
          }
        }
        if (ts.isCallExpression(child)) {
          let callee = child.expression;
          if (ts.isPropertyAccessExpression(callee) && ['call', 'apply'].includes(callee.name.text)) callee = callee.expression;
          if (ts.isIdentifier(callee)) {
            const capture = captures.get(symbolOf(checker, callee));
            if (capture && !capture.uninitialized && typeof capture.value === 'function') {
              const text = callText(child, { ...capture, reference: callee });
              if (text !== undefined) return text;
            }
          }
          // `target.get.call(this)`: a function held by a captured object (an accessor's target).
          if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee !== child.expression) {
            const capture = captures.get(symbolOf(checker, callee.expression));
            const value = capture && !capture.uninitialized && capture.value && typeof capture.value === 'object'
              ? capture.value[callee.name.text] : undefined;
            if (typeof value === 'function') {
              const text = callText(child, { ...capture, value, reference: callee });
              if (text !== undefined) return text;
            }
          }
        }
        if (ts.isPropertyAccessExpression(child) && ts.isIdentifier(child.expression)) {
          const capture = captures.get(symbolOf(checker, child.expression));
          if (capture && !capture.uninitialized && contexts.has(capture.value)) {
            const property = child.name.text;
            // `metadata` is `context.metadata` as tsc emits it: an object only where the
            // runtime has Symbol.metadata (Node does not), and `undefined` otherwise.
            if (!['name', 'kind', 'static', 'private'].includes(property)
                && !(property === 'metadata' && capture.value.metadata === undefined)) {
              fail(child, `context.${property} is unsupported at run time (only name, kind, static, private, metadata and access)`);
            }
            return literalOf(capture.value[property]);
          }
        }
        // `args.length` and `args[0]` of a member whose calls always pass every argument.
        const fixedArity = generated.every(slot => !slot.rest && !slot.optional);
        if (restName && role.kind !== 'helper' && fixedArity && ts.isIdentifier(child.expression ?? child)
            && checker.getSymbolAtLocation(child.expression) === restSymbol) {
          if (ts.isPropertyAccessExpression(child) && child.name.text === 'length') return String(generated.length);
          if (ts.isElementAccessExpression(child) && ts.isNumericLiteral(child.argumentExpression)
              && !written(child) && generated[Number(child.argumentExpression.text)]) {
            return generated[Number(child.argumentExpression.text)].name;
          }
        }
        if (ts.isIdentifier(child) && valueIdentifier(child)) {
          const symbol = symbolOf(checker, child);
          if (restName && symbol === restSymbol && role.kind !== 'helper') {
            fail(child, 'the rest parameter of a function a decorator returns can only be spread into a call'
            + (fixedArity ? ', or read for its length or an element at a literal index' : ' (the member has optional or rest parameters, so calls may pass fewer)'));
          }
          const capture = captures.get(symbol);
          if (capture) return captureText(capture, child);
          const declaration = declarationOf(symbol);
          if (declaration && !inside(declaration, fnNode)) {
            const declFile = declaration.getSourceFile();
            if (ts.isTypeParameterDeclaration(declaration)) fail(child, 'a function a decorator returns cannot use the decorator\'s type parameters');
            // A module-level name of another module than the class's: imported under an alias.
            if (fnFile !== file && (files.has(declFile) || symbol.flags & ts.SymbolFlags.Alias)) return importName(symbol, child);
            if (fnFile !== file && moduleLevelName(file, child.text)) {
              fail(child, `${child.text} names something else in the decorated class's module`);
            }
          }
          return undefined;
        }
        if (ts.isIdentifier(child) && ts.isTypeReferenceNode(child.parent) && child.parent.typeName === child) {
          const symbol = checker.getSymbolAtLocation(child);
          const declaration = declarationOf(symbol);
          if (declaration && ts.isTypeParameterDeclaration(declaration) && !inside(declaration, fnNode)) {
            fail(child, 'a function a decorator returns cannot use the decorator\'s type parameters');
          }
          if (declaration && !inside(declaration, fnNode) && fnFile !== file
              && (files.has(declaration.getSourceFile()) || symbol.flags & ts.SymbolFlags.Alias)) return importName(symbol, child);
        }
        return undefined;
      };
      const emit = child => emitNode(child, override);

      const body = fnNode.body;
      let bodyText = ts.isBlock(body) ? emit(body).slice(1, -1) : `return (${emit(body)});`;
      bodyText = prologue.join(' ') + bodyText;
      const asyncText = fnNode.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) ? 'async ' : '';
      const star = fnNode.asteriskToken ? '*' : '';
      const member = role.memberNode;
      switch (role.kind) {
        case 'method':
        case 'chain': {
          const base = role.chainOf ?? role;
          if (base.kind === 'getter' || base.kind === 'setter') return accessorText(base);
          const returnType = member.type ? `: ${member.type.getText(file)}` : '';
          return `${role.final ? modifiersOf(member, true) : base.static ? 'static ' : ''}${asyncText}${star}${role.name}(${(base.parameters ?? []).map(slot => slot.text).join(', ')})${returnType} {${bodyText}}`;
        }
        case 'getter':
        case 'setter':
          return accessorText(role);
        case 'fieldInit':
          return `static ${role.name}(${role.parameters.map(slot => slot.text).join(', ')}): ${role.valueType} {${bodyText}}`;
        case 'init':
          return `${role.static ? 'static ' : ''}${role.name}(): void {${bodyText}}`;
        case 'helper': {
          if (usesThis(fnNode)) fail(fnNode, 'a function a decorator calls without a receiver cannot use `this`');
          const parameters = own.map(parameter => emit(parameter)).join(', ');
          const returnType = fnNode.type ? `: ${emit(fnNode.type)}` : '';
          return `static ${asyncText}${star}${role.name}(${parameters})${returnType} {${bodyText}}`;
        }
        default:
          throw new Error('unknown role ' + role.kind);
      }
      function accessorText(base) {
        const valueType = base.valueType;
        if (base.kind === 'getter') {
          if (own.length) fail(fnNode, 'a getter a decorator returns takes no parameters');
          if (role.final) return `${modifiersOf(member, true)}get ${role.name}(): ${valueType} {${bodyText}}`;
          return `${base.static ? 'static ' : ''}${role.name}(): ${valueType} {${bodyText}}`;
        }
        if (role.final) return `${modifiersOf(member, true)}set ${role.name}(${base.parameters[0].text}) {${bodyText}}`;
        return `${base.static ? 'static ' : ''}${role.name}(${base.parameters[0].text}): void {${bodyText}}`;
      }
    }

    // Renames original member `member` (a method or accessor) so replacements can call it.
    function renameOriginal(member, fn, kind) {
      const name = renamedFor(member, kind === 'method' ? 'method' : kind === 'getter' ? 'get' : 'set');
      const nameStart = member.name.getStart(file);
      const keywordStart = kind === 'method' ? nameStart
        : member.getChildren(file).find(child => child.kind === K.GetKeyword || child.kind === K.SetKeyword).getStart(file);
      const overrideModifier = member.modifiers?.find(modifier => modifier.kind === K.OverrideKeyword);
      if (overrideModifier) fileEdits.push(blank(file.text, overrideModifier.getStart(file), overrideModifier.end));
      fileEdits.push({ start: keywordStart, end: member.name.end, text: name });
      if (kind === 'getter' && !member.type) fileEdits.push({ start: member.parameters.end + 1, end: member.parameters.end + 1, text: `: ${typeText(member, member)}` });
      if (kind === 'setter') fileEdits.push({ start: member.parameters.end + 1, end: member.parameters.end + 1, text: ': void' });
      originals.set(fn, { name, static: isStatic(member), kind: 'method' });
      return name;
    }


    for (const entry of info.members.values()) {
      const member = entry.item.member;
      const apps = entry.apps;
      if (!member) {
        // A class decorator: it may only observe or record the class (definition time).
        for (const app of apps) {
          if (app.result !== undefined && app.result !== app.args[0] && !replacements?.decorators.has(entry.item.decorator)) {
            fail(entry.item.decorator, 'a class decorator replacing the class must return a class written in the decorator, '
              + 'a mixin\'s application to it, or a module-level class declaration without class decorators');
          }
        }
        continue;
      }
      if (entry.item.parameter) continue;
      if (legacy) lowerLegacyMember(member, apps);
      else lowerStandardMember(member, apps);
    }
    // Construction runs the initializers methods' decorators add first, then each instance field
    // in order, each followed by the initializers its decorators add: calls waiting for the next
    // field go into its initializer, written as `C.seq(C.hook(), initializer)` (arguments are
    // evaluated in order).
    let pending = [...instanceInits];
    let seq;
    for (const member of node.members) {
      if (!ts.isPropertyDeclaration(member) || isStatic(member)
          || member.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword || modifier.kind === K.AbstractKeyword)) continue;
      if (pending.length && member.initializer) {
        const needsThis = pending.find(init => !init.static);
        if (needsThis) {
          fail(member, 'an initializer a decorator adds for each instance runs before this field is initialized, '
            + 'where it cannot use `this` (the object does not exist yet)');
        }
        if (!seq) {
          seq = fresh(`__tsr_d_${className}_seq`);
          appended.push(`static ${seq}<V>(__tsr_ready: boolean, value: V): V { return value; }`);
        }
        const hook = fresh(`__tsr_d_${className}_before_${memberName(member).replace(/^#/u, '')}`);
        appended.push(`static ${hook}(): boolean { ${pending.map(init => `${className}.${init.name}();`).join(' ')} return true; }`);
        const prefix = `${className}.${seq}(${className}.${hook}(), `;
        if (member.modifiers?.some(modifier => modifier.kind === K.AccessorKeyword)) accessorPrefix.set(member, prefix);
        else {
          fileEdits.push({ start: member.initializer.getStart(file), end: member.initializer.getStart(file), text: prefix, order: -1 });
          fileEdits.push({ start: member.initializer.end, end: member.initializer.end, text: ')', order: 2 });
        }
        pending = [];
      }
      pending.push(...fieldInits.get(member) ?? []);
    }
    for (const finish of deferred) finish();
    if (pending.length) {
      const calls = pending.map(init => `${init.static ? className : 'this'}.${init.name}();`).join(' ');
      const ctor = node.members.find(ts.isConstructorDeclaration);
      const extended = node.heritageClauses?.some(clause => clause.token === K.ExtendsKeyword);
      if (ctor) {
        const statements = ctor.body.statements;
        const superCall = extended && statements.find(statement => ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
          && statement.expression.expression.kind === K.SuperKeyword);
        if (extended && (!superCall || superCall !== statements[0])) fail(ctor, 'call super(...) first in a class whose decorators add initializers');
        const at = superCall ? superCall.end : ctor.body.getStart(file) + 1;
        fileEdits.push({ start: at, end: at, text: ' ' + calls });
      } else if (extended) {
        fail(node, 'a subclass whose decorators add initializers needs a constructor calling super(...)');
      } else {
        appended.push(`constructor() { ${calls} }`);
      }
    }
    // When decorators could reach the class as it is defined (a class decorator, a decorator of a
    // static field, or an initializer added for the class), its static fields take the values
    // they have once the modules have loaded, as after a static block.
    // Legacy decorators receive the class (or its prototype, whose constructor it is) itself.
    const reachesClass = legacy || [...info.members.values()].some(entry => !entry.item.member
      || ts.isPropertyDeclaration(entry.item.member) && isStatic(entry.item.member)
      || entry.apps.some(app => app.inits.length && (legacy || app.args[1]?.static)));
    if (reachesClass) appended.push('static {}');
    const close = node.end - 1;
    fileEdits.push({ start: close, end: close, text: '\n' + appended.join('\n') + '\n', order: 1 });
    // Module data the decorators filled takes its value from the modules loaded at compile time,
    // as after top-level code filling it.
    const after = statementOfClass(node).end;
    fileEdits.push({ start: after, end: after, text: '\n{}', order: 1 });
    if (moduleCells.length) {
      const at = afterImports(file);
      fileEdits.push({ start: at, end: at, text: moduleCells.join('\n') + '\n', order: -1 });
      if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
      evaluationExtras.get(file).push(...moduleCells);
    }

    function lowerStandardMember(member, apps) {
      const context = apps[0].args[1];
      const kind = context.kind;
      const isStaticMember = Boolean(context.static);
      if (kind === 'method' || kind === 'getter' || kind === 'setter') {
        const original = apps[0].args[0];
        let current = original;
        for (const app of apps) {
          if (app.args[0] !== current) fail(member, 'decorators applied out of order');
          if (typeof app.result === 'function') current = app.result;
          else if (app.result !== undefined) fail(member, 'a method decorator must return a function or undefined');
        }
        if (!isStaticMember) for (const app of apps) instanceInits.push(...initializersOf(app, member));
        if (current === original) return;
        if (member.typeParameters?.length) fail(member, 'decorators replacing generic methods are unsupported');
        const parameters = kind === 'getter' ? [] : parametersOf(member);
        const valueType = kind === 'getter' ? typeText(member, member) : kind === 'setter' ? typeText(member.parameters[0], member) : undefined;
        const roleKind = kind;
        renameOriginal(member, original, kind);
        // The chain: each result calls the one before it; the last takes the member's name.
        const chain = apps.filter(app => typeof app.result === 'function').map(app => app.result);
        chain.forEach((fn, index) => {
          const final = index === chain.length - 1;
          memberFor(fn, { kind: roleKind, final, static: isStaticMember, parameters, valueType, member, memberNode: member,
            name: final ? memberName(member) : fresh(`__tsr_d_${className}_${memberName(member).replace(/^#/u, '')}_link`) });
        });
        if (kind === 'method') {
          // The original declaration keeps its body under its new name; drop `async`/`*` only
          // from the generated member (they belong to the function the decorator returned).
        }
        return;
      }
      if (kind === 'field') {
        const transforms = apps.map(app => app.result).filter(result => result !== undefined);
        if (transforms.some(result => typeof result !== 'function')) fail(member, 'a field decorator must return a function or undefined');
        if (isStaticMember) return;
        const inits = apps.flatMap(app => initializersOf(app, member));
        if (inits.length) fieldInits.set(member, inits);
        if (!transforms.length) return;
        if (!member.initializer) fail(member, 'a field a decorator transforms needs an initializer');
        const valueType = typeText(member, member);
        let text = emitNode(member.initializer, () => undefined);
        // Applied in the order the decorators are written (the reverse of the order they ran).
        for (const fn of [...transforms].reverse()) {
          const target = memberFor(fn, { kind: 'fieldInit', static: true, member, memberNode: member, valueType,
            parameters: [{ name: '__tsr_p0', text: `__tsr_p0: ${valueType}` }], name: fresh(`__tsr_d_${className}_init_${memberName(member).replace(/^#/u, '')}`) });
          text = `${className}.${target.name}(${text})`;
        }
        fileEdits.push({ start: member.initializer.getStart(file), end: member.initializer.end, text });
        return;
      }
      if (kind === 'accessor') {
        lowerAccessor(member, apps);
        return;
      }
      fail(member, 'unsupported decorator kind: ' + kind);
    }

    function initializersOf(app, member) {
      return app.inits.map((fn, index) => {
        if (typeof fn !== 'function') fail(member, 'addInitializer needs a function');
        // One not using `this` is a static member: it can run before the object has its fields.
        const tag = tags.get(fn);
        const statik = Boolean(tag) && !usesThis(fnNodes[tag.id]);
        return memberFor(fn, { kind: 'init', static: statik, member, memberNode: member,
          name: fresh(`__tsr_d_${className}_init${index}`) });
      });
    }

    function lowerLegacyMember(member, apps) {
      const first = apps[0];
      const [target, key] = first.args;
      if (ts.isPropertyDeclaration(member)) {
        for (const app of apps) if (app.result !== undefined) fail(member, 'a property decorator returning a value is unsupported');
        return;
      }
      if (!first.before) fail(member, 'unsupported decorator');
      const after = Object.getOwnPropertyDescriptor(target, key);
      const statik = typeof target === 'function';
      if (ts.isMethodDeclaration(member)) {
        if (after.value === first.before.value) return;
        if (member.typeParameters?.length) fail(member, 'decorators replacing generic methods are unsupported');
        if (typeof after.value !== 'function') fail(member, 'a method decorator must leave a function');
        renameOriginal(member, first.before.value, 'method');
        memberFor(after.value, { kind: 'method', final: true, static: statik, parameters: parametersOf(member), member, memberNode: member,
          name: memberName(member) });
        return;
      }
      if (ts.isAccessor(member)) {
        // Both halves of an accessor pair share one descriptor: lower each that changed.
        const pair = node.members.filter(other => ts.isAccessor(other) && other.name.getText(file) === member.name.getText(file)
          && isStatic(other) === statik);
        for (const half of pair) {
          const getter = ts.isGetAccessorDeclaration(half);
          const before = getter ? first.before.get : first.before.set;
          const now = getter ? after.get : after.set;
          if (now === before) continue;
          if (typeof now !== 'function') fail(member, 'an accessor decorator must leave the accessor\'s functions');
          const kind = getter ? 'getter' : 'setter';
          const valueType = getter ? typeText(half, half) : typeText(half.parameters[0], half);
          renameOriginal(half, before, kind);
          memberFor(now, { kind, final: true, static: statik, parameters: getter ? [] : parametersOf(half), valueType, member: half,
            memberNode: half, name: memberName(half) });
        }
        return;
      }
      fail(member, 'unsupported decorator target');
    }

    function lowerAccessor(member, apps) {
      const statik = isStatic(member);
      const valueType = typeText(member, member);
      const name = memberName(member);
      const storage = statik ? fresh(`__tsr_d_${className}_${name.replace(/^#/u, '')}_storage`) : '#' + fresh(`__tsr_d_${name.replace(/^#/u, '')}`);
      const access = `${statik ? className : 'this'}.${storage}`;
      const originalGet = apps[0].args[0].get;
      const originalSet = apps[0].args[0].set;
      let get = originalGet;
      let set = originalSet;
      const inits = [];
      for (const app of apps) {
        if (app.result === undefined) continue;
        if (typeof app.result !== 'object' || app.result === null) fail(member, 'an accessor decorator must return an object or undefined');
        if (app.result.get) get = app.result.get;
        if (app.result.set) set = app.result.set;
        if (app.result.init) inits.push(app.result.init);
      }
      const extra = apps.flatMap(app => app.inits);
      if (statik) {
        inits.length = 0;
        if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
        if (get !== originalGet || name.startsWith('#')) {
          const targetClass = evalCache.get(file.fileName).__tsr_read(className);
          const value = originalGet.call(targetClass);
          const literal = staticLiteral(value);
          if (literal === undefined) {
            fail(member, 'a static accessor whose getter a decorator replaces must hold a plain value once the modules load');
          }
          evaluationExtras.get(file).push(`Object.defineProperty(${className}, ${JSON.stringify(storage)}, { value: ${literal} });`);
        } else {
          evaluationExtras.get(file).push(`Object.defineProperty(${className}, ${JSON.stringify(storage)}, { get() { return ${className}.${name}; } });`);
        }
      }
      if (extra.length && !statik) fieldInits.set(member, apps.flatMap(app => initializersOf(app, member)));
      const modifiers = modifiersOf(member, true);
      let initializer = member.initializer ? emitNode(member.initializer, () => undefined) : undefined;
      if (inits.length && !statik) {
        if (!initializer) fail(member, 'an accessor a decorator initializes needs an initializer');
        for (const fn of [...inits].reverse()) {
          const target = memberFor(fn, { kind: 'fieldInit', static: true, member, memberNode: member, valueType,
            parameters: [{ name: '__tsr_p0', text: `__tsr_p0: ${valueType}` }], name: fresh(`__tsr_d_${className}_init_${name.replace(/^#/u, '')}`) });
          initializer = `${className}.${target.name}(${initializer})`;
        }
      }
      const parts = [''];
      const getName = get === originalGet ? undefined : fresh(`__tsr_d_${className}_get_${name.replace(/^#/u, '')}`);
      const setName = set === originalSet ? undefined : fresh(`__tsr_d_${className}_set_${name.replace(/^#/u, '')}`);
      if (getName) {
        parts.push(`${statik ? 'static ' : ''}${getName}(): ${valueType} { return ${access}; }`);
        originals.set(originalGet, { name: getName, static: statik, kind: 'method' });
        memberFor(get, { kind: 'getter', final: true, static: statik, parameters: [], valueType, member, memberNode: member, name, into: parts });
      } else {
        parts.push(`${modifiers}get ${name}(): ${valueType} { return ${access}; }`);
      }
      const setParameters = [{ name: '__tsr_p0', text: `__tsr_p0: ${valueType}` }];
      if (setName) {
        parts.push(`${statik ? 'static ' : ''}${setName}(__tsr_v: ${valueType}): void { ${access} = __tsr_v; }`);
        originals.set(originalSet, { name: setName, static: statik, kind: 'method' });
        memberFor(set, { kind: 'setter', final: true, static: statik, parameters: setParameters, valueType, member, memberNode: member, name, into: parts });
      } else {
        parts.push(`${modifiers}set ${name}(__tsr_v: ${valueType}) { ${access} = __tsr_v; }`);
      }
      accessorsDone.add(member);
      const start = member.modifiers?.find(modifier => !ts.isDecorator(modifier))?.getStart(file) ?? member.name.getStart(file);
      deferred.push(() => {
        const value = initializer === undefined ? undefined : withPrefix(member, initializer);
        parts[0] = `${statik ? 'static ' : ''}${storage}${value === undefined ? '!' : ''}: ${valueType}${value === undefined ? '' : ' = ' + value};`;
        fileEdits.push({ start, end: member.end, text: parts.join(' ') });
      });
    }
  }

  // ---- `accessor` fields no decorator changes: a private field and an accessor pair.
  function lowerAccessors() {
    for (const classNode of accessorClasses) {
      const file = classNode.getSourceFile();
      for (const member of classNode.members) {
        if (accessorsDone.has(member) || !member.modifiers?.some(modifier => modifier.kind === K.AccessorKeyword)) continue;
        if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) fail(member.name, 'computed member names are unsupported');
        const statik = member.modifiers.some(modifier => modifier.kind === K.StaticKeyword);
        if (statik && !nameOfClass(classNode)) fail(member, 'static accessors of anonymous classes are unsupported');
        const name = member.name.text;
        let valueType;
        if (member.type) valueType = member.type.getText(file);
        else {
          valueType = checker.typeToString(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(member)), member, ts.TypeFormatFlags.NoTruncation);
          if (/\bany\b|=>|\{|\bimport\(/u.test(valueType)) fail(member, 'annotate the type of an accessor field');
        }
        const storageName = freshName(`__tsr_a_${name.replace(/^#/u, '')}`);
        const storage = statik ? storageName : '#' + storageName;
        if (statik && decoratedNodes.has(classNode)) {
          // The class's statics take their values from the modules as written, where the
          // storage is the accessor's own: read it through the accessor.
          if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
          evaluationExtras.get(file).push(`Object.defineProperty(${nameOfClass(classNode)}, ${JSON.stringify(storageName)}, { get() { return ${nameOfClass(classNode)}.${name}; } });`);
        }
        const access = `${statik ? nameOfClass(classNode) : 'this'}.${storage}`;
        const modifiers = (member.modifiers ?? []).filter(modifier => !ts.isDecorator(modifier) && modifier.kind !== K.AccessorKeyword)
          .map(modifier => modifier.getText(file) + ' ').join('');
        const initializer = member.initializer ? ' = ' + withPrefix(member, member.initializer.getText(file)) : '';
        const text = `${statik ? 'static ' : ''}${storage}${initializer ? '' : '!'}: ${valueType}${initializer}; `
          + `${modifiers}get ${name}(): ${valueType} { return ${access}; } `
          + `${modifiers}set ${name}(__tsr_v: ${valueType}) { ${access} = __tsr_v; }`;
        const start = member.modifiers.find(modifier => !ts.isDecorator(modifier)).getStart(file);
        edits.get(file).push({ start, end: member.end, text });
      }
    }
  }
}

