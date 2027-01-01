// Objects of the program held by dynamic values: class instances, records whose fields change,
// `Date`s, `Map`s and `Set`s. The dynamic value holds the object itself, so `===` and later
// changes are seen through it. Each type a program puts into a dynamic value is noted here and
// described to the emitter (native/src/emitter/dynamic_host.rs), which says what
// `JSON.stringify`, `console.log`, `String` and property reads do with it. `instanceof` tells
// such a value apart again, and a value it narrows is read back as the object.
import ts from 'typescript';
import { isErrorHierarchy } from './instance-writes.mjs';

// Conversions to primitives the dynamic value could not perform.
const CONVERSIONS = ['valueOf', '@@toPrimitive', '@@toStringTag'];
const NUMERIC_VIEW = /^host<view_(u8c?|i8|[ui]16|[ui]32|f16|f32|f64)>$/u;
const VIEW_NAMES = { u8: 'Uint8Array', u8c: 'Uint8ClampedArray', i8: 'Int8Array', u16: 'Uint16Array', i16: 'Int16Array', u32: 'Uint32Array',
  i32: 'Int32Array', f16: 'Float16Array', f32: 'Float32Array', f64: 'Float64Array' };
const PRIMITIVES = ['f64', 'text', 'bool'];
const NUMERIC_TYPED = /^typed<(u8c?|i8|[ui]16|[ui]32|f16|f32|f64)>$/u;
const FILE_BYTES = 'these may be the bytes readFileSync or readFile gives without an encoding, a Buffer in Node.js, which cannot be kept as a '
  + 'dynamically typed value; copy them with new Uint8Array(bytes)';
const TYPED_NAMES = Object.values(VIEW_NAMES);
const COLLECTION_REASON = 'a Map or Set held by a dynamic value must keep its identity';

export function createDynamicHosts(ctx) {
  const { checker, fail } = ctx;
  // IR type to what holds it, in the order the program first boxes them.
  const hosts = new Map();
  let predicated;

  const classInfo = type => {
    const name = ctx.classOf(type);
    return name && ctx.classList().find(info => info.name === name);
  };

  function kindOf(type) {
    if (type === 'date') return 'date';
    // (Of the typed arrays, a view of its buffer is an object of its own: src/buffer-views.mjs.)
    if (NUMERIC_VIEW.test(type ?? '')) return 'typed';
    if (ctx.funcOf(type)) return 'function';
    const held = ctx.sharedCollectionOf(type);
    if (held) return ctx.mapOf(held.items.type) ? 'map' : ctx.setOf(held.items.type) ? 'set' : undefined;
    if (ctx.mapOf(type) || ctx.setOf(type)) return 'collection';
    // (A record with a symbol index keeps its symbol table in the dynamic object instead.)
    if (ctx.sharedRecordOf(type) && !ctx.definedOf(type) && !ctx.nullishOf(type)) {
      return ctx.symbolRecord(type) ? undefined : 'record';
    }
    // (Classes a union joins are held under one handle, as those of a hierarchy are.)
    if (type?.startsWith('class<') && ctx.unionRoot(ctx.classOf(type))) {
      return ctx.classList().some(info => info.root?.name === ctx.classOf(type) && (info.synthetic || isErrorHierarchy(info, ctx.errorRoot())))
        ? undefined : 'class';
    }
    const info = type?.startsWith('class<') ? classInfo(type) : undefined;
    return info && !info.synthetic && !isErrorHierarchy(info, ctx.errorRoot()) ? 'class' : undefined;
  }

  // The element kind of a typed array the program does not hold as a view of its buffer.
  const unviewed = type => (type === 'bytes' ? 'u8' : NUMERIC_TYPED.exec(type ?? '')?.[1]);

  // The handle type of a Map or Set type the program shares.
  const sharedType = type => (kindOf(type) === 'collection' ? ctx.sharedType(type) : undefined);

  // Notes the objects a value of the type holds, which is about to become a dynamic value.
  // `share` asks for a Map or Set that is not shared yet to become one (the lowering restarts).
  function register(type, tsType, node, { share = true, seen = new Set() } = {}) {
    const options = { share, seen };
    const inner = ctx.nullishOf(type) ?? ctx.definedOf(type);
    if (inner) return register(inner, tsType && checker.getNonNullableType(tsType), node, options);
    const members = ctx.unionOf(type);
    if (members) {
      const parts = tsType ? (tsType.isUnion() ? tsType.types : [tsType]) : [];
      for (const member of members) {
        register(member, parts.find(part => ctx.heldMember(ctx.valueType(part)) === member), node, options);
      }
      return;
    }
    const element = ctx.elementOf(type);
    if (element) {
      return register(element, tsType && checker.getIndexTypeOfType(tsType, ts.IndexKind.Number), node, options);
    }
    const entry = ctx.dictOf(type);
    if (entry) return register(entry, tsType && checker.getIndexTypeOfType(tsType, ts.IndexKind.String), node, options);
    const kind = kindOf(type);
    if (kind === 'collection') {
      if (share) ctx.failShared(node, ctx.shareableKind(type), COLLECTION_REASON);
      return;
    }
    // A typed array the program does not hold as a view yet (the lowering restarts).
    if (share && unviewed(type)) {
      ctx.requestViews(node, unviewed(type), `a ${type} value cannot become a dynamically typed value`);
    }
    if (kind === 'typed' && ctx.fileBytes(node)) fail(node, FILE_BYTES);
    if (kind) {
      ctx.keep(type, tsType, node);
      if (hosts.has(type)) hosts.get(type).tsTypes.push(tsType);
      else hosts.set(type, { tsTypes: [tsType], kind, tsType: tsType ?? (kind === 'record' ? ctx.recordSource(type) : undefined), node });
      return;
    }
    const fields = ctx.recordFields(type);
    if (!fields || seen.has(type)) return;
    seen.add(type);
    for (const field of fields) {
      const property = tsType && checker.getPropertyOfType(tsType, field.name);
      register(field.type, property && checker.getTypeOfSymbolAtLocation(property, node), node, options);
    }
  }

  // Whether a value of the type is an object a dynamic value holds as it is.
  const isHost = type => Boolean(kindOf(type));

  // Whether a type predicate's function returns true only for values its tests of the parameter
  // (`instanceof`, `typeof`) show to be of the asserted type.
  function testsInstance(node) {
    const fn = node.parent;
    const result = fn.body && ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0])
      && fn.body.statements[0].expression : fn.body;
    if (!result || !ts.isIdentifier(node.parameterName)) return false;
    const symbolOf = name => {
      const symbol = checker.getSymbolAtLocation(name);
      return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    };
    const parameter = value => ts.isIdentifier(value) && value.text === node.parameterName.text;
    // What a true result shows the value to be: any of a list, or undefined where it shows nothing.
    const shown = expression => {
      expression = ctx.stripParens(expression);
      if (!ts.isBinaryExpression(expression)) return undefined;
      const left = ctx.stripParens(expression.left), right = ctx.stripParens(expression.right);
      const operator = expression.operatorToken.kind;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return shown(left) ?? shown(right);
      if (operator === ts.SyntaxKind.BarBarToken) {
        const parts = [shown(left), shown(right)];
        return parts.includes(undefined) ? undefined : parts.flat();
      }
      if (operator === ts.SyntaxKind.InstanceOfKeyword) return parameter(left) && symbolOf(right) ? [symbolOf(right)] : undefined;
      if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isTypeOfExpression(left) && ts.isStringLiteralLike(right)
          && parameter(ctx.stripParens(left.expression))) return [right.text];
      return undefined;
    };
    const found = shown(result);
    const asserted = checker.getTypeFromTypeNode(node.type);
    const members = asserted.isUnion() ? asserted.types : [asserted];
    const primitives = { string: ts.TypeFlags.String, number: ts.TypeFlags.Number, undefined: ts.TypeFlags.Undefined };
    return Boolean(found) && found.every(fact => typeof fact !== 'string' ? members.some(member => member.symbol === fact)
      : fact === 'boolean' ? members.filter(member => member.flags & ts.TypeFlags.BooleanLiteral).length === 2
        : members.some(member => member.flags & (primitives[fact] ?? 0)));
  }

  // The classes, `Date` and the typed arrays that type predicates of the program assert: a value TypeScript
  // narrows to one of them need not be an object of it.
  function asserted() {
    if (predicated) return predicated;
    predicated = new Set();
    const visit = node => {
      if (ts.isTypePredicateNode(node) && node.type && !testsInstance(node)) {
        const type = ctx.valueType(checker.getTypeFromTypeNode(node.type));
        const held = type && (ctx.definedOf(type) ?? type);
        if (held) for (const one of [held, ...ctx.unionOf(held) ?? []]) predicated.add(one);
      }
      ts.forEachChild(node, visit);
    };
    for (const file of ctx.sourceFiles()) visit(file);
    return predicated;
  }

  // Whether `node`, a dynamic value TypeScript narrowed to `type`, can be read as the object:
  // only `instanceof` narrows `unknown` or `any` to a class there.
  function narrowable(type, node) {
    // (Of a union, each member is one of these or a primitive.)
    const parts = ctx.unionOf(type) ?? [type];
    const objects = parts.filter(part => !PRIMITIVES.includes(part));
    if (!objects.length || asserted().has(type) || objects.some(part => !['class', 'date', 'typed'].includes(kindOf(part)) && !unviewed(part) || asserted().has(part))) return false;
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    const symbol = name && checker.getSymbolAtLocation(name);
    if (!symbol?.valueDeclaration) return false;
    const declared = checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration);
    if (!(declared.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))) return false;
    // (A typed array is read out as the view it is held as: the lowering restarts.)
    const typed = objects.find(unviewed);
    if (typed) ctx.requestViews(node, unviewed(typed), `a dynamically typed value cannot be read as ${type}`);
    return true;
  }

  // A dynamic value `narrowable` as the union `type`, read by what it holds.
  function readUnion(value, type, node) {
    const name = '__tsr_member_input' + ctx.next();
    const variable = { kind: 'variable', name };
    const members = ctx.unionOf(type);
    const read = members.map(member => ({
      test: PRIMITIVES.includes(member) ? { kind: 'dyn', op: 'typeis', args: [variable], name: { f64: 'number', bool: 'boolean', text: 'string' }[member] }
        : kindOf(member) === 'class' ? { kind: 'dyn', op: 'ishost', args: [variable], type: member }
          : { kind: 'dyn', op: 'ishost', args: [variable], name: kindOf(member) === 'date' ? 'Date' : VIEW_NAMES[NUMERIC_VIEW.exec(member)[1]] },
      value: ctx.coerce({ type: member, ir: { kind: 'dyn', op: 'unbox', args: [variable], type: member } }, type, node),
    }));
    const last = read.pop();
    return { type, ir: { kind: 'bind', name, value: value.ir,
      then: read.reduceRight((no, { test, value: yes }) => ({ kind: 'conditional', test, yes, no }), last.value) } };
  }

  // `value instanceof right` of a dynamic value.
  function instanceTest(node, value, locals) {
    const right = ctx.stripParens(node.right);
    if (ts.isIdentifier(right) && ['Date', 'Map', 'Set', ...TYPED_NAMES].includes(right.text) && ctx.builtin(right)) {
      return { type: 'bool', ir: { kind: 'dyn', op: 'ishost', args: [value.ir], name: right.text } };
    }
    const info = (ts.isIdentifier(right) || ts.isPropertyAccessExpression(right)) && ctx.classNamed(right);
    // A built-in error, or a class extending Error: the value holds one as a caught value does.
    if (!info || isErrorHierarchy(info, ctx.errorRoot())) {
      const tested = ctx.reasonTest(right, { kind: 'primitivereason', value: value.ir }, locals);
      if (tested) return tested;
    }
    if (!info || info.synthetic || info.generic || isErrorHierarchy(info, ctx.errorRoot()) || info.statics?.has('@@hasInstance')) {
      fail(node, 'instanceof of a dynamically typed value is supported only for Array, Date, Map, Set, typed arrays, built-in errors and classes '
        + '(other than generic classes)');
    }
    const type = `class<${info.root.name}>`;
    const name = '__tsr_instance_input' + ctx.next();
    const variable = { kind: 'variable', name };
    let test = { kind: 'dyn', op: 'ishost', args: [variable], type };
    if (info !== info.root) {
      test = { kind: 'conditional', test, no: { kind: 'literal', type: 'bool', value: 'false' },
        yes: { kind: 'instanceof', value: { kind: 'dyn', op: 'unbox', args: [variable], type }, class: info.name } };
    }
    return { type: 'bool', ir: { kind: 'bind', name, value: value.ir, then: test } };
  }

  // The methods and accessors on an object's prototypes, and its `toString`.
  function prototypeOf(info, node) {
    const inherited = new Set();
    let toString;
    const members = new Map();
    for (let current = info; current; current = current.base) {
      for (const [key, member] of current.members) if (!members.has(key)) members.set(key, member);
    }
    for (const key of CONVERSIONS) {
      if (members.has(key)) fail(node, `a dynamic value cannot hold an object of a class with ${key.replace('@@', 'Symbol.')}`);
    }
    for (const [key, member] of members) {
      if (member.kind === 'field' || member.static || key.startsWith('#') || key.startsWith('@@')) continue;
      inherited.add(key);
    }
    // The dynamic value has no symbol-keyed properties of its own or its prototypes'.
    let computed = false;
    for (let current = info; current; current = current.base) {
      computed ||= Boolean(current.node?.members.some(member => member.name && ts.isComputedPropertyName(member.name)
        && checker.getTypeAtLocation(member.name.expression).flags & ts.TypeFlags.ESSymbolLike));
    }
    if (computed || [...members.keys()].some(key => key.startsWith('@@'))) {
      fail(node, 'a dynamic value cannot hold an object of a class with symbol-keyed members');
    }
    const own = members.get('toString');
    if (own) {
      const binding = own.binding;
      if (own.kind !== 'method' || own.static || !binding || binding.generic || binding.params.length || binding.result !== 'text') {
        fail(node, 'a dynamic value cannot hold an object whose toString is not a method without parameters returning a string');
      }
      toString = binding.name;
    }
    return { inherited: [...inherited], toString };
  }

  function describeClass(type, host, uses) {
    const root = ctx.classOf(type);
    const concrete = ctx.properties().hierarchyOf(root, host.node, 'a dynamic value holding an object');
    return concrete.map(info => {
      const label = ctx.className(info);
      if (!label) fail(host.node, 'a dynamic value cannot hold an object of an anonymous class');
      const { inherited, toString } = prototypeOf(info, host.node);
      const fields = ctx.properties().ownProperties(info, host.node);
      const computed = fields.find(field => field.getter || field.absent);
      if (computed) fail(host.node, `a dynamic value cannot hold an object with the accessor or method ${computed.key}`);
      for (const field of fields) {
        const declared = ctx.properties().declaredType(info, field, host.node, 'a dynamic value');
        register(field.type, declared, host.node, { share: false });
      }
      const toJson = ctx.properties().toJson(info, host.node);
      if (toJson && uses.json) register(toJson.result, undefined, host.node, { share: false });
      // (`row.close()` of an `any` value holding an object of the class.)
      const methods = uses.calls ? ctx.methodCalls(info, type, uses.called, host) : [];
      return { class: info.name, label, ...methods.length ? { methods } : {}, keys: fields.map(field => ({ key: field.key, field: field.ir })),
        inherited, ...toString ? { toString } : {}, ...toJson ? { toJson: toJson.name } : {} };
    });
  }

  // The descriptions of the noted types, once lowering has seen every use of dynamic values.
  function finish(uses) {
    const described = [];
    // (Describing one notes the types its properties hold, and the functions the program takes.)
    const direct = uses.calls;
    const adapt = () => {
      if (ctx.adaptFunctions([...hosts].filter(([, host]) => host.kind === 'function').map(([type]) => type))) uses.calls = true;
    };
    for (let index = 0; ; index++) {
      if (!index || index === hosts.size) adapt();
      if (index >= hosts.size) break;
      const [type, host] = [...hosts][index];
      const entry = { type, kind: host.kind };
      const members = ctx.objectUnion(type);
      if (members) {
        fail(host.node, `an object of the union ${members}, whose members are objects of their own here, cannot become a dynamically typed value;`
          + ' give the place it is passed to the type of the object');
      }
      const tsType = host.tsType && checker.getNonNullableType(host.tsType)
        || (host.kind === 'class' && classInfo(type) ? checker.getTypeAtLocation(classInfo(type).node) : undefined);
      if (host.kind === 'class') entry.classes = describeClass(type, host, uses);
      if (host.kind === 'function') {
        try {
          if (uses.calls) entry.call = ctx.callOf(type, host);
        } catch (error) {
          // (A program that only passes functions on stops where one is called that cannot be.)
          if (direct) throw error;
        }
        described.push(entry);
        continue;
      }
      if (host.kind === 'record' && !tsType) fail(host.node, `a ${type} value cannot become a dynamically typed value here`);
      if (host.kind === 'record') {
        const shape = ctx.jsonShape(tsType, type, host.node, uses.json ? 'json' : 'order');
        entry.record = shape.id;
        ctx.boxedRecord(shape.id);
        for (const field of ctx.recordFields(type)) {
          const property = checker.getPropertyOfType(tsType, field.name);
          // (Refused here, the program is lowered again with these objects kept dynamic.)
          const held = ctx.nullishOf(field.type) ?? ctx.definedOf(field.type) ?? field.type;
          if (ctx.sharedCollectionOf(held) && !kindOf(held)) {
            fail(host.node, `a ${type} value cannot become a dynamically typed value: its property ${field.name} is an array or dictionary the program shares`);
          }
          register(field.type, property && checker.getTypeOfSymbolAtLocation(property, host.node), host.node,
            { share: false });
        }
      }
      if (uses.json && !['map', 'set', 'typed'].includes(host.kind)) {
        entry.json = host.kind === 'date' ? { t: 'date' } : ctx.jsonShape(tsType, type, host.node, 'json');
      }
      // (Printing an object with a function in a field stops the program, as printing a function does:
      // which name Node.js shows for it is not kept.)
      const functions = host.kind === 'class' && entry.classes.some(({ class: name }) => ctx.functionFields(name));
      if (uses.inspect && !functions) {
        entry.inspect = host.kind === 'date' ? { t: 'date' } : ctx.inspectShape(tsType, type, host.node);
      }
      described.push(entry);
    }
    return described;
  }

  return { isHost, holds: type => hosts.has(type), kindOf, sharedType, register, narrowable, readUnion, instanceTest, finish };
}
