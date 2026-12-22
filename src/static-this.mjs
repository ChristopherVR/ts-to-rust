// `this` in the static methods and accessors of a class that others extend: the class the call
// went through (`Child.create()` runs Base's `create` with `this` = Child). Each pair of a member
// and such a class is written as a static member of its own, `this` naming the class:
//
//   static create(): Base { return new this(); }          // in Base
//   static __tsr_this_Base_create(): Base { return new Child(); }   // added to Child
//
// and `Child.create` names the copy, while Base's own member names Base. A static field written
// through `this` of a subclass that does not declare it would get a property of its own, so that
// is left to fail, as is every other use this cannot reproduce: the whole rewrite is dropped
// and the lowering reports the `this`.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;
const BAIL = Symbol('unsupported');

const isStatic = member => Boolean(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static);
const callable = member => ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member);
const nameOf = member => member.name && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)
  || ts.isStringLiteral(member.name)) ? member.name.text : undefined;

// A `this` parameter (`static create<T>(this: new (name: string) => T, name: string): T`): what
// TypeScript checks the class of a call against. Its copy for a class has none, and names that
// class where the type parameter the parameter binds stood.
function thisParameter(member) {
  const first = ts.isMethodDeclaration(member) && member.parameters[0];
  if (!first || !ts.isIdentifier(first.name) || first.name.text !== 'this' || !first.type) return undefined;
  const result = ts.isConstructorTypeNode(first.type) && first.type.type;
  const bound = result && ts.isTypeReferenceNode(result) && ts.isIdentifier(result.typeName) && !result.typeArguments
    ? member.typeParameters?.find(item => item.name.text === result.typeName.text) : undefined;
  return { parameter: first, bound };
}

// The edits taking `member`'s `this` parameter out for the class `name`.
function thisParameterEdits(member, name) {
  const found = thisParameter(member);
  if (!found) return [];
  const file = member.getSourceFile();
  const { parameter, bound } = found;
  const next = member.parameters[1];
  const list = [{ start: parameter.getStart(file), end: next ? next.getStart(file) : member.parameters.end, text: '' }];
  if (bound) {
    const all = member.typeParameters;
    if (all.length === 1) {
      list.push({ start: all.pos - 1, end: file.text.indexOf('>', all.end) + 1, text: '' });
    } else {
      const index = all.indexOf(bound);
      list.push(index ? { start: all[index - 1].end, end: bound.end, text: '' }
        : { start: bound.getStart(file), end: all[1].getStart(file), text: '' });
    }
    (function visit(node) {
      if (node === parameter || node === bound) return;
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeName.text === bound.name.text) {
        list.push({ start: node.getStart(file), end: node.end, text: name });
      }
      ts.forEachChild(node, visit);
    })(member);
  }
  return list;
}

// The `this` and `super` a member's body names itself (arrow functions share them).
function ownReceivers(member) {
  const found = [];
  const scan = node => {
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword) found.push(node);
    else if (!ts.isFunctionExpression(node) && !ts.isFunctionDeclaration(node) && !ts.isClassLike(node)) {
      ts.forEachChild(node, scan);
    }
  };
  for (const parameter of member.parameters) scan(parameter);
  if (member.body) scan(member.body);
  return found;
}

export function rewriteStaticThis(program, entry, host, errorsOf) {
  if (!program.getSourceFiles().some(file => !file.isDeclarationFile && /\bstatic\b[\s\S]*\bthis\b/u.test(file.text))) return undefined;
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  try {
    const edits = collect(files, checker);
    if (!edits?.size) return undefined;
    const evaluated = new Map(evaluatedTextsOf(program) ?? []);
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    const next = rebuild(program, host, edits, evaluated);
    return errorsOf(next).length ? undefined : next;
  } catch (error) {
    if (error === BAIL) return undefined;
    throw error;
  }
}

function collect(files, checker) {
  const classes = new Set();
  for (const file of files) (function visit(node) {
    if (ts.isClassDeclaration(node) && node.name) classes.add(node);
    ts.forEachChild(node, visit);
  })(file);
  const classOf = expression => {
    let symbol = ts.isIdentifier(expression) ? checker.getSymbolAtLocation(expression) : undefined;
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    return declaration && classes.has(declaration) ? declaration : undefined;
  };
  const baseOf = node => {
    const clause = node.heritageClauses?.find(item => item.token === K.ExtendsKeyword);
    return clause && classOf(clause.types[0].expression);
  };
  const extended = new Set();
  for (const node of classes) for (let base = baseOf(node), seen = 0; base && seen < 100; base = baseOf(base), seen++) extended.add(base);
  // The static members naming `this` or `super` in the classes of hierarchies, and their names.
  const dependent = new Set();
  const names = new Set();
  for (const node of classes) {
    for (const member of node.members) {
      if (!callable(member) || !isStatic(member)) continue;
      if (!thisParameter(member) && (!extended.has(node) && !baseOf(node) || !ownReceivers(member).length)) continue;
      if (thisParameter(member) && node.typeParameters) throw BAIL;
      const name = nameOf(member);
      if (name === undefined) throw BAIL;
      dependent.add(member);
      names.add(name);
    }
  }
  if (!dependent.size) return undefined;
  // The static members `name` gives `this` class: the nearest class of its chain declaring it.
  const lookup = (node, name) => {
    for (let current = node, seen = 0; current && seen < 100; current = baseOf(current), seen++) {
      const members = current.members.filter(member => member.name && isStatic(member) && nameOf(member) === name);
      if (members.length) return { owner: current, members };
    }
    return undefined;
  };
  const edits = new Map();
  const edit = (file, start, end, text) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push({ start, end, text });
  };
  const copies = new Map();
  const queue = [];
  // The name by which `target` runs `found` (a member of `owner`) with `this` = target.
  const request = (found, target) => {
    const name = nameOf(found.members[0]);
    if (!found.members.some(member => dependent.has(member)) || found.owner === target) return name;
    const copy = `__tsr_this_${found.owner.name.text}_${name}`;
    let made = copies.get(target);
    if (!made) copies.set(target, made = new Set());
    if (!made.has(copy)) {
      made.add(copy);
      queue.push({ found, target, copy });
    }
    return copy;
  };

  // The edits of one member's `this` and `super` for `this` = target, each as
  // `{ start, end, text }` within the member's file.
  const receiverEdits = (member, owner, target) => {
    const list = [];
    const file = member.getSourceFile();
    const className = target.name.text;
    for (const node of ownReceivers(member)) {
      const parent = node.parent;
      const access = ts.isPropertyAccessExpression(parent) && parent.expression === node ? parent : undefined;
      if (node.kind === K.SuperKeyword) {
        const found = access && lookup(baseOf(owner), access.name.text);
        if (!found) throw BAIL;
        const name = request(found, target);
        const through = found.members.some(item => dependent.has(item)) ? className : found.owner.name.text;
        list.push({ start: access.getStart(file), end: access.end, text: `${through}.${name}` });
        continue;
      }
      if (access && !ts.isPrivateIdentifier(access.name)) {
        const found = lookup(target, access.name.text);
        if (!found) {
          // `this.name` and `this.length` of the class itself.
          list.push({ start: node.getStart(file), end: node.end, text: className });
          continue;
        }
        if (found.members.some(callable)) {
          list.push({ start: access.getStart(file), end: access.end, text: `${className}.${request(found, target)}` });
          continue;
        }
        // A static field: writing it through a class that inherits it would add a property.
        const written = ts.isBinaryExpression(access.parent) && access.parent.left === access
            && access.parent.operatorToken.kind >= K.FirstAssignment && access.parent.operatorToken.kind <= K.LastAssignment
          || (ts.isPrefixUnaryExpression(access.parent) || ts.isPostfixUnaryExpression(access.parent))
            && (access.parent.operator === K.PlusPlusToken || access.parent.operator === K.MinusMinusToken)
          || ts.isDeleteExpression(access.parent);
        if (written && found.owner !== target) throw BAIL;
        list.push({ start: node.getStart(file), end: node.end, text: found.owner.name.text });
        continue;
      }
      if (access) {
        // `this.#x` of a subclass throws a TypeError.
        if (owner !== target) throw BAIL;
      }
      list.push({ start: node.getStart(file), end: node.end, text: className });
    }
    // (Types naming the bound type parameter are replaced whole, around any edit inside them.)
    return [...list, ...thisParameterEdits(member, className)];
  };

  // References by class name: `Child.create` names Child's copy. Any other way to the members
  // (a variable holding the class) is left unsupported.
  for (const file of files) (function visit(node) {
    if (ts.isPropertyAccessExpression(node) && names.has(node.name.text) && node.expression.kind !== K.ThisKeyword
        && node.expression.kind !== K.SuperKeyword) {
      const target = classOf(node.expression);
      if (target) {
        const found = lookup(target, node.name.text);
        if (found) {
          const name = request(found, target);
          if (found.members.some(member => thisParameter(member)) && ts.isCallExpression(node.parent) && node.parent.typeArguments) throw BAIL;
          if (name !== node.name.text) edit(file, node.name.getStart(file), node.name.end, name);
        }
      } else if (checker.getTypeAtLocation(node.expression).getConstructSignatures().length) throw BAIL;
    } else if (ts.isElementAccessExpression(node) && checker.getTypeAtLocation(node.expression).getConstructSignatures().length) {
      throw BAIL;
    }
    ts.forEachChild(node, visit);
  })(file);
  // A member's own class runs it in place.
  for (const member of dependent) {
    const owner = member.parent;
    const file = member.getSourceFile();
    const creates = ownReceivers(member).some(node => ts.isNewExpression(node.parent) && node.parent.expression === node);
    if (creates && ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Abstract) {
      // An abstract class cannot name itself after `new`, and nothing may call it so.
      const direct = files.some(source => (function visit(node) {
        return ts.isPropertyAccessExpression(node) && node.name.text === nameOf(member) && classOf(node.expression) === owner
          || Boolean(ts.forEachChild(node, visit));
      })(source));
      if (direct || !member.body) throw BAIL;
      edit(file, member.body.getStart(file), member.body.end, "{ throw new Error('unreachable'); }");
      continue;
    }
    for (const item of receiverEdits(member, owner, owner)) edit(file, item.start, item.end, item.text);
  }
  // The copies, added at the end of their classes (which may ask for more).
  for (let index = 0; index < queue.length; index++) {
    const { found, target, copy } = queue[index];
    if (index > 200) throw BAIL;
    const text = [];
    for (const member of found.members) {
      const file = member.getSourceFile();
      if (file !== target.getSourceFile() || ts.getDecorators(member)?.length) throw BAIL;
      if (ts.isMethodDeclaration(member) && !member.body) throw BAIL;
      const list = dependent.has(member) ? receiverEdits(member, found.owner, target) : [];
      list.push({ start: member.name.getStart(file), end: member.name.end, text: copy });
      for (const modifier of member.modifiers ?? []) {
        if ([K.PublicKeyword, K.PrivateKeyword, K.ProtectedKeyword, K.OverrideKeyword].includes(modifier.kind)) {
          list.push({ start: modifier.getStart(file), end: modifier.end, text: '' });
        }
      }
      // The type the member had: `new Child()` would narrow an inferred one.
      if (!member.type && !ts.isSetAccessorDeclaration(member)) {
        const signature = checker.getSignatureFromDeclaration(member);
        const result = checker.typeToString(checker.getReturnTypeOfSignature(signature), member,
          ts.TypeFormatFlags.NoTruncation);
        const close = member.getChildren(file).find(child => child.kind === K.CloseParenToken);
        if (!close) throw BAIL;
        const bound = thisParameter(member)?.bound?.name.text;
        list.push({ start: close.end, end: close.end, text: `: ${result === bound ? target.name.text : result}` });
      }
      let at = member.getStart(file);
      let written = '';
      for (const item of list.sort((a, b) => a.start - b.start)) {
        written += file.text.slice(at, item.start) + item.text;
        at = item.end;
      }
      text.push(written + file.text.slice(at, member.end));
    }
    const file = target.getSourceFile();
    edit(file, target.end - 1, target.end - 1, `\n${text.join('\n')}\n`);
  }
  return edits;
}
