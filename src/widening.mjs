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

  // The dynamic value `value` read as `target`, or undefined where it cannot be.
  function claim(value, target, node) {
    if (node && parsed(node)) return undefined;
    const want = [];
    const owned = ctx.toFunc(target);
    if (!claimable(owned, want)) {
      for (const type of want) ctx.identityRequests.want(type);
      return undefined;
    }
    note(owned);
    const input = value.moved ? { kind: 'move', name: value.ir.name } : given(value, node).ir;
    const read = { type: owned, ir: { kind: 'dyn', op: 'unbox', args: [input], type: owned } };
    return owned === target ? read : { type: target, ir: ctx.coerce(read, target, node) };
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

  // Notes the objects of the program a value of the type holds.
  function note(type) {
    ctx.hosts.register(type, undefined, ctx.root, { share: false });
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
    return ['class', 'record', 'map', 'set'].includes(ctx.hosts.kindOf(type));
  }
  function hold(value, node, fresh) {
    const { type } = value;
    if (!holdable(type, fresh)) {
      const record = [];
      claimable(type, record);
      for (const held of record) ctx.identityRequests.want(held);
      fail(node, `a function giving or taking ${type} values cannot be used where they are dynamically typed`
        + (elementOf(type) || recordOf(type) ? ' (JavaScript would share the object)' : ''));
    }
    note(type);
    return { type: DYN, ir: { kind: 'dyn', op: 'box', args: [value.ir] } };
  }

  // Whether `from` and `to` differ only in which values are dynamic, so that an adapter converts.
  function adapts(from, to) {
    if (from === to) return true;
    if (from === DYN || to === DYN) return true;
    const [a, b] = [funcOf(ctx.toFunc(from)), funcOf(ctx.toFunc(to))];
    if (!a || !b) return false;
    return a.params.length <= b.params.length && (b.result === 'void' || a.result !== 'void' && adapts(a.result, b.result))
      && a.params.every((param, index) => adapts(b.params[index], param));
  }

  // One value of an adapter's call, converted. (`fresh`: nothing else refers to it.)
  function convert(value, target, node, fresh) {
    if (value.type === target) return value.ir;
    if (target === DYN) return hold(value, node, fresh).ir;
    if (value.type === DYN) {
      const claimed = claim({ ...value, moved: value.ir.kind === 'variable' }, target, undefined);
      if (!claimed) fail(node, `a dynamically typed value cannot be read as ${target}`);
      return claimed.ir;
    }
    return ctx.coerce(value, target, node);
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
    const params = to.params.map(() => ({ name: ctx.next('__tsr_wide') }));
    const call = { kind: 'callfunc', callee: variable(name), args: from.params.map((param, index) =>
      convert({ type: to.params[index], ir: variable(params[index].name) }, param, node, false)) };
    let body;
    if (to.result === 'void') body = [{ kind: 'expr', value: call }];
    else if (from.result === 'never') return undefined;
    else body = [{ kind: 'return', value: convert({ type: from.result, ir: call }, to.result, node, true) }];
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
    const parameters = one.typeArgs.flatMap((arg, index) => arg !== other.typeArgs[index] ? [index] : []);
    const fresh = parameters.filter(index => !ctx.erased.get(one.symbol)?.has(index));
    if (fresh.length) throw Object.assign(new Error('a generic class seen with other type arguments'), { erase: { symbol: one.symbol, parameters: fresh } });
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
    const claimed = claim(value, ctx.toFunc(target), node);
    if (!claimed) fail(node, `a value of a type parameter held as a dynamic value cannot be read as ${target}`);
    return claimed;
  }

  return { adapt, claim, given, erase, argumentsOf, present };
}
