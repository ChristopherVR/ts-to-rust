// Class declarations of a compiled package, written as the constructor functions and prototype
// assignments the JavaScript lane reads (src/js-model.mjs): `function A() {}`,
// `A.prototype.m = function () {}`, `Object.create(B.prototype)` and `B.call(this, ...)`.
//
// The forms differ where a class is not a function a caller can call, where a constructor does
// not inherit its parent's statics, and where prototype methods are not enumerable, so the
// rewrite refuses the code that could tell (calls without `new`, a parent's static read through a
// subclass, `for...in` in a package with classes) and the members it has no exact form for.
import ts from 'typescript';

const K = ts.SyntaxKind;
// The built-in error constructors a class can extend: their instances are the fields the
// constructor sets (see `errorSuper`).
const ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError']);
const has = (node, kind) => Boolean(node.modifiers?.some(item => item.kind === kind));

// The text of a module with its top-level classes rewritten, or undefined when it has none.
export function rewriteClassDeclarations(file, source, instanceFields) {
  const classes = source.statements.filter(ts.isClassDeclaration);
  if (!classes.length) return undefined;
  const text = source.text;
  const failAt = (node, message) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    throw new Error(`${file}:${line + 1}:${character + 1}: ${message}`);
  };
  const statics = new Map();
  const parents = new Map();
  const names = new Map(classes.map(node => [node.name?.text, node]));
  const bound = new Set();
  for (const statement of source.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) bound.add(statement.name.text);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) bound.add(declaration.name.text);
      }
    }
  }
  const edits = [];
  const replace = (start, end, value) => {
    const lines = string => string.split('\n').length - 1;
    edits.push({ start, end, text: value + '\n'.repeat(Math.max(0, lines(text.slice(start, end)) - lines(value))) });
  };
  for (const node of classes) {
    if (!node.name) failAt(node, 'an anonymous class is unsupported');
    if (node.modifiers?.length) failAt(node, 'decorators and class modifiers are unsupported');
    const name = node.name.text;
    const heritage = node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword);
    let parent;
    if (heritage) {
      const [type] = heritage.types;
      if (!ts.isIdentifier(type.expression)) failAt(type, 'a class can only extend a class or constructor function by name');
      parent = type.expression.text;
      if (!bound.has(parent) && !ERRORS.has(parent)) failAt(type, `extending ${parent}, which is not a constructor of the package, is unsupported`);
      if (bound.has(parent)) parents.set(name, parent);
    }
    const builtin = parent && !bound.has(parent) ? parent : undefined;
    const own = new Set();
    statics.set(name, own);
    const fields = [];
    const accessors = new Map();
    let constructor;
    for (const member of node.members) {
      if (ts.isSemicolonClassElement(member)) continue;
      if (ts.isConstructorDeclaration(member)) {
        constructor = member;
        continue;
      }
      if (!(ts.isPropertyDeclaration(member) || ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)
          || ts.isSetAccessorDeclaration(member))) failAt(member, 'unsupported class member');
      if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) failAt(member, 'computed and private class members are unsupported');
      if (member.modifiers?.some(item => item.kind !== K.StaticKeyword) || member.asteriskToken) {
        failAt(member, 'async, generator, accessor and decorated class members are unsupported');
      }
      const isStatic = has(member, K.StaticKeyword);
      const key = member.name.text;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') failAt(member, `a class member named ${key} is unsupported`);
      if (isStatic) own.add(key);
      if (ts.isPropertyDeclaration(member) && !isStatic) {
        fields.push(member);
        const { line } = source.getLineAndCharacterOfPosition(member.getStart(source));
        instanceFields.push({ name: key, at: `${file}:${line + 1}` });
      }
      if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
        const id = `${isStatic ? 'static ' : ''}${key}`;
        if (!accessors.has(id)) accessors.set(id, []);
        accessors.get(id).push(member);
      }
    }
    for (const field of fields) {
      if (accessors.has(field.name.text)) failAt(field, 'a field with the name of an accessor is unsupported');
    }
    const property = key => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(key) ? '.' + key : `[${JSON.stringify(key)}]`;
    const fieldText = fields.map(field => `this${property(field.name.text)} = ${field.initializer ? field.initializer.getText(source) : 'undefined'};`).join('');
    // Every name the constructor declares, which the initializers do not see.
    const parameterNames = [];
    (function visit(child) {
      if (child !== constructor && (ts.isParameter(child) || ts.isVariableDeclaration(child) || ts.isBindingElement(child)
          || ts.isFunctionLike(child) || ts.isClassLike(child)) && child.name && ts.isIdentifier(child.name)) parameterNames.push(child.name.text);
      ts.forEachChild(child, visit);
    })(constructor ?? ts.factory.createEmptyStatement());
    for (const field of fields) {
      if (field.initializer && parameterNames.some(item => new RegExp(`(?<![\\w$.])${item.replace(/\$/gu, '\\$')}(?![\\w$])`, 'u')
        .test(field.initializer.getText(source)))) {
        failAt(field, 'a field initializer that uses a name the constructor declares is unsupported');
      }
    }
    checkClassBody(node, parent, failAt);
    let header = ';';
    if (builtin) header += `${name}.prototype = Object.create(${parent}.prototype, { constructor: { value: ${name}, writable: true, configurable: true } });`;
    else if (parent) header += `${name}.prototype = Object.create(${parent}.prototype);${name}.prototype.constructor = ${name};`;
    if (!constructor) {
      let parameters = '';
      if (builtin) {
        header += `function ${name}(message) {${errorSuper(['message'])}${fieldText}}`;
      } else if (parent) {
        const base = names.get(parent);
        const baseConstructor = base ? base.members.find(ts.isConstructorDeclaration)
          : source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === parent);
        const found = baseConstructor?.parameters;
        if (!baseConstructor && !base || found?.some(item => !ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer)
            || base && !baseConstructor && base.heritageClauses) {
          failAt(node, `a class without a constructor extending ${parent} is unsupported; write its constructor`);
        }
        parameters = (found ?? []).map(item => item.name.text).join(', ');
      }
      if (!builtin) header += `function ${name}(${parameters}) {${parent ? `${parent}.call(this${parameters ? ', ' + parameters : ''});` : ''}${fieldText}}`;
    }
    const open = text.indexOf('{', heritage ? heritage.end : node.name.end);
    replace(node.getStart(source), open + 1, header);
    replace(node.end - 1, node.end, ';');
    if (constructor) {
      const start = constructor.getStart(source);
      replace(start, constructor.parameters.pos - 1, `function ${name}`);
      const body = constructor.body;
      let after = body.getStart(source) + 1;
      if (parent) {
        const statement = body.statements.find(item => ts.isExpressionStatement(item) && ts.isCallExpression(item.expression)
          && item.expression.expression.kind === K.SuperKeyword);
        if (!statement) failAt(constructor, 'super() must be a statement of the constructor body');
        const call = statement.expression;
        const args = call.arguments.map(argument => argument.getText(source));
        let parentCall = `${parent}.call(this${args.length ? ', ' + args.join(', ') : ''});`;
        if (builtin) {
          const [message, options, ...rest] = call.arguments;
          const cause = options && ts.isObjectLiteralExpression(options) && options.properties.length === 1
            ? options.properties[0] : undefined;
          const causeValue = cause && ts.isShorthandPropertyAssignment(cause) && cause.name.text === 'cause' ? 'cause'
            : cause && ts.isPropertyAssignment(cause) && cause.name.getText(source) === 'cause' ? cause.initializer.getText(source) : undefined;
          if (rest.length || call.arguments.some(ts.isSpreadElement) || options && causeValue === undefined) {
            failAt(call, `super() of ${builtin} takes a message and an options object \`{ cause }\``);
          }
          parentCall = errorSuper(message ? [args[0], causeValue] : [undefined, causeValue], message && ts.isStringLiteralLike(message));
        }
        replace(statement.getStart(source), statement.end, parentCall + fieldText);
      } else if (fieldText) replace(after, after, fieldText);
      edits.push({ start: constructor.end, end: constructor.end, text: ';' });
    }
    const written = new Set();
    for (const member of node.members) {
      if (ts.isSemicolonClassElement(member) || ts.isConstructorDeclaration(member)) continue;
      const isStatic = has(member, K.StaticKeyword);
      const target = name + (isStatic ? '' : '.prototype');
      const start = member.getStart(source);
      if (ts.isPropertyDeclaration(member)) {
        if (!isStatic) replace(start, member.end, '');
        else if (member.initializer) {
          if (/\bthis\b/u.test(member.initializer.getText(source))) failAt(member, '`this` in a static field is unsupported');
          replace(start, member.initializer.getStart(source), `${name}${property(member.name.text)} = `);
          edits.push({ start: member.end, end: member.end, text: ';' });
        } else replace(start, member.end, `${name}${property(member.name.text)} = undefined;`);
      } else if (ts.isMethodDeclaration(member)) {
        replace(start, member.parameters.pos - 1, `${target}${property(member.name.text)} = function `);
        edits.push({ start: member.end, end: member.end, text: ';' });
      } else {
        const id = `${isStatic ? 'static ' : ''}${member.name.text}`;
        const pair = accessors.get(id);
        if (written.has(id)) {
          replace(start, member.end, '');
          continue;
        }
        written.add(id);
        const code = accessor => `function ${text.slice(accessor.parameters.pos - 1, accessor.end)}`;
        const [first, second] = pair;
        const kind = accessor => ts.isGetAccessorDeclaration(accessor) ? 'get' : 'set';
        const parts = [`${kind(first)}: ${code(first)}`, ...second ? [`${kind(second)}: ${code(second)}`] : []];
        replace(start, member.end, `Object.defineProperty(${target}, ${JSON.stringify(member.name.text)}, { ${parts.join(', ')}, configurable: true });`);
      }
    }
  }
  checkUses(source, names, statics, parents, failAt);
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    result += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + text.slice(cursor);
}

// What `super(message, { cause })` of a built-in error does, as the constructor's own
// assignments: the message of the instance ('' when none is given, as the prototype's is), and
// its cause.
function errorSuper([message, cause], literal = false) {
  const text = message === undefined ? `''` : literal ? message : `(${message}) === undefined ? '' : (${message})`;
  return `this.message = ${text};` + (cause === undefined ? '' : `this.cause = ${cause};`);
}

// `super.member` and `new.target` have no form the lane reads.
function checkClassBody(node, parent, failAt) {
  (function visit(child) {
    if (child.kind === K.SuperKeyword && !(ts.isCallExpression(child.parent) && child.parent.expression === child)) {
      failAt(child.parent, 'super.member is unsupported');
    }
    if (ts.isMetaProperty(child)) failAt(child, 'new.target is unsupported');
    ts.forEachChild(child, visit);
  })(node);
}

// What could tell a constructor function from a class: a call without `new`, a parent's static
// read through a subclass, and the class used above its declaration.
function checkUses(source, names, statics, parents, failAt) {
  const inherited = name => {
    const all = new Set();
    for (let current = parents.get(name); current; current = parents.get(current)) for (const key of statics.get(current) ?? []) all.add(key);
    return all;
  };
  (function visit(node, deferred) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
      failAt(node, `calling the class ${node.expression.text} without new is unsupported`);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && parents.has(node.expression.text)
        && inherited(node.expression.text).has(node.name.text) && !statics.get(node.expression.text).has(node.name.text)) {
      failAt(node, `reading a parent's static member through the subclass ${node.expression.text} is unsupported`);
    }
    if (!deferred && ts.isIdentifier(node) && names.has(node.text) && node.pos < names.get(node.text).pos
        && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      failAt(node, `the class ${node.text} is used before its declaration, which is a ReferenceError in JavaScript`);
    }
    ts.forEachChild(node, child => visit(child, deferred || ts.isFunctionLike(node)));
  })(source, false);
}

// The property names a module defines accessors for. A class field defines an own property;
// the assignment it is rewritten to would call an inherited setter of the same name instead.
export function accessorNames(source, names) {
  (function visit(node) {
    if ((ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node))
        && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) names.add(node.name.text);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === 'Object') {
      const [, key] = node.arguments;
      if (node.expression.name.text === 'defineProperty' && key && ts.isStringLiteralLike(key)) names.add(key.text);
      if (node.expression.name.text === 'defineProperties' && key && ts.isObjectLiteralExpression(key)) {
        for (const property of key.properties) if (property.name) names.add(property.name.text ?? property.name.getText(source));
      }
    }
    ts.forEachChild(node, visit);
  })(source);
}

// Whether a module's code enumerates inherited keys, which would list a rewritten class's
// prototype methods.
export function usesForIn(source) {
  let found = false;
  (function visit(node) {
    if (ts.isForInStatement(node)) found = true;
    else if (!found) ts.forEachChild(node, visit);
  })(source);
  return found;
}
