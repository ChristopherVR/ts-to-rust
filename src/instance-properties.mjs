// The own properties of class instances, as `JSON.stringify` and `Object.keys`, `values` and
// `entries` see them: the string-keyed fields of the object's class and its bases, in the order
// JavaScript defines them (each class's parameter properties, then its declared fields, base
// classes first). Methods and accessors live on the prototype, `#private` fields are not
// properties, and JSON leaves out functions. An object of a class hierarchy is told apart by
// its class at run time. `JSON.stringify` calls a `toJSON` method first, as JavaScript does
// (native/src/emitter/json_instance.rs).
import ts from 'typescript';
import { isErrorHierarchy, toJsonWrites } from './instance-writes.mjs';
import { fieldRead, isLiteralClass, literalFields } from './literal-properties.mjs';

export function createInstanceProperties(ctx) {
  const { checker, fail } = ctx;
  // The concrete classes of the hierarchy of `root`, whose objects a `class<root>` value holds.
  const shapes = new Map();

  function hierarchyOf(root, node, what) {
    const unsupported = why => fail(node, `${what} of ${why} is unsupported`);
    // (Templates are not in the list; a generic class's instances are.)
    const hierarchy = ctx.classList().filter(info => info.root.name === root && !info.generic);
    if (!hierarchy.length || hierarchy.some(info => info.synthetic)) unsupported('this object');
    // The objects standing for classes (src/constructor-values.mjs) are functions in JavaScript.
    if (hierarchy.some(info => info.members.has('__test') && info.members.has('__new'))) unsupported('an object standing for a class');
    for (const info of hierarchy) {
      for (let current = info; current; current = current.base) {
        if (current.items) unsupported('an object of a class extending Array, Map or Set');
        if (current.index) unsupported('an object of a class with an index signature');
        for (const member of current.node?.members ?? []) {
          if (ts.isPropertyDeclaration(member) && member.name && ts.isComputedPropertyName(member.name)
              && !member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
              && !(checker.getTypeAtLocation(member.name.expression).flags & ts.TypeFlags.ESSymbolLike)) {
            unsupported('an object of a class with a computed field name');
          }
        }
      }
    }
    return hierarchy.filter(info => !info.abstract);
  }

  // The own string-keyed properties of an object of exactly the class `info`.
  function ownProperties(info, node) {
    if (isLiteralClass(info)) return literalFields(info, ctx.ownFields(info));
    const fields = isErrorHierarchy(info, ctx.errorRoot()) ? ctx.errorOwnFields(info, node, false, false) : ctx.ownFields(info, node);
    // A redeclared field (`override x = 2`) keeps the position its base gave it.
    const seen = new Set();
    return fields.filter(field => !seen.has(field.key) && seen.add(field.key) && !field.key.startsWith('@@'));
  }

  // The TypeScript type a field was declared with; of a generic class's instance, the type the
  // field has in the value's own type (`Box<Point>`'s `value: T` is a `Point`).
  function declaredType(info, field, node, what, instance) {
    const decl = field.decl;
    if (info.template && instance?.symbol === info.symbol) {
      const property = checker.getPropertyOfType(instance, field.key);
      if (property) return checker.getTypeOfSymbolAtLocation(property, node);
    }
    const symbol = decl && (ts.isParameter(decl)
      ? checker.getSymbolsOfParameterPropertyDeclaration(decl, field.key).find(item => item.flags & ts.SymbolFlags.Property)
      : decl.symbol);
    if (symbol) return checker.getTypeOfSymbol(symbol);
    // `name` or `message` a constructor of an Error class assigns (src/error-inspect.mjs).
    if (field.type === 'text') return checker.getStringType();
    return fail(node, `${what} of an object with the field ${field.key} is unsupported`);
  }

  const functionValued = type => ctx.hasFn(type) || Boolean(ctx.funcOf(ctx.definedOf(type) ?? type)) || /^func</u.test(type);

  function methodOf(info, key) {
    for (let current = info; current; current = current.base) {
      const member = current.members.get(key);
      if (member) return member;
    }
    return undefined;
  }

  // `toJSON` of objects of exactly the class `info`: the method it calls, or nothing.
  function toJson(info, node) {
    const member = methodOf(info, 'toJSON');
    if (!member) return undefined;
    const unsupported = why => fail(node, `JSON.stringify of an object whose toJSON ${why} is unsupported`);
    if (member.kind !== 'method' || member.static || !member.decl?.body) unsupported('is not a method');
    const binding = member.binding;
    if (binding.generic || binding.params.length) unsupported('takes parameters');
    const written = toJsonWrites(checker, member.decl);
    if (written) unsupported(`changes ${written} (the value being written could change under it)`);
    return binding;
  }

  // The `JSON.stringify` shape of a `class<root>` value: an entry of the json table.
  function jsonShape(irType, node, type) {
    const root = ctx.classOf(irType);
    const known = shapes.get(root);
    if (known) {
      ctx.enter(known);
      return { t: 'ref', id: known.id };
    }
    const concrete = hierarchyOf(root, node, 'JSON.stringify');
    const entry = ctx.newEntry({ t: 'instance', root, classes: [] }, node);
    shapes.set(root, entry);
    ctx.building(entry, () => {
      for (const info of concrete) {
        const label = ctx.className(info);
        if (!label) fail(node, 'JSON.stringify of an object of an anonymous class is unsupported');
        const method = toJson(info, node);
        if (method) {
          const signature = checker.getSignatureFromDeclaration(methodOf(info, 'toJSON').decl);
          const returned = checker.getReturnTypeOfSignature(signature);
          const shape = ctx.jsonShape(returned, method.result, node);
          // `toJSON`'s result is written without calling its own `toJSON`.
          const direct = shape.t === 'ref' ? ctx.table()[shape.id] : shape;
          // A string or `null` is written as it is; `undefined` would leave the property out.
          const textOrNull = direct.t === 'opt' && direct.v.t === 'text'
            && !(returned.isUnion() ? returned.types : [returned]).some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
          if (direct.t === 'instance' || direct.t === 'date' || direct.t === 'union' && direct.members?.length
              || direct.t === 'opt' && !textOrNull) {
            fail(node, 'JSON.stringify of an object whose toJSON may return undefined, null, a Date or a class instance is unsupported');
          }
          entry.shape.classes.push({ class: info.name, label, fields: [], to_json: { function: method.name, v: shape } });
          continue;
        }
        const fields = [];
        for (const field of ownProperties(info, node)) {
          // JSON leaves out functions and symbols.
          if (field.type === 'unit') continue;
          if (functionValued(field.type) || (ctx.definedOf(field.type) ?? field.type) === 'symbol') {
            const parts = declaredType(info, field, node, 'JSON.stringify', type);
            if (!(parts.isUnion() ? parts.types : [parts]).every(part => part.getCallSignatures().length
                || part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.ESSymbolLike))) {
              fail(node, `JSON.stringify of an object with the field ${field.key}, which may hold a function or a value, is unsupported`);
            }
            continue;
          }
          const declared = declaredType(info, field, node, 'JSON.stringify', type);
          let shape = ctx.jsonShape(declared, field.type, node);
          // A missing optional property is `undefined`, which JSON.stringify skips.
          if (shape.t === 'opt' && field.decl?.questionToken) shape = { ...shape, null: false };
          fields.push({ field: field.ir ?? '', key: field.key, v: shape, ...field.getter ? { getter: field.getter } : {} });
        }
        entry.shape.classes.push({ class: info.name, label, fields });
      }
    });
    return { t: 'ref', id: entry.id };
  }

  // `Object.keys`, `values` or `entries` of a class instance.
  function enumerate(node, method, input, locals) {
    const operation = 'Object.' + method;
    const root = ctx.classOf(input.type);
    const concrete = hierarchyOf(root, node, operation);
    // Deepest first, so each `instanceof` test tells one class apart.
    const classes = concrete.map(info => ({ info, fields: ownProperties(info, node) }))
      .sort((a, b) => b.info.depth - a.info.depth);
    const all = classes.flatMap(item => item.fields);
    const name = '__tsr_instance' + ctx.next();
    const object = { kind: 'variable', name };
    let type = 'array<text>';
    let value;
    if (method !== 'keys') {
      type = ctx.valueType(checker.getTypeAtLocation(node));
      let element = ctx.elementOf(type ?? '');
      value = method === 'values' ? element : ctx.tupleOf(element ?? '')?.[1]?.type
        ?? (ctx.elementOf(element ?? '') === 'text' ? 'text' : undefined);
      // TypeScript's `any[]` for a class instance: the fields' own types.
      if (!element || !value) {
        let types = [...new Set(all.map(field => field.type))];
        // An optional field's value is the value or `undefined`.
        const optional = types.length > 1 && types.some(type => ctx.definedOf(type));
        if (optional) types = [...new Set(types.map(type => ctx.definedOf(type) ?? type))];
        value = types.length > 1 ? ctx.unionType(types) : types[0] ?? 'text';
        if (optional) value = ctx.optionalOf(value);
        if (types.length > 1 && !ctx.unionOf(ctx.definedOf(value) ?? value)) {
          fail(node, `${operation} of an object whose fields have the types ${types.join(', ')} is unsupported`);
        }
        element = method === 'values' ? value : value === 'text' ? ctx.arrayOf('text')
          : ctx.tupleFromFields([{ name: '_0', type: 'text' }, { name: '_1', type: value }]);
        type = ctx.arrayOf(element);
      }
      const absent = all.find(field => field.absent);
      if (absent) fail(node, `${operation} of an object whose property ${absent.key} is ${absent.absent} is unsupported`);
      const copied = all.find(field => ctx.isCollection(field.type) || functionValued(field.type));
      if (copied) fail(node, `${operation} of an object with the field ${copied.key} of type ${copied.type} is unsupported (JavaScript would share it)`);
    }
    const element = ctx.elementOf(type);
    const listed = fields => ({ kind: 'arrayliteral', type, items: fields.map(field => {
      const key = ctx.textLiteral(field.key);
      if (method === 'keys') return key;
      const read = fieldRead(field, object);
      const item = ctx.coerce({ type: field.type, ir: read }, value, node);
      if (method === 'values') return item;
      return ctx.tupleOf(element) ? { kind: 'recordliteral', type: element, fields: [key, item] }
        : { kind: 'arrayliteral', type: element, items: [key, item] };
    }) });
    const same = (a, b) => a.length === b.length && a.every((field, i) => field.key === b[i].key && field.ir === b[i].ir && field.getter === b[i].getter);
    let ir = listed(classes.at(-1)?.fields ?? []);
    for (let index = classes.length - 2; index >= 0; index--) {
      if (classes.slice(index + 1).every(item => same(item.fields, classes[index].fields))) continue;
      ir = { kind: 'conditional', test: { kind: 'instanceof', value: object, class: classes[index].info.name },
        yes: listed(classes[index].fields), no: ir };
    }
    return { type, ir: { kind: 'bind', name, value: input.ir, then: ir } };
  }

  // `'key' in object`: a field of the object's class (declaring one defines the property), a
  // method or accessor of its prototypes, or a name every object inherits.
  function has(node, key, object) {
    const concrete = hierarchyOf(ctx.classOf(object.type), node, "'key' in an object");
    const inherited = key in Object.prototype;
    const holds = info => {
      if (inherited || ownProperties(info, node).some(field => field.key === key)) return true;
      for (let current = info; current; current = current.base) if (current.members.has(key)) return true;
      return false;
    };
    const having = concrete.filter(holds).sort((a, b) => b.depth - a.depth);
    const name = '__tsr_instance' + ctx.next();
    const value = { kind: 'variable', name };
    const truth = found => ({ kind: 'literal', type: 'bool', value: String(found) });
    // Deepest first: each test decides the objects the deeper ones left.
    const ordered = [...concrete].sort((a, b) => b.depth - a.depth);
    let test = having.length === concrete.length ? truth(true) : having.length === 0 ? truth(false) : undefined;
    if (!test) {
      test = truth(holds(ordered.at(-1)));
      for (let index = ordered.length - 2; index >= 0; index--) {
        test = { kind: 'conditional', test: { kind: 'instanceof', value, class: ordered[index].name },
          yes: truth(holds(ordered[index])), no: test };
      }
    }
    return { type: 'bool', ir: { kind: 'bind', name, value: object.ir, then: test } };
  }

  // The properties `...object` copies from a `class<root>` value: every class of the
  // hierarchy must hold the same ones, so the resulting record has one shape.
  function spreadFields(node, irType) {
    const concrete = hierarchyOf(ctx.classOf(irType), node, 'spreading');
    const lists = concrete.map(info => ownProperties(info, node));
    const same = (a, b) => a.length === b.length && a.every((field, i) => field.key === b[i].key && field.ir === b[i].ir && field.getter === b[i].getter);
    if (!lists.length || lists.some(list => !same(list, lists[0]))) {
      fail(node, 'spreading an object of a class hierarchy whose classes have different fields is unsupported');
    }
    return lists[0];
  }

  return { jsonShape, enumerate, has, ownProperties, hierarchyOf, declaredType, toJson, spreadFields };
}
