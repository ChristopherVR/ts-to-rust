// `JSON.stringify` and `Object.keys` of class instances. JSON.stringify writes an object's own
// enumerable properties in the order they were made (its fields: not methods, accessors, `#`
// fields or functions), or what its `toJSON` returns. The instance is copied into a dynamic value
// holding exactly that, class by class, through generated functions, and the copy is written.
//
// An object of a hierarchy is copied by the class it has at run time, so a subclass's fields and
// `toJSON` are used through a base-typed handle.
import ts from 'typescript';

export function createClassSerialization({ checker, classes, classOf, classByType, ownFields, extendsClass, dispatch,
  recordFields, recordOf, elementOf, definedOf, nullishOf, DYN, jsonShape, emit, textLiteral, fail, fresh }) {
  const views = new Map();
  const lists = new Map();
  const keyLists = new Map();
  const variable = name => ({ kind: 'variable', name });
  const dyn = (op, args, extra = {}) => ({ kind: 'dyn', op, args, ...extra });
  const call = (name, args) => ({ kind: 'call', name, args });

  // Whether a value of `type` holds an object of a class.
  function holds(type, seen = new Set()) {
    if (classOf(type)) return classes().some(info => info.root.name === classOf(type));
    if (/^(?:optional|nullish|array)/u.test(type ?? '')) {
      const inner = definedOf(type) ?? nullishOf(type) ?? elementOf(type);
      return Boolean(inner) && holds(inner, seen);
    }
    const record = recordOf(type);
    if (!record || seen.has(record)) return false;
    seen.add(record);
    return recordFields(type).some(field => holds(field.type, seen));
  }

  // The concrete classes an object of the static class `info` may have, deepest first.
  function variants(info, node) {
    const found = classes().filter(other => other.root === info.root && !other.abstract && !other.template
      && (other === info || info.unionRoot || extendsClass(other, info)));
    for (const variant of found) {
      for (let current = variant; current; current = current.base) {
        if (current.error || current.synthetic) fail(node, 'serializing an object of a class extending Error is unsupported');
        if (current.index) fail(node, 'serializing an object of a class with an index signature is unsupported');
        if (current.items !== undefined) fail(node, 'serializing an object of a class extending a built-in collection is unsupported');
      }
    }
    return found.sort((a, b) => b.depth - a.depth);
  }

  // An object standing for a class (src/constructor-values.mjs): JavaScript sees a function.
  const standsForClass = info => {
    for (let current = info; current; current = current.base) if (/^__tsr_Ctor/u.test(current.tsName ?? current.name)) return true;
    return false;
  };
  function staticClass(tsType, irType, node) {
    const info = namedClass(tsType, irType, node);
    if (standsForClass(info)) fail(node, 'JSON.stringify of an object holding class instances is unsupported (a class is a function)');
    return info;
  }
  function namedClass(tsType, irType, node) {
    const present = checker.getNonNullableType(tsType);
    const info = classByType(present, node);
    if (info && info.root.name === classOf(irType)) return info;
    const root = classes().find(other => other.root.name === classOf(irType))?.root;
    if (!root) fail(node, 'serializing this object is unsupported');
    return root;
  }

  // The statements of a function of one object `this` of the class `info`: `build` for each class
  // it may have.
  function byClass(info, node, build) {
    const found = variants(info, node);
    if (!found.length) return [{ kind: 'unreachable' }];
    const self = variable('this');
    return found.map((variant, index) => {
      const leave = build(variant);
      return index === found.length - 1 ? leave
        : [{ kind: 'if', test: { kind: 'instanceof', value: self, class: variant.name }, yes: leave }];
    }).flat();
  }

  const fieldType = (field, node) => {
    const symbol = field.decl && (ts.isParameter(field.decl)
      ? checker.getSymbolsOfParameterPropertyDeclaration(field.decl, field.key).find(item => item.flags & ts.SymbolFlags.Property)
      : field.decl.symbol);
    const type = symbol ? checker.getTypeOfSymbol(symbol) : undefined;
    if (!type) fail(node, `serializing an object with the field ${field.key} is unsupported`);
    return type;
  };
  const isFunction = type => checker.getNonNullableType(type).getCallSignatures().length > 0;

  // The own string keys of objects of the class `info`, as fields: `Object.keys` lists them all.
  function ownKeys(info, node) {
    return ownFields(info).filter(field => {
      if (/^(?:0|[1-9][0-9]*)$/u.test(field.key)) fail(node, 'serializing an object with a numeric field name is unsupported');
      if (field.decl && ts.getModifiers(field.decl)?.some(modifier => modifier.kind === ts.SyntaxKind.AccessorKeyword)) return false;
      return !field.key.startsWith('@@');
    });
  }

  function toJsonOf(info) {
    for (let current = info; current; current = current.base) {
      const member = current.members.get('toJSON');
      if (member) return member;
    }
    return undefined;
  }

  // The name of the function copying an object of the class `info` into a dynamic value.
  function viewFunction(info, node, active) {
    if (active.has(info.root)) {
      fail(node, `JSON.stringify of objects of ${info.root.tsName}, which may hold one another, is unsupported (it could be a circle)`);
    }
    let name = views.get(info);
    if (name) return name;
    name = fresh('json_view');
    active.add(info.root);
    const self = variable('this');
    const body = byClass(info, node, variant => {
      const member = toJsonOf(variant);
      if (member && !(member.kind === 'field')) {
        if (member.kind !== 'method' || member.binding.params.length) {
          fail(node, `JSON.stringify of an object whose toJSON takes the key, or is no method, is unsupported (${variant.tsName})`);
        }
        const fn = dispatch(member, 'method');
        const signature = member.decl && checker.getSignatureFromDeclaration(member.decl);
        if (!signature || fn.result === 'void') fail(node, `JSON.stringify of ${variant.tsName}, whose toJSON returns nothing, is unsupported`);
        return [{ kind: 'return', value: view(checker.getReturnTypeOfSignature(signature), fn.result, call(fn.name, [self]), node, active) }];
      }
      if (member) fail(node, `JSON.stringify of an object with a toJSON field is unsupported (${variant.tsName})`);
      const entries = ownKeys(variant, node).flatMap(field => {
        const type = fieldType(field, node);
        // JSON.stringify leaves functions out.
        if (isFunction(type)) return [];
        const read = { kind: 'load', target: { kind: 'field', object: self, field: field.ir } };
        return [textLiteral(field.key), view(type, field.type, read, node, active)];
      });
      return [{ kind: 'return', value: dyn('object', entries) }];
    });
    active.delete(info.root);
    // (Named only once complete: a class reached again while building is a possible circle.)
    views.set(info, name);
    emit({ kind: 'function', name, params: [{ name: 'this', type: `class<${info.root.name}>` }], result: DYN, body, exported: false });
    return name;
  }

  // The function copying an array of values holding objects.
  function listFunction(tsType, irType, node, active) {
    const element = checker.getIndexTypeOfType(tsType, ts.IndexKind.Number);
    if (!element) fail(node, 'serializing this array is unsupported');
    const key = irType + '|' + checker.typeToString(element);
    let name = lists.get(key);
    if (name) return name;
    name = fresh('json_list');
    const item = fresh('item');
    const out = fresh('out');
    const push = view(element, elementOf(irType), variable(item), node, active);
    lists.set(key, name);
    emit({ kind: 'function', name, params: [{ name: 'items', type: irType }], result: DYN, exported: false, body: [
      { kind: 'let', name: out, type: DYN, mutable: false, value: dyn('array', []) },
      { kind: 'forof', name: item, mutable: false, input: variable('items'),
        body: [{ kind: 'expr', value: dyn('push', [variable(out), push]) }] },
      { kind: 'return', value: variable(out) },
    ] });
    return name;
  }

  // The dynamic value of `ir`, a value of the type `tsType` compiled as `irType`, holding what
  // JSON.stringify would write of it.
  function view(tsType, irType, ir, node, active = new Set()) {
    if (irType === DYN) return ir;
    const optional = nullishOf(irType) ?? definedOf(irType);
    if (optional && holds(optional)) {
      const name = fresh('value');
      const parts = tsType.isUnion() ? tsType.types : [tsType];
      const nullOnly = !nullishOf(irType) && parts.some(part => part.flags & ts.TypeFlags.Null)
        && !parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      // (`optional<optional<T>>` tells `undefined` from `null`: the outer `None` is `undefined`.)
      const present = { kind: 'unwrap', value: variable(name) };
      const inner = view(checker.getNonNullableType(tsType), optional, nullishOf(irType) ? { kind: 'unwrap', value: present } : present, node, active);
      const some = nullishOf(irType) ? { kind: 'conditional', test: { kind: 'isundefined', value: present, negate: false },
        yes: dyn('null', []), no: inner } : inner;
      return { kind: 'bind', name, value: ir, then: { kind: 'conditional',
        test: { kind: 'isundefined', value: variable(name), negate: false }, yes: dyn(nullOnly ? 'null' : 'undefined', []), no: some } };
    }
    if (classOf(irType)) return call(viewFunction(staticClass(tsType, irType, node), node, active), [ir]);
    if (holds(irType)) {
      if (!elementOf(irType)) fail(node, 'JSON.stringify of an object holding class instances is unsupported');
      return call(listFunction(checker.getNonNullableType(tsType), irType, node, active), [ir]);
    }
    const primitive = type => ['f64', 'text', 'bool'].includes(type);
    if (primitive(irType) || primitive(definedOf(irType))) {
      // (An optional's `None` is `null` where the type has `null` and not `undefined`.)
      const parts = tsType.isUnion() ? tsType.types : [tsType];
      const nullOnly = definedOf(irType) && parts.some(part => part.flags & ts.TypeFlags.Null)
        && !parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      return dyn('box', [ir], nullOnly ? { null: true } : {});
    }
    // Plain data: what its own JSON holds.
    const shape = jsonShape(tsType, irType, node);
    const written = { kind: 'jsonstringify', value: ir, shape };
    if (shape.t === 'opt' && !shape.null) fail(node, 'serializing this optional value beside class instances is unsupported');
    return dyn('parse', [written]);
  }

  // The dynamic copy of `value` (compiled from `node`) if it holds objects of classes.
  function json(value, node) {
    if (value.type === DYN || !holds(value.type)) return undefined;
    return { type: DYN, ir: view(checker.getTypeAtLocation(node), value.type, value.ir, node) };
  }

  // `Object.keys(object)`, `Object.values` and `Object.entries` of a class instance: every own
  // field, by its class. Values and entries need fields that are primitives, which a copy holds
  // exactly; `type` is the compiled type of the result.
  function enumerate(method, value, node, type, pair) {
    if (!classOf(value.type) || !holds(value.type) || !elementOf(type)) return undefined;
    const info = staticClass(checker.getTypeAtLocation(node), value.type, node);
    const element = elementOf(type);
    const items = method === 'keys' ? undefined : method === 'values' ? element : pair(element);
    if (method !== 'keys' && items !== DYN) return undefined;
    const key = method + info.name;
    let name = keyLists.get(key);
    if (!name) {
      name = fresh(method);
      keyLists.set(key, name);
      const self = variable('this');
      const entry = (variant, field) => {
        if (method === 'keys') return textLiteral(field.key);
        const declared = fieldType(field, node);
        const parts = declared.isUnion() ? declared.types : [declared];
        const primitive = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike
          | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
        if (!parts.every(part => part.flags & primitive)) {
          fail(node, `Object.${method} of an object with the field ${field.key}, which holds an object, is unsupported`);
        }
        const item = view(declared, field.type, { kind: 'load', target: { kind: 'field', object: self, field: field.ir } }, node);
        if (method === 'values') return item;
        return { kind: 'recordliteral', type: element, fields: [textLiteral(field.key), item] };
      };
      emit({ kind: 'function', name, params: [{ name: 'this', type: `class<${info.root.name}>` }], result: type, exported: false,
        body: byClass(info, node, variant => [{ kind: 'return', value: { kind: 'arrayliteral', type,
          items: ownKeys(variant, node).map(field => entry(variant, field)) } }]) });
    }
    return { type, ir: call(name, [value.ir]) };
  }

  return { holds, json, enumerate };
}
