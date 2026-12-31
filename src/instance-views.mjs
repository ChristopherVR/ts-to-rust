// The own properties of a class instance (or of a caught or held Error that may be an object of a
// class extending Error), for `Object.keys`, `values`, `entries`, `hasOwn` and `JSON.stringify`.
// JavaScript lists an object's own fields, in the order its constructor defines them, and never
// its methods or accessors (they are on the prototype); the object's own class decides, whatever
// type the program gives it. Each use of a hierarchy is one generated function testing the
// object's class, subclasses before their bases.
import ts from 'typescript';
import { isLiteralClass, literalFields } from './literal-properties.mjs';

const FUNCTION = /func<|fn</u;

export function createInstanceViews(ctx) {
  const { checker, fail, textUnits } = ctx;
  const helpers = new Map();
  const TRUE = { kind: 'literal', type: 'bool', value: 'true' };
  const FALSE = { kind: 'literal', type: 'bool', value: 'false' };
  const self = { kind: 'variable', name: 'value' };

  const classOf = type => /^class<([^<>]*)>$/u.exec(type ?? '')?.[1];
  const depth = info => { let n = 0; for (let c = info.base; c; c = c.base) n++; return n; };
  const deepestFirst = list => [...list].sort((a, b) => depth(b) - depth(a));


  // The concrete classes an object typed `type` (compiled as `irType`) may be of, deepest first;
  // undefined when the value is not an object of a compiled class.
  function variants(irType, type) {
    const root = classOf(irType);
    if (!root) return undefined;
    const all = ctx.classList().filter(info => info.root.name === root && !info.abstract && !info.template
      && info !== ctx.errorRoot());
    // (An Array, Map or Set subclass keeps its elements, which are properties too.)
    for (const info of all) for (let current = info; current; current = current.base) {
      if (current.items || current.index || current.collection) return undefined;
    }
    if (!all.length) return undefined;
    const stated = type && ctx.classInstance(checker.getNonNullableType(type));
    const narrowed = stated && stated.root.name === root ? all.filter(info => ctx.extendsClass(info, stated)) : [];
    return deepestFirst(narrowed.length ? narrowed : all);
  }

  function helper(key, shape) {
    let found = helpers.get(key);
    if (!found) {
      found = { name: '__tsr_view' + helpers.size, emitted: false, ...shape };
      helpers.set(key, found);
    }
    return found.name;
  }

  // The fields an object of `info` owns: `own` adds an Error's properties that are not enumerable.
  function fields(info, node, own) {
    const root = ctx.errorRoot();
    // (Only `hasOwn` lists these here, which needs no values.)
    if (isLiteralClass(info)) return literalFields(info, ctx.ownFields(info));
    return root && info.root === root ? ctx.errorOwnFields(info, node, own) : ctx.ownFields(info, node);
  }

  const presenceTest = (field, object) => {
    if (!field.presence) return undefined;
    const read = { kind: 'load', target: { kind: 'field', object, field: field.presence.ir } };
    // (A `bool` field records it, or an optional field holds the value.)
    return field.presence.type === 'bool' ? read : { kind: 'isundefined', value: read, negate: true };
  };

  const invoke = (name, value) => ({ kind: 'call', name, args: [value] });

  // `Object.keys(value)`, `values`, `entries` and `hasOwn(value, key)` of a class instance or an
  // Error; undefined for other values.
  function call(node, locals) {
    if (!ts.isCallExpression(node) || node.questionDotToken) return undefined;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || !ts.isIdentifier(callee.expression)
        || callee.expression.text !== 'Object' || !ctx.builtin(callee.expression)) return undefined;
    const method = callee.name.text;
    if (!['keys', 'values', 'entries', 'hasOwn'].includes(method)
        || node.arguments.length !== (method === 'hasOwn' ? 2 : 1) || node.arguments.some(ts.isSpreadElement)) return undefined;
    return view(method, node.arguments, node, locals);
  }

  // The same of `args`, the arguments of such a call (or of `hasOwnProperty.call`).
  function view(method, args, node, locals) {
    // The argument's type, narrowed: a class instance or an Error.
    const stated = checker.getTypeAtLocation(args[0]);
    if (stated.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
    const compiled = ctx.valueType(stated);
    if (compiled !== 'error' && !(classOf(compiled) && ctx.classInstance(checker.getNonNullableType(stated)))) return undefined;
    // (Objects of other classes are listed with their static types: src/instance-properties.mjs.)
    if (compiled !== 'error' && classOf(compiled) !== ctx.errorRoot()?.name && method !== 'hasOwn') return undefined;
    if (compiled === 'error' && !errorClasses().length) {
      // A built-in Error: the dynamic value it reads as has its own properties.
      const value = ctx.expression(args[0], locals);
      if (value.type !== 'error' && value.type !== 'dyn') return undefined;
      const data = value.type === 'dyn' ? value.ir : { kind: 'errorpart', value: value.ir, part: 'data' };
      if (method === 'hasOwn') {
        const key = ctx.expression(args[1], locals);
        if (key.type !== 'text') return undefined;
        return { type: 'bool', ir: { kind: 'dyn', op: 'hasown', args: [data, key.ir] } };
      }
      return method === 'keys' ? { type: 'array<text>', ir: { kind: 'dyn', op: 'keys', args: [data] } }
        : { type: 'dyn', ir: { kind: 'dyn', op: method, args: [data] } };
    }
    const input = asError(ctx.expression(args[0], locals), args[0]);
    const errors = input.type === 'error';
    const classes = errors ? errorClasses() : variants(input.type, stated);
    if (!classes?.length) return undefined;
    if (method === 'hasOwn') {
      const key = ctx.expression(args[1], locals);
      if (key.type !== 'text') fail(node, 'Object.hasOwn of a class instance needs a string key');
      const name = helper(`has:${errors}:${classes.map(info => info.name)}`, { kind: 'has', classes, errors, node });
      return { type: 'bool', ir: { kind: 'call', name, args: [input.ir, key.ir] } };
    }
    if (method === 'keys') {
      const name = helper(`keys:${errors}:${classes.map(info => info.name)}`, { kind: 'keys', classes, errors, node });
      return { type: 'array<text>', ir: invoke(name, input.ir) };
    }
    const name = helper(`values:${errors}:${classes.map(info => info.name)}`, { kind: 'values', classes, errors, node });
    return { type: 'dyn', ir: { kind: 'dyn', op: method, args: [invoke(name, input.ir)] } };
  }

  // An Error given to these may be lowered as the dynamic value it reads as: the Error itself,
  // where `node` is typed as one and the program has classes extending Error.
  function asError(value, node) {
    // (`caught` is a narrowed catch binding's data, `errorpart` an Error's.)
    const held = value.type === 'dyn' && value.ir.part === 'data' && (value.ir.kind === 'errorpart' ? value.ir.value
      : value.ir.kind === 'caught' && { kind: 'caughterror', name: value.ir.name });
    if (!held || !errorClasses().length) return value;
    const stated = checker.getTypeAtLocation(node);
    if (stated.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || ctx.valueType(stated) !== 'error') return value;
    return { type: 'error', ir: held };
  }

  // `key in value` of a class instance: its own properties (declared fields are defined even
  // while undefined), its methods and accessors, and `Object.prototype`'s members.
  const INHERITED = ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toString', 'toLocaleString',
    'valueOf', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'];
  function has(node, key, object) {
    if (key.type !== 'text') return undefined;
    // A built-in Error held by a module binding: the dynamic value it reads as.
    if (object.type === 'error' && object.ir.kind === 'variable' && !errorClasses().length) {
      return { type: 'bool', ir: { kind: 'dyn', op: 'has', args: [{ kind: 'errorpart', value: object.ir, part: 'data' }, key.ir] } };
    }
    const classes = variants(object.type, checker.getTypeAtLocation(node.right));
    if (!classes) return undefined;
    const name = helper(`in:${classes.map(info => info.name)}`, { kind: 'in', classes, errors: false, node });
    // (The key is read before the object.)
    return { type: 'bool', ir: { kind: 'call', name, args: [object.ir, key.ir] } };
  }

  function inherited(info) {
    const names = new Set(INHERITED);
    for (let current = info; current && current !== ctx.errorRoot(); current = current.base) {
      for (const [name, member] of current.members) {
        if (member.kind !== 'field' && !name.startsWith('#') && !name.startsWith('@@')) names.add(name);
      }
    }
    if (ctx.errorRoot() && info.root === ctx.errorRoot()) for (const name of ['name', 'message']) names.add(name);
    return names;
  }

  function errorClasses() {
    const root = ctx.errorRoot();
    return root ? deepestFirst(ctx.classList().filter(info => info.root === root && info !== root && !info.abstract && !info.template)) : [];
  }

  // The `JSON.stringify` shape of a class instance or Error; undefined for other values.
  function jsonShape(irType, type, node) {
    if (irType === 'error') {
      const classes = errorClasses();
      const name = classes.length
        ? helper(`jsonerror:${classes.map(info => info.name)}`, { kind: 'jsonerror', classes, errors: true, node }) : undefined;
      return { t: 'reason', ...name ? { helper: name } : {} };
    }
    const list = variants(irType, type);
    if (!list) return undefined;
    for (const info of list) cycle(info, new Set(), node);
    const name = helper(`json:${irType}:${list.map(info => info.name)}`, { kind: 'json', classes: list, errors: false, node });
    return { t: 'viewed', helper: name };
  }

  // JSON.stringify throws a TypeError for an object that holds itself; the generated writer
  // would recurse for ever, so classes whose objects can are refused.
  const acyclic = new Set();
  function cycle(info, active, node) {
    const root = info.root.name;
    if (acyclic.has(root)) return;
    if (active.has(root)) {
      fail(node, `JSON.stringify of ${info.tsName ?? 'a class'} is unsupported: its objects may hold themselves`);
    }
    active.add(root);
    const seen = new Set();
    const walk = text => {
      for (const [, kind, name] of String(text).matchAll(/(class|record)<([\w$]+)>/gu)) {
        if (kind === 'class') {
          for (const other of ctx.classList()) {
            if (other.root.name !== name || other.template) continue;
            cycle(other, active, node);
          }
        } else if (!seen.has(name)) {
          seen.add(name);
          for (const field of ctx.recordFields(`record<${name}>`)) walk(field.type);
        }
      }
    };
    for (let current = info; current; current = current.base) for (const field of current.fields) walk(field.type);
    active.delete(root);
    if (!active.size) acyclic.add(root);
  }

  function fieldType(info, field, node) {
    const declared = field.decl && (ts.isParameter(field.decl)
      ? checker.getSymbolsOfParameterPropertyDeclaration(field.decl, field.key).find(item => item.flags & ts.SymbolFlags.Property)
      : field.decl.symbol);
    if (declared) return checker.getTypeOfSymbol(declared);
    if (field.type === 'text') return checker.getStringType();
    if (field.type === 'f64') return checker.getNumberType();
    if (field.type === 'bool') return checker.getBooleanType();
    return fail(node, `JSON.stringify of ${info.tsName ?? 'a class'} is unsupported for its field ${field.key}`);
  }

  // The object's `toJSON` method, which JSON.stringify calls in place of reading its fields.
  function toJson(info) {
    for (let current = info; current; current = current.base) {
      const member = current.members.get('toJSON');
      if (member) return member;
    }
    return undefined;
  }

  // The compact JSON text of an object of the class `info`, held by `object`.
  function jsonText(info, object, node) {
    const member = toJson(info);
    if (member) {
      if (member.kind !== 'method') fail(node, `JSON.stringify of ${info.tsName} is unsupported: toJSON must be a method`);
      const fn = ctx.dispatch(member, 'method');
      if (fn.params.length) fail(member.decl, 'toJSON with parameters is unsupported');
      const declared = checker.getSignatureFromDeclaration(member.decl);
      const result = declared && checker.getReturnTypeOfSignature(declared);
      const shape = result && ctx.jsonShape(result, fn.result, node);
      if (!shape || shape.t === 'opt' && !shape.null || shape.t === 'dyn') {
        fail(member.decl, 'toJSON must return a value that JSON.stringify always writes (not undefined, unknown or any)');
      }
      return ctx.jsonWriter(invoke(fn.name, object), shape);
    }
    const parts = [];
    // Whether an earlier property was written: TRUE once one always is, else a test of the
    // optional ones.
    let written = FALSE;
    for (const field of fields(info, node, false)) {
      if (field.hidden || FUNCTION.test(field.type)) continue;
      const read = () => ({ kind: 'load', target: { kind: 'field', object, field: field.ir } });
      const key = JSON.stringify(field.key) + ':';
      const separator = written === TRUE ? textUnits(',' + key) : written === FALSE ? textUnits(key)
        : { kind: 'conditional', test: written, yes: textUnits(',' + key), no: textUnits(key) };
      const shape = ctx.jsonShape(fieldType(info, field, node), field.type, node);
      if (shape.t === 'dyn') fail(node, `JSON.stringify of ${info.tsName} is unsupported: its field ${field.key} is dynamically typed`);
      const optional = shape.t === 'opt' && !shape.null;
      if (optional || field.presence) {
        // Written only while the object holds it.
        const test = () => field.presence ? presenceTest(field, object) : { kind: 'isundefined', value: read(), negate: true };
        const value = optional ? ctx.jsonWriter({ kind: 'unwrap', value: read() }, shape.v) : ctx.jsonWriter(read(), shape);
        parts.push({ kind: 'conditional', test: test(), no: textUnits(''), yes: { kind: 'textconcat', left: separator, right: value } });
        if (written !== TRUE) written = written === FALSE ? test() : { kind: 'binary', op: '||', left: written, right: test() };
        continue;
      }
      parts.push({ kind: 'textconcat', left: separator, right: ctx.jsonWriter(read(), shape) });
      written = TRUE;
    }
    return [textUnits('{'), ...parts, textUnits('}')].reduce((left, right) => ({ kind: 'textconcat', left, right }));
  }

  function keysOf(info, object, node) {
    // A property only some objects have: one list with it, one without.
    const split = list => {
      const conditional = list.find(field => field.presence);
      if (!conditional) return { kind: 'arrayliteral', type: 'array<text>', items: list.map(field => textUnits(field.key)) };
      return { kind: 'conditional', test: presenceTest(conditional, object),
        yes: split(list.map(field => field === conditional ? { ...field, presence: undefined } : field)),
        no: split(list.filter(field => field !== conditional)) };
    };
    return split(fields(info, node, false).filter(field => !field.hidden));
  }

  function valuesOf(info, object, node) {
    for (const field of fields(info, node, false)) {
      if (!field.hidden && !ctx.unboxable(field.type)) {
        fail(node, `Object.values and Object.entries of ${info.tsName} are unsupported: its field ${field.key} holds an object, `
          + 'which a copy would not share');
      }
    }
    return ctx.instanceSnapshot(info, object, node).ir;
  }

  function hasOf(info, object, node) {
    const key = { kind: 'variable', name: 'key' };
    const list = fields(info, node, true);
    const equals = field => {
      const same = { kind: 'binary', op: '===', left: key, right: textUnits(field.key) };
      return field.presence ? { kind: 'binary', op: '&&', left: same, right: presenceTest(field, object) } : same;
    };
    return list.length ? list.map(equals).reduce((left, right) => ({ kind: 'binary', op: '||', left, right })) : FALSE;
  }

  function inOf(info, object, node) {
    const key = { kind: 'variable', name: 'key' };
    const own = hasOf(info, object, node);
    const found = [...inherited(info)].map(name => ({ kind: 'binary', op: '===', left: key, right: textUnits(name) }))
      .reduce((left, right) => ({ kind: 'binary', op: '||', left, right }));
    return own === FALSE ? found : { kind: 'binary', op: '||', left: own, right: found };
  }

  function emitHelper(found) {
    const { name, kind, classes, errors, node } = found;
    const body = kind === 'json' || kind === 'jsonerror' ? jsonText : kind === 'keys' ? keysOf : kind === 'has' ? hasOf
      : kind === 'in' ? inOf : valuesOf;
    const statements = [];
    const params = [{ name: 'value', type: errors ? 'error' : `class<${classes[0].root.name}>` }];
    if (kind === 'has' || kind === 'in') params.push({ name: 'key', type: 'text' });
    const test = info => errors ? { kind: 'caughtis', name: 'value', class: info.name }
      : { kind: 'instanceof', value: self, class: info.name };
    const object = info => errors ? { kind: 'caughtobject', name: 'value', type: ctx.classType(info) } : self;
    // Without a fallback for other values, the last class needs no test.
    for (const [index, info] of classes.entries()) {
      const statement = { kind: 'return', value: body(info, object(info), node) };
      if (kind === 'jsonerror') statement.value = { kind: 'some', value: statement.value };
      statements.push(!errors && index === classes.length - 1 ? statement
        : { kind: 'if', test: test(info), yes: [statement] });
    }
    let result = kind === 'json' ? 'text' : kind === 'jsonerror' ? 'optionaltext' : kind === 'keys' ? 'array<text>'
      : kind === 'has' || kind === 'in' ? 'bool' : 'dyn';
    if (errors) {
      // Any other reason reads as an Error does.
      const data = { kind: 'errorpart', value: self, part: 'data' };
      const fallback = kind === 'jsonerror' ? { kind: 'undefined', type: 'optionaltext' }
        : kind === 'keys' ? { kind: 'dyn', op: 'keys', args: [data] }
          : kind === 'has' ? { kind: 'dyn', op: 'hasown', args: [data, { kind: 'variable', name: 'key' }] } : data;
      statements.push({ kind: 'return', value: fallback });
    }
    ctx.emitFunction(name, params, result, statements);
  }

  // Whether the own properties of an object of `info` can be listed for its dynamic value:
  // primitives and copies nothing can tell apart, with no `toJSON` to call in their place.
  function listable(info, node) {
    if (toJson(info) || info.index) return false;
    try {
      return fields(info, node, false).every(field => field.hidden || ctx.unboxable(field.type));
    } catch (error) {
      // (A conversion diagnostic: a constructor whose properties are not known.)
      if (!(error instanceof Error) || Object.keys(error).length) throw error;
      return false;
    }
  }

  // The own enumerable properties of the object a caught value holds, which the dynamic runtime
  // reads for an `unknown` value of it; `undefined` where they cannot be listed.
  let viewed = false;
  function caughtView() {
    if (viewed || !ctx.dataReasons()) return false;
    const classes = ctx.thrownClasses();
    if (!classes.some(info => ctx.ownMembers(info))) return false;
    viewed = true;
    const node = ctx.source();
    const value = { kind: 'variable', name: 'value' };
    const undefinedValue = { kind: 'dyn', op: 'undefined', args: [] };
    // The object of own properties; in an array where the class also has methods or accessors,
    // so that a name it does not hold need not be `undefined`.
    const view = info => {
      if (!listable(info, node)) return undefinedValue;
      const own = ctx.instanceSnapshot(info, { kind: 'caughtobject', name: value.name, type: ctx.classType(info) }, node).ir;
      for (let current = info; current && current !== ctx.errorRoot(); current = current.base) {
        if ([...current.members].some(([name, member]) => member.kind !== 'field' && member.kind !== 'static' && !name.startsWith('#'))) {
          return { kind: 'dyn', op: 'array', args: [own] };
        }
      }
      return own;
    };
    const statements = classes.map(info => ({ kind: 'if', test: { kind: 'caughtis', name: 'value', class: info.name },
      yes: [{ kind: 'return', value: view(info) }] }));
    statements.push({ kind: 'return', value: undefinedValue });
    ctx.emitFunction('__tsr_caught_view', [{ name: value.name, type: 'error' }], 'dyn', statements);
    return true;
  }

  // Emits the functions the lowering asked for (and those they ask for in turn).
  function emit() {
    let any = caughtView();
    for (let pending = [...helpers.values()].filter(found => !found.emitted); pending.length;
      pending = [...helpers.values()].filter(found => !found.emitted)) {
      for (const found of pending) {
        found.emitted = any = true;
        emitHelper(found);
      }
    }
    return any;
  }

  return { call, view, has, asError, jsonShape, emit };
}
