// Generic methods an interface, an object type or an abstract class declares (a visitor's
// `accept<R>(visitor: Visitor<R>): R`). A value of such a type holds one function per member, so
// the member is written as one member for each list of type arguments the program calls it
// with, in the declaring type, in each implementation and at each call:
//
//   interface Expr { accept_tsr0(visitor: Visitor<number>): number;
//                    accept_tsr1(visitor: Visitor<string>): string; }
//
// A member called with one list keeps its name. A call inside an implementation may pass its
// own type parameter on. The rewrite is made only when every use of the member is such a call
// and, where names change and an object literal implements it, nothing prints or enumerates
// such an object. Otherwise the lowering reports the generic member.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { genericFunctions } from './generic-aliases.mjs';

const K = ts.SyntaxKind;
const LIMIT = 16;

// A member's name as written, for a run-time message naming it.
export const writtenMemberNames = text => text.replace(/_tsrv\d+/gu, '').replace(/__tsr_callback_(?=[\w$]+'\))/gu, '');

export function rewriteGenericMembers(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  // Declaration -> its family: the members that stand for one method.
  const byDecl = new Map();
  const families = [];
  const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)); };

  const declared = node => {
    if ((ts.isInterfaceDeclaration(node.parent) || ts.isTypeLiteralNode(node.parent))) {
      if (ts.isMethodSignature(node) && node.typeParameters?.length && !node.questionToken) return node;
      if (ts.isPropertySignature(node) && node.type && ts.isFunctionTypeNode(node.type) && node.type.typeParameters?.length
          && !node.questionToken) return node.type;
    }
    if (ts.isMethodDeclaration(node) && node.typeParameters?.length
        && node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword)) return node;
    return undefined;
  };
  for (const file of files) {
    walk(file, node => {
      const signature = node.parent && declared(node);
      if (!signature || !ts.isIdentifier(node.name)) return;
      const family = { name: node.name.text, members: [{ node, signature, file }], arity: signature.typeParameters.length,
        variants: new Map(), calls: [], broken: false, literal: false };
      families.push(family);
      byDecl.set(node, family);
    });
  }
  if (!families.length) return undefined;
  const names = new Set(families.map(family => family.name));

  // The family a property `name` of a value of `type` belongs to.
  const familyOf = (type, name) => {
    for (const declaration of checker.getPropertyOfType(type, name)?.declarations ?? []) {
      const family = byDecl.get(declaration);
      if (family) return family;
    }
    return undefined;
  };
  const { generic, resolve } = genericFunctions(checker);
  // `{ wrap: wrapOne }` or `{ identity }`: the member is a generic function by name, which each
  // variant instantiates.
  const namesGeneric = property => ts.isShorthandPropertyAssignment(property) ? generic(resolve(property.name))
    : ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) && generic(resolve(property.initializer));
  const implement = (family, node, signature, file) => {
    if (byDecl.has(node)) return;
    byDecl.set(node, family);
    family.members.push({ node, signature, file });
  };
  for (const file of files) {
    walk(file, node => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        const bases = (node.heritageClauses ?? []).flatMap(clause => clause.types.map(type => checker.getTypeAtLocation(type)));
        for (const member of node.members) {
          if (!member.name || !ts.isIdentifier(member.name) || !names.has(member.name.text) || byDecl.has(member)) continue;
          const family = bases.map(base => familyOf(base, member.name.text)).find(Boolean);
          if (!family) continue;
          if (ts.isMethodDeclaration(member) && member.body) implement(family, member, member, file);
          else family.broken = true;
        }
      } else if (ts.isObjectLiteralExpression(node)) {
        const contextual = checker.getContextualType(node);
        if (!contextual) return;
        const type = checker.getNonNullableType(contextual);
        for (const property of node.properties) {
          if (!property.name || !ts.isIdentifier(property.name) || !names.has(property.name.text)) continue;
          const family = familyOf(type, property.name.text);
          if (!family) continue;
          family.literal = true;
          const value = ts.isMethodDeclaration(property) ? property
            : ts.isPropertyAssignment(property) && (ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer))
              ? property.initializer : namesGeneric(property) ? property : undefined;
          if (value) implement(family, property, value, file);
          else family.broken = true;
        }
      }
    });
  }

  // The type arguments a call gives the member: the types its parameters and result have at the
  // call, matched against the declared ones.
  function argumentsOf(call, family) {
    const declaration = family.members[0].signature;
    const parameters = declaration.typeParameters.map(parameter => checker.getTypeAtLocation(parameter));
    if (call.typeArguments?.length) {
      return call.typeArguments.length === parameters.length
        ? call.typeArguments.map(type => checker.getTypeFromTypeNode(type)) : undefined;
    }
    const resolved = checker.getResolvedSignature(call);
    // (The signature the call resolved to: an implementation's own, or the declared one.)
    const template = resolved?.declaration && (byDecl.get(resolved.declaration) === family
      || byDecl.get(resolved.declaration.parent) === family) ? resolved.declaration : declaration;
    if (!resolved || !template.typeParameters?.length) return undefined;
    const own = template.typeParameters.map(parameter => checker.getTypeAtLocation(parameter));
    const found = new Map();
    const unify = (from, to, depth = 0) => {
      if (!from || !to || depth > 4) return;
      if (own.includes(from)) {
        if (!found.has(from)) found.set(from, to);
        return;
      }
      const list = type => type.aliasTypeArguments
        ?? (type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : undefined);
      const [a, b] = [list(from), list(to)];
      if (a && b && a.length === b.length) a.forEach((part, index) => unify(part, b[index], depth + 1));
      const [f, g] = [from.getCallSignatures?.()[0], to.getCallSignatures?.()[0]];
      if (f && g) {
        unify(f.getReturnType(), g.getReturnType(), depth + 1);
        f.parameters.forEach((parameter, index) => g.parameters[index]
          && unify(checker.getTypeOfSymbol(parameter), checker.getTypeOfSymbol(g.parameters[index]), depth + 1));
      }
    };
    const signature = checker.getSignatureFromDeclaration(template);
    signature.parameters.forEach((parameter, index) => resolved.parameters[index]
      && unify(checker.getTypeOfSymbol(parameter), checker.getTypeOfSymbolAtLocation(resolved.parameters[index], call)));
    unify(signature.getReturnType(), resolved.getReturnType());
    // (A parameter the signature never names, `find<U extends T = T>`, has nothing to stand for.)
    const unused = index => {
      const symbol = checker.getSymbolAtLocation(template.typeParameters[index].name);
      let named = false;
      for (const part of [...template.parameters, template.type].filter(Boolean)) {
        walk(part, node => { named ||= ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol; });
      }
      return !named;
    };
    const list = own.map((parameter, index) => found.get(parameter) ?? (unused(index) ? checker.getNumberType() : undefined));
    return list.every(Boolean) ? list : undefined;
  }

  const open = (type, depth = 0) => depth < 6 && (Boolean(type.flags & ts.TypeFlags.TypeParameter)
    || Boolean(type.isUnionOrIntersection?.() && type.types.some(part => open(part, depth + 1)))
    || Boolean((type.aliasTypeArguments ?? (type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : []))
      .some(part => open(part, depth + 1))));
  const enclosingImplementation = node => {
    for (let current = node; current; current = current.parent) if (byDecl.has(current)) return current;
    return undefined;
  };

  for (const file of files) {
    walk(file, node => {
      if (!ts.isPropertyAccessExpression(node) || !names.has(node.name.text)) return;
      const symbol = checker.getSymbolAtLocation(node.name);
      const family = symbol?.declarations?.map(declaration => byDecl.get(declaration)).find(Boolean);
      if (!family) return;
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node || node.questionDotToken || call.questionDotToken) {
        family.broken = true;
        return;
      }
      const types = argumentsOf(call, family);
      if (!types) {
        family.broken = true;
        return;
      }
      const owner = enclosingImplementation(call);
      const own = owner ? byDecl.get(owner).members.find(member => member.node === owner).signature.typeParameters ?? [] : [];
      // Each argument is a type of the program, or a type parameter of the implementation
      // around the call.
      const list = types.map(type => {
        const index = own.findIndex(parameter => checker.getTypeAtLocation(parameter) === type);
        if (index >= 0) return { index };
        if (open(type)) return undefined;
        return { text: checker.typeToString(type, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope) };
      });
      if (list.some(item => !item)) family.broken = true;
      else family.calls.push({ node, call, file, list, owner });
    });
  }

  const key = list => JSON.stringify(list);
  const add = (family, list) => {
    if (!family.variants.has(key(list))) {
      if (family.variants.size >= LIMIT) family.broken = true;
      else family.variants.set(key(list), { list, index: family.variants.size });
    }
  };
  for (const family of families) {
    for (const call of family.calls) if (call.list.every(item => item.text !== undefined)) add(family, call.list.map(item => item.text));
  }
  // Calls passing an implementation's own parameters on take that implementation's types.
  for (let changed = true; changed;) {
    changed = false;
    for (const family of families) {
      for (const call of family.calls) {
        if (!call.owner || call.list.every(item => item.text !== undefined)) continue;
        for (const variant of byDecl.get(call.owner).variants.values()) {
          const list = call.list.map(item => item.text ?? variant.list[item.index]);
          if (!family.variants.has(key(list)) && !family.broken) {
            add(family, list);
            changed = true;
          }
        }
      }
    }
  }
  // A family a broken one calls into or is called from cannot be written alone.
  for (let changed = true; changed;) {
    changed = false;
    for (const family of families) {
      for (const call of family.calls) {
        if (!call.owner || call.list.every(item => item.text !== undefined)) continue;
        const outer = byDecl.get(call.owner);
        if (family.broken !== outer.broken) {
          family.broken = outer.broken = true;
          changed = true;
        }
      }
    }
  }
  for (const family of families) {
    if (!family.variants.size) family.broken = true;
    // A call passing a parameter on outside a written implementation names no variant.
    if (family.calls.some(call => call.list.some(item => item.text === undefined) && !call.owner)) family.broken = true;
    if (!family.broken && family.variants.size > 1 && inspected(family)) family.broken = true;
  }
  // Whether the program can see the member's name: `in` on any value of a type that declares it,
  // or printing and enumerating an object literal that implements it.
  function inspected(family) {
    let found = false;
    for (const file of files) {
      walk(file, node => {
        if (found) return;
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InKeyword) {
          found = holds(checker.getTypeAtLocation(node.right), family);
          return;
        }
        if (!family.literal) return;
        const subjects = ts.isForInStatement(node) ? [node.expression]
          : ts.isSpreadAssignment(node) ? [node.expression]
            : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)
              && ['console', 'Object', 'JSON', 'Reflect'].includes(node.expression.expression.text) ? [...node.arguments] : [];
        found = subjects.some(subject => holds(checker.getTypeAtLocation(subject), family));
      });
    }
    return found;
  }
  function holds(type, family, depth = 0) {
    if (depth > 3) return false;
    if (familyOf(type, family.name) === family) return true;
    if (type.isUnionOrIntersection()) return type.types.some(part => holds(part, family, depth + 1));
    return Boolean(type.objectFlags & ts.ObjectFlags.Reference
      && checker.getTypeArguments(type).some(part => holds(part, family, depth + 1)));
  }

  const nameFor = (family, list) => family.variants.size === 1 ? family.name
    : `${family.name}_tsrv${family.variants.get(key(list)).index}`;
  for (const family of families) for (const call of family.calls) call.family = family;
  const calls = () => families.filter(family => !family.broken).flatMap(family => family.calls);

  // The member written for one variant: its name, parameter and result types, and the calls in
  // its body.
  function written(family, member, variant) {
    const { node, signature, file } = member;
    if (ts.isShorthandPropertyAssignment(node)) return `${nameFor(family, variant.list)}: ${node.name.text}`;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(signature.initializer ?? signature)) {
      return `${nameFor(family, variant.list)}: ${node.initializer.text}`;
    }
    const start = node.getStart(file);
    const edits = [];
    const replace = (from, to, text) => edits.push({ start: from - start, end: to - start, text });
    replace(node.name.getStart(file), node.name.end, nameFor(family, variant.list));
    const parameters = signature.typeParameters ?? [];
    if (parameters.length) {
      replace(parameters.pos - 1, file.text.indexOf('>', parameters.end) + 1, '');
      const symbols = parameters.map(parameter => checker.getSymbolAtLocation(parameter.name));
      walk(signature, child => {
        if (!ts.isTypeReferenceNode(child) || !ts.isIdentifier(child.typeName)) return;
        const index = symbols.indexOf(checker.getSymbolAtLocation(child.typeName));
        if (index >= 0) replace(child.getStart(file), child.end, `(${variant.list[index]})`);
      });
    } else if (ts.isArrowFunction(signature) || ts.isFunctionExpression(signature) || ts.isMethodDeclaration(signature)) {
      // An implementation typed by the member: its parameters take the variant's types.
      const declaration = family.members[0].signature;
      const own = declaration.typeParameters.map(parameter => parameter.name.text);
      const substitute = text => own.reduce((result, name, index) => result.replace(
        new RegExp(`(?<![\\w$.])${name}(?![\\w$])`, 'gu'), () => `(${variant.list[index]})`), text);
      signature.parameters.forEach((parameter, index) => {
        const given = declaration.parameters[index];
        if (parameter.type || !given?.type) return;
        const bare = signature.parameters.length === 1 && !file.text.slice(signature.getStart(file), parameter.getStart(file)).includes('(');
        const annotated = `${parameter.name.getText(file)}: ${substitute(given.type.getText())}`;
        replace(parameter.getStart(file), parameter.end, bare ? `(${annotated})` : annotated);
      });
    }
    for (const call of calls()) {
      if (call.owner !== node) continue;
      replace(call.node.name.getStart(file), call.node.name.end, nameFor(call.family, call.list.map(item => item.text ?? variant.list[item.index])));
      if (call.call.typeArguments) replace(call.call.typeArguments.pos - 1, file.text.indexOf('>', call.call.typeArguments.end) + 1, '');
    }
    return applyEdits(file.text.slice(start, node.end), edits).text;
  }

  const edits = new Map();
  const push = (file, edit) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push(edit);
  };
  const usable = families.filter(family => !family.broken);
  for (const family of usable) {
    const variants = [...family.variants.values()];
    for (const member of family.members) {
      const { node, file } = member;
      const texts = variants.map(variant => written(family, member, variant));
      // (A class's members end themselves; a type's and a literal's are separated.)
      const separator = ts.isObjectLiteralExpression(node.parent) ? ', ' : ts.isClassLike(node.parent) ? ' ' : '; ';
      const ended = /[;,]\s*$/u.test(texts[0]);
      push(file, { start: node.getStart(file), end: node.end, text: ts.isClassLike(node.parent) ? texts.join(separator)
        : texts.map(text => text.replace(/[;,]\s*$/u, '')).join(separator) + (ended ? separator.trim() : '') });
    }
  }
  for (const family of usable) {
    for (const { node, call, file, list, owner } of family.calls) {
      if (owner && !byDecl.get(owner).broken) continue;
      push(file, { start: node.name.getStart(file), end: node.name.end, text: nameFor(family, list.map(item => item.text)) });
      if (call.typeArguments) push(file, { start: call.typeArguments.pos - 1, end: file.text.indexOf('>', call.typeArguments.end) + 1, text: '' });
    }
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}
