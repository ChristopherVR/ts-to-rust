// Values of generic code seen through a wider type. TypeScript erases type parameters: a
// `Token<User>` is also a `Token<unknown>`, a `Factory<User>` a `Factory<unknown>`, a function of
// numbers an `(x: any) => any` or an `(x: never) => unknown`, and `v as T` gives back what was
// stored as `unknown`. Compiled values have the types they are used with, so where a program
// widens them:
//
//   - a function value is called through an adapter that converts its parameters and its result
//     (and keeps the function's identity, src/ir.rs `Func::identity`);
//   - a generic class whose objects are seen with other type arguments is compiled once for all of
//     them, holding the values of that parameter as dynamic ones (`erased`; the lowering
//     restarts);
//   - a dynamic value read as a type the program compiles (`claim`) is that object again. One of
//     another type stops the program, where JavaScript would go on with the wrong value.
//
// Objects of the program are held by dynamic values as themselves (src/instance-dynamic.mjs). A
// static array is not: it moves into a dynamic one and back, which nothing can tell while nothing
// else refers to it (tested as the program runs).
import ts from 'typescript';
import { DYN } from './dynamic.mjs';

const CLASS = /class<([^<>]*)>/gu;
// What a `never` parameter takes, in a program that calls functions of one (see `conceal`).
export const HELD = 'host<held>';

// Whether the program calls a function whose parameter is `never` as one of another type:
// `(listener as (payload: Events[K]) => void)(payload)`, directly or through a local.
export function callsNever(source, program) {
  const checker = program.getTypeChecker();
  const never = node => checker.getTypeAtLocation(node).getCallSignatures().some(signature => signature.parameters
    .some(parameter => checker.getTypeOfSymbol(parameter).flags & ts.TypeFlags.Never));
  const visit = node => (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && ts.isFunctionTypeNode(node.type)
    && never(node.expression) && !never(node) || Boolean(ts.forEachChild(node, visit));
  return program.getSourceFiles().some(file => !file.isDeclarationFile && visit(file));
}

export function createWidening(ctx) {
  const { checker, fail, definedOf, nullishOf, unionOf, elementOf, funcOf, fnOf, recordOf } = ctx;
  const F = ts.TypeFlags;
  const variable = name => ({ kind: 'variable', name });

  // Whether a dynamic value can be read as the compiled type `type`. `want` asks for the records
  // in it to be objects with identity, which only the next lowering has.
  function claimable(type, want, inside = 0) {
    if (!type || inside > 8) return false;
    if (type === DYN || ['f64', 'bool', 'text', 'date', 'unit'].includes(type) || funcOf(type)) return true;
    const inner = nullishOf(type) ?? definedOf(type);
    if (inner) return claimable(inner, want, inside + 1);
    if (unionOf(type)) return ctx.unboxable(type);
    if (elementOf(type)) return elementOf(type) !== DYN && claimable(elementOf(type), want, inside + 1);
    if (['class', 'record', 'map', 'set'].includes(ctx.hosts.kindOf(type))) return true;
    const tuple = ctx.tupleOf(type);
    if (tuple) return tuple.every(field => claimable(field.type, want, inside + 1));
    if (recordOf(type)) want.push(type);
    return false;
  }

  // What the compiled type `type` leaves out of the checked type `declared` it stands for: which
  // of `null` and `undefined` an empty optional is, and which classes of a hierarchy (compiled as
  // one type) an object may be of. '' where the compiled type says it all, and with a `?` where
  // `declared` is not known. Two types compiled alike whose texts differ are not each other's.
  // `parameters` collects the type parameters that decided it.
  function meaning(type, declared, parameters = new Set(), seen = []) {
    if (declared) {
      const actual = ctx.substituted(declared);
      if (actual !== declared) {
        const said = meaning(type, actual, parameters, seen);
        if (said && declared.flags & F.TypeParameter) parameters.add(declared.symbol);
        return said;
      }
    }
    // (`{ [K in keyof T]?: ... }`: the type it is for what T stands for here.)
    if (declared && !seen.length && !(declared.flags & F.TypeParameter)) {
      const known = ctx.closedInstance(declared);
      if (known) {
        const said = meaning(type, known.type, parameters, seen);
        if (said) for (const symbol of known.parameters) parameters.add(symbol);
        return said;
      }
    }
    const next = (inner, of) => meaning(inner, of, parameters, seen);
    const some = parts => parts.some(Boolean) ? '(' + parts.join() + ')' : '';
    const parts = declared ? (declared.isUnion() ? declared.types : [declared]) : [];
    const present = declared && checker.getNonNullableType(declared);
    if (nullishOf(type)) return next(nullishOf(type), present);
    if (definedOf(type)) {
      const nothing = !declared ? '?' : !parts.some(part => part.flags & F.Null) ? ''
        : parts.some(part => part.flags & (F.Undefined | F.Void)) ? '?' : 'null';
      return nothing + next(definedOf(type), present);
    }
    if (unionOf(type)) return ctx.unboxable(type) ? '' : '?';
    if (elementOf(type)) return some([next(elementOf(type), present && checker.getIndexTypeOfType(present, ts.IndexKind.Number))]);
    if (ctx.dictOf(type)) return some([next(ctx.dictOf(type), present && checker.getIndexTypeOfType(present, ts.IndexKind.String))]);
    const held = ctx.collectionOf(type);
    if (held) {
      const given = present && present.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(present) : [];
      return some(held.map((inner, index) => next(inner, given[index])));
    }
    const signature = funcOf(ctx.toFunc(type));
    if (signature) {
      const found = present?.getCallSignatures() ?? [];
      const call = found.length === 1 ? found[0] : undefined;
      const result = signature.result === 'void' || signature.result === 'never' ? '' : next(signature.result, call && checker.getReturnTypeOfSignature(call));
      return some([result, ...signature.params.map((param, index) => {
        const symbol = call?.parameters[index];
        return next(param, symbol && checker.getTypeOfSymbol(symbol));
      })]);
    }
    const fields = ctx.recordFields(type);
    if (fields) {
      const key = type + '|' + (declared ? declared.id : '');
      if (seen.includes(key)) return '';
      const inside = [...seen, key];
      return some(fields.map(field => {
        const property = present && checker.getPropertyOfType(present, field.name);
        return !property && field.name.startsWith('tsr') ? '' : meaning(field.type, property && checker.getTypeOfSymbol(property), parameters, inside);
      }));
    }
    const classes = classesOf(type, present, parameters);
    if (classes) return classes.join('|');
    return classes === undefined && type.startsWith('class<') && ctx.hosts.kindOf(type) === 'class' ? '?' : '';
  }

  // The classes an object of `declared` is of, where its compiled type also stands for others;
  // false where it stands for these alone, undefined where they are not known.
  function classesOf(type, declared) {
    if (!type.startsWith('class<') || ctx.hosts.kindOf(type) !== 'class') return false;
    const root = type.slice(6, -1);
    const all = ctx.classList().filter(info => info.root?.name === root);
    const named = declared ? (declared.isUnion() ? declared.types : [declared]).map(part => ctx.classInstance(part)) : [];
    if (named.length && named.every(info => info?.root?.name === root)) {
      if (named.some(info => info.name === root)) return false;
      return [...new Set(named.map(info => info.name))].sort();
    }
    return all.length === 1 && all[0].name === root ? false : undefined;
  }

  // The checked type `declared`, when it is one `type` was made from.
  function checked(type, declared) {
    if (!declared || declared.flags & (F.Any | F.Unknown | F.Never)) return undefined;
    const from = ctx.valueType(declared);
    return from && ctx.toFunc(from) === ctx.toFunc(type) ? declared : undefined;
  }

  // The checked types claimed and held, by compiled type: a claimed one must be the only one its
  // objects can have been made as (see `finish`).
  function noted(table, type, said, node) {
    if (!table.has(type)) table.set(type, new Map());
    if (!table.get(type).has(said)) table.get(type).set(said, node);
  }
  const claimed = new Map();
  const kept = new Map();
  function keep(type, declared, node) {
    if (ctx.hosts.kindOf(type) && ctx.hosts.kindOf(type) !== 'date') noted(kept, type, insides(type, checked(type, declared), new Set()), node);
  }
  // `meaning`, but of a class instance what its class's type arguments mean: its class is tested.
  function insides(type, declared, parameters) {
    if (ctx.hosts.kindOf(type) !== 'class') return meaning(type, declared, parameters);
    const parts = declared ? (declared.isUnion() ? declared.types : [declared]) : [];
    const told = parts.map(part => {
      const args = ctx.classInstance(part)?.typeArgs ?? [];
      const given = part.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(part) : [];
      const said = args.map((arg, index) => meaning(arg, given[index], parameters));
      return said.some(Boolean) ? '(' + said.join() + ')' : '';
    });
    const unknown = !parts.length && ctx.classList().some(info => info.root?.name === type.slice(6, -1)
      && info.typeArgs?.some(arg => meaning(arg, undefined)));
    return unknown ? '?' : told.some(Boolean) ? told.join('|') : '';
  }
  function finish() {
    settle();
    // (A function taking `unknown` would be given a value nothing can look at, or the reverse.)
    for (const [some, other] of [[revealed, concealed], [concealed, revealed]]) {
      const odd = some.has(DYN) && [...other].find(([type]) => type !== DYN);
      if (odd) fail(odd[1] ?? ctx.root, 'functions whose parameter is never that take unknown values, and values of other types, are unsupported together');
    }
    for (const [type, meanings] of claimed) {
      const all = new Map([...kept.get(type) ?? [], ...meanings]);
      const [[said, node]] = meanings;
      if (all.size > 1 || said.includes('?')) {
        fail(node ?? ctx.root, 'reading a dynamically typed value as this type is unsupported: the program also holds values of'
          + ` another type there that is compiled the same (${type}), so the wrong one could not be told apart`);
      }
    }
  }

  // The dynamic value `value` read as `target`, or undefined where it cannot be.
  function claim(value, target, node, declared = node && ts.isExpression(node) ? expectedType(node) : undefined) {
    if (node && parsed(node)) return undefined;
    const want = [];
    const owned = ctx.toFunc(target);
    const served = implemented(value, owned, node, checked(owned, declared));
    if (served) return served;
    if (ctx.recordOf(owned) || ctx.elementOf(owned) || ctx.dictOf(owned)) {
      // (See src/held-types.mjs: the value may stay dynamic instead.)
      if (ctx.holdAll) return undefined;
      ctx.claimed();
    }
    if (!claimable(owned, want)) {
      for (const type of want) ctx.identityRequests.want(type);
      return undefined;
    }
    declared = checked(owned, declared);
    note(owned, declared);
    // (Code of a type parameter is compiled apart for each meaning its argument has.)
    const parameters = new Set();
    if (meaning(owned, declared, parameters)) apart(parameters);
    const { empty, classes } = test(owned, declared, node);
    const input = value.moved ? { kind: 'move', name: value.ir.name } : given(value, node).ir;
    const read = { type: owned, ir: { kind: 'dyn', op: 'unbox', args: [input], type: owned, ...empty ? { null: true } : {}, ...classes.length ? { classes } : {} } };
    if (funcOf(owned)) ctx.functionClaims.push({ type: owned, ir: read.ir, declared, node });
    return owned === target ? read : { type: target, ir: ctx.coerce(read, target, node) };
  }

  // A dynamic value read as an interface with methods that classes of the program implement
  // (`container.resolve<Service>('db')`): the object of one of them, seen as the interface.
  function implemented(value, type, node, declared) {
    if (!recordOf(type) || ctx.hosts.kindOf(type) || ctx.tupleOf(type) || !declared || !node) return undefined;
    const from = ctx.substituted(declared);
    if (!checker.getPropertiesOfType(from).some(property => property.flags & ts.SymbolFlags.Method)) return undefined;
    const roots = new Map();
    for (const info of ctx.classList()) {
      if (info.synthetic || info.abstract || !info.node || ctx.hosts.kindOf(`class<${info.root?.name}>`) !== 'class') continue;
      const fits = !info.template && checker.isTypeAssignableTo(checker.getTypeAtLocation(info.node), from);
      roots.set(info.root, (roots.get(info.root) ?? true) && fits ? true : roots.get(info.root) || fits ? undefined : false);
    }
    const fitting = [...roots].filter(([, fits]) => fits).map(([root]) => root);
    // (A hierarchy of which only some classes implement it would need each object tested.)
    if (!fitting.length || [...roots.values()].includes(undefined)
        || fitting.some(root => !root.node || !checker.isTypeAssignableTo(checker.getTypeAtLocation(root.node), from))) return undefined;
    if (declared !== from) {
      const parameter = declared.flags & F.TypeParameter && declared.symbol;
      if (parameter) apart(new Set([parameter]));
    }
    const name = ctx.next('__tsr_wide');
    const arm = root => {
      const held = `class<${root.name}>`;
      note(held);
      const object = ctx.next('__tsr_wide');
      return { kind: 'bind', name: object, value: { kind: 'dyn', op: 'unbox', args: [variable(name)], type: held },
        then: ctx.methodRecordOf(root, { type: held, ir: variable(object) }, type, node) };
    };
    const read = fitting.slice(0, -1).reduceRight((no, root) => ({ kind: 'conditional',
      test: { kind: 'dyn', op: 'ishost', args: [variable(name)], type: `class<${root.name}>` }, yes: arm(root), no }), arm(fitting.at(-1)));
    return { type, ir: { kind: 'bind', name, value: value.ir, then: read } };
  }

  function apart(parameters) {
    const mixed = [...parameters].filter(symbol => !ctx.distinct.has(symbol));
    if (mixed.length) throw Object.assign(new Error('a type parameter whose argument is read'), { distinct: mixed });
  }

  // Whether the empty value of the type parameter `declared` is `null`.
  function nullEmpty(type, declared) {
    const parameters = new Set();
    const said = meaning(type, declared, parameters);
    if (said) apart(parameters);
    return said.startsWith('null');
  }

  // What reading a dynamic value as `type` tests: whether `null` is its empty value, and the
  // classes of the objects in it.
  function test(type, declared, node, inside = false) {
    if (declared) declared = ctx.substituted(declared);
    const refuse = why => fail(node ?? ctx.root, `a dynamically typed value cannot be read as ${type} here: ${why}`);
    const present = declared && checker.getNonNullableType(declared);
    if (nullishOf(type)) return { ...test(nullishOf(type), present, node, inside), empty: false };
    if (definedOf(type)) {
      const said = meaning(type, declared);
      if (said.startsWith('?')) refuse('whether its empty value is null or undefined is not known');
      if (inside && said.startsWith('null')) refuse('an array of values that may be null');
      return { ...test(definedOf(type), present, node, inside), empty: said.startsWith('null') };
    }
    if (elementOf(type)) return { ...test(elementOf(type), present && checker.getIndexTypeOfType(present, ts.IndexKind.Number), node, true), empty: false };
    const kind = ctx.hosts.kindOf(type);
    if (kind === 'class') {
      const classes = classesOf(type, present);
      if (classes === undefined) refuse('which class of its hierarchy it is of is not known');
      return { empty: false, classes: classes || [] };
    }
    if (kind) {
      if (kind !== 'date') noted(claimed, type, insides(type, declared, new Set()), node);
      return { empty: false, classes: [] };
    }
    const tuple = ctx.tupleOf(type);
    if (tuple) {
      const items = present && checker.isTupleType(present) ? checker.getTypeArguments(present) : [];
      return { empty: false, classes: [...new Set(tuple.flatMap((field, index) => test(field.type, items[index], node, true).classes))] };
    }
    return { empty: false, classes: [] };
  }

  // The type the program gives a dynamic value `node` (`x as T`), or the one expected of an `any`.
  function expectedType(node) {
    const type = checker.getTypeAtLocation(node);
    return type.flags & (F.Any | F.Unknown | F.Never) ? checker.getContextualType(node) : type;
  }

  // A dynamic value given away by the last use of a local: it moves, so that an array in it is
  // not still referred to by a local nothing reads again.
  function given(value, node) {
    node = node && ctx.stripAssertions(node);
    return value.type === DYN && value.ir.kind === 'variable' && node && ts.isIdentifier(node) && movable(node)
      ? { ...value, ir: { kind: 'move', name: value.ir.name } } : value;
  }
  function movable(node) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !(ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) || declaration.name.text !== node.text
        || !ts.isIdentifier(declaration.name)) return false;
    const owner = ts.findAncestor(node, ts.isFunctionLike);
    if (!owner?.body || ts.findAncestor(declaration.parent, ts.isFunctionLike) !== owner && declaration.parent !== owner) return false;
    // The part of the function that can run after this use: a returned expression ends it, and
    // `v = f(v)` gives the local another value.
    let last = owner.body, assigned = false;
    for (let at = node; at !== owner; at = at.parent) {
      if (ts.isTryStatement(at)) return false;
      if (ts.isIterationStatement(at, false) && !assigned && last === owner.body && !(declaration.pos >= at.pos && declaration.end <= at.end)) return false;
      if (last !== owner.body || assigned) continue;
      if (ts.isReturnStatement(at)) last = at;
      if (ts.isExpressionStatement(at) && ts.isBinaryExpression(at.expression) && at.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isIdentifier(at.expression.left) && checker.getSymbolAtLocation(at.expression.left) === symbol) {
        assigned = true;
        last = at;
      }
    }
    // (Of the branches of a conditional only one runs.)
    const apart = (one, other) => {
      for (let at = one; at !== owner; at = at.parent) {
        const parent = at.parent;
        const [yes, no] = ts.isConditionalExpression(parent) ? [parent.whenTrue, parent.whenFalse]
          : ts.isIfStatement(parent) ? [parent.thenStatement, parent.elseStatement] : [];
        const twin = at === yes ? no : at === no ? yes : undefined;
        if (twin && other.pos >= twin.pos && other.end <= twin.end) return true;
      }
      return false;
    };
    let read = false;
    (function scan(child, nested) {
      if (read) return;
      if (ts.isIdentifier(child) && child !== node && child !== declaration.name && child.text === node.text && ctx.referenced(child) === symbol) {
        read = nested || child.pos > node.pos && child.end <= last.end && !apart(node, child);
      }
      ts.forEachChild(child, inner => scan(inner, nested || ts.isFunctionLike(child)));
    })(owner.body, false);
    return !read;
  }

  // Whether the value is one `JSON.parse` made, which holds no object of the program.
  function parsed(node, depth = 0) {
    node = ctx.stripAssertions(node);
    while (ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) node = ctx.stripAssertions(node.expression);
    if (ts.isIdentifier(node) && depth < 4) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && parsed(declaration.initializer, depth + 1));
    }
    return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ['parse', 'json'].includes(node.expression.name.text);
  }

  // Whether the program reads dynamic values as a type parameter (`this.values.get(key) as T`).
  let reads;
  function readsParameters() {
    const visit = node => ts.isAsExpression(node) && Boolean(checker.getTypeAtLocation(node).flags & F.TypeParameter)
      && Boolean(checker.getTypeAtLocation(node.expression).flags & (F.Any | F.Unknown)) || Boolean(ts.forEachChild(node, visit));
    return reads ??= ctx.sourceFiles().some(visit);
  }

  // Notes the objects of the program a value of the type holds.
  function note(type, declared) {
    ctx.hosts.register(type, declared, ctx.root, { share: false });
  }

  // Whether values of a compiled type can become dynamic ones where no expression says what
  // happens to them next: `fresh` ones (a function's result) may be arrays, whose elements move.
  function holdable(type, fresh, inside = 0) {
    if (!type || inside > 8) return false;
    if (type === DYN || ['f64', 'bool', 'text', 'date', 'unit', 'nullunit'].includes(type) || funcOf(type)) return true;
    const inner = nullishOf(type) ?? definedOf(type);
    if (inner) return holdable(inner, fresh, inside + 1);
    if (unionOf(type)) return unionOf(type).every(member => holdable(member, fresh, inside + 1));
    if (elementOf(type)) return fresh && holdable(elementOf(type), fresh, inside + 1);
    if (ctx.tupleOf(type)) return fresh && !inside && ctx.tupleOf(type).every(field => !definedOf(field.type) && holdable(field.type, fresh, inside + 1));
    return ['class', 'record', 'map', 'set'].includes(ctx.hosts.kindOf(type));
  }
  function hold(value, node, fresh, declared) {
    const { type } = value;
    declared = checked(type, declared);
    if (!holdable(type, fresh) || ctx.tupleOf(type) && !declared) {
      const record = [];
      claimable(type, record);
      for (const held of record) ctx.identityRequests.want(held);
      fail(node, `a function giving or taking ${type} values cannot be used where they are dynamically typed`
        + (elementOf(type) || recordOf(type) ? ' (JavaScript would share the object)' : ''));
    }
    note(type, declared);
    const said = meaning(type, declared);
    if (definedOf(type) && !nullishOf(type) && said.startsWith('?') || elementOf(type) && definedOf(elementOf(type)) && !said.startsWith('null')
        && /^\((?:null|\?)/u.test(said)) {
      fail(node, `a function giving or taking ${type} values cannot be used where they are dynamically typed (whether an empty one is null or undefined would be lost)`);
    }
    const empty = type === 'nullunit' || definedOf(type) && !nullishOf(type) && said.startsWith('null');
    return { type: DYN, ir: { kind: 'dyn', op: 'box', args: [value.ir], ...empty ? { null: true } : {},
      ...ctx.tupleOf(type) ? { shape: ctx.tupleShape(type, ctx.substituted(declared), node) } : {} } };
  }

  // Whether `from` and `to` differ only in which values are dynamic, may be missing or are objects of a
  // type with other fields, so that an adapter converts.
  function adapts(from, to) {
    if (from === to) return true;
    if (from === DYN || to === DYN || from === HELD || to === HELD) return true;
    // (A value given where one may be missing, such as the argument of a parameter with a default.)
    if (definedOf(to)) return adapts(definedOf(from) ?? from, definedOf(to));
    // (An object of a type with other fields, which a call of the function itself converts too.)
    if (ctx.recordOf(from) && ctx.recordOf(to)) return ctx.canWidenRecord(from, to);
    const [a, b] = [funcOf(ctx.toFunc(from)), funcOf(ctx.toFunc(to))];
    if (!a || !b) return false;
    return a.params.length <= b.params.length && (b.result === 'void' || (a.result === 'void' ? b.result === DYN : adapts(a.result, b.result)))
      && a.params.every((param, index) => adapts(b.params[index], param));
  }

  // One value of an adapter's call, converted. (`fresh`: nothing else refers to it.)
  function convert(value, target, node, fresh, from, to) {
    if (value.type === target) return value.ir;
    if (target === HELD) return conceal(value, node).ir;
    if (value.type === HELD) return reveal(value, target, node).ir;
    if (target === DYN) return hold(value, node, fresh, from).ir;
    if (value.type === DYN) {
      const read = claim({ ...value, moved: value.ir.kind === 'variable' }, target, undefined, to);
      if (!read) fail(node, `a dynamically typed value cannot be read as ${target}`);
      return read.ir;
    }
    return ctx.coerce(value, target, node);
  }

  // A value passed to a `never` parameter, which nothing looks at until a function of its own type
  // takes it out again (`reveal`): it stays what it is, an array or object that is shared.
  const concealed = new Map();
  const revealed = new Map();
  function conceal(value, node) {
    if (value.type === 'undefined') value = { type: value.null ? 'nullunit' : 'unit', ir: { kind: 'literal', type: value.null ? 'nullunit' : 'unit', value: 'undefined' } };
    const type = ctx.toFunc(value.type);
    shareable(type, node);
    concealed.set(type, node);
    return { type: HELD, ir: { kind: 'dyn', op: 'hold', args: [type === value.type ? value.ir : ctx.ownedFunction(value, type, node)] } };
  }
  function reveal(value, type, node) {
    shareable(type, node);
    revealed.set(type, node);
    return { type, ir: { kind: 'dyn', op: 'release', args: [value.ir], type } };
  }
  function shareable(type, node, inside = 0) {
    const inner = nullishOf(type) ?? definedOf(type);
    if (inner) return shareable(inner, node, inside);
    if (unionOf(type)) return unionOf(type).forEach(member => shareable(member, node, inside));
    const reason = 'a value passed to a function whose parameter is never is shared with it in JavaScript';
    if (ctx.recordOf(type) && !ctx.hosts.kindOf(type)) {
      ctx.identityRequests.want(type);
      fail(node, reason);
    }
    if (elementOf(type) || ctx.dictOf(type) || ['map', 'set', 'collection'].includes(ctx.hosts.kindOf(type))) ctx.failShared(node, ctx.shareableKind(type), reason);
    if (/^(?:bytes|dataview|fn<|mut<|void|never)/u.test(type)) fail(node, `a ${type} value cannot be passed to a function whose parameter is never`);
  }

  // The closure `value` as one of the type `type`, whose parameters are dynamic where the closure's
  // are not: it reads them as it starts. (Its result must be the same; see `adapt`.)
  function within(value, type, node) {
    const [from, to] = [fnOf(value.type), fnOf(type)];
    const nothing = from?.result === 'void' && to?.result === DYN && returnsNothing(node, true);
    if (value.ir.kind !== 'closure' || !from || !to || from.result !== to.result && !nothing || !adapts(ctx.toFunc(value.type), ctx.toFunc(type))) return undefined;
    const reads = [];
    const own = checker.getTypeAtLocation(node).getCallSignatures()[0];
    const params = value.ir.params.map((param, index) => {
      if (from.params[index] === to.params[index] || to.params[index] !== DYN && to.params[index] !== HELD || param.name.startsWith('_')) return param;
      const name = ctx.next('__tsr_wide');
      const symbol = own?.parameters[index];
      const type = ctx.toFunc(from.params[index]);
      reads.push({ kind: 'let', name: param.name, type, mutable: Boolean(param.mutable),
        value: convert({ type: to.params[index], ir: variable(name) }, type, node, false, undefined, symbol && checker.getTypeOfSymbol(symbol)) });
      return { name };
    });
    if (from.params.some((param, index) => param !== to.params[index] && to.params[index] !== DYN && to.params[index] !== HELD)) return undefined;
    return { type, ir: { ...value.ir, type, params, body: [...reads, ...value.ir.body,
      ...nothing ? [{ kind: 'return', value: { kind: 'dyn', op: 'undefined', args: [] } }] : []] } };
  }

  // Whether a function value written as returning nothing (`(n) => { total += n; }`) is known to.
  // (`through`: and only by reaching its end.)
  function returnsNothing(node, through = false) {
    node = node && ctx.stripAssertions(node);
    if (node && ts.isIdentifier(node)) {
      const declaration = ctx.referenced(node)?.valueDeclaration;
      node = declaration && ts.isVariableDeclaration(declaration) && !declaration.type && ts.isVariableDeclarationList(declaration.parent)
        && declaration.parent.flags & ts.NodeFlags.Const ? declaration.initializer : declaration;
    }
    if (!node || !(ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) || !node.body || !ts.isBlock(node.body)) return false;
    return !(function returns(child) {
      if (ts.isReturnStatement(child) && (through || child.expression)) return true;
      return child !== node.body && ts.isFunctionLike(child) ? false : Boolean(ts.forEachChild(child, returns));
    })(node.body);
  }

  // A function value of the type `from` where one of `target` is expected, whose parameters or
  // result are dynamic where the other's are not: a function that converts them and calls it.
  function adapt(value, target, node) {
    const to = funcOf(target);
    const type = ctx.toFunc(value.type);
    const from = funcOf(type);
    if (!to || !from || type === target || !adapts(type, target)) return undefined;
    if ([...from.params, ...to.params].some(param => param.startsWith('mut<'))) return undefined;
    const name = ctx.next('__tsr_wide');
    // The checked types of what the function takes and gives, and of what its caller does.
    const expression = node && ts.isExpression(node) ? node : undefined;
    const callOf = of => {
      const found = of && checker.getNonNullableType(ctx.substituted(of)).getCallSignatures();
      return found?.length === 1 ? { param: index => found[0].parameters[index] && checker.getTypeOfSymbol(found[0].parameters[index]),
        result: checker.getReturnTypeOfSignature(found[0]) } : { param: () => undefined };
    };
    const own = callOf(expression && checker.getTypeAtLocation(expression));
    const outer = callOf(expression && checker.getContextualType(expression));
    const params = to.params.map(() => ({ name: ctx.next('__tsr_wide') }));
    const call = { kind: 'callfunc', callee: variable(name), args: from.params.map((param, index) =>
      convert({ type: to.params[index], ir: variable(params[index].name) }, param, node, false, outer.param(index), own.param(index))) };
    let body;
    if (to.result === 'void') body = [{ kind: 'expr', value: call }];
    else if (from.result === 'never') return undefined;
    else if (from.result === 'void') {
      if (!expression || !returnsNothing(expression)) return undefined;
      body = [{ kind: 'expr', value: call }, { kind: 'return', value: { kind: 'dyn', op: 'undefined', args: [] } }];
    }
    else body = [{ kind: 'return', value: convert({ type: from.result, ir: call }, to.result, node, true, own.result, outer.result) }];
    const source = value.type === type ? value.ir : ctx.ownedFunction(value, type, node);
    return { type: target, ir: { kind: 'bind', name, value: source, then: { kind: 'func', type: target, identity: name,
      value: { kind: 'closure', type: ctx.fnFromFunc(target), params, body } } } };
  }

  // The classes of `from` and `to`, two compiled types that differ only in the type arguments of
  // generic classes: the parameters they differ in are erased, so the types become one.
  function erase(from, to) {
    if (!from || !to || from === to) return;
    const named = name => ctx.classList().find(info => info.name === name && info.template);
    const template = (_, name) => named(name) ? `generic<${ctx.classList().indexOf([...named(name).template.instances.values()][0])}>` : `class<${name}>`;
    if (from.replace(CLASS, template) !== to.replace(CLASS, template)) return;
    const [left, right] = [from, to].map(type => [...type.matchAll(CLASS)].map(match => named(match[1])));
    left.forEach((info, index) => { if (info && info !== right[index]) eraseBetween(info, right[index]); });
  }
  function eraseBetween(one, other) {
    const parameters = one.typeArgs.flatMap((arg, index) => arg !== other.typeArgs[index]
      || ctx.distinct.has(one.template.typeParams[index].symbol) ? [index] : []);
    const fresh = parameters.filter(index => !ctx.erased.get(one.symbol)?.has(index));
    if (fresh.length) throw Object.assign(new Error('a generic class seen with other type arguments'), { erase: { symbol: one.symbol, parameters: fresh } });
  }

  // An object of a union of generic classes passed on as one of the same classes with other type
  // arguments (`Ok<number>` as a `Result<number | string, E>`): compiled as one handle, its class is
  // another. Where the program makes such objects, the parameters that differ are erased.
  const widened = [];
  const constructed = new Set();
  const made = info => { if (info.template) constructed.add(info); };
  function passes(type, node) {
    const roots = [...type.matchAll(CLASS)].map(match => match[1]);
    if (!roots.some(ctx.unionRoot) || !ts.isExpression(node)) return;
    // The generic classes named in a type, also those of an array's elements or a Map's values.
    const instances = (given, depth = 0) => {
      if (given?.isThisType) given = checker.getBaseConstraintOfType(given);
      const of = given && checker.getNonNullableType(ctx.substituted(given));
      if (!of || depth > 3) return [];
      return (of.isUnion() ? of.types : [of]).flatMap(part => {
        const info = ctx.classInstance(part);
        if (info) return info.template ? [info] : [];
        return part.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(part).flatMap(inner => instances(inner, depth + 1)) : [];
      });
    };
    // (Through assertions too: `this as unknown as Err<U, E>`.)
    const inner = ctx.stripAssertions(node);
    const taken = instances(checker.getContextualType(node) ?? checker.getTypeAtLocation(node));
    for (const info of instances(checker.getTypeAtLocation(inner))) {
      const same = taken.filter(other => other.template === info.template);
      if (same.length && !same.includes(info)) widened.push([info, taken]);
    }
  }
  // (The other classes of the union too: a `Tree<number>` narrowed to a branch has leaves.)
  function settle() {
    // `if (shape instanceof Box) shape.value`, a `Box<any>` to TypeScript: the program's own instances
    // of the class. One is written out for its types (src/specialize.mjs); of several, the parameters are erased.
    for (const info of ctx.classList()) {
      if (!info.anyAt || constructed.has(info)) continue;
      const others = [...constructed].filter(other => other.template === info.template);
      if (others.length > 1) for (const other of others) eraseBetween(other, info);
      if (others.length === 1) {
        ctx.fail(info.anyAt, `${info.tsName} is generic, and instanceof does not tell its type arguments: assert them (x as ${info.tsName}<string>)`);
      }
    }
    for (const [info, taken] of widened) {
      if (!constructed.has(info)) continue;
      for (const other of taken) {
        for (const one of constructed) if (one !== other && one.template === other.template) eraseBetween(one, other);
      }
    }
  }

  // The arguments a generic class is compiled for.
  function argumentsOf(template, args) {
    const parameters = ctx.erased.get(template.symbol);
    return parameters ? args.map((arg, index) => parameters.has(index) ? DYN : arg) : args;
  }

  // A value of an erased parameter (`box.value`, `stack.pop()`) read as the type it has there.
  function present(value, node) {
    if (value?.type !== DYN || !ctx.erased.size || !(ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))) return value;
    // (Of an object of a class: what dynamic values give is dynamic for its own reasons.)
    const access = ts.isCallExpression(node) ? ctx.stripAssertions(node.expression) : node;
    if (!ts.isPropertyAccessExpression(access)) return value;
    const object = ctx.valueType(checker.getNonNullableType(checker.getTypeAtLocation(access.expression)));
    if (!object?.startsWith('class<')) return value;
    const declared = checker.getTypeAtLocation(node);
    if (declared.flags & (F.Any | F.Unknown | F.Never | F.Void)) return value;
    const target = ctx.valueType(declared);
    if (!target || target === DYN) return value;
    const read = claim(value, ctx.toFunc(target), node, declared);
    if (!read) fail(node, `a value of a type parameter held as a dynamic value cannot be read as ${target}`);
    return read;
  }

  return { finish, conceal, readsParameters, within, nullEmpty, made, passes, parsed, keep, meaning, adapt, claim, given, erase, argumentsOf, present };
}
